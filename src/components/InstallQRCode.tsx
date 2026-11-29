import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Link2,
  RotateCcw,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import QRCode from 'qrcode';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import {resolveServerUrl} from '../lib/serverEndpoint';
import type {NetworkInfo} from '../shared/types';
import {GalacticGlyphs} from './DatapadChrome';

const CUSTOM_SHARE_URL_KEY = 'howl_custom_share_url';

export function validateInstallUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

interface InstallQRCodeProps {
  network?: NetworkInfo | null;
  compact?: boolean;
}

export const InstallQRCode: React.FC<InstallQRCodeProps> = ({network, compact = false}) => {
  const {isCloudOrigin, currentOrigin} = usePWAInstall();
  const {playCue} = useTheme();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [sourceMode, setSourceMode] = useState<'cloud' | 'lan'>(() =>
    isCloudOrigin ? 'cloud' : 'lan',
  );
  const [customUrlInput, setCustomUrlInput] = useState<string>(() => {
    try {
      return localStorage.getItem(CUSTOM_SHARE_URL_KEY) || '';
    } catch {
      return '';
    }
  });
  const [editingCustomUrl, setEditingCustomUrl] = useState(false);
  const [copied, setCopied] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);

  useEffect(() => {
    setSourceMode(isCloudOrigin ? 'cloud' : 'lan');
  }, [isCloudOrigin]);

  const lanUrl = network?.localUrls?.[0] || `http://localhost:${network?.port || 3000}`;
  const validatedCustomUrl = useMemo(() => validateInstallUrl(customUrlInput), [customUrlInput]);
  const hasInvalidCustom = customUrlInput.trim().length > 0 && !validatedCustomUrl;

  const activeUrl = useMemo(() => {
    if (sourceMode === 'lan') {
      return validateInstallUrl(lanUrl) || currentOrigin || 'http://localhost:3000';
    }
    if (validatedCustomUrl) {
      return validatedCustomUrl;
    }
    return validateInstallUrl(currentOrigin) || lanUrl;
  }, [sourceMode, lanUrl, validatedCustomUrl, currentOrigin]);

  const isHttpsActive = activeUrl.startsWith('https://');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activeUrl) return;
    let cancelled = false;

    const size = compact ? 168 : 204;
    QRCode.toCanvas(canvas, activeUrl, {
      width: size,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0E1311',
        light: '#FFFFFF',
      },
    })
      .then(() => {
        if (!cancelled) setQrError(null);
      })
      .catch(() => {
        if (!cancelled) setQrError('Could not render QR code for this address.');
      });

    return () => {
      cancelled = true;
    };
  }, [activeUrl, compact]);

  const handleSaveCustomUrl = (val: string) => {
    setCustomUrlInput(val);
    try {
      if (val.trim()) {
        localStorage.setItem(CUSTOM_SHARE_URL_KEY, val.trim());
      } else {
        localStorage.removeItem(CUSTOM_SHARE_URL_KEY);
      }
    } catch {
      // Ignore storage failures
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeUrl);
      playCue('tap');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in sandbox
    }
  };

  return (
    <div className="space-y-4">
      {/* Source Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 p-1 theme-control bg-subtle">
          <button
            type="button"
            onClick={() => {
              setSourceMode('cloud');
              playCue('tap');
            }}
            className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              sourceMode === 'cloud'
                ? 'bg-surface text-ink shadow-xs'
                : 'text-muted hover:text-ink'
            }`}
          >
            <Globe className="w-3.5 h-3.5 shrink-0" />
            <span>AI Studio HTTPS</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSourceMode('lan');
              playCue('tap');
            }}
            className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              sourceMode === 'lan'
                ? 'bg-surface text-ink shadow-xs'
                : 'text-muted hover:text-ink'
            }`}
          >
            <Wifi className="w-3.5 h-3.5 shrink-0" />
            <span>Home Wi-Fi PC</span>
          </button>
        </div>
        <GalacticGlyphs text="SCAN COMLINK" size="xs" />
      </div>

      {/* QR Code Display Card */}
      <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4">
        <div className="shrink-0 flex flex-col items-center">
          <div className="bg-white p-3 rounded-2xl border border-edge shadow-xs">
            {qrError ? (
              <div className="w-[168px] h-[168px] flex items-center justify-center text-center text-xs text-[#4A5852] p-3">
                {qrError}
              </div>
            ) : (
              <canvas
                ref={canvasRef}
                aria-label={`QR code for ${activeUrl}`}
                className="block rounded-md"
              />
            )}
          </div>
          <p className="mt-2 text-[11px] text-muted text-center">
            Point your Android camera here
          </p>
        </div>

        <div className="flex-1 min-w-0 w-full space-y-3">
          <div>
            <p className="text-xs text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>{sourceMode === 'cloud' ? 'Hosted Link' : 'Local Home Address'}</span>
              <span aria-hidden="true">·</span>
              <span className={isHttpsActive ? 'text-accent-ink font-medium' : 'text-warn-ink'}>
                {isHttpsActive ? 'HTTPS Ready' : 'HTTP Mode'}
              </span>
            </p>
            <div className="mt-1.5 theme-control bg-canvas border border-edge px-3 py-2.5">
              <p className="font-mono-tabular text-xs text-ink break-all select-all">
                {activeUrl}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={activeUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => playCue('tap')}
              className="min-h-[44px] px-3.5 py-2 theme-control bg-accent text-on-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              <span>Open Standalone Tab</span>
            </a>

            <button
              type="button"
              onClick={handleCopy}
              className="min-h-[44px] px-3.5 py-2 theme-control border border-edge bg-surface text-ink text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:bg-subtle transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-accent-ink shrink-0" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 shrink-0" />
                  <span>Copy Link</span>
                </>
              )}
            </button>
          </div>

          {sourceMode === 'cloud' && (
            <div className="pt-1 space-y-2">
              {!validatedCustomUrl && activeUrl.includes('ais-dev-') && (
                <p className="text-[11px] text-muted leading-relaxed">
                  Using your private developer preview link (
                  <span className="font-mono-tabular text-ink">ais-dev-…</span>): sign into your
                  same Google account on Chrome to install, or paste your{' '}
                  <strong className="text-ink">Shared App URL</strong> below for family phones.
                </p>
              )}
              {!editingCustomUrl ? (
                <button
                  type="button"
                  onClick={() => {
                    setEditingCustomUrl(true);
                    playCue('tap');
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-ink hover:underline"
                >
                  <Link2 className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {validatedCustomUrl
                      ? 'Edit Shared App Link'
                      : 'Paste AI Studio Shared App URL for family phones'}
                  </span>
                </button>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="howl-share-url" className="text-xs font-medium text-ink">
                      Shared App URL (optional)
                    </label>
                    {customUrlInput && (
                      <button
                        type="button"
                        onClick={() => {
                          handleSaveCustomUrl('');
                          playCue('tap');
                        }}
                        className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-ink"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reset</span>
                      </button>
                    )}
                  </div>
                  <input
                    id="howl-share-url"
                    type="url"
                    value={customUrlInput}
                    onChange={(e) => handleSaveCustomUrl(e.target.value)}
                    placeholder="https://ais-pre-....run.app"
                    className="w-full min-h-[40px] px-3 py-1.5 theme-control bg-canvas border border-edge text-xs font-mono-tabular text-ink placeholder:text-muted/60 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
                  />
                  {hasInvalidCustom ? (
                    <p className="text-[11px] text-warn-ink">
                      Enter a valid link starting with https:// or http://.
                    </p>
                  ) : (
                    <p className="text-[11px] text-muted leading-relaxed">
                      Tip: Click <strong>Share App</strong> in AI Studio and paste the{' '}
                      <span className="font-mono-tabular">ais-pre-…</span> URL here so family
                      Android phones can scan and install without your developer sign-in.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {sourceMode === 'lan' && (
            <div className="pt-0.5 space-y-2">
              {isCloudOrigin ? (
                <p className="text-xs text-muted leading-relaxed">
                  You are currently viewing AI Studio’s cloud preview, so the address above is an
                  internal container IP. When you run{' '}
                  <strong className="text-ink">Start-Howl-Windows11.ps1</strong> on your home PC,
                  this QR automatically switches to your real home Wi-Fi{' '}
                  <span className="font-mono-tabular text-ink">https://192.168.x.x:3000</span>{' '}
                  address.
                </p>
              ) : network?.httpsEnabled ? (
                <div className="space-y-2">
                  <p className="text-xs text-accent-ink inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>Local HTTPS active — full Android PWA install and camera enabled.</span>
                  </p>
                  {network.caCertAvailable && (
                    <div>
                      <a
                        href={resolveServerUrl('/api/install/ca-cert')}
                        download="Howl-Home-RootCA.crt"
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-3 theme-control border border-edge bg-surface text-xs font-medium text-ink hover:bg-subtle transition-colors whitespace-nowrap"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-accent-ink shrink-0" />
                        <span>Download Home CA Certificate (.crt)</span>
                      </a>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted leading-relaxed">
                  Running over plain HTTP on your LAN. Launch via{' '}
                  <strong className="text-ink">Start-Howl-Windows11.ps1</strong> to enable
                  automatic local HTTPS for full Android PWA install and live camera capture.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
