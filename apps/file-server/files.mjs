import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

export const UPLOADS = ".launcher-uploads";
export const TRASH = ".launcher-trash";
export const KEEP_FREE = 512 * 1024 ** 2;
const OWN = [UPLOADS, TRASH];
const FIXED = ["worlds", "systems", "modules"];

export class Refusal extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function isInside(base, target) {
  const rest = path.relative(base, target);
  return !(rest === ".." || rest.startsWith(`..${path.sep}`) || path.isAbsolute(rest));
}

export async function existing(root, relative) {
  if (relative.includes("\0")) throw new Refusal(403, "That is outside the Data folder");
  const base = await fs.realpath(root);
  const target = await fs.realpath(path.resolve(base, `./${relative}`));
  if (!isInside(base, target)) throw new Refusal(403, "That is outside the Data folder");
  if (OWN.includes(path.relative(base, target).split(path.sep)[0].toLowerCase())) throw new Refusal(403, "That belongs to the file manager");
  return target;
}

export async function entry(root, relative, { reading = false } = {}) {
  if (typeof relative !== "string") throw new Refusal(400, "Bad request");
  const parts = relative.split("/").filter(Boolean);
  const name = parts.pop();
  if (!name || name === "." || name === ".." || name.includes("\0") || (process.platform === "win32" && /[\\:]/.test(name))) {
    throw new Refusal(400, "Bad request");
  }
  const folder = await existing(root, parts.join("/"));
  const base = await fs.realpath(root);
  if (folder === base && OWN.includes(name.toLowerCase())) throw new Refusal(403, "That belongs to the file manager");
  if (folder === base && !reading && FIXED.includes(name.toLowerCase())) throw new Refusal(403, `Foundry needs the ${name} folder where it is`);
  const file = path.join(folder, name);
  return { file, folder, name, stat: await fs.lstat(file), relative: path.relative(base, file).split(path.sep).join("/") };
}

let cleaned = null;
export async function workspace(root) {
  const folder = path.join(await fs.realpath(root), UPLOADS);
  cleaned ??= fs.rm(folder, { recursive: true, force: true });
  await cleaned;
  await fs.mkdir(folder, { recursive: true });
  return folder;
}

export function checkName(name) {
  const bad = typeof name !== "string" || !name || name === "." || name === ".." || /[<>:"/\\|?*\p{Cc}]/u.test(name) || /[. ]$/.test(name)
    || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) || Buffer.byteLength(name) > 240 || OWN.includes(name.toLowerCase());
  if (bad) throw new Refusal(400, `"${name}" cannot be used as a name`);
}

export async function fresh(root, folder, relative) {
  const names = relative.split("/");
  names.forEach(checkName);
  let base = await existing(root, folder);
  while (names.length > 1) {
    const next = path.join(base, names[0]);
    const stat = await fs.stat(next).catch(() => null);
    if (!stat) break;
    if (!stat.isDirectory()) throw new Refusal(409, `${names[0]} is a file, not a folder`);
    base = await existing(root, path.relative(await fs.realpath(root), next));
    names.shift();
  }
  return path.join(base, ...names);
}

export async function list(root, relative) {
  const folder = await existing(root, relative);
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const result = await Promise.all(entries.filter(entry => !OWN.includes(entry.name)).map(async entry => {
    const stat = await fs.lstat(path.join(folder, entry.name)).catch(() => null);
    if (!stat) return null;
    const type = stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "folder" : "file";
    return { name: entry.name, type, size: type === "file" ? stat.size : null, modified: stat.mtimeMs };
  }));
  return result.filter(Boolean);
}

export async function space(root) {
  const { bavail, blocks, bsize } = await fs.statfs(root);
  return { free: bavail * bsize, total: blocks * bsize };
}

export const missing = file => fs.lstat(file).then(() => false, error => {
  if (error.code === "ENOENT") return true;
  throw error;
});

export async function freeName(folder, name, isFolder) {
  if (await missing(path.join(folder, name))) return name;
  const { name: stem, ext } = isFolder ? { name, ext: "" } : path.parse(name);
  for (let i = 2; ; i++) {
    const next = `${stem} (${i})${ext}`;
    if (await missing(path.join(folder, next))) return next;
  }
}

export const attachment = name =>
  `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

export async function download(root, relative, req, res) {
  const file = await existing(root, relative);
  const handle = await fs.open(file);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Refusal(400, "Only files can be downloaded");
    const name = path.basename(file);
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    const start = range ? Number(range[1]) : 0;
    const end = Math.min(range?.[2] ? Number(range[2]) : Infinity, stat.size - 1);
    if (range && (start >= stat.size || end < start)) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` }).end();
      return;
    }
    res.writeHead(range ? 206 : 200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": attachment(name),
      "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes",
      ...(range && { "Content-Range": `bytes ${start}-${end}/${stat.size}` })
    });
    if (!stat.size) return void res.end();
    await pipeline(handle.createReadStream({ start, end, autoClose: false }), res).catch(() => res.destroy());
  } finally {
    await handle.close();
  }
}
