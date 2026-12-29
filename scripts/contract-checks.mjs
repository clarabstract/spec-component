// The checks every kind's contract shares, for the check scripts of
// kinds whose contract is one file of items annotated with @spec
// markers: slices, findings, the format link, width, markers and
// coverage, and the provenance record. Each check script reads its own
// contract into items ({ name, line, markers }) and calls these.

import fs from 'node:fs';
import path from 'node:path';
import { isMap, isSeq, parseDocument } from 'yaml';
import { createResolver, pathKey } from 'spec-links';

export const WIDTH = 70;
const SPEC_FOLDER = 'spec';
const PLAN_FOLDER = 'plan';
const ORIGINS = ['told', 'built-on', 'own', 'from-solution', 'specialist'];
const PROVENANCE = path.join('review', 'provenance.yaml');
const FINDING_KEY = /^finding:[a-z0-9]+(-[a-z0-9]+)*$/;

// What a slice is: the component's part of a plan. A folder that is more, or
// is somewhere else, could be the solution's own, with its test cases.
const IN_A_SLICE = /^(README\.md|\.gitignore|plan-context\.yaml|spec\/(solution-spec|requirements)\.yaml|spec\/model-providers\/.+)$/;
// what an operating system leaves in any folder it shows
const SYSTEM_FILE = /(^|\/)(desktop\.ini|Thumbs\.db|\.DS_Store)$/i;
const isLink = (file) => fs.lstatSync(file).isSymbolicLink();
/** Why a folder in spec/plan/ is refused as a slice before anything in it is read, or null. */
export function notASlice(planDir, name) {
  const again = 'have the slice copied in again, and start over in a new session if it was read';
  if (isLink(planDir) || isLink(path.join(planDir, name))) return `slice ${name} is a link; ${again}`;
  const extra = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(planDir, name, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else if (!entry.isFile() || !(IN_A_SLICE.test(child) || SYSTEM_FILE.test(child))) extra.push(child);
    }
  };
  walk('');
  return extra.length ? `slice ${name} holds more than a slice does (${extra.length > 3 ? `${extra.length} files` : extra.join(', ')}); ${again}` : null;
}

// What is wrong in review/findings-provenance.yaml, the decisions on findings
// that are still open, when it is there: [{ message, file, line }].
export function openDecisionProblems(packageRoot) {
  const shown = 'review/findings-provenance.yaml';
  const file = path.join(packageRoot, ...shown.split('/'));
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) return [{ message: `${shown} isn't a mapping of finding:<id> to decisions`, file: shown, line: 1 }];
  return (doc.contents?.items ?? []).flatMap((pair) => {
    const key = String(pair.key?.value);
    const entry = pair.value?.toJSON?.() ?? {};
    const problem = !FINDING_KEY.test(key) ? `${key} isn't finding:<id>; only decisions on findings go here`
      : !ORIGINS.includes(entry.origin) ? `${key}: origin must be one of ${ORIGINS.join(', ')}`
        : entry.origin === 'told' && !(entry.quote && entry.date) ? `${key}: told needs the person's quote and the date` : null;
    return problem ? [{ message: problem, file: shown, line: text.slice(0, pair.key?.range?.[0] ?? 0).split('\n').length }] : [];
  });
}
/** The errors an operation declares, by its schema's definitions: the types the `errors` field of its payload lists. null when it can't be told. */
export function errorsOf(definitions, type, operation) {
  const named = (t) => (t.kind === 'NamedType' ? t.name.value : named(t.type));
  const field = (of, name) => definitions.filter((d) => d.name?.value === of && d.fields).flatMap((d) => d.fields).find((f) => f.name.value === name);
  const result = field(type, operation);
  if (!result) return null;
  const errors = field(named(result.type), 'errors');
  if (!errors) return [];
  const of = named(errors.type);
  const union = definitions.find((d) => d.kind === 'UnionTypeDefinition' && d.name.value === of);
  if (union) return union.types.map((t) => t.name.value);
  const implementing = definitions.filter((d) => d.interfaces?.some((i) => i.name.value === of)).map((d) => d.name.value);
  return implementing.length ? implementing : [of];
}

const versionOf = (url) => /\/blob\/v(\d+(?:\.\d+)*)\//.exec(url ?? '')?.[1] ?? null;
/**
 * What to say of a contract's format link that is older than the format, or
 * null. A reference names the tag since which contracts written to it haven't
 * had to change, so a link to any later one is as good.
 */
export function olderFormat(url, reference) {
  const text = fs.readFileSync(path.join(import.meta.dirname, '..', 'references', reference), 'utf8');
  const [has, wants] = [url, /^\*\*This version's link:\*\* `([^`]+)`/m.exec(text)?.[1]].map(versionOf);
  if (!has || !wants || has.localeCompare(wants, 'en', { numeric: true }) >= 0) return null;
  return `the link is to v${has} of references/${reference}, which changed in v${wants}: bring the contract to that version`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** 1-based line of an offset. */
export function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Every reference in a @spec(...) marker in the text, as { reference,
 * partly, line, start }. `@spec(partly: "<ref>")` marks a requirement
 * served only in part.
 */
export function readMarkers(text, findSpecMarkers) {
  return findSpecMarkers(text).map((found) => ({
    reference: found.text,
    partly: found.argument === 'partly',
    line: lineAt(text, found.start),
    start: found.start,
  }));
}

/**
 * Reads the arguments every check script takes: <spec folder>
 * [--modify]. Returns the shared checks for that folder.
 */
export function startChecks(tool) {
  const findings = [];
  const error = (check, message, file, line) =>
    findings.push({ check, message, file, line, note: false });
  const note = (check, message, file, line) =>
    findings.push({ check, message, file, line, note: true });

  function usage(message) {
    console.error(`${tool}: ${message}`);
    console.error(`usage: node ${tool}.mjs <spec folder> [--modify]`);
    process.exit(2);
  }

  const args = process.argv.slice(2);
  const modify = args.includes('--modify');
  const folders = args.filter((arg) => arg !== '--modify');
  if (folders.length !== 1 || folders[0].startsWith('--')) usage('one spec folder is required');
  const specDir = path.resolve(folders[0]);
  if (!fs.existsSync(specDir) || path.basename(specDir) !== SPEC_FOLDER) {
    usage(`${folders[0]} isn't a folder named ${SPEC_FOLDER}`);
  }
  const packageRoot = path.dirname(specDir);
  const label = (file) => path.relative(packageRoot, file).split(path.sep).join('/');
  const resolver = createResolver();
  const identity = (target) => `${pathKey(target.file)}#${(target.path ?? []).join('.')}`;

  /** "Nothing extra" is an error, or a note under --modify. */
  const extra = (message, file, line) => {
    if (modify) note('Nothing extra', `${message}; kept as a note under --modify`, file, line);
    else error('Nothing extra', message, file, line);
  };

  // Each slice names its solution and only this component, and
  // resolves to itself. Returns the requirements by identity.
  function readSlices() {
    const planDir = path.join(specDir, PLAN_FOLDER);
    if (!fs.existsSync(planDir)) usage(`${SPEC_FOLDER}/${PLAN_FOLDER}/ holds no slices`);
    const required = new Map();
    let count = 0;
    for (const name of fs.readdirSync(planDir).sort()) {
      const dir = path.join(planDir, name);
      if (name.startsWith('.') || !fs.statSync(dir).isDirectory()) continue;
      count += 1;
      const refused = notASlice(planDir, name);
      if (refused) {
        error('Slices', refused, label(dir), 1);
        continue;
      }
      const file = path.join(dir, SPEC_FOLDER, 'solution-spec.yaml');
      if (!fs.existsSync(file)) {
        error('Slices', `slice ${name} has no ${SPEC_FOLDER}/solution-spec.yaml`, label(dir), 1);
        continue;
      }
      const text = fs.readFileSync(file, 'utf8');
      const doc = parseDocument(text);
      if (doc.errors.length) {
        error('Slices', doc.errors[0].message.split('\n')[0], label(file), 1);
        continue;
      }
      const solution = doc.get('solution');
      if (solution !== name) {
        error('Slices', `slice folder ${name} says solution: ${solution}; they must match`, label(file), 1);
        continue;
      }
      const components = doc.get('components');
      const keys = isMap(components) ? components.items.map((pair) => String(pair.key.value)) : [];
      if (keys.length !== 1) {
        error('Slices', `slice ${name} has ${plural(keys.length, 'component')}; it holds only this one`, label(file), 1);
        continue;
      }
      const self = resolver.resolve(`${solution}:solution-spec`, { file: path.join(specDir, 'contract') });
      if (!self.ok || pathKey(self.root) !== pathKey(dir)) {
        error(
          'Slices',
          `${solution} resolves to ${self.ok ? self.root : 'nothing'}, not to its slice; ` +
            `point spec-locations.yaml at ${label(dir)}`,
          label(file),
          1,
        );
        continue;
      }
      const list = doc.getIn(['components', keys[0], 'requirements'], true);
      for (const item of isSeq(list) ? list.items : []) {
        const line = text.slice(0, item.range[0]).split('\n').length;
        const target = resolver.resolve(String(item.value), { file, line, column: 1 });
        if (!target.ok) {
          error('Coverage', `requirement ${item.value} doesn't resolve: ${target.message}`, label(file), line);
          continue;
        }
        required.set(identity(target), { text: `${solution}:${String(item.value)}`, file: label(file), line });
      }
    }
    if (count === 0) usage(`${SPEC_FOLDER}/${PLAN_FOLDER}/ holds no slices`);
    return required;
  }

  function checkFindings() {
    const dir = path.join(packageRoot, 'findings');
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir).sort()) {
      error('Findings', `findings/${name} is open, so the component isn't ready to spec`, `findings/${name}`, 1);
    }
  }

  /** Line 1 is a comment holding a tagged link to the kind's reference. */
  function checkFormatLink(text, file, reference) {
    const first = text.split(/\r?\n/)[0] ?? '';
    const url = first
      .replace(/^\s*(\/\/|<!--|#)?\s*(format:\s*)?/, '')
      .replace(/\s*-->\s*$/, '');
    const shape = new RegExp(
      `^https://github\\.com/[^/\\s]+/[^/\\s]+/blob/v\\d+(?:\\.\\d+)*/references/${reference.replace('.', '\\.')}$`,
    );
    if (!shape.test(url)) {
      error('Format link', `line 1 isn't a link to a tagged version of references/${reference}`, file, 1);
    } else if (olderFormat(url, reference)) note('Format link', olderFormat(url, reference), file, 1);
  }

  /** Lines over WIDTH, unless `exempt(line)` says wrapping can't help. */
  function checkWidth(text, file, exempt) {
    text.split(/\r?\n/).forEach((line, index) => {
      const columns = [...line].length;
      if (columns > WIDTH && !exempt(line)) {
        error('Width', `line is ${columns} columns, over ${WIDTH}`, file, index + 1);
      }
    });
  }

  /**
   * Resolves every item's markers, then checks coverage both ways.
   * `itemWord` names an item in messages, such as "export".
   */
  function checkMarkers(items, required, contract, itemWord) {
    const file = label(contract);
    const served = new Map();
    for (const item of items) {
      for (const marker of item.markers) {
        const target = resolver.resolve(marker.reference, { file: contract, line: marker.line, column: 1 });
        if (!target.ok) {
          error('References', `${marker.reference} doesn't resolve: ${target.message}`, file, marker.line);
          continue;
        }
        const id = identity(target);
        if (!required.has(id)) {
          extra(`${marker.reference} isn't a requirement of this component in any slice`, file, marker.line);
          continue;
        }
        if (!served.has(id)) served.set(id, { fully: false });
        if (!marker.partly) served.get(id).fully = true;
      }
    }
    for (const [id, requirement] of required) {
      if (!served.has(id)) {
        error('Coverage', `requirement ${requirement.text} isn't served by any ${itemWord}`, requirement.file, requirement.line);
      } else if (!served.get(id).fully) {
        note('Coverage', `requirement ${requirement.text} is only partly served here`, requirement.file, requirement.line);
      }
    }
  }

  /**
   * The record at review/provenance.yaml names every item but those in
   * `exempt`, and only items, apart from decisions on findings
   * (finding:<id>); each entry is well formed, and a
   * from-solution entry's requirements are among the item's markers.
   */
  function checkProvenance(items, required, contract, itemWord, exempt = new Set()) {
    for (const p of openDecisionProblems(packageRoot)) error('Provenance', p.message, p.file, p.line);
    const file = path.join(packageRoot, PROVENANCE);
    const shown = PROVENANCE.split(path.sep).join('/');
    if (!fs.existsSync(file)) {
      error('Provenance', `${shown} is missing; it records each ${itemWord}'s origin`, shown, 1);
      return;
    }
    const text = fs.readFileSync(file, 'utf8');
    const doc = parseDocument(text);
    if (doc.errors.length || (doc.contents && !isMap(doc.contents))) {
      error('Provenance', `${shown} isn't a mapping of ${itemWord} names`, shown, 1);
      return;
    }
    const lineOf = (node) => text.slice(0, node?.range?.[0] ?? 0).split('\n').length;
    const byName = new Map(items.map((item) => [item.name, item]));
    const recorded = new Set();
    for (const pair of doc.contents?.items ?? []) {
      const key = String(pair.key.value);
      const line = lineOf(pair.key);
      recorded.add(key);
      if (!byName.has(key) && !FINDING_KEY.test(key)) error('Provenance', `${key} isn't ${/^[aeiou]/.test(itemWord) ? 'an' : 'a'} ${itemWord} of the contract`, shown, line);
      const entry = pair.value?.toJSON?.() ?? {};
      if (!ORIGINS.includes(entry.origin)) {
        error('Provenance', `${key}: origin must be one of ${ORIGINS.join(', ')}`, shown, line);
        continue;
      }
      if (entry.origin === 'told' && !(entry.quote && entry.date)) {
        error('Provenance', `${key}: told needs the person's quote and the date`, shown, line);
      }
      if (entry.origin === 'built-on' && !(entry.on && entry.added)) {
        error('Provenance', `${key}: built-on needs on (the told entry) and added`, shown, line);
      }
      if (entry.origin === 'built-on' && entry.on && !doc.get(entry.on)) {
        error('Provenance', `${key}: built-on names ${entry.on}, which has no entry`, shown, line);
      }
      if (entry.origin === 'from-solution' && entry.added) {
        error('Provenance', `${key}: from-solution with added: an addition makes it own`, shown, line);
      }
      if (entry.origin !== 'from-solution') continue;
      const list = Array.isArray(entry.requirements) ? entry.requirements : [];
      if (!list.length) error('Provenance', `${key}: from-solution lists its requirements`, shown, line);
      const own = byName.get(key)?.markers ?? [];
      for (const reference of list) {
        const target = resolver.resolve(String(reference), { file });
        if (!target.ok || !required.has(identity(target))) {
          error('Provenance', `${key}: ${reference} isn't a requirement in any slice`, shown, line);
          continue;
        }
        const marked = own.some((marker) => {
          const at = resolver.resolve(marker.reference, { file: contract, line: marker.line, column: 1 });
          return at.ok && identity(at) === identity(target);
        });
        if (!marked && own.length) {
          error('Provenance', `${key}: ${reference} isn't one of the ${itemWord}'s @spec markers`, shown, line);
        }
      }
    }
    for (const item of items) {
      if (!recorded.has(item.name) && !exempt.has(item.name)) {
        error('Provenance', `${itemWord} ${item.name} has no entry`, shown, 1);
      }
    }
  }

  /** Prints the findings and exits. */
  function finish(contract) {
    if (contract && path.basename(contract).includes('.draft.')) {
      note('Drafts', `${label(contract)} is a draft`, label(contract), 1);
    }
    const errors = findings.filter((finding) => !finding.note);
    const notes = findings.filter((finding) => finding.note);
    for (const finding of [...errors, ...notes]) {
      console.log(`${finding.check}: ${finding.message} (${finding.file}:${finding.line})`);
    }
    console.log(`${tool}: ${plural(errors.length, 'error')}, ${plural(notes.length, 'note')}`);
    process.exit(errors.length ? 1 : 0);
  }

  return {
    specDir, packageRoot, modify, folders, resolver, identity, label,
    error, note, extra, usage,
    readSlices, checkFindings, checkFormatLink, checkWidth, checkMarkers, checkProvenance, finish,
  };
}
