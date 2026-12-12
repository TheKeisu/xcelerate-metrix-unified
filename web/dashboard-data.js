import { apiGet } from './api-client.js';

const $ = (selector) => document.querySelector(selector);
const fmt = (value, digits = 0) => Number.isFinite(Number(value)) ? Number(value).toLocaleString('ru-RU', { maximumFractionDigits: digits }) : 'н/д';
const state = { supervisorId: new URL(location.href).searchParams.get('sv') || $('#supervisor-select')?.value || 'SV1', reps: [], summary: null, generation: 0 };

function text(selector, value) { const node = $(selector); if (node) node.textContent = value; }
function rowMessage(message) {
  const tbody = $('#team-rows'); if (!tbody) return;
  const row = document.createElement('tr'); const cell = document.createElement('td');
  cell.colSpan = 6; cell.textContent = message; row.append(cell); tbody.replaceChildren(row);
}
function status(message, kind = 'info') {
  const node = $('#core-sync-status'); if (!node) return;
  node.textContent = message; node.dataset.state = kind; node.dataset.screen = 'dashboard';
  node.hidden = !message || !$('#screen-dashboard')?.classList.contains('is-visible');
}
function renderSelect(list) {
  const select = $('#supervisor-select'); if (!select) return;
  const previous = state.supervisorId;
  const entries = list?.supervisors ?? [];
  if (!entries.length) return;
  select.replaceChildren(...entries.map((sv) => {
    const option = document.createElement('option'); option.value = sv.supervisor_id;
    option.textContent = `${sv.supervisor_name || sv.supervisor_id} · ${fmt(sv.reps_count)} ТП · ${fmt(sv.outlets_count)} точек`;
    return option;
  }));
  state.supervisorId = entries.some((sv) => sv.supervisor_id === previous) ? previous : entries[0].supervisor_id;
  select.value = state.supervisorId;
}
function renderSummary(data) {
  const kpi = data?.kpi ?? {};
  document.querySelector('.kpi-row')?.setAttribute('aria-label', `Ключевые показатели группы ${state.supervisorId}`);
  text('#group-context', `Группа ${data?.supervisor?.supervisor_name || data?.supervisor_id || state.supervisorId} · ${fmt(data?.reps?.length)} торговых представителей`);
  text('#team-subtitle', `План группы ${state.supervisorId}`);
  text('#current-amount', fmt(kpi.current_amount_kzt)); text('#current-units', `${fmt(kpi.current_units, 2)} шт`); text('#current-kg', `${fmt(kpi.current_kg, 3)} кг`);
  text('#new-potential', fmt(kpi.new_potential_kzt)); text('#new-count', `${fmt(kpi.progress_total)} постановок`);
  text('#completed-count', fmt(kpi.progress_done)); text('#completed-total', fmt(kpi.progress_total));
  const percent = kpi.progress_percent == null || !Number.isFinite(Number(kpi.progress_percent)) ? null : Number(kpi.progress_percent);
  text('#completed-percent', percent === null ? 'н/д' : `${percent}%`);
  const bar = $('#completed-bar'); if (bar && percent !== null) bar.style.setProperty('--progress', `${percent}%`);
  const progress = bar?.closest('[role="progressbar"]'); if (progress) { progress.hidden = percent === null; if (percent !== null) progress.setAttribute('aria-valuenow', String(percent)); else progress.removeAttribute('aria-valuenow'); }
  text('#stop-count', fmt(kpi.dns_count));
  const tbody = $('#team-rows'); if (!tbody) return;
  const reps = data?.reps ?? [];
  if (!reps.length) { rowMessage('В выбранной группе пока нет торговых представителей.'); return; }
  tbody.replaceChildren(...reps.map((rep) => {
    const tr = document.createElement('tr'); tr.dataset.rep = rep.rep_id;
    const th = document.createElement('th'); th.scope = 'row';
    const code = document.createElement('span'); code.className = 'rep-code'; code.textContent = rep.rep_id;
    const open = document.createElement('button'); open.type = 'button'; open.className = 'rep-name-button'; open.dataset.openRep = rep.rep_id; open.textContent = rep.rep_name || rep.rep_id;
    th.append(code, open); tr.append(th);
    const count = document.createElement('td'); count.className = 'num'; count.textContent = 'н/д'; tr.append(count);
    const plan = document.createElement('td'); const meter = document.createElement('span'); meter.className = 'mini-progress';
    const label = document.createElement('span'); label.textContent = `${fmt(rep.new_done)}/${fmt(rep.new_count)}`;
    const fill = document.createElement('i'); const pct = Number(rep.new_count) ? Number(rep.new_done) / Number(rep.new_count) * 100 : 0; fill.style.setProperty('--progress', `${pct}%`);
    meter.append(label, fill); plan.append(meter); tr.append(plan);
    const ev = document.createElement('td'); ev.className = 'num'; ev.textContent = rep.new_ev_kzt == null ? 'н/д' : `${fmt(rep.new_ev_kzt)} ₸`; tr.append(ev);
    const chance = document.createElement('td'); chance.className = 'num'; chance.textContent = rep.avg_prob_pass == null ? 'н/д' : `${fmt(Number(rep.avg_prob_pass) * 100)}%`; tr.append(chance);
    const returns = document.createElement('td'); returns.className = 'num'; returns.textContent = fmt(rep.returns_docs); tr.append(returns);
    return tr;
  }));
}
function renderEvents(events) {
  const list = $('#event-list'); if (!list) return;
  if (!events?.length) {
    const item = document.createElement('li'); item.className = 'event-item is-empty'; item.textContent = 'Для выбранной группы пока нет отметок.'; list.replaceChildren(item);
    for (const label of ['refused-space', 'refused-price', 'revisit']) { text(`#${label}-share`, 'н/д'); const bar = $(`#${label}-bar`); if (bar) bar.style.setProperty('--share', '0%'); }
    return;
  }
  const labels = { placed: ['Поставил', 'placed'], rejected_space: ['Нет места', 'refused'], rejected_price: ['Цена', 'refused'], revisit: ['Перенос визита', 'refused'] };
  list.replaceChildren(...events.map((event) => {
    const [label, kind] = labels[event.status] || ['Отметка', 'refused']; const item = document.createElement('li'); item.className = 'event-item'; item.dataset.kind = kind;
    const time = document.createElement('time'); if (event.created_at) { time.dateTime = event.created_at; time.textContent = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(event.created_at)); }
    const body = document.createElement('span'); body.className = 'event-body'; const ids = document.createElement('span');
    const rep = document.createElement('b'); rep.textContent = event.rep_id || 'ТП н/д'; const outlet = document.createElement('button'); outlet.type = 'button'; outlet.className = 'inline-link'; outlet.dataset.openOutlet = event.outlet_id || ''; outlet.textContent = event.outlet_id || 'Точка н/д'; ids.append(rep, document.createTextNode(' '), outlet);
    const sku = document.createElement('span'); sku.textContent = event.sku_id || ''; body.append(ids, sku);
    const badge = document.createElement('span'); badge.className = `event-status ${kind === 'placed' ? 'status-placed' : 'status-refused'}`; badge.textContent = label; item.append(time, body, badge); return item;
  }));
  const active = document.querySelector('[data-feed-filter].is-selected')?.dataset.feedFilter || 'all';
  list.querySelectorAll('.event-item:not(.is-empty)').forEach((item) => { item.hidden = active !== 'all' && item.dataset.kind !== active; });
  const refusals = events.filter((event) => event.status !== 'placed');
  for (const [key, label] of [['rejected_space', 'refused-space'], ['rejected_price', 'refused-price'], ['revisit', 'revisit']]) {
    const pct = refusals.length ? Math.round(events.filter((event) => event.status === key).length / refusals.length * 100) : null;
    text(`#${label}-share`, pct === null ? 'н/д' : `${pct}%`);
    const bar = $(`#${label}-bar`); if (bar) bar.style.setProperty('--share', `${pct ?? 0}%`);
  }
}
function updateFreshness(data) {
  const parts = [];
  if (data?.data_updated_at) parts.push(`Данные обновлены: ${new Date(data.data_updated_at).toLocaleString('ru-RU')}`);
  if (data?.last_event_at) parts.push(`Последняя отметка: ${new Date(data.last_event_at).toLocaleString('ru-RU')}`);
  text('#events-footnote', parts.join(' · ') || 'Время обновления пока недоступно.');
}

export async function refreshDashboard({ quiet = false } = {}) {
  const generation = ++state.generation;
  if (!quiet) { status('Обновляем сводку…'); rowMessage('Загружаем данные группы…'); }
  try {
    const [summary, freshness, supervisors] = await Promise.all([
      apiGet(`/api/supervisors/${encodeURIComponent(state.supervisorId)}`),
      apiGet('/api/status').catch(() => null),
      apiGet('/api/supervisors').catch(() => null),
    ]);
    if (generation !== state.generation || state.supervisorId !== summary.supervisor_id) return;
    state.summary = summary; state.reps = summary.reps ?? [];
    document.dispatchEvent(new CustomEvent('metrix:reps', { detail: { reps: state.reps, supervisorId: state.supervisorId } }));
    if (supervisors) renderSelect(supervisors);
    renderSummary(summary); renderEvents(summary.events ?? []); updateFreshness(freshness);
    status(`Сводка обновлена${freshness?.server_time ? ` · ${new Date(freshness.server_time).toLocaleTimeString('ru-RU')}` : ''}`, 'success');
  } catch (error) {
    if (generation !== state.generation) return;
    const select = $('#supervisor-select'); if (select) { select.replaceChildren(new Option('Данные группы недоступны', state.supervisorId)); select.value = state.supervisorId; }
    renderSummary({ supervisor_id: state.supervisorId, reps: [], kpi: {} }); renderEvents([]);
    document.dispatchEvent(new CustomEvent('metrix:reps', { detail: { reps: [], supervisorId: state.supervisorId } }));
    rowMessage(error.message || 'Не удалось загрузить данные группы.'); status(error.message || 'Не удалось подключиться к источнику данных.', 'error');
  }
}

$('#supervisor-select')?.addEventListener('change', (event) => {
  state.supervisorId = event.target.value;
  const url = new URL(location.href); url.searchParams.set('sv', state.supervisorId); history.replaceState({}, '', url);
  refreshDashboard();
});
document.addEventListener('metrix:refresh', (event) => {
  const repId = event.detail?.repId;
  if (!repId || !state.summary?.reps?.some((rep) => rep.rep_id === repId)) return;
  refreshDashboard({ quiet: true });
});
const refreshButton = document.createElement('button'); refreshButton.type = 'button'; refreshButton.id = 'refresh-data'; refreshButton.className = 'text-button data-refresh'; refreshButton.textContent = 'Обновить данные';
refreshButton.hidden = !$('#screen-dashboard')?.classList.contains('is-visible');
$('#core-sync-status')?.after(refreshButton);
refreshButton.addEventListener('click', () => refreshDashboard());
document.addEventListener('metrix:screen', (event) => { refreshButton.hidden = event.detail?.screen === 'supervisors'; });

const params = new URL(location.href).searchParams;
if (params.get('sv')) state.supervisorId = params.get('sv');
const sel = $('#supervisor-select'); if (sel) sel.value = state.supervisorId;
refreshDashboard();
