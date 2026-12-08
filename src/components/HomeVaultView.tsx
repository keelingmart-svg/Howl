import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Archive,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  Cloud,
  Copy,
  Download,
  HardDrive,
  KeyRound,
  LogOut,
  Pencil,
  Server,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  UserMinus,
  Users,
  Volume2,
  Wifi,
} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import {AVATAR_STYLES, formatBytes, getInitials} from '../lib/api';
import type {ConnectionMode} from '../lib/connectionMode';
import {
  canAndroidDrawOverlays,
  canAndroidUseFullScreenIntent,
  getChannelMuteStatus,
  isAndroidBatteryUnrestricted,
  openAndroidAppBatterySettings,
  requestAndroidBatteryUnrestricted,
  requestAndroidFullScreenIntentPermission,
  requestAndroidOverlayPermission,
} from '../lib/notifications';
import type {
  MutedChannelsMap,
  NotificationPermissionState,
  NotificationPrefs,
} from '../lib/notifications';
import type {
  AvatarTone,
  Channel,
  Member,
  NetworkInfo,
  StandaloneInstallersInfo,
  StorageStats,
} from '../shared/types';
import {GalacticGlyphs, HowlBrandBadge, getDatapadCopy} from './DatapadChrome';
import {StandaloneAppCenter} from './StandaloneAppCenter';
import {AppearanceSection} from './ThemeSwitcher';

const TONE_OPTIONS: AvatarTone[] = ['pine', 'ochre', 'plum', 'slate', 'moss', 'berry'];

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
  channels: Channel[];
  storage: StorageStats;
  network: NetworkInfo | null;
  installers: StandaloneInstallersInfo | null;
  notificationPrefs: NotificationPrefs;
  notificationPermission: NotificationPermissionState;
  mutedChannels: MutedChannelsMap;
  muteClockTick: number;
  onSetChannelMute: (channelId: string, duration: '1h' | 'forever' | 'unmute') => void;
  onUnmuteAllChannels: () => void;
  onUpdateNotificationPrefs: (next: NotificationPrefs) => void;
  onRequestNotificationPermission: () => Promise<void>;
  onSendTestNotification: () => Promise<void>;
  onInstallersChange: (nextInstallers: StandaloneInstallersInfo) => void;
  onRunCleanup: (
    payload: CleanupRequestPayload,
  ) => Promise<{removedCount: number; freedBytes: number}>;
  onStartDirectMessage: (memberId: string) => void;
  onUpdateProfile: (payload: {name: string; tone: AvatarTone}) => Promise<void>;
  onChangePasscode?: (payload: {
    currentPasscode: string;
    newPasscode: string;
    householdName?: string;
  }) => Promise<{signedOutCount: number; householdName: string}>;
  onDownloadVaultBackup?: () => Promise<void>;
  onRestoreVaultBackup?: (
    file: File,
  ) => Promise<{householdName: string; messageCount: number; fileCount: number}>;
  canRemoveMembers: boolean;
  onRemoveMember: (memberId: string) => Promise<void>;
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
  channels,
  storage,
  network,
  installers,
  notificationPrefs,
  notificationPermission,
  mutedChannels,
  muteClockTick,
  onSetChannelMute,
  onUnmuteAllChannels,
  onUpdateNotificationPrefs,
  onRequestNotificationPermission,
  onSendTestNotification,
  onInstallersChange,
  onRunCleanup,
  onStartDirectMessage,
  onUpdateProfile,
  onChangePasscode,
  onDownloadVaultBackup,
  onRestoreVaultBackup,
  canRemoveMembers,
  onRemoveMember,
  onLockDevice,
}) => {
  const {preset, playCue} = useTheme();
  const {isCloudOrigin, isDesktopApp, isNativeAndroid} = usePWAInstall();
  const copy = getDatapadCopy(preset);
  const isCloudMode = connectionMode === 'cloud';
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const [memberNotice, setMemberNotice] = useState<string | null>(null);
  const [confirmRemoveMemberId, setConfirmRemoveMemberId] = useState<string | null>(null);
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<string | null>(null);
  const [testingAlert, setTestingAlert] = useState(false);

  const [androidBgHealth, setAndroidBgHealth] = useState(() => ({
    overlayOk: canAndroidDrawOverlays(),
    fullScreenOk: canAndroidUseFullScreenIntent(),
    batteryOk: isAndroidBatteryUnrestricted(),
  }));

  useEffect(() => {
    if (!isNativeAndroid) return;
    const refresh = () => {
      setAndroidBgHealth({
        overlayOk: canAndroidDrawOverlays(),
        fullScreenOk: canAndroidUseFullScreenIntent(),
        batteryOk: isAndroidBatteryUnrestricted(),
      });
    };
    refresh();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isNativeAndroid]);

  const mutedChannelItems = useMemo(() => {
    return Object.keys(mutedChannels)
      .map((chId) => {
        const status = getChannelMuteStatus(chId, mutedChannels, muteClockTick);
        if (!status.muted) return null;
        const ch = channels.find((item) => item.id === chId);
        let label = ch?.name || chId;
        if (ch?.type === 'dm') {
          const partnerId = ch.participantIds?.find((id) => id !== currentMember.id);
          const partner = members.find((m) => m.id === partnerId);
          if (partner?.name) label = partner.name;
        }
        return {
          channelId: chId,
          title: label,
          statusLabel: status.label || 'Muted',
        };
      })
      .filter((item): item is {channelId: string; title: string; statusLabel: string} => item !== null);
  }, [channels, currentMember.id, members, muteClockTick, mutedChannels]);

  // Inline Edit Profile state
  const [editingSelf, setEditingSelf] = useState(false);
  const [profileName, setProfileName] = useState(currentMember.name);
  const [profileTone, setProfileTone] = useState<AvatarTone>(currentMember.tone);
  const [savingProfile, setSavingProfile] = useState(false);

  // Household Passcode Rotation state
  const [currentPasscode, setCurrentPasscode] = useState('');
  const [newPasscode, setNewPasscode] = useState('');
  const [confirmNewPasscode, setConfirmNewPasscode] = useState('');
  const [householdNameInput, setHouseholdNameInput] = useState(householdName);
  const [savingPasscode, setSavingPasscode] = useState(false);
  const [passcodeNotice, setPasscodeNotice] = useState<string | null>(null);
  const [passcodeError, setPasscodeError] = useState<string | null>(null);

  // Vault Backup & Restore state
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [pendingRestoreFile, setPendingRestoreFile] = useState<File | null>(null);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  // Collapsed by default on phones (< 1024px) for clean mobile ergonomics; open on desktop
  const [expandedSections, setExpandedSections] = useState<{
    storage: boolean;
    security: boolean;
    network: boolean;
    apps: boolean;
  }>(() => {
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 1024;
    return {
      storage: isDesktop,
      security: false,
      network: isDesktop,
      apps: isDesktop,
    };
  });

  const toggleSection = (key: 'storage' | 'security' | 'network' | 'apps') => {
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

  const handleConfirmRemoveMember = async (member: Member) => {
    setRemovingMemberId(member.id);
    setMemberNotice(null);
    try {
      await onRemoveMember(member.id);
      playCue('alert');
      setConfirmRemoveMemberId(null);
      setMemberNotice(`Removed ${member.name} from ${householdName}.`);
    } catch (err) {
      playCue('alert');
      setMemberNotice(err instanceof Error ? err.message : `Could not remove ${member.name}.`);
    } finally {
      setRemovingMemberId(null);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = profileName.trim();
    if (!cleanName || cleanName.length > 32) {
      setMemberNotice('Enter a display name between 1 and 32 characters.');
      return;
    }
    setSavingProfile(true);
    setMemberNotice(null);
    try {
      await onUpdateProfile({name: cleanName, tone: profileTone});
      playCue('unlock');
      setEditingSelf(false);
      setMemberNotice('Updated your display name and avatar color.');
    } catch (err) {
      playCue('alert');
      setMemberNotice(err instanceof Error ? err.message : 'Could not update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePasscodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onChangePasscode) return;
    setPasscodeError(null);
    setPasscodeNotice(null);

    if (!currentPasscode.trim()) {
      setPasscodeError('Enter your current household passcode.');
      return;
    }
    if (newPasscode.trim().length < 6) {
      setPasscodeError('New household passcode must be at least 6 characters.');
      return;
    }
    if (newPasscode.trim() !== confirmNewPasscode.trim()) {
      setPasscodeError('New passcode confirmation does not match.');
      return;
    }

    setSavingPasscode(true);
    try {
      const res = await onChangePasscode({
        currentPasscode: currentPasscode.trim(),
        newPasscode: newPasscode.trim(),
        householdName: householdNameInput.trim() || undefined,
      });
      playCue('unlock');
      setCurrentPasscode('');
      setNewPasscode('');
      setConfirmNewPasscode('');
      setPasscodeNotice(
        res.signedOutCount > 0
          ? `Passcode updated. Signed out ${res.signedOutCount} other connected device${res.signedOutCount === 1 ? '' : 's'}.`
          : 'Household passcode updated. Other devices will need the new passcode on their next connection.',
      );
    } catch (err) {
      playCue('alert');
      setPasscodeError(err instanceof Error ? err.message : 'Could not update household passcode.');
    } finally {
      setSavingPasscode(false);
    }
  };

  const handleDownloadBackupClick = async () => {
    if (!onDownloadVaultBackup || downloadingBackup) return;
    setBackupError(null);
    setBackupNotice(null);
    setDownloadingBackup(true);
    try {
      await onDownloadVaultBackup();
      playCue('tap');
      setBackupNotice('Full vault backup (.zip) download started.');
    } catch (err) {
      playCue('alert');
      setBackupError(err instanceof Error ? err.message : 'Could not download vault backup.');
    } finally {
      setDownloadingBackup(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!onRestoreVaultBackup || !pendingRestoreFile || restoringBackup) return;
    setBackupError(null);
    setBackupNotice(null);
    setRestoringBackup(true);
    try {
      const res = await onRestoreVaultBackup(pendingRestoreFile);
      playCue('unlock');
      setPendingRestoreFile(null);
      setBackupNotice(
        `Restored ${res.householdName}: ${res.messageCount} messages and ${res.fileCount} files.`,
      );
    } catch (err) {
      playCue('alert');
      setBackupError(err instanceof Error ? err.message : 'Could not restore backup file.');
    } finally {
      setRestoringBackup(false);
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

                {mutedChannelItems.length > 0 && (
                  <div className="pt-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-ink">
                        Muted Chats ({mutedChannelItems.length})
                      </p>
                      {mutedChannelItems.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            playCue('tap');
                            onUnmuteAllChannels();
                          }}
                          className="text-xs font-medium text-accent-ink hover:underline"
                        >
                          Unmute All
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {mutedChannelItems.map((item) => (
                        <div
                          key={item.channelId}
                          className="px-2.5 py-2 theme-control bg-subtle border border-edge flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <BellOff className="w-3.5 h-3.5 text-muted shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-ink truncate">{item.title}</p>
                              <p className="text-[11px] text-muted">{item.statusLabel}</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              playCue('tap');
                              onSetChannelMute(item.channelId, 'unmute');
                            }}
                            className="min-h-[34px] px-2.5 theme-control bg-surface border border-edge text-xs font-medium text-ink hover:bg-accent-soft hover:text-accent-ink transition-colors shrink-0"
                          >
                            Unmute
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {isNativeAndroid && (
                  <div className="pt-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Smartphone className="w-4 h-4 text-accent-ink shrink-0" />
                        <p className="text-xs font-semibold text-ink">
                          Background &amp; Screen-Off Delivery
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          playCue('tap');
                          openAndroidAppBatterySettings();
                        }}
                        className="text-xs font-medium text-accent-ink hover:underline whitespace-nowrap shrink-0"
                      >
                        App Settings
                      </button>
                    </div>

                    <div className="space-y-1.5 text-xs">
                      <div className="px-2.5 py-2 theme-control bg-subtle border border-edge flex items-center justify-between gap-2">
                        <span className="text-ink">Show calls over other apps</span>
                        {androidBgHealth.overlayOk ? (
                          <span className="text-[11px] font-semibold text-accent-ink inline-flex items-center gap-1">
                            <Check className="w-3.5 h-3.5" />
                            Ready
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              playCue('tap');
                              requestAndroidOverlayPermission();
                            }}
                            className="min-h-[32px] px-2.5 theme-control bg-accent text-on-accent text-[11px] font-semibold hover:bg-accent-hover"
                          >
                            Allow
                          </button>
                        )}
                      </div>

                      <div className="px-2.5 py-2 theme-control bg-subtle border border-edge flex items-center justify-between gap-2">
                        <span className="text-ink">Wake lock screen for calls</span>
                        {androidBgHealth.fullScreenOk ? (
                          <span className="text-[11px] font-semibold text-accent-ink inline-flex items-center gap-1">
                            <Check className="w-3.5 h-3.5" />
                            Ready
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              playCue('tap');
                              requestAndroidFullScreenIntentPermission();
                            }}
                            className="min-h-[32px] px-2.5 theme-control bg-accent text-on-accent text-[11px] font-semibold hover:bg-accent-hover"
                          >
                            Allow
                          </button>
                        )}
                      </div>

                      <div className="px-2.5 py-2 theme-control bg-subtle border border-edge flex items-center justify-between gap-2">
                        <span className="text-ink">Unrestricted background battery</span>
                        {androidBgHealth.batteryOk ? (
                          <span className="text-[11px] font-semibold text-accent-ink inline-flex items-center gap-1">
                            <Check className="w-3.5 h-3.5" />
                            Ready
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              playCue('tap');
                              requestAndroidBatteryUnrestricted();
                            }}
                            className="min-h-[32px] px-2.5 theme-control bg-accent text-on-accent text-[11px] font-semibold hover:bg-accent-hover"
                          >
                            Allow
                          </button>
                        )}
                      </div>
                    </div>

                    <p className="text-[11px] text-muted leading-relaxed">
                      Samsung Galaxy tip: Tap <strong className="text-ink">App Settings</strong>{' '}
                      -&gt; Battery -&gt; <strong className="text-ink">Unrestricted</strong>, and
                      in Phone Settings -&gt; Battery -&gt; Background usage limits -&gt;{' '}
                      <strong className="text-ink">Never auto sleeping apps</strong>, add Howl.
                    </p>
                  </div>
                )}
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

              {memberNotice && (
                <div className="theme-control bg-accent-soft px-3 py-2 text-xs text-accent-ink font-medium">
                  {memberNotice}
                </div>
              )}

              <div className="divide-y divide-edge border-t border-edge">
                {members.map((member) => {
                  const isSelf = member.id === currentMember.id;
                  const isConfirmingRemove = confirmRemoveMemberId === member.id;
                  const isRemovingThis = removingMemberId === member.id;
                  return (
                    <div key={member.id} className="py-2.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2.5">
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
                        {isSelf ? (
                          <button
                            type="button"
                            onClick={() => {
                              playCue('tap');
                              setProfileName(currentMember.name);
                              setProfileTone(currentMember.tone);
                              setMemberNotice(null);
                              setEditingSelf((prev) => !prev);
                            }}
                            className="min-h-[40px] px-3 theme-control bg-subtle text-xs font-medium text-ink hover:bg-edge inline-flex items-center gap-1.5 shrink-0"
                          >
                            <Pencil className="w-3.5 h-3.5 text-accent-ink" />
                            <span>{editingSelf ? 'Close' : 'Edit'}</span>
                          </button>
                        ) : (
                          <div className="flex items-center gap-1.5 shrink-0">
                            {isConfirmingRemove ? (
                              <>
                                <button
                                  type="button"
                                  disabled={removingMemberId !== null}
                                  onClick={() => void handleConfirmRemoveMember(member)}
                                  className="min-h-[38px] px-3 theme-control bg-danger text-white text-xs font-medium disabled:opacity-50"
                                >
                                  {isRemovingThis ? 'Removing…' : 'Remove'}
                                </button>
                                <button
                                  type="button"
                                  disabled={removingMemberId !== null}
                                  onClick={() => setConfirmRemoveMemberId(null)}
                                  className="min-h-[38px] px-2.5 theme-control bg-subtle text-xs text-ink hover:bg-edge"
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onStartDirectMessage(member.id)}
                                  className="min-h-[40px] px-3 theme-control bg-subtle text-xs font-medium text-ink hover:bg-edge"
                                >
                                  Message
                                </button>
                                {canRemoveMembers && (
                                  <button
                                    type="button"
                                    aria-label={`Remove ${member.name} from household`}
                                    title={`Remove ${member.name}`}
                                    onClick={() => {
                                      playCue('tap');
                                      setMemberNotice(null);
                                      setConfirmRemoveMemberId(member.id);
                                    }}
                                    className="min-h-[40px] w-10 theme-control border border-edge bg-canvas text-danger-ink hover:bg-warn-soft inline-flex items-center justify-center"
                                  >
                                    <UserMinus className="w-4 h-4" />
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      {isSelf && editingSelf && (
                        <form
                          onSubmit={(e) => void handleSaveProfile(e)}
                          className="theme-control bg-canvas border border-edge p-3 space-y-3"
                        >
                          <div>
                            <label className="block text-[11px] font-medium text-muted mb-1">
                              Your Display Name
                            </label>
                            <input
                              type="text"
                              maxLength={32}
                              value={profileName}
                              onChange={(e) => setProfileName(e.target.value)}
                              className="w-full min-h-[42px] px-3 theme-control bg-surface border border-edge text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
                            />
                          </div>
                          <div>
                            <p className="text-[11px] font-medium text-muted mb-1.5">Avatar Color</p>
                            <div className="flex items-center gap-2 flex-wrap">
                              {TONE_OPTIONS.map((t) => (
                                <button
                                  key={t}
                                  type="button"
                                  onClick={() => {
                                    playCue('tap');
                                    setProfileTone(t);
                                  }}
                                  aria-label={AVATAR_STYLES[t].label}
                                  title={AVATAR_STYLES[t].label}
                                  className={`w-9 h-9 rounded-full ${AVATAR_STYLES[t].bg} ${AVATAR_STYLES[t].text} flex items-center justify-center transition-transform ${
                                    profileTone === t
                                      ? 'ring-2 ring-accent ring-offset-2 ring-offset-canvas scale-105'
                                      : 'opacity-80 hover:opacity-100'
                                  }`}
                                >
                                  {profileTone === t && <Check className="w-4 h-4" />}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="submit"
                              disabled={savingProfile}
                              className="min-h-[40px] px-4 theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover disabled:opacity-50"
                            >
                              {savingProfile ? 'Saving…' : 'Save Profile'}
                            </button>
                            <button
                              type="button"
                              disabled={savingProfile}
                              onClick={() => setEditingSelf(false)}
                              className="min-h-[40px] px-3 theme-control bg-subtle text-xs font-medium text-ink"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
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
              {!isCloudMode && onDownloadVaultBackup && onRestoreVaultBackup && (
                <div className="pt-4 border-t border-edge space-y-3">
                  <div className="flex items-start gap-2.5">
                    <Archive className="w-4 h-4 text-accent-ink shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <h4 className="text-xs font-semibold text-ink uppercase tracking-wide">
                        Full Vault Backup & Restore
                      </h4>
                      <p className="text-xs text-muted mt-0.5 leading-relaxed">
                        Save or restore every room, message, family profile, photo, voice note, and
                        file as a single portable <span className="font-mono-tabular">.zip</span>{' '}
                        archive.
                      </p>
                    </div>
                  </div>

                  {backupNotice && (
                    <div className="theme-control bg-accent-soft px-3 py-2 text-xs text-accent-ink font-medium">
                      {backupNotice}
                    </div>
                  )}
                  {backupError && (
                    <div className="theme-control bg-warn-soft border border-warn-edge px-3 py-2 text-xs text-warn-ink">
                      {backupError}
                    </div>
                  )}

                  <input
                    ref={restoreInputRef}
                    type="file"
                    accept=".zip,application/zip"
                    onChange={(e) => {
                      const picked = e.target.files?.[0] || null;
                      setBackupError(null);
                      setBackupNotice(null);
                      setPendingRestoreFile(picked);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />

                  <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={downloadingBackup || restoringBackup}
                      onClick={() => void handleDownloadBackupClick()}
                      className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover disabled:opacity-50 inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <Download className="w-4 h-4 shrink-0" />
                      <span>
                        {downloadingBackup ? 'Packaging Backup…' : 'Download Full Backup (.zip)'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={downloadingBackup || restoringBackup}
                      onClick={() => {
                        playCue('tap');
                        restoreInputRef.current?.click();
                      }}
                      className="min-h-[44px] px-4 theme-control border border-edge bg-canvas text-ink text-sm font-medium hover:bg-subtle disabled:opacity-50 inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <Upload className="w-4 h-4 shrink-0 text-accent-ink" />
                      <span>Restore Backup (.zip)</span>
                    </button>
                  </div>

                  {pendingRestoreFile && (
                    <div className="theme-control bg-warn-soft border border-warn-edge p-3 space-y-2">
                      <p className="text-xs text-warn-ink leading-relaxed">
                        Restore <span className="font-semibold">{pendingRestoreFile.name}</span> (
                        {formatBytes(pendingRestoreFile.size)})? This replaces all current local
                        chats, photos, and files on your Home Server.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={restoringBackup}
                          onClick={() => void handleConfirmRestore()}
                          className="min-h-[38px] px-3.5 theme-control bg-warn text-white text-xs font-semibold disabled:opacity-50"
                        >
                          {restoringBackup ? 'Restoring…' : 'Confirm Restore'}
                        </button>
                        <button
                          type="button"
                          disabled={restoringBackup}
                          onClick={() => setPendingRestoreFile(null)}
                          className="min-h-[38px] px-3 theme-control bg-surface border border-edge text-xs font-medium text-ink"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CollapsibleVaultCard>

            {/* Collapsible 2: Security & Household Passcode */}
            <CollapsibleVaultCard
              icon={<KeyRound className="w-5 h-5" />}
              iconClassName="bg-accent-soft text-accent-ink"
              title="Security & Household Passcode"
              glyph="CIPHER"
              summary={
                isCloudMode
                  ? 'Passcode derives your Cloud Sync room key'
                  : 'Change household passcode and sign out other devices'
              }
              expanded={expandedSections.security}
              onToggle={() => toggleSection('security')}
            >
              {isCloudMode ? (
                <p className="text-xs text-muted leading-relaxed">
                  In Cloud Sync mode, your shared household passcode is used to derive the private
                  household ID. To switch passcodes in Cloud Sync, sign out and create a new
                  household. In Home Server mode on Windows 11, you can rotate the passcode in
                  place at any time.
                </p>
              ) : network?.passcodeSource === 'env' ? (
                <p className="text-xs text-muted leading-relaxed">
                  Your household passcode is locked by the{' '}
                  <span className="font-mono-tabular text-ink">HOUSEHOLD_PASSCODE</span> environment
                  variable on this PC. Update it there and restart Howl to change it.
                </p>
              ) : (
                <form onSubmit={(e) => void handleChangePasscodeSubmit(e)} className="space-y-3">
                  <p className="text-xs text-muted leading-relaxed">
                    Changing the passcode immediately signs out all other connected phones and
                    browsers. Your current device stays signed in automatically.
                  </p>

                  {passcodeNotice && (
                    <div className="theme-control bg-accent-soft px-3 py-2 text-xs text-accent-ink font-medium">
                      {passcodeNotice}
                    </div>
                  )}
                  {passcodeError && (
                    <div
                      role="alert"
                      className="theme-control bg-warn-soft border border-warn-edge px-3 py-2 text-xs text-warn-ink"
                    >
                      {passcodeError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-ink mb-1">
                        Current Passcode
                      </label>
                      <input
                        type="password"
                        autoComplete="current-password"
                        value={currentPasscode}
                        onChange={(e) => setCurrentPasscode(e.target.value)}
                        placeholder="Enter current passcode"
                        className="w-full min-h-[44px] px-3 theme-control bg-canvas border border-edge text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-ink mb-1">
                        Household Name (optional)
                      </label>
                      <input
                        type="text"
                        maxLength={48}
                        value={householdNameInput}
                        onChange={(e) => setHouseholdNameInput(e.target.value)}
                        placeholder={householdName}
                        className="w-full min-h-[44px] px-3 theme-control bg-canvas border border-edge text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-ink mb-1">
                        New Passcode (min 6 characters)
                      </label>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={newPasscode}
                        onChange={(e) => setNewPasscode(e.target.value)}
                        placeholder="Choose a new passcode"
                        className="w-full min-h-[44px] px-3 theme-control bg-canvas border border-edge text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-ink mb-1">
                        Confirm New Passcode
                      </label>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={confirmNewPasscode}
                        onChange={(e) => setConfirmNewPasscode(e.target.value)}
                        placeholder="Re-enter new passcode"
                        className="w-full min-h-[44px] px-3 theme-control bg-canvas border border-edge text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={savingPasscode}
                    className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-semibold hover:bg-accent-hover disabled:opacity-50"
                  >
                    {savingPasscode ? 'Updating Passcode…' : 'Update Passcode & Sign Out Others'}
                  </button>
                </form>
              )}
            </CollapsibleVaultCard>

            {/* Collapsible 3: Home Network Protection (Home Server mode) */}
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
