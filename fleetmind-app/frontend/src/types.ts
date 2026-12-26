export type Role = 'workshop_lead' | 'ops_manager' | 'admin';

export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
}

export interface DtcInfo {
  code: string;
  family: string;
  weight: number;
  crit: boolean;
  med: number;
  p25: number;
  p75: number;
}

export interface Contrib {
  key: string;
  label: string;
  value: number;
  raw: number;
}

export interface FleetItem {
  id: string;
  model: string;
  route_name: string;
  direct_cost: number;
  charter_cost: number;
  total_loss: number;
  km_since_service: number;
  fault_count_30d: number;
  critical_dtc_weight: number;
  prior_stops_90d: number;
  vehicle_age_years: number;
  duty_cycle: number;
  dtcs: DtcInfo[];
  primary_dtc: DtcInfo;
  safety_flag: boolean;
  stale_data: boolean;
  is_safety: boolean;
  is_review: boolean;
  last_telemetry_hours: number;
  risk: number;
  log_odds: number;
  contribs: Contrib[];
  gain_slot: number;
  gain_relief: number;
  action: 'safety' | 'review' | 'slot' | 'relief' | 'wait';
  realized_gain: number;
}

export interface OptimizeResponse {
  model_source: string;
  model_auc: number;
  params: { slots: number; relief: number; eff: number; fee: number };
  summary: {
    total_gain: number;
    uplift_vs_km: number;
    uplift_vs_risk: number;
    prevented: number;
    km_gain: number;
    km_prev: number;
    risk_gain: number;
    risk_prev: number;
    slot_used: number;
    relief_used: number;
    safety_count: number;
    review_count: number;
  };
  items: FleetItem[];
}

export interface ModelMetrics {
  lambda: number;
  totalRows: number;
  trainN: number;
  purgeCount: number;
  purgeGap: number;
  testN: number;
  trainEnd: number;
  testStart: number;
  maxDay: number;
  trainMs: number;
  auc: number;
  brier: number;
  brierBase: number;
  logLoss: number;
  baseRate: number;
  posCount: number;
  rocPts: { fpr: number; tpr: number }[];
  calBins: { pred: number; obs: number; n: number }[];
  importance: { key: string; label: string; coef: number }[];
}

export interface ModelLatestResponse {
  id: number;
  created_at: string;
  lambda: number;
  source: string;
  metrics: ModelMetrics;
}

export interface BacktestWeek {
  week: string;
  phase: string;
  incidents: number;
  pr_fm: number;
  pr_km: number;
  gain_fm: number;
  gain_km: number;
  cum_fm: number;
  cum_risk: number;
  cum_km: number;
}

export interface BacktestResponse {
  weeks: BacktestWeek[];
  cum_fm: number;
  cum_risk: number;
  cum_km: number;
  gates: { id: string; label: string; ok: boolean; value: string }[];
  go_pilot: boolean;
}

export interface AuditEntry {
  id: number;
  time: string;
  actor: string;
  role: string;
  action: string;
  target: string;
  payload: Record<string, unknown>;
  prev_hash: string;
  entry_hash: string;
}

export interface AuditChainStatus {
  valid: boolean;
  count: number;
  head_hash?: string;
  broken_id?: number;
  reason?: string;
}
