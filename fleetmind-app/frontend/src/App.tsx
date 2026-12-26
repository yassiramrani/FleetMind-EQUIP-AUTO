import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Cpu,
  Download,
  Lock,
  LogOut,
  Printer,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Truck,
  Upload
} from 'lucide-react';
import { api } from './lib/api';
import type {
  AuditChainStatus,
  AuditEntry,
  BacktestResponse,
  FleetItem,
  ModelLatestResponse,
  OptimizeResponse,
  User
} from './types';

type Tab = 'fleet' | 'ml' | 'pilot' | 'cas01' | 'audit';
type Lang = 'fr' | 'en';

const dh = (v: number) =>
  `${Math.round(Math.abs(v) < 1e-6 ? 0 : v).toLocaleString('fr-FR').replace('-', '−')} DH`;
const pct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} %`;

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [tab, setTab] = useState<Tab>('fleet');
  const [lang, setLang] = useState<Lang>('fr');
  const [toast, setToast] = useState<string | null>(null);

  // Login form state
  const [email, setEmail] = useState('admin@fleetmind.ma');
  const [password, setPassword] = useState('Admin2027!');
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);

  // Optimizer controls
  const [slots, setSlots] = useState(4);
  const [relief, setRelief] = useState(3);
  const [eff, setEff] = useState(60);
  const [fee, setFee] = useState(200);
  const [optData, setOptData] = useState<OptimizeResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'slot' | 'relief' | 'safety'>('all');
  const [query, setQuery] = useState('');

  // ML Lab state
  const [modelData, setModelData] = useState<ModelLatestResponse | null>(null);
  const [lambda, setLambda] = useState(1.2);
  const [mlBusy, setMlBusy] = useState(false);
  const [uploadMsg, setUploadMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Pilot & ROI state
  const [btData, setBtData] = useState<BacktestResponse | null>(null);
  const [roiFleet, setRoiFleet] = useState(50);
  const [roiPrice, setRoiPrice] = useState(39);
  const [roiDowntime, setRoiDowntime] = useState(150);
  const [roiExtra, setRoiExtra] = useState(3);

  // Audit state
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [chain, setChain] = useState<AuditChainStatus | null>(null);

  // Cas 01 2-van state
  const [pa, setPa] = useState(40);
  const [ca, setCa] = useState(2000);
  const [pb, setPb] = useState(25);
  const [cb, setCb] = useState(6000);
  const [c1Eff, setC1Eff] = useState(60);
  const [c1Fee, setC1Fee] = useState(200);
  const [c1Safety, setC1Safety] = useState(false);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2800);
  }, []);

  // Check existing session
  useEffect(() => {
    api.me()
      .then((res) => setUser(res.user))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, []);

  const refreshOptimize = useCallback(async () => {
    const res = await api.optimize(slots, relief, eff, fee);
    setOptData(res);
    setSelectedId((prev) => prev || res.items[0]?.id || null);
  }, [slots, relief, eff, fee]);

  const refreshModel = useCallback(async () => {
    setModelData(await api.latestModel());
  }, []);

  const refreshBacktest = useCallback(async () => {
    setBtData(await api.backtest(slots, eff, fee));
  }, [slots, eff, fee]);

  const refreshAudit = useCallback(async () => {
    const res = await api.audit();
    setAuditEntries(res.entries);
    setChain(res.chain);
  }, []);

  useEffect(() => {
    if (!user) return;
    refreshOptimize().catch((e) => notify(e.message));
  }, [user, refreshOptimize, notify]);

  useEffect(() => {
    if (!user) return;
    refreshModel().catch(() => {});
    refreshAudit().catch(() => {});
  }, [user, refreshModel, refreshAudit]);

  useEffect(() => {
    if (!user) return;
    refreshBacktest().catch(() => {});
  }, [user, refreshBacktest]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setLoginErr(null);
    setLoginBusy(true);
    try {
      const res = await api.login(email, password);
      setUser(res.user);
      notify(lang === 'fr' ? `Connecté en tant que ${res.user.name}` : `Signed in as ${res.user.name}`);
    } catch (err) {
      setLoginErr(err instanceof Error ? err.message : 'Erreur de connexion');
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleLogout() {
    await api.logout().catch(() => {});
    setUser(null);
    setOptData(null);
    setAuditEntries([]);
  }

  const filteredItems = useMemo(() => {
    if (!optData) return [];
    const q = query.trim().toLowerCase();
    return optData.items.filter((it) => {
      if (filter === 'slot' && it.action !== 'slot') return false;
      if (filter === 'relief' && it.action !== 'relief') return false;
      if (filter === 'safety' && !it.is_safety && !it.is_review) return false;
      if (q) {
        const hay = `${it.id} ${it.model} ${it.route_name} ${it.dtcs.map((d) => d.code).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [optData, filter, query]);

  const selectedVan: FleetItem | null = useMemo(() => {
    if (!optData) return null;
    return optData.items.find((it) => it.id === selectedId) || optData.items[0] || null;
  }, [optData, selectedId]);

  async function handleOverride(v: FleetItem, next: { safety_flag?: boolean; stale_data?: boolean }) {
    try {
      await api.overrideVehicle(v.id, { ...next, reason: `Override via Command Center (${user?.role})` });
      await Promise.all([refreshOptimize(), refreshAudit()]);
      notify(`${v.id} mis à jour et consigné dans la chaîne d’audit.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Action refusée (RBAC)');
    }
  }

  async function handleRetrain() {
    setMlBusy(true);
    try {
      const res = await api.retrain(lambda);
      setModelData(res);
      await Promise.all([refreshOptimize(), refreshBacktest(), refreshAudit()]);
      notify(`Modèle L2 réentraîné (AUC ${res.metrics.auc.toFixed(3)} · Brier ${res.metrics.brier.toFixed(3)})`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Refusé');
    } finally {
      setMlBusy(false);
    }
  }

  async function handleCsvFile(file: File | undefined) {
    if (!file) return;
    setMlBusy(true);
    setUploadMsg(null);
    try {
      const text = await file.text();
      const res = await api.uploadCsv(file.name, text, lambda);
      setModelData(res);
      const { ingestion } = res;
      const pii = ingestion.pii_stripped.length
        ? ` · PII supprimées : ${ingestion.pii_stripped.join(', ')}`
        : ' · Aucune colonne PII détectée';
      setUploadMsg({
        text: `${file.name} ingéré : ${ingestion.valid_rows}/${ingestion.raw_rows} lignes valides (${(ingestion.completeness * 100).toFixed(1)} %), ${ingestion.vehicles_pseudonymized} véhicules pseudonymisés HMAC${pii}.`,
        warn: ingestion.completeness < 0.9
      });
      await Promise.all([refreshOptimize(), refreshBacktest(), refreshAudit()]);
      notify('CSV assaini, pseudonymisé et modèle réentraîné.');
    } catch (err) {
      setUploadMsg({ text: err instanceof Error ? err.message : 'Erreur import', warn: true });
    } finally {
      setMlBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function handleVerifyChain() {
    const res = await api.verifyAudit();
    setChain(res);
    notify(res.valid ? `Chaîne SHA-256 intacte (${res.count} entrées).` : `ALERTE : altération détectée à l’entrée #${res.broken_id}`);
  }

  if (!authChecked) {
    return <div className="login-shell"><div style={{ color: '#fff', fontWeight: 700 }}>FleetMind…</div></div>;
  }

  if (!user) {
    return (
      <div className="login-shell">
        <div className="login-card">
          <div className="login-brand">
            <div className="brand-badge">M</div>
            <div>
              <div style={{ fontWeight: 900, fontSize: '1.25rem', letterSpacing: '-0.03em' }}>FleetMind</div>
              <div style={{ fontSize: '0.68rem', color: 'var(--teal)', fontWeight: 750, letterSpacing: '0.1em', textTransform: 'uppercase' }}>
                Secure Command Center · v2.0
              </div>
            </div>
          </div>
          <h1>Connexion dépôt</h1>
          <p className="login-sub">
            Authentification réelle (<code>scrypt</code> + cookie <code>HttpOnly</code> signé HMAC-SHA256) et contrôle d’accès par rôle (RBAC).
          </p>
          {loginErr && <div className="alert-err">{loginErr}</div>}
          <form onSubmit={handleLogin}>
            <div className="field">
              <label htmlFor="email">Email</label>
              <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
            </div>
            <div className="field">
              <label htmlFor="pw">Mot de passe</label>
              <input id="pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
            </div>
            <button className="btn btn-ink w-full" type="submit" disabled={loginBusy}>
              <Lock size={15} /> {loginBusy ? 'Vérification…' : 'Se connecter'}
            </button>
          </form>
          <div className="demo-roles" aria-label="Comptes de démonstration">
            <button type="button" className="role-chip" onClick={() => { setEmail('atelier@fleetmind.ma'); setPassword('Atelier2027!'); }}>
              Chef d’atelier<br /><span style={{ fontWeight: 500, opacity: 0.75 }}>workshop_lead</span>
            </button>
            <button type="button" className="role-chip" onClick={() => { setEmail('exploitation@fleetmind.ma'); setPassword('Ops2027!'); }}>
              Exploitation<br /><span style={{ fontWeight: 500, opacity: 0.75 }}>ops_manager</span>
            </button>
            <button type="button" className="role-chip" onClick={() => { setEmail('admin@fleetmind.ma'); setPassword('Admin2027!'); }}>
              Admin Dépôt<br /><span style={{ fontWeight: 500, opacity: 0.75 }}>admin</span>
            </button>
          </div>
          <div className="sec-note">
            <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>Données pseudonymisées HMAC-SHA256 (alignement Loi 09-08 / CNDP), API SQLite paramétrée, journal d’audit chaîné SHA-256.</span>
          </div>
        </div>
      </div>
    );
  }

  const gA = (pa * ca * c1Eff) / 10000 - c1Fee;
  const gB = (pb * cb * c1Eff) / 10000 - c1Fee;
  const breakEven = pb > 0 && c1Eff > 0 ? Math.round((pa * ca) / pb) : null;

  const t = {
    fleet: lang === 'fr' ? 'Flotte 50' : 'Fleet 50',
    ml: lang === 'fr' ? 'Modèle ML' : 'ML Lab',
    pilot: lang === 'fr' ? 'Pilote & ROI' : 'Pilot & ROI',
    cas01: lang === 'fr' ? 'Cas 01 (2 véh.)' : 'Case 01 (2 vans)',
    audit: lang === 'fr' ? 'Audit SHA-256' : 'SHA-256 Audit'
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sb-brand">
          <div className="sb-brand-left">
            <div className="brand-badge" style={{ width: 32, height: 32, fontSize: '0.95rem' }}>M</div>
            <span>FleetMind</span>
          </div>
          <button type="button" className="lang-btn" onClick={() => setLang((l) => (l === 'fr' ? 'en' : 'fr'))}>
            {lang.toUpperCase()}
          </button>
        </div>

        <nav className="sb-nav" aria-label="Navigation principale">
          <button type="button" className={`nav-item ${tab === 'fleet' ? 'active' : ''}`} onClick={() => setTab('fleet')}>
            <Truck size={17} /> {t.fleet}
          </button>
          <button type="button" className={`nav-item ${tab === 'ml' ? 'active' : ''}`} onClick={() => setTab('ml')}>
            <Cpu size={17} /> {t.ml}
          </button>
          <button type="button" className={`nav-item ${tab === 'pilot' ? 'active' : ''}`} onClick={() => setTab('pilot')}>
            <BarChart3 size={17} /> {t.pilot}
          </button>
          <button type="button" className={`nav-item ${tab === 'cas01' ? 'active' : ''}`} onClick={() => setTab('cas01')}>
            <SlidersHorizontal size={17} /> {t.cas01}
          </button>
          <button type="button" className={`nav-item ${tab === 'audit' ? 'active' : ''}`} onClick={() => setTab('audit')}>
            <ShieldCheck size={17} /> {t.audit}
          </button>
        </nav>

        <div className="sb-foot">
          <div className="chain-pill">
            {chain?.valid ? <CheckCircle2 size={14} /> : <ShieldAlert size={14} color="#ff8e7a" />}
            <span>{chain?.valid ? `Audit intègre (${chain.count})` : 'Intégrité à vérifier'}</span>
          </div>
          <div className="user-card">
            <div className="user-name">{user.name}</div>
            <div style={{ fontSize: '0.68rem', opacity: 0.65 }}>{user.email}</div>
            <span className="user-role">{user.role}</span>
          </div>
          <button type="button" className="btn btn-ghost-dark w-full" onClick={handleLogout}>
            <LogOut size={15} /> {lang === 'fr' ? 'Déconnexion' : 'Sign out'}
          </button>
        </div>
      </aside>

      <main className="main-area">
        {/* ================= TAB 1: FLEET 50 ================= */}
        {tab === 'fleet' && optData && (
          <>
            <div className="page-head">
              <div>
                <p className="eyebrow">{lang === 'fr' ? 'Dépôt de Tanger · 06h00' : 'Tangier Depot · 06:00 AM'}</p>
                <h1>{lang === 'fr' ? 'Allocation optimale de la flotte (50 utilitaires)' : 'Optimal 50-Van Morning Dispatch'}</h1>
                <p className="page-lead">
                  {lang === 'fr'
                    ? `Scores calculés côté serveur (AUC ${optData.model_auc.toFixed(3)}) · Affectation conjointe créneaux atelier + véhicules de relève.`
                    : `Server-scored probabilities (AUC ${optData.model_auc.toFixed(3)}) · Joint workshop bay + relief van pool optimization.`}
                </p>
              </div>
              <div className="head-actions">
                <button type="button" className="btn btn-teal" onClick={() => window.print()}>
                  <Printer size={15} /> {lang === 'fr' ? 'Bon de travail' : 'Work Order'}
                </button>
                <a className="btn btn-outline" href={`/api/export/plan.csv?slots=${slots}&relief=${relief}&eff=${eff}&fee=${fee}`}>
                  <Download size={15} /> CSV (sécurisé)
                </a>
              </div>
            </div>

            <div className="controls-bar">
              <div className="ctrl">
                <label htmlFor="s-slots">{lang === 'fr' ? 'Créneaux atelier' : 'Workshop slots'} <output>{slots}</output></label>
                <input id="s-slots" type="range" min={1} max={10} value={slots} onChange={(e) => setSlots(Number(e.target.value))} />
              </div>
              <div className="ctrl">
                <label htmlFor="s-relief">{lang === 'fr' ? 'Relèves libres' : 'Spare vans'} <output>{relief}</output></label>
                <input id="s-relief" type="range" min={0} max={12} value={relief} onChange={(e) => setRelief(Number(e.target.value))} />
              </div>
              <div className="ctrl">
                <label htmlFor="s-eff">{lang === 'fr' ? 'Part évitable' : 'Avoided loss'} <output>{eff} %</output></label>
                <input id="s-eff" type="range" min={20} max={90} step={5} value={eff} onChange={(e) => setEff(Number(e.target.value))} />
              </div>
              <div className="ctrl">
                <label htmlFor="s-fee">{lang === 'fr' ? 'Coût contrôle' : 'Inspection fee'} <output>{fee} DH</output></label>
                <input id="s-fee" type="range" min={50} max={600} step={25} value={fee} onChange={(e) => setFee(Number(e.target.value))} />
              </div>
            </div>

            <div className="kpi-grid">
              <div className="kpi kpi--ink">
                <span className="kpi-label">{lang === 'fr' ? 'Gain net protégé' : 'Total net protected'}</span>
                <strong className="kpi-val">{dh(optData.summary.total_gain)}</strong>
                <span className="kpi-sub">{optData.summary.slot_used} créneau(x) + {optData.summary.relief_used} relève(s)</span>
              </div>
              <div className="kpi kpi--teal">
                <span className="kpi-label">{lang === 'fr' ? 'Avantage vs règle km' : 'Uplift vs mileage'}</span>
                <strong className="kpi-val">+{dh(optData.summary.uplift_vs_km)}</strong>
                <span className="kpi-sub">vs risque seul : +{dh(optData.summary.uplift_vs_risk)}</span>
              </div>
              <div className="kpi kpi--amber">
                <span className="kpi-label">{lang === 'fr' ? 'Sécurité / Revue' : 'Safety / Review'}</span>
                <strong className="kpi-val">{optData.summary.safety_count} · {optData.summary.review_count}</strong>
                <span className="kpi-sub">{lang === 'fr' ? 'Hors arbitrage économique' : 'Excluded from economic rank'}</span>
              </div>
              <div className="kpi">
                <span className="kpi-label">{lang === 'fr' ? 'Pannes évitées (7j)' : 'Breakdowns avoided'}</span>
                <strong className="kpi-val">{optData.summary.prevented.toFixed(1).replace('.', ',')}</strong>
                <span className="kpi-sub">{lang === 'fr' ? 'Espérance sur horizon 7j' : 'Expected on 7-day horizon'}</span>
              </div>
            </div>

            <div className="bench-grid">
              {[
                { name: 'Règle kilométrique', tag: 'Existant', val: optData.summary.km_gain, prev: optData.summary.km_prev, best: false },
                { name: 'Risque seul (ML)', tag: 'Classique', val: optData.summary.risk_gain, prev: optData.summary.risk_prev, best: false },
                { name: 'FleetMind Joint', tag: 'Optimal', val: optData.summary.total_gain, prev: optData.summary.prevented, best: true }
              ].map((b) => {
                const maxB = Math.max(1, optData.summary.total_gain, optData.summary.risk_gain, optData.summary.km_gain);
                return (
                  <div key={b.name} className={`bench ${b.best ? 'bench--best' : ''}`}>
                    <div className="bench-top"><span>{b.name}</span><span className="bench-tag">{b.tag}</span></div>
                    <div className="bench-val">{dh(b.val)}</div>
                    <div className="bar-bg"><i style={{ width: `${Math.max(4, Math.min(100, (Math.max(0, b.val) / maxB) * 100))}%` }} /></div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>{b.prev.toFixed(1)} panne(s) évitée(s)</div>
                  </div>
                );
              })}
            </div>

            <div className="split-2">
              <div className="panel" style={{ padding: 16 }}>
                <div className="toolbar">
                  <div className="pills">
                    {([['all', 'Tous (50)'], ['slot', 'Créneau'], ['relief', 'Relève'], ['safety', 'Sécurité / Revue']] as const).map(([k, lbl]) => (
                      <button key={k} type="button" className={`pill ${filter === k ? 'active' : ''}`} onClick={() => setFilter(k)}>
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <input className="search" type="search" placeholder="ID, DTC, tournée…" value={query} onChange={(e) => setQuery(e.target.value)} />
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>Décision</th>
                        <th>Tournée &amp; DTC</th>
                        <th className="num">Risque 7j</th>
                        <th className="num">Coût panne</th>
                        <th className="num">Gain créneau</th>
                        <th className="num">Km</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredItems.map((it) => (
                        <tr key={it.id} className={it.id === selectedVan?.id ? 'selected' : ''} onClick={() => setSelectedId(it.id)}>
                          <td className="mono" style={{ fontWeight: 800 }}>{it.id}</td>
                          <td>
                            <span className={`tag tag-${it.action}`}>
                              {it.action === 'slot' ? 'Créneau' : it.action === 'relief' ? 'Relève' : it.action === 'safety' ? 'Sécurité' : it.action === 'review' ? 'Revue' : 'Attente'}
                            </span>
                          </td>
                          <td>
                            <div style={{ fontWeight: 650 }}>{it.route_name}</div>
                            <div>
                              {it.dtcs.length ? it.dtcs.map((d) => (
                                <span key={d.code} className={`dtc ${d.crit ? 'dtc-crit' : ''}`}>{d.code}</span>
                              )) : <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>OK</span>}
                            </div>
                          </td>
                          <td className="num"><strong>{pct(it.risk)}</strong></td>
                          <td className="num">{dh(it.total_loss)}</td>
                          <td className="num" style={{ fontWeight: 800, color: it.is_safety || it.is_review ? 'var(--muted)' : it.gain_slot >= 0 ? 'var(--teal-dark)' : 'var(--danger)' }}>
                            {it.is_safety || it.is_review ? '—' : dh(it.gain_slot)}
                          </td>
                          <td className="num">{it.km_since_service.toLocaleString('fr-FR')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {selectedVan && (
                <aside className="panel" style={{ padding: 18 }}>
                  <p className="eyebrow">Fiche explicable · {selectedVan.id}</p>
                  <h2 style={{ margin: '0 0 2px', fontSize: '1.15rem' }}>{selectedVan.model}</h2>
                  <p style={{ margin: 0, fontSize: '0.76rem', color: 'var(--muted)' }}>
                    {selectedVan.route_name} · Télémétrie : {selectedVan.last_telemetry_hours} h
                  </p>
                  <div className="insp-kv">
                    <div className="kv-box"><span>Risque 7j (ML)</span><strong>{pct(selectedVan.risk)}</strong></div>
                    <div className="kv-box"><span>Coût panne exposé</span><strong>{dh(selectedVan.total_loss)}</strong></div>
                    <div className="kv-box"><span>Gain créneau</span><strong>{selectedVan.is_safety || selectedVan.is_review ? 'Hors calcul' : dh(selectedVan.gain_slot)}</strong></div>
                    <div className="kv-box"><span>Gain relève</span><strong>{selectedVan.charter_cost > 0 ? dh(selectedVan.gain_relief) : '—'}</strong></div>
                  </div>
                  <div style={{ padding: 10, borderRadius: 10, background: 'var(--paper-2)', border: '1px solid var(--line)', marginBottom: 12, fontSize: '0.74rem' }}>
                    <strong>Factures comparables : {selectedVan.primary_dtc.family} ({selectedVan.primary_dtc.code})</strong>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 5, color: 'var(--muted)' }}>
                      <span>P25 : {dh(selectedVan.primary_dtc.p25)}</span>
                      <strong style={{ color: 'var(--teal-dark)' }}>Méd. : {dh(selectedVan.primary_dtc.med)}</strong>
                      <span>P75 : {dh(selectedVan.primary_dtc.p75)}</span>
                    </div>
                  </div>
                  <div style={{ fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 7 }}>
                    Contributions locales (log-cote)
                  </div>
                  {selectedVan.contribs.slice().sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).map((c) => {
                    const maxAbs = Math.max(0.4, ...selectedVan.contribs.map((x) => Math.abs(x.value)));
                    const w = Math.min(50, (Math.abs(c.value) / maxAbs) * 50);
                    return (
                      <div key={c.key} className="shap-row">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.label}</span>
                        <span className="shap-track">
                          <i style={{ left: `${c.value >= 0 ? 50 : 50 - w}%`, width: `${w}%`, background: c.value >= 0 ? '#b97410' : '#0b766c' }} />
                        </span>
                        <span className="mono" style={{ textAlign: 'right', fontSize: '0.68rem', color: c.value >= 0 ? '#b97410' : '#0b766c', fontWeight: 700 }}>
                          {c.value >= 0 ? '+' : ''}{c.value.toFixed(2)}
                        </span>
                      </div>
                    );
                  })}
                  <div className="insp-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: 7, marginTop: 14 }}>
                    <button type="button" className="btn btn-outline" onClick={() => handleOverride(selectedVan, { safety_flag: !selectedVan.safety_flag })}>
                      {selectedVan.safety_flag ? 'Lever sécurité' : 'Alerte sécurité'}
                    </button>
                    <button type="button" className="btn btn-outline" onClick={() => handleOverride(selectedVan, { stale_data: !selectedVan.stale_data })}>
                      {selectedVan.stale_data ? 'Valider dossier' : 'Revue manuelle'}
                    </button>
                  </div>
                </aside>
              )}
            </div>
          </>
        )}

        {/* ================= TAB 2: ML LAB ================= */}
        {tab === 'ml' && modelData && (
          <>
            <div className="page-head">
              <div>
                <p className="eyebrow">Côté serveur · Validation temporelle stricte</p>
                <h1>Modèle prédictif L2 &amp; Ingestion CSV sécurisée</h1>
                <p className="page-lead">
                  Régression logistique IRLS exécutée sur Node 24 + SQLite avec <strong>séparation chronologique de {modelData.metrics.purgeGap} jours</strong>.
                  Source active : <code>{modelData.source}</code>.
                </p>
              </div>
              <div className="head-actions">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--paper)', padding: '6px 12px', borderRadius: 10, border: '1px solid var(--line)' }}>
                  <label htmlFor="lambda-s" style={{ fontSize: '0.76rem', fontWeight: 700 }}>λ = {lambda.toFixed(1)}</label>
                  <input id="lambda-s" type="range" min={0.1} max={10} step={0.1} value={lambda} onChange={(e) => setLambda(Number(e.target.value))} style={{ width: 90 }} />
                </div>
                <button type="button" className="btn btn-primary" disabled={mlBusy} onClick={handleRetrain}>
                  <RefreshCw size={15} /> {mlBusy ? 'Entraînement…' : 'Réentraîner (API)'}
                </button>
              </div>
            </div>

            <div className="kpi-grid">
              <div className="kpi kpi--ink">
                <span className="kpi-label">AUC ROC (test)</span>
                <strong className="kpi-val">{modelData.metrics.auc.toFixed(3)}</strong>
                <span className="kpi-sub">Entraîné en {modelData.metrics.trainMs} ms</span>
              </div>
              <div className="kpi kpi--teal">
                <span className="kpi-label">Score de Brier</span>
                <strong className="kpi-val">{modelData.metrics.brier.toFixed(3)}</strong>
                <span className="kpi-sub">vs climatologie {modelData.metrics.brierBase.toFixed(3)}</span>
              </div>
              <div className="kpi">
                <span className="kpi-label">Log-Loss</span>
                <strong className="kpi-val">{modelData.metrics.logLoss.toFixed(3)}</strong>
                <span className="kpi-sub">{modelData.metrics.testN} lignes test</span>
              </div>
              <div className="kpi">
                <span className="kpi-label">Purge temporelle</span>
                <strong className="kpi-val">{modelData.metrics.purgeGap} j</strong>
                <span className="kpi-sub">{modelData.metrics.purgeCount} lignes purgées</span>
              </div>
            </div>

            <div className="split-3">
              <div className="panel panel-dark">
                <h3 style={{ margin: '0 0 8px', fontSize: '0.9rem' }}>Courbe ROC (hors période)</h3>
                <svg viewBox="0 0 320 210" style={{ width: '100%' }}>
                  <rect x={34} y={12} width={274} height={172} fill="rgba(255,255,255,.04)" stroke="rgba(255,255,255,.15)" />
                  <line x1={34} y1={184} x2={308} y2={12} stroke="rgba(255,255,255,.3)" strokeDasharray="4 4" />
                  <path
                    d={modelData.metrics.rocPts.map((p, i) => `${i ? 'L' : 'M'}${(34 + p.fpr * 274).toFixed(1)},${(184 - p.tpr * 172).toFixed(1)}`).join(' ')}
                    fill="none" stroke="#6bd7c2" strokeWidth={2.5}
                  />
                  <text x={300} y={176} fill="#f2ad3c" fontSize={11} fontWeight={700} textAnchor="end">AUC = {modelData.metrics.auc.toFixed(3)}</text>
                </svg>
              </div>
              <div className="panel panel-dark">
                <h3 style={{ margin: '0 0 8px', fontSize: '0.9rem' }}>Calibration (fiabilité)</h3>
                <svg viewBox="0 0 320 210" style={{ width: '100%' }}>
                  {(() => {
                    const maxP = Math.max(0.4, ...modelData.metrics.calBins.flatMap((b) => [b.pred, b.obs])) * 1.1;
                    const xC = (v: number) => 34 + (v / maxP) * 274;
                    const yC = (v: number) => 184 - (v / maxP) * 172;
                    return (
                      <>
                        <rect x={34} y={12} width={274} height={172} fill="rgba(255,255,255,.04)" stroke="rgba(255,255,255,.15)" />
                        <line x1={xC(0)} y1={yC(0)} x2={xC(maxP)} y2={yC(maxP)} stroke="rgba(255,255,255,.3)" strokeDasharray="4 4" />
                        <path
                          d={modelData.metrics.calBins.map((b, i) => `${i ? 'L' : 'M'}${xC(b.pred).toFixed(1)},${yC(b.obs).toFixed(1)}`).join(' ')}
                          fill="none" stroke="#f2ad3c" strokeWidth={2.2}
                        />
                        {modelData.metrics.calBins.map((b) => (
                          <circle key={b.pred} cx={xC(b.pred)} cy={yC(b.obs)} r={4.5} fill="#f2ad3c" stroke="#071d2a" strokeWidth={1.5} />
                        ))}
                      </>
                    );
                  })()}
                </svg>
              </div>
              <div className="panel panel-dark">
                <h3 style={{ margin: '0 0 8px', fontSize: '0.9rem' }}>Importance des variables (β)</h3>
                <svg viewBox="0 0 320 210" style={{ width: '100%' }}>
                  {modelData.metrics.importance.map((f, i) => {
                    const maxC = Math.max(0.2, ...modelData.metrics.importance.map((x) => Math.abs(x.coef)));
                    const bw = Math.max(4, (Math.abs(f.coef) / maxC) * 135);
                    const y = 16 + i * 31;
                    return (
                      <g key={f.key}>
                        <text x={128} y={y + 12} fill="rgba(255,255,255,.84)" fontSize={10} textAnchor="end">{f.label}</text>
                        <rect x={136} y={y + 2} width={bw} height={14} rx={4} fill={f.coef >= 0 ? '#f2ad3c' : '#6bd7c2'} />
                        <text x={141 + bw} y={y + 13} fill="rgba(255,255,255,.72)" fontSize={9.5}>+{f.coef.toFixed(2)}</text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>

            <div className="panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ maxWidth: 680 }}>
                <h3 style={{ margin: '0 0 4px' }}>Ingestion CSV sécurisée (Loi 09-08 / CNDP)</h3>
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--muted)' }}>
                  Réservée au rôle <code>admin</code>. Plafond 2 Mo, validation stricte du schéma, suppression automatique des colonnes personnelles/GPS et pseudonymisation <code>HMAC-SHA256</code> des identifiants véhicules.
                </p>
                {uploadMsg && <div className={uploadMsg.warn ? 'alert-err' : 'alert-ok'} style={{ marginTop: 10, marginBottom: 0 }}>{uploadMsg.text}</div>}
              </div>
              <div>
                <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => handleCsvFile(e.target.files?.[0])} />
                <button type="button" className="btn btn-ink" disabled={mlBusy} onClick={() => fileRef.current?.click()}>
                  <Upload size={15} /> Importer un CSV
                </button>
              </div>
            </div>
          </>
        )}

        {/* ================= TAB 3: PILOT & ROI ================= */}
        {tab === 'pilot' && btData && (
          <>
            <div className="page-head">
              <div>
                <p className="eyebrow">Mode parallèle · Semaines S1 à S8</p>
                <h1>Rétro-test pilote &amp; rentabilité client</h1>
                <p className="page-lead">Validation hors période sans modifier les départs réels du dépôt.</p>
              </div>
              <span className={`tag ${btData.go_pilot ? 'tag-slot' : 'tag-relief'}`} style={{ padding: '7px 14px', fontSize: '0.72rem' }}>
                {btData.go_pilot ? 'GO PILOTE · 5/5 CRITÈRES' : 'PROLONGER COLLECTE'}
              </span>
            </div>

            <div className="split-2">
              <div className="panel">
                <h3 style={{ margin: '0 0 8px' }}>Gain cumulé sur 8 semaines (DH HT)</h3>
                <svg viewBox="0 0 600 220" style={{ width: '100%', marginBottom: 14 }}>
                  {(() => {
                    const allV = [0, ...btData.weeks.flatMap((w) => [w.cum_fm, w.cum_risk, w.cum_km])];
                    const minY = Math.min(0, ...allV);
                    const maxY = Math.max(2000, ...allV) * 1.1;
                    const xB = (i: number) => 56 + (i / Math.max(1, btData.weeks.length - 1)) * 524;
                    const yB = (v: number) => 190 - ((v - minY) / Math.max(1, maxY - minY)) * 170;
                    const mk = (fn: (w: BacktestResponse['weeks'][0]) => number) =>
                      btData.weeks.map((w, i) => `${i ? 'L' : 'M'}${xB(i).toFixed(1)},${yB(fn(w)).toFixed(1)}`).join(' ');
                    return (
                      <>
                        <line x1={56} y1={yB(0)} x2={580} y2={yB(0)} stroke="#c8c2b4" strokeDasharray="3 3" />
                        <path d={mk((w) => w.cum_km)} fill="none" stroke="#9aa6a8" strokeWidth={2} strokeDasharray="5 4" />
                        <path d={mk((w) => w.cum_risk)} fill="none" stroke="#d48914" strokeWidth={2.2} />
                        <path d={mk((w) => w.cum_fm)} fill="none" stroke="#0b766c" strokeWidth={3} />
                        {btData.weeks.map((w, i) => (
                          <text key={w.week} x={xB(i)} y={210} fontSize={10} fill="#4e6268" textAnchor="middle">{w.week}</text>
                        ))}
                      </>
                    );
                  })()}
                </svg>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Sem.</th><th>Phase</th><th className="num">Incidents</th><th className="num">Préc.@K FM</th><th className="num">Gain FM</th><th className="num">Gain km</th>
                      </tr>
                    </thead>
                    <tbody>
                      {btData.weeks.map((w) => (
                        <tr key={w.week}>
                          <td><strong>{w.week}</strong></td>
                          <td style={{ color: 'var(--muted)' }}>{w.phase}</td>
                          <td className="num">{w.incidents}</td>
                          <td className="num"><strong>{pct(w.pr_fm)}</strong></td>
                          <td className="num" style={{ color: w.gain_fm >= 0 ? 'var(--teal-dark)' : 'var(--danger)', fontWeight: 700 }}>{dh(w.gain_fm)}</td>
                          <td className="num">{dh(w.gain_km)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <aside className="panel">
                <h3 style={{ margin: '0 0 12px' }}>Seuil de rentabilité dépôt</h3>
                <div className="ctrl" style={{ marginBottom: 10 }}>
                  <label htmlFor="rf">Flotte <output>{roiFleet} véh.</output></label>
                  <input id="rf" type="range" min={15} max={200} step={5} value={roiFleet} onChange={(e) => setRoiFleet(Number(e.target.value))} />
                </div>
                <div className="ctrl" style={{ marginBottom: 10 }}>
                  <label htmlFor="rp">Prix / véh. / mois <output>{roiPrice} DH</output></label>
                  <input id="rp" type="range" min={20} max={80} value={roiPrice} onChange={(e) => setRoiPrice(Number(e.target.value))} />
                </div>
                <div className="ctrl" style={{ marginBottom: 10 }}>
                  <label htmlFor="rd">Coût / heure arrêt <output>{roiDowntime} DH</output></label>
                  <input id="rd" type="range" min={80} max={400} step={10} value={roiDowntime} onChange={(e) => setRoiDowntime(Number(e.target.value))} />
                </div>
                <div className="ctrl" style={{ marginBottom: 14 }}>
                  <label htmlFor="re">Contrôles supp. / mois <output>{roiExtra}</output></label>
                  <input id="re" type="range" min={0} max={15} value={roiExtra} onChange={(e) => setRoiExtra(Number(e.target.value))} />
                </div>
                <div className="insp-kv">
                  <div className="kv-box"><span>Abonnement / mois</span><strong>{dh(roiFleet * roiPrice)}</strong></div>
                  <div className="kv-box"><span>Seuil seul</span><strong>{((roiFleet * roiPrice) / roiDowntime).toFixed(1)} h</strong></div>
                  <div className="kv-box"><span>Seuil avec contrôles</span><strong>{((roiFleet * roiPrice + roiExtra * 200) / roiDowntime).toFixed(1)} h</strong></div>
                  <div className="kv-box"><span>Survaleur 8 sem.</span><strong style={{ color: 'var(--teal-dark)' }}>{dh(btData.cum_fm - btData.cum_km)}</strong></div>
                </div>
                <div style={{ marginTop: 14 }}>
                  <div style={{ fontSize: '0.68rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 7 }}>
                    Critères Go / No-Go
                  </div>
                  {btData.gates.map((g) => (
                    <div key={g.id} className="gate-row">
                      <span>{g.label}</span>
                      <strong style={{ fontSize: '0.7rem', color: g.ok ? 'var(--teal-dark)' : 'var(--amber-ink)' }}>
                        {g.ok ? 'PASS' : 'WARN'} · {g.value}
                      </strong>
                    </div>
                  ))}
                </div>
              </aside>
            </div>
          </>
        )}

        {/* ================= TAB 4: CAS 01 ================= */}
        {tab === 'cas01' && (
          <>
            <div className="page-head">
              <div>
                <p className="eyebrow">Démonstration rapide jury</p>
                <h1>Deux fourgons. Un seul créneau.</h1>
                <p className="page-lead">Montrez en 10 secondes comment une relève inverse la priorité économique.</p>
              </div>
              <div className="head-actions">
                <button type="button" className="btn btn-outline" onClick={() => setCb((v) => (v === 2000 ? 6000 : 2000))}>
                  {cb === 2000 ? 'Retirer relève de B' : 'Activer relève de B (2 000 DH)'}
                </button>
                <button type="button" className={`btn ${c1Safety ? 'btn-ink' : 'btn-outline'}`} onClick={() => setC1Safety((s) => !s)}>
                  {c1Safety ? 'Lever alerte sécurité' : 'Simuler alerte sécurité'}
                </button>
              </div>
            </div>
            <div className="kpi-grid">
              <div className="kpi kpi--ink" style={{ gridColumn: 'span 2' }}>
                <span className="kpi-label">Verdict immédiat</span>
                <strong className="kpi-val">
                  {c1Safety ? 'Classement suspendu — Sécurité' : Math.abs(gA - gB) < 1 ? 'Égalité parfaite' : gB > gA ? 'Priorité au fourgon B' : 'Priorité au fourgon A'}
                </strong>
                <span className="kpi-sub">Seuil d’égalité sur B : {breakEven ? dh(breakEven) : '—'}</span>
              </div>
              <div className="kpi">
                <span className="kpi-label">Gain net A</span>
                <strong className="kpi-val">{c1Safety ? '—' : dh(gA)}</strong>
                <span className="kpi-sub">{pa}% × {dh(ca)} × {c1Eff}% − {dh(c1Fee)}</span>
              </div>
              <div className="kpi kpi--teal">
                <span className="kpi-label">Gain net B</span>
                <strong className="kpi-val">{c1Safety ? '—' : dh(gB)}</strong>
                <span className="kpi-sub">{pb}% × {dh(cb)} × {c1Eff}% − {dh(c1Fee)}</span>
              </div>
            </div>
            <div className="controls-bar">
              <div className="ctrl"><label htmlFor="pa">Risque A <output>{pa}%</output></label><input id="pa" type="range" min={0} max={100} value={pa} onChange={(e) => setPa(Number(e.target.value))} /></div>
              <div className="ctrl"><label htmlFor="ca">Coût panne A <output>{dh(ca)}</output></label><input id="ca" type="range" min={0} max={10000} step={100} value={ca} onChange={(e) => setCa(Number(e.target.value))} /></div>
              <div className="ctrl"><label htmlFor="pb">Risque B <output>{pb}%</output></label><input id="pb" type="range" min={0} max={100} value={pb} onChange={(e) => setPb(Number(e.target.value))} /></div>
              <div className="ctrl"><label htmlFor="cb">Coût panne B <output>{dh(cb)}</output></label><input id="cb" type="range" min={0} max={10000} step={100} value={cb} onChange={(e) => setCb(Number(e.target.value))} /></div>
            </div>
            <div className="panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
                <div className="ctrl"><label htmlFor="c1e">Part évitable <output>{c1Eff}%</output></label><input id="c1e" type="range" min={0} max={100} value={c1Eff} onChange={(e) => setC1Eff(Number(e.target.value))} /></div>
                <div className="ctrl"><label htmlFor="c1f">Intervention <output>{dh(c1Fee)}</output></label><input id="c1f" type="range" min={0} max={1000} step={10} value={c1Fee} onChange={(e) => setC1Fee(Number(e.target.value))} /></div>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={async () => {
                  await api.logDecision('CAS01_DECISION', c1Safety ? 'Safety Escalation' : gB > gA ? 'Van B' : 'Van A', { gA, gB, cb, c1Eff, c1Fee });
                  await refreshAudit();
                  notify('Décision Cas 01 enregistrée dans la chaîne SHA-256.');
                }}
              >
                <Activity size={15} /> Consigner dans l’audit
              </button>
            </div>
          </>
        )}

        {/* ================= TAB 5: AUDIT SHA-256 ================= */}
        {tab === 'audit' && (
          <>
            <div className="page-head">
              <div>
                <p className="eyebrow">Traçabilité cryptographique</p>
                <h1>Journal d’audit chaîné SHA-256</h1>
                <p className="page-lead">Chaque entrée embarque l’empreinte de la précédente. Toute modification directe en base est immédiatement détectée.</p>
              </div>
              <div className="head-actions">
                <button type="button" className="btn btn-teal" onClick={handleVerifyChain}>
                  <ShieldCheck size={15} /> Vérifier l’intégrité
                </button>
                <a className="btn btn-outline" href="/api/audit/export.csv">
                  <Download size={15} /> Exporter CSV
                </a>
              </div>
            </div>

            {chain && (
              <div className={chain.valid ? 'alert-ok' : 'alert-err'}>
                {chain.valid
                  ? `Chaîne intacte : ${chain.count} entrée(s) vérifiée(s). Empreinte de tête : ${chain.head_hash?.slice(0, 24)}…`
                  : `ALTÉRATION DÉTECTÉE à l’entrée #${chain.broken_id} (${chain.reason})`}
              </div>
            )}

            <div className="panel" style={{ padding: 14 }}>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>#</th><th>Date</th><th>Acteur</th><th>Rôle</th><th>Action</th><th>Cible</th><th>Empreinte SHA-256</th></tr>
                  </thead>
                  <tbody>
                    {auditEntries.map((e) => (
                      <tr key={e.id}>
                        <td className="mono">{e.id}</td>
                        <td>{new Date(e.time).toLocaleString('fr-FR')}</td>
                        <td>{e.actor}</td>
                        <td><span className="tag tag-review">{e.role}</span></td>
                        <td><strong>{e.action}</strong></td>
                        <td className="mono">{e.target}</td>
                        <td className="mono" style={{ fontSize: '0.68rem', color: 'var(--teal-dark)' }}>{e.entry_hash.slice(0, 16)}…</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </main>

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
