"use server";

import type { FormState } from "@/components/ui/action-form";
import { getDb } from "@/db";
import { errorMessage } from "@/server/errors";
import { unsubscribe } from "@/server/report-subscriptions";

/** No sign-in: the signed link proves the address. */
export async function stopReportEmailAction(_: FormState, fd: FormData): Promise<FormState> {
  try {
    await unsubscribe(await getDb(), String(fd.get("s") ?? ""), String(fd.get("e") ?? ""), String(fd.get("t") ?? ""));
    return { ok: true, message: "Done. Shift HQ won't email you this report any more." };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}
