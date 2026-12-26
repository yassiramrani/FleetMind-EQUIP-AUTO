# FleetMind Platform v2.0 (Full-Stack & Hardened)

**EQUIP AUTO Maroc-MAT 2027 · Équipe LSIA (Tanger)**

Production-style full-stack revamp of FleetMind using:
- **Frontend**: React 18 + TypeScript + Vite (`frontend/`)
- **Backend API**: Node.js 24 native HTTP + SQLite (`node:sqlite`) + `node:crypto` (`backend/`)
- **Offline fallback**: Original single-file demo kept intact at `../FleetMind-Demo.html`

## Security Architecture
- **Authentication**: Per-user random-salt `scrypt` password hashing + HMAC-SHA256 signed `HttpOnly; SameSite=Strict` session cookies verified with `crypto.timingSafeEqual`.
- **RBAC**:
  - `workshop_lead` (`atelier@fleetmind.ma` / `Atelier2027!`) — Optimize fleet, safety/review overrides, export plan CSV.
  - `ops_manager` (`exploitation@fleetmind.ma` / `Ops2027!`) — Optimize, retrain ML model, export audit CSV.
  - `admin` (`admin@fleetmind.ma` / `Admin2027!`) — Full access including secure CSV ingestion.
- **Data Privacy (Morocco Law 09-08 / CNDP)**: CSV ingestion strips driver/email/phone/GPS columns automatically and pseudonymizes vehicle IDs with HMAC-SHA256.
- **Hardening**: Strict CSP & security headers, parameterized SQLite queries, sliding-window rate limiting, 2 MB upload cap, CWE-1236 CSV formula-injection neutralization, and a **tamper-evident SHA-256 hash-chained audit log** with live integrity verification.

## Quick Start

```powershell
cd fleetmind-app
npm.cmd run test:backend
npm.cmd run build:frontend
npm.cmd start
```

Open `http://127.0.0.1:8787` in your browser.
