import { describe, expect, it, vi } from "vitest";
import app from "../worker/index.ts";
import { exchangeCode, sanitizeQqNickname } from "../worker/identity.ts";
import { runtime } from "../worker/runtime.ts";

const oauth = {
  QQ_CLIENT_ID: "qq-test-app", QQ_CLIENT_SECRET: "qq-test-secret",
  GITHUB_CLIENT_ID: "local-test-app", GITHUB_CLIENT_SECRET: "local-test-secret",
  POCKET_ID_CLIENT_ID: "pocket-test-app", POCKET_ID_CLIENT_SECRET: "pocket-test-secret",
  IDENTITY_DATABASE_URL: "postgres://identity.invalid/test",
  SESSION_SECRET: "test-only-session-secret-with-32-characters",
};

describe("Hono session boundary", () => {
  it("serves a working session route without contacting GitHub", async () => {
    const response = await app.request("https://panel.test/api/session", {}, {});
    expect(await response.json()).toEqual({
      login: null, configured: false, githubLogin: null, pocketIdLinked: false, qqLinked: false,
      githubConfigured: false, pocketIdConfigured: false,
      player: null, playerBindConfigured: false, playerLink: null, qqNickname: null,
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("starts GitHub PKCE with an encrypted HTTP-only cookie and rejects wrong state", async () => {
    const response = await app.request("https://panel.test/api/auth/login/github", {}, oauth);
    const destination = new URL(response.headers.get("location")!);
    expect(destination.host).toBe("github.com");
    expect(destination.searchParams.get("code_challenge_method")).toBe("S256");
    expect(destination.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).not.toContain(destination.searchParams.get("state")!);
    const callback = await app.request("https://panel.test/api/auth/callback/github?code=test&state=wrong", { headers: { Cookie: cookie.split(";")[0]! } }, oauth);
    expect(callback.headers.get("location")).toBe("/?auth=expired");
  });

  it("uses PKCE and nonce only where the provider supports them", async () => {
    const anonymous = await app.request("https://panel.test/api/auth/login/qq", {}, oauth);
    expect(new URL(anonymous.headers.get("location")!).searchParams.has("code_challenge")).toBe(false);

    const unauthenticatedBind = await app.request("https://panel.test/api/auth/link/pocketid", {
      method: "POST", headers: { Origin: "https://panel.test" },
    }, oauth);
    expect(unauthenticatedBind.status).toBe(401);
  });

  it("blocks anonymous snapshots and cross-origin mutations", async () => {
    expect((await app.request("https://panel.test/api/snapshot", {}, {})).status).toBe(401);
    expect((await app.request("https://panel.test/api/auth/logout", { method: "POST", headers: { Origin: "https://other.test" } }, oauth)).status).toBe(403);
    expect((await app.request("https://panel.test/api/auth/logout", { method: "POST", headers: { Origin: "https://panel.test" } }, oauth)).status).toBe(200);
  });

  it("uses the configured HTTPS origin behind a reverse proxy", async () => {
    const env = { ...oauth, PUBLIC_ORIGIN: "https://panel.test" };
    const url = "http://127.0.0.1:3000/api/auth/";
    const login = await app.request(url + "login/github", { headers: { "X-Forwarded-Host": "other.test" } }, env);
    expect(new URL(login.headers.get("location")!).searchParams.get("redirect_uri")).toBe("https://panel.test/api/auth/callback/github");
    expect(login.headers.get("set-cookie")).toMatch(/Secure/i);
    expect((await app.request(url + "logout", { method: "POST", headers: { Origin: "https://panel.test" } }, env)).status).toBe(200);
    expect((await app.request(url + "logout", { method: "POST", headers: { Origin: "http://127.0.0.1:3000" } }, env)).status).toBe(403);
  });

  it("binds a link flow to the authenticated account instead of accepting a submitted account", async () => {
    const response = await app.request("https://panel.test/api/auth/link/qq", {
      method: "POST", headers: { Origin: "https://panel.test" },
      body: new URLSearchParams({ accountId: crypto.randomUUID() }),
    }, oauth);
    expect(response.status).toBe(401);
  });

  it("removes the old OAuth provider and rejects anonymous or cross-origin unlink", async () => {
    const origin = "https://panel.test";
    const mutation = { method: "POST", headers: { Origin: origin } };
    expect((await app.request(origin + "/api/auth/link/mua", mutation, oauth)).status).toBe(404);
    expect((await app.request(origin + "/api/auth/callback/mua", {}, oauth)).status).toBe(404);
    expect((await app.request(origin + "/api/auth/unlink/player", mutation, oauth)).status).toBe(401);
    expect((await app.request(origin + "/api/auth/unlink/player", { ...mutation, headers: { Origin: "https://foreign.test" } }, oauth)).status).toBe(403);
  });

  it("keeps machine routes origin-independent but separately bearer protected", async () => {
    const env = { PLAYER_LINK_TOKEN: "a".repeat(32) };
    const list = await app.request("https://panel.test/api/bridge/player-links", {}, env);
    expect(list.status).toBe(401);
    expect(list.headers.get("cache-control")).toBe("no-store");
    const mutation = await app.request(`https://panel.test/api/bridge/player-links/${crypto.randomUUID()}`, {
      method: "POST", headers: { Origin: "https://foreign.test" },
    }, env);
    expect(mutation.status).toBe(401);
    expect((await app.request("https://panel.test/api/bridge/player-links/not-a-uuid", {
      method: "POST", headers: { Origin: "https://foreign.test" },
    }, env)).status).toBe(403);
  });

  it("retrieves and sanitizes the verified QQ nickname", async () => {
    expect(sanitizeQqNickname(" \u202e玩\u0000家😀 ")).toBe("玩家😀");
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("access_token=token&expires_in=7776000"))
      .mockResolvedValueOnce(new Response('callback( {"client_id":"qq-test-app","openid":"open-id"} );'))
      .mockResolvedValueOnce(new Response('{"ret":0,"nickname":"\\u202e玩家"}'));
    try {
      const identity = await exchangeCode(oauth, "qq", "code", undefined, "https://panel.test/api/auth/callback/qq");
      expect(identity).toEqual({ provider: "qq", subject: "open-id", nickname: "玩家" });
      const profile = new URL(String(fetch.mock.calls[2]![0]));
      expect(profile.pathname).toBe("/user/get_user_info");
      expect(profile.searchParams.get("oauth_consumer_key")).toBe("qq-test-app");
      expect(profile.searchParams.get("openid")).toBe("open-id");
    } finally { fetch.mockRestore(); }
  });
});

describe("runtime boundary", () => {
  it("keeps status available and refuses mutations without the host agent", async () => {
    const status = await runtime.request("https://panel.test/prod/status", {}, {});
    expect(await status.json()).toEqual({ connected: false });
    expect((await runtime.request("https://panel.test/prod/update", { method: "POST", body: "{}" }, {})).status).toBe(503);
    expect((await runtime.request("https://panel.test/dev/status", {}, {})).status).toBe(404);
  });

  it("uses the configured service identity and keeps query encoding intact", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response('{"lines":["test"]}'));
    try {
      const response = await runtime.request("https://panel.test/prod/servers/Lobby/logs?lines=25", {}, {
        HOST_AGENT_URL: "https://host.test", HOST_AGENT_TOKEN: "test-agent-token",
        CF_ACCESS_CLIENT_ID: "test-access-id", CF_ACCESS_CLIENT_SECRET: "test-access-secret",
      });
      expect(await response.json()).toEqual({ lines: ["test"] });
      const [url, init] = fetch.mock.calls[0]!;
      expect(String(url)).toBe("https://host.test/v1/prod/servers/Lobby/logs?lines=25");
      expect(new Headers(init?.headers).get("CF-Access-Client-Id")).toBe("test-access-id");
      expect(init?.redirect).toBe("error");
    } finally { fetch.mockRestore(); }
  });
});
