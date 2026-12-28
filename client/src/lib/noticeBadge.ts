// Q526: the red "new" labels on the office's Driver Messages button and the
// driver's Admin Alerts card. The notice lists hold only the 200 newest
// (Q475), so the label takes the server's own count from
// GET /api/system-notifications/unread-count (fromDrivers / fromOffice). Until
// that number is there, or when that request failed, it counts the list it is
// given, as before.

/** The reply of GET /api/system-notifications/unread-count (office and driver). */
export type UnreadNoticeCounts = { count?: number; fromDrivers?: number; fromOffice?: number };

export function newNoticeCount(
  serverCount: unknown,
  list: readonly { isRead?: boolean | null }[],
): number {
  if (typeof serverCount === 'number' && Number.isInteger(serverCount) && serverCount >= 0) return serverCount;
  return list.filter((n) => !n.isRead).length;
}
