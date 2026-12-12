import { client, config } from './supabase-client.js';

const statusNode = document.querySelector('#connection-status');
const feed = document.querySelector('#event-list');
const emptyNote = document.querySelector('.feed-region .table-footnote');
if (!config?.url || !config?.publishableKey || config.publishableKey.includes('replace_me')) {
  if (statusNode) statusNode.textContent = 'Нет подключения к Supabase';
  if (feed) {
    const item = document.createElement('li');
    item.className = 'event-item is-empty';
    item.textContent = 'Отметки появятся после подключения ядра.';
    feed.replaceChildren(item);
  }
  if (emptyNote) emptyNote.textContent = 'Нет соединения с Supabase.';
} else {
  const supabase = client;
  const labels = {
    placed: ['Поставил', 'placed'],
    rejected_space: ['Нет места', 'refused'],
    rejected_price: ['Цена', 'refused'],
    revisit: ['Перенести визит', 'refused'],
  };

  function renderEvents(rows) {
    if (!feed) return;
    feed.replaceChildren();
    const activeFilter = document.querySelector('[data-feed-filter].is-selected')?.dataset.feedFilter ?? 'all';
    if (!rows.length) {
      const item = document.createElement('li');
      item.className = 'event-item is-empty';
      item.textContent = 'Пока нет отметок из Telegram.';
      feed.append(item);
      if (emptyNote) emptyNote.textContent = 'События обновляются автоматически через Supabase Realtime.';
      return;
    }

    for (const row of rows) {
      const [label, kind] = labels[row.status] ?? ['Обновление', 'refused'];
      const item = document.createElement('li');
      item.className = 'event-item';
      item.dataset.kind = kind;
      item.hidden = activeFilter !== 'all' && kind !== activeFilter;

      const time = document.createElement('time');
      time.dateTime = row.created_at;
      time.textContent = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(row.created_at));
      const body = document.createElement('span');
      body.className = 'event-body';
      const ids = document.createElement('span');
      const rep = document.createElement('b'); rep.textContent = row.rep_id;
      const outlet = document.createElement('b'); outlet.textContent = row.outlet_id;
      ids.append(rep, document.createTextNode(' '), outlet);
      const sku = document.createElement('span'); sku.textContent = row.sku_id;
      body.append(ids, sku);
      const badge = document.createElement('span');
      badge.className = `event-status ${kind === 'placed' ? 'status-placed' : 'status-refused'}`;
      badge.textContent = label;
      item.append(time, body, badge);
      feed.append(item);
    }
    if (emptyNote) emptyNote.textContent = 'Показаны последние отметки из @mxceleratebot.';
  }

  async function refreshEvents() {
    const { data, error } = await supabase
      .from('field_events')
      .select('id, rep_id, outlet_id, sku_id, status, created_at')
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) throw error;
    renderEvents(data ?? []);
  }

  refreshEvents()
    .then(() => {
      if (statusNode) statusNode.textContent = 'Supabase Realtime подключён';
    })
    .catch((error) => {
      if (statusNode) statusNode.textContent = 'Нет доступа к Supabase';
      console.error('Не удалось загрузить field_events:', error.message);
    });

  supabase
    .channel('metrix-field-events')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'field_events' }, () => {
      refreshEvents().catch((error) => console.error('Ошибка обновления отметок:', error.message));
    })
    .subscribe((state) => {
      if (state === 'SUBSCRIBED' && statusNode) statusNode.textContent = 'Supabase Realtime подключён';
      if (state === 'CHANNEL_ERROR' && statusNode) statusNode.textContent = 'Ошибка Realtime';
    });
}
