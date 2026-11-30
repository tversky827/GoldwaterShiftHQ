/**
 * Production bootstrap: creates the organization, default roles and the first
 * Corporate Admin, and prints a one-time invitation link. No demo data.
 *
 *   npm run bootstrap -- --org "Goldwater Care" --email you@company.com --name "Your Name" --rules goldwater
 * --rules picks a starting rule profile (src/db/seed/rules.ts RULE_PROFILES); omit for the examples.
 */
const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map((a) => { const [k, ...v] = a.trim().split(" "); return [k, v.join(" ").replace(/^"|"$/g, "")]; }));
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
let [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${args.email.toLowerCase()}`);
if (!u) {
  [u] = await db.insert(users).values({ organizationId: org.id, email: args.email.toLowerCase(), displayName: args.name, status: "invited" }).returning();
  await db.insert(userRoles).values({ userId: u.id, roleId: roleIds.corporate_admin, scopeType: "organization" });
}
if (u.status === "active") {
  console.log(`\nOrganization: ${org.name}. ${u.email} has already signed in; no new invitation created.\n`);
  process.exit(0);
}
const token = await createInvitation(db, u.id, null);
console.log(`\nOrganization: ${org.name}\nInvitation link for ${u.email} (valid 7 days, single use):\n\n  ${appBaseUrl()}/invite/${token}\n`);
process.exit(0);
