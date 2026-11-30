import { cn } from "@/lib/utils";

/**
 * ShiftHQ mark: an indigo tile with three shift bars (a schedule at a glance);
 * the coral dot is the open slot being filled. Same artwork as public/icons/icon.svg.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" className={cn("size-8", className)} aria-hidden>
      <defs>
        <linearGradient id="shq-bm" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6d63ff" />
          <stop offset="1" stopColor="#3a32c4" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="118" fill="url(#shq-bm)" />
      <rect x="112" y="136" width="288" height="56" rx="28" fill="#fff" />
      <rect x="112" y="228" width="184" height="56" rx="28" fill="#fff" fillOpacity="0.92" />
      <circle cx="364" cy="256" r="36" fill="#ff6b4a" />
      <rect x="112" y="320" width="240" height="56" rx="28" fill="#fff" fillOpacity="0.8" />
    </svg>
  );
}

/** Mark + wordmark ("Shift" in ink, "HQ" in brand indigo). */
export function BrandLogo({ className, size = "md" }: { className?: string; size?: "md" | "lg" }) {
  return (
    <span className={cn("inline-flex items-center", size === "lg" ? "gap-3" : "gap-2.5", className)}>
      <BrandMark className={size === "lg" ? "size-12" : "size-7"} />
      <span className={cn("font-semibold tracking-tight", size === "lg" ? "text-[26px]" : "text-[17px]")}>
        Shift<span className="text-accent">HQ</span>
      </span>
    </span>
  );
}

export function DemoBanner() {
  return (
    <div className="bg-[#fff8e1] px-4 py-1.5 text-center text-[12px] font-medium text-[#7a5b00]">
      Demonstration data. Facilities, employees and punches shown here are fictional.
    </div>
  );
}
