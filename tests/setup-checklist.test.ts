import { describe, expect, it } from "vitest";
import { setupChecklist } from "@/server/setup-checklist";
import { confirmRules } from "@/server/scheduling/rule-settings";
import { actorFor, ctxFor, demoDb } from "./helpers";

describe("setup checklist", () => {
  it("is for corporate administrators only and ticks steps off from real data", async () => {
    const { db } = await demoDb();
    const corp = await actorFor(db, "corporate@demo.test");
    const sched = await actorFor(db, "scheduler@demo.test");
    expect(await setupChecklist(db, sched)).toBeNull();
    const before = (await setupChecklist(db, corp))!;
    expect(before.map((s) => s.key)).toEqual(["rules", "paycor", "aod", "budgets", "jobs", "schedule", "users", "pool", "addresses"]);
    expect(before.find((s) => s.key === "rules")!.done).toBe(false);
    expect(before.find((s) => s.key === "paycor")!.done).toBe(false); // demo data doesn't count as connected
    expect(before.find((s) => s.key === "users")!.done).toBe(true); // the demo has schedulers etc.
    await confirmRules(db, corp, ctxFor(corp), "Reviewed with HR against Illinois rules");
    expect((await setupChecklist(db, corp))!.find((s) => s.key === "rules")!.done).toBe(true);
  });
});
