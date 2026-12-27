import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// Q490: on the office screen the blue bar scrolled away, because since
// Q393r2 <Navigation /> sits in a wrapper div exactly as tall as the bar, and
// a sticky element can only stick inside its parent. The wrapper now sticks
// itself; the main tab rows stick under it only where there is room (from
// 768 px wide AND 500 px high), with the top inset added. Reads the source as
// text. Each title names what turns it red.
const PAGES = path.resolve(__dirname, '../client/src/pages');
const ADMIN = fs.readFileSync(path.join(PAGES, 'admin-dashboard.tsx'), 'utf8');
const ROOM = '[@media(min-width:768px)_and_(min-height:500px)]';

const classesOf = (tag: string): string[] => (tag.match(/className="([^"]*)"/)?.[1] ?? '').split(/\s+/).filter(Boolean);

describe('Q490 the office top bar', () => {
  it('the wrapper round <Navigation /> is sticky top-0 z-50 and still print:hidden (red if sticky or print:hidden is taken off)', () => {
    const m = ADMIN.match(/<div className="([^"]*)">\s*<Navigation \/>\s*<\/div>/);
    expect(m, 'no wrapper round <Navigation />').not.toBeNull();
    const cls = (m?.[1] ?? '').split(/\s+/);
    for (const c of ['sticky', 'top-0', 'z-50', 'print:hidden']) expect(cls, c).toContain(c);
  });

  it('the main tab rows stick only from 768 px wide and 500 px high, right under the bar with the top inset (red if the height limit is taken out)', () => {
    const tags = ADMIN.match(/<TabsList\b[^>]*>/g) ?? [];
    const main = tags.find((t) => t.includes(':sticky'));
    expect(main, 'no sticky TabsList').toBeDefined();
    const cls = classesOf(main ?? '');
    expect(cls).toContain(`${ROOM}:sticky`);
    expect(cls).toContain(`${ROOM}:top-[calc(4rem+env(safe-area-inset-top))]`);
    // Nothing sticks it outside both limits: no bare or width-only sticky/top.
    const sticky = cls.filter((c) => /(^|:)sticky$/.test(c) || /(^|:)top-/.test(c));
    expect(sticky.every((c) => c.startsWith(`${ROOM}:`)), sticky.join(' ')).toBe(true);
  });

  it('no other page puts <Navigation /> alone in a wrapper that doesn\'t stick (red if a page copies the old wrapper)', () => {
    const offenders: string[] = [];
    for (const f of fs.readdirSync(PAGES).filter((n) => n.endsWith('.tsx'))) {
      const src = fs.readFileSync(path.join(PAGES, f), 'utf8');
      for (const m of src.matchAll(/<div\b([^>]*)>\s*<Navigation \/>\s*<\/div>/g)) {
        const cls = (m[1].match(/className="([^"]*)"/)?.[1] ?? '').split(/\s+/);
        if (!cls.includes('sticky')) offenders.push(`${f}: ${m[0].split('\n')[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
