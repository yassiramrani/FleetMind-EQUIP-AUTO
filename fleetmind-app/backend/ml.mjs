/**
 * FleetMind ML & Telemetry Engine (Server-Side)
 * L2-regularized Logistic Regression via Newton-Raphson / IRLS
 * Strict chronological train/test split with 7-day purge gap.
 */

export const MODELS = ['Renault Master L2H2', 'Ford Transit 350', 'Iveco Daily 35S', 'Peugeot Boxer H2', 'Fiat Ducato Maxi'];
export const ROUTES = [
  { name: 'Express Tanger Med', charter: 4200, direct: 2100, duty: 1.35 },
  { name: 'Chaîne du froid (Pharma)', charter: 5400, direct: 2600, duty: 1.45 },
  { name: 'Navette Kénitra–Casa', charter: 3600, direct: 2000, duty: 1.2 },
  { name: 'Distribution Zone Franche', charter: 2400, direct: 1700, duty: 1.0 },
  { name: 'Tournée urbaine Tanger', charter: 0, direct: 1500, duty: 0.85 }
];
export const DTC_CATALOG = [
  { code: 'P0299', family: 'Turbo / Suralimentation', weight: 1.15, crit: false, med: 2450, p25: 1850, p75: 3300 },
  { code: 'P0300', family: 'Allumage / Ratés', weight: 0.95, crit: false, med: 1650, p25: 1100, p75: 2350 },
  { code: 'P0201', family: 'Injection carburant', weight: 1.10, crit: false, med: 2800, p25: 2100, p75: 3900 },
  { code: 'P0420', family: 'Dépollution / FAP', weight: 0.55, crit: false, med: 1950, p25: 1400, p75: 2700 },
  { code: 'P0171', family: 'Mélange air/carburant', weight: 0.65, crit: false, med: 1150, p25: 780, p75: 1650 },
  { code: 'P0562', family: 'Batterie / Alternateur', weight: 0.70, crit: false, med: 1400, p25: 900, p75: 1950 },
  { code: 'C0035', family: 'Freinage / ABS (Sécurité)', weight: 1.40, crit: true, med: 1850, p25: 1300, p75: 2500 },
  { code: 'U0100', family: 'Bus CAN / Calculateur', weight: 1.35, crit: true, med: 2200, p25: 1500, p75: 3400 }
];
export const FEATURES = [
  { key: 'fault_count_30d', label: 'Défauts OBD (30j)' },
  { key: 'critical_dtc_weight', label: 'Sévérité codes DTC' },
  { key: 'km_since_service', label: 'Km depuis entretien' },
  { key: 'prior_stops_90d', label: 'Arrêts imprévus (90j)' },
  { key: 'vehicle_age_years', label: 'Âge du véhicule (ans)' },
  { key: 'duty_cycle', label: 'Intensité de tournée' }
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const sigmoid = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

export function generateSyntheticDataset(seed = 202701) {
  const rnd = mulberry32(seed);
  const nVehicles = 50;
  const nDays = 180;
  const profiles = [];

  for (let i = 0; i < nVehicles; i++) {
    const route = ROUTES[i % ROUTES.length];
    const age = 1 + Math.floor(rnd() * 8);
    const baseHealth = (rnd() - 0.5) * 1.1;
    const kmStart = 2000 + Math.floor(rnd() * 14500);
    const priorStops = Math.floor(rnd() * 3.2);
    profiles.push({
      id: `FM-${String(i + 1).padStart(3, '0')}`,
      model: MODELS[i % MODELS.length],
      route, age, baseHealth, kmStart, priorStops,
      duty: +(route.duty + (rnd() - 0.5) * 0.2).toFixed(2),
      dailyKm: 130 + Math.floor(rnd() * 190)
    });
  }

  const telemetryRows = [];
  for (let d = 1; d <= nDays; d++) {
    for (const v of profiles) {
      const km = Math.round((v.kmStart + d * v.dailyKm) % 20000);
      const faultBase = Math.max(0, 0.7 + 0.22 * v.age + 0.55 * v.baseHealth + (km > 12000 ? 0.9 : 0) + (rnd() - 0.45) * 2.2);
      const faultCount = Math.max(0, Math.round(faultBase));
      const dtcWeight = faultCount === 0 ? 0 : +Math.min(2.6, 0.35 + faultCount * (0.24 + rnd() * 0.22)).toFixed(2);
      const prior90 = Math.max(0, Math.round(v.priorStops + (d > 90 && rnd() < 0.12 ? 1 : 0)));

      const z = -6.15
        + 0.44 * faultCount
        + 0.90 * dtcWeight
        + 0.000115 * km
        + 0.48 * prior90
        + 0.14 * v.age
        + 0.55 * (v.duty - 1.0)
        + 0.65 * v.baseHealth
        + (rnd() - 0.5) * 0.85;
      const y = rnd() < sigmoid(z) ? 1 : 0;

      telemetryRows.push({
        vehicle_id: v.id,
        day: d,
        fault_count_30d: faultCount,
        critical_dtc_weight: dtcWeight,
        km_since_service: km,
        prior_stops_90d: prior90,
        vehicle_age_years: v.age,
        duty_cycle: v.duty,
        breakdown_7d: y
      });
    }
  }

  const vehicles = profiles.map((v, idx) => {
    const lastRow = telemetryRows[(nDays - 1) * nVehicles + idx];
    const stale = idx === 14 || idx === 38;
    const safetyFlag = idx === 6 || idx === 27;
    const dtcCount = safetyFlag ? 2 : (lastRow.fault_count_30d >= 3 ? 2 : (lastRow.fault_count_30d >= 1 ? 1 : 0));
    const dtcs = [];
    if (safetyFlag) {
      dtcs.push(DTC_CATALOG[idx === 6 ? 6 : 7]);
      dtcs.push(DTC_CATALOG[idx % 5]);
    } else {
      for (let k = 0; k < dtcCount; k++) dtcs.push(DTC_CATALOG[(idx + k * 3) % 6]);
    }
    const primaryDtc = dtcs[0] || DTC_CATALOG[4];
    const directCost = Math.round((v.route.direct * 0.45 + primaryDtc.med * 0.55) / 50) * 50;
    const charterCost = v.route.charter;

    return {
      id: v.id,
      model: v.model,
      route_name: v.route.name,
      direct_cost: directCost,
      charter_cost: charterCost,
      km_since_service: lastRow.km_since_service,
      fault_count_30d: lastRow.fault_count_30d,
      critical_dtc_weight: lastRow.critical_dtc_weight,
      prior_stops_90d: lastRow.prior_stops_90d,
      vehicle_age_years: lastRow.vehicle_age_years,
      duty_cycle: lastRow.duty_cycle,
      dtcs,
      primary_dtc: primaryDtc,
      safety_flag: safetyFlag ? 1 : 0,
      stale_data: stale ? 1 : 0,
      last_telemetry_hours: stale ? 96 : Math.round(1 + (idx * 7) % 14)
    };
  });

  return { telemetryRows, vehicles };
}

function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let i = 0; i < n; i++) {
    let maxRow = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[maxRow][i])) maxRow = r;
    [M[i], M[maxRow]] = [M[maxRow], M[i]];
    const pivot = M[i][i] || 1e-12;
    for (let r = i + 1; r < n; r++) {
      const f = M[r][i] / pivot;
      for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let c = i + 1; c < n; c++) sum -= M[i][c] * x[c];
    x[i] = sum / (M[i][i] || 1e-12);
  }
  return x;
}

export function trainLogRegIRLS(rows, lambda = 1.2) {
  const t0 = performance.now();
  const days = [...new Set(rows.map((r) => r.day))].sort((a, b) => a - b);
  const minDay = days[0] ?? 1;
  const maxDay = days[days.length - 1] ?? 180;
  const span = Math.max(1, maxDay - minDay + 1);
  const purgeGap = span >= 30 ? 7 : Math.max(1, Math.floor(span * 0.05));
  const trainEnd = minDay + Math.floor(span * 0.66) - 1;
  const testStart = trainEnd + purgeGap + 1;

  const train = rows.filter((r) => r.day <= trainEnd);
  const test = rows.filter((r) => r.day >= testStart);
  const purgeCount = rows.length - train.length - test.length;

  const d = FEATURES.length;
  const means = new Array(d).fill(0);
  const stds = new Array(d).fill(1);
  for (let j = 0; j < d; j++) {
    const k = FEATURES[j].key;
    means[j] = train.reduce((s, r) => s + Number(r[k]), 0) / Math.max(1, train.length);
    const vSum = train.reduce((s, r) => s + (Number(r[k]) - means[j]) ** 2, 0) / Math.max(1, train.length);
    stds[j] = Math.sqrt(vSum) || 1;
  }

  const standardize = (r) => {
    const x = [1];
    for (let j = 0; j < d; j++) x.push((Number(r[FEATURES[j].key]) - means[j]) / stds[j]);
    return x;
  };

  const Xtr = train.map(standardize);
  const ytr = train.map((r) => Number(r.breakdown_7d));
  const pDim = d + 1;
  const w = new Array(pDim).fill(0);

  for (let iter = 0; iter < 12; iter++) {
    const g = new Array(pDim).fill(0);
    const H = Array.from({ length: pDim }, () => new Array(pDim).fill(0));
    for (let i = 0; i < Xtr.length; i++) {
      const xi = Xtr[i];
      let z = 0;
      for (let j = 0; j < pDim; j++) z += w[j] * xi[j];
      const pi = sigmoid(z);
      const diff = pi - ytr[i];
      const wt = Math.max(1e-6, pi * (1 - pi));
      for (let j = 0; j < pDim; j++) {
        g[j] += diff * xi[j];
        for (let k = j; k < pDim; k++) H[j][k] += wt * xi[j] * xi[k];
      }
    }
    for (let j = 0; j < pDim; j++) {
      if (j > 0) {
        g[j] += lambda * w[j];
        H[j][j] += lambda;
      }
      for (let k = 0; k < j; k++) H[j][k] = H[k][j];
    }
    H[0][0] += 1e-6;
    const step = solveLinear(H, g);
    let maxDelta = 0;
    for (let j = 0; j < pDim; j++) {
      w[j] -= step[j];
      if (Math.abs(step[j]) > maxDelta) maxDelta = Math.abs(step[j]);
    }
    if (maxDelta < 1e-5) break;
  }

  const predictRow = (r) => {
    const x = standardize(r);
    let z = w[0];
    const contribs = [];
    for (let j = 0; j < d; j++) {
      const c = w[j + 1] * x[j + 1];
      z += c;
      contribs.push({ key: FEATURES[j].key, label: FEATURES[j].label, value: +c.toFixed(4), raw: r[FEATURES[j].key] });
    }
    return { prob: +sigmoid(z).toFixed(5), z: +z.toFixed(4), contribs };
  };

  const testPreds = test.map((r) => ({ p: predictRow(r).prob, y: Number(r.breakdown_7d), day: r.day, vehicle_id: r.vehicle_id, km_since_service: r.km_since_service }));
  const nTest = testPreds.length || 1;
  const baseRate = testPreds.reduce((s, o) => s + o.y, 0) / nTest;
  const brier = testPreds.reduce((s, o) => s + (o.p - o.y) ** 2, 0) / nTest;
  const brierBase = baseRate * (1 - baseRate);
  const logLoss = -testPreds.reduce((s, o) => {
    const pc = Math.min(1 - 1e-6, Math.max(1e-6, o.p));
    return s + (o.y * Math.log(pc) + (1 - o.y) * Math.log(1 - pc));
  }, 0) / nTest;

  const sorted = [...testPreds].sort((a, b) => b.p - a.p);
  const posTotal = Math.max(1, sorted.filter((o) => o.y === 1).length);
  const negTotal = Math.max(1, sorted.length - posTotal);
  const rocPts = [{ fpr: 0, tpr: 0 }];
  let tp = 0, fp = 0, auc = 0, prevFpr = 0, prevTpr = 0;
  const stride = Math.max(1, Math.floor(sorted.length / 60));
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].y === 1) tp++; else fp++;
    if (i % stride === 0 || i === sorted.length - 1) {
      const fpr = +(fp / negTotal).toFixed(4);
      const tpr = +(tp / posTotal).toFixed(4);
      auc += (fpr - prevFpr) * (tpr + prevTpr) / 2;
      rocPts.push({ fpr, tpr });
      prevFpr = fpr; prevTpr = tpr;
    }
  }

  const asc = [...testPreds].sort((a, b) => a.p - b.p);
  const calBins = [];
  for (let b = 0; b < 5; b++) {
    const slice = asc.slice(Math.floor((b * asc.length) / 5), Math.floor(((b + 1) * asc.length) / 5));
    if (!slice.length) continue;
    calBins.push({
      pred: +(slice.reduce((s, o) => s + o.p, 0) / slice.length).toFixed(4),
      obs: +(slice.reduce((s, o) => s + o.y, 0) / slice.length).toFixed(4),
      n: slice.length
    });
  }

  return {
    lambda,
    weights: w.map((x) => +x.toFixed(5)),
    means: means.map((x) => +x.toFixed(5)),
    stds: stds.map((x) => +x.toFixed(5)),
    totalRows: rows.length,
    trainN: train.length,
    purgeCount,
    purgeGap,
    testN: test.length,
    trainEnd,
    testStart,
    maxDay,
    trainMs: Math.round(performance.now() - t0),
    auc: +auc.toFixed(4),
    brier: +brier.toFixed(4),
    brierBase: +brierBase.toFixed(4),
    logLoss: +logLoss.toFixed(4),
    baseRate: +baseRate.toFixed(4),
    posCount: testPreds.filter((o) => o.y === 1).length,
    rocPts,
    calBins,
    importance: FEATURES.map((f, j) => ({ key: f.key, label: f.label, coef: +w[j + 1].toFixed(4) }))
      .sort((a, b) => Math.abs(b.coef) - Math.abs(a.coef)),
    predictRow,
    testPreds
  };
}

/**
 * Restore a predictor function from persisted model weights.
 */
export function buildPredictor(modelJson) {
  const { weights, means, stds } = modelJson;
  return (r) => {
    let z = weights[0];
    const contribs = [];
    for (let j = 0; j < FEATURES.length; j++) {
      const xj = (Number(r[FEATURES[j].key]) - means[j]) / (stds[j] || 1);
      const c = weights[j + 1] * xj;
      z += c;
      contribs.push({ key: FEATURES[j].key, label: FEATURES[j].label, value: +c.toFixed(4), raw: r[FEATURES[j].key] });
    }
    return { prob: +sigmoid(z).toFixed(5), z: +z.toFixed(4), contribs };
  };
}
