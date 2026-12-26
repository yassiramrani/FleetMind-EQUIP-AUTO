import type {
  AuditChainStatus,
  AuditEntry,
  BacktestResponse,
  ModelLatestResponse,
  OptimizeResponse,
  User
} from '../types';

async function req<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers || {})
    },
    ...init
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  me: () => req<{ user: User }>('/api/auth/me'),
  login: (email: string, password: string) =>
    req<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    }),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  optimize: (slots: number, relief: number, eff: number, fee: number) =>
    req<OptimizeResponse>(`/api/fleet/optimize?slots=${slots}&relief=${relief}&eff=${eff}&fee=${fee}`),

  overrideVehicle: (id: string, body: { safety_flag?: boolean; stale_data?: boolean; reason?: string }) =>
    req<{ id: string; safety_flag: boolean; stale_data: boolean }>(`/api/vehicles/${encodeURIComponent(id)}/override`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),

  latestModel: () => req<ModelLatestResponse>('/api/model/latest'),
  retrain: (lambda: number) =>
    req<ModelLatestResponse>('/api/model/retrain', {
      method: 'POST',
      body: JSON.stringify({ lambda })
    }),

  uploadCsv: (filename: string, csv: string, lambda: number) =>
    req<ModelLatestResponse & { ingestion: { raw_rows: number; valid_rows: number; completeness: number; vehicles_pseudonymized: number; pii_stripped: string[] } }>(
      '/api/telemetry/upload',
      {
        method: 'POST',
        body: JSON.stringify({ filename, csv, lambda })
      }
    ),

  backtest: (slots: number, eff: number, fee: number) =>
    req<BacktestResponse>(`/api/pilot/backtest?slots=${slots}&eff=${eff}&fee=${fee}`),

  audit: () => req<{ chain: AuditChainStatus; entries: AuditEntry[] }>('/api/audit'),
  verifyAudit: () => req<AuditChainStatus>('/api/audit/verify'),
  logDecision: (action: string, target: string, payload: Record<string, unknown>) =>
    req<{ entry: AuditEntry }>('/api/audit/decision', {
      method: 'POST',
      body: JSON.stringify({ action, target, payload })
    })
};
