// When a contract goes ahead without the person, and what holds it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { textSum, toldEntry } from 'review-viewer/attention.mjs';
import { stamp } from 'review-viewer/finding-records.mjs';
import adapter from '../review-adapter.mjs';
import { beforeRating, sumsNow, whyItWaits } from '../goes-ahead.mjs';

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
  maybe: { decided: { ...factor('no'), origin: 'own' }, uncertainty: factor('medium'), impact: factor('low'), leverage: factor('medium') },
  skip: { decided: { ...factor('no'), origin: 'own' }, uncertainty: factor('low'), impact: factor('low'), leverage: factor('low') },
};
const rating = (level, specialist = null) => ({ factors: FACTORS[level], specialist, level, route: specialist ? `specialist:${specialist}` : 'reviewer', step: 4 });
const CHOICE = 'workflow.limits.cancelled';
const PLAIN = 'workflow.steps.read-replies';

// The workflow fixture, everything rated Skip and its review finished, but for what is given.
function folder({ rated = {}, unrated = [], findings = [], mode = 'spec', findingLevel = 'skip', answers = null, questions = null, reviewer = 'tester', reviewed = true, noted = true, notChecked = [], named = 'release-rooms', after = null } = {}) {
  const dir = path.join(temp(), 'release-rooms');
  cpSync(path.join(HERE, 'fixtures/workflow'), dir, { recursive: true });
  const put = (file, value) => writeFileSync(path.join(dir, 'review', file), value);
  const keys = Object.keys(YAML.parse(readFileSync(path.join(dir, 'review/provenance.yaml'), 'utf8'))).filter((k) => !unrated.includes(k));
  const of = (items, more = {}) => JSON.stringify({ version: 1, reviewer, skill: 'spec-component', scope: 'release-rooms', rated: '2026-12-15', ...more, items });
  const sums = beforeRating(dir);
  if (!noted) rmSync(path.join(dir, 'review/rated-contract.json'));
  put('attention.json', of(Object.fromEntries(keys.map((k) => [k, { ...(rated[k] ?? rating('skip')), of: sums.get(k) }]))));
  if (reviewed) {
    const text = YAML.stringify({ ...(named === null ? {} : { package: named }), mode, reviewed: { commit: '4e1c9a7', dirty: false, date: '2026-12-15' }, ...(notChecked === null ? {} : { 'not-checked': notChecked }), findings });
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

// what the page shows of a choice that is still the person's to make
const SAYS = { title: 'Five at most', gets: 'A mistake cancels few', costs: 'A long list takes days', alternative: { text: 'No limit', gets: 'One run', costs: 'A mistake cancels all' } };
const says = (dir) => rewrite(dir, 'review/provenance.yaml', (t) => { const p = YAML.parse(t); Object.assign(p[CHOICE], SAYS); return YAML.stringify(p); });

test('goes ahead with what is rated Maybe, and with a finding rated Maybe once it is fixed, not once an agent calls it moot', { skip }, async () => {
  assert.deepEqual(await whyItWaits(folder({ rated: { [CHOICE]: rating('maybe') }, after: says })), []);
  assert.match((await whyItWaits(folder({ rated: { [CHOICE]: rating('review') }, after: says }))).join(), /rated Look, and the person hasn't decided it$/);
  const finding = (status, findingLevel) => whyItWaits(folder({ findings: [FINDING], findingLevel, answers: status ? [{ finding: 'too-many', outcome: 'x', status }] : null }));
  assert.match((await finding(null, 'maybe')).join(), /^finding too-many: still to be worked on$/);
  assert.deepEqual(await finding('fixed', 'maybe'), []);
  assert.match((await finding('moot', 'maybe')).join(), /an agent called it moot, and it was rated Maybe/);
  assert.match((await finding('fixed', 'review')).join(), /an agent called it fixed, and it was rated Look/);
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

test('a finding on a draft is read from its final once that is renamed', { skip }, async () => {
  const on = (cite) => folder({ findings: [{ ...FINDING, cite: [cite] }], answers: [{ finding: 'too-many', outcome: 'It is five now.', status: 'fixed' }] });
  assert.deepEqual(await whyItWaits(on('spec/workflow.draft.yaml:1')), []);
  assert.match((await whyItWaits(on('spec/other.draft.yaml:1'))).join('\n'), /spec\/other\.draft\.yaml doesn't exist/);
  assert.match((await whyItWaits(on('spec/workflow.draft.yaml:9999'))).join('\n'), /past the end of the file/);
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
  'the contract changed after it was rated': [{ after: contract((text) => text.replace('at-most: 5\n', 'at-most: 50\n')) }, /^workflow\.limits\.cancelled: it, or something it relies on, changed after it was rated/m],
  'a slice changed after it was rated': [{ after: (dir) => rewrite(dir, STATEMENTS, (t) => `${t}\n# one more line\n`) }, /changed after it was rated/],
  'a contract copied into it changed after it was rated': [{ after: (dir) => rewrite(dir, 'spec/contracts/room-booking-service/schema.graphql', (t) => `${t}\n# one more line\n`) }, /read-replies: it, or something it relies on, changed after it was rated/],
  'its review could not check something': [{ notChecked: [{ what: 'Whether two starts\n  can meet', why: 'No program yet.' }, { what: 'The no-gos', why: 'No plan-context.' }] }, /it couldn't check Whether two starts can meet \(No program yet\.\)\n.*it couldn't check The no-gos/],
  'what its review could not check is not a list': [{ notChecked: 'nothing' }, /not-checked is a list/],
  'something unchecked has no reason': [{ notChecked: [{ what: 'The no-gos' }] }, /not-checked 1: it says what wasn't checked and why/],
  'the findings are on another package': [{ named: 'someone-else' }, /it's a review of someone-else, not of release-rooms/],
  'the day of the review is no date': [{ after: (dir) => rewrite(dir, 'review/findings.yaml', (t) => t.replace('2026-12-15', 'soon')) }, /reviewed\.date \(soon\) isn't a date/],
  'the day of the review is in no calendar': [{ after: (dir) => rewrite(dir, 'review/findings.yaml', (t) => t.replace('2026-12-15', '2026-02-31')) }, /reviewed\.date \(2026-02-31\) isn't a date/],
  'the findings leave out what could not be checked': [{ notChecked: null }, /its review isn't finished: it couldn't check something it may not mention \(it has no not-checked list/],
  'the findings name no package': [{ named: null }, /its review isn't finished: it couldn't check that it is about this package/],
  'the findings do not say what was reviewed': [{ after: (dir) => rewrite(dir, 'review/findings.yaml', () => 'findings: []\n') }, /doesn't say what was reviewed \(mode[^]*doesn't say which version was reviewed/],
  'nobody noted what was rated': [{ noted: false }, /can't be told whether an item was taken out of the contract after it was rated/],
  'the change was noted, and not rated': [{ after: (dir) => { contract((text) => text.replace('at-most: 5\n', 'at-most: 50\n'))(dir); beforeRating(dir); } }, /limits\.cancelled: it, or something it relies on, changed after it was rated/],
  'a rating does not say which text it was made of': [{ after: (dir) => rate(dir, [CHOICE], (entry) => { delete entry.of; }) }, /limits\.cancelled: its rating doesn't say which text it was made of/],
  'an agent called a finding moot that was rated Look': [{ findings: [FINDING], findingLevel: 'review', answers: [{ finding: 'too-many', outcome: 'It no longer applies.', status: 'moot' }] }, /finding too-many: an agent called it moot, and it was rated Look/],
  'an agent called it moot after the person agreed with it': [{ findings: [FINDING], findingLevel: 'review', answers: [{ finding: 'too-many', verdict: 'accept', outcome: 'It no longer applies.', status: 'moot' }] }, /finding too-many: an agent called it moot/],
  'an agent fixed a finding rated Look that nobody agreed with': [{ findings: [FINDING], findingLevel: 'review', answers: [{ finding: 'too-many', outcome: 'It is five now.', status: 'fixed' }] }, /finding too-many: an agent called it fixed, and it was rated Look: the person agrees/],
  'a finding that is not small was logged by hand': [{ findings: [{ ...FINDING, severity: 'high' }], answers: [{ finding: 'too-many', outcome: 'It can wait.', status: 'logged' }] }, /^finding too-many: left as it is, which only a finding of low severity can be$/],
  'it was rated for someone else': [{ reviewer: 'other' }, /made for other, and the reviewer is tester/],
};
for (const [what, [options, says]] of Object.entries(HELD)) {
  test(`waits while ${what}`, { skip }, async () => {
    assert.match((await whyItWaits(folder(options))).join('\n'), says);
  });
}

test('waits for the person on what a specialist handed back in part, until their half is recorded and marked', { skip }, async () => {
  const half = { specialist: 'security', outcome: 'cant-decide', decision: 'It stops by itself.', why: 'How many is a product choice.', date: '2026-12-15' };
  const record = (dir, change) => rewrite(dir, 'review/provenance.yaml', (t) => { const p = YAML.parse(t); p[CHOICE] = change(p[CHOICE]); return YAML.stringify(p); });
  const handedBack = /^workflow\.limits\.cancelled: the security specialist handed it back in part, and it isn't marked as decided by the person since$/;
  const mark = (dir) => spawnSync(process.execPath, [path.join(RATER, 'scripts/mark-decided.mjs'), path.join(dir, 'review/attention.json'), '--item', CHOICE, '--provenance', path.join(dir, 'review/provenance.yaml'), '--reviewers-root', PEOPLE, '--wording', sumsNow(dir).get(CHOICE)], { encoding: 'utf8' });
  // rated again after it was handed back, or still as it was when it went to the specialist
  for (const rated of [{ ...rating('review'), specialist: 'security', specialistReview: { specialist: 'security', outcome: 'cant-decide', why: half.why, date: half.date } }, rating('review', 'security')]) {
    const dir = folder({ rated: { [CHOICE]: rated }, answers: [{ note: CHOICE, verdict: 'accept' }] });
    const waits = async () => { const why = await whyItWaits(dir); assert.equal(why.length, 1, why.join('\n')); return why[0]; };
    record(dir, () => ({ origin: 'own', added: 'five at most', 'specialist-review': half }));
    assert.match(await waits(), rated.specialistReview ? handedBack : /limits\.cancelled: the security specialist decided its own half: have the rest rated$/, 'an accept may be from before it came back');
    assert.equal(mark(dir).status, 1, 'nobody decided it yet');
    record(dir, (entry) => { const { added: _added, ...told } = toldEntry(entry, { quote: 'Five is fine.', date: '2026-12-16' }).entry; return told; });
    assert.match(await waits(), /^workflow\.limits\.cancelled: /, 'not marked yet');
    assert.equal(YAML.parse(readFileSync(path.join(dir, 'review/provenance.yaml'), 'utf8'))[CHOICE]['specialist-review'].outcome, 'decided', 'the page keeps the half');
    const marked = mark(dir);
    assert.equal(marked.status, 0, marked.stderr);
    assert.deepEqual(await whyItWaits(dir), []);
  }
});

test("goes by the rating of the person's half once a specialist decided its own", { skip }, async () => {
  const half = { specialist: 'security', outcome: 'cant-decide', decision: 'It stops by itself.', why: 'How many is a product choice.', date: '2026-12-15' };
  const held = async (level, block, seen = block) => {
    const { decision: _decision, ...copied } = seen ?? {};
    return whyItWaits(folder({ rated: { [CHOICE]: { ...rating(level), specialist: 'security', ...(seen ? { specialistReview: copied } : {}) } }, after: (dir) => rewrite(dir, 'review/provenance.yaml', (t) => { const p = YAML.parse(t); p[CHOICE] = { ...SAYS, origin: 'own', added: 'five at most', 'specialist-review': block }; return YAML.stringify(p); }) }));
  };
  assert.deepEqual(await held('skip', half), []);
  assert.deepEqual(await held('maybe', half), []);
  assert.match((await held('review', half)).join(), /handed it back in part, and it isn't marked/);
  assert.match((await held('skip', half, null)).join(), /decided its own half: have the rest rated$/, 'rated before it came back');
  assert.match((await held('skip', half, { ...half, date: '2026-12-01' })).join(), /decided its own half: have the rest rated$/, 'rated on an earlier hand-back');
  const { decision: _none, ...whole } = half;
  assert.match((await held('skip', whole)).join(), /the security specialist handed it back, and it isn't marked/, 'nobody decided anything');
});

test('goes ahead with what a specialist handed back whole once the person decided it since', { skip }, async () => {
  const block = { specialist: 'security', outcome: 'cant-decide', why: 'It is a product choice.', date: '2026-12-15' };
  const mark = (dir) => { const r = spawnSync(process.execPath, [path.join(RATER, 'scripts/mark-decided.mjs'), path.join(dir, 'review/attention.json'), '--item', CHOICE, '--provenance', path.join(dir, 'review/provenance.yaml'), '--reviewers-root', PEOPLE, '--wording', sumsNow(dir).get(CHOICE)], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const answered = (date, { rated = rating('review', 'security'), kept = block, marked = true } = {}) => folder({ rated: { [CHOICE]: rated }, after: (dir) => {
    rewrite(dir, 'review/provenance.yaml', (t) => { const p = YAML.parse(t); p[CHOICE] = { origin: 'told', quote: 'Five is fine.', date, ...(kept ? { 'specialist-review': kept } : {}) }; return YAML.stringify(p); });
    if (marked) mark(dir);
  } });
  assert.deepEqual(await whyItWaits(answered('2026-12-16')), []);
  assert.match((await whyItWaits(answered('2026-12-14'))).join(), /handed it back, and it isn't marked/, 'they decided it before it came back');
  assert.match((await whyItWaits(answered('2026-12-16', { marked: false }))).join(), /handed it back, and it isn't marked/);
  assert.match((await whyItWaits(answered('2026-12-15'))).join(), /can't be told which came first: have it rated again/);
  const since = { ...rating('review'), specialist: 'security', specialistReview: block };
  assert.deepEqual(await whyItWaits(answered('2026-12-15', { rated: since })), [], 'marked after it was rated as handed back');
  assert.match((await whyItWaits(answered('2026-12-16', { kept: null }))).join(), /waits for the security specialist's decision.*put its specialist-review block back in the record/);
});

test('goes ahead with a small finding that was logged', { skip }, async () => {
  assert.deepEqual(await whyItWaits(folder({ findings: [FINDING], answers: [{ finding: 'too-many', outcome: 'It can wait.', status: 'logged' }] })), []);
});

test('goes ahead with a finding rated Skip that turned out moot', { skip }, async () => {
  assert.deepEqual(await whyItWaits(folder({ findings: [FINDING], answers: [{ finding: 'too-many', outcome: 'It no longer applies.', status: 'moot' }] })), []);
});

test('approving a draft is no change to what was rated, and noting the same contract again asks for no new rating', { skip }, async () => {
  const draft = (dir, from, to) => renameSync(path.join(dir, 'spec', from), path.join(dir, 'spec', to));
  assert.deepEqual(await whyItWaits(folder({ after: (dir) => { draft(dir, 'workflow.yaml', 'workflow.draft.yaml'); beforeRating(dir); draft(dir, 'workflow.draft.yaml', 'workflow.yaml'); } })), []);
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
  rate(dir, [PLAIN, CHOICE], otherWords);
  const why = await whyItWaits(dir);
  assert.equal(why.length, 1, why.join('\n'));
  assert.match(why[0], /^workflow\.limits\.cancelled: it, or something it relies on, changed after it was rated: have it rated as it is now, with `of: [\w-]{16}` in its entry$/);
  assert.deepEqual([...beforeRating(dir)], [...due], 'noting it again changes nothing');
  rate(dir, [CHOICE], (entry) => { entry.of = due.get(CHOICE); });
  assert.deepEqual(await whyItWaits(dir), [], 'the rater says it looked, whether or not the rating is another one');
  assert.equal(beforeRating(dir).size, 0);
  rate(dir, [CHOICE], (entry) => { delete entry.of; });
  assert.deepEqual([...beforeRating(dir)], [...due]);
});

test('a requirement that changed asks for a new rating of what serves it, and of nothing else', { skip }, async () => {
  const dir = folder({ after: (d) => rewrite(d, STATEMENTS, (t) => t.replace(/(not-all-at-once: >?\s*)/, '$1At most a few. ')) });
  const due = [...beforeRating(dir).keys()];
  assert.ok(due.includes(CHOICE), due.join());
  assert.ok(!due.includes(PLAIN), due.join());
});

test('a clone with the committed records asks for nothing again, and for everything once an item is taken out', { skip }, async () => {
  const dir = folder();
  const without = (d) => rewrite(d, 'spec/workflow.yaml', (t) => { const w = YAML.parse(t); delete w.tells; return YAML.stringify(w); });
  const again = (d) => { const due = beforeRating(d); rate(d, Object.keys(ratingsIn(d).items).filter((k) => due.has(k)), (entry, k) => { entry.of = due.get(k); }); return due; };
  without(dir);
  rewrite(dir, 'review/provenance.yaml', (t) => { const p = YAML.parse(t); for (const k of Object.keys(p)) if (k.startsWith('workflow.tells')) delete p[k]; return YAML.stringify(p); });
  assert.ok(beforeRating(dir).has(PLAIN));
  again(dir);
  assert.deepEqual((await whyItWaits(dir)).filter((l) => !l.startsWith('the checker')), []);
  assert.equal(beforeRating(dir).size, 0);
  const noted = path.join(dir, 'review/rated-contract.json');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(noted, 'utf8'))), ['names', 'gone'], 'all a clone needs');
  contract((text) => { const w = YAML.parse(text); delete w.asks; return YAML.stringify(w); })(dir);
  assert.match((await whyItWaits(dir)).join('\n'), /read-replies: it, or something it relies on, changed/, 'also when nobody noted that one is gone');
  assert.ok(beforeRating(dir).has(PLAIN));
});

// What a change to text that is no item's own asks to have rated again: all of
// it, or the items it reaches where that can be told.
const SCHEMA = 'spec/schema.graphql';
const CALLEE = 'spec/contracts/room-booking-service/schema.graphql';
const OUTSIDE = {
  'an optional input field is required': ['service', SCHEMA, (t) => t.replace('  capacity: Int\n  contact: Email\n}\n\ntype AddRoomPayload', '  capacity: Int!\n  contact: Email\n}\n\ntype AddRoomPayload'), ['schema.Mutation.addRoom']],
  'an output has one field more': ['service', SCHEMA, (t) => t.replace('  holder: String\n', '  holder: String\n  holderPhone: String\n'), ['schema.Query.bookings', 'schema.Mutation.holdRoom', 'schema.Mutation.confirmBooking', 'schema.Mutation.cancelBooking']],
  'an output has one field less': ['service', SCHEMA, (t) => t.replace('  holder: String\n', ''), ['schema.Query.bookings', 'schema.Mutation.holdRoom', 'schema.Mutation.confirmBooking', 'schema.Mutation.cancelBooking']],
  'an error is no longer said': ['service', SCHEMA, (t) => t.replace('NotFound | NotOpen | AlreadyStarted', 'NotFound | NotOpen')], // and AlreadyStarted is a type nothing reaches then
  "an error's text says something else": ['service', SCHEMA, (t) => t.replace('The booking has started, so nothing can change it.', 'The booking has started. It is deleted.'), ['schema.Mutation.cancelBooking']],
  'a role means more people': ['service', SCHEMA, (t) => t.replace('Any member of staff.', 'Anyone at all.')],
  'there is one role more': ['service', SCHEMA, (t) => t.replace('enum Role {\n', 'enum Role {\n  GUEST\n')],
  'a comment in the schema says more': ['service', SCHEMA, (t) => `${t}\n# Bookings are deleted at night.\n`],
  'a copied contract takes one argument more': ['workflow', CALLEE, (t) => t.replace('cancelBooking(id: ID!)', 'cancelBooking(id: ID!, alsoDeleteHolder: Boolean = true)')],
  'a copied contract does something else': ['workflow', CALLEE, (t) => t.replace('Cancels a held or confirmed booking before it starts.', "Deletes every booking of the room.")],
  'a workflow says something else of itself': ['workflow', 'spec/workflow.yaml', (t) => t.replace(/^description: >\n/m, 'description: >\n  It also deletes old bookings.\n')],
  "the steps of a workflow are in another order": ['workflow', 'spec/workflow.yaml', (t) => { const w = YAML.parse(t); const { 'read-replies': first, ...rest } = w.steps; w.steps = { ...rest, 'read-replies': first }; return YAML.stringify(w); }, ['workflow.steps.read-replies', 'workflow.steps.judge-reply']],
  'something is no longer in the contract': ['workflow', 'spec/workflow.yaml', (t) => { const w = YAML.parse(t); delete w.tells; return YAML.stringify(w); }],
  'a slice changed, and no statement in it': ['workflow', 'spec/plan/room-booking/spec/solution-spec.yaml', (t) => `${t}\n# It may also delete rooms.\n`],
  'the prose of a script says more': ['script', 'spec/cli.md', (t) => t.replace(/^(# .+\n)/m, "$1\nIt also deletes yesterday's bookings.\n")],
  'the title of a UI is another one': ['ui', 'spec/ui.yaml', (t) => t.replace(/^title: .*$/m, 'title: Something else')],
  'a type only another export needs changed': ['library', 'spec/api.d.ts', (t) => t.replace('floor: number;', 'floor: string;'), ['parseRoomCode'],
    (t) => `${t.replace('): { floor: number; room: number };', '): Place;')}\n/** Where a room is. */\nexport interface Place {\n  floor: number;\n  room: number;\n}\n`],
  'a comment on no export says more': ['library', 'spec/api.d.ts', (t) => `// Rooms are deleted at night.\n${t}`],
};
const FROM = { service: '../../references/example/room-booking-service', workflow: 'fixtures/workflow', script: 'fixtures/script', ui: 'fixtures/ui', library: 'fixtures/library' };
const ABOUT_RATINGS = /after it was rated|its rating/;
for (const [what, [kind, file, change, reaches, first]] of Object.entries(OUTSIDE)) {
  test(`asks for new ratings when ${what}`, { skip }, async () => {
    const dir = path.join(temp(), 'a-package');
    cpSync(path.join(HERE, FROM[kind]), dir, { recursive: true });
    if (first) rewrite(dir, file, (t) => first(t.replace(/\r\n/g, '\n')));
    const why = async () => (await whyItWaits(dir)).filter((l) => ABOUT_RATINGS.test(l));
    const attention = path.join(dir, 'review/attention.json');
    rmSync(attention, { force: true });
    const all = [...beforeRating(dir)];
    const write = (sums, rated) => writeFileSync(attention, JSON.stringify({ version: 1, reviewer: 'tester', skill: 'spec-component', scope: 'a-package', rated, items: Object.fromEntries(sums.map(([k, of]) => [k, { ...rating('skip'), of }])) }));
    write(all, '2026-12-15');
    assert.deepEqual(await why(), []);
    rewrite(dir, file, (t) => change(t.replace(/\r\n/g, '\n')));
    assert.match((await why()).join('\n'), /^[^\n]+: it, or something it relies on, changed after it was rated/);
    const due = beforeRating(dir);
    if (reaches) assert.deepEqual([...due.keys()].sort(), [...reaches].sort());
    else for (const key of Object.keys(ratingsIn(dir).items)) if (adapter.load(dir).model.provenance.has(key) && !/tells/.test(key)) assert.ok(due.has(key), key);
    assert.deepEqual([...beforeRating(dir)], [...due], 'asked again');
    write(all, '2026-12-16');
    assert.equal((await why()).length, [...due.keys()].filter((k) => k in ratingsIn(dir).items).length, 'another date is no rating');
    rmSync(path.join(dir, 'review/rated-contract.json'));
    assert.match((await why()).join('\n'), /can't be told whether an item was taken out/);
    assert.ok(beforeRating(dir).size, 'nor is it when the note is lost');
    write([...new Map([...all, ...beforeRating(dir)])], '2026-12-17');
    beforeRating(dir);
    assert.deepEqual(await why(), [], 'rated as it is now');
  });
}

test('an item and a copied contract that change together ask for everything', { skip }, async () => {
  const dir = folder({ after: (d) => { contract((text) => text.replace('at-most: 5\n', 'at-most: 50\n'))(d); rewrite(d, CALLEE, OUTSIDE['a copied contract does something else'][2]); } });
  assert.ok(beforeRating(dir).has(PLAIN));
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
  const sums = run(changed, '--sums').stdout;
  assert.equal(sums.trim().split('\n').length, Object.keys(ratingsIn(changed).items).length, 'the sum of every item');
  assert.ok(sums.includes(run(changed, '--before-rating').stdout.split('\n')[1]));
  assert.equal(run(path.join(temp(), 'nothing')).status, 1);
});
