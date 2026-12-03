import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runtime } from "../worker/runtime.ts";

const db = vi.hoisted(() => ({ target: null as string | null, unavailable: false }));
vi.mock("pg", () => ({ Client: class {
  async connect() { if (db.unavailable) throw new Error("unavailable"); }
  async query(sql: string) {
    return { rows: [sql.includes("workspace_versions")
      ? { target_revision: db.target, target_version: "1.2.0", applied_version: "1.1.1" }
      : { revision: db.target }] };
  }
  async end() {}
} }));

const target = "11111111-1111-4111-8111-111111111111";
const old = "22222222-2222-4222-8222-222222222222";
const env = { MINIGAMES_RELEASE_VIEW_DB_URL: "postgresql://readonly:fixture@localhost/database?sslmode=disable", HOST_AGENT_URL: "https://host.test", HOST_AGENT_TOKEN: "agent-token" };
const url = "https://panel.test/prod/";
const update = (body: unknown) => runtime.request(url + "update", { method: "POST", body: JSON.stringify(body) }, env);
const host = (mode = "postgresql") => vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
  Response.json(String(input).endsWith("/status") ? { release_mode: mode, applied_revision: old } : { phase: "queued" }));

beforeEach(() => { db.target = target; db.unavailable = false; });
afterEach(() => vi.restoreAllMocks());

describe("production PostgreSQL release", () => {
  it("distinguishes the approved database target from the last complete revision", async () => {
    host();
    const res = await runtime.request(url + "status", {}, env);
    expect(await res.json()).toEqual({
      connected: true, release_ready: true, target_revision: target, applied_revision: old,
      target_version: "1.2.0", applied_version: "1.1.1", players: [], servers: [], update: null,
    });
  });

  it("forwards only the runtime fields the panel renders", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
      release_mode: "postgresql", applied_revision: old,
      servers: [{ server_id: "Lobby", state: "ready", pid: 42, work_dir: "/srv/prod/Lobby", log_file: "/srv/prod/Lobby.log" }],
      players: [{ uuid: "00000000-0000-4000-8000-000000000000", username: "Steve", ping_ms: 20, server_id: "Lobby" }],
      update: { phase: "complete", message: "done", completed: 1, total: 1, applied_git_sha: "a".repeat(40) },
    }));
    const body = await (await runtime.request(url + "status", {}, env)).json();
    expect(body.servers).toEqual([{ server_id: "Lobby", state: "ready" }]);
    expect(body.players).toEqual([{ server_id: "Lobby", username: "Steve" }]);
    expect(body.update).toEqual({ phase: "complete", message: "done", completed: 1, total: 1 });
    expect(JSON.stringify(body)).not.toContain("/srv/prod");
  });

  it("never dispatches force, an old target, or an update to a Git-only host", async () => {
    const fetch = host();
    expect((await update({ expected_revision: target, force: true })).status).toBe(400);
    expect((await update({})).status).toBe(400);
    expect((await update({ expected_revision: old })).status).toBe(409);
    db.target = null;
    expect((await update({ expected_revision: target })).status).toBe(409);
    db.target = target;
    db.unavailable = true;
    expect((await update({ expected_revision: target })).status).toBe(503);
    db.unavailable = false;
    fetch.mockResolvedValueOnce(Response.json({ release_mode: "git" }));
    expect((await update({ expected_revision: target })).status).toBe(503);
    expect(fetch.mock.calls.every(([input]) => String(input).endsWith("/status"))).toBe(true);
  });

  it("pins the confirmed revision when asking the production host to apply it", async () => {
    const fetch = host();
    const res = await update({ expected_revision: target });
    expect(await res.json()).toEqual({ phase: "queued" });
    const [url, options] = fetch.mock.calls.at(-1)!;
    expect(String(url)).toBe("https://host.test/v1/prod/update");
    expect(JSON.parse(String(options?.body))).toEqual({ expected_revision: target });
  });
});
