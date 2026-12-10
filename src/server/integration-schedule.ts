/**
 * Keeps timekeeping and employees fresh: Attendance on Demand every 3 hours, Paycor every
 * 12 hours (live connections only; demo data is static).
 *
 * "Due" is worked out from the last sync recorded in the database, not from when this server
 * started, so restarts (every update restarts the server) don't push syncs back. Called by the
 * 5-minute background timer (so it runs even when nobody is using the app) and on page visits.
 * Two servers at once are fine: an AOD sync refuses to start while another one is running.
 */
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { integrationSyncLogs, organizations } from "@/db/schema";
import { log } from "./log";

export const AOD_EVERY_MS = 3 * 60 * 60_000;
export const PAYCOR_EVERY_MS = 12 * 60 * 60_000;
const CENSUS_EVERY_MS = 60 * 60_000;
const g = globalThis as unknown as { __gshqSyncRunning?: boolean; __gshqCensusAt?: number };

async function lastStarted(db: Db, organizationId: string, provider: "aod" | "paycor") {
  const [row] = await db
    .select({ at: integrationSyncLogs.startedAt })
    .from(integrationSyncLogs)
    .where(and(eq(integrationSyncLogs.organizationId, organizationId), eq(integrationSyncLogs.provider, provider)))
    .orderBy(desc(integrationSyncLogs.startedAt))
    .limit(1);
  return row?.at.getTime() ?? 0;
}

export async function runDueSyncs(db: Db, now = Date.now()) {
  if (g.__gshqSyncRunning) return;
  g.__gshqSyncRunning = true;
  try {
    const { getAodConfig, getPaycorConfig } = await import("./integrations/config");
    const { runSync } = await import("./integrations");
    const providers: ["aod" | "paycor", number][] = [];
    if (getAodConfig().mode !== "demo") providers.push(["aod", AOD_EVERY_MS]);
    if (getPaycorConfig().mode !== "demo") providers.push(["paycor", PAYCOR_EVERY_MS]);
    if (!providers.length) return;
    for (const o of await db.select({ id: organizations.id }).from(organizations))
      for (const [provider, every] of providers) {
        if (now - (await lastStarted(db, o.id, provider)) < every) continue;
        const r = await runSync(db, provider, { organizationId: o.id, trigger: "scheduled" });
        log.info("sync.background", { provider, ok: r.ok });
      }
  } catch (e) {
    log.error("sync.background_failed", { message: (e as Error)?.message });
  } finally {
    g.__gshqSyncRunning = false;
  }
}

/** Reads the census mailbox (census + agency files) at most hourly per server (only when it's configured; safe to repeat). */
export async function readCensusIfDue(db: Db, now = Date.now()) {
  try {
    const { censusMailConfigured, fetchCensusFromMailbox, censusOrganizationId } = await import("./census");
    if (!censusMailConfigured() || now - (g.__gshqCensusAt ?? 0) < CENSUS_EVERY_MS) return;
    g.__gshqCensusAt = now;
    const orgId = await censusOrganizationId(db);
    if (!orgId) return;
    const r = await fetchCensusFromMailbox(db, orgId);
    if (!r.ok || r.dates?.length) log.info("census.background", { ok: r.ok, message: r.message });
    // The agency file (Clipboard, via Hex) arrives in the same mailbox.
    const { agencyMailConfigured, fetchAgencyFromMailbox } = await import("./agency");
    if (agencyMailConfigured()) {
      const a = await fetchAgencyFromMailbox(db, orgId);
      if (!a.ok || a.dates?.length) log.info("agency.background", { ok: a.ok, message: a.message });
    }
  } catch (e) {
    log.error("census.background_failed", { message: (e as Error)?.message });
  }
}
