import {
  GnssConstellation,
  GnssConstellationMode,
  GnssDopData,
  GnssSatellite,
  GnssUnitSystem,
} from '../types';

/**
 * Unit conversion & formatting helpers for Metric, Imperial, and Nautical systems
 */
export function getSpeedUnitLabel(unit: GnssUnitSystem): string {
  if (unit === 'imperial') return 'mph';
  if (unit === 'nautical') return 'kts';
  return 'km/h';
}

export function getAltitudeUnitLabel(unit: GnssUnitSystem): string {
  if (unit === 'imperial') return 'ft';
  return 'm';
}

export function getErrorUnitLabel(unit: GnssUnitSystem): string {
  if (unit === 'imperial') return 'ft';
  return 'm';
}

export function convertSpeedMs(speedMs: number | null, unit: GnssUnitSystem): number | null {
  if (speedMs === null || isNaN(speedMs)) return null;
  if (unit === 'imperial') return speedMs * 2.236936;
  if (unit === 'nautical') return speedMs * 1.943844;
  return speedMs * 3.6; // metric km/h
}

export function convertMeters(meters: number | null, unit: GnssUnitSystem): number | null {
  if (meters === null || isNaN(meters)) return null;
  if (unit === 'imperial') return meters * 3.28084;
  return meters; // metric & nautical altitude/error in meters
}

/**
 * Map selected positioning mode to constellation check
 */
export function matchesConstellationMode(
  constellation: GnssConstellation,
  mode: GnssConstellationMode
): boolean {
  if (mode === 'AUTO') return true;
  if (mode === 'GPS') return constellation === 'GPS';
  if (mode === 'GAL') return constellation === 'GALILEO';
  if (mode === 'BEIDOU') return constellation === 'BEIDOU';
  if (mode === 'GLONASS') return constellation === 'GLONASS';
  return true;
}

export function getConstellationShortCode(c: GnssConstellation): string {
  switch (c) {
    case 'GPS':
      return 'GPS';
    case 'GLONASS':
      return 'GLO';
    case 'GALILEO':
      return 'GAL';
    case 'BEIDOU':
      return 'BDS';
    case 'QZSS':
      return 'QZS';
    case 'SBAS':
      return 'SBA';
    case 'IRNSS':
      return 'IRN';
    default:
      return 'SV';
  }
}

export function getConstellationPrefix(c: GnssConstellation): string {
  switch (c) {
    case 'GPS':
      return '';
    case 'GLONASS':
      return 'r';
    case 'GALILEO':
      return 'e';
    case 'BEIDOU':
      return 'c';
    case 'QZSS':
      return 'j';
    case 'SBAS':
      return 's';
    case 'IRNSS':
      return 'i';
    default:
      return '';
  }
}

export function formatSatelliteShortLabel(sat: GnssSatellite): string {
  return `${getConstellationPrefix(sat.constellation)}${sat.svid}`;
}

export function formatSatelliteTableName(sat: GnssSatellite): string {
  switch (sat.constellation) {
    case 'GPS':
      return `GPS${sat.svid}`;
    case 'GLONASS':
      return `GLO${sat.svid}`;
    case 'GALILEO':
      return `GAL${sat.svid}`;
    case 'BEIDOU':
      return `BDS${sat.svid}`;
    case 'QZSS':
      return `QZS${sat.svid}`;
    case 'SBAS':
      return `SBA${sat.svid}`;
    case 'IRNSS':
      return `IRN${sat.svid}`;
    default:
      return `SV${sat.svid}`;
  }
}

/**
 * Invert a 4x4 symmetric matrix using Gauss-Jordan elimination
 * Returns null if singular / insufficient geometry.
 */
function invert4x4(m: number[][]): number[][] | null {
  const n = 4;
  const a = m.map((row) => [...row]);
  const inv = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))
  );

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(a[col][col]);
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r][col]) > maxVal) {
        maxVal = Math.abs(a[r][col]);
        pivotRow = r;
      }
    }
    if (maxVal < 1e-8) return null;

    if (pivotRow !== col) {
      [a[col], a[pivotRow]] = [a[pivotRow], a[col]];
      [inv[col], inv[pivotRow]] = [inv[pivotRow], inv[col]];
    }

    const pivot = a[col][col];
    for (let j = 0; j < n; j++) {
      a[col][j] /= pivot;
      inv[col][j] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = a[r][col];
      if (Math.abs(factor) < 1e-12) continue;
      for (let j = 0; j < n; j++) {
        a[r][j] -= factor * a[col][j];
        inv[r][j] -= factor * inv[col][j];
      }
    }
  }
  return inv;
}

/**
 * Authentic GNSS Dilution of Precision (PDOP / HDOP / VDOP) computed from
 * satellite line-of-sight geometry matrix Q = (H^T * H)^(-1).
 */
export function computeDopFromSatellites(sats: GnssSatellite[]): GnssDopData {
  const usable = sats.filter((s) => s.usedInFix && s.elevation > 0);
  const pool = usable.length >= 4 ? usable : sats.filter((s) => s.elevation >= 5 && s.cn0 > 12);

  if (pool.length < 4) {
    return { pdop: null, hdop: null, vdop: null };
  }

  // Build H^T * H (4x4 matrix)
  const hth: number[][] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];

  for (const s of pool) {
    const elRad = (s.elevation * Math.PI) / 180;
    const azRad = (s.azimuth * Math.PI) / 180;
    const cosEl = Math.cos(elRad);
    const row = [
      cosEl * Math.sin(azRad), // East
      cosEl * Math.cos(azRad), // North
      Math.sin(elRad),         // Up
      1,                       // Clock bias
    ];
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        hth[i][j] += row[i] * row[j];
      }
    }
  }

  const q = invert4x4(hth);
  if (!q) return { pdop: null, hdop: null, vdop: null };

  const qEast = Math.max(0, q[0][0]);
  const qNorth = Math.max(0, q[1][1]);
  const qUp = Math.max(0, q[2][2]);

  const hdop = Math.min(25, Math.sqrt(qEast + qNorth));
  const vdop = Math.min(25, Math.sqrt(qUp));
  const pdop = Math.min(30, Math.sqrt(qEast + qNorth + qUp));

  if (!isFinite(hdop) || !isFinite(vdop) || !isFinite(pdop)) {
    return { pdop: null, hdop: null, vdop: null };
  }

  return {
    pdop: Number(pdop.toFixed(1)),
    hdop: Number(hdop.toFixed(1)),
    vdop: Number(vdop.toFixed(1)),
  };
}

/**
 * Format pitch and roll like GNSS instruments: e.g. U35 L07 or +02 / -01
 */
export function formatPitchRollCompact(pitch: number, roll: number): string {
  const pAbs = Math.min(90, Math.abs(Math.round(pitch))).toString().padStart(2, '0');
  const rAbs = Math.min(180, Math.abs(Math.round(roll))).toString().padStart(2, '0');
  const pDir = pitch >= 0 ? 'U' : 'D';
  const rDir = roll >= 0 ? 'R' : 'L';
  return `${pDir}${pAbs} ${rDir}${rAbs}`;
}

/**
 * Estimate geomagnetic total and horizontal intensity (µT) from latitude when hardware magnetometer is absent
 */
export function estimateGeomagneticFieldUt(lat: number | null): { total: number; horiz: number } {
  const absLat = lat !== null && !isNaN(lat) ? Math.min(90, Math.abs(lat)) : 30;
  const latRad = (absLat * Math.PI) / 180;
  // Earth's dipole approximation B = B0 * sqrt(1 + 3*sin^2(lat)), B0 ≈ 31.2 µT
  const total = Math.round(31.2 * Math.sqrt(1 + 3 * Math.sin(latRad) * Math.sin(latRad)));
  const horiz = Math.round(31.2 * Math.cos(latRad) + 12 * Math.cos(latRad));
  return { total, horiz };
}

/**
 * Generates realistic multi-constellation sky positions for Web Browser Preview ONLY
 * when running outside Android APK and without USB OTG NMEA $GSV receiver.
 * Orbit positions drift smoothly with UTC time & observer latitude/longitude.
 */
export function generateBrowserPreviewSatellites(
  lat: number | null,
  lon: number | null,
  nowMs: number = Date.now()
): GnssSatellite[] {
  const observerLat = lat ?? 36.21;
  const observerLon = lon ?? 50.22;
  // Slow realistic orbital angular advance (approx 0.008 deg/sec in sky)
  const tHours = (nowMs / 3600000) % 24;

  const catalog: Array<{
    svid: number;
    constellation: GnssConstellation;
    baseAz: number;
    baseEl: number;
    baseCn0: number;
    band: string;
    rate: number;
  }> = [
    // GPS (USA)
    { svid: 8, constellation: 'GPS', baseAz: 314, baseEl: 18, baseCn0: 33, band: 'L1', rate: 14 },
    { svid: 10, constellation: 'GPS', baseAz: 291, baseEl: 71, baseCn0: 32, band: 'L1', rate: -11 },
    { svid: 15, constellation: 'GPS', baseAz: 40, baseEl: 15, baseCn0: 29, band: 'L1', rate: 16 },
    { svid: 16, constellation: 'GPS', baseAz: 248, baseEl: 22, baseCn0: 33, band: 'L1', rate: 12 },
    { svid: 18, constellation: 'GPS', baseAz: 85, baseEl: 37, baseCn0: 35, band: 'L1', rate: -15 },
    { svid: 24, constellation: 'GPS', baseAz: 108, baseEl: 11, baseCn0: 27, band: 'L5', rate: 10 },
    { svid: 26, constellation: 'GPS', baseAz: 235, baseEl: 19, baseCn0: 31, band: 'L1', rate: -9 },
    { svid: 27, constellation: 'GPS', baseAz: 325, baseEl: 54, baseCn0: 36, band: 'L5', rate: 13 },
    { svid: 32, constellation: 'GPS', baseAz: 176, baseEl: 28, baseCn0: 34, band: 'L1', rate: -12 },
    // GLONASS (Russia)
    { svid: 7, constellation: 'GLONASS', baseAz: 196, baseEl: 61, baseCn0: 35, band: 'G1', rate: 18 },
    { svid: 8, constellation: 'GLONASS', baseAz: 210, baseEl: 25, baseCn0: 30, band: 'G1', rate: -14 },
    { svid: 12, constellation: 'GLONASS', baseAz: 278, baseEl: 22, baseCn0: 28, band: 'G1', rate: 15 },
    { svid: 20, constellation: 'GLONASS', baseAz: 122, baseEl: 9, baseCn0: 24, band: 'G1', rate: -11 },
    { svid: 21, constellation: 'GLONASS', baseAz: 72, baseEl: 43, baseCn0: 34, band: 'G1', rate: 12 },
    { svid: 22, constellation: 'GLONASS', baseAz: 352, baseEl: 46, baseCn0: 32, band: 'G1', rate: -16 },
    { svid: 23, constellation: 'GLONASS', baseAz: 305, baseEl: 5, baseCn0: 19, band: 'G1', rate: 9 },
    // GALILEO (Europe)
    { svid: 3, constellation: 'GALILEO', baseAz: 82, baseEl: 36, baseCn0: 33, band: 'E1', rate: 11 },
    { svid: 8, constellation: 'GALILEO', baseAz: 164, baseEl: 23, baseCn0: 31, band: 'E5a', rate: -13 },
    { svid: 13, constellation: 'GALILEO', baseAz: 328, baseEl: 24, baseCn0: 29, band: 'E1', rate: 14 },
    { svid: 15, constellation: 'GALILEO', baseAz: 24, baseEl: 57, baseCn0: 35, band: 'E5a', rate: -10 },
    { svid: 27, constellation: 'GALILEO', baseAz: 246, baseEl: 40, baseCn0: 34, band: 'E1', rate: 12 },
    // BEIDOU (China)
    { svid: 13, constellation: 'BEIDOU', baseAz: 326, baseEl: 60, baseCn0: 34, band: 'B1', rate: -12 },
    { svid: 14, constellation: 'BEIDOU', baseAz: 44, baseEl: 38, baseCn0: 32, band: 'B1', rate: 13 },
    { svid: 21, constellation: 'BEIDOU', baseAz: 48, baseEl: 26, baseCn0: 28, band: 'B2a', rate: -9 },
    { svid: 28, constellation: 'BEIDOU', baseAz: 344, baseEl: 29, baseCn0: 31, band: 'B1', rate: 10 },
    { svid: 35, constellation: 'BEIDOU', baseAz: 15, baseEl: 49, baseCn0: 33, band: 'B2a', rate: 11 },
    // QZSS / SBAS
    { svid: 195, constellation: 'QZSS', baseAz: 112, baseEl: 8, baseCn0: 22, band: 'L1', rate: 5 },
  ];

  const latShift = (observerLat - 36.2) * 0.4;
  const lonShift = (observerLon - 50.2) * 0.3;

  return catalog.map((item) => {
    const az = (((item.baseAz + item.rate * tHours * 0.25 + lonShift) % 360) + 360) % 360;
    const elWave = Math.sin(tHours * 0.4 + item.svid) * 6;
    const el = Math.max(4, Math.min(86, item.baseEl + elWave - latShift * 0.2));
    const cn0Wave = Math.round(Math.sin(nowMs / 3500 + item.svid) * 2);
    const cn0 = Math.max(14, Math.min(48, item.baseCn0 + cn0Wave));
    const usedInFix = el >= 10 && cn0 >= 23 && item.constellation !== 'QZSS';

    return {
      svid: item.svid,
      constellation: item.constellation,
      azimuth: Number(az.toFixed(1)),
      elevation: Number(el.toFixed(1)),
      cn0,
      usedInFix,
      hasEphemeris: cn0 >= 20,
      hasAlmanac: true,
      band: item.band,
    };
  });
}
