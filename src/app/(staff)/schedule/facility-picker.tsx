"use client";

import { Building2, ChevronDown } from "lucide-react";

/** The building being scheduled: a bold, obvious picker in the page's top-left corner. */
export function FacilityPicker({ value, facilities, onChange }: { value: string; facilities: { id: string; name: string }[]; onChange: (id: string) => void }) {
  const current = facilities.find((f) => f.id === value);
  return (
    <label className="group relative inline-flex min-w-[260px] max-w-full cursor-pointer items-center gap-3 rounded-2xl border border-line bg-surface py-2 pl-2 pr-11 shadow-card transition-shadow hover:border-line-strong hover:shadow-pop focus-within:ring-2 focus-within:ring-accent/40">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-midnight text-white" aria-hidden>
        <Building2 className="size-5" />
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Building</span>
        <span className="block truncate text-[17px] font-extrabold leading-tight tracking-[-0.01em] text-ink">{current?.name ?? "Choose a building"}</span>
      </span>
      <ChevronDown className="pointer-events-none absolute right-4 top-1/2 size-5 -translate-y-1/2 text-muted transition-colors group-hover:text-ink" aria-hidden />
      {facilities.length > 1 && (
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Building" className="absolute inset-0 cursor-pointer opacity-0">
          {facilities.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      )}
    </label>
  );
}
