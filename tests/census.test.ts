import fs from "node:fs";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db";
import { facilityCensus } from "@/db/schema";
import { fetchCensusFromMailbox, importCensusText, parseCensus, parseCensusDate, saveCensus } from "@/server/census";
import { actorFor, ctxFor, demoDb, facilityByCode } from "./helpers";

// Synthetic copy of the corporate census email's layout (no real numbers, no residents).
const HTML = fs.readFileSync("tests/fixtures/census-email.html", "utf8");

describe("census email parsing", () => {
  it("reads the date, one row per building with region, skips subtotals, and lists buildings not received", () => {
    const p = parseCensus(HTML);
    expect(p.date).toBe("2026-11-29");
    expect(p.entries.map((e) => [e.facility, e.residents, e.licensedBeds, e.region])).toEqual([
      ["Maple Grove Health & Rehabilitation", 71, 80, "REGION (1)"],
      ["Cedar Ridge Care Center", 89, 100, "REGION (1)"],
      ["Estates of Nowhere", 27, 27, "REGION (2)"],
      ["Some Other Place", 40, 50, "REGION (2)"],
    ]);
    expect(p.entries[0].details).toMatchObject({ MCR: 9, Medicaid: 40, "% IN HOUSE": 88.8 });
    expect(p.notReceived).toEqual(["Oak Hollow Skilled Nursing"]);
  });

  it("reads a pasted (tab-separated) copy and subject dates", () => {
    const text = ["CENSUS REPORT FOR DATE:\t11/30/2026", "REGION\tFACILITY NAME\tLIC\tENDING CENSUS IN HOUSE", "REGION (1)\t\t\t", "\tCedar Ridge Care Center\t100\t88"].join("\n");
    expect(parseCensus(text).entries[0]).toMatchObject({ facility: "Cedar Ridge Care Center", residents: 88 });
    expect(parseCensus(text).date).toBe("2026-11-30");
    expect(parseCensusDate("Goldwater Corporate Census 11/29/26")).toBe("2026-11-29");
    expect(() => parseCensus("hello")).toThrow(/census report/);
  });
});

describe("saving census", () => {
  let db: Db;
  let orgId: string;
  beforeAll(async () => {
    ({ db, orgId } = await demoDb());
  });

  it("matches buildings by name, skips ignored ones, reports unknown ones, and re-importing a day replaces it", async () => {
    vi.stubEnv("AOD_IGNORE_FACILITIES", "Estates of Nowhere");
    try {
      const r = await saveCensus(db, orgId, { organizationId: orgId }, parseCensus(HTML), "manual");
      expect(r.saved).toEqual(["Maple Grove Health & Rehabilitation", "Cedar Ridge Care Center"]);
      expect(r.skipped).toEqual(["Estates of Nowhere"]);
      expect(r.unknown).toEqual(["Some Other Place"]);
      const mgr = await facilityByCode(db, "MGR");
      await saveCensus(db, orgId, { organizationId: orgId }, parseCensus(HTML.replace(">71<", ">74<")), "manual");
      const rows = await db.select().from(facilityCensus).where(and(eq(facilityCensus.facilityId, mgr.id), eq(facilityCensus.censusDate, "2026-11-29")));
      expect(rows.map((x) => x.residents)).toEqual([74]);
      expect(Object.values(rows[0].details as Record<string, unknown>).every((v) => typeof v === "number")).toBe(true); // numbers only
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("only corporate administrators can paste a census", async () => {
    const sched = await actorFor(db, "scheduler@demo.test");
    await expect(importCensusText(db, sched, ctxFor(sched), HTML)).rejects.toThrow(/corporate administrators/);
  });

  it("reads new census emails from the Microsoft 365 folder (allowed senders only)", async () => {
    vi.stubEnv("CENSUS_GRAPH_TENANT_ID", "t");
    vi.stubEnv("CENSUS_GRAPH_CLIENT_ID", "c");
    vi.stubEnv("CENSUS_GRAPH_CLIENT_SECRET", "s");
    vi.stubEnv("CENSUS_MAILBOX", "owner@example.com");
    vi.stubEnv("CENSUS_SENDERS", "census@example.com");
    const calls: string[] = [];
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("login.microsoftonline.com")) return json({ access_token: "tok" });
      if (u.includes("/mailFolders?") || (u.includes("/mailFolders/inbox/childFolders") && false)) return json({ value: [{ id: "F1" }] });
      if (u.includes("/mailFolders/F1/messages")) {
        return json({
          value: [
            { id: "m1", subject: "Goldwater Corporate Census 11/30/26", receivedDateTime: "2026-12-01T15:34:00Z", from: { emailAddress: { address: "census@example.com" } }, body: { content: HTML.replace("11/29/2026", "11/30/2026") } },
            { id: "m2", subject: "Goldwater Corporate Census 11/30/26", receivedDateTime: "2026-12-01T16:00:00Z", from: { emailAddress: { address: "someone@else.com" } }, body: { content: HTML } },
            // The sender re-sent yesterday's table under a new subject date: saved under the table's date, and flagged.
            { id: "m3", subject: "Goldwater Corporate Census 12/1/26", receivedDateTime: "2026-12-02T15:30:00Z", from: { emailAddress: { address: "census@example.com" } }, body: { content: HTML.replace("11/29/2026", "11/30/2026") } },
          ],
        });
      }
      return json({}, 404);
    }) as typeof fetch;
    try {
      const r = await fetchCensusFromMailbox(db, orgId, { fetchImpl, now: new Date("2026-12-01T17:00:00Z") });
      expect(r).toMatchObject({ ok: true, dates: ["2026-11-30", "2026-11-30"] });
      expect(r.message).toMatch(/contains the table for 2026-11-30, not 2026-12-01/);
      expect(await db.select().from(facilityCensus).where(eq(facilityCensus.censusDate, "2026-12-01"))).toHaveLength(0);
      expect(calls.some((u) => u.includes("users/owner%40example.com/mailFolders"))).toBe(true);
      const [row] = await db.select().from(facilityCensus).where(and(eq(facilityCensus.censusDate, "2026-11-30"), eq(facilityCensus.source, "mailbox")));
      expect(row.sourceRef).toBe("m3");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
