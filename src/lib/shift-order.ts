/**
 * Shift order on screens (owner, 2026-12-08: "AM first, not NOC"): by start time across the
 * working day, which begins at 4 a.m., so AM (5–6 a.m.) comes first, then PM, 6–10, and NOC.
 * Same start: the shorter shift first (6p–10p before 6p–6a).
 */
const DAY_START = 4 * 60;
const mins = (t: string | null | undefined) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(t ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
export function shiftOrderKey(t: { startTime?: string | null; endTime?: string | null; sortOrder?: number | null } | null | undefined): number {
  const s = mins(t?.startTime);
  if (s === null) return 1e9 + (t?.sortOrder ?? 99);
  const e = mins(t?.endTime) ?? s;
  const len = (e - s + 1440) % 1440 || 1440;
  return ((s - DAY_START + 1440) % 1440) * 10000 + len;
}
export const compareShiftTemplates = (a: Parameters<typeof shiftOrderKey>[0], b: Parameters<typeof shiftOrderKey>[0]) => shiftOrderKey(a) - shiftOrderKey(b) || (a?.sortOrder ?? 99) - (b?.sortOrder ?? 99);
