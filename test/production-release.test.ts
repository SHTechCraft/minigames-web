import { expect, it, vi } from "vitest";
import { runtime } from "../worker/runtime.ts";

const applied = "22222222-2222-4222-8222-222222222222";
const target = "11111111-1111-4111-8111-111111111111";
vi.mock("pg", () => ({ Client: class {
  async connect() {}
  async query(sql: string, args: string[]) {
    if (!sql.includes("workspace_versions")) {
      return { rows: [{ captured_at: new Date(), revision: applied, player_count: 2,
        servers: [{ server_id: "Bingo", state: "ready" }], update_status: { phase: "complete" } }] };
    }
    return { rows: [{ target_revision: target, target_version: "2.2.4", applied_version: args[0] === applied ? "2.2.3" : null }] };
  }
  async end() {}
} }));

it("distinguishes the approved release from the last reported running version", async () => {
  const response = await runtime.request("https://panel.test/prod/status", {}, {
    MINIGAMES_RELEASE_VIEW_DB_URL: "postgresql://readonly:fixture@localhost/release?sslmode=disable",
    TELEMETRY_DATABASE_URL: "postgresql://telemetry:fixture@localhost/telemetry",
  });
  expect(await response.json()).toMatchObject({
    target_revision: target, target_version: "2.2.4", applied_revision: applied, applied_version: "2.2.3",
    telemetry: { player_count: 2, stale: false, update: { phase: "complete" } },
  });
});
