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
