import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function databaseFile(folder, name) {
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`"${name}" is not a valid database name`);
  return path.join(folder, `${name}.db`);
}

export function createDatabases(folder) {
  return function openDatabase(name) {
    const file = databaseFile(folder, name);
    const db = new DatabaseSync(file);
    if (process.platform !== "win32") fs.chmodSync(file, 0o600);
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    return db;
  };
}
