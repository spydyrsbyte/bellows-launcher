import { addScanButton } from "./scan.js";

const NO_CANVAS = "core.noCanvas";
const MARK = "launcher.phone";
const WIDTH = 560;

export default async function start({ addStyles, base }) {
  const { phone, mobile } = await (await fetch(new URL("phone", base))).json();
  if (!phone) {
    if (localStorage.getItem(MARK)) {
      localStorage.removeItem(MARK);
      localStorage.removeItem(NO_CANVAS);
      location.reload();
    } else if (mobile) addSwitch("Character sheet", "phone", document.body);
    else {
      addStyles(new URL("scan.css", import.meta.url));
      await ready();
      addScanButton(base, make);
    }
    return;
  }
  if (localStorage.getItem(NO_CANVAS) !== "true") {
    localStorage.setItem(MARK, "1");
    localStorage.setItem(NO_CANVAS, "true");
    location.reload();
    return;
  }
  document.documentElement.classList.add("launcher-phone");
  addStyles(new URL("phone.css", import.meta.url));
  fit();
  screen.orientation?.addEventListener("change", fit);
  await ready();
  game.socket.on("launcher.phone", () => location.reload());
  show();
}

function fit() {
  const sideways = matchMedia("(orientation: landscape)").matches;
  const across = sideways ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
  const width = Math.max(WIDTH, across);
  const scale = across / width;
  const set = most => document.querySelector("meta[name=viewport]")?.setAttribute("content", `width=${width}, initial-scale=${scale}, minimum-scale=${scale}, maximum-scale=${most}, user-scalable=yes`);
  set(scale);
  setTimeout(() => set(3), 500);
}

const ready = () => new Promise(resolve => {
  const look = () => globalThis.game?.ready ? resolve() : setTimeout(look, 50);
  look();
});

function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

function addSwitch(text, view, parent) {
  const button = make("button", { type: "button", className: "launcher-phone-switch", textContent: text });
  button.addEventListener("click", () => {
    document.cookie = `launcher-view=${view}; path=/; max-age=31536000; samesite=lax`;
    location.reload();
  });
  parent.append(button);
}

function show() {
  const characters = game.actors.filter(actor => actor.isOwner).sort((a, b) => a.name.localeCompare(b.name));
  const mine = game.user.character;
  const picker = make("select", { ariaLabel: "Character" }, ...characters.map(({ id, name }) => make("option", { value: id, textContent: name })));
  const last = make("button", { type: "button", textContent: "Last roll", disabled: true });
  const bar = make("header", { id: "launcher-phone-bar" }, picker, last);
  const card = make("div", { className: "launcher-phone-message" });
  const close = make("button", { type: "button", textContent: "Close" });
  const panel = make("section", { id: "launcher-phone-roll", hidden: true }, card, close);
  addSwitch("Full Foundry", "full", bar);
  document.body.append(bar, panel);

  let current = null;
  let touched = false;
  document.addEventListener("pointerdown", () => touched = true, { capture: true, once: true });
  const closeOthers = app => {
    if (!touched && app !== current?.sheet && elementOf(app)?.classList?.contains("application") && app.hasFrame !== false && app.close) app.close();
  };
  const quiet = () => ui.notifications.clear();
  quiet();
  setTimeout(quiet, 1000);
  addEventListener("resize", () => setTimeout(quiet, 100));
  const elementOf = sheet => sheet.element instanceof HTMLElement ? sheet.element : sheet.element?.[0];

  function mark(sheet) {
    const element = current && sheet === current.sheet && elementOf(sheet);
    if (element) element.dataset.launcherPhone = "sheet";
  }

  async function open(actor) {
    const old = current;
    current = actor;
    picker.value = actor.id;
    if (old && old !== actor) await old.sheet.close();
    await actor.sheet.render(true);
    const look = setInterval(() => {
      if (!elementOf(actor.sheet)) return;
      mark(actor.sheet);
      clearInterval(look);
    }, 50);
  }

  for (const hook of ["renderActorSheet", "renderActorSheetV2", "renderApplicationV2", "renderApplicationV1"]) Hooks.on(hook, mark);
  for (const hook of ["closeActorSheet", "closeActorSheetV2"]) {
    Hooks.on(hook, sheet => {
      if (sheet === current?.sheet) setTimeout(() => sheet === current?.sheet && open(current), 300);
    });
  }

  let shown = null;
  async function showMessage(message) {
    shown = message;
    const html = await (message.renderHTML?.() ?? message.getHTML());
    card.replaceChildren(html instanceof HTMLElement ? html : html[0]);
    last.disabled = false;
    panel.hidden = false;
  }
  Hooks.on("createChatMessage", (message, options, userId) => {
    if (userId === game.user.id && message.visible !== false) showMessage(message);
  });
  Hooks.on("updateChatMessage", message => {
    if (message === shown && !panel.hidden) showMessage(message);
  });

  close.addEventListener("click", () => panel.hidden = true);
  last.addEventListener("click", () => panel.hidden = !panel.hidden);
  picker.addEventListener("change", () => open(game.actors.get(picker.value)));

  Hooks.on("renderApplicationV2", closeOthers);
  for (const app of foundry.applications?.instances?.values() ?? []) if (app.hasFrame) closeOthers(app);

  if (characters.length) open(characters.includes(mine) ? mine : characters[0]);
  else document.body.append(make("p", { id: "launcher-phone-empty", textContent: "You do not own a character in this world. Ask your GM to give you one." }));
}
