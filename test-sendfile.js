const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
require('dotenv').config({ path: '.env.local' });

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = process.env.TELEGRAM_API_HASH;
const sessionString = process.env.TELEGRAM_SESSION;

async function main() {
  const session = new StringSession(sessionString);
  const client = new TelegramClient(session, apiId, apiHash, { connectionRetries: 5 });
  await client.connect();

  const dialogs = await client.getDialogs({ limit: 10 });
  let testMsg;
  for (const d of dialogs) {
    const msgs = await client.getMessages(d.entity, { limit: 10 });
    for (const m of msgs) {
      if (m.media && (m.media.document || m.media.photo)) {
        testMsg = m;
        break;
      }
    }
    if (testMsg) break;
  }

  if (testMsg) {
    try {
      const sent = await client.sendFile('me', {
        file: testMsg,
        caption: "Test new caption directly"
      });
      console.log("Success! Sent ID:", sent.id);
    } catch (e) {
      console.log("Failed:", e.message);
    }
  } else {
    console.log("No media message found");
  }
  process.exit(0);
}
main();
