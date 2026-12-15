"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/ui/action-form";
import { getDb } from "@/db";
import { queueBulkInvites, retryFailedInvites, runInviteQueue } from "@/server/bulk-invites";
import { runAction } from "@/server/context";

/** Starts sending right away (the 5-minute timer picks up anything left over). */
function kickSender() {
  if (process.env.NODE_ENV === "test" || process.env.DISABLE_BACKGROUND_JOBS === "true") return;
  after(async () => {
    await runInviteQueue(await getDb());
  });
}

export async function queueBulkInvitesAction(_: FormState, fd: FormData): Promise<FormState> {
  const facilityId = String(fd.get("facilityId") ?? "");
  const res = await runAction(async ({ db, actor, audit }) => {
    const r = await queueBulkInvites(db, actor, audit, { facilityId, scope: fd.get("scope") === "all" ? "all" : "scheduled", resendPending: fd.get("resendPending") === "on" });
    kickSender();
    const mins = Math.max(1, Math.ceil(r.queued / 25));
    return {
      ok: true,
      message: `${r.queued} invitation${r.queued === 1 ? "" : "s"} on the way. They go out about 25 a minute, so allow ${mins === 1 ? "a minute" : `about ${mins} minutes`}.${r.skipped ? ` ${r.skipped} left out because something changed while sending (refresh to see).` : ""}`,
    };
  });
  revalidatePath("/employees/invite");
  return res;
}

export async function retryFailedInvitesAction(_: FormState, fd: FormData): Promise<FormState> {
  const facilityId = String(fd.get("facilityId") ?? "");
  const res = await runAction(async ({ db, actor, audit }) => {
    const n = await retryFailedInvites(db, actor, audit, facilityId);
    kickSender();
    return { ok: true, message: n ? `Trying ${n} again.` : "Nothing to retry." };
  });
  revalidatePath("/employees/invite");
  return res;
}
