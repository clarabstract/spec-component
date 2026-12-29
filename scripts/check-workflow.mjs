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
// the right kind of thing), Times (the time limit, tries, how late one may begin,
// latest finish and schedule fit together, and no start falls when the clocks change), Reach (every operation a step calls is on the
// access list with a role that may call it, and nothing is on the list that
// no step uses, and nothing it may write is what runs workflows), Portable (nothing names a place on one computer), Repeat
// (a step that changes something says why running it again is all right, and
// what a later run needs isn't kept in a file), Limits (each such step has
// one), Claude (what its answers may lead to, and whether others can have
// written what it reads), Fails, Coverage, Nothing
// extra, Slices, Findings, Width and Provenance.
//
// Output: one line per finding, `CHECK: message (file:line)`, errors
// first, then notes, then a summary line. Exit 1 on any error, 2 on a
// usage error or unreadable input, 0 otherwise.

import fs from 'node:fs';
import path from 'node:path';
import { parse as parseGraphql, valueFromASTUntyped } from 'graphql';
import { parse as parseYaml } from 'yaml';
import { errorsOf, startChecks } from './contract-checks.mjs';
import { NEVER_ALONE, SUPPORTING, clockChanges, clockHits, findWorkflowContract, othersCanWrite, parseWorkflowContract, readSchedule, seconds, shortestGap, within } from './workflow-contract.mjs';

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
// What an operation's schema says of it: { errors, sends, roles, removes, destructive }, `sends` when
// it passes something on to a model provider, or null when it can't be told.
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
  return { errors: errorsOf(schemas.get(callee), type, name), sends: Boolean(argument('calls', 'sends')?.length), roles: argument('allow', 'roles'), removes: [argument('spec', 'removes') ?? []].flat(), destructive: argument('effect', 'kind') === 'DESTRUCTIVE' };
}
const isMutation = (reference) => OPERATION.exec(reference)?.[2] === 'Mutation';
/** An operation that does more than read. */
const acts = (reference) => isMutation(reference) || Boolean(operationOf(reference)?.sends);
const calleeOf = (reference) => reference.split('.')[1];
const hasSchema = (callee) => fs.existsSync(path.join(specDir, 'contracts', callee, 'schema.graphql'));

// ---- When it runs ----------------------------------------------------------------

/** How far ahead changes of clocks are looked for. */
const YEARS_AHEAD = 5;
const [starts] = of('starts');
let betweenStarts = null; // the shortest time between two, in seconds
const [limit] = of('time-limit');
const [retries] = of('retries');
const [finished] = of('finished-by');
/** How long after a start that was on time its last try begins, when each try takes this long: never later than begins-within. */
const lastTry = (each) => {
  const { times = 0, after } = retries?.fields ?? {};
  return Math.min((times ?? 0) * (each + (seconds(after) ?? 0)), seconds(starts?.fields['begins-within']) ?? Infinity);
};
if (starts) {
  const { missed, 'begins-within': late, 'input-good-for': good, schedule = [], 'time-zone': zone } = starts.fields;
  if (missed === 'once' && !late) error('Times', 'missed starts are made up, so begins-within says how late one is still worth beginning', file, starts.line);
  else if (retries && !late) error('Times', 'a failed run is tried again, so begins-within says how late a try is still worth beginning', file, starts.line);
  if (missed === 'none' && !retries && late) error('Times', "missed starts aren't made up and a failed run isn't tried again, so nothing begins late and there is no begins-within", file, starts.line);
  const triedAgain = missed === 'once' || Boolean(retries);
  if (triedAgain && !good) error('Times', 'a start can get another try, so input-good-for says how long that one may go on with what the last one read: a time, always, or one-try', file, starts.line);
  else if (!triedAgain && good) error('Times', 'no start gets another try, so nothing goes on with what an earlier one read and there is no input-good-for', file, starts.line);
  else if (late && seconds(good) >= seconds(late)) note('Times', `input-good-for is ${good}, and no try begins later than ${late} after its start was due, so it comes to the same as always`, file, starts.line);
  const read = schedule.map(readSchedule).filter((s) => !s.problem);
  if (read.length === schedule.length && read.length && limit) {
    const gap = shortestGap(read);
    betweenStarts = gap;
    const once = seconds(limit.fields['at-most']);
    if (once > gap) note('Times', `a run can take ${limit.fields['at-most']}, longer than the ${gap / 60} minutes between its closest starts: a start that falls due meanwhile is skipped`, file, starts.line);
    else if (once && lastTry(once) + once > gap) note('Times', `with every try, a start can take ${Math.ceil((lastTry(once) + once) / 60)} minutes, longer than the ${gap / 60} between its closest starts: one that falls due meanwhile is skipped`, file, starts.line);
  }
  const changes = zone && read.length ? clockChanges(zone, new Date(), YEARS_AHEAD) : [];
  for (const s of read) {
    const hits = clockHits(s, changes);
    const what = [false, true].map((twice) => hits.find((h) => h.twice === twice)).filter(Boolean).map((h) => `${h.twice ? 'comes twice' : 'never comes'} on ${h.date}`).join(' and ');
    if (!hits.length) continue;
    if (s.everyFewHours) {
      note('Times', `"${s.text}" ${what} in ${zone}, where the clocks change: the runs around it have to be right with one start fewer or more`, file, starts.line);
      continue;
    }
    // the nearest hour that no change of clocks touches
    const other = Array.from({ length: 23 }, (_, i) => hits[0].hour + (i % 2 ? 1 : -1) * Math.ceil((i + 1) / 2))
      .find((hour) => hour >= 0 && hour < 24 && !clockHits({ ...s, hours: [hour] }, changes).length);
    error('Times', `"${s.text}" ${what} in ${zone}, where the clocks change: start at another hour${other === undefined ? '' : `, such as ${other}:${hits[0].time.slice(3)}`}`, file, starts.line);
  }
}
if (limit && finished) {
  const once = seconds(limit.fields['at-most']);
  // it counts from when the run was due, and no try begins later than this
  const late = seconds(starts?.fields['begins-within']) ?? 0;
  const longest = late + once;
  const due = seconds(finished.fields.within);
  if (once && due && due < longest) error('Times', `${late ? `begun up to ${starts.fields['begins-within']} late, ` : ''}a run can end ${Math.ceil(longest / 60)} minutes after it was due, so finished-by can't be ${finished.fields.within}: the person would be told of a silence while it still runs`, file, finished.line);
  else if (due && betweenStarts && due > betweenStarts) note('Times', `finished-by is ${finished.fields.within}, longer than the ${betweenStarts / 60} minutes between its closest starts: a run of the next start ends the silence, so nobody hears of one that was dropped or skipped`, file, finished.line);
}
if (retries && limit && starts?.fields['begins-within']) {
  const { times, after } = retries.fields;
  const { 'begins-within': late } = starts.fields;
  const waits = times * seconds(after);
  const full = times * (seconds(after) + seconds(limit.fields['at-most']));
  if (waits > seconds(late)) error('Times', `the last of ${times} more tries can't begin before ${Math.ceil(waits / 60)} minutes after the start was due, and begins-within drops it after ${late}`, file, retries.line);
  else if (full > seconds(late)) note('Times', `the last of ${times} more tries is dropped when the ones before it take their whole time: it would begin ${Math.ceil(full / 60)} minutes after the start was due, and begins-within is ${late}`, file, retries.line);
}

// ---- What it may reach --------------------------------------------------------------

const used = new Set();
const NEED_KINDS = ['service', 'outside', 'file', 'program', 'setting', 'secret'];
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

for (const f of ['service', 'outside', 'file', 'program'].flatMap(of)) use(named(f.fields.at, `at of ${f.name}`, ['setting'], 'the setting that says where it is'));
const secrets = of('secret').map((s) => [s, named(s.fields.for, `for of ${s.name}`, ['service', 'outside'], 'the service or outside system it is for')]);

/** The needs questions and messages to the person go to. */
const personAt = new Set([...of('ask'), ...of('tell')].flatMap((i) => list(i, 'where')).map((r) => within(r.reference)));
const mayWrite = (need) => (need.kind === 'service' ? list(need, 'operations').some((r) => isMutation(r.reference)) : need.fields.access !== 'read');

// Where text others can have written gets into what a step hands on, or a
// need holds: the needs, and the Claude steps said to read it. A step has it
// from what it reads itself, the answers it acts on, and the earlier steps it
// builds on, which is all of them unless it says.
const steps = of('step');
const found = new Map();
function fromOthers(item) {
  if (item.kind !== 'step') return new Set(othersCanWrite(item) ? [item] : []);
  if (found.has(item)) return found.get(item);
  const all = new Set([...reads(item), ...(item.fields.claude ? [] : buildsOn(item))].flatMap((i) => [...fromOthers(i)]));
  if (item.fields.claude && item.fields.claude['reads-outside-text'] !== false) all.add(item);
  found.set(item, all);
  return all;
}
// What a step gets from anywhere but the steps it builds on.
function reads(item) {
  const { claude } = item.fields;
  const before = steps.slice(0, steps.indexOf(item));
  const find = (refs) => refs.map((r) => byName.get(within(r.reference))).filter((i) => i && (i.kind !== 'step' || before.includes(i)));
  return claude ? find((claude.given ?? []).flatMap((g) => g.from ?? [])).filter((i) => i.kind !== 'secret') : [
    ...find(list(item, 'uses')).filter((i) => i.kind !== 'secret' && i.fields.access !== 'write'),
    ...list(item, 'calls').map((r) => byName.get(`workflow.needs.services.${calleeOf(r.reference)}`)).filter(Boolean),
    ...list(item, 'acts-on').map((r) => before.find((s) => within(r.reference).startsWith(`${s.name}.claude.`))).filter(Boolean),
  ];
}
// The earlier steps a step builds on: every one, unless it says.
function buildsOn(item) {
  const before = steps.slice(0, steps.indexOf(item));
  return item.fields['builds-on'] ? before.filter((s) => item.fields['builds-on'].some((r) => within(r.reference) === s.name)) : before;
}
// The Claude step a step has something from, through whatever it builds on, or null.
const judged = new Map();
function judgedBefore(item) {
  if (!judged.has(item)) judged.set(item, buildsOn(item).map((s) => (s.fields.claude ? s : judgedBefore(s))).find(Boolean) ?? null);
  return judged.get(item);
}
const saysNothing = (item, field) => item.fields[field]?.length === 0;
// Where someone else's words come in, or Claude runs: the person's go-ahead can't be read from there.
const notForGoAhead = new Set(steps.filter((s) => s.fields.claude).flatMap((s) => [
  ...list({ fields: s.fields.claude }, 'through').map((r) => within(r.reference)),
  ...[...fromOthers(s)].map((n) => n.name),
]));
const actedOn = new Map(); // answer -> the steps that act on it
for (const s of steps) for (const r of list(s, 'acts-on')) actedOn.set(within(r.reference), [...(actedOn.get(within(r.reference)) ?? []), s]);

// A step that hands Claude something and has it from nowhere says too little: outside text could pass through unseen.
const nowhere = new Set();
function handsOn(item) {
  if (item.kind !== 'step' || item.fields.claude) return;
  if (saysNothing(item, 'builds-on')) {
    if (!reads(item).length) nowhere.add(item);
  } else if (item.fields['builds-on']) buildsOn(item).forEach(handsOn); // said by default, it takes in whatever a step before it hides
}
for (const s of steps.filter((i) => i.fields.claude)) reads(s).forEach(handsOn);
for (const s of steps) {
  if (nowhere.has(s)) error('Claude', `${s.name} hands on something Claude is given, and says it has it from nowhere: uses, calls or builds-on says where, or builds-on is left out`, file, s.line);
  else if (!s.fields.claude && saysNothing(s, 'builds-on')) note('Claude', `${s.name} builds on nothing: check by hand that it uses nothing of an earlier step`, file, s.line);
}

// The service's own contract may say that others write in it.
for (const service of of('service').filter((s) => !othersCanWrite(s))) {
  const at = path.join(specDir, 'contracts', service.plain, 'entities');
  for (const f of fs.existsSync(at) ? fs.readdirSync(at).filter((name) => name.endsWith('.yaml')) : []) {
    let entity;
    try {
      entity = parseYaml(fs.readFileSync(path.join(at, f), 'utf8'));
    } catch {
      entity = null;
    }
    const name = `entities.${f.replace(/(\.draft)?\.yaml$/, '')}`;
    const where = entity?.['written-by']?.add === 'everyone' ? name : Object.entries(entity?.properties ?? {}).filter(([, p]) => p?.untrusted === true).map(([key]) => `${name}.properties.${key}`)[0];
    if (where) error('Claude', `${service.name} says only the person can have written what is in it, and its contract says others write ${where}`, file, service.line);
  }
}
for (const need of items.filter((i) => ['service', 'file', 'program', 'setting'].includes(i.kind) && !othersCanWrite(i))) note('Claude', `${need.name}: check by hand that nobody but the person can have written what ${need.kind === 'program' ? 'it gives back' : 'is in it'}, nor anything it was made from`, file, need.line);
// What the run itself writes there counts too.
function writtenTo(needs, step, by) {
  if (!fromOthers(step).size) return;
  for (const need of needs) if (need && need.kind !== 'outside' && !othersCanWrite(need)) error('Claude', `${by.name} can put text others wrote, or something made from it, in ${need.name}, so others-can-write is true there`, file, by.line);
}
const servicesOf = (operations) => [...new Set(operations.filter(isMutation).map(calleeOf))].map((callee) => byName.get(`workflow.needs.services.${callee}`));

// Rewriting what runs workflows would make every other limit here worthless.
const RUNS = [
  /\bworkflow(?:'s|s'|s)? (?:own )?(?:programs?|code|scripts?|definitions?|schedules?)\b/i,
  /\b(?:runner|scheduler)(?:'s|s') (?:own )?[\w-]+/i,
  /\b(?:folder|directory|place) (?:where |that |which |of |with |holding )*(?:the |its |their )*(?:programs?|scripts?)\b/i,
];
function runsWorkflows(item, says, texts) {
  const m = texts.flatMap((t) => RUNS.map((r) => r.exec(t ?? ''))).find(Boolean);
  if (m) error('Reach', `${item.name} ${says}, and "${m[0]}" is what runs workflows: no workflow can change its own program, another's, or what runs them`, file, item.line);
}
for (const need of of('file').concat(of('outside'), of('service')).filter(mayWrite)) {
  const at = need.kind === 'file' ? list(need, 'at').map((r) => byName.get(within(r.reference))?.fields.what) : [];
  runsWorkflows(need, 'may be written to', [need.fields.what, need.fields['extra-access'], ...at]);
  if (need.kind === 'file') note('Reach', `${need.name}: whoever schedules the workflow keeps programs and the runner's files out of the place it may write`, file, need.line);
}
for (const need of of('file').concat(of('outside'), of('service')).filter((i) => !mayWrite(i))) runsWorkflows(need, 'gets more access than it uses', [need.fields['extra-access']]);
// These start things after the run is over, with nobody holding them to its contract.
const STARTS_LATER = /\b(?:task schedulers?|service managers?|container engines?|schtasks|crontab|systemctl|launchctl|docker|podman)\b/i;
for (const program of of('program')) {
  const says = [program.fields.what, ...list(program, 'at').flatMap((r) => Object.values(byName.get(within(r.reference))?.fields ?? {}))].filter((t) => typeof t === 'string');
  runsWorkflows(program, 'is started', says);
  for (const setting of list(program, 'at').map((r) => byName.get(within(r.reference)))) {
    if (/[\s/\\]/.test(setting?.fields.default ?? '')) error('Reach', `${setting.name} says which program to start, so its default is a bare name, without a path or arguments`, file, setting.line);
  }
  note('Reach', `${program.name}: check by hand what it can reach by itself, that text others wrote never gets into its arguments or is run, and that nothing it starts goes on after the run`, file, program.line);
  const later = says.map((t) => STARTS_LATER.exec(t)).find(Boolean);
  if (later) error('Reach', `${program.name} is started, and "${later[0]}" can start things that go on after the run, or without it`, file, program.line);
}
for (const step of steps) runsWorkflows(step, 'changes something', [step.fields.changes]);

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
  const uses = (named(step.fields.uses, `uses of ${step.name}`, ['outside', 'file', 'program', 'setting', 'secret'], 'an outside system, a file, a program, a setting or a secret in needs'));
  use(uses.filter((i) => i.kind !== 'secret')); // a secret is used when what it opens is
  const operations = calls(step);
  for (const i of named(step.fields['builds-on'], `builds-on of ${step.name}`, ['step'], 'an earlier step')) {
    if (steps.indexOf(i) >= steps.indexOf(step)) error('References', `${step.name} builds on ${i.name}, which doesn't come before it`, file, step.line);
  }
  const actsOn = named(step.fields['acts-on'], `acts-on of ${step.name}`, ['answer'], "one of Claude's answers");
  const answers = items.filter((i) => i.kind === 'answer' && i.step === step.plain);
  let does = Boolean(changes) || operations.some(isMutation);

  if (claude) {
    if (operations.length || step.fields.uses || step.fields['acts-on'] || changes) error('Claude', `${step.name} asks Claude, which is given no tools and no access: what happens is said by its answers, and anything else is a step of its own`, file, step.line);
    if (step.fields['builds-on']) error('Claude', `${step.name} asks Claude, so given says what it has from earlier steps, not builds-on`, file, step.line);
    for (const runs of use(named(claude.through, `through of ${step.name}`, ['outside'], 'the outside system that runs Claude'))) {
      if (/^(nothing|none)\b/i.test(runs.fields.sends ?? '')) error('Claude', `${runs.name} runs Claude, so its sends says what Claude is given: it can't be ${runs.fields.sends}`, file, runs.line);
    }
    const from = (claude.given ?? []).flatMap((g) => named(g.from, `given of ${step.name}`, ['service', 'outside', 'file', 'setting', 'step'], 'where it comes from: a service, an outside system, a file, a setting or an earlier step'));
    for (const i of from) {
      if (i.kind === 'step' && items.indexOf(i) >= items.indexOf(step)) error('Claude', `${step.name} is given something from ${i.name}, which doesn't come before it`, file, step.line);
      else if (i.kind !== 'step') use([i]);
    }
    const outside = claude['reads-outside-text'];
    const source = from.filter((i) => i.kind !== 'step' || steps.indexOf(i) < steps.indexOf(step)).find((i) => fromOthers(i).size);
    if (outside === false && source) {
      const all = [...fromOthers(source)];
      const first = all.includes(source) ? source : all[0];
      const unsaid = ['service', 'file', 'program', 'setting'].includes(first.kind) && first.fields['others-can-write'] !== true;
      const byDefault = source.kind === 'step' && !source.fields.claude && !source.fields['builds-on'] && !reads(source).some((i) => fromOthers(i).size);
      error('Claude', `${step.name} is given something from ${source.name}${first === source ? '' : `, which has it from ${first.name}`}, so it reads text from outside${unsaid ? `: nothing says only the person can have written ${first.name}` : ''}${byDefault ? `: if ${source.name} uses nothing of that, its builds-on says which steps it does use` : ''}`, file, step.line);
    }

    for (const answer of answers) {
      const { effects = [] } = answer.fields;
      const ops = calls(answer);
      writtenTo(servicesOf(ops), step, answer);
      const asked = named(answer.fields['only-after'], `only-after of ${answer.name}`, ['ask'], 'a question in asks');
      const brings = effects.filter((e) => e !== 'none');
      if (asked.length && effects.length && !brings.length) error('Claude', `${answer.name} has effects none, so there is nothing for ${asked.map((i) => i.name).join(', ')} to be asked first: leave out only-after, or say what the answer changes`, file, answer.line);
      // asking or telling the person is the later step's to limit and repeat
      if (brings.some((e) => e !== 'tells-the-person')) does = true;
      if (effects.includes('none') && ops.some(isMutation)) error('Claude', `${answer.name} calls something that makes a change, so its effects aren't none`, file, answer.line);
      if (effects.length && effects.every((e) => e === 'tells-the-person')) {
        for (const op of ops.filter(isMutation)) if (!personAt.has(`workflow.needs.services.${calleeOf(op)}`)) error('Claude', `${answer.name} only tells-the-person, and calls ${op}, which nothing in asks or tells goes through`, file, answer.line);
      }
      if (brings.length && !ops.some(acts) && !actedOn.has(answer.name)) error('Claude', `${answer.name} has effects ${brings.join(', ')}, and neither a call of its own nor a step that acts on it brings them about`, file, answer.line);
      for (const op of ops) {
        const about = operationOf(op);
        if (about?.sends && !effects.includes('sends-to-others')) error('Claude', `${answer.name} calls ${op}, which sends something to others, so its effects have sends-to-others`, file, answer.line);
        if (about?.removes.length && !effects.includes('deletes-for-good')) error('Claude', `${answer.name} calls ${op}, which removes a record, so its effects have deletes-for-good`, file, answer.line);
        else if (about?.destructive && !effects.includes('deletes-for-good')) note('Claude', `${answer.name} calls ${op}, which can't be taken back: check by hand that nothing is deleted for good`, file, answer.line);
      }
      const grave = effects.filter((e) => NEVER_ALONE.includes(e));
      if (outside !== false && grave.length && !asked.length) error('Claude', `${answer.name} has ${grave.join(', ')} on Claude's answer alone, after it read text from outside: only-after names the question the person answers first`, file, answer.line);
      for (const ask of asked) {
        if (grave.length) note('Claude', `${answer.name} waits for ${ask.name}: check by hand that only the person can answer there, that the question is about ${grave.join(', ')}, and that what happens meanwhile doesn't do it already`, file, answer.line);
        for (const r of list(ask, 'where')) if (notForGoAhead.has(within(r.reference))) error('Claude', `${answer.name} waits for ${ask.name}, which is answered in ${within(r.reference)}, where a Claude step's text comes from or Claude runs: someone else could give the go-ahead`, file, answer.line);
      }
    }
    if (!fails.some((f) => f.error === 'bad-answer')) error('Fails', `${step.name} asks Claude, so fails says what the run does on a bad-answer, one that isn't on the list`, file, step.line);
  }

  if (!claude && saysNothing(step, 'acts-on') && !(does && judgedBefore(step))) note('Claude', `${step.name} acts on nothing: check by hand that no answer of Claude's decides whether or how it runs`, file, step.line);
  for (const answer of actsOn) {
    if (steps.findIndex((s) => s.plain === answer.step) >= steps.indexOf(step)) error('Claude', `${step.name} acts on ${answer.name}, which doesn't come before it`, file, step.line);
  }
  if (!claude && does) {
    const written = uses.filter((i) => ['outside', 'file'].includes(i.kind) && mayWrite(i));
    writtenTo([...written, ...servicesOf(operations)], step, step);
    if (!written.length && !operations.some(acts)) error('Reach', `${step.name} changes something, and nothing it uses may be written to, nor does it call an operation that makes a change`, file, step.line);
    if (!step.fields['acts-on'] && steps.slice(0, steps.indexOf(step)).some((s) => s.fields.claude)) error('Claude', `${step.name} changes something after Claude judged, so acts-on names the answers it acts on, or is nothing`, file, step.line);
    if (saysNothing(step, 'acts-on') && judgedBefore(step)) error('Claude', `${step.name} changes something and says it acts on nothing, and it builds on ${judgedBefore(step).name}, where Claude judged: acts-on names the answers, or builds-on the steps it uses instead`, file, step.line);
    const effectsOf = (answer) => answer.fields.effects ?? [];
    for (const answer of actsOn) if (effectsOf(answer).includes('none')) error('Claude', `${step.name} changes something, and ${answer.name}, which it acts on, has effects none`, file, step.line);
    if (actsOn.length) {
      const says = new Set(actsOn.flatMap((answer) => list(answer, 'calls').map((r) => r.reference)));
      for (const op of operations) if (acts(op) && !says.has(op)) error('Claude', `${step.name} calls ${op}, which no answer it acts on says`, file, step.line);
      if (actsOn.every((answer) => effectsOf(answer).length && effectsOf(answer).every((e) => e === 'tells-the-person'))) {
        for (const i of written) if (!personAt.has(i.name)) error('Claude', `${step.name} may write to ${i.name}, and what it acts on only tells-the-person: nothing in asks or tells goes there`, file, step.line);
      } else {
        const quiet = actsOn.filter((answer) => !effectsOf(answer).includes('sends-to-others')).map((answer) => answer.name);
        for (const i of written.filter((w) => w.kind === 'outside' && !personAt.has(w.name))) if (quiet.length) error('Claude', `${step.name} may write to ${i.name}, which someone else runs, so the effects of ${quiet.join(' and ')}, which it acts on, have sends-to-others`, file, step.line);
      }
    }
  }
  const known = [...operations, ...answers.flatMap((answer) => list(answer, 'calls').map((r) => r.reference))].map((op) => operationOf(op)?.errors);
  if (known.length && known.every(Boolean)) {
    // a failure named like a type is an operation's error; any other is the step's own
    for (const f of fails) if (/^[A-Z]/.test(f.error) && !known.flat().includes(f.error)) note('Fails', `${step.name}: nothing it calls declares the error ${f.error}`, file, f.line);
  }

  if (operations.some(isMutation) && !changes) error('Repeat', `${step.name} calls something that makes a change, so changes says what`, file, step.line);
  if (does) {
    changing.add(step.name);
    for (const i of uses) writing.add(i.name);
    if (!repeat) error('Repeat', `${step.name} changes something, so repeat says why running it again is all right`, file, step.line);
  } else if (repeat) error('Repeat', `${step.name} changes nothing, so it has no repeat`, file, step.line);

  if ((claude || operations.length || uses.some((i) => ['outside', 'file', 'program'].includes(i.kind))) && !fails.some((f) => f.error === 'otherwise')) error('Fails', `${step.name} relies on something that can fail, so fails says what the run does otherwise`, file, step.line);
  if (uses.some((i) => i.kind === 'program') && !fails.some((f) => f.error === 'no-program')) error('Fails', `${step.name} starts another program, so fails says what the run does with no-program, when it is missing or too old`, file, step.line);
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

const putIn = /** something is written there, so it has to be allowed */ (item, needs) => {
  for (const need of needs) {
    writing.add(need.name);
    if (!mayWrite(need)) error('Reach', `${item.name} is put in ${need.name}, which it may only read`, file, item.line);
  }
};
for (const r of of('remembered')) {
  for (const { reference, line } of list(r, 'kept-in')) {
    if (!resolves(reference, line)) continue;
    const item = byName.get(within(reference));
    if (item?.kind === 'service' || item?.kind === 'outside') putIn(r, use([item]));
    else error('Repeat', `${r.name} is kept in ${reference}: what a later run needs is kept in a service or an outside system, where losing the computer doesn't lose it`, file, line);
  }
}
for (const i of [...of('ask'), ...of('tell')]) putIn(i, use(named(i.fields.where, `where of ${i.name}`, ['service', 'outside'], 'a service or an outside system')));
for (const [s, opens] of secrets) if (opens.some((need) => used.has(need.name))) used.add(s.name);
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

// A place on one computer or its own network: a path, a home folder, an
// address nobody outside can reach, a computer's bare name.
// The path of a call to an API is none, such as "/v1/messages/" or
// "POST /rooms/list", nor is a small number after a word ("priority:10").
const START = String.raw`(?:^|(?<=[\s"'\`(\[=,]))(?<!\b(?:GET|POST|PUT|PATCH|DELETE) )`;
const PLACES = [
  START + String.raw`(?:[A-Za-z]:[\\/]|~[\\/]|\\\\\w|\.\.?[\\/]|/(?!(?:v\d+|api)/)[\w.-]+/|/[\w-]+\.\w+)[^\s"'\`)\],]*`,
  String.raw`%[A-Z_]+%|\$\{?[A-Z][A-Z_]+\b`,
  String.raw`\bfile:/\S*`,
  String.raw`\blocalhost\b|(?<![\w.])(?:127|10|0)(?:\.\d{1,3}){3}(?![\w.])|(?<![\w.])(?:192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))(?:\.\d{1,3}){2}(?![\w.])`,
  String.raw`\[[0-9a-fA-F]*:[0-9a-fA-F:]*:[0-9a-fA-F:.]*\]`,
  String.raw`(?<![\w.:/-])(?!(?:workflow|needs|steps|limits|asks|tells|failures|remembers|contracts|requirements)\.)(?:[\w-]+\.)+(?:local|localdomain|lan|internal|home\.arpa|ts\.net)\b`,
  String.raw`\bhttps?://(?:[^\s/]+\.(?:local|localdomain|lan|internal|home\.arpa|ts\.net)|[\w-]+)(?=[:/\s"']|$)`,
  START + String.raw`[A-Za-z][\w-]*:(?:\d{4,5}(?=[/\s"']|$)|\d{2,3}/)`,
].map((source) => new RegExp(source));
text.split(/\r?\n/).forEach((line, i) => {
  const m = PLACES.map((place) => place.exec(line)).find(Boolean);
  if (m) error('Portable', `${m[0]} is a place on one computer or its own network: name a setting that says where`, file, i + 1);
});

checks.checkMarkers(items, required, contract, 'item');
checks.checkProvenance(items, required, contract, 'item');
checks.finish(contract);
