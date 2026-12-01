import React, {useEffect, useRef, useState} from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Monitor,
  Package,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import {api, formatBytes, formatTimeShort} from '../lib/api';
import {resolveServerUrl} from '../lib/serverEndpoint';
import type {
  InstallerPackageKind,
  NetworkInfo,
  StandaloneInstallersInfo,
} from '../shared/types';
import {GalacticGlyphs} from './DatapadChrome';
import {InstallQRCode} from './InstallQRCode';
import {PWAInstallButton} from './PWAInstallButton';
import {ServerConnector} from './ServerConnector';

interface StandaloneAppCenterProps {
  token: string;
  network: NetworkInfo;
  installers: StandaloneInstallersInfo;
  onInstallersChange: (next: StandaloneInstallersInfo) => void;
  embedded?: boolean;
}

export const StandaloneAppCenter: React.FC<StandaloneAppCenterProps> = ({
  token,
  network,
  installers,
  onInstallersChange,
  embedded = false,
}) => {
  const {playCue} = useTheme();
  const {
    isDesktopApp,
    isNativeAndroid,
    isAndroid,
    isInstallable,
    isInIframe,
    currentOrigin,
    install,
  } = usePWAInstall();

  const [repoInput, setRepoInput] = useState(installers.githubRepo || '');
  const [savingRepo, setSavingRepo] = useState(false);
  const [uploadingKind, setUploadingKind] = useState<InstallerPackageKind | null>(null);
  const [deletingKind, setDeletingKind] = useState<InstallerPackageKind | null>(null);
  const [dragTarget, setDragTarget] = useState<InstallerPackageKind | null>(null);
  const [statusNotice, setStatusNotice] = useState<{
    tone: 'ok' | 'warn';
    text: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [downloadingScript, setDownloadingScript] = useState<
    'menu-bat' | 'windows-exe' | 'android-apk' | 'ps1' | 'bat' | null
  >(null);
  const [scriptPreview, setScriptPreview] = useState<{
    filename: string;
    runHint: string;
    content: string;
  } | null>(null);
  const [showAdvancedLocal, setShowAdvancedLocal] = useState(false);
  const [showHostToolsMobile, setShowHostToolsMobile] = useState(false);

  const apkInputRef = useRef<HTMLInputElement | null>(null);
  const exeInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRepoInput(installers.githubRepo || '');
  }, [installers.githubRepo]);

  const copyText = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      playCue('tap');
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Clipboard blocked in sandbox
    }
  };

  const handleSaveGithubRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRepo(true);
    setStatusNotice(null);
    try {
      const res = await api.saveGithubRepo(token, repoInput.trim());
      onInstallersChange(res.installers);
      playCue('transmit');
      setStatusNotice({
        tone: 'ok',
        text: res.installers.githubRepo
          ? `Connected GitHub Releases for ${res.installers.githubRepo} — direct APK & EXE downloads and QR codes are now active.`
          : 'Disconnected GitHub Releases repository.',
      });
    } catch (err) {
      playCue('alert');
      setStatusNotice({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'Could not save GitHub repository.',
      });
    } finally {
      setSavingRepo(false);
    }
  };

  const handleUploadPackage = async (kind: InstallerPackageKind, file: File | null | undefined) => {
    if (!file) return;
    const expectedExt = kind === 'android-apk' ? '.apk' : '.exe';
    if (!file.name.toLowerCase().endsWith(expectedExt)) {
      playCue('alert');
      setStatusNotice({
        tone: 'warn',
        text:
          kind === 'android-apk'
            ? 'Please choose a valid Android .apk installer file.'
            : 'Please choose a valid Windows 11 .exe installer file.',
      });
      return;
    }

    setUploadingKind(kind);
    setStatusNotice(null);
    try {
      const res = await api.uploadInstallerPackage(token, kind, file);
      onInstallersChange(res.installers);
      playCue('transmit');
      setStatusNotice({
        tone: 'ok',
        text:
          kind === 'android-apk'
            ? 'Howl-Android.apk is now hosted on this home PC! Family Android phones can scan the QR code above to install over Wi-Fi.'
            : 'Howl-Windows11-Setup.exe is now hosted on this home PC and ready for one-click download.',
      });
    } catch (err) {
      playCue('alert');
      setStatusNotice({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'Failed to upload installer package.',
      });
    } finally {
      setUploadingKind(null);
      if (apkInputRef.current) apkInputRef.current.value = '';
      if (exeInputRef.current) exeInputRef.current.value = '';
    }
  };

  const handleDeletePackage = async (kind: InstallerPackageKind) => {
    setDeletingKind(kind);
    setStatusNotice(null);
    try {
      const res = await api.deleteInstallerPackage(token, kind);
      onInstallersChange(res.installers);
      playCue('tap');
      setStatusNotice({
        tone: 'ok',
        text:
          kind === 'android-apk'
            ? 'Removed uploaded Android APK from this PC.'
            : 'Removed uploaded Windows 11 EXE from this PC.',
      });
    } catch (err) {
      playCue('alert');
      setStatusNotice({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'Could not remove hosted installer.',
      });
    } finally {
      setDeletingKind(null);
    }
  };

  const triggerScriptDownload = (filename: string, content: string, runHint: string) => {
    setScriptPreview({filename, content, runHint});
    const blob = new Blob([content], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleFetchBuilder = async (target: 'menu-bat' | 'windows-exe' | 'android-apk') => {
    setDownloadingScript(target);
    try {
      const text = await api.fetchBuildScript(token, target);
      const filename =
        target === 'menu-bat'
          ? 'Build-Howl-Apps.bat'
          : target === 'android-apk'
            ? 'Build-Howl-Android-APK.ps1'
            : 'Build-Howl-Windows-EXE.ps1';
      const runHint =
        target === 'menu-bat'
          ? 'Double-click Build-Howl-Apps.bat inside your exported Howl folder'
          : `powershell -ExecutionPolicy Bypass -File .\\scripts\\${filename}`;
      triggerScriptDownload(filename, text, runHint);
      playCue('transmit');
    } catch (err) {
      playCue('alert');
      setStatusNotice({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'Could not prepare builder script.',
      });
    } finally {
      setDownloadingScript(null);
    }
  };

  const handleFetchHomeServerScript = async (format: 'ps1' | 'bat') => {
    setDownloadingScript(format);
    try {
      const text = await api.fetchWindowsScript(token, format);
      const filename = format === 'ps1' ? 'Start-Howl-Windows11.ps1' : 'Start-Howl-Windows11.bat';
      const runHint =
        format === 'ps1'
          ? 'powershell -ExecutionPolicy Bypass -File .\\Start-Howl-Windows11.ps1'
          : 'Double-click Start-Howl-Windows11.bat inside your Howl folder';
      triggerScriptDownload(filename, text, runHint);
      playCue('transmit');
    } catch (err) {
      playCue('alert');
      setStatusNotice({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'Could not prepare home launcher.',
      });
    } finally {
      setDownloadingScript(null);
    }
  };

  const apkDirectHref = installers.androidApk.available
    ? resolveServerUrl('/api/install/package/android-apk')
    : installers.githubAndroidApkUrl;
  const exeDirectHref = installers.windowsExe.available
    ? resolveServerUrl('/api/install/package/windows-exe')
    : installers.githubWindowsExeUrl;
  const windowsKitHref = installers.windowsKitDownloadUrl
    ? resolveServerUrl(installers.windowsKitDownloadUrl)
    : null;

  const winFirewallCmd = `New-NetFirewallRule -DisplayName "Howl Home Messenger (LAN Only)" -Direction Inbound -Protocol TCP -LocalPort ${network.port} -Profile Private -Action Allow`;

  return (
    <div
      className={
        embedded
          ? 'space-y-5'
          : 'theme-card datapad-panel datapad-brackets bg-surface border border-edge p-5 sm:p-6 space-y-6'
      }
    >
      {/* Header */}
      {!embedded && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="font-display text-xl font-semibold text-ink">
                Standalone App Center
              </h3>
              <GalacticGlyphs text="DEPLOY" size="sm" />
            </div>
            <p className="mt-1 text-sm text-muted">
              Host <strong className="text-ink">Howl-Android.apk</strong> and{' '}
              <strong className="text-ink">Howl-Windows11-Setup.exe</strong> directly on your home PC
              or via GitHub Auto-Releases so every family device installs in one tap.
            </p>
          </div>
          <PWAInstallButton
            network={network}
            installers={installers}
            variant="primary"
            showGuideWhenPromptUnavailable
            allowInStandalone
          />
        </div>
      )}

      {/* Native Runtime Banners */}
      {isDesktopApp && (
        <div className="theme-control bg-accent-soft border border-edge p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-ink">
              Running Standalone Windows 11 Desktop App
            </p>
            <p className="text-xs text-muted mt-0.5">
              Embedded private home server is active. Closing the window keeps Howl running in your
              Windows system tray so family phones stay connected.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              playCue('tap');
              void window.howlDesktop?.openDataFolder();
            }}
            className="min-h-[44px] px-4 theme-control bg-surface border border-edge text-ink text-xs font-semibold hover:bg-subtle inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-4 h-4 shrink-0" />
            <span>Open Data Folder</span>
          </button>
        </div>
      )}

      {isNativeAndroid && (
        <ServerConnector defaultExpanded onServerChanged={() => window.location.reload()} />
      )}

      {statusNotice && (
        <div
          role="status"
          className={`theme-control px-4 py-3 text-sm font-medium ${
            statusNotice.tone === 'ok'
              ? 'bg-accent-soft text-accent-ink'
              : 'bg-warn-soft border border-warn-edge text-warn-ink'
          }`}
        >
          {statusNotice.text}
        </div>
      )}

      {/* 1. Live Direct Downloads + Family Android QR */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-1">
        <div className="lg:col-span-7">
          <InstallQRCode network={network} installers={installers} preferApk />
        </div>

        <div className="lg:col-span-5 space-y-4 lg:border-l lg:border-edge lg:pl-6">
          <h4 className="text-sm font-semibold text-ink">Ready-to-Install Downloads</h4>

          {/* Windows 11 Download Row */}
          <div className="py-3 border-y border-edge space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink flex items-center gap-2">
                  <Monitor className="w-4 h-4 text-accent-ink shrink-0" />
                  <span>
                    {exeDirectHref
                      ? 'Howl for Windows 11 (.exe)'
                      : 'Windows 11 Standalone Kit (.zip)'}
                  </span>
                </p>
                <p className="mt-0.5 text-xs text-muted leading-relaxed">
                  {installers.windowsExe.available
                    ? `Hosted on home PC · ${formatBytes(installers.windowsExe.sizeBytes)} · ${formatTimeShort(installers.windowsExe.updatedAt)}`
                    : installers.githubWindowsExeUrl
                      ? `GitHub Releases · ${installers.githubRepo}`
                      : windowsKitHref
                        ? 'Ready now · Unzip & double-click Build-Howl-Apps.bat for .exe/.apk, or Start-Howl-Windows11.bat to run on home Wi-Fi'
                        : 'Upload a built Howl-Windows11-Setup.exe here, or download the fresh Windows 11 Kit from your live Howl web preview to rebuild'}
                </p>
              </div>
              {exeDirectHref ? (
                <a
                  href={exeDirectHref}
                  download="Howl-Windows11-Setup.exe"
                  target={!installers.windowsExe.available ? '_blank' : undefined}
                  rel={!installers.windowsExe.available ? 'noopener noreferrer' : undefined}
                  onClick={() => playCue('transmit')}
                  className="min-h-[44px] px-3.5 theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Download .exe</span>
                </a>
              ) : windowsKitHref ? (
                <a
                  href={windowsKitHref}
                  download="Howl-Windows11-Kit.zip"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => playCue('transmit')}
                  className="min-h-[44px] px-3.5 theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Download Kit</span>
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => exeInputRef.current?.click()}
                  className="min-h-[44px] px-3 theme-control border border-edge bg-canvas text-ink text-xs font-medium hover:bg-subtle whitespace-nowrap shrink-0"
                >
                  Upload EXE
                </button>
              )}
            </div>
          </div>

          {/* Android Download / Instant Install Row */}
          <div className="pb-3 border-b border-edge space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-accent-ink shrink-0" />
                  <span>
                    {apkDirectHref ? 'Howl for Android (.apk)' : 'Howl for Android (Instant App)'}
                  </span>
                </p>
                <p className="mt-0.5 text-xs text-muted leading-relaxed">
                  {installers.androidApk.available
                    ? `Hosted on home PC · ${formatBytes(installers.androidApk.sizeBytes)} · ${formatTimeShort(installers.androidApk.updatedAt)}`
                    : installers.githubAndroidApkUrl
                      ? `GitHub Releases · ${installers.githubRepo}`
                      : 'Install full-screen right now via Chrome or the QR code · Native .apk requires building via the Windows Kit or GitHub Actions'}
                </p>
              </div>
              {apkDirectHref ? (
                <a
                  href={apkDirectHref}
                  download="Howl-Android.apk"
                  target={!installers.androidApk.available ? '_blank' : undefined}
                  rel={!installers.androidApk.available ? 'noopener noreferrer' : undefined}
                  onClick={() => playCue('transmit')}
                  className="min-h-[44px] px-3.5 theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Download .apk</span>
                </a>
              ) : isAndroid && isInstallable && !isInIframe ? (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="min-h-[44px] px-3.5 theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Install Now</span>
                </button>
              ) : currentOrigin ? (
                <a
                  href={currentOrigin}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => playCue('tap')}
                  className="min-h-[44px] px-3.5 theme-control border border-edge bg-canvas text-ink text-xs font-semibold hover:bg-subtle inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  <span>Open Android App</span>
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => apkInputRef.current?.click()}
                  className="min-h-[44px] px-3 theme-control border border-edge bg-canvas text-ink text-xs font-medium hover:bg-subtle whitespace-nowrap shrink-0"
                >
                  Upload APK
                </button>
              )}
            </div>
          </div>

          {network.caCertAvailable && (
            <a
              href={resolveServerUrl('/api/install/ca-cert')}
              download="Howl-Home-RootCA.crt"
              className="min-h-[42px] px-3.5 theme-control border border-edge bg-canvas text-ink text-xs font-medium hover:bg-subtle inline-flex items-center gap-2 whitespace-nowrap"
            >
              <ShieldCheck className="w-4 h-4 text-accent-ink shrink-0" />
              <span>Download Home Root CA (.crt)</span>
            </a>
          )}
        </div>
      </div>

      {/* Mobile toggle for PC Host & Build Tools */}
      <div className="lg:hidden pt-3 border-t border-edge">
        <button
          type="button"
          onClick={() => {
            playCue('tap');
            setShowHostToolsMobile((prev) => !prev);
          }}
          className="w-full min-h-[44px] px-4 theme-control bg-subtle text-ink text-xs font-medium hover:bg-edge flex items-center justify-between gap-2"
        >
          <span>PC Host Uploads, GitHub Releases & Build Scripts</span>
          <span className="text-accent-ink">{showHostToolsMobile ? 'Hide' : 'Show'}</span>
        </button>
      </div>

      {/* 2. Host Installers on Home PC (Drag-and-Drop Vault) */}
      <div className={`${showHostToolsMobile ? 'block' : 'hidden'} lg:block space-y-5`}>
      <div className="pt-4 lg:pt-5 lg:border-t border-edge space-y-3">
        <div>
          <h4 className="text-sm font-semibold text-ink">
            01. Host APK & EXE Directly on Your Home Wi-Fi PC
          </h4>
          <p className="mt-0.5 text-xs text-muted leading-relaxed">
            Drop your compiled <span className="font-mono-tabular text-ink">Howl-Android.apk</span>{' '}
            or <span className="font-mono-tabular text-ink">Howl-Windows11-Setup.exe</span> here so
            family members can scan the QR code above and install over home Wi-Fi with zero cables
            or cloud logins. Local builds inside <span className="font-mono-tabular">./release/</span>{' '}
            are also detected automatically.
          </p>
        </div>

        <input
          ref={apkInputRef}
          type="file"
          accept=".apk,application/vnd.android.package-archive"
          className="hidden"
          onChange={(e) => void handleUploadPackage('android-apk', e.target.files?.[0])}
        />
        <input
          ref={exeInputRef}
          type="file"
          accept=".exe"
          className="hidden"
          onChange={(e) => void handleUploadPackage('windows-exe', e.target.files?.[0])}
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Android APK Upload Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragTarget('android-apk');
            }}
            onDragLeave={() => setDragTarget(null)}
            onDrop={(e) => {
              e.preventDefault();
              setDragTarget(null);
              void handleUploadPackage('android-apk', e.dataTransfer.files?.[0]);
            }}
            className={`theme-control border border-dashed p-4 flex flex-col justify-between gap-3 transition-colors ${
              dragTarget === 'android-apk'
                ? 'border-accent bg-accent-soft'
                : 'border-edge bg-canvas'
            }`}
          >
            <div className="space-y-1">
              <p className="text-xs font-semibold text-ink flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 text-accent-ink shrink-0" />
                <span>Android App Package (.apk)</span>
              </p>
              <p className="text-xs text-muted">
                {installers.androidApk.available
                  ? `${installers.androidApk.filename} · ${formatBytes(installers.androidApk.sizeBytes)} (${
                      installers.androidApk.source === 'release-dir'
                        ? 'Auto-detected in release/'
                        : 'Uploaded to PC'
                    })`
                  : 'Drag and drop Howl-Android.apk here (up to 80 MB)'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={uploadingKind !== null}
                onClick={() => apkInputRef.current?.click()}
                className="min-h-[40px] px-3.5 theme-control bg-surface border border-edge text-ink text-xs font-medium hover:bg-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {uploadingKind === 'android-apk'
                    ? 'Uploading...'
                    : installers.androidApk.available
                      ? 'Replace APK'
                      : 'Choose .apk File'}
                </span>
              </button>
              {installers.androidApk.source === 'uploaded' && (
                <button
                  type="button"
                  disabled={deletingKind !== null}
                  onClick={() => void handleDeletePackage('android-apk')}
                  className="min-h-[40px] px-3 theme-control text-xs font-medium text-danger-ink hover:bg-warn-soft inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{deletingKind === 'android-apk' ? 'Removing...' : 'Remove'}</span>
                </button>
              )}
            </div>
          </div>

          {/* Windows 11 EXE Upload Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragTarget('windows-exe');
            }}
            onDragLeave={() => setDragTarget(null)}
            onDrop={(e) => {
              e.preventDefault();
              setDragTarget(null);
              void handleUploadPackage('windows-exe', e.dataTransfer.files?.[0]);
            }}
            className={`theme-control border border-dashed p-4 flex flex-col justify-between gap-3 transition-colors ${
              dragTarget === 'windows-exe'
                ? 'border-accent bg-accent-soft'
                : 'border-edge bg-canvas'
            }`}
          >
            <div className="space-y-1">
              <p className="text-xs font-semibold text-ink flex items-center gap-1.5">
                <Monitor className="w-3.5 h-3.5 text-accent-ink shrink-0" />
                <span>Windows 11 Desktop Installer (.exe)</span>
              </p>
              <p className="text-xs text-muted">
                {installers.windowsExe.available
                  ? `${installers.windowsExe.filename} · ${formatBytes(installers.windowsExe.sizeBytes)} (${
                      installers.windowsExe.source === 'release-dir'
                        ? 'Auto-detected in release/'
                        : 'Uploaded to PC'
                    })`
                  : 'Drag and drop Howl-Windows11-Setup.exe here (up to 220 MB)'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={uploadingKind !== null}
                onClick={() => exeInputRef.current?.click()}
                className="min-h-[40px] px-3.5 theme-control bg-surface border border-edge text-ink text-xs font-medium hover:bg-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {uploadingKind === 'windows-exe'
                    ? 'Uploading...'
                    : installers.windowsExe.available
                      ? 'Replace EXE'
                      : 'Choose .exe File'}
                </span>
              </button>
              {installers.windowsExe.source === 'uploaded' && (
                <button
                  type="button"
                  disabled={deletingKind !== null}
                  onClick={() => void handleDeletePackage('windows-exe')}
                  className="min-h-[40px] px-3 theme-control text-xs font-medium text-danger-ink hover:bg-warn-soft inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{deletingKind === 'windows-exe' ? 'Removing...' : 'Remove'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 3. Auto-Build & Auto-Publish on GitHub Releases */}
      <div className="pt-5 border-t border-edge space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-ink flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-accent-ink shrink-0" />
              <span>02. Auto-Build & Publish Direct Downloads via GitHub Releases</span>
            </h4>
            <p className="mt-0.5 text-xs text-muted leading-relaxed">
              Push Howl to GitHub and run{' '}
              <strong className="text-ink">Build Standalone Apps</strong> in Actions—it now
              auto-publishes direct <span className="font-mono-tabular text-ink">.apk</span> and{' '}
              <span className="font-mono-tabular text-ink">.exe</span> files to GitHub Releases
              (zero ZIP files, zero Android Studio). Enter your repository below to wire 1-tap
              downloads and QR codes right into Howl.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveGithubRepo} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={repoInput}
            disabled={installers.githubRepoLockedByEnv || savingRepo}
            onChange={(e) => setRepoInput(e.target.value)}
            placeholder="username/howl or https://github.com/username/howl"
            aria-label="GitHub repository for Releases"
            className="flex-1 min-h-[44px] px-3.5 py-2 theme-control bg-canvas border border-edge text-sm font-mono-tabular text-ink placeholder:text-muted/60 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
          />
          <button
            type="submit"
            disabled={installers.githubRepoLockedByEnv || savingRepo}
            className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {savingRepo ? 'Saving...' : installers.githubRepo ? 'Update Repo' : 'Connect Repo'}
          </button>
        </form>

        {installers.githubActionsUrl && installers.githubReleasesUrl && (
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <a
              href={installers.githubActionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-medium text-accent-ink hover:underline"
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              <span>Run Build Action on GitHub</span>
            </a>
            <a
              href={installers.githubReleasesUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-medium text-ink hover:underline"
            >
              <Package className="w-3.5 h-3.5 shrink-0" />
              <span>Open GitHub Releases</span>
            </a>
          </div>
        )}
      </div>

      {/* 4. Double-Click Windows 11 Builders & Home Server Launcher */}
      <div className="pt-5 border-t border-edge space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-ink flex items-center gap-2">
              <Terminal className="w-4 h-4 text-accent-ink shrink-0" />
              <span>03. Local Windows 11 Double-Click Builder & Home Server</span>
            </h4>
            <p className="mt-0.5 text-xs text-muted leading-relaxed">
              Prefer building locally on your Windows 11 PC without typing terminal commands?
              Download the double-click menu launcher into your exported Howl folder.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              playCue('tap');
              setShowAdvancedLocal((prev) => !prev);
            }}
            className="text-xs font-medium text-accent-ink hover:underline whitespace-nowrap"
          >
            {showAdvancedLocal ? 'Hide PowerShell & Firewall' : 'PowerShell & Firewall Options'}
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={downloadingScript !== null}
            onClick={() => void handleFetchBuilder('menu-bat')}
            className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>
              {downloadingScript === 'menu-bat'
                ? 'Preparing...'
                : 'Double-Click Windows Builder (.bat)'}
            </span>
          </button>
          <button
            type="button"
            disabled={downloadingScript !== null}
            onClick={() => void handleFetchHomeServerScript('bat')}
            className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-sm font-medium hover:bg-subtle inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>
              {downloadingScript === 'bat'
                ? 'Preparing...'
                : 'Home Wi-Fi Server Launcher (.bat)'}
            </span>
          </button>
        </div>

        {showAdvancedLocal && (
          <div className="space-y-3 pt-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={downloadingScript !== null}
                onClick={() => void handleFetchHomeServerScript('ps1')}
                className="min-h-[40px] px-3.5 theme-control border border-edge bg-canvas text-ink text-xs font-medium hover:bg-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Start-Howl-Windows11.ps1 (Auto-HTTPS)</span>
              </button>
              <button
                type="button"
                disabled={downloadingScript !== null}
                onClick={() => void handleFetchBuilder('windows-exe')}
                className="min-h-[40px] px-3.5 theme-control border border-edge bg-canvas text-ink text-xs font-medium hover:bg-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Build-Howl-Windows-EXE.ps1</span>
              </button>
              <button
                type="button"
                disabled={downloadingScript !== null}
                onClick={() => void handleFetchBuilder('android-apk')}
                className="min-h-[40px] px-3.5 theme-control border border-edge bg-canvas text-ink text-xs font-medium hover:bg-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Build-Howl-Android-APK.ps1</span>
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs text-muted mb-1.5">
                <span>Windows Defender Firewall rule (Private Home Wi-Fi only)</span>
                <button
                  type="button"
                  onClick={() => void copyText(winFirewallCmd, 'fw')}
                  className="inline-flex items-center gap-1 text-accent-ink font-medium hover:underline"
                >
                  {copiedKey === 'fw' ? (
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
              <pre className="p-3 theme-control bg-canvas border border-edge text-[11px] font-mono-tabular text-ink overflow-x-auto">
                {winFirewallCmd}
              </pre>
            </div>
          </div>
        )}

        {scriptPreview && (
          <div className="theme-control bg-canvas border border-edge p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono-tabular text-xs font-semibold text-ink truncate">
                {scriptPreview.filename}
              </span>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => void copyText(scriptPreview.content, 'script-copy')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent-ink hover:underline"
                >
                  {copiedKey === 'script-copy' ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Script</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setScriptPreview(null)}
                  className="text-xs text-muted hover:text-ink"
                >
                  Hide
                </button>
              </div>
            </div>
            <p className="text-[11px] text-muted">
              If your browser blocked the file download inside a preview frame, copy and save this
              file inside your exported Howl folder, then run:{' '}
              <span className="font-mono-tabular text-ink">{scriptPreview.runHint}</span>
            </p>
            <pre className="max-h-40 overflow-auto p-2.5 theme-control bg-surface border border-edge text-[11px] font-mono-tabular text-ink">
              {scriptPreview.content}
            </pre>
          </div>
        )}
      </div>
      </div>
    </div>
  );
};
