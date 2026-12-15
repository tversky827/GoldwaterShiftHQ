/**
 * Bulk "invite to the app" for one building.
 *
 * 1. Preview: every active employee whose home building it is (optionally only the job
 *    types the building schedules, e.g. CNAs and nurses), sorted into "ready" and the
 *    reasons the rest can't be invited (already joined, no email in Paycor, an email two
 *    people share, ...).
 * 2. Queue: creates each person's login (status "invited", linked to their Paycor
 *    employee record, Employee role) and one row in invite_queue.
 * 3. Send: the background sender emails the queue a few at a time (about 25 a minute,
 *    under Microsoft 365's 30-a-minute limit). The one-time link is made at send time.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db";
import { employeePositions, employees, facilities, inviteQueue, positions, roles, users } from "@/db/schema";
import { audit, type AuditContext } from "./audit";
import { createInvitation } from "./auth/service";
import { AppError, NotFoundError } from "./errors";
import { log } from "./log";
import { assertCan, can, type Actor } from "./rbac/access";
import { scheduledPositionIds } from "./scheduling/schedules";
import { linkEmployeeLoginTx, sendInvitationEmail } from "./users";

export type BulkInviteScope = "scheduled" | "all";
export type BulkInviteGroup = "ready" | "pending" | "sending" | "joined" | "no_email" | "shared_email" | "email_in_use" | "disabled";

export const GROUP_LABELS: Record<BulkInviteGroup, { title: string; help: string }> = {
  ready: { title: "Ready to invite", help: "Active, with an email address in Paycor and no Shift HQ login yet." },
  pending: { title: "Invited, hasn't joined yet", help: "They have an invitation but haven't created a password. You can send them a fresh link." },
  sending: { title: "Invitation on its way", help: "Already in the sending queue." },
  joined: { title: "Already using Shift HQ", help: "They have created their password." },
  no_email: { title: "No email in Paycor", help: "Add an email address in Paycor (it copies over within 12 hours), or invite them one at a time from their employee page." },
  shared_email: { title: "Email shared with another employee", help: "Paycor has the same email for two or more people, so it can't identify one person. Fix it in Paycor or invite them individually with their own email." },
  email_in_use: { title: "Email already used by another login", help: "Someone already signs in with this email (for example a staff login). Invite them from their employee page to link it." },
  disabled: { title: "Login switched off", help: "Their Shift HQ login was switched off. Switch it back on in Settings → Users." },
};

export interface BulkInvitePerson {
  employeeId: string;
  name: string;
  employeeNumber: string | null;
  job: string | null;
  /** Only when the viewer may see contact details. */
  email: string | null;
}

const emailOk = (v: string | null | undefined): v is string => !!v && z.string().email().safeParse(v.trim()).success;

export async function bulkInvitePreview(db: Db, actor: Actor, facilityId: string, scope: BulkInviteScope) {
  assertCan(actor, "employees.invite", { facilityId });
  const [facility] = await db.select({ id: facilities.id, name: facilities.name }).from(facilities).where(and(eq(facilities.id, facilityId), eq(facilities.organizationId, actor.organizationId)));
  if (!facility) throw new NotFoundError("Building");
  const showEmail = can(actor, "employees.view_contact", { facilityId });

  const emps = await db
    .select()
    .from(employees)
    .where(and(eq(employees.organizationId, actor.organizationId), eq(employees.homeFacilityId, facilityId), eq(employees.employmentStatus, "active"), eq(employees.isRegionalPool, false)))
    .orderBy(asc(employees.lastName), asc(employees.firstName));

  // Job types each person holds, and whether any of them fills a job type this building schedules.
  const empIds = emps.map((e) => e.id);
  const posRows = empIds.length
    ? await db
        .select({ employeeId: employeePositions.employeeId, positionId: positions.id, name: positions.name, isPrimary: employeePositions.isPrimary, alsoFills: positions.alsoFills })
        .from(employeePositions)
        .innerJoin(positions, eq(positions.id, employeePositions.positionId))
        .where(inArray(employeePositions.employeeId, empIds))
    : [];
  const scheduled = await scheduledPositionIds(db, facilityId);
  // A building without a staffing budget can't say who's scheduled: fall back to everyone.
  const effectiveScope: BulkInviteScope = scope === "scheduled" && scheduled.size ? "scheduled" : "all";
  const jobsOf = new Map<string, typeof posRows>();
  for (const r of posRows) jobsOf.set(r.employeeId, [...(jobsOf.get(r.employeeId) ?? []), r]);
  const inScope = emps.filter((e) => effectiveScope === "all" || (jobsOf.get(e.id) ?? []).some((p) => scheduled.has(p.positionId) || (p.alsoFills ?? []).some((x) => scheduled.has(x))));

  const ids = inScope.map((e) => e.id);
  const emails = [...new Set(inScope.map((e) => e.email?.trim().toLowerCase()).filter(emailOk))];
  const [linked, byEmail, sending, shared] = await Promise.all([
    ids.length ? db.select().from(users).where(inArray(users.employeeId, ids)) : [],
    emails.length ? db.select().from(users).where(inArray(sql`lower(${users.email})`, emails)) : [],
    ids.length ? db.select({ employeeId: inviteQueue.employeeId }).from(inviteQueue).where(and(inArray(inviteQueue.employeeId, ids), inArray(inviteQueue.status, ["queued", "sending"]))) : [],
    // Emails that more than one active employee in the organization has.
    emails.length
      ? db
          .select({ email: sql<string>`lower(${employees.email})` })
          .from(employees)
          .where(and(eq(employees.organizationId, actor.organizationId), eq(employees.employmentStatus, "active"), inArray(sql`lower(${employees.email})`, emails)))
          .groupBy(sql`lower(${employees.email})`)
          .having(sql`count(*) > 1`)
      : [],
  ]);
  const linkedBy = new Map(linked.map((u) => [u.employeeId!, u]));
  const userByEmail = new Map(byEmail.map((u) => [u.email.toLowerCase(), u]));
  const sendingSet = new Set(sending.map((s) => s.employeeId));
  const sharedSet = new Set(shared.map((s) => s.email));

  const groups: Record<BulkInviteGroup, BulkInvitePerson[]> = { ready: [], pending: [], sending: [], joined: [], no_email: [], shared_email: [], email_in_use: [], disabled: [] };
  for (const e of inScope) {
    const email = e.email?.trim().toLowerCase() ?? null;
    const jobs = jobsOf.get(e.id) ?? [];
    const job = (jobs.find((j) => j.isPrimary) ?? jobs[0])?.name ?? null;
    const u = linkedBy.get(e.id);
    const person: BulkInvitePerson = { employeeId: e.id, name: `${e.preferredName ?? e.firstName} ${e.lastName}`, employeeNumber: e.employeeNumber, job, email: showEmail ? (u?.email ?? email) : null };
    let g: BulkInviteGroup;
    if (u?.status === "active") g = "joined";
    else if (u?.status === "disabled") g = "disabled";
    else if (sendingSet.has(e.id)) g = "sending";
    else if (u) g = "pending";
    else if (!emailOk(email)) g = "no_email";
    else if (sharedSet.has(email)) g = "shared_email";
    else if (userByEmail.has(email)) g = "email_in_use";
    else g = "ready";
    groups[g].push(person);
  }
  return { facility, scope: effectiveScope, scopeFellBack: scope === "scheduled" && effectiveScope === "all", total: inScope.length, groups };
}

/** Creates the logins and queues the emails. Returns how many were queued. */
export async function queueBulkInvites(db: Db, actor: Actor, ctx: AuditContext, input: { facilityId: string; scope: BulkInviteScope; resendPending: boolean }) {
  const { emailStatus } = await import("./notifications");
  if (!emailStatus().on) throw new AppError("Email isn't switched on, so invitations can't be emailed. Invite people one at a time from their employee page (it shows a link to copy).");
  const preview = await bulkInvitePreview(db, actor, input.facilityId, input.scope);
  const [role] = await db.select().from(roles).where(and(eq(roles.organizationId, actor.organizationId), eq(roles.key, "employee")));
  if (!role) throw new AppError("The Employee role is missing. Ask a corporate administrator.");

  const targets = [...preview.groups.ready.map((p) => ({ p, resend: false })), ...(input.resendPending ? preview.groups.pending.map((p) => ({ p, resend: true })) : [])];
  if (!targets.length) throw new AppError("There's nobody to invite with these choices.");
  const empRows = await db.select().from(employees).where(inArray(employees.id, targets.map((t) => t.p.employeeId)));
  const empById = new Map(empRows.map((e) => [e.id, e]));

  let queued = 0;
  let skipped = 0;
  for (const { p, resend } of targets) {
    const e = empById.get(p.employeeId)!;
    try {
      await db.transaction(async (tx) => {
        const [existing] = await tx.select().from(users).where(eq(users.employeeId, e.id));
        if (resend ? existing?.status !== "invited" : existing) throw new AppError("changed");
        const email = resend ? existing!.email : e.email!.trim().toLowerCase();
        const userId = resend ? existing!.id : await linkEmployeeLoginTx(tx, actor, ctx, e, email, role.id, null, { bulk: true });
        await tx.insert(inviteQueue).values({ organizationId: actor.organizationId, facilityId: input.facilityId, employeeId: e.id, userId, email, requestedBy: actor.userId, requestedByName: actor.displayName });
      });
      queued++;
    } catch (err) {
      // Someone changed in the meantime (joined, or the email got taken): leave them out.
      skipped++;
      if (!(err instanceof AppError)) log.warn("bulk_invite.skip", { employeeId: e.id, message: (err as Error)?.message });
    }
  }
  await audit(db, ctx, { action: "employee.bulk_invite_queued", entityType: "facility", entityId: input.facilityId, facilityId: input.facilityId, after: { queued, skipped, scope: preview.scope, resendPending: input.resendPending } });
  return { queued, skipped };
}

/** Progress of this building's bulk invitations (last 30 days). */
export async function bulkInviteProgress(db: Db, actor: Actor, facilityId: string) {
  assertCan(actor, "employees.invite", { facilityId });
  const showEmail = can(actor, "employees.view_contact", { facilityId });
  const since = sql`now() - interval '30 days'`;
  const counts = await db
    .select({ status: inviteQueue.status, n: sql<number>`count(*)::int` })
    .from(inviteQueue)
    .where(and(eq(inviteQueue.organizationId, actor.organizationId), eq(inviteQueue.facilityId, facilityId), sql`${inviteQueue.createdAt} > ${since}`))
    .groupBy(inviteQueue.status);
  const failed = await db
    .select({ id: inviteQueue.id, email: inviteQueue.email, error: inviteQueue.error, first: employees.firstName, preferred: employees.preferredName, last: employees.lastName })
    .from(inviteQueue)
    .innerJoin(employees, eq(employees.id, inviteQueue.employeeId))
    .where(and(eq(inviteQueue.organizationId, actor.organizationId), eq(inviteQueue.facilityId, facilityId), eq(inviteQueue.status, "failed"), sql`${inviteQueue.createdAt} > ${since}`))
    .orderBy(asc(employees.lastName));
  const by = Object.fromEntries(counts.map((c) => [c.status, c.n])) as Record<string, number>;
  return {
    waiting: (by.queued ?? 0) + (by.sending ?? 0),
    sent: by.sent ?? 0,
    failed: failed.map((f) => ({ id: f.id, name: `${f.preferred ?? f.first} ${f.last}`, email: showEmail ? f.email : null, error: f.error })),
    skipped: by.skipped ?? 0,
  };
}

/** Puts this building's failed invitations back in the queue. */
export async function retryFailedInvites(db: Db, actor: Actor, ctx: AuditContext, facilityId: string) {
  assertCan(actor, "employees.invite", { facilityId });
  const rows = await db
    .update(inviteQueue)
    .set({ status: "queued", attempts: 0, error: null, updatedAt: new Date() })
    .where(and(eq(inviteQueue.organizationId, actor.organizationId), eq(inviteQueue.facilityId, facilityId), eq(inviteQueue.status, "failed")))
    .returning({ id: inviteQueue.id });
  if (rows.length) await audit(db, ctx, { action: "employee.bulk_invite_retried", entityType: "facility", entityId: facilityId, facilityId, after: { count: rows.length } });
  return rows.length;
}

const MAX_ATTEMPTS = 3;
const g = globalThis as unknown as { __gshqInvitesRunning?: boolean };

/**
 * Emails queued invitations one at a time, `gapMs` apart (default ≈ 27 a minute), up to `max`
 * per run. Safe with several servers: each row is claimed with SKIP LOCKED; a row stuck in
 * "sending" for 15 minutes (server restarted mid-send) is picked up again.
 */
export async function runInviteQueue(db: Db, opts: { max?: number; gapMs?: number } = {}): Promise<{ sent: number; failed: number; skipped: number }> {
  const out = { sent: 0, failed: 0, skipped: 0 };
  if (g.__gshqInvitesRunning) return out;
  g.__gshqInvitesRunning = true;
  const max = opts.max ?? 120;
  const gapMs = opts.gapMs ?? 2200;
  try {
    for (let i = 0; i < max; i++) {
      type Claimed = { id: string; organization_id: string; user_id: string; requested_by: string | null; requested_by_name: string; attempts: number };
      const claimed = await db.execute(sql`
        update invite_queue set status = 'sending', claimed_at = now(), attempts = attempts + 1, updated_at = now()
        where id = (
          select id from invite_queue
          where status = 'queued' or (status = 'sending' and claimed_at < now() - interval '15 minutes')
          order by created_at limit 1 for update skip locked
        )
        returning id, organization_id, user_id, requested_by, requested_by_name, attempts`);
      const row = (claimed as unknown as { rows: Claimed[] }).rows[0];
      if (!row) break;
      const done = (set: Partial<typeof inviteQueue.$inferInsert>) => db.update(inviteQueue).set({ ...set, updatedAt: new Date() }).where(eq(inviteQueue.id, row.id));
      const [u] = await db.select({ status: users.status }).from(users).where(eq(users.id, row.user_id));
      if (!u || u.status !== "invited") {
        await done({ status: "skipped", error: !u ? "Login not found." : u.status === "active" ? "Already joined." : "Login switched off." });
        out.skipped++;
        continue;
      }
      const ctx: AuditContext = { organizationId: row.organization_id, actorUserId: row.requested_by, actorType: "user" };
      const token = await createInvitation(db, row.user_id, row.requested_by);
      const r = await sendInvitationEmail(db, ctx, row.organization_id, row.requested_by_name, row.user_id, token);
      if (r.sent) {
        await done({ status: "sent", sentAt: new Date(), error: null });
        out.sent++;
      } else if (row.attempts >= MAX_ATTEMPTS) {
        await done({ status: "failed", error: (r.error ?? "The email couldn't be sent.").slice(0, 500) });
        out.failed++;
      } else {
        // Probably the mail service pushing back: try again on the next run.
        await done({ status: "queued", error: (r.error ?? "").slice(0, 500) || null });
        out.failed++;
        break;
      }
      if (i < max - 1 && gapMs > 0) await new Promise((res) => setTimeout(res, gapMs));
    }
  } finally {
    g.__gshqInvitesRunning = false;
  }
  if (out.sent || out.failed || out.skipped) log.info("bulk_invite.run", out);
  return out;
}
