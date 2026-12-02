import type { Bindings } from "./session.ts";

export function apiBindings(env: NodeJS.ProcessEnv): Bindings {
  let origin: string | undefined;
  if (env.PUBLIC_ORIGIN) {
    const url = new URL(env.PUBLIC_ORIGIN);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('PUBLIC_ORIGIN 必须是完整的 HTTP(S) 源地址，不含路径或凭据');
    }
    origin = url.origin;
  }
  return { ...env, PUBLIC_ORIGIN: origin, TARGET_REPOSITORY: env.TARGET_REPOSITORY || 'TalexCK/shtechcraft-server' };
}
