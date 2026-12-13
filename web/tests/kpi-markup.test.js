import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('positive KPI sign is an inline element so it matches the amount size', () => {
  assert.match(
    html,
    /<p class="kpi-value positive"><span class="kpi-positive-sign" aria-hidden="true">\+<\/span><span id="new-potential">/,
  );
});
