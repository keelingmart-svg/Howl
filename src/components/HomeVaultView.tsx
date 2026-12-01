import React, {useState} from 'react';
import {
  Bell,
  BellOff,
  Check,
  ChevronDown,
  Cloud,
  Copy,
  HardDrive,
  LogOut,
  Server,
  ShieldCheck,
  Smartphone,
  Trash2,
  Users,
  Volume2,
  Wifi,
} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import {AVATAR_STYLES, formatBytes, getInitials} from '../lib/api';
import type {ConnectionMode} from '../lib/connectionMode';
import type {NotificationPermissionState, NotificationPrefs} from '../lib/notifications';
import type {
  Member,
  NetworkInfo,
  StandaloneInstallersInfo,
  StorageStats,
} from '../shared/types';
import {GalacticGlyphs, HowlBrandBadge, getDatapadCopy} from './DatapadChrome';
import {StandaloneAppCenter} from './StandaloneAppCenter';
import {AppearanceSection} from './ThemeSwitcher';

export type CleanupRequestPayload =
  | {action: 'purge_expired'}
  | {action: 'older_than_days'; days: 1 | 7 | 30}
  | {action: 'clear_room_media'; channelId: string};

interface HomeVaultViewProps {
  connectionMode: ConnectionMode;
  onSwitchConnectionMode: (mode: ConnectionMode) => void;
  token: string | null;
  householdName: string;
  currentMember: Member;
  members: Member[];
  storage: StorageStats;
  network: NetworkInfo | null;
  installers: StandaloneInstallersInfo | null;
  notificationPrefs: NotificationPrefs;
  notificationPermission: NotificationPermissionState;
  onUpdateNotificationPrefs: (next: NotificationPrefs) => void;
  onRequestNotificationPermission: () => Promise<void>;
  onSendTestNotification: () => Promise<void>;
  onInstallersChange: (nextInstallers: StandaloneInstallersInfo) => void;
  onRunCleanup: (
    payload: CleanupRequestPayload,
  ) => Promise<{removedCount: number; freedBytes: number}>;
  onStartDirectMessage: (memberId: string) => void;
  onLockDevice: () => void;
}

interface CollapsibleCardProps {
  icon: React.ReactNode;
  iconClassName?: string;
  title: string;
  glyph?: string;
  summary: string;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

const CollapsibleVaultCard: React.FC<CollapsibleCardProps> = ({
  icon,
  iconClassName = 'bg-subtle text-accent-ink',
  title,
  glyph,
  summary,
  expanded,
  onToggle,
  children,
}) => (
  <section className="theme-card datapad-panel datapad-brackets bg-surface border border-edge overflow-hidden">
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="w-full p-4 sm:p-5 flex items-center justify-between gap-3 text-left hover:bg-subtle/40 transition-colors"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div
          className={`w-10 h-10 theme-control flex items-center justify-center shrink-0 ${iconClassName}`}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-display text-base sm:text-lg font-semibold text-ink truncate">
              {title}
            </h3>
            {glyph && <GalacticGlyphs text={glyph} size="xs" />}
          </div>
          <p className="text-xs text-muted truncate mt-0.5">{summary}</p>
        </div>
      </div>

      <ChevronDown
        className={`w-5 h-5 text-muted shrink-0 transition-transform duration-200 ${
          expanded ? 'rotate-180' : ''
        }`}
      />
    </button>

    {expanded && (
      <div className="px-4 sm:px-6 pb-5 pt-3 border-t border-edge space-y-4">{children}</div>
    )}
  </section>
);

export const HomeVaultView: React.FC<HomeVaultViewProps> = ({
  connectionMode,
  onSwitchConnectionMode,
  token,
  householdName,
  currentMember,
  members,
  storage,
  network,
  installers,
  notificationPrefs,
  notificationPermission,
  onUpdateNotificationPrefs,
  onRequestNotificationPermission,
  onSendTestNotification,
  onInstallersChange,
  onRunCleanup,
  onStartDirectMessage,
  onLockDevice,
}) => {
  const {preset, playCue} = useTheme();
  const {isCloudOrigin, isDesktopApp, isNativeAndroid} = usePWAInstall();
  const copy = getDatapadCopy(preset);
  const isCloudMode = connectionMode === 'cloud';
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<string | null>(null);
  const [testingAlert, setTestingAlert] = useState(false);

  // Collapsed by default on phones (< 1024px) for clean mobile ergonomics; open on desktop
  const [expandedSections, setExpandedSections] = useState<{
    storage: boolean;
    network: boolean;
    apps: boolean;
  }>(() => {
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 1024;
    return {
      storage: isDesktop,
      network: isDesktop,
      apps: isDesktop,
    };
  });

  const toggleSection = (key: 'storage' | 'network' | 'apps') => {
    playCue('tap');
    setExpandedSections((prev) => ({...prev, [key]: !prev[key]}));
  };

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

  const runCleanupAction = async (key: string, payload: CleanupRequestPayload) => {
    setBusyAction(key);
    setCleanupNotice(null);
    try {
      const res = await onRunCleanup(payload);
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

  const handleTestAlert = async () => {
    setTestingAlert(true);
    try {
      await onSendTestNotification();
    } finally {
      window.setTimeout(() => setTestingAlert(false), 600);
    }
  };

  const totalNonZero = Math.max(storage.totalBytes, 1);
  const photoPct = Math.round((storage.photoBytes / totalNonZero) * 100);
  const filePct = Math.round((storage.fileBytes / totalNonZero) * 100);
  const onlineCount = members.filter((m) => m.online).length;

  const platformAlertLabel = isNativeAndroid
    ? notificationPermission === 'granted'
      ? 'Android & in-app alerts ready'
      : notificationPermission === 'prompt'
        ? 'Tap Allow for Android alerts'
        : notificationPermission === 'denied'
          ? 'Blocked in Android settings · In-app active'
          : 'In-app alerts active · Rebuild APK for system tray alerts'
    : isDesktopApp
      ? 'Windows 11 & in-app alerts ready'
      : notificationPermission === 'granted'
        ? 'Browser & in-app alerts ready'
        : notificationPermission === 'prompt'
          ? 'In-app active · Allow browser alerts for background tabs'
          : notificationPermission === 'denied'
            ? 'Browser alerts blocked · In-app alerts active'
            : 'In-app alerts active';

  return (
    <div className="h-full flex flex-col bg-canvas datapad-grid overflow-hidden">
      {/* Compact Sticky Mobile Header (matches Chats & Rooms header rhythm) */}
      <header className="lg:hidden shrink-0 h-14 px-4 bg-surface-glass backdrop-blur-md border-b border-edge flex items-center justify-between gap-2 z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <HowlBrandBadge size="sm" />
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold text-ink truncate leading-none">
              {copy.home}
            </h2>
            <p className="text-[11px] text-muted truncate mt-0.5">{householdName}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onLockDevice}
          aria-label="Sign out"
          className="min-h-[44px] px-3 theme-control border border-edge bg-surface text-ink text-xs font-medium hover:bg-subtle inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <LogOut className="w-4 h-4 shrink-0" />
          <span>Sign Out</span>
        </button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
        <div className="max-w-5xl mx-auto px-3.5 sm:px-6 lg:px-8 py-4 sm:py-6 lg:py-8 space-y-4 sm:space-y-6">
          {/* Desktop Header */}
          <div className="hidden lg:flex items-center justify-between gap-4 pb-5 border-b border-edge">
            <div>
              <p className="text-xs font-medium text-accent-ink">{householdName}</p>
              <div className="mt-1 flex items-center gap-2.5 flex-wrap">
                <h2 className="font-display text-3xl font-semibold text-ink">{copy.homeTitle}</h2>
                <GalacticGlyphs text="DATABANK" />
              </div>
              <p className="mt-1 text-sm text-muted">
                Manage alerts, switch themes, message family members, and control your home server.
              </p>
            </div>
            <button
              type="button"
              onClick={onLockDevice}
              className="min-h-[44px] px-4 theme-control border border-edge bg-surface text-sm font-medium text-ink hover:bg-subtle inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </button>
          </div>

          {/* Quick Card 1 + 2 Grid on Desktop, Stacked Compact Cards on Phone */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            {/* Quick Card 1: Notifications & Alerts */}
            <section className="theme-card datapad-panel datapad-brackets bg-surface border border-edge p-4 sm:p-5 space-y-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 theme-control bg-accent-soft text-accent-ink flex items-center justify-center shrink-0">
                    {notificationPrefs.enabled ? (
                      <Bell className="w-5 h-5" />
                    ) : (
                      <BellOff className="w-5 h-5" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-display text-lg font-semibold text-ink leading-tight">
                      Notifications
                    </h3>
                    <p className="text-xs text-muted mt-0.5 leading-snug">{platformAlertLabel}</p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={testingAlert || !notificationPrefs.enabled}
                  onClick={() => void handleTestAlert()}
                  className="min-h-[40px] px-3 theme-control bg-subtle text-ink text-xs font-medium hover:bg-edge disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {testingAlert ? 'Sent' : 'Test Alert'}
                </button>
              </div>

              {notificationPermission === 'prompt' && notificationPrefs.enabled && (
                <button
                  type="button"
                  onClick={() => void onRequestNotificationPermission()}
                  className="w-full min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover transition-colors"
                >
                  Allow {isNativeAndroid ? 'Android' : 'System'} Notifications
                </button>
              )}

              <div className="divide-y divide-edge border-t border-edge">
                <div className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">Message Alerts</p>
                    <p className="text-xs text-muted">
                      Native {isNativeAndroid ? 'Android' : isDesktopApp ? 'Windows 11' : 'device'}{' '}
                      and in-app banners for new messages
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={notificationPrefs.enabled}
                    aria-label="Message alerts"
                    onClick={() => {
                      const nextEnabled = !notificationPrefs.enabled;
                      playCue('tap');
                      onUpdateNotificationPrefs({
                        ...notificationPrefs,
                        enabled: nextEnabled,
                      });
                      if (nextEnabled && notificationPermission === 'prompt') {
                        void onRequestNotificationPermission();
                      }
                    }}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                      notificationPrefs.enabled ? 'bg-accent' : 'bg-edge'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-surface shadow-xs transition-transform ${
                        notificationPrefs.enabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="pt-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <Volume2 className="w-4 h-4 text-accent-ink shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">Alert Sound</p>
                      <p className="text-xs text-muted">Gentle chime when family writes</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={notificationPrefs.sound}
                    aria-label="Alert sound"
                    disabled={!notificationPrefs.enabled}
                    onClick={() => {
                      playCue('tap');
                      onUpdateNotificationPrefs({
                        ...notificationPrefs,
                        sound: !notificationPrefs.sound,
                      });
                    }}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 disabled:opacity-40 ${
                      notificationPrefs.sound && notificationPrefs.enabled ? 'bg-accent' : 'bg-edge'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-surface shadow-xs transition-transform ${
                        notificationPrefs.sound && notificationPrefs.enabled
                          ? 'translate-x-6'
                          : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </section>

            {/* Quick Card 2: Family Members */}
            <section className="theme-card datapad-panel datapad-brackets bg-surface border border-edge p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 theme-control bg-subtle text-accent-ink flex items-center justify-center shrink-0">
                  <Users className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-display text-lg font-semibold text-ink leading-tight">
                      Family Members
                    </h3>
                    <GalacticGlyphs text="ROSTER" size="xs" />
                  </div>
                  <p className="text-xs text-muted mt-0.5">
                    {onlineCount} online · {members.length} in household
                  </p>
                </div>
              </div>

              <div className="divide-y divide-edge border-t border-edge">
                {members.map((member) => {
                  const isSelf = member.id === currentMember.id;
                  return (
                    <div
                      key={member.id}
                      className="py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`relative w-9 h-9 rounded-full ${(AVATAR_STYLES[member.tone] || AVATAR_STYLES.pine).bg} ${(AVATAR_STYLES[member.tone] || AVATAR_STYLES.pine).text} flex items-center justify-center text-xs font-semibold shrink-0`}
                        >
                          {getInitials(member.name)}
                          {member.online && (
                            <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-accent border-2 border-surface" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-ink truncate">
                            {member.name} {isSelf ? '(You)' : ''}
                          </p>
                          <p className="text-xs text-muted">
                            {member.online
                              ? isCloudMode
                                ? 'Online · Cloud Sync'
                                : 'Online at home'
                              : 'Offline'}
                          </p>
                        </div>
                      </div>
                      {!isSelf && (
                        <button
                          type="button"
                          onClick={() => onStartDirectMessage(member.id)}
                          className="min-h-[40px] px-3.5 theme-control bg-subtle text-xs font-medium text-ink hover:bg-edge shrink-0"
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

          {/* Quick Card 3: Appearance & Theme */}
          <AppearanceSection />

          {/* Connection Mode Card */}
          <section className="theme-card datapad-panel datapad-brackets bg-surface border border-edge p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-10 h-10 theme-control bg-accent-soft text-accent-ink flex items-center justify-center shrink-0">
                {isCloudMode ? <Cloud className="w-5 h-5" /> : <Server className="w-5 h-5" />}
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-base sm:text-lg font-semibold text-ink">
                  {isCloudMode ? 'Cloud Sync Active (No PC Server)' : 'Home Server Mode (Local LAN)'}
                </h3>
                <p className="text-xs text-muted mt-0.5 leading-relaxed">
                  {isCloudMode
                    ? 'Messages and photos sync directly over Firebase Cloud Sync from any Wi-Fi or mobile network.'
                    : 'Connected to your local Windows 11 Home Server over home Wi-Fi.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                playCue('tap');
                onSwitchConnectionMode(isCloudMode ? 'home-server' : 'cloud');
              }}
              className="min-h-[42px] px-4 theme-control bg-subtle text-ink text-xs font-semibold hover:bg-edge whitespace-nowrap shrink-0"
            >
              {isCloudMode ? 'Switch to Home Server' : 'Switch to Cloud Sync'}
            </button>
          </section>

          {/* Collapsible Advanced Sections (collapsed by default on phones, open on desktop) */}
          <div className="space-y-3 sm:space-y-4">
            <p className="px-1 text-xs font-medium text-muted lg:hidden">
              {isCloudMode ? 'Cloud Storage & Device Settings' : 'Advanced Home Server & Device Settings'}
            </p>

            {/* Collapsible 1: Storage & Cleanup */}
            <CollapsibleVaultCard
              icon={<HardDrive className="w-5 h-5" />}
              iconClassName="bg-warn-soft text-warn-ink"
              title={isCloudMode ? 'Cloud Storage & Cleanup' : 'Local Storage & Cleanup'}
              glyph="MEMORY"
              summary={`${formatBytes(storage.totalBytes)} used · ${storage.photoCount} photos · ${storage.messageCount} messages`}
              expanded={expandedSections.storage}
              onToggle={() => toggleSection('storage')}
            >
              <div>
                <div className="h-2.5 w-full rounded-full bg-subtle overflow-hidden flex">
                  <div
                    style={{width: `${photoPct}%`}}
                    className="h-full bg-accent transition-all duration-300"
                  />
                  <div
                    style={{width: `${filePct}%`}}
                    className="h-full bg-warn transition-all duration-300"
                  />
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 sm:gap-4 text-sm">
                  <div className="theme-control bg-canvas border border-edge p-2.5 sm:p-3">
                    <p className="text-[11px] text-muted">Photos ({storage.photoCount})</p>
                    <p className="font-mono-tabular text-sm font-semibold text-ink mt-0.5">
                      {formatBytes(storage.photoBytes)}
                    </p>
                  </div>
                  <div className="theme-control bg-canvas border border-edge p-2.5 sm:p-3">
                    <p className="text-[11px] text-muted">Files ({storage.fileCount})</p>
                    <p className="font-mono-tabular text-sm font-semibold text-ink mt-0.5">
                      {formatBytes(storage.fileBytes)}
                    </p>
                  </div>
                  <div className="theme-control bg-canvas border border-edge p-2.5 sm:p-3">
                    <p className="text-[11px] text-muted">Chats</p>
                    <p className="font-mono-tabular text-sm font-semibold text-ink mt-0.5">
                      {formatBytes(storage.stateBytes)}
                    </p>
                  </div>
                </div>
              </div>

              {cleanupNotice && (
                <div className="theme-control bg-accent-soft px-3.5 py-2.5 text-xs sm:text-sm text-accent-ink font-medium">
                  {cleanupNotice}
                </div>
              )}

              <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => runCleanupAction('purge', {action: 'purge_expired'})}
                  className="min-h-[44px] px-4 theme-control bg-subtle text-ink text-sm font-medium hover:bg-edge transition-colors"
                >
                  {busyAction === 'purge' ? 'Sweeping...' : 'Purge Expired Now'}
                </button>

                {confirmAction === 'older7' ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 theme-control bg-warn-soft border border-warn-edge px-3 py-2">
                    <span className="text-xs text-warn-ink">Remove media older than 7 days?</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => runCleanupAction('older7', {action: 'older_than_days', days: 7})}
                        className="min-h-[36px] px-3 theme-control bg-warn text-white text-xs font-medium"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="min-h-[36px] px-2.5 text-xs text-muted hover:text-ink"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmAction('older7')}
                    className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-sm font-medium hover:bg-warn-soft hover:text-warn-ink transition-colors"
                  >
                    Clear Media Older Than 7d
                  </button>
                )}

                {confirmAction === 'older30' ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 theme-control bg-warn-soft border border-warn-edge px-3 py-2">
                    <span className="text-xs text-warn-ink">Remove media older than 30 days?</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          runCleanupAction('older30', {action: 'older_than_days', days: 30})
                        }
                        className="min-h-[36px] px-3 theme-control bg-warn text-white text-xs font-medium"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="min-h-[36px] px-2.5 text-xs text-muted hover:text-ink"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmAction('older30')}
                    className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-sm font-medium hover:bg-warn-soft hover:text-warn-ink transition-colors"
                  >
                    Clear Media Older Than 30d
                  </button>
                )}
              </div>

              {storage.byChannel.length > 0 && (
                <div className="pt-3 border-t border-edge space-y-2">
                  <h4 className="text-xs font-semibold text-muted uppercase tracking-wide">
                    Storage by Room
                  </h4>
                  <div className="divide-y divide-edge">
                    {storage.byChannel.map((row) => (
                      <div
                        key={row.channelId}
                        className="py-2.5 flex items-center justify-between gap-3"
                      >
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
                              className="min-h-[36px] px-3 theme-control bg-danger text-white text-xs font-medium"
                            >
                              Clear
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmAction(null)}
                              className="min-h-[36px] px-2.5 theme-control bg-subtle text-xs text-ink"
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
                            <span>Clear</span>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CollapsibleVaultCard>

            {/* Collapsible 2: Home Network Protection (Home Server mode) */}
            {!isCloudMode && network && (
              <CollapsibleVaultCard
                icon={<ShieldCheck className="w-5 h-5" />}
                iconClassName="bg-accent-soft text-accent-ink"
                title="Home Network Protection"
                glyph="SHIELD"
                summary={
                  network.lanOnlyMode
                    ? `LAN-only lock active · ${network.localUrls[0] || network.clientIp}`
                    : `Home Wi-Fi ready · ${network.localUrls[0] || network.clientIp}`
                }
                expanded={expandedSections.network}
                onToggle={() => toggleSection('network')}
              >
                <dl className="divide-y divide-edge text-sm">
                  <div className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4">
                    <dt className="text-xs sm:text-sm text-muted">LAN IP Guard</dt>
                    <dd className="font-medium text-ink sm:text-right">
                      {network.lanOnlyMode
                        ? 'Enforced (Private Subnets Only)'
                        : 'Preview Mode (Enable LAN_ONLY_MODE=true at home)'}
                    </dd>
                  </div>
                  <div className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4">
                    <dt className="text-xs sm:text-sm text-muted">Household Passcode</dt>
                    <dd className="font-medium text-ink sm:text-right">
                      {network.passcodeSource === 'env'
                        ? 'Locked via Server Environment'
                        : 'Hashed Locally (scrypt)'}
                    </dd>
                  </div>
                  <div className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4">
                    <dt className="text-xs sm:text-sm text-muted">Local HTTPS</dt>
                    <dd className="font-medium text-ink sm:text-right">
                      {network.httpsEnabled
                        ? 'Active (Local TLS Enabled)'
                        : network.protocol === 'https'
                          ? 'Hosted HTTPS'
                          : 'HTTP Mode (Home Wi-Fi)'}
                    </dd>
                  </div>
                  <div className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4">
                    <dt className="text-xs sm:text-sm text-muted">Your Connection IP</dt>
                    <dd className="font-mono-tabular text-xs text-ink">{network.clientIp}</dd>
                  </div>
                </dl>

                <div className="pt-1">
                  <p className="text-xs text-muted mb-2 flex items-center gap-1.5">
                    <Wifi className="w-3.5 h-3.5 text-accent-ink shrink-0" />
                    <span>
                      {isCloudOrigin
                        ? 'Server Interfaces (Switches to Home Wi-Fi IP When Self-Hosted)'
                        : 'Local Addresses for Family Devices'}
                    </span>
                  </p>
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
                          className="min-h-[36px] px-2 text-xs font-medium text-accent-ink hover:underline shrink-0 inline-flex items-center gap-1"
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
              </CollapsibleVaultCard>
            )}

            {/* Collapsible 3: Standalone App Center (when Home Server info available) */}
            {!isCloudMode && token && network && installers && (
              <CollapsibleVaultCard
                icon={<Smartphone className="w-5 h-5" />}
                iconClassName="bg-subtle text-accent-ink"
                title="Install Apps & Home Server"
                glyph="DEPLOY"
                summary={
                  isNativeAndroid
                    ? 'Change home Wi-Fi server address & share QR code'
                    : 'QR code, Android APK, Windows 11 EXE & PC host tools'
                }
                expanded={expandedSections.apps}
                onToggle={() => toggleSection('apps')}
              >
                <StandaloneAppCenter
                  embedded
                  token={token}
                  network={network}
                  installers={installers}
                  onInstallersChange={onInstallersChange}
                />
              </CollapsibleVaultCard>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
