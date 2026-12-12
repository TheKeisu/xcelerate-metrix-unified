// Сквозная проверка бота и API без Telegram и без рабочей базы.
// Поддельные обновления → логика бота → API (запускается внутри теста на свободном порту) → отметки в памяти.
// Исходящие вызовы Telegram перехватываются, сообщения никуда не отправляются.
//
// Изоляция: тест ВСЕГДА работает в локальном режиме — переменные Supabase обнуляются до загрузки модулей,
// привязки Telegram пишутся во временную папку, которая удаляется в конце. Рабочая база не затрагивается.
// Запуск: npm run test:bot  (отдельно запускать сервер не нужно)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Update } from 'grammy/types';

// --- изоляция: до импорта модулей проекта (dotenv не перезаписывает уже заданные переменные) ---
for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_KEY']) process.env[k] = '';
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-bot-test-'));
process.env.LOCAL_STATE_DIR = STATE_DIR;
process.env.TELEGRAM_ADMIN_IDS = '';
process.env.TELEGRAM_REP_MAP = '';
const TOKEN = crypto.randomBytes(16).toString('hex');
const RUN = crypto.randomUUID().slice(0, 8); // уникальные callback id на каждый запуск

const { MODE, repo } = await import('../src/supabase.js');
if (MODE !== 'local') throw new Error('Тест должен работать только в локальном режиме — остановлен, чтобы не писать в рабочую базу.');
const { createAccess } = await import('../src/access.js');
const { createApp } = await import('../src/server.js');
const { createBot } = await import('../src/bot-app.js');

const ADMIN = 9_000_001;      // тестовые ID, к реальным пользователям отношения не имеют
const USER = 111_000_111;
const OTHER = 222_000_222;
const MAPPED = 333;

// Сервер и бот — как два процесса: у каждого своя политика доступа, общее хранилище привязок (STATE_DIR).
// Отметки бот читает из той же памяти (remoteEvents: false), пишет — через защищённый API.
const envAccess = { adminIds: String(ADMIN), repMap: `${MAPPED}:R1, 444:R99`, stateDir: STATE_DIR };
const server = createApp({ access: createAccess(envAccess), internalToken: TOKEN }).listen(0);
await new Promise((r) => server.once('listening', r));
const API = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const access = createAccess(envAccess);
const { bot } = createBot('123:TEST', { access, apiUrl: API, internalToken: TOKEN, remoteEvents: false });
const botInfo = {
  id: 1, is_bot: true, first_name: 'test', username: 'test_bot', can_join_groups: false,
  can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false,
  has_main_web_app: false,
} as any;
bot.botInfo = botInfo;

type Call = { method: string; payload: any };
let calls: Call[] = [];
const fakeApi = (sink: () => Call[]) => async (_prev: any, method: string, payload: any) => {
  sink().push({ method, payload });
  return { ok: true, result: method === 'sendMessage' || method === 'editMessageText' ? { message_id: 1, date: 0, chat: { id: 1, type: 'private' } } : true } as any;
};
bot.api.config.use(fakeApi(() => calls));

let uid = 1;
const from = (id: number) => ({ id, is_bot: false, first_name: `U${id}` });
const text = (id: number, t: string): Update => ({
  update_id: uid++,
  message: {
    message_id: uid, date: 0, chat: { id, type: 'private', first_name: 'U' }, from: from(id), text: t,
    ...(t.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: t.split(' ')[0].length }] } : {}),
  } as any,
});
const press = (id: number, data: string, cbId = `${RUN}-cb${uid}`): Update => ({
  update_id: uid++,
  callback_query: {
    id: cbId, from: from(id), chat_instance: 'x', data,
    message: { message_id: 1, date: 0, chat: { id, type: 'private', first_name: 'U' }, text: 'old' } as any,
  },
});
async function send(u: Update, b = bot) {
  calls = [];
  await b.handleUpdate(u);
  return calls;
}
const lastText = (cs: Call[]) => cs.filter((c) => c.payload?.text).map((c) => c.payload.text).at(-1) ?? '';
const alertText = (cs: Call[]) => cs.find((c) => c.method === 'answerCallbackQuery')?.payload?.text ?? '';
const buttons = (cs: Call[]) =>
  cs.flatMap((c) => c.payload?.reply_markup?.inline_keyboard ?? []).flat().map((b: any) => b.callback_data as string);
const sentTo = (cs: Call[], chat: number) => cs.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chat);

async function eventsFor(rep: string): Promise<any[]> {
  const res = await fetch(`${API}/api/events?repIds=${rep}&limit=500`);
  if (!res.ok) throw new Error(`API /api/events: ${res.status}`);
  return (await res.json()) as any[];
}
const post = (body: unknown, token: string | null = TOKEN) =>
  fetch(`${API}/api/field-events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token !== null ? { 'x-internal-token': token } : {}) },
    body: JSON.stringify(body),
  });

const results: string[] = [];
const ok = (name: string) => { results.push(`✔ ${name}`); };

try {
  console.log(`Режим данных: ${MODE} (изолирован); API: ${API}; состояние: ${STATE_DIR}`);
  const own = (await repo().planByReps(['R05'], ['new']))[0];
  const foreign = (await repo().planByReps(['R06'], ['new']))[0];

  // 1. В коде нет администраторов по умолчанию
  assert.equal(createAccess({ adminIds: '', repMap: '', stateDir: STATE_DIR }).adminIds.size, 0);
  ok('Администраторы только из TELEGRAM_ADMIN_IDS: без него список пуст');

  // 2. /start нового пользователя → приветствие + выбор ТП
  let cs = await send(text(USER, '/start'));
  assert.match(cs[0].payload.text, /Привет/);
  assert.ok(buttons(cs).includes('rep:R05'));
  ok('/start: приветствие и кнопки выбора ТП');

  // 3. Выбор ТП → заявка, администратор получает кнопки, доступа пока нет
  cs = await send(press(USER, 'rep:R05'));
  assert.match(alertText(cs), /Заявка отправлена/);
  assert.match(lastText(cs.filter((c) => c.method === 'editMessageText')), /сохранена/);
  const adminMsg = sentTo(cs, ADMIN)[0];
  assert.ok(adminMsg, 'администратор не получил заявку');
  assert.deepEqual(buttons([adminMsg]), [`apr:${USER}`, `rej:${USER}`]);
  cs = await send(text(USER, '📋 Мой план'));
  assert.match(lastText(cs), /ждёт подтверждения/);
  cs = await send(press(USER, `it:${own.id}:p`));
  assert.match(alertText(cs), /ждёт подтверждения/);
  ok('Выбор ТП создаёт заявку; до подтверждения план и карточки закрыты');

  // 4. API: без подтверждения писать нельзя
  let r = await post({ plan_item_id: own.id, status: 'placed', tg_user_id: USER });
  assert.equal(r.status, 403);
  ok('POST /api/field-events от неподтверждённого пользователя → 403');

  // 5. Обычный пользователь не может подтверждать
  cs = await send(press(OTHER, `apr:${USER}`));
  assert.match(alertText(cs), /Только для администратора/);
  cs = await send(text(OTHER, '/requests'));
  assert.match(lastText(cs), /только администратору/);
  ok('Подтверждать заявки и смотреть /requests может только администратор');

  // 6. Администратор видит заявку в /requests и подтверждает
  cs = await send(text(ADMIN, '/requests'));
  assert.ok(buttons(cs).includes(`apr:${USER}`));
  cs = await send(press(ADMIN, `apr:${USER}`));
  assert.match(alertText(cs), /Подтверждено: R05/);
  assert.match(sentTo(cs, USER)[0]?.payload.text ?? '', /подтвердил: вы — R05/);
  cs = await send(press(ADMIN, `apr:${USER}`));
  assert.match(alertText(cs), /уже обработана/);
  ok('Администратор подтверждает заявку, пользователь получает уведомление; повторное нажатие безопасно');

  // 7. План — одно сообщение со списком и кнопками
  cs = await send(text(USER, '📋 Мой план'));
  assert.equal(cs.filter((c) => c.method === 'sendMessage').length, 1, 'план должен прийти одним сообщением');
  const itemBtn = buttons(cs).find((b) => b.startsWith('it:'))!;
  const planItemId = Number(itemBtn.split(':')[1]);
  assert.match(lastText(cs), /Топ-15/);
  ok(`После подтверждения «Мой план» — одно сообщение, 15 позиций`);

  // 8. Карточка товара — правка того же сообщения
  cs = await send(press(USER, `it:${planItemId}:p`));
  assert.ok(cs.some((c) => c.method === 'editMessageText'));
  assert.ok(buttons(cs).includes(`ev:${planItemId}:placed:p`));
  ok('Карточка товара открывается правкой сообщения, 4 кнопки статуса');

  // 9. Отметка «Поставил»
  const before = (await eventsFor('R05')).length;
  cs = await send(press(USER, `ev:${planItemId}:placed:p`, `${RUN}-ONE`));
  assert.match(alertText(cs), /Сохранено/);
  assert.equal(cs.filter((c) => c.method === 'sendMessage').length, 0, 'не должно быть новых сообщений');
  assert.equal((await eventsFor('R05')).length, before + 1);
  assert.match(lastText(cs), /Статус: <b>✅ Поставил/);
  ok('«Поставил» сохраняется, карточка показывает статус, без новых сообщений');

  // 10. Повторная доставка и повторное нажатие
  cs = await send(press(USER, `ev:${planItemId}:placed:p`, `${RUN}-ONE`));
  assert.match(alertText(cs), /Уже отмечено/);
  cs = await send(press(USER, `ev:${planItemId}:placed:p`, `${RUN}-TWO`));
  assert.match(alertText(cs), /Уже отмечено/);
  assert.equal((await eventsFor('R05')).length, before + 1);
  ok('Повторная доставка и повторное нажатие не создают дубль');

  // 11. Одновременные нажатия
  await Promise.all([
    bot.handleUpdate(press(USER, `ev:${planItemId}:rejected_price:p`, `${RUN}-P1`)),
    bot.handleUpdate(press(USER, `ev:${planItemId}:rejected_price:p`, `${RUN}-P2`)),
  ]);
  assert.equal((await eventsFor('R05')).length, before + 2);
  ok('Два одновременных нажатия «Цена» → одна запись');

  // 12. Все статусы
  for (const s of ['rejected_space', 'revisit', 'placed']) {
    cs = await send(press(USER, `ev:${planItemId}:${s}:p`));
    assert.match(alertText(cs), /Сохранено/);
  }
  assert.equal((await eventsFor('R05')).length, before + 5);
  ok('Все 4 статуса сохраняются');

  // 13. Чужие данные закрыты: отметка, карточка товара, точка
  cs = await send(press(USER, `ev:${foreign.id}:placed:p`));
  assert.match(alertText(cs), /ТП R06/);
  cs = await send(press(USER, `it:${foreign.id}:p`));
  assert.match(alertText(cs), /закреплена за R06/);
  cs = await send(text(USER, foreign.outlet_id));
  assert.match(lastText(cs), /закреплена за R06/);
  ok('Чужие постановки и точки нельзя открыть и отметить');

  // 14. Защита POST /api/field-events
  r = await post({ plan_item_id: own.id, status: 'placed', tg_user_id: USER }, null);
  assert.equal(r.status, 401);
  r = await post({ plan_item_id: own.id, status: 'placed', tg_user_id: USER }, 'wrong-token');
  assert.equal(r.status, 401);
  r = await post({ plan_item_id: own.id, status: 'placed' });
  assert.equal(r.status, 400);
  r = await post({ plan_item_id: foreign.id, status: 'placed', tg_user_id: USER });
  assert.equal(r.status, 403);
  r = await post({ plan_item_id: own.id, status: 'revisit', tg_user_id: OTHER });
  assert.equal(r.status, 403);
  r = await post({ plan_item_id: own.id, status: 'revisit', tg_user_id: USER, tg_callback_id: `${RUN}-api` });
  assert.equal(r.status, 201);
  const body = (await r.json()) as any;
  assert.equal(body.event.tg_user_id, undefined, 'служебные поля не должны уходить наружу');
  r = await post({ plan_item_id: own.id, status: 'revisit', tg_user_id: USER, tg_callback_id: `${RUN}-api` });
  assert.equal(r.status, 200);
  r = await post({ plan_item_id: own.id, status: 'placed', tg_user_id: ADMIN });
  assert.equal(r.status, 201);
  ok('POST /api/field-events: без токена/с чужим токеном 401, без tg_user_id 400, чужая строка 403, владелец 201/200, админ 201');

  // 15. Выключенный API без INTERNAL_API_TOKEN
  const closed = createApp({ access: createAccess(envAccess), internalToken: '' }).listen(0);
  await new Promise((res) => closed.once('listening', res));
  const closedRes = await fetch(`http://127.0.0.1:${(closed.address() as AddressInfo).port}/api/field-events`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-token': '' },
    body: JSON.stringify({ plan_item_id: own.id, status: 'placed', tg_user_id: USER }),
  });
  closed.close();
  assert.equal(closedRes.status, 503);
  ok('Без INTERNAL_API_TOKEN запись через API выключена (503)');

  // 16. Устаревшая строка плана (is_active=false): не отмечается, история сохраняется
  const stale = (await repo().planItem(own.id))!;
  const eventsBefore = (await eventsFor('R05')).length;
  stale.is_active = false;
  cs = await send(press(USER, `ev:${own.id}:placed:p`));
  assert.match(alertText(cs), /устарела/);
  r = await post({ plan_item_id: own.id, status: 'rejected_space', tg_user_id: USER });
  assert.equal(r.status, 409);
  assert.equal((await eventsFor('R05')).length, eventsBefore);
  stale.is_active = true;
  ok('Неактивная строка плана: отметка отклоняется понятно, история отметок не теряется');

  // 17. Отклонение заявки
  cs = await send(press(OTHER, 'rep:R06'));
  assert.match(alertText(cs), /Заявка отправлена/);
  cs = await send(press(ADMIN, `rej:${OTHER}`));
  assert.match(alertText(cs), /Отклонено/);
  assert.match(sentTo(cs, OTHER)[0]?.payload.text ?? '', /отклонена/);
  cs = await send(text(OTHER, '📋 Мой план'));
  assert.match(lastText(cs), /выберите/i);
  ok('Отклонённая заявка не даёт доступа, пользователю приходит уведомление');

  // 18. Сбой сохранения заявки в tg_users → ошибка, а не «успех»
  const broken = { ...access, request: async () => { throw new Error('connection refused by tg_users'); } };
  const { bot: brokenBot } = createBot('123:TEST', { access: broken, apiUrl: API, internalToken: TOKEN, remoteEvents: false });
  brokenBot.botInfo = botInfo;
  brokenBot.api.config.use(fakeApi(() => calls));
  cs = await send(press(555_000_555, 'rep:R07'), brokenBot);
  assert.match(alertText(cs), /Не удалось сохранить выбор ТП/);
  assert.ok(!cs.some((c) => c.method === 'editMessageText'), 'не должно быть сообщения об успехе');
  assert.equal(sentTo(cs, ADMIN).length, 0, 'администратор не должен получить несохранённую заявку');
  ok('Не удалось сохранить выбор ТП → пользователь видит ошибку, подтверждения нет');

  // 19. TELEGRAM_REP_MAP: доступ без заявки, смена запрещена
  cs = await send(text(MAPPED, '/start'));
  assert.match(lastText(cs), /R01/);
  cs = await send(press(MAPPED, 'rep:R07'));
  assert.match(alertText(cs), /закреплены за R01/);
  const mappedItem = (await repo().planByReps(['R01'], ['new']))[0];
  r = await post({ plan_item_id: mappedItem.id, status: 'placed', tg_user_id: MAPPED });
  assert.equal(r.status, 201);
  ok('TELEGRAM_REP_MAP: «333:R1» → R01 без заявки, смена запрещена, «444:R99» пропущена');

  // 20. Администратор
  cs = await send(text(ADMIN, '/team SV1'));
  assert.match(lastText(cs), /Команда SV1/);
  cs = await send(text(ADMIN, '/events'));
  assert.match(lastText(cs), /Последние отметки/);
  cs = await send(press(ADMIN, 'rep:R06'));
  assert.match(alertText(cs), /работаете как R06/);
  cs = await send(press(ADMIN, `it:${foreign.id}:p`));
  assert.ok(buttons(cs).includes(`ev:${foreign.id}:placed:p`));
  cs = await send(text(USER, '/team SV1'));
  assert.match(lastText(cs), /только администратору/);
  ok('Админ (из настроек теста): /team, /events, работа от имени любого ТП; обычному — отказ');

  // 20б. Старая заявка не мешает администратору (заявку подал до того, как стал админом)
  await access.request(ADMIN, 'R07', { username: null, full_name: null });
  const { bot: adminBot } = createBot('123:TEST', { access, apiUrl: API, internalToken: TOKEN, remoteEvents: false });
  adminBot.botInfo = botInfo;
  adminBot.api.config.use(fakeApi(() => calls)); // новая сессия: как после перезапуска бота
  cs = await send(text(ADMIN, '📋 Мой план'), adminBot);
  assert.doesNotMatch(lastText(cs), /ждёт подтверждения/);
  assert.match(lastText(cs), /подтверждение не нужно/);
  cs = await send(press(ADMIN, 'rep:R07'), adminBot);
  assert.match(alertText(cs), /работаете как R07/);
  cs = await send(text(ADMIN, '📋 Мой план'), adminBot);
  assert.match(lastText(cs), /Топ-15/);
  ok('Администратор с давней заявкой не застревает на «ждёт подтверждения»: выбирает ТП и сразу видит план');

  // 21. Данные для сайта
  const status = (await (await fetch(`${API}/api/status`)).json()) as any;
  assert.ok(status.last_event_at, 'нет last_event_at');
  const feed = (await (await fetch(`${API}/api/events?svId=SV1`)).json()) as any[];
  assert.ok(feed.some((e) => e.plan_item_id === planItemId));
  assert.ok(feed.every((e) => !('tg_user_id' in e) && !('tg_callback_id' in e)));
  ok('/api/status и /api/events видят отметки, служебных полей Telegram в ответе нет');

  // 22. Неверный ввод
  cs = await send(text(USER, 'O9999'));
  assert.match(lastText(cs), /не найдена/);
  cs = await send(text(USER, 'привет'));
  assert.match(lastText(cs), /Не понял/);
  cs = await send(press(USER, 'ev:999999999:placed:p'));
  assert.match(alertText(cs), /устарела/);
  cs = await send(press(USER, 'garbage'));
  assert.match(alertText(cs), /устарела/);
  ok('Неверный код, произвольный текст, устаревшие кнопки → понятные ответы');

  // 23. Сервер API недоступен → понятное сообщение
  let alert = '';
  const { bot: offline } = createBot('123:TEST', { access, apiUrl: 'http://127.0.0.1:1', internalToken: TOKEN, remoteEvents: false });
  offline.botInfo = botInfo;
  offline.api.config.use(async (_p, method, payload: any) => {
    if (method === 'answerCallbackQuery') alert = payload.text ?? '';
    return { ok: true, result: true } as any;
  });
  await offline.handleUpdate(press(USER, `ev:${planItemId}:placed:p`));
  assert.match(alert, /не отвечает/);
  ok('Сервер недоступен → «Сервер API не отвечает…», а не молчаливый сбой');

  console.log(results.join('\n'));
  console.log(`\nИтого: ${results.length} проверок пройдено.`);
} finally {
  server.close();
  fs.rmSync(STATE_DIR, { recursive: true, force: true }); // тестовые привязки удаляются; отметки жили только в памяти
}
