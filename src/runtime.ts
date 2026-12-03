export type Runtime = {
  connected: boolean;
  servers?: { server_id: string; state: string }[];
  players?: { server_id: string | null; username: string | null }[];
};

const stateRank: Record<string, number> = { ready: 4, starting: 3, stopping: 2, failed: 1, exited: 0 };
export const stateLabels: Record<string, string> = { ready: "运行中", starting: "启动中", stopping: "停止中", failed: "异常", exited: "已停止" };

export function runtimeState(status: Runtime | undefined, id: string) {
  if (!status?.connected) return undefined;
  const states = (status.servers ?? []).filter((item) => item.server_id === id).map((item) => item.state);
  const state = states.sort((a, b) => (stateRank[b] ?? -1) - (stateRank[a] ?? -1))[0];
  const online = (status.players ?? []).filter((item) => item.server_id === id).length;
  return { state, online };
}
