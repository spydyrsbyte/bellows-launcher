import { addStyles, base } from "./common.js";
import { addTab } from "./tabs.js";
import { versionsTab } from "./versions.js";

const page = ["setup", "join", "auth"].find(name => document.body.classList.contains(name))
  ?? (location.pathname.endsWith("/game") ? "game" : undefined);

if (page) {
  if (page !== "game") addStyles(new URL("setup.css", base));
  if (page === "setup") addTab(versionsTab);
  const launcher = { page, base, addStyles, addTab };
  const response = await fetch(new URL(page === "game" ? "modules?page=game" : "modules", base));
  for (const client of await response.json()) {
    try {
      const { default: start } = await import(new URL(`modules/${client}`, base));
      await start(launcher);
    } catch (error) {
      console.error(`Launcher module ${client} failed`, error);
    }
  }
}
