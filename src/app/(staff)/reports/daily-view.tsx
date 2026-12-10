"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Download, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, PageHeader, Select } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import type { AuditCell, AuditPerson, AuditSection, DailyLaborReport } from "@/server/report-daily";

const SH = ["AM", "PM", "6–10", "NOC"];
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
const sign = (v: number, d = 1) => {
  const x = Math.round(v * 10 ** d) / 10 ** d;
  return x === 0 ? "0" : `${x > 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}`;
};
const hrs = (v: number) => Math.round(v).toLocaleString("en-US");
/** Colour by shift-equivalents (about a quarter shift either way), as in the owner's Daily Labor Audit. */
const tone = (c: AuditCell) => (Math.round(c.shiftEq * 10) / 10 >= 0.3 ? "over" : Math.round(c.shiftEq * 10) / 10 <= -0.3 ? "under" : "ok");
const CELL = { over: "bg-critical-soft text-critical", under: "bg-accent-soft text-accent", ok: "text-ink-2" } as const;
const TEXT = { over: "text-critical", under: "text-accent", ok: "text-ink-2" } as const;

type Pick = { section: AuditSection; facility: string | null; bucket: number | null };

export function DailyView({ r, exportHref, tabs, buildings, schedule }: { r: DailyLaborReport; orgName?: string; exportHref: string | null; tabs: React.ReactNode; buildings?: React.ReactNode; schedule?: React.ReactNode }) {
  const router = useRouter();
  const [focus, setFocus] = useState<"shift" | "hour">("shift");
  const [pick, setPick] = useState<Pick | null>(null);
  const week = `${longDay(r.weekFrom).replace(/, \d{4}$/, "")} – ${longDay(r.date)}`;

  const Val = ({ c }: { c: AuditCell }) => (
    <div className="leading-tight">
      <div className="tabular text-[15px] font-bold">{focus === "shift" ? sign(c.shiftEq) : sign(c.variance, 0)}</div>
      <div className="tabular mt-0.5 text-[11px] font-medium text-muted">
        {hrs(c.actual)} / {hrs(c.budget)} h
      </div>
    </div>
  );
  const Cell = ({ c, onClick, className }: { c: AuditCell; onClick?: () => void; className?: string }) =>
    c.notRun && !c.actual ? (
      <td className={cn("bg-midnight", className)} aria-label="Shift not run" />
    ) : (
      <td className={cn("h-14 px-2 text-center align-middle transition-shadow", CELL[tone(c)], onClick && "cursor-pointer hover:shadow-[inset_0_0_0_2px_var(--color-accent)]", className)} onClick={onClick}>
        <Val c={c} />
      </td>
    );

  return (
    <div>
      {buildings && <div className="mb-4">{buildings}</div>}
      <PageHeader
        eyebrow={`Daily labor audit · ${weekday(r.date)}`}
        title="Staffing vs budget"
        subtitle="Clocked hours against the shift budget, by building and shift."
        action={
          <>
            <Select aria-label="Report date" className="h-11 w-auto min-w-[200px] font-semibold" value={r.date} onChange={(e) => { const q = new URLSearchParams(window.location.search); q.set("view", "daily"); q.set("day", e.target.value); router.push(`/reports?${q}`); }}>
              {!r.dates.includes(r.date) && <option value={r.date}>{longDay(r.date)}</option>}
              {r.dates.map((d) => (
                <option key={d} value={d}>
                  {longDay(d)}
                </option>
              ))}
            </Select>
            {schedule}
            {exportHref && (
              <Button asChild>
                <a href={exportHref}>
                  <Download /> Export to Excel
                </a>
              </Button>
            )}
          </>
        }
      />
      {tabs}

      <div className="mt-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <p className="max-w-3xl text-[14px] leading-relaxed text-muted">
          Each cell&rsquo;s big number is <b className="text-ink">over or under budget</b>, in shifts (one shift = one person) or hours; actual / budgeted hours are beneath. <b className="text-critical">Red</b> is over, <b className="text-accent">blue</b> is under. Tap any cell to see who worked it.
        </p>
        <div className="inline-flex shrink-0 self-start rounded-full bg-fill p-1 text-[13px]" role="radiogroup" aria-label="Show">
          {(["shift", "hour"] as const).map((f) => (
            <button key={f} role="radio" aria-checked={focus === f} onClick={() => setFocus(f)} className={cn("rounded-full px-4 py-1.5", focus === f ? "bg-surface font-semibold text-accent shadow-card" : "text-ink-2")}>
              {f === "shift" ? "Shifts" : "Hours"}
            </button>
          ))}
        </div>
      </div>

      {!r.sections.length && <Card className="mt-6 p-6 text-[14px] text-muted">There&rsquo;s no staffing budget for these buildings yet, so there&rsquo;s nothing to compare. Import the staffing numbers (Facilities → Import staffing) first.</Card>}
      {r.sections.length > 0 && !r.timekeepingAvailable && <div className="mt-6 rounded-2xl bg-caution-soft px-4 py-3 text-[13px] text-caution">No clock-ins have arrived for {longDay(r.date)} yet. Attendance on Demand punches come in every few hours; try the day before.</div>}

      <div className="mt-6 space-y-6">
        {r.sections.map((s) => {
          const d = s.total.day;
          const dollars = s.rate ? Math.abs(d.variance) * s.rate : null;
          const t = tone(d);
          return (
            <Card key={s.jobId} className="overflow-hidden">
              <div className="flex flex-col gap-1 px-6 pb-4 pt-5 sm:flex-row sm:items-baseline sm:justify-between">
                <h2 className="text-[20px] font-extrabold tracking-tight">{s.title}</h2>
                <div className="text-[14px]">
                  <span className={cn("font-bold", TEXT[t])}>
                    {sign(d.shiftEq)} shifts {d.shiftEq >= 0 ? "over" : "under"} budget
                  </span>
                  <span className="text-muted">
                    {" "}
                    · {sign(d.variance, 0)} h{dollars !== null ? ` · $${Math.round(dollars).toLocaleString("en-US")} at $${s.rate}/h` : ""} · {hrs(d.actual)} / {hrs(d.budget)} h
                  </span>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] border-collapse text-[14px]">
                  <thead>
                    <tr className="border-y border-line text-[12px] font-medium uppercase tracking-wide text-faint">
                      <th className="px-6 py-2.5 text-left font-medium">Building</th>
                      {SH.map((h) => (
                        <th key={h} className="w-[12%] py-2.5 font-medium">
                          {h}
                        </th>
                      ))}
                      <th className="w-[12%] border-l border-line py-2.5 font-medium">Day</th>
                      <th className="w-[12%] border-l-2 border-line-strong py-2.5 font-medium">7-day</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map((row) => (
                      <tr key={row.facilityId} className="border-b border-line/70">
                        <td className="px-6 py-2 font-semibold text-ink">{row.name}</td>
                        {row.cells.map((c, i) => (
                          <Cell key={i} c={c} onClick={() => setPick({ section: s, facility: row.facilityId, bucket: i })} />
                        ))}
                        <Cell c={row.day} className="border-l border-line" onClick={() => setPick({ section: s, facility: row.facilityId, bucket: null })} />
                        <Cell c={row.week} className="border-l-2 border-line-strong" />
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line-strong font-semibold">
                      <td className="px-6 py-2 font-bold">All buildings</td>
                      {s.total.cells.map((c, i) => (
                        <Cell key={i} c={c} onClick={() => setPick({ section: s, facility: null, bucket: i })} />
                      ))}
                      <Cell c={s.total.day} className="border-l border-line" onClick={() => setPick({ section: s, facility: null, bucket: null })} />
                      <Cell c={s.total.week} className="border-l-2 border-line-strong" />
                    </tr>
                  </tfoot>
                </table>
              </div>
              {s.note && <p className="px-6 pt-3 text-[12px] text-faint">{s.note}</p>}
              <p className="px-6 pb-5 pt-2 text-[12px] text-faint">7-day = net over (+) / under (−) for {week}.</p>
            </Card>
          );
        })}
      </div>

      {r.sections.length > 0 && (
        <div className="mt-5 flex flex-wrap gap-5 text-[13px] text-ink-2">
          <span className="inline-flex items-center gap-2">
            <i className="inline-block h-3.5 w-6 rounded bg-critical-soft ring-1 ring-critical/20" /> Over budget
          </span>
          <span className="inline-flex items-center gap-2">
            <i className="inline-block h-3.5 w-6 rounded bg-accent-soft ring-1 ring-accent/20" /> Under budget
          </span>
          <span className="inline-flex items-center gap-2">
            <i className="inline-block h-3.5 w-6 rounded bg-midnight" /> Shift not run
          </span>
        </div>
      )}
      <p className="mt-6 text-[12px] leading-relaxed text-faint">
        How it&rsquo;s measured: Nurse = direct-care RN + LPN (desk nursing excluded). Clock-ins bucket by start time (AM 5–11:59a, PM 12–4:59p, 6–10 evening, NOC overnight); hours in a shift a building doesn&rsquo;t run fold into its nearest real shift. A shift-equivalent = over/under hours ÷ the building&rsquo;s shift length; long 12–15 h shifts book into their starting shift, so read the Day column per building. Actual hours are clock-ins from Attendance on Demand; anyone still clocked in counts once they clock out. Agency staff aren&rsquo;t included yet.
      </p>

      <Detail pick={pick} date={r.date} onClose={() => setPick(null)} />
    </div>
  );
}

function Detail({ pick, date, onClose }: { pick: Pick | null; date: string; onClose: () => void }) {
  return (
    <Dialog.Root open={!!pick} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-3xl bg-surface p-6 shadow-pop sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7">{pick && <DetailBody pick={pick} date={date} />}</Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DetailBody({ pick, date }: { pick: Pick; date: string }) {
  const { section: s, facility, bucket } = pick;
  const rows = s.rows.filter((r) => !facility || r.facilityId === facility);
  const people: (AuditPerson & { b: string })[] = rows.flatMap((r) => r.people.filter((p) => bucket === null || p.bucket === bucket).map((p) => ({ ...p, b: r.name })));
  people.sort((x, y) => x.bucket - y.bucket || (facility ? 0 : x.b.localeCompare(y.b)));
  const budget = rows.reduce((a, r) => a + (bucket === null ? r.day.budget : r.cells[bucket].budget), 0);
  const total = people.reduce((a, p) => a + p.hours, 0);
  const grouped = bucket === null || !facility;
  const groups: { key: string; people: typeof people }[] = [];
  for (const p of people) {
    const key = `${facility ? "" : `${p.b} · `}${SH[p.bucket]}`;
    const g = groups[groups.length - 1];
    if (g && g.key === key) g.people.push(p);
    else groups.push({ key, people: [p] });
  }
  const v = total - budget;
  const title = `${facility ? rows[0]?.name : "All buildings"} · ${s.title.split(" ")[0]} · ${bucket === null ? "Whole day" : SH[bucket]}`;
  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <Dialog.Title className="text-[20px] font-semibold tracking-tight">{title}</Dialog.Title>
          <Dialog.Description className="mt-0.5 text-[14px] text-muted">{longDay(date)}</Dialog.Description>
        </div>
        <Dialog.Close className="rounded-full p-1.5 text-muted hover:bg-fill" aria-label="Close">
          <X className="size-5" />
        </Dialog.Close>
      </div>
      <table className="mt-4 w-full text-[14px]">
        <thead>
          <tr className="border-b border-line text-left text-[12px] font-medium uppercase tracking-wide text-faint">
            <th className="py-2 font-medium">Name</th>
            <th className="py-2 font-medium">Role</th>
            <th className="py-2 font-medium">In</th>
            <th className="py-2 font-medium">Out</th>
            <th className="py-2 text-right font-medium">Hours</th>
          </tr>
        </thead>
        <tbody>
          {!people.length && (
            <tr>
              <td colSpan={5} className="py-4 text-muted">
                No one clocked in for this shift.
              </td>
            </tr>
          )}
          {groups.map((g) => (
            <Group key={g.key} label={grouped ? g.key : null} people={g.people} />
          ))}
        </tbody>
        <tfoot className="text-[14px]">
          <tr className="border-t-2 border-line-strong font-semibold">
            <td colSpan={4} className="pt-3">
              {people.length} {people.length === 1 ? "person" : "people"} clocked in
            </td>
            <td className="tabular pt-3 text-right">{total.toFixed(1)}</td>
          </tr>
          <tr className="text-muted">
            <td colSpan={4} className="py-1">
              Budget
            </td>
            <td className="tabular py-1 text-right">{budget.toFixed(0)}</td>
          </tr>
          <tr className="font-semibold">
            <td colSpan={4}>{v >= 0 ? "Over budget" : "Under budget"}</td>
            <td className={cn("tabular text-right", v > 0.25 ? "text-critical" : v < -0.25 ? "text-accent" : "")}>
              {v >= 0 ? "+" : "−"}
              {Math.abs(v).toFixed(1)}
            </td>
          </tr>
        </tfoot>
      </table>
    </>
  );
}

function Group({ label, people }: { label: string | null; people: (AuditPerson & { b: string })[] }) {
  const sub = people.reduce((a, p) => a + p.hours, 0);
  return (
    <>
      {label && (
        <tr>
          <td colSpan={5} className="pb-1 pt-4 text-[12px] font-bold uppercase tracking-wide text-accent">
            {label}
          </td>
        </tr>
      )}
      {people.map((p, i) => (
        <tr key={i} className="border-b border-line/70">
          <td className="py-2 font-medium">{p.name}</td>
          <td className="py-2 text-ink-2">
            {p.role}
            {p.agency && <span className="ml-1.5 rounded bg-caution-soft px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-caution">AGENCY</span>}
          </td>
          <td className="tabular py-2 text-ink-2">{p.in}</td>
          <td className="tabular py-2 text-ink-2">{p.out}</td>
          <td className="tabular py-2 text-right">{p.hours.toFixed(2)}</td>
        </tr>
      ))}
      {label && (
        <tr>
          <td colSpan={4} className="py-1.5 text-[13px] text-muted">
            Subtotal
          </td>
          <td className="tabular py-1.5 text-right text-[13px] text-muted">{sub.toFixed(1)}</td>
        </tr>
      )}
    </>
  );
}
