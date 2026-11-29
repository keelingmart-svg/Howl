const SERVER_BASE_URL_KEY = 'howl_server_base_url';

export interface NativeRuntimeInfo {
  isNativeAndroid: boolean;
  isDesktopApp: boolean;
  isStandaloneNative: boolean;
}

export interface DesktopHostBridge {
  isElectron: boolean;
  platform: string;
  getHostInfo: () => Promise<{
    protocol: 'http' | 'https';
    port: number;
    localUrls: string[];
    dataDir: string;
  }>;
  openDataFolder: () => Promise<string>;
}

declare global {
  interface Window {
    howlDesktop?: DesktopHostBridge;
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  }
}

export function detectNativeRuntime(): NativeRuntimeInfo {
  if (typeof window === 'undefined') {
    return {isNativeAndroid: false, isDesktopApp: false, isStandaloneNative: false};
  }
  const isNativeAndroid = Boolean(window.Capacitor?.isNativePlatform?.());
  const isDesktopApp = Boolean(window.howlDesktop?.isElectron);
  return {
    isNativeAndroid,
    isDesktopApp,
    isStandaloneNative: isNativeAndroid || isDesktopApp,
  };
}

export function normalizeServerBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getServerBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const saved = localStorage.getItem(SERVER_BASE_URL_KEY) || '';
    if (!saved) return '';
    return normalizeServerBaseUrl(saved) || '';
  } catch {
    return '';
  }
}

export function setServerBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    try {
      localStorage.removeItem(SERVER_BASE_URL_KEY);
    } catch {
      // Ignore storage failures
    }
    return '';
  }
  const normalized = normalizeServerBaseUrl(trimmed);
  if (!normalized) {
    throw new Error('Enter a valid home server address like http://192.168.1.42:3000');
  }
  try {
    localStorage.setItem(SERVER_BASE_URL_KEY, normalized);
  } catch {
    // Ignore storage failures
  }
  return normalized;
}

export function resolveServerUrl(pathOrUrl: string): string {
  if (!pathOrUrl) return pathOrUrl;
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const base = getServerBaseUrl();
  if (!base) return pathOrUrl;
  const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${base}${normalizedPath}`;
}

export function resolveWsUrl(): string {
  const base = getServerBaseUrl();
  if (base) {
    const parsed = new URL(base);
    const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProtocol}//${parsed.host}/ws`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}
