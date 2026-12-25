// What the shared review server asks of the adapter to serve every spec and
// list each under its solutions.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import adapter from '../review-adapter.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'spec-component-folders-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (rel, text) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};

test('a package holds a spec once it has a contract of its own, a draft included', () => {
  assert.equal(adapter.holds(dir), false);
  put('spec/contracts/other/api.d.ts', 'export {};\n');
  assert.equal(adapter.holds(dir), false, 'copies of others\u2019 contracts are not its own');
  put('spec/api.draft.d.ts', 'export declare function f(): void;\n');
  assert.equal(adapter.holds(dir), true);
});

test('it is part of each solution whose slice it holds, and of nothing else its locations name', () => {
  const slices = ['spec/plan/one', 'spec/plan/two', 'spec/sign-in-answer'].map((folder) => ({ folder }));
  assert.deepEqual(adapter.partOf({ slices }), ['one', 'two']);
});
