// UI contracts: what check-ui.mjs refuses, what the page shows, and the
// verdict each kind of change gets from ui.md's "Breaking changes".
import { contractDoc } from '../review-doc.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { folderReader } from 'review-viewer/readers.mjs';
import { classifyChanges } from '../breaking-changes.mjs';
import adapter from '../review-adapter.mjs';
import { parseUiContract } from '../ui-contract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures/ui');
const SOURCE = readFileSync(path.join(FIXTURE, 'spec/ui.yaml'), 'utf8').replace(/\r\n/g, '\n');
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

function edited(...swaps) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ui-contract-'));
  temps.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  let text = SOURCE;
  for (const [from, to] of swaps) {
    const next = text.replace(from, to);
    assert.notEqual(next, text, `the edit of ${from} changed something`);
    text = next;
  }
  writeFileSync(path.join(dir, 'spec/ui.yaml'), text);
  return dir;
}
const check = (dir) => spawnSync(process.execPath, [path.join(HERE, '../check-ui.mjs'), path.join(dir, 'spec')], { encoding: 'utf8' });
const changes = (...swaps) => classifyChanges(folderReader(FIXTURE), folderReader(edited(...swaps)), FIXTURE).changes.map((c) => [c.verdict, c.ref]);

test('reading: every item by its reference, a state serving what its screen does, CRLF the same', () => {
  const { items, problems } = parseUiContract(SOURCE);
  assert.deepEqual(problems, []);
  assert.deepEqual(items.map((i) => i.name), [
    'ui.everywhere.facilities-only', 'ui.screens.room-day', 'ui.screens.room-day.shows.bookings',
    'ui.screens.room-day.states.loading', 'ui.screens.room-day.states.empty', 'ui.screens.room-day.states.error',
    'ui.screens.room-day.actions.remove-room', 'ui.screens.add-room', 'ui.screens.add-room.actions.add-room', 'ui.screens.add-room.rules.keeps-draft',
  ]);
  assert.deepEqual(items[3].markers, items[1].markers);
  assert.equal(items[0].markers[0].partly, true);
  assert.deepEqual(parseUiContract(SOURCE.replace(/\n/g, '\r\n')).items, items);
});

const REFUSED = {
  'a field the format lacks': [['    url: /rooms/new\n', '    url: /rooms/new\n    colour: blue\n'], /^Layout: .*no field colour/m],
  'a screen with no address and no opener': [['    url: /rooms/new\n', ''], /^Screens: ui\.screens\.add-room has no url/m],
  'two screens at one url': [['url: /rooms/new', 'url: /rooms/:code?day=<date>'], /^Screens: .*same url/m],
  'a screen of fetched data without a loading state': [[/ {6}loading:\n.*\n.*\n/, ''], /^States: .*loading state/m],
  'a screen of fetched data without an error state': [[/ {6}error:\n.*\n.*\n/, ''], /^States: .*error state/m],
  'a call with no otherwise': [['          otherwise: >\n            The room stays, with a message that it wasn\'t removed.\n', ''], /^Fails: .*remove-room calls something/m],
  'an error the operation never raises': [['HasOpenBookings:', 'SlotTaken:'], /^Fails: .*declares the error SlotTaken/m],
  'an operation the callee lacks': [['Mutation.removeRoom', 'Mutation.dropRoom'], /^References: .*dropRoom doesn't resolve/m],
  'something shown from a mutation': [['Query.bookings', 'Mutation.addRoom'], /^References: .*comes from a query/m],
  'a call to something that is no operation': [['Mutation.removeRoom', 'Booking'], /^References: .*schema\.Booking isn't an operation/m],
  'two screens whose urls differ only in a name': [['url: /rooms/new', 'url: /rooms/:id?day=<date>'], /^Screens: .*same url/m],
  'a screen named like the start of a reference': [['  add-room:\n    url', '  contracts:\n    url'], /^Layout: .*nothing can be named contracts/m],
  'an action that goes to no screen': [['goes-to: screens.add-room', 'goes-to: screens.room-day.states.empty'], /^References: goes-to names a screen/m],
  'an action serving nothing': [[/ {8}serves: room-booking:requirements\.rooms\.manage\n {2}add-room/, '  add-room'], /^Nothing extra: ui\.screens\.room-day\.actions\.remove-room/m],
  'YAML cut short': [['screens:\n', 'screens: [\n'], /^Parses: /m],
};
for (const [what, [swap, says]] of Object.entries(REFUSED)) {
  test(`the checker refuses ${what}`, () => {
    const r = check(edited(swap));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, says);
  });
}

test('the checker notes a declared error left to otherwise', () => {
  const r = check(edited(['          NotFound: As when it worked, since the room is gone.\n', '']));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^Fails: .*remove-room leaves NotFound to otherwise/m);
});

test('the checker refuses an item from the solution that says something was added', () => {
  const dir = edited();
  const file = path.join(dir, 'review/provenance.yaml');
  const entry = 'ui.screens.room-day:\n  origin: from-solution\n';
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  assert.ok(text.includes(entry));
  writeFileSync(file, text.replace(entry, `${entry}  added: today without a day\n`));
  const run = check(dir);
  assert.notEqual(run.status, 0);
  assert.match(run.stdout + run.stderr, /from-solution with added/);
});

test('the page: a section per screen, what each action does when it fails, links between screens', () => {
  const html = adapter.render(adapter.load(FIXTURE).model, {});
  for (const says of ['Screen: room-day', 'Screen: add-room', 'On every screen', 'HasOpenBookings', 'Otherwise', '/rooms/new']) assert.ok(html.includes(says), says);
  const target = adapter.targets(adapter.load(FIXTURE).model).items.find((i) => i.on === 'ui.screens.add-room');
  assert.match(html, new RegExp(`<dt>Goes to</dt><dd>.*?href="#${target.dom}"`));
});

// The fixture as a mobile app: one screen without a URL, and the four rules.
const MOBILE_RULES = ['offline', 'resume', 'back', 'old-versions'];
const plan = (dir, platform) => {
  const file = path.join(dir, 'spec/plan/room-booking/spec/solution-spec.yaml');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/( +)kind: ui/, `$&\n$1platform: ${platform}`));
};
function mobile(...swaps) {
  const rules = MOBILE_RULES.map((name) => `  ${name}:\n    rule: What the app does here.\n`).join('');
  const dir = edited(
    ['title: Facilities\n', 'title: Facilities\nplatform: mobile\n'],
    ['everywhere:\n', `everywhere:\n${rules}`],
    ['    url: /rooms/new\n', '    entry: The second tab.\n'],
    ...swaps,
  );
  plan(dir, 'mobile');
  const file = path.join(dir, 'review/provenance.yaml');
  writeFileSync(file, `${MOBILE_RULES.map((name) => `ui.everywhere.${name}:\n  origin: own\n`).join('')}${readFileSync(file, 'utf8')}`);
  return dir;
}

test('a mobile app: a screen reached by a tab needs no url, and its page says what it is', () => {
  const dir = mobile();
  const r = check(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const { model } = adapter.load(dir);
  const doc = contractDoc(model);
  assert.deepEqual([doc.kicker, doc.kindIcon], ['Mobile app contract', 'mobile']);
  const html = adapter.render(model, {});
  assert.ok(html.includes('The second tab.'));
  assert.ok(!html.includes('serves nothing'), 'the four rules may serve no requirement');
  assert.equal(contractDoc(adapter.load(FIXTURE).model).kindIcon, 'ui');
});

for (const name of MOBILE_RULES) {
  test(`the checker refuses a mobile app that doesn't say ${name}`, () => {
    const r = check(mobile([`  ${name}:\n    rule`, `  other-${name}:\n    rule`]));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`^Mobile: .*ui\\.everywhere\\.${name}:`, 'm'));
  });
}

test('the checker refuses a mobile screen nothing leads to, an entry on a web page and an unknown platform', () => {
  assert.match(check(mobile(['    entry: The second tab.\n', ''])).stdout, /^Screens: ui\.screens\.add-room has no url.*or entry says/m);
  assert.match(check(edited(['    url: /rooms/new\n', '    entry: The second tab.\n'])).stdout, /^Mobile: ui\.screens\.add-room has an entry/m);
  assert.match(check(edited(['title: Facilities\n', 'title: Facilities\nplatform: watch\n'])).stdout, /^Layout: platform is web or mobile, not watch.*ui\.yaml:3/m);
});

test('the checker refuses a contract for another platform than the plan', () => {
  const dir = edited();
  plan(dir, 'mobile');
  assert.match(check(dir).stdout, /^Mobile: the plan of room-booking has platform mobile, and the contract web/m);
  const other = edited();
  plan(other, 'web');
  assert.equal(check(other).status, 0);
});

test('moving a UI to another platform is major; saying it is a web page is no change', () => {
  assert.deepEqual(changes(['title: Facilities\n', 'title: Facilities\nplatform: mobile\n']), [['major', 'about']]);
  assert.deepEqual(changes(['title: Facilities\n', 'title: Facilities\nplatform: web\n']), []);
});

test('a full reference inside the file names the same screen as the short one', () => {
  const r = check(edited(['goes-to: screens.add-room', 'goes-to: ui.screens.add-room']));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('a contract that cannot be parsed is an error, not a contract with everything removed', () => {
  assert.throws(() => changes(['screens:\n', 'screens: [\n']), /ui\.yaml isn't valid YAML/);
});

test('breaking changes: what is taken away is major, what is added minor, the rest a person decides', () => {
  assert.deepEqual(changes(['url: /rooms/new', 'url: /new-room']), [['major', 'ui.screens.add-room']]);
  assert.deepEqual(changes(['      remove-room:', '      drop-room:']), [['major', 'ui.screens.room-day.actions.remove-room'], ['minor', 'ui.screens.room-day.actions.drop-room']]);
  assert.deepEqual(changes(['The room is gone, and', 'The room is hidden, and']), [['check', 'ui.screens.room-day.actions.remove-room']]);
  assert.deepEqual(changes([/ {6}empty:\n.*\n.*\n/, '']), [['check', 'ui.screens.room-day.states.empty']]);
  assert.deepEqual(changes(['      keeps-draft:', '      keeps-half:']), [['check', 'ui.screens.add-room.rules.keeps-draft'], ['check', 'ui.screens.add-room.rules.keeps-half']]);
  assert.deepEqual(changes(['          - room-booking:requirements.rooms.unique-code\n', '']), []); // which requirement it serves is nobody else's concern
});

test('the review page links a rule named in a sentence, when one rule has the name', () => {
  const item = (name, kind, plain, screen) => ({ name, kind, plain, screen, line: 1, markers: [], fields: { rule: 'As ends-midway says, not `ends-midway.x`, loading or keeps-day.' } });
  const doc = contractDoc({
    kind: 'ui',
    name: 'x',
    contract: 'spec/ui.yaml',
    slices: [],
    requirements: new Map(),
    provenance: new Map(),
    items: [
      item('ui.everywhere.ends-midway', 'rule', 'ends-midway', null),
      item('ui.everywhere.loading', 'rule', 'loading', null),
      item('ui.screens.a.rules.keeps-day', 'rule', 'keeps-day', 'a'),
      item('ui.screens.b.rules.keeps-day', 'rule', 'keeps-day', 'b'),
    ],
  });
  const refs = doc.sections.find((s) => s.key === 'everywhere').blocks[0].items.map((c) => c.refs);
  assert.deepEqual(refs, [['everywhere.ends-midway', 'ends-midway'], ['everywhere.loading']]);
  assert.equal(doc.sections.find((x) => x.key === 'everywhere').blocks[0].items[1].body, 'As {ends-midway} says, not `ends-midway.x`, loading or keeps-day.');
});
