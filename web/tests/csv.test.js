import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeCsv } from '../csv.js';

test('CSV keeps UTF-8 BOM and semicolon-separated headers', () => {
  assert.equal(serializeCsv([['ID', 'Имя'], ['R01', 'Айгерим']]), '\ufeffID;Имя\r\nR01;Айгерим');
});

test('CSV escapes delimiters, quotes, and line breaks', () => {
  assert.equal(serializeCsv([['A;B', 'say "yes"', 'two\nlines']]), '\ufeff"A;B";"say ""yes""";"two\nlines"');
});
