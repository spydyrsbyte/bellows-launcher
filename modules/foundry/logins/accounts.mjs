import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const LENGTH = 32;

async function hash(password) {
  const salt = randomBytes(16);
  const key = await derive(password.normalize("NFKC"), salt, LENGTH, COST);
  return `${salt.toString("base64")}.${key.toString("base64")}`;
}

async function matches(password, stored) {
  const [salt, key] = stored.split(".").map(part => Buffer.from(part, "base64"));
  return timingSafeEqual(await derive(password.normalize("NFKC"), salt, LENGTH, COST), key);
}

function cleanName(name) {
  const clean = String(name ?? "").normalize("NFKC").trim();
  if (!clean || clean.length > 40 || /\p{C}/u.test(clean)) throw new Error("Use a name of 1 to 40 characters");
  return clean;
}

function checkPassword(password) {
  if (typeof password !== "string" || password.length < 8 || password.length > 200) {
    throw new Error("Use a password of at least 8 characters");
  }
}

function cleanDiscord(id) {
  const clean = String(id ?? "").trim();
  if (!clean) return null;
  if (!/^\d{17,20}$/.test(clean)) throw new Error("A Discord ID is a number of 17 to 20 digits. In Discord, right-click the person and choose Copy User ID");
  return clean;
}

export async function openAccounts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      must_change INTEGER NOT NULL DEFAULT 1,
      admin INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS link (
      account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      world_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      PRIMARY KEY (world_id, user_id)
    ) STRICT;
  `);
  const columns = new Set(db.prepare("PRAGMA table_info(account)").all().map(column => column.name));
  if (!columns.has("discord")) db.exec("ALTER TABLE account ADD COLUMN discord TEXT");
  if (!columns.has("banned")) db.exec("ALTER TABLE account ADD COLUMN banned INTEGER NOT NULL DEFAULT 0");
  if (!columns.has("avatar")) db.exec("ALTER TABLE account ADD COLUMN avatar TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS account_discord ON account (discord)");
  const nobody = await hash(randomUUID());
  const byId = db.prepare("SELECT * FROM account WHERE id = ?");
  const byName = db.prepare("SELECT * FROM account WHERE name_key = ?");
  const byDiscord = db.prepare("SELECT * FROM account WHERE discord = ?");
  const linksOf = db.prepare("SELECT world_id AS world, user_id AS user, user_name AS name FROM link WHERE account_id = ?");
  const key = name => cleanName(name).toLowerCase();
  const change = (sql, ...values) => {
    if (!db.prepare(sql).run(...values).changes) throw new Error("That account no longer exists");
  };

  const freeDiscord = (value, owner) => {
    const discord = cleanDiscord(value);
    const other = discord && byDiscord.get(discord);
    if (other && other.id !== owner) throw new Error(`That Discord ID already belongs to ${other.name}`);
    return discord;
  };

  return {
    get: id => byId.get(id),
    getByDiscord: id => byDiscord.get(id),
    any: () => !!db.prepare("SELECT 1 FROM account LIMIT 1").get(),
    list: () => db.prepare("SELECT id, name, admin, must_change, banned, discord, avatar, password <> '' AS has_password FROM account ORDER BY name_key").all()
      .map(row => ({ id: row.id, name: row.name, admin: !!row.admin, waiting: !!row.must_change, banned: !!row.banned, discord: row.discord, avatar: row.avatar, hasPassword: !!row.has_password, links: linksOf.all(row.id) })),

    // An account without a password has an empty one stored, which never matches
    async create({ name, password, admin, discord }) {
      const clean = cleanName(name);
      if (password || !cleanDiscord(discord)) checkPassword(password);
      const stored = password ? await hash(password) : "";
      if (byName.get(key(clean))) throw new Error("That name is already used");
      db.prepare("INSERT INTO account (id, name, name_key, password, must_change, admin, discord) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), clean, key(clean), stored, password ? 1 : 0, admin === true ? 1 : 0, freeDiscord(discord));
    },

    setDiscord(id, value) {
      const discord = freeDiscord(value, id);
      if (!discord && byId.get(id)?.password === "") throw new Error("This account has no password, so it needs its Discord ID. Set a password first");
      change("UPDATE account SET avatar = CASE WHEN discord IS ? THEN avatar END, discord = ? WHERE id = ?", discord, discord, id);
    },
    setAvatar: (id, avatar) => change("UPDATE account SET avatar = ? WHERE id = ?", avatar, id),

    async verify(name, password) {
      let account;
      try {
        account = byName.get(key(name));
      } catch {
        account = null;
      }
      const given = typeof password === "string" ? password.slice(0, 200) : "";
      const correct = await matches(given, account?.password || nobody);
      return account?.password && correct ? account : null;
    },

    async setPassword(id, password, mustChange) {
      checkPassword(password);
      const account = byId.get(id);
      if (account?.password && !mustChange && await matches(password, account.password)) throw new Error("Choose a different password");
      change("UPDATE account SET password = ?, must_change = ? WHERE id = ?", await hash(password), mustChange ? 1 : 0, id);
    },

    setAdmin: (id, admin) => change("UPDATE account SET admin = ? WHERE id = ?", admin === true ? 1 : 0, id),
    setBanned: (id, banned) => change("UPDATE account SET banned = ? WHERE id = ?", banned === true ? 1 : 0, id),
    remove: id => change("DELETE FROM account WHERE id = ?", id),

    links: (id, world) => linksOf.all(id).filter(link => link.world === world),
    linkedUsers: world => new Set(db.prepare("SELECT user_id FROM link WHERE world_id = ?").all(world).map(row => row.user_id)),
    link(id, world, user, name) {
      try {
        db.prepare("INSERT INTO link (account_id, world_id, user_id, user_name) VALUES (?, ?, ?, ?)").run(id, world, user, name);
      } catch {
        throw new Error("That user is already linked to an account");
      }
    },
    unlink: (id, world, user) => change("DELETE FROM link WHERE account_id = ? AND world_id = ? AND user_id = ?", id, world, user)
  };
}
