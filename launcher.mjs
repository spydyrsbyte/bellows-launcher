const NEEDED = [24, 22, 3];
const have = process.versions.node.split(".").map(Number);
const older = NEEDED.map((part, i) => have[i] - part).find(difference => difference !== 0) < 0;

function stop(message) {
  console.error(`[launcher] ${message}`);
  process.exit(1);
}

if (older) stop(`The launcher needs Node ${NEEDED.join(".")} or newer. You have ${process.versions.node}. Get it from https://nodejs.org`);
try {
  const { DatabaseSync } = await import("node:sqlite");
  new DatabaseSync(":memory:").close();
} catch (error) {
  stop(`The launcher needs SQLite, and this copy of Node cannot open it: ${error.message}`);
}
await import("./lib/main.mjs");
