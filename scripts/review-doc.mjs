// A component's contract as a ReviewDoc (the review viewer's renderer-neutral
// page, docs/review-doc.md in review-viewer): the choices to tick first, then
// what the contract offers and which requirements each part serves, then the
// requirements themselves. Services also get one state diagram per entity
// lifecycle (lifecycle-diagram.mjs). A UI has a section per screen, a workflow
// one per step, after when it runs and what it may reach. Scripts and skills are drawn section by
// section, as their Markdown contract is laid out.

import { fieldsSaid } from 'review-viewer/review-doc.mjs';
import { hasTradeoff, readTradeoff, tradeoffFields, tradeoffWording } from 'review-viewer/tradeoff.mjs';
import { lifecycleDiagram } from './lifecycle-diagram.mjs';
import { inWords } from './owed-checks.mjs';
import { isMobileRule } from './ui-contract.mjs';
import { SUPPORTING, within } from './workflow-contract.mjs';

const PROVISIONAL = new Set(['own', 'built-on']);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const asList = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
// a reference in prose, which the page links when its item is on the page
const ref = (id) => `{${id}}`;
// the same for an item of a Markdown contract, by its whole key: `0` or
// `stdout` alone doesn't say which section it is in, and a key can hold a
// space, which {} can't
const keyRef = (key) => `\`${key}\``;

// Contract text as prose. The page reads {word} as a reference, so one the
// contract wrote itself, outside code, gets an invisible zero-width space
// (U+FEFF, which a reference can't hold) to keep its braces.
const asProse = (text) => text.split(/(`[^`]*`)/).map((part, i) => (i % 2 ? part : part.replace(/\{(?=[^{}\s]+\})/g, '{\uFEFF'))).join('');
const local = (s, section) => (String(s).startsWith(`${section}.`) ? String(s).slice(section.length + 1) : String(s));

function originTag(model, key) {
  const p = model.provenance.get(key);
  if (!p || !PROVISIONAL.has(p.origin)) return [];
  return [p.origin === 'own' ? { icon: 'chosen-here', text: 'chosen here', title: 'Chosen here: no requirement says so' } : { text: 'built on what you said' }];
}

// ---- Requirements --------------------------------------------------------

// servedBy: reference -> [{ id, partly, how? }]
function requirementsSection(model, servedBy, refTo = ref) {
  const refs = [...new Set([...model.requirements.keys(), ...servedBy.keys()])];
  const items = refs.map((r) => {
    const req = model.requirements.get(r);
    const by = servedBy.get(r) ?? [];
    const tags = [];
    if (req && model.slices.length > 1) tags.push({ text: req.slice });
    if (!by.length) tags.push({ text: 'nothing serves it', tone: 'warn' });
    else if (by.every((b) => b.partly)) tags.push({ text: 'only partly served' });
    if (!req) tags.push({ text: 'not in any slice', tone: 'warn' });
    return {
      id: r,
      kind: 'requirement',
      what: 'a requirement',
      title: req ? req.key : r,
      code: true,
      tags,
      body: req?.statement ?? null,
      fields: by.length ? [{ label: 'Served by', value: by.map((b) => `${refTo(b.id)}${b.how ? ` (${b.how})` : ''}${b.partly ? ', partly' : ''}`) }] : [],
      target: { on: r },
      open: !by.length || by.every((b) => b.partly) || !req,
    };
  });
  const open = items.filter((i) => i.open);
  const rest = items.filter((i) => !i.open);
  const served = refs.length - items.filter((i) => !(servedBy.get(i.id) ?? []).length).length;
  return {
    key: 'requirements',
    title: 'Requirements',
    count: refs.length,
    text: `${served} of ${plural(refs.length, 'requirement')} ${served === 1 ? 'is' : 'are'} served.${open.length ? ' The ones that need a look come first.' : ''}`,
    blocks: [{ block: 'items', items: [...open, ...rest], fold: rest.length ? { after: open.length, label: `${open.length ? 'The other ' : 'All '}${plural(rest.length, 'requirement')}, each served` } : null }],
  };
}

function choicesSection(choices, intro) {
  if (!choices.length) return null;
  return {
    key: 'choices',
    title: 'Choices made here',
    count: choices.length,
    text: `${intro} Only those rated Look, or not rated yet, wait for you: the rest go ahead as they are. Accept keeps one. Overrule sends it back, with a comment saying what instead.`,
    blocks: [{ block: 'items', items: choices }],
  };
}

// The header's line about the choices still to tick: the page counts, live, those that wait for the person (rated Look, or not rated, and not decided), and drops the line when none are left.
const tickFirst = (choices) => (choices.length ? {
  targets: choices.map((c) => c.target.note),
  one: '{n} choice was made here without a requirement saying so: tick it first.',
  many: '{n} choices were made here without a requirement saying so: tick them first.',
} : undefined);

// What the agent added, when the rest of the item comes from its requirements
// or from something the person said.
const addedHere = (p) => p.added && { label: 'Added here', value: asProse(oneLine(p.added)) };
const tradeoffOf = (p) => p.tradeoff ?? readTradeoff();
// what was decided, then what it trades, before the item's own fields: that is what the reviewer decides on
const choiceFields = (p, fields = []) => [addedHere(p), ...tradeoffFields(tradeoffOf(p), asProse), ...fields, p.quote && { label: 'You said', value: oneLine(p.quote) }].filter(Boolean);
// What accepting a choice accepts. One that doesn't say what it trades was
// accepted before the page showed what was added, so that isn't part of it
// and the accept stands.
// Its key is part of that; a title only names it, so giving it one asks nobody again.
const titled = (p, c) => (p.title ? { ...c, title: p.title, code: false } : c);
const choiceWording = (p, c) => ({ ...titled(p, c), wording: [c.title, c.body ?? '', ...fieldsSaid({ fields: c.fields.filter((f) => hasTradeoff(tradeoffOf(p)) || f.label !== 'Added here') }), c.codeText ?? ''] });
const choiceTags = (p) => [{ text: p.origin === 'own' ? 'chosen here' : 'built on what you said', tone: 'warn' }];

// ---- Libraries -----------------------------------------------------------

function libraryDoc(model) {
  // a .d.ts contract's doc comments are Markdown; an api.md is Markdown throughout
  const declaration = (e) => ({ codeText: e.declaration, ...(model.contract.endsWith('.ts') ? { codeLanguage: 'typescript', docComments: true } : {}) });
  const where = (e) => `${model.contract.replace(/^spec\//, '')}:${e.line}`;
  const cited = model.exports.filter((e) => e.serves.length);
  const helpers = model.exports.filter((e) => !e.serves.length);
  const servedBy = new Map();
  for (const e of cited) for (const s of e.serves) {
    if (!servedBy.has(s.reference)) servedBy.set(s.reference, []);
    servedBy.get(s.reference).push({ id: e.name, partly: s.partly });
  }
  const shortReq = (r) => model.requirements.get(r)?.key ?? r;

  const choices = model.exports
    .filter((e) => PROVISIONAL.has(model.provenance.get(e.name)?.origin))
    .map((e) => {
      const p = model.provenance.get(e.name);
      return choiceWording(p, {
        id: `choice:${e.name}`,
        kind: 'provisional',
        what: 'a provisional choice',
        title: e.name,
        code: true,
        tags: choiceTags(p),
        where: where(e),
        body: e.serves.length ? `The values and behaviour of ${ref(e.name)} that callers would notice.` : `${ref(e.name)}, which no requirement asks for by name.`,
        fields: choiceFields(p, [e.serves.length && { label: 'For', value: e.serves.map((s) => `${ref(s.reference)}${s.partly ? ', partly' : ''}`) }]),
        ...declaration(e),
        codeOpen: true,
        target: { note: e.name, of: e.name },
      });
    });

  const exportItem = (e) => ({
    id: e.name,
    kind: 'export',
    what: 'an export',
    title: e.name,
    code: true,
    tags: [{ text: e.kind }, ...originTag(model, e.name), ...(e.serves.length || e.neededBy.length ? [] : [{ text: 'nothing uses it', tone: 'warn' }])],
    where: where(e),
    fields: e.serves.length
      ? [{ label: 'Serves', value: e.serves.map((s) => `${ref(s.reference)}${s.partly ? ', partly' : ''}`) }]
      : e.neededBy.length ? [{ label: 'Needed by', value: [e.neededBy.map(ref).join(', ')] }] : [],
    ...declaration(e),
    target: { on: e.name },
    // names a finding or a reply may use for it: the values of a union type
    // or enum, which have no entry of their own, link here
    refs: e.members ?? [],
  });

  const reqs = new Set(cited.flatMap((e) => e.serves.map((s) => s.reference)));
  const partly = cited.flatMap((e) => e.serves.filter((s) => s.partly)).length;
  const slices = model.slices.map((s) => `\`${s.name}\``).join(', ');
  return {
    title: model.name,
    kicker: 'Library contract',
    kindIcon: 'library',
    status: model.draft ? { text: 'Draft', draft: true } : { text: 'Approved' },
    summary: `${plural(model.exports.length, 'export')}: ${cited.length} serve ${plural(reqs.size, 'requirement')}${slices ? ` from ${slices}` : ''}${partly ? ` (${partly} only partly)` : ''}, and ${plural(helpers.length, 'helper type')} support${helpers.length === 1 ? 's' : ''} them.`,
    summaryLive: tickFirst(choices),
    counts: `${model.contract}${model.provenance.size ? '' : ' · no provenance record'}`,
    sections: [
      choicesSection(choices, 'The spec agent made these choices itself: values and behaviour a caller would notice that no requirement states.'),
      {
        key: 'exports',
        title: 'Exports',
        count: model.exports.length,
        text: `What callers get, with the requirements each export serves (from its \`@spec\` markers).${helpers.length ? ' Helper types follow, folded.' : ''}`,
        blocks: [{ block: 'items', items: [...cited, ...helpers].map(exportItem), fold: helpers.length ? { after: cited.length, label: `${plural(helpers.length, 'helper type')}, used by the exports above` } : null }],
      },
      requirementsSection(model, servedBy),
    ].filter(Boolean),
    aliases: new Map(),
    shortReq,
  };
}

// ---- Services ------------------------------------------------------------

function serviceDoc(model) {
  const servedBy = new Map();
  const serve = (refs, id, how) => {
    for (const r of asList(refs)) {
      if (!servedBy.has(r)) servedBy.set(r, []);
      servedBy.get(r).push({ id, partly: false, how });
    }
  };
  const items = new Map(); // provenance key -> item, for the choices
  const fileOf = new Map();

  // operations, and which perform each transition
  const performers = new Map(); // entities.x.lifecycles.y.transitions.z -> [{ ref, roles }]
  // an operation's kind and marks, with the admin page's icons for them
  const kindTag = (o) => (o.type === 'Mutation'
    ? { icon: 'command', text: 'command', tone: 'command', title: 'Command: makes a change' }
    : { icon: 'query', text: 'query', title: 'Query: reads only' });
  const effectTags = (o) => [
    o.type === 'Mutation' && o.idempotent && { icon: 'idempotent', text: 'idempotent', tone: 'ok', title: 'Idempotent: sending it twice does the same as once' },
    o.effect === 'DESTRUCTIVE' && { icon: 'destructive', text: 'destructive', tone: 'danger', title: 'Destructive: it deletes a record or moves it into a final state' },
  ].filter(Boolean);
  const entityKeys = new Set(model.entities.map((e) => e.key));
  // a type, then a link to each entity it is about
  const typed = (code, about) => [`\`${code}\``, ...about.filter((e) => entityKeys.has(e)).map((e) => ref(`entities.${e}`))].join(' ');
  // what a choice's wording was made of before the links: how they are drawn isn't part of what was accepted
  const plain = new Map();
  const ops = model.operations.map((o) => {
    serve(o.serves, o.ref);
    for (const p of o.performs) {
      if (!performers.has(p)) performers.set(p, []);
      performers.get(p).push({ ref: o.ref, roles: o.roles });
    }
    const item = {
      id: o.ref,
      kind: 'operation',
      what: 'an operation',
      title: o.name,
      code: true,
      tags: [kindTag(o), ...effectTags(o), ...originTag(model, o.ref)],
      where: o.line ? `${model.schemaFile.replace(/^spec\//, '')}:${o.line}` : null,
      body: o.description,
      fields: [
        { label: 'Takes', value: o.args.length ? o.args.map((a, i) => typed(a, o.argsAbout[i])) : 'nothing' },
        { label: 'Returns', value: typed(o.returns, o.returnsAbout ? [o.returnsAbout] : []) },
        { label: 'Roles', value: o.roles.length ? o.roles.map((r) => `\`${r}\``).join(', ') : 'none' },
        o.performs.length && { label: 'Performs', value: o.performs.map((p) => transitionText(p)) },
        o.applies.length && { label: 'Applies', value: o.applies.map(ref) },
        o.requires.length && { label: 'Checks', value: o.requires.map(ref) },
        o.serves.length && { label: 'Serves', value: o.serves.map(ref) },
      ].filter(Boolean),
      target: { on: o.ref },
    };
    plain.set(item.fields[0], o.args.length ? o.args.map((a) => `\`${a}\``).join(', ') : 'nothing');
    plain.set(item.fields[1], `\`${o.returns}\``);
    items.set(o.ref, item);
    fileOf.set(o.ref, item.where);
    return item;
  });
  // by the entity each is about, as the admin page's menu has them: queries first, those about none last
  const opGroups = [...model.entities.map((e) => e.key), null]
    .map((entity) => ({
      block: 'items',
      title: entity ?? 'Other',
      items: ['Query', 'Mutation'].flatMap((type) => ops.filter((_, i) => model.operations[i].type === type && (entityKeys.has(model.operations[i].about) ? model.operations[i].about : null) === entity)),
    }))
    .filter((g) => g.items.length);
  serve(model.schemaServes, 'schema', 'the schema as a whole');

  // entities: one section each
  const entitySections = model.entities.map(({ key, rel, data }) => {
    const base = `entities.${key}`;
    const blocks = [];
    const props = Object.entries(data.properties ?? {}).map(([p, v]) => `\`${p}\`: ${propertyText(v)}`);
    const identity = data.identity ?? {};
    serve(identity.serves, base, 'identity');
    const entity = {
      id: base,
      kind: 'entity',
      what: 'an entity',
      title: key,
      code: true,
      tags: originTag(model, base),
      where: rel.replace(/^spec\//, ''),
      body: oneLine(data.description),
      fields: [
        identity['same-when'] && { label: 'Same when', value: oneLine(identity['same-when']) },
        data.label && { label: 'Label', value: `\`${oneLine(data.label)}\`` },
        data['belongs-to'] && { label: 'Belongs to', value: BELONGS_TO[data['belongs-to']] ?? ref(data['belongs-to']) },
        data['written-by'] && { label: 'Written by', value: ['add', 'change', 'remove'].map((write) => `${write}: ${writers(data['written-by'][write])}`) },
        props.length && { label: 'Properties', value: props },
      ].filter(Boolean),
      target: { on: base },
      refs: [key],
    };
    items.set(base, entity);
    blocks.push({ block: 'items', items: [entity] });

    for (const [lk, lc] of Object.entries(data.lifecycles ?? {})) {
      const lref = `${base}.lifecycles.${lk}`;
      serve(lc?.serves, lref, 'its shape');
      const perf = new Map();
      for (const [tk, t] of Object.entries(lc?.transitions ?? {})) {
        serve(t?.serves, lref, `\`${tk}\``);
        perf.set(tk, performers.get(`${lref}.transitions.${tk}`) ?? []);
      }
      const life = {
        id: lref,
        kind: 'lifecycle',
        what: 'a lifecycle',
        title: `${key}.${lk}`,
        code: true,
        tags: originTag(model, lref),
        body: `The ${lk} of a ${key}, drawn below.`,
        fields: Object.entries(lc?.transitions ?? {}).length ? [{ label: 'Changes', value: Object.entries(lc.transitions).map(([tk, t]) => `\`${tk}\`: ${asList(t?.from).map((f) => `\`${local(f, 'states')}\``).join(' or ')} to \`${local(t?.to, 'states')}\`${t?.after ? `, on its own ${t.after}` : ''}`) }] : [],
        target: { on: lref },
      };
      items.set(lref, life);
      blocks.push({ block: 'items', items: [life] });
      blocks.push({ block: 'diagram', diagram: lifecycleDiagram(lc, { name: `${key} ${lk}`, performers: perf }) });
    }

    const parts = [];
    for (const [rk, r] of Object.entries(data.rules ?? {})) {
      const rref = `${base}.rules.${rk}`;
      serve(r?.serves, rref);
      const item = {
        id: rref,
        kind: 'rule',
        what: 'a rule',
        title: rk,
        code: true,
        tags: [...(r?.scope === 'records' ? [{ text: 'across records' }] : []), ...originTag(model, rref)],
        body: oneLine(r?.rule),
        fields: [r?.holds && { label: 'Holds', value: oneLine(r.holds) }, r?.breaks && { label: 'Breaks', value: oneLine(r.breaks) }, asList(r?.serves).length && { label: 'Serves', value: asList(r.serves).map(ref) }].filter(Boolean),
        target: { on: rref },
        refs: [`rules.${rk}`],
      };
      items.set(rref, item);
      parts.push(item);
    }
    for (const [dk, d] of Object.entries(data.definitions ?? {})) {
      const dref = `${base}.definitions.${dk}`;
      serve(d?.serves, dref);
      const item = {
        id: dref,
        kind: 'definition',
        what: 'a definition',
        title: dk,
        code: true,
        tags: [...(d?.kind ? [{ text: String(d.kind) }] : []), ...originTag(model, dref)],
        body: oneLine(d?.definition),
        fields: [d?.examples && { label: 'Examples', value: oneLine(d.examples) }, asList(d?.serves).length && { label: 'Serves', value: asList(d.serves).map(ref) }].filter(Boolean),
        target: { on: dref },
      };
      items.set(dref, item);
      parts.push(item);
    }
    if (parts.length) blocks.push({ block: 'items', items: parts });
    return { key: base, title: `Entity: ${key}`, blocks };
  });

  // scalars and value types, in one section
  const values = [...model.scalars.map((s) => ({ ...s, section: 'scalars', noun: 'scalar' })), ...model.valueTypes.map((s) => ({ ...s, section: 'value-types', noun: 'value type' }))].map(({ key, rel, data, section, noun }) => {
    const vref = `${section}.${key}`;
    const rules = Object.entries(data.rules ?? {});
    for (const [, r] of rules) serve(r?.serves, vref);
    const item = {
      id: vref,
      kind: noun.replace(' ', '-'),
      what: `a ${noun}`,
      title: key,
      code: true,
      tags: [{ text: noun }, ...originTag(model, vref)],
      where: rel.replace(/^spec\//, ''),
      body: oneLine(data.description),
      fields: [data.base && { label: 'Base', value: `\`${data.base}\`` }, rules.length && { label: 'Rules', value: rules.map(([rk, r]) => `\`${rk}\`: ${oneLine(r?.rule)}`) }].filter(Boolean),
      target: { on: vref },
    };
    items.set(vref, item);
    return item;
  });

  const choices = [...model.provenance.entries()]
    .filter(([, p]) => PROVISIONAL.has(p.origin))
    .map(([key, p]) => {
      const item = items.get(key);
      return titled(p, {
        id: `choice:${key}`,
        kind: 'provisional',
        what: 'a provisional choice',
        title: key,
        code: true,
        tags: choiceTags(p),
        body: item ? `${ref(key)}${item.body ? `: ${item.body}` : ''}` : `\`${key}\`, which is not on this page.`,
        fields: choiceFields(p),
        // what accepting it accepts: the whole item, not only the line shown here. Which requirements it serves isn't part of it
        wording: [key, item?.body ?? '', hasTradeoff(tradeoffOf(p)) ? p.added ?? '' : '', JSON.stringify((item?.fields ?? []).filter((f) => f.label !== 'Serves').map((f) => [f.label, plain.get(f) ?? f.value])), ...(hasTradeoff(tradeoffOf(p)) ? tradeoffWording(tradeoffOf(p)) : [])],
        target: { note: key, of: key },
      });
    });

  const sections = [
    choicesSection(choices, 'The spec agent made these choices itself, or built them on something you said: values, rules and behaviour that no requirement states.'),
    ops.length && { key: 'operations', title: 'Operations', count: ops.length, text: model.description ? oneLine(model.description) : null, blocks: opGroups },
    ...entitySections,
    values.length && { key: 'values', title: 'Scalars and value types', count: values.length, blocks: [{ block: 'items', items: values }] },
    requirementsSection(model, servedBy),
  ].filter(Boolean);

  const transitions = model.entities.reduce((n, e) => n + Object.values(e.data.lifecycles ?? {}).reduce((m, l) => m + Object.keys(l?.transitions ?? {}).length, 0), 0);
  const slices = model.slices.map((s) => `\`${s.name}\``).join(', ');
  return {
    title: model.name,
    kicker: 'Service contract',
    kindIcon: 'service',
    status: model.draft ? { text: 'Draft', draft: true } : { text: 'Approved' },
    summary: `${plural(ops.length, 'operation')} over ${plural(model.entities.length, 'entity', 'entities')}${transitions ? `, with ${plural(transitions, 'state change')}` : ''}, serving ${plural(model.requirements.size, 'requirement')}${slices ? ` from ${slices}` : ''}.`,
    summaryLive: tickFirst(choices),
    counts: `${model.schemaFile ?? 'no schema'}${model.provenance.size ? '' : ' · no provenance record'}`,
    sections,
    aliases: new Map(),
  };

  function transitionText(p) {
    const m = /^(entities\.[^.]+\.lifecycles\.[^.]+)\.transitions\.(.+)$/.exec(p);
    return m ? `${ref(m[1])}: \`${m[2]}\`` : ref(p);
  }
}

// What a record belongs to when it isn't another entity.
const BELONGS_TO = {
  tenant: 'a tenant',
  global: 'every tenant, each with its own copy',
  'every-tenant': 'no tenant: every tenant reads the same records',
};

// Who may do one kind of write to a shared entity's records.
const writers = (who) => (Array.isArray(who) ? who.map((role) => `\`${role}\``).join(', ') : String(who ?? '?'));

function propertyText(v) {
  if (!v || typeof v !== 'object') return '';
  const bits = [`\`${String(v.type ?? '?').replace(/^lifecycles\./, 'lifecycle ').replace(/^entities\./, '')}\``];
  if (v.required) bits.push('required');
  if (v['set-by'] && v['set-by'] !== 'user') bits.push(`set by ${v['set-by']}`);
  if (v.changeable === false) bits.push('never changes');
  if (v.sensitivity && v.sensitivity !== 'none') bits.push(String(v.sensitivity));
  return bits.join(', ');
}

// ---- Scripts and skills --------------------------------------------------

// What an item of each section is: its kind on the page, and in messages.
const ITEM_WORDS = {
  'Arguments and options': ['argument', 'an argument or option', 'argument or option', 'arguments and options'],
  Arguments: ['argument', 'an argument', 'argument'],
  Environment: ['variable', 'an environment variable', 'environment variable'],
  Reads: ['input', 'something it reads', 'input'],
  Writes: ['output', 'something it writes', 'output'],
  'Exit codes': ['exit-code', 'an exit code', 'exit code'],
  Outputs: ['output', 'an output', 'output'],
  Calls: ['call', 'a service call', 'service call'],
  Promises: ['promise', 'a promise', 'promise'],
};

// Markdown links as the page's prose can show them: the words stay in the
// text, and the addresses become link values.
function splitLinks(text) {
  const links = [];
  const plain = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, words, href) => {
    links.push({ href, text: words.replace(/`/g, '') });
    return words;
  });
  for (const [href] of plain.matchAll(/https?:\/\/[^\s`)>]+[^\s`)>.,;:]/g)) links.push({ href });
  return { text: asProse(plain), links };
}

// The same where there is no field for the links: each address after its words.
const withAddresses = (text) => asProse(text).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)');

// A section's lines that are no item's, as blocks: paragraphs (one per list
// line), and code (fenced or indented four spaces). Prose and code only, the
// blocks the "what changed" view compares.
function noteBlocks(lines) {
  const blocks = [];
  let run = null; // { type, lines }
  const end = () => {
    if (run?.type === 'code') {
      const text = run.lines.join('\n').replace(/^\n+|\s+$/g, '');
      if (text) blocks.push({ block: 'code', text });
    } else if (run?.type === 'list') blocks.push(...run.lines.map((text) => ({ block: 'prose', text: `\u2022 ${withAddresses(text)}` })));
    else if (run) blocks.push({ block: 'prose', text: withAddresses(run.lines.join(' ')) });
    run = null;
  };
  const add = (type, line) => {
    if (run?.type !== type) {
      end();
      run = { type, lines: [] };
    }
    run.lines.push(line);
  };
  let fence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      end();
      fence = !fence;
    } else if (fence || /^\s*\|/.test(line)) add('code', line); // a table outside the items keeps its columns
    else if (!line.trim()) {
      if (run?.type === 'code') run.lines.push('');
      else end();
    } else if (/^( {4}|\t)/.test(line) && run?.type !== 'prose' && run?.type !== 'list') add('code', line.replace(/^( {4}|\t)/, ''));
    else if (/^\s*([-*]|\d+\.) /.test(line)) add('list', line.replace(/^\s*([-*]|\d+\.) +/, '').trim());
    else if (run?.type === 'list') run.lines.push(`${run.lines.pop()} ${line.trim()}`);
    else add('prose', line.trim());
  }
  end();
  return blocks;
}

function markdownDoc(model) {
  const file = model.contract.replace(/^spec\//, '');
  const servedBy = new Map();
  for (const i of model.items) for (const m of i.markers) {
    if (!servedBy.has(m.reference)) servedBy.set(m.reference, []);
    servedBy.get(m.reference).push({ id: i.name, partly: m.partly });
  }
  const byPlain = new Map();
  for (const i of model.items) byPlain.set(i.plain, (byPlain.get(i.plain) ?? 0) + 1);

  // what both an item's card and its choice say: its text, and its other cells
  const said = (i) => {
    const { Meaning: meaning, Required: required, Serves: _serves, ...rest } = i.cells ?? {};
    const { text, links } = splitLinks(i.cells ? meaning ?? '' : i.text);
    const others = Object.entries(rest).slice(1).filter(([, v]) => v); // the first column is the name
    return {
      body: text,
      tags: required ? [{ text: /^yes$/i.test(required) ? 'required' : /^no$/i.test(required) ? 'optional' : `required: ${required}` }] : [],
      fields: [
        ...others.map(([label, value]) => ({ label, value: asProse(value) })),
        links.length && { label: links.length === 1 ? 'Link' : 'Links', value: links.length === 1 ? links[0] : links },
        i.markers.length && { label: 'Serves', value: i.markers.map((m) => `${ref(m.reference)}${m.partly ? ', partly' : ''}`) },
      ].filter(Boolean),
    };
  };

  const cards = new Map(model.items.map((i) => {
    const [kind, what] = ITEM_WORDS[i.section];
    const { body, tags, fields } = said(i);
    return [i, {
      id: i.name,
      kind,
      what,
      title: i.plain,
      code: true,
      tags: [...tags, ...originTag(model, i.name), ...(i.markers.length ? [] : [{ text: 'serves nothing', tone: 'warn' }])],
      where: `${file}:${i.line}`,
      body,
      fields,
      codeText: i.code,
      codeLabel: 'As written',
      codeOpen: true,
      target: { on: i.name },
      // its bare name in prose links here, when only one item has it and it reads as a name
      refs: byPlain.get(i.plain) === 1 && /[A-Za-z]{3}/.test(i.plain) ? [i.plain] : [],
    }];
  }));

  const byName = new Map(model.items.map((i) => [i.name, i]));
  const choices = [...model.provenance.entries()]
    .filter(([, p]) => PROVISIONAL.has(p.origin))
    .map(([key, p]) => {
      const item = byName.get(key);
      const { body, tags, fields } = item ? said(item) : { body: null, tags: [], fields: [] };
      return choiceWording(p, {
        id: `choice:${key}`,
        kind: 'provisional',
        what: 'a provisional choice',
        title: key,
        code: true,
        tags: [...choiceTags(p), ...tags],
        where: item ? `${file}:${item.line}` : null,
        body: item ? `${keyRef(key)}${body ? `: ${body}` : ''}` : `${keyRef(key)}, which is not on this page.`,
        fields: choiceFields(p, fields),
        codeText: item?.code ?? null,
        codeLabel: 'As written',
        codeOpen: true,
        target: { note: key, of: key },
      });
    });

  const sections = model.sections.map((s) => {
    const items = model.items.filter((i) => i.line > s.line && i.line <= s.end).map((i) => cards.get(i));
    return {
      key: s.known ? s.key : `other-${s.key}`,
      title: s.heading,
      ...(items.length ? { count: items.length } : {}),
      blocks: [...noteBlocks(s.notes), ...(items.length ? [{ block: 'items', items }] : []), ...noteBlocks(s.notesAfter)],
    };
  });

  const counts = model.sections.flatMap((s) => {
    const n = model.items.filter((i) => i.line > s.line && i.line <= s.end).length;
    const words = ITEM_WORDS[s.heading];
    return n ? [plural(n, words[2], words[3])] : [];
  });
  const list = counts.length > 1 ? `${counts.slice(0, -1).join(', ')} and ${counts.at(-1)}` : counts[0] ?? 'Nothing listed yet';
  const slices = model.slices.map((s) => `\`${s.name}\``).join(', ');
  const { invocation } = model;
  const noun = model.kind === 'script' ? 'Script' : 'Skill';
  return {
    title: model.name,
    kicker: `${noun} contract`,
    kindIcon: model.kind,
    status: model.draft ? { text: 'Draft', draft: true } : { text: 'Approved' },
    summary: `${list}, serving ${plural(servedBy.size, 'requirement')}${slices ? ` from ${slices}` : ''}.`,
    summaryLive: tickFirst(choices),
    counts: `${model.contract}${model.provenance.size ? '' : ' · no provenance record'}`,
    sections: [
      choicesSection(choices, 'The spec agent made these choices itself, or built them on something you said: names, values and behaviour that no requirement states.'),
      model.intro && { key: 'about', title: `What the ${model.kind} is for`, blocks: noteBlocks(model.intro.split('\n')) },
      // part of a skill's contract, though it is in SKILL.md and has no provenance key
      invocation && {
        key: 'invocation',
        title: 'When it is used',
        text: 'From `SKILL.md`: its name, and the description that decides when it is used.',
        blocks: [{ block: 'prose', text: `Name: ${invocation.name ? `\`${invocation.name}\`` : 'missing'}` }, { block: 'prose', text: `Description: ${asProse(invocation.description ?? 'missing')}` }],
      },
      ...sections,
      requirementsSection(model, servedBy, keyRef),
    ].filter(Boolean),
    aliases: new Map(),
  };
}

// ---- UIs -----------------------------------------------------------------

// What each kind of item is: its kind on the page, and in messages.
const UI_WORDS = {
  screen: ['screen', 'a screen'],
  shown: ['shown-item', 'something a screen shows'],
  state: ['state', 'a state of a screen'],
  action: ['action', 'an action'],
  rule: ['rule', 'a rule'],
};
const uiRef = (r) => (r.startsWith('screens.') || r.startsWith('everywhere.') ? `ui.${r}` : r);

function uiDoc(model) {
  const mobile = model.platform === 'mobile';
  const file = model.contract.replace(/^spec\//, '');
  const byName = new Map(model.items.map((i) => [i.name, i]));
  const servedBy = new Map();
  for (const i of model.items) {
    if (i.kind === 'state' && !i.fields.serves) continue; // its screen's, which is listed itself
    for (const m of i.markers) {
      if (!servedBy.has(m.reference)) servedBy.set(m.reference, []);
      servedBy.get(m.reference).push({ id: i.name, partly: m.partly });
    }
  }
  // the page's own items are links, an operation of another component isn't on it
  const link = ({ reference }) => (byName.has(uiRef(reference)) ? ref(uiRef(reference)) : `\`${reference.replace(/^contracts\./, '')}\``);

  // a rule is cited in sentences by its bare name (`as <rule> says`): that links too, when only
  // one rule has the name and it has a hyphen, so that it can't be an ordinary word
  const rulesNamed = new Map();
  for (const i of model.items) if (i.kind === 'rule') rulesNamed.set(i.plain, (rulesNamed.get(i.plain) ?? 0) + 1);
  const bareName = (i) => (i.kind === 'rule' && i.plain.includes('-') && rulesNamed.get(i.plain) === 1 ? [i.plain] : []);

  // the page links only what is in backticks or braces, so a rule's name in a sentence gets braces
  const citable = model.items.flatMap(bareName); // names are letters, digits and hyphens
  const citation = citable.length ? new RegExp(`(?<![\\w./-])(${citable.join('|')})(?![\\w/-]|\\.\\w)`, 'g') : null;
  const prose = (text) => (citation ? asProse(text).split(/(`[^`]*`|https?:\/\/\S+)/).map((part, n) => (n % 2 ? part : part.replace(citation, ref('$1')))).join('') : asProse(text));

  // what both an item's card and its choice say
  const said = (i) => {
    const f = i.fields;
    return {
      body: prose(f.description ?? f.what ?? f.does ?? f.rule ?? (f.shows ? `Shows ${f.shows}` : '')),
      fields: [
        i.kind === 'screen' && { label: 'URL', value: f.url ? `\`${f.url}\`` : 'none of its own' },
        f.entry && { label: 'Reached by', value: prose(f.entry) },
        f['opened-by']?.length && { label: 'Opened by', value: f['opened-by'].map(link) },
        f.when && { label: 'When', value: prose(f.when) },
        f.from?.length && { label: 'From', value: f.from.map(link) },
        f.calls?.length && { label: 'Calls', value: f.calls.map(link) },
        f.then && { label: 'Then', value: prose(f.then) },
        f['goes-to']?.length && { label: 'Goes to', value: f['goes-to'].map(link) },
        f.fails?.length && { label: 'If it fails', value: f.fails.map((x) => `${x.error === 'otherwise' ? 'Otherwise' : `\`${x.error}\``}: ${prose(x.text ?? '')}`) },
        f.serves?.length && { label: 'Serves', value: f.serves.map((m) => `${ref(m.reference)}${m.partly ? ', partly' : ''}`) },
      ].filter(Boolean),
    };
  };

  const card = (i) => {
    const [kind, what] = UI_WORDS[i.kind];
    return {
      id: i.name,
      kind,
      what,
      title: i.plain,
      code: true,
      tags: [{ text: kind.replace('-item', '') }, ...originTag(model, i.name), ...(i.markers.length || isMobileRule(model.platform, i) ? [] : [{ text: 'serves nothing', tone: 'warn' }])],
      where: `${file}:${i.line}`,
      ...said(i),
      target: { on: i.name },
      refs: [i.name.replace(/^ui\./, ''), ...bareName(i)],
    };
  };

  const choices = [...model.provenance.entries()]
    .filter(([, p]) => PROVISIONAL.has(p.origin))
    .map(([key, p]) => {
      const item = byName.get(key);
      const { body, fields } = item ? said(item) : { body: '', fields: [] };
      return choiceWording(p, {
        id: `choice:${key}`,
        kind: 'provisional',
        what: 'a provisional choice',
        title: key.replace(/^ui\.(screens\.)?/, ''),
        code: true,
        tags: choiceTags(p),
        where: item ? `${file}:${item.line}` : null,
        body: item ? `${ref(key)}${body ? `: ${body}` : ''}` : `\`${key}\`, which is not on this page.`,
        fields: choiceFields(p, fields),
        target: { note: key, of: key },
      });
    });

  const screens = model.items.filter((i) => i.kind === 'screen');
  const everywhere = model.items.filter((i) => i.screen === null);
  const actions = model.items.filter((i) => i.kind === 'action').length;
  const slices = model.slices.map((s) => `\`${s.name}\``).join(', ');
  return {
    title: model.name,
    kicker: mobile ? 'Mobile app contract' : 'UI contract',
    kindIcon: mobile ? 'mobile' : 'ui',
    status: model.draft ? { text: 'Draft', draft: true } : { text: 'Approved' },
    summary: `${plural(screens.length, 'screen')} with ${plural(actions, 'action')}, serving ${plural(servedBy.size, 'requirement')}${slices ? ` from ${slices}` : ''}. It says what people can see and do, not how it looks.`,
    summaryLive: tickFirst(choices),
    counts: `${model.contract}${model.provenance.size ? '' : ' · no provenance record'}`,
    sections: [
      choicesSection(choices, 'The spec agent made these choices itself, or built them on something you said: behaviour that no requirement states.'),
      model.description && { key: 'about', title: `What the ${mobile ? 'app' : 'UI'} is for`, blocks: [{ block: 'prose', text: prose(model.description) }] },
      everywhere.length && { key: 'everywhere', title: 'On every screen', count: everywhere.length, blocks: [{ block: 'items', items: everywhere.map(card) }] },
      ...screens.map((s) => ({
        key: `screen-${s.plain}`,
        title: `Screen: ${s.plain}`,
        blocks: [{ block: 'items', items: model.items.filter((i) => i.screen === s.plain).map(card) }],
      })),
      requirementsSection(model, servedBy),
    ].filter(Boolean),
    aliases: new Map(),
  };
}

// ---- Workflows -------------------------------------------------------------

// What each kind of item is: its kind on the page, and in messages.
const WORKFLOW_WORDS = {
  starts: ['starts', 'when it starts'],
  'time-limit': ['time-limit', 'its time limit'],
  retries: ['retries', 'how often it is tried again'],
  'finished-by': ['finished-by', 'when it has to have finished'],
  service: ['service', 'a service it uses'],
  outside: ['outside-system', 'an outside system it uses'],
  file: ['file', 'a file it uses'],
  program: ['program', 'another program it starts'],
  setting: ['setting', 'a setting'],
  secret: ['secret', 'a secret'],
  step: ['step', 'a step'],
  answer: ['answer', 'an answer Claude may give'],
  limit: ['limit', 'a limit'],
  remembered: ['remembered', 'something it keeps for later runs'],
  ask: ['question', 'a question it asks'],
  tell: ['message', 'something it tells the person'],
  failure: ['failure', 'a way it can fail'],
};
const EFFECT_WORDS = {
  none: 'changes nothing',
  'tells-the-person': 'asks or tells the person something',
  'changes-records': 'changes records',
  'deletes-for-good': 'deletes something for good',
  'spends-money': 'spends money',
  'gives-access': 'gives someone access',
  'sends-to-others': 'sends something to someone else',
};
const MISSED_WORDS = { once: 'made up with one run, however many were missed. A start that was cut off is run once more', none: 'not made up. A start that was cut off has failed, unless it has a try left' };
const GOOD_FOR_WORDS = { always: 'The next one goes on with what was read', 'one-try': 'The next one starts over with fresh data' };

function workflowDoc(model) {
  const file = model.contract.replace(/^spec\//, '');
  const byName = new Map(model.items.map((i) => [i.name, i]));
  const servedBy = new Map();
  for (const i of model.items) {
    if (i.kind === 'answer' && !i.fields.serves) continue; // its step's, which is listed itself
    for (const m of i.markers) {
      if (!servedBy.has(m.reference)) servedBy.set(m.reference, []);
      servedBy.get(m.reference).push({ id: i.name, partly: m.partly });
    }
  }
  const linkTo = (reference) => (byName.has(within(reference)) ? ref(within(reference)) : `\`${reference.replace(/^contracts\./, '')}\``);
  const links = (list) => (list ?? []).map((r) => linkTo(r.reference));
  const field = (label, value) => (value && (!Array.isArray(value) || value.length) ? { label, value } : null);
  const prose = (label, text) => field(label, text && asProse(text));

  // what both an item's card and its choice say
  const BODY = {
    starts: (f) => `Starts at ${(f.schedule ?? []).map((s) => `\`${s}\``).join(' and ')}, ${f['time-zone']} time.`,
    'time-limit': (f) => `A run is stopped after ${f['at-most']}, with everything it started, and counts as failed.`,
    retries: (f) => `A run that fails is tried again, up to ${plural(f.times, 'time')}, ${f.after} after it ended.`,
    'finished-by': (f) => `The person is told when no run has finished within ${f.within} of a start, even if the computer is off.`,
    limit: (f) => `At most ${f['at-most']} in one try: ${asProse(f.counts ?? '')} A run about to go over stops before changing anything more, and the person is told.`,
    failure: (f) => `${asProse(f.when ?? '')} The run ends with exit code ${f['exit-code']}.`,
  };
  const said = (i) => {
    const f = i.fields;
    const c = f.claude;
    return {
      body: BODY[i.kind]?.(f) ?? asProse(f.does ?? f.means ?? f.question ?? f.what ?? ''),
      fields: [
        i.kind === 'starts' && field('Missed starts', MISSED_WORDS[f.missed] ?? f.missed),
        i.kind === 'starts' && field('Too late to begin', f['begins-within'] && `${f['begins-within']} after a start was due. No run for it begins after that, a further try included`),
        i.kind === 'starts' && field('After a try that didn’t finish', GOOD_FOR_WORDS[f['input-good-for']] ?? (f['input-good-for'] && `The next one goes on with what was read less than ${f['input-good-for']} ago. Past that, it starts over with fresh data`)),
        i.kind === 'step' && prose('When', f.when),
        i.kind === 'tell' && prose('When', f.when),
        field('Signs in as', f.role && `\`${f.role}\``),
        field('May use', links(f.operations)),
        field('Access', f.access),
        prose('Is sent', f.sends),
        prose('Its limits', f.limits),
        prose('Also gets', f['extra-access']),
        ['service', 'outside', 'file', 'program', 'setting'].includes(i.kind) && field(i.kind === 'program' ? 'Others can have written what it gives back' : 'Others can write what is in it', i.kind === 'outside' ? 'yes: someone else runs it' : { true: 'yes', false: 'no, only the person can' }[f['others-can-write']] ?? 'not said, so yes'),
        prose('Default', f.default),
        field('Where', links(f.at ?? f.where)),
        field('For', links(f.for)),
        f['acts-on'] && field('Acts on', f['acts-on'].length ? links(f['acts-on']) : 'nothing Claude answered'),
        f['builds-on'] && field('Uses what these steps found', f['builds-on'].length ? links(f['builds-on']) : 'none'),
        field('Uses', links(f.uses)),
        field('Calls', links(f.calls)),
        c && prose('Claude judges', c.judges),
        c && field('Claude runs at', links(c.through)),
        c && field('Claude is given', (c.given ?? []).map((g) => `${asProse(g.what ?? '')} From ${links(g.from).join(' and ')}`)),
        c && field('Text from outside', { true: 'yes: someone else can have written what Claude reads', false: 'no' }[c['reads-outside-text']] ?? 'not said'),
        prose('Then', f.then),
        field('Can lead to', f.effects?.map((e) => EFFECT_WORDS[e])),
        prose('Claude approves alone', f.approves),
        field('Only after', links(f['only-after'])),
        prose('Changes', f.changes),
        f.repeat && prose(f.repeat.is === 'accepted' ? 'Running it again isn\u2019t the same' : 'Safe to run again', f.repeat.because),
        field('If it fails', (f.fails ?? []).map((x) => `${x.error === 'otherwise' ? 'Otherwise' : `\`${x.error}\``}: ${asProse(x.does ?? '')} ${x.run === 'carries-on' ? 'The run carries on.' : x.run === 'fails' ? 'The run fails.' : `The run fails as ${linkTo(x.run ?? '')}.`}`)),
        i.kind === 'limit' && field('Limits', links(f.of)),
        field('Kept in', links(f['kept-in'])),
        prose('Meanwhile', f.meanwhile),
        prose('Asked again', f.again),
        field('Serves', (f.serves ?? []).map((m) => `${ref(m.reference)}${m.partly ? ', partly' : ''}`)),
      ].filter(Boolean),
    };
  };

  const card = (i) => {
    const [kind, what] = WORKFLOW_WORDS[i.kind];
    const short = i.name.replace(/^workflow\./, '');
    return {
      id: i.name,
      kind,
      what,
      title: i.plain,
      code: true,
      tags: [{ text: kind.replaceAll('-', ' ') }, i.fields.claude && { text: 'asks Claude' }, i.fields.approves && { text: 'approves alone', tone: 'warn' }, i.fields['extra-access'] && { text: 'more access than it uses', tone: 'warn' }, ...originTag(model, i.name), !i.markers.length && !SUPPORTING.includes(i.kind) && { text: 'serves nothing', tone: 'warn' }].filter(Boolean),
      where: `${file}:${i.line}`,
      ...said(i),
      target: { on: i.name },
      refs: short.includes('.') ? [short] : [],
    };
  };

  const choices = [...model.provenance.entries()]
    .filter(([, p]) => PROVISIONAL.has(p.origin))
    .map(([key, p]) => {
      const item = byName.get(key);
      const { body, fields } = item ? said(item) : { body: '', fields: [] };
      return choiceWording(p, {
        id: `choice:${key}`,
        kind: 'provisional',
        what: 'a provisional choice',
        title: key.replace(/^workflow\./, ''),
        code: true,
        tags: choiceTags(p),
        where: item ? `${file}:${item.line}` : null,
        body: item ? `${ref(key)}${body ? `: ${body}` : ''}` : `\`${key}\`, which is not on this page.`,
        fields: choiceFields(p, fields),
        target: { note: key, of: key },
      });
    });

  const section = (key, title, kinds, text) => {
    const items = model.items.filter((i) => kinds.includes(i.kind));
    return items.length ? { key, title, count: items.length, ...(text ? { text } : {}), blocks: [{ block: 'items', items: items.map(card) }] } : null;
  };
  const steps = model.items.filter((i) => i.kind === 'step');
  const claude = steps.filter((i) => i.fields.claude).length;
  const slices = model.slices.map((s) => `\`${s.name}\``).join(', ');
  return {
    title: model.name,
    kicker: 'Workflow contract',
    kindIcon: 'workflow',
    status: model.draft ? { text: 'Draft', draft: true } : { text: 'Approved' },
    summary: `${plural(steps.length, 'step')}${claude ? `, ${claude} of them judged by Claude` : ''}, run with nobody there, serving ${plural(servedBy.size, 'requirement')}${slices ? ` from ${slices}` : ''}.`,
    summaryLive: tickFirst(choices),
    counts: `${model.contract}${model.provenance.size ? '' : ' · no provenance record'}`,
    sections: [
      choicesSection(choices, 'The spec agent made these choices itself, or built them on something you said: times, limits and behaviour that no requirement states.'),
      model.description && { key: 'about', title: 'What the workflow is for', blocks: [{ block: 'prose', text: asProse(model.description) }] },
      section('runs', 'When it runs', ['starts', 'time-limit', 'retries', 'finished-by'], 'A start that falls due while it still runs is skipped.'),
      ...steps.map((s) => ({
        key: `step-${s.plain}`,
        title: `Step: ${s.plain}`,
        ...(s.fields.claude ? { text: 'Claude picks one of the answers below. Any other answer changes nothing.' } : {}),
        blocks: [{ block: 'items', items: model.items.filter((i) => i === s || i.step === s.plain).map(card) }],
      })),
      section('limits', 'The most one run may change', ['limit']),
      section('asks', 'What it asks', ['ask']),
      section('tells', 'What it tells', ['tell']),
      section('remembers', 'What it keeps for later runs', ['remembered']),
      section('needs', 'What it may reach', ['service', 'outside', 'file', 'program', 'setting', 'secret'], 'Everything it is given access to, and nothing else.'),
      section('failures', 'Ways it can fail', ['failure'], 'A failure message gives the workflow, the time and one of these names. A run can also end as failed, over the limit, out of time, interrupted, not finished or not run.'),
      requirementsSection(model, servedBy),
    ].filter(Boolean),
    aliases: new Map(),
  };
}

// ---- Findings ------------------------------------------------------------
// spec-reviewer's findings (review/findings.yaml): a section of their own,
// first, which the reviewer approves as a list after dismissing what isn't a
// problem, in groups by what each is about; and on each item a finding breaks, a tag and a link to it.

const KIND_TEXT = { code: 'code', spec: 'contract', plan: 'plan' };
// what the kind tag on a finding means (spec-reviewer's docs/findings-format.md)
const KIND_WHY = {
  code: { title: 'About the code', text: 'The code doesn\u2019t do what the contract says. The fix goes to the build.' },
  spec: { title: 'About the contract', text: 'The contract itself is what\u2019s wrong. The fix goes to the contract.' },
  plan: { title: 'About the plan', text: 'A requirement in the plan is what\u2019s wrong. The fix goes to the plan.' },
};
// the groups, in order: what each is about, and where an agreed finding goes
const GROUPS = [
  ['spec', () => 'The contract itself is wrong or unclear. The spec agent fixes the agreed ones in it. If a fix settles something you haven\u2019t decided, it comes back to you as a choice to tick.'],
  ['code', () => 'The code doesn\u2019t do what the contract says. The agreed ones go back to the build, and the contract stays as it is.'],
  ['plan', (solutions) => `A requirement in ${solutions.length ? `the plan${solutions.length === 1 ? '' : 's'} for ${solutions.map((s) => `\`${s}\``).join(' and ')}` : 'the plan'} is the problem. The agreed ones go to its planner, and the change to the plan comes back to you separately.`],
];
// in the rating's place, on a finding without one that counts
const UNRATED = { text: 'Not rated', why: { title: 'No attention rating', text: 'The attention rater hasn\u2019t rated this finding as it is worded now, so nothing says whether it needs you. Nothing is done on it until it\u2019s rated or you agree with it.' } };
const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };
const LEVEL_RANK = { review: 0, maybe: 2, skip: 3 }; // an unrated one waits too, so it comes after those rated Look
const rankOf = (f) => LEVEL_RANK[f.level] ?? 1;

function findingItem(model, f, holders) {
  const refTo = model.items?.some((i) => i.name === holders.get(f.breaks)) || /\s/.test(f.breaks ?? '') ? keyRef : ref;
  const told = f.breaks ? model.provenance.get(f.breaks) : null;
  const cited = f.cites.filter((c) => c.text != null);
  const what = `a ${KIND_TEXT[f.kind]} finding`;
  return {
    id: `finding:${f.id}`,
    kind: 'finding',
    what,
    title: f.id,
    severity: f.severity, // only a low one can be logged and left as it is
    code: true,
    tags: [{ icon: 'finding', text: KIND_TEXT[f.kind], why: KIND_WHY[f.kind], group: true }, !f.level && UNRATED].filter(Boolean),
    body: f.text,
    // what a verdict, a decision or an outcome on it is made on (review-viewer's finding-records.mjs): everything the
    // card shows of the finding itself, so one changed in a later run, if only its suggested fix, is put to the reviewer
    // again. Not the cited lines' text, which a fix changes, nor "You said", which is the item's record, not the finding's
    wording: [what, f.text, `severity: ${f.severity}`, `breaks: ${f.breaks ?? ''}`, `solution: ${f.solution ?? ''}`, ...f.cites.map((c) => `cite: ${c.cite}`), `suggest: ${f.suggest ?? ''}`],
    run: model.findings.run, // an outcome is of the run it was written for (review-viewer's finding-records.mjs)
    fields: [
      f.breaks && { label: 'Affects', value: holders.get(f.breaks) && holders.get(f.breaks) !== f.breaks ? `\`${f.breaks}\`, in ${refTo(holders.get(f.breaks))}` : refTo(f.breaks) },
      told?.origin === 'told' && told.quote && { label: 'You said', value: `${oneLine(told.quote)}${told.date ? ` (${told.date})` : ''}` },
      { label: 'Severity', value: `${f.severity}, as spec-reviewer judges the harm if it\u2019s left` },
      f.solution && { label: 'Solution', value: `\`${f.solution}\`` },
      { label: 'Evidence', value: f.cites.map((c) => `\`${c.cite}\`${c.problem ? `: ${c.problem}` : ''}`), compare: f.cites.map((c) => c.cite).join('\n') },
      f.suggest && { label: 'Suggested fix', value: oneLine(f.suggest) },
    ].filter(Boolean),
    codeCompare: '', // code isn't part of a past state of the contract, so it never counts as a change
    codeText: cited.map((c) => `${c.cite}\n${c.text}`).join('\n\n') || null,
    codeLabel: cited.length === 1 ? 'The cited lines' : 'The cited lines, by citation',
    codeOpen: true,
    target: { finding: f.id },
  };
}

function findingsSection(model, holders) {
  const r = model.findings;
  if (!r) return null;
  const list = [...r.findings].sort((a, b) => rankOf(a) - rankOf(b) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const unchecked = r.notChecked.filter((n) => !n.owed || n.refused);
  const owed = [...r.notChecked.filter((n) => !n.refused).map((n) => n.owed).filter(Boolean), ...r.owedBefore];
  const when = [r.mode === 'code' ? 'the code against the contract' : r.mode === 'spec' ? 'the contract against its slices' : null, r.commit ? `at \`${r.commit}\`${r.dirty ? ' with uncommitted changes' : ''}` : null, r.date].filter(Boolean).join(', ');
  return {
    key: 'findings',
    title: 'Findings',
    count: list.length,
    accepts: ['verdict', 'comment'],
    broken: r.broken,
    text: `${(r.broken.length
      ? `spec-reviewer\u2019s findings can\u2019t all be read, so nothing here goes ahead on its rating until they are put right: ${r.broken.join('; ')}.`
      : list.length
      ? `spec-reviewer checked ${when || 'this component'}. Each finding is agreed unless you dismiss it: dismiss the ones that aren't problems, then tick List approved. ${list.some((f) => f.level) ? 'Those rated Skip or Maybe go ahead without waiting for that. ' : ''}A comment on a finding gets an answer before anything else is done there.`
      : `spec-reviewer checked ${when || 'this component'} and found nothing.`)}${r.broken.length || !unchecked.length ? '' : ` It isn\u2019t finished: it couldn\u2019t check ${unchecked.map((n) => `${n.what} (${n.why})`).join('; ')}.`}${owed.length ? ` Still to be checked later: ${owed.map(inWords).join('; ')}.` : ''}`,
    blocks: GROUPS.map(([kind, text]) => [kind, text, list.filter((f) => f.kind === kind)]).filter(([, , fs]) => fs.length).map(([kind, text, fs]) => ({
      block: 'items', group: 'level', noun: 'findings', title: KIND_WHY[kind].title, text: text([...new Set(fs.map((f) => f.solution).filter(Boolean))]),
      items: fs.map((f) => findingItem(model, f, holders)),
    })),
  };
}

// A tag and a link on each item a finding breaks: the item itself, or else
// the nearest item on the page that holds it (a transition's lifecycle).
function markBroken(doc, model) {
  const onPage = new Map();
  for (const s of doc.sections) for (const b of s.blocks ?? []) for (const item of b.items ?? []) {
    if (item.kind !== 'finding' && item.kind !== 'provisional' && !onPage.has(item.id)) onPage.set(item.id, item);
  }
  const holder = (r) => {
    for (let parts = String(r).split('.'); parts.length; parts.pop()) {
      const hit = onPage.get(parts.join('.'));
      if (hit) return hit;
    }
    return null;
  };
  const by = new Map();
  const holders = new Map(); // breaks -> the id of the item on the page that holds it
  for (const f of model.findings?.findings ?? []) {
    const item = f.breaks ? holder(f.breaks) : null;
    if (!item) continue;
    holders.set(f.breaks, item.id); // where the reviewer reads it
    if (!by.has(item)) by.set(item, []);
    by.get(item).push(f);
  }
  for (const [item, fs] of by) {
    item.tags = [...(item.tags ?? []), { text: fs.length === 1 ? 'a finding' : `${fs.length} findings`, tone: 'warn' }];
    item.fields = [...(item.fields ?? []), { label: fs.length === 1 ? 'Finding' : 'Findings', value: fs.map((f) => ref(`finding:${f.id}`)) }];
  }
  return holders;
}

const DOCS = { library: libraryDoc, service: serviceDoc, script: markdownDoc, skill: markdownDoc, ui: uiDoc, workflow: workflowDoc };

// What the component is for, first on the page: the plan's own sentence for
// it, from the slice, so that nothing in the contract repeats it. Solutions
// that say it differently each have their line. With none, the first
// paragraph of what the contract says of itself.
function purposeOf(model) {
  const said = new Map(); // purpose -> the slices that have it
  for (const s of model.slices) {
    const purpose = oneLine(s.purpose).replace(/([^.!?])$/, '$1.');
    if (purpose) said.set(purpose, [...(said.get(purpose) ?? []), `\`${s.name}\``]);
  }
  if (said.size === 1) return asProse([...said.keys()][0]);
  if (said.size) return [...said].map(([purpose, names]) => `For ${names.join(' and ')}: ${asProse(purpose)}`).join('\n\n');
  const own = String(model.intro ?? model.description ?? '').trim().split(/\n\s*\n/)[0];
  return own ? asProse(oneLine(own)) : null;
}

export function contractDoc(model) {
  const doc = { ...DOCS[model.kind](model), purpose: purposeOf(model) };
  if (!model.findings) return doc;
  const holders = markBroken(doc, model);
  const section = findingsSection(model, holders);
  // how many findings are still open is the header's live count; the findings section comes first
  doc.sections = [section, ...doc.sections];
  return doc;
}
