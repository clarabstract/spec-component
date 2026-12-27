#!/usr/bin/env node
// Says whether a contract goes ahead without the person, because nothing in
// it is left for them to look at.
//
//   node goes-ahead.mjs <package> [--reviewers-root <root>] [--reviewer <name>]
//
// It goes ahead when its review is finished (review/findings.yaml is from a
// review of the contract, and every finding is dealt with), nothing waits for
// a specialist, every item is rated, and each one rated Look or Maybe has
// been decided by the person. Anything it can't tell counts as waiting.
//
// It can't see whether a fix made since the review is due another one: that
// is the "How many reviews" rule of project-orchestrator.
//
// Prints GOES AHEAD (exit 0), or WAITS and a line for each reason (exit 3).
// Exit 2 on a usage error, 1 when the package can't be read.

import { realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { attentionConfig, attentionView, readAllRatings, readProvenance } from 'review-viewer/attention.mjs';
import { markOutdated } from 'review-viewer/finding-records.mjs';
import { folderReader } from 'review-viewer/readers.mjs';
import { readAnswers, readQuestions } from 'review-viewer/review-files.mjs';
import { findingsNow } from 'review-viewer/review-server.mjs';
import { resolveReviewer } from 'review-viewer/reviewer.mjs';
import { selectReview } from 'review-viewer/select-review.mjs';
import adapter from './review-adapter.mjs';

/** Why the contract waits, a line each; none when it goes ahead. */
export async function whyItWaits(folder, { reviewersRoot = null, reviewer = null, env = process.env } = {}) {
  const dir = path.resolve(folder);
  const reader = folderReader(dir);
  const { model, lines } = adapter.load(dir, reader);
  const why = lines.map((l) => `the contract or its records can't all be read: ${l}`);

  if (!model.findings) why.push('its review isn\'t finished: there is no review/findings.yaml');
  else {
    if (model.findings.mode !== 'spec') why.push('review/findings.yaml isn\'t from a review of the contract');
    const now = await findingsNow(dir, { adapter, reviewersRoot, reviewer, env });
    why.push(...now.broken, ...now.problems);
    for (const f of now.findings) if (!['done', 'dismissed'].includes(f.does) || f.unanswered) why.push(`finding ${f.id}: ${f.does === 'go' ? 'still to be worked on' : f.why}`);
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
  for (const key of model.provenance.keys()) {
    if (key.startsWith('finding:')) continue;
    const rating = view[`on:${key}`];
    const waiting = rating?.specialistState && !['decided', 'agreed'].includes(rating.specialistState.state);
    if (!rating) why.push(`${key}: not rated`);
    else if (waiting) why.push(`${key}: waits for the ${rating.specialist} specialist's decision, or for it to be approved`);
    else if (rating.page !== 'low' && !settled(key)) why.push(`${key}: rated ${rating.page === 'high' ? 'Look' : 'Maybe'}, and the person hasn't decided it`);
  }
  // findings' own answers are what findingsNow went by
  for (const a of stored) {
    const what = a.note ?? a.on ?? (a.at === 'findings' ? null : a.at);
    if (what != null && !a.outcome && (a.comment || a.answer || a.verdict === 'overrule')) why.push(`${what}: what the person wrote there isn't dealt with yet`);
  }
  for (const q of readQuestions(reviewDir)) if (q.status !== 'answered' && q.finding == null) why.push(`${q.note ?? q.on ?? q.at}: the person's question there has no answer yet`);
  return [...new Set(why)];
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  let parsed;
  try {
    parsed = parseArgs({ allowPositionals: true, options: { 'reviewers-root': { type: 'string' }, reviewer: { type: 'string' } } });
  } catch {
    parsed = { positionals: [] };
  }
  if (parsed.positionals.length !== 1) {
    console.error('Usage: node goes-ahead.mjs <package> [--reviewers-root <root>] [--reviewer <name>]');
    process.exit(2);
  }
  try {
    const why = await whyItWaits(parsed.positionals[0], { reviewersRoot: parsed.values['reviewers-root'] ?? null, reviewer: parsed.values.reviewer ?? null });
    console.log(why.length ? `WAITS\n${why.map((w) => `  ${w}`).join('\n')}` : 'GOES AHEAD');
    process.exitCode = why.length ? 3 : 0;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
