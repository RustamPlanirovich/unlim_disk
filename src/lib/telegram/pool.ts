import { TelegramClient, Api } from "telegram";
import { StringSession } from "@/lib/telegram/gramjs";
import { getStateDb } from "../state/db";
import { getFloodWaitSeconds } from "./floodWait";
import { createLogger } from "../logger";
import { telegramPriorityStorage, telegramQueue } from "./queue";

const logger = createLogger("TelegramPool");

interface SessionRow {
  id: string;
  session_string: string;
  phone_number: string | null;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  status: string;
  flooded_until: number;
  paused_until: number;
  created_at: number;
  updated_at: number;
}

export interface SessionStats {
  id: string;
  phoneNumber: string | null;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  status: string;
  floodedUntil: number;
  pausedUntil: number;
  activeRequests: number;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
}

class ManagedSessionClient {
  public id: string;
  public client: TelegramClient;
  public status: 'active' | 'paused' | 'flooded' | 'invalid';
  public floodedUntil = 0;
  public pausedUntil = 0;
  /** When the account was added; the earliest one is the home account, see needsHomeAccount. */
  public createdAt = 0;
  
  // Concurrency lock for connection
  public connectPromise: Promise<void> | null = null;
  
  public phoneNumber: string | null = null;
  public username: string | null = null;
  public firstName: string | null = null;
  public lastName: string | null = null;

  // Runtime Stats
  public activeRequests = 0;
  public totalRequests = 0;
  public successfulRequests = 0;
  public failedRequests = 0;

  constructor(id: string, client: TelegramClient, status: string, floodedUntil = 0, pausedUntil = 0) {
    this.id = id;
    this.client = client;
    // Captions are JSON, and the default Markdown parser strips `**`, `__`, `~~`
    // and backticks from them: a file named `my__file.pdf` came back from
    // Telegram as `myfile.pdf`.
    this.client.setParseMode(undefined);
    this.status = status as any;
    this.floodedUntil = floodedUntil;
    this.pausedUntil = pausedUntil;
  }

  isAvailable(): boolean {
    const now = Date.now();
    if (this.status !== 'active') return false;
    if (now < this.floodedUntil) return false;
    if (now < this.pausedUntil) return false;
    return true;
  }

  async connect(): Promise<void> {
    if (this.client.connected) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    this.connectPromise = (async () => {
      try {
        await this.client.connect();
        await this.primeEntityCache();
      } finally {
        this.connectPromise = null;
      }
    })();
    return this.connectPromise;
  }

  /**
   * Teaches this session which channels it can see.
   *
   * A channel is addressed by id *and* access hash, and a session only knows the
   * hash for channels it has encountered. Asked for one it has never seen,
   * gramjs falls back to `channels.GetChannels` with no usable hash, and
   * Telegram answers CHANNEL_INVALID — which reads like "you are not a member"
   * and is nothing of the kind: the account can be a member of every group and
   * still fail, because the failure is about the session's own cache.
   *
   * `getDialogs` returns the dialog list with hashes attached and gramjs records
   * them, so one call after connecting is enough. Failure is logged and
   * swallowed: a session that could not prime its cache is still usable for
   * everything that does not need to resolve a channel by bare id.
   */
  private async primeEntityCache(): Promise<void> {
    try {
      await this.client.getDialogs({ limit: 100 });
    } catch (error) {
      logger.warn('Could not prime the entity cache for a session', {
        sessionId: this.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

const apiId = Number(process.env['TELEGRAM_API_ID']);
const apiHash = process.env['TELEGRAM_API_HASH'] as string;

class TelegramSessionPool {
  public clients: ManagedSessionClient[] = [];
  private isInitialized = false;
  private initPromise: Promise<void> | null = null;

  async initialize(): Promise<void> {
    if (this.isInitialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      if (!apiId || !apiHash) {
        throw new Error("Missing Telegram API credentials. Please check .env.local");
      }

      const db = getStateDb();

      // Ensure the table exists (fallback if db init didn't run yet)
      db.exec(`
        CREATE TABLE IF NOT EXISTS telegram_sessions (
          id TEXT PRIMARY KEY,
          session_string TEXT NOT NULL,
          phone_number TEXT,
          username TEXT,
          first_name TEXT,
          last_name TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          flooded_until INTEGER DEFAULT 0,
          paused_until INTEGER DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);

      let rows = db.prepare(`SELECT * FROM telegram_sessions`).all() as SessionRow[];

      // Auto-import legacy session if database is empty
      if (rows.length === 0) {
        const { getTelegramSessionString } = await import('./sessionStorage');
        const legacySession = getTelegramSessionString();
        if (legacySession) {
          logger.info("Importing legacy Telegram session into pool...");
          const testClient = new TelegramClient(new StringSession(legacySession), apiId, apiHash, {
            connectionRetries: 3,
          });

          try {
            await testClient.connect();
            const me = await testClient.getMe();
            if (me && me instanceof Api.User) {
              const id = me.id.toString();
              const phone = me.phone || null;
              const username = me.username || null;
              const firstName = me.firstName || null;
              const lastName = me.lastName || null;

              db.prepare(`
                INSERT INTO telegram_sessions (id, session_string, phone_number, username, first_name, last_name, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
              `).run(id, legacySession, phone, username, firstName, lastName, Date.now(), Date.now());

              logger.info(`Successfully imported legacy session for user ${username || id}`);
              rows = db.prepare(`SELECT * FROM telegram_sessions`).all() as SessionRow[];
            }
            await testClient.disconnect();
          } catch (err) {
            logger.warn("Failed to test/import legacy session", { err });
          }
        }
      }

      // Populate clients pool
      for (const row of rows) {
        if (this.clients.some(c => c.id === row.id)) continue;

        const session = new StringSession(row.session_string);
        const newClient = new TelegramClient(session, apiId, apiHash, {
          connectionRetries: 5,
          requestRetries: 5,
          autoReconnect: true,
        });

        const managed = new ManagedSessionClient(
          row.id,
          newClient,
          row.status,
          row.flooded_until,
          row.paused_until
        );

        managed.createdAt = row.created_at;
        managed.phoneNumber = row.phone_number;
        managed.username = row.username;
        managed.firstName = row.first_name;
        managed.lastName = row.last_name;

        this.clients.push(managed);
      }

      // Connect active clients asynchronously
      this.connectAll().catch(err => {
        logger.error("Error connecting clients during initialization", { err });
      });

      this.isInitialized = true;
    })();

    try {
      await this.initPromise;
    } catch (err) {
      // Clear the cached promise so a transient failure (missing credentials at
      // boot, unreachable database) does not permanently poison every later
      // call with the same rejection.
      this.initPromise = null;
      throw err;
    }
  }

  async connectAll(): Promise<void> {
    const promises = this.clients
      .filter(c => c.status === 'active')
      .map(async (c) => {
        try {
          await c.connect();
          logger.info(`Connected client ${c.id} (${c.username || c.phoneNumber})`);
        } catch (err) {
          logger.error(`Failed to connect client ${c.id}`, { err });
        }
      });
    await Promise.all(promises);
  }

  async disconnectAll(): Promise<void> {
    const promises = this.clients.map(async (c) => {
      try {
        if (c.connectPromise) {
          await c.connectPromise.catch(() => {});
        }
        if (c.client.connected) {
          await c.client.disconnect();
        }
      } catch (err) {
        // ignore
      }
    });
    await Promise.all(promises);
  }

  async addSession(sessionString: string): Promise<void> {
    if (!apiId || !apiHash) {
      throw new Error("Missing Telegram API credentials.");
    }

    const testClient = new TelegramClient(new StringSession(sessionString), apiId, apiHash, {
      connectionRetries: 3,
    });

    await testClient.connect();
    const me = await testClient.getMe();
    if (!me || !(me instanceof Api.User)) {
      await testClient.disconnect();
      throw new Error("Failed to retrieve user info from Telegram session.");
    }

    const id = me.id.toString();
    const phone = me.phone || null;
    const username = me.username || null;
    const firstName = me.firstName || null;
    const lastName = me.lastName || null;

    const db = getStateDb();
    const existing = db.prepare(`SELECT created_at FROM telegram_sessions WHERE id = ?`).get(id) as { created_at: number } | undefined;

    if (existing) {
      db.prepare(`
        UPDATE telegram_sessions
        SET session_string = ?, phone_number = ?, username = ?, first_name = ?, last_name = ?, status = 'active', updated_at = ?
        WHERE id = ?
      `).run(sessionString, phone, username, firstName, lastName, Date.now(), id);
    } else {
      db.prepare(`
        INSERT INTO telegram_sessions (id, session_string, phone_number, username, first_name, last_name, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(id, sessionString, phone, username, firstName, lastName, Date.now(), Date.now());
    }

    // Replace in memory
    const existingIndex = this.clients.findIndex(c => c.id === id);
    if (existingIndex >= 0) {
      const old = this.clients[existingIndex]!;
      await old.client.disconnect().catch(() => {});
      this.clients.splice(existingIndex, 1);
    }

    const session = new StringSession(sessionString);
    const newClient = new TelegramClient(session, apiId, apiHash, {
      connectionRetries: 5,
      requestRetries: 5,
      autoReconnect: true,
    });

    const managed = new ManagedSessionClient(id, newClient, 'active');
    managed.createdAt = existing?.created_at ?? Date.now();
    managed.phoneNumber = phone;
    managed.username = username;
    managed.firstName = firstName;
    managed.lastName = lastName;

    this.clients.push(managed);
    await managed.connect();

    logger.info(`Successfully added session ${id} (${username || phone}) to pool`);
  }

  async deleteSession(id: string): Promise<boolean> {
    const db = getStateDb();
    db.prepare(`DELETE FROM telegram_sessions WHERE id = ?`).run(id);

    const index = this.clients.findIndex(c => c.id === id);
    if (index >= 0) {
      const old = this.clients[index]!;
      await old.client.disconnect().catch(() => {});
      this.clients.splice(index, 1);
      logger.info(`Successfully deleted session ${id} from pool`);
      return true;
    }
    return false;
  }

  togglePauseSession(id: string, pause: boolean): boolean {
    const db = getStateDb();
    const status = pause ? 'paused' : 'active';
    db.prepare(`
      UPDATE telegram_sessions
      SET status = ?, updated_at = ?
      WHERE id = ?
    `).run(status, Date.now(), id);

    const managed = this.clients.find(c => c.id === id);
    if (managed) {
      managed.status = status as any;
      if (!pause) {
        managed.pausedUntil = 0;
        managed.connect().catch(() => {});
      } else {
        managed.client.disconnect().catch(() => {});
      }
      return true;
    }
    return false;
  }

  getSessionsStatus(): SessionStats[] {
    return this.clients.map(c => ({
      id: c.id,
      phoneNumber: c.phoneNumber,
      username: c.username,
      firstName: c.firstName,
      lastName: c.lastName,
      status: c.status,
      floodedUntil: c.floodedUntil,
      pausedUntil: c.pausedUntil,
      activeRequests: c.activeRequests,
      totalRequests: c.totalRequests,
      successfulRequests: c.successfulRequests,
      failedRequests: c.failedRequests,
    }));
  }

  private updateSessionStatusInDb(id: string, status: string, floodedUntil: number, pausedUntil: number) {
    const db = getStateDb();
    db.prepare(`
      UPDATE telegram_sessions
      SET status = ?, flooded_until = ?, paused_until = ?, updated_at = ?
      WHERE id = ?
    `).run(status, floodedUntil, pausedUntil, Date.now(), id);
  }

  /** Whether a peer is a basic group, by its id as passed around the app. Filled by needsHomeAccount. */
  private basicGroups = new Map<string, boolean>();

  /** The account added first. Not the first in the list: signing in again moves an account to its end. */
  getHomeClient(): ManagedSessionClient | undefined {
    return this.clients.reduce<ManagedSessionClient | undefined>(
      (home, c) => (home === undefined || c.createdAt < home.createdAt ? c : home), undefined);
  }

  /** needsHomeAccount for callers that cannot wait; knows only the groups already asked about. */
  isKnownBasicGroup(peer: unknown): boolean {
    if (typeof peer === 'string') return this.basicGroups.get(peer) === true;
    if (typeof peer !== 'object' || peer === null) return false;
    const { className, peerId } = peer as { className?: string; peerId?: { className?: string } };
    return ['Chat', 'InputPeerChat', 'PeerChat'].includes(className ?? '') || peerId?.className === 'PeerChat';
  }

  /**
   * Whether a call about this peer has to go through one particular account.
   *
   * In a channel or supergroup a message has one id for everybody. In a basic
   * group it has a different id for every member, so an id stored in the index
   * means something only to the account that read it. To another account the same
   * number is another file of the group — or, for a delete, which names no group
   * at all, any message of that account's private chats. Three of the four
   * storage groups are basic, and load balancing sent such calls to whichever
   * account was idle.
   *
   * So they all go through the account added first, whose ids the indexes hold.
   * When it is unavailable the call fails: no answer is better than a wrong file.
   */
  async needsHomeAccount(peer: unknown): Promise<boolean> {
    if (this.clients.length < 2) return false;
    if (typeof peer !== 'string' || this.basicGroups.has(peer)) return this.isKnownBasicGroup(peer);
    for (const c of this.clients.filter(client => client.status === 'active')) {
      try {
        await c.connect();
        const entity = await c.client.getInputEntity(peer);
        this.basicGroups.set(peer, entity.className === 'InputPeerChat');
        break;
      } catch {
        // This account does not know the peer; the next one may.
      }
    }
    return this.isKnownBasicGroup(peer);
  }

  /**
   * The ids that are messages of this basic group.
   *
   * A delete in a basic group names no group: Telegram removes whatever the
   * account has under the number, private chats included. Some stored ids were
   * written by another account, so each is looked up first — reading does check
   * the group — and the ones that are not here are left alone.
   */
  private async keepIdsOfGroup(client: TelegramClient, peer: string, ids: number[]): Promise<number[]> {
    const found = await client.getMessages(peer, { ids: [...ids] });
    const own = new Set(found.flatMap(message => (message as Api.Message | undefined)?.id ?? []));
    const kept = ids.filter(id => own.has(id));
    if (kept.length < ids.length) {
      logger.warn('Some messages to delete are not in this group, left alone', { asked: ids.length, found: kept.length });
    }
    return kept;
  }

  async execute<T>(methodName: string, args: any[], priority: 'high' | 'low'): Promise<T> {
    const homeOnly = await this.needsHomeAccount(args[0]);
    const managedClient = await this.selectClient(methodName, maxSessionWaitMs(priority), homeOnly);

    managedClient.activeRequests++;
    managedClient.totalRequests++;

    try {
      const origMethod = (managedClient.client as any)[methodName];
      if (typeof origMethod !== 'function') {
        throw new Error(`Method ${methodName} not found on TelegramClient`);
      }

      if (homeOnly && methodName === 'deleteMessages') {
        const [peer, ids, ...rest] = args as [string, number[], ...unknown[]];
        const own = await this.keepIdsOfGroup(managedClient.client, peer, ids);
        if (own.length === 0) return [] as T;
        args = [peer, own, ...rest];
      }

      const result = await origMethod.apply(managedClient.client, args);
      managedClient.successfulRequests++;
      return result;
    } catch (err: any) {
      managedClient.failedRequests++;
      await this.noteFailure(managedClient, err);
      throw err;
    } finally {
      managedClient.activeRequests--;
    }
  }

  /** Records what a failure says about the account: flooded, or dead. */
  private async noteFailure(managedClient: ManagedSessionClient, err: unknown): Promise<void> {
    const floodWaitSeconds = getFloodWaitSeconds(err);
    if (floodWaitSeconds !== null) {
      const waitMs = (floodWaitSeconds + 2) * 1000;
      const floodedUntil = Date.now() + waitMs;

      managedClient.floodedUntil = floodedUntil;
      this.updateSessionStatusInDb(managedClient.id, managedClient.status, floodedUntil, managedClient.pausedUntil);

      logger.warn(`Client ${managedClient.id} hit FLOOD_WAIT. Flooded until ${new Date(floodedUntil).toISOString()}`);
      return;
    }

    const { isAuthKeyError } = await import('./client');
    if (isAuthKeyError(err) && managedClient.status !== 'invalid') {
      // Only this account is dead; the rest of the pool carries on. Its client
      // is disconnected here because gramjs would otherwise keep reconnecting a
      // key Telegram has already revoked — the reason the whole pool used to be
      // torn down on the first such error (see handleDeadSession).
      managedClient.status = 'invalid';
      this.updateSessionStatusInDb(managedClient.id, 'invalid', 0, 0);
      logger.error(`Client ${managedClient.id} auth key unregistered/invalid; taken out of the pool.`, {
        message: err instanceof Error ? err.message : String(err),
      });
      managedClient.client.disconnect().catch(() => {});
    }
  }

  /**
   * Whether any account can still serve requests, now or once its flood wait
   * ends. Paused accounts do not count: they serve nothing until someone
   * resumes them.
   */
  hasUsableSession(): boolean {
    return this.clients.some(c => c.status === 'active');
  }

  /**
   * Runs a multi-step operation on one account, queued as a single task.
   *
   * Each call through the proxy picks the least busy account on its own, which
   * is wrong for steps that belong together: parts uploaded by `uploadFile` are
   * bound to the account that uploaded them, so a `sendFile` that landed on the
   * other account failed with FILE_PART_MISSING and the whole file went up again;
   * a message fetched by one account cannot be re-sent by another either.
   *
   * `run` gets the account's own client, not the proxy, so its calls do not
   * queue a second time — with one background slot that would deadlock. And
   * since the task holds its slot only once it has started, a timeout inside
   * `run` measures the work, not the wait in the queue: a call that timed out
   * while still queued used to go ahead later anyway and leave a stray message.
   */
  async withSession<T>(
    run: (client: TelegramClient) => Promise<T>,
    label = 'session call',
    groupIds: string[] = [],
  ): Promise<T> {
    const priority = telegramPriorityStorage.getStore() ?? 'high';
    return telegramQueue.enqueue(async () => {
      let homeOnly = false;
      for (const id of groupIds) homeOnly = (await this.needsHomeAccount(id)) || homeOnly;
      const managedClient = await this.selectClient(label, maxSessionWaitMs(priority), homeOnly);
      managedClient.activeRequests++;
      managedClient.totalRequests++;
      try {
        const result = await run(managedClient.client);
        managedClient.successfulRequests++;
        return result;
      } catch (err) {
        managedClient.failedRequests++;
        await this.noteFailure(managedClient, err);
        throw err;
      } finally {
        managedClient.activeRequests--;
      }
    }, priority);
  }

  /**
   * Runs a call on each available session until one of them accepts it.
   *
   * `execute` load-balances, which is right for anything the accounts can do
   * interchangeably — and wrong for editing a message. Telegram lets only the
   * author edit, so an edit dispatched to the other account comes back
   * MESSAGE_AUTHOR_REQUIRED; with two accounts in the pool that is a coin flip
   * on every rename, move and metadata change. Nothing records which account
   * sent which message, so the reliable answer available without a schema change
   * is to ask each of them in turn.
   *
   * The callback receives the client rather than a method name, because a raw
   * request often has to be built against that particular account: `peer` needs
   * an access hash, and only the account's own entity cache has it.
   *
   * `shouldTryNext` decides which failures mean "wrong account, ask another" as
   * opposed to a real error that every account would give.
   */
  async runAcrossSessions<T>(
    run: (client: TelegramClient) => Promise<T>,
    shouldTryNext: (error: unknown) => boolean,
    label = 'call',
    groupId?: string,
  ): Promise<T> {
    // Asking the next account about a message of a basic group would edit whatever
    // it has under that number.
    const home = (await this.needsHomeAccount(groupId)) ? this.getHomeClient() : undefined;
    const candidates = this.clients.filter(c => c.isAvailable() && (home === undefined || c === home));
    if (candidates.length === 0) {
      throw new Error('No Telegram session is available');
    }

    let lastError: unknown;
    logger.debug('Trying call across sessions', { label, sessions: candidates.map(c => c.id) });

    for (const managedClient of candidates) {
      if (!managedClient.client.connected) await managedClient.connect();
      try {
        managedClient.activeRequests++;
        managedClient.totalRequests++;
        const result = await run(managedClient.client);
        managedClient.successfulRequests++;
        return result;
      } catch (error) {
        managedClient.failedRequests++;
        // Recorded against this account whatever the caller decides next, so a
        // dead key found by an edit is taken out of the pool like any other.
        await this.noteFailure(managedClient, error);
        lastError = error;
        if (!shouldTryNext(error)) throw error;
        // Which account refused, and why — the only way to tell "the other
        // account authored it" from "this account cannot see the group at all".
        logger.warn('Session declined the call, trying the next one', {
          sessionId: managedClient.id,
          label,
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        managedClient.activeRequests--;
      }
    }
    throw lastError;
  }

  private async selectClient(methodName: string, maxWaitMs = Infinity, homeOnly = false): Promise<ManagedSessionClient> {
    const now = Date.now();
    const home = homeOnly ? this.getHomeClient() : undefined;
    const candidates = home === undefined ? this.clients : [home];

    // Check available clients
    const available = candidates.filter(c => c.isAvailable());

    if (available.length > 0) {
      // Balance by choosing client with minimum active requests
      available.sort((a, b) => a.activeRequests - b.activeRequests);
      const selected = available[0]!;

      if (!selected.client.connected) {
        await selected.connect();
      }
      return selected;
    }

    // Fallback: wait for the client that will recover first
    const activeClients = candidates.filter(c => c.status === 'active');
    if (activeClients.length === 0) {
      if (home !== undefined) {
        throw new Error('Группа этого диска доступна только через аккаунт Telegram, добавленный первым, а он сейчас отключён. Включите его в Настройках.');
      }
      throw new Error("No active Telegram sessions in the pool. Please add a session in Settings.");
    }

    activeClients.sort((a, b) => {
      const waitA = Math.max(0, a.floodedUntil - now) + Math.max(0, a.pausedUntil - now);
      const waitB = Math.max(0, b.floodedUntil - now) + Math.max(0, b.pausedUntil - now);
      return waitA - waitB;
    });

    const bestClient = activeClients[0]!;
    const waitTime = Math.max(0, bestClient.floodedUntil - now) + Math.max(0, bestClient.pausedUntil - now);

    // Raised as a FLOOD_WAIT, so the queue hands it back to the caller instead of
    // the request sleeping here, holding its slot, for as long as the flood lasts.
    if (waitTime > maxWaitMs) {
      const seconds = Math.ceil(waitTime / 1000);
      throw Object.assign(
        new Error(`FLOOD_WAIT_${seconds}: every Telegram session is rate-limited`),
        { seconds },
      );
    }

    if (waitTime > 0) {
      logger.info(`All clients are busy/flooded. Waiting ${Math.ceil(waitTime / 1000)}s for client ${bestClient.id} to recover...`);
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }

    if (!bestClient.client.connected) {
      await bestClient.connect();
    }
    return bestClient;
  }

  public getProxyClient(): TelegramClient {
    const pool = this;
    return new Proxy({} as TelegramClient, {
      get(target, prop, receiver) {
        if (prop === 'connected') {
          return pool.clients.some(c => c.client.connected);
        }
        if (prop === 'connect') {
          return () => pool.connectAll();
        }
        if (prop === 'disconnect') {
          return () => pool.disconnectAll();
        }
        if (prop === 'checkAuthorization') {
          return async () => {
            const auths = await Promise.all(pool.clients.map(c => c.client.checkAuthorization()));
            return auths.some(Boolean);
          };
        }

        const queuedMethods = [
          'getMessages',
          'sendFile',
          'downloadMedia',
          'uploadFile',
          'invoke',
          'getEntity',
          'getDialogs',
          'deleteMessages',
          'iterDownload',
          'iterDialogs',
        ];

        if (queuedMethods.includes(String(prop))) {
          return function (this: any, ...args: any[]) {
            const priority = telegramPriorityStorage.getStore() || 'high';
            const isIteratorMethod = String(prop) === 'iterDownload' || String(prop) === 'iterDialogs';

            if (isIteratorMethod) {
              return (async function* () {
                const managedClient = await pool.selectClient(String(prop), maxSessionWaitMs(priority));
                managedClient.activeRequests++;
                managedClient.totalRequests++;

                try {
                  const origMethod = (managedClient.client as any)[prop];
                  const result = origMethod.apply(managedClient.client, args);

                  if (result && typeof result === 'object' && Symbol.asyncIterator in result) {
                    const rawIterator = result[Symbol.asyncIterator]();
                    while (true) {
                      // Not retried on FLOOD_WAIT — see EnqueueOptions.retryOnFlood.
                      const nextVal = (await telegramQueue.enqueue(() => rawIterator.next(), priority, { retryOnFlood: false })) as IteratorResult<any>;
                      if (nextVal.done) {
                        break;
                      }
                      yield nextVal.value;
                    }
                  }
                  managedClient.successfulRequests++;
                } catch (err: any) {
                  managedClient.failedRequests++;
                  await pool.noteFailure(managedClient, err);
                  throw err;
                } finally {
                  managedClient.activeRequests--;
                }
              })();
            }

            return telegramQueue.enqueue(() => {
              return pool.execute(String(prop), args, priority);
            }, priority);
          };
        }

        const activeClient = pool.clients.find(c => c.isAvailable()) || pool.clients[0];
        if (activeClient) {
          const val: unknown = Reflect.get(activeClient.client, prop);
          if (typeof val === 'function') {
            // Unqueued (sendMessage, getInputEntity, …), but a failure still says
            // something about the account that made the call: without this a
            // revoked key found by sendMessage was never recorded, and the
            // account stayed first in line for every later request.
            const callOn = (managed: ManagedSessionClient, args: unknown[]): unknown => {
              const method = Reflect.get(managed.client, prop) as (...callArgs: unknown[]) => unknown;
              const result: unknown = method.apply(managed.client, args);
              if (result instanceof Promise) {
                return result.catch(async (err: unknown) => {
                  await pool.noteFailure(managed, err);
                  throw err;
                });
              }
              return result;
            };
            if (prop === 'sendMessage') {
              return async (...args: unknown[]) =>
                callOn((await pool.needsHomeAccount(args[0])) ? pool.getHomeClient() ?? activeClient : activeClient, args);
            }
            // iterMessages hands its iterator back at once; the rebuild that uses
            // it has read the group before, so the kind of the group is known.
            return (...args: unknown[]) =>
              callOn(pool.isKnownBasicGroup(args[0]) ? pool.getHomeClient() ?? activeClient : activeClient, args);
          }
          return val;
        }

        return undefined;
      }
    }) as unknown as TelegramClient;
  }
}

/**
 * How long a request may wait for a session to come out of FLOOD_WAIT.
 * Background work waits it out; an interactive request gives up quickly.
 */
function maxSessionWaitMs(priority: 'high' | 'low'): number {
  return priority === 'high' ? 30_000 : Infinity;
}

declare global {
  var __telegramSessionPool: TelegramSessionPool | undefined;
}

/**
 * The pool has to be one instance per *process*, and a module-level variable is
 * not that: the standalone build splits routes into separate chunks, each with
 * its own copy of this module. Several pools came up, and every one of them
 * connected a TelegramClient built from the same session string. Telegram sees
 * one auth key on several connections and answers AUTH_KEY_DUPLICATED, leaving
 * the session unable to finish its handshake — every request then times out and
 * long jobs such as a backup never get past the first step. `globalThis` is
 * shared across the chunks, same as the book index worker.
 */
export function getSessionPool(): TelegramSessionPool {
  if (!globalThis.__telegramSessionPool) {
    globalThis.__telegramSessionPool = new TelegramSessionPool();
  }
  return globalThis.__telegramSessionPool;
}
