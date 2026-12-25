#!/usr/bin/env node
// Checks a UI's contract, spec/ui.yaml, against references/ui.md.
//
// Usage:
//   node check-ui.mjs <spec folder> [--modify]
//
// A draft is checked in place of its final. The component is checked
// against every slice in spec/plan/<solution>/.
//
// Checks: Format link, Parses, Layout, References (`from`, `calls`,
// `opened-by` and `goes-to` resolve, and to the right kind of thing: for
// a callee with a GraphQL schema, a query or an operation),
// Screens (each has a url or says what opens it, and no two share a
// url), Mobile (a mobile app has the rules every one needs, and only a
// mobile app has a screen with an `entry`; every slice says the same
// platform), States (a screen that shows something from a service has
// `loading` and `error`), Fails (an action that calls something says
// what happens on each error it names and `otherwise`; every error it
// names is one the operation declares, which is a note when a callee
// has no GraphQL schema to tell by; a declared error left to
// `otherwise` is a note), Coverage, Nothing extra, Slices, Findings,
// Width and Provenance.
//
// Output: one line per finding, `CHECK: message (file:line)`, errors
// first, then notes, then a summary line. Exit 1 on any error, 2 on a
// usage error or unreadable input, 0 otherwise.

import fs from 'node:fs';
import path from 'node:path';
import { parse as parseGraphql } from 'graphql';
import { parse as parseYaml } from 'yaml';
import { startChecks } from './contract-checks.mjs';
import { MOBILE_RULES, UI_REFERENCE, findUiContract, isMobileRule, parseUiContract } from './ui-contract.mjs';

const checks = startChecks('check-ui');
const { specDir, label, error, note, extra, usage, folders, resolver } = checks;

const base = findUiContract((file) => fs.existsSync(path.join(specDir, file)));
if (!base) usage(`${folders[0]} holds no ui.yaml, nor a draft of one`);
const contract = path.join(specDir, base);
const file = label(contract);
const text = fs.readFileSync(contract, 'utf8');
const { platform, items, problems } = parseUiContract(text);
for (const { check, message, line } of problems) error(check, message, file, line);

checks.checkFindings();
const required = checks.readSlices();
checks.checkFormatLink(text, file, UI_REFERENCE);
/** A URL or a lone reference: wrapping can't shorten it. */
checks.checkWidth(text, file, (line) => /https?:\/\//.test(line) || !/\s/.test(line.trim().replace(/^(- +)?([\w-]+: +)?/, '')));

const resolves = (reference, line) => {
  const target = resolver.resolve(reference, { file: contract, line, column: 1 });
  if (!target.ok) error('References', `${reference} doesn't resolve: ${target.message}`, file, line);
  return target.ok;
};
const OPERATION = /^contracts\.([^.]+)\.schema\.(Query|Mutation)\.([^.]+)$/;

// The errors an operation declares: the members of the union, or the type,
// that the `errors` field of its payload lists. null when it can't be told.
const schemas = new Map();
function declaredErrors(callee, type, operation) {
  if (!schemas.has(callee)) {
    const at = path.join(specDir, 'contracts', callee, 'schema.graphql');
    let definitions = null;
    try {
      definitions = parseGraphql(fs.readFileSync(at, 'utf8')).definitions;
    } catch {
      // whether the reference resolves says what is wrong
    }
    schemas.set(callee, definitions);
  }
  const definitions = schemas.get(callee);
  if (!definitions) return null;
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

const hasSchema = (reference) => fs.existsSync(path.join(specDir, 'contracts', reference.split('.')[1], 'schema.graphql'));
const kindAt = new Map(items.map((i) => [i.name, i.kind]));
const within = (reference) => kindAt.get(reference.startsWith('ui.') ? reference : `ui.${reference}`);
const urls = new Map();
const planDir = path.join(specDir, 'plan');
for (const slice of fs.readdirSync(planDir)) {
  let component;
  try {
    [component] = Object.values(parseYaml(fs.readFileSync(path.join(planDir, slice, 'spec/solution-spec.yaml'), 'utf8')).components);
  } catch {
    continue; // Slices says what is wrong with it
  }
  const planned = component?.platform ?? 'web';
  if (planned !== platform) error('Mobile', `the plan of ${slice} has platform ${planned}, and the contract ${platform}`, file, 1);
}
if (platform === 'mobile') {
  for (const [name, says] of Object.entries(MOBILE_RULES)) {
    if (!kindAt.has(`ui.everywhere.${name}`)) error('Mobile', `a mobile app has a rule ui.everywhere.${name}: ${says}`, file, 1);
  }
}
for (const item of items) {
  const { url, entry, from = [], calls = [], fails = [], 'opened-by': openers = [], 'goes-to': next = [] } = item.fields;
  if (!item.markers.length && !isMobileRule(platform, item)) extra(`${item.name} serves no requirement`, file, item.line);
  if (item.kind === 'screen') {
    if (entry && platform !== 'mobile') error('Mobile', `${item.name} has an entry, which only a screen of a mobile app has`, file, item.line);
    if (!url && !openers.length && !entry) {
      error('Screens', `${item.name} has no url, so opened-by names the action that opens it${platform === 'mobile' ? ', or entry says how a person gets there' : ''}`, file, item.line);
    }
    const address = url?.replace(/:[A-Za-z_]\w*/g, ':'); // /rooms/:code and /rooms/:id are one address
    if (url && urls.has(address)) error('Screens', `${item.name} has the same url as ${urls.get(address)}`, file, item.line);
    if (url) urls.set(address, item.name);
    const mine = items.filter((i) => i.screen === item.plain);
    if (mine.some((i) => i.fields.from?.length)) {
      for (const state of ['loading', 'error']) {
        if (!mine.some((i) => i.kind === 'state' && i.plain === state)) error('States', `${item.name} shows something from a component it calls, so it has a ${state} state`, file, item.line);
      }
    }
  }
  for (const { reference, line } of openers) {
    if (resolves(reference, line) && within(reference) !== 'action') error('References', `opened-by names an action, and ${reference} isn't one`, file, line);
  }
  for (const { reference, line } of next) {
    if (resolves(reference, line) && within(reference) !== 'screen') error('References', `goes-to names a screen, and ${reference} isn't one`, file, line);
  }
  for (const { reference, line } of [...from, ...calls]) {
    if (!reference.startsWith('contracts.')) error('References', `${reference} isn't in spec/contracts/: name it contracts.<callee>.<file>.<path>`, file, line);
    else if (resolves(reference, line) && !OPERATION.test(reference) && hasSchema(reference)) {
      error('References', `${reference} isn't an operation: name it contracts.<callee>.schema.<Query|Mutation>.<operation>`, file, line);
    }
  }
  for (const { reference, line } of from) {
    if (OPERATION.exec(reference)?.[2] === 'Mutation') error('References', `${item.name} is shown from ${reference}, which changes something; what a screen shows comes from a query`, file, line);
  }
  if (fails.length && !calls.length) error('Fails', `${item.name} says how it fails and calls nothing`, file, item.line);
  if (calls.length) {
    if (!fails.some((f) => f.error === 'otherwise')) error('Fails', `${item.name} calls something, so fails says what happens otherwise: no connection, or an error it doesn't name`, file, item.line);
    const declared = calls.map(({ reference }) => OPERATION.exec(reference)).map((m) => m && declaredErrors(m[1], m[2], m[3]));
    const known = new Set(declared.flatMap((errors) => errors ?? []));
    for (const f of fails) {
      if (f.error === 'otherwise' || known.has(f.error)) continue;
      if (calls.every(({ reference }) => hasSchema(reference))) error('Fails', `${item.name}: nothing it calls declares the error ${f.error}`, file, f.line);
      else note('Fails', `${item.name}: check by hand that something it calls raises ${f.error}`, file, f.line);
    }
    const left = [...known].filter((name) => !fails.some((f) => f.error === name));
    if (left.length) note('Fails', `${item.name} leaves ${left.join(', ')} to otherwise`, file, item.line);
  }
}

checks.checkMarkers(items, required, contract, 'item');
checks.checkProvenance(items, required, contract, 'item');
checks.finish(contract);
