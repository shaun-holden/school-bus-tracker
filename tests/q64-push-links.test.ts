// Q64: a web push tap opens the screen for its alert type. Each payload
// builder in server/pushEvents.ts sets a FIXED link from PUSH_LINKS, and
// pushService's fcmMessage() puts it in webpush.fcmOptions.link ("/" when a
// payload has none). The native (APNs / Android) parts are unchanged.
// Unit test, no DB: storage and firebase-admin are mocked.
import { describe, it, expect, vi } from 'vitest';
import type { messaging } from 'firebase-admin';

vi.mock('../server/storage', () => ({ storage: {} }));
vi.mock('firebase-admin', () => {
  const mod = {
    apps: [] as unknown[],
    initializeApp: vi.fn(),
    credential: { cert: vi.fn((x: unknown) => x) },
    messaging: () => ({ sendEach: vi.fn() }),
  };
  return { default: mod, ...mod };
});

import {
  PUSH_LINKS,
  type PushEventName,
  stopArrivalPayload,
  schoolArrivalPayload,
  schoolDeparturePayload,
  boardedPayload,
  droppedOffPayload,
  messagePayload,
  alertPayload,
  routeSkipPayload,
  routeSkipCancelPayload,
} from '../server/pushEvents';
import { pushService, type PushPayload } from '../server/pushService';

const ALLOWED = ['/parent', '/parent/notifications', '/'];
const ALL_EVENTS: PushEventName[] = [
  'alert', 'boarded', 'dropped_off', 'message', 'route_skip', 'route_skip_cancel', 'school_arrival', 'school_departure', 'stop_arrival',
];

// fcmMessage is private; call it through a typed view of the instance.
type FcmView = { fcmMessage(token: string, payload: PushPayload): messaging.TokenMessage };
const fcm = (payload: PushPayload): messaging.TokenMessage =>
  (pushService as unknown as FcmView).fcmMessage('fcm-token-example', payload);
const link = (payload: PushPayload): string | undefined => fcm(payload).webpush?.fcmOptions?.link;

// Synthetic input that must never reach a link.
const NAME = 'Ava';
const ID = 'id-0000-q64';

describe('Q64 PUSH_LINKS', () => {
  it('every PushEventName has a path, and each is one of the three allowed fixed paths (red if an entry is removed)', () => {
    expect(Object.keys(PUSH_LINKS).sort()).toEqual([...ALL_EVENTS].sort());
    for (const event of ALL_EVENTS) {
      expect(PUSH_LINKS[event], event).toMatch(/^\//);
      expect(ALLOWED, event).toContain(PUSH_LINKS[event]);
    }
  });

  it('the map is the agreed table: bus events → /parent, alerts and route skips → /parent/notifications, message → /', () => {
    expect(PUSH_LINKS).toEqual({
      stop_arrival: '/parent',
      school_arrival: '/parent',
      school_departure: '/parent',
      boarded: '/parent',
      dropped_off: '/parent',
      alert: '/parent/notifications',
      route_skip: '/parent/notifications',
      route_skip_cancel: '/parent/notifications',
      message: '/',
    });
  });
});

describe('Q64 fcmMessage webpush link per alert type', () => {
  it('parent bus events open /parent (red if fcmMessage ignores payload.link, or boarded goes elsewhere)', () => {
    expect(link(stopArrivalPayload('Oak St', NAME, ID))).toBe('/parent');
    expect(link(schoolArrivalPayload('Elm School', NAME, ID))).toBe('/parent');
    expect(link(schoolDeparturePayload('Elm School', NAME, ID))).toBe('/parent');
    expect(link(boardedPayload(NAME, ID))).toBe('/parent');
    expect(link(droppedOffPayload(NAME, ID))).toBe('/parent');
  });

  it('alert, route_skip and route_skip_cancel open /parent/notifications', () => {
    expect(link(alertPayload('Delay', 'Bus 5 is late', 'delay'))).toBe('/parent/notifications');
    expect(link(routeSkipPayload('No bus service', 'No bus on Route 5.'))).toBe('/parent/notifications');
    expect(link(routeSkipCancelPayload('Bus service is back on', 'Route 5 is running again.'))).toBe('/parent/notifications');
  });

  it('message opens / for every role, and a payload with no link opens /', () => {
    expect(link(messagePayload(NAME, ID))).toBe('/');
    expect(link({ title: 't', body: 'b' })).toBe('/');
  });

  it('the link is exactly the fixed path: never a name, id or body text from the input (red if a link is built from payload data)', () => {
    const built: PushPayload[] = [
      stopArrivalPayload(`${NAME} Stop`, NAME, ID),
      schoolArrivalPayload(`${NAME} School`, NAME, ID),
      schoolDeparturePayload(`${NAME} School`, NAME, ID),
      boardedPayload(NAME, ID),
      droppedOffPayload(NAME, ID),
      messagePayload(NAME, ID),
      alertPayload(`${NAME} title`, `${NAME} body ${ID}`, 'emergency'),
      routeSkipPayload(`${NAME} title`, `${NAME} body ${ID}`),
      routeSkipCancelPayload(`${NAME} title`, `${NAME} body ${ID}`),
    ];
    for (const p of built) {
      const l = link(p) ?? '';
      expect(ALLOWED, l).toContain(l);
      expect(l).not.toContain(NAME);
      expect(l).not.toContain(ID);
      expect(p.link === undefined || ALLOWED.includes(p.link)).toBe(true);
    }
  });
});

describe('Q64 native parts unchanged', () => {
  it('a boarded message: token, notification, data and android are exactly what they were before Q64; only webpush.fcmOptions.link changed', () => {
    const msg = fcm(boardedPayload(NAME, ID));
    expect(msg).toEqual({
      token: 'fcm-token-example',
      notification: { title: 'On the bus', body: `${NAME} is on the bus.` },
      data: { type: 'boarded' },
      webpush: {
        notification: { title: 'On the bus', body: `${NAME} is on the bus.`, icon: '/icon-192.png', badge: '/icon-192.png' },
        fcmOptions: { link: '/parent' },
      },
      android: {
        priority: 'high',
        notification: { channelId: 'bus_updates', icon: 'ic_stat_notify', color: '#1e40af', sound: 'default', tag: `board-${ID}` },
        ttl: 900_000,
      },
    });
    // The link is not a data field, so APNs (which sends payload.data) and
    // the FCM data block never carry it.
    expect(Object.keys(msg.data ?? {})).toEqual(['type']);
  });
});
