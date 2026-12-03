import { beforeEach, describe, expect, it, vi } from "vitest";

const database = vi.hoisted(() => ({ status: [] as unknown[], logs: [] as unknown[] }));
vi.mock("pg", () => ({
  Client: class {
    async connect() {}
    async end() {}
    async query(text: string) { return { rows: text.includes("status_snapshots") ? database.status : database.logs }; }
  },
}));

import { runtime } from "../worker/runtime.ts";
import { queryArchivedLogs, queryArchivedStatus } from "../worker/telemetry.ts";

const captured_at = new Date("2026-12-01T01:02:03.000Z");
const client = (rows: unknown[]) => ({ query: vi.fn(async () => ({ rows })) });

beforeEach(() => { database.status = []; database.logs = []; });

describe("telemetry archive", () => {
  it("uses bound parameters and validates archived status rows", async () => {
    const db = client([{ captured_at, revision: "a".repeat(40), player_count: 3, servers: [{ server_id: "Lobby", state: "running" }] }]);
    await expect(queryArchivedStatus(db, "prod")).resolves.toEqual({
      captured_at: captured_at.toISOString(), revision: "a".repeat(40), player_count: 3,
      servers: [{ server_id: "Lobby", state: "running" }], stale: true,
    });
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("environment = $1"), ["prod"]);
    await expect(queryArchivedStatus(client([{ captured_at, revision: null, player_count: 0, servers: [{ server_id: "bad/id", state: "up" }] }]), "prod")).resolves.toBeUndefined();
  });

  it("bounds archived logs and rejects invalid identifiers", async () => {
    const db = client([{ captured_at, lines: ["one", "two", "three"] }]);
    await expect(queryArchivedLogs(db, "prod", "Lobby", 2)).resolves.toEqual({ lines: ["two", "three"], archived: true, captured_at: captured_at.toISOString() });
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("server_id = $2"), ["prod", "Lobby"]);
    await expect(queryArchivedLogs(db, "prod", "../Lobby", 2)).rejects.toThrow();
  });

  it("falls back only as an explicitly stale archive when host-agent is offline", async () => {
    const revision = "11111111-1111-4111-8111-111111111111";
    database.status = [{ captured_at, revision, player_count: 0, servers: [] }];
    database.logs = [{ captured_at, lines: ["archived line"] }];
    const env = { TELEMETRY_DATABASE_URL: "postgres://reader.invalid/archive" };
    const status = await runtime.request("https://panel.test/prod/status", {}, env);
    expect(await status.json()).toMatchObject({ connected: false, archive: { captured_at: captured_at.toISOString(), revision, player_count: 0, servers: [], stale: true } });
    const logs = await runtime.request("https://panel.test/prod/servers/Lobby/logs?lines=10", {}, env);
    expect(await logs.json()).toEqual({ lines: ["archived line"], archived: true, captured_at: captured_at.toISOString() });
  });
});
