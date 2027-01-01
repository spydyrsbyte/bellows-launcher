import fs from "node:fs/promises";
import path from "node:path";
import { Refusal } from "./files.mjs";

const ALLOWED = /^(codemirror|@codemirror\/[a-z-]+|@lezer\/[a-z-]+|@marijn\/find-cluster-break|crelt|style-mod|w3c-keyname)$/;
const IMPORT = /(\bfrom\s*|\bimport\s*)(["'])([^"'.][^"']*)\2/g;

export async function sendLibrary(installs, name, res) {
  if (!ALLOWED.test(name)) throw new Refusal(404, "Not found");
  for (const install of installs) {
    const folder = path.join(install, "node_modules", ...name.split("/"));
    const about = await fs.readFile(path.join(folder, "package.json"), "utf8").then(JSON.parse, () => null);
    if (!about) continue;
    const main = about.exports?.import ?? about.exports?.["."]?.import ?? about.module ?? about.main;
    const code = await fs.readFile(path.join(folder, typeof main === "string" ? main : main.default), "utf8");
    const base = "../".repeat(name.split("/").length - 1) || "./";
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "private, max-age=3600" });
    res.end(code.replace(IMPORT, (all, start, quote, wanted) => ALLOWED.test(wanted) ? `${start}${quote}${base}${wanted}${quote}` : all));
    return;
  }
  throw new Refusal(404, "No installed Foundry has the code editor");
}
