#!/usr/bin/env node
// Checks a workflow's contract, spec/workflow.yaml, against
// references/workflow.md.
//
// Usage:
//   node check-workflow.mjs <spec folder> [--modify]
//
// A draft is checked in place of its final. The component is checked
// against every slice in spec/plan/<solution>/.
//
// Checks: Format link, Parses, Layout, References (each resolves, and to
// the right kind of thing), Times (the time limit, tries, latest finish and
// schedule fit together), Reach (every operation a step calls is on the
// access list with a role that may call it, and nothing is on the list that
// no step uses), Portable (nothing names a place on one computer), Repeat
// (a step that changes something says why running it again is all right, and
// what a later run needs isn't kept in a file), Limits (each such step has
// one), Claude (what its answers may lead to), Fails, Coverage, Nothing
// extra, Slices, Findings, Width and Provenance.
//
// Output: one line per finding, `CHECK: message (file:line)`, errors
// first, then notes, then a summary line. Exit 1 on any error, 2 on a
// usage error or unreadable input, 0 otherwise.

import fs from 'node:fs';
import path from 'node:path';
import { parse as parseGraphql, valueFromASTUntyped } from 'graphql';
import { parse as parseYaml } from 'yaml';
import { startChecks } from './contract-checks.mjs';
import { NEVER_ALONE, SUPPORTING, WORKFLOW_REFERENCE, findWorkflowContract, parseWorkflowContract, readSchedule, seconds, shortestGap, within } from './workflow-contract.mjs';

const checks = startChecks('check-workflow');
const { specDir, label, error, note, extra, usage, folders, resolver } = checks;

const base = findWorkflowContract((file) => fs.existsSync(path.join(specDir, file)));
if (!base) usage(`${folders[0]} holds no workflow.yaml, nor a draft of one`);
const contract = path.join(specDir, base);
const file = label(contract);
const text = fs.readFileSync(contract, 'utf8');
const { items, problems } = parseWorkflowContract(text);
for (const { check, message, line } of problems) error(check, message, file, line);

checks.checkFindings();
const required = checks.readSlices();
checks.checkFormatLink(text, file, WORKFLOW_REFERENCE);
/** A URL or a lone reference: wrapping can't shorten it. */
checks.checkWidth(text, file, (line) => /https?:\/\//.test(line) || !/\s/.test(line.trim().replace(/^(- +)?([\w-]+: +)?/, '')));

const planDir = path.join(specDir, 'plan');
for (const slice of fs.readdirSync(planDir)) {
  let component;
  try {
    [component] = Object.values(parseYaml(fs.readFileSync(path.join(planDir, slice, 'spec/solution-spec.yaml'), 'utf8')).components);
  } catch {
    continue; // Slices says what is wrong with it
  }
  if (component?.kind && component.kind !== 'workflow') error('Slices', `the plan of ${slice} has it as a ${component.kind}, and this is a workflow's contract`, file, 1);
}

const of = (kind) => items.filter((i) => i.kind === kind);
const byName = new Map(items.map((i) => [i.name, i]));
const list = (item, field) => item.fields[field] ?? [];

// ---- References ----------------------------------------------------------------

const resolves = (reference, line) => {
  const target = resolver.resolve(reference, { file: contract, line, column: 1 });
  if (!target.ok) error('References', `${reference} doesn't resolve: ${target.message}`, file, line);
  return target.ok;
};
// The items a field names, each checked to be one of `kinds`.
function named(refs, field, kinds, says) {
  return (refs ?? []).flatMap(({ reference, line }) => {
    if (!resolves(reference, line)) return [];
    const item = byName.get(within(reference));
    if (kinds.includes(item?.kind)) return [item];
    error('References', `${field} names ${says}, and ${reference} isn't one`, file, line);
    return [];
  });
}

const OPERATION = /^contracts\.([^.]+)\.schema\.(Query|Mutation)\.([^.]+)$/;
const schemas = new Map();
// What an operation's schema says of it: { roles, removes, destructive }, or null when it can't be told.
function operationOf(reference) {
  const [, callee, type, name] = OPERATION.exec(reference) ?? [];
  if (!callee) return null;
  if (!schemas.has(callee)) {
    let definitions = [];
    try {
      definitions = parseGraphql(fs.readFileSync(path.join(specDir, 'contracts', callee, 'schema.graphql'), 'utf8')).definitions;
    } catch {
      // whether the reference resolves says what is wrong
    }
    schemas.set(callee, definitions);
  }
  const field = schemas.get(callee).filter((d) => d.name?.value === type).flatMap((d) => d.fields ?? []).find((f) => f.name.value === name);
  if (!field) return null;
  const argument = (directive, key) => {
    const node = field.directives.find((d) => d.name.value === directive)?.arguments.find((a) => a.name.value === key);
    return node ? valueFromASTUntyped(node.value) : null;
  };
  return { roles: argument('allow', 'roles'), removes: [argument('spec', 'removes') ?? []].flat(), destructive: argument('effect', 'kind') === 'DESTRUCTIVE' };
}
const isMutation = (reference) => OPERATION.exec(reference)?.[2] === 'Mutation';
const calleeOf = (reference) => reference.split('.')[1];
const hasSchema = (callee) => fs.existsSync(path.join(specDir, 'contracts', callee, 'schema.graphql'));

// ---- When it runs ----------------------------------------------------------------

const [starts] = of('starts');
const [limit] = of('time-limit');
const [retries] = of('retries');
const [finished] = of('finished-by');
if (starts) {
  const { missed, 'made-up-within': late, schedule = [], 'time-zone': zone } = starts.fields;
  if (missed === 'once' && !late) error('Times', 'missed starts are made up, so made-up-within says how late one is still worth making up', file, starts.line);
  if (missed === 'none' && late) error('Times', "missed starts aren't made up, so there is no made-up-within", file, starts.line);
  const read = schedule.map(readSchedule).filter((s) => !s.problem);
  if (read.length === schedule.length && read.length && limit) {
    const gap = shortestGap(read);
    if (seconds(limit.fields['at-most']) > gap) note('Times', `a run can take ${limit.fields['at-most']}, longer than the ${gap / 60} minutes between its closest starts: a start that falls due meanwhile is skipped`, file, starts.line);
  }
  const offset = (month) => new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date(Date.UTC(2026, month, 15))).find((p) => p.type === 'timeZoneName').value;
  if (zone && offset(0) !== offset(6) && read.some((s) => s.hours.length < 24 && s.hours.some((h) => h < 4))) {
    note('Times', `clocks in ${zone} change at night, so a start before 4:00 can be left out or come twice on those days; a later hour avoids it`, file, starts.line);
  }
}
if (limit && finished) {
  const once = seconds(limit.fields['at-most']);
  const { times = 0, after } = retries?.fields ?? {};
  const longest = once + times * (once + (seconds(after) ?? 0));
  const due = seconds(finished.fields.within);
  if (once && due && due < longest) error('Times', `a run can take ${Math.ceil(longest / 60)} minutes with every try, so finished-by can't be ${finished.fields.within}: the person would be told of a silence while it still runs`, file, finished.line);
}

// ---- What it may reach --------------------------------------------------------------

const used = new Set();
const NEED_KINDS = ['service', 'outside', 'file', 'setting', 'secret'];
const use = (found) => { for (const i of found) used.add(i.name); return found; };
const allowed = new Map(); // operation -> the service that lists it
for (const service of of('service')) {
  for (const { reference, line } of list(service, 'operations')) {
    if (!reference.startsWith(`contracts.${service.plain}.`)) {
      error('Reach', `${service.name} lists ${reference}, which isn't in contracts.${service.plain}: a service is named as its folder in spec/contracts/`, file, line);
      continue;
    }
    if (!resolves(reference, line)) continue;
    if (hasSchema(service.plain) && !OPERATION.test(reference)) error('References', `${reference} isn't an operation: name it contracts.<callee>.schema.<Query|Mutation>.<operation>`, file, line);
    allowed.set(reference, service);
    const roles = operationOf(reference)?.roles;
    if (roles && !roles.includes(service.fields.role)) error('Reach', `${reference} allows ${roles.join(', ') || 'no role'}, not ${service.fields.role}`, file, line);
    if (!roles) note('Reach', `check by hand that ${service.fields.role} may use ${reference}`, file, line);
  }
}
const called = new Set();
// The operations something calls, each on the access list.
function calls(item) {
  return list(item, 'calls').filter(({ reference, line }) => {
    if (!resolves(reference, line)) return false;
    called.add(reference);
    if (allowed.has(reference)) used.add(allowed.get(reference).name);
    else error('Reach', `${item.name} calls ${reference}, which needs.services.${calleeOf(reference)}.operations doesn't list`, file, line);
    return true;
  }).map(({ reference }) => reference);
}

for (const f of of('file')) use(named(f.fields.at, `at of ${f.name}`, ['setting'], 'the setting that says where it is'));
for (const s of of('secret')) {
  const whose = named(s.fields.for, `for of ${s.name}`, ['service', 'outside'], 'the service or outside system it is for');
  if (whose.length) used.add(s.name);
}

// ---- Steps -----------------------------------------------------------------------------

const writing = new Set(); // the needs a step that changes something uses
const changing = new Set(); // the steps that change something
const spelled = /** what a run does when something fails */ (item, f) => {
  if (['carries-on', 'fails'].includes(f.run)) return;
  if (!f.run?.startsWith('failures.') && !f.run?.startsWith('workflow.failures.')) error('Fails', `${item.name}: when ${f.error} happens the run is carries-on, fails or failures.<name>, not ${f.run}`, file, f.line);
  else use(named([{ reference: f.run, line: f.line }], `run of ${item.name}`, ['failure'], 'a failure'));
};
for (const step of of('step')) {
  const { claude, changes, repeat, fails = [] } = step.fields;
  const uses = use(named(step.fields.uses, `uses of ${step.name}`, ['outside', 'file', 'setting', 'secret'], 'an outside system, a file, a setting or a secret in needs'));
  const operations = calls(step);
  const answers = items.filter((i) => i.kind === 'answer' && i.step === step.plain);
  let does = Boolean(changes) || operations.some(isMutation);

  if (claude) {
    if (operations.length || step.fields.uses || changes) error('Claude', `${step.name} asks Claude, which is given no tools and no access: what happens is said by its answers, and anything else is a step of its own`, file, step.line);
    use(named(claude.through, `through of ${step.name}`, ['outside'], 'the outside system that runs Claude'));
    const from = (claude.given ?? []).flatMap((g) => named(g.from, `given of ${step.name}`, ['service', 'outside', 'file', 'setting', 'step'], 'where it comes from: a service, an outside system, a file, a setting or an earlier step'));
    for (const i of from) {
      if (i.kind === 'step' && items.indexOf(i) >= items.indexOf(step)) error('Claude', `${step.name} is given something from ${i.name}, which doesn't come before it`, file, step.line);
      else if (i.kind !== 'step') use([i]);
    }
    const outside = claude['reads-outside-text'];
    // an outside system, or an earlier step that reads one or asks Claude about it
    const reads = (i) => i.kind === 'outside' || (i.kind === 'step' && (list(i, 'uses').some((r) => byName.get(within(r.reference))?.kind === 'outside') || i.fields.claude?.['reads-outside-text'] === true));
    const source = from.find(reads);
    if (outside === false && source) error('Claude', `${step.name} is given something from ${source.name}, so it reads text from outside`, file, step.line);
    else if (outside === false) note('Claude', `${step.name}: check by hand that nobody but the person can have written what Claude is given`, file, step.line);

    for (const answer of answers) {
      const { effects = [] } = answer.fields;
      const ops = calls(answer);
      const asked = named(answer.fields['only-after'], `only-after of ${answer.name}`, ['ask'], 'a question in asks');
      if (effects.some((e) => e !== 'none')) does = true;
      if (effects.includes('none') && ops.some(isMutation)) error('Claude', `${answer.name} calls something that makes a change, so its effects aren't none`, file, answer.line);
      for (const op of ops) {
        const about = operationOf(op);
        if (about?.removes.length && !effects.includes('deletes-for-good')) error('Claude', `${answer.name} calls ${op}, which removes a record, so its effects have deletes-for-good`, file, answer.line);
        else if (about?.destructive && !effects.includes('deletes-for-good')) note('Claude', `${answer.name} calls ${op}, which can't be taken back: check by hand that nothing is deleted for good`, file, answer.line);
      }
      const grave = effects.filter((e) => NEVER_ALONE.includes(e));
      if (outside !== false && grave.length && !asked.length) error('Claude', `${answer.name} has ${grave.join(', ')} on Claude's answer alone, after it read text from outside: only-after names the question the person answers first`, file, answer.line);
    }
    if (!fails.some((f) => f.error === 'bad-answer')) error('Fails', `${step.name} asks Claude, so fails says what the run does on a bad-answer, one that isn't on the list`, file, step.line);
  }

  if (operations.some(isMutation) && !changes) error('Repeat', `${step.name} calls something that makes a change, so changes says what`, file, step.line);
  if (does) {
    changing.add(step.name);
    for (const i of uses) writing.add(i.name);
    if (!repeat) error('Repeat', `${step.name} changes something, so repeat says why running it again is all right`, file, step.line);
  } else if (repeat) error('Repeat', `${step.name} changes nothing, so it has no repeat`, file, step.line);

  if ((claude || operations.length || uses.some((i) => ['outside', 'file'].includes(i.kind))) && !fails.some((f) => f.error === 'otherwise')) error('Fails', `${step.name} relies on something that can fail, so fails says what the run does otherwise`, file, step.line);
  for (const f of fails) spelled(step, f);
}

// ---- What holds for the whole run --------------------------------------------------------

const limited = new Set();
for (const l of of('limit')) {
  for (const step of named(l.fields.of, `of of ${l.name}`, ['step'], 'a step')) {
    limited.add(step.name);
    if (!changing.has(step.name)) error('Limits', `${l.name} limits ${step.name}, which changes nothing`, file, l.line);
  }
}
for (const name of changing) if (!limited.has(name)) error('Limits', `${name} changes something, and no limit says how much one run may change`, file, byName.get(name).line);

for (const r of of('remembered')) {
  for (const { reference, line } of list(r, 'kept-in')) {
    if (!resolves(reference, line)) continue;
    const item = byName.get(within(reference));
    if (item?.kind === 'service' || item?.kind === 'outside') use([item]);
    else error('Repeat', `${r.name} is kept in ${reference}: what a later run needs is kept in a service or an outside system, where losing the computer doesn't lose it`, file, line);
  }
}
for (const i of [...of('ask'), ...of('tell')]) for (const at of use(named(i.fields.where, `where of ${i.name}`, ['service', 'outside'], 'a service or an outside system'))) writing.add(at.name);
for (const i of of('ask')) {
  if (!of('answer').some((a) => list(a, 'only-after').some((r) => within(r.reference) === i.name))) note('Asks', `${i.name}: check by hand that a step says what the answer changes`, file, i.line);
}

for (const i of items) {
  if (NEED_KINDS.includes(i.kind) && !used.has(i.name)) error('Reach', `${i.name} is used by nothing, so the workflow would have it for no reason`, file, i.line);
  if (i.kind === 'failure' && !used.has(i.name)) error('Fails', `${i.name} is a failure nothing ends with`, file, i.line);
  if (['outside', 'file'].includes(i.kind) && i.fields.access !== 'read' && used.has(i.name) && !writing.has(i.name)) error('Reach', `${i.name} may be written to, and nothing that uses it changes anything: its access is read`, file, i.line);
  if (!i.markers.length && !SUPPORTING.includes(i.kind)) extra(`${i.name} serves no requirement`, file, i.line);
}
for (const [reference, service] of allowed) if (!called.has(reference)) error('Reach', `${service.name} lists ${reference}, which no step calls`, file, service.line);
const codes = new Map();
for (const f of of('failure')) {
  const code = f.fields['exit-code'];
  if (codes.has(code)) error('Fails', `${f.name} has the exit code of ${codes.get(code)}`, file, f.line);
  else if (code) codes.set(code, f.name);
}

// A place on one computer: a drive, a home folder, this machine's own address.
const PLACE = /(?:^|[\s"'`(])([A-Za-z]:[\\/]|~[\\/]|\\\\\w|\/(?:home|Users|root|mnt|etc|var|tmp|opt)\/|%[A-Z_]+%)|\b(localhost|127\.0\.0\.1)\b/;
text.split(/\r?\n/).forEach((line, i) => {
  const m = PLACE.exec(line);
  if (m) error('Portable', `${(m[1] ?? m[2]).trim()} is a place on one computer: name a setting that says where`, file, i + 1);
});

checks.checkMarkers(items, required, contract, 'item');
checks.checkProvenance(items, required, contract, 'item');
checks.finish(contract);
