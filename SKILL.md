---
name: spec-component
description: Writes or changes the contract of one component (a service's entity specs and GraphQL schema, a library's public API, a script's CLI usage, a UI's screens and what people can do on them, a workflow's schedule, access and steps, or a skill's invocation and output formats) from the requirements the solutions using it hand over, complete enough that callers can be tested against a fake built from it alone. Use when someone asks to spec a component, service, library, script, UI, workflow or skill, write its contract, schema or API, or update an existing component's spec for a modify. Use it first, before any code, when someone asks for a new feature or changed behaviour in a component whose spec/ holds a contract, even if they don't mention the spec. Also use it when someone says "spec-component" or "run the spec stage". It's the stage after the solution planner and before building.
compatibility: Requires Node.js 22.22.2 or later in version 22, 24.15 or later in version 24, or 26 and up, for its scripts.
---

# Component spec

Take one component and write its contract: what its callers can rely on, and nothing about how it's built. The contract lives in the component's own `spec/` folder and belongs to the component. Solutions that use the component say what they need of it. The contract is the merged answer to all of them.

The contract has to be precise enough that a caller can be tested against a fake built from the contract alone, with no behaviour left to prose. That's the test for "done".

This skill specs and stops. Don't write tests or code.

## Kinds

The flow below is the same for every kind. What the contract holds, its format and its checks differ, and each kind has a reference file. Read the one for the component's kind before step 3.

| Kind | Contract | Reference |
| --- | --- | --- |
| `service` | Entity, scalar and value type specs, and a GraphQL schema of operations, roles and errors | [references/service.md](references/service.md) |
| `library` | Its public API: exports, their types, behaviour and errors | [references/library.md](references/library.md) |
| `script` | Its CLI usage: arguments, environment, inputs, outputs, exit codes | [references/script.md](references/script.md) |
| `ui` | Its behaviour: screens, what each shows, their states and actions, and what happens on failure. Not its looks. A mobile app is a `ui` with `platform: mobile` | [references/ui.md](references/ui.md) |
| `workflow` | Work that starts by itself: when it runs, what it may reach, what each step does and may change, what Claude may answer in it, and what the person is asked and told. Not what runs it | [references/workflow.md](references/workflow.md) |
| `skill` | How it's invoked, and the formats of the files it writes. Not its procedure | [references/skill.md](references/skill.md) |

Any other kind: stop and say so. A new kind is a change to this skill, its review page and its checks included: `scripts/test/every-kind.test.mjs` fails until each of them knows it.

## What you read

Only the component's own folder. You never open a solution folder, even if you know where one is, because solution folders hold holdout test cases that must not shape the contract.

- **`spec/plan/<solution>/`, one folder per solution that uses the component.** Each is a slice of that solution's plan, copied in for you, laid out like a cut-down solution folder so references resolve as usual:
  - `spec/solution-spec.yaml` holds this component's entry (its only component), and the connections to or from it. A connection's other end names a component that isn't in the slice. That's expected. The review page opens with the entry's `purpose`, so nothing in the contract has to repeat it for the page. If it doesn't say plainly what the component is for, say so in the summary.
  - `plan-context.yaml` holds the solution's `problem`, `budget`, `stakes`, constraints and no-gos. It's about the whole plan, so git ignores it and a fresh clone lacks it. If it's missing, and `solution-spec.yaml` doesn't hold those sections itself as older slices do, ask for the slice to be copied in again. Never commit it, and never quote or paraphrase it in the contract or the records. A finding may cite it by `path:line`.
  - `spec/requirements.yaml` holds the statements of the requirements on this component, keyed by group and then name, as the plan's statement script prints them. It never holds cases.
  - `spec/model-providers/` holds the plan's provider specs, for a service.

  `spec-locations.yaml` at the package root maps each solution's name to its slice, such as `room-booking: spec/plan/room-booking`. Requirements are referenced as `<solution>:requirements.<group>.<name>`. Never edit a slice, and never point `spec-locations.yaml` at a solution folder.
- **The existing contract** in `spec/`, if there is one. It's authoritative for the component.
- **`spec/contracts/<callee>/`:** the contracts of components this one calls, copied in. If a callee has no contract yet, its built declaration files can stand in for one, copied in the same way. Say so in the summary.
- **`spec/conventions/`:** conventions the component must follow, copied in, such as the service framework's declarations. Where a kind's reference names a default for a convention, such as this skill's own framework declarations, the default applies when this folder doesn't hold that convention.
- **`findings/`** at the package root. What's in it was found while working on this component. If it holds anything, the component isn't ready to spec: stop and say so.

If something you need isn't there, such as a slice, a callee's contract or a model provider spec, stop and say what's missing. Don't go looking for it outside the folder.

## Flow

If the component's folder or its key is missing, ask for them before reading anything.

1. **Read the slices.** For each solution, take the component's entry (its `owns` is the best checklist of what the contract must cover), its connections, `stakes`, `budget`, constraints, no-gos and its requirement statements. The rest of each solution is context, not scope. The highest `stakes` across the slices applies.

2. **Check it applies.** The kind must be one of the six above. Then decide the action:
   - **`build`:** no contract exists yet. If one does, the component should have been `modify`: stop and say so.
   - **`modify`:** a contract exists. Read it in full. It must link to this version of the kind's reference, otherwise stop and say so. The tag in the reference's own link, or any later one, counts as this version: a contract hasn't had to change since. A workflow is the exception: it links exactly the reference's own tag, and the checker and the scheduler refuse any other. The checker notes an older one. Follow [Changing a contract](#changing-a-contract) in place of steps 3 to 7.

3. **Find what the contract needs** for every slice at once, the way the kind's reference describes. Each requirement belongs to one solution. One solution never adds requirements to another solution's slice. If two slices can't both be served, that's a [finding](#findings) against the solution whose slice arrived later.

4. **Draft the contract** in the kind's format. Every item cites the requirements it serves. Every capability in an incoming connection's `uses` exists. Nothing appears that no requirement, in any slice, asks for.

5. **Write the drafts and run the checks.** Before the first words go into `review/`, run `node scripts/commit-records.mjs <package> --show-verdicts`: it commits nothing, and has git leave out what mustn't get in ([Review records](#review-records)). Write every file as a draft (`<name>.draft.<ext>` beside its final name, as the kind's reference lists), and write the [provenance record](#provenance-record). Run the kind's check script and fix what it finds, then go through the checks it can't run (see [Checks](#checks)). If it refuses a slice because it's a link or holds more than a slice does, stop: you may have read test cases. Tell the orchestrator, or the person, that the slice has to be copied in again and the contract started over in a new session, and don't carry anything over from this one.

6. **Summarise and wait for approval.** Before the person sees anything, have the items rated:

   1. **Set up the rater.** It's the attention-rater skill (at `ATTENTION_RATER_DIR`, or else the `attention-rater` folder beside this skill's own folder), run as an independent subagent, on a different model from yours whenever one is available: it can't choose its own, and a model tends to miss what it would have got wrong itself. Give it the package folder only, because it must not read outside the package, and the reviewer: the reviewers root and name, from the flags, the environment or the settings the review page saves. If the command finds none, ask the person once.

      ```
      node scripts/review-server.mjs reviewer
      ```

   2. **Note what is to be rated,** once the items read as they should, right before every run of the rater and before every `mark-decided.mjs`:

      ```
      node scripts/goes-ahead.mjs <package> --before-rating
      ```

      It notes which items there are, in `review/rated-contract.json`, so that taking one out later asks for new ratings too. It prints the items to be rated, each with the sum of what it says now (`[of <sum>]`): those that changed, or that rely on a type or a requirement that did, and all of them after a change to what is no item's own, such as prose, a slice or a copied contract.
   3. **Run the rater** on those items, with their sums. It writes `review/attention.json` at the package root. Ask it to write the time in `rated`, and `of: <sum>` in the entry of each item it looked at: a rating without that sum, or with another, doesn't count.
   4. **Put wrong records right.** If its report lists an item whose record is wrong (no entry, or one that leaves out something the item adds), correct the entry, as `own` with `added`, and run the rater again on those items, all together.
   5. **Send what it routes to `specialist:<name>` to that specialist.** Tell the orchestrator which items, and it runs the review. With no orchestrator, run it yourself as an independent subagent on a review bundle, never on the package folder (see "Specialist review" in the attention-rater skill), on a different model from yours whenever one is available, above all when it decides alone. A specialist the profile says decides alone is the whole review of its items: don't ask the person about them unless it hands one back.
   6. **Record what the specialist decided** in the provenance record, change the item to match, and mark it decided, which needs no new rating:

      ```
      node <attention-rater>/scripts/mark-decided.mjs review/attention.json --item <key> --provenance review/provenance.yaml --reviewers-root <root> --wording <sum>
      ```

      The root is the one you gave the rater, and the script refuses without it. The sum is that of the item as it reads now: marked without it, the item counts as not rated. `node scripts/goes-ahead.mjs <package> --sums` prints it for every item, also for one that didn't change, which `--before-rating` leaves out.

      A security decision that changes what people can do or notice, however small, isn't settled by that. Record it as a `specialist-review` block with `outcome: needs-approval` and its `decision`, don't mark it, and ask the person, as "Is the fix worth it" in the attention-rater skill words the question. A fix that was turned down, by the trade-off reviewer or the person, goes in the entry's `why` with the danger that stays. Tell the agent that reads the records before a commit which entries those are: their words are held for as long as the danger stays, and that holds up nothing else.
   7. **Record what it handed back** as a `specialist-review` block with `outcome: cant-decide` on the item's own entry. When part of an item is always the person's (the profile says what is), the specialist decides only its own part: the block then has what it decided in `decision` and what is left in `why`. Never record that as `origin: specialist` or `outcome: decided`, which would settle the person's part too. Splitting the item in two avoids it.
   8. **Have these rated again, once, all together:** what a specialist handed back, whole or in part, an item that now says more than was decided, and one changed by a specialist that doesn't decide alone. Do it before you ask the person about any, even if you could ask at once. Nothing else is rated again.
   9. **Say what the choices trade.** When the ratings are settled, write what each `own` or `built-on` item the person will be asked about trades (see [Provenance record](#provenance-record)), have the same rater check those entries, and correct what it reports: that changes no rating.
   10. **Commit the [review records](#review-records),** before the person sees anything, so nothing the review does can lose what can go in already:

       ```
       node scripts/commit-records.mjs <package>
       ```

   **The summary.** Refer to the drafts by path rather than pasting them, and cover:
   - what the contract offers, and which requirement each part serves, by solution;
   - the checker's output;
   - each item marked as decided, with the words it rests on (the person's quote, or the specialist's decision), so they can see one that was marked by mistake;
   - what you left out and why, and every inference;
   - the provisional decisions, which are the items recorded as `own` or `built-on` in the provenance record, each with what you added and your recommendation;
   - what a specialist handed back whole, and the rest of what it decided in part when that is rated Look, each as a question, so that their answer is in their own words: only those settle it, and a bare accept doesn't;
   - anything unresolved, and what the kind's reference adds.

   The contract files hold only what was approved: no decisions log, no open questions, no why. If the person objects, go back to the earliest step affected.

   **The review page.** The drafts are for reference; the review page is what the person decides on. Start `node scripts/review-server.mjs <package>` as a background process (it needs `npm ci` run once in `scripts/`), fix what it reports, and give the person its URL along with the summary. If you're a Claude Code session, start it with `--wake-command` running `scripts/wake-claude-code.mjs`, so questions asked while nobody watches still get answered. Once you've given them the URL, also run its `wait` command as a background task (in Claude Code, a background shell command whose end wakes you): it ends with a `COMPLETE` line when they press "Tell the spec agent I'm done" on the page. Then run `received`, which tells the page you have it, before you apply anything. Watch it with its `watch` command while they review, and answer each `QUESTION` line with its `reply` command, as short as the question allows. Never write the person's verdicts or answers yourself. A `QUESTION` with `"kind": "find-decision"` means the person says they already decided that item: find their own words for it in your conversation and reply with `--propose-quote "<their words>"` (and `--propose-date` when you know the day), or say you found nothing; the server writes the `told` entry in `review/provenance.yaml` when they confirm it. The page writes that file and never commits it, so that is yours to do: see [Review records](#review-records). Whenever you edit the drafts while the page is up, run its `revising` command before the first edit and `revised` once the checks pass, so the page never shows a half-applied contract.

   **When nothing is left for the person.** A contract doesn't wait for an approval that would decide nothing. Once its review by spec-reviewer is finished and its findings are dealt with ([A reviewer's findings](#a-reviewers-findings)), with no other review due, run `node scripts/goes-ahead.mjs <package>` (with `--modify` when that's how the contract is checked):
   - `GOES AHEAD`: the checker passes, nothing is in `findings/`, the review left nothing unchecked but what is owed (below), every item is recorded and rated as it reads now, nothing is rated Look that the person hasn't decided, nothing waits for a specialist, and no data that was each tenant's becomes shared by all of them, or `global`, without their recorded yes. Go on to step 7 without asking, and tell them in a line or two what the contract offers and that it went ahead because nothing in it that is rated Look is left for them, with the page's URL. Name the items rated Maybe, which stay on the page for them to decide. They can still object, and then you go back like for any objection.
   - `WAITS`, with the reasons: work off those that are yours. The rest is what the person is asked for. A finding rated above Skip that you called moot waits for them, or for a review that no longer finds it. So does one rated Look that you fixed without their having agreed with it. One rated Maybe that you fixed doesn't, but what was written about it stays out of git until they agree with it or another review no longer finds it. What the review couldn't check (`not-checked` in `review/findings.yaml`) isn't a finding, and nobody can agree to it or take it out: see that what stopped it is put right, then have it reviewed again.

     When that can't be put right for now, such as a tool that isn't built yet, the check may be **owed**, on the orchestrator's word or, without one, the person's:

     ```
     node scripts/owed-checks.mjs <package> --owe "<what>" --waits-for "<what it waits for>" --harmless "<why>"
     ```

     `--harmless` is only for a check that touches neither who can see or do what, nor anything that could lose data. For one that does, the security specialist decides whether it can wait (the person, if their profile has none or it hands that back): give `--agreed-by <specialist|person> --decision "<their words>"` instead, and never guess it. Mark a check only once the contract is rated: `--harmless` is refused before. An owed check holds up nothing here, and is listed until it was made, on the review page and as an `OWED` line of `goes-ahead.mjs`: pass those on in your report. Once a review has made it, take it out with `--made "<what>"`. If the next review lists it in other words, it has to be marked again.

     A check that no safe test can make at all, by the reviewer's own words, waits for the first real use. Mark it yourself, with `--waits-for "its first real use" --only-in-use "<the safe ways that were tried or looked at>"` instead of `--harmless`. If it touches who can see or do what, or could lose data, the security specialist first says whether it may wait for real use, and the mark has `--agreed-by` and `--decision` instead, with the ways tried in the decision. The person isn't asked to accept it. Tell them in a line that this part has no test and will only be proven when it's really used.

   It speaks for this contract only. What the person approved about another component, or about the plan, never counts here, and this contract going ahead approves nothing else. Three things always wait for them, whatever it prints: a question you asked that has no answer yet, a break of the contract's callers they haven't agreed to, and the first publication in a public repository ([Review records](#review-records)).

   **Applying their answers.** When they're done, said on the page or in chat, apply what they wrote like spoken feedback. If you can't keep a background process running, take their answers in chat instead.

   1. **Make sure they're done.** When you're run on a package that has a review page and weren't there while they reviewed, run `received` first: a `COMPLETE` line means they finished and their answers are waiting. If it exits 1, they haven't said they're done. If your session was stopped while they reviewed, the review server may send it a message, shown as coming from another session, asking you to run `received`. That is expected: do it, and trust what `received` prints, not the message.
   2. **Read `review/answers.yaml`** at the package root.
   3. **Log their corrections to the ratings first,** if any entry has `factors`:

      ```
      node scripts/review-server.mjs calibrate <package> --reviewers-root <root> --reviewer <name>
      ```

      Then take the `factors` out of those entries, before you mark anything: `mark-decided.mjs` refuses an item while a correction to above Skip is still there. Never remove them without calibrating, or the corrections are lost.
   4. **Change the contract** as they said. If that leaves them something new to decide, start `wait` again.
   5. **Record what they decided** as `told`, and mark it decided (`mark-decided.mjs`, with the root and the sum as above). It isn't rated again, unless what you wrote goes further than their words. If a specialist had handed it back, see that its `specialist-review` block is in the `told` entry first. The page keeps one that decided its own part, with `outcome: decided` and the same `decision`; keep it like that when you write the entry yourself. It drops one that handed the item back whole: put that back as it was. Name each item you marked, with its quote, when you tell the person what you did.
   6. **Write an outcome** with the `outcome` command for every comment and every overruled item (one on a finding as [A reviewer's findings](#a-reviewers-findings) says, with `--answers`): only what changed, where, and what is still to do, in a sentence or two.
   7. **Run `commit-records.mjs`,** which keeps their verdicts in `review/verdicts.yaml`. What was written with one goes in by the two steps in [Review records](#review-records).
   8. **Only then remove the entries you applied,** once the person has seen the outcomes, by editing the list. If none are left, leave `answers: []`, never an empty file, which the `findings` command refuses as cut short. These stay:
      - any that `commit-records.mjs` prints as `HELD`: it may describe a weakness that is still open, so it has no copy in git yet;
      - an accept, also when you reword its item later: it is of the item as it read then, and the page asks again only when the item changed and is still rated Look or Maybe. One with no `verdict-of` was saved before the page kept track of wording: remove that one when you reword its item, as nothing else will;
      - **any on a finding (`finding: <id>`) or on a list of findings (`at: findings`).** The person's dismissal, agreement or approval is what keeps a finding left alone or lets it go ahead, and with the entry gone a dismissed finding rated Skip goes ahead again. They stay until a full review run no longer lists the finding: a follow-up review (`reviewed.since` or `reviewed.items` in the findings file) lists only what it looked at. A dismissal that has gone from the file makes its finding `WAIT`, with that reason: put the entry back, or leave the finding to the person.
   9. **Run `commit-records.mjs` again,** which picks up anything the page wrote to the provenance record and the ratings you changed.
   10. **If `review/findings.yaml` lists anything,** follow [A reviewer's findings](#a-reviewers-findings) too: those don't all wait for the person.

7. **Write the files.** On approval, or once `goes-ahead.mjs` says `GOES AHEAD`, rename each draft to its final name and run the checker again. A provisional decision the person changed becomes `told`, with their words. Run `node scripts/change-rule.mjs <package>`, which puts the rule that behaviour changes go through this skill first in the component's `CLAUDE.md`, so a later session asked to just add a feature sees it. Then commit the approved contract together with its records, as [Review records](#review-records) says.

8. **Report what the contract doesn't show:** each inference, with its requirement and a `path:line` citation into the written files.

9. **Hand over.** Building and test writing start in new sessions. When the person asked you directly for a feature, outside an orchestrated build, have a fresh subagent build it from the committed contract instead, so they don't have to start one.

## Changing a contract

A contract changes for one of two reasons:

- **A solution asks.** A slice is new or has changed, and its component entry carries `changes`, `affects` and `breaking`. Only `changes` drives edits. The slices constrain them.
- **The component itself needs it, or the person asks for it directly:** a new feature, or a usability, security or performance improvement, that no solution asked for. The person tells you what and why. It's checked against every slice like any other change. A request to just add something to the code is this case too: the contract changes first, and the code follows once it's approved (step 9). What it adds may serve no requirement in any slice. Then never cite an unrelated one: leave its `@spec` or `serves` out or empty, as the kind's reference has it, and record it as `told` with the person's words, or `built-on` for what you worked out from them.

Either way:

- Nothing the change doesn't name gets removed, renamed or reworded.
- **Assess whether it breaks callers,** using the kind's reference. Start from `node <skill>/scripts/breaking-changes.mjs <package> [--against <git ref>]`: one `MAJOR`, `CHECK` or `MINOR` line per changed item, then the version effect. A `CHECK` line is yours to decide, and the script can't see behaviour a description or doc comment only implies, so read those changes yourself. The review page's "what changed" view shows the same verdicts. If it would break any slice's requirements, write a finding for each affected solution and stop, unless the person has already agreed the break with those solutions.
- **Public users count only with evidence:** downloads beyond the person's own, dependents, or issues and questions from others. Being published isn't enough. With evidence, the contract keeps what it has committed to, or the change comes with a deprecation plan, or at the very least it's announced and bumps the major version. Propose the additive alternative first where one exists, such as a new field or export beside the old one, marked deprecated. Without evidence, the slices are the only commitments.
- **A slice that has been removed** frees what only it needed, unless there's evidence of public use. Anything else no remaining slice asks for shows up in the "nothing extra" check, and you propose removing it, unless its provenance says the person asked for it (`told` or `built-on`).
- Write only the files you change, add or remove. If `spec/` is tracked by git, edit in place so the person reviews a diff, after asking about any uncommitted changes to those files. Otherwise write `.draft.` siblings, with an empty draft marking a removed file.
- The summary shows the change per file, where to see it (`git diff`, or the drafts), the breaking verdict and its version effect, and every inference. On approval, rename any drafts over their finals, run `change-rule.mjs` as in step 7, and commit the change together with its records, as [Review records](#review-records) says. If the change is dropped, undo it. The records were committed before the review, so undoing the contract doesn't put them back: take out what you added for the change and run `commit-records.mjs` again, so the records in git match the contract that stands.

## Provenance record

Every item you write gets an entry in `review/provenance.yaml` at the package root, saying where it came from, so a reviewer can tell what the person decided from what you decided alone. Write each entry when you write the item, never from memory afterwards. Keys are the kind's items: an export name for a library, an entity or operation path for a service, `<section>.<name>` for a script or a skill, an item's path in `spec/ui.yaml` or `spec/workflow.yaml` for a UI or a workflow. The kind's reference says which.

| `origin` | Means | Also records |
| --- | --- | --- |
| `from-solution` | It says nothing beyond the slices' words | `requirements`: the requirement references it comes from |
| `told` | The person decided it | `quote`: their words, short; `date` |
| `built-on` | You extended something the person decided | `on`: the `told` entry's key; `added`: what you added |
| `own` | You decided it, or part of it, alone | `added`: what you decided, in one line, when the rest of the item comes from its requirements |
| `specialist` | A specialist the reviewer's profile names decided it | `specialist`, `decision`, `why`, `checked` and `date`, as in the attention-rater skill's provenance format |

```yaml
OUTCOME_CODES:
  origin: own
  added: the code for each outcome
Caller:
  origin: from-solution
  requirements:
    - framework-runtime:requirements.auth.caller-from-token
```

**Whatever you add beyond the plan's words is your own choice, and is recorded as one.** Before you write `from-solution`, read the item against the statements it cites, clause by clause. If it says any value or behaviour a caller or a user would notice that they don't, such as a table of codes, a limit or what a form opens with, the item is `own` (`built-on` when it extends something the person told you), with `added` saying what, even when the rest restates its requirements, and however obvious the addition seems. What the conventions or a called component's contract already fix isn't an addition. Naming an item, or choosing how to group capabilities into items, doesn't make it `own` by itself. A helper that exists only to type another item needs no entry. A decision on a reviewer's finding is recorded in the same format under `finding:<id>` (the attention-rater skill's provenance format, "Findings"), but in a file of its own, `review/findings-provenance.yaml`, until the finding is settled ([Review records](#review-records)). Claim `told` only with a quote that covers the whole item. When the item changes, change its entry; when it's removed, remove the entry.

**A choice the person is asked to look at says what it trades.** Every `own` or `built-on` item rated Look or Maybe that the person hasn't accepted yet also has, in its entry, `title` (the decision in at most ten plain words, with the part that matters most to them, so someone who reads only the titles knows what is being decided), `gets` (what it buys the person), `costs` (what it costs them) and `alternative` (the closest one: `text`, `gets` and `costs`). The review page shows them first, because they are what the person decides on. Leave the entry of an accepted item alone unless the item itself changes: adding these to it asks the person again.

```yaml
Mutation.requestExport:
  origin: own
  title: Export links stop working after an hour
  added: an export link works for one hour
  gets: A link sent on by mistake is useless an hour later.
  costs: >
    Anyone who opens the email after an hour has to ask for the
    export again, and wait about a minute for it.
  alternative:
    text: The link works for a week.
    gets: Nobody has to ask twice.
    costs: Whoever finds the email that week can download the data.
```

Say it for someone who will live with the result: what they or their users do, wait for, pay or give up, how often and how much. A number you had to guess is marked as a guess, and one you can't guess is said to be unknown. If the cost is one nobody would mind, say so plainly. Put the cost that could make them say no first, and say the alternative in the same terms. When only callers feel it, say what that means for the person: what breaks, what someone has to build, how long it takes. Explain every name the person may not know by what the thing does. If a cost takes something away, say whether anything uses it today. Leave out where the choice came from (findings, reviews) and what it does to the spec, in `added` too. The page reports what is missing, vague or bookkeeping. It can't see a cost you left out: the attention-rater looks for that.

## Review records

Five files in `review/` are records: `review/provenance.yaml`, `review/attention.json`, `review/rated-contract.json`, which only `goes-ahead.mjs` writes, the person's verdicts, `review/verdicts.yaml`, and their ticks file, `review/ticks.yaml`, when the page has written one. Nothing can rebuild them (the provenance record holds the person's and the specialists' decisions, and a later rating starts from the earlier one), so they're committed, and kept after approval. `commit-records.mjs` writes `review/verdicts.yaml` itself, from `review/answers.yaml`: the last verdict, answer or comment on each item, with its outcome. Never edit it, and never commit a file in `review/` any other way: only the script knows what in it is held, and what's held stays in files that git tracks. So whoever works in the package, on the code too, commits by naming files, never with `git commit -a` or `git add -A`. The script says so with a `NOTE` whenever it holds something, and puts a pre-commit hook in the clone that refuses any other commit of those files in this package, and says what to do instead. A clone has none until the script has run there for the package, and nor does a package that was moved, until the script has run at its new place. A merge, cherry-pick, revert or rebase goes through as long as each entry is as one of the two sides has it. `git commit --no-verify` gets past the hook, so never use that here. A repository with hooks of its own keeps them and doesn't get this one, and a `NOTE` says so on every run: pass that on once. Everything else in `review/` is working state that stays out of git: the person's answers and questions, which you apply and remove, a reviewer's `findings.yaml` and its ratings, `findings-attention.json`, which each review run replaces, `findings-provenance.yaml`, the decisions on findings that are still open, `owed-checks.yaml`, and the server's own files. So is `findings/`.

`node scripts/commit-records.mjs <package>` does both halves. It commits the records and nothing else, whatever is changed or staged, so a contract edited in place still shows as an uncommitted diff, and it adds the ignore lines the package's `.gitignore` lacks. It's for packages only: solution-planner commits a plan's records with its own `scripts/commit-records.mjs`, and this one refuses a solution folder. The list of record files is `RECORDS` at its top. **Words go in only once you've read them.** A comment, an outcome, a decision, what you `added`, the rater's `why`, a comment in the file: any of them can describe a weakness that's still open, whatever item it stands on, and the script can't tell. So a plain run commits only what holds no words, such as an origin, a requirement, a date, a bare verdict or a tick. For the rest it prints `HELD` lines that name the entries and the reason, never the words: nobody has read them yet, a finding is open (one left with `--status logged` holds only what is said on it), the review couldn't check something that isn't [owed](#flow) or there's no `review/findings.yaml` to say, a verdict has no outcome yet, or it has a value, a field or an address the review page doesn't write (in the ratings, a package, skill or reviewer it doesn't know; in the provenance record, an item the contract doesn't have). Every verdict on an open finding, on the findings as a list, or on an item an open finding is about is held too, words or not. Of a held entry, git keeps the version it had. To commit the words:

  1. `node scripts/commit-records.mjs <package> --show-verdicts` prints the words that would go in, from every record, and commits nothing. After them, under `LOGGED`, come the findings that were left as they are, those of earlier reviews too, as far as this folder has them, and under `OWED` the checks that wait for something. It keeps the words in `review/shown-words.yaml`, which git leaves out.
  2. Have them read by an agent that wrote none of them: a separate one, which gets all the command printed. It looks for what [a public repository](#review-records) mustn't hold: above all a weakness the code and docs don't already show. It reads each entry beside every logged finding and owed check, also looks for weaknesses nobody logged, and when in doubt says to leave an entry out. It answers with the names of those entries, as shown.
  3. `node scripts/commit-records.mjs <package> --with-text` commits the words as they were shown, with `--leave-out "<name>"` for each name the reader gave. Such a name is left out of every record it was shown from: git keeps what it had, and it stays out, whoever reads next, until it changes. When it was left out by mistake, or the weakness is gone, `--show-verdicts --take-back "<name>"` puts it among the words to read again. Under `LEFT OUT BEFORE` the reader sees which of the words an earlier reader left out. A name that wasn't shown exits 1, with nothing committed. Words that changed since they were shown are held again, and so are all of them when another finding was logged, or another check became owed, since.

  What's held stays in its file, and goes in by the same steps once nothing holds it. Until the review of the contract has finished, that's nearly every `added` and `why`, so they have no history yet: don't delete or replace those files.

Run it:

- in step 6, once the rater has run and any specialist decision is recorded, before you start the review page;
- once you've written a finding's outcome. While the finding is open, the decision on it is in `review/findings-provenance.yaml`, which git ignores, because it can describe a weakness that's still there. Once the finding is settled, the script shows the entry with the other words, and `--with-text` moves it to the provenance record, commits it and prints `MOVED finding:<id>`. Settled is fixed or moot, and not on your word alone: it was rated Skip, a specialist decided it, the person dismissed it or, for a fix, agreed with it. Never move or commit one yourself. Commit it before the next review run replaces the findings. One whose finding is never settled stays only in the ignored file;
- each time you apply the person's answers, once the outcomes are written and before you remove any entry, and whenever you see the page has written a decision to the provenance record. The page only writes the file. You commit it;
- whenever you change a record outside a review.

**On approval,** commit the records with `commit-records.mjs`, in its two steps for the words, and right after it the contract: everything under `spec/`, `spec-locations.yaml`, `CLAUDE.md` if `change-rule.mjs` changed it, nothing from `review/`, and for a skill its `SKILL.md`, whose name and description are part of the contract, with a message saying what was approved. Commit only those paths, and leave anything else that's changed in the package alone. The provenance record belongs with the contract it describes, so neither goes in without the other.

**In a public repository,** the next push publishes what you commit, and that can't be undone. The contract, the slices and the records are meant to be publishable, so being public is no reason to leave them out, but three things change:

- **The first time, ask.** If the default branch on the remote has no `spec/` yet, ask the person once whether this package's contract and records may be published. Carry on with the review meanwhile, but until they say yes run `commit-records.mjs` only with `--show-verdicts`, which commits nothing, and don't make the approval commit, and tell them the records have no history until then. Once `spec/` is on the remote, that yes has been given: don't ask again.
- **Read the staged diff before every commit,** and what `--show-verdicts` prints before `--with-text`. Look for plan content beyond the component's own entry, connections and statements, test cases, weaknesses the public code and docs don't already show (in the records too), credentials, people's names and details, and paths on someone's machine. `spec/conventions/`, `spec/contracts/` and `spec/plan/<solution>/spec/model-providers/` are copied in from elsewhere, so read them with the same care. Leave out what you find and say so.
- **An older slice** still has the whole plan's sections in `solution-spec.yaml`. Have it copied in again before committing. If one has already been pushed, tell the person: replacing it doesn't take it out of the history.

Before a private repository is made public, or one with no remote gets a public one, the same reading covers everything already committed, history included.

`commit-records.mjs` prints one line starting `COMMITTED`, `UNCHANGED` or `NO-HISTORY` (or `SHOWN`, with `--show-verdicts`). `NO-HISTORY` means the records can't be committed, and the line says why: the package isn't in a git repository, its repository ignores `spec/`, which is how a package keeps its contract out of a repository on purpose (the records then stay out with it, and you don't commit the contract either), or its ignore rules keep the records themselves out. Pass that on in the summary, once, in plain words: what has no history, and that nothing can bring it back. Don't create a repository or change its ignore rules to get round it. If it prints no such line or exits with an error, such as during a merge, nothing was committed: tell the person what it said and don't go on as if it had.

## Findings

When speccing shows that a slice is wrong, write a short Markdown file in the package's `findings/` and stop. It names the solution whose slice it's about, the requirement or part of the component entry by reference, what you found with a `path:line` citation, and a suggested change. Common kinds:

- **A boundary has to move:** a capability a caller needs would break `does-not`, or a rule has no home inside `owns`.
- **The stakes are higher than planned,** such as personal data about other people in a solution planned for personal use.
- **Two slices conflict.**
- **A change would break a solution's requirements.**

It stops this component, and besides it only the components it touches and those that rely on them, directly or through another. The rest of the solution carries on, so name in the finding every part of the plan it's about, by reference, such as `solution-spec.components.billing-service.owns`: that's what tells who has to wait. If it names no component, everyone does.

The finding is carried to that solution's planner. Once its plan is revised and the slice copied in again, this skill runs again in a new session.

## A reviewer's findings

spec-reviewer writes what it finds to `review/findings.yaml`: about the contract (`kind: spec`), the code (`code`) or a solution's plan (`plan`). The thread that works on them follows this section: the spec thread after a review of the contract, the build thread after a review of the code. The contract's own approval is separate (step 6).

**A review covers this component and how it uses others, never a shared component that another project owns.** That one is reviewed and fixed in its own project: a suspected problem in it goes there as a finding, or to the person to pass on, and the work here goes on where it can.

1. **Have them rated first,** before fixing or showing anything. Run the attention-rater as an independent subagent, on a different model from yours whenever one is available, as in step 6: never rate them yourself, because you're the one who will fix them. Give it the package folder, the items (`finding:<id>`, each read from `review/findings.yaml`), the reviewer, `review/findings-attention.json` as the output (never `review/attention.json`, the rater's default: a finding's rating there counts for nothing, and the command says so), and `review/findings.yaml` as what they're rated from (it takes the file's sum before it reads it, and starts over if the file changes meanwhile). Run step 2's command first and give the rater the sum it prints for each finding (`[of ...]`), which it checks a decision on record against. Rate the whole list once after every review run, with no previous ratings: ids are kept from run to run, what they say may not be. Nothing in between needs another rating. Until that's done the old ratings count for nothing and every finding waits. Findings it routes to a specialist go there together, as in step 6 (another model than yours included), and one the specialist's earlier decision or the contract already answers doesn't go back to it. Record the decision in `review/findings-provenance.yaml` under `finding:<id>`, with the finding's sum as `of`. The `findings` command reads it from there, so don't have it rated again. For a specialist that decides alone (by the profile's Specialists table), `origin: specialist`, the `specialist` as the profile names it, `decision`, `why`, `checked` and `date`; for any other, an `own` entry with a `specialist-review` block, `outcome: needs-approval` (or `cant-decide` when it handed the finding back), as the attention-rater skill's provenance format says under "Findings". Never write `origin: specialist` for a specialist that doesn't decide alone: that entry would let the finding go ahead without the person. A decision that doesn't count is named by the next step's command, with the reason: put the entry right.

2. **See what goes ahead:** `node scripts/review-server.mjs findings <package>`. It reads the findings, their ratings, the decisions on record and the person's answers the way the review page does, and prints a line for each finding. **The rule: a finding goes ahead without the person when it's rated Skip or Maybe, or a specialist that decides alone (by the reviewer's profile) has decided it. A Skip that rests on the finding being already decided, whatever the rater says decided it, counts only with that decision on record under `finding:<id>` for its wording now: the person's own words, or such a specialist's. A comment or question of the person's on it comes first: nothing else is done on it until you've answered. One rated Look, or not rated, waits until they agree with it or approve the list (the page's List approved box), and so does one you hand back with `not-fixed`, approved before or not. An approval, a dismissal, a decision or an outcome counts only for the wording it was given on. One they dismissed is left alone, whatever its rating.** Act on what the command prints, never on your own reading of the files:

   | It prints | Do |
   | --- | --- |
   | `GO` | Work on it now, even while others wait. If a specialist decided it, do what its decision says, which may be nothing. A `REVIEWER DECIDED` line under it is the person's own decision on it, typed on the page: do what it says, not the finding's suggested fix, and where it leaves something open, ask them rather than pick. A `DECISION ON RECORD, NOT USED` line is the opposite: it was made on another wording, or can't be matched to this one, so don't follow it. A `COMMENT` line under it is the person's, already answered: do what was agreed there, and don't give its sum again |
   | `ANSWER` | The person wrote something there that has no answer yet. Answer it before anything else on this finding, whatever its level: a question with `reply`, a comment with `node scripts/review-server.mjs outcome <package> --finding <id> --answers <sum> --text "..."`, where the sum is the one its `COMMENT [answers <sum>]` line gives. If the comment objects, or asks for something else than the finding proposes, add `--status not-fixed` and say what you'd do: it waits for them. That goes for one that's already fixed or moot (the line says so) too, and if they ask for the fix to be taken back, take it back first. Only when the comment doesn't object or ask for something else, leave the status out: the finding goes back to where it stood, and a finished one stays finished. Then run the command again |
   | `WAIT` | Leave it for the person, on the review page |
   | `SPECIALIST` | Have the specialist look at it. The person isn't asked. This work isn't finished while one waits |
   | `DISMISSED` | Don't work on it, and take back anything already done for it, finished or not: the fix, and nothing else. If something built since relies on it, say so in the outcome and ask before undoing more. If it was a plan finding, delete its file from `findings/`, or if the planner already has it, have the planner told. Answer a `QUESTION` under it that has no answer with `reply` |
   | `UNDO` | As `DISMISSED`: they dismissed it after you wrote that it was fixed. Once it's taken back, write an outcome without a status |
   | `DONE` | Nothing |

   **A small finding isn't always worth fixing.** Weigh it against the plan's stakes. One that's unlikely and does little harm is fixed in this batch when the fix is quick. When it isn't, leave it and write an outcome with `--status logged` that says why it can wait: "Two people renaming the same list in the same second: the later one wins. A fix needs a version column, and the lists are one person's." That keeps it in `review/logged-findings.yaml`, which only the agent that reads the [records' words](#review-records) is given. Never log anything that touches who can see or do what, or that can lose or damage data: those get fixed and checked however unlikely. The command takes `logged` only for a finding of `low` severity, rated Skip with low impact, that no specialist and no decision of the person's is on. It can't tell what the finding touches, so that part is yours.

   If it exits with an error, or says it can't tell, stop: nothing goes ahead. A `review/findings.yaml` that can't be read whole goes back to the spec-reviewer thread, never yours to mend. A `review/findings-provenance.yaml` or `review/provenance.yaml` that can't be read is this skill's own record: put its YAML right without changing what it says, and run the command again.

3. **Work on those that go ahead, as one batch:** settle all of them before anything is checked or rated again, so each round of fixes costs one review and one rating. Contract findings in the contract (with `revising` and `revised`), code findings in the code. What isn't yours to change goes to the thread that can change it: a contract finding from a review of the code goes to the spec thread. Then [log what a low rating let through](#what-a-low-rating-let-through). Plan findings come last, because a file in `findings/` stops this component: write `findings/<id>.md` for each, as [Findings](#findings) says, with the person's comment on it if there is one. Then it's routed like any other.

4. **If its last line is `WAITING FOR THE REVIEWER: none` and nothing more, carry on** with the next step. If that line names specialists or findings that need an answer, those are still open: get the decisions and write the answers first. Tell the person in a line or two what was found and done, as a note and not a request. Otherwise give them the page's URL and how many wait, and run `wait` in the background as in step 6. When it ends, run `received`. Then run step 2's command again and start over from there.

5. **Write an outcome on each finding you finished,** with the `outcome` command: what changed, where, and what is still to do, in a sentence or two ("`confirmBooking` now refuses a cancelled booking, in `confirm-booking.ts`. The README still describes the old behaviour."). Add `--status fixed`, `moot` (it no longer applies), `logged` (left as it is, step 2) or `not-fixed` (you disagree, or it's theirs to decide: this one waits for them whatever its rating). Not who decided it, why, whether it needs them, or that a reviewer confirmed it: the decision on record and the rating say that, and the page shows both.

6. **Run `findings` once more before you finish,** after the last outcome. The person can dismiss or comment while you work, and an outcome counts as the answer to a comment only with that comment's sum: if `outcome` says a comment still has no answer, it's one you haven't read, or one they changed since. Read it and answer it as `ANSWER` says. Do what the command says now, and only then report. If an entry in `review/answers.yaml` has `factors`, the person corrected a rating: whichever thread you are, a build thread included, run `node scripts/review-server.mjs calibrate <package> --reviewers-root <root> --reviewer <name>`, before anything is reviewed or rated again. It logs every correction it finds, each time it runs, so run it once for the batch, then take the `factors` off the entries on items, or a later run logs them again. Leave the `factors` on a finding where they are, because its rating rests on them. Then run `commit-records.mjs`. The report says what the fixes changed, so whoever runs the reviews can tell whether another is due and what it has to cover: the items and files, whether any fix changed what the contract promises, stored data or access, whether any was for a finding of `medium` severity or more, and whether all that changed was wording. With no orchestrator, that's you: see "How many reviews" in project-orchestrator's SKILL.md.

**A fix that settles something new is a choice, not an outcome.** When the contract change goes further than the finding and the person's decisions, such as a value nobody gave, record the changed item as `own` or `built-on`, and once the batch's wording is settled run the attention-rater on all such items together, with the contract's ratings. Leave the person's earlier accept in `review/answers.yaml`: the page stops counting it by itself when the item changed and is rated Look or Maybe (one with no `verdict-of` it can't tell about, so remove that). It's then on the page's list of choices to tick, whether or not the findings were approved, and its rating says whether it waits. Never ask for agreement in an outcome: nobody is shown it as a question.

### What a low rating let through

An item rated Maybe or Skip is one the person was told they needn't look at. When the item itself turns out to be wrong, so was the rating, or nearly, and the next rating should know. So for each finding you fix whose `breaks` is an item of the contract, look up the level that item had in `review/attention.json` at the time of the review, before anything is rated again. If it was `maybe` or `skip`, and the mistake was in the item, wrong or too vague to build right, log it with the attention-rater's script:

```
node <attention-rater>/scripts/calibration-log.mjs miss --reviewers-root <root> --reviewer <name> --scope <package> --skill spec-component --item <the item's key> --level <maybe|skip> --source finding --what "<one line>"
```

- `what` says which kind of mistake the rating missed, for someone rating another contract: "a limit nobody gave was taken for a detail". Never how to use the weakness, and nothing from a test case.
- A `code` finding is logged for the same reason only: the item led the code wrong. When the item was right and was built wrong, the rating missed nothing.
- A finding has a rating too. One rated `maybe` or `skip`, on the code as well, that was left as it was and later turned out to matter is logged by whoever finds that out, with `finding:<id>` as the item.
- This is not for the person's own corrections of a rating: `calibrate` logs those.
- Log a finding once. A follow-up review may list it again: check the log for the same item and mistake first.
- Not for one that was dismissed, moot, or only about wording, and not for an item rated Look, or not rated. If the item's rating was the person's own correction, log it all the same.

It's the same log their corrections go to, so it needs the same `<root>` and `<name>`. If neither is set, skip it and say so in the report.

When a full review run no longer lists a finding, remove its entry from `review/findings-provenance.yaml`, or from the provenance record if it's there.

## Checks

Each kind's reference names its check script, what it checks, and how to run it. Every kind shares these:

- **Coverage:** every requirement in every slice is served by something in the contract. An item can serve a requirement only partly, when the rest is another component's or the caller's job; the summary then says who serves the rest.
- **Nothing extra:** everything in the contract serves at least one requirement in some slice. Under `modify` this is a note, not an error, because the person may have asked for it directly.
- **References resolve,** including `<solution>:requirements.…` against the slices.
- **Slices:** each slice names its own solution and only this component, and resolves to itself, not to the solution folder it was cut from.
- **Findings:** the package's own `findings/` is empty or absent. A finding on the plan names what it's about by reference, such as `solution-spec.components.billing-service.owns`. One that names this component holds it back, and so does one that names no component, until the planner says whom it touches. One on another component does only if this one relies on it.
- **Width:** contract lines stay within 70 columns, except a URL, or a reference or a `@spec(...)` marker on a line of its own.

Nothing enforces these except you:

- **Contract:** every capability in an incoming connection's `uses` exists.
- **Boundaries:** nothing contradicts any slice's `does-not` or no-gos.
- **Fake:** a fake built from the contract alone could stand in for the component in its callers' tests.

## Asking questions

Questions aren't a step. Collect them as they come up, and ask as soon as an answer could change the contract, at any stage, going back to an earlier step if it does.

- Ask in batches: everything you can ask at that point, in one message, numbered, each with a recommendation, so the person can answer "all as recommended" or change only the ones they disagree with.
- Put hard-to-reverse choices first: identity, names callers will depend on, what's final. Ask those on their own, before drafting around them, when the rest of the draft depends on them.
- Only ask if the answer could change the contract. Look up what the slices, the conventions or the existing contract already say, rather than asking.
- Where a widely used standard gives the answer, such as an HTTP status code or a common limit, or little is at stake and you're fairly sure, draft that answer and carry on rather than asking. It's a choice of yours like any other, however common the standard: record it as `own`, with what you picked in `added`, say in the summary when it's a guess, and have it rated in step 6. Rated Look, it waits for the person, on the review page; one about security goes to the specialist. One rated Maybe or Skip goes ahead without them, listed among the provisional decisions. For example, who may delete an account is theirs or the specialist's, even if most software answers it the same way.
- A limit on how much one call or run may change isn't asked for in any kind of component. Suggest one only where one bad input could do real harm in bulk and stopping costs next to nothing, in a line, and leave it out when they don't take it.
- Go on with whatever doesn't depend on an answer you're waiting for.
- Don't seek approval while an answer that could change the contract is missing, and don't pick a default for the person except as above.
- If nobody can answer, such as in an unattended run, draft each open item as your recommendation, record it as `own`, and keep going until the checks pass. Then stop at step 6: the summary carries the questions, numbered, and you don't write the final files. The summary goes wherever the run's instructions say, or else in your final message.
