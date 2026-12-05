import 'dotenv/config';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';
import express from 'express';
import type {NextFunction, Request, Response} from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import {WebSocketServer} from 'ws';
import type {WebSocket} from 'ws';
import {QUICK_REACTION_EMOJIS} from './src/shared/types.ts';
import type {
  ActiveCallInfo,
  AppStateResponse,
  AttachmentMeta,
  AuthStatusResponse,
  AvatarTone,
  CallMediaMode,
  CallParticipant,
  CallSignalKind,
  Channel,
  ChatMessage,
  GalleryItem,
  InstallerPackageInfo,
  InstallerPackageKind,
  Member,
  MessageReplyRef,
  NetworkInfo,
  SearchMessageHit,
  SelfDestructSeconds,
  StandaloneInstallersInfo,
  StorageRoomBreakdown,
  StorageStats,
  WsServerEvent,
} from './src/shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const LAN_ONLY_MODE = String(process.env.LAN_ONLY_MODE || '').toLowerCase() === 'true';
const ENABLE_LOCAL_HTTPS = String(process.env.ENABLE_LOCAL_HTTPS || '').toLowerCase() === 'true';
const ENV_PASSCODE = (process.env.HOUSEHOLD_PASSCODE || '').trim();
const ENV_SESSION_SECRET = (process.env.SESSION_SECRET || '').trim();

const DATA_DIR = process.env.HOWL_DATA_DIR
  ? path.resolve(process.env.HOWL_DATA_DIR)
  : path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const UPLOAD_CHUNKS_DIR = path.resolve(DATA_DIR, 'upload-chunks');
const INSTALLERS_DIR = path.resolve(DATA_DIR, 'installers');
const RELEASE_DIR = path.resolve(__dirname, 'release');
const STATE_FILE = path.resolve(DATA_DIR, 'howl-state.json');
const CERTS_DIR = process.env.HOWL_CERTS_DIR
  ? path.resolve(process.env.HOWL_CERTS_DIR)
  : path.resolve(__dirname, 'certs');
const DIST_DIR = process.env.HOWL_DIST_DIR
  ? path.resolve(process.env.HOWL_DIST_DIR)
  : path.resolve(__dirname, 'dist');
const DEFAULT_CERT_FILE = path.resolve(CERTS_DIR, 'howl-lan.pem');
const DEFAULT_KEY_FILE = path.resolve(CERTS_DIR, 'howl-lan-key.pem');
const DEFAULT_CA_FILE = path.resolve(CERTS_DIR, 'howl-rootCA.pem');

const MAX_HOME_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB per file on local Home Server
const UPLOAD_CHUNK_TARGET_BYTES = 4 * 1024 * 1024; // 4 MB chunks for large LAN uploads
const MAX_UPLOAD_CHUNK_BYTES = 6 * 1024 * 1024;
const MAX_UPLOAD_CHUNKS = 200;
const MAX_CALL_PARTICIPANTS = 6;

fs.mkdirSync(UPLOADS_DIR, {recursive: true});
fs.mkdirSync(UPLOAD_CHUNKS_DIR, {recursive: true});
fs.mkdirSync(INSTALLERS_DIR, {recursive: true});

function loadLocalHttpsCredentials(): {cert: Buffer; key: Buffer} | null {
  if (!ENABLE_LOCAL_HTTPS) return null;
  if (
    !DEFAULT_CERT_FILE.startsWith(CERTS_DIR + path.sep) ||
    !DEFAULT_KEY_FILE.startsWith(CERTS_DIR + path.sep)
  ) {
    return null;
  }
  try {
    if (fs.existsSync(DEFAULT_CERT_FILE) && fs.existsSync(DEFAULT_KEY_FILE)) {
      return {
        cert: fs.readFileSync(DEFAULT_CERT_FILE),
        key: fs.readFileSync(DEFAULT_KEY_FILE),
      };
    }
  } catch (err) {
    console.warn('Local HTTPS certificates could not be loaded, falling back to HTTP:', err);
  }
  return null;
}

const LOCAL_HTTPS_CREDS = loadLocalHttpsCredentials();
const SERVER_HTTPS_ENABLED = LOCAL_HTTPS_CREDS !== null;

function hasLocalCaCert(): boolean {
  if (!DEFAULT_CA_FILE.startsWith(CERTS_DIR + path.sep)) return false;
  try {
    return fs.existsSync(DEFAULT_CA_FILE);
  } catch {
    return false;
  }
}

interface StoredAttachment {
  id: string;
  storedName: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
}

interface StoredMessage {
  id: string;
  channelId: string;
  senderId: string;
  senderName: string;
  senderTone: AvatarTone;
  text: string;
  attachment: StoredAttachment | null;
  createdAt: number;
  editedAt?: number | null;
  expiresAt: number | null;
  replyTo?: MessageReplyRef | null;
  reactions?: Record<string, string[]>;
}

interface StoredMember {
  id: string;
  name: string;
  tone: AvatarTone;
  lastSeenAt: number;
  joinedAt: number;
}

interface PersistedState {
  householdName: string;
  passcodeHash: string | null;
  passcodeSalt: string | null;
  sessionSecret?: string;
  githubRepo?: string;
  members: StoredMember[];
  channels: Channel[];
  messages: StoredMessage[];
}

const VALID_TONES: AvatarTone[] = ['pine', 'ochre', 'plum', 'slate', 'moss', 'berry'];
const VALID_TTL_VALUES: SelfDestructSeconds[] = [0, 60, 3600, 86400, 604800];
const SAFE_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

function hashPasscode(passcode: string, saltHex: string): string {
  return crypto.scryptSync(passcode, saltHex, 64).toString('hex');
}

function verifyPasscodeHash(passcode: string, saltHex: string, expectedHashHex: string): boolean {
  const derived = crypto.scryptSync(passcode, saltHex, 64);
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

const ENV_PASSCODE_SALT = ENV_PASSCODE ? crypto.randomBytes(16).toString('hex') : '';
const ENV_PASSCODE_HASH = ENV_PASSCODE ? hashPasscode(ENV_PASSCODE, ENV_PASSCODE_SALT) : '';

function createInitialState(): PersistedState {
  const now = Date.now();
  return {
    householdName: 'Our Home',
    passcodeHash: null,
    passcodeSalt: null,
    members: [],
    channels: [
      {
        id: 'family-hearth',
        type: 'group',
        name: 'Family Hearth',
        description: 'Everyone at home — daily updates, photos, and quick check-ins.',
        defaultTtlSeconds: 0,
        participantIds: [],
        createdAt: now,
        lastMessageAt: now,
        lastMessagePreview: 'Ready for your first family message',
        lastSenderName: '',
        isSystem: true,
      },
      {
        id: 'room-groceries',
        type: 'room',
        name: 'Groceries',
        description: 'Pantry reminders, dinner plans, and shopping lists.',
        defaultTtlSeconds: 604800,
        participantIds: [],
        createdAt: now,
        lastMessageAt: now - 1000,
        lastMessagePreview: 'Messages auto-clear after 7 days',
        lastSenderName: '',
      },
      {
        id: 'room-media',
        type: 'room',
        name: 'Media & Files',
        description: 'Drop household photos, recipes, PDFs, and shared clips across devices.',
        defaultTtlSeconds: 0,
        participantIds: [],
        createdAt: now,
        lastMessageAt: now - 2000,
        lastMessagePreview: 'Share photos or files up to 500 MB over Wi-Fi',
        lastSenderName: '',
      },
    ],
    messages: [],
  };
}

function loadState(): PersistedState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as PersistedState;
      if (parsed && Array.isArray(parsed.channels) && Array.isArray(parsed.messages)) {
        return parsed;
      }
    }
  } catch (err) {
    console.error('Failed to read existing state, initializing fresh local store:', err);
  }
  const initial = createInitialState();
  saveState(initial);
  return initial;
}

let lastSavedStateBytes = 0;

function sleepSyncMs(ms: number): void {
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // Fallback brief spin-wait
    }
  }
}

function saveState(nextState: PersistedState): void {
  const serialized = JSON.stringify(nextState, null, 2);
  lastSavedStateBytes = Buffer.byteLength(serialized, 'utf-8');
  const tmpPath = `${STATE_FILE}.${crypto.randomBytes(6).toString('hex')}.tmp`;

  try {
    fs.writeFileSync(tmpPath, serialized, 'utf-8');
    let renamed = false;
    let lastRenameErr: unknown = null;

    // Windows 11 NTFS / Defender can transiently lock state.json during rapid messages
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.renameSync(tmpPath, STATE_FILE);
        renamed = true;
        break;
      } catch (err) {
        lastRenameErr = err;
        const code = (err as NodeJS.ErrnoException)?.code || '';
        if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
          sleepSyncMs(20 * (attempt + 1));
          continue;
        }
        break;
      }
    }

    if (!renamed) {
      // Safe fallback: write directly to state.json and remove stray tmp file
      fs.writeFileSync(STATE_FILE, serialized, 'utf-8');
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore stray tmp cleanup error
      }
      if (lastRenameErr) {
        console.warn(
          'Howl state rename fell back to direct write after lock:',
          (lastRenameErr as NodeJS.ErrnoException)?.code || lastRenameErr,
        );
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore stray tmp cleanup error
    }
    console.error('Howl failed to persist state.json (keeping in-memory state alive):', err);
  }
}

const state: PersistedState = loadState();
if (!state.sessionSecret) {
  state.sessionSecret = crypto.randomBytes(32).toString('hex');
  saveState(state);
}
let activeSessionSecret = state.sessionSecret;
function getSigningKey(): string {
  return ENV_SESSION_SECRET ? `${ENV_SESSION_SECRET}:${activeSessionSecret}` : activeSessionSecret;
}
function rotateSessionSecret(): void {
  activeSessionSecret = crypto.randomBytes(32).toString('hex');
  state.sessionSecret = activeSessionSecret;
}

// Track active WebSocket connections per member for real-time presence & liveness
interface ClientConn {
  ws: WebSocket;
  memberId: string | null;
  isAlive: boolean;
}
const activeClients = new Set<ClientConn>();

// Authoritative active WebRTC call state per channel (Home Server mode)
const activeCalls = new Map<string, ActiveCallInfo>();

// Track in-flight chunked file uploads (up to 500 MB) on disk
interface ChunkUploadSession {
  uploadId: string;
  channelId: string;
  memberId: string;
  originalName: string;
  mimeType: string;
  totalBytes: number;
  totalChunks: number;
  receivedBytes: number;
  receivedChunks: Set<number>;
  text: string;
  ttlSeconds: SelfDestructSeconds;
  replyToId: string | null;
  createdAt: number;
}
const chunkUploadSessions = new Map<string, ChunkUploadSession>();

function cleanupChunkSessionDir(uploadId: string): void {
  if (!/^[a-f0-9-]{8,64}$/i.test(uploadId)) return;
  const sessionDir = path.resolve(UPLOAD_CHUNKS_DIR, uploadId);
  if (!sessionDir.startsWith(UPLOAD_CHUNKS_DIR + path.sep)) return;
  try {
    if (fs.existsSync(sessionDir)) {
      fs.rmSync(sessionDir, {recursive: true, force: true});
    }
  } catch {
    // Ignore temp chunk cleanup errors
  }
}

// Sweep stale abandoned chunk uploads every 15 minutes
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [uploadId, session] of chunkUploadSessions.entries()) {
    if (session.createdAt < cutoff) {
      chunkUploadSessions.delete(uploadId);
      cleanupChunkSessionDir(uploadId);
    }
  }
}, 15 * 60 * 1000);

// Simple per-IP rate limiter for passcode unlock attempts
const authAttempts = new Map<string, {count: number; resetAt: number}>();
function checkAuthRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = authAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    authAttempts.set(ip, {count: 1, resetAt: now + 10 * 60 * 1000});
    return true;
  }
  entry.count += 1;
  return entry.count <= 25;
}
function resetAuthRateLimit(ip: string): void {
  authAttempts.delete(ip);
}

function normalizeIp(rawIp: string | undefined): string {
  if (!rawIp) return 'unknown';
  return rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;
}

function isPrivateIp(ip: string): boolean {
  if (!ip || ip === 'unknown') return false;
  if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('127.')) return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1]);
    if (second >= 16 && second <= 31) return true;
  }
  const lower = ip.toLowerCase();
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
    return true;
  }
  return false;
}

function getLocalLanUrls(): string[] {
  const scheme = SERVER_HTTPS_ENABLED ? 'https' : 'http';
  const rawIps: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family === 'IPv4' && !addr.internal && isPrivateIp(addr.address)) {
        if (!rawIps.includes(addr.address)) {
          rawIps.push(addr.address);
        }
      }
    }
  }
  // Prefer typical home router subnets (192.168.x.x) first
  rawIps.sort((a, b) => {
    const rank = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
    return rank(a) - rank(b);
  });
  const urls = rawIps.map((ip) => `${scheme}://${ip}:${PORT}`);
  if (urls.length === 0) {
    urls.push(`${scheme}://localhost:${PORT}`);
  }
  return urls;
}

function getNetworkInfo(req: Request): NetworkInfo {
  const clientIp = normalizeIp(req.socket.remoteAddress);
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const protocol: 'http' | 'https' =
    SERVER_HTTPS_ENABLED || forwardedProto === 'https' ? 'https' : 'http';
  return {
    lanOnlyMode: LAN_ONLY_MODE,
    clientIp,
    isPrivateClient: isPrivateIp(clientIp),
    port: PORT,
    protocol,
    httpsEnabled: SERVER_HTTPS_ENABLED,
    caCertAvailable: SERVER_HTTPS_ENABLED && hasLocalCaCert(),
    localUrls: getLocalLanUrls(),
    hostname: os.hostname(),
    passcodeSource: ENV_PASSCODE ? 'env' : state.passcodeHash ? 'claimed' : 'unconfigured',
  };
}

function normalizeGithubRepoSlug(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let candidate = trimmed
    .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
    .replace(/^github\.com\//i, '')
    .replace(/\.git$/i, '');
  // Keep only owner/repo if user pasted a full /releases or /actions URL
  const segments = candidate.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  const slug = `${segments[0]}/${segments[1]}`;
  if (slug.includes('..')) return null;
  if (!/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(slug)) {
    return null;
  }
  return slug;
}

const ENV_RELEASES_REPO = normalizeGithubRepoSlug(process.env.HOWL_RELEASES_REPO || '') || '';

const INSTALLER_TARGET_FILENAMES: Record<InstallerPackageKind, string> = {
  'android-apk': 'Howl-Android.apk',
  'windows-exe': 'Howl-Windows11-Setup.exe',
};

function resolveLocalInstallerFile(kind: InstallerPackageKind): {
  filePath: string;
  filename: string;
  sizeBytes: number;
  updatedAt: number;
  source: 'uploaded' | 'release-dir';
} | null {
  const canonicalName = INSTALLER_TARGET_FILENAMES[kind];
  const uploadedPath = path.resolve(INSTALLERS_DIR, canonicalName);
  if (uploadedPath.startsWith(INSTALLERS_DIR + path.sep) && fs.existsSync(uploadedPath)) {
    try {
      const stat = fs.statSync(uploadedPath);
      if (stat.isFile() && stat.size > 0) {
        return {
          filePath: uploadedPath,
          filename: canonicalName,
          sizeBytes: stat.size,
          updatedAt: stat.mtimeMs,
          source: 'uploaded',
        };
      }
    } catch {
      // Fall through to release dir lookup
    }
  }

  // Auto-detect locally built installers in ./release/
  try {
    if (fs.existsSync(RELEASE_DIR) && fs.statSync(RELEASE_DIR).isDirectory()) {
      const entries = fs.readdirSync(RELEASE_DIR);
      let matchedName: string | undefined;
      if (kind === 'android-apk') {
        matchedName =
          entries.find((f) => f.toLowerCase() === 'howl-android.apk') ||
          entries.find((f) => f.toLowerCase().endsWith('.apk'));
      } else {
        matchedName =
          entries.find((f) => f.toLowerCase().endsWith('.exe') && /setup/i.test(f)) ||
          entries.find((f) => f.toLowerCase().endsWith('.exe'));
      }
      if (matchedName) {
        const candidatePath = path.resolve(RELEASE_DIR, matchedName);
        if (candidatePath.startsWith(RELEASE_DIR + path.sep) && fs.existsSync(candidatePath)) {
          const stat = fs.statSync(candidatePath);
          if (stat.isFile() && stat.size > 0) {
            return {
              filePath: candidatePath,
              filename: matchedName,
              sizeBytes: stat.size,
              updatedAt: stat.mtimeMs,
              source: 'release-dir',
            };
          }
        }
      }
    }
  } catch {
    // Ignore missing release directory
  }

  return null;
}

function buildInstallerPackageInfo(kind: InstallerPackageKind): InstallerPackageInfo {
  const found = resolveLocalInstallerFile(kind);
  return {
    available: found !== null,
    filename: found ? found.filename : INSTALLER_TARGET_FILENAMES[kind],
    sizeBytes: found ? found.sizeBytes : 0,
    updatedAt: found ? found.updatedAt : 0,
    source: found ? found.source : null,
    downloadPath: `/api/install/package/${kind}`,
  };
}

function getStandaloneInstallersInfo(includeSignedKit = false): StandaloneInstallersInfo {
  const activeRepo =
    ENV_RELEASES_REPO || normalizeGithubRepoSlug(state.githubRepo || '') || '';
  const encodedRepo = activeRepo
    ? activeRepo
        .split('/')
        .map((part) => encodeURIComponent(part))
        .join('/')
    : '';

  const kitSourcesReady =
    includeSignedKit && getMissingKitSourceFiles(resolveProjectRootForKit()).length === 0;

  return {
    githubRepo: activeRepo,
    githubRepoLockedByEnv: Boolean(ENV_RELEASES_REPO),
    githubAndroidApkUrl: encodedRepo
      ? `https://github.com/${encodedRepo}/releases/latest/download/Howl-Android.apk`
      : null,
    githubWindowsExeUrl: encodedRepo
      ? `https://github.com/${encodedRepo}/releases/latest/download/Howl-Windows11-Setup.exe`
      : null,
    githubReleasesUrl: encodedRepo ? `https://github.com/${encodedRepo}/releases` : null,
    githubActionsUrl: encodedRepo ? `https://github.com/${encodedRepo}/actions` : null,
    windowsKitDownloadUrl: kitSourcesReady
      ? `/api/install/windows-kit?ft=${encodeURIComponent(signFileToken('windows-kit'))}`
      : null,
    androidApk: buildInstallerPackageInfo('android-apk'),
    windowsExe: buildInstallerPackageInfo('windows-exe'),
  };
}

// Pure-Node ZIP archive builder (DEFLATE, zero shell/subprocess calls)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date = new Date()): {dosTime: number; dosDate: number} {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return {dosTime, dosDate};
}

function createZipBuffer(entries: Array<{name: string; data: Buffer}>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const {dosTime, dosDate} = toDosDateTime(new Date());

  // Normalize, deduplicate files, and synthesize explicit directory entries for Windows 11 Explorer compatibility
  const fileMap = new Map<string, Buffer>();
  const dirSet = new Set<string>();

  for (const entry of entries) {
    const normalized = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.endsWith('/')) continue;
    fileMap.set(normalized, entry.data);

    const parts = normalized.split('/');
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix += `${parts[i]}/`;
      dirSet.add(prefix);
    }
  }

  const orderedRecords: Array<{name: string; data: Buffer; isDir: boolean}> = [];
  for (const dirName of Array.from(dirSet).sort()) {
    orderedRecords.push({name: dirName, data: Buffer.alloc(0), isDir: true});
  }
  for (const fileName of Array.from(fileMap.keys()).sort()) {
    orderedRecords.push({name: fileName, data: fileMap.get(fileName)!, isDir: false});
  }

  for (const record of orderedRecords) {
    const nameBuf = Buffer.from(record.name, 'utf-8');
    const useDeflate = !record.isDir && record.data.length > 0;
    const method = useDeflate ? 8 : 0; // DEFLATE for non-empty files, STORE for dirs/empty files
    const compressed = useDeflate ? zlib.deflateRawSync(record.data, {level: 6}) : record.data;
    const crc = record.isDir ? 0 : crc32(record.data);
    const externalAttrs = record.isDir ? 0x10 : 0x20; // MS-DOS directory / archive flag

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(record.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(record.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(externalAttrs, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(orderedRecords.length, 8);
  eocd.writeUInt16LE(orderedRecords.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

const MAX_RESTORE_ZIP_ENTRIES = 2000;
const MAX_RESTORE_UNCOMPRESSED_BYTES = 260 * 1024 * 1024; // 260 MB safety cap

function parseZipBuffer(zipBuf: Buffer): Array<{name: string; data: Buffer}> {
  if (zipBuf.length < 22) {
    throw new Error('Uploaded file is not a valid ZIP backup.');
  }

  // Locate End-of-Central-Directory (EOCD) signature 0x06054b50 from the tail
  const minPos = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= minPos; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid backup archive (missing ZIP directory).');
  }

  const entryCount = zipBuf.readUInt16LE(eocdOffset + 10);
  const centralSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const centralOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  if (entryCount > MAX_RESTORE_ZIP_ENTRIES) {
    throw new Error('Backup archive contains too many files.');
  }
  if (centralOffset + centralSize > zipBuf.length) {
    throw new Error('Backup archive appears truncated or corrupted.');
  }

  const results: Array<{name: string; data: Buffer}> = [];
  let cursor = centralOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Backup archive central directory is malformed.');
    }
    const method = zipBuf.readUInt16LE(cursor + 10);
    const compSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localOffset = zipBuf.readUInt32LE(cursor + 42);

    const rawName = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf-8');
    cursor += 46 + nameLen + extraLen + commentLen;

    const normalizedName = rawName.replace(/\\/g, '/');
    if (normalizedName.endsWith('/')) continue;
    if (
      !normalizedName ||
      normalizedName.startsWith('/') ||
      normalizedName.includes('..') ||
      /^[a-zA-Z]:/.test(normalizedName)
    ) {
      throw new Error('Backup archive contains an unsafe file path.');
    }

    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_RESTORE_UNCOMPRESSED_BYTES) {
      throw new Error('Backup archive exceeds the maximum 260 MB restore limit.');
    }

    if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('Backup archive local header is malformed.');
    }
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > zipBuf.length) {
      throw new Error('Backup archive entry data is truncated.');
    }
    const compressedSlice = zipBuf.subarray(dataStart, dataStart + compSize);

    let extracted: Buffer;
    if (method === 0) {
      extracted = Buffer.from(compressedSlice);
    } else if (method === 8) {
      extracted = zlib.inflateRawSync(compressedSlice, {maxOutputLength: Math.max(uncompSize + 1024, 1024 * 1024)});
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}).`);
    }

    results.push({name: normalizedName, data: extracted});
  }

  return results;
}

const REQUIRED_KIT_FILES = [
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'index.html',
  'server.ts',
  'capacitor.config.ts',
  'electron-builder.yml',
  'firebase-applet-config.json',
  'src/App.tsx',
  'src/main.tsx',
  'src/lib/notifications.ts',
  'electron/main.cjs',
  'electron/preload.cjs',
  'scripts/Build-Howl-Apps.bat',
  'scripts/Build-Howl-Windows-EXE.ps1',
  'scripts/Build-Howl-Android-APK.ps1',
  'scripts/configure-android.mjs',
];

function resolveProjectRootForKit(): string {
  const candidates = [
    path.resolve(__dirname),
    path.resolve(__dirname, '..'),
    path.resolve(process.cwd()),
  ];

  for (const candidate of candidates) {
    if (
      fs.existsSync(path.resolve(candidate, 'package.json')) &&
      fs.existsSync(path.resolve(candidate, 'src', 'App.tsx')) &&
      fs.existsSync(path.resolve(candidate, 'server.ts'))
    ) {
      return candidate;
    }
  }

  for (const candidate of candidates) {
    if (fs.existsSync(path.resolve(candidate, 'package.json'))) {
      return candidate;
    }
  }

  return path.resolve(__dirname);
}

function getMissingKitSourceFiles(projectRoot: string): string[] {
  const missing: string[] = [];
  for (const rel of REQUIRED_KIT_FILES) {
    const abs = path.resolve(projectRoot, rel);
    if (!abs.startsWith(projectRoot + path.sep) || !fs.existsSync(abs)) {
      missing.push(rel);
    }
  }
  return missing;
}

function collectSafeProjectFilesForKit(): {
  projectRoot: string;
  entries: Array<{name: string; data: Buffer}>;
  missingFiles: string[];
} {
  const entries: Array<{name: string; data: Buffer}> = [];
  const rootPrefix = 'Howl-Windows11-Kit';
  const projectRoot = resolveProjectRootForKit();
  const missingFiles = getMissingKitSourceFiles(projectRoot);

  const allowlistedRootFiles = [
    'package.json',
    'tsconfig.json',
    'vite.config.ts',
    'index.html',
    'server.ts',
    'metadata.json',
    'firebase-applet-config.json',
    'capacitor.config.ts',
    'electron-builder.yml',
    '.env.example',
    '.gitignore',
  ];

  const addFileIfSafe = (absPath: string, zipRelPath: string) => {
    const resolved = path.resolve(absPath);
    if (!resolved.startsWith(projectRoot + path.sep)) return;
    try {
      const stat = fs.statSync(resolved);
      if (stat.isFile() && stat.size <= 15 * 1024 * 1024) {
        entries.push({
          name: `${rootPrefix}/${zipRelPath}`,
          data: fs.readFileSync(resolved),
        });
      }
    } catch {
      // Skip missing optional files
    }
  };

  for (const rel of allowlistedRootFiles) {
    addFileIfSafe(path.resolve(projectRoot, rel), rel);
  }

  const allowlistedDirs = ['src', 'public', 'electron', 'scripts', '.github/workflows'];
  const walkDir = (absDir: string, relBase: string) => {
    const resolvedDir = path.resolve(absDir);
    if (!resolvedDir.startsWith(projectRoot + path.sep) || !fs.existsSync(resolvedDir)) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(resolvedDir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.startsWith('.env') || item.name === 'node_modules' || item.name === '.git') continue;
      const childAbs = path.resolve(resolvedDir, item.name);
      const childRel = `${relBase}/${item.name}`;
      if (childRel === 'public/assets/aistudio' || childRel.startsWith('public/assets/aistudio/')) {
        continue;
      }
      if (item.isDirectory()) {
        walkDir(childAbs, childRel);
      } else if (item.isFile()) {
        addFileIfSafe(childAbs, childRel);
      }
    }
  };

  for (const dirRel of allowlistedDirs) {
    walkDir(path.resolve(projectRoot, dirRel), dirRel);
  }

  return {projectRoot, entries, missingFiles};
}

// HMAC-signed Bearer session tokens (held in client memory, never localStorage)
interface TokenPayload {
  memberId: string;
  exp: number;
}

function signSessionToken(memberId: string): string {
  const payload: TokenPayload = {
    memberId,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 30, // 30 days
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningKey()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifySessionToken(token: string | undefined): TokenPayload | null {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSigningKey()).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as TokenPayload;
    if (!decoded.memberId || typeof decoded.exp !== 'number' || decoded.exp < Date.now()) {
      return null;
    }
    const exists = state.members.some((m) => m.id === decoded.memberId);
    if (!exists) return null;
    return decoded;
  } catch {
    return null;
  }
}

// File-scoped short-lived HMAC signature (never exposes user session token in image/download URLs)
function signFileToken(fileId: string): string {
  const exp = Date.now() + 1000 * 60 * 60 * 6; // 6 hours
  const data = `${fileId}:${exp}`;
  const sig = crypto.createHmac('sha256', getSigningKey()).update(data).digest('base64url');
  return `${exp}.${sig}`;
}

function verifyFileToken(fileId: string, ft: string | undefined): boolean {
  if (!ft || !ft.includes('.')) return false;
  const parts = ft.split('.');
  if (parts.length !== 2) return false;
  const [expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(`${fileId}:${exp}`)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function toPublicAttachment(att: StoredAttachment | null): AttachmentMeta | null {
  if (!att) return null;
  const ft = signFileToken(att.id);
  return {
    id: att.id,
    originalName: att.originalName,
    mimeType: att.mimeType,
    sizeBytes: att.sizeBytes,
    isImage: att.isImage,
    downloadUrl: `/api/files/${encodeURIComponent(att.id)}?ft=${encodeURIComponent(ft)}`,
  };
}

function toPublicMessage(msg: StoredMessage): ChatMessage {
  return {
    id: msg.id,
    channelId: msg.channelId,
    senderId: msg.senderId,
    senderName: msg.senderName,
    senderTone: msg.senderTone,
    text: msg.text,
    attachment: toPublicAttachment(msg.attachment),
    createdAt: msg.createdAt,
    editedAt: msg.editedAt ?? null,
    expiresAt: msg.expiresAt,
    replyTo: msg.replyTo ?? null,
    reactions: msg.reactions ?? {},
  };
}

function buildReplyRefForChannel(channelId: string, rawReplyId: unknown): MessageReplyRef | null {
  if (typeof rawReplyId !== 'string' || !rawReplyId.trim()) return null;
  const target = state.messages.find(
    (m) => m.id === rawReplyId.trim() && m.channelId === channelId,
  );
  if (!target) return null;
  const preview = target.text
    ? target.text.replace(/\s+/g, ' ').trim().slice(0, 140)
    : target.attachment
      ? target.attachment.isImage
        ? 'Shared a photo'
        : target.attachment.originalName.slice(0, 140)
      : 'Message';
  return {
    id: target.id,
    senderName: target.senderName,
    textPreview: preview,
    hasAttachment: Boolean(target.attachment),
  };
}

function getOnlineMemberIds(): Set<string> {
  const set = new Set<string>();
  for (const conn of activeClients) {
    if (conn.memberId && conn.ws.readyState === 1) {
      set.add(conn.memberId);
    }
  }
  return set;
}

function getPublicMembers(): Member[] {
  const onlineIds = getOnlineMemberIds();
  return state.members
    .map((m) => ({
      ...m,
      online: onlineIds.has(m.id),
    }))
    .sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

function canAccessChannel(channel: Channel, memberId: string): boolean {
  if (channel.type !== 'dm') return true;
  return channel.participantIds.includes(memberId);
}

function getVisibleChannels(memberId: string): Channel[] {
  return state.channels
    .filter((ch) => canAccessChannel(ch, memberId))
    .sort((a, b) => {
      if (a.isSystem && !b.isSystem) return -1;
      if (!a.isSystem && b.isSystem) return 1;
      return b.lastMessageAt - a.lastMessageAt;
    });
}

function safeUnlinkUpload(storedName: string): void {
  const resolved = path.resolve(UPLOADS_DIR, storedName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) return;
  try {
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch (err) {
    console.error('Failed to unlink upload file:', err);
  }
}

function computeStorageStats(memberId?: string): StorageStats {
  let photoBytes = 0;
  let fileBytes = 0;
  let photoCount = 0;
  let fileCount = 0;
  let messageCount = 0;
  let expiringMessageCount = 0;

  const channelMap = new Map<string, StorageRoomBreakdown>();
  for (const ch of state.channels) {
    if (memberId && !canAccessChannel(ch, memberId)) continue;
    channelMap.set(ch.id, {
      channelId: ch.id,
      channelName: ch.name,
      photoCount: 0,
      fileCount: 0,
      totalBytes: 0,
    });
  }

  for (const msg of state.messages) {
    const entry = channelMap.get(msg.channelId);
    if (memberId && !entry) continue;
    messageCount += 1;
    if (msg.expiresAt !== null) expiringMessageCount += 1;
    if (msg.attachment) {
      const b = msg.attachment.sizeBytes;
      if (msg.attachment.isImage) {
        photoBytes += b;
        photoCount += 1;
        if (entry) {
          entry.photoCount += 1;
          entry.totalBytes += b;
        }
      } else {
        fileBytes += b;
        fileCount += 1;
        if (entry) {
          entry.fileCount += 1;
          entry.totalBytes += b;
        }
      }
    }
  }

  let stateBytes = lastSavedStateBytes;
  if (stateBytes <= 0) {
    try {
      if (fs.existsSync(STATE_FILE)) {
        stateBytes = fs.statSync(STATE_FILE).size;
        lastSavedStateBytes = stateBytes;
      }
    } catch {
      stateBytes = 0;
    }
  }

  const byChannel = Array.from(channelMap.values())
    .filter((item) => item.photoCount > 0 || item.fileCount > 0)
    .sort((a, b) => b.totalBytes - a.totalBytes);

  return {
    totalBytes: photoBytes + fileBytes + stateBytes,
    photoBytes,
    fileBytes,
    stateBytes,
    photoCount,
    fileCount,
    messageCount,
    expiringMessageCount,
    byChannel,
  };
}

function broadcastStorageUpdate(): void {
  const statsCache = new Map<string, string>();
  for (const conn of Array.from(activeClients)) {
    if (!conn.memberId || conn.ws.readyState !== 1) continue;
    let payload = statsCache.get(conn.memberId);
    if (!payload) {
      payload = JSON.stringify({
        type: 'storage:updated',
        storage: computeStorageStats(conn.memberId),
      } satisfies WsServerEvent);
      statsCache.set(conn.memberId, payload);
    }
    try {
      conn.ws.send(payload, (err) => {
        if (err) removeDeadClient(conn);
      });
    } catch {
      removeDeadClient(conn);
    }
  }
}

function getVisibleCalls(memberId: string): ActiveCallInfo[] {
  const visible: ActiveCallInfo[] = [];
  for (const call of activeCalls.values()) {
    const ch = state.channels.find((c) => c.id === call.channelId);
    if (!ch || !canAccessChannel(ch, memberId)) continue;
    if (call.participants.length > 0) {
      visible.push(call);
    }
  }
  return visible;
}

function broadcastCallUpdate(channel: Channel, call: ActiveCallInfo | null): void {
  const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
  broadcastEvent(
    {
      type: 'call:updated',
      channelId: channel.id,
      call,
    },
    recipients,
  );
}

function removeMemberFromActiveCalls(memberId: string, force = false): void {
  if (!force) {
    // Keep the user in the call if they still have another open WebSocket tab/device
    for (const conn of activeClients) {
      if (conn.memberId === memberId && conn.ws.readyState === 1) {
        return;
      }
    }
  }
  for (const [channelId, call] of Array.from(activeCalls.entries())) {
    const before = call.participants.length;
    call.participants = call.participants.filter((p) => p.memberId !== memberId);
    if (call.participants.length === before) continue;
    const ch = state.channels.find((c) => c.id === channelId);
    if (call.participants.length === 0 || (before >= 2 && call.participants.length <= 1)) {
      activeCalls.delete(channelId);
      if (ch) broadcastCallUpdate(ch, null);
    } else {
      activeCalls.set(channelId, call);
      if (ch) broadcastCallUpdate(ch, call);
    }
  }
}

function refreshChannelPreview(channel: Channel): void {
  const channelMessages = state.messages
    .filter((m) => m.channelId === channel.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  const latest = channelMessages[0];
  if (!latest) {
    channel.lastMessagePreview =
      channel.defaultTtlSeconds > 0
        ? 'Self-destruct timer active'
        : 'No messages yet';
    channel.lastSenderName = '';
    return;
  }
  channel.lastMessageAt = latest.createdAt;
  channel.lastSenderName = latest.senderName;
  if (latest.text.trim()) {
    channel.lastMessagePreview = latest.text.trim().slice(0, 80);
  } else if (latest.attachment) {
    if (latest.attachment.isImage) {
      channel.lastMessagePreview = `Photo · ${latest.attachment.originalName}`;
    } else if (latest.attachment.mimeType.toLowerCase().startsWith('audio/')) {
      const durMatch = latest.attachment.originalName.match(/voice[-_]?note[-_](\d+)s/i);
      if (durMatch) {
        const secs = Number(durMatch[1]);
        const mins = Math.floor(secs / 60);
        const rem = secs % 60;
        channel.lastMessagePreview = `Voice message (${mins}:${rem.toString().padStart(2, '0')})`;
      } else {
        channel.lastMessagePreview = 'Voice message';
      }
    } else {
      channel.lastMessagePreview = `File · ${latest.attachment.originalName}`;
    }
  } else {
    channel.lastMessagePreview = 'Message';
  }
}

function removeDeadClient(conn: ClientConn): void {
  const hadMember = conn.memberId;
  activeClients.delete(conn);
  try {
    conn.ws.terminate();
  } catch {
    // Ignore socket terminate failures
  }
  if (hadMember) {
    const member = state.members.find((m) => m.id === hadMember);
    if (member) {
      member.lastSeenAt = Date.now();
    }
    removeMemberFromActiveCalls(hadMember);
  }
}

function broadcastEvent(event: WsServerEvent, allowedMemberIds?: string[]): void {
  const payload = JSON.stringify(event);
  for (const conn of Array.from(activeClients)) {
    if (!conn.memberId || conn.ws.readyState !== 1) continue;
    if (allowedMemberIds && !allowedMemberIds.includes(conn.memberId)) continue;
    try {
      conn.ws.send(payload, (err) => {
        if (err) {
          removeDeadClient(conn);
        }
      });
    } catch {
      removeDeadClient(conn);
    }
  }
}

function broadcastExpiredMessagesScoped(removedByChannel: Map<string, string[]>): void {
  const sharedMsgIds: string[] = [];
  const sharedChannelIds: string[] = [];

  for (const [chId, msgIds] of removedByChannel.entries()) {
    const ch = state.channels.find((c) => c.id === chId);
    if (ch && ch.type === 'dm') {
      broadcastEvent(
        {
          type: 'messages:expired',
          messageIds: msgIds,
          channelIds: [chId],
        },
        ch.participantIds,
      );
    } else {
      sharedMsgIds.push(...msgIds);
      sharedChannelIds.push(chId);
    }
  }

  if (sharedMsgIds.length > 0) {
    broadcastEvent({
      type: 'messages:expired',
      messageIds: sharedMsgIds,
      channelIds: sharedChannelIds,
    });
  }
}

function purgeExpiredMessages(): {removedCount: number; freedBytes: number} {
  const now = Date.now();
  const expiredIds: string[] = [];
  const affectedChannelIds = new Set<string>();
  const removedByChannel = new Map<string, string[]>();
  let freedBytes = 0;

  const remaining: StoredMessage[] = [];
  for (const msg of state.messages) {
    if (msg.expiresAt !== null && msg.expiresAt <= now) {
      expiredIds.push(msg.id);
      affectedChannelIds.add(msg.channelId);
      const list = removedByChannel.get(msg.channelId) || [];
      list.push(msg.id);
      removedByChannel.set(msg.channelId, list);
      if (msg.attachment) {
        freedBytes += msg.attachment.sizeBytes;
        safeUnlinkUpload(msg.attachment.storedName);
      }
    } else {
      remaining.push(msg);
    }
  }

  if (expiredIds.length > 0) {
    state.messages = remaining;
    for (const chId of affectedChannelIds) {
      const ch = state.channels.find((c) => c.id === chId);
      if (ch) refreshChannelPreview(ch);
    }
    saveState(state);
    broadcastExpiredMessagesScoped(removedByChannel);
    broadcastStorageUpdate();
  }

  return {removedCount: expiredIds.length, freedBytes};
}

// Run periodic self-destruct sweeper every 5 seconds (fault-isolated)
setInterval(() => {
  try {
    purgeExpiredMessages();
  } catch (err) {
    console.error('Howl expiry sweeper error:', err);
  }
}, 5000);

// Sanitize uploaded filenames
function sanitizeOriginalFilename(raw: string): string {
  const base = path.basename(raw || 'file').replace(/[^\w.\-() ]+/g, '_').trim();
  return base.slice(0, 120) || 'file';
}

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
    const safeExt = ext.length > 0 && ext.length <= 10 ? ext : '.bin';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: {
    fileSize: MAX_HOME_UPLOAD_BYTES, // 500 MB per chat attachment on Home Server
    files: 1,
  },
});

const chunkUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_CHUNK_BYTES,
    files: 1,
  },
});

const installerUploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, INSTALLERS_DIR);
  },
  filename: (_req, _file, cb) => {
    cb(null, `upload-${crypto.randomUUID()}.tmp`);
  },
});

const installerUpload = multer({
  storage: installerUploadStorage,
  limits: {
    fileSize: 220 * 1024 * 1024, // 220 MB max for Windows 11 Electron EXE
    files: 1,
  },
});

const restoreUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_RESTORE_UNCOMPRESSED_BYTES,
    files: 1,
  },
});

// Express app setup
const app = express();
app.disable('x-powered-by');
app.use(express.json({limit: '1mb'}));

// Strict CORS allowlist for standalone Capacitor Android APK WebView & local LAN origins (never wildcard '*')
function isAllowedCorsOrigin(origin: string): boolean {
  if (
    origin === 'http://localhost' ||
    origin === 'https://localhost' ||
    origin === 'capacitor://localhost' ||
    origin === 'ionic://localhost'
  ) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'capacitor:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local') || isPrivateIp(host);
  } catch {
    return false;
  }
}

app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (origin && isAllowedCorsOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin, Access-Control-Request-Private-Network');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-HTTP-Method-Override');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  const override = String(req.headers['x-http-method-override'] || '').toUpperCase();
  if (req.method === 'POST' && override === 'PATCH') {
    req.method = 'PATCH';
  }
  next();
});

// Strict LAN-Only IP Guard when LAN_ONLY_MODE=true
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!LAN_ONLY_MODE) return next();
  const ip = normalizeIp(req.socket.remoteAddress);
  if (!isPrivateIp(ip)) {
    res.status(403).json({
      error: 'Howl is locked to your private home Wi-Fi network. External connections are blocked.',
    });
    return;
  }
  next();
});

interface AuthenticatedRequest extends Request {
  memberId?: string;
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({error: 'Household unlock required'});
    return;
  }
  const token = header.slice(7).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({error: 'Session expired or invalid'});
    return;
  }
  req.memberId = payload.memberId;
  next();
}

// --- Public Auth Endpoints ---
app.get('/api/auth/status', (req: Request, res: Response) => {
  const setupRequired = !ENV_PASSCODE && !state.passcodeHash;
  const response: AuthStatusResponse = {
    setupRequired,
    householdName: state.householdName,
    network: getNetworkInfo(req),
    installers: getStandaloneInstallersInfo(),
    existingMemberNames: state.members.map((m) => m.name),
  };
  res.json(response);
});

app.post('/api/auth/setup', (req: Request, res: Response) => {
  if (ENV_PASSCODE || state.passcodeHash) {
    res.status(403).json({error: 'Household passcode is already configured.'});
    return;
  }

  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
  const memberName = typeof req.body?.memberName === 'string' ? req.body.memberName.trim() : '';
  const householdName =
    typeof req.body?.householdName === 'string' && req.body.householdName.trim()
      ? req.body.householdName.trim().slice(0, 48)
      : 'Our Home';
  const toneRaw = req.body?.tone as AvatarTone;
  const tone: AvatarTone = VALID_TONES.includes(toneRaw) ? toneRaw : 'pine';

  if (passcode.length < 4 || passcode.length > 64) {
    res.status(400).json({error: 'Choose a household passcode between 4 and 64 characters.'});
    return;
  }
  if (memberName.length < 1 || memberName.length > 32) {
    res.status(400).json({error: 'Enter your name (1–32 characters).'});
    return;
  }

  const salt = crypto.randomBytes(16).toString('hex');
  state.passcodeSalt = salt;
  state.passcodeHash = hashPasscode(passcode, salt);
  state.householdName = householdName;

  const now = Date.now();
  const member: StoredMember = {
    id: crypto.randomUUID(),
    name: memberName,
    tone,
    joinedAt: now,
    lastSeenAt: now,
  };
  state.members.push(member);
  saveState(state);

  const token = signSessionToken(member.id);
  broadcastEvent({type: 'presence:update', members: getPublicMembers()});

  res.status(201).json({
    token,
    householdName: state.householdName,
    member: {...member, online: true},
  });
});

app.post('/api/auth/unlock', (req: Request, res: Response) => {
  const clientIp = normalizeIp(req.socket.remoteAddress);
  if (!checkAuthRateLimit(clientIp)) {
    res.status(429).json({error: 'Too many passcode attempts. Wait a few minutes and try again.'});
    return;
  }

  if (!ENV_PASSCODE && !state.passcodeHash) {
    res.status(400).json({error: 'No household passcode has been created yet.'});
    return;
  }

  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
  const memberName = typeof req.body?.memberName === 'string' ? req.body.memberName.trim() : '';
  const toneRaw = req.body?.tone as AvatarTone;
  const tone: AvatarTone = VALID_TONES.includes(toneRaw) ? toneRaw : 'pine';

  if (!passcode) {
    res.status(400).json({error: 'Please enter the shared household passcode.'});
    return;
  }
  if (memberName.length < 1 || memberName.length > 32) {
    res.status(400).json({error: 'Enter your display name (1–32 characters).'});
    return;
  }

  const valid = ENV_PASSCODE
    ? verifyPasscodeHash(passcode, ENV_PASSCODE_SALT, ENV_PASSCODE_HASH)
    : Boolean(state.passcodeSalt && state.passcodeHash) &&
      verifyPasscodeHash(passcode, state.passcodeSalt!, state.passcodeHash!);

  if (!valid) {
    res.status(401).json({error: 'Incorrect household passcode.'});
    return;
  }

  resetAuthRateLimit(clientIp);

  const now = Date.now();
  let member = state.members.find((m) => m.name.toLowerCase() === memberName.toLowerCase());
  if (!member) {
    member = {
      id: crypto.randomUUID(),
      name: memberName,
      tone,
      joinedAt: now,
      lastSeenAt: now,
    };
    state.members.push(member);
  } else {
    member.lastSeenAt = now;
    if (VALID_TONES.includes(toneRaw)) {
      member.tone = toneRaw;
    }
  }
  saveState(state);

  const token = signSessionToken(member.id);
  broadcastEvent({type: 'presence:update', members: getPublicMembers()});

  res.json({
    token,
    householdName: state.householdName,
    member: {...member, online: true},
  });
});

app.post('/api/auth/passcode', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (ENV_PASSCODE) {
    res.status(400).json({
      error: 'Passcode is locked via HOUSEHOLD_PASSCODE in the server environment.',
    });
    return;
  }
  if (!state.passcodeSalt || !state.passcodeHash) {
    res.status(400).json({error: 'No household passcode has been configured yet.'});
    return;
  }

  const currentPasscode =
    typeof req.body?.currentPasscode === 'string' ? req.body.currentPasscode.trim() : '';
  const newPasscode =
    typeof req.body?.newPasscode === 'string' ? req.body.newPasscode.trim() : '';
  const householdNameRaw =
    typeof req.body?.householdName === 'string' ? req.body.householdName.trim() : '';

  if (!currentPasscode) {
    res.status(400).json({error: 'Enter your current household passcode.'});
    return;
  }
  if (!verifyPasscodeHash(currentPasscode, state.passcodeSalt, state.passcodeHash)) {
    res.status(401).json({error: 'Current household passcode is incorrect.'});
    return;
  }
  if (newPasscode.length < 6 || newPasscode.length > 128) {
    res.status(400).json({error: 'New household passcode must be between 6 and 128 characters.'});
    return;
  }
  if (householdNameRaw && householdNameRaw.length > 48) {
    res.status(400).json({error: 'Household name must be 48 characters or fewer.'});
    return;
  }

  const newSalt = crypto.randomBytes(16).toString('hex');
  state.passcodeSalt = newSalt;
  state.passcodeHash = hashPasscode(newPasscode, newSalt);
  if (householdNameRaw) {
    state.householdName = householdNameRaw;
  }

  // Rotate signing secret so all other devices' Bearer tokens are immediately invalidated
  rotateSessionSecret();
  saveState(state);

  let signedOutCount = 0;
  for (const client of Array.from(activeClients)) {
    if (client.memberId && client.memberId !== req.memberId) {
      signedOutCount++;
      try {
        if (client.ws.readyState === 1) {
          client.ws.send(
            JSON.stringify({
              type: 'auth:error',
              message: 'Household passcode was changed. Please sign in again with the new passcode.',
            }),
            () => {},
          );
          client.ws.close(4004, 'Passcode changed');
        }
      } catch {
        // Ignore close errors
      }
      activeClients.delete(client);
    }
  }

  const freshToken = signSessionToken(req.memberId!);
  broadcastEvent({type: 'presence:update', members: getPublicMembers()});

  res.json({
    token: freshToken,
    householdName: state.householdName,
    signedOutCount,
  });
});

// --- Authenticated App State & Channels ---
app.get('/api/state', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  purgeExpiredMessages();
  const response: AppStateResponse = {
    householdName: state.householdName,
    members: getPublicMembers(),
    channels: getVisibleChannels(req.memberId!),
    storage: computeStorageStats(req.memberId!),
    network: getNetworkInfo(req),
    installers: getStandaloneInstallersInfo(true),
  };
  res.json(response);
});

app.patch('/api/members/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const me = state.members.find((m) => m.id === req.memberId);
  if (!me) {
    res.status(404).json({error: 'Member profile not found.'});
    return;
  }

  const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : me.name;
  const toneRaw = req.body?.tone as AvatarTone | undefined;
  const nextTone: AvatarTone =
    toneRaw && VALID_TONES.includes(toneRaw) ? toneRaw : me.tone;

  if (rawName.length < 1 || rawName.length > 32) {
    res.status(400).json({error: 'Display name must be between 1 and 32 characters.'});
    return;
  }

  const collision = state.members.find(
    (m) => m.id !== me.id && m.name.toLowerCase() === rawName.toLowerCase(),
  );
  if (collision) {
    res.status(409).json({error: 'Another family member is already using that name.'});
    return;
  }

  const nameChanged = me.name !== rawName;
  const toneChanged = me.tone !== nextTone;
  me.name = rawName;
  me.tone = nextTone;
  me.lastSeenAt = Date.now();

  const updatedChannels: Channel[] = [];
  if (nameChanged) {
    for (const ch of state.channels) {
      if (ch.type === 'dm' && ch.participantIds.includes(me.id)) {
        const names = ch.participantIds
          .map((pid) => state.members.find((m) => m.id === pid)?.name || 'Family')
          .join(' & ');
        ch.name = names;
        updatedChannels.push(ch);
      }
      if (ch.lastSenderName && state.messages.some((m) => m.channelId === ch.id && m.senderId === me.id)) {
        refreshChannelPreview(ch);
      }
    }
  }

  if (nameChanged || toneChanged) {
    for (const msg of state.messages) {
      if (msg.senderId === me.id) {
        msg.senderName = me.name;
        msg.senderTone = me.tone;
      }
    }
  }

  saveState(state);
  const publicMembers = getPublicMembers();
  broadcastEvent({type: 'presence:update', members: publicMembers});
  for (const ch of updatedChannels) {
    broadcastEvent({type: 'channel:updated', channel: ch}, ch.participantIds);
  }

  const updatedSelf = publicMembers.find((m) => m.id === me.id) || {...me, online: true};
  res.json({
    member: updatedSelf,
    members: publicMembers,
    channels: getVisibleChannels(me.id),
  });
});

app.delete('/api/members/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const targetId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!targetId || targetId.length > 128) {
    res.status(400).json({error: 'Invalid member ID.'});
    return;
  }
  if (targetId === req.memberId) {
    res.status(400).json({error: 'You cannot remove yourself from the household.'});
    return;
  }

  const memberIdx = state.members.findIndex((m) => m.id === targetId);
  if (memberIdx === -1) {
    res.status(404).json({error: 'Family member not found.'});
    return;
  }

  // Remove the member from the household roster
  state.members.splice(memberIdx, 1);

  // Remove private 1-on-1 DM channels involving the removed member and clean up their attachments
  const removedDmChannels = state.channels.filter(
    (ch) => ch.type === 'dm' && ch.participantIds.includes(targetId),
  );
  const removedDmIds = new Set(removedDmChannels.map((ch) => ch.id));
  if (removedDmIds.size > 0) {
    const remainingMessages: StoredMessage[] = [];
    for (const msg of state.messages) {
      if (removedDmIds.has(msg.channelId)) {
        if (msg.attachment) safeUnlinkUpload(msg.attachment.storedName);
      } else {
        remainingMessages.push(msg);
      }
    }
    state.messages = remainingMessages;
    state.channels = state.channels.filter((ch) => !removedDmIds.has(ch.id));
  }

  saveState(state);

  // Immediately disconnect any live WebSockets belonging to the removed member
  for (const client of Array.from(activeClients)) {
    if (client.memberId === targetId) {
      try {
        if (client.ws.readyState === 1) {
          client.ws.send(
            JSON.stringify({type: 'auth:error', message: 'You were removed from this household.'}),
            () => {},
          );
          client.ws.close(4003, 'Removed from household');
        }
      } catch {
        // Ignore close errors
      }
      activeClients.delete(client);
    }
  }

  removeMemberFromActiveCalls(targetId, true);

  const publicMembers = getPublicMembers();
  broadcastEvent({type: 'presence:update', members: publicMembers});
  for (const dm of removedDmChannels) {
    activeCalls.delete(dm.id);
    broadcastEvent({type: 'channel:deleted', channelId: dm.id}, dm.participantIds);
  }
  if (removedDmChannels.length > 0) {
    broadcastStorageUpdate();
  }

  res.json({
    deleted: true,
    memberId: targetId,
    removedChannelIds: Array.from(removedDmIds),
    members: publicMembers,
  });
});

app.post('/api/channels', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const memberId = req.memberId!;
  const type = req.body?.type;

  if (type === 'dm') {
    const targetMemberId = typeof req.body?.targetMemberId === 'string' ? req.body.targetMemberId : '';
    const target = state.members.find((m) => m.id === targetMemberId);
    if (!target || target.id === memberId) {
      res.status(400).json({error: 'Select a valid family member for a direct message.'});
      return;
    }
    const existing = state.channels.find(
      (ch) =>
        ch.type === 'dm' &&
        ch.participantIds.length === 2 &&
        ch.participantIds.includes(memberId) &&
        ch.participantIds.includes(target.id),
    );
    if (existing) {
      res.json({channel: existing});
      return;
    }

    const me = state.members.find((m) => m.id === memberId)!;
    const now = Date.now();
    const channel: Channel = {
      id: `dm-${crypto.randomUUID().slice(0, 8)}`,
      type: 'dm',
      name: `${me.name} & ${target.name}`,
      description: 'Private 1-on-1 home message',
      defaultTtlSeconds: 0,
      participantIds: [memberId, target.id],
      createdAt: now,
      lastMessageAt: now,
      lastMessagePreview: 'Start a private conversation',
      lastSenderName: '',
    };
    state.channels.push(channel);
    saveState(state);
    broadcastEvent({type: 'channel:created', channel}, channel.participantIds);
    res.status(201).json({channel});
    return;
  }

  // Create custom household room
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 40) : '';
  const description =
    typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 140) : '';
  const ttlRaw = Number(req.body?.defaultTtlSeconds ?? 0) as SelfDestructSeconds;
  const defaultTtlSeconds: SelfDestructSeconds = VALID_TTL_VALUES.includes(ttlRaw) ? ttlRaw : 0;

  if (name.length < 2) {
    res.status(400).json({error: 'Room name must be at least 2 characters.'});
    return;
  }

  const now = Date.now();
  const channel: Channel = {
    id: `room-${crypto.randomUUID().slice(0, 8)}`,
    type: 'room',
    name,
    description: description || 'Custom household room',
    defaultTtlSeconds,
    participantIds: [],
    createdAt: now,
    lastMessageAt: now,
    lastMessagePreview:
      defaultTtlSeconds > 0 ? 'Self-destruct timer active' : 'Room created — say hello',
    lastSenderName: '',
  };
  state.channels.push(channel);
  saveState(state);
  broadcastEvent({type: 'channel:created', channel});
  res.status(201).json({channel});
});

app.patch('/api/channels/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const channel = state.channels.find((c) => c.id === req.params.id);
  if (!channel || !canAccessChannel(channel, req.memberId!)) {
    res.status(404).json({error: 'Room not found.'});
    return;
  }

  if (req.body?.defaultTtlSeconds !== undefined) {
    const ttl = Number(req.body.defaultTtlSeconds) as SelfDestructSeconds;
    if (!VALID_TTL_VALUES.includes(ttl)) {
      res.status(400).json({error: 'Invalid self-destruct timer.'});
      return;
    }
    channel.defaultTtlSeconds = ttl;
  }
  if (typeof req.body?.description === 'string') {
    channel.description = req.body.description.trim().slice(0, 140);
  }
  if (req.body?.pinnedNoteText !== undefined) {
    const rawNote =
      typeof req.body.pinnedNoteText === 'string' ? req.body.pinnedNoteText.trim() : '';
    if (!rawNote) {
      channel.pinnedNote = null;
    } else {
      const editor = state.members.find((m) => m.id === req.memberId);
      channel.pinnedNote = {
        text: rawNote.slice(0, 600),
        updatedBy: editor?.name || 'Family',
        updatedAt: Date.now(),
      };
    }
  }
  saveState(state);
  broadcastEvent(
    {type: 'channel:updated', channel},
    channel.type === 'dm' ? channel.participantIds : undefined,
  );
  res.json({channel});
});

app.delete('/api/channels/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const idx = state.channels.findIndex((c) => c.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({error: 'Room not found.'});
    return;
  }
  const channel = state.channels[idx];
  if (channel.isSystem) {
    res.status(400).json({error: 'Family Hearth is the main household chat and cannot be deleted.'});
    return;
  }
  if (!canAccessChannel(channel, req.memberId!)) {
    res.status(403).json({error: 'Access denied.'});
    return;
  }

  const remainingMessages: StoredMessage[] = [];
  for (const msg of state.messages) {
    if (msg.channelId === channel.id) {
      if (msg.attachment) safeUnlinkUpload(msg.attachment.storedName);
    } else {
      remainingMessages.push(msg);
    }
  }
  state.messages = remainingMessages;
  state.channels.splice(idx, 1);
  saveState(state);

  activeCalls.delete(channel.id);
  broadcastEvent(
    {type: 'channel:deleted', channelId: channel.id},
    channel.type === 'dm' ? channel.participantIds : undefined,
  );
  broadcastStorageUpdate();
  res.json({deleted: true, channelId: channel.id});
});

// --- Messages & File Uploads ---
app.get('/api/channels/:id/messages', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  purgeExpiredMessages();
  const channel = state.channels.find((c) => c.id === req.params.id);
  if (!channel || !canAccessChannel(channel, req.memberId!)) {
    res.status(404).json({error: 'Conversation not found.'});
    return;
  }
  const messages = state.messages
    .filter((m) => m.channelId === channel.id)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(toPublicMessage);
  res.json({messages});
});

app.post('/api/channels/:id/messages', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const channel = state.channels.find((c) => c.id === req.params.id);
  if (!channel || !canAccessChannel(channel, req.memberId!)) {
    res.status(404).json({error: 'Conversation not found.'});
    return;
  }
  const sender = state.members.find((m) => m.id === req.memberId!);
  if (!sender) {
    res.status(401).json({error: 'Member not found.'});
    return;
  }

  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 4000) {
    res.status(400).json({error: 'Message must be between 1 and 4000 characters.'});
    return;
  }

  const ttlRaw =
    req.body?.ttlSeconds !== undefined
      ? (Number(req.body.ttlSeconds) as SelfDestructSeconds)
      : channel.defaultTtlSeconds;
  const ttlSeconds: SelfDestructSeconds = VALID_TTL_VALUES.includes(ttlRaw) ? ttlRaw : 0;

  const now = Date.now();
  const replyTo = buildReplyRefForChannel(channel.id, req.body?.replyToId);
  const storedMsg: StoredMessage = {
    id: crypto.randomUUID(),
    channelId: channel.id,
    senderId: sender.id,
    senderName: sender.name,
    senderTone: sender.tone,
    text,
    attachment: null,
    replyTo,
    reactions: {},
    createdAt: now,
    expiresAt: ttlSeconds > 0 ? now + ttlSeconds * 1000 : null,
  };

  state.messages.push(storedMsg);
  refreshChannelPreview(channel);
  saveState(state);

  const publicMsg = toPublicMessage(storedMsg);
  const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
  broadcastEvent({type: 'message:new', message: publicMsg, channel}, recipients);
  broadcastStorageUpdate();

  res.status(201).json({message: publicMsg, channel});
});

app.post(
  '/api/channels/:id/upload',
  requireAuth,
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err) {
        const msg =
          err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? 'File exceeds the 500 MB home transfer limit.'
            : 'Upload failed. Please try another file.';
        res.status(400).json({error: msg});
        return;
      }
      next();
    });
  },
  (req: AuthenticatedRequest, res: Response) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({error: 'No file provided.'});
      return;
    }

    const channel = state.channels.find((c) => c.id === req.params.id);
    if (!channel || !canAccessChannel(channel, req.memberId!)) {
      safeUnlinkUpload(file.filename);
      res.status(404).json({error: 'Conversation not found.'});
      return;
    }

    const sender = state.members.find((m) => m.id === req.memberId!);
    if (!sender) {
      safeUnlinkUpload(file.filename);
      res.status(401).json({error: 'Member not found.'});
      return;
    }

    const caption = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 2000) : '';
    const ttlRaw =
      req.body?.ttlSeconds !== undefined
        ? (Number(req.body.ttlSeconds) as SelfDestructSeconds)
        : channel.defaultTtlSeconds;
    const ttlSeconds: SelfDestructSeconds = VALID_TTL_VALUES.includes(ttlRaw) ? ttlRaw : 0;

    const mimeType = file.mimetype || 'application/octet-stream';
    const isImage = SAFE_IMAGE_MIMES.has(mimeType.toLowerCase());
    const originalName = sanitizeOriginalFilename(file.originalname);

    const attachment: StoredAttachment = {
      id: crypto.randomUUID(),
      storedName: file.filename,
      originalName,
      mimeType,
      sizeBytes: file.size,
      isImage,
    };

    const now = Date.now();
    const replyTo = buildReplyRefForChannel(channel.id, req.body?.replyToId);
    const storedMsg: StoredMessage = {
      id: crypto.randomUUID(),
      channelId: channel.id,
      senderId: sender.id,
      senderName: sender.name,
      senderTone: sender.tone,
      text: caption,
      attachment,
      replyTo,
      reactions: {},
      createdAt: now,
      expiresAt: ttlSeconds > 0 ? now + ttlSeconds * 1000 : null,
    };

    state.messages.push(storedMsg);
    refreshChannelPreview(channel);
    saveState(state);

    const publicMsg = toPublicMessage(storedMsg);
    const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
    broadcastEvent({type: 'message:new', message: publicMsg, channel}, recipients);
    broadcastStorageUpdate();

    res.status(201).json({message: publicMsg, channel});
  },
);

// --- Chunked Large-File Upload Pipeline (up to 500 MB per file on Home Server) ---
app.post(
  '/api/channels/:id/upload-init',
  requireAuth,
  (req: AuthenticatedRequest, res: Response) => {
    const channel = state.channels.find((c) => c.id === req.params.id);
    if (!channel || !canAccessChannel(channel, req.memberId!)) {
      res.status(404).json({error: 'Conversation not found.'});
      return;
    }

    const totalBytes = Number(req.body?.totalBytes);
    const totalChunks = Number(req.body?.totalChunks);
    if (
      !Number.isFinite(totalBytes) ||
      totalBytes <= 0 ||
      totalBytes > MAX_HOME_UPLOAD_BYTES
    ) {
      res.status(400).json({error: 'File must be between 1 byte and 500 MB.'});
      return;
    }
    if (
      !Number.isInteger(totalChunks) ||
      totalChunks < 1 ||
      totalChunks > MAX_UPLOAD_CHUNKS
    ) {
      res.status(400).json({error: 'Invalid chunk count for file transfer.'});
      return;
    }

    const originalName = sanitizeOriginalFilename(
      typeof req.body?.originalName === 'string' ? req.body.originalName : 'file',
    );
    const mimeType =
      typeof req.body?.mimeType === 'string' && req.body.mimeType.trim()
        ? req.body.mimeType.trim().slice(0, 120)
        : 'application/octet-stream';
    const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 2000) : '';
    const ttlRaw =
      req.body?.ttlSeconds !== undefined
        ? (Number(req.body.ttlSeconds) as SelfDestructSeconds)
        : channel.defaultTtlSeconds;
    const ttlSeconds: SelfDestructSeconds = VALID_TTL_VALUES.includes(ttlRaw) ? ttlRaw : 0;
    const replyToId =
      typeof req.body?.replyToId === 'string' && req.body.replyToId.trim()
        ? req.body.replyToId.trim()
        : null;

    const uploadId = crypto.randomUUID();
    const sessionDir = path.resolve(UPLOAD_CHUNKS_DIR, uploadId);
    if (!sessionDir.startsWith(UPLOAD_CHUNKS_DIR + path.sep)) {
      res.status(400).json({error: 'Invalid upload directory.'});
      return;
    }
    fs.mkdirSync(sessionDir, {recursive: true});

    chunkUploadSessions.set(uploadId, {
      uploadId,
      channelId: channel.id,
      memberId: req.memberId!,
      originalName,
      mimeType,
      totalBytes,
      totalChunks,
      receivedBytes: 0,
      receivedChunks: new Set<number>(),
      text,
      ttlSeconds,
      replyToId,
      createdAt: Date.now(),
    });

    res.status(201).json({
      uploadId,
      chunkSizeBytes: UPLOAD_CHUNK_TARGET_BYTES,
    });
  },
);

app.post(
  '/api/channels/:id/upload-chunk',
  requireAuth,
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    chunkUpload.single('chunk')(req, res, (err: unknown) => {
      if (err) {
        res.status(400).json({error: 'Chunk upload failed or exceeded chunk limit.'});
        return;
      }
      next();
    });
  },
  (req: AuthenticatedRequest, res: Response) => {
    const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
    const chunkIndex = Number(req.body?.chunkIndex);
    const file = req.file;

    const session = chunkUploadSessions.get(uploadId);
    if (
      !session ||
      session.memberId !== req.memberId ||
      session.channelId !== req.params.id
    ) {
      res.status(404).json({error: 'Upload session not found or expired.'});
      return;
    }
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(400).json({error: 'Missing file chunk payload.'});
      return;
    }
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
      res.status(400).json({error: 'Invalid chunk index.'});
      return;
    }

    const sessionDir = path.resolve(UPLOAD_CHUNKS_DIR, session.uploadId);
    const chunkPath = path.resolve(sessionDir, `chunk-${chunkIndex}.part`);
    if (
      !sessionDir.startsWith(UPLOAD_CHUNKS_DIR + path.sep) ||
      !chunkPath.startsWith(sessionDir + path.sep)
    ) {
      res.status(400).json({error: 'Invalid chunk path.'});
      return;
    }

    if (!session.receivedChunks.has(chunkIndex)) {
      if (session.receivedBytes + file.buffer.length > MAX_HOME_UPLOAD_BYTES + 1024 * 1024) {
        chunkUploadSessions.delete(session.uploadId);
        cleanupChunkSessionDir(session.uploadId);
        res.status(400).json({error: 'File exceeds the 500 MB home transfer limit.'});
        return;
      }
      session.receivedBytes += file.buffer.length;
    }

    try {
      fs.writeFileSync(chunkPath, file.buffer);
      session.receivedChunks.add(chunkIndex);
      res.json({
        received: true,
        chunkIndex,
        receivedCount: session.receivedChunks.size,
      });
    } catch (err) {
      console.error('Failed writing upload chunk:', err);
      res.status(500).json({error: 'Could not save uploaded file chunk.'});
    }
  },
);

app.post(
  '/api/channels/:id/upload-complete',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
    const session = chunkUploadSessions.get(uploadId);
    if (
      !session ||
      session.memberId !== req.memberId ||
      session.channelId !== req.params.id
    ) {
      res.status(404).json({error: 'Upload session not found or expired.'});
      return;
    }

    const channel = state.channels.find((c) => c.id === session.channelId);
    const sender = state.members.find((m) => m.id === session.memberId);
    if (!channel || !sender || !canAccessChannel(channel, sender.id)) {
      chunkUploadSessions.delete(uploadId);
      cleanupChunkSessionDir(uploadId);
      res.status(404).json({error: 'Conversation not found.'});
      return;
    }

    if (session.receivedChunks.size !== session.totalChunks) {
      res.status(400).json({
        error: `Upload incomplete (${session.receivedChunks.size}/${session.totalChunks} chunks received).`,
      });
      return;
    }

    const sessionDir = path.resolve(UPLOAD_CHUNKS_DIR, session.uploadId);
    const ext = path
      .extname(session.originalName || '')
      .toLowerCase()
      .replace(/[^a-z0-9.]/g, '');
    const safeExt = ext.length > 0 && ext.length <= 10 ? ext : '.bin';
    const storedName = `${crypto.randomUUID()}${safeExt}`;
    const destPath = path.resolve(UPLOADS_DIR, storedName);
    if (
      !sessionDir.startsWith(UPLOAD_CHUNKS_DIR + path.sep) ||
      !destPath.startsWith(UPLOADS_DIR + path.sep)
    ) {
      chunkUploadSessions.delete(uploadId);
      cleanupChunkSessionDir(uploadId);
      res.status(400).json({error: 'Invalid destination path.'});
      return;
    }

    try {
      const writeStream = fs.createWriteStream(destPath);
      let finalSize = 0;

      for (let i = 0; i < session.totalChunks; i += 1) {
        const chunkPath = path.resolve(sessionDir, `chunk-${i}.part`);
        if (!chunkPath.startsWith(sessionDir + path.sep) || !fs.existsSync(chunkPath)) {
          throw new Error(`Missing chunk ${i}`);
        }
        const stat = fs.statSync(chunkPath);
        finalSize += stat.size;
        if (finalSize > MAX_HOME_UPLOAD_BYTES) {
          throw new Error('File exceeds 500 MB limit.');
        }
        await new Promise<void>((resolve, reject) => {
          const readStream = fs.createReadStream(chunkPath);
          readStream.on('error', reject);
          readStream.on('end', () => resolve());
          readStream.pipe(writeStream, {end: false});
        });
      }

      await new Promise<void>((resolve, reject) => {
        writeStream.on('error', reject);
        writeStream.on('finish', () => resolve());
        writeStream.end();
      });

      chunkUploadSessions.delete(uploadId);
      cleanupChunkSessionDir(uploadId);

      const isImage = SAFE_IMAGE_MIMES.has(session.mimeType.toLowerCase());
      const attachment: StoredAttachment = {
        id: crypto.randomUUID(),
        storedName,
        originalName: session.originalName,
        mimeType: session.mimeType,
        sizeBytes: finalSize,
        isImage,
      };

      const now = Date.now();
      const replyTo = buildReplyRefForChannel(channel.id, session.replyToId);
      const storedMsg: StoredMessage = {
        id: crypto.randomUUID(),
        channelId: channel.id,
        senderId: sender.id,
        senderName: sender.name,
        senderTone: sender.tone,
        text: session.text,
        attachment,
        replyTo,
        reactions: {},
        createdAt: now,
        expiresAt: session.ttlSeconds > 0 ? now + session.ttlSeconds * 1000 : null,
      };

      state.messages.push(storedMsg);
      refreshChannelPreview(channel);
      saveState(state);

      const publicMsg = toPublicMessage(storedMsg);
      const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
      broadcastEvent({type: 'message:new', message: publicMsg, channel}, recipients);
      broadcastStorageUpdate();

      res.status(201).json({message: publicMsg, channel});
    } catch (err) {
      safeUnlinkUpload(storedName);
      chunkUploadSessions.delete(uploadId);
      cleanupChunkSessionDir(uploadId);
      console.error('Failed assembling chunked upload:', err);
      res.status(500).json({error: 'Could not finalize large file upload.'});
    }
  },
);

app.patch('/api/messages/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const msg = state.messages.find((m) => m.id === req.params.id);
  if (!msg) {
    res.status(404).json({error: 'Message not found.'});
    return;
  }
  const channel = state.channels.find((c) => c.id === msg.channelId);
  if (!channel || !canAccessChannel(channel, req.memberId!)) {
    res.status(403).json({error: 'Access denied.'});
    return;
  }
  if (msg.senderId !== req.memberId) {
    res.status(403).json({error: 'You can only edit your own messages.'});
    return;
  }

  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (text.length > 4000) {
    res.status(400).json({error: 'Message must be 4000 characters or fewer.'});
    return;
  }
  if (!text && !msg.attachment) {
    res.status(400).json({error: 'Message text cannot be empty.'});
    return;
  }

  msg.text = text;
  msg.editedAt = Date.now();
  refreshChannelPreview(channel);
  saveState(state);

  const publicMsg = toPublicMessage(msg);
  const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
  broadcastEvent({type: 'message:updated', message: publicMsg, channel}, recipients);

  res.json({message: publicMsg, channel});
});

app.delete('/api/messages/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const idx = state.messages.findIndex((m) => m.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({error: 'Message not found.'});
    return;
  }
  const msg = state.messages[idx];
  const channel = state.channels.find((c) => c.id === msg.channelId);
  if (!channel || !canAccessChannel(channel, req.memberId!)) {
    res.status(403).json({error: 'Access denied.'});
    return;
  }

  if (msg.attachment) {
    safeUnlinkUpload(msg.attachment.storedName);
  }
  state.messages.splice(idx, 1);
  refreshChannelPreview(channel);
  saveState(state);

  const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
  broadcastEvent({type: 'message:deleted', messageId: msg.id, channelId: channel.id}, recipients);
  broadcastEvent({type: 'channel:updated', channel}, recipients);
  broadcastStorageUpdate();

  res.json({deleted: true, messageId: msg.id});
});

app.post('/api/messages/:id/reactions', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const msg = state.messages.find((m) => m.id === req.params.id);
  if (!msg) {
    res.status(404).json({error: 'Message not found.'});
    return;
  }
  const channel = state.channels.find((c) => c.id === msg.channelId);
  if (!channel || !canAccessChannel(channel, req.memberId!)) {
    res.status(403).json({error: 'Access denied.'});
    return;
  }

  const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji.trim() : '';
  if (!(QUICK_REACTION_EMOJIS as readonly string[]).includes(emoji)) {
    res.status(400).json({error: 'Unsupported reaction emoji.'});
    return;
  }

  const nextReactions: Record<string, string[]> = {...(msg.reactions || {})};
  const currentList = Array.isArray(nextReactions[emoji]) ? [...nextReactions[emoji]] : [];
  const existingIdx = currentList.indexOf(req.memberId!);
  if (existingIdx >= 0) {
    currentList.splice(existingIdx, 1);
  } else {
    currentList.push(req.memberId!);
  }

  if (currentList.length === 0) {
    delete nextReactions[emoji];
  } else {
    nextReactions[emoji] = currentList;
  }
  msg.reactions = nextReactions;
  saveState(state);

  const publicMsg = toPublicMessage(msg);
  const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
  broadcastEvent({type: 'message:updated', message: publicMsg, channel}, recipients);
  res.json({message: publicMsg, channel});
});

app.get('/api/messages/search', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  purgeExpiredMessages();
  const qRaw = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!qRaw || qRaw.length > 120) {
    res.json({results: []});
    return;
  }
  const needle = qRaw.toLowerCase();
  const filterChannelId =
    typeof req.query.channelId === 'string' && req.query.channelId.trim()
      ? req.query.channelId.trim()
      : null;

  const accessibleChannels = new Map(
    getVisibleChannels(req.memberId!).map((ch) => [ch.id, ch]),
  );

  const hits: SearchMessageHit[] = [];
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const msg = state.messages[i];
    if (filterChannelId && msg.channelId !== filterChannelId) continue;
    const ch = accessibleChannels.get(msg.channelId);
    if (!ch) continue;

    const textMatch = msg.text.toLowerCase().includes(needle);
    const fileMatch = Boolean(msg.attachment?.originalName.toLowerCase().includes(needle));
    const senderMatch = msg.senderName.toLowerCase().includes(needle);
    if (!textMatch && !fileMatch && !senderMatch) continue;

    hits.push({
      messageId: msg.id,
      channelId: ch.id,
      channelName: ch.name,
      senderName: msg.senderName,
      senderTone: msg.senderTone,
      text: msg.text,
      attachmentName: msg.attachment?.originalName || null,
      createdAt: msg.createdAt,
    });
    if (hits.length >= 60) break;
  }

  res.json({results: hits});
});

// Authenticated + file-token protected local file download/preview
app.get('/api/files/:id', (req: Request, res: Response) => {
  const fileId = req.params.id;
  const authHeader = req.headers.authorization || '';
  const bearerPayload = authHeader.startsWith('Bearer ')
    ? verifySessionToken(authHeader.slice(7).trim())
    : null;
  const ft = typeof req.query.ft === 'string' ? req.query.ft : undefined;
  const fileTokenValid = verifyFileToken(fileId, ft);

  if (!bearerPayload && !fileTokenValid) {
    res.status(401).json({error: 'Unauthorized file request.'});
    return;
  }

  const msg = state.messages.find((m) => m.attachment?.id === fileId);
  if (!msg || !msg.attachment) {
    res.status(404).json({error: 'File not found or expired.'});
    return;
  }
  if (bearerPayload && !fileTokenValid) {
    const ch = state.channels.find((c) => c.id === msg.channelId);
    if (!ch || !canAccessChannel(ch, bearerPayload.memberId)) {
      res.status(403).json({error: 'Access denied.'});
      return;
    }
  }
  if (msg.expiresAt !== null && msg.expiresAt <= Date.now()) {
    purgeExpiredMessages();
    res.status(410).json({error: 'This file has self-destructed.'});
    return;
  }

  const resolvedPath = path.resolve(UPLOADS_DIR, msg.attachment.storedName);
  if (!resolvedPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
    res.status(404).json({error: 'File no longer exists on disk.'});
    return;
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');

  const isInlineAudio = (msg.attachment.mimeType || '').toLowerCase().startsWith('audio/');
  const forceDownload = req.query.download === '1' || (!msg.attachment.isImage && !isInlineAudio);
  const safeFileName = msg.attachment.originalName.replace(/["\\\r\n]/g, '_');

  if (forceDownload) {
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
  } else {
    res.setHeader('Content-Disposition', `inline; filename="${safeFileName}"`);
  }
  res.setHeader('Content-Type', msg.attachment.mimeType || 'application/octet-stream');
  res.sendFile(resolvedPath);
});

// --- Photo Gallery ---
app.get('/api/gallery', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  purgeExpiredMessages();
  const visibleChannelMap = new Map(
    getVisibleChannels(req.memberId!).map((ch) => [ch.id, ch]),
  );

  const items: GalleryItem[] = [];
  for (const msg of state.messages) {
    if (!msg.attachment || !msg.attachment.isImage) continue;
    const ch = visibleChannelMap.get(msg.channelId);
    if (!ch) continue;
    const pubAtt = toPublicAttachment(msg.attachment);
    if (!pubAtt) continue;
    items.push({
      messageId: msg.id,
      channelId: ch.id,
      channelName: ch.name,
      senderId: msg.senderId,
      senderName: msg.senderName,
      senderTone: msg.senderTone,
      caption: msg.text,
      createdAt: msg.createdAt,
      expiresAt: msg.expiresAt,
      attachment: pubAtt,
    });
  }

  items.sort((a, b) => b.createdAt - a.createdAt);
  res.json({items});
});

// --- Storage Stats & Cleanup ---
app.get('/api/storage', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  purgeExpiredMessages();
  res.json({storage: computeStorageStats(req.memberId!)});
});

app.post('/api/storage/cleanup', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const action = req.body?.action;

  if (action === 'purge_expired') {
    const result = purgeExpiredMessages();
    res.json({
      removedCount: result.removedCount,
      freedBytes: result.freedBytes,
      storage: computeStorageStats(req.memberId!),
    });
    return;
  }

  if (action === 'older_than_days') {
    const days = Number(req.body?.days);
    if (![1, 7, 30].includes(days)) {
      res.status(400).json({error: 'Choose 1, 7, or 30 days.'});
      return;
    }
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const accessibleChannelIds = new Set(
      getVisibleChannels(req.memberId!).map((ch) => ch.id),
    );
    const removedIds: string[] = [];
    const affectedChannels = new Set<string>();
    const removedByChannel = new Map<string, string[]>();
    let freedBytes = 0;

    state.messages = state.messages.filter((msg) => {
      if (
        msg.attachment &&
        msg.createdAt < cutoff &&
        accessibleChannelIds.has(msg.channelId)
      ) {
        freedBytes += msg.attachment.sizeBytes;
        safeUnlinkUpload(msg.attachment.storedName);
        removedIds.push(msg.id);
        affectedChannels.add(msg.channelId);
        const list = removedByChannel.get(msg.channelId) || [];
        list.push(msg.id);
        removedByChannel.set(msg.channelId, list);
        return false;
      }
      return true;
    });

    for (const chId of affectedChannels) {
      const ch = state.channels.find((c) => c.id === chId);
      if (ch) refreshChannelPreview(ch);
    }
    saveState(state);

    if (removedIds.length > 0) {
      broadcastExpiredMessagesScoped(removedByChannel);
    }
    const storage = computeStorageStats(req.memberId!);
    broadcastStorageUpdate();
    res.json({removedCount: removedIds.length, freedBytes, storage});
    return;
  }

  if (action === 'clear_room_media') {
    const channelId = typeof req.body?.channelId === 'string' ? req.body.channelId : '';
    const ch = state.channels.find((c) => c.id === channelId);
    if (!ch || !canAccessChannel(ch, req.memberId!)) {
      res.status(404).json({error: 'Room not found.'});
      return;
    }

    const removedIds: string[] = [];
    let freedBytes = 0;

    state.messages = state.messages.filter((msg) => {
      if (msg.channelId === channelId && msg.attachment) {
        freedBytes += msg.attachment.sizeBytes;
        safeUnlinkUpload(msg.attachment.storedName);
        removedIds.push(msg.id);
        return false;
      }
      return true;
    });

    refreshChannelPreview(ch);
    saveState(state);

    if (removedIds.length > 0) {
      broadcastEvent(
        {
          type: 'messages:expired',
          messageIds: removedIds,
          channelIds: [channelId],
        },
        ch.type === 'dm' ? ch.participantIds : undefined,
      );
    }
    const storage = computeStorageStats(req.memberId!);
    broadcastStorageUpdate();
    res.json({removedCount: removedIds.length, freedBytes, storage});
    return;
  }

  res.status(400).json({error: 'Unknown cleanup action.'});
});

// --- Full-Media Vault Backup & Verified Restore (Home Server) ---
app.post('/api/vault/backup-ticket', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  const ft = signFileToken('vault-backup');
  res.json({
    downloadPath: `/api/vault/backup?ft=${encodeURIComponent(ft)}`,
  });
});

app.get('/api/vault/backup', (req: Request, res: Response) => {
  const authHeader = req.headers.authorization || '';
  const bearerValid = authHeader.startsWith('Bearer ')
    ? verifySessionToken(authHeader.slice(7).trim()) !== null
    : false;
  const ft = typeof req.query.ft === 'string' ? req.query.ft : undefined;
  const ticketValid = verifyFileToken('vault-backup', ft);

  if (!bearerValid && !ticketValid) {
    res.status(401).json({error: 'Unauthorized backup download.'});
    return;
  }

  try {
    purgeExpiredMessages();
    const stateSnapshot = {
      ...state,
      // Never embed the live session signing secret inside portable backup archives
      sessionSecret: undefined,
    };

    const entries: Array<{name: string; data: Buffer}> = [];
    let includedFiles = 0;
    if (fs.existsSync(UPLOADS_DIR)) {
      const files = fs.readdirSync(UPLOADS_DIR);
      for (const fileName of files) {
        if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
          continue;
        }
        const fullPath = path.resolve(UPLOADS_DIR, fileName);
        if (!fullPath.startsWith(UPLOADS_DIR + path.sep)) continue;
        try {
          const stat = fs.statSync(fullPath);
          if (!stat.isFile()) continue;
          entries.push({
            name: `uploads/${fileName}`,
            data: fs.readFileSync(fullPath),
          });
          includedFiles++;
        } catch {
          // Skip unreadable files
        }
      }
    }

    const manifest = {
      format: 'howl-vault-backup-v1',
      createdAt: new Date().toISOString(),
      householdName: state.householdName,
      memberCount: state.members.length,
      channelCount: state.channels.length,
      messageCount: state.messages.length,
      fileCount: includedFiles,
    };

    entries.unshift(
      {name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8')},
      {name: 'howl-state.json', data: Buffer.from(JSON.stringify(stateSnapshot, null, 2), 'utf-8')},
    );

    const zipBuf = createZipBuffer(entries);
    const stamp = new Date().toISOString().slice(0, 10);
    const fileName = `Howl-Vault-Backup-${stamp}.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', String(zipBuf.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(zipBuf);
  } catch (err) {
    console.error('Failed to generate vault backup ZIP:', err);
    res.status(500).json({error: 'Could not package vault backup.'});
  }
});

app.post(
  '/api/vault/restore',
  requireAuth,
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    restoreUpload.single('file')(req, res, (err: unknown) => {
      if (err) {
        const msg =
          err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? 'Backup file exceeds the 260 MB restore limit.'
            : 'Could not read uploaded backup file.';
        res.status(400).json({error: msg});
        return;
      }
      next();
    });
  },
  (req: AuthenticatedRequest, res: Response) => {
    const file = req.file;
    if (!file || !file.buffer || file.buffer.length < 22) {
      res.status(400).json({error: 'Select a valid Howl Vault Backup (.zip) file.'});
      return;
    }

    try {
      const entries = parseZipBuffer(file.buffer);
      const stateEntry = entries.find(
        (e) => e.name === 'howl-state.json' || e.name.endsWith('/howl-state.json'),
      );
      if (!stateEntry) {
        res.status(400).json({error: 'Backup archive is missing howl-state.json.'});
        return;
      }

      const parsed = JSON.parse(stateEntry.data.toString('utf-8')) as Partial<PersistedState>;
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !Array.isArray(parsed.members) ||
        !Array.isArray(parsed.channels) ||
        !Array.isArray(parsed.messages)
      ) {
        res.status(400).json({error: 'Backup state file is invalid or incompatible.'});
        return;
      }

      const callerBefore = state.members.find((m) => m.id === req.memberId);

      // Extract media files strictly confined inside UPLOADS_DIR
      const uploadEntries = entries.filter((e) => e.name.startsWith('uploads/') && !e.name.endsWith('/'));
      const restoredFileNames = new Set<string>();

      // Clear existing upload files safely before restoring backup uploads
      if (fs.existsSync(UPLOADS_DIR)) {
        for (const existing of fs.readdirSync(UPLOADS_DIR)) {
          safeUnlinkUpload(existing);
        }
      } else {
        fs.mkdirSync(UPLOADS_DIR, {recursive: true});
      }

      for (const entry of uploadEntries) {
        const baseName = path.basename(entry.name);
        if (!baseName || baseName === '.' || baseName === '..' || baseName.includes('/') || baseName.includes('\\')) {
          continue;
        }
        const targetPath = path.resolve(UPLOADS_DIR, baseName);
        if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
          throw new Error('Unsafe upload path inside backup archive.');
        }
        fs.writeFileSync(targetPath, entry.data);
        restoredFileNames.add(baseName);
      }

      const restoredMembers: StoredMember[] = parsed.members
        .filter((m): m is StoredMember => Boolean(m && typeof m.id === 'string' && typeof m.name === 'string'))
        .map((m) => ({
          id: m.id,
          name: m.name.trim().slice(0, 32) || 'Family',
          tone: VALID_TONES.includes(m.tone) ? m.tone : 'pine',
          joinedAt: typeof m.joinedAt === 'number' ? m.joinedAt : Date.now(),
          lastSeenAt: typeof m.lastSeenAt === 'number' ? m.lastSeenAt : Date.now(),
        }));

      // Keep the caller signed in cleanly even if their ID wasn't in the older backup
      let callerAfter = restoredMembers.find((m) => m.id === req.memberId);
      if (!callerAfter && callerBefore) {
        callerAfter = restoredMembers.find(
          (m) => m.name.toLowerCase() === callerBefore.name.toLowerCase(),
        );
      }
      if (!callerAfter && callerBefore) {
        callerAfter = {...callerBefore, lastSeenAt: Date.now()};
        restoredMembers.push(callerAfter);
      }

      const restoredChannels: Channel[] = parsed.channels
        .filter((c): c is Channel => Boolean(c && typeof c.id === 'string' && typeof c.name === 'string'))
        .map((c) => ({
          ...c,
          participantIds: Array.isArray(c.participantIds) ? c.participantIds : [],
          pinnedNote: c.pinnedNote ?? null,
        }));

      const restoredMessages: StoredMessage[] = parsed.messages
        .filter((m): m is StoredMessage => Boolean(m && typeof m.id === 'string' && typeof m.channelId === 'string'))
        .map((m) => ({
          ...m,
          text: typeof m.text === 'string' ? m.text : '',
          attachment: m.attachment || null,
          replyTo: m.replyTo || null,
          reactions: m.reactions && typeof m.reactions === 'object' ? m.reactions : {},
        }));

      // Replace live state in place while preserving current active session secret & passcode if backup omitted passcode
      state.householdName =
        typeof parsed.householdName === 'string' && parsed.householdName.trim()
          ? parsed.householdName.trim().slice(0, 48)
          : state.householdName;
      if (typeof parsed.passcodeSalt === 'string' && typeof parsed.passcodeHash === 'string') {
        state.passcodeSalt = parsed.passcodeSalt;
        state.passcodeHash = parsed.passcodeHash;
      }
      state.sessionSecret = activeSessionSecret;
      state.members = restoredMembers;
      state.channels = restoredChannels.length > 0 ? restoredChannels : createInitialState().channels;
      state.messages = restoredMessages;
      if (typeof parsed.githubRepo === 'string') {
        state.githubRepo = parsed.githubRepo;
      }

      saveState(state);

      const finalCallerId = callerAfter?.id || req.memberId!;
      const freshToken = signSessionToken(finalCallerId);
      const publicMembers = getPublicMembers();
      const publicSelf =
        publicMembers.find((m) => m.id === finalCallerId) ||
        (callerAfter ? {...callerAfter, online: true} : null);

      broadcastEvent({type: 'state:restored'});
      broadcastEvent({type: 'presence:update', members: publicMembers});
      broadcastStorageUpdate();

      res.json({
        restored: true,
        token: freshToken,
        member: publicSelf,
        householdName: state.householdName,
        messageCount: state.messages.length,
        fileCount: restoredFileNames.size,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to restore vault backup.';
      res.status(400).json({error: msg});
    }
  },
);

// --- Local Root CA Download (strictly confined to local certs/ directory; never exposes private keys) ---
app.get('/api/install/ca-cert', (_req: Request, res: Response) => {
  if (!SERVER_HTTPS_ENABLED || !hasLocalCaCert()) {
    res.status(404).json({error: 'Local root CA certificate is not configured on this host.'});
    return;
  }
  const resolvedCa = path.resolve(CERTS_DIR, 'howl-rootCA.pem');
  if (!resolvedCa.startsWith(CERTS_DIR + path.sep) || !fs.existsSync(resolvedCa)) {
    res.status(404).json({error: 'Local root CA certificate not found.'});
    return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'application/x-x509-ca-cert');
  res.setHeader('Content-Disposition', 'attachment; filename="Howl-Home-RootCA.crt"');
  res.sendFile(resolvedCa);
});

// --- Standalone Installer Catalog, Local PC Hosting & GitHub Releases Config ---
app.get('/api/install/catalog', (_req: Request, res: Response) => {
  res.json({installers: getStandaloneInstallersInfo()});
});

app.patch('/api/install/config', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (ENV_RELEASES_REPO) {
    res.status(400).json({
      error: 'GitHub Releases repository is locked via HOWL_RELEASES_REPO in server environment.',
    });
    return;
  }
  const rawRepo = typeof req.body?.githubRepo === 'string' ? req.body.githubRepo.trim() : '';
  if (!rawRepo) {
    state.githubRepo = '';
    saveState(state);
    const installers = getStandaloneInstallersInfo(true);
    broadcastEvent({type: 'installers:updated', installers});
    res.json({installers});
    return;
  }

  const normalized = normalizeGithubRepoSlug(rawRepo);
  if (!normalized) {
    res.status(400).json({
      error: 'Enter a valid GitHub repository like username/howl or paste its GitHub URL.',
    });
    return;
  }

  state.githubRepo = normalized;
  saveState(state);
  const installers = getStandaloneInstallersInfo(true);
  broadcastEvent({type: 'installers:updated', installers});
  res.json({installers});
});

app.get('/api/install/windows-kit', (req: Request, res: Response) => {
  const authHeader = req.headers.authorization || '';
  const bearerValid = authHeader.startsWith('Bearer ')
    ? verifySessionToken(authHeader.slice(7).trim()) !== null
    : false;
  const ft = typeof req.query.ft === 'string' ? req.query.ft : undefined;
  const tokenValid = verifyFileToken('windows-kit', ft);

  if (!bearerValid && !tokenValid) {
    res.status(401).json({error: 'Household unlock required to download the Windows 11 Kit.'});
    return;
  }

  try {
    const {projectRoot, entries, missingFiles} = collectSafeProjectFilesForKit();
    if (missingFiles.length > 0) {
      res.status(503).json({
        error: `This Howl server instance is missing source files required to package the Windows 11 Kit (${missingFiles.slice(0, 5).join(', ')}). Download the fresh Windows 11 Kit from the live Howl web preview instead of an older installed .exe.`,
        missingFiles,
      });
      return;
    }

    const rootPrefix = 'Howl-Windows11-Kit';
    const scripts = buildWindowsLauncherScripts(state.householdName);

    entries.push({
      name: `${rootPrefix}/Start-Howl-Windows11.bat`,
      data: Buffer.from(scripts.batContent, 'utf-8'),
    });
    entries.push({
      name: `${rootPrefix}/Start-Howl-Windows11.ps1`,
      data: Buffer.from(scripts.ps1Content, 'utf-8'),
    });

    const kitScriptsDir = path.resolve(projectRoot, 'scripts');
    const menuBatPath = path.resolve(kitScriptsDir, 'Build-Howl-Apps.bat');
    if (menuBatPath.startsWith(kitScriptsDir + path.sep) && fs.existsSync(menuBatPath)) {
      entries.push({
        name: `${rootPrefix}/Build-Howl-Apps.bat`,
        data: fs.readFileSync(menuBatPath),
      });
    }

    const readmeText = [
      '========================================================================',
      '  HOWL — Private Home Family Messenger (Windows 11 Standalone Kit)',
      '========================================================================',
      '',
      'QUICK START (No terminal commands needed):',
      '',
      '  1. Extract this entire ZIP folder anywhere on your Windows 11 PC',
      '     (for example: C:\\Users\\YourName\\Desktop\\Howl-Windows11-Kit).',
      '  2. Make sure Node.js 20+ is installed (https://nodejs.org).',
      '  3. Choose one of the double-click launchers right in this folder:',
      '',
      '     * Double-click Build-Howl-Apps.bat',
      '       -> Builds standalone Howl-Windows11-Setup.exe (with embedded',
      '          home server + system tray) and/or Howl-Android.apk into',
      '          the .\\release\\ folder.',
      '',
      '     * Double-click Start-Howl-Windows11.bat',
      '       -> Launches Howl privately on your home Wi-Fi right now with',
      '          automatic Local HTTPS, Private-Wi-Fi Firewall setup, and a',
      '          scannable QR code for family Android phones.',
      '',
      'ZERO-SETUP CLOUD BUILD OPTION:',
      '  Push this folder to a GitHub repository and run the included',
      '  "Build Standalone Apps" GitHub Action. It automatically publishes',
      '  direct-download Howl-Android.apk and Howl-Windows11-Setup.exe files',
      '  to your GitHub Releases page (no Android Studio required!).',
      '',
    ].join('\r\n');

    entries.push({
      name: `${rootPrefix}/README-START-HERE.txt`,
      data: Buffer.from(readmeText, 'utf-8'),
    });

    const zipBuffer = createZipBuffer(entries);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="Howl-Windows11-Kit.zip"');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.send(zipBuffer);
  } catch (err) {
    console.error('Failed to generate Windows 11 Kit ZIP:', err);
    res.status(500).json({error: 'Could not package the Windows 11 Kit.'});
  }
});

app.get('/api/install/package/:kind', (req: Request, res: Response) => {
  const kind = req.params.kind;
  if (kind !== 'android-apk' && kind !== 'windows-exe') {
    res.status(404).json({error: 'Unknown installer package.'});
    return;
  }
  const found = resolveLocalInstallerFile(kind);
  if (!found) {
    res.status(404).json({error: 'This installer is not hosted on the home server yet.'});
    return;
  }
  const safeName = found.filename.replace(/["\\\r\n]/g, '_');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader(
    'Content-Type',
    kind === 'android-apk'
      ? 'application/vnd.android.package-archive'
      : 'application/octet-stream',
  );
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.sendFile(found.filePath);
});

app.post(
  '/api/install/package/:kind',
  requireAuth,
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const kind = req.params.kind;
    if (kind !== 'android-apk' && kind !== 'windows-exe') {
      res.status(400).json({error: 'Invalid installer target.'});
      return;
    }
    installerUpload.single('file')(req, res, (err: unknown) => {
      if (err) {
        const msg =
          err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? 'Installer file exceeds the 220 MB upload limit.'
            : 'Installer upload failed. Please try again.';
        res.status(400).json({error: msg});
        return;
      }
      next();
    });
  },
  (req: AuthenticatedRequest, res: Response) => {
    const kind = req.params.kind as InstallerPackageKind;
    const file = req.file;
    if (!file) {
      res.status(400).json({error: 'No installer file provided.'});
      return;
    }

    const tmpPath = path.resolve(INSTALLERS_DIR, file.filename);
    const cleanupTmp = () => {
      if (tmpPath.startsWith(INSTALLERS_DIR + path.sep) && fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup failure
        }
      }
    };

    const expectedExt = kind === 'android-apk' ? '.apk' : '.exe';
    const actualExt = path.extname(file.originalname || '').toLowerCase();
    if (actualExt !== expectedExt) {
      cleanupTmp();
      res.status(400).json({
        error:
          kind === 'android-apk'
            ? 'Please upload a valid Android .apk file.'
            : 'Please upload a valid Windows 11 .exe installer file.',
      });
      return;
    }

    if (kind === 'android-apk' && file.size > 80 * 1024 * 1024) {
      cleanupTmp();
      res.status(400).json({error: 'Android APK exceeds the 80 MB limit.'});
      return;
    }

    const destPath = path.resolve(INSTALLERS_DIR, INSTALLER_TARGET_FILENAMES[kind]);
    if (
      !tmpPath.startsWith(INSTALLERS_DIR + path.sep) ||
      !destPath.startsWith(INSTALLERS_DIR + path.sep)
    ) {
      cleanupTmp();
      res.status(400).json({error: 'Invalid destination path.'});
      return;
    }

    try {
      fs.renameSync(tmpPath, destPath);
    } catch {
      cleanupTmp();
      res.status(500).json({error: 'Could not save uploaded installer on disk.'});
      return;
    }

    const installers = getStandaloneInstallersInfo(true);
    broadcastEvent({type: 'installers:updated', installers});
    res.status(201).json({installers});
  },
);

app.delete('/api/install/package/:kind', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const kind = req.params.kind;
  if (kind !== 'android-apk' && kind !== 'windows-exe') {
    res.status(400).json({error: 'Invalid installer target.'});
    return;
  }
  const destPath = path.resolve(INSTALLERS_DIR, INSTALLER_TARGET_FILENAMES[kind]);
  if (destPath.startsWith(INSTALLERS_DIR + path.sep) && fs.existsSync(destPath)) {
    try {
      fs.unlinkSync(destPath);
    } catch {
      res.status(500).json({error: 'Could not remove hosted installer.'});
      return;
    }
  }
  const installers = getStandaloneInstallersInfo(true);
  broadcastEvent({type: 'installers:updated', installers});
  res.json({installers});
});

// --- Local Standalone Build Script Downloads (Double-Click Menu, Windows 11 EXE & Android APK) ---
app.get('/api/install/build-script', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const target =
    req.query.target === 'android-apk'
      ? 'android-apk'
      : req.query.target === 'menu-bat'
        ? 'menu-bat'
        : 'windows-exe';
  const scriptsDir = path.resolve(__dirname, 'scripts');
  const filename =
    target === 'android-apk'
      ? 'Build-Howl-Android-APK.ps1'
      : target === 'menu-bat'
        ? 'Build-Howl-Apps.bat'
        : 'Build-Howl-Windows-EXE.ps1';
  const resolved = path.resolve(scriptsDir, filename);
  if (!resolved.startsWith(scriptsDir + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({error: 'Build script not found.'});
    return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.sendFile(resolved);
});

// --- Windows 11 Home Server Installer Scripts (Auto Local HTTPS + Terminal QR Code) ---
function buildWindowsLauncherScripts(householdName: string): {
  batContent: string;
  ps1Content: string;
} {
  const safeHousehold = householdName.replace(/[`$"\\]/g, '').slice(0, 40) || 'Our Home';

  const batContent = [
    '@echo off',
    'title Howl Home Family Server (Windows 11 - Local HTTPS)',
    'echo ==============================================================',
    `echo   Howl - Private Home Network Messenger (${safeHousehold})`,
    'echo ==============================================================',
    'echo.',
    'if exist "%~dp0Start-Howl-Windows11.ps1" (',
    '  echo Launching PowerShell setup with automatic Local HTTPS and QR code...',
    '  powershell -ExecutionPolicy Bypass -File "%~dp0Start-Howl-Windows11.ps1"',
    '  pause',
    '  exit /b %errorlevel%',
    ')',
    'cd /d "%~dp0"',
    'if not exist package.json (',
    '  echo Could not find package.json in this folder.',
    '  echo Place this launcher inside your exported Howl project folder next to package.json and double-click again.',
    '  pause',
    '  exit /b 1',
    ')',
    'where node >nul 2>nul',
    'if errorlevel 1 (',
    '  echo Node.js 20+ is required. Download from https://nodejs.org',
    '  pause',
    '  exit /b 1',
    ')',
    'set LAN_ONLY_MODE=true',
    `set PORT=${PORT}`,
    'if exist certs\\howl-lan.pem if exist certs\\howl-lan-key.pem (',
    '  set ENABLE_LOCAL_HTTPS=true',
    ')',
    'if not exist node_modules\\.bin\\vite.cmd (',
    '  echo Installing dependencies...',
    '  call npm install --no-audit --no-fund',
    '  if errorlevel 1 call npm install --legacy-peer-deps --no-audit --no-fund',
    '  if errorlevel 1 (',
    '    echo [ERROR] npm install failed.',
    '    pause',
    '    exit /b 1',
    '  )',
    ')',
    'echo Building Howl Android & Windows 11 PWA...',
    'call npm run build',
    'if errorlevel 1 (',
    '  echo [ERROR] Build failed.',
    '  pause',
    '  exit /b 1',
    ')',
    'echo.',
    'echo Starting Howl strictly on your home Wi-Fi network (LAN_ONLY_MODE=true)...',
    'set NODE_ENV=production',
    'npx tsx server.ts',
    'pause',
  ].join('\r\n');

  const ps1Content = [
    '# Howl - Windows 11 Private Home Server Installer & Launcher (Auto Local HTTPS + QR)',
    `# Household: ${safeHousehold}`,
    '# Run in PowerShell from the Howl project folder:',
    '#   powershell -ExecutionPolicy Bypass -File .\\Start-Howl-Windows11.ps1',
    '# Optional: pass -NoHttps to run over plain HTTP instead.',
    '',
    'param(',
    '  [switch]$NoHttps',
    ')',
    '',
    '$ErrorActionPreference = "Stop"',
    'if (-not (Test-Path "package.json")) {',
    '  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path',
    '  if ($scriptDir -and (Test-Path (Join-Path $scriptDir "package.json"))) {',
    '    Set-Location $scriptDir',
    '  }',
    '}',
    'Write-Host ""',
    'Write-Host "=== Howl Home Messenger (Windows 11 Local HTTPS + Android QR) ===" -ForegroundColor Green',
    '',
    'if (-not (Test-Path "package.json")) {',
    '  Write-Host "Could not find package.json in this folder." -ForegroundColor Red',
    '  Write-Host "Export or unzip your Howl project folder first, move this script next to package.json, and run again." -ForegroundColor Yellow',
    '  Read-Host "Press Enter to close"',
    '  exit 1',
    '}',
    '',
    'if (-not (Get-Command node -ErrorAction SilentlyContinue)) {',
    '  Write-Host "Node.js 20+ is required. Install from https://nodejs.org and re-run." -ForegroundColor Yellow',
    '  Read-Host "Press Enter to close"',
    '  exit 1',
    '}',
    '',
    '# 1. Detect Private Home Wi-Fi IPv4 Address (prefer 192.168.x.x)',
    '$lanIp = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object {',
    '  $_.IPAddress -match "^(192\\.168\\.|10\\.|172\\.(1[6-9]|2[0-9]|3[0-1])\\.)" -and $_.PrefixOrigin -ne "WellKnown"',
    '} | Sort-Object { if ($_.IPAddress -like "192.168.*") { 0 } elseif ($_.IPAddress -like "10.*") { 1 } else { 2 } } | Select-Object -First 1 -ExpandProperty IPAddress)',
    '',
    '# 2. Configure Windows Defender Firewall strictly for Private (Home Wi-Fi) networks only',
    `$ruleName = "Howl Home Messenger (LAN Only - Port ${PORT})"`,
    '$existingRule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue',
    'if (-not $existingRule) {',
    '  $isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    '  if ($isAdmin) {',
    `    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort ${PORT} -Profile Private -Action Allow | Out-Null`,
    '    Write-Host "Created Windows Firewall rule (Private Home Network profile ONLY)." -ForegroundColor Green',
    '  } else {',
    `    Write-Host "Tip: Run PowerShell as Administrator once to allow Port ${PORT} on your Private Home Wi-Fi firewall." -ForegroundColor Yellow`,
    '  }',
    '}',
    '',
    '# 3. Provision Local LAN HTTPS certificates for Android PWA install + live camera support',
    '$httpsReady = $false',
    'if (-not $NoHttps) {',
    '  New-Item -ItemType Directory -Force -Path "certs" | Out-Null',
    '  $certFile = Join-Path "certs" "howl-lan.pem"',
    '  $keyFile = Join-Path "certs" "howl-lan-key.pem"',
    '  $caCopyFile = Join-Path "certs" "howl-rootCA.pem"',
    '',
    '  $mkcertCmd = Get-Command mkcert -ErrorAction SilentlyContinue',
    '  if (-not $mkcertCmd -and (Get-Command winget -ErrorAction SilentlyContinue)) {',
    '    Write-Host "Checking for mkcert (enables trusted Local HTTPS for Android PWA + camera)..." -ForegroundColor Cyan',
    '    try {',
    '      winget install --id FiloSottile.mkcert --exact --accept-source-agreements --accept-package-agreements --silent | Out-Null',
    '      $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")',
    '      $mkcertCmd = Get-Command mkcert -ErrorAction SilentlyContinue',
    '    } catch {}',
    '  }',
    '',
    '  if ($mkcertCmd) {',
    '    Write-Host "Generating locally trusted HTTPS certificate with mkcert..." -ForegroundColor Cyan',
    '    & mkcert -install | Out-Null',
    '    $hosts = @("localhost", "127.0.0.1")',
    '    if ($lanIp) { $hosts += $lanIp }',
    '    & mkcert -cert-file $certFile -key-file $keyFile @hosts',
    '    $caRoot = (& mkcert -CAROOT).Trim()',
    '    $rootCaSrc = Join-Path $caRoot "rootCA.pem"',
    '    if (Test-Path $rootCaSrc) {',
    '      Copy-Item -Force $rootCaSrc $caCopyFile',
    '      Write-Host "Exported local Root CA to certs\\howl-rootCA.pem for one-tap Android trust." -ForegroundColor Green',
    '    }',
    '    $httpsReady = (Test-Path $certFile) -and (Test-Path $keyFile)',
    '  } elseif (Get-Command openssl -ErrorAction SilentlyContinue) {',
    '    Write-Host "Generating self-signed SAN HTTPS certificate with OpenSSL..." -ForegroundColor Cyan',
    '    $san = "DNS:localhost,IP:127.0.0.1"',
    '    if ($lanIp) { $san = "$san,IP:$lanIp" }',
    '    & openssl req -x509 -newkey rsa:2048 -sha256 -days 825 -nodes -keyout $keyFile -out $certFile -subj "/CN=Howl Local Home" -addext "subjectAltName=$san" 2>$null',
    '    $httpsReady = (Test-Path $certFile) -and (Test-Path $keyFile)',
    '  } elseif ((Test-Path $certFile) -and (Test-Path $keyFile)) {',
    '    $httpsReady = $true',
    '  } else {',
    '    Write-Host "Note: Install mkcert (winget install FiloSottile.mkcert) for trusted Android HTTPS + camera. Starting over HTTP for now." -ForegroundColor Yellow',
    '  }',
    '}',
    '',
    '# 4. Lock Howl strictly to private LAN IP addresses',
    '$env:LAN_ONLY_MODE = "true"',
    `$env:PORT = "${PORT}"`,
    '$env:NODE_ENV = "production"',
    'if ($httpsReady) {',
    '  $env:ENABLE_LOCAL_HTTPS = "true"',
    '} else {',
    '  $env:ENABLE_LOCAL_HTTPS = "false"',
    '}',
    '',
    'if (-not (Test-Path "node_modules\\.bin\\vite.cmd")) {',
    '  Write-Host "Installing dependencies..."',
    '  $global:LASTEXITCODE = 0',
    '  npm install --no-audit --no-fund',
    '  if ($LASTEXITCODE -ne 0) {',
    '    Write-Host "Retrying npm install with --legacy-peer-deps..." -ForegroundColor Yellow',
    '    $global:LASTEXITCODE = 0',
    '    npm install --legacy-peer-deps --no-audit --no-fund',
    '    if ($LASTEXITCODE -ne 0) { Write-Host "[ERROR] npm install failed." -ForegroundColor Red; exit $LASTEXITCODE }',
    '  }',
    '}',
    '',
    'Write-Host "Building Howl Android & Windows 11 PWA..."',
    '$global:LASTEXITCODE = 0',
    'npm run build',
    'if ($LASTEXITCODE -ne 0) { Write-Host "[ERROR] npm run build failed." -ForegroundColor Red; exit $LASTEXITCODE }',
    '',
    '$scheme = if ($httpsReady) { "https" } else { "http" }',
    'Write-Host ""',
    'Write-Host "Howl is ready inside your home network!" -ForegroundColor Green',
    `Write-Host "  This Windows 11 PC : $($scheme)://localhost:${PORT}"`,
    'if ($lanIp) {',
    `  Write-Host "  Family Android/PCs : $($scheme)://$($lanIp):${PORT}" -ForegroundColor Cyan`,
    '}',
    'Write-Host "  Local HTTPS        : $(if ($httpsReady) { "ENABLED (Full Android PWA + Camera)" } else { "HTTP Fallback" })" -ForegroundColor Green',
    'Write-Host "  External Internet  : BLOCKED (LAN_ONLY_MODE=true + Private Firewall)" -ForegroundColor Yellow',
    'Write-Host "  Scan the QR code printed below with your Android camera to install Howl:" -ForegroundColor Cyan',
    'Write-Host ""',
    '',
    'npx tsx server.ts',
  ].join('\r\n');

  return {batContent, ps1Content};
}

app.get('/api/install/windows-script', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const format = req.query.format === 'bat' ? 'bat' : 'ps1';
  const scripts = buildWindowsLauncherScripts(state.householdName);

  if (format === 'bat') {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="Start-Howl-Windows11.bat"');
    res.send(scripts.batContent);
    return;
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="Start-Howl-Windows11.ps1"');
  res.send(scripts.ps1Content);
});

// Global Express error handler so malformed uploads or route errors never crash the server
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    console.error('Howl Express route error:', err);
    if (!res.headersSent) {
      res.status(500).json({error: 'Internal home server error. Please try again.'});
    }
  },
);

// Create HTTP or Local HTTPS server + attach WebSocket server on /ws
const server = LOCAL_HTTPS_CREDS
  ? https.createServer(LOCAL_HTTPS_CREDS, app)
  : http.createServer(app);
// Disable request timeout so 500 MB LAN transfers never abort mid-stream
server.requestTimeout = 0;
server.headersTimeout = 120_000;
const wss = new WebSocketServer({noServer: true});

server.on('error', (err) => {
  console.error('Howl HTTP/HTTPS server error:', err);
});

wss.on('error', (err) => {
  console.error('Howl WebSocket server error:', err);
});

// Keep WebSockets healthy and prune dead mobile Wi-Fi sockets every 20 seconds
setInterval(() => {
  let prunedAny = false;
  for (const conn of Array.from(activeClients)) {
    if (!conn.isAlive) {
      removeDeadClient(conn);
      prunedAny = true;
      continue;
    }
    conn.isAlive = false;
    try {
      if (conn.ws.readyState === 1) {
        conn.ws.ping();
      }
    } catch {
      removeDeadClient(conn);
      prunedAny = true;
    }
  }
  if (prunedAny) {
    broadcastEvent({type: 'presence:update', members: getPublicMembers()});
  }
}, 20000);

server.on('upgrade', (request, socket, head) => {
  socket.on('error', () => {
    try {
      socket.destroy();
    } catch {
      // Ignore socket close error
    }
  });

  try {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws') {
      if (IS_PROD) {
        socket.destroy();
      }
      return;
    }

    if (LAN_ONLY_MODE) {
      const ip = normalizeIp(request.socket.remoteAddress);
      if (!isPrivateIp(ip)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  } catch {
    try {
      socket.destroy();
    } catch {
      // Ignore upgrade cleanup error
    }
  }
});

wss.on('connection', (ws: WebSocket) => {
  const conn: ClientConn = {ws, memberId: null, isAlive: true};
  activeClients.add(conn);

  ws.on('pong', () => {
    conn.isAlive = true;
  });

  ws.on('error', (err) => {
    console.warn('Howl client WebSocket error (isolated):', err?.message || err);
    clearTimeout(authTimeout);
    removeDeadClient(conn);
    broadcastEvent({type: 'presence:update', members: getPublicMembers()});
  });

  // Require auth within 10 seconds
  const authTimeout = setTimeout(() => {
    if (!conn.memberId && ws.readyState === 1) {
      ws.close(4001, 'Authentication timeout');
    }
  }, 10000);

  ws.on('message', (raw) => {
    conn.isAlive = true;
    try {
      const data = JSON.parse(raw.toString('utf-8')) as Record<string, unknown>;
      if (data.type === 'ping') {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({type: 'pong'}), () => {});
        }
        return;
      }
      if (data.type === 'auth') {
        const token = typeof data.token === 'string' ? data.token : '';
        const payload = verifySessionToken(token);
        if (!payload) {
          ws.send(JSON.stringify({type: 'auth:error', message: 'Invalid session'}), () => {});
          ws.close(4002, 'Invalid session');
          return;
        }
        clearTimeout(authTimeout);
        conn.memberId = payload.memberId;
        const member = state.members.find((m) => m.id === payload.memberId);
        if (member) {
          member.lastSeenAt = Date.now();
        }
        ws.send(JSON.stringify({type: 'auth:ok', memberId: payload.memberId}), () => {});
        ws.send(
          JSON.stringify({
            type: 'call:state',
            calls: getVisibleCalls(payload.memberId),
          } satisfies WsServerEvent),
          () => {},
        );
        broadcastEvent({type: 'presence:update', members: getPublicMembers()});
        return;
      }

      if (!conn.memberId) return;

      if (data.type === 'typing') {
        const channelId = typeof data.channelId === 'string' ? data.channelId : '';
        const isTyping = Boolean(data.isTyping);
        const channel = state.channels.find((c) => c.id === channelId);
        const member = state.members.find((m) => m.id === conn.memberId);
        if (!channel || !member || !canAccessChannel(channel, conn.memberId)) return;
        const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
        broadcastEvent(
          {
            type: 'typing:update',
            channelId: channel.id,
            memberId: member.id,
            memberName: member.name,
            isTyping,
          },
          recipients,
        );
        return;
      }

      if (data.type === 'call:start' || data.type === 'call:join') {
        const channelId = typeof data.channelId === 'string' ? data.channelId : '';
        const mode: CallMediaMode = data.mode === 'video' ? 'video' : 'audio';
        const muted = Boolean(data.muted);
        const cameraOff = data.cameraOff !== undefined ? Boolean(data.cameraOff) : mode !== 'video';
        const channel = state.channels.find((c) => c.id === channelId);
        const member = state.members.find((m) => m.id === conn.memberId);
        if (!channel || !member || !canAccessChannel(channel, conn.memberId)) return;

        let call = activeCalls.get(channel.id);
        const now = Date.now();
        if (!call) {
          call = {
            channelId: channel.id,
            channelName: channel.name,
            channelType: channel.type,
            mode,
            startedById: member.id,
            startedByName: member.name,
            startedAt: now,
            participants: [],
          };
        } else if (mode === 'video' && call.mode === 'audio') {
          call.mode = 'video';
        }

        const existingIdx = call.participants.findIndex((p) => p.memberId === member.id);
        if (existingIdx >= 0) {
          call.participants[existingIdx] = {
            ...call.participants[existingIdx],
            memberName: member.name,
            memberTone: member.tone,
            muted,
            cameraOff,
          };
        } else {
          if (call.participants.length >= MAX_CALL_PARTICIPANTS) {
            return;
          }
          const participant: CallParticipant = {
            memberId: member.id,
            memberName: member.name,
            memberTone: member.tone,
            joinedAt: now,
            muted,
            cameraOff,
            screenSharing: false,
          };
          call.participants.push(participant);
        }

        activeCalls.set(channel.id, call);
        broadcastCallUpdate(channel, call);
        return;
      }

      if (data.type === 'call:media') {
        const channelId = typeof data.channelId === 'string' ? data.channelId : '';
        const channel = state.channels.find((c) => c.id === channelId);
        const call = activeCalls.get(channelId);
        if (!channel || !call || !canAccessChannel(channel, conn.memberId)) return;
        const p = call.participants.find((item) => item.memberId === conn.memberId);
        if (!p) return;
        if (typeof data.muted === 'boolean') p.muted = data.muted;
        if (typeof data.cameraOff === 'boolean') p.cameraOff = data.cameraOff;
        if (typeof data.screenSharing === 'boolean') p.screenSharing = data.screenSharing;
        if (!p.cameraOff || p.screenSharing) {
          call.mode = 'video';
        }
        activeCalls.set(channelId, call);
        broadcastCallUpdate(channel, call);
        return;
      }

      if (data.type === 'call:leave') {
        const channelId = typeof data.channelId === 'string' ? data.channelId : '';
        const channel = state.channels.find((c) => c.id === channelId);
        const call = activeCalls.get(channelId);
        if (!channel || !call || !canAccessChannel(channel, conn.memberId)) return;
        const before = call.participants.length;
        call.participants = call.participants.filter((p) => p.memberId !== conn.memberId);
        if (call.participants.length === 0 || (before >= 2 && call.participants.length <= 1)) {
          activeCalls.delete(channelId);
          broadcastCallUpdate(channel, null);
        } else {
          activeCalls.set(channelId, call);
          broadcastCallUpdate(channel, call);
        }
        return;
      }

      if (data.type === 'call:decline') {
        const channelId = typeof data.channelId === 'string' ? data.channelId : '';
        const channel = state.channels.find((c) => c.id === channelId);
        const member = state.members.find((m) => m.id === conn.memberId);
        if (!channel || !member || !canAccessChannel(channel, conn.memberId)) return;
        const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
        broadcastEvent(
          {
            type: 'call:declined',
            channelId: channel.id,
            memberId: member.id,
            memberName: member.name,
          },
          recipients,
        );
        // End a ringing 1-on-1 DM call immediately when the other participant declines
        const call = activeCalls.get(channelId);
        if (channel.type === 'dm' && call && call.participants.length <= 1) {
          activeCalls.delete(channelId);
          broadcastCallUpdate(channel, null);
        }
        return;
      }

      if (data.type === 'call:signal') {
        const channelId = typeof data.channelId === 'string' ? data.channelId : '';
        const toMemberId = typeof data.toMemberId === 'string' ? data.toMemberId : '';
        const kind = data.kind as CallSignalKind;
        const allowedKinds: CallSignalKind[] = ['offer', 'answer', 'ice', 'renegotiate'];
        if (!channelId || !toMemberId || !allowedKinds.includes(kind) || !data.data) return;
        if (toMemberId === conn.memberId) return;

        const channel = state.channels.find((c) => c.id === channelId);
        if (
          !channel ||
          !canAccessChannel(channel, conn.memberId) ||
          !canAccessChannel(channel, toMemberId)
        ) {
          return;
        }

        const call = activeCalls.get(channelId);
        if (
          !call ||
          !call.participants.some((p) => p.memberId === conn.memberId) ||
          !call.participants.some((p) => p.memberId === toMemberId)
        ) {
          return;
        }

        broadcastEvent(
          {
            type: 'call:signal',
            signal: {
              id: crypto.randomUUID(),
              channelId,
              fromMemberId: conn.memberId,
              toMemberId,
              kind,
              data: data.data,
              createdAt: Date.now(),
            },
          },
          [toMemberId],
        );
      }
    } catch {
      // Ignore malformed frames
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimeout);
    const hadMember = conn.memberId;
    activeClients.delete(conn);
    if (hadMember) {
      const member = state.members.find((m) => m.id === hadMember);
      if (member) {
        member.lastSeenAt = Date.now();
      }
      removeMemberFromActiveCalls(hadMember);
      broadcastEvent({type: 'presence:update', members: getPublicMembers()});
    }
  });
});

// Process-level fault shields so a single stray socket error never drops all phones
if (!(globalThis as Record<string, unknown>).__howlProcessGuardsAttached) {
  (globalThis as Record<string, unknown>).__howlProcessGuardsAttached = true;
  process.on('uncaughtException', (err) => {
    console.error('Howl uncaught exception (recovered):', err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('Howl unhandled rejection (recovered):', reason);
  });
}

const LAN_DISCOVERY_PORT = 41234;

function startLanDiscoveryResponder(scheme: 'http' | 'https', port: number): void {
  if (process.env.K_SERVICE) return; // Skip UDP LAN broadcast in cloud preview container
  try {
    const udp = dgram.createSocket({type: 'udp4', reuseAddr: true});

    const buildAnnouncement = () => {
      const localUrls = getLocalLanUrls();
      return Buffer.from(
        JSON.stringify({
          type: 'howl-server',
          householdName: state.householdName || 'Our Home',
          protocol: scheme,
          port,
          localUrls,
          url: localUrls[0] || `${scheme}://localhost:${port}`,
        }),
        'utf-8',
      );
    };

    udp.on('error', (err) => {
      console.warn('Howl LAN discovery UDP socket warning (non-fatal):', err.message);
      try {
        udp.close();
      } catch {
        // Ignore close error
      }
    });

    udp.on('message', (msg, rinfo) => {
      const text = msg.toString('utf-8').trim();
      if (text !== 'HOWL_DISCOVER' && text !== 'HOWL_PING') return;
      try {
        const reply = buildAnnouncement();
        udp.send(reply, 0, reply.length, rinfo.port, rinfo.address, () => {});
      } catch {
        // Ignore non-fatal UDP send errors
      }
    });

    udp.bind(LAN_DISCOVERY_PORT, '0.0.0.0', () => {
      try {
        udp.setBroadcast(true);
      } catch {
        // Ignore if OS rejects broadcast flag
      }
      console.log(`Howl LAN discovery listening on UDP port ${LAN_DISCOVERY_PORT}`);
    });
  } catch (err) {
    console.warn('Could not start Howl LAN discovery responder (non-fatal):', err);
  }
}

export async function startServer(): Promise<{
  server: http.Server | https.Server;
  port: number;
  protocol: 'http' | 'https';
  localUrls: string[];
}> {
  if (!IS_PROD) {
    const {createServer: createViteServer} = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: disableHmr ? false : true,
        ws: {server},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  return new Promise((resolve) => {
    server.listen(PORT, '0.0.0.0', () => {
      const scheme: 'http' | 'https' = SERVER_HTTPS_ENABLED ? 'https' : 'http';
      const lanUrls = getLocalLanUrls();
      startLanDiscoveryResponder(scheme, PORT);
      console.log(
        `Howl home server listening on ${scheme}://0.0.0.0:${PORT} (LAN_ONLY_MODE=${LAN_ONLY_MODE}, HTTPS=${SERVER_HTTPS_ENABLED})`,
      );
      if (!process.env.K_SERVICE && process.env.HOWL_EMBEDDED !== 'true' && lanUrls[0]) {
        console.log(`\nScan with your Android camera to install Howl (${lanUrls[0]}):`);
        QRCode.toString(lanUrls[0], {type: 'terminal', small: true})
          .then((qr) => console.log(qr))
          .catch(() => {
            // Non-fatal if terminal QR fails
          });
      }
      resolve({server, port: PORT, protocol: scheme, localUrls: lanUrls});
    });
  });
}

if (process.env.HOWL_EMBEDDED !== 'true') {
  startServer().catch((err) => {
    console.error('Failed to start Howl server:', err);
    process.exit(1);
  });
}
