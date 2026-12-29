#!/usr/bin/env node
// Checks that a review couldn't make and that wait for something, such as a
// tool that isn't built yet. A review isn't finished while it left anything
// unchecked (`not-checked` in review/findings.yaml). One marked here as owed no
// longer holds the contract (goes-ahead.mjs) or the words about it
// (commit-records.mjs), and is listed until it has been made.
//
//   node owed-checks.mjs <package>
//   node owed-checks.mjs <package> --owe "<what>" --waits-for "<what it waits for>"
//        (--harmless "<why>" | --only-in-use "<what was tried>" | --agreed-by <specialist|person> --decision "<their words>")
//   node owed-checks.mjs <package> --made "<what>"
//
// Mark one only when the orchestrator says so or, without one, the person, and
// only when what stopped it can't be put right for now. One that touches who can
// see or do what, or that could leave a loss of data unseen, may wait only when a
// specialist that decides alone says so, or the person. --harmless is for any
// other, and says why it's none of those. It is refused where what the check is
// about has anything to do with a specialist, by the records and the ratings, or
// has an item without a rating, which may still go to one. Else it is the word of
// the agent that marked it, and every list gives that with its reason. A check
// that names no item is about all of them.
//
// --only-in-use is for what no safe test can show, such as a payment that
// really goes out: only its first real use will. It says which safe ways were
// tried or looked at. Nobody is asked to accept it: the person is told. It is
// refused where a specialist decides, as --harmless is.
//
// Without options it lists what the last review left unchecked, and what is
// owed. A mark counts for the check as that review wrote it: when a later one
// writes it otherwise, it has to be marked again. --made takes the mark out.
//
// The marks are in review/owed-checks.yaml, which git never gets: they say what
// nobody has checked. Exit 2 on a usage error, 1 when nothing was written.

import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import YAML from 'yaml';
import { textSum } from 'review-viewer/attention.mjs';
import { decidesAlone, readProfile, resolveReviewer } from 'review-viewer/reviewer.mjs';
import { specialistKey } from 'review-viewer/util.mjs';

export const OWED = 'review/owed-checks.yaml';
const PERSON = 'person';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const said = (v) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null);
const sumOf = ({ what, on, why }) => textSum(JSON.stringify([what, on, why]));

// Whether a mark says all it has to.
const whole = (m) => isObject(m) && said(m.what) && said(m.of) && said(m['waits-for']) && (said(m.harmless) || said(m['only-in-use']) || (said(m['agreed-by']) && said(m.decision)));

/** The marks, read through a reader. Throws when the file can't be read. */
export function readOwed(reader) {
  if (!reader.exists(OWED)) return [];
  let list;
  try {
    list = YAML.parse(reader.read(OWED))?.checks;
  } catch {} // said below
  if (!Array.isArray(list) || !list.every(whole)) throw new Error(`${OWED} can't be read, so no check counts as owed`);
  return list;
}

/** The mark of something a review couldn't check, or null. */
export const markOf = (marks, check) => marks.find((m) => m.of === sumOf(check)) ?? null;

/** The marks of checks that the last review doesn't list. */
export const unlisted = (marks, notChecked) => marks.filter((m) => !notChecked.some((n) => m.of === sumOf(n)));

// Whether a and b are the same item, or one is part of the other.
const about = (a, b) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);

/** Why a marked check can't wait after all, or null. `model` is the contract's. */
export function cantWait(dir, model, check, mark, { reviewersRoot = null, reviewer = null, env = process.env } = {}) {
  const read = (rel, parse) => {
    const file = path.join(dir, rel);
    return existsSync(file) ? parse(readFileSync(file, 'utf8')) ?? {} : {};
  };
  let ratings;
  let record;
  try {
    ratings = read('review/attention.json', JSON.parse);
    record = read('review/provenance.yaml', YAML.parse);
  } catch {
    return "the records can't be read, so it can't be told whether a specialist has to agree";
  }
  if (said(mark['agreed-by'])) {
    const by = specialistKey(mark['agreed-by']);
    if (by === PERSON) return null;
    const who = resolveReviewer({ flags: { reviewersRoot, reviewer }, env, ratedFor: ratings.reviewer ?? null });
    let alone = new Set();
    try {
      alone = decidesAlone(readProfile(who.root, who.reviewer).text);
    } catch {} // no profile: nobody decides alone
    return alone.has(by) ? null : `the reviewer's profile doesn't say that the ${mark['agreed-by']} specialist decides alone, so only the person can agree`;
  }
  const items = ratings.items ?? {};
  const keys = new Set([...Object.keys(items), ...Object.keys(record)].filter((key) => !key.startsWith('finding:')));
  const named = check.on.filter((on) => [...keys].some((key) => about(on, key)));
  // one that names nothing, or something that is no item, may be about any
  const all = !named.length || named.length < check.on.length;
  if (!Object.keys(items).some((key) => !key.startsWith('finding:'))) return 'nothing in the contract is rated yet, so nothing says whether a specialist has to agree';
  const meant = [...keys].filter((key) => all || named.some((on) => about(on, key)));
  for (const key of meant) {
    const [entry, item] = [record[key] ?? {}, items[key] ?? {}];
    const specialist = (entry.origin === 'specialist' && entry.specialist) || entry['specialist-review']?.specialist || item.specialist || item.specialistReview?.specialist || (item.factors?.decided?.origin === 'specialist' && 'a');
    if (specialist) return `it may be about ${key}, which ${specialist === 'a' ? 'a' : `the ${specialist}`} specialist decides on: have that specialist say whether the check can wait, and mark it with --agreed-by`;
  }
  const unrated = meant.find((key) => !items[key]);
  return unrated ? `it may be about ${unrated}, which isn't rated yet, so nothing says whether a specialist has to agree` : null;
}

/** A mark in words, for whoever reads a list. */
export const inWords = (m) => `${m.what} (waits for ${m['waits-for']}; ${said(m['agreed-by']) ? `agreed by ${specialistKey(m['agreed-by']) === PERSON ? 'the person' : `the ${m['agreed-by']} specialist`}` : said(m['only-in-use']) ? `no safe test, so only real use will show it: ${m['only-in-use']}` : `harmless, on the agent's word: ${m.harmless}`})`;

function today() {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

async function save(dir, marks) {
  const file = path.join(dir, OWED);
  if (!marks.length) return rmSync(file, { force: true });
  const { leaveOutOfGit } = await import('./commit-records.mjs');
  leaveOutOfGit(dir, OWED);
  return writeFileSync(file, `# Checks a review couldn't make, and what each waits for. Written by owed-checks.mjs.\n# Never check it in: it says what nobody has checked.\n${YAML.stringify({ checks: marks }, { lineWidth: 0 })}`);
}

const USAGE = 'Usage: node owed-checks.mjs <package> [--owe "<what>" --waits-for "<what it waits for>" (--harmless "<why>" | --only-in-use "<what was tried>" | --agreed-by <specialist|person> --decision "<their words>") | --made "<what>"]';
async function main(argv) {
  let v;
  let folders;
  try {
    ({ values: v, positionals: folders } = parseArgs({ args: argv, allowPositionals: true, options: Object.fromEntries(['owe', 'waits-for', 'harmless', 'only-in-use', 'agreed-by', 'decision', 'made'].map((o) => [o, { type: 'string' }])) }));
  } catch {
    folders = [];
  }
  const given = Object.keys(v ?? {}).sort().join();
  if (folders.length !== 1 || !['', 'made', 'harmless,owe,waits-for', 'only-in-use,owe,waits-for', 'agreed-by,decision,owe,waits-for'].includes(given) || Object.values(v).some((x) => !said(x))) {
    console.error(USAGE);
    return 2;
  }
  try {
    const dir = path.resolve(folders[0]);
    const { default: adapter } = await import('./review-adapter.mjs');
    const { folderReader } = await import('review-viewer/readers.mjs');
    let marks = readOwed(folderReader(dir));
    const { model } = adapter.load(dir);
    const checks = (model.findings?.notChecked ?? []).filter((n) => !n.missing);
    if (v.made) {
      const left = marks.filter((m) => said(m.what) !== said(v.made));
      if (left.length === marks.length) throw new Error(`no check with the words "${v.made}" is owed`);
      await save(dir, left);
      marks = left;
    } else if (v.owe) {
      if (model.findings?.broken.length) throw new Error("review/findings.yaml can't all be read, so nothing in it can wait");
      const found = checks.filter((n) => n.what === said(v.owe));
      if (!found.length) throw new Error(`the last review doesn't list "${v.owe}" as unchecked: give its \`what\`, as this command lists it without options`);
      const same = found.map(sumOf);
      const now = found.map((n, i) => ({ what: n.what, of: same[i], 'waits-for': said(v['waits-for']), ...(v.harmless ? { harmless: said(v.harmless) } : v['only-in-use'] ? { 'only-in-use': said(v['only-in-use']) } : { 'agreed-by': said(v['agreed-by']), decision: said(v.decision) }), date: today() }));
      const why = found.map((n, i) => cantWait(dir, model, n, now[i])).find(Boolean);
      if (why) throw new Error(why);
      marks = [...marks.filter((m) => !same.includes(m.of)), ...now];
      await save(dir, marks);
    }
    const lines = checks.map((n) => {
      const mark = markOf(marks, n);
      const why = mark && cantWait(dir, model, n, mark);
      return mark && !why ? `OWED ${inWords(mark)}` : `UNCHECKED ${n.what} (${n.why})${why ? `: ${why}` : ''}`;
    });
    console.log([...lines, ...unlisted(marks, checks).map((m) => `OWED ${inWords(m)}: the last review doesn't list it. If that review made it, take it out with --made`)].join('\n') || 'NONE');
    return 0;
  } catch (e) {
    console.error(`Nothing written: ${e.message}`);
    return 1;
  }
}

// not awaited here: what main imports imports this file
if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
