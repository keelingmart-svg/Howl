import React, {useState} from 'react';
import {Timer, X} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import {SELF_DESTRUCT_OPTIONS} from '../shared/types';
import type {SelfDestructSeconds} from '../shared/types';
import {GalacticGlyphs} from './DatapadChrome';

interface CreateRoomModalProps {
  onClose: () => void;
  onCreate: (payload: {
    name: string;
    description: string;
    defaultTtlSeconds: SelfDestructSeconds;
  }) => Promise<void>;
}

const ROOM_PRESETS = [
  {name: 'Kitchen & Dinner', description: 'Recipes, meal ideas, and pantry requests'},
  {name: 'Kids & School', description: 'Homework PDFs, permission slips, and schedules'},
  {name: 'Weekend Plans', description: 'Trips, movie nights, and family outings'},
  {name: 'Quick Drop', description: 'Temporary files between phones and Windows 11 PCs'},
];

export const CreateRoomModal: React.FC<CreateRoomModalProps> = ({onClose, onCreate}) => {
  const {preset, playCue} = useTheme();
  const isDatapad = preset === 'datapad';
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [defaultTtlSeconds, setDefaultTtlSeconds] = useState<SelfDestructSeconds>(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 2) {
      playCue('alert');
      setError(`Give your ${isDatapad ? 'channel' : 'room'} a name with at least 2 characters.`);
      return;
    }
    setSubmitting(true);
    try {
      await onCreate({
        name: name.trim(),
        description: description.trim(),
        defaultTtlSeconds,
      });
      playCue('transmit');
      onClose();
    } catch (err) {
      playCue('alert');
      setError(err instanceof Error ? err.message : 'Could not create room.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:theme-card datapad-panel datapad-brackets bg-surface border border-edge p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-edge rounded-full mx-auto mb-4 sm:hidden" />

        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="font-display text-xl font-semibold text-ink">
                {isDatapad ? 'New Subspace Channel' : 'New Household Room'}
              </h3>
              <GalacticGlyphs text="NEW CHANNEL" size="sm" />
            </div>
            <p className="mt-1 text-sm text-muted">
              Organize family notes, photos, or temporary file drops.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-ink"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {ROOM_PRESETS.map((roomPreset) => (
            <button
              key={roomPreset.name}
              type="button"
              onClick={() => {
                setName(roomPreset.name);
                setDescription(roomPreset.description);
                playCue('tap');
              }}
              className="px-3 py-1.5 theme-control bg-subtle text-xs font-medium text-ink hover:border-edge border border-transparent transition-colors"
            >
              {roomPreset.name}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="room-name" className="block text-sm font-medium text-ink mb-1.5">
              {isDatapad ? 'Channel Name' : 'Room Name'}
            </label>
            <input
              id="room-name"
              type="text"
              required
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Garden, Groceries, Recipes"
              className="w-full min-h-[44px] px-3.5 py-2.5 theme-control bg-canvas border border-edge text-sm text-ink placeholder:text-muted/65 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
            />
          </div>

          <div>
            <label
              htmlFor="room-description"
              className="block text-sm font-medium text-ink mb-1.5"
            >
              What is this {isDatapad ? 'channel' : 'room'} for?
            </label>
            <input
              id="room-description"
              type="text"
              maxLength={140}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional short note"
              className="w-full min-h-[44px] px-3.5 py-2.5 theme-control bg-canvas border border-edge text-sm text-ink placeholder:text-muted/65 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
            />
          </div>

          <div>
            <div className="flex items-center gap-1.5 text-sm font-medium text-ink mb-2">
              <Timer className="w-4 h-4 text-warn-ink" />
              <span>{isDatapad ? 'Default Purge Timer' : 'Default Self-Destruct Timer'}</span>
            </div>
            <div className="grid grid-cols-5 gap-1 p-1 theme-control bg-subtle">
              {SELF_DESTRUCT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setDefaultTtlSeconds(opt.value);
                    playCue('tap');
                  }}
                  className={`min-h-[38px] theme-control text-xs font-medium transition-colors ${
                    defaultTtlSeconds === opt.value
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {opt.shortLabel}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-muted">
              {SELF_DESTRUCT_OPTIONS.find((o) => o.value === defaultTtlSeconds)?.label}
            </p>
          </div>

          {error && (
            <div className="theme-control bg-warn-soft border border-warn-edge px-3.5 py-2 text-sm text-warn-ink">
              {error}
            </div>
          )}

          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[44px] theme-control border border-edge bg-canvas text-sm font-medium text-ink hover:bg-subtle"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 min-h-[44px] theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover disabled:opacity-60"
            >
              {submitting ? 'Creating...' : isDatapad ? 'Create Channel' : 'Create Room'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
