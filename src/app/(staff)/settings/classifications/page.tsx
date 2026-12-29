import { Badge, Card, CardHeader, Table, Td, Th } from "@/components/ui/primitives";
import { getDb } from "@/db";
import { requirePermission } from "@/server/context";
import { listPositions } from "@/server/facilities";
import { hasOrgWide } from "@/server/rbac/access";
import { AddClassification } from "./add-classification";
import { STATE_CATEGORY_LABEL, stateCategoryOf } from "@/lib/state-staffing";
import { AlsoFillsEditor } from "./also-fills";

export const metadata = { title: "Classifications" };
export const dynamic = "force-dynamic";

export default async function ClassificationsPage() {
  const actor = await requirePermission("facilities.view");
  const positions = await listPositions(await getDb(), actor);
  const manage = hasOrgWide(actor, "positions.manage");
  const nameOf = new Map(positions.map((p) => [p.id, p.code]));
  const options = positions.map((p) => ({ id: p.id, code: p.code, name: p.name }));
  return (
    <Card>
      <CardHeader title="Job classifications" description="Organization-wide list. Each facility chooses which of these it schedules." action={manage && <AddClassification />} />
      <div className="pt-3">
        <Table>
          <thead>
            <tr>
              <Th>Code</Th>
              <Th>Name</Th>
              <Th>Type</Th>
              <Th>Can also fill</Th>
              <Th>Illinois staffing</Th>
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => (
              <tr key={p.id}>
                <Td className="font-mono text-[13px]">{p.code}</Td>
                <Td className="font-medium">{p.name}</Td>
                <Td>{p.isClinical ? <Badge tone="accent">Clinical</Badge> : <Badge>Non-clinical</Badge>}</Td>
                <Td>
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] text-ink-2">{(p.alsoFills ?? []).map((id) => nameOf.get(id)).filter(Boolean).join(", ") || "—"}</span>
                    {manage && <AlsoFillsEditor position={{ id: p.id, code: p.code, name: p.name, alsoFills: p.alsoFills ?? [], stateStaffing: p.stateStaffing ?? null, stateAssumedHours: p.stateAssumedHours ?? null }} options={options} />}
                  </div>
                </Td>
                <Td className="text-[14px] text-ink-2">
                  {STATE_CATEGORY_LABEL[stateCategoryOf(p)]}
                  {!p.stateStaffing && <span className="ml-1 text-[12px] text-faint">(automatic)</span>}
                  {p.stateAssumedHours && Number(p.stateAssumedHours) > 0 && <div className="text-[12px] text-muted">No punches: {Number(p.stateAssumedHours)} h each weekday</div>}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Card>
  );
}
