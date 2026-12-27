// Which open findings stop a service from being specced: its own do, and one
// on the plan only when it names this component, or none.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(path.join(os.tmpdir(), 'findings-check-'));
after(() => rmSync(root, { recursive: true, force: true }));

const check = (name, folder = null, finding = 'SECRET\n') => {
  const dir = path.join(root, name);
  cpSync(path.join(HERE, '../../references/example'), dir, { recursive: true });
  // the solution folder itself, as specs written before slices name it
  writeFileSync(path.join(dir, 'room-booking-service/spec-locations.yaml'), 'room-booking: ../room-booking\ncontact-formats: ../contact-formats\n');
  if (folder) {
    mkdirSync(path.join(dir, folder, 'findings'), { recursive: true });
    writeFileSync(path.join(dir, folder, 'findings/one.md'), finding);
  }
  const r = spawnSync(process.execPath, [path.join(HERE, '../check-spec.mjs'), path.join(dir, 'room-booking-service/spec'), '--component', 'room-booking:solution-spec.components.room-booking-service'], { encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
};

test('a finding on the plan that names another component is a note, and nothing in it is printed', () => {
  const clean = check('clean');
  assert.equal(clean.status, 0, clean.out);
  const { status, out } = check('other', 'room-booking', 'SECRET about `solution-spec.components.release-rooms.owns`.\n');
  assert.equal(status, 0, out);
  assert.match(out, /^Findings: .*one\.md is an open finding on release-rooms: if this component relies on it/m);
  assert.doesNotMatch(out, /SECRET/);
});

const HOLDS = {
  'names this component': ['SECRET: `solution-spec.components.room-booking-service.does-not` and `solution-spec.components.release-rooms`.', /names this component/],
  'names a requirement this component has': ['SECRET: `requirements.view.free-rooms`, and `solution-spec.components.release-rooms`.', /names this component/],
  'names a connection of this component': ['SECRET: `solution-spec.connections.skill-books-rooms`, and `solution-spec.components.release-rooms`.', /names this component/],
  'names no component': ['SECRET: the stakes are higher than planned.', /names no component/],
  'names one in words only': ['SECRET: release-rooms should not exist.', /names no component/],
};
for (const [what, [text, says]] of Object.entries(HOLDS)) {
  test(`a finding on the plan that ${what} is an error`, () => {
    const { status, out } = check(what.replaceAll(' ', '-'), 'room-booking', text);
    assert.equal(status, 1, out);
    assert.match(out.split('\n').find((l) => l.startsWith('Findings: ')), says);
    assert.doesNotMatch(out, /SECRET/);
  });
}

test("a finding in the package's own folder is an error", () => {
  const { status, out } = check('own', 'room-booking-service');
  assert.equal(status, 1, out);
  assert.match(out, /^Findings: .*one\.md is open, so the component isn't ready to spec/m);
});
