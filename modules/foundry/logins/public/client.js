import { accountsTab } from "./accounts.js";
import { showLogin } from "./login.js";

export default function start({ page, addStyles, addTab }) {
  addStyles(new URL("logins.css", import.meta.url));
  if (page === "setup") addTab(accountsTab);
  else return showLogin(page === "join" ? "join" : "admin");
}
