import { CalendarDays } from "lucide-react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { EmptyState } from "@/components/ui/primitives";
import { getDb } from "@/db";
import { addDaysStr } from "@/lib/tz";
import { overbookedAgency } from "@/server/agency-overbooked";
import { requirePermission } from "@/server/context";
import { listFacilities } from "@/server/facilities";
import { can } from "@/server/rbac/access";
import { pendingApprovals } from "@/server/scheduling/assignments";
import { extraShiftRequests } from "@/server/scheduling/extra-shifts";
import { effectiveRules } from "@/server/scheduling/rules";
import { ensureWeeksExist, monthLabel, monthView, monthWeeks, normalizeMonth, normalizeWeek, scheduleTabs, schedulingRoster, shiftMonth, weekView } from "@/server/scheduling/schedules";
import { ScheduleBoard } from "./board";
import { MonthBoard } from "./month-board";
import { VIEW_COOKIE } from "./view-pref";

export const metadata = { title: "Schedule" };
export const dynamic = "force-dynamic";

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ facilityId?: string; week?: string; month?: string; view?: string; dept?: string; pos?: string }> }) {
  const actor = await requirePermission("schedules.view");
  const sp = await searchParams;
  const db = await getDb();
  const facilities = (await listFacilities(db, actor)).filter((f) => f.isActive && can(actor, "schedules.view", { facilityId: f.id }));
  if (!facilities.length) return <EmptyState icon={<CalendarDays />} title="No facilities to schedule" description="You don't have schedule access to any facility yet." />;
  const facility = facilities.find((f) => f.id === sp.facilityId) ?? facilities[0];
  // Week or Month: the URL wins, otherwise the person's last choice (cookie), otherwise Week.
  const saved = (await cookies()).get(VIEW_COOKIE)?.value;
  const mode = sp.view === "month" || sp.view === "week" ? sp.view : saved === "month" ? "month" : "week";
  const rules = await effectiveRules(db, actor.organizationId, facility.id);

  if (mode === "month") {
    // Opening Month from a week link keeps you in the month that week mostly falls in.
    const month = sp.month ? normalizeMonth(sp.month, facility.timezone) : sp.week ? normalizeMonth(addDaysStr(normalizeWeek(sp.week, facility.timezone), 3).slice(0, 7), facility.timezone) : normalizeMonth(undefined, facility.timezone);
    const weeks = monthWeeks(month);
    const tabs = await scheduleTabs(db, actor, facility.id, weeks[0]);
    const pos = tabs.find((p) => p.id === sp.pos)?.id ?? tabs[0]?.id ?? "";
    if (sp.view !== "month" || sp.facilityId !== facility.id || sp.month !== month || (sp.pos ?? "") !== pos || sp.week) {
      redirect(`/schedule?${new URLSearchParams({ view: "month", facilityId: facility.id, month, ...(pos ? { pos } : {}) })}`);
    }
    // Schedules always exist: any current or future week of this month is made if it's missing.
    await ensureWeeksExist(db, facility.id, weeks);
    const mv = await monthView(db, actor, facility.id, month, pos || undefined);
    const thisWeek = normalizeWeek(undefined, facility.timezone);
    const weekForSwitch = weeks.includes(thisWeek) ? thisWeek : weeks[0] === `${month}-01` ? weeks[0] : weeks[1] ?? weeks[0];
    return (
      <MonthBoard
        facilities={facilities.map((f) => ({ id: f.id, name: f.name }))}
        facility={{ id: facility.id, name: facility.name, timezone: facility.timezone }}
        month={month}
        monthLabel={monthLabel(month)}
        prevMonth={shiftMonth(month, -1)}
        nextMonth={shiftMonth(month, 1)}
        pos={pos}
        tabs={tabs}
        days={mv.days}
        weeks={mv.weeks}
        totals={mv.totals}
        weekHref={`/schedule?${new URLSearchParams({ view: "week", facilityId: facility.id, week: weekForSwitch, ...(pos ? { pos } : {}) })}`}
        permissions={{ manage: can(actor, "schedules.manage", { facilityId: facility.id }), publish: can(actor, "schedules.publish", { facilityId: facility.id }) }}
        rulesConfirmed={rules.confirmed}
      />
    );
  }

  const week = normalizeWeek(sp.week, facility.timezone);
  // One tab per scheduled job type (e.g. CNA, Nurse); never all mixed together.
  const tabs = await scheduleTabs(db, actor, facility.id, week);
  const pos = tabs.find((p) => p.id === sp.pos)?.id ?? tabs[0]?.id ?? "";
  if (sp.view !== "week" || sp.facilityId !== facility.id || sp.week !== week || (sp.pos ?? "") !== pos || sp.month) {
    const q = new URLSearchParams({ view: "week", facilityId: facility.id, week, ...(pos ? { pos } : {}) });
    redirect(`/schedule?${q}`);
  }
  await ensureWeeksExist(db, facility.id, [week]);
  const [view, roster, approvals] = await Promise.all([
    weekView(db, actor, facility.id, week, { positionId: pos || undefined }),
    schedulingRoster(db, actor, facility.id, week),
    pendingApprovals(db, actor, facility.id),
  ]);
  const manage = can(actor, "schedules.manage", { facilityId: facility.id });
  const extras = await extraShiftRequests(db, actor, facility.id, view.schedule?.id);
  const overbooked = (await overbookedAgency(db, actor, { facilityIds: [facility.id] })).filter((o) => view.days.includes(o.workDate));

  return (
    <ScheduleBoard
      facilities={facilities.map((f) => ({ id: f.id, name: f.name }))}
      facility={{ id: facility.id, name: facility.name, timezone: facility.timezone }}
      week={week}
      prevWeek={addDaysStr(week, -7)}
      nextWeek={addDaysStr(week, 7)}
      filters={{ dept: "", pos }}
      tabs={tabs}
      departments={view.departments.map((d) => ({ id: d.id, name: d.name }))}
      positions={view.positions.map((p) => ({ id: p.id, code: p.code, name: p.name }))}
      templates={view.templates.filter((t) => t.isActive).map((t) => ({ id: t.id, name: t.name, code: t.code }))}
      schedule={view.schedule ? { id: view.schedule.id, status: view.schedule.status, publishedAt: view.schedule.publishedAt?.toISOString() ?? null } : null}
      days={view.days}
      rows={view.rows.map((r) => ({
        key: r.key,
        shiftCode: r.shiftTemplate?.code ?? "—",
        shiftName: r.shiftTemplate?.name ?? "Shift",
        start: r.shiftTemplate?.startTime ?? "",
        end: r.shiftTemplate?.endTime ?? "",
        positionId: r.position.id,
        positionCode: r.position.code,
        positionName: r.position.name,
        unitName: r.unitName,
        cells: r.cells,
      }))}
      totals={view.totals}
      roster={roster}
      approvals={approvals.map((a) => ({ id: a.request.id, employee: `${a.employeeFirst} ${a.employeeLast}`, startsAt: a.startsAt.toISOString(), position: a.positionCode, requestedBy: a.requestedBy ?? "", reasons: ((a.request.payload as { evaluation?: { outcome: string; message: string }[] } | null)?.evaluation ?? []).filter((e) => e.outcome !== "warning").map((e) => e.message) }))}
      extraRequests={extras}
      overbooked={overbooked}
      permissions={{ manage, publish: can(actor, "schedules.publish", { facilityId: facility.id }), approve: can(actor, "assignments.approve", { facilityId: facility.id }), addExtra: can(actor, "shifts.add_extra", { facilityId: facility.id }) }}
      rulesConfirmed={rules.confirmed}
      monthHref={`/schedule?${new URLSearchParams({ view: "month", facilityId: facility.id, month: addDaysStr(week, 3).slice(0, 7), ...(pos ? { pos } : {}) })}`}
    />
  );
}
