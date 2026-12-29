"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/ui/action-form";
import { runAction } from "@/server/context";
import { createPosition, positionInput, renamePosition, setPositionAlsoFills, setPositionStateAssumedHours, setPositionStateStaffing } from "@/server/facilities";
import { importAodStructure, saveMapping, syncNow, testConnection, type Provider } from "@/server/integrations";
import { appBaseUrl } from "@/server/integrations/config";
import { emailInvitation, grantRole, inviteUser, inviteUserInput, resendInvitation, revokeRole, setRolePermissions, setUserDisabled } from "@/server/users";
import { parseForm } from "@/server/validation";

/** Tells the admin whether the invitation was emailed; the link is always shown as a fallback. */
function inviteMessage(lead: string, mail: { sent: boolean; error?: string; email?: string }) {
  if (mail.sent) return `${lead} Invitation emailed to ${mail.email}. You can also share this one-time link:`;
  if (mail.error && mail.error !== "Email isn't set up yet.") return `${lead} The invitation email couldn't be sent (${mail.error}). Share this one-time link instead:`;
  return `${lead} Share this one-time link so they can set a password:`;
}

export async function sendTestEmailAction(_: FormState): Promise<FormState> {
  return runAction(async ({ actor }) => {
    const { sendEmailNow } = await import("@/server/notifications");
    const r = await sendEmailNow(
      { userId: actor.userId, email: actor.email, displayName: actor.displayName },
      { title: "Test email from Shift HQ", body: "If you can read this, Shift HQ can send email. Invitations and shift alerts will look like this.", link: `${appBaseUrl()}/settings/integrations`, ctaLabel: "Open Shift HQ", footer: "You received this because you clicked “Send me a test email” in Shift HQ." },
    );
    return r.sent ? { ok: true, message: `Test email sent to ${actor.email}. Check your inbox (and the junk folder the first time).` } : { ok: false, error: r.error ?? "The email couldn't be sent." };
  });
}

export async function sendTestTextAction(_: FormState): Promise<FormState> {
  return runAction(async ({ db, actor }) => {
    const { eq } = await import("drizzle-orm");
    const { users } = await import("@/db/schema");
    const { sendSmsNow } = await import("@/server/notifications");
    const [u] = await db.select({ mobilePhone: users.mobilePhone }).from(users).where(eq(users.id, actor.userId));
    if (!u?.mobilePhone) return { ok: false, error: "Add your mobile number first: Settings → My notifications." };
    const r = await sendSmsNow(
      { userId: actor.userId, email: actor.email, displayName: actor.displayName, mobilePhone: u.mobilePhone },
      { title: "Test text", body: "If you got this, Shift HQ can send texts.", link: `${appBaseUrl()}/settings/integrations` },
    );
    return r.sent ? { ok: true, message: `Test text sent to the number ending ${u.mobilePhone.slice(-4)}. It can take a minute to arrive.` } : { ok: false, error: r.error ?? "The text couldn't be sent." };
  });
}

export async function inviteUserAction(_: FormState, fd: FormData): Promise<FormState> {
  const parsed = parseForm(inviteUserInput, fd);
  if (!parsed.ok) return parsed;
  const res = await runAction(async ({ db, actor, audit }) => {
    const { userId, token } = await inviteUser(db, actor, audit, parsed.data);
    const mail = await emailInvitation(db, actor, audit, userId, token);
    return { ok: true, message: inviteMessage("User created.", mail), data: { link: `${appBaseUrl()}/invite/${token}` } };
  });
  revalidatePath("/settings/users");
  return res;
}

export async function resendInviteAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    const userId = String(fd.get("userId"));
    const token = await resendInvitation(db, actor, audit, userId);
    const mail = await emailInvitation(db, actor, audit, userId, token);
    return { ok: true, message: inviteMessage("New invitation created (the old link no longer works).", mail), data: { link: `${appBaseUrl()}/invite/${token}` } };
  });
  return res;
}

export async function grantRoleAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    await grantRole(db, actor, audit, String(fd.get("userId")), String(fd.get("roleId")), String(fd.get("scopeType")), String(fd.get("facilityId") || "") || undefined, String(fd.get("departmentId") || "") || undefined);
    return { ok: true, message: "Role added." };
  });
  revalidatePath("/settings/users");
  return res;
}

export async function revokeRoleAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    await revokeRole(db, actor, audit, String(fd.get("userRoleId")));
  });
  revalidatePath("/settings/users");
  return res;
}

export async function setUserDisabledAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    await setUserDisabled(db, actor, audit, String(fd.get("userId")), fd.get("disabled") === "true");
  });
  revalidatePath("/settings/users");
  return res;
}

export async function setRolePermissionsAction(_: FormState, fd: FormData): Promise<FormState> {
  const roleId = String(fd.get("roleId"));
  const res = await runAction(async ({ db, actor, audit }) => {
    await setRolePermissions(db, actor, audit, roleId, fd.getAll("permission").map(String));
    return { ok: true, message: "Permissions saved. They apply the next time each user loads a page." };
  });
  revalidatePath("/settings/roles");
  return res;
}

export async function testConnectionAction(_: FormState, fd: FormData): Promise<FormState> {
  const provider = String(fd.get("provider")) as Provider;
  const res = await runAction(async ({ db, actor, audit }) => {
    const r = await testConnection(db, actor, audit, provider);
    const details = r.details ? ` ${Object.entries(r.details).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") || "none" : String(v)}`).join(" · ")}` : "";
    return r.ok ? { ok: true, message: r.message + details } : { ok: false, error: r.message + details };
  });
  revalidatePath("/settings/integrations");
  return res;
}

export async function syncNowAction(_: FormState, fd: FormData): Promise<FormState> {
  const provider = String(fd.get("provider")) as Provider;
  const res = await runAction(async ({ db, actor, audit }) => {
    const r = await syncNow(db, actor, audit, provider);
    return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message };
  });
  revalidatePath("/settings/integrations");
  revalidatePath("/employees");
  return res;
}

export async function checkCensusAction(_: FormState): Promise<FormState> {
  const res = await runAction(async ({ db, actor }) => {
    const { fetchCensusFromMailbox } = await import("@/server/census");
    const { hasOrgWide } = await import("@/server/rbac/access");
    if (!hasOrgWide(actor, "integrations.manage")) return { ok: false, error: "Only corporate administrators can do this." };
    const r = await fetchCensusFromMailbox(db, actor.organizationId);
    return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message };
  });
  revalidatePath("/settings/integrations");
  return res;
}

export async function pasteCensusAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    const { importCensusText } = await import("@/server/census");
    const r = await importCensusText(db, actor, audit, String(fd.get("content") ?? ""));
    return { ok: true, message: r.message };
  });
  revalidatePath("/settings/integrations");
  return res;
}

export async function checkAgencyAction(_: FormState): Promise<FormState> {
  const res = await runAction(async ({ db, actor }) => {
    const { fetchAgencyFromMailbox } = await import("@/server/agency");
    const { hasOrgWide } = await import("@/server/rbac/access");
    if (!hasOrgWide(actor, "integrations.manage")) return { ok: false, error: "Only corporate administrators can do this." };
    const r = await fetchAgencyFromMailbox(db, actor.organizationId);
    return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message };
  });
  revalidatePath("/settings/integrations");
  revalidatePath("/reports");
  return res;
}

export async function checkAgencyFeedAction(_: FormState): Promise<FormState> {
  const res = await runAction(async ({ db, actor }) => {
    const { pullFeed } = await import("@/server/agency-feed");
    const { hasOrgWide } = await import("@/server/rbac/access");
    if (!hasOrgWide(actor, "integrations.manage")) return { ok: false, error: "Only corporate administrators can do this." };
    const r = await pullFeed(db, actor.organizationId, { force: true });
    return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message };
  });
  revalidatePath("/settings/integrations");
  revalidatePath("/schedule");
  revalidatePath("/reports");
  return res;
}

export async function uploadAgencyAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    const { importAgencyFile } = await import("@/server/agency");
    const file = fd.get("file");
    if (!(file instanceof File) || !file.size) return { ok: false, error: "Choose the Verified Shifts CSV file first." };
    const text = await file.text();
    const feed = await import("@/server/agency-feed");
    if (feed.isFeedCsv(text)) {
      const f = await feed.importFeedFile(db, actor, text, file.name);
      revalidatePath("/schedule");
      return { ok: true, message: f.message };
    }
    const r = await importAgencyFile(db, actor, audit, text, file.name);
    return { ok: true, message: r.message };
  });
  revalidatePath("/settings/integrations");
  revalidatePath("/reports");
  return res;
}

export async function importAodStructureAction(_: FormState): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    const r = await importAodStructure(db, actor, audit);
    return { ok: true, message: r.message };
  });
  revalidatePath("/settings/integrations");
  revalidatePath("/facilities");
  return res;
}

export async function saveMappingAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    const applied = await saveMapping(db, actor, audit, {
      provider: (String(fd.get("provider") || "paycor") as Provider),
      sourceType: String(fd.get("sourceType")) as "location" | "legal_entity" | "department" | "position",
      sourceValue: String(fd.get("sourceValue") ?? ""),
      facilityId: String(fd.get("facilityId") || "") || null,
      departmentId: String(fd.get("departmentId") || "") || null,
      positionId: String(fd.get("positionId") || "") || null,
    });
    return { ok: true, message: applied ? `Mapping saved. ${applied} ${applied === 1 ? "person now has" : "people now have"} this job type.` : "Mapping saved. It applies on the next sync." };
  });
  revalidatePath("/settings/integrations");
  return res;
}

export async function createPositionAction(_: FormState, fd: FormData): Promise<FormState> {
  const parsed = parseForm(positionInput, fd);
  if (!parsed.ok) return parsed;
  const res = await runAction(async ({ db, actor, audit }) => {
    await createPosition(db, actor, audit, parsed.data);
    return { ok: true, message: "Classification added." };
  });
  revalidatePath("/settings/classifications");
  return res;
}

export async function setAlsoFillsAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    const id = String(fd.get("positionId"));
    if (fd.get("name") !== null) await renamePosition(db, actor, audit, id, String(fd.get("name")));
    await setPositionAlsoFills(db, actor, audit, id, fd.getAll("fills").map(String));
    if (fd.get("stateStaffing") !== null) await setPositionStateStaffing(db, actor, audit, id, String(fd.get("stateStaffing")));
    if (fd.get("stateAssumedHours") !== null) await setPositionStateAssumedHours(db, actor, audit, id, String(fd.get("stateAssumedHours")));
    return { ok: true, message: "Saved." };
  });
  revalidatePath("/settings/classifications");
  return res;
}

export async function updateRuleAction(_: FormState, fd: FormData): Promise<FormState> {
  const { updateRule, PARAM_FIELDS } = await import("@/server/scheduling/rule-settings");
  const ruleType = String(fd.get("ruleType"));
  const params: Record<string, string> = {};
  for (const f of PARAM_FIELDS[ruleType] ?? []) params[f.key] = String(fd.get(`param:${f.key}`) ?? "");
  const res = await runAction(async ({ db, actor, audit }) => {
    await updateRule(db, actor, audit, String(fd.get("ruleId")), { outcome: String(fd.get("outcome")) as "warning", overridable: fd.get("overridable") === "on", isActive: fd.get("isActive") === "on", params });
    return { ok: true, message: "Saved. This rule now needs to be confirmed again." };
  });
  revalidatePath("/settings/rules");
  return res;
}

export async function customizeRuleAction(_: FormState, fd: FormData): Promise<FormState> {
  const { customizeForFacility } = await import("@/server/scheduling/rule-settings");
  const res = await runAction(async ({ db, actor, audit }) => {
    await customizeForFacility(db, actor, audit, String(fd.get("ruleId")), String(fd.get("facilityId")));
  });
  revalidatePath("/settings/rules");
  return res;
}

export async function removeFacilityRuleAction(_: FormState, fd: FormData): Promise<FormState> {
  const { removeFacilityRule } = await import("@/server/scheduling/rule-settings");
  const res = await runAction(async ({ db, actor, audit }) => {
    await removeFacilityRule(db, actor, audit, String(fd.get("ruleId")));
  });
  revalidatePath("/settings/rules");
  return res;
}

export async function updateOvertimeAction(_: FormState, fd: FormData): Promise<FormState> {
  const { updateOvertimeRule } = await import("@/server/scheduling/rule-settings");
  const res = await runAction(async ({ db, actor, audit }) => {
    await updateOvertimeRule(db, actor, audit, {
      weeklyThresholdHours: String(fd.get("weeklyThresholdHours") ?? ""),
      warningAtHours: String(fd.get("warningAtHours") ?? ""),
      workweekStartDay: Number(fd.get("workweekStartDay")),
      outcome: String(fd.get("outcome")) as "warning",
      overridable: fd.get("overridable") === "on",
    });
    return { ok: true, message: "Overtime rule saved. It now needs to be confirmed again." };
  });
  revalidatePath("/settings/rules");
  return res;
}

export async function confirmRulesAction(_: FormState, fd: FormData): Promise<FormState> {
  const { confirmRules } = await import("@/server/scheduling/rule-settings");
  const res = await runAction(async ({ db, actor, audit }) => {
    await confirmRules(db, actor, audit, String(fd.get("statement") ?? ""), fd.get("reviewed") === "on");
    return { ok: true, message: "Rules confirmed. The warning banner is removed from schedules." };
  });
  revalidatePath("/settings/rules");
  revalidatePath("/schedule");
  return res;
}
