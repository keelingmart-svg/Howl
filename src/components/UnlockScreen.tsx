import React, {useEffect, useState} from 'react';
import type {User} from 'firebase/auth';
import {
  Cloud,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  RefreshCw,
  Server,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import {AVATAR_STYLES, api} from '../lib/api';
import {
  createCloudHousehold,
  ensureAnonymousCloudAuth,
  joinCloudHousehold,
  signInWithGoogleCloud,
  signOutGoogleCloud,
  type CloudHouseholdSession,
} from '../lib/cloudBackend';
import type {ConnectionMode} from '../lib/connectionMode';
import type {AuthStatusResponse, AuthSuccessResponse, AvatarTone} from '../shared/types';
import {
  DatapadBezelBar,
  GalacticGlyphs,
  HowlBrandBadge,
  getDatapadCopy,
} from './DatapadChrome';
import {PWAInstallButton} from './PWAInstallButton';
import {ServerConnector} from './ServerConnector';
import {CompactThemeBar} from './ThemeSwitcher';

interface UnlockScreenProps {
  connectionMode: ConnectionMode;
  onChangeConnectionMode: (mode: ConnectionMode) => void;
  firebaseUser: User | null;
  cloudAuthLoading: boolean;
  onCloudAuthenticated: (session: CloudHouseholdSession) => void;
  homeServerStatus: AuthStatusResponse | null;
  homeServerLoading: boolean;
  homeServerError: string | null;
  onHomeAuthenticated: (auth: AuthSuccessResponse) => void;
  onServerChanged: () => void;
}

const TONE_OPTIONS: AvatarTone[] = ['pine', 'ochre', 'plum', 'slate', 'moss', 'berry'];
const IMG_MIDNIGHT_DARK = '/src/assets/images/howl_midnight_forest_1795945209378.jpg';
const IMG_MIDNIGHT_LIGHT = '/src/assets/images/howl_hearth_welcome_1795942882156.jpg';
const IMG_DATAPAD = '/src/assets/images/howl_datapad_desk_1795945210804.jpg';

export const UnlockScreen: React.FC<UnlockScreenProps> = ({
  connectionMode,
  onChangeConnectionMode,
  firebaseUser,
  cloudAuthLoading,
  onCloudAuthenticated,
  homeServerStatus,
  homeServerLoading,
  homeServerError,
  onHomeAuthenticated,
  onServerChanged,
}) => {
  const {preset, mode, playCue} = useTheme();
  const {isCloudOrigin, currentOrigin, isNativeAndroid, isStandaloneNative} = usePWAInstall();
  const copy = getDatapadCopy(preset);

  const isCloudMode = connectionMode === 'cloud';
  const isHomeSetup = Boolean(homeServerStatus?.setupRequired);
  const isGoogleSignedIn = Boolean(firebaseUser && !firebaseUser.isAnonymous);

  const [cloudAction, setCloudAction] = useState<'join' | 'create'>('join');
  const [householdName, setHouseholdName] = useState(
    homeServerStatus?.householdName || 'Our Home',
  );
  const [memberName, setMemberName] = useState('');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [tone, setTone] = useState<AvatarTone>('pine');
  const [submitting, setSubmitting] = useState(false);
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  // Pre-fill member name from Google displayName if empty
  useEffect(() => {
    if (firebaseUser?.displayName && !memberName.trim()) {
      const firstName = firebaseUser.displayName.trim().split(/\s+/)[0] || firebaseUser.displayName;
      setMemberName(firstName.slice(0, 32));
    }
  }, [firebaseUser?.displayName, memberName]);

  useEffect(() => {
    setError(null);
  }, [connectionMode, cloudAction]);

  const welcomeImage =
    preset === 'datapad'
      ? IMG_DATAPAD
      : mode === 'dark'
        ? IMG_MIDNIGHT_DARK
        : IMG_MIDNIGHT_LIGHT;

  const welcomeAlt =
    preset === 'datapad'
      ? 'Weathered matte-gunmetal handheld datapad resting on a brushed alloy desk with amber screen light'
      : mode === 'dark'
        ? 'Twilight evergreen pine forest viewed through a dark timber cabin window with a warm candle lantern'
        : 'Sunlit Nordic cottage table with stoneware tea mug and pine sprigs';

  useEffect(() => {
    setImgFailed(false);
  }, [welcomeImage]);

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleSigningIn(true);
    try {
      await signInWithGoogleCloud();
      playCue('tap');
    } catch (err) {
      playCue('alert');
      setError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    } finally {
      setGoogleSigningIn(false);
    }
  };

  const handleCloudSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!memberName.trim()) {
      playCue('alert');
      setError('Enter your name so family members know who is messaging.');
      return;
    }
    if (passcode.trim().length < 4) {
      playCue('alert');
      setError('Household passcode must be at least 4 characters.');
      return;
    }
    if (cloudAction === 'create' && passcode !== confirmPasscode) {
      playCue('alert');
      setError('Passcodes do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const activeUser = firebaseUser ?? (await ensureAnonymousCloudAuth());
      const session =
        cloudAction === 'create'
          ? await createCloudHousehold({
              user: activeUser,
              householdName: householdName.trim() || 'Our Home',
              memberName: memberName.trim(),
              tone,
              passcode: passcode.trim(),
            })
          : await joinCloudHousehold({
              user: activeUser,
              memberName: memberName.trim(),
              tone,
              passcode: passcode.trim(),
            });
      playCue('unlock');
      onCloudAuthenticated(session);
    } catch (err) {
      playCue('alert');
      setError(err instanceof Error ? err.message : 'Unable to unlock household.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleHomeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!memberName.trim()) {
      playCue('alert');
      setError('Enter your name so family members know who is messaging.');
      return;
    }
    if (passcode.trim().length < 4) {
      playCue('alert');
      setError('Household passcode must be at least 4 characters.');
      return;
    }
    if (isHomeSetup && passcode !== confirmPasscode) {
      playCue('alert');
      setError('Passcodes do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const result = isHomeSetup
        ? await api.setupHousehold({
            passcode: passcode.trim(),
            memberName: memberName.trim(),
            householdName: householdName.trim() || 'Our Home',
            tone,
          })
        : await api.unlockHousehold({
            passcode: passcode.trim(),
            memberName: memberName.trim(),
            tone,
          });
      playCue('unlock');
      onHomeAuthenticated(result);
    } catch (err) {
      playCue('alert');
      setError(err instanceof Error ? err.message : 'Unable to unlock Howl.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="h-full overflow-hidden bg-canvas datapad-chassis flex flex-col">
      <DatapadBezelBar
        wsConnected={true}
        authenticated={false}
        householdName={homeServerStatus?.householdName || 'Howl'}
      />

      <div className="relative flex-1 min-h-0 bg-canvas datapad-grid datapad-screen overflow-y-auto overflow-x-hidden overscroll-y-contain flex flex-col lg:grid lg:grid-cols-12">
        <div className="datapad-crt-overlay" />

        {/* Left atmospheric panel */}
        <div
          className={`relative lg:col-span-6 xl:col-span-7 ${
            isNativeAndroid ? 'min-h-[168px]' : 'min-h-[210px]'
          } lg:min-h-full overflow-hidden bg-[#0E1311] shrink-0`}
        >
          {!imgFailed ? (
            <img
              src={welcomeImage}
              alt={welcomeAlt}
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="absolute inset-0 w-full h-full object-cover"
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-[#15241E] via-[#0E1311] to-[#0A0E0C]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/40 to-black/25" />

          <div className="relative z-10 h-full flex flex-col justify-between p-6 sm:p-10 lg:p-14 text-[#F3F6F4]">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <HowlBrandBadge size="lg" />
                <div>
                  <span className="font-display text-2xl font-semibold leading-none">Howl</span>
                  <GalacticGlyphs
                    text="HOWL COMLINK"
                    size="md"
                    onDarkSurface
                    className="mt-1"
                  />
                </div>
              </div>
              {homeServerStatus && (
                <div className="lg:hidden">
                  <PWAInstallButton
                    network={homeServerStatus.network}
                    installers={homeServerStatus.installers}
                    variant="compact"
                    showGuideWhenPromptUnavailable
                  />
                </div>
              )}
            </div>

            <div className="max-w-lg mt-8 lg:mt-0">
              <h1 className="font-display text-3xl sm:text-4xl lg:text-5xl font-semibold leading-tight text-balance">
                {isCloudMode
                  ? preset === 'datapad'
                    ? 'Private family comlink—always online, no PC server required.'
                    : 'Your private family sanctuary, synced anywhere.'
                  : preset === 'datapad'
                    ? 'Private family comlink, locked to your home network.'
                    : 'Your private family sanctuary, right on home Wi-Fi.'}
              </h1>
              <p className="mt-4 text-sm sm:text-base text-[#F3F6F4]/85 leading-relaxed">
                {isCloudMode
                  ? 'Chat, share photos, and send self-destructing messages across phones and computers with built-in Cloud Sync—no Windows 11 PC needed.'
                  : 'Connect directly to your optional Windows 11 Home Server on local Wi-Fi for local-disk storage and large file transfers.'}
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#F3F6F4]/80">
                <span className="inline-flex items-center gap-1.5">
                  {isCloudMode ? <Cloud className="w-3.5 h-3.5" /> : <Wifi className="w-3.5 h-3.5" />}
                  {isCloudMode
                    ? 'Cloud Sync Active (No PC Needed)'
                    : homeServerStatus?.network?.lanOnlyMode
                      ? 'Private Wi-Fi lock active'
                      : 'Optional Home Server Mode'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {isCloudMode ? 'Household Passcode Protected' : 'Local disk storage'}
                </span>
                {!isCloudMode && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">
                      {isCloudOrigin
                        ? currentOrigin.replace(/^https?:\/\//, '')
                        : homeServerStatus?.network?.localUrls?.[0] || ''}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right unlock / setup panel */}
        <div className="lg:col-span-6 xl:col-span-5 flex flex-col justify-start lg:justify-center px-5 py-6 sm:px-12 lg:px-14 bg-canvas">
          <div
            className={`w-full max-w-md mx-auto ${
              preset === 'datapad'
                ? 'theme-card datapad-panel datapad-brackets bg-surface border border-edge p-6 sm:p-7'
                : ''
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2 mb-5">
              <CompactThemeBar />
              {homeServerStatus && (
                <div className="hidden lg:block">
                  <PWAInstallButton
                    network={homeServerStatus.network}
                    installers={homeServerStatus.installers}
                    variant="subtle"
                    showGuideWhenPromptUnavailable
                  />
                </div>
              )}
            </div>

            {/* Connection Mode Switcher: Cloud Sync (Default) vs Optional Home Server */}
            <div
              role="tablist"
              aria-label="Connection mode"
              className="grid grid-cols-2 gap-1.5 p-1 mb-6 theme-control bg-subtle border border-edge"
            >
              <button
                type="button"
                role="tab"
                aria-selected={isCloudMode}
                onClick={() => {
                  playCue('tap');
                  onChangeConnectionMode('cloud');
                }}
                className={`min-h-[42px] px-3 theme-control text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                  isCloudMode
                    ? 'bg-accent text-on-accent shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <Cloud className="w-3.5 h-3.5 shrink-0" />
                <span>Cloud Sync</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={!isCloudMode}
                onClick={() => {
                  playCue('tap');
                  onChangeConnectionMode('home-server');
                }}
                className={`min-h-[42px] px-3 theme-control text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                  !isCloudMode
                    ? 'bg-accent text-on-accent shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <Server className="w-3.5 h-3.5 shrink-0" />
                <span>Home Server</span>
              </button>
            </div>

            {isCloudMode ? (
              /* ================= CLOUD SYNC UNLOCK FLOW ================= */
              <div>
                <div className="mb-5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-xs font-medium text-accent-ink">
                      Serverless Cloud Sync · No PC Needed
                    </p>
                    <GalacticGlyphs text="CLOUD LINK" size="sm" />
                  </div>
                  <h2 className="mt-1.5 font-display text-2xl sm:text-3xl font-semibold text-ink text-balance">
                    {cloudAction === 'create'
                      ? 'Create your family household'
                      : 'Unlock your household'}
                  </h2>
                  <p className="mt-2 text-sm text-muted leading-relaxed">
                    {cloudAction === 'create'
                      ? 'Choose a household name and shared passcode for your family to use on their phones.'
                      : 'Enter your family’s shared household passcode to join live chats from anywhere.'}
                  </p>
                </div>

                {cloudAuthLoading ? (
                  <div className="py-8 text-center text-sm text-muted">
                    Checking your Cloud Sync session...
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Optional Google Sign-In on Web Browsers */}
                    {isGoogleSignedIn ? (
                      <div className="theme-control bg-surface border border-edge px-3.5 py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs text-muted">Signed in with Google</p>
                          <p className="text-sm font-medium text-ink truncate">
                            {firebaseUser?.email || firebaseUser?.displayName}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            playCue('tap');
                            void signOutGoogleCloud();
                          }}
                          className="min-h-[36px] px-2.5 theme-control bg-subtle text-xs font-medium text-muted hover:text-ink inline-flex items-center gap-1 shrink-0"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          <span>Switch</span>
                        </button>
                      </div>
                    ) : (
                      !isStandaloneNative && (
                        <div className="space-y-3">
                          <button
                            type="button"
                            disabled={googleSigningIn}
                            onClick={() => void handleGoogleSignIn()}
                            className="w-full min-h-[44px] px-4 theme-control bg-surface border border-edge text-ink text-sm font-semibold flex items-center justify-center gap-2.5 hover:bg-subtle active:scale-[0.98] disabled:opacity-60 transition-all"
                          >
                            <span className="w-5 h-5 rounded-full bg-white border border-edge text-[#1B221F] font-bold text-xs flex items-center justify-center shrink-0">
                              G
                            </span>
                            <span>
                              {googleSigningIn ? 'Signing in...' : 'Continue with Google (optional)'}
                            </span>
                          </button>
                          <div className="flex items-center gap-3 text-xs text-muted">
                            <span className="h-px flex-1 bg-edge" />
                            <span>or enter with passcode</span>
                            <span className="h-px flex-1 bg-edge" />
                          </div>
                        </div>
                      )
                    )}

                    <form onSubmit={handleCloudSubmit} className="space-y-4">

                    {/* Join vs Create Household Toggle */}
                    <div className="grid grid-cols-2 gap-1.5 p-1 theme-control bg-subtle border border-edge">
                      <button
                        type="button"
                        onClick={() => {
                          playCue('tap');
                          setCloudAction('join');
                        }}
                        className={`min-h-[38px] theme-control text-xs font-semibold transition-colors ${
                          cloudAction === 'join'
                            ? 'bg-surface text-ink border border-edge'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        Join Household
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          playCue('tap');
                          setCloudAction('create');
                        }}
                        className={`min-h-[38px] theme-control text-xs font-semibold transition-colors ${
                          cloudAction === 'create'
                            ? 'bg-surface text-ink border border-edge'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        Create Household
                      </button>
                    </div>

                    {cloudAction === 'create' && (
                      <div>
                        <label
                          htmlFor="cloud-household-name"
                          className="block text-sm font-medium text-ink mb-1.5"
                        >
                          Household Name
                        </label>
                        <input
                          id="cloud-household-name"
                          type="text"
                          value={householdName}
                          onChange={(e) => setHouseholdName(e.target.value)}
                          maxLength={48}
                          placeholder="e.g., The Keeling Home"
                          className="w-full min-h-[44px] px-3.5 py-2.5 theme-control bg-canvas border border-edge text-ink placeholder:text-muted/65 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-colors"
                        />
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="cloud-member-name"
                        className="block text-sm font-medium text-ink mb-1.5"
                      >
                        Your Name
                      </label>
                      <input
                        id="cloud-member-name"
                        type="text"
                        required
                        autoComplete="name"
                        value={memberName}
                        onChange={(e) => setMemberName(e.target.value)}
                        maxLength={32}
                        placeholder="e.g., Mom, Dad, Sam"
                        className="w-full min-h-[44px] px-3.5 py-2.5 theme-control bg-canvas border border-edge text-ink placeholder:text-muted/65 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-colors"
                      />
                    </div>

                    <div>
                      <span className="block text-sm font-medium text-ink mb-2">Avatar Color</span>
                      <div className="flex items-center gap-2.5">
                        {TONE_OPTIONS.map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => {
                              setTone(t);
                              playCue('tap');
                            }}
                            aria-label={AVATAR_STYLES[t].label}
                            className={`w-9 h-9 rounded-full ${AVATAR_STYLES[t].bg} flex items-center justify-center transition-transform ${
                              tone === t
                                ? 'ring-2 ring-offset-2 ring-offset-canvas ring-ink scale-105'
                                : 'opacity-80 hover:opacity-100'
                            }`}
                          >
                            {tone === t && <span className="w-2 h-2 rounded-full bg-white" />}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="cloud-passcode"
                        className="block text-sm font-medium text-ink mb-1.5"
                      >
                        {cloudAction === 'create'
                          ? 'Create Shared Household Passcode'
                          : 'Shared Household Passcode'}
                      </label>
                      <div className="relative">
                        <input
                          id="cloud-passcode"
                          type={showPasscode ? 'text' : 'password'}
                          required
                          autoComplete={
                            cloudAction === 'create' ? 'new-password' : 'current-password'
                          }
                          value={passcode}
                          onChange={(e) => setPasscode(e.target.value)}
                          maxLength={64}
                          placeholder={
                            cloudAction === 'create'
                              ? 'Choose a unique family passcode'
                              : 'Enter your family passcode'
                          }
                          className="w-full min-h-[44px] pl-3.5 pr-12 py-2.5 theme-control bg-canvas border border-edge text-ink placeholder:text-muted/65 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setShowPasscode((prev) => !prev);
                            playCue('tap');
                          }}
                          aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                          className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-muted hover:text-ink theme-control"
                        >
                          {showPasscode ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {cloudAction === 'create' && (
                      <div>
                        <label
                          htmlFor="cloud-confirm-passcode"
                          className="block text-sm font-medium text-ink mb-1.5"
                        >
                          Confirm Passcode
                        </label>
                        <input
                          id="cloud-confirm-passcode"
                          type={showPasscode ? 'text' : 'password'}
                          required
                          autoComplete="new-password"
                          value={confirmPasscode}
                          onChange={(e) => setConfirmPasscode(e.target.value)}
                          maxLength={64}
                          placeholder="Re-enter household passcode"
                          className="w-full min-h-[44px] px-3.5 py-2.5 theme-control bg-canvas border border-edge text-ink placeholder:text-muted/65 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-colors"
                        />
                      </div>
                    )}

                    {error && (
                      <div
                        role="alert"
                        className="theme-control bg-warn-soft border border-warn-edge px-3.5 py-2.5 text-sm text-warn-ink"
                      >
                        {error}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full min-h-[48px] mt-2 theme-control bg-accent text-on-accent text-sm font-semibold flex items-center justify-center gap-2 hover:bg-accent-hover active:scale-[0.98] disabled:opacity-60 transition-all"
                    >
                      <Lock className="w-4 h-4" />
                      <span>
                        {submitting
                          ? 'Connecting...'
                          : cloudAction === 'create'
                            ? 'Create Household & Enter'
                            : 'Join Household'}
                      </span>
                    </button>
                  </form>
                  </div>
                )}
              </div>
            ) : !homeServerStatus ? (
              /* ================= HOME SERVER NOT REACHABLE ================= */
              <div className="space-y-4">
                <div>
                  <p className="text-xs font-medium text-accent-ink">Optional Home Server (LAN)</p>
                  <h2 className="mt-1.5 font-display text-2xl font-semibold text-ink">
                    Connect to a Home Server
                  </h2>
                  <p className="mt-2 text-sm text-muted leading-relaxed">
                    {homeServerLoading
                      ? 'Checking for a Howl Home Server...'
                      : homeServerError ||
                        'Enter your Windows 11 PC Home Wi-Fi address below, or switch back to Cloud Sync to use Howl without a PC.'}
                  </p>
                </div>

                <ServerConnector defaultExpanded onServerChanged={onServerChanged} />

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={onServerChanged}
                    className="min-h-[44px] px-4 theme-control bg-subtle text-ink text-sm font-medium inline-flex items-center gap-2 hover:bg-edge"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Retry Server</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeConnectionMode('cloud')}
                    className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-medium inline-flex items-center gap-2"
                  >
                    <Cloud className="w-4 h-4" />
                    <span>Use Cloud Sync Instead</span>
                  </button>
                </div>
              </div>
            ) : (
              /* ================= HOME SERVER UNLOCK FLOW ================= */
              <div>
                <div className="mb-6">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-xs font-medium text-accent-ink">
                      {isHomeSetup ? 'First-time home setup' : homeServerStatus.householdName}
                    </p>
                    <GalacticGlyphs
                      text={isHomeSetup ? 'INIT UNIT' : 'AUTH COMLINK'}
                      size="sm"
                    />
                  </div>
                  <h2 className="mt-1.5 font-display text-2xl sm:text-3xl font-semibold text-ink text-balance">
                    {isHomeSetup ? copy.setupTitle : copy.unlockTitle}
                  </h2>
                  <p className="mt-2 text-sm text-muted leading-relaxed">
                    {isHomeSetup
                      ? 'Set one shared passcode for your local Home Server. Family devices on home Wi-Fi will use this passcode.'
                      : 'Enter your family’s shared household passcode and choose how your name appears in chats.'}
                  </p>
                </div>

                <form onSubmit={handleHomeSubmit} className="space-y-4">
                  {isHomeSetup && (
                    <div>
                      <label
                        htmlFor="household-name"
                        className="block text-sm font-medium text-ink mb-1.5"
                      >
                        Household Name
                      </label>
                      <input
                        id="household-name"
                        type="text"
                        value={householdName}
                        onChange={(e) => setHouseholdName(e.target.value)}
                        maxLength={48}
                        placeholder="e.g., The Keeling Home"
                        className="w-full min-h-[44px] px-3.5 py-2.5 theme-control bg-canvas border border-edge text-ink placeholder:text-muted/65 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-colors"
                      />
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="member-name"
                      className="block text-sm font-medium text-ink mb-1.5"
                    >
                      Your Name
                    </label>
                    <input
                      id="member-name"
                      type="text"
                      required
                      autoComplete="name"
                      value={memberName}
                      onChange={(e) => setMemberName(e.target.value)}
                      maxLength={32}
                      placeholder="e.g., Mom, Dad, Sam"
                      className="w-full min-h-[44px] px-3.5 py-2.5 theme-control bg-canvas border border-edge text-ink placeholder:text-muted/65 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-colors"
                    />
                    {!isHomeSetup && (homeServerStatus.existingMemberNames?.length ?? 0) > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-xs text-muted mr-1">Family members:</span>
                        {(homeServerStatus.existingMemberNames || []).map((name) => (
                          <button
                            key={name}
                            type="button"
                            onClick={() => {
                              setMemberName(name);
                              playCue('tap');
                            }}
                            className={`px-2.5 py-1 theme-control text-xs font-medium transition-colors ${
                              memberName.toLowerCase() === name.toLowerCase()
                                ? 'bg-accent text-on-accent'
                                : 'bg-subtle text-ink hover:border-edge border border-transparent'
                            }`}
                          >
                            {name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <span className="block text-sm font-medium text-ink mb-2">Avatar Color</span>
                    <div className="flex items-center gap-2.5">
                      {TONE_OPTIONS.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => {
                            setTone(t);
                            playCue('tap');
                          }}
                          aria-label={AVATAR_STYLES[t].label}
                          className={`w-9 h-9 rounded-full ${AVATAR_STYLES[t].bg} flex items-center justify-center transition-transform ${
                            tone === t
                              ? 'ring-2 ring-offset-2 ring-offset-canvas ring-ink scale-105'
                              : 'opacity-80 hover:opacity-100'
                          }`}
                        >
                          {tone === t && <span className="w-2 h-2 rounded-full bg-white" />}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="household-passcode"
                      className="block text-sm font-medium text-ink mb-1.5"
                    >
                      {isHomeSetup ? 'Shared Household Passcode' : 'Household Passcode'}
                    </label>
                    <div className="relative">
                      <input
                        id="household-passcode"
                        type={showPasscode ? 'text' : 'password'}
                        required
                        autoComplete={isHomeSetup ? 'new-password' : 'current-password'}
                        value={passcode}
                        onChange={(e) => setPasscode(e.target.value)}
                        maxLength={64}
                        placeholder={isHomeSetup ? 'At least 4 characters' : 'Enter family passcode'}
                        className="w-full min-h-[44px] pl-3.5 pr-12 py-2.5 theme-control bg-canvas border border-edge text-ink placeholder:text-muted/65 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-colors"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setShowPasscode((prev) => !prev);
                          playCue('tap');
                        }}
                        aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                        className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-muted hover:text-ink theme-control"
                      >
                        {showPasscode ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {isHomeSetup && (
                    <div>
                      <label
                        htmlFor="confirm-passcode"
                        className="block text-sm font-medium text-ink mb-1.5"
                      >
                        Confirm Passcode
                      </label>
                      <input
                        id="confirm-passcode"
                        type={showPasscode ? 'text' : 'password'}
                        required
                        autoComplete="new-password"
                        value={confirmPasscode}
                        onChange={(e) => setConfirmPasscode(e.target.value)}
                        maxLength={64}
                        placeholder="Re-enter household passcode"
                        className="w-full min-h-[44px] px-3.5 py-2.5 theme-control bg-canvas border border-edge text-ink placeholder:text-muted/65 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-colors"
                      />
                    </div>
                  )}

                  {error && (
                    <div
                      role="alert"
                      className="theme-control bg-warn-soft border border-warn-edge px-3.5 py-2.5 text-sm text-warn-ink"
                    >
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full min-h-[48px] mt-2 theme-control bg-accent text-on-accent text-sm font-semibold flex items-center justify-center gap-2 hover:bg-accent-hover active:scale-[0.98] disabled:opacity-60 transition-all"
                  >
                    <Lock className="w-4 h-4" />
                    <span>
                      {submitting
                        ? 'Verifying...'
                        : isHomeSetup
                          ? copy.setupButton
                          : copy.unlockButton}
                    </span>
                  </button>
                </form>

                <div className="mt-4 pt-4 border-t border-edge">
                  <ServerConnector
                    onServerChanged={onServerChanged}
                    defaultExpanded={isNativeAndroid}
                    compact
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
