#!/usr/bin/env node
// Commits the review records of a package or of a solution folder, and
// keeps a package's review working files out of git. This is the one copy:
// solution-planner, the orchestrator's threads and anyone else who commits
// review records run this script.
//
//   node commit-records.mjs <folder> [--kind package|plan] [-m "<message>"]
//                           [--show-verdicts | --with-text]
//
// --kind defaults to `plan` for a solution folder (one with
// spec/solution-spec.yaml or its .draft) and to `package` otherwise.
//
// The records are what a later run or a later reader needs and nothing can
// rebuild. Which files they are is set in one place, RECORD_FILES below:
// review/provenance.yaml (where each item came from), review/attention.json
// (the ratings a re-rating starts from), the reviewer's ticks file, in
// a solution folder review/answers.yaml (the reviewer's verdicts on what is
// still on the page, which later stages wait for), and in a package
// review/verdicts.yaml (the same verdicts, which are taken out of its
// answers file once they're applied). Everything else in
// review/, and findings/, is working state: in a package, answers and
// questions that are applied and removed, the server's own files, a
// reviewer's findings list that each review run replaces. A package's
// .gitignore gets the lines that keep it out; a solution folder's comes
// from solution-planner's assets.
//
// Words in a record can describe a weakness that is still open, on whatever
// item they stand, and this can't tell: a comment and its outcome, a decision,
// what an agent added, why an item is rated as it is, a comment in the file.
// So what a package's records say in words is committed in two steps:
//
//   --show-verdicts   prints the words that would go in and keeps them in
//                     review/shown-words.yaml, which git never gets. It
//                     commits nothing, so that someone can read them first
//   --with-text       commits the words that were shown, as they were shown
//
// Without them only what holds no words goes in: an origin, a requirement, a
// date, a bare verdict, a tick. Of an entry that is held back git keeps what
// it had, and the file on disk is left as it is. A HELD line names what is
// held, never its words, and says why: words nobody has read yet, a verdict's
// with no outcome, or any while a finding is open or that can't be told (no
// review/findings.yaml counts as that); any verdict, bare or not, on an item an
// open finding is about, on a finding that isn't settled or on the findings
// as a list; and any with a value or an address the review page
// doesn't write. finding-standing.mjs says when a finding is settled.
//
// A decision on a finding is in a file git never gets while the finding is
// open, review/findings-provenance.yaml. Once the finding is settled, this
// moves the entry to the provenance record as its words are committed.
//
// A package's verdicts are copied here, from review/answers.yaml to
// review/verdicts.yaml: the last one on each item, kept after it is applied
// and removed.
//
// A solution folder's records are committed as they are.
//
// It commits only the records (and the .gitignore lines it adds), whatever
// else is staged or changed, so it is safe to run while a contract or plan
// is under review. It prints one line:
//
//   COMMITTED <sha> <paths>   the records are in a new commit
//   UNCHANGED                 they were already committed as they are
//   SHOWN review/shown-words.yaml  nothing is committed (--show-verdicts)
//   NO-HISTORY <why>          they could not be committed; tell the person
//
// and, before it, a MOVED line for each decision moved, HELD lines for
// what is held back, and an IGNORED
// line for each record the repository's ignore rules keep out. A
// repository that ignores spec/ keeps the contract or plan out on purpose,
// and the records stay out with it.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The record files, by kind of folder. To add a record file, add it here
// and nowhere else: the package's .gitignore lines are made from this list.
// TICKS is the reviewer's "cases reviewed" ticks, which review-viewer
// (v0.21.0 on) keeps in a file of their own, written only by its server.
export const TICKS = 'review/ticks.yaml';
export const VERDICTS = 'review/verdicts.yaml';
export const RECORD_FILES = {
  package: ['review/provenance.yaml', 'review/attention.json', VERDICTS, TICKS],
  plan: ['review/provenance.yaml', 'review/attention.json', 'review/answers.yaml', TICKS],
};
export const RECORDS = RECORD_FILES.package;

// `review/*` and not `review/`, or the records could not be re-included.
const ignoreLinesFor = (records) => ['review/*', ...records.map((record) => `!${record}`), 'findings/'];
export const IGNORE_LINES = ignoreLinesFor(RECORDS);

export const KINDS = {
  package: {
    records: RECORD_FILES.package,
    ignoreLines: IGNORE_LINES,
    message: "Record where the contract came from, its review ratings and the reviewer's verdicts",
    what: 'contract',
  },
  // A solution folder's .gitignore comes from solution-planner's assets, so
  // no lines of its own are added.
  plan: {
    records: RECORD_FILES.plan,
    ignoreLines: null,
    message: "Record where the plan came from, its review ratings and the reviewer's answers",
    what: 'plan',
  },
};

// A solution folder has the plan's spec, approved or drafted.
export const kindOf = (folder) => (['spec/solution-spec.yaml', 'spec/solution-spec.draft.yaml']
  .some((file) => fs.existsSync(path.join(path.resolve(folder), file))) ? 'plan' : 'package');
const IGNORE_COMMENT = '# Review working files. The review records are committed.';

function git(dir, args, { input, env } = {}) {
  try {
    const out = execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', input: input ?? '', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 28, env: { ...process.env, ...env } });
    return { code: 0, out };
  } catch (error) {
    if (typeof error.status !== 'number') throw error;
    return { code: error.status, out: String(error.stdout ?? ''), err: String(error.stderr ?? '') };
  }
}

function must(dir, args, options) {
  const result = git(dir, args, options);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.err || result.out).trim()}`);
  return result.out;
}

const ignored = (dir, file) => git(dir, ['check-ignore', '-q', '--', file]).code === 0;
const tracked = (dir, file) => must(dir, ['ls-files', '--', file]).trim() !== '';

// A merge, rebase or cherry-pick that has stopped: a commit now would land
// in the middle of it.
function inProgress(dir) {
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
    const file = must(dir, ['rev-parse', '--git-path', name]).trim();
    if (fs.existsSync(path.isAbsolute(file) ? file : path.join(dir, file))) return name;
  }
  return null;
}

// Adds the ignore lines the folder's .gitignore lacks, under the comment
// the first time and on their own after that (a record added to the list
// later only needs its `!` line). Returns whether it wrote anything.
function ensureIgnoreLines(dir, lines) {
  const file = path.join(dir, '.gitignore');
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const have = new Set(before.split(/\r?\n/).map((line) => line.trim()));
  const missing = lines.filter((line) => !have.has(line));
  if (!missing.length) return false;
  const gap = before === '' || before.endsWith('\n') ? '' : '\n';
  const block = have.has(IGNORE_COMMENT) ? missing : [...(before === '' ? [] : ['']), IGNORE_COMMENT, ...missing];
  fs.writeFileSync(file, `${before}${gap}${block.join('\n')}\n`);
  return true;
}

// Has git leave a file out, where nothing does yet: in the repository's own
// list of what to leave out, which isn't committed.
function keepOut(dir, file) {
  if (!ignored(dir, file)) {
    const list = path.resolve(dir, must(dir, ['rev-parse', '--git-path', 'info/exclude']).trim());
    fs.mkdirSync(path.dirname(list), { recursive: true });
    const before = fs.existsSync(list) ? fs.readFileSync(list, 'utf8') : '';
    fs.writeFileSync(list, `${before}${before === '' || before.endsWith('\n') ? '' : '\n'}/${must(dir, ['rev-parse', '--show-prefix']).trim()}${file}\n`);
  }
  if (!ignored(dir, file) || tracked(dir, file)) throw new Error(`git doesn't ignore ${file}, and the words shown would be written there. Nothing was written or committed.`);
}

// Commits these texts as those files, { path in the folder: text, or null for
// one that is gone }, whatever is on disk or staged. Returns the commit's
// short id, or null when git has them as they are.
function commitTexts(dir, texts, message) {
  const prefix = must(dir, ['rev-parse', '--show-prefix']).trim();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-records-index-'));
  const env = { GIT_INDEX_FILE: path.join(temp, 'index') };
  try {
    const changes = Object.entries(texts).map(([file, text]) => (text === null
      ? ['update-index', '--force-remove', '--', file]
      : ['update-index', '--add', '--cacheinfo', `100644,${must(dir, ['hash-object', '-w', `--path=${file}`, '--stdin'], { input: text }).trim()},${prefix}${file}`]));
    must(dir, ['read-tree', git(dir, ['rev-parse', '-q', '--verify', 'HEAD']).code === 0 ? 'HEAD' : '--empty'], { env });
    for (const change of changes) must(dir, change, { env });
    const same = git(dir, ['diff', '--cached', '--quiet', '--', ...Object.keys(texts)], { env }).code === 0;
    if (!same) must(dir, ['commit', '-q', '-m', message], { env });
    // what was staged of these files gives way to what is committed
    for (const change of changes) must(dir, change);
    return same ? null : must(dir, ['rev-parse', '--short', 'HEAD']).trim();
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

// Whether the folder's .gitignore has this script's block already.
const hasOwnBlock = (dir) => {
  const file = path.join(dir, '.gitignore');
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').split(/\r?\n/).some((line) => line.trim() === IGNORE_COMMENT);
};

const PROVENANCE = 'review/provenance.yaml';
export const OPEN_DECISIONS = 'review/findings-provenance.yaml';

/** The words shown and not committed yet, by the file they are for. */
export const SHOWN = 'review/shown-words.yaml';
const ANSWERS = 'review/answers.yaml';
const ATTENTION = 'review/attention.json';
const ADDRESS = ['note', 'on', 'at', 'finding'];
// what the reviewer said, and what became of it; without the rest an entry is no verdict
const SAID = ['verdict', 'answer', 'comment', 'decision'];
const KEPT = [...SAID, 'verdict-of', 'verdict-at', 'outcome', 'status'];
const WORDS = ['comment', 'answer', 'decision', 'outcome'];
const VERDICTS_HEADER = "# The reviewer's last verdict on each item, kept by commit-records.mjs from\n# review/answers.yaml, where they are taken out once they're applied.\n";
/** What the review server writes at the top of the ticks file. */
const TICKS_HEADER = ['# The reviewer\'s "cases checked" ticks, written by the review server. A record:', '# commit it with the review. reviewed-hash is what the tick covers, as it read then.'];
const COMMENTS = 'comments';
const TOP = 'the top of the file';
const ORIGINS = ['told', 'built-on', 'own', 'from-solution', 'specialist'];
const SUM = /^[\w-]{16}$/;
const FILE_SUM = /^[0-9a-f]{64}$/;
const NAME = /^[\w@/.-]{1,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/;

const need = createRequire(import.meta.url);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const textOf = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
const nameOf = (e) => {
  const field = ADDRESS.find((k) => e[k] != null);
  return field ? `${field}: ${e[field]}` : null;
};

// The entries of a record file's text, as { entries: a map by name, said:
// what it says beside them (comments, and YAML's other places for words) }.
const FORMATS = {
  yaml: (text, file, key) => {
    const { Parser, parseDocument, isMap } = need('yaml');
    const doc = parseDocument(text);
    if (doc.errors.length || (doc.contents && !isMap(doc.contents))) throw new Error(`${file} can't be read as a mapping${key ? ` with a list of ${key}` : ' of entries'}. Nothing was moved or committed.`);
    const said = [];
    const walk = (token) => {
      if (Array.isArray(token)) token.forEach(walk);
      else if (isObject(token)) {
        if (['comment', 'anchor', 'tag', 'directive'].includes(token.type)) said.push(token.source.trim());
        Object.values(token).forEach(walk);
      }
    };
    walk([...new Parser().parse(text)]);
    return { doc, data: doc.toJS() ?? {}, said };
  },
  mapping: (text, file) => {
    const { data, said } = FORMATS.yaml(text, file);
    return { entries: new Map(Object.entries(data)), said };
  },
  ticks: (text, file) => {
    const { data, said } = FORMATS.yaml(text, file, 'ticks');
    const { ticks = [], ...rest } = data;
    if (!Array.isArray(ticks)) throw new Error(`${file} can't be read as a list of ticks. Nothing was committed.`);
    const entries = new Map(ticks.map((t, i) => [(isObject(t) && nameOf(t)) || `entry ${i + 1}`, t]));
    if (Object.keys(rest).length) entries.set(TOP, rest);
    return { entries, said: said.filter((c) => !TICKS_HEADER.includes(c)) };
  },
  ratings: (text, file) => {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      // said below
    }
    if (!isObject(data) || (data.items !== undefined && !isObject(data.items))) throw new Error(`${file} can't be read as ratings. Nothing was committed.`);
    const { items = {}, ...rest } = data;
    return { entries: new Map([...(Object.keys(rest).length ? [[TOP, rest]] : []), ...Object.entries(items)]), said: [] };
  },
};
// The text of a record file with these entries; `had`: the text git has, whose comments stay.
const WRITTEN = {
  mapping: (entries, had) => {
    const { parseDocument, stringify } = need('yaml');
    const data = Object.fromEntries(entries);
    if (!had) return stringify(data, { lineWidth: 0 });
    const doc = parseDocument(had);
    const was = doc.toJS() ?? {};
    for (const key of Object.keys(was)) if (!entries.has(key)) doc.delete(key);
    for (const [key, value] of entries) if (!same(was[key], value)) doc.set(key, doc.createNode(value));
    return doc.toString({ lineWidth: 0 });
  },
  ticks: (entries) => `${TICKS_HEADER.join('\n')}\n${need('yaml').stringify({ ...entries.get(TOP), ticks: [...entries].filter(([name]) => name !== TOP).map(([, t]) => t) }, { lineWidth: 70 })}`,
  ratings: (entries) => `${JSON.stringify({ ...entries.get(TOP), ...([...entries.keys()].some((name) => name !== TOP) ? { items: Object.fromEntries([...entries].filter(([name]) => name !== TOP)) } : {}) }, null, 2)}\n`,
};
/** Whether JSON holds nothing its data doesn't, such as a key given twice. */
const tidy = (text) => text.replace(/("(?:[^"\\]|\\.)*")|\s+/g, '$1') === JSON.stringify(JSON.parse(text));

// Why something can't go into git, or null: `find` tells whether an address is
// real; the rest is as commitRecords has it.
function rules({ settled, unsettled, open, targets, requirements }) {
  const { findTarget, VERDICTS: GIVEN, OUTCOME_STATUSES, ANSWERED } = targets ? { ...need('review-viewer/review-address.mjs'), ...need('review-viewer/review-files.mjs') } : {};
  const about = (x, y) => x === y || x.startsWith(`${y}.`) || y.startsWith(`${x}.`);
  const real = (address) => !findTarget({ notes: [], items: [], walkthrough: [], ...targets }, address).error;
  const isItem = (key) => (key.startsWith('finding:') ? real({ finding: key.slice('finding:'.length) }) : real({ note: key }) || real({ on: key }));
  const isSum = (v) => typeof v === 'string' && SUM.test(v);
  // what an address and an entry's other fields have to be
  const UNTOLD = "it can't be told whether there is such an item: the contract can't be read";
  const misaddressed = (e) => {
    if (!targets) return UNTOLD;
    return real(e) ? null : 'nothing in the contract or its review has that address';
  };
  // of an entry on `item`, whatever file it is in; `bare`: it says something without words too, as a verdict does
  const heldBack = ({ item, finding = null, at = null, worded = false, bare = false }) => {
    if (finding != null && !settled.has(finding)) return unsettled.get(finding) ?? "the finding isn't fixed or moot";
    if (at === 'findings') return 'it is on the findings as a list';
    if (finding == null && item && (worded || bare) && open?.some((f) => f.breaks != null && about(String(f.breaks), item))) return 'an open finding is about this';
    if (!worded) return null;
    if (!open) return "it can't be told whether a finding is open, and the words may describe one";
    return open.length ? 'a finding is open, and the words may describe it' : null;
  };
  return {
    verdict: (e) => {
      const wrong = misaddressed(e)
        ?? (e.verdict != null && !GIVEN.includes(e.verdict) ? "its verdict isn't one the review page gives" : null)
        ?? (e.status != null && ![...OUTCOME_STATUSES, ANSWERED].includes(e.status) ? "its status isn't one an outcome has" : null)
        ?? (e['verdict-of'] != null && !isSum(e['verdict-of']) && !(isObject(e['verdict-of']) && Object.entries(e['verdict-of']).every(([id, sum]) => real({ finding: id }) && isSum(sum))) ? "its verdict-of isn't a sum" : null)
        ?? (e['verdict-at'] != null && !TIME.test(textOf(e['verdict-at'])) ? "its verdict-at isn't a time" : null);
      if (wrong) return { why: wrong, nameless: misaddressed(e) !== null };
      const worded = WORDS.some((k) => e[k] != null);
      const why = heldBack({ item: String(e.note ?? e.on ?? e.at ?? ''), finding: e.finding ?? null, at: e.at, worded, bare: true })
        ?? (worded && e.outcome == null ? 'it has no outcome yet, so what it describes may still be so' : null);
      return { why, worded };
    },
    mapping: (key, value) => {
      if (key === COMMENTS) return { why: heldBack({ worded: true }), worded: true };
      if (!targets) return { why: UNTOLD, nameless: true };
      if (!isItem(key)) return { why: 'nothing in the contract or its review has that name', nameless: true };
      const finding = key.startsWith('finding:') ? key.slice('finding:'.length) : null;
      const FIXED = {
        origin: (v) => ORIGINS.includes(v),
        requirements: (v) => Array.isArray(v) && v.every((r) => requirements?.has(r)),
        on: (v) => typeof v === 'string' && isItem(v),
        date: (v) => DAY.test(textOf(v)),
        of: isSum,
      };
      const worded = !isObject(value) || Object.entries(value).some(([k, v]) => !FIXED[k]?.(v));
      return { why: heldBack({ item: key, finding, worded }), worded };
    },
    ratings: (key, value) => {
      if (key === TOP) {
        const FIXED = { version: Number.isInteger, reviewer: (v) => NAME.test(v), skill: (v) => NAME.test(v), scope: (v) => NAME.test(v), rated: (v) => TIME.test(v), of: (v) => FILE_SUM.test(v) };
        const worded = Object.entries(value).some(([k, v]) => !FIXED[k]?.(v));
        return { why: heldBack({ worded }), worded };
      }
      if (!targets) return { why: UNTOLD, nameless: true };
      if (!isItem(key)) return { why: 'nothing in the contract or its review has that name', nameless: true };
      return { why: heldBack({ item: key, worded: true }), worded: true };
    },
    ticks: (key, value) => {
      if (key === COMMENTS) return { why: heldBack({ worded: true }), worded: true };
      if (key === TOP) return { why: "it isn't something the review page writes" };
      const { cases, 'reviewed-hash': sum, ...address } = isObject(value) ? value : {};
      if (targets && (cases !== 'reviewed' || (sum != null && !isSum(sum)) || misaddressed(address) || Object.keys(address).length !== 1)) return { why: "it isn't something the review page writes", nameless: true };
      return { why: targets ? heldBack({ item: String(address.note ?? address.on ?? address.at ?? ''), finding: address.finding ?? null, at: address.at }) : UNTOLD, nameless: !targets };
    },
  };
}
const UNREAD = 'nobody has read the words yet: run --show-verdicts, read them, then --with-text';

// What of a package's records may go into git. Writes nothing. Returns
//   texts     { record: the text to commit, null for one that is gone }
//   held      the lines on what is held back
//   words     what may go in once it is read, by file, as SHOWN has it
//   finish()  brings the files on disk in line, once `texts` are committed
//   moved     the decisions that finish() moves to the provenance record
function readRecords(dir, options) {
  const { settled, show, withText } = options;
  const { parse, parseDocument, stringify } = need('yaml');
  const at = (file) => path.join(dir, file);
  const onDisk = (file) => (fs.existsSync(at(file)) ? fs.readFileSync(at(file), 'utf8') : null);
  const inHead = (file) => {
    const head = git(dir, ['show', `HEAD:./${file}`]);
    return head.code === 0 ? head.out : null;
  };
  const listIn = (text, file, key) => {
    let list;
    try {
      list = parse(text)?.[key];
    } catch {
      // said below
    }
    if (!Array.isArray(list)) throw new Error(`${file} can't be read as a list of ${key}. Nothing was committed.`);
    return list;
  };
  const why = rules(options);
  const shown = (onDisk(SHOWN) && parse(onDisk(SHOWN))) || {};
  const words = {};
  const texts = {};
  const holds = new Map(); // file and why -> what is held there
  const hold = (file, name, because) => {
    const key = JSON.stringify([file, because]);
    holds.set(key, [...(holds.get(key) ?? []), name]);
  };
  // Whether an entry that differs from what git has may go in now; one that has only to be read is kept in `words`.
  const passes = (file, name, value, { why: because, worded, nameless }, place = name) => {
    if (because) {
      hold(file, nameless ? place : name, because);
      return false;
    }
    if (!worded) return true;
    if (withText && same(shown[file]?.[name], value)) return true;
    if (show) (words[file] ??= {})[name] = value;
    else hold(file, name, UNREAD);
    return false;
  };

  // ---- Provenance, ratings and ticks
  const open = onDisk(OPEN_DECISIONS);
  const decisions = open === null ? new Map() : FORMATS.mapping(open, OPEN_DECISIONS).entries;
  const moved = new Map();
  for (const [key, entry] of decisions) {
    const id = key.startsWith('finding:') ? key.slice('finding:'.length) : null;
    if (id === null || (!settled.has(id) && !options.unsettled.has(id))) continue;
    if (passes(OPEN_DECISIONS, key, entry, { ...why.mapping(key, entry), worded: true })) moved.set(key, entry);
  }
  const provenance = () => {
    const text = onDisk(PROVENANCE);
    if (!moved.size) return text;
    const had = text ?? '';
    const { doc, data } = FORMATS.yaml(had, PROVENANCE);
    if (!doc.contents?.flow && ![...moved.keys()].some((k) => k in data)) return `${had}${!had || had.endsWith('\n') ? '' : '\n'}${stringify(Object.fromEntries(moved), { lineWidth: 0 })}`; // every other byte as it was
    for (const [key, entry] of moved) doc.set(key, doc.createNode(entry));
    return doc.toString({ lineWidth: 0 });
  };
  for (const [file, format, text] of [[PROVENANCE, 'mapping', provenance()], [ATTENTION, 'ratings', onDisk(ATTENTION)], [TICKS, 'ticks', onDisk(TICKS)]]) {
    const had = inHead(file);
    if (text === null) {
      if (had !== null || tracked(dir, file)) texts[file] = null;
      continue;
    }
    const now = FORMATS[format](text, file);
    let was = { entries: new Map(), said: [] };
    if (had !== null) was = FORMATS[format](had, `${file} as committed`);
    const goes = new Map();
    let held = false;
    let place = 0;
    for (const [name, value] of now.entries) {
      place += 1;
      const before = was.entries.get(name);
      if (same(before, value) || moved.has(name) || passes(file, name, value, why[format](name, value), `entry ${place}`)) goes.set(name, value);
      else {
        held = true;
        if (before !== undefined) goes.set(name, before);
      }
    }
    const said = now.said.filter((c) => !was.said.includes(c));
    if (said.length && !passes(file, COMMENTS, said, why[format](COMMENTS, said))) held = true;
    if (!held) texts[file] = format === 'ratings' && !tidy(text) ? WRITTEN[format](goes) : text;
    else if (had !== null && same([...goes], [...was.entries])) texts[file] = had;
    else if (had !== null || [...goes.keys()].some((name) => name !== TOP)) texts[file] = WRITTEN[format](goes, had);
  }

  // ---- Verdicts
  const had = inHead(VERDICTS);
  const byName = (list) => new Map(list.filter(isObject).map((e) => [nameOf(e), e]));
  const committed = byName(had === null ? [] : listIn(had, `${VERDICTS} as committed`, 'verdicts'));
  const file = onDisk(VERDICTS) === null ? new Map() : byName(listIn(onDisk(VERDICTS), VERDICTS, 'verdicts'));
  const answers = new Map();
  const answersText = onDisk(ANSWERS);
  (answersText === null ? [] : listIn(answersText, ANSWERS, 'answers')).forEach((e, i) => {
    if (!isObject(e) || !SAID.some((k) => e[k] != null)) return;
    const entry = Object.fromEntries([...ADDRESS, ...KEPT].filter((k) => e[k] != null).map((k) => [k, e[k]]));
    if (nameOf(entry)) answers.set(nameOf(entry), { entry, place: `entry ${i + 1} of ${ANSWERS}` });
  });
  const verdicts = new Map(committed);
  const waiting = new Map(); // on disk only here, and held: it stays there
  // The last word on each: the answers, then what was shown and has been taken out of them since, then the file.
  const candidates = new Map([
    ...[...file].filter(([name, e]) => !same(committed.get(name), e)).map(([name, entry], i) => [name, { entry, place: `entry ${i + 1} of ${VERDICTS}`, from: 'file' }]),
    ...Object.entries(shown[VERDICTS] ?? {}).map(([name, entry], i) => [name, { entry, place: `entry ${i + 1} of ${SHOWN}`, from: 'shown' }]),
    ...answers,
  ]);
  const kept = {}; // shown before, held now, and nowhere else
  for (const [name, { entry, place, from }] of candidates) {
    if (same(committed.get(name), entry)) continue;
    if (passes(VERDICTS, name, entry, why.verdict(entry), place)) verdicts.set(name, entry);
    else if (from === 'shown') kept[name] = entry;
    else if (from === 'file' && !words[VERDICTS]?.[name]) waiting.set(name, entry);
  }
  const verdictsText = (map) => VERDICTS_HEADER + stringify({ verdicts: [...map.values()] }, { lineWidth: 0 });
  if (!same([...verdicts], [...committed])) texts[VERDICTS] = verdictsText(verdicts);
  else if (had !== null) texts[VERDICTS] = had;

  const lines = [...holds].flatMap(([key, names]) => {
    const [where, because] = JSON.parse(key);
    if (where === VERDICTS) return names.map((name) => `HELD ${name} (${because})`);
    return [`HELD ${where}: ${names.length > 6 ? `${names.length} entries` : names.join(', ')} (${because})`];
  });
  const write = (name, text) => { if (text !== onDisk(name)) fs.writeFileSync(at(name), text); };
  const keepShown = (rest) => {
    if (Object.keys(rest).length) {
      keepOut(dir, SHOWN);
      write(SHOWN, `# What commit-records.mjs --show-verdicts showed, for --with-text to commit.\n# Never check it in: it can describe weaknesses that are still open.\n${stringify(rest, { lineWidth: 0 })}`);
    } else fs.rmSync(at(SHOWN), { force: true });
  };
  const putVerdicts = () => {
    const all = new Map([...verdicts, ...waiting]);
    if (all.size && !same([...all], [...file])) write(VERDICTS, verdictsText(all));
  };
  return {
    texts,
    lines,
    moved: [...moved.keys()],
    detail: Object.keys(words).length ? stringify(words, { lineWidth: 0 }) : '',
    keepWords: () => {
      keepShown({ ...words, ...(Object.keys(kept).length ? { [VERDICTS]: { ...kept, ...words[VERDICTS] } } : {}) });
      putVerdicts();
    },
    finish: () => {
      putVerdicts();
      if (moved.size) {
        fs.writeFileSync(at(PROVENANCE), provenance()); // first, so a decision is never in neither file
        const doc = parseDocument(open);
        for (const key of moved.keys()) doc.delete(key);
        if (doc.contents.items.length) fs.writeFileSync(at(OPEN_DECISIONS), doc.toString({ lineWidth: 0 }));
        else fs.rmSync(at(OPEN_DECISIONS));
      }
      // --with-text used up what it could; what is held stays to be shown again
      if (withText) keepShown(Object.keys(kept).length ? { [VERDICTS]: kept } : {});
    },
  };
}

// For a package: `targets`, what the review page can hold a record of, and
// `requirements`, the keys of those the contract serves; `settled`: the ids of
// the findings that are settled; `unsettled`: a map of those that are fixed or
// moot and aren't, with why; `open`: every finding that isn't settled, as
// [{ id, breaks }]. Left out, it is not known. `show` and `withText`: the two
// steps for words.
export function commitRecords(folder, options = {}) {
  const kind = options.kind ?? kindOf(folder);
  if (!KINDS[kind]) throw new Error(`Unknown kind ${kind}: use ${Object.keys(KINDS).join(' or ')}.`);
  const {
    message = KINDS[kind].message,
    records = KINDS[kind].records,
    ignoreLines = KINDS[kind].ignoreLines,
    targets = null,
    requirements = null,
    settled = new Set(),
    unsettled = new Map(),
    open = null,
    show = false,
    withText = false,
  } = options;
  const { what } = KINDS[kind];
  const dir = path.resolve(folder);
  const notes = [];
  if (!fs.existsSync(dir)) throw new Error(`No such folder: ${dir}`);
  if (git(dir, ['rev-parse', '--is-inside-work-tree']).code !== 0) {
    return { status: 'NO-HISTORY', detail: `${dir} is not in a git repository`, notes };
  }
  // A path inside spec/, so `spec/`, `spec/*` and `spec/**` all count,
  // whether or not the folder exists yet.
  if (ignored(dir, 'spec/contents')) {
    return { status: 'NO-HISTORY', detail: `this repository ignores spec/, so the ${what} and its review records are kept out of it`, notes };
  }
  const stopped = inProgress(dir);
  if (stopped) throw new Error(`A merge, rebase or cherry-pick is in progress in this repository (${stopped}). Finish or abort it, then run this again. Nothing was changed.`);
  const asTheyAre = () => {
    const there = records.filter((record) => fs.existsSync(path.join(dir, record)) || tracked(dir, record));
    return { lines: [], moved: [], finish: () => {}, texts: Object.fromEntries(there.map((record) => [record, fs.existsSync(path.join(dir, record)) ? fs.readFileSync(path.join(dir, record), 'utf8') : null])) };
  };
  const read = kind === 'package' ? readRecords(dir, { targets, requirements, settled, unsettled, open, show, withText }) : asTheyAre();
  notes.push(...read.lines);
  if (show) {
    read.keepWords();
    return { status: 'SHOWN', detail: read.detail, notes };
  }
  // A record that is gone from disk but still tracked counts: its deletion
  // is committed, so git doesn't keep answers that were applied and removed.
  const present = records.filter((record) => read.texts[record] !== undefined);
  if (!present.length && !read.lines.length) return { status: 'UNCHANGED', detail: '(no review records written yet)', notes };

  // Never fold the person's uncommitted edits to the ignore file into this
  // commit. Where the block is this script's own, a record added to the
  // list since gets its line before anything is checked, or the block's
  // `review/*` would keep it out.
  const ignoreClean = !ignoreLines || must(dir, ['status', '--porcelain', '--', '.gitignore']).trim() === '';
  const ownBlock = Boolean(ignoreLines) && hasOwnBlock(dir);
  let wroteIgnore = ownBlock && ensureIgnoreLines(dir, ignoreLines);

  const kept = present.filter((record) => !ignored(dir, record));
  for (const record of present) {
    if (!kept.includes(record)) notes.push(`IGNORED ${record} (the repository's ignore rules keep it out)`);
  }
  if (present.length && !kept.length) {
    read.finish();
    return { status: 'NO-HISTORY', detail: `this repository's ignore rules keep the review records out (review/ is ignored), though not the ${what}`, notes };
  }

  const paths = [...kept];
  // Leave the ignore file alone where the repository already has its own
  // rule for a record.
  if (ignoreLines && !ownBlock && kept.length === present.length) wroteIgnore = ensureIgnoreLines(dir, ignoreLines);
  if (wroteIgnore) {
    if (ignoreClean) paths.push('.gitignore');
    else notes.push('NOTE .gitignore had uncommitted changes, so the lines added to it are left for you to commit');
  }

  if (fs.existsSync(path.join(dir, OPEN_DECISIONS)) && (!ignored(dir, OPEN_DECISIONS) || tracked(dir, OPEN_DECISIONS))) notes.push(`NOTE git doesn't ignore ${OPEN_DECISIONS}, which may describe open weaknesses: ignore it, and don't commit it`);

  const sha = paths.length ? commitTexts(dir, Object.fromEntries(paths.map((file) => [file, file === '.gitignore' ? fs.readFileSync(path.join(dir, file), 'utf8') : read.texts[file]])), message) : null;
  read.finish();
  for (const key of read.moved) notes.push(`MOVED ${key} to ${PROVENANCE} (it's settled)`);
  return sha ? { status: 'COMMITTED', detail: `${sha} ${paths.join(' ')}`, notes } : { status: 'UNCHANGED', notes };
}

// What commitRecords goes by, read from the package: what there is to have a
// record of, and which findings are settled. Whatever can't be told is left
// out, and then holds the words back.
async function packageNow(dir) {
  const out = {};
  try {
    const { default: adapter } = await import('./review-adapter.mjs');
    const { model } = adapter.load(path.resolve(dir));
    out.targets = adapter.targets(model);
    out.requirements = new Set(model.requirements.keys());
    if (!fs.existsSync(path.join(path.resolve(dir), 'review/findings.yaml'))) return out;
    const { findingStanding } = await import('./finding-standing.mjs');
    const { findings, broken } = await findingStanding(dir);
    if (broken.length) return out;
    out.settled = new Set(findings.filter((f) => f.settled).map((f) => f.id));
    out.unsettled = new Map(findings.filter((f) => f.unsettled).map((f) => [f.id, f.unsettled]));
    out.open = findings.filter((f) => !f.settled).map(({ id, breaks }) => ({ id, breaks }));
  } catch {
    // what is missing says so
  }
  return out;
}

export async function runCli(argv, options) {
  const args = argv.slice(2);
  let message;
  let kind;
  const rest = [];
  let show = false;
  let withText = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-m' || args[i] === '--message') message = args[++i];
    else if (args[i] === '--kind') kind = args[++i];
    else if (args[i].startsWith('--kind=')) kind = args[i].slice('--kind='.length);
    else if (args[i] === '--show-verdicts') show = true;
    else if (args[i] === '--with-text') withText = true;
    else rest.push(args[i]);
  }
  if (rest.length !== 1 || rest[0].startsWith('--') || (show && withText) || (message !== undefined && !message) || (kind !== undefined && !KINDS[kind])) {
    console.error('Usage: node commit-records.mjs <folder> [--kind package|plan] [-m "<message>"] [--show-verdicts | --with-text]');
    return 2;
  }
  try {
    kind ??= kindOf(rest[0]);
    if (kind !== 'package' && (show || withText)) throw new Error("Only a package's words are shown first; a solution folder's records are committed as they are.");
    const result = commitRecords(rest[0], { kind, show, withText, ...(kind === 'package' ? await packageNow(rest[0]) : {}), ...options, ...(message ? { message } : {}) });
    for (const note of result.notes) console.log(note);
    if (result.status === 'SHOWN') {
      if (result.detail) console.log(result.detail.trimEnd());
      console.log(result.detail ? `SHOWN ${SHOWN} (nothing was committed)` : 'SHOWN (no words to read: nothing was committed)');
      return 0;
    }
    console.log(result.detail ? `${result.status} ${result.detail}` : result.status);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

// The real path, so it also runs when started through a link to the
// skill's folder.
const startedAs = process.argv[1] && fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : '';
if (startedAs && import.meta.url === pathToFileURL(startedAs).href) {
  process.exitCode = await runCli(process.argv);
}
