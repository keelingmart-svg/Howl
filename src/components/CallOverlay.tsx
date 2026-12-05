import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  Phone,
  PhoneOff,
  RefreshCw,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import {AVATAR_STYLES, getInitials} from '../lib/api';
import type {
  ActiveCallInfo,
  CallMediaMode,
  CallParticipant,
  Channel,
  Member,
} from '../shared/types';

interface CallOverlayProps {
  currentMember: Member;
  members: Member[];
  channels: Channel[];
  currentCall: ActiveCallInfo | null;
  incomingCall: ActiveCallInfo | null;
  isIncomingModalHidden?: boolean;
  isJoiningCall?: boolean;
  isMinimized: boolean;
  callStartedAt: number | null;
  localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  muted: boolean;
  cameraOff: boolean;
  facingMode: 'user' | 'environment';
  isScreenSharing: boolean;
  canScreenShare: boolean;
  connectionState?: 'idle' | 'ringing' | 'connecting' | 'connected';
  callError: string | null;
  onClearError: () => void;
  onSetMinimized: (minimized: boolean) => void;
  onHideIncomingModal?: () => void;
  onShowIncomingModal?: () => void;
  onAcceptIncoming: (mode: CallMediaMode) => void;
  onDeclineIncoming: () => void;
  onReconnectCall?: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onFlipCamera: () => void;
  onToggleScreenShare: () => void;
  onLeaveCall: () => void;
}

function formatDuration(startedAt: number | null, nowMs: number): string {
  if (!startedAt) return '00:00';
  const totalSeconds = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

function attachAutoplayUnlock(el: HTMLMediaElement): () => void {
  const tryPlay = () => {
    void el.play().catch(() => {});
  };
  window.addEventListener('pointerdown', tryPlay, {once: true, passive: true});
  window.addEventListener('touchstart', tryPlay, {once: true, passive: true});
  return () => {
    window.removeEventListener('pointerdown', tryPlay);
    window.removeEventListener('touchstart', tryPlay);
  };
}

const StreamVideo: React.FC<{
  stream: MediaStream | null;
  muted?: boolean;
  mirrored?: boolean;
  contain?: boolean;
  className?: string;
}> = ({stream, muted = false, mirrored = false, contain = false, className = ''}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    el.muted = muted;
    el.volume = muted ? 0 : 1;
    if (!stream) return;

    let cleanupUnlock: (() => void) | null = null;
    const playPromise = el.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        cleanupUnlock = attachAutoplayUnlock(el);
      });
    }
    return () => {
      cleanupUnlock?.();
    };
  }, [stream, muted]);

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted={muted}
      className={`${contain ? 'object-contain bg-black' : 'object-cover'} ${
        mirrored ? '-scale-x-100' : ''
      } ${className}`}
    />
  );
};

const RemoteAudioSink: React.FC<{stream: MediaStream}> = ({stream}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    el.volume = 1;

    let cleanupUnlock: (() => void) | null = null;
    const playPromise = el.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        cleanupUnlock = attachAutoplayUnlock(el);
      });
    }
    return () => {
      cleanupUnlock?.();
    };
  }, [stream]);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
};

const ParticipantTile: React.FC<{
  participant: CallParticipant;
  stream: MediaStream | null;
  isLocal: boolean;
  mirrored?: boolean;
  spotlight?: boolean;
}> = ({participant, stream, isLocal, mirrored = false, spotlight = false}) => {
  const avatarStyle = AVATAR_STYLES[participant.memberTone] || AVATAR_STYLES.pine;
  const hasLiveVideo = Boolean(
    stream &&
      stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled) &&
      (!participant.cameraOff || participant.screenSharing),
  );

  return (
    <div className="relative w-full h-full min-h-[150px] theme-card bg-surface border border-edge overflow-hidden flex items-center justify-center">
      {hasLiveVideo && stream ? (
        <StreamVideo
          stream={stream}
          muted={isLocal}
          mirrored={mirrored}
          contain={participant.screenSharing || spotlight}
          className="w-full h-full"
        />
      ) : (
        <div className="flex flex-col items-center justify-center gap-3 p-4 text-center">
          <div
            className={`w-20 h-20 rounded-full ${avatarStyle.bg} ${avatarStyle.text} flex items-center justify-center text-2xl font-semibold shadow-md`}
          >
            {getInitials(participant.memberName)}
          </div>
          <p className="text-sm font-semibold text-ink">
            {isLocal ? `${participant.memberName} (You)` : participant.memberName}
          </p>
          {!isLocal && !stream && (
            <p className="text-xs text-muted">Connecting audio…</p>
          )}
        </div>
      )}

      {/* Compact bottom-left name & status label */}
      <div className="absolute bottom-2.5 left-2.5 max-w-[calc(100%-20px)] px-2.5 py-1 theme-control bg-canvas/85 backdrop-blur-md border border-edge flex items-center gap-1.5 text-xs text-ink">
        {participant.muted ? (
          <MicOff className="w-3.5 h-3.5 text-danger-ink shrink-0" />
        ) : (
          <Mic className="w-3.5 h-3.5 text-accent-ink shrink-0" />
        )}
        <span className="truncate font-medium">
          {isLocal ? `${participant.memberName} (You)` : participant.memberName}
        </span>
        {participant.screenSharing && (
          <span className="text-[10px] font-semibold uppercase tracking-wider text-accent-ink shrink-0">
            Screen
          </span>
        )}
      </div>
    </div>
  );
};

export const CallOverlay: React.FC<CallOverlayProps> = ({
  currentMember,
  members,
  channels,
  currentCall,
  incomingCall,
  isIncomingModalHidden = false,
  isJoiningCall = false,
  isMinimized,
  callStartedAt,
  localStream,
  remoteStreams,
  muted,
  cameraOff,
  facingMode,
  isScreenSharing,
  canScreenShare,
  connectionState = 'connected',
  callError,
  onClearError,
  onSetMinimized,
  onHideIncomingModal,
  onShowIncomingModal,
  onAcceptIncoming,
  onDeclineIncoming,
  onReconnectCall,
  onToggleMute,
  onToggleCamera,
  onFlipCamera,
  onToggleScreenShare,
  onLeaveCall,
}) => {
  const [nowTick, setNowTick] = useState(() => Date.now());
  const portalTarget = typeof document !== 'undefined' ? document.body : null;

  useEffect(() => {
    if (!currentCall) return;
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [currentCall]);

  const resolveCallTitle = (call: ActiveCallInfo): string => {
    if (call.channelType === 'dm') {
      const ch = channels.find((c) => c.id === call.channelId);
      const otherId = ch?.participantIds.find((id) => id !== currentMember.id);
      const partner = members.find((m) => m.id === otherId);
      if (partner) return partner.name;
      const otherParticipant = call.participants.find((p) => p.memberId !== currentMember.id);
      if (otherParticipant) return otherParticipant.memberName;
    }
    return call.channelName;
  };

  const remoteParticipants = useMemo(() => {
    if (!currentCall) return [];
    return currentCall.participants.filter((p) => p.memberId !== currentMember.id);
  }, [currentCall, currentMember.id]);

  const selfParticipant: CallParticipant = useMemo(
    () => ({
      memberId: currentMember.id,
      memberName: currentMember.name,
      memberTone: currentMember.tone,
      joinedAt: callStartedAt || Date.now(),
      muted,
      cameraOff,
      screenSharing: isScreenSharing,
    }),
    [currentMember, callStartedAt, muted, cameraOff, isScreenSharing],
  );

  // Keep remote audio playing seamlessly even when minimized or showing avatars
  const audioSinks = currentCall
    ? Object.entries(remoteStreams).map(([peerId, stream]) => (
        <RemoteAudioSink key={peerId} stream={stream} />
      ))
    : null;

  // 1) INCOMING CALL: Persistent Global Join Banner + Top-Level Portal Answer Call Screen
  if (!currentCall && incomingCall) {
    const caller =
      incomingCall.participants.find((p) => p.memberId === incomingCall.startedById) ||
      incomingCall.participants[0];
    const callerTone = caller?.memberTone || 'pine';
    const avatarStyle = AVATAR_STYLES[callerTone] || AVATAR_STYLES.pine;
    const callTitle = resolveCallTitle(incomingCall);
    const callTypeLabel =
      incomingCall.mode === 'video' ? 'Incoming Video Call' : 'Incoming Voice Call';

    const fullScreenAnswerModal = !isIncomingModalHidden ? (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Incoming ${incomingCall.mode} call`}
        className="fixed inset-0 z-[9999] bg-black/80 backdrop-blur-md flex items-center justify-center p-4 pt-safe pb-safe"
      >
        <div className="relative w-full max-w-sm theme-card bg-surface border border-accent/60 shadow-2xl p-6 text-center space-y-5">
          {onHideIncomingModal && (
            <button
              type="button"
              onClick={onHideIncomingModal}
              aria-label="Hide to banner"
              className="absolute top-3 right-3 min-h-[36px] px-2.5 theme-control bg-subtle border border-edge text-muted hover:text-ink hover:bg-accent-soft text-[11px] font-semibold inline-flex items-center gap-1 transition-colors"
            >
              <Minimize2 className="w-3.5 h-3.5" />
              <span>Banner</span>
            </button>
          )}

          <div className="flex flex-col items-center gap-3 pt-2">
            <div className="relative">
              <span className="absolute -inset-2.5 rounded-full bg-accent/30 animate-ping" />
              <div
                className={`relative w-24 h-24 rounded-full ${avatarStyle.bg} ${avatarStyle.text} flex items-center justify-center text-3xl font-semibold shadow-lg`}
              >
                {getInitials(incomingCall.startedByName)}
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-accent-ink">
                {callTypeLabel}
              </p>
              <h2 className="mt-1 font-display text-2xl font-semibold text-ink truncate">
                {callTitle}
              </h2>
              <p className="mt-0.5 text-xs text-muted">
                {incomingCall.channelType === 'dm'
                  ? `${incomingCall.startedByName} is calling you`
                  : `${incomingCall.startedByName} started a family call (${incomingCall.participants.length} in call)`}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5 pt-2">
            <button
              type="button"
              onClick={onDeclineIncoming}
              className="min-h-[56px] theme-control bg-danger text-white flex flex-col items-center justify-center gap-1 text-xs font-semibold hover:opacity-90 active:scale-[0.98] transition-all"
            >
              <PhoneOff className="w-5 h-5" />
              <span>Decline</span>
            </button>
            <button
              type="button"
              disabled={isJoiningCall}
              onClick={() => onAcceptIncoming('audio')}
              className="min-h-[56px] theme-control bg-subtle border border-edge text-ink flex flex-col items-center justify-center gap-1 text-xs font-semibold hover:bg-accent-soft hover:text-accent-ink active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Phone className="w-5 h-5 text-accent-ink" />
              <span>{isJoiningCall ? 'Joining…' : 'Voice'}</span>
            </button>
            <button
              type="button"
              disabled={isJoiningCall}
              onClick={() => onAcceptIncoming('video')}
              className="min-h-[56px] theme-control bg-accent text-on-accent flex flex-col items-center justify-center gap-1 text-xs font-semibold hover:bg-accent-hover active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Video className="w-5 h-5" />
              <span>{isJoiningCall ? 'Joining…' : 'Video'}</span>
            </button>
          </div>
        </div>
      </div>
    ) : null;

    return (
      <>
        {/* Top Join Call Banner only renders when the user minimizes the full-screen Answer Call screen */}
        {isIncomingModalHidden && (
          <div
            role="alert"
            className="shrink-0 z-40 bg-accent text-on-accent px-3 sm:px-5 py-2.5 border-b border-edge flex flex-wrap items-center justify-between gap-2 shadow-md"
          >
            <button
              type="button"
              onClick={() => onShowIncomingModal?.()}
              className="flex-1 min-w-[160px] flex items-center gap-2.5 text-left"
            >
              <span className="w-2.5 h-2.5 rounded-full bg-white animate-ping shrink-0" />
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-semibold truncate">
                  {callTitle} · {incomingCall.mode === 'video' ? 'Video Call' : 'Voice Call'}
                </p>
                <p className="text-[11px] opacity-90 truncate">
                  {incomingCall.channelType === 'dm'
                    ? `${incomingCall.startedByName} is calling — tap to answer`
                    : `${incomingCall.startedByName} is in a call (${incomingCall.participants.length} joined)`}
                </p>
              </div>
            </button>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={isJoiningCall}
                onClick={() => onAcceptIncoming('audio')}
                aria-label="Answer with voice"
                className="min-h-[38px] px-2.5 theme-control bg-white text-black text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Phone className="w-3.5 h-3.5" />
                <span>Voice</span>
              </button>
              <button
                type="button"
                disabled={isJoiningCall}
                onClick={() => onAcceptIncoming('video')}
                aria-label="Answer with video"
                className="min-h-[38px] px-2.5 theme-control bg-black/25 hover:bg-black/35 text-on-accent text-xs font-semibold inline-flex items-center gap-1.5 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Video className="w-3.5 h-3.5" />
                <span>Video</span>
              </button>
              <button
                type="button"
                onClick={onDeclineIncoming}
                aria-label="Decline call"
                className="min-h-[38px] min-w-[38px] theme-control bg-danger text-white flex items-center justify-center hover:opacity-90 active:scale-[0.98] transition-all"
              >
                <PhoneOff className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {fullScreenAnswerModal && portalTarget
          ? createPortal(fullScreenAnswerModal, portalTarget)
          : fullScreenAnswerModal}
      </>
    );
  }

  // 2) MINIMIZED TOP CALL BAR (user returned to chat while staying connected)
  if (currentCall && isMinimized) {
    const title = resolveCallTitle(currentCall);
    const totalJoined = Math.max(1, currentCall.participants.length);
    return (
      <>
        {audioSinks}
        <div className="shrink-0 z-40 bg-accent text-on-accent px-3 sm:px-5 py-2 border-b border-edge flex items-center justify-between gap-2 shadow-md">
          <button
            type="button"
            onClick={() => onSetMinimized(false)}
            className="flex-1 min-w-0 flex items-center gap-2.5 text-left"
          >
            <span className="w-2.5 h-2.5 rounded-full bg-white animate-pulse shrink-0" />
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold truncate">
                {title} · {formatDuration(callStartedAt, nowTick)}
              </p>
              <p className="text-[11px] opacity-85 truncate">
                {connectionState === 'connecting'
                  ? 'Connecting…'
                  : `${totalJoined} ${totalJoined === 1 ? 'person' : 'people'} in call`}{' '}
                · Tap to expand
              </p>
            </div>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              className="min-h-[40px] min-w-[40px] theme-control bg-black/20 hover:bg-black/30 text-on-accent flex items-center justify-center transition-colors"
            >
              {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => onSetMinimized(false)}
              aria-label="Return to call"
              className="min-h-[40px] px-2.5 theme-control bg-black/20 hover:bg-black/30 text-on-accent text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Return</span>
            </button>
            <button
              type="button"
              onClick={onLeaveCall}
              aria-label="End call"
              className="min-h-[40px] min-w-[40px] theme-control bg-danger text-white flex items-center justify-center hover:opacity-90 transition-opacity"
            >
              <PhoneOff className="w-4 h-4" />
            </button>
          </div>
        </div>
      </>
    );
  }

  // 3) FULL-SCREEN IN-CALL STAGE (rendered via document.body portal above all theme containers)
  if (currentCall) {
    const title = resolveCallTitle(currentCall);
    const totalCount = Math.max(1, currentCall.participants.length);
    const allParticipants = [selfParticipant, ...remoteParticipants];
    const screenSharer = allParticipants.find((p) => p.screenSharing) || null;
    const isOneOnOne = remoteParticipants.length === 1 && !screenSharer;
    const isSoloWaiting = remoteParticipants.length === 0;
    const localHasVideo = Boolean(
      localStream &&
        localStream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled) &&
        (!cameraOff || isScreenSharing),
    );

    const gridColsClass =
      allParticipants.length <= 2
        ? 'grid-cols-1 sm:grid-cols-2'
        : allParticipants.length <= 4
          ? 'grid-cols-1 sm:grid-cols-2'
          : 'grid-cols-2 lg:grid-cols-3';

    const stageContent = (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Active call in ${title}`}
        className="fixed inset-0 z-[9999] bg-canvas flex flex-col overflow-hidden pt-safe"
      >
        {audioSinks}

        {/* Top Bar */}
        <header className="shrink-0 h-14 sm:h-16 px-4 sm:px-6 bg-surface border-b border-edge flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-accent animate-pulse shrink-0" />
              <h2 className="font-display text-base sm:text-lg font-semibold text-ink truncate">
                {title}
              </h2>
            </div>
            <p className="text-xs text-muted font-mono-tabular">
              {isSoloWaiting
                ? currentCall.channelType === 'dm'
                  ? 'Ringing…'
                  : 'Waiting for family to join…'
                : connectionState === 'connecting'
                  ? 'Connecting…'
                  : `${totalCount} joined`}{' '}
              · {formatDuration(callStartedAt, nowTick)}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isSoloWaiting && connectionState === 'connecting' && onReconnectCall && (
              <button
                type="button"
                onClick={onReconnectCall}
                aria-label="Reconnect call media"
                className="min-h-[44px] px-3 theme-control bg-warn-soft border border-warn-edge text-warn-ink text-xs font-semibold inline-flex items-center gap-1.5 transition-colors hover:opacity-90"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reconnect</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onSetMinimized(true)}
              aria-label="Minimize call to chat"
              className="min-h-[44px] px-3 theme-control bg-subtle border border-edge text-ink hover:bg-accent-soft hover:text-accent-ink text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors"
            >
              <Minimize2 className="w-4 h-4" />
              <span>Chat</span>
            </button>
          </div>
        </header>

        {callError && (
          <div className="shrink-0 mx-4 mt-3 theme-control bg-warn-soft border border-warn-edge px-3 py-2 flex items-center justify-between gap-2 text-xs text-warn-ink">
            <span>{callError}</span>
            <button
              type="button"
              onClick={onClearError}
              aria-label="Dismiss call warning"
              className="p-1 hover:opacity-75"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Main Video / Avatar Stage */}
        <div className="relative flex-1 min-h-0 p-3 sm:p-5 overflow-hidden flex flex-col gap-3">
          {screenSharer ? (
            /* Screen Share Spotlight Layout */
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3">
              <div className="flex-1 min-h-0">
                <ParticipantTile
                  participant={screenSharer}
                  stream={
                    screenSharer.memberId === currentMember.id
                      ? localStream
                      : remoteStreams[screenSharer.memberId] || null
                  }
                  isLocal={screenSharer.memberId === currentMember.id}
                  mirrored={false}
                  spotlight
                />
              </div>
              <div className="shrink-0 lg:w-64 flex lg:flex-col gap-2.5 overflow-x-auto lg:overflow-y-auto">
                {allParticipants
                  .filter((p) => p.memberId !== screenSharer.memberId)
                  .map((p) => {
                    const isSelf = p.memberId === currentMember.id;
                    return (
                      <div key={p.memberId} className="w-44 lg:w-full h-32 lg:h-40 shrink-0">
                        <ParticipantTile
                          participant={p}
                          stream={isSelf ? localStream : remoteStreams[p.memberId] || null}
                          isLocal={isSelf}
                          mirrored={isSelf && facingMode === 'user' && !isScreenSharing}
                        />
                      </div>
                    );
                  })}
              </div>
            </div>
          ) : isOneOnOne ? (
            /* 1-on-1 Full-Bleed Remote + Corner Local PiP */
            <div className="relative flex-1 min-h-0">
              <ParticipantTile
                participant={remoteParticipants[0]}
                stream={remoteStreams[remoteParticipants[0].memberId] || null}
                isLocal={false}
              />

              {/* Local PiP Preview */}
              <div className="absolute bottom-3 right-3 w-28 h-40 sm:w-44 sm:h-32 theme-card bg-surface border-2 border-edge shadow-xl overflow-hidden flex items-center justify-center z-10">
                {localHasVideo && localStream ? (
                  <StreamVideo
                    stream={localStream}
                    muted
                    mirrored={facingMode === 'user' && !isScreenSharing}
                    className="w-full h-full"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center gap-1 p-2 text-center">
                    <div
                      className={`w-10 h-10 rounded-full ${(AVATAR_STYLES[currentMember.tone] || AVATAR_STYLES.pine).bg} ${(AVATAR_STYLES[currentMember.tone] || AVATAR_STYLES.pine).text} flex items-center justify-center text-xs font-semibold`}
                    >
                      {getInitials(currentMember.name)}
                    </div>
                    <span className="text-[11px] font-medium text-muted">You</span>
                  </div>
                )}
              </div>
            </div>
          ) : isSoloWaiting ? (
            /* Ringing / Waiting Self View */
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3">
              <div className="w-full max-w-2xl flex-1 min-h-0 max-h-[520px]">
                <ParticipantTile
                  participant={selfParticipant}
                  stream={localStream}
                  isLocal
                  mirrored={facingMode === 'user' && !isScreenSharing}
                />
              </div>
              {members.length <= 1 && (
                <p className="max-w-md text-center text-xs text-muted px-3">
                  Only 1 member is signed in to this household right now. Have another family member
                  join with your Household Passcode on their own device to receive calls.
                </p>
              )}
            </div>
          ) : (
            /* 3 to 6 Participant Responsive Grid */
            <div className={`flex-1 min-h-0 grid ${gridColsClass} gap-3 auto-rows-fr`}>
              {allParticipants.map((p) => {
                const isSelf = p.memberId === currentMember.id;
                return (
                  <ParticipantTile
                    key={p.memberId}
                    participant={p}
                    stream={isSelf ? localStream : remoteStreams[p.memberId] || null}
                    isLocal={isSelf}
                    mirrored={isSelf && facingMode === 'user' && !isScreenSharing}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Bottom Thumb-Zone Call Controls */}
        <footer className="shrink-0 bg-surface border-t border-edge px-4 py-3 pb-safe flex items-center justify-center gap-2.5 sm:gap-3.5">
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
            title={muted ? 'Unmute' : 'Mute'}
            className={`min-h-[52px] min-w-[52px] px-3.5 theme-control flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors ${
              muted
                ? 'bg-warn-soft border border-warn-edge text-warn-ink'
                : 'bg-subtle border border-edge text-ink hover:bg-accent-soft hover:text-accent-ink'
            }`}
          >
            {muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            <span>{muted ? 'Unmute' : 'Mute'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleCamera}
            aria-label={cameraOff ? 'Turn camera on' : 'Turn camera off'}
            title={cameraOff ? 'Camera On' : 'Camera Off'}
            className={`min-h-[52px] min-w-[52px] px-3.5 theme-control flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors ${
              !cameraOff && !isScreenSharing
                ? 'bg-accent-soft border border-accent/40 text-accent-ink'
                : 'bg-subtle border border-edge text-ink hover:bg-accent-soft hover:text-accent-ink'
            }`}
          >
            {cameraOff ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
            <span>{cameraOff ? 'Camera' : 'Cam On'}</span>
          </button>

          {!cameraOff && !isScreenSharing && (
            <button
              type="button"
              onClick={onFlipCamera}
              aria-label="Flip front or rear camera"
              title="Flip camera"
              className="min-h-[52px] min-w-[52px] px-3.5 theme-control bg-subtle border border-edge text-ink hover:bg-accent-soft hover:text-accent-ink flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors"
            >
              <RefreshCw className="w-5 h-5" />
              <span>Flip</span>
            </button>
          )}

          {canScreenShare && (
            <button
              type="button"
              onClick={onToggleScreenShare}
              aria-label={isScreenSharing ? 'Stop sharing screen' : 'Share desktop screen'}
              title={isScreenSharing ? 'Stop sharing' : 'Share screen'}
              className={`min-h-[52px] min-w-[52px] px-3.5 theme-control flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors ${
                isScreenSharing
                  ? 'bg-accent text-on-accent'
                  : 'bg-subtle border border-edge text-ink hover:bg-accent-soft hover:text-accent-ink'
              }`}
            >
              <MonitorUp className="w-5 h-5" />
              <span>{isScreenSharing ? 'Stop' : 'Share'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onLeaveCall}
            aria-label="End call"
            title="Hang up"
            className="min-h-[52px] min-w-[60px] px-4 theme-control bg-danger text-white flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold hover:opacity-90 active:scale-[0.97] transition-all"
          >
            <PhoneOff className="w-5 h-5" />
            <span>Leave</span>
          </button>
        </footer>
      </div>
    );

    return portalTarget ? createPortal(stageContent, portalTarget) : stageContent;
  }

  return null;
};
