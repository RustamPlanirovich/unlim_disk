import "@/lib/env";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";

// Environment variables
const apiId = Number(process.env['TELEGRAM_API_ID']);
const apiHash = process.env['TELEGRAM_API_HASH'] as string;
const sessionString = process.env['TELEGRAM_SESSION']; 

let client: TelegramClient | null = null;
let clientInitPromise: Promise<TelegramClient> | null = null;

export const getTelegramClient = async () => {
  if (client) {
    if (!client.connected) await client.connect();
    return client;
  }
  
  if (clientInitPromise) {
    return clientInitPromise;
  }

  clientInitPromise = (async () => {
    if (!apiId || !apiHash) {
      throw new Error("Missing Telegram API credentials. Please check .env.local");
    }

    if (!sessionString) {
      throw new Error("Missing TELEGRAM_SESSION. Please run `node src/scripts/login.js` to authenticate with your phone number and generate a session string.");
    }

    const session = new StringSession(sessionString);
    const newClient = new TelegramClient(session, apiId, apiHash, {
      connectionRetries: 5,
    });

    await newClient.connect();

    // Check if we are actually authorized
    const isAuth = await newClient.checkAuthorization();
    if (!isAuth) {
        throw new Error("The session string is invalid or expired. Please re-run the login script.");
    }

    // Warm up the entity cache so we can resolve peers by ID
    await newClient.getDialogs({ limit: 500 });

    client = newClient;
    return newClient;
  })();

  return clientInitPromise;
};
