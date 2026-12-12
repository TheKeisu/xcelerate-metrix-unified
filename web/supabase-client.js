import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.120.0';

// Один клиент на всё приложение: dashboard, рабочие экраны и лента событий
// используют общую сессию и общий Realtime WebSocket.
export const config = window.METRIX_SUPABASE_CONFIG;
const isConfigured = Boolean(
  config?.url
  && config?.publishableKey
  && !config.publishableKey.includes('replace_me'),
);

export const client = isConfigured
  ? createClient(config.url, config.publishableKey)
  : null;
