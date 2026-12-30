#!/usr/bin/env node
// Checks a service spec folder: the entity, scalar and value-type YAML
// files and the GraphQL schema, against the spec-component formats.
//
// Usage:
//   node check-spec.mjs <spec folder> [--slices] [--component <reference>]...
//                       [--modify]
//
// The spec folder is a service's spec/ folder. --slices checks the
// service against every slice in spec/plan/<solution>/: a cut-down
// solution folder per solution that uses the service, holding only
// this component, its connections and its requirement statements.
// --component names one component in a solution spec instead, as a
// reference such as
// room-booking:solution-spec.components.room-booking-service, and may
// be given more than once.
//
// Output: one line per finding, `CHECK: message (file:line)`, errors
// first, then notes, then a summary line. Exit 1 on any error, 2 on a
// usage error or unreadable input, 0 otherwise.
//
// Drafts: a file named x.draft.yaml (or schema.draft.graphql) is
// checked in place of x.yaml (schema.graphql) when both exist, and on
// its own when there is no final. An empty entity, scalar or value-type
// draft removes its final instead. Findings cite the draft's name; a
// closing note lists the drafts. framework.graphql is never drafted.
//
// References are resolved by spec-links, so one in another package or
// in the solution is found through spec-locations.yaml or the
// installed packages. A requirement file is opened only to find its
// Feature line, and nothing of it is printed. With --slices or
// --component the checker reads each solution spec, and from it only
// the component's requirements, and looks at whether the package's
// findings/ holds a file, and for --component the solution's too. Each
// slice must resolve to itself through spec-locations.yaml, never to
// the solution folder it was cut from. It reads the file of every
// model provider the spec names (three fields of it).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Kind,
  Source,
  parse,
  concatAST,
  buildASTSchema,
  validateSchema,
  getDirectiveValues,
  getLocation,
  getNamedType,
  getNullableType,
  isAbstractType,
  isEnumType,
  isInputObjectType,
  isListType,
  isNonNullType,
  isObjectType,
  isUnionType,
} from 'graphql';
// buildASTSchema runs these same SDL rules but throws one plain Error
// with the messages joined and the positions lost. Running them here
// keeps a file and line on every finding.
import { validateSDL } from 'graphql/validation/validate.mjs';
import {
  parseDocument,
  LineCounter,
  isMap,
  isScalar,
  isSeq,
  visit as visitYaml,
} from 'yaml';
import { createResolver, pathKey, withoutByteOrderMark } from 'spec-links';
import { notASlice, olderFormat, openDecisionProblems } from './contract-checks.mjs';
import { labelFormatProblem } from './label-format.mjs';

// ---------------------------------------------------------------------
// Tables. These mirror references/entity-spec-format.md: every YAML
// field name, default and allowed value the checker knows lives here,
// so a change to the format is a change to this block.
//
// Shapes: scalar (any YAML scalar), bool, list (a sequence of scalars),
// map, enum (a scalar from `values`), scalar-or-list, any.
// ---------------------------------------------------------------------

const BUILT_IN_TYPES = [
  'short-text', 'long-text', 'whole-number', 'decimal', 'yes-no',
  'date', 'date-time', 'one-of',
];

// belongs-to takes one of these words or a reference to an entity.
const SHARED = 'every-tenant';
const BELONGS_TO_WORDS = ['tenant', 'global', SHARED];

// Who may do each kind of write to a shared entity's records: a list
// of roles, or one of these words. Anyone may add, but changing and
// removing always name their roles.
const WRITTEN_BY_WORDS = {
  add: ['everyone', 'nobody'],
  change: ['nobody'],
  remove: ['nobody'],
};

// The folder a service keeps its spec in. spec-links finds a package
// by it, so the folder checked has to carry this name.
const SPEC_FOLDER = 'spec';

// The five sensitivity levels. A property set by AI has at least the
// level of its most sensitive input, in SENSITIVITY_ORDER; secret is
// never sent to a model, so it has no place in that order.
const SENSITIVITY_LEVELS = ['none', 'personal', 'sensitive', 'confidential', 'secret'];
const SENSITIVITY_ORDER = ['none', 'confidential', 'personal', 'sensitive'];
const NEEDS_CATEGORY = ['personal', 'sensitive'];

// A draft file's name carries this before its extension.
const DRAFT = '.draft';

const ENTITY_FILE = {
  format: { required: true, shape: 'scalar' },
  entity: { required: true, shape: 'scalar' },
  description: { required: true, shape: 'scalar' },
  synonyms: { shape: 'list' },
  identity: { required: true, shape: 'map' },
  // text with {references} to this entity's own properties
  label: { required: true, shape: 'scalar' },
  // tenant | global | every-tenant | a reference to an entity
  'belongs-to': { shape: 'scalar', default: 'tenant' },
  // only with belongs-to: every-tenant, and then always
  'written-by': { shape: 'map' },
  properties: { required: true, shape: 'map' },
  boundary: { shape: 'map' },
  lifecycles: { shape: 'map' },
  rules: { shape: 'map' },
  definitions: { shape: 'map' },
  history: { shape: 'map' },
};

const IDENTITY = {
  'same-when': { required: true, shape: 'scalar' },
  judgement: { shape: 'scalar' },
  'referred-to-as': { required: true, shape: 'scalar' },
  serves: { shape: 'list' },
};

const WRITTEN_BY = {
  add: { required: true, shape: 'scalar-or-list' },
  change: { required: true, shape: 'scalar-or-list' },
  remove: { required: true, shape: 'scalar-or-list' },
};

const PROPERTY = {
  meaning: { shape: 'scalar' },
  type: { required: true, shape: 'scalar' },
  values: { shape: 'list' },
  required: { shape: 'bool', default: false },
  default: { shape: 'any' },
  'set-by': {
    shape: 'enum',
    values: ['user', 'system', 'ai', 'outside', 'calculated'],
    default: 'user',
  },
  calculated: { shape: 'map' },
  // only with set-by: ai: the model provider, and the keys of this
  // entity's properties sent to it
  provider: { shape: 'scalar' },
  inputs: { shape: 'list' },
  changeable: { shape: 'bool', default: true },
  limits: { shape: 'map' },
  sensitivity: { shape: 'enum', values: SENSITIVITY_LEVELS, default: 'none' },
  // only with sensitivity personal or sensitive
  'sensitivity-category': { shape: 'scalar' },
  untrusted: { shape: 'bool', default: false },
};

// Fields a property has only when set-by: ai, and then always.
const AI_FIELDS = ['provider', 'inputs'];

const CALCULATED = {
  rule: { required: true, shape: 'scalar' },
  examples: { shape: 'any' },
  // always | at <business event>
  when: { shape: 'scalar', default: 'always' },
};

const LIMITS = {
  range: { shape: 'scalar' },
  format: { shape: 'scalar' },
};

// The section exists only when the entity owns parts, so owns is
// required once it does.
const BOUNDARY = {
  owns: { required: true, shape: 'list' },
  together: { shape: 'list' },
};

const LIFECYCLE = {
  starts: { required: true, shape: 'scalar' },
  states: { required: true, shape: 'map' },
  transitions: { required: true, shape: 'map' },
  // default: none
  final: { shape: 'list' },
  serves: { shape: 'list' },
};

const TRANSITION = {
  from: { required: true, shape: 'scalar-or-list' },
  to: { required: true, shape: 'scalar' },
  after: { shape: 'scalar' },
  serves: { required: true, shape: 'list' },
};

const RULE = {
  rule: { required: true, shape: 'scalar' },
  scope: {
    shape: 'enum',
    values: ['record', 'records', 'entities'],
    default: 'record',
  },
  strictness: { shape: 'enum', values: ['never', 'warning'], default: 'never' },
  certainty: {
    shape: 'enum',
    values: ['exact', 'judgement'],
    default: 'exact',
  },
  // There is no enforced-by: an entity spec holds only rules the
  // service itself makes true.
  holds: { shape: 'scalar' },
  breaks: { shape: 'scalar' },
  serves: { required: true, shape: 'list' },
};

const DEFINITION = {
  kind: { required: true, shape: 'enum', values: ['condition', 'measure'] },
  definition: { required: true, shape: 'scalar' },
  examples: { shape: 'any' },
  'as-of': { shape: 'bool', default: false },
  serves: { required: true, shape: 'list' },
};

const HISTORY = {
  changes: { shape: 'bool', default: false },
  // default: kept until removed
  retention: { shape: 'scalar' },
  erasure: { shape: 'enum', values: ['delete', 'anonymize'], default: 'delete' },
  'erasure-properties': { shape: 'list' },
  // one line, only when a stakes question led to keeping history or
  // a retention period
  why: { shape: 'scalar' },
};

const SCALAR_FILE = {
  format: { required: true, shape: 'scalar' },
  scalar: { required: true, shape: 'scalar' },
  base: {
    required: true,
    shape: 'enum',
    values: BUILT_IN_TYPES.filter((type) => type !== 'one-of'),
  },
  description: { required: true, shape: 'scalar' },
  // A scalar with no rule would be an alias of its base, and there
  // are no aliases: rules is required and holds at least one.
  rules: { required: true, shape: 'map' },
};

// Value-type rules have the same fields.
const SCALAR_RULE = {
  rule: { required: true, shape: 'scalar' },
  holds: { shape: 'scalar' },
  breaks: { shape: 'scalar' },
  serves: { required: true, shape: 'list' },
};

// A compound type defined like a scalar: its parts, and rules that
// span them. How a value is used (who sets it, sensitivity, trust)
// belongs to the entity property holding it, so a part has none of
// that. Each becomes `type <Name>` and `input <Name>Input`.
const VALUE_TYPE_FILE = {
  format: { required: true, shape: 'scalar' },
  'value-type': { required: true, shape: 'scalar' },
  description: { required: true, shape: 'scalar' },
  properties: { required: true, shape: 'map' },
  rules: { shape: 'map' },
};

const PART = {
  meaning: { shape: 'scalar' },
  // a built-in other than one-of, a scalar or another value type;
  // never an entity (a link) or a lifecycle
  type: { required: true, shape: 'scalar' },
  required: { shape: 'bool', default: false },
  limits: { shape: 'map' },
};

// The sections a path can enter: <entity>.<section>.<key>.
const ENTITY_SECTIONS = [
  'description', 'synonyms', 'identity', 'label', 'belongs-to', 'written-by', 'properties',
  'boundary', 'lifecycles', 'rules', 'definitions', 'history',
];
const VALUE_TYPE_SECTIONS = ['description', 'properties', 'rules'];

// A lifecycle-typed property is always required, starts in the
// lifecycle's starting state and is set by the service, so it never
// declares these.
const NOT_ON_LIFECYCLE_PROPERTY = ['required', 'default', 'set-by'];

// Which reference each kind of file links to, and the shape of a
// fixed-version link: a GitHub blob URL whose ref segment is a tag.
const FORMAT_REFERENCE = {
  entity: 'entity-spec-format.md',
  scalar: 'entity-spec-format.md',
  'value-type': 'entity-spec-format.md',
  schema: 'operation-spec-format.md',
};
const FORMAT_LINK =
  /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/blob\/([^/\s]+)\/references\/([^/\s]+)$/;
const TAG_SHAPE = /^v\d+(\.\d+)*$/;

// What each @spec argument may point at. `path` may point anywhere, and
// `serves` points at requirements.
const SPEC_TARGETS = {
  creates: ['entity'],
  performs: ['transition'],
  changes: ['property'],
  removes: ['entity'],
  enforces: ['rule', 'identity'],
  requires: ['rule', 'identity'],
  applies: ['definition'],
};
const ERROR_TYPE_TARGETS = ['identity', 'rule', 'transition'];

// A Query field reads; these @spec arguments describe a write.
const WRITE_ARGUMENTS = ['creates', 'performs', 'changes', 'removes', 'enforces', 'requires'];

// GraphQL names no entity, scalar, value type or section may produce,
// plus the suffixes kept for generated types.
const RESERVED_NAMES = [
  'Query', 'Mutation', 'Role', 'Error', 'Effect', 'NotFound',
  'Date', 'DateTime', 'Decimal', 'Cursor',
];
const RESERVED_SUFFIXES = ['Page', 'Payload', 'Error', 'Input'];

// What the checker reads from a model provider's file. The format is
// the solution's, not this skill's.
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const WIDTH = 70;

// ---------------------------------------------------------------------
// Findings and small helpers
// ---------------------------------------------------------------------

const findings = [];

function error(check, message, file, line) {
  findings.push({ check, message, file, line, note: false });
}

function note(check, message, file, line) {
  findings.push({ check, message, file, line, note: true });
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function usage(message) {
  fail(
    `${message}\nUsage: node check-spec.mjs <spec folder>` +
      ' [--slices] [--component <reference>]... [--modify]',
  );
}

const pascal = (kebab) =>
  kebab
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

const camel = (kebab) => {
  const name = pascal(kebab);
  return name.charAt(0).toLowerCase() + name.slice(1);
};

const screaming = (kebab) => kebab.toUpperCase().replace(/-/g, '_');

const KIND_WORDS = {
  entity: 'an entity',
  scalar: 'a scalar',
  'value-type': 'a value type',
  part: 'a part of a value type',
  'value-type-rule': 'a value type rule',
  'external-entity': 'an entity of another package',
  'external-scalar': 'a scalar of another package',
  'external-value-type': 'a value type of another package',
  'external-item': 'something inside another package',
  requirement: 'a requirement',
  provider: 'a model provider',
  component: 'a component',
  'schema-item': 'a part of the schema',
  file: 'a file',
  folder: 'a folder',
  field: 'a field',
  identity: 'an identity',
  property: 'a property',
  lifecycle: 'a lifecycle',
  state: 'a state',
  transition: 'a transition',
  rule: 'a rule',
  'scalar-rule': 'a scalar rule',
  definition: 'a definition',
  section: 'a section',
};

const kindWords = (kinds) => kinds.map((kind) => KIND_WORDS[kind]).join(' or ');

// ---------------------------------------------------------------------
// Arguments and files
// ---------------------------------------------------------------------

function parseArguments(argv) {
  const options = { specDir: null, components: [], slices: false, modify: false };
  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i];
    if (argument === '--component') {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) {
        usage('--component takes a reference');
      }
      options.components.push(argv[i + 1]);
      i += 1;
    } else if (argument === '--slices') {
      options.slices = true;
    } else if (argument === '--modify') {
      options.modify = true;
      underModify = true;
    } else if (argument.startsWith('--')) {
      usage(`Unknown option ${argument}`);
    } else if (options.specDir) {
      usage('Only one spec folder is allowed');
    } else {
      options.specDir = argument;
    }
  }
  if (!options.specDir) usage('A spec folder is required');
  return options;
}

// A leading byte-order mark, which some editors write, is dropped so
// line 1 and the column counts see the text itself.
function readText(file, label) {
  try {
    return withoutByteOrderMark(fs.readFileSync(file, 'utf8'));
  } catch (cause) {
    return fail(`Cannot read ${label}: ${cause.message}`);
  }
}

function readBytes(file, label) {
  try {
    return fs.readFileSync(file);
  } catch (cause) {
    return fail(`Cannot read ${label}: ${cause.message}`);
  }
}

// The draft files found, for the closing note: `${folder}/${name}` and
// what each shadows, if anything.
const drafts = [];

// Whether a file holds nothing but whitespace and a byte-order mark.
const isBlank = (file) => fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim() === '';

// The files of one folder to check: a draft shadows its final namesake
// when both exist, and stands on its own when there is no final.
// Each is { name, base, draft }, where base is the name without
// `.draft` and the extension, which entity/scalar/value-type must say.
// With `only`, files of any other base are left out: unlisted and not
// recorded as drafts. With `removable`, an empty draft marks its final
// as removed: both are left out, and the draft is recorded as a
// removal. An empty draft with no final to remove is an error.
function listSpecFiles(dir, folder, extension, only, removable = false) {
  if (!fs.existsSync(dir)) return [];
  const draftOf = (name) =>
    name.endsWith(DRAFT + extension) ? name.slice(0, -(DRAFT + extension).length) : null;
  const baseOf = (name) => draftOf(name) ?? name.slice(0, -extension.length);
  const names = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(extension))
    .filter((name) => only === undefined || baseOf(name) === only)
    .sort();
  const drafted = new Set(names.map(draftOf).filter((base) => base !== null));
  const files = [];
  for (const name of names) {
    const base = draftOf(name);
    if (base !== null) {
      const final = `${base}${extension}`;
      const label = folder ? `${folder}/${name}` : name;
      const finalLabel = folder ? `${folder}/${final}` : final;
      const hasFinal = names.includes(final);
      if (removable && isBlank(path.join(dir, name))) {
        if (hasFinal) {
          drafts.push(`${label} (removes ${finalLabel})`);
        } else {
          error(
            'Drafts',
            `${label} is empty, which marks a removal, but there's no ${finalLabel} to remove`,
            label,
            1,
          );
        }
        continue;
      }
      drafts.push(hasFinal ? `${label} (shadows ${finalLabel})` : `${label} (no final)`);
      files.push({ name, base, draft: true });
    } else if (!drafted.has(name.slice(0, -extension.length))) {
      files.push({ name, base: name.slice(0, -extension.length), draft: false });
    }
  }
  return files;
}

// A parsed YAML file: `file` is the label used in findings, `absolute`
// where it is, `draft` whether the file is a draft (its name carries
// .draft).
function loadYaml(absolute, file, draft = false) {
  const text = readText(absolute, file);
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter });
  return { file, absolute, text, doc, lineCounter, draft };
}

const lineOf = (yf, node) =>
  node && node.range ? yf.lineCounter.linePos(node.range[0]).line : 1;

// ---------------------------------------------------------------------
// YAML node helpers
// ---------------------------------------------------------------------

function entriesOf(node) {
  if (!isMap(node)) return [];
  return node.items.map((pair) => ({
    key: String(isScalar(pair.key) ? pair.key.value : pair.key),
    keyNode: pair.key,
    value: pair.value,
  }));
}

const get = (node, key) => entriesOf(node).find((entry) => entry.key === key)?.value;

function textOf(node) {
  if (!isScalar(node) || node.value === null || node.value === undefined) return undefined;
  return String(node.value);
}

// A list of scalars, or a single scalar, as [{ value, node }].
function itemsOf(node) {
  if (isSeq(node)) {
    return node.items
      .filter((item) => isScalar(item) && item.value !== null)
      .map((item) => ({ value: String(item.value), node: item }));
  }
  if (isScalar(node) && node.value !== null && node.value !== undefined) {
    return [{ value: String(node.value), node }];
  }
  return [];
}

const isFilledScalar = (node) =>
  isScalar(node) && node.value !== null && node.value !== undefined;

const isScalarList = (node) => isSeq(node) && node.items.every(isScalar);

function shapeOk(node, field) {
  switch (field.shape) {
    case 'scalar':
      return isFilledScalar(node);
    case 'bool':
      return isScalar(node) && typeof node.value === 'boolean';
    case 'list':
      return isScalarList(node);
    case 'map':
      return isMap(node);
    case 'enum':
      return isScalar(node) && field.values.includes(node.value);
    case 'scalar-or-list':
      return isFilledScalar(node) || isScalarList(node);
    default:
      return true;
  }
}

function shapeWords(field) {
  switch (field.shape) {
    case 'scalar':
      return 'a value';
    case 'bool':
      return 'true or false';
    case 'list':
      return 'a list';
    case 'map':
      return 'a mapping';
    case 'enum':
      return `one of ${field.values.join(', ')}`;
    case 'scalar-or-list':
      return 'a value or a list';
    default:
      return 'anything';
  }
}

// Checks a mapping against a field table: only allowed fields, all the
// required ones, each with its shape. Returns false when `node` isn't
// a mapping at all, so callers can stop there.
function checkFields(yf, node, table, label, atNode) {
  if (!isMap(node)) {
    error('Fields', `${label} must be a mapping`, yf.file, lineOf(yf, atNode ?? node));
    return false;
  }
  const present = new Set();
  for (const { key, keyNode, value } of entriesOf(node)) {
    const field = table[key];
    if (!field) {
      error('Fields', `unknown field ${key} on ${label}`, yf.file, lineOf(yf, keyNode));
      continue;
    }
    present.add(key);
    if (!shapeOk(value, field)) {
      error(
        'Fields',
        `${label}.${key} must be ${shapeWords(field)}`,
        yf.file,
        lineOf(yf, keyNode),
      );
    }
  }
  for (const [key, field] of Object.entries(table)) {
    if (field.required && !present.has(key)) {
      error('Fields', `${label} is missing ${key}`, yf.file, lineOf(yf, atNode ?? node));
    }
  }
  return true;
}

function checkKebab(yf, name, node, what) {
  if (!KEBAB.test(name)) {
    error('Names', `${what} isn't kebab-case`, yf.file, lineOf(yf, node));
  }
}

// The entity/scalar/value-type field says the file's name, without
// .draft when the file is a draft.
function checkFileName(yf, field, node, expectedName) {
  const value = textOf(node);
  if (value === undefined || value === expectedName) return;
  const fileName = yf.file.slice(yf.file.lastIndexOf('/') + 1);
  error(
    'Fields',
    `${field} is ${value} but the file is ${fileName}` +
      (yf.draft ? `; a draft keeps the final name ${expectedName}` : ''),
    yf.file,
    lineOf(yf, node),
  );
}

function checkFormatLink(file, url, kind, line) {
  const reference = FORMAT_REFERENCE[kind];
  const match = FORMAT_LINK.exec(url ?? '');
  if (!match) {
    error(
      'Format links',
      `format isn't a GitHub blob link to a version of ${reference}`,
      file,
      line,
    );
  } else if (match[2] !== reference) {
    error('Format links', `format points at ${match[2]}, not ${reference}`, file, line);
  } else if (!TAG_SHAPE.test(match[1])) {
    error(
      'Format links',
      `format points at ${match[1]}, which isn't a tag such as v0.7`,
      file,
      line,
    );
  } else if (olderFormat(url, reference)) note('Format links', olderFormat(url, reference), file, line);
}

// Every serves reference written in a YAML file: { text, from, file,
// line }. They are resolved once every file is indexed.
const servesSites = [];

// Every serves reference that names a requirement, for the coverage
// checks: { text, id, file, line }.
const servesEntries = [];

// Something that serves no requirement. In a build nobody asked for it.
// In a modify it may be what the person asked for directly, which no
// solution's requirements name, so it's a note, as for the other kinds.
let underModify = false;
function unserved(check, message, file, line) {
  if (underModify) {
    note('Nothing extra', `${message}; fine if the person asked for it directly (origin told or built-on)`, file, line);
  } else {
    error(check, message, file, line);
  }
}

function recordServes(yf, node, atNode, what, mustBeNonEmpty) {
  const items = itemsOf(node);
  for (const item of items) {
    servesSites.push({
      text: item.value,
      from: fromYaml(yf, item.node),
      file: yf.file,
      line: lineOf(yf, item.node),
    });
  }
  if (mustBeNonEmpty && items.length === 0) {
    unserved('Nothing extra', `${what} has no serves`, yf.file, lineOf(yf, atNode));
  }
}

// Every place a model provider is named, for the Model calls check:
// { provider, from, file, line, sends: [{ path, level, file, line }] },
// where provider is the reference as written, from the place it is
// written, and sends the properties whose values reach the model.
const providerUses = [];

const sensitivityOf = (property) => property.sensitivity ?? 'none';

// ---------------------------------------------------------------------
// Indexing the YAML files
// ---------------------------------------------------------------------

const entities = new Map();
const scalars = new Map();
const valueTypes = new Map();

// written-by goes with belongs-to: every-tenant and only with it.
function indexWrittenBy(entity) {
  const { yf, root } = entity;
  const entry = entriesOf(root).find(({ key }) => key === 'written-by');
  if (entity.belongsTo !== SHARED) {
    if (entry) {
      error('Fields', `written-by goes only with belongs-to: ${SHARED}`, yf.file, lineOf(yf, entry.keyNode));
    }
    return;
  }
  if (!entry) {
    error('Fields', `belongs-to: ${SHARED} needs written-by`, yf.file, lineOf(yf, entity.belongsToNode));
    return;
  }
  if (!checkFields(yf, entry.value, WRITTEN_BY, 'written-by', entry.keyNode)) return;
  for (const [write, words] of Object.entries(WRITTEN_BY_WORDS)) {
    const node = get(entry.value, write);
    if (node === undefined || !shapeOk(node, WRITTEN_BY[write])) continue;
    if (isScalar(node)) {
      if (words.includes(node.value)) entity.writtenBy[write] = node.value;
      else {
        error(
          'Fields',
          `written-by.${write} is ${node.value}; it takes a list of roles or ${words.join(' or ')}`,
          yf.file,
          lineOf(yf, node),
        );
      }
      continue;
    }
    if (node.items.some((item) => typeof item.value !== 'string' || item.value === '')) {
      error('Fields', `written-by.${write} has an item that isn't the name of a role`, yf.file, lineOf(yf, node));
      continue;
    }
    const roles = itemsOf(node);
    if (roles.length === 0) {
      error('Fields', `written-by.${write} is an empty list; write nobody`, yf.file, lineOf(yf, node));
      continue;
    }
    roles.forEach((role, i) => {
      if (roles.findIndex(({ value }) => value === role.value) < i) {
        error('Fields', `written-by.${write} lists ${role.value} twice`, yf.file, lineOf(yf, role.node));
      }
    });
    entity.writtenBy[write] = roles;
  }
}

function indexEntity(yf, expectedName) {
  const root = yf.doc.contents;
  const entity = {
    name: expectedName,
    file: yf.file,
    yf,
    root,
    identity: undefined,
    // the keys of the properties its label holds, set by checkLabels
    labelProperties: new Map(),
    belongsTo: ENTITY_FILE['belongs-to'].default,
    belongsToNode: undefined,
    // for a shared entity: { add, change, remove }, each a word or
    // [{ value, node }], the roles; one that is malformed is left out
    writtenBy: {},
    owns: [],
    properties: new Map(),
    lifecycles: new Map(),
    rules: new Map(),
    definitions: new Map(),
  };
  checkKebab(yf, expectedName, root, `entity file name ${expectedName}`);
  if (!checkFields(yf, root, ENTITY_FILE, 'top level', root)) return entity;

  checkFileName(yf, 'entity', get(root, 'entity'), expectedName);
  const format = get(root, 'format');
  if (format !== undefined) {
    checkFormatLink(yf.file, textOf(format), 'entity', lineOf(yf, format));
  }

  entity.identity = get(root, 'identity');
  if (entity.identity !== undefined) {
    const identityKey = entriesOf(root).find((entry) => entry.key === 'identity').keyNode;
    if (checkFields(yf, entity.identity, IDENTITY, 'identity', identityKey)) {
      recordServes(yf, get(entity.identity, 'serves'), identityKey, 'identity', false);
    }
  }

  const belongsTo = get(root, 'belongs-to');
  if (textOf(belongsTo) !== undefined) {
    entity.belongsTo = textOf(belongsTo);
    entity.belongsToNode = belongsTo;
  }
  indexWrittenBy(entity);

  for (const property of entriesOf(get(root, 'properties'))) {
    const label = `property ${property.key}`;
    checkKebab(yf, property.key, property.keyNode, label);
    const record = {
      keyNode: property.keyNode,
      node: property.value,
      type: undefined,
      typeNode: undefined,
      setBy: PROPERTY['set-by'].default,
      sensitivity: PROPERTY.sensitivity.default,
      values: [],
    };
    entity.properties.set(property.key, record);
    if (!checkFields(yf, property.value, PROPERTY, label, property.keyNode)) continue;

    record.typeNode = get(property.value, 'type');
    record.type = textOf(record.typeNode);
    record.setBy = textOf(get(property.value, 'set-by')) ?? record.setBy;
    record.sensitivity = textOf(get(property.value, 'sensitivity')) ?? record.sensitivity;
    const values = get(property.value, 'values');
    record.values = itemsOf(values).map((item) => item.value);

    if (values !== undefined && record.type !== 'one-of') {
      error(
        'Fields',
        `${label} has values but its type isn't one-of`,
        yf.file,
        lineOf(yf, property.keyNode),
      );
    }
    if (record.type === 'one-of' && record.values.length === 0) {
      error('Fields', `${label} is one-of but has no values`, yf.file, lineOf(yf, property.keyNode));
    }
    for (const item of itemsOf(values)) {
      checkKebab(yf, item.value, item.node, `value ${item.value} of ${label}`);
    }

    const calculated = get(property.value, 'calculated');
    if (calculated !== undefined) {
      if (record.setBy !== 'calculated') {
        error(
          'Fields',
          `${label} has calculated but its set-by isn't calculated`,
          yf.file,
          lineOf(yf, property.keyNode),
        );
      }
      checkFields(yf, calculated, CALCULATED, `${label}.calculated`, property.keyNode);
    }

    const limits = get(property.value, 'limits');
    if (limits !== undefined) {
      checkFields(yf, limits, LIMITS, `${label}.limits`, property.keyNode);
    }

    // sensitivity-category says what kind of personal data it is, so
    // it goes with personal or sensitive and nothing else.
    const hasCategory = get(property.value, 'sensitivity-category') !== undefined;
    if (hasCategory && get(property.value, 'sensitivity') === undefined) {
      error(
        'Fields',
        `${label} has sensitivity-category but no sensitivity`,
        yf.file,
        lineOf(yf, property.keyNode),
      );
    } else if (hasCategory && !NEEDS_CATEGORY.includes(record.sensitivity)) {
      error(
        'Fields',
        `${label} has sensitivity-category but its sensitivity is ` +
          `${record.sensitivity}, not ${NEEDS_CATEGORY.join(' or ')}`,
        yf.file,
        lineOf(yf, property.keyNode),
      );
    } else if (!hasCategory && NEEDS_CATEGORY.includes(record.sensitivity)) {
      error(
        'Fields',
        `${label} is ${record.sensitivity} but has no sensitivity-category`,
        yf.file,
        lineOf(yf, property.keyNode),
      );
    }

    for (const field of AI_FIELDS) {
      if (get(property.value, field) !== undefined && record.setBy !== 'ai') {
        error(
          'Fields',
          `${label} has ${field} but its set-by isn't ai`,
          yf.file,
          lineOf(yf, property.keyNode),
        );
      }
    }
  }

  // A property set by AI, once every property is known: it names its
  // provider and the sibling properties it sends, is untrusted text,
  // and is at least as sensitive as the most sensitive input. A secret
  // never reaches a model.
  for (const [key, record] of entity.properties) {
    if (record.setBy !== 'ai' || !isMap(record.node)) continue;
    const label = `property ${key}`;
    const line = lineOf(yf, record.keyNode);
    const providerNode = get(record.node, 'provider');
    const inputsNode = get(record.node, 'inputs');
    for (const field of AI_FIELDS) {
      if (get(record.node, field) === undefined) {
        error('Fields', `${label} is set-by: ai but has no ${field}`, yf.file, line);
      }
    }
    if (get(record.node, 'untrusted')?.value !== true) {
      error('Fields', `${label} is set-by: ai and must be untrusted: true`, yf.file, line);
    }

    const sends = [];
    let highest = 0;
    for (const item of itemsOf(inputsNode)) {
      const inputKey = keyUnder(yf, item, ['entities', entity.name, 'properties']);
      const input = entity.properties.get(inputKey);
      const itemLine = lineOf(yf, item.node);
      if (inputKey === key) {
        error('Fields', `${label} lists itself in inputs`, yf.file, itemLine);
        continue;
      }
      if (!input) {
        error(
          'Fields',
          `${label} has input ${item.value}, which isn't a property of ${entity.name}`,
          yf.file,
          itemLine,
        );
        continue;
      }
      const level = sensitivityOf(input);
      if (level === 'secret') {
        error(
          'Fields',
          `${label} has input ${item.value}, which is secret and can never be sent to a model`,
          yf.file,
          itemLine,
        );
        continue;
      }
      highest = Math.max(highest, SENSITIVITY_ORDER.indexOf(level));
      sends.push({
        path: `entities.${entity.name}.properties.${inputKey}`,
        level,
        file: yf.file,
        line: itemLine,
      });
    }
    const own = SENSITIVITY_ORDER.indexOf(sensitivityOf(record));
    if (own !== -1 && own < highest) {
      error(
        'Fields',
        `${label} is set-by: ai with a ${SENSITIVITY_ORDER[highest]} input, ` +
          `so its sensitivity must be at least ${SENSITIVITY_ORDER[highest]}`,
        yf.file,
        line,
      );
    }
    const provider = textOf(providerNode);
    if (provider !== undefined) {
      providerUses.push({
        provider,
        from: fromYaml(yf, providerNode),
        file: yf.file,
        line: lineOf(yf, providerNode),
        sends,
      });
    }
  }

  const boundary = get(root, 'boundary');
  if (boundary !== undefined) {
    const boundaryKey = entriesOf(root).find((entry) => entry.key === 'boundary').keyNode;
    if (checkFields(yf, boundary, BOUNDARY, 'boundary', boundaryKey)) {
      entity.owns = itemsOf(get(boundary, 'owns'));
    }
  }

  for (const lifecycle of entriesOf(get(root, 'lifecycles'))) {
    const label = `lifecycle ${lifecycle.key}`;
    checkKebab(yf, lifecycle.key, lifecycle.keyNode, label);
    const record = {
      keyNode: lifecycle.keyNode,
      node: lifecycle.value,
      states: new Map(),
      finalStates: [],
      transitions: new Map(),
    };
    entity.lifecycles.set(lifecycle.key, record);
    if (!checkFields(yf, lifecycle.value, LIFECYCLE, label, lifecycle.keyNode)) continue;

    for (const state of entriesOf(get(lifecycle.value, 'states'))) {
      checkKebab(yf, state.key, state.keyNode, `state ${state.key} of ${label}`);
      record.states.set(state.key, state);
    }
    // A state is named by reference: states.<key> from inside the
    // lifecycle. A bare state name gets a hint.
    const statesPath = ['entities', entity.name, 'lifecycles', lifecycle.key, 'states'];
    const stateOf = (item) => {
      const state = keyUnder(yf, item, statesPath);
      return record.states.has(state) ? state : undefined;
    };
    const hint = (text) => (record.states.has(text) ? `; write states.${text}` : '');

    const [starts] = itemsOf(get(lifecycle.value, 'starts'));
    if (starts !== undefined && stateOf(starts) === undefined) {
      error(
        'Fields',
        `${label} starts in ${starts.value}, which isn't one of its states${hint(starts.value)}`,
        yf.file,
        lineOf(yf, starts.node),
      );
    }
    for (const item of itemsOf(get(lifecycle.value, 'final'))) {
      const state = stateOf(item);
      if (state === undefined) {
        error(
          'Fields',
          `${label} has final state ${item.value}, which isn't one of its states` +
            hint(item.value),
          yf.file,
          lineOf(yf, item.node),
        );
      } else {
        record.finalStates.push(state);
      }
    }
    recordServes(yf, get(lifecycle.value, 'serves'), lifecycle.keyNode, label, false);

    for (const transition of entriesOf(get(lifecycle.value, 'transitions'))) {
      const transitionLabel = `transition ${lifecycle.key}.${transition.key}`;
      checkKebab(yf, transition.key, transition.keyNode, transitionLabel);
      record.transitions.set(transition.key, transition);
      if (!checkFields(yf, transition.value, TRANSITION, transitionLabel, transition.keyNode)) {
        continue;
      }
      for (const item of itemsOf(get(transition.value, 'from'))) {
        if (stateOf(item) === undefined) {
          error(
            'Fields',
            `${transitionLabel} is from ${item.value}, which isn't a state${hint(item.value)}`,
            yf.file,
            lineOf(yf, item.node),
          );
        }
      }
      // The state the transition ends in, for the DESTRUCTIVE check.
      const [to] = itemsOf(get(transition.value, 'to'));
      transition.toState = to === undefined ? undefined : stateOf(to);
      if (to !== undefined && transition.toState === undefined) {
        error(
          'Fields',
          `${transitionLabel} goes to ${to.value}, which isn't a state${hint(to.value)}`,
          yf.file,
          lineOf(yf, to.node),
        );
      }
      recordServes(
        yf,
        get(transition.value, 'serves'),
        transition.keyNode,
        transitionLabel,
        true,
      );
    }
  }

  for (const rule of entriesOf(get(root, 'rules'))) {
    const label = `rule ${rule.key}`;
    checkKebab(yf, rule.key, rule.keyNode, label);
    entity.rules.set(rule.key, rule);
    if (checkFields(yf, rule.value, RULE, label, rule.keyNode)) {
      recordServes(yf, get(rule.value, 'serves'), rule.keyNode, label, true);
    }
  }

  for (const definition of entriesOf(get(root, 'definitions'))) {
    const label = `definition ${definition.key}`;
    checkKebab(yf, definition.key, definition.keyNode, label);
    entity.definitions.set(definition.key, definition);
    if (checkFields(yf, definition.value, DEFINITION, label, definition.keyNode)) {
      recordServes(yf, get(definition.value, 'serves'), definition.keyNode, label, true);
    }
  }

  const history = get(root, 'history');
  if (history !== undefined) {
    const historyKey = entriesOf(root).find((entry) => entry.key === 'history').keyNode;
    if (checkFields(yf, history, HISTORY, 'history', historyKey)) {
      if (
        get(history, 'erasure-properties') !== undefined &&
        textOf(get(history, 'erasure')) !== 'anonymize'
      ) {
        error(
          'Fields',
          "history has erasure-properties but its erasure isn't anonymize",
          yf.file,
          lineOf(yf, historyKey),
        );
      }
      // why explains a decision to keep history or a retention period,
      // so it needs one of them; changes: false is no such decision.
      if (
        get(history, 'why') !== undefined &&
        get(history, 'changes')?.value !== true &&
        get(history, 'retention') === undefined
      ) {
        error(
          'Fields',
          'history has why but neither changes: true nor retention',
          yf.file,
          lineOf(yf, historyKey),
        );
      }
    }
  }

  return entity;
}

function indexScalar(yf, expectedName) {
  const root = yf.doc.contents;
  const scalar = { name: expectedName, file: yf.file, yf, root, rules: new Map() };
  checkKebab(yf, expectedName, root, `scalar file name ${expectedName}`);
  if (!checkFields(yf, root, SCALAR_FILE, 'top level', root)) return scalar;

  checkFileName(yf, 'scalar', get(root, 'scalar'), expectedName);
  const format = get(root, 'format');
  if (format !== undefined) {
    checkFormatLink(yf.file, textOf(format), 'scalar', lineOf(yf, format));
  }

  const rules = get(root, 'rules');
  if (isMap(rules) && rules.items.length === 0) {
    error('Fields', 'rules must hold at least one rule', yf.file, lineOf(yf, rules));
  }

  for (const rule of entriesOf(rules)) {
    const label = `rule ${rule.key}`;
    checkKebab(yf, rule.key, rule.keyNode, label);
    scalar.rules.set(rule.key, rule);
    if (checkFields(yf, rule.value, SCALAR_RULE, label, rule.keyNode)) {
      recordServes(yf, get(rule.value, 'serves'), rule.keyNode, `scalar ${label}`, true);
    }
  }
  return scalar;
}

function indexValueType(yf, expectedName) {
  const root = yf.doc.contents;
  const valueType = {
    name: expectedName,
    file: yf.file,
    yf,
    root,
    parts: new Map(),
    rules: new Map(),
  };
  checkKebab(yf, expectedName, root, `value type file name ${expectedName}`);
  if (!checkFields(yf, root, VALUE_TYPE_FILE, 'top level', root)) return valueType;

  checkFileName(yf, 'value-type', get(root, 'value-type'), expectedName);
  const format = get(root, 'format');
  if (format !== undefined) {
    checkFormatLink(yf.file, textOf(format), 'value-type', lineOf(yf, format));
  }

  const properties = get(root, 'properties');
  if (isMap(properties) && properties.items.length === 0) {
    error('Fields', 'properties must hold at least one part', yf.file, lineOf(yf, properties));
  }
  for (const part of entriesOf(properties)) {
    const label = `part ${part.key}`;
    checkKebab(yf, part.key, part.keyNode, label);
    const record = {
      keyNode: part.keyNode,
      node: part.value,
      type: undefined,
      typeNode: undefined,
      required: PART.required.default,
    };
    valueType.parts.set(part.key, record);
    if (!checkFields(yf, part.value, PART, label, part.keyNode)) continue;
    record.typeNode = get(part.value, 'type');
    record.type = textOf(record.typeNode);
    record.required = get(part.value, 'required')?.value === true;
    const limits = get(part.value, 'limits');
    if (limits !== undefined) {
      checkFields(yf, limits, LIMITS, `${label}.limits`, part.keyNode);
    }
  }

  for (const rule of entriesOf(get(root, 'rules'))) {
    const label = `rule ${rule.key}`;
    checkKebab(yf, rule.key, rule.keyNode, label);
    valueType.rules.set(rule.key, rule);
    if (checkFields(yf, rule.value, SCALAR_RULE, label, rule.keyNode)) {
      recordServes(yf, get(rule.value, 'serves'), rule.keyNode, `value type ${label}`, true);
    }
  }
  return valueType;
}

// ---------------------------------------------------------------------
// References
// ---------------------------------------------------------------------

const resolver = createResolver();

// The spec folder checked and the package it belongs to, which is the
// folder holding it. Set in main before anything is resolved.
let specFolder = null;
let ownRoot = null;

const isOwn = (target) => pathKey(target.root) === pathKey(ownRoot);

// A file as findings cite it: relative to the spec folder checked.
const labelOf = (file) => path.relative(specFolder, file).split(path.sep).join('/');

// Where a reference is written, for the resolver.
const fromYaml = (yf, node) =>
  node?.range ? { file: yf.absolute, offset: node.range[0] } : { file: yf.absolute };

// Two references name the same thing when these are equal, however
// each was written.
const identityOf = (target) =>
  `${pathKey(target.root)}#${target.path ? target.path.join('.') : `${target.file}:${target.line}`}`;
const ownIdentity = (...parts) => `${pathKey(ownRoot)}#${parts.join('.')}`;

// The key a reference names when it names one directly under a mapping
// of this package, given as the mapping's full path; undefined when it
// names anything else, or nothing.
function keyUnder(yf, item, mappingPath) {
  const target = resolver.resolve(item.value, fromYaml(yf, item.node));
  if (!target.ok || !target.path || !isOwn(target)) return undefined;
  const under =
    target.path.length === mappingPath.length + 1 &&
    mappingPath.every((part, index) => target.path[index] === part);
  return under ? target.path[mappingPath.length] : undefined;
}

// The folders of this service's spec whose files the checker indexes,
// and how a path continues inside one of them.
const OWN_FOLDERS = {
  entities: [entities, resolveInEntity],
  scalars: [scalars, resolveInScalar],
  'value-types': [valueTypes, resolveInValueType],
};
const EXTERNAL_KINDS = {
  entities: 'external-entity',
  scalars: 'external-scalar',
  'value-types': 'external-value-type',
};

// Resolves a reference written at `from` and says what it names in the
// checker's terms: { kind, target, id, ... }, where target is what the
// resolver returned and id is equal for two references to one thing.
// When the reference names nothing usable, kind is null and message
// says why.
function resolveReference(reference, from) {
  const target = resolver.resolve(reference, from);
  if (!target.ok) return { kind: null, message: target.message };
  const named = describeTarget(target);
  return named.kind === null ? named : { ...named, target, id: identityOf(target) };
}

function describeTarget(target) {
  const leaf = { folder: 'folder', file: 'file', key: 'field' }[target.kind];
  if (!target.path) return { kind: leaf };
  const [folder, name, ...rest] = target.path;
  const isFile = target.kind === 'file';
  if (isOwn(target)) {
    const indexed = OWN_FOLDERS[folder];
    if (indexed && name !== undefined) {
      const [store, resolveIn] = indexed;
      const item = store.get(name);
      if (!item) {
        return {
          kind: null,
          message:
            `${folder}.${name} names a file the checker left out: ` +
            "an empty draft removes it, or it doesn't parse",
        };
      }
      return resolveIn(item, rest) ?? { kind: 'field' };
    }
    if (folder === SCHEMA_BASE && name !== undefined) return { kind: 'schema-item' };
  } else if (EXTERNAL_KINDS[folder] && name !== undefined) {
    return { kind: isFile && rest.length === 0 ? EXTERNAL_KINDS[folder] : 'external-item' };
  }
  if (folder === 'requirements' && isFile && target.file.endsWith('.feature')) {
    return { kind: 'requirement' };
  }
  // A slice holds its statements in one requirements.yaml, keyed by
  // group and then name, as the statement script prints them.
  if (
    folder === 'requirements' &&
    target.kind === 'key' &&
    path.basename(target.file, path.extname(target.file)).replace(/\.draft$/, '') === 'requirements' &&
    rest.length === 1
  ) {
    return { kind: 'requirement' };
  }
  if (folder === 'model-providers' && isFile && rest.length === 0) {
    return { kind: 'provider', name };
  }
  if (folder === 'solution-spec' && name === 'components' && rest.length === 1) {
    return { kind: 'component', key: rest[0] };
  }
  return { kind: leaf };
}

// What the rest of a path names inside a value type, an entity or a
// scalar the checker has indexed. The resolver has already found the
// key, so null means a key the format gives no name to.
function resolveInValueType(valueType, rest) {
  if (rest.length === 0) return { kind: 'value-type', valueType };
  const [section, key] = rest;
  if (rest.length === 1) {
    return VALUE_TYPE_SECTIONS.includes(section) ? { kind: 'section', valueType } : null;
  }
  if (rest.length !== 2) return null;
  if (section === 'properties' && valueType.parts.has(key)) {
    return { kind: 'part', valueType, key, part: valueType.parts.get(key) };
  }
  if (section === 'rules' && valueType.rules.has(key)) {
    return { kind: 'value-type-rule', valueType, key };
  }
  return null;
}

function resolveInEntity(entity, rest) {
  if (rest.length === 0) return { kind: 'entity', entity };
  const [section, key, sub, subKey] = rest;
  if (rest.length === 1) {
    if (!ENTITY_SECTIONS.includes(section)) return null;
    return { kind: section === 'identity' ? 'identity' : 'section', entity };
  }
  switch (section) {
    case 'properties': {
      const property = entity.properties.get(key);
      return rest.length === 2 && property ? { kind: 'property', entity, key, property } : null;
    }
    case 'lifecycles': {
      const lifecycle = entity.lifecycles.get(key);
      if (!lifecycle) return null;
      if (rest.length === 2) return { kind: 'lifecycle', entity, key, lifecycle };
      if (rest.length === 4 && sub === 'transitions' && lifecycle.transitions.has(subKey)) {
        return { kind: 'transition', entity, key: subKey, lifecycle };
      }
      if (rest.length === 4 && sub === 'states' && lifecycle.states.has(subKey)) {
        return { kind: 'state', entity, key: subKey, lifecycle };
      }
      return rest.length === 3 ? { kind: 'section', entity } : null;
    }
    case 'rules':
      return rest.length === 2 && entity.rules.has(key) ? { kind: 'rule', entity, key } : null;
    case 'definitions':
      return rest.length === 2 && entity.definitions.has(key)
        ? { kind: 'definition', entity, key }
        : null;
    default:
      return null;
  }
}

function resolveInScalar(scalar, rest) {
  if (rest.length === 0) return { kind: 'scalar', scalar };
  if (rest.length === 2 && rest[0] === 'rules' && scalar.rules.has(rest[1])) {
    return { kind: 'scalar-rule', scalar, key: rest[1] };
  }
  return rest.length === 1 ? { kind: 'section', scalar } : null;
}

// ---------------------------------------------------------------------
// Checks across the YAML files
// ---------------------------------------------------------------------

// What a `type:` names: { kind: 'built-in' } for a built-in type,
// otherwise what its reference resolves to.
function resolveType(yf, record) {
  if (BUILT_IN_TYPES.includes(record.type)) return { kind: 'built-in' };
  return resolveReference(record.type, fromYaml(yf, record.typeNode));
}

// A type written as a bare name that is one of this service's files
// is missing its folder; this says what to write.
function folderHint(type) {
  for (const [folder, [store]] of Object.entries(OWN_FOLDERS)) {
    if (store.has(type)) return `; write ${folder}.${type}`;
  }
  return '';
}

// The kinds of type that hold a value rather than a record or a state.
const VALUE_KINDS = [
  'built-in', 'scalar', 'value-type', 'external-scalar', 'external-value-type',
];

function checkTypes() {
  for (const entity of entities.values()) {
    for (const [key, property] of entity.properties) {
      if (property.type === undefined) continue;
      const where = `entities.${entity.name}.properties.${key}`;
      const what = `type ${property.type} of ${where}`;
      const resolved = resolveType(entity.yf, property);
      const typeLine = lineOf(entity.yf, property.typeNode);
      const line = lineOf(entity.yf, property.keyNode);
      const hint = folderHint(property.type);
      if (resolved.kind === null) {
        error(
          'References',
          `${what} doesn't resolve: ${resolved.message}${hint}`,
          entity.file,
          typeLine,
        );
        continue;
      }
      if (resolved.kind === 'lifecycle' && resolved.entity !== entity) {
        error(
          'Fields',
          `${what} is a lifecycle of ${resolved.entity.name}; ` +
            'a property holds a lifecycle of its own entity',
          entity.file,
          typeLine,
        );
        continue;
      }
      if (resolved.kind === 'external-entity') {
        error(
          'Fields',
          `${what} is an entity of another package; a link to one isn't in this version`,
          entity.file,
          typeLine,
        );
        continue;
      }
      if (![...VALUE_KINDS, 'lifecycle', 'entity'].includes(resolved.kind)) {
        error(
          'References',
          `${what} is ${KIND_WORDS[resolved.kind]}, not a type${hint}`,
          entity.file,
          typeLine,
        );
        continue;
      }
      // Kept for the schema checks: a lifecycle-typed property is set
      // by the service.
      property.typeKind = resolved.kind;
      if (resolved.kind === 'lifecycle') {
        for (const field of NOT_ON_LIFECYCLE_PROPERTY) {
          if (get(property.node, field) !== undefined) {
            error(
              'Fields',
              `property ${key} is lifecycle-typed and must not declare ${field}`,
              entity.file,
              line,
            );
          }
        }
      }
    }
  }

  // A part holds a value, never a record: no links, no lifecycles, and
  // no one-of, since a part has no values list to mirror.
  for (const valueType of valueTypes.values()) {
    for (const [key, part] of valueType.parts) {
      if (part.type === undefined) continue;
      const what = `type ${part.type} of value-types.${valueType.name}.properties.${key}`;
      const line = lineOf(valueType.yf, part.typeNode);
      const resolved = resolveType(valueType.yf, part);
      const hint = folderHint(part.type);
      let problem = null;
      if (resolved.kind === null) {
        error(
          'References',
          `${what} doesn't resolve: ${resolved.message}${hint}`,
          valueType.file,
          line,
        );
      } else if (['entity', 'external-entity'].includes(resolved.kind)) {
        problem = `${what} is an entity; a part is never a link`;
      } else if (resolved.kind === 'lifecycle') {
        problem = `${what} is a lifecycle, which a part never holds`;
      } else if (part.type === 'one-of') {
        problem = `${what} needs values, which a part can't have; use a scalar`;
      } else if (!VALUE_KINDS.includes(resolved.kind)) {
        error(
          'References',
          `${what} is ${KIND_WORDS[resolved.kind]}, not a type${hint}`,
          valueType.file,
          line,
        );
      }
      if (problem) error('Fields', problem, valueType.file, line);
    }
  }
}

// Every {reference} inside a string value must resolve. The raw source
// of the scalar is scanned, so a folded block reports the right line
// and the reference resolves from where it is written. An entity's label
// is left to checkLabels, as a reference there can have a format in it.
function checkBraces(yf) {
  const label = get(yf.doc.contents, 'label');
  visitYaml(yf.doc, {
    Scalar(key, node) {
      if (node === label || typeof node.value !== 'string' || !node.range) return;
      const raw = yf.text.slice(node.range[0], node.range[1]);
      for (const match of raw.matchAll(/\{([^{}]+)\}/g)) {
        const offset = node.range[0] + match.index + 1;
        const resolved = resolveReference(match[1], { file: yf.absolute, offset });
        if (resolved.kind === null) {
          error(
            'References',
            `{${match[1]}} doesn't resolve: ${resolved.message}`,
            yf.file,
            yf.lineCounter.linePos(offset).line,
          );
        }
      }
    },
  });
}

// A label is text and references to the entity's own properties, and
// nothing else, each written {properties.<key>} so whatever fills the
// label needs no resolver, with a format after it at most. Whether the schema returns the properties
// is checked with the schema.
function checkLabels() {
  for (const entity of entities.values()) {
    const { yf } = entity;
    const node = get(entity.root, 'label');
    if (!isFilledScalar(node)) continue;
    const at = `label of ${entity.name}`;
    // The parsed value is what a consumer reads: a brace written as an
    // escape is a brace.
    const value = String(node.value);
    const line = lineOf(yf, node);
    const written = [...value.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1]);
    if (/[{}]/.test(value.replace(/\{[^{}]*\}/g, ''))) {
      error('Labels', `${at} has a brace that isn't part of a reference`, yf.file, line);
    }
    if (written.length === 0) {
      error('Labels', `${at} holds none of its properties`, yf.file, line);
    }
    for (const reference of written) {
      const comma = reference.indexOf(',');
      const key = /^properties\.([^.\s]+)$/.exec(comma === -1 ? reference : reference.slice(0, comma))?.[1];
      const property = entity.properties.get(key);
      const wrong = property && comma !== -1 && labelFormatProblem(reference.slice(comma + 1), property.type);
      if (!property) {
        error(
          'Labels',
          `${at} holds {${reference}}; a label holds only {properties.<key>}, with or without a format, ` +
            `for a property of ${entity.name}`,
          yf.file,
          line,
        );
      } else if (sensitivityOf(property) === 'secret') {
        error('Labels', `${at} holds {${reference}}, which is secret and never returned`, yf.file, line);
      } else if (wrong) {
        error('Labels', `${at} holds {${reference}}, but ${wrong}`, yf.file, line);
      } else {
        entity.labelProperties.set(key, { line });
      }
    }
  }

  // A link in a label reads as the linked record's label, so following
  // them never comes back to where it started.
  const linked = (entity) =>
    [...entity.labelProperties.keys()].flatMap((key) => {
      const property = entity.properties.get(key);
      return property.typeKind === 'entity' ? [resolveType(entity.yf, property).entity] : [];
    });
  for (const entity of entities.values()) {
    const seen = new Set();
    const queue = linked(entity);
    while (queue.length > 0) {
      const next = queue.shift();
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(...linked(next));
    }
    if (entity.labelProperties.size === 0) continue;
    const line = lineOf(entity.yf, get(entity.root, 'label'));
    if (seen.has(entity)) {
      error(
        'Labels',
        `label of ${entity.name} leads back to itself through the links in it`,
        entity.file,
        line,
      );
    }
    // The label is as strict as the strictest property that can show in
    // it, its own or a linked label's, and as untrusted as any of them.
    const shown = [entity, ...seen].flatMap((from) =>
      [...from.labelProperties.keys()].map((key) => from.properties.get(key)),
    );
    const level = Math.max(0, ...shown.map((p) => SENSITIVITY_ORDER.indexOf(sensitivityOf(p))));
    const untrusted = shown.some((p) => get(p.node, 'untrusted')?.value === true);
    note(
      'Labels',
      `label of ${entity.name} has sensitivity ${SENSITIVITY_ORDER[level]}` +
        ` and is ${untrusted ? 'untrusted' : 'not untrusted'}`,
      entity.file,
      line,
    );
  }
}

// The entity a belongs-to or an owns item names, or null after
// reporting why it names none. `what` leads up to the reference, as
// in "booking belongs to".
function entityNamed(yf, text, node, what) {
  const resolved = resolveReference(text, fromYaml(yf, node));
  if (resolved.kind === 'entity') return resolved.entity;
  const why =
    resolved.kind === null
      ? `doesn't resolve: ${resolved.message}`
      : `is ${KIND_WORDS[resolved.kind]}, not an entity of this service`;
  const hint = entities.has(text) ? `; write entities.${text}` : '';
  error('Names', `${what} ${text}, which ${why}${hint}`, yf.file, lineOf(yf, node));
  return null;
}

function checkBoundaries() {
  // Resolved first, so each side can be compared with the other.
  for (const entity of entities.values()) {
    entity.parent = BELONGS_TO_WORDS.includes(entity.belongsTo)
      ? null
      : entityNamed(
          entity.yf,
          entity.belongsTo,
          entity.belongsToNode,
          `${entity.name} belongs to`,
        );
    entity.ownsEntities = entity.owns.map((item) => ({
      item,
      part: entityNamed(entity.yf, item.value, item.node, `${entity.name}.boundary.owns lists`),
    }));
  }
  for (const entity of entities.values()) {
    const parent = entity.parent;
    if (parent && !parent.ownsEntities.some((owned) => owned.part === entity)) {
      error(
        'Names',
        `${entity.name} belongs to ${parent.name} but ${parent.name}.boundary.owns doesn't list it`,
        entity.file,
        lineOf(entity.yf, entity.belongsToNode),
      );
    }
    for (const { item, part } of entity.ownsEntities) {
      if (part && part.parent !== entity) {
        error(
          'Names',
          `${entity.name}.boundary.owns lists ${item.value} but its belongs-to is ${part.belongsTo}`,
          entity.file,
          lineOf(entity.yf, item.node),
        );
      }
    }
  }
}

// The built-in a property's type comes down to, or undefined when it
// isn't a built-in or a scalar of this service.
function baseTypeOf(yf, property) {
  if (BUILT_IN_TYPES.includes(property.type)) return property.type;
  const resolved = property.type === undefined ? null : resolveType(yf, property);
  if (resolved?.kind !== 'scalar') return undefined;
  return textOf(get(resolved.scalar.root, 'base'));
}

// What a shared entity's rules, definitions and calculated values are
// about is shared too: a caller in one tenant can't see the others'
// records, so "no booking of it" would mean something else to each.
function checkSharedText(entity) {
  const { yf, root } = entity;
  const parts = [get(root, 'rules'), get(root, 'definitions')];
  for (const property of entity.properties.values()) {
    if (isMap(property.node)) parts.push(get(property.node, 'calculated'));
  }
  const seen = new Set();
  for (const part of parts.filter(Boolean)) {
    visitYaml(part, {
      Scalar(key, node) {
        if (typeof node.value !== 'string' || !node.range) return;
        const raw = yf.text.slice(node.range[0], node.range[1]);
        for (const match of raw.matchAll(/\{([^{}]+)\}/g)) {
          const offset = node.range[0] + match.index + 1;
          const about = resolveReference(match[1], { file: yf.absolute, offset }).entity;
          if (!about || about.belongsTo === SHARED) continue;
          const line = yf.lineCounter.linePos(offset).line;
          if (seen.has(`${about.name}:${line}`)) continue;
          seen.add(`${about.name}:${line}`);
          error(
            'Shared',
            `${entity.name} is shared but its text here is about ${about.name}, which isn't; no caller sees every tenant's`,
            yf.file,
            line,
          );
        }
      },
    });
  }
}

// A shared entity's records are in no tenant: they hold nothing of a
// tenant's, are neither whole nor part, and only a caller writes them.
function checkShared() {
  for (const entity of entities.values()) {
    if (entity.parent?.belongsTo === SHARED) {
      error(
        'Shared',
        `${entity.name} belongs to ${entity.parent.name}, which every tenant shares; a shared entity has no parts`,
        entity.file,
        lineOf(entity.yf, entity.belongsToNode),
      );
    }
    if (entity.belongsTo !== SHARED) continue;
    const boundary = entriesOf(entity.root).find(({ key }) => key === 'boundary');
    if (boundary) {
      error('Shared', `${entity.name} has a boundary; a shared entity has no parts`, entity.file, lineOf(entity.yf, boundary.keyNode));
    }
    checkSharedText(entity);
    for (const [key, property] of entity.properties) {
      const where = `entities.${entity.name}.properties.${key}`;
      const line = lineOf(entity.yf, property.keyNode);
      if (property.typeKind === 'entity') {
        const target = resolveType(entity.yf, property).entity;
        if (target.belongsTo !== SHARED) {
          error(
            'Shared',
            `${where} links to ${target.name}, which isn't shared; a shared record links only to shared ones`,
            entity.file,
            line,
          );
        }
      }
      // A secret is never returned, so nobody reads it.
      if (!['none', 'secret'].includes(property.sensitivity)) {
        note('Shared', `${where} is ${property.sensitivity} and every tenant reads it`, entity.file, line);
      }
      // Whoever gave the text may be in another tenant than its reader.
      if (
        entity.writtenBy.add === 'everyone' &&
        ['short-text', 'long-text'].includes(baseTypeOf(entity.yf, property)) &&
        property.setBy === 'user' &&
        get(property.node, 'untrusted')?.value !== true
      ) {
        note('Shared', `${where} is text anyone may add and isn't marked untrusted`, entity.file, line);
      }
    }
    for (const [lifecycleKey, lifecycle] of entity.lifecycles) {
      for (const [key, transition] of lifecycle.transitions) {
        if (get(transition.value, 'after') === undefined) continue;
        error(
          'Shared',
          `transition ${lifecycleKey}.${key} of ${entity.name} happens on its own, but a shared record changes only for a caller with a role`,
          entity.file,
          lineOf(entity.yf, transition.keyNode),
        );
      }
    }
  }
}

// Every serves item names a requirement. The ones that do are kept
// for the coverage check.
function checkServes() {
  for (const site of servesSites) {
    const resolved = resolveReference(site.text, site.from);
    if (resolved.kind === 'requirement') {
      servesEntries.push({ text: site.text, id: resolved.id, file: site.file, line: site.line });
    } else if (resolved.kind === null) {
      error(
        'References',
        `serves ${site.text} doesn't resolve: ${resolved.message}`,
        site.file,
        site.line,
      );
    } else {
      error(
        'References',
        `serves ${site.text} is ${KIND_WORDS[resolved.kind]}, not a requirement`,
        site.file,
        site.line,
      );
    }
  }
}

// One namespace: the GraphQL type names generated from entities,
// scalars, value types, one-of properties and lifecycles clash with
// nothing, including the reserved names. Returns the generated Page
// and Input type names so the schema side can tell them from stray
// ones.
function checkNames() {
  const generated = [];
  for (const entity of entities.values()) {
    const typeName = pascal(entity.name);
    generated.push({
      name: typeName,
      from: `entity ${entity.name}`,
      file: entity.file,
      line: 1,
    });
    generated.push({
      name: `${typeName}Page`,
      from: `the page type of ${entity.name}`,
      file: entity.file,
      line: 1,
      suffixed: true,
    });
    for (const [key, property] of entity.properties) {
      if (property.type !== 'one-of') continue;
      generated.push({
        name: typeName + pascal(key),
        from: `one-of property ${entity.name}.${key}`,
        file: entity.file,
        line: lineOf(entity.yf, property.keyNode),
      });
    }
    for (const [key, lifecycle] of entity.lifecycles) {
      generated.push({
        name: typeName + pascal(key),
        from: `lifecycle ${entity.name}.${key}`,
        file: entity.file,
        line: lineOf(entity.yf, lifecycle.keyNode),
      });
    }
  }
  for (const scalar of scalars.values()) {
    generated.push({
      name: pascal(scalar.name),
      from: `scalar ${scalar.name}`,
      file: scalar.file,
      line: 1,
    });
  }
  for (const valueType of valueTypes.values()) {
    const typeName = pascal(valueType.name);
    generated.push({
      name: typeName,
      from: `value type ${valueType.name}`,
      file: valueType.file,
      line: 1,
    });
    generated.push({
      name: `${typeName}Input`,
      from: `the input type of ${valueType.name}`,
      file: valueType.file,
      line: 1,
      suffixed: true,
    });
  }

  const seen = new Map();
  for (const item of generated) {
    if (!item.suffixed) {
      if (RESERVED_NAMES.includes(item.name)) {
        error(
          'Names',
          `${item.from} would produce the reserved GraphQL name ${item.name}`,
          item.file,
          item.line,
        );
        continue;
      }
      if (RESERVED_SUFFIXES.some((suffix) => item.name.endsWith(suffix))) {
        error(
          'Names',
          `${item.from} would produce ${item.name}; names ending in ` +
            `${RESERVED_SUFFIXES.join(', ')} are kept for generated types`,
          item.file,
          item.line,
        );
        continue;
      }
    }
    const other = seen.get(item.name);
    if (other) {
      error(
        'Names',
        `${item.from} and ${other.from} both produce the GraphQL name ${item.name}`,
        item.file,
        item.line,
      );
    } else {
      seen.set(item.name, item);
    }
  }
  const suffixed = generated.filter((item) => item.suffixed).map((item) => item.name);
  return {
    pageNames: new Set(suffixed.filter((name) => name.endsWith('Page'))),
    inputNames: new Set(suffixed.filter((name) => name.endsWith('Input'))),
  };
}

// ---------------------------------------------------------------------
// GraphQL
// ---------------------------------------------------------------------

const SCHEMA_EXTENSION = '.graphql';
const SCHEMA_BASE = 'schema';
const FRAMEWORK_FILE = 'framework.graphql';

// The schema file checked: schema.graphql, or schema.draft.graphql
// when that exists. Set in main before the schema is read.
let schemaFile = `${SCHEMA_BASE}${SCHEMA_EXTENSION}`;

// [file, line] of an AST node: its name where it has one, so a field
// with a description is reported where it's declared.
function locOf(node) {
  const target = node?.name?.loc ? node.name : node;
  if (!target || !target.loc) return [schemaFile, 1];
  return [target.loc.source.name, getLocation(target.loc.source, target.loc.start).line];
}

const inApp = (node) => node?.loc?.source?.name === schemaFile;

const directiveNode = (node, name) =>
  node?.directives?.find((directive) => directive.name.value === name);

function reportGraphqlError(graphqlError, fallbackFile) {
  const file = graphqlError.source?.name ?? fallbackFile;
  const line = graphqlError.locations?.[0]?.line ?? 1;
  error('Valid GraphQL', graphqlError.message, file, line);
}

// Every AST node that can carry directives, in document order.
function* nodesWithDirectives(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) yield* nodesWithDirectives(item);
    return;
  }
  if (Array.isArray(node.directives)) yield node;
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'loc' && value && typeof value === 'object') yield* nodesWithDirectives(value);
  }
}

// Returns true when the schema built, so coverage can trust the serves
// keys collected from it.
function checkGraphql(specDir, referenceBytes, { pageNames, inputNames }) {
  const schemaText = readText(path.join(specDir, schemaFile), schemaFile);
  const frameworkBytes = readBytes(path.join(specDir, FRAMEWORK_FILE), FRAMEWORK_FILE);

  // The framework file is copied as is, never drafted.
  const frameworkDraft = `framework${DRAFT}${SCHEMA_EXTENSION}`;
  if (fs.existsSync(path.join(specDir, frameworkDraft))) {
    error(
      'Framework copy',
      `${frameworkDraft} isn't allowed; ${FRAMEWORK_FILE} is copied from the skill, never drafted`,
      frameworkDraft,
      1,
    );
  }

  // The copy must say what the reference says. A checkout may have
  // given it CRLF line endings or an editor a byte-order mark; neither
  // changes the declarations.
  const normalize = (bytes) => withoutByteOrderMark(bytes.toString('utf8')).replace(/\r\n/g, '\n');
  const frameworkText = normalize(frameworkBytes);
  if (frameworkText !== normalize(referenceBytes)) {
    error(
      'Framework copy',
      `${FRAMEWORK_FILE} doesn't match the skill's references/framework-declarations.graphql ` +
        '(line endings and a byte-order mark aside)',
      FRAMEWORK_FILE,
      1,
    );
  }

  const firstLine = schemaText.split(/\r?\n/, 1)[0];
  const formatLine = /^# format: (\S+)$/.exec(firstLine);
  if (!formatLine) {
    error(
      'Format links',
      'line 1 must be `# format: <operation-spec-format url>`',
      schemaFile,
      1,
    );
  } else {
    checkFormatLink(schemaFile, formatLine[1], 'schema', 1);
  }

  checkWidth(schemaFile, schemaText);

  const documents = [];
  const sources = [
    [FRAMEWORK_FILE, frameworkText],
    [schemaFile, schemaText],
  ];
  for (const [name, text] of sources) {
    try {
      documents.push(parse(new Source(text, name)));
    } catch (cause) {
      reportGraphqlError(cause, name);
    }
  }
  if (documents.length < sources.length) return false;

  const ast = concatAST(documents);
  const sdlErrors = validateSDL(ast);
  for (const sdlError of sdlErrors) reportGraphqlError(sdlError, schemaFile);
  if (sdlErrors.length > 0) return false;

  let schema;
  try {
    schema = buildASTSchema(ast, { assumeValidSDL: true });
    builtSchema = schema;
  } catch (cause) {
    error('Valid GraphQL', cause.message, schemaFile, 1);
    return false;
  }
  for (const validationError of validateSchema(schema)) {
    reportGraphqlError(validationError, schemaFile);
  }

  // Coerced directive arguments, or undefined when the directive isn't
  // there. A value GraphQL can't coerce (an unknown Role or Effect
  // value, a list where a string belongs) is reported here.
  function directiveValues(name, node) {
    const directive = directiveNode(node, name);
    if (!directive) return undefined;
    try {
      return getDirectiveValues(schema.getDirective(name), node);
    } catch (cause) {
      const [file, line] = locOf(directive);
      error('Valid GraphQL', cause.message, file, line);
      return undefined;
    }
  }

  const appDocument = documents[sources.findIndex(([name]) => name === schemaFile)];

  // The value nodes of one directive argument, so each finding can
  // point at its own item: a list's items, or the bare value itself.
  const itemNodesOf = (directive, name) => {
    const argument = (directive.arguments ?? []).find((arg) => arg.name.value === name);
    if (!argument) return [];
    return argument.value.kind === Kind.LIST ? argument.value.values : [argument.value];
  };

  // The items of one list argument, each once: a repeat is reported at
  // its own line and dropped, so it counts for nothing after.
  const distinctItemsOf = (directive, name, directiveName) => {
    const seen = new Set();
    const items = [];
    for (const item of itemNodesOf(directive, name)) {
      const value = String(item.value);
      if (seen.has(value)) {
        error(
          'References',
          `@${directiveName} ${name} lists ${value} more than once`,
          ...locOf(item),
        );
        continue;
      }
      seen.add(value);
      items.push(item);
    }
    return items;
  };

  // A reference in the schema resolves from where it is written, like
  // any other. The schema has no keys around it, so in practice each
  // is a full path.
  const schemaAbsolute = path.join(specDir, schemaFile);
  const fromSchema = (node) =>
    node?.loc ? { file: schemaAbsolute, offset: node.loc.start } : { file: schemaAbsolute };
  const resolveSpecPath = (target, label, node) => {
    const resolved = resolveReference(target, fromSchema(node));
    if (resolved.kind === null) {
      error('References', `${label} ${target} doesn't resolve: ${resolved.message}`, ...locOf(node));
      return null;
    }
    return resolved;
  };
  // The same, saying nothing: for a path already reported where it is
  // written.
  const resolveQuietly = (target, node) => {
    const resolved = resolveReference(target, fromSchema(node));
    return resolved.kind === null ? null : resolved;
  };
  const fullPathOf = (resolved) => resolved.target.path.join('.');

  // Every list-typed directive argument is written as a list literal,
  // even with one item. @calls(sends:) is a non-null list, so the
  // wrapper is taken off before asking.
  const checkListLiterals = (directive) => {
    const definition = schema.getDirective(directive.name.value);
    for (const argument of directive.arguments ?? []) {
      const argumentDefinition = definition?.args.find((arg) => arg.name === argument.name.value);
      if (
        argumentDefinition &&
        isListType(getNullableType(argumentDefinition.type)) &&
        argument.value.kind !== Kind.LIST
      ) {
        error(
          'Operations',
          `@${directive.name.value} ${argument.name.value} must be written as a list literal`,
          ...locOf(argument),
        );
      }
    }
  };

  // References: every @spec path, in every argument, resolves to the
  // right kind of thing. Also the list-literal rule and serves keys.
  for (const node of nodesWithDirectives(appDocument.definitions)) {
    const calls = directiveNode(node, 'calls');
    if (calls) checkListLiterals(calls);
    const spec = directiveNode(node, 'spec');
    if (!spec) continue;
    checkListLiterals(spec);
    const values = directiveValues('spec', node);
    if (!values) continue;
    if (values.path !== undefined) {
      const [pathNode] = itemNodesOf(spec, 'path');
      resolveSpecPath(values.path, '@spec path', pathNode ?? spec);
    }
    for (const [argument, kinds] of Object.entries(SPEC_TARGETS)) {
      for (const item of distinctItemsOf(spec, argument, 'spec')) {
        const target = String(item.value);
        const [file, line] = locOf(item);
        const resolved = resolveSpecPath(target, `@spec ${argument} path`, item);
        if (resolved && !kinds.includes(resolved.kind)) {
          error(
            'References',
            `@spec ${argument} path ${target} is ${KIND_WORDS[resolved.kind]}, ` +
              `not ${kindWords(kinds)}`,
            file,
            line,
          );
        }
      }
    }
    for (const item of distinctItemsOf(spec, 'serves', 'spec')) {
      const text = String(item.value);
      const [file, line] = locOf(item);
      const resolved = resolveSpecPath(text, '@spec serves', item);
      if (!resolved) continue;
      if (resolved.kind !== 'requirement') {
        error(
          'References',
          `@spec serves ${text} is ${KIND_WORDS[resolved.kind]}, not a requirement`,
          file,
          line,
        );
        continue;
      }
      servesEntries.push({ text, id: resolved.id, file, line });
    }
  }

  // @calls: the operation sends these properties' values to a model
  // provider. Each is a full property path; a secret never goes.
  const checkCalls = (node, what) => {
    const calls = directiveNode(node, 'calls');
    const values = calls ? directiveValues('calls', node) : undefined;
    if (!values) return;
    const sends = [];
    for (const item of distinctItemsOf(calls, 'sends', 'calls')) {
      const target = String(item.value);
      const [file, line] = locOf(item);
      const resolved = resolveSpecPath(target, '@calls sends path', item);
      if (!resolved) continue;
      if (resolved.kind !== 'property') {
        error(
          'References',
          `@calls sends path ${target} is ${KIND_WORDS[resolved.kind]}, not a property`,
          file,
          line,
        );
        continue;
      }
      const level = sensitivityOf(resolved.property);
      if (level === 'secret') {
        error(
          'Operations',
          `${what} sends ${target}, which is secret and can never be sent to a model`,
          file,
          line,
        );
        continue;
      }
      sends.push({ path: fullPathOf(resolved), level, file, line });
    }
    const [file, line] = locOf(calls);
    const [providerNode] = itemNodesOf(calls, 'provider');
    providerUses.push({
      provider: values.provider,
      from: fromSchema(providerNode ?? calls),
      file,
      line,
      sends,
    });
  };

  // Transitions and the mutations that perform them: a transition with
  // `after` happens on its own; every other one is performed by exactly
  // one mutation. Counted by what each path resolves to, so a wrong
  // path counts for none.
  const performed = new Map();
  const finalStateOf = (resolved) => {
    if (resolved?.kind !== 'transition') return undefined;
    const to = resolved.lifecycle.transitions.get(resolved.key).toState;
    return resolved.lifecycle.finalStates.includes(to) ? to : undefined;
  };

  const appTypes = Object.values(schema.getTypeMap()).filter((type) => inApp(type.astNode));

  // Operations: every root field has what the format asks of it, and
  // no input maps to a property the service sets itself.
  const rootFieldNames = new Set();
  const roots = [
    [schema.getQueryType(), false],
    [schema.getMutationType(), true],
  ];
  for (const [root, isMutation] of roots) {
    if (!root) continue;
    for (const field of Object.values(root.getFields())) {
      rootFieldNames.add(field.name);
      const node = field.astNode;
      const [file, line] = locOf(node);
      const what = `${root.name}.${field.name}`;

      if (!field.description || !field.description.trim()) {
        error('Operations', `${what} has no description`, file, line);
      }

      const allow = directiveValues('allow', node);
      if (!directiveNode(node, 'allow')) {
        error('Operations', `${what} has no @allow`, file, line);
      } else if (allow && allow.roles.length === 0) {
        error('Valid GraphQL', `${what} has an empty @allow roles list`, file, line);
      }

      const spec = directiveValues('spec', node);
      if (!directiveNode(node, 'spec')) {
        error('Operations', `${what} has no @spec`, file, line);
      } else if (spec && !(spec.serves && spec.serves.length > 0)) {
        unserved('Operations', `${what} has a @spec without serves`, file, line);
      }

      const effect = directiveNode(node, 'effect');
      const effectValues = effect ? directiveValues('effect', node) : undefined;
      if (isMutation && !effect) {
        error('Operations', `${what} is a mutation without @effect`, file, line);
      }
      if (!isMutation && effect) {
        error('Operations', `${what} is a query and carries @effect`, ...locOf(effect));
      }

      // A query reads: it describes no write.
      if (!isMutation && spec) {
        const specNode = directiveNode(node, 'spec');
        for (const argument of WRITE_ARGUMENTS) {
          if (spec[argument] === undefined) continue;
          const argumentNode = specNode.arguments.find((arg) => arg.name.value === argument);
          error(
            'Operations',
            `${what} is a query and carries @spec ${argument}`,
            ...locOf(argumentNode ?? specNode),
          );
        }
      }

      checkCalls(node, what);

      // DESTRUCTIVE: the mutation deletes a record or moves one into a
      // final state. A mutation whose @effect is missing or didn't
      // coerce was reported above. A transition listed twice in one
      // mutation was reported at its line and counts once here.
      if (isMutation && spec) {
        const performedHere = new Set();
        for (const transitionPath of spec.performs ?? []) {
          const resolved = resolveQuietly(transitionPath, node);
          if (resolved) performedHere.add(resolved.id);
        }
        for (const id of performedHere) performed.set(id, (performed.get(id) ?? 0) + 1);
        if (effectValues && effectValues.kind !== 'DESTRUCTIVE') {
          for (const entityPath of spec.removes ?? []) {
            error(
              'Operations',
              `${what} removes ${entityPath} but isn't DESTRUCTIVE`,
              file,
              line,
            );
          }
          for (const transitionPath of spec.performs ?? []) {
            const finalState = finalStateOf(resolveQuietly(transitionPath, node));
            if (finalState !== undefined) {
              error(
                'Operations',
                `${what} moves a record into final state ${finalState} ` +
                  `(${transitionPath}) but isn't DESTRUCTIVE`,
                file,
                line,
              );
            }
          }
        }
      }

      if (spec && isMutation && allow) checkSharedWrites(node, field, spec, allow.roles, what);
      if (spec) checkInputs(field, spec, what);
      if (spec && isMutation) checkInputsOfRecord(field, spec, what);
    }
  }

  for (const entity of entities.values()) {
    for (const [lifecycleKey, lifecycle] of entity.lifecycles) {
      for (const [transitionKey, transition] of lifecycle.transitions) {
        if (get(transition.value, 'after') !== undefined) continue;
        const parts =
          ['entities', entity.name, 'lifecycles', lifecycleKey, 'transitions', transitionKey];
        const transitionPath = parts.join('.');
        const count = performed.get(ownIdentity(...parts)) ?? 0;
        if (count !== 1) {
          error(
            'Operations',
            count === 0
              ? `no mutation performs ${transitionPath}`
              : `${count} mutations perform ${transitionPath}`,
            entity.file,
            lineOf(entity.yf, transition.keyNode),
          );
        }
      }
    }
  }

  // The roles a shared entity's written-by names are the schema's own.
  const roleType = schema.getType('Role');
  const roleNames = new Set(isEnumType(roleType) ? roleType.getValues().map(({ name }) => name) : []);
  for (const entity of entities.values()) {
    for (const [write, who] of Object.entries(entity.writtenBy)) {
      if (!Array.isArray(who)) continue;
      for (const { value, node } of who) {
        if (roleNames.has(value)) {
          // Running one tenant is no reason to write what they all read.
          if (/(^|_)(OWNER|ADMIN|ADMINISTRATOR)S?(_|$)/i.test(value)) {
            note(
              'Shared',
              `written-by.${write} of ${entity.name} names ${value}: check by hand that a requirement or the person names it, because one tenant's then writes for all`,
              entity.file,
              lineOf(entity.yf, node),
            );
          }
          continue;
        }
        error(
          'Shared',
          `written-by.${write} of ${entity.name} names ${value}, which isn't a value of Role`,
          entity.file,
          lineOf(entity.yf, node),
        );
      }
    }
  }

  // The database refuses a write to a shared entity by a role its
  // written-by leaves out, so no mutation that does it allows one.
  function checkSharedWrites(node, field, spec, roles, what) {
    const entitiesOf = (targets) =>
      new Set((targets ?? []).map((target) => resolveQuietly(target, node)?.entity));
    const created = entitiesOf(spec.creates);
    const changed = entitiesOf([...(spec.performs ?? []), ...(spec.changes ?? [])]);
    for (const entity of editedBy(field)) if (!created.has(entity)) changed.add(entity);
    const writes = [['add', created], ['change', changed], ['remove', entitiesOf(spec.removes)]];
    for (const [write, written] of writes) {
      for (const entity of written) {
        const who = entity?.writtenBy[write];
        if (who === undefined || who === 'everyone') continue;
        const may = who === 'nobody' ? [] : who.map(({ value }) => value);
        const refused = roles.filter((role) => !may.includes(role));
        if (refused.length === 0) continue;
        error(
          'Shared',
          `${what} allows ${refused.join(', ')}, but written-by.${write} of ${entity.name} is ${may.join(', ') || 'nobody'}`,
          ...locOf(directiveNode(node, 'allow')),
        );
      }
    }
  }

  // The entities a mutation takes a new value for, whatever its @spec
  // says it changes: it takes a record's ID, and an input that names one
  // of that entity's properties in its own @spec(path:).
  function editedBy(field) {
    const properties = new Set();
    const named = new Set();
    let plainId = false;
    const visited = new Set();
    const collect = (name, node, type) => {
      const path = directiveValues('spec', node)?.path;
      const resolved = path === undefined ? null : resolveQuietly(path, node);
      const base = getNamedType(type);
      if (resolved?.kind === 'property') properties.add(resolved.entity);
      if (base.name === 'ID') {
        if (resolved?.kind === 'entity') named.add(resolved.entity);
        else if (path === undefined && ['id', 'ids'].includes(name)) plainId = true;
      }
      if (path !== undefined || !isInputObjectType(base) || visited.has(base)) return;
      visited.add(base);
      for (const inner of Object.values(base.getFields())) collect(inner.name, inner.astNode, inner.type);
    };
    for (const argument of field.args) collect(argument.name, argument.astNode, argument.type);
    return [...properties].filter((entity) => named.has(entity) || (plainId && named.size === 0));
  }

  // An argument or input field maps to a property through its own
  // @spec(path:), or by name against an entity the operation creates
  // or changes. A property set by the system or calculated, or one
  // holding a lifecycle (set by the service), can't be an input.
  function checkInputs(field, spec, what) {
    // The entities the operation writes: each one it creates, and the
    // entity of each property it changes.
    const written = new Set();
    for (const target of [...(spec.creates ?? []), ...(spec.changes ?? [])]) {
      const resolved = resolveQuietly(target, field.astNode);
      if (['entity', 'property'].includes(resolved?.kind)) written.add(resolved.entity);
    }
    const visited = new Set();

    const propertyFor = (name, node) => {
      const own = directiveValues('spec', node);
      if (own?.path !== undefined) {
        const resolved = resolveQuietly(own.path, node);
        return resolved?.kind === 'property' ? resolved : null;
      }
      for (const entity of written) {
        for (const [key, property] of entity.properties) {
          if (key === name || camel(key) === name) return { entity, key, property };
        }
      }
      return null;
    };

    const checkOne = (name, node, type, label) => {
      const found = propertyFor(name, node);
      let reason = null;
      if (found && ['system', 'calculated'].includes(found.property.setBy)) {
        reason = `set-by: ${found.property.setBy}`;
      } else if (found && found.property.typeKind === 'lifecycle') {
        reason = 'lifecycle-typed';
      }
      if (reason) {
        const [file, line] = locOf(node);
        error(
          'Operations',
          `${label} maps to entities.${found.entity.name}.properties.${found.key}, ` +
            `which is ${reason} and can't be an input`,
          file,
          line,
        );
      }
      const named = getNamedType(type);
      if (isInputObjectType(named) && !visited.has(named)) {
        visited.add(named);
        for (const inputField of Object.values(named.getFields())) {
          checkOne(
            inputField.name,
            inputField.astNode,
            inputField.type,
            `input field ${named.name}.${inputField.name}`,
          );
        }
      }
    };

    for (const argument of field.args) {
      checkOne(argument.name, argument.astNode, argument.type, `argument ${argument.name} of ${what}`);
    }
  }

  // An input that starts from the record an operation acts on names the
  // property in its own @spec(path:): nothing downstream goes by its
  // name. One that shares a property's name without a path is either
  // missing it or named for something it isn't, such as an amount to
  // add, and only the author can tell.
  function checkInputsOfRecord(field, spec, what) {
    // The one entity whose existing record it acts on, if there is one.
    const acted = new Set();
    for (const target of [...(spec.performs ?? []), ...(spec.changes ?? []), ...(spec.removes ?? [])]) {
      const resolved = resolveQuietly(target, field.astNode);
      if (['entity', 'property', 'transition'].includes(resolved?.kind)) acted.add(resolved.entity);
    }
    if (acted.size !== 1) return;
    const [entity] = acted;
    if ((spec.creates ?? []).some((target) => resolveQuietly(target, field.astNode)?.entity === entity)) return;

    // Its inputs: the arguments and, inside an input object that isn't a
    // value type or in a list, its fields. What has a path of its own
    // is settled.
    const inputs = [];
    const visited = new Set();
    const collect = (name, node, type, label) => {
      const path = directiveValues('spec', node)?.path;
      inputs.push({ name, node, type, label, path });
      const named = getNamedType(type);
      if (path !== undefined || !isInputObjectType(named) || visited.has(named)) return;
      if (isListType(getNullableType(type))) return;
      if (directiveValues('spec', named.astNode)?.path !== undefined) return;
      visited.add(named);
      for (const inner of Object.values(named.getFields())) {
        collect(inner.name, inner.astNode, inner.type, `input field ${named.name}.${inner.name}`);
      }
    };
    for (const argument of field.args) {
      collect(argument.name, argument.astNode, argument.type, `argument ${argument.name} of ${what}`);
    }

    // Without the record's own ID among them, such as a room named by
    // its code, no record can be read to start from.
    // The one that refers to the entity is it, or else the one named
    // `id`; with two, nothing says which.
    const ids = inputs.filter(({ type }) => String(type) === 'ID!');
    const byPath = ids.filter(({ node, path }) => {
      const resolved = path === undefined ? null : resolveQuietly(path, node);
      return resolved?.kind === 'entity' && resolved.entity === entity;
    });
    const recordIds = byPath.length > 0 ? byPath : ids.filter(({ name, path }) => path === undefined && name === 'id');
    if (recordIds.length !== 1) return;

    for (const { name, node, label, path } of inputs) {
      if (path !== undefined) continue;
      const key = [...entity.properties.keys()].find((one) => one === name || camel(one) === name);
      // One the service sets can't be an input, so it has no path to add.
      const property = key === undefined ? undefined : entity.properties.get(key);
      if (!property || ['system', 'calculated'].includes(property.setBy) || property.typeKind === 'lifecycle') continue;
      const [file, line] = locOf(node);
      note(
        'Inputs',
        `${label} has the name of entities.${entity.name}.properties.${key} and no @spec(path:), ` +
          'so a form for it starts blank; give it the path if it is that property\'s new value, or another name if it isn\'t',
        file,
        line,
      );
    }
  }

  // A label needs its properties returned together: one object type
  // exposing the entity, which some operation returns in full, has a
  // field for each of them, by name or through the field's own
  // @spec(path:). A type without `id: ID!` doesn't hold a record.
  const entityExposedBy = (type) => {
    const path = directiveValues('spec', type.astNode)?.path;
    const resolved = path ? resolveQuietly(path, type.astNode) : null;
    return resolved?.kind === 'entity' ? resolved.entity : null;
  };
  // An entity reached from inside another is a link, which gives only
  // its id. So a type can be reached both ways, and each is followed.
  const returnedInFull = new Set();
  const reached = { outside: new Set(), inside: new Set() };
  const reach = (type, where) => {
    const named = getNamedType(type);
    if (reached[where].has(named)) return;
    reached[where].add(named);
    if (isAbstractType(named)) schema.getPossibleTypes(named).forEach((one) => reach(one, where));
    if (!isObjectType(named)) return;
    const isEntity = entityExposedBy(named) !== null;
    if (isEntity && where === 'inside') return;
    if (isEntity) returnedInFull.add(named);
    const within = isEntity ? 'inside' : where;
    Object.values(named.getFields()).forEach((field) => reach(field.type, within));
  };
  for (const root of [schema.getQueryType(), schema.getMutationType()]) if (root) reach(root, 'outside');
  for (const entity of entities.values()) {
    if (entity.labelProperties.size === 0) continue;
    const exposing = [...returnedInFull].filter(
      (type) => String(type.getFields().id?.type) === 'ID!' && entityExposedBy(type) === entity,
    );
    const missingFrom = (type) => {
      const returned = new Set();
      for (const field of Object.values(type.getFields())) {
        const path = directiveValues('spec', field.astNode)?.path;
        if (path === undefined) {
          returned.add(field.name);
          continue;
        }
        const resolved = resolveQuietly(path, field.astNode);
        if (resolved?.kind === 'property' && resolved.entity === entity) {
          returned.add(camel(resolved.key));
        }
      }
      return [...entity.labelProperties.keys()].filter((key) => !returned.has(camel(key)));
    };
    // The type nearest to returning them all is the one to fix.
    const [nearest] = exposing
      .map((type) => ({ type, missing: missingFrom(type) }))
      .sort((a, b) => a.missing.length - b.missing.length);
    const missing = nearest ? nearest.missing : [...entity.labelProperties.keys()];
    for (const key of missing) {
      error(
        'Labels',
        `label of ${entity.name} holds ${key}, which ` +
          (nearest
            ? `type ${nearest.type.name} doesn't return`
            : `the schema doesn't return: no operation returns a type exposing entities.${entity.name} in full, with id: ID! (a link gives only the id)`),
        entity.file,
        entity.labelProperties.get(key).line,
      );
    }
  }

  for (const type of appTypes) {
    const [file, line] = locOf(type.astNode);

    // Mirrors: an enum pointing at a lifecycle has its states, one
    // pointing at a one-of property has its values. Every app enum
    // but Role points at one or the other.
    if (isEnumType(type)) {
      const spec = directiveValues('spec', type.astNode);
      if (spec?.path === undefined) {
        if (type.name !== 'Role') {
          error(
            'Mirrors',
            `enum ${type.name} has no @spec(path:) to a lifecycle or one-of property`,
            file,
            line,
          );
        }
      } else {
        const resolved = resolveQuietly(spec.path, type.astNode);
        let expected = null;
        if (resolved?.kind === 'lifecycle') expected = [...resolved.lifecycle.states.keys()];
        if (resolved?.kind === 'property' && resolved.property.type === 'one-of') {
          expected = resolved.property.values;
        }
        if (resolved && !expected) {
          error(
            'Mirrors',
            `enum ${type.name} points at ${spec.path}, which isn't a lifecycle or a one-of property`,
            file,
            line,
          );
        } else if (expected) {
          const wanted = new Set(expected.map(screaming));
          const actual = new Set(type.getValues().map((value) => value.name));
          const missing = [...wanted].filter((value) => !actual.has(value));
          const extra = [...actual].filter((value) => !wanted.has(value));
          if (missing.length > 0 || extra.length > 0) {
            const parts = [];
            if (missing.length > 0) parts.push(`missing ${missing.join(', ')}`);
            if (extra.length > 0) parts.push(`extra ${extra.join(', ')}`);
            error(
              'Mirrors',
              `enum ${type.name} doesn't mirror ${spec.path}: ${parts.join('; ')}`,
              file,
              line,
            );
          }
        }
      }
    }

    // Error types point at the identity, rule or transition they report.
    if (isObjectType(type) && type.getInterfaces().some((i) => i.name === 'Error')) {
      const spec = directiveValues('spec', type.astNode);
      if (!directiveNode(type.astNode, 'spec') || spec?.path === undefined) {
        error('References', `error type ${type.name} has no @spec(path:)`, file, line);
      } else {
        const resolved = resolveQuietly(spec.path, type.astNode);
        if (resolved && !ERROR_TYPE_TARGETS.includes(resolved.kind)) {
          error(
            'References',
            `error type ${type.name} points at ${spec.path}, which is ` +
              `${KIND_WORDS[resolved.kind]}, not ${kindWords(ERROR_TYPE_TARGETS)}`,
            file,
            line,
          );
        }
      }
    }

    // Error unions hold only error types.
    if (isUnionType(type) && type.name.endsWith('Error')) {
      for (const member of type.getTypes()) {
        if (!member.getInterfaces().some((i) => i.name === 'Error')) {
          error(
            'Valid GraphQL',
            `${member.name} in union ${type.name} doesn't implement Error`,
            file,
            line,
          );
        }
      }
    }

    // @calls describes an operation, so it sits on a root field only.
    if (isObjectType(type) && type !== schema.getQueryType() && type !== schema.getMutationType()) {
      for (const field of Object.values(type.getFields())) {
        const calls = directiveNode(field.astNode, 'calls');
        if (calls) {
          error(
            'Operations',
            `@calls on ${type.name}.${field.name} belongs on a Query or Mutation field`,
            ...locOf(calls),
          );
        }
      }
    }

    // Names: the reserved suffixes belong to generated types only.
    if (type.name.endsWith('Page') && !pageNames.has(type.name)) {
      error('Names', `${type.name} ends in Page but no entity produces it`, file, line);
    }
    for (const suffix of ['Payload', 'Error', 'Input']) {
      if (!type.name.endsWith(suffix) || type.name === suffix) continue;
      if (suffix === 'Input' && inputNames.has(type.name)) continue;
      const operation = type.name.slice(0, -suffix.length);
      const matches = [...rootFieldNames].some(
        (name) => name.charAt(0).toUpperCase() + name.slice(1) === operation,
      );
      if (!matches) {
        error(
          'Names',
          `${type.name} ends in ${suffix} but no operation is named ${operation}` +
            (suffix === 'Input' ? ' and no value type produces it' : ''),
          file,
          line,
        );
      }
    }
  }

  // Mirrors: each value type has `type <Name>` and `input <Name>Input`
  // carrying @spec(path:) to it, with one field per part, non-null
  // when the part is required.
  for (const valueType of valueTypes.values()) {
    const typeName = pascal(valueType.name);
    const wanted = new Map(
      [...valueType.parts].map(([key, part]) => [camel(key), { key, required: part.required }]),
    );
    const shapes = [
      ['object type', typeName, isObjectType],
      ['input type', `${typeName}Input`, isInputObjectType],
    ];
    for (const [words, name, isShape] of shapes) {
      const type = schema.getType(name);
      if (!type || !inApp(type.astNode) || !isShape(type)) {
        error(
          'Mirrors',
          `no ${words} ${name} mirrors value type ${valueType.name}`,
          valueType.file,
          1,
        );
        continue;
      }
      const [file, line] = locOf(type.astNode);
      const spec = directiveValues('spec', type.astNode);
      const resolved =
        spec?.path === undefined ? null : resolveQuietly(spec.path, type.astNode);
      if (resolved?.kind !== 'value-type' || resolved.valueType !== valueType) {
        error(
          'Mirrors',
          `${words} ${name} must carry @spec(path: "value-types.${valueType.name}")`,
          file,
          line,
        );
      }
      const fields = type.getFields();
      const missing = [...wanted.keys()].filter((field) => !fields[field]);
      const extra = Object.keys(fields).filter((field) => !wanted.has(field));
      if (missing.length > 0 || extra.length > 0) {
        const parts = [];
        if (missing.length > 0) parts.push(`missing ${missing.join(', ')}`);
        if (extra.length > 0) parts.push(`extra ${extra.join(', ')}`);
        error(
          'Mirrors',
          `${words} ${name} doesn't mirror ${valueType.name}: ${parts.join('; ')}`,
          file,
          line,
        );
      }
      for (const [fieldName, { key, required }] of wanted) {
        const field = fields[fieldName];
        if (!field || isNonNullType(field.type) === required) continue;
        error(
          'Mirrors',
          `${words} ${name}.${fieldName} must be ` +
            (required ? `non-null, as part ${key} is required` : `nullable, as part ${key} isn't required`),
          ...locOf(field.astNode),
        );
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------
// The solution: findings, coverage against the component's
// requirements, model providers
// ---------------------------------------------------------------------

// The folder slices live in, inside the spec folder.
const PLAN_FOLDER = 'plan';

// Reads the solution spec a component reference points into. Returns
// { root, file, yf, key, required }, where required maps what each of
// the component's requirements resolves to onto { text, node, file,
// yf }.
function loadComponent(reference) {
  // Written on the command line, so it has no keys around it: it
  // resolves as if written at the top of the spec folder.
  const from = { file: path.join(specFolder, 'command-line') };
  const resolved = resolveReference(reference, from);
  if (resolved.kind === null) {
    fail(`--component ${reference} doesn't resolve: ${resolved.message}`);
  }
  if (resolved.kind !== 'component') {
    fail(
      `--component ${reference} is ${KIND_WORDS[resolved.kind]}, not a component; ` +
        'write <solution>:solution-spec.components.<key>',
    );
  }
  const absolute = resolved.target.file;
  const file = labelOf(absolute);
  const yf = loadYaml(absolute, file);
  if (yf.doc.errors.length > 0) {
    fail(`${file} doesn't parse: ${yf.doc.errors[0].message.split('\n')[0]}`);
  }
  const component = get(get(yf.doc.contents, 'components'), resolved.key);
  const required = new Map();
  for (const item of itemsOf(get(component, 'requirements'))) {
    const requirement = resolveReference(item.value, fromYaml(yf, item.node));
    if (requirement.kind === 'requirement') {
      required.set(requirement.id, { text: item.value, node: item.node, file, yf });
      continue;
    }
    const why =
      requirement.kind === null
        ? `doesn't resolve: ${requirement.message}`
        : `is ${KIND_WORDS[requirement.kind]}, not a requirement`;
    error(
      'Coverage',
      `requirement ${item.value} of component ${resolved.key} ${why}`,
      file,
      lineOf(yf, item.node),
    );
  }
  return { root: resolved.target.root, file, yf, key: resolved.key, required };
}

// Finds the slices in spec/plan/: each folder holds spec/solution-spec.yaml
// naming its solution and exactly one component, this one. Returns one
// { reference, dir } per slice; problems are errors under Slices.
function findSlices() {
  const planDir = path.join(specFolder, PLAN_FOLDER);
  if (!fs.existsSync(planDir) || !fs.statSync(planDir).isDirectory()) {
    usage(`--slices needs a ${SPEC_FOLDER}/${PLAN_FOLDER}/ folder with one slice per solution`);
  }
  const slices = [];
  for (const name of fs.readdirSync(planDir).sort()) {
    const dir = path.join(planDir, name);
    if (name.startsWith('.') || !fs.statSync(dir).isDirectory()) continue;
    const refused = notASlice(planDir, name);
    if (refused) {
      error('Slices', refused, labelOf(dir), 1);
      continue;
    }
    const absolute = path.join(dir, SPEC_FOLDER, 'solution-spec.yaml');
    const file = labelOf(absolute);
    if (!fs.existsSync(absolute)) {
      error('Slices', `slice ${name} has no ${SPEC_FOLDER}/solution-spec.yaml`, labelOf(dir), 1);
      continue;
    }
    const yf = loadYaml(absolute, file);
    if (yf.doc.errors.length > 0) {
      error('Slices', yf.doc.errors[0].message.split('\n')[0], file, 1);
      continue;
    }
    const solutionNode = get(yf.doc.contents, 'solution');
    const solution = textOf(solutionNode);
    if (solution !== name) {
      error(
        'Slices',
        `slice folder ${name} says solution: ${solution ?? 'nothing'}; they must match`,
        file,
        lineOf(yf, solutionNode ?? yf.doc.contents),
      );
      continue;
    }
    const components = get(yf.doc.contents, 'components');
    const keys = isMap(components) ? components.items.map((pair) => textOf(pair.key)) : [];
    if (keys.length !== 1) {
      error(
        'Slices',
        `slice ${name} has ${plural(keys.length, 'component')}; a slice holds only this one`,
        file,
        lineOf(yf, components ?? yf.doc.contents),
      );
      continue;
    }
    slices.push({ reference: `${solution}:solution-spec.components.${keys[0]}`, dir });
  }
  if (slices.length === 0 && findings.length === 0) {
    usage(`${SPEC_FOLDER}/${PLAN_FOLDER}/ holds no slices`);
  }
  return slices;
}

// Reads every component the run checks against and merges their
// requirements. Returns null when there are none; otherwise
// { components, required, keys }.
function loadSolutions(options) {
  const loaded = [];
  if (options.slices) {
    for (const slice of findSlices()) {
      const component = loadComponent(slice.reference);
      // A slice that resolves anywhere else, such as the solution
      // folder it was cut from, would let the checker read past it.
      if (pathKey(component.root) !== pathKey(slice.dir)) {
        error(
          'Slices',
          `${slice.reference} resolves to ${component.root}, not to its slice; ` +
            `point spec-locations.yaml at ${path.relative(ownRoot, slice.dir).split(path.sep).join('/')}`,
          labelOf(path.join(slice.dir, SPEC_FOLDER, 'solution-spec.yaml')),
          1,
        );
        continue;
      }
      loaded.push({ ...component, slice: true });
    }
  }
  for (const reference of options.components) {
    loaded.push({ ...loadComponent(reference), slice: false });
  }
  if (loaded.length === 0) return null;
  const required = new Map();
  for (const component of loaded) {
    for (const [id, entry] of component.required) {
      if (!required.has(id)) required.set(id, entry);
    }
  }
  return {
    components: loaded,
    required,
    keys: [...new Set(loaded.map((component) => component.key))],
  };
}

// What a finding on the plan names, by reference, as solution-planner's
// SKILL.md has it ("What a finding holds back"): the components of its
// solution, and whether one is this one, by name, by a requirement this one
// has, or as an end of a connection. Nothing else of it is read or printed.
function namedInFinding(text, component) {
  const plan = component.yf.doc.toJS() ?? {};
  const all = (pattern) => [...text.matchAll(pattern)].map((m) => m[1]);
  const names = new Set(all(/\bsolution-spec\.components\.([a-z0-9]+(?:-[a-z0-9]+)*)/g));
  for (const key of all(/\bsolution-spec\.connections\.([a-z0-9]+(?:-[a-z0-9]+)*)/g)) {
    const { from, to } = plan.connections?.[key] ?? {};
    for (const end of [from, to]) if (/^(solution-spec\.)?components\./.test(end ?? '')) names.add(end.split('components.')[1].split('.')[0]);
  }
  const requirements = new Set(all(/\b(requirements\.[a-z0-9-]+\.[a-z0-9-]+)/g));
  const has = plan.components?.[component.key]?.requirements;
  if (Array.isArray(has) && has.some((r) => requirements.has(String(r)))) names.add(component.key);
  return names;
}

// A finding in the package's own findings/ came from work on this
// component, which stops until it's settled: an error. One in the
// solution's holds back the components it names, and everyone when it names
// none until the planner says whom it touches. One that names only others is
// a note, because this component may rely on one of them.
function checkFindings(solutions) {
  const open = (root) => {
    const dir = path.join(root, 'findings');
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
    return fs.readdirSync(dir).sort().map((name) => path.join(dir, name)).filter((file) => fs.statSync(file).isFile());
  };
  for (const absolute of open(ownRoot)) error('Findings', `${labelOf(absolute)} is open, so the component isn't ready to spec`, labelOf(absolute), 1);
  const roots = new Map(); // solution folder -> the components checked against it
  for (const component of solutions?.components ?? []) {
    const key = pathKey(component.root);
    if (!component.slice && key !== pathKey(ownRoot)) roots.set(key, [...(roots.get(key) ?? []), component]);
  }
  for (const components of roots.values()) {
    for (const absolute of open(components[0].root)) {
      const file = labelOf(absolute);
      const text = fs.readFileSync(absolute, 'utf8');
      const names = new Set(components.flatMap((component) => [...namedInFinding(text, component)]));
      const wait = `${file} is an open finding on the plan`;
      if (components.some((component) => names.has(component.key))) error('Findings', `${wait} and names this component, which waits until it's settled`, file, 1);
      else if (!names.size) error('Findings', `${wait} and names no component, so everyone waits until the planner says whom it touches`, file, 1);
      else note('Findings', `${wait.replace(/the plan$/, [...names].join(', '))}: if this component relies on it, directly or through another, stop until it's settled`, file, 1);
    }
  }
}

// Both ways: every requirement of every component checked is served
// somewhere, and nothing serves a requirement none of them has. Two
// references count as one requirement when they resolve to one file.
function checkCoverage(options, solutions, schemaBuilt) {
  if (!solutions) return;
  const { required } = solutions;
  const served = new Set(servesEntries.map((entry) => entry.id));

  // Without a built schema its serves are unknown, so a missing
  // requirement would be noise under the GraphQL errors.
  if (schemaBuilt) {
    for (const [id, { text, node, file, yf }] of required) {
      if (!served.has(id)) {
        error('Coverage', `requirement ${text} isn't in any serves`, file, lineOf(yf, node));
      }
    }
  }
  for (const entry of servesEntries) {
    if (required.has(entry.id)) continue;
    const message = `serves ${entry.text} isn't on component ${solutions.keys.join(' or ')}`;
    if (options.modify) {
      note('Nothing extra', `${message}; kept as a note under --modify`, entry.file, entry.line);
    } else {
      error('Nothing extra', message, entry.file, entry.line);
    }
  }
}

// The provenance record, review/provenance.yaml at the package root:
// every entity, scalar, value type and operation has an entry saying
// where it came from; any other key names something in the spec, or is
// a decision on a finding (finding:<id>, whose list git doesn't hold,
// so the id isn't looked up); each entry is well formed. See SKILL.md, "Provenance record".
const PROVENANCE_FILE = 'review/provenance.yaml';
const ORIGINS = ['told', 'built-on', 'own', 'from-solution', 'specialist'];
const FINDING_KEY = /^finding:[a-z0-9]+(-[a-z0-9]+)*$/;
let builtSchema = null;

function checkProvenance(solutions) {
  for (const p of openDecisionProblems(ownRoot)) error('Provenance', p.message, p.file, p.line);
  const absolute = path.join(ownRoot, ...PROVENANCE_FILE.split('/'));
  if (!fs.existsSync(absolute)) {
    error('Provenance', `${PROVENANCE_FILE} is missing; it records where each item came from`, PROVENANCE_FILE, 1);
    return;
  }
  const text = readText(absolute, PROVENANCE_FILE);
  const doc = parseDocument(text);
  if (doc.errors.length > 0 || (doc.contents && !isMap(doc.contents))) {
    error('Provenance', `${PROVENANCE_FILE} isn't a mapping of item references`, PROVENANCE_FILE, 1);
    return;
  }
  const lineOfNode = (node) => text.slice(0, node?.range?.[0] ?? 0).split('\n').length;
  const items = [
    ...[...entities.keys()].map((name) => `entities.${name}`),
    ...[...scalars.keys()].map((name) => `scalars.${name}`),
    ...[...valueTypes.keys()].map((name) => `value-types.${name}`),
  ];
  for (const root of [builtSchema?.getQueryType(), builtSchema?.getMutationType()]) {
    for (const field of Object.keys(root?.getFields() ?? {})) {
      items.push(`${SCHEMA_BASE}.${root.name}.${field}`);
    }
  }
  const from = { file: path.join(specFolder, 'provenance') };
  const recorded = new Set();
  for (const pair of doc.contents?.items ?? []) {
    const key = String(pair.key?.value);
    const line = lineOfNode(pair.key);
    recorded.add(key);
    if (!FINDING_KEY.test(key) && !items.includes(key) && !resolver.resolve(key, from).ok) {
      error('Provenance', `${key} names nothing in the spec`, PROVENANCE_FILE, line);
    }
    const entry = pair.value?.toJSON?.() ?? {};
    if (!ORIGINS.includes(entry.origin)) {
      error('Provenance', `${key}: origin must be one of ${ORIGINS.join(', ')}`, PROVENANCE_FILE, line);
      continue;
    }
    if (entry.origin === 'told' && !(entry.quote && entry.date)) {
      error('Provenance', `${key}: told needs the person's quote and the date`, PROVENANCE_FILE, line);
    }
    if (entry.origin === 'built-on' && !(entry.on && entry.added)) {
      error('Provenance', `${key}: built-on needs on (the told entry) and added`, PROVENANCE_FILE, line);
    }
    if (entry.origin === 'built-on' && entry.on && !doc.get(entry.on)) {
      error('Provenance', `${key}: built-on names ${entry.on}, which has no entry`, PROVENANCE_FILE, line);
    }
    if (entry.origin === 'from-solution' && entry.added) {
      error('Provenance', `${key}: from-solution with added: an addition makes it own`, PROVENANCE_FILE, line);
    }
    if (entry.origin !== 'from-solution') continue;
    const list = Array.isArray(entry.requirements) ? entry.requirements : [];
    if (list.length === 0) {
      error('Provenance', `${key}: from-solution lists its requirements`, PROVENANCE_FILE, line);
    }
    for (const reference of list) {
      const resolved = resolveReference(String(reference), from);
      if (resolved.kind !== 'requirement' || (solutions && !solutions.required.has(resolved.id))) {
        error('Provenance', `${key}: ${reference} isn't a requirement on this component`, PROVENANCE_FILE, line);
      }
    }
  }
  for (const item of items) {
    if (!recorded.has(item)) error('Provenance', `${item} has no entry`, PROVENANCE_FILE, 1);
  }
}

// Today as YYYY-MM-DD in local time, for the review-by comparison.
function today() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// Reads the provider file a reference resolved to: model-provider
// matches the file name, approved-for lists sensitivity levels, and
// approval.review-by isn't past. Returns { approvedFor } or null when
// the file can't be used.
function loadProvider(use, resolved) {
  const file = labelOf(resolved.target.file);
  const yf = loadYaml(resolved.target.file, file);
  if (yf.doc.errors.length > 0) {
    const [first] = yf.doc.errors;
    error('Model calls', first.message.split('\n')[0], file, first.linePos?.[0]?.line ?? 1);
    return null;
  }
  const root = yf.doc.contents;
  const declaredNode = get(root, 'model-provider');
  const declared = textOf(declaredNode);
  if (declared !== resolved.name) {
    error(
      'Model calls',
      `${file} says model-provider: ${declared ?? 'nothing'}, not ${resolved.name}`,
      file,
      lineOf(yf, declaredNode ?? root),
    );
  }
  const reviewByNode = get(get(root, 'approval'), 'review-by');
  const reviewBy =
    isScalar(reviewByNode) && reviewByNode.value instanceof Date
      ? reviewByNode.value.toISOString().slice(0, 10)
      : textOf(reviewByNode);
  if (reviewBy === undefined) {
    error('Model calls', `${file} has no approval.review-by`, file, lineOf(yf, root));
  } else if (!DATE_SHAPE.test(reviewBy)) {
    error(
      'Model calls',
      `${file} has approval.review-by ${reviewBy}, which isn't a date (YYYY-MM-DD)`,
      file,
      lineOf(yf, reviewByNode),
    );
  } else if (reviewBy < today()) {
    error(
      'Model calls',
      `provider ${use.provider} was to be reviewed by ${reviewBy}, which is past`,
      file,
      lineOf(yf, reviewByNode),
    );
  }
  return { approvedFor: itemsOf(get(root, 'approved-for')).map((item) => item.value) };
}

// Model calls: every provider the spec names resolves to a provider
// file, and that provider is approved for what it is sent.
function checkModelCalls() {
  const loaded = new Map();
  for (const use of providerUses) {
    const resolved = resolveReference(use.provider, use.from);
    if (resolved.kind !== 'provider') {
      const why =
        resolved.kind === null
          ? `doesn't resolve: ${resolved.message}`
          : `is ${KIND_WORDS[resolved.kind]}, not a model provider`;
      error('Model calls', `provider ${use.provider} ${why}`, use.file, use.line);
      continue;
    }
    // A provider file is read once, however many places name it.
    if (!loaded.has(resolved.id)) loaded.set(resolved.id, loadProvider(use, resolved));
    const provider = loaded.get(resolved.id);
    if (!provider) continue;
    for (const sent of use.sends) {
      if (sent.level === 'none' || sent.level === 'secret') continue;
      if (!provider.approvedFor.includes(sent.level)) {
        error(
          'Model calls',
          `${sent.path} is ${sent.level} but provider ${use.provider} ` +
            `isn't approved for ${sent.level}`,
          sent.file,
          sent.line,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------
// Width
// ---------------------------------------------------------------------

/** A line holding one item and nothing else, which no wrapping shortens. */
const cannotWrap = (line) => !/\s/.test(line.trim().replace(/^- /, ''));

function checkWidth(file, text) {
  text.split(/\r?\n/).forEach((line, index) => {
    const columns = [...line].length;
    if (columns > WIDTH && !/https?:\/\//.test(line) && !cannotWrap(line)) {
      error('Width', `line is ${columns} columns, over ${WIDTH}`, file, index + 1);
    }
  });
}

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------

function main() {
  const options = parseArguments(process.argv.slice(2));
  const specDir = path.resolve(options.specDir);
  if (!fs.existsSync(specDir) || !fs.statSync(specDir).isDirectory()) {
    fail(`${options.specDir} isn't a folder`);
  }
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const referenceBytes = readBytes(
    path.join(scriptDir, '..', 'references', 'framework-declarations.graphql'),
    'the skill\'s references/framework-declarations.graphql',
  );

  if (path.basename(specDir) !== SPEC_FOLDER) {
    usage(`The spec folder must be named ${SPEC_FOLDER}; got ${options.specDir}`);
  }
  specFolder = specDir;
  ownRoot = path.dirname(specDir);

  // The solutions first: a --component that names no component ends
  // the run before anything is checked against it.
  const solutions = loadSolutions(options);
  checkFindings(solutions);

  const yamlFiles = [];
  const folders = [
    ['entities', indexEntity, entities],
    ['scalars', indexScalar, scalars],
    ['value-types', indexValueType, valueTypes],
  ];
  for (const [folder, index, store] of folders) {
    const listed = listSpecFiles(path.join(specDir, folder), folder, '.yaml', undefined, true);
    for (const { name, base, draft } of listed) {
      const file = `${folder}/${name}`;
      const yf = loadYaml(path.join(specDir, folder, name), file, draft);
      checkWidth(file, yf.text);
      if (yf.doc.errors.length > 0) {
        for (const yamlError of yf.doc.errors) {
          error(
            'Valid YAML',
            yamlError.message.split('\n')[0],
            file,
            yamlError.linePos?.[0]?.line ?? 1,
          );
        }
        continue;
      }
      store.set(base, index(yf, base));
      yamlFiles.push(yf);
    }
  }

  checkTypes();
  for (const yf of yamlFiles) checkBraces(yf);
  checkLabels();
  checkBoundaries();
  checkShared();
  checkServes();
  const generatedNames = checkNames();

  // schema.draft.graphql shadows schema.graphql. Only the schema's own
  // files are listed, so a stray framework.draft.graphql is reported by
  // the Framework copy check and never as a draft.
  const schemaFiles = listSpecFiles(specDir, '', SCHEMA_EXTENSION, SCHEMA_BASE);
  if (schemaFiles.length > 0) schemaFile = schemaFiles[0].name;

  const schemaBuilt = checkGraphql(specDir, referenceBytes, generatedNames);
  checkCoverage(options, solutions, schemaBuilt);
  checkModelCalls();
  checkProvenance(solutions);

  if (drafts.length > 0) {
    const firstDraft = drafts[0].split(' ')[0];
    note(
      'Drafts',
      `${plural(drafts.length, 'draft')} present: ${drafts.join(', ')}`,
      firstDraft,
      1,
    );
  }

  const errors = findings.filter((finding) => !finding.note);
  const notes = findings.filter((finding) => finding.note);
  for (const finding of [...errors, ...notes]) {
    console.log(`${finding.check}: ${finding.message} (${finding.file}:${finding.line})`);
  }
  console.log(`check-spec: ${plural(errors.length, 'error')}, ${plural(notes.length, 'note')}`);
  process.exit(errors.length > 0 ? 1 : 0);
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

main();
