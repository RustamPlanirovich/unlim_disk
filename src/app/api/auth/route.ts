import "@/lib/env";
import { NextRequest, NextResponse } from "next/server";
import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions";
import { clearSessionCookie, hasLocalConfiguredTelegramSession, setSessionCookie, verifyAppSessionCookie } from "@/lib/auth/session";
import { handleApiError } from "@/lib/api-error";
import { resetTelegramClient } from "@/lib/telegram/client";
import { saveStoredTelegramSession } from "@/lib/telegram/sessionStorage";

const apiId = Number(process.env["TELEGRAM_API_ID"]);
const apiHash = process.env["TELEGRAM_API_HASH"] as string;
const QR_SESSION_TTL_MS = 1000 * 60 * 3;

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

async function persistTelegramSession(session: string): Promise<void> {
  saveStoredTelegramSession(session);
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

function unauthorizedResponse(message = 'Not authenticated') {
  return NextResponse.json({ authenticated: false, error: message }, { status: 401 });
}

export async function GET(req: NextRequest) {
  const cookie = req.cookies.get('ud_session')?.value;
  return NextResponse.json({ authenticated: hasLocalConfiguredTelegramSession(req.url) || (await verifyAppSessionCookie(cookie)) });
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { action, phoneNumber, phoneCodeHash, phoneCode, password, tempSession } = body;

    if (action === 'logout') {
      return clearSessionCookie(NextResponse.json({ ok: true }));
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
