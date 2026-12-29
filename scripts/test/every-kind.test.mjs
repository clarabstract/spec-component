// Every kind of component goes through the review page and every command of
// its server. The kinds come from SKILL.md's Kinds table, so a kind added
// there without support here fails, and so does a command added to
// review-viewer that this doesn't run.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { folderReader } from 'review-viewer/readers.mjs';
import { classifyChanges } from '../breaking-changes.mjs';
import { sumsNow } from '../goes-ahead.mjs';
import adapter from '../review-adapter.mjs';
import { COMPONENT_KINDS, kindOf } from '../review-model.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.resolve(HERE, '..');
const SKILL = path.resolve(SCRIPTS, '..');
const SERVER = path.join(SCRIPTS, 'review-server.mjs');

// For each kind: a package, its check script, an item that is also a choice
// to tick, an edit that breaks callers, and what it breaks.
const CASES = {
  service: {
    from: path.join(SKILL, 'references/example/room-booking-service'),
    checker: 'check-spec.mjs --slices',
    kicker: 'Service contract',
    choice: 'schema.Mutation.confirmBooking',
    contract: 'spec/schema.graphql',
    breaks: [(t) => t.replace('removeRoom(code: RoomCode!): RemoveRoomPayload!', 'retireRoom(code: RoomCode!): RemoveRoomPayload!'), 'schema.Mutation.removeRoom'],
  },
  library: {
    from: path.join(HERE, 'fixtures/library'),
    checker: 'check-library.mjs',
    kicker: 'Library contract',
    choice: 'parseRoomCode',
    contract: 'spec/api.d.ts',
    breaks: [(t) => t.replace('  text: string,\n', '  text: string,\n  strict: boolean,\n'), 'parseRoomCode'],
  },
  ui: {
    from: path.join(HERE, 'fixtures/ui'),
    checker: 'check-ui.mjs',
    kicker: 'UI contract',
    choice: 'ui.screens.add-room.rules.keeps-draft',
    contract: 'spec/ui.yaml',
    breaks: [(t) => t.replace('url: /rooms/new', 'url: /new-room'), 'ui.screens.add-room'],
  },
  workflow: {
    from: path.join(HERE, 'fixtures/workflow'),
    checker: 'check-workflow.mjs',
    kicker: 'Workflow contract',
    choice: 'workflow.limits.cancelled',
    contract: 'spec/workflow.yaml',
    breaks: [(t) => t.replace('at-most: 5\n', 'at-most: 500\n'), 'workflow.limits.cancelled'],
  },
  script: {
    from: path.join(HERE, 'fixtures/script'),
    checker: 'check-markdown-contract.mjs',
    kicker: 'Script contract',
    choice: 'writes.nothing else', // a key with a space in it
    contract: 'spec/cli.md',
    breaks: [(t) => t.replace('| no | `text` |', '| yes | None |'), 'arguments-and-options.--format <name>'],
  },
  skill: {
    from: path.join(HERE, 'fixtures/skill'),
    checker: 'check-markdown-contract.mjs',
    kicker: 'Skill contract',
    choice: 'promises.asks-first',
    contract: 'spec/contract.md',
    breaks: [(t) => t.replace(/- `asks-first`[^\0]*$/, 'None\n'), 'promises.asks-first'],
  },
};

const temps = [];
const running = [];
after(() => {
  for (const p of running) p.kill();
  for (const d of temps) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'every-kind-'));
  temps.push(dir);
  return dir;
};

// A copy of a kind's package with a finding on it and ratings for one item.
function setRating(dir, key, change) {
  const file = path.join(dir, 'review/attention.json');
  const ratings = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(ratings.items[key], change);
  writeFileSync(file, JSON.stringify(ratings));
}

function packageOf(c) {
  const dir = path.join(temp(), 'pkg');
  cpSync(c.from, dir, { recursive: true });
  mkdirSync(path.join(dir, 'review'), { recursive: true });
  writeFileSync(path.join(dir, 'review/findings.yaml'), YAML.stringify({
    package: 'pkg',
    mode: 'spec',
    reviewed: { commit: '4e1c9a7', dirty: false, date: '2026-12-14' },
    findings: [{ id: 'too-vague', kind: 'spec', severity: 'high', text: 'It says too little.', cite: [`${c.contract}:1`], breaks: c.choice }],
  }));
  const factor = (value) => ({ value, why: 'For the test.' });
  writeFileSync(path.join(dir, 'review/attention.json'), JSON.stringify({
    version: 1, reviewer: 'tester', skill: 'spec-component', scope: 'pkg', rated: '2026-12-14',
    items: { [c.choice]: { factors: { decided: factor('no'), uncertainty: factor('low'), impact: factor('low'), leverage: factor('low') }, specialist: null, level: 'skip', route: 'reviewer', step: 4 } },
  }));
  setRating(dir, c.choice, { of: sumsNow(dir).get(c.choice) });
  return dir;
}

const run = (...args) => {
  const r = spawnSync(process.execPath, [SERVER, ...args], { encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const ok = (...args) => {
  const r = run(...args);
  assert.equal(r.code, 0, `${args[0]}: ${r.err}`);
  return r;
};
const answers = (dir) => YAML.parse(readFileSync(path.join(dir, 'review/answers.yaml'), 'utf8')).answers;

// A running process, and a wait for something in its output.
function start(...args) {
  const p = spawn(process.execPath, [SERVER, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  running.push(p);
  let text = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { text += d; });
  return {
    process: p,
    async until(what) {
      for (const stop = Date.now() + 120_000; Date.now() < stop;) {
        const m = what.exec(text);
        if (m) return m;
        if (p.exitCode !== null) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`no ${what} in: ${text}`);
    },
    exited: () => (p.exitCode !== null ? Promise.resolve(p.exitCode) : new Promise((r) => p.once('exit', r))),
  };
}

// What the commands are, from the usage text: the server itself, then each.
const COMMANDS = ['serve', 'watch', 'wait', 'received', 'reply', 'outcome', 'revising', 'revised', 'calibrate', 'findings', 'hub', 'restart', 'reviewer'];

test('the kinds here are the kinds the skill has', () => {
  const table = readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8').split('## Kinds')[1].split('\n## ')[0];
  const kinds = [...table.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1]).sort();
  assert.deepEqual(kinds, Object.keys(CASES).sort(), 'SKILL.md and these tests name different kinds');
  assert.deepEqual([...COMPONENT_KINDS].sort(), kinds, 'SKILL.md and the review page name different kinds');
});

test('the commands here are the commands the server has', () => {
  const usage = run('--no-such-option').err;
  const named = [...usage.matchAll(/review-server\.mjs ([a-z]+) ?/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(named)].sort(), COMMANDS.filter((c) => c !== 'serve').sort());
});

for (const [kind, c] of Object.entries(CASES)) {
  describe(`a ${kind}`, { concurrency: 4 }, () => {
    test('its check script accepts the package these tests use', () => {
      const [script, ...flags] = c.checker.split(' ');
      execFileSync(process.execPath, [path.join(SCRIPTS, script), path.join(c.from, 'spec'), ...flags], { encoding: 'utf8' });
    });

    test('the page: its contract, every recorded item, the choice, the finding, the rating', () => {
      const dir = packageOf(c);
      const { model, lines } = adapter.load(dir);
      assert.equal(model.kind, kind);
      assert.deepEqual(lines, []);
      const targets = adapter.targets(model);
      for (const key of model.provenance.keys()) assert.ok(targets.items.some((i) => i.on === key), `${key} is on the page`);
      assert.ok(targets.notes.some((n) => n.note === c.choice));
      assert.deepEqual(targets.findings.map((f) => f.finding), ['too-vague']);
      const html = adapter.render(model, {});
      assert.ok(html.includes(c.kicker));
      // rated like any other item, so the Review and Skip views filter it
      const escaped = c.choice.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const drawn = (page, level) => { for (const at of ['on', 'note']) assert.match(page, new RegExp(`data-target="${at}:${escaped}"[^>]*data-attention="${level}"`)); };
      drawn(html, 'low');
      // a Skip made of another text doesn't count, and a higher level stays
      for (const [level, shown] of [['skip', 'normal'], ['review', 'high']]) {
        setRating(dir, c.choice, { level, of: 'AAAAAAAAAAAAAAAA' });
        drawn(adapter.render(adapter.load(dir).model, {}), shown);
      }
      // the finding links to the item it breaks
      const item = targets.items.find((i) => i.on === c.choice);
      assert.match(html, new RegExp(`<dt>Affects</dt><dd><a class="ref" href="#${item.dom}">`));
    });

    test('the page says what was added to a choice that partly comes from its requirements', () => {
      const dir = packageOf(c);
      // through the file, as the page reads it: `added` was once dropped on the way
      const set = (entry) => {
        const file = path.join(dir, 'review/provenance.yaml');
        writeFileSync(file, YAML.stringify({ ...YAML.parse(readFileSync(file, 'utf8')), [c.choice]: entry }));
        const { model, lines } = adapter.load(dir);
        const note = adapter.targets(model).notes.find((n) => n.note === c.choice);
        return { html: adapter.render(model, {}), wording: note.wording, lines: lines.join('\n') };
      };
      const plain = set({ origin: 'own' });
      const added = set({ origin: 'own', added: 'a second try is refused' });
      assert.match(added.html, /<dt>Added here<\/dt>\s*<dd>(<[^>]*>)*a second try is refused/);
      assert.deepEqual(added.wording, plain.wording, 'an accept from before the page showed it still stands');

      const trade = { title: 'A second try is refused', gets: 'Nobody is charged twice.', costs: 'You wait a minute before trying again.', alternative: { text: 'A second try is let through.', gets: 'No wait.', costs: 'About one double charge a month.' } };
      const full = set({ origin: 'own', added: 'a second try is refused', ...trade });
      assert.match(full.html, /<dt>You get<\/dt>\s*<dd>(<[^>]*>)*Nobody is charged twice/);
      assert.match(full.html, /<dt>It would cost you<\/dt>\s*<dd>(<[^>]*>)*About one double charge/);
      assert.match(full.html, />A second try is refused</, 'it is named by its title');
      assert.deepEqual(set({ origin: 'own', title: 'A second try is refused' }).wording, plain.wording, 'a title asks nobody again');
      assert.match(set({ origin: 'own', ...trade, title: undefined }).lines, /title is missing/);
      assert.notDeepEqual(full.wording, added.wording);
      assert.notDeepEqual(set({ origin: 'own', added: 'a second try is refused', ...trade, costs: 'You wait a day.' }).wording, full.wording, 'another cost is another choice');
      assert.doesNotMatch(full.lines, /provenance\.yaml: /);
      assert.match(set({ origin: 'own', added: 'as finding 5 asked', ...trade, costs: undefined }).lines, /costs is missing[\s\S]*finding 5/);
    });

    test('a choice to look at that says nothing of what it trades is reported, until it is accepted', () => {
      const dir = packageOf(c);
      const says = () => adapter.load(dir).lines.filter((l) => l.includes('what it costs them') && l.includes(c.choice)).length;
      const rated = path.join(dir, 'review/attention.json');
      const ratings = existsSync(rated) ? JSON.parse(readFileSync(rated, 'utf8')) : { items: {} };
      ratings.items[c.choice] = { ...ratings.items[c.choice], level: 'skip' };
      writeFileSync(rated, JSON.stringify(ratings));
      assert.equal(says(), 0, 'a Skip needs none');
      ratings.items[c.choice].level = 'review';
      writeFileSync(rated, JSON.stringify(ratings));
      assert.equal(says(), 1);
      writeFileSync(path.join(dir, 'review/answers.yaml'), YAML.stringify({ answers: [{ note: c.choice, verdict: 'accept' }] }));
      assert.equal(says(), 0);
      writeFileSync(path.join(dir, 'review/answers.yaml'), YAML.stringify({ answers: [{ note: c.choice, verdict: 'accept', 'verdict-of': 'AAAAAAAAAAAAAAAA' }] }));
      assert.equal(says(), 1, 'an accept of other words has lapsed, so the choice is asked again');
    });

    test('outcome: on a finding, a choice, an item and a section', () => {
      const dir = packageOf(c);
      ok('outcome', dir, '--finding', 'too-vague', '--status', 'fixed', '--text', 'said more');
      ok('outcome', dir, '--note', c.choice, '--text', 'kept');
      ok('outcome', dir, '--on', c.choice, '--text', 'reworded');
      ok('outcome', dir, '--at', 'requirements', '--text', 'read');
      const [finding, note, on, at] = answers(dir);
      assert.equal(finding.finding, 'too-vague');
      assert.equal(finding.status, 'fixed');
      assert.deepEqual([note.note, on.on, at.at], [c.choice, c.choice, 'requirements']);
      assert.match(run('outcome', dir, '--finding', 'no-such', '--text', 'x').err, /there is no finding "no-such"/);
    });

    test('serve, watch and reply: a question asked on the page reaches the watcher and gets its answer', async () => {
      const dir = packageOf(c);
      const server = start(dir, '--own-server', '--port', '0', '--reviewers-root', temp(), '--reviewer', 'tester');
      const [, url] = await server.until(/SERVING\s+(http:\/\/\S+)/);
      const page = await fetch(url);
      assert.equal(page.status, 200);
      assert.ok((await page.text()).includes(c.kicker));
      const watcher = start('watch', dir);
      const send = async (query, variables) => {
        const r = await fetch(new URL('graphql', url.endsWith('/') ? url : `${url}/`), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) });
        const body = await r.json();
        assert.equal(body.errors, undefined, JSON.stringify(body.errors));
        return body.data;
      };
      const { ask } = await send('mutation($t: ID!) { ask(target: $t, text: "Why?") { id } }', { t: `on:${c.choice}` });
      await watcher.until(new RegExp(`QUESTION .*"id":"${ask.id}"`));
      await send('mutation($i: AnswerInput!) { answer(input: $i) { target } }', { i: { target: `note:${c.choice}`, verdict: 'accept' } });
      await send('mutation($i: AnswerInput!, $v: String) { answer(input: $i, seenVersion: $v) { target } }', { i: { target: 'at:findings', verdict: 'accept' }, v: (await send('{ review { version } }')).review.version });
      const saved = answers(dir);
      assert.equal(saved.find((a) => a.note === c.choice).verdict, 'accept');
      assert.equal(saved.find((a) => a.at === 'findings').verdict, 'accept');
      ok('reply', dir, ask.id, '--text', 'Because.', '--propose-verdict', 'accept', '--propose-on-note', c.choice);
      const { questions } = YAML.parse(readFileSync(path.join(dir, 'review/questions.yaml'), 'utf8'));
      assert.match(JSON.stringify(questions), /Because\./);
      server.process.kill();
      await watcher.exited();
    });

    test('findings: one nobody has rated waits; a decision on it keeps the contract\'s checks clean', () => {
      const dir = packageOf(c);
      assert.match(ok('findings', dir).out, /^WAIT too-vague \(a contract finding\): not rated \[of [\w-]{16}\]\nWAITING FOR THE REVIEWER: 1\n$/);
      const decided = 'finding:too-vague:\n  origin: specialist\n  specialist: security\n  decision: Upheld\n  why: For the test\n  checked: [x]\n  date: 2026-12-15\n';
      writeFileSync(path.join(dir, 'review/provenance.yaml'), `${readFileSync(path.join(dir, 'review/provenance.yaml'), 'utf8').trimEnd()}\n${decided}`);
      const [script, ...flags] = c.checker.split(' ');
      const check = () => spawnSync(process.execPath, [path.join(SCRIPTS, script), path.join(dir, 'spec'), ...flags], { encoding: 'utf8' }).stdout;
      assert.doesNotMatch(check(), /^Provenance:/m); // the copy lacks the packages beside it, which the check also says
      writeFileSync(path.join(dir, 'review/provenance.yaml'), readFileSync(path.join(dir, 'review/provenance.yaml'), 'utf8').replace('origin: specialist\n  specialist: security', 'origin: somebody'));
      assert.match(check(), /finding:too-vague: origin must be one of/);
      writeFileSync(path.join(dir, 'review/findings-provenance.yaml'), 'finding:other-one:\n  origin: nobody\nthing:\n  origin: own\n');
      assert.match(check(), /finding:other-one: origin must be one of[^\n]*findings-provenance\.yaml:1/);
      assert.match(check(), /thing isn't finding:<id>/);
      // it is the rating popup's to show: nothing on the page is drawn for it
      assert.ok(!adapter.load(dir).model.provenance.has('finding:too-vague'));
    });

    test('revising and revised: the old version is kept aside, then let go', () => {
      const dir = packageOf(c);
      ok('revising', dir);
      assert.ok(existsSync(path.join(dir, 'review/revising-snapshot', c.contract)));
      ok('revised', dir);
      assert.ok(!existsSync(path.join(dir, 'review/revising.json')));
    });

    test('wait and received: a review said to be complete is heard, then acknowledged', () => {
      const dir = packageOf(c);
      const none = run('received', dir);
      assert.equal(none.code ?? none.status, 1);
      mkdirSync(path.join(dir, 'review/completion'), { recursive: true });
      const file = path.join(dir, 'review/completion/completion.json');
      writeFileSync(file, JSON.stringify({ at: '2026-12-24T12:00:00.000Z', reviewer: 'tester', received: null }));
      assert.match(ok('wait', dir).out, /^COMPLETE .*"reviewer":"tester"/);
      assert.match(ok('received', dir).out, /^COMPLETE /);
      assert.ok(JSON.parse(readFileSync(file, 'utf8')).received);
    });

    test("calibrate: a corrected rating reaches the reviewer's log", () => {
      const dir = packageOf(c);
      const root = temp();
      mkdirSync(path.join(root, 'tester'));
      const who = ['--reviewers-root', root, '--reviewer', 'tester'];
      ok('reviewer', ...who);
      writeFileSync(path.join(dir, 'review/answers.yaml'), YAML.stringify({ answers: [{ on: c.choice, factors: { impact: 'high' } }] }));
      ok('calibrate', dir, ...who);
      assert.equal(JSON.parse(readFileSync(path.join(root, 'tester/calibration.jsonl'), 'utf8').trim()).item, c.choice);
    });

    test('what changed: a change that breaks callers is major, on the command line and on the page', async () => {
      const dir = packageOf(c);
      const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' });
      git('init', '-q');
      git('add', '.');
      git('commit', '-q', '-m', 'Before');
      const [change, broken] = c.breaks;
      const file = path.join(dir, c.contract);
      const before = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      assert.notEqual(change(before), before);
      writeFileSync(file, change(before));
      const r = classifyChanges(folderReader(c.from), folderReader(dir), dir);
      assert.equal(r.kind, kind);
      assert.ok(r.changes.some((x) => x.ref === broken && x.verdict === 'major'), JSON.stringify(r.changes));
      assert.match(execFileSync(process.execPath, [path.join(SCRIPTS, 'breaking-changes.mjs'), dir], { encoding: 'utf8' }), /^MAJOR: .*\n[\s\S]*EFFECT: major/);
      const cmp = await adapter.compare(dir, 'uncommitted', folderReader(dir));
      assert.equal(cmp.effect, 'major');
      assert.equal([...cmp.items, ...cmp.gone].find((i) => i.id === broken).breaking.verdict, 'major');
    });

    test('its kind is told from a draft of its contract too', () => {
      const dir = packageOf(c);
      const ext = /(\.d\.ts|\.graphql|\.yaml|\.md)$/.exec(c.contract)[1];
      const draft = c.contract.replace(ext, `.draft${ext}`);
      cpSync(path.join(dir, c.contract), path.join(dir, draft));
      rmSync(path.join(dir, c.contract));
      assert.equal(kindOf(folderReader(dir)), kind);
      assert.match(adapter.render(adapter.load(dir).model, {}), /doc-status-draft/);
    });
  });
}
