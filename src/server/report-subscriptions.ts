/**
 * Scheduled report emails (owner, 2026-12-09/10).
 *
 * Any report tab can be emailed daily, weekly (a chosen weekday) or monthly (a chosen day of the
 * month) at a chosen hour, covering a chosen time frame relative to the send date (yesterday,
 * last week, last month, the last N days, ...), to one or more email addresses.
 *
 * - The report is built with the permissions of the person who SET IT UP, checked at every send
 *   (someone switched off, or without report access any more, stops it). Labor cost needs pay access.
 * - Recipients: anyone with organization-wide report export (Corporate) can send to any address;
 *   everyone else only to people who sign in to Shift HQ in the same organization.
 * - Each recipient gets their own copy, with a "Stop sending me this report" link (signed; the
 *   page asks before removing them, so mail scanners that open links can't unsubscribe anyone).
 * - Every send is an audited export (`report.exported`, actor = the person who set it up, type system).
 * - Safe with several servers: a run is claimed by moving `next_run_at` forward with a
 *   conditional update before anything is sent. A server that was down sends a missed report
 *   once when it's back, never a backlog.
 */
import crypto from "node:crypto";
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import type { Db } from "@/db";
import { facilities, organizations, positions, reportSubscriptions, users } from "@/db/schema";
import { addDaysStr, dayOfWeek, localDate, weekStartOf, zonedToUtc } from "@/lib/tz";
import { audit, type AuditContext } from "./audit";
import { AppError, ForbiddenError, NotFoundError } from "./errors";
import { appBaseUrl } from "./integrations/config";
import { log } from "./log";
import { can, facilityScope, loadActor, type Actor } from "./rbac/access";
import { isScheduledReport, SCHEDULED_REPORTS, type ScheduledReport, type ScheduleParams } from "./report-scheduled-export";
import { GRAINS, type Grain } from "./report-trends";
import { effectiveRules } from "./scheduling/rules";

export { SCHEDULED_REPORTS };
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const FREQUENCIES = ["daily", "weekly", "monthly"] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const RANGES = {
  yesterday: "Yesterday",
  last_7_days: "The last 7 days",
  last_week: "Last week (Sunday to Saturday)",
  last_2_weeks: "The last 2 full weeks",
  last_4_weeks: "The last 4 full weeks",
  month_to_date: "This month so far",
  last_month: "Last month",
  last_3_months: "The last 3 full months",
  last_n_days: "The last … days",
} as const;
export type RangeKey = keyof typeof RANGES;
const MAX_PER_PERSON = 50;
const MAX_RECIPIENTS = 25;
/** Bigger files go out without the attachment (Microsoft 365 allows about 3 MB in one message). */
const MAX_ATTACHMENT_BYTES = 2_500_000;
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;

export const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? "a.m." : "p.m."}`;
const ordinal = (d: number) => `${d}${d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th"}`;

export interface ScheduleInput {
  report: string;
  params: ScheduleParams;
  frequency: string;
  weekday?: number | null;
  dayOfMonth?: number | null;
  hour: number;
  range: string;
  rangeDays?: number | null;
  recipients: string[];
}
type Schedule = { frequency: Frequency; weekday: number | null; dayOfMonth: number | null; hour: number };

export function scheduleLabel(s: { frequency: string; weekday: number | null; dayOfMonth: number | null; hour: number }) {
  if (s.frequency === "daily") return `Every day at ${hourLabel(s.hour)}`;
  if (s.frequency === "monthly") return `Monthly on the ${ordinal(s.dayOfMonth ?? 1)} at ${hourLabel(s.hour)}`;
  return `Every ${WEEKDAYS[s.weekday ?? 0]} at ${hourLabel(s.hour)}`;
}
export const rangeLabel = (range: string, days: number | null) => (range === "last_n_days" ? `The last ${days ?? 7} days` : (RANGES[range as RangeKey] ?? range));

/** The next send time strictly after `now` (organization time). */
export function nextRunAfter(now: Date, s: Schedule, timeZone: string): Date {
  const at = (d: string) => zonedToUtc(d, `${String(s.hour).padStart(2, "0")}:00`, timeZone);
  const today = localDate(now, timeZone);
  if (s.frequency === "monthly") {
    const [y, m] = today.split("-").map(Number);
    for (let i = 0; i < 3; i++) {
      const mm = m - 1 + i;
      const d = `${y + Math.floor(mm / 12)}-${String((mm % 12) + 1).padStart(2, "0")}-${String(s.dayOfMonth ?? 1).padStart(2, "0")}`;
      if (at(d) > now) return at(d);
    }
  } else {
    for (let i = 0, d = today; i < 15; i++, d = addDaysStr(d, 1)) {
      if (s.frequency === "weekly" && dayOfWeek(d) !== (s.weekday ?? 0)) continue;
      if (at(d) > now) return at(d);
    }
  }
  throw new Error("Couldn't work out the next send time.");
}

const firstOfMonth = (d: string, back: number) => {
  const [y, m] = d.split("-").map(Number);
  const mm = m - 1 - back;
  const yy = y + Math.floor(mm / 12);
  return `${yy}-${String(((mm % 12) + 12) % 12 + 1).padStart(2, "0")}-01`;
};

/** The dates a report covers when it's sent at `at` (organization time). Daily labor uses `to`. */
export function rangeFor(range: string, rangeDays: number | null, at: Date, timeZone: string, workweekStartDay = 0) {
  const today = localDate(at, timeZone);
  const y = addDaysStr(today, -1);
  const ws = weekStartOf(today, workweekStartDay);
  switch (range as RangeKey) {
    case "yesterday":
      return { from: y, to: y };
    case "last_7_days":
      return { from: addDaysStr(y, -6), to: y };
    case "last_n_days":
      return { from: addDaysStr(y, -((rangeDays ?? 7) - 1)), to: y };
    case "last_2_weeks":
      return { from: addDaysStr(ws, -14), to: addDaysStr(ws, -1) };
    case "last_4_weeks":
      return { from: addDaysStr(ws, -28), to: addDaysStr(ws, -1) };
    case "month_to_date":
      return today.endsWith("-01") ? { from: firstOfMonth(today, 1), to: y } : { from: firstOfMonth(today, 0), to: y };
    case "last_month":
      return { from: firstOfMonth(today, 1), to: addDaysStr(firstOfMonth(today, 0), -1) };
    case "last_3_months":
      return { from: firstOfMonth(today, 3), to: addDaysStr(firstOfMonth(today, 0), -1) };
    case "last_week":
    default:
      return { from: addDaysStr(ws, -7), to: addDaysStr(ws, -1) };
  }
}
/** Kept for the first version's callers: the last complete workweek. */
export const previousWeek = (at: Date, timeZone: string, workweekStartDay = 0) => rangeFor("last_week", null, at, timeZone, workweekStartDay);

const daysIn = (r: { from: string; to: string }) => Math.round((Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / 86_400_000) + 1;
/** The longest time frame each range can cover (for the reports with a day limit). */
const LONGEST: Record<RangeKey, number> = { yesterday: 1, last_7_days: 7, last_week: 7, last_2_weeks: 14, last_4_weeks: 28, month_to_date: 31, last_month: 31, last_3_months: 92, last_n_days: 62 };

async function orgInfo(db: Db, organizationId: string, facilityId?: string) {
  const [org] = await db.select({ tz: organizations.defaultTimezone }).from(organizations).where(eq(organizations.id, organizationId));
  const { overtime } = await effectiveRules(db, organizationId, facilityId ?? "00000000-0000-0000-0000-000000000000");
  return { tz: org?.tz ?? "America/Chicago", wsd: overtime?.workweekStartDay ?? 0 };
}

function checkAccess(actor: Actor, report: string, facilityIds: string[] | undefined) {
  const scope = facilityScope(actor, "reports.export");
  if (scope !== "all" && !scope.length) throw new ForbiddenError("You need permission to export reports to schedule report emails.");
  if (scope !== "all" && (!facilityIds?.length || facilityIds.some((id) => !scope.includes(id)))) throw new ForbiddenError("Choose only your own buildings for a scheduled report.");
  if (report === "cost" && !can(actor, "pay.view")) throw new ForbiddenError("Labor cost needs permission to see pay.");
}

/** Checks and tidies a schedule before it's saved. */
async function validate(db: Db, actor: Actor, input: ScheduleInput) {
  if (!isScheduledReport(input.report)) throw new AppError("That report can't be scheduled.");
  const report: ScheduledReport = input.report;
  const frequency = input.frequency as Frequency;
  if (!FREQUENCIES.includes(frequency)) throw new AppError("Choose daily, weekly or monthly.");
  if (!Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23) throw new AppError("Choose a time.");
  const weekday = frequency === "weekly" ? Number(input.weekday) : null;
  if (frequency === "weekly" && (!Number.isInteger(weekday) || weekday! < 0 || weekday! > 6)) throw new AppError("Choose a day of the week.");
  const dayOfMonth = frequency === "monthly" ? Number(input.dayOfMonth) : null;
  if (frequency === "monthly" && (!Number.isInteger(dayOfMonth) || dayOfMonth! < 1 || dayOfMonth! > 28)) throw new AppError("Choose a day of the month from 1 to 28.");
  // Daily labor is always one day: the day before it's sent.
  const range = (report === "daily" ? "yesterday" : input.range) as RangeKey;
  if (!(range in RANGES)) throw new AppError("Choose the time frame the report covers.");
  const rangeDays = range === "last_n_days" ? Number(input.rangeDays) : null;
  if (range === "last_n_days" && (!Number.isInteger(rangeDays) || rangeDays! < 1 || rangeDays! > 62)) throw new AppError("Choose from 1 to 62 days.");
  const longest = range === "last_n_days" ? rangeDays! : LONGEST[range];
  if (report === "position_days" && longest > 62) throw new AppError("Hours by day covers at most 62 days. Choose a shorter time frame.");
  const p = input.params ?? {};
  const grain = report === "trends" ? ((GRAINS as readonly string[]).includes(p.grain ?? "") ? (p.grain as Grain) : "weekly") : undefined;
  if (report === "trends" && grain === "daily" && longest > 62) throw new AppError("Daily trends cover at most 62 days. Choose a shorter time frame or group by week.");

  // Buildings: someone with only some buildings who leaves "All buildings" gets exactly theirs.
  let facilityIds = p.facilityIds?.length ? [...new Set(p.facilityIds)] : undefined;
  const scope = facilityScope(actor, "reports.export");
  if (!facilityIds && scope !== "all") facilityIds = scope;
  checkAccess(actor, report, facilityIds);
  if (facilityIds?.length) {
    const ok = await db.select({ id: facilities.id }).from(facilities).where(and(eq(facilities.organizationId, actor.organizationId), inArray(facilities.id, facilityIds)));
    if (ok.length !== facilityIds.length) throw new AppError("One of those buildings wasn't found.");
  }
  const jobIds = report === "position_days" ? [...new Set((p.jobIds ?? []).filter(Boolean))] : undefined;
  if (report === "position_days" && !jobIds!.length) throw new AppError("Choose at least one position first.");
  if (jobIds && jobIds.length > 12) throw new AppError("Choose 12 positions or fewer.");
  const jobs = report === "position_days" || report === "daily" || report === "trends" ? undefined : p.jobs?.length ? [...new Set(p.jobs)] : undefined;
  const allJobs = [...(jobIds ?? []), ...(jobs ?? [])];
  if (allJobs.length) {
    const found = await db.select({ id: positions.id }).from(positions).where(and(eq(positions.organizationId, actor.organizationId), inArray(positions.id, allJobs)));
    if (found.length !== new Set(allJobs).size) throw new AppError("One of those positions wasn't found.");
  }
  const narrow = report === "position_days" || report === "daily";
  const params: ScheduleParams = {
    ...(facilityIds ? { facilityIds } : {}),
    ...(jobIds ? { jobIds } : {}),
    ...(jobs ? { jobs } : {}),
    ...(!narrow && p.departments?.length ? { departments: p.departments.map(String).slice(0, 50) } : {}),
    ...(!narrow && report !== "trends" && p.weekdays?.length ? { weekdays: p.weekdays.map(Number).filter((d) => d >= 0 && d <= 6) } : {}),
    ...(grain ? { grain } : {}),
  };

  // Recipients.
  const recipients = [...new Set(input.recipients.map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
  if (!recipients.length) throw new AppError("Add at least one email address.");
  if (recipients.length > MAX_RECIPIENTS) throw new AppError(`Send to ${MAX_RECIPIENTS} addresses or fewer.`);
  const bad = recipients.find((e) => !EMAIL_RE.test(e) || e.length > 254);
  if (bad) throw new AppError(`"${bad}" doesn't look like an email address.`);
  if (scope !== "all") {
    const known = await db.select({ email: users.email }).from(users).where(and(eq(users.organizationId, actor.organizationId), eq(users.status, "active")));
    const set = new Set(known.map((u) => u.email.toLowerCase()));
    const outside = recipients.find((e) => !set.has(e));
    if (outside) throw new ForbiddenError(`You can send reports only to people who sign in to Shift HQ. ${outside} isn't one of them. (Corporate administrators can send to any address.)`);
  }
  return { report, frequency, weekday, dayOfMonth, hour: input.hour, range, rangeDays, params, recipients };
}

export async function listMySubscriptions(db: Db, actor: Actor) {
  const rows = await db.select().from(reportSubscriptions).where(and(eq(reportSubscriptions.organizationId, actor.organizationId), eq(reportSubscriptions.userId, actor.userId))).orderBy(asc(reportSubscriptions.createdAt));
  const ps = rows.map((r) => r.params as ScheduleParams);
  const jobIds = [...new Set(ps.flatMap((p) => [...(p.jobIds ?? []), ...(p.jobs ?? [])]))];
  const jobs = jobIds.length ? await db.select({ id: positions.id, code: positions.code }).from(positions).where(inArray(positions.id, jobIds)) : [];
  const facIds = [...new Set(ps.flatMap((p) => p.facilityIds ?? []))];
  const facs = facIds.length ? await db.select({ id: facilities.id, name: facilities.name }).from(facilities).where(inArray(facilities.id, facIds)) : [];
  const jobName = new Map(jobs.map((j) => [j.id, j.code]));
  const facName = new Map(facs.map((f) => [f.id, f.name]));
  return rows.map((r) => {
    const p = r.params as ScheduleParams;
    const detail = [
      ...(p.jobIds?.length ? [p.jobIds.map((id) => jobName.get(id) ?? "(removed position)").join(", ")] : []),
      ...(p.jobs?.length ? [`Job types: ${p.jobs.map((id) => jobName.get(id) ?? "(removed)").join(", ")}`] : []),
      ...(p.departments?.length ? [`Departments: ${p.departments.join(", ")}`] : []),
      ...(p.weekdays?.length ? [`Days: ${p.weekdays.map((d) => WEEKDAYS[d].slice(0, 3)).join(", ")}`] : []),
      ...(p.grain ? [`Grouped ${p.grain}`] : []),
    ];
    return {
      id: r.id,
      reportKey: r.report,
      report: SCHEDULED_REPORTS[r.report as ScheduledReport] ?? r.report,
      detail,
      buildings: p.facilityIds?.length ? p.facilityIds.map((id) => facName.get(id) ?? "(removed building)") : null,
      schedule: scheduleLabel(r),
      covers: rangeLabel(r.range, r.rangeDays),
      recipients: r.recipients,
      enabled: r.enabled,
      nextRunAt: r.enabled ? r.nextRunAt.toISOString() : null,
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      lastStatus: r.lastStatus,
      lastError: r.lastError,
      // For the edit form.
      edit: { report: r.report, params: p, frequency: r.frequency, weekday: r.weekday, dayOfMonth: r.dayOfMonth, hour: r.hour, range: r.range, rangeDays: r.rangeDays, recipients: r.recipients },
    };
  });
}
export type SubscriptionRow = Awaited<ReturnType<typeof listMySubscriptions>>[number];

export async function createSubscription(db: Db, actor: Actor, ctx: AuditContext, input: ScheduleInput, now = new Date()) {
  const v = await validate(db, actor, input);
  const mine = await db.select({ id: reportSubscriptions.id }).from(reportSubscriptions).where(eq(reportSubscriptions.userId, actor.userId));
  if (mine.length >= MAX_PER_PERSON) throw new AppError(`You can have up to ${MAX_PER_PERSON} scheduled reports. Delete one first.`);
  const { tz } = await orgInfo(db, actor.organizationId, v.params.facilityIds?.[0]);
  const [row] = await db
    .insert(reportSubscriptions)
    .values({ organizationId: actor.organizationId, userId: actor.userId, ...v, nextRunAt: nextRunAfter(now, v, tz) })
    .returning();
  await audit(db, ctx, { action: "report_subscription.created", entityType: "report_subscription", entityId: row.id, after: { report: v.report, frequency: v.frequency, weekday: v.weekday, dayOfMonth: v.dayOfMonth, hour: v.hour, range: v.range, rangeDays: v.rangeDays, recipients: v.recipients, facilities: v.params.facilityIds?.length ?? "all" } });
  return row;
}

async function mine(db: Db, actor: Actor, id: string) {
  const [row] = await db.select().from(reportSubscriptions).where(and(eq(reportSubscriptions.id, id), eq(reportSubscriptions.organizationId, actor.organizationId), eq(reportSubscriptions.userId, actor.userId)));
  if (!row) throw new NotFoundError("That scheduled report wasn't found.");
  return row;
}

export async function updateSubscription(db: Db, actor: Actor, ctx: AuditContext, id: string, input: ScheduleInput, now = new Date()) {
  const before = await mine(db, actor, id);
  const v = await validate(db, actor, input);
  const { tz } = await orgInfo(db, actor.organizationId, v.params.facilityIds?.[0]);
  await db.update(reportSubscriptions).set({ ...v, nextRunAt: nextRunAfter(now, v, tz), updatedAt: now }).where(eq(reportSubscriptions.id, id));
  await audit(db, ctx, { action: "report_subscription.updated", entityType: "report_subscription", entityId: id, before: { frequency: before.frequency, weekday: before.weekday, dayOfMonth: before.dayOfMonth, hour: before.hour, range: before.range, recipients: before.recipients }, after: { frequency: v.frequency, weekday: v.weekday, dayOfMonth: v.dayOfMonth, hour: v.hour, range: v.range, rangeDays: v.rangeDays, recipients: v.recipients } });
}

export async function setSubscriptionEnabled(db: Db, actor: Actor, ctx: AuditContext, id: string, enabled: boolean, now = new Date()) {
  const row = await mine(db, actor, id);
  const { tz } = await orgInfo(db, actor.organizationId);
  await db.update(reportSubscriptions).set({ enabled, nextRunAt: enabled ? nextRunAfter(now, row as Schedule, tz) : row.nextRunAt, updatedAt: now }).where(eq(reportSubscriptions.id, id));
  await audit(db, ctx, { action: enabled ? "report_subscription.resumed" : "report_subscription.paused", entityType: "report_subscription", entityId: id });
}

export async function deleteSubscription(db: Db, actor: Actor, ctx: AuditContext, id: string) {
  const row = await mine(db, actor, id);
  await db.delete(reportSubscriptions).where(eq(reportSubscriptions.id, id));
  await audit(db, ctx, { action: "report_subscription.deleted", entityType: "report_subscription", entityId: id, before: { report: row.report, frequency: row.frequency, recipients: row.recipients } });
}

// ------------------------------------------------------------------ unsubscribe links

function unsubKey() {
  const k = process.env.APP_ENCRYPTION_KEY;
  if (!k) throw new Error("APP_ENCRYPTION_KEY is not set.");
  return crypto.createHash("sha256").update(`report-unsubscribe:${k}`).digest();
}
export const unsubscribeToken = (id: string, email: string) => crypto.createHmac("sha256", unsubKey()).update(`${id}|${email.toLowerCase()}`).digest("base64url");
/** The signed "stop sending me this" link, or null when the server has no signing key (then the email goes without it). */
export const unsubscribeLink = (id: string, email: string) => (process.env.APP_ENCRYPTION_KEY ? `${appBaseUrl()}/unsubscribe/report?${new URLSearchParams({ s: id, e: email, t: unsubscribeToken(id, email) })}` : null);
function tokenOk(id: string, email: string, token: string) {
  if (!process.env.APP_ENCRYPTION_KEY) return false;
  const a = Buffer.from(unsubscribeToken(id, email));
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** What the unsubscribe page shows (no sign-in needed; the signed link is the proof). */
export async function unsubscribePreview(db: Db, id: string, email: string, token: string) {
  if (!id || !email || !token || !tokenOk(id, email, token)) return null;
  const [row] = await db.select().from(reportSubscriptions).where(eq(reportSubscriptions.id, id));
  if (!row) return { found: false as const };
  const on = row.recipients.includes(email.toLowerCase());
  return { found: true as const, on, report: SCHEDULED_REPORTS[row.report as ScheduledReport] ?? row.report, schedule: scheduleLabel(row) };
}

export async function unsubscribe(db: Db, id: string, email: string, token: string, now = new Date()) {
  if (!tokenOk(id, email, token)) throw new ForbiddenError("This link isn't valid.");
  const [row] = await db.select().from(reportSubscriptions).where(eq(reportSubscriptions.id, id));
  if (!row) return;
  const e = email.toLowerCase();
  const recipients = row.recipients.filter((x) => x !== e);
  if (recipients.length === row.recipients.length) return;
  await db.update(reportSubscriptions).set({ recipients, ...(recipients.length ? {} : { enabled: false, lastStatus: "stopped", lastError: "Everyone it went to asked to stop." }), updatedAt: now }).where(eq(reportSubscriptions.id, id));
  await audit(db, { organizationId: row.organizationId, actorType: "system" }, { action: "report_subscription.unsubscribed", entityType: "report_subscription", entityId: id, before: { recipient: e } });
}

// ------------------------------------------------------------------ sending

type Row = typeof reportSubscriptions.$inferSelect;
type Outcome = { sent: boolean; error?: string; stop?: boolean };

const md = (d: string) => `${WEEKDAYS[dayOfWeek(d)].slice(0, 3)} ${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** Builds the report once and emails each recipient their own copy. */
async function deliver(db: Db, row: Row, at: Date): Promise<Outcome> {
  const actor = await loadActor(db, row.userId);
  if (!actor || actor.organizationId !== row.organizationId) return { sent: false, error: "The person who set this up can't sign in any more.", stop: true };
  if (!row.recipients.length) return { sent: false, error: "There's nobody to send it to.", stop: true };
  if (!isScheduledReport(row.report)) return { sent: false, error: "That report can't be scheduled any more.", stop: true };
  const p = row.params as ScheduleParams;
  try {
    checkAccess(actor, row.report, p.facilityIds);
  } catch (e) {
    return { sent: false, error: (e as Error).message, stop: true };
  }
  const { tz, wsd } = await orgInfo(db, row.organizationId, p.facilityIds?.[0]);
  const { from, to } = rangeFor(row.report === "daily" ? "yesterday" : row.range, row.rangeDays, at, tz, wsd);
  const ctx: AuditContext = { organizationId: row.organizationId, actorUserId: actor.userId, actorType: "system" };
  const { buildScheduledFile } = await import("./report-scheduled-export");
  const file = await buildScheduledFile(db, actor, ctx, row.report, p, from, to);

  const name = SCHEDULED_REPORTS[row.report];
  const when = from === to ? md(from) : `${md(from)} – ${md(to)}`;
  const view = row.report === "position_days" ? "daybyday" : row.report;
  const q = new URLSearchParams(row.report === "daily" ? { view, day: to } : { view, from, to });
  for (const id of p.jobIds ?? p.jobs ?? []) q.append("job", id);
  for (const id of p.facilityIds ?? []) q.append("fac", id);
  for (const d of p.departments ?? []) q.append("dept", d);
  for (const d of p.weekdays ?? []) q.append("dow", String(d));
  if (p.grain) q.set("grain", p.grain);
  const attach = file.body.length <= MAX_ATTACHMENT_BYTES;
  const where = p.facilityIds?.length ? "" : " for all buildings";
  const people = await db.select({ email: users.email, displayName: users.displayName, id: users.id }).from(users).where(and(eq(users.organizationId, row.organizationId), inArray(users.email, row.recipients)));
  const byEmail = new Map(people.map((u) => [u.email.toLowerCase(), u]));
  const { sendEmailNow } = await import("./notifications");
  const errors: string[] = [];
  for (const email of row.recipients) {
    const u = byEmail.get(email);
    const r = await sendEmailNow(
      { userId: u?.id ?? `report:${row.id}`, email, displayName: u?.displayName ?? "" },
      {
        title: `${name}: ${when}`,
        body: [`Here is the ${name} report for ${when}${where}.`, file.summary.join("\n"), attach ? "The attached Excel file has the full detail." : "The Excel file was too large to attach. Open the report in Shift HQ to see it or download it."].filter(Boolean).join("\n\n"),
        link: `${appBaseUrl()}/reports?${q}`,
        ctaLabel: "Open in Shift HQ",
        footer: `${actor.displayName} scheduled this report (${scheduleLabel(row).toLowerCase()}). Opening it in Shift HQ needs a Shift HQ sign-in.`,
        footerLink: (() => {
          const href = unsubscribeLink(row.id, email);
          return href ? { label: "Stop sending me this report", href } : undefined;
        })(),
        attachments: attach ? [{ filename: file.filename, contentType: file.contentType, content: file.body }] : undefined,
      },
    );
    if (!r.sent) errors.push(`${email}: ${r.error ?? "not sent"}`);
  }
  if (!errors.length) return { sent: true };
  const sentCount = row.recipients.length - errors.length;
  return { sent: sentCount > 0, error: `${sentCount ? `Sent to ${sentCount} of ${row.recipients.length}. ` : ""}${errors.join("; ")}` };
}

async function record(db: Db, id: string, at: Date, r: Outcome) {
  await db
    .update(reportSubscriptions)
    .set({ lastRunAt: at, lastStatus: r.sent ? "sent" : r.stop ? "stopped" : "failed", lastError: r.error ? r.error.slice(0, 500) : null, ...(r.stop ? { enabled: false } : {}), updatedAt: at })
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
      .set({ nextRunAt: nextRunAfter(now, row as Schedule, tz), updatedAt: now })
      .where(and(eq(reportSubscriptions.id, row.id), eq(reportSubscriptions.nextRunAt, row.nextRunAt), eq(reportSubscriptions.enabled, true)))
      .returning({ id: reportSubscriptions.id });
    if (!claimed.length) continue;
    let r: Outcome;
    try {
      r = await deliver(db, row, now);
    } catch (e) {
      r = { sent: false, error: (e as Error)?.message ?? "Unknown error" };
    }
    await record(db, row.id, now, r);
    if (r.sent && !r.error) sent++;
    else {
      failed++;
      log.warn("report_subscription.failed", { id: row.id, error: r.error });
    }
  }
  return { due: due.length, sent, failed };
}

/** "Send one now": the same email(s), covering the time frame as of now, without changing the schedule. */
export async function sendSubscriptionNow(db: Db, actor: Actor, id: string, now = new Date()) {
  const row = await mine(db, actor, id);
  const r: Outcome = await deliver(db, row, now).catch((e) => ({ sent: false, error: (e as Error)?.message ?? "Unknown error" }));
  await record(db, row.id, now, { ...r, stop: false });
  if (!r.sent) throw new AppError(r.error ?? "The email couldn't be sent.");
  return { recipients: row.recipients, warning: r.error };
}
