#!/usr/bin/env node
// Commits a package's review records, and keeps its review working files out
// of git. Whoever applies a review's answers in a package runs this script.
//
//   node commit-records.mjs <package> [-m "<message>"]
//                           [--show-verdicts [--take-back "<name>"]...
//                            | --with-text [--leave-out "<name>"]...]
//
// The records are what a later run or a later reader needs and nothing can
// rebuild. Which files they are is set in one place, RECORDS below:
// review/provenance.yaml (where each item came from), review/attention.json
// (the ratings a re-rating starts from), the reviewer's ticks file, and
// review/verdicts.yaml (their verdicts, which are taken out of
// review/answers.yaml once they're applied). Everything else in
// review/, and findings/, is working state: answers and
// questions that are applied and removed, the server's own files, a
// reviewer's findings list that each review run replaces. The package's
// .gitignore gets the lines that keep it out.
//
// A solution folder (one with spec/solution-spec.yaml or its draft, or asked
// for with --kind plan) is refused: solution-planner commits a plan's records
// with a script of its own, which knows what in them has to be held.
//
// Words in a record can describe a weakness that is still open, on whatever
// item they stand, and this can't tell: a comment and its outcome, a decision,
// what an agent added, why an item is rated as it is, a comment in the file.
// So what a package's records say in words is committed in two steps:
//
//   --show-verdicts   prints the words that would go in and keeps them in
//                     review/shown-words.yaml, which git never gets. It
//                     commits nothing, so that someone can read them first
//   --with-text       commits the words that were shown, as they were shown,
//                     but for the entries named with --leave-out: git keeps
//                     what it had of those. They stay out, whoever reads the
//                     words next, until they change or are shown again with
//                     --take-back. review/left-out.yaml, which git never gets,
//                     has their names, and sums instead of their words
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
// A finding that was logged, left as it is on purpose, holds only what is said
// on it. The rest is for the reader, who gets every logged finding with
// --show-verdicts, and a bare verdict on the item it is about is read as well.
// A check that is owed (owed-checks.mjs) holds nothing, and is read beside too.
//
// A decision on a finding is in a file git never gets while the finding is
// open, review/findings-provenance.yaml. Once the finding is settled, this
// moves the entry to the provenance record as its words are committed.
//
// A package's verdicts are copied here, from review/answers.yaml to
// review/verdicts.yaml: the last one on each item, kept after it is applied
// and removed.
//
// Every run in a git repository, one that commits nothing included, leaves git
// ignoring the rest of review/ and findings/ (in .git/info/exclude where the
// .gitignore doesn't say so yet) and a pre-commit hook in the clone, for all
// its worktrees, that refuses any other commit of this package's records
// (record-hook.mjs). A repository with hooks of its own keeps them as they
// are. What it couldn't do it says in a NOTE.
//
// It commits only the records (and the .gitignore lines it adds), whatever
// else is staged or changed, so it is safe to run while a contract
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
// repository that ignores spec/ keeps the contract out on purpose,
// and the records stay out with it.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OURS, putHook } from './record-hook.mjs';

// To add a record file, add it here and nowhere else: the package's
// .gitignore lines are made from this list.
// TICKS is the reviewer's "cases reviewed" ticks, which review-viewer
// (v0.21.0 on) keeps in a file of their own, written only by its server.
export const TICKS = 'review/ticks.yaml';
export const VERDICTS = 'review/verdicts.yaml';
// NOTED is what goes-ahead.mjs keeps of the items there were, without which a
// clone couldn't tell that one was taken out.
export const NOTED = 'review/rated-contract.json';
export const RECORDS = ['review/provenance.yaml', 'review/attention.json', VERDICTS, TICKS, NOTED];

// `review/*` and not `review/`, or the records could not be re-included.
export const IGNORE_LINES = ['review/*', ...RECORDS.map((record) => `!${record}`), 'findings/'];

const isPlan = (folder) => ['spec/solution-spec.yaml', 'spec/solution-spec.draft.yaml'].some((file) => fs.existsSync(path.join(path.resolve(folder), file)));
const NOT_A_PLAN = "A solution folder's records are committed with solution-planner's own script: node <solution-planner>/scripts/commit-records.mjs <solution folder>. This one is for packages. Nothing was committed.";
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

// Adds lines about this folder to the repository's own list of what to leave
// out, which isn't committed.
function exclude(dir, lines) {
  const list = path.resolve(dir, must(dir, ['rev-parse', '--git-path', 'info/exclude']).trim());
  fs.mkdirSync(path.dirname(list), { recursive: true });
  const before = fs.existsSync(list) ? fs.readFileSync(list, 'utf8') : '';
  const prefix = must(dir, ['rev-parse', '--show-prefix']).trim().replace(/[\\*?[\]]/g, '\\$&');
  const all = lines.map((line) => (line.startsWith('!') ? `!/${prefix}${line.slice(1)}` : `/${prefix}${line}`));
  if (before.endsWith(`${all.join('\n')}\n`)) return;
  fs.writeFileSync(list, `${before}${before === '' || before.endsWith('\n') ? '' : '\n'}${all.join('\n')}\n`);
}

// Has git leave a file out, where nothing does yet.
function keepOut(dir, file) {
  if (!ignored(dir, file)) exclude(dir, [file]);
  if (!ignored(dir, file) || tracked(dir, file)) throw new Error(`git doesn't ignore ${file}, which is about words that may describe an open weakness. Nothing was written or committed.`);
}

/** Has git leave a file out, in a folder that is in a repository. */
export function leaveOutOfGit(dir, file) {
  if (git(dir, ['rev-parse', '--is-inside-work-tree']).code === 0) keepOut(dir, file);
}

// What every run leaves in place in a repository: git ignores all of review/
// but the records (them too where the contract is kept out), and the hook
// refuses any other commit of those. Returns a NOTE for what couldn't be done.
function protect(dir, { lines, records }) {
  const notes = [];
  const takes = () => must(dir, ['-c', 'core.quotePath=false', 'ls-files', '--cached', '--others', '--exclude-standard', '--', 'review', 'findings']).split('\n').filter((f) => f && !records.includes(f));
  const guarded = ['review/any-other-file', 'findings/any-file', ...(records.length ? [] : RECORDS)];
  if (lines && git(dir, ['check-ignore', '--', ...guarded]).out.trim().split('\n').length < guarded.length) exclude(dir, lines);
  const taken = takes();
  if (taken.length) notes.push(`NOTE git doesn't ignore ${taken.length > 6 ? `${taken.length} files in review/ or findings/` : taken.join(', ')}, which may describe open weaknesses: take them out of git and have it ignore them`);
  const ownPath = git(dir, ['config', 'core.hooksPath']).out.trim() !== '';
  const file = path.join(path.resolve(dir, must(dir, ['rev-parse', '--git-path', 'hooks']).trim()), 'pre-commit');
  const without = putHook({ file, ownPath, prefix: must(dir, ['rev-parse', '--show-prefix']).trim(), records: RECORDS });
  if (without) notes.push(`NOTE nothing stops an ordinary commit of the review records in this clone, because ${without}: commit by naming files, never everything that changed`);
  return notes;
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
    if (!same) must(dir, ['commit', '-q', '-m', message], { env: { ...env, ...OURS } });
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
/** What a reader left out, by file and name: the entry's sum, or null once it was taken back. */
export const LEFT_OUT = 'review/left-out.yaml';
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
// A sum of what an entry was made on. A capital or a digit tells it from a word, and one real sum in half a million
// has neither: its entry is held like any other that can't be checked, and stays in its file.
const SUM = /^(?=.*[A-Z0-9])[\w-]{16}$/;
const FILE_SUM = /^[0-9a-f]{64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/;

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
  list: (text, file, key, header) => {
    const { data, said } = FORMATS.yaml(text, file, key);
    const { [key]: list = [], ...rest } = data;
    if (!Array.isArray(list)) throw new Error(`${file} can't be read as a list of ${key}. Nothing was committed.`);
    // one that repeats a name is an entry of its own, so that it is looked at too
    const entries = new Map();
    list.forEach((t, i) => {
      const name = (isObject(t) && nameOf(t)) || `entry ${i + 1}`;
      entries.set(entries.has(name) ? `entry ${i + 1}, ${name}` : name, t);
    });
    if (Object.keys(rest).length) entries.set(TOP, rest);
    return { entries, said: said.filter((c) => !header.includes(c)) };
  },
  ticks: (text, file) => FORMATS.list(text, file, 'ticks', TICKS_HEADER),
  verdicts: (text, file) => FORMATS.list(text, file, 'verdicts', VERDICTS_HEADER.split('\n')),
  noted: (text, file) => FORMATS.ratings(text, file),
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
const FORMAT_OF = { [PROVENANCE]: 'mapping', [ATTENTION]: 'ratings', [NOTED]: 'noted', [TICKS]: 'ticks', [VERDICTS]: 'verdicts' };
/** What a record file says, as FORMATS has it. `file`: its path, wherever its package is. */
export function entriesOf(file, text) {
  return FORMATS[FORMAT_OF[file.split('/').slice(-2).join('/')]](text, file);
}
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
  noted: (entries) => WRITTEN.ratings(entries),
};
/** Whether JSON holds nothing its data doesn't, such as a key given twice. */
export const tidy = (text) => text.replace(/("(?:[^"\\]|\\.)*")|\s+/g, '$1') === JSON.stringify(JSON.parse(text));

// Why something can't go into git, or null: `find` tells whether an address is
// real; the rest is as commitRecords has it.
function rules({ settled, unsettled, open, targets, requirements, named }) {
  const { findTarget, VERDICTS: GIVEN, OUTCOME_STATUSES, ANSWERED } = targets ? { ...need('review-viewer/review-address.mjs'), ...need('review-viewer/review-files.mjs') } : {};
  const about = (x, y) => x === y || x.startsWith(`${y}.`) || y.startsWith(`${x}.`);
  const real = (address) => !findTarget({ notes: [], items: [], walkthrough: [], ...targets }, address).error;
  const isItem = (key) => (key.startsWith('finding:') ? real({ finding: key.slice('finding:'.length) }) : real({ note: key }) || real({ on: key }));
  // a finding's id is words too, so one that isn't settled is named nowhere
  const isSettled = (id) => settled.has(id) && real({ finding: id });
  const unchecked = (checks, value) => Object.entries(value).some(([k, v]) => !(Object.hasOwn(checks, k) && checks[k](v)));
  const ABOUT = "an open finding, or something the review couldn't check, is about this";
  const isSum = (v) => typeof v === 'string' && SUM.test(v);
  // what an address and an entry's other fields have to be
  const UNTOLD = "it can't be told whether there is such an item: the contract can't be read";
  const misaddressed = (e) => {
    if (!targets) return UNTOLD;
    return real(e) ? null : 'nothing in the contract or its review has that address';
  };
  // of an entry on `item`, whatever file it is in; `bare`: it says something without words too, as a verdict does
  const onItem = (item) => (f) => f.breaks != null && about(String(f.breaks), item);
  const heldBack = ({ item, finding = null, at = null, worded = false, bare = false }) => {
    if (finding != null && !settled.has(finding)) return unsettled.get(finding) ?? "the finding isn't fixed or moot";
    if (at === 'findings') return 'it is on the findings as a list';
    if (finding == null && item && (worded || bare) && open?.some((f) => !f.logged && onItem(item)(f))) return ABOUT;
    if (!worded) return null;
    if (!open) return "it can't be told whether a finding is open, and the words may describe one";
    // one left as it is on purpose leaves the rest to whoever reads it, beside every finding left that way
    if (open.every((f) => f.logged)) return null;
    return open.filter((f) => !f.logged).every((f) => f.unchecked) ? "the review couldn't check everything, and the words may describe what it didn't" : 'a finding is open, and the words may describe it';
  };
  return {
    // `changed`: the reviewer's words changed since the outcome that is there
    verdict: (e, changed = false) => {
      const wrong = misaddressed(e)
        ?? (Object.keys(e).some((k) => ![...ADDRESS, ...KEPT].includes(k)) ? "it has a field the review page doesn't write" : null)
        ?? (e.verdict != null && !GIVEN.includes(e.verdict) ? "its verdict isn't one the review page gives" : null)
        ?? (e.status != null && ![...OUTCOME_STATUSES, ANSWERED].includes(e.status) ? "its status isn't one an outcome has" : null)
        ?? (e['verdict-of'] != null && !isSum(e['verdict-of']) && !(isObject(e['verdict-of']) && Object.entries(e['verdict-of']).every(([id, sum]) => isSettled(id) && isSum(sum))) ? "its verdict-of isn't a sum, or names a finding that isn't settled" : null)
        ?? (e['verdict-at'] != null && !TIME.test(textOf(e['verdict-at'])) ? "its verdict-at isn't a time" : null);
      if (wrong) return { why: wrong, nameless: misaddressed(e) !== null };
      const item = String(e.note ?? e.on ?? e.at ?? '');
      const said = WORDS.some((k) => e[k] != null);
      // a bare one says something too beside a finding that was left as it is
      const worded = said || (item !== '' && Boolean(open?.some((f) => f.logged && onItem(item)(f))));
      const why = heldBack({ item, finding: e.finding ?? null, at: e.at, worded, bare: true })
        ?? (said && e.outcome == null ? 'it has no outcome yet, so what it describes may still be so' : null)
        ?? (changed ? 'its words changed after its outcome, so nobody may have dealt with them: write a new outcome' : null);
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
        on: (v) => typeof v === 'string' && (v.startsWith('finding:') ? isSettled(v.slice('finding:'.length)) : isItem(v)),
        date: (v) => DAY.test(textOf(v)),
        of: isSum,
      };
      const worded = !isObject(value) || unchecked(FIXED, value);
      return { why: heldBack({ item: key, finding, worded }), worded };
    },
    ratings: (key, value) => {
      if (key === TOP) {
        const FIXED = { version: Number.isInteger, reviewer: (v) => named.reviewer.includes(v), skill: (v) => v === 'spec-component', scope: (v) => named.scope.includes(v), rated: (v) => TIME.test(v), of: (v) => FILE_SUM.test(v) };
        const worded = unchecked(FIXED, value);
        return { why: heldBack({ worded }), worded };
      }
      if (!targets) return { why: UNTOLD, nameless: true };
      if (!isItem(key)) return { why: 'nothing in the contract or its review has that name', nameless: true };
      return { why: heldBack({ item: key, worded: true }), worded: true };
    },
    noted: (key, value) => {
      const FIXED = { names: (v) => Array.isArray(v) && v.every((name) => typeof name === 'string' && isItem(name)), gone: (v) => v === null || isSum(v) };
      if (!targets) return { why: UNTOLD, nameless: true };
      if (key === TOP && typeof value.gone === 'string' && !isSum(value.gone)) return { why: "its gone doesn't look like a sum", nameless: true };
      if (key !== TOP || unchecked(FIXED, value)) return { why: "it isn't of the contract as it is now: run goes-ahead.mjs --before-rating again", nameless: true };
      const whys = (value.names ?? []).map((name) => heldBack({ item: name, finding: name.startsWith('finding:') ? name.slice('finding:'.length) : null }));
      return { why: whys.find(Boolean) ?? null, nameless: true };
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
const BESIDE = 'logged findings they were shown with';
const besideName = (f) => `${f.finding ?? 'not-checked'} ${f.of}`;
const BY_READER = 'left out by a reader: it stays out until it changes, or until --show-verdicts --take-back "<name>" shows it again';
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : isObject(v) && !(v instanceof Date) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const entrySum = (v) => createHash('sha256').update(JSON.stringify(sorted(v))).digest('hex');
const UNREAD = 'nobody has read the words yet: run --show-verdicts, read them, then --with-text';

// What of a package's records may go into git. Writes nothing. Returns
//   texts     { record: the text to commit, null for one that is gone }
//   held      the lines on what is held back
//   words     what may go in once it is read, by file, as SHOWN has it
//   finish()  brings the files on disk in line, once `texts` are committed
//   moved     the decisions that finish() moves to the provenance record
function readRecords(dir, options) {
  const { settled, show, withText, leaveOut, takeBack, logged } = options;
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
  const { [BESIDE]: beside = [], ...shown } = (onDisk(SHOWN) && parse(onDisk(SHOWN))) || {};
  // whoever read the words did so beside the findings logged by then, and a later one may be what they describe
  const wasRead = logged.every((f) => beside.includes(besideName(f)));
  const leftText = onDisk(LEFT_OUT);
  const left = leftText === null ? {} : FORMATS.yaml(leftText, LEFT_OUT).data;
  if (!isObject(left) || !Object.values(left).every((names) => isObject(names) && Object.values(names).every((sum) => sum === null || FILE_SUM.test(sum)))) throw new Error(`${LEFT_OUT} can't be read, so it can't be told what a reader left out. Nothing was committed.`);
  const leftOf = (file, name) => (Object.hasOwn(left, file) && Object.hasOwn(left[file], name) ? left[file][name] : undefined);
  const isLeft = (name) => Object.keys(left).some((file) => leftOf(file, name));
  const notLeft = takeBack.filter((name) => !isLeft(name));
  if (notLeft.length) throw new Error(`Nothing was shown: no reader left out ${notLeft.map((name) => `"${name}"`).join(', ')}. ${LEFT_OUT} has the names.`);
  const unknown = leaveOut.filter((name) => !isLeft(name) && !Object.values(shown).some((entries) => Object.hasOwn(entries ?? {}, name)));
  if (unknown.length) throw new Error(`Nothing was committed: --show-verdicts showed nothing with the name ${unknown.map((name) => `"${name}"`).join(', ')}. Give a name as it stands in ${SHOWN}.`);
  for (const name of leaveOut) for (const [file, entries] of Object.entries(shown)) if (Object.hasOwn(entries ?? {}, name)) (left[file] ??= {})[name] = entrySum(entries[name]);
  for (const names of Object.values(left)) for (const name of takeBack) if (names[name]) names[name] = null;
  const words = {};
  const again = []; // among those words, what an earlier reader left out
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
    const was = leftOf(file, name);
    if (was && was === entrySum(value)) {
      hold(file, name, BY_READER);
      return false;
    }
    if (!worded) return true;
    if (withText && wasRead && same(shown[file]?.[name], value)) {
      if (was !== undefined) delete left[file][name];
      return true;
    }
    if (show) {
      (words[file] ??= {})[name] = value;
      if (was !== undefined) again.push(`${file}: ${name} (${was ? 'it changed since' : 'it was taken back'})`);
    } else hold(file, name, UNREAD);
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
  for (const [file, format, text] of [[PROVENANCE, 'mapping', provenance()], [ATTENTION, 'ratings', onDisk(ATTENTION)], [NOTED, 'noted', onDisk(NOTED)], [TICKS, 'ticks', onDisk(TICKS)]]) {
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
    if (!held) texts[file] = file.endsWith('.json') && !tidy(text) ? WRITTEN[format](goes) : text;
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
    // `words-of` says which words the outcome answers, and isn't kept, so it is checked here
    const changed = e.outcome != null && e['words-of'] != null && ![null, e['words-of']].includes(need('review-viewer/review-files.mjs').wordsSum(e));
    if (nameOf(entry)) answers.set(nameOf(entry), { entry, changed, place: `entry ${i + 1} of ${ANSWERS}` });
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
  for (const [name, { entry, place, from, changed = false }] of candidates) {
    if (same(committed.get(name), entry)) continue;
    if (passes(VERDICTS, name, entry, why.verdict(entry, changed), place)) verdicts.set(name, entry);
    else if (from === 'shown' && !leaveOut.includes(name)) kept[name] = entry;
    else if ((from === 'file' || from === 'shown') && !words[VERDICTS]?.[name]) waiting.set(name, entry); // one left out isn't kept as shown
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
      write(SHOWN, `# What commit-records.mjs --show-verdicts showed, for --with-text to commit.\n# Never check it in: it can describe weaknesses that are still open.\n${stringify({ ...rest, ...(show && logged.length ? { [BESIDE]: logged.map(besideName) } : {}) }, { lineWidth: 0 })}`);
    } else fs.rmSync(at(SHOWN), { force: true });
  };
  const keepLeft = () => {
    const rest = Object.fromEntries(Object.entries(left).filter(([, names]) => Object.keys(names).length));
    if (!Object.keys(rest).length) return fs.rmSync(at(LEFT_OUT), { force: true });
    keepOut(dir, LEFT_OUT);
    return write(LEFT_OUT, `# What a reader left out of git with --leave-out, kept by commit-records.mjs.\n# Never check it in: it names entries that may describe an open weakness.\n${stringify(rest, { lineWidth: 0 })}`);
  };
  const putVerdicts = () => {
    const all = new Map([...verdicts, ...waiting]);
    if (all.size && !same([...all], [...file])) write(VERDICTS, verdictsText(all));
  };
  return {
    texts,
    lines,
    moved: [...moved.keys()],
    again,
    detail: Object.keys(words).length ? stringify(words, { lineWidth: 0 }) : '',
    keepWords: () => {
      keepLeft();
      keepShown({ ...words, ...(Object.keys(kept).length ? { [VERDICTS]: { ...kept, ...words[VERDICTS] } } : {}) });
      putVerdicts();
    },
    finish: () => {
      if (withText) keepLeft();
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

// `targets`, what the review page can hold a record of, and
// `requirements`, the keys of those the contract serves; `settled`: the ids of
// the findings that are settled; `unsettled`: a map of those that are fixed or
// moot and aren't, with why; `open`: every finding that isn't settled, as
// [{ id, breaks }], with `logged` for one left as it is and `unchecked` for
// what the review couldn't check. Left out, it is not known. `logged`: what this
// review and earlier ones left as it is, as loggedIn has it, and the checks that
// are owed, which have `not-checked` instead of `finding`. `named`: the names
// the ratings can be for, { scope, reviewer }, a list each. `show` and
// `withText`: the two steps for words, with `takeBack` the names that a reader
// left out before and that are shown again at the first, and `leaveOut` those
// that don't go in at the second.
export function commitRecords(folder, options = {}) {
  if (isPlan(folder)) throw new Error(NOT_A_PLAN);
  const {
    message = "Record where the contract came from, its review ratings and the reviewer's verdicts",
    records = RECORDS,
    ignoreLines = IGNORE_LINES,
    targets = null,
    requirements = null,
    settled = new Set(),
    unsettled = new Map(),
    open = null,
    named = { scope: [], reviewer: [] },
    show = false,
    withText = false,
    leaveOut = [],
    takeBack = [],
    logged = [],
  } = options;
  const dir = path.resolve(folder);
  if (!fs.existsSync(dir)) throw new Error(`No such folder: ${dir}`);
  if (git(dir, ['rev-parse', '--is-inside-work-tree']).code !== 0) {
    return { status: 'NO-HISTORY', detail: `${dir} is not in a git repository`, notes: [] };
  }
  // A path inside spec/, so `spec/`, `spec/*` and `spec/**` all count,
  // whether or not the folder exists yet.
  const noContract = ignored(dir, 'spec/contents');
  const result = commitOrShow(dir, { message, records, ignoreLines, targets, requirements, settled, unsettled, open, named, show, withText, leaveOut, takeBack, logged, noContract });
  result.notes.push(...protect(dir, noContract ? { lines: ['review/', 'findings/'], records: [] } : { lines: ignoreLines, records }));
  return result;
}

function commitOrShow(dir, { message, records, ignoreLines, targets, requirements, settled, unsettled, open, named, show, withText, leaveOut, takeBack, logged, noContract }) {
  const notes = [];
  if (noContract) {
    return { status: 'NO-HISTORY', detail: `this repository ignores spec/, so the contract and its review records are kept out of it`, notes };
  }
  const stopped = inProgress(dir);
  if (stopped) throw new Error(`A merge, rebase or cherry-pick is in progress in this repository (${stopped}). Finish or abort it, then run this again. Nothing was changed.`);
  const read = readRecords(dir, { targets, requirements, settled, unsettled, open, named, show, withText, leaveOut, takeBack, logged });
  notes.push(...read.lines);
  // Held words stay on disk in files git takes, so any commit of those files would put them in git.
  const warn = () => {
    const at = records.filter((r) => fs.existsSync(path.join(dir, r)) && !ignored(dir, r) && must(dir, ['status', '--porcelain', '--', r]).trim() !== '');
    if (at.length && (read.lines.length || show)) notes.push(`NOTE what isn't committed is still in ${at.join(', ')}, and git takes those files: commit other work by naming its files, because \`git commit -a\` or \`git add -A\` would put the held words in git`);
  };
  if (show) {
    read.keepWords();
    warn();
    return { status: 'SHOWN', detail: read.detail, again: read.again, notes };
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
    return { status: 'NO-HISTORY', detail: `this repository's ignore rules keep the review records out (review/ is ignored), though not the contract`, notes };
  }

  const paths = [...kept];
  // Leave the ignore file alone where the repository already has its own
  // rule for a record.
  if (ignoreLines && !ownBlock && kept.length === present.length) wroteIgnore = ensureIgnoreLines(dir, ignoreLines);
  if (wroteIgnore) {
    if (ignoreClean) paths.push('.gitignore');
    else notes.push('NOTE .gitignore had uncommitted changes, so the lines added to it are left for you to commit');
  }

  const sha = paths.length ? commitTexts(dir, Object.fromEntries(paths.map((file) => [file, file === '.gitignore' ? fs.readFileSync(path.join(dir, file), 'utf8') : read.texts[file]])), message) : null;
  read.finish();
  warn();
  for (const key of read.moved) notes.push(`MOVED ${key} to ${PROVENANCE} (it's settled)`);
  return sha ? { status: 'COMMITTED', detail: `${sha} ${paths.join(' ')}`, notes } : { status: 'UNCHANGED', notes };
}

// What was found and left as it is, by this review and the ones before it. Git never has that file.
function loggedIn(dir) {
  const file = path.join(dir, 'review/logged-findings.yaml');
  if (!fs.existsSync(file)) return [];
  const list = need('yaml').parse(fs.readFileSync(file, 'utf8'))?.findings;
  if (!Array.isArray(list) || !list.every(isObject)) throw new Error('review/logged-findings.yaml is not a list of findings');
  return list.map(({ finding, said, why, of }) => ({ finding, said, why, of }));
}

// What commitRecords goes by, read from the package: what there is to have a
// record of, and which findings are settled. Whatever can't be told is left
// out, and then holds the words back.
async function packageNow(dir) {
  const out = {};
  try {
    const { default: adapter } = await import('./review-adapter.mjs');
    const { isInContract } = await import('./item-sums.mjs');
    const { folderReader } = await import('review-viewer/readers.mjs');
    const { model } = adapter.load(path.resolve(dir));
    const targets = adapter.targets(model);
    // the page makes a choice of whatever the record names, and only the contract says what there is
    const reader = folderReader(path.resolve(dir));
    out.targets = { ...targets, notes: targets.notes.filter((n) => isInContract(model, reader, n.note)) };
    out.requirements = new Set(model.requirements.keys());
    const { listReviewers, resolveReviewer } = await import('review-viewer/reviewer.mjs');
    const who = resolveReviewer();
    out.named = { scope: [model.name, path.basename(path.resolve(dir))], reviewer: [who.reviewer, ...listReviewers(who.root)].filter(Boolean) };
    if (!fs.existsSync(path.join(path.resolve(dir), 'review/findings.yaml'))) return out;
    const { findingStanding } = await import('./finding-standing.mjs');
    const { findings, broken } = await findingStanding(dir);
    if (broken.length) return out;
    out.logged = loggedIn(path.resolve(dir));
    for (const f of findings.filter((x) => x.logged && !out.logged.some((l) => l.finding === x.id && l.of === x.of))) out.logged.push({ finding: f.id, said: [f.what, f.breaks], of: f.of });
    const { cantWait } = await import('./owed-checks.mjs');
    const { notChecked, owedBefore } = model.findings;
    const owed = new Set(notChecked.filter((n) => n.owed && !cantWait(path.resolve(dir), model, n, n.owed)));
    for (const n of owed) out.logged.push({ 'not-checked': n.what, on: n.on, why: n.why, 'waits-for': n.owed['waits-for'], of: n.owed.of });
    for (const m of owedBefore) out.logged.push({ 'not-checked': m.what, 'waits-for': m['waits-for'], of: m.of });
    out.settled = new Set(findings.filter((f) => f.settled).map((f) => f.id));
    out.unsettled = new Map(findings.filter((f) => f.unsettled).map((f) => [f.id, f.unsettled]));
    out.open = [
      ...findings.filter((f) => !f.settled).map((f) => ({ id: f.id, breaks: f.breaks, logged: f.logged && f.does === 'done' })), // not while the person's comment on it has no answer
      ...notChecked.flatMap((n) => (n.on.length ? n.on : [null]).map((breaks) => ({ breaks, ...(owed.has(n) ? { logged: true } : { unchecked: true }) }))),
    ];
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
  const leaveOut = [];
  const takeBack = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-m' || args[i] === '--message') message = args[++i];
    else if (args[i] === '--kind') kind = args[++i];
    else if (args[i].startsWith('--kind=')) kind = args[i].slice('--kind='.length);
    else if (args[i] === '--show-verdicts') show = true;
    else if (args[i] === '--with-text') withText = true;
    else if (args[i] === '--leave-out') leaveOut.push(args[++i]);
    else if (args[i] === '--take-back') takeBack.push(args[++i]);
    else rest.push(args[i]);
  }
  if (rest.length !== 1 || rest[0].startsWith('--') || (show && withText) || (leaveOut.length && !withText) || (takeBack.length && !show) || [...leaveOut, ...takeBack].some((name) => !name) || (message !== undefined && !message) || !['package', 'plan', undefined].includes(kind)) {
    console.error('Usage: node commit-records.mjs <package> [-m "<message>"] [--show-verdicts [--take-back "<name>"]... | --with-text [--leave-out "<name>"]...]');
    return 2;
  }
  if (kind === 'plan' || isPlan(rest[0])) {
    console.error(NOT_A_PLAN);
    return 2;
  }
  try {
    const now = await packageNow(rest[0]);
    const result = commitRecords(rest[0], { show, withText, leaveOut, takeBack, ...now, ...options, ...(message ? { message } : {}) });
    for (const note of result.notes) console.log(note);
    if (result.status === 'SHOWN') {
      if (result.detail) {
        console.log(result.detail.trimEnd());
        if (result.again.length) console.log(`LEFT OUT BEFORE by a reader, and among the words above again. Look at these first:\n${result.again.map((l) => `  ${l}`).join('\n')}`);
        for (const [says, list] of [
          ['LOGGED what was found and left as it is. Leave out every entry above that describes one', now.logged?.filter((l) => l.finding)],
          ["OWED what the review couldn't check yet. Leave out every entry above that says so, or that describes a weakness it could have found", now.logged?.filter((l) => !l.finding)],
        ]) if (list?.length) console.log(`${says}:\n${need('yaml').stringify(list, { lineWidth: 0 }).trimEnd()}`);
      }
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
