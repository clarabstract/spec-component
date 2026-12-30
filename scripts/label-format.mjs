// How a label says that a value is written: the end of an argument in
// ICU message syntax, as in {properties.joined-at, date, ::yMMM}.
// FormatJS reads that syntax. It skips what it doesn't know without a
// word, so this refuses that first. graphql-command-runner has the same
// rules in src/label-format.ts; a change here is a change there.
import { IntlMessageFormat } from 'intl-messageformat';

const NAMED_STYLES = {
  date: ['short', 'medium', 'long', 'full'],
  time: ['short', 'medium', 'long', 'full'],
  number: ['integer', 'percent'],
};

// What each built-in type can be written as. Any other takes no format.
const FORMATS_OF = {
  'date-time': ['date', 'time'],
  date: ['date'],
  'whole-number': ['number'],
  decimal: ['number'],
};

// The letters of a pattern for a date or time, with how many times each
// can be written. Each has one run at most.
const LETTERS = new Map([['y', 4], ['M', 5], ['d', 2], ['E', 5], ['j', 2], ['h', 2], ['H', 2], ['m', 2], ['s', 2], ['z', 4]]);
const DATE_LETTERS = 'yMdE';

// What a pattern sets, as options of Intl, or null when FormatJS or
// Intl can't read it.
function optionsOf(type, pattern) {
  try {
    const message = new IntlMessageFormat(`{v, ${type}, ::${pattern}}`, 'en');
    message.format({ v: type === 'number' ? 1 : new Date(0) });
    const ast = message.getAst();
    const options = ast.length === 1 ? ast[0].style?.parsedOptions : null;
    return options && Object.values(options).every((value) => value !== undefined && !Number.isNaN(value)) ? options : null;
  } catch {
    return null;
  }
}

function patternProblem(type, pattern, of) {
  const unknown = `the pattern ::${pattern} can't be read`;
  if (type === 'number') {
    // Each word by itself has to set something: one that is skipped sets nothing.
    // A scale would lose digits of a decimal sent as text.
    const known = pattern.split(/\s+/).every(
      (word) => !word.startsWith('scale/') && /^[\w.,/+*#@!?-]+$/.test(word) && Object.keys(optionsOf(type, word) ?? {}).length > 0,
    );
    return known && optionsOf(type, pattern) ? null : unknown;
  }
  const runs = pattern.match(/([A-Za-z])\1*|[^A-Za-z]/g) ?? [];
  const letters = runs.map((run) => run[0]);
  if (
    new Set(letters).size < letters.length ||
    runs.some((run) => run.length > (LETTERS.get(run[0]) ?? 0)) ||
    letters.filter((letter) => 'jhH'.includes(letter)).length > 1 ||
    !optionsOf(type, pattern)
  ) return unknown;
  if (letters.every((letter) => letter === 'z')) return `the pattern ::${pattern} shows no part of a date or time`;
  if (of === 'date' && letters.some((letter) => !DATE_LETTERS.includes(letter))) {
    return `the pattern ::${pattern} shows a time of day, and a date has none`;
  }
  return null;
}

/**
 * Why a property can't have the format `written` after it in a label, such
 * as `date, medium`, or null when it can. `of` is the property's type as the
 * spec has it.
 */
export function labelFormatProblem(written, of) {
  const [, type = '', given] = /^\s*([^\s,]*)\s*(?:,\s*(.*?)\s*)?$/s.exec(written) ?? [];
  if (!Object.hasOwn(NAMED_STYLES, type)) return "a format starts with date, time or number";
  if (!(Object.hasOwn(FORMATS_OF, of) && FORMATS_OF[of].includes(type))) return `a property of type ${of} can't be written as a ${type}`;
  const style = given?.replace(/\s+/g, ' ') ?? '';
  if (style.startsWith('::')) return patternProblem(type, style.slice(2).trim(), of);
  return NAMED_STYLES[type].includes(style)
    ? null
    : `a ${type} has the style ${NAMED_STYLES[type].join(', ')} or a pattern after ::`;
}
