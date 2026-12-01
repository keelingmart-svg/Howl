import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {User} from 'firebase/auth';
import {
  Bell,
  Cloud,
  Hash,
  Home,
  Image as ImageIcon,
  LogOut,
  MessageCircle,
  Moon,
  Plus,
  Settings2,
  Shield,
  Sun,
  Timer,
  Users,
  X,
} from 'lucide-react';
import {ChatView} from './components/ChatView';
import {CreateRoomModal} from './components/CreateRoomModal';
import {
  DatapadBezelBar,
  GalacticGlyphs,
  HowlBrandBadge,
  getDatapadCopy,
} from './components/DatapadChrome';
import {GalleryView} from './components/GalleryView';
import {HomeVaultView, type CleanupRequestPayload} from './components/HomeVaultView';
import {OfflineBanner} from './components/OfflineBanner';
import {PWAInstallButton} from './components/PWAInstallButton';
import {RoomInfoPanel} from './components/RoomInfoPanel';
import {UnlockScreen} from './components/UnlockScreen';
import {useTheme} from './hooks/useTheme';
import {AVATAR_STYLES, api, formatBytes, formatTimeShort, getInitials} from './lib/api';
import {formatVoicePreviewLabel, isAudioAttachment} from './lib/audio';
import {
  clearSavedCloudHousehold,
  createCloudRoom,
  deleteCloudChannel,
  deleteCloudMessage,
  editCloudMessage,
  openCloudDirectMessage,
  restoreCloudSession,
  runCloudCleanup,
  sendCloudMessage,
  setCloudTyping,
  subscribeCloudHousehold,
  subscribeFirebaseAuth,
  updateCloudChannel,
  updateCloudPresence,
  uploadCloudAttachment,
  type CloudHouseholdSession,
} from './lib/cloudBackend';
import {
  getConnectionMode,
  setConnectionMode as persistConnectionMode,
  type ConnectionMode,
} from './lib/connectionMode';
import {
  dispatchSystemNotification,
  getNotificationPermissionState,
  getNotificationPrefs,
  playNotificationChime,
  requestNotificationPermission,
  saveNotificationPrefs,
} from './lib/notifications';
import type {NotificationPermissionState, NotificationPrefs} from './lib/notifications';
import {detectNativeRuntime, getServerBaseUrl, resolveWsUrl} from './lib/serverEndpoint';
import type {
  AuthStatusResponse,
  AuthSuccessResponse,
  Channel,
  ChatMessage,
  GalleryItem,
  Member,
  NetworkInfo,
  SelfDestructSeconds,
  StandaloneInstallersInfo,
  StorageStats,
  WsServerEvent,
} from './shared/types';

type ActiveSection = 'chats' | 'rooms' | 'gallery' | 'home';

const EMPTY_STORAGE: StorageStats = {
  totalBytes: 0,
  photoBytes: 0,
  fileBytes: 0,
  stateBytes: 0,
  photoCount: 0,
  fileCount: 0,
  messageCount: 0,
  expiringMessageCount: 0,
  byChannel: [],
};

function getInitialSection(): ActiveSection {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab');
  if (tab === 'rooms' || tab === 'gallery' || tab === 'home' || tab === 'chats') {
    return tab;
  }
  return 'chats';
}

const CLOUD_SESSION_KEY = 'howl_cloud_session_v1';
const HOME_SESSION_KEY = 'howl_home_session_v1';

interface CachedHomeSession {
  token: string;
  householdName: string;
  member: Member;
  serverBaseUrl: string;
}

function readCachedCloudSession(): CloudHouseholdSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CLOUD_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CloudHouseholdSession;
    if (parsed?.householdId && parsed?.member?.id) return parsed;
  } catch {
    // Ignore corrupt cache
  }
  return null;
}

function writeCachedCloudSession(session: CloudHouseholdSession | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (session) {
      localStorage.setItem(CLOUD_SESSION_KEY, JSON.stringify(session));
    } else {
      localStorage.removeItem(CLOUD_SESSION_KEY);
    }
  } catch {
    // Ignore storage failures
  }
}

function readCachedHomeSession(): CachedHomeSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(HOME_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedHomeSession;
    if (parsed?.token && parsed?.member?.id && parsed.serverBaseUrl === getServerBaseUrl()) {
      return parsed;
    }
  } catch {
    // Ignore corrupt cache
  }
  return null;
}

function writeCachedHomeSession(session: CachedHomeSession | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (session) {
      localStorage.setItem(HOME_SESSION_KEY, JSON.stringify(session));
    } else {
      localStorage.removeItem(HOME_SESSION_KEY);
    }
  } catch {
    // Ignore storage failures
  }
}

function isAuthRejectionError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('unauthorized') ||
    msg.includes('session expired') ||
    msg.includes('invalid token') ||
    msg.includes('401')
  );
}

export default function App() {
  const {preset, mode, toggleMode, playCue} = useTheme();
  const copy = getDatapadCopy(preset);

  const [connectionMode, setConnectionModeState] = useState<ConnectionMode>(() =>
    getConnectionMode(),
  );
  const isCloudMode = connectionMode === 'cloud';

  // Restore active app-lifetime session immediately so leaving the screen or locking never signs out
  const initialCloudSession = useMemo(() => readCachedCloudSession(), []);
  const initialHomeSession = useMemo(() => readCachedHomeSession(), []);

  // Cloud Sync (Firebase) auth & household state
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [cloudAuthLoading, setCloudAuthLoading] = useState<boolean>(!initialCloudSession);
  const [cloudSession, setCloudSession] = useState<CloudHouseholdSession | null>(
    initialCloudSession,
  );

  // Home Server (LAN) auth & status state
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [homeServerLoading, setHomeServerLoading] = useState<boolean>(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(initialHomeSession?.token || null);

  // Shared active session state (populated by whichever mode is active)
  const [currentMember, setCurrentMember] = useState<Member | null>(() =>
    getConnectionMode() === 'cloud'
      ? initialCloudSession?.member || null
      : initialHomeSession?.member || null,
  );
  const [householdName, setHouseholdName] = useState<string>(() =>
    getConnectionMode() === 'cloud'
      ? initialCloudSession?.householdName || 'Our Home'
      : initialHomeSession?.householdName || 'Our Home',
  );
  const [members, setMembers] = useState<Member[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [storage, setStorage] = useState<StorageStats>(EMPTY_STORAGE);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [installers, setInstallers] = useState<StandaloneInstallersInfo | null>(null);

  const [activeSection, setActiveSection] = useState<ActiveSection>(getInitialSection);
  const [activeChannelId, setActiveChannelId] = useState<string>('family-hearth');
  const [mobileChatOpen, setMobileChatOpen] = useState<boolean>(false);
  const [showInfoPanel, setShowInfoPanel] = useState<boolean>(false);
  const [showCreateRoom, setShowCreateRoom] = useState<boolean>(false);

  const [messagesByChannel, setMessagesByChannel] = useState<Record<string, ChatMessage[]>>({});
  const [loadingMessages, setLoadingMessages] = useState<boolean>(false);
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [typingByChannel, setTypingByChannel] = useState<Record<string, Record<string, string>>>(
    {},
  );

  const [galleryItems, setGalleryItems] = useState<GalleryItem[]>([]);
  const [loadingGallery, setLoadingGallery] = useState<boolean>(false);

  const [notificationPrefs, setNotificationPrefs] = useState<NotificationPrefs>(() =>
    getNotificationPrefs(),
  );
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermissionState>(
    () => getNotificationPermissionState(),
  );
  const [inAppToast, setInAppToast] = useState<{
    id: string;
    channelId: string;
    title: string;
    body: string;
  } | null>(null);

  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const wsRef = useRef<WebSocket | null>(null);
  const activeChannelRef = useRef<string>(activeChannelId);
  const activeSectionRef = useRef<ActiveSection>(activeSection);
  const mobileChatOpenRef = useRef<boolean>(mobileChatOpen);
  const currentMemberIdRef = useRef<string | null>(null);
  const cloudSessionRef = useRef<CloudHouseholdSession | null>(initialCloudSession);
  const hasCompletedInitialCloudAuthRef = useRef<boolean>(Boolean(initialCloudSession));
  const playCueRef = useRef(playCue);
  const notificationPrefsRef = useRef<NotificationPrefs>(notificationPrefs);
  const toastTimerRef = useRef<number | null>(null);

  const isAuthenticated = isCloudMode
    ? Boolean(cloudSession && currentMember)
    : Boolean(token && currentMember);

  useEffect(() => {
    activeChannelRef.current = activeChannelId;
  }, [activeChannelId]);

  useEffect(() => {
    activeSectionRef.current = activeSection;
  }, [activeSection]);

  useEffect(() => {
    mobileChatOpenRef.current = mobileChatOpen;
  }, [mobileChatOpen]);

  useEffect(() => {
    currentMemberIdRef.current = currentMember?.id || null;
  }, [currentMember?.id]);

  useEffect(() => {
    playCueRef.current = playCue;
  }, [playCue]);

  useEffect(() => {
    notificationPrefsRef.current = notificationPrefs;
  }, [notificationPrefs]);

  const showInAppBanner = useCallback(
    (payload: {channelId: string; title: string; body: string}) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      setInAppToast({
        id: `${Date.now()}-${Math.random()}`,
        channelId: payload.channelId,
        title: payload.title,
        body: payload.body,
      });
      toastTimerRef.current = window.setTimeout(() => {
        setInAppToast(null);
      }, 5200);
    },
    [],
  );

  const openChannelFromNotification = useCallback((channelId: string) => {
    if (!channelId) return;
    setActiveChannelId(channelId);
    setActiveSection('chats');
    setMobileChatOpen(true);
    setInAppToast(null);
    setUnreadCounts((prev) => {
      if (!prev[channelId]) return prev;
      const next = {...prev};
      delete next[channelId];
      return next;
    });
  }, []);

  const notifyIncomingMessage = useCallback(
    (message: ChatMessage, channel: Channel | null) => {
      const isDesktopViewport = window.innerWidth >= 1024;
      const viewingChannelInUi =
        (activeSectionRef.current === 'chats' || activeSectionRef.current === 'rooms') &&
        activeChannelRef.current === message.channelId &&
        (isDesktopViewport || mobileChatOpenRef.current);

      if (!viewingChannelInUi) {
        setUnreadCounts((prev) => ({
          ...prev,
          [message.channelId]: (prev[message.channelId] || 0) + 1,
        }));
      }

      if (message.senderId !== currentMemberIdRef.current) {
        const prefs = notificationPrefsRef.current;
        const isActivelyReading =
          viewingChannelInUi && !document.hidden && document.hasFocus();

        if (prefs.enabled && prefs.sound) {
          playNotificationChime();
        } else {
          playCueRef.current('incoming');
        }

        if (prefs.enabled && !isActivelyReading) {
          const alertTitle =
            channel?.type === 'dm'
              ? message.senderName
              : `${message.senderName}${channel ? ` · ${channel.name}` : ''}`;
          const safeText = (message.text || '').trim();
          const alertBody = safeText
            ? safeText
            : message.attachment?.isImage
              ? `Sent a photo (${message.attachment.originalName})`
              : message.attachment &&
                  isAudioAttachment(message.attachment.mimeType, message.attachment.originalName)
                ? `Sent a ${formatVoicePreviewLabel(message.attachment.originalName).toLowerCase()}`
                : message.attachment
                  ? `Sent a file (${message.attachment.originalName})`
                  : 'Sent a new message';

          void dispatchSystemNotification({
            title: alertTitle,
            body: alertBody,
            channelId: message.channelId,
            sound: prefs.sound,
            onWebClick: openChannelFromNotification,
          });

          if (!document.hidden && prefs.inAppBanners) {
            showInAppBanner({
              channelId: message.channelId,
              title: alertTitle,
              body: alertBody,
            });
          }
        }
      }
    },
    [openChannelFromNotification, showInAppBanner],
  );

  // Refresh permission status when returning from Android/Browser settings and handle native notification taps
  useEffect(() => {
    const syncPermissionAndPending = () => {
      setNotificationPermission(getNotificationPermissionState());
      const pending = window.HowlAndroid?.consumePendingChannel?.();
      if (pending) {
        openChannelFromNotification(pending);
      }
    };

    syncPermissionAndPending();
    window.addEventListener('focus', syncPermissionAndPending);
    window.addEventListener('howl:pending-channel', syncPermissionAndPending);
    document.addEventListener('visibilitychange', syncPermissionAndPending);
    const unsubDesktop = window.howlDesktop?.onNotificationClick?.(openChannelFromNotification);

    return () => {
      window.removeEventListener('focus', syncPermissionAndPending);
      window.removeEventListener('howl:pending-channel', syncPermissionAndPending);
      document.removeEventListener('visibilitychange', syncPermissionAndPending);
      unsubDesktop?.();
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, [openChannelFromNotification]);

  const handleUpdateNotificationPrefs = useCallback((next: NotificationPrefs) => {
    setNotificationPrefs(next);
    saveNotificationPrefs(next);
  }, []);

  const handleRequestNotificationPermission = useCallback(async () => {
    const status = await requestNotificationPermission();
    setNotificationPermission(status);
  }, []);

  const handleSendTestNotification = useCallback(async () => {
    const prefs = notificationPrefsRef.current;
    if (prefs.sound) {
      playNotificationChime();
    }
    const targetChannelId = activeChannelRef.current || 'family-hearth';
    showInAppBanner({
      channelId: targetChannelId,
      title: 'Howl Notifications Active',
      body: 'New family messages will appear here and on your device.',
    });
    await dispatchSystemNotification({
      title: 'Howl',
      body: 'Notifications are ready for your household messages.',
      channelId: targetChannelId,
      sound: prefs.sound,
      forceWeb: true,
      onWebClick: openChannelFromNotification,
    });
    setNotificationPermission(getNotificationPermissionState());
  }, [openChannelFromNotification, showInAppBanner]);

  useEffect(() => {
    cloudSessionRef.current = cloudSession;
  }, [cloudSession]);

  // =================== CLOUD SYNC AUTH & REALTIME SYNC ===================
  useEffect(() => {
    let active = true;
    const unsub = subscribeFirebaseAuth((user) => {
      if (!active) return;
      setFirebaseUser(user);
      if (!user) {
        hasCompletedInitialCloudAuthRef.current = true;
        cloudSessionRef.current = null;
        writeCachedCloudSession(null);
        setCloudSession(null);
        if (connectionMode === 'cloud') {
          setCurrentMember(null);
          setWsConnected(false);
        }
        setCloudAuthLoading(false);
        return;
      }

      if (connectionMode !== 'cloud') {
        hasCompletedInitialCloudAuthRef.current = true;
        setCloudAuthLoading(false);
        return;
      }

      const cached = readCachedCloudSession();
      const hasMatchingCache = Boolean(cached && cached.member.id === user.uid);
      if (hasMatchingCache && cached) {
        cloudSessionRef.current = cached;
        setCloudSession(cached);
        setCurrentMember(cached.member);
        setHouseholdName(cached.householdName);
        hasCompletedInitialCloudAuthRef.current = true;
        setCloudAuthLoading(false);
      } else if (!hasCompletedInitialCloudAuthRef.current) {
        // Only show loading spinner on cold boot, never unmount the Unlock form mid-submit
        setCloudAuthLoading(true);
      }

      void restoreCloudSession(user)
        .then((session) => {
          if (!active) return;
          if (session) {
            cloudSessionRef.current = session;
            writeCachedCloudSession(session);
            setCloudSession(session);
            setCurrentMember(session.member);
            setHouseholdName(session.householdName);
          } else {
            // Re-check live session/cache so an in-flight UnlockScreen submit is NEVER wiped out
            const latestActive = cloudSessionRef.current || readCachedCloudSession();
            const alreadyUnlockedForUser = Boolean(
              latestActive && latestActive.member.id === user.uid,
            );
            if (!hasMatchingCache && !alreadyUnlockedForUser) {
              cloudSessionRef.current = null;
              writeCachedCloudSession(null);
              setCloudSession(null);
              setCurrentMember(null);
            }
          }
        })
        .catch(() => {
          // Never sign the user out on transient wake-up / offline errors; keep cached session alive
        })
        .finally(() => {
          if (active) {
            hasCompletedInitialCloudAuthRef.current = true;
            setCloudAuthLoading(false);
          }
        });
    });

    return () => {
      active = false;
      unsub();
    };
  }, [connectionMode]);

  useEffect(() => {
    if (connectionMode !== 'cloud' || !cloudSession) return;
    setWsConnected(true);
    setLoadingMessages(false);
    setLoadingGallery(false);

    const unsub = subscribeCloudHousehold(cloudSession.householdId, cloudSession.member.id, {
      onHouseholdName: (nextName) => {
        setHouseholdName(nextName);
        writeCachedCloudSession({...cloudSession, householdName: nextName});
      },
      onMembers: (nextMembers) => {
        setMembers(nextMembers);
        const me = nextMembers.find((m) => m.id === cloudSession.member.id);
        if (me) setCurrentMember(me);
      },
      onChannels: (nextChannels) => {
        setChannels(nextChannels);
        setActiveChannelId((prev) =>
          nextChannels.some((c) => c.id === prev)
            ? prev
            : nextChannels[0]?.id || 'family-hearth',
        );
      },
      onMessagesByChannel: setMessagesByChannel,
      onGallery: setGalleryItems,
      onStorage: setStorage,
      onTyping: setTypingByChannel,
      onNewMessage: notifyIncomingMessage,
      onConnectionState: setWsConnected,
    });

    // Keep user signed in & warm when returning from screen lock or background apps
    const handleVisibility = () => {
      if (!document.hidden) {
        void updateCloudPresence(cloudSession.householdId, cloudSession.member.id, true);
      }
    };
    const handleOnline = () => {
      void updateCloudPresence(cloudSession.householdId, cloudSession.member.id, true);
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
      unsub();
    };
  }, [connectionMode, cloudSession, notifyIncomingMessage]);

  // =================== HOME SERVER (LAN) STATUS & SYNC ===================
  const loadAuthStatus = useCallback(async () => {
    setBootError(null);
    const {isNativeAndroid} = detectNativeRuntime();
    if (isNativeAndroid && !getServerBaseUrl()) {
      setAuthStatus(null);
      setBootError(
        'Open Howl on your Windows 11 PC and enter its Home Wi-Fi address below (for example http://192.168.1.42:3000).',
      );
      return;
    }
    setHomeServerLoading(true);
    try {
      const status = await api.getAuthStatus();
      setAuthStatus(status);
      setNetwork(status.network);
      setInstallers(status.installers);
      if (connectionMode === 'home-server') {
        setHouseholdName(status.householdName);
      }
    } catch (err) {
      setAuthStatus(null);
      setBootError(err instanceof Error ? err.message : 'Unable to reach your Howl home server.');
    } finally {
      setHomeServerLoading(false);
    }
  }, [connectionMode]);

  useEffect(() => {
    // Load optional Home Server info silently in background (or actively in Home Server mode)
    void loadAuthStatus();
  }, [loadAuthStatus]);

  const syncFullState = useCallback(async (authToken: string) => {
    const state = await api.getState(authToken);
    setHouseholdName(state.householdName);
    setMembers(state.members);
    setChannels(state.channels);
    setStorage(state.storage);
    setNetwork(state.network);
    setInstallers(state.installers);
    setActiveChannelId((prev) =>
      state.channels.some((c) => c.id === prev) ? prev : state.channels[0]?.id || 'family-hearth',
    );
  }, []);

  // Re-sync restored Home Server session after app switch / screen unlock without signing out on offline hiccups
  useEffect(() => {
    if (isCloudMode || !token) return;
    let active = true;
    const refreshHomeState = () => {
      void syncFullState(token).catch((err) => {
        if (!active) return;
        if (isAuthRejectionError(err)) {
          writeCachedHomeSession(null);
          setToken(null);
          setCurrentMember(null);
          setWsConnected(false);
        }
      });
    };
    refreshHomeState();
    const handleResume = () => {
      if (!document.hidden) refreshHomeState();
    };
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('online', refreshHomeState);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('online', refreshHomeState);
    };
  }, [isCloudMode, token, syncFullState]);

  const loadChannelMessages = useCallback(async (authToken: string, channelId: string) => {
    setLoadingMessages(true);
    try {
      const {messages} = await api.getMessages(authToken, channelId);
      setMessagesByChannel((prev) => ({...prev, [channelId]: messages}));
      setUnreadCounts((prev) => {
        if (!prev[channelId]) return prev;
        const next = {...prev};
        delete next[channelId];
        return next;
      });
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  const loadGallery = useCallback(async (authToken: string) => {
    setLoadingGallery(true);
    try {
      const {items} = await api.getGallery(authToken);
      setGalleryItems(items);
    } finally {
      setLoadingGallery(false);
    }
  }, []);

  useEffect(() => {
    if (isCloudMode || !token || !activeChannelId) return;
    if (activeSection === 'chats' || activeSection === 'rooms') {
      void loadChannelMessages(token, activeChannelId);
    }
  }, [isCloudMode, token, activeChannelId, activeSection, loadChannelMessages]);

  useEffect(() => {
    if (!isCloudMode && token && activeSection === 'gallery') {
      void loadGallery(token);
    }
  }, [isCloudMode, token, activeSection, loadGallery]);

  // Hardened Home Server WebSocket loop with stall timeout and wake/online recovery
  useEffect(() => {
    if (isCloudMode || !token) {
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // Ignore close error
        }
        wsRef.current = null;
      }
      if (!isCloudMode) setWsConnected(false);
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | null = null;
    let connectTimeout: number | null = null;
    let heartbeatTimer: number | null = null;
    let attempt = 0;

    const clearTimers = () => {
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (connectTimeout) {
        window.clearTimeout(connectTimeout);
        connectTimeout = null;
      }
      if (heartbeatTimer) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const connect = () => {
      if (cancelled) return;
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (connectTimeout) {
        window.clearTimeout(connectTimeout);
        connectTimeout = null;
      }
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.onerror = null;
          wsRef.current.close();
        } catch {
          // Ignore previous socket close errors
        }
        wsRef.current = null;
      }

      let ws: WebSocket;
      try {
        ws = new WebSocket(resolveWsUrl());
      } catch {
        attempt += 1;
        reconnectTimer = window.setTimeout(connect, Math.min(1000 * Math.pow(1.6, attempt), 8000));
        return;
      }
      wsRef.current = ws;

      // Abort stalled CONNECTING sockets after 8s so mobile phones never hang reconnecting
      connectTimeout = window.setTimeout(() => {
        if (ws.readyState === WebSocket.CONNECTING) {
          try {
            ws.close();
          } catch {
            // Ignore timeout close failure
          }
        }
      }, 8000);

      ws.onopen = () => {
        if (connectTimeout) {
          window.clearTimeout(connectTimeout);
          connectTimeout = null;
        }
        try {
          ws.send(JSON.stringify({type: 'auth', token}));
        } catch {
          ws.close();
        }
      };

      ws.onerror = () => {
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
          try {
            ws.close();
          } catch {
            // Ignore close failure
          }
        }
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as WsServerEvent;

          if (data.type === 'auth:ok') {
            attempt = 0;
            setWsConnected(true);
            void syncFullState(token);
            if (activeChannelRef.current) {
              void loadChannelMessages(token, activeChannelRef.current);
            }
            if (heartbeatTimer) window.clearInterval(heartbeatTimer);
            heartbeatTimer = window.setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                try {
                  ws.send(JSON.stringify({type: 'ping'}));
                } catch {
                  ws.close();
                }
              }
            }, 25000);
            return;
          }

          if (data.type === 'auth:error') {
            writeCachedHomeSession(null);
            setToken(null);
            setCurrentMember(null);
            setWsConnected(false);
            return;
          }

          if (data.type === 'presence:update') {
            setMembers(data.members);
            return;
          }

          if (data.type === 'storage:updated') {
            setStorage(data.storage);
            return;
          }

          if (data.type === 'installers:updated') {
            setInstallers(data.installers);
            return;
          }

          if (data.type === 'channel:created') {
            setChannels((prev) =>
              prev.some((c) => c.id === data.channel.id) ? prev : [...prev, data.channel],
            );
            return;
          }

          if (data.type === 'channel:updated') {
            setChannels((prev) =>
              prev.map((c) => (c.id === data.channel.id ? data.channel : c)),
            );
            return;
          }

          if (data.type === 'channel:deleted') {
            setChannels((prev) => prev.filter((c) => c.id !== data.channelId));
            setMessagesByChannel((prev) => {
              const next = {...prev};
              delete next[data.channelId];
              return next;
            });
            if (activeChannelRef.current === data.channelId) {
              setActiveChannelId('family-hearth');
              setShowInfoPanel(false);
            }
            return;
          }

          if (data.type === 'message:new') {
            const {message, channel} = data;
            setChannels((prev) => {
              const exists = prev.some((c) => c.id === channel.id);
              const updated = exists
                ? prev.map((c) => (c.id === channel.id ? channel : c))
                : [channel, ...prev];
              return [...updated].sort((a, b) => {
                if (a.isSystem && !b.isSystem) return -1;
                if (!a.isSystem && b.isSystem) return 1;
                return b.lastMessageAt - a.lastMessageAt;
              });
            });

            setMessagesByChannel((prev) => {
              const existing = prev[message.channelId] || [];
              if (existing.some((m) => m.id === message.id)) return prev;
              return {...prev, [message.channelId]: [...existing, message]};
            });

            notifyIncomingMessage(message, channel);

            if (activeSectionRef.current === 'gallery' && message.attachment?.isImage) {
              void loadGallery(token);
            }
            return;
          }

          if (data.type === 'message:updated') {
            const {message, channel} = data;
            setMessagesByChannel((prev) => {
              const list = prev[message.channelId];
              if (!list) return prev;
              return {
                ...prev,
                [message.channelId]: list.map((m) => (m.id === message.id ? message : m)),
              };
            });
            setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
            setGalleryItems((prev) =>
              prev.map((item) =>
                item.messageId === message.id ? {...item, caption: message.text} : item,
              ),
            );
            return;
          }

          if (data.type === 'message:deleted') {
            setMessagesByChannel((prev) => {
              const list = prev[data.channelId];
              if (!list) return prev;
              return {...prev, [data.channelId]: list.filter((m) => m.id !== data.messageId)};
            });
            setGalleryItems((prev) => prev.filter((item) => item.messageId !== data.messageId));
            return;
          }

          if (data.type === 'messages:expired') {
            const expiredSet = new Set(data.messageIds);
            setMessagesByChannel((prev) => {
              const next: Record<string, ChatMessage[]> = {...prev};
              for (const chId of data.channelIds) {
                if (next[chId]) {
                  next[chId] = next[chId].filter((m) => !expiredSet.has(m.id));
                }
              }
              return next;
            });
            setGalleryItems((prev) => prev.filter((item) => !expiredSet.has(item.messageId)));
            return;
          }

          if (data.type === 'typing:update') {
            setTypingByChannel((prev) => {
              const currentMap = {...(prev[data.channelId] || {})};
              if (data.isTyping) {
                currentMap[data.memberId] = data.memberName;
              } else {
                delete currentMap[data.memberId];
              }
              return {...prev, [data.channelId]: currentMap};
            });
          }
        } catch {
          // Ignore malformed payloads
        }
      };

      ws.onclose = () => {
        if (connectTimeout) {
          window.clearTimeout(connectTimeout);
          connectTimeout = null;
        }
        if (heartbeatTimer) {
          window.clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        setWsConnected(false);
        if (!cancelled) {
          attempt += 1;
          const delay = Math.min(1000 * Math.pow(1.6, attempt), 8000);
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };
    };

    const handleWakeOrOnline = () => {
      if (cancelled || document.hidden) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        attempt = 0;
        connect();
      }
    };

    window.addEventListener('online', handleWakeOrOnline);
    window.addEventListener('focus', handleWakeOrOnline);
    document.addEventListener('visibilitychange', handleWakeOrOnline);

    connect();

    return () => {
      cancelled = true;
      clearTimers();
      window.removeEventListener('online', handleWakeOrOnline);
      window.removeEventListener('focus', handleWakeOrOnline);
      document.removeEventListener('visibilitychange', handleWakeOrOnline);
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch {
          // Ignore close error
        }
        wsRef.current = null;
      }
    };
  }, [
    isCloudMode,
    token,
    syncFullState,
    loadChannelMessages,
    loadGallery,
    notifyIncomingMessage,
  ]);

  // =================== SESSION & MODE TRANSITIONS ===================
  const resetTransientUiState = () => {
    setMembers([]);
    setChannels([]);
    setMessagesByChannel({});
    setUnreadCounts({});
    setTypingByChannel({});
    setGalleryItems([]);
    setStorage(EMPTY_STORAGE);
    setShowInfoPanel(false);
    setMobileChatOpen(false);
    setActiveSection('chats');
    setActiveChannelId('family-hearth');
  };

  const handleChangeConnectionMode = (nextMode: ConnectionMode) => {
    if (nextMode === connectionMode) return;
    if (cloudSession) {
      void updateCloudPresence(cloudSession.householdId, cloudSession.member.id, false);
    }
    persistConnectionMode(nextMode);
    setConnectionModeState(nextMode);
    writeCachedCloudSession(null);
    writeCachedHomeSession(null);
    setToken(null);
    setCloudSession(null);
    setCurrentMember(null);
    setWsConnected(false);
    resetTransientUiState();
    if (nextMode === 'home-server') {
      void loadAuthStatus();
    }
  };

  const handleCloudAuthenticated = (session: CloudHouseholdSession) => {
    cloudSessionRef.current = session;
    hasCompletedInitialCloudAuthRef.current = true;
    writeCachedCloudSession(session);
    setCloudSession(session);
    setCurrentMember(session.member);
    setHouseholdName(session.householdName);
    setCloudAuthLoading(false);
    setWsConnected(true);
  };

  const handleHomeAuthenticated = async (auth: AuthSuccessResponse) => {
    writeCachedHomeSession({
      token: auth.token,
      householdName: auth.householdName,
      member: auth.member,
      serverBaseUrl: getServerBaseUrl(),
    });
    setToken(auth.token);
    setCurrentMember(auth.member);
    setHouseholdName(auth.householdName);
    await syncFullState(auth.token);
  };

  const handleLockDevice = () => {
    playCue('alert');
    writeCachedCloudSession(null);
    writeCachedHomeSession(null);
    if (isCloudMode && cloudSession) {
      void updateCloudPresence(cloudSession.householdId, cloudSession.member.id, false);
      void clearSavedCloudHousehold(
        cloudSession.member.id,
        cloudSession.member.name,
        cloudSession.member.tone,
      );
      setCloudSession(null);
    }
    setToken(null);
    setCurrentMember(null);
    setWsConnected(false);
    resetTransientUiState();
    if (!isCloudMode) {
      void loadAuthStatus();
    }
  };

  // =================== UNIFIED ACTION HANDLERS ===================
  const selectChannel = (channelId: string) => {
    playCue('tap');
    setActiveChannelId(channelId);
    setUnreadCounts((prev) => {
      if (!prev[channelId]) return prev;
      const next = {...prev};
      delete next[channelId];
      return next;
    });
    if (activeSection === 'gallery' || activeSection === 'home') {
      setActiveSection('chats');
    }
    setMobileChatOpen(true);
  };

  const handleStartDirectMessage = async (memberId: string) => {
    playCue('tap');
    if (isCloudMode) {
      if (!cloudSession || !currentMember) return;
      const target = members.find((m) => m.id === memberId);
      if (!target) return;
      const channel = await openCloudDirectMessage({
        householdId: cloudSession.householdId,
        currentMember,
        targetMember: target,
        existingChannels: channels,
      });
      setActiveSection('chats');
      setActiveChannelId(channel.id);
      setMobileChatOpen(true);
      return;
    }

    if (!token) return;
    const {channel} = await api.openDirectMessage(token, memberId);
    setChannels((prev) => (prev.some((c) => c.id === channel.id) ? prev : [channel, ...prev]));
    setActiveSection('chats');
    setActiveChannelId(channel.id);
    setMobileChatOpen(true);
  };

  const handleCreateRoom = async (payload: {
    name: string;
    description: string;
    defaultTtlSeconds: SelfDestructSeconds;
  }) => {
    if (isCloudMode) {
      if (!cloudSession || !currentMember) return;
      const channel = await createCloudRoom({
        householdId: cloudSession.householdId,
        createdBy: currentMember.id,
        ...payload,
      });
      setActiveSection('rooms');
      setActiveChannelId(channel.id);
      setMobileChatOpen(true);
      return;
    }

    if (!token) return;
    const {channel} = await api.createRoom(token, payload);
    setChannels((prev) => (prev.some((c) => c.id === channel.id) ? prev : [...prev, channel]));
    setActiveSection('rooms');
    setActiveChannelId(channel.id);
    setMobileChatOpen(true);
  };

  const handleSendText = async (text: string, ttl: SelfDestructSeconds) => {
    if (!activeChannelId) return;
    if (isCloudMode) {
      if (!cloudSession || !currentMember) return;
      await sendCloudMessage({
        householdId: cloudSession.householdId,
        channelId: activeChannelId,
        member: currentMember,
        text,
        ttlSeconds: ttl,
      });
      return;
    }

    if (!token) return;
    const {message, channel} = await api.sendMessage(token, activeChannelId, text, ttl);
    setMessagesByChannel((prev) => {
      const list = prev[activeChannelId] || [];
      if (list.some((m) => m.id === message.id)) return prev;
      return {...prev, [activeChannelId]: [...list, message]};
    });
    setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
  };

  const handleUploadFile = async (file: File, caption: string, ttl: SelfDestructSeconds) => {
    if (!activeChannelId) return;
    if (isCloudMode) {
      if (!cloudSession || !currentMember) return;
      await uploadCloudAttachment({
        householdId: cloudSession.householdId,
        channelId: activeChannelId,
        member: currentMember,
        file,
        caption,
        ttlSeconds: ttl,
      });
      return;
    }

    if (!token) return;
    const {message, channel} = await api.uploadFile(token, activeChannelId, file, caption, ttl);
    setMessagesByChannel((prev) => {
      const list = prev[activeChannelId] || [];
      if (list.some((m) => m.id === message.id)) return prev;
      return {...prev, [activeChannelId]: [...list, message]};
    });
    setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
  };

  const handleEditMessage = async (messageId: string, nextText: string) => {
    if (isCloudMode) {
      if (!cloudSession) return;
      await editCloudMessage({
        householdId: cloudSession.householdId,
        messageId,
        text: nextText,
      });
      return;
    }

    if (!token) return;
    const {message, channel} = await api.editMessage(token, messageId, nextText);
    setMessagesByChannel((prev) => {
      const list = prev[message.channelId];
      if (!list) return prev;
      return {
        ...prev,
        [message.channelId]: list.map((m) => (m.id === message.id ? message : m)),
      };
    });
    setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
    setGalleryItems((prev) =>
      prev.map((item) =>
        item.messageId === message.id ? {...item, caption: message.text} : item,
      ),
    );
  };

  const handleDeleteMessage = async (messageId: string) => {
    if (isCloudMode) {
      if (!cloudSession) return;
      const allMsgs = Object.values(messagesByChannel).flat();
      const target = allMsgs.find((m) => m.id === messageId);
      if (!target) return;
      await deleteCloudMessage({
        householdId: cloudSession.householdId,
        message: target,
      });
      return;
    }

    if (!token) return;
    await api.deleteMessage(token, messageId);
    setMessagesByChannel((prev) => {
      const next: Record<string, ChatMessage[]> = {};
      for (const [chId, list] of Object.entries(prev)) {
        next[chId] = list.filter((m) => m.id !== messageId);
      }
      return next;
    });
    setGalleryItems((prev) => prev.filter((item) => item.messageId !== messageId));
  };

  const handleTypingChange = (isTyping: boolean) => {
    if (!activeChannelId) return;
    if (isCloudMode) {
      if (!cloudSession || !currentMember) return;
      void setCloudTyping({
        householdId: cloudSession.householdId,
        channelId: activeChannelId,
        member: currentMember,
        isTyping,
      });
      return;
    }

    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify({type: 'typing', channelId: activeChannelId, isTyping}));
    } catch {
      // Ignore transient typing send error
    }
  };

  const handleUpdateDefaultTtl = async (channelId: string, nextTtl: SelfDestructSeconds) => {
    if (isCloudMode) {
      if (!cloudSession) return;
      await updateCloudChannel({
        householdId: cloudSession.householdId,
        channelId,
        defaultTtlSeconds: nextTtl,
      });
      return;
    }
    if (!token) return;
    const {channel} = await api.updateChannel(token, channelId, {defaultTtlSeconds: nextTtl});
    setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
  };

  const handleRunCleanup = async (
    payload: CleanupRequestPayload,
  ): Promise<{removedCount: number; freedBytes: number}> => {
    if (isCloudMode) {
      if (!cloudSession) return {removedCount: 0, freedBytes: 0};
      return runCloudCleanup({
        householdId: cloudSession.householdId,
        currentUid: cloudSession.member.id,
        role: cloudSession.role,
        payload,
      });
    }
    if (!token) return {removedCount: 0, freedBytes: 0};
    const res = await api.runCleanup(token, payload);
    setStorage(res.storage);
    if (activeChannelId) {
      void loadChannelMessages(token, activeChannelId);
    }
    return {removedCount: res.removedCount, freedBytes: res.freedBytes};
  };

  const handleDeleteRoom = async (channelId: string, closeMobile = false) => {
    if (isCloudMode) {
      if (!cloudSession) return;
      await deleteCloudChannel({householdId: cloudSession.householdId, channelId});
      setActiveChannelId('family-hearth');
      setShowInfoPanel(false);
      if (closeMobile) setMobileChatOpen(false);
      return;
    }
    if (!token) return;
    await api.deleteChannel(token, channelId);
    setChannels((prev) => prev.filter((c) => c.id !== channelId));
    setActiveChannelId('family-hearth');
    setShowInfoPanel(false);
    if (closeMobile) setMobileChatOpen(false);
  };

  // =================== DERIVED MEMOS ===================
  const activeChannel = useMemo(
    () => channels.find((c) => c.id === activeChannelId) || channels[0] || null,
    [channels, activeChannelId],
  );

  const familyHearth = useMemo(() => channels.find((c) => c.type === 'group') || null, [channels]);
  const customRooms = useMemo(() => channels.filter((c) => c.type === 'room'), [channels]);
  const dmChannels = useMemo(() => channels.filter((c) => c.type === 'dm'), [channels]);
  const otherMembers = useMemo(
    () => members.filter((m) => m.id !== currentMember?.id),
    [members, currentMember?.id],
  );

  const totalUnread = useMemo(
    () => Object.values(unreadCounts).reduce((sum, n) => sum + n, 0),
    [unreadCounts],
  );

  const activeTypingNames = useMemo(() => {
    const map = typingByChannel[activeChannelId] || {};
    return Object.entries(map)
      .filter(([memberId]) => memberId !== currentMember?.id)
      .map(([, name]) => name);
  }, [typingByChannel, activeChannelId, currentMember?.id]);

  const getDmPartner = useCallback(
    (ch: Channel) => {
      if (ch.type !== 'dm' || !currentMember) return null;
      const otherId = ch.participantIds.find((id) => id !== currentMember.id);
      return members.find((m) => m.id === otherId) || null;
    },
    [currentMember, members],
  );

  if (!isAuthenticated || !currentMember) {
    return (
      <UnlockScreen
        connectionMode={connectionMode}
        onChangeConnectionMode={handleChangeConnectionMode}
        firebaseUser={firebaseUser}
        cloudAuthLoading={cloudAuthLoading}
        onCloudAuthenticated={handleCloudAuthenticated}
        homeServerStatus={authStatus}
        homeServerLoading={homeServerLoading}
        homeServerError={bootError}
        onHomeAuthenticated={handleHomeAuthenticated}
        onServerChanged={() => void loadAuthStatus()}
      />
    );
  }

  const renderChannelRow = (ch: Channel) => {
    const partner = getDmPartner(ch);
    const partnerStyle = partner
      ? AVATAR_STYLES[partner.tone] || AVATAR_STYLES.pine
      : AVATAR_STYLES.pine;
    const title = partner ? partner.name : ch.name;
    const isActive =
      (activeSection === 'chats' || activeSection === 'rooms') && activeChannel?.id === ch.id;
    const unread = unreadCounts[ch.id] || 0;

    return (
      <button
        key={ch.id}
        type="button"
        onClick={() => selectChannel(ch.id)}
        className={`w-full min-h-[60px] px-3 py-2.5 theme-control flex items-center gap-3 text-left transition-colors ${
          isActive ? 'bg-accent-soft text-ink' : 'hover:bg-subtle text-ink'
        }`}
      >
        {partner ? (
          <div
            className={`relative w-10 h-10 rounded-full ${partnerStyle.bg} ${partnerStyle.text} flex items-center justify-center text-xs font-semibold shrink-0`}
          >
            {getInitials(partner.name)}
            {partner.online && (
              <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-accent border-2 border-surface" />
            )}
          </div>
        ) : (
          <div
            className={`w-10 h-10 theme-control flex items-center justify-center shrink-0 ${
              isActive ? 'bg-accent text-on-accent' : 'bg-subtle text-accent-ink'
            }`}
          >
            {ch.type === 'group' ? <Home className="w-4 h-4" /> : <Hash className="w-4 h-4" />}
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold truncate">{title}</span>
            <span className="text-[11px] text-muted font-mono-tabular shrink-0">
              {formatTimeShort(ch.lastMessageAt)}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <p className="text-xs text-muted truncate">
              {ch.lastSenderName ? `${ch.lastSenderName}: ` : ''}
              {ch.lastMessagePreview}
            </p>
            <div className="flex items-center gap-1.5 shrink-0">
              {ch.defaultTtlSeconds > 0 && (
                <Timer className="w-3.5 h-3.5 text-warn-ink" aria-label="Auto-delete active" />
              )}
              {unread > 0 && (
                <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-accent text-on-accent text-[11px] font-mono-tabular font-medium flex items-center justify-center">
                  {unread}
                </span>
              )}
            </div>
          </div>
        </div>
      </button>
    );
  };

  const selfAvatarStyle = AVATAR_STYLES[currentMember.tone] || AVATAR_STYLES.pine;

  return (
    <div className="relative h-full flex flex-col bg-canvas datapad-chassis overflow-hidden pt-safe">
      {inAppToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed left-3 right-3 sm:left-auto sm:right-5 top-0 pt-safe z-50 sm:w-96 max-w-full pointer-events-none"
        >
          <div className="mt-3 pointer-events-auto theme-card bg-surface border border-accent/45 shadow-xl p-3 flex items-center gap-3">
            <button
              type="button"
              onClick={() => openChannelFromNotification(inAppToast.channelId)}
              className="flex-1 min-w-0 flex items-center gap-2.5 text-left"
            >
              <div className="w-9 h-9 theme-control bg-accent-soft text-accent-ink flex items-center justify-center shrink-0">
                <Bell className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-ink truncate">{inAppToast.title}</p>
                <p className="text-xs text-muted truncate mt-0.5">{inAppToast.body}</p>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setInAppToast(null)}
              aria-label="Dismiss notification"
              className="min-h-[36px] min-w-[36px] theme-control text-muted hover:bg-subtle hover:text-ink flex items-center justify-center shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <DatapadBezelBar
        wsConnected={wsConnected}
        authenticated={isAuthenticated}
        householdName={householdName}
      />
      <OfflineBanner
        wsConnected={wsConnected}
        authenticated={isAuthenticated}
        connectionMode={connectionMode}
      />

      <div className="relative flex-1 flex min-h-0 overflow-hidden datapad-screen bg-canvas">
        <div className="datapad-crt-overlay" />

        {/* Desktop Persistent Left Sidebar */}
        <aside className="hidden lg:flex lg:flex-col w-80 shrink-0 bg-surface border-r border-edge h-full">
          <div className="h-16 px-5 border-b border-edge flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <HowlBrandBadge size="md" />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="font-display text-lg font-semibold text-ink leading-none">Howl</h1>
                  <GalacticGlyphs text="HOWL" size="xs" />
                </div>
                <p className="mt-1 text-xs text-muted truncate">{householdName}</p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {preset !== 'datapad' && (
                <button
                  type="button"
                  onClick={toggleMode}
                  aria-label={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  title={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  className="min-h-[38px] min-w-[38px] theme-control text-muted hover:bg-subtle hover:text-ink flex items-center justify-center transition-colors"
                >
                  {mode === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                </button>
              )}
              <button
                type="button"
                onClick={handleLockDevice}
                aria-label="Sign out"
                title="Sign out"
                className="min-h-[38px] min-w-[38px] theme-control text-muted hover:bg-subtle hover:text-ink flex items-center justify-center transition-colors"
              >
                <LogOut className="w-4 h-4" />
              </button>
              <div
                className={`w-8 h-8 rounded-full ${selfAvatarStyle.bg} ${selfAvatarStyle.text} flex items-center justify-center text-xs font-semibold shrink-0`}
                title={`Signed in as ${currentMember.name}`}
              >
                {getInitials(currentMember.name)}
              </div>
            </div>
          </div>

          <div className="px-3 pt-3 pb-2 grid grid-cols-3 gap-1">
            <button
              type="button"
              onClick={() => {
                playCue('tap');
                setActiveSection('chats');
              }}
              className={`min-h-[40px] theme-control text-xs font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                activeSection === 'chats' || activeSection === 'rooms'
                  ? 'bg-accent text-on-accent'
                  : 'text-muted hover:bg-subtle hover:text-ink'
              }`}
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>{copy.chats}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                playCue('tap');
                setActiveSection('gallery');
              }}
              className={`min-h-[40px] theme-control text-xs font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                activeSection === 'gallery'
                  ? 'bg-accent text-on-accent'
                  : 'text-muted hover:bg-subtle hover:text-ink'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>{copy.gallery}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                playCue('tap');
                setActiveSection('home');
              }}
              className={`min-h-[40px] theme-control text-xs font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                activeSection === 'home'
                  ? 'bg-accent text-on-accent'
                  : 'text-muted hover:bg-subtle hover:text-ink'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>{copy.home}</span>
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-3 py-2 space-y-5">
            {familyHearth && (
              <div>
                <div className="px-2 mb-1.5 flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-muted">{copy.familyGroup}</p>
                  <GalacticGlyphs text="COMLINK" size="xs" />
                </div>
                {renderChannelRow(familyHearth)}
              </div>
            )}

            <div>
              <div className="px-2 mb-1.5 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <p className="text-xs font-medium text-muted">{copy.householdRooms}</p>
                  <GalacticGlyphs text="CHANNELS" size="xs" />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    playCue('tap');
                    setShowCreateRoom(true);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent-ink hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New</span>
                </button>
              </div>
              <div className="space-y-1">{customRooms.map(renderChannelRow)}</div>
            </div>

            <div>
              <div className="px-2 mb-1.5 flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted">{copy.directMessages}</p>
                <GalacticGlyphs text="DIRECT" size="xs" />
              </div>
              <div className="space-y-1">
                {dmChannels.map(renderChannelRow)}
                {otherMembers
                  .filter(
                    (member) => !dmChannels.some((ch) => ch.participantIds.includes(member.id)),
                  )
                  .map((member) => {
                    const style = AVATAR_STYLES[member.tone] || AVATAR_STYLES.pine;
                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() => void handleStartDirectMessage(member.id)}
                        className="w-full min-h-[52px] px-3 py-2 theme-control flex items-center gap-3 text-left hover:bg-subtle transition-colors"
                      >
                        <div
                          className={`relative w-9 h-9 rounded-full ${style.bg} ${style.text} flex items-center justify-center text-xs font-semibold shrink-0`}
                        >
                          {getInitials(member.name)}
                          {member.online && (
                            <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-accent border-2 border-surface" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-ink truncate">{member.name}</p>
                          <p className="text-xs text-muted">
                            {member.online ? 'Online · Tap to message' : 'Start direct message'}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                {otherMembers.length === 0 && (
                  <p className="px-2 py-2 text-xs text-muted leading-relaxed">
                    {isCloudMode
                      ? 'Have another family member sign in to Howl with your shared Household Passcode to start 1-on-1 messages.'
                      : 'Open Howl on another family phone or Windows 11 PC with your household passcode to start 1-on-1 messages.'}
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="p-3.5 border-t border-edge space-y-2.5 shrink-0 bg-canvas/50">
            <div className="flex items-center justify-between text-xs text-muted px-1">
              <span className="inline-flex items-center gap-1.5">
                {isCloudMode ? (
                  <Cloud className="w-3.5 h-3.5 text-accent-ink" />
                ) : (
                  <Shield className="w-3.5 h-3.5 text-accent-ink" />
                )}
                {isCloudMode
                  ? 'Cloud Sync Live'
                  : network?.lanOnlyMode
                    ? 'LAN-Only Locked'
                    : 'Local Home Server'}
              </span>
              <span className="font-mono-tabular">{formatBytes(storage.totalBytes)}</span>
            </div>
            <div className="flex justify-center">
              <PWAInstallButton
                network={network}
                installers={installers}
                variant="subtle"
                showGuideWhenPromptUnavailable
                fullWidth
                onOpenStandaloneSetup={() => {
                  setActiveSection('home');
                  setMobileChatOpen(false);
                }}
              />
            </div>
          </div>
        </aside>

        {/* Main Active Content Area */}
        <main className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
          {(activeSection === 'chats' || activeSection === 'rooms') && !mobileChatOpen && (
            <div className="lg:hidden flex-1 flex flex-col bg-canvas datapad-grid min-w-0 min-h-0 h-full overflow-hidden">
              <header className="shrink-0 h-14 px-4 bg-surface-glass backdrop-blur-md border-b border-edge flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <HowlBrandBadge size="sm" />
                  <div className="flex items-center gap-2 min-w-0">
                    <h1 className="font-display text-lg font-semibold text-ink truncate">
                      {activeSection === 'chats' ? 'Howl' : copy.householdRooms}
                    </h1>
                    <GalacticGlyphs
                      text={activeSection === 'chats' ? 'COMLINK' : 'CHANNELS'}
                      size="xs"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {preset !== 'datapad' && (
                    <button
                      type="button"
                      onClick={toggleMode}
                      aria-label={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                      className="min-h-[44px] min-w-[44px] theme-control text-muted hover:bg-subtle hover:text-ink flex items-center justify-center"
                    >
                      {mode === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                    </button>
                  )}
                  {activeSection === 'rooms' ? (
                    <button
                      type="button"
                      onClick={() => {
                        playCue('tap');
                        setShowCreateRoom(true);
                      }}
                      className="min-h-[44px] px-3.5 theme-control bg-accent text-on-accent text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4" />
                      <span>{copy.newRoom}</span>
                    </button>
                  ) : (
                    <PWAInstallButton
                      network={network}
                      installers={installers}
                      variant="compact"
                      showGuideWhenPromptUnavailable
                      onOpenStandaloneSetup={() => {
                        setActiveSection('home');
                        setMobileChatOpen(false);
                      }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={handleLockDevice}
                    aria-label="Sign out"
                    title="Sign out"
                    className={`min-h-[44px] ${
                      activeSection === 'rooms' ? 'min-w-[44px] px-2.5 sm:px-3' : 'px-3'
                    } theme-control border border-edge bg-surface text-ink text-xs font-medium hover:bg-subtle inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0`}
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span className={activeSection === 'rooms' ? 'hidden sm:inline' : ''}>
                      Sign Out
                    </span>
                  </button>
                </div>
              </header>

              <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-3 py-3 space-y-5">
                {activeSection === 'chats' ? (
                  <>
                    {familyHearth && (
                      <div>
                        <p className="px-2 mb-1.5 text-xs font-medium text-muted">
                          {copy.familyGroup}
                        </p>
                        {renderChannelRow(familyHearth)}
                      </div>
                    )}

                    <div>
                      <p className="px-2 mb-1.5 text-xs font-medium text-muted">
                        {copy.directMessages}
                      </p>
                      <div className="space-y-1">
                        {dmChannels.map(renderChannelRow)}
                        {otherMembers
                          .filter(
                            (m) => !dmChannels.some((ch) => ch.participantIds.includes(m.id)),
                          )
                          .map((member) => {
                            const style = AVATAR_STYLES[member.tone] || AVATAR_STYLES.pine;
                            return (
                              <button
                                key={member.id}
                                type="button"
                                onClick={() => void handleStartDirectMessage(member.id)}
                                className="w-full min-h-[60px] px-3 py-2.5 theme-control flex items-center gap-3 text-left hover:bg-subtle"
                              >
                                <div
                                  className={`relative w-10 h-10 rounded-full ${style.bg} ${style.text} flex items-center justify-center text-xs font-semibold shrink-0`}
                                >
                                  {getInitials(member.name)}
                                  {member.online && (
                                    <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-accent border-2 border-surface" />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <p className="text-sm font-semibold text-ink truncate">
                                    {member.name}
                                  </p>
                                  <p className="text-xs text-muted">
                                    {member.online
                                      ? isCloudMode
                                        ? 'Online · Tap to message'
                                        : 'Online at home · Tap to message'
                                      : 'Start 1-on-1 message'}
                                  </p>
                                </div>
                              </button>
                            );
                          })}
                        {otherMembers.length === 0 && (
                          <div className="theme-card bg-surface border border-edge p-4 text-xs text-muted leading-relaxed">
                            {isCloudMode
                              ? 'Have another family member sign in to Howl with your shared Household Passcode to start private 1-on-1 chats.'
                              : 'Have another family member unlock Howl on their Android phone or Windows 11 PC to start private 1-on-1 chats.'}
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="space-y-2">
                    {customRooms.map(renderChannelRow)}
                    {customRooms.length === 0 && (
                      <div className="py-10 text-center space-y-3">
                        <p className="text-sm text-muted">No custom rooms yet.</p>
                        <button
                          type="button"
                          onClick={() => setShowCreateRoom(true)}
                          className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-medium"
                        >
                          Create First Room
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {(activeSection === 'chats' || activeSection === 'rooms') && activeChannel && (
            <div
              className={`${mobileChatOpen ? 'flex' : 'hidden lg:flex'} flex-1 min-w-0 min-h-0 h-full overflow-hidden`}
            >
              <div className="flex-1 flex flex-col min-w-0 min-h-0 h-full overflow-hidden">
                <ChatView
                  channel={activeChannel}
                  messages={messagesByChannel[activeChannel.id] || []}
                  loading={loadingMessages && !(messagesByChannel[activeChannel.id]?.length > 0)}
                  currentMember={currentMember}
                  members={members}
                  typingNames={activeTypingNames}
                  isCloudMode={isCloudMode}
                  showInfoPanel={showInfoPanel}
                  onToggleInfoPanel={() => setShowInfoPanel((prev) => !prev)}
                  onBackMobile={() => {
                    setMobileChatOpen(false);
                    setShowInfoPanel(false);
                  }}
                  onSendText={handleSendText}
                  onUploadFile={handleUploadFile}
                  onEditMessage={handleEditMessage}
                  onDeleteMessage={handleDeleteMessage}
                  onTypingChange={handleTypingChange}
                />
              </div>

              {showInfoPanel && (
                <div className="hidden lg:flex h-full">
                  <RoomInfoPanel
                    channel={activeChannel}
                    messages={messagesByChannel[activeChannel.id] || []}
                    onClose={() => setShowInfoPanel(false)}
                    onUpdateDefaultTtl={async (nextTtl) => {
                      await handleUpdateDefaultTtl(activeChannel.id, nextTtl);
                    }}
                    onClearRoomMedia={async () => {
                      await handleRunCleanup({
                        action: 'clear_room_media',
                        channelId: activeChannel.id,
                      });
                    }}
                    onDeleteRoom={async () => {
                      await handleDeleteRoom(activeChannel.id, false);
                    }}
                  />
                </div>
              )}

              {showInfoPanel && (
                <div
                  className="lg:hidden fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end"
                  onClick={() => setShowInfoPanel(false)}
                >
                  <div
                    className="w-full max-h-[85vh] flex flex-col rounded-t-3xl overflow-hidden bg-surface border-t border-edge shadow-2xl"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <RoomInfoPanel
                      channel={activeChannel}
                      messages={messagesByChannel[activeChannel.id] || []}
                      onClose={() => setShowInfoPanel(false)}
                      onUpdateDefaultTtl={async (nextTtl) => {
                        await handleUpdateDefaultTtl(activeChannel.id, nextTtl);
                      }}
                      onClearRoomMedia={async () => {
                        await handleRunCleanup({
                          action: 'clear_room_media',
                          channelId: activeChannel.id,
                        });
                      }}
                      onDeleteRoom={async () => {
                        await handleDeleteRoom(activeChannel.id, true);
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {activeSection === 'gallery' && (
            <div className="flex-1 flex flex-col min-w-0 min-h-0 h-full overflow-hidden">
              <GalleryView
                items={galleryItems}
                loading={loadingGallery}
                channels={channels}
                members={members}
                onDeletePhoto={handleDeleteMessage}
                onJumpToChats={() => {
                  setActiveSection('chats');
                  setMobileChatOpen(true);
                }}
              />
            </div>
          )}

          {activeSection === 'home' && (
            <div className="flex-1 flex flex-col min-w-0 min-h-0 h-full overflow-hidden">
              <HomeVaultView
                connectionMode={connectionMode}
                onSwitchConnectionMode={handleChangeConnectionMode}
                token={token}
                householdName={householdName}
                currentMember={currentMember}
                members={members}
                storage={storage}
                network={network}
                installers={installers}
                notificationPrefs={notificationPrefs}
                notificationPermission={notificationPermission}
                onUpdateNotificationPrefs={handleUpdateNotificationPrefs}
                onRequestNotificationPermission={handleRequestNotificationPermission}
                onSendTestNotification={handleSendTestNotification}
                onInstallersChange={setInstallers}
                onRunCleanup={handleRunCleanup}
                onStartDirectMessage={(id) => void handleStartDirectMessage(id)}
                onLockDevice={handleLockDevice}
              />
            </div>
          )}
        </main>
      </div>

      {!mobileChatOpen && (
        <nav
          aria-label="Primary navigation"
          className="lg:hidden shrink-0 bg-surface-glass backdrop-blur-md border-t border-edge grid grid-cols-4 items-center min-h-[64px] pt-1 pb-safe z-30"
        >
          <button
            type="button"
            onClick={() => {
              playCue('tap');
              setActiveSection('chats');
              setMobileChatOpen(false);
            }}
            className={`relative min-h-[48px] flex flex-col items-center justify-center transition-colors ${
              activeSection === 'chats' ? 'text-accent-ink' : 'text-muted'
            }`}
          >
            <MessageCircle className="w-5 h-5" />
            <span className="text-[11px] font-medium mt-0.5">{copy.chats}</span>
            {totalUnread > 0 && (
              <span className="absolute top-1.5 right-6 min-w-[16px] h-4 px-1 rounded-full bg-accent text-on-accent text-[10px] font-mono-tabular flex items-center justify-center">
                {totalUnread}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              playCue('tap');
              setActiveSection('rooms');
              setMobileChatOpen(false);
            }}
            className={`min-h-[48px] flex flex-col items-center justify-center transition-colors ${
              activeSection === 'rooms' ? 'text-accent-ink' : 'text-muted'
            }`}
          >
            <Hash className="w-5 h-5" />
            <span className="text-[11px] font-medium mt-0.5">{copy.rooms}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              playCue('tap');
              setActiveSection('gallery');
              setMobileChatOpen(false);
            }}
            className={`min-h-[48px] flex flex-col items-center justify-center transition-colors ${
              activeSection === 'gallery' ? 'text-accent-ink' : 'text-muted'
            }`}
          >
            <ImageIcon className="w-5 h-5" />
            <span className="text-[11px] font-medium mt-0.5">{copy.gallery}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              playCue('tap');
              setActiveSection('home');
              setMobileChatOpen(false);
            }}
            className={`min-h-[48px] flex flex-col items-center justify-center transition-colors ${
              activeSection === 'home' ? 'text-accent-ink' : 'text-muted'
            }`}
          >
            <Users className="w-5 h-5" />
            <span className="text-[11px] font-medium mt-0.5">{copy.home}</span>
          </button>
        </nav>
      )}

      {showCreateRoom && (
        <CreateRoomModal onClose={() => setShowCreateRoom(false)} onCreate={handleCreateRoom} />
      )}
    </div>
  );
}
