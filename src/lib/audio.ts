const AUDIO_EXTENSIONS = /\.(webm|m4a|mp4|ogg|opus|mp3|wav|aac)$/i;

export function isAudioAttachment(mimeType?: string | null, fileName?: string | null): boolean {
  const mime = (mimeType || '').toLowerCase().trim();
  if (mime.startsWith('audio/')) return true;
  if (mime === 'video/webm' && fileName && /^voice[-_]?note/i.test(fileName)) return true;
  if (!mime && fileName && AUDIO_EXTENSIONS.test(fileName)) return true;
  return false;
}

export function formatAudioDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const whole = Math.round(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function parseDurationFromVoiceFilename(fileName?: string | null): number | null {
  if (!fileName) return null;
  const match = fileName.match(/voice[-_]?note[-_](\d+)s/i);
  if (!match) return null;
  const secs = Number(match[1]);
  return Number.isFinite(secs) && secs > 0 && secs <= 3600 ? secs : null;
}

export function buildVoiceFilename(durationSeconds: number, ext: string): string {
  const secs = Math.max(1, Math.round(durationSeconds));
  const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webm';
  return `voice-note-${secs}s.${cleanExt}`;
}

export function formatVoicePreviewLabel(fileName?: string | null): string {
  const secs = parseDurationFromVoiceFilename(fileName);
  return secs ? `Voice message (${formatAudioDuration(secs)})` : 'Voice message';
}

export function pickBestAudioMimeType(): {mimeType: string; ext: string} {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return {mimeType: '', ext: 'webm'};
  }
  const candidates: Array<{mimeType: string; ext: string}> = [
    {mimeType: 'audio/webm;codecs=opus', ext: 'webm'},
    {mimeType: 'audio/webm', ext: 'webm'},
    {mimeType: 'audio/mp4;codecs=mp4a.40.2', ext: 'm4a'},
    {mimeType: 'audio/mp4', ext: 'm4a'},
    {mimeType: 'audio/ogg;codecs=opus', ext: 'ogg'},
    {mimeType: 'audio/ogg', ext: 'ogg'},
  ];
  for (const candidate of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(candidate.mimeType)) {
        return candidate;
      }
    } catch {
      // Try next codec candidate
    }
  }
  return {mimeType: '', ext: 'webm'};
}

export function resamplePeaks(raw: number[], targetCount = 32): number[] {
  if (raw.length === 0) {
    return Array.from({length: targetCount}, () => 0.28);
  }
  const result: number[] = [];
  for (let i = 0; i < targetCount; i += 1) {
    const start = Math.floor((i / targetCount) * raw.length);
    const end = Math.max(start + 1, Math.floor(((i + 1) / targetCount) * raw.length));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end && j < raw.length; j += 1) {
      sum += raw[j];
      count += 1;
    }
    const avg = count > 0 ? sum / count : 0.2;
    result.push(avg);
  }

  const maxVal = Math.max(...result, 0.08);
  return result.map((v) => {
    const normalized = Math.pow(Math.min(1, v / maxVal), 0.72);
    return Math.max(0.16, Math.min(1, normalized));
  });
}

export function buildFallbackWaveform(seed: string, barCount = 32): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const bars: number[] = [];
  for (let i = 0; i < barCount; i += 1) {
    hash = Math.imul(hash ^ (i + 17), 16777619);
    const rnd = ((hash >>> 0) % 1000) / 1000;
    // Natural speech envelope: gentle rise and taper at ends
    const edgeFactor = Math.sin(((i + 0.5) / barCount) * Math.PI);
    const height = 0.2 + (0.28 + rnd * 0.52) * (0.45 + 0.55 * edgeFactor);
    bars.push(Math.max(0.16, Math.min(0.96, height)));
  }
  return bars;
}

const waveformCache = new Map<string, {peaks: number[]; duration: number | null}>();

export async function extractWaveformPeaks(
  source: Blob | string,
  barCount = 32,
  cacheKey?: string,
): Promise<{peaks: number[]; duration: number | null}> {
  if (cacheKey && waveformCache.has(cacheKey)) {
    return waveformCache.get(cacheKey)!;
  }

  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) {
      return {peaks: buildFallbackWaveform(cacheKey || 'voice', barCount), duration: null};
    }

    let arrayBuffer: ArrayBuffer;
    if (source instanceof Blob) {
      arrayBuffer = await source.arrayBuffer();
    } else {
      const res = await fetch(source);
      if (!res.ok) {
        return {peaks: buildFallbackWaveform(cacheKey || source, barCount), duration: null};
      }
      arrayBuffer = await res.arrayBuffer();
    }

    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      const channelData = decoded.getChannelData(0);
      const blockSize = Math.max(1, Math.floor(channelData.length / barCount));
      const rawPeaks: number[] = [];

      for (let i = 0; i < barCount; i += 1) {
        const start = i * blockSize;
        const end = Math.min(channelData.length, start + blockSize);
        let peak = 0;
        const step = Math.max(1, Math.floor((end - start) / 128));
        for (let j = start; j < end; j += step) {
          const abs = Math.abs(channelData[j]);
          if (abs > peak) peak = abs;
        }
        rawPeaks.push(peak);
      }

      const maxPeak = Math.max(...rawPeaks, 0.05);
      const peaks = rawPeaks.map((p) => {
        const scaled = Math.pow(Math.min(1, p / maxPeak), 0.68);
        return Math.max(0.16, Math.min(1, scaled));
      });
      const duration =
        Number.isFinite(decoded.duration) && decoded.duration > 0 ? decoded.duration : null;
      const result = {peaks, duration};
      if (cacheKey) {
        waveformCache.set(cacheKey, result);
      }
      return result;
    } finally {
      void ctx.close().catch(() => {});
    }
  } catch {
    return {peaks: buildFallbackWaveform(cacheKey || 'voice', barCount), duration: null};
  }
}

// Single-stream playback registry so starting any voice note automatically pauses others
const activePlayers = new Map<string, () => void>();

export function registerAudioPlayer(id: string, pauseFn: () => void): () => void {
  activePlayers.set(id, pauseFn);
  return () => {
    if (activePlayers.get(id) === pauseFn) {
      activePlayers.delete(id);
    }
  };
}

export function notifyAudioPlayStart(activeId: string): void {
  for (const [id, pauseFn] of activePlayers.entries()) {
    if (id !== activeId) {
      try {
        pauseFn();
      } catch {
        // Ignore pause errors on unmounted players
      }
    }
  }
}

export function pauseAllAudioPlayers(): void {
  for (const pauseFn of activePlayers.values()) {
    try {
      pauseFn();
    } catch {
      // Ignore pause errors
    }
  }
}
