// A workflow's contract: how it is read, what the checker refuses, how it
// looks on the review page, and which changes to it break something.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import adapter from '../review-adapter.mjs';
import { folderReader } from 'review-viewer/readers.mjs';
import { classifyChanges } from '../breaking-changes.mjs';
import { clockChanges, clockHits, isTimeZone, parseWorkflowContract, readSchedule, seconds, shortestGap, WORKFLOW_VERSION } from '../workflow-contract.mjs';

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
  for (const bad of ['@daily', '0 6 * *', '60 6 * * *', '0 24 * * *', '0 6 * * MON', '0 6 * * 7', '5/10 * * * *', '9-3 * * * *', '0 6 1 * 1', '0 6 1-31 * 1', '0 6 15 * 0-6', '0 6 */1 * 1', '0 6 1 * */2', '0 6 31 2 *', '0 6 ? * *']) {
    assert.ok(readSchedule(bad).problem, bad);
  }
  assert.equal(shortestGap([readSchedule('30 6 * * 1-5')]), 86400);
  assert.equal(shortestGap([readSchedule('0 6 * * *'), readSchedule('30 6 * * 1')]), 1800);
  assert.equal(shortestGap([readSchedule('0 23 * * *'), readSchedule('0 0 * * *')]), 3600, 'across midnight');

  for (const good of ['UTC', 'Europe/Paris', 'America/Argentina/Ushuaia', 'Asia/Kolkata', 'Africa/Dar_es_Salaam', 'America/Port-au-Prince']) assert.ok(isTimeZone(good), good);
  for (const bad of ['CET', 'EST', '+02:00', 'Etc/GMT+2', 'Europe/Nowhere', 'Europe/paris', 'EUROPE/Paris', 'Asia/kolkata', '', null]) assert.ok(!isTimeZone(bad), String(bad));
});

test('finds the starts a change of clocks skips or repeats, in any zone', () => {
  const hits = (zone, text) => clockHits(readSchedule(text), clockChanges(zone, new Date('2025-01-01T00:00Z'), 2)).map((h) => `${h.date} ${h.time} ${h.twice ? 'twice' : 'never'}`);
  assert.deepEqual(hits('Europe/Paris', '30 2 * * *'), ['2025-03-30 02:30 never', '2025-10-26 02:30 twice', '2026-03-29 02:30 never', '2026-10-25 02:30 twice']);
  assert.deepEqual(hits('Europe/Paris', '30 2 * * 1-5'), [], 'they change on a Sunday');
  assert.deepEqual(hits('Europe/Paris', '30 3 * * *'), []);
  assert.ok(hits('America/Santiago', '30 23 * * *').some((h) => h.endsWith('twice')), 'late in the evening');
  assert.ok(hits('Atlantic/Azores', '30 0 * * *').some((h) => h.endsWith('never')), 'just after midnight');
  assert.deepEqual(hits('UTC', '* * * * *'), []);
});

test('gives every part of the contract as an item with its reference', () => {
  const { title, items, problems } = parseWorkflowContract(TEXT);
  assert.deepEqual(problems, []);
  assert.equal(title, 'release-rooms');
  const item = (name) => items.find((i) => i.name === name);
  assert.equal(item('workflow.starts').fields['time-zone'], 'Europe/Paris');
  assert.deepEqual(item('workflow.starts').fields.schedule, ['30 6 * * 1-5']);
  assert.equal(item('workflow.limits.cancelled').fields['at-most'], 5);
  assert.deepEqual(item('workflow.steps.judge-reply').fields.fails.map((f) => [f.error, f.run]), [['NotOpen', 'carries-on'], ['NotFound', 'carries-on'], ['AlreadyStarted', 'carries-on'], ['bad-answer', 'carries-on'], ['otherwise', 'fails']]);
  assert.deepEqual(item('workflow.steps.judge-reply.claude.answers.not-needed').fields.effects, ['changes-records']);
  assert.deepEqual(item('workflow.steps.judge-reply.claude.answers.needed').markers.map((m) => m.reference), ['room-booking:requirements.holds.released-by-reply'], 'an answer serves what its step does');
  assert.deepEqual(item('workflow.steps.judge-reply.claude.answers.unclear').markers.map((m) => m.reference), ['room-booking:requirements.holds.unclear-asked'], 'unless it says otherwise');
});

test('says which version of the format a contract is in, and refuses another than it reads', () => {
  const link = (v) => `https://github.com/clarabstract/spec-component/blob/${v}/references/workflow.md`;
  assert.ok(readFileSync(path.join(HERE, '../../references/workflow.md'), 'utf8').includes(`**This version's link:** \`${link(WORKFLOW_VERSION)}\``));
  assert.deepEqual(parseWorkflowContract(TEXT).format, { link: link(WORKFLOW_VERSION), version: WORKFLOW_VERSION, reads: WORKFLOW_VERSION });
  const old = parseWorkflowContract(edited([`blob/${WORKFLOW_VERSION}/`, 'blob/v0.1/']));
  assert.equal(old.format.version, 'v0.1');
  assert.match(old.problems.map((p) => `${p.check}: ${p.message}`).join(), new RegExp(`Format link: the contract is written in v0\\.1 of the format, and this reads ${WORKFLOW_VERSION}`));
  assert.equal(parseWorkflowContract('starts: [').format.link, null);
});

test('the fixture passes the checker', () => {
  const { status, out } = check();
  assert.equal(status, 0, out);
});

const CANCEL = '          calls: contracts.room-booking-service.schema.Mutation.cancelBooking\n';
const NOT_OUTSIDE = ['reads-outside-text: true', 'reads-outside-text: false'];
const ROOM_CODES = ['from: steps.read-replies', 'from: needs.files.room-list'];
const WRITES_FILE = ['one a line.\n      access: read', 'one a line.\n      access: read-write'];
const PASSED_ON = [
  ['  judge-reply:\n    does: Decides', '  count-rooms:\n    does: Counts the rooms on the list.\n    uses: needs.files.room-list\n    builds-on: nothing\n    fails:\n      otherwise:\n        does: Nothing is counted.\n        run: fails\n    serves: room-booking:requirements.holds.released-by-reply\n  judge-reply:\n    does: Decides'],
  ['from: steps.read-replies', 'from: steps.count-rooms'],
];
const SECOND_JUDGE = [['  ask-desk:\n    does: Asks', `  judge-again:
    does: Judges the first answer.
    claude:
      judges: Was that right?
      through: needs.outside.model
      given:
        - what: The first answer.
          from: steps.judge-reply
      reads-outside-text: false
      answers:
        right:
          means: It was.
          then: Nothing.
          effects: none
    fails:
      bad-answer:
        does: Nothing.
        run: carries-on
      otherwise:
        does: Nothing.
        run: carries-on
    serves: room-booking:requirements.holds.released-by-reply
  ask-desk:
    does: Asks`]];
const REFUSED = {
  'YAML that does not parse': [[['starts:\n', 'starts: [\n']], /Parses: /],
  'a link to no version': [[[`blob/${WORKFLOW_VERSION}/`, 'blob/main/']], /Format link: format isn't a link to a tagged version/],
  'an outside system with an address of its own': [[['      at: needs.settings.MAILBOX_ADDRESS\n', '']], /Layout: workflow\.needs\.outside\.mailbox has no at/],
  'a service with an address of its own': [[['      at: needs.settings.BOOKING_ADDRESS\n', '']], /Layout: workflow\.needs\.services\.room-booking-service has no at/],
  'an address that is no setting': [[['at: needs.settings.MAILBOX_ADDRESS', 'at: needs.secrets.MAILBOX_KEY']], /References: at of workflow\.needs\.outside\.mailbox names the setting/],
  "a setting named like the runner's": [[['ROOM_LIST:\n', 'WORKFLOW_ROOMS:\n'], ['needs.settings.ROOM_LIST', 'needs.settings.WORKFLOW_ROOMS']], /Layout: workflow\.needs\.settings\.WORKFLOW_ROOMS: names that start with WORKFLOW_/],
  'a field it does not have': [[['description: >', 'engine: some-runner\ndescription: >']], /Layout: the contract has no field engine/],
  'no time limit': [[['time-limit:\n  at-most: 15m\n', '']], /Layout: the contract has no time-limit/],
  'a schedule in words': [[['"30 6 * * 1-5"', '"@daily"']], /Layout: schedule of workflow\.starts: "@daily" isn't five fields/],
  'an abbreviated time zone': [[['Europe/Paris', 'CET']], /Layout: time-zone of workflow\.starts/],
  'a time without a unit': [[['at-most: 15m', 'at-most: "15"']], /Layout: at-most of workflow\.time-limit/],
  'an unknown rule for missed starts': [[['missed: once', 'missed: all']], /Layout: missed of workflow\.starts is once or none/],
  'missed starts made up however late': [[['  begins-within: 4h\n', '']], /Times: missed starts are made up, so begins-within says how late/],
  'nothing said of what another try may go on with': [[['  input-good-for: 1h\n', '']], /Times: a start can get another try, so input-good-for says how long/],
  'input that is good for a word nobody knows': [[['input-good-for: 1h', 'input-good-for: fresh']], /Layout: input-good-for of workflow\.starts is a time such as 20m or 6h, always, or one-try/],
  'how long input is good, with no other try': [[['missed: once', 'missed: none'], ['  begins-within: 4h\n', ''], ['retries:\n  times: 2\n  after: 10m\n  serves: room-booking:requirements.holds.released-by-reply\n', '']], /Times: no start gets another try, so nothing goes on/],
  'how late, with none made up': [[['missed: once', 'missed: none'], ['retries:\n  times: 2\n  after: 10m\n  serves: room-booking:requirements.holds.released-by-reply\n', '']], /Times: missed starts aren't made up and a failed run isn't tried again/],
  'a failed run tried again however late': [[['missed: once', 'missed: none'], ['  begins-within: 4h\n', '']], /Times: a failed run is tried again, so begins-within says how late/],
  'tries that would all be too late': [[['begins-within: 4h', 'begins-within: 19m']], /Times: the last of 2 more tries can't begin before 20 minutes after the start was due, and begins-within drops it after 19m/],
  'a program found some other way': [[['at: needs.settings.TEXT_CONVERTER', 'at: needs.secrets.MAILBOX_KEY']], /References: at of workflow\.needs\.programs\.text-converter names the setting/],
  'a program nothing starts': [[['      - needs.programs.text-converter\n', '']], /Reach: workflow\.needs\.programs\.text-converter is used by nothing/],
  'a program at a path': [[['default: html2text', 'default: /usr/bin/html2text']], /Portable: \/usr\/bin\/html2text is a place/],
  'a program that starts others later': [[['default: html2text', 'default: crontab']], /Reach: workflow\.needs\.programs\.text-converter is started, and "crontab" can start things that go on after the run/],
  'a program handed a command to run': [[['default: html2text', 'default: sh -c html2text']], /Reach: workflow\.needs\.settings\.TEXT_CONVERTER says which program to start, so its default is a bare name/],
  'nothing said of a missing program': [[['      no-program:\n        does: No reply is read, and nothing is cancelled.\n        run: failures.no-converter\n', '']], /Fails: workflow\.steps\.read-replies starts another program, so fails says .* no-program/],
  "a program of the runner's": [[["The system's converter, version 2 or later, which turns a", "The runner's own command, version 2 or later. It turns a"]], /Reach: workflow\.needs\.programs\.text-converter is started, and "runner's own command" is what runs workflows/],
  'a step that relies on a program and does not say what a failure does': [[['  judge-reply:\n    does: Decides', '  tidy-text:\n    does: Tidies the text.\n    uses: needs.programs.text-converter\n    serves: room-booking:requirements.holds.released-by-reply\n  judge-reply:\n    does: Decides']], /Fails: workflow\.steps\.tidy-text relies on something that can fail/],
  "a program's output taken for the person's own": [[ROOM_CODES, ['from: needs.files.room-list', 'from: steps.tidy-text'], ['  judge-reply:\n    does: Decides', '  tidy-text:\n    does: Tidies the text.\n    builds-on: nothing\n    uses: needs.programs.text-converter\n    fails:\n      otherwise:\n        does: Nothing.\n        run: fails\n    serves: room-booking:requirements.holds.released-by-reply\n  judge-reply:\n    does: Decides'], NOT_OUTSIDE], /Claude: .*from workflow\.steps\.tidy-text, which has it from workflow\.needs\.programs\.text-converter, so it reads text from outside: nothing says only the person/],
  'a warning while it can still run': [[['within: 6h', 'within: 1h']], /Times: .*255 minutes after it was due/],
  'an operation it was not given': [[['        - contracts.room-booking-service.schema.Mutation.cancelBooking\n', '']], /Reach: workflow\.steps\.judge-reply\.claude\.answers\.not-needed calls .*cancelBooking, which needs/],
  'an operation nothing calls': [[['schema.Query.bookings\n        -', 'schema.Query.bookings\n        - contracts.room-booking-service.schema.Mutation.holdRoom\n        -']], /Reach: .* lists .*holdRoom, which no step calls/],
  'a role the operation refuses': [[['role: STAFF', 'role: FACILITIES']], /Reach: .*cancelBooking allows STAFF, not FACILITIES/],
  'an operation that does not exist': [[[CANCEL, CANCEL.replace('cancelBooking', 'dropBooking')]], /References: .*dropBooking doesn't resolve/],
  'a need nothing uses': [[['      - needs.files.room-list\n', '']], /Reach: workflow\.needs\.files\.room-list is used by nothing/],
  'write access no step needs': [[['one a line.\n      access: read', 'one a line.\n      access: read-write']], /Reach: workflow\.needs\.files\.room-list may be written to/],
  'a path on one computer': [[['what: Where the list of rooms is.', 'what: Where the list of rooms is, such as D:\\rooms.txt.']], /Portable: D:\\rooms\.txt\S* is a place on one computer/],
  'a home folder': [[['what: Where the list of rooms is.', 'what: Where it is, such as ~/rooms.txt.']], /Portable: ~\/rooms\.txt\S* is a place/],
  "a file's own path": [[['at: needs.settings.ROOM_LIST', 'at: needs.secrets.BOOKING_KEY']], /References: at of .* names the setting that says where it is/],
  'a change with no word on a repeat': [[['    repeat:\n      is: accepted\n      because: >\n        A run that dies between sending and noting it asks once more.\n', '']], /Repeat: workflow\.steps\.ask-desk changes something, so repeat says why/],
  'a limit on a step that changes nothing': [[['of: steps.ask-desk', 'of: [steps.ask-desk, steps.read-replies]']], /Limits: workflow\.limits\.asked limits workflow\.steps\.read-replies, which changes nothing/],
  'progress kept in a file': [[['kept-in: needs.outside.desk-chat', 'kept-in: needs.files.room-list']], /Repeat: .* is kept in needs\.files\.room-list/],
  'nothing said of a bad answer': [[['      bad-answer:\n        does: >\n          The booking stays, and the next start reads the reply again.\n        run: carries-on\n', '']], /Fails: workflow\.steps\.judge-reply asks Claude, so fails says what the run does on a bad-answer/],
  'a Claude step with access of its own': [[['    does: Decides for each reply whether it gives up the room.\n', '    does: Decides for each reply whether it gives up the room.\n    uses: needs.secrets.MAILBOX_KEY\n']], /Claude: workflow\.steps\.judge-reply asks Claude, which is given no tools and no access/],
  'Claude given a secret': [[['from: steps.read-replies', 'from: needs.secrets.MAILBOX_KEY']], /References: given of .* names where it comes from/],
  'Claude given what comes later': [[['from: steps.read-replies', 'from: [steps.read-replies, steps.ask-desk]']], /Claude: workflow\.steps\.judge-reply is given something from workflow\.steps\.ask-desk, which doesn't come before it/],
  'outside text passed off as the person\'s': [[['reads-outside-text: true', 'reads-outside-text: false']], /Claude: .* is given something from workflow\.steps\.read-replies, which has it from workflow\.needs\.outside\.mailbox, so it reads text from outside/],
  'an effect that is not on the list': [[['effects: changes-records', 'effects: cancels']], /Layout: effects of .* lists what can come of it/],
  'a change passed off as none': [[['effects: changes-records', 'effects: none']], /Claude: .*not-needed calls something that makes a change, so its effects aren't none/],
  'a failure that is not listed': [[['run: failures.no-replies', 'run: failures.no-mail']], /References: failures\.no-mail doesn't resolve/],
  'a run that ends some other way': [[['run: failures.no-replies', 'run: stops']], /Fails: .* the run is carries-on, fails or failures\.<name>, not stops/],
  'nothing said of other failures': [[['      otherwise:\n        does: Nothing is cancelled.\n        run: failures.no-replies\n', '']], /Fails: workflow\.steps\.read-replies relies on something that can fail/],
  'an exit code every workflow uses already': [[['exit-code: 10', 'exit-code: 3']], /Layout: .* an exit code of its own is from 10 to 99/],
  'a failure every workflow has already': [[['  no-replies:\n', '  timed-out:\n']], /Layout: .* every workflow has the failure timed-out already/],
  'days of the month and of the week together': [[['"30 6 * * 1-5"', '"30 6 1-31 * 1"']], /Layout: .*names days of the month and of the week/],
  'a start the clocks skip': [[['"30 6 * * 1-5"', '"30 2 * * *"']], /Times: "30 2 \* \* \*" never comes on 20\d\d-03-\d\d and comes twice on 20\d\d-10-\d\d in Europe\/Paris.*such as 1:30/],
  'one in the evening, where they change then': [[['"30 6 * * 1-5"', '"30 23 * * *"'], ['Europe/Paris', 'America/Santiago']], /Times: "30 23 \* \* \*" comes twice on 20\d\d-04-\d\d in America\/Santiago/],
  'a warning before a late start is given up': [[['begins-within: 4h', 'begins-within: 6h']], /Times: begun up to 6h late, a run can end 375 minutes after it was due, so finished-by can't be 6h/],
  'a number another reader takes for something else': [[['exit-code: 10', 'exit-code: 012']], /Layout: exit-code of .* whole number above 0, in plain digits/],
  'a number in hexadecimal': [[['at-most: 5\n', 'at-most: 0x7fffffff\n']], /Layout: at-most of .* in plain digits/],
  'a number with an exponent': [[['at-most: 5\n', 'at-most: 1e9\n']], /Layout: at-most of .* in plain digits/],
  'a zone spelled another way': [[['Europe/Paris', 'Europe/paris']], /Layout: time-zone of workflow\.starts/],
  'a file at two settings': [[['at: needs.settings.ROOM_LIST', 'at: [needs.settings.ROOM_LIST, needs.settings.ROOM_LIST]']], /Layout: at of .* is one reference, not a list/],
  'Claude run by two systems': [[['through: needs.outside.model', 'through: [needs.outside.model, needs.outside.desk-chat]']], /Layout: through of .* is one reference, not a list/],
  'a question answered in two places': [[['    where: needs.outside.desk-chat\n    meanwhile', '    where: [needs.outside.desk-chat, needs.outside.mailbox]\n    meanwhile']], /Layout: where of .* is one reference, not a list/],
  'a default that is a number': [[['what: Where the list of rooms is.', 'what: How many days.\n      default: 3']], /Layout: default of .* is text: put it in quotes/],
  'a reason that never is one': [[['        A run that dies between sending and noting it asks once more.', '        It only runs once.']], /Layout: because of .* "only runs once" is never a reason/],
  'a question asked on every run': [[['again: Never. The booking stays if nobody answers.', 'again: Every run.']], /Layout: again of .* is never every run/],
  'a change through access that only reads': [[["desk's channel in the office's chat.\n      access: read-write", "desk's channel in the office's chat.\n      access: read"]], /Reach: workflow\.steps\.ask-desk changes something, and nothing it uses may be written to/],
  'a question put where it can only read': [[['    where: needs.outside.desk-chat\n    meanwhile', '    where: needs.outside.mailbox\n    meanwhile']], /Reach: workflow\.asks\.keep-booking is put in workflow\.needs\.outside\.mailbox, which it may only read/],
  'progress kept where it can only read': [[['kept-in: needs.outside.desk-chat', 'kept-in: needs.outside.mailbox']], /Reach: workflow\.remembers\.asked-about is put in workflow\.needs\.outside\.mailbox/],
  'a secret for a system nothing uses': [[['  files:\n', '    spare:\n      what: Another system.\n      at: needs.settings.MAILBOX_ADDRESS\n      access: read\n      sends: nothing\n      limits: none known\n  files:\n'], ['  secrets:\n', '  secrets:\n    SPARE_KEY:\n      what: Its key.\n      for: needs.outside.spare\n']], /Reach: workflow\.needs\.secrets\.SPARE_KEY is used by nothing/],
  'nothing sent to what runs Claude': [[["sends: The text of each reply, without its sender's address.", 'sends: nothing']], /Claude: workflow\.needs\.outside\.model runs Claude, so its sends/],
  'a step after Claude that does not say what it acts on': [[['    acts-on: steps.judge-reply.claude.answers.unclear\n', '']], /Claude: workflow\.steps\.ask-desk changes something after Claude judged, so acts-on names the answers/],
  'a step that acts on an answer that leads to nothing': [[['effects: tells-the-person', 'effects: none']], /Claude: workflow\.steps\.ask-desk changes something, and .*unclear, which it acts on, has effects none/],
  'a step that calls what the answer does not say': [[['    acts-on: steps.judge-reply.claude.answers.unclear\n', '    acts-on: steps.judge-reply.claude.answers.unclear\n    calls: contracts.room-booking-service.schema.Mutation.cancelBooking\n']], /Claude: workflow\.steps\.ask-desk calls .*cancelBooking, which no answer it acts on says/],
  'telling the person where nothing is asked or told': [[['    acts-on: steps.judge-reply.claude.answers.unclear\n    uses: needs.outside.desk-chat', '    acts-on: steps.judge-reply.claude.answers.unclear\n    uses: [needs.outside.desk-chat, needs.outside.mailbox]'], ['access: read\n      sends: nothing', 'access: read-write\n      sends: nothing']], /Claude: .*ask-desk may write to workflow\.needs\.outside\.mailbox, and .* only tells-the-person/],
  'a step after Claude that says it acts on nothing, and may build on the answer': [[['    acts-on: steps.judge-reply.claude.answers.unclear\n', '    acts-on: nothing\n']], /Claude: workflow\.steps\.ask-desk changes something and says it acts on nothing, and it builds on workflow\.steps\.judge-reply, where Claude judged/],
  'the same, through a step between': [[['    acts-on: steps.judge-reply.claude.answers.unclear\n', '    acts-on: nothing\n    builds-on: steps.sort\n'], ['  ask-desk:\n    does: Asks', '  sort:\n    does: Sorts the answers.\n    builds-on: steps.judge-reply\n    serves: room-booking:requirements.holds.released-by-reply\n  ask-desk:\n    does: Asks']], /Claude: workflow\.steps\.ask-desk changes something and says it acts on nothing/],
  'a step that writes to an outside system, on an answer that only changes records': [[['    acts-on: steps.judge-reply.claude.answers.unclear\n    uses: needs.outside.desk-chat', '    acts-on: [steps.judge-reply.claude.answers.unclear, steps.judge-reply.claude.answers.not-needed]\n    uses: [needs.outside.desk-chat, needs.outside.mailbox]'], ['access: read\n      sends: nothing', 'access: read-write\n      sends: nothing']], /Claude: .*ask-desk may write to workflow\.needs\.outside\.mailbox, which someone else runs, so the effects of .*unclear and .*not-needed, which it acts on, have sends-to-others/],
  'a step that hands Claude something and says it has it from nowhere': [[['  judge-reply:\n    does: Decides', '  pick-text:\n    does: Keeps the text of each reply.\n    builds-on: nothing\n    serves: room-booking:requirements.holds.released-by-reply\n  judge-reply:\n    does: Decides'], ['from: steps.read-replies', 'from: steps.pick-text'], NOT_OUTSIDE], /Claude: workflow\.steps\.pick-text hands on something Claude is given, and says it has it from nowhere/],
  'the same, one step further back': [[['  judge-reply:\n    does: Decides', '  pick-text:\n    does: Keeps the text of each reply.\n    builds-on: nothing\n    serves: room-booking:requirements.holds.released-by-reply\n  sort-text:\n    does: Sorts it.\n    builds-on: steps.pick-text\n    serves: room-booking:requirements.holds.released-by-reply\n  judge-reply:\n    does: Decides'], ['from: steps.read-replies', 'from: steps.sort-text'], NOT_OUTSIDE], /Claude: workflow\.steps\.pick-text hands on something Claude is given/],
  'a step that acts on a later answer': [[['      - needs.programs.text-converter\n', '      - needs.programs.text-converter\n    acts-on: steps.judge-reply.claude.answers.unclear\n']], /Claude: .*read-replies acts on .*unclear, which doesn't come before it/],
  'a question before an answer that changes nothing': [[['effects: none', 'effects: none\n          only-after: asks.keep-booking']], /Claude: .* has effects none, so there is nothing for workflow\.asks\.keep-booking to be asked first/],
  'an effect nothing brings about': [[[CANCEL, '']], /Claude: .*not-needed has effects changes-records, and neither a call of its own nor a step that acts on it/],
  'outside text passed on by a step between': [[['  judge-reply:\n    does: Decides', '  pick-text:\n    does: Keeps the text of each reply.\n    serves: room-booking:requirements.holds.released-by-reply\n  judge-reply:\n    does: Decides'], ['from: steps.read-replies', 'from: steps.pick-text'], ['reads-outside-text: true', 'reads-outside-text: false']], /Claude: .* is given something from workflow\.steps\.pick-text, which has it from workflow\.needs\.outside\.mailbox/],
  'the go-ahead read from where the outside text comes from': [[['access: read\n      sends: nothing', 'access: read-write\n      sends: nothing'], ['    where: needs.outside.desk-chat\n    meanwhile', '    where: needs.outside.mailbox\n    meanwhile'], ['effects: changes-records', 'effects: deletes-for-good\n          only-after: asks.keep-booking']], /Claude: .*not-needed waits for workflow\.asks\.keep-booking, which is answered in workflow\.needs\.outside\.mailbox, where/],
  'the go-ahead asked of what runs Claude': [[["runs Claude.\n      access: read", "runs Claude.\n      access: read-write"], ['    where: needs.outside.desk-chat\n    meanwhile', '    where: needs.outside.model\n    meanwhile'], ['effects: changes-records', 'effects: deletes-for-good\n          only-after: asks.keep-booking']], /Claude: .* is answered in workflow\.needs\.outside\.model, where/],
  'a source it does not say others can have written': [[ROOM_CODES, ['      others-can-write: false\n', ''], NOT_OUTSIDE], /Claude: .*judge-reply is given something from workflow\.needs\.files\.room-list, so it reads text from outside: nothing says only the person can have written workflow\.needs\.files\.room-list/],
  'a source others can write, passed on by a step between': [[...PASSED_ON, ['      others-can-write: false\n', '      others-can-write: true\n'], NOT_OUTSIDE], /Claude: .*judge-reply is given something from workflow\.steps\.count-rooms, which has it from workflow\.needs\.files\.room-list, so it reads text from outside/],
  'a service it does not say others can have written': [[ROOM_CODES, ['from: needs.files.room-list', 'from: needs.services.room-booking-service'], ['      others-can-write: true\n', ''], NOT_OUTSIDE], /Claude: .*is given something from workflow\.needs\.services\.room-booking-service, so it reads text from outside/],
  'a setting it does not say others can have written': [[ROOM_CODES, ['from: needs.files.room-list', 'from: needs.settings.ROOM_LIST'], NOT_OUTSIDE], /Claude: .*nothing says only the person can have written workflow\.needs\.settings\.ROOM_LIST/],
  'what a step has from an earlier one, when it does not say it uses nothing of it': [[...PASSED_ON, ['    builds-on: nothing\n', ''], NOT_OUTSIDE], /Claude: .*from workflow\.steps\.count-rooms, which has it from workflow\.needs\.outside\.mailbox, so it reads text from outside: if workflow\.steps\.count-rooms uses nothing of that, its builds-on says which steps it does use/],
  "a summary of others' text given to a second Claude step": [[...SECOND_JUDGE], /Claude: workflow\.steps\.judge-again is given something from workflow\.steps\.judge-reply, so it reads text from outside/],
  "others' text written where only the person is said to write": [[WRITES_FILE, ['uses: needs.outside.desk-chat', 'uses: [needs.outside.desk-chat, needs.files.room-list]']], /Claude: workflow\.steps\.ask-desk can put text others wrote, or something made from it, in workflow\.needs\.files\.room-list, so others-can-write is true there/],
  "others' text written to a service by what Claude answers": [[['      others-can-write: true\n', '      others-can-write: false\n']], /Claude: .*not-needed can put text others wrote, .* in workflow\.needs\.services\.room-booking-service/],
  'an outside system said to hold only what the person wrote': [[['access: read\n      sends: nothing', 'access: read\n      others-can-write: false\n      sends: nothing']], /Layout: workflow\.needs\.outside\.mailbox has no field others-can-write/],
  'a Claude step that says what it builds on': [[['    does: Decides for each reply', '    builds-on: nothing\n    does: Decides for each reply']], /Claude: .*judge-reply asks Claude, so given says what it has from earlier steps, not builds-on/],
  'a step that builds on a later one': [[['      - needs.programs.text-converter\n', '      - needs.programs.text-converter\n    builds-on: steps.ask-desk\n']], /References: .*read-replies builds on workflow\.steps\.ask-desk, which doesn't come before it/],
  "write access to a workflow's own program": [[WRITES_FILE, ['what: The codes of the rooms to look at, one a line.', "what: The workflow's program and the rooms it looks at."]], /Reach: workflow\.needs\.files\.room-list may be written to, and "workflow's program" is what runs workflows/],
  'write access to where programs are kept': [[WRITES_FILE, ['what: Where the list of rooms is.', 'what: The folder the programs are in.']], /Reach: workflow\.needs\.files\.room-list may be written to, and "folder the programs" is/],
  "a key that can change the runner's settings": [[['Its keys open the whole mailbox, not only the replies.', "Its keys can also change the runner's schedules."]], /Reach: workflow\.needs\.outside\.mailbox .*"runner's schedules" is/],
  'a step that changes a schedule': [[['changes: One message for each unclear reply not asked about yet.', "changes: One message, and the workflow's own schedule."]], /Reach: workflow\.steps\.ask-desk .*"workflow's own schedule" is/],
  'a requirement nothing serves': [[['    serves:\n      - partly: room-booking:requirements.view.day-plan\n', '    serves: room-booking:requirements.run.noticed\n']], /Coverage: .*view\.day-plan/],
  'a line that is too long': [[['      Is this room still needed? If not, please cancel the booking.', '      Is this room still needed on that day? If not, please cancel the booking.']], /Width: /],
};
const HERE_ONLY = ['/srv/rooms/list.txt', '/usr/local/share/rooms.txt', '/data/rooms.txt', '$HOME/rooms.txt', 'file:///home/x/rooms.txt', 'http://192.168.1.20:8080/rooms', 'http://rooms-pc:8787/rooms', 'rooms-pc:8787', 'rooms-pc:80/list', 'nas.local', 'nas.tail1234.ts.net', '"[::1]:80"', '../rooms.txt', '10.0.0.5'];
test('refuses a place on one computer, however it is written', () => {
  const list = HERE_ONLY.map((at, i) => `    PLACE_${i}:\n      what: A place.\n      default: ${at}\n`).join('');
  const { out } = check(['  settings:\n', `  settings:\n${list}`]);
  for (const at of HERE_ONLY) {
    const line = `  settings:\n${list}`.split('\n').findIndex((l) => l.endsWith(`default: ${at}`)) + edited().split('\n').indexOf('  settings:') + 1;
    assert.match(out, new RegExp(`Portable: .*yaml:${line}\\)`), at);
  }
  const fine = ['https://rooms.example.com/list', 'and/or', '24/7', 'rooms.txt', 'v1.2.3', 'The /v1/messages/ and POST /rooms/list calls of the mail API.', 'Mail with priority:10 or higher.', '/api/rooms/list'];
  const ok = check(['  settings:\n', `  settings:\n${fine.map((at, i) => `    PLACE_${i}:\n      what: A place.\n      default: ${at}\n`).join('')}`]);
  assert.doesNotMatch(ok.out, /Portable:/);
});

test('takes what only the person can have written, straight or through a step, and asks for a look at who can write it', () => {
  for (const swaps of [[ROOM_CODES], PASSED_ON]) {
    const { out } = check(...swaps, NOT_OUTSIDE, ['effects: changes-records', 'effects: deletes-for-good']);
    assert.doesNotMatch(out, /reads text from outside|on Claude's answer alone/);
    assert.match(out, /Claude: workflow\.needs\.files\.room-list: check by hand that nobody but the person can have written what is in it, nor anything it was made from/);
  }
  assert.doesNotMatch(check(['      others-can-write: false\n', '']).out, /nobody but the person/);
});

test("refuses that only the person writes where the service's own contract says others do", () => {
  const dir = copy(ROOM_CODES, ['from: needs.files.room-list', 'from: needs.services.room-booking-service'], ['      others-can-write: true\n', '      others-can-write: false\n'], NOT_OUTSIDE);
  const at = path.join(dir, 'spec/contracts/room-booking-service/entities');
  mkdirSync(at);
  for (const said of ['properties:\n  note:\n    type: long-text\n    untrusted: true\n', 'belongs-to: every-tenant\nwritten-by:\n  add: everyone\n  change: nobody\n  remove: nobody\n']) {
    writeFileSync(path.join(at, 'booking.yaml'), `entity: booking\n${said}`);
    const r = spawnSync(process.execPath, [path.join(HERE, '../check-workflow.mjs'), path.join(dir, 'spec')], { encoding: 'utf8' });
    assert.match(r.stdout, /Claude: workflow\.needs\.services\.room-booking-service says only the person can have written what is in it, and its contract says others write (entities\.booking\.properties\.note|entities\.booking)/);
  }
});

test('asks for a look at each file it may write, and lets its own data be called what it is', () => {
  const files = [WRITES_FILE, ['uses: needs.outside.desk-chat', 'uses: [needs.outside.desk-chat, needs.files.room-list]'], ['      others-can-write: false\n', ''], ['effects: tells-the-person', 'effects: [tells-the-person, changes-records]']];
  const { status, out } = check(...files, ['what: Where the list of rooms is.', 'what: Where the theatre programme and the schedule of rooms are.']);
  assert.equal(status, 0, out);
  assert.match(out, /Reach: workflow\.needs\.files\.room-list: whoever schedules the workflow keeps programs and the runner's files out of the place it may write/);
  assert.doesNotMatch(check().out, /whoever schedules/);
});

test('asks for a look at what it takes on the word of whoever wrote the contract', () => {
  const notes = (...swaps) => check(...swaps).out.split('\n').filter((l) => /check by hand/.test(l)).length;
  const usual = notes();
  assert.match(check(...PASSED_ON).out, /Claude: workflow\.steps\.count-rooms builds on nothing: check by hand that it uses nothing of an earlier step/);
  assert.equal(notes(...PASSED_ON), usual + 1);
  const housekeeping = check(['    acts-on: steps.judge-reply.claude.answers.unclear\n', '    acts-on: nothing\n    builds-on: steps.read-replies\n'], ['effects: tells-the-person', 'effects: none']);
  assert.match(housekeeping.out, /Claude: workflow\.steps\.ask-desk acts on nothing: check by hand that no answer of Claude's decides whether or how it runs/);
  assert.equal(housekeeping.status, 0, housekeeping.out);
  const asked = check(['effects: changes-records', 'effects: [changes-records, deletes-for-good]\n          only-after: asks.keep-booking']);
  assert.equal(asked.status, 0, asked.out);
  assert.match(asked.out, /Claude: .*not-needed waits for workflow\.asks\.keep-booking: check by hand that only the person can answer there, that the question is about deletes-for-good, and that what happens meanwhile doesn't do it already/);
  assert.doesNotMatch(check(['effects: tells-the-person', 'effects: tells-the-person\n          only-after: asks.keep-booking']).out, /waits for .*check by hand/);
});

test('no limit is asked for, whatever a step changes', () => {
  const text = readFileSync(path.join(FIXTURE, 'spec/workflow.yaml'), 'utf8');
  const limits = /^limits:\n(?: .*\n)+/m.exec(text)[0];
  assert.doesNotMatch(check([limits, '']).out, /Limits:/);
});

test('what every workflow has to have needs no requirement of its own', () => {
  const { out } = check(['  input-good-for: 1h\n  serves: room-booking:requirements.holds.released-by-reply\n', '  input-good-for: 1h\n'], ['    of: steps.judge-reply\n    serves: room-booking:requirements.run.not-all-at-once\n', '    of: steps.judge-reply\n']);
  assert.doesNotMatch(out, /Nothing extra/);
  assert.match(check(['  after: 10m\n  serves: room-booking:requirements.holds.released-by-reply\n', '  after: 10m\n']).out, /Nothing extra: workflow\.retries/);
});

test('an operation that sends something to a model provider has that as an effect', () => {
  const dir = copy();
  const schema = path.join(dir, 'spec/contracts/room-booking-service/schema.graphql');
  const text = readFileSync(schema, 'utf8');
  const at = text.indexOf('  cancelBooking(');
  writeFileSync(schema, text.slice(0, at) + text.slice(at).replace('@allow(', '@calls(provider: "room-booking:model-providers.models-eu", sends: ["entities.booking.properties.holder"])\n    @allow('));
  const r = spawnSync(process.execPath, [path.join(HERE, '../check-workflow.mjs'), path.join(dir, 'spec')], { encoding: 'utf8' });
  assert.match(r.stdout, /Claude: .*not-needed calls .*cancelBooking, which sends something to others, so its effects have sends-to-others/);
});

test('notes a failure no operation it calls declares', () => {
  const { status, out } = check(['      NotOpen:\n', '      NotThere:\n']);
  assert.equal(status, 0, out);
  assert.match(out, /Fails: workflow\.steps\.judge-reply: nothing it calls declares the error NotThere/);
  assert.doesNotMatch(check().out, /declares the error/);
});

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

test('notes a run that can outlast its schedule, and starts every few hours that the clocks can skip', () => {
  const { status, out } = check(['"30 6 * * 1-5"', '["*/10 * * * *", "30 */2 * * *"]']);
  assert.equal(status, 0, out);
  assert.match(out, /Times: a run can take 15m, longer than the 10 minutes between its closest starts/);
  assert.match(out, /Times: "30 \*\/2 \* \* \*" .*Europe\/Paris/);
});

test('says when the last try only just fits, and when the tries reach into the next start', () => {
  assert.match(check(['begins-within: 4h', 'begins-within: 30m']).out, /Times: the last of 2 more tries is dropped when the ones before it take their whole time: it would begin 50 minutes after the start was due, and begins-within is 30m/);
  const hourly = check(['"30 6 * * 1-5"', '"30 * * * *"']);
  assert.equal(hourly.status, 0, hourly.out);
  assert.match(hourly.out, /Times: with every try, a start can take 65 minutes, longer than the 60 between its closest starts/);
  assert.doesNotMatch(check(['"30 6 * * 1-5"', '"30 * * * *"'], ['begins-within: 4h', 'begins-within: 45m']).out, /with every try/, 'none begins later than that');
  assert.doesNotMatch(check().out, /Times:/);
  const quiet = check(['within: 6h', 'within: 2d']);
  assert.equal(quiet.status, 0, quiet.out);
  assert.match(quiet.out, /Times: finished-by is 2d, longer than the 1440 minutes between its closest starts: .*not-run does/);
});

test('input may be good for one try, always, or a time that is worth giving', () => {
  for (const good of ['one-try', 'always', '3h']) assert.doesNotMatch(check(['input-good-for: 1h', `input-good-for: ${good}`]).out, /Times:|Layout:/);
  const long = check(['input-good-for: 1h', 'input-good-for: 4h']);
  assert.equal(long.status, 0, long.out);
  assert.match(long.out, /Times: input-good-for is 4h, .*comes to the same as always/);
});

test('points out every program to look at by hand', () => {
  assert.match(check().out, /Reach: workflow\.needs\.programs\.text-converter: check by hand what it can reach by itself, that text others wrote never gets into its arguments/);
});

test('the page shows when it runs, each step with the answers Claude may give, and all it may reach', () => {
  const doc = adapter.doc(adapter.load(FIXTURE).model);
  assert.equal(doc.kicker, 'Workflow contract');
  const section = (key) => doc.sections.find((s) => s.key === key);
  assert.deepEqual(section('step-judge-reply').blocks[0].items.map((i) => i.title), ['judge-reply', 'not-needed', 'needed', 'unclear']);
  const answer = section('step-judge-reply').blocks[0].items[1];
  assert.ok(answer.tags.some((t) => t.text === 'approves alone'));
  assert.deepEqual(answer.fields.find((f) => f.label === 'Can lead to').value, ['changes records']);
  assert.equal(section('needs').count, 15);
  assert.match(section('runs').blocks[0].items[0].body, /30 6 \* \* 1-5.*Europe\/Paris/);
  const [missed, late, good] = section('runs').blocks[0].items[0].fields;
  assert.match(missed.value, /made up with one run.*cut off is run once more/);
  assert.match(late.value, /^4h after a start was due/);
  assert.match(good.value, /goes on with what was read less than 1h ago/);
});

test('the page says what a step acts on, and does not guess whether Claude reads text from others', () => {
  const step = (dir, name) => adapter.doc(adapter.load(dir).model).sections.find((s) => s.key === `step-${name}`).blocks[0].items[0].fields;
  assert.match(JSON.stringify(step(FIXTURE, 'ask-desk').find((f) => f.label === 'Acts on')), /unclear/);
  assert.equal(step(copy(['      reads-outside-text: true\n', '']), 'judge-reply').find((f) => f.label === 'Text from outside').value, 'not said');
  assert.equal(step(copy(['reads-outside-text: true', 'reads-outside-text: "no"']), 'judge-reply').find((f) => f.label === 'Text from outside').value, 'not said');
});

test('the page says of each thing it needs whether others can have written it, and that not said is yes', () => {
  const needs = (dir) => Object.fromEntries(adapter.doc(adapter.load(dir).model).sections.find((s) => s.key === 'needs').blocks.flatMap((b) => b.items).map((i) => [i.title, i.fields.find((f) => f.label === 'Others can write what is in it')?.value]));
  const said = needs(FIXTURE);
  assert.deepEqual([said['room-booking-service'], said.mailbox, said['room-list'], said.ROOM_LIST, said.MAILBOX_KEY], ['yes', 'yes: someone else runs it', 'no, only the person can', 'not said, so yes', undefined]);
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
  ['a new limit', [['limits:\n', 'limits:\n  spare:\n    counts: Something.\n    at-most: 3\n    of: steps.ask-desk\n']], 'workflow.limits.spare', 'check'],
  ['another order of steps', [['  ask-desk:\n', '  ask-desk-later:\n'], ['  read-replies:\n', '  ask-desk:\n    does: Asks first.\n  read-replies:\n']], 'workflow.steps', 'check'],
  ['a secret that opens something else', [['for: needs.outside.mailbox', 'for: needs.outside.desk-chat']], 'workflow.needs.secrets.MAILBOX_KEY', 'major'],
  ['something sent where nothing was', [['sends: nothing', 'sends: The address of each holder.']], 'workflow.needs.outside.mailbox', 'major'],
  ['Claude reading text from others', [], 'workflow.steps.judge-reply', 'major', [['reads-outside-text: true', 'reads-outside-text: false']]],
  ['a file others can now write', [['others-can-write: false', 'others-can-write: true']], 'workflow.needs.files.room-list', 'major'],
  ['a file it no longer says only the person writes', [['      others-can-write: false\n', '']], 'workflow.needs.files.room-list', 'major'],
  ['a service said to hold only what the person wrote', [['others-can-write: true', 'others-can-write: false']], 'workflow.needs.services.room-booking-service', 'check'],
  ['a tighter limit', [['at-most: 5\n', 'at-most: 2\n']], 'workflow.limits.cancelled', 'check'],
  ['another program', [['  programs:\n', '  programs:\n    spare:\n      what: Another one.\n      at: needs.settings.TEXT_CONVERTER\n']], 'workflow.needs.programs.spare', 'major'],
  ["a program's output others no longer write", [['      at: needs.settings.TEXT_CONVERTER\n', '      at: needs.settings.TEXT_CONVERTER\n      others-can-write: false\n']], 'workflow.needs.programs.text-converter', 'check'],
  ['input that is good for longer', [['input-good-for: 1h', 'input-good-for: 2h']], 'workflow.starts', 'check'],
  ['a later last try', [['begins-within: 4h', 'begins-within: 5h']], 'workflow.starts', 'check'],
  ['another start', [['"30 6 * * 1-5"', '"30 7 * * 1-5"']], 'workflow.starts', 'check'],
  ['another exit code', [['exit-code: 10', 'exit-code: 11']], 'workflow.failures.no-replies', 'major'],
  ['progress kept elsewhere', [['kept-in: needs.outside.desk-chat', 'kept-in: needs.outside.mailbox']], 'workflow.remembers.asked-about', 'major'],
];
for (const [what, swaps, ref, verdict, was = []] of CHANGED) {
  test(`${what} is ${verdict}`, () => {
    const { changes } = classifyChanges(folderReader(copy(...was)), folderReader(copy(...swaps)), FIXTURE);
    assert.ok(changes.some((c) => c.ref === ref && c.verdict === verdict), JSON.stringify(changes));
  });
}

test('says what became of access beyond what it uses, and that Claude reads other text', () => {
  const why = (was, now, ref) => classifyChanges(folderReader(copy(...was)), folderReader(copy(...now)), FIXTURE).changes.filter((c) => c.ref === ref).map((c) => `${c.verdict}: ${c.why}`).join('\n');
  const without = [['      extra-access: >\n        Its keys open the whole mailbox, not only the replies.\n', '']];
  assert.match(why(without, [], 'workflow.needs.outside.mailbox'), /^major: it now gets more access than it uses/);
  assert.match(why([], without, 'workflow.needs.outside.mailbox'), /^minor: it no longer gets more access than it uses/m);
  assert.match(why([], [['Its keys open the whole mailbox, not', 'Its keys open every mailbox, not']], 'workflow.needs.outside.mailbox'), /^major: the access it gets beyond what it uses changed/);
  assert.match(why([['reads-outside-text: true', 'reads-outside-text: false']], [], 'workflow.steps.judge-reply'), /can now have been written by others/);
});

test('fields in another order are no change', () => {
  const moved = copy(['  times: 2\n  after: 10m\n', '  after: 10m\n  times: 2\n'], ['      is: safe\n      because: >\n        A cancelled booking can\'t be cancelled again: the service\n        answers NotOpen, which counts as done.\n', '      because: >\n        A cancelled booking can\'t be cancelled again: the service\n        answers NotOpen, which counts as done.\n      is: safe\n'], ['      - needs.outside.mailbox\n      - needs.files.room-list\n', '      - needs.files.room-list\n      - needs.outside.mailbox\n']);
  assert.deepEqual(classifyChanges(folderReader(FIXTURE), folderReader(moved), FIXTURE).changes, []);
});

test('rewrapping, moving a line or serving another requirement is no change', () => {
  const dir = copy(['description: >\n  Each working morning, cancels', '\ndescription: >\n  Each working\n  morning, cancels'], ['    of: steps.judge-reply\n    serves: room-booking:requirements.run.not-all-at-once', '    of: steps.judge-reply\n    serves: room-booking:requirements.run.noticed']);
  assert.deepEqual(classifyChanges(folderReader(FIXTURE), folderReader(dir), FIXTURE).changes, []);
});
