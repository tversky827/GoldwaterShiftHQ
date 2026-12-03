"use client";

import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";

import { VIEW_COOKIE } from "./view-pref";

/** Week / Month switch. Remembers the person's choice on this device (cookie, one year). */
export function ViewSwitch({ current, weekHref, monthHref }: { current: "week" | "month"; weekHref: string; monthHref: string }) {
  const router = useRouter();
  const go = (v: "week" | "month") => {
    document.cookie = `${VIEW_COOKIE}=${v}; path=/; max-age=31536000; samesite=lax`;
    router.push(v === "week" ? weekHref : monthHref);
  };
  return (
    <div className="inline-flex rounded-full bg-fill p-1" role="radiogroup" aria-label="Schedule view">
      {(["week", "month"] as const).map((v) => (
        <button
          key={v}
          role="radio"
          aria-checked={current === v}
          onClick={() => current !== v && go(v)}
          className={cn("rounded-full px-4 py-1 text-[13px] font-semibold transition-colors", current === v ? "bg-surface text-accent shadow-sm" : "text-ink-2 hover:text-ink")}
        >
          {v === "week" ? "Week" : "Month"}
        </button>
      ))}
    </div>
  );
}
