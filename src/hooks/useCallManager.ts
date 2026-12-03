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
  pendingIce: RTCIceCandidateInit[];
  remoteStream: MediaStream;
  makingOffer: boolean;
  signalQueue: Promise<void>;
  disconnectTimer?: number;
}

const MAX_CALL_PARTICIPANTS = 6;
const POST_JOIN_GRACE_MS = 6000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const SIGNAL_RETRY_INTERVAL_MS = 6000;
const NATIVE_ACTION_MAX_AGE_MS = 15_000;

const CLOUD_RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
        'stun:stun2.l.google.com:19302',
        'stun:stun3.l.google.com:19302',
        'stun:stun4.l.google.com:19302',
      ],
    },
  ],
  iceCandidatePoolSize: 4,
};

const HOME_RTC_CONFIG: RTCConfiguration = {
  iceServers: [{urls: ['stun:stun.l.google.com:19302']}],
};

function isChannelAccessibleToMember(channel: Channel | undefined, memberId: string | null): boolean {
  if (!channel || !memberId) return false;
  if (channel.type !== 'dm') return true;
  return channel.participantIds.includes(memberId);
}

function getVideoConstraints(desiredFacing: 'user' | 'environment'): MediaTrackConstraints {
  const {isNativeAndroid} = detectNativeRuntime();
  if (isNativeAndroid) {
    return {
      facingMode: desiredFacing,
      width: {ideal: 640, max: 960},
      height: {ideal: 480, max: 720},
      frameRate: {ideal: 20, max: 24},
    };
  }
  return {
    facingMode: desiredFacing,
    width: {ideal: 1280, max: 1280},
    height: {ideal: 720, max: 720},
    frameRate: {ideal: 24, max: 30},
  };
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
  const joiningCallRef = useRef(false);
  const callJoinedAtRef = useRef<number>(0);
  const onOpenChannelRef = useRef(onOpenChannel);
  const notifiedIncomingKeyRef = useRef<string | null>(null);
  const lastRingingCallRef = useRef<ActiveCallInfo | null>(null);
  const handledCallKeyRef = useRef<string | null>(null);
  const pendingNativeActionRef = useRef<(NativeCallAction & {receivedAt: number}) | null>(null);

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

  const incomingCall = useMemo(() => {
    if (!currentMember || currentCallChannelId) return null;
    const myId = currentMember.id;
    const channelById = new Map(channels.map((c) => [c.id, c]));

    const candidates = Object.values(activeCallsByChannel)
      .filter((call) => {
        const ch = channelById.get(call.channelId);
        const accessible = ch
          ? isChannelAccessibleToMember(ch, myId)
          : call.channelType !== 'dm' || Boolean(call.allowedMemberIds?.includes(myId));
        if (!accessible) return false;
        if (call.participants.length === 0) return false;
        if (call.participants.some((p) => p.memberId === myId)) return false;
        const dismissKey = `${call.channelId}:${call.startedAt}`;
        if (dismissedCallKeys[dismissKey]) return false;
        return true;
      })
      .sort((a, b) => b.startedAt - a.startedAt);

    return candidates[0] || null;
  }, [activeCallsByChannel, channels, currentCallChannelId, currentMember, dismissedCallKeys]);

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

  const closePeer = useCallback(
    (peerId: string) => {
      const entry = peersRef.current.get(peerId);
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
        peersRef.current.delete(peerId);
      }
      setRemoteStreams((prev) => {
        if (!(peerId in prev)) return prev;
        const next = {...prev};
        delete next[peerId];
        return next;
      });
      recomputeConnectionState();
    },
    [recomputeConnectionState],
  );

  const stopAllMediaAndPeers = useCallback(() => {
    stopRingtone();
    for (const peerId of Array.from(peersRef.current.keys())) {
      const entry = peersRef.current.get(peerId);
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
    }
    peersRef.current.clear();
    setRemoteStreams({});

    if (screenStreamRef.current) {
      for (const track of screenStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore stop errors
        }
      }
      screenStreamRef.current = null;
    }

    if (cameraTrackRef.current) {
      try {
        cameraTrackRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      cameraTrackRef.current = null;
    }

    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore stop errors
        }
      }
      localStreamRef.current = null;
    }

    setLocalStream(null);
    setIsScreenSharing(false);
    setCameraOff(true);
    setMuted(false);
    setConnectionState('idle');
    hadRemotePeerRef.current = false;
  }, []);

  const createOfferForPeer = useCallback(
    async (channelId: string, peerId: string, entry: PeerConnectionEntry, iceRestart = false) => {
      if (entry.makingOffer) return;
      entry.makingOffer = true;
      try {
        const offer = await entry.pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
          iceRestart,
        });
        await entry.pc.setLocalDescription(offer);
        await sendSignalToPeer(channelId, peerId, 'offer', {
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
      if (existing) return existing;

      const pc = new RTCPeerConnection(
        isCloudModeRef.current ? CLOUD_RTC_CONFIG : HOME_RTC_CONFIG,
      );
      const remoteStream = new MediaStream();
      const entry: PeerConnectionEntry = {
        pc,
        pendingIce: [],
        remoteStream,
        makingOffer: false,
        signalQueue: Promise.resolve(),
      };
      peersRef.current.set(peerId, entry);

      // Attach current local audio & video tracks
      const stream = localStreamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }

      pc.onicecandidate = (evt) => {
        if (evt.candidate) {
          void sendSignalToPeer(channelId, peerId, 'ice', evt.candidate.toJSON());
        }
      };

      pc.ontrack = (evt) => {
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
        // Trigger React re-render with a fresh MediaStream wrapper reference
        const refreshed = new MediaStream(entry.remoteStream.getTracks());
        entry.remoteStream = refreshed;
        setRemoteStreams((prev) => ({...prev, [peerId]: refreshed}));
      };

      const handlePeerStateUpdate = () => {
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
            void createOfferForPeer(channelId, peerId, entry, true);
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
              if (
                currentCallChannelIdRef.current === channelId &&
                peersRef.current.get(peerId) === entry &&
                (entry.pc.connectionState === 'disconnected' ||
                  entry.pc.connectionState === 'failed' ||
                  entry.pc.iceConnectionState === 'disconnected' ||
                  entry.pc.iceConnectionState === 'failed')
              ) {
                void createOfferForPeer(channelId, peerId, entry, true);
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

  // Serialize incoming WebRTC signals per peer so concurrent offer/answer/ICE events never race
  const handleIncomingSignal = useCallback(
    (signal: CallSignalPayload) => {
      const activeChId = currentCallChannelIdRef.current;
      const me = currentMemberRef.current;
      if (!activeChId || !me) return;
      if (signal.channelId !== activeChId) return;
      if (signal.toMemberId !== me.id || signal.fromMemberId === me.id) return;

      const peerId = signal.fromMemberId;
      const entry = ensurePeerConnection(activeChId, peerId);

      entry.signalQueue = entry.signalQueue
        .then(async () => {
          if (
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

            // Glare handling: polite peer rolls back if both sides sent an offer simultaneously
            const isPolite = me.id > peerId;
            const offerCollision = entry.makingOffer || pc.signalingState !== 'stable';
            if (offerCollision && !isPolite) {
              return;
            }
            if (offerCollision && isPolite) {
              await pc.setLocalDescription({type: 'rollback'});
            }

            await pc.setRemoteDescription(new RTCSessionDescription(desc));
            while (entry.pendingIce.length > 0) {
              const candidate = entry.pendingIce.shift();
              if (candidate) {
                await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
              }
            }

            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            await sendSignalToPeer(activeChId, peerId, 'answer', {
              type: answer.type,
              sdp: answer.sdp,
            });
            return;
          }

          if (signal.kind === 'answer') {
            const desc = signal.data as RTCSessionDescriptionInit;
            if (!desc?.sdp || pc.signalingState !== 'have-local-offer') return;
            await pc.setRemoteDescription(new RTCSessionDescription(desc));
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

  // Cloud Sync per-call signal subscription while in an active call
  useEffect(() => {
    if (!isCloudMode || !householdId || !currentCallChannelId || !currentMember) return;
    return subscribeCloudCallSignals(
      householdId,
      currentCallChannelId,
      currentMember.id,
      (signal) => {
        handleIncomingSignal(signal);
      },
    );
  }, [isCloudMode, householdId, currentCallChannelId, currentMember, handleIncomingSignal]);

  // Keep Cloud Sync call document fresh while participating (every 20s)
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

    const elapsed = Date.now() - callJoinedAtRef.current;
    const waitMs = Math.max(1200, POST_JOIN_GRACE_MS - elapsed);
    const timer = window.setTimeout(() => {
      const activeId = currentCallChannelIdRef.current;
      if (
        activeId &&
        !joiningCallRef.current &&
        !activeCallsByChannelRef.current[activeId]
      ) {
        stopAllMediaAndPeers();
        currentCallChannelIdRef.current = null;
        setCurrentCallChannelId(null);
        setIsMinimized(false);
        setCallStartedAt(null);
      }
    }, waitMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [activeCallsByChannel, currentCallChannelId, stopAllMediaAndPeers]);

  // Synchronize peer connections whenever participant list in current call changes
  useEffect(() => {
    if (!currentCallChannelId || !currentMember) return;
    const call = activeCallsByChannel[currentCallChannelId];
    if (!call) return;

    const myId = currentMember.id;
    const remoteParticipantIds = new Set(
      call.participants.filter((p) => p.memberId !== myId).map((p) => p.memberId),
    );

    if (remoteParticipantIds.size > 0) {
      stopRingtone();
    }

    // Close peers who left
    for (const peerId of Array.from(peersRef.current.keys())) {
      if (!remoteParticipantIds.has(peerId)) {
        closePeer(peerId);
      }
    }

    // Connect to new peers (deterministic glare-free rule: lexicographically smaller ID initiates offer)
    for (const peerId of remoteParticipantIds) {
      const alreadyExists = peersRef.current.has(peerId);
      const entry = ensurePeerConnection(currentCallChannelId, peerId);
      if (!alreadyExists && myId < peerId) {
        void createOfferForPeer(currentCallChannelId, peerId, entry);
      }
    }
  }, [
    activeCallsByChannel,
    closePeer,
    createOfferForPeer,
    currentCallChannelId,
    currentMember,
    ensurePeerConnection,
  ]);

  // Automatic signaling retry / ICE restart if stuck in "connecting" for >6s
  useEffect(() => {
    if (!currentCallChannelId || !currentMember || connectionState !== 'connecting') return;
    const myId = currentMember.id;
    const timer = window.setInterval(() => {
      const chId = currentCallChannelIdRef.current;
      if (!chId) return;
      for (const [peerId, entry] of peersRef.current.entries()) {
        const cState = entry.pc.connectionState;
        const iState = entry.pc.iceConnectionState;
        if (cState === 'connected' || iState === 'connected' || iState === 'completed') {
          continue;
        }
        // Impolite peer always drives periodic retries; polite peer also kicks in if it never got an offer
        if (myId < peerId || !entry.pc.remoteDescription) {
          void createOfferForPeer(chId, peerId, entry, true);
        }
      }
    }, SIGNAL_RETRY_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [connectionState, createOfferForPeer, currentCallChannelId, currentMember]);

  // Keep Android screen awake while ringing or in an active call
  useEffect(() => {
    const keepAwake = Boolean(currentCallChannelId || incomingCall);
    setNativeCallWakeLock(keepAwake);
    return () => {
      setNativeCallWakeLock(false);
    };
  }, [currentCallChannelId, incomingCall]);

  // Incoming ringtone, ongoing Android call notification, and missed-call alert lifecycle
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
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraints,
            video: getVideoConstraints(desiredFacing),
          });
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
    [onNotice],
  );

  const leaveCall = useCallback(
    async (playTone = true) => {
      const chId = currentCallChannelIdRef.current;
      const me = currentMemberRef.current;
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
    [stopAllMediaAndPeers],
  );

  const startOrJoinCall = useCallback(
    async (channel: Channel, mode: CallMediaMode) => {
      const me = currentMemberRef.current;
      if (!me) return;
      if (!isChannelAccessibleToMember(channel, me.id)) {
        setCallError('You do not have access to call this conversation.');
        return;
      }

      // If already in this call, simply expand it
      if (currentCallChannelIdRef.current === channel.id) {
        setIsMinimized(false);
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

      setCallError(null);
      setHiddenIncomingKey(null);
      stopRingtone();
      cancelIncomingCallNotification();
      joiningCallRef.current = true;
      callJoinedAtRef.current = Date.now();

      try {
        const {stream, hasVideo} = await acquireLocalMedia(mode, 'user');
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
        if (isCloudModeRef.current) {
          const hhId = householdIdRef.current;
          if (!hhId) throw new Error('Cloud household is not connected.');
          const created = await startOrJoinCloudCall({
            householdId: hhId,
            channel,
            member: me,
            mode: effectiveMode,
            muted: false,
            cameraOff: !hasVideo,
          });
          callJoinedAtRef.current = Date.now();
          setActiveCallsByChannel((prev) => ({...prev, [channel.id]: created}));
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
          // Optimistically seed call state until server echoes call:updated
          const optimistic: ActiveCallInfo = existing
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
          setActiveCallsByChannel((prev) => ({...prev, [channel.id]: optimistic}));
        }
      } catch (err) {
        console.warn('[Howl Call] startOrJoinCall failed:', err);
        stopAllMediaAndPeers();
        currentCallChannelIdRef.current = null;
        setCurrentCallChannelId(null);
        setCallStartedAt(null);
        const message = mapMediaError(err);
        setCallError(message);
        onNotice?.(message);
      } finally {
        joiningCallRef.current = false;
      }
    },
    [acquireLocalMedia, leaveCall, onNotice, stopAllMediaAndPeers],
  );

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
      const dismissKey = `${target.channelId}:${target.startedAt}`;
      handledCallKeyRef.current = dismissKey;
      setHiddenIncomingKey(null);
      stopRingtone();
      cancelIncomingCallNotification();
      setDismissedCallKeys((prev) => ({...prev, [dismissKey]: Date.now()}));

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
    [resolveIncomingChannel],
  );

  const acceptIncomingCall = useCallback(
    async (mode: CallMediaMode) => {
      if (!incomingCall) return;
      await acceptCallTarget(incomingCall, mode);
    },
    [acceptCallTarget, incomingCall],
  );

  const declineIncomingCall = useCallback(async () => {
    if (!incomingCall) return;
    await declineCallTarget(incomingCall);
  }, [declineCallTarget, incomingCall]);

  // Execute Answer / Decline / Open actions triggered from Android notification buttons
  const executeNativeCallAction = useCallback(
    (payload: NativeCallAction, targetCall: ActiveCallInfo) => {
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
    [acceptCallTarget, declineCallTarget],
  );

  const handleNativeCallAction = useCallback(
    (payload: NativeCallAction) => {
      cancelIncomingCallNotification();
      const calls = activeCallsByChannelRef.current;
      const targetCall =
        (payload.channelId ? calls[payload.channelId] : undefined) ||
        Object.values(calls)[0] ||
        null;

      if (targetCall) {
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
    [executeNativeCallAction],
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

  // Manual reconnect trigger (forces fresh ICE restart across all peers in the active call)
  const reconnectCall = useCallback(() => {
    const chId = currentCallChannelIdRef.current;
    if (!chId) return;
    for (const [peerId, entry] of peersRef.current.entries()) {
      void createOfferForPeer(chId, peerId, entry, true);
    }
    onNotice?.('Reconnecting call audio and video…');
  }, [createOfferForPeer, onNotice]);

  const replaceOrAddVideoTrackAcrossPeers = useCallback(
    async (newTrack: MediaStreamTrack | null) => {
      const chId = currentCallChannelIdRef.current;
      const stream = localStreamRef.current;
      if (!stream || !chId) return;

      // Update local MediaStream video tracks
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
        const videoSender = entry.pc
          .getSenders()
          .find(
            (s) =>
              s.track?.kind === 'video' ||
              (!s.track &&
                entry.pc
                  .getTransceivers()
                  .some((t) => t.sender === s && t.receiver.track?.kind === 'video')),
          );
        if (videoSender) {
          await videoSender.replaceTrack(newTrack).catch(() => {});
        } else if (newTrack) {
          entry.pc.addTrack(newTrack, refreshedLocal);
          await createOfferForPeer(chId, peerId, entry);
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
    if (!chId || !stream) return;

    // If screen sharing, stop screen sharing first when toggling camera
    if (isScreenSharingRef.current) {
      await stopScreenShare();
    }

    const turningOn = cameraOffRef.current;
    if (!turningOn) {
      // Turn camera off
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

    // Turn camera on: reuse existing live track or acquire a new one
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
      const videoStream = await navigator.mediaDevices.getUserMedia({
        video: getVideoConstraints(facingMode),
      });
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
  }, [facingMode, onNotice, publishMediaState, replaceOrAddVideoTrackAcrossPeers, stopScreenShare]);

  const flipCamera = useCallback(async () => {
    const chId = currentCallChannelIdRef.current;
    if (!chId || cameraOffRef.current || isScreenSharingRef.current) return;
    const nextFacing: 'user' | 'environment' = facingMode === 'user' ? 'environment' : 'user';
    try {
      if (cameraTrackRef.current) {
        cameraTrackRef.current.stop();
      }
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: getVideoConstraints(nextFacing),
      });
      const newTrack = nextStream.getVideoTracks()[0];
      if (!newTrack) return;
      cameraTrackRef.current = newTrack;
      await replaceOrAddVideoTrackAcrossPeers(newTrack);
      setFacingMode(nextFacing);
    } catch {
      onNotice?.('Could not switch camera on this device.');
    }
  }, [facingMode, onNotice, replaceOrAddVideoTrackAcrossPeers]);

  const toggleScreenShare = useCallback(async () => {
    const chId = currentCallChannelIdRef.current;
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

  // Cloud Sync callback receiver with 6s post-join grace window against transient snapshot gaps
  const setCloudCalls = useCallback(
    (callsByChannel: Record<string, ActiveCallInfo>) => {
      setActiveCallsByChannel(callsByChannel);
      const activeId = currentCallChannelIdRef.current;
      const withinPostJoinGrace = Date.now() - callJoinedAtRef.current < POST_JOIN_GRACE_MS;
      if (activeId && !joiningCallRef.current && !withinPostJoinGrace && !callsByChannel[activeId]) {
        // Call was ended remotely (e.g. DM partner declined our outgoing call)
        stopAllMediaAndPeers();
        currentCallChannelIdRef.current = null;
        setCurrentCallChannelId(null);
        setIsMinimized(false);
        setCallStartedAt(null);
        playCallEndedTone();
      }
    },
    [stopAllMediaAndPeers],
  );

  // Home Server WebSocket event receiver
  const handleWsCallEvent = useCallback(
    (event: WsServerEvent) => {
      const me = currentMemberRef.current;
      const channelById = new Map(channelsRef.current.map((c) => [c.id, c]));

      if (event.type === 'call:state') {
        const next: Record<string, ActiveCallInfo> = {};
        for (const call of event.calls) {
          const ch = channelById.get(call.channelId);
          if (!ch || isChannelAccessibleToMember(ch, me?.id || null)) {
            if (call.participants.length > 0) {
              next[call.channelId] = call;
            }
          }
        }
        setActiveCallsByChannel(next);
        return;
      }

      if (event.type === 'call:updated') {
        const ch = channelById.get(event.channelId);
        if (ch && !isChannelAccessibleToMember(ch, me?.id || null)) return;

        setActiveCallsByChannel((prev) => {
          const next = {...prev};
          if (!event.call || event.call.participants.length === 0) {
            delete next[event.channelId];
          } else {
            next[event.channelId] = event.call;
          }
          return next;
        });

        if (
          !joiningCallRef.current &&
          currentCallChannelIdRef.current === event.channelId &&
          (!event.call ||
            (me && !event.call.participants.some((p) => p.memberId === me.id)))
        ) {
          stopAllMediaAndPeers();
          currentCallChannelIdRef.current = null;
          setCurrentCallChannelId(null);
          setIsMinimized(false);
          setCallStartedAt(null);
          playCallEndedTone();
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
    [handleIncomingSignal, onNotice, stopAllMediaAndPeers],
  );

  // Clean up calls when switching modes, signing out, closing tab, or unmounting
  useEffect(() => {
    if (!currentMember) {
      stopAllMediaAndPeers();
      cancelIncomingCallNotification();
      setNativeCallWakeLock(false);
      currentCallChannelIdRef.current = null;
      setCurrentCallChannelId(null);
      setActiveCallsByChannel({});
      setIsMinimized(false);
      setHiddenIncomingKey(null);
      setCallStartedAt(null);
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
