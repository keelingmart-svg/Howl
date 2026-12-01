import {detectNativeRuntime} from './serverEndpoint';

export interface NotificationPrefs {
  enabled: boolean;
  sound: boolean;
  inAppBanners: boolean;
}

export type NotificationPermissionState = 'granted' | 'prompt' | 'denied' | 'unsupported';

const PREFS_STORAGE_KEY = 'howl_notification_prefs_v1';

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
  if (isNativeAndroid && window.HowlAndroid?.notify) {
    try {
      window.HowlAndroid.notify(title, body, options.channelId);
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
