import { useEffect, useMemo, useState } from 'react';
import {
  CompassData,
  GnssBatteryInfo,
  GnssConstellationFix,
  GnssConstellationMode,
  GnssDopData,
  GnssHardwareSensors,
  GnssSatellite,
  GpsData,
} from '../types';
import { nmeaGnssTracker } from '../services/nmeaGnssParser';
import {
  computeDopFromSatellites,
  estimateGeomagneticFieldUt,
  generateBrowserPreviewSatellites,
  matchesConstellationMode,
} from '../utils/gnssMath';

declare global {
  interface Window {
    MarinerGnssBridge?: {
      isNativeGnssSupported: () => boolean;
      startGnssTracking: () => boolean;
      stopGnssTracking: () => void;
      getGnssSnapshotJson: () => string;
    };
  }
}

export interface GnssStatusState {
  sourceType: 'native_android' | 'usb_nmea' | 'browser_preview' | 'browser_only';
  allSatellites: GnssSatellite[];
  filteredSatellites: GnssSatellite[];
  usedCount: number;
  visibleCount: number;
  dop: GnssDopData;
  sensors: GnssHardwareSensors;
  battery: GnssBatteryInfo;
  effectiveGps: GpsData;
  constellationFixValid: boolean;
  detectedConstellations: GnssConstellationMode[];
  isHardwareScanning: boolean;
  browserPreviewEnabled: boolean;
  setBrowserPreviewEnabled: (enabled: boolean) => void;
}

export function useGnssStatus(
  gps: GpsData,
  compass: CompassData,
  constellationMode: GnssConstellationMode,
  isActiveTab: boolean
): GnssStatusState {
  const hasNativeBridge =
    typeof window !== 'undefined' &&
    !!window.MarinerGnssBridge &&
    !!window.MarinerGnssBridge.isNativeGnssSupported?.();

  const [browserPreviewEnabled, setBrowserPreviewEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('mariner_gnss_browser_preview');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const toggleBrowserPreview = (val: boolean) => {
    setBrowserPreviewEnabled(val);
    try {
      localStorage.setItem('mariner_gnss_browser_preview', val ? 'true' : 'false');
    } catch {}
  };

  const [nativeSatellites, setNativeSatellites] = useState<GnssSatellite[]>([]);
  const [nativeDop, setNativeDop] = useState<GnssDopData>({ pdop: null, hdop: null, vdop: null });
  const [nativeLocation, setNativeLocation] = useState<{
    latitude?: number;
    longitude?: number;
    altitudeMsl?: number;
    speedMs?: number;
    bearing?: number;
    accuracy?: number;
    fixTimeMs?: number;
  }>({});
  const [constellationFixes, setConstellationFixes] = useState<
    Record<string, GnssConstellationFix>
  >({});
  const [nativeSensors, setNativeSensors] = useState<GnssHardwareSensors>({
    magTotalUt: null,
    magHorizUt: null,
    accelG: null,
    lux: null,
  });
  const [nativeBattery, setNativeBattery] = useState<GnssBatteryInfo>({
    level: null,
    voltageV: null,
    tempC: null,
  });

  const [usbSatellites, setUsbSatellites] = useState<GnssSatellite[]>([]);
  const [usbDop, setUsbDop] = useState<GnssDopData>({ pdop: null, hdop: null, vdop: null });
  const [nativeObservedConstellations, setNativeObservedConstellations] = useState<
    GnssConstellationMode[]
  >(() => {
    try {
      const cached = localStorage.getItem('mariner_hw_gnss_constellations_v1');
      if (cached) {
        const arr = JSON.parse(cached);
        if (Array.isArray(arr)) {
          return arr.filter(
            (c): c is GnssConstellationMode =>
              c === 'GPS' || c === 'GAL' || c === 'BEIDOU' || c === 'GLONASS'
          );
        }
      }
    } catch {}
    return [];
  });

  const [webAccelG, setWebAccelG] = useState<number | null>(null);
  const [webBattery, setWebBattery] = useState<GnssBatteryInfo>({
    level: null,
    voltageV: null,
    tempC: null,
  });
  const [webLux, setWebLux] = useState<number | null>(null);
  const [tickNow, setTickNow] = useState<number>(() => Date.now());

  // 1. Poll Native Android GNSS Bridge when running inside Android APK
  useEffect(() => {
    if (!hasNativeBridge) return;
    try {
      window.MarinerGnssBridge?.startGnssTracking();
    } catch {}

    const pollNative = () => {
      try {
        const raw = window.MarinerGnssBridge?.getGnssSnapshotJson();
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.satellites)) {
          const validConstellations = new Set([
            'GPS',
            'GLONASS',
            'GALILEO',
            'BEIDOU',
            'QZSS',
            'SBAS',
            'IRNSS',
            'UNKNOWN',
          ]);
          const sanitized: GnssSatellite[] = parsed.satellites
            .filter((s: any) => s && typeof s === 'object')
            .map((s: any) => ({
              svid: typeof s.svid === 'number' && Number.isFinite(s.svid) ? Math.round(s.svid) : 0,
              constellation: validConstellations.has(s.constellation) ? s.constellation : 'UNKNOWN',
              azimuth: typeof s.azimuth === 'number' && Number.isFinite(s.azimuth) ? s.azimuth : 0,
              elevation: typeof s.elevation === 'number' && Number.isFinite(s.elevation) ? s.elevation : 0,
              cn0: typeof s.cn0 === 'number' && Number.isFinite(s.cn0) ? s.cn0 : 0,
              usedInFix: Boolean(s.usedInFix),
              hasEphemeris: Boolean(s.hasEphemeris),
              hasAlmanac: Boolean(s.hasAlmanac),
              band: typeof s.band === 'string' && s.band ? s.band : 'L1',
            }));
          setNativeSatellites(sanitized);
        }
        if (parsed.dop) {
          setNativeDop({
            pdop: typeof parsed.dop.pdop === 'number' && Number.isFinite(parsed.dop.pdop) ? parsed.dop.pdop : null,
            hdop: typeof parsed.dop.hdop === 'number' && Number.isFinite(parsed.dop.hdop) ? parsed.dop.hdop : null,
            vdop: typeof parsed.dop.vdop === 'number' && Number.isFinite(parsed.dop.vdop) ? parsed.dop.vdop : null,
          });
        }
        if (parsed.location && typeof parsed.location === 'object') {
          const loc = parsed.location;
          setNativeLocation({
            latitude: typeof loc.latitude === 'number' && Number.isFinite(loc.latitude) ? loc.latitude : undefined,
            longitude: typeof loc.longitude === 'number' && Number.isFinite(loc.longitude) ? loc.longitude : undefined,
            altitudeMsl: typeof loc.altitudeMsl === 'number' && Number.isFinite(loc.altitudeMsl) ? loc.altitudeMsl : undefined,
            speedMs: typeof loc.speedMs === 'number' && Number.isFinite(loc.speedMs) ? loc.speedMs : undefined,
            bearing: typeof loc.bearing === 'number' && Number.isFinite(loc.bearing) ? loc.bearing : undefined,
            accuracy: typeof loc.accuracy === 'number' && Number.isFinite(loc.accuracy) ? loc.accuracy : undefined,
            fixTimeMs: typeof loc.fixTimeMs === 'number' && Number.isFinite(loc.fixTimeMs) ? loc.fixTimeMs : undefined,
          });
        }
        if (parsed.constellationFixes && typeof parsed.constellationFixes === 'object') {
          setConstellationFixes(parsed.constellationFixes);
        }
        if (parsed.sensors) {
          setNativeSensors({
            magTotalUt:
              parsed.sensors.hasMagSensor && typeof parsed.sensors.magTotalUt === 'number' && Number.isFinite(parsed.sensors.magTotalUt)
                ? parsed.sensors.magTotalUt
                : null,
            magHorizUt:
              parsed.sensors.hasMagSensor && typeof parsed.sensors.magHorizUt === 'number' && Number.isFinite(parsed.sensors.magHorizUt)
                ? parsed.sensors.magHorizUt
                : null,
            accelG:
              typeof parsed.sensors.accelG === 'number' && Number.isFinite(parsed.sensors.accelG)
                ? parsed.sensors.accelG
                : null,
            lux:
              parsed.sensors.hasLightSensor && typeof parsed.sensors.lux === 'number' && Number.isFinite(parsed.sensors.lux)
                ? parsed.sensors.lux
                : null,
          });
        }
        if (parsed.battery) {
          setNativeBattery({
            level:
              typeof parsed.battery.level === 'number' && Number.isFinite(parsed.battery.level)
                ? parsed.battery.level
                : null,
            voltageV:
              typeof parsed.battery.voltageV === 'number' && Number.isFinite(parsed.battery.voltageV)
                ? parsed.battery.voltageV
                : null,
            tempC:
              typeof parsed.battery.tempC === 'number' && Number.isFinite(parsed.battery.tempC)
                ? parsed.battery.tempC
                : null,
          });
        }
        if (Array.isArray(parsed.observedConstellations)) {
          const valid = parsed.observedConstellations.filter(
            (c: unknown): c is GnssConstellationMode =>
              c === 'GPS' || c === 'GAL' || c === 'BEIDOU' || c === 'GLONASS'
          );
          if (valid.length > 0) {
            setNativeObservedConstellations((prev) => {
              const merged = Array.from(new Set([...prev, ...valid]));
              if (merged.length !== prev.length) {
                try {
                  localStorage.setItem(
                    'mariner_hw_gnss_constellations_v1',
                    JSON.stringify(merged)
                  );
                } catch {}
              }
              return merged;
            });
          }
        }
      } catch {}
    };

    pollNative();
    const timer = setInterval(
      pollNative,
      isActiveTab || constellationMode !== 'AUTO' ? 1000 : 3000
    );
    return () => clearInterval(timer);
  }, [hasNativeBridge, isActiveTab, constellationMode]);

  // 2. Subscribe to USB OTG NMEA GSV/GSA stream
  useEffect(() => {
    const unsub = nmeaGnssTracker.subscribe(() => {
      setUsbSatellites(nmeaGnssTracker.getSatellites());
      setUsbDop(nmeaGnssTracker.getDop());
    });
    return unsub;
  }, []);

  // 3. Browser DeviceMotion (Accel g), Battery API, and AmbientLightSensor
  useEffect(() => {
    if (hasNativeBridge) return;

    const handleMotion = (e: DeviceMotionEvent) => {
      const a = e.acceleration;
      if (a && a.x !== null && a.y !== null && a.z !== null) {
        const mag = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
        setWebAccelG(Number((mag / 9.80665).toFixed(2)));
        return;
      }
      const ag = e.accelerationIncludingGravity;
      if (ag && ag.x !== null && ag.y !== null && ag.z !== null) {
        const mag = Math.sqrt(ag.x * ag.x + ag.y * ag.y + ag.z * ag.z);
        const net = Math.abs(mag - 9.80665) / 9.80665;
        setWebAccelG(Number(net.toFixed(2)));
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('devicemotion', handleMotion);
    }

    let batteryObj: any = null;
    const updateBattery = () => {
      if (!batteryObj) return;
      setWebBattery({
        level: Math.round((batteryObj.level || 0) * 100),
        voltageV: null,
        tempC: null,
      });
    };

    if (typeof navigator !== 'undefined' && 'getBattery' in navigator) {
      (navigator as any)
        .getBattery()
        .then((b: any) => {
          batteryObj = b;
          updateBattery();
          b.addEventListener('levelchange', updateBattery);
        })
        .catch(() => {});
    }

    let lightSensor: any = null;
    if (typeof window !== 'undefined' && 'AmbientLightSensor' in window) {
      try {
        lightSensor = new (window as any).AmbientLightSensor();
        lightSensor.addEventListener('reading', () => {
          setWebLux(Number((lightSensor.illuminance || 0).toFixed(1)));
        });
        lightSensor.start();
      } catch {
        lightSensor = null;
      }
    }

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('devicemotion', handleMotion);
      }
      if (batteryObj) {
        batteryObj.removeEventListener('levelchange', updateBattery);
      }
      if (lightSensor) {
        try {
          lightSensor.stop();
        } catch {}
      }
    };
  }, [hasNativeBridge]);

  // 4. Refresh ticker for browser sky-view simulation drift
  useEffect(() => {
    if (hasNativeBridge || usbSatellites.length > 0 || !isActiveTab) return;
    const id = setInterval(() => setTickNow(Date.now()), 2000);
    return () => clearInterval(id);
  }, [hasNativeBridge, usbSatellites.length, isActiveTab]);

  // Determine active source & satellite pool
  const { sourceType, allSatellites } = useMemo(() => {
    if (hasNativeBridge) {
      return { sourceType: 'native_android' as const, allSatellites: nativeSatellites };
    }
    if (usbSatellites.length > 0) {
      return { sourceType: 'usb_nmea' as const, allSatellites: usbSatellites };
    }
    if (browserPreviewEnabled) {
      return {
        sourceType: 'browser_preview' as const,
        allSatellites: generateBrowserPreviewSatellites(gps.latitude, gps.longitude, tickNow),
      };
    }
    return { sourceType: 'browser_only' as const, allSatellites: [] };
  }, [
    hasNativeBridge,
    nativeSatellites,
    usbSatellites,
    browserPreviewEnabled,
    gps.latitude,
    gps.longitude,
    tickNow,
  ]);

  // Determine hardware-supported GNSS constellations dynamically
  const detectedConstellations = useMemo<GnssConstellationMode[]>(() => {
    const orderedModes: GnssConstellationMode[] = ['GPS', 'GAL', 'BEIDOU', 'GLONASS'];
    const satSet = new Set<GnssConstellationMode>();

    for (const sat of allSatellites) {
      if (sat.constellation === 'GPS') satSet.add('GPS');
      else if (sat.constellation === 'GALILEO') satSet.add('GAL');
      else if (sat.constellation === 'BEIDOU') satSet.add('BEIDOU');
      else if (sat.constellation === 'GLONASS') satSet.add('GLONASS');
    }

    if (sourceType === 'native_android') {
      for (const c of nativeObservedConstellations) satSet.add(c);
      for (const k of Object.keys(constellationFixes)) {
        if (k === 'GPS' || k === 'GAL' || k === 'BEIDOU' || k === 'GLONASS') {
          satSet.add(k);
        }
      }
      return orderedModes.filter((m) => satSet.has(m));
    }

    if (sourceType === 'usb_nmea') {
      return orderedModes.filter((m) => satSet.has(m));
    }

    if (sourceType === 'browser_preview') {
      return orderedModes;
    }

    return [];
  }, [allSatellites, sourceType, nativeObservedConstellations, constellationFixes]);

  const isHardwareScanning =
    (sourceType === 'native_android' || sourceType === 'usb_nmea') &&
    detectedConstellations.length === 0;

  // Filter satellites according to selected positioning constellation (AUTO / GPS / GAL / BEIDOU / GLONASS)
  const filteredSatellites = useMemo(() => {
    return allSatellites.filter((s) => matchesConstellationMode(s.constellation, constellationMode));
  }, [allSatellites, constellationMode]);

  const usedCount = useMemo(
    () => filteredSatellites.filter((s) => s.usedInFix).length,
    [filteredSatellites]
  );
  const visibleCount = filteredSatellites.length;

  // Determine whether the selected constellation has enough satellites for a 3D fix (>= 4)
  const constellationFixValid = useMemo(() => {
    if (constellationMode === 'AUTO') {
      return gps.latitude !== null || nativeLocation.latitude !== undefined || usedCount >= 4;
    }
    if (constellationFixes[constellationMode]) return true;
    const usable = filteredSatellites.filter((s) => s.usedInFix || (s.elevation >= 5 && s.cn0 >= 18));
    return usable.length >= 4;
  }, [constellationMode, constellationFixes, filteredSatellites, gps.latitude, nativeLocation.latitude, usedCount]);

  // Compute DOP (Use real NMEA GSA in AUTO mode if available, otherwise compute geometric DOP matrix from active satellites!)
  const dop = useMemo<GnssDopData>(() => {
    const computed = computeDopFromSatellites(filteredSatellites);
    if (constellationMode === 'AUTO') {
      if (hasNativeBridge && nativeDop.hdop !== null) {
        return {
          pdop: nativeDop.pdop ?? computed.pdop,
          hdop: nativeDop.hdop,
          vdop: nativeDop.vdop ?? computed.vdop,
        };
      }
      if (usbSatellites.length > 0 && usbDop.hdop !== null) {
        return {
          pdop: usbDop.pdop ?? computed.pdop,
          hdop: usbDop.hdop,
          vdop: usbDop.vdop ?? computed.vdop,
        };
      }
    }
    return computed;
  }, [constellationMode, filteredSatellites, hasNativeBridge, nativeDop, usbSatellites.length, usbDop]);

  // Effective GPS readout conditioned by constellation mode & native NMEA constellation fix
  const effectiveGps = useMemo<GpsData>(() => {
    const baseLat = gps.latitude ?? nativeLocation.latitude ?? null;
    const baseLon = gps.longitude ?? nativeLocation.longitude ?? null;
    const baseAlt = gps.altitude ?? nativeLocation.altitudeMsl ?? null;
    const baseAcc = gps.accuracy ?? nativeLocation.accuracy ?? null;
    const baseTs = gps.timestamp || nativeLocation.fixTimeMs || Date.now();

    if (constellationMode === 'AUTO') {
      return {
        ...gps,
        latitude: baseLat,
        longitude: baseLon,
        altitude: baseAlt,
        accuracy: baseAcc,
        timestamp: baseTs,
        satellites: visibleCount || gps.satellites,
        hdop: dop.hdop ?? gps.hdop,
      };
    }

    // Specific constellation chosen (GPS, GAL, BEIDOU, GLONASS)
    const dedicated = constellationFixes[constellationMode];
    if (dedicated) {
      const estAcc = dedicated.hdop ? Number((dedicated.hdop * 4.2).toFixed(1)) : baseAcc;
      return {
        ...gps,
        latitude: dedicated.latitude,
        longitude: dedicated.longitude,
        altitude: dedicated.altitudeMsl ?? baseAlt,
        accuracy: estAcc,
        timestamp: dedicated.timestamp || baseTs,
        satellites: visibleCount,
        hdop: dedicated.hdop ?? dop.hdop ?? gps.hdop,
        fixType: usedCount >= 4 ? '3D Fix' : '2D Fix',
      };
    }

    if (!constellationFixValid) {
      return {
        ...gps,
        latitude: null,
        longitude: null,
        altitude: null,
        accuracy: null,
        satellites: visibleCount,
        hdop: dop.hdop ?? 0,
        fixType: 'No Fix',
      };
    }

    // When chipset computes fused fix without separate per-talker NMEA sentence,
    // reflect the constellation subset's geometric HDOP-scaled accuracy
    const subsetHdop = dop.hdop ?? (gps.hdop > 0 ? gps.hdop : 1.2);
    const estError =
      baseAcc !== null ? Number(Math.max(1.5, subsetHdop * 3.8).toFixed(1)) : Number((subsetHdop * 4.2).toFixed(1));

    return {
      ...gps,
      latitude: baseLat,
      longitude: baseLon,
      altitude: baseAlt,
      accuracy: estError,
      timestamp: baseTs,
      satellites: visibleCount,
      hdop: subsetHdop,
      fixType: usedCount >= 4 ? '3D Fix' : '2D Fix',
    };
  }, [
    gps,
    nativeLocation,
    constellationMode,
    constellationFixes,
    constellationFixValid,
    visibleCount,
    usedCount,
    dop.hdop,
  ]);

  const sensors = useMemo<GnssHardwareSensors>(() => {
    const fallbackMag = estimateGeomagneticFieldUt(effectiveGps.latitude);
    return {
      magTotalUt: nativeSensors.magTotalUt ?? fallbackMag.total,
      magHorizUt: nativeSensors.magHorizUt ?? fallbackMag.horiz,
      accelG: nativeSensors.accelG ?? webAccelG ?? 0.0,
      lux: nativeSensors.lux ?? webLux ?? 0.0,
    };
  }, [effectiveGps.latitude, nativeSensors, webAccelG, webLux]);

  const battery = useMemo<GnssBatteryInfo>(() => {
    return {
      level: nativeBattery.level ?? webBattery.level,
      voltageV: nativeBattery.voltageV ?? webBattery.voltageV,
      tempC: nativeBattery.tempC ?? webBattery.tempC,
    };
  }, [nativeBattery, webBattery]);

  return {
    sourceType,
    allSatellites,
    filteredSatellites,
    usedCount,
    visibleCount,
    dop,
    sensors,
    battery,
    effectiveGps,
    constellationFixValid,
    detectedConstellations,
    isHardwareScanning,
    browserPreviewEnabled,
    setBrowserPreviewEnabled: toggleBrowserPreview,
  };
}
