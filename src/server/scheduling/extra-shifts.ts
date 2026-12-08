/**
 * Extra-shift requests (owner rule, 2026-11-30): schedulers fill the shifts in
 * the staffing budget. Anything beyond it (transport, a 1:1, ...) is REQUESTED
 * and approved by someone with `shifts.add_extra` (by default Regional
 * Directors and Corporate Admins). Approving creates the shift.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { approvalRequests, facilities, positions, schedules, shifts, shiftTemplates, users } from "@/db/schema";
import { audit, type AuditContext } from "../audit";
import { AppError, NotFoundError } from "../errors";
import { notify, usersWithPermission } from "../notifications";
import { assertCan, can, type Actor } from "../rbac/access";
import { insertManualShift, type ManualShiftInput } from "./schedules";

export const EXTRA_REASONS = { transport: "Transport", one_to_one: "1:1 patient", other: "Other" } as const;
export type ExtraReason = keyof typeof EXTRA_REASONS;

interface ExtraPayload extends ManualShiftInput {
  reason: ExtraReason;
  note: string;
  /** Set when asking for more people on an existing shift (instead of a new shift). */
  shiftId?: string;
}

/** A scheduler asks for more people on a shift that is already at its staffing budget. */
export async function requestExtraOpening(db: Db, actor: Actor, ctx: AuditContext, input: { shiftId: string; count: number; reason: string; note?: string }) {
  const [s] = await db.select().from(shifts).where(eq(shifts.id, input.shiftId));
  if (!s || !s.shiftTemplateId || !s.scheduleId) throw new NotFoundError("Shift");
  return requestExtraShift(db, actor, ctx, { scheduleId: s.scheduleId, shiftTemplateId: s.shiftTemplateId, positionId: s.positionId, date: s.workDate, count: input.count, reason: input.reason, note: input.note, shiftId: s.id });
}

export async function requestExtraShift(db: Db, actor: Actor, ctx: AuditContext, input: ManualShiftInput & { reason: string; note?: string; shiftId?: string }) {
  const [sch] = await db.select({ s: schedules, f: facilities }).from(schedules).innerJoin(facilities, eq(facilities.id, schedules.facilityId)).where(eq(schedules.id, input.scheduleId));
  if (!sch || sch.f.organizationId !== actor.organizationId) throw new NotFoundError("Schedule");
  assertCan(actor, "schedules.manage", { facilityId: sch.f.id });
  if (!(input.reason in EXTRA_REASONS)) throw new AppError("Choose a reason.");
  const note = (input.note ?? "").trim();
  if (input.reason === "other" && note.length < 5) throw new AppError("Please describe why this shift is needed (at least 5 characters).");
  if (!(input.count >= 1 && input.count <= 20)) throw new AppError("Choose between 1 and 20 openings.");
  if (input.date < sch.s.periodStart || input.date > sch.s.periodEnd) throw new AppError("That date isn't in this week.");
  const [st] = await db.select().from(shiftTemplates).where(and(eq(shiftTemplates.id, input.shiftTemplateId), eq(shiftTemplates.facilityId, sch.f.id)));
  const [pos] = await db.select().from(positions).where(and(eq(positions.id, input.positionId), eq(positions.organizationId, actor.organizationId)));
  if (!st || !pos) throw new AppError("Choose a shift and job type.");
  if (input.shiftId) {
    const [s] = await db.select().from(shifts).where(and(eq(shifts.id, input.shiftId), eq(shifts.scheduleId, sch.s.id)));
    if (!s || s.status !== "active") throw new NotFoundError("Shift");
    const [dup] = await db.select({ id: approvalRequests.id }).from(approvalRequests).where(and(eq(approvalRequests.workflowType, "extra_shift"), eq(approvalRequests.status, "pending"), eq(approvalRequests.subjectId, sch.s.id), sql`${approvalRequests.payload}->>'shiftId' = ${s.id}`));
    if (dup) throw new AppError("There's already a request waiting for this shift.");
  }
  const payload: ExtraPayload = { scheduleId: input.scheduleId, shiftTemplateId: st.id, positionId: pos.id, date: input.date, count: input.count, reason: input.reason as ExtraReason, note, ...(input.shiftId ? { shiftId: input.shiftId } : {}) };
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(approvalRequests)
      .values({ workflowType: "extra_shift", facilityId: sch.f.id, subjectType: "schedule", subjectId: sch.s.id, requestedBy: actor.userId, payload })
      .returning();
    await audit(tx, ctx, { action: "extra_shift.requested", entityType: "approval_request", entityId: row.id, facilityId: sch.f.id, after: payload, reason: note || EXTRA_REASONS[payload.reason] });
    const approvers = (await usersWithPermission(tx, actor.organizationId, "shifts.add_extra", sch.f.id)).filter((id) => id !== actor.userId);
    await notify(tx, {
      organizationId: actor.organizationId,
      userIds: approvers,
      category: "extra_shift_request",
      title: `Extra shift requested at ${sch.f.name}`,
      body: `${actor.displayName} asked for ${input.count} ${input.shiftId ? "more" : "extra"} ${pos.code} (${st.name}, ${input.date}): ${EXTRA_REASONS[payload.reason]}${note ? `: ${note}` : ""}.`,
      data: { approvalRequestId: row.id, facilityId: sch.f.id },
    });
    return row;
  });
}

export async function decideExtraShift(db: Db, actor: Actor, ctx: AuditContext, requestId: string, approve: boolean, reason = "") {
  const [req] = await db.select().from(approvalRequests).where(and(eq(approvalRequests.id, requestId), eq(approvalRequests.workflowType, "extra_shift")));
  if (!req || !req.facilityId) throw new NotFoundError("Request");
  const [f] = await db.select().from(facilities).where(eq(facilities.id, req.facilityId));
  if (!f || f.organizationId !== actor.organizationId) throw new NotFoundError("Request");
  assertCan(actor, "shifts.add_extra", { facilityId: req.facilityId });
  if (req.status !== "pending") throw new AppError("This request was already decided.");
  if (!approve && reason.trim().length < 3) throw new AppError("Please say briefly why you're declining.");
  const p = req.payload as ExtraPayload;
  // Claim the request first so two approvers can't both create the shift.
  const [claimed] = await db
    .update(approvalRequests)
    .set({ status: approve ? "approved" : "rejected", decidedBy: actor.userId, decidedAt: new Date(), decisionReason: reason.trim() || null })
    .where(and(eq(approvalRequests.id, requestId), eq(approvalRequests.status, "pending")))
    .returning();
  if (!claimed) throw new AppError("This request was already decided.");
  let shiftId: string | null = null;
  if (approve) {
    try {
      if (p.shiftId) {
        // More people on an existing shift: raise its openings and record them as approved extras.
        const [s] = await db.select().from(shifts).where(eq(shifts.id, p.shiftId));
        if (!s || s.status !== "active") throw new AppError("That shift no longer exists. Ask for a new extra shift instead.");
        await db.transaction(async (tx) => {
          await tx.update(shifts).set({ requiredCount: sql`${shifts.requiredCount} + ${p.count}`, extraApproved: sql`${shifts.extraApproved} + ${p.count}`, updatedBy: actor.userId }).where(eq(shifts.id, s.id));
          await audit(tx, ctx, { action: "shift.extra_opening_approved", entityType: "shift", entityId: s.id, facilityId: s.facilityId, before: { requiredCount: s.requiredCount, extraApproved: s.extraApproved }, after: { requiredCount: s.requiredCount + p.count, extraApproved: s.extraApproved + p.count, approvalRequestId: requestId }, reason: [EXTRA_REASONS[p.reason], p.note].filter(Boolean).join(": ") });
        });
        shiftId = s.id;
      } else {
        const s = await insertManualShift(db, ctx, actor.userId, { ...p, notes: [EXTRA_REASONS[p.reason], p.note].filter(Boolean).join(": ") }, { approvalRequestId: requestId });
        shiftId = s.id;
      }
    } catch (e) {
      await db.update(approvalRequests).set({ status: "pending", decidedBy: null, decidedAt: null, decisionReason: null }).where(eq(approvalRequests.id, requestId));
      throw e;
    }
  }
  await audit(db, ctx, { action: approve ? "extra_shift.approved" : "extra_shift.declined", entityType: "approval_request", entityId: requestId, facilityId: req.facilityId, after: { shiftId }, reason: reason.trim() || null });
  if (req.requestedBy && req.requestedBy !== actor.userId)
    await notify(db, {
      organizationId: actor.organizationId,
      userIds: [req.requestedBy],
      category: "extra_shift_decided",
      title: approve ? "Extra shift approved" : "Extra shift declined",
      body: approve ? (p.shiftId ? `Your request for ${p.count} more on ${p.date} at ${f.name} was approved. The opening is on the schedule now.` : `Your extra shift request for ${p.date} at ${f.name} was approved. It's on the schedule now.`) : `Your extra shift request for ${p.date} at ${f.name} was declined${reason.trim() ? `: ${reason.trim()}` : "."}`,
      data: { approvalRequestId: requestId, facilityId: f.id },
    });
  return { approved: approve, shiftId };
}

/** Pending (and recently decided) extra-shift requests for a facility's week. */
export async function extraShiftRequests(db: Db, actor: Actor, facilityId: string, scheduleId?: string) {
  if (!can(actor, "schedules.view", { facilityId })) return [];
  const rows = await db
    .select({ r: approvalRequests, requester: users.displayName })
    .from(approvalRequests)
    .leftJoin(users, eq(users.id, approvalRequests.requestedBy))
    .where(and(eq(approvalRequests.workflowType, "extra_shift"), eq(approvalRequests.facilityId, facilityId), scheduleId ? eq(approvalRequests.subjectId, scheduleId) : eq(approvalRequests.status, "pending")))
    .orderBy(desc(approvalRequests.createdAt));
  const p = (x: typeof rows[number]) => x.r.payload as ExtraPayload;
  const stIds = [...new Set(rows.map((x) => p(x).shiftTemplateId))];
  const posIds = [...new Set(rows.map((x) => p(x).positionId))];
  const [sts, poss] = await Promise.all([
    stIds.length ? db.select().from(shiftTemplates).where(inArray(shiftTemplates.id, stIds)) : [],
    posIds.length ? db.select().from(positions).where(inArray(positions.id, posIds)) : [],
  ]);
  return rows
    .filter((x) => x.r.status === "pending" || (x.r.decidedAt && Date.now() - x.r.decidedAt.getTime() < 7 * 86_400_000))
    .map((x) => ({
      id: x.r.id,
      status: x.r.status,
      date: p(x).date,
      count: p(x).count,
      shift: sts.find((s) => s.id === p(x).shiftTemplateId)?.name ?? "Shift",
      position: poss.find((q) => q.id === p(x).positionId)?.code ?? "?",
      reason: EXTRA_REASONS[p(x).reason] ?? "Other",
      moreOnShift: !!p(x).shiftId,
      selfApproved: x.r.status === "approved" && x.r.decidedBy === x.r.requestedBy,
      note: p(x).note,
      requestedBy: x.requester ?? "",
      decisionReason: x.r.decisionReason,
    }));
}
