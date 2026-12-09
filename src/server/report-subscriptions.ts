/**
 * Scheduled report emails (owner, 2026-12-09).
 *
 * A person picks a report (today: Hours by day for chosen positions and buildings), a weekday
 * and an hour. On that day Shift HQ emails them the previous complete workweek (the overtime
 * rule's workweek, Sunday–Saturday at Goldwater) with the Excel file attached.
 *
 * - Always emailed to the person who set it up, built with THEIR permissions at send time
 *   (someone who loses report access, or is switched off, stops getting it).
 * - Every send is an audited export (`report.exported`, actor = that person, type system).
 * - Safe with several servers: a run is claimed by moving `next_run_at` forward with a
 *   conditional update before anything is sent, so it goes out once. A server that was down
 *   sends a missed report once when it's back, never a backlog.
 */
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import type { Db } from "@/db";
import { facilities, organizations, positions, reportSubscriptions } from "@/db/schema";
import { addDaysStr, dayOfWeek, localDate, weekStartOf, zonedToUtc } from "@/lib/tz";
import { audit, type AuditContext } from "./audit";
import { AppError, ForbiddenError, NotFoundError } from "./errors";
import { appBaseUrl } from "./integrations/config";
import { log } from "./log";
import { facilityScope, loadActor, type Actor } from "./rbac/access";
import { effectiveRules } from "./scheduling/rules";

export const REPORTS = { position_days: "Hours by day" } as const;
export type ScheduledReport = keyof typeof REPORTS;
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MAX_PER_PERSON = 20;
/** Bigger files go out without the attachment (Microsoft 365 allows about 3 MB in one message). */
const MAX_ATTACHMENT_BYTES = 2_500_000;

export interface PositionDaysParams {
  jobIds: string[];
  facilityIds?: string[];
}

export const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? "a.m." : "p.m."}`;

/** The first `weekday` at `hour:00` (organization time) strictly after `now`. */
export function nextRunAfter(now: Date, weekday: number, hour: number, timeZone: string): Date {
  let d = localDate(now, timeZone);
  for (let i = 0; i < 15; i++, d = addDaysStr(d, 1)) {
    if (dayOfWeek(d) !== weekday) continue;
    const at = zonedToUtc(d, `${String(hour).padStart(2, "0")}:00`, timeZone);
    if (at > now) return at;
  }
  throw new Error("Couldn't work out the next send time.");
}

/** The last complete workweek before the day `at` falls on (organization time). */
export function previousWeek(at: Date, timeZone: string, workweekStartDay = 0) {
  const from = addDaysStr(weekStartOf(localDate(at, timeZone), workweekStartDay), -7);
  return { from, to: addDaysStr(from, 6) };
}

async function orgInfo(db: Db, organizationId: string, facilityId?: string) {
  const [org] = await db.select({ tz: organizations.defaultTimezone }).from(organizations).where(eq(organizations.id, organizationId));
  const { overtime } = await effectiveRules(db, organizationId, facilityId ?? "00000000-0000-0000-0000-000000000000");
  return { tz: org?.tz ?? "America/Chicago", wsd: overtime?.workweekStartDay ?? 0 };
}

function checkAccess(actor: Actor, facilityIds: string[] | undefined) {
  const scope = facilityScope(actor, "reports.export");
  if (scope !== "all" && !scope.length) throw new ForbiddenError("You need permission to export reports to schedule report emails.");
  if (scope !== "all" && (!facilityIds?.length || facilityIds.some((id) => !scope.includes(id)))) throw new ForbiddenError("Choose only your own buildings for a scheduled report.");
}

export async function listMySubscriptions(db: Db, actor: Actor) {
  const rows = await db.select().from(reportSubscriptions).where(and(eq(reportSubscriptions.organizationId, actor.organizationId), eq(reportSubscriptions.userId, actor.userId))).orderBy(asc(reportSubscriptions.createdAt));
  const jobIds = [...new Set(rows.flatMap((r) => (r.params as PositionDaysParams).jobIds ?? []))];
  const jobs = jobIds.length ? await db.select({ id: positions.id, code: positions.code }).from(positions).where(inArray(positions.id, jobIds)) : [];
  const facIds = [...new Set(rows.flatMap((r) => (r.params as PositionDaysParams).facilityIds ?? []))];
  const facs = facIds.length ? await db.select({ id: facilities.id, name: facilities.name }).from(facilities).where(inArray(facilities.id, facIds)) : [];
  const jobName = new Map(jobs.map((j) => [j.id, j.code]));
  const facName = new Map(facs.map((f) => [f.id, f.name]));
  return rows.map((r) => {
    const p = r.params as PositionDaysParams;
    return {
      id: r.id,
      report: REPORTS[r.report as ScheduledReport] ?? r.report,
      positions: (p.jobIds ?? []).map((id) => jobName.get(id) ?? "(removed position)"),
      buildings: p.facilityIds?.length ? p.facilityIds.map((id) => facName.get(id) ?? "(removed building)") : null,
      schedule: `Every ${WEEKDAYS[r.weekday]} at ${hourLabel(r.hour)}`,
      enabled: r.enabled,
      nextRunAt: r.enabled ? r.nextRunAt.toISOString() : null,
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      lastStatus: r.lastStatus,
      lastError: r.lastError,
    };
  });
}

export async function createSubscription(db: Db, actor: Actor, ctx: AuditContext, input: { report: string; jobIds: string[]; facilityIds?: string[]; weekday: number; hour: number }, now = new Date()) {
  if (input.report !== "position_days") throw new AppError("That report can't be scheduled yet.");
  if (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6) throw new AppError("Choose a day of the week.");
  if (!Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23) throw new AppError("Choose a time.");
  const jobIds = [...new Set(input.jobIds.filter(Boolean))];
  if (!jobIds.length) throw new AppError("Choose at least one position first.");
  if (jobIds.length > 12) throw new AppError("Choose 12 positions or fewer.");
  let facilityIds = input.facilityIds?.length ? [...new Set(input.facilityIds)] : undefined;
  // Someone with only some buildings who leaves "All buildings" gets exactly their buildings.
  const scope = facilityScope(actor, "reports.export");
  if (!facilityIds && scope !== "all") facilityIds = scope;
  checkAccess(actor, facilityIds);
  const found = await db.select({ id: positions.id }).from(positions).where(and(eq(positions.organizationId, actor.organizationId), inArray(positions.id, jobIds)));
  if (found.length !== jobIds.length) throw new AppError("One of those positions wasn't found.");
  const mine = await db.select({ id: reportSubscriptions.id }).from(reportSubscriptions).where(eq(reportSubscriptions.userId, actor.userId));
  if (mine.length >= MAX_PER_PERSON) throw new AppError(`You can have up to ${MAX_PER_PERSON} scheduled reports. Delete one first.`);
  const { tz } = await orgInfo(db, actor.organizationId, facilityIds?.[0]);
  const params: PositionDaysParams = { jobIds, ...(facilityIds ? { facilityIds } : {}) };
  const [row] = await db
    .insert(reportSubscriptions)
    .values({ organizationId: actor.organizationId, userId: actor.userId, report: input.report, params, weekday: input.weekday, hour: input.hour, nextRunAt: nextRunAfter(now, input.weekday, input.hour, tz) })
    .returning();
  await audit(db, ctx, { action: "report_subscription.created", entityType: "report_subscription", entityId: row.id, after: { report: row.report, weekday: row.weekday, hour: row.hour, positions: jobIds.length, facilities: facilityIds?.length ?? "all" } });
  return row;
}

async function mine(db: Db, actor: Actor, id: string) {
  const [row] = await db.select().from(reportSubscriptions).where(and(eq(reportSubscriptions.id, id), eq(reportSubscriptions.organizationId, actor.organizationId), eq(reportSubscriptions.userId, actor.userId)));
  if (!row) throw new NotFoundError("That scheduled report wasn't found.");
  return row;
}

export async function setSubscriptionEnabled(db: Db, actor: Actor, ctx: AuditContext, id: string, enabled: boolean, now = new Date()) {
  const row = await mine(db, actor, id);
  const { tz } = await orgInfo(db, actor.organizationId);
  await db.update(reportSubscriptions).set({ enabled, nextRunAt: enabled ? nextRunAfter(now, row.weekday, row.hour, tz) : row.nextRunAt, updatedAt: now }).where(eq(reportSubscriptions.id, id));
  await audit(db, ctx, { action: enabled ? "report_subscription.resumed" : "report_subscription.paused", entityType: "report_subscription", entityId: id });
}

export async function deleteSubscription(db: Db, actor: Actor, ctx: AuditContext, id: string) {
  const row = await mine(db, actor, id);
  await db.delete(reportSubscriptions).where(eq(reportSubscriptions.id, id));
  await audit(db, ctx, { action: "report_subscription.deleted", entityType: "report_subscription", entityId: id, before: { report: row.report, weekday: row.weekday, hour: row.hour } });
}

type Row = typeof reportSubscriptions.$inferSelect;

/** Builds and emails one scheduled report. Returns what happened (also saved on the row). */
async function deliver(db: Db, row: Row, at: Date): Promise<{ sent: boolean; error?: string; stop?: boolean }> {
  const actor = await loadActor(db, row.userId);
  if (!actor || actor.organizationId !== row.organizationId) return { sent: false, error: "The person who set this up can't sign in any more.", stop: true };
  const p = row.params as PositionDaysParams;
  try {
    checkAccess(actor, p.facilityIds);
  } catch (e) {
    return { sent: false, error: (e as Error).message, stop: true };
  }
  const { tz, wsd } = await orgInfo(db, row.organizationId, p.facilityIds?.[0]);
  const { from, to } = previousWeek(at, tz, wsd);
  const ctx: AuditContext = { organizationId: row.organizationId, actorUserId: actor.userId, actorType: "system" };
  const { exportPositionDays } = await import("./report-exports");
  const { positionDaysReport } = await import("./report-position-days");
  const file = await exportPositionDays(db, actor, ctx, { jobIds: p.jobIds, from, to, facilityIds: p.facilityIds });
  const summaries: string[] = [];
  for (const jobId of p.jobIds) {
    const r = await positionDaysReport(db, actor, { jobId, from, to, facilityIds: p.facilityIds });
    if (!r.job) continue;
    const n = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 1 });
    summaries.push(`${r.job.code}: ${n(r.totals.total.hours)} hours${r.totals.total.overtime ? `, ${n(r.totals.total.overtime)} overtime` : ", no overtime"}`);
  }
  const md = (d: string) => `${WEEKDAYS[dayOfWeek(d)].slice(0, 3)} ${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const q = new URLSearchParams({ view: "daybyday", from, to });
  for (const id of p.jobIds) q.append("job", id);
  for (const id of p.facilityIds ?? []) q.append("fac", id);
  const body = file.body as Buffer;
  const attach = body.length <= MAX_ATTACHMENT_BYTES;
  const { sendEmailNow } = await import("./notifications");
  const r = await sendEmailNow(
    { userId: actor.userId, email: actor.email, displayName: actor.displayName },
    {
      title: `Hours by day: ${md(from)} – ${md(to)}`,
      body: [`Here is last week's Hours by day report${p.facilityIds?.length ? "" : " for all buildings"}.`, summaries.join("\n"), attach ? "The attached Excel file has every day for every building, the overtime, and who worked." : "The Excel file was too large to attach. Open the report in Shift HQ to see it or download it."].join("\n\n"),
      link: `${appBaseUrl()}/reports?${q}`,
      ctaLabel: "Open the report",
      footer: `You get this because you scheduled it in Shift HQ (${WEEKDAYS[row.weekday]}s at ${hourLabel(row.hour)}). To change or stop it: Settings → My notifications.`,
      attachments: attach ? [{ filename: file.filename, contentType: file.contentType, content: body }] : undefined,
    },
  );
  return r;
}

async function record(db: Db, id: string, at: Date, r: { sent: boolean; error?: string; stop?: boolean }) {
  await db
    .update(reportSubscriptions)
    .set({ lastRunAt: at, lastStatus: r.sent ? "sent" : r.stop ? "stopped" : "failed", lastError: r.sent ? null : (r.error ?? "Unknown error").slice(0, 500), ...(r.stop ? { enabled: false } : {}), updatedAt: at })
    .where(eq(reportSubscriptions.id, id));
}

/** Background step: sends every scheduled report that's due. Safe to run on several servers at once. */
export async function runReportSubscriptions(db: Db, now = new Date()) {
  const due = await db.select().from(reportSubscriptions).where(and(eq(reportSubscriptions.enabled, true), lte(reportSubscriptions.nextRunAt, now))).orderBy(asc(reportSubscriptions.nextRunAt)).limit(25);
  let sent = 0;
  let failed = 0;
  for (const row of due) {
    const { tz } = await orgInfo(db, row.organizationId);
    // Claim it first: only the server that moves next_run_at forward sends it.
    const claimed = await db
      .update(reportSubscriptions)
      .set({ nextRunAt: nextRunAfter(now, row.weekday, row.hour, tz), updatedAt: now })
      .where(and(eq(reportSubscriptions.id, row.id), eq(reportSubscriptions.nextRunAt, row.nextRunAt), eq(reportSubscriptions.enabled, true)))
      .returning({ id: reportSubscriptions.id });
    if (!claimed.length) continue;
    let r: { sent: boolean; error?: string; stop?: boolean };
    try {
      r = await deliver(db, row, now);
    } catch (e) {
      r = { sent: false, error: (e as Error)?.message ?? "Unknown error" };
    }
    await record(db, row.id, now, r);
    if (r.sent) sent++;
    else {
      failed++;
      log.warn("report_subscription.failed", { id: row.id, error: r.error });
    }
  }
  return { due: due.length, sent, failed };
}

/** "Send me one now": the same email, covering last week, without changing the schedule. */
export async function sendSubscriptionNow(db: Db, actor: Actor, id: string, now = new Date()) {
  const row = await mine(db, actor, id);
  const r = await deliver(db, row, now).catch((e) => ({ sent: false, error: (e as Error)?.message ?? "Unknown error" }) as { sent: boolean; error?: string; stop?: boolean });
  await record(db, row.id, now, { ...r, stop: false });
  if (!r.sent) throw new AppError(r.error ?? "The email couldn't be sent.");
  return { email: actor.email };
}
