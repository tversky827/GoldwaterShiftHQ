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
  q.set("preset", x.preset);
  if (x.preset === "custom") {
    q.set("from", x.from);
    q.set("to", x.to);
  }
  for (const v of x.fac) q.append("fac", v);
  for (const v of x.dept) q.append("dept", v);
  for (const v of x.job) q.append("job", v);
  if (x.dow.length && x.dow.length < 7) q.set("dow", x.dow.join(","));
  if (x.emp) q.set("emp", x.emp.id);
  if (x.view && x.view !== "hours") q.set("view", x.view);
  if (x.by && x.view === "explore") q.set("by", x.by);
  if (x.day && x.view === "daily") q.set("day", x.day);
  return `/reports?${q}`;
}

