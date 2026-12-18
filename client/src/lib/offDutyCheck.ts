/**
 * Q406: how many children are still marked on the bus. "On the bus" = boarded
 * (status "present") and not yet dropped off. Pass the current run's rows
 * (Q406b); a child with two rows still counts once. Count only, never names. Pure.
 */
export type OnBusRow = { studentId: string; status: string | null; droppedOffAt?: string | null };

export function countStillOnBus(rows: readonly OnBusRow[] | null | undefined): number {
  const ids = new Set<string>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row.status === "present" && !row.droppedOffAt) ids.add(row.studentId);
  }
  return ids.size;
}
