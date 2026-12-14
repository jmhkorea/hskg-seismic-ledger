#!/usr/bin/env node
/**
 * HSKG 24/7 Autonomous Geophysical Precursor Observatory Worker (V13.2 — 16 Zones · Asia/Korea M≥3.0 · Shallow Hazard)
 *
 * ZERO hardcoded static γ values! Computes real-time crustal/ionospheric coherence γ from:
 *   1) Live USGS 7-day M2.5+ seismicity (150 km local hotspot Benioff strain, 24h/7d acceleration, swarm clustering, focal depth)
 *   2) Live NOAA SWPC 1-minute planetary geomagnetic index (Kp)
 *
 * V13.2 Scientific Rigor, Regional Calibration & Anti-Cherry-Picking Guarantees:
 *   - 16 Monitored Tectonic Zones:
 *       * 12 Ring-of-Fire & Mediterranean subduction/transform belts (Target: M >= 5.0, depth 0–150 km)
 *       * 3 Eurasian Continental Collision/Intraplate belts (China Gansu–Sichuan–Yunnan, Himalaya–Tibet, Iran Zagros; Target: M >= 5.0, depth 0–150 km)
 *       * 1 Korean Peninsula Intraplate Zone (FZ-KR-PENINSULA; Custom Target: M >= 3.0, crustal depth 0–50 km, strainRefLog = 3.10)
 *   - Shallow Crustal Hazard Telemetry: Flags hotspots with focal depth <= 35 km (is_shallow_crustal)
 *   - Target Criteria Sealed Inside DigiCert SHA-256 Pre-Image (V2): Per-zone target>=M and depth range cryptographically fixed
 *   - Persistence Guard: Auto-notarization triggers ONLY when γ >= 0.80 is sustained across >= 2 consecutive cycles (zero human intervention)
 *   - Exhaustive 3-Way Accounting:
 *       1) verified_hits      (ΔT < 0, DigiCert TSA < T_usgs, dist <= 150 km, window <= 72h, meets zone target M & depth)
 *       2) expired_forecasts  (72h elapsed with NO matching target event -> False Alarm)
 *       3) missed_events      (Real USGS target quake inside monitored 16 zones after zone activation without active precursor -> False Negative)
 *   - Full Academic KPIs: Precision, Recall, Median Lead Time, Molchan Diagram (τ, ν, exact binomial p-value), Go/No-Go Prevention Gate
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const LEDGER_DIR = path.join(ROOT_DIR, 'ledger');
const PROOFS_DIR = path.join(ROOT_DIR, 'proofs');
const LEDGER_PATH = path.join(LEDGER_DIR, 'observatory_ledger.json');

// V13.2 Strict Scientific, Regional & Go/No-Go Thresholds
const WATCH_THRESHOLD = 0.75;
const AUTO_ISSUE_THRESHOLD = 0.80;           // Persistence-guarded zero-human auto-notarization threshold
const PERSISTENCE_REQUIRED_CYCLES = 2;       // Must sustain γ >= 0.80 across 2 consecutive cycles (~30m+)
const MATCH_RADIUS_KM = 150;
const MATCH_WINDOW_HOURS = 72;
const MATCH_WINDOW_MS = MATCH_WINDOW_HOURS * 3600 * 1000;
const TARGET_MIN_MAG = 5.0;                  // Global default: significant hazardous earthquakes (M >= 5.0)
const TARGET_MAX_DEPTH_KM = 150;             // Global default: crustal / shallow-to-intermediate depth (0–150 km)
const KOREA_TARGET_MIN_MAG = 3.0;            // Korea intraplate target: felt crustal quakes (M >= 3.0)
const KOREA_TARGET_MAX_DEPTH_KM = 50;        // Korea intraplate crustal depth (0–50 km)
const SHALLOW_DEPTH_KM = 35;                 // High-damage shallow crustal hazard threshold (<= 35 km)
const DEFAULT_STRAIN_REF_LOG = 4.25;         // Default log10 Benioff strain saturation reference for subduction arcs
const GO_NO_GO_MIN_SAMPLES = 30;
const KST_OFFSET_MS = 9 * 3600 * 1000;

const TECTONIC_ZONES = [
    {
        zone_id: 'FZ-KR-PENINSULA',
        name: 'Korea - Korean Peninsula & East/South Sea Faults',
        defaultLat: 36.20, defaultLng: 128.00,
        box: { minLat: 33.0, maxLat: 39.0, minLng: 124.0, maxLng: 131.5 },
        // Exclude northern Kyushu (Fukuoka/Kumamoto/Oita) so Kyushu remains strictly in FZ-JP-NANKAI (M>=5.0)
        excludeBox: { minLat: 33.0, maxLat: 34.2, minLng: 129.5, maxLng: 131.5 },
        targetMinMag: KOREA_TARGET_MIN_MAG,
        targetMaxDepthKm: KOREA_TARGET_MAX_DEPTH_KM,
        isIntraplate: true,
        strainRefLog: 3.10
    },
    {
        zone_id: 'FZ-CN-GANSU-SICHUAN',
        name: 'China - Gansu, Sichuan & Yunnan Intracontinental Belt',
        defaultLat: 33.50, defaultLng: 103.50,
        box: { minLat: 22.0, maxLat: 40.5, minLng: 96.0, maxLng: 108.5 },
        targetMinMag: TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        isIntraplate: true,
        strainRefLog: 3.85
    },
    {
        zone_id: 'FZ-AS-HIMALAYA',
        name: 'Himalaya, Tibet & Hindu Kush Collision Belt',
        defaultLat: 30.50, defaultLng: 82.00,
        box: { minLat: 25.0, maxLat: 39.0, minLng: 67.0, maxLng: 96.0 },
        targetMinMag: TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        isIntraplate: false,
        strainRefLog: 4.10
    },
    {
        zone_id: 'FZ-IR-ZAGROS',
        name: 'Iran - Zagros & Alborz Continental Thrust Belt',
        defaultLat: 32.50, defaultLng: 52.50,
        box: { minLat: 25.0, maxLat: 40.0, minLng: 45.0, maxLng: 62.0 },
        targetMinMag: TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        isIntraplate: true,
        strainRefLog: 3.85
    },
    {
        zone_id: 'FZ-JP-TOHOKU',
        name: 'Japan - Tohoku & Japan Trench Arc',
        defaultLat: 38.20, defaultLng: 142.50,
        box: { minLat: 35.0, maxLat: 45.0, minLng: 139.5, maxLng: 146.5 }
    },
    {
        zone_id: 'FZ-JP-NANKAI',
        name: 'Japan - Nankai Trough & Ryukyu Arc',
        defaultLat: 32.00, defaultLng: 133.50,
        box: { minLat: 26.0, maxLat: 35.0, minLng: 127.0, maxLng: 139.5 }
    },
    {
        zone_id: 'FZ-TW-LVF',
        name: 'Taiwan - Longitudinal Valley & Ryukyu Junction',
        defaultLat: 23.80, defaultLng: 121.50,
        box: { minLat: 21.0, maxLat: 26.0, minLng: 119.0, maxLng: 123.5 }
    },
    {
        zone_id: 'FZ-PH-TRENCH',
        name: 'Philippines - Philippine Trench & Mindanao Arc',
        defaultLat: 11.50, defaultLng: 125.50,
        box: { minLat: 4.5, maxLat: 20.5, minLng: 118.5, maxLng: 128.5 }
    },
    {
        zone_id: 'FZ-ID-SUNDA',
        name: 'Indonesia - Sunda Arc & Banda Sea Subduction',
        defaultLat: -6.10, defaultLng: 105.40,
        box: { minLat: -11.5, maxLat: 6.0, minLng: 94.0, maxLng: 134.0 }
    },
    {
        zone_id: 'FZ-NZ-KERMADEC',
        name: 'New Zealand - Tonga & Kermadec Subduction Trench',
        defaultLat: -26.00, defaultLng: -176.50,
        box: { minLat: -45.0, maxLat: -14.0, minLng: 166.0, maxLng: -171.0 }
    },
    {
        zone_id: 'FZ-CL-ATACAMA',
        name: 'Chile & Peru - Atacama Subduction Trench',
        defaultLat: -28.00, defaultLng: -71.20,
        box: { minLat: -44.0, maxLat: -8.0, minLng: -78.0, maxLng: -67.0 }
    },
    {
        zone_id: 'FZ-CO-ANDES',
        name: 'Central America & Northern Andes Arc',
        defaultLat: 9.00, defaultLng: -83.50,
        box: { minLat: 0.0, maxLat: 18.0, minLng: -95.0, maxLng: -70.0 }
    },
    {
        zone_id: 'FZ-TR-EAF',
        name: 'Turkey & East Mediterranean Fault Zone',
        defaultLat: 39.00, defaultLng: 34.00,
        box: { minLat: 34.0, maxLat: 42.5, minLng: 22.0, maxLng: 45.0 }
    },
    {
        zone_id: 'FZ-US-ALASKA',
        name: 'Alaska - Aleutian Subduction Trench',
        defaultLat: 56.50, defaultLng: -155.00,
        box: { minLat: 50.0, maxLat: 66.0, minLng: 170.0, maxLng: -135.0 }
    },
    {
        zone_id: 'FZ-US-SAF',
        name: 'California & Baja - San Andreas Fault System',
        defaultLat: 34.50, defaultLng: -117.50,
        box: { minLat: 30.0, maxLat: 42.0, minLng: -126.0, maxLng: -113.0 }
    },
    {
        zone_id: 'FZ-PG-MELANESIA',
        name: 'Papua New Guinea & Solomon Islands Arc',
        defaultLat: -6.00, defaultLng: 151.00,
        box: { minLat: -12.0, maxLat: 0.0, minLng: 135.0, maxLng: 165.0 }
    }
];

function pad2(n) {
    return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

function formatKST(ms, includeDate = true) {
    if (ms === null || ms === undefined || Number.isNaN(Number(ms))) return '—';
    const d = new Date(Number(ms) + KST_OFFSET_MS);
    const yyyy = d.getUTCFullYear();
    const mm = pad2(d.getUTCMonth() + 1);
    const dd = pad2(d.getUTCDate());
    const hh = pad2(d.getUTCHours());
    const mi = pad2(d.getUTCMinutes());
    const ss = pad2(d.getUTCSeconds());
    return includeDate ? `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss} KST` : `${hh}:${mi} KST`;
}

function formatLeadTime(deltaMs) {
    const totalSec = Math.round(Math.abs(deltaMs) / 1000);
    const hours = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const mins = pad2(Math.floor((totalSec % 3600) / 60));
    const secs = pad2(totalSec % 60);
    if (deltaMs < 0) return `-${hours}h ${mins}m ${secs}s EARLY`;
    if (deltaMs === 0) return 'ΔT = 00h 00m 00s (POST-EVENT SYNC)';
    return `+${hours}h ${mins}m ${secs}s LATE`;
}

function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371.0088;
    const toRad = d => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return Number((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}

function isPointInBox(lat, lng, box) {
    if (lat < box.minLat || lat > box.maxLat) return false;
    if (box.minLng <= box.maxLng) return lng >= box.minLng && lng <= box.maxLng;
    return lng >= box.minLng || lng <= box.maxLng;
}

function isPointInZone(lat, lng, zone) {
    if (!isPointInBox(lat, lng, zone.box)) return false;
    if (zone.excludeBox && isPointInBox(lat, lng, zone.excludeBox)) return false;
    return true;
}

function findContainingZone(lat, lng) {
    return TECTONIC_ZONES.find(z => isPointInZone(lat, lng, z)) || null;
}

function weightedCentroid(events, fallbackLat, fallbackLng) {
    if (!events.length) return { lat: fallbackLat, lng: fallbackLng };
    let sumW = 0;
    let sumLat = 0;
    let sumCos = 0;
    let sumSin = 0;
    for (const e of events) {
        const w = Math.pow(10, 0.75 * Math.max(1.0, e.mag));
        sumW += w;
        sumLat += e.lat * w;
        const rad = (e.lng * Math.PI) / 180;
        sumCos += Math.cos(rad) * w;
        sumSin += Math.sin(rad) * w;
    }
    const lat = Number((sumLat / sumW).toFixed(4));
    const lng = Number(((Math.atan2(sumSin, sumCos) * 180) / Math.PI).toFixed(4));
    return { lat, lng };
}

/**
 * Exact one-sided Binomial upper tail p-value for Molchan Diagram significance:
 *   P(X >= k | n, p = tau) = sum_{i=k}^n C(n, i) * tau^i * (1 - tau)^(n - i)
 * Computed in log-space for numerical stability across arbitrary sample sizes.
 */
function logFactorial(n) {
    let s = 0;
    for (let i = 2; i <= n; i++) s += Math.log(i);
    return s;
}

function molchanBinomialPValue(hits, totalTargetQuakes, tau) {
    if (totalTargetQuakes <= 0) return null;
    if (hits <= 0) return 1.0;
    if (tau <= 0) return 0.0;
    if (tau >= 1) return 1.0;

    const logNFact = logFactorial(totalTargetQuakes);
    let pSum = 0;
    for (let i = hits; i <= totalTargetQuakes; i++) {
        const logComb = logNFact - logFactorial(i) - logFactorial(totalTargetQuakes - i);
        const logTerm = logComb + i * Math.log(tau) + (totalTargetQuakes - i) * Math.log(1 - tau);
        pSum += Math.exp(logTerm);
    }
    return Number(Math.min(1, Math.max(0, pSum)).toFixed(6));
}

function computeMedian(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const med = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    return Number(med.toFixed(2));
}

/**
 * REAL LIVE GEOPHYSICAL COHERENCE ENGINE (Zero Hardcoded Baseline!)
 * Uses a 150 km sliding spatial hotspot kernel over live USGS 7-day micro-seismicity
 * + live NOAA SWPC planetary Kp geomagnetic index.
 */
function evaluateZoneLiveCoherence(zone, allWeekEvents, kpValue, nowMs) {
    const dayMs = 24 * 3600 * 1000;
    const targetMinMag = zone.targetMinMag ?? TARGET_MIN_MAG;
    const targetMaxDepthKm = zone.targetMaxDepthKm ?? TARGET_MAX_DEPTH_KM;
    const strainRefLog = zone.strainRefLog ?? DEFAULT_STRAIN_REF_LOG;
    const zoneEvents7d = allWeekEvents.filter(e => isPointInZone(e.lat, e.lng, zone));
    const zoneEvents24h = zoneEvents7d.filter(e => (nowMs - e.time) <= dayMs);

    const benioff = evts => evts.reduce((acc, e) => acc + Math.pow(10, 0.75 * Math.max(0, e.mag)), 0);
    const maxMag7d = zoneEvents7d.length ? Math.max(...zoneEvents7d.map(e => e.mag)) : 0;
    const maxMag24h = zoneEvents24h.length ? Math.max(...zoneEvents24h.map(e => e.mag)) : 0;

    let bestPocket = [];
    let bestPocketScore = -1;
    let bestCenter = { lat: zone.defaultLat, lng: zone.defaultLng };
    let bestPlaceHint = zone.name;

    for (const seed of zoneEvents7d) {
        const pocket = zoneEvents7d.filter(e => haversineKm(seed.lat, seed.lng, e.lat, e.lng) <= MATCH_RADIUS_KM);
        const pocket24h = pocket.filter(e => (nowMs - e.time) <= dayMs);
        const pStrain = benioff(pocket);
        const pScore = Math.log10(1 + pStrain) + pocket24h.length * 0.45 + pocket.length * 0.12;
        if (pScore > bestPocketScore) {
            bestPocketScore = pScore;
            bestPocket = pocket;
            bestCenter = weightedCentroid(pocket, seed.lat, seed.lng);
            bestPlaceHint = seed.place;
        }
    }

    const pocket24h = bestPocket.filter(e => (nowMs - e.time) <= dayMs);
    const pocketStrain7d = benioff(bestPocket);
    const pocketStrain24h = benioff(pocket24h);
    const pocketMaxMag = bestPocket.length ? Math.max(...bestPocket.map(e => e.mag)) : 0;

    const pocketDepths = bestPocket.map(e => e.depth_km).filter(d => Number.isFinite(d) && d >= 0);
    const minDepthKm = pocketDepths.length ? Number(Math.min(...pocketDepths).toFixed(1)) : null;
    const isShallowCrustal = minDepthKm !== null && minDepthKm <= SHALLOW_DEPTH_KM;

    const strainScore = pocketStrain7d > 0 ? Math.min(1, Math.log10(1 + pocketStrain7d) / strainRefLog) : 0;
    const avgDailyPocketStrain = pocketStrain7d / 7;
    const accelRatio = avgDailyPocketStrain > 0 ? (pocketStrain24h / avgDailyPocketStrain) : 0;
    const accelScore = Math.min(1, (accelRatio / 2.2) * 0.55 + Math.min(1, pocket24h.length / 4) * 0.45);

    let clusterScore = 0;
    let meanSpreadKm = null;
    if (bestPocket.length >= 2) {
        const dists = bestPocket.map(e => haversineKm(bestCenter.lat, bestCenter.lng, e.lat, e.lng));
        meanSpreadKm = Number((dists.reduce((a, b) => a + b, 0) / dists.length).toFixed(1));
        const tightness = Math.max(0, 1 - meanSpreadKm / MATCH_RADIUS_KM);
        const density = Math.min(1, bestPocket.length / 6);
        clusterScore = Number((0.45 * tightness + 0.55 * density).toFixed(3));
    } else if (bestPocket.length === 1) {
        clusterScore = 0.20;
        meanSpreadKm = 0;
    }

    const kpScore = Math.min(1, Math.max(0, kpValue) / 7.5);
    const rawGamma = 0.06 + 0.36 * strainScore + 0.28 * accelScore + 0.22 * clusterScore + 0.08 * kpScore;
    const gamma = Number(Math.min(0.99, Math.max(0.05, rawGamma)).toFixed(2));

    const estMin = Number(Math.max(targetMinMag, Math.min(6.4, pocketMaxMag >= (targetMinMag - 0.5) ? pocketMaxMag + 0.2 : targetMinMag)).toFixed(1));
    const estMax = Number(Math.min(7.5, estMin + (targetMinMag <= 3.5 ? 1.2 : 0.9)).toFixed(1));

    return {
        zone_id: zone.zone_id,
        name: zone.name,
        hotspot_label: bestPlaceHint,
        gamma,
        centroid_lat: bestCenter.lat,
        centroid_lng: bestCenter.lng,
        target_min_mag: targetMinMag,
        target_max_depth_km: targetMaxDepthKm,
        is_intraplate: Boolean(zone.isIntraplate),
        strain_ref_log: strainRefLog,
        est_mag_min: estMin,
        est_mag_max: estMax,
        telemetry: {
            events_7d: zoneEvents7d.length,
            events_24h: zoneEvents24h.length,
            hotspot_events_7d: bestPocket.length,
            hotspot_events_24h: pocket24h.length,
            max_mag_7d: Number(maxMag7d.toFixed(1)),
            max_mag_24h: Number(maxMag24h.toFixed(1)),
            hotspot_max_mag: Number(pocketMaxMag.toFixed(1)),
            min_depth_km: minDepthKm,
            is_shallow_crustal: isShallowCrustal,
            benioff_strain_24h: Number(pocketStrain24h.toFixed(1)),
            benioff_strain_7d: Number(pocketStrain7d.toFixed(1)),
            strain_accel_ratio: Number(accelRatio.toFixed(2)),
            mean_cluster_spread_km: meanSpreadKm,
            noaa_kp_index: Number(kpValue.toFixed(2)),
            components: {
                strain: Number(strainScore.toFixed(3)),
                accel: Number(accelScore.toFixed(3)),
                cluster: Number(clusterScore.toFixed(3)),
                kp: Number(kpScore.toFixed(3))
            }
        }
    };
}

// =========================================================================
// CRYPTOGRAPHIC SHA-256 (V2 PRE-IMAGE WITH TARGET MAG & DEPTH) + DIGICERT + BTC OTS
// =========================================================================
function buildCanonicalPayloadV2(alert) {
    return `HSKG-4D-STC-PROOF-V2|${alert.alert_id}|${alert.fault_zone}|${alert.precursor_detected_at}|${Number(alert.predicted_lat).toFixed(4)},${Number(alert.predicted_lng).toFixed(4)}|R<=${alert.predicted_radius_km}km|target>=M${Number(alert.target_min_mag).toFixed(1)}|depth=0-${alert.target_max_depth_km}km|est=M${Number(alert.est_mag_min).toFixed(1)}-${Number(alert.est_mag_max).toFixed(1)}|gamma=${Number(alert.initial_gamma).toFixed(4)}`;
}

function sha256Hex(str) {
    return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function buildRfc3161Request(digestHex) {
    const hashBytes = Buffer.from(digestHex, 'hex');
    const algId = Buffer.from('300d06096086480165030402010500', 'hex');
    const octetHash = Buffer.concat([Buffer.from([0x04, 0x20]), hashBytes]);
    const msgImprintBody = Buffer.concat([algId, octetHash]);
    const msgImprint = Buffer.concat([Buffer.from([0x30, msgImprintBody.length]), msgImprintBody]);
    const reqBody = Buffer.concat([Buffer.from([0x02, 0x01, 0x01]), msgImprint, Buffer.from([0x01, 0x01, 0xff])]);
    return Buffer.concat([Buffer.from([0x30, reqBody.length]), reqBody]);
}

function parseRfc3161Time(tsrBuf) {
    const hexHead = tsrBuf.subarray(0, 16).toString('hex');
    const isGranted = tsrBuf.length > 100 && tsrBuf[0] === 0x30 && hexHead.includes('3003020100');
    const candidates = [];
    for (let i = 0; i < tsrBuf.length - 17; i++) {
        if (tsrBuf[i] === 0x18) {
            const len = tsrBuf[i + 1];
            if (len >= 15 && len <= 23 && i + 2 + len <= tsrBuf.length) {
                const s = tsrBuf.subarray(i + 2, i + 2 + len).toString('ascii');
                const m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d+))?Z$/);
                if (m) {
                    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
                    const ms = Date.parse(iso);
                    if (!Number.isNaN(ms)) candidates.push({ iso, ms });
                }
            }
        }
    }
    let utcIso = null;
    let utcMs = null;
    if (candidates.length > 0) {
        const now = Date.now();
        candidates.sort((a, b) => Math.abs(a.ms - now) - Math.abs(b.ms - now));
        utcIso = candidates[0].iso;
        utcMs = candidates[0].ms;
    }
    return { isGranted, utcIso, utcMs };
}

async function notarizeExternally(alertId, digestHex) {
    fs.mkdirSync(PROOFS_DIR, { recursive: true });
    const tsq = buildRfc3161Request(digestHex);
    let digicert = { status: 'UNAVAILABLE' };

    for (const provider of [
        { name: 'DigiCert RFC 3161 TSA', url: 'http://timestamp.digicert.com' },
        { name: 'Sectigo RFC 3161 TSA', url: 'http://timestamp.sectigo.com' }
    ]) {
        try {
            const r = await fetch(provider.url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/timestamp-query' },
                body: tsq
            });
            if (!r.ok) continue;
            const buf = Buffer.from(await r.arrayBuffer());
            const parsed = parseRfc3161Time(buf);
            if (!parsed.isGranted) continue;
            const tsrFilename = `HSKG_PROOF_${alertId}.tsr`;
            fs.writeFileSync(path.join(PROOFS_DIR, tsrFilename), buf);
            digicert = {
                status: 'GRANTED',
                tsa_provider: provider.name,
                tsa_utc_iso: parsed.utcIso,
                tsa_utc_ms: parsed.utcMs,
                tsa_kst: parsed.utcMs ? formatKST(parsed.utcMs) : null,
                tsr_bytes: buf.length,
                tsr_sha256: crypto.createHash('sha256').update(buf).digest('hex'),
                tsr_file: `proofs/${tsrFilename}`
            };
            break;
        } catch (err) {
            console.warn(`TSA fallback (${provider.name}):`, err.message);
        }
    }

    let ots = { status: 'UNAVAILABLE' };
    const hashBytes = Buffer.from(digestHex, 'hex');
    for (const cal of ['https://a.pool.opentimestamps.org', 'https://b.pool.opentimestamps.org']) {
        try {
            const r = await fetch(`${cal}/digest`, {
                method: 'POST',
                headers: {
                    'Accept': 'application/vnd.opentimestamps.v1',
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: hashBytes
            });
            if (!r.ok) continue;
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length < 16) continue;
            const otsFilename = `HSKG_PROOF_${alertId}.ots`;
            fs.writeFileSync(path.join(PROOFS_DIR, otsFilename), buf);
            ots = {
                status: 'ANCHORED_BTC_CALENDAR',
                calendar: cal,
                ots_bytes: buf.length,
                ots_sha256: crypto.createHash('sha256').update(buf).digest('hex'),
                ots_file: `proofs/${otsFilename}`
            };
            break;
        } catch (err) {
            console.warn(`OTS fallback (${cal}):`, err.message);
        }
    }

    return {
        sha256_hex: digestHex,
        notarized_at_utc: new Date().toISOString(),
        digicert_rfc3161: digicert,
        opentimestamps_btc: ots
    };
}

// =========================================================================
// LEDGER LOAD / MIGRATION & MAIN 24/7 OBSERVATORY CYCLE (V13.2)
// =========================================================================
function loadLedger(nowMs) {
    let ledger = null;
    if (fs.existsSync(LEDGER_PATH)) {
        ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    } else {
        ledger = {
            created_at_utc: new Date(nowMs).toISOString(),
            active_precursors: [],
            verified_hits: [],
            expired_forecasts: [],
            missed_events: [],
            pending_persistence: {},
            recent_unmatched_m45_sync: []
        };
    }

    // Upgrade schema cleanly to V13.2 without losing existing notarized records
    ledger.schema = 'HSKG_LIVE_OBSERVATORY_LEDGER_V13_2';
    ledger.repository = 'https://github.com/jmhkorea/hskg-seismic-ledger';
    ledger.target_spec = {
        monitored_zones_count: TECTONIC_ZONES.length,
        min_magnitude: TARGET_MIN_MAG,
        max_depth_km: TARGET_MAX_DEPTH_KM,
        global_min_mag: TARGET_MIN_MAG,
        global_max_depth_km: TARGET_MAX_DEPTH_KM,
        korea_min_mag: KOREA_TARGET_MIN_MAG,
        korea_max_depth_km: KOREA_TARGET_MAX_DEPTH_KM,
        shallow_hazard_depth_km: SHALLOW_DEPTH_KM,
        match_radius_km: MATCH_RADIUS_KM,
        match_window_hours: MATCH_WINDOW_HOURS,
        auto_issue_gamma: AUTO_ISSUE_THRESHOLD,
        persistence_required_cycles: PERSISTENCE_REQUIRED_CYCLES
    };
    ledger.methodology = 'Real-time USGS 7d 150km hotspot Benioff strain acceleration + NOAA Kp coupling across 16 global & Eurasian/Korean tectonic zones (ZERO hardcoded γ). Zero-human auto-notarization after γ>=0.80 sustained >=2 cycles. Targets sealed in DigiCert SHA-256 pre-image: Global M>=5.0 (0-150km), Korea M>=3.0 (0-50km), with shallow crustal hazard flag (<=35km). Tracks Hits, Expired(72h), Missed(in-zone), Precision, Recall, Median Lead Time & Molchan p-value.';

    if (!Array.isArray(ledger.active_precursors)) ledger.active_precursors = [];
    if (!Array.isArray(ledger.verified_hits)) ledger.verified_hits = [];
    if (!Array.isArray(ledger.expired_forecasts)) ledger.expired_forecasts = [];
    if (!Array.isArray(ledger.missed_events)) ledger.missed_events = [];
    if (!ledger.pending_persistence || typeof ledger.pending_persistence !== 'object') ledger.pending_persistence = {};
    if (!ledger.zone_monitoring_started_at || typeof ledger.zone_monitoring_started_at !== 'object') {
        ledger.zone_monitoring_started_at = {};
    }
    const observatoryStartMs = Date.parse(ledger.created_at_utc) || nowMs;
    const prevZoneIds = new Set((ledger.fault_zone_status || []).map(z => z.zone_id));
    for (const z of TECTONIC_ZONES) {
        if (!ledger.zone_monitoring_started_at[z.zone_id]) {
            // Existing V13.0/V13.1 zones started at observatory creation; newly added V13.2 zones start at activation time nowMs
            ledger.zone_monitoring_started_at[z.zone_id] = prevZoneIds.has(z.zone_id) ? observatoryStartMs : nowMs;
        }
    }
    if (!ledger.molchan_stats || typeof ledger.molchan_stats !== 'object') {
        ledger.molchan_stats = {
            cycles_completed: 0,
            total_zone_cycles: 0,
            alarmed_zone_cycles: 0,
            tau_alarm_fraction: 0,
            nu_miss_rate: null,
            binomial_p_value: null
        };
    }
    return ledger;
}

async function runCycle() {
    const nowMs = Date.now();
    console.log(`[HSKG Observatory V13.2] Starting live cycle (${TECTONIC_ZONES.length} zones) at ${formatKST(nowMs)}...`);

    const [usgsRes, noaaRes] = await Promise.all([
        fetch('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson'),
        fetch('https://services.swpc.noaa.gov/json/planetary_k_index_1m.json')
    ]);

    if (!usgsRes.ok) throw new Error(`USGS fetch failed: HTTP ${usgsRes.status}`);
    const usgsData = await usgsRes.json();

    let kpValue = 2.0;
    let kpTimestamp = null;
    if (noaaRes.ok) {
        const noaaArr = await noaaRes.json();
        const latest = Array.isArray(noaaArr) && noaaArr.length ? noaaArr[noaaArr.length - 1] : null;
        if (latest) {
            kpValue = Number(latest.estimated_kp ?? latest.kp_index ?? 2.0);
            kpTimestamp = latest.time_tag || null;
        }
    }

    const weekEvents = (usgsData.features || []).map(f => ({
        id: String(f.id),
        place: String(f.properties.place || 'Unknown'),
        mag: Number((f.properties.mag || 0).toFixed(1)),
        lat: Number(f.geometry.coordinates[1].toFixed(4)),
        lng: Number(f.geometry.coordinates[0].toFixed(4)),
        depth_km: f.geometry.coordinates[2] !== undefined ? Number(f.geometry.coordinates[2].toFixed(1)) : 0,
        time: Number(f.properties.time)
    }));

    const ledger = loadLedger(nowMs);
    const prevZoneMap = new Map((ledger.fault_zone_status || []).map(z => [z.zone_id, z]));

    // 1. Evaluate all 16 tectonic zones from 100% REAL LIVE DATA
    const evaluatedZones = TECTONIC_ZONES.map(z => {
        const res = evaluateZoneLiveCoherence(z, weekEvents, kpValue, nowMs);
        const prev = prevZoneMap.get(z.zone_id);
        let thresholdCrossedAt = prev ? prev.threshold_crossed_at : null;
        if (res.gamma >= AUTO_ISSUE_THRESHOLD && thresholdCrossedAt === null) {
            thresholdCrossedAt = nowMs;
        } else if (res.gamma < WATCH_THRESHOLD) {
            thresholdCrossedAt = null;
        }
        return {
            ...res,
            threshold_crossed_at: thresholdCrossedAt,
            since_label: thresholdCrossedAt ? `Since ${formatKST(thresholdCrossedAt, false)}` : null,
            since_full_kst: thresholdCrossedAt ? formatKST(thresholdCrossedAt, true) : null
        };
    }).sort((a, b) => b.gamma - a.gamma);

    ledger.fault_zone_status = evaluatedZones;
    ledger.live_noaa_kp = { kp: Number(kpValue.toFixed(2)), time_tag_utc: kpTimestamp };
    ledger.usgs_7d_event_count = weekEvents.length;

    // 2. CROSS-VALIDATE existing active precursors against real TARGET earthquakes (per-precursor target M & depth)
    const chronologicalEvents = [...weekEvents].sort((a, b) => a.time - b.time);

    const matchedEventIds = new Set(ledger.verified_hits.map(h => h.official_event_id));
    const missedEventIds = new Set(ledger.missed_events.map(m => m.official_event_id));
    const remainingActive = [];

    for (const precursor of ledger.active_precursors) {
        const tHskg = Number(precursor.precursor_detected_at);
        const tNotarized = precursor.notarization?.digicert_rfc3161?.tsa_utc_ms ?? tHskg;
        const strictCausalFloor = Math.max(tHskg, tNotarized);
        const reqMinMag = Number(precursor.target_min_mag ?? TARGET_MIN_MAG);
        const reqMaxDepth = Number(precursor.target_max_depth_km ?? TARGET_MAX_DEPTH_KM);

        let bestEvent = null;
        let bestDist = Infinity;

        for (const evt of chronologicalEvents) {
            if (matchedEventIds.has(evt.id)) continue;
            if (evt.mag < reqMinMag || evt.depth_km < 0 || evt.depth_km > reqMaxDepth) continue;
            if (evt.time <= strictCausalFloor) continue; // STRICT causality: strictly AFTER DigiCert TSA!
            if (evt.time - tHskg > MATCH_WINDOW_MS) continue;
            const d = haversineKm(precursor.predicted_lat, precursor.predicted_lng, evt.lat, evt.lng);
            if (d <= MATCH_RADIUS_KM && d < bestDist) {
                bestDist = d;
                bestEvent = evt;
            }
        }

        if (bestEvent) {
            const deltaMs = tHskg - bestEvent.time;
            const hit = {
                verification_id: `VER-${precursor.alert_id}-${bestEvent.id}`,
                verification_status: 'VERIFIED_EARLY',
                is_verified_precursor_hit: true,
                scenario_tag: 'LIVE',
                alert_id: precursor.alert_id,
                zone_id: precursor.zone_id,
                fault_zone: precursor.fault_zone,
                precursor_detected_at: tHskg,
                precursor_detected_kst: precursor.precursor_detected_kst,
                predicted_lat: precursor.predicted_lat,
                predicted_lng: precursor.predicted_lng,
                target_min_mag: reqMinMag,
                target_max_depth_km: reqMaxDepth,
                est_magnitude: precursor.est_magnitude,
                initial_gamma: precursor.initial_gamma,
                hskg_proof_hash: precursor.hskg_proof_hash,
                proof_hash_short: `0x${precursor.hskg_proof_hash.slice(0, 8)}…${precursor.hskg_proof_hash.slice(-6)}`,
                proof_canonical_payload: precursor.proof_canonical_payload,
                proof_hash_verified: sha256Hex(precursor.proof_canonical_payload) === precursor.hskg_proof_hash,
                notarization: precursor.notarization,
                official_event_id: bestEvent.id,
                official_source: `USGS LIVE (M≥${reqMinMag.toFixed(1)}, 0–${reqMaxDepth}km)`,
                official_place: bestEvent.place,
                official_lat: bestEvent.lat,
                official_lng: bestEvent.lng,
                official_mag: bestEvent.mag,
                official_depth_km: bestEvent.depth_km,
                is_shallow_crustal: bestEvent.depth_km <= SHALLOW_DEPTH_KM,
                official_event_time: bestEvent.time,
                official_event_kst: formatKST(bestEvent.time),
                lead_time_ms: deltaMs,
                lead_time_badge: formatLeadTime(deltaMs),
                spatial_error_km: bestDist,
                verified_at_utc: new Date(nowMs).toISOString()
            };
            ledger.verified_hits.unshift(hit);
            matchedEventIds.add(bestEvent.id);
            console.log(`🎯 REAL LIVE VERIFIED HIT: ${bestEvent.place} (M${bestEvent.mag}, ${bestEvent.depth_km}km) | Lead: ${hit.lead_time_badge} | ΔDist: ${bestDist} km`);
        } else if (nowMs - tHskg > MATCH_WINDOW_MS) {
            ledger.expired_forecasts.unshift({
                ...precursor,
                status: 'EXPIRED_72H',
                expired_reason: `No real USGS M>=${reqMinMag.toFixed(1)} (depth 0-${reqMaxDepth}km) within ${MATCH_RADIUS_KM}km over 72h`,
                expired_at_utc: new Date(nowMs).toISOString(),
                expired_at_kst: formatKST(nowMs)
            });
            console.log(`⌛ EXPIRED / NO-HIT (72h closed): ${precursor.alert_id} (${precursor.fault_zone})`);
        } else {
            const liveZone = evaluatedZones.find(z => z.zone_id === precursor.zone_id);
            remainingActive.push({
                ...precursor,
                current_gamma: liveZone ? liveZone.gamma : precursor.current_gamma,
                latest_telemetry: liveZone ? liveZone.telemetry : precursor.latest_telemetry
            });
        }
    }
    ledger.active_precursors = remainingActive;

    // 3. RECORD MISSED TARGET EARTHQUAKES (False Negatives inside 16 monitored zones AFTER each zone's activation)
    for (const evt of chronologicalEvents) {
        if (matchedEventIds.has(evt.id) || missedEventIds.has(evt.id)) continue;

        const zone = findContainingZone(evt.lat, evt.lng);
        if (!zone) continue; // Outside our 16 monitored tectonic belts

        const zoneMinMag = zone.targetMinMag ?? TARGET_MIN_MAG;
        const zoneMaxDepth = zone.targetMaxDepthKm ?? TARGET_MAX_DEPTH_KM;
        if (evt.mag < zoneMinMag || evt.depth_km < 0 || evt.depth_km > zoneMaxDepth) continue;

        const zoneStartMs = Number(ledger.zone_monitoring_started_at[zone.zone_id] || nowMs);
        if (evt.time <= zoneStartMs) continue; // Only score events occurring AFTER monitoring of this zone started

        const missedRec = {
            missed_id: `MISS-${evt.id}`,
            status: 'MISSED_NO_PRECURSOR',
            zone_id: zone.zone_id,
            fault_zone: zone.name,
            target_min_mag: zoneMinMag,
            target_max_depth_km: zoneMaxDepth,
            official_event_id: evt.id,
            official_source: `USGS LIVE (M≥${zoneMinMag.toFixed(1)}, 0–${zoneMaxDepth}km)`,
            official_place: evt.place,
            official_lat: evt.lat,
            official_lng: evt.lng,
            official_mag: evt.mag,
            official_depth_km: evt.depth_km,
            is_shallow_crustal: evt.depth_km <= SHALLOW_DEPTH_KM,
            official_event_time: evt.time,
            official_event_kst: formatKST(evt.time),
            recorded_at_utc: new Date(nowMs).toISOString()
        };
        ledger.missed_events.unshift(missedRec);
        missedEventIds.add(evt.id);
        console.log(`❌ MISSED TARGET QUAKE (In-Zone False Negative): ${evt.place} (M${evt.mag}, ${evt.depth_km}km) in ${zone.name}`);
    }

    // 4. PERSISTENCE-GUARDED ZERO-HUMAN AUTO-NOTARIZATION (γ >= 0.80 sustained >= 2 cycles)
    const nextPending = {};
    for (const z of evaluatedZones) {
        const alreadyActive = ledger.active_precursors.some(a => a.zone_id === z.zone_id);
        if (alreadyActive) continue;

        if (z.gamma >= AUTO_ISSUE_THRESHOLD) {
            const prevPend = ledger.pending_persistence[z.zone_id];
            const sustainedCycles = prevPend ? (prevPend.sustained_cycles + 1) : 1;

            if (sustainedCycles >= PERSISTENCE_REQUIRED_CYCLES) {
                const alertId = `HSKG-OBS-${z.zone_id}-${nowMs}`;
                const zoneMinMag = z.target_min_mag ?? TARGET_MIN_MAG;
                const zoneMaxDepth = z.target_max_depth_km ?? TARGET_MAX_DEPTH_KM;
                const shallowTag = z.telemetry.is_shallow_crustal ? ` · SHALLOW ${z.telemetry.min_depth_km}km` : '';
                const baseAlert = {
                    alert_id: alertId,
                    zone_id: z.zone_id,
                    fault_zone: z.name,
                    target_label: `Hotspot near ${z.hotspot_label} (${z.telemetry.hotspot_events_7d} eq/7d · ${z.telemetry.hotspot_events_24h} eq/24h · Max M${z.telemetry.hotspot_max_mag}${shallowTag})`,
                    status: 'PRECURSOR_ISSUED',
                    stream: 'ACTIVE_PRECURSOR_STREAM',
                    scenario_tag: 'LIVE',
                    trigger_mode: 'AUTO_PERSISTENCE_GUARDED',
                    sustained_cycles: sustainedCycles,
                    precursor_detected_at: nowMs,
                    precursor_detected_kst: formatKST(nowMs),
                    predicted_lat: z.centroid_lat,
                    predicted_lng: z.centroid_lng,
                    predicted_radius_km: MATCH_RADIUS_KM,
                    target_min_mag: zoneMinMag,
                    target_max_depth_km: zoneMaxDepth,
                    is_intraplate: Boolean(z.is_intraplate),
                    is_shallow_crustal: Boolean(z.telemetry.is_shallow_crustal),
                    min_depth_km: z.telemetry.min_depth_km,
                    est_mag_min: z.est_mag_min,
                    est_mag_max: z.est_mag_max,
                    est_magnitude: `M ${z.est_mag_min.toFixed(1)}–${z.est_mag_max.toFixed(1)} (Target ≥ M${zoneMinMag.toFixed(1)}, 0–${zoneMaxDepth}km)`,
                    initial_gamma: z.gamma,
                    current_gamma: z.gamma,
                    lead_window_hours: MATCH_WINDOW_HOURS,
                    initial_telemetry: z.telemetry,
                    latest_telemetry: z.telemetry
                };

                const canonicalPayload = buildCanonicalPayloadV2(baseAlert);
                const digestHex = sha256Hex(canonicalPayload);
                console.log(`🚨 AUTO-ISSUED (Sustained ${sustainedCycles} cycles): ${z.name} (γ=${z.gamma}, Target ≥ M${zoneMinMag.toFixed(1)}, 0-${zoneMaxDepth}km) -> Notarizing...`);
                const notarization = await notarizeExternally(alertId, digestHex);

                ledger.active_precursors.unshift({
                    ...baseAlert,
                    hskg_proof_hash: digestHex,
                    proof_hash_short: `0x${digestHex.slice(0, 8)}…${digestHex.slice(-6)}`,
                    proof_canonical_payload: canonicalPayload,
                    notarization
                });
                console.log(`   🏛️ DigiCert TSA: ${notarization.digicert_rfc3161.status} (${notarization.digicert_rfc3161.tsa_kst || '—'}) | OTS: ${notarization.opentimestamps_btc.status}`);
            } else {
                nextPending[z.zone_id] = {
                    zone_id: z.zone_id,
                    name: z.name,
                    target_min_mag: z.target_min_mag ?? TARGET_MIN_MAG,
                    target_max_depth_km: z.target_max_depth_km ?? TARGET_MAX_DEPTH_KM,
                    first_crossed_at: prevPend ? prevPend.first_crossed_at : nowMs,
                    first_crossed_kst: prevPend ? prevPend.first_crossed_kst : formatKST(nowMs),
                    sustained_cycles: sustainedCycles,
                    required_cycles: PERSISTENCE_REQUIRED_CYCLES,
                    last_gamma: z.gamma,
                    centroid_lat: z.centroid_lat,
                    centroid_lng: z.centroid_lng,
                    is_shallow_crustal: Boolean(z.telemetry.is_shallow_crustal),
                    min_depth_km: z.telemetry.min_depth_km
                };
                console.log(`⏳ PERSISTENCE PENDING (${sustainedCycles}/${PERSISTENCE_REQUIRED_CYCLES}): ${z.name} (γ=${z.gamma})`);
            }
        }
    }
    ledger.pending_persistence = nextPending;

    // 5. Recent unmatched USGS events (Global M >= 4.5 + Korea M >= 3.0 isolated post-event sync feed)
    ledger.recent_unmatched_m45_sync = weekEvents
        .filter(e => {
            if (matchedEventIds.has(e.id)) return false;
            if (e.mag >= 4.5) return true;
            const z = findContainingZone(e.lat, e.lng);
            return Boolean(z && z.zone_id === 'FZ-KR-PENINSULA' && e.mag >= KOREA_TARGET_MIN_MAG);
        })
        .sort((a, b) => b.time - a.time)
        .slice(0, 25)
        .map(e => ({
            official_event_id: e.id,
            official_source: 'USGS LIVE',
            official_place: e.place,
            official_lat: e.lat,
            official_lng: e.lng,
            official_mag: e.mag,
            official_depth_km: e.depth_km,
            is_shallow_crustal: e.depth_km <= SHALLOW_DEPTH_KM,
            official_event_time: e.time,
            official_event_kst: formatKST(e.time),
            lead_time_ms: 0,
            verification_status: 'POST_EVENT_SYNC'
        }));

    // 6. UPDATE MOLCHAN DIAGRAM & GO/NO-GO PREVENTION GATE SCORECARD
    const hitsCount = ledger.verified_hits.length;
    const expCount = ledger.expired_forecasts.length;
    const missedCount = ledger.missed_events.length;
    const resolvedForecasts = hitsCount + expCount;
    const totalInZoneTargets = hitsCount + missedCount;

    // Accumulate space-time alarm fraction τ across 16 monitored zones
    const activeZonesThisCycle = new Set(ledger.active_precursors.map(a => a.zone_id)).size;
    ledger.molchan_stats.cycles_completed += 1;
    ledger.molchan_stats.total_zone_cycles += TECTONIC_ZONES.length;
    ledger.molchan_stats.alarmed_zone_cycles += activeZonesThisCycle;

    const tau = ledger.molchan_stats.total_zone_cycles > 0
        ? Number((ledger.molchan_stats.alarmed_zone_cycles / ledger.molchan_stats.total_zone_cycles).toFixed(4))
        : 0;
    const nu = totalInZoneTargets > 0
        ? Number((missedCount / totalInZoneTargets).toFixed(4))
        : null;
    const pValue = totalInZoneTargets > 0
        ? molchanBinomialPValue(hitsCount, totalInZoneTargets, tau)
        : null;

    ledger.molchan_stats.tau_alarm_fraction = tau;
    ledger.molchan_stats.nu_miss_rate = nu;
    ledger.molchan_stats.binomial_p_value = pValue;

    const leadHoursList = ledger.verified_hits.map(h => Math.abs(h.lead_time_ms) / 3600000);
    const avgLeadHours = leadHoursList.length > 0
        ? Number((leadHoursList.reduce((a, b) => a + b, 0) / leadHoursList.length).toFixed(2))
        : null;
    const medianLeadHours = computeMedian(leadHoursList);

    const precisionPct = resolvedForecasts > 0 ? Number(((hitsCount / resolvedForecasts) * 100).toFixed(1)) : null;
    const recallPct = totalInZoneTargets > 0 ? Number(((hitsCount / totalInZoneTargets) * 100).toFixed(1)) : null;

    const precisionPass = resolvedForecasts >= GO_NO_GO_MIN_SAMPLES && precisionPct !== null && precisionPct >= 70.0;
    const recallPass = totalInZoneTargets >= 10 && recallPct !== null && recallPct >= 60.0;
    const leadTimePass = hitsCount >= 5 && medianLeadHours !== null && medianLeadHours >= 6.0 && medianLeadHours <= 48.0;
    const molchanPass = totalInZoneTargets >= 10 && pValue !== null && pValue < 0.01;

    ledger.scorecard = {
        total_issued: ledger.active_precursors.length + resolvedForecasts,
        active_count: ledger.active_precursors.length,
        pending_persistence_count: Object.keys(ledger.pending_persistence).length,
        verified_hits_count: hitsCount,
        expired_count: expCount,
        missed_count: missedCount,
        resolved_forecasts_count: resolvedForecasts,
        total_in_zone_targets_count: totalInZoneTargets,
        precision_pct: precisionPct,
        resolved_hit_rate_pct: precisionPct,
        recall_pct: recallPct,
        avg_lead_time_hours: avgLeadHours,
        median_lead_time_hours: medianLeadHours
    };

    ledger.go_no_go_gates = {
        min_sample_target: GO_NO_GO_MIN_SAMPLES,
        resolved_samples: resolvedForecasts,
        precision_gate: { target: '≥ 70% (N ≥ 30)', current: precisionPct, pass: precisionPass },
        recall_gate: { target: '≥ 60% (Global M≥5.0 / KR M≥3.0)', current: recallPct, pass: recallPass },
        lead_time_gate: { target: 'Median 6–48h', current: medianLeadHours, pass: leadTimePass },
        molchan_gate: { target: 'p < 0.01 vs Random', tau, nu, p_value: pValue, pass: molchanPass },
        overall_status: (precisionPass && recallPass && leadTimePass && molchanPass)
            ? 'PREVENTION_READY_GO'
            : 'OBSERVATION_ACCUMULATING'
    };

    ledger.last_cycle_utc = new Date(nowMs).toISOString();
    ledger.last_cycle_kst = formatKST(nowMs);

    fs.mkdirSync(LEDGER_DIR, { recursive: true });
    fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2) + '\n', 'utf8');

    console.log('\n=== V13.2 OBSERVATORY CYCLE COMPLETE ===');
    console.log(`Target Spec: ${TECTONIC_ZONES.length} Zones | Global M>=${TARGET_MIN_MAG.toFixed(1)} (0–${TARGET_MAX_DEPTH_KM}km) | Korea M>=${KOREA_TARGET_MIN_MAG.toFixed(1)} (0–${KOREA_TARGET_MAX_DEPTH_KM}km) | Shallow <=${SHALLOW_DEPTH_KM}km`);
    console.log(`Scorecard: Active=${ledger.scorecard.active_count} | Pending=${ledger.scorecard.pending_persistence_count} | Hits=${hitsCount} | Expired=${expCount} | Missed=${missedCount}`);
    console.log(`Molchan: τ=${tau} | ν=${nu ?? '—'} | p=${pValue ?? '—'} | Gate=${ledger.go_no_go_gates.overall_status}`);
}

runCycle().catch(err => {
    console.error('Observatory cycle failed:', err);
    process.exit(1);
});
