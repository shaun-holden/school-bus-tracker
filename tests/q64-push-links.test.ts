// Q64: a web push tap opens the screen for its alert type. Each payload
// builder in server/pushEvents.ts sets a FIXED link from PUSH_LINKS (typed as
// PushLink, Q411). How fcmMessage() puts it in webpush.fcmOptions.link, the
// "/" fallback and the unchanged native parts are tested through the public
// send path in tests/push-service.test.ts (Q411).
// Unit test, no DB: storage is mocked.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../server/storage', () => ({ storage: {} }));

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
import type { PushPayload } from '../server/pushService';

const ALLOWED = ['/parent', '/parent/notifications', '/'];
const ALL_EVENTS: PushEventName[] = [
  'alert', 'boarded', 'dropped_off', 'message', 'route_skip', 'route_skip_cancel', 'school_arrival', 'school_departure', 'stop_arrival',
];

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

describe('Q64 payload builders set the link per alert type', () => {
  it('parent bus events link to /parent (red if boarded goes elsewhere)', () => {
    expect(stopArrivalPayload('Oak St', NAME, ID).link).toBe('/parent');
    expect(schoolArrivalPayload('Elm School', NAME, ID).link).toBe('/parent');
    expect(schoolDeparturePayload('Elm School', NAME, ID).link).toBe('/parent');
    expect(boardedPayload(NAME, ID).link).toBe('/parent');
    expect(droppedOffPayload(NAME, ID).link).toBe('/parent');
  });

  it('alert, route_skip and route_skip_cancel link to /parent/notifications', () => {
    expect(alertPayload('Delay', 'Bus 5 is late', 'delay').link).toBe('/parent/notifications');
    expect(routeSkipPayload('No bus service', 'No bus on Route 5.').link).toBe('/parent/notifications');
    expect(routeSkipCancelPayload('Bus service is back on', 'Route 5 is running again.').link).toBe('/parent/notifications');
  });

  it('message links to / for every role', () => {
    expect(messagePayload(NAME, ID).link).toBe('/');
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
      const l = p.link ?? '';
      expect(ALLOWED, l).toContain(l);
      expect(l).not.toContain(NAME);
      expect(l).not.toContain(ID);
    }
  });
});
