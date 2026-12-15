import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { HELP_ARTICLES, articlesFor, type HelpBlock } from '../client/src/lib/helpArticles';

// Q370: the Help area. helpArticles.ts is pure data and is imported directly;
// the .tsx files can't be imported here (no JSX transform, no jsdom), so
// those checks scan the source.
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const ADMIN = read('client/src/pages/admin-dashboard.tsx');
const DRIVER = read('client/src/pages/driver-dashboard.tsx');
const PARENT = read('client/src/pages/parent-dashboard.tsx');
const HELP_CENTER = read('client/src/components/shared/HelpCenter.tsx');
const ARTICLES_SRC = read('client/src/lib/helpArticles.ts');
const SUPPORT_SRC = read('client/src/lib/support.ts');

const blockText = (b: HelpBlock) =>
  b.kind === 'p' ? b.parts.map((s) => s.text).join('') : b.items.map((it) => it.map((s) => s.text).join('')).join('\n');

// Q370b: every article's full body as plain text (bold markers and list
// numbers / bullets removed; one line per paragraph or list item), from the
// approved help-q370-articles-final-v2.md. A reworded article turns this red.
const EXPECTED_BODIES: Record<string, string> = {
  A1: "Open the Getting Started tab. It lists the steps in order (time zone, homebase, schools, bus, route, route schools, driver, students, a route and bus for each driver, link codes, and an optional test run) and ticks each one off as you finish it. Each step has a Go button that takes you to the right tab.",
  A2: "For a person who drives AND manages the school:\nOpen the Drivers tab and scroll to Team Members & Roles.\nOn that person's row, in Change Role, pick Driver + Admin.\nThey open the admin dashboard as usual and press Driver view to drive (and Admin view to come back).\nOnly an Administrator can do this, and you can't change your own role. A Driver + Admin uses one staff seat on your plan. New staff are invited as Driver or Administrator; set Driver + Admin afterwards here.",
  A4: "Open Routes and press Edit on the route. Saved stops lists each stop in order with its address and time. Stops you type when you create a route are saved in the order shown. Picking a school fills a stop from that school and adds the school to the route.",
  A5: "This is normal. When a driver goes off duty the bus is released. The driver picks a bus again at check-in (Start Route from Homebase).",
  A6: "Open Notifications and keep Parent Alerts selected. Press Send Alert, choose a type, and write a title and a message. Pick the route under Affected Route (optional); leaving it on All routes sends it to every family in the school. Press Send Alert. Parents get it in the app and as a push, if your parent portal is on.",
  A7: "On Students & Schools, press Link code on the student's row. In Parent Linking, press Generate Code and copy it. Send each family only its own child's code, privately (never in a group message). If a code leaks, press Regenerate Code (Revokes Old).",
  D1: "Set your password from the invite email your school sent you.\nInstall School Bus Tracker on your phone and sign in.\nWhen the app asks, allow Notifications, and allow Location when you start your first route. Without Location, parents can't see the bus.",
  D2: "Press Start Route from Homebase.\nIn Driver Check-In, pick your own name under Select Driver Profile, then the route your school gave you, your bus and the gas level, and answer the two cleanliness questions.\nPress Complete Check-In & Go On Duty. Your stops and students appear.\nIf the route you pick belongs to another driver, the app asks before you take it over. Press Take over route only if your school asked you to cover it; otherwise press Cancel and pick your own route.",
  D3: "Students tab: tap a student's card or press Present when they board (parents are told). Press Absent if they don't ride (parents aren't sent an alert). Press Off the bus when you drop them off (parents are told).\nRoutes tab: press Mark Arrival and Mark Departure at each school (parents of that school's children are told). For each stop press Arrived (parents whose child uses that stop are told); the stop then leaves the list. Navigate opens maps.",
  D4: "Press Arrived at Homebase, then End Shift. The Shift Complete box shows your shift times and counts.",
  D5: "That's normal while you're off duty. You pick your bus at check-in (Start Route from Homebase).",
  P1: "Your school sends you a link code for your child (it looks like TNT-XXXXXXXX). Sign in to the app. In Link to Your Child, enter the code under Link Code and press Link Account. Each child has its own code.",
  P2: "When your child boards, when the bus arrives at and leaves school, when your child is dropped off, and when the bus arrives at your child's stop (if your child has a stop set). Your school may also send route alerts, for example a no-pickup day. Allow notifications when the app asks. If your child won't ride, you can report it under Quick Actions.",
  P3: "Live Bus Tracking shows the bus while the driver is on duty with a bus. Otherwise it shows \"No bus assigned\".",
  P4: "Scroll to Messages, press New Message and pick your child's driver. Messaging is on only if your school has the parent portal turned on.",
};

describe('Q370 help articles', () => {
  it('the ids and titles per role, in order: 15 articles, no A3 (red if an article is dropped, added or retitled)', () => {
    const list = (role: 'admin' | 'driver' | 'parent') => articlesFor(role).map((a) => `${a.id}. ${a.title}`);
    expect(list('admin')).toEqual([
      'A1. Getting your school set up',
      'A2. Making someone a Driver + Admin',
      'A4. Seeing a route\'s stops',
      'A5. "No bus assigned" on a driver who is off duty',
      'A6. Sending a route alert (for example, no pickup today)',
      'A7. Link codes for families',
    ]);
    expect(list('driver')).toEqual([
      'D1. Before your first route',
      'D2. Starting a route',
      'D3. During the route',
      'D4. Ending your shift',
      'D5. The app says "No bus assigned"',
    ]);
    expect(list('parent')).toEqual([
      'P1. Linking to your child',
      'P2. Notifications you\'ll get',
      'P3. Seeing the bus',
      'P4. Messaging the driver',
    ]);
    expect(HELP_ARTICLES).toHaveLength(15);
    expect(HELP_ARTICLES.some((a) => a.id === 'A3')).toBe(false);
  });

  it('every article body is non-empty, and bold parts are kept as segments (red if a body is emptied)', () => {
    for (const a of HELP_ARTICLES) {
      expect(a.body.length, a.id).toBeGreaterThan(0);
      expect(a.body.map(blockText).join('').trim().length, a.id).toBeGreaterThan(0);
      // No leftover markdown bold markers: bold is a segment flag.
      expect(a.body.map(blockText).join(''), a.id).not.toContain('**');
    }
    // A sample bold part, as approved: A1's Go button.
    const a1 = HELP_ARTICLES.find((a) => a.id === 'A1')!;
    const first = a1.body[0];
    expect(first.kind).toBe('p');
    if (first.kind === 'p') expect(first.parts).toContainEqual({ text: 'Go', bold: true });
  });

  it('Q370b: every article body matches the approved v2 text word for word (red if any article is reworded)', () => {
    expect(Object.keys(EXPECTED_BODIES)).toEqual(HELP_ARTICLES.map((a) => a.id));
    for (const a of HELP_ARTICLES) {
      expect(a.body.map(blockText).join('\n'), a.id).toBe(EXPECTED_BODIES[a.id]);
    }
    // The v2 changes: D4 drops the store-update clause, A4 is one paragraph.
    expect(EXPECTED_BODIES.D4).not.toContain('store update');
    const a4 = HELP_ARTICLES.find((a) => a.id === 'A4')!;
    expect(a4.body).toHaveLength(1);
  });
});

describe('Q370 where Help sits', () => {
  it('admin has the help tab right after getting-started; driver has a help tab; parent renders HelpCenter role="parent" after Messages (red if the admin Help tab moves before Getting Started)', () => {
    const gs = ADMIN.indexOf('<TabsTrigger value="getting-started">Getting Started</TabsTrigger>}');
    expect(gs).toBeGreaterThan(-1);
    const afterGs = ADMIN.slice(gs).split('\n')[1].trim();
    expect(afterGs).toBe('<TabsTrigger value="help">Help</TabsTrigger>');
    expect(ADMIN.match(/<TabsTrigger value="help">/g)).toHaveLength(1);
    expect(ADMIN).toMatch(/<TabsContent value="help">\s*<HelpCenter role="admin" \/>\s*<\/TabsContent>/);
    // Not gated: shown to every admin role, an unscoped master included.
    expect(ADMIN.slice(gs).split('\n')[1]).not.toMatch(/&&/);

    expect(DRIVER).toMatch(/<TabsTrigger value="help" className="shrink-0">Help<\/TabsTrigger>\s*<\/TabsList>/);
    expect(DRIVER).toMatch(/<TabsContent value="help">\s*<HelpCenter role="driver" \/>\s*<\/TabsContent>/);

    const messagesAt = PARENT.indexOf('<MessagingPortal currentUserId={user.id} userRole="parent" />');
    const helpAt = PARENT.indexOf('<HelpCenter role="parent" />');
    expect(messagesAt).toBeGreaterThan(-1);
    expect(helpAt).toBeGreaterThan(messagesAt);
  });
});

describe('Q370 contact support and safety', () => {
  it('HelpCenter uses SUPPORT_EMAIL, and no file in this change contains the literal address (red if the address is typed in HelpCenter.tsx)', () => {
    expect(HELP_CENTER).toMatch(/import \{ SUPPORT_EMAIL \} from "@\/lib\/support";/);
    expect(HELP_CENTER).toContain('href={`mailto:${SUPPORT_EMAIL}`}');
    expect(HELP_CENTER).toMatch(/<Link href="\/support"[^>]*>\s*More questions\s*<\/Link>/);
    const address = SUPPORT_SRC.match(/SUPPORT_EMAIL = "([^"]+)"/)![1];
    expect(address).toContain('@');
    for (const [name, src] of Object.entries({ HELP_CENTER, ARTICLES_SRC, ADMIN, DRIVER, PARENT })) {
      expect(src.includes(address), name).toBe(false);
    }
  });

  it('no dangerouslySetInnerHTML and no queries in the new files (red if HTML injection or a fetch is added)', () => {
    for (const src of [HELP_CENTER, ARTICLES_SRC]) {
      expect(src).not.toContain('dangerouslySetInnerHTML');
      expect(src).not.toMatch(/useQuery|apiRequest|fetch\(/);
    }
  });
});
