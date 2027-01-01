import { randomUUID } from "node:crypto";

export function createWeb(server) {
  const routes = [];
  const instance = randomUUID();
  const prefix = server.routePrefix ? `/${server.routePrefix}` : "";
  const listeners = server.server.listeners("request");

  server.server.removeAllListeners("request");
  server.server.on("request", (req, res) => {
    const url = new URL(req.url.replace(/^\/+/, "/"), "http://localhost");
    if (!prefix || url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)) {
      const parts = url.pathname.slice(prefix.length).split("/").filter(Boolean);
      for (const route of routes) if (route({ req, res, url, parts })) return;
    }
    for (const listener of listeners) listener.call(server.server, req, res);
  });

  return {
    prefix,
    instance,
    use: route => routes.push(route),
    json,
    readJson,
    isAdmin(req) {
      if (!globalThis.config.adminPassword) return false;
      const id = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
      const session = id && server.sessions.sessions.get(id);
      return !!session && session.admin === true && Number(session.expires) > Date.now();
    }
  };
}

export function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export async function readJson(req, limit = 10_000) {
  let text = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    text += chunk;
    if (text.length > limit) throw new Error("Request is too large");
  }
  return JSON.parse(text);
}
