import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.120.0';

const config = window.METRIX_SUPABASE_CONFIG;
const status = document.querySelector('#core-sync-status');
const supervisorSelect = document.querySelector('#supervisor-select');
const formatNumber = (value, digits = 0) => Number(value || 0).toLocaleString('ru-RU', {
  maximumFractionDigits: digits,
  minimumFractionDigits: digits,
});

function setText(selector, value) {
  const node = document.querySelector(selector);
  if (node) node.textContent = value;
}

function setLoading(message) {
  status.textContent = message;
  const row = document.createElement('tr');
  const cell = document.createElement('td');
  cell.colSpan = 6;
  cell.textContent = message;
  row.append(cell);
  document.querySelector('#team-rows').replaceChildren(row);
}

async function fetchAll(client, table, columns, repIds) {
  const pageSize = 1000;
  const orderBy = { plan_items: 'id', field_events: 'id', outlets: 'outlet_id', reps: 'rep_id' }[table];
  function page(from, to) {
    let query = client.from(table).select(columns, { count: 'exact' }).order(orderBy);
    if (repIds) query = query.in('rep_id', repIds);
    return query.range(from, to);
  }

  const first = await page(0, pageSize - 1);
  if (first.error) throw first.error;
  const rows = [...(first.data ?? [])];
  const pageCount = Math.ceil((first.count ?? rows.length) / pageSize);
  const remaining = Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) => index + 1);
  for (let start = 0; start < remaining.length; start += 6) {
    const batch = remaining.slice(start, start + 6);
    const pages = await Promise.all(batch.map((index) => page(index * pageSize, (index + 1) * pageSize - 1)));
    for (const result of pages) {
      if (result.error) throw result.error;
      rows.push(...(result.data ?? []));
    }
  }
  return rows;
}

function renderTeam(reps, outlets, plans) {
  const tbody = document.querySelector('#team-rows');
  const outletCounts = new Map();
  const repStats = new Map();
  for (const outlet of outlets) outletCounts.set(outlet.rep_id, (outletCounts.get(outlet.rep_id) ?? 0) + 1);
  for (const rep of reps) {
    repStats.set(rep.rep_id, { newRows: [], returns: Number(rep.returns_count) || 0 });
  }
  for (const row of plans) {
    const stat = repStats.get(row.rep_id);
    if (!stat) continue;
    if (row.action === 'new') stat.newRows.push(row);
  }

  tbody.replaceChildren();
  for (const rep of reps) {
    const stat = repStats.get(rep.rep_id);
    const expected = stat.newRows.reduce((sum, item) => sum + Number(item.expected_value_kzt ?? item.amount_kzt ?? 0), 0);
    const probabilities = stat.newRows.map((item) => Number(item.prob_pass_min_pack)).filter(Number.isFinite);
    const chance = probabilities.length
      ? probabilities.reduce((sum, value) => sum + value, 0) / probabilities.length * 100
      : 0;
    const count = stat.newRows.length;
    const progress = Math.min(100, count / 15 * 100);
    const tr = document.createElement('tr');
    tr.dataset.rep = rep.rep_id;
    const name = document.createElement('th');
    name.scope = 'row';
    const code = document.createElement('span');
    code.className = 'rep-code';
    code.textContent = rep.rep_id;
    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'rep-name-button';
    label.setAttribute('aria-label', `Открыть план ${rep.rep_id} ${rep.rep_name}`);
    label.textContent = rep.rep_name;
    name.append(code, label);
    tr.append(name);
    for (const value of [formatNumber(outletCounts.get(rep.rep_id) ?? 0), `${count}/15`, `${formatNumber(expected)} ₸`, `${formatNumber(chance)}%`, formatNumber(stat.returns)]) {
      const td = document.createElement('td');
      td.className = 'num';
      td.textContent = value;
      tr.append(td);
    }
    const progressCell = tr.children[2];
    progressCell.classList.remove('num');
    const meter = document.createElement('span');
    meter.className = 'mini-progress';
    const labelCount = document.createElement('span');
    labelCount.textContent = `${count}/15`;
    const bar = document.createElement('i');
    bar.style.setProperty('--progress', `${progress}%`);
    meter.replaceChildren(labelCount, bar);
    progressCell.replaceChildren(meter);
    tbody.append(tr);
  }
  setText('#team-footnote', 'Число точек, возвраты и план загружены из Supabase.');
}

function renderSummary(reps, outlets, plans, events, supervisorId) {
  const repIds = new Set(reps.map((rep) => rep.rep_id));
  const current = plans.filter((row) => row.action === 'current');
  const news = plans.filter((row) => row.action === 'new');
  const stops = plans.filter((row) => row.action === 'do_not_sell');
  const currentAmount = current.reduce((sum, row) => sum + Number(row.amount_kzt || 0), 0);
  const currentUnits = current.reduce((sum, row) => sum + Number(row.units || 0), 0);
  const currentKg = current.reduce((sum, row) => sum + Number(row.kg || 0), 0);
  const potential = news.reduce((sum, row) => sum + Number(row.expected_value_kzt ?? row.amount_kzt ?? 0), 0);
  const placed = new Set(events
    .filter((event) => event.status === 'placed' && event.plan_item_id != null)
    .map((event) => String(event.plan_item_id)));
  const placedForNew = news.filter((row) => placed.has(String(row.id))).length;
  const completion = news.length ? Math.round(placedForNew / news.length * 100) : 0;
  const outletCount = outlets.filter((outlet) => repIds.has(outlet.rep_id)).length;

  setText('#group-context', `Группа ${supervisorId} · ${reps.length} торговых представителей · ${formatNumber(outletCount)} точек`);
  setText('#team-subtitle', `План группы ${supervisorId}`);
  setText('#current-amount', formatNumber(currentAmount));
  setText('#current-units', `${formatNumber(currentUnits, 2)} шт`);
  setText('#current-kg', `${formatNumber(currentKg, 3)} кг`);
  setText('#new-potential', formatNumber(potential));
  setText('#new-count', `${formatNumber(news.length)} постановок`);
  setText('#completed-count', formatNumber(placedForNew));
  setText('#completed-total', formatNumber(news.length));
  setText('#completed-percent', `${completion}%`);
  setText('#completed-bar', '');
  const bar = document.querySelector('#completed-bar');
  bar.style.setProperty('--progress', `${completion}%`);
  const progress = bar.closest('[role="progressbar"]');
  progress.setAttribute('aria-valuenow', String(completion));
  setText('#stop-count', formatNumber(stops.length));

  const reasons = [
    ['rejected_space', '#refused-space-share', '#refused-space-bar'],
    ['rejected_price', '#refused-price-share', '#refused-price-bar'],
    ['revisit', '#revisit-share', '#revisit-bar'],
  ];
  const refusedEvents = events.filter((event) => event.status !== 'placed');
  for (const [eventStatus, shareSelector, barSelector] of reasons) {
    const share = refusedEvents.length
      ? Math.round(events.filter((event) => event.status === eventStatus).length / refusedEvents.length * 100)
      : 0;
    setText(shareSelector, `${share}%`);
    document.querySelector(barSelector).style.setProperty('--share', `${share}%`);
  }
  setText('#events-footnote', events.length
    ? `Загружено ${formatNumber(events.length)} отметок из Telegram.`
    : 'Пока нет отметок из Telegram.');
}

if (!config?.url || !config?.publishableKey || config.publishableKey.includes('replace_me')) {
  setLoading('Нет подключения к данным. Обратитесь к администратору.');
} else {
  const client = createClient(config.url, config.publishableKey);
  let reps = [];
  let outlets = [];
  let activeReps = [];
  let activePlans = [];
  let modelReport = null;
  let generation = 0;

  async function refreshDashboard() {
    const requestId = ++generation;
    const supervisorId = supervisorSelect.value;
    if (!supervisorId) { setLoading('В базе нет супервайзеров.'); return; }
    setLoading(`Загружаю данные ${supervisorId}…`);
    try {
      const groupReps = reps.filter((rep) => rep.supervisor_id === supervisorId);
      const repIds = groupReps.map((rep) => rep.rep_id);
      if (!repIds.length) {
        // новый супервайзер без представителей: пустая команда и нулевые показатели, а не ошибка
        activeReps = [];
        activePlans = [];
        renderTeam([], outlets, []);
        renderSummary([], outlets, [], [], supervisorId);
        setLoading(`У ${supervisorId} пока нет торговых представителей. Назначьте их в разделе «Супервайзеры».`);
        status.textContent = '';
        return;
      }
      const [plans, events] = await Promise.all([
        fetchAll(client, 'plan_items', 'id, rep_id, action, units, amount_kzt, kg, expected_value_kzt, prob_pass_min_pack', repIds),
        fetchAll(client, 'field_events', 'id, plan_item_id, rep_id, status', repIds),
      ]);
      if (requestId !== generation) return;
      activeReps = groupReps;
      activePlans = plans;
      renderTeam(groupReps, outlets, plans);
      renderSummary(groupReps, outlets, plans, events, supervisorId);
      const stamp = new Date().toLocaleString('ru-RU');
      const generatedAt = modelReport?.payload?.generated_at_utc || modelReport?.updated_at;
      const generatedLabel = generatedAt ? new Date(generatedAt).toLocaleString('ru-RU') : stamp;
      status.textContent = `Расчёт ядра: ${generatedLabel}`;
    } catch (error) {
      if (requestId !== generation) return;
      setLoading(`Не удалось прочитать данные ядра: ${error.message}`);
    }
  }

  async function initialize() {
    try {
      const [loadedReps, loadedOutlets, loadedModelReport, directory] = await Promise.all([
        fetchAll(client, 'reps', 'rep_id, rep_name, supervisor_id, returns_count'),
        fetchAll(client, 'outlets', 'outlet_id, rep_id'),
        client.from('model_report').select('payload, updated_at').eq('id', 'latest').maybeSingle()
          .then(({ data, error }) => { if (error) throw error; return data; }),
        // Запрашиваем справочник параллельно: последовательный запрос добавлял
        // ещё один полный сетевой круг перед загрузкой сводки.
        client.from('supervisors').select('supervisor_id, supervisor_name, status')
          .then(({ data, error }) => (error ? [] : data ?? [])),
      ]);
      reps = loadedReps;
      outlets = loadedOutlets;
      modelReport = loadedModelReport;
      // справочник супервайзеров (имя, статус); если миграция ещё не применена — ID из reps
      const names = new Map(directory.map((row) => [row.supervisor_id, row]));
      const withReps = new Set(reps.map((rep) => rep.supervisor_id).filter(Boolean));
      const groups = [...new Set([...withReps, ...directory.filter((row) => row.status === 'active').map((row) => row.supervisor_id)])]
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      supervisorSelect.replaceChildren(...groups.map((group) => {
        const option = document.createElement('option');
        option.value = group;
        const name = names.get(group)?.supervisor_name;
        option.textContent = name && name !== group ? `${group} · ${name}` : group;
        return option;
      }));
      const requested = new URL(window.location.href).searchParams.get('sv');
      supervisorSelect.value = groups.includes(requested) ? requested : (groups[0] ?? '');
      supervisorSelect.addEventListener('change', refreshDashboard);
      await refreshDashboard();
      client
        .channel('metrix-dashboard-progress')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'field_events' }, async () => {
          const repIds = activeReps.map((rep) => rep.rep_id);
          if (!repIds.length) return;
          try {
            const events = await fetchAll(client, 'field_events', 'id, plan_item_id, rep_id, status', repIds);
            renderSummary(activeReps, outlets, activePlans, events, supervisorSelect.value);
          } catch (error) {
            status.textContent = `Ошибка обновления отметок: ${error.message}`;
          }
        })
        .subscribe();
    } catch (error) {
      setLoading(`Не удалось прочитать справочники ядра: ${error.message}`);
    }
  }

  initialize();
}
