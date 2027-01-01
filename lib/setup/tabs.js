import { make } from "./common.js";

const tabs = new Map();
let active = null;
let previous = null;

const all = root => root.querySelectorAll("nav.tabs [data-tab], .tab[data-tab]");

function show(root, id) {
  for (const element of all(root)) element.classList.toggle("active", element.dataset.tab === id);
}

function sync() {
  const root = document.getElementById("setup-packages");
  const nav = root?.querySelector("nav.tabs");
  if (!nav) return;
  for (const [id, { label, icon, panel }] of tabs) {
    if (!nav.querySelector(`[data-tab="${id}"]`)) {
      const tab = make("h2", { className: "item divider", tabIndex: 0 },
        make("i", { className: `fa-solid ${icon} tab-icon` }),
        make("span", { className: "tab-title", textContent: label }));
      tab.dataset.tab = id;
      nav.append(tab);
    }
    if (panel.parentElement !== root) root.append(panel);
  }
  if (active && !nav.querySelector(`[data-tab="${active}"]`).classList.contains("active")) enter(root, active);
}

function enter(root, id) {
  for (const element of root.querySelectorAll("nav.tabs [data-tab].active")) {
    if (!tabs.has(element.dataset.tab)) previous = element.dataset.tab;
  }
  active = id;
  show(root, id);
}

function onTab(event) {
  const tab = event.target.closest?.("#setup-packages nav.tabs [data-tab]");
  if (!tab) return;
  const root = tab.closest("#setup-packages");
  const { tab: id } = tab.dataset;
  if (!tabs.has(id)) {
    if (active && event.type === "click") {
      active = null;
      show(root, previous);
    }
    return;
  }
  if (event.type === "keydown" && !["Enter", " "].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (active === id) return;
  enter(root, id);
  tabs.get(id).open(tabs.get(id).panel);
}

export function addTab(definition) {
  const panel = make("section", { id: definition.id, className: "tab launcher-panel" });
  panel.dataset.tab = definition.id;
  const first = !tabs.size;
  tabs.set(definition.id, { ...definition, panel });
  if (first) {
    document.addEventListener("click", onTab, true);
    document.addEventListener("keydown", onTab, true);
    new MutationObserver(sync).observe(document.body, { childList: true, subtree: true });
  }
  sync();
}
