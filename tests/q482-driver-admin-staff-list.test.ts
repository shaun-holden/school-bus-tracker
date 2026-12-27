// Q482 (DUP-15): the Team Members card for a Driver + Admin.
//  - The /api/company-users query runs for admin, master_admin AND driver_admin.
//  - teamRoleChoices (the code between the Q482-choices markers in the page,
//    compiled with esbuild and run here): admin / master get all four choices;
//    a Driver + Admin gets Parent and Driver for a Parent or Driver member, and
//    no dropdown (null) for an Administrator or Driver + Admin member.
//  - The card uses it: the "Only an administrator can change this" text, and
//    the dropdown items come from it (no fixed Administrator item left).
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { transformSync } from 'esbuild';

const DASH = fs.readFileSync(path.join(__dirname, '..', 'client/src/pages/admin-dashboard.tsx'), 'utf8');

type Choice = { value: string; label: string };
type ChoicesFn = (caller: string | null | undefined, member: string | null | undefined) => Choice[] | null;

function loadChoices(): ChoicesFn {
  const start = DASH.indexOf('// Q482-choices-start');
  const end = DASH.indexOf('// Q482-choices-end');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const js = transformSync(DASH.slice(start, end), { loader: 'ts', format: 'cjs' }).code;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function(`${js}\nreturn teamRoleChoices;`)() as ChoicesFn;
}

const choices = loadChoices();
const values = (c: Choice[] | null) => (c === null ? null : c.map((x) => x.value));
const ALL = ['parent', 'driver', 'admin', 'driver_admin'];

describe('Q482 the team list loads for a Driver + Admin', () => {
  it('the /api/company-users query runs for admin, master_admin and driver_admin (red if driver_admin is taken out)', () => {
    const at = DASH.indexOf('queryKey: ["/api/company-users"],');
    expect(at).toBeGreaterThan(-1);
    const enabled = DASH.slice(at, at + 400).match(/enabled: ([^\n]+),/);
    expect(enabled).not.toBeNull();
    for (const role of ['admin', 'master_admin', 'driver_admin']) {
      expect(enabled![1]).toContain(`user?.role === '${role}'`);
    }
  });
});

describe('Q482 the role choices match what the server accepts', () => {
  it.each([
    ['admin', 'parent', ALL],
    ['admin', 'driver', ALL],
    ['admin', 'admin', ALL],
    ['admin', 'driver_admin', ALL],
    ['master_admin', 'parent', ALL],
    ['master_admin', 'driver_admin', ALL],
  ] as const)('caller %s, member %s: all four', (caller, member, want) => {
    expect(values(choices(caller, member))).toEqual(want);
  });

  it.each([
    ['parent', ['parent', 'driver']],
    ['driver', ['parent', 'driver']],
  ] as const)('caller driver_admin, member %s: only Parent and Driver (red if Administrator is offered)', (member, want) => {
    expect(values(choices('driver_admin', member))).toEqual(want);
  });

  it.each(['admin', 'driver_admin'])('caller driver_admin, member %s: no dropdown', (member) => {
    expect(choices('driver_admin', member)).toBeNull();
  });

  it('the labels are the ones the card showed before', () => {
    expect(choices('admin', 'parent')!.map((c) => c.label)).toEqual(['Parent', 'Driver', 'Administrator', 'Driver + Admin']);
  });
});

describe('Q482 the card uses the choices', () => {
  it('shows "Only an administrator can change this" when there are no choices', () => {
    expect(DASH).toMatch(/teamRoleChoices\(user\?\.role, member\.role\) === null \? \(/);
    expect(DASH).toContain('Only an administrator can change this');
  });

  it('the dropdown items come from teamRoleChoices; no fixed role items are left in the card', () => {
    expect(DASH).toMatch(/\(teamRoleChoices\(user\?\.role, member\.role\) \?\? \[\]\)\.map\(\(choice\) => \(/);
    const card = DASH.slice(DASH.indexOf('Team Members & Roles'), DASH.indexOf('No team members found.'));
    expect(card.length).toBeGreaterThan(0);
    expect(card).not.toMatch(/<SelectItem value="(parent|driver|admin|driver_admin)">/);
  });

  it('the master and own-row rules stay ahead of it', () => {
    const card = DASH.slice(DASH.indexOf('Team Members & Roles'));
    const protectedAt = card.indexOf('Protected');
    const ownAt = card.indexOf("You can't change your own role");
    const onlyAt = card.indexOf('Only an administrator can change this');
    expect(protectedAt).toBeGreaterThan(-1);
    expect(ownAt).toBeGreaterThan(protectedAt);
    expect(onlyAt).toBeGreaterThan(ownAt);
  });
});
