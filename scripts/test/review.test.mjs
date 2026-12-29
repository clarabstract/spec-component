// The review page's pieces, against the skill's own example service.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { lifecycleDiagram } from '../lifecycle-diagram.mjs';
import { documentIn } from 'review-viewer/document-data.mjs';
import { filesReader, folderReader } from 'review-viewer/readers.mjs';
import { sumsNow } from '../goes-ahead.mjs';
import adapter from '../review-adapter.mjs';

const EXAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../references/example/room-booking-service');

test('the booking lifecycle: held, then confirmed, then cancelled at the bottom', () => {
  const booking = YAML.parse(readFileSync(path.join(EXAMPLE, 'spec/entities/booking.yaml'), 'utf8'));
  const d = lifecycleDiagram(booking.lifecycles.status, { performers: new Map([['confirm', [{ ref: 'schema.Mutation.confirmBooking', roles: ['STAFF'] }]]]) });
  assert.equal(d.kind, 'states');
  assert.deepEqual(d.layers.map((r) => r.map((c) => c.name)), [['held'], ['confirmed'], ['cancelled']]);
  assert.deepEqual(d.conns.map((c) => [c.from, c.to, c.label]), [
    ['state:held', 'state:confirmed', 'confirm'],
    ['state:held', 'state:cancelled', 'cancel'],
    ['state:confirmed', 'state:cancelled', 'cancel'],
  ]);
  assert.match(d.caption, /`confirm` by \{schema\.Mutation\.confirmBooking\} \(STAFF\); no operation performs `cancel`/);
});

test('reverse pairs share a two-way arrow; on-its-own transitions say so', () => {
  const d = lifecycleDiagram({
    starts: 'states.a',
    states: { a: '', b: '', c: '' },
    transitions: { pause: { from: 'states.a', to: 'states.b' }, resume: { from: 'states.b', to: 'states.a' }, expire: { from: 'states.b', to: 'states.c', after: '1 day' } },
    final: ['states.c'],
  });
  assert.deepEqual(d.conns.map((c) => [c.label, Boolean(c.both)]), [['pause / resume', true], ['expire (on its own)', false]]);
  assert.match(d.caption, /`expire` happens on its own, 1 day/);
});

test('the example service as a page: operations, entities, a state diagram', () => {
  const { model } = adapter.load(EXAMPLE);
  assert.equal(model.kind, 'service');
  const t = adapter.targets(model);
  assert.ok(t.items.some((i) => i.on === 'schema.Mutation.confirmBooking'));
  assert.ok(t.items.some((i) => i.on === 'entities.booking.lifecycles.status'));
  assert.ok(t.items.some((i) => i.on === 'room-booking:requirements.book.confirm'));
  const html = adapter.render(model, {});
  assert.match(html, /aria-label="booking status: state diagram"/);
  assert.match(html, /data-target="on:entities\.booking\.rules\.no-overlap"/);
  assert.doesNotMatch(html, /data-target="at:findings"/); // no findings file, no section
});

test('attention ratings: a rated item takes its level from review/attention.json', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ratings-'));
  try {
    cpSync(EXAMPLE, dir, { recursive: true });
    mkdirSync(path.join(dir, 'review'), { recursive: true });
    const rating = (level) => ({ level, factors: {}, route: 'rule' });
    writeFileSync(path.join(dir, 'review', 'attention.json'), JSON.stringify({
      reviewer: 'test', skill: 'spec-component', scope: 'room-booking-service',
      items: { 'entities.booking.rules.no-overlap': rating('review'), 'schema.Mutation.confirmBooking': rating('skip') },
    }));
    const file = path.join(dir, 'review', 'attention.json');
    const ratings = JSON.parse(readFileSync(file, 'utf8'));
    ratings.items['schema.Mutation.confirmBooking'].of = sumsNow(dir).get('schema.Mutation.confirmBooking'); // a Skip counts only of the text it was made of
    writeFileSync(file, JSON.stringify(ratings));
    const html = adapter.render(adapter.load(dir).model, {});
    assert.match(html, /data-target="on:entities\.booking\.rules\.no-overlap"[^>]*data-attention="high"/);
    assert.match(html, /data-target="on:schema\.Mutation\.confirmBooking"[^>]*data-attention="low"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('spec-reviewer findings: their own section, approved as a list, marked on what they break', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'findings-'));
  try {
    cpSync(EXAMPLE, dir, { recursive: true });
    mkdirSync(path.join(dir, 'review'), { recursive: true });
    writeFileSync(path.join(dir, 'review', 'findings.yaml'), [
      'package: room-booking-service',
      'mode: spec',
      'reviewed: { commit: 4e1c9a7, dirty: false, date: 2026-12-04 }',
      'findings:',
      '  - id: confirm-cancelled',
      '    kind: spec',
      '    severity: high',
      '    text: "{schema.Mutation.confirmBooking} says nothing about a cancelled booking."',
      '    cite: [spec/schema.graphql:155, ../elsewhere.ts:1]',
      '    breaks: entities.booking.lifecycles.status.transitions.confirm',
      '',
    ].join('\n'));
    const { model, lines } = adapter.load(dir);
    assert.deepEqual(lines.filter((l) => l.startsWith('review/findings.yaml')), ['review/findings.yaml: confirm-cancelled: ../elsewhere.ts:1 is outside the package']);
    const t = adapter.targets(model);
    assert.deepEqual(t.findings.map((f) => f.finding), ['confirm-cancelled']);
    assert.deepEqual(t.walkthrough[0], { ...t.walkthrough[0], at: 'findings', accepts: ['verdict', 'comment'] });
    const html = adapter.render(model, {});
    assert.match(html, /<aside [^>]*data-target="finding:confirm-cancelled" data-accepts="verdict comment"/);
    // the cited line, read from the package (highlighted, so read without the markup)
    assert.match(html.replace(/<\/?span[^>]*>/g, ''), /confirmBooking\(id: ID!\): ConfirmBookingPayload!/);
    // the lifecycle that holds the transition links back to the finding, and the finding to it
    assert.match(html, /id="lifecycle-entities-booking-lifecycles-status"[\s\S]*?href="#finding-finding-confirm-cancelled"/);
    assert.match(html, /<code>entities\.booking\.lifecycles\.status\.transitions\.confirm<\/code>, in <a class="ref" href="#lifecycle-entities-booking-lifecycles-status">/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a library page: the values of a union type or enum link to its export, in prose and replies', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'library-members-'));
  try {
    mkdirSync(path.join(dir, 'spec'));
    writeFileSync(path.join(dir, 'spec', 'api.draft.d.ts'), [
      '/** Why a check failed. */',
      "export type WallCheck = 'login_is_superuser' | 'login_bypasses_rls';",
      '/** How loud. */',
      'export enum Level { Quiet, Loud }',
      '/** Thrown on a gap. */',
      'export declare class WallError extends Error {}',
      '',
    ].join('\n'));
    const { model } = adapter.load(dir);
    assert.deepEqual(model.exports.find((e) => e.name === 'WallCheck').members, ['login_is_superuser', 'login_bypasses_rls']);
    assert.deepEqual(model.exports.find((e) => e.name === 'Level').members, ['Quiet', 'Loud']);
    assert.deepEqual(model.exports.find((e) => e.name === 'WallError').members, []);
    const html = adapter.render(model, {});
    assert.match(html, /id="export-wallcheck"/);
    const { markdown } = await import('review-viewer/markdown.mjs');
    const { linkOf } = await import('review-viewer/document-data.mjs');
    const reply = markdown('`login_bypasses_rls` and `WallError` and `other`', (name) => linkOf(documentIn(html), name)).children[0];
    const said = (n) => n.value ?? n.children.map(said).join('');
    assert.deepEqual(reply.children.filter((n) => n.tagName).map((n) => [n.properties.href ?? null, said(n)]), [['#export-wallcheck', 'login_bypasses_rls'], ['#export-wallerror', 'WallError'], [null, 'other']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the header line about choices to tick is left to the page to count, over the choices as targets', () => {
  const { model } = adapter.load(EXAMPLE);
  const html = adapter.render(model, {});
  // the page says the line itself, once it knows what is decided; its words and what they count are in the page's data
  assert.match(html, /<p[^>]*data-live-left[^>]*><\/p>/);
  const { summaryLive } = documentIn(html);
  assert.deepEqual(summaryLive.targets, ['note:scalars.room-code', 'note:schema.Query.bookings', 'note:schema.Mutation.confirmBooking']);
  for (const t of summaryLive.targets) assert.ok(adapter.targets(model).notes.some((n) => `note:${n.note}` === t), `${t} is a choice with a verdict box`);
  assert.equal(summaryLive.one, '{n} choice was made here without a requirement saying so: tick it first.');
  assert.doesNotMatch(html.replace(/<script[\s\S]*?<\/script>/g, ''), /tick (it|them) first/); // not said in the summary, which can't know what is rated Skip or decided
});

test('a later visit compares with the files the page reads: a finding that cites code has not changed, nor has the page when an unread file does', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kept-'));
  try {
    cpSync(EXAMPLE, dir, { recursive: true });
    const write = (rel, text) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), text); };
    write('src/hold.ts', 'export const hold = 1;\n');
    write('package.json', '{ "name": "room-booking", "version": "1.0.0" }');
    write('spec/conventions/style.md', 'Not on the page.\n');
    write('spec/plan/room-booking/README.md', 'Not on the page.\n');
    const finding = (line) => write('review/findings.yaml', YAML.stringify({ mode: 'code', findings: [{ id: 'one', kind: 'code', severity: 'high', text: 'Wrong.', cite: [`src/hold.ts:${line}`] }] }));
    finding(1);
    const kept = adapter.files.kept(folderReader(dir));
    assert.deepEqual(Object.keys(kept).filter((rel) => /conventions|README|^src/.test(rel)), []);
    assert.ok(kept['review/findings.yaml'] && kept['spec/schema.graphql']);
    assert.equal(kept['package.json'], '{"name":"room-booking"}');
    const compare = () => adapter.compare(dir, 'last-visit', Object.assign(folderReader(dir), { lastVisit: { reader: filesReader(new Map(Object.entries(kept))) } }));
    write('src/hold.ts', 'export const hold = 2;\n');
    write('package.json', '{ "name": "room-booking", "version": "1.0.1" }');
    assert.deepEqual(adapter.files.kept(folderReader(dir)), kept);
    let cmp = await compare();
    assert.deepEqual([cmp.items, cmp.gone, cmp.sections, cmp.notice], [[], [], [], undefined]);
    finding(2);
    cmp = await compare();
    assert.deepEqual(cmp.items.map((i) => [i.id, i.fields.map((f) => f.label)]), [['finding:one', ['Evidence']]], 'another citation is a change');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
