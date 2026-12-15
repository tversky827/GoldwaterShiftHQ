"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Checkbox } from "@/components/ui/primitives";
import { queueBulkInvitesAction } from "./actions";

export function BulkInviteForm({ facilityId, scope, ready, pending, emailOn }: { facilityId: string; scope: string; ready: number; pending: number; emailOn: boolean }) {
  const [resend, setResend] = useState(false);
  const n = ready + (resend ? pending : 0);
  if (!emailOn) return <p className="text-[14px] text-caution">Email isn’t switched on (Settings → Integrations → Email), so invitations can’t be emailed in bulk.</p>;
  return (
    <ActionForm action={queueBulkInvitesAction} submitLabel={n ? `Send ${n} invitation${n === 1 ? "" : "s"}` : "Nobody to invite"} pendingLabel="Starting…" className="space-y-4">
      <input type="hidden" name="facilityId" value={facilityId} />
      <input type="hidden" name="scope" value={scope} />
      {pending > 0 && (
        <Checkbox
          name="resendPending"
          checked={resend}
          onChange={(e) => setResend(e.currentTarget.checked)}
          label={`Also send a fresh link to the ${pending} ${pending === 1 ? "person" : "people"} who were invited but haven’t joined`}
          description="Their old link stops working; the new one is valid for 7 days."
        />
      )}
      <p className="text-[13px] text-muted">Each person gets an email from Shift HQ with a private link to create their password. Their login is tied to their Paycor employee record, so their name, building and job come from Paycor.</p>
    </ActionForm>
  );
}
