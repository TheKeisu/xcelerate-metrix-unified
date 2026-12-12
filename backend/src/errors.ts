/** Ошибка, текст которой можно показать пользователю как есть. status — HTTP-код для REST API. */
export class UserFacingError extends Error {
  constructor(message: string, public status = 409) {
    super(message);
  }
}

/** Понятный текст ошибки для пользователя Telegram / клиента API. */
export function humanError(e: unknown): string {
  if (e instanceof UserFacingError) return e.message;
  const msg = e instanceof Error ? e.message : String(e);
  if (/supervisors|supervisor_change_log|rep_supervisor_history|apply_supervisor_changes|set_supervisor_status/i.test(msg)) {
    return 'База Supabase не обновлена: примените supabase/migrations/20261212230000_supervisors_admin.sql.';
  }
  if (/record_field_event|field_event_meta|tg_users|is_active|does not exist|schema cache/i.test(msg)) {
    return 'База Supabase не обновлена: примените supabase/migrations/20261212210000_telegram_bot_reliability.sql.';
  }
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network/i.test(msg)) {
    return 'Нет связи с сервером данных. Попробуйте через минуту; если повторится — сообщите администратору.';
  }
  if (/JWT|apikey|Invalid API key|permission denied|row-level security/i.test(msg)) {
    return 'Сервер не авторизован в Supabase: проверьте серверный ключ в backend/.env.';
  }
  return 'Не удалось выполнить действие из-за ошибки сервера. Попробуйте ещё раз.';
}
