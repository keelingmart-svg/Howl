import React, {createContext, useCallback, useContext, useEffect, useMemo, useState} from 'react';
import {playDatapadCue} from '../lib/datapadAudio';
import type {DatapadCue} from '../lib/datapadAudio';

export type ThemePreset =
  | 'midnight-forest'
  | 'nordic-frost'
  | 'warm-hearth'
  | 'obsidian-oled'
  | 'sunset-orchard'
  | 'datapad';
export type ColorMode = 'system' | 'dark' | 'light';
export type ResolvedColorMode = 'dark' | 'light';
export type DatapadFaction = 'rebel' | 'imperial' | 'mandalorian' | 'jedi';
export type AurebeshColorMode = 'amber' | 'faction';

interface ThemeContextValue {
  preset: ThemePreset;
  mode: ColorMode;
  resolvedMode: ResolvedColorMode;
  datapadFaction: DatapadFaction;
  datapadGlyphs: boolean;
  datapadAurebeshColor: AurebeshColorMode;
  datapadScanlines: boolean;
  datapadSound: boolean;
  setPreset: (next: ThemePreset) => void;
  setMode: (next: ColorMode) => void;
  toggleMode: () => void;
  setDatapadFaction: (next: DatapadFaction) => void;
  setDatapadGlyphs: (next: boolean) => void;
  setDatapadAurebeshColor: (next: AurebeshColorMode) => void;
  setDatapadScanlines: (next: boolean) => void;
  setDatapadSound: (next: boolean) => void;
  playCue: (cue: DatapadCue, force?: boolean) => void;
}

const PRESET_KEY = 'howl_theme_preset';
const MODE_KEY = 'howl_color_mode';
const FACTION_KEY = 'howl_datapad_faction';
const GLYPHS_KEY = 'howl_datapad_glyphs';
const AUREBESH_COLOR_KEY = 'howl_datapad_aurebesh_color';
const SCANLINES_KEY = 'howl_datapad_scanlines';
const SOUND_KEY = 'howl_datapad_sound';

const VALID_PRESETS: readonly ThemePreset[] = [
  'midnight-forest',
  'nordic-frost',
  'warm-hearth',
  'obsidian-oled',
  'sunset-orchard',
  'datapad',
];
const VALID_MODES: readonly ColorMode[] = ['system', 'dark', 'light'];
const VALID_FACTIONS: readonly DatapadFaction[] = ['rebel', 'imperial', 'mandalorian', 'jedi'];

const THEME_COLORS: Record<string, string> = {
  'midnight-forest:dark': '#0E1311',
  'midnight-forest:light': '#FAF8F5',
  'nordic-frost:dark': '#0B1218',
  'nordic-frost:light': '#F4F7FA',
  'warm-hearth:dark': '#14100E',
  'warm-hearth:light': '#FAF6F1',
  'obsidian-oled:dark': '#000000',
  'obsidian-oled:light': '#F7F8FA',
  'sunset-orchard:dark': '#141016',
  'sunset-orchard:light': '#FBF6F3',
  'datapad:rebel:dark': '#0B0F13',
  'datapad:rebel:light': '#EDF2F5',
  'datapad:imperial:dark': '#090B0E',
  'datapad:imperial:light': '#EFF2F5',
  'datapad:mandalorian:dark': '#0D1110',
  'datapad:mandalorian:light': '#EFEFEA',
  'datapad:jedi:dark': '#0A0F15',
  'datapad:jedi:light': '#EDF3F7',
};

function readString<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = localStorage.getItem(key) as T | null;
    if (val && allowed.includes(val)) return val;
  } catch {
    // ignore
  }
  return fallback;
}

function readBool(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = localStorage.getItem(key);
    if (val === 'true') return true;
    if (val === 'false') return false;
  } catch {
    // ignore
  }
  return fallback;
}

function getSystemColorMode(): ResolvedColorMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{children: React.ReactNode}> = ({children}) => {
  const [preset, setPresetState] = useState<ThemePreset>(() =>
    readString(PRESET_KEY, VALID_PRESETS, 'midnight-forest'),
  );
  const [mode, setModeState] = useState<ColorMode>(() =>
    readString(MODE_KEY, VALID_MODES, 'system'),
  );
  const [systemMode, setSystemMode] = useState<ResolvedColorMode>(() => getSystemColorMode());
  const [datapadFaction, setFactionState] = useState<DatapadFaction>(() =>
    readString(FACTION_KEY, VALID_FACTIONS, 'rebel'),
  );
  const [datapadGlyphs, setGlyphsState] = useState<boolean>(() => readBool(GLYPHS_KEY, true));
  const [datapadAurebeshColor, setAurebeshColorState] = useState<AurebeshColorMode>(() =>
    readString(AUREBESH_COLOR_KEY, ['amber', 'faction'] as const, 'amber'),
  );
  const [datapadScanlines, setScanlinesState] = useState<boolean>(() =>
    readBool(SCANLINES_KEY, true),
  );
  const [datapadSound, setSoundState] = useState<boolean>(() => readBool(SOUND_KEY, true));

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => setSystemMode(mq.matches ? 'dark' : 'light');
    handleChange();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handleChange);
      return () => mq.removeEventListener('change', handleChange);
    }
    mq.addListener(handleChange);
    return () => mq.removeListener(handleChange);
  }, []);

  const resolvedMode: ResolvedColorMode = mode === 'system' ? systemMode : mode;

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = preset;
    root.dataset.faction = datapadFaction;
    root.dataset.scanlines = datapadScanlines ? 'true' : 'false';
    root.dataset.aurebeshColor = datapadAurebeshColor;
    root.classList.toggle('dark', resolvedMode === 'dark');

    const colorKey =
      preset === 'datapad'
        ? `datapad:${datapadFaction}:${resolvedMode}`
        : `${preset}:${resolvedMode}`;
    const metaTag = document.querySelector('meta[name="theme-color"]');
    if (metaTag) {
      metaTag.setAttribute('content', THEME_COLORS[colorKey] || '#0E1311');
    }

    try {
      localStorage.setItem(PRESET_KEY, preset);
      localStorage.setItem(MODE_KEY, mode);
      localStorage.setItem(FACTION_KEY, datapadFaction);
      localStorage.setItem(GLYPHS_KEY, String(datapadGlyphs));
      localStorage.setItem(AUREBESH_COLOR_KEY, datapadAurebeshColor);
      localStorage.setItem(SCANLINES_KEY, String(datapadScanlines));
      localStorage.setItem(SOUND_KEY, String(datapadSound));
    } catch {
      // ignore storage errors
    }
  }, [
    preset,
    mode,
    resolvedMode,
    datapadFaction,
    datapadGlyphs,
    datapadAurebeshColor,
    datapadScanlines,
    datapadSound,
  ]);

  const setPreset = useCallback((next: ThemePreset) => {
    setPresetState(next);
  }, []);

  const setMode = useCallback((next: ColorMode) => {
    setModeState(next);
  }, []);

  const toggleMode = useCallback(() => {
    setModeState((prev) => {
      const current = prev === 'system' ? getSystemColorMode() : prev;
      return current === 'dark' ? 'light' : 'dark';
    });
  }, []);

  const setDatapadFaction = useCallback((next: DatapadFaction) => {
    setFactionState(next);
  }, []);

  const setDatapadGlyphs = useCallback((next: boolean) => {
    setGlyphsState(next);
  }, []);

  const setDatapadAurebeshColor = useCallback((next: AurebeshColorMode) => {
    setAurebeshColorState(next);
  }, []);

  const setDatapadScanlines = useCallback((next: boolean) => {
    setScanlinesState(next);
  }, []);

  const setDatapadSound = useCallback((next: boolean) => {
    setSoundState(next);
  }, []);

  const playCue = useCallback(
    (cue: DatapadCue, force = false) => {
      if (force || (preset === 'datapad' && datapadSound)) {
        playDatapadCue(cue);
      }
    },
    [preset, datapadSound],
  );

  const value = useMemo(
    () => ({
      preset,
      mode,
      resolvedMode,
      datapadFaction,
      datapadGlyphs,
      datapadAurebeshColor,
      datapadScanlines,
      datapadSound,
      setPreset,
      setMode,
      toggleMode,
      setDatapadFaction,
      setDatapadGlyphs,
      setDatapadAurebeshColor,
      setDatapadScanlines,
      setDatapadSound,
      playCue,
    }),
    [
      preset,
      mode,
      resolvedMode,
      datapadFaction,
      datapadGlyphs,
      datapadAurebeshColor,
      datapadScanlines,
      datapadSound,
      setPreset,
      setMode,
      toggleMode,
      setDatapadFaction,
      setDatapadGlyphs,
      setDatapadAurebeshColor,
      setDatapadScanlines,
      setDatapadSound,
      playCue,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return ctx;
}
