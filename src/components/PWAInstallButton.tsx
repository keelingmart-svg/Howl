import React, {useState} from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Download,
  ExternalLink,
  Monitor,
  Package,
  QrCode,
  Smartphone,
  X,
} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import {formatBytes} from '../lib/api';
import {resolveServerUrl} from '../lib/serverEndpoint';
import type {NetworkInfo, StandaloneInstallersInfo} from '../shared/types';
import {GalacticGlyphs} from './DatapadChrome';
import {InstallQRCode} from './InstallQRCode';

interface PWAInstallButtonProps {
  network?: NetworkInfo | null;
  installers?: StandaloneInstallersInfo | null;
  variant?: 'primary' | 'subtle' | 'compact';
  showGuideWhenPromptUnavailable?: boolean;
  fullWidth?: boolean;
  allowInStandalone?: boolean;
  onOpenStandaloneSetup?: () => void;
}

type WizardTarget = 'android' | 'windows' | 'ios';

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  network = null,
  installers = null,
  variant = 'subtle',
  showGuideWhenPromptUnavailable = true,
  fullWidth = false,
  allowInStandalone = false,
  onOpenStandaloneSetup,
}) => {
  const {
    isInstallable,
    isInstalled,
    isInIframe,
    isCloudOrigin,
    currentOrigin,
    platform,
    isIOS,
    isWindows,
    isAndroid,
    install,
  } = usePWAInstall();
  const {playCue} = useTheme();

  const defaultTarget: WizardTarget =
    platform === 'ios' ? 'ios' : platform === 'windows' ? 'windows' : 'android';
  const [showWizard, setShowWizard] = useState(false);
  const [target, setTarget] = useState<WizardTarget>(defaultTarget);
  const [copiedServer, setCopiedServer] = useState(false);

  // Suppress button when already running as an installed standalone app (unless explicitly shown for sharing)
  if (isInstalled && !allowInStandalone) {
    return null;
  }

  if (!isInstallable && !isIOS && !showGuideWhenPromptUnavailable) {
    return null;
  }

  const hasLocalApk = Boolean(installers?.androidApk.available);
  const hasGithubApk = Boolean(installers?.githubAndroidApkUrl);
  const hasAnyApk = hasLocalApk || hasGithubApk;

  const hasLocalExe = Boolean(installers?.windowsExe.available);
  const hasGithubExe = Boolean(installers?.githubWindowsExeUrl);
  const hasAnyExe = hasLocalExe || hasGithubExe;

  const apkDownloadHref = hasLocalApk
    ? resolveServerUrl('/api/install/package/android-apk')
    : installers?.githubAndroidApkUrl || null;
  const apkSourceMeta = hasLocalApk
    ? `Home Wi-Fi PC · ${formatBytes(installers!.androidApk.sizeBytes)}`
    : hasGithubApk
      ? `GitHub Releases · ${installers!.githubRepo}`
      : null;

  const exeDownloadHref = hasLocalExe
    ? resolveServerUrl('/api/install/package/windows-exe')
    : installers?.githubWindowsExeUrl || null;
  const exeSourceMeta = hasLocalExe
    ? `Home Wi-Fi PC · ${formatBytes(installers!.windowsExe.sizeBytes)}`
    : hasGithubExe
      ? `GitHub Releases · ${installers!.githubRepo}`
      : null;
  const windowsKitDownloadHref = installers?.windowsKitDownloadUrl
    ? resolveServerUrl(installers.windowsKitDownloadUrl)
    : null;

  const homeServerAddress = isCloudOrigin
    ? currentOrigin
    : network?.localUrls?.[0] || currentOrigin || `http://localhost:${network?.port || 3000}`;

  const label =
    variant === 'compact'
      ? 'Install'
      : isInstalled
        ? 'Install on Devices'
        : isAndroid
          ? hasAnyApk
            ? 'Install Android App'
            : 'Install on Android'
          : isIOS
            ? 'Install on iPhone'
            : isWindows
              ? hasAnyExe
                ? 'Install Desktop App'
                : 'Install Howl'
              : 'Install Howl';

  const Icon =
    variant === 'compact'
      ? QrCode
      : isAndroid
        ? Smartphone
        : isWindows
          ? Monitor
          : Package;

  const widthClass = fullWidth ? 'w-full' : '';
  const buttonClass =
    variant === 'primary'
      ? `${widthClass} inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover active:scale-[0.98] transition-all whitespace-nowrap shrink-0`
      : variant === 'compact'
        ? `${widthClass} inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 theme-control border border-edge bg-surface text-ink text-xs font-medium hover:bg-subtle active:scale-[0.98] transition-all whitespace-nowrap shrink-0`
        : `${widthClass} inline-flex items-center justify-center gap-2 min-h-[44px] px-3.5 py-2 theme-control border border-edge bg-surface text-ink text-sm font-medium hover:bg-subtle active:scale-[0.98] transition-all whitespace-nowrap shrink-0`;

  const detectedDeviceLabel = isAndroid
    ? 'Detected: Android phone'
    : isWindows
      ? 'Detected: Windows 11 PC'
      : isIOS
        ? 'Detected: iPhone / iPad'
        : 'Choose your device below';

  const handleOpenWizard = () => {
    playCue('tap');
    setTarget(platform === 'ios' ? 'ios' : platform === 'windows' ? 'windows' : 'android');
    setShowWizard(true);
  };

  const handleCopyHomeAddress = async () => {
    try {
      await navigator.clipboard.writeText(homeServerAddress);
      playCue('tap');
      setCopiedServer(true);
      window.setTimeout(() => setCopiedServer(false), 2000);
    } catch {
      // Clipboard blocked in sandbox
    }
  };

  const step1Ready =
    target === 'windows'
      ? hasAnyExe || Boolean(windowsKitDownloadHref)
      : target === 'android'
        ? hasAnyApk
        : true;

  return (
    <>
      <button type="button" onClick={handleOpenWizard} className={buttonClass}>
        <Icon className="w-4 h-4 shrink-0" />
        <span>{label}</span>
      </button>

      {showWizard && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => setShowWizard(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="howl-install-wizard-title"
            className="w-full sm:max-w-xl max-h-[92vh] flex flex-col rounded-t-3xl sm:theme-card datapad-panel bg-surface border border-edge shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile drag handle */}
            <div className="pt-3 pb-1 flex justify-center sm:hidden shrink-0">
              <div className="w-10 h-1.5 bg-edge rounded-full" />
            </div>

            {/* Header */}
            <div className="px-5 sm:px-6 pt-3 sm:pt-5 pb-4 border-b border-edge flex items-start justify-between gap-4 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h3
                    id="howl-install-wizard-title"
                    className="font-display text-xl font-semibold text-ink text-balance"
                  >
                    Install Standalone Howl
                  </h3>
                  <GalacticGlyphs text="INSTALL" size="sm" />
                </div>
                <p className="mt-1 text-xs text-muted flex flex-wrap items-center gap-x-2">
                  <span>{detectedDeviceLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {hasAnyApk || hasAnyExe
                      ? 'Direct installer ready'
                      : 'Instant app & builder ready'}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowWizard(false)}
                aria-label="Close install wizard"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-1 flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-ink transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Wizard Body */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-5 sm:px-6 py-5 space-y-5">
              {/* Target Device Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted">Installing on:</span>
                <div className="inline-flex items-center gap-1 p-1 theme-control bg-subtle">
                  <button
                    type="button"
                    onClick={() => {
                      setTarget('android');
                      playCue('tap');
                    }}
                    className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      target === 'android'
                        ? 'bg-surface text-ink shadow-xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                    <span>{isAndroid ? 'This Android' : 'Family Android'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTarget('windows');
                      playCue('tap');
                    }}
                    className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      target === 'windows'
                        ? 'bg-surface text-ink shadow-xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Monitor className="w-3.5 h-3.5 shrink-0" />
                    <span>{isWindows ? 'This Windows PC' : 'Windows 11'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTarget('ios');
                      playCue('tap');
                    }}
                    className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      target === 'ios'
                        ? 'bg-surface text-ink shadow-xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                    <span>iPhone</span>
                  </button>
                </div>
              </div>

              {/* ANDROID TARGET VIEW */}
              {target === 'android' && (
                <div className="space-y-5">
                  {/* Single Dominant Focal Hero */}
                  {hasAnyApk && apkDownloadHref ? (
                    <div className="theme-control bg-accent-soft border border-edge p-4 sm:p-5 space-y-3">
                      <div className="space-y-1">
                        <p className="text-xs text-accent-ink font-medium">{apkSourceMeta}</p>
                        <h4 className="font-display text-lg font-semibold text-ink">
                          {isAndroid
                            ? 'Download Howl Android App (.apk)'
                            : 'Scan on Android to Download APK'}
                        </h4>
                        <p className="text-xs sm:text-sm text-muted leading-relaxed">
                          {isAndroid
                            ? 'Installs directly as a standalone native Android app with the wolf icon and camera access—no Chrome required.'
                            : 'Point any family Android phone camera at the QR code below to download and install Howl-Android.apk directly.'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <a
                          href={apkDownloadHref}
                          download="Howl-Android.apk"
                          target={!hasLocalApk ? '_blank' : undefined}
                          rel={!hasLocalApk ? 'noopener noreferrer' : undefined}
                          onClick={() => playCue('transmit')}
                          className="min-h-[46px] px-4 theme-control bg-accent text-on-accent text-sm font-semibold hover:bg-accent-hover active:scale-[0.98] inline-flex items-center justify-center gap-2 whitespace-nowrap"
                        >
                          <Download className="w-4 h-4 shrink-0" />
                          <span>Download Howl-Android.apk</span>
                        </a>
                        {isAndroid && isInstallable && !isInIframe && (
                          <button
                            type="button"
                            onClick={async () => {
                              const accepted = await install();
                              if (accepted) setShowWizard(false);
                            }}
                            className="min-h-[44px] px-3.5 theme-control border border-edge bg-surface text-ink text-xs font-medium hover:bg-subtle whitespace-nowrap"
                          >
                            Or Install Instant Web App
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="theme-control bg-subtle border border-edge p-4 sm:p-5 space-y-3">
                      <div className="space-y-1">
                        <p className="text-xs text-muted">
                          No Android APK hosted or linked yet · Instant install available now
                        </p>
                        <h4 className="font-display text-lg font-semibold text-ink">
                          {isAndroid
                            ? isInIframe
                              ? 'Open Standalone Tab to Install on Android'
                              : 'Install Howl on This Android Phone'
                            : 'Install on Android via Camera QR'}
                        </h4>
                        <p className="text-xs sm:text-sm text-muted leading-relaxed">
                          {isAndroid
                            ? isInIframe
                              ? 'Open Howl outside this preview frame in Chrome, then tap Install to add the full-screen wolf-icon app. (Native .apk files are built using the Windows 11 Kit or GitHub Actions.)'
                              : 'Tap Install Now below to add Howl to your Android home screen with zero browser bars. (Native .apk files are built using the Windows 11 Kit or GitHub Actions.)'
                            : 'Scan the QR code below with your Android camera to install right now. Native .apk binaries cannot be compiled inside this Linux cloud preview—use the Windows 11 Kit or GitHub Auto-Releases to generate Howl-Android.apk.'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        {isAndroid && isInstallable && !isInIframe ? (
                          <button
                            type="button"
                            onClick={async () => {
                              const accepted = await install();
                              if (accepted) setShowWizard(false);
                            }}
                            className="min-h-[46px] px-4 theme-control bg-accent text-on-accent text-sm font-semibold hover:bg-accent-hover inline-flex items-center gap-2 whitespace-nowrap"
                          >
                            <Download className="w-4 h-4 shrink-0" />
                            <span>Install Now</span>
                          </button>
                        ) : isInIframe && currentOrigin ? (
                          <a
                            href={currentOrigin}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => playCue('tap')}
                            className="min-h-[46px] px-4 theme-control bg-accent text-on-accent text-sm font-semibold hover:bg-accent-hover inline-flex items-center gap-2 whitespace-nowrap"
                          >
                            <ExternalLink className="w-4 h-4 shrink-0" />
                            <span>Open in Standalone Tab</span>
                          </a>
                        ) : null}

                        {onOpenStandaloneSetup && (
                          <button
                            type="button"
                            onClick={() => {
                              playCue('tap');
                              setShowWizard(false);
                              onOpenStandaloneSetup();
                            }}
                            className="min-h-[44px] px-3.5 theme-control border border-edge bg-surface text-ink text-xs font-medium hover:bg-canvas inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <span>Set Up Direct APK Hosting</span>
                            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Scannable QR Code (auto-picks Wi-Fi APK -> GitHub APK -> Web App) */}
                  <InstallQRCode network={network} installers={installers} compact preferApk />
                </div>
              )}

              {/* WINDOWS 11 TARGET VIEW */}
              {target === 'windows' && (
                <div className="space-y-5">
                  {hasAnyExe && exeDownloadHref ? (
                    <div className="theme-control bg-accent-soft border border-edge p-4 sm:p-5 space-y-3">
                      <div className="space-y-1">
                        <p className="text-xs text-accent-ink font-medium">{exeSourceMeta}</p>
                        <h4 className="font-display text-lg font-semibold text-ink">
                          Download Windows 11 Desktop App (.exe)
                        </h4>
                        <p className="text-xs sm:text-sm text-muted leading-relaxed">
                          Native standalone desktop window with the private home server and system
                          tray built inside—no Chrome required.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <a
                          href={exeDownloadHref}
                          download="Howl-Windows11-Setup.exe"
                          target={!hasLocalExe ? '_blank' : undefined}
                          rel={!hasLocalExe ? 'noopener noreferrer' : undefined}
                          onClick={() => playCue('transmit')}
                          className="min-h-[46px] px-4 theme-control bg-accent text-on-accent text-sm font-semibold hover:bg-accent-hover active:scale-[0.98] inline-flex items-center justify-center gap-2 whitespace-nowrap"
                        >
                          <Download className="w-4 h-4 shrink-0" />
                          <span>Download Howl-Windows11-Setup.exe</span>
                        </a>
                        {isInstallable && !isInIframe && (
                          <button
                            type="button"
                            onClick={async () => {
                              const accepted = await install();
                              if (accepted) setShowWizard(false);
                            }}
                            className="min-h-[44px] px-3.5 theme-control border border-edge bg-surface text-ink text-xs font-medium hover:bg-subtle whitespace-nowrap"
                          >
                            Or Install Instant Window
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="theme-control bg-subtle border border-edge p-4 sm:p-5 space-y-3">
                      <div className="space-y-1">
                        <p className="text-xs text-accent-ink font-medium">
                          {windowsKitDownloadHref
                            ? 'Ready to download now · Includes double-click .exe/.apk builder & Wi-Fi server'
                            : 'Instant desktop window & builder ready'}
                        </p>
                        <h4 className="font-display text-lg font-semibold text-ink">
                          {windowsKitDownloadHref
                            ? 'Download Windows 11 Standalone Kit (.zip)'
                            : isInstallable && !isInIframe
                              ? 'Install Howl Desktop Window Now'
                              : 'Get Howl Standalone on Windows 11'}
                        </h4>
                        <p className="text-xs sm:text-sm text-muted leading-relaxed">
                          {windowsKitDownloadHref
                            ? 'Unzip anywhere on your Windows 11 PC and double-click Build-Howl-Apps.bat to create Howl-Windows11-Setup.exe (with embedded home server) and Howl-Android.apk—or double-click Start-Howl-Windows11.bat to run immediately on home Wi-Fi.'
                            : isInIframe
                              ? 'Open Howl in its own Edge or Chrome tab for instant desktop install—or unlock your household to download the Windows 11 Standalone Kit.'
                              : 'Click Install Desktop Window for immediate taskbar install, or unlock your household to download the Windows 11 Standalone Kit.'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        {windowsKitDownloadHref && (
                          <a
                            href={windowsKitDownloadHref}
                            download="Howl-Windows11-Kit.zip"
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => playCue('transmit')}
                            className="min-h-[46px] px-4 theme-control bg-accent text-on-accent text-sm font-semibold hover:bg-accent-hover active:scale-[0.98] inline-flex items-center justify-center gap-2 whitespace-nowrap"
                          >
                            <Download className="w-4 h-4 shrink-0" />
                            <span>Download Windows 11 Kit (.zip)</span>
                          </a>
                        )}

                        {isInstallable && !isInIframe ? (
                          <button
                            type="button"
                            onClick={async () => {
                              const accepted = await install();
                              if (accepted) setShowWizard(false);
                            }}
                            className={`min-h-[46px] px-4 theme-control text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap ${
                              windowsKitDownloadHref
                                ? 'border border-edge bg-surface text-ink hover:bg-canvas'
                                : 'bg-accent text-on-accent hover:bg-accent-hover'
                            }`}
                          >
                            <Download className="w-4 h-4 shrink-0" />
                            <span>Install Desktop Window</span>
                          </button>
                        ) : currentOrigin ? (
                          <a
                            href={currentOrigin}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => playCue('tap')}
                            className={`min-h-[46px] px-4 theme-control text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap ${
                              windowsKitDownloadHref
                                ? 'border border-edge bg-surface text-ink hover:bg-canvas'
                                : 'bg-accent text-on-accent hover:bg-accent-hover'
                            }`}
                          >
                            <ExternalLink className="w-4 h-4 shrink-0" />
                            <span>Open Standalone Tab</span>
                          </a>
                        ) : null}

                        {onOpenStandaloneSetup && (
                          <button
                            type="button"
                            onClick={() => {
                              playCue('tap');
                              setShowWizard(false);
                              onOpenStandaloneSetup();
                            }}
                            className="min-h-[44px] px-3.5 theme-control border border-edge bg-surface text-ink text-xs font-medium hover:bg-canvas inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <span>GitHub Releases & Local Hosting</span>
                            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {installers?.githubReleasesUrl && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted px-1">
                      <span>GitHub Releases connected: {installers.githubRepo}</span>
                      <a
                        href={installers.githubReleasesUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-accent-ink hover:underline"
                      >
                        <span>View all releases</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}
                </div>
              )}

              {/* IPHONE / IPAD TARGET VIEW */}
              {target === 'ios' && (
                <div className="space-y-4">
                  <InstallQRCode network={network} installers={installers} compact preferApk={false} />
                  <ol className="space-y-2 text-xs sm:text-sm text-muted leading-relaxed list-decimal list-inside">
                    <li>
                      Open Howl in <strong className="text-ink">Safari</strong> by scanning the QR
                      code above.
                    </li>
                    <li>
                      Tap Safari’s <strong className="text-ink">Share</strong> button and select{' '}
                      <strong className="text-ink">Add to Home Screen</strong>.
                    </li>
                    <li>
                      Tap <strong className="text-ink">Add</strong> to place Howl with its wolf
                      icon on your home screen.
                    </li>
                  </ol>
                </div>
              )}

              {/* Compact 3-Step Status Checklist */}
              <div className="pt-4 border-t border-edge space-y-2.5">
                <p className="text-xs font-semibold text-ink">Quick Setup Checklist</p>
                <div className="space-y-2 text-xs text-muted">
                  <div className="flex items-start gap-2.5">
                    {step1Ready ? (
                      <CheckCircle2 className="w-4 h-4 text-accent-ink shrink-0 mt-0.5" />
                    ) : (
                      <Circle className="w-4 h-4 text-muted/60 shrink-0 mt-0.5" />
                    )}
                    <p className="leading-relaxed">
                      <strong className="text-ink">1. Standalone Package:</strong>{' '}
                      {step1Ready
                        ? target === 'windows'
                          ? hasAnyExe
                            ? `Ready via ${exeSourceMeta}`
                            : 'Windows 11 Standalone Kit (.zip) ready to download now'
                          : target === 'android'
                            ? `Ready via ${apkSourceMeta}`
                            : 'Safari Home Screen install ready'
                        : 'Instant Android install works now via QR, or build a native .apk with the Windows 11 Kit / GitHub Actions.'}
                    </p>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <Circle className="w-4 h-4 text-muted/60 shrink-0 mt-0.5" />
                    <p className="leading-relaxed">
                      <strong className="text-ink">2. Install on Device:</strong>{' '}
                      {target === 'android'
                        ? 'Scan the QR code or tap Download APK, then allow Chrome/Files to install Howl.'
                        : target === 'windows'
                          ? 'Run Howl-Windows11-Setup.exe once—it launches Howl and starts your private home server automatically.'
                          : 'Use Safari Share → Add to Home Screen.'}
                    </p>
                  </div>
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Circle className="w-4 h-4 text-muted/60 shrink-0 mt-0.5" />
                      <p className="leading-relaxed">
                        <strong className="text-ink">3. Home Server Address:</strong>{' '}
                        <span className="font-mono-tabular text-ink break-all">
                          {homeServerAddress}
                        </span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyHomeAddress}
                      className="inline-flex items-center gap-1 text-accent-ink font-medium hover:underline shrink-0"
                    >
                      {copiedServer ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Pinned Bottom Action Bar */}
            <div className="px-5 sm:px-6 py-3.5 border-t border-edge bg-canvas/50 shrink-0">
              <button
                type="button"
                onClick={() => setShowWizard(false)}
                className="w-full min-h-[48px] theme-control bg-accent text-on-accent text-sm font-semibold hover:bg-accent-hover transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
