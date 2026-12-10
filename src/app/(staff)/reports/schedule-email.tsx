"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Mail, X } from "lucide-react";
import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { scheduleReportAction } from "./actions";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const HOURS = Array.from({ length: 24 }, (_, h) => ({ h, l: `${h % 12 || 12}:00 ${h < 12 ? "a.m." : "p.m."}` }));
const ordinal = (d: number) => `${d}${d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th"}`;
const RANGES: [string, string][] = [
  ["yesterday", "Yesterday"],
  ["last_7_days", "The last 7 days"],
  ["last_week", "Last week (Sunday to Saturday)"],
  ["last_2_weeks", "The last 2 full weeks"],
  ["last_4_weeks", "The last 4 full weeks"],
  ["month_to_date", "This month so far"],
  ["last_month", "Last month"],
  ["last_3_months", "The last 3 full months"],
  ["last_n_days", "The last … days (choose)"],
];
const DEFAULT_RANGE: Record<string, string> = { daily: "yesterday", weekly: "last_week", monthly: "last_month" };

export interface ScheduleValues {
  id?: string;
  report: string;
  reportName: string;
  params: Record<string, unknown>;
  /** What the report is narrowed to, for the summary (e.g. "Buildings: All buildings"). */
  summary: [string, string][];
  frequency?: string;
  weekday?: number | null;
  dayOfMonth?: number | null;
  hour?: number;
  range?: string;
  rangeDays?: number | null;
  recipients: string[];
}

/** The "Schedule email" dialog for any report tab; also used to edit a schedule (values.id). */
export function ScheduleEmailButton({ values, emailReady, anyAddress, showsPay, label = "Schedule email", variant = "outline" }: { values: ScheduleValues; emailReady: boolean; anyAddress: boolean; showsPay?: boolean; label?: string; variant?: ButtonProps["variant"] }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [frequency, setFrequency] = useState(values.frequency ?? "weekly");
  const isDaily = values.report === "daily";
  const [range, setRange] = useState(isDaily ? "yesterday" : (values.range ?? DEFAULT_RANGE[values.frequency ?? "weekly"]));
  const [rangeTouched, setRangeTouched] = useState(!!values.id);
  const ranges = values.report === "position_days" ? RANGES.filter(([k]) => k !== "last_3_months") : RANGES;
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setDone(null);
      }}
    >
      <Dialog.Trigger asChild>
        <Button variant={variant} size={values.id ? "sm" : undefined}>
          {!values.id && <Mail />} {label}
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-3xl bg-surface p-6 shadow-pop focus:outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-7">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-[20px] font-extrabold tracking-tight">{values.id ? "Change this scheduled email" : `Email the ${values.reportName} report on a schedule`}</Dialog.Title>
              <Dialog.Description className="mt-1 text-[14px] text-muted">Shift HQ sends it automatically, with the Excel file attached.</Dialog.Description>
            </div>
            <Dialog.Close className="rounded-full p-1.5 text-muted hover:bg-fill" aria-label="Close">
              <X className="size-5" />
            </Dialog.Close>
          </div>
          {done ? (
            <div className="space-y-5">
              <p className="rounded-2xl bg-positive-soft px-4 py-3 text-[15px] text-ink">{done}</p>
              <div className="flex justify-end">
                <Dialog.Close asChild>
                  <Button>Done</Button>
                </Dialog.Close>
              </div>
            </div>
          ) : !emailReady ? (
            <p className="rounded-2xl bg-fill px-4 py-3 text-[15px] text-ink-2">Email isn&rsquo;t set up in Shift HQ yet, so reports can&rsquo;t be emailed. An administrator can set it up under Settings → Integrations.</p>
          ) : (
            <ActionForm action={scheduleReportAction} submitLabel={values.id ? "Save changes" : "Schedule it"} pendingLabel="Saving…" onSuccess={(s) => s?.ok && setDone(s.message ?? "Saved.")}>
              {values.id && <input type="hidden" name="id" value={values.id} />}
              <input type="hidden" name="report" value={values.report} />
              <input type="hidden" name="params" value={JSON.stringify(values.params)} />
              <dl className="space-y-1.5 rounded-2xl bg-fill px-4 py-3 text-[14px]">
                <div className="flex gap-2">
                  <dt className="w-24 shrink-0 text-muted">Report</dt>
                  <dd className="font-semibold text-ink">{values.reportName}</dd>
                </div>
                {values.summary.map(([k, v]) => (
                  <div key={k} className="flex gap-2">
                    <dt className="w-24 shrink-0 text-muted">{k}</dt>
                    <dd className="font-semibold text-ink">{v}</dd>
                  </div>
                ))}
              </dl>

              <Field label="How often">
                <div className="inline-flex rounded-full border border-line bg-fill p-1" role="radiogroup" aria-label="How often">
                  {(["daily", "weekly", "monthly"] as const).map((f) => (
                    <label key={f} className={cn("cursor-pointer rounded-full px-4 py-1.5 text-[14px] font-semibold capitalize transition-colors", frequency === f ? "bg-surface text-ink shadow-card" : "text-muted hover:text-ink")}>
                      <input
                        type="radio"
                        name="frequency"
                        value={f}
                        checked={frequency === f}
                        onChange={() => {
                          setFrequency(f);
                          if (!isDaily && !rangeTouched) setRange(DEFAULT_RANGE[f]);
                        }}
                        className="sr-only"
                      />
                      {f}
                    </label>
                  ))}
                </div>
              </Field>

              <div className="grid grid-cols-2 gap-3">
                {frequency === "weekly" && (
                  <Field label="On" htmlFor="sch-weekday">
                    <Select id="sch-weekday" name="weekday" defaultValue={String(values.weekday ?? 0)}>
                      {DAYS.map((d, i) => (
                        <option key={d} value={i}>
                          {d}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                {frequency === "monthly" && (
                  <Field label="On the" htmlFor="sch-dom">
                    <Select id="sch-dom" name="dayOfMonth" defaultValue={String(values.dayOfMonth ?? 1)}>
                      {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                        <option key={d} value={d}>
                          {ordinal(d)} of the month
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                <Field label="At" htmlFor="sch-hour" className={frequency === "daily" ? "col-span-2 sm:col-span-1" : undefined}>
                  <Select id="sch-hour" name="hour" defaultValue={String(values.hour ?? 7)}>
                    {HOURS.map((x) => (
                      <option key={x.h} value={x.h}>
                        {x.l}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>

              {isDaily ? (
                <>
                  <input type="hidden" name="range" value="yesterday" />
                  <p className="text-[14px] text-muted">Each email covers the day before it&rsquo;s sent, like the Daily labor page.</p>
                </>
              ) : (
                <div className="grid grid-cols-[1fr_auto] items-end gap-3">
                  <Field label="Each email covers" htmlFor="sch-range">
                    <Select
                      id="sch-range"
                      name="range"
                      value={range}
                      onChange={(e) => {
                        setRange(e.target.value);
                        setRangeTouched(true);
                      }}
                    >
                      {ranges.map(([k, l]) => (
                        <option key={k} value={k}>
                          {l}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {range === "last_n_days" && (
                    <Field label="Days" htmlFor="sch-days">
                      <Input id="sch-days" name="rangeDays" type="number" min={1} max={62} defaultValue={values.rangeDays ?? 14} className="w-24" />
                    </Field>
                  )}
                </div>
              )}

              <Field label="Send to" htmlFor="sch-to" hint={anyAddress ? "One email address per line. Each person gets their own copy and can stop it with one click." : "One email address per line: people who sign in to Shift HQ. Each person gets their own copy."}>
                <Textarea id="sch-to" name="recipients" rows={3} defaultValue={values.recipients.join("\n")} placeholder="name@goldwatercare.com" />
              </Field>
              <p className="text-[13px] leading-relaxed text-muted">
                Everyone on the list sees what you can see in this report{showsPay ? <>, <b className="text-critical">including pay estimates</b></> : null}: names, hours and punches. Only send it to people who should have it.
              </p>
            </ActionForm>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
