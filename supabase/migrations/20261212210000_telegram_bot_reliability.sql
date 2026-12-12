-- Безопасность и надёжность Telegram-бота. Идемпотентно: можно запускать повторно.
-- Применить: Supabase → SQL Editor → вставить файл → Run.
-- Данные отметок не теряются: служебные поля переносятся в закрытую таблицу, строки плана не удаляются.

begin;

-- ---------------------------------------------------------------------------
-- 1. Служебные данные отметок — в закрытой таблице (anon/authenticated не видят)
-- ---------------------------------------------------------------------------
create table if not exists public.field_event_meta (
  event_id       uuid primary key references public.field_events (id) on delete cascade,
  tg_user_id     bigint,
  tg_callback_id text unique,          -- повторная доставка одного нажатия
  created_at     timestamptz not null default now()
);
alter table public.field_event_meta enable row level security;
revoke all on public.field_event_meta from anon, authenticated;

-- перенос из field_events, если колонки туда уже добавляли (миграция 20261212180000 и др.)
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'field_events' and column_name = 'tg_user_id') then
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'field_events' and column_name = 'tg_callback_id') then
      execute 'insert into public.field_event_meta (event_id, tg_user_id, tg_callback_id)
               select id, tg_user_id, tg_callback_id from public.field_events
               where tg_user_id is not null or tg_callback_id is not null
               on conflict do nothing';
    else
      execute 'insert into public.field_event_meta (event_id, tg_user_id)
               select id, tg_user_id from public.field_events where tg_user_id is not null
               on conflict do nothing';
    end if;
  end if;
end $$;
drop index if exists public.uq_field_events_tg_callback;
alter table public.field_events drop column if exists tg_callback_id;
alter table public.field_events drop column if exists tg_user_id;

create index if not exists idx_field_events_plan_item on public.field_events (plan_item_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 2. Строки плана: естественный ключ и признак актуальности (вместо удаления)
-- ---------------------------------------------------------------------------
alter table public.plan_items add column if not exists is_active boolean not null default true;
alter table public.plan_items add column if not exists updated_at timestamptz not null default now();
-- Если индекс не создаётся из-за дублей, найдите их и согласуйте исправление с владельцем проекта:
-- select rep_id, outlet_id, sku_id, action, count(*) from public.plan_items group by 1,2,3,4 having count(*) > 1;
create unique index if not exists uq_plan_items_natural on public.plan_items (rep_id, outlet_id, sku_id, action);
create index if not exists idx_plan_items_active on public.plan_items (rep_id, action) where is_active;

-- сайт (anon) видит только актуальные рекомендации; история отметок по старым строкам сохраняется
drop policy if exists public_read_plan_items on public.plan_items;
create policy public_read_plan_items on public.plan_items for select to anon, authenticated using (is_active);

-- ---------------------------------------------------------------------------
-- 3. Привязка Telegram → ТП с подтверждением администратором
-- ---------------------------------------------------------------------------
create table if not exists public.tg_users (
  telegram_id bigint primary key,
  rep_id      text references public.reps (rep_id),   -- подтверждённый ТП
  updated_at  timestamptz not null default now()
);
alter table public.tg_users add column if not exists requested_rep_id text references public.reps (rep_id);
alter table public.tg_users add column if not exists status text not null default 'pending';
alter table public.tg_users add column if not exists username text;
alter table public.tg_users add column if not exists full_name text;
alter table public.tg_users add column if not exists decided_by bigint;
alter table public.tg_users add column if not exists decided_at timestamptz;
do $$ begin
  alter table public.tg_users add constraint tg_users_status_check check (status in ('pending', 'approved', 'rejected'));
exception when duplicate_object then null; end $$;
-- выбор, сделанный раньше без подтверждения, превращаем в заявку
update public.tg_users
   set requested_rep_id = coalesce(requested_rep_id, rep_id), rep_id = null, status = 'pending'
 where rep_id is not null and decided_at is null and status <> 'approved';
alter table public.tg_users enable row level security;
revoke all on public.tg_users from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Атомарная запись отметки без дублей (только сервер: service_role)
-- ---------------------------------------------------------------------------
create or replace function public.record_field_event(
  p_plan_item_id   bigint,
  p_status         text,
  p_tg_user_id     bigint default null,
  p_tg_callback_id text   default null,
  p_note           text   default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.plan_items;
  v_ev   public.field_events;
  v_id   uuid;
begin
  if p_status not in ('placed', 'rejected_space', 'rejected_price', 'revisit') then
    raise exception 'BAD_STATUS' using errcode = '22023';
  end if;
  -- одна запись по строке плана за раз (между всеми процессами)
  perform pg_advisory_xact_lock(p_plan_item_id);

  if p_tg_callback_id is not null then
    select e.* into v_ev from public.field_event_meta m
      join public.field_events e on e.id = m.event_id
     where m.tg_callback_id = p_tg_callback_id;
    if found then return jsonb_build_object('event', to_jsonb(v_ev), 'duplicate', true); end if;
  end if;

  select * into v_item from public.plan_items where id = p_plan_item_id;
  if not found then raise exception 'PLAN_ITEM_NOT_FOUND' using errcode = 'P0002'; end if;
  if v_item.action <> 'new' then raise exception 'PLAN_ITEM_NOT_NEW' using errcode = '22023'; end if;
  if not v_item.is_active then raise exception 'PLAN_ITEM_INACTIVE' using errcode = '22023'; end if;

  select * into v_ev from public.field_events
   where plan_item_id = p_plan_item_id order by created_at desc limit 1;
  if found and v_ev.status = p_status then
    return jsonb_build_object('event', to_jsonb(v_ev), 'duplicate', true);
  end if;

  insert into public.field_events (plan_item_id, rep_id, outlet_id, sku_id, status, note)
  values (v_item.id, v_item.rep_id, v_item.outlet_id, v_item.sku_id, p_status, p_note)
  returning * into v_ev;
  insert into public.field_event_meta (event_id, tg_user_id, tg_callback_id)
  values (v_ev.id, p_tg_user_id, p_tg_callback_id);
  return jsonb_build_object('event', to_jsonb(v_ev), 'duplicate', false);
end $$;

revoke all on function public.record_field_event(bigint, text, bigint, text, text) from public, anon, authenticated;
do $$ begin
  grant execute on function public.record_field_event(bigint, text, bigint, text, text) to service_role;
exception when undefined_object then null; end $$;   -- локальный Postgres без роли service_role

commit;
