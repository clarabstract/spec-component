// Script and skill contracts: how the Markdown is read, what the page
// shows of it, and the verdict each kind of change gets from script.md's
// and skill.md's "Breaking changes".
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { folderReader } from 'review-viewer/readers.mjs';
import { classifyChanges } from '../breaking-changes.mjs';
import { parseMarkdownContract } from '../markdown-contract.mjs';
import adapter from '../review-adapter.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const FILE = { script: 'spec/cli.md', skill: 'spec/contract.md' };
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
function edited(kind, fn, file = FILE[kind]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'markdown-contract-'));
  temps.push(dir);
  cpSync(path.join(FIXTURES, kind), dir, { recursive: true });
  const before = readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
  const text = fn(before);
  assert.notEqual(text, before, 'the edit changed something');
  writeFileSync(path.join(dir, file), text);
  return dir;
}
const text = (html) => html.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');

test('reading: items by section and name, escaped pipes kept, CRLF files the same', () => {
  const source = readFileSync(path.join(FIXTURES, FILE.script.replace('spec', 'script/spec')), 'utf8').replace(/\r\n/g, '\n');
  const { items, problems } = parseMarkdownContract(source, 'script');
  assert.deepEqual(problems, []);
  assert.deepEqual(items.map((i) => i.name), [
    'arguments-and-options.<room>', 'arguments-and-options.--format <name>', 'environment.BOOKING_TOKEN',
    'reads.contracts.room-booking-service.schema.Query.bookings', 'writes.stdout', 'writes.nothing else', 'exit-codes.0', 'exit-codes.2',
  ]);
  const format = items[1];
  assert.equal(format.cells.Meaning, '`text|json`: how `stdout` is written');
  assert.equal(items[2].markers[0].partly, true);
  const strip = (r) => r.items.map(({ name, line, end, cells, text: t }) => ({ name, line, end, cells, text: t }));
  assert.deepEqual(strip(parseMarkdownContract(source.replace(/\n/g, '\r\n'), 'script')), strip({ items }));
});

test('reading: an item listed twice is a problem, since its key no longer names one thing', () => {
  const { problems } = parseMarkdownContract('# x\n\n## Writes\n\n- `stdout`: a\n- `stdout`: b\n', 'script');
  assert.ok(problems.some((p) => p.check === 'Items' && /writes\.stdout is listed twice/.test(p.message) && p.line === 6));
});

test('a script page: everything the contract says is on it', () => {
  const { model } = adapter.load(path.join(FIXTURES, 'script'));
  const page = text(adapter.render(model, {}));
  for (const said of [
    "Prints one room's bookings for a day.", 'export-day-plan <room> [--format <name>]', 'A variable set to nothing counts as not set.',
    "The room's code, such as 2.14", 'one line per booking, its start, end and status.', 'The bookings were printed, or there are none', 'text|json: how stdout is written',
  ]) assert.ok(page.includes(said), `says "${said}"`);
  assert.ok(!page.includes('@spec('), 'markers are shown as what an item serves, not as text');
  const html = adapter.render(model, {});
  assert.match(html, /Served by[\s\S]*?<a class="ref" href="#output-writes-nothing-else"><code>writes\.nothing else<\/code><\/a>/);
  const at = adapter.targets(model).walkthrough.map((w) => w.at);
  for (const key of ['about', 'usage', 'arguments-and-options', 'environment', 'reads', 'writes', 'exit-codes']) assert.ok(at.includes(key), `${key} takes a comment`);
});

test('a skill page: its name and description from SKILL.md, and format links that open', () => {
  const { model } = adapter.load(path.join(FIXTURES, 'skill'));
  const html = adapter.render(model, {});
  assert.ok(text(html).includes('Holds and confirms a meeting room. Use when someone asks for a room.'));
  assert.match(html, /<a href="https:\/\/github\.com\/example\/book-a-room\/blob\/v1\.0\/references\/held-rooms\.md">held-rooms format<\/a>/);
  const { lines } = adapter.load(edited('skill', () => 'no frontmatter', 'SKILL.md'));
  assert.match(lines.join(), /SKILL\.md has no frontmatter/);
});

test('a contract that does not fit its layout still loads, and says where', () => {
  const dir = edited('script', (t) => t.replace('## Reads', '## Inputs'));
  const { model, lines } = adapter.load(dir);
  assert.ok(lines.some((l) => /spec\/cli\.md:\d+: "## Inputs" isn't a section/.test(l)));
  assert.ok(text(adapter.render(model, {})).includes('bookings of <room>, for today.'), 'its text is shown all the same');
});

const CHANGES = [
  ['script', 'a variable removed', (t) => t.replace(/^\| `BOOKING_TOKEN`.*\n/m, ''), 'environment.BOOKING_TOKEN', 'major'],
  ['script', 'a new required option', (t) => t.replace(/^(\| `--format.*\n)/m, '$1| `--day` | yes | None | The day | x |\n'), 'arguments-and-options.--day', 'major'],
  ['script', 'a new optional option', (t) => t.replace(/^(\| `--format.*\n)/m, '$1| `--day` | no | today | The day | x |\n'), 'arguments-and-options.--day', 'minor'],
  ['script', 'a default changed', (t) => t.replace('| no | `text` |', '| no | `json` |'), 'arguments-and-options.--format <name>', 'major'],
  ['script', 'a required argument made optional, with a default', (t) => t.replace('| `<room>` | yes | None |', '| `<room>` | no | all |'), 'arguments-and-options.<room>', 'minor'],
  ['script', 'a meaning reworded', (t) => t.replace('The arguments are wrong', 'The room is unknown'), 'exit-codes.2', 'check'],
  ['script', 'an output described differently', (t) => t.replace('one line per booking', 'one JSON object per booking'), 'writes.stdout', 'check'],
  ['script', "a section's own text changed", (t) => t.replace('counts as not set', 'is an error'), 'environment', 'check'],
  ['script', 'the usage line changed', (t) => t.replace('[--format <name>]\n', '--format <name>\n'), 'usage', 'check'],
  ['script', 'the command renamed', (t) => t.replace('# export-day-plan', '# print-day-plan'), 'about', 'major'],
  ['skill', 'a promise dropped', (t) => t.replace(/- `asks-first`[^\0]*$/, 'None\n'), 'promises.asks-first', 'major'],
  ['skill', 'an output with a new format version', (t) => t.replace('v1.0', 'v2.0'), 'outputs.held-rooms', 'check'],
  ['skill', 'a new promise', (t) => `${t}- \`is-quick\`: answers at once\n`, 'promises.is-quick', 'minor'],
  ['skill', 'the skill renamed', (t) => t.replace('name: book-a-room', 'name: rooms'), 'invocation', 'major', 'SKILL.md'],
  ['skill', 'its description changed', (t) => t.replace(' Use when someone asks for a room.', ''), 'invocation', 'check', 'SKILL.md'],
];
for (const [kind, what, fn, ref, verdict, file] of CHANGES) {
  test(`breaking changes, a ${kind}: ${what} is ${verdict}`, () => {
    const { changes } = classifyChanges(folderReader(path.join(FIXTURES, kind)), folderReader(edited(kind, fn, file)));
    assert.deepEqual(changes.map((c) => [c.ref, c.verdict]), [[ref, verdict]]);
  });
}

test('breaking changes: markers, line wrapping and an unchanged contract are none', () => {
  const serves = edited('script', (t) => t.replace('@spec(partly: "room-booking:requirements.access.two-roles")', '@spec(room-booking:requirements.access.two-roles)').replace('start, end and status.', 'start,\n  end and status.'));
  assert.equal(classifyChanges(folderReader(path.join(FIXTURES, 'script')), folderReader(serves)).effect, 'none');
});
