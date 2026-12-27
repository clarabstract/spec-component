// A workflow's contract: how it is read, what the checker refuses, how it
// looks on the review page, and which changes to it break something.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import adapter from '../review-adapter.mjs';
import { folderReader } from 'review-viewer/readers.mjs';
import { classifyChanges } from '../breaking-changes.mjs';
import { isTimeZone, parseWorkflowContract, readSchedule, seconds, shortestGap } from '../workflow-contract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures/workflow');
const TEXT = readFileSync(path.join(FIXTURE, 'spec/workflow.yaml'), 'utf8');
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

function copy(...swaps) {
  const dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'workflow-')), 'release-rooms');
  temps.push(path.dirname(dir));
  cpSync(FIXTURE, dir, { recursive: true });
  writeFileSync(path.join(dir, 'spec/workflow.yaml'), edited(...swaps));
  return dir;
}
function edited(...swaps) {
  let text = TEXT;
  for (const [from, to] of swaps) {
    assert.equal(text.split(from).length, 2, `once in the fixture: ${from}`);
    text = text.replace(from, () => to);
  }
  return text;
}
function check(...swaps) {
  const r = spawnSync(process.execPath, [path.join(HERE, '../check-workflow.mjs'), path.join(copy(...swaps), 'spec')], { encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
}

test('reads times, schedules and time zones the way every runner does', () => {
  assert.deepEqual(['90s', '20m', '6h', '2d'].map(seconds), [90, 1200, 21600, 172800]);
  for (const bad of ['0m', '1.5h', '20 m', '20', 'PT20M', '', null]) assert.equal(seconds(bad), null, String(bad));

  assert.deepEqual(readSchedule('*/20 8-18/5 1,15 * *').minutes, [0, 20, 40]);
  assert.deepEqual(readSchedule('*/20 8-18/5 1,15 * *').hours, [8, 13, 18]);
  for (const bad of ['@daily', '0 6 * *', '60 6 * * *', '0 24 * * *', '0 6 * * MON', '0 6 * * 7', '5/10 * * * *', '9-3 * * * *', '0 6 1 * 1', '0 6 31 2 *', '0 6 ? * *']) {
    assert.ok(readSchedule(bad).problem, bad);
  }
  assert.equal(shortestGap([readSchedule('30 6 * * 1-5')]), 86400);
  assert.equal(shortestGap([readSchedule('0 6 * * *'), readSchedule('30 6 * * 1')]), 1800);
  assert.equal(shortestGap([readSchedule('0 23 * * *'), readSchedule('0 0 * * *')]), 3600, 'across midnight');

  for (const good of ['UTC', 'Europe/Paris', 'America/Argentina/Ushuaia']) assert.ok(isTimeZone(good), good);
  for (const bad of ['CET', 'EST', '+02:00', 'Etc/GMT+2', 'Europe/Nowhere', '', null]) assert.ok(!isTimeZone(bad), String(bad));
});

test('gives every part of the contract as an item with its reference', () => {
  const { title, items, problems } = parseWorkflowContract(TEXT);
  assert.deepEqual(problems, []);
  assert.equal(title, 'release-rooms');
  const item = (name) => items.find((i) => i.name === name);
  assert.equal(item('workflow.starts').fields['time-zone'], 'Europe/Paris');
  assert.deepEqual(item('workflow.starts').fields.schedule, ['30 6 * * 1-5']);
  assert.equal(item('workflow.limits.cancelled').fields['at-most'], 5);
  assert.deepEqual(item('workflow.steps.judge-reply').fields.fails.map((f) => [f.error, f.run]), [['NotOpen', 'carries-on'], ['bad-answer', 'carries-on'], ['otherwise', 'fails']]);
  assert.deepEqual(item('workflow.steps.judge-reply.claude.answers.not-needed').fields.effects, ['changes-records']);
  assert.deepEqual(item('workflow.steps.judge-reply.claude.answers.needed').markers.map((m) => m.reference), ['room-booking:requirements.holds.released-by-reply'], 'an answer serves what its step does');
  assert.deepEqual(item('workflow.steps.judge-reply.claude.answers.unclear').markers.map((m) => m.reference), ['room-booking:requirements.holds.unclear-asked'], 'unless it says otherwise');
});

test('the fixture passes the checker', () => {
  const { status, out } = check();
  assert.equal(status, 0, out);
});

const CANCEL = '          calls: contracts.room-booking-service.schema.Mutation.cancelBooking\n';
const REFUSED = {
  'YAML that does not parse': [[['starts:\n', 'starts: [\n']], /Parses: /],
  'a field it does not have': [[['description: >', 'engine: some-runner\ndescription: >']], /Layout: the contract has no field engine/],
  'no time limit': [[['time-limit:\n  at-most: 15m\n  serves: room-booking:requirements.run.noticed\n', '']], /Layout: the contract has no time-limit/],
  'a schedule in words': [[['"30 6 * * 1-5"', '"@daily"']], /Layout: schedule of workflow\.starts: "@daily" isn't five fields/],
  'an abbreviated time zone': [[['Europe/Paris', 'CET']], /Layout: time-zone of workflow\.starts/],
  'a time without a unit': [[['at-most: 15m', 'at-most: "15"']], /Layout: at-most of workflow\.time-limit/],
  'an unknown rule for missed starts': [[['missed: once', 'missed: all']], /Layout: missed of workflow\.starts is once or none/],
  'missed starts made up however late': [[['  made-up-within: 4h\n', '']], /Times: missed starts are made up, so made-up-within says how late/],
  'how late, with none made up': [[['missed: once', 'missed: none']], /Times: missed starts aren't made up/],
  'a warning while it can still run': [[['within: 6h', 'within: 1h']], /Times: a run can take 65 minutes with every try/],
  'an operation it was not given': [[['        - contracts.room-booking-service.schema.Mutation.cancelBooking\n', '']], /Reach: workflow\.steps\.judge-reply\.claude\.answers\.not-needed calls .*cancelBooking, which needs/],
  'an operation nothing calls': [[['schema.Query.bookings\n        -', 'schema.Query.bookings\n        - contracts.room-booking-service.schema.Mutation.holdRoom\n        -']], /Reach: .* lists .*holdRoom, which no step calls/],
  'a role the operation refuses': [[['role: STAFF', 'role: FACILITIES']], /Reach: .*cancelBooking allows STAFF, not FACILITIES/],
  'an operation that does not exist': [[[CANCEL, CANCEL.replace('cancelBooking', 'dropBooking')]], /References: .*dropBooking doesn't resolve/],
  'a need nothing uses': [[['uses: [needs.outside.mailbox, needs.files.room-list]', 'uses: needs.outside.mailbox']], /Reach: workflow\.needs\.files\.room-list is used by nothing/],
  'write access no step needs': [[['one a line.\n      access: read', 'one a line.\n      access: read-write']], /Reach: workflow\.needs\.files\.room-list may be written to/],
  'a path on one computer': [[['what: Where the list of rooms is.', 'what: Where the list of rooms is, such as D:\\rooms.txt.']], /Portable: D:\\ is a place on one computer/],
  'a home folder': [[['what: Where the list of rooms is.', 'what: Where it is, such as ~/rooms.txt.']], /Portable: ~\/ is a place/],
  "a file's own path": [[['at: needs.settings.ROOM_LIST', 'at: needs.secrets.BOOKING_KEY']], /References: at of .* names the setting that says where it is/],
  'a change with no word on a repeat': [[['    repeat:\n      is: accepted\n      because: >\n        A run that dies between sending and noting it asks once more.\n', '']], /Repeat: workflow\.steps\.ask-desk changes something, so repeat says why/],
  'a change without a limit': [[['of: steps.ask-desk', 'of: steps.judge-reply']], /Limits: workflow\.steps\.ask-desk changes something, and no limit/],
  'a limit on a step that changes nothing': [[['of: steps.ask-desk', 'of: [steps.ask-desk, steps.read-replies]']], /Limits: workflow\.limits\.asked limits workflow\.steps\.read-replies, which changes nothing/],
  'progress kept in a file': [[['kept-in: needs.outside.desk-chat', 'kept-in: needs.files.room-list']], /Repeat: .* is kept in needs\.files\.room-list/],
  'nothing said of a bad answer': [[['      bad-answer:\n        does: The booking stays, and the reply is read again tomorrow.\n        run: carries-on\n', '']], /Fails: workflow\.steps\.judge-reply asks Claude, so fails says what the run does on a bad-answer/],
  'a Claude step with access of its own': [[['    does: Decides for each reply whether it gives up the room.\n', '    does: Decides for each reply whether it gives up the room.\n    uses: needs.secrets.MAILBOX_KEY\n']], /Claude: workflow\.steps\.judge-reply asks Claude, which is given no tools and no access/],
  'Claude given a secret': [[['from: steps.read-replies', 'from: needs.secrets.MAILBOX_KEY']], /References: given of .* names where it comes from/],
  'Claude given what comes later': [[['from: steps.read-replies', 'from: [steps.read-replies, steps.ask-desk]']], /Claude: workflow\.steps\.judge-reply is given something from workflow\.steps\.ask-desk, which doesn't come before it/],
  'outside text passed off as the person\'s': [[['reads-outside-text: true', 'reads-outside-text: false']], /Claude: .* is given something from workflow\.steps\.read-replies, so it reads text from outside/],
  'an effect that is not on the list': [[['effects: changes-records', 'effects: cancels']], /Layout: effects of .* lists what can come of it/],
  'a change passed off as none': [[['effects: changes-records', 'effects: none']], /Claude: .*not-needed calls something that makes a change, so its effects aren't none/],
  'a failure that is not listed': [[['run: failures.no-replies', 'run: failures.no-mail']], /References: failures\.no-mail doesn't resolve/],
  'a run that ends some other way': [[['run: failures.no-replies', 'run: stops']], /Fails: .* the run is carries-on, fails or failures\.<name>, not stops/],
  'nothing said of other failures': [[['      otherwise:\n        does: Nothing is cancelled.\n        run: failures.no-replies\n', '']], /Fails: workflow\.steps\.read-replies relies on something that can fail/],
  'an exit code every workflow uses already': [[['exit-code: 10', 'exit-code: 3']], /Layout: .* an exit code of its own is from 10 to 99/],
  'a failure every workflow has already': [[['  no-replies:\n', '  timed-out:\n']], /Layout: .* every workflow has the failure timed-out already/],
  'a requirement nothing serves': [[['    serves:\n      - partly: room-booking:requirements.view.day-plan\n', '    serves: room-booking:requirements.run.noticed\n']], /Coverage: .*view\.day-plan/],
  'a line that is too long': [[['    question: Is this room still needed, with its time and the reply?', '    question: Is this room still needed on that day, with its time and the reply?']], /Width: /],
};
for (const [what, [swaps, says]] of Object.entries(REFUSED)) {
  test(`refuses ${what}`, () => {
    const { status, out } = check(...swaps);
    assert.equal(status, 1, out);
    assert.match(out, says);
  });
}

for (const effect of ['deletes-for-good', 'spends-money', 'gives-access', 'sends-to-others']) {
  test(`refuses ${effect} on Claude's answer alone once it has read text from outside`, () => {
    const alone = check(['effects: changes-records', `effects: [changes-records, ${effect}]`]);
    assert.equal(alone.status, 1, alone.out);
    assert.match(alone.out, new RegExp(`Claude: .*not-needed has ${effect} on Claude's answer alone`));
    const asked = check(['effects: changes-records', `effects: [changes-records, ${effect}]\n          only-after: asks.keep-booking`]);
    assert.equal(asked.status, 0, asked.out);
  });
}

test('an answer that removes a record has to say it deletes for good', () => {
  const remove = [
    ['role: STAFF', 'role: FACILITIES'],
    ['        - contracts.room-booking-service.schema.Mutation.cancelBooking\n', '        - contracts.room-booking-service.schema.Mutation.removeRoom\n'],
    [CANCEL, CANCEL.replace('cancelBooking', 'removeRoom')],
  ];
  assert.match(check(...remove).out, /Claude: .* which removes a record, so its effects have deletes-for-good/);
  assert.match(check(...remove, ['effects: changes-records', 'effects: deletes-for-good']).out, /has deletes-for-good on Claude's answer alone/);
});

test('notes a run that can outlast its schedule, and a start at an hour that can be skipped', () => {
  const { status, out } = check(['"30 6 * * 1-5"', '["*/10 * * * *", "30 2 * * *"]']);
  assert.equal(status, 0, out);
  assert.match(out, /Times: a run can take 15m, longer than the 10 minutes between its closest starts/);
  assert.match(out, /Times: clocks in Europe\/Paris change at night/);
});

test('the page shows when it runs, each step with the answers Claude may give, and all it may reach', () => {
  const doc = adapter.doc(adapter.load(FIXTURE).model);
  assert.equal(doc.kicker, 'Workflow contract');
  const section = (key) => doc.sections.find((s) => s.key === key);
  assert.deepEqual(section('step-judge-reply').blocks[0].items.map((i) => i.title), ['judge-reply', 'not-needed', 'needed', 'unclear']);
  const answer = section('step-judge-reply').blocks[0].items[1];
  assert.ok(answer.tags.some((t) => t.text === 'approves alone'));
  assert.deepEqual(answer.fields.find((f) => f.label === 'Can lead to').value, ['changes records']);
  assert.equal(section('needs').count, 8);
  assert.match(section('runs').blocks[0].items[0].body, /30 6 \* \* 1-5.*Europe\/Paris/);
  assert.match(section('runs').blocks[0].items[0].fields[0].value, /made up with one run.*less than 4h late/);
});

test('the page still opens on a contract the checker refuses', () => {
  const { model, lines } = adapter.load(copy(['effects: changes-records', 'effects: cancels'], ['Europe/Paris', 'CET'], ['    claude:\n', '    claude: {}\n    spare:\n']));
  assert.ok(lines.length >= 3);
  assert.match(adapter.render(model, {}), /Workflow contract/);
  assert.throws(() => adapter.load(copy(['starts:\n', 'starts: [\n'])), /isn't valid YAML/);
});

const CHANGED = [
  ['a new name', [['name: release-rooms', 'name: free-rooms']], 'about', 'major'],
  ['more access', [['access: read\n      sends: nothing', 'access: read-write\n      sends: nothing']], 'workflow.needs.outside.mailbox', 'major'],
  ['another role', [['role: STAFF', 'role: FACILITIES']], 'workflow.needs.services.room-booking-service', 'major'],
  ['an operation less', [['        - contracts.room-booking-service.schema.Mutation.cancelBooking\n', '']], 'workflow.needs.services.room-booking-service', 'minor'],
  ['a new secret', [['  secrets:\n', '  secrets:\n    CHAT_KEY:\n      what: What it writes with.\n      for: needs.outside.desk-chat\n']], 'workflow.needs.secrets.CHAT_KEY', 'major'],
  ['a new setting with a default', [['  settings:\n', '  settings:\n    DAYS:\n      what: How far back it looks.\n      default: one\n']], 'workflow.needs.settings.DAYS', 'minor'],
  ['an answer that can do more', [['effects: changes-records', 'effects: [changes-records, sends-to-others]']], 'workflow.steps.judge-reply.claude.answers.not-needed', 'major'],
  ['a tighter limit', [['at-most: 5\n', 'at-most: 2\n']], 'workflow.limits.cancelled', 'check'],
  ['another start', [['"30 6 * * 1-5"', '"30 7 * * 1-5"']], 'workflow.starts', 'check'],
  ['another exit code', [['exit-code: 10', 'exit-code: 11']], 'workflow.failures.no-replies', 'major'],
  ['progress kept elsewhere', [['kept-in: needs.outside.desk-chat', 'kept-in: needs.outside.mailbox']], 'workflow.remembers.asked-about', 'major'],
];
for (const [what, swaps, ref, verdict] of CHANGED) {
  test(`${what} is ${verdict}`, () => {
    const { changes } = classifyChanges(folderReader(FIXTURE), folderReader(copy(...swaps)), FIXTURE);
    assert.ok(changes.some((c) => c.ref === ref && c.verdict === verdict), JSON.stringify(changes));
  });
}

test('rewrapping, moving a line or serving another requirement is no change', () => {
  const dir = copy(['description: >\n  Each working morning, cancels', '\ndescription: >\n  Each working\n  morning, cancels'], ['    of: steps.judge-reply\n    serves: room-booking:requirements.run.not-all-at-once', '    of: steps.judge-reply\n    serves: room-booking:requirements.run.noticed']);
  assert.deepEqual(classifyChanges(folderReader(FIXTURE), folderReader(dir), FIXTURE).changes, []);
});
