import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import express from 'express';
import type {NextFunction, Request, Response} from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import {WebSocketServer} from 'ws';
import type {WebSocket} from 'ws';
import type {
  AppStateResponse,
  AttachmentMeta,
  AuthStatusResponse,
  AvatarTone,
  Channel,
  ChatMessage,
  GalleryItem,
  Member,
  NetworkInfo,
  SelfDestructSeconds,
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
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const DATA_DIR = process.env.HOWL_DATA_DIR
  ? path.resolve(process.env.HOWL_DATA_DIR)
  : path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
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

fs.mkdirSync(UPLOADS_DIR, {recursive: true});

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
  expiresAt: number | null;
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
        lastMessagePreview: 'Share photos or files up to 25 MB over Wi-Fi',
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

function saveState(nextState: PersistedState): void {
  const tmpPath = `${STATE_FILE}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextState, null, 2), 'utf-8');
  fs.renameSync(tmpPath, STATE_FILE);
}

const state: PersistedState = loadState();

// Track active WebSocket connections per member for real-time presence
interface ClientConn {
  ws: WebSocket;
  memberId: string | null;
}
const activeClients = new Set<ClientConn>();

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

// HMAC-signed Bearer session tokens (held in client memory, never localStorage)
interface TokenPayload {
  memberId: string;
  exp: number;
}

function signSessionToken(memberId: string): string {
  const payload: TokenPayload = {
    memberId,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7, // 7 days
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifySessionToken(token: string | undefined): TokenPayload | null {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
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
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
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
    .createHmac('sha256', SESSION_SECRET)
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
    expiresAt: msg.expiresAt,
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

function computeStorageStats(): StorageStats {
  let photoBytes = 0;
  let fileBytes = 0;
  let photoCount = 0;
  let fileCount = 0;
  let expiringMessageCount = 0;

  const channelMap = new Map<string, StorageRoomBreakdown>();
  for (const ch of state.channels) {
    channelMap.set(ch.id, {
      channelId: ch.id,
      channelName: ch.name,
      photoCount: 0,
      fileCount: 0,
      totalBytes: 0,
    });
  }

  for (const msg of state.messages) {
    if (msg.expiresAt !== null) expiringMessageCount += 1;
    if (msg.attachment) {
      const b = msg.attachment.sizeBytes;
      const entry = channelMap.get(msg.channelId);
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

  let stateBytes = 0;
  try {
    if (fs.existsSync(STATE_FILE)) {
      stateBytes = fs.statSync(STATE_FILE).size;
    }
  } catch {
    stateBytes = 0;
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
    messageCount: state.messages.length,
    expiringMessageCount,
    byChannel,
  };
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
    channel.lastMessagePreview = latest.attachment.isImage
      ? `Photo · ${latest.attachment.originalName}`
      : `File · ${latest.attachment.originalName}`;
  } else {
    channel.lastMessagePreview = 'Message';
  }
}

function broadcastEvent(event: WsServerEvent, allowedMemberIds?: string[]): void {
  const payload = JSON.stringify(event);
  for (const conn of activeClients) {
    if (!conn.memberId || conn.ws.readyState !== 1) continue;
    if (allowedMemberIds && !allowedMemberIds.includes(conn.memberId)) continue;
    conn.ws.send(payload);
  }
}

function purgeExpiredMessages(): {removedCount: number; freedBytes: number} {
  const now = Date.now();
  const expiredIds: string[] = [];
  const affectedChannelIds = new Set<string>();
  let freedBytes = 0;

  const remaining: StoredMessage[] = [];
  for (const msg of state.messages) {
    if (msg.expiresAt !== null && msg.expiresAt <= now) {
      expiredIds.push(msg.id);
      affectedChannelIds.add(msg.channelId);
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
    broadcastEvent({
      type: 'messages:expired',
      messageIds: expiredIds,
      channelIds: Array.from(affectedChannelIds),
    });
    broadcastEvent({
      type: 'storage:updated',
      storage: computeStorageStats(),
    });
  }

  return {removedCount: expiredIds.length, freedBytes};
}

// Run periodic self-destruct sweeper every 5 seconds
setInterval(() => {
  purgeExpiredMessages();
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
    fileSize: 25 * 1024 * 1024, // 25 MB per file
    files: 1,
  },
});

// Express app setup
const app = express();
app.disable('x-powered-by');
app.use(express.json({limit: '1mb'}));

// Strict CORS allowlist for standalone Capacitor Android APK WebView origins only (never wildcard '*')
const NATIVE_APP_ORIGINS = new Set([
  'http://localhost',
  'https://localhost',
  'capacitor://localhost',
]);
app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (origin && NATIVE_APP_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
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

// --- Authenticated App State & Channels ---
app.get('/api/state', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  purgeExpiredMessages();
  const response: AppStateResponse = {
    householdName: state.householdName,
    members: getPublicMembers(),
    channels: getVisibleChannels(req.memberId!),
    storage: computeStorageStats(),
    network: getNetworkInfo(req),
  };
  res.json(response);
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

  broadcastEvent(
    {type: 'channel:deleted', channelId: channel.id},
    channel.type === 'dm' ? channel.participantIds : undefined,
  );
  broadcastEvent({type: 'storage:updated', storage: computeStorageStats()});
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
  const storedMsg: StoredMessage = {
    id: crypto.randomUUID(),
    channelId: channel.id,
    senderId: sender.id,
    senderName: sender.name,
    senderTone: sender.tone,
    text,
    attachment: null,
    createdAt: now,
    expiresAt: ttlSeconds > 0 ? now + ttlSeconds * 1000 : null,
  };

  state.messages.push(storedMsg);
  refreshChannelPreview(channel);
  saveState(state);

  const publicMsg = toPublicMessage(storedMsg);
  const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
  broadcastEvent({type: 'message:new', message: publicMsg, channel}, recipients);
  broadcastEvent({type: 'storage:updated', storage: computeStorageStats()});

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
            ? 'File exceeds the 25 MB home transfer limit.'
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
    const storedMsg: StoredMessage = {
      id: crypto.randomUUID(),
      channelId: channel.id,
      senderId: sender.id,
      senderName: sender.name,
      senderTone: sender.tone,
      text: caption,
      attachment,
      createdAt: now,
      expiresAt: ttlSeconds > 0 ? now + ttlSeconds * 1000 : null,
    };

    state.messages.push(storedMsg);
    refreshChannelPreview(channel);
    saveState(state);

    const publicMsg = toPublicMessage(storedMsg);
    const recipients = channel.type === 'dm' ? channel.participantIds : undefined;
    broadcastEvent({type: 'message:new', message: publicMsg, channel}, recipients);
    broadcastEvent({type: 'storage:updated', storage: computeStorageStats()});

    res.status(201).json({message: publicMsg, channel});
  },
);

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
  broadcastEvent({type: 'storage:updated', storage: computeStorageStats()});

  res.json({deleted: true, messageId: msg.id});
});

// Authenticated + file-token protected local file download/preview
app.get('/api/files/:id', (req: Request, res: Response) => {
  const fileId = req.params.id;
  const authHeader = req.headers.authorization || '';
  const bearerValid = authHeader.startsWith('Bearer ')
    ? verifySessionToken(authHeader.slice(7).trim()) !== null
    : false;
  const ft = typeof req.query.ft === 'string' ? req.query.ft : undefined;
  const fileTokenValid = verifyFileToken(fileId, ft);

  if (!bearerValid && !fileTokenValid) {
    res.status(401).json({error: 'Unauthorized file request.'});
    return;
  }

  const msg = state.messages.find((m) => m.attachment?.id === fileId);
  if (!msg || !msg.attachment) {
    res.status(404).json({error: 'File not found or expired.'});
    return;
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

  const forceDownload = req.query.download === '1' || !msg.attachment.isImage;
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
app.get('/api/storage', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  purgeExpiredMessages();
  res.json({storage: computeStorageStats()});
});

app.post('/api/storage/cleanup', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const action = req.body?.action;

  if (action === 'purge_expired') {
    const result = purgeExpiredMessages();
    res.json({
      removedCount: result.removedCount,
      freedBytes: result.freedBytes,
      storage: computeStorageStats(),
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
    const removedIds: string[] = [];
    const affectedChannels = new Set<string>();
    let freedBytes = 0;

    state.messages = state.messages.filter((msg) => {
      if (msg.attachment && msg.createdAt < cutoff) {
        freedBytes += msg.attachment.sizeBytes;
        safeUnlinkUpload(msg.attachment.storedName);
        removedIds.push(msg.id);
        affectedChannels.add(msg.channelId);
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
      broadcastEvent({
        type: 'messages:expired',
        messageIds: removedIds,
        channelIds: Array.from(affectedChannels),
      });
    }
    const storage = computeStorageStats();
    broadcastEvent({type: 'storage:updated', storage});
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
      broadcastEvent({
        type: 'messages:expired',
        messageIds: removedIds,
        channelIds: [channelId],
      });
    }
    const storage = computeStorageStats();
    broadcastEvent({type: 'storage:updated', storage});
    res.json({removedCount: removedIds.length, freedBytes, storage});
    return;
  }

  res.status(400).json({error: 'Unknown cleanup action.'});
});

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

// --- Local Standalone Build Script Downloads (Windows 11 EXE & Android APK) ---
app.get('/api/install/build-script', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const target = req.query.target === 'android-apk' ? 'android-apk' : 'windows-exe';
  const scriptsDir = path.resolve(__dirname, 'scripts');
  const filename =
    target === 'android-apk' ? 'Build-Howl-Android-APK.ps1' : 'Build-Howl-Windows-EXE.ps1';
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
app.get('/api/install/windows-script', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const format = req.query.format === 'bat' ? 'bat' : 'ps1';
  const safeHousehold = state.householdName.replace(/[`$"\\]/g, '').slice(0, 40) || 'Our Home';

  if (format === 'bat') {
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
      'if not exist node_modules (',
      '  echo Installing dependencies...',
      '  call npm install',
      ')',
      'echo Building Howl Android & Windows 11 PWA...',
      'call npm run build',
      'echo.',
      'echo Starting Howl strictly on your home Wi-Fi network (LAN_ONLY_MODE=true)...',
      'set NODE_ENV=production',
      'npx tsx server.ts',
      'pause',
    ].join('\r\n');

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="Start-Howl-Windows11.bat"');
    res.send(batContent);
    return;
  }

  const ps1Content = [
    '# Howl — Windows 11 Private Home Server Installer & Launcher (Auto Local HTTPS + QR)',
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
    'if (-not (Test-Path "node_modules")) {',
    '  Write-Host "Installing dependencies..."',
    '  npm install',
    '}',
    '',
    'Write-Host "Building Howl Android & Windows 11 PWA..."',
    'npm run build',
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

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="Start-Howl-Windows11.ps1"');
  res.send(ps1Content);
});

// Create HTTP or Local HTTPS server + attach WebSocket server on /ws
const server = LOCAL_HTTPS_CREDS
  ? https.createServer(LOCAL_HTTPS_CREDS, app)
  : http.createServer(app);
const wss = new WebSocketServer({noServer: true});

server.on('upgrade', (request, socket, head) => {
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
});

wss.on('connection', (ws: WebSocket) => {
  const conn: ClientConn = {ws, memberId: null};
  activeClients.add(conn);

  // Require auth within 10 seconds
  const authTimeout = setTimeout(() => {
    if (!conn.memberId && ws.readyState === 1) {
      ws.close(4001, 'Authentication timeout');
    }
  }, 10000);

  ws.on('message', (raw) => {
    try {
      const data = JSON.parse(raw.toString('utf-8')) as Record<string, unknown>;
      if (data.type === 'auth') {
        const token = typeof data.token === 'string' ? data.token : '';
        const payload = verifySessionToken(token);
        if (!payload) {
          ws.send(JSON.stringify({type: 'auth:error', message: 'Invalid session'}));
          ws.close(4002, 'Invalid session');
          return;
        }
        clearTimeout(authTimeout);
        conn.memberId = payload.memberId;
        const member = state.members.find((m) => m.id === payload.memberId);
        if (member) {
          member.lastSeenAt = Date.now();
        }
        ws.send(JSON.stringify({type: 'auth:ok', memberId: payload.memberId}));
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
      broadcastEvent({type: 'presence:update', members: getPublicMembers()});
    }
  });
});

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
