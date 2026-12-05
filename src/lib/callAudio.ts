// Incoming/outgoing call ringtone & vibration:
// - On standalone Android APK: delegates incoming ringtone + repeating waveform vibration to native RingtoneManager + Vibrator
// - On desktop/browser/older APKs: synthesizes gentle Web Audio chime + Vibration API fallback

let ringCtx: AudioContext | null = null;
let ringIntervalId: number | null = null;
let nativeRingtoneActive = false;

function getRingAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
  if (!Ctor) return null;
  if (!ringCtx) {
    ringCtx = new Ctor();
  }
  if (ringCtx.state === 'suspended') {
    void ringCtx.resume().catch(() => {});
  }
  return ringCtx;
}

function playTwoNoteChime(freqA: number, freqB: number, gainPeak = 0.08): void {
  try {
    const ctx = getRingAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const playTone = (freq: number, startOffset: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + startOffset + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    playTone(freqA, 0, 0.34);
    playTone(freqB, 0.24, 0.44);
  } catch {
    // Ignore autoplay-blocked audio errors
  }
}

export function startRingtone(kind: 'incoming' | 'outgoing'): void {
  stopRingtone();

  if (kind === 'incoming' && typeof window !== 'undefined') {
    if (typeof window.HowlAndroid?.startNativeRingtone === 'function') {
      try {
        window.HowlAndroid.startNativeRingtone();
        nativeRingtoneActive = true;
        return;
      } catch {
        // Fall through to Web Audio + vibrate fallback
      }
    }
  }

  const playOnce = () => {
    if (kind === 'incoming') {
      playTwoNoteChime(587.33, 880, 0.085); // Warm D5 -> A5 chime
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate([400, 300, 400]);
        }
      } catch {
        // Ignore vibration API errors
      }
    } else {
      playTwoNoteChime(440, 523.25, 0.045); // Soft A4 -> C5 dial pulse
    }
  };
  playOnce();
  ringIntervalId = window.setInterval(playOnce, kind === 'incoming' ? 2100 : 2800);
}

export function stopRingtone(): void {
  if (ringIntervalId !== null) {
    window.clearInterval(ringIntervalId);
    ringIntervalId = null;
  }
  if (typeof window !== 'undefined' && typeof window.HowlAndroid?.stopNativeRingtone === 'function') {
    if (nativeRingtoneActive) {
      nativeRingtoneActive = false;
    }
    try {
      window.HowlAndroid.stopNativeRingtone();
    } catch {
      // Ignore native stop errors
    }
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(0);
    }
  } catch {
    // Ignore vibration cancel errors
  }
}

export function playCallConnectedTone(): void {
  playTwoNoteChime(523.25, 659.25, 0.06);
}

export function playCallEndedTone(): void {
  playTwoNoteChime(440, 329.63, 0.06);
}
