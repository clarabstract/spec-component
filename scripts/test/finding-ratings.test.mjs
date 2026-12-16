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

function folder({ found = FOUND, rated = {}, answers = null, extra = {} } = {}) {
  const dir = path.join(temp(), 'pkg');
  cpSync(path.join(HERE, 'fixtures/library'), dir, { recursive: true });
  mkdirSync(path.join(dir, 'review'), { recursive: true });
  const text = YAML.stringify({ package: 'pkg', mode: 'spec', reviewed: { commit: '4e1c9a7', dirty: false, date: '2026-12-15' }, findings: found });
  writeFileSync(path.join(dir, 'review/findings.yaml'), text);
  writeFileSync(path.join(dir, 'review/findings-attention.json'), JSON.stringify({
    version: 1, reviewer: 'tester', skill: 'spec-reviewer', scope: 'pkg', rated: '2026-12-15', of: textSum(text), ...extra,
    items: Object.fromEntries(Object.entries(rated).map(([id, l]) => [`finding:${id}`, { factors: RATED[l], specialist: null, level: LEVEL[l], route: 'reviewer', step: 4 }])),
  }));
  if (answers) writeFileSync(path.join(dir, 'review/answers.yaml'), YAML.stringify({ answers }));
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
  assert.match(s.text, /rated Skip go ahead/);
  assert.deepEqual(s.accepts, ['verdict', 'comment'], 'one list to approve');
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
  assert.deepEqual(RECORDS, ['review/provenance.yaml', 'review/attention.json']);
});

test('the findings command, with the rater\'s own rule: Skip goes ahead while the rest waits, and corrections and dismissals count', { skip: !RATER && 'no attention-rater skill' }, () => {
  const out = run('findings', folder({ rated: RATINGS, answers: [{ finding: 'code-one', factors: { impact: 'high', leverage: 'high' } }, { finding: 'spec-low-skip', verdict: 'overrule' }] })).stdout;
  const word = Object.fromEntries(out.trim().split('\n').slice(0, -1).map((l) => l.split(' ').slice(0, 2).reverse()));
  assert.deepEqual(word, { 'spec-low-look': 'WAIT', 'spec-high-skip': 'GO', 'spec-high-maybe': 'WAIT', 'spec-low-skip': 'DISMISSED', 'spec-unrated': 'WAIT', 'spec-high-look': 'WAIT', 'plan-one': 'GO', 'plan-two': 'WAIT', 'code-one': 'WAIT' });
  assert.match(out, /^WAITING FOR THE REVIEWER: 6$/m);
  const all = Object.fromEntries(FOUND.map((x) => [x.id, 'skip']));
  assert.match(run('findings', folder({ rated: all })).stdout, /^WAITING FOR THE REVIEWER: none$/m);
});

test('the rater\'s script ties the ratings to the findings, and calibrate logs a correction of one', { skip: !RATER && 'no attention-rater skill' }, () => {
  const dir = folder({ rated: RATINGS, extra: { of: undefined }, answers: [{ finding: 'spec-high-skip', factors: { impact: 'high' } }] });
  const file = path.join(dir, 'review/findings-attention.json');
  const r = spawnSync(process.execPath, [path.join(RATER, 'scripts/apply-rule.mjs'), file, '--of', path.join(dir, 'review/findings.yaml')], { encoding: 'utf8' });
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
  const left = () => selectReview(adapter.targets(adapter.load(dir).model), { answers, attention: null }).rows.map((r) => r.id);
  for (const k of Object.keys(record)) if (record[k].origin !== 'told') record[k] = { origin: 'told', quote: 'yes', date: '2026-12-15' };
  writeFileSync(file, YAML.stringify(record));
  assert.deepEqual(left(), [], 'everything is settled');
  writeFileSync(file, YAML.stringify({ ...record, parseRoomCode: { origin: 'built-on', on: 'other', added: 'an empty code is refused' } }));
  assert.deepEqual(left(), ['note:parseRoomCode']);
});
