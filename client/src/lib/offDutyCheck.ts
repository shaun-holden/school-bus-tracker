/**
 * Q406: how many children are still marked on the bus. "On the bus" = boarded
 * (status "present") and not yet dropped off. Pass the current run's rows
 * (Q406b); a child with two rows still counts once. Count only, never names. Pure.
 */
export type OnBusRow = { studentId: string; status?: string | null; droppedOffAt?: string | null };

export function countStillOnBus(rows: readonly OnBusRow[] | null | undefined): number {
  const ids = new Set<string>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row.status === "present" && !row.droppedOffAt) ids.add(row.studentId);
  }
  return ids.size;
}

/**
 * Q414: the shared dialog title for End Shift and Arrived at Homebase. "Marked",
 * because the app only knows the marks (the bus walk is a separate check).
 */
export function onBusTitle(n: number): string {
  return n === 1 ? "1 child is still marked on the bus" : `${n} children are still marked on the bus`;
}
