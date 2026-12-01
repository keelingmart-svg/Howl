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
import type {
  AttachmentMeta,
  AvatarTone,
  Channel,
  ChatMessage,
  GalleryItem,
  Member,
  SelfDestructSeconds,
  StorageRoomBreakdown,
  StorageStats,
} from '../shared/types';
import {formatVoicePreviewLabel, isAudioAttachment} from './audio';
import {OperationType, auth, db, googleProvider, handleFirestoreError} from './firebase';

const VALID_TONES: AvatarTone[] = ['pine', 'ochre', 'plum', 'slate', 'moss', 'berry'];
const MAX_DATA_URL_LENGTH = 660000;
const MAX_ATTACHMENT_BYTES = 490000;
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
  onNewMessage?: (message: ChatMessage, channel: Channel | null) => void;
  onConnectionState?: (connected: boolean) => void;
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
  };
}

function buildAttachmentMeta(raw: unknown): AttachmentMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : '';
  if (!id) return null;
  const cachedDataUrl = attachmentDataCache.get(id) || '';
  return {
    id,
    originalName: String(obj.originalName || 'Attachment'),
    mimeType: String(obj.mimeType || 'application/octet-stream'),
    sizeBytes: Number(obj.sizeBytes) || 0,
    isImage: Boolean(obj.isImage),
    downloadUrl: cachedDataUrl,
  };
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
    createdAt: toEpochMs(data.createdAt, Date.now()),
    editedAt: data.editedAt ? toEpochMs(data.editedAt) : null,
    expiresAt: typeof data.expiresAt === 'number' && data.expiresAt > 0 ? data.expiresAt : null,
  };
}

async function fetchAttachmentDataUrl(householdId: string, attachmentId: string): Promise<string | null> {
  if (attachmentDataCache.has(attachmentId)) {
    return attachmentDataCache.get(attachmentId) || null;
  }
  const existingReq = attachmentPendingRequests.get(attachmentId);
  if (existingReq) return existingReq;

  const path = `households/${householdId}/attachments/${attachmentId}`;
  const req = (async () => {
    try {
      const snap = await getDoc(doc(db, 'households', householdId, 'attachments', attachmentId));
      if (!snap.exists()) return null;
      const dataUrl = String(snap.data()?.dataUrl || '');
      if (dataUrl) {
        attachmentDataCache.set(attachmentId, dataUrl);
        return dataUrl;
      }
      return null;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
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

  batch.set(doc(db, 'users', uid), {
    uid,
    activeHouseholdId: householdId,
    displayName: cleanMemberName,
    tone,
    updatedAt: nowTs,
  });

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
      batch.set(userRef, {
        uid,
        activeHouseholdId: householdId,
        displayName: cleanMemberName,
        tone,
        updatedAt: nowTs,
      });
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
      batch.set(userRef, {
        uid,
        activeHouseholdId: householdId,
        displayName: cleanMemberName,
        tone,
        updatedAt: nowTs,
      });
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
    await setDoc(doc(db, 'users', uid), {
      uid,
      activeHouseholdId: '',
      displayName: (displayName || 'Family Member').slice(0, 32),
      tone: safeTone(tone),
      updatedAt: serverTimestamp(),
    });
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
  let latestRawMessages: ChatMessage[] = [];
  let initialMessagesLoaded = false;
  const seenMessageIds = new Set<string>();
  let unmounted = false;

  const emitMessagesAndDerived = () => {
    if (unmounted) return;
    const now = Date.now();
    const visibleMessages = latestRawMessages
      .filter((m) => !m.expiresAt || m.expiresAt > now)
      .map((m) => {
        if (m.attachment && !m.attachment.downloadUrl) {
          const cached = attachmentDataCache.get(m.attachment.id);
          if (cached) {
            return {...m, attachment: {...m.attachment, downloadUrl: cached}};
          }
        }
        return m;
      });

    const grouped: Record<string, ChatMessage[]> = {};
    for (const msg of visibleMessages) {
      if (!grouped[msg.channelId]) grouped[msg.channelId] = [];
      grouped[msg.channelId].push(msg);
    }
    for (const list of Object.values(grouped)) {
      list.sort((a, b) => a.createdAt - b.createdAt);
    }

    callbacks.onMessagesByChannel(grouped);
    const {storage, gallery} = computeCloudStorageAndGallery(latestChannels, visibleMessages);
    callbacks.onStorage(storage);
    callbacks.onGallery(gallery);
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
      callbacks.onMembers(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, membersPath);
    },
  );

  const channelsPath = `households/${householdId}/channels`;
  const unsubChannels = onSnapshot(
    query(collection(db, 'households', householdId, 'channels'), where('householdId', '==', householdId)),
    (snap) => {
      callbacks.onConnectionState?.(true);
      const list = snap.docs
        .map((d) => docToChannel(d.data()))
        .filter((ch) => ch.type !== 'dm' || ch.participantIds.includes(currentUid))
        .sort((a, b) => {
          if (a.isSystem && !b.isSystem) return -1;
          if (!a.isSystem && b.isSystem) return 1;
          return b.lastMessageAt - a.lastMessageAt;
        });
      latestChannels = list;
      callbacks.onChannels(list);
      emitMessagesAndDerived();
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, channelsPath);
    },
  );

  const messagesPath = `households/${householdId}/messages`;
  const unsubMessages = onSnapshot(
    query(collection(db, 'households', householdId, 'messages'), where('householdId', '==', householdId)),
    (snap) => {
      callbacks.onConnectionState?.(true);
      const mapped = snap.docs.map((d) => docToMessage(d.data()));
      const newlyAdded: ChatMessage[] = [];
      for (const msg of mapped) {
        if (initialMessagesLoaded && !seenMessageIds.has(msg.id)) {
          newlyAdded.push(msg);
        }
        seenMessageIds.add(msg.id);
      }
      initialMessagesLoaded = true;
      latestRawMessages = mapped;
      emitMessagesAndDerived();

      // Hydrate any missing attachment payloads asynchronously
      const missingAttIds = mapped
        .filter((m) => m.attachment && !attachmentDataCache.has(m.attachment.id))
        .map((m) => m.attachment!.id);
      if (missingAttIds.length > 0) {
        void Promise.all(missingAttIds.map((id) => fetchAttachmentDataUrl(householdId, id))).then(
          () => {
            emitMessagesAndDerived();
          },
        );
      }

      if (callbacks.onNewMessage && newlyAdded.length > 0) {
        for (const msg of newlyAdded) {
          const ch = latestChannels.find((c) => c.id === msg.channelId) || null;
          callbacks.onNewMessage(msg, ch);
        }
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, messagesPath);
    },
  );

  const typingPath = `households/${householdId}/typing`;
  const unsubTyping = onSnapshot(
    query(collection(db, 'households', householdId, 'typing'), where('householdId', '==', householdId)),
    (snap) => {
      const now = Date.now();
      const map: Record<string, Record<string, string>> = {};
      for (const d of snap.docs) {
        const data = d.data();
        const updatedAt = toEpochMs(data.updatedAt, 0);
        if (!data.isTyping || now - updatedAt > TYPING_WINDOW_MS) continue;
        const chId = String(data.channelId || '');
        const memberId = String(data.memberId || '');
        const memberName = String(data.memberName || '');
        if (!chId || !memberId || !memberName) continue;
        if (!map[chId]) map[chId] = {};
        map[chId][memberId] = memberName;
      }
      callbacks.onTyping(map);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, typingPath);
    },
  );

  // Re-evaluate expiring messages every 5 seconds in memory
  const expiryTimer = window.setInterval(() => {
    emitMessagesAndDerived();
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
    unsubChannels();
    unsubMessages();
    unsubTyping();
  };
}

export async function sendCloudMessage(params: {
  householdId: string;
  channelId: string;
  member: Member;
  text: string;
  ttlSeconds: SelfDestructSeconds;
}): Promise<void> {
  const cleanText = params.text.trim().slice(0, 4000);
  if (!cleanText) {
    throw new Error('Message cannot be empty.');
  }

  const msgId = randomId('msg');
  const nowTs = serverTimestamp();
  const expiresAt = params.ttlSeconds > 0 ? Date.now() + params.ttlSeconds * 1000 : null;
  const preview = cleanText.replace(/\s+/g, ' ').slice(0, 140);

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
}> {
  const originalDataUrl = await fileToDataUrl(file);
  if (originalDataUrl.length <= MAX_DATA_URL_LENGTH && file.size <= MAX_ATTACHMENT_BYTES) {
    return {
      dataUrl: originalDataUrl,
      mimeType: file.type || 'image/jpeg',
      sizeBytes: file.size,
    };
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode photo for Cloud Sync compression.'));
    el.src = originalDataUrl;
  });

  const maxDims = [1280, 960, 720, 540];
  const qualities = [0.8, 0.68, 0.54, 0.4];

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

  throw new Error('This photo is too large for Cloud Sync even after compression. Try a smaller image.');
}

export async function uploadCloudAttachment(params: {
  householdId: string;
  channelId: string;
  member: Member;
  file: File;
  caption: string;
  ttlSeconds: SelfDestructSeconds;
}): Promise<void> {
  const isImage = params.file.type.startsWith('image/');
  const isAudio = !isImage && isAudioAttachment(params.file.type, params.file.name);
  let dataUrl = '';
  let mimeType = params.file.type || 'application/octet-stream';
  let sizeBytes = params.file.size;

  if (isImage) {
    const compressed = await compressImageForCloud(params.file);
    dataUrl = compressed.dataUrl;
    mimeType = compressed.mimeType;
    sizeBytes = compressed.sizeBytes;
  } else {
    if (params.file.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        isAudio
          ? 'Voice message is too long for Cloud Sync (max ~2 minutes). Try a shorter recording.'
          : 'Cloud Sync supports non-image files up to 480 KB. Switch to optional Home Server mode for larger local files.',
      );
    }
    dataUrl = await fileToDataUrl(params.file);
    if (dataUrl.length > MAX_DATA_URL_LENGTH) {
      throw new Error(
        isAudio
          ? 'Voice message exceeded Cloud Sync size limit. Try a slightly shorter recording.'
          : 'Selected file exceeds Cloud Sync attachment size limit.',
      );
    }
  }

  const attId = randomId('att');
  const msgId = randomId('msg');
  const cleanCaption = params.caption.trim().slice(0, 4000);
  const originalName = (
    params.file.name || (isImage ? 'photo.jpg' : isAudio ? 'voice-note.webm' : 'file')
  ).slice(0, 160);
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

  attachmentDataCache.set(attId, dataUrl);

  const batch = writeBatch(db);
  batch.set(doc(db, 'households', params.householdId, 'attachments', attId), {
    id: attId,
    householdId: params.householdId,
    channelId: params.channelId,
    senderId: params.member.id,
    originalName,
    mimeType: mimeType.slice(0, 120),
    sizeBytes: Math.max(0, Math.min(Math.round(sizeBytes), 700000)),
    isImage,
    dataUrl,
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
      sizeBytes: Math.max(0, Math.min(Math.round(sizeBytes), 700000)),
      isImage,
    },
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
    const batch = writeBatch(db);
    batch.delete(doc(db, 'households', params.householdId, 'messages', params.message.id));
    if (params.message.attachment?.id) {
      batch.delete(
        doc(db, 'households', params.householdId, 'attachments', params.message.attachment.id),
      );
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
  let snap;
  try {
    snap = await getDocs(
      query(
        collection(db, 'households', params.householdId, 'messages'),
        where('householdId', '==', params.householdId),
      ),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }

  const now = Date.now();
  const candidates: ChatMessage[] = [];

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
