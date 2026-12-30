// Which formats a label takes. graphql-command-runner tests the same ones.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labelFormatProblem } from '../label-format.mjs';

test('a format that can be read and goes with the type is taken', () => {
  for (const [of, ...formats] of [
    ['date-time', ' date, short', 'date,full', '\n  time ,  medium ', ' time, ::jmm', ' date, ::yMMMdjmmz', ' date, ::yMMM'],
    ['date', ' date, long', ' date, :: EEEEdMMMM'],
    ['whole-number', ' number, integer', ' number, ::group-off'],
    ['decimal', ' number, percent', ' number, ::.00', ' number, ::currency/CAD  .00', ' number, ::compact-short'],
  ]) for (const format of formats) assert.equal(labelFormatProblem(format, of), null, `${of}:${format}`);
});

test('any other is refused', () => {
  for (const [of, ...formats] of [
    ['date-time', '', 'date', 'date,', 'date, ::', 'date, tiny', 'date, constructor', 'day, short', 'constructor, short', 'date, ::foo', 'date, ::yMMMx', 'date, ::MMMMMMM', 'date, ::ddd', 'date, ::yMy', 'date, ::yw', 'date, ::y-M', "date, ::y'x'", 'date, ::G', 'time, ::jhmm', 'time, ::z', 'date, short, long', 'date, yMMM', 'number, ::.00'],
    ['date', 'time, short', 'date, ::yMMMdjmm', 'date, ::yz'],
    ['whole-number', 'date, short'],
    ['decimal', 'number', 'number, short', 'number, ::foo', 'number, ::.00 foo', 'number, ::currency/X', 'number, ::unit/zzz', 'number, ::scale/abc', 'number, ::scale/100 .00', 'number, ::integer-width/+000'],
    ['short-text', 'date, short', 'number, integer'],
    ['yes-no', 'number, integer'],
    ['scalars.kind', 'date, short'],
    ['entities.room', 'date, short'],
    [undefined, 'date, short'],
  ]) for (const format of formats) assert.equal(typeof labelFormatProblem(format, of), 'string', `${of}: ${format}`);
});
