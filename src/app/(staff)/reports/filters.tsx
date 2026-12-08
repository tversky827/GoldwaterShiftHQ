"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Download, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { reportHref, type FilterOptions, type FilterState } from "./href";

const PRESETS = [
  { k: "this_week", l: "This week" },
  { k: "last_week", l: "Last week" },
  { k: "last_4_weeks", l: "Last 4 weeks" },
  { k: "last_3_months", l: "Last 3 months" },
  { k: "custom", l: "Custom" },
];
const DAYS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function ReportFilters({ state, options }: { state: FilterState; options: FilterOptions }) {
  const router = useRouter();
  const [custom, setCustom] = useState({ from: state.from, to: state.to });
  const go = (patch: Partial<FilterState>) => router.push(reportHref(state, patch));
  const toggleDay = (d: number) => {
    const cur = state.dow.length ? state.dow : [0, 1, 2, 3, 4, 5, 6];
    const next = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort();
    go({ dow: next.length === 7 || next.length === 0 ? [] : next });
  };
  const any = state.fac.length || state.dept.length || state.job.length || state.dow.length || state.emp;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex flex-wrap rounded-full bg-fill p-1 text-[13px]" role="radiogroup" aria-label="Period">
          {PRESETS.map((p) => (
            <button key={p.k} role="radio" aria-checked={state.preset === p.k} onClick={() => (p.k === "custom" ? go({ preset: "custom", from: custom.from, to: custom.to }) : go({ preset: p.k }))} className={cn("rounded-full px-3 py-1", state.preset === p.k ? "bg-surface font-semibold text-accent shadow-card" : "text-ink-2")}>
              {p.l}
            </button>
          ))}
        </div>
        {state.preset === "custom" && (
          <div className="flex items-center gap-2">
            <Input type="date" aria-label="From" className="h-9 w-auto" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            <span className="text-faint">–</span>
            <Input type="date" aria-label="To" className="h-9 w-auto" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
            <Button size="sm" variant="secondary" onClick={() => go({ preset: "custom", from: custom.from, to: custom.to })}>
              Apply
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {options.facilities.length > 1 && <Pick label="Buildings" allLabel="All buildings" selected={state.fac} options={options.facilities.map((f) => ({ value: f.id, label: f.name, hint: f.code }))} onApply={(fac) => go({ fac })} />}
        <Pick label="Departments" allLabel="All departments" selected={state.dept} options={options.departments.map((d) => ({ value: d, label: d }))} onApply={(dept) => go({ dept })} />
        <Pick label="Job types" allLabel="All job types" selected={state.job} options={options.jobs.map((j) => ({ value: j.id, label: j.code, hint: j.fills.length ? `includes ${j.fills.join(", ")}` : j.name !== j.code ? j.name : undefined }))} onApply={(job) => go({ job })} />
        <div className="inline-flex items-center gap-0.5 rounded-full bg-fill p-1" role="group" aria-label="Days of the week">
          {DAYS.map((d, i) => {
            const on = !state.dow.length || state.dow.includes(i);
            return (
              <button key={i} aria-pressed={on} title={DAY_NAMES[i]} aria-label={DAY_NAMES[i]} onClick={() => toggleDay(i)} className={cn("size-7 rounded-full text-[12px] font-semibold", on ? "bg-surface text-accent shadow-card" : "text-faint hover:text-ink-2")}>
                {d}
              </button>
            );
          })}
        </div>
        {state.emp && (
          <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft py-1 pl-3 pr-1 text-[13px] font-medium text-accent">
            {state.emp.name}
            <button aria-label="Remove person filter" className="rounded-full p-0.5 hover:bg-white/60" onClick={() => go({ emp: null })}>
              <X className="size-3.5" />
            </button>
          </span>
        )}
        {any ? (
          <Button variant="quiet" size="sm" onClick={() => go({ fac: [], dept: [], job: [], dow: [], emp: null })}>
            Clear filters
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function Pick({ label, allLabel, selected, options, onApply }: { label: string; allLabel: string; selected: string[]; options: { value: string; label: string; hint?: string }[]; onApply: (v: string[]) => void }) {
  const [draft, setDraft] = useState<string[]>(selected);
  const [open, setOpen] = useState(false);
  const names = options.filter((o) => selected.includes(o.value)).map((o) => o.label);
  const text = !selected.length ? allLabel : names.length <= 2 ? names.join(", ") : `${names.length} ${label.toLowerCase()}`;
  return (
    <Menu.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setDraft(selected);
      }}
    >
      <Menu.Trigger asChild>
        <button className={cn("inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium transition-colors", selected.length ? "border-accent/30 bg-accent-soft text-accent" : "border-line bg-surface text-ink-2 hover:text-ink")} aria-label={label}>
          {text}
          <ChevronDown className="size-3.5 opacity-70" />
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="start" sideOffset={6} className="z-50 w-72 rounded-2xl border border-line bg-surface p-1.5 shadow-pop">
          <div className="max-h-80 overflow-y-auto">
            {options.length === 0 && <div className="px-3 py-2 text-[13px] text-muted">Nothing to choose yet.</div>}
            {options.map((o) => {
              const on = draft.includes(o.value);
              return (
                <Menu.CheckboxItem
                  key={o.value}
                  checked={on}
                  onSelect={(e) => e.preventDefault()}
                  onCheckedChange={() => setDraft((d) => (on ? d.filter((x) => x !== o.value) : [...d, o.value]))}
                  className="flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-[14px] text-ink outline-none data-[highlighted]:bg-fill"
                >
                  <span className={cn("flex size-4 shrink-0 items-center justify-center rounded border", on ? "border-accent bg-accent text-white" : "border-line")}>{on && <Check className="size-3" />}</span>
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.hint && <span className="shrink-0 truncate text-[12px] text-faint">{o.hint}</span>}
                </Menu.CheckboxItem>
              );
            })}
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 border-t border-line px-1.5 pt-2">
            <Button variant="quiet" size="sm" onClick={() => setDraft([])}>
              {allLabel}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setOpen(false);
                onApply(draft);
              }}
            >
              Apply
            </Button>
          </div>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function ExportMenu({ query, showCost = false }: { query: string; showCost?: boolean }) {
  const [open, setOpen] = useState(false);
  const csv = [
    { k: "summary", l: "Summary by building" },
    { k: "explore", l: "Explore (current grouping)" },
    { k: "punch_detail", l: "Every punch" },
    { k: "shift_detail", l: "Every scheduled shift" },
    { k: "coverage", l: "Shift coverage" },
    { k: "overtime", l: "Overtime" },
    { k: "open_shifts", l: "Open shifts" },
    { k: "callouts", l: "Callouts" },
    { k: "not_scheduled", l: "Clocked, not scheduled" },
    { k: "no_punch", l: "Scheduled, no punch" },
    { k: "late_early", l: "Late and left early" },
    { k: "missed_punches", l: "Missed punches" },
    { k: "hours_by_job", l: "Hours by job type" },
    ...(showCost ? [{ k: "labor_cost", l: "Labor cost" }] : []),
  ];
  return (
    <div className="relative flex items-center gap-2">
      <Button asChild>
        <a href={`/api/reports/export?format=xlsx&${query}`}>
          <Download /> Export to Excel
        </a>
      </Button>
      <Button variant="outline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        CSV
      </Button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-2 max-h-[70vh] w-60 overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 shadow-pop" onMouseLeave={() => setOpen(false)}>
          {csv.map((c) => (
            <a key={c.k} href={`/api/reports/export?format=csv&sheet=${c.k}&${query}`} className="block rounded-xl px-3 py-2 text-[14px] text-ink-2 hover:bg-fill" onClick={() => setOpen(false)}>
              {c.l}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

/** Daily labor: one day (default yesterday) with ‹ › and buildings. */
export function DailyControls({ day, yesterday, fac, facilities }: { day: string; yesterday: string; fac: string[]; facilities: FilterOptions["facilities"] }) {
  const router = useRouter();
  const href = (d: string, f = fac) => {
    const q = new URLSearchParams({ view: "daily", day: d });
    for (const v of f) q.append("fac", v);
    return `/reports?${q}`;
  };
  const shift = (n: number) => {
    const t = new Date(`${day}T12:00:00Z`);
    t.setUTCDate(t.getUTCDate() + n);
    return t.toISOString().slice(0, 10);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" aria-label="Previous day" onClick={() => router.push(href(shift(-1)))}>
        ‹
      </Button>
      <Input type="date" aria-label="Day" className="h-9 w-auto" value={day} max={yesterday} onChange={(e) => e.target.value && router.push(href(e.target.value))} />
      <Button variant="outline" size="sm" aria-label="Next day" disabled={day >= yesterday} onClick={() => router.push(href(shift(1)))}>
        ›
      </Button>
      {day !== yesterday && (
        <Button variant="quiet" size="sm" onClick={() => router.push(href(yesterday))}>
          Yesterday
        </Button>
      )}
      {facilities.length > 1 && <Pick label="Buildings" allLabel="All buildings" selected={fac} options={facilities.map((f) => ({ value: f.id, label: f.name, hint: f.code }))} onApply={(f) => router.push(href(day, f))} />}
    </div>
  );
}
