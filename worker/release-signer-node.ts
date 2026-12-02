import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { signPendingDownloads } from "./release-signer.ts";
import { releaseConnection } from "./release-db.ts";

async function main() {
  const connectionString = releaseConnection(process.env.MINIGAMES_RELEASE_SIGNER_DB_URL, process.env.MINIGAMES_RELEASE_SIGNER_DB_URL_FILE);
  const db = new Client({ connectionString, connectionTimeoutMillis: 5000, query_timeout: 10000, statement_timeout: 10000 });
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopping = true; });
  db.on("error", () => { stopping = true; process.exitCode = 1; });
  await db.connect();
  try {
    while (!stopping) {
      if (!(await signPendingDownloads(db, process.env))) await delay(1000);
    }
  } finally {
    await db.end();
  }
}

main().catch(() => {
  console.error("Release signer failed; check its database credentials, role grants and CAS configuration.");
  process.exitCode = 1;
});
