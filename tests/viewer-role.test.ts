import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { roles, userRoles, users } from "@/db/schema";
import { seedDefaultRoles } from "@/db/seed/base";
import { listEmployees } from "@/server/employees";
import { ALL_PERMISSIONS } from "@/server/rbac/catalog";
import { can, loadActor } from "@/server/rbac/access";
import { ensureWeek, weekView } from "@/server/scheduling/schedules";
import { ctxFor, demoDb, facilityByCode } from "./helpers";

describe("read-only viewer", () => {
  it("can view everything org-wide but cannot change anything", async () => {
    const { db, orgId } = await demoDb();
    const ids = await seedDefaultRoles(db, orgId); // adds the viewer role to an existing organization
    expect(ids.viewer).toBeTruthy();
    const [u] = await db.insert(users).values({ organizationId: orgId, email: "viewer2@demo.test", displayName: "Vera Viewer", status: "active" }).returning();
    await db.insert(userRoles).values({ userId: u.id, roleId: ids.viewer, scopeType: "organization" });
    const viewer = (await loadActor(db, u.id))!;
    const mgr = await facilityByCode(db, "MGR");
    expect((await weekView(db, viewer, mgr.id, "2026-12-06")).facility.id).toBe(mgr.id);
    expect((await listEmployees(db, viewer, { pageSize: 5 })).rows.length).toBeGreaterThan(0);
    for (const p of ALL_PERMISSIONS) if (/\.(manage|approve|publish|override|export|invite|verify|review|authorize_facility|add_extra)$/.test(p) || p === "pay.view" || p === "audit.view" || p === "employees.view_contact") expect([p, can(viewer, p, { facilityId: mgr.id })]).toEqual([p, false]);
    await expect(ensureWeek(db, viewer, ctxFor(viewer), mgr.id, "2026-12-06")).rejects.toThrow();
    const [r] = await db.select().from(roles).where(and(eq(roles.organizationId, orgId), eq(roles.key, "viewer")));
    expect(r.name).toBe("Read-only viewer");
  });
});
