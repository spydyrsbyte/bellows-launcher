import { loadListed } from "./listed.mjs";

export function loadApps(config, log) {
  return loadListed("Application", () => "apps", "app.mjs", config.applications, log, app => ({
    title: app.title,
    description: app.description,
    handle: app.handle.bind(app),
    close: app.close?.bind(app),
    tidy: app.tidy?.bind(app)
  }));
}
