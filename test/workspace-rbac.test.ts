import { beforeEach, describe, expect, it, vi } from "vitest";
import { EncryptJWT } from "jose";
import app from "../worker/index.ts";
import type * as IdentityModule from "../worker/identity.ts";

const mocks = vi.hoisted(() => ({
  access: vi.fn(), snapshot: vi.fn(), file: vi.fn(), submit: vi.fn(), approve: vi.fn(),
  exchange: vi.fn(), account: vi.fn(),
}));
vi.mock("../worker/identity.ts", async (original) => ({
  ...await original<typeof IdentityModule>(), accessForAccount: mocks.access,
  exchangeCode: mocks.exchange, accountForIdentity: mocks.account,
}));
vi.mock("../worker/release-workspace.ts", () => ({
  workspaceSnapshot: mocks.snapshot,
  workspaceFile: mocks.file,
  workspaceChangeFile: vi.fn(),
  submitWorkspaceChange: mocks.submit,
  approveWorkspaceChange: mocks.approve,
  workspaceChange: vi.fn(), workspaceChanges: vi.fn(), closeWorkspaceChange: vi.fn(), rollbackWorkspaceChange: vi.fn(),
}));

const origin = "https://workspace.test";
const env = {
  PUBLIC_ORIGIN: origin, SESSION_SECRET: "workspace-test-secret-not-for-deployments",
  IDENTITY_DATABASE_URL: "postgres://identity.invalid/test", MUA_CLIENT_ID: "mua-test", MUA_CLIENT_SECRET: "mua-test",
};
const id = "b90bca50-4d51-4718-b618-4e654d92a4a0";
const actor = "mua:fixture";
let cookie = "";

async function request(path: string, body?: unknown, requestOrigin = origin) {
  return app.request(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Cookie: cookie, Origin: requestOrigin, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env);
}

function access(canView: boolean, canEdit = false, canApprove = false) {
  mocks.access.mockResolvedValue({ muaSubject: actor, canView, canEdit, canApprove, canManagePermissions: false });
}

beforeEach(async () => {
  vi.resetAllMocks();
  const key = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.SESSION_SECRET)));
  const token = await new EncryptJWT({ accountId: id, login: "MUA fixture" })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" }).setAudience("shtc_session").setExpirationTime("5 minutes").encrypt(key);
  cookie = "shtc_session=" + token;
});

describe("rolling login sessions", () => {
  it("issues a seven-day login cookie without extending the ten-minute OAuth flow", async () => {
    mocks.exchange.mockResolvedValue({ provider: "mua", subject: actor, nickname: "MUA fixture" });
    mocks.account.mockResolvedValue(id);
    const login = await request("/api/auth/login/mua");
    const flow = login.headers.getSetCookie()[0]!;
    expect(flow).toMatch(/^shtc_oauth=.*;\s*Max-Age=600(?:;|$)/);
    cookie = flow.split(";")[0]!;
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    const callback = await request(`/api/auth/callback/mua?code=fixture&state=${state}`);
    expect(callback.headers.get("location")).toBe("/");
    expect(callback.headers.getSetCookie().find((value) => value.startsWith("shtc_session="))).toMatch(/;\s*Max-Age=604800(?:;|$)/);
  });

  it("renews active sessions for seven days and cannot renew an expired session", async () => {
    access(true);
    mocks.snapshot.mockResolvedValue({ revision: id, version: "1.0.0", files: {}, attachments: {} });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const day = 24 * 60 * 60 * 1000;
      const start = Date.now();
      const initial = await request("/api/snapshot");
      expect(initial.status).toBe(200);
      const first = initial.headers.getSetCookie()[0]!;
      expect(first).toMatch(/^shtc_session=.*;\s*Max-Age=604800(?:;|$)/);
      expect(first).toContain("Secure");
      expect(first).toContain("HttpOnly");
      cookie = first.split(";")[0]!;

      vi.setSystemTime(start + 6 * day);
      const active = await request("/api/snapshot");
      expect(active.status).toBe(200);
      cookie = active.headers.getSetCookie()[0]!.split(";")[0]!;

      vi.setSystemTime(start + 12 * day);
      expect((await request("/api/snapshot")).status).toBe(200);
      vi.setSystemTime(start + 13 * day);
      const expired = await request("/api/snapshot");
      expect(expired.status).toBe(401);
      expect(expired.headers.getSetCookie()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("database workspace permissions", () => {
  const draft = { revision: id, title: "New configuration", changes: { "servers/Lobby.json": "{}" } };

  it("lets an MUA viewer read but never submit, upload or approve changes", async () => {
    access(true);
    mocks.snapshot.mockResolvedValue({ revision: id, version: "1.0.0", files: {}, attachments: {} });
    expect((await request("/api/snapshot")).status).toBe(200);
    mocks.file.mockResolvedValue({ text: "name: Lobby" });
    const path = `/api/snapshot/file?revision=${id}&path=files%2FLobby%2Fconfig.yml`;
    expect(await (await request(path)).json()).toEqual({ text: "name: Lobby" });
    access(false);
    expect((await request(path)).status).toBe(403);
    expect(mocks.file).toHaveBeenCalledTimes(1);
    access(true);
    for (const [path, body] of [
      ["/api/changes", draft],
      [`/api/changes/${id}/approve`, {}],
      [`/api/changes/${id}/rollback`, { revision: id }],
      ["/api/assets/uploads/presign", {}],
    ] as const) expect((await request(path, body)).status, path).toBe(403);
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(mocks.approve).not.toHaveBeenCalled();
  });

  it("does not let even an approver apply a release from the website", async () => {
    access(true, false, true);
    expect((await request("/api/runtime/prod/update", { expected_revision: id })).status).toBe(404);
  });

  it("returns a compatibility error instead of 502 for the pasted Sodium URL on Paper", async () => {
    access(true, true);
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      expect(String(input)).toBe("https://api.modrinth.com/v2/project/sodium");
      return Response.json({ id: "AANobbMI", title: "Sodium", server_side: "unsupported", loaders: ["fabric", "neoforge", "quilt"] });
    });
    try {
      const response = await request("/api/resolver/resolve", {
        url: "https://modrinth.com/mod/sodium", loader: "paper", gameVersion: "1.21.4", mode: "locked",
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: "Sodium 不支持服务端，不能安装到 Paper（Minecraft 1.21.4）" });
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
      upstream.mockRestore();
    }
  });

  it("uses the MUA actor, separates submit and approve, and honors revocation on the same cookie", async () => {
    access(true, true);
    mocks.submit.mockResolvedValue({ id });
    expect((await request("/api/changes", draft, "https://other.test")).status).toBe(403);
    expect(mocks.submit).not.toHaveBeenCalled();
    const accepted = await request("/api/changes", draft);
    expect(accepted.status).toBe(201);
    expect(await accepted.json()).toEqual({ id });
    expect(mocks.submit).toHaveBeenCalledWith(env, draft, actor);
    expect((await request(`/api/changes/${id}/approve`, {})).status).toBe(403);

    access(true, false, true);
    expect((await request("/api/changes", draft)).status).toBe(403);
    mocks.approve.mockResolvedValue({ ok: true, version: "1.0.1" });
    expect(await (await request(`/api/changes/${id}/approve`, {})).json()).toEqual({ ok: true, version: "1.0.1" });
    expect(mocks.approve).toHaveBeenCalledWith(env, id, actor, "patch");
    expect((await request(`/api/changes/${id}/approve`, { bump: "1.2.3" })).status).toBe(400);
    expect(mocks.approve).toHaveBeenCalledTimes(1);

    access(false);
    expect((await request("/api/snapshot")).status).toBe(403);
  });
});
