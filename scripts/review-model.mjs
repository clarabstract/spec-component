// Reads a component's contract for its review page: a library's exports with
// their @spec markers, a service's operations, entities and lifecycles, a
// UI's screens, a workflow's steps and what it may reach, or the sections and
// items of a script's or a skill's Markdown contract, plus the provenance record (review/provenance.yaml) and the requirement
// statements of each slice. Everything is read through a reader (the review
// viewer's readers.mjs), so a revision in progress or a git commit reads
// like the disk. Nothing outside the package folder is read.

import path from 'node:path';
import { parse as parseGraphql, print, valueFromASTUntyped } from 'graphql';
import YAML from 'yaml';
import { readRatings, textSum } from 'review-viewer/attention.mjs';
import { acceptHolds } from 'review-viewer/finding-records.mjs';
import { hasTradeoff, readTradeoff, tradeoffProblems } from 'review-viewer/tradeoff.mjs';
import { parseLibraryApi, traceHelpers } from './library-api.mjs';
import { MARKDOWN_KINDS, findMarkdownContracts, parseMarkdownContract, readSkillFrontmatter } from './markdown-contract.mjs';
import { OWED, markOf, readOwed, unlisted } from './owed-checks.mjs';
import { NOTED } from './record-files.mjs';
import { findUiContract, parseUiContract } from './ui-contract.mjs';
import { findWorkflowContract, parseWorkflowContract } from './workflow-contract.mjs';

const ts = (await import('typescript')).default;

export class SpecLoadError extends Error {}

// the ratings of spec-reviewer's findings, which count only for the findings they were made from
export const FINDING_RATINGS = { file: 'review/findings-attention.json', of: 'review/findings.yaml' };

const LIBRARY_CONTRACTS = ['spec/api.draft.d.ts', 'spec/api.d.ts', 'spec/api.draft.md', 'spec/api.md'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const asList = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

function readYaml(reader, rel, lines) {
  try {
    return YAML.parse(reader.read(rel)) ?? null;
  } catch (e) {
    lines.push(`${rel}: not valid YAML (${String(e.message).split('\n')[0]})`);
    return null;
  }
}

// The files a page reads: every file under spec/, the provenance record, the
// two files that name the package and its slices, and for a skill its
// SKILL.md, whose name and description are part of the contract.
export function contractFiles(reader) {
  const out = [];
  const walk = (rel) => {
    for (const entry of reader.list(rel)) {
      const child = `${rel}/${entry.name}`;
      if (entry.dir) walk(child);
      else out.push(child);
    }
  };
  walk('spec');
  for (const rel of ['review/provenance.yaml', 'review/findings.yaml', OWED, 'review/attention.json', NOTED, FINDING_RATINGS.file, 'spec-locations.yaml', 'package.json']) if (reader.exists(rel)) out.push(rel);
  if (kindOf(reader) === 'skill' && reader.exists('SKILL.md')) out.push('SKILL.md');
  return out;
}

// What is kept of them to compare a later visit with, as { rel: text }: not
// what the page never reads (the conventions, and a slice's README and whole
// plan), and of package.json and SKILL.md only the part it does.
const NOT_READ = /^spec\/conventions\/|(^|\/)(\.[^/]*|README\.md|plan-context\.yaml)$/;
export function keptFiles(reader) {
  return Object.fromEntries(contractFiles(reader).filter((rel) => !NOT_READ.test(rel)).map((rel) => {
    const text = reader.read(rel);
    if (rel === 'package.json') return [rel, JSON.stringify({ name: packageName(reader, '') })];
    if (rel === 'SKILL.md') return [rel, /^\uFEFF?---\r?\n[\s\S]*?\r?\n---/.exec(text)?.[0] ?? ''];
    return [rel, text];
  }));
}

const uiContract = (reader) => findUiContract((base) => reader.exists(`spec/${base}`));
const workflowContract = (reader) => findWorkflowContract((base) => reader.exists(`spec/${base}`));
const markdownContracts = (reader) => findMarkdownContracts((base) => reader.exists(`spec/${base}`));

// Every kind in SKILL.md's Kinds table, or null for a spec/ that holds none's contract.
export const COMPONENT_KINDS = ['service', 'library', 'ui', 'workflow', ...Object.keys(MARKDOWN_KINDS)];
export function kindOf(reader) {
  if (LIBRARY_CONTRACTS.some((rel) => reader.exists(rel))) return 'library';
  if (reader.exists('spec/schema.graphql') || reader.exists('spec/schema.draft.graphql') || reader.list('spec/entities').length) return 'service';
  if (uiContract(reader)) return 'ui';
  if (workflowContract(reader)) return 'workflow';
  return markdownContracts(reader)[0]?.kind ?? null;
}

// ---- Shared parts ------------------------------------------------------------

function packageName(reader, dir) {
  if (reader.exists('package.json')) {
    try {
      const name = JSON.parse(reader.read('package.json')).name;
      if (typeof name === 'string' && name) return name;
    } catch {
      // the folder's name will do
    }
  }
  return path.basename(dir);
}

// Every name a review of this package can give it.
function namesOf(reader, dir, slices) {
  let skill = null;
  try {
    if (reader.exists('SKILL.md')) skill = readSkillFrontmatter(reader.read('SKILL.md'))?.name;
  } catch {} // said where its contract is read
  return [packageName(reader, dir), skill, ...slices.flatMap((s) => s.components), path.basename(dir)].filter(Boolean);
}

// key -> { origin, requirements, title?, added?, tradeoff, quote?, date? }, for the contract's items; a decision on a finding (finding:<id>) is the rating popup's to show
function readProvenance(reader, lines) {
  const rel = 'review/provenance.yaml';
  if (!reader.exists(rel)) {
    lines.push(`${rel} is missing, so choices made here can't be told from those a solution made`);
    return new Map();
  }
  const raw = readYaml(reader, rel, lines);
  if (!isObject(raw)) return new Map();
  return new Map(Object.entries(raw).filter(([k, v]) => isObject(v) && !k.startsWith('finding:')).map(([k, v]) => [k, { origin: String(v.origin ?? ''), requirements: asList(v.requirements).map(String), title: v.title ? String(v.title).trim() : null, added: v.added ?? null, tradeoff: readTradeoff(v), quote: v.quote ?? null, date: v.date == null ? null : String(v.date instanceof Date ? v.date.toISOString().slice(0, 10) : v.date) }]));
}

// The choices the reviewer is asked to look at have to say what they trade
// (tradeoff.mjs in review-viewer). `notes`: the page's choices, as targets. One
// whose accept still holds is left alone: rewording it would only ask again.
export function checkTradeoffs(reader, { provenance }, notes, lines) {
  let rated = {};
  let answers = [];
  try {
    rated = readRatings('', reader)?.items ?? {};
  } catch {} // the review server says what is wrong with them
  try {
    if (reader.exists('review/answers.yaml')) answers = asList(YAML.parse(reader.read('review/answers.yaml'))?.answers);
  } catch {}
  const byKey = new Map(notes.map((n) => [n.note, n]));
  const accepted = new Set(answers.filter((a) => a?.note != null && acceptHolds(a, byKey.get(String(a.note)))).map((a) => String(a.note)));
  const untraded = [];
  for (const [key, p] of provenance) {
    if (!['own', 'built-on'].includes(p.origin) || accepted.has(key)) continue;
    if (hasTradeoff(p.tradeoff)) {
      if (!p.title) lines.push(`review/provenance.yaml: ${key}: title is missing`);
      else if (p.title.split(/\s+/).length > 10) lines.push(`review/provenance.yaml: ${key}: its title is over ten words`);
      else if (/(?:…|\.\.\.)$/.test(p.title)) lines.push(`review/provenance.yaml: ${key}: its title is cut off: write one that is whole`);
      for (const problem of tradeoffProblems(p.added ?? '', p.tradeoff, { bodyIs: 'added' })) lines.push(`review/provenance.yaml: ${key}: ${problem}`);
    }
    else if (['review', 'maybe'].includes(rated[key]?.level)) untraded.push(key);
  }
  if (untraded.length) lines.push(`review/provenance.yaml: choices the person is asked to look at that don't say what they get and what it costs them (title, gets, costs, alternative): ${untraded.join(', ')}`);
}

// The slices' requirement statements: reference -> { slice, key, statement }.
// Only slices inside the package (spec/plan/...) are read.
function readRequirements(reader, lines) {
  const out = new Map();
  const slices = [];
  if (!reader.exists('spec-locations.yaml')) return { requirements: out, slices };
  const locations = readYaml(reader, 'spec-locations.yaml', lines);
  if (!isObject(locations)) return { requirements: out, slices };
  for (const [name, loc] of Object.entries(locations)) {
    const rel = path.posix.normalize(String(loc).replace(/\\/g, '/'));
    if (rel.startsWith('..') || path.posix.isAbsolute(rel)) continue; // another package, not a slice
    const file = `${rel}/spec/requirements.yaml`;
    if (!reader.exists(file)) continue;
    const slice = { name, folder: rel, purpose: null, components: [] };
    slices.push(slice);
    const solution = reader.exists(`${rel}/spec/solution-spec.yaml`) ? readYaml(reader, `${rel}/spec/solution-spec.yaml`, lines) : null;
    if (isObject(solution?.components)) {
      slice.components = Object.keys(solution.components);
      const own = Object.values(solution.components).find((c) => isObject(c) && c.purpose);
      if (own) slice.purpose = String(own.purpose);
    }
    const walk = (node, keys) => {
      if (!isObject(node)) {
        if (keys.length) out.set(`${name}:requirements.${keys.join('.')}`, { slice: name, key: keys.join('.'), statement: String(node ?? '').trim() });
        return;
      }
      for (const [k, v] of Object.entries(node)) walk(v, [...keys, k]);
    };
    walk(readYaml(reader, file, lines), []);
  }
  return { requirements: out, slices };
}

// spec-reviewer's findings (review/findings.yaml, spec-reviewer's
// docs/findings-format.md), each with the lines it cites, read from the
// package. A citation outside the package is shown as written, never read.
// null when there is no findings file. `broken`: why the list can't be read
// whole, in words for the reviewer; nothing in it goes ahead then on its
// rating. `notChecked`: what the review couldn't check, so it isn't finished
// while there is any, but for those with `owed`, the mark that owed-checks.mjs
// left: they wait for something. `missing`: the review doesn't say what it is.
// `owedBefore`: marks of what this review doesn't list. `run`: the sum of the file, which each review run replaces. `level`: its rating (review, maybe or
// skip), null when nobody has rated the findings as they are now.
const KINDS = ['code', 'spec', 'plan'];
const SEVERITIES = ['high', 'medium', 'low'];
const isDay = (v) => {
  const day = v instanceof Date ? v.toISOString().slice(0, 10) : /^(\d{4}-\d{2}-\d{2})(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.exec(v)?.[1];
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
};
function readFindings(reader, lines, names) {
  const rel = 'review/findings.yaml';
  if (!reader.exists(rel)) return null;
  const broken = [];
  const wrong = (what) => { broken.push(`${rel}${what}`); lines.push(`${rel}${what}`); };
  const unread = lines.length;
  const read = readYaml(reader, rel, lines);
  if (lines.length > unread) broken.push(...lines.slice(unread));
  else if (!isObject(read) || !Array.isArray(read.findings)) wrong(': there is no list of findings in it (findings: [] when there are none)');
  const raw = isObject(read) ? read : {};
  let rated = {};
  try {
    rated = readRatings('', reader, FINDING_RATINGS.file, FINDING_RATINGS.of)?.items ?? {};
  } catch {} // the review server says what is wrong with them
  const findings = [];
  const seen = new Set();
  for (const [i, f] of (Array.isArray(raw.findings) ? raw.findings : []).entries()) {
    const where = `: finding ${i + 1}`;
    if (!isObject(f) || typeof f.id !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.id)) { wrong(`${where} has no kebab-case id`); continue; }
    if (seen.has(f.id)) { wrong(`${where}: the id ${f.id} is used twice`); continue; }
    seen.add(f.id);
    if (!KINDS.includes(f.kind)) wrong(`: ${f.id}: kind should be ${KINDS.join(', ')}`);
    if (typeof f.text !== 'string' || !f.text.trim()) wrong(`: ${f.id} has no text`);
    if (!SEVERITIES.includes(f.severity)) lines.push(`${rel}: ${f.id}: severity should be ${SEVERITIES.join(', ')}`);
    const cites = asList(f.cite).map(String).map((c) => readCite(reader, c));
    for (const c of cites) if (c.problem) lines.push(`${rel}: ${f.id}: ${c.problem}`);
    findings.push({
      id: f.id,
      level: rated[`finding:${f.id}`]?.level ?? null,
      kind: KINDS.includes(f.kind) ? f.kind : 'code',
      severity: SEVERITIES.includes(f.severity) ? f.severity : 'medium',
      text: String(f.text ?? '').trim(),
      breaks: f.breaks == null ? null : String(f.breaks),
      solution: f.solution == null ? null : String(f.solution),
      suggest: f.suggest == null ? null : String(f.suggest).trim(),
      cites,
    });
  }
  const reviewed = isObject(raw.reviewed) ? raw.reviewed : {};
  if (isObject(read) && !['spec', 'code'].includes(raw.mode)) wrong(": it doesn't say what was reviewed (mode: spec or code), so it isn't a finished review");
  if (isObject(read) && reviewed.commit == null && reviewed.date == null) wrong(": it doesn't say which version was reviewed (reviewed: with its commit and date), so it isn't a finished review");
  if (raw.package != null && !names.includes(String(raw.package))) wrong(`: it's a review of ${raw.package}, not of ${names[0]}`);
  if (reviewed.date != null && !isDay(reviewed.date)) wrong(`: reviewed.date (${reviewed.date}) isn't a date`);
  const said = (v) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null);
  const notChecked = [];
  if (raw['not-checked'] !== undefined && !Array.isArray(raw['not-checked'])) wrong(': not-checked is a list ([] when everything was checked)');
  else for (const [i, n] of (raw['not-checked'] ?? []).entries()) {
    const on = n?.on ?? [];
    if (!isObject(n) || !said(n.what) || !said(n.why) || !Array.isArray(on) || !on.every(said)) wrong(`: not-checked ${i + 1}: it says what wasn't checked and why, with \`on\` as a list of references`);
    else notChecked.push({ what: said(n.what), on: on.map(said), why: said(n.why) });
  }
  // written before either was asked for, or by someone who left it out: the findings hold, and the review isn't finished
  if (isObject(read) && raw['not-checked'] === undefined) notChecked.push({ what: 'something it may not mention', on: [], why: 'it has no not-checked list, which is [] when there is nothing', missing: true });
  if (isObject(read) && raw.package == null) notChecked.push({ what: 'that it is about this package', on: [], why: 'it names no package', missing: true });
  let marks = [];
  try {
    marks = readOwed(reader);
  } catch (e) {
    lines.push(e.message);
  }
  for (const n of notChecked) n.owed = n.missing ? null : markOf(marks, n);
  return {
    broken,
    run: textSum(JSON.stringify(plain(raw))), // the run as it reads, however the file is laid out
    mode: raw.mode === 'spec' || raw.mode === 'code' ? raw.mode : null,
    commit: reviewed.commit == null ? null : String(reviewed.commit),
    dirty: reviewed.dirty === true,
    date: reviewed.date == null ? null : String(reviewed.date instanceof Date ? reviewed.date.toISOString().slice(0, 10) : reviewed.date),
    findings,
    notChecked,
    owedBefore: unlisted(marks, notChecked),
  };
}

// A value with its keys in order and the white space in its text collapsed.
function plain(v) {
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(plain);
  if (isObject(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, plain(v[k])]));
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v;
}

// "path:line" or "path:line-line", relative to the package root
function readCite(reader, cite) {
  const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(cite);
  if (!m) return { cite, problem: `${cite} is not path:line` };
  let file = path.posix.normalize(m[1].replace(/\\/g, '/'));
  if (file.startsWith('..') || path.posix.isAbsolute(file) || /^[a-z]:/i.test(file)) return { cite, problem: `${cite} is outside the package` };
  // a finding on a draft is on its final once that has been renamed
  const final = path.posix.join(path.posix.dirname(file), path.posix.basename(file).replace('.draft.', '.'));
  if (final !== file && !reader.exists(file) && reader.exists(final)) file = final;
  const from = Number(m[2]);
  const to = m[3] ? Number(m[3]) : from;
  if (!reader.exists(file)) return { cite, file, from, to, problem: `${file} doesn't exist` };
  const all = reader.read(file).split(/\r?\n/);
  if (from < 1 || to < from || from > all.length) return { cite, file, from, to, problem: `${cite} is past the end of the file` };
  return { cite, file, from, to, text: all.slice(from - 1, Math.min(to, all.length)).join('\n') };
}

// ---- Libraries ---------------------------------------------------------------

function loadLibrary(reader, lines) {
  const rel = LIBRARY_CONTRACTS.find((r) => reader.exists(r));
  const text = reader.read(rel);
  const api = parseLibraryApi(rel, text, rel.endsWith('.md') ? null : ts);
  for (const p of api.problems) lines.push(`${rel}:${p.line}: ${p.message}`);
  for (const m of api.strayMarkers) lines.push(`${rel}:${m.line}: @spec(${m.reference}) is on no export`);
  const textLines = api.text.split(/\r?\n/);
  const neededBy = traceHelpers(api.exports);
  const exports = api.exports.map((e) => ({
    name: e.name,
    kind: e.kind,
    line: e.line,
    declaration: e.span ? textLines.slice(e.span[0] - 1, e.span[1]).join('\n') : '',
    serves: e.markers.map((m) => ({ reference: m.reference, partly: m.partly })),
    neededBy: neededBy.get(e.name) ?? [],
    members: e.members ?? [],
  }));
  return { contract: rel, draft: rel.includes('.draft.'), exports };
}

// ---- Services ----------------------------------------------------------------

const draftOr = (reader, draft, final) => (reader.exists(draft) ? draft : reader.exists(final) ? final : null);

function directiveArgs(node, name) {
  const d = (node.directives ?? []).find((x) => x.name.value === name);
  if (!d) return null;
  return Object.fromEntries((d.arguments ?? []).map((a) => [a.name.value, valueFromASTUntyped(a.value)]));
}

// Which entities an operation's values are about, as the admin page reads the
// same schema (graphql-admin-ui's operationsByEntity and admin-ui-surface's
// actsOn), so that the review groups operations the way the admin page does.
const specPath = (node) => (node ? String(directiveArgs(node, 'spec')?.path ?? '') : ''); // built-in types have no node
const entityAt = (node) => /^entities\.([^.]+)/.exec(specPath(node))?.[1] ?? null;
const exactEntity = (node) => /^entities\.([^.]+)$/.exec(specPath(node))?.[1] ?? null;
const namedOf = (t) => (t.kind === 'NamedType' ? t.name.value : namedOf(t.type));
const listed = (t) => t.kind === 'ListType' || (t.kind === 'NonNullType' && listed(t.type));

function entityReader(doc) {
  const types = new Map(doc.definitions.filter((d) => d.name).map((d) => [d.name.value, d]));
  const isObject = (d) => d?.kind === 'ObjectTypeDefinition' && !['Query', 'Mutation'].includes(d.name.value);

  // the first entity in what comes back, looking a level at a time
  const outermost = (type) => {
    const names = new Set([namedOf(type)]);
    for (const name of names) {
      const def = types.get(name);
      if (!isObject(def)) continue;
      if (exactEntity(def)) return exactEntity(def);
      for (const field of def.fields ?? []) names.add(namedOf(field.type));
    }
    return null;
  };

  // every argument, and every field below one, outside any list
  const taken = (values, root = null, seen = new Set()) => values.flatMap((value) => {
    const name = namedOf(value.type);
    const def = listed(value.type) ? null : types.get(name);
    const inner = def?.kind === 'InputObjectTypeDefinition' && !seen.has(name) ? taken(def.fields ?? [], root ?? value.name.value, new Set([...seen, name])) : [];
    return [{ value, root: root ?? value.name.value }, ...inner];
  });

  // the one record an operation acts on, and which argument holds its ID
  const actsOn = (field, operationType, spec) => {
    let entity = null;
    if (operationType === 'Query') {
      entity = listed(field.type) ? null : exactEntity(types.get(namedOf(field.type)));
    } else {
      const named = new Set([...asList(spec.performs), ...asList(spec.changes), ...asList(spec.removes)].map((r) => /^entities\.([^.]+)/.exec(String(r))?.[1]).filter(Boolean));
      const creates = asList(spec.creates).map((r) => String(r).replace(/^entities\./, ''));
      if (named.size === 1 && !creates.includes([...named][0])) [entity] = named;
    }
    if (!entity) return null;
    const ids = taken(field.arguments ?? []).filter(({ value }) => print(value.type) === 'ID!');
    const said = ids.filter(({ value }) => exactEntity(value) === entity);
    const candidates = said.length ? said : ids.filter(({ value }) => value.name.value === 'id' && !specPath(value));
    return candidates.length === 1 ? { entity, argument: candidates[0].root } : null;
  };

  return (field, operationType, spec) => {
    const acts = actsOn(field, operationType, spec);
    const returned = types.get(namedOf(field.type));
    const returns = entityAt(returned) ?? outermost(field.type) ?? (acts && returned?.fields?.some((f) => namedOf(f.type) === 'ID') ? acts.entity : null);
    return {
      about: acts?.entity ?? outermost(field.type),
      returnsAbout: returns,
      argsAbout: (field.arguments ?? []).map((a) => {
        const found = taken([a]).flatMap(({ value }) => [entityAt(value), entityAt(types.get(namedOf(value.type)))]);
        if (acts?.argument === a.name.value) found.push(acts.entity);
        return [...new Set(found.filter(Boolean))];
      }),
    };
  };
}

function loadSchema(reader, lines) {
  const rel = draftOr(reader, 'spec/schema.draft.graphql', 'spec/schema.graphql');
  if (!rel) return { schemaFile: null, operations: [], schemaServes: [], description: null };
  let doc;
  try {
    doc = parseGraphql(reader.read(rel));
  } catch (e) {
    lines.push(`${rel}: not valid GraphQL (${e.message})`);
    return { schemaFile: rel, operations: [], schemaServes: [], description: null };
  }
  const operations = [];
  const entitiesOf = entityReader(doc);
  let schemaServes = [];
  let description = null;
  for (const def of doc.definitions) {
    if (def.kind === 'SchemaDefinition') {
      description = def.description?.value ?? null;
      schemaServes = asList(directiveArgs(def, 'spec')?.serves).map(String);
    }
    if ((def.kind === 'ObjectTypeDefinition' || def.kind === 'ObjectTypeExtension') && ['Query', 'Mutation'].includes(def.name.value)) {
      for (const f of def.fields ?? []) {
        const spec = directiveArgs(f, 'spec') ?? {};
        operations.push({
          ref: `schema.${def.name.value}.${f.name.value}`,
          name: f.name.value,
          type: def.name.value,
          line: f.loc ? f.loc.startToken.line : null,
          description: f.description?.value ?? '',
          args: (f.arguments ?? []).map((a) => `${a.name.value}: ${print(a.type)}`),
          returns: print(f.type),
          roles: asList(directiveArgs(f, 'allow')?.roles).map(String),
          effect: directiveArgs(f, 'effect')?.kind ?? null,
          idempotent: directiveArgs(f, 'effect')?.idempotent === true,
          ...entitiesOf(f, def.name.value, spec),
          serves: asList(spec.serves).map(String),
          performs: asList(spec.performs).map(String),
          applies: asList(spec.applies).map(String),
          requires: asList(spec.requires).map(String),
        });
      }
    }
  }
  return { schemaFile: rel, operations, schemaServes, description };
}

// Each YAML file in a folder of spec/, a draft shadowing its final and an
// empty draft removing it: [{ key, rel, data }].
function readFolder(reader, folder, lines) {
  const names = reader.list(`spec/${folder}`).filter((e) => !e.dir && e.name.endsWith('.yaml')).map((e) => e.name);
  const keys = [...new Set(names.map((n) => n.replace(/(\.draft)?\.yaml$/, '')))].sort();
  const out = [];
  for (const key of keys) {
    const draft = `spec/${folder}/${key}.draft.yaml`;
    const rel = reader.exists(draft) ? draft : `spec/${folder}/${key}.yaml`;
    if (rel === draft && !reader.read(draft).trim()) continue; // removed
    const data = readYaml(reader, rel, lines);
    if (isObject(data)) out.push({ key, rel, data, draft: rel === draft });
  }
  return out;
}

function loadService(reader, lines) {
  const schema = loadSchema(reader, lines);
  const entities = readFolder(reader, 'entities', lines);
  const scalars = readFolder(reader, 'scalars', lines);
  const valueTypes = readFolder(reader, 'value-types', lines);
  const draft = Boolean(schema.schemaFile?.includes('.draft.')) || [...entities, ...scalars, ...valueTypes].some((x) => x.draft);
  return { ...schema, entities, scalars, valueTypes, draft };
}

// ---- Workflows -----------------------------------------------------------------

function loadWorkflow(reader, lines) {
  const rel = `spec/${workflowContract(reader)}`;
  const { title, description, items, problems } = parseWorkflowContract(reader.read(rel));
  const broken = problems.find((p) => p.check === 'Parses');
  if (broken) throw new SpecLoadError(`${reader.describe(rel)} isn't valid YAML: ${broken.message} (line ${broken.line})`);
  for (const p of problems) lines.push(`${rel}:${p.line}: ${p.message}`);
  return { contract: rel, draft: rel.includes('.draft.'), title, description, items };
}

// ---- UIs ----------------------------------------------------------------------

function loadUi(reader, lines) {
  const rel = `spec/${uiContract(reader)}`;
  const { title, platform, description, items, problems } = parseUiContract(reader.read(rel));
  // read as empty, it would look as if every screen had been removed
  const broken = problems.find((p) => p.check === 'Parses');
  if (broken) throw new SpecLoadError(`${reader.describe(rel)} isn't valid YAML: ${broken.message} (line ${broken.line})`);
  for (const p of problems) lines.push(`${rel}:${p.line}: ${p.message}`);
  return { contract: rel, draft: rel.includes('.draft.'), title, platform, description, items };
}

// ---- Scripts and skills ------------------------------------------------------

function loadMarkdown(reader, kind, lines) {
  const found = markdownContracts(reader);
  if (found.length > 1) lines.push(`spec/ holds both cli.md and contract.md, and a component has one kind: this page shows the ${kind}`);
  const rel = `spec/${found[0].base}`;
  const { title, intro, sections, items, problems } = parseMarkdownContract(reader.read(rel), kind);
  for (const p of problems) lines.push(`${rel}:${p.line}: ${p.message}`);
  let invocation = null;
  if (kind === 'skill') {
    try {
      invocation = reader.exists('SKILL.md') ? readSkillFrontmatter(reader.read('SKILL.md')) : null;
      if (!invocation) lines.push("SKILL.md has no frontmatter to read: its name and description are part of the contract");
      else for (const key of ['name', 'description']) if (!invocation[key]) lines.push(`SKILL.md has no ${key} in its frontmatter, or it is not text`);
    } catch (e) {
      lines.push(`SKILL.md: its frontmatter is not valid YAML (${String(e.message).split('\n')[0]})`);
    }
  }
  return { contract: rel, draft: rel.includes('.draft.'), title: title?.text ?? null, intro, sections, items, invocation };
}

// ---- The model ---------------------------------------------------------------

export function loadContract(dir, reader) {
  const lines = [];
  if (!reader.exists('spec') && !reader.list('spec').length) throw new SpecLoadError(`${reader.describe('spec')} is missing`);
  const kind = kindOf(reader);
  if (!kind) {
    throw new SpecLoadError(`${reader.describe('spec')} holds no contract this page knows: a service's schema.graphql or entities/, a library's api.d.ts or api.md, a UI's ui.yaml, a workflow's workflow.yaml, a script's cli.md, or a skill's contract.md (or a draft of one).`);
  }
  const provenance = readProvenance(reader, lines);
  const { requirements, slices } = readRequirements(reader, lines);
  const findings = readFindings(reader, lines, namesOf(reader, dir, slices));
  const model = { dir, name: packageName(reader, dir), kind, provenance, requirements, slices, findings };
  Object.assign(model, kind === 'library' ? loadLibrary(reader, lines) : kind === 'service' ? loadService(reader, lines) : kind === 'ui' ? loadUi(reader, lines) : kind === 'workflow' ? loadWorkflow(reader, lines) : loadMarkdown(reader, kind, lines));
  return { model, lines };
}
