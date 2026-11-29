/**
 * Worker process (a second container from the same image: `node src/worker.js`): the outbox worker (events ->
 * handlers) and the job runner (imports, bulk actions, Recycle Bin and tag jobs, src/jobs/runner.js).
 */
import pg from "pg";
import { createWorker } from "./events/worker.js";
import { defaultHandlers, housekeeping } from "./events/handlers.js";
import { createJobRunner } from "./jobs/runner.js";
import { workflowHandlers } from "./workflows/handler.js";
import { createWorkflowScheduler } from "./workflows/scheduler.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Missing DATABASE_URL");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url, max: 5 });
const connect = async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return c;
};
const worker = createWorker({ pool, handlers: [...defaultHandlers(), ...workflowHandlers({ log: (m) => console.warn(`[workflows] ${m}`) })], log: (m) => console.warn(`[worker] ${m}`) });
await worker.start({ connect });
const jobs = createJobRunner({ pool, log: (m) => console.warn(`[jobs] ${m}`) });
await jobs.start({ connect });
const workflows = createWorkflowScheduler({ pool, log: (m) => console.warn(`[workflows] ${m}`) });
await workflows.start({ connect });

const HOUR = 60 * 60 * 1000;
const tidy = () => housekeeping(pool).then((r) => console.log("[worker] housekeeping", r)).catch((e) => console.warn("[worker] housekeeping failed", e.message));
const tidyTimer = setInterval(tidy, HOUR);
tidy();

const shutdown = async () => {
  clearInterval(tidyTimer);
  await workflows.stop();
  await jobs.stop();
  await worker.stop();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
