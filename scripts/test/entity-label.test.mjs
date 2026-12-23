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
    'a stray brace': [{ [ROOM]: label('"{properties.code} {"') }, /Labels: label of room has a brace that isn't part of a reference/],
    'a property that does not exist': [{ [ROOM]: label('"{properties.nickname}"') }, /References: \{properties\.nickname\} doesn't resolve/],
    "another entity's property": [{ [BOOKING]: label('"{entities.room.properties.code}"') }, /Labels: label of booking holds \{entities\.room\.properties\.code\}, which is a property of room/],
    'something that is no property': [{ [ROOM]: label('"{properties.code} {identity}"') }, /Labels: label of room holds \{identity\}, which is an identity/],
    'a secret': [{ [ROOM]: steps(label('"{properties.name}"'), (t) => t.replace('  name:\n', '  name:\n    sensitivity: secret\n')) }, /Labels: label of room holds \{properties\.name\}, which is secret/],
    'a property the schema does not return': [{ [SCHEMA]: (t) => t.replace('  code: RoomCode!\n  name: String!\n', '  code: RoomCode!\n') }, /Labels: label of room holds name, which the schema's type for it doesn't return \(entities\/room\.yaml/],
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
    'a folded block': { [ROOM]: label('>\n  Room {properties.code},\n  {properties.name}') },
    'the full reference to its own property': { [ROOM]: label('"{entities.room.properties.code}"') },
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
    'personal is stricter than confidential': [{ [ROOM]: mark('name', ...personal), [BOOKING]: mark('start', 'sensitivity: confidential') }, 'personal', 'personal'],
    'a property outside the label does not count': [{ [ROOM]: mark('capacity', 'sensitivity: confidential') }, 'none', 'none'],
    'a level of its own does not reach what it links to': [{ [BOOKING]: mark('start', 'sensitivity: confidential') }, 'none', 'confidential'],
  };
  for (const [name, [edits, room, booking]] of Object.entries(levels)) {
    test(name, async () => {
      const { code, out } = await check(service(edits));
      assert.equal(code, 0, out);
      assert.ok(out.includes(`label of room has sensitivity ${room} (`), out);
      assert.ok(out.includes(`label of booking has sensitivity ${booking} (`), out);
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

test('the example entity in the format reference is the example service\'s own', () => {
  const reference = readFileSync(path.join(here, '..', '..', 'references', 'entity-spec-format.md'), 'utf8').replace(/\r\n/g, '\n');
  const block = /## Example entity\n[\s\S]*?```yaml\n([\s\S]*?)```/.exec(reference)[1];
  const file = readFileSync(path.join(EXAMPLE, 'room-booking-service', BOOKING), 'utf8');
  assert.deepEqual(YAML.parse(block), YAML.parse(file));
});
