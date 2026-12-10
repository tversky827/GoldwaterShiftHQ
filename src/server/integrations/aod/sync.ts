/**
 * Attendance on Demand → timekeeping_records. READ-ONLY with respect to AOD:
 * punches are never edited here. Records are linked to employees only when
 * the employee number matches exactly one employee; otherwise they stay
 * unlinked and appear on the reconciliation screen. Never creates employees.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { employees, facilities, integrationConnections, integrationFieldMappings, integrationSyncLogs, timekeepingRecords } from "@/db/schema";
import { log } from "../../log";
import { employeeMatchField, getAodConfig, missingAodSettings } from "../config";
import { IntegrationHttpError } from "../http";
import { assertCanWrite } from "../ownership";
import type { AodSource, AttendanceRecord } from "./types";

/**
 * A running AOD sync saves a heartbeat after every day it imports. One with no sign of life for
 * this long was cut off (usually a server restart during an update) and no longer blocks "Sync now".
 */
export const AOD_STALE_MS = 10 * 60_000;
export function syncLastAlive(l: { startedAt: Date; details: unknown }): number {
  const hb = (l.details as { heartbeatAt?: string } | null)?.heartbeatAt;
  return Math.max(l.startedAt.getTime(), hb ? Date.parse(hb) || 0 : 0);
}
export function syncProgress(l: { details: unknown }): { done: number; days: number } | null {
  const d = l.details as { done?: number; days?: number } | null;
  return d && typeof d.done === "number" && typeof d.days === "number" ? { done: d.done, days: d.days } : null;
}

const norm = (k?: string | null) => (k ?? "").trim().replace(/^0+(?=\d)/, "").toUpperCase();

export async function syncAodTimekeeping(
  db: Db,
  opts: { organizationId: string; source: AodSource; trigger: "manual" | "scheduled" | "system"; actorUserId?: string | null; days?: number },
) {
  const cfg = getAodConfig();
  const environment = opts.source.isDemo ? "mock" : cfg.environment;
  const orgId = opts.organizationId;
  const runningLogs = await db
    .select({ id: integrationSyncLogs.id, startedAt: integrationSyncLogs.startedAt, details: integrationSyncLogs.details })
    .from(integrationSyncLogs)
    .where(and(eq(integrationSyncLogs.organizationId, orgId), eq(integrationSyncLogs.provider, "aod"), eq(integrationSyncLogs.status, "running")));
  const now = Date.now();
  if (runningLogs.some((l) => now - syncLastAlive(l) < AOD_STALE_MS)) return { ok: false, message: "An Attendance on Demand synchronization is already in progress." };
  // A sync that stopped showing signs of life (for example the server restarted mid-way) is marked as interrupted.
  const stale = runningLogs.map((l) => l.id);
  if (stale.length)
    await db
      .update(integrationSyncLogs)
      .set({ status: "failed", finishedAt: new Date(), errorCount: 1, errorSummary: "Interrupted (the server restarted before it finished). Days already imported were kept." })
      .where(and(inArray(integrationSyncLogs.id, stale), eq(integrationSyncLogs.status, "running")));

  const days = Math.max(1, Math.min(opts.days ?? 14, 62));
  const [logRow] = await db
    .insert(integrationSyncLogs)
    .values({ organizationId: orgId, provider: "aod", environment, syncType: "timekeeping", trigger: opts.trigger, initiatedBy: opts.actorUserId ?? null, details: { done: 0, days, heartbeatAt: new Date().toISOString() } })
    .returning();

  const touch = async (patch: Partial<typeof integrationConnections.$inferInsert>) => {
    await db
      .insert(integrationConnections)
      .values({ organizationId: orgId, provider: "aod", environment, legalEntityId: null, displayName: opts.source.label, ...patch })
      .onConflictDoUpdate({ target: [integrationConnections.organizationId, integrationConnections.provider, integrationConnections.environment, integrationConnections.legalEntityId], set: patch });
  };
  const fail = async (message: string) => {
    await db.update(integrationSyncLogs).set({ status: "failed", finishedAt: new Date(), errorCount: 1, errorSummary: message }).where(eq(integrationSyncLogs.id, logRow.id));
    await touch({ lastFailureAt: new Date(), lastError: message, status: "needs_attention" });
    return { ok: false, message, syncLogId: logRow.id };
  };

  const missing = opts.source.isDemo ? [] : missingAodSettings(cfg);
  if (missing.length) return fail(`Missing settings: ${missing.join(", ")}`);

  // Fetch and save one day at a time (each window spans two days, so overnight shifts are always
  // paired): a whole fortnight for ~1,000 people in one SOAP reply exhausted a 512 MB server.
  // Record ids are stable, so the overlapping days simply update the same rows.
  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  const ignored = new Set(cfg.ignoreFacilities ?? []);
  assertCanWrite("aod", ["punchIn", "punchOut", "hours", "approved"]);
  const field = employeeMatchField();

  const emps = await db
    .select({ id: employees.id, key: field === "badgeNumber" ? employees.badgeNumber : employees.employeeNumber })
    .from(employees)
    .where(eq(employees.organizationId, orgId));
  const byKey = new Map<string, string[]>();
  for (const e of emps) {
    const k = norm(e.key);
    if (k) byKey.set(k, [...(byKey.get(k) ?? []), e.id]);
  }
  const maps = await db.select().from(integrationFieldMappings).where(and(eq(integrationFieldMappings.organizationId, orgId), eq(integrationFieldMappings.sourceType, "location")));
  const facs = await db.select({ id: facilities.id, name: facilities.name }).from(facilities).where(eq(facilities.organizationId, orgId));
  const facByName = new Map<string, string>();
  for (const f of facs) facByName.set(f.name.toLowerCase(), f.id);
  for (const m of maps.filter((m) => m.provider === "paycor")) if (m.facilityId) facByName.set(m.sourceValue.toLowerCase(), m.facilityId);
  for (const m of maps.filter((m) => m.provider === "aod")) if (m.facilityId) facByName.set(m.sourceValue.toLowerCase(), m.facilityId);

  const linkedIds = new Set<string>();
  const unlinkedIds = new Set<string>();
  let windowsDone = 0;
  for (let start = from; start < to; start = new Date(start.getTime() + 86_400_000)) {
    const end = new Date(Math.min(to.getTime(), start.getTime() + 86_400_000));
    let records: AttendanceRecord[];
    try {
      records = await opts.source.fetchAttendance(start, end);
      // Facilities the organization doesn't schedule in ShiftHQ (AOD_IGNORE_FACILITIES).
      if (ignored.size) records = records.filter((r) => !(r.facility && ignored.has(r.facility.toLowerCase())));
    } catch (e) {
      const why = e instanceof IntegrationHttpError ? e.plainEnglish : (e as Error).message;
      return fail(windowsDone ? `${why} (Stopped part-way: ${windowsDone} of ${days} days were imported; click Sync now to try again.)` : why);
    }
    try {
      await db.transaction(async (tx) => {
        for (const r of records) {
          const ids = byKey.get(norm(r.aodEmployeeKey));
          const employeeId = ids?.length === 1 ? ids[0] : null;
          if (employeeId) {
            linkedIds.add(r.id);
            unlinkedIds.delete(r.id);
          } else if (!linkedIds.has(r.id)) unlinkedIds.add(r.id);
          const values = {
            organizationId: orgId,
            source: "aod" as const,
            externalId: r.id,
            externalEmployeeKey: r.aodEmployeeKey || null,
            employeeId,
            facilityId: r.facility ? (facByName.get(r.facility.toLowerCase()) ?? null) : null,
            externalFacility: r.facility ?? null,
            externalJob: r.jobTitle ?? null,
            externalDepartment: r.department ?? null,
            workDate: r.workDate,
            punchIn: r.punchIn ? new Date(r.punchIn) : null,
            punchOut: r.punchOut ? new Date(r.punchOut) : null,
            hours: r.hours !== undefined ? String(r.hours) : null,
            approved: r.approved ?? null,
            syncLogId: logRow.id,
            isDemo: r.isMock,
            importedAt: new Date(),
          };
          const { organizationId: _o, source: _s, externalId: _e, ...updatable } = values;
          // Day windows overlap: a window may see a night shift's after-lunch half without its
          // first half, so keep the earlier (shift start) date once it's known.
          await tx
            .insert(timekeepingRecords)
            .values(values)
            .onConflictDoUpdate({ target: [timekeepingRecords.organizationId, timekeepingRecords.source, timekeepingRecords.externalId], set: { ...updatable, workDate: sql`least(${timekeepingRecords.workDate}, excluded.work_date)` } });
        }
      });
    } catch (e) {
      log.error("aod.sync_apply_failed", { message: (e as Error).message });
      return fail(`The timekeeping import stopped unexpectedly${windowsDone ? ` after ${windowsDone} of ${days} days` : ""}; that day was rolled back. Click Sync now to try again.`);
    }
    windowsDone++;
    await db
      .update(integrationSyncLogs)
      .set({ details: { done: windowsDone, days, heartbeatAt: new Date().toISOString() } })
      .where(eq(integrationSyncLogs.id, logRow.id));
  }
  const linked = linkedIds.size;
  const unlinked = unlinkedIds.size;
  const total = linked + unlinked;

  await db
    .update(integrationSyncLogs)
    .set({ status: "success", finishedAt: new Date(), recordsReceived: total, recordsCreated: total, details: { linked, unlinked, days } })
    .where(eq(integrationSyncLogs.id, logRow.id));
  await touch({ lastSuccessAt: new Date(), lastError: null, status: "connected" });
  return { ok: true, syncLogId: logRow.id, message: `${opts.source.label}: ${total} attendance records imported (${linked} linked to employees, ${unlinked} unmatched).` };
}
