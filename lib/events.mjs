const OTHER = ["turnStart", "turnEnd", "roundStart", "roundEnd", "userConnected", "userDisconnected", "pause"];
const ACTIONS = ["create", "update", "delete"];
const BOOKKEEPING = ["_id", "_stats"];

const lower = type => type[0].toLowerCase() + type.slice(1);
const eventName = ({ type, action }) => `${type === "ActorDelta" && action === "update" ? "actor" : lower(type ?? "?")}.${action}`;

function sorted(combatants) {
  const value = ({ initiative }) => typeof initiative === "number" && Number.isFinite(initiative) ? initiative : -Infinity;
  return [...combatants].sort((a, b) => (value(a) === value(b) ? 0 : value(b) - value(a)) || (a._id > b._id ? 1 : -1));
}

export function createEvents(log, { wanted, deliver }) {
  const combats = new Map();
  const online = new Set();
  let world = null;
  let source = null;
  let queue = Promise.resolve();

  const later = action => {
    const started = world;
    queue = queue.then(() => started && started === world ? action() : null)
      .catch(error => log(`An event could not be read: ${error.message}`));
  };

  const person = id => {
    const user = globalThis.game?.users?.find(entry => entry.id === id);
    return user ? { id: user.id, name: user.name, role: user.role } : null;
  };

  const tell = (name, data) => {
    if (wanted(name)) deliver(name, data);
  };

  function known(name) {
    if (OTHER.includes(name)) return true;
    const [type, action, extra] = String(name).split(".");
    if (!type || extra !== undefined || !ACTIONS.includes(action)) return false;
    return typeof globalThis.db?.[type[0].toUpperCase() + type.slice(1)]?.documentName === "string";
  }

  function settle(state, turns) {
    if (state.turn === null || !turns.length) return state;
    if (state.turn < 0) state.turn = 0;
    if (state.turn >= turns.length) {
      if (globalThis.release.generation < 13) state.turn = turns.length - 1;
      else {
        state.turn = 0;
        state.round++;
      }
    }
    return state;
  }

  async function follow(id, change, { silent = false } = {}) {
    const combat = await globalThis.db.Combat.get(id);
    if (!combat) return combats.delete(id);
    const data = combat.toObject();
    const turns = sorted(data.combatants);
    const old = combats.get(id);
    const state = settle({ round: change.round ?? old?.round ?? data.round, turn: change.turn !== undefined ? change.turn : old ? old.turn : data.turn }, turns);
    state.combatant = turns[state.turn] ?? null;
    combats.set(id, state);
    if (!old || silent || state.round <= 0) return;
    const said = await steps(old, state, turns);
    const scene = data.scene ?? null;
    for (const { name, combatant, round, turn, skipped } of said) {
      if (!wanted(name)) continue;
      tell(name, {
        combat: { id, uuid: `Combat.${id}`, scene, round, turn }, skipped,
        ...(combatant && { combatant: await describe(id, combatant) })
      });
    }
  }

  function steps(old, now, turns) {
    const said = [];
    if (now.round === old.round && now.combatant && now.combatant._id === old.combatant?._id) return said;
    const add = (name, round, turn, skipped, combatant) => said.push({ name, round, turn, skipped, combatant });
    const last = Math.max(turns.length - 1, 0);
    const goal = now.turn ?? 0;
    let at = { round: old.round, turn: old.turn ?? -1, combatant: old.combatant };
    const ahead = now.round > at.round || (now.round === at.round && goal > at.turn);
    if (ahead) {
      let first = true;
      while (at.round < now.round || at.turn < goal) {
        const wraps = at.round === 0 || at.turn >= last;
        const next = wraps ? { round: at.round + 1, turn: 0 } : { round: at.round, turn: at.turn + 1 };
        next.combatant = turns[next.turn] ?? null;
        if (at.round > 0 && at.combatant) add("turnEnd", at.round, at.turn, !first, at.combatant);
        if (next.round !== at.round) {
          if (at.round > 0) add("roundEnd", at.round, at.turn, at.round !== old.round);
          add("roundStart", next.round, next.turn, next.round !== now.round);
        }
        const skipped = next.round !== now.round || next.turn !== goal;
        if (next.combatant) add("turnStart", next.round, next.turn, skipped, next.combatant);
        at = next;
        first = false;
      }
    } else if (now.round === old.round && now.turn === old.turn && now.combatant?._id !== old.combatant?._id) {
      if (old.combatant) add("turnEnd", now.round, goal, false, old.combatant);
      if (now.combatant) add("turnStart", now.round, goal, false, now.combatant);
    }
    return said;
  }

  async function describe(combat, combatant) {
    const { _id: id, actorId, tokenId, sceneId, name, initiative, hidden, defeated } = combatant;
    const scene = tokenId && sceneId ? await globalThis.db.Scene.get(sceneId) : null;
    const token = scene?.toObject().tokens.find(entry => entry._id === tokenId) ?? null;
    const place = token && `Scene.${sceneId}.Token.${tokenId}`;
    const actor = !actorId ? null : token && !token.actorLink ? `${place}.Actor.${actorId}` : `Actor.${actorId}`;
    return { id, uuid: `Combat.${combat}.Combatant.${id}`, name: name || token?.name || null, initiative, hidden, defeated, actor, token: place };
  }

  const tokenActor = async uuid => (await globalThis.fromUuid(uuid).catch(() => null))?.actorId ?? null;

  async function throughActor(uuid) {
    const parts = uuid?.split(".") ?? [];
    const at = parts.indexOf("ActorDelta");
    if (at < 0) return uuid;
    const actor = await tokenActor(parts.slice(0, at).join("."));
    return actor ? [...parts.slice(0, at), "Actor", actor, ...parts.slice(at + 2)].join(".") : uuid;
  }

  function changed(message, by) {
    const { type, action, result, userId } = message;
    const operation = message.operation ?? {};
    if (!Array.isArray(result) || !ACTIONS.includes(action)) return;
    const name = eventName(message);
    const { pack = null, parentUuid = null } = operation;
    const user = person(userId);
    if (wanted(name)) later(async () => {
      const delta = type === "ActorDelta" && action === "update";
      const inside = await throughActor(parentUuid);
      const base = inside ?? (pack ? `Compendium.${pack}` : null);
      const own = delta ? await tokenActor(parentUuid) : null;
      for (const entry of result) {
        const id = own ?? entry?._id ?? entry;
        const uuid = [base, delta ? "Actor" : type, id].filter(Boolean).join(".");
        const about = { id, uuid, parent: inside, pack, user, source: by };
        if (action === "create") deliver(name, { ...about, data: entry });
        else if (action === "delete") deliver(name, about);
        else {
          const { _id, ...changes } = entry;
          if (Object.keys(changes).some(key => !BOOKKEEPING.includes(key))) deliver(name, { ...about, changes });
        }
      }
    });
    if (pack) return;
    const silent = operation.turnEvents === false;
    if (type === "Combat") {
      for (const entry of result) {
        if (action === "delete") combats.delete(entry);
        else later(() => follow(entry._id, action === "create" ? {} : { round: entry.round, turn: entry.turn }, { silent }));
      }
    } else if (type === "Combatant" && parentUuid?.startsWith("Combat.")) {
      const turn = typeof operation.combatTurn === "number" ? operation.combatTurn : undefined;
      later(() => follow(parentUuid.split(".")[1], { turn }, { silent }));
    }
  }

  function read([name, ...data], by) {
    if (!world) return;
    if (name === "modifyDocument") changed(data[0], by);
    else if (name === "modifyDocumentBatch") for (const message of data[0].results) changed(message, by);
    else if (name === "pause") tell("pause", { paused: !!data[0], user: person(data[1]?.userId) });
    else if (name === "userActivity") {
      const [id, { active } = {}] = data;
      if (active === true && !online.has(id)) {
        online.add(id);
        tell("userConnected", { user: person(id) });
      } else if (active === false && online.delete(id)) tell("userDisconnected", { user: person(id) });
    }
  }

  function matters([name, message]) {
    if (name !== "modifyDocument") return true;
    return message?.type?.startsWith("Combat") || wanted(eventName(message ?? {}));
  }

  const NEEDED = ["modifyDocument", "modifyDocumentBatch", "pause", "userActivity"];

  return {
    known,

    from(name, action) {
      const before = source;
      source = name;
      try {
        return action();
      } finally {
        source = before;
      }
    },

    listen(io) {
      const { adapter } = io.sockets;
      const { broadcast } = adapter;
      adapter.broadcast = function (packet, options) {
        const by = source;
        const needed = world && NEEDED.includes(packet.data?.[0]) && matters(packet.data);
        broadcast.call(this, packet, options);
        if (!needed) return;
        try {
          read(JSON.parse(JSON.stringify(packet.data)), by);
        } catch (error) {
          log(`An event could not be read: ${error.message}`);
        }
      };
    },

    follow(next) {
      if (next === world) return;
      world = next;
      combats.clear();
      online.clear();
      if (!world) return;
      for (const id of Object.keys(globalThis.game.activity?.users ?? {})) online.add(id);
      later(async () => {
        for (const combat of await globalThis.db.Combat.find({})) if (!combats.has(combat.id)) await follow(combat.id, {}, { silent: true });
      });
    }
  };
}
