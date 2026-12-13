import { serializeCsv } from './csv.js';

(() => {
  const api = import('./api-client.js');
  const screenNames = {
    dashboard: 'Сводка супервайзера',
    plan: 'План торгового представителя',
    outlet: 'Карточка точки',
    model: 'Анализ модели',
    supervisors: 'Супервайзеры'
  };
  const url = new URL(window.location.href);
  const initialScreen = url.searchParams.get('screen');
  let currentScreen = screenNames[initialScreen] ? initialScreen : 'dashboard';
  let currentFeedFilter = url.searchParams.get('feed') || 'all';
  let toastTimer;

  const screenNodes = [...document.querySelectorAll('.screen')];
  const navNodes = [...document.querySelectorAll('[data-screen]')];
  const breadcrumb = document.querySelector('#breadcrumb-current');
  const toast = document.querySelector('#toast');
  const supervisorSelect = document.querySelector('#supervisor-select');

  function setUrlState(key, value) {
    const nextUrl = new URL(window.location.href);
    if (value) nextUrl.searchParams.set(key, value);
    else nextUrl.searchParams.delete(key);
    window.history.replaceState({}, '', nextUrl);
  }

  function showToast(message) {
    toast.textContent = message;
    toast.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.hidden = true; }, 3200);
  }

  function openScreen(name, options = {}) {
    if (!screenNames[name]) return;
    currentScreen = name;
    screenNodes.forEach((node) => {
      const isCurrent = node.id === `screen-${name}`;
      node.hidden = !isCurrent;
      node.classList.toggle('is-visible', isCurrent);
    });
    navNodes.forEach((node) => {
      const isCurrent = node.dataset.screen === name;
      node.classList.toggle('is-active', isCurrent);
      if (isCurrent) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    });
    breadcrumb.textContent = screenNames[name];
    if (!options.keepUrl) setUrlState('screen', name === 'dashboard' ? '' : name);
    document.querySelector('#sidebar').classList.remove('is-open');
    document.querySelector('#menu-toggle').setAttribute('aria-expanded', 'false');
    if (options.scroll !== false) window.scrollTo({ top: 0, behavior: 'instant' });
    const syncStatus = document.querySelector('#core-sync-status');
    if (syncStatus) { syncStatus.hidden = true; syncStatus.textContent = ''; }
    const refreshButton = document.querySelector('#refresh-data'); if (refreshButton) refreshButton.hidden = name === 'supervisors';
    document.dispatchEvent(new CustomEvent('metrix:screen', { detail: { screen: name, repId: document.querySelector('#rep-select')?.value, outletId: new URL(window.location.href).searchParams.get('outlet') } }));
  }

  document.addEventListener('click', (event) => {
    const outlet = event.target.closest('[data-open-outlet]');
    if (outlet?.dataset.openOutlet) {
      setUrlState('outlet', outlet.dataset.openOutlet);
      openScreen('outlet');
      return;
    }
    const repButton = event.target.closest('[data-open-rep]');
    if (repButton) {
      const rep = repButton.dataset.openRep;
      document.dispatchEvent(new CustomEvent('metrix:select-rep', { detail: { repId: rep } }));
      openScreen('plan');
      return;
    }
    if (event.target.closest('.brand')) { event.preventDefault(); openScreen('dashboard'); return; }
    const route = event.target.closest('[data-screen], [data-open-screen]');
    if (route) {
      openScreen(route.dataset.screen || route.dataset.openScreen);
      return;
    }
    const feedButton = event.target.closest('[data-feed-filter]');
    if (feedButton) {
      currentFeedFilter = feedButton.dataset.feedFilter;
      document.querySelectorAll('[data-feed-filter]').forEach((button) => {
        const selected = button === feedButton;
        button.classList.toggle('is-selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
      document.querySelectorAll('.event-item').forEach((item) => {
        item.hidden = !item.classList.contains('is-empty') && currentFeedFilter !== 'all' && item.dataset.kind !== currentFeedFilter;
      });
      setUrlState('feed', currentFeedFilter === 'all' ? '' : currentFeedFilter);
      return;
    }
    const planTab = event.target.closest('[data-plan-tab]');
    if (planTab) activatePlanTab(planTab);
  });

  document.querySelectorAll('[data-plan-tab]').forEach((tab) => {
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const tabs = [...document.querySelectorAll('[data-plan-tab]')];
      const index = tabs.indexOf(tab);
      const targetIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
      tabs[targetIndex].focus();
      activatePlanTab(tabs[targetIndex]);
    });
  });

  function activatePlanTab(tab) {
    const name = tab.dataset.planTab;
    document.querySelectorAll('[data-plan-tab]').forEach((button) => {
      const selected = button === tab;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.hidden = panel.id !== `panel-${name}`;
    });
    setUrlState('tab', name === 'new' ? '' : name);
  }

  const savedTab = url.searchParams.get('tab');
  if (savedTab) {
    const tab = document.querySelector(`[data-plan-tab="${CSS.escape(savedTab)}"]`);
    if (tab) activatePlanTab(tab);
  }

  document.querySelectorAll('.event-item').forEach((item) => {
    item.hidden = !item.classList.contains('is-empty') && currentFeedFilter !== 'all' && item.dataset.kind !== currentFeedFilter;
  });
  document.querySelectorAll('[data-feed-filter]').forEach((button) => {
    const selected = button.dataset.feedFilter === currentFeedFilter;
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });

  function updateRepView() {
    const select = document.querySelector('#rep-select');
    const code = select.value;
    const option = select.selectedOptions[0];
    document.querySelector('#rep-context').textContent = option.dataset.known === 'true'
      ? `${code} · ${option.textContent}`
      : code;
    document.querySelector('#rep-summary').hidden = false;
    document.querySelector('.tab-bar').hidden = false;
    const selectedTab = document.querySelector('[data-plan-tab].is-active').dataset.planTab;
    document.querySelectorAll('.tab-panel').forEach((panel) => { panel.hidden = panel.id !== `panel-${selectedTab}`; });
    setUrlState('rep', code);
  }
  document.querySelector('#rep-select').addEventListener('change', updateRepView);

  document.addEventListener('metrix:select-rep', (event) => {
    const select = document.querySelector('#rep-select'); const id = event.detail?.repId;
    if (!id || !select) return;
    if (![...select.options].some((option) => option.value === id)) select.add(new Option(id, id));
    select.value = id; updateRepView();
  });
  document.addEventListener('metrix:reps', (event) => {
    const select = document.querySelector('#rep-select'); const reps = event.detail?.reps || [];
    if (!select) return;
    if (!reps.length) { select.replaceChildren(new Option('Представители недоступны', '')); document.querySelector('#rep-context').textContent = 'Данные недоступны'; return; }
    const selected = select.value;
    select.replaceChildren(...reps.map((rep) => new Option(`${rep.rep_name || rep.rep_id}`, rep.rep_id)));
    select.value = reps.some((rep) => rep.rep_id === selected) ? selected : reps[0].rep_id;
    document.querySelector('#plan-supervisor-link').textContent = event.detail?.supervisorId || 'Группа';
    if (currentScreen === 'plan' && !reps.some((rep) => rep.rep_id === selected)) select.dispatchEvent(new Event('change', { bubbles: true }));
  });

  document.querySelector('#team-rows')?.addEventListener('click', (event) => {
    const row = event.target.closest('[data-rep]'); if (!row || event.target.closest('[data-open-rep]')) return;
    document.dispatchEvent(new CustomEvent('metrix:select-rep', { detail: { repId: row.dataset.rep } })); openScreen('plan');
  });

  supervisorSelect.addEventListener('change', (event) => {
    document.querySelector('#context-empty').hidden = true;
    screenNodes.forEach((node) => { node.hidden = node.id !== `screen-${currentScreen}`; });
    openScreen(currentScreen);
    setUrlState('sv', event.target.value);
  });

  document.querySelector('#sku-search').addEventListener('input', filterSkuRows);
  document.querySelector('#group-filter').addEventListener('change', filterSkuRows);
  function filterSkuRows() {
    const query = document.querySelector('#sku-search').value.trim().toLowerCase();
    const group = document.querySelector('#group-filter').value;
    document.querySelectorAll('#sku-rows tr').forEach((row) => {
      if (row.classList.contains('empty-table-row')) { row.hidden = false; return; }
      const matchesGroup = group === 'all' || row.dataset.group === group;
      const matchesQuery = !query || row.textContent.toLowerCase().includes(query);
      row.hidden = !matchesGroup || !matchesQuery;
    });
    setUrlState('group', group === 'all' ? '' : group);
    setUrlState('sku', query);
  }

  const searchInput = document.querySelector('#global-search');
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      searchInput.focus();
    }
    if (event.key === 'Escape') {
      searchInput.blur();
      document.querySelector('#sidebar').classList.remove('is-open');
    }
  });
  let searchTimer;
  let searchSequence = 0;
  const results = document.createElement('div'); results.id = 'search-results'; results.className = 'search-results'; results.setAttribute('role', 'region'); results.setAttribute('aria-label', 'Результаты поиска'); results.setAttribute('aria-live', 'polite'); results.hidden = true; searchInput.setAttribute('aria-controls', results.id); searchInput.setAttribute('aria-expanded', 'false'); searchInput.closest('.search-box').append(results);
  searchInput.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    const term = searchInput.value.trim(); const requestId = ++searchSequence; if (term.length < 2) { results.hidden = true; searchInput.setAttribute('aria-expanded', 'false'); return; }
    searchTimer = window.setTimeout(async () => {
      results.hidden = false; searchInput.setAttribute('aria-expanded', 'true'); results.replaceChildren(Object.assign(document.createElement('p'), { textContent: 'Ищем…' }));
      try {
        const { apiGet } = await api; const found = await apiGet(`/api/search?q=${encodeURIComponent(term)}`);
        if (requestId !== searchSequence) return;
        const items = [];
        for (const rep of found.reps || []) { const button = document.createElement('button'); button.type = 'button'; button.dataset.openRep = rep.rep_id; button.textContent = `${rep.rep_id} · ${rep.rep_name}`; items.push(button); }
        for (const outlet of found.outlets || []) { const button = document.createElement('button'); button.type = 'button'; button.dataset.openOutlet = outlet.outlet_id; button.textContent = `${outlet.outlet_id} · ${outlet.type || 'Точка'}`; items.push(button); }
        if (!items.length && /^[A-Z0-9_-]{2,}$/i.test(term)) {
          const { apiGet: get } = await api; const reps = await get('/api/reps');
          for (const rep of reps) {
            if (items.length >= 8) break;
            const plan = await get(`/api/reps/${encodeURIComponent(rep.rep_id)}/plan`).catch(() => null);
            if (requestId !== searchSequence) return;
            const rows = [...(plan?.new || []), ...(plan?.current || []), ...(plan?.do_not_sell?.stalled || []), ...(plan?.do_not_sell?.broken_cadence || [])];
            for (const row of rows) if (`${row.sku_id} ${row.sku_name}`.toLowerCase().includes(term.toLowerCase())) {
              const button = document.createElement('button'); button.type = 'button'; button.dataset.openRep = rep.rep_id; button.textContent = `${row.sku_id} · ${row.sku_name} — ${rep.rep_name}`; items.push(button);
              if (items.length >= 8) break;
            }
          }
        }
        results.replaceChildren(...(items.length ? items : [Object.assign(document.createElement('p'), { textContent: 'Ничего не найдено.' })]));
      } catch (error) { if (requestId === searchSequence) results.replaceChildren(Object.assign(document.createElement('p'), { textContent: error.message })); }
    }, 220);
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); const first = results.querySelector('button'); if (first) first.click(); else searchForTerm(searchInput.value.trim()); }
    if (event.key === 'Escape') { results.hidden = true; searchInput.setAttribute('aria-expanded', 'false'); }
  });
  document.addEventListener('click', (event) => { if (!event.target.closest('.search-box')) { results.hidden = true; searchInput.setAttribute('aria-expanded', 'false'); } });
  function searchForTerm(term) {
    if (!term) return;
    const normalized = term.toUpperCase();
    document.querySelectorAll('.search-match').forEach((node) => node.classList.remove('search-match'));
    const repSelect = document.querySelector('#rep-select');
    if (/^R\d{2}$/.test(normalized) && [...repSelect.options].some((option) => option.value === normalized)) {
      repSelect.value = normalized;
      updateRepView();
      openScreen('plan');
      const repRow = document.querySelector(`[data-rep="${CSS.escape(normalized)}"]`);
      if (repRow) repRow.classList.add('search-match');
      setUrlState('q', normalized);
      showToast(`Найден торговый представитель ${normalized}.`);
      return;
    }
    const candidates = [...document.querySelectorAll('[data-rep], .event-item, .plan-table tbody tr, #sku-rows tr, #outlet-title')];
    const target = candidates.find((node) => node.textContent.toUpperCase().includes(normalized));
    if (!target) {
      setUrlState('q', normalized);
      showToast(`По запросу «${term}» совпадений не найдено.`);
      return;
    }
    const repRow = target.closest('[data-rep]');
    if (repRow) {
      repSelect.value = repRow.dataset.rep;
      updateRepView();
      openScreen('plan');
    } else if (target.matches('.event-item')) {
      if (target.hidden) document.querySelector('[data-feed-filter="all"]').click();
      openScreen('dashboard');
    } else if (target.closest('.plan-table')) {
      openScreen('plan');
    } else if (target.matches('#outlet-title')) {
      openScreen('outlet');
    }
    target.classList.add('search-match');
    setUrlState('q', normalized);
    showToast(`Найдено совпадение: ${term}.`);
  }

  document.querySelector('#menu-toggle').addEventListener('click', (event) => {
    const sidebar = document.querySelector('#sidebar');
    const expanded = sidebar.classList.toggle('is-open');
    event.currentTarget.setAttribute('aria-expanded', String(expanded));
  });
  document.querySelector('#export-csv').addEventListener('click', () => {
    const screen = document.querySelector(`#screen-${currentScreen}`);
    const preferredTable = {
      dashboard: '.team-table',
      plan: '.tab-panel:not([hidden]) .plan-table',
      outlet: '.sku-table',
      supervisors: '.sv-table',
    }[currentScreen];
    const table = currentScreen === 'model'
      ? screen.querySelector('#model-group-table') || screen.querySelector('.baseline-table')
      : screen.querySelector(preferredTable);
    if (!table) {
      showToast('В этом разделе нет таблицы для экспорта.');
      return;
    }
    const visibleRows = [...table.querySelectorAll('tr')].filter((row) => !row.hidden);
    const header = visibleRows.find((row) => row.closest('thead'));
    const dataRows = visibleRows.filter((row) => row.closest('tbody') && !row.querySelector('[colspan]'));
    if (!header || !dataRows.length) { showToast('Нет данных для экспорта в текущем разделе.'); return; }
    const rows = [header, ...dataRows].map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.innerText));
    try {
      const blob = new Blob([serializeCsv(rows)], { type: 'text/csv;charset=utf-8' });
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `metrix-${currentScreen}.csv`; link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      showToast(`CSV скачан · строк: ${Math.max(0, rows.length - 1)}.`);
    } catch { showToast('Не удалось создать CSV. Попробуйте ещё раз.'); }
  });
  // supervisorSelect is populated from the active directory by dashboard-data.js
  const savedRep = url.searchParams.get('rep');
  if (savedRep && [...document.querySelector('#rep-select').options].some((option) => option.value === savedRep)) {
    document.querySelector('#rep-select').value = savedRep;
    updateRepView();
  }
  const savedGroup = url.searchParams.get('group');
  if (savedGroup) document.querySelector('#group-filter').value = savedGroup;
  const savedSku = url.searchParams.get('sku');
  if (savedSku) document.querySelector('#sku-search').value = savedSku;
  filterSkuRows();
  openScreen(currentScreen, { keepUrl: true, scroll: false });
})();
