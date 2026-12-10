import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { timekeepingRecords } from "@/db/schema";
import { addDaysStr, localDate, zonedToUtc } from "@/lib/tz";
import { pairTransactions } from "@/server/integrations/aod/soap";
import { syncAodTimekeeping } from "@/server/integrations/aod/sync";
import type { AodSource } from "@/server/integrations/aod/types";
import { demoDb } from "./helpers";

const TZ = "America/Chicago";
const row = (emp: string, ts: string) => ({ EmpID: emp, Filekey: `f${emp}`, TimeStamp: `${ts}:00:000`, TransType: "0", WGDescr: "Maple Grove-Nursing-CNA-x" });
/** A night worker: 6 p.m. in, lunch 12–12:30 a.m., 6:30 a.m. out, every night. */
const nights = (emp: string, firstDay: string, n: number) =>
  Array.from({ length: n }, (_, i) => {
    const d = addDaysStr(firstDay, i);
    const next = addDaysStr(d, 1);
    return [row(emp, `${d} 18:00`), row(emp, `${next} 00:00`), row(emp, `${next} 00:30`), row(emp, `${next} 06:30`)];
  }).flat();
const fmt = (s: { punchIn?: string; punchOut?: string }) => `${s.punchIn ? localTime(s.punchIn) : "?"}-${s.punchOut ? localTime(s.punchOut) : "?"}`;
const localTime = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

describe("AOD punch pairing", () => {
  it("reads a list that starts with a clock-out (a night shift begun earlier) the right way round", () => {
    const rows = [row("1", "2026-12-01 06:30"), ...nights("1", "2026-12-01", 3)];
    const segs = pairTransactions(rows as never, TZ).filter((s) => s.punchIn);
    expect(segs.map(fmt)).toEqual(["18:00-00:00", "00:30-06:30", "18:00-00:00", "00:30-06:30", "18:00-00:00", "00:30-06:30"]);
    expect(new Set(segs.map((s) => s.workDate))).toEqual(new Set(["2026-12-01", "2026-12-02", "2026-12-03"]));
  });

  it("starts afresh after a long gap (a day off) even if a punch was missed before it", () => {
    // A forgotten clock-out on the 1st, two days off, then normal day shifts.
    const rows = [row("2", "2026-12-01 06:00"), row("2", "2026-12-04 06:00"), row("2", "2026-12-04 14:30"), row("2", "2026-12-05 06:00"), row("2", "2026-12-05 14:30")];
    const segs = pairTransactions(rows as never, TZ);
    expect(segs.filter((s) => s.punchIn && s.punchOut).map(fmt)).toEqual(["06:00-14:30", "06:00-14:30"]);
    expect(segs.filter((s) => !s.punchOut)).toHaveLength(1);
  });
});

describe("AOD sync with plain punches", () => {
  let db: Db;
  let orgId: string;
  beforeAll(async () => {
    ({ db, orgId } = await demoDb());
  });

  it("pairs with a week of earlier punches as context and removes wrongly paired shifts saved before", async () => {
    const today = localDate(new Date(), TZ);
    const all = nights("777001", addDaysStr(today, -25), 25);
    const src: AodSource = {
      label: "Test AOD",
      isDemo: true,
      testConnection: async () => ({ ok: true, message: "ok" }) as never,
      fetchEmployees: async () => [],
      fetchAttendance: async () => {
        throw new Error("not used");
      },
      fetchPunches: async (from) => all.filter((r) => r.TimeStamp.slice(0, 10) === localDate(from, TZ)),
      pairPunches: (rows) => pairTransactions(rows as never, TZ),
    };
    // A shift an older import paired the wrong way round (6:30 a.m. - 6 p.m., the time between two nights).
    const d = addDaysStr(today, -3);
    await db.insert(timekeepingRecords).values({ organizationId: orgId, source: "aod", externalId: "phantom-1", externalEmployeeKey: "777001", workDate: d, punchIn: zonedToUtc(d, "06:30", TZ), punchOut: zonedToUtc(d, "18:00", TZ), hours: "11.5" });

    const out = await syncAodTimekeeping(db, { organizationId: orgId, source: src, trigger: "manual", days: 7 });
    expect(out.ok).toBe(true);
    const rows = await db.select().from(timekeepingRecords).where(and(eq(timekeepingRecords.organizationId, orgId), eq(timekeepingRecords.externalEmployeeKey, "777001")));
    expect(rows.find((r) => r.externalId === "phantom-1")).toBeUndefined();
    const starts = new Set(rows.map((r) => localTime(r.punchIn!.toISOString())));
    expect(starts).toEqual(new Set(["18:00", "00:30"]));
    // Each night is dated by the evening it started.
    for (const r of rows) {
      const t = localTime(r.punchIn!.toISOString());
      expect(r.workDate).toBe(t === "18:00" ? localDate(r.punchIn!, TZ) : addDaysStr(localDate(r.punchIn!, TZ), -1));
    }
  });
});
