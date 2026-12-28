"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import type { Grain, TrendPoint, TrendsReport } from "@/server/report-trends";

type Measure = "dollars" | "hours";
type Basis = "total" | "ppd";
const GRAIN_LABEL: Record<Grain, string> = { daily: "Daily", weekly: "Weekly", biweekly: "Biweekly", monthly: "Monthly" };
const PERIOD_WORD: Record<Grain, string> = { daily: "day", weekly: "week", biweekly: "pay period", monthly: "month" };

function valueOf(p: TrendPoint, m: Measure, b: Basis): number | null {
  const v = m === "dollars" ? p.dollars : p.hours;
  if (v === null) return null;
  if (b === "ppd") return p.residentDays ? v / p.residentDays : null;
  return v;
}
/** The agency part of a bar, on the same measure and basis. */
function agencyOf(p: TrendPoint, m: Measure, b: Basis): number | null {
  const v = m === "dollars" ? p.agencyDollars : p.agencyHours;
  if (v === null || !v) return null;
  if (b === "ppd") return p.residentDays ? v / p.residentDays : null;
  return v;
}
/** Colour key for the stacked bars; only shown when some agency is in the bars. */
function Legend({ dark }: { dark?: boolean }) {
  return (
    <div className={cn("flex items-center gap-4 text-[12px]", dark ? "text-white/75" : "text-muted")}>
      <span className="inline-flex items-center gap-1.5">
        <span className={cn("size-2.5 rounded-sm", dark ? "bg-periwinkle" : "bg-accent")} />
        Goldwater staff
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="size-2.5 rounded-sm bg-coral" />
        Agency
      </span>
    </div>
  );
}
function fmt(v: number | null, m: Measure, b: Basis) {
  if (v === null) return "—";
  if (m === "dollars") return v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: b === "ppd" ? 2 : 0, minimumFractionDigits: b === "ppd" ? 2 : 0 });
  return b === "ppd" ? v.toFixed(2) : `${Math.round(v).toLocaleString("en-US")} h`;
}
// No % to or from an empty period (usually punches not imported yet, not a real −100%).
const change = (a: number | null, b: number | null) => (a === null || b === null || !a || !b ? null : ((a - b) / b) * 100);
const pctText = (c: number) => `${c > 0 ? "+" : c < 0 ? "−" : ""}${Math.abs(c).toFixed(1)}%`;

function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { v: T; l: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex items-center overflow-hidden rounded-xl border border-line bg-surface text-[13px] shadow-card" role="radiogroup" aria-label={label}>
      <span className="border-r border-line bg-fill px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-faint">{label}</span>
      {options.map((o) => (
        <button key={o.v} role="radio" aria-checked={value === o.v} onClick={() => onChange(o.v)} className={cn("px-3.5 py-2 font-semibold", value === o.v ? "bg-midnight text-white" : "text-ink-2 hover:text-ink")}>
          {o.l}
        </button>
      ))}
    </div>
  );
}

/**
 * Bars with a trend line and the change from the previous period above each bar (red = up, green = down).
 * With `agency`, each bar is split: Goldwater staff at the bottom, agency (coral) stacked on top.
 */
function Chart({ values, agency, labels, partial, dark, zoom, height = 190, m, b }: { values: (number | null)[]; agency?: (number | null)[]; labels: string[]; partial: boolean[]; dark?: boolean; zoom?: boolean; height?: number; m: Measure; b: Basis }) {
  const W = 600;
  const H = height;
  const top = 26;
  const bottom = 22;
  const nums = values.filter((v): v is number => v !== null);
  const max = nums.length ? Math.max(...nums) : 0;
  const min = zoom && nums.length ? Math.min(...nums) * 0.85 : 0;
  const span = max - min || 1;
  const step = W / Math.max(values.length, 1);
  const bw = Math.min(56, step * 0.55);
  const y = (v: number) => top + (H - top - bottom) * (1 - (v - min) / span);
  const pts = values.map((v, i) => (v === null ? null : { x: step * i + step / 2, y: y(v) }));
  const line = pts.filter(Boolean) as { x: number; y: number }[];
  const showLabels = values.length <= 16;
  const showEvery = values.length > 16 ? Math.ceil(values.length / 12) : 1;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Trend chart">
      {[0, 0.5, 1].map((g) => (
        <line key={g} x1={0} x2={W} y1={top + (H - top - bottom) * g} y2={top + (H - top - bottom) * g} className={dark ? "stroke-white/15" : "stroke-line"} strokeWidth={1} />
      ))}
      {values.map((v, i) => {
        if (v === null) return null;
        const a = Math.min(agency?.[i] ?? 0, v);
        const x = step * i + (step - bw) / 2;
        const tip = `${labels[i]}${partial[i] ? " (so far)" : ""}: ${fmt(v, m, b)}${a ? ` (Goldwater staff ${fmt(v - a, m, b)}, agency ${fmt(a, m, b)})` : ""}`;
        return (
          <g key={i} className={cn(partial[i] && "opacity-45")}>
            <title>{tip}</title>
            <rect x={x} y={y(v)} width={bw} height={Math.max(0, H - bottom - y(v))} rx={3} className={dark ? "fill-periwinkle" : "fill-accent"} />
            {a > 0 && (
              // The agency part, drawn over the top of the bar with a thin gap so the two read apart.
              <rect x={x} y={y(v)} width={bw} height={Math.max(0, y(v - a) - y(v))} rx={3} className={cn("fill-coral", dark ? "stroke-midnight" : "stroke-white")} strokeWidth={1.5} />
            )}
          </g>
        );
      })}
      {line.length > 1 && <polyline points={line.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" className={dark ? "stroke-white" : "stroke-midnight"} strokeWidth={2.5} strokeLinejoin="round" />}
      {pts.map((p, i) => p && <circle key={i} cx={p.x} cy={p.y} r={4} className={dark ? "fill-midnight stroke-white" : "fill-white stroke-midnight"} strokeWidth={2} />)}
      {showLabels &&
        pts.map((p, i) => {
          // No % on a period that's cut short or still in progress: it isn't comparable.
          const c = i && !partial[i] && !partial[i - 1] ? change(values[i], values[i - 1]) : null;
          if (!p || c === null) return null;
          return (
            <text key={i} x={p.x} y={p.y - 9} textAnchor="middle" className={cn("text-[13px] font-bold", c > 0 ? (dark ? "fill-[#ff9a8f]" : "fill-critical") : dark ? "fill-[#7ee2a8]" : "fill-positive")}>
              {pctText(c)}
            </text>
          );
        })}
      {labels.map((l, i) =>
        i % showEvery ? null : (
          <text key={i} x={step * i + step / 2} y={H - 5} textAnchor="middle" className={cn("text-[12px]", dark ? "fill-white/60" : "fill-faint")}>
            {l}
          </text>
        ),
      )}
    </svg>
  );
}

const hasAgency = (pts: TrendPoint[]) => pts.some((p) => p.agencyHours > 0);

export function TrendsView({ r }: { r: TrendsReport }) {
  const router = useRouter();
  const [m, setM] = useState<Measure>(r.dollarsAvailable ? "dollars" : "hours");
  const [b, setB] = useState<Basis>("total");
  const [open, setOpen] = useState<string | null>(null);
  const labels = r.periods.map((p) => p.label);
  const partial = r.periods.map((p) => p.partial);
  const setGrain = (g: Grain) => {
    const q = new URLSearchParams(window.location.search);
    q.set("view", "trends");
    q.set("grain", g);
    // Each grouping has its own sensible default range unless dates were picked.
    router.push(`/reports?${q}`);
  };
  const latest = (pts: TrendPoint[]) => {
    const i = pts.length - 1;
    return { v: i >= 0 ? valueOf(pts[i], m, b) : null, prev: i > 0 ? valueOf(pts[i - 1], m, b) : null };
  };
  const co = latest(r.company);
  const n = r.periods.length;
  const coChange = n > 1 && !partial[n - 1] && !partial[n - 2] ? change(co.v, co.prev) : null;
  const unit = `${m === "dollars" ? "dollars" : "hours"}${b === "ppd" ? " per patient-day" : ""}`;
  const fac = r.facilities.find((f) => f.id === open);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Seg label="Group by" value={r.grain} options={(Object.keys(GRAIN_LABEL) as Grain[]).map((g) => ({ v: g, l: GRAIN_LABEL[g] }))} onChange={setGrain} />
        {r.dollarsAvailable && <Seg label="Measure" value={m} options={[{ v: "dollars", l: "Dollars" }, { v: "hours", l: "Hours" }]} onChange={setM} />}
        <Seg label="Basis" value={b} options={[{ v: "total", l: "Total" }, { v: "ppd", l: "Per patient-day" }]} onChange={setB} />
      </div>

      <div className="rounded-3xl bg-gradient-to-br from-midnight to-midnight-2 px-6 pb-3 pt-5 text-white shadow-pop">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[17px] font-bold">Company-wide · {r.facilities.length} {r.facilities.length === 1 ? "building" : "buildings"}</h2>
          <span className="text-[12px] text-white/60">
            {GRAIN_LABEL[r.grain]} · {r.label}
          </span>
        </div>
        <div className="tabular mt-1 text-[30px] font-extrabold tracking-tight">{fmt(co.v, m, b)}</div>
        <div className="text-[13px] text-white/70">
          Latest {PERIOD_WORD[r.grain]} ({labels.at(-1)}
          {partial.at(-1) ? ", so far" : ""}){coChange !== null ? ` · ${pctText(coChange)} vs the one before` : ""}
        </div>
        {hasAgency(r.company) && (
          <div className="mt-2">
            <Legend dark />
          </div>
        )}
        <div className="mt-2">
          <Chart dark values={r.company.map((p) => valueOf(p, m, b))} agency={r.company.map((p) => agencyOf(p, m, b))} labels={labels} partial={partial} m={m} b={b} height={170} />
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {r.facilities.map((f) => {
          const l = latest(f.points);
          const fl = f.periods.map((p) => p.label);
          const fp = f.periods.map((p) => p.partial);
          return (
            <button key={f.id} onClick={() => setOpen(f.id)} className="rounded-3xl text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
              <Card className="h-full px-6 pb-3 pt-5 transition-all hover:-translate-y-0.5 hover:shadow-pop">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-[19px] font-extrabold tracking-tight">{f.name}</h3>
                  <span className="rounded-full bg-fill px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-ink-2">{f.code}</span>
                </div>
                <div className="tabular mt-1 text-[28px] font-extrabold tracking-tight">{fmt(l.v, m, b)}</div>
                <div className="text-[13px] text-muted">
                  latest {r.grain === "biweekly" && f.periods.at(-1) ? `pay period ${f.periods.at(-1)!.from.slice(5).replace("-", "/")}–${f.periods.at(-1)!.to.slice(5).replace("-", "/")}` : fl.at(-1)} · {unit}
                </div>
                {hasAgency(f.points) && (
                  <div className="mt-2">
                    <Legend />
                  </div>
                )}
                <div className="mt-2">
                  <Chart values={f.points.map((p) => valueOf(p, m, b))} agency={f.points.map((p) => agencyOf(p, m, b))} labels={fl} partial={fp} m={m} b={b} />
                </div>
              </Card>
            </button>
          );
        })}
      </div>

      <p className="text-[12px] leading-relaxed text-faint">
        Hours are clocked hours from Attendance on Demand.{" "}
        {r.dollarsAvailable ? `Dollars are an estimate: hours × each person's Paycor base rate, plus half-time over the weekly overtime threshold (${r.ratedShare ?? 0}% of hours had a pay rate). Payroll remains the official record. ` : ""}
        Per patient-day divides by residents in house from the daily census. Faded bars are periods still in progress or cut short by the dates. Agency (coral, on top of each bar) is Clipboard&rsquo;s worked shifts: their hours, and dollars = what Clipboard charged (not an estimate). Agency is left out when you narrow to a department or one person.
      </p>

      <Dialog.Root open={!!fac} onOpenChange={(o) => !o && setOpen(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px]" />
          <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-3xl bg-surface p-6 shadow-pop sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[min(1000px,94vw)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7">
            {fac && <Detail f={fac} r={r} m={m} b={b} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

function Detail({ f, r, m, b }: { f: TrendsReport["facilities"][number]; r: TrendsReport; m: Measure; b: Basis }) {
  const labels = f.periods.map((p) => p.label);
  const partial = f.periods.map((p) => p.partial);
  const money = (v: number | null, d = 0) => (v === null ? "—" : v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: d, minimumFractionDigits: d }));
  const num = (v: number | null, d = 0) => (v === null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }));
  const rows: { label: string; strong?: boolean; v: (p: TrendPoint) => string }[] = [
    ...(r.dollarsAvailable ? [{ label: "Labor $ (estimate)", strong: true, v: (p: TrendPoint) => money(p.dollars) }] : []),
    ...(r.dollarsAvailable && hasAgency(f.points) ? [{ label: "of which agency $", v: (p: TrendPoint) => (p.agencyDollars ? money(p.agencyDollars) : "—") }] : []),
    { label: "Clocked hours", strong: !r.dollarsAvailable, v: (p) => num(p.hours) },
    ...(hasAgency(f.points) ? [{ label: "of which agency hours", v: (p: TrendPoint) => (p.agencyHours ? num(p.agencyHours) : "—") }] : []),
    { label: "Patient-days", v: (p) => (p.residentDays ? num(p.residentDays) : "—") },
    ...(r.dollarsAvailable ? [{ label: "$ per patient-day", v: (p: TrendPoint) => (p.residentDays && p.dollars !== null ? money(p.dollars / p.residentDays, 2) : "—") }] : []),
    { label: "Hours per patient-day", v: (p) => (p.residentDays ? num(p.hours / p.residentDays, 2) : "—") },
  ];
  const jobs = f.jobs.filter((j) => j.points.some((p) => p.hours > 0)).slice(0, 12);
  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <Dialog.Title className="text-[22px] font-extrabold tracking-tight">{f.name}</Dialog.Title>
          <Dialog.Description className="mt-0.5 text-[14px] text-muted">
            {GRAIN_LABEL[r.grain]} · {r.label}
          </Dialog.Description>
        </div>
        <Dialog.Close className="rounded-full p-1.5 text-muted hover:bg-fill" aria-label="Close">
          <X className="size-5" />
        </Dialog.Close>
      </div>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-[14px]">
          <thead>
            <tr className="border-b border-line-strong text-[12px] font-medium uppercase tracking-wide text-faint">
              <th className="py-2 pr-3 text-left font-medium">Measure</th>
              {labels.map((l, i) => (
                <th key={i} className="px-2 py-2 text-right font-medium">
                  {l}
                  {partial[i] ? "*" : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className={cn("border-b border-line/70", row.strong && "bg-fill/60 font-semibold")}>
                <td className="whitespace-nowrap py-2 pr-3">{row.label}</td>
                {f.points.map((p, i) => (
                  <td key={i} className="tabular px-2 py-2 text-right">
                    {row.v(p)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {partial.some(Boolean) && <p className="mt-1 text-[12px] text-faint">* still in progress or cut short by the dates</p>}
      </div>
      <h3 className="mt-6 text-[13px] font-bold uppercase tracking-wide text-accent">By job · {m === "dollars" ? "labor $" : "hours"}{b === "ppd" ? " per patient-day" : ""}</h3>
      <p className="text-[12px] text-faint">Each box is one job&rsquo;s trend; bars sit on a zoomed scale. Red/green = change vs the period before.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {jobs.map((j) => {
          // Per patient-day uses the building's census for that period.
          const vals = j.points.map((p, i) => valueOf({ ...p, residentDays: f.points[i].residentDays }, m, b));
          return (
            <div key={j.job} className="rounded-2xl border border-line px-4 pb-1 pt-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[14px] font-semibold">{j.job}</span>
                <span className="tabular text-[15px] font-bold">{fmt(vals.at(-1) ?? null, m, b)}</span>
              </div>
              <Chart zoom values={vals} agency={j.job === "Agency" ? vals : undefined} labels={labels} partial={partial} m={m} b={b} height={150} />
            </div>
          );
        })}
        {!jobs.length && <p className="text-[14px] text-muted">No clocked hours in these dates.</p>}
      </div>
    </>
  );
}
