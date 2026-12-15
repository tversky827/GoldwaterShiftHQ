import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { employeePositions, employees, inviteQueue, positions, roles, userRoles, users } from "@/db/schema";
import { bulkInvitePreview, queueBulkInvites, retryFailedInvites, runInviteQueue } from "@/server/bulk-invites";
import { clearProviders, registerProvider } from "@/server/notifications";
import type { OutgoingMessage } from "@/server/notify-providers";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

let db: Db;
const sent: { to: string; m: OutgoingMessage }[] = [];
let failing = false;

beforeAll(async () => {
  ({ db } = await demoDb());
  registerProvider({
    channel: "email",
    name: "test",
    async send(to, m) {
      if (failing) throw new Error("Mail service busy");
      sent.push({ to: to.email, m });
    },
  });
});
afterAll(() => clearProviders());

describe("bulk invite to the app", () => {
  it("previews a building, queues logins, sends slowly, resends and retries", async () => {
    const sched = await actorFor(db, "scheduler@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const linked = (await db.select({ id: users.employeeId }).from(users)).map((u) => u.id).filter((x): x is string => !!x);
    const mgrActive = and(eq(employees.homeFacilityId, mgr.id), eq(employees.employmentStatus, "active"), eq(employees.isRegionalPool, false), notInArray(employees.id, linked));
    const emps = (
      await db.select({ e: employees }).from(employees).innerJoin(employeePositions, eq(employeePositions.employeeId, employees.id)).innerJoin(positions, eq(positions.id, employeePositions.positionId)).where(and(mgrActive, eq(positions.code, "CNA"))).limit(5)
    ).map((r) => r.e);
    // Someone in a job type the building doesn't schedule (e.g. dietary): never offered the app.
    const [other] = (
      await db
        .select({ e: employees })
        .from(employees)
        .where(and(mgrActive, sql`not exists (select 1 from employee_positions ep join positions p on p.id = ep.position_id where ep.employee_id = ${employees.id} and p.code in ('CNA','LPN','RN'))`))
        .limit(1)
    ).map((r) => r.e);
    expect(other).toBeTruthy();
    expect(emps.length).toBe(5);
    const [a, b, c, d, e] = emps;
    // Clear everyone else's email so only these people are in play.
    await db.update(employees).set({ email: null }).where(eq(employees.homeFacilityId, mgr.id));
    await db.update(employees).set({ email: "a.person@example.com" }).where(eq(employees.id, a.id));
    await db.update(employees).set({ email: "shared@example.com" }).where(eq(employees.id, c.id));
    await db.update(employees).set({ email: "SHARED@example.com" }).where(eq(employees.id, d.id));
    await db.update(employees).set({ email: "scheduler@demo.test" }).where(eq(employees.id, e.id));
    await db.update(employees).set({ email: "dietary.person@example.com" }).where(eq(employees.id, other.id));

    const p1 = await bulkInvitePreview(db, sched, mgr.id);
    const groupOf = (p: typeof p1, id: string) => (Object.entries(p.groups).find(([, list]) => list.some((x) => x.employeeId === id)) ?? [])[0];
    expect(groupOf(p1, a.id)).toBe("ready");
    expect(groupOf(p1, b.id)).toBe("no_email");
    expect(groupOf(p1, c.id)).toBe("shared_email");
    expect(groupOf(p1, d.id)).toBe("shared_email");
    expect(groupOf(p1, e.id)).toBe("email_in_use");
    expect(groupOf(p1, other.id)).toBeUndefined();
    expect(p1.groups.ready.map((x) => x.employeeId)).toEqual([a.id]);

    const q = await queueBulkInvites(db, sched, ctxFor(sched), { facilityId: mgr.id, resendPending: false });
    expect(q).toEqual({ queued: 1, skipped: 0 });
    expect(groupOf(await bulkInvitePreview(db, sched, mgr.id), a.id)).toBe("sending");
    const [u] = await db.select().from(users).where(eq(users.employeeId, a.id));
    expect(u).toMatchObject({ email: "a.person@example.com", status: "invited" });
    const [empRole] = await db.select().from(roles).where(and(eq(roles.organizationId, sched.organizationId), eq(roles.key, "employee")));
    expect(await db.select().from(userRoles).where(and(eq(userRoles.userId, u.id), eq(userRoles.roleId, empRole.id), isNull(userRoles.revokedAt)))).toHaveLength(1);

    sent.length = 0;
    expect(await runInviteQueue(db, { gapMs: 0 })).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(sent.map((s) => s.to)).toEqual(["a.person@example.com"]);
    expect(sent[0].m.link).toMatch(/\/invite\/.+/);
    expect(sent[0].m.body).toContain("Sam Scheduler invited you");
    expect(await runInviteQueue(db, { gapMs: 0 })).toEqual({ sent: 0, failed: 0, skipped: 0 });

    // Not joined yet: offered as "pending", and a fresh link can be sent.
    expect(groupOf(await bulkInvitePreview(db, sched, mgr.id), a.id)).toBe("pending");
    await expect(queueBulkInvites(db, sched, ctxFor(sched), { facilityId: mgr.id, resendPending: false })).rejects.toThrow(/nobody to invite/);
    expect(await queueBulkInvites(db, sched, ctxFor(sched), { facilityId: mgr.id, resendPending: true })).toEqual({ queued: 1, skipped: 0 });

    // The mail service pushes back: retried on later runs, then marked failed after 3 tries.
    failing = true;
    for (let i = 0; i < 3; i++) await runInviteQueue(db, { gapMs: 0 });
    const [row] = await db.select().from(inviteQueue).where(and(eq(inviteQueue.employeeId, a.id), eq(inviteQueue.status, "failed")));
    expect(row).toMatchObject({ attempts: 3, error: "Mail service busy" });
    failing = false;
    expect(await retryFailedInvites(db, sched, ctxFor(sched), mgr.id)).toBe(1);
    sent.length = 0;
    expect((await runInviteQueue(db, { gapMs: 0 })).sent).toBe(1);
    expect(sent.map((s) => s.to)).toEqual(["a.person@example.com"]);

    // Joined in the meantime: a queued resend is skipped, not emailed.
    expect(await queueBulkInvites(db, sched, ctxFor(sched), { facilityId: mgr.id, resendPending: true })).toEqual({ queued: 1, skipped: 0 });
    await db.update(users).set({ status: "active" }).where(eq(users.id, u.id));
    sent.length = 0;
    expect(await runInviteQueue(db, { gapMs: 0 })).toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect(sent).toHaveLength(0);
    expect(groupOf(await bulkInvitePreview(db, sched, mgr.id), a.id)).toBe("joined");
  });

  it("is limited to people who may invite at that building", async () => {
    const viewer = await actorFor(db, "viewer@demo.test");
    const sched = await actorFor(db, "scheduler@demo.test");
    const mgr = await facilityByCode(db, "MGR");
    const crk = await facilityByCode(db, "CRK");
    await expect(bulkInvitePreview(db, viewer, mgr.id)).rejects.toThrow();
    await expect(bulkInvitePreview(db, sched, crk.id)).rejects.toThrow();
  });
});
