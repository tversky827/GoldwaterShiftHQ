"use client";

import { Building2, ChevronDown } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";

/** The bold "Building" card used at the top left of every page that lets you choose a building. */
export function BuildingCard({ title, label = "Building", active, className, children, icon, iconClassName }: { title: string; label?: string; active?: boolean; className?: string; children?: React.ReactNode; icon?: React.ReactNode; iconClassName?: string }) {
  return (
    <span className={cn("group relative inline-flex min-w-[260px] max-w-full cursor-pointer items-center gap-3 rounded-2xl border bg-surface py-2 pl-2 pr-11 text-left shadow-card transition-shadow hover:border-line-strong hover:shadow-pop focus-within:ring-2 focus-within:ring-accent/40", active ? "border-accent/40" : "border-line", className)}>
      <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl text-white", iconClassName ?? "bg-midnight")} aria-hidden>
        {icon ?? <Building2 className="size-5" />}
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">{label}</span>
        <span className="block truncate text-[17px] font-extrabold leading-tight tracking-[-0.01em] text-ink">{title}</span>
      </span>
      <ChevronDown className="pointer-events-none absolute right-4 top-1/2 size-5 -translate-y-1/2 text-muted transition-colors group-hover:text-ink" aria-hidden />
      {children}
    </span>
  );
}

/**
 * Pick one building. Either pass `onChange`, or `param` to set that URL search parameter on the
 * current page (keeping the other parameters, dropping `page`). `allLabel` adds an "all" choice.
 */
export function FacilityPicker({
  value,
  facilities,
  onChange,
  param,
  allLabel,
  label,
  clear,
  className,
}: {
  value: string;
  facilities: { id: string; name: string }[];
  onChange?: (id: string) => void;
  param?: string;
  allLabel?: string;
  label?: string;
  /** Other URL parameters that belong to the old building and should be dropped on change. */
  clear?: string[];
  className?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const current = facilities.find((f) => f.id === value);
  const choose = (id: string) => {
    if (onChange) return onChange(id);
    const q = new URLSearchParams(sp.toString());
    q.delete("page");
    for (const k of clear ?? []) q.delete(k);
    if (id) q.set(param ?? "facilityId", id);
    else q.delete(param ?? "facilityId");
    router.push(q.size ? `${pathname}?${q}` : pathname);
  };
  const choices = (allLabel ? 1 : 0) + facilities.length;
  return (
    <label className="inline-flex max-w-full">
      <BuildingCard title={current?.name ?? allLabel ?? "Choose a building"} label={label} active={!!current && !!allLabel} className={className}>
        {choices > 1 && (
          <select value={current ? value : ""} onChange={(e) => choose(e.target.value)} aria-label={label ?? "Building"} className="absolute inset-0 cursor-pointer opacity-0">
            {allLabel ? <option value="">{allLabel}</option> : !current && <option value="" disabled>Choose a building</option>}
            {facilities.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        )}
      </BuildingCard>
    </label>
  );
}
