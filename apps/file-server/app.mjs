import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { extract, prepareZip, sendZip } from "./archives.mjs";
import { copy, move, rename } from "./changes.mjs";
import { Refusal, download, existing, fresh, list, space } from "./files.mjs";
import { sendLibrary } from "./libraries.mjs";
import { LARGEST_BODY, createText, readText, writeText } from "./text.mjs";
import { destroy, discard, empty, listTrash, restore } from "./trash.mjs";
import { createUploads } from "./uploads.mjs";

const PAGES = {
  "": ["index.html", "text/html"],
  "app.js": ["app.js", "text/javascript"],
  ...Object.fromEntries(["dom.js", "editor.js", "menu.js", "transfers.js"].map(name => [name, [name, "text/javascript"]])),
  "style.css": ["style.css", "text/css"]
};
const PROBLEMS = {
  ENOENT: [404, "That is no longer there"],
  ENOTDIR: [404, "That is not a folder"],
  EACCES: [403, "The server is not allowed to do that"],
  EPERM: [403, "The server is not allowed to do that"],
  EEXIST: [409, "Something with that name already exists"],
  EBUSY: [409, "Something on the server is using that right now"],
  EXDEV: [409, "That is on another disk. Copy it instead of moving it"],
  ENOSPC: [507, "The server's disk is full"]
};

const uploads = createUploads();
const jobs = new Map();

async function patient(work, id = randomUUID()) {
  jobs.set(id, work);
  const settled = work.then(() => true, () => true);
  if (!await Promise.race([settled, new Promise(done => setTimeout(done, 1500, false))])) return { job: id };
  jobs.delete(id);
  return work;
}

const change = action => async ({ root, req, readJson }) => patient(action(root, await readJson(req)));

const reads = {
  list: async ({ root, url }) => ({ entries: await list(root, url.searchParams.get("path") ?? ""), space: await space(root) }),
  text: ({ root, url }) => readText(root, url.searchParams.get("path") ?? ""),
  trash: ({ root }) => listTrash(root),
  job: ({ url }) => {
    const id = url.searchParams.get("id");
    if (!jobs.has(id)) throw new Refusal(404, "That is no longer running");
    return patient(jobs.get(id), id);
  },
  "upload/state": ({ url }) => uploads.state(url.searchParams.get("id"))
};

const writes = {
  rename: change(rename),
  move: change(move),
  copy: change(copy),
  zip: async ({ root, req, readJson }) => prepareZip(root, await readJson(req)),
  extract: async ({ root, req, readJson, launcher }) => patient(extract(root, await readJson(req), launcher.installs())),
  text: async ({ root, req, readJson }) => writeText(root, await readJson(req, LARGEST_BODY)),
  "text/new": async ({ root, req, readJson }) => createText(root, await readJson(req)),
  delete: change((root, body) => discard(root, body.path)),
  "trash/restore": change(restore),
  "trash/delete": change(destroy),
  "trash/empty": change(root => empty(root)),
  "upload/start": async ({ root, req, readJson }) => uploads.start(root, await readJson(req)),
  "upload/part": ({ req, url }) => uploads.part(url.searchParams.get("id"), Number(url.searchParams.get("offset")), req),
  "upload/finish": async ({ req, readJson }) => uploads.finish((await readJson(req)).id),
  "upload/cancel": async ({ req, readJson }) => uploads.cancel((await readJson(req)).id),
  folder: async ({ root, req, readJson }) => {
    const { folder, name } = await readJson(req);
    if (typeof folder !== "string" || typeof name !== "string" || name.includes("/")) throw new Refusal(400, "Bad request");
    await existing(root, folder);
    await fs.mkdir(await fresh(root, folder, name));
    return {};
  }
};

export default {
  title: "File Manager",
  description: "<p>Manage the files in this Foundry's Data folder.</p>",
  close: () => uploads.cancelAll(),

  async tidy({ root, log }) {
    const { removed } = await empty(root, Date.now());
    if (removed) log(`Cleared ${removed} old ${removed === 1 ? "item" : "items"} from the trash`);
  },

  async handle(context) {
    const { req, res, url, parts, root, json, launcher } = context;
    const name = parts.join("/");
    try {
      if (req.method === "GET" && name === "file") return await download(root, url.searchParams.get("path") ?? "", req, res);
      if (req.method === "GET" && name === "zip") return await sendZip(launcher.installs(), url.searchParams.get("id"), res);
      if (req.method === "GET" && parts[0] === "lib") return await sendLibrary(launcher.installs(), parts.slice(1).join("/"), res);
      const actions = req.method === "GET" ? reads : req.method === "POST" ? writes : {};
      if (Object.hasOwn(actions, name)) return json(res, 200, await actions[name](context));
      if (req.method !== "GET" || !Object.hasOwn(PAGES, name)) throw new Refusal(404, "Not found");
      const [file, type] = PAGES[name];
      const content = await fs.readFile(new URL(`public/${file}`, import.meta.url));
      res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` });
      res.end(content);
    } catch (error) {
      if (res.headersSent || req.socket.destroyed) return void res.destroy();
      req.resume();
      const known = error instanceof Refusal ? [error.status, error.message]
        : error instanceof SyntaxError ? [400, "Bad request"] : PROBLEMS[error.code];
      if (!known) throw error;
      json(res, known[0], { error: known[1], ...error.details });
    }
  }
};
