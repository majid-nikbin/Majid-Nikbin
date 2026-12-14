import { App as CapApp } from '@capacitor/app';
import { APP_VERSION } from '../config/version';
import { MYKET_APP_PACKAGE_ID } from './licenseService';

export interface MyketUpdateInfo {
  latestVersion: string;
  currentVersion: string;
  checkedAt: number;
}

const LAST_CHECK_DATE_KEY = 'mariner_myket_update_last_day_v1';
const CACHED_UPDATE_KEY = 'mariner_myket_cached_update_v1';
const DISMISSED_VERSION_KEY = 'mariner_myket_dismissed_version_v1';

declare global {
  interface Window {
    MarinerMyketUpdater?: {
      isNetworkAvailable?: () => boolean;
      checkMyketVersionAsync?: (packageId: string, callbackName: string) => void;
    };
    [key: string]: any;
  }
}

function getLocalDayKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function compareVersions(a: string, b: string): number {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function getInstalledAppVersion(): Promise<string> {
  try {
    const info = await CapApp.getInfo();
    if (info && info.version && /^[0-9]+(\.[0-9]+)+$/.test(info.version.trim())) {
      return info.version.trim();
    }
  } catch {}
  return APP_VERSION;
}

export function getDismissedUpdateVersion(): string | null {
  try {
    return localStorage.getItem(DISMISSED_VERSION_KEY);
  } catch {
    return null;
  }
}

export function dismissMyketUpdateBanner(version: string): void {
  try {
    localStorage.setItem(DISMISSED_VERSION_KEY, version);
  } catch {}
}

export async function getCachedAvailableUpdate(): Promise<MyketUpdateInfo | null> {
  try {
    const raw = localStorage.getItem(CACHED_UPDATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MyketUpdateInfo;
    if (!parsed || !parsed.latestVersion) return null;

    const currentVersion = await getInstalledAppVersion();
    if (compareVersions(parsed.latestVersion, currentVersion) > 0) {
      return {
        latestVersion: parsed.latestVersion,
        currentVersion,
        checkedAt: parsed.checkedAt || Date.now(),
      };
    }

    // Installed version already matches or exceeds cached version
    localStorage.removeItem(CACHED_UPDATE_KEY);
    return null;
  } catch {
    return null;
  }
}

function fetchMyketVersionViaNativeBridge(packageId: string): Promise<string | null> {
  return new Promise((resolve) => {
    const bridge = window.MarinerMyketUpdater;
    if (!bridge || typeof bridge.checkMyketVersionAsync !== 'function') {
      resolve(null);
      return;
    }

    if (typeof bridge.isNetworkAvailable === 'function' && !bridge.isNetworkAvailable()) {
      resolve(null);
      return;
    }

    const cbName = `__marinerMyketUpdateCb_${Date.now()}`;
    let settled = false;

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        delete window[cbName];
      } catch {}
      resolve(null);
    }, 6500);

    window[cbName] = (res: { ok?: boolean; latestVersion?: string }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try {
        delete window[cbName];
      } catch {}
      if (res && res.ok && typeof res.latestVersion === 'string' && res.latestVersion.trim()) {
        resolve(res.latestVersion.trim());
      } else {
        resolve(null);
      }
    };

    try {
      bridge.checkMyketVersionAsync(packageId, cbName);
    } catch {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        try {
          delete window[cbName];
        } catch {}
        resolve(null);
      }
    }
  });
}

async function fetchMyketVersionViaWebApi(): Promise<string | null> {
  try {
    if (typeof window === 'undefined') return null;
    const origin = window.location.origin || '';
    if (origin.startsWith('capacitor:') || origin.startsWith('file:')) {
      return null;
    }
    const res = await fetch('/api/app/myket-update', {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.ok && typeof data.latestVersion === 'string' && data.latestVersion.trim()) {
      return data.latestVersion.trim();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Checks Myket website in the background AT MOST ONCE PER DAY.
 * If offline or request fails, records today's date immediately so it NEVER retries
 * or enters a network search loop; it will simply try again tomorrow.
 */
export async function checkMyketUpdateOncePerDay(): Promise<MyketUpdateInfo | null> {
  const todayKey = getLocalDayKey();
  try {
    const lastCheckDay = localStorage.getItem(LAST_CHECK_DATE_KEY);
    if (lastCheckDay === todayKey) {
      return await getCachedAvailableUpdate();
    }
  } catch {}

  // Stamp today's check BEFORE making any network call so offline/error never loops today
  try {
    localStorage.setItem(LAST_CHECK_DATE_KEY, todayKey);
  } catch {}

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return await getCachedAvailableUpdate();
  }

  let latestVersion: string | null = null;
  if (typeof window !== 'undefined' && window.MarinerMyketUpdater) {
    if (
      typeof window.MarinerMyketUpdater.isNetworkAvailable === 'function' &&
      !window.MarinerMyketUpdater.isNetworkAvailable()
    ) {
      return await getCachedAvailableUpdate();
    }
    latestVersion = await fetchMyketVersionViaNativeBridge(MYKET_APP_PACKAGE_ID);
  } else {
    latestVersion = await fetchMyketVersionViaWebApi();
  }

  if (!latestVersion) {
    return await getCachedAvailableUpdate();
  }

  const currentVersion = await getInstalledAppVersion();
  if (compareVersions(latestVersion, currentVersion) > 0) {
    const info: MyketUpdateInfo = {
      latestVersion,
      currentVersion,
      checkedAt: Date.now(),
    };
    try {
      localStorage.setItem(CACHED_UPDATE_KEY, JSON.stringify(info));
    } catch {}
    return info;
  }

  try {
    localStorage.removeItem(CACHED_UPDATE_KEY);
  } catch {}
  return null;
}
