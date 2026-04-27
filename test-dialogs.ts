import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = process.env.TELEGRAM_API_HASH as string;
const sessionString = process.env.TELEGRAM_SESSION;

async function main() {
  const session = new StringSession(sessionString);
  const client = new TelegramClient(session, apiId, apiHash, { connectionRetries: 5 });
  await client.connect();

  console.log("Connected");
  try {
    const targetId = BigInt("-1005199758915".replace(/^-100/, ''));
    let found = false;
    // Try getEntity first
    try {
        const entity = await client.getEntity("-1005199758915");
        console.log("Found entity directly:", entity.id);
        found = true;
    } catch (e) {
        console.log("getEntity failed, falling back to iterDialogs");
        for await (const dialog of client.iterDialogs({})) {
          const eid = dialog.entity?.id;
          if (eid !== undefined && BigInt(eid) === targetId) {
            console.log("Found in dialogs!");
            found = true;
            break;
          }
        }
    }
    console.log("Found:", found);
  } catch (err) {
    console.error("Error:", err);
  }
  process.exit(0);
}
main();
