import { describe, expect, it, vi } from "vitest";
import app from "../worker/index.ts";
import { exchangeCode } from "../worker/identity.ts";
import { verifyPlayerSecret } from "../worker/player-secret.ts";
import { runtime } from "../worker/runtime.ts";

const oauth = {
  MUA_CLIENT_ID: "mua-test-app", MUA_CLIENT_SECRET: "mua-test-secret",
  GITHUB_CLIENT_ID: "local-test-app", GITHUB_CLIENT_SECRET: "local-test-secret",
  POCKET_ID_CLIENT_ID: "pocket-test-app", POCKET_ID_CLIENT_SECRET: "pocket-test-secret",
  IDENTITY_DATABASE_URL: "postgres://identity.invalid/test",
  SESSION_SECRET: "test-only-session-secret-with-32-characters",
};
const privateSalt = "4e437b2efc09ad01950b98c47f8dcaf40f7f849a9c54855aa60c881d81a9d14e";

describe("Hono session boundary", () => {
  it("serves a working session route without contacting GitHub", async () => {
    const response = await app.request("https://panel.test/api/session", {}, {});
    expect(await response.json()).toEqual({
      accountId: null, login: null, configured: false, githubLogin: null, pocketIdLinked: false, muaLinked: false,
      githubConfigured: false, pocketIdConfigured: false,
      player: null, playerBindConfigured: false, muaNickname: null,
      permissions: { canView: false, canEdit: false, canApprove: false, canManagePermissions: false },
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
    const anonymous = await app.request("https://panel.test/api/auth/login/mua", {}, oauth);
    const location = new URL(anonymous.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://skin.mualliance.ltd/api/union/oauth2/authorize");
    expect(location.searchParams.get("redirect_uri")).toBe("https://panel.test/api/auth/callback/mua");
    expect(location.searchParams.has("scope")).toBe(false);
    expect(location.searchParams.has("code_challenge")).toBe(false);
    const callback = await app.request("https://panel.test/api/auth/callback/mua?code=test&state=wrong", {
      headers: { Cookie: anonymous.headers.get("set-cookie")!.split(";")[0]! },
    }, oauth);
    expect(callback.headers.get("location")).toBe("/?auth=expired");

    const unauthenticatedBind = await app.request("https://panel.test/api/auth/link/pocketid", {
      method: "POST", headers: { Origin: "https://panel.test" },
    }, oauth);
    expect(unauthenticatedBind.status).toBe(401);

    const pocketLogin = await app.request("https://panel.test/api/auth/login/pocketid", {}, oauth);
    const pocketLocation = new URL(pocketLogin.headers.get("location")!);
    expect(pocketLocation.origin + pocketLocation.pathname).toBe("https://id.talexck.com/authorize");
    expect(pocketLocation.searchParams.get("scope")).toBe("openid");
    expect(pocketLocation.searchParams.get("nonce")).toBeTruthy();
    expect(pocketLocation.searchParams.get("code_challenge_method")).toBe("S256");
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
    const response = await app.request("https://panel.test/api/auth/link/mua", {
      method: "POST", headers: { Origin: "https://panel.test" },
      body: new URLSearchParams({ accountId: crypto.randomUUID() }),
    }, oauth);
    expect(response.status).toBe(401);
  });

  it("removes the old OAuth provider and rejects anonymous or cross-origin unlink", async () => {
    const origin = "https://panel.test";
    const mutation = { method: "POST", headers: { Origin: origin } };
    expect((await app.request(origin + "/api/auth/login/qq", {}, oauth)).status).toBe(404);
    expect((await app.request(origin + "/api/auth/link/qq", mutation, oauth)).status).toBe(404);
    expect((await app.request(origin + "/api/auth/callback/qq", {}, oauth)).status).toBe(404);
    expect((await app.request(origin + "/api/auth/unlink/player", mutation, oauth)).status).toBe(401);
    expect((await app.request(origin + "/api/auth/unlink/player", { ...mutation, headers: { Origin: "https://foreign.test" } }, oauth)).status).toBe(403);
  });

  it("enables /secret binding with a configured salt and no host agent", async () => {
    const api = "https://panel.test/api";
    const binding = (env: Record<string, string>) => app.request(`${api}/session`, {}, { ...oauth, ...env }).then((res) => res.json());
    expect(await binding({ SECRET_SALT: "short" })).toMatchObject({ playerBindConfigured: false });
    expect(await binding({ HOST_AGENT_URL: "https://unused.test", HOST_AGENT_TOKEN: "legacy" })).toMatchObject({ playerBindConfigured: false });
    expect(await binding({ SECRET_SALT: privateSalt })).toMatchObject({ playerBindConfigured: true });
    const mutation = { method: "POST", headers: { Origin: "https://panel.test" } };
    expect((await app.request(`${api}/auth/link/player`, mutation, oauth)).status).toBe(401);
    expect((await app.request(`${api}/bridge/player-links`, {}, oauth)).status).toBe(401);
  });

  it("accepts the SHTCSecret vector for its exact player name only", () => {
    const secret = "9d408f31da5dae325c8b5bcf91112e70";
    expect(verifyPlayerSecret(privateSalt, "BindingFixture", secret)).toBe(true);
    expect(verifyPlayerSecret(privateSalt, "bindingfixture", secret)).toBe(false);
    expect(verifyPlayerSecret(privateSalt, "OtherPlayer", secret)).toBe(false);
    expect(verifyPlayerSecret(privateSalt, "BindingFixture", secret + "0")).toBe(false);
  });

  it("uses only the MUA account subject and sanitized nickname from authenticated userinfo", async () => {
    const callback = "https://panel.test/api/auth/callback/mua";
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ access_token: "fixture-token", token_type: "Bearer" }))
      .mockResolvedValueOnce(Response.json({ sub: "MUA:42", nickname: " \u202e玩\u0000家😀 ", email: "unused@example.test" }));
    try {
      expect(await exchangeCode(oauth, "mua", "code", undefined, callback))
        .toEqual({ provider: "mua", subject: "MUA:42", nickname: "玩家😀" });
      const [tokenUrl, token] = fetch.mock.calls[0]!;
      expect(String(tokenUrl)).toBe("https://skin.mualliance.ltd/api/union/oauth2/token");
      expect(token?.method).toBe("POST");
      expect(Object.fromEntries(token?.body as URLSearchParams)).toEqual({
        grant_type: "authorization_code", client_id: oauth.MUA_CLIENT_ID, client_secret: oauth.MUA_CLIENT_SECRET,
        code: "code", redirect_uri: callback,
      });
      const [userUrl, profile] = fetch.mock.calls[1]!;
      expect(String(userUrl)).toBe("https://skin.mualliance.ltd/api/union/oauth2/user");
      expect(new Headers(profile?.headers).get("Authorization")).toBe("Bearer fixture-token");
      fetch.mockResolvedValueOnce(Response.json({ access_token: "fixture-token" })).mockResolvedValueOnce(Response.json({
        sub: "same-email@example.test", nickname: "玩家",
      }));
      await expect(exchangeCode(oauth, "mua", "code", undefined, callback)).rejects.toThrow();
    } finally { fetch.mockRestore(); }
  });

  it("uses a GitHub token only for identity exchange", async () => {
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ access_token: "ephemeral-token" }))
      .mockResolvedValueOnce(Response.json({ id: 42, login: "fixture-user" }));
    try {
      expect(await exchangeCode(oauth, "github", "code", "verifier", "https://panel.test/api/auth/callback/github"))
        .toEqual({ provider: "github", subject: "42", login: "fixture-user" });
      expect(Object.fromEntries(fetch.mock.calls[0]![1]?.body as URLSearchParams)).toMatchObject({
        code_verifier: "verifier",
      });
      expect(new Headers(fetch.mock.calls[1]![1]?.headers).get("Authorization")).toBe("Bearer ephemeral-token");
    } finally { fetch.mockRestore(); }
  });
});

describe("runtime boundary", () => {
  it("keeps status available and refuses mutations without the host agent", async () => {
    const status = await runtime.request("https://panel.test/prod/status", {}, {});
    expect(await status.json()).toEqual({ connected: false, release_ready: false, target_revision: null, target_version: null, applied_version: null });
    const body = JSON.stringify({ expected_revision: "11111111-1111-4111-8111-111111111111" });
    expect((await runtime.request("https://panel.test/prod/update", { method: "POST", body }, {})).status).toBe(503);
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
