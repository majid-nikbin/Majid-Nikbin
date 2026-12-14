import React, { useRef, useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { 
  Plus, 
  Minus, 
  Crosshair, 
  Compass, 
  MapPin, 
  MapPinPlus,
  Undo2,
  X,
  Layers, 
  Navigation2, 
  LocateFixed,
  Maximize,
  Maximize2,
  Minimize2,
  Waves,
  Anchor,
  Tag,
  Flag,
  AlertTriangle,
  Radio,
  Clock,
  Gauge,
  Navigation,
  Globe,
  Wifi,
  WifiOff,
  Flame,
  Zap,
  Activity,
  Wind,
  Download,
  DownloadCloud,
  Loader2,
  HardDrive,
  Trash2,
  CheckCircle2,
  Database,
  Search,
  Sparkles,
  Square,
  RefreshCw,
  RotateCcw,
  RotateCw
} from 'lucide-react';
import { GpsData, CompassData, MarineRoute, Waypoint, NavigationSession, UserTag, WorkingAreaRecord } from '../types';
import { UserTagModal } from './UserTagModal';
import { 
  WORLD_LANDMASSES, 
  INLAND_WATER_BODIES,
  BATHYMETRY_CONTOURS, 
  NAUTICAL_SOUNDINGS,
  MARINE_PLACE_LABELS,
  MARINE_LIGHTHOUSES,
  SHIPPING_LANES_TSS,
  MARINE_ANCHORAGES,
  MARINE_HAZARDS,
  MARINE_OIL_PLATFORMS,
  MARINE_BUOYS,
  SUBMARINE_PIPELINES_AND_CABLES,
  TIDAL_STREAM_VECTORS,
  MarinePlaceLabel,
  MarineLighthouse,
  MarineOilPlatform,
  MarineBuoy
} from '../utils/marineMapData';
import { 
  formatMarineDDM, 
  calculateDistanceNm, 
  calculateBearing,
  formatHeadingDeg,
  formatEta,
  headingToCardinal
} from '../utils/geo';
import {
  LiveTileProvider,
  LIVE_TILE_PROVIDERS,
  renderLiveMapTiles,
  renderOpenSeaMapOverlay,
  getSavedCustomTileUrl,
  saveCustomTileUrl,
  getCachedTileStats,
  clearTileCache,
  preCacheAreaTiles,
  preCacheCurrentViewport,
  subscribeTileCacheUpdates,
  updateGlobalMarineMap,
  warmTileCacheIndex,
  preloadBaseRegionalTiles,
  refreshCachedSeamarkTiles,
  getSeamarkSyncInfo
} from '../utils/marineTileLoader';
import {
  initVectorMapStore,
  updateVectorMapStore,
  getVectorMapMeta,
  subscribeVectorMapMeta,
  VectorMapMeta
} from '../utils/vectorMapStore';

// Pre-computed static datasets (zero per-frame sorting/filtering overhead)
const SORTED_NAUTICAL_SOUNDINGS = [...NAUTICAL_SOUNDINGS].sort((a, b) => a.depthMeters - b.depthMeters);
const SPECIAL_ISLAND_LANDMASSES = WORLD_LANDMASSES.filter(
  (l) => l.name.includes('Ashuradeh') || l.name.includes('Ogurchinskiy') || l.name.includes('Snake Island')
);
const getChartDpr = () => (typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1);

interface OfflineMarineChartProps {
  gps: GpsData;
  compass: CompassData;
  activeRoute: MarineRoute | null;
  targetWaypoint: Waypoint | null;
  navigationSession: NavigationSession;
  isNightMode?: boolean;
  onMapClickAddWaypoint?: (lat: number, lon: number) => void;
  isAddWaypointMode?: boolean;
  onToggleAddWaypointMode?: () => void;
  onClearLastWaypoint?: () => void;
  onSelectWaypoint?: (wp: Waypoint) => void;
  onStartNavigation?: (target?: Waypoint | { id?: string; latitude: number; longitude: number; name: string }) => void;
  onStopNavigation?: () => void;
  headingMode?: 'gps' | 'compass';
  onHeadingModeChange?: (mode: 'gps' | 'compass') => void;
  isActive?: boolean;
}

export const OfflineMarineChart: React.FC<OfflineMarineChartProps> = ({
  gps,
  compass,
  activeRoute,
  targetWaypoint,
  navigationSession,
  isNightMode = false,
  onMapClickAddWaypoint,
  isAddWaypointMode = false,
  onToggleAddWaypointMode,
  onClearLastWaypoint,
  onSelectWaypoint,
  onStartNavigation,
  onStopNavigation,
  headingMode: headingModeProp,
  onHeadingModeChange: onHeadingModeChangeProp,
  isActive = true,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const flagClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const waypointCount = activeRoute?.waypoints?.length || 0;

  const handleClearLastWaypoint = () => {
    if (onClearLastWaypoint) {
      onClearLastWaypoint();
    }
  };

  // Heading mode state: 'gps' (Course Over Ground, default) or 'compass' (Magnetic sensor)
  const [internalHeadingMode, setInternalHeadingMode] = useState<'gps' | 'compass'>(() => {
    try {
      const saved = localStorage.getItem('mariner_chart_heading_mode_v2');
      if (saved === 'gps' || saved === 'compass') return saved;
    } catch (e) {}
    return 'gps';
  });

  const activeHeadingMode = headingModeProp ?? internalHeadingMode;
  const setHeadingMode = (mode: 'gps' | 'compass') => {
    setInternalHeadingMode(mode);
    try {
      localStorage.setItem('mariner_chart_heading_mode_v2', mode);
    } catch (e) {}
    if (onHeadingModeChangeProp) onHeadingModeChangeProp(mode);
  };

  // Vessel real or reference coordinates (Default Kish Island area)
  const vesselLon = gps.longitude !== null ? gps.longitude : 53.9900;
  const vesselLat = gps.latitude !== null ? gps.latitude : 26.5400;

  // Center state in geographic coordinates [lon, lat]
  const [center, setCenter] = useState<[number, number]>([vesselLon, vesselLat]);

  // Zoom level: 5 = world view, 800 = harbor close-up
  const [zoom, setZoom] = useState<number>(55);
  const [autoFollowVessel, setAutoFollowVessel] = useState<boolean>(true);
  const [cursorCoords, setCursorCoords] = useState<{ lat: number; lon: number } | null>(null);

  // Map Orientation: 'north-up' (normal), 'free' (custom two-finger rotation during navigation)
  const [mapOrientation, setMapOrientation] = useState<'north-up' | 'head-up' | 'free'>('north-up');
  const [customRotationDeg, setCustomRotationDeg] = useState<number>(0);

  // Vessel Screen Placement: 'center' (default), 'forward', or 'custom' (dragged by operator)
  const [vesselPlacement, setVesselPlacement] = useState<'center' | 'forward' | 'custom'>('center');
  const [customAnchorOffset, setCustomAnchorOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [navHintMessage, setNavHintMessage] = useState<string | null>(null);
  
  // Full Screen State
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  // Map Mode: High-Resolution Marine Tiles (Google/OSM/ESRI with persistent offline cache) vs Pure Vector Nautical Chart
  const [mapMode, setMapMode] = useState<'high_res' | 'vector'>(() => {
    try {
      const saved = localStorage.getItem('mariner_map_mode_v3');
      if (saved === 'high_res' || saved === 'vector') return saved;
    } catch (e) {}
    return 'high_res';
  });

  const [liveProvider, setLiveProvider] = useState<LiveTileProvider>(() => {
    try {
      const saved = localStorage.getItem('mariner_live_provider_v3') as LiveTileProvider;
      if (saved && LIVE_TILE_PROVIDERS.some(p => p.id === saved)) return saved;
    } catch (e) {}
    return 'google_hybrid';
  });

  const [customTileUrlInput, setCustomTileUrlInput] = useState<string>(() => getSavedCustomTileUrl());
  const [showLiveSeamarks, setShowLiveSeamarks] = useState<boolean>(true);
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);

  // Persistent Offline Tile Cache Statistics & Pre-caching state
  const [cacheStats, setCacheStats] = useState<{ count: number; estimatedMb: number }>({ count: 0, estimatedMb: 0 });
  const [isPreCaching, setIsPreCaching] = useState<boolean>(false);
  const [preCacheProgress, setPreCacheProgress] = useState<{ done: number; total: number } | null>(null);
  const [preCacheSuccess, setPreCacheSuccess] = useState<string | null>(null);

  // Layer toggles
  const [showBathymetry, setShowBathymetry] = useState<boolean>(true);
  const [showGraticule, setShowGraticule] = useState<boolean>(true);
  const [showSoundings, setShowSoundings] = useState<boolean>(true);
  const [showPlaceLabels, setShowPlaceLabels] = useState<boolean>(true);
  const [showLighthouses, setShowLighthouses] = useState<boolean>(true);
  const [showShippingLanes, setShowShippingLanes] = useState<boolean>(true);
  const [showAnchorages, setShowAnchorages] = useState<boolean>(true);
  const [showHazards, setShowHazards] = useState<boolean>(true);
  const [showOilPlatforms, setShowOilPlatforms] = useState<boolean>(true);
  const [showBuoys, setShowBuoys] = useState<boolean>(true);
  const [showPipelines, setShowPipelines] = useState<boolean>(true);
  const [showTidalStreams, setShowTidalStreams] = useState<boolean>(true);
  const [showRangeRings, setShowRangeRings] = useState<boolean>(true);
  const [showLayersMenu, setShowLayersMenu] = useState<boolean>(false);

  // User Custom Tags & Places (Distinctive vibrant color pins and labels)
  const [userTags, setUserTags] = useState<UserTag[]>(() => {
    try {
      const saved = localStorage.getItem('mariner_user_tags_v1');
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });
  const [isTagModalOpen, setIsTagModalOpen] = useState<boolean>(false);
  const [tagToEdit, setTagToEdit] = useState<UserTag | null>(null);
  const [tagInitialCoords, setTagInitialCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [showUserTags, setShowUserTags] = useState<boolean>(true);
  const [isAddFlagMode, setIsAddFlagMode] = useState<boolean>(false);

  const handleToggleAddWaypointMode = useCallback(() => {
    if (isAddFlagMode) {
      setIsAddFlagMode(false);
    }
    if (onToggleAddWaypointMode) {
      onToggleAddWaypointMode();
    }
  }, [isAddFlagMode, onToggleAddWaypointMode]);

  const handleToggleAddFlagMode = useCallback(() => {
    setIsAddFlagMode((prev) => {
      const next = !prev;
      if (next && isAddWaypointMode && onToggleAddWaypointMode) {
        onToggleAddWaypointMode();
      }
      return next;
    });
  }, [isAddWaypointMode, onToggleAddWaypointMode]);

  // Touch & Drag tracking for smooth panning, inertia glide, and midpoint pinch-to-zoom
  const touchDistanceRef = useRef<number | null>(null);
  const lastPinchMidRef = useRef<{ x: number; y: number } | null>(null);
  const touchStartTimeRef = useRef<number>(0);
  const touchStartPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isDraggingRef = useRef<boolean>(false);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isPinchingRef = useRef<boolean>(false);
  const pinchEndTimeRef = useRef<number>(0);
  const autoReFollowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoomRef = useRef<number>(zoom);
  const centerRef = useRef<[number, number]>(center);
  const animPhaseRef = useRef<number>(0);
  const renderTriggerRef = useRef<number>(0);

  // On-demand 60fps frame scheduler, inertia momentum & animated zoom state
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const lastMoveSampleTimeRef = useRef<number>(0);
  const panVelocityRef = useRef<{ vx: number; vy: number }>({ vx: 0, vy: 0 });
  const zoomAnimRef = useRef<{
    startTime: number;
    duration: number;
    startZoom: number;
    targetZoom: number;
    anchorX: number;
    anchorY: number;
    anchorLon: number;
    anchorLat: number;
    followVessel: boolean;
  } | null>(null);
  const renderChartRef = useRef<() => void>(() => {});
  const isActiveRef = useRef<boolean>(isActive);
  isActiveRef.current = isActive;
  const wheelSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const lastValidGpsHeadingRef = useRef<number | null>(null);
  if (gps.heading !== null && !isNaN(gps.heading)) {
    lastValidGpsHeadingRef.current = gps.heading;
  }
  const validGpsHeading = (gps.heading !== null && !isNaN(gps.heading)) ? gps.heading : null;
  const currentHeading = activeHeadingMode === 'gps'
    ? (validGpsHeading ?? lastValidGpsHeadingRef.current ?? (compass.trueHeading || compass.magneticHeading || 0))
    : (compass.trueHeading || compass.magneticHeading || validGpsHeading || 0);
  const currentHeadingRef = useRef<number>(currentHeading);
  currentHeadingRef.current = currentHeading;

  const mapOrientationRef = useRef<'north-up' | 'head-up' | 'free'>(mapOrientation);
  const customRotationDegRef = useRef<number>(customRotationDeg);
  const vesselPlacementRef = useRef<'center' | 'forward' | 'custom'>(vesselPlacement);
  const customAnchorOffsetRef = useRef<{ x: number; y: number }>(customAnchorOffset);
  const mapRotationRadRef = useRef<number>(0);
  const screenAnchorOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const touchAngleRef = useRef<number | null>(null);
  const navigationSessionRef = useRef<NavigationSession>(navigationSession);
  useEffect(() => {
    navigationSessionRef.current = navigationSession;
  }, [navigationSession]);

  useEffect(() => {
    mapOrientationRef.current = mapOrientation;
  }, [mapOrientation]);

  useEffect(() => {
    customRotationDegRef.current = customRotationDeg;
  }, [customRotationDeg]);

  useEffect(() => {
    vesselPlacementRef.current = vesselPlacement;
  }, [vesselPlacement]);

  useEffect(() => {
    customAnchorOffsetRef.current = customAnchorOffset;
  }, [customAnchorOffset]);

  // Keep zoom and center refs in sync without overriding active gestures/animations
  useEffect(() => {
    if (!zoomAnimRef.current && !isPinchingRef.current) {
      zoomRef.current = zoom;
    }
  }, [zoom]);

  useEffect(() => {
    if (
      !isDraggingRef.current &&
      !isPinchingRef.current &&
      !zoomAnimRef.current &&
      Math.abs(panVelocityRef.current.vx) < 0.01 &&
      Math.abs(panVelocityRef.current.vy) < 0.01
    ) {
      centerRef.current = center;
    }
  }, [center]);

  // Synchronize autoFollowVessel and vessel position refs to eliminate stale closure glitches
  const autoFollowVesselRef = useRef<boolean>(autoFollowVessel);
  useEffect(() => {
    autoFollowVesselRef.current = autoFollowVessel;
  }, [autoFollowVessel]);

  const vesselLonRef = useRef<number>(vesselLon);
  const vesselLatRef = useRef<number>(vesselLat);
  useEffect(() => {
    vesselLonRef.current = vesselLon;
    vesselLatRef.current = vesselLat;
  }, [vesselLon, vesselLat]);

  // Persist Map Mode & Provider
  useEffect(() => {
    try {
      localStorage.setItem('mariner_map_mode_v3', mapMode);
    } catch (e) {}
  }, [mapMode]);

  useEffect(() => {
    try {
      localStorage.setItem('mariner_live_provider_v3', liveProvider);
    } catch (e) {}
  }, [liveProvider]);

  // Warm persistent CacheStorage index & lightweight regional base tiles (z=1..5) when Chart tab opens
  useEffect(() => {
    if (!isActive) return;
    warmTileCacheIndex();
    const activeProvider: LiveTileProvider = mapMode === 'high_res' ? liveProvider : 'google_terrain';
    preloadBaseRegionalTiles(centerRef.current[0], centerRef.current[1], activeProvider);

    const updateStats = () => {
      getCachedTileStats().then(setCacheStats);
    };
    updateStats();
    const unsub = subscribeTileCacheUpdates(updateStats);

    return () => {
      unsub();
    };
  }, [isActive, mapMode, liveProvider]);

  const [isUpdatingMap, setIsUpdatingMap] = useState<boolean>(false);
  const [updateProgress, setUpdateProgress] = useState<{ done: number; total: number } | null>(null);

  // Monitor network connectivity (Do NOT force switch away from high-res tiles when offline!)
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Handle Fullscreen Toggle using pure CSS full-viewport overlay
  const toggleFullscreen = () => {
    setIsFullscreen((prev) => !prev);
  };

  // Escape key handler for fullscreen exit
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen) {
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullscreen]);

  // Auto-center and continuously follow vessel when navigation is active or starts; reset to normal when stopped
  const prevIsNavigatingRef = useRef<boolean>(false);
  const hintTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (navigationSession.isNavigating) {
      if (!prevIsNavigatingRef.current) {
        // Navigation just started: Lock onto vessel & follow
        setAutoFollowVessel(true);
        autoFollowVesselRef.current = true;
        setCenter([vesselLon, vesselLat]);
        centerRef.current = [vesselLon, vesselLat];
        if (zoomRef.current < 25) {
          setZoom(55);
          zoomRef.current = 55;
        }

        // Show English hint on the map for 3 seconds then automatically disappear
        setNavHintMessage('Navigation Started: Use 2 fingers to rotate chart');
        if (hintTimeoutRef.current) clearTimeout(hintTimeoutRef.current);
        hintTimeoutRef.current = setTimeout(() => {
          setNavHintMessage(null);
        }, 3000);
      } else if (autoFollowVesselRef.current) {
        // Continuous navigation follow (NEVER reset or override user's selected zoom or custom placement!)
        setCenter([vesselLon, vesselLat]);
        centerRef.current = [vesselLon, vesselLat];
      }
    } else if (prevIsNavigatingRef.current) {
      // Navigation just STOPPED: Reset map to normal (North-Up, center vessel, zero rotation offset)
      if (hintTimeoutRef.current) {
        clearTimeout(hintTimeoutRef.current);
        hintTimeoutRef.current = null;
      }
      setNavHintMessage(null);
      setMapOrientation('north-up');
      mapOrientationRef.current = 'north-up';
      setCustomRotationDeg(0);
      customRotationDegRef.current = 0;
      mapRotationRadRef.current = 0;
      setVesselPlacement('center');
      vesselPlacementRef.current = 'center';
      setCustomAnchorOffset({ x: 0, y: 0 });
      customAnchorOffsetRef.current = { x: 0, y: 0 };
      screenAnchorOffsetRef.current = { x: 0, y: 0 };
      setCenter([vesselLon, vesselLat]);
      centerRef.current = [vesselLon, vesselLat];
      setAutoFollowVessel(true);
      autoFollowVesselRef.current = true;
    }
    prevIsNavigatingRef.current = navigationSession.isNavigating;
  }, [navigationSession.isNavigating, targetWaypoint?.id, vesselLat, vesselLon]);

  // Continuously update center on live GPS fixes whenever auto-follow is active
  useEffect(() => {
    if (autoFollowVessel) {
      setCenter([vesselLon, vesselLat]);
      centerRef.current = [vesselLon, vesselLat];
    }
  }, [vesselLon, vesselLat, autoFollowVessel]);

// Web Mercator standard conformal projection formulas (EPSG:3857)
const lonToMercatorX = (lon: number): number => {
  return (lon + 180) / 360;
};

const latToMercatorY = (lat: number): number => {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const sin = Math.sin((clampedLat * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
};

const mercatorXToLon = (x: number): number => {
  return x * 360 - 180;
};

const mercatorYToLat = (y: number): number => {
  const clampedY = Math.max(0.0001, Math.min(0.9999, y));
  const y2 = (180 - clampedY * 360) * Math.PI / 180;
  return (180 / Math.PI) * (2 * Math.atan(Math.exp(y2)) - Math.PI / 2);
};

/**
 * Natural spline polygon renderer.
 * Converts sharp polygon vertices into smooth, organic, hydrographically authentic coastlines.
 */
function drawSmoothPolygon(
  ctx: CanvasRenderingContext2D,
  screenPoints: { x: number; y: number }[],
  tension: number = 0.22
) {
  const len = screenPoints.length;
  if (len < 3) return;

  ctx.beginPath();
  ctx.moveTo(screenPoints[0].x, screenPoints[0].y);

  for (let i = 0; i < len; i++) {
    const pPrev = screenPoints[(i - 1 + len) % len];
    const pCur = screenPoints[i];
    const pNext = screenPoints[(i + 1) % len];
    const pNextNext = screenPoints[(i + 2) % len];

    const cp1x = pCur.x + (pNext.x - pPrev.x) * tension;
    const cp1y = pCur.y + (pNext.y - pPrev.y) * tension;
    const cp2x = pNext.x - (pNextNext.x - pCur.x) * tension;
    const cp2y = pNext.y - (pNextNext.y - pCur.y) * tension;

    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, pNext.x, pNext.y);
  }
  ctx.closePath();
}

  // Coordinate Conversion Functions (Standard Web Mercator conformal projection)
  const geoToCanvas = useCallback((lon: number, lat: number, width: number, height: number) => {
    const curZoom = zoomRef.current;
    const curCenter = centerRef.current;
    const worldPixels = curZoom * 3600;
    const cx = lonToMercatorX(curCenter[0]) * worldPixels;
    const cy = latToMercatorY(curCenter[1]) * worldPixels;

    let dLon = ((lon - curCenter[0] + 540) % 360) - 180;
    const px = lonToMercatorX(curCenter[0] + dLon) * worldPixels;
    const py = latToMercatorY(lat) * worldPixels;

    const focusX = width / 2 + screenAnchorOffsetRef.current.x;
    const focusY = height / 2 + screenAnchorOffsetRef.current.y;

    const x = focusX + (px - cx);
    const y = focusY + (py - cy);
    return { x, y };
  }, []);

  const canvasToGeo = useCallback((screenX: number, screenY: number, width: number, height: number) => {
    const curZoom = zoomRef.current;
    const curCenter = centerRef.current;
    const worldPixels = curZoom * 3600;
    const cx = lonToMercatorX(curCenter[0]) * worldPixels;
    const cy = latToMercatorY(curCenter[1]) * worldPixels;

    const focusX = width / 2 + screenAnchorOffsetRef.current.x;
    const focusY = height / 2 + screenAnchorOffsetRef.current.y;

    const dx = screenX - focusX;
    const dy = screenY - focusY;
    const rot = mapRotationRadRef.current;
    let unrotX = screenX;
    let unrotY = screenY;
    if (rot !== 0) {
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      // Inverse rotation around focus point:
      unrotX = focusX + dx * cosR + dy * sinR;
      unrotY = focusY - dx * sinR + dy * cosR;
    }

    const px = cx + (unrotX - focusX);
    const py = cy + (unrotY - focusY);

    const normX = ((px / worldPixels) % 1 + 1) % 1;
    const lon = mercatorXToLon(normX);
    const lat = mercatorYToLat(py / worldPixels);
    return { lat, lon };
  }, []);

  const geoToScreen = useCallback((lon: number, lat: number, width: number, height: number) => {
    const pt = geoToCanvas(lon, lat, width, height);
    const rot = mapRotationRadRef.current;
    if (rot === 0) return pt;
    const focusX = width / 2 + screenAnchorOffsetRef.current.x;
    const focusY = height / 2 + screenAnchorOffsetRef.current.y;
    const dx = pt.x - focusX;
    const dy = pt.y - focusY;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    return {
      x: focusX + dx * cosR - dy * sinR,
      y: focusY + dx * sinR + dy * cosR,
    };
  }, [geoToCanvas]);

  const scheduleRender = useCallback(() => {
    if (!isActiveRef.current || rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(function frameStep(now: number) {
      rafIdRef.current = null;
      if (!isActiveRef.current) return;

      const prevTime = lastFrameTimeRef.current || now;
      const dt = Math.min(48, Math.max(4, now - prevTime));
      lastFrameTimeRef.current = now;

      let keepAnimating = false;

      // 1. Step smooth logarithmic zoom animation (+ / - / double-tap)
      const za = zoomAnimRef.current;
      if (za) {
        const elapsed = now - za.startTime;
        const t = Math.min(1, elapsed / za.duration);
        const ease = 1 - Math.pow(1 - t, 3);
        const nextZoom = za.startZoom * Math.pow(za.targetZoom / za.startZoom, ease);
        zoomRef.current = nextZoom;

        if (za.followVessel) {
          centerRef.current = [vesselLonRef.current, vesselLatRef.current];
        } else {
          const canvas = canvasRef.current;
          const dpr = getChartDpr();
          const w = canvas ? canvas.width / dpr : 800;
          const h = canvas ? canvas.height / dpr : 600;
          const worldPixels = nextZoom * 3600;
          const targetPx = lonToMercatorX(za.anchorLon) * worldPixels;
          const targetPy = latToMercatorY(za.anchorLat) * worldPixels;
          const focusX = w / 2 + screenAnchorOffsetRef.current.x;
          const focusY = h / 2 + screenAnchorOffsetRef.current.y;
          const dxS = za.anchorX - focusX;
          const dyS = za.anchorY - focusY;
          const rot = mapRotationRadRef.current;
          const unrotDx = rot !== 0 ? dxS * Math.cos(rot) + dyS * Math.sin(rot) : dxS;
          const unrotDy = rot !== 0 ? -dxS * Math.sin(rot) + dyS * Math.cos(rot) : dyS;
          const newCx = targetPx - unrotDx;
          const newCy = targetPy - unrotDy;
          let newCenterLon = mercatorXToLon(newCx / worldPixels);
          newCenterLon = ((newCenterLon + 180) % 360 + 360) % 360 - 180;
          const newCenterLat = mercatorYToLat(newCy / worldPixels);
          centerRef.current = [newCenterLon, Math.max(-85, Math.min(85, newCenterLat))];
        }

        if (t >= 1) {
          zoomAnimRef.current = null;
          setZoom(zoomRef.current);
          setCenter([centerRef.current[0], centerRef.current[1]]);
        } else {
          keepAnimating = true;
        }
      }

      // 2. Step inertial momentum glide after swipe release
      const vel = panVelocityRef.current;
      if (!isDraggingRef.current && !isPinchingRef.current && (Math.abs(vel.vx) > 0.02 || Math.abs(vel.vy) > 0.02)) {
        const dx = vel.vx * dt;
        const dy = vel.vy * dt;
        const rot = mapRotationRadRef.current;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        const dx0 = dx * cosR + dy * sinR;
        const dy0 = -dx * sinR + dy * cosR;

        const worldPixels = zoomRef.current * 3600;
        const dLon = (dx0 / worldPixels) * 360;
        const cy = latToMercatorY(centerRef.current[1]) * worldPixels;
        const newLat = mercatorYToLat((cy - dy0) / worldPixels);
        let newLon = centerRef.current[0] - dLon;
        newLon = ((newLon + 180) % 360 + 360) % 360 - 180;
        centerRef.current = [newLon, Math.max(-85, Math.min(85, newLat))];

        const decay = Math.pow(0.92, dt / 16.67);
        vel.vx *= decay;
        vel.vy *= decay;

        if (Math.hypot(vel.vx, vel.vy) < 0.035) {
          vel.vx = 0;
          vel.vy = 0;
          setCenter([centerRef.current[0], centerRef.current[1]]);
        } else {
          keepAnimating = true;
        }
      }

      // 3. Draw current frame
      renderChartRef.current();

      // 4. Continue loop only if anchor or map rotation are still settling
      const canvas = canvasRef.current;
      const dpr = getChartDpr();
      const h = canvas ? canvas.height / dpr : 600;
      const tgtOffY = vesselPlacementRef.current === 'forward'
        ? h * 0.22
        : (vesselPlacementRef.current === 'custom' ? customAnchorOffsetRef.current.y : 0);
      const tgtOffX = vesselPlacementRef.current === 'custom' ? customAnchorOffsetRef.current.x : 0;
      if (Math.abs(tgtOffX - screenAnchorOffsetRef.current.x) > 0.5 || Math.abs(tgtOffY - screenAnchorOffsetRef.current.y) > 0.5) {
        keepAnimating = true;
      }

      let tgtRot = 0;
      if (navigationSessionRef.current.isNavigating) {
        if (mapOrientationRef.current === 'head-up') tgtRot = (-currentHeadingRef.current * Math.PI) / 180;
        else if (mapOrientationRef.current === 'free') tgtRot = (customRotationDegRef.current * Math.PI) / 180;
      }
      let rotDiff = tgtRot - mapRotationRadRef.current;
      while (rotDiff > Math.PI) rotDiff -= Math.PI * 2;
      while (rotDiff < -Math.PI) rotDiff += Math.PI * 2;
      if (Math.abs(rotDiff) > 0.002) {
        keepAnimating = true;
      }

      if (keepAnimating && isActiveRef.current) {
        rafIdRef.current = requestAnimationFrame(frameStep);
      } else {
        lastFrameTimeRef.current = 0;
      }
    });
  }, []);

  const animateZoomTo = useCallback((
    targetZoom: number,
    anchorScreenX?: number,
    anchorScreenY?: number,
    duration: number = 180
  ) => {
    const canvas = canvasRef.current;
    const dpr = getChartDpr();
    const w = canvas ? canvas.width / dpr : 800;
    const h = canvas ? canvas.height / dpr : 600;
    const ax = anchorScreenX ?? w / 2;
    const ay = anchorScreenY ?? h / 2;
    const geoAnchor = canvasToGeo(ax, ay, w, h);
    const clampedTarget = Math.max(0.4, Math.min(2500000, targetZoom));

    panVelocityRef.current = { vx: 0, vy: 0 };
    zoomAnimRef.current = {
      startTime: performance.now(),
      duration,
      startZoom: zoomRef.current,
      targetZoom: clampedTarget,
      anchorX: ax,
      anchorY: ay,
      anchorLon: geoAnchor.lon,
      anchorLat: geoAnchor.lat,
      followVessel: autoFollowVesselRef.current && anchorScreenX === undefined,
    };
    scheduleRender();
  }, [canvasToGeo, scheduleRender]);

  const triggerTileRedraw = useCallback(() => {
    renderTriggerRef.current = (renderTriggerRef.current + 1) % 1000;
    scheduleRender();
  }, [scheduleRender]);

  const [isRefreshingSeamarks, setIsRefreshingSeamarks] = useState<boolean>(false);
  const [seamarkSyncInfo, setSeamarkSyncInfo] = useState(() => getSeamarkSyncInfo());

  // Delayed non-blocking periodic refresh (every 5 days) for already-cached OpenSeaMap Seamarks
  useEffect(() => {
    if (!isActive || !isOnline || !showLiveSeamarks) return;
    const info = getSeamarkSyncInfo();
    setSeamarkSyncInfo(info);
    if (!info.nextSyncDue) return;

    const timer = setTimeout(() => {
      refreshCachedSeamarkTiles({ force: false, maxTiles: 250 }).then((res) => {
        setSeamarkSyncInfo(getSeamarkSyncInfo());
        if (res.refreshed > 0 || res.removed > 0) {
          getCachedTileStats().then(setCacheStats);
          triggerTileRedraw();
        }
      });
    }, 4500);

    return () => clearTimeout(timer);
  }, [isActive, isOnline, showLiveSeamarks, triggerTileRedraw]);

  // Offline Vector Map Storage & Metadata State
  const [vectorMeta, setVectorMeta] = useState<VectorMapMeta>(getVectorMapMeta);
  const [isUpdatingVector, setIsUpdatingVector] = useState(false);
  const [vectorUpdateProgress, setVectorUpdateProgress] = useState<number | null>(null);

  useEffect(() => {
    initVectorMapStore().then(setVectorMeta);
    return subscribeVectorMapMeta(setVectorMeta);
  }, []);

  const handleUpdateVectorMap = useCallback(async () => {
    if (isUpdatingVector) return;
    setIsUpdatingVector(true);
    setVectorUpdateProgress(15);
    setPreCacheSuccess('Synchronizing & verifying offline vector nautical chart...');
    try {
      const res = await updateVectorMapStore((pct) => {
        setVectorUpdateProgress(pct);
      });
      if (res.success) {
        setVectorMeta(res.meta);
        setSeamarkSyncInfo(getSeamarkSyncInfo());
        const smSuffix = res.seamarksRefreshed && res.seamarksRefreshed > 0
          ? ` + ${res.seamarksRefreshed} seamarks`
          : '';
        setPreCacheSuccess(`Vector chart updated (${res.meta.totalFeatures} objects${smSuffix}) • 100% Offline Ready`);
        setTimeout(() => setPreCacheSuccess(null), 4500);
      } else {
        setPreCacheSuccess('Vector chart is ready for offline navigation.');
        setTimeout(() => setPreCacheSuccess(null), 3500);
      }
      getCachedTileStats().then(setCacheStats);
      triggerTileRedraw();
    } catch {
      setPreCacheSuccess('Error updating vector chart database.');
      setTimeout(() => setPreCacheSuccess(null), 3000);
    } finally {
      setIsUpdatingVector(false);
      setVectorUpdateProgress(null);
    }
  }, [isUpdatingVector, triggerTileRedraw]);

  const handleManualRefreshSeamarks = useCallback(async () => {
    if (isRefreshingSeamarks) return;
    setIsRefreshingSeamarks(true);
    try {
      const res = await refreshCachedSeamarkTiles({ force: true, maxTiles: 350 });
      setSeamarkSyncInfo(getSeamarkSyncInfo());
      getCachedTileStats().then(setCacheStats);
      triggerTileRedraw();
      if (res.refreshed > 0 || res.removed > 0) {
        setPreCacheSuccess(`Seamarks updated (${res.refreshed} refreshed)`);
      } else {
        setPreCacheSuccess('OpenSeaMap Seamarks are up to date.');
      }
      setTimeout(() => setPreCacheSuccess(null), 3500);
    } catch {
      setPreCacheSuccess('Could not refresh seamarks (check connection).');
      setTimeout(() => setPreCacheSuccess(null), 3000);
    } finally {
      setIsRefreshingSeamarks(false);
    }
  }, [isRefreshingSeamarks, triggerTileRedraw]);

  const handleUpdateGlobalMap = useCallback(async () => {
    if (mapMode === 'vector') {
      await handleUpdateVectorMap();
      return;
    }

    if (isUpdatingMap) return;
    setIsUpdatingMap(true);
    setPreCacheSuccess('Updating global maritime charts & seamarks...');
    try {
      const res = await updateGlobalMarineMap(liveProvider, (done, total) => {
        setUpdateProgress({ done, total });
      });
      setSeamarkSyncInfo(getSeamarkSyncInfo());
      const smSuffix = res.seamarksRefreshed > 0 ? ` + ${res.seamarksRefreshed} seamarks` : '';
      setPreCacheSuccess(`Marine chart updated (${res.total} tiles${smSuffix}) • 100% Offline Ready`);
      setTimeout(() => setPreCacheSuccess(null), 4000);
      getCachedTileStats().then(setCacheStats);
      triggerTileRedraw();
    } catch {
      setPreCacheSuccess('Chart update finished.');
      setTimeout(() => setPreCacheSuccess(null), 3000);
    } finally {
      setIsUpdatingMap(false);
      setUpdateProgress(null);
    }
  }, [isUpdatingMap, mapMode, liveProvider, triggerTileRedraw, handleUpdateVectorMap]);

  // Pre-cache marine viewport tiles for offline voyage
  const handlePreCacheCurrentView = useCallback(async () => {
    if (isPreCaching) return;
    setIsPreCaching(true);
    setPreCacheProgress({ done: 0, total: 100 });
    setPreCacheSuccess(null);

    const canvas = canvasRef.current;
    const dpr = getChartDpr();
    const w = canvas ? canvas.width / dpr : 800;
    const h = canvas ? canvas.height / dpr : 600;
    const tl = canvasToGeo(0, 0, w, h);
    const br = canvasToGeo(w, h, w, h);

    const minLon = Math.max(-180, Math.min(tl.lon, br.lon));
    const maxLon = Math.min(180, Math.max(tl.lon, br.lon));
    const minLat = Math.max(-85, Math.min(tl.lat, br.lat));
    const maxLat = Math.min(85, Math.max(tl.lat, br.lat));

    const activeProvider: LiveTileProvider = mapMode === 'high_res' ? liveProvider : 'google_terrain';
    const currentZ = Math.max(2, Math.min(16, Math.round(3.8137 + Math.log2(zoomRef.current))));
    const minZ = Math.max(2, currentZ - 2);
    const maxZ = Math.min(16, currentZ + 2);

    try {
      const res = await preCacheAreaTiles(
        activeProvider,
        minLon,
        maxLon,
        minLat,
        maxLat,
        minZ,
        maxZ,
        (done, total) => {
          setPreCacheProgress({ done, total });
        }
      );
      if (res.success) {
        setPreCacheSuccess(`Cached ${res.downloaded} tiles! Ready 100% offline.`);
        setTimeout(() => setPreCacheSuccess(null), 4000);
      }
    } catch (e) {
      setPreCacheSuccess('Pre-cache finished with partial tiles.');
      setTimeout(() => setPreCacheSuccess(null), 3000);
    } finally {
      setIsPreCaching(false);
      setPreCacheProgress(null);
      getCachedTileStats().then(setCacheStats);
      triggerTileRedraw();
    }
  }, [isPreCaching, mapMode, liveProvider, canvasToGeo, triggerTileRedraw]);

  // Pre-cache predefined regional zone (e.g. Persian Gulf or Caspian Sea)
  const handlePreCacheRegion = useCallback(async (regionName: 'persian_gulf' | 'caspian_sea') => {
    if (isPreCaching) return;
    setIsPreCaching(true);
    setPreCacheProgress({ done: 0, total: 100 });
    setPreCacheSuccess(null);

    const bounds = regionName === 'persian_gulf'
      ? { minLon: 48.0, maxLon: 57.5, minLat: 24.0, maxLat: 30.5 }
      : { minLon: 46.5, maxLon: 54.5, minLat: 36.5, maxLat: 47.0 };

    try {
      const res = await preCacheAreaTiles(
        liveProvider,
        bounds.minLon,
        bounds.maxLon,
        bounds.minLat,
        bounds.maxLat,
        4,
        10,
        (done, total) => {
          setPreCacheProgress({ done, total });
        }
      );
      if (res.success) {
        setPreCacheSuccess(`Pre-cached ${regionName === 'persian_gulf' ? 'Persian Gulf' : 'Caspian Sea'} (${res.downloaded} tiles)!`);
        setTimeout(() => setPreCacheSuccess(null), 5000);
      }
    } catch (e) {
      setPreCacheSuccess('Pre-caching encountered network timeout.');
      setTimeout(() => setPreCacheSuccess(null), 3000);
    } finally {
      setIsPreCaching(false);
      setPreCacheProgress(null);
      getCachedTileStats().then(setCacheStats);
      triggerTileRedraw();
    }
  }, [isPreCaching, liveProvider, triggerTileRedraw]);

  const handleClearCache = useCallback(async () => {
    if (confirm('Clear all stored offline marine map tiles?')) {
      await clearTileCache();
      const stats = await getCachedTileStats();
      setCacheStats(stats);
      triggerTileRedraw();
    }
  }, [triggerTileRedraw]);

  // User Custom Tag Handlers
  const handleSaveUserTag = useCallback((tag: UserTag) => {
    setUserTags((prev) => {
      const exists = prev.some((t) => t.id === tag.id);
      const updated = exists ? prev.map((t) => (t.id === tag.id ? tag : t)) : [...prev, tag];
      try {
        localStorage.setItem('mariner_user_tags_v1', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  }, []);

  const handleDeleteUserTag = useCallback((id: string) => {
    setUserTags((prev) => {
      const updated = prev.filter((t) => t.id !== id);
      try {
        localStorage.setItem('mariner_user_tags_v1', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  }, []);

  const handleNavigateToUserTag = useCallback((tag: UserTag) => {
    if (onStartNavigation) {
      onStartNavigation({
        id: tag.id,
        name: tag.name,
        latitude: tag.latitude,
        longitude: tag.longitude
      });
    }
  }, [onStartNavigation]);

  const dropFlagAtGeo = useCallback((lat: number, lon: number) => {
    const newTag: UserTag = {
      id: `flag_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: `Flag ${userTags.length + 1}`,
      latitude: Number(lat.toFixed(5)),
      longitude: Number(lon.toFixed(5)),
      color: '#ec4899',
      createdAt: Date.now()
    };
    setUserTags((prev) => {
      const updated = [...prev, newTag];
      try { localStorage.setItem('mariner_user_tags_v1', JSON.stringify(updated)); } catch {}
      return updated;
    });
    setTagToEdit(newTag);
    setIsTagModalOpen(true);
    setIsAddFlagMode(false);
  }, [userTags.length]);

  // Main Canvas Rendering Engine
  const renderChart = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = getChartDpr();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const width = canvas.width / dpr;
    const height = canvas.height / dpr;

    // Calculate effective screen anchor offset
    let targetOffsetX = 0;
    let targetOffsetY = 0;
    if (vesselPlacementRef.current === 'forward') {
      targetOffsetX = 0;
      targetOffsetY = height * 0.22; // Vessel situated at 72% down screen for forward look-ahead
    } else if (vesselPlacementRef.current === 'center') {
      targetOffsetX = 0;
      targetOffsetY = 0;
    } else {
      targetOffsetX = customAnchorOffsetRef.current.x;
      targetOffsetY = customAnchorOffsetRef.current.y;
    }

    screenAnchorOffsetRef.current.x += (targetOffsetX - screenAnchorOffsetRef.current.x) * 0.25;
    screenAnchorOffsetRef.current.y += (targetOffsetY - screenAnchorOffsetRef.current.y) * 0.25;

    // Calculate effective map rotation - strictly active ONLY when navigation session is running!
    // Outside navigation, map is completely locked to normal North-Up (0 rad) so phone movement never rotates it!
    let targetRotRad = 0;
    if (navigationSessionRef.current.isNavigating) {
      if (mapOrientationRef.current === 'head-up') {
        targetRotRad = (-currentHeadingRef.current * Math.PI) / 180;
      } else if (mapOrientationRef.current === 'free') {
        targetRotRad = (customRotationDegRef.current * Math.PI) / 180;
      } else {
        targetRotRad = 0;
      }
    } else {
      targetRotRad = 0;
    }

    let rotDiff = targetRotRad - mapRotationRadRef.current;
    while (rotDiff > Math.PI) rotDiff -= Math.PI * 2;
    while (rotDiff < -Math.PI) rotDiff += Math.PI * 2;
    if (Math.abs(rotDiff) > 0.001) {
      mapRotationRadRef.current += rotDiff * 0.25;
    } else {
      mapRotationRadRef.current = targetRotRad;
    }

    animPhaseRef.current = (animPhaseRef.current + 0.16) % (Math.PI * 2);
    const animPhase = animPhaseRef.current;

    // =========================================================================
    // 1. BASE HYDROGRAPHIC WATER & HIGH-RESOLUTION WEB MERCATOR TILES
    // =========================================================================
    // 1. Deep Oceanic Water Base Fill (Admiralty Cyan in Chart Mode, Deep Navy in Satellite Mode)
    ctx.fillStyle = isNightMode ? '#080404' : (mapMode === 'vector' ? '#b8e2ec' : '#071626');
    ctx.fillRect(0, 0, width, height);

    // Dynamic cull margin for rotated canvas
    const cullPad = Math.max(width, height) * 0.75 + 100;

    // BEGIN ROTATED MAP CONTEXT
    ctx.save();
    const focusX = width / 2 + screenAnchorOffsetRef.current.x;
    const focusY = height / 2 + screenAnchorOffsetRef.current.y;
    ctx.translate(focusX, focusY);
    ctx.rotate(mapRotationRadRef.current);
    ctx.translate(-focusX, -focusY);

    // Draw live / persistent offline cached Slippy Map Tiles FIRST using current zoomRef/centerRef
    const activeZoom = zoomRef.current;
    const activeCenter = centerRef.current;
    const isGestureActive = isDraggingRef.current || isPinchingRef.current || !!zoomAnimRef.current;
    const tileRenderResult = renderLiveMapTiles(
      ctx,
      mapMode === 'high_res' ? liveProvider : 'google_terrain',
      activeZoom,
      geoToCanvas,
      canvasToGeo,
      width,
      height,
      triggerTileRedraw,
      showLiveSeamarks,
      isGestureActive
    );

    // Only draw simplified offline vector landmass polygons when NO tiles (and no parent/child fallbacks)
    // covered the viewport yet (e.g., 100% offline on first launch with empty tile cache).
    // This completely prevents coarse schematic blocks from bleeding through during zoom/pan!
    if (tileRenderResult.renderedTiles === 0) {
      WORLD_LANDMASSES.forEach((land) => {
        if (land.points.length < 3) return;
        const screenPts = land.points.map(([lon, lat]) => geoToCanvas(lon, lat, width, height));

        let minX = screenPts[0].x, maxX = screenPts[0].x;
        let minY = screenPts[0].y, maxY = screenPts[0].y;
        for (let i = 1; i < screenPts.length; i++) {
          const pt = screenPts[i];
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
        }
        if (maxX < -cullPad || minX > width + cullPad || maxY < -cullPad || minY > height + cullPad) {
          return;
        }

        drawSmoothPolygon(ctx, screenPts, 0.22);
        ctx.fillStyle = isNightMode ? '#281a12' : (mapMode === 'vector' ? '#f0e5cd' : '#182b3a');
        ctx.fill();
        ctx.strokeStyle = isNightMode ? '#6e4f25' : (mapMode === 'vector' ? '#8c6f3e' : '#33526b');
        ctx.lineWidth = 1.4;
        ctx.stroke();
      });

      INLAND_WATER_BODIES.forEach((water) => {
        if (water.points.length < 3) return;
        const screenPts = water.points.map(([lon, lat]) => geoToCanvas(lon, lat, width, height));

        let minX = screenPts[0].x, maxX = screenPts[0].x;
        let minY = screenPts[0].y, maxY = screenPts[0].y;
        for (let i = 1; i < screenPts.length; i++) {
          const pt = screenPts[i];
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
        }
        if (maxX < -cullPad || minX > width + cullPad || maxY < -cullPad || minY > height + cullPad) {
          return;
        }

        drawSmoothPolygon(ctx, screenPts, 0.18);
        ctx.fillStyle = isNightMode ? '#080404' : (mapMode === 'vector' ? '#b8e2ec' : '#071626');
        ctx.fill();
        ctx.strokeStyle = isNightMode ? '#6e4f25' : (mapMode === 'vector' ? '#8c6f3e' : '#33526b');
        ctx.lineWidth = 1.4;
        ctx.stroke();
      });

      SPECIAL_ISLAND_LANDMASSES.forEach((island) => {
        if (island.points.length < 3) return;
        const screenPts = island.points.map(([lon, lat]) => geoToCanvas(lon, lat, width, height));
        drawSmoothPolygon(ctx, screenPts, 0.2);
        ctx.fillStyle = isNightMode ? '#281a12' : (mapMode === 'vector' ? '#f0e5cd' : '#182b3a');
        ctx.fill();
        ctx.strokeStyle = isNightMode ? '#6e4f25' : (mapMode === 'vector' ? '#8c6f3e' : '#33526b');
        ctx.lineWidth = 1.4;
        ctx.stroke();
      });

      if (showBathymetry && mapMode === 'vector') {
        BATHYMETRY_CONTOURS.forEach((contour) => {
          if (contour.points.length < 3) return;
          const screenPts = contour.points.map(([lon, lat]) => geoToCanvas(lon, lat, width, height));

          let minX = screenPts[0].x, maxX = screenPts[0].x;
          let minY = screenPts[0].y, maxY = screenPts[0].y;
          for (let i = 1; i < screenPts.length; i++) {
            const pt = screenPts[i];
            if (pt.x < minX) minX = pt.x;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
          }
          if (maxX < -cullPad || minX > width + cullPad || maxY < -cullPad || minY > height + cullPad) {
            return;
          }

          drawSmoothPolygon(ctx, screenPts, 0.18);
          if (contour.depthMeters <= 5) {
            ctx.fillStyle = isNightMode ? '#220b0b' : '#1e5f78';
          } else if (contour.depthMeters <= 10) {
            ctx.fillStyle = isNightMode ? '#1c0909' : '#164e63';
          } else if (contour.depthMeters <= 20) {
            ctx.fillStyle = isNightMode ? '#160707' : '#0e3b52';
          } else if (contour.depthMeters <= 50) {
            ctx.fillStyle = isNightMode ? '#120505' : '#0b2b40';
          } else if (contour.depthMeters <= 80) {
            ctx.fillStyle = isNightMode ? '#0e0404' : '#082234';
          } else {
            ctx.fillStyle = isNightMode ? '#0a0303' : '#071a28';
          }
          ctx.fill();
          ctx.strokeStyle = isNightMode ? 'rgba(239, 68, 68, 0.28)' : 'rgba(56, 189, 248, 0.3)';
          ctx.lineWidth = 1.0;
          ctx.stroke();

          if (activeZoom > 15 && contour.points.length > 2) {
            const midPt = geoToCanvas(contour.points[0][0], contour.points[0][1], width, height);
            if (midPt.x > 0 && midPt.x < width && midPt.y > 0 && midPt.y < height) {
              ctx.fillStyle = isNightMode ? 'rgba(239, 68, 68, 0.7)' : 'rgba(56, 189, 248, 0.75)';
              ctx.font = 'bold 9px monospace';
              ctx.fillText(`${contour.depthMeters}m`, midPt.x, midPt.y);
            }
          }
        });
      }
    }

    // =========================================================================
    // 2. GEOGRAPHIC GRATICULE (Lat/Lon Grid)
    // =========================================================================
    if (showGraticule) {
      ctx.strokeStyle = isNightMode
        ? 'rgba(220, 38, 38, 0.14)'
        : mapMode === 'vector'
        ? 'rgba(30, 41, 59, 0.18)'
        : 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.fillStyle = isNightMode
        ? 'rgba(248, 113, 113, 0.7)'
        : mapMode === 'vector'
        ? 'rgba(30, 41, 59, 0.75)'
        : 'rgba(203, 213, 225, 0.8)';
      ctx.font = '9px monospace';

      const bounds = {
        minLon: canvasToGeo(0, height, width, height).lon,
        maxLon: canvasToGeo(width, 0, width, height).lon,
        minLat: canvasToGeo(0, height, width, height).lat,
        maxLat: canvasToGeo(width, 0, width, height).lat,
      };

      const step = 
        activeZoom > 200000 ? 0.00005 :
        activeZoom > 80000  ? 0.0001 :
        activeZoom > 30000  ? 0.0005 :
        activeZoom > 10000  ? 0.001 :
        activeZoom > 3000   ? 0.002 :
        activeZoom > 1000   ? 0.005 :
        activeZoom > 400    ? 0.01 :
        activeZoom > 150    ? 0.05 : 
        activeZoom > 70     ? 0.1 : 
        activeZoom > 30     ? 0.5 : 
        activeZoom > 10     ? 1 : 5;

      const startLon = Math.floor(bounds.minLon / step) * step;
      const maxLon = Math.ceil(bounds.maxLon / step) * step;
      const startLat = Math.floor(bounds.minLat / step) * step;
      const maxLat = Math.ceil(bounds.maxLat / step) * step;

      const decimals = step < 0.0001 ? 5 : step < 0.001 ? 4 : step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;

      // Longitude lines
      for (let lon = startLon; lon <= maxLon; lon += step) {
        const pt = geoToCanvas(lon, activeCenter[1], width, height);
        ctx.beginPath();
        ctx.moveTo(pt.x, 0);
        ctx.lineTo(pt.x, height);
        ctx.stroke();

        const label = `${Math.abs(lon).toFixed(decimals)}°${lon >= 0 ? 'E' : 'W'}`;
        ctx.fillText(label, pt.x + 4, height - 8);
      }

      // Latitude lines
      for (let lat = startLat; lat <= maxLat; lat += step) {
        const pt = geoToCanvas(activeCenter[0], lat, width, height);
        ctx.beginPath();
        ctx.moveTo(0, pt.y);
        ctx.lineTo(width, pt.y);
        ctx.stroke();

        const label = `${Math.abs(lat).toFixed(decimals)}°${lat >= 0 ? 'N' : 'S'}`;
        ctx.fillText(label, 8, pt.y - 4);
      }
    }

    // =========================================================================
    // 3. SUBMARINE PIPELINES, POWER CABLES & RESTRICTED AREAS
    // =========================================================================
    if (showPipelines && activeZoom >= 12) {
      SUBMARINE_PIPELINES_AND_CABLES.forEach((pipe) => {
        if (pipe.points.length < 2) return;

        ctx.save();
        ctx.beginPath();
        pipe.points.forEach(([lon, lat], idx) => {
          const pt = geoToCanvas(lon, lat, width, height);
          if (idx === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        });

        if (pipe.type === 'gas_pipeline') {
          ctx.strokeStyle = isNightMode ? '#ef4444' : mapMode === 'vector' ? '#ea580c' : '#fb923c';
          ctx.lineWidth = 2.4;
          ctx.setLineDash([8, 6, 2, 6]);
          ctx.stroke();
        } else if (pipe.type === 'oil_pipeline') {
          ctx.strokeStyle = isNightMode ? '#f97316' : mapMode === 'vector' ? '#b45309' : '#facc15';
          ctx.lineWidth = 2.4;
          ctx.setLineDash([10, 4]);
          ctx.stroke();
        } else if (pipe.type === 'power_cable') {
          ctx.strokeStyle = isNightMode ? '#ec4899' : mapMode === 'vector' ? '#9333ea' : '#e879f9';
          ctx.lineWidth = 2.0;
          ctx.setLineDash([4, 4]);
          ctx.stroke();
        } else if (pipe.type === 'restricted_area') {
          ctx.closePath();
          ctx.fillStyle = isNightMode ? 'rgba(239, 68, 68, 0.15)' : 'rgba(220, 38, 38, 0.14)';
          ctx.fill();
          ctx.strokeStyle = isNightMode ? '#ef4444' : mapMode === 'vector' ? '#dc2626' : '#f43f5e';
          ctx.lineWidth = 1.7;
          ctx.setLineDash([6, 6]);
          ctx.stroke();
        }

        ctx.setLineDash([]);

        if (activeZoom >= 20 && pipe.points.length >= 2) {
          const midIdx = Math.floor(pipe.points.length / 2);
          const midPt = geoToCanvas(pipe.points[midIdx][0], pipe.points[midIdx][1], width, height);
          ctx.font = 'bold 8.5px monospace';
          ctx.textAlign = 'center';
          ctx.lineJoin = 'round';
          ctx.lineWidth = 3;
          ctx.strokeStyle = isNightMode
            ? 'rgba(20, 5, 5, 0.92)'
            : mapMode === 'vector'
            ? 'rgba(255, 255, 255, 0.94)'
            : 'rgba(2, 6, 23, 0.9)';
          ctx.strokeText(pipe.name, midPt.x, midPt.y - 6);
          ctx.fillStyle = isNightMode
            ? '#fca5a5'
            : mapMode === 'vector'
            ? (pipe.type === 'gas_pipeline' ? '#c2410c' : pipe.type === 'oil_pipeline' ? '#92400e' : pipe.type === 'power_cable' ? '#7e22ce' : '#b91c1c')
            : (pipe.type === 'gas_pipeline' ? '#fdba74' : pipe.type === 'oil_pipeline' ? '#fde047' : pipe.type === 'power_cable' ? '#f0abfc' : '#fda4af');
          ctx.fillText(pipe.name, midPt.x, midPt.y - 6);
        }
        ctx.restore();
      });
    }

    // =========================================================================
    // 4. TRAFFIC SEPARATION SCHEMES (TSS Shipping Lanes)
    // =========================================================================
    if (showShippingLanes && activeZoom >= 10) {
      SHIPPING_LANES_TSS.forEach((lane) => {
        if (lane.points.length < 2) return;

        ctx.save();
        ctx.beginPath();
        lane.points.forEach(([lon, lat], idx) => {
          const pt = geoToCanvas(lon, lat, width, height);
          if (idx === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        });

        if (lane.laneType === 'separation_zone') {
          ctx.strokeStyle = isNightMode
            ? 'rgba(236, 72, 153, 0.4)'
            : mapMode === 'vector'
            ? 'rgba(162, 28, 175, 0.38)'
            : 'rgba(217, 70, 239, 0.45)';
          ctx.lineWidth = 6;
          ctx.setLineDash([4, 4]);
          ctx.stroke();
        } else {
          ctx.strokeStyle = isNightMode
            ? 'rgba(244, 114, 182, 0.7)'
            : mapMode === 'vector'
            ? 'rgba(162, 28, 175, 0.85)'
            : 'rgba(232, 121, 249, 0.85)';
          ctx.lineWidth = 2;
          ctx.setLineDash([8, 6]);
          ctx.stroke();
        }
        ctx.setLineDash([]);

        // Directional arrow on lane
        if (lane.points.length >= 2 && activeZoom >= 18) {
          const midIdx = Math.floor(lane.points.length / 2);
          const p1 = geoToCanvas(lane.points[midIdx - 1][0], lane.points[midIdx - 1][1], width, height);
          const p2 = geoToCanvas(lane.points[midIdx][0], lane.points[midIdx][1], width, height);
          const arrowX = (p1.x + p2.x) / 2;
          const arrowY = (p1.y + p2.y) / 2;
          const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);

          ctx.save();
          ctx.translate(arrowX, arrowY);
          ctx.rotate(angle);
          ctx.fillStyle = isNightMode ? '#f472b6' : mapMode === 'vector' ? '#a21caf' : '#e879f9';
          ctx.beginPath();
          ctx.moveTo(8, 0);
          ctx.lineTo(-6, -5);
          ctx.lineTo(-4, 0);
          ctx.lineTo(-6, 5);
          ctx.closePath();
          ctx.fill();

          if (activeZoom >= 25) {
            ctx.font = 'bold 9px sans-serif';
            ctx.textAlign = 'center';
            ctx.lineJoin = 'round';
            ctx.lineWidth = 3;
            ctx.strokeStyle = isNightMode
              ? 'rgba(20, 5, 5, 0.9)'
              : mapMode === 'vector'
              ? 'rgba(255, 255, 255, 0.92)'
              : 'rgba(2, 6, 23, 0.9)';
            ctx.strokeText(lane.name, 0, -8);
            ctx.fillStyle = isNightMode ? '#fbcfe8' : mapMode === 'vector' ? '#86198f' : '#f5d0fe';
            ctx.fillText(lane.name, 0, -8);
          }
          ctx.restore();
        }
        ctx.restore();
      });
    }

    // =========================================================================
    // 5. MARINE ANCHORAGES & HAZARDS
    // =========================================================================
    if (showAnchorages && activeZoom >= 16) {
      MARINE_ANCHORAGES.forEach((anc) => {
        const pt = geoToCanvas(anc.lon, anc.lat, width, height);
        if (pt.x < -40 || pt.x > width + 40 || pt.y < -40 || pt.y > height + 40) return;

        ctx.save();
        const radiusPx = (anc.radiusNm / 60) * (activeZoom * 10);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(8, radiusPx), 0, Math.PI * 2);
        ctx.strokeStyle = isNightMode
          ? 'rgba(239, 68, 68, 0.6)'
          : mapMode === 'vector'
          ? 'rgba(21, 128, 61, 0.88)'
          : 'rgba(74, 222, 128, 0.85)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('⚓', pt.x, pt.y);

        if (activeZoom >= 24) {
          ctx.font = 'bold 9px sans-serif';
          ctx.lineJoin = 'round';
          ctx.lineWidth = 3;
          ctx.strokeStyle = isNightMode
            ? 'rgba(20, 5, 5, 0.92)'
            : mapMode === 'vector'
            ? 'rgba(255, 255, 255, 0.94)'
            : 'rgba(2, 6, 23, 0.9)';
          ctx.strokeText(anc.name, pt.x, pt.y + 14);
          ctx.fillStyle = isNightMode ? '#fca5a5' : mapMode === 'vector' ? '#14532d' : '#86efac';
          ctx.fillText(anc.name, pt.x, pt.y + 14);
        }
        ctx.restore();
      });
    }

    if (showHazards && activeZoom >= 18) {
      MARINE_HAZARDS.forEach((haz) => {
        const pt = geoToCanvas(haz.lon, haz.lat, width, height);
        if (pt.x < -30 || pt.x > width + 30 || pt.y < -30 || pt.y > height + 30) return;

        ctx.save();
        ctx.fillStyle = '#ef4444';
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('⚠️', pt.x, pt.y);

        ctx.font = 'bold 9px monospace';
        ctx.fillStyle = '#fca5a5';
        ctx.fillText(`${haz.name} (${haz.depthMeters}m)`, pt.x, pt.y - 10);
        ctx.restore();
      });
    }

    // =========================================================================
    // 6. TIDAL STREAM & OCEAN CURRENT VECTORS
    // =========================================================================
    if (showTidalStreams && activeZoom >= 14) {
      TIDAL_STREAM_VECTORS.forEach((stream) => {
        const pt = geoToCanvas(stream.lon, stream.lat, width, height);
        if (pt.x < -40 || pt.x > width + 40 || pt.y < -40 || pt.y > height + 40) return;

        ctx.save();
        const rad = ((stream.bearingDeg - 90) * Math.PI) / 180;
        const arrowLen = Math.min(36, Math.max(18, stream.rateKnots * 10));

        ctx.translate(pt.x, pt.y);
        ctx.rotate(rad);

        ctx.beginPath();
        ctx.moveTo(-arrowLen / 2, 0);
        ctx.lineTo(arrowLen / 2, 0);
        ctx.strokeStyle = isNightMode
          ? 'rgba(239, 68, 68, 0.7)'
          : mapMode === 'vector'
          ? 'rgba(55, 48, 163, 0.88)'
          : 'rgba(163, 230, 53, 0.88)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Arrowhead
        ctx.beginPath();
        ctx.moveTo(arrowLen / 2, 0);
        ctx.lineTo(arrowLen / 2 - 6, -3);
        ctx.lineTo(arrowLen / 2 - 4, 0);
        ctx.lineTo(arrowLen / 2 - 6, 3);
        ctx.closePath();
        ctx.fillStyle = isNightMode ? '#ef4444' : mapMode === 'vector' ? '#3730a3' : '#a3e635';
        ctx.fill();

        ctx.restore();

        if (activeZoom >= 22) {
          ctx.font = 'bold 8.5px monospace';
          ctx.textAlign = 'center';
          ctx.lineJoin = 'round';
          ctx.lineWidth = 3;
          ctx.strokeStyle = isNightMode
            ? 'rgba(20, 5, 5, 0.92)'
            : mapMode === 'vector'
            ? 'rgba(255, 255, 255, 0.94)'
            : 'rgba(2, 6, 23, 0.9)';
          const streamLabel = `🌊 ${stream.rateKnots} kts (${stream.bearingDeg}°)`;
          ctx.strokeText(streamLabel, pt.x, pt.y + 12);
          ctx.fillStyle = isNightMode ? '#fca5a5' : mapMode === 'vector' ? '#312e81' : '#bef264';
          ctx.fillText(streamLabel, pt.x, pt.y + 12);
        }
      });
    }

    // =========================================================================
    // 6B. BATHYMETRY ISOBATH CONTOURS (Only in offline fallback when no live tiles exist,
    //     so simplified 15-point coastal contours never cut across detailed shorelines/islands)
    // =========================================================================
    if (showBathymetry && tileRenderResult.renderedTiles === 0 && activeZoom >= 10) {
      BATHYMETRY_CONTOURS.forEach((contour) => {
        if (contour.points.length < 3) return;
        const screenPts = contour.points.map(([lon, lat]) => geoToCanvas(lon, lat, width, height));

        let minX = screenPts[0].x, maxX = screenPts[0].x;
        let minY = screenPts[0].y, maxY = screenPts[0].y;
        for (let i = 1; i < screenPts.length; i++) {
          const pt = screenPts[i];
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
        }
        if (maxX < -cullPad || minX > width + cullPad || maxY < -cullPad || minY > height + cullPad) {
          return;
        }

        ctx.save();
        drawSmoothPolygon(ctx, screenPts, 0.18);
        const isShallowContour = contour.depthMeters <= 10;
        const isShelfContour = contour.depthMeters <= 25;

        if (isNightMode) {
          ctx.strokeStyle = isShallowContour ? 'rgba(251, 146, 60, 0.72)' : 'rgba(248, 113, 113, 0.42)';
        } else if (mapMode === 'vector') {
          ctx.strokeStyle = isShallowContour
            ? 'rgba(185, 28, 28, 0.65)'
            : isShelfContour
            ? 'rgba(146, 64, 14, 0.55)'
            : 'rgba(30, 58, 138, 0.42)';
        } else {
          ctx.strokeStyle = isShallowContour
            ? 'rgba(251, 146, 60, 0.78)'
            : isShelfContour
            ? 'rgba(250, 204, 21, 0.62)'
            : 'rgba(226, 232, 240, 0.42)';
        }

        ctx.lineWidth = isShallowContour ? 1.6 : 1.1;
        ctx.setLineDash(isShallowContour ? [5, 4] : [8, 6]);
        ctx.stroke();
        ctx.setLineDash([]);

        if (activeZoom >= 14 && contour.points.length > 2) {
          const midPt = geoToCanvas(contour.points[0][0], contour.points[0][1], width, height);
          if (midPt.x > 16 && midPt.x < width - 16 && midPt.y > 16 && midPt.y < height - 16) {
            const label = `${contour.depthMeters}m`;
            ctx.font = 'bold 9px monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.lineJoin = 'round';
            ctx.lineWidth = 3;
            ctx.strokeStyle = isNightMode
              ? 'rgba(20, 5, 5, 0.9)'
              : mapMode === 'vector'
              ? 'rgba(255, 255, 255, 0.92)'
              : 'rgba(2, 6, 23, 0.88)';
            ctx.strokeText(label, midPt.x, midPt.y);
            ctx.fillStyle = isNightMode
              ? '#fca5a5'
              : mapMode === 'vector'
              ? (isShallowContour ? '#b91c1c' : '#1e3a8a')
              : (isShallowContour ? '#fb923c' : '#fde047');
            ctx.fillText(label, midPt.x, midPt.y);
          }
        }
        ctx.restore();
      });
    }

    // =========================================================================
    // 7. NAUTICAL DEPTH SOUNDINGS (High-Contrast Shallow/Deep Depth Numbers in m)
    // =========================================================================
    if (showSoundings && activeZoom >= 11) {
      const occupiedCells = new Set<string>();

      ctx.save();
      ctx.font = 'bold 10px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineJoin = 'round';

      SORTED_NAUTICAL_SOUNDINGS.forEach((snd) => {
        const pt = geoToCanvas(snd.lon, snd.lat, width, height);
        if (pt.x <= -20 || pt.x >= width + 20 || pt.y <= -20 || pt.y >= height + 20) return;

        const cellKey = `${Math.round(pt.x / 38)}:${Math.round(pt.y / 22)}`;
        if (occupiedCells.has(cellKey)) return;
        occupiedCells.add(cellKey);

        const isShallow = snd.depthMeters <= 10;
        const isShelf = snd.depthMeters <= 25;

        let dotColor = '#0f172a';
        let textColor = '#0f172a';
        let haloColor = 'rgba(255, 255, 255, 0.94)';

        if (isNightMode) {
          dotColor = isShallow ? '#fb923c' : '#ef4444';
          textColor = isShallow ? '#fdba74' : '#fca5a5';
          haloColor = 'rgba(20, 4, 4, 0.92)';
        } else if (mapMode === 'vector') {
          // CHART (light blue sea background): dark ink / crimson shoal / amber shelf with crisp white halo
          if (isShallow) {
            dotColor = '#dc2626';
            textColor = '#b91c1c';
          } else if (isShelf) {
            dotColor = '#d97706';
            textColor = '#92400e';
          } else {
            dotColor = '#1e293b';
            textColor = '#0f172a';
          }
          haloColor = 'rgba(255, 255, 255, 0.94)';
        } else {
          // SATELLITE (dark ocean / turquoise shoal background): coral shoal / gold shelf / pure white deep
          if (isShallow) {
            dotColor = '#f97316';
            textColor = '#fb7185';
          } else if (isShelf) {
            dotColor = '#eab308';
            textColor = '#facc15';
          } else {
            dotColor = '#e2e8f0';
            textColor = '#f8fafc';
          }
          haloColor = 'rgba(2, 6, 23, 0.92)';
        }

        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isShallow ? 2.6 : 2.1, 0, Math.PI * 2);
        ctx.fillStyle = dotColor;
        ctx.fill();
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 1;
        ctx.stroke();

        const label = `${snd.depthMeters}m`;
        ctx.lineWidth = 3.2;
        ctx.strokeStyle = haloColor;
        ctx.strokeText(label, pt.x, pt.y - 3.5);
        ctx.fillStyle = textColor;
        ctx.fillText(label, pt.x, pt.y - 3.5);
      });
      ctx.restore();
    }

    // =========================================================================
    // 8. OFFSHORE OIL & GAS PLATFORMS
    // =========================================================================
    if (showOilPlatforms && activeZoom >= 12) {
      MARINE_OIL_PLATFORMS.forEach((platform: MarineOilPlatform) => {
        const pt = geoToCanvas(platform.lon, platform.lat, width, height);
        if (pt.x < -50 || pt.x > width + 50 || pt.y < -50 || pt.y > height + 50) return;

        ctx.save();
        // Platform Icon Box / Structure
        ctx.fillStyle = isNightMode ? '#7f1d1d' : '#f59e0b';
        ctx.fillRect(pt.x - 5, pt.y - 5, 10, 10);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(pt.x - 5, pt.y - 5, 10, 10);

        if (!isGestureActive) {
          const flareIntensity = (Math.sin(animPhase * 4) + 1) / 2;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 11 + flareIntensity * 5, 0, Math.PI * 2);
          ctx.fillStyle = platform.type === 'flair'
            ? `rgba(249, 115, 22, ${0.22 + flareIntensity * 0.2})`
            : `rgba(251, 191, 36, ${0.18 + flareIntensity * 0.16})`;
          ctx.fill();
        }

        // Platform Label Tag
        if (activeZoom >= 18) {
          ctx.font = 'bold 9px sans-serif';
          const labelText = `🏗️ ${platform.name} [${platform.field}]`;
          ctx.fillStyle = isNightMode ? 'rgba(30, 10, 10, 0.92)' : 'rgba(15, 23, 42, 0.92)';
          const tw = ctx.measureText(labelText).width + 8;
          ctx.fillRect(pt.x + 8, pt.y - 8, tw, 16);
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 1;
          ctx.strokeRect(pt.x + 8, pt.y - 8, tw, 16);

          ctx.fillStyle = '#fef08a';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelText, pt.x + 12, pt.y);
        }
        ctx.restore();
      });
    }

    // =========================================================================
    // 9. NAVIGATION BUOYS (IALA System)
    // =========================================================================
    if (showBuoys && activeZoom >= 14) {
      MARINE_BUOYS.forEach((buoy: MarineBuoy) => {
        const pt = geoToCanvas(buoy.lon, buoy.lat, width, height);
        if (pt.x < -40 || pt.x > width + 40 || pt.y < -40 || pt.y > height + 40) return;

        ctx.save();
        // Buoy Shape
        ctx.beginPath();
        if (buoy.buoyType === 'starboard') {
          // Green Conical
          ctx.moveTo(pt.x, pt.y - 6);
          ctx.lineTo(pt.x + 4, pt.y + 4);
          ctx.lineTo(pt.x - 4, pt.y + 4);
          ctx.closePath();
          ctx.fillStyle = '#16a34a';
        } else if (buoy.buoyType === 'port') {
          // Red Can
          ctx.rect(pt.x - 4, pt.y - 4, 8, 8);
          ctx.fillStyle = '#dc2626';
        } else {
          // Cardinal / Safe Water / Isolated Danger Sphere
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = buoy.color || '#eab308';
        }
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.stroke();

        if (!isGestureActive) {
          const buoyFlash = (Math.sin(animPhase * 5) + 1) / 2;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 9 + buoyFlash * 4, 0, Math.PI * 2);
          ctx.fillStyle = buoy.color === '#dc2626'
            ? `rgba(239, 68, 68, ${0.18 + buoyFlash * 0.18})`
            : buoy.color === '#16a34a'
            ? `rgba(34, 197, 94, ${0.18 + buoyFlash * 0.18})`
            : `rgba(234, 179, 8, ${0.18 + buoyFlash * 0.18})`;
          ctx.fill();
        }

        if (activeZoom >= 22) {
          ctx.font = 'bold 8.5px monospace';
          const buoyText = `🔘 ${buoy.name} [${buoy.lightChar}]`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.lineJoin = 'round';
          ctx.lineWidth = 3;
          ctx.strokeStyle = isNightMode
            ? 'rgba(20, 5, 5, 0.92)'
            : mapMode === 'vector'
            ? 'rgba(255, 255, 255, 0.94)'
            : 'rgba(2, 6, 23, 0.9)';
          ctx.strokeText(buoyText, pt.x + 8, pt.y);
          ctx.fillStyle = isNightMode ? '#fca5a5' : mapMode === 'vector' ? '#0f172a' : '#f8fafc';
          ctx.fillText(buoyText, pt.x + 8, pt.y);
        }
        ctx.restore();
      });
    }

    // =========================================================================
    // 10. MARINE LIGHTHOUSES (Rotating Light Beam)
    // =========================================================================
    if (showLighthouses && activeZoom >= 12) {
      MARINE_LIGHTHOUSES.forEach((lh: MarineLighthouse) => {
        const pt = geoToCanvas(lh.lon, lh.lat, width, height);
        if (pt.x < -50 || pt.x > width + 50 || pt.y < -50 || pt.y > height + 50) return;

        ctx.save();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#f59e0b';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        if (!isGestureActive) {
          const flashIntensity = (Math.sin(animPhase * (6 / lh.flashPeriodSec)) + 1) / 2;
          const beamRadius = 11 + flashIntensity * 8;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, beamRadius, 0, Math.PI * 2);
          ctx.fillStyle = lh.color === 'green'
            ? `rgba(16, 185, 129, ${0.15 + 0.25 * flashIntensity})`
            : lh.color === 'red'
            ? `rgba(239, 68, 68, ${0.15 + 0.25 * flashIntensity})`
            : `rgba(251, 191, 36, ${0.15 + 0.28 * flashIntensity})`;
          ctx.fill();
        }

        if (activeZoom >= 20) {
          ctx.font = 'bold 9px monospace';
          const labelText = `⚡ ${lh.name} [${lh.character}]`;
          ctx.fillStyle = isNightMode ? 'rgba(30, 10, 10, 0.85)' : 'rgba(15, 23, 42, 0.85)';
          const tw = ctx.measureText(labelText).width + 6;
          ctx.fillRect(pt.x + 8, pt.y - 7, tw, 14);
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.6)';
          ctx.lineWidth = 1;
          ctx.strokeRect(pt.x + 8, pt.y - 7, tw, 14);

          ctx.fillStyle = '#fef08a';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelText, pt.x + 11, pt.y);
        }
        ctx.restore();
      });
    }

    // =========================================================================
    // 11. MARINE PLACE LABELS (Capitals, World Cities, Islands, Ports, Straits)
    // =========================================================================
    if (showPlaceLabels) {
      MARINE_PLACE_LABELS.forEach((place: MarinePlaceLabel) => {
        if (activeZoom < place.minZoom) return;

        const pt = geoToCanvas(place.lon, place.lat, width, height);
        if (pt.x < -140 || pt.x > width + 140 || pt.y < -50 || pt.y > height + 50) return;

        // --- GLOBAL OCEANS ---
        if (place.type === 'ocean') {
          ctx.save();
          ctx.font = 'bold 16px sans-serif';
          ctx.fillStyle = isNightMode
            ? 'rgba(239, 68, 68, 0.4)'
            : mapMode === 'vector'
            ? 'rgba(30, 41, 59, 0.5)'
            : 'rgba(241, 245, 249, 0.5)';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const spaced = place.name.split('').join(' ');
          ctx.fillText(spaced, pt.x, pt.y);
          ctx.restore();
          return;
        }

        // --- SOVEREIGN COUNTRIES ---
        if (place.type === 'country') {
          ctx.save();
          ctx.font = 'bold 11px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const tw = ctx.measureText(place.name).width + 12;
          ctx.fillStyle = isNightMode ? 'rgba(30, 15, 10, 0.75)' : 'rgba(15, 23, 42, 0.75)';
          ctx.fillRect(pt.x - tw / 2, pt.y - 8, tw, 16);
          ctx.strokeStyle = isNightMode ? 'rgba(248, 113, 113, 0.5)' : 'rgba(251, 191, 36, 0.6)';
          ctx.lineWidth = 1;
          ctx.strokeRect(pt.x - tw / 2, pt.y - 8, tw, 16);
          ctx.fillStyle = isNightMode ? '#fca5a5' : '#fef08a';
          ctx.fillText(place.name, pt.x, pt.y);
          ctx.restore();
          return;
        }

        if (place.type === 'sea_label') {
          ctx.save();
          ctx.font = 'bold 15px sans-serif';
          ctx.fillStyle = isNightMode
            ? 'rgba(239, 68, 68, 0.22)'
            : mapMode === 'vector'
            ? 'rgba(30, 41, 59, 0.42)'
            : 'rgba(241, 245, 249, 0.35)';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(place.name, pt.x, pt.y);
          ctx.restore();
          return;
        }

        if (place.type === 'strait') {
          ctx.save();
          ctx.font = 'italic bold 12px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineWidth = 3;
          ctx.strokeStyle = isNightMode
            ? 'rgba(20, 5, 5, 0.9)'
            : mapMode === 'vector'
            ? 'rgba(255, 255, 255, 0.92)'
            : 'rgba(15, 23, 42, 0.85)';
          ctx.strokeText(`⚓ ${place.name}`, pt.x, pt.y);
          ctx.fillStyle = isNightMode
            ? '#fca5a5'
            : mapMode === 'vector'
            ? '#1e293b'
            : '#fef08a';
          ctx.fillText(`⚓ ${place.name}`, pt.x, pt.y);
          ctx.restore();
          return;
        }

        // --- PROVINCIAL CAPITALS & MAJOR CITIES ---
        if (place.type === 'provincial_capital') {
          ctx.save();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#dc2626';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 7.5, 0, Math.PI * 2);
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 1.2;
          ctx.stroke();

          ctx.font = 'bold 11px sans-serif';
          const labelText = `⭐ ${place.name}`;
          const tw = ctx.measureText(labelText).width + 8;
          ctx.fillStyle = isNightMode ? 'rgba(35, 15, 10, 0.92)' : 'rgba(15, 23, 42, 0.92)';
          ctx.fillRect(pt.x + 9, pt.y - 9, tw, 18);
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 1.2;
          ctx.strokeRect(pt.x + 9, pt.y - 9, tw, 18);

          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelText, pt.x + 13, pt.y);
          ctx.restore();
          return;
        }

        // --- GLOBAL WORLD METROPOLISES ---
        if (place.type === 'world_city') {
          ctx.save();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = '#f97316';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.font = 'bold 10px sans-serif';
          const labelText = place.name;
          const tw = ctx.measureText(labelText).width + 8;
          ctx.fillStyle = isNightMode ? 'rgba(25, 10, 10, 0.88)' : 'rgba(15, 23, 42, 0.88)';
          ctx.fillRect(pt.x + 7, pt.y - 8, tw, 16);
          ctx.strokeStyle = 'rgba(249, 115, 22, 0.6)';
          ctx.lineWidth = 1;
          ctx.strokeRect(pt.x + 7, pt.y - 8, tw, 16);

          ctx.fillStyle = '#fdba74';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelText, pt.x + 11, pt.y);
          ctx.restore();
          return;
        }

        // --- ISLANDS ---
        if (place.type === 'island') {
          ctx.save();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = isNightMode ? '#ef4444' : mapMode === 'vector' ? '#d97706' : '#fbbf24';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.font = 'bold 11px sans-serif';
          const labelText = place.name;
          const tw = ctx.measureText(labelText).width + 8;
          ctx.fillStyle = isNightMode ? 'rgba(20, 5, 5, 0.88)' : 'rgba(15, 23, 42, 0.88)';
          ctx.fillRect(pt.x + 6, pt.y - 8, tw, 16);
          ctx.strokeStyle = isNightMode ? '#7f1d1d' : 'rgba(245, 158, 11, 0.65)';
          ctx.lineWidth = 1;
          ctx.strokeRect(pt.x + 6, pt.y - 8, tw, 16);

          ctx.fillStyle = isNightMode ? '#fca5a5' : '#fef3c7';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelText, pt.x + 10, pt.y);
          ctx.restore();
          return;
        }

        // --- PORTS & COASTAL CITIES ---
        if (place.type === 'port' || place.type === 'coastal_city') {
          ctx.save();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
          ctx.fillStyle = place.type === 'port' ? '#10b981' : '#f59e0b';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.font = 'bold 10px sans-serif';
          const labelText = place.name;
          const tw = ctx.measureText(labelText).width + 6;
          ctx.fillStyle = isNightMode ? 'rgba(20, 5, 5, 0.85)' : 'rgba(15, 23, 42, 0.85)';
          ctx.fillRect(pt.x + 5, pt.y - 7, tw, 14);
          ctx.strokeStyle = isNightMode ? '#7f1d1d' : 'rgba(100, 116, 139, 0.5)';
          ctx.lineWidth = 1;
          ctx.strokeRect(pt.x + 5, pt.y - 7, tw, 14);

          ctx.fillStyle = isNightMode ? '#fca5a5' : place.type === 'port' ? '#6ee7b7' : '#fde68a';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelText, pt.x + 8, pt.y);
          ctx.restore();
        }
      });
    }

    // =========================================================================
    // 12. ACTIVE ROUTE & WAYPOINT LEGS (Strict Sequential Order & Navigation Highlighting)
    // =========================================================================
    if (activeRoute && activeRoute.waypoints.length > 0) {
      const wps = [...activeRoute.waypoints].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const currentLegIdx = navigationSession.currentLegIndex ?? 0;
      const isRouteNav = navigationSession.isNavigating && navigationSession.isRouteNavigation;

      // 1. Draw Track Line from Vessel Origin to First Destination Waypoint
      const boatPt = geoToCanvas(vesselLon, vesselLat, width, height);
      const firstWpPt = geoToCanvas(wps[0].longitude, wps[0].latitude, width, height);
      const originDist = calculateDistanceNm(vesselLat, vesselLon, wps[0].latitude, wps[0].longitude);
      const originBrg = calculateBearing(vesselLat, vesselLon, wps[0].latitude, wps[0].longitude);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(boatPt.x, boatPt.y);
      ctx.lineTo(firstWpPt.x, firstWpPt.y);
      ctx.strokeStyle = isNightMode
        ? 'rgba(239, 68, 68, 0.35)'
        : mapMode === 'vector'
        ? 'rgba(255, 255, 255, 0.85)'
        : 'rgba(15, 23, 42, 0.65)';
      ctx.lineWidth = 4.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(boatPt.x, boatPt.y);
      ctx.lineTo(firstWpPt.x, firstWpPt.y);
      ctx.strokeStyle = isNightMode ? '#ef4444' : mapMode === 'vector' ? '#7c3aed' : '#f59e0b';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([8, 5]);
      ctx.lineDashOffset = -animPhase * 6;
      ctx.stroke();
      ctx.setLineDash([]);

      const odx = firstWpPt.x - boatPt.x;
      const ody = firstWpPt.y - boatPt.y;
      const originLen = Math.hypot(odx, ody);
      if (originLen > 55) {
        const midOX = (boatPt.x + firstWpPt.x) / 2;
        const midOY = (boatPt.y + firstWpPt.y) / 2;
        const originLabel = `${originDist.toFixed(1)} NM • ${formatHeadingDeg(originBrg)}`;
        ctx.font = 'bold 9px monospace';
        const olW = ctx.measureText(originLabel).width + 8;
        ctx.fillStyle = isNightMode ? 'rgba(20, 5, 5, 0.9)' : 'rgba(15, 23, 42, 0.92)';
        ctx.fillRect(midOX - olW / 2, midOY - 8, olW, 16);
        ctx.strokeStyle = isNightMode ? '#ef4444' : mapMode === 'vector' ? '#a855f7' : '#f59e0b';
        ctx.lineWidth = 1;
        ctx.strokeRect(midOX - olW / 2, midOY - 8, olW, 16);
        ctx.fillStyle = isNightMode ? '#fca5a5' : mapMode === 'vector' ? '#e9d5ff' : '#fde68a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(originLabel, midOX, midOY);
      }
      ctx.restore();

      // 2. Draw overall Route Connection Lines between sequential waypoints
      if (wps.length > 1) {
        for (let i = 0; i < wps.length - 1; i++) {
          const wpA = wps[i];
          const wpB = wps[i + 1];
          const ptA = geoToCanvas(wpA.longitude, wpA.latitude, width, height);
          const ptB = geoToCanvas(wpB.longitude, wpB.latitude, width, height);

          const isPassedLeg = isRouteNav && i < currentLegIdx - 1;
          const isCurrentRouteLeg = isRouteNav && i === currentLegIdx - 1;

          // Contrasting casing under route line so it never blends with blue water
          ctx.beginPath();
          ctx.moveTo(ptA.x, ptA.y);
          ctx.lineTo(ptB.x, ptB.y);
          ctx.strokeStyle = mapMode === 'vector' && !isNightMode ? 'rgba(255, 255, 255, 0.85)' : 'rgba(15, 23, 42, 0.6)';
          ctx.lineWidth = isCurrentRouteLeg ? 5.5 : 4.2;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(ptA.x, ptA.y);
          ctx.lineTo(ptB.x, ptB.y);

          if (isPassedLeg) {
            ctx.strokeStyle = isNightMode ? '#15803d' : '#059669';
            ctx.lineWidth = 2.5;
            ctx.setLineDash([4, 4]);
          } else if (isCurrentRouteLeg) {
            ctx.strokeStyle = isNightMode ? '#ef4444' : '#f59e0b';
            ctx.lineWidth = 3.5;
            ctx.setLineDash([8, 4]);
            ctx.lineDashOffset = -animPhase * 6;
          } else {
            const customColor = activeRoute.color && activeRoute.color !== '#06b6d4' ? activeRoute.color : null;
            ctx.strokeStyle = customColor || (isNightMode ? '#ef4444' : mapMode === 'vector' ? '#7c3aed' : '#fb923c');
            ctx.lineWidth = 2.6;
            ctx.setLineDash([8, 4]);
          }

          ctx.stroke();
          ctx.setLineDash([]);

          // Directional Arrows and Leg Distance Badges
          const dx = ptB.x - ptA.x;
          const dy = ptB.y - ptA.y;
          const legLen = Math.hypot(dx, dy);
          if (legLen > 40) {
            const angle = Math.atan2(dy, dx);
            const midX = (ptA.x + ptB.x) / 2;
            const midY = (ptA.y + ptB.y) / 2;

            ctx.save();
            ctx.translate(midX, midY);
            ctx.rotate(angle);
            ctx.beginPath();
            ctx.moveTo(-5, -3.5);
            ctx.lineTo(3, 0);
            ctx.lineTo(-5, 3.5);
            ctx.strokeStyle = isCurrentRouteLeg 
              ? (isNightMode ? '#ef4444' : '#f59e0b') 
              : (isNightMode ? '#f87171' : mapMode === 'vector' ? '#7c3aed' : '#fb923c');
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.restore();

            if (legLen > 70) {
              const legDistNm = calculateDistanceNm(wpA.latitude, wpA.longitude, wpB.latitude, wpB.longitude);
              const legBrg = calculateBearing(wpA.latitude, wpA.longitude, wpB.latitude, wpB.longitude);
              const legLabel = `${legDistNm.toFixed(1)} NM • ${formatHeadingDeg(legBrg)}`;
              ctx.font = 'bold 8.5px monospace';
              const lw = ctx.measureText(legLabel).width + 8;
              ctx.fillStyle = isNightMode ? 'rgba(20, 5, 5, 0.85)' : 'rgba(15, 23, 42, 0.88)';
              ctx.fillRect(midX - lw / 2, midY + 8, lw, 14);
              ctx.strokeStyle = isNightMode ? '#7f1d1d' : mapMode === 'vector' ? '#9333ea' : '#f59e0b';
              ctx.lineWidth = 0.8;
              ctx.strokeRect(midX - lw / 2, midY + 8, lw, 14);
              ctx.fillStyle = isNightMode ? '#fca5a5' : mapMode === 'vector' ? '#e9d5ff' : '#fde68a';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(legLabel, midX, midY + 15);
            }
          }
        }
      }

      // Draw Individual Waypoint Markers
      wps.forEach((wp, idx) => {
        const pt = geoToCanvas(wp.longitude, wp.latitude, width, height);
        const isTarget = targetWaypoint?.id === wp.id;
        const isPassedWp = isRouteNav && idx < currentLegIdx;

        if (isTarget) {
          const pulseRadius = 14 + Math.sin(animPhase * 3) * 6;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pulseRadius, 0, Math.PI * 2);
          ctx.strokeStyle = isNightMode ? 'rgba(239, 68, 68, 0.8)' : 'rgba(245, 158, 11, 0.9)';
          ctx.lineWidth = 2;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y - (pulseRadius + 4));
          ctx.lineTo(pt.x, pt.y + (pulseRadius + 4));
          ctx.moveTo(pt.x - (pulseRadius + 4), pt.y);
          ctx.lineTo(pt.x + (pulseRadius + 4), pt.y);
          ctx.strokeStyle = isNightMode ? '#ef4444' : '#f59e0b';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isTarget ? 8 : 6, 0, Math.PI * 2);
        ctx.fillStyle = isTarget 
          ? (isNightMode ? '#ef4444' : '#f59e0b') 
          : isPassedWp
          ? (isNightMode ? '#15803d' : '#10b981')
          : (isNightMode ? '#b91c1c' : '#7c3aed');
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = isPassedWp ? '#ffffff' : '#0f172a';
        ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(isPassedWp ? '✓' : `${idx + 1}`, pt.x, pt.y);

        ctx.font = 'bold 11px sans-serif';
        const labelText = wp.name;
        const metrics = ctx.measureText(labelText);
        const badgeWidth = metrics.width + 12;

        ctx.fillStyle = isNightMode ? 'rgba(20, 5, 5, 0.9)' : 'rgba(15, 23, 42, 0.9)';
        ctx.fillRect(pt.x + 10, pt.y - 12, badgeWidth, 20);
        ctx.strokeStyle = isTarget 
          ? (isNightMode ? '#ef4444' : '#f59e0b') 
          : isPassedWp
          ? (isNightMode ? '#15803d' : '#10b981')
          : (isNightMode ? '#7f1d1d' : mapMode === 'vector' ? '#7c3aed' : '#fb923c');
        ctx.lineWidth = isTarget ? 1.5 : 1;
        ctx.strokeRect(pt.x + 10, pt.y - 12, badgeWidth, 20);

        ctx.fillStyle = isTarget 
          ? (isNightMode ? '#fca5a5' : '#fbbf24') 
          : isPassedWp 
          ? '#6ee7b7'
          : '#f8fafc';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelText, pt.x + 15, pt.y - 2);
      });
    }

    // =========================================================================
    // 12B. USER CUSTOM FLAG MARKS (Distinctive High-Visibility Flags & Labels)
    // =========================================================================
    if (showUserTags && userTags.length > 0) {
      userTags.forEach((tag) => {
        const pt = geoToCanvas(tag.longitude, tag.latitude, width, height);
        if (pt.x < -150 || pt.x > width + 150 || pt.y < -150 || pt.y > height + 150) return;

        const tagColor = tag.color || '#ec4899';
        const pulse = Math.sin(animPhase * 3) * 3;

        // 1. Draw Flagpole
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y);
        ctx.lineTo(pt.x, pt.y - 24);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // 2. Triangular Nautical Pennant Flag
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y - 24);
        ctx.lineTo(pt.x + 16, pt.y - 17);
        ctx.lineTo(pt.x, pt.y - 10);
        ctx.closePath();
        ctx.fillStyle = tagColor;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // 3. Ground beacon pin & pulsating ring
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = tagColor;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 8 + pulse, 0, Math.PI * 2);
        ctx.strokeStyle = `${tagColor}88`;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // 4. Distinctive Badge Background with neon border
        const labelText = `⚑ ${tag.name}`;
        ctx.font = 'bold 11px sans-serif';
        const tw = ctx.measureText(labelText).width;
        const badgeW = tw + 14;
        const badgeH = 20;

        ctx.fillStyle = isNightMode ? 'rgba(30, 5, 10, 0.95)' : 'rgba(15, 23, 42, 0.94)';
        ctx.fillRect(pt.x + 18, pt.y - 26, badgeW, badgeH);

        ctx.strokeStyle = tagColor;
        ctx.lineWidth = 1.8;
        ctx.strokeRect(pt.x + 18, pt.y - 26, badgeW, badgeH);

        // 5. White Bold Label text
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelText, pt.x + 25, pt.y - 16);
      });
    }

    // =========================================================================
    // 13. DIRECT NAVIGATION TRACK VISUALIZATION (To Destination Waypoint)
    // =========================================================================
    if (navigationSession.isNavigating && targetWaypoint) {
      const boatPt = geoToCanvas(vesselLon, vesselLat, width, height);
      const targetPt = geoToCanvas(targetWaypoint.longitude, targetWaypoint.latitude, width, height);

      const directDist = calculateDistanceNm(vesselLat, vesselLon, targetWaypoint.latitude, targetWaypoint.longitude);
      const directBrg = calculateBearing(vesselLat, vesselLon, targetWaypoint.latitude, targetWaypoint.longitude);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(boatPt.x, boatPt.y);
      ctx.lineTo(targetPt.x, targetPt.y);
      ctx.strokeStyle = isNightMode ? 'rgba(239, 68, 68, 0.3)' : 'rgba(245, 158, 11, 0.35)';
      ctx.lineWidth = 8;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(boatPt.x, boatPt.y);
      ctx.lineTo(targetPt.x, targetPt.y);
      ctx.strokeStyle = isNightMode ? '#ef4444' : '#f59e0b';
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 6]);
      ctx.lineDashOffset = -animPhase * 8;
      ctx.stroke();
      ctx.setLineDash([]);

      const dx = targetPt.x - boatPt.x;
      const dy = targetPt.y - boatPt.y;
      const totalLen = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      if (totalLen > 60) {
        const numArrows = Math.min(6, Math.floor(totalLen / 80));
        for (let i = 1; i <= numArrows; i++) {
          const arrowX = boatPt.x + (dx * (i / (numArrows + 1)));
          const arrowY = boatPt.y + (dy * (i / (numArrows + 1)));

          ctx.save();
          ctx.translate(arrowX, arrowY);
          ctx.rotate(angle);
          ctx.beginPath();
          ctx.moveTo(-6, -4);
          ctx.lineTo(2, 0);
          ctx.lineTo(-6, 4);
          ctx.strokeStyle = isNightMode ? '#ffffff' : '#0f172a';
          ctx.lineWidth = 2.5;
          ctx.stroke();
          ctx.restore();
        }
      }

      const midX = (boatPt.x + targetPt.x) / 2;
      const midY = (boatPt.y + targetPt.y) / 2;
      const navBadgeText = `NAV COURSE: ${directDist.toFixed(1)} NM • ${formatHeadingDeg(directBrg)}`;
      ctx.font = 'bold 10px monospace';
      const badgeW = ctx.measureText(navBadgeText).width + 14;

      ctx.fillStyle = isNightMode ? 'rgba(30, 5, 5, 0.95)' : 'rgba(15, 23, 42, 0.95)';
      ctx.fillRect(midX - badgeW / 2, midY - 10, badgeW, 20);
      ctx.strokeStyle = isNightMode ? '#ef4444' : '#f59e0b';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(midX - badgeW / 2, midY - 10, badgeW, 20);

      ctx.fillStyle = isNightMode ? '#fca5a5' : '#fef08a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(navBadgeText, midX, midY);
      ctx.restore();
    }

    // =========================================================================
    // 14. LIVE VESSEL BOAT MARKER & RANGE RINGS (GPS Heading COG in Route/Nav)
    // =========================================================================
    {
      const boatPt = geoToCanvas(vesselLon, vesselLat, width, height);
      const isRouteOrNavActive = navigationSession.isNavigating || !!activeRoute || !!targetWaypoint || isAddWaypointMode;
      const validGpsHeading = (gps.heading !== null && !isNaN(gps.heading)) ? gps.heading : null;
      const headingDeg = activeHeadingMode === 'gps'
        ? (validGpsHeading ?? lastValidGpsHeadingRef.current ?? (compass.trueHeading || compass.magneticHeading || 0))
        : (compass.trueHeading || compass.magneticHeading || validGpsHeading || 0);
      const headingRad = (headingDeg * Math.PI) / 180;

      if (showRangeRings) {
        const boatLatRad = (vesselLat * Math.PI) / 180;
        const cosBoatLat = Math.max(0.15, Math.cos(boatLatRad));
        const nmPixels = (activeZoom * 10) / (60 * cosBoatLat);
        const mPixels = nmPixels / 1852;

        if (activeZoom > 1000) {
          // Harbor Docking & Close-Quarters Navigation: Rings in Meters (25m, 50m, 100m, 250m)
          [25, 50, 100, 250].forEach((ringM) => {
            const radius = mPixels * ringM;
            if (radius > 12 && radius < Math.max(width, height) * 1.8) {
              ctx.beginPath();
              ctx.arc(boatPt.x, boatPt.y, radius, 0, Math.PI * 2);
              ctx.strokeStyle = isNightMode
                ? 'rgba(239, 68, 68, 0.35)'
                : mapMode === 'vector'
                ? 'rgba(30, 41, 59, 0.45)'
                : 'rgba(226, 232, 240, 0.42)';
              ctx.lineWidth = 1;
              ctx.setLineDash([3, 4]);
              ctx.stroke();
              ctx.setLineDash([]);

              ctx.fillStyle = isNightMode
                ? 'rgba(239, 68, 68, 0.7)'
                : mapMode === 'vector'
                ? '#1e293b'
                : 'rgba(226, 232, 240, 0.9)';
              ctx.font = 'bold 8.5px monospace';
              ctx.fillText(`${ringM}m`, boatPt.x + radius + 2, boatPt.y - 2);
            }
          });
        } else if (activeZoom > 15) {
          // Open Sea / Coastal Navigation: Nautical Miles
          const ringDistances = activeZoom > 200 ? [0.25, 0.5, 1] : [1, 2, 5];
          ringDistances.forEach((ringNm) => {
            const radius = nmPixels * ringNm;
            if (radius > 12 && radius < Math.max(width, height) * 1.8) {
              ctx.beginPath();
              ctx.arc(boatPt.x, boatPt.y, radius, 0, Math.PI * 2);
              ctx.strokeStyle = isNightMode
                ? 'rgba(239, 68, 68, 0.25)'
                : mapMode === 'vector'
                ? 'rgba(30, 41, 59, 0.4)'
                : 'rgba(226, 232, 240, 0.38)';
              ctx.lineWidth = 1;
              ctx.setLineDash([3, 4]);
              ctx.stroke();
              ctx.setLineDash([]);

              ctx.fillStyle = isNightMode
                ? 'rgba(239, 68, 68, 0.6)'
                : mapMode === 'vector'
                ? '#1e293b'
                : 'rgba(226, 232, 240, 0.85)';
              ctx.font = 'bold 8.5px monospace';
              ctx.fillText(`${ringNm}NM`, boatPt.x + radius + 2, boatPt.y - 2);
            }
          });
        }
      }

      // Heading Vector Line (with high-visibility Red casing/border against blue sea)
      const vectorLen = Math.max(35, Math.min(120, (gps.speedKnots || 5) * 6));
      const headX = boatPt.x + Math.sin(headingRad) * vectorLen;
      const headY = boatPt.y - Math.cos(headingRad) * vectorLen;

      // 1. Red Outer Casing Border
      ctx.beginPath();
      ctx.moveTo(boatPt.x, boatPt.y);
      ctx.lineTo(headX, headY);
      ctx.strokeStyle = '#dc2626'; // Vivid Red border
      ctx.lineWidth = 4.5;
      ctx.lineCap = 'round';
      ctx.stroke();

      // 2. Inner High-Contrast Gold Core line
      ctx.beginPath();
      ctx.moveTo(boatPt.x, boatPt.y);
      ctx.lineTo(headX, headY);
      ctx.strokeStyle = isNightMode ? '#ef4444' : '#fbbf24';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Arrow tip with Red border and Gold fill
      ctx.save();
      ctx.translate(headX, headY);
      ctx.rotate(headingRad);
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(-5, 4);
      ctx.lineTo(5, 4);
      ctx.closePath();
      ctx.fillStyle = isNightMode ? '#ef4444' : '#fbbf24';
      ctx.fill();
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();

      // Vessel Symbol (Nautical Hull) with Vivid RED Outline
      ctx.save();
      ctx.translate(boatPt.x, boatPt.y);
      ctx.rotate(headingRad);

      ctx.beginPath();
      ctx.moveTo(0, -13); // Bow
      ctx.lineTo(8, 2);   // Starboard Mid
      ctx.lineTo(5.5, 11);  // Starboard Stern
      ctx.lineTo(-5.5, 11); // Port Stern
      ctx.lineTo(-8, 2);  // Port Mid
      ctx.closePath();

      // Hull Fill (High-contrast Gold-Amber distinct from sea blue)
      ctx.fillStyle = isNightMode ? '#ef4444' : '#f59e0b';
      ctx.fill();

      // High-contrast Red Outer Stroke
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 2.8;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Center Position Dot
      ctx.beginPath();
      ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
    // END ROTATED MAP CONTEXT

    // =========================================================================
    // 16. NAUTICAL SCALE BAR & ACCURATE DISTANCE INDICATOR (Bottom-Left)
    // =========================================================================
    {
      const barX = 20;
      const barY = height - 26;
      const latRad = (activeCenter[1] * Math.PI) / 180;
      const cosLat = Math.max(0.15, Math.cos(latRad));
      
      // Calculate Nautical Miles per pixel at current center latitude
      // 1 degree lat = 60 NM; worldPixels = activeZoom * 3600
      const nmPerPixel = (360 * cosLat * 60) / (activeZoom * 3600);

      // Target bar display width around 100 pixels
      const rawNm = nmPerPixel * 100;
      let barNm = 1;
      let barLabel = '1 NM';

      if (rawNm >= 1500) {
        barNm = Math.round(rawNm / 500) * 500;
        barLabel = `${barNm} NM`;
      } else if (rawNm >= 300) {
        barNm = Math.round(rawNm / 100) * 100;
        barLabel = `${barNm} NM`;
      } else if (rawNm >= 60) {
        barNm = Math.round(rawNm / 25) * 25;
        barLabel = `${barNm} NM`;
      } else if (rawNm >= 15) {
        barNm = Math.round(rawNm / 5) * 5;
        barLabel = `${barNm} NM`;
      } else if (rawNm >= 3) {
        barNm = Math.round(rawNm);
        barLabel = `${barNm} NM`;
      } else if (rawNm >= 0.7) {
        barNm = 0.5;
        barLabel = '0.5 NM';
      } else if (rawNm >= 0.15) {
        barNm = 0.1;
        barLabel = `${Math.round(barNm * 1852)} m`;
      } else {
        barNm = rawNm;
        barLabel = `${Math.max(10, Math.round(barNm * 1852))} m`;
      }

      const barWidthPx = barNm / nmPerPixel;

      if (barWidthPx > 10 && barWidthPx < 320) {
        ctx.save();
        // Scale Bar Background Pill
        ctx.fillStyle = isNightMode ? 'rgba(20, 5, 5, 0.85)' : 'rgba(15, 23, 42, 0.88)';
        ctx.fillRect(barX - 6, barY - 15, barWidthPx + 12, 22);
        ctx.strokeStyle = isNightMode ? 'rgba(239, 68, 68, 0.4)' : 'rgba(251, 191, 36, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(barX - 6, barY - 15, barWidthPx + 12, 22);

        // Bar line with end ticks
        ctx.beginPath();
        ctx.moveTo(barX, barY - 3);
        ctx.lineTo(barX, barY + 3);
        ctx.moveTo(barX, barY);
        ctx.lineTo(barX + barWidthPx, barY);
        ctx.moveTo(barX + barWidthPx, barY - 3);
        ctx.lineTo(barX + barWidthPx, barY + 3);
        ctx.strokeStyle = isNightMode ? '#ef4444' : '#fbbf24';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Label
        ctx.font = 'bold 9px monospace';
        ctx.fillStyle = isNightMode ? '#fca5a5' : '#f8fafc';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(barLabel, barX + barWidthPx / 2, barY - 3);
        ctx.restore();
      }
    }

  }, [
    vesselLon, 
    vesselLat, 
    gps, 
    compass, 
    activeRoute, 
    targetWaypoint, 
    navigationSession, 
    isNightMode, 
    mapMode,
    liveProvider,
    showLiveSeamarks,
    isOnline,
    showBathymetry, 
    showGraticule, 
    showSoundings, 
    showPlaceLabels, 
    showLighthouses,
    showShippingLanes,
    showAnchorages,
    showHazards,
    showOilPlatforms,
    showBuoys,
    showPipelines,
    showTidalStreams,
    showRangeRings, 
    showUserTags,
    userTags,
    geoToCanvas, 
    canvasToGeo,
    triggerTileRedraw
  ]);

  renderChartRef.current = renderChart;

  // On-demand redraw when chart inputs or active visibility change (0% idle CPU!)
  useEffect(() => {
    if (!isActive) {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      return;
    }
    scheduleRender();
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [renderChart, isActive, scheduleRender]);

  // Low-rate beacon/route pulse ONLY during active navigation (paused while user drags/pinches)
  useEffect(() => {
    if (!isActive || !navigationSession.isNavigating) return;
    const pulseTimer = setInterval(() => {
      if (!isDraggingRef.current && !isPinchingRef.current && !zoomAnimRef.current) {
        scheduleRender();
      }
    }, 240);
    return () => clearInterval(pulseTimer);
  }, [isActive, navigationSession.isNavigating, scheduleRender]);

  // Resize canvas when container size changes or chart tab becomes active
  useEffect(() => {
    if (!isActive) return;
    const handleResize = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas) return;

      const dpr = getChartDpr();
      let displayW = 0;
      let displayH = 0;

      if (isFullscreen) {
        displayW = window.innerWidth || document.documentElement.clientWidth || 800;
        displayH = window.innerHeight || document.documentElement.clientHeight || 600;
      } else if (container) {
        const rect = container.getBoundingClientRect();
        displayW = rect.width;
        displayH = rect.height;
      }

      if (displayW <= 0) displayW = container?.clientWidth || window.innerWidth || 800;
      if (displayH <= 0) displayH = container?.clientHeight || 500;

      const targetW = Math.max(200, Math.round(displayW * dpr));
      const targetH = Math.max(200, Math.round(displayH * dpr));

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      scheduleRender();
    };

    handleResize();
    const rafId = requestAnimationFrame(handleResize);
    const timer = setTimeout(handleResize, 60);

    const resizeObserver = new ResizeObserver(() => {
      handleResize();
    });

    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    window.addEventListener('resize', handleResize);

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(timer);
      resizeObserver.disconnect();
      window.removeEventListener('resize', handleResize);
    };
  }, [isFullscreen, isActive, scheduleRender]);

  // Mouse Pan / Zoom Handlers (zero React re-renders during active drag/wheel!)
  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    zoomAnimRef.current = null;
    panVelocityRef.current = { vx: 0, vy: 0 };
    isDraggingRef.current = true;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    touchStartPosRef.current = { x: e.clientX, y: e.clientY };
    lastMoveSampleTimeRef.current = performance.now();
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDraggingRef.current) return;

    const now = performance.now();
    const dt = Math.max(4, now - lastMoveSampleTimeRef.current);
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    lastMoveSampleTimeRef.current = now;

    if (dt < 80) {
      panVelocityRef.current.vx = panVelocityRef.current.vx * 0.65 + (dx / dt) * 0.35;
      panVelocityRef.current.vy = panVelocityRef.current.vy * 0.65 + (dy / dt) * 0.35;
    }

    // Pan geographically across the world, respecting map rotation
    const rot = mapRotationRadRef.current;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const dx0 = dx * cosR + dy * sinR;
    const dy0 = -dx * sinR + dy * cosR;

    const currentZoom = zoomRef.current;
    const worldPixels = currentZoom * 3600;
    const dLon = (dx0 / worldPixels) * 360;
    const cy = latToMercatorY(centerRef.current[1]) * worldPixels;
    const newCy = cy - dy0;
    const newLat = mercatorYToLat(newCy / worldPixels);

    let newLon = centerRef.current[0] - dLon;
    newLon = ((newLon + 180) % 360 + 360) % 360 - 180;

    centerRef.current = [newLon, Math.max(-85, Math.min(85, newLat))];

    if (autoFollowVesselRef.current) {
      autoFollowVesselRef.current = false;
      setAutoFollowVessel(false);
    }
    scheduleRender();
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        setCursorCoords(canvasToGeo(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height));
      }
      if (performance.now() - lastMoveSampleTimeRef.current > 70) {
        panVelocityRef.current = { vx: 0, vy: 0 };
      }
      if (Math.hypot(panVelocityRef.current.vx, panVelocityRef.current.vy) > 0.12) {
        scheduleRender();
      } else {
        panVelocityRef.current = { vx: 0, vy: 0 };
        setCenter([centerRef.current[0], centerRef.current[1]]);
        scheduleRender();
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    zoomAnimRef.current = null;
    panVelocityRef.current = { vx: 0, vy: 0 };

    const rect = canvas.getBoundingClientRect();
    const zoomFactor = e.deltaY < 0 ? 1.25 : 0.8;
    const newZoom = Math.max(0.4, Math.min(2500000, zoomRef.current * zoomFactor));

    const cursorX = e.clientX - rect.left;
    const cursorY = e.clientY - rect.top;
    const geoBefore = canvasToGeo(cursorX, cursorY, rect.width, rect.height);

    const worldPixels = newZoom * 3600;
    const targetPx = lonToMercatorX(geoBefore.lon) * worldPixels;
    const targetPy = latToMercatorY(geoBefore.lat) * worldPixels;

    const focusX = rect.width / 2 + screenAnchorOffsetRef.current.x;
    const focusY = rect.height / 2 + screenAnchorOffsetRef.current.y;
    const dxS = cursorX - focusX;
    const dyS = cursorY - focusY;
    const rot = mapRotationRadRef.current;
    const unrotDx = rot !== 0 ? dxS * Math.cos(rot) + dyS * Math.sin(rot) : dxS;
    const unrotDy = rot !== 0 ? -dxS * Math.sin(rot) + dyS * Math.cos(rot) : dyS;

    const newCx = targetPx - unrotDx;
    const newCy = targetPy - unrotDy;

    let newCenterLon = mercatorXToLon(newCx / worldPixels);
    newCenterLon = ((newCenterLon + 180) % 360 + 360) % 360 - 180;
    const newCenterLat = mercatorYToLat(newCy / worldPixels);

    zoomRef.current = newZoom;
    centerRef.current = [newCenterLon, Math.max(-85, Math.min(85, newCenterLat))];

    if (autoFollowVesselRef.current) {
      autoFollowVesselRef.current = false;
      setAutoFollowVessel(false);
    }

    scheduleRender();
    if (wheelSyncTimerRef.current) clearTimeout(wheelSyncTimerRef.current);
    wheelSyncTimerRef.current = setTimeout(() => {
      setZoom(zoomRef.current);
      setCenter([centerRef.current[0], centerRef.current[1]]);
      scheduleRender();
    }, 140);
  };

  // Comprehensive hit-testing for User Custom Flags (covers pin base, flagpole, triangular pennant, and badge label)
  const isClickOnUserTag = useCallback((clickX: number, clickY: number, tag: UserTag, width: number, height: number): boolean => {
    const pt = geoToCanvas(tag.longitude, tag.latitude, width, height);
    // 1. Check circular radius around bottom pin (generous 36px radius)
    const dBase = Math.hypot(clickX - pt.x, clickY - pt.y);
    if (dBase <= 36) return true;

    // 2. Check circular radius around upper flagpole & triangle cloth
    const dTop = Math.hypot(clickX - (pt.x + 8), clickY - (pt.y - 17));
    if (dTop <= 36) return true;

    // 3. Check bounding rectangle covering flag and badge text
    const badgeW = (tag.name.length + 3) * 9 + 30;
    if (
      clickX >= pt.x - 20 &&
      clickX <= pt.x + 25 + badgeW &&
      clickY >= pt.y - 40 &&
      clickY <= pt.y + 18
    ) {
      return true;
    }
    return false;
  }, [geoToCanvas]);

  // Native Touch & Gesture handling on Canvas: Ultra-fluid 60fps panning, inertia & midpoint pinch-to-zoom;
  // when NOT fullscreen, allow native vertical page touch-scroll on 1-finger while supporting 2-finger pinch!
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleNativeTouchStart = (e: TouchEvent) => {
      if (!isFullscreen && e.touches.length < 2) return;
      if (e.cancelable) e.preventDefault();

      zoomAnimRef.current = null;
      panVelocityRef.current = { vx: 0, vy: 0 };

      if (e.touches.length === 1) {
        if (Date.now() - pinchEndTimeRef.current < 120) {
          return;
        }
        const t = e.touches[0];
        dragStartRef.current = { x: t.clientX, y: t.clientY };
        touchStartPosRef.current = { x: t.clientX, y: t.clientY };
        touchStartTimeRef.current = Date.now();
        lastMoveSampleTimeRef.current = performance.now();
        isDraggingRef.current = true;
      } else if (e.touches.length >= 2) {
        const dist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        const rect = canvas.getBoundingClientRect();
        lastPinchMidRef.current = {
          x: (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left,
          y: (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top,
        };
        touchDistanceRef.current = dist;
        // Two-finger twist rotation is ONLY enabled during active navigation!
        if (navigationSessionRef.current.isNavigating) {
          touchAngleRef.current = Math.atan2(
            e.touches[1].clientY - e.touches[0].clientY,
            e.touches[1].clientX - e.touches[0].clientX
          );
        } else {
          touchAngleRef.current = null;
        }
        isPinchingRef.current = true;
        isDraggingRef.current = false;
      }
    };

    const handleNativeTouchMove = (e: TouchEvent) => {
      if (!isFullscreen && !isPinchingRef.current && e.touches.length < 2) return;
      if (e.cancelable) e.preventDefault();

      // 1. Two-finger midpoint pinch-to-zoom + simultaneous pan & twist
      if (e.touches.length >= 2 && touchDistanceRef.current !== null) {
        isPinchingRef.current = true;
        isDraggingRef.current = false;
        const rect = canvas.getBoundingClientRect();
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
        const prevMidX = lastPinchMidRef.current ? lastPinchMidRef.current.x : midX;
        const prevMidY = lastPinchMidRef.current ? lastPinchMidRef.current.y : midY;

        const newDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        if (touchDistanceRef.current > 0) {
          const geoUnderFingers = canvasToGeo(prevMidX, prevMidY, rect.width, rect.height);
          const factor = newDist / touchDistanceRef.current;
          const newZoom = Math.max(0.4, Math.min(2500000, zoomRef.current * factor));
          zoomRef.current = newZoom;

          if (autoFollowVesselRef.current) {
            centerRef.current = [vesselLonRef.current, vesselLatRef.current];
          } else {
            const worldPixels = newZoom * 3600;
            const targetPx = lonToMercatorX(geoUnderFingers.lon) * worldPixels;
            const targetPy = latToMercatorY(geoUnderFingers.lat) * worldPixels;
            const focusX = rect.width / 2 + screenAnchorOffsetRef.current.x;
            const focusY = rect.height / 2 + screenAnchorOffsetRef.current.y;
            const dxS = midX - focusX;
            const dyS = midY - focusY;
            const rot = mapRotationRadRef.current;
            const unrotDx = rot !== 0 ? dxS * Math.cos(rot) + dyS * Math.sin(rot) : dxS;
            const unrotDy = rot !== 0 ? -dxS * Math.sin(rot) + dyS * Math.cos(rot) : dyS;
            const newCx = targetPx - unrotDx;
            const newCy = targetPy - unrotDy;
            let newCenterLon = mercatorXToLon(newCx / worldPixels);
            newCenterLon = ((newCenterLon + 180) % 360 + 360) % 360 - 180;
            const newCenterLat = mercatorYToLat(newCy / worldPixels);
            centerRef.current = [newCenterLon, Math.max(-85, Math.min(85, newCenterLat))];
          }
        }
        touchDistanceRef.current = newDist;
        lastPinchMidRef.current = { x: midX, y: midY };

        // Two-finger twist to rotate map (ONLY active when navigation is active!)
        if (navigationSessionRef.current.isNavigating) {
          const newAngle = Math.atan2(
            e.touches[1].clientY - e.touches[0].clientY,
            e.touches[1].clientX - e.touches[0].clientX
          );
          if (touchAngleRef.current !== null) {
            let deltaAngle = newAngle - touchAngleRef.current;
            while (deltaAngle > Math.PI) deltaAngle -= Math.PI * 2;
            while (deltaAngle < -Math.PI) deltaAngle += Math.PI * 2;
            if (Math.abs(deltaAngle) > 0.035) {
              mapOrientationRef.current = 'free';
              const newDeg = (customRotationDegRef.current + (deltaAngle * 180) / Math.PI + 360) % 360;
              customRotationDegRef.current = newDeg;
              touchAngleRef.current = newAngle;
            }
          } else {
            touchAngleRef.current = newAngle;
          }
        }
        scheduleRender();
        return;
      }

      // Ignore single-finger touch moves briefly after pinching
      if (isPinchingRef.current || Date.now() - pinchEndTimeRef.current < 120) {
        return;
      }

      // 2. Single-finger 60fps pan across the world (zero React re-renders!)
      if (e.touches.length === 1 && isDraggingRef.current) {
        const t = e.touches[0];
        const now = performance.now();
        const dt = Math.max(4, now - lastMoveSampleTimeRef.current);
        const dx = t.clientX - dragStartRef.current.x;
        const dy = t.clientY - dragStartRef.current.y;
        dragStartRef.current = { x: t.clientX, y: t.clientY };
        lastMoveSampleTimeRef.current = now;

        if (dt < 80) {
          panVelocityRef.current.vx = panVelocityRef.current.vx * 0.6 + (dx / dt) * 0.4;
          panVelocityRef.current.vy = panVelocityRef.current.vy * 0.6 + (dy / dt) * 0.4;
        }

        // Pan geographically across the world, respecting map rotation
        const rot = mapRotationRadRef.current;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        const dx0 = dx * cosR + dy * sinR;
        const dy0 = -dx * sinR + dy * cosR;

        const currentZoom = zoomRef.current;
        const worldPixels = currentZoom * 3600;
        const dLon = (dx0 / worldPixels) * 360;
        const cy = latToMercatorY(centerRef.current[1]) * worldPixels;
        const newCy = cy - dy0;
        const newLat = mercatorYToLat(newCy / worldPixels);

        let newLon = centerRef.current[0] - dLon;
        newLon = ((newLon + 180) % 360 + 360) % 360 - 180;

        centerRef.current = [newLon, Math.max(-85, Math.min(85, newLat))];

        if (autoFollowVesselRef.current) {
          autoFollowVesselRef.current = false;
          setAutoFollowVessel(false);
        }

        scheduleRender();
      }
    };

    const handleNativeTouchEnd = (e: TouchEvent) => {
      if (!isFullscreen && !isPinchingRef.current && !isDraggingRef.current) return;
      if (e.cancelable) e.preventDefault();

      // Check if all touches released
      if (e.touches.length === 0) {
        touchAngleRef.current = null;
        lastPinchMidRef.current = null;
        const wasPinching = isPinchingRef.current;
        if (wasPinching) {
          isPinchingRef.current = false;
          pinchEndTimeRef.current = Date.now();
          panVelocityRef.current = { vx: 0, vy: 0 };
          if (mapOrientationRef.current !== mapOrientation) {
            setMapOrientation(mapOrientationRef.current);
          }
          if (customRotationDegRef.current !== customRotationDeg) {
            setCustomRotationDeg(customRotationDegRef.current);
          }
          setZoom(zoomRef.current);
          setCenter([centerRef.current[0], centerRef.current[1]]);
          scheduleRender();
        }
        touchDistanceRef.current = null;

        // Check if this was a fast tap (under 320ms, moved < 14px) and NOT a pinch release
        const timeDiff = Date.now() - touchStartTimeRef.current;
        const lastPos = dragStartRef.current;
        const startPos = touchStartPosRef.current;
        const distMoved = Math.hypot(lastPos.x - startPos.x, lastPos.y - startPos.y);
        let didTapAction = false;

        if (!wasPinching && timeDiff < 320 && distMoved < 14 && Date.now() - pinchEndTimeRef.current > 180) {
          didTapAction = true;
          panVelocityRef.current = { vx: 0, vy: 0 };
          const rect = canvas.getBoundingClientRect();
          const clickX = startPos.x - rect.left;
          const clickY = startPos.y - rect.top;
          const now = Date.now();
          const lastTap = lastTapRef.current;
          const isDoubleTap = !!(
            lastTap && 
            (now - lastTap.time < 420) && 
            Math.hypot(clickX - lastTap.x, clickY - lastTap.y) < 40
          );

          // 0. If Flag Placement Mode is active, drop flag at tap location immediately!
          if (isAddFlagMode) {
            const geo = canvasToGeo(clickX, clickY, rect.width, rect.height);
            dropFlagAtGeo(geo.lat, geo.lon);
            lastTapRef.current = null;
          } else if (isAddWaypointMode) {
            if (isDoubleTap && onMapClickAddWaypoint) {
              const { lat, lon } = canvasToGeo(clickX, clickY, rect.width, rect.height);
              onMapClickAddWaypoint(lat, lon);
              lastTapRef.current = null;
            } else {
              lastTapRef.current = { time: now, x: clickX, y: clickY };
            }
          } else {
            let handledWaypoint = false;

            // 1. Double tap on Flag -> Enter Flag Menu/Modal to edit, delete or navigate
            if (isDoubleTap && showUserTags && userTags.length > 0) {
              for (const tag of userTags) {
                if (isClickOnUserTag(clickX, clickY, tag, rect.width, rect.height)) {
                  if (flagClickTimerRef.current) {
                    clearTimeout(flagClickTimerRef.current);
                    flagClickTimerRef.current = null;
                  }
                  setTagToEdit(tag);
                  setIsTagModalOpen(true);
                  handledWaypoint = true;
                  lastTapRef.current = null;
                  break;
                }
              }
            }

            // 2. Single tap on Flag -> Debounced NAVIGATE so double-tap opens edit menu instead!
            if (!handledWaypoint && !isDoubleTap && showUserTags && userTags.length > 0) {
              for (const tag of userTags) {
                if (isClickOnUserTag(clickX, clickY, tag, rect.width, rect.height)) {
                  if (flagClickTimerRef.current) {
                    clearTimeout(flagClickTimerRef.current);
                    flagClickTimerRef.current = null;
                  }
                  flagClickTimerRef.current = setTimeout(() => {
                    handleNavigateToUserTag(tag);
                    flagClickTimerRef.current = null;
                  }, 280);
                  handledWaypoint = true;
                  lastTapRef.current = { time: now, x: clickX, y: clickY };
                  break;
                }
              }
            }

            // 3. Check tap on Route Waypoints
            if (!handledWaypoint && activeRoute && onSelectWaypoint) {
              for (const wp of activeRoute.waypoints) {
                const wpPt = geoToCanvas(wp.longitude, wp.latitude, rect.width, rect.height);
                const d = Math.hypot(clickX - wpPt.x, clickY - wpPt.y);
                if (d <= 28) {
                  onSelectWaypoint(wp);
                  handledWaypoint = true;
                  break;
                }
              }
            }

            if (!handledWaypoint) {
              if (isDoubleTap) {
                animateZoomTo(
                  zoomRef.current * 2.0,
                  autoFollowVesselRef.current ? undefined : clickX,
                  autoFollowVesselRef.current ? undefined : clickY,
                  190
                );
                lastTapRef.current = null;
              } else {
                lastTapRef.current = { time: now, x: clickX, y: clickY };
              }
            }
          }
        }

        if (isDraggingRef.current) {
          isDraggingRef.current = false;
          if (performance.now() - lastMoveSampleTimeRef.current > 70) {
            panVelocityRef.current = { vx: 0, vy: 0 };
          }
          if (!didTapAction && Math.hypot(panVelocityRef.current.vx, panVelocityRef.current.vy) > 0.14) {
            scheduleRender();
          } else {
            panVelocityRef.current = { vx: 0, vy: 0 };
            setCenter([centerRef.current[0], centerRef.current[1]]);
            setZoom(zoomRef.current);
            scheduleRender();
          }
        }
      } else if (e.touches.length === 1) {
        // One finger remains after lifting second finger from pinch
        lastPinchMidRef.current = null;
        if (isPinchingRef.current) {
          isPinchingRef.current = false;
          pinchEndTimeRef.current = Date.now();
          isDraggingRef.current = false;
          setZoom(zoomRef.current);
          setCenter([centerRef.current[0], centerRef.current[1]]);
          scheduleRender();
        } else if (Date.now() - pinchEndTimeRef.current > 120) {
          const t = e.touches[0];
          dragStartRef.current = { x: t.clientX, y: t.clientY };
          touchStartPosRef.current = { x: t.clientX, y: t.clientY };
          lastMoveSampleTimeRef.current = performance.now();
          isDraggingRef.current = true;
        }
        touchDistanceRef.current = null;
      }
    };

    canvas.addEventListener('touchstart', handleNativeTouchStart, { passive: false });
    canvas.addEventListener('touchmove', handleNativeTouchMove, { passive: false });
    canvas.addEventListener('touchend', handleNativeTouchEnd, { passive: false });
    canvas.addEventListener('touchcancel', handleNativeTouchEnd, { passive: false });

    return () => {
      canvas.removeEventListener('touchstart', handleNativeTouchStart);
      canvas.removeEventListener('touchmove', handleNativeTouchMove);
      canvas.removeEventListener('touchend', handleNativeTouchEnd);
      canvas.removeEventListener('touchcancel', handleNativeTouchEnd);
    };
  }, [canvasToGeo, geoToCanvas, isAddWaypointMode, isAddFlagMode, onMapClickAddWaypoint, activeRoute, onSelectWaypoint, isFullscreen, showUserTags, userTags, handleNavigateToUserTag, dropFlagAtGeo, isClickOnUserTag, scheduleRender, animateZoomTo, mapOrientation, customRotationDeg]);

  // Canvas Single Click (Single-click on flag navigates after debounce; single-click on waypoint selects it)
  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // 0. If Flag Placement Mode is active, drop flag at clicked location immediately!
    if (isAddFlagMode) {
      const geo = canvasToGeo(x, y, rect.width, rect.height);
      dropFlagAtGeo(geo.lat, geo.lon);
      return;
    }

    if (isAddWaypointMode) {
      // In Add Waypoint mode, single clicks are reserved for dragging/panning to prevent accidental waypoint drops!
      return;
    }

    // 1. Detect single-click on User Custom Flags -> Debounced NAVIGATE to it!
    // Gives 280ms window for double-click to open edit/delete menu without unwanted navigation
    if (showUserTags && userTags.length > 0) {
      for (const tag of userTags) {
        const tagPt = geoToCanvas(tag.longitude, tag.latitude, rect.width, rect.height);
        const dist = Math.hypot(x - tagPt.x, y - tagPt.y);
        if (dist <= 30) {
          if (flagClickTimerRef.current) {
            clearTimeout(flagClickTimerRef.current);
            flagClickTimerRef.current = null;
          }
          flagClickTimerRef.current = setTimeout(() => {
            handleNavigateToUserTag(tag);
            flagClickTimerRef.current = null;
          }, 280);
          return;
        }
      }
    }

    // 2. Detect single-click on existing Route Waypoints
    if (activeRoute && onSelectWaypoint) {
      for (const wp of activeRoute.waypoints) {
        const wpPt = geoToCanvas(wp.longitude, wp.latitude, rect.width, rect.height);
        const dist = Math.hypot(x - wpPt.x, y - wpPt.y);
        if (dist <= 25) {
          onSelectWaypoint(wp);
          return;
        }
      }
    }
  };

  // Canvas Double Click (Double click on flag opens menu to edit/delete; double click in waypoint mode adds waypoint; otherwise zooms)
  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    // Clear any pending single-click navigation timer immediately
    if (flagClickTimerRef.current) {
      clearTimeout(flagClickTimerRef.current);
      flagClickTimerRef.current = null;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // 0. If Flag Placement Mode is active, drop flag at double-clicked location immediately!
    if (isAddFlagMode) {
      const geo = canvasToGeo(x, y, rect.width, rect.height);
      dropFlagAtGeo(geo.lat, geo.lon);
      return;
    }

    // 1. Detect double-click on User Custom Flags -> OPEN EDIT/DELETE MODAL!
    if (showUserTags && userTags.length > 0) {
      for (const tag of userTags) {
        const tagPt = geoToCanvas(tag.longitude, tag.latitude, rect.width, rect.height);
        const dist = Math.hypot(x - tagPt.x, y - tagPt.y);
        if (dist <= 30) {
          setTagToEdit(tag);
          setIsTagModalOpen(true);
          return;
        }
      }
    }

    // 2. Waypoint creation: ONLY when isAddWaypointMode is ACTIVE!
    if (isAddWaypointMode && onMapClickAddWaypoint) {
      const { lat, lon } = canvasToGeo(x, y, rect.width, rect.height);
      onMapClickAddWaypoint(lat, lon);
    } else if (!isAddWaypointMode) {
      // Fluid animated double-click zoom (NEVER adds a waypoint!)
      animateZoomTo(
        zoomRef.current * 2.0,
        autoFollowVesselRef.current ? undefined : x,
        autoFollowVesselRef.current ? undefined : y,
        190
      );
    }
  };

  // Center buttons & auto-fit
  const fitAllInView = useCallback(() => {
    const container = containerRef.current;
    const width = container ? container.getBoundingClientRect().width : window.innerWidth;
    const height = container ? container.getBoundingClientRect().height : window.innerHeight;

    zoomAnimRef.current = null;
    panVelocityRef.current = { vx: 0, vy: 0 };

    let points: [number, number][] = [];
    if (activeRoute && activeRoute.waypoints.length > 0) {
      points = activeRoute.waypoints.map(wp => [wp.longitude, wp.latitude]);
    }

    if (vesselLat && vesselLon) {
      points.push([vesselLon, vesselLat]);
    }

    if (points.length === 0) {
      const nextCenter: [number, number] = [vesselLon || 51.5, vesselLat || 25.3];
      centerRef.current = nextCenter;
      zoomRef.current = 45;
      setCenter(nextCenter);
      setZoom(45);
      scheduleRender();
      return;
    }

    if (points.length === 1) {
      const nextCenter: [number, number] = [points[0][0], points[0][1]];
      centerRef.current = nextCenter;
      zoomRef.current = 55;
      setCenter(nextCenter);
      setZoom(55);
      scheduleRender();
      return;
    }

    const minLon = Math.min(...points.map(p => p[0]));
    const maxLon = Math.max(...points.map(p => p[0]));
    const minLat = Math.min(...points.map(p => p[1]));
    const maxLat = Math.max(...points.map(p => p[1]));

    const midLon = (minLon + maxLon) / 2;
    const midLat = (minLat + maxLat) / 2;
    centerRef.current = [midLon, midLat];
    setCenter([midLon, midLat]);
    setAutoFollowVessel(false);
    autoFollowVesselRef.current = false;

    const dLon = Math.max(0.02, maxLon - minLon);
    const dLat = Math.max(0.02, maxLat - minLat);

    const availableWidth = Math.max(200, width * 0.72);
    const availableHeight = Math.max(200, height * 0.65);

    const zoomX = availableWidth / (dLon * 10);
    const zoomY = availableHeight / (dLat * 10);
    const calculatedZoom = Math.max(8, Math.min(220, Math.min(zoomX, zoomY)));

    zoomRef.current = calculatedZoom;
    setZoom(calculatedZoom);
    scheduleRender();
  }, [activeRoute, vesselLat, vesselLon, scheduleRender]);

  const centerOnVessel = () => {
    zoomAnimRef.current = null;
    panVelocityRef.current = { vx: 0, vy: 0 };
    setAutoFollowVessel(true);
    autoFollowVesselRef.current = true;
    setVesselPlacement('center');
    vesselPlacementRef.current = 'center';
    setCustomAnchorOffset({ x: 0, y: 0 });
    customAnchorOffsetRef.current = { x: 0, y: 0 };
    screenAnchorOffsetRef.current = { x: 0, y: 0 };
    setCenter([vesselLon, vesselLat]);
    centerRef.current = [vesselLon, vesselLat];
    if (zoomRef.current < 15) {
      setZoom(45);
      zoomRef.current = 45;
    }
    scheduleRender();
  };

  const centerOnRoute = () => {
    if (!activeRoute || activeRoute.waypoints.length === 0) return;
    fitAllInView();
  };

  const centerOnCourse = () => {
    if (!targetWaypoint) return;
    zoomAnimRef.current = null;
    panVelocityRef.current = { vx: 0, vy: 0 };
    const midLon = (vesselLon + targetWaypoint.longitude) / 2;
    const midLat = (vesselLat + targetWaypoint.latitude) / 2;
    centerRef.current = [midLon, midLat];
    setCenter([midLon, midLat]);
    setAutoFollowVessel(false);
    autoFollowVesselRef.current = false;
    scheduleRender();
  };

  const toggleOrientationMode = () => {
    if (mapOrientation === 'north-up') {
      setMapOrientation('head-up');
      mapOrientationRef.current = 'head-up';
    } else {
      setMapOrientation('north-up');
      mapOrientationRef.current = 'north-up';
      setCustomRotationDeg(0);
      customRotationDegRef.current = 0;
    }
    scheduleRender();
  };

  // Live Navigation Values for Fullscreen HUD & Bottom Telemetry Bar
  const directDistanceNm = targetWaypoint 
    ? calculateDistanceNm(vesselLat, vesselLon, targetWaypoint.latitude, targetWaypoint.longitude)
    : (navigationSession.distanceNm || 0);

  const directBearingDeg = targetWaypoint
    ? calculateBearing(vesselLat, vesselLon, targetWaypoint.latitude, targetWaypoint.longitude)
    : (navigationSession.bearingDeg || 0);

  // Sorted waypoints and first waypoint calculation (for route navigation)
  const sortedRouteWaypoints = (activeRoute && activeRoute.waypoints && activeRoute.waypoints.length > 0)
    ? [...activeRoute.waypoints].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    : [];
  const firstWaypoint = sortedRouteWaypoints.length > 0 ? sortedRouteWaypoints[0] : targetWaypoint;
  const distanceToFirstWpNm = firstWaypoint
    ? calculateDistanceNm(vesselLat, vesselLon, firstWaypoint.latitude, firstWaypoint.longitude)
    : null;

  const currentSpeedKnots = gps.speedKnots !== null ? gps.speedKnots : 0;
  const isRouteOrNavActive = navigationSession.isNavigating || !!activeRoute || !!targetWaypoint || isAddWaypointMode;
  const currentEffectiveRotationDeg = navigationSession.isNavigating
    ? (mapOrientation === 'head-up'
        ? (-currentHeading + 360) % 360
        : mapOrientation === 'free'
        ? (customRotationDeg + 360) % 360
        : 0)
    : 0;
  const currentEta = navigationSession.etaTimestamp ? formatEta(navigationSession.etaTimestamp) : '---';

  const chartContent = (
    <div 
      ref={containerRef} 
      id="marine-vector-chart-container"
      style={
        isFullscreen
          ? {
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              width: '100vw',
              height: '100vh',
              zIndex: 999999,
              touchAction: 'none',
              backgroundColor: isNightMode ? '#090505' : '#020617',
            }
          : undefined
      }
      className={`select-none ${
        isFullscreen
          ? 'fixed inset-0 z-[999999] w-screen h-screen min-w-full min-h-full rounded-none border-none flex flex-col overflow-hidden m-0 p-0'
          : `relative w-full h-[460px] sm:h-[560px] lg:h-[640px] rounded-2xl overflow-hidden border ${
              isNightMode ? 'bg-[#090505] border-red-900/60' : 'bg-slate-950 border-slate-800'
            }`
      }`}
    >
      {/* Canvas Layer - Edge to Edge in Fullscreen with Native Touch Panning; Scroll-friendly when Embedded */}
      <canvas
        ref={canvasRef}
        style={{
          touchAction: isFullscreen ? 'none' : 'pan-y',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          width: '100%',
          height: '100%',
        }}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onWheel={handleWheel}
        onClick={handleCanvasClick}
        onDoubleClick={handleCanvasDoubleClick}
        className={`w-full h-full block select-none ${
          isAddWaypointMode ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
        }`}
      />

      {/* 3-Second English Navigation Hint Banner */}
      {navHintMessage && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl bg-slate-900/95 border border-cyan-400 text-white text-xs font-mono font-bold shadow-2xl backdrop-blur-md flex items-center gap-2.5 pointer-events-none transition-all animate-fadeIn">
          <RotateCw className="w-3.5 h-3.5 text-cyan-400 animate-spin shrink-0" style={{ animationDuration: '3s' }} />
          <span className="text-cyan-200">{navHintMessage}</span>
        </div>
      )}

      {/* FULL SCREEN COMPACT HIGH-CONTRAST MARINE NAVIGATION HUD */}
      {isFullscreen && (
        <div className="absolute top-1.5 sm:top-2.5 left-1.5 sm:left-3 right-1.5 sm:right-3 z-30 pointer-events-none flex flex-wrap items-center justify-between gap-1 sm:gap-2 max-w-[calc(100vw-0.75rem)] sm:max-w-none">
          {/* Left Cluster: Circular Orientation Toggle & Compact Marine HUD Readouts */}
          <div className="pointer-events-auto flex items-center gap-1 sm:gap-1.5 font-mono overflow-x-auto no-scrollbar py-0.5 max-w-full sm:max-w-[55vw] shrink-0">
            {/* Circular N-UP / H-UP Compass Toggle Button with Red-Top Black-Bottom Needle */}
            <button
              type="button"
              onClick={toggleOrientationMode}
              className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full border backdrop-blur-md shadow-lg flex items-center justify-center relative transition-all active:scale-95 shrink-0 ${
                navigationSession.isNavigating && mapOrientation === 'head-up'
                  ? 'bg-emerald-950/90 border-emerald-500 text-white shadow-emerald-950/60 ring-1 ring-emerald-500/50'
                  : navigationSession.isNavigating && mapOrientation === 'free'
                  ? 'bg-amber-950/90 border-amber-500 text-white shadow-amber-950/60 ring-1 ring-amber-500/50'
                  : isNightMode
                  ? 'bg-red-950/90 border-red-800 text-red-200 hover:bg-red-900'
                  : 'bg-slate-900/90 border-slate-700 text-slate-200 hover:bg-slate-800 hover:text-cyan-400'
              }`}
              title={`جهت نقشه: ${mapOrientation === 'head-up' ? 'Head-Up (حرکت رو به بالا)' : mapOrientation === 'free' ? `زاویه دستی (${Math.round(customRotationDeg)}°)` : 'North-Up (شمال بالا)'}. کلیک برای تغییر بین N-UP و H-UP`}
            >
              <svg 
                viewBox="-20 -20 40 40" 
                className="w-5 h-5 sm:w-5.5 sm:h-5.5 transition-transform duration-200 drop-shadow" 
                style={{ transform: `rotate(${-currentEffectiveRotationDeg}deg)` }}
              >
                {/* Outer compass ring */}
                <circle cx="0" cy="0" r="17" fill="none" stroke="currentColor" strokeWidth="1.5" className="opacity-30" />
                {/* North top tick (Red) */}
                <line x1="0" y1="-17" x2="0" y2="-13" stroke="#ef4444" strokeWidth="2" strokeLinecap="round" />
                {/* South bottom tick (Black) */}
                <line x1="0" y1="17" x2="0" y2="13" stroke="#000000" strokeWidth="2" strokeLinecap="round" />
                
                {/* TOP HALF: RED NEEDLE (Pointing North) */}
                <polygon points="0,-14 3.8,-1 0,0" fill="#ef4444" />
                <polygon points="0,-14 -3.8,-1 0,0" fill="#dc2626" />
                
                {/* BOTTOM HALF: BLACK NEEDLE (Pointing South) */}
                <polygon points="0,14 3.8,1 0,0" fill="#000000" />
                <polygon points="0,14 -3.8,1 0,0" fill="#1e293b" />
                
                {/* Center silver pivot */}
                <circle cx="0" cy="0" r="2.2" fill="#ffffff" stroke="#000000" strokeWidth="0.8" />
              </svg>
              <span className="absolute -bottom-1 -right-1 px-1 rounded-full bg-slate-950 text-[7px] font-mono font-extrabold text-cyan-300 border border-slate-700 leading-tight">
                {mapOrientation === 'head-up' ? 'H-UP' : mapOrientation === 'free' ? 'FREE' : 'N-UP'}
              </span>
            </button>
            {/* Vessel Speed (SOG) */}
            <div className={`px-2 py-1 rounded-lg border backdrop-blur-md flex items-center gap-1.5 shadow-lg shrink-0 ${
              isNightMode ? 'bg-red-950/90 border-red-800' : 'bg-slate-900/90 border-slate-700'
            }`}>
              <Gauge className="w-3 h-3 text-emerald-400 shrink-0" />
              <span className="text-[9px] text-slate-400 font-bold hidden xs:inline">SOG</span>
              <span className="text-xs sm:text-sm font-black text-emerald-400 leading-none">
                {currentSpeedKnots.toFixed(1)}
              </span>
              <span className="text-[9px] text-slate-400 leading-none">kts</span>
            </div>

            {/* True Heading (HDT) */}
            <div className={`px-2 py-1 rounded-lg border backdrop-blur-md flex items-center gap-1.5 shadow-lg shrink-0 ${
              isNightMode ? 'bg-red-950/90 border-red-800' : 'bg-slate-900/90 border-slate-700'
            }`}>
              <Compass className="w-3 h-3 text-cyan-400 shrink-0" />
              <span className="text-[9px] text-slate-400 font-bold hidden xs:inline">
                {isRouteOrNavActive && validGpsHeading !== null ? 'GPS HDG' : 'HDG'}
              </span>
              <span className="text-xs sm:text-sm font-black text-cyan-300 leading-none">
                {currentHeading.toFixed(0)}°
              </span>
              <span className="text-[9px] text-cyan-400 font-bold leading-none">
                {headingToCardinal(currentHeading)}
              </span>
            </div>

            {/* Target Distance (DIST) */}
            {targetWaypoint && (
              <div className={`px-2 py-1 rounded-lg border backdrop-blur-md flex items-center gap-1.5 shadow-lg shrink-0 ${
                isNightMode ? 'bg-red-950/90 border-red-800' : 'bg-slate-900/90 border-slate-700'
              }`}>
                <Navigation className="w-3 h-3 text-amber-400 shrink-0" />
                <span className="text-[9px] text-slate-400 font-bold hidden xs:inline">DST</span>
                <span className="text-xs sm:text-sm font-black text-amber-400 leading-none">
                  {directDistanceNm.toFixed(1)}
                </span>
                <span className="text-[9px] text-slate-400 leading-none">NM</span>
              </div>
            )}

            {/* Bearing (BRG) */}
            {targetWaypoint && (
              <div className={`hidden md:flex px-2 py-1 rounded-lg border backdrop-blur-md items-center gap-1.5 shadow-lg shrink-0 ${
                isNightMode ? 'bg-red-950/90 border-red-800' : 'bg-slate-900/90 border-slate-700'
              }`}>
                <span className="text-[9px] text-slate-400 font-bold">BRG</span>
                <span className="text-xs sm:text-sm font-black text-cyan-300 leading-none">
                  {formatHeadingDeg(directBearingDeg)}
                </span>
              </div>
            )}

            {/* ETA */}
            {targetWaypoint && (
              <div className={`hidden sm:flex px-2 py-1 rounded-lg border backdrop-blur-md items-center gap-1.5 shadow-lg shrink-0 ${
                isNightMode ? 'bg-red-950/90 border-red-800' : 'bg-slate-900/90 border-slate-700'
              }`}>
                <Clock className="w-3 h-3 text-indigo-400 shrink-0" />
                <span className="text-[9px] text-slate-400 font-bold">ETA</span>
                <span className="text-xs sm:text-sm font-black text-indigo-300 leading-none">
                  {currentEta}
                </span>
              </div>
            )}

            {/* Route Voyage Navigation Info */}
            {navigationSession.isNavigating && navigationSession.isRouteNavigation && activeRoute && (
              <div className={`hidden lg:flex px-2 py-1 rounded-lg border backdrop-blur-md items-center gap-1.5 shadow-lg shrink-0 ${
                isNightMode ? 'bg-amber-950/90 border-amber-800 text-amber-200' : 'bg-slate-900/90 border-cyan-700 text-cyan-200'
              }`}>
                <Anchor className="w-3 h-3 text-cyan-400 shrink-0" />
                <span className="text-[9px] font-bold text-slate-400">
                  {activeRoute.name.length > 10 ? activeRoute.name.substring(0, 10) + '...' : activeRoute.name}
                </span>
                <span className="text-xs font-bold font-mono">
                  L{(navigationSession.currentLegIndex ?? 0) + 1}/{navigationSession.totalLegs || activeRoute.waypoints.length}
                </span>
              </div>
            )}
          </div>

          {/* Right Cluster: Heading Source, Tile/Vector Mode, Pre-cache & Exit Full Screen (Overflow Safe) */}
          <div className="pointer-events-auto flex items-center gap-1 sm:gap-1.5 shrink-0 max-w-full overflow-x-auto no-scrollbar py-0.5">
            {/* Heading Source Toggle (GPS COG vs Magnetic Compass) */}
            <div className="flex items-center bg-slate-900/90 p-0.5 rounded-lg border border-slate-700 text-xs font-mono shadow-lg backdrop-blur-md shrink-0">
              <button
                type="button"
                onClick={() => setHeadingMode('gps')}
                className={`px-1.5 sm:px-2 py-0.5 rounded transition-all text-[9px] sm:text-[10px] font-bold flex items-center gap-1 ${
                  activeHeadingMode === 'gps'
                    ? 'bg-cyan-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="GPS Course Over Ground Heading (Default)"
              >
                <Radio className="w-2.5 h-2.5" />
                <span className="hidden xs:inline">GPS </span>COG
              </button>
              <button
                type="button"
                onClick={() => setHeadingMode('compass')}
                className={`px-1.5 sm:px-2 py-0.5 rounded transition-all text-[9px] sm:text-[10px] font-bold flex items-center gap-1 ${
                  activeHeadingMode === 'compass'
                    ? 'bg-amber-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Internal Magnetic Compass Sensor"
              >
                <Compass className="w-2.5 h-2.5" />
                <span>COMPASS</span>
              </button>
            </div>

            {/* High-Res Tiles vs Pure Vector Toggle */}
            <div className="flex items-center bg-slate-900/90 p-0.5 rounded-lg border border-slate-700 text-xs font-mono shadow-lg backdrop-blur-md shrink-0">
              <button
                type="button"
                onClick={() => setMapMode('vector')}
                className={`px-1.5 sm:px-2 py-0.5 rounded transition-all text-[9px] sm:text-[10px] font-bold flex items-center gap-1 ${
                  mapMode === 'vector'
                    ? 'bg-cyan-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Marine Nautical Chart (Hydrography, Docks & Relief)"
              >
                <Layers className="w-2.5 h-2.5" />
                <span>CHART</span>
              </button>
              <button
                type="button"
                onClick={() => setMapMode('high_res')}
                className={`px-1.5 sm:px-2 py-0.5 rounded transition-all text-[9px] sm:text-[10px] font-bold flex items-center gap-1 ${
                  mapMode === 'high_res'
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Satellite Imagery"
              >
                <Globe className="w-2.5 h-2.5" />
                <span>SATELLITE</span>
              </button>
            </div>

            {/* In-Map Navigation Controls: Stop & Start (Fullscreen) */}
            {navigationSession.isNavigating ? (
              <div className="flex items-center gap-1.5 bg-slate-900/95 p-0.5 rounded-lg border border-rose-500/70 shadow-2xl backdrop-blur-md text-xs font-mono">
                <span className="hidden sm:inline text-[10px] text-rose-300 font-bold px-1.5">
                  {targetWaypoint?.name || 'DESTINATION'} ({directDistanceNm.toFixed(1)} NM)
                </span>
                <button
                  type="button"
                  onClick={() => onStopNavigation && onStopNavigation()}
                  className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 active:scale-95 text-white font-bold text-[9px] sm:text-[10px] font-sans flex items-center gap-1 shadow-lg shadow-rose-950/60 transition-all shrink-0"
                  title="Stop active marine navigation (توقف ناوبری)"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>STOP NAV</span>
                </button>
              </div>
            ) : (
              (targetWaypoint || (activeRoute && activeRoute.waypoints.length > 0)) && (
                <button
                  type="button"
                  onClick={() => onStartNavigation && onStartNavigation(targetWaypoint || undefined)}
                  className="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 active:scale-95 text-white font-bold text-[9px] sm:text-[10px] font-sans flex items-center gap-1 shadow-lg shadow-cyan-950/60 transition-all shrink-0"
                  title="Start marine navigation to destination (شروع ناوبری)"
                >
                  <Navigation className="w-3 h-3 fill-current" />
                  <span>START NAV</span>
                </button>
              )
            )}
          </div>
        </div>
      )}

      {/* Top Header Floating Status & Mode Bar (When NOT in Fullscreen) */}
      {!isFullscreen && (
        <div className="absolute top-2.5 left-2.5 right-2.5 flex flex-wrap items-center justify-between gap-1.5 pointer-events-none z-20">
          {/* Left: Navigation Controls, Vessel Position, Heading Mode & Tile Mode */}
          <div className="flex flex-wrap items-center gap-1.5 pointer-events-auto">
            {/* Circular N-UP / H-UP Compass Toggle Button with Red-Top Black-Bottom Needle */}
            <button
              type="button"
              onClick={toggleOrientationMode}
              className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full border backdrop-blur-md shadow-lg flex items-center justify-center relative transition-all active:scale-95 shrink-0 ${
                navigationSession.isNavigating && mapOrientation === 'head-up'
                  ? 'bg-emerald-950/90 border-emerald-500 text-white shadow-emerald-950/60 ring-1 ring-emerald-500/50'
                  : navigationSession.isNavigating && mapOrientation === 'free'
                  ? 'bg-amber-950/90 border-amber-500 text-white shadow-amber-950/60 ring-1 ring-amber-500/50'
                  : isNightMode
                  ? 'bg-red-950/90 border-red-800 text-red-200 hover:bg-red-900'
                  : 'bg-slate-900/90 border-slate-700 text-slate-200 hover:bg-slate-800 hover:text-cyan-400'
              }`}
              title={`جهت نقشه: ${mapOrientation === 'head-up' ? 'Head-Up (حرکت رو به بالا)' : mapOrientation === 'free' ? `زاویه دستی (${Math.round(customRotationDeg)}°)` : 'North-Up (شمال بالا)'}. کلیک برای تغییر بین N-UP و H-UP`}
            >
              <svg 
                viewBox="-20 -20 40 40" 
                className="w-5 h-5 sm:w-5.5 sm:h-5.5 transition-transform duration-200 drop-shadow" 
                style={{ transform: `rotate(${-currentEffectiveRotationDeg}deg)` }}
              >
                {/* Outer compass ring */}
                <circle cx="0" cy="0" r="17" fill="none" stroke="currentColor" strokeWidth="1.5" className="opacity-30" />
                {/* North top tick (Red) */}
                <line x1="0" y1="-17" x2="0" y2="-13" stroke="#ef4444" strokeWidth="2" strokeLinecap="round" />
                {/* South bottom tick (Black) */}
                <line x1="0" y1="17" x2="0" y2="13" stroke="#000000" strokeWidth="2" strokeLinecap="round" />
                
                {/* TOP HALF: RED NEEDLE (Pointing North) */}
                <polygon points="0,-14 3.8,-1 0,0" fill="#ef4444" />
                <polygon points="0,-14 -3.8,-1 0,0" fill="#dc2626" />
                
                {/* BOTTOM HALF: BLACK NEEDLE (Pointing South) */}
                <polygon points="0,14 3.8,1 0,0" fill="#000000" />
                <polygon points="0,14 -3.8,1 0,0" fill="#1e293b" />
                
                {/* Center silver pivot */}
                <circle cx="0" cy="0" r="2.2" fill="#ffffff" stroke="#000000" strokeWidth="0.8" />
              </svg>
              <span className="absolute -bottom-1 -right-1 px-1 rounded-full bg-slate-950 text-[7px] font-mono font-extrabold text-cyan-300 border border-slate-700 leading-tight">
                {mapOrientation === 'head-up' ? 'H-UP' : mapOrientation === 'free' ? 'FREE' : 'N-UP'}
              </span>
            </button>
            {/* In-Map Navigation Controls: Stop & Start right at top */}
            {navigationSession.isNavigating ? (
              <div className="flex items-center gap-1.5 bg-slate-900/95 p-1 rounded-xl border border-rose-500/70 shadow-2xl backdrop-blur-md text-xs font-mono">
                <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-950/80 text-rose-300">
                  <Navigation className="w-3 h-3 text-rose-400 animate-pulse fill-current shrink-0" />
                  <span className="text-[10px] font-bold text-white max-w-[100px] truncate">
                    {targetWaypoint?.name || 'DESTINATION'}
                  </span>
                  <span className="text-[9px] text-rose-300 font-mono hidden xs:inline">
                    {directDistanceNm.toFixed(1)} NM
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onStopNavigation && onStopNavigation()}
                  className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 active:scale-95 text-white font-bold text-[10px] font-sans flex items-center gap-1 shadow-lg shadow-rose-950/60 transition-all shrink-0"
                  title="Stop active marine navigation (توقف ناوبری)"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>STOP NAV</span>
                </button>
              </div>
            ) : (
              (targetWaypoint || (activeRoute && activeRoute.waypoints.length > 0)) && (
                <button
                  type="button"
                  onClick={() => onStartNavigation && onStartNavigation(targetWaypoint || undefined)}
                  className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-bold text-[10px] font-sans flex items-center gap-1.5 shadow-xl shadow-emerald-950/60 transition-all shrink-0"
                  title="Start marine navigation to target (شروع ناوبری)"
                >
                  <Navigation className="w-3 h-3 fill-current" />
                  <span>START NAV</span>
                  {targetWaypoint ? (
                    <span className="text-[9px] text-emerald-200 hidden sm:inline">({targetWaypoint.name})</span>
                  ) : null}
                </button>
              )
            )}

            {/* High-Res Tiles vs Vector Toggle */}
            <div className="flex items-center bg-slate-900/90 p-0.5 rounded-lg border border-slate-700 text-[10px] font-mono shadow-lg backdrop-blur-md">
              <button
                type="button"
                onClick={() => setMapMode('vector')}
                className={`px-2 py-0.5 rounded transition-all flex items-center gap-1 font-bold ${
                  mapMode === 'vector'
                    ? 'bg-cyan-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Marine Nautical Chart (Hydrography, Docks & Relief)"
              >
                <Layers className="w-2.5 h-2.5" />
                <span>CHART</span>
              </button>

              <button
                type="button"
                onClick={() => setMapMode('high_res')}
                className={`px-2 py-0.5 rounded transition-all flex items-center gap-1 font-bold ${
                  mapMode === 'high_res'
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="High-Resolution Satellite & Marine Slippy Tiles"
              >
                <Globe className="w-2.5 h-2.5" />
                <span>SATELLITE</span>
              </button>
            </div>

            {/* Heading Source Toggle (GPS COG vs Compass) */}
            <div className="flex items-center bg-slate-900/90 p-0.5 rounded-lg border border-slate-700 text-[10px] font-mono shadow-lg backdrop-blur-md">
              <button
                type="button"
                onClick={() => setHeadingMode('gps')}
                className={`px-2 py-0.5 rounded transition-all flex items-center gap-1 font-bold ${
                  activeHeadingMode === 'gps'
                    ? 'bg-cyan-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Course Over Ground from GPS (Default for Navigation & Routes)"
              >
                <Radio className="w-2.5 h-2.5" />
                <span>GPS COG</span>
              </button>
              <button
                type="button"
                onClick={() => setHeadingMode('compass')}
                className={`px-2 py-0.5 rounded transition-all flex items-center gap-1 font-bold ${
                  activeHeadingMode === 'compass'
                    ? 'bg-amber-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Internal Magnetic Compass Sensor"
              >
                <Compass className="w-2.5 h-2.5" />
                <span>COMPASS</span>
              </button>
            </div>

            {/* Vessel Coordinates */}
            <div className={`hidden lg:flex px-2.5 py-1 rounded-lg border backdrop-blur-md text-[11px] font-mono items-center gap-1.5 shadow-lg ${
              isNightMode 
                ? 'bg-red-950/85 border-red-800 text-red-300' 
                : 'bg-slate-900/90 border-slate-700 text-slate-200'
            }`}>
              <Compass className={`w-3 h-3 ${isNightMode ? 'text-red-400' : 'text-cyan-400'}`} />
              <span className="font-bold text-white">
                {formatMarineDDM(gps.latitude !== null ? gps.latitude : vesselLat, false)}
              </span>
              <span className="text-slate-500">|</span>
              <span className="font-bold text-white">
                {formatMarineDDM(gps.longitude !== null ? gps.longitude : vesselLon, true)}
              </span>
            </div>
          </div>

          {/* Right: Update Map Button in TOP-RIGHT corner of Vector Map & Cursor Display */}
          <div className="flex items-center gap-1.5 pointer-events-auto">
            {cursorCoords && (
              <div className={`hidden md:flex px-2 py-0.5 rounded-lg border text-[10px] font-mono items-center gap-1 backdrop-blur-md ${
                isNightMode 
                  ? 'bg-red-950/70 border-red-900 text-red-400' 
                  : 'bg-slate-900/70 border-slate-800 text-slate-400'
              }`}>
                <Crosshair className="w-2.5 h-2.5 text-cyan-400" />
                <span>{cursorCoords.lat.toFixed(3)}°N, {cursorCoords.lon.toFixed(3)}°E</span>
              </div>
            )}

            {isAddWaypointMode && (
              <div className="px-2 py-0.5 bg-amber-500 text-slate-950 font-bold rounded-lg text-[10px] flex items-center gap-1 shadow-lg animate-pulse">
                <MapPin className="w-3 h-3" />
                <span>Double-click map to place WP</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Pre-cache completion notification banner */}
      {preCacheSuccess && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 px-3 py-1.5 rounded-xl bg-emerald-900/95 border border-emerald-500 text-white text-xs font-mono font-bold shadow-2xl flex items-center gap-2 animate-bounce">
          <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
          <span>{preCacheSuccess}</span>
        </div>
      )}

      {/* Floating Active Voyage Guidance Bar on Chart (Non-fullscreen) */}
      {!isFullscreen && navigationSession.isNavigating && targetWaypoint && (
        <div className="absolute top-12 left-2.5 right-14 z-20 pointer-events-none">
          <div className={`pointer-events-auto p-2 rounded-xl border backdrop-blur-md shadow-2xl flex flex-wrap items-center justify-between gap-2 text-xs font-mono animate-fadeIn ${
            isNightMode ? 'bg-red-950/90 border-red-700 text-red-200' : 'bg-slate-900/90 border-amber-500/80 text-slate-200'
          }`}>
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping shrink-0" />
              <span className="text-amber-400 font-bold uppercase text-[10px]">Navigating To:</span>
              <span className="font-bold text-white underline underline-offset-2 text-xs">{targetWaypoint.name}</span>
            </div>

            <div className="flex items-center gap-2.5 text-[11px]">
              <span className="text-slate-400">
                DIST: <strong className="text-amber-400">{directDistanceNm.toFixed(1)} NM</strong>
              </span>
              <span className="text-slate-400">
                BRG: <strong className="text-cyan-300">{formatHeadingDeg(directBearingDeg)}</strong>
              </span>
              <button
                type="button"
                onClick={centerOnCourse}
                className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-600 text-[10px]"
                title="Center course line"
              >
                Center View
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Add Waypoint Guidance Banner (Positioned safely at bottom-center away from top HUD & right buttons) */}
      {isAddWaypointMode && (
        <div className={`absolute ${
          navigationSession.isNavigating 
            ? 'bottom-16 sm:bottom-20' 
            : 'bottom-4 sm:bottom-6'
        } left-1/2 -translate-x-1/2 z-40 pointer-events-auto max-w-[calc(100vw-5rem)] sm:max-w-md w-max shadow-2xl animate-fadeIn`}>
          <div className={`p-2 sm:p-2.5 rounded-xl border backdrop-blur-md shadow-2xl flex items-center justify-between gap-2.5 text-xs font-mono ${
            isNightMode ? 'bg-red-950/95 border-amber-500/80 text-amber-200' : 'bg-slate-900/95 border-amber-400 text-slate-100 shadow-[0_0_20px_rgba(245,158,11,0.25)]'
          }`}>
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-ping shrink-0" />
              <div className="flex flex-col min-w-0">
                <span className="text-[11px] sm:text-xs font-bold text-amber-300 truncate">
                  📍 Double-click map to place Waypoint • دبل کلیک روی نقشه ({waypointCount}/50)
                </span>
                <span className="text-[9px] sm:text-[10px] text-slate-400 truncate hidden xs:inline">
                  Sequential route waypoints
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {waypointCount > 0 && (
                <button
                  type="button"
                  onClick={handleClearLastWaypoint}
                  className="px-2 py-1 rounded-lg bg-rose-950/80 border border-rose-700 hover:bg-rose-900 text-rose-200 text-[10px] sm:text-xs font-bold flex items-center gap-1 transition-all active:scale-95"
                  title="Clear Last Waypoint (Sequential Undo)"
                >
                  <Undo2 className="w-3 h-3" />
                  <span>Undo</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleToggleAddWaypointMode}
                className="p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
                title="Finish adding waypoints"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Add Flag Guidance Banner */}
      {isAddFlagMode && (
        <div className={`absolute ${
          navigationSession.isNavigating 
            ? 'bottom-16 sm:bottom-20' 
            : 'bottom-4 sm:bottom-6'
        } left-1/2 -translate-x-1/2 z-40 pointer-events-auto max-w-[calc(100vw-5rem)] sm:max-w-md w-max shadow-2xl animate-fadeIn`}>
          <div className={`p-2 sm:p-2.5 rounded-xl border backdrop-blur-md shadow-2xl flex items-center justify-between gap-2.5 text-xs font-mono ${
            isNightMode ? 'bg-red-950/95 border-pink-500/80 text-pink-200' : 'bg-slate-900/95 border-pink-500 text-slate-100 shadow-[0_0_20px_rgba(236,72,153,0.3)]'
          }`}>
            <div className="flex items-center gap-2 min-w-0">
              <Flag className="w-4 h-4 text-pink-400 animate-bounce shrink-0" />
              <div className="flex flex-col min-w-0">
                <span className="text-[11px] sm:text-xs font-bold text-pink-300 truncate">
                  🚩 Tap anywhere on chart to drop Flag ({userTags.length} flags)
                </span>
                <span className="text-[9px] sm:text-[10px] text-slate-400 truncate hidden xs:inline">
                  Click any placed flag to rename or delete
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsAddFlagMode(false)}
              className="p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
              title="Cancel flag mode"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Right Floating Control Tools (Lowered ~2cm in Fullscreen so Navigation HUD never overlaps) */}
      <div className={`absolute ${isFullscreen ? 'top-[128px] sm:top-[104px]' : 'top-13 sm:top-15'} right-2 sm:right-3.5 flex flex-col gap-1.5 sm:gap-2 pointer-events-auto z-30`}>
        {/* Fullscreen Toggle Button */}
        <button
          id="btn-toggle-fullscreen"
          type="button"
          onClick={toggleFullscreen}
          className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-xl flex items-center justify-center ${
            isFullscreen
              ? 'bg-red-600 border-red-500 text-white animate-pulse'
              : isNightMode
              ? 'bg-red-950/90 border-red-800 text-red-200 hover:bg-red-900'
              : 'bg-slate-900/90 border-cyan-500/60 text-cyan-300 hover:bg-slate-800'
          }`}
          title={isFullscreen ? 'Exit Full Screen' : 'View Full Screen Chart with Marine Navigation HUD'}
        >
          {isFullscreen ? <Minimize2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> : <Maximize2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />}
        </button>

        {/* Fit All / Route Overview Button */}
        <button
          type="button"
          onClick={fitAllInView}
          className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-lg flex items-center justify-center ${
            isNightMode 
              ? 'bg-red-950/90 border-red-800 text-red-200 hover:bg-red-900' 
              : 'bg-slate-900/90 border-slate-700 text-cyan-300 hover:bg-slate-800 hover:text-cyan-200'
          }`}
          title="Fit entire route and map on screen"
        >
          <Maximize className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
        </button>

        {/* Add Waypoint Button (Double-click destination to place up to 50 WPs) */}
        <button
          type="button"
          onClick={handleToggleAddWaypointMode}
          className={`relative w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-xl flex items-center justify-center ${
            isAddWaypointMode
              ? 'bg-amber-500 border-amber-300 text-slate-950 font-black shadow-amber-500/40 scale-105 animate-pulse'
              : isNightMode
              ? 'bg-red-950/90 border-red-800 text-amber-400 hover:bg-red-900'
              : 'bg-slate-900/90 border-slate-700 text-amber-400 hover:bg-slate-800 hover:border-amber-400'
          }`}
          title={isAddWaypointMode ? 'Deactivate Waypoint Add Mode' : `Add Waypoint (Double-Click Map) [${waypointCount}/50]`}
        >
          <MapPinPlus className="w-4 h-4 sm:w-4.5 sm:h-4.5" />
          {waypointCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-4 h-4 px-0.5 rounded-full bg-cyan-500 text-slate-950 text-[9px] font-black font-mono flex items-center justify-center border border-slate-900 leading-none">
              {waypointCount}
            </span>
          )}
        </button>

        {/* Clear Waypoint Button (Sequentially removes from last to first) */}
        <button
          type="button"
          onClick={handleClearLastWaypoint}
          disabled={waypointCount === 0}
          className={`relative w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-xl flex items-center justify-center ${
            waypointCount === 0
              ? 'opacity-40 cursor-not-allowed bg-slate-900/50 border-slate-800 text-slate-500'
              : isNightMode
              ? 'bg-red-950/90 border-red-800 text-rose-300 hover:bg-rose-900 active:scale-95'
              : 'bg-slate-900/90 border-slate-700 text-rose-400 hover:bg-slate-800 hover:border-rose-400 hover:text-rose-300 active:scale-95'
          }`}
          title={waypointCount > 0 ? `Clear Last Waypoint (Sequential Undo) [${waypointCount} points]` : 'Clear Waypoint (No waypoints to undo)'}
        >
          <Undo2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
        </button>

        {/* User Custom Flag Button (Direct single-click toggle placement mode) */}
        <button
          type="button"
          onClick={handleToggleAddFlagMode}
          className={`relative w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-xl flex items-center justify-center ${
            isAddFlagMode
              ? 'bg-pink-600 border-pink-300 text-white font-black shadow-pink-500/50 scale-105 animate-pulse ring-2 ring-pink-400'
              : isNightMode
              ? 'bg-red-950/90 border-red-800 text-pink-400 hover:bg-red-900'
              : 'bg-slate-900/90 border-slate-700 text-pink-400 hover:bg-slate-800 hover:border-pink-400'
          }`}
          title={isAddFlagMode ? 'Cancel Flag Placement Mode' : `Drop Flag Mark on Chart [${userTags.length} Marks]`}
        >
          <Flag className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-pink-400" />
          {userTags.length > 0 && (
            <span className="absolute -top-1 -right-1 min-w-4 h-4 px-0.5 rounded-full bg-pink-500 text-white text-[9px] font-black font-mono flex items-center justify-center border border-slate-900 leading-none">
              {userTags.length}
            </span>
          )}
        </button>

        {/* Zoom In Button */}
        <button
          type="button"
          onClick={() => {
            animateZoomTo(zoomRef.current * 1.65, undefined, undefined, 160);
          }}
          className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-lg flex items-center justify-center ${
            isNightMode 
              ? 'bg-red-950/90 border-red-800 text-red-200 hover:bg-red-900' 
              : 'bg-slate-900/90 border-slate-700 text-slate-200 hover:bg-slate-800 hover:text-cyan-400'
          }`}
          title="Zoom In (Close-up detail - Max 2,500,000x)"
        >
          <Plus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
        </button>

        {/* Zoom Out Button */}
        <button
          type="button"
          onClick={() => {
            animateZoomTo(zoomRef.current * 0.6, undefined, undefined, 160);
          }}
          className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-lg flex items-center justify-center ${
            isNightMode 
              ? 'bg-red-950/90 border-red-800 text-red-200 hover:bg-red-900' 
              : 'bg-slate-900/90 border-slate-700 text-slate-200 hover:bg-slate-800 hover:text-cyan-400'
          }`}
          title="Zoom Out (World View)"
        >
          <Minus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
        </button>

        {/* Center / Position Vessel on Screen */}
        {/* Center & Follow Vessel GPS Button */}
        <button
          type="button"
          onClick={centerOnVessel}
          className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-lg flex items-center justify-center ${
            autoFollowVessel 
              ? (isNightMode ? 'bg-red-900 border-red-600 text-white' : 'bg-cyan-500 border-cyan-400 text-slate-950 font-bold') 
              : (isNightMode ? 'bg-red-950/90 border-red-800 text-red-300' : 'bg-slate-900/90 border-slate-700 text-slate-300 hover:bg-slate-800')
          }`}
          title="Center & Follow Vessel"
        >
          <LocateFixed className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
        </button>

        {/* Layer Controls Toggle */}
        <button
          type="button"
          onClick={() => setShowLayersMenu(!showLayersMenu)}
          className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-lg flex items-center justify-center ${
            showLayersMenu
              ? (isNightMode ? 'bg-red-800 border-red-600 text-white' : 'bg-slate-800 border-cyan-500 text-cyan-300')
              : (isNightMode ? 'bg-red-950/90 border-red-800 text-red-300' : 'bg-slate-900/90 border-slate-700 text-slate-300 hover:bg-slate-800')
          }`}
          title="Chart Layers, Tile Providers & Nautical Features"
        >
          <Layers className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
        </button>

        {/* Load Current Map View Offline Button (Requested by User) */}
        <button
          type="button"
          onClick={handlePreCacheCurrentView}
          disabled={isPreCaching}
          className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl border backdrop-blur-md transition-all shadow-lg flex items-center justify-center relative ${
            isPreCaching
              ? 'bg-emerald-600 border-emerald-400 text-white animate-pulse'
              : isNightMode 
                ? 'bg-red-950/90 border-red-800 text-emerald-400 hover:bg-red-900 hover:border-emerald-500' 
                : 'bg-slate-900/90 border-slate-700 text-emerald-400 hover:bg-slate-800 hover:border-emerald-400 hover:text-emerald-300'
          }`}
          title="Download & Cache Current View for 100% Offline Navigation (Load Current Map)"
        >
          {isPreCaching ? (
            <Loader2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 animate-spin text-white" />
          ) : (
            <DownloadCloud className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-400" />
          )}
        </button>
      </div>

      {/* Layers & Map Selection Popup (Clean, focused only on Layer Selection) */}
      {showLayersMenu && (
        <div className={`absolute ${isFullscreen ? 'top-[128px] sm:top-[104px] max-h-[calc(100vh-148px)]' : 'top-14 sm:top-16 max-h-[80vh]'} right-12 sm:right-14 z-40 p-3 rounded-2xl border shadow-2xl backdrop-blur-lg flex flex-col gap-2.5 min-w-[260px] max-w-[calc(100vw-60px)] overflow-y-auto text-xs font-sans ${
          isNightMode ? 'bg-red-950/95 border-red-800 text-red-200' : 'bg-slate-900/95 border-slate-700 text-slate-200'
        }`} dir="ltr">
          {/* Header */}
          <div className="pb-2 border-b border-slate-800 flex items-center justify-between">
            <span className="text-[11px] font-bold text-cyan-300 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              <span>Chart Layers & Overlays</span>
            </span>
            <button
              type="button"
              onClick={() => setShowLayersMenu(false)}
              className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* 1. Base Map Layer Selection */}
          <div className="pb-2 border-b border-slate-800 flex flex-col gap-1.5">
            <span className="text-[10px] font-bold text-slate-300">Base Chart Layer:</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setMapMode('high_res')}
                className={`p-2 rounded-xl text-left transition-all flex flex-col gap-0.5 ${
                  mapMode === 'high_res'
                    ? 'bg-emerald-600 text-white font-bold shadow'
                    : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700'
                }`}
              >
                <div className="flex items-center gap-1 text-[11px]">
                  <Globe className="w-3 h-3" />
                  <span>Satellite Imagery</span>
                </div>
                <div className="text-[9px] opacity-80 font-mono">High-Res Satellite</div>
              </button>

              <button
                type="button"
                onClick={() => setMapMode('vector')}
                className={`p-2 rounded-xl text-left transition-all flex flex-col gap-0.5 ${
                  mapMode === 'vector'
                    ? 'bg-cyan-600 text-white font-bold shadow'
                    : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700'
                }`}
              >
                <div className="flex items-center gap-1 text-[11px]">
                  <Layers className="w-3 h-3" />
                  <span>Marine Nautical Chart</span>
                </div>
                <div className="text-[9px] opacity-80 font-mono">Hydrography, Docks & Relief</div>
              </button>
            </div>

            {/* Offline Vector Database Management Card */}
            {mapMode === 'vector' && (
              <div className="mt-1 p-2.5 rounded-xl bg-cyan-950/40 border border-cyan-800/60 flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-cyan-300 flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Offline Vector Chart Database</span>
                  </span>
                  <span className="px-1.5 py-0.5 rounded text-[8.5px] font-mono bg-emerald-950/90 text-emerald-300 border border-emerald-600/50 flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span>100% Offline Ready</span>
                  </span>
                </div>

                <div className="text-[9.5px] text-slate-300 flex flex-col gap-0.5 bg-slate-950/40 p-2 rounded-lg border border-slate-800/80">
                  <div className="flex justify-between text-slate-400">
                    <span>Chart Version:</span>
                    <span className="font-mono text-cyan-200">{vectorMeta.version}</span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Last Updated:</span>
                    <span className="font-mono text-slate-200">{vectorMeta.lastUpdatedAt}</span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Nautical Features:</span>
                    <span className="font-mono text-emerald-300">{vectorMeta.totalFeatures.toLocaleString()} Hydrographic Objects</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleUpdateVectorMap}
                  disabled={isUpdatingVector}
                  className="w-full py-1.5 px-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 active:scale-95 disabled:opacity-50 text-white font-bold text-[10px] flex items-center justify-center gap-1.5 shadow transition-all"
                >
                  <RefreshCw className={`w-3 h-3 ${isUpdatingVector ? 'animate-spin' : ''}`} />
                  <span>{isUpdatingVector ? `Updating Chart... ${vectorUpdateProgress || ''}%` : 'Manual Update Vector Chart'}</span>
                </button>
              </div>
            )}

            {/* Provider Options when High-Res */}
            {mapMode === 'high_res' && (
              <div className="flex flex-col gap-1 mt-1">
                <span className="text-[9px] text-slate-400 font-bold">Satellite Imagery Source:</span>
                <div className="grid grid-cols-1 gap-1">
                  {LIVE_TILE_PROVIDERS.filter(p => p.id !== 'custom').map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setLiveProvider(p.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-left transition-all text-[10px] flex items-center justify-between ${
                        liveProvider === p.id
                          ? 'bg-cyan-950 border border-cyan-400 text-cyan-200 font-bold'
                          : 'bg-slate-950/60 border border-slate-800 text-slate-400 hover:bg-slate-800'
                      }`}
                    >
                      <span>{p.name}</span>
                      <span className="text-[8px] opacity-80 font-mono">{p.badge}</span>
                    </button>
                  ))}
                </div>

                {/* Quick Load Current Map in High-Res */}
                <div className="mt-1.5 p-2 rounded-xl bg-slate-950/50 border border-slate-800 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-slate-400 font-bold">Cached Slippy Tiles:</span>
                    <span className="font-mono text-emerald-400">{cacheStats.count} tiles ({cacheStats.estimatedMb} MB)</span>
                  </div>
                  <button
                    type="button"
                    onClick={handlePreCacheCurrentView}
                    disabled={isPreCaching}
                    className="w-full py-1.5 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:scale-95 disabled:opacity-50 text-white font-bold text-[10px] flex items-center justify-center gap-1.5 transition-all shadow"
                  >
                    {isPreCaching ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <DownloadCloud className="w-3 h-3" />
                    )}
                    <span>{isPreCaching ? `Downloading Tiles... (${preCacheProgress ? `${preCacheProgress.done}/${preCacheProgress.total}` : ''})` : 'Download Current View (Load Offline Map)'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 2. Nautical Feature Layers */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[10px] font-bold text-slate-300">Nautical Features & Overlays:</span>

            {/* User Custom Flags Layer */}
            <label className="flex items-center justify-between gap-2 p-1.5 rounded-lg bg-pink-950/30 border border-pink-500/30 cursor-pointer hover:bg-pink-950/50">
              <span className="flex items-center gap-1.5 text-pink-300 font-bold text-[11px]">
                <Flag className="w-3.5 h-3.5 text-pink-400" />
                <span>Chart Flag Marks (User Flags)</span>
              </span>
              <input 
                type="checkbox" 
                checked={showUserTags} 
                onChange={(e) => setShowUserTags(e.target.checked)} 
                className="rounded accent-pink-500"
              />
            </label>

            {/* Buoys */}
            <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
              <span className="flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-emerald-400" />
                <span>Navigation Buoys & Marks (IALA)</span>
              </span>
              <input 
                type="checkbox" 
                checked={showBuoys} 
                onChange={(e) => setShowBuoys(e.target.checked)} 
                className="rounded accent-emerald-500"
              />
            </label>

            {/* OpenSeaMap Seamarks (available in both Chart & Satellite modes, auto-refreshed every 5 days) */}
            <div className="flex flex-col gap-1">
              <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
                <span className="flex items-center gap-1.5">
                  <Anchor className="w-3.5 h-3.5 text-purple-400" />
                  <span>OpenSeaMap Hydrographic Seamarks</span>
                </span>
                <input 
                  type="checkbox" 
                  checked={showLiveSeamarks} 
                  onChange={(e) => setShowLiveSeamarks(e.target.checked)} 
                  className="rounded accent-purple-500"
                />
              </label>
              {showLiveSeamarks && (
                <div className="flex items-center justify-between pl-5 pr-0.5 text-[9px] text-slate-400 font-mono">
                  <span>
                    Auto-sync: 5d • {seamarkSyncInfo.lastSyncAt
                      ? new Date(seamarkSyncInfo.lastSyncAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                      : 'Pending'}
                  </span>
                  <button
                    type="button"
                    onClick={handleManualRefreshSeamarks}
                    disabled={isRefreshingSeamarks || !isOnline}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-amber-300 transition-colors"
                    title="Refresh cached seamarks now"
                  >
                    <RefreshCw className={`w-2.5 h-2.5 ${isRefreshingSeamarks ? 'animate-spin' : ''}`} />
                    <span>Sync</span>
                  </button>
                </div>
              )}
            </div>

            {/* Oil Rigs */}
            <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
              <span className="flex items-center gap-1.5">
                <Flame className="w-3.5 h-3.5 text-amber-400" />
                <span>Offshore Oil & Gas Platforms</span>
              </span>
              <input 
                type="checkbox" 
                checked={showOilPlatforms} 
                onChange={(e) => setShowOilPlatforms(e.target.checked)} 
                className="rounded accent-amber-500"
              />
            </label>

            {/* Lighthouses */}
            <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
              <span className="flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-yellow-400" />
                <span>Lighthouses & Light Beacons</span>
              </span>
              <input 
                type="checkbox" 
                checked={showLighthouses} 
                onChange={(e) => setShowLighthouses(e.target.checked)} 
                className="rounded accent-yellow-500"
              />
            </label>

            {/* TSS Shipping Lanes */}
            <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
              <span className="flex items-center gap-1.5">
                <Navigation className="w-3.5 h-3.5 text-fuchsia-400" />
                <span>Traffic Separation Schemes (TSS)</span>
              </span>
              <input 
                type="checkbox" 
                checked={showShippingLanes} 
                onChange={(e) => setShowShippingLanes(e.target.checked)} 
                className="rounded accent-fuchsia-500"
              />
            </label>

            {/* Submarine Pipelines */}
            <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
              <span className="flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-orange-400" />
                <span>Submarine Pipelines & Power Cables</span>
              </span>
              <input 
                type="checkbox" 
                checked={showPipelines} 
                onChange={(e) => setShowPipelines(e.target.checked)} 
                className="rounded accent-orange-500"
              />
            </label>

            {/* Depth Soundings */}
            <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
              <span className="flex items-center gap-1.5">
                <Crosshair className="w-3.5 h-3.5 text-rose-400" />
                <span>Depth Soundings (Bathymetric)</span>
              </span>
              <input 
                type="checkbox" 
                checked={showSoundings} 
                onChange={(e) => setShowSoundings(e.target.checked)} 
                className="rounded accent-rose-500"
              />
            </label>

            {/* Bathymetry */}
            <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
              <span className="flex items-center gap-1.5">
                <Waves className="w-3.5 h-3.5 text-amber-300" />
                <span>Depth Contours & Gradient Fills</span>
              </span>
              <input 
                type="checkbox" 
                checked={showBathymetry} 
                onChange={(e) => setShowBathymetry(e.target.checked)} 
                className="rounded accent-amber-400"
              />
            </label>

            {/* Graticule */}
            <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
              <span className="flex items-center gap-1.5">
                <Compass className="w-3.5 h-3.5 text-slate-300" />
                <span>Geographic Graticule (Lat/Lon Grid)</span>
              </span>
              <input 
                type="checkbox" 
                checked={showGraticule} 
                onChange={(e) => setShowGraticule(e.target.checked)} 
                className="rounded accent-slate-400"
              />
            </label>

            {/* Range Rings */}
            <label className="flex items-center justify-between gap-2 cursor-pointer hover:text-amber-300 text-[11px]">
              <span className="flex items-center gap-1.5">
                <Navigation2 className="w-3.5 h-3.5 text-slate-300" />
                <span>Vessel Range Rings</span>
              </span>
              <input 
                type="checkbox" 
                checked={showRangeRings} 
                onChange={(e) => setShowRangeRings(e.target.checked)} 
                className="rounded accent-slate-400"
              />
            </label>
          </div>
        </div>
      )}

      {/* Bottom Marine Navigate HUD: Speed (SOG) & Distance to First Waypoint */}
      {navigationSession.isNavigating && (
        <div className={`absolute bottom-2.5 sm:bottom-3.5 left-1/2 -translate-x-1/2 z-30 pointer-events-auto max-w-[calc(100vw-1.5rem)] px-3 py-1.5 rounded-xl border shadow-2xl backdrop-blur-md flex items-center gap-2 sm:gap-3 text-xs font-mono animate-fadeIn ${
          isNightMode 
            ? 'bg-red-950/95 border-red-700 text-red-200' 
            : 'bg-slate-900/95 border-amber-500/80 text-slate-100 shadow-[0_0_20px_rgba(245,158,11,0.25)]'
        }`}>
          {/* Speed over Ground (SOG) */}
          <div className="flex items-center gap-1.5">
            <Gauge className="w-3.5 h-3.5 text-emerald-400 shrink-0 animate-pulse" />
            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">SPEED:</span>
            <span className="text-xs sm:text-sm font-black text-emerald-400 leading-none">
              {(gps.speedKnots !== null ? gps.speedKnots : currentSpeedKnots).toFixed(1)}
            </span>
            <span className="text-[9px] text-slate-400 leading-none">kts</span>
          </div>

          <div className="w-px h-4 bg-slate-700/80" />

          {/* Distance to First Waypoint */}
          <div className="flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
              {activeRoute && activeRoute.waypoints && activeRoute.waypoints.length > 1 ? 'DIST WP1:' : 'DIST WP:'}
            </span>
            <span className="text-xs sm:text-sm font-black text-cyan-300 leading-none">
              {distanceToFirstWpNm !== null ? distanceToFirstWpNm.toFixed(2) : directDistanceNm.toFixed(2)}
            </span>
            <span className="text-[9px] text-slate-400 leading-none">NM</span>
            {firstWaypoint && (
              <span className="text-[10px] text-slate-400 hidden sm:inline truncate max-w-[80px]">
                ({firstWaypoint.name})
              </span>
            )}
          </div>

          {/* Target Waypoint Distance (if multi-waypoint route) */}
          {activeRoute && activeRoute.waypoints && activeRoute.waypoints.length > 1 && (
            <>
              <div className="hidden xs:block w-px h-4 bg-slate-700/80" />
              <div className="hidden xs:flex items-center gap-1.5">
                <Navigation className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">LEG:</span>
                <span className="text-xs sm:text-sm font-black text-amber-400 leading-none">
                  {directDistanceNm.toFixed(2)}
                </span>
                <span className="text-[9px] text-slate-400 leading-none">NM</span>
              </div>
            </>
          )}

          {/* Bearing (BRG) */}
          <div className="hidden md:flex items-center gap-1 border-l border-slate-700/80 pl-2">
            <span className="text-[10px] text-slate-400 font-bold">BRG:</span>
            <span className="text-xs font-black text-white leading-none">
              {formatHeadingDeg(directBearingDeg)}
            </span>
          </div>

          {/* ETA */}
          {currentEta !== '---' && (
            <div className="hidden lg:flex items-center gap-1 border-l border-slate-700/80 pl-2">
              <span className="text-[10px] text-slate-400 font-bold">ETA:</span>
              <span className="text-xs font-black text-indigo-300 leading-none">
                {currentEta}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Embedded Mode Guidance Banner & Status Badge (Hidden in Fullscreen) */}
      {!isFullscreen && (
        <>
          <button
            type="button"
            onClick={toggleFullscreen}
            className={`absolute bottom-10 left-3 px-2.5 py-1.5 rounded-lg border text-[10px] sm:text-xs font-mono font-semibold backdrop-blur-md z-20 shadow-lg flex items-center gap-1.5 transition-colors cursor-pointer ${
              isNightMode
                ? 'bg-red-950/90 border-red-800/80 text-red-200 hover:bg-red-900'
                : 'bg-slate-900/90 border-cyan-500/40 text-cyan-300 hover:bg-slate-800 hover:text-white'
            }`}
            title="Switch to Full Screen for interactive pan, zoom & waypoint tools"
          >
            <Maximize2 className="w-3 h-3 shrink-0" />
            <span>Full screen for pan, zoom &amp; chart control</span>
          </button>

          <div className={`absolute bottom-3 right-3 px-3 py-1 rounded-lg border text-[10px] font-mono backdrop-blur-md pointer-events-none z-20 shadow-md ${
            isNightMode ? 'bg-red-950/80 border-red-900 text-red-400' : 'bg-slate-900/80 border-slate-800 text-slate-400'
          }`}>
            Zoom: {zoom.toFixed(0)}x • {mapMode === 'high_res' ? `🛰️ High-Res Tiles (${cacheStats.count} cached)` : `📡 100% Offline Vector Chart (${vectorMeta.totalFeatures} features)`}
          </div>
        </>
      )}

      {/* User Custom Tag Modal */}
      <UserTagModal
        isOpen={isTagModalOpen}
        onClose={() => {
          setIsTagModalOpen(false);
          setTagToEdit(null);
          setTagInitialCoords(null);
        }}
        tagToEdit={tagToEdit}
        initialCoords={tagInitialCoords}
        gps={gps}
        onSaveTag={handleSaveUserTag}
        onDeleteTag={handleDeleteUserTag}
        onNavigateToTag={handleNavigateToUserTag}
        isNightMode={isNightMode}
      />
    </div>
  );

  if (isFullscreen && typeof document !== 'undefined') {
    return (
      <>
        <div className={`w-full h-[460px] sm:h-[560px] lg:h-[640px] rounded-2xl border flex flex-col items-center justify-center gap-3 ${
          isNightMode ? 'bg-red-950/20 border-red-900/50 text-red-400' : 'bg-slate-900/40 border-slate-800 text-slate-400'
        }`}>
          <Maximize2 className="w-8 h-8 opacity-40 animate-pulse text-cyan-400" />
          <span className="font-mono text-xs font-bold text-slate-300">Marine Chart is currently in Full Screen</span>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-slate-950 text-xs font-mono font-bold transition-all shadow-md"
          >
            Restore Embedded View
          </button>
        </div>
        {createPortal(chartContent, document.body)}
      </>
    );
  }

  return chartContent;
};
