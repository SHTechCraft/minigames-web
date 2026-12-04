export type Runtime = {
  telemetry?: {
    captured_at: string;
    revision: string | null;
    player_count: number;
    servers: { server_id: string; state: string }[];
    update: { phase: string; completed?: number; total?: number } | null;
    stale: boolean;
  };
};

const stateRank: Record<string, number> = { ready: 4, starting: 3, stopping: 2, failed: 1, exited: 0 };
export const stateLabels: Record<string, string> = { ready: "运行中", starting: "启动中", stopping: "停止中", failed: "异常", exited: "已停止" };

export function runtimeState(status: Runtime | undefined, id: string) {
  const telemetry = status?.telemetry;
  if (!telemetry) return undefined;
  const states = telemetry.servers.filter((item) => item.server_id === id).map((item) => item.state);
  const state = states.sort((a, b) => (stateRank[b] ?? -1) - (stateRank[a] ?? -1))[0];
  return { state, stale: telemetry.stale };
}
