import { client, config } from './supabase-client.js';

const status = document.querySelector('#connection-status');
const unavailable = 'Автообновление недоступно. Используйте кнопку «Обновить данные».';

if (!client || !config?.url || !config?.publishableKey || config.publishableKey.includes('replace_me')) {
  if (status) {
    status.hidden = false;
    status.textContent = unavailable;
  }
} else {
  client.channel('metrix-field-events')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'field_events' }, (payload) => {
      const repId = payload.new?.rep_id || payload.old?.rep_id;
      if (repId) document.dispatchEvent(new CustomEvent('metrix:refresh', { detail: { repId } }));
    })
    .subscribe((state) => {
      if (!status) return;
      if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
        status.hidden = false;
        status.textContent = unavailable;
      } else if (state === 'SUBSCRIBED') {
        status.hidden = true;
      }
    });
}
