// When a contract goes ahead without the person, and what holds it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { textSum } from 'review-viewer/attention.mjs';
import { stamp } from 'review-viewer/finding-records.mjs';
import adapter from '../review-adapter.mjs';
import { beforeRating, whyItWaits } from '../goes-ahead.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RATER = [process.env.ATTENTION_RATER_DIR, path.resolve(HERE, '../../../attention-rater')].find((d) => d && existsSync(path.join(d, 'scripts/apply-rule.mjs')));
const skip = RATER ? false : 'needs the attention-rater skill';
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'goes-ahead-')); temps.push(d); return d; };
const PEOPLE = temp();
mkdirSync(path.join(PEOPLE, 'tester'));
writeFileSync(path.join(PEOPLE, 'tester/profile.md'), '# tester\n');
Object.assign(process.env, { REVIEWERS_ROOT: PEOPLE, REVIEWER: 'tester' });

const factor = (value) => ({ value, why: 'For the test' });
const FACTORS = {
  review: { decided: { ...factor('no'), origin: 'own' }, uncertainty: factor('high'), impact: factor('high'), leverage: factor('high') },
  skip: { decided: { ...factor('no'), origin: 'own' }, uncertainty: factor('low'), impact: factor('low'), leverage: factor('low') },
};
const rating = (level, specialist = null) => ({ factors: FACTORS[level], specialist, level, route: specialist ? `specialist:${specialist}` : 'reviewer', step: 4 });
const CHOICE = 'workflow.limits.cancelled';
const PLAIN = 'workflow.steps.read-replies';

// The workflow fixture, everything rated Skip and its review finished, but for what is given.
function folder({ rated = {}, unrated = [], findings = [], mode = 'spec', findingLevel = 'skip', answers = null, questions = null, reviewer = 'tester', reviewed = true, noted = true, notChecked = undefined, after = null } = {}) {
  const dir = path.join(temp(), 'release-rooms');
  cpSync(path.join(HERE, 'fixtures/workflow'), dir, { recursive: true });
  const put = (file, value) => writeFileSync(path.join(dir, 'review', file), value);
  const keys = Object.keys(YAML.parse(readFileSync(path.join(dir, 'review/provenance.yaml'), 'utf8'))).filter((k) => !unrated.includes(k));
  const of = (items, more = {}) => JSON.stringify({ version: 1, reviewer, skill: 'spec-component', scope: 'release-rooms', rated: '2026-12-15', ...more, items });
  if (noted) beforeRating(dir);
  put('attention.json', of(Object.fromEntries(keys.map((k) => [k, rated[k] ?? rating('skip')]))));
  if (reviewed) {
    const text = YAML.stringify({ package: 'release-rooms', mode, reviewed: { commit: '4e1c9a7', dirty: false, date: '2026-12-15' }, ...(notChecked === undefined ? {} : { 'not-checked': notChecked }), findings });
    put('findings.yaml', text);
    put('findings-attention.json', of(Object.fromEntries(findings.map((f) => [`finding:${f.id}`, rating(findingLevel)])), { of: textSum(text) }));
  }
  if (answers) put('answers.yaml', YAML.stringify({ answers: stamp(adapter.targets(adapter.load(dir).model), [], answers) }));
  if (questions) put('questions.yaml', YAML.stringify({ questions }));
  after?.(dir);
  return dir;
}
const contract = (change) => (dir) => {
  const file = path.join(dir, 'spec/workflow.yaml');
  const text = readFileSync(file, 'utf8');
  assert.notEqual(change(text), text);
  writeFileSync(file, change(text));
};
const STATEMENTS = 'spec/plan/room-booking/spec/requirements.yaml';
const rewrite = (dir, rel, change) => {
  const file = path.join(dir, rel);
  const text = readFileSync(file, 'utf8');
  assert.notEqual(change(text), text);
  writeFileSync(file, change(text));
};
const FINDING = { id: 'too-many', kind: 'spec', severity: 'low', text: 'It is too many.', cite: ['spec/workflow.yaml:1'], breaks: CHOICE };

test('goes ahead when everything is rated Skip and the review found nothing', { skip }, async () => {
  assert.deepEqual(await whyItWaits(folder()), []);
});

test('goes ahead once the person decided what was rated Look', { skip }, async () => {
  assert.deepEqual(await whyItWaits(folder({ rated: { [CHOICE]: rating('review') }, answers: [{ note: CHOICE, verdict: 'accept' }] })), []);
});

test('goes ahead once each finding is dealt with', { skip }, async () => {
  assert.deepEqual(await whyItWaits(folder({ findings: [FINDING], answers: [{ finding: 'too-many', outcome: 'It is five now.', status: 'fixed' }] })), []);
  const fixed = { outcome: 'It is five now.', status: 'fixed' };
  assert.deepEqual(await whyItWaits(folder({ findings: [FINDING], findingLevel: 'review', answers: [{ finding: 'too-many', verdict: 'accept', ...fixed }] })), [], 'they agreed with it');
  assert.deepEqual(await whyItWaits(folder({ findings: [FINDING], findingLevel: 'review', answers: [{ at: 'findings', verdict: 'accept' }, { finding: 'too-many', ...fixed }] })), [], 'they agreed with the list');
});

const HELD = {
  'its review is not finished': [{ reviewed: false }, /isn't finished/],
  'the review was of the code': [{ mode: 'code' }, /isn't from a review of the contract/],
  'a choice is rated Look': [{ rated: { [CHOICE]: rating('review') } }, /limits\.cancelled: rated Look/],
  'an item that is no choice is rated Look': [{ rated: { [PLAIN]: rating('review') } }, /read-replies: rated Look/],
  'an item is not rated': [{ unrated: [PLAIN] }, /read-replies: not rated/],
  'an item waits for a specialist': [{ rated: { [CHOICE]: rating('review', 'security') } }, /waits for the security specialist/],
  'a finding is still to be worked on': [{ findings: [FINDING] }, /finding too-many: still to be worked on/],
  'a finding waits for the person': [{ findings: [FINDING], findingLevel: 'review' }, /finding too-many: rated Look/],
  'a comment has not been dealt with': [{ answers: [{ note: CHOICE, comment: 'Why five?' }] }, /limits\.cancelled: what the person wrote/],
  'a question has no answer': [{ questions: [{ id: 'q1', note: CHOICE, text: 'Why five?', status: 'open' }] }, /limits\.cancelled: the person's question/],
  'an item is in no record and was never rated': [{ after: contract((text) => `${text}  no-rooms:\n    when: The list of rooms is empty.\n    exit-code: 11\n`) }, /workflow\.failures\.no-rooms: nothing records where it came from[^]*workflow\.failures\.no-rooms: not rated/],
  'there is a finding on the plan': [{ after: (dir) => { mkdirSync(path.join(dir, 'findings')); writeFileSync(path.join(dir, 'findings/one.md'), 'SECRET'); } }, /findings\/ holds one\.md/],
  'a comment on the findings has no outcome': [{ findings: [FINDING], answers: [{ finding: 'too-many', outcome: 'Five now.', status: 'fixed' }, { at: 'findings', comment: 'What about the rest?' }] }, /findings: what the person wrote/],
  'the checker finds an error': [{ after: contract((text) => text.replace('    exit-code: 10', '    exit-code: 3')) }, /the checker refuses the contract: Layout: /],
  'the contract changed after it was rated': [{ after: contract((text) => text.replace('at-most: 5\n', 'at-most: 50\n')) }, /^the contract, a slice or a contract copied into it changed after it was rated/m],
  'a slice changed after it was rated': [{ after: (dir) => rewrite(dir, STATEMENTS, (t) => `${t}\n# one more line\n`) }, /changed after it was rated/],
  'a contract copied into it changed after it was rated': [{ after: (dir) => rewrite(dir, 'spec/contracts/room-booking-service/schema.graphql', (t) => `${t}\n# one more line\n`) }, /^the contract, a slice or a contract copied into it changed after it was rated/m],
  'its review could not check something': [{ notChecked: [{ what: 'Whether two starts\n  can meet', why: 'No program yet.' }, { what: 'The no-gos', why: 'No plan-context.' }] }, /it couldn't check Whether two starts can meet \(No program yet\.\)\n.*it couldn't check The no-gos/],
  'what its review could not check is not a list': [{ notChecked: 'nothing' }, /not-checked is a list/],
  'something unchecked has no reason': [{ notChecked: [{ what: 'The no-gos' }] }, /not-checked 1: it says what wasn't checked and why/],
  'the findings do not say what was reviewed': [{ after: (dir) => rewrite(dir, 'review/findings.yaml', () => 'findings: []\n') }, /doesn't say what was reviewed \(mode[^]*doesn't say which version was reviewed/],
  'nobody noted what was rated': [{ noted: false }, /can't be told whether the contract changed after it was rated/],
  'the change was noted, and not rated': [{ after: (dir) => { contract((text) => text.replace('at-most: 5\n', 'at-most: 50\n'))(dir); beforeRating(dir); } }, /noted for a rating that hasn't been made/],
  'an agent called a finding moot that was rated Look': [{ findings: [FINDING], findingLevel: 'review', answers: [{ finding: 'too-many', outcome: 'It no longer applies.', status: 'moot' }] }, /finding too-many: an agent called it moot, and it was rated Look/],
  'an agent called it moot after the person agreed with it': [{ findings: [FINDING], findingLevel: 'review', answers: [{ finding: 'too-many', verdict: 'accept', outcome: 'It no longer applies.', status: 'moot' }] }, /finding too-many: an agent called it moot/],
  'an agent fixed a finding rated Look that nobody agreed with': [{ findings: [FINDING], findingLevel: 'review', answers: [{ finding: 'too-many', outcome: 'It is five now.', status: 'fixed' }] }, /finding too-many: an agent called it fixed, and it was rated Look: the person agrees/],
  'it was rated for someone else': [{ reviewer: 'other' }, /made for other, and the reviewer is tester/],
};
for (const [what, [options, says]] of Object.entries(HELD)) {
  test(`waits while ${what}`, { skip }, async () => {
    assert.match((await whyItWaits(folder(options))).join('\n'), says);
  });
}

test('goes ahead with a finding rated Skip that turned out moot', { skip }, async () => {
  assert.deepEqual(await whyItWaits(folder({ findings: [FINDING], answers: [{ finding: 'too-many', outcome: 'It no longer applies.', status: 'moot' }] })), []);
});

test('approving a draft is no change to what was rated, and noting the same contract again asks for no new rating', { skip }, async () => {
  const draft = (dir, from, to) => renameSync(path.join(dir, 'spec', from), path.join(dir, 'spec', to));
  assert.deepEqual(await whyItWaits(folder({ after: (dir) => { draft(dir, 'workflow.yaml', 'workflow.draft.yaml'); beforeRating(dir); draft(dir, 'workflow.draft.yaml', 'workflow.yaml'); } })), []);
});

test('goes ahead when its review left nothing unchecked', { skip }, async () => {
  assert.deepEqual(await whyItWaits(folder({ notChecked: [] })), []);
});

const ratingsIn = (dir) => JSON.parse(readFileSync(path.join(dir, 'review/attention.json'), 'utf8'));
// Rates some items again: `change` is what the rater does to each one's entry.
const rate = (dir, keys, change) => {
  const r = ratingsIn(dir);
  for (const k of keys) change(r.items[k], k);
  writeFileSync(path.join(dir, 'review/attention.json'), JSON.stringify(r));
};
const otherWords = (entry) => { entry.factors.impact.why = 'Looked at again'; };

test('an item that changed needs a rating of its own, whatever became of the others', { skip }, async () => {
  const dir = folder({ after: contract((text) => text.replace('at-most: 5\n', 'at-most: 50\n')) });
  const due = beforeRating(dir);
  assert.deepEqual([...due.keys()], [CHOICE]);
  rate(dir, [PLAIN], otherWords);
  const why = await whyItWaits(dir);
  assert.equal(why.length, 1, why.join('\n'));
  assert.match(why[0], /^workflow\.limits\.cancelled: it changed, and its rating is still the one from before/);
  assert.deepEqual([...beforeRating(dir)], [...due], 'noting it again changes nothing');
  const same = readFileSync(path.join(dir, 'review/attention.json'), 'utf8');
  rate(dir, [CHOICE], (entry) => { entry.of = due.get(CHOICE); });
  assert.deepEqual(await whyItWaits(dir), [], 'the rater says it looked, and the rating is the same');
  writeFileSync(path.join(dir, 'review/attention.json'), same);
  rate(dir, [CHOICE], (entry) => { entry.of = 'of-another-text-'; delete entry.level; });
  rate(dir, [CHOICE], (entry) => { entry.level = 'skip'; otherWords(entry); });
  assert.deepEqual(await whyItWaits(dir), [], 'another rating');
});

test('a requirement that changed asks for a new rating of what serves it, and of nothing else', { skip }, async () => {
  const dir = folder({ after: (d) => rewrite(d, STATEMENTS, (t) => t.replace(/(not-all-at-once: >?\s*)/, '$1At most a few. ')) });
  const due = [...beforeRating(dir).keys()];
  assert.ok(due.includes(CHOICE), due.join());
  assert.ok(!due.includes(PLAIN), due.join());
});

// The example service, committed with rooms that belong to a tenant, then edited.
function shares({ provenance = '', committed = '', room = (t) => t.replace('properties:\n', 'belongs-to: every-tenant\nproperties:\n'), git = true, draft = false, was = (t) => t, renamed = null } = {}) {
  const dir = path.join(temp(), 'room-booking-service');
  cpSync(path.join(HERE, '../../references/example/room-booking-service'), dir, { recursive: true });
  const record = path.join(dir, 'review/provenance.yaml');
  const entity = path.join(dir, 'spec/entities/room.yaml');
  const base = YAML.parse(readFileSync(record, 'utf8'));
  const write = (more) => writeFileSync(record, YAML.stringify({ ...base, ...YAML.parse(more || '{}') }));
  const text = was(readFileSync(entity, 'utf8').replace(/\r\n/g, '\n'));
  writeFileSync(entity, text);
  write(committed);
  if (git) for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x']]) assert.equal(spawnSync('git', args, { cwd: dir }).status, 0);
  if (renamed) rmSync(entity);
  writeFileSync(renamed ? path.join(dir, `spec/entities/${renamed}.yaml`) : draft ? entity.replace('.yaml', '.draft.yaml') : entity, room(text));
  write(provenance);
  return dir;
}
const YES = "entities.room:\n  origin: told\n  quote: Yes, share the rooms.\n  date: 2026-12-20\n";
const WANTS_YES = /entities\.room: it belonged to a tenant and every tenant would share it, and nothing records that the person said yes to that/;

test("waits while what a tenant kept becomes shared without the person's yes", { skip }, async () => {
  const why = async (options) => (await whyItWaits(shares(options), { modify: options?.modify })).join('\n');
  assert.match(await why(), WANTS_YES);
  assert.match(await why({ draft: true, git: false }), WANTS_YES, 'from the final a draft replaces');
  assert.match(await why({ provenance: YES, committed: YES }), WANTS_YES, 'an answer from before is not one to this');
  assert.match(await why({ provenance: 'entities.room:\n  origin: from-solution\n  requirements: [room-booking:requirements.rooms.manage]\n' }), WANTS_YES, 'a requirement is no yes');
  assert.match(await why({ git: false, modify: true }), /entities\.room: every tenant shares it, and it can't be told whether it belonged to a tenant before/);
  assert.match(await why({ renamed: 'space' }), /entities\.space: every tenant shares it, and entities\.room, which belonged to a tenant, is gone/);
  const global = (t) => t.replace('properties:\n', 'belongs-to: global\nproperties:\n');
  assert.match(await why({ room: global }), /entities\.room: it belonged to a tenant and every tenant would have it, and nothing records/);
  for (const fine of [{ room: global, provenance: YES }, { was: global, room: (t) => t }, { was: global, room: (t) => t.replace('global', 'every-tenant') }, { provenance: YES }, { git: false }, { room: (t) => t }, { was: (t) => t.replace('properties:\n', 'belongs-to: every-tenant\nproperties:\n'), room: (t) => t }]) assert.doesNotMatch(await why(fine), /belonged to a tenant|tenant (shares|has) it/, JSON.stringify(fine));
});

test('the command says which, and exits by it', { skip }, () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(HERE, '../goes-ahead.mjs'), ...args], { encoding: 'utf8' });
  const ahead = run(folder());
  assert.deepEqual([ahead.status, ahead.stdout.trim()], [0, 'GOES AHEAD'], ahead.stderr);
  const waits = run(folder({ reviewed: false }));
  assert.equal(waits.status, 3);
  assert.match(waits.stdout, /^WAITS\n  its review/);
  assert.equal(run().status, 2);
  const changed = folder({ after: contract((text) => text.replace('at-most: 5\n', 'at-most: 50\n')) });
  assert.match(run(changed, '--before-rating').stdout, /^NOTED .*\n  workflow\.limits\.cancelled \[of [\w-]{16}\]\n$/);
  assert.equal(run(path.join(temp(), 'nothing')).status, 1);
});
