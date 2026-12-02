import { getRequestListener } from "@hono/node-server";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { apiBindings } from "./worker/node-env.ts";
import app from "./worker/index.ts";

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), {
    name: "minigames-api",
    configureServer(server) {
      const env = apiBindings(loadEnv(mode, process.cwd(), ""));
      const listener = getRequestListener((request) => app.fetch(request, env), { overrideGlobalObjects: false });
      server.middlewares.use((request, response, next) => {
        if (/^\/api(?:\/|[?]|$)/.test(request.url ?? "")) void listener(request, response);
        else next();
      });
    },
  }],
}));
