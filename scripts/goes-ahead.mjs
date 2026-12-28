#!/usr/bin/env node
// Says whether a contract goes ahead without the person, because nothing in
// it is left for them to look at.
//
//   node goes-ahead.mjs <package> [--modify] [--reviewers-root <root>] [--reviewer <name>]
//   node goes-ahead.mjs <package> --before-rating
//
// It goes ahead when its checker finds no error, its review is finished
// (review/findings.yaml is from a review of the contract, and every finding is
// dealt with, none rated above Skip only because an agent called it fixed or
// moot), nothing is in
// findings/, that review left nothing unchecked, nothing waits for a
// specialist, every item of the contract is
// recorded and rated as it is now, each one rated Look or Maybe has been
// decided by the person, and no entity that belonged to a tenant becomes shared
// by all of them (every-tenant), or data that all of them have (global), without
// the person's yes, recorded as told since the last
// commit. Anything it can't tell counts as waiting. --modify is
// the checker's.
//
// The ratings don't say what text they were made of. So --before-rating, run
// right before the rater each time, notes in review/rated-contract.json, which
// git leaves out, a sum of each item (what it says, and what the requirements
// it serves say) with the rating it had, and one of the whole contract, its
// slices and the contracts copied into it. An item that changed counts as rated
// once its own rating is another one, or says it was made of this text: `of` in
// its entry, the sum --before-rating prints for it.
//
// It can't see whether a fix made since the review is due another one: that
// is the "How many reviews" rule of project-orchestrator.
//
// Prints GOES AHEAD (exit 0), or WAITS and a line for each reason (exit 3).
// --before-rating prints NOTED, and a line for each item to be rated.
// Exit 2 on a usage error, 1 when the package can't be read.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { parseArgs } from 'node:util';
import { attentionConfig, attentionView, readAllRatings, readProvenance } from 'review-viewer/attention.mjs';
import { readerAtRef } from 'review-viewer/diff-sources.mjs';
import { markOutdated } from 'review-viewer/finding-records.mjs';
import { folderReader } from 'review-viewer/readers.mjs';
import { contentHash, readAnswers, readQuestions } from 'review-viewer/review-files.mjs';
import { resolveReviewer } from 'review-viewer/reviewer.mjs';
import { selectReview } from 'review-viewer/select-review.mjs';
import { findingStanding } from './finding-standing.mjs';
import adapter from './review-adapter.mjs';
import { keptFiles } from './review-model.mjs';

const NOTED = 'review/rated-contract.json';
const RATINGS = 'review/attention.json';
const sumOf = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
const ratingsSum = (dir) => (existsSync(path.join(dir, RATINGS)) ? sumOf(readFileSync(path.join(dir, RATINGS), 'utf8')) : null);
// The contract's own files, a draft as its final, with its slices and what others' contracts say.
function contractSum(dir) {
  const files = Object.entries(keptFiles(folderReader(dir))).filter(([rel]) => rel === 'SKILL.md' || rel.startsWith('spec/'));
  const own = new Map(files.sort(([a], [b]) => a.includes('.draft.') - b.includes('.draft.')).map(([rel, text]) => [rel.replace('.draft.', '.'), text]));
  return sumOf(JSON.stringify([...own].sort(([a], [b]) => (a < b ? -1 : 1)).map(([rel, text]) => [rel, sumOf(text)])));
}
const noted = (dir) => {
  try {
    return JSON.parse(readFileSync(path.join(dir, NOTED), 'utf8'));
  } catch {
    return null;
  }
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// What each item says, by its key: not where in the file it stands.
function wordings(model) {
  const placeless = (v) => {
    if (Array.isArray(v)) return v.map(placeless);
    return isObject(v) ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(['line', 'end'].includes(k) && typeof x === 'number')).map(([k, x]) => [k, placeless(x)])) : v;
  };
  if (model.kind === 'library') return new Map(model.exports.map((e) => [e.name, e.declaration]));
  if (model.kind !== 'service') return new Map(model.items.map((i) => [i.name, placeless(i)]));
  return new Map([...model.operations.map((o) => [o.ref, placeless(o)]), ...[['entities', model.entities], ['scalars', model.scalars], ['value-types', model.valueTypes]].flatMap(([section, all]) => all.map((x) => [`${section}.${x.key}`, x.data]))]);
}
// The sum of every item that has a record or a rating of its own. A part of an
// item has that part's, and what is in none of them the whole contract's.
function itemSums(dir, model) {
  const all = wordings(model);
  const said = (key) => {
    if (all.has(key)) return all.get(key);
    const item = [...all.keys()].filter((k) => key.startsWith(`${k}.`)).sort((a, b) => b.length - a.length)[0];
    if (!item) return contractSum(dir);
    return key.slice(item.length + 1).split('.').reduce((v, k) => (isObject(v) ? v[k] : undefined), all.get(item)) ?? all.get(item);
  };
  return new Map([...new Set([...itemsOf(model), ...model.provenance.keys()])].map((key) => {
    const text = JSON.stringify(said(key));
    const from = model.provenance.get(key)?.requirements ?? [];
    const serves = [...model.requirements].filter(([ref]) => from.includes(ref) || text.includes(ref)).map(([ref, r]) => [ref, r.statement]);
    return [key, contentHash(JSON.stringify([text, serves]).replace(/(?:\s|\\+[nrt])+/g, ' '))];
  }));
}
// Each item's rating as it is in the file.
const ratingsIn = (dir) => {
  try {
    return JSON.parse(readFileSync(path.join(dir, RATINGS), 'utf8')).items ?? {};
  } catch {
    return {};
  }
};
const ratingOf = (ratings, key) => (ratings[key] ? contentHash(ratings[key]) : null);
const madeSince = (was, ratings, key, sum) => ratingOf(ratings, key) !== was.rating || ratings[key]?.of === sum;

/**
 * Notes what the rater is about to rate. What was noted of an item that still
 * says the same stays. Returns the sums of the items to be rated, by key.
 */
export function beforeRating(folder) {
  const dir = path.resolve(folder);
  const contract = contractSum(dir);
  const was = noted(dir);
  const ratings = ratingsIn(dir);
  const sums = itemSums(dir, adapter.load(dir).model);
  const items = Object.fromEntries([...sums].map(([key, text]) => [key, was?.items?.[key]?.text === text ? was.items[key] : { text, rating: ratingOf(ratings, key) }]));
  const before = was?.items && was.contract === contract ? was['ratings-before'] : ratingsSum(dir);
  writeFileSync(path.join(dir, NOTED), `${JSON.stringify({ contract, 'ratings-before': before, items }, null, 2)}\n`);
  return new Map([...sums].filter(([key, sum]) => !madeSince(items[key], ratings, key, sum)));
}

/** Why the ratings aren't of the contract as it is, a line each. */
function notRatedAsItIs(dir, model) {
  const was = noted(dir);
  if (!was?.items) return ["it can't be told whether the contract changed after it was rated: run --before-rating, then have it rated"];
  if (was.contract !== contractSum(dir)) return ['the contract, a slice or a contract copied into it changed after it was rated: run --before-rating, then have it rated again'];
  if (was['ratings-before'] === ratingsSum(dir)) return ["the contract was noted for a rating that hasn't been made since"];
  const ratings = ratingsIn(dir);
  return [...itemSums(dir, model)].filter(([key]) => ratings[key]).flatMap(([key, sum]) => {
    if (was.items[key]?.text !== sum) return [`${key}: it wasn't noted before it was rated: run --before-rating, then have it rated`];
    return madeSince(was.items[key], ratings, key, sum) ? [] : [`${key}: it changed, and its rating is still the one from before: have it rated again, with \`of: ${sum}\` in its entry if the rating stays the same`];
  });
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

// Every item that has to have a record and a rating, by the key both have it under.
function itemsOf(model) {
  if (model.kind === 'library') return model.exports.filter((e) => e.serves.length || !e.neededBy.length).map((e) => e.name); // a type only others need has none
  if (model.kind !== 'service') return model.items.map((i) => i.name);
  return [...model.operations.map((o) => o.ref), ...[['entities', model.entities], ['scalars', model.scalars], ['value-types', model.valueTypes]].flatMap(([section, all]) => all.map((x) => `${section}.${x.key}`))];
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
    for (const n of model.findings.notChecked) why.push(`its review isn't finished: it couldn't check ${n.what} (${n.why})`);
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
  const items = itemsOf(model);
  for (const key of items) if (!model.provenance.has(key)) why.push(`${key}: nothing records where it came from`);
  for (const key of new Set([...items, ...model.provenance.keys()])) {
    if (key.startsWith('finding:')) continue;
    const rating = view[`on:${key}`];
    const waiting = rating?.specialistState && !['decided', 'agreed'].includes(rating.specialistState.state);
    if (!rating) why.push(`${key}: not rated`);
    else if (waiting) why.push(`${key}: waits for the ${rating.specialist} specialist's decision, or for it to be approved`);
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

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  let parsed;
  try {
    parsed = parseArgs({ allowPositionals: true, options: { 'reviewers-root': { type: 'string' }, reviewer: { type: 'string' }, modify: { type: 'boolean' }, 'before-rating': { type: 'boolean' } } });
  } catch {
    parsed = { positionals: [] };
  }
  if (parsed.positionals.length !== 1) {
    console.error('Usage: node goes-ahead.mjs <package> [--reviewers-root <root>] [--reviewer <name>] [--modify | --before-rating]');
    process.exit(2);
  }
  const { modify, reviewer = null, 'reviewers-root': reviewersRoot = null, 'before-rating': before } = parsed.values;
  try {
    if (before) {
      const due = beforeRating(parsed.positionals[0]);
      console.log([`NOTED what is about to be rated, in ${NOTED}`, ...[...due].map(([key, sum]) => `  ${key} [of ${sum}]`)].join('\n'));
    } else {
      const why = await whyItWaits(parsed.positionals[0], { modify, reviewersRoot, reviewer });
      console.log(why.length ? `WAITS\n${why.map((w) => `  ${w}`).join('\n')}` : 'GOES AHEAD');
      process.exitCode = why.length ? 3 : 0;
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
