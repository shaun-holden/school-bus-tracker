// Q296: the staging-only setup-link flag. STAGING_INVITE_LINKS is on only
// when it is exactly 'true' after a trim (the Q149 GPS_SIMULATOR_ENABLED
// rule), and a request to the live domain never gets a link. Pure unit tests
// on server/stagingInviteLinks.ts, plus source pins on the routes and the
// invite dialog.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LIVE_HOSTS,
  inviteLinkInReplyEnabled,
  isLiveHost,
  setupLinkForReply,
} from '../server/stagingInviteLinks';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const URL = 'https://staging.example.test/driver/password-setup?token=abc';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Q296 inviteLinkInReplyEnabled', () => {
  it('unset → false', () => {
    vi.stubEnv('STAGING_INVITE_LINKS', undefined);
    expect(inviteLinkInReplyEnabled()).toBe(false);
  });

  it.each(['', 'false', 'TRUE ', 'True', '1', 'yes', 'true1', 't rue'])('%j → false (red if any non-empty value turns it on)', (value) => {
    vi.stubEnv('STAGING_INVITE_LINKS', value);
    expect(inviteLinkInReplyEnabled()).toBe(false);
  });

  it.each(['true', ' true ', 'true\n'])('%j → true (the Q149 trim rule)', (value) => {
    vi.stubEnv('STAGING_INVITE_LINKS', value);
    expect(inviteLinkInReplyEnabled()).toBe(true);
  });
});

describe('Q296 isLiveHost', () => {
  it('the live hosts are exactly www.schoolbustracker.org and schoolbustracker.org', () => {
    expect([...LIVE_HOSTS]).toEqual(['www.schoolbustracker.org', 'schoolbustracker.org']);
  });

  it.each(['www.schoolbustracker.org', 'schoolbustracker.org', 'WWW.SchoolBusTracker.org', 'www.schoolbustracker.org:443', 'schoolbustracker.org.', ' www.schoolbustracker.org '])('%j → live', (host) => {
    expect(isLiveHost(host)).toBe(true);
  });

  it.each(['school-bus-tracker-staging.up.railway.app', '127.0.0.1:5001', 'localhost', 'evil-schoolbustracker.org', 'schoolbustracker.org.evil.example', '', null, undefined])('%j → not live', (host) => {
    expect(isLiveHost(host)).toBe(false);
  });
});

describe('Q296 setupLinkForReply', () => {
  it('flag off → {} (no setupLink key at all)', () => {
    vi.stubEnv('STAGING_INVITE_LINKS', '');
    const part = setupLinkForReply('school-bus-tracker-staging.up.railway.app', URL);
    expect(part).toEqual({});
    expect('setupLink' in part).toBe(false);
  });

  it('flag on + a staging host → { setupLink }', () => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    expect(setupLinkForReply('school-bus-tracker-staging.up.railway.app', URL)).toEqual({ setupLink: URL });
  });

  it.each(['www.schoolbustracker.org', 'schoolbustracker.org:443'])('flag on + the live host %j → {} (red if the live-host guard is dropped)', (host) => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    expect(setupLinkForReply(host, URL)).toEqual({});
  });

  it.each([undefined, null, '', '   '])('flag on + no Host (%j) → {} (fail closed)', (host) => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    expect(setupLinkForReply(host, URL)).toEqual({});
  });

  it('flag on + no URL (nothing was made) → {}', () => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    expect(setupLinkForReply('staging.example.test', null)).toEqual({});
  });
});

describe('Q296 source pins', () => {
  const routes = read('server/routes.ts');

  it('every buildPasswordSetupUrl call site replies through setupLinkForReply(req.get(\'host\'), …) (3 routes)', () => {
    // One definition plus three call sites.
    expect(routes.match(/buildPasswordSetupUrl\(token\)/g)).toHaveLength(3);
    expect(routes).toContain(`res.json({ ...driver, ...setupLinkForReply(req.get('host'), driverSetupUrl) });`);
    expect(routes).toContain(`res.json({ ...newEmployee, ...setupLinkForReply(req.get('host'), inviteSetupUrl) });`);
    expect(routes).toContain(`res.json({ message: "Invitation sent successfully", ...setupLinkForReply(req.get('host'), setupUrl) });`);
  });

  it('the link and its token are never logged', () => {
    for (const line of routes.split('\n')) {
      if (/console\.(log|warn|error|info)\(/.test(line)) {
        // The variables themselves (not the word "token" in a message).
        expect(line).not.toMatch(/setupUrl|SetupUrl|setupLink|buildPasswordSetupUrl|[(,]\s*token\s*[,)]|\$\{token\}/);
      }
    }
  });

  it('invite dialog: the setup-link box with its label, a read-only input and a Copy link button, shown only when the reply has setupLink', () => {
    const dash = read('client/src/pages/admin-dashboard.tsx');
    expect(dash).toMatch(/if \(typeof data\?\.setupLink === "string" && data\.setupLink\) \{\s*setInviteSetupLink\(data\.setupLink\);\s*return;\s*\}/);
    const at = dash.indexOf('{inviteSetupLink && (');
    expect(at).toBeGreaterThan(-1);
    const block = dash.slice(at, dash.indexOf('<Form {...inviteEmployeeForm}>', at));
    expect(block).toContain('Staging only: share this setup link');
    expect(block).toMatch(/<Input id="invite-setup-link-input" readOnly value=\{inviteSetupLink\}/);
    expect(block).toContain('navigator.clipboard.writeText(inviteSetupLink)');
    expect(block).toContain('Copy link');
    // The old toast stays for a reply without a link.
    expect(dash).toContain('description: "The employee has been added and an invitation email has been sent.",');
  });
});
