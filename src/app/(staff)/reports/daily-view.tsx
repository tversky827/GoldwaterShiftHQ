"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { AuditCell, AuditPerson, AuditSection, DailyLaborReport } from "@/server/report-daily";

const SH = ["AM", "PM", "6–10", "NOC"];
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const sign = (v: number, d = 1) => {
  const x = Math.round(v * 10 ** d) / 10 ** d;
  return x === 0 ? "0" : `${x > 0 ? "+" : ""}${x.toFixed(d)}`;
};
const hrs = (v: number) => Math.round(v).toLocaleString("en-US");
/** Colour by shift-equivalents, as in the owner's file: about a quarter shift either way. */
const tone = (c: AuditCell) => (Math.round(c.shiftEq * 10) / 10 >= 0.3 ? "over" : Math.round(c.shiftEq * 10) / 10 <= -0.3 ? "under" : "ok");

type Pick = { section: AuditSection; facility: string | null; bucket: number | null };

export function DailyView({ r, orgName, exportHref }: { r: DailyLaborReport; orgName: string; exportHref: string | null }) {
  const router = useRouter();
  const [focus, setFocus] = useState<"shift" | "hour">("shift");
  const [pick, setPick] = useState<Pick | null>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && setPick(null);
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, []);
  const week = `${longDay(r.weekFrom).replace(/, \d{4}$/, "")} – ${longDay(r.date)}`;

  const Val = ({ c, bold }: { c: AuditCell; bold?: boolean }) => (
    <>
      <span className="var">{focus === "shift" ? sign(c.shiftEq) : sign(c.variance, 0)}</span>
      <span className="ab" style={bold ? { fontWeight: 700 } : undefined}>
        {hrs(c.actual)}
        <i>/</i>
        {hrs(c.budget)}
        <em>h</em>
      </span>
    </>
  );

  return (
    <div className="dla">
      <style>{CSS}</style>
      <div className="sheet">
        <div className="mast">
          <div>
            <div className="org">{orgName} · Daily Labor Audit</div>
            <h1>Staffing vs Budget — Variance Report</h1>
            <div className="sub">Actual labor vs the shift budget, by building and shift</div>
          </div>
          <div className="picker">
            <label htmlFor="daypick">Report date</label>
            <select id="daypick" value={r.date} onChange={(e) => router.push(`/reports?view=daily&day=${e.target.value}`)}>
              {!r.dates.includes(r.date) && <option value={r.date}>{longDay(r.date)}</option>}
              {r.dates.map((d) => (
                <option key={d} value={d}>
                  {longDay(d)}
                </option>
              ))}
            </select>
            {exportHref && (
              <a className="xl" href={exportHref}>
                Export to Excel
              </a>
            )}
          </div>
        </div>

        <p className="lede">
          {r.sections.length > 1 ? (
            <>
              {r.sections.map((s) => s.title.split(" ")[0]).join(" and ")} are reported <b>separately</b>.{" "}
            </>
          ) : null}
          Each cell&rsquo;s big number is <b>over or under budget</b> — pick <b>Shifts</b> (one shift = one person) or <b>Hours</b> below. Actual / budgeted hours are beneath. <b style={{ color: "var(--over)" }}>Red</b> over, <b style={{ color: "var(--under)" }}>blue</b> under. Use the <b>Report date</b> dropdown to switch days. <b>Click any cell</b> to see who worked it.
        </p>
        <div className="focusbar">
          <span className="focuslbl">Focus</span>
          <div className="seg">
            <button className={`focusbtn ${focus === "shift" ? "on" : ""}`} onClick={() => setFocus("shift")}>
              Shifts
            </button>
            <button className={`focusbtn ${focus === "hour" ? "on" : ""}`} onClick={() => setFocus("hour")}>
              Hours
            </button>
          </div>
        </div>

        {!r.sections.length && <p className="lede">There&rsquo;s no staffing budget for these buildings yet, so there&rsquo;s nothing to compare. Import the staffing numbers (Facilities → Import staffing) first.</p>}
        {r.sections.length > 0 && !r.timekeepingAvailable && <div className="warn">No clock-ins have arrived for {longDay(r.date)} yet. Attendance on Demand punches come in every few hours; try the day before.</div>}

        {r.sections.map((s, si) => {
          const d = s.total.day;
          const dollars = s.rate ? Math.abs(d.variance) * s.rate : null;
          return (
            <section className="sec" key={s.jobId}>
              <div className="secbar">
                <h2>{s.title}</h2>
                <div className={`secsum ${tone(d)}`}>
                  {sign(d.shiftEq)} shift-equivalents {d.shiftEq >= 0 ? "over" : "under"} budget{" "}
                  <span>
                    · {sign(d.variance, 0)} hrs {d.variance >= 0 ? "over" : "under"}
                    {dollars !== null ? ` · $${Math.round(dollars).toLocaleString("en-US")} @ $${s.rate}/hr` : ""} · {hrs(d.actual)} / {hrs(d.budget)} hrs
                  </span>
                </div>
              </div>
              <p className="note">
                {s.note ? `${s.note} ` : si === 0 ? (
                  <>
                    Big number = over / under budget — toggle <b>Shifts</b> (people, ÷ shift length) or <b>Hours</b> above. Actual / budgeted hours beneath.{" "}
                  </>
                ) : null}
                The <b>7-Day</b> column is the running net hours over (+) / under (−) budget across the 7 days ending on the report date ({week}).
              </p>
              <table>
                <thead>
                  <tr>
                    <th className="fac">Building</th>
                    {SH.map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                    <th className="day">Day</th>
                    <th className="day t7">7-Day</th>
                  </tr>
                </thead>
                <tbody>
                  {s.rows.map((row) => (
                    <tr key={row.facilityId}>
                      <td className="fac">{row.name}</td>
                      {row.cells.map((c, i) =>
                        c.notRun && !c.actual ? (
                          <td key={i} className="dash" aria-label="Shift not run" />
                        ) : (
                          <td key={i} className={`v dd ${tone(c)}`} onClick={() => setPick({ section: s, facility: row.facilityId, bucket: i })}>
                            <Val c={c} />
                          </td>
                        ),
                      )}
                      <td className={`day dd ${tone(row.day)}`} onClick={() => setPick({ section: s, facility: row.facilityId, bucket: null })}>
                        <Val c={row.day} />
                      </td>
                      <td className={`day t7 ${tone(row.week)}`}>
                        <Val c={row.week} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td className="fac">All buildings</td>
                    {s.total.cells.map((c, i) =>
                      c.notRun && !c.actual ? (
                        <td key={i} className="dash" />
                      ) : (
                        <td key={i} className={`v dd ${tone(c)}`} onClick={() => setPick({ section: s, facility: null, bucket: i })}>
                          <Val c={c} bold />
                        </td>
                      ),
                    )}
                    <td className={`day dd ${tone(s.total.day)}`} onClick={() => setPick({ section: s, facility: null, bucket: null })}>
                      <Val c={s.total.day} bold />
                    </td>
                    <td className={`day t7 ${tone(s.total.week)}`}>
                      <Val c={s.total.week} bold />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </section>
          );
        })}

        {r.sections.length > 0 && (
          <div className="legend">
            <span>
              <i className="sw" style={{ background: "var(--overbg)", border: "1px solid var(--overln)" }} /> Over budget
            </span>
            <span>
              <i className="sw" style={{ background: "var(--underbg)", border: "1px solid var(--underln)" }} /> Under budget
            </span>
            <span>
              <i className="sw" style={{ background: "var(--blackout)" }} /> Shift not run
            </span>
          </div>
        )}
        <div className="foot">
          <b>Notes.</b> Nurse = direct-care RN + LPN (management/desk nursing excluded). Shifts bucket by clock-in time (AM 5–11:59a, PM 12–4:59p, 6–10 evening, NOC overnight). A shift-equivalent = variance hours ÷ the building&rsquo;s shift length. Long 12–15 hr shifts book into their starting bucket, so read the <b>Day</b> column per building. Stray hours in a shift a building doesn&rsquo;t run are folded into its nearest real shift; blacked-out cells are shifts not run. Actual hours are clock-ins from Attendance on Demand; anyone still clocked in counts once they clock out. <b>Updates through the day</b> as punches arrive; the dropdown covers the last 30 days. Agency staff aren&rsquo;t included yet (they don&rsquo;t clock in to AOD). Click any cell to see who worked it.
        </div>
      </div>

      {pick && <Detail pick={pick} date={r.date} onClose={() => setPick(null)} />}
    </div>
  );
}

function Detail({ pick, date, onClose }: { pick: Pick; date: string; onClose: () => void }) {
  const { section: s, facility, bucket } = pick;
  const rows = s.rows.filter((r) => !facility || r.facilityId === facility);
  const people: (AuditPerson & { b: string })[] = rows.flatMap((r) => r.people.filter((p) => bucket === null || p.bucket === bucket).map((p) => ({ ...p, b: r.name })));
  people.sort((x, y) => x.bucket - y.bucket || (facility ? 0 : x.b.localeCompare(y.b)) || 0);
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
    <div className="ddov" onClick={(e) => e.target === e.currentTarget && onClose()} role="dialog" aria-modal="true" aria-label={title}>
      <div className="ddbox">
        <button className="ddx" aria-label="Close" onClick={onClose}>
          ×
        </button>
        <h3>{title}</h3>
        <div className="ddsub">{longDay(date)}</div>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>In</th>
              <th>Out</th>
              <th style={{ textAlign: "right" }}>Hrs</th>
            </tr>
          </thead>
          <tbody>
            {!people.length && (
              <tr>
                <td colSpan={5}>No one clocked in for this shift.</td>
              </tr>
            )}
            {groups.map((g) => (
              <Group key={g.key} label={grouped ? g.key : null} people={g.people} />
            ))}
          </tbody>
          <tfoot>
            <tr className="tot">
              <td colSpan={4}>
                {people.length} shift{people.length === 1 ? "" : "s"}
              </td>
              <td className="n">{total.toFixed(1)}</td>
            </tr>
            <tr>
              <td colSpan={4} style={{ color: "var(--ink3)" }}>
                Budget
              </td>
              <td className="n">{budget.toFixed(0)}</td>
            </tr>
            <tr>
              <td colSpan={4}>{v >= 0 ? "Over budget" : "Under budget"}</td>
              <td className="n" style={{ color: v > 0.25 ? "var(--over)" : v < -0.25 ? "var(--under)" : undefined }}>
                {v >= 0 ? "+" : ""}
                {v.toFixed(1)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function Group({ label, people }: { label: string | null; people: (AuditPerson & { b: string })[] }) {
  const sub = people.reduce((a, p) => a + p.hours, 0);
  return (
    <>
      {label && (
        <tr className="grp">
          <td colSpan={5}>{label}</td>
        </tr>
      )}
      {people.map((p, i) => (
        <tr key={i}>
          <td>{p.name}</td>
          <td>{p.role}</td>
          <td>{p.in}</td>
          <td>{p.out}</td>
          <td className="n">{p.hours.toFixed(2)}</td>
        </tr>
      ))}
      {label && (
        <tr>
          <td colSpan={4} style={{ color: "var(--ink3)" }}>
            Subtotal
          </td>
          <td className="n">{sub.toFixed(1)}</td>
        </tr>
      )}
    </>
  );
}

/** Styles from the owner's Daily Labor Audit file, scoped to .dla. */
const CSS = `
.dla{--paper:#fff;--ink:#161510;--ink2:#57564d;--ink3:#8c8b80;--line:#e3e2db;--rule:#c9c8bf;--over:#b32828;--under:#1f5fac;--overbg:#f8e7e6;--underbg:#e6eef9;--overln:#e6b6b3;--underln:#b7cdea;--blackout:#1c1b16;--warn:#8a5a00;--warnbg:#fbf1d9;color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.dla .sheet{max-width:940px;margin:0 auto;background:var(--paper);border:1px solid var(--line);padding:36px 44px 34px;box-shadow:0 1px 3px rgba(0,0,0,.06)}
.dla .serif,.dla h1,.dla h2{font-family:"Iowan Old Style",Georgia,"Times New Roman",serif}
.dla .mast{border-bottom:2px solid var(--ink);padding-bottom:14px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap}
.dla .org{font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--ink2);font-weight:600}
.dla h1{font-size:28px;font-weight:600;letter-spacing:-.01em;margin:5px 0 4px;line-height:1.2}
.dla .sub{font-size:13px;color:var(--ink2)}
.dla .picker label{display:block;font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--ink3);font-weight:700;margin-bottom:4px}
.dla .picker select{font:600 15px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--ink);background:var(--paper);border:1px solid var(--rule);border-radius:8px;padding:9px 12px;min-width:190px;cursor:pointer}
.dla .picker .xl{display:block;margin-top:6px;font-size:12px;font-weight:600;color:var(--ink2);text-align:right;text-decoration:underline}
.dla .lede{font-size:13.5px;color:var(--ink2);margin:14px 0 0;line-height:1.6}
.dla .lede b{color:var(--ink)}
.dla .warn{font-size:12.5px;color:var(--warn);background:var(--warnbg);border:1px solid var(--warn);border-radius:8px;padding:8px 12px;margin:14px 0 0}
.dla .sec{margin:0 0 30px}
.dla .secbar{display:flex;align-items:baseline;justify-content:space-between;border-bottom:1px solid var(--rule);padding-bottom:6px;gap:12px;flex-wrap:wrap}
.dla h2{font-size:20px;font-weight:600}
.dla .secsum{font-size:14px;font-weight:600}
.dla .secsum span{color:var(--ink3);font-weight:400}.dla .secsum.over{color:var(--over)}.dla .secsum.under{color:var(--under)}.dla .secsum.ok{color:var(--ink2)}
.dla .note{font-size:12px;color:var(--ink3);margin:8px 0 12px}
.dla table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
.dla th{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--ink3);font-weight:700;padding:6px;text-align:center;border-bottom:1.5px solid var(--rule)}
.dla th.fac{text-align:left}.dla th.day{border-left:1px solid var(--line)}
.dla td{padding:0;text-align:center;border-bottom:1px solid var(--line);height:44px;vertical-align:middle}
.dla td.fac{text-align:left;font-weight:600;font-size:13.5px;padding-left:2px;color:var(--ink);width:150px}
.dla td.v,.dla td.day{width:14%}.dla td.day{border-left:1px solid var(--line)}
.dla td .var{display:block;font-size:15px;font-weight:700;line-height:1.05}
.dla td .ab{display:block;font-size:11px;color:var(--ink3);margin-top:1px}
.dla td .ab i{font-style:normal;color:var(--ink3);padding:0 2px;font-weight:600}
.dla td .ab em{font-style:normal;font-size:9px;color:var(--ink3);margin-left:1px}
.dla td.dash{background:var(--blackout)}
.dla td.over{background:var(--overbg)}.dla td.over .var{color:var(--over)}
.dla td.under{background:var(--underbg)}.dla td.under .var{color:var(--under)}
.dla td.ok .var{color:var(--ink2)}
.dla th.day.t7,.dla td.day.t7{border-left:2px solid var(--ink3)}
.dla th.day.t7{color:var(--ink2)}
.dla tfoot td{border-top:2px solid var(--rule);border-bottom:none;font-weight:700}
.dla td.dd{cursor:pointer}.dla td.dd:hover{box-shadow:inset 0 0 0 2px var(--ink3)}
.dla .legend{display:flex;gap:20px;font-size:12px;color:var(--ink2);margin:2px 0 0;flex-wrap:wrap}
.dla .legend span{display:inline-flex;align-items:center;gap:7px}.dla .sw{width:22px;height:13px;display:inline-block;border-radius:2px}
.dla .foot{font-size:11.5px;color:var(--ink3);line-height:1.65;border-top:1px solid var(--line);padding-top:14px;margin-top:20px}
.dla .foot b{color:var(--ink2)}
.dla .focusbar{display:flex;align-items:center;gap:8px;margin:14px 0 18px}
.dla .focuslbl{font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--ink3);font-weight:700}
.dla .seg{display:inline-flex;border:1px solid var(--rule);border-radius:8px;overflow:hidden}
.dla .focusbtn{font:600 12.5px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--ink3);background:var(--paper);border:none;padding:6px 15px;cursor:pointer}
.dla .focusbtn+.focusbtn{border-left:1px solid var(--rule)}
.dla .focusbtn.on{background:var(--ink);color:var(--paper)}
.dla .ddov{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:flex-start;justify-content:center;padding:6vh 12px;z-index:50}
.dla .ddbox{background:var(--paper);color:var(--ink);border-radius:12px;max-width:640px;width:100%;max-height:84vh;overflow:auto;padding:20px 22px;box-shadow:0 10px 40px rgba(0,0,0,.3)}
.dla .ddbox h3{font-size:17px;font-weight:700;margin-bottom:2px}
.dla .ddbox .ddsub{font-size:12.5px;color:var(--ink3);margin-bottom:12px}
.dla .ddbox table td,.dla .ddbox table th{height:auto;padding:6px;font-size:13px;text-align:left}
.dla .ddbox table td.n{text-align:right}
.dla .ddbox .grp td{background:var(--line);font-weight:700;font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--ink2)}
.dla .ddbox .tot td{border-top:2px solid var(--rule);font-weight:700}
.dla .ddx{float:right;border:none;background:none;font-size:22px;line-height:1;color:var(--ink3);cursor:pointer}
@media(max-width:680px){.dla .sheet{padding:24px 16px}.dla td.fac{width:auto;font-size:12px}.dla h1{font-size:22px}}
`;
