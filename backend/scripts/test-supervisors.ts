// Проверки раздела «Супервайзеры»: CSV, авторизация, атомарность, повторяемость.
// Работает только в локальном режиме на копии данных: переменные Supabase обнуляются до загрузки модулей,
// состояние пишется во временную папку и удаляется в конце. Рабочая база не затрагивается.
// Запуск: npm run test:supervisors
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import type { AddressInfo } from 'node:net';

for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_KEY', 'WEB_ADMINS']) process.env[k] = '';
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-sv-test-'));
process.env.LOCAL_STATE_DIR = STATE_DIR;

const { MODE, repo } = await import('../src/supabase.js');
if (MODE !== 'local') throw new Error('Тест работает только в локальном режиме — остановлен, чтобы не менять рабочую базу.');
const { createApp } = await import('../src/server.js');
const { createWebAuth, hashPassword } = await import('../src/web-auth.js');
const { buildPreview } = await import('../src/supervisor-csv.js');

const PASSWORD = 'test-password-' + Math.random().toString(36).slice(2);
const auth = createWebAuth({ admins: `admin:${hashPassword(PASSWORD)}` });
const server = createApp({ webAuth: auth, internalToken: '' }).listen(0);
await new Promise((r) => server.once('listening', r));
const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

let cookie = '';
const H = (extra: Record<string, string> = {}) => ({ 'content-type': 'application/json', 'x-requested-with': 'metrix-web', ...(cookie ? { cookie } : {}), ...extra });
async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = H()) {
  const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, headers: res.headers };
}
const b64 = (s: string | Uint8Array) => Buffer.from(s).toString('base64');
const csv = (lines: string[]) => lines.join('\r\n') + '\r\n';
const HEADER = 'supervisor_id,supervisor_name,rep_id';
const snapshot = async () => JSON.stringify((await repo().reps()).map((r) => [r.rep_id, r.supervisor_id]));

const results: string[] = [];
const ok = (n: string) => results.push(`✔ ${n}`);

try {
  const base = await snapshot();

  // ---------- 1. Без входа изменения недоступны ----------
  for (const [m, u] of [['POST', '/api/admin/supervisors/import/preview'], ['POST', '/api/admin/supervisors/import/commit'], ['POST', '/api/admin/supervisors'], ['PATCH', '/api/admin/reps/R01'], ['PATCH', '/api/admin/supervisors/SV1']] as const) {
    const r = await call(m, u, { content_base64: b64('x'), supervisor_id: 'SV1', expected_supervisor_id: 'SV1' });
    assert.equal(r.status, 401, `${m} ${u} без входа должен дать 401`);
  }
  let r = await call('PATCH', '/api/admin/reps/R01', { supervisor_id: 'SV2', expected_supervisor_id: 'SV1', role: 'admin', tg_user_id: 1723421493 },
    H({ 'x-admin': 'true', authorization: 'Bearer admin' }));
  assert.equal(r.status, 401);
  assert.equal(await snapshot(), base);
  ok('Без входа все изменяющие маршруты → 401; поля role/tg_user_id и заголовки «я админ» не дают прав');

  // ---------- 2. Вход ----------
  r = await call('POST', '/api/admin/login', { login: 'admin', password: 'wrong' });
  assert.equal(r.status, 401);
  r = await call('POST', '/api/admin/login', { login: 'admin', password: PASSWORD }, { 'content-type': 'application/json' });
  assert.equal(r.status, 403, 'вход без X-Requested-With должен отклоняться');
  r = await call('POST', '/api/admin/login', { login: 'admin', password: PASSWORD });
  assert.equal(r.status, 200);
  const setCookie = r.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.ok(!JSON.stringify(r.json).includes(PASSWORD));
  cookie = setCookie.split(';')[0];
  assert.equal((await call('GET', '/api/admin/me')).json.login, 'admin');
  const noCsrf = await call('PATCH', '/api/admin/reps/R01', { supervisor_id: 'SV2', expected_supervisor_id: 'SV1' }, { 'content-type': 'application/json', cookie });
  assert.equal(noCsrf.status, 403);
  ok('Вход: неверный пароль 401; httpOnly + SameSite=Strict cookie; без X-Requested-With изменения → 403');

  // ---------- 3. Подбор пароля ограничен ----------
  const brute = createWebAuth({ admins: `admin:${hashPassword(PASSWORD)}` });
  const s2 = createApp({ webAuth: brute, internalToken: '' }).listen(0);
  await new Promise((res) => s2.once('listening', res));
  const b2 = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) {
    const x = await fetch(b2 + '/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'metrix-web' }, body: JSON.stringify({ login: 'admin', password: 'nope' + i }) });
    codes.push(x.status);
  }
  const lockedOk = await fetch(b2 + '/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'metrix-web' }, body: JSON.stringify({ login: 'admin', password: PASSWORD }) });
  s2.close();
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
  assert.equal(lockedOk.status, 429);
  ok('После 5 неверных паролей вход блокируется на 15 минут (429), даже с верным паролем');

  // ---------- 4. Проверка CSV (чистые функции) ----------
  const state = {
    supervisors: [1, 2, 3, 4, 5].map((n) => ({ supervisor_id: `SV${n}`, supervisor_name: `SV${n}`, status: 'active' as const })),
    reps: (await repo().reps()).map(({ rep_id, rep_name, supervisor_id }) => ({ rep_id, rep_name, supervisor_id })),
  };
  const enc = (s: string) => new TextEncoder().encode(s);
  let p = buildPreview(enc(csv([HEADER, 'SV6,Аружан,R01', 'SV6,Аружан,R02', 'SV7,Данияр,R03'])), 'ok.csv', state);
  assert.equal(p.errors.length, 0);
  assert.equal(p.can_commit, true);
  assert.deepEqual(p.supervisors.create.map((s) => s.supervisor_id), ['SV6', 'SV7']);
  assert.equal(p.reassign.length, 3);
  assert.equal(p.requires_reassign_confirmation, true);
  ok('Корректный файл: 2 новых супервайзера, 3 переназначения, нужна явная отметка подтверждения');

  const cases: [string, string[], RegExp, number][] = [
    ['пустые поля', [HEADER, ',Аружан,R01', 'SV6,,R02', 'SV6,Аружан,'], /не заполнен/, 3],
    ['неизвестный rep_id', [HEADER, 'SV6,Аружан,R99'], /R99 не найден/, 1],
    ['повтор строки', [HEADER, 'SV6,Аружан,R01', 'SV6,Аружан,R01'], /повтор строки 2/, 1],
    ['конфликт назначения', [HEADER, 'SV6,Аружан,R01', 'SV7,Данияр,R01'], /конфликт/, 2],
    ['разные имена у одного ID', [HEADER, 'SV6,Аружан,R01', 'SV6,Аружана,R02'], /не совпадает с «Аружан»/, 1],
    ['некорректный ID', [HEADER, 'sv6,Аружан,R01', 'SV06,Аружан,R02', 'S6,Аружан,R03'], /некорректный supervisor_id/, 3],
    ['некорректное имя', [HEADER, 'SV6,1,R01', 'SV7,12345,R02'], /имя/, 2],
    ['неверное число столбцов', [HEADER, 'SV6,Аружан'], /ожидается 3 столбца/, 1],
  ];
  for (const [name, lines, re, n] of cases) {
    const x = buildPreview(enc(csv(lines)), `${name}.csv`, state);
    assert.equal(x.can_commit, false, name);
    const hits = x.errors.filter((e) => re.test(e.reason));
    assert.ok(hits.length >= n, `${name}: ожидалось ${n} ошибок ${re}, получено ${JSON.stringify(x.errors)}`);
    assert.ok(hits.every((e) => typeof e.line === 'number' && e.line >= 2), `${name}: у ошибки должен быть номер строки`);
  }
  ok(`Ошибки с номером строки: ${cases.map((c) => c[0]).join(', ')}`);

  const cp1251 = Buffer.concat([Buffer.from(HEADER + '\r\nSV6,'), Buffer.from([0xc0, 0xf0, 0xf3, 0xe6, 0xe0, 0xed]), Buffer.from(',R01\r\n')]);
  p = buildPreview(cp1251, 'win1251.csv', state);
  assert.equal(p.can_commit, false);
  assert.ok(p.errors.some((e) => e.line === 2 && /UTF-8/.test(e.reason)));
  p = buildPreview(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('supervisor_id;supervisor_name;rep_id\r\nSV6;Аружан;R01\r\n')]), 'excel.csv', state);
  assert.equal(p.errors.length, 0);
  assert.equal(p.file.bom, true);
  assert.equal(p.file.delimiter, ';');
  p = buildPreview(Buffer.from([0xff, 0xfe, 0x73, 0x00]), 'utf16.csv', state);
  assert.match(p.errors[0].reason, /UTF-16/);
  p = buildPreview(enc('id,name,rep\r\nSV6,Аружан,R01\r\n'), 'bad-header.csv', state);
  assert.match(p.errors[0].reason, /заголовка|столбцов/);
  ok('Кодировка: Windows-1251 → ошибка в строке 2; UTF-8 с BOM и «;» поддерживаются; UTF-16 и чужой заголовок — понятные ошибки');

  // ---------- 5. Preview через API ничего не меняет ----------
  const good = csv([HEADER, 'SV6,Аружан,R01', 'SV6,Аружан,R02', 'SV7,Данияр,R03', 'SV1,Мадина,R04']);
  r = await call('POST', '/api/admin/supervisors/import/preview', { file_name: 'good.csv', content_base64: b64(good) });
  assert.equal(r.status, 200);
  assert.equal(r.json.can_commit, true);
  assert.equal(r.json.supervisors.rename[0].to_name, 'Мадина');
  assert.match(r.json.results_csv, /line,supervisor_id/);
  const hash = r.json.plan_hash;
  assert.equal(await snapshot(), base);
  assert.equal((await call('GET', '/api/admin/supervisors/changes')).json.length, 0);
  ok('Preview через API: план и CSV результатов, база и журнал не изменились');

  // ---------- 6. Commit: подтверждение, хэш, атомарность ----------
  r = await call('POST', '/api/admin/supervisors/import/commit', { file_name: 'good.csv', content_base64: b64(good), plan_hash: hash });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /подтвердите/);
  r = await call('POST', '/api/admin/supervisors/import/commit', { file_name: 'good.csv', content_base64: b64(good), plan_hash: 'other', confirm_reassign: true });
  assert.equal(r.status, 409);
  const bad = csv([HEADER, 'SV6,Аружан,R01', 'SV6,Аружан,R99']);
  r = await call('POST', '/api/admin/supervisors/import/commit', { file_name: 'bad.csv', content_base64: b64(bad), plan_hash: hash, confirm_reassign: true });
  assert.equal(r.status, 422);
  assert.equal(await snapshot(), base);
  ok('Commit без подтверждения переназначений → 400, с чужим хэшем → 409, файл с ошибкой → 422; база не изменилась');

  // сбой записи на середине: ничего не применяется
  const tmpPath = path.join(STATE_DIR, `supervisors.json.${process.pid}.tmp`);
  fs.mkdirSync(tmpPath, { recursive: true }); // запись файла состояния упадёт
  r = await call('POST', '/api/admin/supervisors/import/commit', { file_name: 'good.csv', content_base64: b64(good), plan_hash: hash, confirm_reassign: true });
  assert.equal(r.status, 500);
  assert.equal(await snapshot(), base);
  assert.equal((await call('GET', '/api/supervisors')).json.supervisors.length, 5);
  fs.rmSync(tmpPath, { recursive: true });
  ok('Сбой при сохранении → ни один представитель не переназначен, супервайзеры не созданы');

  r = await call('POST', '/api/admin/supervisors/import/commit', { file_name: 'good.csv', content_base64: b64(good), plan_hash: hash, confirm_reassign: true });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual(
    [r.json.result.supervisors_created, r.json.result.supervisors_updated, r.json.result.reps_reassigned, r.json.result.rows_unchanged],
    [2, 1, 3, 1],
  );
  const reps = new Map((await repo().reps()).map((x) => [x.rep_id, x.supervisor_id]));
  assert.equal(reps.get('R01'), 'SV6');
  assert.equal(reps.get('R03'), 'SV7');
  assert.equal(reps.get('R04'), 'SV1');
  ok('Импорт применён: создано 2, переименован 1 (SV1 → «Мадина»), переназначено 3, без изменений 1 (R04 уже у SV1)');

  // повтор того же файла
  r = await call('POST', '/api/admin/supervisors/import/preview', { file_name: 'good.csv', content_base64: b64(good) });
  assert.equal(r.json.has_changes, false);
  assert.equal(r.json.unchanged_rows, 4);
  const after = await snapshot();
  r = await call('POST', '/api/admin/supervisors/import/commit', { file_name: 'good.csv', content_base64: b64(good), plan_hash: r.json.plan_hash });
  assert.equal(r.status, 201);
  assert.equal(r.json.result.reps_reassigned, 0);
  assert.equal(r.json.result.supervisors_created, 0);
  assert.equal(await snapshot(), after);
  const list = (await call('GET', '/api/supervisors')).json;
  assert.equal(list.supervisors.length, 7);
  assert.ok(list.updated_at);
  ok('Повторная загрузка того же файла: 0 изменений, дубликатов нет (7 супервайзеров)');

  // ---------- 7. Журнал и история ----------
  const log = (await call('GET', '/api/admin/supervisors/changes')).json;
  assert.equal(log.length, 2);
  assert.equal(log[1].changed_by, 'admin');
  assert.equal(log[1].file_name, 'good.csv');
  assert.equal(log[1].reps_reassigned, 3);
  assert.ok(!JSON.stringify(log).includes(PASSWORD));
  const hist = (await call('GET', '/api/admin/supervisors/SV1/history')).json;
  assert.ok(hist.some((h: any) => h.rep_id === 'R01' && h.from_supervisor_id === 'SV1' && h.to_supervisor_id === 'SV6'));
  ok('Журнал: кто, когда, файл, сколько; история хранит прежние закрепления (SV1 → SV6)');

  // ---------- 8. Сводка команды учитывает изменения ----------
  const sv6 = (await call('GET', '/api/supervisors/SV6')).json;
  assert.deepEqual(sv6.reps.map((x: any) => x.rep_id), ['R01', 'R02']);
  assert.equal(sv6.supervisor.supervisor_name, 'Аружан');
  assert.ok(sv6.supervisor.reps.every((x: any) => typeof x.outlets_count === 'number'));
  const sv1 = (await call('GET', '/api/supervisors/SV1')).json;
  assert.ok(!sv1.reps.some((x: any) => ['R01', 'R02', 'R03'].includes(x.rep_id)));
  ok('Сводка /api/supervisors/SV6 и SV1 отражает переназначения');

  // ---------- 9. Ручное добавление ----------
  r = await call('POST', '/api/admin/supervisors', { supervisor_id: 'SV8', supervisor_name: 'Ерасыл', rep_ids: ['R05'], dry_run: true });
  assert.equal(r.status, 422);
  assert.match(r.json.errors[0].reason, /уже закреплён за активным SV1/);
  r = await call('POST', '/api/admin/supervisors', { supervisor_id: 'SV6', supervisor_name: 'Дубль', rep_ids: [] });
  assert.equal(r.status, 422);
  r = await call('POST', '/api/admin/supervisors', { supervisor_id: 'SV8', supervisor_name: 'Ерасыл', rep_ids: [], dry_run: true });
  assert.equal(r.status, 200);
  assert.equal((await call('GET', '/api/supervisors')).json.supervisors.length, 7);
  r = await call('POST', '/api/admin/supervisors', { supervisor_id: 'SV8', supervisor_name: 'Ерасыл', rep_ids: [] });
  assert.equal(r.status, 201);
  ok('Ручное добавление: занятый ТП и существующий ID → 422 без сохранения; dry_run не пишет; создание SV8');

  // ---------- 10. Переназначение и архив ----------
  r = await call('PATCH', '/api/admin/reps/R02', { supervisor_id: 'SV8', expected_supervisor_id: 'SV1' });
  assert.equal(r.status, 409);
  r = await call('PATCH', '/api/admin/reps/R02', { supervisor_id: 'SV8', expected_supervisor_id: 'SV6' });
  assert.equal(r.status, 200);
  assert.equal(r.json.changed, true);
  r = await call('PATCH', '/api/admin/supervisors/SV8', { status: 'archived' });
  assert.equal(r.status, 409);
  r = await call('PATCH', '/api/admin/reps/R02', { supervisor_id: 'SV6', expected_supervisor_id: 'SV8' });
  r = await call('PATCH', '/api/admin/supervisors/SV8', { status: 'archived' });
  assert.equal(r.status, 200);
  r = await call('PATCH', '/api/admin/reps/R02', { supervisor_id: 'SV8', expected_supervisor_id: 'SV6' });
  assert.equal(r.status, 409);
  const free = (await call('GET', '/api/admin/supervisors/free-reps')).json;
  assert.deepEqual(free, []);
  ok('Переназначение с проверкой исходного SV (409 при расхождении); архивировать можно только без ТП; в архивного назначить нельзя');

  // ---------- 11. Состояние переживает перезапуск ----------
  const saved = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'supervisors.json'), 'utf-8'));
  assert.equal(saved.assignments.R01, 'SV6');
  assert.equal(saved.supervisors.find((s: any) => s.supervisor_id === 'SV8').status, 'archived');
  ok('Локальный режим сохраняет справочник, закрепления и журнал в backend/.local');

  // ---------- 12. Раздача сайта не открывает служебные файлы ----------
  for (const u of ['/.env', '/backend/.env', '/web/.env.local', '/generate-config.js', '/package.json', '/supabase-config.example.js', '/../backend/.env']) {
    const x = await fetch(BASE + u);
    assert.notEqual(x.status, 200, `${u} не должен отдаваться`);
  }
  const index = await fetch(BASE + '/');
  assert.equal(index.status, 200);
  assert.match(await index.text(), /metrix/);
  ok('Сайт раздаётся с того же адреса; .env, package.json и служебные скрипты недоступны');

  // ---------- 13. Выход ----------
  await call('POST', '/api/admin/logout', {});
  r = await call('POST', '/api/admin/supervisors', { supervisor_id: 'SV9', supervisor_name: 'Тест', rep_ids: [] });
  assert.equal(r.status, 401);
  ok('После выхода сессия недействительна (401)');

  console.log(results.join('\n'));
  console.log(`\nИтого: ${results.length} проверок пройдено.`);
} finally {
  server.close();
  fs.rmSync(STATE_DIR, { recursive: true, force: true });
}
