"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/ui/action-form";
import { runAction } from "@/server/context";
import { createSubscription, deleteSubscription, scheduleLabel, sendSubscriptionNow, setSubscriptionEnabled, updateSubscription, type ScheduleInput } from "@/server/report-subscriptions";

function scheduleInput(fd: FormData): ScheduleInput {
  let params: ScheduleInput["params"] = {};
  try {
    params = JSON.parse(String(fd.get("params") ?? "{}")) ?? {};
  } catch {
    params = {};
  }
  const num = (k: string) => (fd.get(k) === null || fd.get(k) === "" ? null : Number(fd.get(k)));
  return {
    report: String(fd.get("report") ?? ""),
    params,
    frequency: String(fd.get("frequency") ?? "weekly"),
    weekday: num("weekday"),
    dayOfMonth: num("dayOfMonth"),
    hour: Number(fd.get("hour") ?? 7),
    range: String(fd.get("range") ?? "last_week"),
    rangeDays: num("rangeDays"),
    recipients: String(fd.get("recipients") ?? "").split(/[\s,;]+/).filter(Boolean),
  };
}

export async function scheduleReportAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    const input = scheduleInput(fd);
    const id = fd.get("id") ? String(fd.get("id")) : null;
    if (id) await updateSubscription(db, actor, audit, id, input);
    else await createSubscription(db, actor, audit, input);
    const n = new Set(input.recipients.map((e) => e.toLowerCase())).size;
    const who = n === 1 ? input.recipients[0] : `${n} people`;
    return { ok: true, message: `${id ? "Saved" : "Scheduled"}. ${scheduleLabel({ frequency: input.frequency, weekday: input.weekday ?? null, dayOfMonth: input.dayOfMonth ?? null, hour: input.hour })}, it goes to ${who}. You can change, pause or stop it in Settings → My notifications.` };
  });
  revalidatePath("/settings/notifications");
  return res;
}

export async function toggleReportSubscriptionAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    const enabled = fd.get("enabled") === "true";
    await setSubscriptionEnabled(db, actor, audit, String(fd.get("id")), enabled);
    return { ok: true, message: enabled ? "Resumed." : "Paused." };
  });
  revalidatePath("/settings/notifications");
  return res;
}

export async function deleteReportSubscriptionAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    await deleteSubscription(db, actor, audit, String(fd.get("id")));
    return { ok: true, message: "Deleted." };
  });
  revalidatePath("/settings/notifications");
  return res;
}

export async function sendReportNowAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor }) => {
    const r = await sendSubscriptionNow(db, actor, String(fd.get("id")));
    const to = r.recipients.length === 1 ? r.recipients[0] : `${r.recipients.length} people`;
    return { ok: true, message: `Sent to ${to}.${r.warning ? ` ${r.warning}` : ""} Check the inbox (and the junk folder the first time).` };
  });
  revalidatePath("/settings/notifications");
  return res;
}
