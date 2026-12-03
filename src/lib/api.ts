import type {
  AppStateResponse,
  AuthStatusResponse,
  AuthSuccessResponse,
  AvatarTone,
  Channel,
  ChatMessage,
  DiscoveredServer,
  GalleryItem,
  InstallerPackageKind,
  Member,
  SearchMessageHit,
  SelfDestructSeconds,
  StandaloneInstallersInfo,
  StorageStats,
  UploadProgressInfo,
} from '../shared/types';
import {normalizeServerBaseUrl, resolveServerUrl} from './serverEndpoint';

const HOME_CHUNK_THRESHOLD_BYTES = 8 * 1024 * 1024; // Use 4 MB chunked transfer above 8 MB
const HOME_CHUNK_SIZE_BYTES = 4 * 1024 * 1024;
const HOME_MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

export const AVATAR_STYLES: Record<AvatarTone, {bg: string; text: string; label: string}> = {
  pine: {bg: 'bg-[#2D5A47]', text: 'text-[#FAF8F5]', label: 'Forest Pine'},
  ochre: {bg: 'bg-[#B4691E]', text: 'text-[#FAF8F5]', label: 'Warm Honey'},
  plum: {bg: 'bg-[#6B435B]', text: 'text-[#FAF8F5]', label: 'Mulberry'},
  slate: {bg: 'bg-[#465968]', text: 'text-[#FAF8F5]', label: 'Rain Slate'},
  moss: {bg: 'bg-[#5B6D43]', text: 'text-[#FAF8F5]', label: 'Meadow Moss'},
  berry: {bg: 'bg-[#8F423B]', text: 'text-[#FAF8F5]', label: 'Cranberry'},
};

interface NativeHttpResponse {
  ok: boolean;
  status: number;
  contentType: string;
  text: string;
  error?: string;
}

let nativeReqSeq = 0;
let preferredAndroidTransport: 'native' | 'fetch' = 'native';
const pendingNativeRequests = new Map<
  string,
  {resolve: (res: NativeHttpResponse) => void; timer: number}
>();

function ensureNativeHttpResolver(): void {
  if (typeof window === 'undefined') return;
  if (!window.__howlNativeHttpResolve) {
    window.__howlNativeHttpResolve = (requestId: string, rawJson: string) => {
      const pending = pendingNativeRequests.get(requestId);
      if (!pending) return;
      pendingNativeRequests.delete(requestId);
      window.clearTimeout(pending.timer);
      try {
        const parsed = JSON.parse(rawJson) as NativeHttpResponse;
        pending.resolve({
          ok: Boolean(parsed.ok),
          status: Number(parsed.status) || 0,
          contentType: String(parsed.contentType || ''),
          text: String(parsed.text || ''),
          error: parsed.error ? String(parsed.error) : '',
        });
      } catch {
        pending.resolve({
          ok: false,
          status: 0,
          contentType: '',
          text: '',
          error: 'Invalid response from native Android HTTP bridge.',
        });
      }
    };
  }
}

const pendingDiscoveryRequests = new Map<
  string,
  {resolve: (servers: DiscoveredServer[]) => void; timer: number}
>();

function ensureDiscoveryResolver(): void {
  if (typeof window === 'undefined') return;
  if (!window.__howlDiscoveryResolve) {
    window.__howlDiscoveryResolve = (requestId: string, rawJson: string) => {
      const pending = pendingDiscoveryRequests.get(requestId);
      if (!pending) return;
      pendingDiscoveryRequests.delete(requestId);
      window.clearTimeout(pending.timer);
      try {
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed)) {
          pending.resolve(
            parsed
              .filter(
                (item): item is DiscoveredServer =>
                  Boolean(item && typeof item.url === 'string' && typeof item.householdName === 'string'),
              )
              .map((item) => ({
                url: item.url,
                householdName: item.householdName,
                protocol: item.protocol === 'https' ? 'https' : 'http',
                port: Number(item.port) || 3000,
                discoveredVia: item.discoveredVia === 'subnet' ? 'subnet' : 'udp',
              })),
          );
          return;
        }
      } catch {
        // Fall through
      }
      pending.resolve([]);
    };
  }
}

function shouldUseNativeAndroidHttp(resolvedUrl: string): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.HowlAndroid?.httpRequestAsync === 'function' &&
    /^https?:\/\//i.test(resolvedUrl)
  );
}

function formatNativeHttpError(rawError: string, targetUrl: string): string {
  const clean = (rawError || '').trim();
  const shortDetail = clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
  const lower = clean.toLowerCase();
  if (lower.includes('econnrefused') || lower.includes('connectexception')) {
    return `Connection refused by ${targetUrl}. Make sure Howl is open on your Windows 11 PC.`;
  }
  if (lower.includes('native bridge did not respond')) {
    return `Android app bridge timed out reaching ${targetUrl}. Try reinstalling the latest APK and restarting the app.`;
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return `Connection timed out reaching ${targetUrl}. Confirm both devices are on the same Wi-Fi, pause any phone VPN, and check Windows Firewall port 3000.${shortDetail ? ` (${shortDetail})` : ''}`;
  }
  if (
    lower.includes('ehostunreach') ||
    lower.includes('enetunreach') ||
    lower.includes('noroutetohost')
  ) {
    return `Could not reach ${targetUrl} on this Wi-Fi network. Double-check your PC’s IP address and Wi-Fi.${shortDetail ? ` (${shortDetail})` : ''}`;
  }
  if (lower.includes('unknownhost')) {
    return `Host not found for ${targetUrl}. Check the IP address and try again.`;
  }
  if (lower.includes('ssl') || lower.includes('cert')) {
    return `HTTPS certificate was rejected for ${targetUrl}. Try http:// instead of https://.`;
  }
  if (clean) {
    return `Could not reach Howl Home Server (${shortDetail}). Make sure Howl is running on your Windows 11 PC.`;
  }
  return 'Could not reach your Howl Home Server. Check that your phone and Windows 11 PC are on the same home Wi-Fi and that Howl is running on your PC.';
}

function callNativeHttpRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  bodyText: string,
  timeoutMs = 12000,
): Promise<NativeHttpResponse> {
  ensureNativeHttpResolver();
  const bridge = window.HowlAndroid;
  if (!bridge?.httpRequestAsync) {
    return Promise.resolve({
      ok: false,
      status: 0,
      contentType: '',
      text: '',
      error: 'Native Android HTTP bridge unavailable',
    });
  }

  nativeReqSeq += 1;
  const requestId = `nh_${Date.now()}_${nativeReqSeq}`;

  return new Promise<NativeHttpResponse>((resolve) => {
    const timer = window.setTimeout(() => {
      if (pendingNativeRequests.delete(requestId)) {
        resolve({
          ok: false,
          status: 0,
          contentType: '',
          text: '',
          error: 'Native bridge did not respond in time',
        });
      }
    }, timeoutMs + 3500);

    pendingNativeRequests.set(requestId, {resolve, timer});
    try {
      bridge.httpRequestAsync!(
        requestId,
        method.toUpperCase(),
        url,
        JSON.stringify(headers),
        bodyText,
        timeoutMs,
      );
    } catch (err) {
      pendingNativeRequests.delete(requestId);
      window.clearTimeout(timer);
      resolve({
        ok: false,
        status: 0,
        contentType: '',
        text: '',
        error: err instanceof Error ? err.message : 'Native HTTP bridge error',
      });
    }
  });
}

function blobToBase64Payload(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read file for upload.'));
    reader.readAsDataURL(blob);
  });
}

async function callNativeMultipartUpload(
  url: string,
  authHeader: string,
  form: FormData,
  timeoutMs = 45000,
): Promise<NativeHttpResponse> {
  ensureNativeHttpResolver();
  const bridge = window.HowlAndroid;
  if (!bridge?.uploadMultipartAsync) {
    return {
      ok: false,
      status: 0,
      contentType: '',
      text: '',
      error: 'Native multipart upload unavailable',
    };
  }

  const fileEntry = form.get('file');
  if (!(fileEntry instanceof Blob)) {
    throw new Error('No file selected for upload.');
  }
  const fileName =
    fileEntry instanceof File && fileEntry.name ? fileEntry.name : 'attachment.bin';
  const mimeType = fileEntry.type || 'application/octet-stream';
  const textField = typeof form.get('text') === 'string' ? String(form.get('text')) : '';
  const ttlSeconds =
    typeof form.get('ttlSeconds') === 'string' ? String(form.get('ttlSeconds')) : '';
  const replyToId =
    typeof form.get('replyToId') === 'string' ? String(form.get('replyToId')) : '';
  const base64Data = await blobToBase64Payload(fileEntry);

  nativeReqSeq += 1;
  const requestId = `nu_${Date.now()}_${nativeReqSeq}`;

  return new Promise<NativeHttpResponse>((resolve) => {
    const timer = window.setTimeout(() => {
      if (pendingNativeRequests.delete(requestId)) {
        resolve({
          ok: false,
          status: 0,
          contentType: '',
          text: '',
          error: 'Upload timed out',
        });
      }
    }, timeoutMs + 3000);

    pendingNativeRequests.set(requestId, {resolve, timer});
    try {
      bridge.uploadMultipartAsync!(
        requestId,
        url,
        authHeader,
        fileName,
        mimeType,
        base64Data,
        textField,
        ttlSeconds,
        replyToId,
        timeoutMs,
      );
    } catch (err) {
      pendingNativeRequests.delete(requestId);
      window.clearTimeout(timer);
      resolve({
        ok: false,
        status: 0,
        contentType: '',
        text: '',
        error: err instanceof Error ? err.message : 'Native upload bridge error',
      });
    }
  });
}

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

  const targetUrl = resolveServerUrl(url);
  let ok = false;
  let status = 0;
  let contentType = '';
  let text = '';

  const runNative = async (): Promise<NativeHttpResponse> => {
    if (options.body instanceof FormData && window.HowlAndroid?.uploadMultipartAsync) {
      return callNativeMultipartUpload(
        targetUrl,
        headers.get('Authorization') || '',
        options.body,
      );
    }
    const headerObj: Record<string, string> = {};
    headers.forEach((value, key) => {
      headerObj[key] = value;
    });
    const bodyText = typeof options.body === 'string' ? options.body : '';
    return callNativeHttpRequest(options.method || 'GET', targetUrl, headerObj, bodyText);
  };

  const runFetch = async (): Promise<NativeHttpResponse | null> => {
    try {
      const res = await fetch(targetUrl, {cache: 'no-store', ...options, headers});
      return {
        ok: res.ok,
        status: res.status,
        contentType: res.headers.get('content-type') || '',
        text: await res.text(),
        error: '',
      };
    } catch {
      return null;
    }
  };

  if (shouldUseNativeAndroidHttp(targetUrl)) {
    let resolved: NativeHttpResponse | null = null;
    let nativeErr = '';

    if (preferredAndroidTransport === 'fetch') {
      resolved = await runFetch();
      if (!resolved) {
        const nativeRes = await runNative();
        if (nativeRes.status > 0) {
          preferredAndroidTransport = 'native';
          resolved = nativeRes;
        } else {
          nativeErr = nativeRes.error || '';
        }
      }
    } else {
      const nativeRes = await runNative();
      if (nativeRes.status > 0) {
        resolved = nativeRes;
      } else {
        nativeErr = nativeRes.error || '';
        const fallbackFetch = await runFetch();
        if (fallbackFetch) {
          preferredAndroidTransport = 'fetch';
          resolved = fallbackFetch;
        }
      }
    }

    if (!resolved || resolved.status === 0) {
      throw new Error(formatNativeHttpError(nativeErr, targetUrl));
    }
    ok = resolved.ok;
    status = resolved.status;
    contentType = resolved.contentType;
    text = resolved.text;
  } else {
    const fetchRes = await runFetch();
    if (!fetchRes) {
      throw new Error(
        'Could not reach your Howl Home Server. Check that your phone and Windows 11 PC are on the same home Wi-Fi and that Howl is running on your PC.',
      );
    }
    ok = fetchRes.ok;
    status = fetchRes.status;
    contentType = fetchRes.contentType;
    text = fetchRes.text;
  }

  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!ok) {
    const errMsg =
      data && typeof data === 'object' && typeof (data as {error?: unknown}).error === 'string'
        ? (data as {error: string}).error
        : `Request failed (${status})`;
    throw new Error(errMsg);
  }
  if (!contentType.includes('application/json') || !data || typeof data !== 'object') {
    throw new Error(
      'No Howl home server responded at this address. Enter your Windows 11 PC server address below.',
    );
  }
  return data as T;
}

export const api = {
  async getAuthStatus(): Promise<AuthStatusResponse> {
    const data = await requestJson<AuthStatusResponse>('/api/auth/status');
    if (
      typeof data.householdName !== 'string' ||
      !data.network ||
      !Array.isArray(data.network.localUrls)
    ) {
      throw new Error(
        'No Howl home server responded at this address. Enter your Windows 11 PC server address below.',
      );
    }
    return data;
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

  changePasscode(
    token: string,
    payload: {currentPasscode: string; newPasscode: string; householdName?: string},
  ): Promise<{token: string; householdName: string; signedOutCount: number}> {
    return requestJson<{token: string; householdName: string; signedOutCount: number}>(
      '/api/auth/passcode',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  getState(token: string): Promise<AppStateResponse> {
    return requestJson<AppStateResponse>('/api/state', {}, token);
  },

  updateProfile(
    token: string,
    payload: {name: string; tone: AvatarTone},
  ): Promise<{member: Member; members: Member[]; channels: Channel[]}> {
    return requestJson<{member: Member; members: Member[]; channels: Channel[]}>(
      '/api/members/me',
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
      token,
    );
  },

  removeMember(
    token: string,
    memberId: string,
  ): Promise<{deleted: boolean; memberId: string; removedChannelIds: string[]; members: Member[]}> {
    return requestJson<{
      deleted: boolean;
      memberId: string;
      removedChannelIds: string[];
      members: Member[];
    }>(`/api/members/${encodeURIComponent(memberId)}`, {method: 'DELETE'}, token);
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
    replyToId?: string | null,
  ): Promise<{message: ChatMessage; channel: Channel}> {
    return requestJson<{message: ChatMessage; channel: Channel}>(
      `/api/channels/${encodeURIComponent(channelId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({text, ttlSeconds, ...(replyToId ? {replyToId} : {})}),
      },
      token,
    );
  },

  async uploadFile(
    token: string,
    channelId: string,
    file: File,
    text: string,
    ttlSeconds: SelfDestructSeconds,
    replyToId?: string | null,
    onProgress?: (progress: UploadProgressInfo) => void,
  ): Promise<{message: ChatMessage; channel: Channel}> {
    if (file.size > HOME_MAX_UPLOAD_BYTES) {
      throw new Error('File exceeds the 500 MB home transfer limit.');
    }

    const fileName = file.name || 'attachment';

    // Fast single-shot path for files <= 8 MB
    if (file.size <= HOME_CHUNK_THRESHOLD_BYTES) {
      onProgress?.({
        fileName,
        loadedBytes: 0,
        totalBytes: file.size,
        percent: 10,
        phase: 'uploading',
      });
      const form = new FormData();
      form.append('file', file);
      if (text.trim()) form.append('text', text.trim());
      form.append('ttlSeconds', String(ttlSeconds));
      if (replyToId) form.append('replyToId', replyToId);

      // Use XHR on web/desktop for smooth single-shot progress bar when native bridge isn't needed
      const targetUrl = resolveServerUrl(`/api/channels/${encodeURIComponent(channelId)}/upload`);
      if (!shouldUseNativeAndroidHttp(targetUrl) && typeof XMLHttpRequest !== 'undefined') {
        return new Promise<{message: ChatMessage; channel: Channel}>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('POST', targetUrl, true);
          xhr.setRequestHeader('Authorization', `Bearer ${token}`);
          xhr.upload.onprogress = (ev) => {
            if (ev.lengthComputable && ev.total > 0) {
              const pct = Math.min(98, Math.round((ev.loaded / ev.total) * 98));
              onProgress?.({
                fileName,
                loadedBytes: ev.loaded,
                totalBytes: ev.total,
                percent: pct,
                phase: 'uploading',
              });
            }
          };
          xhr.onload = () => {
            try {
              const parsed = JSON.parse(xhr.responseText || '{}') as {
                message?: ChatMessage;
                channel?: Channel;
                error?: string;
              };
              if (xhr.status >= 200 && xhr.status < 300 && parsed.message && parsed.channel) {
                onProgress?.({
                  fileName,
                  loadedBytes: file.size,
                  totalBytes: file.size,
                  percent: 100,
                  phase: 'finalizing',
                });
                resolve({message: parsed.message, channel: parsed.channel});
              } else {
                reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
              }
            } catch {
              reject(new Error(`Upload failed (${xhr.status})`));
            }
          };
          xhr.onerror = () => reject(new Error('Could not reach your Howl Home Server during upload.'));
          xhr.send(form);
        });
      }

      const res = await requestJson<{message: ChatMessage; channel: Channel}>(
        `/api/channels/${encodeURIComponent(channelId)}/upload`,
        {
          method: 'POST',
          body: form,
        },
        token,
      );
      onProgress?.({
        fileName,
        loadedBytes: file.size,
        totalBytes: file.size,
        percent: 100,
        phase: 'finalizing',
      });
      return res;
    }

    // 4 MB chunked transfer for large files (> 8 MB up to 500 MB)
    const totalChunks = Math.ceil(file.size / HOME_CHUNK_SIZE_BYTES);
    onProgress?.({
      fileName,
      loadedBytes: 0,
      totalBytes: file.size,
      percent: 1,
      phase: 'uploading',
    });

    const initRes = await requestJson<{uploadId: string; chunkSizeBytes: number}>(
      `/api/channels/${encodeURIComponent(channelId)}/upload-init`,
      {
        method: 'POST',
        body: JSON.stringify({
          originalName: fileName,
          mimeType: file.type || 'application/octet-stream',
          totalBytes: file.size,
          totalChunks,
          text: text.trim(),
          ttlSeconds,
          ...(replyToId ? {replyToId} : {}),
        }),
      },
      token,
    );

    const chunkEndpoint = resolveServerUrl(
      `/api/channels/${encodeURIComponent(channelId)}/upload-chunk`,
    );

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const start = chunkIndex * HOME_CHUNK_SIZE_BYTES;
      const end = Math.min(start + HOME_CHUNK_SIZE_BYTES, file.size);
      const blobSlice = file.slice(start, end);

      const chunkForm = new FormData();
      chunkForm.append('uploadId', initRes.uploadId);
      chunkForm.append('chunkIndex', String(chunkIndex));
      chunkForm.append('chunk', blobSlice, `chunk-${chunkIndex}.part`);

      const res = await fetch(chunkEndpoint, {
        method: 'POST',
        headers: {Authorization: `Bearer ${token}`},
        body: chunkForm,
      });

      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {error?: string} | null;
        throw new Error(errJson?.error || `Chunk ${chunkIndex + 1}/${totalChunks} upload failed.`);
      }

      const pct = Math.min(96, Math.max(2, Math.round((end / file.size) * 95)));
      onProgress?.({
        fileName,
        loadedBytes: end,
        totalBytes: file.size,
        percent: pct,
        phase: 'uploading',
      });
    }

    onProgress?.({
      fileName,
      loadedBytes: file.size,
      totalBytes: file.size,
      percent: 98,
      phase: 'finalizing',
    });

    const completeRes = await requestJson<{message: ChatMessage; channel: Channel}>(
      `/api/channels/${encodeURIComponent(channelId)}/upload-complete`,
      {
        method: 'POST',
        body: JSON.stringify({uploadId: initRes.uploadId}),
      },
      token,
    );

    onProgress?.({
      fileName,
      loadedBytes: file.size,
      totalBytes: file.size,
      percent: 100,
      phase: 'finalizing',
    });

    return completeRes;
  },

  editMessage(
    token: string,
    messageId: string,
    text: string,
  ): Promise<{message: ChatMessage; channel: Channel}> {
    return requestJson<{message: ChatMessage; channel: Channel}>(
      `/api/messages/${encodeURIComponent(messageId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({text}),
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

  toggleReaction(
    token: string,
    messageId: string,
    emoji: string,
  ): Promise<{message: ChatMessage; channel: Channel}> {
    return requestJson<{message: ChatMessage; channel: Channel}>(
      `/api/messages/${encodeURIComponent(messageId)}/reactions`,
      {
        method: 'POST',
        body: JSON.stringify({emoji}),
      },
      token,
    );
  },

  searchMessages(
    token: string,
    q: string,
    channelId?: string | null,
  ): Promise<{results: SearchMessageHit[]}> {
    const params = new URLSearchParams({q: q.trim()});
    if (channelId) params.set('channelId', channelId);
    return requestJson<{results: SearchMessageHit[]}>(
      `/api/messages/search?${params.toString()}`,
      {},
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
    payload: {
      defaultTtlSeconds?: SelfDestructSeconds;
      description?: string;
      pinnedNoteText?: string | null;
    },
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

  getVaultBackupTicket(token: string): Promise<{downloadPath: string}> {
    return requestJson<{downloadPath: string}>(
      '/api/vault/backup-ticket',
      {method: 'POST'},
      token,
    );
  },

  restoreVaultBackup(
    token: string,
    file: File,
  ): Promise<{
    restored: boolean;
    token: string;
    member: Member | null;
    householdName: string;
    messageCount: number;
    fileCount: number;
  }> {
    const form = new FormData();
    form.append('file', file);
    return requestJson<{
      restored: boolean;
      token: string;
      member: Member | null;
      householdName: string;
      messageCount: number;
      fileCount: number;
    }>(
      '/api/vault/restore',
      {
        method: 'POST',
        body: form,
      },
      token,
    );
  },

  async discoverLanServers(timeoutMs = 2400): Promise<DiscoveredServer[]> {
    if (typeof window === 'undefined') return [];
    const bridge = window.HowlAndroid;
    if (typeof bridge?.discoverServersAsync === 'function') {
      ensureDiscoveryResolver();
      nativeReqSeq += 1;
      const requestId = `disc_${Date.now()}_${nativeReqSeq}`;
      return new Promise<DiscoveredServer[]>((resolve) => {
        const timer = window.setTimeout(() => {
          if (pendingDiscoveryRequests.delete(requestId)) {
            resolve([]);
          }
        }, timeoutMs + 5500);
        pendingDiscoveryRequests.set(requestId, {resolve, timer});
        try {
          bridge.discoverServersAsync!(requestId, timeoutMs);
        } catch {
          pendingDiscoveryRequests.delete(requestId);
          window.clearTimeout(timer);
          resolve([]);
        }
      });
    }
    return [];
  },

  async fetchWindowsScript(token: string, format: 'ps1' | 'bat'): Promise<string> {
    const targetUrl = resolveServerUrl(`/api/install/windows-script?format=${format}`);
    if (shouldUseNativeAndroidHttp(targetUrl)) {
      const nativeRes = await callNativeHttpRequest(
        'GET',
        targetUrl,
        {Authorization: `Bearer ${token}`},
        '',
      );
      if (!nativeRes.ok) {
        throw new Error('Could not generate Windows 11 launcher script.');
      }
      return nativeRes.text;
    }
    const res = await fetch(targetUrl, {
      headers: {Authorization: `Bearer ${token}`},
    });
    if (!res.ok) {
      throw new Error('Could not generate Windows 11 launcher script.');
    }
    return res.text();
  },

  async fetchBuildScript(
    token: string,
    target: 'windows-exe' | 'android-apk' | 'menu-bat',
  ): Promise<string> {
    const targetUrl = resolveServerUrl(`/api/install/build-script?target=${target}`);
    if (shouldUseNativeAndroidHttp(targetUrl)) {
      const nativeRes = await callNativeHttpRequest(
        'GET',
        targetUrl,
        {Authorization: `Bearer ${token}`},
        '',
      );
      if (!nativeRes.ok) {
        throw new Error('Could not download standalone build script.');
      }
      return nativeRes.text;
    }
    const res = await fetch(targetUrl, {
      headers: {Authorization: `Bearer ${token}`},
    });
    if (!res.ok) {
      throw new Error('Could not download standalone build script.');
    }
    return res.text();
  },

  saveGithubRepo(
    token: string,
    githubRepo: string,
  ): Promise<{installers: StandaloneInstallersInfo}> {
    return requestJson<{installers: StandaloneInstallersInfo}>(
      '/api/install/config',
      {
        method: 'PATCH',
        body: JSON.stringify({githubRepo}),
      },
      token,
    );
  },

  uploadInstallerPackage(
    token: string,
    kind: InstallerPackageKind,
    file: File,
  ): Promise<{installers: StandaloneInstallersInfo}> {
    const form = new FormData();
    form.append('file', file);
    return requestJson<{installers: StandaloneInstallersInfo}>(
      `/api/install/package/${encodeURIComponent(kind)}`,
      {
        method: 'POST',
        body: form,
      },
      token,
    );
  },

  deleteInstallerPackage(
    token: string,
    kind: InstallerPackageKind,
  ): Promise<{installers: StandaloneInstallersInfo}> {
    return requestJson<{installers: StandaloneInstallersInfo}>(
      `/api/install/package/${encodeURIComponent(kind)}`,
      {method: 'DELETE'},
      token,
    );
  },

  async testServerConnection(rawUrl: string): Promise<{
    normalizedUrl: string;
    status: AuthStatusResponse;
  }> {
    const trimmed = rawUrl.trim();
    const normalizedUrl = normalizeServerBaseUrl(trimmed);
    if (!normalizedUrl) {
      throw new Error('Enter a valid address like http://192.168.1.42:3000');
    }

    const hasExplicitScheme = /^https?:\/\//i.test(trimmed);
    const parsed = new URL(normalizedUrl);
    const candidates: string[] = [];
    const pushUnique = (u: string) => {
      if (!candidates.includes(u)) candidates.push(u);
    };

    // If the user typed a LAN IP without a port (e.g. 192.168.1.42), try :3000 first
    if (!parsed.port) {
      pushUnique(`${parsed.protocol}//${parsed.hostname}:3000`);
    }
    pushUnique(normalizedUrl);
    if (!hasExplicitScheme) {
      pushUnique(`https://${parsed.hostname}:${parsed.port || '3000'}`);
    }

    let lastError: Error | null = null;
    for (const candidate of candidates) {
      const statusUrl = `${candidate}/api/auth/status`;
      if (shouldUseNativeAndroidHttp(statusUrl)) {
        const nativeRes = await callNativeHttpRequest('GET', statusUrl, {}, '', 6000);
        if (nativeRes.status > 0) {
          let data: unknown = null;
          try {
            data = nativeRes.text ? JSON.parse(nativeRes.text) : null;
          } catch {
            data = null;
          }
          if (
            nativeRes.ok &&
            data &&
            typeof (data as AuthStatusResponse).householdName === 'string'
          ) {
            preferredAndroidTransport = 'native';
            return {normalizedUrl: candidate, status: data as AuthStatusResponse};
          }
          lastError = new Error(
            nativeRes.status === 403
              ? 'Howl PC server rejected this connection (LAN-Only mode). Make sure your phone is on the same home Wi-Fi.'
              : `No Howl home server responded at ${candidate} (HTTP ${nativeRes.status}).`,
          );
          continue;
        }

        // Automatic fallback to Chromium WebView fetch() in case OEM network routing blocks Java sockets
        const fallbackController = new AbortController();
        const fallbackTimer = window.setTimeout(() => fallbackController.abort(), 4500);
        try {
          const res = await fetch(statusUrl, {
            cache: 'no-store',
            signal: fallbackController.signal,
          });
          const data = await res.json().catch(() => null);
          if (res.ok && data && typeof (data as AuthStatusResponse).householdName === 'string') {
            preferredAndroidTransport = 'fetch';
            return {normalizedUrl: candidate, status: data as AuthStatusResponse};
          }
        } catch {
          // Keep the richer native error below
        } finally {
          window.clearTimeout(fallbackTimer);
        }

        lastError = new Error(formatNativeHttpError(nativeRes.error || '', candidate));
        continue;
      }

      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 5500);
      try {
        const res = await fetch(statusUrl, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || typeof (data as AuthStatusResponse).householdName !== 'string') {
          lastError = new Error('No Howl home server responded at that address.');
          continue;
        }
        return {normalizedUrl: candidate, status: data as AuthStatusResponse};
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          lastError = new Error(
            'Connection timed out. Confirm your phone and PC are on the same Wi-Fi and Windows Firewall allows port 3000.',
          );
        } else {
          lastError = new Error(
            'Could not reach Howl Home Server at that address. Make sure Howl is open on your Windows 11 PC (port 3000) and both devices are on the same Wi-Fi.',
          );
        }
      } finally {
        window.clearTimeout(timer);
      }
    }

    throw lastError || new Error('Could not reach Howl server at that address.');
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
