/**
 * Weekly schedules. A schedule is one facility × one week. Generating a week
 * turns the active staffing budget into SHIFTS (needs with N openings), in the
 * facility's local time. Assignments are separate rows, so budgeted need
 * and staffed coverage are never confused.
 */
import { compareShiftTemplates, shiftOrderKey } from "@/lib/shift-order";
import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { filledCountOf } from "./filled";
import {
  agencyBookings,
  approvalRequests,
  departments,
  employeeAvailability,
  employeeCredentials,
  employeeFacilityAuthorizations,
  employeePositions,
  employeePreferences,
  employees,
  facilities,
  notifications,
  organizations,
  overtimeRules,
  positions,
  schedules,
  shiftAssignments,
  shifts,
  shiftTemplates,
  staffingBudgetRequirements,
  staffingBudgetTemplates,
  units,
  users,
} from "@/db/schema";
import { addDaysStr, dayOfWeek, isDateStr, localDate, weekStartOf, zonedToUtc } from "@/lib/tz";
import { audit, type AuditContext } from "../audit";
import { AppError, NotFoundError } from "../errors";
import { paidHours } from "../facilities";
import { assertCan, can, type Actor } from "../rbac/access";
import { assignEmployee } from "./assignments";
import { agencyLabel } from "./agency-bookings";
import { weeklyHours, workweekFor } from "./hours";

export const WEEK_START_DAY = 0; // Sunday; schedule weeks match the default overtime workweek

async function facilityFor(db: Db, actor: Actor, facilityId: string) {
  const [f] = await db.select().from(facilities).where(and(eq(facilities.id, facilityId), eq(facilities.organizationId, actor.organizationId)));
  if (!f) throw new NotFoundError("Facility");
  return f;
}

export function normalizeWeek(date: string | undefined, timeZone: string): string {
  return weekStartOf(isDateStr(date) ? date : localDate(new Date(), timeZone), WEEK_START_DAY);
}

/** Creates the week's schedule and generates budgeted shifts. Safe to run repeatedly. */
export async function ensureWeek(db: Db, actor: Actor, ctx: AuditContext, facilityId: string, weekStart: string) {
  const f = await facilityFor(db, actor, facilityId);
  assertCan(actor, "schedules.manage", { facilityId });
  return generateWeek(db, ctx, f, weekStart, actor.userId);
}

/**
 * Schedules always exist (owner, 2026-12-22): nobody has to "create" a week. Every active building
 * with a staffing budget has its weeks made ahead of time (this week through the end of next
 * month, at least 8 weeks) by the background timer, and any current or future week someone opens
 * is made on the spot. Only MISSING weeks are made here; "Sync with budget" still updates
 * existing weeks after a budget change.
 */
export const AHEAD_MIN_WEEKS = 8;
export function weeksAhead(timeZone: string, now = new Date()): string[] {
  const first = weekStartOf(localDate(now, timeZone), WEEK_START_DAY);
  const today = localDate(now, timeZone);
  const [y, m] = today.split("-").map(Number);
  const endOfNextMonth = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
  const out: string[] = [];
  for (let w = first; out.length < AHEAD_MIN_WEEKS || w <= endOfNextMonth; w = addDaysStr(w, 7)) out.push(w);
  return out;
}

/** Makes any of these weeks that don't exist yet (system action; buildings without a budget are skipped). */
export async function ensureWeeksExist(db: Db, facilityId: string, weekStarts: string[], now = new Date()) {
  const [f] = await db.select().from(facilities).where(eq(facilities.id, facilityId));
  if (!f || !f.isActive) return 0;
  const thisWeek = weekStartOf(localDate(now, f.timezone), WEEK_START_DAY);
  const wanted = [...new Set(weekStarts)].filter((w) => isDateStr(w) && dayOfWeek(w) === WEEK_START_DAY && w >= thisWeek);
  if (!wanted.length) return 0;
  const [budget] = await db.select({ id: staffingBudgetTemplates.id }).from(staffingBudgetTemplates).where(and(eq(staffingBudgetTemplates.facilityId, facilityId), eq(staffingBudgetTemplates.isActive, true))).limit(1);
  if (!budget) return 0;
  const have = new Set((await db.select({ w: schedules.periodStart }).from(schedules).where(and(eq(schedules.facilityId, facilityId), isNull(schedules.departmentId), inArray(schedules.periodStart, wanted)))).map((r) => r.w));
  let made = 0;
  for (const w of wanted.filter((w) => !have.has(w))) {
    await generateWeek(db, { organizationId: f.organizationId, actorUserId: null, actorType: "system" }, f, w, null);
    made++;
  }
  return made;
}

/** Background: keeps every budgeted building's schedule made ahead (see weeksAhead). */
export async function keepSchedulesAhead(db: Db, now = new Date()) {
  const facs = await db.select({ id: facilities.id, tz: facilities.timezone }).from(facilities).where(eq(facilities.isActive, true));
  let made = 0;
  for (const f of facs) made += await ensureWeeksExist(db, f.id, weeksAhead(f.tz, now), now);
  return made;
}

async function generateWeek(db: Db, ctx: AuditContext, f: typeof facilities.$inferSelect, weekStart: string, userId: string | null) {
  const facilityId = f.id;
  const actor = { userId };
  if (!isDateStr(weekStart) || dayOfWeek(weekStart) !== WEEK_START_DAY) throw new AppError("Weeks start on Sunday.");
  const weekEnd = addDaysStr(weekStart, 6);
  const [existing] = await db.select().from(schedules).where(and(eq(schedules.facilityId, facilityId), isNull(schedules.departmentId), eq(schedules.periodStart, weekStart)));
  const schedule =
    existing ??
    (
      await db
        .insert(schedules)
        .values({ facilityId, periodStart: weekStart, periodEnd: weekEnd, createdBy: actor.userId, updatedBy: actor.userId })
        .onConflictDoNothing()
        .returning()
    )[0] ??
    (await db.select().from(schedules).where(and(eq(schedules.facilityId, facilityId), isNull(schedules.departmentId), eq(schedules.periodStart, weekStart))))[0];

  const templates = await db
    .select()
    .from(staffingBudgetTemplates)
    .where(and(eq(staffingBudgetTemplates.facilityId, facilityId), eq(staffingBudgetTemplates.isActive, true), lte(staffingBudgetTemplates.effectiveFrom, weekEnd), or(isNull(staffingBudgetTemplates.effectiveTo), gte(staffingBudgetTemplates.effectiveTo, weekStart))));
  const reqs = templates.length
    ? await db
        .select({ r: staffingBudgetRequirements, st: shiftTemplates })
        .from(staffingBudgetRequirements)
        .innerJoin(shiftTemplates, eq(shiftTemplates.id, staffingBudgetRequirements.shiftTemplateId))
        .where(inArray(staffingBudgetRequirements.templateId, templates.map((t) => t.id)))
    : [];

  let created = 0;
  let updated = 0;
  const flagged: string[] = [];
  await db.transaction(async (tx) => {
    for (let i = 0; i < 7; i++) {
      const date = addDaysStr(weekStart, i);
      const dow = dayOfWeek(date);
      // One budget per department per date: the most recently effective active template wins.
      const byDept = new Map<string, (typeof templates)[number]>();
      for (const t of templates.filter((t) => t.effectiveFrom <= date && (!t.effectiveTo || t.effectiveTo >= date))) {
        const k = t.departmentId ?? "";
        const cur = byDept.get(k);
        if (!cur || t.effectiveFrom > cur.effectiveFrom) byDept.set(k, t);
      }
      for (const t of byDept.values()) {
        for (const { r, st } of reqs.filter((x) => x.r.templateId === t.id && x.r.dayOfWeek === dow)) {
          const startsAt = zonedToUtc(date, st.startTime, f.timezone);
          const endDate = st.endTime <= st.startTime ? addDaysStr(date, 1) : date;
          const endsAt = zonedToUtc(endDate, st.endTime, f.timezone);
          const [existingShift] = await tx.select().from(shifts).where(and(eq(shifts.scheduleId, schedule.id), eq(shifts.budgetRequirementId, r.id), eq(shifts.workDate, date), eq(shifts.source, "budget")));
          if (!existingShift) {
            if (r.requiredCount === 0) continue;
            await tx.insert(shifts).values({
              scheduleId: schedule.id,
              facilityId,
              departmentId: t.departmentId,
              unitId: r.unitId,
              positionId: r.positionId,
              shiftTemplateId: st.id,
              workDate: date,
              startsAt,
              endsAt,
              paidHours: String(paidHours(st.startTime, st.endTime, st.unpaidBreakMinutes)),
              requiredCount: r.requiredCount,
              source: "budget",
              budgetRequirementId: r.id,
              createdBy: actor.userId,
            }).onConflictDoNothing();
            created++;
          } else if (existingShift.requiredCount !== r.requiredCount + existingShift.extraApproved) {
            // Openings approved above the budget stay; everything else follows the budget.
            const target = r.requiredCount + existingShift.extraApproved;
            const n = await filledCountOf(tx, existingShift.id);
            if (target >= n) {
              await tx.update(shifts).set({ requiredCount: target }).where(eq(shifts.id, existingShift.id));
              updated++;
            } else flagged.push(existingShift.id);
          }
        }
      }
    }
    if (!existing || created || updated) await audit(tx, ctx, { action: "schedule.generated", entityType: "schedule", entityId: schedule.id, facilityId, after: { weekStart, created, updated, flagged: flagged.length } });
  });
  return { schedule, created, updated, flagged };
}

/** The most a shift may hold without a new approval: its budgeted openings plus approved extras. */
export async function shiftCap(db: Db, s: { budgetRequirementId: string | null; extraApproved: number }) {
  let budget = 0;
  if (s.budgetRequirementId) {
    const [r] = await db.select({ n: staffingBudgetRequirements.requiredCount }).from(staffingBudgetRequirements).where(eq(staffingBudgetRequirements.id, s.budgetRequirementId));
    budget = r?.n ?? 0;
  }
  return { budget, cap: budget + s.extraApproved };
}

export class NeedsApprovalError extends AppError {
  constructor(message: string, public kind: "request" | "reason") {
    super(message, "NEEDS_APPROVAL", 409);
  }
}

/**
 * Owner rule (2026-12-08): nobody goes over a shift's staffing budget without an approval.
 * Up to the budget (e.g. restoring an opening that was removed) is always fine. Above it:
 * schedulers send a request ("Request one more"); people who approve extras (Regional
 * Directors, Corporate) must give a reason, and their decision is recorded as an approval.
 */
export async function adjustRequired(db: Db, actor: Actor, ctx: AuditContext, shiftId: string, delta: number, extra?: { reason: string; note?: string }) {
  const [s] = await db.select().from(shifts).where(eq(shifts.id, shiftId));
  if (!s) throw new NotFoundError("Shift");
  await facilityFor(db, actor, s.facilityId);
  assertCan(actor, "schedules.manage", { facilityId: s.facilityId, departmentId: s.departmentId ?? undefined });
  const n = await filledCountOf(db, shiftId);
  const next = s.requiredCount + delta;
  if (next < n) throw new AppError("Remove an assigned employee or agency booking first. Openings can't go below the number already filled.");
  if (next < 0 || next > 99) throw new AppError("That's outside the allowed range.");
  const { budget, cap } = await shiftCap(db, s);
  let extraApproved = s.extraApproved;
  let approval: { reason: string; note: string } | null = null;
  if (delta > 0 && next > cap) {
    if (!can(actor, "shifts.add_extra", { facilityId: s.facilityId }))
      throw new NeedsApprovalError(`This shift is at its staffing budget (${cap}). Adding another person needs approval: send a request.`, "request");
    if (!extra || !(extra.reason in EXTRA_REASON_KEYS)) throw new NeedsApprovalError("This goes over the staffing budget. Choose a reason so the approval is on record.", "reason");
    const note = (extra.note ?? "").trim();
    if (extra.reason === "other" && note.length < 5) throw new AppError("Please describe why this opening is needed (at least 5 characters).");
    approval = { reason: extra.reason, note };
    extraApproved = next - budget;
  } else if (delta < 0) {
    // Removing an approved extra opening uses up that approval.
    extraApproved = Math.max(0, Math.min(s.extraApproved, next - budget));
  }
  await db.transaction(async (tx) => {
    await tx.update(shifts).set({ requiredCount: next, extraApproved, updatedBy: actor.userId }).where(eq(shifts.id, shiftId));
    let requestId: string | null = null;
    if (approval) {
      const [row] = await tx
        .insert(approvalRequests)
        .values({ workflowType: "extra_shift", facilityId: s.facilityId, subjectType: "schedule", subjectId: s.scheduleId ?? s.id, requestedBy: actor.userId, status: "approved", decidedBy: actor.userId, decidedAt: new Date(), decisionReason: approval.note || null, payload: { scheduleId: s.scheduleId, shiftId: s.id, shiftTemplateId: s.shiftTemplateId, positionId: s.positionId, date: s.workDate, count: next - s.requiredCount, reason: approval.reason, note: approval.note } })
        .returning();
      requestId = row.id;
    }
    await audit(tx, ctx, {
      action: approval ? "shift.extra_opening_approved" : "shift.openings_changed",
      entityType: "shift",
      entityId: shiftId,
      facilityId: s.facilityId,
      before: { requiredCount: s.requiredCount, extraApproved: s.extraApproved },
      after: { requiredCount: next, extraApproved, budget, approvalRequestId: requestId },
      reason: approval ? [EXTRA_REASON_KEYS[approval.reason as keyof typeof EXTRA_REASON_KEYS], approval.note].filter(Boolean).join(": ") : null,
    });
  });
}

export const EXTRA_REASON_KEYS = { transport: "Transport", one_to_one: "1:1 patient", other: "Other" } as const;

export interface ManualShiftInput { scheduleId: string; shiftTemplateId: string; positionId: string; date: string; count: number; notes?: string }

/** Validates and inserts a shift outside the budget. No permission checks: callers check. */
export async function insertManualShift(db: Db, ctx: AuditContext, userId: string, input: ManualShiftInput, extraAudit: Record<string, unknown> = {}) {
  const [sch] = await db.select().from(schedules).where(eq(schedules.id, input.scheduleId));
  if (!sch) throw new NotFoundError("Schedule");
  const [f] = await db.select().from(facilities).where(eq(facilities.id, sch.facilityId));
  const [st] = await db.select().from(shiftTemplates).where(and(eq(shiftTemplates.id, input.shiftTemplateId), eq(shiftTemplates.facilityId, f.id)));
  if (!st) throw new AppError("Choose a shift.");
  const [pos] = await db.select().from(positions).where(and(eq(positions.id, input.positionId), eq(positions.organizationId, f.organizationId)));
  if (!pos) throw new AppError("Choose a job type.");
  if (input.date < sch.periodStart || input.date > sch.periodEnd) throw new AppError("That date isn't in this week.");
  if (!(input.count >= 1 && input.count <= 20)) throw new AppError("Choose between 1 and 20 openings.");
  const startsAt = zonedToUtc(input.date, st.startTime, f.timezone);
  const endsAt = zonedToUtc(st.endTime <= st.startTime ? addDaysStr(input.date, 1) : input.date, st.endTime, f.timezone);
  return db.transaction(async (tx) => {
    const [s] = await tx
      .insert(shifts)
      .values({ scheduleId: sch.id, facilityId: f.id, positionId: input.positionId, shiftTemplateId: st.id, workDate: input.date, startsAt, endsAt, paidHours: String(paidHours(st.startTime, st.endTime, st.unpaidBreakMinutes)), requiredCount: input.count, extraApproved: input.count, source: "manual", notes: input.notes ?? null, createdBy: userId })
      .returning();
    await audit(tx, ctx, { action: "shift.added", entityType: "shift", entityId: s.id, facilityId: f.id, after: { date: input.date, count: input.count, ...extraAudit } });
    return s;
  });
}

/** Adds a need that isn't in the budget. Only for people allowed to add extra shifts; others request one. */
export async function addManualShift(db: Db, actor: Actor, ctx: AuditContext, input: ManualShiftInput & { reason?: string; note?: string }) {
  const [sch] = await db.select().from(schedules).where(eq(schedules.id, input.scheduleId));
  if (!sch) throw new NotFoundError("Schedule");
  const f = await facilityFor(db, actor, sch.facilityId);
  if (!can(actor, "shifts.add_extra", { facilityId: f.id })) throw new AppError("Shifts beyond the staffing budget need approval. Use “Request an extra shift”.", "FORBIDDEN", 403);
  if (!input.reason || !(input.reason in EXTRA_REASON_KEYS)) throw new AppError("Choose a reason for this extra shift so the approval is on record.");
  const note = (input.note ?? "").trim();
  if (input.reason === "other" && note.length < 5) throw new AppError("Please describe why this shift is needed (at least 5 characters).");
  const shift = await insertManualShift(db, ctx, actor.userId, { ...input, notes: [EXTRA_REASON_KEYS[input.reason as keyof typeof EXTRA_REASON_KEYS], note].filter(Boolean).join(": ") }, { selfApproved: true, reason: input.reason });
  // Recorded as an approval the approver gave themselves, so every extra has a reason on file.
  await db.insert(approvalRequests).values({ workflowType: "extra_shift", facilityId: f.id, subjectType: "schedule", subjectId: sch.id, requestedBy: actor.userId, status: "approved", decidedBy: actor.userId, decidedAt: new Date(), decisionReason: note || null, payload: { scheduleId: sch.id, shiftTemplateId: input.shiftTemplateId, positionId: input.positionId, date: input.date, count: input.count, reason: input.reason, note, createdShiftId: shift.id } });
  return shift;
}

/**
 * Copies assignments from one week into another, matching by shift, position,
 * unit and day. Every copied assignment goes through the rules engine;
 * anything that isn't cleanly allowed is skipped and reported.
 */
export async function copyWeek(db: Db, actor: Actor, ctx: AuditContext, facilityId: string, fromWeek: string, toWeek: string) {
  const from = await ensureWeek(db, actor, ctx, facilityId, fromWeek);
  const to = await ensureWeek(db, actor, ctx, facilityId, toWeek);
  const offsetDays = Math.round((Date.parse(toWeek) - Date.parse(fromWeek)) / 86_400_000);
  const src = await db
    .select({ a: shiftAssignments, s: shifts })
    .from(shiftAssignments)
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .where(and(eq(shifts.scheduleId, from.schedule.id), eq(shiftAssignments.status, "assigned")));
  const targets = await db.select().from(shifts).where(and(eq(shifts.scheduleId, to.schedule.id), eq(shifts.status, "active")));
  let copied = 0;
  const skipped: string[] = [];
  for (const { a, s } of src) {
    const date = addDaysStr(s.workDate, offsetDays);
    const t = targets.find((x) => x.workDate === date && x.positionId === s.positionId && x.shiftTemplateId === s.shiftTemplateId && (x.unitId ?? null) === (s.unitId ?? null) && (x.departmentId ?? null) === (s.departmentId ?? null));
    if (!t) {
      skipped.push(`${date}: no matching shift`);
      continue;
    }
    const r = await assignEmployee(db, actor, ctx, { shiftId: t.id, employeeId: a.employeeId, via: "auto" }).catch((e: Error) => ({ status: "blocked" as const, message: e.message }));
    if (r.status === "assigned") copied++;
    else skipped.push(r.message);
  }
  await audit(db, ctx, { action: "schedule.copied", entityType: "schedule", entityId: to.schedule.id, facilityId, after: { fromWeek, toWeek, copied, skipped: skipped.length } });
  return { copied, skipped };
}

export async function publishWeek(db: Db, actor: Actor, ctx: AuditContext, scheduleId: string) {
  const [sch] = await db.select().from(schedules).where(eq(schedules.id, scheduleId));
  if (!sch) throw new NotFoundError("Schedule");
  await facilityFor(db, actor, sch.facilityId);
  assertCan(actor, "schedules.publish", { facilityId: sch.facilityId });
  return publishSchedules(db, actor, ctx, [sch], `Your shifts for the week of ${sch.periodStart} have been published.`);
}

/** Publishes schedules and tells each scheduled employee once (not once per week). */
async function publishSchedules(db: Db, actor: Actor, ctx: AuditContext, list: (typeof schedules.$inferSelect)[], body: string, title = "Your schedule is ready") {
  const ids = list.map((s) => s.id);
  if (!ids.length) return { notified: 0 };
  const assigned = await db
    .selectDistinct({ employeeId: shiftAssignments.employeeId })
    .from(shiftAssignments)
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .where(and(inArray(shifts.scheduleId, ids), eq(shiftAssignments.status, "assigned")));
  const linked = assigned.length ? await db.select({ id: users.id, employeeId: users.employeeId }).from(users).where(and(eq(users.organizationId, actor.organizationId), inArray(users.employeeId, assigned.map((a) => a.employeeId)))) : [];
  await db.transaction(async (tx) => {
    await tx.update(schedules).set({ status: "published", publishedAt: new Date(), publishedBy: actor.userId }).where(inArray(schedules.id, ids));
    if (linked.length) {
      await tx.insert(notifications).values(linked.map((u) => ({ organizationId: actor.organizationId, userId: u.id, employeeId: u.employeeId, category: "schedule_published", title, body })));
    }
    for (const sch of list) await audit(tx, ctx, { action: "schedule.published", entityType: "schedule", entityId: sch.id, facilityId: sch.facilityId, after: { employeesNotified: linked.length, batch: list.length > 1 ? list.length : undefined } });
  });
  return { notified: linked.length };
}

/* ------------------------------------------------------------- months */

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonthStr = (m: string | undefined): m is string => !!m && MONTH_RE.test(m);

export function normalizeMonth(month: string | undefined, timeZone: string): string {
  return isMonthStr(month) ? month : localDate(new Date(), timeZone).slice(0, 7);
}

export function monthBounds(month: string) {
  const [y, m] = month.split("-").map(Number);
  const first = `${month}-01`;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = `${month}-${String(days).padStart(2, "0")}`;
  return { first, last, days };
}

export const shiftMonth = (month: string, delta: number) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

export const monthLabel = (month: string) => new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T12:00:00Z`));

/** Schedule weeks (Sunday starts) that include at least one day of the month. */
export function monthWeeks(month: string): string[] {
  const { first, last } = monthBounds(month);
  const out: string[] = [];
  for (let w = weekStartOf(first, WEEK_START_DAY); w <= last; w = addDaysStr(w, 7)) out.push(w);
  return out;
}

/** Creates (or brings up to date with the budget) every week touching the month. */
export async function ensureMonth(db: Db, actor: Actor, ctx: AuditContext, facilityId: string, month: string) {
  if (!isMonthStr(month)) throw new AppError("Choose a month.");
  let created = 0;
  for (const w of monthWeeks(month)) created += (await ensureWeek(db, actor, ctx, facilityId, w)).created;
  return { created, weeks: monthWeeks(month).length };
}

/** Publishes every week touching the month; each scheduled employee gets ONE "your schedule is ready" message. */
export async function publishMonth(db: Db, actor: Actor, ctx: AuditContext, facilityId: string, month: string) {
  if (!isMonthStr(month)) throw new AppError("Choose a month.");
  await facilityFor(db, actor, facilityId);
  assertCan(actor, "schedules.publish", { facilityId });
  const list = await db.select().from(schedules).where(and(eq(schedules.facilityId, facilityId), isNull(schedules.departmentId), inArray(schedules.periodStart, monthWeeks(month))));
  if (!list.length) throw new AppError("There's no schedule for this month.");
  const label = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(`${month}-01T12:00:00Z`));
  const r = await publishSchedules(db, actor, ctx, list, `Your shifts for ${label} have been published.`, `Your ${label} schedule is ready`);
  return { ...r, weeks: list.length, missing: monthWeeks(month).length - list.length };
}

export interface MonthShift {
  code: string;
  name: string;
  start: string;
  required: number;
  people: string[];
}

/** Month at a glance for one job type: per day, each shift with who's on it and what's open. */
export async function monthView(db: Db, actor: Actor, facilityId: string, month: string, positionId?: string) {
  const f = await facilityFor(db, actor, facilityId);
  assertCan(actor, "schedules.view", { facilityId });
  const { first, last } = monthBounds(month);
  const weeks = monthWeeks(month);
  const gridStart = weeks[0];
  const gridEnd = addDaysStr(weeks[weeks.length - 1], 6);
  const days: string[] = [];
  for (let d = gridStart; d <= gridEnd; d = addDaysStr(d, 1)) days.push(d);
  const scheds = await db.select().from(schedules).where(and(eq(schedules.facilityId, facilityId), isNull(schedules.departmentId), inArray(schedules.periodStart, weeks)));
  const templates = (await db.select().from(shiftTemplates).where(eq(shiftTemplates.facilityId, facilityId))).sort(compareShiftTemplates);
  const conds = [eq(shifts.facilityId, facilityId), eq(shifts.status, "active"), gte(shifts.workDate, gridStart), lte(shifts.workDate, gridEnd)];
  if (scheds.length) conds.push(inArray(shifts.scheduleId, scheds.map((s) => s.id)));
  if (positionId) conds.push(eq(shifts.positionId, positionId));
  const shiftRows = scheds.length ? await db.select().from(shifts).where(and(...conds)) : [];
  const assigns = shiftRows.length
    ? await db
        .select({ shiftId: shiftAssignments.shiftId, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName })
        .from(shiftAssignments)
        .innerJoin(employees, eq(employees.id, shiftAssignments.employeeId))
        .where(and(inArray(shiftAssignments.shiftId, shiftRows.map((s) => s.id)), eq(shiftAssignments.status, "assigned")))
    : [];
  const agencyRows = shiftRows.length ? await db.select({ shiftId: agencyBookings.shiftId, kind: agencyBookings.kind, agency: agencyBookings.agency, workerName: agencyBookings.workerName }).from(agencyBookings).where(and(inArray(agencyBookings.shiftId, shiftRows.map((s) => s.id)), eq(agencyBookings.status, "booked"))) : [];
  const byDay = new Map<string, Map<string, MonthShift & { sort: number }>>();
  for (const s of shiftRows) {
    const t = templates.find((x) => x.id === s.shiftTemplateId);
    const key = t?.id ?? "other";
    const day = byDay.get(s.workDate) ?? new Map();
    byDay.set(s.workDate, day);
    const e = day.get(key) ?? { code: t?.code ?? "—", name: t?.name ?? "Shift", start: t?.startTime ?? "", required: 0, people: [], sort: t ? shiftOrderKey(t) : 1e12 };
    e.required += s.requiredCount;
    for (const a of assigns) if (a.shiftId === s.id) e.people.push(`${a.preferred ?? a.first} ${a.last.slice(0, 1)}.`);
    for (const b of agencyRows) if (b.shiftId === s.id) e.people.push(agencyLabel(b));
    day.set(key, e);
  }
  const cells = days.map((d) => ({
    date: d,
    inMonth: d >= first && d <= last,
    shifts: [...(byDay.get(d)?.values() ?? [])].sort((a, b) => a.sort - b.sort).map(({ sort: _s, ...x }) => ({ ...x, people: x.people.sort((a, b) => a.localeCompare(b)) })),
  }));
  let required = 0;
  let filled = 0;
  for (const c of cells) if (c.inMonth) for (const s of c.shifts) { required += s.required; filled += Math.min(s.people.length, s.required); }
  return {
    facility: f,
    days: cells,
    weeks: weeks.map((w) => {
      const sch = scheds.find((s) => s.periodStart === w);
      return { weekStart: w, status: sch ? sch.status : null };
    }),
    totals: { required, filled, open: Math.max(0, required - filled) },
  };
}

/* ------------------------------------------------------------- week view */

export interface CellAssignment {
  assignmentId: string;
  employeeId: string;
  name: string;
  outcome: string;
  warnings: string[];
}
export interface Cell {
  shiftId: string;
  required: number;
  assigned: CellAssignment[];
  /** Agency staff booked into this shift (each fills one opening). */
  agency: { bookingId: string; label: string; agency: string; kind: "agency" | "staff" }[];
  source: string;
  notes: string | null;
}

/** Job types scheduled at a facility: those with staffing numbers in an active budget, or shifts in this week. */
export async function scheduledPositionIds(db: Db, facilityId: string, scheduleId?: string): Promise<Set<string>> {
  const budgeted = await db
    .selectDistinct({ id: staffingBudgetRequirements.positionId })
    .from(staffingBudgetRequirements)
    .innerJoin(staffingBudgetTemplates, eq(staffingBudgetTemplates.id, staffingBudgetRequirements.templateId))
    .where(and(eq(staffingBudgetTemplates.facilityId, facilityId), eq(staffingBudgetTemplates.isActive, true), sql`${staffingBudgetRequirements.requiredCount} > 0`));
  const week = scheduleId ? await db.selectDistinct({ id: shifts.positionId }).from(shifts).where(and(eq(shifts.scheduleId, scheduleId), eq(shifts.status, "active"))) : [];
  return new Set([...budgeted, ...week].map((r) => r.id));
}

/** The job-type tabs for a facility's week, in classification order. */
export async function scheduleTabs(db: Db, actor: Actor, facilityId: string, weekStart: string) {
  assertCan(actor, "schedules.view", { facilityId });
  const [schedule] = await db.select({ id: schedules.id }).from(schedules).where(and(eq(schedules.facilityId, facilityId), isNull(schedules.departmentId), eq(schedules.periodStart, weekStart)));
  const ids = await scheduledPositionIds(db, facilityId, schedule?.id);
  if (!ids.size) return [];
  return db.select({ id: positions.id, code: positions.code, name: positions.name }).from(positions).where(and(eq(positions.organizationId, actor.organizationId), inArray(positions.id, [...ids]))).orderBy(asc(positions.sortOrder), asc(positions.name));
}

export async function weekView(db: Db, actor: Actor, facilityId: string, weekStart: string, filters: { departmentId?: string; positionId?: string } = {}) {
  const f = await facilityFor(db, actor, facilityId);
  assertCan(actor, "schedules.view", { facilityId });
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDaysStr(weekStart, i));
  const [schedule] = await db.select().from(schedules).where(and(eq(schedules.facilityId, facilityId), isNull(schedules.departmentId), eq(schedules.periodStart, weekStart)));
  const templates = (await db.select().from(shiftTemplates).where(eq(shiftTemplates.facilityId, facilityId))).sort(compareShiftTemplates);
  const [depts, unitRows, posRows] = await Promise.all([
    db.select().from(departments).where(eq(departments.facilityId, facilityId)).orderBy(asc(departments.sortOrder)),
    db.select().from(units).where(eq(units.facilityId, facilityId)),
    db.select().from(positions).where(eq(positions.organizationId, actor.organizationId)).orderBy(asc(positions.sortOrder)),
  ]);
  const scheduledIds = await scheduledPositionIds(db, facilityId, schedule?.id);
  const scheduledPositions = posRows.filter((p) => scheduledIds.has(p.id));
  if (!schedule) return { facility: f, schedule: null, days, rows: [], templates, departments: depts, positions: posRows, scheduledPositions, totals: { required: 0, filled: 0, open: 0 } };

  const conds = [eq(shifts.scheduleId, schedule.id), eq(shifts.status, "active")];
  if (filters.departmentId) conds.push(eq(shifts.departmentId, filters.departmentId));
  if (filters.positionId) conds.push(eq(shifts.positionId, filters.positionId));
  const shiftRows = await db.select().from(shifts).where(and(...conds));
  const assigns = shiftRows.length
    ? await db
        .select({ a: shiftAssignments, first: employees.firstName, last: employees.lastName, preferred: employees.preferredName })
        .from(shiftAssignments)
        .innerJoin(employees, eq(employees.id, shiftAssignments.employeeId))
        .where(and(inArray(shiftAssignments.shiftId, shiftRows.map((s) => s.id)), eq(shiftAssignments.status, "assigned")))
    : [];

  const agencyRows = shiftRows.length ? await db.select().from(agencyBookings).where(and(inArray(agencyBookings.shiftId, shiftRows.map((s) => s.id)), eq(agencyBookings.status, "booked"))) : [];
  type Row = { key: string; shiftTemplate: (typeof templates)[number] | undefined; position: (typeof posRows)[number]; unitName: string | null; cells: (Cell[] | null)[] };
  const rows = new Map<string, Row>();
  for (const s of shiftRows) {
    const key = `${s.shiftTemplateId}|${s.positionId}|${s.unitId ?? ""}`;
    let row = rows.get(key);
    if (!row) {
      row = { key, shiftTemplate: templates.find((t) => t.id === s.shiftTemplateId), position: posRows.find((p) => p.id === s.positionId)!, unitName: unitRows.find((u) => u.id === s.unitId)?.name ?? null, cells: days.map(() => null) };
      rows.set(key, row);
    }
    const i = days.indexOf(s.workDate);
    if (i < 0) continue;
    (row.cells[i] ??= []).push({
      shiftId: s.id,
      required: s.requiredCount,
      source: s.source,
      notes: s.notes,
      agency: agencyRows.filter((b) => b.shiftId === s.id).map((b) => ({ bookingId: b.id, label: b.workerName ?? "Agency", agency: b.agency, kind: b.kind === "staff" ? ("staff" as const) : ("agency" as const) })),
      assigned: assigns
        .filter((x) => x.a.shiftId === s.id)
        .map((x) => {
          const ev = x.a.ruleEvaluation as { outcome?: string; results?: { outcome: string; message: string }[] } | null;
          return { assignmentId: x.a.id, employeeId: x.a.employeeId, name: `${x.preferred ?? x.first} ${x.last}`, outcome: ev?.outcome ?? "ok", warnings: (ev?.results ?? []).filter((r) => r.outcome !== "hard_block").map((r) => r.message) };
        }),
    });
  }
  const sorted = [...rows.values()].sort((a, b) => (a.shiftTemplate ? shiftOrderKey(a.shiftTemplate) : 1e12) - (b.shiftTemplate ? shiftOrderKey(b.shiftTemplate) : 1e12) || a.position.sortOrder - b.position.sortOrder || (a.unitName ?? "").localeCompare(b.unitName ?? ""));
  const required = shiftRows.reduce((n, s) => n + s.requiredCount, 0);
  const filled = assigns.length + agencyRows.length;
  return { facility: f, schedule, days, rows: sorted, templates, departments: depts, positions: posRows, scheduledPositions, totals: { required, filled, open: Math.max(0, required - filled) } };
}

/** Staff the scheduler can place at this facility, with this week's hours across all facilities. */
export async function schedulingRoster(db: Db, actor: Actor, facilityId: string, weekStart: string, now = new Date()) {
  await facilityFor(db, actor, facilityId);
  assertCan(actor, "schedules.view", { facilityId });
  const authorizedIds = (await db.select({ id: employeeFacilityAuthorizations.employeeId }).from(employeeFacilityAuthorizations).where(and(eq(employeeFacilityAuthorizations.facilityId, facilityId), isNull(employeeFacilityAuthorizations.revokedAt)))).map((r) => r.id);
  const emps = await db
    .select()
    .from(employees)
    .where(and(eq(employees.organizationId, actor.organizationId), inArray(employees.employmentStatus, ["active", "leave"]), authorizedIds.length ? or(eq(employees.homeFacilityId, facilityId), inArray(employees.id, authorizedIds)) : eq(employees.homeFacilityId, facilityId)))
    .orderBy(asc(employees.lastName), asc(employees.firstName));
  const ids = emps.map((e) => e.id);
  const [org] = await db.select().from(organizations).where(eq(organizations.id, actor.organizationId));
  const [ot] = await db.select().from(overtimeRules).where(and(eq(overtimeRules.organizationId, actor.organizationId), isNull(overtimeRules.facilityId), eq(overtimeRules.isActive, true)));
  const week = workweekFor(zonedToUtc(addDaysStr(weekStart, 1), "12:00", org.defaultTimezone), org.defaultTimezone, ot?.workweekStartDay ?? 0);
  const [hours, pos, creds, unavailable, prefs] = await Promise.all([
    weeklyHours(db, ids, week, now),
    ids.length ? db.select({ employeeId: employeePositions.employeeId, positionId: employeePositions.positionId, code: positions.code, isPrimary: employeePositions.isPrimary }).from(employeePositions).innerJoin(positions, eq(positions.id, employeePositions.positionId)).where(inArray(employeePositions.employeeId, ids)) : [],
    ids.length ? db.select({ employeeId: employeeCredentials.employeeId, status: employeeCredentials.status, expiresOn: employeeCredentials.expiresOn }).from(employeeCredentials).where(inArray(employeeCredentials.employeeId, ids)) : [],
    ids.length ? db.select().from(employeeAvailability).where(and(inArray(employeeAvailability.employeeId, ids), eq(employeeAvailability.kind, "unavailable"))) : [],
    ids.length ? db.select().from(employeePreferences).where(inArray(employeePreferences.employeeId, ids)) : [],
  ]);
  const fillsRows = pos.length ? await db.select({ id: positions.id, alsoFills: positions.alsoFills }).from(positions).where(inArray(positions.id, [...new Set(pos.map((p) => p.positionId))])) : [];
  const alsoFills = new Map(fillsRows.map((r) => [r.id, r.alsoFills ?? []]));
  const today = localDate(now, org.defaultTimezone);
  const threshold = ot?.weeklyThresholdHours ? Number(ot.weeklyThresholdHours) : 40;
  return emps.map((e) => {
    const h = hours.get(e.id)!;
    const myCreds = creds.filter((c) => c.employeeId === e.id);
    const days = [0, 1, 2, 3, 4, 5, 6];
    return {
      id: e.id,
      name: `${e.preferredName ?? e.firstName} ${e.lastName}`,
      employmentType: e.employmentType,
      status: e.employmentStatus,
      isPool: e.isRegionalPool,
      isHome: e.homeFacilityId === facilityId,
      positions: pos.filter((p) => p.employeeId === e.id).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map((p) => ({ id: p.positionId, code: p.code })),
      /** Every job type this person can fill, including ones their job type "also fills". */
      canFill: [...new Set(pos.filter((p) => p.employeeId === e.id).flatMap((p) => [p.positionId, ...(alsoFills.get(p.positionId) ?? [])]))],
      credentialIssue: myCreds.some((c) => c.status !== "verified" || (c.expiresOn && c.expiresOn < today)),
      hours: { scheduled: h.scheduled, actual: h.actual, projected: h.projected, otherFacilities: Object.entries(h.byFacility).filter(([fid]) => fid !== facilityId).reduce((n, [, v]) => n + v.scheduled, 0) },
      overtimeRisk: (h.projected > threshold ? "over" : h.projected >= threshold - 8 ? "near" : null) as "over" | "near" | null,
      unavailableDays: days.filter((d) => unavailable.some((u) => u.employeeId === e.id && u.dayOfWeek === d)),
      maxWeeklyHours: prefs.find((p) => p.employeeId === e.id)?.maxWeeklyHours ?? null,
    };
  });
}

export function canManageSchedule(actor: Actor, facilityId: string) {
  return can(actor, "schedules.manage", { facilityId });
}

