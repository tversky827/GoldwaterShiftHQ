/**
 * Agency staff (owner, 2026-12-10). Agency workers (Clipboard Health) aren't in Paycor or AOD, so
 * their shifts come from Clipboard's daily "Verified Shifts" file: a CSV emailed by Hex
 * (notify@mail.hex.tech), read from the Shift HQ mailbox like the census, or uploaded in
 * Settings -> Integrations. Columns (2026-12-10 file):
 *
 *   WORKPLACE_NAME, SHIFT_STARTS_AT_LOCAL_TIME (date), CLOCK_IN_AT_LOCAL_TIME, LUNCH_IN_AT_LOCAL_TIME,
 *   LUNCH_OUT_AT_LOCAL_TIME, CLOCK_OUT_AT_LOCAL_TIME, SHIFT_LENGTH (paid hours, lunch excluded),
 *   CHARGE (hourly bill rate), NET_CHARGE (shift total), WORKER_ID, WORKER_NAME (may be
 *   "****MASKED****"), WORKER_REQUIREMENT (CNA, LVN, RN...)
 *
 * Only worked (verified) shifts are in it today; booked/cancelled shifts and real names come
 * once Clipboard adds them. A newer file for the same building and day replaces that day's rows,
 * so a corrected or completed file wins.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { Db } from "@/db";
import { agencyShifts, facilities, organizations, positions } from "@/db/schema";
import { zonedToUtc } from "@/lib/tz";
import { audit, type AuditContext } from "./audit";
import { censusMailConfig, censusMailConfigured, findFolder, graphGet, graphToken } from "./census";
import { AppError } from "./errors";
import { parseCsv } from "./integrations/aod/csv";
import { getAodConfig } from "./integrations/config";
import { log } from "./log";
import { hasOrgWide, type Actor } from "./rbac/access";

export const AGENCY_NAME = "Clipboard";

export interface AgencyRow {
  workplace: string;
  workDate: string;
  clockIn: string | null; // "YYYY-MM-DD HH:MM" local
  clockOut: string | null;
  lunchOut: string | null;
  lunchIn: string | null;
  hours: number;
  rate: number | null;
  charge: number | null;
  workerKey: string;
  workerName: string | null;
  role: string;
}

const REQUIRED = ["WORKPLACE_NAME", "SHIFT_STARTS_AT_LOCAL_TIME", "CLOCK_IN_AT_LOCAL_TIME", "CLOCK_OUT_AT_LOCAL_TIME", "SHIFT_LENGTH", "WORKER_ID", "WORKER_REQUIREMENT"];

/** True when a CSV looks like Clipboard's Verified Shifts file. */
export function isAgencyCsv(text: string) {
  const head = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0]?.toUpperCase() ?? "";
  return REQUIRED.every((c) => head.includes(c));
}

const localStamp = (s: string | undefined) => {
  const m = (s ?? "").trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/);
  return m ? `${m[1]} ${m[2].padStart(2, "0")}:${m[3]}` : null;
};
const num = (s: string | undefined) => {
  const v = Number((s ?? "").replace(/[$,]/g, "").trim());
  return (s ?? "").trim() !== "" && Number.isFinite(v) ? v : null;
};

export function parseAgencyCsv(text: string): { rows: AgencyRow[]; problems: string[] } {
  const all = parseCsv(text);
  if (!all.length) throw new AppError("That file is empty.");
  const head = all[0].map((h) => h.trim().toUpperCase());
  const missing = REQUIRED.filter((c) => !head.includes(c));
  if (missing.length) throw new AppError(`This doesn't look like Clipboard's Verified Shifts file (missing ${missing.join(", ")}).`);
  const col = (r: string[], name: string) => {
    const i = head.indexOf(name);
    return i < 0 ? undefined : r[i]?.trim();
  };
  const rows: AgencyRow[] = [];
  const problems: string[] = [];
  all.slice(1).forEach((r, i) => {
    const line = i + 2;
    const workplace = col(r, "WORKPLACE_NAME") ?? "";
    const workDate = (col(r, "SHIFT_STARTS_AT_LOCAL_TIME") ?? "").slice(0, 10);
    const hours = num(col(r, "SHIFT_LENGTH"));
    const workerKey = col(r, "WORKER_ID") ?? "";
    const role = (col(r, "WORKER_REQUIREMENT") ?? "").toUpperCase();
    if (!workplace || !/^\d{4}-\d{2}-\d{2}$/.test(workDate) || hours === null || hours < 0 || hours > 24 || !workerKey || !role) {
      problems.push(`Line ${line} skipped (missing building, date, hours, worker or role).`);
      return;
    }
    const name = col(r, "WORKER_NAME") ?? "";
    rows.push({
      workplace,
      workDate,
      clockIn: localStamp(col(r, "CLOCK_IN_AT_LOCAL_TIME")),
      clockOut: localStamp(col(r, "CLOCK_OUT_AT_LOCAL_TIME")),
      // Clipboard's LUNCH_IN is when the break starts and LUNCH_OUT when it ends.
      lunchOut: localStamp(col(r, "LUNCH_IN_AT_LOCAL_TIME")),
      lunchIn: localStamp(col(r, "LUNCH_OUT_AT_LOCAL_TIME")),
      hours,
      rate: num(col(r, "CHARGE")),
      charge: num(col(r, "NET_CHARGE")),
      workerKey,
      workerName: !name || /mask/i.test(name) || /^\*+$/.test(name) ? null : name,
      role,
    });
  });
  return { rows, problems };
}

const norm = (s: string) => s.toLowerCase().replace(/\bof\b/g, "").replace(/[^a-z0-9]+/g, "");
const ROLE_SYNONYMS: Record<string, string> = { LVN: "lpn", "LPN/LVN": "lpn", CNA: "cna", RN: "rn", CMA: "cma", NA: "cna" };

/** Saves a parsed file: replaces the rows for every (building, day) it contains. */
export async function saveAgencyRows(db: Db, organizationId: string, ctx: AuditContext, parsed: { rows: AgencyRow[]; problems: string[] }, sourceRef: string | null) {
  if (!parsed.rows.length) throw new AppError("No agency shifts were found in the file.");
  const facs = await db.select({ id: facilities.id, name: facilities.name, code: facilities.code, timezone: facilities.timezone }).from(facilities).where(eq(facilities.organizationId, organizationId));
  const orgName = (await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, organizationId)))[0]?.name ?? "";
  const byName = new Map<string, (typeof facs)[number]>();
  for (const f of facs) for (const k of [f.name, f.code]) byName.set(norm(k), f);
  // "Goldwater Care Bloomington" -> "Bloomington": drop the organization's name in front.
  const prefixes = [...new Set([norm(orgName), norm(orgName.replace(/\b(care|health|healthcare|inc|llc)\b/gi, ""))].filter(Boolean))].sort((a, b) => b.length - a.length);
  const facFor = (w: string) => {
    const k = norm(w);
    if (byName.has(k)) return byName.get(k);
    for (const p of prefixes) if (k.startsWith(p) && byName.has(k.slice(p.length))) return byName.get(k.slice(p.length));
    return [...byName.entries()].find(([n]) => n.length >= 4 && k.endsWith(n))?.[1];
  };
  const pos = await db.select({ id: positions.id, code: positions.code, name: positions.name }).from(positions).where(eq(positions.organizationId, organizationId));
  const posFor = (role: string) => {
    const want = [role.toLowerCase(), ROLE_SYNONYMS[role]].filter(Boolean) as string[];
    for (const w of want) {
      const p = pos.find((x) => x.code.toLowerCase() === w) ?? pos.find((x) => x.name.toLowerCase() === w);
      if (p) return p.id;
    }
    return null;
  };
  const ignore = new Set(getAodConfig().ignoreFacilities.map(norm));
  const unknown = new Set<string>();
  const skipped = new Set<string>();
  const unmappedRoles = new Set<string>();
  const values: (typeof agencyShifts.$inferInsert)[] = [];
  for (const r of parsed.rows) {
    const f = facFor(r.workplace);
    if (!f) {
      if ([...ignore].some((x) => norm(r.workplace).endsWith(x))) skipped.add(r.workplace);
      else unknown.add(r.workplace);
      continue;
    }
    if (ignore.has(norm(f.name))) {
      skipped.add(r.workplace);
      continue;
    }
    const at = (s: string | null) => (s ? zonedToUtc(s.slice(0, 10), s.slice(11), f.timezone) : null);
    const lo = at(r.lunchOut);
    const li = at(r.lunchIn);
    const positionId = posFor(r.role);
    if (!positionId) unmappedRoles.add(r.role);
    values.push({
      organizationId,
      facilityId: f.id,
      agency: AGENCY_NAME,
      status: "worked",
      workDate: r.workDate,
      clockIn: at(r.clockIn),
      clockOut: at(r.clockOut),
      breakMinutes: lo && li && li > lo ? Math.round((li.getTime() - lo.getTime()) / 60_000) : 0,
      hours: r.hours.toFixed(2),
      role: r.role,
      positionId,
      workerKey: createHash("sha256").update(`${AGENCY_NAME}|${r.workerKey}`).digest("hex").slice(0, 16),
      workerName: r.workerName,
      hourlyRate: r.rate === null ? null : r.rate.toFixed(2),
      charge: r.charge === null ? null : r.charge.toFixed(2),
      sourceRef,
    });
  }
  const days = [...new Set(values.map((v) => `${v.facilityId}|${v.workDate}`))];
  await db.transaction(async (tx) => {
    for (const d of days) {
      const [fid, date] = d.split("|");
      await tx.delete(agencyShifts).where(and(eq(agencyShifts.organizationId, organizationId), eq(agencyShifts.agency, AGENCY_NAME), eq(agencyShifts.facilityId, fid), eq(agencyShifts.workDate, date)));
    }
    for (let i = 0; i < values.length; i += 500) await tx.insert(agencyShifts).values(values.slice(i, i + 500));
    await audit(tx, ctx, { action: "agency.imported", entityType: "agency_shifts", after: { agency: AGENCY_NAME, shifts: values.length, buildingDays: days.length, dates: [...new Set(values.map((v) => v.workDate))].sort(), unknown: [...unknown], roles: [...unmappedRoles] } });
  });
  const dates = [...new Set(values.map((v) => v.workDate as string))].sort();
  const hours = values.reduce((a, v) => a + Number(v.hours), 0);
  const parts = [`${values.length} agency shifts (${Math.round(hours)} h) saved for ${dates.join(", ") || "no dates"} at ${new Set(values.map((v) => v.facilityId)).size} buildings.`];
  if (unknown.size) parts.push(`Not matched to a building: ${[...unknown].join(", ")}.`);
  if (unmappedRoles.size) parts.push(`Roles with no matching job type: ${[...unmappedRoles].join(", ")}.`);
  if (parsed.problems.length) parts.push(`${parsed.problems.length} line(s) skipped.`);
  return { saved: values.length, dates, unknown: [...unknown], skipped: [...skipped], message: parts.join(" ") };
}

/** Upload (Settings -> Integrations -> Agency staff). */
export async function importAgencyFile(db: Db, actor: Actor, ctx: AuditContext, text: string, fileName?: string) {
  if (!hasOrgWide(actor, "integrations.manage")) throw new AppError("Only corporate administrators can import agency shifts.", "FORBIDDEN", 403);
  if (text.length > 10_000_000) throw new AppError("That file is too large.");
  return saveAgencyRows(db, actor.organizationId, ctx, parseAgencyCsv(text), fileName ? `upload:${fileName}`.slice(0, 200) : "upload");
}

/* ------------------------------------------------------- mailbox pickup */

export function agencyMailConfig() {
  const c = censusMailConfig();
  const e = (k: string) => process.env[k]?.trim() || undefined;
  return {
    ...c,
    folder: e("AGENCY_FOLDER") ?? c.folder,
    // Hex sends the file; Clipboard staff sometimes forward one.
    senders: (e("AGENCY_SENDERS") ?? "notify@mail.hex.tech,@clipboardworks.com,@clipboardhealth.com").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean),
  };
}
export const agencyMailConfigured = () => censusMailConfigured() && process.env.AGENCY_MAILBOX_OFF !== "true";

const senderOk = (from: string, senders: string[]) => !senders.length || senders.some((s) => (s.startsWith("@") ? from.endsWith(s) : from === s));

type GraphMsg = { id: string; subject: string; receivedDateTime: string; from?: { emailAddress?: { address?: string } } };
type GraphAttachment = { "@odata.type"?: string; name?: string; contentType?: string; contentBytes?: string; size?: number };

/** Reads agency files received in the last 3 days (or since the newest one imported, up to 14 days). */
export async function fetchAgencyFromMailbox(db: Db, organizationId: string, opts: { fetchImpl?: typeof fetch; now?: Date } = {}) {
  if (!agencyMailConfigured()) return { ok: false as const, message: "The Shift HQ mailbox isn't set up yet." };
  const c = agencyMailConfig();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? new Date();
  const [last] = await db.select({ at: agencyShifts.createdAt }).from(agencyShifts).where(and(eq(agencyShifts.organizationId, organizationId), eq(agencyShifts.agency, AGENCY_NAME))).orderBy(desc(agencyShifts.createdAt)).limit(1);
  const since = new Date(Math.min(now.getTime() - 3 * 86_400_000, last ? last.at.getTime() : now.getTime() - 14 * 86_400_000));
  try {
    const token = await graphToken(c, fetchImpl);
    const folderId = await findFolder(c.mailbox!, c.folder, token, fetchImpl);
    const base = `/users/${encodeURIComponent(c.mailbox!)}`;
    const r = await graphGet<{ value: GraphMsg[] }>(
      `${base}/mailFolders/${encodeURIComponent(folderId)}/messages?$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()} and hasAttachments eq true`)}&$orderby=receivedDateTime asc&$top=50&$select=id,subject,receivedDateTime,from`,
      token,
      fetchImpl,
    );
    const done: string[] = [];
    const problems: string[] = [];
    for (const m of r.value) {
      const from = m.from?.emailAddress?.address?.toLowerCase() ?? "";
      if (!senderOk(from, c.senders)) continue;
      const atts = await graphGet<{ value: GraphAttachment[] }>(`${base}/messages/${encodeURIComponent(m.id)}/attachments`, token, fetchImpl);
      for (const a of atts.value) {
        if (!a.contentBytes || !/\.csv$/i.test(a.name ?? "") || (a.size ?? 0) > 10_000_000) continue;
        const text = Buffer.from(a.contentBytes, "base64").toString("utf8");
        if (!isAgencyCsv(text)) continue;
        try {
          const s = await saveAgencyRows(db, organizationId, { organizationId, actorUserId: null }, parseAgencyCsv(text), `mailbox:${m.id}`);
          done.push(...s.dates);
        } catch (e) {
          problems.push(`${m.subject}: ${(e as Error).message}`);
        }
      }
    }
    const message = done.length ? `Agency shifts read for ${[...new Set(done)].sort().join(", ")}.` : "No new agency files.";
    if (problems.length) log.error("agency.mailbox_problems", { count: problems.length });
    return { ok: true as const, message: problems.length ? `${message} Problems: ${problems.join(" ")}` : message, dates: [...new Set(done)] };
  } catch (e) {
    const message = (e as Error).message;
    log.error("agency.mailbox_failed", { message });
    return { ok: false as const, message };
  }
}

/* --------------------------------------------------------------- reads */

export interface AgencyShift {
  id: string;
  facilityId: string;
  workDate: string;
  clockIn: Date | null;
  clockOut: Date | null;
  hours: number;
  role: string;
  positionId: string | null;
  workerKey: string;
  workerName: string | null;
  hourlyRate: number | null;
  charge: number | null;
}

/** Worked agency shifts for buildings and dates (for reports). */
export async function agencyShiftsFor(db: Db, organizationId: string, facilityIds: string[], from: string, to: string): Promise<AgencyShift[]> {
  if (!facilityIds.length) return [];
  const rows = await db
    .select()
    .from(agencyShifts)
    .where(and(eq(agencyShifts.organizationId, organizationId), inArray(agencyShifts.facilityId, facilityIds), eq(agencyShifts.status, "worked"), gte(agencyShifts.workDate, from), lte(agencyShifts.workDate, to)));
  return rows.map((r) => ({
    id: r.id,
    facilityId: r.facilityId,
    workDate: r.workDate,
    clockIn: r.clockIn,
    clockOut: r.clockOut,
    hours: Number(r.hours),
    role: r.role,
    positionId: r.positionId,
    workerKey: r.workerKey,
    workerName: r.workerName,
    hourlyRate: r.hourlyRate === null ? null : Number(r.hourlyRate),
    charge: r.charge === null ? null : Number(r.charge),
  }));
}

/** How an agency worker is shown: their name, or "Agency LVN #a1b2" when Clipboard masks names. */
export const agencyLabel = (s: { workerName: string | null; role: string; workerKey: string }) => s.workerName ?? `Agency ${s.role} #${s.workerKey.slice(0, 4)}`;

/** Latest import summary for the Integrations card. */
export async function agencyStatus(db: Db, organizationId: string) {
  const [latest] = await db.select({ date: agencyShifts.workDate, at: agencyShifts.createdAt }).from(agencyShifts).where(and(eq(agencyShifts.organizationId, organizationId), eq(agencyShifts.agency, AGENCY_NAME))).orderBy(desc(agencyShifts.workDate)).limit(1);
  if (!latest) return null;
  const day = await db.select({ hours: agencyShifts.hours, charge: agencyShifts.charge, facilityId: agencyShifts.facilityId }).from(agencyShifts).where(and(eq(agencyShifts.organizationId, organizationId), eq(agencyShifts.agency, AGENCY_NAME), eq(agencyShifts.workDate, latest.date)));
  return { date: latest.date, importedAt: latest.at, shifts: day.length, hours: day.reduce((a, r) => a + Number(r.hours), 0), charge: day.reduce((a, r) => a + Number(r.charge ?? 0), 0), buildings: new Set(day.map((r) => r.facilityId)).size };
}
