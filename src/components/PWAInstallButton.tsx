import React, {useState} from 'react';
import {Download, ExternalLink, Monitor, QrCode, Smartphone, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {useTheme} from '../hooks/useTheme';
import type {NetworkInfo} from '../shared/types';
import {GalacticGlyphs} from './DatapadChrome';
import {InstallQRCode} from './InstallQRCode';

interface PWAInstallButtonProps {
  network?: NetworkInfo | null;
  variant?: 'primary' | 'subtle' | 'compact';
  showGuideWhenPromptUnavailable?: boolean;
  fullWidth?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  network = null,
  variant = 'subtle',
  showGuideWhenPromptUnavailable = true,
  fullWidth = false,
}) => {
  const {
    isInstallable,
    isInstalled,
    isInIframe,
    currentOrigin,
    platform,
    isIOS,
    isWindows,
    isAndroid,
    install,
  } = usePWAInstall();
  const {playCue} = useTheme();
  const [showGuide, setShowGuide] = useState(false);
  const [guideTab, setGuideTab] = useState<'android' | 'windows' | 'ios'>(() =>
    platform === 'ios' ? 'ios' : 'android',
  );

  // Automatically suppress once running as an installed standalone PWA
  if (isInstalled) {
    return null;
  }

  if (!isInstallable && !isIOS && !showGuideWhenPromptUnavailable) {
    return null;
  }

  const label =
    variant === 'compact'
      ? 'Install'
      : isAndroid
        ? 'Install on Android'
        : isIOS
          ? 'Install on iPhone'
          : isWindows
            ? 'Install App'
            : 'Install on Android';

  const Icon =
    variant === 'compact'
      ? QrCode
      : isAndroid
        ? Smartphone
        : isWindows && isInstallable && !isInIframe
          ? Monitor
          : isInIframe
            ? QrCode
            : Download;

  const widthClass = fullWidth ? 'w-full' : '';
  const buttonClass =
    variant === 'primary'
      ? `${widthClass} inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover active:scale-[0.98] transition-all whitespace-nowrap shrink-0`
      : variant === 'compact'
        ? `${widthClass} inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 theme-control border border-edge bg-surface text-ink text-xs font-medium hover:bg-subtle active:scale-[0.98] transition-all whitespace-nowrap shrink-0`
        : `${widthClass} inline-flex items-center justify-center gap-2 min-h-[44px] px-3.5 py-2 theme-control border border-edge bg-surface text-ink text-sm font-medium hover:bg-subtle active:scale-[0.98] transition-all whitespace-nowrap shrink-0`;

  const handleClick = async () => {
    playCue('tap');
    // Outside an iframe with native Chrome/Edge install prompt ready, trigger 1-tap install immediately
    if (isInstallable && !isInIframe) {
      const accepted = await install();
      if (accepted) return;
    }
    setGuideTab(platform === 'ios' ? 'ios' : platform === 'windows' ? 'windows' : 'android');
    setShowGuide(true);
  };

  return (
    <>
      <button type="button" onClick={handleClick} className={buttonClass}>
        <Icon className="w-4 h-4 shrink-0" />
        <span>{label}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="howl-install-sheet-title"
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
                    id="howl-install-sheet-title"
                    className="font-display text-xl font-semibold text-ink text-balance"
                  >
                    Install Howl on Android & Devices
                  </h3>
                  <GalacticGlyphs text="INSTALL" size="sm" />
                </div>
                <p className="mt-1 text-xs sm:text-sm text-muted">
                  Scan with your Android camera or open in a standalone browser tab to add Howl to
                  your home screen.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install dialog"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-1 flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-ink transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-5">
              {/* Native 1-tap install CTA when available outside iframe */}
              {isInstallable && !isInIframe && (
                <div className="theme-control bg-accent-soft border border-edge p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-ink">
                      Ready to install on this device
                    </p>
                    <p className="text-xs text-muted mt-0.5">
                      Launch Howl as its own standalone app with the wolf icon.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const accepted = await install();
                      if (accepted) setShowGuide(false);
                    }}
                    className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-sm font-semibold hover:bg-accent-hover inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>Install Now</span>
                  </button>
                </div>
              )}

              {/* Clear explanation when running inside AI Studio's preview iframe */}
              {isInIframe && (
                <div className="theme-control bg-subtle border border-edge p-4 space-y-3">
                  <p className="text-sm font-semibold text-ink">
                    Open in its own browser tab to install
                  </p>
                  <p className="text-xs text-muted leading-relaxed">
                    Browsers block app installation while viewing inside an embedded preview frame.
                    Open Howl in a standalone Chrome or Edge tab below—or scan the QR code with your
                    Android camera—then tap Install.
                  </p>
                  {currentOrigin && (
                    <a
                      href={currentOrigin}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => playCue('tap')}
                      className="min-h-[44px] px-4 py-2 theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                    >
                      <ExternalLink className="w-4 h-4 shrink-0" />
                      <span>Open Howl in Standalone Tab</span>
                    </a>
                  )}
                </div>
              )}

              {/* Live Offline Scannable QR Code + URL Resolver */}
              <InstallQRCode network={network} compact />

              {/* Platform Step-by-Step Tabs */}
              <div className="pt-3 border-t border-edge space-y-3">
                <div className="inline-flex items-center gap-1 p-1 theme-control bg-subtle">
                  <button
                    type="button"
                    onClick={() => {
                      setGuideTab('android');
                      playCue('tap');
                    }}
                    className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      guideTab === 'android'
                        ? 'bg-surface text-ink shadow-xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                    <span>Android</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGuideTab('windows');
                      playCue('tap');
                    }}
                    className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      guideTab === 'windows'
                        ? 'bg-surface text-ink shadow-xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Monitor className="w-3.5 h-3.5 shrink-0" />
                    <span>Windows 11</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGuideTab('ios');
                      playCue('tap');
                    }}
                    className={`min-h-[38px] px-3 theme-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      guideTab === 'ios'
                        ? 'bg-surface text-ink shadow-xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                    <span>iPhone / iPad</span>
                  </button>
                </div>

                {guideTab === 'android' && (
                  <ol className="space-y-2 text-xs sm:text-sm text-muted leading-relaxed list-decimal list-inside">
                    <li>
                      Scan the QR code above with your Android camera (or paste the link into{' '}
                      <strong className="text-ink">Google Chrome</strong>).
                    </li>
                    <li>
                      Tap <strong className="text-ink">Install on Android</strong> once it loads in
                      Chrome, or open Chrome’s <strong className="text-ink">⋮ menu</strong> and tap{' '}
                      <strong className="text-ink">Install app</strong> /{' '}
                      <strong className="text-ink">Add to Home screen</strong>.
                    </li>
                    <li>
                      Howl installs onto your home screen with its wolf icon, full-screen window,
                      and camera access.
                    </li>
                  </ol>
                )}

                {guideTab === 'windows' && (
                  <ol className="space-y-2 text-xs sm:text-sm text-muted leading-relaxed list-decimal list-inside">
                    <li>
                      Click <strong className="text-ink">Open Standalone Tab</strong> above in{' '}
                      <strong className="text-ink">Microsoft Edge</strong> or{' '}
                      <strong className="text-ink">Chrome</strong>.
                    </li>
                    <li>
                      Click the <strong className="text-ink">Install Howl</strong> icon in the
                      right end of the address bar to pin Howl to your Taskbar and Start Menu.
                    </li>
                    <li>
                      To self-host privately on home Wi-Fi with automatic Local HTTPS, download{' '}
                      <strong className="text-ink">Start-Howl-Windows11.ps1</strong> inside the{' '}
                      <strong className="text-ink">Home & Vault</strong> tab.
                    </li>
                  </ol>
                )}

                {guideTab === 'ios' && (
                  <ol className="space-y-2 text-xs sm:text-sm text-muted leading-relaxed list-decimal list-inside">
                    <li>
                      Scan the QR code above to open Howl in <strong className="text-ink">Safari</strong>.
                    </li>
                    <li>
                      Tap the <strong className="text-ink">Share</strong> button in Safari’s toolbar
                      and select <strong className="text-ink">Add to Home Screen</strong>.
                    </li>
                    <li>
                      Tap <strong className="text-ink">Add</strong> to place Howl on your home
                      screen.
                    </li>
                  </ol>
                )}
              </div>
            </div>

            {/* Pinned Footer */}
            <div className="px-5 sm:px-6 py-3.5 border-t border-edge bg-canvas/50 shrink-0">
              <button
                type="button"
                onClick={() => setShowGuide(false)}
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
