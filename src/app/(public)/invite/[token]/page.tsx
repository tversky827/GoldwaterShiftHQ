import { getDb } from "@/db";
import { findInvitation } from "@/server/auth/service";
import { AuthShell } from "../../auth-shell";
import { InviteForm } from "./invite-form";

export const metadata = { title: "Welcome" };
export const dynamic = "force-dynamic";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await findInvitation(await getDb(), token);
  return inv ? (
    <AuthShell title={`Welcome, ${inv.user.displayName.split(" ")[0]}`} subtitle={`Create a password to finish setting up your account for ${inv.user.email}.`}>
      <InviteForm token={token} />
    </AuthShell>
  ) : (
    <AuthShell title="This link has expired" subtitle="Invitation links work once and expire after 7 days. Ask your scheduler or administrator for a new one." />
  );
}
