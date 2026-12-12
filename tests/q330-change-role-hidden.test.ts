// Q330: the app no longer offers an admin a way to change their own role.
// Source-level pins (the style of q328-parents-tab-null.test.ts).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const NAV = readFileSync(resolve(__dirname, '../client/src/components/shared/Navigation.tsx'), 'utf8');
const DASH = readFileSync(resolve(__dirname, '../client/src/pages/admin-dashboard.tsx'), 'utf8');

function teamTable(): string {
  const start = DASH.indexOf('Team Members & Roles');
  expect(start).toBeGreaterThan(-1);
  const end = DASH.indexOf('No team members found.', start);
  expect(end).toBeGreaterThan(start);
  return DASH.slice(start, end);
}

describe('Q330 no self role change in the app', () => {
  it('Navigation has no Change Role for admin (red if the button-change-role / -mobile entries come back)', () => {
    expect(NAV).not.toContain('Change Role');
    expect(NAV).not.toContain('button-change-role');
    expect(NAV).not.toContain("'/select-role'");
  });

  it("the team table's own row shows text, not a role select: the `member.id === user?.id` branch comes before the <Select>", () => {
    const table = teamTable();
    const own = table.indexOf('member.id === user?.id ?');
    const select = table.indexOf('<Select');
    expect(own).toBeGreaterThan(-1);
    expect(select).toBeGreaterThan(own);
    expect(table.slice(own, select)).toContain('data-testid="text-own-role"');
  });

  it("the change-role error toast shows the server's message through friendlyErrorText", () => {
    const start = DASH.indexOf('const changeRoleMutation = useMutation');
    expect(start).toBeGreaterThan(-1);
    const block = DASH.slice(start, DASH.indexOf('});', DASH.indexOf('onError', start)));
    expect(block).toContain('friendlyErrorText(error, "Failed to update role")');
  });
});
