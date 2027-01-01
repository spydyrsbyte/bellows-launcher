import { base, call, home, make } from "./common.js";

let panel = null;
let busy = false;

export const versionsTab = {
  id: "launcher-versions",
  label: "Versions",
  icon: "fa-code-branch",
  open(element) {
    panel = element;
    if (!busy) refresh();
  }
};

function message(text) {
  panel.replaceChildren(make("p", { role: "status", textContent: text }));
}

async function refresh(error) {
  message("Loading…");
  try {
    const { versions, other, defaults, adding, notice, job } = await call("versions");
    const problem = error ?? (job?.state === "failed" ? job.error : notice);
    panel.replaceChildren(
      make("p", { role: "status", textContent: problem ?? "" }),
      ...versions.map(section),
      ...(other.length ? [section({ label: "Other games", detail: "No version in the launcher matches these.", games: other })] : []),
      ...(defaults || adding ? [managing(defaults, adding)] : []));
  } catch (failure) {
    message(failure.message);
  }
}

function section(entry) {
  const detail = entry.error ?? entry.detail ?? `Version ${entry.version}`;
  const row = make("div", { className: "launcher-row" },
    make("div", { className: "launcher-name" }, make("strong", { textContent: entry.label }), detail));
  if (entry.version) {
    const button = make("button", { type: "button", textContent: entry.current ? "Running" : "Switch", disabled: entry.current });
    button.addEventListener("click", () => start("switch", { label: entry.label }));
    row.append(button);
  }
  if (entry.settings) {
    const edit = make("button", { type: "button", textContent: "Edit" });
    edit.addEventListener("click", () => editVersion(entry.label, entry.settings, entry.removable ? "removable" : ""));
    row.append(edit);
  }
  const games = make("ul", { className: "launcher-games" }, ...(entry.games ?? []).map(item => game(item, entry)));
  if (!entry.games) games.append(make("li", { textContent: "Switch to this version to see its games." }));
  else if (!entry.games.length && !entry.error) games.append(make("li", { textContent: "No games yet." }));
  return make("section", {}, row, games);
}

function managing(defaults, adding) {
  const actions = make("div", { className: "launcher-actions" });
  const button = (text, ...form) => {
    const element = make("button", { type: "button", textContent: text });
    element.addEventListener("click", () => editVersion(...form));
    actions.append(element);
  };
  if (adding) button("Add a version", "", adding, "new");
  if (defaults) button("Edit defaults", ".default", defaults, "defaults");
  return actions;
}

function editVersion(label, settings, kind) {
  const fields = {};
  const field = (name, text, value, hint) => {
    fields[name] = make("input", { type: "text", value, autocomplete: "off", spellcheck: false });
    return make("label", {}, text, fields[name], ...(hint ? [make("small", { textContent: hint })] : []));
  };
  const problem = make("p", { role: "alert" });
  const save = make("button", { type: "submit", textContent: "Save" });
  const cancel = make("button", { type: "button", textContent: "Cancel" });
  const actions = make("div", { className: "launcher-actions" }, save, cancel);
  const title = { new: "Add a version", defaults: "Defaults for every version" }[kind] ?? `Edit ${label}`;
  const blank = kind === "defaults" ? "Leave empty to use Foundry's own setting." : "Leave empty to use the default.";
  const form = make("form", { className: "launcher-confirm" },
    make("strong", { textContent: title }),
    ...(kind === "new" ? [field("label", "Name", "")] : []),
    ...("location" in settings ? [field("location", "Foundry folder", settings.location)] : []),
    ...("data" in settings ? [field("data", "Data folder", settings.data, blank)] : []),
    ...("port" in settings ? [field("port", "Port", String(settings.port), blank)] : []),
    ...(kind === "new" ? [] : [make("p", { textContent: "Changes apply the next time this version starts." })]),
    problem, actions);

  const send = async (action, body) => {
    problem.textContent = "";
    try {
      await call(action, body);
      refresh();
    } catch (error) {
      problem.textContent = error.message;
    }
  };
  if (kind === "removable") {
    const remove = make("button", { type: "button", textContent: "Remove from launcher" });
    remove.addEventListener("click", () => {
      if (remove.dataset.sure) return send("remove", { label });
      remove.dataset.sure = "1";
      remove.textContent = "Click again to remove";
      problem.textContent = "This only takes it off the list. No files are deleted.";
    });
    actions.append(remove);
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    const { label: name, ...rest } = fields;
    const values = Object.fromEntries(Object.entries(rest).map(([key, input]) => [key, input.value]));
    send("save", { label: name ? name.value.trim() : label, settings: values, create: kind === "new" });
  });
  cancel.addEventListener("click", () => refresh());
  panel.replaceChildren(form);
  Object.values(fields)[0].focus();
}

function cover(sources) {
  const remaining = [...sources, "ui/anvil-bg.png"];
  const image = make("img", { alt: "", width: 140, height: 100, loading: "lazy" });
  const next = () => {
    if (remaining.length) image.src = new URL(remaining.shift(), home).href;
  };
  image.addEventListener("error", next);
  next();
  return image;
}

function game(entry, version) {
  const content = [cover(entry.covers ?? []), make("span", { className: "launcher-title", textContent: entry.title })];
  const item = make("li");
  if (version.version) {
    const play = make("button", { type: "button", className: "launcher-play", title: `Open ${entry.title}` }, ...content);
    play.addEventListener("click", () => start("play", { label: version.label, game: entry.id }, entry.title));
    item.append(play);
  } else item.append(...content);
  for (const target of entry.targets ?? []) {
    const button = make("button", { type: "button", textContent: `Update to ${target.label}` });
    button.addEventListener("click", () => confirmUpdate(entry, target));
    item.append(button);
  }
  return item;
}

function confirmUpdate(entry, target) {
  const go = make("button", { type: "button", textContent: "Back up and update" });
  const cancel = make("button", { type: "button", textContent: "Cancel" });
  go.addEventListener("click", () => start("update", { label: target.label, game: entry.id }));
  cancel.addEventListener("click", () => refresh());
  panel.replaceChildren(make("div", { className: "launcher-confirm" },
    make("p", { textContent: `Update ${entry.title} to ${target.label} (${target.version})?` }),
    make("p", { textContent: "The game and its system are backed up first. Once you open it in the new version, the only way back is that backup." }),
    ...(target.warning ? [make("p", {}, make("strong", { textContent: target.warning }))] : []),
    make("div", { className: "launcher-actions" }, go, cancel)));
  cancel.focus();
}

async function start(action, body, title) {
  busy = true;
  const doing = title ? `Opening ${title}…` : `Starting ${body.label}…`;
  message(action === "update" ? "Backing up the game…" : doing);
  try {
    const { instance } = await call(action, body);
    await wait(doing, instance);
  } catch (error) {
    busy = false;
    refresh(error.message);
  }
}

async function wait(doing, instance) {
  for (;;) {
    await new Promise(done => setTimeout(done, 1500));
    let response;
    try {
      response = await fetch(new URL("versions", base));
    } catch {
      message(doing);
      continue;
    }
    const now = response.headers.get("X-Launcher-Instance");
    if (!now || (now !== instance && response.headers.get("X-Launcher-State") === "busy")) continue;
    const job = now === instance ? (await response.json()).job : null;
    if (now !== instance || job?.state === "done") {
      location.href = home;
      return;
    }
    if (job?.state === "failed") throw new Error(job.error);
    if (job?.state === "switching") message(doing);
  }
}
