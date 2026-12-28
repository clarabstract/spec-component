// A slice is a copy of the component's part of a plan. A checker refuses a
// folder that could be the plan itself.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const HERE = import.meta.dirname;
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

for (const [script, from, ...options] of [['check-workflow.mjs', 'fixtures/workflow'], ['check-spec.mjs', '../../references/example/room-booking-service', '--slices']]) {
  test(`${script} refuses a slice that is a link or holds more than one does`, () => {
    const top = mkdtempSync(path.join(os.tmpdir(), 'slices-'));
    temps.push(top);
    const dir = path.join(top, 'package');
    cpSync(path.join(HERE, from), dir, { recursive: true });
    cpSync(path.join(HERE, '../../references/example/contact-formats'), path.join(top, 'contact-formats'), { recursive: true });
    const slice = path.join(dir, 'spec/plan/room-booking');
    const check = () => spawnSync(process.execPath, [path.join(HERE, '..', script), path.join(dir, 'spec'), ...options], { encoding: 'utf8' });

    mkdirSync(path.join(slice, 'spec/model-providers'), { recursive: true });
    writeFileSync(path.join(slice, 'spec/model-providers/one.yaml'), 'provider: one\n');
    writeFileSync(path.join(slice, 'README.md'), '# A slice\n');
    for (const f of ['desktop.ini', 'spec/Thumbs.db', 'spec/model-providers/.DS_Store']) writeFileSync(path.join(slice, f), 'x');
    assert.equal(check().status, 0, check().stdout);

    mkdirSync(path.join(slice, 'spec/requirements'));
    writeFileSync(path.join(slice, 'spec/requirements/view.yaml'), 'x: 1\n');
    const more = check();
    assert.equal(more.status, 1);
    assert.match(more.stdout, /^Slices: slice room-booking holds more than a slice does \(spec\/requirements\/view\.yaml\); have the slice copied in again/m);
    rmSync(path.join(slice, 'spec/requirements'), { recursive: true });
    assert.equal(check().status, 0);

    renameSync(slice, path.join(top, 'elsewhere'));
    symlinkSync(path.join(top, 'elsewhere'), slice, 'junction');
    const linked = check();
    assert.equal(linked.status, 1);
    assert.match(linked.stdout, /^Slices: slice room-booking is a link/m);
  });
}
