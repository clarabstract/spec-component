import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commitRecords } from '../commit-records.mjs';

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

function write(dir, file, text) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}

function folder({ repo = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-records-'));
  if (repo) {
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'config', 'commit.gpgsign', 'false');
  }
  write(dir, 'spec/api.d.ts', 'export {};\n');
  write(dir, 'review/provenance.yaml', 'A:\n  origin: own\n');
  write(dir, 'review/attention.json', '{}\n');
  write(dir, 'review/answers.yaml', 'answers: []\n');
  write(dir, 'review/server.json', '{}\n');
  write(dir, 'findings/one.md', 'x\n');
  return dir;
}

test('commits the records and nothing else, and ignores the working files', () => {
  const dir = folder();
  write(dir, 'src/staged.ts', '1\n');
  git(dir, 'add', 'src/staged.ts');

  const result = commitRecords(dir);
  assert.equal(result.status, 'COMMITTED');
  assert.deepEqual(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(),
    ['.gitignore', 'review/attention.json', 'review/provenance.yaml']);
  // What was staged stays staged; the contract and the working files stay out.
  const status = git(dir, 'status', '--porcelain');
  assert.match(status, /^A  src\/staged\.ts$/m);
  assert.match(status, /^\?\? spec\/$/m);
  assert.doesNotMatch(status, /review|findings/);
});

test('a second run with nothing new changes nothing', () => {
  const dir = folder();
  commitRecords(dir);
  const head = git(dir, 'rev-parse', 'HEAD');
  assert.equal(commitRecords(dir).status, 'UNCHANGED');
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);

  write(dir, 'review/provenance.yaml', 'A:\n  origin: told\n');
  const again = commitRecords(dir, { message: 'Record a decision' });
  assert.equal(again.status, 'COMMITTED');
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'Record a decision');
  assert.equal(git(dir, 'show', '--name-only', '--format=', 'HEAD'), 'review/provenance.yaml');
});

test('says so when there is no repository', () => {
  const result = commitRecords(folder({ repo: false }));
  assert.equal(result.status, 'NO-HISTORY');
  assert.match(result.detail, /not in a git repository/);
});

test('a repository that ignores spec/ keeps the records out too', () => {
  const dir = folder();
  write(dir, '.gitignore', 'spec/\n');
  const result = commitRecords(dir);
  assert.equal(result.status, 'NO-HISTORY');
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), 'spec/\n');
  assert.throws(() => git(dir, 'rev-parse', 'HEAD'));
});

test('a record the repository ignores is reported, and its ignore file is left alone', () => {
  const dir = folder();
  write(dir, '.gitignore', 'review/attention.json\n');
  const result = commitRecords(dir);
  assert.equal(result.status, 'COMMITTED');
  assert.match(result.notes.join('\n'), /IGNORED review\/attention\.json/);
  assert.equal(git(dir, 'show', '--name-only', '--format=', 'HEAD'), 'review/provenance.yaml');
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), 'review/attention.json\n');
});

test("the person's own uncommitted .gitignore edits are not folded in", () => {
  const dir = folder();
  write(dir, '.gitignore', 'node_modules/\n');
  const result = commitRecords(dir);
  assert.equal(result.status, 'COMMITTED');
  assert.match(result.notes.join('\n'), /\.gitignore had uncommitted changes/);
  assert.deepEqual(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(),
    ['review/attention.json', 'review/provenance.yaml']);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^node_modules\/\n\n# Review working files/);
});

test('a tracked record that was deleted has its deletion committed', () => {
  const dir = folder();
  commitRecords(dir);
  fs.rmSync(path.join(dir, 'review/attention.json'));
  assert.equal(commitRecords(dir).status, 'COMMITTED');
  assert.equal(git(dir, 'status', '--porcelain', '--', 'review'), '');
  assert.equal(git(dir, 'ls-files', 'review'), 'review/provenance.yaml');
});

test('a tracked record under a directory ignore rule is still committed', () => {
  const dir = folder();
  commitRecords(dir);
  write(dir, '.gitignore', 'review/\n');
  git(dir, 'commit', '-q', '-m', 'Ignore review', '--', '.gitignore');
  write(dir, 'review/attention.json', '{"a":1}\n');
  assert.equal(commitRecords(dir).status, 'COMMITTED');
  assert.equal(git(dir, 'status', '--porcelain'), '?? spec/');
});

test('refuses, changing nothing, while a merge is in progress', () => {
  const dir = folder();
  write(dir, '.gitignore', 'node_modules/\n');
  git(dir, 'add', '.gitignore');
  git(dir, 'commit', '-q', '-m', 'Start');
  fs.writeFileSync(path.join(dir, '.git', 'MERGE_HEAD'), `${git(dir, 'rev-parse', 'HEAD')}\n`);
  assert.throws(() => commitRecords(dir), /in progress/);
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), 'node_modules/\n');
});

test('spec/* counts as keeping the contract out, even before spec/ exists', () => {
  const dir = folder();
  fs.rmSync(path.join(dir, 'spec'), { recursive: true });
  write(dir, '.gitignore', 'spec/*\n');
  assert.equal(commitRecords(dir).status, 'NO-HISTORY');
});

test('a decision on an open finding is in a file git never gets, and moves to the record once it is settled', () => {
  const dir = folder();
  const OPEN = 'review/findings-provenance.yaml';
  const entry = (id, what) => `finding:${id}:\n  origin: specialist\n  decision: ${what}\n`;
  const record = '# kept\nA:\n  origin: own # why\n';
  const at = (file) => path.join(dir, file);
  write(dir, 'review/provenance.yaml', record);
  write(dir, OPEN, `${entry('open', 'the token check is skipped')}# the hole is in auth.ts\n${entry('closed', 'refuse it')}`);
  // never ignored before the first run; then a plain `git add -A` leaves it out
  const first = commitRecords(dir, { settled: new Set(['closed']) });
  assert.deepEqual([first.status, first.notes], ['COMMITTED', ["MOVED finding:closed to review/provenance.yaml (it's fixed or moot)"]]);
  assert.equal(git(dir, 'show', 'HEAD:review/provenance.yaml'), `${record}${entry('closed', 'refuse it')}`.trim());
  git(dir, 'add', '-A');
  assert.doesNotMatch(git(dir, 'diff', '--cached', '--name-only'), /review\//);
  assert.doesNotMatch(git(dir, 'log', '-p'), /token check|auth\.ts/);
  assert.match(fs.readFileSync(at(OPEN), 'utf8'), /finding:open:/);
  assert.doesNotMatch(fs.readFileSync(at(OPEN), 'utf8'), /finding:closed/);
  assert.equal(commitRecords(dir, { settled: new Set(['closed']) }).status, 'UNCHANGED');
  // without being told which are settled, none are
  assert.deepEqual(commitRecords(dir).notes, []);
  assert.deepEqual(commitRecords(dir, { settled: new Set(['closed', 'open']) }).notes.length, 1);
  assert.equal(fs.existsSync(at(OPEN)), false);
  // found again and settled again: the later decision takes the earlier one's place
  write(dir, OPEN, entry('open', 'check the issuer too'));
  commitRecords(dir, { settled: new Set(['open']) });
  const kept = git(dir, 'show', 'HEAD:review/provenance.yaml');
  assert.match(kept, /check the issuer too/);
  assert.doesNotMatch(kept, /token check/);
  assert.match(kept, /^# kept\nA:\n {2}origin: own # why/);
});

test('a file of decisions that can\'t be read is left as it is, and one git would take is said', () => {
  const dir = folder();
  write(dir, 'review/findings-provenance.yaml', '{ finding:a: {');
  assert.throws(() => commitRecords(dir, { settled: new Set(['a']) }), /Nothing was moved or committed/);
  write(dir, 'review/findings-provenance.yaml', 'finding:a:\n  origin: own\n');
  assert.match(commitRecords(dir, { ignoreLines: null }).notes.join(), /^NOTE git doesn't ignore review\/findings-provenance\.yaml/);
});
