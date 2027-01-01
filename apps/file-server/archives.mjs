import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { KEEP_FREE, Refusal, attachment, checkName, entry, freeName, space, workspace } from "./files.mjs";

const MOST_FILES = 200_000;
const TICKET_LIFE = 10 * 60_000;
const PACKED = /\.(webp|png|jpe?g|gif|avif|mp3|ogg|m4a|opus|flac|mp4|webm|m4v|zip|7z|gz|rar|woff2?|pdf)$/i;
const JUNK = /(^|\/)(__MACOSX(\/|$)|\.DS_Store$)/;
const tickets = new Map();

const tool = (installs, name) => createRequire(path.join(installs[0], "main.mjs"))(name);

export async function prepareZip(root, { paths }) {
  if (!Array.isArray(paths) || !paths.length) throw new Refusal(400, "Bad request");
  const items = [];
  for (const item of paths) items.push(await entry(root, item, { reading: true }));
  for (const [id, ticket] of tickets) if (ticket.until < Date.now()) tickets.delete(id);
  const id = randomUUID();
  const parent = path.basename(items[0].folder);
  tickets.set(id, { items, name: `${items.length === 1 ? items[0].name : parent}.zip`, until: Date.now() + TICKET_LIFE });
  return { id };
}

async function* walk(file, name) {
  const stat = await fs.lstat(file);
  if (stat.isFile()) yield { file, name, stat };
  if (!stat.isDirectory()) return;
  yield { name: `${name}/`, stat };
  for (const child of await fs.readdir(file)) yield* walk(path.join(file, child), `${name}/${child}`);
}

export async function sendZip(installs, id, res) {
  const ticket = tickets.get(id);
  if (!ticket) throw new Refusal(404, "That download has expired. Start it again");
  const archive = tool(installs, "archiver")("zip", { zlib: { level: 6 } });
  const found = [];
  for (const item of ticket.items) for await (const one of walk(item.file, item.name)) found.push(one);
  res.writeHead(200, { "Content-Type": "application/zip", "Content-Disposition": attachment(ticket.name) });
  res.on("close", () => {
    if (!res.writableFinished) archive.abort();
  });
  for (const { file, name, stat } of found) {
    if (file) archive.file(file, { name, stats: stat, store: PACKED.test(name) });
    else archive.append("", { name, date: stat.mtime });
  }
  archive.finalize().catch(() => {});
  await pipeline(archive, res).catch(() => res.destroy());
}

export async function extract(root, { path: from }, installs) {
  const source = await entry(root, from);
  let archive;
  try {
    archive = await tool(installs, "unzipper").Open.file(source.file);
  } catch {
    throw new Refusal(400, `${source.name} is not a zip file, or it is damaged`);
  }
  const files = archive.files.map(file => ({ file, name: file.path.replaceAll("\\", "/") }))
    .filter(({ name }) => !JUNK.test(name));
  if (!files.length) throw new Refusal(400, "The zip is empty");
  if (files.length > MOST_FILES) throw new Refusal(400, "The zip holds too many files");
  if (files.some(({ file }) => file.flags & 1)) throw new Refusal(400, "The zip has a password, so it cannot be extracted here");
  for (const item of files) {
    item.parts = item.name.replace(/\/$/, "").split("/");
    try {
      item.parts.forEach(checkName);
    } catch {
      throw new Refusal(400, `The zip was not extracted. It holds a file with an unsafe name: ${item.name.slice(0, 120)}`);
    }
  }
  let allowed = files.reduce((sum, { file }) => sum + file.uncompressedSize, 0);
  const { free } = await space(source.folder);
  if (allowed + KEEP_FREE > free) throw new Refusal(507, "There is not enough free space on the server");

  const work = path.join(await workspace(root), randomUUID());
  try {
    await fs.mkdir(work);
    for (const { file, name, parts } of files) {
      const target = path.join(work, ...parts);
      if (name.endsWith("/")) {
        await fs.mkdir(target, { recursive: true });
        continue;
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      const count = new Transform({
        transform(chunk, encoding, done) {
          allowed -= chunk.length;
          done(allowed < 0 ? new Refusal(400, "The zip is larger than it claims, so it was not extracted") : null, chunk);
        }
      });
      await pipeline(file.stream(), count, createWriteStream(target, { flags: "wx" }));
    }
    const top = await fs.readdir(work);
    const single = top.length === 1;
    const result = single ? path.join(work, top[0]) : work;
    const isFolder = (await fs.lstat(result)).isDirectory();
    const name = await freeName(source.folder, single ? top[0] : path.parse(source.name).name, isFolder);
    await fs.rename(result, path.join(source.folder, name));
    return { name };
  } catch (error) {
    if (error instanceof Refusal || error.code === "ENOSPC") throw error;
    if (error.code === "EEXIST") throw new Refusal(400, "The zip holds two files with the same name, so it was not extracted");
    throw new Refusal(400, `The zip could not be extracted: ${error.message}`);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
    await fs.rmdir(path.dirname(work)).catch(() => {});
  }
}
