// Клиент Supabase + единый слой доступа к данным.
// Ключ берётся из SUPABASE_SERVICE_ROLE_KEY, SUPABASE_SECRET_KEY или SUPABASE_SERVICE_KEY (что задано).
// Если SUPABASE_URL не задан — локальный режим:
// данные читаются из data/, submission/ и ml/export_web.json, события живут в памяти.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { parse } from 'csv-parse/sync';
import { UserFacingError } from './errors.js';
import type {
  FieldEvent, FieldStatus, Outlet, OutletCategory, PlanItem, RecordResult, Rep, Sku,
} from './types.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const url = process.env.SUPABASE_URL?.trim();
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_KEY)?.trim();
if (url && !key) {
  // Раньше здесь был тихий переход в локальный режим — из-за этого отметки «не сохранялись».
  throw new Error(
    'Задан SUPABASE_URL, но нет серверного ключа. Добавьте в backend/.env одну из переменных: ' +
      'SUPABASE_SERVICE_ROLE_KEY (или SUPABASE_SECRET_KEY) — secret/service_role ключ из Supabase → Settings → API.',
  );
}
export const supabase: SupabaseClient | null =
  url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
export const MODE: 'supabase' | 'local' = supabase ? 'supabase' : 'local';

// ---------------------------------------------------------------------------
// Чтение исходных файлов (используется seed.ts и локальным режимом)
// ---------------------------------------------------------------------------
export function readCsv<T = Record<string, string>>(rel: string): T[] {
  const p = path.join(ROOT, rel);
  return parse(fs.readFileSync(p), { columns: true, skip_empty_lines: true, bom: true }) as T[];
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export interface SourceBundle {
  reps: Rep[];
  skus: Sku[];
  outlets: Outlet[];
  plan: PlanItem[];
  categories: OutletCategory[];
  report: Record<string, unknown>;
}

export function loadSourceFiles(): SourceBundle {
  const web = JSON.parse(fs.readFileSync(path.join(ROOT, 'ml', 'export_web.json'), 'utf-8'));
  const enrich = new Map<string, any>(web.outlets_enrichment.map((o: any) => [o.outlet_id, o]));
  const newMeta = new Map<string, any>(
    web.plan_new_meta.map((m: any) => [`${m.rep_id}|${m.outlet_id}|${m.sku_id}`, m]),
  );

  const reps: Rep[] = readCsv<any>('data/reps.csv').map((r) => ({
    rep_id: r.rep_id, rep_name: r.rep_name, supervisor_id: r.supervisor_id,
  }));
  const skus: Sku[] = readCsv<any>('data/skus.csv').map((s) => ({
    sku_id: s.sku_id,
    name: s.name,
    sku_group: s.sku_group ?? s.group,
    price_kzt: Number(s.price_kzt),
    weight_kg: Number(s.weight_kg),
    min_pack: Number(s.min_pack),
  }));
  const outlets: Outlet[] = readCsv<any>('data/outlets.csv').map((o) => {
    const e = enrich.get(o.outlet_id) ?? {};
    const checkouts = num(o.checkouts);
    return {
      outlet_id: o.outlet_id,
      type: o.type || null,
      area_m2: num(o.area_m2),
      checkouts: checkouts === null ? null : Math.round(checkouts),
      district: o.district || null,
      locality: o.locality || null,
      is_key_account: ['1', 'true', 'True'].includes(String(o.is_key_account)),
      opened_at: o.opened_at || null,
      rep_id: o.rep_id,
      monthly_revenue_kzt: e.monthly_revenue_kzt ?? 0,
      n_orders_total: e.n_orders_total ?? 0,
      n_active_skus: e.n_active_skus ?? 0,
      basket_shares: e.basket_shares ?? {},
      calibration_weight: e.calibration_weight ?? 1,
      similar_outlets: e.similar_outlets ?? [],
    };
  });
  const plan: PlanItem[] = readCsv<any>('submission/plan.csv').map((p, i) => {
    const m = newMeta.get(`${p.rep_id}|${p.outlet_id}|${p.sku_id}`);
    const action = p.action as PlanItem['action'];
    const amount = Number(p.amount_kzt);
    return {
      id: i + 1,
      rep_id: p.rep_id,
      outlet_id: p.outlet_id,
      sku_id: p.sku_id,
      action,
      units: Number(p.units),
      amount_kzt: amount,
      kg: Number(p.kg),
      prob_pass_min_pack: action === 'new' ? (m?.prob_pass_min_pack ?? null) : action === 'current' ? 1 : 0,
      expected_value_kzt: action === 'new' ? (m?.expected_value_kzt ?? null) : action === 'current' ? amount : 0,
      reason: p.reason || null,
      is_active: true,
    };
  });
  const categories: OutletCategory[] = readCsv<OutletCategory>('submission/categories.csv');
  const report = {
    ...web.model_report,
    clean_stats: web.clean_stats,
    winter_seasonality: web.winter_seasonality,
    generated_at_utc: web.generated_at_utc,
  };
  return { reps, skus, outlets, plan, categories, report };
}

// ---------------------------------------------------------------------------
// Репозиторий: одинаковый интерфейс для Supabase и локального режима
// ---------------------------------------------------------------------------
export interface Repo {
  reps(): Promise<Rep[]>;
  skus(): Promise<Sku[]>;
  outlet(id: string): Promise<Outlet | null>;
  outletsByIds(ids: string[]): Promise<Outlet[]>;
  /** Число точек у каждого ТП (outlets.rep_id). */
  outletCountsByRep(): Promise<Map<string, number>>;
  searchOutlets(q: string, limit?: number): Promise<Outlet[]>;
  planByReps(repIds: string[], actions?: PlanItem['action'][]): Promise<PlanItem[]>;
  planByOutlet(outletId: string): Promise<PlanItem[]>;
  planItem(id: number): Promise<PlanItem | null>;
  categories(outletId: string): Promise<OutletCategory[]>;
  report(): Promise<Record<string, any>>;
  events(repIds: string[], limit?: number): Promise<FieldEvent[]>;
  /** Последняя отметка по строке плана. */
  lastEventForItem(planItemId: number): Promise<FieldEvent | null>;
  /**
   * Атомарная запись отметки без дублей: повтор нажатия (callbackId) или тот же статус новую строку не создают.
   * Supabase — функция record_field_event (блокировка в базе), локально — блокировка в процессе сервера.
   */
  recordEvent(planItemId: number, status: FieldStatus, meta: EventMeta): Promise<RecordResult>;
  /** Время последнего обновления данных модели и последней отметки. */
  freshness(): Promise<{ data_updated_at: string | null; last_event_at: string | null }>;
}

export interface EventMeta {
  tgUserId?: number | null;
  callbackId?: string | null;
  note?: string | null;
}

/** Публичные поля отметки — то, что видит сайт. Служебные данные Telegram хранятся отдельно. */
export const EVENT_COLUMNS = 'id, plan_item_id, rep_id, outlet_id, sku_id, status, note, created_at';

const ITEM_ERRORS: Record<string, string> = {
  PLAN_ITEM_NOT_FOUND: 'Эта строка плана не найдена. Откройте план заново.',
  PLAN_ITEM_INACTIVE: 'Эта рекомендация устарела (план обновили). Откройте план заново.',
  PLAN_ITEM_NOT_NEW: 'Отметки ставятся только по новым постановкам.',
};
function itemError(code: string): UserFacingError {
  return new UserFacingError(ITEM_ERRORS[code] ?? code, code === 'PLAN_ITEM_NOT_FOUND' ? 404 : 409);
}

const PAGE = 1000;
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

function supabaseRepo(db: SupabaseClient): Repo {
  const one = async <T>(q: PromiseLike<{ data: T | null; error: any }>) => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  };
  return {
    reps: async () => (await one(db.from('reps').select('*').order('rep_id'))) as Rep[],
    skus: async () => (await one(db.from('skus').select('*').order('sku_id'))) as Sku[],
    outlet: async (id) => (await one(db.from('outlets').select('*').eq('outlet_id', id).maybeSingle())) as Outlet | null,
    outletsByIds: async (ids) =>
      ids.length ? ((await one(db.from('outlets').select('*').in('outlet_id', ids))) as Outlet[]) : [],
    outletCountsByRep: async () => {
      const rows = await fetchAll<{ rep_id: string }>((from, to) => db.from('outlets').select('rep_id').order('outlet_id').range(from, to));
      const m = new Map<string, number>();
      for (const r of rows) m.set(r.rep_id, (m.get(r.rep_id) ?? 0) + 1);
      return m;
    },
    searchOutlets: async (q, limit = 10) =>
      (await one(db.from('outlets').select('*').ilike('outlet_id', `%${q}%`).order('outlet_id').limit(limit))) as Outlet[],
    planByReps: (repIds, actions) =>
      fetchAll<PlanItem>((from, to) => {
        let q = db.from('plan_items').select('*').in('rep_id', repIds).eq('is_active', true);
        if (actions?.length) q = q.in('action', actions);
        return q.order('id').range(from, to);
      }),
    planByOutlet: async (outletId) =>
      (await one(db.from('plan_items').select('*').eq('outlet_id', outletId).eq('is_active', true))) as PlanItem[],
    planItem: async (id) => (await one(db.from('plan_items').select('*').eq('id', id).maybeSingle())) as PlanItem | null,
    categories: async (outletId) =>
      (await one(db.from('outlet_sku_categories').select('*').eq('outlet_id', outletId))) as OutletCategory[],
    report: async () => ((await one(db.from('model_report').select('payload').order('updated_at', { ascending: false }).limit(1).maybeSingle())) as any)?.payload ?? {},
    events: async (repIds, limit = 200) =>
      (await one(
        db.from('field_events').select(EVENT_COLUMNS).in('rep_id', repIds).order('created_at', { ascending: false }).limit(limit),
      )) as FieldEvent[],
    lastEventForItem: async (id) =>
      (await one(
        db.from('field_events').select(EVENT_COLUMNS).eq('plan_item_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
      )) as FieldEvent | null,
    recordEvent: async (planItemId, status, meta) => {
      const { data, error } = await db.rpc('record_field_event', {
        p_plan_item_id: planItemId,
        p_status: status,
        p_tg_user_id: meta.tgUserId ?? null,
        p_tg_callback_id: meta.callbackId ?? null,
        p_note: meta.note ?? null,
      });
      if (error) {
        const code = Object.keys(ITEM_ERRORS).find((c) => error.message.includes(c));
        if (code) throw itemError(code);
        throw new Error(error.message);
      }
      const res = data as { event: FieldEvent & Record<string, unknown>; duplicate: boolean };
      return { event: publicEvent(res.event), duplicate: res.duplicate };
    },
    freshness: async () => {
      const [rep, ev] = await Promise.all([
        one(db.from('model_report').select('updated_at').order('updated_at', { ascending: false }).limit(1).maybeSingle()),
        one(db.from('field_events').select('created_at').order('created_at', { ascending: false }).limit(1).maybeSingle()),
      ]);
      return {
        data_updated_at: (rep as any)?.updated_at ?? null,
        last_event_at: (ev as any)?.created_at ?? null,
      };
    },
  };
}

function localRepo(): Repo {
  const src = loadSourceFiles();
  const outletMap = new Map(src.outlets.map((o) => [o.outlet_id, o]));
  const planById = new Map(src.plan.map((p) => [p.id, p]));
  const catsByOutlet = new Map<string, OutletCategory[]>();
  for (const c of src.categories) {
    const arr = catsByOutlet.get(c.outlet_id) ?? [];
    arr.push(c);
    catsByOutlet.set(c.outlet_id, arr);
  }
  const events: FieldEvent[] = [];
  const callbacks = new Map<string, FieldEvent>(); // служебные данные Telegram — отдельно от публичных отметок
  const locks = new Map<number, Promise<unknown>>();
  const withItemLock = async <T>(id: number, fn: () => Promise<T>): Promise<T> => {
    const run = (locks.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
    locks.set(id, run);
    try { return await run; } finally { if (locks.get(id) === run) locks.delete(id); }
  };
  let seq = 0;
  return {
    reps: async () => src.reps,
    skus: async () => src.skus,
    outlet: async (id) => outletMap.get(id) ?? null,
    outletsByIds: async (ids) => ids.map((i) => outletMap.get(i)).filter(Boolean) as Outlet[],
    outletCountsByRep: async () => {
      const m = new Map<string, number>();
      for (const o of src.outlets) m.set(o.rep_id, (m.get(o.rep_id) ?? 0) + 1);
      return m;
    },
    searchOutlets: async (q, limit = 10) =>
      src.outlets.filter((o) => o.outlet_id.toLowerCase().includes(q.toLowerCase())).slice(0, limit),
    planByReps: async (repIds, actions) =>
      src.plan.filter((p) => repIds.includes(p.rep_id) && (!actions || actions.includes(p.action))),
    planByOutlet: async (id) => src.plan.filter((p) => p.outlet_id === id),
    planItem: async (id) => planById.get(id) ?? null,
    categories: async (id) => catsByOutlet.get(id) ?? [],
    report: async () => src.report,
    events: async (repIds, limit = 200) => events.filter((e) => repIds.includes(e.rep_id)).slice(0, limit),
    lastEventForItem: async (id) => events.find((e) => e.plan_item_id === id) ?? null,
    recordEvent: (planItemId, status, meta) =>
      withItemLock(planItemId, async () => {
        if (meta.callbackId && callbacks.has(meta.callbackId)) return { event: callbacks.get(meta.callbackId)!, duplicate: true };
        const item = planById.get(planItemId);
        if (!item) throw itemError('PLAN_ITEM_NOT_FOUND');
        if (item.action !== 'new') throw itemError('PLAN_ITEM_NOT_NEW');
        if (item.is_active === false) throw itemError('PLAN_ITEM_INACTIVE');
        const last = events.find((e) => e.plan_item_id === planItemId);
        if (last && last.status === status) return { event: last, duplicate: true };
        const ev: FieldEvent = {
          id: ++seq, plan_item_id: item.id, rep_id: item.rep_id, outlet_id: item.outlet_id, sku_id: item.sku_id,
          status, note: meta.note ?? null, created_at: new Date().toISOString(),
        };
        events.unshift(ev);
        if (meta.callbackId) callbacks.set(meta.callbackId, ev);
        return { event: ev, duplicate: false };
      }),
    freshness: async () => ({
      data_updated_at: (src.report as any)?.generated_at_utc ?? null,
      last_event_at: events[0]?.created_at ?? null,
    }),
  };
}

function publicEvent(e: FieldEvent & Record<string, unknown>): FieldEvent {
  const { id, plan_item_id, rep_id, outlet_id, sku_id, status, note, created_at } = e;
  return { id, plan_item_id, rep_id, outlet_id, sku_id, status, note, created_at };
}

let _repo: Repo | null = null;
export function repo(): Repo {
  if (!_repo) _repo = supabase ? supabaseRepo(supabase) : localRepo();
  return _repo;
}

/**
 * Локальный режим для отдельного процесса (бот): отметки хранит сервер API, поэтому читаем их оттуда,
 * иначе бот не видит собственных отметок. В режиме Supabase ничего не меняет.
 */
export function useRemoteEvents(apiUrl: string) {
  if (supabase) return;
  const base = repo();
  const api = apiUrl.replace(/\/$/, '');
  const fetchEvents = async (repIds: string[], limit: number): Promise<FieldEvent[]> => {
    const q = new URLSearchParams({ repIds: repIds.join(','), limit: String(limit) });
    try {
      const res = await fetch(`${api}/api/events?${q}`);
      if (!res.ok) throw new Error(`API /api/events ${res.status}`);
      return (await res.json()) as FieldEvent[];
    } catch {
      return []; // сервер не запущен — покажем план без статусов; ошибку сохранения увидим при нажатии
    }
  };
  _repo = {
    ...base,
    events: (repIds, limit = 200) => fetchEvents(repIds, limit),
    lastEventForItem: async (id) => {
      const item = await base.planItem(id);
      if (!item) return null;
      return (await fetchEvents([item.rep_id], 500)).find((e) => e.plan_item_id === id) ?? null;
    },
  };
}
