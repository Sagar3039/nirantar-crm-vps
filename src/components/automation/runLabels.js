/**
 * Plain-language labels for workflow runs (AutomationRun docs), their step log and the builder's dry-run test.
 * Pure (no React): RunsViews.jsx and the Test dialog use it, tests/workflow-builder.test.js checks it.
 *
 * `tone` is a StatusPill status key (ui.jsx colours: success green, waiting amber, running blue, failed red,
 * skipped / stopped grey) - a label can differ from its colour key ("Retrying" is amber like "Waiting").
 */

const cap = (s) => String(s || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

const STEP_STATUS = {
  success: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "failed" },
  waiting: { label: "Waiting", tone: "waiting" },
  running: { label: "Running", tone: "running" },
  skipped: { label: "Skipped", tone: "skipped" },
  stopped: { label: "Stopped", tone: "stopped" },
  retrying: { label: "Retrying", tone: "waiting" },
  info: { label: "Note", tone: "skipped" },
};

/** Step log entry -> { label, tone }. A failure that a manual retry fixed later (superseded) reads "Fixed by retry". */
export function stepStatus(step) {
  if (step?.status === "failed" && step.superseded) return { label: "Fixed by retry", tone: "skipped" };
  return STEP_STATUS[step?.status] || { label: cap(step?.status || "—"), tone: "skipped" };
}

/** Statuses offered in the Execution logs filter. */
export const STEP_STATUS_FILTERS = ["success", "failed", "retrying", "waiting", "skipped", "stopped", "info"];
export const stepStatusFilterLabel = (s) => STEP_STATUS[s]?.label || cap(s);

/**
 * Extra lines for one log entry: when a retry is due and how many attempts so far ("Next try Nov 17, 9:05 AM ·
 * attempt 2 of 5"), and a note when the failure was fixed by a later retry. `formatTime(iso)` formats a date.
 */
export function stepDetailLines(step, formatTime = (v) => v, maxAttempts = 5) {
  const out = [];
  if (!step) return out;
  if (step.status === "retrying") {
    const attempt = Number(step.attempts) || 1;
    out.push(`${step.retry_at ? `Next try ${formatTime(step.retry_at)}` : "Will be tried again"} · attempt ${attempt} of ${maxAttempts}`);
  } else if (Number(step.attempts) > 1) {
    out.push(`${step.attempts} attempts`);
  }
  if (step.status === "failed" && step.superseded) out.push("A later retry of this step succeeded, so it no longer counts as a failure.");
  return out;
}

/**
 * What a waiting run is waiting for, beyond "Waiting until <time>": queued starts, retries of a failed send,
 * appointment-relative waits. Returns short sentences (empty for other runs).
 */
export function runStateNotes(run, formatTime = (v) => v) {
  const out = [];
  if (!run || run.status !== "waiting") return out;
  if (run.queued) out.push("Queued - starts within a minute of its start time.");
  if (run.retry && run.retry.node_id) out.push(`Retrying a step after a temporary error (attempt ${Number(run.retry.attempts) || 1}).`);
  const a = run.wait_anchor;
  if (a && a.type === "appointment") {
    const span = a.amount ? `${a.amount} ${a.amount === 1 ? String(a.unit || "").replace(/s$/, "") : a.unit} ${a.direction === "after" ? "after" : "before"}` : "at";
    out.push(`Timed ${span} the appointment${a.target ? ` (${formatTime(a.target)})` : ""}; moves if the appointment is rescheduled${a.if_cancelled === "continue" ? ", continues if it is cancelled" : ", stops if it is cancelled"}.`);
  }
  return out;
}

/** Where the run came from, when the run doc says (enrollment source / trigger payload source). */
export function runSourceNote(run) {
  const s = run?.source || "";
  if (!s) return "";
  const map = { campaign: "from a campaign email", bulk: "from a bulk email", workflow: "from a workflow email", link: "paid through a payment link", invoice: "paid through an invoice", subscription: "a subscription renewal", text_to_pay: "text-to-pay" };
  return map[s] || "";
}

/** Dry-run outcomes (runner.previewWorkflow) -> { label, tone }. */
export const DRY_RUN_OUTCOMES = {
  would_run: { label: "Would run", tone: "success" },
  would_fail: { label: "Would fail", tone: "failed" },
  no_change: { label: "No change needed", tone: "skipped" },
  wait: { label: "Would wait", tone: "waiting" },
  continue: { label: "Continues right away", tone: "success" },
  branch: { label: "Takes a branch", tone: "success" },
  jump: { label: "Jumps", tone: "success" },
  would_end: { label: "Would end here", tone: "stopped" },
  stop: { label: "Stops here", tone: "stopped" },
};

/** Label + tone for a dry-run outcome; unknown outcomes are guessed from their name (older servers). */
export function dryRunOutcome(outcome) {
  const key = String(outcome || "").toLowerCase();
  if (DRY_RUN_OUTCOMES[key]) return DRY_RUN_OUTCOMES[key];
  if (/fail|error|invalid|missing/.test(key)) return { label: cap(key), tone: "failed" };
  if (/skip|stop|end|blocked|not_met|dnd/.test(key)) return { label: cap(key), tone: "skipped" };
  if (/wait/.test(key)) return { label: cap(key), tone: "waiting" };
  return { label: key ? cap(key) : "", tone: "success" };
}
