import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReleaseDb from "../worker/release-db.ts";

const mocks = vi.hoisted(() => ({
  row: undefined as Record<string, unknown> | undefined,
  query: vi.fn(),
  sign: vi.fn(),
}));

vi.mock("../worker/release-db.ts", async (original) => ({
  ...await original<typeof ReleaseDb>(),
  releaseClient: () => ({
    connect: vi.fn(),
    query: mocks.query,
    end: vi.fn().mockResolvedValue(undefined),
  }),
}));
vi.mock("../worker/oss-upload.ts", () => ({
  presignReleaseObject: mocks.sign,
}));

import { schedulerRelease } from "../worker/scheduler-release.ts";
import app from "../worker/index.ts";

const revision = "11111111-1111-4111-8111-111111111111";
const objectKey = `cas/sha256/aa/${"a".repeat(64)}.jar`;
const env = {
  SCHEDULER_API_KEY: "k".repeat(32),
  SCHEDULER_POSTGRES_URL: "postgresql://scheduler:secret@[::1]:5433/postgres?sslmode=disable",
  MINIGAMES_RELEASE_VIEW_DB_URL: "postgresql://viewer:fixture@localhost/minigames?sslmode=disable",
  SECRET_SALT: "existing-salt",
};
const request = (path = "/", init: RequestInit = {}) => schedulerRelease.request(`https://panel.test${path}`, {
  ...init,
  headers: { Authorization: `Bearer ${env.SCHEDULER_API_KEY}`, ...init.headers },
}, env);

beforeEach(() => {
  mocks.row = {
    id: revision,
    version: "2.3.4",
    configs: { "servers/Lobby.json": { name: "Lobby" } },
    objects: { "plugins/example.jar": { sha256: "a".repeat(64), size: 42, object_key: objectKey } },
  };
  mocks.query.mockReset().mockImplementation(async () => ({ rows: mocks.row ? [mocks.row] : [] }));
  mocks.sign.mockReset().mockResolvedValue({ url: "https://objects.test/signed", expiresAt: new Date() });
});

describe("scheduler release machine API", () => {
  it("denies missing, malformed, short-configured, and incorrect bearer tokens before database access", async () => {
    for (const [authorization, configured] of [[undefined, env.SCHEDULER_API_KEY], ["Basic nope", env.SCHEDULER_API_KEY], ["Bearer nope", env.SCHEDULER_API_KEY], [`Bearer ${"k".repeat(31)}`, "k".repeat(31)]] as const) {
      const response = await schedulerRelease.request("https://panel.test/", { headers: authorization ? { Authorization: authorization } : {} }, { ...env, SCHEDULER_API_KEY: configured });
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    const mounted = await app.request("https://panel.test/api/scheduler/v1", {}, env);
    expect(mounted.status).toBe(401);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("returns only the selected approved release and structurally validated scheduler credentials", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ...mocks.row,
      postgres: { host: "::1", port: 5433, username: "scheduler", password: "secret" },
      secret_salt: "existing-salt",
    });
    expect(mocks.query).toHaveBeenCalledWith("SELECT * FROM release.workspace_current()");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("delivers the same immutable CAS reference without Web-only origin fields", async () => {
    const source = { type: "file", path: "depend/project.jar" };
    const origin = { type: "modrinth", project: "example", version: "v1", filename: "example.jar" };
    mocks.row.configs = { ...mocks.row.configs, "mods.json": { schema_version: 1, artifacts: {
      "example/26.2": { files: [{ target: "example.jar", source, origin }] },
    } } };
    const response = await request();
    expect(response.status).toBe(200);
    expect((await response.json()).configs["mods.json"].artifacts["example/26.2"].files).toEqual([{ target: "example.jar", source }]);
  });
  it("rejects missing, remote, and non-tunnel scheduler database settings before SQL", async () => {
    for (const value of [
      undefined,
      "postgresql://scheduler:secret@database.internal/postgres?sslmode=verify-full",
      "postgresql://scheduler:secret@localhost/minigames?sslmode=disable",
      "postgresql://scheduler:secret@localhost/postgres?sslmode=disable&application_name=scheduler",
    ]) {
      const response = await schedulerRelease.request("https://panel.test/", {
        headers: { Authorization: `Bearer ${env.SCHEDULER_API_KEY}` },
      }, { ...env, SCHEDULER_POSTGRES_URL: value });
      expect(response.status).toBe(503);
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("delivers the managed SSH private key only to the authenticated machine", async () => {
    const privateKey = "-----BEGIN OPENSSH PRIVATE KEY-----\nZm9yd2FyZGluZy1rZXk=\n-----END OPENSSH PRIVATE KEY-----\n";
    const hostKey = "ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==";
    const tunnelEnv = {
      ...env, SCHEDULER_POSTGRES_URL: "postgresql://scheduler:secret@127.0.0.1:15432/postgres?sslmode=disable",
      SCHEDULER_POSTGRES_SSH_URL: "ssh://minigames-tunnel@database.example:2222",
      SCHEDULER_POSTGRES_SSH_HOST_KEY: hostKey,
      SCHEDULER_POSTGRES_SSH_PRIVATE_KEY: Buffer.from(privateKey).toString("base64"),
    };
    const url = "https://panel.test/api/scheduler/v1";
    const denied = await app.request(url, {}, tunnelEnv);
    expect(denied.status).toBe(401);
    expect(await denied.text()).not.toContain("PRIVATE KEY");
    expect(mocks.query).not.toHaveBeenCalled();

    const auth = { headers: { Authorization: `Bearer ${env.SCHEDULER_API_KEY}` } };
    const accepted = await app.request(url, auth, tunnelEnv);
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("cache-control")).toBe("no-store");
    expect((await accepted.json()).postgres.ssh).toEqual({
      host: "database.example", port: 2222, username: "minigames-tunnel", remote_port: 10864,
      host_key: hostKey, private_key: privateKey,
    });

    mocks.query.mockClear();
    for (const invalid of [
      { SCHEDULER_POSTGRES_SSH_HOST_KEY: undefined },
      { SCHEDULER_POSTGRES_SSH_URL: "ssh://minigames-tunnel@database.example:2222?proxy=other" },
      { SCHEDULER_POSTGRES_SSH_PRIVATE_KEY: "invalid" },
      { SCHEDULER_POSTGRES_URL: env.SCHEDULER_POSTGRES_URL },
    ]) {
      const response = await app.request(url, auth, { ...tunnelEnv, ...invalid });
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("PRIVATE KEY");
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects stale releases and unknown paths without signing", async () => {
    for (const body of [
      { revision: "22222222-2222-4222-8222-222222222222", paths: ["plugins/example.jar"] },
      { revision, paths: ["plugins/missing.jar"] },
    ]) {
      const response = await request("/downloads", { method: "POST", body: JSON.stringify(body) });
      expect(response.status).toBe(body.revision === revision ? 404 : 409);
    }
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it("signs only the approved object's stored CAS key", async () => {
    const response = await request("/downloads", { method: "POST", body: JSON.stringify({ revision, paths: ["plugins/example.jar"] }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ urls: { "plugins/example.jar": "https://objects.test/signed" } });
    expect(mocks.sign).toHaveBeenCalledExactlyOnceWith(env, objectKey);
  });
});
