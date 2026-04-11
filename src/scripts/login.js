require('dotenv').config({ path: '.env.local' });
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const input = require('input'); // npm i input

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = process.env.TELEGRAM_API_HASH;

(async () => {
  if (!apiId || !apiHash) {
    console.error("Missing TELEGRAM_API_ID or TELEGRAM_API_HASH in .env.local");
    process.exit(1);
  }

  console.log("Initializing GramJS Client...");
  
  // Create an empty session
  const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
    connectionRetries: 5,
  });

  await client.start({
    phoneNumber: async () => await input.text("Please enter your phone number (+123456789): "),
    password: async () => await input.text("Please enter your password (if you have 2FA enabled): "),
    phoneCode: async () => await input.text("Please enter the code you received along with any dashes: "),
    onError: (err) => console.log(err),
  });

  console.log("You are now connected!");
  console.log("==========================================");
  console.log("YOUR NEW SESSION STRING IS BELOW:");
  console.log("==========================================");
  console.log(client.session.save());
  console.log("==========================================");
  console.log("Copy the string above and paste it into your .env.local file as TELEGRAM_SESSION=...");
  console.log("You can now safely close this script and run the Next.js server.");
  
  process.exit(0);
})();
