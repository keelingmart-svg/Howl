import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowLeft,
  Bell,
  BellOff,
  Camera,
  Check,
  ChevronDown,
  Download,
  FileText,
  Film,
  Hash,
  Home,
  Info,
  Loader2,
  Mic,
  Paperclip,
  Pencil,
  Phone,
  Pin,
  Reply,
  Search,
  Send,
  SmilePlus,
  Square,
  Timer,
  Trash2,
  UploadCloud,
  Video,
  X,
} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import {AVATAR_STYLES, formatBytes, formatCountdown, formatTimeShort, getInitials} from '../lib/api';
import {
  buildVoiceFilename,
  formatAudioDuration,
  isAudioAttachment,
  pauseAllAudioPlayers,
  pickBestAudioMimeType,
  resamplePeaks,
} from '../lib/audio';
import {downloadAttachmentFile} from '../lib/download';
import {resolveServerUrl} from '../lib/serverEndpoint';
import {QUICK_REACTION_EMOJIS, SELF_DESTRUCT_OPTIONS} from '../shared/types';
import type {
  ActiveCallInfo,
  CallMediaMode,
  Channel,
  ChatMessage,
  Member,
  MessageReplyRef,
  SearchMessageHit,
  SelfDestructSeconds,
  UploadProgressInfo,
} from '../shared/types';
import {CameraModal} from './CameraModal';
import {GalacticGlyphs, getDatapadCopy} from './DatapadChrome';
import {LightboxModal} from './LightboxModal';
import type {LightboxPhoto} from './LightboxModal';
import {VoiceMessagePlayer} from './VoiceMessagePlayer';

interface RecordedVoiceDraft {
  file: File;
  previewUrl: string;
  duration: number;
  peaks: number[];
}

interface ChatViewProps {
  channel: Channel;
  messages: ChatMessage[];
  loading: boolean;
  currentMember: Member;
  members: Member[];
  typingNames: string[];
  isCloudMode?: boolean;
  showInfoPanel: boolean;
  highlightMessageId?: string | null;
  onClearHighlight?: () => void;
  onToggleInfoPanel: () => void;
  onBackMobile?: () => void;
  onSendText: (
    text: string,
    ttl: SelfDestructSeconds,
    replyTo?: MessageReplyRef | null,
  ) => Promise<void>;
  onUploadFile: (
    file: File,
    caption: string,
    ttl: SelfDestructSeconds,
    replyTo?: MessageReplyRef | null,
  ) => Promise<void>;
  onEditMessage: (messageId: string, text: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  onToggleReaction: (messageId: string, emoji: string) => Promise<void>;
  onUpdatePinnedNote: (text: string | null) => Promise<void>;
  onSearchMessages: (query: string, scope: 'room' | 'all') => Promise<SearchMessageHit[]>;
  onJumpToSearchResult: (hit: SearchMessageHit) => void;
  onTypingChange: (isTyping: boolean) => void;
  uploadProgress?: UploadProgressInfo | null;
  activeCall?: ActiveCallInfo | null;
  isInThisCall?: boolean;
  callCooldownActive?: boolean;
  onStartCall?: (mode: CallMediaMode) => void;
  onOpenActiveCall?: () => void;
  muteStatus?: {muted: boolean; until: number | 'forever' | null; label: string};
  onSetChannelMute?: (duration: '1h' | 'forever' | 'unmute') => void;
  onResolveCloudAttachment?: (attachmentId: string) => Promise<string | null>;
}

export const ChatView: React.FC<ChatViewProps> = ({
  channel,
  messages,
  loading,
  currentMember,
  members,
  typingNames,
  isCloudMode = true,
  showInfoPanel,
  highlightMessageId = null,
  onClearHighlight,
  onToggleInfoPanel,
  onBackMobile,
  onSendText,
  onUploadFile,
  onEditMessage,
  onDeleteMessage,
  onToggleReaction,
  onUpdatePinnedNote,
  onSearchMessages,
  onJumpToSearchResult,
  onTypingChange,
  uploadProgress = null,
  activeCall = null,
  isInThisCall = false,
  callCooldownActive = false,
  onStartCall,
  onOpenActiveCall,
  muteStatus,
  onSetChannelMute,
  onResolveCloudAttachment,
}) => {
  const {preset, playCue} = useTheme();
  const copy = getDatapadCopy(preset);
  const maxVoiceSeconds = isCloudMode ? 120 : 300;
  const maxFileBytes = isCloudMode ? 15 * 1024 * 1024 : 500 * 1024 * 1024;
  const maxFileLabel = isCloudMode ? '15 MB' : '500 MB';
  const [text, setText] = useState('');
  const [ttl, setTtl] = useState<SelfDestructSeconds>(channel.defaultTtlSeconds);
  const [showTimerMenu, setShowTimerMenu] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const [voiceState, setVoiceState] = useState<'idle' | 'recording' | 'preview'>('idle');
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [liveLevels, setLiveLevels] = useState<number[]>(() => Array.from({length: 24}, () => 0.18));
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoiceDraft | null>(null);
  const [downloadingIds, setDownloadingIds] = useState<Record<string, 'saving' | 'saved'>>({});
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [showCamera, setShowCamera] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null);
  const [replyingTo, setReplyingTo] = useState<MessageReplyRef | null>(null);
  const [pulsingMessageId, setPulsingMessageId] = useState<string | null>(null);

  // Search bar state
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScope, setSearchScope] = useState<'room' | 'all'>('room');
  const [searchResults, setSearchResults] = useState<SearchMessageHit[]>([]);
  const [searching, setSearching] = useState(false);

  // Pinned note banner & mute popover state
  const [pinnedExpanded, setPinnedExpanded] = useState(false);
  const [editingPinned, setEditingPinned] = useState(false);
  const [pinnedDraft, setPinnedDraft] = useState('');
  const [savingPinned, setSavingPinned] = useState(false);
  const [showMuteMenu, setShowMuteMenu] = useState(false);
  const muteMenuRef = useRef<HTMLDivElement | null>(null);

  const [imeOpen, setImeOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const isNearBottomRef = useRef(true);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const capturedLevelsRef = useRef<number[]>([]);
  const recordStartedAtRef = useRef<number>(0);
  const stopIntentRef = useRef<'preview' | 'send' | 'discard'>('preview');
  const recordedVoiceUrlRef = useRef<string | null>(null);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (behavior === 'smooth') {
      bottomRef.current?.scrollIntoView({behavior: 'smooth', block: 'end'});
    } else {
      container.scrollTop = container.scrollHeight;
    }
  }, []);

  const handleStreamScroll = () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 140;
  };

  const releaseMicHardware = useCallback(() => {
    if (meterRafRef.current) {
      window.cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      micStreamRef.current = null;
    }
  }, []);

  const clearRecordedVoice = useCallback(() => {
    if (recordedVoiceUrlRef.current) {
      URL.revokeObjectURL(recordedVoiceUrlRef.current);
      recordedVoiceUrlRef.current = null;
    }
    setRecordedVoice(null);
    setVoiceState('idle');
    setRecordingSeconds(0);
  }, []);

  const discardVoiceRecording = useCallback(() => {
    stopIntentRef.current = 'discard';
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore stop errors
      }
    }
    releaseMicHardware();
    clearRecordedVoice();
  }, [releaseMicHardware, clearRecordedVoice]);

  useEffect(() => {
    return () => {
      stopIntentRef.current = 'discard';
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore stop errors
        }
      }
      releaseMicHardware();
      if (recordedVoiceUrlRef.current) {
        URL.revokeObjectURL(recordedVoiceUrlRef.current);
        recordedVoiceUrlRef.current = null;
      }
    };
  }, [releaseMicHardware]);

  const jumpToMessageInRoom = useCallback((messageId: string) => {
    const el = document.getElementById(`msg-bubble-${messageId}`);
    if (!el) return;
    el.scrollIntoView({behavior: 'smooth', block: 'center'});
    setPulsingMessageId(messageId);
    window.setTimeout(() => {
      setPulsingMessageId((curr) => (curr === messageId ? null : curr));
    }, 2200);
  }, []);

  useEffect(() => {
    setTtl(channel.defaultTtlSeconds);
    setShowTimerMenu(false);
    setShowMuteMenu(false);
    setConfirmDeleteId(null);
    setSelectedMessageId(null);
    setEditingMessage(null);
    setReplyingTo(null);
    setPinnedExpanded(false);
    setEditingPinned(false);
    setSendError(null);
    discardVoiceRecording();
    isNearBottomRef.current = true;
  }, [channel.id, channel.defaultTtlSeconds, discardVoiceRecording]);

  // Handle cross-room search jump highlight once the destination room loads
  useEffect(() => {
    if (!highlightMessageId || loading) return;
    const found = messages.some((m) => m.id === highlightMessageId);
    if (!found) return;
    const timer = window.setTimeout(() => {
      jumpToMessageInRoom(highlightMessageId);
      onClearHighlight?.();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [highlightMessageId, loading, messages, jumpToMessageInRoom, onClearHighlight]);

  // Debounced message search
  useEffect(() => {
    if (!showSearch) return;
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void onSearchMessages(q, searchScope)
        .then((hits) => {
          if (!cancelled) setSearchResults(hits);
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showSearch, searchQuery, searchScope, onSearchMessages]);

  // Clear editing state if the edited message was deleted or expired
  useEffect(() => {
    if (editingMessage && !messages.some((m) => m.id === editingMessage.id)) {
      setEditingMessage(null);
      setText('');
    }
  }, [messages, editingMessage]);

  const hasExpiring = useMemo(() => messages.some((m) => m.expiresAt !== null), [messages]);
  useEffect(() => {
    if (!hasExpiring) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasExpiring]);

  // Keep stream anchored to latest message when messages arrive or channel changes (skip when jumping to a highlighted hit)
  useEffect(() => {
    if (highlightMessageId) return;
    scrollToBottom(messages.length > 0 ? 'smooth' : 'auto');
  }, [messages.length, channel.id, highlightMessageId, scrollToBottom]);

  // Keep chat anchored to latest messages when keyboard resizes the viewport, without fighting upward scrolling
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    let lastHeight = container.clientHeight;
    const pinIfHeightChanged = () => {
      if (window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      const nextHeight = container.clientHeight;
      if (nextHeight === lastHeight) return;
      lastHeight = nextHeight;
      if (isNearBottomRef.current) {
        window.requestAnimationFrame(() => scrollToBottom('auto'));
      }
    };

    const handleNativeImeChange = (evt: Event) => {
      const detail = (evt as CustomEvent<{visible?: boolean; height?: number}>).detail;
      const visible = Boolean(detail?.visible);
      setImeOpen(visible);
      if (visible) {
        isNearBottomRef.current = true;
        window.requestAnimationFrame(() => {
          if (window.scrollY !== 0) window.scrollTo(0, 0);
          scrollToBottom('auto');
        });
        window.setTimeout(() => {
          if (window.scrollY !== 0) window.scrollTo(0, 0);
          if (isNearBottomRef.current) scrollToBottom('auto');
        }, 120);
      }
    };

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(pinIfHeightChanged) : null;
    resizeObserver?.observe(container);

    const vv = window.visualViewport;
    vv?.addEventListener('resize', pinIfHeightChanged);
    window.addEventListener('resize', pinIfHeightChanged);
    window.addEventListener('howl:ime-change', handleNativeImeChange);

    return () => {
      resizeObserver?.disconnect();
      vv?.removeEventListener('resize', pinIfHeightChanged);
      window.removeEventListener('resize', pinIfHeightChanged);
      window.removeEventListener('howl:ime-change', handleNativeImeChange);
    };
  }, [scrollToBottom]);

  // Auto-grow the bottom composer textarea smoothly up to 4 lines
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  }, [text, editingMessage]);

  useEffect(() => {
    if (!pendingFile || !pendingFile.type.startsWith('image/')) {
      setPendingPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(pendingFile);
    setPendingPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pendingFile]);

  const dmPartner = useMemo(() => {
    if (channel.type !== 'dm') return null;
    const otherId = channel.participantIds.find((id) => id !== currentMember.id);
    return members.find((m) => m.id === otherId) || null;
  }, [channel, currentMember.id, members]);

  const displayTitle = dmPartner ? dmPartner.name : channel.name;

  const lightboxPhotos: LightboxPhoto[] = useMemo(
    () =>
      messages
        .filter((m) => m.attachment?.isImage)
        .map((m) => ({
          messageId: m.id,
          url: resolveServerUrl(m.attachment!.downloadUrl),
          fileName: m.attachment!.originalName,
          sizeBytes: m.attachment!.sizeBytes,
          senderName: m.senderName,
          channelName: displayTitle,
          caption: m.text,
          createdAt: m.createdAt,
        })),
    [messages, displayTitle],
  );

  const startReplyingToMessage = (msg: ChatMessage) => {
    playCue('tap');
    const preview = msg.text.trim()
      ? msg.text.trim().replace(/\s+/g, ' ').slice(0, 120)
      : msg.attachment?.isImage
        ? `Photo · ${msg.attachment.originalName}`
        : msg.attachment
          ? `File · ${msg.attachment.originalName}`
          : 'Message';
    setEditingMessage(null);
    setReplyingTo({
      id: msg.id,
      senderName: msg.senderId === currentMember.id ? currentMember.name : msg.senderName,
      textPreview: preview,
      hasAttachment: Boolean(msg.attachment),
    });
    setSelectedMessageId(null);
    setConfirmDeleteId(null);
    window.requestAnimationFrame(() => composerRef.current?.focus());
  };

  const startEditingMessage = (msg: ChatMessage) => {
    playCue('tap');
    discardVoiceRecording();
    setReplyingTo(null);
    setEditingMessage(msg);
    setText(msg.text);
    setPendingFile(null);
    setShowTimerMenu(false);
    setSelectedMessageId(null);
    setConfirmDeleteId(null);
    setSendError(null);
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
      scrollToBottom('auto');
    });
  };

  const cancelEditing = () => {
    setEditingMessage(null);
    setText('');
    setSendError(null);
    onTypingChange(false);
  };

  const handleTextChange = (val: string) => {
    setText(val);
    if (editingMessage) return;
    onTypingChange(val.trim().length > 0);
    if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
    if (val.trim().length > 0) {
      typingTimeoutRef.current = window.setTimeout(() => onTypingChange(false), 2500);
    }
  };

  const handleComposerFocus = () => {
    setSelectedMessageId(null);
    // Jump once to latest message when tapping into the composer; subsequent manual upward scrolling is preserved
    isNearBottomRef.current = true;
    const snapOnce = () => {
      if (window.scrollY !== 0) window.scrollTo(0, 0);
      if (isNearBottomRef.current) {
        scrollToBottom('auto');
      }
    };
    window.requestAnimationFrame(snapOnce);
    window.setTimeout(snapOnce, 140);
  };

  const sendVoiceFile = useCallback(
    async (file: File, caption: string) => {
      setSending(true);
      onTypingChange(false);
      try {
        await onUploadFile(file, caption, ttl, replyingTo);
        clearRecordedVoice();
        setReplyingTo(null);
        setText('');
        playCue('transmit');
        window.requestAnimationFrame(() => scrollToBottom('smooth'));
      } catch (err) {
        playCue('alert');
        setSendError(err instanceof Error ? err.message : 'Failed to send voice message.');
      } finally {
        setSending(false);
      }
    },
    [onUploadFile, ttl, replyingTo, clearRecordedVoice, onTypingChange, playCue, scrollToBottom],
  );

  const stopVoiceRecording = useCallback((intent: 'preview' | 'send') => {
    stopIntentRef.current = intent;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        releaseMicHardware();
        setVoiceState('idle');
      }
    } else {
      releaseMicHardware();
      setVoiceState('idle');
    }
  }, [releaseMicHardware]);

  const startVoiceRecording = async () => {
    if (sending || voiceState === 'recording') return;
    setSendError(null);
    setEditingMessage(null);
    setPendingFile(null);
    setShowTimerMenu(false);
    clearRecordedVoice();
    pauseAllAudioPlayers();

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setSendError('Microphone recording is not supported on this browser.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setSendError('Voice recording is not supported on this device.');
      return;
    }

    // Trigger native Android runtime RECORD_AUDIO prompt if not granted yet
    try {
      if (window.HowlAndroid?.getMicrophoneStatus?.() !== 'granted') {
        window.HowlAndroid?.requestMicrophonePermission?.();
      }
    } catch {
      // Fall through to standard WebView getUserMedia prompt
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = stream;

      const {mimeType, ext} = pickBestAudioMimeType();
      const recorderOptions: MediaRecorderOptions = {
        audioBitsPerSecond: isCloudMode ? 24000 : 32000,
      };
      if (mimeType) {
        recorderOptions.mimeType = mimeType;
      }

      const recorder = new MediaRecorder(stream, recorderOptions);
      mediaRecorderRef.current = recorder;
      recordChunksRef.current = [];
      capturedLevelsRef.current = [];
      stopIntentRef.current = 'preview';
      recordStartedAtRef.current = Date.now();
      setRecordingSeconds(0);
      setLiveLevels(Array.from({length: 24}, () => 0.16));
      setVoiceState('recording');

      recorder.ondataavailable = (evt) => {
        if (evt.data && evt.data.size > 0) {
          recordChunksRef.current.push(evt.data);
        }
      };

      recorder.onstop = () => {
        const intent = stopIntentRef.current;
        const elapsedSec = Math.max(
          1,
          Math.round((Date.now() - recordStartedAtRef.current) / 1000),
        );
        const chunks = recordChunksRef.current;
        const sampledLevels = capturedLevelsRef.current;
        mediaRecorderRef.current = null;
        releaseMicHardware();

        if (intent === 'discard' || chunks.length === 0) {
          clearRecordedVoice();
          return;
        }

        const resolvedMime =
          recorder.mimeType || mimeType || chunks[0]?.type || 'audio/webm';
        const cleanMime = resolvedMime.split(';')[0] || 'audio/webm';
        const blob = new Blob(chunks, {type: cleanMime});
        if (blob.size < 256) {
          setSendError('Recording was too short. Tap the mic and speak for at least a second.');
          clearRecordedVoice();
          return;
        }

        const fileName = buildVoiceFilename(elapsedSec, ext);
        const voiceFile = new File([blob], fileName, {type: cleanMime});
        const peaks = resamplePeaks(sampledLevels, 32);

        if (intent === 'send') {
          void sendVoiceFile(voiceFile, text.trim());
          return;
        }

        if (recordedVoiceUrlRef.current) {
          URL.revokeObjectURL(recordedVoiceUrlRef.current);
        }
        const previewUrl = URL.createObjectURL(blob);
        recordedVoiceUrlRef.current = previewUrl;
        setRecordedVoice({
          file: voiceFile,
          previewUrl,
          duration: elapsedSec,
          peaks,
        });
        setVoiceState('preview');
      };

      // Live microphone audio level visualization via Web Audio AnalyserNode
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
      if (AudioCtx) {
        try {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          const dataArr = new Uint8Array(analyser.frequencyBinCount);
          let lastSampleTime = 0;

          const tickMeter = (now: number) => {
            if (!mediaRecorderRef.current || mediaRecorderRef.current.state !== 'recording') {
              return;
            }
            if (now - lastSampleTime >= 75) {
              lastSampleTime = now;
              analyser.getByteTimeDomainData(dataArr);
              let sumSq = 0;
              for (let i = 0; i < dataArr.length; i += 1) {
                const centered = (dataArr[i] - 128) / 128;
                sumSq += centered * centered;
              }
              const rms = Math.sqrt(sumSq / dataArr.length);
              const level = Math.max(0.14, Math.min(1, rms * 4.2));
              capturedLevelsRef.current.push(level);
              setLiveLevels((prev) => [...prev.slice(1), level]);
            }
            meterRafRef.current = window.requestAnimationFrame(tickMeter);
          };
          meterRafRef.current = window.requestAnimationFrame(tickMeter);
        } catch {
          // Non-fatal meter failure; recording still succeeds cleanly
        }
      }

      recorder.start(250);

      recordTimerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - recordStartedAtRef.current) / 1000);
        setRecordingSeconds(secs);
        if (secs >= maxVoiceSeconds) {
          stopVoiceRecording('preview');
        }
      }, 250);
    } catch (err) {
      releaseMicHardware();
      setVoiceState('idle');
      const errName = (err as {name?: string})?.name || '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setSendError(
          'Microphone permission was denied. Allow microphone access for Howl in your device settings and try again.',
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setSendError('No microphone was found on this device.');
      } else {
        setSendError('Could not access your microphone. Please try again.');
      }
    }
  };

  const handleDownloadAttachment = async (
    e: React.MouseEvent,
    att: {
      id: string;
      originalName: string;
      mimeType: string;
      downloadUrl: string;
      chunkCount?: number;
    },
  ) => {
    e.stopPropagation();
    if (downloadingIds[att.id] === 'saving') return;
    if (!att.downloadUrl && !(att.chunkCount && onResolveCloudAttachment)) return;
    setSendError(null);
    setDownloadingIds((prev) => ({...prev, [att.id]: 'saving'}));

    let targetUrl = att.downloadUrl;
    if (!targetUrl && att.chunkCount && onResolveCloudAttachment) {
      try {
        const resolved = await onResolveCloudAttachment(att.id);
        if (!resolved) {
          throw new Error('Could not reassemble file from Cloud Sync.');
        }
        targetUrl = resolved;
      } catch (err) {
        playCue('alert');
        setDownloadingIds((prev) => {
          const next = {...prev};
          delete next[att.id];
          return next;
        });
        setSendError(err instanceof Error ? err.message : 'Could not download file.');
        return;
      }
    }

    const res = await downloadAttachmentFile({
      url: targetUrl,
      fileName: att.originalName,
      mimeType: att.mimeType,
    });
    if (res.ok) {
      playCue('tap');
      setDownloadingIds((prev) => ({...prev, [att.id]: 'saved'}));
      window.setTimeout(() => {
        setDownloadingIds((prev) => {
          const next = {...prev};
          delete next[att.id];
          return next;
        });
      }, 2400);
    } else {
      playCue('alert');
      setDownloadingIds((prev) => {
        const next = {...prev};
        delete next[att.id];
        return next;
      });
      setSendError(res.message);
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (sending) return;
    setSendError(null);

    if (voiceState === 'recording') {
      stopVoiceRecording('send');
      return;
    }

    const trimmed = text.trim();

    if (editingMessage) {
      if (!trimmed && !editingMessage.attachment) {
        setSendError('Message text cannot be empty.');
        return;
      }
      if (trimmed === editingMessage.text.trim()) {
        cancelEditing();
        return;
      }
      setSending(true);
      try {
        await onEditMessage(editingMessage.id, trimmed);
        setEditingMessage(null);
        setText('');
        playCue('transmit');
      } catch (err) {
        playCue('alert');
        setSendError(err instanceof Error ? err.message : 'Could not save edited message.');
      } finally {
        setSending(false);
      }
      return;
    }

    if (recordedVoice) {
      await sendVoiceFile(recordedVoice.file, trimmed);
      return;
    }

    if (!trimmed && !pendingFile) return;

    setSending(true);
    onTypingChange(false);
    try {
      if (pendingFile) {
        await onUploadFile(pendingFile, trimmed, ttl, replyingTo);
        setPendingFile(null);
        setReplyingTo(null);
        setText('');
        playCue('transmit');
      } else {
        await onSendText(trimmed, ttl, replyingTo);
        setReplyingTo(null);
        setText('');
        playCue('transmit');
      }
      window.requestAnimationFrame(() => scrollToBottom('smooth'));
    } catch (err) {
      playCue('alert');
      setSendError(err instanceof Error ? err.message : 'Failed to send.');
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      if (editingMessage) {
        e.preventDefault();
        cancelEditing();
        return;
      }
      if (replyingTo) {
        e.preventDefault();
        setReplyingTo(null);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > maxFileBytes) {
        setSendError(
          isCloudMode
            ? 'Files must be 15 MB or smaller in Cloud Sync. Switch to Home Server for files up to 500 MB.'
            : 'Files must be 500 MB or smaller for home transfers.',
        );
      } else {
        setSendError(null);
        setEditingMessage(null);
        setPendingFile(file);
      }
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (file.size > maxFileBytes) {
      setSendError(
        isCloudMode
          ? 'Files must be 15 MB or smaller in Cloud Sync. Switch to Home Server for files up to 500 MB.'
          : 'Files must be 500 MB or smaller for home transfers.',
      );
      return;
    }
    setSendError(null);
    setEditingMessage(null);
    setPendingFile(file);
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleBubblePointerDown = (msg: ChatMessage) => {
    clearLongPress();
    longPressTriggeredRef.current = false;
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      playCue('tap');
      setSelectedMessageId(msg.id);
      setConfirmDeleteId(null);
    }, 420);
  };

  const handleBubbleClick = (e: React.MouseEvent, msg: ChatMessage) => {
    // Ignore clicks on nested interactive elements (images/download links/quote jumps)
    const target = e.target as HTMLElement | null;
    if (target?.closest('a, button')) return;
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    playCue('tap');
    setSelectedMessageId((prev) => (prev === msg.id ? null : msg.id));
    setConfirmDeleteId(null);
  };

  const handleReactClick = async (messageId: string, emoji: string) => {
    playCue('tap');
    setSelectedMessageId(null);
    try {
      await onToggleReaction(messageId, emoji);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Could not update reaction.');
    }
  };

  const handleSavePinnedBanner = async (nextText: string | null) => {
    setSavingPinned(true);
    try {
      await onUpdatePinnedNote(nextText);
      playCue('tap');
      setEditingPinned(false);
      if (!nextText) setPinnedExpanded(false);
    } catch (err) {
      playCue('alert');
      setSendError(err instanceof Error ? err.message : 'Could not update pinned note.');
    } finally {
      setSavingPinned(false);
    }
  };

  const currentTimerOption =
    SELF_DESTRUCT_OPTIONS.find((o) => o.value === ttl) || SELF_DESTRUCT_OPTIONS[0];

  const canSubmit = editingMessage
    ? Boolean(text.trim() || editingMessage.attachment)
    : Boolean(text.trim() || pendingFile || recordedVoice);

  const remainingVoiceSeconds = Math.max(0, maxVoiceSeconds - recordingSeconds);

  return (
    <div
      className="relative flex flex-col flex-1 h-full min-h-0 overflow-hidden bg-canvas datapad-grid min-w-0"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={handleDrop}
    >
      {/* Windows 11 Desktop Drag-and-Drop Overlay */}
      {isDragging && (
        <div className="absolute inset-0 z-40 bg-canvas/92 backdrop-blur-xs border-2 border-dashed border-accent m-3 theme-card datapad-panel datapad-brackets flex flex-col items-center justify-center p-6 text-center pointer-events-none">
          <div className="w-14 h-14 theme-card bg-accent-soft text-accent-ink flex items-center justify-center mb-3">
            <UploadCloud className="w-7 h-7" />
          </div>
          <p className="font-display text-xl font-semibold text-ink">
            Drop photo or file to share in {displayTitle}
          </p>
          <p className="mt-1 text-sm text-muted">
            Up to {maxFileLabel} ·{' '}
            {isCloudMode
              ? 'synced privately to your household'
              : 'stays strictly inside your home network'}
          </p>
        </div>
      )}

      {/* Compact Sticky Top Bar */}
      <header className="shrink-0 h-14 lg:h-16 px-3 sm:px-5 bg-surface-glass backdrop-blur-md border-b border-edge flex items-center justify-between gap-3 z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          {onBackMobile && (
            <button
              type="button"
              onClick={onBackMobile}
              aria-label="Back to conversations"
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-1.5 flex items-center justify-center theme-control text-ink hover:bg-subtle"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}

          {dmPartner ? (
            <div
              className={`relative w-9 h-9 rounded-full ${(AVATAR_STYLES[dmPartner.tone] || AVATAR_STYLES.pine).bg} ${(AVATAR_STYLES[dmPartner.tone] || AVATAR_STYLES.pine).text} flex items-center justify-center text-xs font-semibold shrink-0`}
            >
              {getInitials(dmPartner.name)}
              {dmPartner.online && (
                <span
                  title="Online on home Wi-Fi"
                  className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-accent border-2 border-surface"
                />
              )}
            </div>
          ) : (
            <div className="w-9 h-9 theme-control bg-accent-soft text-accent-ink flex items-center justify-center shrink-0">
              {channel.type === 'group' ? (
                <Home className="w-4 h-4" />
              ) : (
                <Hash className="w-4 h-4" />
              )}
            </div>
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-base font-semibold text-ink truncate leading-tight">
                {displayTitle}
              </h2>
              <GalacticGlyphs
                text={displayTitle}
                size="xs"
                maxChars={10}
                className="hidden sm:inline-flex"
              />
            </div>
            <p className="text-xs text-muted truncate flex items-center gap-1.5">
              {dmPartner ? (
                <span>{dmPartner.online ? 'Online at home' : 'Away from Howl'}</span>
              ) : (
                <span>
                  {members.length} family {members.length === 1 ? 'member' : 'members'}
                </span>
              )}
              {muteStatus?.muted && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-muted font-medium">
                    <BellOff className="w-3 h-3 shrink-0" />
                    <span>{muteStatus.label || 'Muted'}</span>
                  </span>
                </>
              )}
              {channel.defaultTtlSeconds > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-warn-ink font-medium">
                    {preset === 'datapad' ? 'Purge' : 'Auto-delete'}{' '}
                    {SELF_DESTRUCT_OPTIONS.find((o) => o.value === channel.defaultTtlSeconds)
                      ?.shortLabel}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onStartCall && (
            <>
              <button
                type="button"
                disabled={callCooldownActive && !isInThisCall}
                onClick={() => {
                  playCue('tap');
                  if (isInThisCall && onOpenActiveCall) {
                    onOpenActiveCall();
                  } else {
                    onStartCall('audio');
                  }
                }}
                aria-label="Start voice call"
                title={callCooldownActive && !isInThisCall ? 'Finishing previous call…' : 'Voice call'}
                className={`min-h-[44px] min-w-[44px] theme-control flex items-center justify-center transition-colors shrink-0 disabled:opacity-45 disabled:cursor-not-allowed ${
                  activeCall
                    ? 'bg-accent-soft text-accent-ink'
                    : 'text-muted hover:bg-subtle hover:text-accent-ink'
                }`}
              >
                <Phone className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={callCooldownActive && !isInThisCall}
                onClick={() => {
                  playCue('tap');
                  if (isInThisCall && onOpenActiveCall) {
                    onOpenActiveCall();
                  } else {
                    onStartCall('video');
                  }
                }}
                aria-label="Start video call"
                title={callCooldownActive && !isInThisCall ? 'Finishing previous call…' : 'Video call'}
                className={`min-h-[44px] min-w-[44px] theme-control flex items-center justify-center transition-colors shrink-0 disabled:opacity-45 disabled:cursor-not-allowed ${
                  activeCall
                    ? 'bg-accent-soft text-accent-ink'
                    : 'text-muted hover:bg-subtle hover:text-accent-ink'
                }`}
              >
                <Video className="w-4 h-4" />
              </button>
            </>
          )}

          {onSetChannelMute && (
            <div ref={muteMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  playCue('tap');
                  setShowMuteMenu((prev) => !prev);
                }}
                aria-label={muteStatus?.muted ? 'Chat notifications muted' : 'Mute chat notifications'}
                aria-expanded={showMuteMenu}
                title={muteStatus?.muted ? muteStatus.label || 'Muted' : 'Mute notifications'}
                className={`min-h-[44px] min-w-[44px] theme-control flex items-center justify-center transition-colors shrink-0 ${
                  muteStatus?.muted
                    ? 'bg-accent-soft text-accent-ink'
                    : showMuteMenu
                      ? 'bg-subtle text-ink'
                      : 'text-muted hover:bg-subtle hover:text-ink'
                }`}
              >
                {muteStatus?.muted ? (
                  <BellOff className="w-4 h-4" />
                ) : (
                  <Bell className="w-4 h-4" />
                )}
              </button>

              {showMuteMenu && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setShowMuteMenu(false)}
                    aria-hidden="true"
                  />
                  <div
                    role="menu"
                    className="absolute right-0 mt-1.5 w-52 z-50 theme-card bg-surface border border-edge shadow-xl p-1.5 space-y-0.5"
                  >
                    <p className="px-2.5 py-1.5 text-[11px] font-medium text-muted border-b border-edge/70">
                      {muteStatus?.muted
                        ? muteStatus.label || 'Chat alerts muted'
                        : 'Chat message alerts'}
                    </p>
                    {muteStatus?.muted && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          playCue('tap');
                          onSetChannelMute('unmute');
                          setShowMuteMenu(false);
                        }}
                        className="w-full min-h-[40px] px-2.5 theme-control text-left text-xs font-semibold text-accent-ink bg-accent-soft/60 hover:bg-accent-soft flex items-center gap-2 transition-colors"
                      >
                        <Bell className="w-3.5 h-3.5 shrink-0" />
                        <span>Unmute alerts</span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        playCue('tap');
                        onSetChannelMute('1h');
                        setShowMuteMenu(false);
                      }}
                      className="w-full min-h-[40px] px-2.5 theme-control text-left text-xs font-medium text-ink hover:bg-subtle flex items-center gap-2 transition-colors"
                    >
                      <BellOff className="w-3.5 h-3.5 text-muted shrink-0" />
                      <span>Mute for 1 hour</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        playCue('tap');
                        onSetChannelMute('forever');
                        setShowMuteMenu(false);
                      }}
                      className="w-full min-h-[40px] px-2.5 theme-control text-left text-xs font-medium text-ink hover:bg-subtle flex items-center gap-2 transition-colors"
                    >
                      <BellOff className="w-3.5 h-3.5 text-muted shrink-0" />
                      <span>Mute until unmuted</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              playCue('tap');
              setShowSearch((prev) => {
                const next = !prev;
                if (!next) {
                  setSearchQuery('');
                  setSearchResults([]);
                }
                return next;
              });
            }}
            aria-label={showSearch ? 'Close search' : 'Search messages'}
            title="Search messages"
            className={`min-h-[44px] min-w-[44px] theme-control flex items-center justify-center transition-colors shrink-0 ${
              showSearch
                ? 'bg-accent-soft text-accent-ink'
                : 'text-muted hover:bg-subtle hover:text-ink'
            }`}
          >
            <Search className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              playCue('tap');
              onToggleInfoPanel();
            }}
            aria-label={showInfoPanel ? 'Hide room details' : 'Show room details'}
            className={`min-h-[44px] min-w-[44px] px-3 theme-control flex items-center justify-center gap-1.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
              showInfoPanel
                ? 'bg-accent-soft text-accent-ink'
                : 'text-muted hover:bg-subtle hover:text-ink'
            }`}
          >
            <Info className="w-4 h-4" />
            <span className="hidden sm:inline">{copy.details}</span>
          </button>
        </div>
      </header>

      {/* Active Call Strip in Current Channel */}
      {activeCall && activeCall.participants.length > 0 && onStartCall && (
        <div className="shrink-0 bg-accent-soft border-b border-accent/30 px-3 sm:px-5 py-2 flex items-center justify-between gap-2 z-20">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-accent animate-pulse shrink-0" />
            <p className="text-xs sm:text-sm font-semibold text-accent-ink truncate">
              {isInThisCall
                ? `In call · ${activeCall.participants.length} joined`
                : `${activeCall.mode === 'video' ? 'Video' : 'Voice'} call in progress · ${activeCall.participants.length} joined`}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isInThisCall && onOpenActiveCall ? (
              <button
                type="button"
                onClick={() => {
                  playCue('tap');
                  onOpenActiveCall();
                }}
                className="min-h-[36px] px-3 theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover transition-colors"
              >
                Return to Call
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={callCooldownActive}
                  onClick={() => {
                    playCue('tap');
                    onStartCall('audio');
                  }}
                  className="min-h-[36px] px-3 theme-control bg-surface border border-edge text-ink text-xs font-semibold hover:bg-subtle inline-flex items-center gap-1.5 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Phone className="w-3.5 h-3.5 text-accent-ink" />
                  <span>Join Voice</span>
                </button>
                <button
                  type="button"
                  disabled={callCooldownActive}
                  onClick={() => {
                    playCue('tap');
                    onStartCall('video');
                  }}
                  className="min-h-[36px] px-3 theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover inline-flex items-center gap-1.5 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Video className="w-3.5 h-3.5" />
                  <span>Join Video</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Collapsible Message Search Bar */}
      {showSearch && (
        <div className="shrink-0 bg-surface border-b border-edge px-3 sm:px-5 py-2.5 space-y-2 z-20">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  searchScope === 'room'
                    ? `Search in ${displayTitle}...`
                    : 'Search across all rooms...'
                }
                className="w-full min-h-[40px] pl-8 pr-8 theme-control bg-canvas border border-edge text-sm text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchResults([]);
                  }}
                  aria-label="Clear search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 text-muted hover:text-ink"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center p-0.5 theme-control bg-subtle border border-edge shrink-0">
              <button
                type="button"
                onClick={() => setSearchScope('room')}
                className={`min-h-[34px] px-2.5 theme-control text-xs font-medium transition-colors ${
                  searchScope === 'room'
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                Room
              </button>
              <button
                type="button"
                onClick={() => setSearchScope('all')}
                className={`min-h-[34px] px-2.5 theme-control text-xs font-medium transition-colors ${
                  searchScope === 'all'
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                All
              </button>
            </div>
          </div>

          {searchQuery.trim() && (
            <div className="max-h-52 overflow-y-auto divide-y divide-edge theme-control bg-canvas border border-edge">
              {searching ? (
                <p className="px-3 py-2.5 text-xs text-muted">Searching…</p>
              ) : searchResults.length === 0 ? (
                <p className="px-3 py-2.5 text-xs text-muted">
                  No messages matched &ldquo;{searchQuery.trim()}&rdquo;.
                </p>
              ) : (
                searchResults.map((hit) => (
                  <button
                    key={`${hit.channelId}-${hit.messageId}`}
                    type="button"
                    onClick={() => {
                      playCue('tap');
                      setShowSearch(false);
                      if (hit.channelId === channel.id) {
                        jumpToMessageInRoom(hit.messageId);
                      } else {
                        onJumpToSearchResult(hit);
                      }
                    }}
                    className="w-full px-3 py-2 text-left hover:bg-subtle transition-colors flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink truncate">
                        {hit.senderName}
                        {searchScope === 'all' && (
                          <span className="font-normal text-muted"> · {hit.channelName}</span>
                        )}
                      </p>
                      <p className="text-xs text-muted truncate mt-0.5">
                        {hit.text || hit.attachmentName || 'Attachment'}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono-tabular text-muted shrink-0">
                      {formatTimeShort(hit.createdAt)}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Compact Collapsible Pinned Family Note Strip */}
      {!showSearch && channel.pinnedNote?.text && (
        <div className="shrink-0 bg-subtle/80 border-b border-edge px-3 sm:px-5 py-2 z-10">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                playCue('tap');
                setPinnedExpanded((prev) => !prev);
                setEditingPinned(false);
              }}
              className="flex-1 min-w-0 flex items-center gap-2 text-left"
            >
              <Pin className="w-3.5 h-3.5 text-accent-ink shrink-0" />
              <span className="text-xs text-ink font-medium truncate">
                {channel.pinnedNote.text}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-muted shrink-0 transition-transform ${
                  pinnedExpanded ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>

          {pinnedExpanded && (
            <div className="mt-2 pt-2 border-t border-edge space-y-2">
              {editingPinned ? (
                <div className="space-y-2">
                  <textarea
                    rows={2}
                    maxLength={600}
                    value={pinnedDraft}
                    onChange={(e) => setPinnedDraft(e.target.value)}
                    className="w-full px-2.5 py-1.5 theme-control bg-canvas border border-edge text-xs text-ink focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent resize-none"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={savingPinned}
                      onClick={() => void handleSavePinnedBanner(pinnedDraft.trim() || null)}
                      className="min-h-[34px] px-3 theme-control bg-accent text-on-accent text-xs font-semibold"
                    >
                      {savingPinned ? 'Saving…' : 'Save'}
                    </button>
                    <button
                      type="button"
                      disabled={savingPinned}
                      onClick={() => void handleSavePinnedBanner(null)}
                      className="min-h-[34px] px-3 theme-control bg-warn-soft text-warn-ink text-xs font-medium"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      disabled={savingPinned}
                      onClick={() => setEditingPinned(false)}
                      className="min-h-[34px] px-2.5 theme-control bg-surface border border-edge text-xs text-ink"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-xs text-ink whitespace-pre-wrap break-words leading-relaxed">
                    {channel.pinnedNote.text}
                  </p>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                    <span>Pinned by {channel.pinnedNote.updatedBy}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setPinnedDraft(channel.pinnedNote?.text || '');
                        setEditingPinned(true);
                      }}
                      className="text-accent-ink font-medium hover:underline"
                    >
                      Edit Note
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Scrollable Message Stream */}
      <div
        ref={scrollContainerRef}
        onScroll={handleStreamScroll}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            setSelectedMessageId(null);
            setConfirmDeleteId(null);
          }
        }}
        className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-3.5 sm:px-6 py-4 space-y-3.5"
      >
        {loading ? (
          <div className="py-12 text-center text-sm text-muted">Loading conversation...</div>
        ) : messages.length === 0 ? (
          <div className="max-w-sm mx-auto my-8 text-center theme-card datapad-panel datapad-brackets p-6">
            <div className="w-12 h-12 theme-card bg-subtle text-accent-ink flex items-center justify-center mx-auto mb-3 border border-edge">
              {channel.type === 'group' ? (
                <Home className="w-6 h-6" />
              ) : (
                <Hash className="w-6 h-6" />
              )}
            </div>
            <h3 className="font-display text-2xl font-semibold text-ink">
              Welcome to {displayTitle}
            </h3>
            <p className="mt-1.5 text-sm text-muted leading-relaxed">
              {channel.description ||
                'Messages, camera snapshots, and files sent here stay privately on your home network.'}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => void startVoiceRecording()}
                className="min-h-[44px] px-4 theme-control bg-surface border border-edge text-sm font-medium text-ink hover:bg-subtle inline-flex items-center gap-2"
              >
                <Mic className="w-4 h-4 text-accent-ink" />
                <span>Voice Note</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  playCue('tap');
                  setShowCamera(true);
                }}
                className="min-h-[44px] px-4 theme-control bg-surface border border-edge text-sm font-medium text-ink hover:bg-subtle inline-flex items-center gap-2"
              >
                <Camera className="w-4 h-4 text-accent-ink" />
                <span>{copy.takePhoto}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  playCue('tap');
                  fileInputRef.current?.click();
                }}
                className="min-h-[44px] px-4 theme-control bg-surface border border-edge text-sm font-medium text-ink hover:bg-subtle inline-flex items-center gap-2"
              >
                <Paperclip className="w-4 h-4 text-accent-ink" />
                <span>{copy.sendFile}</span>
              </button>
            </div>
          </div>
        ) : (
          messages.map((msg, index) => {
            const isMine = msg.senderId === currentMember.id;
            const prev = messages[index - 1];
            const showSender =
              !prev ||
              prev.senderId !== msg.senderId ||
              msg.createdAt - prev.createdAt > 5 * 60 * 1000;

            const photoIdx = msg.attachment?.isImage
              ? lightboxPhotos.findIndex((p) => p.messageId === msg.id)
              : -1;
            const isSelected = selectedMessageId === msg.id;
            const isBeingEdited = editingMessage?.id === msg.id;
            const isPulsing = pulsingMessageId === msg.id;
            const reactionEntries = Object.entries(msg.reactions || {}).filter(
              ([, uids]) => Array.isArray(uids) && uids.length > 0,
            );

            return (
              <div
                key={msg.id}
                id={`msg-bubble-${msg.id}`}
                className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
              >
                {showSender && (
                  <div
                    className={`flex items-center gap-2 mb-1 text-xs text-muted ${
                      isMine ? 'flex-row-reverse' : 'flex-row'
                    }`}
                  >
                    <span className="font-medium text-ink">
                      {isMine ? 'You' : msg.senderName}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{formatTimeShort(msg.createdAt)}</span>
                  </div>
                )}

                <div
                  className={`group flex items-end gap-2 max-w-[88%] sm:max-w-[74%] lg:max-w-[66%] ${
                    isMine ? 'flex-row-reverse' : 'flex-row'
                  }`}
                >
                  {!isMine && (
                    <div
                      className={`w-7 h-7 rounded-full ${(AVATAR_STYLES[msg.senderTone] || AVATAR_STYLES.pine).bg} ${(AVATAR_STYLES[msg.senderTone] || AVATAR_STYLES.pine).text} flex items-center justify-center text-[10px] font-semibold shrink-0 ${
                        showSender ? 'opacity-100' : 'opacity-0'
                      }`}
                    >
                      {getInitials(msg.senderName)}
                    </div>
                  )}

                  <div
                    onPointerDown={() => handleBubblePointerDown(msg)}
                    onPointerUp={clearLongPress}
                    onPointerCancel={clearLongPress}
                    onPointerMove={clearLongPress}
                    onClick={(e) => handleBubbleClick(e, msg)}
                    title="Tap or hold to reply, react, or edit"
                    className={`theme-bubble px-3.5 py-2.5 transition-all select-text cursor-pointer ${
                      isMine
                        ? 'bg-bubble-out text-on-bubble-out rounded-br-sm'
                        : 'bg-bubble-in text-ink border border-edge rounded-bl-sm'
                    } ${
                      isBeingEdited || isPulsing
                        ? 'ring-2 ring-accent ring-offset-2 ring-offset-canvas'
                        : ''
                    }`}
                  >
                    {/* Quoted Reply Reference */}
                    {msg.replyTo && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          playCue('tap');
                          jumpToMessageInRoom(msg.replyTo!.id);
                        }}
                        className={`w-full text-left mb-2 pl-2.5 pr-2 py-1 border-l-2 rounded-r-sm transition-opacity hover:opacity-100 ${
                          isMine
                            ? 'border-on-bubble-out/65 bg-black/15 text-on-bubble-out/90'
                            : 'border-accent bg-subtle/80 text-ink'
                        }`}
                      >
                        <p className="text-[11px] font-semibold truncate">
                          {msg.replyTo.senderName}
                        </p>
                        <p className="text-[11px] opacity-80 truncate">
                          {msg.replyTo.textPreview || (msg.replyTo.hasAttachment ? 'Attachment' : 'Message')}
                        </p>
                      </button>
                    )}

                    {/* Image Attachment */}
                    {msg.attachment?.isImage && (
                      msg.attachment.downloadUrl ? (
                        <button
                          type="button"
                          onClick={() => photoIdx >= 0 && setLightboxIndex(photoIdx)}
                          className="block mb-2 overflow-hidden theme-control bg-black/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <img
                            src={resolveServerUrl(msg.attachment.downloadUrl)}
                            alt={msg.text || msg.attachment.originalName}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            className="max-h-72 max-w-full theme-control object-cover hover:opacity-95 transition-opacity"
                          />
                        </button>
                      ) : (
                        <div className="mb-2 h-36 w-52 theme-control bg-black/15 flex items-center justify-center text-xs opacity-75">
                          Loading photo...
                        </div>
                      )
                    )}

                    {/* Voice / Audio Message Attachment */}
                    {msg.attachment &&
                      !msg.attachment.isImage &&
                      isAudioAttachment(msg.attachment.mimeType, msg.attachment.originalName) && (
                        <div className={msg.text ? 'mb-2' : ''}>
                          <VoiceMessagePlayer
                            id={`msg-${msg.attachment.id}`}
                            src={
                              msg.attachment.downloadUrl
                                ? resolveServerUrl(msg.attachment.downloadUrl)
                                : ''
                            }
                            downloadHref={msg.attachment.downloadUrl}
                            fileName={msg.attachment.originalName}
                            mimeType={msg.attachment.mimeType}
                            isMine={isMine}
                            showDownload
                          />
                        </div>
                      )}

                    {/* Non-Image, Non-Audio File Attachment */}
                    {msg.attachment &&
                      !msg.attachment.isImage &&
                      !isAudioAttachment(msg.attachment.mimeType, msg.attachment.originalName) && (
                        <div
                          className={`mb-2 theme-control p-3 flex items-center gap-3 ${
                            isMine
                              ? 'bg-white/12 text-on-bubble-out'
                              : 'bg-surface border border-edge text-ink'
                          }`}
                        >
                          <div
                            className={`w-10 h-10 theme-control flex items-center justify-center shrink-0 ${
                              isMine
                                ? 'bg-white/15 text-on-bubble-out'
                                : 'bg-accent-soft text-accent-ink'
                            }`}
                          >
                            {msg.attachment.mimeType.startsWith('video/') ? (
                              <Film className="w-5 h-5" />
                            ) : (
                              <FileText className="w-5 h-5" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium truncate">
                              {msg.attachment.originalName}
                            </p>
                            <p
                              className={`text-xs font-mono-tabular ${
                                isMine ? 'opacity-80' : 'text-muted'
                              }`}
                            >
                              {formatBytes(msg.attachment.sizeBytes)}
                              {downloadingIds[msg.attachment.id] === 'saved' ? ' · Saved' : ''}
                            </p>
                          </div>
                          {msg.attachment.downloadUrl ||
                          (msg.attachment.chunkCount && onResolveCloudAttachment) ? (
                            <button
                              type="button"
                              disabled={downloadingIds[msg.attachment.id] === 'saving'}
                              onClick={(e) => void handleDownloadAttachment(e, msg.attachment!)}
                              aria-label={`Download ${msg.attachment.originalName}`}
                              title={
                                downloadingIds[msg.attachment.id] === 'saved'
                                  ? 'Saved to Downloads'
                                  : `Save ${msg.attachment.originalName}`
                              }
                              className={`min-h-[44px] min-w-[44px] theme-control flex items-center justify-center shrink-0 transition-colors disabled:opacity-60 ${
                                isMine
                                  ? 'bg-white/15 hover:bg-white/25 text-on-bubble-out'
                                  : 'bg-subtle hover:bg-edge text-ink'
                              }`}
                            >
                              {downloadingIds[msg.attachment.id] === 'saving' ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : downloadingIds[msg.attachment.id] === 'saved' ? (
                                <Check className="w-4 h-4" />
                              ) : (
                                <Download className="w-4 h-4" />
                              )}
                            </button>
                          ) : (
                            <span className="text-[11px] opacity-70 shrink-0">Loading...</span>
                          )}
                        </div>
                      )}

                    {/* Text Body */}
                    {msg.text && (
                      <p className="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                        {msg.text}
                      </p>
                    )}

                    {/* Edited indicator & Self-Destruct Live Countdown */}
                    {(msg.editedAt || msg.expiresAt !== null) && (
                      <div className="mt-1.5 flex items-center flex-wrap gap-2 text-[11px] font-mono-tabular">
                        {msg.editedAt && (
                          <span className={isMine ? 'opacity-75' : 'text-muted'}>edited</span>
                        )}
                        {msg.expiresAt !== null && (
                          <span
                            className={`inline-flex items-center gap-1 ${
                              isMine ? 'text-[#F6D6A8]' : 'text-warn-ink'
                            }`}
                          >
                            <Timer className="w-3 h-3 shrink-0" />
                            <span>Vanishes in {formatCountdown(msg.expiresAt, nowTick)}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Desktop Hover Quick Actions */}
                  <div
                    className={`hidden sm:flex items-center gap-0.5 shrink-0 transition-opacity ${
                      isSelected || confirmDeleteId === msg.id
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                    }`}
                  >
                    {confirmDeleteId === msg.id ? (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            await onDeleteMessage(msg.id);
                            playCue('alert');
                            setConfirmDeleteId(null);
                            setSelectedMessageId(null);
                          }}
                          className="min-h-[36px] px-2.5 theme-control bg-danger text-white text-xs font-medium hover:opacity-90"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[36px] px-2.5 theme-control bg-subtle text-muted text-xs font-medium hover:text-ink"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => startReplyingToMessage(msg)}
                          aria-label="Reply to message"
                          title="Reply"
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-accent-ink transition-colors"
                        >
                          <Reply className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            playCue('tap');
                            setSelectedMessageId((prev) => (prev === msg.id ? null : msg.id));
                          }}
                          aria-label="Add reaction"
                          title="React"
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-accent-ink transition-colors"
                        >
                          <SmilePlus className="w-3.5 h-3.5" />
                        </button>
                        {isMine && (
                          <button
                            type="button"
                            onClick={() => startEditingMessage(msg)}
                            aria-label="Edit message"
                            title="Edit message"
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-accent-ink transition-colors"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(msg.id)}
                          aria-label="Delete message"
                          title="Delete message"
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-danger-ink transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Active Reaction Counts Row */}
                {reactionEntries.length > 0 && (
                  <div
                    className={`mt-1 flex items-center flex-wrap gap-1 ${
                      isMine ? 'justify-end' : 'pl-9 justify-start'
                    }`}
                  >
                    {reactionEntries.map(([emoji, uids]) => {
                      const reactedByMe = uids.includes(currentMember.id);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => void handleReactClick(msg.id, emoji)}
                          className={`min-h-[28px] px-2 theme-control border text-xs inline-flex items-center gap-1 transition-colors ${
                            reactedByMe
                              ? 'bg-accent-soft border-accent/45 text-accent-ink font-semibold'
                              : 'bg-surface border-edge text-ink hover:bg-subtle'
                          }`}
                        >
                          <span>{emoji}</span>
                          <span className="font-mono-tabular text-[11px]">{uids.length}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Inline Quick Reactions & Action Bar (shown when a message is tapped/selected) */}
                {isSelected && (
                  <div
                    className={`mt-1.5 flex flex-col gap-1.5 ${
                      isMine ? 'items-end' : 'pl-9 items-start'
                    }`}
                  >
                    {/* 6-Emoji Quick Reaction Bar */}
                    <div className="flex items-center gap-1 p-1 theme-control bg-surface border border-edge shadow-sm">
                      {QUICK_REACTION_EMOJIS.map((emoji) => {
                        const reacted = (msg.reactions?.[emoji] || []).includes(currentMember.id);
                        return (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => void handleReactClick(msg.id, emoji)}
                            aria-label={`React with ${emoji}`}
                            className={`min-h-[38px] min-w-[38px] theme-control text-base flex items-center justify-center transition-transform active:scale-90 ${
                              reacted ? 'bg-accent-soft' : 'hover:bg-subtle'
                            }`}
                          >
                            {emoji}
                          </button>
                        );
                      })}
                    </div>

                    {/* Touch / Mobile Action Buttons */}
                    <div className="sm:hidden flex items-center flex-wrap gap-1.5">
                      {confirmDeleteId === msg.id ? (
                        <>
                          <button
                            type="button"
                            onClick={async () => {
                              await onDeleteMessage(msg.id);
                              playCue('alert');
                              setConfirmDeleteId(null);
                              setSelectedMessageId(null);
                            }}
                            className="min-h-[40px] px-3.5 theme-control bg-danger text-white text-xs font-semibold"
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[40px] px-3 theme-control bg-surface border border-edge text-xs font-medium text-ink"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => startReplyingToMessage(msg)}
                            className="min-h-[40px] px-3.5 theme-control bg-surface border border-edge text-xs font-medium text-ink hover:bg-subtle inline-flex items-center gap-1.5"
                          >
                            <Reply className="w-3.5 h-3.5 text-accent-ink" />
                            <span>Reply</span>
                          </button>
                          {isMine && (
                            <button
                              type="button"
                              onClick={() => startEditingMessage(msg)}
                              className="min-h-[40px] px-3.5 theme-control bg-surface border border-edge text-xs font-medium text-ink hover:bg-subtle inline-flex items-center gap-1.5"
                            >
                              <Pencil className="w-3.5 h-3.5 text-accent-ink" />
                              <span>Edit</span>
                            </button>
                          )}
                          {(isMine || !isCloudMode) && (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(msg.id)}
                              className="min-h-[40px] px-3.5 theme-control bg-surface border border-edge text-xs font-medium text-danger-ink hover:bg-warn-soft inline-flex items-center gap-1.5"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setSelectedMessageId(null)}
                            aria-label="Close message actions"
                            className="min-h-[40px] min-w-[40px] theme-control bg-subtle text-muted flex items-center justify-center"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}

        {typingNames.length > 0 && (
          <p className="text-xs text-muted pl-9">
            {typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing...
          </p>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Bottom Composer Area (Send + Edit Mode) */}
      <div
        className={`shrink-0 bg-surface border-t border-edge px-3 sm:px-5 ${
          imeOpen ? 'py-2' : 'py-2.5 sm:py-3 pb-safe'
        }`}
      >
        {sendError && (
          <div className="mb-2 flex items-center justify-between gap-2 theme-control bg-warn-soft border border-warn-edge px-3 py-2 text-xs text-warn-ink">
            <span>{sendError}</span>
            <button
              type="button"
              onClick={() => setSendError(null)}
              aria-label="Dismiss error"
              className="p-1 hover:opacity-75"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Active File Upload Progress Bar */}
        {uploadProgress && (
          <div className="mb-2 theme-control bg-subtle border border-edge px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-ink truncate">
                {uploadProgress.phase === 'finalizing' ? 'Finalizing' : 'Uploading'}{' '}
                {uploadProgress.fileName}
              </span>
              <span className="font-mono-tabular text-muted shrink-0">
                {uploadProgress.percent}% · {formatBytes(uploadProgress.loadedBytes)} /{' '}
                {formatBytes(uploadProgress.totalBytes)}
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-edge overflow-hidden">
              <div
                className="h-full bg-accent transition-all duration-150"
                style={{width: `${Math.max(4, Math.min(100, uploadProgress.percent))}%`}}
              />
            </div>
          </div>
        )}

        {/* Bottom Edit Mode Banner */}
        {editingMessage && (
          <div className="mb-2 flex items-center justify-between gap-2 theme-control bg-accent-soft border border-accent/35 px-3 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <Pencil className="w-3.5 h-3.5 text-accent-ink shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-accent-ink leading-tight">
                  Editing message
                </p>
                <p className="text-xs text-muted truncate">
                  {editingMessage.text || editingMessage.attachment?.originalName || 'Attachment caption'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={cancelEditing}
              aria-label="Cancel editing"
              className="min-h-[36px] min-w-[36px] theme-control flex items-center justify-center text-muted hover:bg-surface hover:text-ink shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Bottom Quoted Reply Banner */}
        {replyingTo && !editingMessage && (
          <div className="mb-2 flex items-center justify-between gap-2 theme-control bg-subtle border-l-2 border-l-accent border border-edge px-3 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <Reply className="w-3.5 h-3.5 text-accent-ink shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-accent-ink leading-tight truncate">
                  Replying to {replyingTo.senderName}
                </p>
                <p className="text-xs text-muted truncate">
                  {replyingTo.textPreview || (replyingTo.hasAttachment ? 'Attachment' : 'Message')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReplyingTo(null)}
              aria-label="Cancel reply"
              className="min-h-[36px] min-w-[36px] theme-control flex items-center justify-center text-muted hover:bg-surface hover:text-ink shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {voiceState === 'preview' && recordedVoice && !editingMessage && (
          <div className="mb-2 theme-control bg-subtle border border-edge px-3 py-2 flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <VoiceMessagePlayer
                id="composer-voice-preview"
                src={recordedVoice.previewUrl}
                fileName={recordedVoice.file.name}
                mimeType={recordedVoice.file.type}
                initialDuration={recordedVoice.duration}
                initialPeaks={recordedVoice.peaks}
                compact
              />
            </div>
            <button
              type="button"
              onClick={() => void startVoiceRecording()}
              aria-label="Re-record voice message"
              title="Re-record"
              className="min-h-[44px] min-w-[44px] theme-control bg-surface border border-edge text-muted hover:text-accent-ink flex items-center justify-center shrink-0 transition-colors"
            >
              <Mic className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                playCue('tap');
                clearRecordedVoice();
              }}
              aria-label="Discard voice message"
              title="Discard voice note"
              className="min-h-[44px] min-w-[44px] theme-control bg-surface border border-edge text-muted hover:text-danger-ink flex items-center justify-center shrink-0 transition-colors"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        )}

        {pendingFile && !editingMessage && !recordedVoice && (
          <div className="mb-2 flex items-center justify-between gap-3 theme-control bg-subtle border border-edge px-3 py-2">
            <div className="flex items-center gap-2.5 min-w-0">
              {pendingPreviewUrl ? (
                <img
                  src={pendingPreviewUrl}
                  alt="Selected photo"
                  className="w-11 h-11 theme-control object-cover shrink-0 border border-edge"
                />
              ) : (
                <div className="w-10 h-10 theme-control bg-surface text-accent-ink flex items-center justify-center shrink-0">
                  <FileText className="w-5 h-5" />
                </div>
              )}
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink truncate">{pendingFile.name}</p>
                <p className="text-xs text-muted font-mono-tabular">
                  {formatBytes(pendingFile.size)}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPendingFile(null)}
              aria-label="Remove attachment"
              className="min-h-[40px] min-w-[40px] theme-control flex items-center justify-center text-muted hover:bg-surface hover:text-ink"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {showTimerMenu && !editingMessage && (
          <div className="mb-2 theme-control datapad-brackets bg-warn-soft border border-warn-edge p-2.5">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-medium text-warn-ink inline-flex items-center gap-1.5">
                <Timer className="w-3.5 h-3.5" />
                {copy.timer} for next {preset === 'datapad' ? 'transmission' : 'message'}
              </span>
              <button
                type="button"
                onClick={() => setShowTimerMenu(false)}
                className="text-xs text-warn-ink hover:underline"
              >
                Done
              </button>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {SELF_DESTRUCT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setTtl(opt.value);
                    playCue('tap');
                    setShowTimerMenu(false);
                  }}
                  className={`min-h-[36px] theme-control text-xs font-medium transition-colors ${
                    ttl === opt.value
                      ? 'bg-warn text-white'
                      : 'bg-surface text-ink hover:bg-subtle'
                  }`}
                >
                  {opt.shortLabel}
                </button>
              ))}
            </div>
          </div>
        )}

        <input ref={fileInputRef} type="file" onChange={handleFilePicked} className="hidden" />

        {voiceState === 'recording' ? (
          /* Active Tap-to-Record Voice Strip */
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={discardVoiceRecording}
              aria-label="Cancel voice recording"
              title="Discard recording"
              className="min-h-[44px] min-w-[44px] theme-control bg-subtle text-danger-ink hover:bg-warn-soft flex items-center justify-center shrink-0 transition-colors"
            >
              <Trash2 className="w-5 h-5" />
            </button>

            <div className="flex-1 min-w-0 min-h-[44px] px-3 theme-control bg-subtle border border-warn-edge flex items-center gap-2.5">
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="w-2.5 h-2.5 rounded-full bg-danger animate-pulse" />
                <span className="text-xs font-semibold text-ink hidden sm:inline">Recording</span>
                <span
                  className={`text-xs font-mono-tabular font-semibold ${
                    remainingVoiceSeconds <= 10 ? 'text-danger-ink' : 'text-ink'
                  }`}
                >
                  {remainingVoiceSeconds <= 10
                    ? `${remainingVoiceSeconds}s left`
                    : formatAudioDuration(recordingSeconds)}
                </span>
              </div>

              <div
                aria-hidden="true"
                className="flex-1 h-7 flex items-center gap-[2.5px] overflow-hidden"
              >
                {liveLevels.map((lvl, idx) => (
                  <span
                    key={idx}
                    style={{height: `${Math.round(Math.max(18, Math.min(100, lvl * 100)))}%`}}
                    className="flex-1 min-w-[2px] rounded-full bg-accent transition-all duration-75"
                  />
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => stopVoiceRecording('preview')}
              aria-label="Stop and preview voice message"
              title="Stop & preview"
              className="min-h-[44px] min-w-[44px] px-3 theme-control bg-surface border border-edge text-ink hover:bg-subtle flex items-center justify-center gap-1.5 text-xs font-semibold shrink-0 transition-colors"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span className="hidden sm:inline">Stop</span>
            </button>

            <button
              type="button"
              disabled={sending}
              onClick={() => stopVoiceRecording('send')}
              aria-label="Send voice message now"
              title="Send now"
              className="min-h-[44px] min-w-[44px] px-3.5 theme-control bg-accent text-on-accent flex items-center justify-center hover:bg-accent-hover active:scale-[0.97] disabled:opacity-40 transition-all shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <form onSubmit={handleSend} className="flex items-end gap-1.5 sm:gap-2">
            {!editingMessage && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    playCue('tap');
                    setShowCamera(true);
                  }}
                  aria-label={copy.takePhoto}
                  title={copy.takePhoto}
                  className="min-h-[44px] min-w-[44px] theme-control text-muted hover:bg-subtle hover:text-accent-ink flex items-center justify-center shrink-0 transition-colors"
                >
                  <Camera className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    playCue('tap');
                    fileInputRef.current?.click();
                  }}
                  aria-label={copy.sendFile}
                  title={copy.sendFile}
                  className="min-h-[44px] min-w-[44px] theme-control text-muted hover:bg-subtle hover:text-accent-ink flex items-center justify-center shrink-0 transition-colors"
                >
                  <Paperclip className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    playCue('tap');
                    setShowTimerMenu((prev) => !prev);
                  }}
                  aria-label={`Set ${copy.timer.toLowerCase()}`}
                  title={currentTimerOption.label}
                  className={`min-h-[44px] px-2.5 theme-control flex items-center justify-center gap-1 text-xs font-medium shrink-0 transition-colors ${
                    ttl > 0
                      ? 'bg-warn-soft text-warn-ink border border-warn-edge'
                      : 'text-muted hover:bg-subtle hover:text-ink'
                  }`}
                >
                  <Timer className="w-4 h-4" />
                  {ttl > 0 && <span className="font-mono-tabular">{currentTimerOption.shortLabel}</span>}
                </button>
              </>
            )}

            <textarea
              ref={composerRef}
              rows={1}
              value={text}
              onChange={(e) => handleTextChange(e.target.value)}
              onFocus={handleComposerFocus}
              onKeyDown={handleComposerKeyDown}
              enterKeyHint={editingMessage ? 'done' : 'send'}
              placeholder={
                editingMessage
                  ? 'Edit your message...'
                  : recordedVoice
                    ? 'Add a note with voice message (optional)...'
                    : pendingFile
                      ? 'Add a caption (optional)...'
                      : preset === 'datapad'
                        ? `Transmit to ${displayTitle}...`
                        : `Message ${displayTitle}...`
              }
              maxLength={4000}
              className="flex-1 min-w-0 min-h-[44px] max-h-28 px-3.5 py-2.5 theme-control bg-subtle border border-transparent text-[15px] leading-snug text-ink placeholder:text-muted/75 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent focus:bg-canvas transition-colors resize-none overflow-y-auto"
            />

            {!editingMessage && !recordedVoice && (
              <button
                type="button"
                disabled={sending}
                onClick={() => void startVoiceRecording()}
                aria-label="Record voice message"
                title="Record voice message"
                className="min-h-[44px] min-w-[44px] theme-control bg-subtle text-ink hover:text-accent-ink hover:bg-accent-soft flex items-center justify-center shrink-0 transition-colors"
              >
                <Mic className="w-5 h-5" />
              </button>
            )}

            <button
              type="submit"
              disabled={sending || !canSubmit}
              aria-label={editingMessage ? 'Save edited message' : copy.send}
              title={editingMessage ? 'Save edit' : copy.send}
              className="min-h-[44px] min-w-[44px] px-3.5 theme-control bg-accent text-on-accent flex items-center justify-center hover:bg-accent-hover active:scale-[0.97] disabled:opacity-40 transition-all shrink-0"
            >
              {editingMessage ? <Check className="w-5 h-5" /> : <Send className="w-4 h-4" />}
            </button>
          </form>
        )}
      </div>

      {showCamera && (
        <CameraModal
          defaultTtl={ttl}
          onClose={() => setShowCamera(false)}
          onSendPhoto={async (file, caption, photoTtl) => {
            await onUploadFile(file, caption, photoTtl, replyingTo);
            setReplyingTo(null);
          }}
        />
      )}

      {lightboxIndex !== null && (
        <LightboxModal
          photos={lightboxPhotos}
          activeIndex={lightboxIndex}
          onChangeIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onDelete={async (messageId) => {
            await onDeleteMessage(messageId);
            setLightboxIndex(null);
          }}
        />
      )}
    </div>
  );
};
