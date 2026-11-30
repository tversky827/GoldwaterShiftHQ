/**
 * EXAMPLE default rules. These are starting points, not legal advice. They
 * stay "unconfirmed" (shown in the UI) until a Corporate Admin reviews them
 * against state law and contracts and clicks Confirm (decision A2).
 */
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/db";
import { overtimeRules, schedulingRules } from "@/db/schema";

type R = typeof schedulingRules.$inferInsert;

export const DEFAULT_RULES: Omit<R, "organizationId">[] = [
  { ruleType: "overlapping_shifts", name: "No overlapping shifts", outcome: "hard_block", overridable: false, params: {}, priority: 10 },
  { ruleType: "facility_authorization", name: "Authorized for facility", outcome: "hard_block", overridable: false, params: {}, priority: 20 },
  { ruleType: "position_qualification", name: "Qualified for position", outcome: "hard_block", overridable: false, params: {}, priority: 30 },
  { ruleType: "credential_required", name: "Required credentials current", outcome: "hard_block", overridable: false, params: {}, priority: 40 },
  { ruleType: "min_rest_hours", name: "Minimum rest between shifts", outcome: "approval_required", overridable: true, params: { hours: 8 }, priority: 50 },
  { ruleType: "max_daily_hours", name: "Maximum hours per day", outcome: "hard_block", overridable: true, overridePermission: "rules.override", params: { hours: 16 }, priority: 60 },
  { ruleType: "max_weekly_hours", name: "Maximum hours per week", outcome: "hard_block", overridable: true, overridePermission: "rules.override", params: { hours: 60 }, priority: 70 },
  { ruleType: "max_consecutive_days", name: "Maximum consecutive days", outcome: "warning", overridable: true, params: { days: 6 }, priority: 80 },
  { ruleType: "employment_classification", name: "Hours guideline by employment type", outcome: "warning", overridable: true, params: { maxWeeklyHours: { part_time: 32 } }, priority: 90 },
  { ruleType: "availability", name: "Respect employee availability", outcome: "warning", overridable: true, params: {}, priority: 100 },
];

type OtInsert = typeof overtimeRules.$inferInsert;
export interface RuleProfile {
  label: string;
  rules: Partial<Record<string, Partial<Pick<R, "outcome" | "overridable" | "isActive" | "params">>>>;
  overtime: Partial<Pick<OtInsert, "weeklyThresholdHours" | "warningAtHours" | "workweekStartDay" | "outcome" | "overridable">>;
}

/**
 * An organization's own answers, applied when its rules are first created
 * (bootstrap --rules <name>). They still show as "unconfirmed" until a
 * Corporate Admin clicks Confirm in Settings > Rules.
 */
export const RULE_PROFILES: Record<string, RuleProfile> = {
  // Owner's answers, 2026-11-30.
  goldwater: {
    label: "Goldwater Care (owner's answers, 2026-11-30)",
    rules: {
      min_rest_hours: { isActive: false }, // no minimum-rest check
      max_daily_hours: { outcome: "hard_block", overridable: true, params: { hours: 16 } },
      max_weekly_hours: { isActive: false }, // no weekly maximum; only the overtime warning
      max_consecutive_days: { outcome: "warning", params: { days: 5 } },
      employment_classification: { isActive: false }, // no part-time hours guideline
      availability: { outcome: "warning" },
    },
    // Overtime after 40 h in a Sunday-Saturday workweek: warning only, no early heads-up.
    overtime: { weeklyThresholdHours: "40", warningAtHours: null, workweekStartDay: 0, outcome: "warning", overridable: true },
  },
};

export async function seedDefaultRules(db: Db, organizationId: string, profile?: RuleProfile) {
  for (const base of DEFAULT_RULES) {
    const r = { ...base, ...(profile?.rules[base.ruleType] ?? {}) };
    const [existing] = await db
      .select({ id: schedulingRules.id })
      .from(schedulingRules)
      .where(and(eq(schedulingRules.organizationId, organizationId), eq(schedulingRules.ruleType, r.ruleType), isNull(schedulingRules.facilityId)));
    if (!existing) await db.insert(schedulingRules).values({ ...r, organizationId });
  }
  const [ot] = await db.select({ id: overtimeRules.id }).from(overtimeRules).where(and(eq(overtimeRules.organizationId, organizationId), isNull(overtimeRules.facilityId)));
  if (!ot) {
    await db.insert(overtimeRules).values({
      organizationId,
      name: "Weekly overtime",
      weeklyThresholdHours: "40",
      warningAtHours: "36",
      workweekStartDay: 0,
      outcome: "approval_required",
      overridable: true,
      ...(profile?.overtime ?? {}),
    });
  }
}
