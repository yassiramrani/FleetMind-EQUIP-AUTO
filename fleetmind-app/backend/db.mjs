import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword, computeAuditHash } from './security.mjs';
import { generateSyntheticDataset, trainLogRegIRLS } from './ml.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DB_PATH = join(__dirname, '..', 'data', 'fleetmind.db');

export const GENESIS_HASH = '0'.repeat(64);

export function openDatabase(dbPath = DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('workshop_lead', 'ops_manager', 'admin')),
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vehicles (
      id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      route_name TEXT NOT NULL,
      direct_cost INTEGER NOT NULL,
      charter_cost INTEGER NOT NULL,
      km_since_service INTEGER NOT NULL,
      fault_count_30d INTEGER NOT NULL,
      critical_dtc_weight REAL NOT NULL,
      prior_stops_90d INTEGER NOT NULL,
      vehicle_age_years INTEGER NOT NULL,
      duty_cycle REAL NOT NULL,
      dtcs_json TEXT NOT NULL,
      primary_dtc_json TEXT NOT NULL,
      safety_flag INTEGER NOT NULL DEFAULT 0,
      stale_data INTEGER NOT NULL DEFAULT 0,
      last_telemetry_hours INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id TEXT NOT NULL,
      day INTEGER NOT NULL,
      fault_count_30d INTEGER NOT NULL,
      critical_dtc_weight REAL NOT NULL,
      km_since_service INTEGER NOT NULL,
      prior_stops_90d INTEGER NOT NULL,
      vehicle_age_years INTEGER NOT NULL,
      duty_cycle REAL NOT NULL,
      breakdown_7d INTEGER NOT NULL CHECK(breakdown_7d IN (0, 1))
    );
    CREATE INDEX IF NOT EXISTS idx_telemetry_day ON telemetry(day);

    CREATE TABLE IF NOT EXISTS model_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      lambda REAL NOT NULL,
      source TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      model_json TEXT NOT NULL,
      test_preds_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      time TEXT NOT NULL,
      actor TEXT NOT NULL,
      role TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      entry_hash TEXT NOT NULL
    );
  `);

  seedIfEmpty(db);
  return db;
}

export function appendAudit(db, { actor, role, action, target, payload = {} }) {
  const last = db.prepare('SELECT entry_hash FROM audit_log ORDER BY id DESC LIMIT 1').get();
  const prevHash = last ? last.entry_hash : GENESIS_HASH;
  const time = new Date().toISOString();
  const payloadJson = JSON.stringify(payload);
  const entryHash = computeAuditHash(prevHash, { time, actor, role, action, target, payload: payloadJson });

  const info = db.prepare(`
    INSERT INTO audit_log (time, actor, role, action, target, payload_json, prev_hash, entry_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(time, actor, role, action, target, payloadJson, prevHash, entryHash);

  return { id: Number(info.lastInsertRowid), time, actor, role, action, target, payload, prev_hash: prevHash, entry_hash: entryHash };
}

export function verifyAuditChain(db) {
  const rows = db.prepare('SELECT * FROM audit_log ORDER BY id ASC').all();
  let expectedPrev = GENESIS_HASH;
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, count: rows.length, broken_id: row.id, reason: 'prev_hash_mismatch' };
    }
    const recomputed = computeAuditHash(row.prev_hash, {
      time: row.time,
      actor: row.actor,
      role: row.role,
      action: row.action,
      target: row.target,
      payload: row.payload_json
    });
    if (recomputed !== row.entry_hash) {
      return { valid: false, count: rows.length, broken_id: row.id, reason: 'entry_hash_mismatch' };
    }
    expectedPrev = row.entry_hash;
  }
  return { valid: true, count: rows.length, head_hash: expectedPrev };
}

function seedIfEmpty(db) {
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (userCount === 0) {
    const now = new Date().toISOString();
    const ins = db.prepare(`
      INSERT INTO users (email, display_name, role, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    ins.run('atelier@fleetmind.ma', 'Chef d’atelier (Tanger)', 'workshop_lead', hashPassword('Atelier2027!'), now);
    ins.run('exploitation@fleetmind.ma', 'Resp. Exploitation', 'ops_manager', hashPassword('Ops2027!'), now);
    ins.run('admin@fleetmind.ma', 'Admin Dépôt', 'admin', hashPassword('Admin2027!'), now);
  }

  const vehCount = db.prepare('SELECT COUNT(*) AS c FROM vehicles').get().c;
  if (vehCount === 0) {
    const { telemetryRows, vehicles } = generateSyntheticDataset(202701);

    db.exec('BEGIN;');
    try {
      const insV = db.prepare(`
        INSERT INTO vehicles (
          id, model, route_name, direct_cost, charter_cost, km_since_service,
          fault_count_30d, critical_dtc_weight, prior_stops_90d, vehicle_age_years,
          duty_cycle, dtcs_json, primary_dtc_json, safety_flag, stale_data, last_telemetry_hours
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const v of vehicles) {
        insV.run(
          v.id, v.model, v.route_name, v.direct_cost, v.charter_cost, v.km_since_service,
          v.fault_count_30d, v.critical_dtc_weight, v.prior_stops_90d, v.vehicle_age_years,
          v.duty_cycle, JSON.stringify(v.dtcs), JSON.stringify(v.primary_dtc),
          v.safety_flag, v.stale_data, v.last_telemetry_hours
        );
      }

      const insT = db.prepare(`
        INSERT INTO telemetry (
          vehicle_id, day, fault_count_30d, critical_dtc_weight, km_since_service,
          prior_stops_90d, vehicle_age_years, duty_cycle, breakdown_7d
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of telemetryRows) {
        insT.run(
          r.vehicle_id, r.day, r.fault_count_30d, r.critical_dtc_weight, r.km_since_service,
          r.prior_stops_90d, r.vehicle_age_years, r.duty_cycle, r.breakdown_7d
        );
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const trained = trainLogRegIRLS(telemetryRows, 1.2);
    saveModelRun(db, trained, 'synthetic_tangier_v1');
    appendAudit(db, {
      actor: 'system',
      role: 'admin',
      action: 'SEED_DATABASE',
      target: 'fleetmind.db',
      payload: { vehicles: vehicles.length, telemetry_rows: telemetryRows.length, auc: trained.auc, brier: trained.brier }
    });
  }
}

export function saveModelRun(db, trained, source) {
  const metrics = {
    lambda: trained.lambda,
    totalRows: trained.totalRows,
    trainN: trained.trainN,
    purgeCount: trained.purgeCount,
    purgeGap: trained.purgeGap,
    testN: trained.testN,
    trainEnd: trained.trainEnd,
    testStart: trained.testStart,
    maxDay: trained.maxDay,
    trainMs: trained.trainMs,
    auc: trained.auc,
    brier: trained.brier,
    brierBase: trained.brierBase,
    logLoss: trained.logLoss,
    baseRate: trained.baseRate,
    posCount: trained.posCount,
    rocPts: trained.rocPts,
    calBins: trained.calBins,
    importance: trained.importance
  };
  const modelJson = {
    weights: trained.weights,
    means: trained.means,
    stds: trained.stds
  };
  const info = db.prepare(`
    INSERT INTO model_runs (created_at, lambda, source, metrics_json, model_json, test_preds_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    new Date().toISOString(),
    trained.lambda,
    source,
    JSON.stringify(metrics),
    JSON.stringify(modelJson),
    JSON.stringify(trained.testPreds)
  );
  return { id: Number(info.lastInsertRowid), source, metrics, model: modelJson };
}

export function getLatestModelRun(db) {
  const row = db.prepare('SELECT * FROM model_runs ORDER BY id DESC LIMIT 1').get();
  if (!row) return null;
  return {
    id: row.id,
    created_at: row.created_at,
    lambda: row.lambda,
    source: row.source,
    metrics: JSON.parse(row.metrics_json),
    model: JSON.parse(row.model_json),
    testPreds: JSON.parse(row.test_preds_json)
  };
}

export function getAllVehicles(db) {
  return db.prepare('SELECT * FROM vehicles ORDER BY id ASC').all().map((v) => ({
    ...v,
    dtcs: JSON.parse(v.dtcs_json),
    primary_dtc: JSON.parse(v.primary_dtc_json),
    safety_flag: Boolean(v.safety_flag),
    stale_data: Boolean(v.stale_data)
  }));
}
