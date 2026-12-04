import { useEffect, useEffectEvent, useState } from "react";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, body === undefined ? { signal } : {
    signal, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: string } | null;
    throw new ApiError(response.status, result?.error || "请求失败（" + response.status + "）");
  }
  return await response.json() as T;
}

export function commonError(error: unknown) {
  return error instanceof Error ? error.message : "请求失败";
}

export function useApi<T>(path: string | undefined, refreshMs?: number) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>({ path: "" });
  const [generation, setGeneration] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useEffectEvent(async (url: string, signal: AbortSignal, minSpinMs: number) => {
    const started = Date.now();
    setRefreshing(true);
    try {
      const data = await api<T>(url, undefined, signal);
      if (!signal.aborted) setState({ path: url, data });
    } catch (error) {
      if (!signal.aborted) setState((prev) => ({ path: url, data: prev.path === url ? prev.data : undefined, error: commonError(error) }));
    } finally {
      if (!signal.aborted) {
        const remaining = minSpinMs - (Date.now() - started);
        if (remaining > 0) {
          window.setTimeout(() => {
            if (!signal.aborted) setRefreshing(false);
          }, remaining);
        } else {
          setRefreshing(false);
        }
      }
    }
  });
  useEffect(() => {
    if (!path) {
      setRefreshing(false);
      return;
    }
    const controller = new AbortController();
    void refresh(path, controller.signal, generation > 0 ? 450 : 0);
    const timer = refreshMs ? window.setInterval(() => void refresh(path, controller.signal, 0), refreshMs) : undefined;
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [path, refreshMs, generation]);
  return {
    data: state.path === path ? state.data : undefined,
    error: state.path === path ? state.error : undefined,
    loading: Boolean(path && state.path !== path),
    refreshing,
    reload: () => setGeneration((value) => value + 1),
  };
}
