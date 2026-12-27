import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// Source scan of fastlane/Fastfile and fastlane/guards.rb: both store lanes
// must refuse a bundle that points at staging (Q26/Q27). Q407 moved the two
// checks and STAGING_PATTERN into guards.rb (the Fastfile loads it with
// require_relative); the lane-order checks still read the Fastfile (Q407c).
// Ruby comment lines are stripped first, so a commented-out line does not
// count as present.

const stripComments = (text: string): string =>
  text
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');

const FASTFILE_PATH = path.resolve(__dirname, '..', 'fastlane', 'Fastfile');
const GUARDS_PATH = path.resolve(__dirname, '..', 'fastlane', 'guards.rb');
const CI_PATH = path.resolve(__dirname, '..', '.github', 'workflows', 'ci.yml');
const code = stripComments(fs.readFileSync(FASTFILE_PATH, 'utf8'));
const guards = stripComments(fs.readFileSync(GUARDS_PATH, 'utf8'));

const IOS_MARKER = 'platform :ios do';
const ANDROID_MARKER = 'platform :android do';
const iosStart = code.indexOf(IOS_MARKER);
const androidStart = code.indexOf(ANDROID_MARKER);

const iosBlock = iosStart < androidStart ? code.slice(iosStart, androidStart) : code.slice(iosStart);
const androidBlock = androidStart > iosStart ? code.slice(androidStart) : code.slice(androidStart, iosStart);

const IOS_GUARD = 'ensure_not_staging!("ios/App/App/public", "ios")';
const ANDROID_ENV_GUARD = 'ensure_no_staging_env!("android")';
const ANDROID_BUNDLE_GUARD = 'ensure_not_staging!("android/app/src/main/assets/public", "android")';

// The body of a def in guards.rb (inside module SbtGuards, Q412), up to its own `end`.
function guardsBody(defStart: string): string {
  const start = guards.indexOf(defStart);
  if (start < 0) return '';
  const end = guards.indexOf('\n  end', start);
  return guards.slice(start, end < 0 ? undefined : end);
}

describe('Fastfile staging guard: structure', () => {
  it('has both platform blocks (red if a marker is renamed and the split below stops being meaningful)', () => {
    expect(iosStart).toBeGreaterThan(-1);
    expect(androidStart).toBeGreaterThan(-1);
  });

  it('the Fastfile loads guards.rb with require_relative "guards" before the first platform block — red if the line is removed or commented out', () => {
    const req = code.search(/^\s*require_relative\s+["']guards["']\s*$/m);
    expect(req, 'require_relative "guards" missing (non-comment)').toBeGreaterThan(-1);
    expect(req, 'require_relative "guards" must come before the first platform block').toBeLessThan(Math.min(iosStart, androidStart));
  });

  it('guards.rb defines ensure_not_staging! and ensure_no_staging_env! — red if either helper is removed', () => {
    expect(guards).toMatch(/^\s*def ensure_not_staging!\(bundle_rel, platform/m);
    expect(guards).toMatch(/^\s*def ensure_no_staging_env!\(platform\)/m);
  });

  it('Q412: the helpers live in module SbtGuards and the Fastfile calls each guard as SbtGuards.<name> — red if a guard is called bare', () => {
    expect(guards).toMatch(/^module SbtGuards\n\s*module_function$/m);
    const bare = /(?<!SbtGuards\.)\b(ensure_not_staging!|ensure_no_staging_env!|ensure_node_22!|require_env!|require_env_files!|ensure_java_home!)/;
    expect(code).not.toMatch(bare);
    expect(code.match(/SbtGuards\.\w+!/g) ?? []).toHaveLength(8);
  });

  // Q429: an endless def is `def name = …` (space before `=`) or `def name(args) = …`,
  // with args that may nest one level of brackets. A setter `def x=(v)` has no space
  // before `=`, and a default argument sits inside the brackets, so neither matches.
  const ENDLESS_DEF = /^[ \t]*def[ \t]+[\w.]+[!?]?(?:[ \t]+|\((?:[^()]|\([^()]*\))*\)[ \t]*)=(?![=~])/m;

  it('Q412: guards.rb has no endless def (it must run under Ruby 2.6) — red if one is added', () => {
    // Word-only name, so a default argument (version = node_version) isn't read as one.
    expect(guards).not.toMatch(ENDLESS_DEF);
  });

  it.each([
    ['def x = 1', true],
    ['def x =1', true],
    ['def x(a) =1', true],
    ['def x(a, (b, c)) = 1', true],
    ['  def self.x! = 1', true],
    ['def x=(v)', false],
    ['def x(a = 1)', false],
    ['def ensure_node_22!(version = node_version)', false],
    ['def ==(other)', false],
    ['def x(a)', false],
  ])('Q429: the endless-def pattern on %j flags it: %s', (line, flagged) => {
    expect(ENDLESS_DEF.test(line)).toBe(flagged);
  });

  it('Q412: CI runs the Ruby guard tests — red if the step is removed', () => {
    const ci = fs.readFileSync(CI_PATH, 'utf8');
    expect(ci).toMatch(/^\s*run: ruby fastlane\/test\/guards_test\.rb\s*$/m);
    expect(ci).toMatch(/^\s*uses: ruby\/setup-ruby@[0-9a-f]{40} # v1\./m);
  });

  it('ensure_not_staging! calls ensure_no_staging_env! and both fail via guard_ui.user_error! — red if the env check or the hard failure is dropped', () => {
    const body = guardsBody('def ensure_not_staging!');
    expect(body).toMatch(/ensure_no_staging_env!\(platform\)/);
    expect(body).toContain('guard_ui.user_error!');
    const envBody = guardsBody('def ensure_no_staging_env!');
    expect(envBody).toContain('guard_ui.user_error!');
  });

  it('STAGING_PATTERN in guards.rb covers school-bus-tracker-staging and .up.railway.app — red if either alternative is dropped', () => {
    const m = guards.match(/STAGING_PATTERN\s*=\s*\/(.+)\/\s*$/m);
    expect(m, 'STAGING_PATTERN regex literal not found in guards.rb').not.toBeNull();
    const re = new RegExp(m![1]);
    expect(re.test('https://school-bus-tracker-staging.up.railway.app')).toBe(true);
    expect(re.test('school-bus-tracker-staging')).toBe(true);
    expect(re.test('https://anything.up.railway.app')).toBe(true);
    expect(re.test('https://www.schoolbustracker.org')).toBe(false);
  });
});

describe('Fastfile staging guard: iOS lane', () => {
  it('red if the iOS guard call is removed, commented out, or moved below build_app / upload_to_testflight', () => {
    const guard = iosBlock.indexOf(IOS_GUARD);
    const build = iosBlock.indexOf('build_app(');
    const upload = iosBlock.indexOf('upload_to_testflight(');
    expect(guard, 'iOS ensure_not_staging! call missing (non-comment)').toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(-1);
    expect(upload).toBeGreaterThan(-1);
    expect(guard, 'iOS guard must run before build_app(').toBeLessThan(build);
    expect(guard, 'iOS guard must run before upload_to_testflight(').toBeLessThan(upload);
  });
});

describe('Fastfile staging guard: Android lane', () => {
  it('red if the Android env guard is removed, commented out, or moved below npm run build', () => {
    const envGuard = androidBlock.indexOf(ANDROID_ENV_GUARD);
    const npmBuild = androidBlock.indexOf('npm run build');
    expect(envGuard, 'Android ensure_no_staging_env! call missing (non-comment)').toBeGreaterThan(-1);
    expect(npmBuild).toBeGreaterThan(-1);
    expect(envGuard, 'Android env guard must run before npm run build').toBeLessThan(npmBuild);
  });

  it('red if the Android bundle scan is removed, or moved above cap sync android or below gradle(', () => {
    const bundleGuard = androidBlock.indexOf(ANDROID_BUNDLE_GUARD);
    const sync = androidBlock.indexOf('cap sync android');
    const gradle = androidBlock.indexOf('gradle(');
    expect(bundleGuard, 'Android ensure_not_staging! call missing (non-comment)').toBeGreaterThan(-1);
    expect(sync).toBeGreaterThan(-1);
    expect(gradle).toBeGreaterThan(-1);
    expect(bundleGuard, 'Android bundle scan must run after cap sync android').toBeGreaterThan(sync);
    expect(bundleGuard, 'Android bundle scan must run before gradle(').toBeLessThan(gradle);
  });
});
