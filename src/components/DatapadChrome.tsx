import React, {useEffect, useState} from 'react';
import {MonitorPlay, Moon, Sparkles, Sun, Volume2, VolumeX} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import type {ThemePreset} from '../hooks/useTheme';
import {HowlWolfIcon} from './HowlWolfIcon';

/**
 * Howl's brand mark: clean bold line-art howling wolf across all themes
 * with zero faction crests or clutter.
 */
export const HowlBrandBadge: React.FC<{
  size?: 'sm' | 'md' | 'lg';
}> = ({size = 'md'}) => {
  const boxSize =
    size === 'sm' ? 'w-8 h-8' : size === 'lg' ? 'w-11 h-11' : 'w-9 h-9';
  const wolfSize =
    size === 'sm' ? 'w-6 h-6' : size === 'lg' ? 'w-8 h-8' : 'w-7 h-7';

  return (
    <div
      className={`${boxSize} theme-control bg-accent text-on-accent flex items-center justify-center shadow-xs shrink-0`}
    >
      <HowlWolfIcon className={wolfSize} />
    </div>
  );
};

export const GalacticGlyphs: React.FC<{
  text: string;
  size?: 'xs' | 'sm' | 'md';
  maxChars?: number;
  onDarkSurface?: boolean;
  className?: string;
}> = ({text, size = 'sm', maxChars = 14, onDarkSurface = false, className = ''}) => {
  const {preset, datapadGlyphs, datapadAurebeshColor} = useTheme();
  if (preset !== 'datapad' || !datapadGlyphs) return null;

  const cleaned = text
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, '')
    .trim()
    .slice(0, maxChars);

  if (!cleaned) return null;

  const sizeClass =
    size === 'xs'
      ? 'text-[8px]'
      : size === 'md'
        ? 'text-[11px]'
        : 'text-[9.5px]';

  // Ensure amber Aurebesh glows cleanly on photographic dark scrims even when Light mode is active
  const darkSurfaceOverride =
    onDarkSurface && datapadAurebeshColor === 'amber'
      ? {color: '#F5A623', textShadow: '0 0 10px rgba(245, 166, 35, 0.55)'}
      : onDarkSurface
        ? {color: 'var(--color-accent-text)'}
        : undefined;

  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center select-none shrink-0 whitespace-nowrap ${className}`}
    >
      <span className={`aurebesh-script ${sizeClass}`} style={darkSurfaceOverride}>
        {cleaned}
      </span>
    </span>
  );
};

export interface DatapadCopy {
  chats: string;
  rooms: string;
  gallery: string;
  home: string;
  camera: string;
  takePhoto: string;
  send: string;
  sendFile: string;
  timer: string;
  familyGroup: string;
  householdRooms: string;
  directMessages: string;
  galleryTitle: string;
  homeTitle: string;
  unlockTitle: string;
  setupTitle: string;
  unlockButton: string;
  setupButton: string;
  details: string;
  newRoom: string;
}

export function getDatapadCopy(preset: ThemePreset): DatapadCopy {
  if (preset === 'datapad') {
    return {
      chats: 'Comlink',
      rooms: 'Channels',
      gallery: 'Imagecaster',
      home: 'Databank',
      camera: 'Holocam',
      takePhoto: 'Open Holocam',
      send: 'Transmit',
      sendFile: 'Transmit File',
      timer: 'Purge Timer',
      familyGroup: 'Primary Comlink',
      householdRooms: 'Subspace Channels',
      directMessages: 'Direct Links',
      galleryTitle: 'Imagecaster Archive',
      homeTitle: 'Databank, Install & Storage',
      unlockTitle: 'Authenticate Comlink Access',
      setupTitle: 'Initialize Household Passcode',
      unlockButton: 'Unlock Datapad',
      setupButton: 'Initialize Datapad',
      details: 'Specs',
      newRoom: 'New Channel',
    };
  }
  return {
    chats: 'Chats',
    rooms: 'Rooms',
    gallery: 'Gallery',
    home: 'Home',
    camera: 'Camera',
    takePhoto: 'Take Photo',
    send: 'Send',
    sendFile: 'Send File',
    timer: 'Self-Destruct Timer',
    familyGroup: 'Family Group',
    householdRooms: 'Household Rooms',
    directMessages: 'Direct Messages',
    galleryTitle: 'Family Photo Gallery',
    homeTitle: 'Home Network, Install & Vault',
    unlockTitle: 'Unlock your home messenger',
    setupTitle: 'Create your household passcode',
    unlockButton: 'Unlock Howl',
    setupButton: 'Save Passcode & Enter Howl',
    details: 'Details',
    newRoom: 'New Room',
  };
}

interface DatapadBezelBarProps {
  wsConnected: boolean;
  authenticated: boolean;
  householdName: string;
}

export const DatapadBezelBar: React.FC<DatapadBezelBarProps> = ({
  wsConnected,
  authenticated,
  householdName,
}) => {
  const {
    preset,
    mode,
    datapadGlyphs,
    datapadScanlines,
    datapadSound,
    toggleMode,
    setDatapadGlyphs,
    setDatapadScanlines,
    setDatapadSound,
    playCue,
  } = useTheme();
  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', hour12: false}),
  );

  useEffect(() => {
    if (preset !== 'datapad') return;
    const tick = () =>
      setClock(
        new Date().toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', hour12: false}),
      );
    tick();
    const id = window.setInterval(tick, 15000);
    return () => window.clearInterval(id);
  }, [preset]);

  if (preset !== 'datapad') return null;

  const signalActive = !authenticated || wsConnected;

  return (
    <div className="shrink-0 h-9 px-2.5 sm:px-3.5 bg-bezel border-b border-bezel-edge flex items-center justify-between gap-2 text-[11px] select-none">
      {/* Left: Howling Wolf + Brand + Optional Amber Aurebesh (no faction name or crest) */}
      <div className="flex items-center gap-2 min-w-0">
        <HowlWolfIcon className="w-5 h-5 text-ink shrink-0" />
        <span className="font-display text-xs font-semibold tracking-wider text-ink whitespace-nowrap">
          HOWL
        </span>
        <GalacticGlyphs text="HOWL" size="sm" className="hidden sm:inline-flex" />
        <span className="hidden md:inline text-muted truncate">· {householdName}</span>
      </div>

      {/* Right: Real Home-Wi-Fi Signal Bars, Live Local Clock, Hardware Quick Toggles */}
      <div className="flex items-center gap-2 sm:gap-3 shrink-0">
        {/* Real Home LAN WebSocket Signal Bars */}
        <div
          title={signalActive ? 'Home LAN link active' : 'Reconnecting to home network'}
          className="flex items-end gap-[2px] h-3"
        >
          <span
            className={`w-[3px] h-1.5 rounded-[1px] ${signalActive ? 'bg-accent' : 'bg-warn'}`}
          />
          <span
            className={`w-[3px] h-2.5 rounded-[1px] ${signalActive ? 'bg-accent' : 'bg-edge'}`}
          />
          <span
            className={`w-[3px] h-3 rounded-[1px] ${signalActive ? 'bg-accent' : 'bg-edge'}`}
          />
        </div>

        <span className="font-mono-tabular text-muted text-[11px]">{clock}</span>

        <div className="flex items-center gap-1 border-l border-bezel-edge pl-2">
          <button
            type="button"
            onClick={() => {
              setDatapadGlyphs(!datapadGlyphs);
              playCue('tap');
            }}
            aria-label={datapadGlyphs ? 'Hide Aurebesh script' : 'Show Aurebesh script'}
            title={datapadGlyphs ? 'Aurebesh on (click to remove)' : 'Aurebesh hidden'}
            className={`w-7 h-7 rounded flex items-center justify-center transition-colors ${
              datapadGlyphs ? 'text-accent-ink bg-accent-soft' : 'text-muted hover:text-ink'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !datapadSound;
              setDatapadSound(next);
              if (next) playCue('tap', true);
            }}
            aria-label={datapadSound ? 'Mute datapad sounds' : 'Enable datapad sounds'}
            title={datapadSound ? 'Datapad audio on' : 'Datapad audio muted'}
            className={`w-7 h-7 rounded flex items-center justify-center transition-colors ${
              datapadSound ? 'text-accent-ink bg-accent-soft' : 'text-muted hover:text-ink'
            }`}
          >
            {datapadSound ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => {
              setDatapadScanlines(!datapadScanlines);
              playCue('tap');
            }}
            aria-label={datapadScanlines ? 'Disable CRT scanlines' : 'Enable CRT scanlines'}
            title={datapadScanlines ? 'CRT scanlines on' : 'CRT scanlines off'}
            className={`w-7 h-7 rounded flex items-center justify-center transition-colors ${
              datapadScanlines ? 'text-accent-ink bg-accent-soft' : 'text-muted hover:text-ink'
            }`}
          >
            <MonitorPlay className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              toggleMode();
              playCue('tap');
            }}
            aria-label={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            title={mode === 'dark' ? 'Light mode' : 'Dark mode'}
            className="w-7 h-7 rounded flex items-center justify-center text-muted hover:text-ink transition-colors"
          >
            {mode === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
};
