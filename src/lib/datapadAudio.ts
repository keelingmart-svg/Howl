export type DatapadCue = 'tap' | 'transmit' | 'incoming' | 'shutter' | 'unlock' | 'alert';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

function scheduleTone(
  ctx: AudioContext,
  freqStart: number,
  freqEnd: number,
  startOffset: number,
  duration: number,
  peakGain: number,
  type: OscillatorType = 'triangle',
): void {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freqStart, now);
  if (freqEnd !== freqStart) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
  }

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peakGain, now + Math.min(0.012, duration * 0.25));
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + duration + 0.01);
}

export function playDatapadCue(cue: DatapadCue): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    switch (cue) {
      case 'tap':
        scheduleTone(ctx, 840, 1120, 0, 0.038, 0.035, 'triangle');
        break;
      case 'transmit':
        scheduleTone(ctx, 540, 760, 0, 0.055, 0.04, 'sine');
        scheduleTone(ctx, 880, 1180, 0.055, 0.065, 0.038, 'triangle');
        break;
      case 'incoming':
        scheduleTone(ctx, 720, 720, 0, 0.06, 0.035, 'sine');
        scheduleTone(ctx, 1080, 1080, 0.07, 0.085, 0.035, 'sine');
        break;
      case 'shutter':
        scheduleTone(ctx, 1320, 460, 0, 0.065, 0.045, 'square');
        scheduleTone(ctx, 980, 1240, 0.075, 0.04, 0.028, 'triangle');
        break;
      case 'unlock':
        scheduleTone(ctx, 440, 440, 0, 0.07, 0.038, 'triangle');
        scheduleTone(ctx, 587, 587, 0.07, 0.07, 0.038, 'triangle');
        scheduleTone(ctx, 880, 940, 0.14, 0.12, 0.042, 'sine');
        break;
      case 'alert':
        scheduleTone(ctx, 360, 290, 0, 0.06, 0.035, 'sawtooth');
        scheduleTone(ctx, 300, 240, 0.075, 0.07, 0.03, 'sawtooth');
        break;
    }
  } catch {
    // Audio playback blocked or unavailable; fail silently
  }
}
