/**
 * Illinois minimum staffing (210 ILCS 45/3-202.05, 77 Ill. Adm. Code 300.1230): which job types
 * count toward the direct-care hours, and how much of their time counts.
 *
 *   rn      Registered nurses (and RNs with admin duties, e.g. ADON, MDS RN): 100%, counts as RN
 *   lpn     Licensed practical nurses: 100%, counts as licensed
 *   aide    CNAs, nurse aides in training, medication aides: 100%
 *   other   Other direct care at 100%: therapists and therapy aides/assistants, activity staff,
 *           mental-health / psych rehab workers
 *   don     Director of Nursing: 50% (RN Director of Nursing, PBJ code 5); the counted half is RN time
 *   part30  Social services director / social workers / qualified activities professional: 30%
 *   none    Doesn't count (housekeeping, dietary, maintenance, office...)
 *
 * Shared by the server (report) and the Settings screen (labels). Pure functions only.
 */
export const STATE_CATEGORIES = ["rn", "lpn", "aide", "other", "don", "part30", "none"] as const;
export type StateCategory = (typeof STATE_CATEGORIES)[number];

export const STATE_CATEGORY_LABEL: Record<StateCategory, string> = {
  rn: "RN (100%)",
  lpn: "LPN (100%)",
  aide: "CNA / aide (100%)",
  other: "Other direct care (100%)",
  don: "Half counts, as RN (50%, e.g. DON)",
  part30: "Social services / activities director (30%)",
  none: "Doesn't count",
};

/** Share of each hour that counts toward the state's direct-care hours. */
export const STATE_WEIGHT: Record<StateCategory, number> = { rn: 1, lpn: 1, aide: 1, other: 1, don: 0.5, part30: 0.3, none: 0 };
/** Counted hours that are RN time (the 10% check) and licensed time (the 25% check). */
export const isRnTime = (c: StateCategory) => c === "rn" || c === "don";
export const isLicensedTime = (c: StateCategory) => c === "rn" || c === "don" || c === "lpn";

/** The state's requirement (hours per resident per day) and nurse shares. */
export const STATE_RULE = { skilledHours: 3.8, intermediateHours: 2.5, licensedShare: 0.25, rnShare: 0.1, deviationAllowed: 0.1 } as const;

/**
 * A best guess from the job's code and name, used until someone picks one in Settings →
 * Classifications. Deliberately cautious: anything unrecognised doesn't count.
 */
export function autoStateCategory(code: string, name: string): StateCategory {
  const s = ` ${code} ${name} `.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const has = (re: RegExp) => re.test(s);
  // Scheduling slot types (e.g. "Nurse" = RN or LPN) aren't anyone's real job.
  if (/^ nurse nurse $|^ nurse $/.test(s)) return "none";
  if (has(/\b(adon|asst don|assistant director of nursing|assistant don)\b/)) return "rn";
  if (has(/\b(don|director of nursing|director of nurses)\b/)) return "don";
  if (has(/\b(lpn|lvn|licensed practical|licensed vocational)\b/)) return "lpn";
  if (has(/\b(rn|rns|registered nurse)\b/)) return "rn";
  if (has(/\b(social services? director|director of social|ssd|qualified activit|activit\w* director|director of activit|recreation\w*( program)? director)\b/)) return "part30";
  if (has(/\b(social work\w*|social services?)\b/)) return "part30";
  if (has(/\b(cna|cnas|nurse aide|nursing assistant|certified nurse|cma|med\w* aide|med tech|medication tech|restorative)\b/)) return "aide";
  if (has(/\b(physical therap\w*|occupational therap\w*|speech|slp|respiratory|pta|ota|cota|pt assistant|ot assistant|therapy assistant|rehab\w*|therap\w*|activit\w*|psych\w*|mental health)\b/)) return "other";
  return "none";
}

export const stateCategoryOf = (p: { code: string; name: string; stateStaffing?: string | null }): StateCategory =>
  STATE_CATEGORIES.includes(p.stateStaffing as StateCategory) ? (p.stateStaffing as StateCategory) : autoStateCategory(p.code, p.name);

/** Agency roles (Clipboard sends CNA / LVN / RN / NURSE). */
export function agencyStateCategory(role: string | null | undefined): StateCategory {
  const r = (role ?? "").toUpperCase();
  if (/\bRN\b/.test(r)) return "rn";
  if (/\b(LVN|LPN|NURSE)\b/.test(r)) return "lpn";
  return "aide";
}
