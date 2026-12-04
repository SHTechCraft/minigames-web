import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  status: [] as unknown[], logs: [] as unknown[], write: vi.fn(),
}));
vi.mock("pg", () => ({
  Client: class {
    async connect() {}
    async end() {}
    async query(sql: string, values: unknown[]) {
      if (sql.includes("write_prod_sample")) db.write(...values);
      return { rows: sql.includes("status_snapshots") ? db.status : db.logs };
    }
  },
}));

import app from "../worker/index.ts";
import { runtime } from "../worker/runtime.ts";

const key = "test-only-key-for-scheduler-telemetry";
const revision = "11111111-1111-4111-8111-111111111111";
const servers = [{ server_id: "Bingo", state: "ready" }];
const env = { SCHEDULER_API_KEY: key, TELEMETRY_DATABASE_URL: "postgresql://telemetry.invalid/state" };
const payload = { revision, player_count: 3, servers, logs: { Bingo: ["Ready", "<Steve> hi", "BINGO_STATS_DATABASE_PASSWORD=do-not-save", "joined from 10.0.0.7"] }, update: { phase: "waiting", completed: 0, total: 1 } };
const post = (body: unknown, token = key, bindings = env) => app.request("https://panel.test/api/scheduler/v1/telemetry", {
  method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
}, bindings);

beforeEach(() => { db.status = []; db.logs = []; db.write.mockClear(); });

describe("scheduler telemetry push", () => {
  it("requires the release machine key and never stores chat or credential lines", async () => {
    expect((await post(payload, "wrong")).status).toBe(401);
    expect(db.write).not.toHaveBeenCalled();
    expect((await post(payload)).status).toBe(204);
    expect(db.write).toHaveBeenCalledWith(revision, 3, JSON.stringify(servers), JSON.stringify(payload.update), JSON.stringify({ Bingo: ["Ready"] }));
  });

  it("refuses player identifiers, invalid server IDs and oversized tails without replacing the snapshot", async () => {
    for (const body of [
      { ...payload, players: [{ username: "Steve" }] },
      { ...payload, logs: { "../Bingo": [] } },
      { ...payload, logs: { Bingo: Array(101).fill("line") } },
      { ...payload, logs: { Bingo: ["a".repeat(2001)] } },
      { ...payload, logs: { Bingo: ["a\nb"] } },
    ]) expect((await post(body)).status).toBe(400);
    expect((await post({ ...payload, logs: { Bingo: ["x".repeat(4 * 1024 * 1024)] } })).status).toBe(413);
    expect((await post(payload, key, { ...env, TELEMETRY_DATABASE_URL: "" })).status).toBe(503);
    expect(db.write).not.toHaveBeenCalled();
  });

  it("reports freshness and keeps the last snapshot and log after the scheduler stops reporting", async () => {
    const status = () => runtime.request("https://panel.test/prod/status", {}, env).then((res) => res.json());
    const logs = () => runtime.request("https://panel.test/prod/servers/Bingo/logs?lines=1", {}, env);
    expect(await status()).not.toHaveProperty("telemetry");
    expect((await logs()).status).toBe(404);
    const fresh = new Date();
    db.status = [{ captured_at: fresh, revision, player_count: 3, servers, update_status: payload.update }];
    expect(await status()).toMatchObject({ applied_revision: revision, telemetry: { player_count: 3, update: payload.update, captured_at: fresh.toISOString(), stale: false } });
    const older = new Date(Date.now() - 91_000);
    db.status = [{ ...db.status[0] as object, captured_at: older }];
    db.logs = [{ captured_at: older, lines: ["first", "last"] }];
    expect(await status()).toMatchObject({ telemetry: { captured_at: older.toISOString(), stale: true, servers } });
    expect(await (await logs()).json()).toEqual({ lines: ["last"], captured_at: older.toISOString(), stale: true });
  });
});
