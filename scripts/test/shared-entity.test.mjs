// An entity every tenant shares says who may write it, and nothing in the
// spec contradicts that.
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
const WRITTEN_BY = 'written-by:\n  add: [FACILITIES]\n  change: nobody\n  remove: [FACILITIES]\n';

const EDIT = `type Mutation {
  """Renames a room."""
  renameRoom(
    id: ID!
    name: String! @spec(path: "entities.room.properties.name")
  ): AddRoomPayload!
    @effect(kind: WRITE)
    @allow(roles: [STAFF])
    @spec(serves: ["room-booking:requirements.rooms.manage"])

`;

const swap = (from, to) => (t) => {
  assert.ok(t.includes(from), `no ${from}`);
  return t.replace(from, to);
};

// The example service with its rooms shared by every tenant, then edited:
// { [file]: text => text }.
function service(edits = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'shared-entity-'));
  temps.push(root);
  cpSync(EXAMPLE, root, { recursive: true });
  const dir = path.join(root, 'room-booking-service');
  const shared = {
    // its rule and its definition are about bookings, which stay a tenant's
    [ROOM]: (t) => swap('properties:\n', `belongs-to: every-tenant\n${WRITTEN_BY}properties:\n`)(swap('boundary:\n  owns: [entities.booking]\n', '')(t)).replace(/^rules:\n[\s\S]*$/m, ''),
    [BOOKING]: swap('belongs-to: entities.room\n', ''),
    [SCHEMA]: (t) => [
      ['      requires: ["entities.room.rules.no-open-bookings-when-removed"]\n', ''],
      ['      applies: ["entities.room.definitions.free"]\n', ''],
      ['NotFound | HasOpenBookings', 'NotFound'],
      [/^"""The room has a held[\s\S]*?^}\n/m, ''],
    ].reduce((now, [from, to]) => now.replace(from, to), t),
  };
  for (const [rel, share] of Object.entries(shared)) {
    const text = share(readFileSync(path.join(dir, rel), 'utf8').replace(/\r\n/g, '\n'));
    writeFileSync(path.join(dir, rel), (edits[rel] ?? ((t) => t))(text));
  }
  return dir;
}
const writtenBy = (text) => ({ [ROOM]: swap(WRITTEN_BY, text) });
const check = (dir) =>
  new Promise((resolve) => {
    execFile(process.execPath, [path.join(here, '..', 'check-spec.mjs'), path.join(dir, 'spec')], (failed, stdout, stderr) =>
      resolve({ code: failed ? failed.code : 0, out: stdout + stderr }));
  });

describe('a shared entity the checker takes', { concurrency: 4 }, () => {
  const taken = {
    'roles and nobody': {},
    'everyone may add': writtenBy('written-by:\n  add: everyone\n  change: nobody\n  remove: [FACILITIES]\n'),
    'several roles': writtenBy('written-by:\n  add: [FACILITIES, STAFF]\n  change: [STAFF]\n  remove:\n    - FACILITIES\n'),
    'a link to another shared record': { [ROOM]: swap('  contact:\n', '  parent:\n    type: entities.room\n  contact:\n') },
    'nobody for all three, with no operation that writes it': {
      ...writtenBy('written-by:\n  add: nobody\n  change: nobody\n  remove: nobody\n'),
      [SCHEMA]: (t) => swap('      removes: ["entities.room"]\n', '')(swap('      creates: ["entities.room"]\n', '')(t)),
    },
  };
  for (const [name, edits] of Object.entries(taken)) {
    test(name, async () => {
      const { code, out } = await check(service(edits));
      assert.equal(code, 0, out);
    });
  }
});

describe('a shared entity the checker refuses', { concurrency: 4 }, () => {
  const refused = {
    'no written-by': [writtenBy(''), /Fields: belongs-to: every-tenant needs written-by \(entities\/room\.yaml/],
    'written-by on an entity of a tenant': [{ [BOOKING]: swap('properties:\n', `${WRITTEN_BY}properties:\n`) }, /Fields: written-by goes only with belongs-to: every-tenant \(entities\/booking\.yaml/],
    'a write left out': [writtenBy('written-by:\n  add: everyone\n  remove: [FACILITIES]\n'), /Fields: written-by is missing change/],
    'everyone may change': [writtenBy(WRITTEN_BY.replace('change: nobody', 'change: everyone')), /Fields: written-by\.change is everyone; it takes a list of roles or nobody/],
    'everyone may remove': [writtenBy(WRITTEN_BY.replace('remove: [FACILITIES]', 'remove: everyone')), /Fields: written-by\.remove is everyone/],
    'a role that is not in a list': [writtenBy(WRITTEN_BY.replace('add: [FACILITIES]', 'add: FACILITIES')), /Fields: written-by\.add is FACILITIES; it takes a list of roles or everyone or nobody/],
    'an empty list': [writtenBy(WRITTEN_BY.replace('change: nobody', 'change: []')), /Fields: written-by\.change is an empty list; write nobody/],
    'a role twice': [writtenBy(WRITTEN_BY.replace('add: [FACILITIES]', 'add: [FACILITIES, FACILITIES]')), /Fields: written-by\.add lists FACILITIES twice/],
    'a role the schema does not have': [writtenBy(WRITTEN_BY.replace('change: nobody', 'change: [CLEANERS]')), /Shared: written-by\.change of room names CLEANERS, which isn't a value of Role/],
    'a mutation that adds for a role left out': [{ [SCHEMA]: swap('@allow(roles: [FACILITIES])', '@allow(roles: [STAFF, FACILITIES])') }, /Shared: Mutation\.addRoom allows STAFF, but written-by\.add of room is FACILITIES \(schema\.graphql/],
    'a mutation that removes when nobody may': [writtenBy(WRITTEN_BY.replace('remove: [FACILITIES]', 'remove: nobody')), /Shared: Mutation\.removeRoom allows FACILITIES, but written-by\.remove of room is nobody/],
    'a mutation that changes a property when nobody may': [{ [SCHEMA]: swap('      removes: ["entities.room"]\n', '      changes: ["entities.room.properties.name"]\n') }, /Shared: Mutation\.removeRoom allows FACILITIES, but written-by\.change of room is nobody/],
    'a link to a record of a tenant': [{ [ROOM]: swap('  contact:\n', '  latest:\n    type: entities.booking\n  contact:\n') }, /Shared: entities\.room\.properties\.latest links to booking, which isn't shared/],
    'a part of it': [{ [ROOM]: (t) => `${t}boundary:\n  owns: [entities.booking]\n`, [BOOKING]: swap('properties:\n', 'belongs-to: entities.room\nproperties:\n') }, /Shared: booking belongs to room, which every tenant shares; a shared entity has no parts/],
    'a boundary with no parts': [{ [ROOM]: (t) => `${t}boundary:\n  owns: []\n` }, /Shared: room has a boundary/],
    'an empty item in a list': [writtenBy(WRITTEN_BY.replace('add: [FACILITIES]', 'add: [FACILITIES, ~]')), /Fields: written-by\.add has an item that isn't the name of a role/],
    "a rule about a tenant's records": [{ [ROOM]: (t) => `${t}definitions:\n  free:\n    kind: condition\n    definition: No {entities.booking} of it is held.\n    serves: [room-booking:requirements.view.free-rooms]\n` }, /Shared: room is shared but its text here is about booking, which isn't/],
    'an edit that names no change': [{ [SCHEMA]: swap('type Mutation {\n', EDIT) }, /Shared: Mutation\.renameRoom allows STAFF, but written-by\.change of room is nobody/],
  };
  for (const [name, [edits, expected]] of Object.entries(refused)) {
    test(name, async () => {
      const { code, out } = await check(service(edits));
      assert.equal(code, 1, out);
      assert.match(out, expected);
    });
  }

  // The booking is the one with a lifecycle, so share it too.
  const sharedBooking = (role) => swap('properties:\n', `belongs-to: every-tenant\nwritten-by:\n  add: [STAFF]\n  change: ${role}\n  remove: nobody\nproperties:\n`);
  test('a transition by a role that may not change it', async () => {
    const { code, out } = await check(service({ [BOOKING]: sharedBooking('[FACILITIES]') }));
    assert.equal(code, 1, out);
    assert.match(out, /Shared: Mutation\.confirmBooking allows STAFF, but written-by\.change of booking is FACILITIES/);
  });
  test('a transition that happens on its own', async () => {
    const { code, out } = await check(service({ [BOOKING]: (t) => sharedBooking('[STAFF]')(t).replace(/^( {6}confirm:\n)/m, '$1        after: 15 minutes\n') }));
    assert.equal(code, 1, out);
    assert.match(out, /Shared: transition status\.confirm of booking happens on its own/);
  });
});

test('notes: what every tenant reads that is sensitive, and text anyone may add', async () => {
  const open = WRITTEN_BY.replace('add: [FACILITIES]', 'add: everyone');
  const personal = swap('  name:\n', '  name:\n    sensitivity: personal\n    sensitivity-category: contact\n');
  const { code, out } = await check(service({ [ROOM]: (t) => personal(swap(WRITTEN_BY, open)(t)) }));
  assert.equal(code, 0, out);
  assert.match(out, /Shared: entities\.room\.properties\.name is personal and every tenant reads it/);
  assert.match(out, /Shared: entities\.room\.properties\.code is text anyone/);
  assert.match(out, /Shared: entities\.room\.properties\.name is text anyone may add and isn't marked untrusted/);
  const closed = await check(service());
  assert.doesNotMatch(closed.out, /Shared:/);
});

test("notes a tenant's owner or admin named to write what every tenant shares", async () => {
  const { code, out } = await check(service({ ...writtenBy(WRITTEN_BY.replace('change: nobody', 'change: [TENANT_ADMIN]')), [SCHEMA]: swap('enum Role {\n', 'enum Role {\n  """Runs one tenant."""\n  TENANT_ADMIN\n') }));
  assert.equal(code, 0, out);
  assert.match(out, /Shared: written-by\.change of room names TENANT_ADMIN: check by hand that a requirement or the person names it/);
});

test('breaking changes: sharing an entity asks for the person\'s yes, and so does letting more people write it', () => {
  const why = (from, to) => classifyChanges(folderReader(from), folderReader(to), to).changes.filter((c) => c.ref === 'entities.room').map((c) => c.why).join('\n');
  const shared = service();
  assert.match(why(path.join(EXAMPLE, 'room-booking-service'), shared), /only with the person's yes/);
  assert.match(why(shared, service(writtenBy(WRITTEN_BY.replace('change: nobody', 'change: [STAFF]')))), /allowing more lets them write for every tenant/);
});

test('breaking changes: sharing an entity is major, changing who writes it is for a person to judge', () => {
  const verdict = (from, to) => classifyChanges(folderReader(from), folderReader(to), to).changes.filter((c) => c.ref === 'entities.room').map((c) => c.verdict);
  const shared = service();
  assert.ok(verdict(path.join(EXAMPLE, 'room-booking-service'), shared).includes('major'));
  assert.deepEqual(verdict(shared, service(writtenBy(WRITTEN_BY.replace('change: nobody', 'change: [STAFF]')))), ['check']);
});

test('the review page shows who may write a shared entity', () => {
  const { model } = adapter.load(service());
  const page = adapter.render(model, {});
  assert.match(page, /no tenant: every tenant reads the same records/);
  assert.match(page, /change: nobody/);
});

test('the example in the format reference is well formed', () => {
  const reference = readFileSync(path.join(here, '..', '..', 'references', 'entity-spec-format.md'), 'utf8').replace(/\r\n/g, '\n');
  const block = /### Shared by every tenant\n[\s\S]*?```yaml\n([\s\S]*?)```/.exec(reference)[1];
  assert.deepEqual(YAML.parse(block), { 'belongs-to': 'every-tenant', 'written-by': { add: 'everyone', change: ['FACILITIES'], remove: 'nobody' } });
});
