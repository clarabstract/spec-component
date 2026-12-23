import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// What the person asks for directly has no requirement to cite. A service
// contract may hold it in a modify, as the other kinds' may.
const here = path.dirname(fileURLToPath(import.meta.url));
const example = path.join(here, '..', '..', 'references', 'example');

function service() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-request-'));
  fs.cpSync(example, root, { recursive: true });
  const spec = path.join(root, 'room-booking-service', 'spec');
  // One operation and one YAML item lose what they serve.
  const schema = path.join(spec, 'schema.graphql');
  const text = fs.readFileSync(schema, 'utf8');
  const at = text.indexOf('serves: [', text.indexOf('type Mutation'));
  assert.ok(at > 0);
  fs.writeFileSync(schema, `${text.slice(0, at)}serves: []${text.slice(text.indexOf(']', at) + 1)}`);
  const scalar = path.join(spec, 'scalars', 'room-code.yaml');
  const before = fs.readFileSync(scalar, 'utf8');
  const after = before.replace(/serves:\s*(\[[^\]]*\]|(\r?\n\s+- [^\n]*)+)/, 'serves: []');
  assert.notEqual(after, before);
  fs.writeFileSync(scalar, after);
  return spec;
}
const check = (spec, ...args) => {
  const run = spawnSync(process.execPath, [path.join(here, '..', 'check-spec.mjs'), spec, ...args], { encoding: 'utf8' });
  return { code: run.status, out: run.stdout + run.stderr };
};

test('an item that serves nothing is an error in a build and a note in a modify', () => {
  const spec = service();
  const build = check(spec);
  assert.equal(build.code, 1, build.out);
  assert.match(build.out, /Operations: Mutation\.\w+ has a @spec without serves/);
  assert.match(build.out, /Nothing extra: .* has no serves/);

  const modify = check(spec, '--modify');
  assert.equal(modify.code, 0, modify.out);
  assert.match(modify.out, /has a @spec without serves; fine if the person asked for it directly/);
  assert.match(modify.out, /has no serves; fine if the person asked for it directly/);
});
