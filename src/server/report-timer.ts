/**
 * The background timer: every 5 minutes, even when nobody is using the app (e.g. overnight),
 * it sends scheduled report emails that are due, starts the Attendance on Demand / Paycor
 * syncs that are due and checks the census mailbox (integration-schedule.ts). Several servers are fine; each report is
 * claimed before it's sent, and an AOD sync refuses to start while another is running.
 */
import { log } from "./log";

const EVERY_MS = 5 * 60_000;
const g = globalThis as unknown as { __gshqReportTimer?: ReturnType<typeof setInterval>; __gshqReportRunning?: boolean; __gshqAheadAt?: number };

export function startReportTimer() {
  if (g.__gshqReportTimer || process.env.NODE_ENV === "test" || process.env.DISABLE_BACKGROUND_JOBS === "true" || process.env.NEXT_PHASE === "phase-production-build") return;
  const tick = async () => {
    if (g.__gshqReportRunning) return;
    g.__gshqReportRunning = true;
    try {
      const { getDb } = await import("@/db");
      const { runReportSubscriptions } = await import("./report-subscriptions");
      const db = await getDb();
      // Syncs can take minutes; they don't hold up the report emails.
      const sched = await import("./integration-schedule");
      void sched.runDueSyncs(db);
      // Bulk app invitations go out a few at a time (own guard; never blocks the rest).
      void import("./bulk-invites").then((m) => m.runInviteQueue(db)).catch((e) => log.error("bulk_invite.run_failed", { message: (e as Error)?.message }));
      await sched.readCensusIfDue(db);
      // Schedules always exist ahead of time (every 6 hours per server; only missing weeks are made).
      if (Date.now() - (g.__gshqAheadAt ?? 0) > 6 * 60 * 60_000) {
        g.__gshqAheadAt = Date.now();
        void import("./scheduling/schedules")
          .then(async (m) => {
            const made = await m.keepSchedulesAhead(db);
            if (made) log.info("schedules.made_ahead", { weeks: made });
          })
          .catch((e) => log.error("schedules.ahead_failed", { message: (e as Error)?.message }));
      }
      // Clipboard's SFTP feed (own guard and 30-minute pace).
      void import("./agency-feed").then((m) => m.readAgencyFeedIfDue(db)).catch((e) => log.error("agency_feed.run_failed", { message: (e as Error)?.message }));
      const r = await runReportSubscriptions(db);
      if (r.due) log.info("report_subscriptions.run", r);
    } catch (e) {
      log.error("report_subscriptions.run_failed", { message: (e as Error)?.message });
    } finally {
      g.__gshqReportRunning = false;
    }
  };
  g.__gshqReportTimer = setInterval(tick, EVERY_MS);
  // First check a minute after start-up (not five), so a restart never delays an overdue sync for long.
  setTimeout(tick, 60_000).unref?.();
  g.__gshqReportTimer.unref?.();
}
