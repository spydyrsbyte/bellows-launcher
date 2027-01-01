import fs from "node:fs";
import path from "node:path";

const FLAG = "launcher-version";

export function generationOf(world) {
  const chosen = Number(world.flags?.[FLAG]?.generation) || 0;
  const opened = Number.parseInt(world.coreVersion ?? world.compatibility?.verified, 10);
  if (Number.isNaN(opened)) return chosen || null;
  return Math.max(chosen, opened);
}

export function flagFor(generation) {
  return { [FLAG]: { generation } };
}

function readManifest(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function setupPicture(manifest) {
  const media = Array.isArray(manifest?.media) ? manifest.media : [];
  const setup = media.find(entry => entry?.type === "setup");
  return setup?.thumbnail || setup?.url;
}

function coversOf(world, system) {
  return [setupPicture(world), world.background, system?.background, setupPicture(system)]
    .filter(cover => cover && typeof cover === "string");
}

export function readGames(user) {
  const folder = path.join(user, "Data", "worlds");
  if (!fs.existsSync(folder)) return [];
  const games = [];
  for (const id of fs.readdirSync(folder)) {
    const world = readManifest(path.join(folder, id, "world.json"));
    if (!world || world.flags?.launcher) continue;
    const covers = coversOf(world, world.system && readSystem(user, world.system));
    games.push({ id, title: world.title || id, system: world.system, generation: generationOf(world), covers });
  }
  return games.sort((a, b) => a.title.localeCompare(b.title));
}

export function readSystem(user, id) {
  return readManifest(path.join(user, "Data", "systems", id, "system.json"));
}

export function assignGeneration(user, id, generation) {
  const file = path.join(user, "Data", "worlds", id, "world.json");
  const world = JSON.parse(fs.readFileSync(file, "utf8"));
  world.flags = { ...world.flags, ...flagFor(generation) };
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(world, null, 2));
  fs.renameSync(temporary, file);
}
