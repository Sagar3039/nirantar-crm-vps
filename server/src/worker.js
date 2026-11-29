/** Outbox worker process (a second container from the same image: `node src/worker.js`). */
import pg from "pg";
import { createWorker } from "./events/worker.js";
import { defaultHandlers, housekeeping } from "./events/handlers.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Missing DATABASE_URL");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url, max: 5 });
const worker = createWorker({ pool, handlers: defaultHandlers(), log: (m) => console.warn(`[worker] ${m}`) });
await worker.start({
  connect: async () => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    return c;
  },
});

const HOUR = 60 * 60 * 1000;
const tidy = () => housekeeping(pool).then((r) => console.log("[worker] housekeeping", r)).catch((e) => console.warn("[worker] housekeeping failed", e.message));
const tidyTimer = setInterval(tidy, HOUR);
tidy();

const shutdown = async () => {
  clearInterval(tidyTimer);
  await worker.stop();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
