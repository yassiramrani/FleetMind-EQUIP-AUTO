/**
 * FleetMind Constrained Joint Slot + Relief Van Pool Optimizer
 * + 8-Week Out-of-Time Shadow-Mode Backtest
 */

export function optimizeFleet(vans, { slots = 4, relief = 3, eff = 0.6, fee = 200 } = {}) {
  const sCap = Math.max(0, Math.min(20, Math.floor(Number(slots) || 0)));
  const rCap = Math.max(0, Math.min(25, Math.floor(Number(relief) || 0)));
  const eVal = Math.max(0, Math.min(1, Number(eff)));
  const fVal = Math.max(0, Number(fee));

  const items = vans.map((v) => {
    const isSafety = Boolean(v.safety_flag);
    const isReview = !isSafety && Boolean(v.stale_data);
    const totalLoss = v.direct_cost + v.charter_cost;
    const gainSlotNoRelief = v.risk * totalLoss * eVal - fVal;
    const gainReliefOnly = v.risk * v.charter_cost;
    return {
      ...v,
      total_loss: totalLoss,
      is_safety: isSafety,
      is_review: isReview,
      gain_slot: Math.round(gainSlotNoRelief),
      gain_relief: Math.round(gainReliefOnly),
      action: isSafety ? 'safety' : (isReview ? 'review' : 'wait'),
      realized_gain: 0
    };
  });

  const eligible = items.filter((it) => !it.is_safety && !it.is_review);
  let slotsLeft = sCap;
  let reliefLeft = rCap;

  // Step A: Greedy marginal benefit assignment over {slot, relief}
  while (slotsLeft > 0 || reliefLeft > 0) {
    let best = null;
    for (const it of eligible) {
      if (it.action !== 'wait') continue;
      if (slotsLeft > 0 && it.gain_slot > 0) {
        if (!best || it.gain_slot > best.gain) best = { it, next: 'slot', gain: it.gain_slot };
      }
      if (reliefLeft > 0 && it.gain_relief > 0) {
        if (!best || it.gain_relief > best.gain) best = { it, next: 'relief', gain: it.gain_relief };
      }
    }
    if (!best) break;
    best.it.action = best.next;
    best.it.realized_gain = best.gain;
    if (best.next === 'slot') slotsLeft--; else reliefLeft--;
  }

  // Step B: 2-pass local swap refinement (strictly conserves slot & relief counts)
  for (let pass = 0; pass < 2; pass++) {
    let improved = false;
    const slotItems = eligible.filter((it) => it.action === 'slot');
    const reliefItems = eligible.filter((it) => it.action === 'relief');
    for (const s of slotItems) {
      for (const r of reliefItems) {
        if (s.action !== 'slot' || r.action !== 'relief') continue;
        const curSum = s.gain_slot + r.gain_relief;
        const altSum = r.gain_slot + s.gain_relief;
        if (altSum > curSum + 1) {
          s.action = 'relief'; s.realized_gain = s.gain_relief;
          r.action = 'slot'; r.realized_gain = r.gain_slot;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  const totalGain = items.reduce((s, it) => s + it.realized_gain, 0);
  const prevented = +items.filter((it) => it.action === 'slot').reduce((s, it) => s + it.risk * eVal, 0).toFixed(2);

  // Baseline 1: Mileage Rule
  const kmTop = [...eligible].sort((a, b) => b.km_since_service - a.km_since_service).slice(0, sCap);
  const kmGain = kmTop.reduce((s, it) => s + it.gain_slot, 0);
  const kmPrev = +kmTop.reduce((s, it) => s + it.risk * eVal, 0).toFixed(2);

  // Baseline 2: Risk-Only Rule
  const riskTop = [...eligible].sort((a, b) => b.risk - a.risk).slice(0, sCap);
  const riskGain = riskTop.reduce((s, it) => s + it.gain_slot, 0);
  const riskPrev = +riskTop.reduce((s, it) => s + it.risk * eVal, 0).toFixed(2);

  const rank = { safety: 0, review: 1, slot: 2, relief: 3, wait: 4 };
  items.sort((a, b) => rank[a.action] - rank[b.action] || b.realized_gain - a.realized_gain || b.gain_slot - a.gain_slot);

  return {
    params: { slots: sCap, relief: rCap, eff: eVal, fee: fVal },
    summary: {
      total_gain: totalGain,
      uplift_vs_km: totalGain - kmGain,
      uplift_vs_risk: totalGain - riskGain,
      prevented,
      km_gain: kmGain,
      km_prev: kmPrev,
      risk_gain: riskGain,
      risk_prev: riskPrev,
      slot_used: items.filter((it) => it.action === 'slot').length,
      relief_used: items.filter((it) => it.action === 'relief').length,
      safety_count: items.filter((it) => it.is_safety).length,
      review_count: items.filter((it) => it.is_review).length
    },
    items
  };
}

export function computeBacktest(testPreds, vehicles, { slots = 4, eff = 0.6, fee = 200 } = {}) {
  const days = [...new Set(testPreds.map((o) => o.day))].sort((a, b) => a - b);
  const weekSize = Math.max(1, Math.floor(days.length / 8));
  const lossByVeh = new Map(vehicles.map((v) => [v.id, v.direct_cost + v.charter_cost]));

  const weeks = [];
  let cumFM = 0, cumRisk = 0, cumKm = 0;

  for (let w = 0; w < 8; w++) {
    const dLo = days[Math.min(days.length - 1, w * weekSize)];
    const dHi = days[Math.min(days.length - 1, w === 7 ? days.length - 1 : (w + 1) * weekSize - 1)];
    const slice = testPreds.filter((o) => o.day >= dLo && o.day <= dHi);
    if (!slice.length) continue;

    const byVeh = new Map();
    for (const o of slice) {
      const cur = byVeh.get(o.vehicle_id);
      if (!cur || o.p > cur.p) {
        byVeh.set(o.vehicle_id, {
          id: o.vehicle_id,
          p: o.p,
          y: Math.max(cur ? cur.y : 0, o.y),
          km: o.km_since_service
        });
      }
    }
    const vehArr = [...byVeh.values()].map((x) => {
      const loss = lossByVeh.get(x.id) ?? 4800;
      return { ...x, loss, ev: x.p * loss * eff - fee };
    });
    const incidents = vehArr.filter((x) => x.y === 1).length;

    const pickFM = [...vehArr].sort((a, b) => b.ev - a.ev).slice(0, slots);
    const pickRisk = [...vehArr].sort((a, b) => b.p - a.p).slice(0, slots);
    const pickKm = [...vehArr].sort((a, b) => b.km - a.km).slice(0, slots);

    const gFM = Math.round(pickFM.reduce((s, x) => s + (x.y === 1 ? x.loss * eff - fee : -fee), 0));
    const gRisk = Math.round(pickRisk.reduce((s, x) => s + (x.y === 1 ? x.loss * eff - fee : -fee), 0));
    const gKm = Math.round(pickKm.reduce((s, x) => s + (x.y === 1 ? x.loss * eff - fee : -fee), 0));
    const prFM = +(pickFM.filter((x) => x.y === 1).length / Math.max(1, pickFM.length)).toFixed(4);
    const prKm = +(pickKm.filter((x) => x.y === 1).length / Math.max(1, pickKm.length)).toFixed(4);

    cumFM += gFM; cumRisk += gRisk; cumKm += gKm;
    weeks.push({
      week: `S${w + 1}`,
      phase: w < 2 ? 'S1–S2 Audit' : (w < 6 ? 'S3–S6 Parallèle' : 'S7–S8 Bilan'),
      incidents,
      pr_fm: prFM,
      pr_km: prKm,
      gain_fm: gFM,
      gain_km: gKm,
      cum_fm: cumFM,
      cum_risk: cumRisk,
      cum_km: cumKm
    });
  }

  return { weeks, cum_fm: cumFM, cum_risk: cumRisk, cum_km: cumKm };
}
