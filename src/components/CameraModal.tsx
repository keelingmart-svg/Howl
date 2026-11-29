import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Camera, RefreshCw, Send, Timer, Upload, X} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import {SELF_DESTRUCT_OPTIONS} from '../shared/types';
import type {SelfDestructSeconds} from '../shared/types';
import {GalacticGlyphs, getDatapadCopy} from './DatapadChrome';

interface CameraModalProps {
  defaultTtl: SelfDestructSeconds;
  onClose: () => void;
  onSendPhoto: (file: File, caption: string, ttl: SelfDestructSeconds) => Promise<void>;
}

export const CameraModal: React.FC<CameraModalProps> = ({defaultTtl, onClose, onSendPhoto}) => {
  const {preset, playCue} = useTheme();
  const copy = getDatapadCopy(preset);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const nativeInputRef = useRef<HTMLInputElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [capturedFile, setCapturedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [ttl, setTtl] = useState<SelfDestructSeconds>(defaultTtl);
  const [sending, setSending] = useState(false);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(async () => {
    stopStream();
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Live camera preview is unavailable here. Use the device camera button below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {facingMode: {ideal: facingMode}, width: {ideal: 1280}, height: {ideal: 960}},
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraReady(true);
    } catch {
      setCameraError(
        'Camera permission was declined or no camera was detected. You can still take or pick a photo directly from your device.',
      );
    }
  }, [facingMode, stopStream]);

  useEffect(() => {
    if (!capturedFile) {
      void startCamera();
    }
    return () => {
      stopStream();
    };
  }, [capturedFile, startCamera, stopStream]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleCapture = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !cameraReady) return;
    playCue('shutter');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 960;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const file = new File([blob], `howl-photo-${stamp}.jpg`, {type: 'image/jpeg'});
        stopStream();
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        setPreviewUrl(URL.createObjectURL(file));
        setCapturedFile(file);
      },
      'image/jpeg',
      0.88,
    );
  };

  const handleNativePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    playCue('shutter');
    stopStream();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    setCapturedFile(file);
  };

  const handleRetake = () => {
    playCue('tap');
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setCapturedFile(null);
  };

  const handleSend = async () => {
    if (!capturedFile) return;
    setSending(true);
    try {
      await onSendPhoto(capturedFile, caption, ttl);
      playCue('transmit');
      onClose();
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg rounded-t-3xl sm:theme-card datapad-panel datapad-brackets bg-surface border border-edge overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-edge rounded-full mx-auto mt-3 sm:hidden" />

        <div className="flex items-center justify-between px-5 py-3.5 border-b border-edge">
          <div className="flex items-center gap-2.5 min-w-0">
            <h3 className="font-display text-lg font-semibold text-ink truncate">
              {capturedFile
                ? preset === 'datapad'
                  ? 'Review Holocapture'
                  : 'Review Photo'
                : preset === 'datapad'
                  ? `${copy.camera} Capture`
                  : 'Take a Family Photo'}
            </h3>
            <GalacticGlyphs text="HOLOCAM" size="sm" />
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${copy.camera.toLowerCase()}`}
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-ink"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <canvas ref={canvasRef} className="hidden" />
          <input
            ref={nativeInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleNativePick}
            className="hidden"
          />

          {!capturedFile ? (
            <>
              <div className="relative aspect-[4/3] w-full theme-card datapad-brackets overflow-hidden bg-black flex items-center justify-center border border-edge">
                {!cameraError ? (
                  <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
                ) : (
                  <div className="p-6 text-center space-y-3">
                    <Camera className="w-10 h-10 text-white/60 mx-auto" />
                    <p className="text-sm text-white/85 leading-relaxed">{cameraError}</p>
                    <button
                      type="button"
                      onClick={() => nativeInputRef.current?.click()}
                      className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 theme-control bg-surface text-ink text-sm font-medium hover:bg-subtle"
                    >
                      <Upload className="w-4 h-4" />
                      <span>Open Device Camera / Photos</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    playCue('tap');
                    nativeInputRef.current?.click();
                  }}
                  className="min-h-[44px] px-3.5 theme-control border border-edge bg-canvas text-sm font-medium text-ink hover:bg-subtle"
                >
                  Choose Photo
                </button>

                <button
                  type="button"
                  disabled={!cameraReady}
                  onClick={handleCapture}
                  aria-label="Capture photo"
                  className="w-14 h-14 rounded-full bg-accent text-on-accent flex items-center justify-center shadow-md hover:bg-accent-hover active:scale-95 disabled:opacity-40 transition-all"
                >
                  <Camera className="w-6 h-6" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    playCue('tap');
                    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
                  }}
                  className="min-h-[44px] px-3.5 theme-control border border-edge bg-canvas text-sm font-medium text-ink hover:bg-subtle inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Flip</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="relative aspect-[4/3] w-full theme-card datapad-brackets overflow-hidden bg-black border border-edge">
                {previewUrl && (
                  <img
                    src={previewUrl}
                    alt="Captured preview"
                    className="w-full h-full object-contain"
                  />
                )}
              </div>

              <input
                type="text"
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="Add a caption (optional)..."
                maxLength={500}
                className="w-full min-h-[44px] px-3.5 py-2.5 theme-control bg-canvas border border-edge text-sm text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
              />

              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
                  <Timer className="w-4 h-4 text-warn-ink" />
                  <span>{preset === 'datapad' ? 'Purge timer:' : 'Auto-delete:'}</span>
                </label>
                <div className="flex items-center gap-1 bg-subtle p-1 theme-control">
                  {SELF_DESTRUCT_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setTtl(opt.value);
                        playCue('tap');
                      }}
                      className={`px-2.5 py-1.5 theme-control text-xs font-medium transition-colors ${
                        ttl === opt.value
                          ? 'bg-surface text-ink shadow-xs'
                          : 'text-muted hover:text-ink'
                      }`}
                    >
                      {opt.shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleRetake}
                  className="flex-1 min-h-[44px] theme-control border border-edge bg-canvas text-sm font-medium text-ink hover:bg-subtle"
                >
                  Retake
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={handleSend}
                  className="flex-1 min-h-[44px] theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover disabled:opacity-60 inline-flex items-center justify-center gap-2"
                >
                  <Send className="w-4 h-4" />
                  <span>
                    {sending
                      ? preset === 'datapad'
                        ? 'Transmitting...'
                        : 'Sending...'
                      : preset === 'datapad'
                        ? 'Transmit Capture'
                        : 'Send Photo'}
                  </span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
