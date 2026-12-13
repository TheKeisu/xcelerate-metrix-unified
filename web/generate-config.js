import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(directory, '.env.local');
const localEnv = {};

if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith('#')) continue;
    localEnv[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const value = (key) => process.env[key] || localEnv[key] || '';
const apiBaseUrl = value('NEXT_PUBLIC_API_BASE_URL').replace(/\/+$/, '');
const url = value('NEXT_PUBLIC_SUPABASE_URL');
const publishableKey = value('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
const hasSupabaseUrl = Boolean(url);
const hasSupabaseKey = Boolean(publishableKey && !publishableKey.includes('replace_me'));

if (hasSupabaseUrl !== hasSupabaseKey) {
  throw new Error('Для Supabase укажите одновременно NEXT_PUBLIC_SUPABASE_URL и NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.');
}

const supabase = hasSupabaseUrl && hasSupabaseKey ? { url, publishableKey } : null;
const content = `window.METRIX_API_BASE_URL = ${JSON.stringify(apiBaseUrl)};\nwindow.METRIX_API_URL = ${JSON.stringify(apiBaseUrl)};\nwindow.METRIX_SUPABASE_CONFIG = ${JSON.stringify(supabase, null, 2)};\n`;
fs.writeFileSync(path.join(directory, 'supabase-config.js'), content, 'utf8');
console.log(`Создана конфигурация веба${supabase ? ' с публичным подключением Supabase' : ' без Supabase — данные будут запрашиваться через API'}.`);
