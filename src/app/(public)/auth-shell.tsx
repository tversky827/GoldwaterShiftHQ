import type { ReactNode } from "react";
import { BrandLogo, ShiftArcs } from "@/components/brand";

/**
 * Sign-in / invitation frame: a Midnight brand panel (with the two shift arrows) beside
 * a calm form column. On phones the panel becomes a short band above the form.
 */
export function AuthShell({ title, subtitle, children, footer }: { title: ReactNode; subtitle?: ReactNode; children?: ReactNode; footer?: ReactNode }) {
  return (
    <main className="min-h-dvh lg:grid lg:grid-cols-[minmax(420px,5fr)_7fr]">
      <section className="relative overflow-hidden bg-midnight px-6 pb-16 pt-8 text-white lg:flex lg:flex-col lg:justify-between lg:px-14 lg:py-12">
        <ShiftArcs className="-right-6 top-4 size-40 opacity-20 lg:-bottom-20 lg:-right-20 lg:top-auto lg:size-[460px] lg:opacity-[0.14]" />
        <div aria-hidden className="pointer-events-none absolute -left-24 top-1/3 size-72 rounded-full bg-accent opacity-40 blur-3xl" />
        <div className="relative">
          <BrandLogo tone="dark" width={168} />
        </div>
        <div className="relative mt-8 hidden max-w-sm lg:block">
          <p className="text-[12px] font-bold uppercase tracking-[0.16em] text-periwinkle">Workforce scheduling</p>
          <p className="mt-3 text-[36px] font-extrabold leading-[1.1] tracking-[-0.02em]">
            Every shift <span className="text-coral">covered.</span>
            <br />
            Every building in one place.
          </p>
          <p className="mt-4 text-[15px] leading-relaxed text-white/70">Schedules, open shifts and the regional pool, with clock punches and census side by side.</p>
        </div>
        <p className="relative mt-10 hidden text-[12px] text-white/50 lg:block">Need help signing in? Ask your scheduler or administrator.</p>
      </section>

      <section className="relative -mt-10 flex justify-center px-5 pb-12 lg:mt-0 lg:items-center lg:py-12">
        <div className="w-full max-w-[400px]">
          <div className="rounded-3xl border border-black/[0.04] bg-surface p-7 shadow-pop lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
            <h1 className="text-[28px] font-extrabold tracking-[-0.02em]">{title}</h1>
            {subtitle && <p className="mt-1.5 text-[15px] text-muted">{subtitle}</p>}
            {children && <div className="mt-6">{children}</div>}
          </div>
          {footer}
        </div>
      </section>
    </main>
  );
}
