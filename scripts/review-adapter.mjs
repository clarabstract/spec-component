// spec-component's adapter for the review viewer (the review-viewer
// package): a component's contract as a review page. The page lists the
// choices the spec agent made itself (from review/provenance.yaml) for the
// reviewer to accept or overrule, what the contract offers and which
// requirements each part serves, and, for a service, one state diagram per
// entity lifecycle. It shows every kind of component: services, libraries,
// UIs, workflows, scripts and skills. It reads only the package folder: never a solution's
// requirement cases.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRater } from 'review-viewer/attention.mjs';
import { docAdapter, docTargets } from 'review-viewer/review-doc.mjs';
import { folderReader } from 'review-viewer/readers.mjs';
import { contractDoc } from './review-doc.mjs';
import { FINDING_RATINGS, SpecLoadError, checkTradeoffs, contractFiles, keptFiles, kindOf, loadContract } from './review-model.mjs';
import { classifyChanges } from './breaking-changes.mjs';
import { outdatedRatings } from './item-sums.mjs';
import { OWED, cantWait } from './owed-checks.mjs';
import { NOTED } from './record-files.mjs';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS_DIR = path.resolve(SKILL_DIR, '..');
const fwd = (p) => p.replace(/\\/g, '/');
const STATE = /^(spec\/|review\/((provenance|findings|findings-provenance|owed-checks)\.yaml|((findings-)?attention|rated-contract)\.json)$|spec-locations\.yaml$|package\.json$|SKILL\.md$)/;

// model -> which of its ratings were made of another text (item-sums.mjs)
const outdatedIn = new WeakMap();

export default docAdapter({
  name: 'spec-component',
  folderLabel: 'package folder',
  url: import.meta.url,
  cli: fileURLToPath(new URL('./review-server.mjs', import.meta.url)),
  // rated refs are the provenance keys: an item's `on:` target, and its
  // `note:` target when it is also a choice to tick. A finding's is
  // `finding:<id>`, and the findings' ratings are a file of their own: git
  // leaves it out, as it does the findings, and each review run replaces both
  attention: {
    file: ['review/attention.json', FINDING_RATINGS],
    targetOf: (ref) => (ref.startsWith('finding:') ? ref : [`on:${ref}`, `note:${ref}`]),
    // a Skip of an item that reads otherwise now is drawn as Maybe; the findings' file says itself what it was made of
    outdated: (model, ref) => !ref.startsWith('finding:') && outdatedIn.get(model)?.(ref) === true,
    rater: () => loadRater([process.env.ATTENTION_RATER_DIR, path.join(SKILLS_DIR, 'attention-rater')]),
  },
  words: { agent: 'spec agent', work: 'contract' },

  check: (dir) => (existsSync(path.join(dir, 'spec')) ? null : `${dir} has no spec/ folder`),
  // a contract of its own: a package whose spec/ holds only slices and copies of others' contracts has nothing to show
  holds: (dir) => kindOf(folderReader(dir)) !== null,
  // the solutions whose slices it holds; other sources in spec-locations.yaml aren't solutions
  partOf: (model) => model.slices.map((s) => /^spec\/plan\/([^/]+)$/.exec(s.folder)?.[1]).filter(Boolean),

  files: {
    watch: ['spec/**', 'review/provenance.yaml', 'review/findings.yaml', 'review/findings-provenance.yaml', OWED, 'review/attention.json', NOTED, FINDING_RATINGS.file, 'spec-locations.yaml', 'package.json', 'SKILL.md'],
    state: (rel) => STATE.test(rel),
    snapshot: (reader) => contractFiles(reader),
    kept: (reader) => keptFiles(reader),
    // drafts are what is under review, not a state to compare against
    drafts: () => [],
  },

  load: (dir, reader = folderReader(dir)) => {
    const loaded = loadContract(dir, reader);
    checkTradeoffs(reader, loaded.model, docTargets(contractDoc(loaded.model)).notes, loaded.lines);
    // a mark that doesn't hold (any more) leaves the check as unchecked, as goes-ahead.mjs has it
    for (const n of loaded.model.findings?.notChecked ?? []) n.refused = n.owed ? cantWait(dir, loaded.model, n, n.owed) : null;
    outdatedIn.set(loaded.model, outdatedRatings(dir, loaded.model, reader));
    return loaded;
  },
  isLoadError: (e) => e instanceof SpecLoadError,
  doc: contractDoc,
  // breaking-change verdicts in the "what changed" view (breaking-changes.mjs)
  classify: (oldReader, newReader, dir) => classifyChanges(oldReader, newReader, dir).changes,
  codeFiles: [new URL('./review-doc.mjs', import.meta.url), new URL('./review-model.mjs', import.meta.url), new URL('./item-sums.mjs', import.meta.url), new URL('./owed-checks.mjs', import.meta.url), new URL('./lifecycle-diagram.mjs', import.meta.url), new URL('./library-api.mjs', import.meta.url), new URL('./markdown-contract.mjs', import.meta.url), new URL('./ui-contract.mjs', import.meta.url), new URL('./workflow-contract.mjs', import.meta.url), new URL('./contract-checks.mjs', import.meta.url), new URL('./breaking-changes.mjs', import.meta.url)],

  answerer: {
    readFirst: (dir) => `You are a new session and know only what is on disk. Before answering, read the contract in ${fwd(path.join(dir, 'spec'))} (drafts shadow their finals), the provenance record ${fwd(path.join(dir, 'review', 'provenance.yaml'))}, for a question on a finding the decisions on open findings in ${fwd(path.join(dir, 'review', 'findings-provenance.yaml'))} if it's there, and ${fwd(path.join(SKILL_DIR, 'SKILL.md'))} with the reference for the component's kind in ${fwd(path.join(SKILL_DIR, 'references'))}.`,
    readable: (dir) => [dir, SKILL_DIR],
    held: (copy) => `The spec agent is revising the contract right now, so the files in spec/ may be half-edited. The reviewer sees the version from before the revision, and asks about that one. It is copied, with the same layout, to ${copy}: read the contract and the provenance record from there instead, and answer about that version. If the question touches something the revision may change, say so briefly.`,
    unfinished: "The spec agent's last revision of the contract didn't finish cleanly, so the files may be half-edited. If something in them looks inconsistent, say so rather than explaining it away.",
  },
});
