# Workflow contracts

**This version's link:** `https://github.com/clarabstract/spec-component/blob/v0.10/references/workflow.md`

How [SKILL.md](../SKILL.md)'s flow applies to a component of kind `workflow`: work that starts by itself, with nobody there to see it fail. The contract is when it runs, what it may reach, what each step does and may change, what happens when it goes wrong, and what the person hears about. It's exact enough to run the workflow against fakes, normally, twice, killed halfway and with each failure, and say whether it does what it should.

A workflow is an ordinary program that does its work and exits. The contract never names what runs it. It uses only what a scheduler on a computer and a cloud job runner both have: a schedule, a time limit, trying a whole run again, and settings. The three values a program may need about [the start it belongs to](#which-start-a-run-belongs-to) are the same everywhere, by name. Making up missed starts, running one again that was cut off, dropping a late one and skipping one that falls due during a run are the runner's work, and some runners can't do them, so the program has to stay correct without any of it.

**Not in it, ever:** the runner's name or its configuration, a path or address on one computer, a credential, or how the program is built.

## File

`spec/workflow.yaml`. The draft is `workflow.draft.yaml`. What puts the workflow on its schedule reads this file by program, so every field below is exact, and nothing else is allowed.

```yaml
format: <link to this reference at its tag>
name: release-rooms
description: >
  Each working morning, cancels the bookings whose holders replied
  that they don't need the room.
starts:
  schedule: "30 6 * * 1-5"
  time-zone: Europe/Paris
  missed: once
  begins-within: 4h
  input-good-for: 1h
  serves: room-booking:requirements.holds.released-by-reply
time-limit:
  at-most: 15m
finished-by:
  within: 6h
  serves: room-booking:requirements.run.noticed
needs:
  services:
    room-booking-service:
      at: needs.settings.BOOKING_ADDRESS
      role: STAFF
      others-can-write: true
      operations:
        - contracts.room-booking-service.schema.Query.bookings
        - contracts.room-booking-service.schema.Mutation.cancelBooking
  outside:
    mailbox:
      what: >
        The mailbox that booking reminders are sent from and that the
        replies to them arrive in.
      at: needs.settings.MAILBOX_ADDRESS
      access: read
      sends: nothing
      limits: 60 requests a minute.
    model:
      what: The API that runs Claude.
      at: needs.settings.MODEL_ADDRESS
      access: read
      sends: The text of each reply, without its sender's address.
      limits: 50 requests a minute.
  settings:
    BOOKING_ADDRESS:
      what: Where the booking service is.
    MAILBOX_ADDRESS:
      what: Where the mailbox's API is.
      default: https://mail.example.com
    MODEL_ADDRESS:
      what: Where the API that runs Claude is.
      default: https://claude.example.com
  secrets:
    BOOKING_KEY:
      what: What it signs in to the booking service with.
      for: needs.services.room-booking-service
    MAILBOX_KEY:
      what: What it reads the mailbox with.
      for: needs.outside.mailbox
    MODEL_KEY:
      what: What it asks Claude with.
      for: needs.outside.model
steps:
  read-replies:
    does: >
      Reads each reply that arrived in the seven days before the start
      was due, and the booking whose ID is in the reminder it answers.
      It leaves out one whose sender isn't who that reminder went to,
      and one about a booking that has started or is cancelled. Of
      several about one booking it takes only the latest.
    uses: needs.outside.mailbox
    calls: contracts.room-booking-service.schema.Query.bookings
    fails:
      no-such-booking:
        does: The reply is left out.
        run: carries-on
      otherwise:
        does: Nothing is cancelled.
        run: failures.no-replies
    serves: room-booking:requirements.holds.released-by-reply
  judge-reply:
    does: Decides for each reply whether it gives up the room.
    claude:
      judges: Does this reply say the room isn't needed?
      through: needs.outside.model
      given:
        - what: The text of one reply.
          from: steps.read-replies
      reads-outside-text: true
      answers:
        not-needed:
          means: The reply says plainly that the room isn't needed.
          then: The booking is cancelled.
          effects: changes-records
          calls: contracts.room-booking-service.schema.Mutation.cancelBooking
          approves: Cancelling a booking its holder gave up.
        needed:
          means: The reply is about something else, or keeps the room.
          then: The booking stays.
          effects: none
    repeat:
      is: safe
      because: A cancelled booking can't be cancelled again.
    fails:
      NotOpen:
        does: It counts as cancelled.
        run: carries-on
      AlreadyStarted:
        does: The booking stays, and the next reply is dealt with.
        run: carries-on
      NotFound:
        does: The reply is left out.
        run: carries-on
      bad-answer:
        does: >
          The booking stays, and the next start reads the reply again.
        run: carries-on
      otherwise:
        does: The replies not reached are left for the next try.
        run: fails
    serves: room-booking:requirements.holds.released-by-reply
limits:
  cancelled:
    counts: The bookings one run cancels.
    at-most: 5
    of: steps.judge-reply
    serves: room-booking:requirements.run.not-all-at-once
failures:
  no-replies:
    when: The mailbox or the bookings couldn't be read.
    exit-code: 10
```

`scripts/test/fixtures/workflow/` in this skill is a whole one that passes the checks, with every section in it.

**At the top:** `name` is what the runner, the failure messages and the history call it: lower case words joined by hyphens, and it holds nothing private. `description` says what it's for. `starts`, `time-limit`, `finished-by` and `steps` are always there. `retries`, `needs`, `limits`, `remembers`, `asks`, `tells` and `failures` are left out when there's nothing in them.

A **time** is a whole number and a unit: `90s`, `20m`, `6h`, `2d`. A **reference** within the file is written `needs.outside.mailbox` or `steps.read-replies`. A field that takes a reference takes a list of them too, except where only one can count: an `at`, `through`, `kept-in` and a question's `where`. A **number** is written in plain digits: no leading zero, `0x` or `1e9`, which readers take differently.

### When it runs

| Field | Required | Holds |
| --- | --- | --- |
| `starts.schedule` | Yes | One schedule in quotes, or a list of them. Five fields: minute (0 to 59), hour (0 to 23), day of the month (1 to 31), month (1 to 12), day of the week (0 to 6, Sunday is 0). Each is `*`, a number, a range (`1-5`), a list (`1,15`) or a step (`*/10`, `8-18/2`). No names, no `@daily`, and one of day of the month and day of the week is always written `*`, because runners combine the two differently |
| `starts.time-zone` | Yes | A place, such as `Europe/Paris`, or `UTC`, with its capitals as the time zone list has them. Never an offset or an abbreviation, which don't follow the clocks |
| `starts.missed` | Yes | What becomes of starts missed while the computer was off or asleep or the runner was down, and of one that was [cut off](#missed-cut-off-and-late) by any of these: `once`, one run for all that were missed and one more for one that was cut off, or `none` |
| `starts.begins-within` | With `once` or `retries` | How long after a start was due a try of it may still begin, whether the start was missed, cut off or failed. Later than that it's dropped |
| `starts.input-good-for` | With `once` or `retries` | How long what a try has read may still be used by a later try of the same start: a time counted from when it was read, `always`, or `one-try`. While it's good, the later try [goes on](#going-on-or-starting-over) from there. Otherwise it starts over with fresh data |
| `time-limit.at-most` | Yes | When one try is stopped, with everything it started. It then counts as failed |
| `retries.times`, `retries.after` | With `retries` | How many more times a failed run is tried, whole, and how long after it ended. If the computer slept, went off or the runner was down in between, that time counts from when the runner is back. A run stopped by a limit on changes (`over-limit`) is never tried again |
| `finished-by.within` | Yes | How long after a start a run has to have finished. If none has, the person is told, even when the computer or the runner is off. A run that failed and was reported counts as finished. It counts from when the run was due, so it's at least `begins-within` plus `time-limit.at-most`, or the time limit alone without `begins-within`. A run of a later start ends the silence too, so with a time longer than the shortest one between two starts, nobody hears of a single start that was dropped or skipped |

A start that falls due while an earlier one is under way, the waits between its tries included, is always skipped, so there's no field for it.

#### Missed, cut off and late

A start is **missed** when it fell due while the computer was off or asleep or the runner was down. It's **cut off** when its run had begun and died with one of those, or was under way when the computer went to sleep (`interrupted`). Such a run is ended on waking and never carries on hours later, and the time asleep doesn't make it `timed-out`. A run stopped by its time limit or by the person isn't cut off.

| | `missed: once` | `missed: none` |
| --- | --- | --- |
| Missed | One run for all of them, as the last one | None |
| Cut off | The start is run once more, as soon as the runner is back | It counts as a failure like any other: tried again when `retries` leaves a try, and otherwise the start has failed |

- **The run after a cut-off is besides the tries.** It uses up none of `retries.times` and doesn't wait for `retries.after`. A start gets one at most: cut off again, that's a failure like any other.
- **It's another try of the same start,** with the same [`WORKFLOW_START` and count file](#which-start-a-run-belongs-to). So what the cut-off run changed counts towards the limits, once.
- **A later start takes over.** When `once` makes up a start that was missed since, that one run is for the earlier start too, which gets no other and ends as `interrupted`, or as its last try failed. The person isn't told of the earlier one, unless the later one fails too, and then the message is the later one's. The earlier start's count file is closed: the later one begins with an empty one and its limits in full.
- **Nothing begins later than `begins-within`.** A missed start that's too old is dropped, and `finished-by` tells the person when that leaves a silence. A further try that would begin too late, after a cut-off or a failure, is dropped too: the start has then failed as its last try did, and the person is told.

**`begins-within` is one field because it's one question:** how long after its time is this work still worth beginning? The answer doesn't depend on what held it up. There's no usual value. Take it from what the workflow is for: a morning reminder is pointless after an hour or two, and a nightly clean-up can run whenever the computer is back. Propose one with what it's for as the reason, and record it as your own. It's a question for the person only when it's a real choice: when either answer could be right and they'd notice which.

#### Going on or starting over

A workflow has two questions of timeliness, and answers each for itself. `begins-within` is about what comes out: how late is it still of use? `input-good-for` is about what goes in: when a try didn't finish, may the next one go on with what was read, or has that changed since?

- `always`: what it read doesn't change, such as last month's figures. A later try goes on where the last one stopped, however long ago that was.
- A time, such as `1h`: it goes on while everything it uses was read less than that long ago. Past that, it starts over.
- `one-try`: what it read may be wrong a minute later, such as what is free right now. Every try starts over.

**Going on** means using what earlier tries saved in [`WORKFLOW_SAVED_FOLDER`](#which-start-a-run-belongs-to): what they read, and what they or Claude made of it. **Starting over** means using none of that, Claude's answers included, and reading and judging again. Neither undoes a change that was made already, and neither makes it twice: `repeat` answers for that both ways. After starting over, fresh data can call for something else than what the last try did, so `because` holds for that too.

It's about tries of one start. Another start, one that makes up missed ones included, always reads for itself.

Propose it from what the steps read, as with `begins-within`: the thing that goes out of date first decides. What each way costs is time, and money where Claude judges again, against acting on something that's no longer so. Record it as your own, and ask the person only when it's a real choice.

What an author makes sure of, with `once` or `retries`:

- each `repeat` still holds as late as `begins-within`. A service that refuses the same key for an hour only makes a repeat safe for an hour;
- a program that finds nothing saved, or something it can't use, starts over and is still right. Some runners can't keep the folder;
- the lines in the count file name each change the same way in every try, so that one made again is counted once. A limit then needs no room for further tries, only for one line that was [cut short](#which-start-a-run-belongs-to);
- with `once`, a run finishes what an earlier start that was cut off left half done. It's another start, with another `WORKFLOW_START`, so a key that names the start doesn't match what the earlier one did;
- a step that looks back does so from `WORKFLOW_START`, not from the moment it runs, wherever a late run would otherwise miss or repeat something.

**No fixed start at an hour the clocks skip or repeat.** Where clocks change, some local times never come one day a year and others come twice. The checker works those out for the zone over the next five years. A schedule with fixed hours that meets one is refused, with the date and another hour. One that runs every hour or every few hours can't avoid them, so that's a note: the runs around it have to be right with one start fewer or more.

### What it may reach

`needs` is the whole of the workflow's access: whatever runs it gives it this and nothing else, and takes it back when the workflow is removed. Everything here is used by something in the file. An unused entry is an error, because it would be access for no reason, and so is a secret for a system nothing uses. Whatever is written to needs access that allows it: what a step changes, where the person is asked or told, and where something is kept for later runs. For a service that's a `Mutation` among its operations.

| Entry | Field | Required | Holds |
| --- | --- | --- | --- |
| `services.<callee>` | `at` | Yes | The setting that says where it is, as `needs.settings.<NAME>`. Never an address |
| | `role` | Yes | The role it signs in with, a value of the service's `Role`, allowed by every operation listed |
| | `others-can-write` | No | As for a file, about the text in its records |
| | `operations` | Yes | Every operation it calls, as `contracts.<callee>.schema.<Query\|Mutation>.<operation>`. The entry's name is the callee's folder in `spec/contracts/` |
| `outside.<name>` | `what` | Yes | A system someone else runs, the one that runs Claude included |
| | `at` | Yes | As for a service. Its public address can be the setting's `default` |
| | `access` | Yes | `read` or `read-write` |
| | `sends` | Yes | What of the person's data goes to it, or `nothing`. The system that runs Claude always gets something |
| | `limits` | Yes | How much it may be used: rate, quota, cost. `none known` if so |
| `files.<name>` | `what`, `access` | Yes | What's in it, and `read`, `write` or `read-write` |
| | `at` | Yes | The setting that says where it is, as `needs.settings.<NAME>`. Never a path |
| | `others-can-write` | No | `false` only when nobody but the person can have written anything in it, nor anything it was made from. Not said is `true` |
| `programs.<name>` | `what` | Yes | Another program it starts, such as a system tool: which one, the oldest version that will do, and what it's started for |
| | `at` | Yes | The setting that says which program to start, as `needs.settings.<NAME>`. It holds a program and no arguments. Its `default` can be the bare name, never a path |
| | `others-can-write` | No | As for a file, about what it gives back |
| `settings.<NAME>` | `what` | Yes | A value that differs between computers, named like an environment variable |
| | `default` | No | Its value when none is given. Without one it has to be given. It's text: a number, `true` or `false` goes in quotes, and it can't be empty or name a place on one computer |
| | `others-can-write` | No | As for a file, about its value |
| `secrets.<NAME>` | `what`, `for` | Yes | A credential by name, and the service or outside system it opens. Never its value, or where it's kept |

A service, an outside system or a file also has `extra-access` when it won't let the workflow go without more than it uses, such as a key that opens a whole mailbox. It says what the workflow could do with that. The person agrees to it with the rest.

**`others-can-write` is about where text began, not who saved it.** A summary of a web page, a service record holding a visitor's note and a file another workflow fills are all `true`, even when only the person's own programs write there. An outside system has no such field: it always counts as `true`, since someone else runs it. What this workflow writes counts too: a step or an answer that may hold others' text can't write where `others-can-write` is `false`, and the checker refuses it.

**`programs` holds every program it starts that isn't its own.** One that comes in its package or with a dependency isn't listed, nor is what runs the program itself, such as Node. What any of them is made to reach is: a file it opens, a service or outside system it talks to, a secret it signs in with. It never uses a sign-in kept on the computer. Nothing started goes on after the run, or is handed to something that would start it later, such as a task scheduler, a service manager or a container engine.

**A program can reach whatever the account it runs under can,** whatever `needs` says. So:

- it's never a shell or an interpreter that is handed text to run, such as `sh -c`. Work that needs one belongs in the workflow's own code;
- text others wrote reaches it on its standard input or in a file, never in its arguments, in the name of a file or as something it runs. The step's `does` says how it's handed over;
- a step that uses one says in `fails.no-program` what happens when it isn't there or is older than `what` allows. The workflow's program checks that itself on every run, before it changes anything, because a program can be removed or replaced at any time. Whoever schedules the workflow checks beforehand that it's there and can be started, and can't be counted on to know its version.

A program that has to be put on each computer is one more thing that can be missing, so prefer one that comes in the package.

**Nothing the workflow may write runs workflows.** A workflow that was broken into could otherwise rewrite itself, another one or what runs them, and give itself any access. So no write access, and no `extra-access`, reaches a program, a workflow's contract or schedule, or the runner's own files. A workflow meant to change one of those is a [finding](../SKILL.md#findings) against the plan. The contract can only refuse what its words give away, so the place itself is for [whoever schedules it](#what-whoever-schedules-it-guarantees) to keep apart.

**The program has no address of its own.** Every service and outside system it talks to, the one that runs Claude included, is wherever its setting says, so a test or a review can point the program at a stand-in without changing it. That holds for every address it uses there, one it signs in at too, each a setting of its own.

**Credentials come from one place, which is a setting of the runner's.** The program asks for `MAILBOX_KEY` by name. Whether that comes from a store on a computer or in a cloud isn't in the contract, so that the same program runs in both.

### Which start a run belongs to

A run is one try of one start, and a start can have several: with `retries` a failed run is tried again, on some runners on another computer, and with `missed: once` one that was cut off is run once more. Whatever runs the workflow gives every try these three, as environment variables. They're in no contract, because every program can count on them, and no setting or secret has a name that starts with `WORKFLOW_`.

| Name | Holds |
| --- | --- |
| `WORKFLOW_START` | When the start was due, in UTC, such as `2027-01-04T05:30:00Z`. Every try of a start has the same one, and no two starts of a workflow do. For missed starts made up in one run it's when the last of them was due, and for one asked for by hand, when that was |
| `WORKFLOW_COUNT_FILE` | The path of a file kept for this start alone. It's always there, empty for the first try, and a program only adds lines to it. Each later try finds every line the earlier ones added, as it was written, also when they were cut off and when they ran on another computer. It's gone once the start is over |
| `WORKFLOW_SAVED_FOLDER` | The path of a folder kept for this start alone, for [going on](#going-on-or-starting-over) with what was read. It's always there, and empty for the first try. Each later try finds what the earlier ones saved, or an empty folder where the runner can't keep it. It's deleted once the start is over |

- **A program with `limits` keeps its counts in that file.** Before each change it adds a line that names the change, and has it on disk by then. So a try cut off in between leaves the count one too high at most, and never too low. It counts what the lines say against the limit.
- **A line names its change,** such as `cancelled` and the booking's ID: the same change has the same line in every try, and no two different ones share one. It holds an ID or a sum, never text others wrote.
- **A change made again by a later try is counted once.** When a whole line of an earlier try names the change it's about to make, it adds no line. So limits need no room for further tries.
- **A line that was cut short counts as one change.** The last line has no line end when a try was cut off while it wrote it. The program first ends it, with a mark that tells later tries it was cut short, so that its own line doesn't join it. Nobody can tell which change it named, so the change gets a line of its own when it's made. Each cut-off leaves one such line at most.
- **It never rewrites, shortens or replaces the file.** A try cut off while rewriting it could leave it empty, and an empty file is the first try's, so the count would start from zero.
- **The file is for that count and nothing else.** What a later start needs is in `remembers`.
- **What is saved to go on with is whole and dated.** The program writes each piece under another name first and renames it once it's on disk, so a later try never takes half of one for all of it. With each it saves when the reading began that it was made from, the oldest where there are several, and `input-good-for` counts from that. A piece that's too old, or that can't be read, is deleted with all that was made from it. With `one-try` nothing is saved.
- **Saved text is still others' text,** just as when it was first read, and no credential is ever saved. Nothing in the folder says whether a change was made: `repeat` and the count file do.
- **A program that needs `WORKFLOW_START` or `WORKFLOW_COUNT_FILE` and doesn't have it stops before it does anything,** with exit code 1, and says in its log which is missing. That goes for a file that isn't there, or that holds a whole line it can't read, too: the count was lost, and starting from zero could go over the limit. Every program with `limits` needs the file. `WORKFLOW_START` is needed by one that does something with it, such as looking back from when the start was due, or naming the start in a key that a service refuses twice.

### Steps

In the order they run.

| Field | Required | Holds |
| --- | --- | --- |
| `does` | Yes | What it does, exactly enough to test |
| `when` | No | When it runs, if not always |
| `acts-on` | When it changes anything after a Claude step | Which of Claude's answers it acts on, such as `steps.judge-reply.claude.answers.unclear`, or `nothing`. It can't be `nothing` when the step builds on a Claude step: name the answers, or say in `builds-on` which other steps it uses |
| `builds-on` | No | The earlier steps whose results it uses, or `nothing`. Not said is all of them. A step that hands Claude something can't say `nothing` unless its `uses` or `calls` says where that comes from. A Claude step has `given` instead |
| `uses` | When it uses any | The outside systems, files, programs, settings and secrets it uses, from `needs` |
| `calls` | When it calls any | Service operations, each listed in `needs.services` |
| `claude` | When Claude judges something | See [Claude steps](#claude-steps). Such a step has no `acts-on`, `uses`, `calls` or `changes` of its own |
| `changes` | When it changes anything outside the program | What it adds, changes, removes or sends |
| `repeat` | When it changes anything | `is: safe` or `is: accepted`, and `because` |
| `fails` | When it relies on anything that can fail | For each failure, and `otherwise`: what the step `does`, and what becomes of the `run`: `carries-on`, `fails`, or `failures.<name>` to fail as that. An error an operation declares is named by its type, a program that is missing or too old is `no-program`, and an answer of Claude's that isn't on the list is `bad-answer` |

**`repeat` answers for three cases at once:** the workflow running twice, twice at the same time, and again after a run died at any point in this step. `safe` means things end up as one full run would leave them, and `because` says what makes that so, such as a key the service refuses twice or a check made in the same operation as the change. "It only runs once" is never a reason. `accepted` means a repeat leaves a trace, and `because` says which, how often, and why that's all right. A requirement asks for it, or it's an `own` choice for the person.

### Claude steps

Claude judges, and code does the rest. Claude can only answer: a Claude step is given no tools and no credentials, so it can't fetch, send or change anything, and gets only text, and a question with a closed list of answers. The program asks with every tool of the system that runs Claude turned off, web search included. The code checks the answer against the list, and does what the contract says of it.

| Field | Required | Holds |
| --- | --- | --- |
| `judges` | Yes | The question |
| `through` | Yes | The outside system that runs Claude |
| `given` | Yes | A list of everything it's shown: `what`, and `from` which need or earlier step. Never a secret |
| `reads-outside-text` | Yes | `true` when any of it could have been written by someone other than the person, or was made from something that was: a web page, a message, a form anyone fills in, a record holding text from one, a summary of one. The checker follows each source back and refuses `false` unless all of them are the person's own |
| `answers` | Yes | Every answer it may give |

Each answer:

| Field | Required | Holds |
| --- | --- | --- |
| `means` | Yes | When it's the right one, as Claude is told |
| `then` | Yes | Everything that comes of it, whichever step does it |
| `effects` | Yes | `none`, or any of `tells-the-person`, `changes-records`, `deletes-for-good`, `spends-money`, `gives-access`, `sends-to-others` |
| `calls` | When it leads to any | The operations it leads to, each listed in `needs.services` |
| `approves` | When it approves something | What Claude approves alone, with nobody asked |
| `only-after` | See below | The question in `asks` that the person answers first. Not beside `effects: none` |

- **Nothing off the list can happen.** An answer that isn't on it, or doesn't fit its form, changes nothing. `fails.bad-answer` says what the run does then.
- **What comes of an answer is said on the answer.** If a later step acts on it, the answer's `then`, `effects` and `calls` still say so, and the step names the answer in `acts-on`. The checker refuses a step that changes something its answers don't say, an effect that nothing brings about, and a step that may write to an outside system on an answer without `sends-to-others`, except where `asks` and `tells` go: someone else runs that system, whatever the step calls it.
- **Asking or telling the person is an effect,** `tells-the-person`, because Claude's answer decides whether they hear something. It's for what goes where `asks` and `tells` go, and nowhere else. A message to anyone else is `sends-to-others`, and so is calling an operation that passes data to a model provider (`@calls` in the service's schema).
- **Others' text is followed through every step.** What a step hands on holds text others wrote when anything it `uses` or `calls` does, any answer it acts on came from such text, or any step it builds on does. So does the answer of a Claude step that read some: a second Claude step judging the first one's answer has read it too. Say in `builds-on` which steps a step uses, or it's taken to use everything before it.
- **Text from outside can talk Claude into a wrong answer on the list.** So where `reads-outside-text` is `true`, an answer with `deletes-for-good`, `spends-money`, `gives-access` or `sends-to-others` has `only-after`. The checker refuses one without. The question can't be put in a system such a step reads from, or in the one that runs Claude: whoever wrote the text could give the go-ahead too. The question is about this very effect, only the person can answer where it's put, and its `meanwhile` doesn't do it already. If the person's own rule in code should decide instead, it's a code step, and Claude isn't asked.
- **What Claude may be given follows the rules for its data.** `sends` of the system that runs it names every kind of personal data in `given`. Leave out what the question doesn't need.

### Limits

Every step that changes something is covered by a limit, a Claude step whose answers do included. Each has `counts` (what's counted), `at-most` (a whole number) and `of` (the steps it covers).

`at-most` covers one start with all its tries: a later try counts what the earlier ones changed too, from the lines they added to [`WORKFLOW_COUNT_FILE`](#which-start-a-run-belongs-to). A change an earlier try has a line for counts once, however often it's made again, so the number is about what one start changes and doesn't grow with the tries.

The run works out what it's about to change before the first change. If that's over a limit, it changes nothing, ends as `over-limit`, and the person is told. A step that can't know the whole beforehand stops before the change that would go over, and its `does` says so. Take the number from what a normal run does, with room for a busy day, not from what the system could stand.

### What later runs need

`remembers` lists what one run leaves for the next, such as how far it got: `what`, and where it's `kept-in`, a service or an outside system in `needs`. Never a file: losing the computer mustn't lose it. If nothing in `needs` can hold it, that's a [finding](../SKILL.md#findings) against the plan.

### Asking and telling

**`asks`** are questions for the person. Each has the `question`, `where` it's put and answered (a service or outside system in `needs`), what happens `meanwhile`, and when it's asked `again`. The run carries on with everything the answer doesn't affect, and never waits for one. `again` is never "every run".

**`tells`** are what else the person hears: `what`, `when` and `where`. Failures aren't in it.

**`failures`** are the kinds of failure worth telling apart, by name, each with `when` and the program's `exit-code`, from 10 to 99. Every workflow has these without listing them:

| Failure | How it's known |
| --- | --- |
| `failed` | Exit code 1, or any other that isn't listed |
| `over-limit` | Exit code 3 |
| `timed-out` | The runner stopped it |
| `interrupted` | It died with the computer or the runner, or the computer went to sleep while it ran |
| `not-finished` | No run finished in time (`finished-by`) |

Exit code 0 is a run that finished. A failure message holds the workflow's `name`, the time and the failure's name, and nothing else: no credential, no personal details, nothing the workflow read. So a failure's name says what kind of thing failed ("no-replies"), never which record or whose. Whatever is needed to look into it goes in the run's own log. The message goes out the first time a failure happens, not each time it repeats. Where it's sent, and how a repeat is held back, belong to what runs the workflow.

### Everything has its own `serves`

`serves` is a requirement reference, `partly: <reference>` for one served only in part, or a list of either. An answer without one serves what its step does. Needs and failures serve whatever uses them, so they need none. Nor do `starts`, `time-limit`, `finished-by` and the limits, which every contract has to have and whose numbers follow from no statement. Give them `serves` when a requirement does ask for them. `retries` can be left out, so it says what asks for it. What the person asks for directly in a `modify`, which no requirement names, has `serves: []`. Lines stay within 70 columns.

An item's key, in the provenance record, in findings and in the code's markers, is its reference: `workflow.starts`, `workflow.time-limit`, `workflow.needs.services.room-booking-service`, `workflow.needs.secrets.MAILBOX_KEY`, `workflow.steps.judge-reply`, `workflow.steps.judge-reply.claude.answers.not-needed`, `workflow.limits.cancelled`, `workflow.failures.no-replies`. Nothing can have the name of a section, `workflow` or `contracts`, which references start with.

## Step 3: find what the contract needs

Start from the component's `owns`, its statements and its outgoing connections: each `uses` entry is an operation, or something an outside system is used for. Then ask of each step what happens if the run dies right there, and what the next run finds.

For each thing the workflow reads, find who can have written it, back to where it began: the callee's contract marks others' text `untrusted`. When you can't tell, leave `others-can-write` out.

Read the callee's schema for each operation: its errors are what `fails` answers, and its roles say what the workflow signs in as. If no operation does what a step needs, or nothing can hold what a later run needs, that's a [finding](../SKILL.md#findings) against the plan.

**What a missed or half-done run should lead to is the person's to say.** If the statements don't, ask, with the rest of your questions.

Most numbers follow from no statement: the time limit, how late a try may still begin, how long what it read is good for, the latest finish and the limits on changes, and how many tries when a requirement only asks that a failure is got over. They're `own` in the provenance record. Propose them, and say what each costs in the person's terms: a late warning, or a morning's work not done.

A workflow that seems to need business rules of its own is a breakdown problem. Write a finding: the rules belong in a service or library. One that isn't right unless its progress was saved, or that needs a queue that outlives a start, needs more than this kind has: that's a finding too.

## Step 6: what the summary adds

When it runs and when the person would hear that it didn't; what it may reach, with every `extra-access`; what it may change in one run; and for each Claude step the answers, what each leads to and anything Claude approves alone. Say which sources are called the person's own, since what Claude may do alone rests on that. Approving the contract doesn't put the workflow on its schedule. That's asked for apart, once it's built and [what it runs on](#what-whoever-schedules-it-guarantees) is ready.

## Breaking changes

Nobody calls a workflow. What counts on its contract is whatever runs it, which gives it access and reads its exit codes, and the person, who agreed to what it may do with nobody there.

Major: a new name; anything new or wider in `needs`, except a setting with a default; an answer Claude couldn't give before, or one that now leads to more, approves more or no longer waits for the person; Claude deciding what code decided; a limit raised or removed; a secret that opens another system; something in `needs` that others can now have written; something sent to a system that was sent nothing; Claude reading text that others can have written; a question or message to the person removed; a failure removed or given another exit code; what later runs need kept somewhere else; no more warning of silence. Minor: less access, new failures, a setting with a default. The rest needs a look: a new or tighter limit can stop a run that used to finish, and another time, step or order of steps can matter to something the file doesn't name. With `missed: once` where it was `none`, or a longer `begins-within` or `input-good-for`, each step's `because` has to hold for the runs that adds.

## Checks

Run `npm ci` once in `scripts/`, then `node <skill>/scripts/check-workflow.mjs <spec folder>` (add `--modify` for a change). Beyond the shared checks in SKILL.md, it checks that:

- the file has only these fields, with values every runner reads the same, and the plan says it's a workflow;
- `begins-within` and `input-good-for` are there with `missed: once` or `retries` and not without, the last try can begin within it, the latest finish leaves room for a run that begins that late, and no fixed start falls when the clocks change. A last try that only fits when the ones before it end early is a note. So is a run, or a start with all its tries, that can take longer than the time between two starts, and a latest finish longer than that;
- every operation called is on the access list and allows the role, everything on the list is used, nothing has write access that no step needs, and nothing is written where the access only reads;
- every service, outside system, file and program has the setting that says where it is, a program's has no default with a path or arguments, and a step that uses a program says what a missing one does;
- nothing names a path, a computer or an address on one computer or its own network. The path of an API call starts with `/v1/`, `/api/` or its method (`POST /messages/send`);
- a step that changes something has `changes`, `repeat` and a limit, and nothing a later run needs is kept in a file;
- a Claude step has no access of its own and says what a bad answer does, `reads-outside-text` is `true` unless every source it's given, through any number of steps, says `others-can-write: false`, and nothing says it that this workflow writes others' text to, or whose own contract marks text `untrusted` or lets everyone add. A step that hands Claude something says where it has it from. A later step that changes something names the answers it acts on and does no more than they say, the person's go-ahead isn't read from where others can write, an answer calling an operation that removes records says so, and none of the four grave effects rests on Claude's answer alone;
- no program it starts is one that starts things later, and nothing it may write, no `extra-access` and no `changes` names a workflow's program or schedule, a folder of programs or something of the runner's. Each file it may write is a note for whoever schedules it, and each program is a note to look at by hand;
- everything that can fail has an `otherwise`, and no two failures share an exit code. An error named like a type that no operation it calls declares is a note;
- the provenance record names every item, and only items.

Check by hand, because the script can't:

- Each `because` holds for all three cases: twice, twice at once, and after dying halfway, and for a run that begins as late as `begins-within`, going on with input as old as `input-good-for` allows and starting over with other input.
- `begins-within` fits what the workflow is for, and `input-good-for` what it reads: nothing any step reads goes out of date sooner. Each limit is about what one start changes, with room for one line cut short and none for further tries.
- For each of `programs`: what can it reach by itself, such as the network, files or other programs? Is any of that missing from `needs`? What is it handed, and can text others wrote be in its arguments or be run? Does anything it starts go on after the run? A shell, an interpreter or a tool that fetches whatever address it's given is refused or has everything it's used for in `needs`.
- Each `others-can-write: false` is true, of what the thing was made from too: which programs and people write there, and where did they get it? Each is a note.
- Each `builds-on` leaves out only steps whose results it really doesn't use. Each `nothing` is a note.
- Each `only-after` on one of the four grave effects waits for an answer only the person can give, to a question about that effect, and `meanwhile` doesn't do it anyway. Each is a note.
- Nothing it may write to is where programs, workflows' contracts or the runner's files are kept or fetched from, a code host included, whatever it's called.
- `acts-on: nothing` is true, which is a note each time, and everything that comes of a Claude answer, in any step, is said on the answer, and its `effects` are honest. A mail to a customer is `sends-to-others` even if the step calls it a notification.
- No failure's name, and nothing in `tells` beyond what its requirement asks, gives away personal details.
- No question is asked again on every run, however `again` words it, and a bad answer changes nothing.
- Someone with only this file and fakes of what it needs could run it, twice, killed halfway and with each failure, and say whether it did right.

## What whoever schedules it guarantees

A contract says what a workflow may reach. Only the place it runs can hold it to that. So before a workflow goes on a schedule, whoever puts it there makes sure that:

- it gets the access in `needs` and nothing else, and loses it when it's removed. It's never handed another workflow's credentials or settings;
- each program in `needs.programs` is there, and the account the workflow runs under can start it and can't change it. The program and all it starts are held to the same access as the workflow, since either can reach whatever that account can;
- with `missed: once` a cut-off start is run once more, and nothing begins later than `begins-within`, as [above](#missed-cut-off-and-late);
- a run that was under way when the computer went to sleep is ended on waking, before anything else of the workflow begins, and is `interrupted`. The computer can be kept awake during a run instead;
- a start that falls due while an earlier one is under way is skipped;
- the time limit ends a try with everything it started, and nothing a try started goes on after it;
- the person is told when no run has finished within `finished-by`, also while the computer or the runner is off, so something elsewhere has to notice;
- every try gets `WORKFLOW_START`, `WORKFLOW_COUNT_FILE` and `WORKFLOW_SAVED_FOLDER` as [above](#which-start-a-run-belongs-to). Each line is kept from the moment the program has written it, not copied out when the try ends, because a try that is killed never gets that far. Where the next try can be on another computer, or begins with an empty disk, that means the file itself is on storage outside both. The saved folder may be empty there instead. No other workflow can open it, and it's deleted once the start is over;
- two tries of one start never run at once: the next begins only when nothing of the last is left running, also after a cut-off. A runner or a scheduler that can deliver one start twice has the second dropped;
- it starts with nobody signed in, and after a restart of the computer;
- what runs workflows has neither full rights over the computer, nor a special right that could lead to them, nor use of the person's own sign-ins;
- the account a workflow runs under can't write any workflow's program, what those programs load, any contract or schedule, or the runner's program, settings and records of runs, and can't change what the computer starts by itself, nor use it to run something of its own. Nor can it open where any workflow's credentials and settings are stored, its own included, or the key that sends the person messages;
- the settings that say where a file it may write is point away from all of those;
- the person knows what isn't walled off. A workflow that is broken into may be able to use files given to the others there, disturb them and take their credentials while they run, use whatever asks for no sign-in, and leave something harmful where it may write. A program that runs as the person isn't held back by any of this.

If one of these can't be made so, the workflow stays off the schedule.

## Fake

Nothing calls a workflow, so nobody needs a fake of it. Its tests and its review run it against fakes of what it needs: services built from `spec/contracts/`, and the outside systems and Claude, whose answers the test picks, one that isn't on the list included. The settings point the program at them, and the test sets `WORKFLOW_START`, `WORKFLOW_COUNT_FILE` and `WORKFLOW_SAVED_FOLDER` as a runner would: the same three for a second try, with what the first left in them. So everything it gets from outside is in `needs`.
