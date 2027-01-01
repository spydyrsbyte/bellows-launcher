import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, find } from "./config.mjs";

export function findFolder(root, name) {
  const base = path.join(ROOT, root);
  const names = fs.existsSync(base) ? fs.readdirSync(base) : [];
  const id = find(Object.fromEntries(names.map(entry => [entry, true])), name);
  if (!id) throw new Error(`there is no ${root}/${name} folder`);
  return { id, folder: path.join(base, id) };
}

export async function loadListed(kind, rootOf, file, listed, log, start) {
  const loaded = [];
  for (const [name, entry] of Object.entries(listed ?? {})) {
    const settings = entry ?? {};
    if (settings.enabled === false) continue;
    try {
      const { id, folder } = findFolder(rootOf(settings), name);
      if (loaded.some(other => other.id === id)) throw new Error("it is listed twice");
      const { default: definition } = await import(pathToFileURL(path.join(folder, file)).href);
      loaded.push({ id, folder, ...await start(definition, settings, id) });
      log(`${kind} loaded: ${definition.title ?? id}`);
    } catch (error) {
      log(`${kind} "${name}" could not be loaded: ${error.message}`);
    }
  }
  return loaded;
}
