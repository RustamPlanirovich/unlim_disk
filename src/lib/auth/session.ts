const SESSION_COOKIE = 'ud_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

function getSecret(): string {
  const explicitSecret = process.env['APP_SESSION_SECRET'];
  if (explicitSecret) return explicitSecret;

  const telegramApiHash = process.env['TELEGRAM_API_HASH'];
  if (telegramApiHash) return `telegram-api-hash:${telegramApiHash}`;

  return `telegram-session:${process.env['TELEGRAM_SESSION'] || ''}`;
}

export function hasConfiguredTelegramSession(): boolean {
  return Boolean(process.env['TELEGRAM_SESSION']);
}

export function hasLocalConfiguredTelegramSession(requestUrl: string): boolean {
  if (!hasConfiguredTelegramSession()) return false;

  try {
    const { hostname } = new URL(requestUrl);
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
  } catch {
    return false;
  }
}

function getLegacySecrets(): string[] {
  const apiHash = process.env['TELEGRAM_API_HASH'] || '';
  const telegramSession = process.env['TELEGRAM_SESSION'] || '';
  const legacySecret = `${apiHash}:${telegramSession}`;
  const currentSecret = getSecret();

  return legacySecret && legacySecret !== currentSecret ? [legacySecret] : [];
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

export async function createAppSessionCookie(): Promise<string> {
  const payload = JSON.stringify({ v: 1, iat: Date.now(), exp: Date.now() + SESSION_TTL_MS });
  const encoded = base64urlEncode(payload);
  return `${encoded}.${await hmac(encoded)}`;
}

export async function verifyAppSessionCookie(value?: string | null): Promise<boolean> {
  if (!value) return false;
  const [encoded, sig] = value.split('.');
  if (!encoded || !sig) return false;

  const secrets = [getSecret(), ...getLegacySecrets()];
  let validSignature = false;
  for (const secret of secrets) {
    const expected = await hmac(encoded, secret);
    if (signaturesMatch(expected, sig)) {
      validSignature = true;
      break;
    }
  }
  if (!validSignature) return false;

  try {
    const parsed = JSON.parse(base64urlDecode(encoded)) as { exp?: number };
    return typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

export async function getAppSession(req: { cookies: { get(name: string): { value: string } | undefined } }): Promise<boolean> {
  const cookie = req.cookies.get(SESSION_COOKIE)?.value;
  return verifyAppSessionCookie(cookie);
}

export async function setSessionCookie<T extends { cookies: { set(name: string, value: string, options: any): void } }>(res: T): Promise<T> {
  res.cookies.set(SESSION_COOKIE, await createAppSessionCookie(), {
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
