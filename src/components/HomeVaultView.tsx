import React, {useState} from 'react';
import {
  Check,
  Copy,
  Download,
  FolderOpen,
  HardDrive,
  LogOut,
  Monitor,
  Package,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
  Users,
  Wifi,
} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import {AVATAR_STYLES, api, formatBytes, getInitials} from '../lib/api';
import {resolveServerUrl} from '../lib/serverEndpoint';
import type {Member, NetworkInfo, StorageStats} from '../shared/types';
import {GalacticGlyphs, getDatapadCopy} from './DatapadChrome';
import {InstallQRCode} from './InstallQRCode';
import {PWAInstallButton} from './PWAInstallButton';
import {ServerConnector} from './ServerConnector';
import {AppearanceSection} from './ThemeSwitcher';

interface HomeVaultViewProps {
  token: string;
  householdName: string;
  currentMember: Member;
  members: Member[];
  storage: StorageStats;
  network: NetworkInfo;
  onCleanupComplete: (nextStorage: StorageStats) => void;
  onStartDirectMessage: (memberId: string) => void;
  onLockDevice: () => void;
}

export const HomeVaultView: React.FC<HomeVaultViewProps> = ({
  token,
  householdName,
  currentMember,
  members,
  storage,
  network,
  onCleanupComplete,
  onStartDirectMessage,
  onLockDevice,
}) => {
  const {preset, playCue} = useTheme();
  const {isCloudOrigin, isDesktopApp, isNativeAndroid} = usePWAInstall();
  const copy = getDatapadCopy(preset);
  const [installTab, setInstallTab] = useState<'standalone' | 'android' | 'windows' | 'ios'>(
    'standalone',
  );
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<string | null>(null);
  const [downloadingScript, setDownloadingScript] = useState<
    'ps1' | 'bat' | 'windows-exe' | 'android-apk' | null
  >(null);
  const [scriptPreview, setScriptPreview] = useState<{
    tab: 'standalone' | 'windows';
    filename: string;
    runHint: string;
    content: string;
  } | null>(null);

  const copyToClipboard = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      playCue('tap');
      setCopiedText(key);
      window.setTimeout(() => setCopiedText(null), 2000);
    } catch {
      // Clipboard blocked in sandbox
    }
  };

  const runCleanupAction = async (
    key: string,
    payload:
      | {action: 'purge_expired'}
      | {action: 'older_than_days'; days: 1 | 7 | 30}
      | {action: 'clear_room_media'; channelId: string},
  ) => {
    setBusyAction(key);
    setCleanupNotice(null);
    try {
      const res = await api.runCleanup(token, payload);
      onCleanupComplete(res.storage);
      playCue('alert');
      setConfirmAction(null);
      setCleanupNotice(
        res.removedCount > 0
          ? `Cleared ${res.removedCount} item${res.removedCount === 1 ? '' : 's'} and freed ${formatBytes(res.freedBytes)}.`
          : 'No matching items needed cleanup.',
      );
    } catch (err) {
      playCue('alert');
      setCleanupNotice(err instanceof Error ? err.message : 'Cleanup failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadWindowsScript = async (format: 'ps1' | 'bat') => {
    setDownloadingScript(format);
    try {
      const scriptText = await api.fetchWindowsScript(token, format);
      const filename =
        format === 'ps1' ? 'Start-Howl-Windows11.ps1' : 'Start-Howl-Windows11.bat';
      setScriptPreview({
        tab: 'windows',
        filename,
        runHint:
          format === 'ps1'
            ? 'powershell -ExecutionPolicy Bypass -File .\\Start-Howl-Windows11.ps1'
            : 'Double-click Start-Howl-Windows11.bat inside your Howl project folder',
        content: scriptText,
      });
      const blob = new Blob([scriptText], {type: 'text/plain;charset=utf-8'});
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      playCue('transmit');
    } catch (err) {
      playCue('alert');
      setCleanupNotice(
        err instanceof Error ? err.message : 'Could not download Windows 11 installer script.',
      );
    } finally {
      setDownloadingScript(null);
    }
  };

  const handleDownloadBuildScript = async (target: 'windows-exe' | 'android-apk') => {
    setDownloadingScript(target);
    try {
      const scriptText = await api.fetchBuildScript(token, target);
      const filename =
        target === 'android-apk' ? 'Build-Howl-Android-APK.ps1' : 'Build-Howl-Windows-EXE.ps1';
      setScriptPreview({
        tab: 'standalone',
        filename,
        runHint: `powershell -ExecutionPolicy Bypass -File .\\scripts\\${filename}`,
        content: scriptText,
      });
      const blob = new Blob([scriptText], {type: 'text/plain;charset=utf-8'});
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      playCue('transmit');
    } catch (err) {
      playCue('alert');
      setCleanupNotice(
        err instanceof Error ? err.message : 'Could not download standalone build script.',
      );
    } finally {
      setDownloadingScript(null);
    }
  };

  const winFirewallCmd = `New-NetFirewallRule -DisplayName "Howl Home Messenger (LAN Only)" -Direction Inbound -Protocol TCP -LocalPort ${network.port} -Profile Private -Action Allow`;
  const totalNonZero = Math.max(storage.totalBytes, 1);
  const photoPct = Math.round((storage.photoBytes / totalNonZero) * 100);
  const filePct = Math.round((storage.fileBytes / totalNonZero) * 100);

  return (
    <div className="h-full overflow-y-auto bg-canvas datapad-grid">
      <div className="max-w-5xl mx-auto px-5 sm:px-8 py-6 sm:py-8 space-y-8">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-edge">
          <div>
            <p className="text-xs font-medium text-accent-ink">{householdName}</p>
            <div className="mt-1 flex items-center gap-2.5 flex-wrap">
              <h2 className="font-display text-2xl sm:text-3xl font-semibold text-ink">
                {copy.homeTitle}
              </h2>
              <GalacticGlyphs text="DATABANK" />
            </div>
            <p className="mt-1 text-sm text-muted">
              Switch themes, install Howl on Android and Windows 11, manage local storage, and
              review your private Wi-Fi lock.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              playCue('alert');
              onLockDevice();
            }}
            className="min-h-[44px] px-4 theme-control border border-edge bg-surface text-sm font-medium text-ink hover:bg-subtle inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            <LogOut className="w-4 h-4" />
            <span>{preset === 'datapad' ? 'Lock Datapad' : 'Lock This Device'}</span>
          </button>
        </div>

        {/* Section 0: Theme & Appearance Selector */}
        <AppearanceSection />

        {/* Section 1: Android & Windows 11 Installation Center */}
        <section className="theme-card datapad-panel datapad-brackets bg-surface border border-edge p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h3 className="font-display text-xl font-semibold text-ink">
                  Install Howl on Family Devices
                </h3>
                <GalacticGlyphs text="DEPLOY" size="sm" />
              </div>
              <p className="mt-1 text-sm text-muted">
                Run Howl as a standalone desktop window on Windows 11 or a home-screen app on
                Android phones.
              </p>
            </div>
            <PWAInstallButton
              network={network}
              variant="primary"
              showGuideWhenPromptUnavailable
            />
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 p-1 theme-control bg-subtle">
            <button
              type="button"
              onClick={() => {
                setInstallTab('standalone');
                playCue('tap');
              }}
              className={`min-h-[40px] px-3.5 theme-control text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                installTab === 'standalone'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Package className="w-4 h-4 shrink-0" />
              <span>Standalone APK & EXE</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setInstallTab('android');
                playCue('tap');
              }}
              className={`min-h-[40px] px-3.5 theme-control text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                installTab === 'android'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Smartphone className="w-4 h-4 shrink-0" />
              <span>Android QR</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setInstallTab('windows');
                playCue('tap');
              }}
              className={`min-h-[40px] px-3.5 theme-control text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                installTab === 'windows'
                  ? 'bg-surface text-ink shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Monitor className="w-4 h-4 shrink-0" />
              <span>Windows 11</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setInstallTab('ios');
                playCue('tap');
              }}
              className={`min-h-[40px] px-3.5 theme-control text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                installTab === 'ios' ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink'
              }`}
            >
              <Smartphone className="w-4 h-4 shrink-0" />
              <span>iPhone / iPad</span>
            </button>
          </div>

          {installTab === 'standalone' && (
            <div className="space-y-5 pt-1">
              {isDesktopApp && (
                <div className="theme-control bg-accent-soft border border-edge p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-ink">
                      Running Standalone Windows 11 Desktop App
                    </p>
                    <p className="text-xs text-muted mt-0.5">
                      Embedded private home server is active in the background. Closing this window
                      keeps Howl running in your Windows system tray for family Android phones.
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
                <ServerConnector
                  defaultExpanded
                  onServerChanged={() => window.location.reload()}
                />
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-ink">
                    Option 1: Auto-Build APK & EXE on GitHub (No Android Studio)
                  </h4>
                  <p className="text-sm text-muted leading-relaxed">
                    Howl includes a ready-to-run GitHub Actions workflow that compiles both
                    standalone installers in the cloud automatically:
                  </p>
                  <ol className="space-y-2 text-sm text-muted leading-relaxed list-decimal list-inside">
                    <li>
                      Export or push this project to a{' '}
                      <strong className="text-ink">GitHub repository</strong>.
                    </li>
                    <li>
                      Open the repository’s <strong className="text-ink">Actions</strong> tab and
                      run{' '}
                      <strong className="text-ink">
                        Build Standalone Apps (Android APK & Windows 11 EXE)
                      </strong>
                      .
                    </li>
                    <li>
                      Download <strong className="text-ink">Howl-Android.apk</strong> (install on
                      any Android phone) and{' '}
                      <strong className="text-ink">Howl-Windows11-Setup.exe</strong> (runs the
                      private home server inside the desktop app with system tray support).
                    </li>
                  </ol>
                </div>

                <div className="space-y-3 lg:border-l lg:border-edge lg:pl-6">
                  <div className="flex items-center gap-2">
                    <Terminal className="w-4 h-4 text-accent-ink" />
                    <h4 className="text-sm font-semibold text-ink">
                      Option 2: Build Locally on Your Windows 11 PC
                    </h4>
                  </div>
                  <p className="text-sm text-muted leading-relaxed">
                    Run these turnkey PowerShell scripts from your Howl project folder to compile
                    native installers directly on Windows 11 without Chrome:
                  </p>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={downloadingScript !== null}
                      onClick={() => handleDownloadBuildScript('windows-exe')}
                      className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      <Download className="w-4 h-4 shrink-0" />
                      <span>
                        {downloadingScript === 'windows-exe'
                          ? 'Preparing...'
                          : 'Windows 11 EXE Builder (.ps1)'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={downloadingScript !== null}
                      onClick={() => handleDownloadBuildScript('android-apk')}
                      className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-sm font-medium hover:bg-subtle inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      <Download className="w-4 h-4 shrink-0" />
                      <span>
                        {downloadingScript === 'android-apk'
                          ? 'Preparing...'
                          : 'Android APK Builder (.ps1)'}
                      </span>
                    </button>
                  </div>

                  <p className="text-xs text-muted leading-relaxed">
                    The <strong className="text-ink">Windows 11 EXE</strong> bundles the Express +
                    WebSocket home server, wolf taskbar/tray icon, and AppData storage. The{' '}
                    <strong className="text-ink">Android APK</strong> includes the wolf launcher
                    icon, native camera permission, and a Home Server address connector on the
                    unlock screen.
                  </p>

                  {scriptPreview?.tab === 'standalone' && (
                    <div className="theme-control bg-canvas border border-edge p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-tabular text-xs font-semibold text-ink truncate">
                          {scriptPreview.filename}
                        </span>
                        <div className="flex items-center gap-3 shrink-0">
                          <button
                            type="button"
                            onClick={() => copyToClipboard(scriptPreview.content, 'script-standalone')}
                            className="inline-flex items-center gap-1 text-xs font-medium text-accent-ink hover:underline"
                          >
                            {copiedText === 'script-standalone' ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                Copy Script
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
                        If your browser blocked the download inside a preview frame, copy this
                        script and save it in your exported Howl folder, then run:{' '}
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
          )}

          {installTab === 'android' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-1">
              <div className="lg:col-span-7">
                <InstallQRCode network={network} />
              </div>

              <div className="lg:col-span-5 space-y-3 lg:border-l lg:border-edge lg:pl-6">
                <h4 className="text-sm font-semibold text-ink">
                  Install Howl on Android Phones
                </h4>
                <ol className="space-y-2.5 text-sm text-muted leading-relaxed list-decimal list-inside">
                  <li>
                    Scan the QR code with your Android camera (use{' '}
                    <strong className="text-ink">AI Studio HTTPS</strong> right now, or switch to{' '}
                    <strong className="text-ink">Home Wi-Fi PC</strong> when self-hosting at home).
                  </li>
                  <li>
                    Open the link in <strong className="text-ink">Google Chrome</strong> outside the
                    AI Studio preview frame.
                  </li>
                  <li>
                    Tap <strong className="text-ink">Install on Android</strong> (or Chrome’s{' '}
                    <strong className="text-ink">⋮ menu → Install app</strong>) to add Howl with its
                    wolf icon, full-screen window, and live camera capture.
                  </li>
                </ol>
                {network.caCertAvailable && (
                  <div className="pt-2">
                    <a
                      href={resolveServerUrl('/api/install/ca-cert')}
                      download="Howl-Home-RootCA.crt"
                      className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-xs font-medium hover:bg-subtle inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      <ShieldCheck className="w-4 h-4 text-accent-ink shrink-0" />
                      <span>Download Home Root CA (.crt) for Android</span>
                    </a>
                  </div>
                )}
              </div>
            </div>
          )}

          {installTab === 'windows' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-1">
              <div className="space-y-3">
                <h4 className="text-sm font-semibold text-ink">
                  1. Install Howl Desktop App on Windows 11
                </h4>
                <ol className="space-y-2 text-sm text-muted leading-relaxed list-decimal list-inside">
                  <li>
                    Open Howl in <strong className="text-ink">Microsoft Edge</strong> or{' '}
                    <strong className="text-ink">Chrome</strong> in a standalone browser tab.
                  </li>
                  <li>
                    Click <strong className="text-ink">Install App</strong> above (or click the
                    install icon in the right end of the address bar).
                  </li>
                  <li>
                    Pin Howl to your <strong className="text-ink">Taskbar</strong> and{' '}
                    <strong className="text-ink">Start Menu</strong>—supports desktop drag-and-drop
                    file transfers straight into family chats.
                  </li>
                </ol>
              </div>

              <div className="space-y-3 lg:border-l lg:border-edge lg:pl-6">
                <div className="flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-accent-ink" />
                  <h4 className="text-sm font-semibold text-ink">
                    2. Host Locally on Windows 11 (Auto Local HTTPS + QR)
                  </h4>
                </div>
                <p className="text-sm text-muted leading-relaxed">
                  Download the turnkey Windows 11 launcher. It enables{' '}
                  <span className="font-mono-tabular text-xs text-ink">LAN_ONLY_MODE=true</span>,
                  adds a Private-Wi-Fi-only Windows Firewall rule on port{' '}
                  <span className="font-mono-tabular text-xs text-ink">{network.port}</span>,
                  automatically provisions local HTTPS certificates (via{' '}
                  <span className="font-mono-tabular text-xs text-ink">mkcert</span> or OpenSSL) for
                  full Android PWA install + camera support, and prints a scannable QR code in your
                  terminal.
                </p>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={downloadingScript !== null}
                    onClick={() => handleDownloadWindowsScript('ps1')}
                    className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    <span>
                      {downloadingScript === 'ps1'
                        ? 'Preparing...'
                        : 'Download PowerShell (.ps1)'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={downloadingScript !== null}
                    onClick={() => handleDownloadWindowsScript('bat')}
                    className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-sm font-medium hover:bg-subtle inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Download className="w-4 h-4" />
                    <span>
                      {downloadingScript === 'bat' ? 'Preparing...' : 'Download Launcher (.bat)'}
                    </span>
                  </button>
                </div>

                {scriptPreview?.tab === 'windows' && (
                  <div className="theme-control bg-canvas border border-edge p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-xs font-semibold text-ink truncate">
                        {scriptPreview.filename}
                      </span>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={() => copyToClipboard(scriptPreview.content, 'script-windows')}
                          className="inline-flex items-center gap-1 text-xs font-medium text-accent-ink hover:underline"
                        >
                          {copiedText === 'script-windows' ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              Copy Script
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
                      If your browser blocked the file download inside a preview frame, copy and
                      save this file next to <span className="font-mono-tabular text-ink">package.json</span>, then run:{' '}
                      <span className="font-mono-tabular text-ink">{scriptPreview.runHint}</span>
                    </p>
                    <pre className="max-h-40 overflow-auto p-2.5 theme-control bg-surface border border-edge text-[11px] font-mono-tabular text-ink">
                      {scriptPreview.content}
                    </pre>
                  </div>
                )}

                <div className="pt-1">
                  <div className="flex items-center justify-between text-xs text-muted mb-1.5">
                    <span>Windows Defender Firewall command (Private Home Wi-Fi only)</span>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(winFirewallCmd, 'fw')}
                      className="inline-flex items-center gap-1 text-accent-ink font-medium hover:underline"
                    >
                      {copiedText === 'fw' ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copy
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="p-3 theme-control bg-canvas border border-edge text-[11px] font-mono-tabular text-ink overflow-x-auto">
                    {winFirewallCmd}
                  </pre>
                </div>
              </div>
            </div>
          )}

          {installTab === 'ios' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-1">
              <div className="lg:col-span-7">
                <InstallQRCode network={network} compact />
              </div>
              <div className="lg:col-span-5 space-y-3 lg:border-l lg:border-edge lg:pl-6">
                <h4 className="text-sm font-semibold text-ink">Add Howl on iPhone or iPad</h4>
                <ol className="space-y-2.5 text-sm text-muted leading-relaxed list-decimal list-inside">
                  <li>
                    Scan the QR code with your iPhone or iPad camera to open Howl in{' '}
                    <strong className="text-ink">Safari</strong>.
                  </li>
                  <li>
                    Tap the <strong className="text-ink">Share</strong> icon at the bottom of Safari
                    and select <strong className="text-ink">Add to Home Screen</strong>.
                  </li>
                  <li>
                    Tap <strong className="text-ink">Add</strong> to place Howl on your home screen.
                  </li>
                </ol>
              </div>
            </div>
          )}
        </section>

        {/* Section 2: Local Storage & Cleanup Vault */}
        <section className="theme-card datapad-panel datapad-brackets bg-surface border border-edge p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 theme-control bg-warn-soft text-warn-ink flex items-center justify-center shrink-0">
                <HardDrive className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h3 className="font-display text-xl font-semibold text-ink">
                    Local Storage & Cleanup
                  </h3>
                  <GalacticGlyphs text="MEMORY" size="sm" />
                </div>
                <p className="text-xs text-muted">
                  All photos, files, and chats are stored strictly on this host’s local disk.
                </p>
              </div>
            </div>
            <div className="text-left sm:text-right">
              <p className="font-mono-tabular text-2xl font-semibold text-ink">
                {formatBytes(storage.totalBytes)}
              </p>
              <p className="text-xs text-muted font-mono-tabular">
                {storage.messageCount} messages · {storage.expiringMessageCount} self-destructing
              </p>
            </div>
          </div>

          <div>
            <div className="h-3 w-full rounded-full bg-subtle overflow-hidden flex">
              <div
                style={{width: `${photoPct}%`}}
                className="h-full bg-accent transition-all duration-300"
              />
              <div
                style={{width: `${filePct}%`}}
                className="h-full bg-warn transition-all duration-300"
              />
            </div>
            <div className="mt-3 grid grid-cols-3 gap-4 text-sm">
              <div>
                <p className="text-xs text-muted">Photos ({storage.photoCount})</p>
                <p className="font-mono-tabular font-semibold text-ink">
                  {formatBytes(storage.photoBytes)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted">Files ({storage.fileCount})</p>
                <p className="font-mono-tabular font-semibold text-ink">
                  {formatBytes(storage.fileBytes)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted">Chat History</p>
                <p className="font-mono-tabular font-semibold text-ink">
                  {formatBytes(storage.stateBytes)}
                </p>
              </div>
            </div>
          </div>

          {cleanupNotice && (
            <div className="theme-control bg-accent-soft px-4 py-2.5 text-sm text-accent-ink font-medium">
              {cleanupNotice}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => runCleanupAction('purge', {action: 'purge_expired'})}
              className="min-h-[44px] px-4 theme-control bg-subtle text-ink text-sm font-medium hover:bg-edge transition-colors"
            >
              {busyAction === 'purge' ? 'Sweeping...' : 'Purge Expired Now'}
            </button>

            {confirmAction === 'older7' ? (
              <div className="inline-flex items-center gap-1.5 theme-control bg-warn-soft border border-warn-edge px-3 py-1.5">
                <span className="text-xs text-warn-ink">Remove media older than 7 days?</span>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => runCleanupAction('older7', {action: 'older_than_days', days: 7})}
                  className="px-2.5 py-1 theme-control bg-warn text-white text-xs font-medium"
                >
                  Confirm
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="px-2 py-1 text-xs text-muted hover:text-ink"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmAction('older7')}
                className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-sm font-medium hover:bg-warn-soft hover:text-warn-ink transition-colors"
              >
                Clear Media Older Than 7 Days
              </button>
            )}

            {confirmAction === 'older30' ? (
              <div className="inline-flex items-center gap-1.5 theme-control bg-warn-soft border border-warn-edge px-3 py-1.5">
                <span className="text-xs text-warn-ink">Remove media older than 30 days?</span>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => runCleanupAction('older30', {action: 'older_than_days', days: 30})}
                  className="px-2.5 py-1 theme-control bg-warn text-white text-xs font-medium"
                >
                  Confirm
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="px-2 py-1 text-xs text-muted hover:text-ink"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmAction('older30')}
                className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-sm font-medium hover:bg-warn-soft hover:text-warn-ink transition-colors"
              >
                Clear Media Older Than 30 Days
              </button>
            )}
          </div>

          {storage.byChannel.length > 0 && (
            <div className="pt-3 border-t border-edge space-y-2">
              <h4 className="text-sm font-semibold text-ink">Storage by Room</h4>
              <div className="divide-y divide-edge">
                {storage.byChannel.map((row) => (
                  <div key={row.channelId} className="py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink truncate">{row.channelName}</p>
                      <p className="text-xs text-muted font-mono-tabular">
                        {row.photoCount} photos · {row.fileCount} files ·{' '}
                        {formatBytes(row.totalBytes)}
                      </p>
                    </div>
                    {confirmAction === `room:${row.channelId}` ? (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() =>
                            runCleanupAction(`room:${row.channelId}`, {
                              action: 'clear_room_media',
                              channelId: row.channelId,
                            })
                          }
                          className="px-3 py-1.5 theme-control bg-danger text-white text-xs font-medium"
                        >
                          Clear
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmAction(null)}
                          className="px-2.5 py-1.5 theme-control bg-subtle text-xs text-ink"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmAction(`room:${row.channelId}`)}
                        className="min-h-[40px] px-3 theme-control text-xs font-medium text-danger-ink hover:bg-warn-soft inline-flex items-center gap-1.5 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear Media</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Section 3: LAN Security & Family Roster */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="theme-card datapad-panel datapad-brackets bg-surface border border-edge p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 theme-control bg-accent-soft text-accent-ink flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-display text-lg font-semibold text-ink">
                    Home Network Protection
                  </h3>
                  <GalacticGlyphs text="SHIELD" size="sm" />
                </div>
                <p className="text-xs text-muted">
                  {network.lanOnlyMode
                    ? 'Strict LAN-only mode is active'
                    : 'Ready to lock strictly to your home Wi-Fi when self-hosted'}
                </p>
              </div>
            </div>

            <dl className="space-y-3 text-sm pt-1">
              <div className="flex items-center justify-between gap-4 py-2 border-b border-edge">
                <dt className="text-muted">LAN IP Guard</dt>
                <dd className="font-medium text-ink text-right">
                  {network.lanOnlyMode
                    ? 'Enforced (Private Subnets Only)'
                    : 'Preview Mode (Enable LAN_ONLY_MODE=true at home)'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-2 border-b border-edge">
                <dt className="text-muted">Household Passcode</dt>
                <dd className="font-medium text-ink">
                  {network.passcodeSource === 'env'
                    ? 'Locked via Server Environment'
                    : 'Hashed Locally (scrypt)'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-2 border-b border-edge">
                <dt className="text-muted">Local HTTPS</dt>
                <dd className="font-medium text-ink text-right">
                  {network.httpsEnabled
                    ? 'Active (Local TLS Enabled)'
                    : network.protocol === 'https'
                      ? 'Hosted HTTPS (Auto-Local HTTPS via .ps1)'
                      : 'HTTP Mode (Run .ps1 for Local HTTPS)'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-2 border-b border-edge">
                <dt className="text-muted">Your Connection IP</dt>
                <dd className="font-mono-tabular text-xs text-ink">{network.clientIp}</dd>
              </div>
              <div className="pt-1">
                <dt className="text-xs text-muted mb-2 flex items-center gap-1.5">
                  <Wifi className="w-3.5 h-3.5 text-accent-ink" />
                  <span>
                    {isCloudOrigin
                      ? 'Server Container Interfaces (Switches to Home Wi-Fi IP When Self-Hosted)'
                      : 'Local Addresses for Family Devices'}
                  </span>
                </dt>
                <div className="space-y-1.5">
                  {network.localUrls.map((url) => (
                    <div
                      key={url}
                      className="flex items-center justify-between gap-2 theme-control bg-canvas border border-edge px-3 py-2"
                    >
                      <span className="font-mono-tabular text-xs text-ink truncate">{url}</span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(url, url)}
                        className="text-xs font-medium text-accent-ink hover:underline shrink-0 inline-flex items-center gap-1"
                      >
                        {copiedText === url ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </dl>
          </section>

          <section className="theme-card datapad-panel datapad-brackets bg-surface border border-edge p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 theme-control bg-subtle text-accent-ink flex items-center justify-center shrink-0">
                <Users className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-display text-lg font-semibold text-ink">Family Members</h3>
                  <GalacticGlyphs text="ROSTER" size="sm" />
                </div>
                <p className="text-xs text-muted">
                  {members.filter((m) => m.online).length} online right now
                </p>
              </div>
            </div>

            <div className="divide-y divide-edge">
              {members.map((member) => {
                const isSelf = member.id === currentMember.id;
                return (
                  <div key={member.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`relative w-10 h-10 rounded-full ${AVATAR_STYLES[member.tone].bg} ${AVATAR_STYLES[member.tone].text} flex items-center justify-center text-xs font-semibold shrink-0`}
                      >
                        {getInitials(member.name)}
                        {member.online && (
                          <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-accent border-2 border-surface" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink truncate">
                          {member.name} {isSelf ? '(You)' : ''}
                        </p>
                        <p className="text-xs text-muted">
                          {member.online ? 'Connected on home Wi-Fi' : 'Offline'}
                        </p>
                      </div>
                    </div>
                    {!isSelf && (
                      <button
                        type="button"
                        onClick={() => onStartDirectMessage(member.id)}
                        className="min-h-[40px] px-3 theme-control bg-subtle text-xs font-medium text-ink hover:bg-edge shrink-0"
                      >
                        Message
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
