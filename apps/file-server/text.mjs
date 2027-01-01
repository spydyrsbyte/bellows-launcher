import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { KEEP_FREE, Refusal, existing, fresh, space, workspace } from "./files.mjs";

const LARGEST = 5 * 1024 ** 2;
export const LARGEST_BODY = 6 * LARGEST;

export async function readText(root, relative) {
  const file = await existing(root, relative);
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Refusal(400, "Only files can be edited");
  if (stat.size > LARGEST) throw new Refusal(400, "This file is over 5 MB, which is too large to edit here");
  const bytes = await fs.readFile(file);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    text = "\0";
  }
  if (text.includes("\0")) throw new Refusal(400, "This is not a text file, so it cannot be edited here");
  return { text, modified: stat.mtimeMs };
}

export async function writeText(root, { path: relative, text, modified, force }) {
  if (typeof relative !== "string" || typeof text !== "string") throw new Refusal(400, "Bad request");
  const file = await existing(root, relative);
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Refusal(400, "Only files can be edited");
  if (!force && stat.mtimeMs !== modified) throw new Refusal(409, "Someone else changed this file after you opened it", { changed: true });
  const bytes = Buffer.from(text);
  if (bytes.length > LARGEST) throw new Refusal(400, "This file is over 5 MB, which is too large to edit here");
  if (bytes.length + KEEP_FREE > (await space(file)).free) throw new Refusal(507, "There is not enough free space on the server");
  const temporary = path.join(await workspace(root), randomUUID());
  try {
    await fs.writeFile(temporary, bytes, { mode: stat.mode });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
    await fs.rmdir(path.dirname(temporary)).catch(() => {});
  }
  return { modified: (await fs.stat(file)).mtimeMs };
}

export async function createText(root, { folder, name }) {
  if (typeof folder !== "string" || typeof name !== "string" || name.includes("/")) throw new Refusal(400, "Bad request");
  await fs.writeFile(await fresh(root, folder, name), "", { flag: "wx" });
  return {};
}
