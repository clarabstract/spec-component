# UI contracts

**This version's link:** `https://github.com/clarabstract/spec-component/blob/v0.6/references/ui.md`

How [SKILL.md](../SKILL.md)'s flow applies to a component of kind `ui`. The contract is behaviour: which screens there are, what each shows, the states it can be in, what a person can do there, and what happens when that fails. It's exact enough to drive the UI in a browser, or on a phone for a mobile app, and say whether it does what it should.

**Not in it, ever:**

- **Looks:** layout, styling, wireframes, which control something is (a button, a menu, a swipe), and exact wording, unless a requirement gives the words. "A message that the room still has bookings" is behaviour. "A red banner at the top" isn't.
- **How it's built:** the framework, component names, where state is kept. Those come from the person's own conventions, which the builder follows. So do native controls and basic accessibility, which every UI is built with and reviewed for: they need no rules here. Say what a person can enter and what's kept of it, not a widget to enter it with, and don't ask for more than the browser's or the phone's own control does (`<input type="date">` for a date) unless a requirement needs it. That something survives a reload is behaviour, and where it's stored isn't.
- **Rules a service enforces.** The contract says what the person sees when the service refuses, not the rule again.

## File

`spec/ui.yaml`, one file however many screens there are: it's reviewed a screen at a time, on the review page. The draft is `ui.draft.yaml`.

```yaml
format: <link to this reference at its tag>
title: Facilities
description: >
  Where facilities staff look after the meeting rooms.
everywhere:
  facilities-only:
    rule: >
      Someone who isn't facilities staff gets a page saying so in
      place of any screen, with nothing of the screen on it.
    serves:
      - partly: room-booking:requirements.access.two-roles
screens:
  room-day:
    url: /rooms/:code?day=<date>
    description: >
      One room's bookings for a day. Without a day it is today.
    serves: room-booking:requirements.view.day-plan
    shows:
      bookings:
        what: >
          Each booking of the room that day, by start time: its
          start, its end and its status.
        from: contracts.room-booking-service.schema.Query.bookings
        serves: room-booking:requirements.view.day-plan
    states:
      loading:
        when: the bookings haven't arrived
        shows: the room and the day, and that bookings are loading
      empty:
        when: the room has no bookings that day
        shows: that the room is free all day
      error:
        when: the bookings can't be fetched
        shows: that they couldn't be loaded, and a way to try again
    actions:
      remove-room:
        does: The person removes the room and confirms it.
        calls: contracts.room-booking-service.schema.Mutation.removeRoom
        then: The room is gone, and the add-room screen opens.
        goes-to: screens.add-room
        fails:
          HasOpenBookings: >
            The room stays, with a message that it still has
            bookings.
          otherwise: >
            The room stays, with a message that it wasn't removed.
        serves: room-booking:requirements.rooms.manage
    rules:
      keeps-day:
        rule: Going back from another screen shows the same day.
        serves: room-booking:requirements.view.day-plan
```

(The `add-room` screen it goes to is left out here.) `scripts/test/fixtures/ui/` in this skill is a whole one that passes the checks.

**At the top:** `title` is what the people using it call it, `description` what it's for, `platform` is `mobile` for [a mobile app](#mobile-apps) and is left out for a web page (or `web`), and `everywhere` holds the rules that go for every screen, such as who may be there.

**A screen** is something a person can be at. A dialog or panel is a screen only if it has a URL, or states and actions worth listing apart. Otherwise it's part of the action that opens it.

| Field | Required | Holds |
| --- | --- | --- |
| `url` | Unless `opened-by` or `entry` is there | Its path, with `:name` for a part that varies and the query parameters it reads. People link to it and bookmark it, so it's part of the contract |
| `opened-by` | When there's no `url` | The actions that open it, as `screens.<screen>.actions.<action>` |
| `entry` | No | [Mobile apps](#mobile-apps) only: how a person gets there other than by an action on a screen |
| `description` | Yes | What it's for, and what its URL's parts and parameters do, with what happens when one is missing or wrong |
| `serves` | Yes | The requirements the screen is there for |
| `shows` | No | What a person can read there: `what` it is, in which order and with what left out, and `from`, the query it comes from |
| `states` | When something shown is fetched | `when` it's in that state and what it then `shows` |
| `actions` | No | What a person can do there |
| `rules` | No | Any other behaviour a requirement asks for, or that you added to serve one: what survives a reload, what updates by itself, what a list does when it's long. One `rule` each |

**States** are the ways a screen can look other than with its data there. A screen that shows anything from a component it calls has at least `loading` and `error`, and `empty` whenever there can be nothing to show. Add one for each other case that shows something different, such as `not-found` for a URL naming something that doesn't exist, or `signed-out`.

**An action** is something the person does that changes something or takes them somewhere:

| Field | Required | Holds |
| --- | --- | --- |
| `does` | Yes | What the person does, and what they confirm first, if anything. Say when it isn't offered |
| `calls` | When it calls something | The operations, as `contracts.<callee>.schema.<Query\|Mutation>.<operation>`. For a callee whose contract isn't a GraphQL schema, the nearest thing in its contract a reference can name, and `does` says which call it is |
| `then` | Yes | What they see when it worked. If the screen changes before the answer is in, say so, and have `fails` say how it's put back |
| `goes-to` | When it leaves the screen | The screens it can lead to, as `screens.<screen>` |
| `fails` | With `calls` | What they see for each error the operation declares, by its type name, and for `otherwise`: no connection, or anything not named. Give an error a line of its own whenever the person would do something different about it, and say what's kept of what they typed |

`serves` is a requirement reference, `partly: <reference>` for one served only in part, or a list of either. Everything has its own, except that a state without one serves what its screen does, and what the person asks for directly in a `modify`, which no solution's requirement names, has `serves: []`, and a mobile app's [four rules](#mobile-apps) may have none. Names are lower case words joined by hyphens. Lines stay within 70 columns.

An item's key, in the provenance record, in findings and in the code's markers, is its reference: `ui.everywhere.facilities-only`, `ui.screens.room-day`, `ui.screens.room-day.shows.bookings`, `ui.screens.room-day.states.empty`, `ui.screens.room-day.actions.remove-room`, `ui.screens.room-day.rules.keeps-day`. Inside the file, `screens.room-day` is enough. Nothing can be named `ui`, `screens`, `everywhere` or `contracts`, which references start with.

## Mobile apps

`platform: mobile` is an app people install on a phone or tablet. A web page that also works on a phone isn't one: leave `platform` out. If people get both, they're two components, each with its own contract, because they open, go offline and update differently. Screens, states and actions are written the same way. `description` also says which systems it's for, such as iOS and Android.

**Screens without a URL.** Most have none. One that an action opens has `opened-by`, as on the web. One reached any other way, such as from a tab, on launch or from a notification, has `entry`:

```yaml
  today:
    entry: >
      The first tab, and where the app opens. Tapping a
      cancelled-booking notification opens it too.
```

Give a screen a `url` only when a link from outside the app opens it, and have its `description` say what the link does for someone who doesn't have the app.

**Four rules under `everywhere`,** which every mobile app has, by these names. Propose the plainest behaviour. When no requirement asks for one, it has no `serves` and is recorded as `own`. A screen that differs has a rule or state of its own.

| Rule | Says |
| --- | --- |
| `offline` | What can still be read and done with no connection, how a person can tell that what they see may be out of date, and whether an action waits for the connection or fails |
| `resume` | What someone finds on coming back after a call, another app or the phone closing this one: which screen, whether what they typed is still there, and when what's shown is fetched again |
| `back` | Where the phone's own way of going back leads, from a tab's first screen too, and what happens to a form half filled in |
| `old-versions` | How long an installed version keeps working after a newer one is out, and what someone on an older one sees |

Where the app has them, also:

- **Notifications,** a rule each: when it arrives, what it says, and which screen it opens, also for someone who has signed out. Something has to send it, so if no component's contract does, that's a finding against the plan.
- **Permissions** (camera, location, notifications), a rule each: which action asks for it, and what the person can still do after refusing, then or later in the phone's settings.

**Old versions bind the services too.** People update when they like, so every version still supported goes on calling its services the way it was built to. A service can't remove or tighten an operation while a supported version calls it, even after the newest version has stopped. So how long a version is supported should be a requirement on the app and on every service it calls. If the slice has none, that's a [finding](../SKILL.md#findings) against the plan. How the app learns that it's too old needs an operation or an error in a contract, like anything else it's told.

## Step 3: find what the contract needs

Start from the component's `owns` and the statements on it, and its outgoing connections: each `uses` entry is something a person does or reads somewhere, so it becomes an action or something shown. Then ask of each screen how a person gets there, and what they see before the data is in, when there's none and when it fails.

Read the callee's schema for each operation: its errors are what `fails` answers, and its roles say who gets refused. If a screen needs something no operation gives, that's a [finding](../SKILL.md#findings) against the plan, not a call to make up.

Most states, most `description`s of URL parameters, and what happens on most errors, follow from no statement. They're `own` in the provenance record: propose the plainest behaviour, so the person decides it on the review page rather than in the built UI. A screen, an action or anything else that only restates its requirement is `from-solution`. One that says more, such as what a form opens with, what's confirmed first or where the person lands, is `own`, with the additions in `added`. Give an addition that stands by itself a rule of its own on the screen, serving the requirement the item it came from serves and recorded as `own` with no `added`, so it can be decided apart from the rest. The item it came from is then `from-solution` if it adds nothing else.

A UI that seems to need business rules of its own is a breakdown problem. Write a finding: the rules belong in a service or library.

## Step 6: what the summary adds

The screens, each with its URL and actions; how a person gets from one to the next; and every behaviour you proposed that no requirement states, with the states and errors grouped rather than listed one by one.

## Breaking changes

A UI's callers are the people using it, whatever links to it, and tests that drive it. Major: removing a screen, an action or something shown, changing a URL without the old one still leading there, moving to another `platform`, dropping support for an installed version sooner than promised, or a rule that stops something people could do. Minor: new screens, actions, states and things shown. Rewording that changes no behaviour is minor too.

## Checks

Run `npm ci` once in `scripts/`, then `node <skill>/scripts/check-ui.mjs <spec folder>` (add `--modify` for a change). Beyond the shared checks in SKILL.md, it checks that the file has only these fields, that every `from`, `calls`, `goes-to` and `opened-by` resolves to the right kind of thing, that a screen has a `url` or an opener (or, in a mobile app, an `entry`) and no two share a `url`, that a mobile app has its four rules, that the `platform` is the one every slice gives, that a screen showing fetched data has `loading` and `error`, that every action that calls something has `otherwise` and names only errors its operations declare (a note when a callee has no GraphQL schema to tell by), and that the provenance record names every item, and only items. A declared error left to `otherwise` is a note: decide each one, and say so in the summary.

Check by hand, because the script can't:

- Every screen can be reached, from a URL people have, from another screen or by its `entry`.
- A screen whose data can be empty has an `empty` state.
- Nothing says how it looks, and nothing repeats a rule its service enforces.
- In a mobile app, each notification and each permission it asks for has its rule.
- Someone with a browser (or a phone, for a mobile app) and only this file could try every state and action, and say whether each is right.

## Fake

Nothing calls a UI, so nobody needs a fake of it. Its own tests and its review run it against fakes of what it calls, built from `spec/contracts/`. So everything it gets from outside is named, in `from` or `calls`: a state or an error that comes from somewhere else can't be brought about. In a mobile app, what the phone itself does is the exception: losing the connection, refusing a permission, delivering a notification or leaving and coming back is brought about on the phone or its emulator.
