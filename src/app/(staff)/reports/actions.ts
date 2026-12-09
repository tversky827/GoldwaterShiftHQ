"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/ui/action-form";
import { runAction } from "@/server/context";
import { createSubscription, deleteSubscription, hourLabel, sendSubscriptionNow, setSubscriptionEnabled, WEEKDAYS } from "@/server/report-subscriptions";

export async function scheduleReportAction(_: FormState, fd: FormData): Promise<FormState> {
  const res = await runAction(async ({ db, actor, audit }) => {
    const weekday = Number(fd.get("weekday"));
    const hour = Number(fd.get("hour"));
    await createSubscription(db, actor, audit, { report: String(fd.get("report") ?? ""), jobIds: fd.getAll("job").map(String), facilityIds: fd.getAll("fac").map(String), weekday, hour });
    return { ok: true, message: `Scheduled. You'll get it every ${WEEKDAYS[weekday]} at ${hourLabel(hour)} at ${actor.email}. Change or stop it in Settings → My notifications.` };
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
    return { ok: true, message: `Sent last week's report to ${r.email}. Check your inbox (and the junk folder the first time).` };
  });
  revalidatePath("/settings/notifications");
  return res;
}
