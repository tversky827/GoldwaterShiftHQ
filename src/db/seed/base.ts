/**
 * Base data every organization needs: the permission catalog and default roles.
 * Safe to run repeatedly. Existing role customizations are never overwritten.
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { permissions, rolePermissions, roles } from "@/db/schema";
import { DEFAULT_ROLES, PERMISSIONS } from "@/server/rbac/catalog";

/** Upserts the permission catalog; returns keys that were new (not in the database before). */
export async function seedPermissionCatalog(db: Db): Promise<string[]> {
  const before = new Set((await db.select({ key: permissions.key }).from(permissions)).map((p) => p.key));
  for (const [key, [category, description]] of Object.entries(PERMISSIONS)) {
    await db.insert(permissions).values({ key, category, description }).onConflictDoUpdate({ target: permissions.key, set: { category, description } });
  }
  return before.size ? Object.keys(PERMISSIONS).filter((k) => !before.has(k)) : [];
}

export async function seedDefaultRoles(db: Db, organizationId: string) {
  const added = await seedPermissionCatalog(db);
  const out: Record<string, string> = {};
  for (const r of DEFAULT_ROLES) {
    const [existing] = await db.select().from(roles).where(and(eq(roles.organizationId, organizationId), eq(roles.key, r.key)));
    if (existing) {
      // A permission that didn't exist before is given to the built-in roles that have it by default.
      const grant = r.permissions.filter((p) => added.includes(p));
      if (existing.isSystem && grant.length) await db.insert(rolePermissions).values(grant.map((permissionKey) => ({ roleId: existing.id, permissionKey }))).onConflictDoNothing();
      out[r.key] = existing.id;
      continue;
    }
    const [created] = await db
      .insert(roles)
      .values({ organizationId, key: r.key, name: r.name, description: r.description, defaultScope: r.defaultScope, isSystem: true })
      .returning();
    if (r.permissions.length) await db.insert(rolePermissions).values(r.permissions.map((permissionKey) => ({ roleId: created.id, permissionKey })));
    out[r.key] = created.id;
  }
  return out;
}
