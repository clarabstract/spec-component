// Reads a UI's contract: spec/ui.yaml, as references/ui.md lays out. The
// checker (check-ui.mjs), the review page (review-model.mjs) and the
// breaking-change checker all read it through this, so what one calls an
// item the others do too. No disk reads: callers hand over the text.
//
// A screen, each thing it shows, each of its states, actions and rules, and
// each rule under `everywhere` is one item, keyed by its reference, such as
// `ui.screens.rooms.actions.remove-room`.

import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import { withoutByteOrderMark } from 'spec-links';

export const UI_FILES = ['ui.draft.yaml', 'ui.yaml'];
export const UI_REFERENCE = 'ui.md';

/** The UI contract in a spec folder, a draft shadowing its final, or null. */
export const findUiContract = (exists) => UI_FILES.find((file) => exists(file)) ?? null;

const KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Names references start with. An item called one would be found in place of what the reference means.
const TAKEN = ['contracts', 'screens', 'everywhere', 'ui'];

// The fields of each kind of item: { field: [form, required] }.
const FIELDS = {
  top: { format: ['text', true], title: ['text', true], platform: ['text', false], description: ['text', true], everywhere: ['items', false], screens: ['items', true] },
  screen: { url: ['text', false], 'opened-by': ['refs', false], entry: ['text', false], description: ['text', true], serves: ['serves', true], shows: ['items', false], states: ['items', false], actions: ['items', false], rules: ['items', false] },
  shown: { what: ['text', true], from: ['refs', false], serves: ['serves', true] },
  state: { when: ['text', true], shows: ['text', true], serves: ['serves', false] },
  action: { does: ['text', true], calls: ['refs', false], then: ['text', true], fails: ['fails', false], 'goes-to': ['refs', false], serves: ['serves', true] },
  rule: { rule: ['text', true], serves: ['serves', true] },
};
/** What a UI runs on. One that doesn't say is a web page. */
const PLATFORMS = ['web', 'mobile'];
/** What a phone does to any app: a rule under `everywhere` for each, so that none is left to whoever builds it. */
export const MOBILE_RULES = {
  offline: 'what happens with no connection',
  resume: 'what someone finds on coming back to the app',
  back: 'where going back leads',
  'old-versions': 'which installed versions keep working, and what someone on an older one sees',
};
/** Whether an item is there because it's a mobile app, so that it may serve no requirement. */
export const isMobileRule = (platform, item) => platform === 'mobile' && item.screen === null && Object.hasOwn(MOBILE_RULES, item.plain);
const GROUPS = { shows: 'shown', states: 'state', actions: 'action', rules: 'rule' };

const plain = (node) => node?.toJSON?.() ?? null;
const textOf = (node) => (isScalar(node) && typeof node.value === 'string' && node.value.trim() ? node.value.replace(/\s+/g, ' ').trim() : null);

/**
 * Reads a UI contract. Returns { title, platform, description, items, problems }:
 *   platform  web or mobile
 *   items     [{ name, kind, plain, screen, line, markers, fields }], in the
 *             order written. `kind` is screen, shown, state, action or rule;
 *             `screen` the screen's key, null for a rule everywhere;
 *             `markers` the requirements it serves, [{ reference, partly,
 *             line }], a state's own or else its screen's; `fields` its
 *             fields as read: text, [{ reference, line }] for `opened-by`,
 *             `from`, `calls` and `goes-to`, and [{ error, text, line }]
 *             for `fails`
 *   problems  [{ check, message, line }], what doesn't fit the layout
 */
export function parseUiContract(source) {
  const counter = new LineCounter();
  const doc = parseDocument(withoutByteOrderMark(source), { lineCounter: counter });
  const problems = [];
  const problem = (check, message, line) => problems.push({ check, message, line });
  const lineOf = (node) => (node?.range ? counter.linePos(node.range[0]).line : 1);
  const items = [];
  const empty = { title: null, platform: 'web', description: null, items, problems };
  for (const e of doc.errors) problem('Parses', e.message.split('\n')[0], e.linePos?.[0]?.line ?? 1);
  if (doc.errors.length) return empty;
  if (!isMap(doc.contents)) {
    problem('Layout', 'the contract is a mapping of format, title, description and screens', 1);
    return empty;
  }

  const listOf = (node) => (isSeq(node) ? node.items : node ? [node] : []);

  // Reads one mapping's fields by its kind; gives back its groups of items unread.
  function read(node, kind, where, line) {
    const fields = {};
    const groups = {};
    if (isAlias(node)) problem('Layout', `${where} is a YAML alias; write it out`, line);
    else if (!isMap(node)) {
      problem('Layout', `${where} is a mapping of ${Object.keys(FIELDS[kind]).join(', ')}`, line);
    }
    if (!isMap(node)) {
      return { fields, groups };
    }
    for (const pair of node.items) {
      const key = String(plain(pair.key));
      const at = lineOf(pair.key);
      const form = FIELDS[kind][key]?.[0];
      if (!form) problem('Layout', `${where} has no field ${key}; it has ${Object.keys(FIELDS[kind]).join(', ')}`, at);
      else if (form === 'items') {
        if (!isMap(pair.value) || !pair.value.items.length) problem('Layout', `${key} of ${where} is a mapping of names; leave it out when it has none`, at);
        else groups[key] = pair.value;
      } else if (form === 'text') {
        fields[key] = textOf(pair.value);
        if (!fields[key]) problem('Layout', `${key} of ${where} is text`, at);
      } else if (form === 'refs') {
        fields[key] = listOf(pair.value).map((n) => ({ reference: textOf(n), line: lineOf(n) }));
        if (!fields[key].length || fields[key].some((r) => !r.reference)) problem('Layout', `${key} of ${where} is a reference, or a list of them`, at);
        fields[key] = fields[key].filter((r) => r.reference);
      } else if (form === 'serves') {
        fields.serves = listOf(pair.value).flatMap((n) => {
          const partly = isMap(n) && n.items.length === 1 ? textOf(n.get('partly', true)) : null;
          const reference = partly ?? textOf(n);
          if (!reference) problem('Layout', `serves of ${where} lists requirements, each a reference or partly: <reference>`, lineOf(n));
          return reference ? [{ reference, partly: Boolean(partly), line: lineOf(n) }] : [];
        });
      } else if (form === 'fails') {
        fields.fails = (isMap(pair.value) ? pair.value.items : []).map((p) => ({ error: String(plain(p.key)), text: textOf(p.value), line: lineOf(p.key) }));
        if (!fields.fails.length || fields.fails.some((f) => !f.text)) problem('Layout', `fails of ${where} maps each error, and otherwise, to what the person sees`, at);
      }
    }
    for (const [key, [, required]] of Object.entries(FIELDS[kind])) {
      if (required && !node.has(key) && key !== 'serves') problem('Layout', `${where} has no ${key}`, line);
    }
    return { fields, groups };
  }

  function add(node, key, kind, screen, prefix) {
    const line = lineOf(key);
    const name = String(plain(key) ?? '');
    const at = `${prefix}.${name}`;
    if (!KEY.test(name)) problem('Layout', `${at}: a name is lower case words joined by hyphens`, line);
    else if (TAKEN.includes(name)) problem('Layout', `${at}: nothing can be named ${name}, which references start with`, line);
    const { fields, groups } = read(node, kind, at, line);
    const inherited = kind === 'state' && !fields.serves ? items.find((i) => i.kind === 'screen' && i.plain === screen)?.markers : null;
    items.push({ name: at, kind, plain: name, screen, line, markers: fields.serves ?? inherited ?? [], fields });
    return groups;
  }

  const { fields, groups } = read(doc.contents, 'top', 'the contract', 1);
  const platform = fields.platform ?? 'web';
  if (!PLATFORMS.includes(platform)) problem('Layout', `platform is ${PLATFORMS.join(' or ')}, not ${platform}`, lineOf(doc.contents.get('platform', true)));
  for (const pair of groups.everywhere?.items ?? []) add(pair.value, pair.key, 'rule', null, 'ui.everywhere');
  for (const pair of groups.screens?.items ?? []) {
    const name = String(plain(pair.key));
    const parts = add(pair.value, pair.key, 'screen', name, 'ui.screens');
    for (const [group, kind] of Object.entries(GROUPS)) {
      for (const part of parts[group]?.items ?? []) add(part.value, part.key, kind, name, `ui.screens.${name}.${group}`);
    }
  }
  return { title: fields.title ?? null, platform, description: fields.description ?? null, items, problems };
}
