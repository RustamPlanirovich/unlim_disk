const { TelegramClient } = require("telegram");
const client = new TelegramClient("dummy", 123, "123", {});
const authMethods = require("telegram/client/auth");
console.log(Object.keys(authMethods));
