import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { auditCtx, getActor } from "@/server/context";
import { errorMessage } from "@/server/errors";
import { exportDailyLabor, exportPositionDays, exportReport, exportStateStaffing, SHEET_KEYS, type SheetKey } from "@/server/report-exports";
import { EXPLORE_DIMS, type ExploreDim } from "@/server/report-explore";
import { parseDimensionFilter } from "@/server/report-filters";
import type { PeriodPreset } from "@/server/reports";

/** GET /api/reports/export?format=xlsx|csv&sheet=summary&preset=last_week&from=&to=&fac=&dept=&job=&dow=&emp=&by= */
export async function GET(req: Request) {
  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const q = new URL(req.url).searchParams;
  const format = q.get("format") === "csv" ? "csv" : "xlsx";
  const sheet = SHEET_KEYS.includes(q.get("sheet") as SheetKey) ? (q.get("sheet") as SheetKey) : undefined;
  try {
    const num = (k: string) => (q.get(k) ? Number(q.get(k)) : undefined);
    const out = q.get("sheet") === "state" ? await exportStateStaffing(await getDb(), actor, await auditCtx(actor), { mode: q.get("mode") === "future" ? "future" : "past", from: q.get("from") || undefined, to: q.get("to") || undefined, days: num("days"), basisDays: num("basis"), facilityIds: parseDimensionFilter(q).facilityIds }) : q.get("sheet") === "position_days" ? await exportPositionDays(await getDb(), actor, await auditCtx(actor), { jobIds: q.getAll("job").filter(Boolean), from: q.get("from") || undefined, to: q.get("to") || undefined, facilityIds: parseDimensionFilter(q).facilityIds }) : q.get("sheet") === "daily" ? await exportDailyLabor(await getDb(), actor, await auditCtx(actor), { format, date: q.get("day") || undefined, facilityIds: parseDimensionFilter(q).facilityIds }) : await exportReport(await getDb(), actor, await auditCtx(actor), {
      format,
      sheet,
      filter: { preset: (q.get("preset") as PeriodPreset) ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined, ...parseDimensionFilter(q) },
      by: EXPLORE_DIMS.includes(q.get("by") as ExploreDim) ? (q.get("by") as ExploreDim) : undefined,
    });
    return new NextResponse(typeof out.body === "string" ? out.body : new Uint8Array(out.body), {
      headers: { "Content-Type": out.contentType, "Content-Disposition": `attachment; filename="${out.filename}"`, "Cache-Control": "no-store" },
    });
  } catch (e) {
    const status = (e as { status?: number }).status ?? 400;
    return NextResponse.json({ error: errorMessage(e) }, { status });
  }
}
