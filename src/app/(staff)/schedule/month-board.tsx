"use client";

import { AlertTriangle, CalendarRange, Check, ChevronLeft, ChevronRight, Send, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Select } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { generateMonthAction, publishMonthAction, type BoardResult } from "./actions";
import { ViewSwitch } from "./view-switch";

interface MonthShift { code: string; name: string; start: string; required: number; people: string[] }
interface Day { date: string; inMonth: boolean; shifts: MonthShift[] }

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function MonthBoard(props: {
  facilities: { id: string; name: string }[];
  facility: { id: string; name: string; timezone: string };
  month: string;
  monthLabel: string;
  prevMonth: string;
  nextMonth: string;
  pos: string;
  tabs: { id: string; code: string; name: string }[];
  days: Day[];
  weeks: { weekStart: string; status: string | null }[];
  totals: { required: number; filled: number; open: number };
  weekHref: string;
  permissions: { manage: boolean; publish: boolean };
  rulesConfirmed: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: props.facility.timezone });

  const run = (fn: () => Promise<BoardResult>) =>
    start(async () => {
      const r = await fn();
      setToast({ ok: r.ok, text: r.message });
      router.refresh();
    });
  const href = (patch: Record<string, string>) => {
    const p = new URLSearchParams({ view: "month", facilityId: props.facility.id, month: props.month, ...(props.pos ? { pos: props.pos } : {}), ...patch });
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    return `/schedule?${p}`;
  };
  const weekLink = (weekStart: string) => `/schedule?${new URLSearchParams({ view: "week", facilityId: props.facility.id, week: weekStart, ...(props.pos ? { pos: props.pos } : {}) })}`;

  const created = props.weeks.filter((w) => w.status).length;
  const published = props.weeks.filter((w) => w.status === "published").length;
  const anyDraft = props.weeks.some((w) => w.status === "draft");
  const pct = props.totals.required ? Math.round((props.totals.filled / props.totals.required) * 100) : 0;
  const tab = props.tabs.find((t) => t.id === props.pos);
  const rows: Day[][] = [];
  for (let i = 0; i < props.days.length; i += 7) rows.push(props.days.slice(i, i + 7));
  const monthName = props.monthLabel.split(" ")[0];

  return (
    <div className="-mx-2">
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-3">
            <Select value={props.facility.id} onChange={(e) => router.push(href({ facilityId: e.target.value, pos: "" }))} className="h-9 w-auto min-w-[260px] border-transparent bg-transparent pl-0 text-[13px] font-medium text-muted hover:text-ink" aria-label="Facility">
              {props.facilities.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
            <ViewSwitch current="month" weekHref={props.weekHref} monthHref={href({})} />
          </div>
          <div className="flex items-center gap-3">
            <h1 className="text-[28px] font-extrabold tracking-[-0.02em] sm:text-[32px]">{props.monthLabel}</h1>
            <div className="flex items-center">
              <Button variant="quiet" size="icon" aria-label="Previous month" onClick={() => router.push(href({ month: props.prevMonth }))}>
                <ChevronLeft />
              </Button>
              <Button variant="quiet" size="icon" aria-label="Next month" onClick={() => router.push(href({ month: props.nextMonth }))}>
                <ChevronRight />
              </Button>
              <Button variant="quiet" size="sm" onClick={() => router.push(href({ month: "" }))}>
                This month
              </Button>
            </div>
          </div>
          {created > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[14px] text-muted">
              <Badge tone={published === props.weeks.length ? "positive" : "neutral"}>{published === props.weeks.length ? "Published" : published ? `${published} of ${props.weeks.length} weeks published` : "Draft"}</Badge>
              <span className="tabular">
                {tab?.name ?? "All"}, {monthName}: {props.totals.filled}/{props.totals.required} filled · {props.totals.open} open · {pct}% covered
              </span>
            </div>
          )}
        </div>
        {created > 0 && props.permissions.manage && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={pending} onClick={() => run(() => generateMonthAction(props.facility.id, props.month))} title="Create missing weeks and pick up budget changes">
              <CalendarRange /> {created < props.weeks.length ? "Create the rest of the month" : "Sync with budget"}
            </Button>
            {props.permissions.publish && (
              <Button size="md" disabled={pending} onClick={() => run(() => publishMonthAction(props.facility.id, props.month))}>
                <Send /> {published && !anyDraft ? `Republish ${monthName}` : `Publish ${monthName}`}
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
              aria-selected={props.pos === t.id}
              onClick={() => router.push(href({ pos: t.id }))}
              className={cn("rounded-full px-5 py-1.5 text-[14px] font-medium transition-colors", props.pos === t.id ? "bg-accent text-white shadow-[0_6px_16px_-8px_rgba(79,70,229,0.7)]" : "text-ink-2 hover:text-ink")}
            >
              {t.name}
            </button>
          ))}
        </div>
      )}

      {!props.rulesConfirmed && (
        <div className="mb-5 flex items-start gap-3 rounded-2xl bg-caution-soft px-4 py-3 text-[13px] text-caution">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>Scheduling and overtime rules use example values that haven&apos;t been confirmed yet. A corporate administrator can review and confirm them in Settings → Rules.</span>
        </div>
      )}

      {created === 0 ? (
        <div className="rounded-3xl border border-black/[0.04] bg-surface px-6 py-16 text-center shadow-card">
          <CalendarRange className="mx-auto size-10 text-faint" />
          <h2 className="mt-4 text-[20px] font-semibold tracking-tight">No schedule for {monthName} yet</h2>
          <p className="mx-auto mt-1 max-w-md text-[14px] text-muted">Creating the month turns the facility&apos;s staffing budget into open shifts for every week of {monthName}. Nobody is assigned until you place them.</p>
          {props.permissions.manage && (
            <div className="mt-6 flex justify-center">
              <Button size="lg" disabled={pending} onClick={() => run(() => generateMonthAction(props.facility.id, props.month))}>
                {pending ? "Creating…" : `Create ${monthName}'s schedule`}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-black/[0.04] bg-surface shadow-card">
          <div className="overflow-x-auto">
            <div className="min-w-[980px]">
              <div className="grid grid-cols-[84px_repeat(7,minmax(0,1fr))] border-b border-line">
                <div />
                {DOW.map((d) => (
                  <div key={d} className="px-2 py-2.5 text-center text-[12px] font-medium uppercase tracking-wide text-ink-2">
                    {d}
                  </div>
                ))}
              </div>
              {rows.map((week, wi) => {
                const w = props.weeks[wi];
                return (
                  <div key={w?.weekStart ?? wi} className="grid grid-cols-[84px_repeat(7,minmax(0,1fr))] border-b border-line/70 last:border-b-0">
                    <Link href={weekLink(week[0].date)} className="flex flex-col items-start gap-1 border-r border-line/70 px-2.5 py-2.5 text-[12px] text-muted hover:bg-fill/60" title="Open this week to assign people">
                      <span className="font-medium text-ink-2">Week</span>
                      {w?.status === "published" ? <Badge tone="positive">Published</Badge> : w?.status === "draft" ? <Badge>Draft</Badge> : <span className="text-faint">Not created</span>}
                    </Link>
                    {week.map((d) => {
                      const num = Number(d.date.slice(8));
                      return (
                        <Link
                          key={d.date}
                          href={weekLink(week[0].date)}
                          title="Open this week to assign people"
                          className={cn("group min-h-[112px] border-r border-line/50 px-1.5 py-1.5 transition-colors last:border-r-0 hover:bg-accent-soft/40", !d.inMonth && "bg-fill/50")}
                        >
                          <div className="mb-1 flex items-center justify-between px-0.5">
                            <span className={cn("flex size-6 items-center justify-center rounded-full text-[13px] font-semibold", d.date === today ? "bg-accent text-white" : d.inMonth ? "text-ink" : "text-faint")}>{num}</span>
                          </div>
                          <div className={cn("space-y-1", !d.inMonth && "opacity-60")}>
                            {d.shifts.map((s) => {
                              const open = Math.max(0, s.required - s.people.length);
                              return (
                                <div key={s.code} className="rounded-lg bg-fill/70 px-1.5 py-1 text-[11.5px] leading-snug">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="font-semibold text-ink">{s.code}</span>
                                    <span className={cn("tabular rounded px-1 text-[11px] font-semibold", open === 0 ? "bg-positive-soft text-positive" : s.people.length === 0 ? "bg-critical-soft text-critical" : "bg-caution-soft text-caution")}>
                                      {Math.min(s.people.length, s.required)}/{s.required}
                                    </span>
                                  </div>
                                  {s.people.length > 0 && <div className="text-ink-2">{s.people.join(", ")}</div>}
                                  {open > 0 && <div className="font-medium text-critical">{open} open</div>}
                                </div>
                              );
                            })}
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
          <p className="border-t border-line px-4 py-2.5 text-[12px] text-faint">Tap a day to open that week and place people. Days outside {monthName} are shaded.</p>
        </div>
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
