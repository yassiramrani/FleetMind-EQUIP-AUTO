import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server.mjs';
import { verifyAuditChain } from '../db.mjs';
import { safeCsvCell } from '../security.mjs';

let server;
let db;
let baseUrl;

async function req(path, opts = {}) {
  const res = await fetch(`${baseUrl}${path}`, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* CSV or plain text */ }
  return { status: res.status, headers: res.headers, text, json };
}

function getCookie(headers) {
  const sc = headers.get('set-cookie') || '';
  return sc.split(';')[0];
}

describe('FleetMind Secure Full-Stack API', () => {
  before(async () => {
    const app = createAppServer({ dbPath: ':memory:' });
    server = app.server;
    db = app.db;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server?.close();
    db?.close();
  });

  it('sets strict security headers on health check', async () => {
    const res = await req('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.audit_chain_valid, true);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.ok(res.headers.get('content-security-policy').includes("default-src 'self'"));
  });

  it('blocks unauthenticated access to protected APIs', async () => {
    const r1 = await req('/api/fleet/optimize');
    const r2 = await req('/api/model/latest');
    const r3 = await req('/api/audit');
    assert.equal(r1.status, 401);
    assert.equal(r2.status, 401);
    assert.equal(r3.status, 401);
  });

  it('rejects invalid credentials and logs failure', async () => {
    const res = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@fleetmind.ma', password: 'WrongPassword!' })
    });
    assert.equal(res.status, 401);
  });

  it('enforces RBAC: workshop_lead cannot retrain or export audit CSV', async () => {
    const login = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'atelier@fleetmind.ma', password: 'Atelier2027!' })
    });
    assert.equal(login.status, 200);
    const cookie = getCookie(login.headers);
    assert.ok(login.headers.get('set-cookie').includes('HttpOnly'));
    assert.ok(login.headers.get('set-cookie').includes('SameSite=Strict'));

    const retrain = await req('/api/model/retrain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ lambda: 2.0 })
    });
    assert.equal(retrain.status, 403);

    const exportAudit = await req('/api/audit/export.csv', { headers: { Cookie: cookie } });
    assert.equal(exportAudit.status, 403);

    const opt = await req('/api/fleet/optimize?slots=4&relief=3&eff=60&fee=200', { headers: { Cookie: cookie } });
    assert.equal(opt.status, 200);
    assert.equal(opt.json.summary.slot_used, 4);
    assert.equal(opt.json.summary.relief_used, 3);
    assert.ok(opt.json.summary.uplift_vs_km > 0);
  });

  it('allows admin to upload CSV with PII stripping & HMAC pseudonymization', async () => {
    const login = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@fleetmind.ma', password: 'Admin2027!' })
    });
    assert.equal(login.status, 200);
    const cookie = getCookie(login.headers);

    const header = 'vehicle_id,driver_name,gps_lat,day,fault_count_30d,critical_dtc_weight,km_since_service,prior_stops_90d,vehicle_age_years,duty_cycle,breakdown_7d';
    const rows = [header];
    for (let d = 1; d <= 60; d++) {
      const y = d % 5 === 0 ? 1 : 0;
      rows.push(`RAW-PLATE-${d % 4},John Doe,35.7595,${d},${y ? 4 : 1},${y ? 1.5 : 0.3},${5000 + d * 120},${y ? 2 : 0},4,1.1,${y}`);
    }

    const upload = await req('/api/telemetry/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ filename: 'test_cndp.csv', csv: rows.join('\n'), lambda: 1.5 })
    });
    assert.equal(upload.status, 200);
    assert.equal(upload.json.ingestion.valid_rows, 60);
    assert.ok(upload.json.ingestion.pii_stripped.includes('driver_name'));
    assert.ok(upload.json.ingestion.pii_stripped.includes('gps_lat'));
    assert.equal(upload.json.ingestion.vehicles_pseudonymized, 4);
  });

  it('neutralizes CSV formula injection (CWE-1236)', () => {
    assert.equal(safeCsvCell('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
    assert.equal(safeCsvCell('+123'), '"\'+123"');
    assert.equal(safeCsvCell('normal'), '"normal"');
  });

  it('detects tampering in the SHA-256 hash-chained audit log', () => {
    const okBefore = verifyAuditChain(db);
    assert.equal(okBefore.valid, true);

    // Simulate malicious direct DB tampering
    db.prepare('UPDATE audit_log SET action = ? WHERE id = 1').run('TAMPERED_ACTION');
    const broken = verifyAuditChain(db);
    assert.equal(broken.valid, false);
    assert.equal(broken.broken_id, 1);
    assert.equal(broken.reason, 'entry_hash_mismatch');
  });
});
