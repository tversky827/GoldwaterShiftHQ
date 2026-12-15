import type { ReactNode } from "react";
import Link from "next/link";
import { asc } from "drizzle-orm";
import { getDb } from "@/db";
import { organizations } from "@/db/schema";
import { BrandLogo } from "@/components/brand";

/** The organization this deployment runs for (oldest org), used to name the company on public legal pages. */
export async function legalCompanyName(): Promise<string> {
  if (process.env.LEGAL_COMPANY_NAME) return process.env.LEGAL_COMPANY_NAME;
  try {
    const db = await getDb();
    const [o] = await db.select({ name: organizations.name }).from(organizations).orderBy(asc(organizations.createdAt)).limit(1);
    if (o?.name) return o.name;
  } catch {
    // fall through
  }
  return "your employer";
}

/** Optional public contact address for privacy/SMS questions (env LEGAL_CONTACT_EMAIL). */
export const legalContactEmail = () => process.env.LEGAL_CONTACT_EMAIL?.trim() || null;

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <main className="min-h-dvh bg-canvas">
      <header className="bg-midnight px-6 py-5">
        <div className="mx-auto max-w-[760px]">
          <BrandLogo tone="dark" width={140} />
        </div>
      </header>
      <article className="mx-auto max-w-[760px] px-6 py-10 text-[15px] leading-relaxed text-ink [&_h2]:mt-8 [&_h2]:text-[18px] [&_h2]:font-bold [&_li]:mt-1 [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-6">
        <h1 className="text-[30px] font-extrabold tracking-[-0.02em]">{title}</h1>
        <p className="text-[13px] text-muted">Last updated {updated}</p>
        {children}
        <p className="mt-10 text-[13px] text-muted">
          <Link href="/sms-terms" className="underline">Text message terms</Link> · <Link href="/privacy" className="underline">Privacy policy</Link>
        </p>
      </article>
    </main>
  );
}
