# Daily staffing templates (owner, 2026-11-30)

Counts are people per shift per day. "Nurse" = direct-care RN or LPN (interchangeable).
12-hour buildings: AM 6a–6p, NOC 6p–6a, "6–10" 6p–10p. Shift times were the owner's
defaults from recent clock-in patterns; confirm per building.

| Facility | Role | Model | AM | PM | 6–10 | NOC |
|---|---|---|---|---|---|---|
| Bloomington | CNA | 12hr | 8 | — | 1 | 4 |
| Bloomington | Nurse | 12hr | 3 | — | 1 | 2 |
| Clinton | CNA | 12hr | 10 | — | 4 | 6 |
| Clinton | Nurse | 12hr | 4 | — | 1 | 3 |
| Danville | CNA | 12hr | 8 | — | 1 | 5 |
| Danville | Nurse | 12hr | 3 | — | — | 2 |
| Gibson City | CNA | 8hr (5a/1p/9p) | 5 | 6 | — | 3 |
| Gibson City | Nurse | 8hr (5a/1p/9p) | 2 | 2 | — | 1 |
| Marseilles | CNA | 12hr | 5 | — | — | 4 |
| Marseilles | Nurse | 12hr | 2 | — | — | 2 |
| Peoria Heights | CNA | 12hr | 5 | — | 2 | 3 |
| Peoria Heights | Nurse | 12hr | 2.25 | — | — | 2 |
| Pontiac | CNA | 12hr | 8 | — | 3 | 4 |
| Pontiac | Nurse | 12hr | 3 | — | — | 2.33 |
| Princeton | CNA | 8hr (5:30a/1:30p/9:30p) | 7 | 6 | — | 4 |
| Princeton | Nurse | 12hr | 3 | — | — | 2 |
| Roseville | CNA | 12hr | 4 | — | — | 3 |
| Roseville | Nurse | 12hr | 2 | — | — | 1.58 |
| Spring Valley | CNA | 8hr (6a/2p/10p) | 7 | 7 | — | 4 |
| Spring Valley | Nurse | 12hr | 3 | — | 1 | 2 |
| Toluca | CNA | 8hr (6a/2p/10p) | 6 | 6 | — | 3 |
| Toluca | Nurse | 12hr | 3 | — | — | 2 |

Notes from the owner's planning:
- Toluca CNAs are budgeted on 8-hour shifts, though recent clock data shows many 15–16 hour shifts.
- Fractions (PH AM 2.25, PON NOC 2.33, ROS NOC 1.58): decide from AOD punches whether it's an extra short shift or the same nurses running over.

## Decisions on the fractions (owner, 2026-11-30, from 2 weeks of AOD punches with lunch gaps joined)
- **Peoria Heights day nurses (2.25):** the same 2 nurses usually run ~1.5 h over, so 2 nurses **6a–7:30p** ("AM 13.5").
- **Roseville night nurses (1.58):** a second nurse usually works a short evening shift, so 1 × NOC 6p–6a **+ 1 × 6p–10p**.
- **Pontiac night nurses (2.33):** 2 × NOC 6p–6a **+ 1 × 6p–10p**.

The import file is `docs/staffing/goldwater-staffing.csv` (Facilities → Import staffing). Nurse rows are
"Filled by RN, LPN". `tests/goldwater-staffing-file.test.ts` checks it imports and matches these totals.
