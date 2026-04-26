import { NextRequest, NextResponse } from "next/server";
import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions";
import { clearSessionCookie, setSessionCookie, verifyAppSessionCookie } from "@/lib/auth/session";

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = process.env.TELEGRAM_API_HASH as string;

function unauthorizedResponse(message = 'Not authenticated') {
  return NextResponse.json({ authenticated: false, error: message }, { status: 401 });
}

export async function GET(req: NextRequest) {
  const cookie = req.cookies.get('ud_session')?.value;
  return NextResponse.json({ authenticated: verifyAppSessionCookie(cookie) });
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

      const result = await client.invoke(
        new Api.auth.SendCode({
          phoneNumber,
          apiId,
          apiHash,
          settings: new Api.CodeSettings({
            allowFlashcall: false,
            currentNumber: true,
            allowAppHash: true,
          }),
        })
      );

      return NextResponse.json({
        phoneCodeHash: (result as any).phoneCodeHash,
        tempSession: client.session.save()
      });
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

      const res = NextResponse.json({ finalSession: client.session.save() });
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

        const res = NextResponse.json({ finalSession: client.session.save() as unknown as string });
        return setSessionCookie(res);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        return NextResponse.json({ error: message }, { status: 500 });
      }
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
