import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { updateTicks, wordsSum } from 'review-viewer/review-files.mjs';
import { commitRecords as commitWith, IGNORE_LINES, RECORDS } from '../commit-records.mjs';

// What the page would have: the items and findings these tests name.
const TARGETS = {
  notes: ['A', 'A.part', 'B', 'C', 'D', 'E', 'F'].map((note) => ({ note })),
  items: [{ on: 'A' }],
  walkthrough: [{ at: 'limits' }, { at: 'findings' }],
  findings: ['open', 'closed', 'a'].map((finding) => ({ finding })),
};
const commitRecords = (dir, options) => commitWith(dir, { targets: TARGETS, named: { scope: ['rooms'], reviewer: ['tester'] }, ...options });
const SUM = 'abcdefghijklmn-7';
const SHOWN = 'review/shown-words.yaml';
const heldIn = (result) => result.notes.filter((n) => n.startsWith('HELD ')).join('\n');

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

  write(dir, 'review/provenance.yaml', 'A:\n  origin: built-on\n');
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
  write(dir, 'review/attention.json', '{"version":1}\n');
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
  // through the same steps as any other words
  const closed = { settled: new Set(['closed']), open: [] };
  const first = commitRecords(dir, closed);
  assert.match(first.notes.join('\n'), /^HELD review\/findings-provenance\.yaml: finding:closed \(nobody has read/m);
  assert.doesNotMatch(first.notes.join('\n'), /MOVED/);
  assert.match(fs.readFileSync(at(OPEN), 'utf8'), /finding:closed/);
  assert.match(commitRecords(dir, { ...closed, show: true }).detail, /refuse it/);
  const second = commitRecords(dir, { ...closed, withText: true });
  assert.deepEqual([second.status, second.notes], ['COMMITTED', ["MOVED finding:closed to review/provenance.yaml (it's settled)"]]);
  assert.equal(git(dir, 'show', 'HEAD:review/provenance.yaml'), `${record}${entry('closed', 'refuse it')}`.trim());
  // never ignored before the first run; then a plain `git add -A` leaves it out
  git(dir, 'add', '-A');
  assert.doesNotMatch(git(dir, 'diff', '--cached', '--name-only'), /review\//);
  assert.doesNotMatch(git(dir, 'log', '-p'), /token check|auth\.ts/);
  assert.match(fs.readFileSync(at(OPEN), 'utf8'), /finding:open:/);
  assert.doesNotMatch(fs.readFileSync(at(OPEN), 'utf8'), /finding:closed/);
  assert.equal(commitRecords(dir, { settled: new Set(['closed']) }).status, 'UNCHANGED');
  // without being told which are settled, none are
  assert.deepEqual(commitRecords(dir).notes, []);
  const both = { settled: new Set(['closed', 'open']), open: [] };
  commitRecords(dir, { ...both, show: true });
  assert.deepEqual(commitRecords(dir, { ...both, withText: true }).notes.length, 1);
  assert.equal(fs.existsSync(at(OPEN)), false);
  // found again and settled again: the later decision takes the earlier one's place
  write(dir, OPEN, entry('open', 'check the issuer too'));
  commitRecords(dir, { ...both, show: true });
  commitRecords(dir, { ...both, withText: true });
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
  git(dir, 'add', '-f', 'review/findings-provenance.yaml');
  assert.match(commitRecords(dir).notes.join('\n'), /^NOTE git doesn't ignore review\/findings-provenance\.yaml/m);
});

// A plan's records say more than this script can hold back, so solution-planner
// commits them with its own.
test("a solution folder's records are refused, however it is asked, and nothing changes", () => {
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../commit-records.mjs', import.meta.url)), ...args], { encoding: 'utf8' });
  for (const spec of ['spec/solution-spec.yaml', 'spec/solution-spec.draft.yaml']) {
    const dir = folder();
    write(dir, spec, 'solution: x\n');
    write(dir, 'review/answers.yaml', stringify({ answers: [{ note: 'A', comment: 'SECRET' }] }));
    const was = [git(dir, 'rev-list', '--all'), git(dir, 'status', '--porcelain', '-uall')];
    for (const args of [[dir], ['--kind', 'plan', dir], ['--kind=plan', dir], ['--kind', 'package', dir], [dir, '--show-verdicts'], [dir, '--with-text']]) {
      const r = run(...args);
      assert.equal(r.status, 2, args.join(' '));
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /solution-planner.*scripts\/commit-records\.mjs <solution folder>/);
      assert.doesNotMatch(r.stderr, /SECRET/);
    }
    assert.throws(() => commitRecords(dir), /solution-planner/);
    assert.deepEqual([git(dir, 'rev-list', '--all'), git(dir, 'status', '--porcelain', '-uall')], was);
  }
  const dir = folder();
  assert.equal(run('--kind', 'plan', dir).status, 2, 'asked for by name, whatever the folder holds');
  assert.equal(run('--kind', 'sideways', dir).status, 2);
  assert.equal(run('--kind', 'package', dir).status, 0);
});

test('a package commits its ticks too, and an older block of ignore lines gets the new line', () => {
  const dir = folder();
  // The block an earlier version of this script wrote, before the ticks file.
  write(dir, '.gitignore', '# Review working files. The review records are committed.\nreview/*\n!review/provenance.yaml\n!review/attention.json\nfindings/\n');
  git(dir, 'add', '.gitignore');
  git(dir, 'commit', '-q', '-m', 'Old block');
  updateTicks(path.join(dir, 'review'), () => [{ on: 'A', cases: 'reviewed', 'reviewed-hash': SUM }]);
  const result = commitRecords(dir);
  assert.equal(result.status, 'COMMITTED');
  assert.deepEqual(result.notes, []);
  assert.deepEqual(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(),
    ['.gitignore', 'review/attention.json', 'review/provenance.yaml', 'review/ticks.yaml']);
  const ignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
  assert.equal(ignore.match(/# Review working files/g).length, 1);
  assert.match(ignore, /findings\/\n!review\/verdicts\.yaml\n!review\/ticks\.yaml\n!review\/rated-contract\.json\n$/);
  assert.equal(RECORDS.every((record) => IGNORE_LINES.includes(`!${record}`)), true);
});

// ---- The reviewer's verdicts on a contract -----------------------------------

const FOUND = (...ids) => `mode: spec\nfindings:\n${ids.map((id) => `  - id: ${id}\n`).join('')}`;
const verdicts = (dir) => parse(git(dir, 'show', 'HEAD:review/verdicts.yaml')).verdicts;

// No finding is open, and what the person wrote has been read.
const READ = { open: [], withText: true };
const done = { outcome: 'Done.', status: 'fixed' };
const answer = (dir, ...answers) => write(dir, 'review/answers.yaml', stringify({ answers }));
const inGit = (dir) => git(dir, 'log', '-p');

test("the reviewer's verdicts are committed, and stay once they are applied and removed", () => {
  const dir = folder();
  answer(dir, { note: 'A', verdict: 'accept', 'verdict-of': SUM, factors: { impact: 'low' } }, { note: 'B', comment: 'Make it ten.', ...done }, { note: 'C', factors: { impact: 'low' } });
  assert.equal(commitRecords(dir, { open: [], show: true }).status, 'SHOWN');
  assert.match(commitRecords(dir, READ).detail, /review\/verdicts\.yaml/);
  const b = { note: 'B', comment: 'Make it ten.', ...done };
  assert.deepEqual(verdicts(dir), [{ note: 'A', verdict: 'accept', 'verdict-of': SUM }, b]);

  answer(dir);
  assert.equal(commitRecords(dir).status, 'UNCHANGED');
  answer(dir, { note: 'A', verdict: 'overrule' });
  commitRecords(dir);
  assert.deepEqual(verdicts(dir), [{ note: 'A', verdict: 'overrule' }, b], 'the last one on each item');
  assert.doesNotMatch(git(dir, 'ls-files', 'review'), /answers/);
});

test('what the person wrote is committed only once it has been shown, as it was shown, and with the flag', () => {
  const dir = folder();
  answer(dir, { note: 'A', verdict: 'accept' }, { note: 'B', comment: 'First words.', ...done });
  assert.match(commitRecords(dir, { open: [] }).notes.join('\n'), /^HELD note: B .*--show-verdicts/);
  assert.match(commitRecords(dir, READ).notes.join('\n'), /^HELD note: B .*--show-verdicts/, 'the flag alone is not enough');
  const head = git(dir, 'rev-parse', 'HEAD');
  const shown = commitRecords(dir, { open: [], show: true });
  assert.match(shown.detail, /First words\./);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  assert.match(fs.readFileSync(path.join(dir, SHOWN), 'utf8'), /First words\./);
  assert.equal(git(dir, 'check-ignore', SHOWN), SHOWN);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'review/verdicts.yaml'), 'utf8'), /First words\./, 'git has this one');
  // a run without the flag in between doesn't take it along
  commitRecords(dir, { open: [] });
  assert.doesNotMatch(inGit(dir), /First words/);
  // nor does the flag take words that changed since
  commitRecords(dir, { open: [], show: true });
  answer(dir, { note: 'B', comment: 'Other words.', ...done });
  assert.match(commitRecords(dir, READ).notes.join('\n'), /HELD note: B/);
  assert.doesNotMatch(inGit(dir), /First words|Other words/);
  commitRecords(dir, { open: [], show: true });
  commitRecords(dir, READ);
  assert.match(inGit(dir), /Other words/);
});

test('words shown, then taken out of the answers, are kept but not committed without the flag or while a finding is open', () => {
  const dir = folder();
  answer(dir, { note: 'B', comment: 'SECRET', ...done });
  commitRecords(dir, { open: [], show: true });
  answer(dir);
  for (const options of [{ open: [] }, { withText: true }, { withText: true, open: [{ id: 'f', breaks: null }] }]) {
    assert.match(commitRecords(dir, options).notes.join('\n'), /HELD note: B/);
    assert.doesNotMatch(inGit(dir), /SECRET/);
  }
  commitRecords(dir, READ);
  assert.match(inGit(dir), /SECRET/);
});

test('a verdict that may describe a weakness that is still open is held back until it is settled', () => {
  const dir = folder();
  write(dir, 'review/findings.yaml', FOUND('open', 'closed'));
  answer(dir,
    { finding: 'open', verdict: 'overrule' },
    { finding: 'closed', verdict: 'accept' },
    { at: 'findings', verdict: 'accept' },
    { note: 'A', verdict: 'accept' },
    { note: 'A.part', verdict: 'accept' },
    { note: 'C', verdict: 'accept', comment: 'SECRET on another item', ...done },
    { at: 'limits', comment: 'SECRET on a section', ...done },
    { note: 'D', verdict: 'accept', outcome: 'SECRET in the outcome', status: 'fixed' },
    { note: 'E', decision: 'SECRET in the decision', ...done },
    { note: 'F', verdict: 'accept' });
  const known = { settled: new Set(['closed']), open: [{ id: 'open', breaks: 'A' }], withText: true };
  assert.equal(commitRecords(dir, { ...known, show: true }).notes.filter((n) => n.startsWith('HELD ')).length, 8);
  const { notes } = commitRecords(dir, known);
  assert.equal(notes.filter((n) => n.startsWith('HELD ')).length, 8);
  assert.deepEqual(verdicts(dir).map((v) => v.finding ?? v.note), ['closed', 'F']);
  assert.doesNotMatch(inGit(dir) + notes.join('\n') + fs.readFileSync(path.join(dir, 'review/verdicts.yaml')), /SECRET/);

  const settled = { settled: new Set(['closed', 'open']), ...READ };
  commitRecords(dir, { ...settled, show: true });
  commitRecords(dir, settled);
  assert.equal(fs.existsSync(path.join(dir, SHOWN)), false, 'what is committed waits no longer');
  assert.deepEqual(verdicts(dir).map((v) => v.finding ?? v.note ?? v.at), ['closed', 'F', 'open', 'A', 'A.part', 'C', 'limits', 'D', 'E']);
});

test('words nothing has come of yet are held, whatever is open', () => {
  const dir = folder();
  answer(dir, { note: 'A', verdict: 'accept' }, { note: 'B', comment: 'SECRET: the token is never checked.' });
  assert.match(commitRecords(dir, { ...READ, show: true }).notes.join('\n'), /HELD note: B .*no outcome/);
  commitRecords(dir, READ);
  assert.doesNotMatch(inGit(dir), /SECRET/);
});

test('words changed after their outcome are held until a new outcome answers them', () => {
  const dir = folder();
  const entry = (answered) => ({ note: 'B', comment: 'SECRET: the token is never checked.', outcome: 'Done.', 'words-of': wordsSum({ comment: answered }) });
  answer(dir, entry('Fine as it is?'));
  assert.match(commitRecords(dir, { ...READ, show: true }).notes.join('\n'), /HELD note: B .*changed after its outcome/);
  commitRecords(dir, READ);
  assert.doesNotMatch(inGit(dir), /SECRET/);
  answer(dir, entry('SECRET: the token is never checked.'));
  commitRecords(dir, { ...READ, show: true });
  commitRecords(dir, READ);
  assert.deepEqual(verdicts(dir), [{ note: 'B', comment: 'SECRET: the token is never checked.', outcome: 'Done.' }]);
});

test('while it is not known whether a finding is open, nothing the reviewer wrote is committed', () => {
  // with a list of findings nobody could read, and with none at all
  for (const list of [true, false]) {
    const dir = folder();
    if (list) write(dir, 'review/findings.yaml', FOUND('open'));
    answer(dir, { note: 'A', verdict: 'accept' }, { note: 'B', verdict: 'accept', comment: 'SECRET', ...done });
    commitRecords(dir, { show: true });
    assert.match(commitRecords(dir, { withText: true }).notes.join('\n'), /HELD note: B/);
    assert.deepEqual(verdicts(dir), [{ note: 'A', verdict: 'accept' }]);
  }
});

test("the command works out for itself which findings are open, by the page's rules, and shows before it commits", () => {
  const dir = folder();
  fs.cpSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/workflow'), dir, { recursive: true });
  fs.rmSync(path.join(dir, 'spec/api.d.ts'));
  fs.rmSync(path.join(dir, 'review/attention.json'));
  const run = (...args) => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../commit-records.mjs', import.meta.url)), dir, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  let more = {};
  const review = (...findings) => write(dir, 'review/findings.yaml', stringify({ package: 'release-rooms', mode: 'spec', reviewed: { commit: '4e1c9a7' }, findings, 'not-checked': [], ...more }));
  review({ id: 'still-open', kind: 'spec', severity: 'low', text: 'It is.', cite: ['spec/workflow.draft.yaml:1'], breaks: 'workflow.limits.cancelled' }); // the draft it was found in is the final now
  answer(dir, { note: 'workflow.limits.cancelled', verdict: 'accept' }, { note: 'workflow.limits.asked', verdict: 'accept' }, { note: 'workflow.asks.keep-booking', verdict: 'accept', comment: 'Fine.', ...done });
  const out = run('--with-text');
  assert.match(out, /^HELD note: workflow\.limits\.cancelled/m);
  assert.match(out, /^HELD note: workflow\.asks\.keep-booking \(a finding is open/m);
  assert.deepEqual(verdicts(dir), [{ note: 'workflow.limits.asked', verdict: 'accept' }]);
  more = { 'not-checked': [{ what: 'The limit', on: ['workflow.limits.cancelled'], why: 'No program yet.' }] };
  review();
  const unchecked = run('--with-text');
  assert.match(unchecked, /^HELD note: workflow\.limits\.cancelled \(an open finding, or something the review couldn't check, is about this\)/m);
  assert.match(unchecked, /^HELD note: workflow\.asks\.keep-booking \(the review couldn't check everything/m);
  more = { 'not-checked': undefined };
  review();
  assert.match(run('--with-text'), /^HELD note: workflow\.asks\.keep-booking \(the review couldn't check everything/m, 'a review that says nothing of what it could not check');
  more = { mode: undefined };
  review();
  assert.match(run('--with-text'), /^HELD note: workflow\.asks\.keep-booking \(it can't be told/m, 'a list of findings that names no review');
  more = {};
  review();
  write(dir, 'review/logged-findings.yaml', stringify({ findings: [{ finding: 'from-before', said: ['It rounds down.'], why: 'Rare.', of: SUM }] }));
  assert.match(run('--show-verdicts'), /comment: Fine\.[^]*\nLOGGED [^]*from-before[^]*It rounds down\.[^]*\nSHOWN /, 'what earlier reviews left is for the reader too');
  write(dir, 'review/logged-findings.yaml', 'findings: {\n');
  assert.match(run('--show-verdicts'), /^HELD note: workflow\.asks\.keep-booking \(it can't be told/m);
  fs.rmSync(path.join(dir, 'review/logged-findings.yaml'));
  assert.match(run('--show-verdicts'), /comment: Fine\.[^]*\nSHOWN /);
  assert.deepEqual(verdicts(dir).filter((v) => v.comment), []);
  assert.match(run('--with-text'), /^COMMITTED/m);
  assert.equal(verdicts(dir).length, 3);
});

test('a finding left as it is holds only its own entries, and what the reader leaves out stays out', () => {
  const dir = folder();
  const LOGGED = [{ id: 'open', breaks: 'A', logged: true }];
  const now = (...more) => ({ open: [...LOGGED, ...more] });
  write(dir, 'review/findings-provenance.yaml', 'finding:open:\n  origin: own\n  added: SECRET decision\n');
  write(dir, PROVENANCE, 'A:\n  origin: own\n  added: Read beside the finding.\nB:\n  origin: own\n  added: Five at once.\nC:\n  origin: own\n  added: SECRET seen by the reader\n');
  write(dir, 'review/attention.json', ratings({ A: item('Why it is so.'), B: item('Easy to change.'), C: item('SECRET too') }));
  answer(dir, { finding: 'open', verdict: 'accept', comment: 'SECRET', ...done }, { note: 'A', verdict: 'accept' }, { note: 'A.part', verdict: 'accept' }, { note: 'D', verdict: 'accept', comment: 'Fine.', ...done });
  for (const more of [{ id: 'closed', breaks: 'F' }, { breaks: null, unchecked: true }]) {
    assert.equal(commitRecords(dir, { ...now(more), show: true }).detail, '', 'anything else that is open holds all words');
  }
  const shown = commitRecords(dir, { ...now(), show: true });
  assert.match(shown.detail, /Read beside[^]*Five at once[^]*Why it is so[^]*Easy to change[^]*Fine\./);
  assert.match(shown.detail, /note: A\n[^]*note: A\.part\n/, 'a bare verdict on its item is for the reader too');
  assert.doesNotMatch(shown.detail, /SECRET decision|comment: SECRET/);
  assert.match(heldIn(shown), /finding: open \(/);
  assert.match(heldIn(commitRecords(dir, now())), /note: A \(nobody has read[^]*note: A\.part \(nobody has read/);

  const head = git(dir, 'log', '--all', '--format=%H');
  assert.throws(() => commitRecords(dir, { ...now(), withText: true, leaveOut: ['C', 'Z'] }), /showed nothing with the name "Z"/);
  assert.equal(git(dir, 'log', '--all', '--format=%H'), head);
  assert.throws(() => commitRecords(dir, { ...now(), withText: true, leaveOut: ['finding: open'] }), /the name "finding: open"/, 'what is held was not shown');

  const result = commitRecords(dir, { ...now(), withText: true, leaveOut: ['C'] });
  assert.equal(result.status, 'COMMITTED');
  assert.match(heldIn(result), /provenance\.yaml: C \(left out by[^]*attention\.json: C \(left out/);
  assert.match(inGit(dir), /Five at once[^]*Easy to change|Easy to change[^]*Five at once/);
  assert.deepEqual(verdicts(dir).map((v) => v.note), ['A', 'A.part', 'D']);
  assert.match(inGit(dir), /Read beside the finding[^]*Why it is so|Why it is so[^]*Read beside the finding/);
  for (const how of [{}, { show: true }, { withText: true }]) {
    const later = commitRecords(dir, { ...now(), ...how });
    assert.match(heldIn(later), /provenance\.yaml: C \(left out by a reader[^]*attention\.json: C \(left out by a reader/, 'also for the next reader');
    assert.doesNotMatch(later.detail ?? '', /SECRET/);
  }
  assert.equal(commitRecords(dir, { ...now(), withText: true, leaveOut: ['C'] }).status, 'UNCHANGED', 'saying it again is no mistake');
  assert.doesNotMatch(git(dir, 'status', '--porcelain', '-uall'), /left-out/);
  assert.doesNotMatch(inGit(dir), /SECRET/);
});

test('what a reader left out is read again once it changed or is taken back, and the next reader is told', () => {
  const dir = folder();
  const record = (added) => write(dir, PROVENANCE, stringify({ B: { origin: 'own', added } }));
  const show = (more = {}) => commitRecords(dir, { open: [], show: true, ...more });
  const LEFT = path.join(dir, 'review/left-out.yaml');
  record('SECRET');
  show();
  commitRecords(dir, { ...READ, leaveOut: ['B'] });
  assert.doesNotMatch(fs.readFileSync(LEFT, 'utf8'), /SECRET/);
  assert.deepEqual([show().detail, show().again], ['', []]);
  write(dir, PROVENANCE, 'B:\n  added: SECRET\n  origin: own\n');
  assert.equal(show().detail, '', 'in another order it says the same');

  assert.throws(() => show({ takeBack: ['A'] }), /no reader left out "A"/);
  for (let i = 0; i < 2; i += 1) {
    const back = show(i ? {} : { takeBack: ['B'] });
    assert.match(back.detail, /SECRET/);
    assert.deepEqual(back.again, ['review/provenance.yaml: B (it was taken back)']);
  }
  commitRecords(dir, { ...READ, leaveOut: ['B'] });
  assert.equal(show().detail, '', 'left out once more');

  record('Five at once.');
  assert.match(heldIn(commitRecords(dir, READ)), /B \(nobody has read/);
  assert.deepEqual(show().again, ['review/provenance.yaml: B (it changed since)']);
  assert.equal(commitRecords(dir, READ).status, 'COMMITTED');
  assert.equal(fs.existsSync(LEFT), false);
  assert.doesNotMatch(inGit(dir), /SECRET/);

  write(dir, 'review/left-out.yaml', 'review/provenance.yaml:\n  B: something\n');
  assert.throws(() => commitRecords(dir, READ), /left-out\.yaml can't be read/);
});

test('words read before a finding was logged have to be read again beside it', () => {
  const dir = folder();
  write(dir, PROVENANCE, 'B:\n  origin: own\n  added: SECRET\n');
  const one = { finding: 'one', of: SUM };
  const two = { finding: 'two', of: SUM };
  commitRecords(dir, { open: [], logged: [one], show: true });
  assert.match(heldIn(commitRecords(dir, { ...READ, logged: [one, two] })), /provenance\.yaml: B \(nobody has read/);
  assert.doesNotMatch(inGit(dir), /SECRET/);
  commitRecords(dir, { open: [], logged: [one, two], show: true });
  assert.equal(commitRecords(dir, { ...READ, logged: [two] }).status, 'COMMITTED');
  assert.match(inGit(dir), /SECRET/);
});

test('a verdict that is left out after it was taken out of the answers is neither lost nor counted as read', () => {
  const dir = folder();
  answer(dir, { note: 'B', verdict: 'accept', comment: 'SECRET', ...done });
  commitRecords(dir, { open: [], show: true });
  answer(dir);
  commitRecords(dir, { ...READ, leaveOut: ['note: B'] });
  assert.match(fs.readFileSync(path.join(dir, 'review/verdicts.yaml'), 'utf8'), /SECRET/);
  assert.match(heldIn(commitRecords(dir, READ)), /note: B \(left out by a reader/);
  assert.match(commitRecords(dir, { open: [], show: true, takeBack: ['note: B'] }).detail, /SECRET/);
  assert.doesNotMatch(inGit(dir), /SECRET/);
});

test('an answers file that cannot be read commits nothing', () => {
  const dir = folder();
  write(dir, 'review/answers.yaml', 'answers: [\n');
  assert.throws(() => commitRecords(dir), /answers\.yaml can't be read/);
});

// ---- Words in the other records ------------------------------------------------

const PROVENANCE = 'review/provenance.yaml';
const inHead = (dir, file) => git(dir, 'show', `HEAD:${file}`);
const item = (why, more = {}) => ({ factors: { impact: { value: 'low', why } }, level: 'skip', ...more });
const ratings = (items) => `${JSON.stringify({ version: 1, reviewer: 'tester', skill: 'spec-component', scope: 'rooms', rated: '2026-12-15', items })}\n`;

test('words in the other records are held like those in a verdict, and git keeps what it had', () => {
  const dir = folder();
  write(dir, PROVENANCE, '# where it came from\nA:\n  origin: own\n  added: Five at once.\nB:\n  origin: own\n');
  write(dir, 'review/attention.json', ratings({ A: item('Old why.') }));
  commitRecords(dir, { open: [], show: true });
  assert.equal(commitRecords(dir, READ).status, 'COMMITTED');
  const was = inHead(dir, PROVENANCE);
  assert.match(was, /Five at once/);

  write(dir, PROVENANCE, '# where it came from\nA:\n  origin: told\n  quote: SECRET one\nB:\n  origin: from-solution\n  requirements: []\nC:\n  origin: own\n  added: SECRET two # SECRET three\n');
  write(dir, 'review/attention.json', ratings({ A: item('SECRET four'), B: item('SECRET five') }));
  write(dir, 'review/ticks.yaml', stringify({ ticks: [{ on: 'A', cases: 'reviewed', 'reviewed-hash': SUM }, { note: 'B', cases: 'SECRET six' }] }));
  for (const open of [[{ id: 'open', breaks: 'A' }], [{ id: 'open', breaks: null }], null, []]) {
    for (const how of [{}, { show: true }, { withText: true }]) {
      if (open && !open.length && how.show) continue;
      const result = commitRecords(dir, { open, ...how });
      const held = heldIn(result);
      assert.match(held, /^HELD review\/provenance\.yaml: .*A/m);
      assert.match(held, /^HELD review\/provenance\.yaml: .*C/m);
      assert.match(held, /^HELD review\/provenance\.yaml: .*comments/m);
      assert.match(held, /^HELD review\/attention\.json: .*A/m);
      assert.match(held, /^HELD review\/ticks\.yaml: entry 2 /m);
      assert.doesNotMatch(inGit(dir) + result.notes.join('\n') + (result.detail ?? ''), /SECRET/);
    }
  }
  // B had no words, so it went in; A is as it was last committed, and so is the comment
  assert.deepEqual(parse(inHead(dir, PROVENANCE)), { A: { origin: 'own', added: 'Five at once.' }, B: { origin: 'from-solution', requirements: [] } });
  assert.match(inHead(dir, PROVENANCE), /^# where it came from/);
  assert.deepEqual(JSON.parse(inHead(dir, 'review/attention.json')).items, { A: item('Old why.') });
  assert.equal(parse(inHead(dir, 'review/ticks.yaml')).ticks.length, 1);
  assert.match(fs.readFileSync(path.join(dir, PROVENANCE), 'utf8'), /SECRET one/, 'the file on disk is left as it is');

  const shown = commitRecords(dir, { open: [], show: true });
  assert.match(shown.detail, /SECRET one[^]*SECRET two[^]*SECRET three[^]*SECRET four[^]*SECRET five/);
  assert.doesNotMatch(shown.detail, /SECRET six/, 'what no page wrote is never shown as ready to go');
  write(dir, 'review/attention.json', ratings({ A: item('SECRET seven'), B: item('SECRET five') }));
  assert.match(heldIn(commitRecords(dir, READ)), /^HELD review\/attention\.json: A \(nobody/m);
  assert.doesNotMatch(inGit(dir), /SECRET (four|six|seven)/);
  assert.equal(inHead(dir, PROVENANCE), fs.readFileSync(path.join(dir, PROVENANCE), 'utf8').trim(), 'nothing held: as it is on disk');
});

test('ratings name only a package, a skill and a reviewer there are', () => {
  const dir = folder();
  const top = (more) => write(dir, 'review/attention.json', `${JSON.stringify({ version: 1, reviewer: 'tester', skill: 'spec-component', scope: 'rooms', rated: '2026-12-15T10:00:00+02:00', ...more, items: {} })}\n`);
  top({});
  assert.equal(heldIn(commitRecords(dir)), '');
  for (const more of [{ scope: 'SECRET-hole' }, { skill: 'SECRET-hole' }, { reviewer: 'SECRET-hole' }]) {
    top({ rated: '2026-12-15', ...more });
    assert.match(heldIn(commitRecords(dir)), /^HELD review\/attention\.json: the top of the file \(it can't be told/m);
    assert.doesNotMatch(inGit(dir), /SECRET/);
  }
});

test('says that an ordinary commit would take in what is held, and only when something is', () => {
  const dir = folder();
  assert.doesNotMatch(commitRecords(dir).notes.join('\n'), /git commit -a/);
  write(dir, PROVENANCE, 'A:\n  origin: own\n  added: SECRET\n');
  for (const how of [{}, { open: [], show: true }]) {
    const { notes } = commitRecords(dir, how);
    assert.match(notes.join('\n'), /^NOTE what isn't committed is still in review\/provenance\.yaml, and git takes those files: .*`git commit -a`/m);
  }
  assert.equal(commitRecords(dir, READ).status, 'COMMITTED');
  assert.doesNotMatch(commitRecords(dir, READ).notes.join('\n'), /git commit -a/);
});

test('ratings that are all held are no record yet', () => {
  const dir = folder();
  write(dir, 'review/attention.json', ratings({ A: item('SECRET') }));
  commitRecords(dir);
  assert.equal(git(dir, 'ls-files', 'review'), PROVENANCE);
});

test('an entry that is gone is taken out of git, and one key said twice hides nothing', () => {
  const dir = folder();
  write(dir, PROVENANCE, 'A:\n  origin: own\nB:\n  origin: own\n');
  commitRecords(dir);
  write(dir, PROVENANCE, 'A:\n  origin: own\n  added: SECRET\n');
  commitRecords(dir);
  assert.equal(inHead(dir, PROVENANCE), 'A:\n  origin: own');
  write(dir, 'review/attention.json', '{"version":1,"reviewer":"SECRET x","reviewer":"tester"}\n');
  commitRecords(dir);
  assert.deepEqual(JSON.parse(inHead(dir, 'review/attention.json')), { version: 1, reviewer: 'tester' });
  write(dir, PROVENANCE, 'A: &SECRET\n  origin: own\n');
  assert.match(heldIn(commitRecords(dir)), /comments/);
  assert.doesNotMatch(inGit(dir), /SECRET/);
  write(dir, PROVENANCE, 'A: [\n');
  const head = git(dir, 'rev-parse', 'HEAD');
  assert.throws(() => commitRecords(dir), /provenance\.yaml can't be read/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
});

test('a verdict takes only the values and addresses the page writes', () => {
  const dir = folder();
  answer(dir,
    { note: 'A', verdict: 'SECRET' },
    { note: 'B', verdict: 'accept', status: 'SECRET' },
    { note: 'C', verdict: 'accept', 'verdict-of': { x: 'SECRET' } },
    { note: 'D', verdict: 'accept', 'verdict-at': 'SECRET' },
    { note: 'SECRET', verdict: 'accept' },
    { at: 'SECRET', verdict: 'accept' },
    { note: 'E', on: 'SECRET', verdict: 'accept' },
    { note: 'F', verdict: 'accept', 'verdict-of': SUM, 'verdict-at': '2026-12-15T10:00:00.000Z' });
  for (const how of [{}, { show: true }, { withText: true }]) {
    const result = commitRecords(dir, { open: [], ...how });
    assert.equal(result.notes.filter((n) => /^HELD (note: [A-D]|entry [567] of review\/answers\.yaml) /.test(n)).length, 7, result.notes.join('\n'));
    assert.doesNotMatch(inGit(dir) + result.notes.join('\n') + result.detail, /SECRET/);
  }
  assert.deepEqual(verdicts(dir).map((v) => v.note), ['F']);
  answer(dir, { note: 'E', verdict: 'accept' });
  assert.match(heldIn(commitWith(dir, { open: [] })), /entry 1 of review\/answers\.yaml \(it can't be told whether/);
  assert.equal(verdicts(dir).length, 1);
});

test('what is staged of a held entry is taken out again, and the rest of the index is left alone', () => {
  const dir = folder();
  commitRecords(dir);
  write(dir, PROVENANCE, 'A:\n  origin: own\n  added: SECRET\n');
  write(dir, 'src/one.ts', '1\n');
  git(dir, 'add', PROVENANCE, 'src/one.ts');
  assert.equal(commitRecords(dir).status, 'UNCHANGED');
  assert.equal(git(dir, 'diff', '--cached', '--name-only'), 'src/one.ts');
});

test('the package can be a folder of its repository', () => {
  const top = folder();
  const dir = path.join(top, 'packages/one');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['spec', 'review']) fs.renameSync(path.join(top, f), path.join(dir, f));
  answer(dir, { note: 'B', comment: 'Fine.', ...done });
  commitRecords(dir, { open: [], show: true });
  assert.doesNotMatch(git(top, 'status', '--porcelain', '-uall'), /shown-words/);
  assert.equal(commitRecords(dir, READ).status, 'COMMITTED');
  assert.deepEqual(git(top, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter((f) => !f.startsWith('packages/one/')), []);
  assert.match(git(top, 'show', 'HEAD:packages/one/review/verdicts.yaml'), /Fine\./);
});

test('an agent calling a finding moot does not let go of what was written about it', () => {
  const dir = folder();
  write(dir, 'review/findings-provenance.yaml', 'finding:open:\n  origin: own\n  added: SECRET\n');
  const why = 'an agent called it moot, and it was rated Look';
  for (const how of [{}, { show: true }, { withText: true }]) {
    const result = commitRecords(dir, { unsettled: new Map([['open', why]]), open: [{ id: 'open', breaks: null }], ...how });
    assert.ok(result.notes.includes(`HELD review/findings-provenance.yaml: finding:open (${why})`), result.notes.join('\n'));
    assert.doesNotMatch(inGit(dir), /SECRET/);
  }
});

test('a name every object has is no known field', () => {
  for (const name of ['constructor', 'toString', 'valueOf', '__proto__']) {
    const dir = folder();
    write(dir, PROVENANCE, `A:\n  origin: own\n  ${name}: SECRET one\nB:\n  origin: own\n  ${name}:\n    why: SECRET two\n`);
    write(dir, 'review/attention.json', `{"version":1,"${name}":"SECRET three"}\n`);
    const held = heldIn(commitRecords(dir));
    assert.match(held, /provenance\.yaml: A, B/, name);
    assert.match(held, /attention\.json: the top of the file/, name);
    assert.doesNotMatch(inGit(dir), /SECRET/, name);
  }
});

test('the name of a finding that is still open stays out too', () => {
  const dir = folder();
  write(dir, PROVENANCE, 'A:\n  origin: own\n  on: finding:open\nB:\n  origin: own\n  on: finding:closed\n');
  answer(dir, { note: 'C', verdict: 'accept', 'verdict-of': { open: SUM } }, { note: 'D', verdict: 'accept', 'verdict-of': { closed: SUM } });
  const held = heldIn(commitRecords(dir, { settled: new Set(['closed']), open: [{ id: 'open', breaks: null }] }));
  assert.match(held, /provenance\.yaml: A \(/);
  assert.match(held, /note: C .*isn't settled/);
  assert.doesNotMatch(inGit(dir), /finding:open|open: /);
  assert.deepEqual(verdicts(dir).map((v) => v.note), ['D']);
});

test('a field the page does not write holds a verdict, in whatever file it is', () => {
  for (const file of ['review/verdicts.yaml', SHOWN]) {
    const dir = folder();
    commitRecords(dir);
    const entry = { note: 'A', verdict: 'accept', why: 'SECRET' };
    write(dir, file, stringify(file === SHOWN ? { 'review/verdicts.yaml': { 'note: A': entry } } : { verdicts: [entry] }));
    for (const how of [{}, READ]) {
      assert.match(heldIn(commitRecords(dir, { open: [], ...how })), /note: A \(it has a field the review page doesn't write\)/);
      assert.doesNotMatch(inGit(dir), /SECRET/);
    }
  }
});

test('two ticks on one item are both looked at', () => {
  const dir = folder();
  write(dir, 'review/ticks.yaml', stringify({ ticks: [{ on: 'A', cases: 'SECRET one', why: 'SECRET two' }, { on: 'A', cases: 'reviewed' }] }));
  assert.match(heldIn(commitRecords(dir)), /ticks\.yaml: entry 1 /);
  assert.doesNotMatch(inGit(dir), /SECRET/);
});

const SCRIPT = fileURLToPath(new URL('../commit-records.mjs', import.meta.url));
const command = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
const commit = (dir, ...args) => spawnSync('git', ['-C', dir, 'commit', '-q', ...args], { encoding: 'utf8' });

test('only the contract says which names there are, not the record itself', () => {
  const dir = folder();
  fs.rmSync(path.join(dir, 'spec/api.d.ts'));
  fs.cpSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../references/example/room-booking-service'), dir, { recursive: true });
  write(dir, PROVENANCE, 'SECRET anyone can cancel:\n  origin: own\nentities.room.rules.SECRET:\n  origin: own\nentities.booking.rules.no-overlap:\n  origin: own\nschema:\n  origin: own\nschema.Role:\n  origin: own\nschema.Mutation.addRoom:\n  origin: own\n  on: SECRET anyone can cancel\n');
  answer(dir, { note: 'SECRET anyone can cancel', verdict: 'accept' });
  const r = command(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(inGit(dir) + r.stdout, /SECRET/);
  assert.deepEqual(Object.keys(parse(inHead(dir, PROVENANCE))), ['entities.booking.rules.no-overlap', 'schema', 'schema.Role']);
});

// A repository with a package in a folder of it, the hook, and its records and one other file committed.
function hooked() {
  const top = folder();
  const dir = path.join(top, "packages/it's one");
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['spec', 'review']) fs.renameSync(path.join(top, f), path.join(dir, f));
  write(top, 'other.txt', '1\n');
  git(top, 'add', 'other.txt', 'packages/*/spec/*');
  git(top, 'commit', '-qm', 'Start');
  assert.equal(commitRecords(dir).status, 'COMMITTED');
  git(top, 'branch', '-M', 'main');
  return { top, dir, record: "packages/it's one/review/provenance.yaml" };
}

test('no other commit takes the records of a package, in any worktree, and every other commit goes', () => {
  const { top, dir, record } = hooked();
  write(top, record, 'A:\n  origin: own\n  added: SECRET\n');
  write(top, 'other.txt', '2\n');
  git(top, 'add', '-A');
  const refused = commit(top, '-m', 'All');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, / {2}packages\/it's one\/review\/provenance\.yaml\n[^]*git add first/);
  assert.ok(refused.stderr.includes(`node "${SCRIPT.replace(/\\/g, '/')}" "`), refused.stderr);
  assert.match(refused.stderr, /\/packages\/it's one"\nThis check is .*\/hooks\/pre-commit$/m);
  assert.equal(commit(top, '-m', 'One', '--', 'other.txt').status, 0);
  git(top, 'reset', '-q');

  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-records-tree-'));
  git(top, 'worktree', 'add', '-q', '--detach', path.join(tree, 'wt'));
  write(tree, `wt/${record}`, 'A:\n  origin: own\n  added: SECRET\n');
  write(tree, 'wt/other.txt', '3\n');
  assert.equal(commit(path.join(tree, 'wt/packages'), '-am', 'All').status, 1);
  assert.equal(commit(path.join(tree, 'wt/packages'), '-m', 'Two', '--', '../other.txt').status, 0);

  // only the packages the script ran for: not a plan, nor an example in a package
  write(top, 'plan/review/provenance.yaml', 'a: 1\n');
  write(dir, 'test/fixtures/x/review/provenance.yaml', 'a: 1\n');
  git(top, 'add', 'plan', 'packages/*/test/*');
  assert.equal(commit(top, '-m', 'Plan', '--', 'plan', "packages/it's one/test").status, 0);
  write(top, 'packages/two/spec/api.d.ts', 'export {};\n');
  write(top, 'packages/two/review/provenance.yaml', 'A:\n  origin: own\n  added: SECRET\n');
  commitRecords(path.join(top, 'packages/two'), { show: true });
  for (const file of [record, 'packages/two/review/provenance.yaml']) {
    git(top, 'add', file);
    assert.equal(commit(top, '-m', 'x', '--', file).status, 1, file);
  }
  git(top, 'checkout', '-q', 'HEAD', '--', record);
  git(top, 'mv', "packages/it's one", 'packages/three');
  assert.equal(commit(top, '-m', 'Move', '--', "packages/it's one", 'packages/three').status, 0);
  git(top, 'rm', '-rqf', 'packages/three/review');
  assert.equal(commit(top, '-m', 'Remove', '--', 'packages/three').status, 0);
  assert.doesNotMatch(git(top, 'log', '--all', '-p'), /SECRET/);
});

test('what is in some commit already goes in again, however it is taken over', () => {
  const { top, dir, record } = hooked();
  const start = git(top, 'rev-parse', 'HEAD');
  git(top, 'checkout', '-qb', 'side');
  write(top, record, 'A:\n  origin: own\nB:\n  origin: own\n');
  assert.equal(commitRecords(dir).status, 'COMMITTED');
  const ways = {
    squash: () => git(top, 'merge', '--squash', 'side'),
    pick: () => git(top, 'cherry-pick', '-n', 'side'),
    'merge without a commit': () => git(top, 'merge', '--no-commit', '--no-ff', 'side'),
  };
  git(top, 'checkout', '-q', 'main');
  for (const [what, way] of Object.entries(ways)) {
    git(top, 'reset', '-q', '--hard', start);
    way();
    const r = commit(top, '-m', what);
    assert.equal(r.status, 0, `${what}: ${r.stderr}`);
    assert.match(git(top, 'show', `HEAD:${record}`), /^B:/m);
  }
  // a stash is a commit as well, and takes whatever there is
  write(top, record, 'A:\n  origin: own\n  added: SECRET\n');
  git(top, 'add', record);
  git(top, 'stash', '-q');
  git(top, 'stash', 'apply', '-q', '--index');
  assert.equal(commit(top, '-m', 'x').status, 1);
});

test('what was taken back out of git does not go in again', () => {
  const undo = {
    reset: (top) => git(top, 'reset', '-q', 'HEAD~1'),
    'soft reset': (top) => git(top, 'reset', '-q', '--soft', 'HEAD~1'),
    amend: (top, record) => { git(top, 'reset', '-q', 'HEAD~1', '--', record); git(top, 'commit', '-q', '--amend', '--no-verify', '--allow-empty', '-m', 'x'); },
  };
  for (const [what, way] of Object.entries(undo)) {
    const { top, dir, record } = hooked();
    write(top, record, 'A:\n  origin: own\n  added: SECRET\n');
    assert.equal(commit(top, '--no-verify', '-am', 'x').status, 0);
    way(top, record);
    commitRecords(dir, { open: [{ id: 'open', breaks: 'A' }] });
    assert.match(fs.readFileSync(path.join(top, record), 'utf8'), /SECRET/);
    const refused = commit(top, '-am', 'x');
    assert.equal(refused.status, 1, what);
    assert.match(refused.stderr, /^Commit the records with the script/m);
    assert.doesNotMatch(git(top, 'log', '--branches', '-p'), /SECRET/);
  }
});

test('a merge, cherry-pick, revert or rebase can be finished with the entries of both sides, and with nothing else', () => {
  const { top, dir, record } = hooked();
  const records = (text) => { write(top, record, text); write(dir, 'review/ticks.yaml', stringify({ ticks: [...text.matchAll(/^(\w):/gm)].map(([, note]) => ({ note, cases: 'reviewed' })) })); };
  const step = (text, other) => {
    records(text);
    assert.equal(commitRecords(dir).status, 'COMMITTED');
    write(top, 'other.txt', other);
    git(top, 'commit', '-qm', `Other ${other}`, '--', 'other.txt');
    // one commit with both, as a squash makes it
    git(top, 'reset', '-q', '--soft', 'HEAD~2');
    git(top, 'commit', '-q', '--no-verify', '-m', `Both ${other}`);
  };
  const lines = 'A:\n  origin: own\nB:\n  origin: own\nC:\n  origin: own\n';
  step(lines, 'base\n');
  git(top, 'checkout', '-qb', 'side');
  step(lines.replace('A:\n  origin: own', 'A:\n  origin: told'), 'side\n');
  git(top, 'checkout', '-q', 'main');
  step(lines.replace('C:\n  origin: own', 'C:\n  origin: told'), 'main\n');
  const main = git(top, 'rev-parse', 'HEAD');
  const both = lines.replace('A:\n  origin: own', 'A:\n  origin: told').replace('C:\n  origin: own', 'C:\n  origin: told');
  const TO = {
    merge: ['main', ['merge', 'side'], both],
    'cherry-pick': ['main', ['cherry-pick', 'side'], both],
    rebase: ['main', ['rebase', 'side'], both],
    // of the change on main, from one made after it
    revert: ['main', ['revert', '--no-edit', 'HEAD~1'], null],
  };
  for (const [what, [branch, args, wanted]] of Object.entries(TO)) {
    git(top, 'checkout', '-q', branch);
    git(top, 'reset', '-q', '--hard', main);
    if (what === 'revert') step(both, 'later\n');
    const stopped = spawnSync('git', ['-C', top, ...args], { encoding: 'utf8' });
    assert.notEqual(stopped.status, 0, `${what} stops at other.txt`);
    write(top, 'other.txt', 'solved\n');
    git(top, 'add', 'other.txt');
    const joined = fs.readFileSync(path.join(top, record), 'utf8').replace(/\r\n/g, '\n');
    if (wanted) assert.equal(joined, wanted, 'git joined them');
    // something new, among entries that aren't
    write(top, record, joined.replace('B:\n  origin: own', 'B:\n  origin: own\n  added: SECRET'));
    git(top, 'add', record);
    const refused = commit(top, '--no-edit');
    assert.equal(refused.status, 1, what);
    assert.match(refused.stderr, new RegExp(`To finish a ${what}, each entry[^]*provenance\\.yaml: B\n[^]*git show "HEAD:packages/it's one/review/provenance\\.yaml"\n`));
    write(top, record, joined);
    git(top, 'add', record);
    const r = commit(top, '--no-edit');
    assert.equal(r.status, 0, `${what}: ${r.stderr}`);
    if (what === 'rebase') {
      spawnSync('git', ['-C', top, 'rebase', '--continue'], { encoding: 'utf8' });
      // as git leaves it after some rebases
      git(top, 'update-ref', 'REBASE_HEAD', 'side');
      write(top, record, joined.replace('B:\n  origin: own', 'B:\n  origin: own\n  added: SECRET'));
      assert.match(commit(top, '-am', 'x').stderr, /^Not committed\. These review records/, 'the rebase is over');
      git(top, 'checkout', '-q', 'HEAD', '--', record);
    }
    assert.equal(git(top, 'diff', 'HEAD'), '', what);
  }
  // each side's own words stay with their own entry: lines alone would let this in
  git(top, 'checkout', '-q', 'main');
  git(top, 'reset', '-q', '--hard', main);
  spawnSync('git', ['-C', top, 'merge', 'side']);
  write(top, 'other.txt', 'solved\n');
  write(top, record, both.replace('B:\n  origin: own', 'B:\n  origin: told'));
  git(top, 'add', 'other.txt', record);
  assert.equal(commit(top, '--no-edit').status, 1);
  // a key given twice, the first of which nobody would see
  write(top, record, both);
  write(dir, 'review/attention.json', '{"items": {"A": "SECRET"}, "items": {}}\n');
  git(top, 'add', '-f', record, path.join(dir, 'review/attention.json'));
  assert.match(commit(top, '--no-edit').stderr, /attention\.json: it holds something twice/);
  assert.doesNotMatch(git(top, 'log', '--all', '-p'), /SECRET/);
});

test('the note of the items there were goes in when the contract has them, and nothing else in it', () => {
  const dir = folder();
  const NOTED = 'review/rated-contract.json';
  const put = (note) => write(dir, NOTED, `${JSON.stringify(note, null, 2)}\n`);
  put({ names: ['A', 'B'], gone: SUM });
  commitRecords(dir, { open: [{ id: 'open', breaks: 'A' }] });
  assert.deepEqual(JSON.parse(inHead(dir, NOTED)), { names: ['A', 'B'], gone: SUM });
  put({ names: ['A', 'finding:open'], gone: null });
  const held = commitRecords(dir, { open: [{ id: 'open', breaks: 'B' }] });
  assert.match(heldIn(held), /rated-contract\.json: entry \d \(the finding isn't fixed or moot/);
  assert.doesNotMatch(inHead(dir, NOTED) + held.notes.join(), /finding:open/);
  for (const note of [{ names: ['A', 'SECRET one'], gone: null }, { names: ['A'], gone: 'SECRET' }, { names: ['A'], gone: null, why: 'SECRET' }, { names: ['A'], gone: null, items: { A: 'SECRET' } }]) {
    put(note);
    for (const how of [{ open: [] }, { open: [], show: true }, { open: [], withText: true }]) {
      const result = commitRecords(dir, how);
      assert.match(heldIn(result), /rated-contract\.json: entry \d \((it isn't of the contract as it is now|its gone doesn't look like a sum)/);
      assert.doesNotMatch(inGit(dir) + result.notes.join() + result.detail, /SECRET/);
    }
  }
});

test('sixteen lower-case letters are taken for words, not for a sum, and stay in their file', () => {
  const dir = folder();
  const WORDS = 'secret-cancel-it';
  const NOTED = 'review/rated-contract.json';
  write(dir, PROVENANCE, `A:\n  origin: own\n  of: ${WORDS}\n`);
  write(dir, NOTED, `${JSON.stringify({ names: ['A'], gone: WORDS })}\n`);
  answer(dir, { note: 'B', verdict: 'accept', 'verdict-of': WORDS });
  const result = commitRecords(dir, { open: [] });
  assert.match(heldIn(result), /provenance\.yaml: A \(nobody has read/);
  assert.match(heldIn(result), /rated-contract\.json: entry \d \(its gone doesn't look like a sum/);
  assert.match(heldIn(result), /note: B \(its verdict-of isn't a sum/);
  assert.doesNotMatch(inGit(dir) + result.notes.join(), /secret-cancel/);
  for (const file of [PROVENANCE, NOTED, 'review/answers.yaml']) assert.match(fs.readFileSync(path.join(dir, file), 'utf8'), /secret-cancel/, file);
});

test("a repository's own hooks stay as they are, and each run says what that leaves open", () => {
  const OPEN = /^NOTE nothing stops an ordinary commit of the review records in this clone, because /m;
  const dir = folder();
  const hook = path.join(dir, '.git/hooks/pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\nexit 0\n');
  for (const how of [{ show: true }, {}, {}]) assert.match(commitRecords(dir, how).notes.join('\n'), OPEN);
  assert.equal(fs.readFileSync(hook, 'utf8'), '#!/bin/sh\nexit 0\n');
  fs.rmSync(hook);
  git(dir, 'config', 'core.hooksPath', 'hooks');
  assert.match(commitRecords(dir).notes.join('\n'), OPEN);
  assert.equal(fs.existsSync(hook) || fs.existsSync(path.join(dir, 'hooks')), false);
  git(dir, 'config', '--unset', 'core.hooksPath');
  assert.deepEqual(commitRecords(dir).notes, []);
  assert.ok(fs.existsSync(hook));
});

test('git leaves the working files out after any run, also one that commits nothing', () => {
  const taken = (dir) => { git(dir, 'add', '-A'); return git(dir, 'diff', '--cached', '--name-only').split('\n').filter((f) => /^(review|findings)\//.test(f)); };
  const shown = folder();
  commitRecords(shown, { show: true });
  assert.deepEqual(taken(shown), ['review/attention.json', 'review/provenance.yaml']);
  assert.equal(fs.existsSync(path.join(shown, '.gitignore')), false, 'without a change that is left to commit');
  const kept = folder();
  write(kept, '.gitignore', 'spec/\n');
  commitRecords(kept);
  assert.deepEqual(taken(kept), []);
  assert.equal(fs.readFileSync(path.join(kept, '.gitignore'), 'utf8'), 'spec/\n');
});
