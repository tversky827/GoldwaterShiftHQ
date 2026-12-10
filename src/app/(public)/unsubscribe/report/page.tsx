import { getDb } from "@/db";
import { unsubscribePreview } from "@/server/report-subscriptions";
import { AuthShell } from "../../auth-shell";
import { StopForm } from "./stop-form";

export const metadata = { title: "Stop a report email" };
export const dynamic = "force-dynamic";

/** "Stop sending me this report" from a scheduled report email. Asks before removing (mail scanners open links). */
export default async function UnsubscribeReportPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const s = q.s ?? "";
  const e = q.e ?? "";
  const t = q.t ?? "";
  const p = await unsubscribePreview(await getDb(), s, e, t);
  if (!p) return <AuthShell title="This link isn't valid" subtitle="Use the link at the bottom of the report email, or ask the person who set it up to remove you." />;
  if (!p.found || !p.on) return <AuthShell title="You're not on this report any more" subtitle={`Shift HQ won't email it to ${e}.`} />;
  return (
    <AuthShell title={`Stop getting the ${p.report} email?`} subtitle={`It's sent to ${e} (${p.schedule.toLowerCase()}).`}>
      <StopForm s={s} e={e} t={t} />
    </AuthShell>
  );
}
