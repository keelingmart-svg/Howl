import type {
  AppStateResponse,
  AuthStatusResponse,
  AuthSuccessResponse,
  AvatarTone,
  Channel,
  ChatMessage,
  GalleryItem,
  SelfDestructSeconds,
  StorageStats,
} from '../shared/types';
import {normalizeServerBaseUrl, resolveServerUrl} from './serverEndpoint';

export const AVATAR_STYLES: Record<AvatarTone, {bg: string; text: string; label: string}> = {
  pine: {bg: 'bg-[#2D5A47]', text: 'text-[#FAF8F5]', label: 'Forest Pine'},
  ochre: {bg: 'bg-[#B4691E]', text: 'text-[#FAF8F5]', label: 'Warm Honey'},
  plum: {bg: 'bg-[#6B435B]', text: 'text-[#FAF8F5]', label: 'Mulberry'},
  slate: {bg: 'bg-[#465968]', text: 'text-[#FAF8F5]', label: 'Rain Slate'},
  moss: {bg: 'bg-[#5B6D43]', text: 'text-[#FAF8F5]', label: 'Meadow Moss'},
  berry: {bg: 'bg-[#8F423B]', text: 'text-[#FAF8F5]', label: 'Cranberry'},
};

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(resolveServerUrl(url), {...options, headers});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as {error?: string}).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getAuthStatus(): Promise<AuthStatusResponse> {
    return requestJson<AuthStatusResponse>('/api/auth/status');
  },

  setupHousehold(payload: {
    passcode: string;
    memberName: string;
    householdName: string;
    tone: AvatarTone;
  }): Promise<AuthSuccessResponse> {
    return requestJson<AuthSuccessResponse>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  unlockHousehold(payload: {
    passcode: string;
    memberName: string;
    tone: AvatarTone;
  }): Promise<AuthSuccessResponse> {
    return requestJson<AuthSuccessResponse>('/api/auth/unlock', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getState(token: string): Promise<AppStateResponse> {
    return requestJson<AppStateResponse>('/api/state', {}, token);
  },

  getMessages(token: string, channelId: string): Promise<{messages: ChatMessage[]}> {
    return requestJson<{messages: ChatMessage[]}>(
      `/api/channels/${encodeURIComponent(channelId)}/messages`,
      {},
      token,
    );
  },

  sendMessage(
    token: string,
    channelId: string,
    text: string,
    ttlSeconds: SelfDestructSeconds,
  ): Promise<{message: ChatMessage; channel: Channel}> {
    return requestJson<{message: ChatMessage; channel: Channel}>(
      `/api/channels/${encodeURIComponent(channelId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({text, ttlSeconds}),
      },
      token,
    );
  },

  uploadFile(
    token: string,
    channelId: string,
    file: File,
    text: string,
    ttlSeconds: SelfDestructSeconds,
  ): Promise<{message: ChatMessage; channel: Channel}> {
    const form = new FormData();
    form.append('file', file);
    if (text.trim()) form.append('text', text.trim());
    form.append('ttlSeconds', String(ttlSeconds));
    return requestJson<{message: ChatMessage; channel: Channel}>(
      `/api/channels/${encodeURIComponent(channelId)}/upload`,
      {
        method: 'POST',
        body: form,
      },
      token,
    );
  },

  deleteMessage(token: string, messageId: string): Promise<{deleted: boolean}> {
    return requestJson<{deleted: boolean}>(
      `/api/messages/${encodeURIComponent(messageId)}`,
      {method: 'DELETE'},
      token,
    );
  },

  createRoom(
    token: string,
    payload: {name: string; description: string; defaultTtlSeconds: SelfDestructSeconds},
  ): Promise<{channel: Channel}> {
    return requestJson<{channel: Channel}>(
      '/api/channels',
      {
        method: 'POST',
        body: JSON.stringify({type: 'room', ...payload}),
      },
      token,
    );
  },

  openDirectMessage(token: string, targetMemberId: string): Promise<{channel: Channel}> {
    return requestJson<{channel: Channel}>(
      '/api/channels',
      {
        method: 'POST',
        body: JSON.stringify({type: 'dm', targetMemberId}),
      },
      token,
    );
  },

  updateChannel(
    token: string,
    channelId: string,
    payload: {defaultTtlSeconds?: SelfDestructSeconds; description?: string},
  ): Promise<{channel: Channel}> {
    return requestJson<{channel: Channel}>(
      `/api/channels/${encodeURIComponent(channelId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  deleteChannel(token: string, channelId: string): Promise<{deleted: boolean}> {
    return requestJson<{deleted: boolean}>(
      `/api/channels/${encodeURIComponent(channelId)}`,
      {method: 'DELETE'},
      token,
    );
  },

  getGallery(token: string): Promise<{items: GalleryItem[]}> {
    return requestJson<{items: GalleryItem[]}>('/api/gallery', {}, token);
  },

  getStorage(token: string): Promise<{storage: StorageStats}> {
    return requestJson<{storage: StorageStats}>('/api/storage', {}, token);
  },

  runCleanup(
    token: string,
    payload:
      | {action: 'purge_expired'}
      | {action: 'older_than_days'; days: 1 | 7 | 30}
      | {action: 'clear_room_media'; channelId: string},
  ): Promise<{removedCount: number; freedBytes: number; storage: StorageStats}> {
    return requestJson<{removedCount: number; freedBytes: number; storage: StorageStats}>(
      '/api/storage/cleanup',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  async fetchWindowsScript(token: string, format: 'ps1' | 'bat'): Promise<string> {
    const res = await fetch(resolveServerUrl(`/api/install/windows-script?format=${format}`), {
      headers: {Authorization: `Bearer ${token}`},
    });
    if (!res.ok) {
      throw new Error('Could not generate Windows 11 launcher script.');
    }
    return res.text();
  },

  async fetchBuildScript(token: string, target: 'windows-exe' | 'android-apk'): Promise<string> {
    const res = await fetch(resolveServerUrl(`/api/install/build-script?target=${target}`), {
      headers: {Authorization: `Bearer ${token}`},
    });
    if (!res.ok) {
      throw new Error('Could not download standalone build script.');
    }
    return res.text();
  },

  async testServerConnection(rawUrl: string): Promise<{
    normalizedUrl: string;
    status: AuthStatusResponse;
  }> {
    const normalizedUrl = normalizeServerBaseUrl(rawUrl);
    if (!normalizedUrl) {
      throw new Error('Enter a valid address like http://192.168.1.42:3000');
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6500);
    try {
      const res = await fetch(`${normalizedUrl}/api/auth/status`, {
        signal: controller.signal,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || typeof (data as AuthStatusResponse).householdName !== 'string') {
        throw new Error('No Howl home server responded at that address.');
      }
      return {normalizedUrl, status: data as AuthStatusResponse};
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Connection timed out. Check Wi-Fi and your Windows 11 firewall.');
      }
      throw err instanceof Error ? err : new Error('Could not reach Howl server at that address.');
    } finally {
      window.clearTimeout(timer);
    }
  },
};

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTimeShort(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  }
  return date.toLocaleDateString([], {month: 'short', day: 'numeric'});
}

export function formatCountdown(expiresAt: number, now: number): string {
  const diffSec = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  if (diffSec === 0) return 'Expiring';
  if (diffSec < 60) return `${diffSec}s`;
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return `${mins}m ${secs.toString().padStart(2, '0')}s`;
  }
  if (diffSec < 86400) {
    const hrs = Math.floor(diffSec / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    return `${hrs}h ${mins}m`;
  }
  const days = Math.ceil(diffSec / 86400);
  return `${days}d`;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}
