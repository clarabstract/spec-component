#!/usr/bin/env node
// Which changes to a component's contract break its callers: the verdict on
// each changed item, from the rules in the kind's reference (references/
// library.md, service.md, ui.md, workflow.md, script.md and skill.md, "Breaking
// changes"), and the version effect.
//
//   node breaking-changes.mjs <package folder> [--against <git ref>]
//
// compares the contract as it is now (drafts shadow their finals) with the
// one at the git ref (HEAD by default), and prints one line per changed
// item, most severe first:
//   MAJOR: <item>: <why>      breaks callers
//   CHECK: <item>: <why>      changed in a way this can't judge: a person decides
//   MINOR: <item>: <why>      additive
// then `EFFECT: major | check | minor | none`. It exits 0 either way, and 2
// when either side can't be read. spec-component's review page tags the same
// verdicts in its "what changed" view, and spec-reviewer can run it for its
// breaking-change flags.
//
// classifyChanges(oldReader, newReader) is the same, for code: readers are
// review-viewer's (readers.mjs). It covers every kind, as the page does.

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildASTSchema, findBreakingChanges, findDangerousChanges, parse as parseGraphql } from 'graphql';
import YAML from 'yaml';
import { folderReader } from 'review-viewer/readers.mjs';
import { readerAtRef } from 'review-viewer/diff-sources.mjs';
import adapter from './review-adapter.mjs';
import { SpecLoadError, loadContract } from './review-model.mjs';
import { othersCanWrite } from './workflow-contract.mjs';

const ts = (await import('typescript')).default;

export const VERDICTS = ['major', 'check', 'minor'];
const RANK = { major: 0, check: 1, minor: 2 };
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const entries = (v) => (isObject(v) ? Object.entries(v) : []);

// { kind, changes: [{ ref, verdict, why }], effect }: changes most severe
// first, effect the worst verdict (or 'none'). A kind that changed (a library
// that became a service) is one major change.
export function classifyChanges(oldReader, newReader, dir = '.') {
  const before = loadContract(dir, oldReader).model;
  const after = loadContract(dir, newReader).model;
  let changes;
  if (before.kind !== after.kind) changes = [{ ref: after.name, verdict: 'major', why: `the contract was a ${before.kind} and is now a ${after.kind}` }];
  else changes = CHANGES[after.kind](before, after, oldReader, newReader);
  changes.sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || a.ref.localeCompare(b.ref));
  return { kind: after.kind, changes, effect: changes.length ? changes[0].verdict : 'none' };
}

// ---- Libraries ---------------------------------------------------------------

// A function's parameters, from its declaration: [{ name, optional, type }],
// or null when the declaration isn't a single function.
function functionShape(declaration) {
  const sf = ts.createSourceFile('x.d.ts', declaration, ts.ScriptTarget.Latest, true);
  const fns = sf.statements.filter((s) => ts.isFunctionDeclaration(s));
  if (!fns.length || fns.length !== sf.statements.length) return null;
  // overloads: the widest is the last one written
  const fn = fns[fns.length - 1];
  return {
    params: fn.parameters.map((p) => ({ name: p.name.getText(sf), optional: Boolean(p.questionToken || p.initializer || p.dotDotDotToken), type: p.type ? oneLine(p.type.getText(sf)) : 'any' })),
    returns: fn.type ? oneLine(fn.type.getText(sf)) : 'void',
    overloads: fns.length,
  };
}

// The declaration without its doc comment, and the doc comment alone.
function splitDoc(declaration) {
  const m = /^\s*(\/\*\*[\s\S]*?\*\/)?([\s\S]*)$/.exec(declaration ?? '');
  return { doc: oneLine(m[1] ?? ''), code: oneLine(m[2] ?? '') };
}

function libraryChanges(before, after) {
  const out = [];
  const was = new Map(before.exports.map((e) => [e.name, e]));
  const now = new Map(after.exports.map((e) => [e.name, e]));
  for (const [name, e] of was) if (!now.has(name)) out.push({ ref: name, verdict: 'major', why: `the ${e.kind ?? 'export'} was removed` });
  for (const [name, e] of now) {
    const old = was.get(name);
    if (!old) {
      out.push({ ref: name, verdict: 'minor', why: `a new ${e.kind ?? 'export'}` });
      continue;
    }
    const a = splitDoc(old.declaration);
    const b = splitDoc(e.declaration);
    if (a.code === b.code) {
      if (a.doc !== b.doc) out.push({ ref: name, verdict: 'check', why: 'its documented behaviour changed: tightened is major, loosened or reworded is minor' });
      continue;
    }
    const fa = functionShape(old.declaration);
    const fb = functionShape(e.declaration);
    if (!fa || !fb) {
      out.push({ ref: name, verdict: 'check', why: `its declaration changed: whether callers can still use it as before depends on which way the types moved` });
      continue;
    }
    out.push(functionChange(name, fa, fb, a.doc !== b.doc));
  }
  return out;
}

function functionChange(ref, a, b, docChanged) {
  const reasons = { major: [], check: [], minor: [] };
  const old = new Map(a.params.map((p, i) => [p.name, { ...p, i }]));
  b.params.forEach((p, i) => {
    const o = old.get(p.name);
    if (!o) reasons[p.optional ? 'minor' : 'major'].push(p.optional ? `new optional parameter ${p.name}` : `new required parameter ${p.name}`);
    else {
      if (o.i !== i) reasons.major.push(`parameter ${p.name} moved`);
      if (o.optional && !p.optional) reasons.major.push(`parameter ${p.name} is now required`);
      if (!o.optional && p.optional) reasons.minor.push(`parameter ${p.name} is now optional`);
      if (o.type !== p.type) reasons.check.push(`parameter ${p.name} was ${o.type} and is ${p.type}: narrower is major, wider is minor`);
    }
  });
  for (const p of a.params) if (!b.params.some((x) => x.name === p.name)) reasons.major.push(`parameter ${p.name} was removed`);
  if (a.returns !== b.returns) reasons.check.push(`it returned ${a.returns} and returns ${b.returns}: wider is major, narrower is minor`);
  if (docChanged) reasons.check.push('its documented behaviour changed');
  const verdict = reasons.major.length ? 'major' : reasons.check.length ? 'check' : 'minor';
  const why = [...reasons.major, ...reasons.check, ...reasons.minor].join('; ') || 'its declaration changed only in form';
  return { ref, verdict, why };
}

// ---- Services ----------------------------------------------------------------

function schemaOf(reader) {
  const pick = (draft, final) => (reader.exists(draft) ? draft : reader.exists(final) ? final : null);
  const rel = pick('spec/schema.draft.graphql', 'spec/schema.graphql');
  if (!rel) return null;
  const framework = reader.exists('spec/framework.graphql') ? reader.read('spec/framework.graphql') : '';
  try {
    return buildASTSchema(parseGraphql(`${framework}\n${reader.read(rel)}`), { assumeValidSDL: true });
  } catch {
    return null;
  }
}

// The item a graphql change is about, from its description: "A required arg
// note on Mutation.addRoom was added." -> schema.Mutation.addRoom;
// "Room.code changed type ..." -> schema.Room; "Role was removed." -> schema.Role
function schemaRef(description) {
  const dotted = /\b([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\b/.exec(description);
  if (dotted) return ['Query', 'Mutation', 'Subscription'].includes(dotted[1]) ? `schema.${dotted[1]}.${dotted[2]}` : `schema.${dotted[1]}`;
  const first = /^([A-Za-z_][A-Za-z0-9_]*) /.exec(description);
  return first && first[1] !== 'A' && first[1] !== 'An' ? `schema.${first[1]}` : 'schema';
}

function serviceChanges(before, after, oldReader, newReader) {
  const out = [];
  const sa = schemaOf(oldReader);
  const sb = schemaOf(newReader);
  if (sa && sb) {
    for (const c of findBreakingChanges(sa, sb)) out.push({ ref: schemaRef(c.description), verdict: 'major', why: c.description });
    // an optional argument or input field is additive; the rest of what graphql calls dangerous needs a look
    for (const c of findDangerousChanges(sa, sb)) out.push({ ref: schemaRef(c.description), verdict: ['OPTIONAL_ARG_ADDED', 'OPTIONAL_INPUT_FIELD_ADDED'].includes(c.type) ? 'minor' : 'check', why: c.description });
    // additions graphql doesn't report
    const ops = (m) => new Map(m.operations.map((o) => [o.ref, o]));
    const wasOps = ops(before);
    for (const [ref, o] of ops(after)) if (!wasOps.has(ref)) out.push({ ref, verdict: 'minor', why: `a new ${o.type === 'Query' ? 'query' : 'mutation'}` });
    for (const [ref, o] of ops(after)) {
      const w = wasOps.get(ref);
      if (!w || out.some((c) => c.ref === ref)) continue;
      if (w.args.join() !== o.args.join() || w.returns !== o.returns) out.push({ ref, verdict: 'minor', why: 'its arguments or result changed in a way callers can still use' });
      else if (oneLine(w.description) !== oneLine(o.description) || w.roles.join() !== o.roles.join() || w.effect !== o.effect) {
        out.push({ ref, verdict: 'check', why: w.roles.join() !== o.roles.join() ? `who may call it changed (${w.roles.join(', ') || 'anyone'} to ${o.roles.join(', ') || 'anyone'})` : 'its described behaviour changed: rejecting something it accepted is major' });
      }
    }
  } else if (sa || sb) {
    out.push({ ref: 'schema', verdict: sa ? 'major' : 'minor', why: sa ? 'the schema was removed, or no longer parses' : 'a schema was added' });
  }
  for (const folder of ['entities', 'scalars', 'valueTypes']) {
    const prefix = folder === 'valueTypes' ? 'value-types' : folder;
    const was = new Map(before[folder].map((x) => [x.key, x.data]));
    const now = new Map(after[folder].map((x) => [x.key, x.data]));
    for (const key of was.keys()) if (!now.has(key)) out.push({ ref: `${prefix}.${key}`, verdict: 'major', why: 'it was removed' });
    for (const [key, data] of now) {
      const ref = `${prefix}.${key}`;
      if (!was.has(key)) out.push({ ref, verdict: 'minor', why: 'new' });
      else if (folder === 'entities') out.push(...entityChanges(ref, was.get(key), data));
      else if (YAML.stringify(was.get(key)) !== YAML.stringify(data)) out.push({ ref, verdict: 'check', why: 'its definition changed: accepting less is major, accepting more is minor' });
    }
  }
  return out;
}

const same = (a, b) => YAML.stringify(a ?? null) === YAML.stringify(b ?? null);

function entityChanges(ref, a, b) {
  const out = [];
  // properties
  const pa = new Map(entries(a.properties));
  const pb = new Map(entries(b.properties));
  for (const k of pa.keys()) if (!pb.has(k)) out.push({ ref, verdict: 'major', why: `property ${k} was removed` });
  for (const [k, p] of pb) {
    const o = pa.get(k);
    if (!o) {
      const required = isObject(p) && p.required === true && p['set-by'] !== 'system';
      out.push({ ref, verdict: required ? 'major' : 'minor', why: required ? `new required property ${k}, which callers must now give` : `new property ${k}` });
    } else if (!same(o, p)) {
      const tighter = isObject(p) && isObject(o) && ((p.required === true && o.required !== true) || (p.changeable === false && o.changeable !== false));
      out.push({ ref, verdict: tighter ? 'major' : 'check', why: tighter ? `property ${k} is now ${p.required === true && o.required !== true ? 'required' : 'unchangeable'}` : `property ${k} changed: accepting less is major` });
    }
  }
  // lifecycles: a state removed is major, one added is minor
  for (const [lk, la] of entries(a.lifecycles)) {
    const lref = `${ref}.lifecycles.${lk}`;
    const lb = isObject(b.lifecycles) ? b.lifecycles[lk] : undefined;
    if (!isObject(lb)) {
      out.push({ ref: lref, verdict: 'major', why: 'the lifecycle was removed' });
      continue;
    }
    const sa = new Set(Object.keys(isObject(la.states) ? la.states : {}));
    const sb = new Set(Object.keys(isObject(lb.states) ? lb.states : {}));
    const ta = new Set(Object.keys(isObject(la.transitions) ? la.transitions : {}));
    const tb = new Set(Object.keys(isObject(lb.transitions) ? lb.transitions : {}));
    const removed = [...[...sa].filter((s) => !sb.has(s)).map((s) => `state ${s}`), ...[...ta].filter((t) => !tb.has(t)).map((t) => `transition ${t}`)];
    const added = [...[...sb].filter((s) => !sa.has(s)).map((s) => `state ${s}`), ...[...tb].filter((t) => !ta.has(t)).map((t) => `transition ${t}`)];
    if (removed.length) out.push({ ref: lref, verdict: 'major', why: `removed: ${removed.join(', ')}` });
    else if (!same(la, lb)) {
      const moved = [...ta].filter((t) => tb.has(t) && !same(la.transitions[t], lb.transitions[t]));
      if (moved.length) out.push({ ref: lref, verdict: 'check', why: `transition${moved.length === 1 ? '' : 's'} ${moved.join(', ')} changed: allowing fewer moves is major` });
      else out.push({ ref: lref, verdict: added.length ? 'minor' : 'check', why: added.length ? `added: ${added.join(', ')}` : 'its descriptions changed' });
    }
  }
  for (const lk of Object.keys(isObject(b.lifecycles) ? b.lifecycles : {})) if (!isObject(a.lifecycles) || !(lk in a.lifecycles)) out.push({ ref: `${ref}.lifecycles.${lk}`, verdict: 'minor', why: 'a new lifecycle' });
  // rules: a new rule tightens, a removed one loosens
  for (const [rk, r] of entries(b.rules)) {
    const o = isObject(a.rules) ? a.rules[rk] : undefined;
    const rref = `${ref}.rules.${rk}`;
    if (o === undefined) out.push({ ref: rref, verdict: 'major', why: 'a new rule: what it forbids was allowed before' });
    else if (!same(o, r)) out.push({ ref: rref, verdict: 'check', why: 'the rule changed: tightened is major, loosened is minor' });
  }
  for (const rk of Object.keys(isObject(a.rules) ? a.rules : {})) if (!isObject(b.rules) || !(rk in b.rules)) out.push({ ref: `${ref}.rules.${rk}`, verdict: 'minor', why: 'the rule was removed: more is allowed' });
  // definitions and the rest
  for (const [dk, d] of entries(b.definitions)) {
    const o = isObject(a.definitions) ? a.definitions[dk] : undefined;
    if (o !== undefined && !same(o, d)) out.push({ ref: `${ref}.definitions.${dk}`, verdict: 'check', why: 'the definition changed' });
    if (o === undefined) out.push({ ref: `${ref}.definitions.${dk}`, verdict: 'minor', why: 'a new definition' });
  }
  for (const dk of Object.keys(isObject(a.definitions) ? a.definitions : {})) if (!isObject(b.definitions) || !(dk in b.definitions)) out.push({ ref: `${ref}.definitions.${dk}`, verdict: 'major', why: 'the definition was removed' });
  const [heldBefore, heldNow] = [a, b].map((e) => e['belongs-to'] ?? 'tenant');
  if (heldBefore !== heldNow) out.push({ ref, verdict: 'major', why: `it belonged to ${heldBefore} and belongs to ${heldNow}: who sees its records changes${heldNow === 'every-tenant' && heldBefore !== 'global' ? ". It becomes shared only with the person's yes to that, asked on its own" : ''}` });
  else if (!same(a['written-by'], b['written-by'])) out.push({ ref, verdict: 'check', why: `who may add, change or remove one changed: allowing fewer is major${b['belongs-to'] === 'every-tenant' ? ', and allowing more lets them write for every tenant' : ''}` });
  if (!same(a.identity, b.identity)) out.push({ ref, verdict: 'check', why: 'what makes two of them the same changed' });
  if (a.label == null && b.label != null) out.push({ ref, verdict: 'minor', why: 'it now has a label' });
  else if (a.label != null && b.label == null) out.push({ ref, verdict: 'major', why: 'its label was removed' });
  else if (oneLine(a.label) !== oneLine(b.label)) out.push({ ref, verdict: 'check', why: 'its label changed: people will see its records called something else' });
  return out;
}

// ---- Scripts and skills ------------------------------------------------------

// What adding or removing an item of each section means to callers:
// [verdict, why]. Where the kind's reference leaves it to what depends on the
// item, the verdict is check. An item a caller must give has `required` too.
const SECTION_RULES = {
  'Arguments and options': { removed: ['major', 'the argument or option was removed'], added: ['minor', 'a new optional argument or option'], required: ['major', 'a new required argument or option'] },
  Arguments: { removed: ['major', 'the argument was removed'], added: ['minor', 'a new optional argument'], required: ['major', 'a new required argument'] },
  Environment: { removed: ['major', 'the variable was removed'], added: ['minor', 'a new optional variable'], required: ['major', 'a new required variable'] },
  Reads: { removed: ['check', 'it no longer reads this: major if something relied on that'], added: ['check', 'it reads something new: major if callers must now provide it'], changed: 'what it reads changed: needing more than before is major' },
  Writes: { removed: ['check', 'it no longer writes this: major if something parses or relies on it'], added: ['minor', 'a new output'], changed: 'what it writes changed: a new format is major if something parses it' },
  'Exit codes': { removed: ['check', 'the exit code was removed: major if it now ends another way in the same case'], added: ['check', 'a new exit code: minor if the case had no specific code before, major if it had'], changed: 'the meaning of the exit code changed: reworded is minor, anything else is major' },
  Outputs: { removed: ['major', 'the output was removed'], added: ['minor', 'a new output'], changed: "the output changed: a format that existing readers can't read is major" },
  Calls: { removed: ['check', 'it no longer calls this operation: major if a promise or a caller relied on it'], added: ['check', 'it calls another operation: whether anyone must allow or expect that is for a person'], changed: 'why it calls this operation changed' },
  Promises: { removed: ['major', 'the promise was dropped'], added: ['minor', 'a new promise'], changed: 'the promise changed: promising less is major' },
};
const NONE = /^(none|no default|n\/a|-|\u2013|\u2014)?\.?$/i;
// text as a caller reads it: code and bold marks are only how it is written
const plain = (s) => oneLine(String(s ?? '').replace(/`|\*\*/g, ''));
const cell = (item, name) => plain(item.cells?.[name]);
// yes, no, or null when the contract doesn't say one or the other
const isRequired = (item) => (/^yes\b/i.test(cell(item, 'Required')) ? true : /^no\b/i.test(cell(item, 'Required')) ? false : null);

function markdownChanges(before, after) {
  const out = [];
  const was = new Map(before.items.map((i) => [i.name, i]));
  const now = new Map(after.items.map((i) => [i.name, i]));
  const push = (ref, [verdict, why]) => out.push({ ref, verdict, why });
  for (const [ref, i] of was) if (!now.has(ref)) push(ref, SECTION_RULES[i.section].removed);
  for (const [ref, i] of now) {
    const rules = SECTION_RULES[i.section];
    const old = was.get(ref);
    if (!old) push(ref, !rules.required || isRequired(i) === false ? rules.added : isRequired(i) ? rules.required : ['check', 'new, and the contract does not say plainly whether callers must give it: major if they must']);
    else out.push(...itemChanges(ref, old, i, rules));
  }

  // what a skill is called, and when it is used
  if (after.kind === 'skill') {
    const [a, b] = [before.invocation, after.invocation];
    if (oneLine(a?.name) !== oneLine(b?.name)) push('invocation', ['major', `the skill was ${a?.name ?? 'unnamed'} and is ${b?.name ?? 'unnamed'}`]);
    if (oneLine(a?.description) !== oneLine(b?.description)) push('invocation', ['check', 'its description changed: no longer triggering where it used to is major']);
  } else if (oneLine(before.title) !== oneLine(after.title)) push('about', ['major', `the command was ${before.title} and is ${after.title}`]);

  // text that is in no item but still says how it behaves
  if (plain(before.intro) !== plain(after.intro)) push('about', ['check', 'what it is for was reworded']);
  const notes = (m) => new Map(m.sections.map((s) => [s.key, plain([...s.notes, ...s.notesAfter].filter((l) => !NONE.test(l.trim())).join(' '))]));
  const oldNotes = notes(before);
  const newNotes = notes(after);
  for (const key of new Set([...oldNotes.keys(), ...newNotes.keys()])) {
    if ((oldNotes.get(key) ?? '') !== (newNotes.get(key) ?? '')) push(key, ['check', "the section's own text changed: asking more of callers or doing less for them is major"]);
  }
  return out;
}

// Which requirements an item serves is no concern of its callers, so a change in its markers alone is none.
function itemChanges(ref, a, b, rules) {
  const out = [];
  const add = (verdict, why) => out.push({ ref, verdict, why });
  const becameOptional = isRequired(a) === true && isRequired(b) === false;
  if (isRequired(a) === false && isRequired(b)) add('major', 'it is now required');
  else if (becameOptional) add('minor', 'it is now optional');
  else if (cell(a, 'Required').toLowerCase() !== cell(b, 'Required').toLowerCase()) add('check', `when it is required changed: it was "${cell(a, 'Required')}" and is "${cell(b, 'Required')}"`);
  const [da, db] = [cell(a, 'Default'), cell(b, 'Default')];
  // a default it gets on becoming optional is new, not changed
  if (da !== db && !(NONE.test(da) && NONE.test(db)) && !(becameOptional && NONE.test(da))) add('major', `its default was ${NONE.test(da) ? 'none' : da} and is ${NONE.test(db) ? 'none' : db}`);
  const rest = (i) => plain([i.text, i.code ?? '', ...Object.entries(i.cells ?? {}).slice(1).filter(([name]) => !['Required', 'Default', 'Serves'].includes(name)).map(([name, value]) => `${name}: ${value}`)].join(' '));
  if (rest(a) !== rest(b)) add('check', rules.changed ?? 'its meaning changed: accepting less, or doing something else with it, is major');
  return out;
}

// ---- UIs ----------------------------------------------------------------------

// Whoever uses a screen, links to one or drives it counts on what it offers.
const UI_NOUNS = { screen: 'screen', shown: 'thing shown', state: 'state', action: 'action', rule: 'rule' };
const UI_CHANGED = {
  screen: 'what the screen is for changed: offering less is major',
  shown: 'what is shown changed: showing less is major',
  state: 'the state changed: reworded is minor, a case it no longer covers is major',
  action: 'how the action goes changed: doing less, or needing more of the person, is major',
  rule: 'the rule changed: tightened is major, loosened is minor',
};

function uiChanges(before, after) {
  const out = [];
  const add = (ref, verdict, why) => out.push({ ref, verdict, why });
  const was = new Map(before.items.map((i) => [i.name, i]));
  const now = new Map(after.items.map((i) => [i.name, i]));
  for (const [ref, i] of was) {
    if (now.has(ref)) continue;
    if (i.kind === 'state' || i.kind === 'rule') add(ref, 'check', `the ${UI_NOUNS[i.kind]} was removed: major if someone counted on what it promised`);
    else add(ref, 'major', `the ${UI_NOUNS[i.kind]} was removed`);
  }
  for (const [ref, i] of now) {
    const old = was.get(ref);
    if (!old) {
      if (i.kind === 'rule') add(ref, 'check', 'a new rule: major if it stops something that was allowed');
      else add(ref, 'minor', `a new ${UI_NOUNS[i.kind]}`);
      continue;
    }
    const [a, b] = [old.fields, i.fields];
    if ((a.url ?? '') !== (b.url ?? '')) {
      if (!a.url) add(ref, 'minor', `it now has a URL, ${b.url}`);
      else add(ref, 'major', `its URL was ${a.url} and is ${b.url ?? 'gone'}: links and bookmarks break, unless the old one still leads there`);
    }
    // which requirements it serves, and where a thing is written, are no concern of whoever uses it
    const rest = (f) => JSON.stringify(Object.entries(f).filter(([k]) => k !== 'serves' && k !== 'url' && !(k === 'opened-by' && Boolean(a.url) !== Boolean(b.url))).sort(([x], [y]) => (x < y ? -1 : 1))
      .map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => `${x.reference ?? x.error} ${plain(x.text)}`).sort() : plain(v)]));
    if (rest(a) !== rest(b)) add(ref, 'check', UI_CHANGED[i.kind]);
  }
  if (oneLine(before.description) !== oneLine(after.description)) add('about', 'check', 'what it is for was reworded');
  if (before.platform !== after.platform) add('about', 'major', `it was a ${before.platform} UI and is a ${after.platform} one: whoever uses it has to move`);
  if (oneLine(before.title) !== oneLine(after.title)) add('about', 'check', `it was called ${before.title} and is called ${after.title}`);
  return out;
}

// ---- Workflows -----------------------------------------------------------------

// Nobody calls a workflow. What counts on its contract is whatever runs it,
// which grants its access and reads its failures, and the person, who agreed
// to what it may do with nobody there: [removed, added, changed], each a
// verdict and why.
const NEW_ACCESS = ['major', 'it needs something new: it has to be given before the next run, and agreed to'];
const LESS_ACCESS = ['minor', 'it no longer needs this: take the access back'];
const WORKFLOW_RULES = {
  starts: [['major', 'it no longer says when it starts'], ['check', 'it now says when it starts'], ['check', 'when it starts, what becomes of a missed or cut-off start, how late a try may begin, or how long what was read may be used changed: major if something counts on it being done by then, or a step isn\u2019t safe to repeat that late']],
  'time-limit': [['major', 'its time limit was removed'], ['check', 'it now has a time limit'], ['check', 'its time limit changed: shorter can stop a run that used to finish']],
  retries: [['check', 'a failed run is no longer tried again'], ['check', 'a failed run is now tried again: major if the steps weren\u2019t safe to repeat'], ['check', 'how often a failed run is tried again changed']],
  'finished-by': [['major', 'nobody is told any more when it goes silent'], ['minor', 'the person is now told when it goes silent'], ['check', 'when the person is told of a silence changed: later is major if they counted on it']],
  service: [LESS_ACCESS, NEW_ACCESS, ['check', 'what it may do in the service changed']],
  outside: [LESS_ACCESS, NEW_ACCESS, ['check', 'what it uses the outside system for changed: sending it more is major']],
  file: [LESS_ACCESS, NEW_ACCESS, ['check', 'what it uses the file for changed: needing it in another form is major']],
  program: [LESS_ACCESS, ['major', 'it starts another program: that has to be there before the next run, and agreed to'], ['check', 'what it starts the program for changed: needing another one, or a newer version, is major']],
  setting: [['minor', 'the setting was removed'], ['major', 'a new setting without a default, which has to be given'], ['check', 'the setting changed: a value that was fine and no longer is is major']],
  secret: [LESS_ACCESS, NEW_ACCESS, ['check', 'the secret is for something else now']],
  step: [['check', 'the step was removed: major if something counted on what it did'], ['check', 'a new step: does it do anything the person hasn\u2019t agreed to?'], ['check', 'what the step does changed']],
  answer: [['check', 'Claude can no longer give this answer: what happens to those cases now?'], ['major', 'Claude can now give an answer it couldn\u2019t'], ['check', 'what the answer means or leads to changed']],
  limit: [['major', 'the limit was removed: one run can change any number'], ['check', 'a new limit: a run that used to finish may stop'], ['check', 'what the limit counts changed']],
  remembered: [['check', 'it no longer keeps this for later runs'], ['minor', 'it now keeps this for later runs'], ['check', 'what it keeps for later runs changed: the next run has to understand what the last one kept']],
  ask: [['major', 'it no longer asks the person this'], ['check', 'it now asks the person something'], ['check', 'what it asks the person, or does meanwhile, changed']],
  tell: [['major', 'it no longer tells the person this'], ['minor', 'it now tells the person this'], ['check', 'what it tells the person changed']],
  failure: [['major', 'the failure was removed: whatever reads its exit code no longer knows it'], ['minor', 'a new failure'], ['check', 'what the failure means changed']],
};

// What of an item is given up or widened by its new fields, as [verdict, why], beyond "it changed".
function workflowItemChange({ kind, fields: a }, { fields: b }) {
  const refs = (list) => (list ?? []).map((r) => r.reference);
  const gained = (field) => refs(b[field]).filter((r) => !refs(a[field]).includes(r));
  const lost = (field) => refs(a[field]).filter((r) => !refs(b[field]).includes(r));
  const out = [];
  if (kind === 'service') {
    if (a.role !== b.role) out.push(['major', `it signed in as ${a.role} and signs in as ${b.role}: the access has to be given again`]);
    if (gained('operations').length) out.push(['major', `it may now also use ${gained('operations').join(', ')}`]);
    if (lost('operations').length) out.push(['minor', `it may no longer use ${lost('operations').join(', ')}`]);
  }
  if ((kind === 'outside' || kind === 'file') && a.access !== b.access) {
    const less = a.access === 'read-write';
    out.push([less ? 'minor' : 'major', `its access was ${a.access} and is ${b.access}`]);
  }
  if (plain(a['extra-access']) !== plain(b['extra-access'])) {
    if (!a['extra-access']) out.push(['major', `it now gets more access than it uses: ${plain(b['extra-access'])}`]);
    else if (!b['extra-access']) out.push(['minor', 'it no longer gets more access than it uses']);
    else out.push(['major', `the access it gets beyond what it uses changed: ${plain(b['extra-access'])}`]);
  }
  if (['service', 'file', 'program', 'setting'].includes(kind)) {
    const [was, is] = [a, b].map((fields) => othersCanWrite({ kind, fields }));
    if (was !== is) out.push(is ? ['major', 'others can now have written what is in it'] : ['check', 'what is in it is now said to be the person\u2019s own: is it?']);
  }
  const sendsNothing = (f) => /^(nothing|none)\b/i.test(f.sends ?? '');
  if (kind === 'outside' && sendsNothing(a) && !sendsNothing(b)) out.push(['major', `it was sent nothing, and now gets: ${plain(b.sends)}`]);
  if (kind === 'secret' && gained('for').length) out.push(['major', `it now opens ${gained('for').join(', ')}`]);
  if (kind === 'setting' && a.default !== undefined && b.default === undefined) out.push(['major', 'it no longer has a default, so it has to be given']);
  else if (kind === 'setting' && a.default !== undefined && plain(a.default) !== plain(b.default)) out.push(['major', `its default was ${a.default} and is ${b.default}`]);
  else if (kind === 'setting' && a.default === undefined && b.default !== undefined) out.push(['minor', 'it now has a default']);
  if (kind === 'answer') {
    const effects = (b.effects ?? []).filter((e) => e !== 'none' && !(a.effects ?? []).includes(e));
    if (effects.length) out.push(['major', `Claude's answer can now also lead to ${effects.join(', ')}`]);
    if (gained('calls').length) out.push(['major', `Claude's answer can now also lead to ${gained('calls').join(', ')}`]);
    if (lost('only-after').length) out.push(['major', 'it no longer waits for the person\u2019s answer']);
    if (b.approves && plain(a.approves) !== plain(b.approves)) out.push(['major', 'what Claude may approve alone changed']);
  }
  if (kind === 'step' && b.claude && !a.claude) out.push(['major', 'Claude now decides what code decided']);
  if (kind === 'step' && b.claude && a.claude) {
    const [was, is] = [a.claude['reads-outside-text'], b.claude['reads-outside-text']];
    if (was !== is) out.push(is === false ? ['check', 'what Claude reads is now said to be the person\u2019s own: is it?'] : ['major', 'what Claude reads can now have been written by others']);
  }
  if (kind === 'limit') {
    if (b['at-most'] > a['at-most']) out.push(['major', `one run could change ${a['at-most']} and can now change ${b['at-most']}`]);
    if (b['at-most'] < a['at-most']) out.push(['check', `one run could change ${a['at-most']} and can now change ${b['at-most']}: a run that used to finish may stop`]);
    if (lost('of').length) out.push(['major', `it no longer limits ${lost('of').join(', ')}`]);
  }
  if (kind === 'remembered' && (gained('kept-in').length || lost('kept-in').length)) out.push(['major', 'it is kept somewhere else, so the next run won\u2019t find what the last one kept']);
  if (kind === 'failure' && a['exit-code'] !== b['exit-code']) out.push(['major', `its exit code was ${a['exit-code']} and is ${b['exit-code']}`]);
  return out;
}

function workflowChanges(before, after) {
  const out = [];
  const add = (ref, [verdict, why]) => out.push({ ref, verdict, why });
  const was = new Map(before.items.map((i) => [i.name, i]));
  const now = new Map(after.items.map((i) => [i.name, i]));
  // where a thing is written and which requirements it serves are nobody else's concern
  // nor is the order fields, references, effects, schedules or failures are written in
  const said = (v) => {
    if (typeof v === 'string') return plain(v);
    if (Array.isArray(v)) return v.map((x) => JSON.stringify(said(x))).sort();
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.keys(v).filter((k) => k !== 'serves' && k !== 'line').sort().map((k) => [k, said(v[k])]));
  };
  const same = (a, b) => JSON.stringify(said(a.fields)) === JSON.stringify(said(b.fields));
  const order = (from, other) => [...from.values()].filter((i) => i.kind === 'step' && other.has(i.name)).map((i) => i.name).join();
  if (order(was, now) !== order(now, was)) add('workflow.steps', ['check', 'the steps run in another order: does one still find what it needs from the others?']);
  for (const [ref, i] of was) if (!now.has(ref)) add(ref, WORKFLOW_RULES[i.kind][0]);
  for (const [ref, i] of now) {
    const old = was.get(ref);
    if (!old) {
      const fine = i.kind === 'setting' && i.fields.default !== undefined;
      add(ref, fine ? ['minor', 'a new setting with a default'] : WORKFLOW_RULES[i.kind][1]);
    } else if (!same(old, i)) {
      const found = workflowItemChange(old, i);
      for (const f of found) add(ref, f);
      // what else changed, or all of it, is a person's to judge
      if (!found.some(([verdict]) => verdict === 'major')) add(ref, WORKFLOW_RULES[i.kind][2]);
    }
  }
  if (before.title !== after.title) add('about', ['major', `it was called ${before.title} and is called ${after.title}: its schedule, history and warnings go by the name`]);
  if (oneLine(before.description) !== oneLine(after.description)) add('about', ['check', 'what it is for was reworded']);
  return out;
}

const CHANGES = { library: libraryChanges, service: serviceChanges, script: markdownChanges, skill: markdownChanges, ui: uiChanges, workflow: workflowChanges };

// ---- Command line ------------------------------------------------------------

export async function main(argv = process.argv.slice(2), { out = (l) => console.log(l), err = (l) => console.error(l) } = {}) {
  const rest = [];
  let against = 'HEAD';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--against') against = argv[++i];
    else if (argv[i].startsWith('--')) {
      err(`Unknown option ${argv[i]}`);
      return 2;
    } else rest.push(argv[i]);
  }
  if (rest.length !== 1 || !against) {
    err('Usage: node breaking-changes.mjs <package folder> [--against <git ref>]');
    return 2;
  }
  const dir = path.resolve(rest[0]);
  try {
    const now = folderReader(dir);
    const { reader: then } = await readerAtRef(dir, against, adapter.files);
    const { changes, effect } = classifyChanges(then, now, dir);
    for (const c of changes) out(`${c.verdict === 'major' ? 'MAJOR' : c.verdict === 'check' ? 'CHECK' : 'MINOR'}: ${c.ref}: ${c.why}`);
    out(`EFFECT: ${effect}`);
    return 0;
  } catch (e) {
    if (e instanceof SpecLoadError || e.name === 'SourceError') {
      err(e.message);
      return 2;
    }
    throw e;
  }
}

// The real path, so it also runs when started through a link to the
// skill's folder.
const startedAs = process.argv[1] && existsSync(process.argv[1]) ? realpathSync(process.argv[1]) : '';
if (startedAs && import.meta.url === pathToFileURL(startedAs).href) {
  main().then((code) => { process.exitCode = code; });
}
