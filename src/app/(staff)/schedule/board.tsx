"use client";

import { FacilityPicker } from "@/components/facility-picker";
import { OverbookedPanel } from "@/components/overbooked-alert";
import type { OverbookedItem } from "@/server/agency-overbooked";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, CalendarRange, Check, ChevronLeft, ChevronRight, Copy, GripVertical, Building2, Minus, Moon, Plus, Repeat, Search, Send, ShieldAlert, Sun, Sunset, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Input, Select, Textarea } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import {
  addShiftAction,
  adjustOpeningsAction,
  assignAction,
  bookAgencyAction,
  cancelAgencyAction,
  copyWeekAction,
  decideApprovalAction,
  decideExtraShiftAction,
  requestExtraShiftAction,
  requestOpeningAction,
  generateWeekAction,
  publishAction,
  repeatWeekAction,
  unassignAction,
  type BoardResult,
} from "./actions";
import { ViewSwitch } from "./view-switch";

interface CellAssignment { assignmentId: string; employeeId: string; name: string; outcome: string; warnings: string[] }
interface Cell { shiftId: string; required: number; assigned: CellAssignment[]; agency: { bookingId: string; label: string; agency: string; kind: "agency" | "staff" }[]; source: string; notes: string | null }
interface Row { key: string; shiftCode: string; shiftName: string; start: string; end: string; positionId: string; positionCode: string; positionName: string; unitName: string | null; cells: (Cell[] | null)[] }
interface RosterEntry {
  id: string; name: string; employmentType: string; status: string; isPool: boolean; isHome: boolean;
  positions: { id: string; code: string }[]; canFill: string[]; credentialIssue: boolean;
  hours: { scheduled: number; actual: number; projected: number; otherFacilities: number };
  overtimeRisk: "over" | "near" | null; unavailableDays: number[]; maxWeeklyHours: string | null;
}
interface ExtraRequest { id: string; status: string; date: string; count: number; shift: string; position: string; reason: string; note: string; requestedBy: string; decisionReason: string | null; moreOnShift?: boolean; selfApproved?: boolean }
interface Approval { id: string; employee: string; startsAt: string; position: string; requestedBy: string; reasons: string[] }

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TYPE = { full_time: "FT", part_time: "PT", prn: "PRN", temporary: "Temp", unknown: "" } as Record<string, string>;

function fmtTime(t: string) {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  const hh = h % 12 || 12;
  return `${hh}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "a" : "p"}`;
}
function dayLabel(d: string) {
  const dt = new Date(`${d}T12:00:00Z`);
  return { dow: DOW[dt.getUTCDay()], num: dt.getUTCDate(), month: dt.toLocaleString("en-US", { month: "short", timeZone: "UTC" }) };
}

export function ScheduleBoard(props: {
  facilities: { id: string; name: string }[];
  facility: { id: string; name: string; timezone: string };
  week: string;
  prevWeek: string;
  nextWeek: string;
  filters: { dept: string; pos: string };
  tabs: { id: string; code: string; name: string }[];
  departments: { id: string; name: string }[];
  positions: { id: string; code: string; name: string }[];
  templates: { id: string; name: string; code: string }[];
  schedule: { id: string; status: string; publishedAt: string | null } | null;
  days: string[];
  rows: Row[];
  totals: { required: number; filled: number; open: number };
  roster: RosterEntry[];
  approvals: Approval[];
  extraRequests: ExtraRequest[];
  overbooked: OverbookedItem[];
  permissions: { manage: boolean; publish: boolean; approve: boolean; addExtra: boolean };
  rulesConfirmed: boolean;
  monthHref: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [review, setReview] = useState<{ shiftId: string; employeeId: string; result: BoardResult } | null>(null);
  const [overBudget, setOverBudget] = useState<{ shiftId: string; label: string; mode: "request" | "reason"; message: string } | null>(null);
  const [agencyFor, setAgencyFor] = useState<{ shiftId: string; label: string; open: number } | null>(null);
  const addOpening = (shiftId: string, label: string) =>
    run(
      () => adjustOpeningsAction(shiftId, 1),
      (r) => (r.needs ? setOverBudget({ shiftId, label, mode: r.needs, message: r.message }) : setToast({ ok: r.ok, text: r.message })),
    );
  const [q, setQ] = useState("");
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: props.facility.timezone });

  const run = (fn: () => Promise<BoardResult>, onResult?: (r: BoardResult) => void) =>
    start(async () => {
      const r = await fn();
      if (onResult) onResult(r);
      else setToast({ ok: r.ok, text: r.message });
      router.refresh();
    });

  const nav = (patch: Record<string, string>) => {
    const p = new URLSearchParams({ view: "week", facilityId: props.facility.id, week: props.week, ...(props.filters.dept ? { dept: props.filters.dept } : {}), ...(props.filters.pos ? { pos: props.filters.pos } : {}), ...patch });
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    router.push(`/schedule?${p}`);
  };

  const assign = (shiftId: string, employeeId: string, explanation?: string) =>
    run(
      () => assignAction(shiftId, employeeId, explanation),
      (r) => {
        if (r.status === "needs_override" || r.status === "needs_approval_reason" || r.status === "blocked") setReview({ shiftId, employeeId, result: r });
        else {
          setReview(null);
          setToast({ ok: r.ok, text: r.message });
        }
      },
    );

  const rosterById = useMemo(() => new Map(props.roster.map((r) => [r.id, r])), [props.roster]);
  const visibleRoster = props.roster.filter((r) => (!q || r.name.toLowerCase().includes(q.toLowerCase())) && (!props.filters.pos || r.canFill.includes(props.filters.pos)));
  const sel = selected ? rosterById.get(selected) : null;

  // Group rows by shift for section headers.
  const groups: { shiftCode: string; shiftName: string; start: string; end: string; rows: Row[] }[] = [];
  for (const r of props.rows) {
    const g = groups.find((x) => x.shiftCode === r.shiftCode);
    if (g) g.rows.push(r);
    else groups.push({ shiftCode: r.shiftCode, shiftName: r.shiftName, start: r.start, end: r.end, rows: [r] });
  }
  const pct = props.totals.required ? Math.round((props.totals.filled / props.totals.required) * 100) : 0;
  const weekLabel = `${dayLabel(props.days[0]).month} ${dayLabel(props.days[0]).num} – ${dayLabel(props.days[6]).month} ${dayLabel(props.days[6]).num}`;

  return (
    <div className="-mx-2">
      {/* Header */}
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <FacilityPicker value={props.facility.id} facilities={props.facilities} onChange={(id) => nav({ facilityId: id })} />
            <ViewSwitch current="week" weekHref="" monthHref={props.monthHref} />
          </div>
          <div className="flex items-center gap-3">
            <h1 className="text-[28px] font-extrabold tracking-[-0.02em] sm:text-[32px]">{weekLabel}</h1>
            <div className="flex items-center">
              <Button variant="quiet" size="icon" aria-label="Previous week" onClick={() => nav({ week: props.prevWeek })}>
                <ChevronLeft />
              </Button>
              <Button variant="quiet" size="icon" aria-label="Next week" onClick={() => nav({ week: props.nextWeek })}>
                <ChevronRight />
              </Button>
              <Button variant="quiet" size="sm" onClick={() => nav({ week: "" })}>
                This week
              </Button>
            </div>
          </div>
          {props.schedule && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[14px] text-muted">
              <Badge tone={props.schedule.status === "published" ? "positive" : "neutral"}>{props.schedule.status === "published" ? "Published" : "Draft"}</Badge>
              <span className="tabular">
                {props.tabs.find((t) => t.id === props.filters.pos)?.name ?? "All"}, this week: {props.totals.filled}/{props.totals.required} filled · {props.totals.open} open · {pct}% covered
              </span>
            </div>
          )}
        </div>
        {props.schedule && props.permissions.manage && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={pending} onClick={() => run(() => copyWeekAction(props.facility.id, props.prevWeek, props.week))}>
              <Copy /> Copy last week
            </Button>
            <RepeatButton disabled={pending} onRepeat={(n) => run(() => repeatWeekAction(props.facility.id, props.week, n))} />
            <Button variant="outline" size="sm" disabled={pending} onClick={() => run(() => generateWeekAction(props.facility.id, props.week))} title="Pick up budget changes">
              <CalendarRange /> Sync with budget
            </Button>
            {props.permissions.publish && (
              <Button size="md" disabled={pending} onClick={() => run(() => publishAction(props.schedule!.id))}>
                <Send /> {props.schedule.status === "published" ? "Republish" : "Publish"}
              </Button>
            )}
          </div>
        )}
      </div>

      {props.tabs.length > 1 && (
        <div className="mb-5 inline-flex rounded-full bg-fill p-1" role="tablist" aria-label="Job type">
          {props.tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={props.filters.pos === t.id}
              onClick={() => nav({ pos: t.id })}
              className={cn("rounded-full px-5 py-1.5 text-[14px] font-medium transition-colors", props.filters.pos === t.id ? "bg-accent text-white shadow-[0_6px_16px_-8px_rgba(79,70,229,0.7)]" : "text-ink-2 hover:text-ink")}
            >
              {t.name}
            </button>
          ))}
        </div>
      )}

      {!props.rulesConfirmed && (
        <div className="mb-5 flex items-start gap-3 rounded-2xl bg-caution-soft px-4 py-3 text-[13px] text-caution">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>Scheduling and overtime rules use example values that haven't been confirmed yet. A corporate administrator can review and confirm them in Settings → Rules.</span>
        </div>
      )}

      <OverbookedPanel items={props.overbooked} compact />

      {props.extraRequests.length > 0 && <ExtraRequests requests={props.extraRequests} canDecide={props.permissions.addExtra} onDecide={(id, ok, reason) => run(() => decideExtraShiftAction(id, ok, reason))} pending={pending} />}

      {props.approvals.length > 0 && <Approvals approvals={props.approvals} canApprove={props.permissions.approve} timezone={props.facility.timezone} onDecide={(id, ok, reason) => run(() => decideApprovalAction(id, ok, reason))} pending={pending} />}

      {!props.schedule ? (
        <div className="rounded-3xl border border-black/[0.04] bg-surface px-6 py-16 text-center shadow-card">
          <CalendarRange className="mx-auto size-10 text-faint" />
          <h2 className="mt-4 text-[20px] font-semibold tracking-tight">{props.tabs.length ? "No schedule for this week" : "No staffing budget yet"}</h2>
          <p className="mx-auto mt-1 max-w-md text-[14px] text-muted">
            {props.tabs.length
              ? "Schedules are made automatically from the staffing budget for this week and every week ahead. This past week was never scheduled in Shift HQ."
              : "This building's schedule appears here automatically once it has a staffing budget (Facilities → Import staffing, or the building's Staffing budget tab)."}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-4 xl:flex-row">
          {/* Grid */}
          <div className="min-w-0 flex-1 overflow-hidden rounded-2xl border border-black/[0.04] bg-surface shadow-card">
            {sel && (
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
                <div className="ml-auto flex items-center gap-2 rounded-full bg-accent-soft py-1 pl-3 pr-1 text-[13px] text-accent">
                  Placing <strong>{sel.name}</strong>: tap an opening
                  <button className="rounded-full p-1 hover:bg-white/60" onClick={() => setSelected(null)} aria-label="Cancel">
                    <X className="size-3.5" />
                  </button>
                </div>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] table-fixed border-collapse text-[13px]">
                <thead>
                  <tr>
                    <th className="sticky left-0 z-10 w-[104px] bg-surface px-3 py-3 text-left text-[12px] font-medium text-faint" />
                    {props.days.map((d) => {
                      const l = dayLabel(d);
                      return (
                        <th key={d} className={cn("px-1.5 py-3 text-center font-medium", d === today ? "text-accent" : "text-ink-2")}>
                          <div className="text-[12px] uppercase tracking-wide">{l.dow}</div>
                          <div className={cn("mx-auto mt-0.5 flex size-7 items-center justify-center rounded-full text-[15px]", d === today && "bg-accent text-white")}>{l.num}</div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {groups.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-6 py-12 text-center text-muted">
                        No shifts match these filters. If the budget is empty, add requirements in Facilities → Staffing budget.
                      </td>
                    </tr>
                  )}
                  {groups.map((g) => (
                    <GroupRows key={g.shiftCode} g={g} days={props.days} today={today}>
                      {g.rows.map((r) => (
                        <tr key={r.key} className="border-t border-line/70">
                          <td className="sticky left-0 z-10 bg-surface px-3 py-2 align-top">
                            <div className="font-semibold">{r.positionCode}</div>
                            {(r.unitName || r.positionName.toLowerCase() !== r.positionCode.toLowerCase()) && <div className="truncate text-[12px] text-muted">{r.unitName ?? r.positionName}</div>}
                          </td>
                          {r.cells.map((cell, i) => (
                            <td key={i} className="px-1 py-1.5 align-top">
                              {(cell ?? []).map((c) => {
                                const filledN = c.assigned.length + c.agency.length;
                                const open = c.required - filledN;
                                const slotLabel = `${r.positionCode} · ${r.shiftName} · ${dayLabel(props.days[i]).dow} ${dayLabel(props.days[i]).num}`;
                                const isOver = dragOver === c.shiftId;
                                const overbookedN = props.overbooked.filter((o) => o.shiftId === c.shiftId).length;
                                const placing = sel ?? (dragging ? rosterById.get(dragging) ?? null : null);
                                const qualified = !placing || placing.canFill.includes(r.positionId);
                                const selectable = !!sel && open > 0 && qualified && props.permissions.manage;
                                return (
                                  <div
                                    key={c.shiftId}
                                    onDragOver={(e) => {
                                      if (!props.permissions.manage || open <= 0) return;
                                      e.preventDefault();
                                      setDragOver(c.shiftId);
                                    }}
                                    onDragLeave={() => setDragOver((x) => (x === c.shiftId ? null : x))}
                                    onDrop={(e) => {
                                      e.preventDefault();
                                      setDragOver(null);
                                      const id = e.dataTransfer.getData("text/employee-id");
                                      if (id) assign(c.shiftId, id);
                                    }}
                                    className={cn("group/cell rounded-xl border p-1.5 transition-all", overbookedN > 0 ? "border-2 border-critical bg-critical-soft/60" : isOver ? "border-accent bg-accent-soft" : open > 0 ? "border-line bg-surface" : "border-transparent bg-fill/70", selectable && "cursor-pointer hover:border-accent", placing && !qualified && "opacity-35")}
                                    onClick={() => selectable && assign(c.shiftId, sel!.id)}
                                  >
                                    <div className="mb-1 flex items-center justify-between px-0.5">
                                      <span className={cn("tabular rounded-md px-1.5 py-px text-[12px] font-semibold", overbookedN > 0 ? "bg-critical text-white" : open <= 0 ? "bg-positive-soft text-positive" : filledN === 0 ? "bg-critical-soft text-critical" : "bg-caution-soft text-caution")} title={`${filledN} of ${c.required} filled${c.agency.some((b) => b.kind === "agency") ? ` (${c.agency.filter((b) => b.kind === "agency").length} agency)` : ""}`}>
                                        {filledN + overbookedN}/{c.required}
                                      </span>
                                      {props.permissions.manage && (
                                        <span className="flex opacity-0 transition-opacity group-hover/cell:opacity-100">
                                          <button className="rounded p-0.5 text-faint hover:bg-fill hover:text-ink" aria-label="Remove an opening" onClick={(e) => (e.stopPropagation(), run(() => adjustOpeningsAction(c.shiftId, -1)))}>
                                            <Minus className="size-3" />
                                          </button>
                                          <button className="rounded p-0.5 text-faint hover:bg-fill hover:text-ink" aria-label="Add an opening" title={props.permissions.addExtra ? "Add an opening (over budget needs a reason)" : "Add an opening (over budget needs approval)"} onClick={(e) => (e.stopPropagation(), addOpening(c.shiftId, slotLabel))}>
                                            <Plus className="size-3" />
                                          </button>
                                        </span>
                                      )}
                                    </div>
                                    <div className="space-y-1">
                                      {c.assigned.map((a) => (
                                        <div key={a.assignmentId} className={cn("group/chip flex items-center gap-1 rounded-lg px-1.5 py-1 text-[12px]", a.outcome === "warning" ? "bg-caution-soft" : a.outcome === "approval_required" || a.outcome === "hard_block" ? "bg-[#f3ecff]" : "bg-fill")} title={a.warnings.join("\n") || undefined}>
                                          {a.outcome !== "ok" && <ShieldAlert className="size-3 shrink-0 text-caution" />}
                                          <span className="min-w-0 flex-1 truncate">{a.name}</span>
                                          {props.permissions.manage && (
                                            <button className="shrink-0 rounded text-faint opacity-0 hover:text-critical group-hover/chip:opacity-100" aria-label={`Remove ${a.name}`} onClick={(e) => (e.stopPropagation(), run(() => unassignAction(a.assignmentId)))}>
                                              <X className="size-3" />
                                            </button>
                                          )}
                                        </div>
                                      ))}
                                      {c.agency.map((b) =>
                                        b.kind === "staff" ? (
                                          <div key={b.bookingId} className="group/chip flex items-center gap-1 rounded-lg border-l-[3px] border-accent bg-accent-soft px-1.5 py-0.5 text-[12px]" title={`Goldwater staff filling in: ${b.label}`}>
                                            <span className="min-w-0 flex-1">
                                              <span className="block truncate">{b.label}</span>
                                              <span className="block text-[9px] font-bold uppercase leading-3 tracking-wide text-accent">Staff</span>
                                            </span>
                                            {props.permissions.manage && (
                                              <button className="shrink-0 rounded text-faint opacity-0 hover:text-critical group-hover/chip:opacity-100" aria-label={`Remove ${b.label} from this shift`} onClick={(e) => (e.stopPropagation(), run(() => cancelAgencyAction(b.bookingId)))}>
                                                <X className="size-3" />
                                              </button>
                                            )}
                                          </div>
                                        ) : (
                                          <div key={b.bookingId} className="group/chip flex items-center gap-1 rounded-lg border-l-[3px] border-[#FF6B5B] bg-[#fff1ee] px-1.5 py-0.5 text-[12px]" title={`Agency: ${b.agency}${b.label !== "Agency" ? ` · ${b.label}` : ""}`}>
                                            <span className="min-w-0 flex-1">
                                              <span className="block truncate">{b.label === "Agency" ? b.agency : b.label}</span>
                                              <span className="block text-[9px] font-bold uppercase leading-3 tracking-wide text-[#e0523f]">Agency</span>
                                            </span>
                                            {props.permissions.manage && (
                                              <button className="shrink-0 rounded text-faint opacity-0 hover:text-critical group-hover/chip:opacity-100" aria-label={`Remove agency booking ${b.label}`} onClick={(e) => (e.stopPropagation(), run(() => cancelAgencyAction(b.bookingId)))}>
                                                <X className="size-3" />
                                              </button>
                                            )}
                                          </div>
                                        ),
                                      )}
                                      {props.overbooked
                                        .filter((o) => o.shiftId === c.shiftId)
                                        .map((o) => (
                                          <div key={o.id} className="flex items-center gap-1 rounded-lg border-2 border-critical bg-critical-soft px-1.5 py-0.5 text-[12px] text-critical" title={`Clipboard booked ${o.workerName ?? "someone"} (${o.bookedTimes}) but this shift is already at budget. Cancel this booking in Clipboard.`}>
                                            <AlertTriangle className="size-3 shrink-0" />
                                            <span className="min-w-0 flex-1">
                                              <span className="block truncate font-semibold">{o.workerName ?? "Agency"}</span>
                                              <span className="block text-[9px] font-extrabold uppercase leading-3 tracking-wide">Over budget · cancel</span>
                                            </span>
                                          </div>
                                        ))}
                                      {open > 0 &&
                                        Array.from({ length: open }).map((_, k) => (
                                          <div key={k} className={cn("group/open flex items-center justify-between gap-1 rounded-lg border border-dashed px-1.5 py-1 text-[12px]", selectable ? "border-accent/50 text-accent" : "border-line-strong text-faint")}>
                                            <span>Open</span>
                                            {props.permissions.manage && !placing && (
                                              <button
                                                className="flex items-center gap-0.5 rounded px-1 text-[11px] font-medium text-[#e0523f] opacity-0 hover:bg-[#fff1ee] focus:opacity-100 group-hover/open:opacity-100"
                                                aria-label={`Fill ${slotLabel} with agency or another staff member`}
                                                title="Fill this opening with agency, or type in another Goldwater staff member"
                                                onClick={(e) => (e.stopPropagation(), setAgencyFor({ shiftId: c.shiftId, label: slotLabel, open }))}
                                              >
                                                <Building2 className="size-3" /> Fill in
                                              </button>
                                            )}
                                          </div>
                                        ))}
                                    </div>
                                  </div>
                                );
                              })}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </GroupRows>
                  ))}
                </tbody>
              </table>
            </div>
            {(props.permissions.manage || props.permissions.addExtra) && (
              <AddShiftBar
                key={props.filters.pos}
                mode={props.permissions.addExtra ? "add" : "request"}
                templates={props.templates}
                positions={props.positions.filter((p) => !props.filters.pos || p.id === props.filters.pos)}
                days={props.days}
                onAdd={(t, p, d, n, reason, note) => run(() => (props.permissions.addExtra ? addShiftAction(props.schedule!.id, t, p, d, n, reason, note) : requestExtraShiftAction(props.schedule!.id, t, p, d, n, reason, note)))}
              />
            )}
          </div>

          {/* Staff panel */}
          {props.permissions.manage && (
            <aside className="w-full shrink-0 rounded-2xl border border-black/[0.04] bg-surface shadow-card xl:sticky xl:top-6 xl:max-h-[calc(100dvh-3rem)] xl:w-[300px] xl:overflow-hidden">
              <div className="border-b border-line p-4">
                <div className="mb-2 text-[15px] font-semibold">Staff</div>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
                  <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search staff" className="h-9 pl-9 text-[14px]" />
                </div>
                <p className="mt-2 text-[12px] text-faint">Drag onto an opening, or tap a name, then an opening. Hours are this week across all facilities.</p>
              </div>
              <ul className="max-h-[520px] divide-y divide-line/70 overflow-y-auto xl:max-h-[calc(100dvh-16rem)]">
                {visibleRoster.map((e) => (
                  <li key={e.id}>
                    <button
                      draggable
                      onDragStart={(ev) => {
                        ev.dataTransfer.setData("text/employee-id", e.id);
                        ev.dataTransfer.effectAllowed = "copy";
                        setDragging(e.id);
                      }}
                      onDragEnd={() => setDragging(null)}
                      onClick={() => setSelected((s) => (s === e.id ? null : e.id))}
                      className={cn("flex w-full cursor-grab items-center gap-2 px-3 py-2.5 text-left transition-colors active:cursor-grabbing", selected === e.id ? "bg-accent-soft" : "hover:bg-fill/70")}
                      aria-pressed={selected === e.id}
                    >
                      <GripVertical className="size-3.5 shrink-0 text-line-strong" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-[14px] font-medium">{e.name}</span>
                          {e.credentialIssue && <span title="Credential needs attention"><ShieldAlert className="size-3.5 shrink-0 text-caution" /></span>}
                        </span>
                        <span className="flex flex-wrap items-center gap-1 text-[11px] text-muted">
                          {e.positions.map((p) => p.code).join(" · ") || "No classification"}
                          {TYPE[e.employmentType] && <span>· {TYPE[e.employmentType]}</span>}
                          {e.isPool && <span className="text-accent">· Pool</span>}
                          {!e.isHome && !e.isPool && <span className="text-accent">· Cross-facility</span>}
                          {e.status === "leave" && <span className="text-caution">· On leave</span>}
                          {e.unavailableDays.length > 0 && <span>· Off {e.unavailableDays.map((d) => DOW[d]).join("/")}</span>}
                        </span>
                      </span>
                      <span className={cn("tabular shrink-0 rounded-md px-1.5 py-0.5 text-[12px] font-semibold", e.overtimeRisk === "over" ? "bg-critical-soft text-critical" : e.overtimeRisk === "near" ? "bg-caution-soft text-caution" : "text-ink-2")} title={`Projected ${e.hours.projected}h · scheduled ${e.hours.scheduled}h · actual ${e.hours.actual}h${e.hours.otherFacilities ? ` · ${e.hours.otherFacilities}h at other facilities` : ""}`}>
                        {Math.round(e.hours.projected * 10) / 10}h
                      </span>
                    </button>
                  </li>
                ))}
                {visibleRoster.length === 0 && (
                  <li className="px-4 py-8 text-center text-[13px] text-muted">
                    {q ? (
                      "No staff match your search."
                    ) : (
                      <>
                        Nobody at {props.facility.name} is set up to work {props.tabs.find((t) => t.id === props.filters.pos)?.name ?? "this job type"} yet.
                        <span className="mt-1 block text-faint">
                          {props.roster.length} staff here. Check their job type on Employees; unmatched Paycor job titles are mapped in Settings → Integrations → Mappings.
                        </span>
                      </>
                    )}
                  </li>
                )}
              </ul>
            </aside>
          )}
        </div>
      )}

      {overBudget && (
        <OverBudgetDialog
          {...overBudget}
          pending={pending}
          onClose={() => setOverBudget(null)}
          onSubmit={(reason, note) =>
            run(
              () => (overBudget.mode === "reason" ? adjustOpeningsAction(overBudget.shiftId, 1, reason, note) : requestOpeningAction(overBudget.shiftId, 1, reason, note)),
              (r) => {
                setToast({ ok: r.ok, text: r.message });
                if (r.ok) setOverBudget(null);
              },
            )
          }
        />
      )}
      {agencyFor && (
        <AgencyDialog
          {...agencyFor}
          pending={pending}
          onClose={() => setAgencyFor(null)}
          onSubmit={(v) =>
            run(
              () => bookAgencyAction(agencyFor.shiftId, v),
              (r) => {
                setToast({ ok: r.ok, text: r.message });
                if (r.ok) setAgencyFor(null);
              },
            )
          }
        />
      )}
      {review && (
        <RuleReview
          result={review.result}
          employee={rosterById.get(review.employeeId)?.name ?? "This employee"}
          pending={pending}
          onClose={() => setReview(null)}
          onConfirm={(explanation) => assign(review.shiftId, review.employeeId, explanation)}
        />
      )}

      {toast && (
        <div role="status" className={cn("fixed bottom-6 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 items-start gap-3 rounded-2xl px-5 py-3.5 text-[14px] text-white shadow-pop", toast.ok ? "bg-ink" : "bg-critical")}>
          {toast.ok ? <Check className="mt-0.5 size-4 shrink-0" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" />}
          <span className="max-w-xl">{toast.text}</span>
          <button onClick={() => setToast(null)} aria-label="Dismiss" className="opacity-70 hover:opacity-100">
            <X className="size-4" />
          </button>
        </div>
      )}
    </div>
  );
}

/** Day / evening / night, from the shift's times: overnight shifts of 8 h+ are nights. */
export function timeOfDay(start: string, end: string): "day" | "evening" | "night" {
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const s = toMin(start);
  const e = toMin(end);
  const len = (e - s + 1440) % 1440 || 1440;
  if (e <= s && len >= 480) return "night";
  const h = Math.floor(s / 60);
  if (h >= 3 && h < 12) return "day";
  return h >= 22 || h < 3 ? "night" : "evening";
}

const TOD = {
  day: { label: "Day", icon: Sun, row: "bg-day-soft", text: "text-day", bar: "bg-[#f5a524]" },
  evening: { label: "Evening", icon: Sunset, row: "bg-evening-soft", text: "text-evening", bar: "bg-coral" },
  night: { label: "Night", icon: Moon, row: "bg-night-soft", text: "text-night", bar: "bg-accent" },
} as const;

function GroupRows({ g, days, children }: { g: { shiftCode: string; shiftName: string; start: string; end: string }; days: string[]; today: string; children: React.ReactNode }) {
  const t = TOD[g.start && g.end ? timeOfDay(g.start, g.end) : "day"];
  const Icon = t.icon;
  return (
    <>
      <tr className={t.row}>
        <td colSpan={days.length + 1} className="relative px-4 py-2 text-[12px] font-semibold uppercase tracking-wide">
          <span aria-hidden className={cn("absolute inset-y-1.5 left-0 w-1 rounded-r-full", t.bar)} />
          <span className={cn("inline-flex items-center gap-1.5", t.text)}>
            <Icon className="size-3.5" aria-hidden />
            {g.shiftName}
          </span>{" "}
          <span className="font-normal normal-case tracking-normal text-ink-2">· {fmtTime(g.start)}–{fmtTime(g.end)}</span>
          <span className="sr-only"> ({t.label} shift)</span>
        </td>
      </tr>
      {children}
    </>
  );
}

function RepeatButton({ onRepeat, disabled }: { onRepeat: (n: number) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(2);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="outline" size="sm" disabled={disabled}>
          <Repeat /> Repeat
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/25" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-3xl bg-surface p-6 shadow-pop">
          <Dialog.Title className="text-[20px] font-semibold tracking-tight">Repeat this week</Dialog.Title>
          <Dialog.Description className="mt-1 text-[14px] text-muted">Copies this week's assignments forward. Each one is re-checked against the rules; anything not allowed is left open.</Dialog.Description>
          <label className="mt-5 block text-[13px] font-medium text-ink-2">
            Number of weeks
            <Select value={n} onChange={(e) => setN(Number(e.target.value))} className="mt-1.5">
              {[1, 2, 3, 4, 6, 8].map((x) => (
                <option key={x} value={x}>
                  {x} week{x > 1 ? "s" : ""}
                </option>
              ))}
            </Select>
          </label>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="quiet" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setOpen(false);
                onRepeat(n);
              }}
            >
              Repeat
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RuleReview({ result, employee, pending, onClose, onConfirm }: { result: BoardResult; employee: string; pending: boolean; onClose: () => void; onConfirm: (explanation: string) => void }) {
  const [text, setText] = useState("");
  const blocked = result.status === "blocked";
  const canProceed = result.status === "needs_approval_reason" || (result.status === "needs_override" && !result.message.includes("Only someone"));
  const tone = { warning: "caution", approval_required: "accent", hard_block: "critical" } as const;
  const label = { warning: "Warning", approval_required: "Needs approval", hard_block: "Blocked" } as Record<string, string>;
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-3xl bg-surface p-6 shadow-pop sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7">
          <Dialog.Title className="text-[20px] font-semibold tracking-tight">{blocked ? `${employee} can't take this shift` : canProceed ? `Review before assigning ${employee}` : `${employee} needs an override`}</Dialog.Title>
          <Dialog.Description className="mt-1 text-[14px] text-muted">
            {result.hours && (
              <>
                Projected this week across all facilities: <strong className="tabular text-ink">{Math.round(result.hours.projected * 10) / 10}h → {Math.round(result.hours.after * 10) / 10}h</strong>
                {result.hours.threshold ? ` (overtime after ${result.hours.threshold}h)` : ""}.
              </>
            )}
          </Dialog.Description>
          <ul className="mt-5 space-y-2">
            {(result.results ?? []).map((r, i) => (
              <li key={i} className="flex items-start gap-3 rounded-xl bg-fill/70 px-3.5 py-3">
                <Badge tone={tone[r.outcome as keyof typeof tone] ?? "neutral"} className="mt-0.5 shrink-0">
                  {label[r.outcome] ?? r.outcome}
                </Badge>
                <div className="text-[14px]">
                  <div className="font-medium">{r.name}</div>
                  <div className="text-muted">{r.message}</div>
                </div>
              </li>
            ))}
          </ul>
          {canProceed && (
            <label className="mt-5 block text-[13px] font-medium text-ink-2">
              Explanation (required, saved to the audit log)
              <Textarea value={text} onChange={(e) => setText(e.target.value)} className="mt-1.5" placeholder="e.g. Census spike; DON approved extra hours" autoFocus />
            </label>
          )}
          {!canProceed && !blocked && <p className="mt-4 text-[14px] text-muted">{result.message}</p>}
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="quiet" onClick={onClose}>
              {canProceed ? "Cancel" : "Close"}
            </Button>
            {canProceed && (
              <Button disabled={pending || text.trim().length < 5} onClick={() => onConfirm(text)}>
                {result.status === "needs_approval_reason" ? "Approve and assign" : "Override and assign"}
              </Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Approvals({ approvals, canApprove, timezone, onDecide, pending }: { approvals: Approval[]; canApprove: boolean; timezone: string; onDecide: (id: string, ok: boolean, reason: string) => void; pending: boolean }) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  return (
    <div className="mb-5 rounded-2xl border border-black/[0.04] bg-surface p-4 shadow-card">
      <div className="mb-3 text-[15px] font-semibold">
        Waiting for approval <span className="tabular text-muted">({approvals.length})</span>
      </div>
      <ul className="space-y-3">
        {approvals.map((a) => (
          <li key={a.id} className="flex flex-col gap-2 rounded-xl bg-fill/60 p-3 lg:flex-row lg:items-center">
            <div className="min-w-0 flex-1 text-[14px]">
              <span className="font-medium">{a.employee}</span> · {a.position} · {new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: timezone }).format(new Date(a.startsAt))}
              <div className="text-[12px] text-muted">
                {a.reasons.join(" ")} {a.requestedBy && `Requested by ${a.requestedBy}.`}
              </div>
            </div>
            {canApprove ? (
              <div className="flex gap-2">
                <Input value={reasons[a.id] ?? ""} onChange={(e) => setReasons((r) => ({ ...r, [a.id]: e.target.value }))} placeholder="Reason" className="h-9 w-48 text-[14px]" />
                <Button size="sm" variant="outline" disabled={pending || (reasons[a.id] ?? "").trim().length < 5} onClick={() => onDecide(a.id, false, reasons[a.id])}>
                  Decline
                </Button>
                <Button size="sm" disabled={pending || (reasons[a.id] ?? "").trim().length < 5} onClick={() => onDecide(a.id, true, reasons[a.id])}>
                  Approve
                </Button>
              </div>
            ) : (
              <Badge tone="caution">Pending</Badge>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Going over a shift's staffing budget: approvers give a reason, schedulers send a request. */
function OverBudgetDialog({ label, mode, message, pending, onClose, onSubmit }: { label: string; mode: "request" | "reason"; message: string; pending: boolean; onClose: () => void; onSubmit: (reason: string, note: string) => void }) {
  const [reason, setReason] = useState("transport");
  const [note, setNote] = useState("");
  const noteNeeded = reason === "other" && note.trim().length < 5;
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 rounded-t-3xl bg-surface p-6 shadow-pop sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7">
          <Dialog.Title className="text-[20px] font-semibold tracking-tight">{mode === "request" ? "Request one more person" : "Over the staffing budget"}</Dialog.Title>
          <Dialog.Description className="mt-1 text-[14px] text-muted">
            {label}. {mode === "request" ? "This shift is already at its staffing budget. A regional director or corporate admin will review your request." : "This shift is already at its staffing budget. Your reason is saved with the approval."}
          </Dialog.Description>
          {message && mode === "request" && <p className="sr-only">{message}</p>}
          <label className="mt-5 block text-[13px] font-medium text-ink-2">
            Reason
            <Select value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1.5">
              {REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="mt-4 block text-[13px] font-medium text-ink-2">
            {reason === "other" ? "Why is it needed?" : "Note (optional)"}
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} className="mt-1.5" placeholder="e.g. Resident on 1:1 watch overnight" />
          </label>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={pending || noteNeeded} onClick={() => onSubmit(reason, note)}>
              {mode === "request" ? "Send request" : "Approve and add"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const AGENCY_KEY = "shq_last_agency";

function AgencyDialog({ label, pending, onClose, onSubmit }: { label: string; open: number; pending: boolean; onClose: () => void; onSubmit: (v: { kind: "agency" | "staff"; agency: string; workerName: string; note: string }) => void }) {
  const [kind, setKind] = useState<"agency" | "staff">("agency");
  const [agency, setAgency] = useState(() => (typeof window !== "undefined" && window.localStorage.getItem(AGENCY_KEY)) || "Clipboard");
  const [workerName, setWorkerName] = useState("");
  const [note, setNote] = useState("");
  const staff = kind === "staff";
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 rounded-t-3xl bg-surface p-6 shadow-pop sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7">
          <Dialog.Title className="text-[20px] font-semibold tracking-tight">Fill this opening</Dialog.Title>
          <Dialog.Description className="mt-1 text-[14px] text-muted">
            {label}.{" "}
            {staff ? "For a Goldwater employee filling in outside their usual job (for example the DON on a nurse shift). Their hours come from their own clock punches." : "The opening shows as covered by agency. Their actual hours still come from the agency's daily file."}
          </Dialog.Description>
          <div className="mt-5 grid grid-cols-2 gap-1 rounded-xl bg-fill p-1" role="radiogroup" aria-label="Who is filling it">
            {(
              [
                ["agency", "Agency"],
                ["staff", "Goldwater staff"],
              ] as const
            ).map(([k, text]) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => setKind(k)}
                className={cn("rounded-lg px-3 py-1.5 text-[14px] font-medium transition-colors", kind === k ? "bg-accent text-white shadow-sm" : "text-ink-2 hover:bg-surface")}
              >
                {text}
              </button>
            ))}
          </div>
          {staff ? (
            <label className="mt-4 block text-[13px] font-medium text-ink-2">
              Name
              <Input value={workerName} onChange={(e) => setWorkerName(e.target.value)} className="mt-1.5" maxLength={80} placeholder="e.g. Dana N. (DON)" autoFocus />
            </label>
          ) : (
            <div className="mt-4 grid grid-cols-2 gap-3">
              <label className="block text-[13px] font-medium text-ink-2">
                Agency
                <Input value={agency} onChange={(e) => setAgency(e.target.value)} className="mt-1.5" maxLength={60} />
              </label>
              <label className="block text-[13px] font-medium text-ink-2">
                Name
                <Input value={workerName} onChange={(e) => setWorkerName(e.target.value)} className="mt-1.5" maxLength={80} placeholder="e.g. Maria S." autoFocus />
              </label>
            </div>
          )}
          <label className="mt-4 block text-[13px] font-medium text-ink-2">
            Note (optional)
            <Input value={note} onChange={(e) => setNote(e.target.value)} className="mt-1.5" maxLength={200} placeholder={staff ? "e.g. Covering a call-off" : "e.g. Booked through the Clipboard app"} />
          </label>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={pending || !workerName.trim() || (!staff && !agency.trim())}
              onClick={() => {
                if (!staff) window.localStorage.setItem(AGENCY_KEY, agency.trim());
                onSubmit({ kind, agency: staff ? "" : agency.trim(), workerName, note });
              }}
            >
              {staff ? "Add to shift" : "Book agency"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const REASONS = [
  { value: "transport", label: "Transport" },
  { value: "one_to_one", label: "1:1 patient" },
  { value: "other", label: "Other" },
];

function AddShiftBar({ mode, templates, positions, days, onAdd }: { mode: "add" | "request"; templates: { id: string; name: string }[]; positions: { id: string; code: string; name: string }[]; days: string[]; onAdd: (t: string, p: string, d: string, n: number, reason: string, note: string) => void }) {
  const [open, setOpen] = useState(false);
  const [t, setT] = useState(templates[0]?.id ?? "");
  const [p, setP] = useState(positions[0]?.id ?? "");
  const [d, setD] = useState(days[0]);
  const [n, setN] = useState(1);
  const [reason, setReason] = useState("transport");
  const [note, setNote] = useState("");
  const request = mode === "request";
  if (!open)
    return (
      <div className="border-t border-line px-4 py-3">
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          <Plus /> {request ? "Request an extra shift" : "Add a shift outside the budget"}
        </Button>
      </div>
    );
  const noteNeeded = reason === "other" && note.trim().length < 5;
  return (
    <div className="flex flex-wrap items-end gap-2 border-t border-line px-4 py-3 text-[13px]">
      <Select value={d} onChange={(e) => setD(e.target.value)} className="h-9 w-auto" aria-label="Day">
        {days.map((x) => (
          <option key={x} value={x}>
            {dayLabel(x).dow} {dayLabel(x).num}
          </option>
        ))}
      </Select>
      <Select value={t} onChange={(e) => setT(e.target.value)} className="h-9 w-auto" aria-label="Shift">
        {templates.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </Select>
      <Select value={p} onChange={(e) => setP(e.target.value)} className="h-9 w-auto" aria-label="Position">
        {positions.map((x) => (
          <option key={x.id} value={x.id}>
            {x.code}
          </option>
        ))}
      </Select>
      <Select value={n} onChange={(e) => setN(Number(e.target.value))} className="h-9 w-auto" aria-label="Openings">
        {[1, 2, 3, 4, 5].map((x) => (
          <option key={x} value={x}>
            {x} {x > 1 ? "people" : "person"}
          </option>
        ))}
      </Select>
      {(
        <>
          <Select value={reason} onChange={(e) => setReason(e.target.value)} className="h-9 w-auto" aria-label="Reason">
            {REASONS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={reason === "other" ? "Why is it needed?" : "Note (optional)"} className="h-9 w-56 text-[14px]" aria-label="Note" />
        </>
      )}
      <Button
        size="sm"
        disabled={noteNeeded}
        onClick={() => {
          onAdd(t, p, d, n, reason, note);
          setOpen(false);
          setNote("");
        }}
      >
        {request ? "Send request" : "Approve and add"}
      </Button>
      <Button size="sm" variant="quiet" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </div>
  );
}

function ExtraRequests({ requests, canDecide, onDecide, pending }: { requests: ExtraRequest[]; canDecide: boolean; onDecide: (id: string, ok: boolean, reason: string) => void; pending: boolean }) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const waiting = requests.filter((r) => r.status === "pending").length;
  return (
    <div className="mb-5 rounded-2xl border border-black/[0.04] bg-surface p-4 shadow-card">
      <div className="mb-3 text-[15px] font-semibold">
        Extra shift requests {waiting > 0 && <span className="tabular text-muted">({waiting} waiting)</span>}
      </div>
      <ul className="space-y-3">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-col gap-2 rounded-xl bg-fill/60 p-3 lg:flex-row lg:items-center">
            <div className="min-w-0 flex-1 text-[14px]">
              <span className="font-medium">
                {r.moreOnShift ? `${r.count} more` : `${r.count} ×`} {r.position}
              </span>{" "}
              · {r.shift} · {dayLabel(r.date).dow} {dayLabel(r.date).num}
              <div className="text-[12px] text-muted">
                {r.reason}
                {r.note ? `: ${r.note}` : ""}. {r.requestedBy && `Requested by ${r.requestedBy}.`} {r.decisionReason && `Decision note: ${r.decisionReason}`}
              </div>
            </div>
            {r.status !== "pending" ? (
              <Badge tone={r.status === "approved" ? "positive" : "neutral"}>{r.status === "approved" ? (r.selfApproved ? "Added by an approver" : "Approved") : "Declined"}</Badge>
            ) : canDecide ? (
              <div className="flex gap-2">
                <Input value={reasons[r.id] ?? ""} onChange={(e) => setReasons((x) => ({ ...x, [r.id]: e.target.value }))} placeholder="Note (needed to decline)" className="h-9 w-48 text-[14px]" />
                <Button size="sm" variant="outline" disabled={pending || (reasons[r.id] ?? "").trim().length < 3} onClick={() => onDecide(r.id, false, reasons[r.id] ?? "")}>
                  Decline
                </Button>
                <Button size="sm" disabled={pending} onClick={() => onDecide(r.id, true, reasons[r.id] ?? "")}>
                  Approve
                </Button>
              </div>
            ) : (
              <Badge tone="caution">Waiting for approval</Badge>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
