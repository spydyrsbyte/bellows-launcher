import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const DEFAULT_CONFIG = path.join(ROOT, "data", "launcher.json");
export const DEFAULT = ".default";
const STARTUP = "foundry-version";
export const LOCK = { location: 1, version: 2, port: 4, data: 8 };
const ALL = 15;

export function find(object, label) {
  const wanted = String(label).toLowerCase();
  const matches = Object.keys(object ?? {}).filter(key => key.toLowerCase() === wanted);
  if (matches.length > 1) throw new Error(`These names differ only by case: ${matches.join(", ")}`);
  return matches[0] ?? null;
}

// Each launcher.json adds to the ones before it, and wins where both set the same thing
export function load(files) {
  return [files].flat().map(read).reduce(merge, {});
}

// The launcher only ever saves to the last one
export const ownFile = files => [files].flat().at(-1);

const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);

function merge(below, above) {
  const merged = { ...below };
  for (const [name, value] of Object.entries(above)) {
    const key = find(merged, name) ?? name;
    merged[key] = isObject(merged[key]) && isObject(value) ? merge(merged[key], value) : value;
  }
  return merged;
}

function read(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Could not read ${file}: ${error.message}`);
  }
}

export function labels(config) {
  return Object.keys(config.foundry ?? {}).filter(key => key.toLowerCase() !== DEFAULT);
}

export function resolve(config, wanted) {
  const available = labels(config);
  const asked = wanted || config.startup?.[STARTUP] || (available.length === 1 ? available[0] : null);
  if (!asked) throw new Error(`Set startup["foundry-version"] to one of: ${available.join(", ")}`);
  const label = find(Object.fromEntries(available.map(key => [key, true])), asked);
  if (!label) throw new Error(`There is no Foundry named "${asked}". Available: ${available.join(", ")}`);

  const entry = config.foundry[label];
  if (!entry.location) throw new Error(`"${label}" has no location`);
  const base = path.resolve(ROOT, entry.location);
  const main = [base, path.join(base, "resources", "app")]
    .map(dir => path.join(dir, "main.mjs"))
    .find(file => fs.existsSync(file));
  if (!main) throw new Error(`"${label}" has no Foundry server in ${base}`);

  const data = entry.data || defaults(config).data;
  return {
    label,
    main,
    version: entry.version ?? null,
    data: data ? path.resolve(ROOT, data) : null,
    port: entry.port || defaults(config).port || null
  };
}

export function defaults(config) {
  const key = find(config.foundry, DEFAULT);
  return key ? config.foundry[key] : {};
}

export function locksOf(config, label) {
  const key = find(config.foundry, label);
  const value = (key && config.foundry[key].locked) ?? defaults(config).locked ?? ALL;
  return Number.isInteger(value) && value >= 0 && value <= ALL ? value : ALL;
}

export function canAdd(config) {
  return !(locksOf(config, DEFAULT) & (LOCK.location | LOCK.version));
}

function write(file, text) {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, text);
  fs.renameSync(temporary, file);
}

export function saveStartup(files, label) {
  const file = ownFile(files);
  const text = fs.readFileSync(file, "utf8");
  const config = JSON.parse(text);
  config.startup = { ...config.startup, [STARTUP]: label };
  const pattern = /("startup"\s*:\s*\{[^{}]*?"foundry-version"\s*:\s*)"(?:[^"\\]|\\.)*"/;
  let next = text.replace(pattern, (_, before) => before + JSON.stringify(label));
  if (JSON.stringify(JSON.parse(next)) !== JSON.stringify(config)) next = JSON.stringify(config, null, 4) + "\n";
  write(file, next);
}

export function readRelease(main) {
  const { release } = JSON.parse(fs.readFileSync(path.join(path.dirname(main), "package.json"), "utf8"));
  return { generation: release.generation, version: `${release.generation}.${release.build}` };
}

function checkFolder(data) {
  const folder = path.resolve(ROOT, data);
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error("The data folder does not exist");
}

export function saveVersion(files, label, settings, create) {
  const config = load(files);
  if (create) {
    if (!canAdd(config)) throw new Error("Adding versions is locked");
    if (!/^[a-z0-9][a-z0-9 ._-]{0,39}$/i.test(label)) throw new Error("Use up to 40 letters, numbers, spaces, dots or dashes for the name");
    if (find(config.foundry, label)) throw new Error("That name is already used");
  }
  const key = create ? label : find(config.foundry, label);
  if (!key) throw new Error("There is no version with that name");
  const isDefault = key.toLowerCase() === DEFAULT;
  const locks = locksOf(config, create ? DEFAULT : key);
  const entry = { ...config.foundry[key] };
  const given = name => {
    if (settings[name] === undefined) return null;
    if (locks & LOCK[name]) throw new Error(`The ${name} setting is locked`);
    return String(settings[name]).trim();
  };

  const data = given("data");
  if (data) checkFolder(data);
  if (data !== null) {
    if (data) entry.data = data;
    else delete entry.data;
  }

  const port = given("port");
  if (port && (!/^\d+$/.test(port) || port < 1 || port > 65535)) throw new Error("The port must be a number from 1 to 65535");
  if (port !== null) {
    if (port) entry.port = Number(port);
    else delete entry.port;
  }

  const location = isDefault ? null : given("location");
  if (location !== null) {
    entry.location = location;
    const { version } = readRelease(resolve({ foundry: { [key]: entry } }, key).main);
    if (locks & LOCK.version && version !== entry.version) {
      throw new Error(`The version is locked to ${entry.version ?? "its current one"}, but that folder has ${version}`);
    }
    entry.version = version;
  } else if (create) throw new Error("Give the Foundry folder");

  const own = read(ownFile(files));
  own.foundry ??= {};
  const ownKey = find(own.foundry, key) ?? key;
  const shared = load([files].flat().slice(0, -1)).foundry ?? {};
  const sharedEntry = shared[find(shared, key)] ?? {};
  const changed = { ...own.foundry[ownKey] };
  for (const name of ["location", "version", "data", "port"]) {
    if (entry[name] === config.foundry[key]?.[name]) continue;
    if (entry[name] !== undefined) changed[name] = entry[name];
    else if (sharedEntry[name]) changed[name] = "";
    else delete changed[name];
  }
  own.foundry[ownKey] = changed;
  write(ownFile(files), JSON.stringify(own, null, 4) + "\n");
}

export function isShared(files, label) {
  return !!find(load([files].flat().slice(0, -1)).foundry, label);
}

export function removeVersion(files, label) {
  const config = load(files);
  const key = find(config.foundry, label);
  if (!key) throw new Error("There is no version with that name");
  if (key.toLowerCase() === DEFAULT) throw new Error("The defaults cannot be removed");
  if (locksOf(config, key)) throw new Error("This version has locked settings");
  const chosen = config.startup?.[STARTUP];
  if (chosen && chosen.toLowerCase() === key.toLowerCase()) throw new Error("Foundry starts on this version. Switch to another one first");
  if (isShared(files, key)) throw new Error("This version comes from the shared launcher.json, so it cannot be removed here");
  const own = read(ownFile(files));
  delete own.foundry[find(own.foundry, key)];
  write(ownFile(files), JSON.stringify(own, null, 4) + "\n");
}
