// Agents often start these through a link to the skill's folder. A script
// that doesn't notice it was started prints nothing and exits 0, which
// reads as "nothing wrong".
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
// every script that reads its arguments or checks a contract can be started
const started = readdirSync(SCRIPTS).filter((name) => name.endsWith('.mjs') && name !== 'contract-checks.mjs' && (name.startsWith('check-') || /process\.argv/.test(readFileSync(join(SCRIPTS, name), 'utf8'))));

test('there are scripts to try', () => assert.ok(started.length > 8, started.join()));

for (const name of started) {
  test(`${name} runs when started through a link`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'link-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    symlinkSync(SCRIPTS, join(dir, 'scripts'), 'junction');
    const run = (at) => spawnSync(process.execPath, [join(at, name)], { encoding: 'utf8', input: '', timeout: 60000 });
    const [through, direct] = [run(join(dir, 'scripts')), run(SCRIPTS)];
    assert.notEqual(through.stdout + through.stderr, '', 'it printed nothing');
    assert.equal(through.status, direct.status);
  });
}
