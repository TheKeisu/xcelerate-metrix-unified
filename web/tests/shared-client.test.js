import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const realtime = readFileSync(new URL('../realtime.js', import.meta.url), 'utf8');

test('Realtime reuses the shared Supabase client', () => {
  assert.match(realtime, /import \{ client, config \} from ['"]\.\/supabase-client\.js['"]/);
  assert.doesNotMatch(realtime, /createClient/);
});
