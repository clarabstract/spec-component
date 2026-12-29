#!/usr/bin/env node
// Says whether a contract goes ahead without the person, because nothing in
// it is left for them to look at.
//
//   node goes-ahead.mjs <package> [--modify] [--reviewers-root <root>] [--reviewer <name>]
//   node goes-ahead.mjs <package> --before-rating
//   node goes-ahead.mjs <package> --sums
//
// It goes ahead when its checker finds no error, its review is finished
// (review/findings.yaml is from a review of the contract, and every finding is
// dealt with, none rated above Skip only because an agent called it fixed or
// moot), nothing is in
// findings/, that review left nothing unchecked but what is owed
// (owed-checks.mjs), nothing waits for a
// specialist, what one handed back whole was decided by the person since, and
// where it decided its own half the rest was rated since, every item of the contract is
// recorded and rated as it is now, each one rated Look or Maybe has been
// decided by the person, and no entity that belonged to a tenant becomes shared
// by all of them (every-tenant), or data that all of them have (global), without
// the person's yes, recorded as told since the last
// commit. Anything it can't tell counts as waiting. --modify is
// the checker's.
//
// A rating says which text it was made of: `of` in its entry, the sum of all a
// rating of that item has to have seen (item-sums.mjs), so a change to what is
// in no item asks for a new rating too. One without it, or with another, doesn't count.
//
// --before-rating, run right before the rater each time, prints that sum for
// each item to be rated, and notes in review/rated-contract.json which items
// there are and that some were taken out since. That file is a review record:
// without it, a clone couldn't tell that an item is gone. --sums prints the sum of
// every item, for one that is decided and not rated again, and notes nothing.
//
// It can't see whether a fix made since the review is due another one: that
// is the "How many reviews" rule of project-orchestrator.
//
// Prints GOES AHEAD (exit 0), or WAITS and a line for each reason (exit 3),
// and after either an OWED line for each check that is owed.
// --before-rating prints NOTED, and a line for each item to be rated. --sums
// prints a line for each item.
// Exit 2 on a usage error, 1 when the package can't be read.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { parseArgs } from 'node:util';
import { attentionConfig, attentionView, readAllRatings, readProvenance } from 'review-viewer/attention.mjs';
import { readerAtRef } from 'review-viewer/diff-sources.mjs';
import { markOutdated } from 'review-viewer/finding-records.mjs';
import { folderReader } from 'review-viewer/readers.mjs';
import { readAnswers, readQuestions } from 'review-viewer/review-files.mjs';
import { resolveReviewer } from 'review-viewer/reviewer.mjs';
import { selectReview } from 'review-viewer/select-review.mjs';
import { NOTED } from './commit-records.mjs';
import { findingStanding } from './finding-standing.mjs';
import { cantWait, inWords } from './owed-checks.mjs';
import { isInContract, itemNames, itemSums, nextGone } from './item-sums.mjs';
import adapter from './review-adapter.mjs';

const RATINGS = 'review/attention.json';
const jsonIn = (dir, rel) => {
  try {
    return JSON.parse(readFileSync(path.join(dir, rel), 'utf8'));
  } catch {
    return null;
  }
};
const ratingsIn = (dir) => jsonIn(dir, RATINGS)?.items ?? {};
// The sum of each item, and `gone`, the sum of those taken out since any were noted.
// Where nothing was noted, the ratings say which there were.
function nowSums(dir, model) {
  const was = jsonIn(dir, NOTED);
  const names = itemNames(model);
  const before = was?.names ?? Object.keys(ratingsIn(dir)).filter((key) => !key.startsWith('finding:') && !isInContract(model, folderReader(dir), key));
  const gone = nextGone(typeof was?.gone === 'string' ? was.gone : null, before.filter((name) => !names.includes(name)));
  return { gone, sums: itemSums(dir, model, gone) };
}

/** The sum of every item as it reads now, by key. */
export function sumsNow(folder) {
  const dir = path.resolve(folder);
  return nowSums(dir, adapter.load(dir).model).sums;
}

/** Notes what the rater is about to rate. Returns the sums of the items to be rated, by key. */
export function beforeRating(folder) {
  const dir = path.resolve(folder);
  const { model } = adapter.load(dir);
  const { gone, sums } = nowSums(dir, model);
  writeFileSync(path.join(dir, NOTED), `${JSON.stringify({ names: itemNames(model), gone }, null, 2)}\n`);
  const ratings = ratingsIn(dir);
  return new Map([...sums].filter(([key, sum]) => ratings[key]?.of !== sum));
}

/** Why the ratings aren't of the contract as it is, a line each. */
function notRatedAsItIs(dir, model) {
  if (!jsonIn(dir, NOTED)) return ["it can't be told whether an item was taken out of the contract after it was rated: run --before-rating, then have what it lists rated"];
  const ratings = ratingsIn(dir);
  return [...nowSums(dir, model).sums].filter(([key, sum]) => ratings[key] && ratings[key].of !== sum).map(([key, sum]) => (ratings[key].of != null
    ? `${key}: it, or something it relies on, changed after it was rated: have it rated as it is now, with \`of: ${sum}\` in its entry`
    : `${key}: its rating doesn't say which text it was made of: have it rated as it is now, or marked as decided again, with \`of: ${sum}\` in its entry`));
}

const CHECKERS = { service: ['check-spec.mjs', '--slices'], library: ['check-library.mjs'], ui: ['check-ui.mjs'], workflow: ['check-workflow.mjs'], script: ['check-markdown-contract.mjs'], skill: ['check-markdown-contract.mjs'] };
// The errors of the checker for its kind.
function refused(dir, kind, modify) {
  const [script, ...options] = CHECKERS[kind];
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, script), path.join(dir, 'spec'), ...options, ...(modify ? ['--modify'] : [])], { encoding: 'utf8' });
  if (r.status === 0) return [];
  const lines = r.stdout.trim().split(/\r?\n/);
  const count = Number(/: (\d+) errors?,/.exec(lines.at(-1))?.[1] ?? 0);
  return (count ? lines.slice(0, count) : [r.stderr.trim().split(/\r?\n/)[0] || 'it could not be run']).map((l) => `the checker refuses the contract: ${l}`);
}

const yamlOf = (reader, rel) => {
  try {
    return (reader.exists(rel) && YAML.parse(reader.read(rel))) || null;
  } catch {
    return null;
  }
};
const RECORD = 'review/provenance.yaml';
const heldBy = (entity) => entity['belongs-to'] ?? 'tenant';
const isTenants = (entity) => Boolean(entity) && !['every-tenant', 'global'].includes(heldBy(entity));
// What a tenant kept can be read by all of them once it is shared, for good: a rating doesn't settle that.
async function sharedWithoutYes(dir, reader, model, modify) {
  const shared = (model.entities ?? []).filter((e) => e.data && ['every-tenant', 'global'].includes(heldBy(e.data)));
  if (!shared.length) return [];
  const committed = await readerAtRef(dir, 'HEAD', adapter.files).then((at) => at.reader, () => null);
  const before = [reader, committed].filter(Boolean); // the final a draft replaces, and what was committed
  const wasYes = committed && yamlOf(committed, RECORD);
  const record = yamlOf(reader, RECORD) ?? {};
  const keys = new Set(model.entities.map((e) => e.key));
  const gone = (committed?.list('spec/entities') ?? []).map((f) => f.name).filter((f) => f.endsWith('.yaml') && !f.endsWith('.draft.yaml') && !keys.has(f.slice(0, -5)) && isTenants(yamlOf(committed, `spec/entities/${f}`)));
  return shared.flatMap(({ key, data }) => {
    const [shares, wouldShare] = heldBy(data) === 'global' ? ['every tenant has it', 'every tenant would have it'] : ['every tenant shares it', 'every tenant would share it'];
    const item = `entities.${key}`;
    const rel = `spec/entities/${key}.yaml`;
    const yes = record[item]?.origin === 'told' && record[item].quote && JSON.stringify(record[item]) !== JSON.stringify(wasYes?.[item]);
    if (yes) return [];
    const ask = 'ask them that on its own, and record the answer as told';
    if (before.some((at) => isTenants(yamlOf(at, rel)))) return [`${item}: it belonged to a tenant and ${wouldShare}, and nothing records that the person said yes to that: ${ask}`];
    if (committed?.exists(rel)) return [];
    if (gone.length) return [`${item}: ${shares}, and entities.${gone[0].slice(0, -5)}, which belonged to a tenant, is gone: if it is the same data, ${ask}`];
    return !committed && modify ? [`${item}: ${shares}, and it can't be told whether it belonged to a tenant before: ${ask}`] : [];
  });
}

const dayOf = (v) => (v instanceof Date ? v.toISOString() : String(v ?? '')).slice(0, 10);
// What still holds an item that a specialist handed back, or null: `entry` is
// its record, `item` its rating as the file has it, `view` as the page has it.
function handedBack(entry, item, view) {
  const block = entry?.['specialist-review'];
  const seen = item.specialistReview; // the rater looked since
  const { specialist, decision } = view.specialistState;
  if (entry?.origin === 'told' && entry.quote && block) {
    const day = dayOf(entry.date);
    const by = item.factors?.decided;
    const marked = !seen && by?.origin === 'told' && by.quote === String(entry.quote).trim();
    if (marked && day && day > dayOf(block.date)) return null;
    // on one day, only a rating made after it came back says that their words came later
    if (marked && day && day === dayOf(block.date)) {
      return item.specialist ? `the ${specialist} specialist handed it back on the day the person decided it, so it can't be told which came first: have it rated again, ask them if they haven't answered since, then mark it as decided again` : null;
    }
  } else if (decision) {
    if (!seen || dayOf(seen.date) !== dayOf(block?.date ?? seen.date)) return `the ${specialist} specialist decided its own half: have the rest rated`;
    if (view.page === 'low') return null;
  }
  return `the ${specialist} specialist handed it back${decision ? ' in part' : ''}, and it isn't marked as decided by the person since`;
}

/** Why the contract waits, a line each; none when it goes ahead. */
export async function whyItWaits(folder, { reviewersRoot = null, reviewer = null, env = process.env, modify = false } = {}) {
  const dir = path.resolve(folder);
  const reader = folderReader(dir);
  const { model, lines } = adapter.load(dir, reader);
  const why = lines.map((l) => `the contract or its records can't all be read: ${l}`);
  why.push(...refused(dir, model.kind, modify));
  why.push(...await sharedWithoutYes(dir, reader, model, modify));
  const planFindings = existsSync(path.join(dir, 'findings')) ? readdirSync(path.join(dir, 'findings')) : [];
  if (planFindings.length) why.push(`findings/ holds ${planFindings.join(', ')}`);

  if (!model.findings) why.push('its review isn\'t finished: there is no review/findings.yaml');
  else {
    if (model.findings.mode !== 'spec') why.push('review/findings.yaml isn\'t from a review of the contract');
    for (const n of model.findings.notChecked) {
      const held = n.owed && cantWait(dir, model, n, n.owed, { reviewersRoot, reviewer, env });
      if (!n.owed || held) why.push(`its review isn't finished: it couldn't check ${n.what} (${n.why})${held ? `. It is marked as owed, but ${held}` : ''}`);
    }
    const now = await findingStanding(dir, { reviewersRoot, reviewer, env });
    why.push(...now.broken, ...now.problems);
    for (const f of now.findings) if (!['done', 'dismissed'].includes(f.does) || f.unanswered) why.push(`finding ${f.id}: ${f.does === 'go' ? 'still to be worked on' : f.why}`);
    // the agent that would fix a finding doesn't get to say alone that it is dealt with
    for (const f of now.findings) if (f.unsettled) why.push(`finding ${f.id}: ${f.unsettled}`);
  }

  const att = attentionConfig(adapter);
  const rater = await att.rater();
  if (!rater) why.push('the attention-rater skill can\'t be loaded, so nothing counts as rated');
  const { ratings } = readAllRatings(dir, reader, att.files, null, att.targetOf);
  const who = resolveReviewer({ flags: { reviewersRoot, reviewer }, env, ratedFor: ratings?.reviewer ?? null }).reviewer;
  if (ratings && who && String(ratings.reviewer).toLowerCase() !== who.toLowerCase()) why.push(`the ratings were made for ${ratings.reviewer ?? 'nobody'}, and the reviewer is ${who}`);
  if (!model.provenance.size) why.push('there is no provenance record, so nothing says who decided what');
  const reviewDir = path.join(dir, 'review');
  const stored = readAnswers(reviewDir);
  const targets = adapter.targets(model);
  const view = rater ? attentionView(ratings, stored, { targetOf: att.targetOf, rate: rater.rate, provenance: readProvenance(dir, att.provenance) }) : {};
  const answers = markOutdated(targets, stored, view);
  const selection = selectReview(targets, { answers, questions: [], attention: { items: view } });
  const settled = (key) => selection.get(`note:${key}`).state === 'decided' && targets.notes.some((n) => n.note === key);
  if (ratings) why.push(...notRatedAsItIs(dir, model));
  const items = itemNames(model);
  const record = yamlOf(reader, RECORD) ?? {};
  const raw = ratingsIn(dir);
  for (const key of items) if (!model.provenance.has(key)) why.push(`${key}: nothing records where it came from`);
  for (const key of new Set([...items, ...model.provenance.keys()])) {
    if (key.startsWith('finding:')) continue;
    const rating = view[`on:${key}`];
    const specialist = rating?.specialistState;
    const waiting = specialist && !['decided', 'agreed'].includes(specialist.state);
    if (!rating) why.push(`${key}: not rated`);
    // an accept on the page doesn't settle it: it may be from before it was handed back
    else if (specialist?.state === 'cant-decide') {
      const held = handedBack(record[key], raw[key] ?? {}, rating);
      if (held) why.push(`${key}: ${held}`);
    } else if (waiting) why.push(`${key}: waits for the ${specialist.specialist} specialist's decision, or for it to be approved${record[key]?.origin === 'told' ? '. If it handed this back before the person decided it, put its specialist-review block back in the record' : ''}`);
    else if (rating.page !== 'low' && !settled(key)) why.push(`${key}: rated ${rating.page === 'high' ? 'Look' : 'Maybe'}, and the person hasn't decided it`);
  }
  // a finding's own answers are what findingsNow went by
  for (const a of stored) {
    const what = a.note ?? a.on ?? a.at;
    if (what != null && !a.outcome && (a.comment || a.answer || a.verdict === 'overrule')) why.push(`${what}: what the person wrote there isn't dealt with yet`);
  }
  for (const q of readQuestions(reviewDir)) if (q.status !== 'answered' && q.finding == null) why.push(`${q.note ?? q.on ?? q.at}: the person's question there has no answer yet`);
  return [...new Set(why)];
}

/** The checks that are owed, a line each, without those that can't wait after all. */
export function owedChecks(folder, options = {}) {
  const dir = path.resolve(folder);
  const { model } = adapter.load(dir);
  if (!model.findings) return [];
  const { notChecked, owedBefore } = model.findings;
  return [...notChecked.filter((n) => n.owed && !cantWait(dir, model, n, n.owed, options)).map((n) => n.owed), ...owedBefore].map(inWords);
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  let parsed;
  try {
    parsed = parseArgs({ allowPositionals: true, options: { 'reviewers-root': { type: 'string' }, reviewer: { type: 'string' }, modify: { type: 'boolean' }, 'before-rating': { type: 'boolean' }, sums: { type: 'boolean' } } });
  } catch {
    parsed = { positionals: [] };
  }
  if (parsed.positionals.length !== 1) {
    console.error('Usage: node goes-ahead.mjs <package> [--reviewers-root <root>] [--reviewer <name>] [--modify | --before-rating | --sums]');
    process.exit(2);
  }
  const { modify, reviewer = null, 'reviewers-root': reviewersRoot = null, 'before-rating': before, sums } = parsed.values;
  const listed = (map) => [...map].map(([key, sum]) => `  ${key} [of ${sum}]`);
  try {
    if (sums) console.log(listed(sumsNow(parsed.positionals[0])).join('\n'));
    else if (before) {
      console.log([`NOTED what is about to be rated, in ${NOTED}`, ...listed(beforeRating(parsed.positionals[0]))].join('\n'));
    } else {
      const why = await whyItWaits(parsed.positionals[0], { modify, reviewersRoot, reviewer });
      console.log([...(why.length ? ['WAITS', ...why.map((w) => `  ${w}`)] : ['GOES AHEAD']), ...owedChecks(parsed.positionals[0], { reviewersRoot, reviewer }).map((o) => `OWED ${o}`)].join('\n'));
      process.exitCode = why.length ? 3 : 0;
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
