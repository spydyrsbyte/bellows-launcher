export async function openGame(id, launcher, log) {
  const fail = message => {
    launcher.job = { state: "failed", game: id, error: message };
    launcher.notice = message;
    log(message);
  };
  if (globalThis.config.license.needsSignature) return fail("Foundry's license must be signed before a game can open");
  if (globalThis.game.world) return fail("Another world is already running");
  const world = globalThis.packages.World.get(id);
  if (!world) return fail(`There is no game named "${id}" in this version`);
  if (world.locked) return fail(`${world.title} is locked`);
  if (world.unavailable) return fail(`${world.title} cannot run on this version. Check its game system in Foundry`);

  launcher.job = { state: "opening", game: id };
  log(`Opening ${world.title}`);
  try {
    await world.setup();
    launcher.job = { state: "done", game: id };
  } catch (error) {
    fail(`${world.title} could not be opened: ${error.message}`);
    await world.deactivate(null, { asAdmin: true }).catch(problem => log(problem.message));
  }
}
