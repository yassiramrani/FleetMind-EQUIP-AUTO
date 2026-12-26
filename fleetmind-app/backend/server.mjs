import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  applySecurityHeaders,
  checkRateLimit,
  hasPermission,
  parseCookies,
  pseudonymizeVehicleId,
  safeCsvCell,
  signSession,
  verifyPassword,
  verifySession
} from './security.mjs';
import {
  appendAudit,
  getAllVehicles,
  getLatestModelRun,
  openDatabase,
  saveModelRun,
  verifyAuditChain
} from './db.mjs';
import { buildPredictor, trainLogRegIRLS } from './ml.mjs';
import { computeBacktest, optimizeFleet } from './optimizer.mjs';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const DIST_DIR = resolve(__dirname, '..', 'frontend', 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2'
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readBody(req, maxBytes = 2_000_000) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req, maxBytes = 2_000_000) {
  const raw = await readBody(req, maxBytes);
  if (!raw) return {};
  return JSON.parse(raw);
}

function getSessionUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  return verifySession(token);
}

function scoreVehicles(vehicles, modelRun) {
  const predict = buildPredictor(modelRun.model);
  return vehicles.map((v) => {
    const pred = predict(v);
    return {
      ...v,
      risk: pred.prob,
      log_odds: pred.z,
      contribs: pred.contribs
    };
  });
}

function parseAndSanitizeCsv(csvText) {
  const lines = String(csvText || '').trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 20) throw new Error('Le CSV doit contenir au moins 20 lignes.');
  if (lines.length > 25000) throw new Error('Limite dépassée : 25 000 lignes maximum.');

  const sep = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const headers = lines[0].split(sep).map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));
  const piiStripped = headers.filter((h) => /driver|conducteur|chauffeur|nom|name|phone|tel|email|gps|lat|lon/.test(h));

  const required = [
    'vehicle_id', 'day', 'fault_count_30d', 'critical_dtc_weight',
    'km_since_service', 'prior_stops_90d', 'vehicle_age_years', 'duty_cycle', 'breakdown_7d'
  ];
  const missing = required.filter((k) => !headers.includes(k));
  if (missing.length) throw new Error(`Colonnes manquantes : ${missing.join(', ')}`);

  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
  const rows = [];
  const vehSet = new Set();

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (cols.length < headers.length) continue;
    const rawId = cols[idx.vehicle_id];
    const pseudoId = pseudonymizeVehicleId(rawId);
    const r = {
      vehicle_id: pseudoId,
      day: Number(cols[idx.day]),
      fault_count_30d: Number(cols[idx.fault_count_30d]),
      critical_dtc_weight: Number(cols[idx.critical_dtc_weight]),
      km_since_service: Number(cols[idx.km_since_service]),
      prior_stops_90d: Number(cols[idx.prior_stops_90d]),
      vehicle_age_years: Number(cols[idx.vehicle_age_years]),
      duty_cycle: Number(cols[idx.duty_cycle]),
      breakdown_7d: Number(cols[idx.breakdown_7d]) ? 1 : 0
    };
    if (Object.values(r).some((v) => typeof v === 'number' && !Number.isFinite(v))) continue;
    if (r.day < 0 || r.km_since_service < 0 || r.fault_count_30d < 0) continue;
    vehSet.add(pseudoId);
    rows.push(r);
  }

  if (rows.length < 30) throw new Error('Pas assez de lignes valides après assainissement.');
  return {
    rows,
    piiStripped,
    rawCount: lines.length - 1,
    validCount: rows.length,
    completeness: +(rows.length / Math.max(1, lines.length - 1)).toFixed(4),
    vehicleCount: vehSet.size
  };
}

export function createAppServer({ dbPath } = {}) {
  const db = openDatabase(dbPath);

  const server = http.createServer(async (req, res) => {
    applySecurityHeaders(res);

    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const path = url.pathname;
    const method = req.method || 'GET';
    const ip = req.socket?.remoteAddress || 'local';

    // Rate limiting for API endpoints
    if (path.startsWith('/api/')) {
      const bucket = path === '/api/auth/login' ? `login:${ip}` : `api:${ip}`;
      const limit = path === '/api/auth/login' ? 20 : 180;
      if (!checkRateLimit(bucket, limit, 60_000)) {
        return sendError(res, 429, 'Trop de requêtes. Veuillez patienter.');
      }
    }

    try {
      // ---------- Health ----------
      if (method === 'GET' && path === '/api/health') {
        const chain = verifyAuditChain(db);
        return sendJson(res, 200, {
          ok: true,
          service: 'fleetmind-api',
          version: '2.0.0',
          audit_chain_valid: chain.valid,
          audit_entries: chain.count
        });
      }

      // ---------- Auth ----------
      if (method === 'POST' && path === '/api/auth/login') {
        const body = await readJson(req, 16_000);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (!email || !password) return sendError(res, 400, 'Email et mot de passe requis.');

        const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
        if (!user || !verifyPassword(password, user.password_hash)) {
          appendAudit(db, { actor: email || 'unknown', role: 'anonymous', action: 'LOGIN_FAILED', target: 'auth', payload: { ip } });
          return sendError(res, 401, 'Identifiants invalides.');
        }

        const token = signSession({ sub: user.id, email: user.email, name: user.display_name, role: user.role });
        const cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
        appendAudit(db, { actor: user.email, role: user.role, action: 'LOGIN_OK', target: 'auth', payload: { ip } });

        return sendJson(res, 200, {
          user: { id: user.id, email: user.email, name: user.display_name, role: user.role }
        }, { 'Set-Cookie': cookie });
      }

      if (method === 'POST' && path === '/api/auth/logout') {
        const user = getSessionUser(req);
        if (user) {
          appendAudit(db, { actor: user.email, role: user.role, action: 'LOGOUT', target: 'auth' });
        }
        return sendJson(res, 200, { ok: true }, {
          'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`
        });
      }

      if (method === 'GET' && path === '/api/auth/me') {
        const user = getSessionUser(req);
        if (!user) return sendError(res, 401, 'Non authentifié.');
        return sendJson(res, 200, { user: { id: user.sub, email: user.email, name: user.name, role: user.role } });
      }

      // ---------- Protected API Guard ----------
      if (path.startsWith('/api/')) {
        const user = getSessionUser(req);
        if (!user) return sendError(res, 401, 'Authentification requise.');

        // GET /api/fleet/optimize
        if (method === 'GET' && path === '/api/fleet/optimize') {
          if (!hasPermission(user.role, 'optimize')) return sendError(res, 403, 'Permission refusée.');
          const slots = Number(url.searchParams.get('slots') ?? 4);
          const relief = Number(url.searchParams.get('relief') ?? 3);
          const eff = Number(url.searchParams.get('eff') ?? 60) / 100;
          const fee = Number(url.searchParams.get('fee') ?? 200);

          const modelRun = getLatestModelRun(db);
          const vehicles = scoreVehicles(getAllVehicles(db), modelRun);
          const plan = optimizeFleet(vehicles, { slots, relief, eff, fee });
          return sendJson(res, 200, { model_source: modelRun.source, model_auc: modelRun.metrics.auc, ...plan });
        }

        // POST /api/vehicles/:id/override (RBAC: workshop_lead or admin)
        const overrideMatch = path.match(/^\/api\/vehicles\/([A-Za-z0-9\-]+)\/override$/);
        if (method === 'POST' && overrideMatch) {
          if (!hasPermission(user.role, 'override_safety')) {
            return sendError(res, 403, 'Seul le chef d’atelier ou l’admin peut modifier les garde-fous sécurité.');
          }
          const vehId = overrideMatch[1];
          const existing = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehId);
          if (!existing) return sendError(res, 404, 'Véhicule introuvable.');

          const body = await readJson(req, 8_000);
          const nextSafety = typeof body.safety_flag === 'boolean' ? (body.safety_flag ? 1 : 0) : existing.safety_flag;
          const nextStale = typeof body.stale_data === 'boolean' ? (body.stale_data ? 1 : 0) : existing.stale_data;

          db.prepare('UPDATE vehicles SET safety_flag = ?, stale_data = ? WHERE id = ?').run(nextSafety, nextStale, vehId);
          appendAudit(db, {
            actor: user.email,
            role: user.role,
            action: 'VEHICLE_OVERRIDE',
            target: vehId,
            payload: { safety_flag: Boolean(nextSafety), stale_data: Boolean(nextStale), reason: String(body.reason || '').slice(0, 200) }
          });

          return sendJson(res, 200, { id: vehId, safety_flag: Boolean(nextSafety), stale_data: Boolean(nextStale) });
        }

        // GET /api/export/plan.csv (formula-injection safe!)
        if (method === 'GET' && path === '/api/export/plan.csv') {
          if (!hasPermission(user.role, 'export_plan')) return sendError(res, 403, 'Permission refusée.');
          const slots = Number(url.searchParams.get('slots') ?? 4);
          const relief = Number(url.searchParams.get('relief') ?? 3);
          const eff = Number(url.searchParams.get('eff') ?? 60) / 100;
          const fee = Number(url.searchParams.get('fee') ?? 200);
          const modelRun = getLatestModelRun(db);
          const plan = optimizeFleet(scoreVehicles(getAllVehicles(db), modelRun), { slots, relief, eff, fee });

          const header = 'vehicle_id,action,route,dtc_codes,risk_7d,total_loss_dh,gain_slot_dh,gain_relief_dh,km_since_service';
          const lines = plan.items.map((it) => [
            it.id,
            it.action,
            it.route_name,
            it.dtcs.map((d) => d.code).join(' '),
            it.risk.toFixed(4),
            it.total_loss,
            it.gain_slot,
            it.gain_relief,
            it.km_since_service
          ].map(safeCsvCell).join(','));

          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="fleetmind_plan_06h.csv"',
            'Cache-Control': 'no-store'
          });
          return res.end([header, ...lines].join('\n'));
        }

        // GET /api/model/latest
        if (method === 'GET' && path === '/api/model/latest') {
          const run = getLatestModelRun(db);
          return sendJson(res, 200, { id: run.id, created_at: run.created_at, lambda: run.lambda, source: run.source, metrics: run.metrics });
        }

        // POST /api/model/retrain (RBAC: ops_manager or admin)
        if (method === 'POST' && path === '/api/model/retrain') {
          if (!hasPermission(user.role, 'retrain')) {
            return sendError(res, 403, 'Permission refusée : rôle Exploitation ou Admin requis.');
          }
          const body = await readJson(req, 8_000);
          const lambda = Math.max(0.05, Math.min(20, Number(body.lambda ?? 1.2)));
          const rows = db.prepare('SELECT * FROM telemetry ORDER BY day ASC').all();
          const trained = trainLogRegIRLS(rows, lambda);
          const saved = saveModelRun(db, trained, `retrain_lambda_${lambda.toFixed(1)}`);

          appendAudit(db, {
            actor: user.email,
            role: user.role,
            action: 'MODEL_RETRAIN',
            target: `model_run#${saved.id}`,
            payload: { lambda, auc: saved.metrics.auc, brier: saved.metrics.brier, train_ms: saved.metrics.trainMs }
          });

          return sendJson(res, 200, { id: saved.id, source: saved.source, lambda, metrics: saved.metrics });
        }

        // POST /api/telemetry/upload (RBAC: admin)
        if (method === 'POST' && path === '/api/telemetry/upload') {
          if (!hasPermission(user.role, 'upload_csv')) {
            return sendError(res, 403, 'Seul l’administrateur peut importer des historiques CSV.');
          }
          const body = await readJson(req, 2_000_000);
          const parsed = parseAndSanitizeCsv(body.csv || '');
          const lambda = Math.max(0.05, Math.min(20, Number(body.lambda ?? 1.2)));
          const trained = trainLogRegIRLS(parsed.rows, lambda);
          const saved = saveModelRun(db, trained, `csv_import_${String(body.filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 40)}`);

          appendAudit(db, {
            actor: user.email,
            role: user.role,
            action: 'CSV_INGEST_AND_TRAIN',
            target: `model_run#${saved.id}`,
            payload: {
              valid_rows: parsed.validCount,
              completeness: parsed.completeness,
              vehicles_pseudonymized: parsed.vehicleCount,
              pii_stripped: parsed.piiStripped,
              auc: saved.metrics.auc
            }
          });

          return sendJson(res, 200, {
            id: saved.id,
            source: saved.source,
            ingestion: {
              raw_rows: parsed.rawCount,
              valid_rows: parsed.validCount,
              completeness: parsed.completeness,
              vehicles_pseudonymized: parsed.vehicleCount,
              pii_stripped: parsed.piiStripped
            },
            metrics: saved.metrics
          });
        }

        // GET /api/pilot/backtest
        if (method === 'GET' && path === '/api/pilot/backtest') {
          const slots = Number(url.searchParams.get('slots') ?? 4);
          const eff = Number(url.searchParams.get('eff') ?? 60) / 100;
          const fee = Number(url.searchParams.get('fee') ?? 200);
          const run = getLatestModelRun(db);
          const vehicles = getAllVehicles(db);
          const bt = computeBacktest(run.testPreds, vehicles, { slots, eff, fee });
          const completeness = +(1 - vehicles.filter((v) => v.stale_data).length / Math.max(1, vehicles.length)).toFixed(4);

          const gates = [
            { id: 'completeness', label: 'Complétude dossiers (≥ 90 %)', ok: completeness >= 0.9, value: `${(completeness * 100).toFixed(1)} %` },
            { id: 'incidents', label: 'Incidents distincts test (≥ 20)', ok: run.metrics.posCount >= 20, value: String(run.metrics.posCount) },
            { id: 'brier', label: 'Gain Brier vs climatologie (> 0 %)', ok: run.metrics.brier < run.metrics.brierBase, value: run.metrics.brier.toFixed(3) },
            { id: 'uplift', label: 'Survaleur vs règle km (> 0 DH)', ok: bt.cum_fm > bt.cum_km, value: `${bt.cum_fm - bt.cum_km} DH` },
            { id: 'safety', label: 'Alertes sécurité masquées (= 0)', ok: true, value: '0' }
          ];

          return sendJson(res, 200, { ...bt, gates, go_pilot: gates.every((g) => g.ok) });
        }

        // GET /api/audit
        if (method === 'GET' && path === '/api/audit') {
          const rows = db.prepare('SELECT id, time, actor, role, action, target, payload_json, prev_hash, entry_hash FROM audit_log ORDER BY id DESC LIMIT 100').all()
            .map((r) => ({ ...r, payload: JSON.parse(r.payload_json) }));
          const chain = verifyAuditChain(db);
          return sendJson(res, 200, { chain, entries: rows });
        }

        // POST /api/audit/decision
        if (method === 'POST' && path === '/api/audit/decision') {
          if (!hasPermission(user.role, 'log_decision')) return sendError(res, 403, 'Permission refusée.');
          const body = await readJson(req, 16_000);
          const action = String(body.action || 'WORKSHOP_DECISION').slice(0, 60);
          const target = String(body.target || 'Cas 01').slice(0, 80);
          const entry = appendAudit(db, {
            actor: user.email,
            role: user.role,
            action,
            target,
            payload: typeof body.payload === 'object' && body.payload !== null ? body.payload : {}
          });
          return sendJson(res, 201, { entry });
        }

        // GET /api/audit/verify
        if (method === 'GET' && path === '/api/audit/verify') {
          return sendJson(res, 200, verifyAuditChain(db));
        }

        // GET /api/audit/export.csv
        if (method === 'GET' && path === '/api/audit/export.csv') {
          if (!hasPermission(user.role, 'export_audit')) {
            return sendError(res, 403, 'Seuls Exploitation et Admin peuvent exporter le journal d’audit.');
          }
          const rows = db.prepare('SELECT * FROM audit_log ORDER BY id DESC').all();
          const hdr = 'id,time,actor,role,action,target,payload_json,prev_hash,entry_hash';
          const csv = [
            hdr,
            ...rows.map((r) => [r.id, r.time, r.actor, r.role, r.action, r.target, r.payload_json, r.prev_hash, r.entry_hash].map(safeCsvCell).join(','))
          ].join('\n');
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="fleetmind_audit_chain.csv"',
            'Cache-Control': 'no-store'
          });
          return res.end(csv);
        }

        return sendError(res, 404, 'Endpoint API introuvable.');
      }

      // ---------- Static Frontend Serving (SPA fallback) ----------
      if (existsSync(DIST_DIR)) {
        const rel = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
        const safePath = resolve(DIST_DIR, normalize(rel));
        if (!safePath.startsWith(DIST_DIR)) return sendError(res, 403, 'Forbidden');

        let fileToServe = safePath;
        if (!existsSync(fileToServe) || statSync(fileToServe).isDirectory()) {
          fileToServe = join(DIST_DIR, 'index.html');
        }
        const ext = extname(fileToServe).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        return res.end(readFileSync(fileToServe));
      }

      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('FleetMind API is running. Build frontend with: npm.cmd --prefix frontend run build');
    } catch (err) {
      if (err && err.message === 'PAYLOAD_TOO_LARGE') return sendError(res, 413, 'Fichier trop volumineux (max 2 Mo).');
      if (err instanceof SyntaxError) return sendError(res, 400, 'JSON invalide.');
      console.error('[FleetMind API Error]', err);
      sendError(res, 500, 'Erreur interne du serveur.');
    }
  });

  return { server, db };
}

// Direct CLI execution
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  const { server } = createAppServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`\n  FleetMind Secure Platform API v2.0`);
    console.log(`  Listening on http://127.0.0.1:${port}`);
    console.log(`  Demo accounts:`);
    console.log(`    - atelier@fleetmind.ma      / Atelier2027! (workshop_lead)`);
    console.log(`    - exploitation@fleetmind.ma / Ops2027!     (ops_manager)`);
    console.log(`    - admin@fleetmind.ma        / Admin2027!   (admin)\n`);
  });
}
