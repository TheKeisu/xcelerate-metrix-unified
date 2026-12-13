function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function normalizeModelReport(report) {
  const source = report?.payload ?? report ?? {};
  let groups = source.val_by_group || source.metrics_by_group || source.errors_by_group || source.group_metrics || source.by_group || [];
  if (!Array.isArray(groups) && groups && typeof groups === 'object') {
    groups = Object.entries(groups).map(([group, values]) => ({ group, ...(values || {}) }));
  }
  const rows = Array.isArray(groups) ? groups.map((row) => ({
    group: row.group || row.sku_group || row.name || 'Группа',
    baseline: finiteOrNull(row.baseline_error ?? row.baseline ?? row.base_error),
    model: finiteOrNull(row.fold_error ?? row.model_error ?? row.model ?? row.error),
    wape: finiteOrNull(row.wape),
  })) : [];
  const overall = finiteOrNull(source.val_overall_fold_error);
  const overallWape = finiteOrNull(source.val_overall_wape);
  if (overall !== null && !rows.some((row) => row.group === 'Всего')) {
    rows.unshift({ group: 'Всего', baseline: null, model: overall, wape: overallWape });
  }
  return {
    rows,
    engine: source.engine || null,
    overallWape,
    note: source.note || null,
    topErrors: Array.isArray(source.top3_errors) ? source.top3_errors : [],
  };
}
