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
  notify?: (payload: {
    title: string;
    body: string;
    channelId?: string;
    silent?: boolean;
  }) => Promise<boolean>;
  onNotificationClick?: (callback: (channelId: string) => void) => () => void;
}

export interface AndroidNativeBridge {
  notify: (title: string, body: string, channelId: string) => void;
  notifyWithSound?: (title: string, body: string, channelId: string, sound: boolean) => void;
  cancelChannelNotifications?: (channelId: string) => void;
  syncMutedChannels?: (mutedChannelsJson: string) => void;
  consumePendingMuteActions?: () => string;
  isAppVisibleToUser?: () => boolean;
  notifyCall?: (title: string, body: string, channelId: string, mode?: string) => void;
  cancelCallNotification?: () => void;
  notifyMissedCall?: (title: string, body: string, channelId: string) => void;
  consumePendingCallAction?: () => string;
  setCallWakeLock?: (active: boolean) => void;
  startNativeRingtone?: () => void;
  stopNativeRingtone?: () => void;
  canDrawOverlays?: () => boolean;
  requestOverlayPermission?: () => void;
  canUseFullScreenIntent?: () => boolean;
  requestFullScreenIntentPermission?: () => void;
  isIgnoringBatteryOptimizations?: () => boolean;
  requestIgnoreBatteryOptimizations?: () => void;
  openAppBatterySettings?: () => void;
  setBackgroundCallService?: (active: boolean) => void;
  bringToFrontForCall?: (channelId: string, mode?: string) => boolean;
  requestNotificationPermission: () => void;
  getNotificationStatus: () => string;
  consumePendingChannel: () => string;
  getMicrophoneStatus?: () => string;
  requestMicrophonePermission?: () => void;
  saveFileFromBase64?: (fileName: string, mimeType: string, base64Data: string) => boolean;
  saveFileFromUrl?: (fileName: string, mimeType: string, url: string) => boolean;
  httpRequestAsync?: (
    requestId: string,
    method: string,
    url: string,
    headersJson: string,
    bodyText: string,
    timeoutMs: number,
  ) => void;
  uploadMultipartAsync?: (
    requestId: string,
    url: string,
    authHeader: string,
    fileName: string,
    mimeType: string,
    base64Data: string,
    textField: string,
    ttlSeconds: string,
    replyToId: string,
    timeoutMs: number,
  ) => void;
  discoverServersAsync?: (requestId: string, timeoutMs: number) => void;
}

declare global {
  interface Window {
    howlDesktop?: DesktopHostBridge;
    HowlAndroid?: AndroidNativeBridge;
    __howlNativeHttpResolve?: (requestId: string, rawJson: string) => void;
    __howlDiscoveryResolve?: (requestId: string, rawJson: string) => void;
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
  if (/^(https?|data|blob):/i.test(pathOrUrl)) return pathOrUrl;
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
