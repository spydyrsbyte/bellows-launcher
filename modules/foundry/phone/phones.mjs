const OWNER = 3;
const GAMEMASTER = 4;
const HIDDEN = ["cards", "folders", "items", "journal", "macros", "messages", "playlists", "scenes", "tables"];
const INDEX = ["_id", "name", "img", "type", "folder", "sort", "uuid", "pages"];
const SHARED = ["User", "Setting", "Combat"];

const isMobile = headers => /iPhone|iPod|Android.*Mobile|Mobile.*Firefox/i.test(headers["user-agent"] ?? "");
const choice = headers => /(?:^|;\s*)launcher-view=(phone|full)/.exec(headers.cookie ?? "")?.[1];
const isPhone = headers => (choice(headers) ?? (isMobile(headers) ? "phone" : "full")) === "phone";

export function createPhones(server, web) {
  const phones = new Map();

  web.use(({ req, res, parts }) => {
    if (parts.join("/") !== "launcher/phone" || req.method !== "GET") return false;
    res.setHeader("Cache-Control", "no-store");
    web.json(res, 200, { phone: isPhone(req.headers), mobile: isMobile(req.headers) });
    return true;
  });

  server.io.on("connection", socket => {
    if (!isPhone(socket.handshake.headers)) return;
    phones.set(socket, { actors: null, messages: new Set() });
    socket.on("disconnect", () => phones.delete(socket));
    socket.use((event, next) => {
      const answer = event.at(-1);
      if (event[0] === "world" && typeof answer === "function") event[event.length - 1] = data => answer(trim(socket, data));
      next();
    });
  });

  const userOf = socket => globalThis.game?.users?.find(user => user.id === socket.userId);

  function owns(user, { _id, ownership = {} }) {
    return user.role >= GAMEMASTER || user.character === _id || user.character?.id === _id || (ownership[user.id] ?? ownership.default ?? 0) >= OWNER;
  }

  const short = entry => Object.fromEntries(INDEX.filter(field => field in entry).map(field => [field, entry[field]]));

  function trim(socket, data) {
    const user = userOf(socket);
    if (!user || !data?.actors) return data;
    const actors = data.actors.filter(actor => owns(user, actor));
    phones.set(socket, { actors: new Set(actors.map(actor => actor._id)), messages: new Set() });
    const packs = data.packs?.map(pack => ({ ...pack, index: pack.index?.map?.(short) ?? pack.index }));
    return { ...data, actors, packs, ...Object.fromEntries(HIDDEN.filter(name => name in data).map(name => [name, []])) };
  }

  function forPhone(socket, message) {
    const known = phones.get(socket);
    const user = userOf(socket);
    const { type, action, result } = message;
    const { pack, parentUuid } = message.operation ?? {};
    if (!known?.actors || !user || pack || !Array.isArray(result)) return null;
    const [root, id] = parentUuid ? parentUuid.split(".") : [type];
    if (SHARED.includes(root)) return message;
    if (root === "ChatMessage") {
      if (parentUuid) return known.messages.has(id) ? message : null;
      if (action === "create") for (const entry of result) known.messages.add(entry._id);
      return keep(message, entry => known.messages.has(entry._id ?? entry));
    }
    if (root !== "Actor") return null;
    if (parentUuid) return known.actors.has(id) ? message : null;
    if (action === "create") {
      const mine = keep(message, entry => owns(user, entry));
      for (const entry of mine?.result ?? []) known.actors.add(entry._id);
      return mine;
    }
    if (action === "update" && result.some(entry => entry.ownership && !known.actors.has(entry._id) && owns(user, entry))) socket.emit("launcher.phone", "reload");
    return keep(message, entry => known.actors.has(entry._id ?? entry));
  }

  function keep(message, wanted) {
    const result = message.result.filter(wanted);
    return result.length ? { ...message, result } : null;
  }

  function translate(socket, [name, ...data]) {
    if (name === "modifyDocument") {
      const message = forPhone(socket, data[0]);
      return message && [name, message];
    }
    if (name === "modifyDocumentBatch") {
      const results = data[0].results.map(message => forPhone(socket, message)).filter(Boolean);
      return results.length ? [name, { results }] : null;
    }
    if (name === "userActivity" && data[1]?.active === undefined) return null;
    return [name, ...data];
  }

  const { adapter } = server.io.sockets;
  const { broadcast } = adapter;
  adapter.broadcast = function (packet, options) {
    if (!phones.size) return broadcast.call(this, packet, options);
    const { rooms, except } = options;
    broadcast.call(this, packet, { ...options, except: new Set([...except, ...[...phones.keys()].map(socket => socket.id)]) });
    for (const socket of phones.keys()) {
      const message = translate(socket, packet.data);
      const meant = !except.has(socket.id) && (!rooms.size || [...rooms].some(room => socket.rooms.has(room)));
      if (message && meant) socket.emit(...message);
    }
  };
}
