const GAMEMASTER = 4;
const SECRET = ["password", "passwordSalt"];

function split(uuid) {
  const parts = String(uuid).split(".");
  const pack = parts[0] === "Compendium" ? parts.splice(0, 3).slice(1).join(".") : null;
  if (parts.length < 2 || parts.length % 2 || parts.some(part => !part)) throw new Error(`"${uuid}" is not the UUID of something in this world`);
  return { pack, parts };
}

const join = (pack, parts) => [...(pack ? ["Compendium", pack] : []), ...parts].join(".");

const tokenActor = parts => parts.findIndex((part, i) => i % 2 === 0 && part === "Actor" && parts[i - 2] === "Token");

async function throughToken(pack, parts) {
  const at = tokenActor(parts);
  if (at < 0) return parts;
  const token = await globalThis.fromUuid(join(pack, parts.slice(0, at)));
  if (!token) throw new Error("That token does not exist");
  await token.loadRelatedDocuments();
  return [...parts.slice(0, at), "ActorDelta", token.delta?._id ?? token.id, ...parts.slice(at + 2)];
}

async function target(uuid) {
  const { pack, parts } = split(uuid);
  const direct = await throughToken(pack, parts);
  const type = direct.at(-2);
  if (type === "User") throw new Error("Server code cannot change users");
  const parent = direct.slice(0, -2);
  return {
    type,
    id: direct.at(-1),
    where: {
      ...(pack && { pack }),
      ...(parent.length && { parentUuid: join(pack, parent) }),
      ...(type === "ActorDelta" && { syntheticActorUpdate: true })
    }
  };
}

function clean(document, uuid) {
  const data = document.toObject();
  for (const field of SECRET) delete data[field];
  return { ...data, uuid };
}

export function createDocuments(events) {
  function request(type, action, operation, source) {
    const { db, express, game } = globalThis;
    if (!game?.ready || !game.world) throw new Error("No world is ready");
    const user = game.users.find(entry => entry.role === GAMEMASTER);
    if (!user) throw new Error("This world has no gamemaster user");
    const handlers = {};
    const through = room => ({
      emit: (...message) => events.from(source, () => (room ? express.io.to(room) : express.io).emit(...message))
    });
    db.DatabaseBackend.socketListeners({ user, userId: user.id, on: (name, handler) => handlers[name] = handler, broadcast: through(), to: through });
    return new Promise((resolve, reject) => {
      Promise.resolve(handlers.modifyDocument({ type, action, operation }, answer => {
        const response = answer.results?.at(-1) ?? answer;
        if (response.error) reject(new Error(response.error.message));
        else resolve(response.result ?? []);
      })).catch(reject);
    });
  }

  return {
    async get(source, uuid) {
      const { pack, parts } = split(uuid);
      const at = tokenActor(parts);
      if (at < 0) {
        const document = await globalThis.fromUuid(uuid).catch(() => null);
        return document ? clean(document, uuid) : null;
      }
      const token = await globalThis.fromUuid(join(pack, parts.slice(0, at))).catch(() => null);
      await token?.loadRelatedDocuments();
      let document = token?.actor;
      for (let i = at + 2; document && i < parts.length; i += 2) document = document.getEmbeddedDocument(parts[i], parts[i + 1]);
      return document ? clean(document, uuid) : null;
    },

    async create(source, type, data, { parent = null, pack = null, ...options } = {}) {
      if (type === "User") throw new Error("Server code cannot change users");
      const place = parent && split(parent);
      const inside = place ? join(place.pack, await throughToken(place.pack, place.parts)) : null;
      const from = place?.pack ?? pack;
      const author = type === "ChatMessage" && globalThis.game?.users?.find(entry => entry.role === GAMEMASTER)?.id;
      const made = await request(type, "create", {
        ...options, data: [data].flat().map(entry => ({ ...(author && { author }), ...entry })), ...(from && { pack: from }), ...(inside && { parentUuid: inside })
      }, source);
      const base = parent ?? (from ? `Compendium.${from}` : null);
      const named = made.map(entry => ({ ...entry, uuid: [base, type, entry._id].filter(Boolean).join(".") }));
      return Array.isArray(data) ? named : named[0] ?? null;
    },

    async update(source, uuid, changes, options = {}) {
      const { type, id, where } = await target(uuid);
      const [changed = null] = await request(type, "update", { ...options, ...where, updates: [{ ...changes, _id: id }] }, source);
      return changed;
    },

    async delete(source, uuid, options = {}) {
      const { type, id, where } = await target(uuid);
      if (type === "ActorDelta") throw new Error("The actor of a token is deleted by deleting the token");
      const gone = await request(type, "delete", { ...options, ...where, ids: [id] }, source);
      return gone.length > 0;
    }
  };
}
