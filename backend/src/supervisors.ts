// Супервайзеры: чтение состава команд и атомарные изменения (CSV, ручное добавление, переназначение).
// Supabase — функции apply_supervisor_changes / set_supervisor_status (одна транзакция);
// локальный режим — то же в памяти сервера с сохранением в backend/.local/supervisors.json.
// Текущее закрепление ТП всегда в reps.supervisor_id: его используют сайт, бот и сводки.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, repo, supabase } from './supabase.js';
import { UserFacingError } from './errors.js';
import {
  buildPreview, hashPlan, repIdError, supervisorIdError, supervisorNameError,
  type Plan, type Preview, type RepRow, type SupervisorRow, type SupervisorStatus, type TeamState,
} from './supervisor-csv.js';

export interface ApplyMeta { actor: string; source: 'csv' | 'manual' | 'reassign'; fileName?: string | null; rowsTotal?: number }
export interface ApplyResult { change_id: string; supervisors_created: number; supervisors_updated: number; reps_reassigned: number; rows_unchanged: number }
export interface ChangeLogRow {
  change_id: string; source: string; changed_by: string; file_name: string | null; rows_total: number;
  supervisors_created: number; supervisors_updated: number; reps_reassigned: number; rows_unchanged: number; created_at: string;
}
export interface HistoryRow { rep_id: string; from_supervisor_id: string | null; to_supervisor_id: string; changed_by: string; changed_at: string }
interface SupervisorMeta { created_at: string | null; updated_at: string | null }

interface TeamStore {
  state(): Promise<TeamState & { meta: Map<string, SupervisorMeta> }>;
  apply(plan: Plan, meta: ApplyMeta): Promise<ApplyResult>;
  setStatus(id: string, status: SupervisorStatus, actor: string): Promise<{ changed: boolean; status: string }>;
  changes(limit: number): Promise<ChangeLogRow[]>;
  history(supervisorId: string, limit: number): Promise<HistoryRow[]>;
}

const ERRORS: [RegExp, (m: RegExpMatchArray) => UserFacingError][] = [
  [/SUPERVISOR_EXISTS:(\S+)/, (m) => new UserFacingError(`Супервайзер ${m[1]} уже существует.`, 409)],
  [/SUPERVISOR_NOT_FOUND:(\S+)/, (m) => new UserFacingError(`Супервайзер ${m[1]} не найден.`, 404)],
  [/SUPERVISOR_ARCHIVED:(\S+)/, (m) => new UserFacingError(`Супервайзер ${m[1]} в архиве — сначала восстановите его.`, 409)],
  [/SUPERVISOR_HAS_REPS:(\S+)/, (m) => new UserFacingError(`У ${m[1]} есть представители — сначала переназначьте их.`, 409)],
  [/REP_NOT_FOUND:(\S+)/, (m) => new UserFacingError(`Представитель ${m[1]} не найден.`, 404)],
  [/STALE_(?:REP|SUPERVISOR):(\S+)/, (m) => new UserFacingError(`Данные ${m[1]} изменились после проверки. Обновите страницу и проверьте заново — ничего не сохранено.`, 409)],
];
function mapDbError(message: string): Error {
  for (const [re, make] of ERRORS) {
    const m = message.match(re);
    if (m) return make(m);
  }
  return new Error(message);
}

// ---------------------------------------------------------------------------
// Supabase
// ---------------------------------------------------------------------------
function supabaseStore(): TeamStore {
  const db = supabase!;
  return {
    async state() {
      const [sv, reps] = await Promise.all([
        db.from('supervisors').select('supervisor_id, supervisor_name, status, created_at, updated_at').order('supervisor_id'),
        db.from('reps').select('rep_id, rep_name, supervisor_id').order('rep_id'),
      ]);
      if (sv.error) throw new Error(sv.error.message);
      if (reps.error) throw new Error(reps.error.message);
      const meta = new Map<string, SupervisorMeta>((sv.data ?? []).map((s: any) => [s.supervisor_id, { created_at: s.created_at, updated_at: s.updated_at }]));
      return {
        supervisors: (sv.data ?? []).map(({ supervisor_id, supervisor_name, status }: any) => ({ supervisor_id, supervisor_name, status })),
        reps: (reps.data ?? []) as RepRow[],
        meta,
      };
    },
    async apply(plan, meta) {
      const { data, error } = await db.rpc('apply_supervisor_changes', {
        p_supervisors: plan.supervisors, p_assignments: plan.assignments, p_actor: meta.actor, p_source: meta.source,
        p_file_name: meta.fileName ?? null, p_rows_total: meta.rowsTotal ?? 0, p_unchanged: plan.unchanged,
      });
      if (error) throw mapDbError(error.message);
      return data as ApplyResult;
    },
    async setStatus(id, status, actor) {
      const { data, error } = await db.rpc('set_supervisor_status', { p_supervisor_id: id, p_status: status, p_actor: actor });
      if (error) throw mapDbError(error.message);
      return data as { changed: boolean; status: string };
    },
    async changes(limit) {
      const { data, error } = await db.from('supervisor_change_log').select('*').order('created_at', { ascending: false }).limit(limit);
      if (error) throw new Error(error.message);
      return (data ?? []) as ChangeLogRow[];
    },
    async history(id, limit) {
      const { data, error } = await db.from('rep_supervisor_history')
        .select('rep_id, from_supervisor_id, to_supervisor_id, changed_by, changed_at')
        .or(`from_supervisor_id.eq.${id},to_supervisor_id.eq.${id}`)
        .order('changed_at', { ascending: false }).limit(limit);
      if (error) throw new Error(error.message);
      return (data ?? []) as HistoryRow[];
    },
  };
}

// ---------------------------------------------------------------------------
// Локальный режим: состояние в памяти + файл; изменения применяются целиком или не применяются
// ---------------------------------------------------------------------------
interface LocalState {
  supervisors: (SupervisorRow & SupervisorMeta)[];
  assignments: Record<string, string>;   // rep_id → supervisor_id (поверх data/reps.csv)
  changes: ChangeLogRow[];
  history: HistoryRow[];
}

function localStore(dir: string): TeamStore {
  const file = path.join(dir, 'supervisors.json');
  let st: LocalState | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.catch(() => undefined).then(fn);
    queue = run;
    return run;
  };

  async function load(): Promise<LocalState> {
    if (st) return st;
    const reps = await repo().reps();
    let saved: Partial<LocalState> = {};
    try { saved = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
    const supervisors = saved.supervisors ?? [...new Set(reps.map((r) => r.supervisor_id))].sort()
      .map((id) => ({ supervisor_id: id, supervisor_name: id, status: 'active' as const, created_at: null, updated_at: null })); // дата неизвестна
    st = { supervisors, assignments: saved.assignments ?? {}, changes: saved.changes ?? [], history: saved.history ?? [] };
    for (const r of reps) if (st.assignments[r.rep_id]) r.supervisor_id = st.assignments[r.rep_id]; // сводки видят переназначения
    return st;
  }
  function persist(next: LocalState) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, file);
  }

  return {
    async state() {
      const s = await load();
      const reps = (await repo().reps()).map(({ rep_id, rep_name, supervisor_id }) => ({ rep_id, rep_name, supervisor_id }));
      return {
        supervisors: s.supervisors.map(({ supervisor_id, supervisor_name, status }) => ({ supervisor_id, supervisor_name, status })),
        reps,
        meta: new Map(s.supervisors.map((x) => [x.supervisor_id, { created_at: x.created_at, updated_at: x.updated_at }])),
      };
    },
    apply: (plan, meta) => serial(async () => {
      const cur = await load();
      const reps = await repo().reps();
      const next: LocalState = structuredClone(cur);
      const now = new Date().toISOString();
      const change_id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      let created = 0, updated = 0, moved = 0;
      const byId = (id: string) => next.supervisors.find((s) => s.supervisor_id === id);
      for (const s of plan.supervisors) {
        const db = byId(s.supervisor_id);
        if (s.action === 'create') {
          if (db) throw mapDbError(`SUPERVISOR_EXISTS:${s.supervisor_id}`);
          next.supervisors.push({ supervisor_id: s.supervisor_id, supervisor_name: s.supervisor_name, status: 'active', created_at: now, updated_at: now });
          created++;
        } else {
          if (!db) throw mapDbError(`SUPERVISOR_NOT_FOUND:${s.supervisor_id}`);
          if (db.status !== 'active') throw mapDbError(`SUPERVISOR_ARCHIVED:${s.supervisor_id}`);
          if (s.action === 'rename') {
            if (db.supervisor_name !== s.expected_name) throw mapDbError(`STALE_SUPERVISOR:${s.supervisor_id}`);
            db.supervisor_name = s.supervisor_name;
            db.updated_at = now;
            updated++;
          }
        }
      }
      const moves: HistoryRow[] = [];
      for (const a of plan.assignments) {
        const rep = reps.find((r) => r.rep_id === a.rep_id);
        if (!rep) throw mapDbError(`REP_NOT_FOUND:${a.rep_id}`);
        const current = next.assignments[a.rep_id] ?? rep.supervisor_id;
        if (current !== a.from_supervisor_id) throw mapDbError(`STALE_REP:${a.rep_id}`);
        const target = byId(a.to_supervisor_id);
        if (!target) throw mapDbError(`SUPERVISOR_NOT_FOUND:${a.to_supervisor_id}`);
        if (target.status !== 'active') throw mapDbError(`SUPERVISOR_ARCHIVED:${a.to_supervisor_id}`);
        if (current === a.to_supervisor_id) continue;
        next.assignments[a.rep_id] = a.to_supervisor_id;
        moves.push({ rep_id: a.rep_id, from_supervisor_id: current, to_supervisor_id: a.to_supervisor_id, changed_by: meta.actor, changed_at: now });
        for (const id of [current, a.to_supervisor_id]) { const s = byId(id); if (s) s.updated_at = now; }
        moved++;
      }
      const result: ApplyResult = { change_id, supervisors_created: created, supervisors_updated: updated, reps_reassigned: moved, rows_unchanged: plan.unchanged };
      next.history.unshift(...moves);
      next.changes.unshift({
        change_id, source: meta.source, changed_by: meta.actor, file_name: meta.fileName ?? null, rows_total: meta.rowsTotal ?? 0,
        supervisors_created: created, supervisors_updated: updated, reps_reassigned: moved, rows_unchanged: plan.unchanged, created_at: now,
      });
      persist(next);           // сначала файл: если запись не удалась, память и сводки не меняются
      st = next;
      for (const r of reps) if (next.assignments[r.rep_id]) r.supervisor_id = next.assignments[r.rep_id];
      return result;
    }),
    setStatus: (id, status, actor) => serial(async () => {
      const cur = await load();
      const reps = await repo().reps();
      const next: LocalState = structuredClone(cur);
      const s = next.supervisors.find((x) => x.supervisor_id === id);
      if (!s) throw mapDbError(`SUPERVISOR_NOT_FOUND:${id}`);
      if (status === 'archived' && reps.some((r) => r.supervisor_id === id)) throw mapDbError(`SUPERVISOR_HAS_REPS:${id}`);
      if (s.status === status) return { changed: false, status };
      const now = new Date().toISOString();
      s.status = status;
      s.updated_at = now;
      next.changes.unshift({
        change_id: `local-${Date.now()}`, source: 'status', changed_by: actor, file_name: null, rows_total: 0,
        supervisors_created: 0, supervisors_updated: 1, reps_reassigned: 0, rows_unchanged: 0, created_at: now,
      });
      persist(next);
      st = next;
      return { changed: true, status };
    }),
    async changes(limit) { return (await load()).changes.slice(0, limit); },
    async history(id, limit) {
      return (await load()).history.filter((h) => h.from_supervisor_id === id || h.to_supervisor_id === id).slice(0, limit);
    },
  };
}

let _store: TeamStore | null = null;
function store(): TeamStore {
  if (!_store) _store = supabase ? supabaseStore() : localStore(process.env.LOCAL_STATE_DIR || path.join(ROOT, 'backend', '.local'));
  return _store;
}

// ---------------------------------------------------------------------------
// Операции (права администратора проверяет server.ts до вызова)
// ---------------------------------------------------------------------------
export async function listSupervisors() {
  const s = await store().state();
  const outlets = await outletCounts();
  const rows = s.supervisors.map((sv) => {
    const reps = s.reps.filter((r) => r.supervisor_id === sv.supervisor_id);
    return {
      ...sv,
      reps: reps.map((r) => r.rep_id),
      reps_count: reps.length,
      outlets_count: reps.reduce((n, r) => n + (outlets.get(r.rep_id) ?? 0), 0),
      updated_at: s.meta.get(sv.supervisor_id)?.updated_at ?? null,
    };
  });
  const last = rows.map((r) => r.updated_at).filter(Boolean).sort().at(-1) ?? null;
  return { supervisors: rows, updated_at: last, loaded_at: new Date().toISOString() };
}

let outletCache: { at: number; map: Map<string, number> } | null = null;
/** Точки закреплены за ТП (outlets.rep_id): переназначение ТП переносит их вместе с ним. */
async function outletCounts(): Promise<Map<string, number>> {
  if (!outletCache || Date.now() - outletCache.at > 60_000) outletCache = { at: Date.now(), map: await repo().outletCountsByRep() };
  return outletCache.map;
}

export async function supervisorCard(id: string) {
  const s = await store().state();
  const sv = s.supervisors.find((x) => x.supervisor_id === id);
  if (!sv) return null;
  const outlets = await outletCounts();
  return {
    ...sv,
    created_at: s.meta.get(id)?.created_at ?? null,
    updated_at: s.meta.get(id)?.updated_at ?? null,
    reps: s.reps.filter((r) => r.supervisor_id === id).map((r) => ({ ...r, outlets_count: outlets.get(r.rep_id) ?? 0 })),
  };
}

/** Представители, которых можно назначить новому супервайзеру без переназначения: их супервайзер в архиве или отсутствует. */
export async function freeReps() {
  const s = await store().state();
  const active = new Set(s.supervisors.filter((x) => x.status === 'active').map((x) => x.supervisor_id));
  return s.reps.filter((r) => !active.has(r.supervisor_id));
}

export async function previewCsv(bytes: Uint8Array, fileName: string): Promise<Preview> {
  return buildPreview(bytes, fileName, await store().state());
}

export async function commitCsv(bytes: Uint8Array, fileName: string, planHash: string, confirmReassign: boolean, actor: string) {
  const preview = buildPreview(bytes, fileName, await store().state()); // повторная проверка на сервере
  if (!preview.can_commit) {
    throw Object.assign(new UserFacingError('В файле есть ошибки — импорт не выполнен. Исправьте файл и проверьте заново.', 422), { preview });
  }
  if (preview.plan_hash !== planHash) {
    throw new UserFacingError('Данные изменились после проверки (или файл другой). Проверьте файл заново — ничего не сохранено.', 409);
  }
  if (preview.requires_reassign_confirmation && !confirmReassign) {
    throw new UserFacingError(`Импорт переназначит ${preview.reassign.length} представителей — подтвердите переназначение.`, 400);
  }
  const result = await store().apply(preview.plan, { actor, source: 'csv', fileName, rowsTotal: preview.file.rows });
  return { result, preview };
}

export interface ManualInput { supervisor_id: string; supervisor_name: string; rep_ids: string[] }

/** Ручное добавление: только свободные представители; при любом конфликте ничего не сохраняется. */
export async function createSupervisor(input: ManualInput, actor: string, dryRun: boolean) {
  const s = await store().state();
  const id = String(input.supervisor_id ?? '').trim();
  const name = String(input.supervisor_name ?? '').trim().replace(/\s+/g, ' ');
  const repIds = [...new Set((Array.isArray(input.rep_ids) ? input.rep_ids : []).map((x) => String(x).trim()))];
  const errors: { field: string; value: string; reason: string }[] = [];
  const idErr = supervisorIdError(id);
  if (idErr) errors.push({ field: 'supervisor_id', value: id, reason: idErr });
  else if (s.supervisors.some((x) => x.supervisor_id === id)) errors.push({ field: 'supervisor_id', value: id, reason: `${id} уже существует` });
  const nameErr = supervisorNameError(name);
  if (nameErr) errors.push({ field: 'supervisor_name', value: name, reason: nameErr });
  const known = new Set(s.reps.map((r) => r.rep_id));
  const active = new Set(s.supervisors.filter((x) => x.status === 'active').map((x) => x.supervisor_id));
  const assignments: Plan['assignments'] = [];
  for (const repId of repIds) {
    const err = repIdError(repId, known);
    if (err) { errors.push({ field: 'rep_ids', value: repId, reason: err }); continue; }
    const rep = s.reps.find((r) => r.rep_id === repId)!;
    if (active.has(rep.supervisor_id)) {
      errors.push({ field: 'rep_ids', value: repId, reason: `${repId} уже закреплён за активным ${rep.supervisor_id} — используйте переназначение` });
      continue;
    }
    assignments.push({ rep_id: repId, from_supervisor_id: rep.supervisor_id, to_supervisor_id: id });
  }
  const plan: Plan = { supervisors: [{ supervisor_id: id, supervisor_name: name, action: 'create' }], assignments, unchanged: 0 };
  if (errors.length) throw Object.assign(new UserFacingError(errors.map((e) => e.reason).join('; '), 422), { errors });
  if (dryRun) return { dry_run: true, plan, plan_hash: hashPlan(plan) };
  const result = await store().apply(plan, { actor, source: 'manual', rowsTotal: Math.max(1, repIds.length) });
  return { dry_run: false, result, plan };
}

export async function reassignRep(repId: string, toId: string, expectedFrom: string, actor: string) {
  const s = await store().state();
  const rep = s.reps.find((r) => r.rep_id === repId);
  if (!rep) throw new UserFacingError(`Представитель ${repId} не найден.`, 404);
  const target = s.supervisors.find((x) => x.supervisor_id === toId);
  if (!target) throw new UserFacingError(`Супервайзер ${toId} не найден.`, 404);
  if (target.status !== 'active') throw new UserFacingError(`${toId} в архиве — сначала восстановите его.`, 409);
  if (rep.supervisor_id !== expectedFrom) {
    throw new UserFacingError(`${repId} уже закреплён за ${rep.supervisor_id}, а не за ${expectedFrom}. Обновите страницу.`, 409);
  }
  if (rep.supervisor_id === toId) return { changed: false, rep_id: repId, supervisor_id: toId };
  const keep = s.supervisors.find((x) => x.supervisor_id === toId)!;
  const plan: Plan = {
    supervisors: [{ supervisor_id: toId, supervisor_name: keep.supervisor_name, action: 'keep', expected_name: keep.supervisor_name }],
    assignments: [{ rep_id: repId, from_supervisor_id: expectedFrom, to_supervisor_id: toId }],
    unchanged: 0,
  };
  const result = await store().apply(plan, { actor, source: 'reassign', rowsTotal: 1 });
  return { changed: true, rep_id: repId, from_supervisor_id: expectedFrom, supervisor_id: toId, result };
}

export const setSupervisorStatus = (id: string, status: SupervisorStatus, actor: string) => store().setStatus(id, status, actor);
export const supervisorChanges = (limit = 20) => store().changes(limit);
export const supervisorHistory = (id: string, limit = 30) => store().history(id, limit);
export const teamState = () => store().state();
