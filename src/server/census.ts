/**
 * Daily census (residents in house) per facility, for hours per patient day.
 *
 * Source: the corporate census email ("Goldwater Corporate Census MM/DD/YY"),
 * an HTML table with one row per building, grouped into regions, plus subtotal
 * and grand-total rows. Only per-building totals are read and stored; the email
 * contains no resident names, and nothing else from it is kept.
 *
 *   - Automatic: ShiftHQ reads the mailbox folder through Microsoft Graph
 *     (an app registration limited to that one mailbox), at most once an hour.
 *     Settings: CENSUS_GRAPH_TENANT_ID, CENSUS_GRAPH_CLIENT_ID,
 *     CENSUS_GRAPH_CLIENT_SECRET, CENSUS_MAILBOX, CENSUS_FOLDER (default
 *     "Census"), CENSUS_SENDERS (optional allow-list of sender addresses).
 *   - Backup: paste the email's table (or upload the HTML) in Settings → Integrations.
 *
 * Re-importing the same day replaces that day's numbers (newest wins).
 */
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { Db } from "@/db";
import { facilities, facilityCensus } from "@/db/schema";
import { audit, type AuditContext } from "./audit";
import { AppError } from "./errors";
import { getAodConfig } from "./integrations/config";
import { log } from "./log";
import { hasOrgWide, type Actor } from "./rbac/access";

export interface CensusEntry {
  facility: string;
  residents: number;
  licensedBeds: number | null;
  region: string | null;
  details: Record<string, number>;
}
export interface ParsedCensus {
  date: string | null; // YYYY-MM-DD
  entries: CensusEntry[];
  notReceived: string[];
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const num = (s: string | undefined) => {
  if (s === undefined) return null;
  const v = s.replace(/[,%\s]/g, "");
  if (!v || !/^-?\d+(\.\d+)?$/.test(v)) return null;
  return Number(v);
};

/** "11/29/2026", "11/29/26", "2026-11-29" -> "2026-11-29". */
export function parseCensusDate(s: string): string | null {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s);
  if (!m) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

/** Reads the census table from rows of cells (from the email's HTML or a pasted copy). */
export function parseCensusRows(rows: string[][]): ParsedCensus {
  const cells = rows.map((r) => r.map(clean));
  let date: string | null = null;
  for (const r of cells.slice(0, 6)) {
    const i = r.findIndex((c) => /census\s+report\s+for\s+date/i.test(c));
    if (i >= 0) date = r.slice(i).map(parseCensusDate).find(Boolean) ?? null;
    if (!date) for (const c of r) date ??= /date/i.test(r.join(" ")) ? parseCensusDate(c) : null;
  }
  const hi = cells.findIndex((r) => r.some((c) => /^facility name$/i.test(c)) && r.some((c) => /ending census/i.test(c)));
  if (hi < 0) throw new AppError("This doesn't look like the census report: no FACILITY NAME / ENDING CENSUS IN HOUSE columns found.");
  const header = cells[hi];
  const col = (re: RegExp) => header.findIndex((c) => re.test(c));
  const iName = col(/^facility name$/i);
  const iEnd = col(/ending census/i);
  const iLic = col(/^lic$/i);
  const entries: CensusEntry[] = [];
  const notReceived: string[] = [];
  let region: string | null = null;
  for (const r of cells.slice(hi + 1)) {
    const first = r.find((c) => c) ?? "";
    if (/^region\b/i.test(first) && !r[iName]) {
      region = first;
      continue;
    }
    const name = r[iName] ?? "";
    if (!name || /total/i.test(first) || /total/i.test(name)) continue;
    if (name.startsWith("*") || name.endsWith("*")) {
      notReceived.push(name.replace(/\*/g, "").trim());
      continue;
    }
    const residents = num(r[iEnd]);
    if (residents === null) {
      notReceived.push(name);
      continue;
    }
    const details: Record<string, number> = {};
    header.forEach((h, i) => {
      if (!h || i === iName || /^region$/i.test(h)) return;
      const v = num(r[i]);
      if (v !== null) details[h] = v;
    });
    entries.push({ facility: name, residents, licensedBeds: iLic >= 0 ? num(r[iLic]) : null, region, details });
  }
  return { date, entries, notReceived };
}

/** Table rows from the email's HTML body (Outlook/Word HTML). */
export function htmlTableRows(html: string): string[][] {
  const decode = (s: string) =>
    s
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  return [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => clean(decode(c[1]))));
}

/** A pasted copy: Outlook copies tables as tab-separated lines. */
export function pastedRows(text: string): string[][] {
  if (/<t[dr][\s>]/i.test(text)) return htmlTableRows(text);
  return text.split(/\r?\n/).map((l) => l.split("\t"));
}

export function parseCensus(content: string, fallbackDate?: string | null): ParsedCensus {
  const p = parseCensusRows(pastedRows(content));
  return { ...p, date: p.date ?? fallbackDate ?? null };
}

const norm = (s: string) => s.toLowerCase().replace(/\bof\b/g, "").replace(/[^a-z0-9]+/g, "");

/** Saves one day's census. Facilities are matched by name; ignored ones (AOD_IGNORE_FACILITIES) are skipped. */
export async function saveCensus(db: Db, organizationId: string, ctx: AuditContext, parsed: ParsedCensus, source: string, sourceRef?: string) {
  if (!parsed.date) throw new AppError("The census date couldn't be read from the report.");
  if (!parsed.entries.length) throw new AppError("No building rows with a census were found.");
  const facs = await db.select({ id: facilities.id, name: facilities.name, code: facilities.code }).from(facilities).where(eq(facilities.organizationId, organizationId));
  const ignore = new Set(getAodConfig().ignoreFacilities.map(norm));
  const byName = new Map<string, string>();
  for (const f of facs) {
    byName.set(norm(f.name), f.id);
    byName.set(norm(f.code), f.id);
  }
  const saved: string[] = [];
  const unknown: string[] = [];
  const skipped: string[] = [];
  await db.transaction(async (tx) => {
    for (const e of parsed.entries) {
      if (ignore.has(norm(e.facility))) {
        skipped.push(e.facility);
        continue;
      }
      const fid = byName.get(norm(e.facility));
      if (!fid) {
        unknown.push(e.facility);
        continue;
      }
      const values = { organizationId, facilityId: fid, censusDate: parsed.date!, residents: e.residents, licensedBeds: e.licensedBeds, details: e.details, source, sourceRef: sourceRef ?? null, receivedAt: new Date() };
      await tx
        .insert(facilityCensus)
        .values(values)
        .onConflictDoUpdate({ target: [facilityCensus.facilityId, facilityCensus.censusDate], set: { residents: values.residents, licensedBeds: values.licensedBeds, details: values.details, source, sourceRef: values.sourceRef, receivedAt: values.receivedAt, updatedAt: new Date() } });
      saved.push(e.facility);
    }
    await audit(tx, ctx, { action: "census.imported", entityType: "facility_census", after: { date: parsed.date, source, buildings: saved.length, unknown, notReceived: parsed.notReceived } });
  });
  return { date: parsed.date, saved, unknown, skipped, notReceived: parsed.notReceived };
}

/** Manual backup: paste the email's table (Settings → Integrations → Census). */
export async function importCensusText(db: Db, actor: Actor, ctx: AuditContext, content: string) {
  if (!hasOrgWide(actor, "integrations.manage")) throw new AppError("Only corporate administrators can import census.", "FORBIDDEN", 403);
  if (content.length > 2_000_000) throw new AppError("That's too much text for one census report.");
  const r = await saveCensus(db, actor.organizationId, ctx, parseCensus(content), "manual");
  return { ...r, message: censusMessage(r) };
}

export function censusMessage(r: { date: string; saved: string[]; unknown: string[]; notReceived: string[] }) {
  const parts = [`Census for ${r.date} saved for ${r.saved.length} buildings.`];
  if (r.notReceived.length) parts.push(`Not received: ${r.notReceived.join(", ")}.`);
  if (r.unknown.length) parts.push(`Not matched to a facility: ${r.unknown.join(", ")}.`);
  return parts.join(" ");
}

/* ----------------------------------------------- Microsoft 365 mailbox */

export function censusMailConfig() {
  const e = (k: string) => process.env[k]?.trim() || undefined;
  return {
    tenantId: e("CENSUS_GRAPH_TENANT_ID"),
    clientId: e("CENSUS_GRAPH_CLIENT_ID"),
    clientSecret: e("CENSUS_GRAPH_CLIENT_SECRET"),
    mailbox: e("CENSUS_MAILBOX"),
    folder: e("CENSUS_FOLDER") ?? "Census",
    senders: (e("CENSUS_SENDERS") ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean),
  };
}
export const censusMailConfigured = () => {
  const c = censusMailConfig();
  return !!(c.tenantId && c.clientId && c.clientSecret && c.mailbox);
};

type GraphMessage = { id: string; subject: string; receivedDateTime: string; from?: { emailAddress?: { address?: string } }; body?: { content?: string } };

export async function graphToken(c: ReturnType<typeof censusMailConfig>, fetchImpl: typeof fetch) {
  const res = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(c.tenantId!)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.clientId!, client_secret: c.clientSecret!, scope: "https://graph.microsoft.com/.default" }),
  });
  if (!res.ok) throw new AppError(res.status === 400 || res.status === 401 ? "Microsoft 365 refused Shift HQ's sign-in for the census mailbox. Check the app registration's ID and secret." : `Microsoft 365 sign-in failed (${res.status}).`);
  return ((await res.json()) as { access_token: string }).access_token;
}

export async function graphGet<T>(path: string, token: string, fetchImpl: typeof fetch): Promise<T> {
  const res = await fetchImpl(`https://graph.microsoft.com/v1.0${path}`, { headers: { authorization: `Bearer ${token}`, prefer: 'outlook.body-content-type="html"' } });
  if (res.status === 403) throw new AppError("Microsoft 365 says Shift HQ isn't allowed to read that mailbox. The app registration needs the Mail.Read application permission (with admin consent) for the census mailbox.");
  if (res.status === 404) throw new AppError("The census mailbox wasn't found in Microsoft 365. Check CENSUS_MAILBOX.");
  if (!res.ok) throw new AppError(`Microsoft 365 returned an error (${res.status}).`);
  return (await res.json()) as T;
}

export async function findFolder(mailbox: string, name: string, token: string, fetchImpl: typeof fetch): Promise<string> {
  const q = `?$filter=${encodeURIComponent(`displayName eq '${name.replace(/'/g, "''")}'`)}&$select=id,displayName`;
  const base = `/users/${encodeURIComponent(mailbox)}`;
  for (const path of [`${base}/mailFolders${q}`, `${base}/mailFolders/inbox/childFolders${q}`]) {
    const r = await graphGet<{ value: { id: string }[] }>(path, token, fetchImpl);
    if (r.value[0]) return r.value[0].id;
  }
  throw new AppError(`No folder named "${name}" in the census mailbox (looked at the top level and inside Inbox).`);
}

/** Reads census emails received since the newest one already imported (or the last 14 days). */
export async function fetchCensusFromMailbox(db: Db, organizationId: string, opts: { fetchImpl?: typeof fetch; now?: Date } = {}) {
  const c = censusMailConfig();
  if (!censusMailConfigured()) return { ok: false as const, message: "The census mailbox isn't set up yet." };
  const fetchImpl = opts.fetchImpl ?? fetch;
  const [last] = await db.select({ at: facilityCensus.receivedAt }).from(facilityCensus).where(and(eq(facilityCensus.organizationId, organizationId), eq(facilityCensus.source, "mailbox"))).orderBy(desc(facilityCensus.receivedAt)).limit(1);
  const now = opts.now ?? new Date();
  const since = new Date(Math.min(now.getTime() - 3 * 86_400_000, last ? last.at.getTime() : now.getTime() - 14 * 86_400_000));
  try {
    const token = await graphToken(c, fetchImpl);
    const folderId = await findFolder(c.mailbox!, c.folder, token, fetchImpl);
    const r = await graphGet<{ value: GraphMessage[] }>(
      `/users/${encodeURIComponent(c.mailbox!)}/mailFolders/${encodeURIComponent(folderId)}/messages?$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}&$orderby=receivedDateTime asc&$top=50&$select=id,subject,receivedDateTime,from,body`,
      token,
      fetchImpl,
    );
    const done: string[] = [];
    const problems: string[] = [];
    const mismatched: string[] = [];
    for (const m of r.value) {
      const from = m.from?.emailAddress?.address?.toLowerCase() ?? "";
      if (c.senders.length && !c.senders.includes(from)) continue;
      if (!/census/i.test(m.subject)) continue;
      try {
        const subjectDate = parseCensusDate(m.subject);
        const parsed = parseCensus(m.body?.content ?? "", subjectDate);
        // The table's own "report for date" wins. If the subject disagrees, the sender probably re-sent an old table.
        if (subjectDate && parsed.date && subjectDate !== parsed.date) mismatched.push(`"${m.subject}" contains the table for ${parsed.date}, not ${subjectDate}; it was saved as ${parsed.date}. Ask the sender to resend ${subjectDate}.`);
        const s = await saveCensus(db, organizationId, { organizationId, actorUserId: null }, parsed, "mailbox", m.id);
        done.push(s.date);
      } catch (e) {
        problems.push(`${m.subject}: ${(e as Error).message}`);
      }
    }
    const message = (done.length ? `Census read for ${[...new Set(done)].join(", ")}.` : "No new census emails.") + (mismatched.length ? ` Note: ${mismatched.join(" ")}` : "");
    if (problems.length) log.error("census.mailbox_problems", { count: problems.length });
    if (mismatched.length) log.warn("census.date_mismatch", { count: mismatched.length });
    return { ok: true as const, message: problems.length ? `${message} Problems: ${problems.join(" ")}` : message, dates: done };
  } catch (e) {
    const message = (e as Error).message;
    log.error("census.mailbox_failed", { message });
    return { ok: false as const, message };
  }
}

/** The organization the census mailbox belongs to: CENSUS_ORGANIZATION_ID, or the only organization. */
export async function censusOrganizationId(db: Db): Promise<string | null> {
  const { organizations } = await import("@/db/schema");
  if (process.env.CENSUS_ORGANIZATION_ID) return process.env.CENSUS_ORGANIZATION_ID;
  const orgs = await db.select({ id: organizations.id }).from(organizations).limit(2);
  return orgs.length === 1 ? orgs[0].id : null;
}

/** Census by facility and day for a date range (for reports). */
export async function censusFor(db: Db, organizationId: string, facilityIds: string[], from: string, to: string) {
  if (!facilityIds.length) return [];
  return db
    .select({ facilityId: facilityCensus.facilityId, date: facilityCensus.censusDate, residents: facilityCensus.residents })
    .from(facilityCensus)
    .where(and(eq(facilityCensus.organizationId, organizationId), inArray(facilityCensus.facilityId, facilityIds), gte(facilityCensus.censusDate, from), lte(facilityCensus.censusDate, to)));
}

/** Latest census date per facility (for "census missing" warnings). */
export async function latestCensus(db: Db, organizationId: string) {
  const rows = await db.select({ facilityId: facilityCensus.facilityId, date: facilityCensus.censusDate, residents: facilityCensus.residents }).from(facilityCensus).where(eq(facilityCensus.organizationId, organizationId)).orderBy(desc(facilityCensus.censusDate));
  const out = new Map<string, { date: string; residents: number }>();
  for (const r of rows) if (!out.has(r.facilityId)) out.set(r.facilityId, { date: r.date, residents: r.residents });
  return out;
}
