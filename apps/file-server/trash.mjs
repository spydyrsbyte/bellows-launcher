import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Refusal, TRASH, entry, existing } from "./files.mjs";

const DAY = 24 * 60 * 60 * 1000;
const KEEP = 15 * DAY;
const ID = /^(\d{13})-[0-9a-f]{12}$/;

const home = async root => path.join(await fs.realpath(root), TRASH);

async function find(root, id) {
  if (typeof id !== "string" || !ID.test(id)) throw new Refusal(400, "Bad request");
  const box = path.join(await home(root), id);
  let info;
  try {
    info = JSON.parse(await fs.readFile(path.join(box, "info.json"), "utf8"));
  } catch {
    throw new Refusal(404, "That is no longer in the trash");
  }
  return { box, item: path.join(box, "item"), from: String(info.from), folder: info.folder === true, size: info.size ?? null };
}

async function removeBox(root, box) {
  await fs.rm(box, { recursive: true, force: true });
  await fs.rmdir(await home(root)).catch(() => {});
}

export async function discard(root, from) {
  const source = await entry(root, from);
  const id = `${Date.now()}-${randomBytes(6).toString("hex")}`;
  const box = path.join(await home(root), id);
  await fs.mkdir(box, { recursive: true });
  try {
    const { stat } = source;
    await fs.writeFile(path.join(box, "info.json"), JSON.stringify({
      from: source.relative, folder: stat.isDirectory(), size: stat.isFile() ? stat.size : null
    }));
    await fs.rename(source.file, path.join(box, "item"));
  } catch (error) {
    await removeBox(root, box);
    throw error;
  }
  return { id };
}

export async function listTrash(root) {
  const names = await fs.readdir(await home(root)).catch(() => []);
  const items = await Promise.all(names.filter(name => ID.test(name)).map(async id => {
    const found = await find(root, id).catch(() => null);
    if (!found) return null;
    const deleted = Number(ID.exec(id)[1]);
    return {
      id, name: path.posix.basename(found.from), from: path.posix.dirname(found.from).replace(/^\.$/, ""),
      type: found.folder ? "folder" : "file", size: found.size, deleted, clears: deleted + KEEP
    };
  }));
  return { items: items.filter(Boolean) };
}

export async function restore(root, { id }) {
  const { box, item, from } = await find(root, id);
  const parts = from.split("/");
  const name = parts.pop();
  let folder = await fs.realpath(root);
  for (const part of parts) {
    const next = path.join(folder, part);
    await fs.mkdir(next).catch(error => {
      if (error.code !== "EEXIST") throw error;
    });
    folder = await existing(root, path.relative(await fs.realpath(root), next));
  }
  const { name: stem, ext } = path.parse(name);
  let final = name;
  for (let i = 1; await fs.lstat(path.join(folder, final)).catch(() => null); i++) {
    final = `${stem} (restored${i > 1 ? ` ${i}` : ""})${ext}`;
  }
  await fs.rename(item, path.join(folder, final));
  await removeBox(root, box);
  return { name: final, folder: parts.join("/") };
}

export async function destroy(root, { id }) {
  const { box } = await find(root, id);
  await removeBox(root, box);
  return {};
}

export async function empty(root, now = Infinity) {
  const trash = await home(root);
  let removed = 0;
  for (const name of await fs.readdir(trash).catch(() => [])) {
    const deleted = Number(ID.exec(name)?.[1]);
    if (!deleted || deleted + (now === Infinity ? 0 : KEEP) > now) continue;
    await removeBox(root, path.join(trash, name));
    removed++;
  }
  return { removed };
}
