import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { discard } from "./trash.mjs";
import { KEEP_FREE, Refusal, UPLOADS, existing, fresh, space, workspace } from "./files.mjs";

const LARGEST_PART = 16 * 1024 ** 2;

export function createUploads() {
  const uploads = new Map();
  let starting = 0;

  function get(id) {
    const upload = uploads.get(id);
    if (!upload) throw new Refusal(404, "That upload is no longer active");
    return upload;
  }

  async function checkTarget({ root, folder, name, replace }) {
    const target = await fresh(root, folder, name);
    const stat = await fs.lstat(target).catch(() => null);
    if (stat && !stat.isFile()) throw new Refusal(409, `${name} already exists and is not a file`);
    if (stat && !replace) throw new Refusal(409, `${name} already exists`, { exists: true, size: stat.size, modified: stat.mtimeMs });
    return target;
  }

  async function start(root, { folder, name, size, replace }) {
    if (typeof folder !== "string" || typeof name !== "string" || !Number.isSafeInteger(size) || size < 0) throw new Refusal(400, "Bad request");
    const upload = { root, folder, name, size, replace: replace === true, received: 0, busy: false };
    await checkTarget(upload);
    const waiting = [...uploads.values()].reduce((sum, other) => sum + other.size - other.received, 0);
    const { free } = await space(await existing(root, folder));
    if (size + waiting + KEEP_FREE > free) throw new Refusal(507, "There is not enough free space on the server");
    const id = randomUUID();
    starting++;
    try {
      upload.file = path.join(await workspace(root), id);
      upload.handle = await fs.open(upload.file, "wx");
      uploads.set(id, upload);
    } finally {
      starting--;
    }
    return { id, received: 0 };
  }

  async function part(id, offset, req) {
    const upload = get(id);
    if (upload.busy || offset !== upload.received) throw new Refusal(409, "The upload is out of step", { received: upload.received });
    upload.busy = true;
    let taken = 0;
    try {
      for await (const chunk of req) {
        taken += chunk.length;
        if (taken > LARGEST_PART || upload.received + chunk.length > upload.size) throw new Refusal(413, "The file is larger than expected");
        for (let done = 0; done < chunk.length;) {
          const { bytesWritten } = await upload.handle.write(chunk, done, chunk.length - done, upload.received + done);
          done += bytesWritten;
        }
        upload.received += chunk.length;
      }
    } finally {
      upload.busy = false;
    }
    return { received: upload.received };
  }

  async function finish(id) {
    const upload = get(id);
    if (upload.busy || upload.received !== upload.size) throw new Refusal(409, "The upload is not complete", { received: upload.received });
    const target = await checkTarget(upload);
    await upload.handle.close();
    uploads.delete(id);
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      if (upload.replace && await fs.lstat(target).catch(() => null)) {
        await discard(upload.root, path.relative(await fs.realpath(upload.root), target).split(path.sep).join("/"));
      }
      await fs.rename(upload.file, target);
    } catch (error) {
      await fs.rm(upload.file, { force: true });
      throw error;
    }
    await tidy(upload.root);
    return {};
  }

  async function cancel(id) {
    const upload = uploads.get(id);
    if (!upload) return {};
    uploads.delete(id);
    await upload.handle.close().catch(() => {});
    await fs.rm(upload.file, { force: true });
    await tidy(upload.root);
    return {};
  }

  async function tidy(root) {
    if (!uploads.size && !starting) await fs.rmdir(path.join(await fs.realpath(root), UPLOADS)).catch(() => {});
  }

  return {
    start, part, finish, cancel,
    state: id => ({ received: get(id).received }),
    cancelAll: () => Promise.all([...uploads.keys()].map(cancel))
  };
}
