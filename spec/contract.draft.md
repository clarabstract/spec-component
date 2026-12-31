<!-- format: https://github.com/clarabstract/spec-component/blob/v0.8/references/skill.md -->
# spec-component

Writes or changes the contract of one component, a service, library,
script, UI, workflow or skill, as the one answer to every solution
that uses it. It is run as an agent of its own, on the component's
folder. Other agents and programs also run or import a few of its
scripts, and follow one section of its SKILL.md.

What is named here is what others can rely on. Any other script,
command, option, export, printed line or file is the skill's own, and
can change without notice. `<skill>` is this skill's folder and
`<package>` the component's.

## Arguments

| Name | Required | Meaning | Serves |
| --- | --- | --- | --- |
| `package` | Yes | The component's own folder. It reads and writes no other component's folder and no solution's. A package that `spec-locations.yaml` names is only looked at to see that a named kind of value is there. Besides that it uses its own and the attention-rater's files, and the reviewer's folder, where it adds to their log. It asks for it when it isn't given | @spec(partly: "spec-pipeline:requirements.setup.any-computer") @spec(partly: "spec-pipeline:requirements.test-cases.hidden-from-builders") |
| `component` | Yes | The component's key in the plans. It asks for it when it isn't given | @spec(partly: "spec-pipeline:requirements.integrations.problem-to-working-solution") |
| `slices` | For a solution | `spec/plan/<solution>/` in the package, one for each solution that uses the component, and `spec-locations.yaml` naming each. In the [slice format](https://github.com/clarabstract/solution-planner/blob/v0.5/references/solution-spec-format.md#slices), `plan-context.yaml` included. All of them are served at once, whichever one is new | @spec(partly: "spec-pipeline:requirements.contracts.serve-every-solution") @spec(partly: "spec-pipeline:requirements.approve.before-next-stage") |
| `contracts` | When it calls others | `spec/contracts/<callee>/`: the contract of each component this one calls. `spec/conventions/` holds any conventions it has to follow. It stops and says so when one is missing, and never looks for it elsewhere | @spec(partly: "spec-pipeline:requirements.contracts.callers-need-nothing-else") |
| `change` | No | What to change in an existing contract when no slice asks for it, and why, in the person's words | @spec(partly: "spec-pipeline:requirements.approve.behaviour-through-contract") |
| `reviewer` | Yes | Who the contract is reviewed for: the folder that holds a folder for each reviewer, and their name in it. From `--reviewers-root` and `--reviewer`, else `REVIEWERS_ROOT` and `REVIEWER`, else what the review page saved. With none, it asks once | @spec(partly: "spec-pipeline:requirements.setup.any-computer") |
| `ATTENTION_RATER_DIR` | No | The environment variable that says where the attention-rater skill is. Default: the `attention-rater` folder beside this skill's | @spec(partly: "spec-pipeline:requirements.setup.any-computer") |

## Outputs

The contract is the first two of these for a service, and one of the
next five for the other kinds. Until it is approved, each file is a
draft beside its final name, `schema.draft.graphql` for
`schema.graphql`, and is read in place of it. A change to a contract
that git already has is an uncommitted edit instead.

- `spec/schema.graphql`: a service's operations, with their roles and
  errors. `spec/framework.graphql`, beside it, holds the declarations
  it uses. Format:
  https://github.com/clarabstract/spec-component/blob/v0.8/references/operation-spec-format.md
  @spec(partly: "spec-pipeline:requirements.contracts.callers-need-nothing-else")
- `spec/entities/<entity>.yaml`: what a service keeps, a file for each
  entity. `spec/scalars/` and `spec/value-types/` hold its named kinds
  of value, in the same format:
  https://github.com/clarabstract/spec-component/blob/v0.10/references/entity-spec-format.md
  @spec(partly: "spec-pipeline:requirements.contracts.callers-need-nothing-else")
  @spec(partly: "spec-pipeline:requirements.contracts.shared-data-declared")
- `spec/api.d.ts`: a library's public API, or `spec/api.md` when it
  isn't in TypeScript or JavaScript. Format:
  https://github.com/clarabstract/spec-component/blob/v0.8/references/library.md
  @spec(partly: "spec-pipeline:requirements.contracts.callers-need-nothing-else")
- `spec/cli.md`: how a script is run, and what it reads, writes and
  exits with. Format:
  https://github.com/clarabstract/spec-component/blob/v0.8/references/script.md
  @spec(partly: "spec-pipeline:requirements.contracts.callers-need-nothing-else")
- `spec/ui.yaml`: a UI's screens, and what people can do on them.
  Never how it looks. Format:
  https://github.com/clarabstract/spec-component/blob/v0.8/references/ui.md
  @spec(partly: "spec-pipeline:requirements.contracts.callers-need-nothing-else")
- `spec/workflow.yaml`: when a workflow runs, what it may reach and
  do, and how it fails. Format:
  https://github.com/clarabstract/spec-component/blob/v0.10/references/workflow.md
  @spec(partly: "spec-pipeline:requirements.contracts.callers-need-nothing-else")
  @spec(partly: "spec-pipeline:requirements.integrations.workflow-in-service")
- `spec/contract.md`: how a skill is invoked, the files it writes and
  what it promises. Its name and description are the frontmatter of
  its `SKILL.md`, which this skill also writes. Format:
  https://github.com/clarabstract/spec-component/blob/v0.8/references/skill.md
  @spec(partly: "spec-pipeline:requirements.contracts.callers-need-nothing-else")
- `review/provenance.yaml`: where each item of the contract came from,
  and the decisions on findings that are settled. Format:
  https://github.com/clarabstract/attention-rater/blob/v0.2/references/provenance-format.md
  @spec(partly: "spec-pipeline:requirements.review.origin-shown")
  @spec(partly: "spec-pipeline:requirements.review.decisions-kept")
- `review/findings-provenance.yaml`: the decisions on a reviewer's
  findings that are still open, in the same format. It can describe a
  weakness that is still there, so `commit-records.mjs` has git ignore
  it, and says so in a `NOTE` when git would still take it. Format:
  https://github.com/clarabstract/attention-rater/blob/v0.2/references/provenance-format.md
  @spec(partly: "spec-pipeline:requirements.review.origin-shown")
  @spec(partly: "spec-pipeline:requirements.review.decisions-kept")
- `findings/<id>.md`: a mistake in a solution's plan, for that
  solution's planner. While there is one, this component is held back.
  It names the solution, every part of the plan it is about by
  reference, what was found and where, and a suggested change. Format:
  https://github.com/clarabstract/spec-component/blob/v0.9/SKILL.md#findings
  @spec(partly: "spec-pipeline:requirements.integrations.wrong-plan-gets-fixed")
- `review/logged-findings.yaml`: small findings that were left as they
  are, each with why. An `offered: <date>` that a caller adds to an
  entry stays. Git ignores the file. Format:
  https://github.com/clarabstract/review-viewer/blob/v0.45.0/docs/server.md#findings-what-goes-ahead
  @spec(partly: "spec-pipeline:requirements.review.waits-only-where-needed")

## Calls

None

## Promises

What a contract is:

- `enough-for-callers`: it says everything a caller or a user could
  notice, refusals and failures included, and nothing about how the
  component is built. A fake built from it alone can stand in for the
  component in its callers' tests.
  @spec(spec-pipeline:requirements.contracts.callers-need-nothing-else)
- `one-answer-for-all`: it meets what every slice asks. When two can't
  both be met, that is a finding against the solution whose slice came
  later.
  @spec(partly: "spec-pipeline:requirements.contracts.serve-every-solution")
- `says-what-breaks`: before a change is approved, it says whether it
  breaks callers, and what that does to the version. One that would
  break what a slice asks stops, with a finding for each solution,
  unless the person already agreed to it with those solutions.
  @spec(partly: "spec-pipeline:requirements.contracts.serve-every-solution")
- `keeps-public-promises`: when there is evidence that people outside
  these solutions use the component, such as downloads, dependents or
  their questions, the contract keeps what it promised them or comes
  with a way out of it. At the least, the change is announced and is a
  new major version. Being published is no evidence.
  @spec(partly: "spec-pipeline:requirements.contracts.public-promises-kept")
- `cites-its-requirements`: every item names the requirements it
  serves, and every requirement in a slice is served. What nobody
  asked for is left out of a new contract, and pointed out in a
  changed one before it is approved, unless the person asked for it.
  @spec(partly: "spec-pipeline:requirements.contracts.trace-to-requirements")
- `declares-shared-data`: a service's contract marks data that every
  tenant shares, and says who may write it. When the requirements
  don't say who, it asks the person, and tells them what that lets
  those people do. Data that was each tenant's becomes shared, or is
  copied to every tenant, only with their recorded yes, whatever its
  rating. `goes-ahead-alone` checks that for an entity that becomes
  shared or replaces one that is gone. Data moved another way, such as
  into a new field of a shared entity, is the agent's to notice.
  @spec(partly: "spec-pipeline:requirements.contracts.shared-data-declared")

What it leaves alone:

- `never-sees-cases`: it never opens a solution folder, and outside
  the package reads only what `package` above says, so it doesn't
  learn what the test cases check. Its checks refuse a slice that is a
  link, resolves to another folder or holds more than a slice does.
  They run after it has read the slice, so a contract written from a
  refused one is started over in a new session. For the rest this is
  an instruction and not a barrier.
  @spec(partly: "spec-pipeline:requirements.test-cases.hidden-from-builders")
- `specs-and-stops`: it writes no tests and no code. Building starts
  apart, from the approved contract. When the person asked for a
  feature directly, outside an orchestrated build, it has another
  agent build it then.
  @spec(partly: "spec-pipeline:requirements.approve.before-next-stage")
  @spec(partly: "spec-pipeline:requirements.approve.behaviour-through-contract")
- `stops-on-a-wrong-plan`: when it finds a mistake in a slice, it
  writes the finding and stops, and changes neither the slice nor the
  contract to get round it. It goes on when it is run again on a
  corrected slice.
  @spec(partly: "spec-pipeline:requirements.integrations.wrong-plan-gets-fixed")

What the person decides, and when:

- `waits-for-approval`: the contract is committed, and any drafts take
  their final names, only once the person approves them, or as
  `goes-ahead-alone` says. That speaks for this contract and no other.
  The commit holds the contract and what goes with it, and nothing
  else that changed in the package.
  @spec(partly: "spec-pipeline:requirements.approve.before-next-stage")
- `goes-ahead-alone`: a contract doesn't wait when its checks pass,
  its review is finished with every finding settled and nothing left
  unchecked, everything in it is rated, what is rated as worth a look
  was decided by the person, and nothing waits for a specialist. A
  check that can't be made yet, such as one that needs a tool nobody
  built, may be marked as owed, with what it waits for, when whoever
  runs this skill says so. It then holds nothing up, and is listed
  until it was made. So may one that no safe test can make at all,
  such as a payment that really goes out. It says what was tried,
  waits for the first real use, and the person is told of it, not
  asked to accept it. One that touches who can see or do what, or that
  could lose data, may be owed only when a specialist that decides
  alone or the person agrees. The script refuses a mark without that
  only where the records or ratings show a specialist on an item the
  check may be about, or an item has no rating yet. Otherwise it is
  the word of the agent that marked it, which the `OWED` line gives
  with its reason. An item counts as rated only as it reads now. A
  slice or a copied contract that changed since asks for a new look
  too. The person is told, and can still object. Three things always
  wait for them: a question without an answer, a break they haven't
  agreed to, and the first time the contract would be published.
  @spec(partly: "spec-pipeline:requirements.approve.before-next-stage")
  @spec(partly: "spec-pipeline:requirements.review.waits-only-where-needed")
- `contract-comes-first`: asked for a new feature or for any other
  change a caller could notice, however small and whoever asks, it
  changes the contract before the code. Once a contract is approved,
  the component's `CLAUDE.md` says so to later sessions, in a block of
  its own that leaves the rest of the file alone.
  @spec(partly: "spec-pipeline:requirements.approve.behaviour-through-contract")
- `shows-origins`: every item's record says whether it comes from the
  requirements, the person, a specialist or the agent alone. Whatever
  goes further than the plan's words counts as the agent's own, and
  says what was added. `told` always has the person's words.
  @spec(partly: "spec-pipeline:requirements.review.origin-shown")
- `choices-say-what-they-trade`: each choice of its own that the
  person is asked to look at says what they get, what it costs them,
  and both for the closest alternative, in plain words. A guessed
  number is called a guess.
  @spec(partly: "spec-pipeline:requirements.review.choices-comparable")
- `asks-together`: it asks everything it can at once, each question
  with a suggested answer, and goes on with what doesn't depend on
  them. Where a common standard gives the answer, or little is at
  stake and it is fairly sure, it drafts that answer instead, recorded
  as a choice of its own and rated like any other. The person decides
  one rated as worth a look. Any other goes ahead without them, listed
  in the summary.
  @spec(partly: "spec-pipeline:requirements.review.questions-together")
  @spec(partly: "spec-pipeline:requirements.review.waits-only-where-needed")
- `rated-by-another`: it never rates its own items or the findings on
  them. It has the attention-rater skill do that as a separate agent,
  on another model when there is one. What goes to a specialist that
  decides alone is settled there, without the person, but for a change
  made for security that people would notice, which waits for the
  person's yes, and for a part that is always the person's: the
  specialist hands that back, and it is rated by itself, so the person
  is asked only when it is worth a look. What a specialist hands back
  whole, only the person's own words since then settle. An item
  somebody decided is marked so instead of rated again, and listed for
  the person with the words that rests on. Two things are added to the
  reviewer's log: each rating the person corrects, and each mistake in
  an item, or left as it was after a finding, that a low rating let
  through. An item that was right and was built wrong isn't one.
  @spec(partly: "spec-pipeline:requirements.review.security-goes-to-specialist")
  @spec(partly: "spec-pipeline:requirements.review.ratings-learn")
- `findings-that-go-ahead`: a reviewer's finding is worked on without
  the person when it is rated, not as worth a look, and doesn't wait
  for a specialist, or when a specialist that decides alone decided
  it. Any other waits until the person agrees. One they dismissed is
  left alone, and a question or comment of theirs is answered first.
  Their word counts for the finding as it read then. The `findings`
  command below applies this rule.
  @spec(partly: "spec-pipeline:requirements.review.waits-only-where-needed")
  @spec(partly: "spec-pipeline:requirements.review.security-goes-to-specialist")
- `reviewers-findings`: the section of SKILL.md of that name is what
  any thread follows that works on a review's findings, a build's
  included: how they are rated, worked on, answered, and reported, and
  when that thread logs the ratings the person corrected. It is at
  https://github.com/clarabstract/spec-component/blob/v0.10/SKILL.md#a-reviewers-findings
  @spec(partly: "spec-pipeline:requirements.review.waits-only-where-needed")
- `keeps-decisions`: where each item came from, its ratings, and the
  person's verdicts, comments and ticks are kept in the package's git
  history, beside the contract. What is written in words goes in once
  an agent has read it and found no weakness that is still there, and
  never while the last review has a finding open or something it
  couldn't check that isn't owed. A small finding left on purpose
  holds back only what is said on it. The rest, what is said on the
  item it is about included, goes in once an agent that didn't write
  it has read it beside the findings left that way and the checks that
  are owed, without the entries that describe one. Until then it is
  only in the package's folder, with no history. Nothing but
  `commit-records.mjs` below commits a file in `review/`, and whoever
  works in the package commits by naming files, never everything that
  changed. The block in the component's `CLAUDE.md` says that too, and
  a git hook refuses any other commit that adds or changes one of this
  package's records. It lets through what a commit on a branch or a
  tag already has and, while a merge, cherry-pick, revert or rebase is
  being finished, entries that are as one of the two sides has them. A
  new clone has no hook until `commit-records.mjs` has run there for
  the package. `git commit --no-verify` gets past it, and a repository
  that has its own hooks doesn't get it, which a `NOTE` says each
  time. To take it out, delete the `pre-commit` file that it names
  when it refuses. The next run of the script puts it back.
  @spec(partly: "spec-pipeline:requirements.review.decisions-kept")

What a workflow's contract always says:

- `workflow-timing`: its schedule and time zone, what becomes of
  missed starts, when a run is stopped, whether a failed one is tried
  again, and how long after a start a run has to have finished. Its
  checks refuse a fixed start at an hour the clocks skip or repeat.
  @spec(partly: "spec-pipeline:requirements.workflows.starts-when-promised")
  @spec(partly: "spec-pipeline:requirements.workflows.stops-on-time")
  @spec(partly: "spec-pipeline:requirements.workflows.silence-noticed")
- `workflow-cut-off`: with `missed: once`, a start that was cut off
  because the computer went off or to sleep, or what runs workflows
  stopped, is run once more. A run never carries on after a sleep.
  Each workflow that makes up missed starts or tries a failed one
  again says in `input-good-for` how long another try may go on with
  what the last one read: a time, always, or not at all. Past that it
  starts over with fresh data. A new start always reads for itself.
  Whatever runs the workflow keeps what a try saved until the start is
  over, and then deletes it. The agent proposes the time from what the
  steps read, and asks the person only when it is a real choice.
  @spec(partly: "spec-pipeline:requirements.workflows.starts-when-promised")
- `workflow-latest-try`: a workflow that makes up missed starts or
  tries a failed one again says how long after a start was due a run
  for it may still begin, in `begins-within`: how late what comes out
  of it is still of use. No limit holds for every workflow. The agent
  proposes one from what the workflow is for, and asks the person only
  when it is a real choice. A further try that would begin later is
  dropped, the start has failed, and the format has whatever runs the
  workflow tell the person.
  @spec(partly: "spec-pipeline:requirements.workflows.starts-when-promised")
  @spec(partly: "spec-pipeline:requirements.workflows.failure-noticed")
- `workflow-programs`: every other program it starts that isn't part
  of its own package, with the setting that says which one. What the
  program is made to reach is listed like anything else. It is never a
  shell or an interpreter handed text to run, and is never handed text
  others wrote in its arguments. The checks point each one out, and
  that is looked at by hand. The contract says what a run does when
  one is missing or too old, which the workflow's program checks.
  @spec(partly: "spec-pipeline:requirements.workflows.limited-reach")
- `workflow-access`: every service operation, outside system, file,
  setting and credential it may use, and any extra access that comes
  with them. Where each service and outside system is, the one that
  runs Claude included, is a setting, so a test can point the program
  at a stand-in. Nothing it may write runs workflows: its checks
  refuse what says it does, and the rest is checked by hand. The
  contract only declares this. The place it runs has to enforce it,
  and the format says what whoever schedules it makes sure of first.
  @spec(partly: "spec-pipeline:requirements.workflows.limited-reach")
- `workflow-repeats`: for each step that changes something, why
  running it twice, twice at once, or again after it stopped partway
  is all right. What a later start needs is never kept in a file on
  the computer.
  @spec(partly: "spec-pipeline:requirements.workflows.safe-to-repeat")
- `workflow-failures`: each kind of failure, by a name and an exit
  code that give away nothing the workflow read, and what each step
  does when something fails. The format has whatever runs it tell the
  person of every start that got no run.
  @spec(partly: "spec-pipeline:requirements.workflows.failure-noticed")
  @spec(partly: "spec-pipeline:requirements.workflows.nothing-leaks")
- `workflow-limits`: a workflow needs no limit on how much a run may
  change, and its contract doesn't ask for one. The agent may suggest
  one, for a component of any kind, only where one bad input could do
  real harm in bulk and stopping costs next to nothing. A workflow
  that has one counts what each try changes by itself. A run about to
  go over changes nothing more, ends as `over-limit`, and the person
  is told.
  @spec(partly: "spec-pipeline:requirements.workflows.big-changes-stop")
- `workflow-claude`: for each step where Claude judges something, all
  it is given, every answer it may give and what each leads to, and
  that an answer that isn't on the list changes nothing. Claude gets
  no tools and no credentials. Where it has read text that others may
  have written, no answer alone deletes for good, spends money, gives
  access or sends anything to someone else. The checks refuse one that
  says it does, or that calls an operation whose own contract says it
  removes a record or sends data on. Whether each answer and source is
  described truly is checked by hand.
  @spec(partly: "spec-pipeline:requirements.workflows.claude-stays-in-bounds")
- `workflow-questions`: where the person is asked, what goes on
  meanwhile, and when they are asked again, which is never on every
  run.
  @spec(partly: "spec-pipeline:requirements.workflows.questions-dont-block")
- `workflow-anywhere`: nothing that belongs to one computer: no path,
  no address on it, and nothing of what runs it. What differs is a
  setting.
  @spec(partly: "spec-pipeline:requirements.workflows.runs-anywhere")

What others run and import. All of it is in `<skill>/scripts/`,
wherever the skill is, and works through a link to that folder too:

- `scripts-run-anywhere`: they need Node 22.22.2 or later in version
  22, 24.15 or later in version 24, or 26 and up, and `npm ci` run
  once in `<skill>/scripts/`. Exit 2 is wrong usage, with the usage on
  stderr, or no contract where one was named. Any other failure exits
  1 unless said otherwise below, with the reason on stderr. No path is
  built in.
  @spec(partly: "spec-pipeline:requirements.setup.any-computer")
- `commit-records.mjs`: commits a package's review records and nothing
  else, whatever else is changed or staged, and adds to its
  `.gitignore` what keeps the rest of `review/` out. Every run that
  exits 0 in a git repository leaves the rest of `review/` ignored and
  the hook of `keeps-decisions` in place, or says in a `NOTE` what it
  couldn't do.

  ```
  commit-records.mjs <package> [-m "<message>"]
      [--show-verdicts [--take-back "<name>"]...
       | --with-text [--leave-out "<name>"]...]
  ```

  The plain command commits nothing written in words, only values and
  names it can check. `--show-verdicts` prints the words that could go
  in, for someone to read, and commits nothing. `--with-text` then
  commits those, if they still read the same. No words are among them
  while the last review has a finding open or something it couldn't
  check that isn't owed, or when there is no finished review. What is
  owed is printed with the words, for the reader. A finding that was
  `logged` holds back only what is said on it. The script knows of no
  other weakness, so whoever reads the words names each entry that
  describes one that is still there with `--leave-out`. It stays out
  until it changes, or until `--take-back` has it shown again, and the
  next reader is told that it was left out before. That holds in this
  folder: another clone doesn't know of it, nor has the words.
  Deleting the ignored files in `review/`, as `git clean -X` does,
  loses the list while the words stay: the next reader is shown them
  as new.

  The last line on stdout starts with one of these, and it exits 0:

  - `COMMITTED`: then the commit and the files
  - `UNCHANGED`: there was nothing to commit
  - `SHOWN`: with `--show-verdicts`
  - `NO-HISTORY`: then why the records can't be kept in git, which the
    person has to be told

  Lines before it that start with `HELD` name what was left out, and
  why, without its words, and a `NOTE` then says which files still
  have it. Exit 1, with the reason on stderr: nothing was committed. A
  solution folder is refused with exit 2: solution-planner commits a
  plan's records with a script of its own.
  @spec(partly: "spec-pipeline:requirements.review.decisions-kept")
- `check-spec.mjs`: checks a service's contract against its slices,
  drafts in place of their finals. The other kinds have
  `check-library.mjs`, `check-markdown-contract.mjs` for a script or a
  skill, `check-ui.mjs` and `check-workflow.mjs`, which take no
  `--slices`.

  ```
  check-spec.mjs <package>/spec --slices [--modify]
  check-<kind>.mjs <package>/spec [--modify]
  ```

  `--modify` is for a change to an existing contract. Each checks the
  format, that every reference resolves, that every requirement in
  every slice is served, that nothing extra is there, that each item
  has a record, and that `findings/` holds nothing against this
  component. It prints a line for each error, then each note, then a
  count of both. Exit 0: no errors. Exit 1: errors. A contract that
  can't be parsed is an error. Exit 2: there is no contract there. It
  names requirements and never prints what they say.
  @spec(partly: "spec-pipeline:requirements.contracts.trace-to-requirements")
  @spec(partly: "spec-pipeline:requirements.contracts.serve-every-solution")
- `review-server.mjs`: serves a contract's review page, and carries
  what is said there between the person and the agent.

  ```
  review-server.mjs <package>
  review-server.mjs wait|received <package>
  review-server.mjs reply <package> <id> --text "<answer>"
  review-server.mjs outcome <package> --finding <id>
      --text "<what changed>" [--answers <sum>]
      [--status fixed|moot|logged|not-fixed]
  review-server.mjs findings <package>
  review-server.mjs reviewer [--reviewers-root <root>]
      [--reviewer <name>]
  review-server.mjs calibrate <package>
      [--reviewers-root <root>] [--reviewer <name>]
  review-server.mjs restart
  ```

  - The first keeps running. Its first line on stdout is
    `SERVING <url>`
  - `reply` answers a question the person asked on the page, by its id
  - `wait` ends when the person says they are done, with a `COMPLETE`
    line and exit 0. Exit 1: it stopped without that, such as when the
    session it was started from has gone or there is no such package.
    Stderr says which
  - `received` tells the page that the agent has the answers, and
    prints the same line. Exit 1: the person hasn't said they are
    done, or the page can't be reached. Stderr says which
  - `outcome` says on the page what became of a finding. `--answers`
    names the comment it answers, by the sum that `findings` prints.
    Exit 1: nothing was written
  - `findings` prints a line for each finding, starting with `GO`,
    `ANSWER`, `WAIT`, `SPECIALIST`, `DISMISSED`, `UNDO` or `DONE`.
    Indented lines under it belong to it: `REVIEWER DECIDED`, with the
    person's own words, `DECISION ON RECORD, NOT USED`,
    `COMMENT [answers <sum>]:` with what they wrote, and
    `QUESTION <id>`. Everything is settled or free to work on only
    when the last line is exactly `WAITING FOR THE REVIEWER: none`.
    Exit 1: it can't tell, and nothing goes ahead
  - `reviewer` prints who the review is for, as JSON: `reviewersRoot`
    and `reviewer`, each `null` when it isn't known. Exit 0: both are
    known. Exit 1: one isn't
  - `calibrate` adds each rating the person corrected to their log,
    and says on stderr what it added. It adds the same ones again when
    it is run again. Exit 1: nothing was added
  - `restart` moves the running server to the code as it is now, and
    is for after any update. It prints `RESTARTED`, or `STARTED` when
    none was running, and exits 0. Exit 1, with
    `NOT RESTARTED: <why>`: the old one goes on

  What each does in full is review-viewer's to say, at the version
  this skill installs:
  https://github.com/clarabstract/review-viewer/blob/v0.45.0/docs/server.md
  @spec(partly: "spec-pipeline:requirements.review.waits-only-where-needed")
  @spec(partly: "spec-pipeline:requirements.review.origin-shown")
  @spec(partly: "spec-pipeline:requirements.review.decisions-kept")
- `workflow-contract.mjs`: a module for whatever puts a workflow on
  its schedule. It reads no files: the caller hands over the text. It
  says whether that has the format's layout. Whether the contract
  holds together is for `check-workflow.mjs`, so run that first.

  - `findWorkflowContract(exists)`: the file name of the contract,
    without a folder: `workflow.draft.yaml` before `workflow.yaml`, or
    `null`. `exists` is given each of those names and says whether it
    is in the `spec/` folder
  - `parseWorkflowContract(text)`:
    `{ format, title, description, items, problems }`. `format` is
    `{ link, version, reads }`: the format link as written, the
    version it names, such as `v0.10`, and the version this module
    reads. A contract in another version has a problem that says so.
    `title` is the workflow's name. A problem is
    `{ check, message, line }`. With any, don't use the rest
  - An item is `{ name, kind, plain, step, line, markers, fields }`.
    `name` is its whole reference, such as
    `workflow.needs.secrets.API_KEY`, and `plain` the last part.
    `kind` is `starts`, `time-limit`, `retries`, `finished-by`,
    `service`, `outside`, `file`, `program`, `setting`, `secret`,
    `step`, `answer`, `limit`, `remembered`, `ask`, `tell` or
    `failure`.
    `step` is the step that an answer belongs to. `fields` has the
    format's names: `schedule` is a list of texts, a count is a
    number, a time is text such as `20m`, and references are a list of
    `{ reference, line }`. `markers` are the requirements it serves, a
    list of `{ reference, partly, line }` where `partly` is true or
    false. How a step's `repeat`, `fails` and `claude` are laid out
    isn't promised
  - `within(reference)`: the text of a reference, such as
    `needs.settings.ROOM_LIST`, as an item's `name`
  - `seconds(time)`: a time in seconds, or `null` if it isn't one
  - `readSchedule(text)`: the `minutes`, `hours`, `days`, `months` and
    `weekdays` that a schedule starts on, each a list of numbers, or
    `{ problem }`
  - `BUILT_IN_FAILURES`: the failures every workflow has, by name,
    each with its exit code, or `null` when only what runs the
    workflow can see it
  @spec(partly: "spec-pipeline:requirements.integrations.workflow-in-service")
  @spec(partly: "spec-pipeline:requirements.workflows.starts-when-promised")
  @spec(partly: "spec-pipeline:requirements.workflows.stops-on-time")
  @spec(partly: "spec-pipeline:requirements.workflows.failure-noticed")
  @spec(partly: "spec-pipeline:requirements.workflows.limited-reach")
