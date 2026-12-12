// Telegram-бот для торговых представителей. Запуск: npm run bot (или npm run dev:bot)
// Логика — в bot-app.ts; здесь только чтение настроек и старт.
import { MODE } from './supabase.js';
import { createBot, registerCommands } from './bot-app.js';

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
if (!token) {
  console.error('Нет TELEGRAM_BOT_TOKEN в backend/.env');
  process.exit(1);
}

const apiUrl = process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 4000}`;
const { bot, adminIds, repMap } = createBot(token, {
  adminIds: process.env.TELEGRAM_ADMIN_IDS,
  repMap: process.env.TELEGRAM_REP_MAP,
  apiUrl,
  internalToken: process.env.INTERNAL_API_TOKEN,
});

if (MODE === 'supabase') console.log('Отметки пишутся в Supabase (field_events).');
else console.warn(`⚠ Supabase не настроен: отметки уходят в API ${apiUrl}/api/field-events — запустите npm run dev:server.`);
if (!adminIds.size) console.warn('⚠ TELEGRAM_ADMIN_IDS пуст: заявки ТП подтверждать некому (работают только привязки из TELEGRAM_REP_MAP).');
console.log(`Администраторов: ${adminIds.size} · жёстких привязок ТП: ${repMap.size}`);

await registerCommands(bot, adminIds);
await bot.start({
  drop_pending_updates: false,
  onStart: (me) => console.log(`Бот @${me.username} запущен (режим данных: ${MODE})`),
});
