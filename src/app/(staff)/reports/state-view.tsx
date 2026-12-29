"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card, Select } from "@/components/ui/primitives";
import { STATE_CATEGORY_LABEL } from "@/lib/state-staffing";
import { cn } from "@/lib/utils";
import type { CategorySummary, StateDay, StateFacility, StateStaffingReport } from "@/server/report-state-staffing";

const h = (v: number, d = 0) => v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const shortDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const dayLink = (d: string, fac: string[]) => {
  const q = new URLSearchParams({ view: "state", day: d });
  for (const f of fac) q.append("fac", f);
  return `/reports?${q}`;
};

/** ◀ day ▶ with a dropdown of every day you can pick (past = actual, coming = forecast). */
export function StateDayPicker({ day, today, first, last, fac }: { day: string; today: string; first: string; last: string; fac: string[] }) {
  const router = useRouter();
  const past: string[] = [];
  for (let d = addDays(today, -1); d >= first; d = addDays(d, -1)) past.push(d);
  const coming: string[] = [];
  for (let d = today; d <= last; d = addDays(d, 1)) coming.push(d);
  const prev = addDays(day, -1);
  const next = addDays(day, 1);
  const arrow = "inline-flex size-11 items-center justify-center rounded-xl border border-line bg-surface text-ink-2 shadow-card hover:text-ink";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {prev >= first ? (
        <a href={dayLink(prev, fac)} className={arrow} aria-label="Day before">
          <ChevronLeft className="size-5" />
        </a>
      ) : (
        <span className={cn(arrow, "opacity-40")} />
      )}
      <Select aria-label="Day" className="h-11 w-auto min-w-[240px] text-[15px] font-bold" value={day} onChange={(e) => router.push(dayLink(e.target.value, fac))}>
        <optgroup label="Coming days (from the schedule)">
          {coming.map((d) => (
            <option key={d} value={d}>
              {d === today ? `Today, ${shortDay(d)}` : shortDay(d)}
            </option>
          ))}
        </optgroup>
        <optgroup label="Past days (clocked hours)">
          {past.map((d) => (
            <option key={d} value={d}>
              {d === addDays(today, -1) ? `Yesterday, ${shortDay(d)}` : shortDay(d)}
            </option>
          ))}
        </optgroup>
      </Select>
      {next <= last ? (
        <a href={dayLink(next, fac)} className={arrow} aria-label="Next day">
          <ChevronRight className="size-5" />
        </a>
      ) : (
        <span className={cn(arrow, "opacity-40")} />
      )}
      <span className={cn("ml-1 rounded-full px-3 py-1 text-[13px] font-semibold", day >= today ? "bg-accent-soft text-accent" : "bg-fill text-ink-2")}>{day >= today ? "Forecast from the schedule" : "Actual clocked hours"}</span>
    </div>
  );
}

type Pick = { f: StateFacility; d: StateDay };

/**
 * One day, every building: did we meet the state minimum? Then the quarter so far, one line per
 * building, with a dot per day (tap a dot to open that day).
 */
export function StateView({ day, dayReport, quarter, today, quarterLabel, fac }: { day: string; dayReport: StateStaffingReport; quarter: StateStaffingReport | null; today: string; quarterLabel: string; fac: string[] }) {
  const [pick, setPick] = useState<Pick | null>(null);
  const future = day >= today;
  const idx = dayReport.dates.indexOf(day);
  const rows = dayReport.facilities.map((f) => ({ f, d: f.days[idx] })).filter((x) => x.d);
  const withData = rows.filter((x) => x.d.status !== "nodata");
  const met = withData.filter((x) => x.d.status === "ok");
  const short = withData.filter((x) => x.d.status === "short");

  return (
    <div className="space-y-8">
      <section>
        <Card className={cn("px-6 py-5", !withData.length ? "" : short.length ? "border-critical/40 bg-critical-soft/40" : "border-positive/40 bg-positive-soft/40")}>
          <div className="text-[13px] font-semibold uppercase tracking-wide text-faint">{longDay(day)}</div>
          {withData.length ? (
            <>
              <div className="mt-1 text-[26px] font-extrabold leading-tight tracking-tight text-ink">
                {short.length === 0 ? (
                  <span className="text-positive">{future ? `${met.length === 1 ? "On track" : `All ${met.length} buildings are on track`}` : met.length === 1 ? "Met the state minimum" : `All ${met.length} buildings met the state minimum`}</span>
                ) : (
                  <>
                    <span className="text-critical">
                      {short.length} {short.length === 1 ? "building" : "buildings"} {future ? "will be short" : "fell short"}
                    </span>
                    {met.length > 0 && (
                      <span className="text-ink-2">
                        {" "}
                        · {met.length} {future ? "on track" : "met it"}
                      </span>
                    )}
                  </>
                )}
              </div>
              {short.length > 0 && <div className="mt-1 text-[15px] text-ink-2">Short: {short.map((x) => x.f.name).join(", ")}</div>}
            </>
          ) : (
            <div className="mt-1 text-[20px] font-bold text-ink-2">No data for this day yet</div>
          )}
        </Card>

        <Card className="mt-4 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-[14px]">
              <thead>
                <tr className="border-b border-line text-[12px] font-semibold uppercase tracking-wide text-faint">
                  <th className="px-5 py-3 text-left">Building</th>
                  <th className="px-3 py-3 text-left">Residents</th>
                  <th className="px-3 py-3 text-left">
                    All direct care
                    <div className="text-[11px] font-medium normal-case tracking-normal text-faint">3.8 h skilled, 2.5 h others</div>
                  </th>
                  <th className="px-3 py-3 text-left">
                    Nurses (RN + LPN)
                    <div className="text-[11px] font-medium normal-case tracking-normal text-faint">at least 25% of it</div>
                  </th>
                  <th className="px-3 py-3 text-left">
                    RNs
                    <div className="text-[11px] font-medium normal-case tracking-normal text-faint">at least 10% of it</div>
                  </th>
                  <th className="px-3 py-3" />
                </tr>
              </thead>
              <tbody>
                {rows.map(({ f, d }) => (
                  <tr key={f.id} className={cn("border-b border-line/70 last:border-0", d.status !== "nodata" && "cursor-pointer hover:bg-fill/60")} onClick={d.status !== "nodata" ? () => setPick({ f, d }) : undefined}>
                    <td className="px-5 py-3 font-semibold text-ink">{f.name}</td>
                    {d.status === "nodata" ? (
                      <td colSpan={5} className="px-3 py-3 text-[13px] text-faint">
                        {d.note ?? "No data"}
                      </td>
                    ) : (
                      <>
                        <td className="tabular px-3 py-3 text-ink-2">
                          <b className="text-ink">{h(d.residents)}</b>
                          <div className="text-[12px] text-muted">{h(d.skilled)} skilled</div>
                        </td>
                        <Result need={d.required} have={d.actual.total} filled={d.ifFilled?.total} />
                        <Result need={d.licensedRequired} have={d.actual.licensed} filled={d.ifFilled?.licensed} />
                        <Result need={d.rnRequired} have={d.actual.rn} filled={d.ifFilled?.rn} />
                        <td className="whitespace-nowrap px-3 py-3 text-right text-[13px] font-semibold text-accent">Details ›</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <p className="mt-2 text-[13px] text-muted">
          {future
            ? "Forecast: the people on the schedule now, plus staff who aren't on the schedule (DON, therapy…) at their usual hours, against each building's recent average census."
            : "Hours that count, from Attendance on Demand punches plus agency shifts, against that day's census."}{" "}
          Tap a building to see how it&rsquo;s worked out.
        </p>
      </section>

      {quarter && <QuarterSection r={quarter} label={quarterLabel} day={day} fac={fac} />}

      {(dayReport.notCounted.length > 0 || (quarter?.assumedSkilledDays ?? 0) > 0) && (
        <Card className="space-y-2 px-5 py-4 text-[13px] text-ink-2">
          {(quarter?.assumedSkilledDays ?? 0) > 0 && (
            <p>
              <b>{quarter!.assumedSkilledDays}</b> census {quarter!.assumedSkilledDays === 1 ? "day had" : "days had"} no Medicare count, so every resident was counted as skilled (the stricter reading).
            </p>
          )}
          {dayReport.notCounted.length > 0 && (
            <p>
              <b>Hours that don&rsquo;t count</b> (change in{" "}
              <a href="/settings/classifications" className="font-semibold text-accent underline">
                Settings → Classifications
              </a>{" "}
              if one should): {dayReport.notCounted.slice(0, 10).map((j) => `${j.job} (${h(j.hours)} h)`).join(", ")}.
            </p>
          )}
        </Card>
      )}

      <details className="rounded-2xl border border-line bg-surface px-5 py-4 text-[13px] leading-relaxed text-ink-2">
        <summary className="cursor-pointer text-[14px] font-semibold text-ink">How this is worked out</summary>
        <ul className="mt-3 list-disc space-y-1.5 pl-5">
          <li>
            <b>Hours needed</b> each day = 3.8 hours for every skilled resident (straight Medicare A, the census&rsquo;s MCR column) + 2.5 hours for every other resident in house.
          </li>
          <li>
            <b>Nurses (RN + LPN)</b> must provide at least 25% of the hours needed, and <b>RNs</b> at least 10%.
          </li>
          <li>
            <b>What counts:</b> RNs, LPNs, CNAs and other direct-care staff in full; the Director of Nursing at half (as RN time); social services and activities directors at 30%. Agency (Clipboard) shifts count. Each job type&rsquo;s setting is in Settings → Classifications, including set weekday hours for salaried staff who don&rsquo;t clock in.
          </li>
          <li>
            <b>Past days</b> use clocked hours (staff clock out for meals, so meals are already left out). <b>Coming days</b> use the schedule&rsquo;s paid hours less {dayReport.mealMinutes} minutes for meals on shifts of 6 hours or more, and each building&rsquo;s average census over its last {dayReport.basisDays} census days.
          </li>
          <li>
            <b>Fines:</b> the state looks at each quarter. A building is only fined in a category when it&rsquo;s more than 10% short, counting just the days it fell short. One short day isn&rsquo;t a fine by itself.
          </li>
          <li>This is an estimate to act on early; the state uses your payroll-based journal (PBJ) and self-reported census.</li>
        </ul>
      </details>

      <Detail pick={pick} future={future} onClose={() => setPick(null)} />
    </div>
  );
}

/** ✓ Met / ✗ Short N h, with "X of Y h needed" beneath. */
function Result({ need, have, filled }: { need: number; have: number; filled?: number }) {
  const ok = have + 0.05 >= need;
  const filledOk = filled !== undefined && filled + 0.05 >= need;
  return (
    <td className="px-3 py-3">
      <div className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-[15px] font-bold", ok ? "bg-positive-soft text-positive" : "bg-critical-soft text-critical")}>
        {ok ? <Check className="size-4" strokeWidth={3} /> : <X className="size-4" strokeWidth={3} />}
        {ok ? "Met" : `Short ${h(need - have)} h`}
      </div>
      <div className="tabular mt-1 text-[12px] text-muted">
        {h(have)} of {h(need)} h needed
      </div>
      {!ok && filled !== undefined && filled > have + 0.05 && <div className={cn("mt-0.5 text-[12px] font-semibold", filledOk ? "text-positive" : "text-critical")}>{filledOk ? "Met if open shifts get filled" : `Still short ${h(need - filled)} h if open shifts get filled`}</div>}
    </td>
  );
}

function QuarterSection({ r, label, day, fac }: { r: StateStaffingReport; label: string; day: string; fac: string[] }) {
  // Leave out leading days that no building has data for (before punches/census were first imported).
  const start = Math.max(0, r.dates.findIndex((_, i) => r.facilities.some((f) => f.days[i]?.status !== "nodata")));
  const status = (f: StateFacility) => {
    const s = f.summary;
    const cats: [string, CategorySummary][] = [
      ["All direct care", s.total],
      ["Nurses (RN + LPN)", s.licensed],
      ["RNs", s.rn],
    ];
    return { risk: cats.filter(([, c]) => c.fineRisk), shortCats: cats.filter(([, c]) => c.daysShort > 0) };
  };
  return (
    <section>
      <h2 className="text-[18px] font-extrabold tracking-tight text-ink">
        {label} so far{" "}
        <span className="text-[14px] font-medium text-muted">
          ({md(r.dates[start] ?? r.from)} – {md(r.to)})
        </span>
      </h2>
      <p className="mt-0.5 text-[13px] text-muted">
        The state judges the whole quarter: a building risks a fine when it&rsquo;s more than <b>10% short</b>, counting only the days it fell short. Each square is a day: <b className="text-positive">green</b> met, <b className="text-critical">red</b> short, grey no data. Tap a square to open that day.
      </p>
      <Card className="mt-3 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-[14px]">
            <thead>
              <tr className="border-b border-line text-[12px] font-semibold uppercase tracking-wide text-faint">
                <th className="px-5 py-3 text-left">Building</th>
                <th className="px-3 py-3 text-left">At risk of a fine?</th>
                <th className="px-3 py-3 text-left">Every day</th>
              </tr>
            </thead>
            <tbody>
              {r.facilities.map((f) => {
                const { risk, shortCats } = status(f);
                const s = f.summary;
                return (
                  <tr key={f.id} className="border-b border-line/70 align-top last:border-0">
                    <td className="px-5 py-3 font-semibold text-ink">{f.name}</td>
                    <td className="max-w-[360px] px-3 py-3">
                      {!s.days ? (
                        <span className="text-faint">No data</span>
                      ) : risk.length ? (
                        <>
                          <span className="rounded-full bg-critical px-2.5 py-1 text-[13px] font-bold text-white">Yes</span>
                          <ul className="mt-1.5 space-y-0.5 text-[13px] text-critical">
                            {risk.map(([n, c]) => (
                              <li key={n}>
                                <b>{n}</b>: {h(c.deviation ?? 0, 1)}% short
                              </li>
                            ))}
                          </ul>
                        </>
                      ) : shortCats.length ? (
                        <>
                          <span className="rounded-full bg-caution-soft px-2.5 py-1 text-[13px] font-bold text-caution">No, but watch</span>
                          <ul className="mt-1.5 space-y-0.5 text-[13px] text-ink-2">
                            {shortCats.map(([n, c]) => (
                              <li key={n}>
                                <b>{n}</b>: {h(c.deviation ?? 0, 1)}% short
                              </li>
                            ))}
                          </ul>
                        </>
                      ) : (
                        <span className="rounded-full bg-positive-soft px-2.5 py-1 text-[13px] font-bold text-positive">No, met every day</span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <div className="text-[13px] text-ink-2">{s.days ? `Short on ${s.daysShort} of ${s.days} days` : ""}</div>
                      <div className="mt-1.5 flex max-w-[600px] flex-wrap gap-[3px]">
                        {f.days.slice(start).map((d) => (
                          <a
                            key={d.date}
                            href={dayLink(d.date, fac)}
                            title={`${shortDay(d.date)}: ${d.status === "ok" ? "met" : d.status === "short" ? `short${d.short.total > 0 ? ` ${h(d.short.total)} h` : ""}${d.short.licensed > 0 ? ", nurses short" : ""}${d.short.rn > 0 ? ", RN short" : ""}` : (d.note ?? "no data")}`}
                            className={cn("block size-3.5 rounded-[3px]", d.status === "ok" ? "bg-positive/70" : d.status === "short" ? "bg-critical" : "bg-line", d.date === day && "ring-2 ring-midnight ring-offset-1")}
                          />
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </section>
  );
}

function Detail({ pick, future, onClose }: { pick: Pick | null; future: boolean; onClose: () => void }) {
  const d = pick?.d;
  const res = (req: number, act: number) => (act + 0.05 < req ? `Short ${h(req - act, 1)}` : "Met");
  const row = (label: string, req: number, act: number, filled?: number) => (
    <tr className="border-b border-line/70">
      <td className="py-2 pr-3 font-medium">{label}</td>
      <td className="tabular px-2 py-2 text-right">{h(req, 1)}</td>
      <td className="tabular px-2 py-2 text-right font-semibold">{h(act, 1)}</td>
      <td className={cn("tabular px-2 py-2 text-right font-bold", act + 0.05 < req ? "text-critical" : "text-positive")}>{res(req, act)}</td>
      {filled !== undefined && <td className={cn("tabular px-2 py-2 text-right", filled + 0.05 < req ? "text-critical" : "text-positive")}>{res(req, filled)}</td>}
    </tr>
  );
  const SOURCE: Record<string, string> = { "": "Clocked", scheduled: "On the schedule", agency: "Agency", open: "Open shift (nobody yet)", average: "Usual for this weekday", set: "Set hours (doesn't clock in)" };
  return (
    <Dialog.Root open={!!pick} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-3xl bg-surface p-6 shadow-pop sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[min(760px,94vw)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7">
          {pick && d && (
            <>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <Dialog.Title className="text-[22px] font-extrabold tracking-tight">{pick.f.name}</Dialog.Title>
                  <Dialog.Description className="mt-0.5 text-[14px] text-muted">
                    {longDay(d.date)}
                    {future ? " · forecast" : ""}
                  </Dialog.Description>
                </div>
                <Dialog.Close className="rounded-full p-1.5 text-muted hover:bg-fill" aria-label="Close">
                  <X className="size-5" />
                </Dialog.Close>
              </div>
              <div className="mt-4 rounded-2xl bg-fill px-4 py-3 text-[14px] text-ink-2">
                <b>{h(d.skilled, future ? 1 : 0)}</b> skilled residents × 3.8 h + <b>{h(d.intermediate, future ? 1 : 0)}</b> other residents × 2.5 h = <b>{h(d.required, 1)} hours needed</b>
                {future && <span> (recent average census)</span>}
                {d.assumedSkilled && <span className="text-caution"> (no Medicare count in the census: all counted as skilled)</span>}
              </div>
              <table className="mt-4 w-full border-collapse text-[14px]">
                <thead>
                  <tr className="border-b border-line-strong text-[12px] font-medium uppercase tracking-wide text-faint">
                    <th className="py-2 pr-3 text-left font-medium" />
                    <th className="px-2 py-2 text-right font-medium">Needed</th>
                    <th className="px-2 py-2 text-right font-medium">{future ? "Scheduled" : "Had"}</th>
                    <th className="px-2 py-2 text-right font-medium">Result</th>
                    {future && <th className="px-2 py-2 text-right font-medium">If open shifts filled</th>}
                  </tr>
                </thead>
                <tbody>
                  {row("All direct care", d.required, d.actual.total, d.ifFilled?.total)}
                  {row("Nurses (RN + LPN), 25%", d.licensedRequired, d.actual.licensed, d.ifFilled?.licensed)}
                  {row("RNs, 10%", d.rnRequired, d.actual.rn, d.ifFilled?.rn)}
                </tbody>
              </table>
              <h3 className="mt-6 text-[13px] font-bold uppercase tracking-wide text-accent">Where the hours come from</h3>
              <table className="mt-2 w-full border-collapse text-[14px]">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium uppercase tracking-wide text-faint">
                    <th className="py-2 pr-3 text-left font-medium">Job</th>
                    <th className="px-2 py-2 text-left font-medium">Counts as</th>
                    <th className="px-2 py-2 text-left font-medium">From</th>
                    <th className="px-2 py-2 text-right font-medium">Hours</th>
                    <th className="px-2 py-2 text-right font-medium">Counted</th>
                  </tr>
                </thead>
                <tbody>
                  {d.jobs.map((j) => (
                    <tr key={`${j.job}|${j.source ?? ""}`} className={cn("border-b border-line/60", j.counted === 0 && "text-faint", j.source === "open" && "italic text-muted")}>
                      <td className="py-1.5 pr-3">{j.job}</td>
                      <td className="px-2 py-1.5 text-[13px]">{STATE_CATEGORY_LABEL[j.category]}</td>
                      <td className="px-2 py-1.5 text-[13px]">{SOURCE[j.source ?? ""] ?? ""}</td>
                      <td className="tabular px-2 py-1.5 text-right">{h(j.hours, 1)}</td>
                      <td className="tabular px-2 py-1.5 text-right font-semibold">{h(j.counted, 1)}</td>
                    </tr>
                  ))}
                  {!d.jobs.length && (
                    <tr>
                      <td colSpan={5} className="py-3 text-muted">
                        No hours.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
