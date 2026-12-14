import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { 
  Anchor, 
  Compass, 
  Moon, 
  Sun, 
  Radio, 
  Activity, 
  Smartphone,
  Navigation,
  WifiOff,
  Wifi,
  ShieldCheck,
  Info,
  Mail,
  X,
  KeyRound,
  Lock,
  Unlock,
  Eye,
  EyeOff,
  Route as RouteIcon,
  Check,
  ShoppingCart,
  ExternalLink,
  Terminal,
  ShieldAlert,
  Play,
  Clock,
  RotateCcw,
  Satellite,
  BookOpen,
  ArrowLeft,
  AlertTriangle
} from 'lucide-react';
import { SerialPortStatus } from '../types';
import { 
  getLicenseStatus, 
  getOtgLicenseStatus,
  activateOtgLicense,
  OFFICIAL_SUPPORT_EMAIL,
  isDeveloperModeUnlocked,
  setDeveloperMode,
  DEVELOPER_PASSCODE,
  MYKET_DETAILS_INTENT,
  MYKET_WEB_URL,
  simulateAppAgeDays,
  deactivateLicense,
  activateViaMyket,
  resetPersistentTrialToDay0
} from '../services/licenseService';
import { Browser } from '@capacitor/browser';
import { App as CapApp } from '@capacitor/app';
import { APP_VERSION, APP_BUILD } from '../config/version';
import { getCachedAvailableUpdate, MyketUpdateInfo } from '../services/myketUpdateService';

export type ActiveTab = 'gps' | 'nav' | 'route' | 'transmit' | 'monitor' | 'drivers';

interface HeaderProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  serialStatus: SerialPortStatus;
  hasRealGps: boolean;
  hasRealCompass: boolean;
  isNightMode: boolean;
  onToggleNightMode: () => void;
  showAboutModal?: boolean;
  setShowAboutModal?: (show: boolean) => void;
  isNavigating?: boolean;
}

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  onTabChange,
  serialStatus,
  hasRealGps,
  hasRealCompass,
  isNightMode,
  onToggleNightMode,
  showAboutModal: externalShowAboutModal,
  setShowAboutModal: externalSetShowAboutModal,
  isNavigating = false,
}) => {
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(false);
  const [wakeLockSentinel, setWakeLockSentinel] = useState<any>(null);
  const [wakeLockToast, setWakeLockToast] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [isOfflineCached, setIsOfflineCached] = useState<boolean>(false);
  
  const [localShowAboutModal, setLocalShowAboutModal] = useState<boolean>(false);
  const showAboutModal = externalShowAboutModal !== undefined ? externalShowAboutModal : localShowAboutModal;
  const setShowAboutModal = externalSetShowAboutModal || setLocalShowAboutModal;

  const [showDevPinPrompt, setShowDevPinPrompt] = useState<boolean>(false);
  const [showDevTools, setShowDevTools] = useState<boolean>(false);
  const [devClickCount, setDevClickCount] = useState<number>(0);
  const [devPinInput, setDevPinInput] = useState<string>('');
  const [devPinError, setDevPinError] = useState<string | null>(null);
  const [isDevUnlocked, setIsDevUnlocked] = useState<boolean>(() => isDeveloperModeUnlocked());
  const [otgLicense, setOtgLicense] = useState(() => getOtgLicenseStatus());
  const [appVersionDisplay, setAppVersionDisplay] = useState<string>(APP_VERSION);
  const [appBuildDisplay, setAppBuildDisplay] = useState<string>(APP_BUILD);
  const [showFactoryConfirm, setShowFactoryConfirm] = useState<boolean>(false);
  const [helpLanguage, setHelpLanguage] = useState<'en' | 'fa' | null>(null);
  const [cachedUpdate, setCachedUpdate] = useState<MyketUpdateInfo | null>(null);

  const closeAboutModal = () => {
    setShowFactoryConfirm(false);
    setHelpLanguage(null);
    setShowAboutModal(false);
  };

  useEffect(() => {
    if (!showAboutModal) {
      setShowFactoryConfirm(false);
      setHelpLanguage(null);
    } else {
      getCachedAvailableUpdate().then(setCachedUpdate);
    }
  }, [showAboutModal]);

  const handleFactoryResetConfirm = () => {
    const settingsKeysToReset = [
      'mariner_gnss_constellation_mode',
      'mariner_gnss_unit_system',
      'mariner_gnss_browser_preview',
      'mariner_hw_gnss_constellations_v1',
      'mariner_chart_heading_mode_v2',
      'mariner_map_mode_v3',
      'mariner_live_provider_v3',
      'mariner_custom_tile_url_v1',
      'mariner_nmea_bg_keepalive',
      'mariner_pro_active_nav_session_v2',
      'mariner_pro_active_target_wp_id_v2',
      'mariner_pro_active_route_id_v4',
    ];
    try {
      settingsKeysToReset.forEach((key) => localStorage.removeItem(key));
    } catch {}
    setShowFactoryConfirm(false);
    setHelpLanguage(null);
    setShowAboutModal(false);
    window.location.reload();
  };

  // Synchronize with native Android package version (via Capacitor App)
  useEffect(() => {
    const fetchNativeVersion = async () => {
      try {
        const info = await CapApp.getInfo();
        if (info && info.version) {
          setAppVersionDisplay(info.version);
          if (info.build) {
            setAppBuildDisplay(`Build ${info.build}`);
          }
        }
      } catch (e) {
        // Fallback to static APP_VERSION
      }
    };
    fetchNativeVersion();
  }, []);

  const isActivated = otgLicense.isActivated || isDevUnlocked;

  // Listen for real-time license activation across components
  useEffect(() => {
    const handleLicenseUpdate = () => {
      setOtgLicense(getOtgLicenseStatus());
      setIsDevUnlocked(isDeveloperModeUnlocked());
    };
    window.addEventListener('mariner_license_activated', handleLicenseUpdate);
    window.addEventListener('storage', handleLicenseUpdate);
    return () => {
      window.removeEventListener('mariner_license_activated', handleLicenseUpdate);
      window.removeEventListener('storage', handleLicenseUpdate);
    };
  }, []);

  // Listen for online / offline events
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Check if service worker is active and caching assets
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      setIsOfflineCached(true);
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Screen Wake Lock Handler
  useEffect(() => {
    const handleVisibilityChange = async () => {
      if (document.visibilityState === 'visible' && wakeLockActive) {
        try {
          if ('wakeLock' in navigator) {
            const sentinel = await (navigator as any).wakeLock.request('screen');
            setWakeLockSentinel(sentinel);
          }
        } catch (err) {
          console.warn('Wake Lock re-acquire failed:', err);
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [wakeLockActive]);

  const toggleWakeLock = async () => {
    if ('wakeLock' in navigator) {
      try {
        if (!wakeLockActive) {
          const sentinel = await (navigator as any).wakeLock.request('screen');
          setWakeLockSentinel(sentinel);
          setWakeLockActive(true);
          showToastMessage('Screen Sleep: DISABLED (Display will stay ON)');
          sentinel.addEventListener('release', () => {
            setWakeLockActive(false);
          });
        } else if (wakeLockSentinel) {
          await wakeLockSentinel.release();
          setWakeLockSentinel(null);
          setWakeLockActive(false);
          showToastMessage('Screen Sleep: NORMAL (System timeout active)');
        }
      } catch (err) {
        console.warn('Wake Lock error:', err);
        showToastMessage('Wake Lock not supported on this browser');
      }
    } else {
      showToastMessage('Wake Lock API not available in this browser');
    }
  };

  const showToastMessage = (msg: string) => {
    setWakeLockToast(msg);
    setTimeout(() => setWakeLockToast(null), 3000);
  };

  const handleDevPinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = devPinInput.trim();
    if (!clean) return;
    if (clean === DEVELOPER_PASSCODE || clean === '2450') {
      setDeveloperMode(true);
      activateOtgLicense(DEVELOPER_PASSCODE);
      setIsDevUnlocked(true);
      setShowDevTools(true);
      setShowDevPinPrompt(false);
      setDevPinInput('');
      setDevPinError(null);
      showToastMessage('Developer Sandbox Tools Unlocked');
    } else {
      setDevPinError('Invalid passcode');
    }
  };

  return (
    <header className="bg-slate-950 border-b border-slate-800 sticky top-0 z-30 shadow-md">
      {/* Wake Lock Status Notification Bar / Toast */}
      {wakeLockToast && (
        <div className="bg-emerald-900/90 border-b border-emerald-500/50 text-emerald-200 text-[11px] font-mono font-bold py-1 px-4 text-center tracking-wider animate-fadeIn">
          {wakeLockToast}
        </div>
      )}

      <div className="max-w-7xl mx-auto px-3 sm:px-6 py-2.5 flex flex-col md:flex-row items-center justify-between gap-3">
        
        {/* Left: Brand Identity (Clickable to open About & Info Modal) */}
        <div className="flex items-center justify-between w-full md:w-auto gap-4">
          <div
            id="brand-header-info"
            onClick={() => setShowAboutModal(true)}
            className="flex items-center gap-3 cursor-pointer group select-none transition-transform active:scale-98"
            title="Click to view Mariner Pro info, developer details & email"
          >
            <img
              src="./app-icon.jpg"
              alt="Mariner Pro"
              className="w-9 h-9 rounded-xl object-cover border border-cyan-500/40 shadow-[0_0_15px_rgba(6,182,212,0.25)] group-hover:border-cyan-400 group-hover:shadow-[0_0_20px_rgba(6,182,212,0.4)] transition-all"
            />

            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono font-black text-sm sm:text-base tracking-wider text-white group-hover:text-cyan-300 transition-colors">
                  MARINER <span className="text-cyan-400 group-hover:text-cyan-300">PRO-LINK</span>
                </span>
                <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-cyan-500/40 text-[10px] font-mono text-cyan-300 font-bold shadow-sm">
                  v{appVersionDisplay}
                </span>
              </div>
              {isActivated && (
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span className="px-1.5 py-0.2 rounded bg-emerald-950/90 border border-emerald-500/80 text-[8px] sm:text-[9px] font-mono text-emerald-400 font-black tracking-widest uppercase inline-flex items-center gap-1 shadow-[0_0_8px_rgba(16,185,129,0.35)]">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    ACTIVATED
                  </span>
                </div>
              )}
              <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono mt-0.5">
                <span className="flex items-center gap-1">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      hasRealCompass ? 'bg-emerald-400 animate-ping' : 'bg-amber-400'
                    }`}
                  />
                  {hasRealCompass ? 'IMU 60Hz' : 'Gyro Ready'}
                </span>
                <span>•</span>
                <span className="flex items-center gap-1">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      hasRealGps ? 'bg-emerald-400 animate-ping' : 'bg-slate-500'
                    }`}
                  />
                  {hasRealGps ? 'GNSS Lock' : 'GPS Waiting'}
                </span>
              </div>
            </div>
          </div>

          {/* Mobile Right Controls: Night Mode & Screen Stay ON */}
          <div className="flex md:hidden items-center gap-2">
            {/* Screen Sleep Lock Toggle Button (Mobile) */}
            <button
              id="btn-wakelock-mobile"
              type="button"
              onClick={toggleWakeLock}
              className={`p-2 rounded-xl border text-xs font-mono font-bold flex items-center gap-1.5 transition-all ${
                wakeLockActive
                  ? 'bg-emerald-950 border-emerald-500/60 text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.3)]'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
              title="Keep Screen Awake (Prevents phone display from turning off)"
            >
              {wakeLockActive ? <Eye className="w-4 h-4 text-emerald-400" /> : <EyeOff className="w-4 h-4" />}
            </button>

            {/* Night Red Mode Toggle (Mobile) */}
            <button
              id="btn-night-mode-mobile"
              type="button"
              onClick={onToggleNightMode}
              className={`p-2 rounded-xl border text-xs font-mono font-bold flex items-center gap-1.5 transition-all ${
                isNightMode
                  ? 'bg-red-950 border-red-800 text-red-400 shadow-[0_0_10px_rgba(239,68,68,0.3)]'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
              title="Toggle Night Watch Red Mode"
            >
              {isNightMode ? <Sun className="w-4 h-4 text-red-400" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Center: Navigation Tabs */}
        <nav className="grid grid-cols-5 md:flex items-center gap-1 sm:gap-1.5 bg-slate-900/90 p-1 rounded-xl border border-slate-800 w-full md:w-auto">
          <button
            id="tab-btn-gps"
            type="button"
            onClick={() => onTabChange('gps')}
            className={`flex items-center justify-center gap-1 sm:gap-2 px-1 sm:px-3.5 py-2 rounded-lg text-[11px] sm:text-xs font-bold font-mono transition-all select-none whitespace-nowrap shrink-0 min-w-0 ${
              activeTab === 'gps'
                ? isNightMode
                  ? 'bg-red-900/80 text-white border border-red-700 shadow-sm'
                  : 'bg-cyan-500 text-slate-950 shadow-md shadow-cyan-950 font-black'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
            }`}
          >
            <Satellite className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">GPS</span>
          </button>

          <button
            id="tab-btn-nav"
            type="button"
            onClick={() => onTabChange('nav')}
            className={`flex items-center justify-center gap-1 sm:gap-2 px-1 sm:px-3.5 py-2 rounded-lg text-[11px] sm:text-xs font-bold font-mono transition-all select-none whitespace-nowrap shrink-0 min-w-0 ${
              activeTab === 'nav'
                ? isNightMode
                  ? 'bg-red-900/80 text-white border border-red-700 shadow-sm'
                  : 'bg-cyan-500 text-slate-950 shadow-md shadow-cyan-950 font-black'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
            }`}
          >
            <Compass className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Nav</span>
          </button>

          <button
            id="tab-btn-route"
            type="button"
            onClick={() => onTabChange('route')}
            className={`relative flex items-center justify-center gap-1 sm:gap-2 px-1 sm:px-3.5 py-2 rounded-lg text-[11px] sm:text-xs font-bold font-mono transition-all select-none whitespace-nowrap shrink-0 min-w-0 ${
              activeTab === 'route'
                ? isNightMode
                  ? 'bg-red-900/80 text-white border border-red-700 shadow-sm'
                  : 'bg-cyan-500 text-slate-950 shadow-md shadow-cyan-950 font-black'
                : isNavigating
                ? 'bg-amber-950/60 border border-amber-500/50 text-amber-300 shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
            }`}
          >
            <RouteIcon className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Chart</span>
            {isNavigating && (
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping absolute -top-0.5 -right-0.5" />
            )}
          </button>

          <button
            id="tab-btn-transmit"
            type="button"
            onClick={() => onTabChange('transmit')}
            className={`flex items-center justify-center gap-1 sm:gap-2 px-1.5 sm:px-3.5 py-2 rounded-lg text-[11px] sm:text-xs font-bold font-mono transition-all select-none min-w-0 ${
              activeTab === 'transmit'
                ? isNightMode
                  ? 'bg-red-900/80 text-white border border-red-700 shadow-sm'
                  : 'bg-cyan-500 text-slate-950 shadow-md shadow-cyan-950 font-black'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
            }`}
          >
            <Radio className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate"><span className="hidden sm:inline">NMEA </span>Output</span>
          </button>

          <button
            id="tab-btn-monitor"
            type="button"
            onClick={() => onTabChange('monitor')}
            className={`flex items-center justify-center gap-1 sm:gap-2 px-1.5 sm:px-3.5 py-2 rounded-lg text-[11px] sm:text-xs font-bold font-mono transition-all select-none min-w-0 ${
              activeTab === 'monitor'
                ? isNightMode
                  ? 'bg-red-900/80 text-white border border-red-700 shadow-sm'
                  : 'bg-cyan-500 text-slate-950 shadow-md shadow-cyan-950 font-black'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
            }`}
          >
            <Activity className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate"><span className="hidden sm:inline">NMEA </span>Monitor</span>
          </button>
        </nav>

        {/* Right: Marine Status Indicators & Night Vision Toggle (Desktop) */}
        <div className="hidden md:flex items-center gap-2.5">
          {/* Offline PWA Ready Badge */}
          <div 
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border bg-slate-900/90 border-slate-800 text-[11px] font-mono select-none"
            title="100% Offline Standalone Capable (Cached with Service Worker)"
          >
            <WifiOff className="w-3.5 h-3.5 text-cyan-400" />
            <span className="text-slate-400">Offline:</span>
            <span className="text-cyan-300 font-bold">READY</span>
          </div>

          {/* Screen Stay ON Toggle (Desktop) */}
          <button
            id="btn-wakelock-desktop"
            type="button"
            onClick={toggleWakeLock}
            className={`p-2 rounded-xl border text-xs font-mono font-bold flex items-center gap-1.5 transition-all ${
              wakeLockActive
                ? 'bg-emerald-950 border-emerald-500/60 text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.3)]'
                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
            title="Keep Screen Awake (Display Always ON for helm watch)"
          >
            {wakeLockActive ? <Eye className="w-4 h-4 text-emerald-400" /> : <EyeOff className="w-4 h-4" />}
          </button>

          {/* Night Vision Red Light Toggle (Desktop) */}
          <button
            id="btn-night-mode-desktop"
            type="button"
            onClick={onToggleNightMode}
            className={`p-2 rounded-xl border text-xs font-mono font-bold flex items-center gap-1.5 transition-all ${
              isNightMode
                ? 'bg-red-950 border-red-800 text-red-400 shadow-[0_0_12px_rgba(239,68,68,0.3)]'
                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
            title="Toggle Night Watch Red Mode"
          >
            {isNightMode ? <Sun className="w-4 h-4 text-red-400" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* About & Developer Info Modal (Rendered in Portal above all chart toolbars & overlays) */}
      {showAboutModal && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[99999] bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn"
          onClick={closeAboutModal}
        >
          <div
            className={`w-full max-w-md max-h-[90vh] overflow-y-auto p-5 sm:p-6 rounded-2xl border shadow-2xl flex flex-col gap-4 text-left transition-all ${
              isNightMode
                ? 'bg-zinc-950 border-red-900/80 text-red-100'
                : 'bg-slate-900 border-slate-700 text-slate-200'
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-3">
                <img
                  src="./app-icon.jpg"
                  alt="Mariner Pro-Link"
                  className="w-11 h-11 rounded-xl object-cover shadow-lg border border-slate-700"
                />
                <div>
                  <h3 className="text-base font-bold text-white tracking-wide">
                    Mariner Pro-Link
                  </h3>
                  <span className="text-xs font-mono font-bold text-cyan-400">
                    version: v{appVersionDisplay} Release
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={closeAboutModal}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {helpLanguage ? (
              <div className="flex flex-col gap-3 animate-fadeIn">
                {/* Help Top Controls */}
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setHelpLanguage(null)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 text-cyan-400" />
                    <span>{helpLanguage === 'fa' ? 'بازگشت' : 'Back'}</span>
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setHelpLanguage('en')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold border transition-colors cursor-pointer ${
                        helpLanguage === 'en'
                          ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                          : 'bg-slate-800 text-slate-300 border-slate-700 hover:text-white'
                      }`}
                    >
                      English
                    </button>
                    <button
                      type="button"
                      onClick={() => setHelpLanguage('fa')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold border transition-colors cursor-pointer ${
                        helpLanguage === 'fa'
                          ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                          : 'bg-slate-800 text-slate-300 border-slate-700 hover:text-white'
                      }`}
                    >
                      Persian
                    </button>
                  </div>
                </div>

                {helpLanguage === 'fa' ? (
                  <div
                    dir="rtl"
                    className="p-3.5 bg-slate-950/90 rounded-xl border border-slate-800 flex flex-col gap-3 text-right leading-relaxed"
                  >
                    <div>
                      <h4 className="text-sm font-bold text-cyan-300 mb-1">
                        آشنایی سریع با Mariner Pro-Link
                      </h4>
                      <p className="text-xs text-slate-300">
                        یک سامانه جامع ناوبری دریایی، قطب‌نمای دیجیتال، چارت آفلاین/آنلاین و مبدل خروجی سخت‌افزاری NMEA 0183 از طریق کابل USB OTG برای اتصال به پلاتر، اتوپایلوت و تجهیزات پل فرماندهی است.
                      </p>
                    </div>

                    <div className="border-t border-slate-800/80 pt-2.5 flex flex-col gap-2 text-xs">
                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">۱. تب GPS (ماهواره‌ها و وضعیت سیگنال)</div>
                        <p className="text-slate-300 text-[11px]">
                          نمایش رادار آسمان و موقعیت ماهواره‌ها، قدرت سیگنال (SNR)، انتخاب منظومه ماهواره‌ای (AUTO، GPS، GLONASS، GALILEO، BEIDOU)، دقت قفل موقعیت و انتخاب واحد نمایش (متریک، امپریال یا دریایی).
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">۲. تب Nav (قطب‌نما و اطلاعات ناوبری)</div>
                        <p className="text-slate-300 text-[11px]">
                          صفحه قطب‌نمای دریایی با نمایش هدینگ مغناطیسی، حقیقی و COG، تنظیم فیلتر لرزش‌گیر و نرخ نوسازی، کالیبراسیون انحراف، و نمایش دقیق مختصات (DDM)، سرعت (SOG)، جهت حرکت و ارتفاع.
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">۳. تب Chart (نقشه دریایی و مسیریابی)</div>
                        <p className="text-slate-300 text-[11px]">
                          نقشه ماهواره‌ای و چارت دریانوردی همراه با حالت آفلاین، ثبت پرچم (Flag) و طراحی مسیر (Route)، ناوبری زنده به سمت مقصد (نمایش BRG، فاصله، XTE، TTG و ETA)، لایه‌های علائم دریایی، خطوط لوله و اعماق، حالت تمام‌صفحه و ذخیره آفلاین محدوده نقشه.
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">۴. تب NMEA Output (خروجی سخت‌افزاری)</div>
                        <p className="text-slate-300 text-[11px]">
                          ارسال زنده جملات استاندارد NMEA 0183 (مانند HDG، HDT، RMC، GGA، VTG و...) روی درگاه سریال USB OTG با نرخ باود قابل تنظیم (۴۸۰۰ تا ۱۱۵۲۰۰) و حفظ فعالیت در پس‌زمینه برای پلاترها و اتوپایلوت.
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">۵. تب NMEA Monitor (مانیتور و عیب‌یابی)</div>
                        <p className="text-slate-300 text-[11px]">
                          مشاهده لحظه‌ای بسته‌های ارسالی و دریافتی روی پورت سریال، بررسی صحت Checksum، توقف موقت یا پاک‌سازی لاگ‌ها و مشاهده راهنمای اتصال درایور USB OTG.
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800/80">
                        <div className="font-bold text-amber-300 mb-0.5">ابزارهای نوار بالا</div>
                        <p className="text-slate-300 text-[11px]">
                          دکمه چشم برای روشن ماندن دائمی صفحه در عرشه، دکمه ماه برای حالت دید در شب (نور قرمز)، و بخش Mariner Pro-Link برای بازگشت به تنظیمات کارخانه، راهنما، ارسال بازخورد و صفحه مایکت.
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    dir="ltr"
                    className="p-3.5 bg-slate-950/90 rounded-xl border border-slate-800 flex flex-col gap-3 text-left leading-relaxed"
                  >
                    <div>
                      <h4 className="text-sm font-bold text-cyan-300 mb-1">
                        Mariner Pro-Link Overview
                      </h4>
                      <p className="text-xs text-slate-300">
                        An all-in-one marine navigation suite combining live GNSS &amp; compass instruments, offline/online nautical charts, and a hardware USB OTG NMEA 0183 bridge for plotters and autopilots.
                      </p>
                    </div>

                    <div className="border-t border-slate-800/80 pt-2.5 flex flex-col gap-2 text-xs">
                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">1. GPS Tab (Satellites &amp; Fix Status)</div>
                        <p className="text-slate-300 text-[11px]">
                          Live satellite sky-view radar, SNR signal bars, constellation filter (AUTO, GPS, GLONASS, GALILEO, BEIDOU), fix accuracy/HDOP, and unit system selector (Metric, Imperial, Nautical).
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">2. Nav Tab (Marine Compass &amp; Position)</div>
                        <p className="text-slate-300 text-[11px]">
                          Digital compass dial supporting Magnetic, True, and COG heading, adjustable damping and refresh rate, heading offset calibration, plus DDM coordinates, SOG, COG, and manual position testing.
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">3. Chart Tab (Nautical Chart &amp; Routing)</div>
                        <p className="text-slate-300 text-[11px]">
                          Satellite &amp; marine chart layers plus offline Vector mode, custom Flags and Route Waypoint planning, active Voyage Navigation (BRG, DTG, XTE, TTG, ETA), seamarks, pipelines, depth soundings, fullscreen helm HUD, and offline tile Sync.
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">4. NMEA Output Tab (Serial Transmitter)</div>
                        <p className="text-slate-300 text-[11px]">
                          Streams live NMEA 0183 sentences (HDG, HDT, RMC, GGA, VTG, etc.) over USB OTG serial (4800–115200 baud) with selectable talker IDs and background keep-alive for marine electronics.
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800">
                        <div className="font-bold text-cyan-300 mb-0.5">5. NMEA Monitor Tab (Traffic &amp; Drivers)</div>
                        <p className="text-slate-300 text-[11px]">
                          Inspects real-time serial TX/RX NMEA sentences, verifies checksums, pauses or clears logs, and provides USB OTG hardware driver connection guidance.
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800/80">
                        <div className="font-bold text-amber-300 mb-0.5">Header Quick Controls</div>
                        <p className="text-slate-300 text-[11px]">
                          Use the Eye icon to keep the helm screen awake, the Moon icon for Night Watch red mode, and tap Mariner Pro-Link for Factory Reset, Help, Feedback, and Myket Store.
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="pt-1 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setHelpLanguage(null)}
                    className="flex-1 py-2.5 px-3 rounded-lg text-xs font-bold text-cyan-300 hover:text-white bg-cyan-950/60 hover:bg-cyan-900/70 border border-cyan-500/40 transition-colors cursor-pointer"
                  >
                    {helpLanguage === 'fa' ? 'بازگشت به منو' : 'Back to Menu'}
                  </button>
                  <button
                    type="button"
                    onClick={closeAboutModal}
                    className="flex-1 py-2.5 px-3 rounded-lg text-xs font-bold text-slate-400 hover:text-white bg-slate-800/60 hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    {helpLanguage === 'fa' ? 'بستن' : 'Close'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* App Details Card */}
                <div className="p-4 bg-slate-950/80 rounded-xl border border-slate-800 flex flex-col gap-3 font-sans">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                      Developer
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const next = devClickCount + 1;
                        setDevClickCount(next);
                        if (next >= 5) {
                          setShowDevPinPrompt(true);
                          setDevClickCount(0);
                          setDevPinError(null);
                        }
                      }}
                      className="text-sm font-bold text-white font-mono hover:text-cyan-300 transition-colors cursor-pointer select-none"
                      title="Developer"
                    >
                      M-Tech
                    </button>
                  </div>

                  {/* Developer PIN Prompt - Only appears after 5 taps on M-Tech */}
                  {showDevPinPrompt && (
                    <form
                      onSubmit={handleDevPinSubmit}
                      className="p-3 bg-slate-900 border border-slate-700 rounded-xl flex flex-col gap-2 animate-fadeIn"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-mono font-bold text-slate-300 flex items-center gap-1.5">
                          <Lock className="w-3.5 h-3.5 text-cyan-400" />
                          <span>Developer Password:</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setShowDevPinPrompt(false);
                            setDevPinError(null);
                          }}
                          className="text-[10px] text-slate-400 hover:text-white px-2 py-0.5 rounded bg-slate-800"
                        >
                          Cancel
                        </button>
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="password"
                          value={devPinInput}
                          onChange={(e) => {
                            setDevPinInput(e.target.value);
                            setDevPinError(null);
                          }}
                          placeholder="Enter Passcode"
                          autoFocus
                          className="flex-1 bg-slate-950 border border-slate-700 focus:border-cyan-500 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white outline-none"
                        />
                        <button
                          type="submit"
                          className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-cyan-400 text-xs font-bold font-mono rounded-lg border border-slate-700 transition-colors cursor-pointer"
                        >
                          Unlock
                        </button>
                      </div>
                      {devPinError && (
                        <span className="text-[11px] text-rose-400 font-mono">{devPinError}</span>
                      )}
                    </form>
                  )}

                  {/* Sandbox License & Myket Simulator - Accessible only when active via 5 clicks & Passcode */}
                  {showDevTools && (
                    <div className="flex flex-col gap-2 p-3 bg-slate-900 border border-amber-500/50 rounded-xl">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-amber-300 font-mono flex items-center gap-1.5">
                          <ShieldAlert className="w-4 h-4 text-amber-400" />
                          <span>Sandbox License & Myket Simulator</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowDevTools(false)}
                          className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 hover:text-white"
                          title="Hide Sandbox"
                        >
                          Hide
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono">
                        <button
                          type="button"
                          onClick={() => {
                            deactivateLicense();
                            simulateAppAgeDays(10);
                            showToastMessage('Simulated: Day 10 (Normal Active)');
                            setOtgLicense(getOtgLicenseStatus());
                          }}
                          className="p-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-emerald-300 text-left flex items-center gap-1.5 cursor-pointer"
                        >
                          <Play className="w-3 h-3 text-emerald-400 shrink-0" />
                          <span className="truncate">1. Day 10 (Normal)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            deactivateLicense();
                            simulateAppAgeDays(245);
                            showToastMessage('Simulated: Day 245 (8-Month Grace Warning)');
                            setOtgLicense(getOtgLicenseStatus());
                          }}
                          className="p-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-amber-300 text-left flex items-center gap-1.5 cursor-pointer"
                        >
                          <Clock className="w-3 h-3 text-amber-400 shrink-0" />
                          <span className="truncate">2. Day 245 (Warning)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            deactivateLicense();
                            simulateAppAgeDays(275);
                            showToastMessage('Simulated: Day 275 (9-Month Trial Expired)');
                            setOtgLicense(getOtgLicenseStatus());
                          }}
                          className="p-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-rose-300 text-left flex items-center gap-1.5 cursor-pointer"
                        >
                          <Lock className="w-3 h-3 text-rose-400 shrink-0" />
                          <span className="truncate">3. Day 275 (Expired)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            activateViaMyket();
                            showToastMessage('Simulated: Store Purchase Active');
                            setOtgLicense(getOtgLicenseStatus());
                          }}
                          className="p-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-cyan-300 text-left flex items-center gap-1.5 cursor-pointer"
                          title="Simulates successful Myket in-app purchase in developer sandbox"
                        >
                          <ShoppingCart className="w-3 h-3 text-cyan-400 shrink-0" />
                          <span className="truncate">4. Store Purchase</span>
                        </button>
                      </div>

                      <div className="flex gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={async () => {
                            await resetPersistentTrialToDay0('2450');
                            showToastMessage('Trial Reset to Day 0 (Persistent & Server Synced)');
                            setOtgLicense(getOtgLicenseStatus());
                          }}
                          className="flex-1 py-1 text-[10px] text-slate-300 hover:text-white bg-slate-950 border border-slate-800 rounded flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3 text-slate-400" />
                          <span>Reset Day 0</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setDeveloperMode(false);
                            deactivateLicense();
                            setIsDevUnlocked(false);
                            setShowDevTools(false);
                            showToastMessage('Developer Mode Locked');
                            setOtgLicense(getOtgLicenseStatus());
                          }}
                          className="flex-1 py-1 text-[10px] text-rose-400 hover:text-rose-200 bg-slate-950 border border-rose-900/50 rounded flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <Lock className="w-3 h-3 text-rose-400" />
                          <span>Lock & Exit</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Factory Settings (Reset App Defaults with Yes/No confirmation) */}
                  <div className="flex flex-col gap-2 border-t border-slate-800/80 pt-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                        Factory Settings
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowFactoryConfirm((prev) => !prev)}
                        className="px-3 py-1.5 bg-rose-950/80 hover:bg-rose-900 border border-rose-500/50 rounded-lg text-xs font-mono font-bold text-rose-300 flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                        title="Reset app settings to factory defaults"
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-rose-400" />
                        <span>Reset Defaults</span>
                      </button>
                    </div>

                    {showFactoryConfirm && (
                      <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/60 flex flex-col gap-2.5 animate-fadeIn">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                          <div className="text-[11px] leading-relaxed text-slate-200">
                            <div className="font-bold text-rose-200 mb-0.5">
                              Restore all settings to factory defaults?
                            </div>
                            <div className="text-slate-300/90">
                              Resets GNSS, compass, chart modes, NMEA output, and active navigation state. Saved routes, flags, offline tiles, and license remain intact.
                            </div>
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={handleFactoryResetConfirm}
                            className="py-1.5 px-3 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold font-mono transition-colors cursor-pointer"
                          >
                            Yes
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowFactoryConfirm(false)}
                            className="py-1.5 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold font-mono border border-slate-700 transition-colors cursor-pointer"
                          >
                            No
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between border-t border-slate-800/80 pt-2.5">
                    <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                      Software Version
                    </span>
                    <span className="text-xs font-mono font-bold text-cyan-300 bg-cyan-950/60 border border-cyan-500/40 px-2 py-0.5 rounded shadow-sm">
                      v{appVersionDisplay} ({appBuildDisplay})
                    </span>
                  </div>

                  {/* Help (English & Persian summary of app and tabs) */}
                  <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5">
                    <span className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                      <BookOpen className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Help</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setShowFactoryConfirm(false);
                          setHelpLanguage('en');
                        }}
                        className="px-2.5 py-1.5 bg-cyan-950/80 hover:bg-cyan-900 border border-cyan-500/50 rounded-lg text-xs font-mono font-bold text-cyan-300 transition-all shadow-sm cursor-pointer"
                      >
                        English
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowFactoryConfirm(false);
                          setHelpLanguage('fa');
                        }}
                        className="px-2.5 py-1.5 bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-500/50 rounded-lg text-xs font-mono font-bold text-emerald-300 transition-all shadow-sm cursor-pointer"
                      >
                        Persian
                      </button>
                    </div>
                  </div>

                  {/* Feedback via Email */}
                  <div className="flex items-center justify-between border-t border-slate-800/80 pt-2.5">
                    <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                      Feedback
                    </span>
                    <a
                      href={`mailto:${OFFICIAL_SUPPORT_EMAIL}?subject=Mariner%20Pro-Link%20Feedback%20%26%20Suggestions&body=Hi%20Mariner%20Team%2C%0A%0AHere%20is%20my%20feedback%20regarding%20the%20app%3A%0A`}
                      className="px-3 py-1.5 bg-cyan-950/80 hover:bg-cyan-900 border border-cyan-500/50 rounded-lg text-xs font-mono font-bold text-cyan-300 flex items-center gap-1.5 transition-all shadow-sm"
                      title="Feedback"
                    >
                      <Mail className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Feedback</span>
                    </a>
                  </div>

                  {/* Myket Link / Purchase */}
                  <div className="flex items-center justify-between border-t border-slate-800/80 pt-2.5 gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                        Myket Store
                      </span>
                      {cachedUpdate && (
                        <span className="px-1.5 py-0.5 rounded bg-cyan-950 border border-cyan-500/50 text-[10px] font-mono font-bold text-cyan-300">
                          New v{cachedUpdate.latestVersion}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await Browser.open({ url: MYKET_DETAILS_INTENT, windowName: '_system' });
                        } catch {
                          window.open(MYKET_WEB_URL, '_blank');
                        }
                      }}
                      className="px-3 py-1.5 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 rounded-lg text-xs font-bold text-amber-300 flex items-center gap-1.5 transition-all shadow-sm cursor-pointer shrink-0"
                      title="Application Store Page"
                    >
                      <ShoppingCart className="w-3.5 h-3.5 text-amber-400" />
                      <span>Myket Store</span>
                      <ExternalLink className="w-3 h-3 text-amber-400/80" />
                    </button>
                  </div>

                  <div className="flex items-center justify-between border-t border-slate-800/80 pt-2.5">
                    <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                      Core Navigation
                    </span>
                    <span className="text-xs font-mono font-bold text-emerald-400 bg-emerald-950/60 border border-emerald-500/40 px-2 py-0.5 rounded">
                      ✓ Unlocked & Free
                    </span>
                  </div>

                  <div className="flex items-center justify-between border-t border-slate-800/80 pt-2.5">
                    <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                      License Status
                    </span>
                    {isActivated ? (
                      <span className="text-xs font-mono font-bold text-emerald-400 bg-emerald-950/60 border border-emerald-500/40 px-2 py-0.5 rounded flex items-center gap-1 shadow-[0_0_8px_rgba(16,185,129,0.3)]">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        ACTIVATED
                      </span>
                    ) : (
                      <span className="text-xs font-mono font-bold text-slate-300 bg-slate-900 border border-slate-700 px-2 py-0.5 rounded">
                        Official Release
                      </span>
                    )}
                  </div>
                </div>

                {/* Modal Actions */}
                <div className="pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={closeAboutModal}
                    className="w-full py-2.5 px-3 rounded-lg text-xs font-bold text-slate-400 hover:text-white bg-slate-800/60 hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </>
            )}
          </div>
        </div>,
        document.body
      )}
    </header>
  );
};

