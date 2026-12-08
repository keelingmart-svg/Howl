import {detectNativeRuntime} from './serverEndpoint';

export interface NotificationPrefs {
  enabled: boolean;
  sound: boolean;
  inAppBanners: boolean;
}

export type NotificationPermissionState = 'granted' | 'prompt' | 'denied' | 'unsupported';

export type ChannelMuteValue = number | 'forever';
export type MutedChannelsMap = Record<string, ChannelMuteValue>;

export const MUTE_ONE_HOUR_MS = 60 * 60 * 1000;

const PREFS_STORAGE_KEY = 'howl_notification_prefs_v1';
const MUTED_CHANNELS_STORAGE_KEY = 'howl_muted_channels_v1';

const DEFAULT_PREFS: NotificationPrefs = {
  enabled: true,
  sound: true,
  inAppBanners: true,
};

export function getNotificationPrefs(): NotificationPrefs {
  if (typeof window === 'undefined') return {...DEFAULT_PREFS};
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return {...DEFAULT_PREFS};
    const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_PREFS.enabled,
      sound: typeof parsed.sound === 'boolean' ? parsed.sound : DEFAULT_PREFS.sound,
      inAppBanners:
        typeof parsed.inAppBanners === 'boolean'
          ? parsed.inAppBanners
          : DEFAULT_PREFS.inAppBanners,
    };
  } catch {
    return {...DEFAULT_PREFS};
  }
}

export function saveNotificationPrefs(next: NotificationPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage failures
  }
}

export function pruneExpiredMutes(
  raw: MutedChannelsMap,
  now: number = Date.now(),
): MutedChannelsMap {
  const clean: MutedChannelsMap = {};
  for (const [channelId, value] of Object.entries(raw)) {
    if (!channelId) continue;
    if (value === 'forever') {
      clean[channelId] = 'forever';
    } else if (typeof value === 'number' && Number.isFinite(value) && value > now) {
      clean[channelId] = value;
    }
  }
  return clean;
}

export function syncMutedChannelsToAndroid(map: MutedChannelsMap): void {
  if (typeof window === 'undefined') return;
  try {
    if (typeof window.HowlAndroid?.syncMutedChannels === 'function') {
      const encoded: Record<string, number> = {};
      const now = Date.now();
      for (const [channelId, value] of Object.entries(map)) {
        if (!channelId) continue;
        if (value === 'forever') {
          encoded[channelId] = -1;
        } else if (typeof value === 'number' && Number.isFinite(value) && value > now) {
          encoded[channelId] = Math.floor(value);
        }
      }
      window.HowlAndroid.syncMutedChannels(JSON.stringify(encoded));
    }
  } catch {
    // Ignore native bridge sync failures
  }
}

export function getMutedChannels(now: number = Date.now()): MutedChannelsMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(MUTED_CHANNELS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const normalized: MutedChannelsMap = {};
    for (const [chId, val] of Object.entries(parsed)) {
      if (val === 'forever' || val === -1) {
        normalized[chId] = 'forever';
      } else if (typeof val === 'number' && Number.isFinite(val) && val > now) {
        normalized[chId] = val;
      }
    }
    return normalized;
  } catch {
    return {};
  }
}

export function saveMutedChannels(next: MutedChannelsMap): MutedChannelsMap {
  const clean = pruneExpiredMutes(next);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(MUTED_CHANNELS_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore storage failures
    }
    syncMutedChannelsToAndroid(clean);
  }
  return clean;
}

export function isChannelMuted(
  channelId: string,
  map?: MutedChannelsMap,
  now: number = Date.now(),
): boolean {
  if (!channelId) return false;
  const source = map ?? getMutedChannels(now);
  const entry = source[channelId];
  if (entry === 'forever') return true;
  return typeof entry === 'number' && Number.isFinite(entry) && entry > now;
}

export function getChannelMuteStatus(
  channelId: string,
  map?: MutedChannelsMap,
  now: number = Date.now(),
): {muted: boolean; until: ChannelMuteValue | null; label: string} {
  if (!channelId) return {muted: false, until: null, label: ''};
  const source = map ?? getMutedChannels(now);
  const entry = source[channelId];
  if (entry === 'forever') {
    return {muted: true, until: 'forever', label: 'Muted'};
  }
  if (typeof entry === 'number' && Number.isFinite(entry) && entry > now) {
    const remainingMin = Math.max(1, Math.ceil((entry - now) / 60_000));
    return {
      muted: true,
      until: entry,
      label: remainingMin >= 60 ? 'Muted · 1h left' : `Muted · ${remainingMin}m left`,
    };
  }
  return {muted: false, until: null, label: ''};
}

export function cancelAndroidChannelNotifications(channelId: string): void {
  if (typeof window === 'undefined' || !channelId) return;
  try {
    window.HowlAndroid?.cancelChannelNotifications?.(channelId);
  } catch {
    // Ignore native cancel errors
  }
}

export function getNotificationPermissionState(): NotificationPermissionState {
  if (typeof window === 'undefined') return 'unsupported';
  const {isNativeAndroid, isDesktopApp} = detectNativeRuntime();

  if (isNativeAndroid) {
    try {
      const status = window.HowlAndroid?.getNotificationStatus?.();
      if (status === 'granted' || status === 'denied' || status === 'prompt') {
        return status;
      }
      // Older APK build without the native bridge falls back to in-app alerts
      return 'unsupported';
    } catch {
      return 'unsupported';
    }
  }

  if (isDesktopApp) {
    return window.howlDesktop?.notify ? 'granted' : 'unsupported';
  }

  if (!('Notification' in window)) {
    return 'unsupported';
  }

  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  return 'prompt';
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (typeof window === 'undefined') return 'unsupported';
  const {isNativeAndroid, isDesktopApp} = detectNativeRuntime();

  if (isNativeAndroid) {
    try {
      window.HowlAndroid?.requestNotificationPermission?.();
      // Android permission dialog is asynchronous; caller can re-check on focus/resume
      return getNotificationPermissionState();
    } catch {
      return 'unsupported';
    }
  }

  if (isDesktopApp) {
    return window.howlDesktop?.notify ? 'granted' : 'unsupported';
  }

  if (!('Notification' in window)) {
    return 'unsupported';
  }

  try {
    const result = await Notification.requestPermission();
    if (result === 'granted') return 'granted';
    if (result === 'denied') return 'denied';
    return 'prompt';
  } catch {
    return 'denied';
  }
}

let sharedAudioCtx: AudioContext | null = null;

export function playNotificationChime(): void {
  if (typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
  if (!AudioCtx) return;

  try {
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume();
    }
    const ctx = sharedAudioCtx;
    const now = ctx.currentTime;

    // Gentle two-note warm bell chime (E5 -> A5)
    const notes = [
      {freq: 659.25, start: 0, duration: 0.14},
      {freq: 880.0, start: 0.11, duration: 0.22},
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.start);

      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.08, now + note.start + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.duration + 0.02);
    }
  } catch {
    // Audio playback may be blocked until first user gesture
  }
}

function sanitizeAlertText(raw: string, maxLen: number): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export async function dispatchSystemNotification(options: {
  title: string;
  body: string;
  channelId: string;
  sound: boolean;
  forceWeb?: boolean;
  onWebClick?: (channelId: string) => void;
}): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  const title = sanitizeAlertText(options.title, 80) || 'Howl';
  const body = sanitizeAlertText(options.body, 180) || 'New family message';
  const {isNativeAndroid, isDesktopApp} = detectNativeRuntime();

  // 1. Standalone Android APK native notification bridge
  if (isNativeAndroid && (window.HowlAndroid?.notifyWithSound || window.HowlAndroid?.notify)) {
    try {
      if (typeof window.HowlAndroid?.notifyWithSound === 'function') {
        window.HowlAndroid.notifyWithSound(title, body, options.channelId, Boolean(options.sound));
      } else {
        window.HowlAndroid?.notify?.(title, body, options.channelId);
      }
      return true;
    } catch {
      return false;
    }
  }

  // 2. Standalone Windows 11 Electron native toast notification
  if (isDesktopApp && window.howlDesktop?.notify) {
    try {
      return await window.howlDesktop.notify({
        title,
        body,
        channelId: options.channelId,
        silent: !options.sound,
      });
    } catch {
      return false;
    }
  }

  // 3. Browser / PWA Web Notification API (when hidden or explicitly testing)
  if ('Notification' in window && Notification.permission === 'granted') {
    if (options.forceWeb || document.hidden || !document.hasFocus()) {
      try {
        const n = new Notification(title, {
          body,
          tag: `howl-${options.channelId}`,
          icon: '/pwa-192x192.png',
          silent: !options.sound,
        });
        n.onclick = () => {
          window.focus();
          options.onWebClick?.(options.channelId);
          n.close();
        };
        return true;
      } catch {
        return false;
      }
    }
  }

  return false;
}

let activeWebCallNotification: Notification | null = null;

export function cancelIncomingCallNotification(): void {
  if (typeof window === 'undefined') return;
  try {
    window.HowlAndroid?.cancelCallNotification?.();
  } catch {
    // Ignore native cancel errors
  }
  if (activeWebCallNotification) {
    try {
      activeWebCallNotification.close();
    } catch {
      // Ignore close errors
    }
    activeWebCallNotification = null;
  }
}

export function setNativeCallWakeLock(active: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.HowlAndroid?.setCallWakeLock?.(active);
  } catch {
    // Ignore wake-lock errors on unsupported runtimes
  }
}

export function canAndroidDrawOverlays(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (typeof window.HowlAndroid?.canDrawOverlays === 'function') {
      return Boolean(window.HowlAndroid.canDrawOverlays());
    }
  } catch {
    // Ignore native bridge errors
  }
  return false;
}

export function requestAndroidOverlayPermission(): void {
  if (typeof window === 'undefined') return;
  try {
    window.HowlAndroid?.requestOverlayPermission?.();
  } catch {
    // Ignore native bridge errors
  }
}

export function isAndroidAppVisibleToUser(): boolean {
  if (typeof window === 'undefined') return false;
  const {isNativeAndroid} = detectNativeRuntime();
  if (isNativeAndroid) {
    try {
      if (typeof window.HowlAndroid?.isAppVisibleToUser === 'function') {
        return Boolean(window.HowlAndroid.isAppVisibleToUser());
      }
    } catch {
      // Fall through to document visibility
    }
  }
  return !document.hidden && document.hasFocus();
}

export function canAndroidUseFullScreenIntent(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    if (typeof window.HowlAndroid?.canUseFullScreenIntent === 'function') {
      return Boolean(window.HowlAndroid.canUseFullScreenIntent());
    }
  } catch {
    // Ignore native bridge errors
  }
  return true;
}

export function requestAndroidFullScreenIntentPermission(): void {
  if (typeof window === 'undefined') return;
  try {
    window.HowlAndroid?.requestFullScreenIntentPermission?.();
  } catch {
    // Ignore native bridge errors
  }
}

export function isAndroidBatteryUnrestricted(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    if (typeof window.HowlAndroid?.isIgnoringBatteryOptimizations === 'function') {
      return Boolean(window.HowlAndroid.isIgnoringBatteryOptimizations());
    }
  } catch {
    // Ignore native bridge errors
  }
  return true;
}

export function requestAndroidBatteryUnrestricted(): void {
  if (typeof window === 'undefined') return;
  try {
    window.HowlAndroid?.requestIgnoreBatteryOptimizations?.();
  } catch {
    // Ignore native bridge errors
  }
}

export function openAndroidAppBatterySettings(): void {
  if (typeof window === 'undefined') return;
  try {
    window.HowlAndroid?.openAppBatterySettings?.();
  } catch {
    // Ignore native bridge errors
  }
}

export function setAndroidBackgroundCallService(active: boolean): void {
  if (typeof window === 'undefined') return;
  const {isNativeAndroid} = detectNativeRuntime();
  if (!isNativeAndroid) return;
  try {
    window.HowlAndroid?.setBackgroundCallService?.(active);
  } catch {
    // Ignore native bridge errors
  }
}

export function bringAndroidCallScreenToFront(
  channelId: string,
  mode: 'audio' | 'video' = 'audio',
): boolean {
  if (typeof window === 'undefined') return false;
  const {isNativeAndroid} = detectNativeRuntime();
  if (!isNativeAndroid) return false;
  try {
    if (typeof window.HowlAndroid?.bringToFrontForCall === 'function') {
      return Boolean(window.HowlAndroid.bringToFrontForCall(channelId, mode));
    }
  } catch {
    // Fall back to notification if direct takeover fails
  }
  return false;
}

export async function dispatchIncomingCallNotification(options: {
  title: string;
  body: string;
  channelId: string;
  mode?: 'audio' | 'video';
  onWebClick?: (channelId: string) => void;
}): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  const title = sanitizeAlertText(options.title, 80) || 'Incoming Howl Call';
  const body = sanitizeAlertText(options.body, 180) || 'Tap to answer';
  const mode = options.mode === 'video' ? 'video' : 'audio';
  const {isNativeAndroid, isDesktopApp} = detectNativeRuntime();

  // 1. Standalone Android APK: bring the full-screen calling screen directly on top
  // without posting a simultaneous pop-down banner. Only fall back to a call alert
  // if the app is backgrounded on an unlocked screen and overlay permission wasn't granted.
  if (isNativeAndroid) {
    try {
      const broughtToFront = bringAndroidCallScreenToFront(options.channelId, mode);
      if (broughtToFront) {
        return true;
      }
      if (typeof window.HowlAndroid?.notifyCall === 'function') {
        window.HowlAndroid.notifyCall(title, body, options.channelId, mode);
        return true;
      }
      if (typeof window.HowlAndroid?.notify === 'function') {
        window.HowlAndroid.notify(title, body, options.channelId);
        return true;
      }
    } catch {
      return false;
    }
  }

  // 2. Standalone Windows 11 Electron native toast notification
  if (isDesktopApp && window.howlDesktop?.notify) {
    try {
      return await window.howlDesktop.notify({
        title,
        body,
        channelId: options.channelId,
        silent: false,
      });
    } catch {
      return false;
    }
  }

  // 3. Browser / PWA Web Notification API when minimized or unfocused
  if ('Notification' in window && Notification.permission === 'granted') {
    if (document.hidden || !document.hasFocus()) {
      try {
        if (activeWebCallNotification) {
          try {
            activeWebCallNotification.close();
          } catch {
            // Ignore close error
          }
        }
        const n = new Notification(title, {
          body,
          tag: `howl-call-${options.channelId}`,
          icon: '/pwa-192x192.png',
          requireInteraction: true,
          silent: false,
        });
        activeWebCallNotification = n;
        n.onclick = () => {
          window.focus();
          options.onWebClick?.(options.channelId);
          n.close();
          activeWebCallNotification = null;
        };
        n.onclose = () => {
          if (activeWebCallNotification === n) {
            activeWebCallNotification = null;
          }
        };
        return true;
      } catch {
        return false;
      }
    }
  }

  return false;
}

export async function dispatchMissedCallNotification(options: {
  title: string;
  body: string;
  channelId: string;
  onWebClick?: (channelId: string) => void;
}): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  const title = sanitizeAlertText(options.title, 80) || 'Missed Howl Call';
  const body = sanitizeAlertText(options.body, 180) || 'Tap to open chat';
  const {isNativeAndroid, isDesktopApp} = detectNativeRuntime();

  if (isNativeAndroid) {
    try {
      if (typeof window.HowlAndroid?.notifyMissedCall === 'function') {
        window.HowlAndroid.notifyMissedCall(title, body, options.channelId);
        return true;
      }
      if (typeof window.HowlAndroid?.notify === 'function') {
        window.HowlAndroid.notify(title, body, options.channelId);
        return true;
      }
    } catch {
      return false;
    }
  }

  if (isDesktopApp && window.howlDesktop?.notify) {
    try {
      return await window.howlDesktop.notify({
        title,
        body,
        channelId: options.channelId,
        silent: false,
      });
    } catch {
      return false;
    }
  }

  if ('Notification' in window && Notification.permission === 'granted') {
    if (document.hidden || !document.hasFocus()) {
      try {
        const n = new Notification(title, {
          body,
          tag: `howl-missed-${options.channelId}`,
          icon: '/pwa-192x192.png',
        });
        n.onclick = () => {
          window.focus();
          options.onWebClick?.(options.channelId);
          n.close();
        };
        return true;
      } catch {
        return false;
      }
    }
  }

  return false;
}
