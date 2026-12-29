// Which of a review's findings are settled: the one test of it, for
// goes-ahead.mjs (may the contract go on?) and commit-records.mjs (may what
// was written about it go into git?).
//
// A finding is settled when it is fixed or moot and that isn't only the word
// of the agent that did the work: it is rated Skip, a specialist decided it,
// the person dismissed it or, for a fix, they agreed that it was one to fix.

import path from 'node:path';
import { attentionConfig, attentionView, findingDecisions, readAllRatings } from 'review-viewer/attention.mjs';
import { findingJudge, markOutdated } from 'review-viewer/finding-records.mjs';
import { folderReader } from 'review-viewer/readers.mjs';
import { readAnswers, readDismissals } from 'review-viewer/review-files.mjs';
import { decidedPart } from 'review-viewer/select-review.mjs';
import { findingsNow } from 'review-viewer/review-server.mjs';
import { decidesAlone, readProfile, resolveReviewer } from 'review-viewer/reviewer.mjs';
import adapter from './review-adapter.mjs';

const tryTo = (read, otherwise) => {
  try {
    return read();
  } catch {
    return otherwise;
  }
};

// Rated Maybe with nothing else in doubt: once it is fixed, the contract doesn't
// wait for the person's word on it, though what was written about it isn't settled by that.
const isMaybe = (rating) => Boolean(rating) && !rating.holds && rating.page === 'normal'
  && (!['waiting', 'needs-approval', 'cant-decide'].includes(rating.specialistState?.state) || decidedPart(rating.specialistState));

/** Why a fixed or moot finding isn't settled, or null when it is. */
function unsettled(id, answers, rating) {
  const a = answers.find((e) => e?.finding === id) ?? {};
  const list = answers.find((e) => e?.at === 'findings') ?? {};
  const holds = (entry, what) => Array.isArray(entry.outdated) && !entry.outdated.includes(what);
  if (a.verdict === 'overrule' && holds(a, 'verdict')) return null;
  if (rating && !rating.holds && (rating.page === 'low' || rating.specialistState?.state === 'decided')) return null;
  const agreed = (a.verdict === 'accept' && holds(a, 'verdict')) || (list.verdict === 'accept' && holds(list, id));
  if (a.status === 'fixed' && agreed) return null;
  const rated = rating ? `rated ${rating.page === 'high' ? 'Look' : rating.page === 'low' ? 'Skip on something that is not on record' : 'Maybe'}` : 'not rated';
  return `an agent called it ${a.status}, and it was ${rated}: ${a.status === 'fixed' ? 'the person agrees with it or dismisses it' : 'the person dismisses it'}, or another review no longer finds it`;
}

// The findings of a package's review as the page has them, as
// { findings, broken, problems }: each finding as findingsNow gives it, with
// `breaks`, `settled`, `unsettled`, why a fixed or moot one isn't, and `holds`,
// whether that keeps the contract waiting: not for a fixed one rated Maybe, but
// for a moot one, since then nothing was done about what the reviewer found.
// Throws when there is no review.
export async function findingStanding(folder, { reviewersRoot = null, reviewer = null, env = process.env } = {}) {
  const dir = path.resolve(folder);
  const now = await findingsNow(dir, { adapter, reviewersRoot, reviewer, env });
  const reader = folderReader(dir);
  const { model } = adapter.load(dir, reader);
  const targets = adapter.targets(model);
  const att = attentionConfig(adapter);
  const rater = await att.rater();
  const reviewDir = path.join(dir, 'review');
  const stored = readAnswers(reviewDir);
  const { ratings } = readAllRatings(dir, reader, att.files, null, att.targetOf);
  const who = resolveReviewer({ flags: { reviewersRoot, reviewer }, env, ratedFor: ratings?.reviewer ?? null });
  const dismissals = tryTo(() => readDismissals(reviewDir), []);
  const judge = findingJudge(targets, stored, decidesAlone(tryTo(() => readProfile(who.root, who.reviewer).text, null)), dismissals);
  const view = rater ? attentionView(ratings, stored, { targetOf: att.targetOf, rate: rater.rate, provenance: findingDecisions(dir, att, judge), judge }) : {};
  const answers = markOutdated(targets, stored, view, dismissals);
  const breaks = new Map(model.findings.findings.map((f) => [f.id, f.breaks ?? null]));
  const low = new Set(model.findings.findings.filter((f) => f.severity === 'low').map((f) => f.id));
  return {
    ...now,
    findings: now.findings.map((was) => {
      // the outcome command refuses this, and answers.yaml can be written without it
      const f = was.logged && !low.has(was.id) ? { ...was, finished: false, logged: false, does: 'wait', why: 'left as it is, which only a finding of low severity can be' } : was;
      const done = f.finished && !f.logged;
      const why = done ? unsettled(f.id, answers, view[`finding:${f.id}`]) : null;
      const fixedMaybe = f.why === 'fixed' && isMaybe(view[`finding:${f.id}`]);
      return { ...f, breaks: breaks.get(f.id) ?? null, settled: done && !why, unsettled: why, holds: Boolean(why) && !fixedMaybe };
    }),
  };
}
