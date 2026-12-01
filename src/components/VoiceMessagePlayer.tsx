import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Check, Download, Pause, Play} from 'lucide-react';
import {
  buildFallbackWaveform,
  extractWaveformPeaks,
  formatAudioDuration,
  notifyAudioPlayStart,
  parseDurationFromVoiceFilename,
  registerAudioPlayer,
} from '../lib/audio';
import {downloadAttachmentFile} from '../lib/download';

const SPEED_OPTIONS: Array<1 | 1.5 | 2> = [1, 1.5, 2];

interface VoiceMessagePlayerProps {
  id: string;
  src: string;
  fileName: string;
  mimeType?: string;
  initialDuration?: number | null;
  initialPeaks?: number[] | null;
  isMine?: boolean;
  compact?: boolean;
  showDownload?: boolean;
  downloadHref?: string;
}

export const VoiceMessagePlayer: React.FC<VoiceMessagePlayerProps> = ({
  id,
  src,
  fileName,
  mimeType,
  initialDuration = null,
  initialPeaks = null,
  isMine = false,
  compact = false,
  showDownload = false,
  downloadHref,
}) => {
  const barCount = compact ? 28 : 32;
  const fallbackDuration = useMemo(
    () => initialDuration ?? parseDurationFromVoiceFilename(fileName),
    [initialDuration, fileName],
  );

  const [peaks, setPeaks] = useState<number[]>(() =>
    initialPeaks && initialPeaks.length > 0
      ? initialPeaks
      : buildFallbackWaveform(id || fileName, barCount),
  );
  const [duration, setDuration] = useState<number>(fallbackDuration || 0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [speedIndex, setSpeedIndex] = useState<number>(0);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [downloadState, setDownloadState] = useState<'idle' | 'saving' | 'saved'>('idle');

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveRef = useRef<HTMLDivElement | null>(null);
  const isScrubbingRef = useRef<boolean>(false);
  const speed = SPEED_OPTIONS[speedIndex];

  useEffect(() => {
    if (initialPeaks && initialPeaks.length > 0) {
      setPeaks(initialPeaks);
      return;
    }
    if (!src) return;

    let cancelled = false;
    void extractWaveformPeaks(src, barCount, id).then((result) => {
      if (cancelled) return;
      setPeaks(result.peaks);
      if (result.duration && result.duration > 0) {
        setDuration((prev) => (prev > 0 && Number.isFinite(prev) ? prev : result.duration!));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [src, id, barCount, initialPeaks]);

  useEffect(() => {
    if (fallbackDuration && fallbackDuration > 0 && duration === 0) {
      setDuration(fallbackDuration);
    }
  }, [fallbackDuration, duration]);

  useEffect(() => {
    return registerAudioPlayer(id, () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        audio.pause();
      }
      setIsPlaying(false);
    });
  }, [id]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.playbackRate = speed;
    }
  }, [speed]);

  const togglePlay = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio || !src) return;
    setPlaybackError(null);

    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      return;
    }

    notifyAudioPlayStart(id);
    audio.playbackRate = speed;
    if (duration > 0 && audio.currentTime >= duration - 0.15) {
      audio.currentTime = 0;
      setCurrentTime(0);
    }

    try {
      await audio.play();
      setIsPlaying(true);
    } catch {
      setIsPlaying(false);
      setPlaybackError('Tap again to play audio.');
    }
  };

  const cycleSpeed = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextIdx = (speedIndex + 1) % SPEED_OPTIONS.length;
    setSpeedIndex(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_OPTIONS[nextIdx];
    }
  };

  const seekToFraction = (fraction: number) => {
    const clamped = Math.max(0, Math.min(1, fraction));
    const audio = audioRef.current;
    const effectiveDuration =
      audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
    if (!effectiveDuration || effectiveDuration <= 0) return;

    const targetTime = clamped * effectiveDuration;
    setCurrentTime(targetTime);
    if (audio) {
      try {
        audio.currentTime = targetTime;
      } catch {
        // Ignore seek errors before audio metadata settles
      }
    }
  };

  const computeFractionFromClientX = (clientX: number): number => {
    const rect = waveRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handleWavePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    isScrubbingRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    seekToFraction(computeFractionFromClientX(e.clientX));
  };

  const handleWavePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    e.stopPropagation();
    seekToFraction(computeFractionFromClientX(e.clientX));
  };

  const handleWavePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    e.stopPropagation();
    isScrubbingRef.current = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  const handleWaveKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!duration || duration <= 0) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      seekToFraction((currentTime + 5) / duration);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      seekToFraction((currentTime - 5) / duration);
    }
  };

  const progress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;

  if (!src) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex items-center gap-3 min-w-[210px] py-1 ${
          isMine ? 'text-on-bubble-out' : 'text-ink'
        }`}
      >
        <div
          className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
            isMine ? 'bg-white/15' : 'bg-subtle'
          }`}
        >
          <Play className="w-4 h-4 opacity-50 ml-0.5" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-xs opacity-75">Loading voice message...</p>
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={`flex items-center gap-2.5 ${
        compact ? 'w-full min-w-0' : 'min-w-[232px] sm:min-w-[264px] max-w-full'
      }`}
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration);
          }
        }}
        onDurationChange={(e) => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration);
          }
        }}
        onTimeUpdate={(e) => {
          if (isScrubbingRef.current) return;
          const el = e.currentTarget;
          setCurrentTime(el.currentTime);
          if (Number.isFinite(el.duration) && el.duration > 0 && duration === 0) {
            setDuration(el.duration);
          }
        }}
        onEnded={() => {
          setIsPlaying(false);
          setCurrentTime(0);
          if (audioRef.current) {
            audioRef.current.currentTime = 0;
          }
        }}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
      />

      {/* Play / Pause Button (>= 44px touch target) */}
      <button
        type="button"
        onClick={(e) => void togglePlay(e)}
        aria-label={isPlaying ? 'Pause voice message' : 'Play voice message'}
        className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 transition-transform active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
          compact
            ? 'bg-accent text-on-accent hover:bg-accent-hover'
            : isMine
              ? 'bg-white/20 hover:bg-white/30 text-on-bubble-out'
              : 'bg-accent text-on-accent hover:bg-accent-hover'
        }`}
      >
        {isPlaying ? (
          <Pause className="w-4 h-4 fill-current" />
        ) : (
          <Play className="w-4 h-4 fill-current ml-0.5" />
        )}
      </button>

      {/* Waveform Scrubber + Time Row */}
      <div className="flex-1 min-w-0">
        <div
          ref={waveRef}
          role="slider"
          tabIndex={0}
          aria-label="Voice message waveform scrubber"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration || 0)}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={`${formatAudioDuration(currentTime)} of ${formatAudioDuration(duration)}`}
          onPointerDown={handleWavePointerDown}
          onPointerMove={handleWavePointerMove}
          onPointerUp={handleWavePointerUp}
          onPointerCancel={handleWavePointerUp}
          onKeyDown={handleWaveKeyDown}
          className="h-8 flex items-center gap-[2.5px] cursor-pointer touch-none select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-sm"
        >
          {peaks.map((peak, idx) => {
            const barFraction = (idx + 0.5) / peaks.length;
            const isPlayed = progress > 0 && barFraction <= progress;
            const heightPct = Math.round(Math.max(18, Math.min(100, peak * 100)));
            return (
              <span
                key={idx}
                style={{height: `${heightPct}%`}}
                className={`flex-1 min-w-[2px] rounded-full transition-colors duration-75 ${
                  isPlayed
                    ? compact
                      ? 'bg-accent'
                      : isMine
                        ? 'bg-on-bubble-out'
                        : 'bg-accent'
                    : compact
                      ? 'bg-muted/35'
                      : isMine
                        ? 'bg-on-bubble-out/35'
                        : 'bg-muted/35'
                }`}
              />
            );
          })}
        </div>

        <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] font-mono-tabular">
          <span
            className={
              compact ? 'text-muted' : isMine ? 'text-on-bubble-out/85' : 'text-muted'
            }
          >
            {isPlaying || currentTime > 0
              ? `${formatAudioDuration(currentTime)} / ${formatAudioDuration(duration)}`
              : formatAudioDuration(duration)}
          </span>
          {playbackError && (
            <span className={isMine ? 'text-[#F6D6A8]' : 'text-warn-ink'}>{playbackError}</span>
          )}
        </div>
      </div>

      {/* Speed Toggle (1x / 1.5x / 2x) */}
      {!compact && (
        <button
          type="button"
          onClick={cycleSpeed}
          aria-label={`Playback speed ${speed}x, tap to change`}
          title="Change playback speed"
          className={`min-h-[36px] min-w-[40px] px-2 theme-control font-mono-tabular text-[11px] font-semibold shrink-0 transition-colors ${
            isMine
              ? 'bg-white/15 hover:bg-white/25 text-on-bubble-out'
              : 'bg-subtle hover:bg-edge text-ink'
          }`}
        >
          {speed}x
        </button>
      )}

      {showDownload && (downloadHref || src) && (
        <button
          type="button"
          disabled={downloadState === 'saving'}
          onClick={async (e) => {
            e.stopPropagation();
            setDownloadState('saving');
            const res = await downloadAttachmentFile({
              url: downloadHref || src,
              fileName,
              mimeType,
            });
            if (res.ok) {
              setDownloadState('saved');
              window.setTimeout(() => setDownloadState('idle'), 2200);
            } else {
              setDownloadState('idle');
              setPlaybackError(res.message);
            }
          }}
          aria-label={`Save ${fileName}`}
          title={downloadState === 'saved' ? 'Saved to Downloads' : 'Save voice message'}
          className={`min-h-[36px] min-w-[36px] theme-control flex items-center justify-center shrink-0 transition-colors disabled:opacity-60 ${
            isMine
              ? 'bg-white/12 hover:bg-white/22 text-on-bubble-out'
              : 'bg-subtle hover:bg-edge text-muted hover:text-ink'
          }`}
        >
          {downloadState === 'saved' ? (
            <Check className="w-3.5 h-3.5" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
        </button>
      )}
    </div>
  );
};
