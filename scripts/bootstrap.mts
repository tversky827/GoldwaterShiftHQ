/**
 * Production bootstrap: creates the organization, default roles and the first
 * Corporate Admin, and prints a one-time invitation link. No demo data.
 *
 *   npm run bootstrap -- --org "Goldwater Care" --email you@company.com --name "Your Name" --rules goldwater
 * --viewer-email adds a read-only (viewer) login and prints its one-time link.
 * --rules picks a starting rule profile (src/db/seed/rules.ts RULE_PROFILES); omit for the examples.
 */
const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map((a) => { const [k, ...v] = a.trim().split(" "); return [k, v.join(" ").replace(/^"|"$/g, "")]; }));
// BOOTSTRAP_ORG_NAME overrides --org, so hosting settings can rename the organization without editing the start command.
if (process.env.BOOTSTRAP_ORG_NAME?.trim()) args.org = process.env.BOOTSTRAP_ORG_NAME.trim();
if (!args.org || !args.email || !args.name) {
  console.error('Usage: npm run bootstrap -- --org "Organization name" --email admin@company.com --name "Full Name"');
  process.exit(1);
}
const { getDb } = await import("../src/db/index.ts");
const { organizations, users, userRoles } = await import("../src/db/schema.ts");
const { seedDefaultRoles } = await import("../src/db/seed/base.ts");
const { createInvitation } = await import("../src/server/auth/service.ts");
const { appBaseUrl } = await import("../src/server/integrations/config.ts");
const { eq, sql } = await import("drizzle-orm");
const db = await getDb();
let [org] = await db.select().from(organizations).where(eq(organizations.name, args.org));
if (!org) [org] = await db.insert(organizations).values({ name: args.org }).returning();
const roleIds = await seedDefaultRoles(db, org.id);
const { seedDefaultRules, RULE_PROFILES } = await import("../src/db/seed/rules.ts");
const profile = args.rules ? RULE_PROFILES[args.rules] : undefined;
if (args.rules && !profile) {
  console.error(`Unknown --rules profile "${args.rules}". Available: ${Object.keys(RULE_PROFILES).join(", ")}`);
  process.exit(1);
}
await seedDefaultRules(db, org.id, profile);
if (profile) console.log(`Starting rules: ${profile.label} (confirm them in Settings > Rules).`);
// BOOTSTRAP_CONFIRM_RULES="<statement>": confirm the org's rules once, on the owner's instruction, if they
// aren't confirmed yet (recorded in the audit log as the first Corporate Admin). Edits later reset it as usual.
async function confirmRulesFromEnv(adminUserId: string) {
  const statement = process.env.BOOTSTRAP_CONFIRM_RULES?.trim();
  if (!statement) return;
  const { schedulingRules, overtimeRules } = await import("../src/db/schema.ts");
  const { and, isNull } = await import("drizzle-orm");
  const { audit } = await import("../src/server/audit.ts");
  const open = await db.select({ id: schedulingRules.id }).from(schedulingRules).where(and(eq(schedulingRules.organizationId, org.id), isNull(schedulingRules.confirmedAt)));
  const openOt = await db.select({ id: overtimeRules.id }).from(overtimeRules).where(and(eq(overtimeRules.organizationId, org.id), isNull(overtimeRules.confirmedAt)));
  if (!open.length && !openOt.length) return;
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(schedulingRules).set({ confirmedAt: now, confirmedBy: adminUserId }).where(eq(schedulingRules.organizationId, org.id));
    await tx.update(overtimeRules).set({ confirmedAt: now, confirmedBy: adminUserId }).where(eq(overtimeRules.organizationId, org.id));
    await audit(tx, { organizationId: org.id, actorUserId: adminUserId, actorType: "user" }, { action: "rules.confirmed", entityType: "scheduling_rule", reason: statement });
  });
  console.log("Rules confirmed (BOOTSTRAP_CONFIRM_RULES).");
}
let [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${args.email.toLowerCase()}`);
const adminCreated = !u;
if (!u) {
  [u] = await db.insert(users).values({ organizationId: org.id, email: args.email.toLowerCase(), displayName: args.name, status: "invited" }).returning();
  await db.insert(userRoles).values({ userId: u.id, roleId: roleIds.corporate_admin, scopeType: "organization" });
}
/** Creates (once) a user with one org-wide role and prints a one-time link until they sign in. */
async function ensureLogin(email: string, name: string, roleId: string, password?: string, emailIt = false) {
  let [x] = await db.select().from(users).where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
  if (!x) {
    [x] = await db.insert(users).values({ organizationId: org.id, email: email.toLowerCase(), displayName: name, status: "invited" }).returning();
    await db.insert(userRoles).values({ userId: x.id, roleId, scopeType: "organization" });
  }
  if (x.status === "active") {
    console.log(`\nOrganization: ${org.name}. ${x.email} has already signed in; no new invitation created.\n`);
    return;
  }
  if (password) {
    // Set once, then the login is active (later changes by the user are kept).
    const { hashPassword, passwordProblem } = await import("../src/server/auth/password.ts");
    const problem = passwordProblem(password);
    if (problem) throw new Error(`Viewer password: ${problem}`);
    await db.update(users).set({ passwordHash: await hashPassword(password), status: "active" }).where(eq(users.id, x.id));
    console.log(`\nOrganization: ${org.name}. ${x.email} is ready to sign in with the password set in the environment.\n`);
    return;
  }
  const token = await createInvitation(db, x.id, null);
  console.log(`\nOrganization: ${org.name}\nInvitation link for ${x.email} (valid 7 days, single use):\n\n  ${appBaseUrl()}/invite/${token}\n`);
  // A brand-new admin also gets the link by email when email is switched on (once: only when the login was just created).
  if (emailIt) {
    const { sendEmailNow } = await import("../src/server/notifications.ts");
    const r = await sendEmailNow(
      { userId: x.id, email: x.email, displayName: x.displayName },
      { title: "Your Shift HQ is ready", body: `Shift HQ has been set up for ${org.name}, with you as the corporate administrator.\n\nUse the button below to create your password. The link works once and expires in 7 days.`, link: `${appBaseUrl()}/invite/${token}`, ctaLabel: "Create my password", footer: "If you weren't expecting this, you can ignore this email." },
    );
    console.log(r.sent ? `Invitation emailed to ${x.email}.` : `Invitation not emailed (${r.error ?? "email is off"}); use the link above.`);
  }
}
await ensureLogin(u.email, u.displayName, roleIds.corporate_admin, undefined, adminCreated);
await confirmRulesFromEnv(u.id);
// Optional read-only login for someone to look around: --viewer-email x@y [--viewer-name "Name"]
// BOOTSTRAP_DISABLE_EMAILS: comma-separated logins to switch off (sign-in refused, sessions ended).
for (const email of (process.env.BOOTSTRAP_DISABLE_EMAILS ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)) {
  const [x] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`);
  if (!x || x.status === "disabled") continue;
  await db.update(users).set({ status: "disabled" }).where(eq(users.id, x.id));
  const { revokeAllSessions } = await import("../src/server/auth/service.ts");
  await revokeAllSessions(db, x.id);
  console.log(`Login ${email} switched off.`);
}
// The password comes from the BOOTSTRAP_VIEWER_PASSWORD environment setting (never a command-line argument).
if (args["viewer-email"]) await ensureLogin(args["viewer-email"], args["viewer-name"] || "Read-only viewer", roleIds.viewer, process.env.BOOTSTRAP_VIEWER_PASSWORD || undefined);
process.exit(0);
