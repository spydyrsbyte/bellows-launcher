import { size } from "./dom.js";

const list = document.getElementById("transfers-list");
const panel = document.getElementById("transfers");
const title = document.getElementById("transfers-title");
const MB = 1024 ** 2;
const PATIENCE = 6;

const waiting = [];
const items = new Set();
let running = false;
let partSize = 8 * MB;
let always = null;
let hooks = {};

export function setup(given) {
  hooks = given;
}

export const isBusy = () => running;

export function stopAll() {
  for (const item of items) if (["waiting", "sending"].includes(item.state)) update(item, "cancelled");
  running = false;
}

export async function api(name, body) {
  let response;
  try {
    response = await fetch(`game/${name}`, body === undefined ? {} : {
      method: "POST",
      headers: { "X-Launcher": "1", ...(body instanceof Blob ? {} : { "Content-Type": "application/json" }) },
      body: body instanceof Blob ? body : JSON.stringify(body)
    });
  } catch {
    throw Object.assign(new Error("The connection was lost"), { retry: true });
  }
  if (!response.headers.get("content-type")?.includes("json")) {
    throw Object.assign(new Error(response.status === 413 ? "The server refused the size of this upload" : "The file manager is closed or you are logged out"),
      { status: response.status, retry: response.status >= 502 });
  }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { ...data, status: response.status });
  if (data.job) return api(`job?id=${data.job}`);
  return data;
}

export function add(folder, files) {
  if (!running) always = null;
  for (const { file, name } of files) {
    const item = { folder, file, name, state: "waiting", sent: 0 };
    build(item);
    items.add(item);
    waiting.push(item);
  }
  summary();
  if (!running) run();
}

async function run() {
  running = true;
  while (waiting.length) {
    const item = waiting.shift();
    if (item.state === "cancelled") continue;
    try {
      await send(item);
    } catch (error) {
      if (item.state !== "cancelled") update(item, "failed", error.message);
      if (item.id) await api("upload/cancel", { id: item.id }).catch(() => {});
    }
    if (waiting[0]?.folder !== item.folder) hooks.changed(item.folder);
  }
  running = false;
  summary();
}

async function begin(item, replace) {
  try {
    return await api("upload/start", { folder: item.folder, name: item.name, size: item.file.size, replace });
  } catch (error) {
    if (!error.exists) throw error;
    const answer = always ?? await hooks.ask(item, error);
    if (item.state === "cancelled") throw new Error("Cancelled");
    if (answer.all) always = answer;
    if (!answer.replace) return null;
    return begin(item, true);
  }
}

async function send(item) {
  update(item, "sending");
  const started = await begin(item, false);
  if (!started) return update(item, "skipped");
  item.id = started.id;
  const clock = performance.now();
  let failures = 0;
  while (item.sent < item.file.size) {
    if (item.state === "cancelled") throw new Error("Cancelled");
    try {
      const part = item.file.slice(item.sent, item.sent + partSize);
      item.sent = (await api(`upload/part?id=${item.id}&offset=${item.sent}`, part)).received;
      failures = 0;
    } catch (error) {
      if (error.status === 413 && partSize > MB / 2) partSize /= 2;
      else if (Number.isInteger(error.received) && ++failures < PATIENCE) item.sent = error.received;
      else if (error.retry && ++failures < PATIENCE) {
        update(item, "sending", "Reconnecting…");
        await new Promise(done => setTimeout(done, 1000 * 2 ** failures));
        item.sent = (await api(`upload/state?id=${item.id}`).catch(problem => {
          if (problem.retry) return { received: item.sent };
          throw problem;
        })).received;
      } else throw error;
      continue;
    }
    item.rate = item.sent / (performance.now() - clock) * 1000;
    if (item.state !== "cancelled") update(item, "sending");
  }
  if (item.state === "cancelled") throw new Error("Cancelled");
  await api("upload/finish", { id: item.id });
  item.id = null;
  update(item, "done");
}

function build(item) {
  const make = (tag, properties) => Object.assign(document.createElement(tag), properties);
  item.row = make("li");
  item.bar = make("progress", { max: item.file.size || 1, value: 0 });
  item.bar.setAttribute("aria-label", item.name);
  item.text = make("span", { className: "state" });
  item.button = make("button", { type: "button", title: "Cancel" });
  item.button.setAttribute("aria-label", `Cancel ${item.name}`);
  item.button.append(make("i", { className: "fa-solid fa-xmark" }));
  item.button.addEventListener("click", () => update(item, "cancelled"));
  item.row.append(make("span", { textContent: item.name, title: item.name }), item.bar, item.text, item.button);
  list.append(item.row);
  update(item, "waiting");
}

function update(item, state, text) {
  item.state = state;
  item.row.className = state;
  item.bar.value = state === "done" ? item.bar.max : item.sent;
  item.button.hidden = !["waiting", "sending"].includes(state);
  item.text.textContent = text ?? {
    waiting: "Waiting", done: "Done", skipped: "Skipped", cancelled: "Cancelled",
    sending: item.rate ? `${Math.floor(item.sent / item.file.size * 100)}% at ${size(item.rate)}/s` : "Starting…"
  }[state];
  item.text.title = item.text.textContent;
  summary();
}

function summary() {
  panel.hidden = !items.size;
  const count = state => [...items].filter(item => item.state === state).length;
  const left = count("waiting") + count("sending");
  const failed = count("failed");
  title.textContent = left ? `Uploading, ${left} to go` : failed ? `${failed} could not be uploaded` : "Uploads finished";
}

document.getElementById("transfers-clear").addEventListener("click", () => {
  for (const item of items) {
    if (["waiting", "sending"].includes(item.state)) continue;
    items.delete(item);
    item.row.remove();
  }
  summary();
});
addEventListener("beforeunload", event => {
  if (running) event.preventDefault();
});
