import { beforeEach, describe, expect, it, vi } from "vitest";
import { EncryptJWT } from "jose";
import app from "../worker/index.ts";
import type * as IdentityModule from "../worker/identity.ts";

const mocks = vi.hoisted(() => ({
  access: vi.fn(), snapshot: vi.fn(), submit: vi.fn(), approve: vi.fn(),
}));
vi.mock("../worker/identity.ts", async (original) => ({
  ...await original<typeof IdentityModule>(), accessForAccount: mocks.access,
}));
vi.mock("../worker/release-workspace.ts", () => ({
  workspaceSnapshot: mocks.snapshot,
  submitWorkspaceChange: mocks.submit,
  approveWorkspaceChange: mocks.approve,
  workspaceChange: vi.fn(), workspaceChanges: vi.fn(), closeWorkspaceChange: vi.fn(), rollbackWorkspaceChange: vi.fn(),
}));

const origin = "https://workspace.test";
const env = { PUBLIC_ORIGIN: origin, SESSION_SECRET: "workspace-test-secret-not-for-deployments" };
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

describe("database workspace permissions", () => {
  const draft = { revision: id, title: "New configuration", changes: { "servers/Lobby.json": "{}" } };

  it("lets an MUA viewer read but never submit, upload, approve or dispatch a production update", async () => {
    access(true);
    mocks.snapshot.mockResolvedValue({ revision: id, files: {}, readOnly: [] });
    expect((await request("/api/snapshot")).status).toBe(200);
    for (const [path, body] of [
      ["/api/changes", draft],
      [`/api/changes/${id}/approve`, {}],
      [`/api/changes/${id}/rollback`, { revision: id }],
      ["/api/assets/uploads/presign", {}],
      ["/api/runtime/prod/update", { expected_revision: id }],
    ] as const) expect((await request(path, body)).status, path).toBe(403);
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(mocks.approve).not.toHaveBeenCalled();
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
    expect((await request(`/api/changes/${id}/approve`, {})).status).toBe(200);
    expect(mocks.approve).toHaveBeenCalledWith(env, id, actor);

    access(false);
    expect((await request("/api/snapshot")).status).toBe(403);
  });
});
