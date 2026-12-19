import { storage } from './storage';
import { pushService, type PushPayload } from './pushService';

export interface PushTarget { userId: string; payload: PushPayload }

// Q391d: every event name pushToRecipients is called with (server/routes.ts).
export type PushEventName =
  | 'alert'
  | 'boarded'
  | 'dropped_off'
  | 'message'
  | 'route_skip'
  | 'route_skip_cancel'
  | 'school_arrival'
  | 'school_departure'
  | 'stop_arrival';

// Q64: where a web push tap opens, per event. FIXED paths only: never built
// from request data, ids or names. A plain driver or admin has only "/".
export const PUSH_LINKS: Record<PushEventName, '/parent' | '/parent/notifications' | '/'> = {
  stop_arrival: '/parent',
  school_arrival: '/parent',
  school_departure: '/parent',
  boarded: '/parent',
  dropped_off: '/parent',
  alert: '/parent/notifications',
  route_skip: '/parent/notifications',
  route_skip_cancel: '/parent/notifications',
  message: '/',
};

/** Fence all ids once (awaited), then send fire-and-forget, one sendToUsers per distinct payload. */
export async function pushToRecipients(
  event: PushEventName,
  companyId: string | null | undefined,
  targets: PushTarget[],
): Promise<void> {
  const ids = Array.from(new Set(targets.map(t => t.userId)));
  const kept = new Set(await storage.filterPushRecipients(ids, companyId));
  // Counts and the company id only: never user ids, names or tokens.
  console.log("Push event", { event, companyId, kept: kept.size, dropped: ids.length - kept.size });
  if (kept.size === 0) return;

  const groups = new Map<string, { payload: PushPayload; userIds: Set<string> }>();
  for (const t of targets) {
    if (!kept.has(t.userId)) continue;
    const key = JSON.stringify(t.payload);
    let g = groups.get(key);
    if (!g) {
      g = { payload: t.payload, userIds: new Set() };
      groups.set(key, g);
    }
    g.userIds.add(t.userId);
  }

  // Q399a2: every group is sent, then the results are summed and logged ONCE
  // per call (a per-parent payload is one group per parent). Fire-and-forget:
  // the chain is not awaited, so the caller's reply time doesn't change.
  const sends = Array.from(groups.values()).map((g) =>
    pushService
      .sendToUsers(Array.from(g.userIds), g.payload)
      .catch((): undefined => {
        console.error("Push send failed", { event });
        return undefined;
      }),
  );
  void Promise.allSettled(sends).then((settled) =>
    logPushResult(event, companyId, settled.map((x) => (x.status === 'fulfilled' ? x.value : undefined))),
  );
}

type SendSummary = Awaited<ReturnType<typeof pushService.sendToUsers>>;

// Q391c: what the send skipped, ids only (never a token), once per company
// day through logParentSkip; then the count actually sent. An undefined
// result (test mocks) logs nothing.
// Q391d: its own try/catch, so a failure here is never logged as a failed
// send. provider_off is ONE line per company, platform and day with a count
// (a switched-off provider would otherwise log every recipient); no_device
// stays per user (support traces a parent with no phone).
// Q399a2: takes every group's result of one call and sums them, so the
// provider_off count and "Push sent" cover the whole call. Results that are
// all undefined (failed sends, test mocks) log nothing.
function logPushResult(event: PushEventName, companyId: string | null | undefined, results: Array<SendSummary | undefined>): void {
  try {
    const done = results.filter((r): r is SendSummary => !!r);
    if (done.length === 0) return;
    let sent = 0;
    const offByPlatform = new Map<string, number>();
    for (const r of done) {
      sent += r.sent;
      for (const userId of r.noDevice) logParentSkip(event, 'no_device', { companyId, userId });
      for (const p of r.providerOff) offByPlatform.set(p.platform, (offByPlatform.get(p.platform) ?? 0) + 1);
    }
    for (const [platform, count] of Array.from(offByPlatform.entries())) {
      logParentSkip(event, 'provider_off', { companyId, platform, count });
    }
    console.log("Push sent", { event, companyId, sent });
  } catch {
    console.error("Push result log failed", { event });
  }
}

/** "Ava", "Ava and Leo", "Ava, Leo and 1 more". Duplicates removed, order kept. */
export function joinFirstNames(names: string[]): string {
  const unique = Array.from(new Set(names));
  if (unique.length <= 1) return unique[0] ?? '';
  if (unique.length === 2) return `${unique[0]} and ${unique[1]}`;
  return `${unique[0]}, ${unique[1]} and ${unique.length - 2} more`;
}

/** One target per parent, built from that parent's own children's first names. */
export function targetsPerParent(
  rows: Array<{ parentId: string; firstName: string }>,
  build: (names: string) => PushPayload,
): PushTarget[] {
  const byParent = new Map<string, string[]>();
  for (const r of rows) {
    const list = byParent.get(r.parentId);
    if (list) list.push(r.firstName);
    else byParent.set(r.parentId, [r.firstName]);
  }
  return Array.from(byParent.entries()).map(([userId, names]) => ({
    userId,
    payload: build(joinFirstNames(names)),
  }));
}

// Bus events (E1-E5): short-lived, bus_updates channel, data carries only type.
const busEventBase = { expiresInSec: 900, channelId: 'bus_updates' as const, sound: 'default' };

export function stopArrivalPayload(stopName: string | null | undefined, names: string, routeStopId: string): PushPayload {
  return {
    ...busEventBase,
    title: 'Bus arrived',
    body: `The bus is at ${stopName?.trim() || 'your stop'} for ${names}.`,
    data: { type: 'stop_arrival' },
    link: PUSH_LINKS.stop_arrival,
    collapseId: `stop-${routeStopId}`,
  };
}

export function schoolArrivalPayload(schoolName: string | null | undefined, names: string, schoolId: string): PushPayload {
  return {
    ...busEventBase,
    title: 'Bus arrived at school',
    body: `${names}'s bus has arrived at ${schoolName || 'school'}.`,
    data: { type: 'school_arrival' },
    link: PUSH_LINKS.school_arrival,
    collapseId: `school-arr-${schoolId}`,
  };
}

export function schoolDeparturePayload(schoolName: string | null | undefined, names: string, visitId: string): PushPayload {
  return {
    ...busEventBase,
    title: 'Bus on the way',
    body: `${names}'s bus has left ${schoolName || 'school'}.`,
    data: { type: 'school_departure' },
    link: PUSH_LINKS.school_departure,
    collapseId: `school-dep-${visitId}`,
  };
}

export function boardedPayload(names: string, studentId: string): PushPayload {
  return {
    ...busEventBase,
    title: 'On the bus',
    body: `${names} is on the bus.`,
    data: { type: 'boarded' },
    link: PUSH_LINKS.boarded,
    collapseId: `board-${studentId}`,
  };
}

export function droppedOffPayload(names: string, studentId: string): PushPayload {
  return {
    ...busEventBase,
    title: 'Dropped off',
    body: `${names} has been dropped off.`,
    data: { type: 'dropped_off' },
    link: PUSH_LINKS.dropped_off,
    collapseId: `drop-${studentId}`,
  };
}

/** Never the message text. */
export function messagePayload(senderName: string, senderId: string): PushPayload {
  return {
    title: 'New message',
    body: `${senderName} sent you a message`,
    category: 'MESSAGE',
    channelId: 'messages',
    data: { type: 'message', senderId },
    link: PUSH_LINKS.message,
  };
}

/** Same shape as pushService's alert payload; data is exactly { type: 'alert' }. */
export function alertPayload(title: string, message: string, adminType: string): PushPayload {
  let category = 'ALERT';
  if (adminType === 'emergency') category = 'EMERGENCY';
  if (adminType === 'delay') category = 'DELAY';
  return { title, body: message, sound: 'default', category, channelId: 'bus_updates', data: { type: 'alert' }, link: PUSH_LINKS.alert };
}

// Q359: "Mon, Dec 22" for one day, "Mon, Dec 22 to Fri, Jan 2" for a range.
// Dates are company-local 'YYYY-MM-DD' strings; formatting them at UTC
// midnight in UTC means the label never shifts a day.
function routeSkipDay(d: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
    .format(new Date(`${d}T00:00:00Z`));
}
export function routeSkipDateLabel(start: string, end: string): string {
  return start === end ? routeSkipDay(start) : `${routeSkipDay(start)} to ${routeSkipDay(end)}`;
}

/** Notice + push text for a new skip: "No bus on Route 5 on Mon, Dec 22." (+ " reason"). */
export function routeSkipNoticeText(routeName: string, start: string, end: string, reason?: string | null): { title: string; body: string } {
  const when = start === end ? `on ${routeSkipDateLabel(start, end)}` : `from ${routeSkipDay(start)} to ${routeSkipDay(end)}`;
  const tail = reason ? ` ${reason}` : '';
  return { title: 'No bus service', body: `No bus on ${routeName} ${when}.${tail}` };
}

/** Notice + push text when a current or upcoming skip is cancelled. */
export function routeSkipCancelNoticeText(routeName: string, start: string, end: string): { title: string; body: string } {
  return {
    title: 'Bus service is back on',
    body: `${routeName} is running again on the dates that were cancelled (${routeSkipDateLabel(start, end)}).`,
  };
}

/** Same shape as alertPayload; data is exactly { type: 'alert' }. */
export function routeSkipPayload(title: string, body: string): PushPayload {
  return { title, body, sound: 'default', category: 'ALERT', channelId: 'bus_updates', data: { type: 'alert' }, link: PUSH_LINKS.route_skip };
}

/** The cancel push: same shape, data exactly { type: 'alert' }. */
export function routeSkipCancelPayload(title: string, body: string): PushPayload {
  return { title, body, sound: 'default', category: 'ALERT', channelId: 'bus_updates', data: { type: 'alert' }, link: PUSH_LINKS.route_skip_cancel };
}

// Q385s: a parent never sees a silent bus as moving. An on_route bus whose
// lastUpdated is more than STALE_BUS_MS old (or missing) is shown as idle with
// no speed. Response only: the stored row is never changed, and every other
// status (maintenance, emergency, inactive, idle) is passed through as it is.
export const STALE_BUS_MS = 2 * 60 * 1000;

export function staleBusView<S extends string | null, P extends string | null>(
  bus: { status: S; speed: P; lastUpdated: Date | null },
  now: number = Date.now(),
): { status: S | 'idle'; speed: P | null } {
  if (bus.status !== 'on_route') return { status: bus.status, speed: bus.speed };
  const age = bus.lastUpdated ? now - bus.lastUpdated.getTime() : Infinity;
  if (age > STALE_BUS_MS) return { status: 'idle', speed: null };
  return { status: bus.status, speed: bus.speed };
}

// Q387: one ids-only line when a parent alert is skipped, so a missed alert
// can be traced. Never names, emails, message text, tokens or coordinates.
export type ParentSkipEvent = 'E1' | 'E2' | 'E3' | 'E4' | 'E5' | 'route_alert' | 'BT';
export type ParentSkipReason =
  | 'not_on_duty'
  | 'no_route'
  | 'student_not_on_route'
  | 'no_stop'
  | 'school_mismatch'
  | 'not_parent'
  | 'portal_off'
  | 'no_recipients'
  | 'already_sent'
  // Q391c: push-level skips (pushToRecipients' event names, e.g. 'boarded').
  | 'no_device'
  | 'provider_off';
export interface ParentSkipIds {
  companyId?: string | null;
  routeId?: string | null;
  studentId?: string | null;
  busId?: string | null;
  // Q391c: push-level skips only.
  userId?: string;
  platform?: string;
  // Q387b: the calling driver's own id, on driver refusals.
  driverId?: string | null;
  // Q391d: provider_off, how many recipients (a number, not an id).
  count?: number;
}

// Q387b: some ids come straight from a driver's request body (E1 routeId,
// E4/E5 studentId) with no length limit. Every logged id goes through here:
// a string, no control characters, at most 64 characters; empty → null.
export const SKIP_LOG_ID_MAX = 64;
function cleanLogId(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, SKIP_LOG_ID_MAX);
  return s.length > 0 ? s : null;
}

// Once per (event, reason, company, studentId or routeId) per company day:
// E1 can repeat every few seconds. Capped; cleared when full.
export const PARENT_SKIP_LOG_CAP = 5000;
const parentSkipSeen = new Set<string>();

/** Test hook: forget what was logged. */
export function resetParentSkipLog(): void {
  parentSkipSeen.clear();
}

/** Test hook: how many keys are held. */
export function parentSkipLogSize(): number {
  return parentSkipSeen.size;
}

function localDate(timezone: string, now: Date): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function logParentSkip(
  // Q391c: also a pushToRecipients event name ('boarded', 'message', …).
  event: ParentSkipEvent | PushEventName,
  reason: ParentSkipReason,
  ids: ParentSkipIds,
  timezone: string = 'UTC',
  now: Date = new Date(),
): void {
  // Q387b: the key and the line use the cleaned ids only.
  const c = {
    companyId: cleanLogId(ids.companyId),
    routeId: cleanLogId(ids.routeId),
    studentId: cleanLogId(ids.studentId),
    busId: cleanLogId(ids.busId),
    userId: cleanLogId(ids.userId),
    platform: cleanLogId(ids.platform),
    driverId: cleanLogId(ids.driverId),
  };
  // Q391d: a provider_off line has no user: its subject is the platform.
  const subject = c.studentId ?? c.routeId
    ?? (c.userId ? `${c.userId}|${c.platform ?? ''}` : c.platform ? `|${c.platform}` : '');
  // Q387b: the company's local day (the tz the caller passes; UTC only when none).
  const day = localDate(timezone || 'UTC', now);
  // Q391d: provider_off is once per company, platform and day, whatever the event.
  const keyEvent = reason === 'provider_off' ? '' : event;
  const key = `${keyEvent}|${reason}|${c.companyId ?? ''}|${subject}|${c.driverId ?? ''}|${day}`;
  if (parentSkipSeen.has(key)) return;
  if (parentSkipSeen.size >= PARENT_SKIP_LOG_CAP) parentSkipSeen.clear();
  parentSkipSeen.add(key);
  // Q391d: push-level skips can be drivers too, so they say "Push skipped".
  const label = reason === 'no_device' || reason === 'provider_off' ? "Push skipped" : "Parent alert skipped";
  console.log(label, {
    event,
    reason,
    companyId: c.companyId,
    routeId: c.routeId,
    studentId: c.studentId,
    busId: c.busId,
    ...(c.userId ? { userId: c.userId } : {}),
    ...(c.platform ? { platform: c.platform } : {}),
    ...(c.driverId ? { driverId: c.driverId } : {}),
    ...(typeof ids.count === 'number' ? { count: ids.count } : {}),
  });
}
