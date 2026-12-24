// What accepting a service's choice accepts (its `wording`, which review-viewer
// keeps a sum of): the whole item, so the page asks again when a rule changes.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import adapter from '../review-adapter.mjs';
import { contractDoc } from '../review-doc.mjs';

const EXAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../references/example/room-booking-service');
const dir = mkdtempSync(path.join(os.tmpdir(), 'choice-wording-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('a service choice is accepted with its rules, and not with the requirements it serves', () => {
  cpSync(EXAMPLE, dir, { recursive: true });
  const file = path.join(dir, 'spec/scalars/room-code.yaml');
  const given = readFileSync(file, 'utf8');
  const wording = (change) => {
    const data = YAML.parse(given);
    change(Object.values(data.rules)[0]);
    writeFileSync(file, YAML.stringify(data));
    const doc = contractDoc(adapter.load(dir).model);
    return doc.sections.flatMap((s) => s.blocks).flatMap((b) => b.items ?? []).find((i) => i.id === 'choice:scalars.room-code').wording;
  };
  const as = wording(() => {});
  assert.notDeepEqual(wording((r) => { r.rule = 'Something else.'; }), as);
  assert.deepEqual(wording((r) => { r.serves = []; }), as);
});
