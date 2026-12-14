# HSKG 24/7 Autonomous Seismic Precursor Public Ledger (V13.0)

This repository is the **public, immutable, third-party auditable verification ledger** backing the live dashboard at:
**https://hskg-master-v5.vercel.app/seismic_watch_live**

## Why This Ledger Exists
Every 30 minutes (24/7 via GitHub Actions), [`scripts/run_observatory_cycle.mjs`](./scripts/run_observatory_cycle.mjs):
1. Pulls **100% live geophysical data** (ZERO hardcoded baseline values):
   - Live USGS 7-day M2.5+ seismicity (`2.5_week.geojson`) — Benioff strain energy, 24h vs 7d strain acceleration, energy-weighted foreshock centroid, spatial clustering compactness
   - Live NOAA SWPC 1-minute planetary geomagnetic index (`planetary_k_index_1m.json`)
2. Whenever a fault zone crosses $\gamma \ge 0.75$:
   - Seals an immutable `PrecursorAlert` (`T_hskg`, centroid coordinates, magnitude range, $\gamma_0$, SHA-256 hash)
   - **Immediately notarizes the SHA-256 digest** with:
     - **DigiCert RFC 3161 Trusted Timestamping Authority** → binary token saved in `proofs/HSKG_PROOF_<alert_id>.tsr`
     - **OpenTimestamps Bitcoin Mainnet Calendar** → commitment saved in `proofs/HSKG_PROOF_<alert_id>.ots`
   - Commits the forecast and binary proofs publicly to GitHub **before** any target earthquake occurs.
3. Automatically cross-validates incoming real **USGS $M \ge 4.5$ earthquakes** (`T_usgs > max(T_hskg, T_digicert)`, window $\le 72\text{h}$, distance $\le 150\text{ km}$):
   - **Hits** → recorded in `ledger/observatory_ledger.json` under `verified_hits` with exact negative lead time (`ΔT < 0`)
   - **Misses (>72h)** → honestly recorded under `expired_forecasts` so Hit Rate / Precision is 100% transparent.

## Independent Verification (OpenSSL)
Any auditor can verify any `.tsr` file in `proofs/` offline:
```bash
openssl ts -reply -in proofs/HSKG_PROOF_<alert_id>.tsr -text
```
The DigiCert-signed `Time stamp:` and `Message data:` (SHA-256 of `proof_canonical_payload`) cannot be forged or backdated by HSKG.
