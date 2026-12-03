export type SelfDestructSeconds = 0 | 60 | 3600 | 86400 | 604800;

export type AvatarTone = 'pine' | 'ochre' | 'plum' | 'slate' | 'moss' | 'berry';

export type ChannelType = 'group' | 'room' | 'dm';

export interface Member {
  id: string;
  name: string;
  tone: AvatarTone;
  online: boolean;
  lastSeenAt: number;
  joinedAt: number;
  role?: 'owner' | 'member';
}

export const QUICK_REACTION_EMOJIS = ['❤️', '👍', '😂', '😮', '🙏', '🎉'] as const;

export interface PinnedNote {
  text: string;
  updatedBy: string;
  updatedAt: number;
}

export interface MessageReplyRef {
  id: string;
  senderName: string;
  textPreview: string;
  hasAttachment: boolean;
}

export interface Channel {
  id: string;
  type: ChannelType;
  name: string;
  description: string;
  defaultTtlSeconds: SelfDestructSeconds;
  participantIds: string[];
  createdAt: number;
  lastMessageAt: number;
  lastMessagePreview: string;
  lastSenderName: string;
  isSystem?: boolean;
  pinnedNote?: PinnedNote | null;
}

export interface AttachmentMeta {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  downloadUrl: string;
  chunkCount?: number;
}

export interface UploadProgressInfo {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  fileName: string;
  phase?: 'uploading' | 'finalizing';
}

export type CallMediaMode = 'audio' | 'video';

export interface CallParticipant {
  memberId: string;
  memberName: string;
  memberTone: AvatarTone;
  joinedAt: number;
  muted: boolean;
  cameraOff: boolean;
  screenSharing: boolean;
}

export interface ActiveCallInfo {
  channelId: string;
  channelName: string;
  channelType: ChannelType;
  mode: CallMediaMode;
  startedById: string;
  startedByName: string;
  startedAt: number;
  lastHeartbeatAt?: number;
  allowedMemberIds?: string[];
  participants: CallParticipant[];
}

export type CallSignalKind = 'offer' | 'answer' | 'ice' | 'renegotiate';

export interface CallSignalPayload {
  id: string;
  channelId: string;
  fromMemberId: string;
  toMemberId: string;
  kind: CallSignalKind;
  data: unknown;
  createdAt: number;
}

export interface ChatMessage {
  id: string;
  channelId: string;
  senderId: string;
  senderName: string;
  senderTone: AvatarTone;
  text: string;
  attachment: AttachmentMeta | null;
  createdAt: number;
  editedAt?: number | null;
  expiresAt: number | null;
  replyTo?: MessageReplyRef | null;
  reactions?: Record<string, string[]>;
}

export interface SearchMessageHit {
  messageId: string;
  channelId: string;
  channelName: string;
  senderName: string;
  senderTone?: AvatarTone;
  text: string;
  attachmentName: string | null;
  createdAt: number;
}

export interface DiscoveredServer {
  householdName: string;
  url: string;
  protocol: 'http' | 'https';
  port: number;
  discoveredVia?: 'udp' | 'subnet';
  localUrls?: string[];
}

export interface GalleryItem {
  messageId: string;
  channelId: string;
  channelName: string;
  senderId: string;
  senderName: string;
  senderTone: AvatarTone;
  caption: string;
  createdAt: number;
  expiresAt: number | null;
  attachment: AttachmentMeta;
}

export interface StorageRoomBreakdown {
  channelId: string;
  channelName: string;
  photoCount: number;
  fileCount: number;
  totalBytes: number;
}

export interface StorageStats {
  totalBytes: number;
  photoBytes: number;
  fileBytes: number;
  stateBytes: number;
  photoCount: number;
  fileCount: number;
  messageCount: number;
  expiringMessageCount: number;
  byChannel: StorageRoomBreakdown[];
}

export interface NetworkInfo {
  lanOnlyMode: boolean;
  clientIp: string;
  isPrivateClient: boolean;
  port: number;
  protocol: 'http' | 'https';
  httpsEnabled: boolean;
  caCertAvailable: boolean;
  localUrls: string[];
  hostname: string;
  passcodeSource: 'env' | 'claimed' | 'unconfigured';
}

export type InstallerPackageKind = 'android-apk' | 'windows-exe';

export interface InstallerPackageInfo {
  available: boolean;
  filename: string;
  sizeBytes: number;
  updatedAt: number;
  source: 'uploaded' | 'release-dir' | null;
  downloadPath: string;
}

export interface StandaloneInstallersInfo {
  githubRepo: string;
  githubRepoLockedByEnv: boolean;
  githubAndroidApkUrl: string | null;
  githubWindowsExeUrl: string | null;
  githubReleasesUrl: string | null;
  githubActionsUrl: string | null;
  windowsKitDownloadUrl: string | null;
  androidApk: InstallerPackageInfo;
  windowsExe: InstallerPackageInfo;
}

export interface AuthStatusResponse {
  setupRequired: boolean;
  householdName: string;
  network: NetworkInfo;
  installers: StandaloneInstallersInfo;
  existingMemberNames: string[];
}

export interface AuthSuccessResponse {
  token: string;
  householdName: string;
  member: Member;
}

export interface AppStateResponse {
  householdName: string;
  members: Member[];
  channels: Channel[];
  storage: StorageStats;
  network: NetworkInfo;
  installers: StandaloneInstallersInfo;
}

export type WsServerEvent =
  | {type: 'auth:ok'; memberId: string}
  | {type: 'auth:error'; message: string}
  | {type: 'message:new'; message: ChatMessage; channel: Channel}
  | {type: 'message:updated'; message: ChatMessage; channel: Channel}
  | {type: 'message:deleted'; messageId: string; channelId: string}
  | {type: 'messages:expired'; messageIds: string[]; channelIds: string[]}
  | {type: 'channel:created'; channel: Channel}
  | {type: 'channel:updated'; channel: Channel}
  | {type: 'channel:deleted'; channelId: string}
  | {type: 'presence:update'; members: Member[]}
  | {type: 'typing:update'; channelId: string; memberId: string; memberName: string; isTyping: boolean}
  | {type: 'storage:updated'; storage: StorageStats}
  | {type: 'installers:updated'; installers: StandaloneInstallersInfo}
  | {type: 'state:restored'}
  | {type: 'call:state'; calls: ActiveCallInfo[]}
  | {type: 'call:updated'; channelId: string; call: ActiveCallInfo | null}
  | {type: 'call:declined'; channelId: string; memberId: string; memberName: string}
  | {type: 'call:signal'; signal: CallSignalPayload};

export const SELF_DESTRUCT_OPTIONS: Array<{value: SelfDestructSeconds; label: string; shortLabel: string}> = [
  {value: 0, label: 'Keep until cleared', shortLabel: 'Off'},
  {value: 60, label: 'Self-destruct in 1 minute', shortLabel: '1m'},
  {value: 3600, label: 'Self-destruct in 1 hour', shortLabel: '1h'},
  {value: 86400, label: 'Self-destruct in 24 hours', shortLabel: '24h'},
  {value: 604800, label: 'Self-destruct in 7 days', shortLabel: '7d'},
];
