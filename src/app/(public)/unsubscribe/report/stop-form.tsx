"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { stopReportEmailAction } from "./actions";

export function StopForm({ s, e, t }: { s: string; e: string; t: string }) {
  const [done, setDone] = useState<string | null>(null);
  if (done) return <p className="rounded-2xl bg-positive-soft px-4 py-3 text-[15px] text-ink">{done}</p>;
  return (
    <ActionForm action={stopReportEmailAction} submitLabel="Stop sending it to me" pendingLabel="Stopping…" onSuccess={(r) => r?.ok && setDone(r.message ?? "Done.")}>
      <input type="hidden" name="s" value={s} />
      <input type="hidden" name="e" value={e} />
      <input type="hidden" name="t" value={t} />
    </ActionForm>
  );
}
