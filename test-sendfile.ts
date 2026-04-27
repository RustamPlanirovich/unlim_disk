import { getTelegramClient } from './src/lib/telegram/client.ts';

async function main() {
  const client = await getTelegramClient();
  // Get a recent message with media from one of the user's dialogs
  const dialogs = await client.getDialogs({ limit: 10 });
  let testMsg;
  let sourceId;
  for (const d of dialogs) {
    const msgs = await client.getMessages(d.entity, { limit: 10 });
    for (const m of msgs) {
      if (m.media && (m.media.document || m.media.photo)) {
        testMsg = m;
        sourceId = d.entity;
        break;
      }
    }
    if (testMsg) break;
  }

  if (testMsg) {
    console.log("Found message:", testMsg.id, "in", sourceId.id);
    try {
      const sent = await client.sendFile('me', {
        file: testMsg,
        caption: "Test new caption directly"
      });
      console.log("Success! Sent ID:", (sent as any).id);
    } catch (e: any) {
      console.log("Failed:", e.message);
    }
  } else {
    console.log("No media message found");
  }
  process.exit(0);
}
main();
