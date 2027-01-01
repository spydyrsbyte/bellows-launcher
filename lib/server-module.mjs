import fs from "node:fs";

const ID = "merritt-server";
const SCRIPT = `modules/${ID}/${ID}.js`;

export function serverModule(compatibility) {
  return {
    scripts: [SCRIPT],
    manifest: {
      id: ID,
      title: "Merritt Server",
      description: "<p>Adds a global named server, which modules and macros use to run functions on the Foundry server. Part of Bellows Launcher.</p>",
      version: "0.1.0",
      compatibility,
      library: true,
      flags: { launcher: {} }
    }
  };
}

export function serveServerModule(web, isVirtualModule, log) {
  web.use(({ req, res, parts }) => {
    if (req.method !== "GET" || parts.join("/") !== SCRIPT || !isVirtualModule(ID)) return false;
    fs.promises.readFile(new URL(`server-module/${ID}.js`, import.meta.url)).then(content => {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
      res.end(content);
    }).catch(error => {
      log(error.stack);
      res.writeHead(500).end();
    });
    return true;
  });
}