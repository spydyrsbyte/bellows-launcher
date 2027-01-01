import { randomBytes } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const TICKET_LIFE = 10 * 60_000;
const LOCKOUT = 15 * 60_000;
const DAY = 24 * 60 * 60_000;

const purposeOf = value => value === "admin" ? "admin" : "join";

class Refusal extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function createLimiter(limit, now = Date.now) {
  const tries = new Map();
  return {
    take(key) {
      for (const [other, entry] of tries) if (entry.until <= now()) tries.delete(other);
      const entry = tries.get(key) ?? { count: 0, until: now() + LOCKOUT };
      if (entry.count >= limit) return false;
      entry.count++;
      tries.set(key, entry);
      return true;
    },
    clear: key => tries.delete(key)
  };
}

export function installLogins(server, web, accounts, log, { discord = null, listGames = () => [], listPlayers, removePlayer } = {}) {
  const { json, readJson } = web;
  const tickets = new Map();
  const perAddress = createLimiter(5);
  const perName = createLimiter(30);

  // A linked user belongs to an account, so its old Foundry password no longer opens it
  const { authenticateUser } = server.sessions;
  server.sessions.authenticateUser = async function (req, res) {
    const world = globalThis.game.world?.id ?? "";
    const linked = accounts.linkedUsers(world);
    if ([req.body?.userId, req.body?.userid].some(id => linked.has(String(id)))) {
      res.status(401).send("This user now logs in on the User tab");
      return { request: "join", status: "failed" };
    }
    return authenticateUser.call(this, req, res);
  };

  web.use(({ req, res, url, parts }) => {
    if (parts[0] !== "launcher" || parts[1] !== "account") return false;
    handle(req, res, parts.slice(2).join("/"), url.searchParams).catch(error => {
      if (error instanceof Refusal) return json(res, error.status, { error: error.message });
      log(error.stack);
      if (!res.headersSent) json(res, 500, { error: "Something went wrong. See the launcher log" });
    });
    return true;
  });

  const open = {
    login: async (req, res, { name, password, purpose }) => {
      const account = await limited(req, `account ${String(name).trim().toLowerCase()}`, () => accounts.verify(name, password));
      if (!account) throw new Refusal("Wrong name or password", 401);
      return next(req, res, newTicket({ account: account.id, purpose: purposeOf(purpose) }));
    },
    discord: async (req, res) => {
      const id = discord?.getCookie(req, "ticket");
      discord?.setCookie(res, "ticket", "");
      const problem = tickets.get(id)?.problem;
      if (problem) {
        tickets.delete(id);
        throw new Refusal(problem, 403);
      }
      return next(req, res, id);
    },
    password: async (req, res, { ticket, password }) => {
      const { account, mustChange } = use(ticket);
      if (!mustChange) throw new Refusal("Log in again");
      await attempt(() => accounts.setPassword(account.id, password, false));
      return next(req, res, ticket);
    },
    link: async (req, res, { ticket, user: userId, password }) => {
      const { account, purpose, mustChange } = use(ticket);
      if (mustChange || purpose !== "join") throw new Refusal("Log in again");
      const world = runningWorld();
      const user = typeof userId === "string" && globalThis.game.users.some(entry => entry.id === userId)
        ? await globalThis.db.User.get(userId) : null;
      if (!user) throw new Refusal("Choose your user");
      const { testPassword } = await import(pathToFileURL(path.join(globalThis.paths.code, "core", "auth.mjs")).href);
      const test = text => {
        try {
          return testPassword(text, user.password, user.passwordSalt) === true;
        } catch {
          return false;
        }
      };
      if (user.role >= 3 && test("")) throw new Refusal("This user has no password. Set one in Foundry before linking it");
      const correct = await limited(req, `user ${world.id} ${user.id}`, () => test(String(password ?? "")));
      if (!correct) throw new Refusal("That is not this user's Foundry password", 401);
      await attempt(() => accounts.link(account.id, world.id, user.id, user.name));
      log(`Account ${account.name} linked to ${user.name} in ${world.id}`);
      return next(req, res, ticket);
    }
  };

  const manage = {
    create: body => accounts.create(body),
    reset: async ({ id, password }) => {
      await accounts.setPassword(id, password, true);
      endSessions(id);
    },
    admin: ({ id, admin }) => {
      accounts.setAdmin(id, admin);
      if (!admin) endSessions(id);
    },
    "discord-id": ({ id, discord: value }) => {
      const old = accounts.get(id)?.discord;
      accounts.setDiscord(id, value);
      if (old && accounts.get(id).discord !== old) endSessions(id);
    },
    assign: async ({ id, world, user: userId }) => {
      const user = (await listPlayers(world)).find(player => player.id === userId);
      if (!user) throw new Error("Choose a user from that game");
      if (!accounts.get(id)) throw new Error("That account no longer exists");
      const [link] = accounts.links(id, world);
      if (link) throw new Error(`This account is already linked to ${link.name} in that game. Unlink that first`);
      accounts.link(id, world, user.id, user.name);
      endUser(world, user.id);
    },
    ban: ({ id, banned }) => {
      accounts.setBanned(id, banned);
      if (banned === true) endSessions(id);
    },
    "remove-player": async ({ id, world, user }) => {
      const link = accounts.links(id, world).find(entry => entry.user === user);
      if (!link) throw new Error("That player is no longer linked");
      const removed = await removePlayer(world, user);
      accounts.unlink(id, world, user);
      endUser(world, user);
      log(removed ? `Removed ${link.name} from ${world}` : `${link.name} was already gone from ${world}`);
    },
    remove: ({ id }) => {
      accounts.remove(id);
      endSessions(id);
    },
    unlink: ({ id, world, user }) => {
      accounts.unlink(id, world, user);
      endSessions(id);
    }
  };

  function overview() {
    const titles = new Map(listGames().map(game => [game.id, game.title]));
    const list = accounts.list().map(account => ({
      ...account, links: account.links.map(link => ({ ...link, title: titles.get(link.world) ?? link.world }))
    }));
    return { accounts: list, discord: !!discord };
  }

  function mustBeAdmin(req) {
    if (!web.isAdmin(req)) throw new Refusal("Log in as the administrator first. Accounts need a Foundry administrator password to be set", 401);
  }

  async function handle(req, res, name, query) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method === "GET" && name === "status") return json(res, 200, { enabled: accounts.any(), discord: discord?.start ?? null, linked: [...accounts.linkedUsers(globalThis.game.world?.id ?? "")] });
    if (req.method === "GET" && discord && name === "discord/start") return toDiscord(res, query);
    if (req.method === "GET" && discord && name === "discord") return fromDiscord(req, res, query);
    if (req.method === "GET" && name === "list") {
      mustBeAdmin(req);
      return json(res, 200, overview());
    }
    if (req.method === "GET" && name === "games") {
      mustBeAdmin(req);
      return json(res, 200, { games: listGames() });
    }
    if (req.method === "GET" && name === "players") {
      mustBeAdmin(req);
      const world = query.get("world");
      const players = await attempt(() => listPlayers(world));
      const taken = accounts.linkedUsers(world);
      return json(res, 200, { players: players.filter(player => player.role > 0 && !taken.has(player.id)) });
    }
    if (req.method !== "POST") throw new Refusal("Not found", 404);
    if (req.headers["x-launcher"] !== "1") throw new Refusal("Not allowed", 403);
    const body = await readJson(req).catch(() => null);
    if (!body || typeof body !== "object") throw new Refusal("Bad request");
    if (Object.hasOwn(open, name)) return json(res, 200, await open[name](req, res, body));
    if (!Object.hasOwn(manage, name)) throw new Refusal("Not found", 404);
    mustBeAdmin(req);
    if (name === "ban" && body.banned && body.id === sessionOf(req)?.launcherAccount) throw new Refusal("You cannot ban yourself");
    await attempt(() => manage[name](body));
    json(res, 200, overview());
  }

  function toDiscord(res, query) {
    const state = discord.newState(purposeOf(query.get("purpose")));
    discord.setCookie(res, "state", state);
    res.writeHead(302, { Location: discord.loginPage(state) });
    res.end();
  }

  async function fromDiscord(req, res, query) {
    const state = discord.getCookie(req, "state");
    discord.setCookie(res, "state", "");
    const purpose = purposeOf(state?.split(".")[1]);
    const ticket = { purpose, discord: true };
    if (!state || state !== query.get("state")) ticket.problem = "That Discord login was not finished in time. Try again";
    else if (!query.get("code")) ticket.problem = "The Discord login was cancelled";
    else {
      try {
        const { id, avatar } = await discord.whoIs(query.get("code"));
        ticket.account = accounts.getByDiscord(id)?.id;
        if (ticket.account) accounts.setAvatar(ticket.account, avatar);
        else ticket.problem = `Your Discord account is not on the list here. Ask your GM to add this ID: ${id}`;
      } catch (error) {
        log(`Discord login failed: ${error.message}`);
        ticket.problem = "Discord could not confirm who you are. Try again";
      }
    }
    discord.setCookie(res, "ticket", newTicket(ticket));
    // Browsers hold back Foundry's session cookie when arriving from another site, so the login page is opened from here
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer" });
    res.end(`<!DOCTYPE html><meta charset="utf-8"><title>Logging in</title><meta http-equiv="refresh" content="0;url=${web.prefix}/${purpose === "admin" ? "auth" : "join"}#discord">`);
  }

  async function attempt(action) {
    try {
      return await action();
    } catch (error) {
      throw new Refusal(error.message);
    }
  }

  async function limited(req, key, action) {
    const address = `${req.socket.remoteAddress} ${key}`;
    if (!perAddress.take(address) || !perName.take(key)) throw new Refusal("Too many tries. Wait 15 minutes and try again", 429);
    const result = await action();
    if (result) {
      perAddress.clear(address);
      perName.clear(key);
    }
    return result;
  }

  function newTicket(details) {
    dropOldTickets();
    const id = randomBytes(24).toString("hex");
    tickets.set(id, { ...details, until: Date.now() + TICKET_LIFE });
    return id;
  }

  function dropOldTickets() {
    for (const [id, ticket] of tickets) if (ticket.until <= Date.now()) tickets.delete(id);
  }

  function use(id) {
    dropOldTickets();
    const ticket = typeof id === "string" ? tickets.get(id) : null;
    const account = ticket && accounts.get(ticket.account);
    if (!account) throw new Refusal("Log in again", 401);
    if (account.banned) throw new Refusal("This account is banned", 403);
    return { account, purpose: ticket.purpose, mustChange: !!account.must_change && !ticket.discord };
  }

  function runningWorld() {
    if (!globalThis.game.ready || !globalThis.game.world) throw new Refusal("No game is running right now", 409);
    return globalThis.game.world;
  }

  async function next(req, res, ticket) {
    const { account, purpose, mustChange } = use(ticket);
    if (mustChange) return { step: "password", ticket };
    if (purpose === "admin") {
      if (!account.admin) throw new Refusal("This account is not an administrator", 403);
      if (globalThis.config.options.externalAdminAuth) throw new Refusal("Administrator login is handled outside Foundry", 403);
      renewSession(req, res, session => {
        session.admin = true;
        session.launcherAccount = account.id;
      });
      tickets.delete(ticket);
      log(`Account ${account.name} logged in as administrator`);
      return { step: "done", go: "setup" };
    }

    const world = runningWorld();
    const { users } = globalThis.game;
    const link = accounts.links(account.id, world.id).find(entry => users.some(user => user.id === entry.user));
    if (!link) {
      const taken = accounts.linkedUsers(world.id);
      const free = users.filter(user => user.role > 0 && !taken.has(user.id)).map(user => ({ id: user.id, name: user.name }));
      return { step: "link", ticket, world: world.title, users: free };
    }
    const user = await globalThis.db.User.get(link.user);
    if (!user || user.role === 0) throw new Refusal("You are banned from this game", 403);
    try {
      await world.canJoin?.(user);
    } catch {
      throw new Refusal("You cannot join this game right now", 403);
    }
    renewSession(req, res, session => {
      session.worlds[world.id] = user.id;
      session.launcherAccount = account.id;
    });
    tickets.delete(ticket);
    world.onUserLogin(user);
    log(`Account ${account.name} joined ${world.id} as ${user.name}`);
    return { step: "done", go: "game" };
  }

  function sessionOf(req) {
    return server.sessions.sessions.get(/(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1]);
  }

  function renewSession(req, res, change) {
    const { sessions } = server.sessions;
    const old = sessionOf(req);
    if (!old || Number(old.expires) <= Date.now()) throw new Refusal("Reload the page and try again", 409);
    const id = randomBytes(12).toString("hex");
    const session = { ...old, id, admin: false, worlds: {}, messages: [] };
    change(session);
    sessions.delete(old.id);
    sessions.set(id, session);
    const { generation } = globalThis.release;
    const secure = globalThis.config.options.isSSL || globalThis.config.options.proxySSL;
    res.appendHeader("Set-Cookie", `session=${id}; Path=/; Max-Age=${DAY / 1000}; SameSite=Strict`
      + (generation >= 14 ? "; HttpOnly" : "") + (secure ? "; Secure" : ""));
  }

  function endSessions(id) {
    for (const [key, ticket] of tickets) if (ticket.account === id) tickets.delete(key);
    const { sessions } = server.sessions;
    for (const [key, session] of sessions) {
      if (session.launcherAccount !== id) continue;
      sessions.delete(key);
      disconnect(key);
    }
  }

  function endUser(world, user) {
    for (const [key, session] of server.sessions.sessions) {
      if (session.worlds?.[world] !== user) continue;
      delete session.worlds[world];
      disconnect(key);
    }
  }

  function disconnect(session) {
    for (const socket of server.io.sockets.sockets.values()) {
      if (socket.session?.id === session) socket.disconnect(true);
    }
  }
}
