const SESSION_COOKIE = 'ud_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

function getSecret(): string {
  const explicitSecret = process.env['APP_SESSION_SECRET'];
  if (explicitSecret) return explicitSecret;

  // Falling back to the Telegram credentials means anyone who learns the API
  // hash can forge admin cookies. Tolerated in dev, never in production.
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      'APP_SESSION_SECRET is not set. Generate one with `openssl rand -hex 32` ' +
      'and add it to .env.local before starting the server in production.'
    );
  }

  const telegramApiHash = process.env['TELEGRAM_API_HASH'];
  if (telegramApiHash) return `telegram-api-hash:${telegramApiHash}`;

  return `telegram-session:${process.env['TELEGRAM_SESSION'] || ''}`;
}

export function hasConfiguredTelegramSession(): boolean {
  return Boolean(process.env['TELEGRAM_SESSION']);
}

/**
 * Whether the "trusted local operator" shortcut is enabled at all.
 *
 * The hostname of an incoming request comes from the client-controlled Host
 * header, so it can never be used as an authorization signal on its own — a
 * reverse proxy that forwards `Host: 127.0.0.1` (nginx does this by default)
 * would hand admin rights to the whole internet. The shortcut is therefore
 * gated behind an explicit opt-in that defaults to off in production.
 */
function isLocalAdminBypassEnabled(): boolean {
  const flag = process.env['LOCAL_ADMIN_BYPASS'];
  if (flag === '1' || flag === 'true') return true;
  if (flag === '0' || flag === 'false') return false;
  return process.env['NODE_ENV'] !== 'production';
}

export function hasLocalConfiguredTelegramSession(requestUrl: string): boolean {
  if (!isLocalAdminBypassEnabled()) return false;
  if (!hasConfiguredTelegramSession()) return false;

  try {
    const { hostname } = new URL(requestUrl);
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
  } catch {
    return false;
  }
}

function base64urlEncode(input: string): string {
  return Buffer.from(input).toString('base64url');
}

function base64urlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf-8');
}

async function hmac(input: string, secret = getSecret()): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(input));
  return Buffer.from(sig).toString('base64url');
}

function signaturesMatch(expected: string, sig: string): boolean {
  if (expected.length !== sig.length) return false;

  const expectedBytes = new TextEncoder().encode(expected);
  const sigBytes = new TextEncoder().encode(sig);
  let diff = 0;
  for (let i = 0; i < expectedBytes.length; i++) {
    const expectedByte = expectedBytes[i];
    const sigByte = sigBytes[i];
    if (expectedByte === undefined || sigByte === undefined) return false;
    diff |= expectedByte ^ sigByte;
  }
  return diff === 0;
}

export interface SessionData {
  username: string;
  role: 'admin' | 'user';
}

export async function createAppSessionCookie(username = 'admin', role: 'admin' | 'user' = 'admin'): Promise<string> {
  const payload = JSON.stringify({ v: 1, iat: Date.now(), exp: Date.now() + SESSION_TTL_MS, username, role });
  const encoded = base64urlEncode(payload);
  return `${encoded}.${await hmac(encoded)}`;
}

export async function getSessionData(value?: string | null): Promise<SessionData | null> {
  if (!value) return null;
  const [encoded, sig] = value.split('.');
  if (!encoded || !sig) return null;

  // One key only. A second, "legacy" key built from `TELEGRAM_API_HASH` and
  // `TELEGRAM_SESSION` used to be accepted as well — in production too, and with
  // the env session now only a bootstrap seed it was usually just "<apiHash>:",
  // so knowing the API hash was enough to sign an admin cookie.
  const expected = await hmac(encoded, getSecret());
  if (!signaturesMatch(expected, sig)) return null;

  try {
    const parsed = JSON.parse(base64urlDecode(encoded)) as { exp?: unknown; username?: unknown; role?: unknown };
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) return null;
    // Every cookie this server issues names both. A payload missing either is
    // not one of ours, and must not fall back to the most privileged reading.
    if (typeof parsed.username !== 'string' || parsed.username === '') return null;
    if (parsed.role !== 'admin' && parsed.role !== 'user') return null;
    return { username: parsed.username, role: parsed.role };
  } catch {
    return null;
  }
}

export async function verifyAppSessionCookie(value?: string | null): Promise<boolean> {
  const data = await getSessionData(value);
  return data !== null;
}

export async function getAppSession(req: { cookies: { get(name: string): { value: string } | undefined } }): Promise<boolean> {
  const cookie = req.cookies.get(SESSION_COOKIE)?.value;
  return verifyAppSessionCookie(cookie);
}

export async function setSessionCookie<T extends { cookies: { set(name: string, value: string, options: any): void } }>(res: T, username = 'admin', role: 'admin' | 'user' = 'admin'): Promise<T> {
  res.cookies.set(SESSION_COOKIE, await createAppSessionCookie(username, role), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['NODE_ENV'] === 'production',
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  });
  return res;
}

export function clearSessionCookie<T extends { cookies: { set(name: string, value: string, options: any): void } }>(res: T): T {
  res.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['NODE_ENV'] === 'production',
    path: '/',
    maxAge: 0,
  });
  return res;
}
