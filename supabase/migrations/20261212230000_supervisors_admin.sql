-- Супервайзеры: справочник с именем и статусом, история закреплений ТП, журнал изменений,
-- атомарная функция импорта/переназначения. Идемпотентно, ничего не удаляет.
-- Применить ПОСЛЕ schema.sql и 20261212210000_telegram_bot_reliability.sql: Supabase → SQL Editor → Run.
--
-- Совместимость: текущее закрепление по-прежнему хранится в reps.supervisor_id — его читают сайт, бот и API.
-- Новые таблицы добавляют имя/статус супервайзера и историю, не меняя существующих запросов.

begin;

-- ---------------------------------------------------------------------------
-- 1. Справочник супервайзеров
-- ---------------------------------------------------------------------------
create table if not exists public.supervisors (
  supervisor_id   text primary key check (supervisor_id ~ '^SV[1-9][0-9]{0,2}$'),
  supervisor_name text not null check (length(btrim(supervisor_name)) between 2 and 60),
  status          text not null default 'active' check (status in ('active', 'archived')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- существующие SV1–SV5 (и любые другие ID из reps): имя пока равно ID — задайте настоящее через CSV или вручную
insert into public.supervisors (supervisor_id, supervisor_name)
select distinct r.supervisor_id, r.supervisor_id
  from public.reps r
 where r.supervisor_id ~ '^SV[1-9][0-9]{0,2}$'
on conflict (supervisor_id) do nothing;

-- reps.supervisor_id ссылается на справочник (только если все текущие ID корректны)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'reps_supervisor_fk') then
    if exists (select 1 from public.reps r left join public.supervisors s using (supervisor_id) where s.supervisor_id is null) then
      raise notice 'reps_supervisor_fk не добавлен: в reps есть supervisor_id вне формата SV<n>. Исправьте данные и запустите миграцию повторно.';
    else
      alter table public.reps add constraint reps_supervisor_fk
        foreign key (supervisor_id) references public.supervisors (supervisor_id) on update cascade;
    end if;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Журнал изменений (кто, когда, сколько) и история закреплений
-- ---------------------------------------------------------------------------
create table if not exists public.supervisor_change_log (
  change_id           uuid primary key default gen_random_uuid(),
  source              text not null check (source in ('csv', 'manual', 'reassign', 'status')),
  changed_by          text not null,             -- логин администратора сайта (без ключей и паролей)
  file_name           text,
  rows_total          integer not null default 0,
  supervisors_created integer not null default 0,
  supervisors_updated integer not null default 0,
  reps_reassigned     integer not null default 0,
  rows_unchanged      integer not null default 0,
  created_at          timestamptz not null default now()
);

create table if not exists public.rep_supervisor_history (
  id                 bigserial primary key,
  rep_id             text not null references public.reps (rep_id),
  from_supervisor_id text,
  to_supervisor_id   text not null,
  change_id          uuid references public.supervisor_change_log (change_id),
  changed_by         text not null,
  changed_at         timestamptz not null default now()
);
create index if not exists idx_rep_supervisor_history_rep on public.rep_supervisor_history (rep_id, changed_at desc);

-- ---------------------------------------------------------------------------
-- 3. Доступ: сайт (anon) только читает справочник; журнал и история — только сервер
-- ---------------------------------------------------------------------------
alter table public.supervisors enable row level security;
alter table public.supervisor_change_log enable row level security;
alter table public.rep_supervisor_history enable row level security;
drop policy if exists public_read_supervisors on public.supervisors;
create policy public_read_supervisors on public.supervisors for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.supervisors from anon, authenticated;
revoke all on public.supervisor_change_log from anon, authenticated;
revoke all on public.rep_supervisor_history from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Атомарное применение изменений (CSV, ручное добавление, переназначение)
--
-- p_supervisors: [{ "supervisor_id", "supervisor_name", "action": "create" | "rename" | "keep", "expected_name" }]
-- p_assignments: [{ "rep_id", "from_supervisor_id", "to_supervisor_id" }]
-- Всё или ничего: любая ошибка откатывает транзакцию целиком.
-- Ожидаемые значения (expected_name, from_supervisor_id) защищают от изменений между проверкой и подтверждением.
-- ---------------------------------------------------------------------------
create or replace function public.apply_supervisor_changes(
  p_supervisors jsonb,
  p_assignments jsonb,
  p_actor       text,
  p_source      text,
  p_file_name   text    default null,
  p_rows_total  integer default 0,
  p_unchanged   integer default 0
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s jsonb;
  a jsonb;
  v_change uuid;
  v_created int := 0;
  v_updated int := 0;
  v_moved int := 0;
  v_current text;
  v_status text;
  v_name text;
begin
  if coalesce(btrim(p_actor), '') = '' then raise exception 'ACTOR_REQUIRED' using errcode = '22023'; end if;
  if p_source not in ('csv', 'manual', 'reassign') then raise exception 'BAD_SOURCE' using errcode = '22023'; end if;

  -- одно изменение состава команд за раз
  perform pg_advisory_xact_lock(hashtext('public.apply_supervisor_changes'));

  insert into supervisor_change_log (source, changed_by, file_name, rows_total)
  values (p_source, p_actor, p_file_name, coalesce(p_rows_total, 0))
  returning change_id into v_change;

  for s in select * from jsonb_array_elements(coalesce(p_supervisors, '[]'::jsonb)) loop
    select status, supervisor_name into v_status, v_name from supervisors where supervisor_id = s->>'supervisor_id' for update;
    case s->>'action'
      when 'create' then
        if found then raise exception 'SUPERVISOR_EXISTS:%', s->>'supervisor_id' using errcode = '23505'; end if;
        insert into supervisors (supervisor_id, supervisor_name) values (s->>'supervisor_id', btrim(s->>'supervisor_name'));
        v_created := v_created + 1;
      when 'rename' then
        if not found then raise exception 'SUPERVISOR_NOT_FOUND:%', s->>'supervisor_id' using errcode = 'P0002'; end if;
        if v_status <> 'active' then raise exception 'SUPERVISOR_ARCHIVED:%', s->>'supervisor_id' using errcode = '22023'; end if;
        if v_name is distinct from s->>'expected_name' then raise exception 'STALE_SUPERVISOR:%', s->>'supervisor_id' using errcode = '40001'; end if;
        update supervisors set supervisor_name = btrim(s->>'supervisor_name'), updated_at = now() where supervisor_id = s->>'supervisor_id';
        v_updated := v_updated + 1;
      when 'keep' then
        if not found then raise exception 'SUPERVISOR_NOT_FOUND:%', s->>'supervisor_id' using errcode = 'P0002'; end if;
        if v_status <> 'active' then raise exception 'SUPERVISOR_ARCHIVED:%', s->>'supervisor_id' using errcode = '22023'; end if;
      else
        raise exception 'BAD_ACTION' using errcode = '22023';
    end case;
  end loop;

  for a in select * from jsonb_array_elements(coalesce(p_assignments, '[]'::jsonb)) loop
    select supervisor_id into v_current from reps where rep_id = a->>'rep_id' for update;
    if not found then raise exception 'REP_NOT_FOUND:%', a->>'rep_id' using errcode = 'P0002'; end if;
    if v_current is distinct from a->>'from_supervisor_id' then raise exception 'STALE_REP:%', a->>'rep_id' using errcode = '40001'; end if;
    select status into v_status from supervisors where supervisor_id = a->>'to_supervisor_id';
    if not found then raise exception 'SUPERVISOR_NOT_FOUND:%', a->>'to_supervisor_id' using errcode = 'P0002'; end if;
    if v_status <> 'active' then raise exception 'SUPERVISOR_ARCHIVED:%', a->>'to_supervisor_id' using errcode = '22023'; end if;
    if v_current = a->>'to_supervisor_id' then continue; end if;
    update reps set supervisor_id = a->>'to_supervisor_id' where rep_id = a->>'rep_id';
    insert into rep_supervisor_history (rep_id, from_supervisor_id, to_supervisor_id, change_id, changed_by)
    values (a->>'rep_id', v_current, a->>'to_supervisor_id', v_change, p_actor);
    update supervisors set updated_at = now() where supervisor_id in (v_current, a->>'to_supervisor_id');
    v_moved := v_moved + 1;
  end loop;

  update supervisor_change_log
     set supervisors_created = v_created, supervisors_updated = v_updated,
         reps_reassigned = v_moved, rows_unchanged = coalesce(p_unchanged, 0)
   where change_id = v_change;

  return jsonb_build_object('change_id', v_change, 'supervisors_created', v_created,
                            'supervisors_updated', v_updated, 'reps_reassigned', v_moved,
                            'rows_unchanged', coalesce(p_unchanged, 0));
end $$;

-- Архивирование / восстановление: архивировать можно только супервайзера без представителей
create or replace function public.set_supervisor_status(p_supervisor_id text, p_status text, p_actor text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_change uuid; v_old text;
begin
  if coalesce(btrim(p_actor), '') = '' then raise exception 'ACTOR_REQUIRED' using errcode = '22023'; end if;
  if p_status not in ('active', 'archived') then raise exception 'BAD_STATUS' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('public.apply_supervisor_changes'));
  select status into v_old from supervisors where supervisor_id = p_supervisor_id for update;
  if not found then raise exception 'SUPERVISOR_NOT_FOUND:%', p_supervisor_id using errcode = 'P0002'; end if;
  if p_status = 'archived' and exists (select 1 from reps where supervisor_id = p_supervisor_id) then
    raise exception 'SUPERVISOR_HAS_REPS:%', p_supervisor_id using errcode = '22023';
  end if;
  if v_old = p_status then return jsonb_build_object('changed', false, 'status', v_old); end if;
  update supervisors set status = p_status, updated_at = now() where supervisor_id = p_supervisor_id;
  insert into supervisor_change_log (source, changed_by, supervisors_updated) values ('status', p_actor, 1)
  returning change_id into v_change;
  return jsonb_build_object('changed', true, 'status', p_status, 'change_id', v_change);
end $$;

revoke all on function public.apply_supervisor_changes(jsonb, jsonb, text, text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.set_supervisor_status(text, text, text) from public, anon, authenticated;
do $$ begin
  grant execute on function public.apply_supervisor_changes(jsonb, jsonb, text, text, text, integer, integer) to service_role;
  grant execute on function public.set_supervisor_status(text, text, text) to service_role;
exception when undefined_object then null; end $$;   -- локальный Postgres без роли service_role

commit;
