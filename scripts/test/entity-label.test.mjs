// Every entity has a label: text and the entity's own properties, each
// one the schema returns.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { folderReader } from 'review-viewer/readers.mjs';
import { classifyChanges } from '../breaking-changes.mjs';
import adapter from '../review-adapter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE = path.join(here, '..', '..', 'references', 'example');
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const ROOM = 'spec/entities/room.yaml';
const BOOKING = 'spec/entities/booking.yaml';
const SCHEMA = 'spec/schema.graphql';

// The example service with some files edited: { [file]: text => text }.
function service(edits) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'entity-label-'));
  temps.push(root);
  cpSync(EXAMPLE, root, { recursive: true });
  const dir = path.join(root, 'room-booking-service');
  for (const [rel, edit] of Object.entries(edits)) {
    const before = readFileSync(path.join(dir, rel), 'utf8').replace(/\r\n/g, '\n');
    const now = edit(before);
    assert.notEqual(now, before, `the edit of ${rel} changed nothing`);
    writeFileSync(path.join(dir, rel), now);
  }
  return dir;
}
const label = (text) => (t) => t.replace(/^label: .*\n/m, text === null ? '' : `label: ${text}\n`);
// Leaves a room returned in full by one declared error alone, or, with
// that gone too, by nothing: a booking's link to it is then all there is.
const fullInErrorOnly = (t) => t.replace('items: [Room!]!', 'items: [ID!]!').replace('  room: Room\n', '  room: ID\n');
const linkOnly = (t) => fullInErrorOnly(t).replace('  message: String!\n  room: Room!\n', '  message: String!\n');
const steps = (...edits) => (t) => edits.reduce((now, edit) => edit(now), t);
const check = (dir) =>
  new Promise((resolve) => {
    execFile(process.execPath, [path.join(here, '..', 'check-spec.mjs'), path.join(dir, 'spec')], (failed, stdout, stderr) =>
      resolve({ code: failed ? failed.code : 0, out: stdout + stderr }));
  });

describe('a label the checker refuses', { concurrency: 4 }, () => {
  const refused = {
    'none at all': [{ [ROOM]: label(null) }, /Fields: top level is missing label \(entities\/room\.yaml/],
    'an empty one': [{ [ROOM]: label('') }, /Fields: top level\.label must be a value/],
    'a mapping, as a leading brace without quotes reads': [{ [ROOM]: label('{properties.code}') }, /Fields: top level\.label must be a value/],
    'text alone': [{ [ROOM]: label('A room') }, /Labels: label of room holds none of its properties/],
    'a date format on a text': [{ [ROOM]: label('"{properties.name, date, medium}"') }, /Labels: label of room holds \{properties\.name, date, medium\}, but a property of type short-text can't be written as a date/],
    'a pattern that can not be read': [{ [BOOKING]: label('"{properties.start, date, ::yQ}"') }, /Labels: label of booking holds \{properties\.start, date, ::yQ\}, but the pattern ::yQ can't be read/],
    'a format with no style': [{ [BOOKING]: label('"{properties.start, date}"') }, /but a date has the style short, medium, long, full or a pattern after ::/],
    'a stray brace': [{ [ROOM]: label('"{properties.code} {"') }, /Labels: label of room has a brace that isn't part of a reference/],
    'a property that does not exist': [{ [ROOM]: label('"{properties.nickname}"') }, /Labels: label of room holds \{properties\.nickname\}; a label holds only/],
    "another entity's property": [{ [BOOKING]: label('"{entities.room.properties.code}"') }, /Labels: label of booking holds \{entities\.room\.properties\.code\}; a label holds only/],
    'something that is no property': [{ [ROOM]: label('"{properties.code} {identity}"') }, /Labels: label of room holds \{identity\}; a label holds only/],
    'a secret': [{ [ROOM]: steps(label('"{properties.name}"'), (t) => t.replace('  name:\n', '  name:\n    sensitivity: secret\n')) }, /Labels: label of room holds \{properties\.name\}, which is secret/],
    'a property the schema does not return': [{ [SCHEMA]: (t) => t.replace('  code: RoomCode!\n  name: String!\n', '  code: RoomCode!\n') }, /Labels: label of room holds name, which type Room doesn't return \(entities\/room\.yaml/],
    'the long reference to its own property': [{ [ROOM]: label('"{entities.room.properties.code}"') }, /Labels: label of room holds \{entities\.room\.properties\.code\}; a label holds only/],
    'a secret written with escaped braces': [{ [ROOM]: steps(label('"{properties.code} \\x7bproperties.name\\x7d"'), (t) => t.replace('  name:\n', '  name:\n    sensitivity: secret\n')) }, /Labels: label of room holds \{properties\.name\}, which is secret/],
    'an escaped stray brace': [{ [ROOM]: label('"{properties.code} \\x7b"') }, /Labels: label of room has a brace/],
    'a type nothing returns as the only one with the property': [{ [SCHEMA]: (t) => `${t.replace('  code: RoomCode!\n  name: String!\n', '  code: RoomCode!\n')}\ntype RoomCard @spec(path: "entities.room") {\n  id: ID!\n  code: RoomCode!\n  name: String!\n}\n` }, /Labels: label of room holds name, which type Room doesn't return/],
    'an entity no type exposes': [{ [SCHEMA]: (t) => t.replace('type Room @spec(path: "entities.room")', 'type Room') }, /Labels: label of room holds code, which the schema doesn't return: no operation returns/],
    'an entity returned only as a link': [{ [SCHEMA]: linkOnly }, /Labels: label of room holds code, which the schema doesn't return: no operation returns a type exposing entities\.room in full/],
    'an entity returned only as a list of links': [{ [SCHEMA]: (t) => linkOnly(t).replace('  room: Room!\n', '  room: [Room!]!\n') }, /Labels: label of room holds code, which the schema doesn't return/],
    'an entity that links to itself, returned only as a link': [{ [SCHEMA]: (t) => linkOnly(t).replace('  contact: Email\n}', '  contact: Email\n  parent: Room\n}') }, /Labels: label of room holds code, which the schema doesn't return/],
    'an entity whose id may be null': [{ [SCHEMA]: (t) => t.replace('type Booking @spec(path: "entities.booking") {\n  id: ID!', 'type Booking @spec(path: "entities.booking") {\n  id: ID') }, /Labels: label of booking holds room, which the schema doesn't return: .* with id: ID!/],
    'a link whose type has more than the one returned in full': [{ [SCHEMA]: (t) => `${t.replace('  code: RoomCode!\n  name: String!\n', '  code: RoomCode!\n').replace('  room: Room!\n', '  room: RoomCard!\n')}\ntype RoomCard @spec(path: "entities.room") {\n  id: ID!\n  code: RoomCode!\n  name: String!\n}\n` }, /Labels: label of room holds name, which type Room doesn't return/],
    'a link to itself': [{ [ROOM]: steps(label('"{properties.code} {properties.parent}"'), (t) => t.replace('  contact:\n', '  parent:\n    type: entities.room\n  contact:\n')), [SCHEMA]: (t) => t.replace('  contact: Email\n}', '  contact: Email\n  parent: Room\n}') }, /Labels: label of room leads back to itself/],
    'links that go round in a circle': [
      {
        [ROOM]: steps(label('"{properties.code} {properties.latest}"'), (t) => t.replace('  contact:\n', '  latest:\n    type: entities.booking\n  contact:\n')),
        [SCHEMA]: (t) => t.replace('  contact: Email\n}', '  contact: Email\n  latest: Booking\n}'),
      },
      /Labels: label of room leads back to itself.*\n(.*\n)*?.*label of booking leads back to itself|Labels: label of booking leads back to itself.*\n(.*\n)*?.*label of room leads back to itself/,
    ],
  };
  for (const [name, [edits, expected]] of Object.entries(refused)) {
    test(name, async () => {
      const { code, out } = await check(service(edits));
      assert.equal(code, 1, out);
      assert.match(out, expected);
    });
  }
});

describe('a label the checker takes', { concurrency: 4 }, () => {
  const taken = {
    'the example, whose booking holds a link and a date': { [BOOKING]: label('"{properties.room}, {properties.start}"') },
    'a date and a time with a format each': { [BOOKING]: label('>\n  {properties.room} on {properties.start, date, ::yMMMd},\n  {properties.start, time, short}') },
    'a folded block': { [ROOM]: label('>\n  Room {properties.code},\n  {properties.name}') },
    'a type returned only through an interface': {
      [ROOM]: label('"{properties.code}"'),
      [SCHEMA]: (t) => `${t.replaceAll('[Room!]!', '[Place!]!').replaceAll(': Room!', ': Place!').replaceAll(': Room\n', ': Place\n').replace('type Room @spec', 'type Room implements Place @spec')}\ninterface Place {\n  id: ID!\n}\n`,
    },
    'a type returned in full only inside a declared error, and elsewhere as a link': { [SCHEMA]: fullInErrorOnly },
    'a second returned type with fewer properties': { [SCHEMA]: (t) => `${t.replace('type RoomPage {', 'type RoomPage {\n  cards: [RoomCard!]!')}\ntype RoomCard @spec(path: "entities.room") {\n  id: ID!\n  code: RoomCode!\n}\n` },
    'an optional property, a state and one the service sets': { [BOOKING]: label('"{properties.holder} {properties.status}"') },
    'a personal property': { [ROOM]: steps(label('"{properties.name}"'), (t) => t.replace('  name:\n', '  name:\n    sensitivity: personal\n    sensitivity-category: contact\n')) },
    'a property returned under another name': { [SCHEMA]: (t) => t.replace('  name: String!\n', '  title: String! @spec(path: "entities.room.properties.name")\n') },
  };
  for (const [name, edits] of Object.entries(taken)) {
    test(name, async () => {
      const { code, out } = await check(service(edits));
      assert.equal(code, 0, out);
      assert.match(out, /check-spec: 0 errors/);
    });
  }
});

describe('the level of a label, noted for each', { concurrency: 4 }, () => {
  const mark = (name, ...lines) => (t) => t.replace(`  ${name}:\n`, `  ${name}:\n${lines.map((l) => `    ${l}\n`).join('')}`);
  const personal = ['sensitivity: personal', 'sensitivity-category: contact'];
  const levels = {
    'nothing sensitive': [{ [ROOM]: label('"{properties.code}"') }, 'none', 'none'],
    'a linked label carries its level and its trust': [{ [ROOM]: mark('name', ...personal, 'untrusted: true') }, 'personal and is untrusted', 'personal and is untrusted'],
    'sensitive is stricter than personal': [{ [ROOM]: mark('name', 'sensitivity: sensitive', 'sensitivity-category: health'), [BOOKING]: mark('start', ...personal) }, 'sensitive', 'sensitive'],
    'personal is stricter than confidential': [{ [ROOM]: mark('name', ...personal), [BOOKING]: mark('start', 'sensitivity: confidential') }, 'personal', 'personal'],
    'a property outside the label does not count': [{ [ROOM]: mark('capacity', 'sensitivity: confidential') }, 'none', 'none'],
    'a level of its own does not reach what it links to': [{ [BOOKING]: mark('start', 'sensitivity: confidential') }, 'none', 'confidential'],
  };
  for (const [name, [edits, room, booking]] of Object.entries(levels)) {
    test(name, async () => {
      const { code, out } = await check(service(edits));
      assert.equal(code, 0, out);
      const says = (level) => (level.endsWith('untrusted') ? level : `${level} and is not untrusted`);
      assert.ok(out.includes(`label of room has sensitivity ${says(room)} (`), out);
      assert.ok(out.includes(`label of booking has sensitivity ${says(booking)} (`), out);
    });
  }
});

test('breaking changes: a label added is minor, removed major, changed for a person to judge', () => {
  const plain = service({ [ROOM]: label(null) });
  const labelled = path.join(EXAMPLE, 'room-booking-service');
  const other = service({ [ROOM]: label('"{properties.code}"') });
  const verdict = (from, to) => classifyChanges(folderReader(from), folderReader(to), to).changes.map((c) => [c.ref, c.verdict]);
  assert.deepEqual(verdict(plain, labelled), [['entities.room', 'minor']]);
  assert.deepEqual(verdict(labelled, plain), [['entities.room', 'major']]);
  assert.deepEqual(verdict(labelled, other), [['entities.room', 'check']]);
});

test('a draft is checked for its label like a final file', async () => {
  const dir = service({});
  const draft = readFileSync(path.join(dir, ROOM), 'utf8').replace(/\r\n/g, '\n');
  writeFileSync(path.join(dir, 'spec/entities/room.draft.yaml'), label('A room')(draft));
  const { code, out } = await check(dir);
  assert.equal(code, 1, out);
  assert.match(out, /Labels: label of room holds none of its properties \(entities\/room\.draft\.yaml/);
});

test('the review page shows the label', () => {
  const { model } = adapter.load(path.join(EXAMPLE, 'room-booking-service'));
  assert.match(adapter.render(model, {}), /<code>\{properties\.code\} \{properties\.name\}<\/code>/);
});

test('the example entity in the format reference is the example service\'s own', () => {
  const reference = readFileSync(path.join(here, '..', '..', 'references', 'entity-spec-format.md'), 'utf8').replace(/\r\n/g, '\n');
  const block = /## Example entity\n[\s\S]*?```yaml\n([\s\S]*?)```/.exec(reference)[1];
  const file = readFileSync(path.join(EXAMPLE, 'room-booking-service', BOOKING), 'utf8');
  assert.deepEqual(YAML.parse(block), YAML.parse(file));
});
