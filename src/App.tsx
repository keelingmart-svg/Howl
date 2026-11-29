import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Hash,
  Home,
  Image as ImageIcon,
  MessageCircle,
  Moon,
  Plus,
  Settings2,
  Shield,
  Sun,
  Timer,
  Users,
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
import {HomeVaultView} from './components/HomeVaultView';
import {OfflineBanner} from './components/OfflineBanner';
import {PWAInstallButton} from './components/PWAInstallButton';
import {RoomInfoPanel} from './components/RoomInfoPanel';
import {ServerConnector} from './components/ServerConnector';
import {UnlockScreen} from './components/UnlockScreen';
import {useTheme} from './hooks/useTheme';
import {AVATAR_STYLES, api, formatBytes, formatTimeShort, getInitials} from './lib/api';
import {resolveWsUrl} from './lib/serverEndpoint';
import type {
  AuthStatusResponse,
  AuthSuccessResponse,
  Channel,
  ChatMessage,
  GalleryItem,
  Member,
  NetworkInfo,
  SelfDestructSeconds,
  StorageStats,
  WsServerEvent,
} from './shared/types';

type ActiveSection = 'chats' | 'rooms' | 'gallery' | 'home';

function getInitialSection(): ActiveSection {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab');
  if (tab === 'rooms' || tab === 'gallery' || tab === 'home' || tab === 'chats') {
    return tab;
  }
  return 'chats';
}

export default function App() {
  const {preset, mode, toggleMode, playCue} = useTheme();
  const copy = getDatapadCopy(preset);

  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  // In-memory session state (never stored in localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [currentMember, setCurrentMember] = useState<Member | null>(null);
  const [householdName, setHouseholdName] = useState<string>('Our Home');

  const [members, setMembers] = useState<Member[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [storage, setStorage] = useState<StorageStats>({
    totalBytes: 0,
    photoBytes: 0,
    fileBytes: 0,
    stateBytes: 0,
    photoCount: 0,
    fileCount: 0,
    messageCount: 0,
    expiringMessageCount: 0,
    byChannel: [],
  });
  const [network, setNetwork] = useState<NetworkInfo | null>(null);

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

  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const wsRef = useRef<WebSocket | null>(null);
  const activeChannelRef = useRef<string>(activeChannelId);
  const activeSectionRef = useRef<ActiveSection>(activeSection);
  const currentMemberIdRef = useRef<string | null>(null);
  const playCueRef = useRef(playCue);

  useEffect(() => {
    activeChannelRef.current = activeChannelId;
  }, [activeChannelId]);

  useEffect(() => {
    activeSectionRef.current = activeSection;
  }, [activeSection]);

  useEffect(() => {
    currentMemberIdRef.current = currentMember?.id || null;
  }, [currentMember?.id]);

  useEffect(() => {
    playCueRef.current = playCue;
  }, [playCue]);

  const loadAuthStatus = useCallback(async () => {
    setBootError(null);
    try {
      const status = await api.getAuthStatus();
      setAuthStatus(status);
      setHouseholdName(status.householdName);
      setNetwork(status.network);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Unable to reach your Howl home server.');
    }
  }, []);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  const syncFullState = useCallback(async (authToken: string) => {
    const state = await api.getState(authToken);
    setHouseholdName(state.householdName);
    setMembers(state.members);
    setChannels(state.channels);
    setStorage(state.storage);
    setNetwork(state.network);
    setActiveChannelId((prev) =>
      state.channels.some((c) => c.id === prev) ? prev : state.channels[0]?.id || 'family-hearth',
    );
  }, []);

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
    if (!token || !activeChannelId) return;
    if (activeSection === 'chats' || activeSection === 'rooms') {
      void loadChannelMessages(token, activeChannelId);
    }
  }, [token, activeChannelId, activeSection, loadChannelMessages]);

  useEffect(() => {
    if (token && activeSection === 'gallery') {
      void loadGallery(token);
    }
  }, [token, activeSection, loadGallery]);

  useEffect(() => {
    if (!token) {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      setWsConnected(false);
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (cancelled) return;
      const ws = new WebSocket(resolveWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({type: 'auth', token}));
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
            return;
          }

          if (data.type === 'auth:error') {
            setToken(null);
            setCurrentMember(null);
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

            const viewingChannel =
              (activeSectionRef.current === 'chats' || activeSectionRef.current === 'rooms') &&
              activeChannelRef.current === message.channelId;

            if (!viewingChannel) {
              setUnreadCounts((prev) => ({
                ...prev,
                [message.channelId]: (prev[message.channelId] || 0) + 1,
              }));
            }

            if (message.senderId !== currentMemberIdRef.current) {
              playCueRef.current('incoming');
            }

            if (activeSectionRef.current === 'gallery' && message.attachment?.isImage) {
              void loadGallery(token);
            }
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
        setWsConnected(false);
        if (!cancelled) {
          attempt += 1;
          const delay = Math.min(1000 * Math.pow(1.6, attempt), 8000);
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [token, syncFullState, loadChannelMessages, loadGallery]);

  const handleAuthenticated = async (auth: AuthSuccessResponse) => {
    setToken(auth.token);
    setCurrentMember(auth.member);
    setHouseholdName(auth.householdName);
    await syncFullState(auth.token);
  };

  const handleLockDevice = () => {
    setToken(null);
    setCurrentMember(null);
    setMessagesByChannel({});
    setGalleryItems([]);
    setShowInfoPanel(false);
    setMobileChatOpen(false);
    void loadAuthStatus();
  };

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
    if (!token) return;
    playCue('tap');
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
    if (!token) return;
    const {channel} = await api.createRoom(token, payload);
    setChannels((prev) => (prev.some((c) => c.id === channel.id) ? prev : [...prev, channel]));
    setActiveSection('rooms');
    setActiveChannelId(channel.id);
    setMobileChatOpen(true);
  };

  const handleSendText = async (text: string, ttl: SelfDestructSeconds) => {
    if (!token || !activeChannelId) return;
    const {message, channel} = await api.sendMessage(token, activeChannelId, text, ttl);
    setMessagesByChannel((prev) => {
      const list = prev[activeChannelId] || [];
      if (list.some((m) => m.id === message.id)) return prev;
      return {...prev, [activeChannelId]: [...list, message]};
    });
    setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
  };

  const handleUploadFile = async (file: File, caption: string, ttl: SelfDestructSeconds) => {
    if (!token || !activeChannelId) return;
    const {message, channel} = await api.uploadFile(token, activeChannelId, file, caption, ttl);
    setMessagesByChannel((prev) => {
      const list = prev[activeChannelId] || [];
      if (list.some((m) => m.id === message.id)) return prev;
      return {...prev, [activeChannelId]: [...list, message]};
    });
    setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
  };

  const handleDeleteMessage = async (messageId: string) => {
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
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({type: 'typing', channelId: activeChannelId, isTyping}));
  };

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

  if (!authStatus) {
    return (
      <div className="min-h-full bg-canvas flex items-center justify-center p-6">
        <div className="w-full max-w-md text-center space-y-4">
          <div className="flex justify-center">
            <HowlBrandBadge size="lg" />
          </div>
          <h1 className="font-display text-2xl font-semibold text-ink">Howl</h1>
          {bootError ? (
            <>
              <p className="text-sm text-warn-ink">{bootError}</p>
              <div className="text-left">
                <ServerConnector defaultExpanded onServerChanged={loadAuthStatus} />
              </div>
              <button
                type="button"
                onClick={loadAuthStatus}
                className="min-h-[44px] px-5 theme-control bg-accent text-on-accent text-sm font-medium"
              >
                Try Again
              </button>
            </>
          ) : (
            <p className="text-sm text-muted">Connecting to your home network...</p>
          )}
        </div>
      </div>
    );
  }

  if (!token || !currentMember) {
    return (
      <UnlockScreen
        status={authStatus}
        onAuthenticated={handleAuthenticated}
        onServerChanged={loadAuthStatus}
      />
    );
  }

  const renderChannelRow = (ch: Channel) => {
    const partner = getDmPartner(ch);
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
            className={`relative w-10 h-10 rounded-full ${AVATAR_STYLES[partner.tone].bg} ${AVATAR_STYLES[partner.tone].text} flex items-center justify-center text-xs font-semibold shrink-0`}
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

  return (
    <div className="h-full flex flex-col bg-canvas datapad-chassis overflow-hidden">
      <DatapadBezelBar
        wsConnected={wsConnected}
        authenticated={Boolean(token)}
        householdName={householdName}
      />
      <OfflineBanner wsConnected={wsConnected} authenticated={Boolean(token)} />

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
              <div
                className={`w-8 h-8 rounded-full ${AVATAR_STYLES[currentMember.tone].bg} ${AVATAR_STYLES[currentMember.tone].text} flex items-center justify-center text-xs font-semibold shrink-0`}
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

          <div className="flex-1 overflow-y-auto px-3 py-2 space-y-5">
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
                  .map((member) => (
                    <button
                      key={member.id}
                      type="button"
                      onClick={() => handleStartDirectMessage(member.id)}
                      className="w-full min-h-[52px] px-3 py-2 theme-control flex items-center gap-3 text-left hover:bg-subtle transition-colors"
                    >
                      <div
                        className={`relative w-9 h-9 rounded-full ${AVATAR_STYLES[member.tone].bg} ${AVATAR_STYLES[member.tone].text} flex items-center justify-center text-xs font-semibold shrink-0`}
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
                  ))}
                {otherMembers.length === 0 && (
                  <p className="px-2 py-2 text-xs text-muted leading-relaxed">
                    Open Howl on another family phone or Windows 11 PC with your household passcode
                    to start 1-on-1 messages.
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="p-3.5 border-t border-edge space-y-2.5 shrink-0 bg-canvas/50">
            <div className="flex items-center justify-between text-xs text-muted px-1">
              <span className="inline-flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-accent-ink" />
                {network?.lanOnlyMode ? 'LAN-Only Locked' : 'Local Home Server'}
              </span>
              <span className="font-mono-tabular">{formatBytes(storage.totalBytes)}</span>
            </div>
            <div className="flex justify-center">
              <PWAInstallButton
                network={network}
                variant="subtle"
                showGuideWhenPromptUnavailable
                fullWidth
              />
            </div>
          </div>
        </aside>

        {/* Main Active Content Area */}
        <main className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
          {(activeSection === 'chats' || activeSection === 'rooms') && !mobileChatOpen && (
            <div className="lg:hidden flex-1 flex flex-col bg-canvas datapad-grid min-w-0 overflow-hidden">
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
                      variant="compact"
                      showGuideWhenPromptUnavailable
                    />
                  )}
                </div>
              </header>

              <div className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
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
                          .map((member) => (
                            <button
                              key={member.id}
                              type="button"
                              onClick={() => handleStartDirectMessage(member.id)}
                              className="w-full min-h-[60px] px-3 py-2.5 theme-control flex items-center gap-3 text-left hover:bg-subtle"
                            >
                              <div
                                className={`relative w-10 h-10 rounded-full ${AVATAR_STYLES[member.tone].bg} ${AVATAR_STYLES[member.tone].text} flex items-center justify-center text-xs font-semibold shrink-0`}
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
                                    ? 'Online at home · Tap to message'
                                    : 'Start 1-on-1 message'}
                                </p>
                              </div>
                            </button>
                          ))}
                        {otherMembers.length === 0 && (
                          <div className="theme-card bg-surface border border-edge p-4 text-xs text-muted leading-relaxed">
                            Have another family member unlock Howl on their Android phone or Windows
                            11 PC to start private 1-on-1 chats.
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
            <div className={`${mobileChatOpen ? 'flex' : 'hidden lg:flex'} flex-1 min-w-0 h-full`}>
              <div className="flex-1 min-w-0 h-full">
                <ChatView
                  channel={activeChannel}
                  messages={messagesByChannel[activeChannel.id] || []}
                  loading={loadingMessages && !(messagesByChannel[activeChannel.id]?.length > 0)}
                  currentMember={currentMember}
                  members={members}
                  typingNames={activeTypingNames}
                  showInfoPanel={showInfoPanel}
                  onToggleInfoPanel={() => setShowInfoPanel((prev) => !prev)}
                  onBackMobile={() => {
                    setMobileChatOpen(false);
                    setShowInfoPanel(false);
                  }}
                  onSendText={handleSendText}
                  onUploadFile={handleUploadFile}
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
                      const {channel} = await api.updateChannel(token, activeChannel.id, {
                        defaultTtlSeconds: nextTtl,
                      });
                      setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
                    }}
                    onClearRoomMedia={async () => {
                      const res = await api.runCleanup(token, {
                        action: 'clear_room_media',
                        channelId: activeChannel.id,
                      });
                      setStorage(res.storage);
                      await loadChannelMessages(token, activeChannel.id);
                    }}
                    onDeleteRoom={async () => {
                      await api.deleteChannel(token, activeChannel.id);
                      setChannels((prev) => prev.filter((c) => c.id !== activeChannel.id));
                      setActiveChannelId('family-hearth');
                      setShowInfoPanel(false);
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
                    className="w-full max-h-[85vh] rounded-t-3xl overflow-hidden bg-surface border-t border-edge shadow-2xl"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <RoomInfoPanel
                      channel={activeChannel}
                      messages={messagesByChannel[activeChannel.id] || []}
                      onClose={() => setShowInfoPanel(false)}
                      onUpdateDefaultTtl={async (nextTtl) => {
                        const {channel} = await api.updateChannel(token, activeChannel.id, {
                          defaultTtlSeconds: nextTtl,
                        });
                        setChannels((prev) =>
                          prev.map((c) => (c.id === channel.id ? channel : c)),
                        );
                      }}
                      onClearRoomMedia={async () => {
                        const res = await api.runCleanup(token, {
                          action: 'clear_room_media',
                          channelId: activeChannel.id,
                        });
                        setStorage(res.storage);
                        await loadChannelMessages(token, activeChannel.id);
                      }}
                      onDeleteRoom={async () => {
                        await api.deleteChannel(token, activeChannel.id);
                        setChannels((prev) => prev.filter((c) => c.id !== activeChannel.id));
                        setActiveChannelId('family-hearth');
                        setShowInfoPanel(false);
                        setMobileChatOpen(false);
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {activeSection === 'gallery' && (
            <div className="flex-1 min-w-0 h-full">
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

          {activeSection === 'home' && network && (
            <div className="flex-1 min-w-0 h-full">
              <HomeVaultView
                token={token}
                householdName={householdName}
                currentMember={currentMember}
                members={members}
                storage={storage}
                network={network}
                onCleanupComplete={(nextStorage) => {
                  setStorage(nextStorage);
                  if (activeChannelId) {
                    void loadChannelMessages(token, activeChannelId);
                  }
                }}
                onStartDirectMessage={handleStartDirectMessage}
                onLockDevice={handleLockDevice}
              />
            </div>
          )}
        </main>
      </div>

      {!mobileChatOpen && (
        <nav
          aria-label="Primary navigation"
          className="lg:hidden shrink-0 bg-surface-glass backdrop-blur-md border-t border-edge grid grid-cols-4 items-center h-16 pb-safe z-30"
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
