// Q328: GET /api/admin/parents answers 403 for a master admin with no school
// open; the default query function turns that into `null`, and a `= []`
// default only covers `undefined`, so `parents.length` crashed the page.
// The Parents tab now reads the data through toParentList and shows a note
// for a non-array answer. The suite renders no pages: helper tests plus a
// source pin.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { toParentList, type ParentAccount } from '../client/src/lib/parentList';

const component = readFileSync(resolve(__dirname, '..', 'client/src/components/admin/ParentAccounts.tsx'), 'utf8');

const row: ParentAccount = {
  id: 'p1', firstName: 'Pat', lastName: 'Seed', email: 'p1@sbt.test', linkedChildren: 1, otherSchool: false,
};

describe('Q328 toParentList', () => {
  it('null and undefined (and any non-array) → null', () => {
    expect(toParentList(null)).toBeNull();
    expect(toParentList(undefined)).toBeNull();
    expect(toParentList({ message: 'Open a school to see its parents' })).toBeNull();
  });

  it('an array is returned as it is', () => {
    expect(toParentList([])).toEqual([]);
    expect(toParentList([row])).toEqual([row]);
  });
});

describe('Q328 ParentAccounts never reads .length / .map on raw query data', () => {
  it('no `data: x = []` default on any query in the component (red if `data: parents = []` comes back)', () => {
    expect(component).not.toMatch(/data:\s*\w+\s*=\s*\[\]/);
  });

  it('the list is read through toParentList, and null is handled before .length / .map', () => {
    expect(component).toMatch(/const parents = toParentList\(data\);/);
    const nullCheck = component.indexOf('parents === null');
    expect(nullCheck).toBeGreaterThan(-1);
    for (const use of ['parents.length', 'parents.map(']) {
      const at = component.indexOf(use);
      expect(at, use).toBeGreaterThan(nullCheck);
    }
  });

  it('a null list shows "Open a school to see its parents." (red if the note is removed)', () => {
    const nullBranch = component.slice(component.indexOf('parents === null'), component.indexOf('parents.length'));
    expect(nullBranch).toContain('Open a school to see its parents.');
  });
});
