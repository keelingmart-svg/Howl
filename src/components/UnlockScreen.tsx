import React, {useEffect, useState} from 'react';
import {Eye, EyeOff, Lock, ShieldCheck, Wifi} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import {AVATAR_STYLES, api} from '../lib/api';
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
  status: AuthStatusResponse;
  onAuthenticated: (auth: AuthSuccessResponse) => void;
  onServerChanged?: () => void;
}

const TONE_OPTIONS: AvatarTone[] = ['pine', 'ochre', 'plum', 'slate', 'moss', 'berry'];
const IMG_MIDNIGHT_DARK = '/src/assets/images/howl_midnight_forest_1795945209378.jpg';
const IMG_MIDNIGHT_LIGHT = '/src/assets/images/howl_hearth_welcome_1795942882156.jpg';
const IMG_DATAPAD = '/src/assets/images/howl_datapad_desk_1795945210804.jpg';

export const UnlockScreen: React.FC<UnlockScreenProps> = ({
  status,
  onAuthenticated,
  onServerChanged,
}) => {
  const {preset, mode, playCue} = useTheme();
  const {isCloudOrigin, currentOrigin, isNativeAndroid} = usePWAInstall();
  const copy = getDatapadCopy(preset);
  const isSetup = status.setupRequired;
  const [householdName, setHouseholdName] = useState(status.householdName || 'Our Home');
  const [memberName, setMemberName] = useState('');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [tone, setTone] = useState<AvatarTone>('pine');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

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

  const handleSubmit = async (e: React.FormEvent) => {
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
    if (isSetup && passcode !== confirmPasscode) {
      playCue('alert');
      setError('Passcodes do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const result = isSetup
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
      onAuthenticated(result);
    } catch (err) {
      playCue('alert');
      setError(err instanceof Error ? err.message : 'Unable to unlock Howl.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-full bg-canvas datapad-chassis flex flex-col">
      <DatapadBezelBar
        wsConnected={true}
        authenticated={false}
        householdName={status.householdName}
      />

      <div className="relative flex-1 bg-canvas datapad-grid datapad-screen overflow-hidden flex flex-col lg:grid lg:grid-cols-12">
        <div className="datapad-crt-overlay" />

        {/* Left atmospheric panel */}
        <div className="relative lg:col-span-6 xl:col-span-7 min-h-[240px] lg:min-h-full overflow-hidden bg-[#0E1311]">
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
              <div className="lg:hidden">
                <PWAInstallButton
                  network={status.network}
                  variant="compact"
                  showGuideWhenPromptUnavailable
                />
              </div>
            </div>

            <div className="max-w-lg mt-10 lg:mt-0">
              <h1 className="font-display text-3xl sm:text-4xl lg:text-5xl font-semibold leading-tight text-balance">
                {preset === 'datapad'
                  ? 'Private family comlink, locked to your home network.'
                  : 'Your private family sanctuary, right on home Wi-Fi.'}
              </h1>
              <p className="mt-4 text-sm sm:text-base text-[#F3F6F4]/85 leading-relaxed">
                Send messages, camera snapshots, and files across Android phones and Windows 11 PCs
                inside your house—with zero cloud accounts and automatic local cleanup.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#F3F6F4]/80">
                <span className="inline-flex items-center gap-1.5">
                  <Wifi className="w-3.5 h-3.5" />
                  {status.network.lanOnlyMode ? 'Private Wi-Fi lock active' : 'Home network ready'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {status.network.httpsEnabled ? 'Local HTTPS active' : 'Local disk storage only'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">
                  {isCloudOrigin
                    ? currentOrigin.replace(/^https?:\/\//, '')
                    : status.network.localUrls[0]}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Right unlock / setup panel */}
        <div className="lg:col-span-6 xl:col-span-5 flex flex-col justify-center px-6 py-8 sm:px-12 lg:px-14 bg-canvas">
          <div
            className={`w-full max-w-md mx-auto ${
              preset === 'datapad'
                ? 'theme-card datapad-panel datapad-brackets bg-surface border border-edge p-6 sm:p-7'
                : ''
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2 mb-7">
              <CompactThemeBar />
              <div className="hidden lg:block">
                <PWAInstallButton
                  network={status.network}
                  variant="subtle"
                  showGuideWhenPromptUnavailable
                />
              </div>
            </div>

            <div className="mb-6">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-xs font-medium text-accent-ink">
                  {isSetup ? 'First-time home setup' : status.householdName}
                </p>
                <GalacticGlyphs
                  text={isSetup ? 'INIT UNIT' : 'AUTH COMLINK'}
                  size="sm"
                />
              </div>
              <h2 className="mt-1.5 font-display text-2xl sm:text-3xl font-semibold text-ink text-balance">
                {isSetup ? copy.setupTitle : copy.unlockTitle}
              </h2>
              <p className="mt-2 text-sm text-muted leading-relaxed">
                {isSetup
                  ? 'Set one shared passcode for your family devices. Everyone at home will use this same passcode to join Howl.'
                  : 'Enter your family’s shared household passcode and choose how your name appears in chats.'}
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {isSetup && (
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
                <label htmlFor="member-name" className="block text-sm font-medium text-ink mb-1.5">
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
                {!isSetup && status.existingMemberNames.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted mr-1">Family members:</span>
                    {status.existingMemberNames.map((name) => (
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
                  {isSetup ? 'Shared Household Passcode' : 'Household Passcode'}
                </label>
                <div className="relative">
                  <input
                    id="household-passcode"
                    type={showPasscode ? 'text' : 'password'}
                    required
                    autoComplete={isSetup ? 'new-password' : 'current-password'}
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    maxLength={64}
                    placeholder={isSetup ? 'At least 4 characters' : 'Enter family passcode'}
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
                    {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {isSetup && (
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
                  {submitting ? 'Verifying...' : isSetup ? copy.setupButton : copy.unlockButton}
                </span>
              </button>
            </form>

            <p className="mt-6 text-xs text-muted leading-relaxed">
              Your session stays in memory on this device while Howl is open, and all messages,
              photos, and files remain on your local home server.
            </p>

            {onServerChanged && (
              <div className="mt-4 pt-4 border-t border-edge">
                <ServerConnector
                  onServerChanged={onServerChanged}
                  defaultExpanded={isNativeAndroid}
                  compact
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
