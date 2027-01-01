const CALL_LIMIT = 60_000;
const LAUNCHER_LIMIT = 5_000;
const listeners = new Map();

const socket = new Promise(resolve => {
  const look = () => globalThis.game?.socket ? resolve(globalThis.game.socket) : setTimeout(look, 50);
  look();
});

async function send(name, data, limit) {
  const connected = await socket;
  return new Promise((resolve, reject) => {
    connected.timeout(limit).emit("launcher", name, data, (error, reply) => {
      if (error) reject(new Error(`The server did not answer ${name}`));
      else resolve(reply);
    });
  });
}

const available = send("ping", {}, LAUNCHER_LIMIT).then(() => true, () => false);

async function call(name, data = {}) {
  if (!await available) throw new Error("This Foundry server is not running through the launcher");
  const reply = await send(name, data, CALL_LIMIT);
  if (!reply.ok) throw new Error(reply.error);
  return reply.result;
}

const own = {
  available,
  on(name, listener) {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(listener);
  },
  off(name, listener) {
    listeners.get(name)?.delete(listener);
  }
};

const names = make => new Proxy(Object.create(null), {
  get: (known, name) => typeof name === "symbol" || name === "then" ? undefined : known[name] ??= make(name)
});

const spaces = names(space => names(action => data => call(`${space}/${action}`, data)));

globalThis.server = new Proxy(own, {
  get: (target, name) => Object.hasOwn(target, name) ? target[name] : spaces[name]
});

socket.then(connected => connected.on("launcher.event", (name, data) => {
  for (const listener of listeners.get(name) ?? []) {
    try {
      listener(data);
    } catch (error) {
      console.error(`A server.on("${name}") listener failed`, error);
    }
  }
}));
