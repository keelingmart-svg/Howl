import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Link2,
  Package,
  RotateCcw,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import QRCode from 'qrcode';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import {formatBytes} from '../lib/api';
import {resolveServerUrl} from '../lib/serverEndpoint';
import type {NetworkInfo, StandaloneInstallersInfo} from '../shared/types';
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

type QrSourceMode = 'lan-apk' | 'github-apk' | 'cloud' | 'lan';

interface InstallQRCodeProps {
  network?: NetworkInfo | null;
  installers?: StandaloneInstallersInfo | null;
  compact?: boolean;
  preferApk?: boolean;
}

export const InstallQRCode: React.FC<InstallQRCodeProps> = ({
  network,
  installers = null,
  compact = false,
  preferApk = true,
}) => {
  const {isCloudOrigin, currentOrigin} = usePWAInstall();
  const {playCue} = useTheme();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const hasLocalApk = Boolean(installers?.androidApk.available);
  const hasGithubApk = Boolean(installers?.githubAndroidApkUrl);

  const pickBestDefaultMode = (): QrSourceMode => {
    if (preferApk && hasLocalApk) return 'lan-apk';
    if (preferApk && hasGithubApk) return 'github-apk';
    return isCloudOrigin ? 'cloud' : 'lan';
  };

  const [sourceMode, setSourceMode] = useState<QrSourceMode>(pickBestDefaultMode);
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

  // Auto-upgrade QR mode when a local APK or GitHub Release APK becomes available
  useEffect(() => {
    if (sourceMode === 'lan-apk' && !hasLocalApk) {
      setSourceMode(hasGithubApk ? 'github-apk' : isCloudOrigin ? 'cloud' : 'lan');
      return;
    }
    if (sourceMode === 'github-apk' && !hasGithubApk) {
      setSourceMode(hasLocalApk ? 'lan-apk' : isCloudOrigin ? 'cloud' : 'lan');
      return;
    }
    if (preferApk && (sourceMode === 'cloud' || sourceMode === 'lan')) {
      if (hasLocalApk) {
        setSourceMode('lan-apk');
      } else if (hasGithubApk) {
        setSourceMode('github-apk');
      }
    }
  }, [hasLocalApk, hasGithubApk, isCloudOrigin, preferApk, sourceMode]);

  const lanBaseUrl = (
    network?.localUrls?.[0] || `http://localhost:${network?.port || 3000}`
  ).replace(/\/+$/, '');
  const localApkUrl = `${isCloudOrigin ? currentOrigin.replace(/\/+$/, '') : lanBaseUrl}/api/install/package/android-apk`;
  const validatedCustomUrl = useMemo(() => validateInstallUrl(customUrlInput), [customUrlInput]);
  const hasInvalidCustom = customUrlInput.trim().length > 0 && !validatedCustomUrl;

  const activeUrl = useMemo(() => {
    if (sourceMode === 'lan-apk' && hasLocalApk) {
      return validateInstallUrl(localApkUrl) || currentOrigin || 'http://localhost:3000';
    }
    if (sourceMode === 'github-apk' && installers?.githubAndroidApkUrl) {
      return installers.githubAndroidApkUrl;
    }
    if (sourceMode === 'lan') {
      return validateInstallUrl(lanBaseUrl) || currentOrigin || 'http://localhost:3000';
    }
    if (validatedCustomUrl) {
      return validatedCustomUrl;
    }
    return validateInstallUrl(currentOrigin) || lanBaseUrl;
  }, [
    sourceMode,
    hasLocalApk,
    localApkUrl,
    installers?.githubAndroidApkUrl,
    lanBaseUrl,
    validatedCustomUrl,
    currentOrigin,
  ]);

  const isApkQr = sourceMode === 'lan-apk' || sourceMode === 'github-apk';
  const isHttpsActive = activeUrl.startsWith('https://');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activeUrl) return;
    let cancelled = false;

    const size = compact ? 168 : 200;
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

  const sourceLabel =
    sourceMode === 'lan-apk'
      ? `Direct APK on Home Wi-Fi${installers?.androidApk.sizeBytes ? ` · ${formatBytes(installers.androidApk.sizeBytes)}` : ''}`
      : sourceMode === 'github-apk'
        ? `Direct APK via GitHub Releases (${installers?.githubRepo || ''})`
        : sourceMode === 'lan'
          ? 'Home Wi-Fi Instant App'
          : 'Hosted Instant App';

  return (
    <div className="space-y-4">
      {/* Source Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 theme-control bg-subtle">
          {hasLocalApk && (
            <button
              type="button"
              onClick={() => {
                setSourceMode('lan-apk');
                playCue('tap');
              }}
              className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                sourceMode === 'lan-apk'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Package className="w-3.5 h-3.5 shrink-0" />
              <span>Wi-Fi APK</span>
            </button>
          )}
          {hasGithubApk && (
            <button
              type="button"
              onClick={() => {
                setSourceMode('github-apk');
                playCue('tap');
              }}
              className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                sourceMode === 'github-apk'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>GitHub APK</span>
            </button>
          )}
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
            <span>Web App Link</span>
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
            <span>Home Wi-Fi</span>
          </button>
        </div>
        <GalacticGlyphs text={isApkQr ? 'APK BEAM' : 'SCAN COMLINK'} size="xs" />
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
            {isApkQr ? 'Scan to download APK directly' : 'Point your phone camera here'}
          </p>
        </div>

        <div className="flex-1 min-w-0 w-full space-y-3">
          <div>
            <p className="text-xs text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>{sourceLabel}</span>
              <span aria-hidden="true">·</span>
              <span className={isHttpsActive || isApkQr ? 'text-accent-ink font-medium' : 'text-warn-ink'}>
                {isApkQr ? 'Direct Installer' : isHttpsActive ? 'HTTPS Ready' : 'HTTP Mode'}
              </span>
            </p>
            <div className="mt-1.5 theme-control bg-canvas border border-edge px-3 py-2.5">
              <p className="font-mono-tabular text-xs text-ink break-all select-all">
                {activeUrl}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isApkQr ? (
              <a
                href={activeUrl}
                download="Howl-Android.apk"
                target={sourceMode === 'github-apk' ? '_blank' : undefined}
                rel={sourceMode === 'github-apk' ? 'noopener noreferrer' : undefined}
                onClick={() => playCue('tap')}
                className="min-h-[44px] px-3.5 py-2 theme-control bg-accent text-on-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Download APK</span>
              </a>
            ) : (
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
            )}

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

          {sourceMode === 'lan-apk' && (
            <p className="text-xs text-muted leading-relaxed">
              Family Android phones on your home Wi-Fi can scan this QR code to download and
              install <strong className="text-ink">Howl-Android.apk</strong> straight from this PC
              with zero cables or cloud accounts.
            </p>
          )}

          {sourceMode === 'github-apk' && (
            <p className="text-xs text-muted leading-relaxed">
              Downloads the latest <strong className="text-ink">Howl-Android.apk</strong> directly
              from your GitHub Release—no ZIP unzipping or GitHub sign-in needed.
            </p>
          )}

          {sourceMode === 'cloud' && (
            <div className="pt-1 space-y-2">
              {!validatedCustomUrl && activeUrl.includes('ais-dev-') && (
                <p className="text-[11px] text-muted leading-relaxed">
                  Using your developer preview link (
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
                      Android phones can scan and install cleanly.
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
                  You are currently viewing the cloud preview. When running Howl on your home PC,
                  this QR switches to your real home Wi-Fi{' '}
                  <span className="font-mono-tabular text-ink">https://192.168.x.x:3000</span>{' '}
                  address.
                </p>
              ) : network?.httpsEnabled ? (
                <div className="space-y-2">
                  <p className="text-xs text-accent-ink inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>Local HTTPS active — full Android install and camera enabled.</span>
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
                  Running over plain HTTP on your LAN. Use{' '}
                  <strong className="text-ink">Start-Howl-Windows11.ps1</strong> for local HTTPS,
                  or host the standalone <strong className="text-ink">Howl-Android.apk</strong> in
                  Home & Vault for direct QR install.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
