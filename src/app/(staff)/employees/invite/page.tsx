import Link from "next/link";
import { ChevronLeft, MailCheck, MailWarning, Send, Users } from "lucide-react";
import { FacilityPicker } from "@/components/facility-picker";
import { ActionButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { getDb } from "@/db";
import { cn } from "@/lib/utils";
import { GROUP_LABELS, bulkInvitePreview, bulkInviteProgress, type BulkInviteGroup } from "@/server/bulk-invites";
import { requirePermission } from "@/server/context";
import { listFacilities } from "@/server/facilities";
import { emailStatus } from "@/server/notifications";
import { facilityScope } from "@/server/rbac/access";
import { retryFailedInvitesAction } from "./actions";
import { BulkInviteForm } from "./invite-form";

export const metadata = { title: "Invite to the app" };
export const dynamic = "force-dynamic";

const ORDER: BulkInviteGroup[] = ["ready", "pending", "sending", "joined", "no_email", "shared_email", "email_in_use", "disabled"];
const TONE: Record<BulkInviteGroup, "positive" | "accent" | "neutral" | "caution"> = {
  ready: "positive",
  pending: "accent",
  sending: "accent",
  joined: "neutral",
  no_email: "caution",
  shared_email: "caution",
  email_in_use: "caution",
  disabled: "neutral",
};

export default async function BulkInvitePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const actor = await requirePermission("employees.invite");
  const sp = await searchParams;
  const db = await getDb();
  const scopeIds = facilityScope(actor, "employees.invite");
  const facilities = (await listFacilities(db, actor)).filter((f) => scopeIds === "all" || scopeIds.includes(f.id));
  const facilityId = sp.facilityId && facilities.some((f) => f.id === sp.facilityId) ? sp.facilityId : facilities.length === 1 ? facilities[0].id : "";
  const scope = sp.scope === "all" ? "all" : "scheduled";
  const qs = (s: string) => `/employees/invite?${new URLSearchParams({ ...(facilityId ? { facilityId } : {}), scope: s })}`;

  const preview = facilityId ? await bulkInvitePreview(db, actor, facilityId, scope) : null;
  const progress = facilityId ? await bulkInviteProgress(db, actor, facilityId) : null;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <FacilityPicker value={facilityId} facilities={facilities.map((f) => ({ id: f.id, name: f.name }))} param="facilityId" />
      </div>
      <PageHeader
        eyebrow={
          <Link href={`/employees${facilityId ? `?facilityId=${facilityId}` : ""}`} className="inline-flex items-center gap-1 hover:underline">
            <ChevronLeft className="size-3.5" /> Employees
          </Link>
        }
        title="Invite to the app"
        subtitle="Email everyone at a building a private link to the Shift HQ phone app, in one go."
      />

      {!preview ? (
        <Card>
          <EmptyState icon={<Users />} title="Choose a building" description="Pick the building above to see who can be invited." />
        </Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-5">
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Who to include">
              {[
                ["scheduled", "People we schedule"],
                ["all", "Everyone at this building"],
              ].map(([k, label]) => (
                <Link key={k} href={qs(k)} role="tab" aria-selected={preview.scope === k} className={cn("rounded-full border px-4 py-1.5 text-[14px] font-medium transition-colors", preview.scope === k ? "border-accent bg-accent text-white" : "border-line-strong bg-surface text-ink-2 hover:bg-fill")}>
                  {label}
                </Link>
              ))}
            </div>
            {preview.scopeFellBack && <p className="text-[13px] text-caution">{preview.facility.name} has no staffing budget yet, so everyone is shown.</p>}
            <p className="text-[14px] text-muted">
              {preview.total} active {preview.scope === "scheduled" ? "employees in the job types this building schedules (for example CNAs and nurses)" : "employees whose home building is " + preview.facility.name}.
            </p>

            {ORDER.filter((g) => preview.groups[g].length).map((g) => (
              <Card key={g}>
                <details open={g === "ready" || g === "no_email" || g === "shared_email"}>
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-6 py-4">
                    <span>
                      <span className="text-[16px] font-bold">{GROUP_LABELS[g].title}</span>
                      <span className="mt-0.5 block text-[13px] text-muted">{GROUP_LABELS[g].help}</span>
                    </span>
                    <Badge tone={TONE[g]} className="text-[14px]">
                      {preview.groups[g].length}
                    </Badge>
                  </summary>
                  <Table>
                    <thead>
                      <tr>
                        <Th>Name</Th>
                        <Th className="hidden sm:table-cell">Job</Th>
                        <Th className="hidden md:table-cell">Email</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.groups[g].map((p) => (
                        <tr key={p.employeeId}>
                          <Td>
                            <Link href={`/employees/${p.employeeId}`} className="font-medium hover:underline">
                              {p.name}
                            </Link>
                            <span className="block text-[12px] text-muted">#{p.employeeNumber ?? "—"}</span>
                          </Td>
                          <Td className="hidden text-ink-2 sm:table-cell">{p.job ?? "—"}</Td>
                          <Td className="hidden text-ink-2 md:table-cell">{p.email ?? (g === "no_email" ? "—" : "hidden")}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </details>
              </Card>
            ))}
          </div>

          <div className="space-y-5 lg:sticky lg:top-6 lg:self-start">
            <Card>
              <CardHeader title={`Invite ${preview.facility.name}`} description={`${preview.groups.ready.length} ready${preview.groups.pending.length ? ` · ${preview.groups.pending.length} invited, not joined` : ""}`} action={<Send className="size-5 text-accent" />} />
              <CardBody>
                <BulkInviteForm facilityId={facilityId} scope={preview.scope} ready={preview.groups.ready.length} pending={preview.groups.pending.length} emailOn={emailStatus().on} />
              </CardBody>
            </Card>
            {progress && (progress.waiting || progress.sent || progress.failed.length) ? (
              <Card>
                <CardHeader title="Sending" description="Invitations from the last 30 days" action={progress.failed.length ? <MailWarning className="size-5 text-caution" /> : <MailCheck className="size-5 text-positive" />} />
                <CardBody className="space-y-3 text-[14px]">
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-xl bg-fill p-3">
                      <div className="text-[22px] font-extrabold">{progress.waiting}</div>
                      <div className="text-[12px] text-muted">Waiting</div>
                    </div>
                    <div className="rounded-xl bg-positive-soft p-3">
                      <div className="text-[22px] font-extrabold text-positive">{progress.sent}</div>
                      <div className="text-[12px] text-muted">Sent</div>
                    </div>
                    <div className={cn("rounded-xl p-3", progress.failed.length ? "bg-caution-soft" : "bg-fill")}>
                      <div className={cn("text-[22px] font-extrabold", progress.failed.length && "text-caution")}>{progress.failed.length}</div>
                      <div className="text-[12px] text-muted">Failed</div>
                    </div>
                  </div>
                  {progress.waiting > 0 && <p className="text-[13px] text-muted">About 25 go out a minute. Refresh the page to update.</p>}
                  {progress.failed.length > 0 && (
                    <>
                      <ul className="space-y-1 text-[13px]">
                        {progress.failed.slice(0, 20).map((f) => (
                          <li key={f.id}>
                            <b>{f.name}</b>
                            {f.email ? ` (${f.email})` : ""}: <span className="text-muted">{f.error}</span>
                          </li>
                        ))}
                      </ul>
                      <div className="flex flex-wrap">
                        <ActionButton action={retryFailedInvitesAction} label="Try the failed ones again" variant="outline" hidden={{ facilityId }} />
                      </div>
                    </>
                  )}
                  <Button asChild variant="quiet" size="sm">
                    <Link href={qs(preview.scope)}>Refresh</Link>
                  </Button>
                </CardBody>
              </Card>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}
