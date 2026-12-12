import { client, config } from './supabase-client.js';

// Связка экранов «План ТП», «Карточка точки» и «Анализ модели» с теми же
// таблицами, которые наполняет backend/src/seed.ts.
const number = (value, digits = 0) => Number(value ?? 0).toLocaleString('ru-RU', {
  minimumFractionDigits: digits,
  maximumFractionDigits: digits,
});
const money = (value) => `${number(value)} ₸`;
const percent = (value) => `${number((Number(value) || 0) * 100)}%`;
const statusLabels = {
  placed: ['Поставил', 'status-placed'],
  rejected_space: ['Нет места', 'status-refused'],
  rejected_price: ['Цена', 'status-refused'],
  revisit: ['Перенос визита', 'status-refused'],
};
const actionLabels = { new: 'Новая постановка', current: 'Текущая', do_not_sell: 'Не продавать' };
const shortGroups = [
  ['напит', 'Напитки'], ['энергет', 'Напитки'], ['импульс', 'Импульс'],
  ['снек', 'Снеки'], ['шоколад', 'Шоколад'], ['корм', 'Корма'],
];

function node(tag, text, className) {
  const result = document.createElement(tag);
  if (text !== undefined && text !== null) result.textContent = String(text);
  if (className) result.className = className;
  return result;
}

function setText(selector, text) {
  const target = document.querySelector(selector);
  if (target) target.textContent = text;
}

function setUrl(key, value) {
  const url = new URL(window.location.href);
  if (value) url.searchParams.set(key, value);
  else url.searchParams.delete(key);
  window.history.replaceState({}, '', url);
}

function toast(message) {
  const target = document.querySelector('#toast');
  if (!target) return;
  target.textContent = message;
  target.hidden = false;
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => { target.hidden = true; }, 3200);
}

function navigate(screen) {
  const button = document.querySelector(`[data-screen="${screen}"]`);
  if (button) button.click();
}

function showRowsMessage(selector, columns, message) {
  const body = document.querySelector(selector);
  if (!body) return;
  const row = node('tr');
  const cell = node('td', message);
  cell.colSpan = columns;
  row.append(cell);
  body.replaceChildren(row);
}

async function fetchAll(buildQuery, pageSize = 1000) {
  const first = await buildQuery().range(0, pageSize - 1);
  if (first.error) throw first.error;
  const result = [...(first.data ?? [])];
  const count = first.count ?? result.length;
  for (let from = pageSize; from < count; from += pageSize) {
    const page = await buildQuery().range(from, Math.min(from + pageSize - 1, count - 1));
    if (page.error) throw page.error;
    result.push(...(page.data ?? []));
  }
  return result;
}

function latestStatuses(events) {
  const map = new Map();
  [...events].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    .forEach((event) => {
      if (event.plan_item_id !== null && event.plan_item_id !== undefined) {
        map.set(String(event.plan_item_id), event.status);
      }
    });
  return map;
}

function addStatus(cell, value) {
  const [label, className] = statusLabels[value] ?? ['Ожидает отметки', 'status-pending'];
  cell.append(node('span', label, `event-status ${className}`));
}

function addOutletLink(cell, outletId, subline = '') {
  const button = node('button', outletId, 'table-link');
  button.type = 'button';
  button.dataset.outletId = outletId;
  button.setAttribute('aria-label', `Открыть карточку точки ${outletId}`);
  cell.append(button);
  if (subline) cell.append(node('small', subline));
}

function makeTableRow(cells, numericIndexes = []) {
  const tr = node('tr');
  cells.forEach((value, index) => {
    const cell = node(index === 0 ? 'th' : 'td');
    if (index === 0) cell.scope = 'row';
    if (numericIndexes.includes(index)) cell.classList.add('num');
    cell.textContent = value ?? '—';
    tr.append(cell);
  });
  return tr;
}

function metric(label, value) {
  const wrapper = node('div'); wrapper.append(node('span', label), node('b', value, 'num')); return wrapper;
}

if (!config?.url || !config?.publishableKey || config.publishableKey.includes('replace_me')) {
  setText('#plan-data-status', 'Нет подключения к ядру. Обратитесь к администратору.');
  setText('#model-title', 'Нет подключения к данным модели');
  setText('#plan-new-footnote', 'Нет соединения с Supabase.');
  const outletHeading = document.querySelector('.outlet-heading');
  document.querySelector('#outlet-title')?.replaceChildren(node('span', 'Нет подключения к ядру'));
  outletHeading?.querySelectorAll('.heading-context').forEach((item) => { item.textContent = ''; });
  outletHeading?.querySelector('.outlet-state')?.replaceChildren(node('strong', 'Данные недоступны'), node('span', 'Настройте Supabase для загрузки карточки точки.'));
  document.querySelector('.basket-bars')?.replaceChildren(node('p', 'Нет соединения с Supabase.'));
  document.querySelector('.profile-note')?.replaceChildren(node('span', 'Профиль точки появится после подключения ядра.'));
  document.querySelector('.calibration-copy')?.replaceChildren(metric('Калибровка', '—'), metric('Собственные продажи', '—'), metric('Двойники', '—'));
  document.querySelector('.calibration-track')?.setAttribute('aria-label', 'Нет данных');
  showRowsMessage('.twins-table tbody', 4, 'Подключите Supabase для загрузки похожих точек.');
  showRowsMessage('#sku-rows', 6, 'Подключите Supabase для загрузки категорий и прогноза.');
  document.querySelector('.chart-groups')?.replaceChildren(node('p', 'Нет соединения с Supabase.'));
  document.querySelector('.chart-footnote')?.replaceChildren(node('span', 'Метрики модели появятся после подключения ядра.'));
  document.querySelector('.hypotheses-grid')?.replaceChildren(node('p', 'Отчёт модели не загружен.'));
  document.querySelector('.missing-data-panel')?.replaceChildren(node('p', 'Промахи модели появятся после подключения ядра.'));
} else {
  const lookups = { reps: [], skus: [], skusById: new Map(), repsById: new Map(), modelReport: null };
  const repSelect = document.querySelector('#rep-select');
  const planDataStatus = document.querySelector('#plan-data-status');
  let currentRepId = '';
  let currentOutletId = '';
  let currentPlan = [];
  let currentOutlets = new Map();
  let currentStatuses = new Map();
  let currentTab = 'new';
  let currentPage = 0;
  let currentSkuRows = [];
  let outletGeneration = 0;
  let planGeneration = 0;

  async function loadLookups() {
    const [reps, skus, reportResult] = await Promise.all([
      fetchAll(() => client.from('reps').select('rep_id, rep_name, supervisor_id, returns_count').order('rep_id')),
      fetchAll(() => client.from('skus').select('sku_id, name, sku_group, price_kzt, weight_kg, min_pack').order('sku_id')),
      client.from('model_report').select('id, payload, updated_at').eq('id', 'latest').maybeSingle(),
    ]);
    if (reportResult.error) throw reportResult.error;
    lookups.reps = reps;
    lookups.skus = skus;
    lookups.repsById = new Map(reps.map((rep) => [rep.rep_id, rep]));
    lookups.skusById = new Map(skus.map((sku) => [sku.sku_id, sku]));
    lookups.modelReport = reportResult.data;
    repSelect.replaceChildren(...reps.map((rep) => {
      const option = node('option', `${rep.rep_id}, ${rep.rep_name}`);
      option.value = rep.rep_id;
      return option;
    }));
    const urlRep = new URL(window.location.href).searchParams.get('rep');
    repSelect.value = lookups.repsById.has(urlRep) ? urlRep : (lookups.repsById.has('R01') ? 'R01' : reps[0]?.rep_id);
  }

  function planQuery(repId) {
    return () => client.from('plan_items')
      .select('id, rep_id, outlet_id, sku_id, action, units, amount_kzt, kg, reason, prob_pass_min_pack, expected_value_kzt', { count: 'exact' })
      .eq('rep_id', repId).order('id');
  }

  function eventsQuery(repId) {
    return () => client.from('field_events')
      .select('id, plan_item_id, rep_id, outlet_id, sku_id, status, note, created_at', { count: 'exact' })
      .eq('rep_id', repId).order('created_at');
  }

  async function loadPlan(repId) {
    const generation = ++planGeneration;
    currentRepId = repId;
    currentPage = 0;
    planDataStatus.textContent = `Загружаем план ${repId} из ядра…`;
    const rep = lookups.repsById.get(repId);
    setText('#rep-context', `${repId} ${rep?.rep_name ?? ''}`.trim());
    setText('#plan-supervisor-link', rep?.supervisor_id ? `Группа ${rep.supervisor_id}` : 'Сводка');
    setText('#plan-title', `План торгового представителя ${repId}`);
    setText('#plan-new-footnote', 'Загружаем строки плана…');
    showRowsMessage('#plan-new-rows', 8, 'Загружаем рекомендации…');
    showRowsMessage('#plan-current-rows', 6, 'Загружаем текущие отгрузки…');
    showRowsMessage('#plan-stop-rows', 4, 'Загружаем стоп-лист…');
    try {
      const [plan, outlets, events] = await Promise.all([
        fetchAll(planQuery(repId)),
        fetchAll(() => client.from('outlets').select('outlet_id, rep_id, type, district').eq('rep_id', repId).order('outlet_id')),
        fetchAll(eventsQuery(repId)),
      ]);
      if (generation !== planGeneration) return;
      currentPlan = plan;
      currentOutlets = new Map(outlets.map((outlet) => [outlet.outlet_id, outlet]));
      currentStatuses = latestStatuses(events);
      const news = plan.filter((item) => item.action === 'new')
        .sort((a, b) => Number(b.expected_value_kzt ?? 0) - Number(a.expected_value_kzt ?? 0));
      const current = plan.filter((item) => item.action === 'current');
      const stop = plan.filter((item) => item.action === 'do_not_sell');
      const currentAmount = current.reduce((sum, item) => sum + Number(item.amount_kzt || 0), 0);
      const currentKg = current.reduce((sum, item) => sum + Number(item.kg || 0), 0);
      const potential = news.reduce((sum, item) => sum + Number(item.expected_value_kzt ?? item.amount_kzt ?? 0), 0);
      setText('#rep-outlets', number(outlets.length));
      setText('#rep-new-count', number(news.length));
      setText('#rep-new-potential', money(potential));
      setText('#rep-current-kg', `${number(currentKg, 1)} кг`);
      setText('#tab-new-count', number(news.length));
      setText('#tab-current-count', number(current.length));
      setText('#tab-stop-count', number(stop.length));
      planDataStatus.textContent = `План ${repId} загружен: ${number(news.length)} рекомендаций, ${number(current.length)} товаров уже продаются.`;
      setText('#plan-new-footnote', `Показаны ${number(Math.min(news.length, 15))} наиболее приоритетных новых постановок.`);
      renderNewRows(news.slice(0, 15));
      renderCurrentRows(current);
      renderStopRows(stop);
      setUrl('rep', repId === 'R01' ? '' : repId);
    } catch (error) {
      if (generation !== planGeneration) return;
      console.error('Не удалось загрузить план представителя:', error);
      planDataStatus.textContent = 'Не удалось загрузить план. Проверьте подключение и обновите страницу.';
      showRowsMessage('#plan-new-rows', 8, 'Не удалось загрузить рекомендации. Проверьте подключение к ядру.');
      showRowsMessage('#plan-current-rows', 6, 'Не удалось загрузить текущий план.');
      showRowsMessage('#plan-stop-rows', 4, 'Не удалось загрузить стоп-лист.');
    }
  }

  function renderNewRows(items) {
    const body = document.querySelector('#plan-new-rows');
    if (!items.length) return showRowsMessage('#plan-new-rows', 8, 'Для этого представителя нет новых рекомендаций.');
    body.replaceChildren(...items.map((item, index) => {
      const outlet = currentOutlets.get(item.outlet_id);
      const sku = lookups.skusById.get(item.sku_id);
      const tr = node('tr');
      tr.append(node('td', String(index + 1), 'num'));
      const outletCell = node('th'); outletCell.scope = 'row';
      addOutletLink(outletCell, item.outlet_id, [outlet?.type, outlet?.district].filter(Boolean).join(' · '));
      tr.append(outletCell);
      const skuCell = node('td'); skuCell.append(node('b', item.sku_id), document.createTextNode(` ${sku?.name ?? item.sku_id}`));
      skuCell.append(node('small', `min_pack ${number(sku?.min_pack)} шт · ${sku?.sku_group ?? ''}`)); tr.append(skuCell);
      const amountCell = node('td', `${number(item.units, 1)} шт/мес.`, 'num'); amountCell.append(node('small', `${number(item.kg, 1)} кг`)); tr.append(amountCell);
      tr.append(node('td', money(item.expected_value_kzt ?? item.amount_kzt), 'num'));
      const probability = Number(item.prob_pass_min_pack);
      const chanceCell = node('td');
      if (Number.isFinite(probability)) {
        const bar = node('span', undefined, 'chance');
        const fill = node('i'); fill.style.setProperty('--chance', `${Math.max(0, Math.min(100, probability * 100))}%`); bar.append(fill);
        chanceCell.append(bar, node('b', percent(probability), 'num'));
      } else chanceCell.textContent = '—';
      tr.append(chanceCell);
      tr.append(node('td', item.reason || 'Причина не указана'));
      const statusCell = node('td'); addStatus(statusCell, currentStatuses.get(String(item.id))); tr.append(statusCell);
      return tr;
    }));
  }

  function renderCurrentRows(items) {
    const pageSize = 50;
    const start = currentPage * pageSize;
    const visible = items.slice(start, start + pageSize);
    const body = document.querySelector('#plan-current-rows');
    if (!items.length) showRowsMessage('#plan-current-rows', 6, 'Текущих отгрузок нет.');
    else body.replaceChildren(...visible.map((item) => {
      const outlet = currentOutlets.get(item.outlet_id);
      const sku = lookups.skusById.get(item.sku_id);
      const tr = node('tr');
      const outletCell = node('th'); outletCell.scope = 'row'; addOutletLink(outletCell, item.outlet_id, outlet?.type ?? ''); tr.append(outletCell);
      const skuCell = node('td'); skuCell.append(node('b', item.sku_id), document.createTextNode(` ${sku?.name ?? item.sku_id}`)); tr.append(skuCell);
      tr.append(node('td', `${number(item.units, 1)} шт`, 'num'));
      tr.append(node('td', money(item.amount_kzt), 'num'));
      tr.append(node('td', `${number(item.kg, 1)} кг`, 'num'));
      const statusCell = node('td'); addStatus(statusCell, currentStatuses.get(String(item.id))); tr.append(statusCell);
      return tr;
    }));
    const pages = document.querySelector('#plan-current-pages');
    pages.replaceChildren();
    if (items.length > pageSize) {
      const prev = node('button', 'Назад', 'button button-secondary'); prev.type = 'button'; prev.disabled = currentPage === 0;
      prev.addEventListener('click', () => { currentPage--; renderCurrentRows(items); });
      const next = node('button', 'Дальше', 'button button-secondary'); next.type = 'button'; next.disabled = start + pageSize >= items.length;
      next.addEventListener('click', () => { currentPage++; renderCurrentRows(items); });
      pages.append(prev, node('span', ` Строки ${number(start + 1)}–${number(Math.min(start + pageSize, items.length))} из ${number(items.length)} `), next);
    }
  }

  function renderStopRows(items) {
    const body = document.querySelector('#plan-stop-rows');
    if (!items.length) return showRowsMessage('#plan-stop-rows', 4, 'Стоп-лист пуст.');
    body.replaceChildren(...items.map((item) => {
      const outlet = currentOutlets.get(item.outlet_id);
      const sku = lookups.skusById.get(item.sku_id);
      const tr = node('tr');
      const outletCell = node('th'); outletCell.scope = 'row'; addOutletLink(outletCell, item.outlet_id, outlet?.type ?? ''); tr.append(outletCell);
      const skuCell = node('td'); skuCell.append(node('b', item.sku_id), document.createTextNode(` ${sku?.name ?? item.sku_id}`)); tr.append(skuCell);
      tr.append(node('td', item.reason || 'Причина не указана'));
      tr.append(node('td', item.category ?? sku?.sku_group ?? '—'));
      return tr;
    }));
  }

  function prepareOutletPicker() {
    const heading = document.querySelector('.outlet-heading');
    if (!heading || document.querySelector('#outlet-query')) return;
    const controls = node('form', undefined, 'outlet-picker');
    controls.setAttribute('role', 'search');
    const input = node('input'); input.id = 'outlet-query'; input.type = 'search'; input.placeholder = 'Например, 00047'; input.setAttribute('aria-label', 'Номер торговой точки');
    const button = node('button', 'Открыть точку', 'button button-secondary'); button.type = 'submit';
    const status = node('p', '', 'table-footnote'); status.id = 'outlet-data-status'; status.setAttribute('role', 'status');
    controls.append(input, button, status); heading.after(controls);
    controls.addEventListener('submit', (event) => { event.preventDefault(); loadOutlet(input.value); });
    document.querySelector('#outlet-title').replaceChildren(node('span', 'Выберите точку', 'num'));
    heading.querySelectorAll('.heading-context').forEach((item) => { item.textContent = ''; });
    heading.querySelector('.outlet-state')?.replaceChildren(node('strong', 'Нет выбранной точки'), node('span', 'Введите код, чтобы загрузить данные из ядра.'));
    document.querySelector('.basket-bars')?.replaceChildren(node('p', 'Данные корзины появятся после выбора точки.'));
    document.querySelector('.profile-note')?.replaceChildren(node('span', 'Нет загруженного профиля точки.'));
    document.querySelector('.calibration-copy')?.replaceChildren(metric('Калибровка', '—'), metric('Собственные продажи', '—'), metric('Двойники', '—'));
    showRowsMessage('.twins-table tbody', 4, 'Выберите точку.');
    showRowsMessage('#sku-rows', 6, 'Выберите точку для загрузки 40 SKU.');
    document.querySelector('.chart-groups')?.replaceChildren(node('p', 'Загружаем метрики модели из ядра…'));
    document.querySelector('.hypotheses-grid')?.replaceChildren(node('p', 'Загружаем отчёт модели…'));
    document.querySelector('.missing-data-panel')?.replaceChildren(node('p', 'Загружаем ошибки модели…'));
  }

  function renderOutlet(outlet, categories, plans, events) {
    const rep = lookups.repsById.get(outlet.rep_id);
    const title = document.querySelector('#outlet-title');
    title.replaceChildren(node('span', outlet.outlet_id, 'num'), document.createTextNode(`, ${outlet.type ?? 'Торговая точка'}`));
    const header = document.querySelector('.outlet-heading');
    const contexts = header.querySelectorAll('.heading-context');
    if (contexts[0]) {
      contexts[0].replaceChildren(
        document.createTextNode(`Район ${outlet.district ?? '—'} · ${outlet.locality ?? '—'} · ${number(outlet.area_m2, 0)} м² · ${number(outlet.checkouts, 0)} касс · `),
        node('b', `${outlet.rep_id} ${rep?.rep_name ?? ''}`),
      );
    }
    if (contexts[1]) contexts[1].textContent = outlet.opened_at ? `Открыта ${new Date(outlet.opened_at).toLocaleDateString('ru-RU')}` : '';
    const state = header.querySelector('.outlet-state');
    if (state) state.replaceChildren(node('strong', outlet.is_key_account ? 'Ключевой клиент' : 'Торговая точка'), node('span', `${number(outlet.n_orders_total)} заказов · ${number(outlet.n_active_skus)} активных SKU`));
    const basket = document.querySelector('.basket-bars');
    const shares = outlet.basket_shares ?? {};
    const basketEntries = Object.entries(shares).sort((a, b) => Number(b[1]) - Number(a[1]));
    basket.replaceChildren(...basketEntries.map(([group, share]) => {
      const row = node('div', undefined, 'basket-row');
      row.append(node('span', group));
      const track = node('div', undefined, 'basket-track'); const fill = node('i'); fill.style.setProperty('--bar', `${Math.max(0, Math.min(100, Number(share) * 100))}%`); track.append(fill);
      row.append(track, node('b', percent(share), 'num'));
      return row;
    }));
    const topGroup = basketEntries[0]?.[0];
    const profile = document.querySelector('.profile-note');
    profile.replaceChildren(node('b', topGroup ? `Наибольшая доля: ${topGroup}.` : 'Профиль корзины не рассчитан'), document.createTextNode(' Доли рассчитаны ядром по истории точки.'));
    const calibration = document.querySelector('.calibration-copy');
    const own = Math.max(0, Math.min(1, Number(outlet.calibration_weight ?? 0)));
    calibration.replaceChildren(
      metric('Калибровка', outlet.n_orders_total ? `${number(Math.min(30, outlet.n_orders_total))} из 30 заказов` : 'Недостаточно истории'),
      metric('Собственные продажи', percent(own)), metric('Двойники', percent(1 - own)),
    );
    const track = document.querySelector('.calibration-track');
    track.setAttribute('aria-label', `Собственные продажи ${percent(own)}, двойники ${percent(1 - own)}`);
    track.firstElementChild.style.width = `${own * 100}%`;
    const twinsBody = document.querySelector('.twins-table tbody');
    const twins = outlet.similar_outlets ?? [];
    twinsBody.replaceChildren(...(twins.length ? twins : [{}]).map((twin) => {
      const tr = node('tr');
      const linkCell = node('th'); linkCell.scope = 'row';
      if (twin.outlet_id) addOutletLink(linkCell, twin.outlet_id); else linkCell.textContent = 'Похожих точек нет';
      tr.append(linkCell, node('td', twin.similarity == null ? '—' : percent(twin.similarity), 'num'), node('td', twin.type ?? '—'), node('td', twin.monthly_revenue_kzt == null ? '—' : money(twin.monthly_revenue_kzt), 'num'));
      return tr;
    }));
    const planBySku = new Map(plans.map((item) => [item.sku_id, item]));
    const statuses = latestStatuses(events);
    currentSkuRows = categories.map((category) => {
      const sku = lookups.skusById.get(category.sku_id) ?? { sku_id: category.sku_id };
      const plan = planBySku.get(category.sku_id);
      return { category: category.category, sku, plan, status: plan ? statuses.get(String(plan.id)) : null };
    });
    renderSkuRows();
    currentOutletId = outlet.outlet_id;
    setText('#outlet-data-status', `Показаны ${number(categories.length)} товаров и их категории.`);
    document.querySelector('#outlet-query').value = outlet.outlet_id;
    setUrl('outlet', outlet.outlet_id);
  }

  function renderSkuRows() {
    const body = document.querySelector('#sku-rows');
    if (!currentSkuRows.length) return showRowsMessage('#sku-rows', 6, 'Категории для этой точки не найдены.');
    body.replaceChildren(...currentSkuRows.map(({ category, sku, plan, status }) => {
      const tr = node('tr'); tr.dataset.group = sku.sku_group ?? '';
      const skuCell = node('th'); skuCell.scope = 'row'; skuCell.textContent = sku.sku_id; tr.append(skuCell);
      tr.append(node('td', sku.sku_group ?? '—'), node('td', category));
      const state = plan ? actionLabels[plan.action] ?? plan.action : 'Нет строки плана';
      const statusCell = node('td', state);
      if (status) { statusCell.append(document.createElement('br')); addStatus(statusCell, status); }
      tr.append(statusCell);
      tr.append(node('td', plan ? `${number(plan.units, 1)} шт` : '—', 'num'));
      tr.append(node('td', plan ? money(plan.amount_kzt) : '—', 'num'));
      const name = sku.name ? ` ${sku.name}` : '';
      skuCell.append(node('small', name.trim()));
      return tr;
    }));
    document.querySelector('#sku-search').dispatchEvent(new Event('input', { bubbles: true }));
  }

  function outletIdCandidates(rawId) {
    const value = String(rawId ?? '').trim().toUpperCase();
    const digits = value.replace(/^O/, '');
    if (!/^\d{1,5}$/.test(digits)) return [];
    const numberId = String(Number(digits));
    const padded4 = numberId.padStart(4, '0');
    const padded5 = numberId.padStart(5, '0');
    return [...new Set([value, digits, numberId, padded4, padded5, `O${digits}`, `O${padded4}`, `O${padded5}`])];
  }

  async function loadOutlet(rawId) {
    const candidates = outletIdCandidates(rawId);
    if (!candidates.length) {
      setText('#outlet-data-status', 'Введите номер точки, например 00047.');
      return;
    }
    const generation = ++outletGeneration;
    setText('#outlet-data-status', `Ищем точку ${String(rawId).trim()} в ядре…`);
    try {
      const outletResult = await client.from('outlets')
        .select('outlet_id, rep_id, type, area_m2, checkouts, district, locality, is_key_account, opened_at, monthly_revenue_kzt, n_orders_total, n_active_skus, calibration_weight, basket_shares, similar_outlets')
        .in('outlet_id', candidates);
      if (outletResult.error) throw outletResult.error;
      if (generation !== outletGeneration) return;
      const outletById = new Map((outletResult.data ?? []).map((outlet) => [outlet.outlet_id, outlet]));
      const outlet = candidates.map((candidate) => outletById.get(candidate)).find(Boolean);
      if (!outlet) throw new Error(`Точка ${String(rawId).trim()} не найдена.`);
      const outletId = outlet.outlet_id;
      const [categories, plans, events] = await Promise.all([
        fetchAll(() => client.from('outlet_sku_categories').select('outlet_id, sku_id, category').eq('outlet_id', outletId).order('sku_id')),
        fetchAll(() => client.from('plan_items').select('id, rep_id, outlet_id, sku_id, action, units, amount_kzt, kg, reason, prob_pass_min_pack, expected_value_kzt').eq('outlet_id', outletId).order('sku_id')),
        fetchAll(() => client.from('field_events').select('id, plan_item_id, rep_id, outlet_id, sku_id, status, note, created_at').eq('outlet_id', outletId).order('created_at')),
      ]);
      if (generation !== outletGeneration) return;
      renderOutlet(outlet, categories, plans, events);
    } catch (error) {
      if (generation === outletGeneration) {
        console.error('Не удалось загрузить карточку точки:', error);
        setText('#outlet-data-status', error.message.includes('не найдена')
          ? error.message
          : 'Не удалось загрузить карточку. Проверьте подключение к ядру и попробуйте снова.');
      }
    }
  }

  function groupShort(name) {
    const normalized = String(name ?? '').toLowerCase();
    return shortGroups.find(([part]) => normalized.includes(part))?.[1] ?? name;
  }

  function renderModel(reportRow) {
    const payload = reportRow?.payload;
    if (!payload) throw new Error('Таблица model_report не содержит отчёт latest.');
    const groups = payload.val_by_group ?? [];
    setText('#model-title', 'Проверка ядра на val_pairs');
    const modelHeading = document.querySelector('#screen-model .page-heading .heading-context');
    if (modelHeading) modelHeading.textContent = `${payload.engine ?? 'Модель'} · ${number(payload.val_by_group?.reduce((sum, row) => sum + Number(row.n_pairs || 0), 0))} пар · обновлено ${new Date(reportRow.updated_at).toLocaleString('ru-RU')}`;
    const baseline = new Map([...document.querySelectorAll('.baseline-table tbody tr')].map((tr) => {
      const title = tr.querySelector('th')?.textContent?.trim();
      const value = Number((tr.querySelector('td')?.textContent ?? '').replace(',', '.').replace(/[^0-9.]/g, ''));
      return [title, value];
    }));
    const chart = document.querySelector('.chart-groups');
    chart.replaceChildren(...groups.map((item) => {
      const group = node('div', undefined, 'chart-group');
      const bars = node('div', undefined, 'bar-pair');
      const baseValue = baseline.get(item.sku_group);
      if (Number.isFinite(baseValue)) {
        const base = node('span', undefined, 'bar-base'); base.style.setProperty('--height', `${Math.min(100, baseValue / 4 * 100)}%`); base.append(node('b', `${number(baseValue, 2)}×`)); bars.append(base);
      }
      const modelValue = Number(item.fold_error);
      const modelBar = node('span', undefined, 'bar-model'); modelBar.style.setProperty('--height', `${Math.min(100, modelValue / 4 * 100)}%`); modelBar.append(node('b', `${number(modelValue, 2)}×`));
      modelBar.setAttribute('aria-label', `${item.sku_group}: ошибка модели ${number(modelValue, 2)} раза`);
      bars.append(modelBar);
      group.append(bars, node('span', groupShort(item.sku_group), 'group-name'));
      return group;
    }));
    const foot = document.querySelector('.chart-footnote');
    foot.replaceChildren(document.createTextNode(`Общая ошибка ядра: `), node('b', `${number(payload.val_overall_fold_error, 4)}×`), document.createTextNode(` · WAPE ${percent(payload.val_overall_wape)}.`));
    let reportTable = document.querySelector('#model-group-table');
    if (!reportTable) {
      reportTable = node('table', undefined, 'data-table model-group-table'); reportTable.id = 'model-group-table';
      const wrap = node('div', undefined, 'table-scroll'); wrap.append(reportTable); document.querySelector('.baseline-region').append(wrap);
    }
    const head = node('thead'); const headRow = node('tr');
    ['Товарная группа', 'Пар', 'Ошибка ядра', 'WAPE'].forEach((title) => headRow.append(node('th', title)));
    head.append(headRow);
    const body = node('tbody');
    groups.forEach((item) => body.append(makeTableRow([item.sku_group, number(item.n_pairs), `${number(item.fold_error, 4)}×`, percent(item.wape)], [1, 2, 3])));
    reportTable.replaceChildren(head, body);
    renderModelFacts(payload);
    renderTopErrors(payload.top3_errors ?? []);
  }

  function renderModelFacts(payload) {
    const target = document.querySelector('.hypotheses-grid');
    const clean = payload.clean_stats ?? {};
    const stability = payload.category_stability_minus_30d ?? {};
    const season = payload.winter_seasonality ?? {};
    const facts = [
      ['Качество прогноза', `${number(payload.val_overall_fold_error, 4)}×`, `WAPE ${percent(payload.val_overall_wape)} · ${payload.engine ?? 'модель'}`],
      ['Устойчивость категорий', percent(stability.same_category_share), `ARI ${number(stability.mean_ari, 4)} · ${number(payload.category_summary?.total_rows)} строк`],
      ['Очистка данных', number(clean.raw_rows), `${number(clean.duplicates_removed)} дублей удалено · ${number(clean.corrupted_units_repaired)} строк восстановлено`],
    ];
    const seasonEntries = Object.entries(season);
    if (seasonEntries.length) facts.push(['Зимний коэффициент', `${seasonEntries.length} групп`, seasonEntries.map(([group, value]) => `${groupShort(group)} ${number(Number(value) * 100, 1)}%`).join(' · ')]);
    target.replaceChildren(...facts.map(([title, value, note]) => {
      const card = node('article', undefined, 'hypothesis');
      const head = node('div', undefined, 'hypothesis-head'); head.append(node('h3', title), node('span', value, 'hypothesis-main num'));
      card.append(head, node('p', note)); return card;
    }));
  }

  function renderTopErrors(errors) {
    const region = document.querySelector('.miss-region');
    const heading = region.querySelector('.region-subtitle');
    if (heading) heading.textContent = 'Фактические промахи из model_report';
    let table = region.querySelector('#model-errors-table');
    if (!table) {
      table = node('table', undefined, 'data-table'); table.id = 'model-errors-table';
      const wrap = node('div', undefined, 'table-scroll'); wrap.append(table); region.querySelector('.missing-data-panel')?.replaceWith(wrap);
      if (!region.querySelector('.missing-data-panel')) region.append(wrap);
    }
    const head = node('thead'); const row = node('tr');
    ['Точка', 'SKU', 'Группа', 'Прогноз', 'Факт', 'Направление', 'Ошибка'].forEach((value) => row.append(node('th', value)));
    head.append(row);
    const body = node('tbody');
    if (!errors.length) {
      const empty = node('tr'); const cell = node('td', 'В model_report нет списка ошибок.'); cell.colSpan = 7; empty.append(cell); body.append(empty);
    } else errors.forEach((error) => {
      const tr = node('tr');
      const outletCell = node('th'); outletCell.scope = 'row'; addOutletLink(outletCell, error.outlet_id); tr.append(outletCell);
      tr.append(node('td', `${error.sku_id} · ${error.sku_name ?? ''}`));
      tr.append(node('td', error.sku_group ?? '—'));
      tr.append(node('td', `${number(error.predicted_units, 1)} шт`, 'num'));
      tr.append(node('td', `${number(error.actual_units, 1)} шт`, 'num'));
      tr.append(node('td', error.direction === 'over' ? 'Перепрогноз' : 'Недопрогноз'));
      tr.append(node('td', `${number(error.fold_error, 2)}×`, 'num'));
      body.append(tr);
    });
    table.replaceChildren(head, body);
  }

  function installClickHandlers() {
    document.addEventListener('click', (event) => {
      const outletLink = event.target.closest('[data-outlet-id]');
      if (outletLink) {
        loadOutlet(outletLink.dataset.outletId);
        navigate('outlet');
        return;
      }
      const screenLink = event.target.closest('[data-screen="outlet"], [data-open-screen="outlet"]');
      if (screenLink && event.isTrusted) {
        const requested = new URL(window.location.href).searchParams.get('outlet');
        loadOutlet(requested || currentOutletId || 'O0001');
      }
    });
    repSelect.addEventListener('change', () => loadPlan(repSelect.value));
    document.querySelectorAll('[data-plan-tab]').forEach((tab) => tab.addEventListener('click', () => {
      currentTab = tab.dataset.planTab;
      if (currentTab === 'current') currentPage = 0;
      setUrl('tab', currentTab === 'new' ? '' : currentTab);
    }));
  }

  async function search(term) {
    const query = String(term ?? '').trim();
    if (!query) return;
    const normalized = query.toUpperCase();
    const rep = lookups.reps.find((item) => item.rep_id === normalized || item.rep_name.toLowerCase().includes(query.toLowerCase()));
    if (rep) {
      repSelect.value = rep.rep_id; await loadPlan(rep.rep_id); navigate('plan'); toast(`Открыт план ${rep.rep_id}.`); return;
    }
    if (/^O?\d{1,5}$/.test(normalized)) {
      await loadOutlet(normalized); navigate('outlet'); return;
    }
    const sku = lookups.skus.find((item) => item.sku_id === normalized || item.name.toLowerCase().includes(query.toLowerCase()));
    if (sku) {
      const { data, error } = await client.from('plan_items').select('rep_id').eq('sku_id', sku.sku_id).order('rep_id').limit(1).maybeSingle();
      if (error) throw error;
      if (data?.rep_id) {
        repSelect.value = data.rep_id; await loadPlan(data.rep_id); navigate('plan');
        const row = [...document.querySelectorAll('#plan-new-rows tr, #plan-current-rows tr, #plan-stop-rows tr')].find((item) => item.textContent.includes(sku.sku_id));
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        toast(`Показан ${sku.sku_id} в плане ${data.rep_id}.`); return;
      }
      toast(`SKU ${sku.sku_id} не найден в плане.`); return;
    }
    const { data, error } = await client.from('outlets').select('outlet_id').ilike('outlet_id', `%${query}%`).order('outlet_id').limit(1).maybeSingle();
    if (error) throw error;
    if (data?.outlet_id) { await loadOutlet(data.outlet_id); navigate('outlet'); return; }
    toast(`По запросу «${query}» совпадений в ядре нет.`);
  }

  window.METRIX_CORE = { search, loadPlan, loadOutlet };
  prepareOutletPicker();
  installClickHandlers();

  loadLookups().then(async () => {
    const url = new URL(window.location.href);
    await loadPlan(repSelect.value);
    try { renderModel(lookups.modelReport); }
    catch (error) { console.error('Не удалось загрузить отчёт модели:', error); setText('#model-title', 'Отчёт модели пока недоступен'); }
    const requestedOutlet = url.searchParams.get('outlet');
    if (requestedOutlet) await loadOutlet(requestedOutlet);
    client.channel('metrix-all-screens')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'field_events' }, async (payload) => {
        const event = payload.new && Object.keys(payload.new).length ? payload.new : payload.old;
        if (event?.rep_id === currentRepId) await loadPlan(currentRepId);
        if (event?.outlet_id === currentOutletId) await loadOutlet(currentOutletId);
      })
      .subscribe();
  }).catch((error) => {
    console.error('Не удалось загрузить справочники ядра:', error);
    planDataStatus.textContent = 'Не удалось загрузить справочники. Проверьте подключение к ядру.';
    setText('#model-title', 'Отчёт модели пока недоступен');
    setText('#outlet-data-status', 'Данные не загрузились. Проверьте подключение к ядру.');
  });
}
