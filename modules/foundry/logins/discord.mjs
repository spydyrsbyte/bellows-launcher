import { randomBytes } from "node:crypto";

const API = "https://discord.com/api/v10";
const TIMEOUT = 10_000;
const MAX_AT_ONCE = 10;
const COOKIE_LIFE = 10 * 60;

export function createDiscord(settings, prefix) {
  const { id, secret, address } = settings;
  if (!/^\d{17,20}$/.test(id ?? "")) throw new Error('its "id" must be the client ID from Discord, in quotes');
  if (!secret || typeof secret !== "string") throw new Error('it needs the client "secret" from Discord');
  if (!/^https?:\/\//.test(address ?? "") || !URL.canParse(address)) throw new Error('its "address" must be the full address players use, such as https://foundry.example.com');
  const { origin, protocol } = new URL(address);
  const secure = protocol === "https:";
  const redirect = `${origin}${prefix}/launcher/account/discord`;
  // Browsers only accept __Host- cookies from this exact address, so no other site can plant one
  const cookieName = name => `${secure ? "__Host-" : ""}launcher-${name}`;
  let running = 0;

  async function ask(url, options) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT) });
    if (!response.ok) throw new Error(`Discord answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    return response.json();
  }

  return {
    redirect,
    start: `${redirect}/start`,

    setCookie(res, name, value) {
      res.appendHeader("Set-Cookie", `${cookieName(name)}=${value}; Path=/; Max-Age=${value ? COOKIE_LIFE : 0}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
    },

    getCookie(req, name) {
      const start = `${cookieName(name)}=`;
      return (req.headers.cookie ?? "").split(/;\s*/).find(cookie => cookie.startsWith(start))?.slice(start.length) || null;
    },

    newState: purpose => `${randomBytes(24).toString("hex")}.${purpose}`,

    loginPage(state) {
      const url = new URL("https://discord.com/oauth2/authorize");
      url.search = new URLSearchParams({ client_id: id, response_type: "code", redirect_uri: redirect, scope: "identify", state });
      return url.href;
    },

    async whoIs(code) {
      if (running >= MAX_AT_ONCE) throw new Error("Too many Discord logins at once");
      running++;
      try {
        const token = await ask(`${API}/oauth2/token`, {
          method: "POST",
          headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
          body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect })
        });
        const user = await ask(`${API}/users/@me`, { headers: { Authorization: `Bearer ${token.access_token}` } });
        if (!/^\d+$/.test(user.id ?? "")) throw new Error("Discord did not say who logged in");
        return { id: user.id, avatar: /^\w+$/.test(user.avatar ?? "") ? user.avatar : null };
      } finally {
        running--;
      }
    }
  };
}
