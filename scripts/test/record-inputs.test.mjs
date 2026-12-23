// An input of an operation on an existing record says which property it
// is the new value of. One that only shares a property's name is noted.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE = path.join(here, '..', '..', 'references', 'example');
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

// The example service with one more mutation, on a room unless said
// otherwise, and the lines the checker prints about its inputs.
async function inputNotes(args, { does = 'changes: ["entities.room.properties.capacity"]', types = '' } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'record-inputs-'));
  temps.push(root);
  cpSync(EXAMPLE, root, { recursive: true });
  const spec = path.join(root, 'room-booking-service', 'spec');
  const file = path.join(spec, 'schema.graphql');
  const before = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const now = before.replace('type Mutation {\n', `type Mutation {
  """Alters one."""
  alterOne(${args}): AddRoomPayload!
    @effect(kind: WRITE)
    @allow(roles: [FACILITIES])
    @spec(${does}, serves: ["room-booking:requirements.rooms.manage"])

`) + types;
  assert.notEqual(now, before);
  writeFileSync(file, now);
  const out = await new Promise((resolve) => {
    execFile(process.execPath, [path.join(here, '..', 'check-spec.mjs'), spec], (_, stdout, stderr) => resolve(stdout + stderr));
  });
  assert.match(out, /check-spec: /, out);
  assert.doesNotMatch(out, /Valid GraphQL|References:/, out);
  return out.split('\n').filter((line) => line.startsWith('Inputs:'));
}
const CAPACITY = '@spec(path: "entities.room.properties.capacity")';

describe('inputs of an operation on an existing record', { concurrency: 4 }, () => {
  const noted = {
    'a changed property without a path': ['id: ID!, capacity: Int', {}, 'argument capacity of Mutation.alterOne'],
    'a property it does not list as changed': ['id: ID!, name: String!', {}, 'argument name of Mutation.alterOne'],
    'a field of an input object': ['id: ID!, input: AlterOneInput!', { types: '\ninput AlterOneInput {\n  capacity: Int\n}\n' }, 'input field AlterOneInput.capacity'],
    'with the ID inside the input object': ['input: AlterOneInput!', { types: '\ninput AlterOneInput {\n  id: ID!\n  capacity: Int\n}\n' }, 'input field AlterOneInput.capacity'],
    'with the ID named by its path': ['target: ID! @spec(path: "entities.room"), capacity: Int', {}, 'argument capacity of Mutation.alterOne'],
    'when it creates another entity too': ['id: ID!, capacity: Int', { does: 'creates: ["entities.booking"], changes: ["entities.room.properties.capacity"]' }, 'argument capacity of Mutation.alterOne'],
    'when it only removes the record': ['id: ID!, capacity: Int', { does: 'removes: ["entities.room"]' }, 'argument capacity of Mutation.alterOne'],
  };
  for (const [name, [args, options, label]] of Object.entries(noted)) {
    test(`noted: ${name}`, async () => {
      const lines = await inputNotes(args, options);
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.ok(lines[0].startsWith(`Inputs: ${label} has the name of entities.room.properties.`), lines[0]);
    });
  }

  const silent = {
    'one with the path': [`id: ID!, capacity: Int ${CAPACITY}`],
    'one with a path to something else': ['id: ID!, capacity: Int @spec(path: "entities.room.properties.name")'],
    'an amount under another name': ['id: ID!, amount: Int!'],
    'an operation that creates the record': ['id: ID!, capacity: Int', { does: 'creates: ["entities.room"]' }],
    'a record named by something other than its ID': ['code: RoomCode!, capacity: Int'],
    'two IDs with nothing to say which is the record': ['id: ID!, input: AlterOneInput!', { types: '\ninput AlterOneInput {\n  id: ID!\n  capacity: Int\n}\n' }],
    'inputs in a list': ['inputs: [AlterOneInput!]!', { types: '\ninput AlterOneInput {\n  id: ID!\n  capacity: Int\n}\n' }],
    'an operation on records of two entities': ['id: ID!, capacity: Int', { does: 'changes: ["entities.room.properties.capacity", "entities.booking.properties.end"]' }],
    'the parts of an input with the path': [`id: ID!, input: AlterOneInput! ${CAPACITY}`, { types: '\ninput AlterOneInput {\n  capacity: Int\n}\n' }],
  };
  for (const [name, [args, options]] of Object.entries(silent)) {
    test(`not noted: ${name}`, async () => assert.deepEqual(await inputNotes(args, options), []));
  }

  test('one the service sets gets no note, since it can never be an input', async () => {
    assert.deepEqual(await inputNotes('id: ID!, holder: String!', { does: 'changes: ["entities.booking.properties.room"]' }), []);
  });
});
