// Q476: every GitHub Actions `uses:` line in every workflow file stays pinned
// to a full 40-character commit with a version comment (Q443 pinned them; this
// holds all of them, not just setup-ruby), and the CI workflow says it needs
// only read access: a top-level `permissions:` block with `contents: read` and
// nothing else. Reads the files; no network.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const DIR = path.join(__dirname, '..', '.github', 'workflows');
const files = fs.readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).map((f) => path.join(DIR, f));

/** Every live (not commented-out) `uses:` line, with its file. */
const usesLines = files.flatMap((file) =>
  fs.readFileSync(file, 'utf8').split('\n')
    .filter((line) => /^\s*(-\s+)?uses:/.test(line))
    .map((line) => ({ file: path.basename(file), line: line.trim() })),
);

const PINNED = /^(-\s+)?uses:\s+[\w.-]+\/[\w./-]+@[0-9a-f]{40}\s+#\s+v\d+(\.\d+)*\s*$/;

/** The top-level `permissions:` block of a workflow: its indented lines, trimmed. */
function topLevelPermissions(src: string): string[] | null {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => /^permissions:\s*$/.test(l));
  if (start < 0) return null;
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s+\S/.test(l)) {
      if (!/^\s+#/.test(l)) out.push(l.trim());
    } else if (l.trim() === '') continue;
    else break;
  }
  return out;
}

describe('Q476 actions stay pinned', () => {
  it('finds the workflow files and at least 3 uses: lines (red if the reader stops finding them)', () => {
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(usesLines.length).toBeGreaterThanOrEqual(3);
  });

  it.each(usesLines.map((u) => [`${u.file}: ${u.line}`, u] as const))(
    '%s is pinned to a 40-character commit with a version comment (red if an action is unpinned, e.g. @v4)',
    (_name, u) => {
      expect(u.line).toMatch(PINNED);
    },
  );
});

describe('Q476 CI gets read-only access', () => {
  const ci = fs.readFileSync(path.join(DIR, 'ci.yml'), 'utf8');

  it('ci.yml has a top-level permissions block holding only contents: read (red if a write right is added)', () => {
    expect(topLevelPermissions(ci)).toEqual(['contents: read']);
  });

  it('no permissions anywhere in the workflow files grant write or write-all (red if one is added)', () => {
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      const live = src.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
      expect(live, path.basename(file)).not.toMatch(/:\s*write\b/);
      expect(live, path.basename(file)).not.toMatch(/write-all/);
    }
  });
});
