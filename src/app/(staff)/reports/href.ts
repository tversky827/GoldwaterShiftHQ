/** Report URLs and filter state, shared by server and client components. */
export interface FilterState {
  preset: string;
  from: string;
  to: string;
  fac: string[];
  dept: string[];
  job: string[];
  dow: number[];
  emp: { id: string; name: string } | null;
  view: string;
  by?: string;
  /** Report date on the Daily labor tab. */
  day?: string;
  /** Daily / weekly / biweekly / monthly on the Trends tab. */
  grain?: string;
  /** State staffing tab: past days or coming days, days ahead, census average window. */
  mode?: string;
  days?: number;
  basis?: number;
}

export interface FilterOptions {
  facilities: { id: string; code: string; name: string }[];
  departments: string[];
  jobs: { id: string; code: string; name: string; fills: string[] }[];
}

/** URL for a filter state (shared by links, drill-down and exports). */
export function reportHref(s: FilterState, patch: Partial<FilterState> = {}) {
  const x = { ...s, ...patch };
  const q = new URLSearchParams();
  // Dates are always picked explicitly (no "this week"/"last 4 weeks" shortcuts).
  if (x.from && x.to) {
    q.set("from", x.from);
    q.set("to", x.to);
  }
  for (const v of x.fac) q.append("fac", v);
  for (const v of x.dept) q.append("dept", v);
  for (const v of x.job) q.append("job", v);
  if (x.dow.length && x.dow.length < 7) q.set("dow", x.dow.join(","));
  if (x.emp) q.set("emp", x.emp.id);
  if (x.view) q.set("view", x.view);
  if (x.day && x.view === "daily") q.set("day", x.day);
  if (x.grain && x.view === "trends") q.set("grain", x.grain);
  if (x.day && x.view === "state") q.set("day", x.day);
  if (x.view === "state") {
    if (x.mode === "future") {
      q.set("mode", "future");
      q.delete("from");
      q.delete("to");
      if (x.days) q.set("days", String(x.days));
    }
    if (x.basis) q.set("basis", String(x.basis));
  }
  return `/reports?${q}`;
}

