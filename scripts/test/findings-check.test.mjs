// Which open findings stop a service from being specced: its own do, and one
// on the plan only when it touches this component or one it relies on.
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

const check = (name, ...withFinding) => {
  const dir = path.join(root, name);
  cpSync(path.join(HERE, '../../references/example'), dir, { recursive: true });
  // the solution folder itself, as specs written before slices name it
  writeFileSync(path.join(dir, 'room-booking-service/spec-locations.yaml'), 'room-booking: ../room-booking\ncontact-formats: ../contact-formats\n');
  for (const folder of withFinding) {
    mkdirSync(path.join(dir, folder, 'findings'), { recursive: true });
    writeFileSync(path.join(dir, folder, 'findings/one.md'), 'SECRET\n');
  }
  const r = spawnSync(process.execPath, [path.join(HERE, '../check-spec.mjs'), path.join(dir, 'room-booking-service/spec'), '--component', 'room-booking:solution-spec.components.room-booking-service'], { encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
};

test('a finding on the plan is a note, and nothing in it is printed', () => {
  const clean = check('clean');
  assert.equal(clean.status, 0, clean.out);
  const { status, out } = check('plan', 'room-booking');
  assert.equal(status, 0, out);
  assert.match(out, /^Findings: .*one\.md is an open finding on the plan: if it touches this component/m);
  assert.doesNotMatch(out, /SECRET/);
});

test("a finding in the package's own folder is an error", () => {
  const { status, out } = check('own', 'room-booking-service');
  assert.equal(status, 1, out);
  assert.match(out, /^Findings: .*one\.md is open, so the component isn't ready to spec/m);
});
