import { randomBytes } from "node:crypto";

const LIFETIME = 120_000;

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Foundry sign-in</title>
<style>body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; box-sizing: border-box; text-align: center; font: 20px system-ui, sans-serif; color: #f4f1ea; background: #1b1b1f; }</style>
</head>
<body>
<p>Signing in…</p>
<script type="module">
const text = document.querySelector("p");
const key = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
try {
  const response = await fetch(location.pathname, { method: "POST", headers: { "Content-Type": "application/json", "X-Launcher": "1" }, body: JSON.stringify({ key }) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  location.replace(answer.redirect);
} catch (error) {
  text.textContent = error.message;
}
</script>
</body>
</html>`;

export function createSignIn(server, web) {
  const keys = new Map();
  const userIn = id => {
    const { game } = globalThis;
    return game?.ready && game.world ? game.users.find(user => user.id === id && user.role > 0) : undefined;
  };

  server.io.on("connection", socket => {
    socket.on("launcher.phone.key", reply => {
      if (typeof reply !== "function") return;
      const user = socket.userId && userIn(socket.userId);
      if (!user) return reply({ error: "You are not signed in to this world" });
      for (const [key, entry] of keys) if (entry.user === user.id || entry.expires < Date.now()) keys.delete(key);
      const key = randomBytes(16).toString("base64url");
      keys.set(key, { user: user.id, world: globalThis.game.world.id, expires: Date.now() + LIFETIME });
      reply({ key, lifetime: LIFETIME });
    });
  });

  async function signIn(req, res) {
    const { key } = await web.readJson(req);
    const entry = keys.get(key);
    keys.delete(key);
    const { world } = globalThis.game ?? {};
    const user = entry && entry.expires > Date.now() && entry.world === world?.id && userIn(entry.user);
    if (!user) throw new Error("This code has expired or was already used. Scan a new one from your PC.");
    await world.canJoin?.(user);
    const cookies = [`launcher-view=phone; Path=/; Max-Age=31536000; SameSite=Lax`];
    const session = server.sessions.getOrCreate({ headers: {}, ip: req.socket.remoteAddress }, {
      cookie(name, value, { maxAge, sameSite, secure, httpOnly }) {
        cookies.push([`${name}=${encodeURIComponent(value)}`, "Path=/", `Max-Age=${Math.floor(maxAge / 1000)}`, `SameSite=${sameSite}`, secure && "Secure", httpOnly && "HttpOnly"].filter(Boolean).join("; "));
      }
    });
    session.worlds[world.id] = user.id;
    world.onUserLogin(user);
    res.setHeader("Set-Cookie", cookies);
    web.json(res, 200, { redirect: `${web.prefix}/game` });
    for (const socket of server.io.sockets.sockets.values()) if (socket.userId === user.id) socket.emit("launcher.phone.used");
  }

  web.use(({ req, res, parts }) => {
    if (parts.join("/") !== "launcher/phone/link") return false;
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(PAGE);
    } else if (req.method === "POST" && req.headers["x-launcher"] === "1") {
      signIn(req, res).catch(error => web.json(res, 403, { error: error.message }));
    } else web.json(res, 405, { error: "Not allowed" });
    return true;
  });
}
