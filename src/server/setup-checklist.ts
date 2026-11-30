/**
 * "Getting set up" checklist for corporate administrators (Overview). Each step
 * is derived from real data, so it ticks itself off; done steps are shown as done.
 */
import { and, count, eq, isNotNull, isNull, ne, notExists, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { employeePositions, employees, facilities, integrationConnections, overtimeRules, schedules, schedulingRules, staffingBudgetRequirements, staffingBudgetTemplates, userRoles, roles, users } from "@/db/schema";
import { hasOrgWide, type Actor } from "./rbac/access";

export interface SetupStep {
  key: string;
  label: string;
  detail: string;
  href: string;
  done: boolean;
  optional?: boolean;
}

export async function setupChecklist(db: Db, actor: Actor): Promise<SetupStep[] | null> {
  if (!hasOrgWide(actor, "facilities.manage")) return null;
  const org = actor.organizationId;
  const [facs, budgeted, unconfirmed, ot, paycor, aod, noJob, scheduled, pool, staffUsers, noAddress] = await Promise.all([
    db.select({ n: count() }).from(facilities).where(and(eq(facilities.organizationId, org), eq(facilities.isActive, true))),
    db
      .selectDistinct({ id: staffingBudgetTemplates.facilityId })
      .from(staffingBudgetTemplates)
      .innerJoin(staffingBudgetRequirements, eq(staffingBudgetRequirements.templateId, staffingBudgetTemplates.id))
      .innerJoin(facilities, eq(facilities.id, staffingBudgetTemplates.facilityId))
      .where(and(eq(facilities.organizationId, org), eq(facilities.isActive, true), eq(staffingBudgetTemplates.isActive, true), sql`${staffingBudgetRequirements.requiredCount} > 0`)),
    db.select({ n: count() }).from(schedulingRules).where(and(eq(schedulingRules.organizationId, org), isNull(schedulingRules.facilityId), isNull(schedulingRules.confirmedAt))),
    db.select({ n: count() }).from(overtimeRules).where(and(eq(overtimeRules.organizationId, org), isNull(overtimeRules.facilityId), isNull(overtimeRules.confirmedAt))),
    db.select({ n: count() }).from(integrationConnections).where(and(eq(integrationConnections.organizationId, org), eq(integrationConnections.provider, "paycor"), ne(integrationConnections.environment, "mock"), isNotNull(integrationConnections.refreshTokenEnc))),
    db.select({ n: count() }).from(integrationConnections).where(and(eq(integrationConnections.organizationId, org), eq(integrationConnections.provider, "aod"), ne(integrationConnections.environment, "mock"), eq(integrationConnections.lastTestOk, true))),
    db
      .select({ n: count() })
      .from(employees)
      .where(and(eq(employees.organizationId, org), eq(employees.employmentStatus, "active"), notExists(db.select({ x: sql`1` }).from(employeePositions).where(eq(employeePositions.employeeId, employees.id))))),
    db.select({ n: count() }).from(schedules).innerJoin(facilities, eq(facilities.id, schedules.facilityId)).where(eq(facilities.organizationId, org)),
    db.select({ n: count() }).from(employees).where(and(eq(employees.organizationId, org), eq(employees.isRegionalPool, true))),
    db
      .selectDistinct({ id: users.id })
      .from(users)
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(and(eq(users.organizationId, org), ne(users.id, actor.userId), sql`${roles.key} not in ('employee', 'viewer')`, isNull(userRoles.revokedAt))),
    db.select({ n: count() }).from(facilities).where(and(eq(facilities.organizationId, org), eq(facilities.isActive, true), isNull(facilities.city))),
  ]);
  const total = facs[0].n;
  return [
    { key: "rules", label: "Confirm your rules", detail: "Review overtime and scheduling rules, then click Confirm.", href: "/settings/rules", done: unconfirmed[0].n === 0 && ot[0].n === 0 },
    { key: "paycor", label: "Connect Paycor", detail: "Employees come from Paycor, one connection per legal entity.", href: "/settings/integrations", done: paycor[0].n > 0 },
    { key: "aod", label: "Connect Attendance on Demand", detail: "Clock punches for timekeeping reports.", href: "/settings/integrations", done: aod[0].n > 0 },
    { key: "budgets", label: "Import staffing", detail: `${budgeted.length} of ${total} facilities have staffing numbers.`, href: "/facilities", done: total > 0 && budgeted.length >= total },
    { key: "jobs", label: "Give everyone a job type", detail: noJob[0].n ? `${noJob[0].n} active employees have no job type, so they can't be scheduled.` : "Every active employee has a job type.", href: "/settings/integrations?tab=mappings", done: noJob[0].n === 0 },
    { key: "schedule", label: "Build the first week", detail: "Schedule → choose a facility → Create this week's schedule.", href: "/schedule", done: scheduled[0].n > 0 },
    { key: "users", label: "Invite schedulers and managers", detail: "Settings → Users: schedulers, DONs, administrators, regional directors.", href: "/settings/users", done: staffUsers.length > 0 },
    { key: "pool", label: "Add regional pool staff", detail: "Float staff who work across buildings.", href: "/pool", done: pool[0].n > 0, optional: true },
    { key: "addresses", label: "Add facility addresses", detail: noAddress[0].n ? `${noAddress[0].n} facilities have no address yet.` : "Every facility has an address.", href: "/facilities", done: noAddress[0].n === 0, optional: true },
  ];
}
