import { apiGet } from './api-client.js';
import { normalizeModelReport } from './model-report.js';

const $ = (s) => document.querySelector(s);
const fmt = (v, digits = 0) => v === null || v === undefined || !Number.isFinite(Number(v)) ? 'н/д' : Number(v).toLocaleString('ru-RU', { maximumFractionDigits: digits });
const state = { generation: 0, plan: null, outlet: null, report: null };
function el(tag, value = '', className = '') { const node = document.createElement(tag); if (className) node.className = className; node.textContent = value ?? ''; return node; }
function message(target, value, kind = 'info') { if (!target) return; const p = el('p', value, `screen-notice ${kind}`); p.setAttribute('role', kind === 'error' ? 'alert' : 'status'); target.replaceChildren(p); }
function syncStatus(value, kind = 'info', screen) { const node = $('#core-sync-status'); if (!node) return; node.textContent = value; node.dataset.state = kind; node.dataset.screen = screen; node.hidden = !value || !document.querySelector(`#screen-${screen}`)?.classList.contains('is-visible'); }
function setParams(values) { const url = new URL(location.href); for (const [k, v] of Object.entries(values)) v ? url.searchParams.set(k, v) : url.searchParams.delete(k); history.replaceState({}, '', url); }
function linkButton(label, outletId) { const b = el('button', label, 'inline-link'); b.type = 'button'; b.dataset.openOutlet = outletId; return b; }
function renderPlan(data) {
  state.plan = data;
  const rep = data.rep || {}; const items = [...(data.new || []), ...(data.current || []), ...(data.do_not_sell?.stalled || []), ...(data.do_not_sell?.broken_cadence || [])];
  const summary = $('#rep-summary'); summary.replaceChildren();
  const totals = ['н/д точек', `${fmt(data.counts?.new)} новых постановок`, 'н/д прирост', 'н/д кг']; totals.forEach((v) => summary.append(el('span', v)));
  $('#rep-empty').hidden = items.length > 0;
  $('#rep-empty-copy').textContent = items.length ? '' : 'Для этого представителя пока нет строк плана.';
  $('#rep-context').textContent = `${rep.rep_id || ''} · ${rep.rep_name || rep.rep_id || ''}`;
  const supervisorLink = $('#plan-supervisor-link'); supervisorLink.textContent = rep.supervisor_id || 'Группа';
  supervisorLink.href = `/?screen=dashboard&sv=${encodeURIComponent(rep.supervisor_id || '')}`;
  for (const [name, rows, panel, count] of [
    ['new', data.new || [], '#panel-new tbody', '#tab-new span'],
    ['current', data.current || [], '#panel-current tbody', '#tab-current span'],
  ]) {
    const tbody = $(panel); if (!tbody) continue;
    $(count).textContent = fmt(rows.length);
    if (!rows.length) { const tr = el('tr'); const td = el('td', 'Нет строк для выбранного представителя.'); td.colSpan = 8; tr.append(td); tbody.replaceChildren(tr); continue; }
    tbody.replaceChildren(...rows.map((item, index) => {
      const tr = el('tr'); const n = el('td', String(index + 1), 'num'); tr.append(n);
      const outlet = el('th'); outlet.scope = 'row'; outlet.append(linkButton(item.outlet_id || 'н/д', item.outlet_id)); outlet.append(el('small', `${item.rep_id || ''}`)); tr.append(outlet);
      const sku = el('td'); const product = el('b', item.sku_id || ''); sku.append(product, document.createTextNode(` ${item.sku_name || ''}`), el('small', item.sku_group || '')); tr.append(sku);
      const forecast = el('td', `${fmt(item.units)} шт/мес.`, 'num'); forecast.append(el('small', `${fmt(item.kg, 2)} кг`)); tr.append(forecast);
      tr.append(el('td', `${fmt(name === 'current' ? item.amount_kzt : item.expected_value_kzt)} ₸`, `num${name === 'current' ? '' : ' positive'}`));
      const chance = el('td'); const pct = item.prob_pass_min_pack == null ? null : Math.round(Number(item.prob_pass_min_pack) * 100); chance.append(el('span', pct == null ? 'н/д' : `${pct}%`, 'num')); tr.append(chance);
      tr.append(el('td', item.reason || 'н/д'));
      const status = el('td'); status.append(el('span', item.status ? ({ placed: 'Поставил', rejected_space: 'Нет места', rejected_price: 'Цена', revisit: 'Перенос визита' }[item.status] || item.status) : 'Ожидает'));
      const bot = el('a', ' · Telegram'); bot.href = 'https://t.me/mxceleratebot'; bot.target = '_blank'; bot.rel = 'noopener noreferrer'; status.append(bot); tr.append(status);
      return tr;
    }));
  }
  const stopPanel = $('#panel-stop'); const stopRows = [...(data.do_not_sell?.stalled || []), ...(data.do_not_sell?.broken_cadence || [])];
  $('#tab-stop span').textContent = fmt(stopRows.length);
  const stopBox = stopPanel.querySelector('.stop-rules');
  if (stopBox) stopBox.replaceChildren(...[['Зависло после первой отгрузки', data.do_not_sell?.stalled || []], ['Нарушен личный ритм заказов', data.do_not_sell?.broken_cadence || []]].map(([title, rows]) => {
    const article = el('article'); const box = el('div'); box.append(el('h3', title), el('p', `${fmt(rows.length)} строк`)); article.append(box, el('span', fmt(rows.length), 'rule-count num')); return article;
  }));
  const stopBody = $('#stop-rows');
  if (stopBody) {
    if (!stopRows.length) { const tr = el('tr'); const td = el('td', 'В стоп-листе пока нет строк.'); td.colSpan = 4; tr.append(td); stopBody.replaceChildren(tr); }
    else stopBody.replaceChildren(...stopRows.map((item) => { const tr = el('tr'); const outlet = el('th'); outlet.scope = 'row'; outlet.append(linkButton(item.outlet_id || 'н/д', item.outlet_id)); const sku = el('td'); sku.append(el('b', item.sku_id || ''), document.createTextNode(` ${item.sku_name || ''}`)); tr.append(outlet, sku, el('td', item.reason || 'н/д'), el('td', `${fmt(item.amount_kzt)} ₸`, 'num')); return tr; }));
  }
  if (!items.length) message($('#core-sync-status'), 'План пустой: API вернул 0 строк.', 'info');
}
function renderOutlet(data) {
  state.outlet = data; const o = data.outlet || {}; const heading = $('#screen-outlet .outlet-heading');
  const title = heading.querySelector('h1'); title.textContent = `${o.outlet_id || 'Точка'}${o.type ? ` · ${o.type}` : ''}`;
  const details = heading.querySelectorAll('.heading-context');
  if (details[0]) details[0].textContent = [o.district, o.locality, o.area_m2 == null ? null : `${fmt(o.area_m2)} м²`, o.checkouts == null ? null : `${fmt(o.checkouts)} касс`, data.rep ? `${data.rep.rep_id} ${data.rep.rep_name}` : null].filter(Boolean).join(' · ') || 'Адресные данные недоступны';
  if (details[1]) details[1].textContent = o.opened_at ? `Открыта ${new Date(o.opened_at).toLocaleDateString('ru-RU')}` : '';
  const stateBadge = heading.querySelector('.outlet-state'); if (stateBadge) stateBadge.textContent = data.is_new ? 'Новая точка' : 'Действующая точка';
  const basket = $('.basket-bars'); const shares = o.basket_shares || {};
  if (basket) {
    const pairs = Object.entries(shares);
    basket.replaceChildren(...(pairs.length ? pairs : []).map(([name, raw]) => {
      const pct = Math.round(Number(raw) * 100); const row = el('div', '', 'basket-row'); row.append(el('span', name)); const track = el('div', '', 'basket-track'); const fill = el('i'); fill.style.setProperty('--bar', `${pct}%`); track.append(fill); row.append(track, el('b', `${pct}%`, 'num')); return row;
    }));
    if (!pairs.length) message(basket, 'Доли категорий пока не рассчитаны.');
  }
  const profile = $('.profile-note'); if (profile) profile.textContent = data.traffic_profile || 'Профиль точки не рассчитан.';
  const twins = $('.twins-table tbody'); const similar = o.similar_outlets || [];
  if (twins) {
    if (!similar.length) { const tr = el('tr'); const td = el('td', 'Похожие точки не найдены.'); td.colSpan = 4; tr.append(td); twins.replaceChildren(tr); }
    else twins.replaceChildren(...similar.map((item) => { const tr = el('tr'); const th = el('th', item.outlet_id); th.scope = 'row'; tr.append(th, el('td', `${fmt(Number(item.similarity) * 100)}%`, 'num'), el('td', item.type || 'н/д'), el('td', `${fmt(item.monthly_revenue_kzt)} ₸`, 'num')); return tr; }));
  }
  const tbody = $('#sku-rows'); const rows = data.plan || [];
  if (tbody) {
    if (!rows.length) { const tr = el('tr'); const td = el('td', 'Для этой точки пока нет строк плана.'); td.colSpan = 6; tr.append(td); tbody.replaceChildren(tr); }
    else tbody.replaceChildren(...rows.map((item) => { const tr = el('tr'); tr.dataset.group = item.sku_group || ''; const status = item.status || ({ new: 'Новая рекомендация', current: 'В ассортименте', do_not_sell: 'Стоп-лист' }[item.action] || 'н/д'); const vals = [item.sku_id, item.sku_group || 'н/д', (data.categories || []).find((c) => c.sku_id === item.sku_id)?.category || 'н/д', status, `${fmt(item.units)} шт`, `${fmt(item.amount_kzt)} ₸`]; vals.forEach((v, i) => tr.append(el(i === 0 ? 'th' : 'td', v, i > 3 ? 'num' : ''))); tbody.append(tr); return tr; }));
  }
  $('#sku-search')?.dispatchEvent(new Event('input', { bubbles: true }));
}
function renderReport(report) {
  state.report = report;
  const screen = $('#screen-model'); const host = screen.querySelector('.model-top-grid');
  const model = normalizeModelReport(report);
  if (!model.rows.length) {
    message(host, model.note || 'Отчёт модели пока не содержит доступных метрик по товарным группам.');
    return;
  }
  host.replaceChildren();
  const chartRegion = el('section', '', 'data-region error-region'); chartRegion.setAttribute('aria-labelledby', 'error-title');
  const heading = el('div', '', 'region-heading'); const headingText = el('div'); const chartTitle = el('h2', 'Ошибка прогноза модели'); chartTitle.id = 'error-title'; headingText.append(chartTitle, el('p', 'Fold error из отчёта модели; базовый прогноз в отчёте отсутствует.', 'region-subtitle'));
  const legend = el('div', '', 'chart-legend'); const modelLegend = el('span'); modelLegend.append(el('i', '', 'legend-model'), document.createTextNode('Модель')); const baseLegend = el('span', 'Базовый прогноз: н/д'); legend.append(modelLegend, baseLegend); heading.append(headingText, legend); chartRegion.append(heading);
  const chart = el('div', '', 'error-chart'); chart.setAttribute('role', 'group'); chart.setAttribute('aria-label', 'Ошибка прогноза по товарным группам');
  const axis = el('div', '', 'chart-axis'); ['4×', '3×', '2×', '1×', '0'].forEach((v) => axis.append(el('span', v)));
  const chartGroups = el('div', '', 'chart-groups'); chart.append(axis, chartGroups); chartRegion.append(chart);
  const detail = el('p', '', 'chart-hover-detail'); detail.id = 'chart-hover-detail'; detail.hidden = true; chartRegion.append(detail); host.append(chartRegion);
  const tableRegion = el('section', '', 'data-region baseline-region'); tableRegion.setAttribute('aria-labelledby', 'baseline-title');
  const tableHeading = el('div', '', 'region-heading'); const tableTitles = el('div'); const tableTitle = el('h2', 'Метрики модели'); tableTitle.id = 'baseline-title'; tableTitles.append(tableTitle, el('p', 'Данные без пересчёта в браузере.', 'region-subtitle')); tableHeading.append(tableTitles); tableRegion.append(tableHeading);
  const scroll = el('div', '', 'table-scroll'); const table = el('table', '', 'data-table baseline-table'); const thead = el('thead'); const headRow = el('tr'); headRow.append(el('th', 'Группа'), el('th', 'Базовый прогноз', 'num'), el('th', 'Модель', 'num'), el('th', 'WAPE', 'num')); thead.append(headRow); const baseline = el('tbody'); table.append(thead, baseline); scroll.append(table); tableRegion.append(scroll); host.append(tableRegion);
  for (const row of model.rows) {
    const group = row.group;
    const baseValue = row.baseline; const modelValue = row.model;
    const tr = el('tr'); tr.append(el('th', group), el('td', baseValue === null ? 'н/д' : `${fmt(baseValue, 2)}×`, 'num'), el('td', modelValue === null ? 'н/д' : `${fmt(modelValue, 2)}×`, 'num'), el('td', row.wape == null ? 'н/д' : fmt(row.wape, 3), 'num')); baseline.append(tr);
    const g = el('div', '', 'chart-group'); g.append(el('span', group, 'group-name')); const pair = el('div', '', 'bar-pair');
    for (const [kind, value, label] of [['bar-base', baseValue, 'Базовый прогноз'], ['bar-model', modelValue, 'Модель']]) {
      const b = el('span', '', value === null ? 'bar-missing' : kind); b.tabIndex = 0; b.setAttribute('role', 'img');
      const display = value === null ? 'н/д' : `${fmt(value, 2)}×`; b.setAttribute('aria-label', `${group}: ${label} ${display}`); b.dataset.tooltip = `${group} · ${label}: ${display}`;
      if (value !== null) { b.style.setProperty('--height', `${Math.max(1, Math.min(100, value / 4 * 100))}%`); b.append(el('b', display)); }
      else b.textContent = display;
      pair.append(b);
    }
    g.append(pair); chartGroups.append(g);
  }
  const modelMeta = [model.engine, model.overallWape == null ? null : `WAPE: ${fmt(model.overallWape, 3)}`].filter(Boolean).join(' · ');
  if (modelMeta) chartRegion.append(el('p', modelMeta, 'chart-footnote'));
  const detailRegion = $('.miss-region'); const errors = model.topErrors;
  if (!errors.length) { message(detailRegion, 'Подробные примеры ошибок в отчёте отсутствуют.'); return; }
  detailRegion.replaceChildren();
  const titleRegion = el('div', '', 'region-heading'); const titleBlock = el('div'); const detailsTitle = el('h2', 'Примеры ошибок прогноза'); detailsTitle.id = 'miss-title'; titleBlock.append(detailsTitle, el('p', 'Случаи из подготовленного отчёта модели.', 'region-subtitle')); titleRegion.append(titleBlock); detailRegion.append(titleRegion);
  const scrollErrors = el('div', '', 'table-scroll'); const errorTable = el('table', '', 'data-table'); const errorHead = el('thead'); const errorHeader = el('tr');
  for (const label of ['Точка', 'Товар', 'Тип точки', 'Прогноз / факт, шт', 'Ошибка', 'Направление']) errorHeader.append(el('th', label));
  errorHead.append(errorHeader); const errorBody = el('tbody'); errorTable.append(errorHead, errorBody); scrollErrors.append(errorTable); detailRegion.append(scrollErrors);
  errorBody.replaceChildren(...errors.map((item) => {
    const row = el('tr'); const outlet = el('th'); outlet.scope = 'row'; outlet.append(linkButton(item.outlet_id || 'н/д', item.outlet_id));
    row.append(outlet, el('td', `${item.sku_id || ''} ${item.sku_name || ''} · ${item.sku_group || ''}`), el('td', item.outlet_type || 'н/д'), el('td', `${fmt(item.predicted_units, 1)} / ${fmt(item.actual_units, 1)}`, 'num'), el('td', item.fold_error == null ? 'н/д' : `${fmt(item.fold_error, 2)}×`, 'num'), el('td', item.direction === 'over' ? 'Завышение' : item.direction === 'under' ? 'Занижение' : 'н/д'));
    return row;
  }));
}

export async function loadPlan(repId) {
  const id = repId || $('#rep-select')?.value;
  if (!id) { syncStatus('', 'info', 'plan'); $('#rep-empty').hidden = false; $('#rep-empty-copy').textContent = 'Сначала выберите супервайзера со списком торговых представителей.'; $('#rep-summary').replaceChildren(); for (const body of document.querySelectorAll('#panel-new tbody, #panel-current tbody, #stop-rows')) body.replaceChildren(); return; }
  const select = $('#rep-select');
  if (select && ![...select.options].some((option) => option.value === id)) select.add(new Option(id, id));
  if (select) select.value = id;
  const token = ++state.generation; message($('#core-sync-status'), 'Загружаем план представителя…');
  $('#rep-empty').hidden = true; $('#rep-summary').replaceChildren();
  for (const body of document.querySelectorAll('#panel-new tbody, #panel-current tbody')) { const tr = el('tr'); const td = el('td', 'Загружаем план…'); td.colSpan = 8; tr.append(td); body.replaceChildren(tr); }
  const stop = $('#panel-stop .stop-rules'); if (stop) stop.replaceChildren();
  const stopBody = $('#stop-rows'); if (stopBody) { const tr = el('tr'); const td = el('td', 'Загружаем стоп-лист…'); td.colSpan = 4; tr.append(td); stopBody.replaceChildren(tr); }
  try { const data = await apiGet(`/api/reps/${encodeURIComponent(id)}/plan`); if (token !== state.generation || $('#rep-select')?.value !== id) return; renderPlan(data); setParams({ rep: id }); syncStatus('План обновлён.', 'success', 'plan'); }
  catch (error) { if (token === state.generation) { $('#rep-empty').hidden = false; $('#rep-empty-copy').textContent = error.message; $('#rep-summary').replaceChildren(); for (const body of document.querySelectorAll('#panel-new tbody, #panel-current tbody, #stop-rows')) body.replaceChildren(); const stop = $('#panel-stop .stop-rules'); if (stop) stop.replaceChildren(); syncStatus(error.message, 'error', 'plan'); } }
}
export async function loadOutlet(outletId) {
  const token = ++state.generation;
  $('#screen-outlet .outlet-heading h1').textContent = outletId ? `Точка ${outletId}` : 'Карточка точки';
  $('#screen-outlet .outlet-heading .outlet-state')?.replaceChildren();
  document.querySelectorAll('#screen-outlet .outlet-heading .heading-context').forEach((node) => { node.textContent = ''; });
  if (!outletId) { message($('#screen-outlet .outlet-grid'), 'Откройте точку из поиска, плана или отметки Telegram.'); return; }
  message($('#core-sync-status'), 'Загружаем карточку точки…');
  message($('#screen-outlet .outlet-grid'), 'Загружаем карточку точки…');
  try { const data = await apiGet(`/api/outlets/${encodeURIComponent(outletId)}`); if (token !== state.generation) return; renderOutlet(data); setParams({ outlet: outletId }); syncStatus('Карточка точки обновлена.', 'success', 'outlet'); }
  catch (error) { if (token === state.generation) { $('#screen-outlet .outlet-heading h1').textContent = 'Карточка точки'; message($('#screen-outlet .outlet-grid'), error.message, 'error'); $('#sku-rows')?.replaceChildren(); $('.basket-bars')?.replaceChildren(); $('.twins-table tbody')?.replaceChildren(); syncStatus(error.message, 'error', 'outlet'); } }
}
export async function loadModel() {
  const token = ++state.generation; message($('#core-sync-status'), 'Загружаем анализ модели…');
  message($('#screen-model .model-top-grid'), 'Загружаем анализ модели…');
  message($('.hypotheses-section'), 'Факторы модели пока не опубликованы источником данных.');
  message($('.miss-region'), 'Детализация ошибок появится после публикации соответствующего отчёта.');
  try { const report = await apiGet('/api/insights'); if (token !== state.generation) return; renderReport(report); syncStatus('Анализ модели обновлён.', 'success', 'model'); }
  catch (error) { if (token === state.generation) { message($('#screen-model .model-top-grid'), error.message, 'error'); syncStatus(error.message, 'error', 'model'); } }
}
document.addEventListener('metrix:screen', (event) => {
  const { screen, repId, outletId } = event.detail || {};
  if (screen === 'plan') loadPlan(repId || $('#rep-select')?.value);
  if (screen === 'outlet') loadOutlet(outletId || new URL(location.href).searchParams.get('outlet'));
  if (screen === 'model') loadModel();
});
document.addEventListener('metrix:refresh', (event) => {
  const repId = event.detail?.repId;
  if (!repId) return;
  if (!$('#screen-plan').hidden && $('#rep-select')?.value === repId) loadPlan(repId);
  if (!$('#screen-outlet').hidden && state.outlet?.rep?.rep_id === repId) loadOutlet(new URL(location.href).searchParams.get('outlet'));
});
$('#rep-select')?.addEventListener('change', (event) => loadPlan(event.target.value));
const query = new URL(location.href).searchParams;
if (query.get('rep')) { const select = $('#rep-select'); if (select) select.value = query.get('rep'); }
if (query.get('screen') === 'outlet') loadOutlet(query.get('outlet'));
if (query.get('screen') === 'plan') loadPlan(query.get('rep') || $('#rep-select')?.value);
if (query.get('screen') === 'model') loadModel();
