/**
 * Staffing import: one spreadsheet (CSV or Excel) sets each facility's shift
 * times and how many people each job type needs per shift per day.
 *
 * Columns (header names are matched loosely, order doesn't matter):
 *   Facility | Job type | Shift | Start | End | People | Days (optional) | Filled by (optional)
 *   e.g. Bloomington | Nurse | AM | 6:00 AM | 6:00 PM | 3 | All | RN, LPN
 *
 * - Facility: name or code of an existing facility.
 * - Job type: code or name; a new job type is created if it doesn't exist.
 * - Shift: name shown on the schedule. Shifts are matched by start+end time,
 *   so the same times are never created twice.
 * - People: whole number per day (0 allowed).
 * - Days: "All" (default), "Weekdays", "Weekends", or a list like "Mon, Wed, Fri" / "Mon-Fri".
 * - Filled by: other job types whose staff can fill this job type (RN, LPN for Nurse).
 *
 * For every facility in the file, the facility's budget named "Standard staffing"
 * is updated to exactly what the file says (rows not in the file are set to 0).
 * Existing shifts are never deleted. Safe to import again.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { facilities, facilityPositions, positions, shiftTemplates, staffingBudgetRequirements, staffingBudgetTemplates } from "@/db/schema";
import { localDate, weekStartOf } from "@/lib/tz";
import { WEEK_START_DAY } from "./schedules";
import { audit, type AuditContext } from "../audit";
import { AppError } from "../errors";
import { hasOrgWide, type Actor } from "../rbac/access";
import { bucketForTemplate } from "../report-daily";

export const STANDARD_BUDGET_NAME = "Standard staffing";
/** A row's shift: its times plus the Daily labor column its name puts it in. */
const shiftKey = (r: { shift: string; start: string; end: string }) => `${r.start}|${r.end}|${bucketForTemplate({ code: "", name: r.shift, startTime: r.start, endTime: r.end })}`;

export interface StaffingRow {
  line: number;
  facility: string;
  jobType: string;
  shift: string;
  start: string; // HH:MM
  end: string; // HH:MM
  people: number;
  days: number[]; // 0 = Sunday
  filledBy: string[];
}

/* ------------------------------------------------------------ parsing */

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === "," || ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** "6a", "6:00 AM", "18:00", "5:30a", "noon" -> "HH:MM". */
export function parseTime(raw: string): string | null {
  const v = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (v === "noon") return "12:00";
  if (v === "midnight") return "00:00";
  const m = /^(\d{1,2})(?::?(\d{2}))?(a|am|p|pm)?$/.exec(v);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    if (m[3].startsWith("p") && h !== 12) h += 12;
    if (m[3].startsWith("a") && h === 12) h = 0;
  }
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

const DAY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export function parseDays(raw: string): number[] | null {
  const v = raw.trim().toLowerCase();
  if (!v || v === "all" || v === "daily" || v === "every day") return [0, 1, 2, 3, 4, 5, 6];
  if (v === "weekdays") return [1, 2, 3, 4, 5];
  if (v === "weekends") return [0, 6];
  const out = new Set<number>();
  for (const part of v.split(/[,;/ ]+/).filter(Boolean)) {
    const range = part.split("-");
    const idx = (d: string) => DAY.indexOf(d.slice(0, 3));
    if (range.length === 2) {
      const a = idx(range[0]);
      const b = idx(range[1]);
      if (a < 0 || b < 0) return null;
      for (let d = a; ; d = (d + 1) % 7) {
        out.add(d);
        if (d === b) break;
      }
    } else {
      const d = idx(part);
      if (d < 0) return null;
      out.add(d);
    }
  }
  return [...out].sort();
}

const HEADERS: Record<keyof Omit<StaffingRow, "line">, RegExp> = {
  facility: /^(facility|building)/,
  jobType: /^(job|role|position|classification)/,
  shift: /^shift/,
  start: /^start/,
  end: /^end/,
  people: /^(people|count|staff|number|#)/,
  days: /^days?/,
  filledBy: /^(filled|also|can be filled)/,
};

export function rowsFromTable(table: string[][]): { rows: StaffingRow[]; errors: string[] } {
  const errors: string[] = [];
  if (!table.length) return { rows: [], errors: ["The file is empty."] };
  const header = table[0].map((h) => h.trim().toLowerCase());
  const col = Object.fromEntries(Object.entries(HEADERS).map(([k, re]) => [k, header.findIndex((h) => re.test(h))])) as Record<keyof typeof HEADERS, number>;
  const missing = (["facility", "jobType", "shift", "start", "end", "people"] as const).filter((k) => col[k] < 0);
  if (missing.length) return { rows: [], errors: [`Missing column(s): ${missing.map((m) => ({ facility: "Facility", jobType: "Job type", shift: "Shift", start: "Start", end: "End", people: "People" })[m]).join(", ")}. The first row must be the column names.`] };
  const rows: StaffingRow[] = [];
  table.slice(1).forEach((r, i) => {
    const line = i + 2;
    const get = (k: keyof typeof HEADERS) => (col[k] >= 0 ? (r[col[k]] ?? "").trim() : "");
    const start = parseTime(get("start"));
    const end = parseTime(get("end"));
    const peopleRaw = get("people") || "0";
    const people = Number(peopleRaw);
    const days = parseDays(get("days"));
    const problems: string[] = [];
    if (!get("facility")) problems.push("no facility");
    if (!get("jobType")) problems.push("no job type");
    if (!get("shift")) problems.push("no shift name");
    if (!start) problems.push(`start time "${get("start")}" isn't a time`);
    if (!end) problems.push(`end time "${get("end")}" isn't a time`);
    if (start && end && start === end) problems.push("start and end are the same");
    if (!Number.isInteger(people) || people < 0 || people > 99) problems.push(`people "${peopleRaw}" must be a whole number from 0 to 99`);
    if (!days) problems.push(`days "${get("days")}" not understood`);
    if (problems.length) errors.push(`Row ${line}: ${problems.join("; ")}.`);
    else rows.push({ line, facility: get("facility"), jobType: get("jobType"), shift: get("shift"), start: start!, end: end!, people, days: days!, filledBy: get("filledBy").split(/[,;]+/).map((x) => x.trim()).filter(Boolean) });
  });
  return { rows, errors };
}

export async function tableFromFile(name: string, bytes: ArrayBuffer): Promise<string[][]> {
  if (/\.xlsx$/i.test(name)) {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes);
    const ws = wb.worksheets[0];
    if (!ws) return [];
    const out: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, i) => {
        const v = cell.value as unknown;
        let s: string;
        if (v instanceof Date) s = `${String(v.getUTCHours()).padStart(2, "0")}:${String(v.getUTCMinutes()).padStart(2, "0")}`;
        else if (typeof v === "number" && v > 0 && v < 1) {
          const m = Math.round(v * 24 * 60); // Excel time fraction
          s = `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
        } else s = cell.text ?? String(v ?? "");
        cells[i - 1] = s;
      });
      out.push(Array.from(cells, (c) => c ?? ""));
    });
    return out;
  }
  if (/\.(csv|txt|tsv)$/i.test(name)) return parseCsv(new TextDecoder().decode(bytes));
  throw new AppError("Upload a .csv or .xlsx file.");
}

/* ------------------------------------------------------------- apply */

const codeFrom = (name: string, taken: Set<string>) => {
  const base = (name.toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 8) || "SHIFT");
  let c = base;
  for (let n = 2; taken.has(c); n++) c = `${base.slice(0, 8)}${n}`;
  taken.add(c);
  return c;
};

export async function importStaffing(db: Db, actor: Actor, ctx: AuditContext, rows: StaffingRow[], opts: { now?: Date } = {}) {
  if (!hasOrgWide(actor, "budgets.manage") || !hasOrgWide(actor, "facilities.manage")) throw new AppError("Only corporate administrators can import staffing.", "FORBIDDEN", 403);
  if (!rows.length) throw new AppError("The file has no staffing rows.");
  const facRows = await db.select().from(facilities).where(eq(facilities.organizationId, actor.organizationId));
  const facOf = (v: string) => facRows.find((f) => f.name.toLowerCase() === v.toLowerCase() || f.code.toLowerCase() === v.toLowerCase());
  const unknown = [...new Set(rows.filter((r) => !facOf(r.facility)).map((r) => r.facility))];
  if (unknown.length) throw new AppError(`These facilities don't exist yet: ${unknown.join(", ")}. Add them first (or check the spelling).`);
  const dupes = new Map<string, number>();
  for (const r of rows) {
    const k = `${facOf(r.facility)!.id}|${r.jobType.toLowerCase()}|${r.start}|${r.end}`;
    for (const d of r.days) dupes.set(`${k}|${d}`, (dupes.get(`${k}|${d}`) ?? 0) + 1);
  }
  const dup = [...dupes].find(([, n]) => n > 1);
  if (dup) throw new AppError(`The same facility, job type and shift appears twice for one day (rows ${rows.filter((r) => dup[0].startsWith(`${facOf(r.facility)!.id}|${r.jobType.toLowerCase()}|${r.start}|${r.end}`)).map((r) => r.line).join(", ")}). Combine them into one row.`);

  const counts = { facilities: 0, shiftsCreated: 0, jobTypesCreated: 0, budgetCells: 0 };
  const created: string[] = [];
  await db.transaction(async (tx) => {
    const posRows = await tx.select().from(positions).where(eq(positions.organizationId, actor.organizationId));
    const posCodes = new Set(posRows.map((p) => p.code));
    const posOf = (v: string) => posRows.find((p) => p.code.toLowerCase() === v.toLowerCase() || p.name.toLowerCase() === v.toLowerCase());
    for (const name of [...new Set(rows.flatMap((r) => [r.jobType, ...r.filledBy]))]) {
      if (posOf(name)) continue;
      const code = (/^[A-Za-z0-9]{2,8}$/.test(name) ? name.toUpperCase() : name.toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 8)) || "JOB";
      let c = code;
      for (let n = 2; posCodes.has(c); n++) c = `${code.slice(0, 8)}${n}`;
      posCodes.add(c);
      const [p] = await tx.insert(positions).values({ organizationId: actor.organizationId, code: c, name, isClinical: /nurs|cna|rn|lpn/i.test(name), sortOrder: posRows.length }).returning();
      posRows.push(p);
      counts.jobTypesCreated++;
      created.push(name);
    }
    // "Filled by": e.g. RN and LPN also fill Nurse.
    for (const r of rows) {
      const target = posOf(r.jobType)!;
      for (const fb of r.filledBy) {
        const p = posOf(fb)!;
        if (p.id !== target.id && !(p.alsoFills ?? []).includes(target.id)) {
          p.alsoFills = [...(p.alsoFills ?? []), target.id];
          await tx.update(positions).set({ alsoFills: p.alsoFills }).where(eq(positions.id, p.id));
        }
      }
    }

    // Budgets start on the first day of the current schedule week (Sunday), so this week's
    // schedule and reports are covered from day one (not just from the import date).
    const today = localDate(opts.now ?? new Date(), facRows[0]?.timezone ?? "America/Chicago");
    const weekStart = weekStartOf(today, WEEK_START_DAY);
    for (const fid of [...new Set(rows.map((r) => facOf(r.facility)!.id))]) {
      const f = facRows.find((x) => x.id === fid)!;
      const mine = rows.filter((r) => facOf(r.facility)!.id === fid);
      counts.facilities++;
      // Shift templates, matched by time and report column: a nurse "NOC 4" and a CNA "6-10" at the
      // same times are kept apart, so Daily labor counts each in the column its name says.
      const st = await tx.select().from(shiftTemplates).where(eq(shiftTemplates.facilityId, fid));
      const codes = new Set(st.map((s) => s.code));
      const shiftFor = new Map<string, string>();
      const col = (t: { code: string; name: string; startTime: string; endTime: string }) => bucketForTemplate({ ...t, startTime: t.startTime.slice(0, 5), endTime: t.endTime.slice(0, 5) });
      for (const r of mine) {
        const key = shiftKey(r);
        if (shiftFor.has(key)) continue;
        const want = col({ code: "", name: r.shift, startTime: r.start, endTime: r.end });
        const same = st.filter((x) => x.startTime.slice(0, 5) === r.start && x.endTime.slice(0, 5) === r.end);
        let s = same.find((x) => col(x) === want);
        if (!s) {
          [s] = await tx.insert(shiftTemplates).values({ facilityId: fid, code: codeFrom(r.shift, codes), name: r.shift.slice(0, 40), startTime: r.start, endTime: r.end, unpaidBreakMinutes: 0, sortOrder: st.length, createdBy: actor.userId, updatedBy: actor.userId }).returning();
          st.push(s);
          counts.shiftsCreated++;
        } else if (!s.isActive) await tx.update(shiftTemplates).set({ isActive: true }).where(eq(shiftTemplates.id, s.id));
        shiftFor.set(key, s.id);
      }
      // Job types enabled at the facility.
      for (const pid of [...new Set(mine.map((r) => posOf(r.jobType)!.id))]) await tx.insert(facilityPositions).values({ facilityId: fid, positionId: pid }).onConflictDoNothing();
      // The facility's "Standard staffing" budget.
      let [tpl] = await tx.select().from(staffingBudgetTemplates).where(and(eq(staffingBudgetTemplates.facilityId, fid), eq(staffingBudgetTemplates.name, STANDARD_BUDGET_NAME), sql`${staffingBudgetTemplates.departmentId} is null`));
      if (!tpl) {
        [tpl] = await tx.insert(staffingBudgetTemplates).values({ facilityId: fid, departmentId: null, name: STANDARD_BUDGET_NAME, effectiveFrom: weekStart, createdBy: actor.userId, updatedBy: actor.userId }).returning();
        await audit(tx, ctx, { action: "budget.created", entityType: "staffing_budget", entityId: tpl.id, facilityId: fid, after: { name: tpl.name, source: "staffing_import" } });
      } else {
        // An import earlier this week started the budget mid-week: start it on the week's first day instead.
        const patch = { ...(!tpl.isActive ? { isActive: true } : {}), ...(tpl.effectiveFrom > weekStart && tpl.effectiveFrom <= today ? { effectiveFrom: weekStart } : {}) };
        if (Object.keys(patch).length) await tx.update(staffingBudgetTemplates).set(patch).where(eq(staffingBudgetTemplates.id, tpl.id));
      }
      const want = new Map<string, number>();
      for (const r of mine) for (const d of r.days) want.set(`${posOf(r.jobType)!.id}|${shiftFor.get(shiftKey(r))}|${d}`, r.people);
      const existing = await tx.select().from(staffingBudgetRequirements).where(and(eq(staffingBudgetRequirements.templateId, tpl.id), sql`${staffingBudgetRequirements.unitId} is null`));
      const seen = new Set<string>();
      for (const e of existing) {
        const k = `${e.positionId}|${e.shiftTemplateId}|${e.dayOfWeek}`;
        seen.add(k);
        const n = want.get(k) ?? 0;
        if (n !== e.requiredCount) {
          await tx.update(staffingBudgetRequirements).set({ requiredCount: n }).where(eq(staffingBudgetRequirements.id, e.id));
          counts.budgetCells++;
        }
      }
      for (const [k, n] of want) {
        if (seen.has(k) || n === 0) continue;
        const [positionId, shiftTemplateId, d] = k.split("|");
        await tx.insert(staffingBudgetRequirements).values({ templateId: tpl.id, unitId: null, positionId, shiftTemplateId, dayOfWeek: Number(d), requiredCount: n });
        counts.budgetCells++;
      }
      await audit(tx, ctx, { action: "budget.imported", entityType: "staffing_budget", entityId: tpl.id, facilityId: f.id, after: { rows: mine.length } });
    }
  });
  return {
    counts,
    message: `Staffing imported for ${counts.facilities} ${counts.facilities === 1 ? "facility" : "facilities"}: ${counts.shiftsCreated} shift times added, ${counts.budgetCells} staffing numbers set${created.length ? `, new job types: ${created.join(", ")}` : ""}. Next: open a facility's Schedule to build a week.`,
  };
}
