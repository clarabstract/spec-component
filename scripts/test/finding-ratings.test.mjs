// spec-reviewer's findings on the review page: in groups by what they are
// about, ordered by their ratings (review/findings-attention.json), and what
// the `findings` and `calibrate` commands make of them with the
// attention-rater skill's own rule.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { textSum } from 'review-viewer/attention.mjs';
import { stamp } from 'review-viewer/finding-records.mjs';
import { startServer } from 'review-viewer/review-server.mjs';
import { selectReview } from 'review-viewer/select-review.mjs';
import adapter from '../review-adapter.mjs';
import { RECORDS } from '../commit-records.mjs';
import { contractDoc } from '../review-doc.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'review-server.mjs');
const RATER = [process.env.ATTENTION_RATER_DIR, path.resolve(HERE, '../../../attention-rater')].find((d) => d && existsSync(path.join(d, 'scripts/apply-rule.mjs')));
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'finding-ratings-')); temps.push(d); return d; };

// the reviewer the ratings are for, and the specialists that decide alone, whatever is set on the machine
const PEOPLE = temp();
mkdirSync(path.join(PEOPLE, 'tester'));
writeFileSync(path.join(PEOPLE, 'tester/profile.md'), '| Area | Specialist | Decides alone |\n| --- | --- | --- |\n| Auth | Specialist agent: security | Yes |\n');
Object.assign(process.env, { REVIEWERS_ROOT: PEOPLE, REVIEWER: 'tester' });

const f = (id, kind, severity, over = {}) => ({ id, kind, severity, text: `${id} is wrong.`, cite: ['spec/api.d.ts:1'], breaks: 'parseRoomCode', ...over });
const FOUND = [
  f('spec-low-look', 'spec', 'low'), f('spec-high-skip', 'spec', 'high'), f('spec-high-maybe', 'spec', 'high'), f('spec-low-skip', 'spec', 'low'), f('spec-unrated', 'spec', 'low'), f('spec-high-look', 'spec', 'high'),
  f('plan-one', 'plan', 'high', { solution: 'room-booking' }), f('plan-two', 'plan', 'low', { solution: 'day-plan' }),
  f('code-one', 'code', 'medium'),
];
const factor = (value) => ({ value, why: 'For the test' });
const RATED = { // by the rule: uncertainty high is review, low with leverage high and impact medium is maybe
  look: { decided: { ...factor('no'), origin: 'own' }, uncertainty: factor('high'), impact: factor('high'), leverage: factor('high') },
  maybe: { decided: { ...factor('no'), origin: 'own' }, uncertainty: factor('low'), impact: factor('medium'), leverage: factor('high') },
  skip: { decided: { ...factor('no'), origin: 'own' }, uncertainty: factor('low'), impact: factor('low'), leverage: factor('low') },
};
const LEVEL = { look: 'review', maybe: 'maybe', skip: 'skip' };

// `routed`: finding id -> the specialist its rating sends it to
function folder({ found = FOUND, rated = {}, routed = {}, answers = null, extra = {} } = {}) {
  const dir = path.join(temp(), 'pkg');
  cpSync(path.join(HERE, 'fixtures/library'), dir, { recursive: true });
  mkdirSync(path.join(dir, 'review'), { recursive: true });
  const text = YAML.stringify({ package: 'pkg', mode: 'spec', reviewed: { commit: '4e1c9a7', dirty: false, date: '2026-12-15' }, findings: found, 'not-checked': [] });
  writeFileSync(path.join(dir, 'review/findings.yaml'), text);
  writeFileSync(path.join(dir, 'review/findings-attention.json'), JSON.stringify({
    version: 1, reviewer: 'tester', skill: 'spec-reviewer', scope: 'pkg', rated: '2026-12-15', of: textSum(text), ...extra,
    items: Object.fromEntries(Object.entries(rated).map(([id, l]) => [`finding:${id}`, { factors: RATED[l], specialist: routed[id] ?? null, level: LEVEL[l], route: routed[id] ? `specialist:${routed[id]}` : 'reviewer', step: 4 }])),
  }));
  if (answers) writeFileSync(path.join(dir, 'review/answers.yaml'), YAML.stringify({ answers: stamp(adapter.targets(adapter.load(dir).model), [], answers) }));
  return dir;
}
const section = (dir) => contractDoc(adapter.load(dir).model).sections[0];
const ids = (b) => b.items.map((i) => i.title);
const run = (...args) => {
  const r = spawnSync(process.execPath, [SERVER, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r;
};
const RATINGS = { 'spec-low-look': 'look', 'spec-high-skip': 'skip', 'spec-high-maybe': 'maybe', 'spec-low-skip': 'skip', 'spec-high-look': 'look', 'plan-one': 'skip', 'plan-two': 'look', 'code-one': 'skip' };

test('findings are in groups by what they are about: Look, the unrated, Maybe, then Skip, the more severe first', () => {
  const s = section(folder({ rated: RATINGS }));
  assert.deepEqual(s.blocks.map((b) => b.title), ['About the contract', 'About the code', 'About the plan']);
  assert.deepEqual(ids(s.blocks[0]), ['spec-high-look', 'spec-low-look', 'spec-unrated', 'spec-high-maybe', 'spec-high-skip', 'spec-low-skip']);
  assert.deepEqual(ids(s.blocks[2]), ['plan-two', 'plan-one']);
  assert.match(s.blocks[2].text, /the plans for `day-plan` and `room-booking`/);
  assert.match(s.text, /rated Skip or Maybe go ahead/);
  assert.deepEqual(s.accepts, ['verdict', 'comment'], 'one list to approve');
});

test('a finding without a rating says so where the rating would be, and severity is a detail, never a pill', () => {
  const items = section(folder({ rated: RATINGS })).blocks[0].items;
  const tags = (id) => items.find((i) => i.title === id).tags.map((t) => t.text);
  assert.deepEqual(tags('spec-unrated'), ['contract', 'Not rated']);
  assert.deepEqual(tags('spec-high-skip'), ['contract']);
  assert.match(items.find((i) => i.title === 'spec-high-skip').fields.find((x) => x.label === 'Severity').value, /^high,/);
});

test('a group with nothing in it is left out, and one alone keeps its heading; unrated, nothing is said of Skip', () => {
  const s = section(folder({ found: [f('only', 'plan', 'low', { solution: 'room-booking' })] }));
  assert.deepEqual(s.blocks.map((b) => b.title), ['About the plan']);
  assert.match(s.blocks[0].text, /the plan for `room-booking` is the problem/);
  assert.doesNotMatch(s.text, /Skip/);
  assert.deepEqual(section(folder({ found: [] })).blocks, []);
});

test('ratings of an earlier run of findings aren\'t used', () => {
  const dir = folder({ rated: RATINGS, extra: { of: textSum('an earlier run') } });
  assert.ok(adapter.load(dir).model.findings.findings.every((x) => x.level === null));
  const r = run('findings', dir);
  assert.match(r.stdout, /WAIT spec-high-skip \(a contract finding\): not rated/);
  assert.match(r.stderr, /wasn't made from review\/findings\.yaml as it is now/);
});

test('git keeps the contract\'s ratings and never the findings\' (the findings are left out too)', () => {
  assert.deepEqual(RECORDS, ['review/provenance.yaml', 'review/attention.json', 'review/verdicts.yaml', 'review/ticks.yaml', 'review/rated-contract.json']);
  assert.equal(RECORDS.some((record) => /findings/.test(record)), false);
});

test('the findings command, with the rater\'s own rule: Skip and Maybe go ahead while the rest waits, and corrections and dismissals count', { skip: !RATER && 'no attention-rater skill' }, () => {
  const out = run('findings', folder({ rated: RATINGS, answers: [{ finding: 'code-one', factors: { impact: 'high', leverage: 'high' } }, { finding: 'spec-low-skip', verdict: 'overrule' }] })).stdout;
  const word = Object.fromEntries(out.trim().split('\n').filter((l) => /^[A-Z]+ [a-z]/.test(l)).map((l) => l.split(' ').slice(0, 2).reverse()));
  assert.deepEqual(word, { 'spec-low-look': 'WAIT', 'spec-high-skip': 'GO', 'spec-high-maybe': 'GO', 'spec-low-skip': 'DISMISSED', 'spec-unrated': 'WAIT', 'spec-high-look': 'WAIT', 'plan-one': 'GO', 'plan-two': 'WAIT', 'code-one': 'WAIT' });
  assert.match(out, /^WAITING FOR THE REVIEWER: 5$/m);
  const all = Object.fromEntries(FOUND.map((x) => [x.id, 'skip']));
  assert.match(run('findings', folder({ rated: all })).stdout, /^WAITING FOR THE REVIEWER: none$/m);
});

test('the rater\'s script ties the ratings to the findings, and calibrate logs a correction of one', { skip: !RATER && 'no attention-rater skill' }, () => {
  const dir = folder({ rated: RATINGS, extra: { of: undefined }, answers: [{ finding: 'spec-high-skip', factors: { impact: 'high' } }] });
  const file = path.join(dir, 'review/findings-attention.json');
  const rule = (...args) => spawnSync(process.execPath, [path.join(RATER, 'scripts/apply-rule.mjs'), ...args, '--of', path.join(dir, 'review/findings.yaml')], { encoding: 'utf8' });
  const r = rule(file, '--sum', rule().stdout.trim());
  assert.equal(r.status, 0, r.stderr);
  assert.match(run('findings', dir).stdout, /GO spec-high-skip/);
  const root = temp();
  mkdirSync(path.join(root, 'tester'));
  run('calibrate', dir, '--reviewers-root', root, '--reviewer', 'tester');
  const line = JSON.parse(readFileSync(path.join(root, 'tester/calibration.jsonl'), 'utf8').trim());
  assert.deepEqual([line.item, line.factor, line.from, line.to, line.skill], ['finding:spec-high-skip', 'impact', 'low', 'high', 'spec-reviewer']);
});

// A fix that settles something the reviewer hasn't decided: a choice on the changed item, whatever became of the list.
test('a choice recorded after the list was approved still waits for the reviewer, and its rating decides like any other', () => {
  const answers = [{ at: 'findings', verdict: 'accept' }, { finding: 'spec-high-look', outcome: 'parseRoomCode now refuses an empty code.', status: 'fixed' }];
  const dir = folder({ rated: RATINGS, answers });
  const file = path.join(dir, 'review/provenance.yaml');
  const record = YAML.parse(readFileSync(file, 'utf8'));
  const left = () => selectReview(adapter.targets(adapter.load(dir).model), { answers: answers.map((a) => ({ ...a, outdated: [] })), attention: null }).rows.map((r) => r.id);
  for (const k of Object.keys(record)) if (record[k].origin !== 'told') record[k] = { origin: 'told', quote: 'yes', date: '2026-12-15' };
  writeFileSync(file, YAML.stringify(record));
  assert.deepEqual(left(), [], 'everything is settled');
  writeFileSync(file, YAML.stringify({ ...record, parseRoomCode: { origin: 'built-on', on: 'other', added: 'an empty code is refused' } }));
  assert.deepEqual(left(), ['note:parseRoomCode']);
});

test('a comment is answered by an outcome that gives its sum back, and by no other', { skip: !RATER && 'no attention-rater skill' }, () => {
  const dir = folder({ rated: RATINGS, answers: [{ finding: 'spec-high-skip', comment: 'Leave it' }] });
  const line = (id) => said(run('findings', dir).stdout, id);
  assert.match(line('spec-high-skip'), /^ANSWER/);
  assert.match(run('outcome', dir, '--finding', 'spec-high-skip', '--status', 'fixed', '--text', 'Done.').stderr, /STILL HAS NO ANSWER/);
  assert.match(line('spec-high-skip'), /^ANSWER/);
  const sum = /^  COMMENT \[answers (\S+)\]: Leave it$/m.exec(run('findings', dir).stdout)[1];
  assert.doesNotMatch(run('outcome', dir, '--finding', 'spec-high-skip', '--answers', sum, '--status', 'not-fixed', '--text', 'Taken back.').stderr, /NO ANSWER/);
  assert.match(line('spec-high-skip'), /^WAIT .*handed back/);
});

test('a record of decisions that can\'t be read is said, and stops everything', () => {
  for (const name of ['findings-provenance.yaml', 'provenance.yaml']) {
    const dir = folder({ rated: RATINGS });
    writeFileSync(path.join(dir, 'review', name), 'finding:a: {origin: own\n  bad');
    const r = spawnSync(process.execPath, [SERVER, 'findings', dir], { encoding: 'utf8' });
    assert.equal(r.status, 1, name);
    assert.ok(r.stderr.includes(`review/${name}`), r.stderr);
  }
});

// ---- a second run, with what the first one left ----

const commit = (dir, ...flags) => {
  const git = (...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }).stdout.trim();
  if (!existsSync(path.join(dir, '.git'))) { git('init', '-q'); git('config', 'user.name', 'T'); git('config', 'user.email', 't@example.com'); git('config', 'commit.gpgsign', 'false'); }
  const r = spawnSync(process.execPath, [path.join(HERE, '../commit-records.mjs'), dir, ...flags], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { out: r.stdout, kept: git('show', 'HEAD:review/provenance.yaml') };
};
const said = (out, id) => out.split('\n').find((l) => new RegExp(`^[A-Z]+ ${id} `).test(l));

test('only a finding that counts as logged lets the other words in', () => {
  const dir = folder({ found: [f('small', 'spec', 'low'), f('done', 'spec', 'low')], rated: { small: 'skip', done: 'skip' } });
  writeFileSync(path.join(dir, 'review/provenance.yaml'), '# words on no item\nparseRoomCode:\n  origin: own\n  added: words on its item\n');
  const words = () => commit(dir, '--show-verdicts').out;
  run('outcome', dir, '--finding', 'done', '--status', 'fixed', '--text', 'Done.');
  assert.doesNotMatch(words(), /words on/, 'still to be worked on');
  run('outcome', dir, '--finding', 'small', '--status', 'logged', '--text', 'It is rare.');
  assert.match(words(), /words on no item[^]*\nLOGGED [^]*finding: small[^]*It is rare\./);
  assert.match(words(), /words on its item[^]*\nLOGGED /, 'to be read beside the finding');
  const { out, kept } = commit(dir, '--with-text');
  assert.match(kept, /words on its item/);
  assert.doesNotMatch(out, /small|rare/, 'nor what is said on the finding');

  // the same finding, in other words, rated higher or no small one
  const file = path.join(dir, 'review/provenance.yaml');
  writeFileSync(file, readFileSync(file, 'utf8').replace('words on no item', 'new words on no item'));
  assert.match(words(), /new words on no item/);
  for (const next of [folder({ found: [f('small', 'spec', 'low', { text: 'It is worse.' }), f('done', 'spec', 'low')], rated: { small: 'skip', done: 'skip' } }), folder({ found: [f('small', 'spec', 'low'), f('done', 'spec', 'low')], rated: { small: 'look', done: 'skip' } }), folder({ found: [f('small', 'spec', 'high'), f('done', 'spec', 'low')], rated: { small: 'skip', done: 'skip' } })]) {
    for (const name of ['findings.yaml', 'findings-attention.json']) cpSync(path.join(next, 'review', name), path.join(dir, 'review', name));
    assert.doesNotMatch(words(), /words on/);
  }
});

test('a decision and an outcome of the first run say nothing of the second, and git gets the decision only once its finding is settled and its words are read', () => {
  const found = [f('token-check', 'code', 'high'), f('other', 'code', 'low')];
  const dir = folder({ found, rated: { 'token-check': 'look', other: 'look' }, routed: { 'token-check': 'security' }, answers: [{ finding: 'other', verdict: 'accept' }] });
  const of = /\[of (\S+)\]/.exec(said(run('findings', dir).stdout, 'token-check'))[1];
  const record = path.join(dir, 'review/findings-provenance.yaml');
  writeFileSync(record, `finding:token-check:\n  origin: specialist\n  specialist: security\n  decision: refuse an expired token\n  why: w\n  checked: [x]\n  date: 2026-12-15\n  of: ${of}\n`);
  assert.match(said(run('findings', dir).stdout, 'token-check'), /^GO .*decided by the security specialist/);
  const held = commit(dir);
  assert.doesNotMatch(held.out, /MOVED/);
  assert.doesNotMatch(held.kept, /token-check|expired/);
  run('outcome', dir, '--finding', 'token-check', '--status', 'fixed', '--text', 'An expired token is refused.');
  assert.match(said(run('findings', dir).stdout, 'token-check'), /^DONE/);
  assert.match(commit(dir).out, /^HELD review\/findings-provenance\.yaml: finding:token-check \(a finding is open/m, 'the other one is');
  run('outcome', dir, '--finding', 'other', '--status', 'fixed', '--text', 'Done.');
  const read = commit(dir, '--show-verdicts');
  assert.match(read.out, /refuse an expired token/);
  assert.doesNotMatch(read.kept, /expired/);
  const settled = commit(dir, '--with-text');
  assert.match(settled.out, /^MOVED finding:token-check/m);
  assert.match(settled.kept, /refuse an expired token/);
  assert.equal(existsSync(record), false);

  // the second run: first in the same words, so the fix didn't hold but the decision stands
  const review = (name) => path.join(dir, 'review', name);
  const again = readFileSync(review('findings.yaml'), 'utf8').replace('4e1c9a7', '5f2d0b8');
  writeFileSync(review('findings.yaml'), again);
  writeFileSync(review('findings-attention.json'), JSON.stringify({ ...JSON.parse(readFileSync(review('findings-attention.json'), 'utf8')), of: textSum(again) }));
  assert.match(said(run('findings', dir).stdout, 'token-check'), /^GO/);

  // then the same id, about something else
  const next = folder({ found: [{ ...found[0], text: 'A token of another tenant is taken.' }, found[1]], rated: { 'token-check': 'look', other: 'look' } });
  for (const name of ['findings.yaml', 'findings-attention.json']) cpSync(path.join(next, 'review', name), path.join(dir, 'review', name));
  assert.match(said(run('findings', dir).stdout, 'token-check'), /^WAIT/);

  // laid out another way it is the same run: what is fixed stays so
  run('outcome', dir, '--finding', 'other', '--status', 'fixed', '--text', 'Done.');
  const run2 = YAML.parse(readFileSync(review('findings.yaml'), 'utf8'));
  const other = YAML.stringify({ ...run2, findings: run2.findings.map((x) => Object.fromEntries(Object.entries(x).reverse())) }, { lineWidth: 30 }).replace(/\n/g, '\r\n');
  writeFileSync(review('findings.yaml'), other);
  writeFileSync(review('findings-attention.json'), JSON.stringify({ ...JSON.parse(readFileSync(review('findings-attention.json'), 'utf8')), of: textSum(other) }));
  assert.match(said(run('findings', dir).stdout, 'other'), /^DONE/);
});

test('a specialist\'s entry on a finding its rating sends to no specialist doesn\'t let it go ahead', () => {
  const dir = folder({ found: [f('token-check', 'code', 'high')], rated: { 'token-check': 'look' } });
  const of = /\[of (\S+)\]/.exec(said(run('findings', dir).stdout, 'token-check'))[1];
  writeFileSync(path.join(dir, 'review/findings-provenance.yaml'), `finding:token-check:\n  origin: specialist\n  specialist: security\n  decision: d\n  why: w\n  checked: [x]\n  date: 2026-12-15\n  of: ${of}\n`);
  assert.match(said(run('findings', dir).stdout, 'token-check'), /^WAIT/);
});

test('an approved finding whose suggested fix, severity or citation then changes waits for the reviewer again', () => {
  const first = f('token-check', 'code', 'high', { suggest: 'Refuse it.' });
  const answers = [{ at: 'findings', verdict: 'accept' }];
  const rated = { 'token-check': 'look' };
  const dir = folder({ found: [first], rated, answers });
  assert.match(said(run('findings', dir).stdout, 'token-check'), /^GO/);
  for (const change of [{ suggest: 'Delete every token.' }, { severity: 'low' }, { cite: ['spec/api.d.ts:2'] }]) {
    const next = folder({ found: [{ ...first, ...change }], rated });
    for (const name of ['findings.yaml', 'findings-attention.json']) cpSync(path.join(next, 'review', name), path.join(dir, 'review', name));
    assert.match(said(run('findings', dir).stdout, 'token-check'), /^WAIT/, JSON.stringify(change));
  }
});

test('a refusal says why on this skill\'s page, which has its own copy of graphql', async () => {
  const s = await startServer(folder({ rated: RATINGS }), { adapter, out: () => {}, log: () => {}, watchFiles: false });
  try {
    const r = await fetch(`${s.url}graphql`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'mutation { answer(input: { target: "at:findings", verdict: "accept" }, seenVersion: "old") { target } }' }) });
    const { errors } = await r.json();
    assert.match(errors[0].message, /have changed since this page was drawn/);
    assert.equal(errors[0].extensions.code, 'CONFLICT');
  } finally {
    await s.close();
  }
});

test('a findings file that can\'t be read whole stops the command and says why on the page; one with none in it doesn\'t', () => {
  const bad = {
    'not YAML': ['findings: [', /not valid YAML/],
    empty: ['', /no list of findings/],
    'a list': ['- id: a\n', /no list of findings/],
    'no list': ['package: pkg\n', /no list of findings/],
    'a mapping': ['findings:\n  a: { id: a }\n', /no list of findings/],
    'a bad id': [YAML.stringify({ findings: [f('Bad Id', 'code', 'low'), f('ok', 'code', 'low')] }), /no kebab-case id/],
    'no id': [YAML.stringify({ findings: [{ kind: 'code', text: 'x' }] }), /no kebab-case id/],
    'an id twice': [YAML.stringify({ findings: [f('ok', 'code', 'low'), f('ok', 'code', 'high')] }), /used twice/],
    'no kind': [YAML.stringify({ findings: [{ id: 'ok', text: 'x' }] }), /kind should be/],
    'no text': [YAML.stringify({ findings: [{ id: 'ok', kind: 'code' }] }), /has no text/],
  };
  for (const [name, [text, why]] of Object.entries(bad)) {
    const dir = folder({ rated: { ok: 'skip' }, extra: { of: textSum(text) } });
    writeFileSync(path.join(dir, 'review/findings.yaml'), text);
    const r = spawnSync(process.execPath, [SERVER, 'findings', dir], { encoding: 'utf8' });
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, why, name);
    assert.doesNotMatch(r.stdout, /^GO|none/m, name);
    const { model } = adapter.load(dir);
    assert.match(section(dir).text, why, name);
    assert.ok(selectReview(adapter.targets(model), { answers: [], attention: null }).rows.some((x) => x.id === 'at:findings'), `${name}: the list is left`);
  }
  assert.match(run('findings', folder({ found: [] })).stdout, /WAITING FOR THE REVIEWER: none/);
  const none = folder();
  rmSync(path.join(none, 'review/findings.yaml'));
  const r = spawnSync(process.execPath, [SERVER, 'findings', none], { encoding: 'utf8' });
  assert.deepEqual([r.status, /There is no review\/findings\.yaml/.test(r.stderr)], [1, true], r.stderr);
});
