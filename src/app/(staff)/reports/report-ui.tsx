import { Card } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

/** Same colour language as the Daily labor report: red = over budget, blue = under. */
export type Tone = "over" | "under" | "ok";
const BG: Record<Tone, string> = { over: "bg-critical-soft text-critical", under: "bg-accent-soft text-accent", ok: "text-ink" };
const TEXT: Record<Tone, string> = { over: "text-critical", under: "text-accent", ok: "text-ink" };

/** Over/under colour for a variance against a budget (2% either way). */
export function toneFor(variance: number, budget: number): Tone {
  if (budget <= 0) return variance > 0 ? "over" : "ok";
  const r = variance / budget;
  return r >= 0.02 ? "over" : r <= -0.02 ? "under" : "ok";
}

/** A row of big headline numbers. */
export function Headline({ items }: { items: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: Tone; href?: string }[] }) {
  return (
    <div className={cn("grid gap-4", items.length >= 4 ? "grid-cols-2 xl:grid-cols-4" : items.length === 3 ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-1 sm:grid-cols-2")}>
      {items.map((i) => {
        const body = (
          <Card className={cn("h-full px-5 py-4 transition-shadow", i.href && "hover:shadow-pop")}>
            <div className="text-[12px] font-semibold uppercase tracking-wide text-faint">{i.label}</div>
            <div className={cn("tabular mt-1 text-[30px] font-extrabold leading-tight tracking-tight", TEXT[i.tone ?? "ok"])}>{i.value}</div>
            {i.sub && <div className="mt-0.5 text-[13px] text-muted">{i.sub}</div>}
          </Card>
        );
        return i.href ? (
          <a key={i.label} href={i.href} className="block rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
            {body}
          </a>
        ) : (
          <div key={i.label}>{body}</div>
        );
      })}
    </div>
  );
}

/** A coloured over/under value with a small line beneath (used inside table cells). */
export function Big({ value, sub, tone }: { value: React.ReactNode; sub?: React.ReactNode; tone: Tone }) {
  return (
    <div className={cn("-mx-2 rounded-lg px-2 py-1.5 text-center leading-tight", BG[tone])}>
      <div className="tabular text-[15px] font-bold">{value}</div>
      {sub && <div className="tabular mt-0.5 text-[11px] font-medium opacity-80">{sub}</div>}
    </div>
  );
}

/** The plain, roomy table used by every report tab: first column left, the rest centred. */
export function ReportTable({ head, rows, foot }: { head: string[]; rows: { key: string; cells: React.ReactNode[] }[]; foot?: React.ReactNode[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] border-collapse text-[14px]">
        <thead>
          <tr className="border-b border-line text-[12px] font-medium uppercase tracking-wide text-faint">
            {head.map((h, i) => (
              <th key={h} className={cn("py-3 font-medium", i === 0 ? "px-6 text-left" : "px-3 text-center")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-line/70 last:border-0">
              {r.cells.map((c, i) => (
                <td key={i} className={cn("tabular py-2.5", i === 0 ? "px-6 text-left font-semibold text-ink" : "px-3 text-center text-ink-2")}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {foot && (
          <tfoot>
            <tr className="border-t-2 border-line-strong font-semibold">
              {foot.map((c, i) => (
                <td key={i} className={cn("tabular py-2.5", i === 0 ? "px-6 text-left font-bold" : "px-3 text-center")}>
                  {c}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
