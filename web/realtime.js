const config = window.METRIX_SUPABASE_CONFIG;
const status = document.querySelector('#connection-status');

if (config?.url && config?.publishableKey && !config.publishableKey.includes('replace_me')) {
  import('https://esm.sh/@supabase/supabase-js@2.120.0').then(({ createClient }) => {
    const client = createClient(config.url, config.publishableKey);
    client.channel('metrix-field-events')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'field_events' }, (payload) => {
        const repId = payload.new?.rep_id || payload.old?.rep_id;
        if (repId) document.dispatchEvent(new CustomEvent('metrix:refresh', { detail: { repId } }));
      })
      .subscribe((state) => {
        if (!status) return;
        if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
          status.hidden = false; status.textContent = 'Автообновление недоступно. Используйте кнопку «Обновить данные».';
        } else if (state === 'SUBSCRIBED') {
          status.hidden = true;
        }
      });
  }).catch(() => {
    if (status) { status.hidden = false; status.textContent = 'Автообновление недоступно. Используйте кнопку «Обновить данные».'; }
  });
}
