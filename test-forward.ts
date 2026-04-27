import { getTelegramClient } from './src/lib/telegram/client.js';

async function main() {
  const client = await getTelegramClient();
  const sourceGroupId = "-1002447938363"; // Let's just test getMessages and editMessage
  
  // We need valid source and target group IDs.
  // Instead of testing live forwarding, let's just observe what happens if editMessage fails.
  // If editMessage fails, it throws.
}
