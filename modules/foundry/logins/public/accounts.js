import { call, make } from "../../common.js";

const ROLES = { 1: "Player", 2: "Trusted player", 3: "Assistant GM", 4: "GM" };

let panel = null;
let opened = null;
let search = "";

export const accountsTab = {
  id: "launcher-accounts",
  label: "Accounts",
  icon: "fa-users",
  async open(element) {
    panel = element;
    opened = null;
    search = "";
    panel.replaceChildren(make("p", { role: "status", textContent: "Loading…" }));
    try {
      show(await call("account/list"));
    } catch (error) {
      panel.replaceChildren(make("p", { role: "status", textContent: error.message }));
    }
  }
};

function button(text, action) {
  const element = make("button", { type: "button", textContent: text });
  element.addEventListener("click", () => action(element));
  return element;
}

function show(state, problem = "") {
  const run = async (action, body) => {
    try {
      show(await call(`account/${action}`, body));
    } catch (error) {
      show(state, error.message);
    }
  };
  const { accounts } = state;
  const find = make("input", { type: "search", placeholder: `Search ${accounts.length} accounts`, ariaLabel: "Search accounts", value: search });
  const people = make("div", { className: "launcher-people" }, ...accounts.flatMap(account => person(account, state, run)));
  const filter = () => {
    search = find.value;
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    for (const account of accounts) {
      const text = [account.name, ...account.links.flatMap(link => [link.name, link.title])].join(" ").toLowerCase();
      for (const element of people.querySelectorAll(`[data-of="${account.id}"]`)) element.hidden = !words.every(word => word === account.discord || text.includes(word));
    }
  };
  find.addEventListener("input", filter);
  filter();
  panel.replaceChildren(
    make("div", { className: "launcher-bar" }, find, button("Add an account", () => addForm(state))),
    make("p", { role: "status", textContent: problem }),
    accounts.length ? people : make("p", { textContent: "No accounts yet. Foundry's own logins work as usual." }));
}

function icon(name, label, action) {
  const element = button("", action);
  element.className = "launcher-icon";
  element.title = label;
  element.ariaLabel = label;
  element.append(make("i", { className: `fa-solid ${name}` }));
  return element;
}

function picture(account) {
  const letter = make("span", { className: "launcher-picture", ariaHidden: "true", textContent: [...account.name][0].toUpperCase() });
  if (!account.discord || !account.avatar) return letter;
  const image = make("img", {
    className: "launcher-picture", alt: "", loading: "lazy", referrerPolicy: "no-referrer",
    src: `https://cdn.discordapp.com/avatars/${account.discord}/${account.avatar}.webp?size=64`
  });
  image.addEventListener("error", () => image.replaceWith(letter));
  return image;
}

function person(account, state, run) {
  const open = opened === account.id;
  const name = button("", () => {
    opened = open ? null : account.id;
    show(state);
    panel.querySelector(`[data-account="${account.id}"]`)?.focus();
  });
  name.className = "launcher-person";
  name.title = account.name;
  name.dataset.account = account.id;
  name.ariaExpanded = String(open);
  name.append(picture(account), make("span", { className: "launcher-label", textContent: account.name }));
  const label = `${account.banned ? "Unban" : "Ban"} ${account.name}`;
  const ban = icon(account.banned ? "fa-lock-open" : "fa-ban", label, () => {
    if (account.banned || ban.dataset.sure) return run("ban", { id: account.id, banned: !account.banned });
    ban.dataset.sure = "1";
    ban.textContent = "Ban?";
    ban.ariaLabel = `Click again to ban ${account.name}`;
  });
  ban.addEventListener("blur", () => {
    if (!ban.dataset.sure) return;
    delete ban.dataset.sure;
    ban.ariaLabel = label;
    ban.replaceChildren(make("i", { className: "fa-solid fa-ban" }));
  });
  const tile = make("div", { className: "launcher-tile" }, name, ban);
  tile.classList.toggle("launcher-open", open);
  tile.classList.toggle("launcher-banned", account.banned);
  const parts = [tile, ...(open ? [details(account, state, run)] : [])];
  for (const part of parts) part.dataset.of = account.id;
  return parts;
}

function details(account, state, run) {
  const notes = [
    account.banned && "Banned",
    account.admin && "Administrator",
    account.discord && `Discord ID ${account.discord}`,
    account.discord && !state.discord && "Discord login is not set up",
    account.waiting && "Has not set their own password yet"
  ].filter(Boolean).join(". ");
  const remove = button("Remove account", element => {
    if (element.dataset.sure) return run("remove", { id: account.id });
    element.dataset.sure = "1";
    element.textContent = "Click again to remove";
  });
  const links = account.links.map(link => make("li", {},
    make("span", { textContent: `${link.name} - ${link.title}` }),
    icon("fa-link", `Unlink ${link.name}. They stay in the game`, () => run("unlink", { id: account.id, world: link.world, user: link.user })),
    icon("fa-xmark", `Remove ${link.name} from ${link.title}`, () => removeForm(state, account, link))));
  return make("div", { className: "launcher-details" },
    ...(notes ? [make("p", { textContent: notes })] : []),
    ...(links.length ? [make("ul", { className: "launcher-links" }, ...links)] : []),
    make("div", { className: "launcher-actions" },
      button("Link to a game", () => linkForm(state, account)),
      ...(state.discord || account.discord ? [button("Discord ID", () => discordForm(state, account))] : []),
      button(account.hasPassword ? "Reset password" : "Set password", () => passwordForm(state, account)),
      button(account.admin ? "Remove admin" : "Make admin", () => run("admin", { id: account.id, admin: !account.admin })),
      remove));
}

function removeForm(state, account, link) {
  form(state, `Remove ${link.name} from ${link.title}?`, [
    make("p", { textContent: `This deletes the user ${link.name} from the game itself. Their characters stay in the game, and ${account.name} keeps this account.` })
  ], () => call("account/remove-player", { id: account.id, world: link.world, user: link.user }), "Remove player");
}

function form(state, title, fields, send, action = "Save") {
  const problem = make("p", { role: "alert" });
  const save = make("button", { type: "submit", textContent: action });
  const element = make("form", { className: "launcher-confirm" },
    make("strong", { textContent: title }), ...fields, problem,
    make("div", { className: "launcher-actions" }, save, button("Cancel", () => show(state))));
  element.addEventListener("submit", async event => {
    event.preventDefault();
    save.disabled = true;
    problem.textContent = "";
    try {
      show(await send());
    } catch (error) {
      problem.textContent = error.message;
      save.disabled = false;
    }
  });
  panel.replaceChildren(element);
  element.querySelector("input, select")?.focus();
  return problem;
}

const passwordInput = required => make("input", { type: "text", autocomplete: "off", minLength: 8, required });
const discordInput = value => make("input", { type: "text", autocomplete: "off", inputMode: "numeric", value: value ?? "" });
const discordLabel = input => make("label", {}, "Discord ID", input,
  make("small", { textContent: "In Discord, right-click the person and choose Copy User ID. If that is missing, turn on Developer Mode in Discord's Advanced settings." }));

function addForm(state) {
  const name = make("input", { type: "text", autocomplete: "off", maxLength: 40, required: true });
  const discord = discordInput();
  const password = passwordInput(!state.discord);
  const admin = make("input", { type: "checkbox" });
  form(state, "Add an account", [
    make("label", {}, "Name", name),
    ...(state.discord ? [discordLabel(discord)] : []),
    make("label", {}, state.discord ? "Temporary password (not needed with a Discord ID)" : "Temporary password", password,
      make("small", { textContent: "They choose their own password the first time they log in with it." })),
    make("label", { className: "launcher-check" }, admin, "Administrator: can use this setup screen")
  ], () => call("account/create", { name: name.value, password: password.value, discord: discord.value, admin: admin.checked }));
}

function passwordForm(state, account) {
  const password = passwordInput(true);
  form(state, `New password for ${account.name}`, [
    make("label", {}, "Temporary password", password,
      make("small", { textContent: "They choose their own password the first time they log in with it." }))
  ], () => call("account/reset", { id: account.id, password: password.value }));
}

function discordForm(state, account) {
  const discord = discordInput(account.discord);
  form(state, `Discord ID for ${account.name}`, [
    discordLabel(discord),
    ...(account.discord ? [make("p", { textContent: "Changing or clearing this logs them out." })] : [])
  ], () => call("account/discord-id", { id: account.id, discord: discord.value }));
}

function choices(select, first, entries) {
  select.replaceChildren(make("option", { value: "", textContent: first }),
    ...entries.map(([value, textContent]) => make("option", { value, textContent })));
}

async function linkForm(state, account) {
  const game = make("select", { required: true });
  const user = make("select", { required: true, disabled: true });
  choices(game, "Loading…", []);
  choices(user, "Choose a game first", []);
  const problem = form(state, `Link ${account.name} to a game`, [
    make("label", {}, "Game", game),
    make("label", {}, "User in that game", user,
      make("small", { textContent: "They will join as this user without needing its Foundry password." }))
  ], () => call("account/assign", { id: account.id, world: game.value, user: user.value }));

  game.addEventListener("change", async () => {
    const world = game.value;
    user.disabled = true;
    problem.textContent = "";
    choices(user, world ? "Loading…" : "Choose a game first", []);
    if (!world) return;
    try {
      const { players } = await call(`account/players?world=${encodeURIComponent(world)}`);
      if (game.value !== world) return;
      choices(user, players.length ? "Choose a user" : "Everyone in this game is already linked",
        players.map(player => [player.id, `${player.name} (${ROLES[player.role] ?? "Player"})`]));
      user.disabled = !players.length;
    } catch (error) {
      if (game.value !== world) return;
      choices(user, "Choose another game", []);
      problem.textContent = error.message;
    }
  });

  try {
    const linked = new Set(account.links.map(link => link.world));
    const games = (await call("account/games")).games.filter(entry => !linked.has(entry.id));
    choices(game, games.length ? "Choose a game" : "There are no more games to link", games.map(entry => [entry.id, entry.title]));
  } catch (error) {
    problem.textContent = error.message;
  }
}
