// Общие типы бэкенда, бота и (по контракту) фронтенда.

export type PlanAction = 'new' | 'current' | 'do_not_sell';
export type FieldStatus = 'placed' | 'rejected_space' | 'rejected_price' | 'revisit';

export interface Rep {
  rep_id: string;
  rep_name: string;
  supervisor_id: string;
}

export interface Sku {
  sku_id: string;
  name: string;
  sku_group: string;
  price_kzt: number;
  weight_kg: number;
  min_pack: number;
}

export interface SimilarOutlet {
  outlet_id: string;
  type: string;
  similarity: number;
  monthly_revenue_kzt: number;
}

export interface Outlet {
  outlet_id: string;
  type: string | null;
  area_m2: number | null;
  checkouts: number | null;
  district: string | null;
  locality: string | null;
  is_key_account: boolean;
  opened_at: string | null;
  rep_id: string;
  monthly_revenue_kzt: number;
  n_orders_total: number;
  n_active_skus: number;
  basket_shares: Record<string, number>;
  calibration_weight: number;
  similar_outlets: SimilarOutlet[];
}

export interface PlanItem {
  id: number;
  rep_id: string;
  outlet_id: string;
  sku_id: string;
  action: PlanAction;
  units: number;
  amount_kzt: number;
  kg: number;
  prob_pass_min_pack: number | null;
  expected_value_kzt: number | null;
  reason: string | null;
  /** false — строки нет в последнем plan.csv: не показывается, история отметок сохраняется. */
  is_active?: boolean;
}

export interface PlanItemView extends PlanItem {
  sku_name: string;
  sku_group: string;
  status: FieldStatus | null;
}

export interface FieldEvent {
  id: string | number;            // uuid в Supabase, число в локальном режиме
  plan_item_id: number | null;
  rep_id: string;
  outlet_id: string;
  sku_id: string;
  status: FieldStatus;
  note: string | null;
  created_at: string;
}

/** Результат записи отметки: duplicate=true — такая отметка уже была, новая строка не создана. */
export interface RecordResult {
  event: FieldEvent;
  duplicate: boolean;
}

export interface OutletCategory {
  outlet_id: string;
  sku_id: string;
  category: string;
}

export interface RepSummary {
  rep_id: string;
  rep_name: string;
  new_count: number;
  new_done: number;          // отметки "Поставил"
  new_touched: number;       // любые отметки по new
  new_ev_kzt: number;
  new_amount_kzt: number;
  avg_prob_pass: number;
  current_amount_kzt: number;
  current_units: number;
  current_kg: number;
  dns_count: number;
  returns_docs: number;
  returns_flag: boolean;     // аномалия возвратов относительно команды
}

export interface SupervisorSummary {
  supervisor_id: string;
  supervisor: {
    supervisor_id: string; supervisor_name: string; status: 'active' | 'archived';
    created_at: string | null; updated_at: string | null;
    reps: { rep_id: string; rep_name: string; supervisor_id: string; outlets_count: number }[];
  } | null;
  kpi: {
    current_amount_kzt: number;
    current_units: number;
    current_kg: number;
    new_potential_kzt: number;
    new_ev_kzt: number;
    progress_done: number;
    progress_total: number;
    dns_count: number;
  };
  reps: RepSummary[];
  events: FieldEvent[];
}

export const STATUS_LABEL: Record<FieldStatus, string> = {
  placed: 'Поставил',
  rejected_space: 'Отказ: нет места',
  rejected_price: 'Отказ: цена',
  revisit: 'Перенос',
};
