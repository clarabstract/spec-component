// Reads a workflow's contract: spec/workflow.yaml, as references/workflow.md
// lays out. The checker (check-workflow.mjs), the review page
// (review-model.mjs) and the breaking-change checker all read it through
// this, so what one calls an item the others do too. No disk reads: callers
// hand over the text.
//
// Each thing a person can decide apart is one item, keyed by its reference,
// such as `workflow.steps.tidy` or `workflow.steps.judge.claude.answers.keep`.

import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import { withoutByteOrderMark } from 'spec-links';

export const WORKFLOW_FILES = ['workflow.draft.yaml', 'workflow.yaml'];
export const WORKFLOW_REFERENCE = 'workflow.md';
/** The version of the format this reads: the one in the reference's own link. */
export const WORKFLOW_VERSION = 'v0.10';
const FORMAT_LINK = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/blob\/(v\d+(?:\.\d+)*)\/references\/workflow\.md$/;

/** The workflow contract in a spec folder, a draft shadowing its final, or null. */
export const findWorkflowContract = (exists) => WORKFLOW_FILES.find((file) => exists(file)) ?? null;

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const VARIABLE = /^[A-Z][A-Z0-9_]*$/;
/** Names references start with. An item called one would be found in place of what the reference means. */
const TAKEN = ['contracts', 'workflow', 'needs', 'steps', 'limits', 'asks', 'tells', 'failures', 'remembers'];
/** The kinds of failure every workflow has, without listing them: what a program ends with, and what only its runner can see. */
export const BUILT_IN_FAILURES = { failed: 1, 'over-limit': 3, 'timed-out': null, interrupted: null, 'not-finished': null, 'not-run': null };
const FIRST_EXIT_CODE = 10;
const LAST_EXIT_CODE = 99;

export const EFFECTS = ['none', 'tells-the-person', 'changes-records', 'deletes-for-good', 'spends-money', 'gives-access', 'sends-to-others'];
/** What Claude's answer alone never leads to once it has read text from outside. */
export const NEVER_ALONE = ['deletes-for-good', 'spends-money', 'gives-access', 'sends-to-others'];

// The fields of each kind of thing: { field: [form, required, choices] }.
// `serves` is never asked for here: the checker says what has to have one.
const FIELDS = {
  top: {
    format: ['text', true], name: ['text', true], description: ['text', true],
    starts: ['item', true], 'time-limit': ['item', true], retries: ['item', false], 'finished-by': ['item', true],
    needs: ['groups', false], steps: ['items', true], limits: ['items', false], remembers: ['items', false],
    asks: ['items', false], tells: ['items', false], failures: ['items', false],
  },
  needs: { services: ['items', false], outside: ['items', false], files: ['items', false], programs: ['items', false], settings: ['items', false], secrets: ['items', false] },
  starts: { schedule: ['schedules', true], 'time-zone': ['zone', true], missed: ['choice', true, ['once', 'none']], 'begins-within': ['duration', false], 'input-good-for': ['good-for', false], serves: ['serves', false] },
  'time-limit': { 'at-most': ['duration', true], serves: ['serves', false] },
  retries: { times: ['count', true], after: ['duration', true], serves: ['serves', false] },
  'finished-by': { within: ['duration', true], serves: ['serves', false] },
  service: { at: ['ref', true], role: ['text', true], operations: ['refs', true], 'others-can-write': ['flag', false], 'extra-access': ['text', false], serves: ['serves', false] },
  outside: { what: ['text', true], at: ['ref', true], access: ['choice', true, ['read', 'read-write']], sends: ['text', true], limits: ['text', true], 'extra-access': ['text', false], serves: ['serves', false] },
  file: { what: ['text', true], access: ['choice', true, ['read', 'write', 'read-write']], at: ['ref', true], 'others-can-write': ['flag', false], 'extra-access': ['text', false], serves: ['serves', false] },
  program: { what: ['text', true], at: ['ref', true], 'others-can-write': ['flag', false], serves: ['serves', false] },
  setting: { what: ['text', true], default: ['text', false], 'others-can-write': ['flag', false], serves: ['serves', false] },
  secret: { what: ['text', true], for: ['refs', true], serves: ['serves', false] },
  step: { does: ['text', true], when: ['text', false], 'acts-on': ['answers', false], 'builds-on': ['answers', false], uses: ['refs', false], calls: ['refs', false], claude: ['claude', false], changes: ['text', false], repeat: ['repeat', false], fails: ['fails', false], serves: ['serves', false] },
  claude: { judges: ['text', true], through: ['ref', true], given: ['given', true], 'reads-outside-text': ['flag', true], answers: ['items', true] },
  given: { what: ['text', true], from: ['refs', true] },
  answer: { means: ['text', true], then: ['text', true], effects: ['effects', true], calls: ['refs', false], approves: ['text', false], 'only-after': ['refs', false], serves: ['serves', false] },
  repeat: { is: ['choice', true, ['safe', 'accepted']], because: ['reason', true] },
  failing: { does: ['text', true], run: ['text', true] },
  limit: { counts: ['text', true], 'at-most': ['count', true], of: ['refs', true], serves: ['serves', false] },
  remembered: { what: ['text', true], 'kept-in': ['ref', true], serves: ['serves', false] },
  ask: { question: ['text', true], where: ['ref', true], meanwhile: ['text', true], again: ['again', true], serves: ['serves', false] },
  tell: { what: ['text', true], when: ['text', true], where: ['refs', true], serves: ['serves', false] },
  failure: { when: ['text', true], 'exit-code': ['count', true], serves: ['serves', false] },
};
const NEEDS = { services: 'service', outside: 'outside', files: 'file', programs: 'program', settings: 'setting', secrets: 'secret' };
const LISTS = { limits: 'limit', remembers: 'remembered', asks: 'ask', tells: 'tell', failures: 'failure' };
const SINGLE = ['starts', 'time-limit', 'retries', 'finished-by'];
/** Items that need no `serves`: those that serve whatever the steps that use them do, and those every contract has to have, whose numbers follow from no statement. */
export const SUPPORTING = [...Object.values(NEEDS), 'failure', 'answer', 'starts', 'time-limit', 'finished-by', 'limit'];

const UNIT = { s: 1, m: 60, h: 3600, d: 86400 };
/** `90s`, `20m`, `6h` or `2d` in seconds, or null. */
export function seconds(duration) {
  const m = /^([1-9]\d*)([smhd])$/.exec(duration ?? '');
  return m ? Number(m[1]) * UNIT[m[2]] : null;
}

const CRON = [['minute', 0, 59], ['hour', 0, 23], ['day of the month', 1, 31], ['month', 1, 12], ['day of the week', 0, 6]];
/**
 * A schedule's five fields as the values each allows, or { problem }. Only
 * what every runner reads the same: numbers, *, ranges, steps and lists.
 */
export function readSchedule(text) {
  const parts = String(text ?? '').trim().split(/\s+/);
  if (parts.length !== CRON.length) return { problem: `"${text}" isn't five fields: minute, hour, day of the month, month, day of the week` };
  const fields = [];
  for (const [i, [name, low, high]] of CRON.entries()) {
    const values = new Set();
    for (const piece of parts[i].split(',')) {
      const m = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(piece);
      const from = m?.[1] ? low : Number(m?.[2]);
      const to = m?.[1] ? high : Number(m?.[3] ?? m?.[2]);
      if (!m || from < low || to > high || from > to || (m[4] && !m[1] && !m[3])) return { problem: `"${piece}" isn't a ${name} from ${low} to ${high}, a range, a list or a step` };
      for (let v = from; v <= to; v += Number(m[4] ?? 1)) values.add(v);
    }
    fields.push([...values].sort((a, b) => a - b));
  }
  const [minutes, hours, days, months, weekdays] = fields;
  // by how they're written: runners look for a literal *, not for a range that comes to the same
  if (parts[2] !== '*' && parts[4] !== '*') return { problem: `"${text}" names days of the month and of the week, which runners combine differently: write one of them as *, or use a list of schedules` };
  const longest = Math.max(...months.map((m) => new Date(Date.UTC(2024, m, 0)).getUTCDate()));
  if (days[0] > longest) return { problem: `"${text}" never comes: none of its months has a day ${days[0]}` };
  return { text: parts.join(' '), minutes, hours, days, months, weekdays, everyFewHours: /[*/-]/.test(parts[1]) };
}

/** The shortest time between two starts of these schedules, in seconds, by the calendar: a change of clocks isn't counted. */
export function shortestGap(schedules) {
  const DAY = 24 * 60;
  const starts = new Set();
  // two years, so that 29 February and the turn of a year are in it
  for (let day = 0; day < 731; day += 1) {
    const date = new Date(Date.UTC(2024, 0, 1 + day));
    for (const s of schedules) {
      if (!s.months.includes(date.getUTCMonth() + 1) || !s.days.includes(date.getUTCDate()) || !s.weekdays.includes(date.getUTCDay())) continue;
      for (const h of s.hours) for (const m of s.minutes) starts.add(day * DAY + h * 60 + m);
    }
  }
  const sorted = [...starts].sort((a, b) => a - b);
  let gap = Infinity;
  for (let i = 1; i < sorted.length; i += 1) gap = Math.min(gap, sorted[i] - sorted[i - 1]);
  return gap * 60;
}

const MINUTE = 60000;
const DAY_MS = 24 * 60 * MINUTE;
/** When a zone's clocks change in the years from a date: [{ at, before, after }], the moment, and the offsets in minutes. */
export function clockChanges(zone, from, years) {
  const format = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' });
  const offset = (ms) => {
    const [, sign, h, m] = /GMT(?:([+-])(\d+):(\d+))?/.exec(format.format(ms));
    return sign ? (sign === '-' ? -1 : 1) * (Number(h) * 60 + Number(m)) : 0;
  };
  const found = [];
  const first = Math.floor(from.getTime() / DAY_MS) * DAY_MS;
  let before = offset(first);
  for (let day = first + DAY_MS; day <= first + years * 365.25 * DAY_MS; day += DAY_MS) {
    const after = offset(day);
    if (after === before) continue;
    let [low, high] = [day - DAY_MS, day];
    while (high - low > MINUTE) {
      const middle = Math.floor((low + high) / 2 / MINUTE) * MINUTE;
      if (offset(middle) === before) low = middle;
      else high = middle;
    }
    found.push({ at: high, before, after });
    before = after;
  }
  return found;
}

/** The starts of a schedule that those changes skip or repeat: [{ date, time, hour, twice }], one for each change it meets. */
export function clockHits(schedule, changes) {
  return changes.flatMap(({ at, before, after }) => {
    // the local times that never come, or come twice, written as if they were UTC
    const end = at + Math.max(before, after) * MINUTE;
    for (let ms = at + Math.min(before, after) * MINUTE; ms < end; ms += MINUTE) {
      const d = new Date(ms);
      if (schedule.minutes.includes(d.getUTCMinutes()) && schedule.hours.includes(d.getUTCHours()) && schedule.days.includes(d.getUTCDate())
        && schedule.months.includes(d.getUTCMonth() + 1) && schedule.weekdays.includes(d.getUTCDay())) {
        const [date, time] = d.toISOString().split('T');
        return [{ date, time: time.slice(0, 5), hour: d.getUTCHours(), twice: after < before }];
      }
    }
    return [];
  });
}

/**
 * A place's name, such as Europe/Paris, or UTC: an offset or an abbreviation
 * doesn't follow its clock changes. Spelled as the time zone list has it,
 * because some runners look it up as a file.
 */
export function isTimeZone(name) {
  if (name !== 'UTC' && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(name ?? '')) return false;
  if (/^Etc\//.test(name)) return false;
  try {
    const known = new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions().timeZone;
    // another name of a zone comes back as that zone, so only its capitals can be looked at
    return known.toLowerCase() === name.toLowerCase() ? known === name : !/(^|[/_])(?!(es|of|au)_)[a-z]/.test(name);
  } catch {
    return false;
  }
}

const plain = (node) => node?.toJSON?.() ?? null;
const textOf = (node) => (isScalar(node) && typeof node.value === 'string' && node.value.trim() ? node.value.replace(/\s+/g, ' ').trim() : null);

/**
 * Reads a workflow contract. Returns { title, description, items, problems }:
 *   title     the workflow's `name`
 *   items     [{ name, kind, plain, step, line, markers, fields }], in the
 *             order written. `kind` is starts, time-limit, retries,
 *             finished-by, service, outside, file, program, setting, secret, step,
 *             answer, limit, remembered, ask, tell or failure; `step` the
 *             step an answer belongs to, or null; `markers` the requirements
 *             it serves, [{ reference, partly, line }], an answer's own or
 *             else its step's; `fields` its fields as read: text, numbers
 *             for counts, [{ reference, line }] for references, text for
 *             durations (see seconds), [text] for `schedule` and `effects`,
 *             { is, because } for `repeat`, [{ error, does, run, line }] for
 *             `fails`, and { judges, through, given, reads-outside-text }
 *             for `claude`; `acts-on` and `builds-on` are empty when written as nothing
 *   problems  [{ check, message, line }], what doesn't fit the layout
 */
export function parseWorkflowContract(source) {
  const counter = new LineCounter();
  const doc = parseDocument(withoutByteOrderMark(source), { lineCounter: counter });
  const problems = [];
  const problem = (message, line, check = 'Layout') => { problems.push({ check, message, line }); };
  const lineOf = (node) => (node?.range ? counter.linePos(node.range[0]).line : 1);
  const items = [];
  const result = { format: { link: null, version: null, reads: WORKFLOW_VERSION }, title: null, description: null, items, problems };
  for (const e of doc.errors) problem(e.message.split('\n')[0], e.linePos?.[0]?.line ?? 1, 'Parses');
  if (doc.errors.length) return result;

  const listOf = (node) => (isSeq(node) ? node.items : node ? [node] : []);
  const texts = (node) => listOf(node).map(textOf);

  // How each form of field is read: (node, where, line, choices) => value, null once a problem is said.
  const FORMS = {
    text: (node, where, line) => textOf(node) ?? problem(`${where} is text${isScalar(node) && ['number', 'boolean'].includes(typeof node.value) ? ': put it in quotes' : ', and not empty'}`, line) ?? null,
    reason: (node, where, line) => (/\bonly runs once\b/i.test(textOf(node) ?? '') ? problem(`${where}: that it "only runs once" is never a reason, because a run can be repeated`, line) ?? null : FORMS.text(node, where, line)),
    again: (node, where, line) => (/^(on |at |in |with )?every run\b/i.test(textOf(node) ?? '') ? problem(`${where} is never every run: say when it is asked once more`, line) ?? null : FORMS.text(node, where, line)),
    choice: (node, where, line, choices) => (choices.includes(textOf(node)) ? textOf(node) : problem(`${where} is ${choices.join(' or ')}`, line) ?? null),
    flag: (node, where, line) => (isScalar(node) && typeof node.value === 'boolean' ? node.value : problem(`${where} is true or false`, line) ?? null),
    count: (node, where, line) => (isScalar(node) && Number.isInteger(node.value) && /^[1-9]\d*$/.test(node.source) ? node.value : problem(`${where} is a whole number above 0, in plain digits`, line) ?? null),
    duration: (node, where, line) => (seconds(textOf(node)) ? textOf(node) : problem(`${where} is a time such as 90s, 20m, 6h or 2d`, line) ?? null),
    'good-for': (node, where, line) => (['always', 'one-try'].includes(textOf(node)) || seconds(textOf(node)) ? textOf(node) : problem(`${where} is a time such as 20m or 6h, always, or one-try`, line) ?? null),
    zone: (node, where, line) => (isTimeZone(textOf(node)) ? textOf(node) : problem(`${where} is a place's time zone, such as Europe/Paris, spelled as the time zone list has it, or UTC`, line) ?? null),
    schedules(node, where, line) {
      const all = texts(node);
      if (!all.length || all.includes(null)) problem(`${where} is a schedule in quotes, or a list of them`, line);
      for (const text of all.filter(Boolean)) {
        const { problem: wrong } = readSchedule(text);
        if (wrong) problem(`${where}: ${wrong}`, line);
      }
      return all.filter(Boolean);
    },
    effects(node, where, line) {
      const all = texts(node);
      if (!all.length || all.some((e) => !EFFECTS.includes(e))) problem(`${where} lists what can come of it, from ${EFFECTS.join(', ')}`, line);
      else if (all.length > 1 && all.includes('none')) problem(`${where} is none, or what can come of it, not both`, line);
      return all.filter((e) => EFFECTS.includes(e));
    },
    refs(node, where, line) {
      const all = listOf(node).map((n) => ({ reference: textOf(n), line: lineOf(n) }));
      if (!all.length || all.some((r) => !r.reference)) problem(`${where} is a reference, or a list of them`, line);
      return all.filter((r) => r.reference);
    },
    ref(node, where, line) {
      if (isSeq(node)) problem(`${where} is one reference, not a list`, line);
      return FORMS.refs(node, where, line);
    },
    answers: (node, where, line) => (textOf(node) === 'nothing' ? [] : FORMS.refs(node, where, line)),
    serves: (node, where) => listOf(node).flatMap((n) => {
      const partly = isMap(n) && n.items.length === 1 ? textOf(n.get('partly', true)) : null;
      const reference = partly ?? textOf(n);
      if (!reference) problem(`${where} lists requirements, each a reference or partly: <reference>`, lineOf(n));
      return reference ? [{ reference, partly: Boolean(partly), line: lineOf(n) }] : [];
    }),
    repeat: (node, where, line) => read(node, 'repeat', where, line).fields,
    given(node, where, line) {
      if (!isSeq(node) || !node.items.length) problem(`${where} lists what Claude is given, each with what and from`, line);
      return (isSeq(node) ? node.items : []).map((n) => read(n, 'given', where, lineOf(n)).fields);
    },
    fails(node, where, line) {
      if (!isMap(node) || !node.items.length) problem(`${where} maps each failure, and otherwise, to what the run then does`, line);
      return (isMap(node) ? node.items : []).map((p) => {
        const error = String(plain(p.key));
        return { error, line: lineOf(p.key), ...read(p.value, 'failing', `${where}.${error}`, lineOf(p.key)).fields };
      });
    },
  };

  // Reads one mapping's fields by its kind; what holds items of its own is given back unread, in `parts`.
  function read(node, kind, where, line) {
    const fields = {};
    const parts = {};
    if (isAlias(node)) problem(`${where} is a YAML alias; write it out`, line);
    else if (!isMap(node)) problem(`${where} is a mapping of ${Object.keys(FIELDS[kind]).join(', ')}`, line);
    if (!isMap(node)) return { fields, parts };
    for (const pair of node.items) {
      const key = String(plain(pair.key));
      const at = lineOf(pair.key);
      const [form, , choices] = Object.hasOwn(FIELDS[kind], key) ? FIELDS[kind][key] : [];
      if (!form) problem(`${where} has no field ${key}; it has ${Object.keys(FIELDS[kind]).join(', ')}`, at);
      else if (isAlias(pair.value)) problem(`${key} of ${where} is a YAML alias; write it out`, at);
      else if (form === 'items' || form === 'groups') {
        if (!isMap(pair.value) || !pair.value.items.length) problem(`${key} of ${where} is a mapping of names; leave it out when it has none`, at);
        else parts[key] = pair.value;
      } else if (form === 'item' || form === 'claude') parts[key] = pair;
      else fields[key] = FORMS[form](pair.value, `${key} of ${where}`, at, choices);
    }
    for (const [key, [, required]] of Object.entries(FIELDS[kind])) if (required && !node.has(key)) problem(`${where} has no ${key}`, line);
    return { fields, parts };
  }

  function add(pair, kind, prefix, step = null) {
    const line = lineOf(pair.key);
    const name = String(plain(pair.key) ?? '');
    const at = `${prefix}.${name}`;
    const variable = kind === 'setting' || kind === 'secret';
    if (variable ? !VARIABLE.test(name) : !NAME.test(name)) problem(`${at}: ${variable ? 'a setting or a secret is named like an environment variable, such as API_KEY' : 'a name is lower case words joined by hyphens'}`, line);
    else if (variable && name.startsWith('WORKFLOW_')) problem(`${at}: names that start with WORKFLOW_ are for what the runner says of the start`, line);
    else if (TAKEN.includes(name)) problem(`${at}: nothing can be named ${name}, which references start with`, line);
    const { fields, parts } = read(pair.value, kind, at, line);
    const inherited = kind === 'answer' && !fields.serves ? step.markers : null;
    const item = { name: at, kind, plain: name, step: step?.plain ?? null, line, markers: fields.serves ?? inherited ?? [], fields };
    items.push(item);
    if (kind === 'step' && parts.claude) {
      const claude = read(parts.claude.value, 'claude', `${at}.claude`, lineOf(parts.claude.key));
      item.fields.claude = claude.fields;
      for (const p of claude.parts.answers?.items ?? []) add(p, 'answer', `${at}.claude.answers`, item);
    }
  }

  if (!isMap(doc.contents)) {
    problem('the contract is a mapping of format, name, description, when it runs, what it needs and its steps', 1);
    return result;
  }
  const { fields, parts } = read(doc.contents, 'top', 'the contract', 1);
  const link = fields.format ?? null;
  const version = FORMAT_LINK.exec(link ?? '')?.[1] ?? null;
  const formatLine = lineOf(doc.contents.get('format', true));
  if (link && !version) problem(`format isn't a link to a tagged version of references/${WORKFLOW_REFERENCE}`, formatLine, 'Format link');
  else if (link && version !== WORKFLOW_VERSION) problem(`the contract is written in ${version} of the format, and this reads ${WORKFLOW_VERSION}`, formatLine, 'Format link');
  if (fields.name && !NAME.test(fields.name)) problem('name is lower case words joined by hyphens', lineOf(doc.contents.get('name', true)));
  for (const kind of SINGLE) if (parts[kind]) add(parts[kind], kind, 'workflow');
  if (parts.needs) {
    const groups = read(parts.needs, 'needs', 'needs', lineOf(parts.needs)).parts;
    for (const [group, kind] of Object.entries(NEEDS)) for (const p of groups[group]?.items ?? []) add(p, kind, `workflow.needs.${group}`);
  }
  for (const p of parts.steps?.items ?? []) add(p, 'step', 'workflow.steps');
  for (const [group, kind] of Object.entries(LISTS)) for (const p of parts[group]?.items ?? []) add(p, kind, `workflow.${group}`);
  for (const i of items) {
    const code = i.kind === 'failure' ? i.fields['exit-code'] : null;
    if (i.kind === 'failure' && Object.hasOwn(BUILT_IN_FAILURES, i.plain)) problem(`${i.name}: every workflow has the failure ${i.plain} already`, i.line);
    if (code && (code < FIRST_EXIT_CODE || code > LAST_EXIT_CODE)) problem(`${i.name}: an exit code of its own is from ${FIRST_EXIT_CODE} to ${LAST_EXIT_CODE}`, i.line);
  }
  return { ...result, format: { ...result.format, link, version }, title: fields.name ?? null, description: fields.description ?? null };
}

/** Whether someone other than the person can have written what is in a need. What isn't said is yes, and an outside system is someone else's. */
export const othersCanWrite = (need) => need.kind === 'outside' || need.fields['others-can-write'] !== false;

/** A reference within the contract by its whole name: `needs.files.x` as `workflow.needs.files.x`. */
export const within = (reference) => (reference.startsWith('workflow.') || reference.startsWith('contracts.') ? reference : `workflow.${reference}`);
