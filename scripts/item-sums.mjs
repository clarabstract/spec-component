// What a rating of each item of a contract has to have seen, as a sum per
// item: what the item says, what the requirements it serves say, and
// everything in the contract that is no item's own.
//
// An operation has the types it takes and returns in its sum, and an export
// the helper types it needs. The rest is in every item's: prose, comments,
// top-level fields, types no operation reaches, the slices and the contracts
// copied into it. So whatever changes, at least one item's sum does.

import { parse as parseGraphql, print, visit } from 'graphql';
import YAML from 'yaml';
import { folderReader } from 'review-viewer/readers.mjs';
import { contentHash } from 'review-viewer/review-files.mjs';
import { NOTED } from './commit-records.mjs';
import { keptFiles } from './review-model.mjs';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const inOrder = (v) => (Array.isArray(v) ? v.map(inOrder) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, inOrder(v[k])])) : v);
const DATA = [['entities', 'entities'], ['scalars', 'scalars'], ['value-types', 'valueTypes']];

/** Every item that has to have a record and a rating, by the key both have it under. */
export function itemNames(model) {
  if (model.kind === 'library') return model.exports.filter((e) => e.serves.length || !e.neededBy.length).map((e) => e.name); // a type only others need has none
  if (model.kind !== 'service') return model.items.map((i) => i.name);
  return [...model.operations.map((o) => o.ref), ...DATA.flatMap(([section, field]) => model[field].map((x) => `${section}.${x.key}`))];
}

/** Whether the contract itself has something of that name: an item, an export, or a part of a service's schema or of one of its entities. */
export function isInContract(model, reader, key) {
  if (itemNames(model).includes(key) || (model.exports ?? []).some((e) => e.name === key)) return true;
  if (model.kind !== 'service') return false;
  const [section, name, ...rest] = key.split('.');
  if (section === 'schema') {
    const doc = model.schemaFile ? parseGraphql(reader.read(model.schemaFile)) : { definitions: [] };
    if (name === undefined) return doc.definitions.some((d) => d.kind === 'SchemaDefinition');
    const [field, argument, ...more] = rest;
    if (more.length) return false;
    const named = (nodes, wanted) => (nodes ?? []).filter((n) => n.name?.value === wanted);
    let found = named(doc.definitions, name);
    if (field !== undefined) found = found.flatMap((d) => named(d.fields ?? d.values, field));
    if (argument !== undefined) found = found.flatMap((f) => named(f.arguments, argument));
    return found.length > 0;
  }
  const at = DATA.find(([s]) => s === section);
  const item = at && model[at[1]].find((x) => x.key === name);
  let value = item?.data;
  for (const k of rest) value = isObject(value) && Object.hasOwn(value, k) ? value[k] : undefined;
  return value !== undefined;
}

// What a `#` starts, in YAML and GraphQL. It takes some text for a comment too, which only asks for more ratings.
const comments = (text) => text.match(/(?<=^|\s)#.*$/gm) ?? [];

// { items: key -> what it says, rest: what in the contract's own files no item says, own: those files }
function parts(model, files) {
  if (model.kind === 'library') {
    const said = (e) => [e, ...model.exports.filter((x) => x.neededBy.includes(e.name))].map((x) => x.declaration);
    const rest = model.exports.reduce((text, e) => (e.declaration ? text.replace(e.declaration, () => '') : text), files[model.contract].replace(/\r\n/g, '\n'));
    return { items: new Map(model.exports.map((e) => [e.name, said(e)])), rest, own: [model.contract] };
  }
  if (model.kind === 'service') return serviceParts(model, files);
  const text = files[model.contract];
  if (model.sections) {
    const lines = text.split(/\r?\n/);
    const items = new Map(model.items.map((i) => [i.name, lines.slice(i.line - 1, i.end).join('\n')]));
    for (const i of model.items) lines.fill('', i.line - 1, i.end);
    return { items, rest: lines.join('\n'), own: [model.contract] };
  }
  // the order of a workflow's steps is part of what it does
  const placeless = (v) => (Array.isArray(v) ? v.map(placeless) : isObject(v) ? Object.fromEntries(Object.entries(v).filter(([k, x]) => k !== 'line' || typeof x !== 'number').map(([k, x]) => [k, placeless(x)])) : v);
  const steps = model.items.filter((i) => i.kind === 'step').map((i) => i.name);
  const items = new Map(model.items.map((i) => [i.name, { ...placeless(i), ...(i.kind === 'step' ? { after: steps[steps.indexOf(i.name) - 1] ?? null } : {}) }]));
  const top = Object.entries(YAML.parse(text) ?? {}).filter(([, v]) => !isObject(v));
  return { items, rest: [inOrder(Object.fromEntries(top)), comments(text)], own: [model.contract] };
}

function serviceParts(model, files) {
  const items = new Map();
  const rest = [];
  const own = [];
  for (const [section, field] of DATA) {
    for (const x of model[field]) {
      items.set(`${section}.${x.key}`, x.data);
      own.push(x.rel);
      rest.push(comments(files[x.rel]));
    }
  }
  let doc = null;
  try {
    doc = model.schemaFile && parseGraphql(files[model.schemaFile]);
  } catch {} // the checker says what is wrong with it, and the whole file counts as the rest
  if (!doc) return { items, rest, own };
  own.push(model.schemaFile);
  rest.push(comments(files[model.schemaFile]));
  const isRoot = (d) => ['ObjectTypeDefinition', 'ObjectTypeExtension'].includes(d.kind) && ['Query', 'Mutation'].includes(d.name.value);
  const types = new Map();
  for (const d of doc.definitions) if (d.name && !isRoot(d) && d.kind !== 'DirectiveDefinition') types.set(d.name.value, [...(types.get(d.name.value) ?? []), d]);
  const named = (node) => {
    const names = [];
    visit(node, { NamedType: (n) => { names.push(n.name.value); } });
    return names;
  };
  const reached = new Set();
  for (const root of doc.definitions.filter(isRoot)) {
    for (const f of root.fields ?? []) {
      const names = new Set(named(f));
      for (const name of names) for (const d of types.get(name) ?? []) for (const n of named(d)) names.add(n);
      for (const name of names) reached.add(name);
      items.set(`schema.${root.name.value}.${f.name.value}`, [print(f), ...[...names].sort().flatMap((name) => (types.get(name) ?? []).map(print))]);
    }
    rest.push(print({ ...root, fields: [] }));
  }
  rest.push(doc.definitions.filter((d) => !isRoot(d) && !(d.name && types.get(d.name.value)?.includes(d) && reached.has(d.name.value))).map(print));
  return { items, rest, own };
}

// A slice's requirements without the statements an item serves, which are that item's.
function unserved(text, slice, served) {
  const walk = (node, ref) => {
    if (isObject(node)) return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v, `${ref}.${k}`)]));
    return served.has(ref) ? null : node;
  };
  try {
    return [walk(YAML.parse(text), `${slice.name}:requirements`), comments(text)];
  } catch {
    return text;
  }
}

/**
 * The sum of each item, and of each key in the provenance record, as the
 * folder is now. A part of an item has that part's words, and a key that is in
 * no item only what is no item's. `gone`: what nextGone made of the items taken out.
 */
export function itemSums(dir, model, gone = null, reader = folderReader(dir)) {
  const files = keptFiles(reader);
  const { items, rest, own } = parts(model, files);
  const said = (key) => {
    if (items.has(key)) return items.get(key);
    const item = [...items.keys()].filter((k) => key.startsWith(`${k}.`)).sort((a, b) => b.length - a.length)[0];
    if (!item) return null;
    return key.slice(item.length + 1).split('.').reduce((v, k) => (isObject(v) ? v[k] : undefined), items.get(item)) ?? items.get(item);
  };
  const keys = [...new Set([...itemNames(model), ...model.provenance.keys()])].map((key) => {
    const text = JSON.stringify(said(key));
    const from = model.provenance.get(key)?.requirements ?? [];
    return { key, text, serves: [...model.requirements.keys()].filter((ref) => from.includes(ref) || text.includes(ref)) };
  });
  const served = new Set(keys.flatMap((k) => k.serves));
  const others = Object.keys(files).filter((rel) => (rel === 'SKILL.md' || rel.startsWith('spec/')) && !own.includes(rel) && !finalOfDraft(rel, files)).sort().map((rel) => {
    const slice = model.slices.find((s) => rel === `${s.folder}/spec/requirements.yaml`);
    return [rel.replace('.draft.', '.'), slice ? unserved(files[rel], slice, served) : files[rel]];
  });
  const words = (v) => JSON.stringify(v).replace(/(?:\s|\\+[nrt])+/g, ' ');
  const outside = contentHash(words([rest, others, gone === null ? [] : [gone]]));
  return new Map(keys.map(({ key, text, serves }) => [key, contentHash(words([text, serves.map((ref) => [ref, model.requirements.get(ref).statement]), outside]))]));
}
// a final that a draft beside it replaces says nothing
const finalOfDraft = (rel, files) => !rel.includes('.draft.') && rel.replace(/(\.d)?\.[^./]+$/, (end) => `.draft${end}`) in files;

/** The sum that stands for every item taken out so far: `gone`, from before, and the names of those that went since. */
export const nextGone = (gone, names) => (names.length ? contentHash(JSON.stringify([gone, [...names].sort()])) : gone);

const jsonIn = (reader, rel) => {
  try {
    return JSON.parse(reader.read(rel));
  } catch {
    return null;
  }
};

/**
 * The sum of each item, and `gone`, the sum of those taken out since any were
 * noted. Where nothing was noted, the ratings say which there were.
 */
export function nowSums(dir, model, reader = folderReader(dir)) {
  const was = jsonIn(reader, NOTED);
  const names = itemNames(model);
  const before = was?.names ?? Object.keys(jsonIn(reader, 'review/attention.json')?.items ?? {}).filter((key) => !key.startsWith('finding:') && !isInContract(model, reader, key));
  const gone = nextGone(typeof was?.gone === 'string' ? was.gone : null, before.filter((name) => !names.includes(name)));
  return { gone, sums: itemSums(dir, model, gone, reader) };
}

/**
 * Which ratings were made of another text than the contract has now, as
 * (key) => boolean. Where that can't be worked out, all of them.
 */
export function outdatedRatings(dir, model, reader = folderReader(dir)) {
  let sums;
  try {
    ({ sums } = nowSums(dir, model, reader));
  } catch {
    return () => true;
  }
  const rated = jsonIn(reader, 'review/attention.json')?.items ?? {};
  return (key) => sums.has(key) && rated[key]?.of !== sums.get(key);
}
