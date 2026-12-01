import { cn } from "@/lib/utils";
import { WORDMARK_HQ, WORDMARK_SHIFT } from "./brand-art";

/**
 * Shift HQ brand (guidelines v1.0): two arrows, one per shift, chasing each other around
 * a clock. Indigo + Coral are the shift colours, Midnight the hands/text; on dark
 * backgrounds Indigo becomes Periwinkle and the hands turn white.
 */
type Tone = "light" | "dark";

const COLORS: Record<Tone, { arc1: string; arc2: string; hands: string; shift: string; hq: string }> = {
  light: { arc1: "#4f46e5", arc2: "#ff6b5b", hands: "#1e1b4b", shift: "#1e1b4b", hq: "#ff6b5b" },
  dark: { arc1: "#a5b4fc", arc2: "#ff6b5b", hands: "#ffffff", shift: "#ffffff", hq: "#ff6b5b" },
};

function SymbolArt({ tone }: { tone: Tone }) {
  const c = COLORS[tone];
  return (
    <>
      <path d="M 48.26 9.72 A 29 29 0 0 1 50.50 61.11" fill="none" stroke={c.arc1} strokeWidth="7" strokeLinecap="round" />
      <polygon points="54.52,68.09 46.48,54.14 40.19,67.06" fill={c.arc1} stroke={c.arc1} strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M 23.74 62.28 A 29 29 0 0 1 21.50 10.89" fill="none" stroke={c.arc2} strokeWidth="7" strokeLinecap="round" />
      <polygon points="17.47,3.91 25.52,17.86 31.81,4.94" fill={c.arc2} stroke={c.arc2} strokeWidth="1.5" strokeLinejoin="round" />
      <line x1="36" y1="36" x2="36" y2="23" stroke={c.hands} strokeWidth="5.5" strokeLinecap="round" />
      <line x1="36" y1="36" x2="44.7" y2="41.0" stroke={c.hands} strokeWidth="5.5" strokeLinecap="round" />
      <circle cx="36" cy="36" r="4.125" fill={c.hands} />
    </>
  );
}

/** The symbol on its own (use only where the name is already visible, or as an icon). */
export function BrandMark({ className, tone = "light" }: { className?: string; tone?: Tone }) {
  return (
    <svg viewBox="0 0 76 76" className={cn("size-8", className)} aria-hidden>
      <g transform="translate(2 2)">
        <SymbolArt tone={tone} />
      </g>
    </svg>
  );
}

/** App icon: the symbol on a rounded tile (white by default, Midnight for dark, Indigo for brand). */
export function BrandIcon({ className, variant = "default" }: { className?: string; variant?: "default" | "dark" }) {
  return (
    <svg viewBox="0 0 72 72" className={cn("size-12", className)} aria-hidden>
      <rect width="72" height="72" rx="16" fill={variant === "dark" ? "#1e1b4b" : "#ffffff"} />
      <g transform="translate(36 36) scale(0.8) translate(-36 -36)">
        <SymbolArt tone={variant === "dark" ? "dark" : "light"} />
      </g>
    </svg>
  );
}

/** Horizontal logo (the default). Minimum width 120px. */
export function BrandLogo({ className, tone = "light", width = 132 }: { className?: string; tone?: Tone; width?: number }) {
  const c = COLORS[tone];
  return (
    <svg viewBox="0 0 206.2 80" width={Math.max(120, width)} className={cn("h-auto shrink-0", className)} role="img" aria-label="Shift HQ">
      <g transform="translate(0 4)">
        <SymbolArt tone={tone} />
      </g>
      <path d={WORDMARK_SHIFT} fill={c.shift} />
      <path d={WORDMARK_HQ} fill={c.hq} />
    </svg>
  );
}

/**
 * Decorative brand art: the two shift arrows at large size, for hero panels.
 * Purely visual (aria-hidden); place inside a `relative overflow-hidden` container.
 */
export function ShiftArcs({ className, tone = "dark" }: { className?: string; tone?: Tone }) {
  const c = COLORS[tone];
  return (
    <svg viewBox="0 0 72 72" aria-hidden className={cn("pointer-events-none absolute", className)}>
      <path d="M 48.26 9.72 A 29 29 0 0 1 50.50 61.11" fill="none" stroke={c.arc1} strokeWidth="5" strokeLinecap="round" />
      <polygon points="54.52,68.09 46.48,54.14 40.19,67.06" fill={c.arc1} />
      <path d="M 23.74 62.28 A 29 29 0 0 1 21.50 10.89" fill="none" stroke={c.arc2} strokeWidth="5" strokeLinecap="round" />
      <polygon points="17.47,3.91 25.52,17.86 31.81,4.94" fill={c.arc2} />
    </svg>
  );
}

export function DemoBanner() {
  return (
    <div className="bg-[#fff8e1] px-4 py-1.5 text-center text-[12px] font-medium text-[#7a5b00]">
      Demonstration data. Facilities, employees and punches shown here are fictional.
    </div>
  );
}
