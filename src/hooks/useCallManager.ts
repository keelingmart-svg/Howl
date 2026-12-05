import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  playCallConnectedTone,
  playCallEndedTone,
  startRingtone,
  stopRingtone,
} from '../lib/callAudio';
import {
  declineCloudCall,
  heartbeatCloudCall,
  leaveCloudCall,
  sendCloudCallSignal,
  startOrJoinCloudCall,
  subscribeCloudCallSignals,
  updateCloudCallMedia,
} from '../lib/cloudBackend';
import type {ConnectionMode} from '../lib/connectionMode';
import {
  cancelIncomingCallNotification,
  dispatchIncomingCallNotification,
  dispatchMissedCallNotification,
  setNativeCallWakeLock,
} from '../lib/notifications';
import {detectNativeRuntime} from '../lib/serverEndpoint';
import type {
  ActiveCallInfo,
  CallMediaMode,
  CallSignalKind,
  CallSignalPayload,
  Channel,
  Member,
  WsServerEvent,
} from '../shared/types';

interface UseCallManagerOptions {
  connectionMode: ConnectionMode;
  householdId: string | null;
  currentMember: Member | null;
  channels: Channel[];
  sendWsJson: (payload: Record<string, unknown>) => boolean;
  onNotice?: (message: string) => void;
  onOpenChannel?: (channelId: string) => void;
}

export type CallConnectionState = 'idle' | 'ringing' | 'connecting' | 'connected';

export interface NativeCallAction {
  action: 'open' | 'answer' | 'decline';
  channelId?: string;
  mode?: CallMediaMode;
}

interface PeerConnectionEntry {
  pc: RTCPeerConnection;
  generation: number;
  pendingIce: RTCIceCandidateInit[];
  remoteStream: MediaStream;
  makingOffer: boolean;
  signalQueue: Promise<void>;
  disconnectTimer?: number;
}

const MAX_CALL_PARTICIPANTS = 6;
const POST_JOIN_GRACE_MS = 6000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const CONNECTION_WATCHDOG_MS = 5000;
const NATIVE_ACTION_MAX_AGE_MS = 15_000;
const CALL_TOMBSTONE_TTL_MS = 180_000;
const POST_HANGUP_COOLDOWN_MS = 5_000;

// Cross-app parity WebRTC config: Google + Cloudflare STUN, Unified Plan, max-bundle, rtcpMuxPolicy require
const CLOUD_RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
        'stun:stun2.l.google.com:19302',
        'stun:stun3.l.google.com:19302',
        'stun:stun4.l.google.com:19302',
        'stun:stun.cloudflare.com:3478',
      ],
    },
  ],
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
  iceCandidatePoolSize: 4,
};

const HOME_RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    {
      urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'],
    },
  ],
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
  iceCandidatePoolSize: 2,
};

function isChannelAccessibleToMember(channel: Channel | undefined, memberId: string | null): boolean {
  if (!channel || !memberId) return false;
  if (channel.type !== 'dm') return true;
  return channel.participantIds.includes(memberId);
}

function isPeerClosed(pc: RTCPeerConnection): boolean {
  return pc.signalingState === 'closed';
}

// Fast, reliable 480p @ 24fps primary constraints + 360p @ 15fps fallback (Galaxy Tab A8 & mobile parity)
function getPrimaryVideoConstraints(desiredFacing: 'user' | 'environment'): MediaTrackConstraints {
  return {
    facingMode: desiredFacing,
    width: {ideal: 640, max: 640},
    height: {ideal: 480, max: 480},
    frameRate: {ideal: 24, max: 24},
  };
}

function getFallbackVideoConstraints(desiredFacing: 'user' | 'environment'): MediaTrackConstraints {
  return {
    facingMode: desiredFacing,
    width: {ideal: 480, max: 640},
    height: {ideal: 360, max: 480},
    frameRate: {ideal: 15, max: 20},
  };
}

// Prefer VP8/VP9 codecs first and filter out H.264 High Profile (640c/6400) for cross-device stability
function applyVideoCodecPreferences(pc: RTCPeerConnection): void {
  try {
    if (typeof RTCRtpReceiver === 'undefined' || typeof RTCRtpReceiver.getCapabilities !== 'function') {
      return;
    }
    const caps = RTCRtpReceiver.getCapabilities('video');
    if (!caps || !Array.isArray(caps.codecs) || caps.codecs.length === 0) return;

    const safeCodecs = caps.codecs.filter((codec) => {
      const mime = (codec.mimeType || '').toLowerCase();
      const fmtp = (codec.sdpFmtpLine || '').toLowerCase();
      if (mime === 'video/h264' && (fmtp.includes('profile-level-id=640c') || fmtp.includes('profile-level-id=6400'))) {
        return false;
      }
      return true;
    });

    const rankCodec = (codec: {mimeType?: string}): number => {
      const mime = (codec.mimeType || '').toLowerCase();
      if (mime === 'video/vp8') return 0;
      if (mime === 'video/vp9') return 1;
      if (mime === 'video/rtx' || mime === 'video/red' || mime === 'video/ulpfec') return 3;
      return 2;
    };

    const ordered = [...safeCodecs].sort((a, b) => rankCodec(a) - rankCodec(b));
    if (ordered.length === 0) return;

    for (const transceiver of pc.getTransceivers()) {
      const isVideo =
        transceiver.receiver?.track?.kind === 'video' ||
        transceiver.sender?.track?.kind === 'video';
      if (isVideo && typeof transceiver.setCodecPreferences === 'function') {
        try {
          transceiver.setCodecPreferences(ordered);
        } catch {
          // Ignore if browser rejects a specific codec list
        }
      }
    }
  } catch {
    // Non-fatal codec preference fallback
  }
}

function mapMediaError(err: unknown): string {
  const name = (err as {name?: string})?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera or microphone permission was denied. Allow access in your device settings and try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone or camera was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Your microphone or camera is already in use by another app.';
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Could not start media for the call. Please try again.';
}

export function useCallManager({
  connectionMode,
  householdId,
  currentMember,
  channels,
  sendWsJson,
  onNotice,
  onOpenChannel,
}: UseCallManagerOptions) {
  const isCloudMode = connectionMode === 'cloud';

  const [activeCallsByChannel, setActiveCallsByChannel] = useState<Record<string, ActiveCallInfo>>(
    {},
  );
  const [currentCallChannelId, setCurrentCallChannelId] = useState<string | null>(null);
  const [isMinimized, setIsMinimized] = useState(false);
  const [hiddenIncomingKey, setHiddenIncomingKey] = useState<string | null>(null);
  const [callStartedAt, setCallStartedAt] = useState<number | null>(null);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(true);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [callError, setCallError] = useState<string | null>(null);
  const [dismissedCallKeys, setDismissedCallKeys] = useState<Record<string, number>>({});
  const [channelCooldownUntil, setChannelCooldownUntil] = useState<Record<string, number>>({});
  const [isJoiningCall, setIsJoiningCall] = useState<boolean>(false);
  const [connectionState, setConnectionState] = useState<CallConnectionState>('idle');

  const peersRef = useRef<Map<string, PeerConnectionEntry>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const activeCallsByChannelRef = useRef<Record<string, ActiveCallInfo>>(activeCallsByChannel);
  const currentCallChannelIdRef = useRef<string | null>(null);
  const currentMemberRef = useRef<Member | null>(currentMember);
  const householdIdRef = useRef<string | null>(householdId);
  const isCloudModeRef = useRef<boolean>(isCloudMode);
  const channelsRef = useRef<Channel[]>(channels);
  const sendWsJsonRef = useRef(sendWsJson);
  const mutedRef = useRef(muted);
  const cameraOffRef = useRef(cameraOff);
  const isScreenSharingRef = useRef(isScreenSharing);
  const hadRemotePeerRef = useRef(false);
  const hadRemoteParticipantRef = useRef(false);
  const callConfirmedInSnapshotRef = useRef(false);
  const joiningCallRef = useRef(false);
  const sessionGenerationRef = useRef<number>(0);
  const signalUnsubRef = useRef<(() => void) | null>(null);
  const pendingEarlySignalsRef = useRef<CallSignalPayload[]>([]);
  const initiatedPeerIdsRef = useRef<Set<string>>(new Set());
  const watchdogTimerRef = useRef<number | null>(null);
  const callJoinedAtRef = useRef<number>(0);
  const onOpenChannelRef = useRef(onOpenChannel);
  const notifiedIncomingKeyRef = useRef<string | null>(null);
  const lastRingingCallRef = useRef<ActiveCallInfo | null>(null);
  const handledCallKeyRef = useRef<string | null>(null);
  const pendingNativeActionRef = useRef<(NativeCallAction & {receivedAt: number}) | null>(null);
  const endedCallTombstonesRef = useRef<Map<string, number>>(new Map());
  const channelCooldownUntilRef = useRef<Record<string, number>>(channelCooldownUntil);
  const cooldownTimersRef = useRef<Map<string, number>>(new Map());

  activeCallsByChannelRef.current = activeCallsByChannel;
  currentCallChannelIdRef.current = currentCallChannelId;
  currentMemberRef.current = currentMember;
  householdIdRef.current = householdId;
  isCloudModeRef.current = isCloudMode;
  channelsRef.current = channels;
  sendWsJsonRef.current = sendWsJson;
  mutedRef.current = muted;
  cameraOffRef.current = cameraOff;
  isScreenSharingRef.current = isScreenSharing;
  onOpenChannelRef.current = onOpenChannel;
  channelCooldownUntilRef.current = channelCooldownUntil;

  const isCallBlockedOrTombstoned = useCallback((call: ActiveCallInfo): boolean => {
    const now = Date.now();
    const key = `${call.channelId}:${call.startedAt}`;
    const tombExpiry = endedCallTombstonesRef.current.get(key) || 0;
    if (tombExpiry > now) return true;
    if (tombExpiry > 0) {
      endedCallTombstonesRef.current.delete(key);
    }
    const cooldownExpiry = channelCooldownUntilRef.current[call.channelId] || 0;
    if (cooldownExpiry > now) return true;
    return false;
  }, []);

  const isChannelInCallCooldown = useCallback(
    (channelId: string): boolean => {
      return (channelCooldownUntil[channelId] || 0) > Date.now();
    },
    [channelCooldownUntil],
  );

  const recordEndedCallAndCooldown = useCallback(
    (channelId: string, call?: ActiveCallInfo | null, options?: {optimisticRemove?: boolean}) => {
      const now = Date.now();

      // Prune expired tombstones
      for (const [k, exp] of Array.from(endedCallTombstonesRef.current.entries())) {
        if (exp <= now) {
          endedCallTombstonesRef.current.delete(k);
        }
      }

      if (call) {
        const callKey = `${channelId}:${call.startedAt}`;
        endedCallTombstonesRef.current.set(callKey, now + CALL_TOMBSTONE_TTL_MS);
        handledCallKeyRef.current = callKey;
        setDismissedCallKeys((prev) => ({...prev, [callKey]: now}));
      }

      // Start 5-second temporary block of use on this channel so retries/stale snapshots cannot pop back up
      const until = now + POST_HANGUP_COOLDOWN_MS;
      channelCooldownUntilRef.current = {
        ...channelCooldownUntilRef.current,
        [channelId]: until,
      };
      setChannelCooldownUntil((prev) => ({...prev, [channelId]: until}));

      const prevTimer = cooldownTimersRef.current.get(channelId);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }
      const timerId = window.setTimeout(() => {
        cooldownTimersRef.current.delete(channelId);
        const currentUntil = channelCooldownUntilRef.current[channelId] || 0;
        if (currentUntil <= Date.now()) {
          const nextRef = {...channelCooldownUntilRef.current};
          delete nextRef[channelId];
          channelCooldownUntilRef.current = nextRef;
          setChannelCooldownUntil((prev) => {
            if (!(channelId in prev)) return prev;
            const next = {...prev};
            delete next[channelId];
            return next;
          });
        }
      }, POST_HANGUP_COOLDOWN_MS + 80);
      cooldownTimersRef.current.set(channelId, timerId);

      // Cancel any queued native action targeting this channel
      if (
        pendingNativeActionRef.current &&
        (!pendingNativeActionRef.current.channelId ||
          pendingNativeActionRef.current.channelId === channelId)
      ) {
        pendingNativeActionRef.current = null;
      }

      // Optimistically clear local active call entry immediately so incomingCall never flashes
      if (options?.optimisticRemove !== false) {
        if (channelId in activeCallsByChannelRef.current) {
          const nextRef = {...activeCallsByChannelRef.current};
          delete nextRef[channelId];
          activeCallsByChannelRef.current = nextRef;
        }
        setActiveCallsByChannel((prev) => {
          if (!(channelId in prev)) return prev;
          const next = {...prev};
          delete next[channelId];
          return next;
        });
      }
    },
    [],
  );

  const canScreenShare = useMemo(() => {
    if (typeof navigator === 'undefined') return false;
    const {isNativeAndroid} = detectNativeRuntime();
    if (isNativeAndroid) return false;
    const coarsePointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches &&
      window.innerWidth < 900;
    if (coarsePointer) return false;
    return typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  }, []);

  const currentCall = useMemo(() => {
    if (!currentCallChannelId) return null;
    return activeCallsByChannel[currentCallChannelId] || null;
  }, [activeCallsByChannel, currentCallChannelId]);

  // Authorize new DM incoming calls directly via allowedMemberIds even before channels list finishes syncing
  const incomingCall = useMemo(() => {
    if (!currentMember || currentCallChannelId) return null;
    const myId = currentMember.id;
    const channelById = new Map(channels.map((c) => [c.id, c]));

    const candidates = Object.values(activeCallsByChannel)
      .filter((call) => {
        const ch = channelById.get(call.channelId);
        const accessible =
          call.channelType === 'dm'
            ? Boolean(call.allowedMemberIds?.includes(myId)) ||
              Boolean(ch && isChannelAccessibleToMember(ch, myId))
            : true;
        if (!accessible) return false;
        if (call.participants.length === 0) return false;
        if (call.participants.some((p) => p.memberId === myId)) return false;
        const dismissKey = `${call.channelId}:${call.startedAt}`;
        if (dismissedCallKeys[dismissKey]) return false;
        if (isCallBlockedOrTombstoned(call)) return false;
        return true;
      })
      .sort((a, b) => b.startedAt - a.startedAt);

    return candidates[0] || null;
  }, [
    activeCallsByChannel,
    channelCooldownUntil,
    channels,
    currentCallChannelId,
    currentMember,
    dismissedCallKeys,
    isCallBlockedOrTombstoned,
  ]);

  const incomingCallKey = incomingCall ? `${incomingCall.channelId}:${incomingCall.startedAt}` : null;
  const isIncomingModalHidden = Boolean(incomingCallKey && hiddenIncomingKey === incomingCallKey);

  const hideIncomingModal = useCallback(() => {
    if (incomingCallKey) {
      setHiddenIncomingKey(incomingCallKey);
    }
  }, [incomingCallKey]);

  const showIncomingModal = useCallback(() => {
    setHiddenIncomingKey(null);
  }, []);

  useEffect(() => {
    if (hiddenIncomingKey && hiddenIncomingKey !== incomingCallKey) {
      setHiddenIncomingKey(null);
    }
  }, [hiddenIncomingKey, incomingCallKey]);

  const sendSignalToPeer = useCallback(
    async (channelId: string, toMemberId: string, kind: CallSignalKind, data: unknown) => {
      const me = currentMemberRef.current;
      if (!me || !toMemberId || toMemberId === me.id) return;
      if (isCloudModeRef.current) {
        const hhId = householdIdRef.current;
        if (!hhId) return;
        try {
          await sendCloudCallSignal({
            householdId: hhId,
            channelId,
            fromMemberId: me.id,
            toMemberId,
            kind,
            data,
          });
        } catch {
          // Non-fatal signal failure
        }
        return;
      }
      sendWsJsonRef.current({
        type: 'call:signal',
        channelId,
        toMemberId,
        kind,
        data,
      });
    },
    [],
  );

  const publishMediaState = useCallback(
    async (channelId: string, patch: {muted?: boolean; cameraOff?: boolean; screenSharing?: boolean}) => {
      const me = currentMemberRef.current;
      if (!me) return;
      if (isCloudModeRef.current) {
        const hhId = householdIdRef.current;
        if (!hhId) return;
        try {
          await updateCloudCallMedia({
            householdId: hhId,
            channelId,
            memberId: me.id,
            ...patch,
          });
        } catch {
          // Non-fatal media state sync failure
        }
        return;
      }
      sendWsJsonRef.current({
        type: 'call:media',
        channelId,
        ...patch,
      });
    },
    [],
  );

  const recomputeConnectionState = useCallback(() => {
    if (!currentCallChannelIdRef.current) {
      setConnectionState('idle');
      return;
    }
    if (peersRef.current.size === 0) {
      setConnectionState('ringing');
      return;
    }
    for (const entry of peersRef.current.values()) {
      const state = entry.pc.connectionState;
      const iceState = entry.pc.iceConnectionState;
      if (state === 'connected' || iceState === 'connected' || iceState === 'completed') {
        setConnectionState('connected');
        return;
      }
    }
    setConnectionState('connecting');
  }, []);

  // Safe snapshot-then-close teardown for a single peer
  const closePeer = useCallback(
    (peerId: string) => {
      const entry = peersRef.current.get(peerId);
      peersRef.current.delete(peerId);
      initiatedPeerIdsRef.current.delete(peerId);

      setRemoteStreams((prev) => {
        if (!(peerId in prev)) return prev;
        const next = {...prev};
        delete next[peerId];
        return next;
      });

      if (entry) {
        if (entry.disconnectTimer !== undefined) {
          window.clearTimeout(entry.disconnectTimer);
          entry.disconnectTimer = undefined;
        }
        try {
          entry.pc.onicecandidate = null;
          entry.pc.ontrack = null;
          entry.pc.onconnectionstatechange = null;
          entry.pc.oniceconnectionstatechange = null;
          entry.pc.close();
        } catch {
          // Ignore close errors
        }
      }
      recomputeConnectionState();
    },
    [recomputeConnectionState],
  );

  // Crash-free ordered teardown: clear UI state first so renderers detach, bump generation, snapshot & null refs, then dispose tracks & PCs
  const stopAllMediaAndPeers = useCallback(() => {
    stopRingtone();
    sessionGenerationRef.current += 1;
    joiningCallRef.current = false;
    setIsJoiningCall(false);

    if (watchdogTimerRef.current !== null) {
      window.clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }

    const unsubSignals = signalUnsubRef.current;
    signalUnsubRef.current = null;
    if (unsubSignals) {
      try {
        unsubSignals();
      } catch {
        // Ignore unsubscribe error
      }
    }

    pendingEarlySignalsRef.current = [];
    initiatedPeerIdsRef.current.clear();

    // Snapshot & null refs first
    const peerSnapshot = Array.from(peersRef.current.values());
    peersRef.current.clear();
    const screenSnapshot = screenStreamRef.current;
    screenStreamRef.current = null;
    const camTrackSnapshot = cameraTrackRef.current;
    cameraTrackRef.current = null;
    const localSnapshot = localStreamRef.current;
    localStreamRef.current = null;
    hadRemotePeerRef.current = false;
    hadRemoteParticipantRef.current = false;
    callConfirmedInSnapshotRef.current = false;

    // Immediately clear React UI state so <video>/<audio> elements detach cleanly first
    setLocalStream(null);
    setRemoteStreams({});
    setIsScreenSharing(false);
    setCameraOff(true);
    setMuted(false);
    setConnectionState('idle');

    // Dispose in strict order: disable & stop tracks -> null handlers & close PeerConnections
    if (screenSnapshot) {
      for (const track of screenSnapshot.getTracks()) {
        try {
          track.enabled = false;
          track.stop();
        } catch {
          // Ignore stop errors
        }
      }
    }
    if (camTrackSnapshot) {
      try {
        camTrackSnapshot.enabled = false;
        camTrackSnapshot.stop();
      } catch {
        // Ignore stop errors
      }
    }
    if (localSnapshot) {
      for (const track of localSnapshot.getTracks()) {
        try {
          track.enabled = false;
          track.stop();
        } catch {
          // Ignore stop errors
        }
      }
    }

    for (const entry of peerSnapshot) {
      if (entry.disconnectTimer !== undefined) {
        window.clearTimeout(entry.disconnectTimer);
        entry.disconnectTimer = undefined;
      }
      try {
        entry.pc.onicecandidate = null;
        entry.pc.ontrack = null;
        entry.pc.onconnectionstatechange = null;
        entry.pc.oniceconnectionstatechange = null;
        entry.pc.close();
      } catch {
        // Ignore close errors
      }
    }
  }, []);

  const endActiveCallFromRemote = useCallback(
    (alsoNotifyBackend = false) => {
      const chId = currentCallChannelIdRef.current;
      const me = currentMemberRef.current;
      if (!chId) return;

      const existingCall = activeCallsByChannelRef.current[chId] || null;
      recordEndedCallAndCooldown(chId, existingCall, {optimisticRemove: true});
      lastRingingCallRef.current = null;

      currentCallChannelIdRef.current = null;
      setCurrentCallChannelId(null);
      setIsMinimized(false);
      setCallStartedAt(null);
      setCallError(null);
      cancelIncomingCallNotification();
      stopAllMediaAndPeers();
      playCallEndedTone();

      if (alsoNotifyBackend && me) {
        if (isCloudModeRef.current) {
          const hhId = householdIdRef.current;
          if (hhId) {
            void leaveCloudCall({householdId: hhId, channelId: chId, memberId: me.id});
          }
        } else {
          sendWsJsonRef.current({type: 'call:leave', channelId: chId});
        }
      }
    },
    [recordEndedCallAndCooldown, stopAllMediaAndPeers],
  );

  const createOfferForPeer = useCallback(
    async (
      channelId: string,
      peerId: string,
      entry: PeerConnectionEntry,
      options?: {iceRestart?: boolean; kind?: 'offer' | 'renegotiate'},
    ) => {
      const generation = entry.generation;
      if (generation !== sessionGenerationRef.current) return;
      if (entry.makingOffer || entry.pc.signalingState === 'closed') return;

      entry.makingOffer = true;
      try {
        const offer = await entry.pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
          iceRestart: Boolean(options?.iceRestart),
        });
        if (generation !== sessionGenerationRef.current || isPeerClosed(entry.pc)) {
          return;
        }
        await entry.pc.setLocalDescription(offer);
        if (generation !== sessionGenerationRef.current) return;
        await sendSignalToPeer(channelId, peerId, options?.kind || 'offer', {
          type: offer.type,
          sdp: offer.sdp,
        });
      } catch {
        // Ignore transient offer failure
      } finally {
        entry.makingOffer = false;
      }
    },
    [sendSignalToPeer],
  );

  const ensurePeerConnection = useCallback(
    (channelId: string, peerId: string): PeerConnectionEntry => {
      const existing = peersRef.current.get(peerId);
      if (existing && existing.generation === sessionGenerationRef.current) {
        return existing;
      }

      const generation = sessionGenerationRef.current;
      const pc = new RTCPeerConnection(
        isCloudModeRef.current ? CLOUD_RTC_CONFIG : HOME_RTC_CONFIG,
      );
      const remoteStream = new MediaStream();
      const entry: PeerConnectionEntry = {
        pc,
        generation,
        pendingIce: [],
        remoteStream,
        makingOffer: false,
        signalQueue: Promise.resolve(),
      };
      peersRef.current.set(peerId, entry);

      // Attach current local audio & video tracks; if audio-only, add Unified Plan recvonly video transceiver
      const stream = localStreamRef.current;
      let hasLocalVideoTrack = false;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
          if (track.kind === 'video') hasLocalVideoTrack = true;
        }
      }
      if (!hasLocalVideoTrack) {
        try {
          pc.addTransceiver('video', {direction: 'recvonly'});
        } catch {
          // Ignore if addTransceiver is unsupported
        }
      }
      applyVideoCodecPreferences(pc);

      pc.onicecandidate = (evt) => {
        if (generation !== sessionGenerationRef.current) return;
        if (evt.candidate && evt.candidate.candidate) {
          void sendSignalToPeer(channelId, peerId, 'ice', {
            candidate: evt.candidate.candidate,
            sdpMid: evt.candidate.sdpMid ?? null,
            sdpMLineIndex: evt.candidate.sdpMLineIndex ?? 0,
          });
        }
      };

      pc.ontrack = (evt) => {
        if (generation !== sessionGenerationRef.current) return;
        const incomingStreams = evt.streams;
        if (incomingStreams && incomingStreams[0]) {
          for (const track of incomingStreams[0].getTracks()) {
            if (!entry.remoteStream.getTracks().some((t) => t.id === track.id)) {
              entry.remoteStream.addTrack(track);
            }
          }
        } else if (evt.track) {
          if (!entry.remoteStream.getTracks().some((t) => t.id === evt.track.id)) {
            entry.remoteStream.addTrack(evt.track);
          }
        }
        const refreshed = new MediaStream(entry.remoteStream.getTracks());
        entry.remoteStream = refreshed;
        setRemoteStreams((prev) => ({...prev, [peerId]: refreshed}));
      };

      const handlePeerStateUpdate = () => {
        if (generation !== sessionGenerationRef.current) return;
        const connState = pc.connectionState;
        const iceState = pc.iceConnectionState;

        if (connState === 'connected' || iceState === 'connected' || iceState === 'completed') {
          if (entry.disconnectTimer !== undefined) {
            window.clearTimeout(entry.disconnectTimer);
            entry.disconnectTimer = undefined;
          }
          stopRingtone();
          if (!hadRemotePeerRef.current) {
            hadRemotePeerRef.current = true;
            playCallConnectedTone();
          }
        } else if (connState === 'failed' || iceState === 'failed') {
          if (entry.disconnectTimer !== undefined) {
            window.clearTimeout(entry.disconnectTimer);
            entry.disconnectTimer = undefined;
          }
          const me = currentMemberRef.current;
          if (me && me.id < peerId && currentCallChannelIdRef.current === channelId) {
            void createOfferForPeer(channelId, peerId, entry, {
              iceRestart: true,
              kind: 'renegotiate',
            });
          }
        } else if (connState === 'disconnected' || iceState === 'disconnected') {
          const me = currentMemberRef.current;
          if (
            entry.disconnectTimer === undefined &&
            me &&
            me.id < peerId &&
            currentCallChannelIdRef.current === channelId
          ) {
            entry.disconnectTimer = window.setTimeout(() => {
              entry.disconnectTimer = undefined;
              if (generation !== sessionGenerationRef.current) return;
              if (
                currentCallChannelIdRef.current === channelId &&
                peersRef.current.get(peerId) === entry &&
                (entry.pc.connectionState === 'disconnected' ||
                  entry.pc.connectionState === 'failed' ||
                  entry.pc.iceConnectionState === 'disconnected' ||
                  entry.pc.iceConnectionState === 'failed')
              ) {
                void createOfferForPeer(channelId, peerId, entry, {
                  iceRestart: true,
                  kind: 'renegotiate',
                });
              }
            }, 3500);
          }
        }

        recomputeConnectionState();
      };

      pc.onconnectionstatechange = handlePeerStateUpdate;
      pc.oniceconnectionstatechange = handlePeerStateUpdate;
      recomputeConnectionState();

      return entry;
    },
    [createOfferForPeer, recomputeConnectionState, sendSignalToPeer],
  );

  // Serialize incoming WebRTC signals per peer and buffer any early signals arriving during join handshake
  const handleIncomingSignal = useCallback(
    (signal: CallSignalPayload) => {
      const activeChId = currentCallChannelIdRef.current;
      const me = currentMemberRef.current;
      if (!activeChId || !me) return;
      if (signal.channelId !== activeChId) return;
      if (signal.toMemberId !== me.id || signal.fromMemberId === me.id) return;

      if (joiningCallRef.current) {
        pendingEarlySignalsRef.current.push(signal);
        return;
      }

      const generation = sessionGenerationRef.current;
      const peerId = signal.fromMemberId;
      const entry = ensurePeerConnection(activeChId, peerId);

      entry.signalQueue = entry.signalQueue
        .then(async () => {
          if (
            generation !== sessionGenerationRef.current ||
            currentCallChannelIdRef.current !== activeChId ||
            peersRef.current.get(peerId) !== entry
          ) {
            return;
          }
          const {pc} = entry;
          if (pc.signalingState === 'closed') return;

          if (signal.kind === 'offer' || signal.kind === 'renegotiate') {
            const desc = signal.data as RTCSessionDescriptionInit;
            if (!desc?.sdp) return;

            // Glare resolution: smaller UID initiates; larger UID is polite peer and rolls back on collision
            const isPolite = me.id > peerId;
            const offerCollision = entry.makingOffer || pc.signalingState !== 'stable';
            if (offerCollision && !isPolite) {
              return;
            }
            if (offerCollision && isPolite) {
              await pc.setLocalDescription({type: 'rollback'});
              if (generation !== sessionGenerationRef.current) return;
            }

            await pc.setRemoteDescription(new RTCSessionDescription({type: 'offer', sdp: desc.sdp}));
            if (generation !== sessionGenerationRef.current || isPeerClosed(pc)) return;

            applyVideoCodecPreferences(pc);

            while (entry.pendingIce.length > 0) {
              const candidate = entry.pendingIce.shift();
              if (candidate) {
                await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
              }
            }

            const answer = await pc.createAnswer();
            if (generation !== sessionGenerationRef.current || isPeerClosed(pc)) return;
            await pc.setLocalDescription(answer);
            if (generation !== sessionGenerationRef.current) return;
            await sendSignalToPeer(activeChId, peerId, 'answer', {
              type: answer.type,
              sdp: answer.sdp,
            });
            return;
          }

          if (signal.kind === 'answer') {
            const desc = signal.data as RTCSessionDescriptionInit;
            if (!desc?.sdp || pc.signalingState !== 'have-local-offer') return;
            await pc.setRemoteDescription(new RTCSessionDescription({type: 'answer', sdp: desc.sdp}));
            if (generation !== sessionGenerationRef.current || isPeerClosed(pc)) return;
            while (entry.pendingIce.length > 0) {
              const candidate = entry.pendingIce.shift();
              if (candidate) {
                await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
              }
            }
            return;
          }

          if (signal.kind === 'ice') {
            const candidate = signal.data as RTCIceCandidateInit;
            if (!candidate?.candidate) return;
            if (pc.remoteDescription && pc.remoteDescription.type) {
              await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
            } else {
              entry.pendingIce.push(candidate);
            }
          }
        })
        .catch(() => {
          // Keep the per-peer queue alive even if a single signal fails
        });
    },
    [ensurePeerConnection, sendSignalToPeer],
  );

  // Sync peer mesh against a call session snapshot (gated while joiningCallRef.current === true)
  const syncPeerMesh = useCallback(
    (channelId: string, call: ActiveCallInfo) => {
      if (joiningCallRef.current) return;
      const me = currentMemberRef.current;
      if (!me || currentCallChannelIdRef.current !== channelId) return;

      const myId = me.id;
      const remoteParticipantIds = new Set(
        call.participants.filter((p) => p.memberId !== myId).map((p) => p.memberId),
      );

      if (remoteParticipantIds.size > 0) {
        hadRemoteParticipantRef.current = true;
        stopRingtone();
      } else if (hadRemoteParticipantRef.current) {
        // Only one person remains after others hung up — auto-end cleanly on this side too
        endActiveCallFromRemote(true);
        return;
      }

      // Close peers who left
      for (const peerId of Array.from(peersRef.current.keys())) {
        if (!remoteParticipantIds.has(peerId)) {
          closePeer(peerId);
        }
      }

      // Connect to new peers (smaller UID initiates SDP offer; deduplicated via initiatedPeerIdsRef)
      for (const peerId of remoteParticipantIds) {
        const entry = ensurePeerConnection(channelId, peerId);
        if (myId < peerId && !initiatedPeerIdsRef.current.has(peerId)) {
          initiatedPeerIdsRef.current.add(peerId);
          void createOfferForPeer(channelId, peerId, entry, {kind: 'offer'});
        }
      }
    },
    [closePeer, createOfferForPeer, endActiveCallFromRemote, ensurePeerConnection],
  );

  // Start a single 5-second connection watchdog that sends one renegotiate offer if peers are still connecting
  const armConnectionWatchdog = useCallback(
    (channelId: string, generation: number) => {
      if (watchdogTimerRef.current !== null) {
        window.clearTimeout(watchdogTimerRef.current);
      }
      watchdogTimerRef.current = window.setTimeout(() => {
        watchdogTimerRef.current = null;
        if (
          generation !== sessionGenerationRef.current ||
          currentCallChannelIdRef.current !== channelId ||
          joiningCallRef.current
        ) {
          return;
        }
        const me = currentMemberRef.current;
        if (!me) return;
        for (const [peerId, entry] of peersRef.current.entries()) {
          const cState = entry.pc.connectionState;
          const iState = entry.pc.iceConnectionState;
          if (cState === 'connected' || iState === 'connected' || iState === 'completed') {
            continue;
          }
          if (me.id < peerId || !entry.pc.remoteDescription) {
            void createOfferForPeer(channelId, peerId, entry, {
              iceRestart: true,
              kind: 'renegotiate',
            });
          }
        }
      }, CONNECTION_WATCHDOG_MS);
    },
    [createOfferForPeer],
  );

  // Keep Cloud Sync call document fresh while participating (every 20_000 ms)
  useEffect(() => {
    if (!isCloudMode || !householdId || !currentCallChannelId) return;
    const timer = window.setInterval(() => {
      void heartbeatCloudCall({householdId, channelId: currentCallChannelId});
    }, HEARTBEAT_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [isCloudMode, householdId, currentCallChannelId]);

  // Self-heal orphaned currentCallChannelId if a call vanished while we were still pointed at it
  useEffect(() => {
    if (!currentCallChannelId) return;
    if (activeCallsByChannel[currentCallChannelId]) return;
    if (joiningCallRef.current) return;

    if (callConfirmedInSnapshotRef.current || hadRemoteParticipantRef.current) {
      endActiveCallFromRemote(false);
      return;
    }

    const elapsed = Date.now() - callJoinedAtRef.current;
    const waitMs = Math.max(1200, POST_JOIN_GRACE_MS - elapsed);
    const timer = window.setTimeout(() => {
      const activeId = currentCallChannelIdRef.current;
      if (
        activeId &&
        !joiningCallRef.current &&
        !activeCallsByChannelRef.current[activeId]
      ) {
        endActiveCallFromRemote(false);
      }
    }, waitMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [activeCallsByChannel, currentCallChannelId, endActiveCallFromRemote]);

  // Synchronize peer connections whenever participant list in current call changes (gated during join handshake)
  useEffect(() => {
    if (!currentCallChannelId || !currentMember || joiningCallRef.current) return;
    const call = activeCallsByChannel[currentCallChannelId];
    if (!call) return;
    syncPeerMesh(currentCallChannelId, call);
  }, [activeCallsByChannel, currentCallChannelId, currentMember, syncPeerMesh]);

  // Keep Android screen awake while ringing or in an active call
  useEffect(() => {
    const keepAwake = Boolean(currentCallChannelId || incomingCall);
    setNativeCallWakeLock(keepAwake);
    return () => {
      setNativeCallWakeLock(false);
    };
  }, [currentCallChannelId, incomingCall]);

  // Incoming ringtone, vibration, heads-up Android call notification, and missed-call alert lifecycle
  useEffect(() => {
    if (incomingCall && !currentCallChannelId) {
      startRingtone('incoming');
      lastRingingCallRef.current = incomingCall;
      const callKey = `${incomingCall.channelId}:${incomingCall.startedAt}`;
      if (notifiedIncomingKeyRef.current !== callKey) {
        notifiedIncomingKeyRef.current = callKey;
        const callerName =
          incomingCall.startedByName ||
          incomingCall.participants[0]?.memberName ||
          'Family member';
        const callKind = incomingCall.mode === 'video' ? 'video' : 'voice';
        const title =
          incomingCall.channelType === 'dm'
            ? `${callerName} is calling`
            : `${callerName} · ${incomingCall.channelName}`;
        const body = `Incoming ${callKind} call on Howl — tap Answer or open to join`;
        void dispatchIncomingCallNotification({
          title,
          body,
          channelId: incomingCall.channelId,
          mode: incomingCall.mode,
          onWebClick: (chId) => {
            setHiddenIncomingKey(null);
            onOpenChannelRef.current?.(chId);
          },
        });
      }
      return () => {
        stopRingtone();
      };
    }

    stopRingtone();
    cancelIncomingCallNotification();
    notifiedIncomingKeyRef.current = null;

    const prevCall = lastRingingCallRef.current;
    if (prevCall) {
      lastRingingCallRef.current = null;
      const prevKey = `${prevCall.channelId}:${prevCall.startedAt}`;
      if (!currentCallChannelId && handledCallKeyRef.current !== prevKey) {
        const callerName =
          prevCall.startedByName || prevCall.participants[0]?.memberName || 'Family member';
        const callKind = prevCall.mode === 'video' ? 'video' : 'voice';
        void dispatchMissedCallNotification({
          title: `Missed ${callKind} call from ${callerName}`,
          body:
            prevCall.channelType === 'dm'
              ? 'Tap to open chat and call back'
              : `In ${prevCall.channelName} — tap to open`,
          channelId: prevCall.channelId,
          onWebClick: (chId) => onOpenChannelRef.current?.(chId),
        });
      }
    }
  }, [incomingCall, currentCallChannelId]);

  const acquireCameraStreamWithFallback = useCallback(
    async (
      desiredFacing: 'user' | 'environment',
      audioConstraints: MediaTrackConstraints | false,
    ): Promise<MediaStream> => {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: getPrimaryVideoConstraints(desiredFacing),
        });
      } catch {
        return await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: getFallbackVideoConstraints(desiredFacing),
        });
      }
    },
    [],
  );

  const acquireLocalMedia = useCallback(
    async (mode: CallMediaMode, desiredFacing: 'user' | 'environment' = 'user') => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('Voice and video calling is not supported on this browser.');
      }

      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };

      if (mode === 'video') {
        try {
          const stream = await acquireCameraStreamWithFallback(desiredFacing, audioConstraints);
          return {stream, hasVideo: stream.getVideoTracks().length > 0};
        } catch {
          // Graceful fallback to audio-only if camera fails on a device without camera permission
          const audioOnly = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraints,
            video: false,
          });
          onNotice?.('Camera was unavailable — joined with voice only.');
          return {stream: audioOnly, hasVideo: false};
        }
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
      return {stream, hasVideo: false};
    },
    [acquireCameraStreamWithFallback, onNotice],
  );

  const leaveCall = useCallback(
    async (playTone = true) => {
      const chId = currentCallChannelIdRef.current;
      const me = currentMemberRef.current;
      const existingCall = chId ? activeCallsByChannelRef.current[chId] || null : null;

      // Synchronously tombstone this call & start 5-second temporary cooldown BEFORE clearing currentCallChannelId
      if (chId) {
        recordEndedCallAndCooldown(chId, existingCall, {
          optimisticRemove: !existingCall || existingCall.participants.length <= 2,
        });
      }
      lastRingingCallRef.current = null;

      // Clear UI call state immediately before disposing PeerConnections/tracks
      currentCallChannelIdRef.current = null;
      setCurrentCallChannelId(null);
      setIsMinimized(false);
      setCallStartedAt(null);
      setCallError(null);
      cancelIncomingCallNotification();

      stopAllMediaAndPeers();
      if (playTone && chId) {
        playCallEndedTone();
      }

      if (!chId || !me) return;

      if (isCloudModeRef.current) {
        const hhId = householdIdRef.current;
        if (hhId) {
          await leaveCloudCall({householdId: hhId, channelId: chId, memberId: me.id});
        }
      } else {
        sendWsJsonRef.current({type: 'call:leave', channelId: chId});
      }
    },
    [recordEndedCallAndCooldown, stopAllMediaAndPeers],
  );

  // Race-free call start/join sequence matching Datapad:
  // 1) Stop ringtone & cancel notification, set joiningCallRef = true, clear buffers & bump generation
  // 2) Await local media BEFORE touching Firestore
  // 3) Attach Firestore signal listener BEFORE startOrJoinCloudCall (buffering early signals)
  // 4) After join succeeds: set joiningCallRef = false, sync mesh, drain early signals, arm 5s watchdog
  const startOrJoinCall = useCallback(
    async (channel: Channel, mode: CallMediaMode) => {
      const me = currentMemberRef.current;
      if (!me) return;
      if (!isChannelAccessibleToMember(channel, me.id)) {
        setCallError('You do not have access to call this conversation.');
        return;
      }

      // Single-flight guard: ignore duplicate taps while a join handshake is already underway
      if (joiningCallRef.current) {
        return;
      }

      // If already in this call, simply expand it
      if (currentCallChannelIdRef.current === channel.id) {
        setIsMinimized(false);
        return;
      }

      // Temporary 5-second post-hang-up block on this channel so teardown finishes cleanly
      const cooldownEnd = channelCooldownUntilRef.current[channel.id] || 0;
      if (cooldownEnd > Date.now()) {
        return;
      }

      // Leave any existing call first
      if (currentCallChannelIdRef.current) {
        await leaveCall(false);
      }

      const existing = activeCallsByChannelRef.current[channel.id];
      if (
        existing &&
        existing.participants.length >= MAX_CALL_PARTICIPANTS &&
        !existing.participants.some((p) => p.memberId === me.id)
      ) {
        const msg = `Calls support up to ${MAX_CALL_PARTICIPANTS} family members at once.`;
        setCallError(msg);
        onNotice?.(msg);
        return;
      }

      if (existing) {
        handledCallKeyRef.current = `${existing.channelId}:${existing.startedAt}`;
      }

      // Step 1: Stop ringtone/notification, enter join gate, reset buffers & generation
      setCallError(null);
      setHiddenIncomingKey(null);
      stopRingtone();
      cancelIncomingCallNotification();
      joiningCallRef.current = true;
      setIsJoiningCall(true);
      hadRemoteParticipantRef.current = false;
      callConfirmedInSnapshotRef.current = false;
      pendingEarlySignalsRef.current = [];
      initiatedPeerIdsRef.current.clear();
      sessionGenerationRef.current += 1;
      const myGeneration = sessionGenerationRef.current;
      callJoinedAtRef.current = Date.now();

      try {
        // Step 2: Acquire local media COMPLETELY before touching Firestore or creating PeerConnections
        const {stream, hasVideo} = await acquireLocalMedia(mode, 'user');
        if (myGeneration !== sessionGenerationRef.current) {
          for (const t of stream.getTracks()) {
            try {
              t.stop();
            } catch {
              // Ignore
            }
          }
          return;
        }

        localStreamRef.current = stream;
        cameraTrackRef.current = stream.getVideoTracks()[0] || null;
        setLocalStream(stream);
        setMuted(false);
        setCameraOff(!hasVideo);
        setFacingMode('user');
        setIsScreenSharing(false);
        setIsMinimized(false);
        setCallStartedAt(Date.now());
        setCurrentCallChannelId(channel.id);
        currentCallChannelIdRef.current = channel.id;

        const isStartingNewCall = !existing || existing.participants.length === 0;
        setConnectionState(isStartingNewCall ? 'ringing' : 'connecting');
        if (isStartingNewCall) {
          startRingtone('outgoing');
        }

        const effectiveMode: CallMediaMode = hasVideo ? 'video' : mode;
        let joinedCall: ActiveCallInfo;

        if (isCloudModeRef.current) {
          const hhId = householdIdRef.current;
          if (!hhId) throw new Error('Cloud household is not connected.');

          // Step 3: Attach Firestore signals listener BEFORE calling startOrJoinCloudCall
          if (signalUnsubRef.current) {
            try {
              signalUnsubRef.current();
            } catch {
              // Ignore
            }
            signalUnsubRef.current = null;
          }
          signalUnsubRef.current = subscribeCloudCallSignals(hhId, channel.id, me.id, (signal) => {
            if (myGeneration !== sessionGenerationRef.current) return;
            handleIncomingSignal(signal);
          });

          joinedCall = await startOrJoinCloudCall({
            householdId: hhId,
            channel,
            member: me,
            mode: effectiveMode,
            muted: false,
            cameraOff: !hasVideo,
          });
          if (myGeneration !== sessionGenerationRef.current) return;
          callJoinedAtRef.current = Date.now();
          setActiveCallsByChannel((prev) => ({...prev, [channel.id]: joinedCall}));
        } else {
          const sent = sendWsJsonRef.current({
            type: existing ? 'call:join' : 'call:start',
            channelId: channel.id,
            mode: effectiveMode,
            muted: false,
            cameraOff: !hasVideo,
          });
          if (!sent) {
            throw new Error('Home Server connection is offline. Reconnect to start a call.');
          }
          joinedCall = existing
            ? {
                ...existing,
                mode: effectiveMode === 'video' ? 'video' : existing.mode,
                participants: [
                  ...existing.participants.filter((p) => p.memberId !== me.id),
                  {
                    memberId: me.id,
                    memberName: me.name,
                    memberTone: me.tone,
                    joinedAt: Date.now(),
                    muted: false,
                    cameraOff: !hasVideo,
                    screenSharing: false,
                  },
                ],
              }
            : {
                channelId: channel.id,
                channelName: channel.name,
                channelType: channel.type,
                mode: effectiveMode,
                startedById: me.id,
                startedByName: me.name,
                startedAt: Date.now(),
                participants: [
                  {
                    memberId: me.id,
                    memberName: me.name,
                    memberTone: me.tone,
                    joinedAt: Date.now(),
                    muted: false,
                    cameraOff: !hasVideo,
                    screenSharing: false,
                  },
                ],
              };
          setActiveCallsByChannel((prev) => ({...prev, [channel.id]: joinedCall}));
        }

        // Step 4: Release join gate, sync peer mesh immediately, drain early buffered signals, arm 5s watchdog
        joiningCallRef.current = false;
        setIsJoiningCall(false);
        syncPeerMesh(channel.id, joinedCall);

        const buffered = pendingEarlySignalsRef.current.splice(0);
        for (const sig of buffered) {
          handleIncomingSignal(sig);
        }

        armConnectionWatchdog(channel.id, myGeneration);
      } catch (err) {
        console.warn('[Howl Call] startOrJoinCall failed:', err);
        currentCallChannelIdRef.current = null;
        setCurrentCallChannelId(null);
        setCallStartedAt(null);
        stopAllMediaAndPeers();
        const message = mapMediaError(err);
        setCallError(message);
        onNotice?.(message);
      } finally {
        if (myGeneration === sessionGenerationRef.current) {
          joiningCallRef.current = false;
          setIsJoiningCall(false);
        }
      }
    },
    [
      acquireLocalMedia,
      armConnectionWatchdog,
      handleIncomingSignal,
      leaveCall,
      onNotice,
      stopAllMediaAndPeers,
      syncPeerMesh,
    ],
  );

  // Synthesize a fallback Channel object if Accept/Decline happens before the channels list finishes syncing
  const resolveIncomingChannel = useCallback((call: ActiveCallInfo): Channel => {
    const existingCh = channelsRef.current.find((c) => c.id === call.channelId);
    if (existingCh) return existingCh;
    const myId = currentMemberRef.current?.id;
    const fallbackParticipants = call.allowedMemberIds?.length
      ? call.allowedMemberIds
      : Array.from(
          new Set([
            ...call.participants.map((p) => p.memberId),
            ...(myId ? [myId] : []),
          ]),
        );
    return {
      id: call.channelId,
      type: call.channelType,
      name: call.channelName || call.startedByName || 'Call',
      description: '',
      defaultTtlSeconds: 0,
      participantIds: call.channelType === 'dm' ? fallbackParticipants : [],
      createdAt: call.startedAt,
      lastMessageAt: call.startedAt,
      lastMessagePreview: '',
      lastSenderName: call.startedByName || '',
      pinnedNote: null,
    };
  }, []);

  const acceptCallTarget = useCallback(
    async (target: ActiveCallInfo, mode: CallMediaMode) => {
      handledCallKeyRef.current = `${target.channelId}:${target.startedAt}`;
      setHiddenIncomingKey(null);
      stopRingtone();
      cancelIncomingCallNotification();
      const ch = resolveIncomingChannel(target);
      await startOrJoinCall(ch, mode);
    },
    [resolveIncomingChannel, startOrJoinCall],
  );

  const declineCallTarget = useCallback(
    async (target: ActiveCallInfo) => {
      recordEndedCallAndCooldown(target.channelId, target, {
        optimisticRemove: target.channelType === 'dm',
      });
      lastRingingCallRef.current = null;
      setHiddenIncomingKey(null);
      stopRingtone();
      cancelIncomingCallNotification();

      const ch = resolveIncomingChannel(target);

      if (isCloudModeRef.current) {
        const hhId = householdIdRef.current;
        if (hhId) {
          await declineCloudCall({householdId: hhId, channel: ch});
        }
      } else {
        sendWsJsonRef.current({type: 'call:decline', channelId: ch.id});
      }
    },
    [recordEndedCallAndCooldown, resolveIncomingChannel],
  );

  const acceptIncomingCall = useCallback(
    async (mode: CallMediaMode) => {
      if (!incomingCall || joiningCallRef.current) return;
      await acceptCallTarget(incomingCall, mode);
    },
    [acceptCallTarget, incomingCall],
  );

  const declineIncomingCall = useCallback(async () => {
    if (!incomingCall) return;
    await declineCallTarget(incomingCall);
  }, [declineCallTarget, incomingCall]);

  // Execute Answer / Decline / Open actions triggered from Android notification buttons & BroadcastReceiver
  const executeNativeCallAction = useCallback(
    (payload: NativeCallAction, targetCall: ActiveCallInfo) => {
      if (payload.action !== 'decline' && isCallBlockedOrTombstoned(targetCall)) {
        return;
      }
      if (payload.action === 'open') {
        setHiddenIncomingKey(null);
        onOpenChannelRef.current?.(targetCall.channelId);
        return;
      }
      if (payload.action === 'answer') {
        onOpenChannelRef.current?.(targetCall.channelId);
        void acceptCallTarget(targetCall, payload.mode || targetCall.mode);
        return;
      }
      if (payload.action === 'decline') {
        void declineCallTarget(targetCall);
      }
    },
    [acceptCallTarget, declineCallTarget, isCallBlockedOrTombstoned],
  );

  const handleNativeCallAction = useCallback(
    (payload: NativeCallAction) => {
      if (
        payload.action !== 'decline' &&
        payload.channelId &&
        (channelCooldownUntilRef.current[payload.channelId] || 0) > Date.now()
      ) {
        cancelIncomingCallNotification();
        return;
      }
      if (payload.action !== 'open') {
        stopRingtone();
      } else {
        setHiddenIncomingKey(null);
      }
      cancelIncomingCallNotification();
      const calls = activeCallsByChannelRef.current;
      const targetCall =
        (payload.channelId ? calls[payload.channelId] : undefined) ||
        Object.values(calls)[0] ||
        null;

      if (targetCall) {
        if (payload.action !== 'decline' && isCallBlockedOrTombstoned(targetCall)) {
          pendingNativeActionRef.current = null;
          return;
        }
        pendingNativeActionRef.current = null;
        executeNativeCallAction(payload, targetCall);
        return;
      }

      // Queue action briefly while Firestore hydrates after Android resumes from background
      pendingNativeActionRef.current = {...payload, receivedAt: Date.now()};
      if (payload.action !== 'decline' && payload.channelId) {
        onOpenChannelRef.current?.(payload.channelId);
      }
    },
    [executeNativeCallAction, isCallBlockedOrTombstoned],
  );

  // Fulfill queued native Android notification action as soon as the active call snapshot arrives
  useEffect(() => {
    const pending = pendingNativeActionRef.current;
    if (!pending) return;
    if (Date.now() - pending.receivedAt > NATIVE_ACTION_MAX_AGE_MS) {
      pendingNativeActionRef.current = null;
      return;
    }
    const targetCall =
      (pending.channelId ? activeCallsByChannel[pending.channelId] : undefined) || incomingCall;
    if (!targetCall) return;

    pendingNativeActionRef.current = null;
    executeNativeCallAction(pending, targetCall);
  }, [activeCallsByChannel, executeNativeCallAction, incomingCall]);

  // Manual reconnect trigger (forces fresh ICE restart renegotiation across all peers)
  const reconnectCall = useCallback(() => {
    const chId = currentCallChannelIdRef.current;
    if (!chId) return;
    for (const [peerId, entry] of peersRef.current.entries()) {
      void createOfferForPeer(chId, peerId, entry, {
        iceRestart: true,
        kind: 'renegotiate',
      });
    }
    onNotice?.('Reconnecting call audio and video…');
  }, [createOfferForPeer, onNotice]);

  // Upgrade audio-only recvonly video transceiver to sendrecv mid-call or swap active video tracks cleanly
  const replaceOrAddVideoTrackAcrossPeers = useCallback(
    async (newTrack: MediaStreamTrack | null) => {
      const chId = currentCallChannelIdRef.current;
      const stream = localStreamRef.current;
      const generation = sessionGenerationRef.current;
      if (!stream || !chId) return;

      for (const oldTrack of stream.getVideoTracks()) {
        stream.removeTrack(oldTrack);
      }
      if (newTrack) {
        stream.addTrack(newTrack);
      }

      const refreshedLocal = new MediaStream(stream.getTracks());
      localStreamRef.current = refreshedLocal;
      setLocalStream(refreshedLocal);

      for (const [peerId, entry] of peersRef.current.entries()) {
        if (generation !== sessionGenerationRef.current || entry.pc.signalingState === 'closed') {
          return;
        }
        const videoTransceiver = entry.pc
          .getTransceivers()
          .find(
            (t) =>
              t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video',
          );

        if (videoTransceiver) {
          const wasRecvOnly = videoTransceiver.direction === 'recvonly';
          if (newTrack) {
            if (videoTransceiver.direction !== 'sendrecv') {
              videoTransceiver.direction = 'sendrecv';
            }
            await videoTransceiver.sender.replaceTrack(newTrack).catch(() => {});
            applyVideoCodecPreferences(entry.pc);
            if (wasRecvOnly) {
              await createOfferForPeer(chId, peerId, entry, {kind: 'renegotiate'});
            }
          } else {
            await videoTransceiver.sender.replaceTrack(null).catch(() => {});
          }
        } else if (newTrack) {
          entry.pc.addTrack(newTrack, refreshedLocal);
          applyVideoCodecPreferences(entry.pc);
          await createOfferForPeer(chId, peerId, entry, {kind: 'renegotiate'});
        }
      }
    },
    [createOfferForPeer],
  );

  const toggleMute = useCallback(() => {
    const chId = currentCallChannelIdRef.current;
    const stream = localStreamRef.current;
    if (!chId || !stream) return;
    const nextMuted = !mutedRef.current;
    for (const track of stream.getAudioTracks()) {
      track.enabled = !nextMuted;
    }
    setMuted(nextMuted);
    void publishMediaState(chId, {muted: nextMuted});
  }, [publishMediaState]);

  const stopScreenShare = useCallback(async () => {
    const chId = currentCallChannelIdRef.current;
    if (screenStreamRef.current) {
      for (const track of screenStreamRef.current.getTracks()) {
        try {
          track.enabled = false;
          track.stop();
        } catch {
          // Ignore stop errors
        }
      }
      screenStreamRef.current = null;
    }
    setIsScreenSharing(false);

    if (!chId) return;
    const restoreCam =
      cameraTrackRef.current && cameraTrackRef.current.readyState === 'live' && !cameraOffRef.current
        ? cameraTrackRef.current
        : null;
    await replaceOrAddVideoTrackAcrossPeers(restoreCam);
    await publishMediaState(chId, {
      screenSharing: false,
      cameraOff: !restoreCam,
    });
  }, [publishMediaState, replaceOrAddVideoTrackAcrossPeers]);

  const toggleCamera = useCallback(async () => {
    const chId = currentCallChannelIdRef.current;
    const stream = localStreamRef.current;
    const generation = sessionGenerationRef.current;
    if (!chId || !stream) return;

    if (isScreenSharingRef.current) {
      await stopScreenShare();
      if (generation !== sessionGenerationRef.current) return;
    }

    const turningOn = cameraOffRef.current;
    if (!turningOn) {
      if (cameraTrackRef.current) {
        cameraTrackRef.current.enabled = false;
      }
      for (const t of stream.getVideoTracks()) {
        t.enabled = false;
      }
      setCameraOff(true);
      await publishMediaState(chId, {cameraOff: true});
      return;
    }

    if (cameraTrackRef.current && cameraTrackRef.current.readyState === 'live') {
      cameraTrackRef.current.enabled = true;
      if (!stream.getVideoTracks().some((t) => t.id === cameraTrackRef.current?.id)) {
        await replaceOrAddVideoTrackAcrossPeers(cameraTrackRef.current);
      } else {
        setLocalStream(new MediaStream(stream.getTracks()));
      }
      setCameraOff(false);
      await publishMediaState(chId, {cameraOff: false});
      return;
    }

    try {
      const videoStream = await acquireCameraStreamWithFallback(facingMode, false);
      if (generation !== sessionGenerationRef.current) {
        for (const t of videoStream.getTracks()) t.stop();
        return;
      }
      const newTrack = videoStream.getVideoTracks()[0];
      if (!newTrack) throw new Error('No camera video track available.');
      cameraTrackRef.current = newTrack;
      await replaceOrAddVideoTrackAcrossPeers(newTrack);
      setCameraOff(false);
      await publishMediaState(chId, {cameraOff: false});
    } catch (err) {
      const msg = mapMediaError(err);
      setCallError(msg);
      onNotice?.(msg);
    }
  }, [
    acquireCameraStreamWithFallback,
    facingMode,
    onNotice,
    publishMediaState,
    replaceOrAddVideoTrackAcrossPeers,
    stopScreenShare,
  ]);

  const flipCamera = useCallback(async () => {
    const chId = currentCallChannelIdRef.current;
    const generation = sessionGenerationRef.current;
    if (!chId || cameraOffRef.current || isScreenSharingRef.current) return;
    const nextFacing: 'user' | 'environment' = facingMode === 'user' ? 'environment' : 'user';
    try {
      if (cameraTrackRef.current) {
        cameraTrackRef.current.enabled = false;
        cameraTrackRef.current.stop();
      }
      const nextStream = await acquireCameraStreamWithFallback(nextFacing, false);
      if (generation !== sessionGenerationRef.current) {
        for (const t of nextStream.getTracks()) t.stop();
        return;
      }
      const newTrack = nextStream.getVideoTracks()[0];
      if (!newTrack) return;
      cameraTrackRef.current = newTrack;
      await replaceOrAddVideoTrackAcrossPeers(newTrack);
      setFacingMode(nextFacing);
    } catch {
      onNotice?.('Could not switch camera on this device.');
    }
  }, [acquireCameraStreamWithFallback, facingMode, onNotice, replaceOrAddVideoTrackAcrossPeers]);

  const toggleScreenShare = useCallback(async () => {
    const chId = currentCallChannelIdRef.current;
    const generation = sessionGenerationRef.current;
    if (!chId || !canScreenShare) return;

    if (isScreenSharingRef.current) {
      await stopScreenShare();
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: {frameRate: {ideal: 20, max: 30}},
        audio: false,
      });
      if (generation !== sessionGenerationRef.current) {
        for (const t of displayStream.getTracks()) t.stop();
        return;
      }
      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) return;
      screenStreamRef.current = displayStream;

      screenTrack.onended = () => {
        void stopScreenShare();
      };

      await replaceOrAddVideoTrackAcrossPeers(screenTrack);
      setIsScreenSharing(true);
      await publishMediaState(chId, {screenSharing: true, cameraOff: false});
    } catch (err) {
      const name = (err as {name?: string})?.name || '';
      if (name !== 'NotAllowedError' && name !== 'AbortError') {
        onNotice?.('Could not start screen sharing.');
      }
    }
  }, [canScreenShare, onNotice, publishMediaState, replaceOrAddVideoTrackAcrossPeers, stopScreenShare]);

  // Cloud Sync callback receiver — filters tombstoned/cooled-down calls and ends instantaneously once confirmed
  const setCloudCalls = useCallback(
    (callsByChannel: Record<string, ActiveCallInfo>) => {
      const activeId = currentCallChannelIdRef.current;
      const filtered: Record<string, ActiveCallInfo> = {};
      for (const [chId, call] of Object.entries(callsByChannel)) {
        if (chId !== activeId && isCallBlockedOrTombstoned(call)) {
          continue;
        }
        filtered[chId] = call;
      }

      setActiveCallsByChannel(filtered);
      if (!activeId || joiningCallRef.current) return;

      if (filtered[activeId]) {
        callConfirmedInSnapshotRef.current = true;
        return;
      }

      const withinPostJoinGrace =
        !callConfirmedInSnapshotRef.current &&
        !hadRemoteParticipantRef.current &&
        Date.now() - callJoinedAtRef.current < POST_JOIN_GRACE_MS;

      if (!withinPostJoinGrace) {
        endActiveCallFromRemote(false);
      }
    },
    [endActiveCallFromRemote, isCallBlockedOrTombstoned],
  );

  // Home Server WebSocket event receiver
  const handleWsCallEvent = useCallback(
    (event: WsServerEvent) => {
      const me = currentMemberRef.current;
      const channelById = new Map(channelsRef.current.map((c) => [c.id, c]));

      if (event.type === 'call:state') {
        const activeId = currentCallChannelIdRef.current;
        const next: Record<string, ActiveCallInfo> = {};
        for (const call of event.calls) {
          const ch = channelById.get(call.channelId);
          if (!ch || isChannelAccessibleToMember(ch, me?.id || null)) {
            if (call.participants.length > 0) {
              if (call.channelId !== activeId && isCallBlockedOrTombstoned(call)) {
                continue;
              }
              next[call.channelId] = call;
            }
          }
        }
        setActiveCallsByChannel(next);

        if (activeId && !joiningCallRef.current) {
          if (next[activeId]) {
            callConfirmedInSnapshotRef.current = true;
          } else if (callConfirmedInSnapshotRef.current || hadRemoteParticipantRef.current) {
            endActiveCallFromRemote(false);
          }
        }
        return;
      }

      if (event.type === 'call:updated') {
        const ch = channelById.get(event.channelId);
        if (ch && !isChannelAccessibleToMember(ch, me?.id || null)) return;

        const isCurrent = currentCallChannelIdRef.current === event.channelId;
        const blocked = Boolean(event.call && !isCurrent && isCallBlockedOrTombstoned(event.call));

        setActiveCallsByChannel((prev) => {
          const next = {...prev};
          if (!event.call || event.call.participants.length === 0 || blocked) {
            delete next[event.channelId];
          } else {
            next[event.channelId] = event.call;
          }
          return next;
        });

        if (!joiningCallRef.current && isCurrent) {
          if (!event.call || (me && !event.call.participants.some((p) => p.memberId === me.id))) {
            endActiveCallFromRemote(false);
          } else if (me) {
            callConfirmedInSnapshotRef.current = true;
            const remoteCount = event.call.participants.filter((p) => p.memberId !== me.id).length;
            if (remoteCount > 0) {
              hadRemoteParticipantRef.current = true;
            } else if (hadRemoteParticipantRef.current) {
              endActiveCallFromRemote(true);
            }
          }
        }
        return;
      }

      if (event.type === 'call:declined') {
        if (
          currentCallChannelIdRef.current === event.channelId &&
          event.memberId !== me?.id
        ) {
          onNotice?.(`${event.memberName} declined the call.`);
        }
        return;
      }

      if (event.type === 'call:signal') {
        handleIncomingSignal(event.signal);
      }
    },
    [endActiveCallFromRemote, handleIncomingSignal, isCallBlockedOrTombstoned, onNotice],
  );

  // Clean up calls when switching modes, signing out, closing tab, or unmounting
  useEffect(() => {
    if (!currentMember) {
      currentCallChannelIdRef.current = null;
      setCurrentCallChannelId(null);
      setActiveCallsByChannel({});
      setIsMinimized(false);
      setHiddenIncomingKey(null);
      setCallStartedAt(null);
      cancelIncomingCallNotification();
      setNativeCallWakeLock(false);
      stopAllMediaAndPeers();
    }
  }, [currentMember, stopAllMediaAndPeers]);

  useEffect(() => {
    const handleUnload = () => {
      const chId = currentCallChannelIdRef.current;
      const me = currentMemberRef.current;
      if (chId && me) {
        if (!isCloudModeRef.current) {
          sendWsJsonRef.current({type: 'call:leave', channelId: chId});
        } else if (householdIdRef.current) {
          void leaveCloudCall({
            householdId: householdIdRef.current,
            channelId: chId,
            memberId: me.id,
          });
        }
      }
      cancelIncomingCallNotification();
      setNativeCallWakeLock(false);
      stopAllMediaAndPeers();
    };
    window.addEventListener('beforeunload', handleUnload);
    return () => {
      for (const timerId of cooldownTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      cooldownTimersRef.current.clear();
      window.removeEventListener('beforeunload', handleUnload);
      handleUnload();
    };
  }, [stopAllMediaAndPeers]);

  return {
    activeCallsByChannel,
    currentCall,
    currentCallChannelId,
    incomingCall,
    isIncomingModalHidden,
    isMinimized,
    isJoiningCall,
    channelCooldownUntil,
    isChannelInCallCooldown,
    callStartedAt,
    localStream,
    remoteStreams,
    muted,
    cameraOff,
    facingMode,
    isScreenSharing,
    canScreenShare,
    connectionState,
    callError,
    clearCallError: () => setCallError(null),
    setIsMinimized,
    hideIncomingModal,
    showIncomingModal,
    startOrJoinCall,
    acceptIncomingCall,
    declineIncomingCall,
    handleNativeCallAction,
    reconnectCall,
    leaveCall,
    toggleMute,
    toggleCamera,
    flipCamera,
    toggleScreenShare,
    setCloudCalls,
    handleWsCallEvent,
  };
}
