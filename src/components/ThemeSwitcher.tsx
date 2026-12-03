import React from 'react';
import {
  Check,
  Cpu,
  Flame,
  Monitor,
  MonitorPlay,
  Moon,
  Palette,
  Snowflake,
  Sparkles,
  Sun,
  Sunrise,
  Trees,
  Volume2,
  Zap,
} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import type {ColorMode, DatapadFaction, ThemePreset} from '../hooks/useTheme';
import {GalacticGlyphs} from './DatapadChrome';

interface ThemeOptionMeta {
  id: ThemePreset;
  name: string;
  shortName: string;
  tagline: string;
  darkSwatches: [string, string, string];
  lightSwatches: [string, string, string];
}

const PRESET_OPTIONS: ThemeOptionMeta[] = [
  {
    id: 'midnight-forest',
    name: 'Midnight Forest',
    shortName: 'Forest',
    tagline: 'Deep charcoal and dark emerald with MTEurostyle typography.',
    darkSwatches: ['#0E1311', '#151D1A', '#267A5B'],
    lightSwatches: ['#FAF8F5', '#F2EFE9', '#2D5A47'],
  },
  {
    id: 'nordic-frost',
    name: 'Nordic Frost',
    shortName: 'Frost',
    tagline: 'Crisp glacial slate and arctic cyan built for clear readability.',
    darkSwatches: ['#0B1218', '#121D26', '#3697C4'],
    lightSwatches: ['#F4F7FA', '#E7EEF5', '#1D6E96'],
  },
  {
    id: 'warm-hearth',
    name: 'Warm Hearth',
    shortName: 'Hearth',
    tagline: 'Cozy sandstone, cedar shadows, and warm terracotta accents.',
    darkSwatches: ['#14100E', '#1D1714', '#D97245'],
    lightSwatches: ['#FAF6F1', '#F2EAE1', '#B8542C'],
  },
  {
    id: 'obsidian-oled',
    name: 'Obsidian OLED',
    shortName: 'OLED',
    tagline: 'True pitch-black OLED canvas with sharp electric indigo.',
    darkSwatches: ['#000000', '#0A0B0E', '#6778FF'],
    lightSwatches: ['#F7F8FA', '#ECEEF3', '#4353D8'],
  },
  {
    id: 'sunset-orchard',
    name: 'Sunset Orchard',
    shortName: 'Orchard',
    tagline: 'Plum twilight surfaces paired with warm rose-coral highlights.',
    darkSwatches: ['#141016', '#1D1720', '#DB6980'],
    lightSwatches: ['#FBF6F3', '#F3E9E6', '#B3455C'],
  },
  {
    id: 'datapad',
    name: 'Datapad',
    shortName: 'Datapad',
    tagline: 'Tactile hardware frame with optional Aurebesh, scanlines, and audio chirps.',
    darkSwatches: ['#0B0F13', '#1B526B', '#DF891E'],
    lightSwatches: ['#EDF2F5', '#1E5C78', '#B56812'],
  },
];

function renderPresetIcon(id: ThemePreset, className = 'w-4 h-4 text-accent-ink shrink-0') {
  switch (id) {
    case 'midnight-forest':
      return <Trees className={className} />;
    case 'nordic-frost':
      return <Snowflake className={className} />;
    case 'warm-hearth':
      return <Flame className={className} />;
    case 'obsidian-oled':
      return <Zap className={className} />;
    case 'sunset-orchard':
      return <Sunrise className={className} />;
    case 'datapad':
      return <Cpu className={className} />;
  }
}

interface CompactThemeBarProps {
  showLabels?: boolean;
}

export const CompactThemeBar: React.FC<CompactThemeBarProps> = ({showLabels = true}) => {
  const {
    preset,
    mode,
    resolvedMode,
    datapadGlyphs,
    setPreset,
    setMode,
    toggleMode,
    setDatapadGlyphs,
    playCue,
  } = useTheme();

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <label className="inline-flex items-center gap-1.5 min-h-[44px] px-2.5 theme-control bg-surface border border-edge text-xs font-medium text-ink">
        <Palette className="w-3.5 h-3.5 text-accent-ink shrink-0" />
        {showLabels && <span className="sr-only">Theme</span>}
        <select
          aria-label="Theme preset"
          value={preset}
          onChange={(e) => {
            const next = e.target.value as ThemePreset;
            setPreset(next);
            if (next === 'datapad') {
              playCue('tap', true);
            }
          }}
          className="bg-transparent text-xs font-medium text-ink focus:outline-none pr-1 cursor-pointer"
        >
          {PRESET_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id} className="bg-surface text-ink">
              {opt.name}
            </option>
          ))}
        </select>
      </label>

      <button
        type="button"
        onClick={() => {
          if (mode === 'system') {
            setMode(resolvedMode === 'dark' ? 'light' : 'dark');
          } else {
            toggleMode();
          }
          playCue('tap');
        }}
        aria-label={resolvedMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        title={
          mode === 'system'
            ? `Auto (${resolvedMode}) — tap to toggle`
            : resolvedMode === 'dark'
              ? 'Switch to light mode'
              : 'Switch to dark mode'
        }
        className="min-h-[44px] min-w-[44px] theme-control bg-surface border border-edge text-ink hover:bg-subtle flex items-center justify-center transition-colors shrink-0"
      >
        {resolvedMode === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
      </button>

      {preset === 'datapad' && (
        <button
          type="button"
          aria-pressed={datapadGlyphs}
          onClick={() => {
            setDatapadGlyphs(!datapadGlyphs);
            playCue('tap');
          }}
          className={`min-h-[44px] px-3 theme-control border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
            datapadGlyphs
              ? 'bg-accent-soft border-accent/40 text-accent-ink'
              : 'bg-surface border-edge text-muted hover:text-ink hover:bg-subtle'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span>Aurebesh: {datapadGlyphs ? 'On' : 'Off'}</span>
        </button>
      )}
    </div>
  );
};

interface PaletteOptionMeta {
  id: DatapadFaction;
  name: string;
  tagline: string;
  darkSwatches: [string, string, string];
  lightSwatches: [string, string, string];
}

const PALETTE_OPTIONS: PaletteOptionMeta[] = [
  {
    id: 'rebel',
    name: 'Rebel',
    tagline: 'Warm amber & telemetry teal on weathered gunmetal.',
    darkSwatches: ['#0B0F13', '#1B526B', '#DF891E'],
    lightSwatches: ['#EDF2F5', '#1E5C78', '#B56812'],
  },
  {
    id: 'imperial',
    name: 'Imperial',
    tagline: 'Obsidian command steel with crisp crimson alerts.',
    darkSwatches: ['#090B0E', '#2B3646', '#D13B3B'],
    lightSwatches: ['#EFF2F5', '#28313D', '#B82929'],
  },
  {
    id: 'mandalorian',
    name: 'Mandalorian',
    tagline: 'Beskar charcoal, armor sage, and warm forge brass.',
    darkSwatches: ['#0D1110', '#28574A', '#CC8F33'],
    lightSwatches: ['#EFEFEA', '#2A5448', '#9E6817'],
  },
  {
    id: 'jedi',
    name: 'Jedi',
    tagline: 'Holocron cyan & temple slate with soft gold accents.',
    darkSwatches: ['#0A0F15', '#1B5270', '#339EC2'],
    lightSwatches: ['#EDF3F7', '#1B5472', '#1A6E8C'],
  },
];

interface HardwareToggleProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
  action?: React.ReactNode;
}

const HardwareToggleCard: React.FC<HardwareToggleProps> = ({
  icon,
  title,
  description,
  checked,
  onToggle,
  action,
}) => (
  <div className="p-3.5 theme-control bg-canvas border border-edge flex flex-col justify-between gap-3">
    <div className="flex items-start justify-between gap-3">
      <div className="flex items-start gap-2.5 min-w-0">
        <span className="mt-0.5 text-accent-ink shrink-0">{icon}</span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink leading-snug">{title}</p>
          <p className="mt-0.5 text-xs text-muted leading-relaxed">{description}</p>
        </div>
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        onClick={onToggle}
        className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
          checked ? 'bg-accent' : 'bg-edge'
        }`}
      >
        <span
          className={`block w-4 h-4 rounded-full bg-surface shadow-xs transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </div>

    {action && <div className="pt-1 border-t border-edge/70">{action}</div>}
  </div>
);

const MODE_OPTIONS: {id: ColorMode; label: string; icon: React.ReactNode}[] = [
  {id: 'system', label: 'System', icon: <Monitor className="w-3.5 h-3.5 sm:w-4 sm:h-4" />},
  {id: 'dark', label: 'Dark', icon: <Moon className="w-3.5 h-3.5 sm:w-4 sm:h-4" />},
  {id: 'light', label: 'Light', icon: <Sun className="w-3.5 h-3.5 sm:w-4 sm:h-4" />},
];

export const AppearanceSection: React.FC = () => {
  const {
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
    setDatapadFaction,
    setDatapadGlyphs,
    setDatapadAurebeshColor,
    setDatapadScanlines,
    setDatapadSound,
    playCue,
  } = useTheme();
  const [showMobileDatapadOptions, setShowMobileDatapadOptions] = React.useState(false);

  return (
    <section className="theme-card datapad-panel datapad-brackets bg-surface border border-edge p-4 sm:p-6 space-y-4 sm:space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-display text-lg sm:text-xl font-semibold text-ink">
              Appearance & Theme
            </h3>
            <GalacticGlyphs text="INTERFACE" size="sm" />
          </div>
          <p className="mt-0.5 text-xs sm:text-sm text-muted">
            Personalize Howl on this device only.
            {mode === 'system' && (
              <span className="ml-1 text-accent-ink">
                Following device ({resolvedMode === 'dark' ? 'Dark' : 'Light'}).
              </span>
            )}
          </p>
        </div>

        {/* System / Dark / Light Segmented Control */}
        <div
          role="group"
          aria-label="Color mode"
          className="inline-flex items-center p-1 theme-control bg-subtle border border-edge shrink-0"
        >
          {MODE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setMode(opt.id);
                playCue('tap');
              }}
              className={`min-h-[38px] px-2.5 sm:px-3 theme-control text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                mode === opt.id ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink'
              }`}
            >
              {opt.icon}
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Theme Preset Cards (6 Themes: 2 cols mobile / 3 cols desktop) */}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3.5">
        {PRESET_OPTIONS.map((opt) => {
          const active = preset === opt.id;
          const swatches = resolvedMode === 'dark' ? opt.darkSwatches : opt.lightSwatches;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setPreset(opt.id);
                if (opt.id === 'datapad') {
                  playCue('unlock', true);
                }
              }}
              className={`text-left p-3 sm:p-4 theme-card border transition-all flex flex-col justify-between ${
                active
                  ? 'border-accent bg-accent-soft'
                  : 'border-edge bg-canvas hover:bg-subtle'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                    {renderPresetIcon(opt.id)}
                    <span className="font-display text-sm sm:text-base font-semibold text-ink truncate">
                      {opt.name}
                    </span>
                  </div>

                  {active && (
                    <span className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-accent text-on-accent flex items-center justify-center shrink-0">
                      <Check className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                    </span>
                  )}
                </div>

                <p className="hidden sm:block mt-1.5 text-xs text-muted leading-relaxed">
                  {opt.tagline}
                </p>
              </div>

              {/* Swatch Preview Strip */}
              <div className="mt-3 sm:mt-4 flex items-center gap-1.5 sm:gap-2">
                {swatches.map((hex) => (
                  <span
                    key={hex}
                    style={{backgroundColor: hex}}
                    className="h-4 sm:h-5 flex-1 rounded-md border border-edge"
                  />
                ))}
              </div>
            </button>
          );
        })}
      </div>

      {/* Datapad-only Color Themes & Display Controls */}
      {preset === 'datapad' && (
        <div className="pt-4 border-t border-edge space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h4 className="font-display text-base sm:text-lg font-semibold text-ink">
                  Datapad Display Options
                </h4>
                <GalacticGlyphs text="DISPLAY" size="xs" />
              </div>
              <p className="text-xs text-muted mt-0.5 hidden sm:block">
                Pick a Datapad color palette and customize Aurebesh, scanlines, and audio on this
                device.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                playCue('tap');
                setShowMobileDatapadOptions((prev) => !prev);
              }}
              className="md:hidden min-h-[38px] px-3 theme-control bg-subtle text-xs font-medium text-ink whitespace-nowrap shrink-0"
            >
              {showMobileDatapadOptions ? 'Hide' : 'Customize'}
            </button>
          </div>

          <div
            className={`${showMobileDatapadOptions ? 'block' : 'hidden'} md:block space-y-4`}
          >
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
              {PALETTE_OPTIONS.map((palette) => {
                const active = datapadFaction === palette.id;
                const swatches =
                  resolvedMode === 'dark' ? palette.darkSwatches : palette.lightSwatches;
                return (
                  <button
                    key={palette.id}
                    type="button"
                    onClick={() => {
                      setDatapadFaction(palette.id);
                      playCue('tap');
                    }}
                    className={`text-left p-3 sm:p-3.5 theme-control border transition-all ${
                      active
                        ? 'border-accent bg-accent-soft'
                        : 'border-edge bg-canvas hover:bg-subtle'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          style={{backgroundColor: swatches[2]}}
                          className="w-3 h-3 rounded-full shrink-0 border border-edge"
                        />
                        <span className="font-display text-sm sm:text-base font-semibold text-ink truncate">
                          {palette.name}
                        </span>
                      </div>
                      {active && (
                        <span className="w-5 h-5 rounded-full bg-accent text-on-accent flex items-center justify-center shrink-0">
                          <Check className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                    <p className="hidden sm:block mt-1 text-[11px] text-muted leading-relaxed">
                      {palette.tagline}
                    </p>
                    <div className="mt-2.5 sm:mt-3 flex items-center gap-1.5">
                      {swatches.map((hex) => (
                        <span
                          key={hex}
                          style={{backgroundColor: hex}}
                          className="h-3 sm:h-3.5 flex-1 rounded-xs border border-edge"
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <HardwareToggleCard
                icon={<Sparkles className="w-4 h-4" />}
                title="Show Aurebesh Script"
                description="Show authentic Aurebesh beside English headers. Turn off to remove all Aurebesh."
                checked={datapadGlyphs}
                onToggle={() => {
                  setDatapadGlyphs(!datapadGlyphs);
                  playCue('tap');
                }}
                action={
                  datapadGlyphs ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-muted">Aurebesh Tint</span>
                        <GalacticGlyphs text="HOWL" size="sm" />
                      </div>
                      <div
                        role="group"
                        aria-label="Aurebesh script color"
                        className="grid grid-cols-2 gap-1 p-1 theme-control bg-subtle border border-edge"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setDatapadAurebeshColor('amber');
                            playCue('tap');
                          }}
                          className={`min-h-[34px] px-2 theme-control text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                            datapadAurebeshColor === 'amber'
                              ? 'bg-surface text-ink shadow-xs'
                              : 'text-muted hover:text-ink'
                          }`}
                        >
                          <span className="w-2 h-2 rounded-full bg-[#F5A623] shrink-0" />
                          <span>Classic Amber</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDatapadAurebeshColor('faction');
                            playCue('tap');
                          }}
                          className={`min-h-[34px] px-2 theme-control text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                            datapadAurebeshColor === 'faction'
                              ? 'bg-surface text-ink shadow-xs'
                              : 'text-muted hover:text-ink'
                          }`}
                        >
                          <span className="w-2 h-2 rounded-full bg-accent shrink-0" />
                          <span>Match Theme</span>
                        </button>
                      </div>
                    </div>
                  ) : undefined
                }
              />

              <HardwareToggleCard
                icon={<MonitorPlay className="w-4 h-4" />}
                title="CRT Scanlines & Glow"
                description="Subtle horizontal scanlines and phosphor screen vignette."
                checked={datapadScanlines}
                onToggle={() => {
                  setDatapadScanlines(!datapadScanlines);
                  playCue('tap');
                }}
              />

              <HardwareToggleCard
                icon={<Volume2 className="w-4 h-4" />}
                title="Synthesized Audio"
                description="Gentle Web Audio chirps for taps, transmits, and holocam."
                checked={datapadSound}
                onToggle={() => {
                  const next = !datapadSound;
                  setDatapadSound(next);
                  if (next) playCue('tap', true);
                }}
                action={
                  <button
                    type="button"
                    onClick={() => playCue('unlock', true)}
                    className="min-h-[34px] px-3 theme-control bg-subtle hover:bg-edge text-xs font-medium text-ink transition-colors"
                  >
                    Test Comlink Chirp
                  </button>
                }
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
