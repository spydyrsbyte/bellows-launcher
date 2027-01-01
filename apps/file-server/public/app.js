import { $, askClash, dialog, icon, make, size, tell } from "./dom.js";
import { close as closeEditor, edit } from "./editor.js";
import { openMenu } from "./menu.js";
import { add, api, isBusy, setup, stopAll } from "./transfers.js";

const KINDS = {
  Image: ["fa-file-image", "webp png jpg jpeg gif svg avif bmp tiff"],
  Audio: ["fa-file-audio", "mp3 ogg wav flac m4a opus aac"],
  Video: ["fa-file-video", "mp4 webm mkv mov m4v ogv"],
  Archive: ["fa-file-zipper", "zip 7z rar gz tar tgz"],
  Code: ["fa-file-code", "js mjs cjs ts css scss less html hbs json map xml yml yaml"],
  Text: ["fa-file-lines", "txt md log csv"],
  PDF: ["fa-file-pdf", "pdf"],
  Database: ["fa-database", "db ldb"]
};
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const touch = matchMedia("(pointer: coarse)").matches;

let folder = [];
let entries = [];
let shown = [];
let chosen = new Set();
let cursor = -1;
let anchor = 0;
let sort = { by: "name", down: false };
let request = 0;
let inTrash = false;
let clipboard = null;
let dragging = null;
let lastDeleted = [];
let noticeTimer = 0;
const branches = new Map();
const opened = new Set([""]);

function describe(entry) {
  if (entry.type === "folder") return ["Folder", "fa-folder"];
  if (entry.type === "link") return ["Shortcut", "fa-link"];
  const extension = entry.name.includes(".") ? entry.name.split(".").pop().toLowerCase() : "";
  const known = Object.entries(KINDS).find(([, [, list]]) => list.split(" ").includes(extension));
  return known ? [known[0], known[1][0]] : [extension ? `${extension.toUpperCase()} file` : "File", "fa-file"];
}

const pathOf = (name, base = folder) => [...base, name].join("/");
const TRASH = "?trash";
const go = parts => { location.hash = parts.map(encodeURIComponent).join("/"); };
const where = () => location.hash.slice(1).split("/").filter(Boolean).map(part => {
  try { return decodeURIComponent(part); } catch { return part; }
});

async function load() {
  const current = ++request;
  const trash = location.hash === `#${TRASH}`;
  const next = trash ? [] : where();
  const moved = trash !== inTrash || next.join("/") !== folder.join("/");
  folder = next;
  inTrash = trash;
  document.body.classList.toggle("in-trash", trash);
  headings();
  if (moved) {
    $("filter").value = "";
    chosen.clear();
    entries = [];
    cursor = -1;
    $("message").textContent = "Loading…";
    $("rows").replaceChildren();
  }
  crumbs();
  document.body.classList.remove("tree-open");
  try {
    if (trash) {
      const { items } = await api("trash");
      if (current !== request) return;
      entries = items.map(item => ({
        ...item, key: item.id, bytes: item.size, modified: item.deleted, size: item.clears,
        kind: [item.from ? `Data/${item.from}` : "Data", describe(item)[1]]
      }));
      draw();
      return tree();
    }
    const { entries: found, space } = await api(`list?path=${encodeURIComponent(folder.join("/"))}`);
    if (current !== request) return;
    entries = found.map(entry => ({ ...entry, key: entry.name, bytes: entry.size, kind: describe(entry) }));
    $("space").textContent = `${size(space.free)} free of ${size(space.total)}`;
    remember(folder.join("/"), entries);
    draw();
    await reveal();
  } catch (error) {
    if (current !== request) return;
    entries = [];
    draw();
    $("message").textContent = error.message;
  }
}

function crumbs() {
  const parts = inTrash ? [["Trash", null]] : [["Data", []], ...folder.map((name, i) => [name, folder.slice(0, i + 1)])];
  $("crumbs").replaceChildren(...parts.flatMap(([name, target], i) => {
    const button = make("button", { type: "button", textContent: name });
    if (target) {
      button.addEventListener("click", () => go(target));
      acceptDrop(button, () => target.join("/"));
    }
    return i ? [icon("fa-chevron-right"), button] : [button];
  }));
  $("crumbs").scrollLeft = $("crumbs").scrollWidth;
  $("up").disabled = !folder.length;
}

function compare(a, b) {
  const folders = (b.type === "folder") - (a.type === "folder");
  if (folders) return folders;
  const by = sort.by === "kind" ? order.compare(a.kind[0], b.kind[0])
    : sort.by === "name" ? 0 : (a[sort.by] ?? 0) - (b[sort.by] ?? 0);
  return (by || order.compare(a.name, b.name)) * (sort.down ? -1 : 1);
}

function draw() {
  const wanted = $("filter").value.trim().toLowerCase();
  const at = shown[cursor]?.key;
  shown = entries.filter(entry => entry.name.toLowerCase().includes(wanted)).sort(compare);
  chosen = new Set(shown.filter(entry => chosen.has(entry.key)).map(entry => entry.key));
  cursor = shown.findIndex(entry => entry.key === at);
  $("rows").replaceChildren(...shown.map((entry, i) => {
    const row = make("tr", {},
      make("td", { title: entry.name }, icon(entry.kind[1]), entry.name),
      make("td", { className: "modified", textContent: new Date(entry.modified).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) }),
      make("td", { className: "kind", textContent: entry.kind[0] }),
      make("td", { className: "size", textContent: inTrash ? daysLeft(entry.clears) : size(entry.size) }));
    row.dataset.index = i;
    row.classList.toggle("cut", !inTrash && clipboard?.cut === true && clipboard.paths.includes(pathOf(entry.name)));
    if (!inTrash) {
      row.draggable = true;
      if (entry.type === "folder") acceptDrop(row, () => pathOf(entry.name));
    }
    return row;
  }));
  $("message").textContent = shown.length ? "" : wanted ? "Nothing here matches the filter." : inTrash ? "The trash is empty. Deleted files stay here for 15 days." : "This folder is empty. Drop files here to upload them.";
  for (const button of document.querySelectorAll("[data-sort]")) {
    const heading = button.parentElement;
    if (button.dataset.sort === sort.by) heading.ariaSort = sort.down ? "descending" : "ascending";
    else heading.removeAttribute("aria-sort");
  }
  mark();
}

function mark() {
  [...$("rows").children].forEach((row, i) => {
    row.ariaSelected = String(chosen.has(shown[i].key));
    row.classList.toggle("cursor", i === cursor);
  });
  const files = selection().filter(entry => entry.type === "file");
  const total = files.reduce((sum, entry) => sum + entry.bytes, 0);
  $("download").disabled = !chosen.size;
  $("restore").disabled = !chosen.size;
  $("empty").disabled = !entries.length;
  $("count").textContent = chosen.size
    ? `${chosen.size} of ${shown.length} selected${files.length ? `, ${size(total)}` : ""}`
    : `${shown.length} ${shown.length === 1 ? "item" : "items"}`;
}

function choose(index, { add: toggle = false, range = false } = {}) {
  if (!shown[index]) return;
  cursor = index;
  if (range) {
    const [from, to] = [Math.min(anchor, index), Math.max(anchor, index)];
    chosen = new Set(shown.slice(from, to + 1).map(entry => entry.key));
  } else {
    anchor = index;
    const { key } = shown[index];
    if (!toggle) chosen = new Set([key]);
    else if (!chosen.delete(key)) chosen.add(key);
  }
  mark();
  $("rows").children[index].scrollIntoView({ block: "nearest" });
}

const chosenPaths = () => selection().map(entry => pathOf(entry.name));
const selection = () => shown.filter(entry => chosen.has(entry.key));

function open(entry) {
  if (inTrash) return;
  if (entry?.type === "folder") go([...folder, entry.name]);
  else if (entry?.type === "file") {
    if (editable(entry)) edit(pathOf(entry.name), load);
    else download([entry]);
  }
}

const editable = entry => ["Text", "Code"].includes(entry.kind[0]) || /^(ini|conf|cfg|env|sh|bat|py|php|sql|toml|gitignore)$/i.test(entry.name.split(".").pop());

async function download(items) {
  if (!items.length) return;
  const save = href => make("a", { href, download: "" }).click();
  if (items.length === 1 && items[0].type === "file") return save(`game/file?path=${encodeURIComponent(pathOf(items[0].name))}`);
  try {
    const { id } = await api("zip", { paths: items.map(entry => pathOf(entry.name)) });
    save(`game/zip?id=${id}`);
    notice("Your zip is on its way. The size is not known in advance.");
  } catch (error) {
    tell("That could not be downloaded", error.message);
  }
}

async function extract(path) {
  notice(`Extracting ${count([path])}…`);
  const [done] = await each([path], () => api("extract", { path }));
  $("notice").hidden = true;
  if (!done) return;
  forget(parentOf(path));
  if (parentOf(path) === folder.join("/")) chosen = new Set([done.name]);
  notice(`Extracted to ${done.name}`);
  await load();
}

const remember = (path, list) => branches.set(path, list.filter(entry => entry.type === "folder").map(entry => entry.name).sort(order.compare));

async function branch(path) {
  if (!branches.has(path)) remember(path, (await api(`list?path=${encodeURIComponent(path)}`)).entries);
}

async function reveal() {
  const shownFolder = folder.join("/");
  for (let i = 0; i < folder.length; i++) {
    const path = folder.slice(0, i).join("/");
    opened.add(path);
    await branch(path).catch(() => {});
  }
  if (shownFolder === folder.join("/")) tree();
}

function tree() {
  const current = inTrash ? null : folder.join("/");
  const node = (path, name) => {
    const isOpen = opened.has(path);
    const known = branches.get(path);
    const twist = make("button", { type: "button", className: "twist", ariaLabel: `Show folders in ${name}`, ariaExpanded: String(isOpen) });
    if (known?.length !== 0) twist.append(icon("fa-chevron-right"));
    twist.disabled = known?.length === 0;
    twist.addEventListener("click", async () => {
      if (!opened.delete(path)) {
        opened.add(path);
        await branch(path).catch(() => {});
      }
      tree();
    });
    const button = make("button", { type: "button", className: "open", title: name },
      icon(path === current ? "fa-folder-open" : "fa-folder"), make("span", { textContent: name }));
    button.addEventListener("click", () => go(path ? path.split("/") : []));
    const line = make("div", { className: path === current ? "current" : "" }, twist, button);
    line.dataset.path = path;
    acceptDrop(line, () => path);
    const item = make("li", {}, line);
    if (isOpen && known?.length) item.append(make("ul", {}, ...known.map(child => node(path ? `${path}/${child}` : child, child))));
    return item;
  };
  const trash = make("button", { type: "button", className: "open" }, icon("fa-trash"), make("span", { textContent: "Trash" }));
  trash.addEventListener("click", () => { location.hash = TRASH; });
  const bin = make("div", { className: inTrash ? "current" : "" }, trash);
  bin.dataset.trash = "";
  acceptDrop(bin, () => null);
  $("tree").replaceChildren(make("ul", {}, node("", "Data")), make("div", { className: "trash" }, bin));
}

async function newFolder(problem = "", name = "", text = false) {
  const input = make("input", { type: "text", value: name, required: true, maxLength: 200, ariaLabel: text ? "File name" : "Folder name" });
  const answer = await dialog(text ? "New text file" : "New folder", problem, [input], [["Cancel", "", false], [text ? "Create file" : "Create folder", "yes", true]]);
  if (answer !== "yes") return;
  try {
    await api(text ? "text/new" : "folder", { folder: folder.join("/"), name: input.value.trim() });
    chosen = new Set([input.value.trim()]);
    await load();
    if (text) edit(pathOf(input.value.trim()), load);
  } catch (error) {
    newFolder(error.message, input.value, text);
  }
}

function forget(...paths) {
  for (const key of [...branches.keys()]) {
    if (paths.some(path => key === path || !path || key.startsWith(`${path}/`))) branches.delete(key);
  }
}

setup({
  async ask(item, old) {
    const mine = `Yours is ${size(item.file.size)}, changed ${new Date(item.file.lastModified).toLocaleString()}.`;
    const { answer, all } = await askClash(item.name, old, mine);
    return { replace: answer === "replace", all };
  },
  changed(path) {
    forget(path);
    if (!inTrash && path === folder.join("/")) load();
  }
});

function daysLeft(clears) {
  const days = Math.ceil((clears - Date.now()) / 86_400_000);
  return days > 1 ? `${days} days` : "Today";
}

function headings() {
  const names = inTrash ? { modified: "Deleted", kind: "From", size: "Clears in" } : { modified: "Modified", kind: "Type", size: "Size" };
  for (const [key, name] of Object.entries(names)) document.querySelector(`[data-sort=${key}]`).textContent = name;
}

function notice(text, action, run) {
  const [label, button] = $("notice").children;
  label.textContent = text;
  button.hidden = !action;
  button.textContent = action ?? "";
  button.onclick = () => {
    $("notice").hidden = true;
    run();
  };
  $("notice").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $("notice").hidden = true; }, 8000);
}

const count = list => list.length === 1 ? list[0].split("/").pop() : `${list.length} items`;
const parentOf = path => path.split("/").slice(0, -1).join("/");

async function each(paths, action, label = path => path.split("/").pop()) {
  document.body.classList.add("working");
  const problems = [];
  const done = [];
  for (const path of paths) {
    try {
      const result = await action(path);
      if (result) done.push(result);
    } catch (error) {
      problems.push(`${label(path)}: ${error.message}`);
    }
  }
  document.body.classList.remove("working");
  if (problems.length) tell("Some of that could not be done", problems.slice(0, 6).join(". "));
  return done;
}

async function transfer(paths, target, cut) {
  if (!paths.length) return;
  let always = null;
  notice(`${cut ? "Moving" : "Copying"} ${count(paths)}…`);
  const send = async (path, clash) => {
    try {
      return await api(cut ? "move" : "copy", { path, folder: target, clash });
    } catch (error) {
      if (!error.exists) throw error;
      const reply = always ?? await askClash(path.split("/").pop(), error, "", [["Skip", "", false], ["Keep both", "keep", false], ["Replace it", "replace", true]]);
      if (reply.all) always = reply;
      return reply.answer ? send(path, reply.answer) : null;
    }
  };
  const done = await each(paths, path => send(path));
  forget(target, ...paths.map(parentOf), ...(cut ? paths : []));
  if (target === folder.join("/")) chosen = new Set(done.map(({ name }) => name));
  if (done.length) notice(`${cut ? "Moved" : "Copied"} ${done.length === 1 ? done[0].name : `${done.length} items`}`);
  else $("notice").hidden = true;
  await load();
}

function keep(cut, paths) {
  if (!paths.length) return;
  clipboard = { cut, paths };
  draw();
}

async function paste(target) {
  if (!clipboard) return;
  const { cut, paths } = clipboard;
  if (cut) clipboard = null;
  await transfer(paths, target, cut);
}

async function discard(paths) {
  if (!paths.length) return;
  const done = await each(paths, path => api("delete", { path }));
  forget(...paths, ...paths.map(parentOf));
  if (done.length) {
    lastDeleted = done.map(({ id }) => id);
    notice(`Moved ${done.length === paths.length ? count(paths) : `${done.length} items`} to the trash`, "Undo", undo);
  }
  if (paths.includes(folder.join("/"))) go(folder.slice(0, -1));
  else await load();
}

const nameOf = id => entries.find(entry => entry.key === id)?.name ?? "Item";

async function undo() {
  const ids = lastDeleted;
  lastDeleted = [];
  if (ids.length) await restore(ids);
}

async function restore(ids) {
  const done = await each(ids, id => api("trash/restore", { id }), nameOf);
  branches.clear();
  if (done.length) notice(`Restored ${done.length === 1 ? `${done[0].name} to ${["Data", done[0].folder].filter(Boolean).join("/")}` : `${done.length} items`}`);
  await load();
}

async function destroy(items) {
  if (!items.length) return;
  const what = items.length === 1 ? items[0].name : `${items.length} items`;
  const answer = await dialog(`Delete ${what} for good?`, "This cannot be undone.", [], [["Cancel", "", false], ["Delete for good", "yes", true]]);
  if (answer !== "yes") return;
  await each(items.map(item => item.id), id => api("trash/delete", { id }), nameOf);
  await load();
}

async function emptyTrash() {
  const answer = await dialog("Empty the trash?", "Everything in it is deleted for good. This cannot be undone.", [], [["Cancel", "", false], ["Empty trash", "yes", true]]);
  if (answer !== "yes") return;
  await each(["trash"], () => api("trash/empty", {}));
  await load();
}

function rename(index) {
  const entry = shown[index];
  if (!entry || inTrash) return;
  const cell = $("rows").children[index].cells[0];
  const input = make("input", { type: "text", className: "rename", value: entry.name, ariaLabel: "New name" });
  $("rows").children[index].draggable = false;
  cell.replaceChildren(cell.firstElementChild, input);
  input.focus();
  const dot = entry.type === "folder" ? -1 : entry.name.lastIndexOf(".");
  input.setSelectionRange(0, dot > 0 ? dot : entry.name.length);
  let finished = false;
  const finish = async save => {
    if (finished) return;
    finished = true;
    const name = input.value.trim();
    draw();
    $("files").focus();
    if (!save || !name || name === entry.name) return;
    if (folder.length === 1 && ["worlds", "systems", "modules"].includes(folder[0].toLowerCase()) && entry.type === "folder") {
      const answer = await dialog(`Rename ${entry.name}?`, "Foundry finds games, systems and modules by their folder name. Renaming this one will probably stop it from working.",
        [], [["Cancel", "", false], ["Rename anyway", "yes", true]]);
      if (answer !== "yes") return;
    }
    try {
      await api("rename", { path: pathOf(entry.name), name });
      forget(folder.join("/"));
      chosen = new Set([name]);
      await load();
    } catch (error) {
      tell("That could not be renamed", error.message);
    }
  };
  input.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    finish(event.key === "Enter");
  });
  input.addEventListener("blur", () => finish(true));
  for (const name of ["click", "dblclick", "contextmenu"]) input.addEventListener(name, event => event.stopPropagation());
}

async function copyPath(paths) {
  try {
    await navigator.clipboard.writeText(paths.join("\n"));
    notice(paths.length === 1 ? "Path copied" : "Paths copied");
  } catch {
    const input = make("input", { type: "text", value: paths.join(" "), readOnly: true });
    dialog("Copy this path", "", [input], [["Done", "", true]]);
    setTimeout(() => input.select());
  }
}

function itemMenu(x, y) {
  const items = selection();
  const [one] = items;
  const paths = items.map(entry => pathOf(entry.name));
  const single = items.length === 1;
  if (inTrash) {
    return openMenu(x, y, [
      { label: "Restore", icon: "fa-trash-arrow-up", run: () => restore(items.map(item => item.id)) },
      "-",
      { label: "Delete for good", icon: "fa-xmark", keys: "Del", run: () => destroy(items) }
    ]);
  }
  const isZip = single && one.type === "file" && /\.zip$/i.test(one.name);
  openMenu(x, y, [
    single && one.type === "folder" && { label: "Open", icon: "fa-folder-open", keys: "Enter", run: () => open(one) },
    single && one.type === "file" && editable(one) && { label: "Edit", icon: "fa-file-pen", keys: "Enter", run: () => open(one) },
    isZip && { label: "Extract here", icon: "fa-box-open", run: () => extract(paths[0]) },
    { label: single && one.type !== "folder" ? "Download" : "Download as zip", icon: "fa-download", run: () => download(items) },
    "-",
    { label: "Cut", icon: "fa-scissors", keys: "Ctrl+X", run: () => keep(true, paths) },
    { label: "Copy", icon: "fa-copy", keys: "Ctrl+C", run: () => keep(false, paths) },
    single && one.type === "folder" && { label: "Paste into folder", icon: "fa-paste", off: !clipboard, run: () => paste(paths[0]) },
    "-",
    single && { label: "Rename", icon: "fa-i-cursor", keys: "F2", run: () => rename(shown.indexOf(one)) },
    { label: "Delete", icon: "fa-trash", keys: "Del", run: () => discard(paths) },
    "-",
    { label: single ? "Copy path" : "Copy paths", icon: "fa-link", run: () => copyPath(paths) }
  ]);
}

function folderMenu(x, y) {
  if (inTrash) {
    return openMenu(x, y, [
      { label: "Empty trash", icon: "fa-trash", off: !entries.length, run: emptyTrash },
      { label: "Refresh", icon: "fa-arrows-rotate", run: refresh }
    ]);
  }
  openMenu(x, y, [
    { label: "New folder", icon: "fa-folder-plus", run: () => newFolder() },
    { label: "New text file", icon: "fa-file-circle-plus", run: () => newFolder("", "", true) },
    { label: "Upload files", icon: "fa-upload", run: () => $("pick-files").click() },
    { label: "Upload folder", icon: "fa-folder-arrow-up", run: () => $("pick-folder").click() },
    "-",
    { label: "Paste", icon: "fa-paste", keys: "Ctrl+V", off: !clipboard, run: () => paste(folder.join("/")) },
    { label: "Select all", icon: "fa-check-double", keys: "Ctrl+A", off: !shown.length, run: selectAll },
    "-",
    { label: "Refresh", icon: "fa-arrows-rotate", run: refresh }
  ]);
}

function treeMenu(x, y, path) {
  const fixed = !path || ["worlds", "systems", "modules"].includes(path.toLowerCase());
  openMenu(x, y, [
    { label: "Open", icon: "fa-folder-open", run: () => go(path ? path.split("/") : []) },
    "-",
    !fixed && { label: "Cut", icon: "fa-scissors", run: () => keep(true, [path]) },
    path && { label: "Copy", icon: "fa-copy", run: () => keep(false, [path]) },
    { label: "Paste into folder", icon: "fa-paste", off: !clipboard, run: () => paste(path) },
    !fixed && "-",
    !fixed && { label: "Delete", icon: "fa-trash", run: () => discard([path]) }
  ]);
}

function selectAll() {
  chosen = new Set(shown.map(entry => entry.key));
  mark();
}

function refresh() {
  branches.clear();
  load();
}

function acceptDrop(element, target) {
  const wanted = () => dragging && !dragging.some(path => target() === path || target()?.startsWith(`${path}/`)) && !(target() !== null && dragging.every(path => parentOf(path) === target()));
  element.addEventListener("dragover", event => {
    if (!wanted()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = event.ctrlKey && target() !== null ? "copy" : "move";
    element.classList.add("target");
  });
  element.addEventListener("dragleave", event => {
    if (!element.contains(event.relatedTarget)) element.classList.remove("target");
  });
  element.addEventListener("drop", event => {
    element.classList.remove("target");
    if (!wanted()) return;
    event.preventDefault();
    const paths = dragging;
    dragging = null;
    if (target() === null) discard(paths);
    else transfer(paths, target(), !event.ctrlKey);
  });
}

function upload(files) {
  if (files.length) add(folder.join("/"), files);
}

async function dropped(items) {
  const found = [];
  const walk = async (entry, prefix) => {
    if (entry.isFile) found.push({ file: await new Promise((done, fail) => entry.file(done, fail)), name: prefix + entry.name });
    else {
      const reader = entry.createReader();
      for (let batch; (batch = await new Promise((done, fail) => reader.readEntries(done, fail))).length;) {
        for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
      }
    }
  };
  const roots = [...items].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
  for (const root of roots) await walk(root, "");
  return found;
}

for (const [button, input] of [["upload", "pick-files"], ["upload-folder", "pick-folder"]]) {
  $(button).addEventListener("click", () => $(input).click());
  $(input).addEventListener("change", () => {
    upload([...$(input).files].map(file => ({ file, name: file.webkitRelativePath || file.name })));
    $(input).value = "";
  });
}
$("download").addEventListener("click", () => download(selection()));
$("new-folder").addEventListener("click", () => newFolder());
$("back").addEventListener("click", () => history.back());
$("up").addEventListener("click", () => go(folder.slice(0, -1)));
$("refresh").addEventListener("click", refresh);
$("restore").addEventListener("click", () => restore([...chosen]));
$("empty").addEventListener("click", emptyTrash);
$("more").addEventListener("click", () => {
  const { left, bottom } = $("more").getBoundingClientRect();
  if (chosen.size) itemMenu(left, bottom + 4);
  else folderMenu(left, bottom + 4);
});
$("filter").addEventListener("input", draw);
$("show-tree").addEventListener("click", () => document.body.classList.toggle("tree-open"));
for (const button of document.querySelectorAll("[data-sort]")) {
  button.addEventListener("click", () => {
    const by = button.dataset.sort;
    sort = { by, down: sort.by === by && !sort.down };
    draw();
  });
}

$("rows").addEventListener("click", event => {
  if (!event.target.closest("tr")) return;
  const index = Number(event.target.closest("tr")?.dataset.index);
  if (touch && !inTrash && shown[index]?.type === "folder") return open(shown[index]);
  choose(index, { add: event.ctrlKey || event.metaKey || touch, range: event.shiftKey });
});
$("rows").addEventListener("dblclick", event => {
  if (!touch) open(shown[Number(event.target.closest("tr")?.dataset.index)]);
});
$("pane").addEventListener("contextmenu", event => {
  if (event.target.closest("thead, input")) return;
  event.preventDefault();
  const row = event.target.closest("#rows tr");
  const byKeyboard = event.button !== 2 && !event.clientX && !event.clientY || event.target === $("files");
  const at = byKeyboard && shown[cursor] ? $("rows").children[cursor].getBoundingClientRect() : null;
  if (row) {
    const index = Number(row.dataset.index);
    if (!chosen.has(shown[index].key)) choose(index);
  }
  if (row || (at && chosen.size)) itemMenu(at ? at.left + 40 : event.clientX, at ? at.bottom : event.clientY);
  else {
    chosen.clear();
    mark();
    folderMenu(event.clientX, event.clientY);
  }
});
$("pane").addEventListener("click", event => {
  if (event.target.closest("table")) return;
  chosen.clear();
  mark();
});
$("tree").addEventListener("contextmenu", event => {
  event.preventDefault();
  const line = event.target.closest("[data-path], [data-trash]");
  if (line?.dataset.path !== undefined) treeMenu(event.clientX, event.clientY, line.dataset.path);
  else if (line) openMenu(event.clientX, event.clientY, [{ label: "Empty trash", icon: "fa-trash", run: emptyTrash }]);
});
$("rows").addEventListener("dragstart", event => {
  const index = Number(event.target.closest("tr").dataset.index);
  if (!chosen.has(shown[index].key)) choose(index);
  dragging = selection().map(entry => pathOf(entry.name));
  event.dataTransfer.effectAllowed = "copyMove";
  event.dataTransfer.setData("text/plain", dragging.join("\n"));
});
addEventListener("dragend", () => { dragging = null; });
$("files").addEventListener("keydown", event => {
  if (event.target !== $("files")) return;
  const steps = { ArrowDown: cursor + 1, ArrowUp: Math.max(cursor - 1, 0), Home: 0, End: shown.length - 1 };
  if (event.key in steps) choose(Math.min(steps[event.key], shown.length - 1), { range: event.shiftKey });
  else if (event.key === "Enter") open(shown[cursor]);
  else if (event.key === "Backspace" && folder.length) go(folder.slice(0, -1));
  else if (event.key === "Escape") { chosen.clear(); mark(); }
  else if (event.key === "F2") rename(cursor);
  else if (event.key === "Delete") inTrash ? destroy(selection()) : discard(chosenPaths());
  else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === "a") selectAll();
    else if (inTrash) return;
    else if (key === "x" || key === "c") keep(key === "x", chosenPaths());
    else if (key === "v") paste(folder.join("/"));
    else if (key === "z") undo();
    else return;
  } else return;
  event.preventDefault();
});

const holdsFiles = event => !inTrash && !dragging && event.dataTransfer?.types.includes("Files");
addEventListener("dragover", event => {
  if (!holdsFiles(event)) return;
  event.preventDefault();
  document.body.classList.add("dropping");
});
addEventListener("dragleave", event => {
  if (!event.relatedTarget) document.body.classList.remove("dropping");
});
addEventListener("drop", async event => {
  if (!holdsFiles(event)) return;
  event.preventDefault();
  document.body.classList.remove("dropping");
  const target = folder.join("/");
  try {
    const files = await dropped(event.dataTransfer.items);
    if (files.length) add(target, files);
  } catch {
    tell("Those files could not be read", "Try dropping them again.");
  }
});

$("close").addEventListener("click", async () => {
  if (!await closeEditor()) return;
  if (isBusy()) {
    const answer = await dialog("Uploads are still running", "Closing now cancels them.", [], [["Keep uploading", "", true], ["Close anyway", "close", false]]);
    if (answer !== "close") return;
  }
  try {
    const response = await fetch("game/close", { method: "POST", headers: { "X-Launcher": "1" } });
    if (!response.ok) throw new Error();
    stopAll();
    location.href = "setup";
  } catch {
    tell("The file manager could not be closed", "Check your connection and try again.");
  }
});
addEventListener("hashchange", load);
load();
