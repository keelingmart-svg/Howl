import {useEffect, useState} from 'react';
import {detectNativeRuntime} from '../lib/serverEndpoint';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{outcome: 'accepted' | 'dismissed'; platform: string}>;
}

declare global {
  interface Window {
    __howlDeferredPrompt?: BeforeInstallPromptEvent | null;
    __howlAppInstalled?: boolean;
  }
}

export type DevicePlatform = 'android' | 'windows' | 'ios' | 'other';

function detectInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function detectCloudOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('192.168.') ||
    host.startsWith('10.') ||
    host.endsWith('.local')
  ) {
    return false;
  }
  if (host.startsWith('172.')) {
    const second = Number(host.split('.')[1]);
    if (second >= 16 && second <= 31) return false;
  }
  return true;
}

function detectPlatform(): DevicePlatform {
  if (typeof window === 'undefined') return 'other';
  const runtime = detectNativeRuntime();
  const ua = window.navigator.userAgent.toLowerCase();
  if (/android/.test(ua) || runtime.isNativeAndroid) return 'android';
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/windows/.test(ua) || runtime.isDesktopApp) return 'windows';
  return 'other';
}

function detectStandaloneInstalled(): boolean {
  if (typeof window === 'undefined') return false;
  const runtime = detectNativeRuntime();
  if (runtime.isStandaloneNative || window.__howlAppInstalled) return true;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as {standalone?: boolean}).standalone === true
  );
}

// Module-level singleton store so the captured install prompt is NEVER lost
// during initial auth boot or when transitioning from UnlockScreen -> App.
let globalDeferredPrompt: BeforeInstallPromptEvent | null =
  typeof window !== 'undefined' ? window.__howlDeferredPrompt ?? null : null;
let globalInstalled: boolean = detectStandaloneInstalled();
let globalListenersAttached = false;
const subscribers = new Set<() => void>();

function notifySubscribers() {
  for (const fn of subscribers) {
    fn();
  }
}

function ensureGlobalListeners() {
  if (globalListenersAttached || typeof window === 'undefined') return;
  globalListenersAttached = true;

  if (window.__howlDeferredPrompt && !globalDeferredPrompt) {
    globalDeferredPrompt = window.__howlDeferredPrompt;
  }
  if (window.__howlAppInstalled) {
    globalInstalled = true;
    globalDeferredPrompt = null;
  }

  const syncFromWindow = () => {
    if (window.__howlDeferredPrompt) {
      globalDeferredPrompt = window.__howlDeferredPrompt;
    }
    notifySubscribers();
  };

  const handleBeforeInstallPrompt = (e: Event) => {
    e.preventDefault();
    const evt = e as BeforeInstallPromptEvent;
    globalDeferredPrompt = evt;
    window.__howlDeferredPrompt = evt;
    notifySubscribers();
  };

  const handleAppInstalled = () => {
    globalInstalled = true;
    globalDeferredPrompt = null;
    window.__howlDeferredPrompt = null;
    window.__howlAppInstalled = true;
    notifySubscribers();
  };

  window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  window.addEventListener('howl:install-prompt-ready', syncFromWindow);
  window.addEventListener('appinstalled', handleAppInstalled);
  window.addEventListener('howl:app-installed', handleAppInstalled);
}

export function usePWAInstall() {
  ensureGlobalListeners();

  const [, forceUpdate] = useState(0);
  const [nativeRuntime] = useState(detectNativeRuntime);
  const [platform] = useState<DevicePlatform>(detectPlatform);
  const [isInIframe] = useState<boolean>(detectInIframe);
  const [isSecureContext] = useState<boolean>(() =>
    typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true,
  );
  const [isCloudOrigin] = useState<boolean>(detectCloudOrigin);
  const [currentOrigin] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.origin : '',
  );

  useEffect(() => {
    ensureGlobalListeners();
    const onChange = () => forceUpdate((n) => n + 1);
    subscribers.add(onChange);

    // Pick up any prompt captured between render and effect mount
    if (typeof window !== 'undefined' && window.__howlDeferredPrompt && !globalDeferredPrompt) {
      globalDeferredPrompt = window.__howlDeferredPrompt;
      onChange();
    }

    return () => {
      subscribers.delete(onChange);
    };
  }, []);

  const install = async (): Promise<boolean> => {
    const promptEvent =
      globalDeferredPrompt ||
      (typeof window !== 'undefined' ? window.__howlDeferredPrompt ?? null : null);
    if (!promptEvent) return false;

    try {
      await promptEvent.prompt();
      const {outcome} = await promptEvent.userChoice;
      // Chrome only allows calling prompt() once per event; clear it after use
      globalDeferredPrompt = null;
      if (typeof window !== 'undefined') {
        window.__howlDeferredPrompt = null;
      }
      if (outcome === 'accepted') {
        globalInstalled = true;
        if (typeof window !== 'undefined') {
          window.__howlAppInstalled = true;
        }
        notifySubscribers();
        return true;
      }
      notifySubscribers();
      return false;
    } catch {
      globalDeferredPrompt = null;
      if (typeof window !== 'undefined') {
        window.__howlDeferredPrompt = null;
      }
      notifySubscribers();
      return false;
    }
  };

  return {
    isInstallable: Boolean(globalDeferredPrompt),
    isInstalled: globalInstalled || nativeRuntime.isStandaloneNative,
    isNativeAndroid: nativeRuntime.isNativeAndroid,
    isDesktopApp: nativeRuntime.isDesktopApp,
    isStandaloneNative: nativeRuntime.isStandaloneNative,
    isInIframe,
    isSecureContext,
    isCloudOrigin,
    currentOrigin,
    platform,
    isIOS: platform === 'ios',
    isAndroid: platform === 'android',
    isWindows: platform === 'windows',
    install,
  };
}
