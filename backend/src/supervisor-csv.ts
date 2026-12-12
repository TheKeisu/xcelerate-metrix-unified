// Разбор и проверка CSV супервайзеров. Чистые функции без доступа к базе — используются сервером
// (единственная проверка, которой можно доверять) и тестами.
//
// Формат: supervisor_id,supervisor_name,rep_id — одна строка = один представитель у одного супервайзера.
// Поддерживаются разделители «,» и «;», UTF-8 с BOM и без. Другие кодировки — ошибка с номером строки.
import crypto from 'node:crypto';

export const CSV_COLUMNS = ['supervisor_id', 'supervisor_name', 'rep_id'] as const;
export const CSV_TEMPLATE = 'supervisor_id,supervisor_name,rep_id\r\nSV6,Аружан,R01\r\nSV6,Аружан,R02\r\nSV7,Данияр,R03\r\n';
export const MAX_CSV_BYTES = 512 * 1024;
export const MAX_CSV_ROWS = 5000;

export const SUPERVISOR_ID_RE = /^SV[1-9][0-9]{0,2}$/;
export const REP_ID_RE = /^R[0-9]{2,3}$/;

export type SupervisorStatus = 'active' | 'archived';
export interface SupervisorRow { supervisor_id: string; supervisor_name: string; status: SupervisorStatus }
export interface RepRow { rep_id: string; rep_name: string; supervisor_id: string }
/** Текущее состояние базы, против которого проверяется файл. */
export interface TeamState { supervisors: SupervisorRow[]; reps: RepRow[] }

export interface Issue { line: number | null; field?: string; value?: string; reason: string }
export interface SupervisorChange { supervisor_id: string; supervisor_name: string; action: 'create' | 'rename' | 'keep'; expected_name?: string }
export interface Assignment { rep_id: string; from_supervisor_id: string; to_supervisor_id: string }

export interface ParsedLine { line: number; supervisor_id: string; supervisor_name: string; rep_id: string }

export interface Plan {
  supervisors: SupervisorChange[];
  assignments: Assignment[];   // только реальные переназначения (from ≠ to)
  unchanged: number;           // строк без изменений
}

export interface LineResult extends ParsedLine { result: 'error' | 'skipped' | 'unchanged' | 'reassign'; reason: string }

export interface Preview {
  file: {
    name: string; bytes: number; rows: number; delimiter: ',' | ';' | null; bom: boolean;
    columns: string[]; ignored_columns: string[];
  };
  errors: Issue[];
  warnings: Issue[];
  supervisors: {
    create: { supervisor_id: string; supervisor_name: string; reps: string[] }[];
    rename: { supervisor_id: string; from_name: string; to_name: string }[];
    unchanged: string[];
  };
  reassign: { line: number; rep_id: string; rep_name: string; from_supervisor_id: string; to_supervisor_id: string }[];
  unchanged_rows: number;
  lines: LineResult[];
  can_commit: boolean;
  requires_reassign_confirmation: boolean;
  has_changes: boolean;
  plan: Plan;
  plan_hash: string;
}

// ---------------------------------------------------------------------------
// Общие проверки значений (CSV и ручное добавление)
// ---------------------------------------------------------------------------
export function supervisorIdError(v: string): string | null {
  if (!v) return 'не заполнен supervisor_id';
  if (!SUPERVISOR_ID_RE.test(v)) return `некорректный supervisor_id «${v}»: нужен формат SV и номер без ведущих нулей, например SV6`;
  return null;
}

export function supervisorNameError(v: string): string | null {
  if (!v) return 'не заполнено имя супервайзера';
  if (/[\u0000-\u001f\u007f]/.test(v)) return 'в имени есть управляющие символы';
  if (v.length < 2 || v.length > 60) return `имя должно быть от 2 до 60 символов (сейчас ${v.length})`;
  if (!/\p{L}/u.test(v)) return `имя «${v}» должно содержать буквы`;
  if (/[<>]/.test(v)) return 'в имени недопустимы символы < и >';
  return null;
}

export function repIdError(v: string, known: Set<string>): string | null {
  if (!v) return 'не заполнен rep_id';
  if (!REP_ID_RE.test(v)) return `некорректный rep_id «${v}»: нужен формат R01`;
  if (!known.has(v)) return `представитель ${v} не найден в базе`;
  return null;
}

/** Хэш плана: commit примет только тот же план, что показан в preview, при том же состоянии базы. */
export function hashPlan(plan: Plan): string {
  return crypto.createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 32);
}

// ---------------------------------------------------------------------------
// Разбор файла
// ---------------------------------------------------------------------------
function splitLine(text: string, delim: string): { fields: string[]; error?: string } {
  const fields: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"' && cur.trim() === '') { cur = ''; quoted = true; }
    else if (c === delim) { fields.push(cur); cur = ''; }
    else cur += c;
  }
  if (quoted) return { fields, error: 'незакрытая кавычка (перенос строки внутри значения не поддерживается)' };
  fields.push(cur);
  return { fields };
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

export function parseSupervisorCsv(bytes: Uint8Array, fileName: string): {
  file: Preview['file']; rows: ParsedLine[]; errors: Issue[]; warnings: Issue[]; fatal: boolean;
} {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const file: Preview['file'] = { name: fileName, bytes: bytes.length, rows: 0, delimiter: null, bom: false, columns: [], ignored_columns: [] };
  const fail = (reason: string, line: number | null = null) => {
    errors.push({ line, reason });
    return { file, rows: [], errors, warnings, fatal: true };
  };

  if (!bytes.length) return fail('файл пустой');
  if (bytes.length > MAX_CSV_BYTES) return fail(`файл больше ${MAX_CSV_BYTES / 1024} КБ — разделите его на части`);
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    return fail('файл в кодировке UTF-16. Сохраните его как «CSV UTF-8 (разделитель — запятая)»', 1);
  }
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) { file.bom = true; start = 3; }

  // построчное декодирование: ошибка кодировки получает номер строки
  const lines: { line: number; text: string }[] = [];
  let lineNo = 1;
  let from = start;
  for (let i = start; i <= bytes.length; i++) {
    if (i === bytes.length || bytes[i] === 0x0a) {
      let end = i;
      if (end > from && bytes[end - 1] === 0x0d) end--;
      const chunk = bytes.subarray(from, end);
      try {
        const text = utf8.decode(chunk);
        if (text.includes('�')) {
          errors.push({ line: lineNo, reason: 'в строке есть символ «�» — текст уже испорчен неверной кодировкой' });
        } else lines.push({ line: lineNo, text });
      } catch {
        errors.push({
          line: lineNo,
          reason: 'строка не в UTF-8 (вероятно, файл сохранён в Windows-1251). В Excel выберите «Сохранить как → CSV UTF-8»',
        });
      }
      from = i + 1;
      lineNo++;
    }
  }
  if (errors.length && !lines.length) return { file, rows: [], errors, warnings, fatal: true };

  // заголовок и разделитель
  const header = lines.find((l) => l.text.trim() !== '');
  if (!header) return fail('в файле нет строк');
  const candidates = ([',', ';'] as const).map((d) => {
    const cols = splitLine(header.text, d).fields.map((c) => c.trim().toLowerCase());
    return { d, cols, found: CSV_COLUMNS.filter((c) => cols.includes(c)).length };
  });
  const best = candidates.sort((a, b) => b.found - a.found || b.cols.length - a.cols.length)[0];
  if (best.found === 0) {
    return fail(`в первой строке нет заголовка. Ожидаются столбцы: ${CSV_COLUMNS.join(', ')}. Скачайте шаблон.`, header.line);
  }
  file.delimiter = best.d;
  file.columns = best.cols;
  const missing = CSV_COLUMNS.filter((c) => !best.cols.includes(c));
  if (missing.length) return fail(`нет обязательных столбцов: ${missing.join(', ')}`, header.line);
  const dupCols = best.cols.filter((c, i) => c && best.cols.indexOf(c) !== i);
  if (dupCols.length) return fail(`столбцы повторяются: ${[...new Set(dupCols)].join(', ')}`, header.line);
  file.ignored_columns = best.cols.filter((c) => !(CSV_COLUMNS as readonly string[]).includes(c));
  if (file.ignored_columns.length) {
    warnings.push({ line: header.line, reason: `лишние столбцы не используются: ${file.ignored_columns.join(', ') || '(пустой заголовок)'}` });
  }
  if (best.d === ';') warnings.push({ line: header.line, reason: 'разделитель «;» распознан автоматически (формат Excel)' });
  const idx = Object.fromEntries(CSV_COLUMNS.map((c) => [c, best.cols.indexOf(c)])) as Record<(typeof CSV_COLUMNS)[number], number>;

  const rows: ParsedLine[] = [];
  for (const l of lines) {
    if (l.line <= header.line) continue;
    if (l.text.trim() === '') continue; // пустые строки (например, в конце файла) пропускаем молча
    const { fields, error } = splitLine(l.text, best.d);
    if (error) { errors.push({ line: l.line, value: l.text.slice(0, 80), reason: error }); continue; }
    if (fields.every((f) => f.trim() === '')) { warnings.push({ line: l.line, reason: 'пустая строка пропущена' }); continue; }
    if (fields.length < best.cols.length) {
      errors.push({ line: l.line, value: l.text.slice(0, 80), reason: `ожидается ${best.cols.length} столбца, найдено ${fields.length}` });
      continue;
    }
    if (fields.length > best.cols.length) {
      errors.push({ line: l.line, value: l.text.slice(0, 80), reason: `лишние значения: ожидается ${best.cols.length} столбца, найдено ${fields.length} (возможно, разделитель внутри значения без кавычек)` });
      continue;
    }
    rows.push({
      line: l.line,
      supervisor_id: fields[idx.supervisor_id].trim(),
      supervisor_name: fields[idx.supervisor_name].trim().replace(/\s+/g, ' '),
      rep_id: fields[idx.rep_id].trim(),
    });
  }
  file.rows = rows.length + errors.filter((e) => e.line !== null && e.line > header.line).length;
  if (rows.length > MAX_CSV_ROWS) return fail(`слишком много строк (${rows.length}), максимум ${MAX_CSV_ROWS}`);
  if (!rows.length && !errors.length) errors.push({ line: null, reason: 'в файле только заголовок — нет строк с данными' });
  return { file, rows, errors, warnings, fatal: false };
}

// ---------------------------------------------------------------------------
// Проверка строк против базы и построение плана
// ---------------------------------------------------------------------------
export function buildPreview(bytes: Uint8Array, fileName: string, state: TeamState): Preview {
  const parsed = parseSupervisorCsv(bytes, fileName);
  const { file, rows, warnings } = parsed;
  const errors = [...parsed.errors];
  const lineErrors = new Map<number, string[]>();
  const addError = (r: ParsedLine, field: string, value: string, reason: string) => {
    errors.push({ line: r.line, field, value, reason });
    lineErrors.set(r.line, [...(lineErrors.get(r.line) ?? []), reason]);
  };

  const svById = new Map(state.supervisors.map((s) => [s.supervisor_id, s]));
  const repById = new Map(state.reps.map((r) => [r.rep_id, r]));
  const knownReps = new Set(repById.keys());

  const firstName = new Map<string, ParsedLine>();
  const firstRep = new Map<string, ParsedLine>();
  const seenRow = new Map<string, number>();
  const conflictMarked = new Set<number>();

  for (const r of rows) {
    const idErr = supervisorIdError(r.supervisor_id);
    if (idErr) addError(r, 'supervisor_id', r.supervisor_id, idErr);
    const nameErr = supervisorNameError(r.supervisor_name);
    if (nameErr) addError(r, 'supervisor_name', r.supervisor_name, nameErr);
    const repErr = repIdError(r.rep_id, knownReps);
    if (repErr) addError(r, 'rep_id', r.rep_id, repErr);

    const key = `${r.supervisor_id}\u0000${r.supervisor_name}\u0000${r.rep_id}`;
    if (seenRow.has(key)) { addError(r, 'строка', `${r.supervisor_id},${r.supervisor_name},${r.rep_id}`, `повтор строки ${seenRow.get(key)}`); continue; }
    seenRow.set(key, r.line);

    if (!idErr && !nameErr) {
      const first = firstName.get(r.supervisor_id);
      if (!first) firstName.set(r.supervisor_id, r);
      else if (first.supervisor_name !== r.supervisor_name) {
        addError(r, 'supervisor_name', r.supervisor_name,
          `имя не совпадает с «${first.supervisor_name}» для ${r.supervisor_id} в строке ${first.line}`);
      }
      const db = svById.get(r.supervisor_id);
      if (db?.status === 'archived') addError(r, 'supervisor_id', r.supervisor_id, `${r.supervisor_id} в архиве — сначала восстановите его`);
    }
    if (!repErr) {
      const prev = firstRep.get(r.rep_id);
      if (!prev) firstRep.set(r.rep_id, r);
      else if (prev.supervisor_id !== r.supervisor_id) {
        addError(r, 'rep_id', r.rep_id, `конфликт: ${r.rep_id} уже закреплён за ${prev.supervisor_id} в строке ${prev.line}`);
        if (!conflictMarked.has(prev.line)) {
          conflictMarked.add(prev.line);
          addError(prev, 'rep_id', prev.rep_id, `конфликт: ${prev.rep_id} также указан за ${r.supervisor_id} в строке ${r.line}`);
        }
      } else {
        addError(r, 'rep_id', r.rep_id, `${r.rep_id} повторяется для ${r.supervisor_id} (строка ${prev.line}) с другим написанием имени`);
      }
    }
  }

  // план строится по строкам без ошибок; подтвердить можно только при полном отсутствии ошибок
  const ok = rows.filter((r) => !lineErrors.has(r.line));
  const supervisors: SupervisorChange[] = [];
  const create: Preview['supervisors']['create'] = [];
  const rename: Preview['supervisors']['rename'] = [];
  const unchangedSv: string[] = [];
  for (const [id, r] of [...firstName.entries()].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))) {
    if (!ok.some((x) => x.supervisor_id === id)) continue;
    const db = svById.get(id);
    if (!db) {
      supervisors.push({ supervisor_id: id, supervisor_name: r.supervisor_name, action: 'create' });
      create.push({ supervisor_id: id, supervisor_name: r.supervisor_name, reps: ok.filter((x) => x.supervisor_id === id).map((x) => x.rep_id) });
    } else if (db.supervisor_name !== r.supervisor_name) {
      supervisors.push({ supervisor_id: id, supervisor_name: r.supervisor_name, action: 'rename', expected_name: db.supervisor_name });
      rename.push({ supervisor_id: id, from_name: db.supervisor_name, to_name: r.supervisor_name });
      warnings.push({ line: r.line, reason: `имя ${id} изменится: «${db.supervisor_name}» → «${r.supervisor_name}»` });
    } else {
      supervisors.push({ supervisor_id: id, supervisor_name: r.supervisor_name, action: 'keep', expected_name: db.supervisor_name });
      unchangedSv.push(id);
    }
  }

  const assignments: Assignment[] = [];
  const reassign: Preview['reassign'] = [];
  let unchangedRows = 0;
  const lineResults: LineResult[] = [];
  for (const r of rows) {
    const errs = lineErrors.get(r.line);
    if (errs) { lineResults.push({ ...r, result: 'error', reason: errs.join('; ') }); continue; }
    const rep = repById.get(r.rep_id)!;
    if (rep.supervisor_id === r.supervisor_id) {
      unchangedRows++;
      lineResults.push({ ...r, result: 'unchanged', reason: `уже закреплён за ${r.supervisor_id}` });
    } else {
      assignments.push({ rep_id: r.rep_id, from_supervisor_id: rep.supervisor_id, to_supervisor_id: r.supervisor_id });
      reassign.push({ line: r.line, rep_id: r.rep_id, rep_name: rep.rep_name, from_supervisor_id: rep.supervisor_id, to_supervisor_id: r.supervisor_id });
      lineResults.push({ ...r, result: 'reassign', reason: `${rep.supervisor_id} → ${r.supervisor_id}` });
    }
  }
  for (const e of parsed.errors) {
    if (e.line !== null && !lineResults.some((l) => l.line === e.line)) {
      lineResults.push({ line: e.line, supervisor_id: '', supervisor_name: '', rep_id: '', result: 'error', reason: e.reason });
    }
  }
  lineResults.sort((a, b) => a.line - b.line);

  // предупреждение: супервайзер останется без представителей (ничего не архивируем автоматически)
  const after = new Map(state.reps.map((r) => [r.rep_id, r.supervisor_id]));
  for (const a of assignments) after.set(a.rep_id, a.to_supervisor_id);
  for (const s of state.supervisors) {
    if (s.status !== 'active') continue;
    const before = state.reps.some((r) => r.supervisor_id === s.supervisor_id);
    const remains = [...after.values()].includes(s.supervisor_id);
    if (before && !remains) warnings.push({ line: null, reason: `${s.supervisor_id} (${s.supervisor_name}) останется без представителей. Архивировать его можно вручную.` });
  }

  const plan: Plan = { supervisors, assignments, unchanged: unchangedRows };
  const hasChanges = assignments.length > 0 || supervisors.some((s) => s.action !== 'keep');
  return {
    file, errors, warnings,
    supervisors: { create, rename, unchanged: unchangedSv },
    reassign,
    unchanged_rows: unchangedRows,
    lines: lineResults,
    can_commit: errors.length === 0 && rows.length > 0,
    requires_reassign_confirmation: reassign.length > 0,
    has_changes: hasChanges,
    plan,
    plan_hash: hashPlan(plan),
  };
}

/** CSV с результатом по каждой строке (для скачивания из интерфейса). */
export function resultsCsv(lines: LineResult[], statusOverride?: Partial<Record<LineResult['result'], string>>): string {
  const label: Record<LineResult['result'], string> = {
    error: 'ошибка', skipped: 'пропущено', unchanged: 'без изменений', reassign: 'переназначение', ...statusOverride,
  };
  const cell = (v: string | number) => (/[",;\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const head = 'line,supervisor_id,supervisor_name,rep_id,result,reason';
  return '﻿' + [head, ...lines.map((l) => [l.line, l.supervisor_id, l.supervisor_name, l.rep_id, label[l.result], l.reason].map(cell).join(','))].join('\r\n') + '\r\n';
}
