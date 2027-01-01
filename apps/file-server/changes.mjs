import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { KEEP_FREE, Refusal, checkName, entry, existing, freeName, missing, space, workspace } from "./files.mjs";
import { discard } from "./trash.mjs";

async function weigh(file) {
  const stat = await fs.lstat(file);
  if (!stat.isDirectory()) return stat.isFile() ? stat.size : 0;
  let total = 0;
  for (const name of await fs.readdir(file)) total += await weigh(path.join(file, name));
  return total;
}

function checkNotInside(source, folder) {
  const rest = path.relative(source, folder);
  if (rest === "" || !(rest === ".." || rest.startsWith(`..${path.sep}`) || path.isAbsolute(rest))) {
    throw new Refusal(409, "A folder cannot go inside itself");
  }
}

async function place(root, folder, { name, stat: mine }, clash) {
  const target = path.join(folder, name);
  if (await missing(target)) return target;
  if (clash === "keep") return path.join(folder, await freeName(folder, name, mine.isDirectory()));
  const stat = await fs.lstat(target);
  if (clash !== "replace") {
    throw new Refusal(409, `${name} already exists`, { exists: true, size: stat.isFile() ? stat.size : null, modified: stat.mtimeMs });
  }
  await discard(root, path.relative(await fs.realpath(root), target).split(path.sep).join("/"));
  return target;
}

export async function rename(root, { path: from, name }) {
  const source = await entry(root, from);
  checkName(name);
  const target = path.join(source.folder, name);
  if (target === source.file) return { name };
  if (!await missing(target)) {
    const [a, b] = await Promise.all([fs.lstat(source.file), fs.lstat(target)]);
    const sameFile = a.ino === b.ino && a.dev === b.dev && name.toLowerCase() === source.name.toLowerCase();
    if (!sameFile) throw new Refusal(409, `${name} already exists`);
  }
  await fs.rename(source.file, target);
  return { name };
}

export async function move(root, { path: from, folder, clash }) {
  const source = await entry(root, from);
  const into = await existing(root, folder);
  if (into === source.folder) return { name: source.name };
  if (source.stat.isDirectory()) checkNotInside(source.file, into);
  const target = await place(root, into, source, clash);
  await fs.rename(source.file, target);
  return { name: path.basename(target) };
}

export async function copy(root, { path: from, folder, clash }) {
  const source = await entry(root, from, { reading: true });
  const into = await existing(root, folder);
  if (source.stat.isDirectory()) checkNotInside(source.file, into);
  const same = into === source.folder;
  if (!same && !clash) await place(root, into, source);
  const { free } = await space(into);
  if (await weigh(source.file) + KEEP_FREE > free) throw new Refusal(507, "There is not enough free space on the server");
  const temporary = path.join(await workspace(root), randomUUID());
  try {
    await fs.cp(source.file, temporary, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false, preserveTimestamps: true });
    const target = await place(root, into, source, same ? "keep" : clash);
    await fs.rename(temporary, target);
    return { name: path.basename(target) };
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
    await fs.rmdir(path.dirname(temporary)).catch(() => {});
  }
}
