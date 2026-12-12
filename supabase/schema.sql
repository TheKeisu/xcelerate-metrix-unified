-- =============================================================================
-- XCELERATE x metrix — Схема БД (7 таблиц + индексы + RLS + Realtime)
-- =============================================================================

create extension if not exists pgcrypto;

-- 1. Торговые представители (30 строк)
create table if not exists public.reps (
  rep_id text primary key,
  rep_name text not null,
  supervisor_id text not null,
  returns_count integer not null default 0
);
create index if not exists idx_reps_supervisor on public.reps (supervisor_id);

-- 2. Справочник SKU (40 строк)
create table if not exists public.skus (
  sku_id text primary key,
  name text not null,
  sku_group text not null,
  price_kzt numeric not null default 0,
  weight_kg numeric not null default 0,
  min_pack integer not null default 1
);

-- 3. Торговые точки + ДНК корзины и двойники (3 000 строк)
create table if not exists public.outlets (
  outlet_id text primary key,
  rep_id text not null references public.reps (rep_id),
  type text not null,
  area_m2 numeric,
  checkouts integer,
  district text,
  locality text,
  is_key_account boolean not null default false,
  opened_at text,
  monthly_revenue_kzt numeric not null default 0,
  n_orders_total integer not null default 0,
  n_active_skus integer not null default 0,
  calibration_weight numeric not null default 0,
  basket_shares jsonb not null default '{}'::jsonb,
  similar_outlets jsonb not null default '[]'::jsonb
);
create index if not exists idx_outlets_rep on public.outlets (rep_id);

-- 4. План на янв–фев 2027 (current / new / do_not_sell)
create table if not exists public.plan_items (
  id bigserial primary key,
  rep_id text not null,
  outlet_id text not null,
  sku_id text not null,
  action text not null check (action in ('new', 'current', 'do_not_sell')),
  units numeric not null default 0,
  amount_kzt numeric not null default 0,
  kg numeric not null default 0,
  reason text not null default '',
  prob_pass_min_pack numeric,
  expected_value_kzt numeric,
  is_active boolean not null default true,      -- false: строки нет в свежем plan.csv (история сохраняется)
  updated_at timestamptz not null default now()
);
create index if not exists idx_plan_rep_action on public.plan_items (rep_id, action);
create index if not exists idx_plan_outlet on public.plan_items (outlet_id);
create unique index if not exists uq_plan_items_natural on public.plan_items (rep_id, outlet_id, sku_id, action);

-- 5. Категории точек по 40 SKU (120 000 строк)
create table if not exists public.outlet_sku_categories (
  outlet_id text not null,
  sku_id text not null,
  category text not null,
  primary key (outlet_id, sku_id)
);
create index if not exists idx_cat_outlet on public.outlet_sku_categories (outlet_id);

-- 6. Живые отметки из Telegram-бота (Realtime)
-- Специально без жёсткого FK на plan_items.id, чтобы перезаливка ML не стирала историю демо
create table if not exists public.field_events (
  id uuid primary key default gen_random_uuid(),
  plan_item_id bigint,
  rep_id text not null,
  outlet_id text not null,
  sku_id text not null,
  status text not null check (status in ('placed', 'rejected_space', 'rejected_price', 'revisit')),
  note text,
  created_at timestamptz not null default now()
);
create index if not exists idx_field_events_plan_item on public.field_events (plan_item_id, created_at desc);
create index if not exists idx_field_events_rep_time on public.field_events (rep_id, created_at desc);
create index if not exists idx_field_events_created on public.field_events (created_at desc);

-- 7. Отчёт качества модели (1 строка)
create table if not exists public.model_report (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

-- =============================================================================
-- RLS: фронтенд (anon key) получает только чтение (SELECT);
-- сидер и Telegram-бот пишут через SERVICE_ROLE_KEY (обходит RLS автоматически)
-- =============================================================================
alter table public.reps enable row level security;
alter table public.skus enable row level security;
alter table public.outlets enable row level security;
alter table public.plan_items enable row level security;
alter table public.outlet_sku_categories enable row level security;
alter table public.field_events enable row level security;
alter table public.model_report enable row level security;

do $$
 declare tbl text;
 begin
   foreach tbl in array array['reps', 'skus', 'outlets', 'outlet_sku_categories', 'field_events', 'model_report'] loop
     execute format('drop policy if exists %I on public.%I;', 'public_read_' || tbl, tbl);
     execute format('create policy %I on public.%I for select to anon, authenticated using (true);', 'public_read_' || tbl, tbl);
   end loop;
 end
 $$;

-- plan_items: сайт видит только актуальные рекомендации (is_active)
alter table public.plan_items add column if not exists is_active boolean not null default true;
alter table public.plan_items add column if not exists updated_at timestamptz not null default now();
drop policy if exists public_read_plan_items on public.plan_items;
create policy public_read_plan_items on public.plan_items for select to anon, authenticated using (is_active);

-- ВАЖНО: после этого файла выполните миграции по порядку (Supabase → SQL Editor):
--   1. supabase/migrations/20261212210000_telegram_bot_reliability.sql — закрытые служебные данные отметок,
--      привязка Telegram → ТП, функция record_field_event;
--   2. supabase/migrations/20261212230000_supervisors_admin.sql — справочник супервайзеров, история закреплений,
--      журнал изменений, функция apply_supervisor_changes.

-- Включение Supabase Realtime на таблице field_events
alter table public.field_events replica identity full;
do $$ begin if not exists ( select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'field_events' ) then alter publication supabase_realtime add table public.field_events; end if; end $$;
