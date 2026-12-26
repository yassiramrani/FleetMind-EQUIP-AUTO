# FleetMind — Decision Intelligence Platform for Commercial Fleets

**EQUIP AUTO Maroc-MAT 2027 · Équipe LSIA (Tanger)**  
*Yassir Amrani · Aymane Ouchchate · Salaheddine Manaa · Yassine Janane*

FleetMind transforms predictive maintenance from a naive fault-code list into a **6:00 AM constrained dispatch & economic decision engine** for Moroccan commercial delivery fleets (20–100 vans).

Instead of asking *"which van has the highest failure probability?"*, FleetMind solves:
> *"Given limited workshop slots, a finite pool of relief vans, active DTC faults, and asymmetric route SLA penalties — which action protects the most money and prevents the most breakdowns without ever overriding safety?"*

---

## What's Inside `FleetMind-Demo.html` (100% Offline, Zero-Dependency)

Open [FleetMind-Demo.html](FleetMind-Demo.html) directly in any browser — no server or `npm install` needed.

1. **Cas 01 — The 2-Van / 1-Slot Decision Hook**
   - Instant visual proof that expected net value (`p × C × e − fee`) flips priority when a relief van removes charter/SLA penalties.
   - Live break-even sensitivity chart, safety/review guardrails, and persistent decision journal.

2. **Flotte 50 — Constrained Morning Dispatch Optimizer (`#flotte`)**
   - 50 pseudonymized Tangier–Casablanca LCVs with route criticality tiers, active OBD-II / DTC codes (`P0299`, `P0300`, `P0201`, `P0420`, `P0171`, `P0562`, `C0035`, `U0100`), and live failure probabilities from the trained ML model.
   - **Joint Slot + Relief Van Allocation** with 2-pass local swap refinement:
     - Workshop slot gain: $p_i \cdot (C_{\text{direct},i} + C_{\text{charter},i}) \cdot e - \text{fee}$
     - Relief-only gain: $p_i \cdot C_{\text{charter},i}$
     - Hard safety overrides (`C0035`, `U0100`) & stale-telemetry manual review gates sit **outside** economic trade-offs.
   - **3-Way Benchmark**: Mileage Rule vs. Risk-Only ML vs. FleetMind Joint Optimizer.
   - **Explainable Van Inspector**: Local log-odds feature contributions + comparable repair invoice distribution (P25 / Median / P75 IQR).
   - One-click **Print Morning Work Order (`Bon de travail`)** and **Export Plan CSV**.

3. **Modèle ML & Données — Live In-Browser Calibrated ML Pipeline (`#ml-lab`)**
   - Deterministic **9,000-row (50 vans × 180 days)** longitudinal telemetry dataset.
   - Real **L2-regularized Logistic Regression** solved via **Newton-Raphson / IRLS** directly in JavaScript.
   - Strict **temporal train/test split with a 7-day purge gap** (no data leakage).
   - Live **ROC-AUC**, **Brier Score** (vs. climatology baseline), **Log-Loss**, **Calibration Curve**, and **Standardized β Feature Importance**.
   - **Custom CSV Upload**: Drag/load [data/fleetmind_sample_telemetry.csv](data/fleetmind_sample_telemetry.csv) or your own Geotab/OBD-II export — automatically validates schema completeness (≥90% target), strips driver PII/GPS columns, pseudonymizes IDs, and retrains live.

4. **Pilote 8 Semaines & ROI (`#pilote`)**
   - Out-of-time **8-week shadow-mode backtest** comparing cumulative net DH saved and Precision@K across Mileage, Risk-Only, and FleetMind strategies.
   - Interactive client **break-even ROI calculator** (default 39 DH/vehicle/month, 150 DH/hour downtime → 13h base break-even).
   - **5-point Go / No-Go Pilot Readiness Gate** (completeness ≥90%, ≥20 distinct incidents, Brier improvement, positive net uplift, zero masked safety alerts).

5. **Traceability & Audit Journal (`#journal`)**
   - LocalStorage-persisted workshop decision log with **JSON / CSV export**.

---

## Verification

Run the end-to-end automated smoke test suite (Node.js 24+ built-ins + local Chrome/Edge):

```powershell
node tests/demo.test.mjs
```
