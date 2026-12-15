/**
 * How many openings of a shift are taken: active assignments plus agency
 * bookings. Use these everywhere "filled" / "open" is computed so agency
 * staff count as coverage (the database trigger counts both too).
 */
import { sql, type SQL } from "drizzle-orm";
import type { Db, Tx } from "@/db";
import { agencyBookings, shiftAssignments, shifts } from "@/db/schema";

/** SQL expression for a shift row's filled count (assignments + agency bookings). */
export const filledSql = (shiftId: SQL | typeof shifts.id = shifts.id, assignmentStatuses = "'assigned'") =>
  sql<number>`((select count(*) from ${shiftAssignments} sa where sa.shift_id = ${shiftId} and sa.status in (${sql.raw(assignmentStatuses)})) + (select count(*) from ${agencyBookings} ab where ab.shift_id = ${shiftId} and ab.status = 'booked'))::int`;

export async function filledCountOf(db: Db | Tx, shiftId: string): Promise<number> {
  const [r] = await db.select({ n: filledSql(sql`${shiftId}::uuid`) }).from(sql`(select 1) as one`);
  return r?.n ?? 0;
}
