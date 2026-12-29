// Checks a review couldn't make and that may wait: which can be marked, what
// that lets through, and where they stay in sight.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { whyItWaits } from '../goes-ahead.mjs';
import adapter from '../review-adapter.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'owed-checks-')); temps.push(d); return d; };
const PEOPLE = temp();
mkdirSync(path.join(PEOPLE, 'tester'));
writeFileSync(path.join(PEOPLE, 'tester/profile.md'), '# tester\n\n| Area | Specialist | Decides alone |\n| --- | --- | --- |\n| Security | Specialist agent: security | Yes |\n| Cases | Specialist agent: test adequacy | No |\n');
Object.assign(process.env, { REVIEWERS_ROOT: PEOPLE, REVIEWER: 'tester' });

const LIMIT = { what: 'Whether the limit holds', on: ['workflow.limits.cancelled'], why: 'It needs the stand-in for the runner.' };
const ANY = { what: 'Anything a run would have shown', why: 'It cannot be run here yet.' };
function folder(notChecked = [LIMIT], record = null) {
  const dir = path.join(temp(), 'release-rooms');
  cpSync(path.join(HERE, 'fixtures/workflow'), dir, { recursive: true });
  review(dir, notChecked);
  rate(dir);
  if (record) {
    const file = path.join(dir, 'review/provenance.yaml');
    writeFileSync(file, YAML.stringify({ ...YAML.parse(readFileSync(file, 'utf8')), ...record }));
  }
  return dir;
}
const factor = (value) => ({ value, why: 'For the test.' });
function rate(dir, leave = []) {
  const keys = Object.keys(YAML.parse(readFileSync(path.join(dir, 'review/provenance.yaml'), 'utf8'))).filter((k) => !leave.includes(k));
  const item = { factors: { decided: factor('no'), uncertainty: factor('low'), impact: factor('low'), leverage: factor('low') }, specialist: null, level: 'skip', route: 'reviewer', step: 4 };
  writeFileSync(path.join(dir, 'review/attention.json'), JSON.stringify({ version: 1, reviewer: 'tester', skill: 'spec-component', scope: 'release-rooms', rated: '2026-12-15', items: Object.fromEntries(keys.map((k) => [k, item])) }));
}
const review = (dir, notChecked, more = {}) => writeFileSync(path.join(dir, 'review/findings.yaml'), YAML.stringify({ package: 'release-rooms', mode: 'spec', reviewed: { commit: '4e1c9a7', date: '2026-12-15' }, 'not-checked': notChecked, findings: [], ...more }));
const run = (script, dir, ...args) => spawnSync(process.execPath, [path.join(HERE, '..', script), dir, ...args], { encoding: 'utf8' });
const owe = (dir, check, ...args) => run('owed-checks.mjs', dir, '--owe', check.what, '--waits-for', 'the stand-in', ...args);
const HARMLESS = ['--harmless', 'It only counts.'];
const unfinished = async (dir) => (await whyItWaits(dir)).filter((w) => /isn't finished/.test(w));
const page = (dir) => JSON.stringify(adapter.doc(adapter.load(dir).model));

test('a check that is owed holds nothing, and stays in sight until it was made', async () => {
  const dir = folder([LIMIT, ANY]);
  assert.equal((await unfinished(dir)).length, 2);
  assert.match(run('owed-checks.mjs', dir).stdout, /^UNCHECKED Whether the limit holds \(It needs[^]*\nUNCHECKED Anything/);
  const r = owe(dir, LIMIT, ...HARMLESS);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^OWED Whether the limit holds \(waits for the stand-in; harmless, on the agent's word: It only counts\.\)\nUNCHECKED Anything/);
  const why = await unfinished(dir);
  assert.equal(why.length, 1);
  assert.match(why[0], /couldn't check Anything/);
  assert.match(run('goes-ahead.mjs', dir).stdout, /^WAITS\n[^]*\nOWED Whether the limit holds \(waits for the stand-in; harmless, on the agent's word: It only counts\.\)$/m);
  assert.match(page(dir), /couldn\u2019t check Anything a run would have shown \(.*Still to be checked later: Whether the limit holds \(waits for the stand-in; harmless, on the agent's word: It only counts\.\)\./);

  // a later review that says nothing of it, and one that says it in other words
  review(dir, []);
  assert.deepEqual(await unfinished(dir), []);
  assert.match(run('goes-ahead.mjs', dir).stdout, /^OWED Whether the limit holds/m);
  assert.match(run('owed-checks.mjs', dir).stdout, /^OWED Whether the limit holds .*the last review doesn't list it/);
  review(dir, [{ ...LIMIT, why: 'The stand-in counts wrong.' }]);
  assert.equal((await unfinished(dir)).length, 1, 'what stopped it is something else now');

  assert.equal(run('owed-checks.mjs', dir, '--made', 'Something else').status, 1);
  assert.equal(run('owed-checks.mjs', dir, '--made', LIMIT.what).status, 0);
  assert.equal(existsSync(path.join(dir, 'review/owed-checks.yaml')), false);
});

test('what no safe test can show waits for its first real use, and nobody has to accept it', async () => {
  const dir = folder([LIMIT]);
  const r = owe(dir, LIMIT, '--only-in-use', 'No stand-in, sandbox or fake account can receive it.');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^OWED Whether the limit holds \(waits for the stand-in; no safe test, so only real use will show it: No stand-in/);
  assert.deepEqual(await unfinished(dir), []);
  const theirs = { 'workflow.limits.cancelled': { origin: 'specialist', specialist: 'security', decision: 'Five.', why: 'w', date: '2026-12-15' } };
  assert.equal(owe(folder([LIMIT], theirs), LIMIT, '--only-in-use', 'Nothing works.').status, 1, 'that specialist says whether it can wait');
  assert.equal(owe(folder([LIMIT]), LIMIT, '--only-in-use', 'x', ...HARMLESS).status, 2);
});

test('what a specialist decides on waits for that specialist, or the person', async () => {
  const theirs = { 'workflow.limits.cancelled': { origin: 'specialist', specialist: 'security', decision: 'Five.', why: 'w', date: '2026-12-15' } };
  for (const check of [LIMIT, ANY, { ...LIMIT, on: ['workflow.limits'] }, { ...LIMIT, on: ['workflow.starts', 'no such item'] }]) {
    const r = owe(folder([check], theirs), check, ...HARMLESS);
    assert.equal(r.status, 1, JSON.stringify(check));
    assert.match(r.stderr, /may be about workflow\.limits\.cancelled, which the security specialist decides on/);
  }
  assert.equal(owe(folder([{ ...LIMIT, on: ['workflow.starts'] }], theirs), LIMIT, ...HARMLESS).status, 0, 'it is about something else');
  for (const [by, status] of [['security', 0], ['person', 0], ['test-adequacy', 1], ['nobody', 1]]) {
    const dir = folder([LIMIT], theirs);
    assert.equal(owe(dir, LIMIT, '--agreed-by', by, '--decision', 'It can wait.').status, status, by);
    assert.equal((await unfinished(dir)).length, status, by);
  }
  // it became the specialist's after it was marked
  const dir = folder();
  owe(dir, LIMIT, ...HARMLESS);
  assert.deepEqual(await unfinished(dir), []);
  const file = path.join(dir, 'review/provenance.yaml');
  writeFileSync(file, YAML.stringify({ ...YAML.parse(readFileSync(file, 'utf8')), ...theirs }));
  assert.match((await unfinished(dir)).join(), /marked as owed, but it may be about workflow\.limits\.cancelled/);
  assert.doesNotMatch(run('goes-ahead.mjs', dir).stdout, /^OWED/m);
  assert.match(page(dir), /couldn\u2019t check Whether the limit holds/);
  assert.doesNotMatch(page(dir), /Still to be checked later/);
});

test('without a rating nothing says whether a specialist has to agree, so only one that does or the person can', () => {
  const dir = folder([LIMIT, ANY]);
  rate(dir, ['workflow.starts']);
  assert.equal(owe(dir, LIMIT, ...HARMLESS).status, 0, 'its own item is rated');
  assert.match(owe(dir, ANY, ...HARMLESS).stderr, /may be about workflow\.starts, which isn't rated yet/);
  rmSync(path.join(dir, 'review/attention.json'));
  assert.match(owe(dir, LIMIT, ...HARMLESS).stderr, /nothing in the contract is rated yet/);
  const r = owe(dir, ANY, '--agreed-by', 'security', '--decision', 'It can wait.');
  assert.match(r.stdout, /OWED Anything .*waits for the stand-in; agreed by the security specialist\)/);
});

test('refuses a mark that leaves something out, and one on what no review listed', async () => {
  const dir = folder();
  for (const args of [['--owe', LIMIT.what], ['--owe', LIMIT.what, ...HARMLESS], ['--owe', LIMIT.what, '--waits-for', ' ', ...HARMLESS], ['--owe', LIMIT.what, '--waits-for', 'x'], ['--owe', LIMIT.what, '--waits-for', 'x', '--agreed-by', 'security'], ['--made', LIMIT.what, ...HARMLESS]]) {
    assert.equal(run('owed-checks.mjs', dir, ...args).status, 2, args.join(' '));
  }
  assert.match(owe(dir, ANY, ...HARMLESS).stderr, /doesn't list "Anything/);
  // a review that doesn't say what it left out
  review(dir, undefined);
  assert.equal(run('owed-checks.mjs', dir).stdout.trim(), 'NONE');
  assert.equal(owe(dir, { what: 'something it may not mention' }, ...HARMLESS).status, 1);
  review(dir, [LIMIT]);
  writeFileSync(path.join(dir, 'review/owed-checks.yaml'), YAML.stringify({ checks: [{ what: LIMIT.what }] }));
  assert.equal((await unfinished(dir)).length, 1);
  assert.match((await whyItWaits(dir)).join('\n'), /owed-checks\.yaml can't be read/);
});

test('the words about it are for the reader, who is told of it, and git never gets the mark', () => {
  const dir = folder([LIMIT], { 'workflow.limits.cancelled': { origin: 'own', added: 'words on its item' } });
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).stdout;
  for (const a of [['init', '-q'], ['config', 'user.name', 'T'], ['config', 'user.email', 't@example.com'], ['config', 'commit.gpgsign', 'false']]) git(...a);
  assert.doesNotMatch(run('commit-records.mjs', dir, '--show-verdicts').stdout, /words on its item/);
  assert.equal(owe(dir, LIMIT, ...HARMLESS).status, 0);
  assert.doesNotMatch(git('status', '--porcelain', '-uall'), /owed-checks/);
  assert.match(run('commit-records.mjs', dir).stdout, /workflow\.limits\.cancelled/, 'not before it is read');
  assert.match(run('commit-records.mjs', dir, '--show-verdicts').stdout, /words on its item[^]*\nOWED [^]*not-checked: Whether the limit holds[^]*waits-for: the stand-in/);
  const done = run('commit-records.mjs', dir, '--with-text');
  assert.match(done.stdout, /^COMMITTED/m, done.stderr);
  assert.match(git('show', 'HEAD:review/provenance.yaml'), /words on its item/);
  assert.doesNotMatch(git('log', '-p', '--all'), /Whether the limit|stand-in for/);
});
