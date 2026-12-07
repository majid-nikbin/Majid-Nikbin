import React, { useMemo, useState } from 'react';
import {
  LocateFixed,
  RefreshCw,
  Satellite,
  Settings,
  X,
  Check,
  AlertTriangle,
} from 'lucide-react';
import {
  CompassData,
  CoordFormat,
  GnssConstellation,
  GnssConstellationMode,
  GnssSatellite,
  GnssUnitSystem,
  GpsData,
  SkyOrientationMode,
} from '../types';
import { GnssStatusState } from '../hooks/useGnssStatus';
import {
  convertMeters,
  convertSpeedMs,
  formatPitchRollCompact,
  formatSatelliteShortLabel,
  formatSatelliteTableName,
  getAltitudeUnitLabel,
  getErrorUnitLabel,
  getSpeedUnitLabel,
} from '../utils/gnssMath';
import {
  formatMarineDD,
  formatMarineDDM,
  formatMarineDMS,
  headingToCardinal,
} from '../utils/geo';

interface GpsStatusTabProps {
  gps: GpsData;
  compass: CompassData;
  magVariation: number;
  gnssState: GnssStatusState;
  constellationMode: GnssConstellationMode;
  onConstellationModeChange: (mode: GnssConstellationMode) => void;
  unitSystem: GnssUnitSystem;
  onUnitSystemChange: (unit: GnssUnitSystem) => void;
  onRequestGps: () => void;
  isGpsAcquiring: boolean;
  hasRealGps: boolean;
  isNightMode?: boolean;
}

const ConstellationSymbol: React.FC<{
  constellation: GnssConstellation;
  used: boolean;
  size?: number;
}> = ({ constellation, used, size = 10 }) => {
  const color = used ? '#22c55e' : '#6366f1';
  const half = size / 2;

  if (constellation === 'GLONASS') {
    return (
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
        <rect x={1} y={1} width={size - 2} height={size - 2} fill={color} rx={1} />
      </svg>
    );
  }
  if (constellation === 'GALILEO') {
    return (
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
        <line x1={half} y1={1} x2={half} y2={size - 1} stroke={color} strokeWidth={2} strokeLinecap="round" />
        <line x1={1} y1={half} x2={size - 1} y2={half} stroke={color} strokeWidth={2} strokeLinecap="round" />
      </svg>
    );
  }
  if (constellation === 'BEIDOU') {
    return (
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
        <line x1={1.5} y1={1.5} x2={size - 1.5} y2={size - 1.5} stroke={color} strokeWidth={2} strokeLinecap="round" />
        <line x1={size - 1.5} y1={1.5} x2={1.5} y2={size - 1.5} stroke={color} strokeWidth={2} strokeLinecap="round" />
      </svg>
    );
  }
  if (constellation === 'QZSS' || constellation === 'SBAS' || constellation === 'IRNSS') {
    return (
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
        <polygon
          points={`${half},1 ${size - 1},${half} ${half},${size - 1} 1,${half}`}
          fill="none"
          stroke={color}
          strokeWidth={1.6}
        />
      </svg>
    );
  }
  // Default GPS circle
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
      <circle cx={half} cy={half} r={half - 1} fill={color} />
    </svg>
  );
};

export const GpsStatusTab: React.FC<GpsStatusTabProps> = ({
  compass,
  magVariation,
  gnssState,
  constellationMode,
  onConstellationModeChange,
  unitSystem,
  onUnitSystemChange,
  onRequestGps,
  isGpsAcquiring,
  hasRealGps,
  isNightMode = false,
}) => {
  const [showSettings, setShowSettings] = useState(false);
  const [coordFormat, setCoordFormat] = useState<CoordFormat>('DDM');
  const [skyOrientation, setSkyOrientation] = useState<SkyOrientationMode>('heading');
  const [tableFilter, setTableFilter] = useState<'ALL' | 'GPS' | 'GALILEO' | 'BEIDOU' | 'GLONASS'>('ALL');
  const [selectedSat, setSelectedSat] = useState<GnssSatellite | null>(null);

  const {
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
    browserPreviewEnabled,
    setBrowserPreviewEnabled,
  } = gnssState;

  const activeHeading = Math.round(compass.trueHeading) % 360;
  const activeCardinal = headingToCardinal(compass.trueHeading);
  const skyRotation = skyOrientation === 'heading' ? -compass.trueHeading : 0;

  // Sky circle geometry (360x360 viewBox, center 180,180, horizon radius 142)
  const cx = 180;
  const cy = 180;
  const horizonR = 142;

  const projectSatellite = (sat: GnssSatellite) => {
    const elClamped = Math.max(0, Math.min(90, sat.elevation));
    const r = ((90 - elClamped) / 90) * horizonR;
    const rad = ((sat.azimuth - 90) * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad),
    };
  };

  // Ordered satellites for SNR bar strip & table
  const orderedSatellites = useMemo(() => {
    const orderWeight: Record<GnssConstellation, number> = {
      GPS: 1,
      GLONASS: 2,
      GALILEO: 3,
      BEIDOU: 4,
      QZSS: 5,
      SBAS: 6,
      IRNSS: 7,
      UNKNOWN: 8,
    };
    return [...filteredSatellites].sort((a, b) => {
      if (orderWeight[a.constellation] !== orderWeight[b.constellation]) {
        return orderWeight[a.constellation] - orderWeight[b.constellation];
      }
      return a.svid - b.svid;
    });
  }, [filteredSatellites]);

  const tableSatellites = useMemo(() => {
    if (tableFilter === 'ALL') return orderedSatellites;
    return orderedSatellites.filter((s) => s.constellation === tableFilter);
  }, [orderedSatellites, tableFilter]);

  // Constellation counts from all detected satellites
  const constellationCounts = useMemo(() => {
    return {
      ALL: filteredSatellites.length,
      GPS: allSatellites.filter((s) => s.constellation === 'GPS').length,
      GALILEO: allSatellites.filter((s) => s.constellation === 'GALILEO').length,
      BEIDOU: allSatellites.filter((s) => s.constellation === 'BEIDOU').length,
      GLONASS: allSatellites.filter((s) => s.constellation === 'GLONASS').length,
    };
  }, [allSatellites, filteredSatellites]);

  // Unit-converted values
  const speedValue = convertSpeedMs(effectiveGps.speed, unitSystem);
  const altitudeValue = convertMeters(effectiveGps.altitude, unitSystem);
  const errorValue = convertMeters(effectiveGps.accuracy, unitSystem);

  const speedUnit = getSpeedUnitLabel(unitSystem);
  const altUnit = getAltitudeUnitLabel(unitSystem);
  const errUnit = getErrorUnitLabel(unitSystem);

  const formatCoord = (val: number | null, isLon: boolean) => {
    if (val === null) return isLon ? '---° --.----\' E' : '--° --.----\' N';
    if (coordFormat === 'DMS') return formatMarineDMS(val, isLon);
    if (coordFormat === 'DD') return formatMarineDD(val, isLon);
    return formatMarineDDM(val, isLon);
  };

  const formatLastFixUtc = (ts: number) => {
    if (!effectiveGps.latitude && !hasRealGps) return '--:--:--';
    const d = new Date(ts || Date.now());
    const hh = d.getUTCHours().toString().padStart(2, '0');
    const mm = d.getUTCMinutes().toString().padStart(2, '0');
    const ss = d.getUTCSeconds().toString().padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  };

  const unitLabelText =
    unitSystem === 'imperial'
      ? 'Imperial (mph · ft)'
      : unitSystem === 'nautical'
      ? 'Nautical (kts · m)'
      : 'Metric (km/h · m)';

  const surfaceClass = isNightMode
    ? 'bg-zinc-950/90 border-red-900/50 text-red-100'
    : 'bg-slate-900/70 border-slate-800 text-slate-200';

  const dividerColor = isNightMode ? 'border-red-900/40' : 'border-slate-800';
  const labelTextClass = isNightMode ? 'text-red-400/80' : 'text-amber-300/90';

  return (
    <div className="flex flex-col gap-4">
      {/* Top Action & Context Header */}
      <div
        className={`px-4 py-3 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${surfaceClass}`}
      >
        <div className="flex flex-col gap-0.5 min-w-0">
          <div className="flex items-center gap-2">
            <Satellite className={`w-4 h-4 shrink-0 ${isNightMode ? 'text-red-400' : 'text-cyan-400'}`} />
            <h1 className="text-sm sm:text-base font-bold text-white tracking-tight truncate">
              GNSS Status & Sky View
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 font-mono">
            <span>Constellation: <strong className="text-slate-200">{constellationMode}</strong></span>
            <span aria-hidden="true">·</span>
            <span>Units: <strong className="text-slate-200">{unitLabelText}</strong></span>
            <span aria-hidden="true">·</span>
            <span>
              {sourceType === 'native_android'
                ? 'Hardware GNSS'
                : sourceType === 'usb_nmea'
                ? 'USB NMEA Receiver'
                : sourceType === 'browser_preview'
                ? 'Web Sky Preview'
                : 'Browser Geolocation'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRequestGps}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-cyan-300 flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            {isGpsAcquiring ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <LocateFixed className="w-4 h-4" />
            )}
            <span>{isGpsAcquiring ? 'Acquiring...' : 'Refresh Fix'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className={`min-h-[44px] px-4 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
              isNightMode
                ? 'bg-red-900/70 hover:bg-red-800 border-red-700 text-white'
                : 'bg-cyan-500 hover:bg-cyan-400 border-cyan-400 text-slate-950 font-bold'
            }`}
          >
            <Settings className="w-4 h-4" />
            <span>Settings</span>
          </button>
        </div>
      </div>

      {/* Warning if single constellation lacks 4 satellites for 3D fix */}
      {constellationMode !== 'AUTO' && !constellationFixValid && (
        <div className="px-4 py-3 rounded-xl bg-amber-950/50 border border-amber-500/40 text-amber-200 text-xs flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>
            Insufficient <strong>{constellationMode}</strong> satellites in view ({usedCount} used / {visibleCount} visible). Minimum 4 satellites required for an independent {constellationMode} 3D fix. Switch to <strong>AUTO</strong> in Settings for fused positioning.
          </span>
        </div>
      )}

      {/* Main 2-Column Layout: Sky-View Radar + SNR Strip (Left) & Telemetry Grid + Satellite Table (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left Column: Sky-View Polar Plot + SNR Bar Chart */}
        <div className={`lg:col-span-5 rounded-2xl border p-4 sm:p-5 flex flex-col justify-between gap-4 ${surfaceClass}`}>
          {/* Top Heading Readout & Sky-View Radar */}
          <div className="relative flex flex-col items-center">
            {/* Top Left Heading / Top Right Cardinal */}
            <div className="w-full flex items-start justify-between px-1 mb-[-18px] z-10 pointer-events-none">
              <div className="flex flex-col">
                <span className="text-3xl sm:text-4xl font-mono font-bold text-white tabular-nums leading-none">
                  {activeHeading.toString().padStart(3, '0')}°
                </span>
                <span className="text-[11px] font-mono text-slate-400 mt-1">
                  {skyOrientation === 'heading' ? 'HDG UP' : 'NORTH UP'}
                </span>
              </div>
              <div className="text-right">
                <span className="text-3xl sm:text-4xl font-mono font-bold text-white leading-none">
                  {activeCardinal}
                </span>
              </div>
            </div>

            {/* Circular Sky-View Polar Radar SVG */}
            <div className="w-full max-w-[340px] aspect-square relative flex items-center justify-center">
              <svg
                viewBox="0 0 360 360"
                className="w-full h-full select-none overflow-visible"
                aria-label="GNSS Satellite Sky View Radar"
              >
                {/* Fixed Lubber Line at Top (Device Heading Pointer) */}
                <line
                  x1={cx}
                  y1={cy - horizonR - 14}
                  x2={cx}
                  y2={cy - horizonR + 4}
                  stroke="#06b6d4"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                />

                {/* Rotating Sky Sphere Group */}
                <g
                  transform={`rotate(${skyRotation} ${cx} ${cy})`}
                  style={{ transition: 'transform 160ms cubic-bezier(0.16, 1, 0.3, 1)' }}
                >
                  {/* Horizon & Elevation Rings (0°, 30°, 60°) */}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={horizonR}
                    fill={isNightMode ? 'rgba(20,5,5,0.65)' : 'rgba(2,6,23,0.75)'}
                    stroke="#d97706"
                    strokeOpacity={0.7}
                    strokeWidth={1.5}
                  />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={(horizonR * 2) / 3}
                    fill="none"
                    stroke="#d97706"
                    strokeOpacity={0.45}
                    strokeWidth={1}
                  />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={horizonR / 3}
                    fill="none"
                    stroke="#d97706"
                    strokeOpacity={0.45}
                    strokeWidth={1}
                  />

                  {/* Radial Azimuth Lines (every 45°) */}
                  {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => {
                    const rad = ((deg - 90) * Math.PI) / 180;
                    const x2 = cx + horizonR * Math.cos(rad);
                    const y2 = cy + horizonR * Math.sin(rad);
                    return (
                      <line
                        key={deg}
                        x1={cx}
                        y1={cy}
                        x2={x2}
                        y2={y2}
                        stroke="#d97706"
                        strokeOpacity={deg % 90 === 0 ? 0.5 : 0.25}
                        strokeWidth={1}
                      />
                    );
                  })}

                  {/* Elevation Degree Labels */}
                  <text
                    x={cx + 3}
                    y={cy - (horizonR * 2) / 3 + 12}
                    fill="#d97706"
                    fillOpacity={0.8}
                    fontSize="10"
                    fontFamily="monospace"
                  >
                    30°
                  </text>
                  <text
                    x={cx + 3}
                    y={cy - horizonR / 3 + 12}
                    fill="#d97706"
                    fillOpacity={0.8}
                    fontSize="10"
                    fontFamily="monospace"
                  >
                    60°
                  </text>

                  {/* Magnetic North (MN) indicator offset by variation */}
                  <g transform={`rotate(${magVariation} ${cx} ${cy})`}>
                    <text
                      x={cx}
                      y={cy - horizonR - 8}
                      textAnchor="middle"
                      fill="#cbd5e1"
                      fontSize="10"
                      fontWeight="bold"
                      fontFamily="monospace"
                      transform={`rotate(${-skyRotation - magVariation} ${cx} ${cy - horizonR - 11})`}
                    >
                      MN
                    </text>
                  </g>

                  {/* Cardinal & Intercardinal Perimeter Markers */}
                  {[
                    { label: 'N', deg: 0, main: true },
                    { label: 'NE', deg: 45, main: false },
                    { label: 'E', deg: 90, main: true },
                    { label: 'SE', deg: 135, main: false },
                    { label: 'S', deg: 180, main: true },
                    { label: 'SW', deg: 225, main: false },
                    { label: 'W', deg: 270, main: true },
                    { label: 'NW', deg: 315, main: false },
                  ].map((c) => {
                    const rad = ((c.deg - 90) * Math.PI) / 180;
                    const dist = horizonR + 15;
                    const tx = cx + dist * Math.cos(rad);
                    const ty = cy + dist * Math.sin(rad);
                    return (
                      <text
                        key={c.label}
                        x={tx}
                        y={ty}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={c.label === 'N' ? '#ef4444' : '#e2e8f0'}
                        fontSize={c.main ? '13' : '10'}
                        fontWeight="bold"
                        fontFamily="monospace"
                        transform={`rotate(${-skyRotation} ${tx} ${ty})`}
                      >
                        {c.label}
                      </text>
                    );
                  })}

                  {/* North / South Compass Needle */}
                  <line
                    x1={cx}
                    y1={cy + horizonR - 2}
                    x2={cx}
                    y2={cy - horizonR + 2}
                    stroke="#3b82f6"
                    strokeOpacity={0.35}
                    strokeWidth={1.5}
                  />
                  {/* Center Needle Diamond (Red North / Blue South) */}
                  <polygon
                    points={`${cx},${cy - 44} ${cx + 7},${cy} ${cx - 7},${cy}`}
                    fill="#ef4444"
                    fillOpacity={0.85}
                  />
                  <polygon
                    points={`${cx},${cy + 44} ${cx + 7},${cy} ${cx - 7},${cy}`}
                    fill="#2563eb"
                    fillOpacity={0.85}
                  />
                  <polygon
                    points={`${cx},${cy - horizonR + 1} ${cx - 6},${cy - horizonR + 11} ${cx + 6},${cy - horizonR + 11}`}
                    fill="#ef4444"
                  />
                  <polygon
                    points={`${cx},${cy + horizonR - 1} ${cx - 6},${cy + horizonR - 11} ${cx + 6},${cy + horizonR - 11}`}
                    fill="#3b82f6"
                  />

                  {/* Satellite Markers */}
                  {filteredSatellites.map((sat) => {
                    const pos = projectSatellite(sat);
                    const color = sat.usedInFix
                      ? '#22c55e'
                      : sat.cn0 >= 20
                      ? '#6366f1'
                      : '#94a3b8';
                    const isSelected =
                      selectedSat?.constellation === sat.constellation &&
                      selectedSat?.svid === sat.svid;
                    const shortLabel = formatSatelliteShortLabel(sat);

                    return (
                      <g
                        key={`${sat.constellation}-${sat.svid}`}
                        transform={`translate(${pos.x}, ${pos.y}) rotate(${-skyRotation})`}
                        onClick={() => setSelectedSat(isSelected ? null : sat)}
                        className="cursor-pointer"
                      >
                        {isSelected && (
                          <circle r={12} fill="none" stroke="#06b6d4" strokeWidth={1.5} />
                        )}
                        {/* Invisible hit target */}
                        <circle r={12} fill="transparent" />

                        {sat.constellation === 'GLONASS' ? (
                          <rect x={-4.5} y={-4.5} width={9} height={9} fill={color} rx={1} />
                        ) : sat.constellation === 'GALILEO' ? (
                          <g stroke={color} strokeWidth={2.2} strokeLinecap="round">
                            <line x1={0} y1={-5.5} x2={0} y2={5.5} />
                            <line x1={-5.5} y1={0} x2={5.5} y2={0} />
                          </g>
                        ) : sat.constellation === 'BEIDOU' ? (
                          <g stroke={color} strokeWidth={2.2} strokeLinecap="round">
                            <line x1={-4.5} y1={-4.5} x2={4.5} y2={4.5} />
                            <line x1={4.5} y1={-4.5} x2={-4.5} y2={4.5} />
                          </g>
                        ) : sat.constellation === 'QZSS' || sat.constellation === 'SBAS' ? (
                          <polygon
                            points="0,-5.5 5.5,0 0,5.5 -5.5,0"
                            fill="none"
                            stroke={color}
                            strokeWidth={1.8}
                          />
                        ) : (
                          <circle r={5} fill={color} />
                        )}

                        <text
                          x={7}
                          y={3.5}
                          fill={sat.usedInFix ? '#86efac' : '#cbd5e1'}
                          fontSize="10"
                          fontWeight="600"
                          fontFamily="monospace"
                        >
                          {shortLabel}
                        </text>
                      </g>
                    );
                  })}
                </g>
              </svg>
            </div>

            {/* Bottom Left Error / Bottom Right Fix/Sats */}
            <div className="w-full flex items-end justify-between px-1 mt-[-16px]">
              <div className="flex flex-col">
                <span className="text-2xl sm:text-3xl font-mono font-bold text-white tabular-nums leading-none">
                  {errorValue !== null ? errorValue.toFixed(1) : '--'}
                </span>
                <span className={`text-xs font-medium mt-1 ${labelTextClass}`}>
                  Error ({errUnit})
                </span>
              </div>

              <div className="flex flex-col items-end">
                <span className="text-2xl sm:text-3xl font-mono font-bold text-white tabular-nums leading-none">
                  {usedCount}/{visibleCount}
                </span>
                <span className={`text-xs font-medium mt-1 ${labelTextClass}`}>
                  Fix/Sats.
                </span>
              </div>
            </div>
          </div>

          {/* Selected Satellite Inspector (if tapped) */}
          {selectedSat && (
            <div className="px-3 py-2 rounded-xl bg-slate-950/90 border border-cyan-500/40 flex items-center justify-between text-xs font-mono text-slate-200">
              <div className="flex items-center gap-2">
                <ConstellationSymbol constellation={selectedSat.constellation} used={selectedSat.usedInFix} size={12} />
                <span className="font-bold text-white">{formatSatelliteTableName(selectedSat)}</span>
                <span className="text-slate-400">{selectedSat.band}</span>
              </div>
              <div className="flex items-center gap-3 tabular-nums">
                <span>El {selectedSat.elevation.toFixed(0)}°</span>
                <span>Az {selectedSat.azimuth.toFixed(0)}°</span>
                <span className="text-emerald-400 font-bold">CN0 {selectedSat.cn0}</span>
              </div>
            </div>
          )}

          {/* CN0 / SNR Signal Bar Graph Strip */}
          <div className={`pt-3 border-t ${dividerColor} flex flex-col gap-2`}>
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span>Signal Strength (CN0 dB-Hz)</span>
              <span>{orderedSatellites.length} SVs</span>
            </div>
            <div className="h-12 w-full bg-slate-950/80 rounded-lg border border-slate-800 px-1.5 pt-1.5 pb-1 flex items-end gap-[2px] overflow-x-auto">
              {orderedSatellites.length > 0 ? (
                orderedSatellites.map((sat) => {
                  const pct = Math.max(10, Math.min(100, (sat.cn0 / 48) * 100));
                  const barColor = sat.usedInFix
                    ? 'bg-emerald-500'
                    : sat.cn0 >= 22
                    ? 'bg-indigo-500'
                    : 'bg-amber-400';
                  const baseBorderColor =
                    sat.constellation === 'GPS'
                      ? 'border-emerald-400'
                      : sat.constellation === 'GLONASS'
                      ? 'border-cyan-400'
                      : sat.constellation === 'GALILEO'
                      ? 'border-sky-400'
                      : sat.constellation === 'BEIDOU'
                      ? 'border-rose-400'
                      : 'border-slate-500';
                  return (
                    <div
                      key={`bar-${sat.constellation}-${sat.svid}`}
                      title={`${formatSatelliteTableName(sat)}: ${sat.cn0} dB-Hz`}
                      onClick={() => setSelectedSat(sat)}
                      className={`flex-1 min-w-[6px] max-w-[14px] h-full flex flex-col justify-end border-b-2 ${baseBorderColor} cursor-pointer`}
                    >
                      <div
                        className={`w-full rounded-t-[1px] ${barColor}`}
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                  );
                })
              ) : (
                <div className="w-full h-full flex items-center justify-center text-[11px] font-mono text-slate-500">
                  No satellite signal bars available
                </div>
              )}
            </div>

            {/* Clean Legend (No pills) */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400 pt-1">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <ConstellationSymbol constellation="GPS" used={true} size={9} /> GPS
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ConstellationSymbol constellation="GLONASS" used={true} size={9} /> GLO
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ConstellationSymbol constellation="GALILEO" used={true} size={9} /> GAL
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ConstellationSymbol constellation="BEIDOU" used={true} size={9} /> BDS
                </span>
              </div>
              <span>Green: Used in Fix</span>
            </div>
          </div>
        </div>

        {/* Right Column: Precision Telemetry Grid + Satellite Roster Table */}
        <div className="lg:col-span-7 flex flex-col gap-5">
          {/* Telemetry Readout Grid (Hairline separated, crisp tabular-nums) */}
          <div className={`rounded-2xl border overflow-hidden ${surfaceClass}`}>
            {/* Row 1: Pitch/Roll, Mag. field/decl., Accel */}
            <div className={`grid grid-cols-3 border-b ${dividerColor}`}>
              <div className={`p-3 sm:p-4 text-center border-r ${dividerColor}`}>
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Pitch/Roll (°)
                </div>
                <div className="text-lg sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {formatPitchRollCompact(compass.pitch, compass.roll)}
                </div>
              </div>

              <div className={`p-3 sm:p-4 text-center border-r ${dividerColor}`}>
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Mag. field (µT)/decl.
                </div>
                <div className="text-lg sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {sensors.magTotalUt ?? '--'}/{sensors.magHorizUt ?? '--'}/{Math.round(magVariation)}°
                </div>
              </div>

              <div className="p-3 sm:p-4 text-center">
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Accel. (g)
                </div>
                <div className="text-lg sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {sensors.accelG !== null ? sensors.accelG.toFixed(2) : '0.00'}
                </div>
              </div>
            </div>

            {/* Row 2: Speed, Altitude MSL, Last fix (UTC) */}
            <div className={`grid grid-cols-3 border-b ${dividerColor}`}>
              <div className={`p-3 sm:p-4 text-center border-r ${dividerColor}`}>
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Speed ({speedUnit})
                </div>
                <div className="text-xl sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {speedValue !== null
                    ? unitSystem === 'nautical'
                      ? speedValue.toFixed(1)
                      : Math.round(speedValue).toString()
                    : '0'}
                </div>
              </div>

              <div className={`p-3 sm:p-4 text-center border-r ${dividerColor}`}>
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Altitude ({altUnit}) MSL
                </div>
                <div className="text-xl sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {altitudeValue !== null ? altitudeValue.toFixed(1) : '---.-'}
                </div>
              </div>

              <div className="p-3 sm:p-4 text-center">
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Last fix (UTC)
                </div>
                <div className="text-lg sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {formatLastFixUtc(effectiveGps.timestamp)}
                </div>
              </div>
            </div>

            {/* Row 3: Latitude & Longitude */}
            <div className={`grid grid-cols-1 sm:grid-cols-2 border-b ${dividerColor}`}>
              <div className={`p-3 sm:p-4 text-center sm:border-r border-b sm:border-b-0 ${dividerColor}`}>
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Latitude ({coordFormat})
                </div>
                <div className="text-xl sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {formatCoord(effectiveGps.latitude, false)}
                </div>
              </div>

              <div className="p-3 sm:p-4 text-center">
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Longitude ({coordFormat})
                </div>
                <div className="text-xl sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {formatCoord(effectiveGps.longitude, true)}
                </div>
              </div>
            </div>

            {/* Row 4: Battery, DOP/HDOP/VDOP, Brightness (lux) */}
            <div className="grid grid-cols-3">
              <div className={`p-3 sm:p-4 text-center border-r ${dividerColor}`}>
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Batt.{' '}
                  {battery.tempC !== null || battery.voltageV !== null
                    ? `(${battery.tempC ?? '--'}°C ${battery.voltageV ? `${battery.voltageV.toFixed(2)}V` : ''})`
                    : ''}
                </div>
                <div className="text-xl sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {battery.level !== null ? `${battery.level}%` : '--%'}
                </div>
              </div>

              <div className={`p-3 sm:p-4 text-center border-r ${dividerColor}`}>
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  DOP/HDOP/VDOP
                </div>
                <div className="text-lg sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {dop.pdop !== null ? dop.pdop.toFixed(1) : '--'}/
                  {dop.hdop !== null ? dop.hdop.toFixed(1) : '--'}/
                  {dop.vdop !== null ? dop.vdop.toFixed(1) : '--'}
                </div>
              </div>

              <div className="p-3 sm:p-4 text-center">
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Brightness (lux)
                </div>
                <div className="text-xl sm:text-2xl font-mono font-bold text-white tabular-nums">
                  {sensors.lux !== null ? sensors.lux.toFixed(1) : '0.0'}
                </div>
              </div>
            </div>
          </div>

          {/* Satellite List Table */}
          <div className={`rounded-2xl border flex flex-col overflow-hidden ${surfaceClass}`}>
            {/* Constellation Filter Tabs */}
            <div className={`px-4 py-2.5 border-b ${dividerColor} flex flex-wrap items-center justify-between gap-2`}>
              <span className="text-xs font-semibold text-slate-300">
                Tracked Satellites
              </span>
              <div className="flex items-center gap-1 p-1 bg-slate-950 rounded-lg border border-slate-800 overflow-x-auto">
                {(
                  [
                    { id: 'ALL', label: `All (${constellationCounts.ALL})` },
                    { id: 'GPS', label: `GPS (${constellationCounts.GPS})` },
                    { id: 'GALILEO', label: `GAL (${constellationCounts.GALILEO})` },
                    { id: 'BEIDOU', label: `BDS (${constellationCounts.BEIDOU})` },
                    { id: 'GLONASS', label: `GLO (${constellationCounts.GLONASS})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setTableFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      tableFilter === tab.id
                        ? 'bg-cyan-500 text-slate-950 font-bold'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Table Header & Scrollable Body */}
            <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
              <table className="w-full text-left border-collapse font-mono tabular-nums">
                <thead className={`sticky top-0 bg-slate-950/95 border-b ${dividerColor} text-xs ${labelTextClass}`}>
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Sat</th>
                    <th className="py-2.5 px-2 font-medium">Band</th>
                    <th className="py-2.5 px-2 font-medium text-right">Elev</th>
                    <th className="py-2.5 px-2 font-medium text-right">Azim</th>
                    <th className="py-2.5 px-2 font-medium text-center">Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">CN0</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-sm">
                  {tableSatellites.length > 0 ? (
                    tableSatellites.map((sat) => {
                      const statusCode = `${sat.usedInFix ? 'U' : '-'}${sat.hasEphemeris ? 'E' : '-'}${sat.hasAlmanac ? 'A' : '-'}`;
                      const textColor = sat.usedInFix ? 'text-emerald-400' : 'text-indigo-300';
                      const barPct = Math.max(8, Math.min(100, (sat.cn0 / 48) * 100));
                      return (
                        <tr
                          key={`row-${sat.constellation}-${sat.svid}`}
                          onClick={() => setSelectedSat(sat)}
                          className="hover:bg-slate-800/40 cursor-pointer transition-colors"
                        >
                          <td className={`py-2 px-3 font-bold ${textColor}`}>
                            <div className="flex items-center gap-2">
                              <ConstellationSymbol
                                constellation={sat.constellation}
                                used={sat.usedInFix}
                                size={10}
                              />
                              <span>{formatSatelliteTableName(sat)}</span>
                            </div>
                          </td>
                          <td className={`py-2 px-2 ${textColor}`}>{sat.band}</td>
                          <td className={`py-2 px-2 text-right ${textColor}`}>
                            {Math.round(sat.elevation)}°
                          </td>
                          <td className={`py-2 px-2 text-right ${textColor}`}>
                            {Math.round(sat.azimuth)}°
                          </td>
                          <td className={`py-2 px-2 text-center ${textColor}`}>{statusCode}</td>
                          <td className={`py-2 px-3 text-right font-bold ${textColor}`}>
                            <div className="inline-flex flex-col items-end w-12">
                              <span>{Math.round(sat.cn0)}</span>
                              <div className="w-full h-[3px] bg-slate-800 rounded-full overflow-hidden mt-0.5">
                                <div
                                  className={`h-full ${sat.usedInFix ? 'bg-emerald-400' : 'bg-indigo-400'}`}
                                  style={{ width: `${barPct}%` }}
                                />
                              </div>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-xs text-slate-400">
                        {sourceType === 'native_android'
                          ? 'Searching for GNSS satellites in view. Ensure Location is ON and clear sky view is available.'
                          : 'No satellite stream active. Enable Web Sky Preview in Settings or connect Android APK / USB NMEA GNSS.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* GPS Settings Modal (Inside GPS Tab) */}
      {showSettings && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowSettings(false)}
        >
          <div
            className={`w-full max-w-md rounded-2xl border p-5 shadow-2xl flex flex-col gap-5 ${
              isNightMode ? 'bg-zinc-950 border-red-800 text-red-100' : 'bg-slate-900 border-slate-700 text-slate-100'
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <Settings className="w-4 h-4 text-cyan-400" />
                <h2 className="text-base font-bold text-white">GPS Status Settings</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-slate-800"
                aria-label="Close Settings"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 1. Unit System */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-slate-300">
                Units (Speed & Altitude / Error)
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'metric', title: 'Metric', sub: 'km/h · m' },
                    { id: 'imperial', title: 'Imperial', sub: 'mph · ft' },
                    { id: 'nautical', title: 'Nautical', sub: 'kts · m' },
                  ] as const
                ).map((u) => {
                  const active = unitSystem === u.id;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => onUnitSystemChange(u.id)}
                      className={`min-h-[52px] px-3 py-2 rounded-xl border text-left transition-colors flex flex-col justify-center ${
                        active
                          ? 'bg-cyan-500/15 border-cyan-400 text-white'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      <span className="text-xs font-bold">{u.title}</span>
                      <span className="text-[11px] font-mono opacity-80">{u.sub}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Positioning Constellation Source */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-slate-300">
                Positioning GNSS Constellation
              </label>
              <p className="text-[11px] text-slate-400">
                Select which satellite network computes your position fix, DOP, and sky plot. AUTO uses all visible constellations (device default).
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {(
                  [
                    { id: 'AUTO', title: 'AUTO', sub: 'All (Default)' },
                    { id: 'GPS', title: 'GPS', sub: 'USA Navstar' },
                    { id: 'GAL', title: 'GAL', sub: 'Europe Galileo' },
                    { id: 'BEIDOU', title: 'BEIDOU', sub: 'China BDS' },
                    { id: 'GLONASS', title: 'GLONASS', sub: 'Russia' },
                  ] as const
                ).map((c) => {
                  const active = constellationMode === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => onConstellationModeChange(c.id)}
                      className={`min-h-[48px] px-3 py-2 rounded-xl border text-left transition-colors flex items-center justify-between gap-2 ${
                        active
                          ? 'bg-cyan-500/15 border-cyan-400 text-white'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      <div>
                        <div className="text-xs font-mono font-bold">{c.title}</div>
                        <div className="text-[10px] opacity-75">{c.sub}</div>
                      </div>
                      {active && <Check className="w-4 h-4 text-cyan-400 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. Sky Radar Orientation & Coordinate Format */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">Sky Orientation</label>
                <div className="flex p-1 bg-slate-950 rounded-xl border border-slate-800">
                  <button
                    type="button"
                    onClick={() => setSkyOrientation('heading')}
                    className={`flex-1 py-2 text-xs font-semibold rounded-lg transition-colors ${
                      skyOrientation === 'heading' ? 'bg-cyan-500 text-slate-950' : 'text-slate-400'
                    }`}
                  >
                    Heading-Up
                  </button>
                  <button
                    type="button"
                    onClick={() => setSkyOrientation('north')}
                    className={`flex-1 py-2 text-xs font-semibold rounded-lg transition-colors ${
                      skyOrientation === 'north' ? 'bg-cyan-500 text-slate-950' : 'text-slate-400'
                    }`}
                  >
                    North-Up
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">Coord Format</label>
                <div className="flex p-1 bg-slate-950 rounded-xl border border-slate-800">
                  {(['DDM', 'DMS', 'DD'] as CoordFormat[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setCoordFormat(fmt)}
                      className={`flex-1 py-2 text-xs font-mono font-bold rounded-lg transition-colors ${
                        coordFormat === fmt ? 'bg-cyan-500 text-slate-950' : 'text-slate-400'
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 4. Web Browser Sky Preview Toggle (Only shown outside native Android & USB NMEA) */}
            {sourceType !== 'native_android' && sourceType !== 'usb_nmea' && (
              <div className="flex items-center justify-between pt-3 border-t border-slate-800">
                <div className="pr-3">
                  <div className="text-xs font-semibold text-white">Web Browser Sky Preview</div>
                  <div className="text-[11px] text-slate-400">
                    Browsers hide raw satellite PRNs; preview multi-constellation sky view until opened in Android APK or USB GNSS.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setBrowserPreviewEnabled(!browserPreviewEnabled)}
                  className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors shrink-0 ${
                    browserPreviewEnabled
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {browserPreviewEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowSettings(false)}
              className="w-full min-h-[44px] rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-sm transition-colors"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
