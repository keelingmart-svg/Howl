import {
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import {QUICK_REACTION_EMOJIS} from '../shared/types';
import type {
  ActiveCallInfo,
  AttachmentMeta,
  AvatarTone,
  CallMediaMode,
  CallParticipant,
  CallSignalKind,
  CallSignalPayload,
  Channel,
  ChatMessage,
  GalleryItem,
  Member,
  MessageReplyRef,
  PinnedNote,
  SelfDestructSeconds,
  StorageRoomBreakdown,
  StorageStats,
  UploadProgressInfo,
} from '../shared/types';
import {formatVoicePreviewLabel, isAudioAttachment} from './audio';
import {OperationType, auth, db, googleProvider, handleFirestoreError} from './firebase';

const VALID_TONES: AvatarTone[] = ['pine', 'ochre', 'plum', 'slate', 'moss', 'berry'];
const MAX_DATA_URL_LENGTH = 660000;
const MAX_INLINE_ATTACHMENT_BYTES = 480 * 1024;
const MAX_CLOUD_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB via chunked Firestore storage
const CLOUD_CHUNK_RAW_BYTES = 420 * 1024; // ~560 KB base64 per chunk (< 1 MiB doc limit)
const MAX_CALL_PARTICIPANTS = 6;
const CALL_STALE_WINDOW_MS = 180_000; // 180s serverTimestamp tolerance window (matches Datapad)
const CALL_OBSERVED_GRACE_MS = 90_000; // Keep calls alive for 90s after any live Firestore change regardless of clock skew
const ONLINE_WINDOW_MS = 180_000;
const TYPING_WINDOW_MS = 9_000;

export interface CloudHouseholdSession {
  householdId: string;
  householdName: string;
  member: Member;
  role: 'owner' | 'member';
}

export interface CloudSubscriptionCallbacks {
  onHouseholdName: (name: string) => void;
  onMembers: (members: Member[]) => void;
  onChannels: (channels: Channel[]) => void;
  onMessagesByChannel: (messages: Record<string, ChatMessage[]>) => void;
  onGallery: (items: GalleryItem[]) => void;
  onStorage: (stats: StorageStats) => void;
  onTyping: (typingByChannel: Record<string, Record<string, string>>) => void;
  onCalls?: (callsByChannel: Record<string, ActiveCallInfo>) => void;
  onCallError?: (message: string) => void;
  onNewMessage?: (message: ChatMessage, channel: Channel | null) => void;
  onConnectionState?: (connected: boolean) => void;
  onRemovedFromHousehold?: () => void;
}

const attachmentDataCache = new Map<string, string>();
const attachmentPendingRequests = new Map<string, Promise<string | null>>();

function safeTone(raw: unknown): AvatarTone {
  return typeof raw === 'string' && VALID_TONES.includes(raw as AvatarTone)
    ? (raw as AvatarTone)
    : 'pine';
}

function toEpochMs(value: unknown, fallback = Date.now()): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (value && typeof value === 'object' && typeof (value as {toMillis?: unknown}).toMillis === 'function') {
    return (value as {toMillis: () => number}).toMillis();
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return fallback;
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

// Pure-JS SHA-256 fallback for HTTP LAN / restricted WebView contexts where crypto.subtle is undefined
function sha256FallbackHex(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(utf8);
  padded[utf8.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) W[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H, (n) => n.toString(16).padStart(8, '0')).join('');
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    try {
      const data = new TextEncoder().encode(input);
      const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(hashBuffer), (b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // Fall back to pure-JS SHA-256 if subtle digest is blocked in WebView
    }
  }
  return sha256FallbackHex(input);
}

export async function deriveHouseholdCredentials(rawPasscode: string): Promise<{
  householdId: string;
  passcodeHash: string;
}> {
  const normalized = rawPasscode.trim();
  const idDigest = await sha256Hex(`howl-hh-id-v1:${normalized}`);
  const passcodeHash = await sha256Hex(`howl-hh-key-v1:${normalized}`);
  return {
    householdId: `hh_${idDigest.slice(0, 32)}`,
    passcodeHash,
  };
}

export function subscribeFirebaseAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

export async function signInWithGoogleCloud(): Promise<User> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    if (!result.user.emailVerified) {
      throw new Error('Please sign in with a verified Google account.');
    }
    return result.user;
  } catch (err) {
    const code = (err as {code?: string})?.code || '';
    if (code === 'auth/popup-closed-by-user') {
      throw new Error('Google sign-in was cancelled.');
    }
    if (code === 'auth/popup-blocked') {
      throw new Error('Pop-up was blocked by your browser. Allow pop-ups for Howl and try again.');
    }
    if (code === 'auth/unauthorized-domain') {
      throw new Error('This domain is not authorized for Google Sign-In yet. Open Howl from its hosted URL.');
    }
    throw err instanceof Error ? err : new Error('Could not complete Google Sign-In.');
  }
}

export async function ensureAnonymousCloudAuth(): Promise<User> {
  if (auth.currentUser) {
    return auth.currentUser;
  }
  try {
    const result = await signInAnonymously(auth);
    return result.user;
  } catch (err) {
    const code = (err as {code?: string})?.code || '';
    if (
      code === 'auth/operation-not-allowed' ||
      code === 'auth/admin-restricted-operation'
    ) {
      throw new Error(
        'Anonymous sign-in is not turned on in Firebase yet. Open Firebase Console → Authentication → Sign-in method → Anonymous → Enable → Save, then try again.',
      );
    }
    if (code === 'auth/network-request-failed') {
      throw new Error('Could not reach Cloud Sync. Check your Wi-Fi or mobile data connection.');
    }
    throw err instanceof Error
      ? err
      : new Error('Could not start Cloud Sync session. Please try again.');
  }
}

export async function signOutGoogleCloud(): Promise<void> {
  await signOut(auth);
}

function docToMember(data: DocumentData): Member {
  const lastSeenAt = toEpochMs(data.lastSeenAt, Date.now());
  const onlineFlag = Boolean(data.online) && Date.now() - lastSeenAt < ONLINE_WINDOW_MS;
  return {
    id: String(data.id || ''),
    name: String(data.name || 'Family Member'),
    tone: safeTone(data.tone),
    online: onlineFlag,
    lastSeenAt,
    joinedAt: toEpochMs(data.joinedAt, Date.now()),
    role: data.role === 'owner' ? 'owner' : 'member',
  };
}

function parsePinnedNote(raw: unknown): PinnedNote | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const text = typeof obj.text === 'string' ? obj.text.trim() : '';
  if (!text) return null;
  return {
    text: text.slice(0, 600),
    updatedBy: typeof obj.updatedBy === 'string' && obj.updatedBy.trim() ? obj.updatedBy.trim() : 'Family',
    updatedAt: toEpochMs(obj.updatedAt, Date.now()),
  };
}

function docToChannel(data: DocumentData): Channel {
  return {
    id: String(data.id || ''),
    type: data.type === 'group' || data.type === 'room' || data.type === 'dm' ? data.type : 'room',
    name: String(data.name || 'Channel'),
    description: String(data.description || ''),
    defaultTtlSeconds: ([0, 60, 3600, 86400, 604800].includes(Number(data.defaultTtlSeconds))
      ? Number(data.defaultTtlSeconds)
      : 0) as SelfDestructSeconds,
    participantIds: Array.isArray(data.participantIds) ? data.participantIds.map(String) : [],
    createdAt: toEpochMs(data.createdAt, Date.now()),
    lastMessageAt: toEpochMs(data.lastMessageAt, Date.now()),
    lastMessagePreview: String(data.lastMessagePreview || ''),
    lastSenderName: String(data.lastSenderName || ''),
    isSystem: Boolean(data.isSystem),
    pinnedNote: parsePinnedNote(data.pinnedNote),
  };
}

function buildAttachmentMeta(raw: unknown): AttachmentMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : '';
  if (!id) return null;
  const cachedDataUrl = attachmentDataCache.get(id) || '';
  const chunkCount =
    typeof obj.chunkCount === 'number' && Number.isFinite(obj.chunkCount) && obj.chunkCount > 0
      ? Math.round(obj.chunkCount)
      : undefined;
  return {
    id,
    originalName: String(obj.originalName || 'Attachment'),
    mimeType: String(obj.mimeType || 'application/octet-stream'),
    sizeBytes: Number(obj.sizeBytes) || 0,
    isImage: Boolean(obj.isImage),
    downloadUrl: cachedDataUrl,
    ...(chunkCount ? {chunkCount} : {}),
  };
}

function parseReplyTo(raw: unknown): MessageReplyRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id) return null;
  return {
    id,
    senderName: typeof obj.senderName === 'string' && obj.senderName.trim() ? obj.senderName.trim().slice(0, 32) : 'Family',
    textPreview: typeof obj.textPreview === 'string' ? obj.textPreview.slice(0, 160) : '',
    hasAttachment: Boolean(obj.hasAttachment),
  };
}

function parseReactions(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object') return {};
  const result: Record<string, string[]> = {};
  for (const [emoji, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!(QUICK_REACTION_EMOJIS as readonly string[]).includes(emoji)) continue;
    if (!Array.isArray(list)) continue;
    const clean = list.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    if (clean.length > 0) {
      result[emoji] = clean;
    }
  }
  return result;
}

function docToMessage(data: DocumentData): ChatMessage {
  return {
    id: String(data.id || ''),
    channelId: String(data.channelId || ''),
    senderId: String(data.senderId || ''),
    senderName: String(data.senderName || 'Family Member'),
    senderTone: safeTone(data.senderTone),
    text: String(data.text || ''),
    attachment: buildAttachmentMeta(data.attachment),
    replyTo: parseReplyTo(data.replyTo),
    reactions: parseReactions(data.reactions),
    createdAt: toEpochMs(data.createdAt, Date.now()),
    editedAt: data.editedAt ? toEpochMs(data.editedAt) : null,
    expiresAt: typeof data.expiresAt === 'number' && data.expiresAt > 0 ? data.expiresAt : null,
  };
}

function docToCallSession(
  data: DocumentData,
  options?: {skipStaleCheck?: boolean; estimatedUpdatedAt?: unknown},
): ActiveCallInfo | null {
  const channelId = String(data.channelId || data.id || '');
  if (!channelId) return null;
  const rawParticipants = Array.isArray(data.participants) ? data.participants : [];
  const participants: CallParticipant[] = rawParticipants
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((p) => ({
      memberId: String(p.memberId || ''),
      memberName: String(p.memberName || 'Family'),
      memberTone: safeTone(p.memberTone),
      joinedAt: typeof p.joinedAt === 'number' ? p.joinedAt : Date.now(),
      muted: Boolean(p.muted),
      cameraOff: Boolean(p.cameraOff),
      screenSharing: Boolean(p.screenSharing),
    }))
    .filter((p) => p.memberId.length > 0);

  if (participants.length === 0) return null;

  const now = Date.now();
  const startedAt = typeof data.startedAt === 'number' ? data.startedAt : now;
  const updatedSource = options?.estimatedUpdatedAt ?? data.updatedAt;
  const hasServerTimestamp = Boolean(
    updatedSource instanceof Timestamp ||
      (updatedSource &&
        typeof updatedSource === 'object' &&
        typeof (updatedSource as {toMillis?: unknown}).toMillis === 'function'),
  );
  const serverUpdatedMs = hasServerTimestamp ? toEpochMs(updatedSource, now) : now;
  const rawHeartbeatMs =
    typeof data.lastHeartbeatAt === 'number' && data.lastHeartbeatAt > 0
      ? data.lastHeartbeatAt
      : serverUpdatedMs;
  const lastHeartbeatAt = hasServerTimestamp ? serverUpdatedMs : Math.max(rawHeartbeatMs, startedAt);

  // Never reject live ADDED/MODIFIED or hasPendingWrites snapshots as stale.
  // On initial load, prefer Firestore server updatedAt (ServerTimestampBehavior.ESTIMATE) with a 180_000 ms window.
  if (
    !options?.skipStaleCheck &&
    hasServerTimestamp &&
    now - serverUpdatedMs > CALL_STALE_WINDOW_MS &&
    now - rawHeartbeatMs > CALL_STALE_WINDOW_MS
  ) {
    return null;
  }

  const allowedMemberIds = Array.isArray(data.allowedMemberIds)
    ? data.allowedMemberIds.map((v) => String(v)).filter((v) => v.length > 0)
    : undefined;

  return {
    channelId,
    channelName: String(data.channelName || 'Family Call'),
    channelType:
      data.channelType === 'group' || data.channelType === 'room' || data.channelType === 'dm'
        ? data.channelType
        : 'room',
    mode: data.mode === 'video' ? 'video' : 'audio',
    startedById: String(data.startedById || participants[0].memberId),
    startedByName: String(data.startedByName || participants[0].memberName),
    startedAt,
    lastHeartbeatAt,
    allowedMemberIds,
    participants,
  };
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const step = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function loadCloudAttachmentUrl(
  householdId: string,
  attachmentId: string,
): Promise<string | null> {
  if (attachmentDataCache.has(attachmentId)) {
    return attachmentDataCache.get(attachmentId) || null;
  }
  const existingReq = attachmentPendingRequests.get(attachmentId);
  if (existingReq) return existingReq;

  const attPath = `households/${householdId}/attachments/${attachmentId}`;
  const req = (async () => {
    try {
      const snap = await getDoc(doc(db, 'households', householdId, 'attachments', attachmentId));
      if (!snap.exists()) return null;
      const data = snap.data();
      const dataUrl = String(data?.dataUrl || '');
      if (dataUrl) {
        attachmentDataCache.set(attachmentId, dataUrl);
        return dataUrl;
      }

      const chunkCount = Number(data?.chunkCount || 0);
      if (chunkCount > 0) {
        const chunksSnap = await getDocs(
          query(
            collection(db, 'households', householdId, 'attachments', attachmentId, 'chunks'),
            where('attachmentId', '==', attachmentId),
          ),
        );
        const chunks = chunksSnap.docs
          .map((d) => ({
            index: Number(d.data()?.index ?? -1),
            dataBase64: String(d.data()?.dataBase64 || ''),
          }))
          .filter((c) => c.index >= 0 && c.dataBase64.length > 0)
          .sort((a, b) => a.index - b.index);

        if (chunks.length === 0) return null;
        const parts: Uint8Array<ArrayBuffer>[] = chunks.map((c) => {
          const decoded = base64ToUint8Array(c.dataBase64);
          const copy = new Uint8Array(new ArrayBuffer(decoded.byteLength));
          copy.set(decoded);
          return copy;
        });
        const mimeType = String(data?.mimeType || 'application/octet-stream');
        const blob = new Blob(parts, {type: mimeType});
        const objectUrl = URL.createObjectURL(blob);
        attachmentDataCache.set(attachmentId, objectUrl);
        return objectUrl;
      }

      return null;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, attPath);
    } finally {
      attachmentPendingRequests.delete(attachmentId);
    }
  })();

  attachmentPendingRequests.set(attachmentId, req);
  return req;
}

export async function restoreCloudSession(user: User): Promise<CloudHouseholdSession | null> {
  const userPath = `users/${user.uid}`;
  let userSnap;
  try {
    userSnap = await getDoc(doc(db, 'users', user.uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }
  if (!userSnap.exists()) return null;

  const activeHouseholdId = String(userSnap.data()?.activeHouseholdId || '').trim();
  if (!activeHouseholdId) return null;

  const memberPath = `households/${activeHouseholdId}/members/${user.uid}`;
  let memberSnap;
  try {
    memberSnap = await getDoc(doc(db, 'households', activeHouseholdId, 'members', user.uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, memberPath);
  }
  if (!memberSnap.exists()) return null;

  const hhPath = `households/${activeHouseholdId}`;
  let hhSnap;
  try {
    hhSnap = await getDoc(doc(db, 'households', activeHouseholdId));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, hhPath);
  }
  if (!hhSnap.exists()) return null;

  try {
    await updateDoc(doc(db, 'households', activeHouseholdId, 'members', user.uid), {
      online: true,
      lastSeenAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, memberPath);
  }

  const mData = memberSnap.data();
  const member = docToMember({...mData, online: true, lastSeenAt: Date.now()});
  return {
    householdId: activeHouseholdId,
    householdName: String(hhSnap.data()?.name || 'Our Home'),
    member,
    role: mData?.role === 'owner' ? 'owner' : 'member',
  };
}

export async function createCloudHousehold(params: {
  user: User;
  householdName: string;
  memberName: string;
  tone: AvatarTone;
  passcode: string;
}): Promise<CloudHouseholdSession> {
  const cleanHouseholdName = (params.householdName.trim() || 'Our Home').slice(0, 48);
  const cleanMemberName = params.memberName.trim().slice(0, 32);
  const tone = safeTone(params.tone);

  if (!cleanMemberName) {
    throw new Error('Enter your name so family members know who is messaging.');
  }
  if (params.passcode.trim().length < 4) {
    throw new Error('Household passcode must be at least 4 characters.');
  }

  const {householdId, passcodeHash} = await deriveHouseholdCredentials(params.passcode);
  const uid = params.user.uid;
  const nowTs = serverTimestamp();

  const batch = writeBatch(db);
  batch.set(doc(db, 'households', householdId), {
    id: householdId,
    name: cleanHouseholdName,
    ownerId: uid,
    passcodeHash,
    createdAt: nowTs,
    updatedAt: nowTs,
  });

  batch.set(doc(db, 'households', householdId, 'members', uid), {
    id: uid,
    householdId,
    name: cleanMemberName,
    tone,
    role: 'owner',
    joinProof: passcodeHash,
    online: true,
    joinedAt: nowTs,
    lastSeenAt: nowTs,
    updatedAt: nowTs,
  });

  batch.set(doc(db, 'households', householdId, 'channels', 'family-hearth'), {
    id: 'family-hearth',
    householdId,
    type: 'group',
    name: 'Family',
    description: 'Shared household group chat for everyone.',
    defaultTtlSeconds: 0,
    participantIds: [],
    createdBy: uid,
    createdAt: nowTs,
    updatedAt: nowTs,
    lastMessageAt: nowTs,
    lastMessagePreview: 'Welcome to Howl Cloud Sync.',
    lastSenderName: 'Howl',
    isSystem: true,
  });

  batch.set(
    doc(db, 'users', uid),
    {
      uid,
      activeHouseholdId: householdId,
      displayName: cleanMemberName,
      tone,
      updatedAt: nowTs,
    },
    {merge: true},
  );

  try {
    await batch.commit();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
      throw new Error(
        'A household with that passcode already exists. Switch to "Join Household" or choose a more unique passcode.',
      );
    }
    handleFirestoreError(error, OperationType.WRITE, `households/${householdId}`);
  }

  return {
    householdId,
    householdName: cleanHouseholdName,
    role: 'owner',
    member: {
      id: uid,
      name: cleanMemberName,
      tone,
      online: true,
      lastSeenAt: Date.now(),
      joinedAt: Date.now(),
    },
  };
}

export async function joinCloudHousehold(params: {
  user: User;
  memberName: string;
  tone: AvatarTone;
  passcode: string;
}): Promise<CloudHouseholdSession> {
  const cleanMemberName = params.memberName.trim().slice(0, 32);
  const tone = safeTone(params.tone);

  if (!cleanMemberName) {
    throw new Error('Enter your name so family members know who is messaging.');
  }
  if (params.passcode.trim().length < 4) {
    throw new Error('Household passcode must be at least 4 characters.');
  }

  const {householdId, passcodeHash} = await deriveHouseholdCredentials(params.passcode);
  const uid = params.user.uid;
  const memberRef = doc(db, 'households', householdId, 'members', uid);
  const userRef = doc(db, 'users', uid);

  let existingMemberSnap;
  try {
    existingMemberSnap = await getDoc(memberRef);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('offline') || msg.includes('unavailable')) {
      throw new Error('Could not reach Cloud Sync. Check your Wi-Fi or mobile data and try again.');
    }
    if (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
      throw new Error(
        'Cloud Sync sign-in was blocked by permissions. Please make sure Anonymous Sign-In is enabled in Firebase Console and try again.',
      );
    }
    handleFirestoreError(error, OperationType.GET, `households/${householdId}/members/${uid}`);
  }

  let role: 'owner' | 'member' = 'member';
  const nowTs = serverTimestamp();

  if (existingMemberSnap.exists()) {
    role = existingMemberSnap.data()?.role === 'owner' ? 'owner' : 'member';
    try {
      const batch = writeBatch(db);
      batch.update(memberRef, {
        name: cleanMemberName,
        tone,
        online: true,
        lastSeenAt: nowTs,
        updatedAt: nowTs,
      });
      batch.set(
        userRef,
        {
          uid,
          activeHouseholdId: householdId,
          displayName: cleanMemberName,
          tone,
          updatedAt: nowTs,
        },
        {merge: true},
      );
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `households/${householdId}/members/${uid}`);
    }
  } else {
    try {
      const batch = writeBatch(db);
      batch.set(memberRef, {
        id: uid,
        householdId,
        name: cleanMemberName,
        tone,
        role: 'member',
        joinProof: passcodeHash,
        online: true,
        joinedAt: nowTs,
        lastSeenAt: nowTs,
        updatedAt: nowTs,
      });
      batch.set(
        userRef,
        {
          uid,
          activeHouseholdId: householdId,
          displayName: cleanMemberName,
          tone,
          updatedAt: nowTs,
        },
        {merge: true},
      );
      await batch.commit();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
        throw new Error(
          'No household matched that passcode. Double-check the passcode or switch to "Create Household".',
        );
      }
      handleFirestoreError(error, OperationType.CREATE, `households/${householdId}/members/${uid}`);
    }
  }

  let hhName = 'Our Home';
  try {
    const hhSnap = await getDoc(doc(db, 'households', householdId));
    if (hhSnap.exists()) {
      hhName = String(hhSnap.data()?.name || 'Our Home');
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `households/${householdId}`);
  }

  return {
    householdId,
    householdName: hhName,
    role,
    member: {
      id: uid,
      name: cleanMemberName,
      tone,
      online: true,
      lastSeenAt: Date.now(),
      joinedAt: Date.now(),
    },
  };
}

export async function updateCloudPresence(
  householdId: string,
  uid: string,
  online: boolean,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'households', householdId, 'members', uid), {
      online,
      lastSeenAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal presence heartbeat failure
  }
}

export async function clearSavedCloudHousehold(
  uid: string,
  displayName: string,
  tone: AvatarTone,
): Promise<void> {
  try {
    await setDoc(
      doc(db, 'users', uid),
      {
        uid,
        activeHouseholdId: '',
        displayName: (displayName || 'Family Member').slice(0, 32),
        tone: safeTone(tone),
        updatedAt: serverTimestamp(),
      },
      {merge: true},
    );
  } catch {
    // Ignore cleanup errors during sign-out
  }
}

function computeCloudStorageAndGallery(
  channels: Channel[],
  allMessages: ChatMessage[],
): {storage: StorageStats; gallery: GalleryItem[]} {
  const channelMap = new Map(channels.map((ch) => [ch.id, ch]));
  const now = Date.now();
  const byChannelMap = new Map<string, StorageRoomBreakdown>();

  let photoBytes = 0;
  let fileBytes = 0;
  let photoCount = 0;
  let fileCount = 0;
  let expiringMessageCount = 0;
  let textBytes = 0;

  const gallery: GalleryItem[] = [];

  for (const msg of allMessages) {
    if (msg.expiresAt && msg.expiresAt <= now) continue;
    textBytes += msg.text.length + 120;
    if (msg.expiresAt && msg.expiresAt > now) {
      expiringMessageCount += 1;
    }

    if (msg.attachment) {
      const size = msg.attachment.sizeBytes || 0;
      const chName = channelMap.get(msg.channelId)?.name || 'Chat';
      const entry = byChannelMap.get(msg.channelId) || {
        channelId: msg.channelId,
        channelName: chName,
        photoCount: 0,
        fileCount: 0,
        totalBytes: 0,
      };
      if (msg.attachment.isImage) {
        photoCount += 1;
        photoBytes += size;
        entry.photoCount += 1;
        gallery.push({
          messageId: msg.id,
          channelId: msg.channelId,
          channelName: chName,
          senderId: msg.senderId,
          senderName: msg.senderName,
          senderTone: msg.senderTone,
          caption: msg.text,
          createdAt: msg.createdAt,
          expiresAt: msg.expiresAt,
          attachment: msg.attachment,
        });
      } else {
        fileCount += 1;
        fileBytes += size;
        entry.fileCount += 1;
      }
      entry.totalBytes += size;
      byChannelMap.set(msg.channelId, entry);
    }
  }

  gallery.sort((a, b) => b.createdAt - a.createdAt);

  return {
    gallery,
    storage: {
      totalBytes: photoBytes + fileBytes + textBytes,
      photoBytes,
      fileBytes,
      stateBytes: textBytes,
      photoCount,
      fileCount,
      messageCount: allMessages.length,
      expiringMessageCount,
      byChannel: Array.from(byChannelMap.values()).sort((a, b) => b.totalBytes - a.totalBytes),
    },
  };
}

export function subscribeCloudHousehold(
  householdId: string,
  currentUid: string,
  callbacks: CloudSubscriptionCallbacks,
): () => void {
  let latestChannels: Channel[] = [];
  const sharedChannelMap = new Map<string, Channel>();
  const dmChannelMap = new Map<string, Channel>();
  const messagesByChannelMap = new Map<string, ChatMessage[]>();
  const channelMsgUnsubs = new Map<string, () => void>();
  const sharedCallsMap = new Map<string, ActiveCallInfo>();
  const dmCallsMap = new Map<string, ActiveCallInfo>();
  const callObservedAtMap = new Map<string, {signature: string; observedAt: number}>();
  let sharedCallsInitialized = false;
  let dmCallsInitialized = false;
  const channelInitialLoaded = new Set<string>();
  const seenMessageIds = new Set<string>();
  let latestRawTyping: Array<{channelId: string; memberId: string; memberName: string; updatedAt: number}> = [];
  let unmounted = false;

  const buildCallSignature = (call: ActiveCallInfo) =>
    `${call.startedAt}|${call.lastHeartbeatAt ?? 0}|${call.mode}|${call.participants
      .map((p) => `${p.memberId}:${p.muted ? 1 : 0}:${p.cameraOff ? 1 : 0}:${p.screenSharing ? 1 : 0}`)
      .join(',')}`;

  const recordCallObservation = (call: ActiveCallInfo, forceFresh: boolean) => {
    const signature = buildCallSignature(call);
    const prev = callObservedAtMap.get(call.channelId);
    if (forceFresh || !prev || prev.signature !== signature) {
      callObservedAtMap.set(call.channelId, {signature, observedAt: Date.now()});
    }
  };

  const isCallFresh = (call: ActiveCallInfo, now: number) => {
    const observed = callObservedAtMap.get(call.channelId);
    if (observed && now - observed.observedAt <= CALL_OBSERVED_GRACE_MS) {
      return true;
    }
    const lastBeat = call.lastHeartbeatAt ?? call.startedAt;
    return now - lastBeat <= CALL_STALE_WINDOW_MS;
  };

  const emitCalls = () => {
    if (unmounted || !callbacks.onCalls) return;
    const now = Date.now();
    const result: Record<string, ActiveCallInfo> = {};

    for (const [chId, call] of sharedCallsMap.entries()) {
      if (!isCallFresh(call, now)) continue;
      if (call.channelType !== 'dm' && call.participants.length > 0) {
        result[chId] = call;
      }
    }
    for (const [chId, call] of dmCallsMap.entries()) {
      if (!isCallFresh(call, now)) continue;
      // Authorize new DM calls directly via allowedMemberIds without waiting for channels list sync
      const isAllowed = Boolean(call.allowedMemberIds?.includes(currentUid));
      if (isAllowed && call.participants.length > 0) {
        result[chId] = call;
      }
    }
    callbacks.onCalls(result);
  };

  const emitTyping = () => {
    if (unmounted) return;
    const now = Date.now();
    const accessibleIds = new Set(latestChannels.map((c) => c.id));
    const map: Record<string, Record<string, string>> = {};
    for (const item of latestRawTyping) {
      if (!accessibleIds.has(item.channelId)) continue;
      if (now - item.updatedAt > TYPING_WINDOW_MS) continue;
      if (!map[item.channelId]) map[item.channelId] = {};
      map[item.channelId][item.memberId] = item.memberName;
    }
    callbacks.onTyping(map);
  };

  const emitMessagesAndDerived = () => {
    if (unmounted) return;
    const now = Date.now();
    const accessibleIds = new Set(latestChannels.map((c) => c.id));
    const visibleMessages: ChatMessage[] = [];
    const grouped: Record<string, ChatMessage[]> = {};

    for (const [chId, list] of messagesByChannelMap.entries()) {
      if (!accessibleIds.has(chId)) continue;
      const hydrated = list
        .filter((m) => !m.expiresAt || m.expiresAt > now)
        .map((m) => {
          if (m.attachment && !m.attachment.downloadUrl) {
            const cached = attachmentDataCache.get(m.attachment.id);
            if (cached) {
              return {...m, attachment: {...m.attachment, downloadUrl: cached}};
            }
          }
          return m;
        })
        .sort((a, b) => a.createdAt - b.createdAt);

      grouped[chId] = hydrated;
      visibleMessages.push(...hydrated);
    }

    callbacks.onMessagesByChannel(grouped);
    const {storage, gallery} = computeCloudStorageAndGallery(latestChannels, visibleMessages);
    callbacks.onStorage(storage);
    callbacks.onGallery(gallery);
  };

  const syncChannelSubscriptions = () => {
    if (unmounted) return;
    const merged = new Map<string, Channel>();
    for (const ch of sharedChannelMap.values()) {
      if (ch.type !== 'dm') merged.set(ch.id, ch);
    }
    for (const ch of dmChannelMap.values()) {
      if (ch.type === 'dm' && ch.participantIds.includes(currentUid)) {
        merged.set(ch.id, ch);
      }
    }

    const sorted = Array.from(merged.values()).sort((a, b) => {
      if (a.isSystem && !b.isSystem) return -1;
      if (!a.isSystem && b.isSystem) return 1;
      return b.lastMessageAt - a.lastMessageAt;
    });
    latestChannels = sorted;
    callbacks.onChannels(sorted);

    const activeIds = new Set(sorted.map((c) => c.id));

    // Unsubscribe from any removed/inaccessible channels
    for (const [chId, unsub] of Array.from(channelMsgUnsubs.entries())) {
      if (!activeIds.has(chId)) {
        unsub();
        channelMsgUnsubs.delete(chId);
        messagesByChannelMap.delete(chId);
        channelInitialLoaded.delete(chId);
      }
    }

    // Attach per-channel message listeners strictly for accessible channels
    for (const ch of sorted) {
      if (!channelMsgUnsubs.has(ch.id)) {
        const msgPath = `households/${householdId}/messages`;
        const unsub = onSnapshot(
          query(
            collection(db, 'households', householdId, 'messages'),
            where('channelId', '==', ch.id),
          ),
          (snap) => {
            if (unmounted) return;
            callbacks.onConnectionState?.(true);
            const mapped = snap.docs.map((d) => docToMessage(d.data()));
            const isInitial = !channelInitialLoaded.has(ch.id);
            const newlyAdded: ChatMessage[] = [];
            for (const msg of mapped) {
              if (!isInitial && !seenMessageIds.has(msg.id)) {
                newlyAdded.push(msg);
              }
              seenMessageIds.add(msg.id);
            }
            channelInitialLoaded.add(ch.id);
            messagesByChannelMap.set(ch.id, mapped);
            emitMessagesAndDerived();

            // Auto-hydrate inline attachments plus chunked images/audio (large chunked files load on-demand)
            const autoHydrateIds = mapped
              .filter((m) => {
                if (!m.attachment || attachmentDataCache.has(m.attachment.id)) return false;
                if (!m.attachment.chunkCount) return true;
                return (
                  m.attachment.isImage ||
                  isAudioAttachment(m.attachment.mimeType, m.attachment.originalName)
                );
              })
              .map((m) => m.attachment!.id);

            if (autoHydrateIds.length > 0) {
              void Promise.all(
                autoHydrateIds.map((id) => loadCloudAttachmentUrl(householdId, id)),
              ).then(() => {
                emitMessagesAndDerived();
              });
            }

            if (callbacks.onNewMessage && newlyAdded.length > 0) {
              const targetCh = latestChannels.find((c) => c.id === ch.id) || null;
              if (
                targetCh &&
                (targetCh.type !== 'dm' || targetCh.participantIds.includes(currentUid))
              ) {
                for (const msg of newlyAdded) {
                  callbacks.onNewMessage(msg, targetCh);
                }
              }
            }
          },
          (error) => {
            if (unmounted) return;
            const code = (error as {code?: string})?.code || '';
            if (code === 'permission-denied' && !latestChannels.some((c) => c.id === ch.id)) {
              return;
            }
            console.warn('[Howl Cloud] Message listener error:', code, ch.id, error);
            handleFirestoreError(error, OperationType.LIST, msgPath);
          },
        );
        channelMsgUnsubs.set(ch.id, unsub);
      }
    }

    emitMessagesAndDerived();
    emitTyping();
    emitCalls();
  };

  const hhPath = `households/${householdId}`;
  const unsubHousehold = onSnapshot(
    doc(db, 'households', householdId),
    (snap) => {
      callbacks.onConnectionState?.(true);
      if (snap.exists()) {
        callbacks.onHouseholdName(String(snap.data()?.name || 'Our Home'));
      }
    },
    (error) => {
      callbacks.onConnectionState?.(false);
      handleFirestoreError(error, OperationType.GET, hhPath);
    },
  );

  const membersPath = `households/${householdId}/members`;
  const unsubMembers = onSnapshot(
    query(collection(db, 'households', householdId, 'members'), where('householdId', '==', householdId)),
    (snap) => {
      callbacks.onConnectionState?.(true);
      const list = snap.docs
        .map((d) => docToMember(d.data()))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (!list.some((m) => m.id === currentUid)) {
        callbacks.onRemovedFromHousehold?.();
        return;
      }
      callbacks.onMembers(list);
    },
    (error) => {
      const code = (error as {code?: string})?.code || '';
      if (code === 'permission-denied') {
        callbacks.onRemovedFromHousehold?.();
        return;
      }
      handleFirestoreError(error, OperationType.LIST, membersPath);
    },
  );

  // Split channel subscriptions: shared rooms/hearth + ONLY the current user's private DMs
  const channelsPath = `households/${householdId}/channels`;
  const unsubSharedChannels = onSnapshot(
    query(
      collection(db, 'households', householdId, 'channels'),
      where('type', 'in', ['group', 'room']),
    ),
    (snap) => {
      callbacks.onConnectionState?.(true);
      sharedChannelMap.clear();
      for (const d of snap.docs) {
        const ch = docToChannel(d.data());
        sharedChannelMap.set(ch.id, ch);
      }
      syncChannelSubscriptions();
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, channelsPath);
    },
  );

  const unsubMyDms = onSnapshot(
    query(
      collection(db, 'households', householdId, 'channels'),
      where('participantIds', 'array-contains', currentUid),
    ),
    (snap) => {
      callbacks.onConnectionState?.(true);
      dmChannelMap.clear();
      for (const d of snap.docs) {
        const ch = docToChannel(d.data());
        if (ch.type === 'dm' && ch.participantIds.includes(currentUid)) {
          dmChannelMap.set(ch.id, ch);
        }
      }
      syncChannelSubscriptions();
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, channelsPath);
    },
  );

  const typingPath = `households/${householdId}/typing`;
  const unsubTyping = onSnapshot(
    query(collection(db, 'households', householdId, 'typing'), where('householdId', '==', householdId)),
    (snap) => {
      const next: Array<{channelId: string; memberId: string; memberName: string; updatedAt: number}> = [];
      for (const d of snap.docs) {
        const data = d.data();
        if (!data.isTyping) continue;
        const chId = String(data.channelId || '');
        const memberId = String(data.memberId || '');
        const memberName = String(data.memberName || '');
        const updatedAt = toEpochMs(data.updatedAt, 0);
        if (!chId || !memberId || !memberName) continue;
        next.push({channelId: chId, memberId, memberName, updatedAt});
      }
      latestRawTyping = next;
      emitTyping();
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, typingPath);
    },
  );

  // Split collection-level call subscriptions (mirrors channels: shared rooms + ONLY current user's DMs)
  const unsubSharedCalls = callbacks.onCalls
    ? onSnapshot(
        query(
          collection(db, 'households', householdId, 'calls'),
          where('channelType', 'in', ['group', 'room']),
        ),
        (snap) => {
          if (unmounted) return;
          callbacks.onConnectionState?.(true);
          const liveChangedIds = new Set(
            snap
              .docChanges()
              .filter((c) => c.type === 'added' || c.type === 'modified')
              .map((c) => c.doc.id),
          );
          sharedCallsMap.clear();
          for (const d of snap.docs) {
            const isLiveOrPending =
              (sharedCallsInitialized && liveChangedIds.has(d.id)) || d.metadata.hasPendingWrites;
            const parsed = docToCallSession(d.data(), {
              skipStaleCheck: isLiveOrPending,
              estimatedUpdatedAt: d.get('updatedAt', {serverTimestamps: 'estimate'}),
            });
            if (parsed && parsed.channelType !== 'dm') {
              sharedCallsMap.set(parsed.channelId, parsed);
              recordCallObservation(parsed, isLiveOrPending);
            }
          }
          sharedCallsInitialized = true;
          emitCalls();
        },
        (error) => {
          if (unmounted) return;
          console.warn('[Howl Cloud] Shared calls listener error:', error);
          callbacks.onCallError?.('Could not sync household calls. Reconnecting…');
        },
      )
    : () => {};

  const unsubDmCalls = callbacks.onCalls
    ? onSnapshot(
        query(
          collection(db, 'households', householdId, 'calls'),
          where('allowedMemberIds', 'array-contains', currentUid),
        ),
        (snap) => {
          if (unmounted) return;
          callbacks.onConnectionState?.(true);
          const liveChangedIds = new Set(
            snap
              .docChanges()
              .filter((c) => c.type === 'added' || c.type === 'modified')
              .map((c) => c.doc.id),
          );
          dmCallsMap.clear();
          for (const d of snap.docs) {
            const isLiveOrPending =
              (dmCallsInitialized && liveChangedIds.has(d.id)) || d.metadata.hasPendingWrites;
            const parsed = docToCallSession(d.data(), {
              skipStaleCheck: isLiveOrPending,
              estimatedUpdatedAt: d.get('updatedAt', {serverTimestamps: 'estimate'}),
            });
            if (parsed && parsed.allowedMemberIds?.includes(currentUid)) {
              dmCallsMap.set(parsed.channelId, parsed);
              recordCallObservation(parsed, isLiveOrPending);
            }
          }
          dmCallsInitialized = true;
          emitCalls();
        },
        (error) => {
          if (unmounted) return;
          console.warn('[Howl Cloud] DM calls listener error:', error);
          callbacks.onCallError?.('Could not sync private 1-on-1 calls. Reconnecting…');
        },
      )
    : () => {};

  // Re-evaluate expiring messages and stale calls every 5 seconds in memory
  const expiryTimer = window.setInterval(() => {
    emitMessagesAndDerived();
    emitCalls();
  }, 5000);

  // Keep member presence warm every 60 seconds
  const presenceTimer = window.setInterval(() => {
    if (!document.hidden) {
      void updateCloudPresence(householdId, currentUid, true);
    }
  }, 60_000);

  return () => {
    unmounted = true;
    window.clearInterval(expiryTimer);
    window.clearInterval(presenceTimer);
    unsubHousehold();
    unsubMembers();
    unsubSharedChannels();
    unsubMyDms();
    unsubTyping();
    unsubSharedCalls();
    unsubDmCalls();
    for (const unsub of channelMsgUnsubs.values()) {
      unsub();
    }
    channelMsgUnsubs.clear();
  };
}

export async function sendCloudMessage(params: {
  householdId: string;
  channelId: string;
  member: Member;
  text: string;
  ttlSeconds: SelfDestructSeconds;
  replyTo?: MessageReplyRef | null;
}): Promise<void> {
  const cleanText = params.text.trim().slice(0, 4000);
  if (!cleanText) {
    throw new Error('Message cannot be empty.');
  }

  const msgId = randomId('msg');
  const nowTs = serverTimestamp();
  const expiresAt = params.ttlSeconds > 0 ? Date.now() + params.ttlSeconds * 1000 : null;
  const preview = cleanText.replace(/\s+/g, ' ').slice(0, 140);
  const cleanReply = params.replyTo
    ? {
        id: params.replyTo.id,
        senderName: params.replyTo.senderName.slice(0, 32) || 'Family',
        textPreview: params.replyTo.textPreview.slice(0, 160),
        hasAttachment: Boolean(params.replyTo.hasAttachment),
      }
    : null;

  const batch = writeBatch(db);
  batch.set(doc(db, 'households', params.householdId, 'messages', msgId), {
    id: msgId,
    householdId: params.householdId,
    channelId: params.channelId,
    senderId: params.member.id,
    senderName: params.member.name.slice(0, 32),
    senderTone: safeTone(params.member.tone),
    text: cleanText,
    attachment: null,
    replyTo: cleanReply,
    reactions: {},
    createdAt: nowTs,
    updatedAt: nowTs,
    editedAt: null,
    expiresAt,
  });

  batch.update(doc(db, 'households', params.householdId, 'channels', params.channelId), {
    lastMessageAt: nowTs,
    lastMessagePreview: preview,
    lastSenderName: params.member.name.slice(0, 32),
    updatedAt: nowTs,
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `households/${params.householdId}/messages/${msgId}`);
  }
}

async function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read selected file.'));
    reader.readAsDataURL(file);
  });
}

async function compressImageForCloud(file: File): Promise<{
  dataUrl: string;
  mimeType: string;
  sizeBytes: number;
} | null> {
  if (file.type === 'image/gif') return null; // Preserve animated GIFs via chunked upload
  const originalDataUrl = await fileToDataUrl(file);
  if (originalDataUrl.length <= MAX_DATA_URL_LENGTH && file.size <= MAX_INLINE_ATTACHMENT_BYTES) {
    return {
      dataUrl: originalDataUrl,
      mimeType: file.type || 'image/jpeg',
      sizeBytes: file.size,
    };
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode photo.'));
      el.src = originalDataUrl;
    });

    const maxDims = [1440, 1120, 840];
    const qualities = [0.82, 0.7, 0.56];

    for (const maxDim of maxDims) {
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
      const width = Math.max(1, Math.round(img.width * scale));
      const height = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.drawImage(img, 0, 0, width, height);

      for (const quality of qualities) {
        const encoded = canvas.toDataURL('image/jpeg', quality);
        if (encoded.length <= MAX_DATA_URL_LENGTH) {
          const estimatedBytes = Math.round((encoded.length * 3) / 4);
          return {
            dataUrl: encoded,
            mimeType: 'image/jpeg',
            sizeBytes: Math.min(estimatedBytes, 690000),
          };
        }
      }
    }
  } catch {
    return null;
  }

  return null;
}

export async function uploadCloudAttachment(params: {
  householdId: string;
  channelId: string;
  member: Member;
  file: File;
  caption: string;
  ttlSeconds: SelfDestructSeconds;
  replyTo?: MessageReplyRef | null;
  onProgress?: (progress: UploadProgressInfo) => void;
}): Promise<void> {
  if (params.file.size > MAX_CLOUD_UPLOAD_BYTES) {
    throw new Error(
      'File exceeds the 15 MB Cloud Sync limit. Switch to Home Server mode to transfer files up to 500 MB.',
    );
  }

  const isImage = params.file.type.startsWith('image/');
  const isAudio = !isImage && isAudioAttachment(params.file.type, params.file.name);
  const originalName = (
    params.file.name || (isImage ? 'photo.jpg' : isAudio ? 'voice-note.webm' : 'file')
  ).slice(0, 160);

  let inlineDataUrl = '';
  let mimeType = params.file.type || 'application/octet-stream';
  let sizeBytes = params.file.size;
  let useChunked = false;

  if (isImage) {
    const compressed = await compressImageForCloud(params.file);
    if (compressed) {
      inlineDataUrl = compressed.dataUrl;
      mimeType = compressed.mimeType;
      sizeBytes = compressed.sizeBytes;
    } else {
      useChunked = true;
    }
  } else if (params.file.size <= MAX_INLINE_ATTACHMENT_BYTES) {
    const encoded = await fileToDataUrl(params.file);
    if (encoded.length <= MAX_DATA_URL_LENGTH) {
      inlineDataUrl = encoded;
    } else {
      useChunked = true;
    }
  } else {
    useChunked = true;
  }

  const attId = randomId('att');
  const msgId = randomId('msg');
  const cleanCaption = params.caption.trim().slice(0, 4000);
  const nowTs = serverTimestamp();
  const expiresAt = params.ttlSeconds > 0 ? Date.now() + params.ttlSeconds * 1000 : null;
  const preview = (
    cleanCaption ||
    (isImage
      ? `Photo · ${originalName}`
      : isAudio
        ? formatVoicePreviewLabel(originalName)
        : `File · ${originalName}`)
  ).slice(0, 140);
  const cleanReply = params.replyTo
    ? {
        id: params.replyTo.id,
        senderName: params.replyTo.senderName.slice(0, 32) || 'Family',
        textPreview: params.replyTo.textPreview.slice(0, 160),
        hasAttachment: Boolean(params.replyTo.hasAttachment),
      }
    : null;

  const clampedSize = Math.max(0, Math.min(Math.round(sizeBytes), MAX_CLOUD_UPLOAD_BYTES));

  if (!useChunked) {
    params.onProgress?.({
      fileName: originalName,
      loadedBytes: Math.round(clampedSize * 0.5),
      totalBytes: clampedSize,
      percent: 50,
      phase: 'uploading',
    });

    attachmentDataCache.set(attId, inlineDataUrl);
    const batch = writeBatch(db);
    batch.set(doc(db, 'households', params.householdId, 'attachments', attId), {
      id: attId,
      householdId: params.householdId,
      channelId: params.channelId,
      senderId: params.member.id,
      originalName,
      mimeType: mimeType.slice(0, 120),
      sizeBytes: clampedSize,
      isImage,
      dataUrl: inlineDataUrl,
      chunkCount: 0,
      createdAt: nowTs,
    });

    batch.set(doc(db, 'households', params.householdId, 'messages', msgId), {
      id: msgId,
      householdId: params.householdId,
      channelId: params.channelId,
      senderId: params.member.id,
      senderName: params.member.name.slice(0, 32),
      senderTone: safeTone(params.member.tone),
      text: cleanCaption,
      attachment: {
        id: attId,
        originalName,
        mimeType: mimeType.slice(0, 120),
        sizeBytes: clampedSize,
        isImage,
      },
      replyTo: cleanReply,
      reactions: {},
      createdAt: nowTs,
      updatedAt: nowTs,
      editedAt: null,
      expiresAt,
    });

    batch.update(doc(db, 'households', params.householdId, 'channels', params.channelId), {
      lastMessageAt: nowTs,
      lastMessagePreview: preview,
      lastSenderName: params.member.name.slice(0, 32),
      updatedAt: nowTs,
    });

    try {
      await batch.commit();
      params.onProgress?.({
        fileName: originalName,
        loadedBytes: clampedSize,
        totalBytes: clampedSize,
        percent: 100,
        phase: 'finalizing',
      });
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.WRITE,
        `households/${params.householdId}/messages/${msgId}`,
      );
    }
    return;
  }

  // Chunked Cloud Sync upload (up to 15 MB)
  const totalChunks = Math.ceil(params.file.size / CLOUD_CHUNK_RAW_BYTES);
  if (totalChunks > 40) {
    throw new Error('File exceeds the 15 MB Cloud Sync limit.');
  }

  const attRef = doc(db, 'households', params.householdId, 'attachments', attId);
  params.onProgress?.({
    fileName: originalName,
    loadedBytes: 0,
    totalBytes: params.file.size,
    percent: 2,
    phase: 'uploading',
  });

  try {
    await setDoc(attRef, {
      id: attId,
      householdId: params.householdId,
      channelId: params.channelId,
      senderId: params.member.id,
      originalName,
      mimeType: mimeType.slice(0, 120),
      sizeBytes: clampedSize,
      isImage,
      dataUrl: '',
      chunkCount: totalChunks,
      createdAt: nowTs,
    });

    let uploadedBytes = 0;
    for (let index = 0; index < totalChunks; index += 1) {
      const start = index * CLOUD_CHUNK_RAW_BYTES;
      const end = Math.min(start + CLOUD_CHUNK_RAW_BYTES, params.file.size);
      const sliceBuf = await params.file.slice(start, end).arrayBuffer();
      const base64Chunk = uint8ArrayToBase64(new Uint8Array(sliceBuf));
      await setDoc(
        doc(db, 'households', params.householdId, 'attachments', attId, 'chunks', String(index)),
        {
          index,
          householdId: params.householdId,
          channelId: params.channelId,
          attachmentId: attId,
          senderId: params.member.id,
          dataBase64: base64Chunk,
          createdAt: nowTs,
        },
      );
      uploadedBytes = end;
      const pct = Math.min(96, Math.max(4, Math.round((uploadedBytes / params.file.size) * 95)));
      params.onProgress?.({
        fileName: originalName,
        loadedBytes: uploadedBytes,
        totalBytes: params.file.size,
        percent: pct,
        phase: 'uploading',
      });
    }

    params.onProgress?.({
      fileName: originalName,
      loadedBytes: params.file.size,
      totalBytes: params.file.size,
      percent: 98,
      phase: 'finalizing',
    });

    // Cache local Object URL immediately for instant preview on the sender's device
    attachmentDataCache.set(attId, URL.createObjectURL(params.file));

    const batch = writeBatch(db);
    batch.set(doc(db, 'households', params.householdId, 'messages', msgId), {
      id: msgId,
      householdId: params.householdId,
      channelId: params.channelId,
      senderId: params.member.id,
      senderName: params.member.name.slice(0, 32),
      senderTone: safeTone(params.member.tone),
      text: cleanCaption,
      attachment: {
        id: attId,
        originalName,
        mimeType: mimeType.slice(0, 120),
        sizeBytes: clampedSize,
        isImage,
        chunkCount: totalChunks,
      },
      replyTo: cleanReply,
      reactions: {},
      createdAt: nowTs,
      updatedAt: nowTs,
      editedAt: null,
      expiresAt,
    });

    batch.update(doc(db, 'households', params.householdId, 'channels', params.channelId), {
      lastMessageAt: nowTs,
      lastMessagePreview: preview,
      lastSenderName: params.member.name.slice(0, 32),
      updatedAt: nowTs,
    });

    await batch.commit();
    params.onProgress?.({
      fileName: originalName,
      loadedBytes: params.file.size,
      totalBytes: params.file.size,
      percent: 100,
      phase: 'finalizing',
    });
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      `households/${params.householdId}/attachments/${attId}`,
    );
  }
}

export async function editCloudMessage(params: {
  householdId: string;
  messageId: string;
  text: string;
}): Promise<void> {
  const cleanText = params.text.trim().slice(0, 4000);
  if (!cleanText) {
    throw new Error('Message cannot be empty.');
  }
  const path = `households/${params.householdId}/messages/${params.messageId}`;
  try {
    await updateDoc(doc(db, 'households', params.householdId, 'messages', params.messageId), {
      text: cleanText,
      editedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudMessage(params: {
  householdId: string;
  message: ChatMessage;
}): Promise<void> {
  const path = `households/${params.householdId}/messages/${params.message.id}`;
  try {
    const attId = params.message.attachment?.id;
    if (attId) {
      // Remove any chunk sub-documents before deleting the parent attachment
      try {
        const chunksSnap = await getDocs(
          query(
            collection(db, 'households', params.householdId, 'attachments', attId, 'chunks'),
            where('attachmentId', '==', attId),
          ),
        );
        if (!chunksSnap.empty) {
          const chunkBatch = writeBatch(db);
          for (const d of chunksSnap.docs) {
            chunkBatch.delete(d.ref);
          }
          await chunkBatch.commit();
        }
      } catch {
        // Ignore if no chunks exist
      }
      const cached = attachmentDataCache.get(attId);
      if (cached && cached.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(cached);
        } catch {
          // Ignore revoke errors
        }
      }
      attachmentDataCache.delete(attId);
    }

    const batch = writeBatch(db);
    batch.delete(doc(db, 'households', params.householdId, 'messages', params.message.id));
    if (attId) {
      batch.delete(doc(db, 'households', params.householdId, 'attachments', attId));
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createCloudRoom(params: {
  householdId: string;
  createdBy: string;
  name: string;
  description: string;
  defaultTtlSeconds: SelfDestructSeconds;
}): Promise<Channel> {
  const cleanName = params.name.trim().slice(0, 48);
  if (!cleanName) throw new Error('Enter a room name.');
  const cleanDesc = params.description.trim().slice(0, 200);
  const channelId = randomId('room');
  const nowTs = serverTimestamp();

  const path = `households/${params.householdId}/channels/${channelId}`;
  try {
    await setDoc(doc(db, 'households', params.householdId, 'channels', channelId), {
      id: channelId,
      householdId: params.householdId,
      type: 'room',
      name: cleanName,
      description: cleanDesc,
      defaultTtlSeconds: params.defaultTtlSeconds,
      participantIds: [],
      createdBy: params.createdBy,
      createdAt: nowTs,
      updatedAt: nowTs,
      lastMessageAt: nowTs,
      lastMessagePreview: 'Room created.',
      lastSenderName: '',
      isSystem: false,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  const now = Date.now();
  return {
    id: channelId,
    type: 'room',
    name: cleanName,
    description: cleanDesc,
    defaultTtlSeconds: params.defaultTtlSeconds,
    participantIds: [],
    createdAt: now,
    lastMessageAt: now,
    lastMessagePreview: 'Room created.',
    lastSenderName: '',
    isSystem: false,
  };
}

export async function openCloudDirectMessage(params: {
  householdId: string;
  currentMember: Member;
  targetMember: Member;
  existingChannels: Channel[];
}): Promise<Channel> {
  const sortedIds = [params.currentMember.id, params.targetMember.id].sort();
  const existing = params.existingChannels.find(
    (ch) =>
      ch.type === 'dm' &&
      ch.participantIds.includes(params.currentMember.id) &&
      ch.participantIds.includes(params.targetMember.id),
  );
  if (existing) return existing;

  const digest = await sha256Hex(`dm:${sortedIds[0]}:${sortedIds[1]}`);
  const channelId = `dm_${digest.slice(0, 24)}`;
  const nowTs = serverTimestamp();
  const channelName = `${params.currentMember.name} & ${params.targetMember.name}`.slice(0, 48);

  const path = `households/${params.householdId}/channels/${channelId}`;
  try {
    await setDoc(doc(db, 'households', params.householdId, 'channels', channelId), {
      id: channelId,
      householdId: params.householdId,
      type: 'dm',
      name: channelName,
      description: 'Direct 1-on-1 family chat.',
      defaultTtlSeconds: 0,
      participantIds: sortedIds,
      createdBy: params.currentMember.id,
      createdAt: nowTs,
      updatedAt: nowTs,
      lastMessageAt: nowTs,
      lastMessagePreview: 'Direct chat started.',
      lastSenderName: '',
      isSystem: false,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  const now = Date.now();
  return {
    id: channelId,
    type: 'dm',
    name: channelName,
    description: 'Direct 1-on-1 family chat.',
    defaultTtlSeconds: 0,
    participantIds: sortedIds,
    createdAt: now,
    lastMessageAt: now,
    lastMessagePreview: 'Direct chat started.',
    lastSenderName: '',
    isSystem: false,
  };
}

export async function updateCloudChannel(params: {
  householdId: string;
  channelId: string;
  defaultTtlSeconds?: SelfDestructSeconds;
  description?: string;
}): Promise<void> {
  const payload: Record<string, unknown> = {updatedAt: serverTimestamp()};
  if (params.defaultTtlSeconds !== undefined) {
    payload.defaultTtlSeconds = params.defaultTtlSeconds;
  }
  if (params.description !== undefined) {
    payload.description = params.description.trim().slice(0, 200);
  }
  const path = `households/${params.householdId}/channels/${params.channelId}`;
  try {
    await updateDoc(doc(db, 'households', params.householdId, 'channels', params.channelId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudChannel(params: {
  householdId: string;
  channelId: string;
}): Promise<void> {
  const path = `households/${params.householdId}/channels/${params.channelId}`;
  try {
    await deleteDoc(doc(db, 'households', params.householdId, 'channels', params.channelId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function setCloudTyping(params: {
  householdId: string;
  channelId: string;
  member: Member;
  isTyping: boolean;
}): Promise<void> {
  try {
    await setDoc(doc(db, 'households', params.householdId, 'typing', params.member.id), {
      memberId: params.member.id,
      householdId: params.householdId,
      channelId: params.channelId,
      memberName: params.member.name.slice(0, 32),
      isTyping: params.isTyping,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal typing update failure
  }
}

export async function runCloudCleanup(params: {
  householdId: string;
  currentUid: string;
  role: 'owner' | 'member';
  payload:
    | {action: 'purge_expired'}
    | {action: 'older_than_days'; days: 1 | 7 | 30}
    | {action: 'clear_room_media'; channelId: string};
}): Promise<{removedCount: number; freedBytes: number}> {
  const path = `households/${params.householdId}/messages`;
  let targetChannelIds: string[] = [];

  if (params.payload.action === 'clear_room_media') {
    targetChannelIds = [params.payload.channelId];
  } else {
    try {
      const [sharedSnap, dmSnap] = await Promise.all([
        getDocs(
          query(
            collection(db, 'households', params.householdId, 'channels'),
            where('type', 'in', ['group', 'room']),
          ),
        ),
        getDocs(
          query(
            collection(db, 'households', params.householdId, 'channels'),
            where('participantIds', 'array-contains', params.currentUid),
          ),
        ),
      ]);
      const idSet = new Set<string>();
      for (const d of sharedSnap.docs) idSet.add(d.id);
      for (const d of dmSnap.docs) idSet.add(d.id);
      targetChannelIds = Array.from(idSet);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `households/${params.householdId}/channels`);
    }
  }

  const now = Date.now();
  const candidates: ChatMessage[] = [];

  for (const chId of targetChannelIds) {
    let snap;
    try {
      snap = await getDocs(
        query(
          collection(db, 'households', params.householdId, 'messages'),
          where('channelId', '==', chId),
        ),
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }

    for (const d of snap.docs) {
      const msg = docToMessage(d.data());
      const canDelete =
        params.role === 'owner' ||
        msg.senderId === params.currentUid ||
        (msg.expiresAt !== null && msg.expiresAt <= now);

      if (!canDelete) continue;

      if (params.payload.action === 'purge_expired') {
        if (msg.expiresAt !== null && msg.expiresAt <= now) {
          candidates.push(msg);
        }
      } else if (params.payload.action === 'older_than_days') {
        const cutoff = now - params.payload.days * 86_400_000;
        if (msg.attachment && msg.createdAt < cutoff) {
          candidates.push(msg);
        }
      } else if (params.payload.action === 'clear_room_media') {
        if (msg.channelId === params.payload.channelId && msg.attachment) {
          candidates.push(msg);
        }
      }
    }
  }

  let removedCount = 0;
  let freedBytes = 0;

  for (const msg of candidates) {
    try {
      await deleteCloudMessage({householdId: params.householdId, message: msg});
      removedCount += 1;
      freedBytes += (msg.attachment?.sizeBytes || 0) + msg.text.length + 120;
    } catch {
      // Skip items that cannot be deleted by non-owners
    }
  }

  return {removedCount, freedBytes};
}

export async function removeCloudMember(params: {
  householdId: string;
  targetMemberId: string;
}): Promise<void> {
  const targetId = params.targetMemberId.trim();
  if (!targetId) {
    throw new Error('Invalid family member ID.');
  }
  const memberPath = `households/${params.householdId}/members/${targetId}`;
  try {
    await deleteDoc(doc(db, 'households', params.householdId, 'members', targetId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, memberPath);
  }
}

export async function toggleCloudReaction(params: {
  householdId: string;
  message: ChatMessage;
  memberId: string;
  emoji: string;
}): Promise<void> {
  if (!(QUICK_REACTION_EMOJIS as readonly string[]).includes(params.emoji)) {
    throw new Error('Unsupported reaction emoji.');
  }
  const nextReactions: Record<string, string[]> = {...(params.message.reactions || {})};
  const currentList = Array.isArray(nextReactions[params.emoji])
    ? [...nextReactions[params.emoji]]
    : [];
  const idx = currentList.indexOf(params.memberId);
  if (idx >= 0) {
    currentList.splice(idx, 1);
  } else {
    currentList.push(params.memberId);
  }
  if (currentList.length === 0) {
    delete nextReactions[params.emoji];
  } else {
    nextReactions[params.emoji] = currentList;
  }

  const msgPath = `households/${params.householdId}/messages/${params.message.id}`;
  try {
    await updateDoc(doc(db, 'households', params.householdId, 'messages', params.message.id), {
      reactions: nextReactions,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, msgPath);
  }
}

export async function updateCloudPinnedNote(params: {
  householdId: string;
  channelId: string;
  memberName: string;
  text: string | null;
}): Promise<void> {
  const clean = typeof params.text === 'string' ? params.text.trim().slice(0, 600) : '';
  const pinnedNote: PinnedNote | null = clean
    ? {
        text: clean,
        updatedBy: (params.memberName || 'Family').trim().slice(0, 32) || 'Family',
        updatedAt: Date.now(),
      }
    : null;
  const chPath = `households/${params.householdId}/channels/${params.channelId}`;
  try {
    await updateDoc(doc(db, 'households', params.householdId, 'channels', params.channelId), {
      pinnedNote,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, chPath);
  }
}

export async function updateCloudProfile(params: {
  householdId: string;
  uid: string;
  name: string;
  tone: AvatarTone;
}): Promise<void> {
  const cleanName = params.name.trim().slice(0, 32);
  if (!cleanName) {
    throw new Error('Display name must be between 1 and 32 characters.');
  }
  const cleanTone = safeTone(params.tone);
  const nowTs = serverTimestamp();
  const batch = writeBatch(db);
  batch.update(doc(db, 'households', params.householdId, 'members', params.uid), {
    name: cleanName,
    tone: cleanTone,
    updatedAt: nowTs,
  });
  batch.set(
    doc(db, 'users', params.uid),
    {
      uid: params.uid,
      activeHouseholdId: params.householdId,
      displayName: cleanName,
      tone: cleanTone,
      updatedAt: nowTs,
    },
    {merge: true},
  );
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `households/${params.householdId}/members/${params.uid}`,
    );
  }
}

// ============================================================================
// CLOUD SYNC VOICE & VIDEO CALL SIGNALING (Firestore + WebRTC)
// ============================================================================

export async function refreshCloudCalls(
  householdId: string,
  currentUid: string,
): Promise<Record<string, ActiveCallInfo>> {
  const result: Record<string, ActiveCallInfo> = {};
  const [sharedSnap, dmSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, 'households', householdId, 'calls'),
        where('channelType', 'in', ['group', 'room']),
      ),
    ),
    getDocs(
      query(
        collection(db, 'households', householdId, 'calls'),
        where('allowedMemberIds', 'array-contains', currentUid),
      ),
    ),
  ]);

  for (const d of sharedSnap.docs) {
    const parsed = docToCallSession(d.data(), {
      skipStaleCheck: d.metadata.hasPendingWrites,
      estimatedUpdatedAt: d.get('updatedAt', {serverTimestamps: 'estimate'}),
    });
    if (parsed && parsed.channelType !== 'dm') {
      result[parsed.channelId] = parsed;
    }
  }
  for (const d of dmSnap.docs) {
    const parsed = docToCallSession(d.data(), {
      skipStaleCheck: d.metadata.hasPendingWrites,
      estimatedUpdatedAt: d.get('updatedAt', {serverTimestamps: 'estimate'}),
    });
    if (parsed && parsed.allowedMemberIds?.includes(currentUid)) {
      result[parsed.channelId] = parsed;
    }
  }
  return result;
}

export async function startOrJoinCloudCall(params: {
  householdId: string;
  channel: Channel;
  member: Member;
  mode: CallMediaMode;
  muted: boolean;
  cameraOff: boolean;
}): Promise<ActiveCallInfo> {
  const callRef = doc(db, 'households', params.householdId, 'calls', params.channel.id);
  const snap = await getDoc(callRef);
  const now = Date.now();
  const existing = snap.exists() ? docToCallSession(snap.data()) : null;

  const allowedMemberIds =
    params.channel.type === 'dm' ? [...params.channel.participantIds].slice(0, 2) : [];

  const participantEntry: CallParticipant = {
    memberId: params.member.id,
    memberName: params.member.name.slice(0, 32),
    memberTone: safeTone(params.member.tone),
    joinedAt: now,
    muted: params.muted,
    cameraOff: params.cameraOff,
    screenSharing: false,
  };

  const otherLiveParticipants = existing
    ? existing.participants.filter((p) => p.memberId !== params.member.id)
    : [];

  let nextCall: ActiveCallInfo;
  const shouldStartFresh = !existing || otherLiveParticipants.length === 0;

  if (shouldStartFresh) {
    nextCall = {
      channelId: params.channel.id,
      channelName: params.channel.name.slice(0, 48),
      channelType: params.channel.type,
      mode: params.mode,
      startedById: params.member.id,
      startedByName: params.member.name.slice(0, 32),
      startedAt: now,
      lastHeartbeatAt: now,
      allowedMemberIds,
      participants: [participantEntry],
    };
  } else {
    if (otherLiveParticipants.length >= MAX_CALL_PARTICIPANTS) {
      throw new Error(`Calls support up to ${MAX_CALL_PARTICIPANTS} family members at once.`);
    }
    const existingSelf = existing.participants.find((p) => p.memberId === params.member.id);
    nextCall = {
      ...existing,
      mode: params.mode === 'video' ? 'video' : existing.mode,
      lastHeartbeatAt: now,
      allowedMemberIds:
        existing.allowedMemberIds && existing.allowedMemberIds.length > 0
          ? existing.allowedMemberIds
          : allowedMemberIds,
      participants: [
        ...otherLiveParticipants,
        {
          ...participantEntry,
          joinedAt: existingSelf?.joinedAt ?? now,
        },
      ],
    };
  }

  if (snap.exists() && !shouldStartFresh) {
    await updateDoc(callRef, {
      mode: nextCall.mode,
      participants: nextCall.participants,
      lastHeartbeatAt: now,
      updatedAt: serverTimestamp(),
    });
  } else {
    if (snap.exists()) {
      await deleteDoc(callRef).catch(() => {});
    }
    await setDoc(callRef, {
      id: params.channel.id,
      householdId: params.householdId,
      channelId: params.channel.id,
      channelName: nextCall.channelName,
      channelType: nextCall.channelType,
      mode: nextCall.mode,
      startedById: nextCall.startedById,
      startedByName: nextCall.startedByName,
      startedAt: nextCall.startedAt,
      lastHeartbeatAt: now,
      allowedMemberIds,
      participants: nextCall.participants,
      updatedAt: serverTimestamp(),
    });
  }

  return nextCall;
}

export async function heartbeatCloudCall(params: {
  householdId: string;
  channelId: string;
}): Promise<void> {
  const callRef = doc(db, 'households', params.householdId, 'calls', params.channelId);
  try {
    await updateDoc(callRef, {
      lastHeartbeatAt: Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Call doc may have already ended
  }
}

export async function updateCloudCallMedia(params: {
  householdId: string;
  channelId: string;
  memberId: string;
  muted?: boolean;
  cameraOff?: boolean;
  screenSharing?: boolean;
}): Promise<void> {
  const callRef = doc(db, 'households', params.householdId, 'calls', params.channelId);
  const snap = await getDoc(callRef);
  if (!snap.exists()) return;
  const existing = docToCallSession(snap.data());
  if (!existing) return;

  let changed = false;
  const nextParticipants = existing.participants.map((p) => {
    if (p.memberId !== params.memberId) return p;
    changed = true;
    return {
      ...p,
      muted: params.muted !== undefined ? params.muted : p.muted,
      cameraOff: params.cameraOff !== undefined ? params.cameraOff : p.cameraOff,
      screenSharing:
        params.screenSharing !== undefined ? params.screenSharing : p.screenSharing,
    };
  });
  if (!changed) return;

  const upgradedMode: CallMediaMode =
    nextParticipants.some((p) => !p.cameraOff || p.screenSharing) ? 'video' : existing.mode;

  await updateDoc(callRef, {
    mode: upgradedMode,
    participants: nextParticipants,
    lastHeartbeatAt: Date.now(),
    updatedAt: serverTimestamp(),
  });
}

export async function leaveCloudCall(params: {
  householdId: string;
  channelId: string;
  memberId: string;
}): Promise<void> {
  const callRef = doc(db, 'households', params.householdId, 'calls', params.channelId);
  try {
    const snap = await getDoc(callRef);
    if (!snap.exists()) return;
    const existing = docToCallSession(snap.data());
    if (!existing) {
      await deleteDoc(callRef);
      return;
    }
    const remaining = existing.participants.filter((p) => p.memberId !== params.memberId);
    const shouldEndCall =
      remaining.length === 0 || (existing.participants.length >= 2 && remaining.length <= 1);
    if (shouldEndCall) {
      // Delete the call document FIRST so both devices end immediately without a lingering doc window
      await deleteDoc(callRef);
      // Clean up any lingering signaling docs afterward (best-effort)
      try {
        const sigSnap = await getDocs(
          query(
            collection(db, 'households', params.householdId, 'calls', params.channelId, 'signals'),
            where('toMemberId', '==', params.memberId),
          ),
        );
        if (!sigSnap.empty) {
          const batch = writeBatch(db);
          for (const d of sigSnap.docs) batch.delete(d.ref);
          await batch.commit();
        }
      } catch {
        // Ignore non-fatal signal cleanup errors
      }
    } else {
      await updateDoc(callRef, {
        participants: remaining,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-fatal call leave failure
  }
}

export async function declineCloudCall(params: {
  householdId: string;
  channel: Channel;
}): Promise<void> {
  if (params.channel.type !== 'dm') return;
  const callRef = doc(db, 'households', params.householdId, 'calls', params.channel.id);
  try {
    const snap = await getDoc(callRef);
    if (!snap.exists()) return;
    const existing = docToCallSession(snap.data());
    if (existing && existing.participants.length <= 1) {
      await deleteDoc(callRef);
    }
  } catch {
    // Ignore non-fatal decline failure
  }
}

export async function sendCloudCallSignal(params: {
  householdId: string;
  channelId: string;
  fromMemberId: string;
  toMemberId: string;
  kind: CallSignalKind;
  data: unknown;
}): Promise<void> {
  const sigId = randomId('sig');
  const payloadJson = JSON.stringify(params.data).slice(0, 31000);
  await setDoc(
    doc(db, 'households', params.householdId, 'calls', params.channelId, 'signals', sigId),
    {
      id: sigId,
      householdId: params.householdId,
      channelId: params.channelId,
      fromMemberId: params.fromMemberId,
      toMemberId: params.toMemberId,
      kind: params.kind,
      payloadJson,
      createdAt: serverTimestamp(),
    },
  );
}

export function subscribeCloudCallSignals(
  householdId: string,
  channelId: string,
  currentUid: string,
  onSignal: (signal: CallSignalPayload) => void,
): () => void {
  const processed = new Set<string>();
  const q = query(
    collection(db, 'households', householdId, 'calls', channelId, 'signals'),
    where('toMemberId', '==', currentUid),
  );

  return onSnapshot(
    q,
    (snap) => {
      const freshDocs = snap.docChanges()
        .filter((change) => change.type === 'added' && !processed.has(change.doc.id))
        .map((change) => {
          const d = change.doc;
          const raw = d.data();
          return {
            docRef: d.ref,
            id: d.id,
            raw,
            createdAt: toEpochMs(raw.createdAt, Date.now()),
          };
        })
        .sort((a, b) => a.createdAt - b.createdAt);

      for (const item of freshDocs) {
        processed.add(item.id);
        try {
          const parsedData = JSON.parse(String(item.raw.payloadJson || '{}'));
          onSignal({
            id: item.id,
            channelId,
            fromMemberId: String(item.raw.fromMemberId || ''),
            toMemberId: String(item.raw.toMemberId || ''),
            kind: item.raw.kind as CallSignalKind,
            data: parsedData,
            createdAt: item.createdAt,
          });
        } catch {
          // Ignore malformed signal payload
        }
        // Delete consumed signal doc so Firestore stays tidy
        void deleteDoc(item.docRef).catch(() => {});
      }
    },
    (error) => {
      console.warn('[Howl Cloud] Call signal listener error:', channelId, error);
    },
  );
}
