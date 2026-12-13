import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { apiGet } from '../api-client.js';

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

test('apiGet returns JSON from the configured API base', async () => {
  globalThis.window = { METRIX_API_BASE_URL: 'http://localhost:4000/' };
  globalThis.fetch = async (url) => {
    assert.equal(url, 'http://localhost:4000/api/status');
    return new Response(JSON.stringify({ mode: 'local' }), { status: 200 });
  };

  assert.deepEqual(await apiGet('/api/status'), { mode: 'local' });
});

test('apiGet hides raw server details on HTTP failures', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'secret database detail' }), { status: 503 });

  await assert.rejects(apiGet('/api/status'), (error) => {
    assert.equal(error.status, 503);
    assert.match(error.message, /источник данных временно недоступен/i);
    assert.doesNotMatch(error.message, /secret database detail/i);
    return true;
  });
});

test('apiGet reports a friendly message when the API cannot be reached', async () => {
  globalThis.fetch = async () => { throw new TypeError('socket secret'); };

  await assert.rejects(apiGet('/api/status'), (error) => {
    assert.match(error.message, /не удалось подключиться к серверу/i);
    assert.doesNotMatch(error.message, /socket secret/i);
    return true;
  });
});
