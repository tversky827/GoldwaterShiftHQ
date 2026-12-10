"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Briefcase, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { Pick } from "./filters";
import type {
  DayCell,
  PositionDaysReport,
} from "@/server/report-position-days";

const h = (v: number) =>
  v ? v.toLocaleString("en-US", { maximumFractionDigits: 1 }) : "—";
const dow = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    timeZone: "UTC",
  });
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const longDay = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

/** The coral "Positions" chooser (same look as the Building card). Pick one or more; each gets its own table. */
export function PositionPicker({
  value,
  jobs,
}: {
  value: string[];
  jobs: { id: string; code: string; name: string; fills: string[] }[];
}) {
  const router = useRouter();
  return (
    <Pick
      prominent
      label="Positions"
      countWord="positions"
      allLabel="Choose positions"
      clearLabel="Clear"
      icon={<Briefcase className="size-5" />}
      iconClassName="bg-coral"
      selected={value}
      options={jobs.map((j) => ({
        value: j.id,
        label: j.name && j.name !== j.code ? `${j.code} · ${j.name}` : j.code,
        hint: j.fills.length ? `incl. ${j.fills.join(", ")}` : undefined,
      }))}
      onApply={(ids) => {
        const q = new URLSearchParams(window.location.search);
        q.set("view", "daybyday");
        q.delete("job");
        for (const id of ids) q.append("job", id);
        router.push(`/reports?${q}`);
      }}
    />
  );
}

type Picked = { title: string; day: string; cell: DayCell; timeZone: string };

export function PositionDaysView({
  reports,
}: {
  reports: PositionDaysReport[];
}) {
  const [pick, setPick] = useState<Picked | null>(null);
  const shown = reports.filter((r) => r.job);
  if (!shown.length)
    return (
      <Card className="p-8 text-center text-[15px] text-muted">
        Choose one or more positions above to see their hours for every day,
        building by building. Each position gets its own table.
      </Card>
    );
  return (
    <div className="space-y-10">
      {shown.map((r) => (
        <PositionSection
          key={r.job!.id}
          r={r}
          onPick={setPick}
          single={shown.length === 1}
        />
      ))}
      <p className="text-[12px] leading-relaxed text-faint">
        Clocked hours from Attendance on Demand for each position&rsquo;s
        punches, by the day the shift started. Positions are never added
        together. <b className="text-critical">OT</b> = hours past{" "}
        {shown[0].threshold ?? 40} in the workweek, counting each person&rsquo;s
        hours at every building and in every position, in time order; it&rsquo;s
        shown on the day it happened. An estimate: payroll is the official
        record. Tap a day to see who worked.
      </p>
      <WhoWorked pick={pick} onClose={() => setPick(null)} />
    </div>
  );
}

function PositionSection({
  r,
  onPick,
  single,
}: {
  r: PositionDaysReport;
  onPick: (p: Picked) => void;
  single: boolean;
}) {
  const t = r.totals.total;
  const setPick = onPick;
  const Cell = ({
    c,
    onClick,
    strong,
    total,
  }: {
    c: { hours: number; overtime: number };
    onClick?: () => void;
    strong?: boolean;
    total?: boolean;
  }) => (
    <td
      onClick={c.hours ? onClick : undefined}
      className={cn(
        "tabular h-14 min-w-[64px] px-2 text-center align-middle",
        total ? "border-l-2 border-line-strong" : "border-l border-line/60",
        c.hours &&
          onClick &&
          "cursor-pointer hover:shadow-[inset_0_0_0_2px_var(--color-accent)]",
        c.overtime > 0 && "bg-critical-soft",
      )}
    >
      <div
        className={cn(
          "text-[15px] leading-tight",
          strong ? "font-extrabold" : "font-bold",
          c.hours ? "text-ink" : "text-faint",
        )}
      >
        {h(c.hours)}
      </div>
      {c.overtime > 0 && (
        <div className="mt-0.5 text-[11px] font-bold text-critical">
          {h(c.overtime)} OT
        </div>
      )}
    </td>
  );
  return (
    <section className="space-y-4">
      {!single && (
        <h2 className="flex items-center gap-2.5 text-[22px] font-extrabold tracking-tight text-ink">
          <span className="flex size-8 items-center justify-center rounded-lg bg-coral text-white">
            <Briefcase className="size-4" />
          </span>
          {r.job!.name && r.job!.name !== r.job!.code
            ? `${r.job!.code} · ${r.job!.name}`
            : r.job!.code}
        </h2>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[
          {
            l: `${r.job!.code} hours`,
            v: h(t.hours),
            s: `${r.days.length} ${r.days.length === 1 ? "day" : "days"} · ${r.rows.length} ${r.rows.length === 1 ? "building" : "buildings"}`,
          },
          {
            l: "Overtime hours",
            v: h(t.overtime),
            s: t.hours
              ? `${t.overtime && t.overtime / t.hours < 0.001 ? "Under 0.1" : Math.round((t.overtime / t.hours) * 1000) / 10}% of ${r.job!.code} hours`
              : "",
            red: t.overtime > 0,
          },
          {
            l: "Average per day",
            v: h(Math.round((t.hours / Math.max(r.days.length, 1)) * 10) / 10),
            s: "All selected buildings",
          },
        ].map((x) => (
          <Card key={x.l} className="px-5 py-4">
            <div className="text-[12px] font-semibold uppercase tracking-wide text-faint">
              {x.l}
            </div>
            <div
              className={cn(
                "tabular mt-1 text-[30px] font-extrabold leading-tight",
                x.red ? "text-critical" : "text-ink",
              )}
            >
              {x.v}
            </div>
            {x.s && <div className="mt-0.5 text-[13px] text-muted">{x.s}</div>}
          </Card>
        ))}
      </div>
      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[14px]">
            <thead>
              <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wide text-faint">
                <th className="sticky left-0 z-10 min-w-[190px] bg-surface px-5 py-2.5 text-left font-medium">
                  Building
                </th>
                {r.days.map((d) => (
                  <th
                    key={d}
                    className="border-l border-line/60 px-2 py-2 text-center font-medium"
                  >
                    <div>{dow(d)}</div>
                    <div className="text-[13px] font-semibold normal-case tracking-normal text-ink-2">
                      {md(d)}
                    </div>
                  </th>
                ))}
                <th className="border-l-2 border-line-strong px-3 py-2 text-center font-medium">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {r.rows.map((row) => (
                <tr key={row.facilityId} className="border-b border-line/70">
                  <td className="sticky left-0 z-10 bg-surface px-5 py-2 font-semibold text-ink">
                    {row.name}
                  </td>
                  {row.cells.map((c, i) => (
                    <Cell
                      key={i}
                      c={c}
                      onClick={() =>
                        setPick({
                          title: `${row.name} · ${r.job!.code}`,
                          day: r.days[i],
                          cell: c,
                          timeZone: r.timeZone,
                        })
                      }
                    />
                  ))}
                  <Cell c={row.total} strong total />
                </tr>
              ))}
            </tbody>
            {r.rows.length > 1 && (
              <tfoot>
                <tr className="border-t-2 border-line-strong">
                  <td className="sticky left-0 z-10 bg-surface px-5 py-2 font-bold">
                    All buildings
                  </td>
                  {r.totals.cells.map((c, i) => (
                    <Cell key={i} c={c} strong />
                  ))}
                  <Cell c={t} strong total />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </Card>
    </section>
  );
}

function WhoWorked({
  pick,
  onClose,
}: {
  pick: Picked | null;
  onClose: () => void;
}) {
  return (
    <Dialog.Root open={!!pick} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-3xl bg-surface p-6 shadow-pop sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-2xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7">
          {pick && (
            <>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <Dialog.Title className="text-[20px] font-extrabold tracking-tight">
                    {pick.title}
                  </Dialog.Title>
                  <Dialog.Description className="mt-0.5 text-[14px] text-muted">
                    {longDay(pick.day)} · {h(pick.cell.hours)} h
                    {pick.cell.overtime ? ` · ${h(pick.cell.overtime)} OT` : ""}
                  </Dialog.Description>
                </div>
                <Dialog.Close
                  className="rounded-full p-1.5 text-muted hover:bg-fill"
                  aria-label="Close"
                >
                  <X className="size-5" />
                </Dialog.Close>
              </div>
              <table className="mt-4 w-full text-[14px]">
                <thead>
                  <tr className="border-b border-line text-left text-[12px] uppercase tracking-wide text-faint">
                    <th className="py-2 font-medium">Name</th>
                    <th className="py-2 font-medium">Position</th>
                    <th className="py-2 font-medium">In</th>
                    <th className="py-2 font-medium">Out</th>
                    <th className="py-2 text-right font-medium">Hours</th>
                    <th className="py-2 text-right font-medium">OT</th>
                  </tr>
                </thead>
                <tbody>
                  {pick.cell.people.map((p, i) => (
                    <tr key={i} className="border-b border-line/60">
                      <td className="py-2 font-semibold">{p.name}</td>
                      <td className="py-2 text-ink-2">{p.job}</td>
                      <td className="tabular py-2 text-ink-2">
                        {p.punchIn
                          ? new Date(p.punchIn).toLocaleTimeString("en-US", {
                              hour: "numeric",
                              minute: "2-digit",
                              timeZone: pick.timeZone,
                            })
                          : "—"}
                      </td>
                      <td className="tabular py-2 text-ink-2">
                        {p.punchOut
                          ? new Date(p.punchOut).toLocaleTimeString("en-US", {
                              hour: "numeric",
                              minute: "2-digit",
                              timeZone: pick.timeZone,
                            })
                          : "—"}
                      </td>
                      <td className="tabular py-2 text-right font-semibold">
                        {h(p.hours)}
                      </td>
                      <td
                        className={cn(
                          "tabular py-2 text-right font-semibold",
                          p.overtime ? "text-critical" : "text-faint",
                        )}
                      >
                        {p.overtime ? h(p.overtime) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

