#!/usr/bin/env node
/**
 * HSKG 24/7 Autonomous Geophysical Precursor Observatory Worker (V13.0)
 *
 * ZERO hardcoded static γ values! Computes real-time crustal/ionospheric coherence γ from:
 *   1) Live USGS 7-day M2.5+ seismicity (Benioff strain, 24h/7d strain acceleration, swarm spatial clustering)
 *   2) Live NOAA SWPC 1-minute planetary geomagnetic index (Kp)
 *
 * Whenever a tectonic zone crosses γ >= 0.75:
 *   - Issues an immutable PrecursorAlert anchored to the real energy-weighted foreshock centroid
 *   - Immediately notarizes its SHA-256 digest via:
 *       a) DigiCert RFC 3161 Trusted Timestamping Authority (.tsr saved to proofs/)
 *       b) OpenTimestamps Bitcoin Mainnet Calendar (.ots saved to proofs/)
 *   - Persists to ledger/observatory_ledger.json (committed publicly by GitHub Actions every 30 min)
 *
 * Cross-validates real incoming USGS M4.5+ earthquakes against previously notarized active precursors:
 *   - Strict causality: T_hskg < T_usgs (and DigiCert TSA < T_usgs when present)
 *   - Window: <= 72 hours, Spatial radius: <= 150 km
 *   - Honestly records EXPIRED_72H forecasts so Hit Rate / Precision is 100% transparent & auditable.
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

const PRECURSOR_ISSUE_THRESHOLD = 0.75;
const CRITICAL_THRESHOLD = 0.80;
const MATCH_RADIUS_KM = 150;
const MATCH_WINDOW_HOURS = 72;
const MATCH_WINDOW_MS = MATCH_WINDOW_HOURS * 3600 * 1000;
const TARGET_MIN_MAG = 4.5; // Only real significant earthquakes (M >= 4.5) count as verified hits
const KST_OFFSET_MS = 9 * 3600 * 1000;

const TECTONIC_ZONES = [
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

/**
 * Antimeridian-safe circular mean longitude weighted by Benioff strain energy
 */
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
 * REAL LIVE GEOPHYSICAL COHERENCE ENGINE (Zero Hardcoded Baseline!)
 * Uses a 150 km sliding spatial hotspot kernel over live USGS 7-day micro-seismicity
 * + live NOAA SWPC planetary Kp geomagnetic index to locate the highest-strain local
 * foreshock pocket inside each tectonic belt.
 */
function evaluateZoneLiveCoherence(zone, allWeekEvents, kpValue, nowMs) {
    const dayMs = 24 * 3600 * 1000;
    const zoneEvents7d = allWeekEvents.filter(e => isPointInBox(e.lat, e.lng, zone.box));
    const zoneEvents24h = zoneEvents7d.filter(e => (nowMs - e.time) <= dayMs);

    const benioff = evts => evts.reduce((acc, e) => acc + Math.pow(10, 0.75 * Math.max(0, e.mag)), 0);
    const strain7d = benioff(zoneEvents7d);
    const strain24h = benioff(zoneEvents24h);
    const maxMag7d = zoneEvents7d.length ? Math.max(...zoneEvents7d.map(e => e.mag)) : 0;
    const maxMag24h = zoneEvents24h.length ? Math.max(...zoneEvents24h.map(e => e.mag)) : 0;

    // Locate the peak 150 km local hotspot pocket inside the tectonic zone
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

    // 1. Local 150 km Benioff strain intensity (log10 normalized; active M5.0+ swarm ~ 4.0)
    const strainScore = pocketStrain7d > 0 ? Math.min(1, Math.log10(1 + pocketStrain7d) / 4.25) : 0;

    // 2. Strain acceleration & 24h swarm burst inside the local 150 km pocket
    const avgDailyPocketStrain = pocketStrain7d / 7;
    const accelRatio = avgDailyPocketStrain > 0 ? (pocketStrain24h / avgDailyPocketStrain) : 0;
    const accelScore = Math.min(1, (accelRatio / 2.2) * 0.55 + Math.min(1, pocket24h.length / 4) * 0.45);

    // 3. Spatial swarm concentration (how densely events pack within <= 150 km)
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

    // 4. Live NOAA geomagnetic / ionospheric perturbation factor (Kp 0..9)
    const kpScore = Math.min(1, Math.max(0, kpValue) / 7.5);

    // Composite HSKG 4D Live Geophysical Coherence γ ∈ [0.05, 0.99]
    const rawGamma = 0.06 + 0.36 * strainScore + 0.28 * accelScore + 0.22 * clusterScore + 0.08 * kpScore;
    const gamma = Number(Math.min(0.99, Math.max(0.05, rawGamma)).toFixed(2));

    // Estimate target magnitude range from local hotspot seismicity (minimum M4.5 target class)
    const estMin = Number(Math.max(4.5, Math.min(6.2, pocketMaxMag >= 4.0 ? pocketMaxMag + 0.2 : 4.5)).toFixed(1));
    const estMax = Number(Math.min(7.5, estMin + 0.9).toFixed(1));

    return {
        zone_id: zone.zone_id,
        name: zone.name,
        hotspot_label: bestPlaceHint,
        gamma,
        centroid_lat: bestCenter.lat,
        centroid_lng: bestCenter.lng,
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
// CRYPTOGRAPHIC SHA-256 + REAL DIGICERT RFC 3161 + OPENTIMESTAMPS BITCOIN
// =========================================================================
function buildCanonicalPayload(alert) {
    return `HSKG-4D-STC-PROOF-V1|${alert.alert_id}|${alert.fault_zone}|${alert.precursor_detected_at}|${Number(alert.predicted_lat).toFixed(4)},${Number(alert.predicted_lng).toFixed(4)}|M${Number(alert.est_mag_min).toFixed(1)}-${Number(alert.est_mag_max).toFixed(1)}|gamma=${Number(alert.initial_gamma).toFixed(4)}`;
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
// LEDGER LOAD / SAVE & MAIN 24/7 OBSERVATORY CYCLE
// =========================================================================
function loadLedger() {
    if (fs.existsSync(LEDGER_PATH)) {
        return JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    }
    return {
        schema: 'HSKG_LIVE_OBSERVATORY_LEDGER_V13',
        repository: 'https://github.com/jmhkorea/hskg-seismic-ledger',
        methodology: 'Real-time USGS 7d Benioff strain acceleration + swarm clustering + NOAA SWPC Kp geomagnetic coupling (ZERO hardcoded baseline γ). Target match criteria: real USGS M>=4.5 within <=150km & <=72h strictly AFTER DigiCert RFC 3161 notarized T_hskg.',
        created_at_utc: new Date().toISOString(),
        last_cycle_utc: null,
        last_cycle_kst: null,
        live_noaa_kp: null,
        usgs_7d_event_count: 0,
        scorecard: {
            total_issued: 0,
            active_count: 0,
            verified_hits_count: 0,
            expired_count: 0,
            resolved_hit_rate_pct: null,
            avg_lead_time_hours: null
        },
        fault_zone_status: [],
        active_precursors: [],
        verified_hits: [],
        expired_forecasts: [],
        recent_unmatched_m45_sync: []
    };
}

async function runCycle() {
    const nowMs = Date.now();
    console.log(`[HSKG Observatory V13] Starting live cycle at ${formatKST(nowMs)}...`);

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
        depth_km: f.geometry.coordinates[2] !== undefined ? Number(f.geometry.coordinates[2].toFixed(1)) : null,
        time: Number(f.properties.time)
    }));

    const ledger = loadLedger();
    const prevZoneMap = new Map((ledger.fault_zone_status || []).map(z => [z.zone_id, z]));

    // 1. Evaluate all 12 tectonic zones from 100% REAL LIVE DATA
    const evaluatedZones = TECTONIC_ZONES.map(z => {
        const res = evaluateZoneLiveCoherence(z, weekEvents, kpValue, nowMs);
        const prev = prevZoneMap.get(z.zone_id);
        let thresholdCrossedAt = prev ? prev.threshold_crossed_at : null;
        if (res.gamma >= CRITICAL_THRESHOLD && thresholdCrossedAt === null) {
            thresholdCrossedAt = nowMs;
        } else if (res.gamma < PRECURSOR_ISSUE_THRESHOLD) {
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

    // 2. CROSS-VALIDATE existing active precursors against real USGS M >= 4.5 earthquakes FIRST
    const m45Events = weekEvents
        .filter(e => e.mag >= TARGET_MIN_MAG)
        .sort((a, b) => a.time - b.time);

    const matchedEventIds = new Set(ledger.verified_hits.map(h => h.official_event_id));
    const remainingActive = [];

    for (const precursor of ledger.active_precursors) {
        // Causality anchor: use DigiCert TSA time if granted (strictest proof!), else precursor_detected_at
        const tHskg = Number(precursor.precursor_detected_at);
        const tNotarized = precursor.notarization?.digicert_rfc3161?.tsa_utc_ms ?? tHskg;
        const strictCausalFloor = Math.max(tHskg, tNotarized);

        let bestEvent = null;
        let bestDist = Infinity;

        for (const evt of m45Events) {
            if (matchedEventIds.has(evt.id)) continue;
            if (evt.time <= strictCausalFloor) continue; // MUST occur strictly AFTER notarization!
            if (evt.time - tHskg > MATCH_WINDOW_MS) continue;
            const d = haversineKm(precursor.predicted_lat, precursor.predicted_lng, evt.lat, evt.lng);
            if (d <= MATCH_RADIUS_KM && d < bestDist) {
                bestDist = d;
                bestEvent = evt;
            }
        }

        if (bestEvent) {
            const deltaMs = tHskg - bestEvent.time; // Strictly negative!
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
                est_magnitude: precursor.est_magnitude,
                initial_gamma: precursor.initial_gamma,
                hskg_proof_hash: precursor.hskg_proof_hash,
                proof_hash_short: `0x${precursor.hskg_proof_hash.slice(0, 8)}…${precursor.hskg_proof_hash.slice(-6)}`,
                proof_canonical_payload: precursor.proof_canonical_payload,
                proof_hash_verified: sha256Hex(precursor.proof_canonical_payload) === precursor.hskg_proof_hash,
                notarization: precursor.notarization,
                official_event_id: bestEvent.id,
                official_source: 'USGS LIVE (M≥4.5)',
                official_place: bestEvent.place,
                official_lat: bestEvent.lat,
                official_lng: bestEvent.lng,
                official_mag: bestEvent.mag,
                official_depth_km: bestEvent.depth_km,
                official_event_time: bestEvent.time,
                official_event_kst: formatKST(bestEvent.time),
                lead_time_ms: deltaMs,
                lead_time_badge: formatLeadTime(deltaMs),
                spatial_error_km: bestDist,
                verified_at_utc: new Date(nowMs).toISOString()
            };
            ledger.verified_hits.unshift(hit);
            matchedEventIds.add(bestEvent.id);
            console.log(`🎯 REAL LIVE VERIFIED HIT: ${bestEvent.place} (M${bestEvent.mag}) | Lead Time: ${hit.lead_time_badge} | ΔDist: ${bestDist} km`);
        } else if (nowMs - tHskg > MATCH_WINDOW_MS) {
            ledger.expired_forecasts.unshift({
                ...precursor,
                status: 'EXPIRED_72H',
                expired_at_utc: new Date(nowMs).toISOString(),
                expired_at_kst: formatKST(nowMs)
            });
            console.log(`⌛ EXPIRED (72h window closed without M≥4.5 match): ${precursor.alert_id} (${precursor.fault_zone})`);
        } else {
            // Update live current_gamma telemetry WITHOUT touching immutable provenance
            const liveZone = evaluatedZones.find(z => z.zone_id === precursor.zone_id);
            remainingActive.push({
                ...precursor,
                current_gamma: liveZone ? liveZone.gamma : precursor.current_gamma,
                latest_telemetry: liveZone ? liveZone.telemetry : precursor.latest_telemetry
            });
        }
    }
    ledger.active_precursors = remainingActive;

    // 3. ISSUE & AUTO-NOTARIZE NEW REAL PRECURSORS for any zone crossing γ >= 0.75 without an active alert
    for (const z of evaluatedZones) {
        if (z.gamma < PRECURSOR_ISSUE_THRESHOLD) continue;
        const alreadyActive = ledger.active_precursors.some(a => a.zone_id === z.zone_id);
        if (alreadyActive) continue;

        const alertId = `HSKG-OBS-${z.zone_id}-${nowMs}`;
        const baseAlert = {
            alert_id: alertId,
            zone_id: z.zone_id,
            fault_zone: z.name,
            target_label: `Hotspot near ${z.hotspot_label} (${z.telemetry.hotspot_events_7d} eq/7d · ${z.telemetry.hotspot_events_24h} eq/24h · Max M${z.telemetry.hotspot_max_mag})`,
            status: 'PRECURSOR_ISSUED',
            stream: 'ACTIVE_PRECURSOR_STREAM',
            scenario_tag: 'LIVE',
            precursor_detected_at: nowMs,
            precursor_detected_kst: formatKST(nowMs),
            predicted_lat: z.centroid_lat,
            predicted_lng: z.centroid_lng,
            predicted_radius_km: MATCH_RADIUS_KM,
            est_mag_min: z.est_mag_min,
            est_mag_max: z.est_mag_max,
            est_magnitude: `M ${z.est_mag_min.toFixed(1)}–${z.est_mag_max.toFixed(1)}`,
            initial_gamma: z.gamma,
            current_gamma: z.gamma,
            lead_window_hours: MATCH_WINDOW_HOURS,
            initial_telemetry: z.telemetry,
            latest_telemetry: z.telemetry
        };

        const canonicalPayload = buildCanonicalPayload(baseAlert);
        const digestHex = sha256Hex(canonicalPayload);
        console.log(`🚨 NEW LIVE PRECURSOR ISSUED: ${z.name} (γ=${z.gamma}, centroid=[${z.centroid_lat}, ${z.centroid_lng}]) -> Notarizing with DigiCert + Bitcoin OTS...`);
        const notarization = await notarizeExternally(alertId, digestHex);

        ledger.active_precursors.unshift({
            ...baseAlert,
            hskg_proof_hash: digestHex,
            proof_hash_short: `0x${digestHex.slice(0, 8)}…${digestHex.slice(-6)}`,
            proof_canonical_payload: canonicalPayload,
            notarization
        });
        ledger.scorecard.total_issued += 1;
        console.log(`   🏛️ DigiCert TSA: ${notarization.digicert_rfc3161.status} (${notarization.digicert_rfc3161.tsa_kst || '—'}) | OTS: ${notarization.opentimestamps_btc.status}`);
    }

    // 4. Record recent unmatched M >= 4.5 USGS events in isolated post-event sync feed (last 25)
    ledger.recent_unmatched_m45_sync = m45Events
        .filter(e => !matchedEventIds.has(e.id))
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
            official_event_time: e.time,
            official_event_kst: formatKST(e.time),
            lead_time_ms: 0,
            verification_status: 'POST_EVENT_SYNC'
        }));

    // 5. Update transparent public scorecard
    const hitsCount = ledger.verified_hits.length;
    const expCount = ledger.expired_forecasts.length;
    const resolved = hitsCount + expCount;
    const avgLeadHours = hitsCount > 0
        ? Number((ledger.verified_hits.reduce((acc, h) => acc + Math.abs(h.lead_time_ms), 0) / hitsCount / 3600000).toFixed(2))
        : null;

    ledger.scorecard = {
        total_issued: Math.max(ledger.scorecard.total_issued || 0, ledger.active_precursors.length + resolved),
        active_count: ledger.active_precursors.length,
        verified_hits_count: hitsCount,
        expired_count: expCount,
        resolved_hit_rate_pct: resolved > 0 ? Number(((hitsCount / resolved) * 100).toFixed(1)) : null,
        avg_lead_time_hours: avgLeadHours
    };
    ledger.last_cycle_utc = new Date(nowMs).toISOString();
    ledger.last_cycle_kst = formatKST(nowMs);

    fs.mkdirSync(LEDGER_DIR, { recursive: true });
    fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2) + '\n', 'utf8');

    console.log('\n=== LIVE OBSERVATORY CYCLE COMPLETE ===');
    console.log(`Top 5 Live Zones (Real USGS+NOAA γ):`);
    for (const z of evaluatedZones.slice(0, 5)) {
        console.log(`  - ${z.name}: γ=${z.gamma} (7d=${z.telemetry.events_7d}, 24h=${z.telemetry.events_24h}, maxM=${z.telemetry.max_mag_7d}, accel=${z.telemetry.strain_accel_ratio}x)`);
    }
    console.log(`Scorecard: Active=${ledger.scorecard.active_count} | Verified Hits=${hitsCount} | Expired=${expCount}`);
}

runCycle().catch(err => {
    console.error('Observatory cycle failed:', err);
    process.exit(1);
});
