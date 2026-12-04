import { describe, expect, it } from "vitest";
import { runtimeState, type Runtime } from "../src/runtime.ts";

const status = (stale: boolean): Runtime => ({
  telemetry: {
    captured_at: "2026-12-04T01:02:03.000Z",
    revision: null,
    player_count: 7,
    servers: [
      { server_id: "Lobby", state: "starting" },
      { server_id: "Lobby", state: "ready" },
      { server_id: "Bingo", state: "exited" },
    ],
    update: null,
    stale,
  },
});

describe("runtimeState", () => {
  it("uses reported server state without inventing a per-server player count", () => {
    expect(runtimeState(status(false), "Lobby")).toEqual({ state: "ready", stale: false });
  });

  it("preserves stale state and returns no state before the first report", () => {
    expect(runtimeState(status(true), "Bingo")).toEqual({ state: "exited", stale: true });
    expect(runtimeState({}, "Lobby")).toBeUndefined();
  });
});
