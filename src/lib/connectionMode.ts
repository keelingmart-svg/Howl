import {detectNativeRuntime} from './serverEndpoint';

export type ConnectionMode = 'cloud' | 'home-server';

const CONNECTION_MODE_KEY = 'howl_connection_mode';

export function getDefaultConnectionMode(): ConnectionMode {
  const {isDesktopApp, isNativeAndroid} = detectNativeRuntime();
  if (isDesktopApp || isNativeAndroid) {
    return 'home-server';
  }
  return 'cloud';
}

export function getConnectionMode(): ConnectionMode {
  if (typeof window === 'undefined') return 'cloud';
  try {
    const saved = localStorage.getItem(CONNECTION_MODE_KEY);
    if (saved === 'cloud' || saved === 'home-server') {
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return getDefaultConnectionMode();
}

export function setConnectionMode(mode: ConnectionMode): ConnectionMode {
  try {
    localStorage.setItem(CONNECTION_MODE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
  return mode;
}
