import "@/lib/env";
import { NextRequest, NextResponse } from "next/server";
import { TelegramClient, Api } from "telegram";
import { StringSession } from "@/lib/telegram/gramjs";
import { clearSessionCookie, setSessionCookie } from "@/lib/auth/session";
import { getAccessProfile } from "@/lib/auth/access";
import { handleApiError } from "@/lib/api-error";
import { resetTelegramClient } from "@/lib/telegram/client";
import { getTelegramSessionString, saveStoredTelegramSession } from "@/lib/telegram/sessionStorage";
import { checkLoginAttempt, clearLoginAttempts, getClientKey, MAX_ACCOUNT_ATTEMPTS, recordFailedLogin } from "@/lib/auth/loginThrottle";
import { parseSections, USER_SECTIONS } from "@/lib/auth/sections";
import { createLogger } from "@/lib/logger";

const logger = createLogger('auth');

const apiId = Number(process.env["TELEGRAM_API_ID"]);
const apiHash = process.env["TELEGRAM_API_HASH"] as string;
const QR_SESSION_TTL_MS = 1000 * 60 * 3;
const MIN_PASSWORD_LENGTH = 8;

function isSelfRegistrationEnabled(): boolean {
  const flag = process.env['ALLOW_SELF_REGISTRATION'];
  return flag === '1' || flag === 'true';
}

/**
 * True when this instance has never been bound to a Telegram account.
 *
 * The very first login has to be possible without a session, otherwise a fresh
 * install can never be set up. Once any session exists, the bootstrap window
 * closes and only an admin may re-authenticate.
 */
async function isUnconfiguredInstance(): Promise<boolean> {
  if (getTelegramSessionString()) return false;

  try {
    const { getStateDb } = await import("@/lib/state/db");
    const row = getStateDb()
      .prepare("SELECT COUNT(*) AS count FROM telegram_sessions")
      .get() as { count: number } | undefined;
    return (row?.count ?? 0) === 0;
  } catch {
    // No database yet — this is as fresh as an install gets.
    return true;
  }
}

async function canPerformTelegramLogin(req: NextRequest): Promise<boolean> {
  // Covers the local bypass too.
  const profile = await getAccessProfile(req);
  if (profile?.role === 'admin') return true;

  if (await isUnconfiguredInstance()) {
    logger.warn('Telegram login allowed in bootstrap mode (no session configured yet)');
    return true;
  }

  return false;
}

interface QrLoginSession {
  client: TelegramClient;
  token: Buffer;
  expiresAt: number;
  updateReceived: boolean;
  createdAt: number;
}

const qrLoginSessions = new Map<string, QrLoginSession>();

function cleanupQrSessions(): void {
  const now = Date.now();
  for (const [id, session] of qrLoginSessions) {
    if (session.expiresAt <= now || now - session.createdAt > QR_SESSION_TTL_MS) {
      qrLoginSessions.delete(id);
      void session.client.disconnect().catch(() => {});
    }
  }
}

function getQrLink(token: Buffer): string {
  return `tg://login?token=${token.toString('base64url')}`;
}

/**
 * Stores a freshly obtained session.
 *
 * Note: this deliberately does NOT rewrite .env.local. Under `output: standalone`
 * the server's cwd is not the directory the env file was loaded from, so the
 * write either lands in the wrong file or silently fails. data/telegram-session.json
 * plus the session pool are the single source of truth; TELEGRAM_SESSION in the
 * env file is only a bootstrap seed.
 */
async function persistTelegramSession(session: string): Promise<void> {
  saveStoredTelegramSession(session);

  // Also add to the session pool database
  try {
    const { getSessionPool } = await import('@/lib/telegram/pool');
    const pool = getSessionPool();
    await pool.addSession(session);
  } catch (err) {
    logger.warn('Could not add session to pool', {
      message: err instanceof Error ? err.message : String(err),
    });
  }

  await resetTelegramClient();
}

function getTelegramErrorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'errorMessage' in error && typeof error.errorMessage === 'string') {
    return error.errorMessage;
  }

  return error instanceof Error ? error.message : String(error);
}

function getSentCodeDelivery(result: Api.auth.SentCode): { deliveryMethod: string; isCodeViaApp: boolean; message?: string } {
  if (result.type instanceof Api.auth.SentCodeTypeApp) {
    return { deliveryMethod: 'telegram-app', isCodeViaApp: true };
  }

  if (result.type instanceof Api.auth.SentCodeTypeSms || result.type instanceof Api.auth.SentCodeTypeSmsWord || result.type instanceof Api.auth.SentCodeTypeSmsPhrase) {
    return { deliveryMethod: 'sms', isCodeViaApp: false };
  }

  if (result.type instanceof Api.auth.SentCodeTypeCall || result.type instanceof Api.auth.SentCodeTypeFlashCall || result.type instanceof Api.auth.SentCodeTypeMissedCall) {
    return { deliveryMethod: 'call', isCodeViaApp: false };
  }

  if (result.type instanceof Api.auth.SentCodeTypeEmailCode) {
    return { deliveryMethod: 'email', isCodeViaApp: false };
  }

  return { deliveryMethod: 'unknown', isCodeViaApp: false };
}

async function requestLoginCode(client: TelegramClient, phoneNumber: string) {
  const sendResult = await client.invoke(
    new Api.auth.SendCode({
      phoneNumber,
      apiId,
      apiHash,
      settings: new Api.CodeSettings({}),
    })
  );

  if (sendResult instanceof Api.auth.SentCodeSuccess) {
    throw new Error('Telegram completed authorization without a code challenge.');
  }

  const initialDelivery = getSentCodeDelivery(sendResult);
  if (!initialDelivery.isCodeViaApp) {
    return {
      phoneCodeHash: sendResult.phoneCodeHash,
      ...initialDelivery,
    };
  }

  try {
    const resendResult = await client.invoke(
      new Api.auth.ResendCode({
        phoneNumber,
        phoneCodeHash: sendResult.phoneCodeHash,
      })
    );

    if (resendResult instanceof Api.auth.SentCodeSuccess) {
      throw new Error('Telegram completed authorization without a code challenge.');
    }

    return {
      phoneCodeHash: resendResult.phoneCodeHash,
      ...getSentCodeDelivery(resendResult),
    };
  } catch (error) {
    if (getTelegramErrorMessage(error).includes('SEND_CODE_UNAVAILABLE')) {
      return {
        phoneCodeHash: sendResult.phoneCodeHash,
        ...initialDelivery,
        message: 'Telegram отправил код в приложение Telegram. SMS для этого номера сейчас недоступно.',
      };
    }

    throw error;
  }
}

async function exportQrLoginToken(client: TelegramClient): Promise<Api.auth.LoginToken> {
  const result = await client.invoke(
    new Api.auth.ExportLoginToken({
      apiId,
      apiHash,
      exceptIds: [],
    })
  );

  if (!(result instanceof Api.auth.LoginToken)) {
    throw new Error(`Unexpected QR login token response: ${result.className}`);
  }

  return result;
}

async function finalizeQrLogin(client: TelegramClient, token?: Buffer): Promise<{ finalSession: string } | { requiresPassword: true; tempSession: string }> {
  try {
    let result = await client.invoke(
      new Api.auth.ExportLoginToken({
        apiId,
        apiHash,
        exceptIds: [],
      })
    );

    if (result instanceof Api.auth.LoginTokenMigrateTo) {
      await client._switchDC(result.dcId);
      result = await client.invoke(new Api.auth.ImportLoginToken({ token: result.token }));
    } else if (result instanceof Api.auth.LoginToken && token) {
      result = await client.invoke(new Api.auth.ImportLoginToken({ token }));
    }

    if (result instanceof Api.auth.LoginTokenSuccess) {
      return { finalSession: client.session.save() as unknown as string };
    }

    throw new Error(`Unexpected QR login completion response: ${result.className}`);
  } catch (error) {
    if (getTelegramErrorMessage(error).includes('SESSION_PASSWORD_NEEDED')) {
      return { requiresPassword: true, tempSession: client.session.save() as unknown as string };
    }

    throw error;
  }
}

const USERNAME_PATTERN = /^[\p{L}\p{N}._-]{3,64}$/u;

function unauthorizedResponse(message = 'Not authenticated') {
  return NextResponse.json({ authenticated: false, error: message }, { status: 401 });
}

export async function GET(req: NextRequest) {
  // Through the same resolution every route uses, rather than off the cookie: a
  // role in the cookie is what was true at sign-in, and the UI built from this
  // answer should not offer an admin screen the API would then refuse.
  const profile = await getAccessProfile(req);
  if (!profile) {
    return NextResponse.json({
      authenticated: false,
      selfRegistrationEnabled: isSelfRegistrationEnabled(),
    });
  }

  if (profile.role === 'admin') {
    return NextResponse.json({
      authenticated: true,
      role: 'admin',
      username: profile.username,
      canShare: true,
      restrictFiles: false,
      restrictFolders: false,
      allowedPaths: '/',
      allowedSections: USER_SECTIONS.map(s => s.id)
    });
  }

  return NextResponse.json({
    authenticated: true,
    role: 'user',
    username: profile.username,
    canShare: profile.canShare,
    restrictFiles: profile.restrictFiles,
    restrictFolders: profile.restrictFolders,
    allowedPaths: profile.allowedPaths,
    // Resolved server-side so the client never has to know that a blank
    // column means "defaults", or which sections exist at all.
    allowedSections: parseSections(profile.allowedSections)
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action, phoneNumber, phoneCodeHash, phoneCode, password, tempSession } = body;

    if (action === 'logout') {
      return clearSessionCookie(NextResponse.json({ ok: true }));
    }

    if (action === 'userLogin') {
      const { username, password: userPassword } = body;
      if (!username || !userPassword) {
        return NextResponse.json({ error: "Username and password are required" }, { status: 400 });
      }

      // Two budgets: per address, and per account name. Without a proxy in front
      // the address is whatever the client claims, so the account budget is what
      // still bounds guessing one password from many "addresses".
      const addressKey = `login:${getClientKey(req)}`;
      const accountKey = `login-account:${String(username).toLowerCase()}`;
      const byAddress = checkLoginAttempt(addressKey);
      const byAccount = checkLoginAttempt(accountKey, MAX_ACCOUNT_ATTEMPTS);
      if (!byAddress.allowed || !byAccount.allowed) {
        const retryAfter = Math.max(byAddress.retryAfterSeconds, byAccount.retryAfterSeconds);
        return NextResponse.json(
          { error: "Too many failed attempts. Try again later." },
          { status: 429, headers: { 'Retry-After': String(retryAfter) } }
        );
      }
      const recordFailure = () => {
        recordFailedLogin(addressKey);
        recordFailedLogin(accountKey);
      };
      const clearFailures = () => {
        clearLoginAttempts(addressKey);
        clearLoginAttempts(accountKey);
      };

      const { secretsMatch, verifyPassword, needsRehash } = await import("@/lib/auth/hash");

      // Check admin username/password first
      const adminUsername = process.env['ADMIN_USERNAME'] || 'admin';
      const adminPassword = process.env['ADMIN_PASSWORD'];

      if (username.toLowerCase() === adminUsername.toLowerCase()) {
        if (!adminPassword) {
          logger.error('Admin login attempted but ADMIN_PASSWORD is not configured');
          return NextResponse.json({ error: "Admin login is not configured on this server" }, { status: 503 });
        }
        if (!secretsMatch(String(userPassword), adminPassword)) {
          recordFailure();
          return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
        }
        clearFailures();
        const res = NextResponse.json({ ok: true, role: 'admin', username: adminUsername });
        return setSessionCookie(res, adminUsername, 'admin');
      }

      // Check SQLite users
      const { getUserByUsername, updateUserPassword } = await import("@/lib/auth/userDb");
      const user = getUserByUsername(username);
      // Same message and code for "no such user" and "wrong password" so the
      // endpoint cannot be used to enumerate accounts.
      if (!user || !verifyPassword(userPassword, user.password_hash)) {
        recordFailure();
        return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
      }

      if (needsRehash(user.password_hash)) {
        updateUserPassword(user.username, userPassword);
      }

      clearFailures();
      const res = NextResponse.json({ ok: true, role: user.role, username: user.username });
      return setSessionCookie(res, user.username, user.role);
    }

    if (action === 'userRegister') {
      if (!isSelfRegistrationEnabled()) {
        return NextResponse.json(
          { error: "Self-registration is disabled. Ask the administrator to create an account." },
          { status: 403 }
        );
      }

      const { username, password: userPassword } = body;
      if (typeof username !== 'string' || typeof userPassword !== 'string' || !username || !userPassword) {
        return NextResponse.json({ error: "Username and password are required" }, { status: 400 });
      }

      // The name becomes a path segment (`/home/<name>`), an owner column and a
      // share-token creator, so it is held to a plain alphabet rather than to a
      // minimum length alone.
      if (!USERNAME_PATTERN.test(username) || userPassword.length < MIN_PASSWORD_LENGTH) {
        return NextResponse.json(
          { error: `Username must be 3–64 letters, digits, ".", "_" or "-", and password at least ${MIN_PASSWORD_LENGTH} characters` },
          { status: 400 }
        );
      }

      // `admin` is reserved alongside ADMIN_USERNAME: it is the name the Telegram
      // login signs admin cookies for, and share links made under it are trusted
      // as the admin's.
      const adminUsername = process.env['ADMIN_USERNAME'] || 'admin';
      const lowered = username.toLowerCase();
      if (lowered === adminUsername.toLowerCase() || lowered === 'admin') {
        return NextResponse.json({ error: "Username is reserved" }, { status: 400 });
      }

      const { getUserByUsername, createUser } = await import("@/lib/auth/userDb");
      const existing = getUserByUsername(username);
      if (existing) {
        return NextResponse.json({ error: "Username already exists" }, { status: 400 });
      }

      // Deleting an account leaves its files in place, still owned by its name,
      // for the admin to deal with. A new account under that name would own them
      // — and revive the old share links — so the name stays taken until they
      // are gone.
      const { hasItemsOwnedBy } = await import("@/lib/diskIndex/db");
      if (await hasItemsOwnedBy(username)) {
        return NextResponse.json({ error: "Username already exists" }, { status: 400 });
      }

      try {
        createUser(username, userPassword);
      } catch (error) {
        // Two registrations racing for one name: the second hits the primary key.
        if (getUserByUsername(username)) {
          return NextResponse.json({ error: "Username already exists" }, { status: 400 });
        }
        throw error;
      }
      return NextResponse.json({ ok: true });
    }

    // Everything below signs this server in to Telegram, which rebinds the
    // whole disk to another account. Only an admin may do that — except on a
    // fresh install, where there is no session and no admin yet.
    const telegramAuthAllowed = await canPerformTelegramLogin(req);
    if (!telegramAuthAllowed) {
      return NextResponse.json(
        { error: "Сначала войдите как администратор на вкладке «Вход пользователя»." },
        { status: 403 }
      );
    }

    if (!apiId || !apiHash) {
      return NextResponse.json({ error: "Missing TELEGRAM_API_ID or TELEGRAM_API_HASH on server" }, { status: 500 });
    }

    const sessionToUse = new StringSession(tempSession || "");
    const client = new TelegramClient(sessionToUse, apiId, apiHash, {
      connectionRetries: 5,
    });

    await client.connect();

    if (action === "sendCode") {
      if (!phoneNumber) return NextResponse.json({ error: "Phone number is required" }, { status: 400 });

      const result = await requestLoginCode(client, phoneNumber);

      return NextResponse.json({
        phoneCodeHash: result.phoneCodeHash,
        isCodeViaApp: result.isCodeViaApp,
        deliveryMethod: result.deliveryMethod,
        message: result.message,
        tempSession: client.session.save(),
      });
    }

    if (action === "qrStart") {
      cleanupQrSessions();

      const qrClient = new TelegramClient(new StringSession(""), apiId, apiHash, {
        connectionRetries: 5,
      });

      await qrClient.connect();
      const result = await exportQrLoginToken(qrClient);
      const qrSessionId = crypto.randomUUID();
      const expiresAt = result.expires * 1000;
      const session: QrLoginSession = {
        client: qrClient,
        token: Buffer.from(result.token),
        expiresAt,
        updateReceived: false,
        createdAt: Date.now(),
      };

      qrClient.addEventHandler((update) => {
        if (update instanceof Api.UpdateLoginToken) {
          session.updateReceived = true;
        }
      });

      qrLoginSessions.set(qrSessionId, session);

      return NextResponse.json({
        qrSessionId,
        qrLink: getQrLink(session.token),
        expiresAt,
      });
    }

    if (action === "qrPoll") {
      cleanupQrSessions();
      const { qrSessionId } = body;
      if (!qrSessionId) return NextResponse.json({ error: "Missing QR session" }, { status: 400 });

      const session = qrLoginSessions.get(qrSessionId);
      if (!session) {
        return NextResponse.json({ expired: true }, { status: 410 });
      }

      if (!session.updateReceived && session.expiresAt > Date.now()) {
        return NextResponse.json({ authenticated: false, expiresAt: session.expiresAt });
      }

      const result = await finalizeQrLogin(session.client, session.token);
      qrLoginSessions.delete(qrSessionId);

      if ('requiresPassword' in result) {
        return NextResponse.json(result);
      }

      await persistTelegramSession(result.finalSession);
      const res = NextResponse.json({ finalSession: result.finalSession });
      return setSessionCookie(res);
    }

    if (action === "signIn") {
      if (!phoneNumber || !phoneCodeHash || !phoneCode || !tempSession) {
        return NextResponse.json({ error: "Missing required sign-in parameters" }, { status: 400 });
      }

      try {
        await client.invoke(
          new Api.auth.SignIn({
            phoneNumber,
            phoneCodeHash,
            phoneCode,
          })
        );
      } catch (err: any) {
        if (err.message && err.message.includes("SESSION_PASSWORD_NEEDED")) {
          return NextResponse.json({
            requiresPassword: true,
            tempSession: client.session.save()
          });
        }
        throw err;
      }

      const finalSession = client.session.save() as unknown as string;
      await persistTelegramSession(finalSession);
      const res = NextResponse.json({ finalSession });
      return setSessionCookie(res);
    }

    if (action === "checkPassword") {
      if (!password || !tempSession) {
        return NextResponse.json({ error: "Missing required password parameters" }, { status: 400 });
      }

      try {
        await client.signInWithPassword(
          { apiId, apiHash },
          {
            password: async () => password,
            onError: (e: Error) => { throw e; }
          }
        );

        const finalSession = client.session.save() as unknown as string;
        await persistTelegramSession(finalSession);
        const res = NextResponse.json({ finalSession });
        return setSessionCookie(res);
      } catch (err) {
        return handleApiError(err, 'auth checkPassword');
      }
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (error) {
    return handleApiError(error, 'auth POST');
  }
}
