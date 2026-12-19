#!/usr/bin/env node
/**
 * HSKG 24/7 Autonomous Geophysical Precursor Observatory Worker
 * (V14.1 — 2-Stage Watch/Seal Timestamps · Non-Overlapping Sunda/Philippine Bounds · Japan Deep-Focus Exception)
 *
 * ZERO hardcoded static γ values! Computes real-time crustal/ionospheric coherence γ from:
 *   1) Live USGS 7-day M2.5+ seismicity (150 km local hotspot Benioff strain, 24h/7d acceleration, swarm clustering, focal depth)
 *   2) Live NOAA SWPC 1-minute planetary geomagnetic index (Kp)
 *   3) Live Japan Meteorological Agency (JMA) official Bosai earthquake feed cross-reference for JP-01..JP-10
 *
 * V14.1 Scientific Rigor, Regional Calibration & Non-Destructive Integrity Guarantees:
 *   - 24 Monitored Tectonic Zones:
 *       * 10 All-Japan Precision Zones (JP-01..JP-10): Watch γ>=0.72, Auto-Notarize γ>=0.78 (2 cycles), Target M>=3.5 (0–150km; deep-focus exception M>=5.5), Shallow <=40km
 *         - Priority Zones: JP-04 (Kanto/Tokyo Metropolitan), JP-06 (Nankai East/Tokai), JP-07 (Nankai West/Tonankai-Nankai)
 *       * 1 Korean Peninsula Intraplate Zone (FZ-KR-PENINSULA): Target M>=3.0, crustal depth 0–50km, Shallow <=35km
 *       * 13 Global & Eurasian Subduction/Continental Belts (non-overlapping FZ-PH-TRENCH / FZ-ID-SUNDA at 4.5°N): Critical (γ>=0.80) Target M>=5.0, Watch (γ 0.75–0.79) Target M>=4.0
 *   - 2-Stage Precursor Tracking: Preserves initial WATCH crossing (`watch_crossed_at`) alongside CRITICAL auto-seal (`threshold_crossed_at`).
 *   - 100% Non-Destructive Preservation: Never deletes, resets, or mutates existing verified_hits, active_precursors, expired, missed, or hashes.
 *   - Full Academic KPIs: Global + Japan Sub-Ledger (Precision, Recall, Mean/Median Lead Time, Molchan p-value, Go/No-Go Gate).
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

// V14.1 Strict Scientific, Regional & Go/No-Go Thresholds
const WATCH_THRESHOLD = 0.75;                 // Global Watch threshold
const AUTO_ISSUE_THRESHOLD = 0.80;            // Global persistence-guarded zero-human auto-notarization threshold
const JAPAN_WATCH_THRESHOLD = 0.72;           // Japan 10-zone high-resolution Watch threshold
const JAPAN_AUTO_ISSUE_THRESHOLD = 0.78;      // Japan 10-zone persistence-guarded auto-notarization threshold (2 cycles)
const PERSISTENCE_REQUIRED_CYCLES = 2;        // Must sustain critical γ across >= 2 consecutive cycles (~30m+)
const MATCH_RADIUS_KM = 150;
const MATCH_WINDOW_HOURS = 72;
const MATCH_WINDOW_MS = MATCH_WINDOW_HOURS * 3600 * 1000;
const TARGET_MIN_MAG = 5.0;                   // Global CRITICAL (γ >= 0.80) target: M >= 5.0
const WATCH_TARGET_MIN_MAG = 4.0;             // Global WATCH (γ 0.75–0.79) target: M >= 4.0 (aligns with Attu γ₀=0.77, M4.6)
const TARGET_MAX_DEPTH_KM = 150;              // Global/Japan standard target depth (0–150 km)
const JAPAN_TARGET_MIN_MAG = 3.5;             // Japan 10-zone target: M >= 3.5
const JAPAN_DEEP_FOCUS_EXCEPTION_MIN_MAG = 5.5; // Japan deep-focus subduction exception (depth > 150 km allowed if M >= 5.5)
const JAPAN_SHALLOW_DEPTH_KM = 40;            // Japan shallow high-damage crustal threshold (<= 40 km)
const KOREA_TARGET_MIN_MAG = 3.0;             // Korea intraplate target: M >= 3.0
const KOREA_TARGET_MAX_DEPTH_KM = 50;         // Korea intraplate crustal depth (0–50 km)
const SHALLOW_DEPTH_KM = 35;                  // Global/Korea shallow crustal hazard threshold (<= 35 km)
const DEFAULT_STRAIN_REF_LOG = 4.25;          // Default log10 Benioff strain saturation reference
const GO_NO_GO_MIN_SAMPLES = 30;
const KST_OFFSET_MS = 9 * 3600 * 1000;

const TECTONIC_ZONES = [
    // =========================================================================
    // 🇯🇵 ALL-JAPAN 10 PRECISION SEISMIC ZONES (Cabinet Office / JMA Standard)
    // =========================================================================
    {
        zone_id: 'JP-01',
        region_group: 'JAPAN',
        name: 'JP-01: Hokkaido & Kuril Trench',
        name_ko: 'JP-01: 홋카이도·쿠릴 해구 (네무로 해역)',
        name_jp: 'JP-01: 北海道・千島海溝（根室沖）',
        defaultLat: 43.00, defaultLng: 145.50,
        box: { minLat: 41.2, maxLat: 46.2, minLng: 139.5, maxLng: 149.0 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: false,
        priorityZone: false,
        strainRefLog: 3.85
    },
    {
        zone_id: 'JP-02',
        region_group: 'JAPAN',
        name: 'JP-02: Sanriku & Tohoku Offshore',
        name_ko: 'JP-02: 산리쿠·도호쿠 해역 (미야기·이와테 앞바다)',
        name_jp: 'JP-02: 三陸・東北沖（宮城・岩手沖）',
        defaultLat: 39.40, defaultLng: 142.80,
        box: { minLat: 37.8, maxLat: 41.2, minLng: 140.5, maxLng: 146.5 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: false,
        priorityZone: false,
        strainRefLog: 3.85
    },
    {
        zone_id: 'JP-03',
        region_group: 'JAPAN',
        name: 'JP-03: Fukushima & Ibaraki Segment',
        name_ko: 'JP-03: 후쿠시마·이바라키 해역',
        name_jp: 'JP-03: 福島・茨城沖セグメント',
        defaultLat: 36.90, defaultLng: 141.30,
        box: { minLat: 36.2, maxLat: 37.8, minLng: 139.8, maxLng: 144.5 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: false,
        priorityZone: false,
        strainRefLog: 3.85
    },
    {
        zone_id: 'JP-04',
        region_group: 'JAPAN',
        name: 'JP-04: Kanto & Tokyo Metropolitan',
        name_ko: 'JP-04: 간토·수도권 직하 (사가미 트로프)',
        name_jp: 'JP-04: 関東・首都直下（相模トラフ）',
        defaultLat: 35.50, defaultLng: 139.85,
        box: { minLat: 34.5, maxLat: 36.2, minLng: 138.4, maxLng: 141.2 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: false,
        priorityZone: true,
        strainRefLog: 3.75
    },
    {
        zone_id: 'JP-05',
        region_group: 'JAPAN',
        name: 'JP-05: Izu-Bonin & Ogasawara Arc',
        name_ko: 'JP-05: 이즈·오가사와라 해구',
        name_jp: 'JP-05: 伊豆・小笠原海溝',
        defaultLat: 30.80, defaultLng: 141.20,
        box: { minLat: 24.0, maxLat: 34.5, minLng: 138.5, maxLng: 144.5 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: false,
        priorityZone: false,
        strainRefLog: 3.90
    },
    {
        zone_id: 'JP-06',
        region_group: 'JAPAN',
        name: 'JP-06: Nankai Trough East (Tokai)',
        name_ko: 'JP-06: 난카이 트로프 동부·도카이 해역',
        name_jp: 'JP-06: 南海トラフ東部・東海沖',
        defaultLat: 34.30, defaultLng: 137.40,
        box: { minLat: 33.0, maxLat: 35.6, minLng: 135.8, maxLng: 138.5 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: false,
        priorityZone: true,
        strainRefLog: 3.75
    },
    {
        zone_id: 'JP-07',
        region_group: 'JAPAN',
        name: 'JP-07: Nankai Trough West (Tonankai & Nankai)',
        name_ko: 'JP-07: 난카이 트로프 서부·도난카이·난카이 해역',
        name_jp: 'JP-07: 南海トラフ西部・東南海・南海沖',
        defaultLat: 33.40, defaultLng: 134.50,
        box: { minLat: 32.0, maxLat: 35.2, minLng: 132.2, maxLng: 135.8 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: false,
        priorityZone: true,
        strainRefLog: 3.75
    },
    {
        zone_id: 'JP-08',
        region_group: 'JAPAN',
        name: 'JP-08: Sea of Japan / Noto & Niigata',
        name_ko: 'JP-08: 동해 측·노토 반도 및 니가타 단층대',
        name_jp: 'JP-08: 日本海側・能登半島・新潟断層帯',
        defaultLat: 37.50, defaultLng: 137.30,
        box: { minLat: 35.5, maxLat: 41.2, minLng: 135.0, maxLng: 140.5 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: true,
        priorityZone: false,
        strainRefLog: 3.65
    },
    {
        zone_id: 'JP-09',
        region_group: 'JAPAN',
        name: 'JP-09: Kyushu & Hyuga-nada',
        name_ko: 'JP-09: 규슈·휴가나다 해역',
        name_jp: 'JP-09: 九州・日向灘',
        defaultLat: 32.10, defaultLng: 131.60,
        box: { minLat: 30.5, maxLat: 34.4, minLng: 129.4, maxLng: 132.4 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: false,
        priorityZone: false,
        strainRefLog: 3.85
    },
    {
        zone_id: 'JP-10',
        region_group: 'JAPAN',
        name: 'JP-10: Ryukyu Trench & Okinawa',
        name_ko: 'JP-10: 류큐 해구·오키나와·미야코지마 해역',
        name_jp: 'JP-10: 琉球海溝・沖縄・宮古島近海',
        defaultLat: 26.30, defaultLng: 128.20,
        box: { minLat: 23.5, maxLat: 30.5, minLng: 123.5, maxLng: 131.5 },
        watchThreshold: JAPAN_WATCH_THRESHOLD,
        autoIssueThreshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        targetMinMag: JAPAN_TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        shallowDepthKm: JAPAN_SHALLOW_DEPTH_KM,
        isIntraplate: false,
        priorityZone: false,
        strainRefLog: 3.85
    },

    // =========================================================================
    // 🇰🇷 KOREAN PENINSULA INTRAPLATE ZONE (M >= 3.0 · 0–50 km)
    // =========================================================================
    {
        zone_id: 'FZ-KR-PENINSULA',
        region_group: 'KOREA',
        name: 'Korea - Korean Peninsula & East/South Sea Faults',
        name_ko: '대한민국 - 한반도 및 동·남해 단층대',
        name_jp: '韓国 - 朝鮮半島・東海/南海断層帯',
        defaultLat: 36.20, defaultLng: 128.00,
        box: { minLat: 33.0, maxLat: 39.0, minLng: 124.0, maxLng: 131.5 },
        // Exclude northern Kyushu (Fukuoka/Kumamoto/Oita) so Kyushu stays strictly in JP-09
        excludeBox: { minLat: 33.0, maxLat: 34.4, minLng: 129.4, maxLng: 131.5 },
        targetMinMag: KOREA_TARGET_MIN_MAG,
        targetMaxDepthKm: KOREA_TARGET_MAX_DEPTH_KM,
        shallowDepthKm: SHALLOW_DEPTH_KM,
        isIntraplate: true,
        priorityZone: false,
        strainRefLog: 3.10
    },

    // =========================================================================
    // 🌍 EURASIAN CONTINENTAL & GLOBAL RING-OF-FIRE BELTS (13 Zones)
    // =========================================================================
    {
        zone_id: 'FZ-CN-GANSU-SICHUAN',
        region_group: 'GLOBAL',
        name: 'China - Gansu, Sichuan & Yunnan Intracontinental Belt',
        name_jp: '中国 - 甘粛・四川・雲南内陸断層帯',
        defaultLat: 33.50, defaultLng: 103.50,
        box: { minLat: 22.0, maxLat: 40.5, minLng: 96.0, maxLng: 108.5 },
        targetMinMag: TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        isIntraplate: true,
        strainRefLog: 3.85
    },
    {
        zone_id: 'FZ-AS-HIMALAYA',
        region_group: 'GLOBAL',
        name: 'Himalaya, Tibet & Hindu Kush Collision Belt',
        name_jp: 'ヒマラヤ・チベット・ヒンドゥークシュ衝突帯',
        defaultLat: 30.50, defaultLng: 82.00,
        box: { minLat: 25.0, maxLat: 39.0, minLng: 67.0, maxLng: 96.0 },
        targetMinMag: TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        isIntraplate: false,
        strainRefLog: 4.10
    },
    {
        zone_id: 'FZ-IR-ZAGROS',
        region_group: 'GLOBAL',
        name: 'Iran - Zagros & Alborz Continental Thrust Belt',
        name_jp: 'イラン - ザグロス・アルボルズ衝上断層帯',
        defaultLat: 32.50, defaultLng: 52.50,
        box: { minLat: 25.0, maxLat: 40.0, minLng: 45.0, maxLng: 62.0 },
        targetMinMag: TARGET_MIN_MAG,
        targetMaxDepthKm: TARGET_MAX_DEPTH_KM,
        isIntraplate: true,
        strainRefLog: 3.85
    },
    {
        zone_id: 'FZ-TW-LVF',
        region_group: 'GLOBAL',
        name: 'Taiwan - Longitudinal Valley & Ryukyu Junction',
        name_jp: '台湾 - 花東縦谷・琉球海溝接合部',
        defaultLat: 23.80, defaultLng: 121.50,
        box: { minLat: 21.0, maxLat: 26.0, minLng: 119.0, maxLng: 123.5 }
    },
    {
        zone_id: 'FZ-PH-TRENCH',
        region_group: 'GLOBAL',
        name: 'Philippines - Philippine Trench & Mindanao Arc',
        name_jp: 'フィリピン海溝・ミンダナオ弧',
        defaultLat: 11.50, defaultLng: 125.50,
        box: { minLat: 4.5, maxLat: 20.5, minLng: 118.5, maxLng: 128.5 }
    },
    {
        zone_id: 'FZ-ID-SUNDA',
        region_group: 'GLOBAL',
        name: 'Indonesia - Sunda Arc & Banda Sea Subduction',
        name_jp: 'インドネシア - スンダ弧・バンダ海沈み込み帯',
        defaultLat: -6.10, defaultLng: 105.40,
        box: { minLat: -11.5, maxLat: 4.5, minLng: 94.0, maxLng: 134.0 }
    },
    {
        zone_id: 'FZ-NZ-KERMADEC',
        region_group: 'GLOBAL',
        name: 'New Zealand - Tonga & Kermadec Subduction Trench',
        name_jp: 'ニュージーランド - トンガ・ケルマデック海溝',
        defaultLat: -26.00, defaultLng: -176.50,
        box: { minLat: -45.0, maxLat: -14.0, minLng: 166.0, maxLng: -171.0 }
    },
    {
        zone_id: 'FZ-CL-ATACAMA',
        region_group: 'GLOBAL',
        name: 'Chile & Peru - Atacama Subduction Trench',
        name_jp: 'チリ・ペルー - アタカマ海溝',
        defaultLat: -28.00, defaultLng: -71.20,
        box: { minLat: -44.0, maxLat: -8.0, minLng: -78.0, maxLng: -67.0 }
    },
    {
        zone_id: 'FZ-CO-ANDES',
        region_group: 'GLOBAL',
        name: 'Central America & Northern Andes Arc',
        name_jp: '中米・北部アンデス沈み込み弧',
        defaultLat: 9.00, defaultLng: -83.50,
        box: { minLat: 0.0, maxLat: 18.0, minLng: -95.0, maxLng: -70.0 }
    },
    {
        zone_id: 'FZ-TR-EAF',
        region_group: 'GLOBAL',
        name: 'Turkey & East Mediterranean Fault Zone',
        name_jp: 'トルコ・東地中海断層帯',
        defaultLat: 39.00, defaultLng: 34.00,
        box: { minLat: 34.0, maxLat: 42.5, minLng: 22.0, maxLng: 45.0 }
    },
    {
        zone_id: 'FZ-US-ALASKA',
        region_group: 'GLOBAL',
        name: 'Alaska - Aleutian Subduction Trench',
        name_jp: 'アラスカ・アリューシャン海溝',
        defaultLat: 56.50, defaultLng: -155.00,
        box: { minLat: 50.0, maxLat: 66.0, minLng: 170.0, maxLng: -135.0 }
    },
    {
        zone_id: 'FZ-US-SAF',
        region_group: 'GLOBAL',
        name: 'California & Baja - San Andreas Fault System',
        name_jp: 'カリフォルニア - サンアンドレアス断層系',
        defaultLat: 34.50, defaultLng: -117.50,
        box: { minLat: 30.0, maxLat: 42.0, minLng: -126.0, maxLng: -113.0 }
    },
    {
        zone_id: 'FZ-PG-MELANESIA',
        region_group: 'GLOBAL',
        name: 'Papua New Guinea & Solomon Islands Arc',
        name_jp: 'パプアニューギニア・ソロモン諸島弧',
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

function parseJmaIso6709(cod) {
    if (!cod || typeof cod !== 'string') return null;
    // Example JMA cod: "+35.6+140.1-30000/" or "+26.2+129.7-10000/"
    const m = cod.match(/^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)([+-]\d+)?/);
    if (!m) return null;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    const depthMeters = m[3] ? Math.abs(Number(m[3])) : 0;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng, depth_km: Number((depthMeters / 1000).toFixed(1)) };
}

async function fetchLiveJmaCatalog() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const res = await fetch('https://www.jma.go.jp/bosai/quake/data/list.json', {
            signal: controller.signal,
            headers: { 'User-Agent': 'HSKG-Seismic-Observatory/14.0' }
        });
        if (!res.ok) return { status: `HTTP_${res.status}`, events: [] };
        const list = await res.json();
        if (!Array.isArray(list)) return { status: 'INVALID_JSON', events: [] };
        const events = [];
        for (const item of list.slice(0, 120)) {
            const originIso = item.at || item.rdt || null;
            const originMs = originIso ? Date.parse(originIso) : NaN;
            const pos = parseJmaIso6709(item.cod);
            const mag = item.mag !== undefined && item.mag !== '' ? Number(item.mag) : null;
            if (!Number.isFinite(originMs)) continue;
            events.push({
                jma_id: String(item.eid || item.ctt || originMs),
                origin_iso: originIso,
                origin_ms: originMs,
                place_jp: item.anm || '',
                place_en: item.en_anm || '',
                mag: Number.isFinite(mag) ? Number(mag.toFixed(1)) : null,
                max_shindo: item.maxi ? String(item.maxi) : null,
                lat: pos ? pos.lat : null,
                lng: pos ? pos.lng : null,
                depth_km: pos ? pos.depth_km : null
            });
        }
        return {
            status: 'ONLINE',
            count: events.length,
            latest_origin_at: events[0] ? events[0].origin_iso : null,
            source: 'JMA Bosai Official JSON (jma.go.jp)',
            events
        };
    } catch (err) {
        return { status: 'FALLBACK_USGS_FDSN', count: 0, error: err.message, source: 'JMA Bosai Official JSON (jma.go.jp)', events: [] };
    } finally {
        clearTimeout(timer);
    }
}

function matchJmaRecord(evt, jmaEvents) {
    if (!Array.isArray(jmaEvents) || jmaEvents.length === 0) return null;
    let best = null;
    let bestScore = Infinity;
    for (const j of jmaEvents) {
        const dtSec = Math.abs(j.origin_ms - evt.time) / 1000;
        if (dtSec > 300) continue; // within 5 minutes
        let distKm = 0;
        if (j.lat !== null && j.lng !== null) {
            distKm = haversineKm(evt.lat, evt.lng, j.lat, j.lng);
            if (distKm > 120) continue;
        }
        const score = dtSec + distKm * 2;
        if (score < bestScore) {
            bestScore = score;
            best = {
                jma_id: j.jma_id,
                jma_place_jp: j.place_jp,
                jma_place_en: j.place_en,
                jma_mag: j.mag,
                jma_max_shindo: j.max_shindo,
                jma_depth_km: j.depth_km,
                jma_origin_iso: j.origin_iso,
                matched_live: true
            };
        }
    }
    return best;
}

/**
 * Consistent tiered magnitude matching criteria (PRD v2.4 Task 3):
 *   - Explicit sealed target_min_mag takes precedence when present
 *   - Japan 10 Zones (JP-01..JP-10): M >= 3.5, depth 0–150 km
 *   - Korea (FZ-KR-PENINSULA): M >= 3.0, depth 0–50 km
 *   - Global WATCH (0.75 <= γ₀ < 0.80): M >= 4.0, depth 0–150 km (aligns with Alaska Attu γ₀=0.77, M4.6)
 *   - Global CRITICAL (γ₀ >= 0.80): M >= 5.0, depth 0–150 km
 */
function resolvePrecursorTargetCriteria(precursor) {
    const zoneId = String(precursor.zone_id || '');
    const isJapan = zoneId.startsWith('JP-') || precursor.region_group === 'JAPAN';
    const isKorea = zoneId === 'FZ-KR-PENINSULA' || precursor.region_group === 'KOREA';
    const initGamma = Number(precursor.initial_gamma ?? 0.80);

    let reqMinMag;
    if (precursor.target_min_mag !== undefined && precursor.target_min_mag !== null) {
        reqMinMag = Number(precursor.target_min_mag);
    } else if (isKorea) {
        reqMinMag = KOREA_TARGET_MIN_MAG;
    } else if (isJapan) {
        reqMinMag = JAPAN_TARGET_MIN_MAG;
    } else if (initGamma >= AUTO_ISSUE_THRESHOLD) {
        reqMinMag = TARGET_MIN_MAG;
    } else {
        reqMinMag = WATCH_TARGET_MIN_MAG;
    }

    const reqMaxDepth = (precursor.target_max_depth_km !== undefined && precursor.target_max_depth_km !== null)
        ? Number(precursor.target_max_depth_km)
        : (isKorea ? KOREA_TARGET_MAX_DEPTH_KM : TARGET_MAX_DEPTH_KM);

    const tier = isJapan
        ? (initGamma >= JAPAN_AUTO_ISSUE_THRESHOLD ? 'CRITICAL' : 'WATCH')
        : (initGamma >= AUTO_ISSUE_THRESHOLD ? 'CRITICAL' : 'WATCH');

    return { reqMinMag, reqMaxDepth, tier, isJapan, isKorea };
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
    const shallowThresholdKm = zone.shallowDepthKm ?? SHALLOW_DEPTH_KM;
    const watchThreshold = zone.watchThreshold ?? WATCH_THRESHOLD;
    const autoIssueThreshold = zone.autoIssueThreshold ?? AUTO_ISSUE_THRESHOLD;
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
    const isShallowCrustal = minDepthKm !== null && minDepthKm <= shallowThresholdKm;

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
        region_group: zone.region_group || 'GLOBAL',
        name: zone.name,
        name_ko: zone.name_ko || zone.name,
        name_jp: zone.name_jp || zone.name,
        priority_zone: Boolean(zone.priorityZone),
        watch_threshold: watchThreshold,
        auto_issue_threshold: autoIssueThreshold,
        shallow_threshold_km: shallowThresholdKm,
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
            shallow_threshold_km: shallowThresholdKm,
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
// LEDGER LOAD / MIGRATION & MAIN 24/7 OBSERVATORY CYCLE (V14.0 / PRD v2.4)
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

    // NON-DESTRUCTIVE UPGRADE to V14.1 — preserves 100% of existing notarized alerts, hits, expired, missed, and Molchan history
    ledger.schema = 'HSKG_LIVE_OBSERVATORY_LEDGER_V14_1';
    ledger.repository = 'https://github.com/jmhkorea/hskg-seismic-ledger';
    ledger.target_spec = {
        monitored_zones_count: TECTONIC_ZONES.length,
        japan_zones_count: TECTONIC_ZONES.filter(z => z.region_group === 'JAPAN').length,
        min_magnitude: TARGET_MIN_MAG,
        max_depth_km: TARGET_MAX_DEPTH_KM,
        global_min_mag: TARGET_MIN_MAG,
        global_watch_min_mag: WATCH_TARGET_MIN_MAG,
        global_max_depth_km: TARGET_MAX_DEPTH_KM,
        japan_min_mag: JAPAN_TARGET_MIN_MAG,
        japan_max_depth_km: TARGET_MAX_DEPTH_KM,
        japan_deep_focus_exception_min_mag: JAPAN_DEEP_FOCUS_EXCEPTION_MIN_MAG,
        japan_watch_gamma: JAPAN_WATCH_THRESHOLD,
        japan_auto_issue_gamma: JAPAN_AUTO_ISSUE_THRESHOLD,
        japan_shallow_depth_km: JAPAN_SHALLOW_DEPTH_KM,
        korea_min_mag: KOREA_TARGET_MIN_MAG,
        korea_max_depth_km: KOREA_TARGET_MAX_DEPTH_KM,
        shallow_hazard_depth_km: SHALLOW_DEPTH_KM,
        match_radius_km: MATCH_RADIUS_KM,
        match_window_hours: MATCH_WINDOW_HOURS,
        auto_issue_gamma: AUTO_ISSUE_THRESHOLD,
        persistence_required_cycles: PERSISTENCE_REQUIRED_CYCLES
    };
    ledger.methodology = 'V14.1: Real-time USGS 7d 150km hotspot Benioff strain acceleration + NOAA Kp + JMA Bosai cross-validation across 24 non-overlapping tectonic zones (10 All-Japan Precision Zones + Korea + 13 Global/Eurasia, ZERO hardcoded γ). 2-stage timestamps preserve initial WATCH crossing alongside CRITICAL auto-notarization (Global γ>=0.80, Japan γ>=0.78 sustained >=2 cycles). Tiered targets: Global Critical M>=5.0 / Watch M>=4.0 / Japan M>=3.5 (0–150km; deep-focus exception M>=5.5; shallow <=40km) / Korea M>=3.0 (0–50km). Tracks Hits, Expired(72h), Missed, Precision, Recall, Lead Time, Japan Sub-Ledger & Molchan p-value.';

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
            // Existing monitored zones keep observatoryStartMs; newly added zones (e.g. JP-01..JP-10) start cleanly at activation nowMs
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
    console.log(`[HSKG Observatory V14.1] Starting live cycle (${TECTONIC_ZONES.length} zones: 10 JP + 1 KR + 13 Global) at ${formatKST(nowMs)}...`);

    const [usgsRes, noaaRes, jmaCatalog] = await Promise.all([
        fetch('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson'),
        fetch('https://services.swpc.noaa.gov/json/planetary_k_index_1m.json'),
        fetchLiveJmaCatalog()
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

    // 1. Evaluate all 24 tectonic zones from 100% REAL LIVE DATA (V14.1 2-Stage WATCH + CRITICAL Timestamps)
    const evaluatedZones = TECTONIC_ZONES.map(z => {
        const res = evaluateZoneLiveCoherence(z, weekEvents, kpValue, nowMs);
        const prev = prevZoneMap.get(z.zone_id);

        // Stage 1: WATCH onset timestamp (with 0.05 hysteresis floor before reset)
        let watchCrossedAt = prev ? (prev.watch_crossed_at ?? prev.threshold_crossed_at ?? null) : null;
        const watchResetFloor = Number((res.watch_threshold - 0.05).toFixed(2));
        if (res.gamma >= res.watch_threshold && watchCrossedAt === null) {
            watchCrossedAt = nowMs;
        } else if (res.gamma < watchResetFloor) {
            watchCrossedAt = null;
        }

        // Stage 2: CRITICAL / AUTO-SEAL crossing timestamp
        let thresholdCrossedAt = prev ? prev.threshold_crossed_at : null;
        if (res.gamma >= res.auto_issue_threshold && thresholdCrossedAt === null) {
            thresholdCrossedAt = nowMs;
        } else if (res.gamma < res.watch_threshold) {
            thresholdCrossedAt = null;
        }

        return {
            ...res,
            watch_crossed_at: watchCrossedAt,
            watch_since_label: watchCrossedAt ? `WATCH Since ${formatKST(watchCrossedAt, false)}` : null,
            watch_since_full_kst: watchCrossedAt ? formatKST(watchCrossedAt, true) : null,
            threshold_crossed_at: thresholdCrossedAt,
            since_label: thresholdCrossedAt ? `Since ${formatKST(thresholdCrossedAt, false)}` : null,
            since_full_kst: thresholdCrossedAt ? formatKST(thresholdCrossedAt, true) : null
        };
    }).sort((a, b) => b.gamma - a.gamma);

    ledger.fault_zone_status = evaluatedZones;
    ledger.live_noaa_kp = { kp: Number(kpValue.toFixed(2)), time_tag_utc: kpTimestamp };
    ledger.live_jma_feed = {
        status: jmaCatalog.status,
        count: jmaCatalog.count || 0,
        latest_origin_at: jmaCatalog.latest_origin_at || null,
        source: jmaCatalog.source
    };
    ledger.usgs_7d_event_count = weekEvents.length;

    // 2. CROSS-VALIDATE existing active precursors against real TARGET earthquakes (V14.1 Consistent Tiered Criteria + JP Deep-Focus Exception)
    const chronologicalEvents = [...weekEvents].sort((a, b) => a.time - b.time);

    const matchedEventIds = new Set(ledger.verified_hits.map(h => h.official_event_id));
    const missedEventIds = new Set(ledger.missed_events.map(m => m.official_event_id));
    const remainingActive = [];

    for (const precursor of ledger.active_precursors) {
        const tHskg = Number(precursor.precursor_detected_at);
        const tNotarized = precursor.notarization?.digicert_rfc3161?.tsa_utc_ms ?? tHskg;
        const strictCausalFloor = Math.max(tHskg, tNotarized);
        const { reqMinMag, reqMaxDepth, tier, isJapan } = resolvePrecursorTargetCriteria(precursor);

        let bestEvent = null;
        let bestDist = Infinity;

        for (const evt of chronologicalEvents) {
            if (matchedEventIds.has(evt.id)) continue;
            const jpDeepFocusAllowed = isJapan && evt.depth_km > reqMaxDepth && evt.mag >= JAPAN_DEEP_FOCUS_EXCEPTION_MIN_MAG;
            if (evt.mag < reqMinMag || evt.depth_km < 0) continue;
            if (evt.depth_km > reqMaxDepth && !jpDeepFocusAllowed) continue;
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
            const jmaMeta = isJapan ? matchJmaRecord(bestEvent, jmaCatalog.events) : null;
            const shallowCutoff = isJapan ? JAPAN_SHALLOW_DEPTH_KM : SHALLOW_DEPTH_KM;
            const isDeepFocusException = Boolean(isJapan && bestEvent.depth_km > reqMaxDepth && bestEvent.mag >= JAPAN_DEEP_FOCUS_EXCEPTION_MIN_MAG);
            const sourceLabel = isJapan
                ? (isDeepFocusException
                    ? `USGS / JMA / FDSN (JP Deep-Focus M≥${JAPAN_DEEP_FOCUS_EXCEPTION_MIN_MAG.toFixed(1)}, ${bestEvent.depth_km}km)`
                    : `USGS / JMA / FDSN (JP M≥${reqMinMag.toFixed(1)}, 0–${reqMaxDepth}km)`)
                : `USGS / FDSN (${tier} M≥${reqMinMag.toFixed(1)}, 0–${reqMaxDepth}km)`;

            const hit = {
                verification_id: `VER-${precursor.alert_id}-${bestEvent.id}`,
                verification_status: 'VERIFIED_EARLY',
                is_verified_precursor_hit: true,
                scenario_tag: 'LIVE',
                alert_id: precursor.alert_id,
                zone_id: precursor.zone_id,
                region_group: precursor.region_group || (isJapan ? 'JAPAN' : (precursor.zone_id === 'FZ-KR-PENINSULA' ? 'KOREA' : 'GLOBAL')),
                trigger_tier: tier,
                fault_zone: precursor.fault_zone,
                fault_zone_jp: precursor.fault_zone_jp || null,
                precursor_detected_at: tHskg,
                precursor_detected_kst: precursor.precursor_detected_kst,
                predicted_lat: precursor.predicted_lat,
                predicted_lng: precursor.predicted_lng,
                target_min_mag: reqMinMag,
                target_max_depth_km: reqMaxDepth,
                deep_focus_exception: isDeepFocusException,
                est_magnitude: precursor.est_magnitude,
                initial_gamma: precursor.initial_gamma,
                hskg_proof_hash: precursor.hskg_proof_hash,
                proof_hash_short: `0x${precursor.hskg_proof_hash.slice(0, 8)}…${precursor.hskg_proof_hash.slice(-6)}`,
                proof_canonical_payload: precursor.proof_canonical_payload,
                proof_hash_verified: sha256Hex(precursor.proof_canonical_payload) === precursor.hskg_proof_hash,
                notarization: precursor.notarization,
                official_event_id: bestEvent.id,
                official_source: sourceLabel,
                official_place: bestEvent.place,
                official_lat: bestEvent.lat,
                official_lng: bestEvent.lng,
                official_mag: bestEvent.mag,
                official_depth_km: bestEvent.depth_km,
                is_shallow_crustal: bestEvent.depth_km <= shallowCutoff,
                jma_meta: jmaMeta,
                official_event_time: bestEvent.time,
                official_event_kst: formatKST(bestEvent.time),
                lead_time_ms: deltaMs,
                lead_time_badge: formatLeadTime(deltaMs),
                spatial_error_km: bestDist,
                verified_at_utc: new Date(nowMs).toISOString()
            };
            ledger.verified_hits.unshift(hit);
            matchedEventIds.add(bestEvent.id);
            console.log(`🎯 REAL LIVE VERIFIED HIT: ${bestEvent.place} (M${bestEvent.mag}, ${bestEvent.depth_km}km) | Tier: ${tier} (M≥${reqMinMag}) | Lead: ${hit.lead_time_badge} | ΔDist: ${bestDist} km`);
        } else if (nowMs - tHskg > MATCH_WINDOW_MS) {
            ledger.expired_forecasts.unshift({
                ...precursor,
                target_min_mag: reqMinMag,
                target_max_depth_km: reqMaxDepth,
                trigger_tier: tier,
                status: 'EXPIRED_72H',
                expired_reason: `No real USGS/JMA M>=${reqMinMag.toFixed(1)} (depth 0-${reqMaxDepth}km) within ${MATCH_RADIUS_KM}km over 72h`,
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

    // 3. RECORD MISSED TARGET EARTHQUAKES (False Negatives inside 24 monitored zones AFTER each zone's activation)
    for (const evt of chronologicalEvents) {
        if (matchedEventIds.has(evt.id) || missedEventIds.has(evt.id)) continue;

        const zone = findContainingZone(evt.lat, evt.lng);
        if (!zone) continue;

        const isJapan = zone.region_group === 'JAPAN';
        const zoneMinMag = zone.targetMinMag ?? TARGET_MIN_MAG;
        const zoneMaxDepth = zone.targetMaxDepthKm ?? TARGET_MAX_DEPTH_KM;
        const jpDeepFocusTarget = isJapan && evt.depth_km > zoneMaxDepth && evt.mag >= JAPAN_DEEP_FOCUS_EXCEPTION_MIN_MAG;
        if (evt.mag < zoneMinMag || evt.depth_km < 0) continue;
        if (evt.depth_km > zoneMaxDepth && !jpDeepFocusTarget) continue;

        const zoneStartMs = Number(ledger.zone_monitoring_started_at[zone.zone_id] || nowMs);
        if (evt.time <= zoneStartMs) continue; // Only score events occurring AFTER monitoring of this zone started

        const shallowCutoff = zone.shallowDepthKm ?? SHALLOW_DEPTH_KM;
        const jmaMeta = isJapan ? matchJmaRecord(evt, jmaCatalog.events) : null;

        const missedRec = {
            missed_id: `MISS-${evt.id}`,
            status: 'MISSED_NO_PRECURSOR',
            zone_id: zone.zone_id,
            region_group: zone.region_group || 'GLOBAL',
            fault_zone: zone.name,
            fault_zone_jp: zone.name_jp || zone.name,
            target_min_mag: zoneMinMag,
            target_max_depth_km: zoneMaxDepth,
            deep_focus_exception: Boolean(jpDeepFocusTarget),
            official_event_id: evt.id,
            official_source: isJapan
                ? (jpDeepFocusTarget
                    ? `USGS / JMA / FDSN (JP Deep-Focus M≥${JAPAN_DEEP_FOCUS_EXCEPTION_MIN_MAG.toFixed(1)}, ${evt.depth_km}km)`
                    : `USGS / JMA / FDSN (JP M≥${zoneMinMag.toFixed(1)}, 0–${zoneMaxDepth}km)`)
                : `USGS / FDSN (M≥${zoneMinMag.toFixed(1)}, 0–${zoneMaxDepth}km)`,
            official_place: evt.place,
            official_lat: evt.lat,
            official_lng: evt.lng,
            official_mag: evt.mag,
            official_depth_km: evt.depth_km,
            is_shallow_crustal: evt.depth_km <= shallowCutoff,
            jma_meta: jmaMeta,
            official_event_time: evt.time,
            official_event_kst: formatKST(evt.time),
            recorded_at_utc: new Date(nowMs).toISOString()
        };
        ledger.missed_events.unshift(missedRec);
        missedEventIds.add(evt.id);
        console.log(`❌ MISSED TARGET QUAKE (In-Zone False Negative): ${evt.place} (M${evt.mag}, ${evt.depth_km}km) in ${zone.name}`);
    }

    // 4. PERSISTENCE-GUARDED ZERO-HUMAN AUTO-NOTARIZATION (Global γ >= 0.80, Japan γ >= 0.78 sustained >= 2 cycles)
    const nextPending = {};
    for (const z of evaluatedZones) {
        const alreadyActive = ledger.active_precursors.some(a => a.zone_id === z.zone_id);
        if (alreadyActive) continue;

        if (z.gamma >= z.auto_issue_threshold) {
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
                    region_group: z.region_group || 'GLOBAL',
                    priority_zone: Boolean(z.priority_zone),
                    fault_zone: z.name,
                    fault_zone_jp: z.name_jp || z.name,
                    target_label: `Hotspot near ${z.hotspot_label} (${z.telemetry.hotspot_events_7d} eq/7d · ${z.telemetry.hotspot_events_24h} eq/24h · Max M${z.telemetry.hotspot_max_mag}${shallowTag})`,
                    status: 'PRECURSOR_ISSUED',
                    stream: 'ACTIVE_PRECURSOR_STREAM',
                    scenario_tag: 'LIVE',
                    trigger_mode: 'AUTO_PERSISTENCE_GUARDED',
                    trigger_tier: 'CRITICAL',
                    sustained_cycles: sustainedCycles,
                    watch_started_at: z.watch_crossed_at || null,
                    watch_started_kst: z.watch_since_full_kst || null,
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
                console.log(`🚨 AUTO-ISSUED (Sustained ${sustainedCycles} cycles): ${z.name} (γ=${z.gamma} ≥ ${z.auto_issue_threshold}, Target ≥ M${zoneMinMag.toFixed(1)}, 0-${zoneMaxDepth}km) -> Notarizing...`);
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
                    region_group: z.region_group || 'GLOBAL',
                    name: z.name,
                    name_jp: z.name_jp || z.name,
                    target_min_mag: z.target_min_mag ?? TARGET_MIN_MAG,
                    target_max_depth_km: z.target_max_depth_km ?? TARGET_MAX_DEPTH_KM,
                    first_crossed_at: prevPend ? prevPend.first_crossed_at : nowMs,
                    first_crossed_kst: prevPend ? prevPend.first_crossed_kst : formatKST(nowMs),
                    sustained_cycles: sustainedCycles,
                    required_cycles: PERSISTENCE_REQUIRED_CYCLES,
                    last_gamma: z.gamma,
                    auto_issue_threshold: z.auto_issue_threshold,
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

    // 5. Recent unmatched USGS/JMA events (Global M >= 4.5 + Japan M >= 3.5 + Korea M >= 3.0 isolated post-event sync feed)
    ledger.recent_unmatched_m45_sync = weekEvents
        .filter(e => {
            if (matchedEventIds.has(e.id)) return false;
            if (e.mag >= 4.5) return true;
            const z = findContainingZone(e.lat, e.lng);
            if (!z) return false;
            if (z.region_group === 'JAPAN' && e.mag >= JAPAN_TARGET_MIN_MAG) return true;
            if (z.zone_id === 'FZ-KR-PENINSULA' && e.mag >= KOREA_TARGET_MIN_MAG) return true;
            return false;
        })
        .sort((a, b) => b.time - a.time)
        .slice(0, 35)
        .map(e => {
            const z = findContainingZone(e.lat, e.lng);
            const isJapan = Boolean(z && z.region_group === 'JAPAN');
            const jmaMeta = isJapan ? matchJmaRecord(e, jmaCatalog.events) : null;
            const shallowCutoff = isJapan ? JAPAN_SHALLOW_DEPTH_KM : SHALLOW_DEPTH_KM;
            return {
                official_event_id: e.id,
                zone_id: z ? z.zone_id : null,
                region_group: z ? (z.region_group || 'GLOBAL') : 'GLOBAL',
                official_source: isJapan ? 'USGS / JMA / FDSN' : 'USGS LIVE',
                official_place: e.place,
                official_lat: e.lat,
                official_lng: e.lng,
                official_mag: e.mag,
                official_depth_km: e.depth_km,
                is_shallow_crustal: e.depth_km <= shallowCutoff,
                jma_meta: jmaMeta,
                official_event_time: e.time,
                official_event_kst: formatKST(e.time),
                lead_time_ms: 0,
                verification_status: 'POST_EVENT_SYNC'
            };
        });

    // 6. UPDATE GLOBAL MOLCHAN DIAGRAM, GO/NO-GO GATE & JAPAN SUB-LEDGER SCORECARD
    const hitsCount = ledger.verified_hits.length;
    const expCount = ledger.expired_forecasts.length;
    const missedCount = ledger.missed_events.length;
    const resolvedForecasts = hitsCount + expCount;
    const totalInZoneTargets = hitsCount + missedCount;

    // Accumulate space-time alarm fraction τ across 24 monitored zones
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

    // 🇯🇵 JAPAN REAL-TIME TRACK RECORD SUB-LEDGER (JP-01..JP-10)
    const isJpRec = r => String(r.zone_id || '').startsWith('JP-') || r.region_group === 'JAPAN';
    const jpZones = evaluatedZones.filter(z => z.region_group === 'JAPAN');
    const jpActive = ledger.active_precursors.filter(isJpRec);
    const jpPending = Object.values(ledger.pending_persistence).filter(isJpRec);
    const jpHits = ledger.verified_hits.filter(isJpRec);
    const jpExpired = ledger.expired_forecasts.filter(isJpRec);
    const jpMissed = ledger.missed_events.filter(isJpRec);
    const jpResolved = jpHits.length + jpExpired.length;
    const jpTotalTargets = jpHits.length + jpMissed.length;
    const jpLeadHours = jpHits.map(h => Math.abs(h.lead_time_ms) / 3600000);
    const jpMeanLead = jpLeadHours.length > 0
        ? Number((jpLeadHours.reduce((a, b) => a + b, 0) / jpLeadHours.length).toFixed(2))
        : null;
    const jpMaxGammaZone = jpZones.length ? jpZones[0] : null;
    const jpPrioritySummary = ['JP-04', 'JP-06', 'JP-07'].map(id => {
        const z = jpZones.find(item => item.zone_id === id);
        return z ? {
            zone_id: z.zone_id,
            name: z.name,
            name_jp: z.name_jp,
            gamma: z.gamma,
            is_shallow_crustal: z.telemetry.is_shallow_crustal,
            min_depth_km: z.telemetry.min_depth_km
        } : null;
    }).filter(Boolean);

    ledger.japan_track_record = {
        monitored_zones_count: jpZones.length,
        watch_threshold: JAPAN_WATCH_THRESHOLD,
        critical_threshold: JAPAN_AUTO_ISSUE_THRESHOLD,
        target_min_mag: JAPAN_TARGET_MIN_MAG,
        shallow_depth_km: JAPAN_SHALLOW_DEPTH_KM,
        active_count: jpActive.length,
        pending_count: jpPending.length,
        verified_hits_count: jpHits.length,
        expired_count: jpExpired.length,
        missed_count: jpMissed.length,
        precision_pct: jpResolved > 0 ? Number(((jpHits.length / jpResolved) * 100).toFixed(1)) : null,
        recall_pct: jpTotalTargets > 0 ? Number(((jpHits.length / jpTotalTargets) * 100).toFixed(1)) : null,
        mean_lead_time_hours: jpMeanLead,
        median_lead_time_hours: computeMedian(jpLeadHours),
        peak_zone: jpMaxGammaZone ? {
            zone_id: jpMaxGammaZone.zone_id,
            name: jpMaxGammaZone.name,
            name_jp: jpMaxGammaZone.name_jp,
            gamma: jpMaxGammaZone.gamma
        } : null,
        priority_zones: jpPrioritySummary
    };

    ledger.go_no_go_gates = {
        min_sample_target: GO_NO_GO_MIN_SAMPLES,
        resolved_samples: resolvedForecasts,
        precision_gate: { target: '≥ 70% (N ≥ 30)', current: precisionPct, pass: precisionPass },
        recall_gate: { target: '≥ 60% (Global M≥5.0 / JP M≥3.5 / KR M≥3.0)', current: recallPct, pass: recallPass },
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

    console.log('\n=== V14.1 OBSERVATORY CYCLE COMPLETE ===');
    console.log(`Target Spec: ${TECTONIC_ZONES.length} Zones | Global Critical M>=5.0 / Watch M>=4.0 | 🇯🇵 JP 10-Zones M>=3.5 (≤40km, Deep-Focus M>=5.5) | 🇰🇷 KR M>=3.0 (0-50km)`);
    console.log(`JMA Feed: ${ledger.live_jma_feed.status} (${ledger.live_jma_feed.count} events)`);
    console.log(`Scorecard: Active=${ledger.scorecard.active_count} | Pending=${ledger.scorecard.pending_persistence_count} | Hits=${hitsCount} | Expired=${expCount} | Missed=${missedCount}`);
    console.log(`Japan Track Record: Active=${jpActive.length} | Hits=${jpHits.length} | Expired=${jpExpired.length} | Missed=${jpMissed.length} | Peak=${jpMaxGammaZone ? `${jpMaxGammaZone.zone_id} γ=${jpMaxGammaZone.gamma}` : '—'}`);
    console.log(`Molchan: τ=${tau} | ν=${nu ?? '—'} | p=${pValue ?? '—'} | Gate=${ledger.go_no_go_gates.overall_status}`);
}

runCycle().catch(err => {
    console.error('Observatory cycle failed:', err);
    process.exit(1);
});
