import { getTelegramClient } from './src/lib/telegram/client';

async function main() {
  const client = await getTelegramClient();
  try {
    const entity = await client.getEntity("-100199758915"); // This might fail if the ID is not correct
    console.log("Entity found:", entity.id);
  } catch (err) {
    console.error("Error:", err);
  }
  process.exit(0);
}
main();
