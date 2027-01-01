import { openAccounts } from "./accounts.mjs";
import { createDiscord } from "./discord.mjs";
import { installLogins } from "./routes.mjs";

export default {
  title: "Logins",
  client: "client.js",
  async start({ settings, openDatabase, log, listGames, listPlayers, removePlayer }) {
    const accounts = await openAccounts(openDatabase());
    return {
      attach(server, web) {
        let discord = null;
        try {
          if (settings.discord) discord = createDiscord(settings.discord, web.prefix);
        } catch (error) {
          log(`Discord login is off: ${error.message}`);
        }
        if (discord) log(`Discord login is on. Its redirect address is ${discord.redirect}`);
        installLogins(server, web, accounts, log, { discord, listGames, listPlayers, removePlayer });
      }
    };
  }
};
