import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { readGames } from "./games.mjs";

const PREFIX = "!users!";
const GM = 4;

export const listGames = () => readGames(globalThis.paths.user).map(({ id, title }) => ({ id, title }));

function folderOf(id) {
  if (!listGames().some(game => game.id === id)) throw new Error("There is no such game");
  return path.join(globalThis.paths.user, "Data", "worlds", id, "data", "users");
}

export async function listPlayers(id) {
  const source = folderOf(id);
  const { game } = globalThis;
  if (game?.world?.id === id) {
    if (!game.ready) throw new Error("This game is still starting. Try again in a moment");
    return game.users.map(summary);
  }
  if (!fs.existsSync(source)) throw new Error("This game has no players yet. Open it once in Foundry first");

  // Opening a LevelDB folder changes its files, so only a copy is ever opened
  const copy = await fs.promises.mkdtemp(path.join(os.tmpdir(), "launcher-players-"));
  try {
    await fs.promises.cp(source, copy, { recursive: true, filter: file => path.basename(file) !== "LOCK" });
    return await read(copy);
  } catch (error) {
    throw new Error(`Could not read this game's players: ${error.cause?.message ?? error.message}`);
  } finally {
    await fs.promises.rm(copy, { recursive: true, force: true, maxRetries: 3 });
  }
}

// Deletes the user from the game itself. Answers false if the game no longer has that user
export async function removePlayer(id, userId) {
  const folder = folderOf(id);
  if (globalThis.game?.world) throw new Error("A game is running. Return to setup first");
  const player = (await listPlayers(id)).find(entry => entry.id === userId);
  if (!player) return false;
  const backup = path.join(globalThis.paths.user, "Backups", "launcher-players", `${id}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  await fs.promises.cp(folder, backup, { recursive: true, filter: file => path.basename(file) !== "LOCK" });
  await withDatabase(folder, async db => {
    const others = (await readAll(db)).filter(entry => entry.id !== userId);
    if (player.role === GM && !others.some(entry => entry.role === GM)) throw new Error(`${player.name} is the only GM in this game, so they cannot be removed`);
    await db.del(PREFIX + userId, { sync: true });
  });
  return true;
}

const read = folder => withDatabase(folder, readAll);

async function withDatabase(folder, action) {
  const { ClassicLevel } = createRequire(path.join(globalThis.paths.root, "main.mjs"))("classic-level");
  const db = new ClassicLevel(folder, { createIfMissing: false, keyEncoding: "utf8", valueEncoding: "json" });
  await db.open();
  try {
    return await action(db);
  } finally {
    await db.close();
  }
}

async function readAll(db) {
  const players = [];
  for await (const [, user] of db.iterator({ gt: PREFIX, lt: `${PREFIX}~` })) players.push(summary(user));
  return players;
}

function summary(user) {
  return { id: user.id ?? user._id, name: user.name, role: user.role };
}
