import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowLeft,
  Camera,
  Download,
  FileText,
  Film,
  Hash,
  Home,
  Info,
  Paperclip,
  Send,
  Timer,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import {AVATAR_STYLES, formatBytes, formatCountdown, formatTimeShort, getInitials} from '../lib/api';
import {resolveServerUrl} from '../lib/serverEndpoint';
import {SELF_DESTRUCT_OPTIONS} from '../shared/types';
import type {Channel, ChatMessage, Member, SelfDestructSeconds} from '../shared/types';
import {CameraModal} from './CameraModal';
import {GalacticGlyphs, getDatapadCopy} from './DatapadChrome';
import {LightboxModal} from './LightboxModal';
import type {LightboxPhoto} from './LightboxModal';

interface ChatViewProps {
  channel: Channel;
  messages: ChatMessage[];
  loading: boolean;
  currentMember: Member;
  members: Member[];
  typingNames: string[];
  showInfoPanel: boolean;
  onToggleInfoPanel: () => void;
  onBackMobile?: () => void;
  onSendText: (text: string, ttl: SelfDestructSeconds) => Promise<void>;
  onUploadFile: (file: File, caption: string, ttl: SelfDestructSeconds) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  onTypingChange: (isTyping: boolean) => void;
}

export const ChatView: React.FC<ChatViewProps> = ({
  channel,
  messages,
  loading,
  currentMember,
  members,
  typingNames,
  showInfoPanel,
  onToggleInfoPanel,
  onBackMobile,
  onSendText,
  onUploadFile,
  onDeleteMessage,
  onTypingChange,
}) => {
  const {preset, playCue} = useTheme();
  const copy = getDatapadCopy(preset);
  const [text, setText] = useState('');
  const [ttl, setTtl] = useState<SelfDestructSeconds>(channel.defaultTtlSeconds);
  const [showTimerMenu, setShowTimerMenu] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [showCamera, setShowCamera] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    setTtl(channel.defaultTtlSeconds);
    setShowTimerMenu(false);
    setConfirmDeleteId(null);
    setSendError(null);
  }, [channel.id, channel.defaultTtlSeconds]);

  const hasExpiring = useMemo(() => messages.some((m) => m.expiresAt !== null), [messages]);
  useEffect(() => {
    if (!hasExpiring) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasExpiring]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({behavior: 'smooth', block: 'end'});
  }, [messages.length, channel.id]);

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

  const handleTextChange = (val: string) => {
    setText(val);
    onTypingChange(val.trim().length > 0);
    if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
    if (val.trim().length > 0) {
      typingTimeoutRef.current = window.setTimeout(() => onTypingChange(false), 2500);
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (sending) return;
    setSendError(null);

    const trimmed = text.trim();
    if (!trimmed && !pendingFile) return;

    setSending(true);
    onTypingChange(false);
    try {
      if (pendingFile) {
        await onUploadFile(pendingFile, trimmed, ttl);
        setPendingFile(null);
        setText('');
        playCue('transmit');
      } else {
        await onSendText(trimmed, ttl);
        setText('');
        playCue('transmit');
      }
    } catch (err) {
      playCue('alert');
      setSendError(err instanceof Error ? err.message : 'Failed to send.');
    } finally {
      setSending(false);
    }
  };

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 25 * 1024 * 1024) {
        setSendError('Files must be 25 MB or smaller for home transfers.');
      } else {
        setSendError(null);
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
    if (file.size > 25 * 1024 * 1024) {
      setSendError('Files must be 25 MB or smaller for home transfers.');
      return;
    }
    setSendError(null);
    setPendingFile(file);
  };

  const currentTimerOption =
    SELF_DESTRUCT_OPTIONS.find((o) => o.value === ttl) || SELF_DESTRUCT_OPTIONS[0];

  return (
    <div
      className="relative flex flex-col h-full bg-canvas datapad-grid min-w-0"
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
            Up to 25 MB · stays strictly inside your home network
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
              className={`relative w-9 h-9 rounded-full ${AVATAR_STYLES[dmPartner.tone].bg} ${AVATAR_STYLES[dmPartner.tone].text} flex items-center justify-center text-xs font-semibold shrink-0`}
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
      </header>

      {/* Scrollable Message Stream */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-4">
        {loading ? (
          <div className="py-12 text-center text-sm text-muted">Loading conversation...</div>
        ) : messages.length === 0 ? (
          <div className="max-w-sm mx-auto my-12 text-center theme-card datapad-panel datapad-brackets p-6">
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
            <div className="mt-5 flex items-center justify-center gap-2">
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

            return (
              <div
                key={msg.id}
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
                      className={`w-7 h-7 rounded-full ${AVATAR_STYLES[msg.senderTone].bg} ${AVATAR_STYLES[msg.senderTone].text} flex items-center justify-center text-[10px] font-semibold shrink-0 ${
                        showSender ? 'opacity-100' : 'opacity-0'
                      }`}
                    >
                      {getInitials(msg.senderName)}
                    </div>
                  )}

                  <div
                    className={`theme-bubble px-3.5 py-2.5 transition-colors ${
                      isMine
                        ? 'bg-bubble-out text-on-bubble-out rounded-br-sm'
                        : 'bg-bubble-in text-ink border border-edge rounded-bl-sm'
                    }`}
                  >
                    {/* Image Attachment */}
                    {msg.attachment?.isImage && (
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
                    )}

                    {/* Non-Image File Attachment */}
                    {msg.attachment && !msg.attachment.isImage && (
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
                          </p>
                        </div>
                        <a
                          href={`${resolveServerUrl(msg.attachment.downloadUrl)}&download=1`}
                          download={msg.attachment.originalName}
                          aria-label={`Download ${msg.attachment.originalName}`}
                          className={`min-h-[40px] min-w-[40px] theme-control flex items-center justify-center shrink-0 transition-colors ${
                            isMine
                              ? 'bg-white/15 hover:bg-white/25 text-on-bubble-out'
                              : 'bg-subtle hover:bg-edge text-ink'
                          }`}
                        >
                          <Download className="w-4 h-4" />
                        </a>
                      </div>
                    )}

                    {/* Text Body */}
                    {msg.text && (
                      <p className="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                        {msg.text}
                      </p>
                    )}

                    {/* Self-Destruct Live Countdown */}
                    {msg.expiresAt !== null && (
                      <div
                        className={`mt-1.5 flex items-center gap-1 text-[11px] font-mono-tabular ${
                          isMine ? 'text-[#F6D6A8]' : 'text-warn-ink'
                        }`}
                      >
                        <Timer className="w-3 h-3 shrink-0" />
                        <span>Vanishes in {formatCountdown(msg.expiresAt, nowTick)}</span>
                      </div>
                    )}
                  </div>

                  {/* Delete control */}
                  {confirmDeleteId === msg.id ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await onDeleteMessage(msg.id);
                          playCue('alert');
                          setConfirmDeleteId(null);
                        }}
                        className="px-2.5 py-1.5 theme-control bg-danger text-white text-xs font-medium hover:opacity-90"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2.5 py-1.5 theme-control bg-subtle text-muted text-xs font-medium hover:text-ink"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(msg.id)}
                      aria-label="Delete message"
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 min-h-[36px] min-w-[36px] flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-danger-ink transition-opacity shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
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

      {/* Composer Area */}
      <div className="shrink-0 bg-surface border-t border-edge px-3 sm:px-5 py-3">
        {sendError && (
          <div className="mb-2.5 flex items-center justify-between gap-2 theme-control bg-warn-soft border border-warn-edge px-3 py-2 text-xs text-warn-ink">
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

        {pendingFile && (
          <div className="mb-2.5 flex items-center justify-between gap-3 theme-control bg-subtle border border-edge px-3 py-2">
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

        {showTimerMenu && (
          <div className="mb-2.5 theme-control datapad-brackets bg-warn-soft border border-warn-edge p-2.5">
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

        <form onSubmit={handleSend} className="flex items-end gap-1.5 sm:gap-2">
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

          <input
            type="text"
            value={text}
            onChange={(e) => handleTextChange(e.target.value)}
            placeholder={
              pendingFile
                ? 'Add a caption (optional)...'
                : preset === 'datapad'
                  ? `Transmit to ${displayTitle}...`
                  : `Message ${displayTitle}...`
            }
            maxLength={4000}
            className="flex-1 min-w-0 min-h-[44px] px-3.5 py-2.5 theme-control bg-subtle border border-transparent text-[15px] text-ink placeholder:text-muted/75 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent focus:bg-canvas transition-colors"
          />

          <button
            type="submit"
            disabled={sending || (!text.trim() && !pendingFile)}
            aria-label={copy.send}
            title={copy.send}
            className="min-h-[44px] min-w-[44px] px-3.5 theme-control bg-accent text-on-accent flex items-center justify-center hover:bg-accent-hover active:scale-[0.97] disabled:opacity-40 transition-all shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>

      {showCamera && (
        <CameraModal
          defaultTtl={ttl}
          onClose={() => setShowCamera(false)}
          onSendPhoto={onUploadFile}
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
