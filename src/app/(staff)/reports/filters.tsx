"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Download, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { BuildingCard } from "@/components/facility-picker";
import { Input } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { reportHref, type FilterOptions, type FilterState } from "./href";

const DAYS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const okDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= "2000-01-01";

/** From / To date boxes: the report updates as soon as both dates make sense. */
export function DateRange({ state }: { state: FilterState }) {
  const router = useRouter();
  const [r, setR] = useState({ from: state.from, to: state.to });
  const [err, setErr] = useState<string | null>(null);
  const set = (patch: Partial<typeof r>) => {
    const next = { ...r, ...patch };
    setR(next);
    if (!okDate(next.from) || !okDate(next.to)) return;
    if (next.from > next.to) return setErr("The start date is after the end date.");
    setErr(null);
    router.push(reportHref(state, { from: next.from, to: next.to }));
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2 rounded-2xl border border-line bg-surface px-3 py-1.5 shadow-card">
        <label className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-faint">
          From
          <Input type="date" className="h-9 w-auto border-0 px-1 text-[15px] font-semibold normal-case tracking-normal text-ink shadow-none" value={r.from} onChange={(e) => set({ from: e.target.value })} />
        </label>
        <span className="text-faint">–</span>
        <label className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-faint">
          To
          <Input type="date" className="h-9 w-auto border-0 px-1 text-[15px] font-semibold normal-case tracking-normal text-ink shadow-none" value={r.to} min={r.from} onChange={(e) => set({ to: e.target.value })} />
        </label>
      </div>
      {err && <span className="text-[12px] text-critical">{err}</span>}
    </div>
  );
}

/** Narrow the report by job type, department or weekday (small, below the tabs). */
export function ReportFilters({ state, options }: { state: FilterState; options: FilterOptions }) {
  const router = useRouter();
  const go = (patch: Partial<FilterState>) => router.push(reportHref(state, patch));
  const toggleDay = (d: number) => {
    const cur = state.dow.length ? state.dow : [0, 1, 2, 3, 4, 5, 6];
    const next = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort();
    go({ dow: next.length === 7 || next.length === 0 ? [] : next });
  };
  const any = state.dept.length || state.job.length || state.dow.length;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-1 text-[12px] font-semibold uppercase tracking-wide text-faint">Narrow to</span>
      <Pick label="Job types" allLabel="All job types" selected={state.job} options={options.jobs.map((j) => ({ value: j.id, label: j.code, hint: j.fills.length ? `includes ${j.fills.join(", ")}` : j.name !== j.code ? j.name : undefined }))} onApply={(job) => go({ job })} />
      <Pick label="Departments" allLabel="All departments" selected={state.dept} options={options.departments.map((d) => ({ value: d, label: d }))} onApply={(dept) => go({ dept })} />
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
      {any ? (
        <Button variant="quiet" size="sm" onClick={() => go({ dept: [], job: [], dow: [] })}>
          <X /> Clear
        </Button>
      ) : null}
    </div>
  );
}

/** The prominent building chooser at the top left of Reports (several buildings can be picked). */
export function ReportBuildings({ state, options }: { state: FilterState; options: FilterOptions }) {
  const router = useRouter();
  if (options.facilities.length < 2) return null;
  return <Pick prominent label="Buildings" allLabel="All buildings" selected={state.fac} options={options.facilities.map((f) => ({ value: f.id, label: f.name, hint: f.code }))} onApply={(fac) => router.push(reportHref(state, { fac }))} />;
}

export function Pick({ label, allLabel, selected, options, onApply, prominent, icon, iconClassName, clearLabel, countWord }: { label: string; allLabel: string; selected: string[]; options: { value: string; label: string; hint?: string }[]; onApply: (v: string[]) => void; prominent?: boolean; icon?: React.ReactNode; iconClassName?: string; clearLabel?: string; countWord?: string }) {
  const [draft, setDraft] = useState<string[]>(selected);
  const [open, setOpen] = useState(false);
  const names = options.filter((o) => selected.includes(o.value)).map((o) => o.label);
  const text = !selected.length ? allLabel : names.length <= 2 ? names.join(", ") : `${names.length} ${countWord ?? label.toLowerCase()}`;
  return (
    <Menu.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setDraft(selected);
      }}
    >
      <Menu.Trigger asChild>
        {prominent ? (
          <button className="inline-flex max-w-full rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-accent/40" aria-label={label}>
            <BuildingCard title={text} label={label} active={selected.length > 0} icon={icon} iconClassName={iconClassName} />
          </button>
        ) : (
        <button className={cn("inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium transition-colors", selected.length ? "border-accent/30 bg-accent-soft text-accent" : "border-line bg-surface text-ink-2 hover:text-ink")} aria-label={label}>
          {text}
          <ChevronDown className="size-3.5 opacity-70" />
        </button>
        )}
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
              {clearLabel ?? allLabel}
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

