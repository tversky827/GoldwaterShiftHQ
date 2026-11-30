/**
 * Which job types an employee can work. An employee qualifies for their own
 * job types plus any a job type "also fills" (e.g. RN and LPN both fill
 * "Nurse" slots). Used everywhere a shift's job type is matched to people.
 */
import { inArray } from "drizzle-orm";
import type { Db, Tx } from "@/db";
import { positions } from "@/db/schema";

export async function expandPositions(db: Db | Tx, positionIds: string[]): Promise<string[]> {
  if (!positionIds.length) return [];
  const rows = await db.select({ id: positions.id, alsoFills: positions.alsoFills }).from(positions).where(inArray(positions.id, positionIds));
  return [...new Set([...positionIds, ...rows.flatMap((r) => r.alsoFills ?? [])])];
}

/** The job types whose holders can fill a shift of `positionId` (itself + any that also fill it). */
export async function positionsThatCanFill(db: Db | Tx, organizationId: string, positionId: string): Promise<string[]> {
  const { and, eq, sql } = await import("drizzle-orm");
  const rows = await db.select({ id: positions.id }).from(positions).where(and(eq(positions.organizationId, organizationId), sql`${positionId}::uuid = any(${positions.alsoFills})`));
  return [positionId, ...rows.map((r) => r.id)];
}
