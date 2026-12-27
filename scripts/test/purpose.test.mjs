// What a component is for, first on its page, and a library's doc comments
// drawn as the Markdown they are.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import adapter from '../review-adapter.mjs';
import { contractDoc } from '../review-doc.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const load = (...where) => adapter.load(path.resolve(HERE, ...where)).model;

test('the purpose is the plan\u2019s, from the slice, and comes before the counts', () => {
  const model = load('../../references/example/room-booking-service');
  const [slice] = model.slices;
  assert.ok(slice.purpose);
  const { purpose } = contractDoc(model);
  assert.equal(purpose, `${slice.purpose}.`);
  const html = adapter.render(model, {}).replace(/<script[\s\S]*?<\/script>/g, '');
  assert.ok(html.indexOf('class="doc-purpose"') > 0 && html.indexOf('class="doc-purpose"') < html.indexOf('class="summary"'));
});

test('solutions that say it differently each have a line; with none, the contract\u2019s own first paragraph', () => {
  const model = load('fixtures/script');
  const slices = (...purposes) => purposes.map((purpose, i) => ({ name: `s${i + 1}`, folder: '', purpose }));
  const of = (more) => contractDoc({ ...model, ...more }).purpose;
  assert.equal(of({ slices: slices('Books rooms', 'Books rooms.', 'Frees  rooms') }), 'For `s1` and `s2`: Books rooms.\n\nFor `s3`: Frees rooms.');
  assert.equal(of({ slices: slices('Books rooms', 'Books rooms') }), 'Books rooms.');
  assert.equal(of({ slices: slices(null), intro: 'First,\nin two lines.\n\nSecond.' }), 'First, in two lines.');
  assert.equal(of({ slices: [], intro: null, description: null }), null);
});

test('a library\u2019s doc comments are Markdown on the page, but not an api.md', () => {
  const model = load('fixtures/library');
  const exportsOf = (m) => contractDoc(m).sections.find((s) => s.key === 'exports').blocks[0].items;
  assert.ok(exportsOf(model).every((i) => i.docComments && i.codeLanguage === 'typescript'));
  assert.ok(exportsOf({ ...model, contract: 'spec/api.md' }).every((i) => !i.docComments));
  assert.match(adapter.render(model, {}), /class="doc-comment"/);
});
