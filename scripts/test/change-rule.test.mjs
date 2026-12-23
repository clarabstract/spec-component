import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addChangeRule, RULE } from '../change-rule.mjs';

function component(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'change-rule-'));
  fs.mkdirSync(path.join(dir, 'spec'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}
const read = (dir) => fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');

test('writes the rule, and a second run changes nothing', () => {
  const dir = component();
  assert.equal(addChangeRule(dir), 'WRITTEN');
  assert.equal(read(dir), RULE);
  assert.equal(addChangeRule(dir), 'UNCHANGED');
});

test('keeps what CLAUDE.md already says, and its line endings', () => {
  const dir = component({ 'CLAUDE.md': '# Mine\r\n\r\nKeep this.\r\n' });
  addChangeRule(dir);
  assert.equal(read(dir), `# Mine\n\nKeep this.\n\n${RULE}`.replace(/\n/g, '\r\n'));
  assert.equal(addChangeRule(dir), 'UNCHANGED');
});

test('replaces an older copy of the rule in place', () => {
  const dir = component({ 'CLAUDE.md': `Above.\n\n${RULE.replace('Before writing code', 'Old words')}\nBelow.\n` });
  assert.equal(addChangeRule(dir), 'WRITTEN');
  assert.equal(read(dir), `Above.\n\n${RULE}\nBelow.\n`);
});

test('a new CLAUDE.md brings in an existing AGENTS.md', () => {
  const dir = component({ 'AGENTS.md': '# Agents\n' });
  addChangeRule(dir);
  assert.equal(read(dir), `@AGENTS.md\n\n${RULE}`);
});

test('refuses a folder with no spec, or half a block', () => {
  assert.throws(() => addChangeRule(fs.mkdtempSync(path.join(os.tmpdir(), 'change-rule-'))), /no spec/);
  assert.throws(() => addChangeRule(component({ 'CLAUDE.md': RULE.split('\n').slice(0, 4).join('\n') })), /only part/);
});
