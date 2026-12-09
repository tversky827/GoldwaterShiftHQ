import { NotificationSettingsForm } from "@/components/notifications/settings-form";
import { Card, CardBody, CardHeader } from "@/components/ui/primitives";
import { getDb } from "@/db";
import { requireStaff } from "@/server/context";
import { myNotificationSettings } from "@/server/notifications";
import { eq } from "drizzle-orm";
import { organizations } from "@/db/schema";
import { can } from "@/server/rbac/access";
import { listMySubscriptions } from "@/server/report-subscriptions";
import { ScheduledReports } from "./scheduled-reports";

export const metadata = { title: "My notifications" };
export const dynamic = "force-dynamic";

export default async function MyNotificationsPage() {
  const actor = await requireStaff();
  const db = await getDb();
  const v = await myNotificationSettings(db, actor);
  const rows = await listMySubscriptions(db, actor);
  const [org] = await db
    .select({ tz: organizations.defaultTimezone })
    .from(organizations)
    .where(eq(organizations.id, actor.organizationId));
  return (
    <div className="space-y-6">
      <Card className="max-w-2xl">
        <CardHeader
          title="My notifications"
          description="How you hear about pick-up requests, extra-shift requests and callouts."
        />
        <CardBody>
          <NotificationSettingsForm v={v} />
        </CardBody>
      </Card>
      <ScheduledReports
        rows={rows}
        timeZone={org?.tz ?? "America/Chicago"}
        canSchedule={can(actor, "reports.export")}
      />
    </div>
  );
}
