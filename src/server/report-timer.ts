/**
 * Sends scheduled report emails on time, even when nobody is using the app (e.g. early on a
 * Sunday): a timer on each server checks every 5 minutes. Several servers are fine; each
 * report is claimed before it's sent (see report-subscriptions.ts).
 */
import { log } from "./log";

const EVERY_MS = 5 * 60_000;
const g = globalThis as unknown as { __gshqReportTimer?: ReturnType<typeof setInterval>; __gshqReportRunning?: boolean };

export function startReportTimer() {
  if (g.__gshqReportTimer || process.env.NODE_ENV === "test" || process.env.DISABLE_BACKGROUND_JOBS === "true" || process.env.NEXT_PHASE === "phase-production-build") return;
  const tick = async () => {
    if (g.__gshqReportRunning) return;
    g.__gshqReportRunning = true;
    try {
      const { getDb } = await import("@/db");
      const { runReportSubscriptions } = await import("./report-subscriptions");
      const r = await runReportSubscriptions(await getDb());
      if (r.due) log.info("report_subscriptions.run", r);
    } catch (e) {
      log.error("report_subscriptions.run_failed", { message: (e as Error)?.message });
    } finally {
      g.__gshqReportRunning = false;
    }
  };
  g.__gshqReportTimer = setInterval(tick, EVERY_MS);
  g.__gshqReportTimer.unref?.();
}
