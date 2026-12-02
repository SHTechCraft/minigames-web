import { HTTPException } from "hono/http-exception";

export function serviceUrl(base: string, path: string) {
  const url = URL.parse(base);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new HTTPException(503, { message: "上游服务地址必须使用 HTTPS" });
  }
  return new URL(url.href.replace(/\/$/, "") + path);
}

export async function forward(url: URL, init: RequestInit, disconnected: string, timeout: number) {
  let result: Response;
  try {
    result = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeout) });
  } catch {
    throw new HTTPException(503, { message: disconnected });
  }
  if (!result.ok) {
    const data = await result.json().catch(() => null) as { error?: unknown; message?: unknown } | null;
    const message = data?.error ?? data?.message;
    if (result.status === 400 || result.status === 404 || result.status === 409 || result.status === 422) {
      throw new HTTPException(result.status, { message: typeof message === "string" ? message.slice(0, 500) : disconnected });
    }
    throw new HTTPException(503, { message: disconnected });
  }
  if (result.status === 204) return { ok: true };
  const value: unknown = await result.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HTTPException(503, { message: disconnected });
  }
  return value as Record<string, unknown>;
}
