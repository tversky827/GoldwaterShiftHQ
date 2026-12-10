/**
 * Lunch breaks (owner, 2026-12-10). Staff clock out for lunch, so one worked shift arrives from
 * timekeeping as two (or more) in/out segments. These helpers join the segments of one shift:
 * the next segment belongs to the same shift when it starts within LUNCH_GAP_MS of the previous
 * clock-out AND the whole shift would still be at most MAX_SHIFT_MS long. The second condition
 * keeps a real double (e.g. 6a-6p followed by 6p-10p, 16 h) as two shifts.
 * A shift is dated and placed (AM / PM / 6-10 / NOC) by its first clock-in.
 */
export const LUNCH_GAP_MS = 2 * 3_600_000;
export const MAX_SHIFT_MS = 14 * 3_600_000;

export interface Segment {
  /** Same person (employee id or timekeeping key). */
  person: string;
  in: Date;
  out: Date | null;
}

/** Groups segments into shifts, each sorted by clock-in. Input order doesn't matter. */
export function chainSegments<T>(items: T[], seg: (t: T) => Segment): T[][] {
  const byPerson = new Map<string, T[]>();
  for (const t of items) {
    const k = seg(t).person;
    byPerson.set(k, [...(byPerson.get(k) ?? []), t]);
  }
  const chains: T[][] = [];
  for (const list of byPerson.values()) {
    list.sort((a, b) => seg(a).in.getTime() - seg(b).in.getTime());
    let cur: T[] = [];
    for (const t of list) {
      const s = seg(t);
      const head = cur[0] ? seg(cur[0]) : null;
      const prev = cur.length ? seg(cur[cur.length - 1]) : null;
      const gap = prev?.out ? s.in.getTime() - prev.out.getTime() : -1;
      const end = (s.out ?? s.in).getTime();
      if (head && prev?.out && gap >= 0 && gap <= LUNCH_GAP_MS && end - head.in.getTime() <= MAX_SHIFT_MS) cur.push(t);
      else {
        if (cur.length) chains.push(cur);
        cur = [t];
      }
    }
    if (cur.length) chains.push(cur);
  }
  return chains;
}
