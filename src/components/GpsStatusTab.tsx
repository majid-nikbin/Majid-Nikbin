import React, { useMemo, useRef, useState } from 'react';
import {
  LocateFixed,
  RefreshCw,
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
    effectiveGps,
    constellationFixValid,
    detectedConstellations,
    isHardwareScanning,
    browserPreviewEnabled,
    setBrowserPreviewEnabled,
  } = gnssState;

  const safeTrueHeading = Number.isFinite(compass.trueHeading) ? compass.trueHeading : 0;
  const activeHeading = ((Math.round(safeTrueHeading) % 360) + 360) % 360;
  const activeCardinal = headingToCardinal(safeTrueHeading);

  // Unwrap continuous rotation angle so passing 0°/360° never triggers a 360° spin jump
  const desiredSkyRotation = skyOrientation === 'heading' ? -safeTrueHeading : 0;
  const continuousSkyRotationRef = useRef<number>(desiredSkyRotation);
  const rotationDelta = ((((desiredSkyRotation - continuousSkyRotationRef.current) % 360) + 540) % 360) - 180;
  continuousSkyRotationRef.current += rotationDelta;
  const skyRotation = continuousSkyRotationRef.current;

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

  const availableConstellationOptions = useMemo(() => {
    const meta: Record<GnssConstellationMode, { title: string; sub: string }> = {
      AUTO: { title: 'AUTO', sub: 'All (App Default)' },
      GPS: { title: 'GPS', sub: 'USA Navstar' },
      GAL: { title: 'GAL', sub: 'Europe Galileo' },
      BEIDOU: { title: 'BEIDOU', sub: 'China BDS' },
      GLONASS: { title: 'GLONASS', sub: 'Russia' },
    };

    const list: Array<{ id: GnssConstellationMode; title: string; sub: string; unsupported?: boolean }> = [
      { id: 'AUTO', ...meta.AUTO },
    ];

    const hwSet = new Set(detectedConstellations);
    const ordered: GnssConstellationMode[] = ['GPS', 'GAL', 'BEIDOU', 'GLONASS'];

    for (const id of ordered) {
      if (hwSet.has(id)) {
        list.push({ id, ...meta[id] });
      } else if (id === constellationMode && id !== 'AUTO') {
        list.push({ id, title: meta[id].title, sub: 'Not detected on receiver', unsupported: true });
      }
    }

    return list;
  }, [detectedConstellations, constellationMode]);

  const tableFilterTabs = useMemo(() => {
    const tabs: Array<{ id: 'ALL' | 'GPS' | 'GALILEO' | 'BEIDOU' | 'GLONASS'; label: string }> = [
      { id: 'ALL', label: `All (${constellationCounts.ALL})` },
    ];
    const hwSet = new Set(detectedConstellations);
    if (hwSet.has('GPS') || constellationCounts.GPS > 0) {
      tabs.push({ id: 'GPS', label: `GPS (${constellationCounts.GPS})` });
    }
    if (hwSet.has('GAL') || constellationCounts.GALILEO > 0) {
      tabs.push({ id: 'GALILEO', label: `GAL (${constellationCounts.GALILEO})` });
    }
    if (hwSet.has('BEIDOU') || constellationCounts.BEIDOU > 0) {
      tabs.push({ id: 'BEIDOU', label: `BDS (${constellationCounts.BEIDOU})` });
    }
    if (hwSet.has('GLONASS') || constellationCounts.GLONASS > 0) {
      tabs.push({ id: 'GLONASS', label: `GLO (${constellationCounts.GLONASS})` });
    }
    return tabs;
  }, [detectedConstellations, constellationCounts]);

  const surfaceClass = isNightMode
    ? 'bg-zinc-950/90 border-red-900/50 text-red-100'
    : 'bg-slate-900/70 border-slate-800 text-slate-200';

  const dividerColor = isNightMode ? 'border-red-900/40' : 'border-slate-800';
  const labelTextClass = isNightMode ? 'text-red-400/80' : 'text-amber-300/90';

  return (
    <div className="flex flex-col gap-4">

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
          {/* Top Heading Readout, Small Settings Icon & Sky-View Radar */}
          <div className="relative flex flex-col items-center">
            {/* Top Left Heading / Center Fixed Settings Icon / Top Right Cardinal */}
            <div className="w-full grid grid-cols-[1fr_auto_1fr] items-start px-1 mb-1 z-10">
              <div className="flex flex-col pointer-events-none min-w-0">
                <span className="text-3xl sm:text-4xl font-mono font-bold text-white tabular-nums leading-none">
                  {activeHeading.toString().padStart(3, '0')}°
                </span>
                <span className="text-[11px] font-mono text-slate-400 mt-1 truncate">
                  {skyOrientation === 'heading' ? 'HDG UP' : 'NORTH UP'}
                  {constellationMode !== 'AUTO' ? ` · ${constellationMode}` : ''}
                </span>
              </div>

              <button
                id="btn-gps-radar-settings"
                type="button"
                onClick={() => setShowSettings(true)}
                aria-label="GPS Settings"
                title="GPS Settings (Units & GNSS Constellation)"
                className={`w-10 h-10 rounded-xl border flex items-center justify-center transition-colors shrink-0 cursor-pointer justify-self-center ${
                  isNightMode
                    ? 'bg-red-950/80 border-red-800/70 text-red-300 hover:bg-red-900'
                    : 'bg-slate-800/80 border-slate-700 text-cyan-300 hover:bg-slate-700 hover:text-white'
                }`}
              >
                <Settings className="w-4 h-4" />
              </button>

              <div className="text-right pointer-events-none min-w-0">
                <span className="text-3xl sm:text-4xl font-mono font-bold text-white leading-none">
                  {activeCardinal}
                </span>
              </div>
            </div>

            {/* Circular Sky-View Polar Radar SVG */}
            <div className="w-full max-w-[348px] aspect-square relative flex items-center justify-center">
              <svg
                viewBox="0 0 360 360"
                className="w-full h-full select-none overflow-visible"
                aria-label="GNSS Satellite Sky View Radar"
              >
                <defs>
                  <radialGradient id="gnss-sky-grad" cx="50%" cy="50%" r="52%">
                    <stop offset="0%" stopColor={isNightMode ? '#2b0909' : '#0f1f3a'} />
                    <stop offset="65%" stopColor={isNightMode ? '#140404' : '#070f20'} />
                    <stop offset="100%" stopColor={isNightMode ? '#090202' : '#020617'} />
                  </radialGradient>
                  <filter id="sat-active-glow" x="-50%" y="-50%" width="200%" height="200%">
                    <feGaussianBlur stdDeviation="2.2" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

                {/* Fixed Outer Instrument Bezel Ring & Top Lubber Pointer */}
                <circle
                  cx={cx}
                  cy={cy}
                  r={horizonR + 5}
                  fill="none"
                  stroke={isNightMode ? '#7f1d1d' : '#1e293b'}
                  strokeWidth={1.5}
                />
                <polygon
                  points={`${cx},${cy - horizonR - 3} ${cx - 5.5},${cy - horizonR - 12} ${cx + 5.5},${cy - horizonR - 12}`}
                  fill={isNightMode ? '#f87171' : '#22d3ee'}
                />
                <line
                  x1={cx}
                  y1={cy - horizonR - 3}
                  x2={cx}
                  y2={cy - horizonR + 6}
                  stroke={isNightMode ? '#f87171' : '#22d3ee'}
                  strokeWidth={2}
                  strokeLinecap="round"
                />

                {/* Rotating Sky Sphere Group */}
                <g
                  style={{
                    transform: `rotate(${skyRotation}deg)`,
                    transformOrigin: '50% 50%',
                    transformBox: 'view-box',
                    transition: 'transform 160ms cubic-bezier(0.16, 1, 0.3, 1)',
                  }}
                >
                  {/* Sky Backdrop & Outer Horizon Ring */}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={horizonR}
                    fill="url(#gnss-sky-grad)"
                    stroke={isNightMode ? '#b91c1c' : '#d97706'}
                    strokeOpacity={0.85}
                    strokeWidth={1.75}
                  />

                  {/* Perimeter 5° / 15° / 30° Precision Degree Ticks */}
                  {Array.from({ length: 72 }, (_, idx) => {
                    const deg = idx * 5;
                    const rad = ((deg - 90) * Math.PI) / 180;
                    const isMajor = deg % 30 === 0;
                    const isMid = deg % 15 === 0;
                    const inner = horizonR - (isMajor ? 7 : isMid ? 4.5 : 2.5);
                    return (
                      <line
                        key={`tick-${deg}`}
                        x1={cx + inner * Math.cos(rad)}
                        y1={cy + inner * Math.sin(rad)}
                        x2={cx + horizonR * Math.cos(rad)}
                        y2={cy + horizonR * Math.sin(rad)}
                        stroke={isNightMode ? '#ef4444' : '#f59e0b'}
                        strokeOpacity={isMajor ? 0.8 : isMid ? 0.5 : 0.28}
                        strokeWidth={isMajor ? 1.4 : 0.9}
                      />
                    );
                  })}

                  {/* Elevation Rings (30°, 60°, and 82° Zenith Ring) */}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={(horizonR * 2) / 3}
                    fill="none"
                    stroke={isNightMode ? '#dc2626' : '#d97706'}
                    strokeOpacity={0.48}
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={horizonR / 3}
                    fill="none"
                    stroke={isNightMode ? '#dc2626' : '#d97706'}
                    strokeOpacity={0.48}
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={12}
                    fill="none"
                    stroke={isNightMode ? '#991b1b' : '#475569'}
                    strokeOpacity={0.45}
                    strokeWidth={0.8}
                  />

                  {/* Radial Azimuth Spokes (every 30°) */}
                  {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((deg) => {
                    const rad = ((deg - 90) * Math.PI) / 180;
                    const x2 = cx + horizonR * Math.cos(rad);
                    const y2 = cy + horizonR * Math.sin(rad);
                    const isCardinal = deg % 90 === 0;
                    return (
                      <line
                        key={deg}
                        x1={cx}
                        y1={cy}
                        x2={x2}
                        y2={y2}
                        stroke={isNightMode ? '#b91c1c' : '#d97706'}
                        strokeOpacity={isCardinal ? 0.42 : 0.16}
                        strokeWidth={isCardinal ? 1.1 : 0.8}
                      />
                    );
                  })}

                  {/* Elevation Degree Labels */}
                  <text
                    x={cx + 4}
                    y={cy - (horizonR * 2) / 3 + 11}
                    fill={isNightMode ? '#f87171' : '#fbbf24'}
                    fillOpacity={0.85}
                    fontSize="9.5"
                    fontWeight="600"
                    fontFamily="monospace"
                  >
                    30°
                  </text>
                  <text
                    x={cx + 4}
                    y={cy - horizonR / 3 + 11}
                    fill={isNightMode ? '#f87171' : '#fbbf24'}
                    fillOpacity={0.85}
                    fontSize="9.5"
                    fontWeight="600"
                    fontFamily="monospace"
                  >
                    60°
                  </text>

                  {/* Magnetic North (MN) indicator offset by variation */}
                  <g transform={`rotate(${magVariation} ${cx} ${cy})`}>
                    <line
                      x1={cx}
                      y1={cy - horizonR}
                      x2={cx}
                      y2={cy - horizonR - 6}
                      stroke="#cbd5e1"
                      strokeOpacity={0.7}
                      strokeWidth={1.2}
                    />
                    <text
                      x={cx}
                      y={cy - horizonR - 11}
                      textAnchor="middle"
                      fill="#94a3b8"
                      fontSize="9"
                      fontWeight="bold"
                      fontFamily="monospace"
                      transform={`rotate(${-skyRotation - magVariation} ${cx} ${cy - horizonR - 12})`}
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
                    const dist = horizonR + 16;
                    const tx = cx + dist * Math.cos(rad);
                    const ty = cy + dist * Math.sin(rad);
                    return (
                      <text
                        key={c.label}
                        x={tx}
                        y={ty}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={c.label === 'N' ? '#ef4444' : c.main ? '#f1f5f9' : '#94a3b8'}
                        fontSize={c.main ? '13' : '10'}
                        fontWeight="bold"
                        fontFamily="monospace"
                        transform={`rotate(${-skyRotation} ${tx} ${ty})`}
                      >
                        {c.label}
                      </text>
                    );
                  })}

                  {/* Beveled North / South Compass Needle */}
                  <line
                    x1={cx}
                    y1={cy + horizonR - 3}
                    x2={cx}
                    y2={cy - horizonR + 3}
                    stroke="#38bdf8"
                    strokeOpacity={0.22}
                    strokeWidth={1.2}
                  />
                  {/* North Red Half-Bevels */}
                  <polygon
                    points={`${cx},${cy - 44} ${cx},${cy} ${cx - 6.5},${cy}`}
                    fill="#ef4444"
                    fillOpacity={0.92}
                  />
                  <polygon
                    points={`${cx},${cy - 44} ${cx + 6.5},${cy} ${cx},${cy}`}
                    fill="#b91c1c"
                    fillOpacity={0.92}
                  />
                  {/* South Blue Half-Bevels */}
                  <polygon
                    points={`${cx},${cy + 44} ${cx},${cy} ${cx - 6.5},${cy}`}
                    fill="#3b82f6"
                    fillOpacity={0.88}
                  />
                  <polygon
                    points={`${cx},${cy + 44} ${cx + 6.5},${cy} ${cx},${cy}`}
                    fill="#1d4ed8"
                    fillOpacity={0.88}
                  />
                  {/* Center Compass Pivot Ring */}
                  <circle cx={cx} cy={cy} r={4} fill="#0f172a" stroke="#e2e8f0" strokeWidth={1.2} />
                  {/* Rim North / South Arrowheads */}
                  <polygon
                    points={`${cx},${cy - horizonR + 1} ${cx - 5.5},${cy - horizonR + 10} ${cx + 5.5},${cy - horizonR + 10}`}
                    fill="#ef4444"
                  />
                  <polygon
                    points={`${cx},${cy + horizonR - 1} ${cx - 5.5},${cy + horizonR - 10} ${cx + 5.5},${cy + horizonR - 10}`}
                    fill="#3b82f6"
                  />

                  {/* Satellite Markers with High-Contrast Backdrop Halo */}
                  {filteredSatellites.map((sat) => {
                    const pos = projectSatellite(sat);
                    const color = sat.usedInFix
                      ? '#22c55e'
                      : sat.cn0 >= 20
                      ? '#60a5fa'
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
                        filter={sat.usedInFix ? 'url(#sat-active-glow)' : undefined}
                      >
                        {isSelected && (
                          <circle r={12} fill="rgba(6, 182, 212, 0.14)" stroke="#22d3ee" strokeWidth={1.6} />
                        )}
                        <circle r={12} fill="transparent" />

                        {sat.constellation === 'GLONASS' ? (
                          <rect
                            x={-4.8}
                            y={-4.8}
                            width={9.6}
                            height={9.6}
                            fill={color}
                            stroke="#020617"
                            strokeWidth={1.2}
                            rx={1.5}
                          />
                        ) : sat.constellation === 'GALILEO' ? (
                          <g strokeLinecap="round">
                            <line x1={0} y1={-6} x2={0} y2={6} stroke="#020617" strokeWidth={3.8} />
                            <line x1={-6} y1={0} x2={6} y2={0} stroke="#020617" strokeWidth={3.8} />
                            <line x1={0} y1={-5.5} x2={0} y2={5.5} stroke={color} strokeWidth={2.2} />
                            <line x1={-5.5} y1={0} x2={5.5} y2={0} stroke={color} strokeWidth={2.2} />
                          </g>
                        ) : sat.constellation === 'BEIDOU' ? (
                          <g strokeLinecap="round">
                            <line x1={-5} y1={-5} x2={5} y2={5} stroke="#020617" strokeWidth={3.8} />
                            <line x1={5} y1={-5} x2={-5} y2={5} stroke="#020617" strokeWidth={3.8} />
                            <line x1={-4.5} y1={-4.5} x2={4.5} y2={4.5} stroke={color} strokeWidth={2.2} />
                            <line x1={4.5} y1={-4.5} x2={-4.5} y2={4.5} stroke={color} strokeWidth={2.2} />
                          </g>
                        ) : sat.constellation === 'QZSS' || sat.constellation === 'SBAS' ? (
                          <polygon
                            points="0,-5.8 5.8,0 0,5.8 -5.8,0"
                            fill="#020617"
                            stroke={color}
                            strokeWidth={1.8}
                          />
                        ) : (
                          <circle r={5.2} fill={color} stroke="#020617" strokeWidth={1.2} />
                        )}

                        <text
                          x={7.5}
                          y={3.5}
                          fill={sat.usedInFix ? '#86efac' : '#e2e8f0'}
                          stroke="#020617"
                          strokeWidth={2.4}
                          paintOrder="stroke"
                          fontSize="10"
                          fontWeight="700"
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
                  {typeof errorValue === 'number' && Number.isFinite(errorValue) ? errorValue.toFixed(1) : '--'}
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
          {/* Telemetry Readout Grid (Speed, Altitude, Last Fix UTC, Lat/Lon) */}
          <div className={`rounded-2xl border overflow-hidden ${surfaceClass}`}>
            {/* Row 1: Speed, Altitude MSL, Last fix (UTC) */}
            <div className={`grid grid-cols-3 border-b ${dividerColor}`}>
              <div className={`p-3.5 sm:p-4 text-center border-r ${dividerColor}`}>
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Speed ({speedUnit})
                </div>
                <div className="text-xl sm:text-3xl font-mono font-bold text-white tabular-nums">
                  {typeof speedValue === 'number' && Number.isFinite(speedValue)
                    ? unitSystem === 'nautical'
                      ? speedValue.toFixed(1)
                      : Math.round(speedValue).toString()
                    : '0'}
                </div>
              </div>

              <div className={`p-3.5 sm:p-4 text-center border-r ${dividerColor}`}>
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Altitude ({altUnit}) MSL
                </div>
                <div className="text-xl sm:text-3xl font-mono font-bold text-white tabular-nums">
                  {typeof altitudeValue === 'number' && Number.isFinite(altitudeValue) ? altitudeValue.toFixed(1) : '---.-'}
                </div>
              </div>

              <div className="p-3.5 sm:p-4 text-center">
                <div className={`text-[11px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Last fix (UTC)
                </div>
                <div className="text-lg sm:text-3xl font-mono font-bold text-white tabular-nums">
                  {formatLastFixUtc(effectiveGps.timestamp)}
                </div>
              </div>
            </div>

            {/* Row 2: Latitude (Left) & Longitude (Right) side-by-side on one row */}
            <div className="grid grid-cols-2">
              <div className={`px-2 py-3 sm:p-4 text-center border-r ${dividerColor} min-w-0`}>
                <div className={`text-[10px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Latitude ({coordFormat})
                </div>
                <div className="text-[13px] sm:text-xl font-mono font-bold text-white tabular-nums whitespace-nowrap">
                  {formatCoord(effectiveGps.latitude, false)}
                </div>
              </div>

              <div className="px-2 py-3 sm:p-4 text-center min-w-0">
                <div className={`text-[10px] sm:text-xs font-medium mb-1 ${labelTextClass}`}>
                  Longitude ({coordFormat})
                </div>
                <div className="text-[13px] sm:text-xl font-mono font-bold text-white tabular-nums whitespace-nowrap">
                  {formatCoord(effectiveGps.longitude, true)}
                </div>
              </div>
            </div>
          </div>

          {/* Satellite List Table */}
          <div className={`rounded-2xl border flex flex-col overflow-hidden ${surfaceClass}`}>
            {/* Constellation Filter Tabs (Filtered dynamically to hardware-detected constellations) */}
            <div className={`px-4 py-2.5 border-b ${dividerColor} flex flex-wrap items-center justify-between gap-2`}>
              <span className="text-xs font-semibold text-slate-300">
                Tracked Satellites
              </span>
              <div className="flex items-center gap-1 p-1 bg-slate-950 rounded-lg border border-slate-800 overflow-x-auto">
                {tableFilterTabs.map((tab) => (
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

            {/* 2. Positioning Constellation Source (App-Wide Default) */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-slate-300">
                App-Wide GNSS Positioning Source
              </label>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Sets the default satellite constellation used across the entire app (GPS, Nav, Chart, and NMEA Output). <strong className="text-slate-200">AUTO</strong> is the system default using all available constellations. Only constellations detected by your device hardware are listed below.
              </p>

              {isHardwareScanning && (
                <div className="text-[11px] font-mono text-amber-300 bg-amber-950/40 border border-amber-500/30 rounded-lg px-2.5 py-1.5">
                  Scanning device GNSS hardware for supported constellations...
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {availableConstellationOptions.map((c) => {
                  const active = constellationMode === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => onConstellationModeChange(c.id)}
                      className={`min-h-[48px] px-3 py-2 rounded-xl border text-left transition-colors flex items-center justify-between gap-2 ${
                        active
                          ? c.unsupported
                            ? 'bg-amber-500/15 border-amber-400 text-amber-200'
                            : 'bg-cyan-500/15 border-cyan-400 text-white'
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

              {detectedConstellations.length > 0 && (
                <div className="text-[10px] font-mono text-slate-400">
                  Hardware detected: {detectedConstellations.join(' · ')}
                </div>
              )}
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

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onRequestGps}
                className="min-h-[44px] px-4 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-cyan-300 flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0"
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
                onClick={() => setShowSettings(false)}
                className="flex-1 min-h-[44px] rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-sm transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
