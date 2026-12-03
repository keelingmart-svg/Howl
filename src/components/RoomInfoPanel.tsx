import React, {useEffect, useState} from 'react';
import {Download, FileText, Image as ImageIcon, Pin, Timer, Trash2, X} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import {formatBytes} from '../lib/api';
import {resolveServerUrl} from '../lib/serverEndpoint';
import {SELF_DESTRUCT_OPTIONS} from '../shared/types';
import type {Channel, ChatMessage, SelfDestructSeconds} from '../shared/types';
import {GalacticGlyphs} from './DatapadChrome';

interface RoomInfoPanelProps {
  channel: Channel;
  messages: ChatMessage[];
  onClose: () => void;
  onUpdateDefaultTtl: (ttl: SelfDestructSeconds) => Promise<void>;
  onUpdatePinnedNote: (text: string | null) => Promise<void>;
  onClearRoomMedia: () => Promise<void>;
  onDeleteRoom: () => Promise<void>;
}

export const RoomInfoPanel: React.FC<RoomInfoPanelProps> = ({
  channel,
  messages,
  onClose,
  onUpdateDefaultTtl,
  onUpdatePinnedNote,
  onClearRoomMedia,
  onDeleteRoom,
}) => {
  const {preset, playCue} = useTheme();
  const [updatingTtl, setUpdatingTtl] = useState(false);
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(channel.pinnedNote?.text || '');
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [confirmClearMedia, setConfirmClearMedia] = useState(false);
  const [confirmDeleteRoom, setConfirmDeleteRoom] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setNoteDraft(channel.pinnedNote?.text || '');
    setEditingNote(false);
    setNoteError(null);
  }, [channel.id, channel.pinnedNote?.text]);

  const photos = messages.filter((m) => m.attachment?.isImage);
  const files = messages.filter((m) => m.attachment && !m.attachment.isImage);

  const handleTtlChange = async (next: SelfDestructSeconds) => {
    playCue('tap');
    setUpdatingTtl(true);
    try {
      await onUpdateDefaultTtl(next);
    } finally {
      setUpdatingTtl(false);
    }
  };

  const handleSavePinnedNote = async (nextText: string | null) => {
    setSavingNote(true);
    setNoteError(null);
    try {
      await onUpdatePinnedNote(nextText);
      playCue('tap');
      setEditingNote(false);
    } catch (err) {
      playCue('alert');
      setNoteError(err instanceof Error ? err.message : 'Could not update pinned note.');
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <aside className="w-full lg:w-80 shrink-0 bg-surface lg:border-l border-edge flex flex-col h-full min-h-0 overflow-hidden">
      <div className="h-14 lg:h-16 px-5 border-b border-edge flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="font-display text-lg font-semibold text-ink truncate">
            {preset === 'datapad' ? 'Channel Specs' : 'Room Details'}
          </h3>
          <GalacticGlyphs text="SPECS" size="sm" />
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close room details"
          className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center theme-control text-muted hover:bg-subtle hover:text-ink"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-5 space-y-6">
        <div>
          <p className="text-base font-semibold text-ink">{channel.name}</p>
          <p className="mt-1 text-sm text-muted leading-relaxed">{channel.description}</p>
          <p className="mt-2 text-xs text-muted font-mono-tabular">
            {messages.length} messages · {photos.length} photos · {files.length} files
          </p>
        </div>

        <hr className="border-edge" />

        {/* Pinned Family Note */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="text-sm font-semibold text-ink inline-flex items-center gap-1.5">
              <Pin className="w-4 h-4 text-accent-ink" />
              <span>Pinned Family Note</span>
            </span>
            {!editingNote && (
              <button
                type="button"
                onClick={() => {
                  playCue('tap');
                  setNoteDraft(channel.pinnedNote?.text || '');
                  setEditingNote(true);
                  setNoteError(null);
                }}
                className="text-xs font-medium text-accent-ink hover:underline"
              >
                {channel.pinnedNote?.text ? 'Edit' : 'Add Note'}
              </button>
            )}
          </div>

          {editingNote ? (
            <div className="space-y-2">
              <textarea
                rows={3}
                maxLength={600}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="Wi-Fi password, dinner plan, flight times, reminders..."
                className="w-full px-3 py-2 theme-control bg-canvas border border-edge text-xs text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent resize-none"
              />
              {noteError && <p className="text-xs text-warn-ink">{noteError}</p>}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingNote}
                  onClick={() => void handleSavePinnedNote(noteDraft.trim() || null)}
                  className="flex-1 min-h-[38px] theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover disabled:opacity-50"
                >
                  {savingNote ? 'Saving…' : 'Save Note'}
                </button>
                {channel.pinnedNote?.text && (
                  <button
                    type="button"
                    disabled={savingNote}
                    onClick={() => void handleSavePinnedNote(null)}
                    className="min-h-[38px] px-3 theme-control bg-warn-soft text-warn-ink text-xs font-medium"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingNote}
                  onClick={() => {
                    setEditingNote(false);
                    setNoteError(null);
                  }}
                  className="min-h-[38px] px-3 theme-control bg-subtle text-ink text-xs font-medium"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : channel.pinnedNote?.text ? (
            <div className="theme-control bg-canvas border border-edge p-3 space-y-1.5">
              <p className="text-xs text-ink whitespace-pre-wrap break-words leading-relaxed">
                {channel.pinnedNote.text}
              </p>
              <p className="text-[11px] text-muted">
                Pinned by {channel.pinnedNote.updatedBy}
              </p>
            </div>
          ) : (
            <p className="text-xs text-muted leading-relaxed">
              Pin Wi-Fi details, grocery lists, or schedules to the top of this room for everyone.
            </p>
          )}
        </div>

        <hr className="border-edge" />

        <div>
          <div className="flex items-center gap-1.5 text-sm font-semibold text-ink mb-2">
            <Timer className="w-4 h-4 text-warn-ink" />
            <span>
              {preset === 'datapad' ? 'Default Purge Timer' : 'Default Auto-Delete Timer'}
            </span>
          </div>
          <p className="text-xs text-muted mb-3">
            New messages and files sent in this {preset === 'datapad' ? 'channel' : 'room'} will
            default to this timer.
          </p>
          <div className="grid grid-cols-5 gap-1 p-1 theme-control bg-subtle">
            {SELF_DESTRUCT_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={updatingTtl}
                onClick={() => handleTtlChange(opt.value)}
                className={`min-h-[36px] theme-control text-xs font-medium transition-colors ${
                  channel.defaultTtlSeconds === opt.value
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                {opt.shortLabel}
              </button>
            ))}
          </div>
        </div>

        <hr className="border-edge" />

        <div>
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold text-ink inline-flex items-center gap-1.5">
              <ImageIcon className="w-4 h-4 text-accent-ink" />
              {preset === 'datapad' ? 'Captured Media' : 'Shared Photos'}
            </span>
            <span className="text-xs text-muted font-mono-tabular">{photos.length}</span>
          </div>
          {photos.length === 0 ? (
            <p className="text-xs text-muted">No photos shared here yet.</p>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {photos
                .slice(-6)
                .reverse()
                .map((m) => (
                  <a
                    key={m.id}
                    href={`${resolveServerUrl(m.attachment!.downloadUrl)}&download=1`}
                    download={m.attachment!.originalName}
                    title={`Save ${m.attachment!.originalName}`}
                    className="aspect-square theme-control datapad-brackets overflow-hidden bg-subtle border border-edge"
                  >
                    <img
                      src={resolveServerUrl(m.attachment!.downloadUrl)}
                      alt={m.attachment!.originalName}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </a>
                ))}
            </div>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold text-ink inline-flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-accent-ink" />
              {preset === 'datapad' ? 'Transmitted Files' : 'Shared Files'}
            </span>
            <span className="text-xs text-muted font-mono-tabular">{files.length}</span>
          </div>
          {files.length === 0 ? (
            <p className="text-xs text-muted">No files uploaded here yet.</p>
          ) : (
            <div className="space-y-2">
              {files
                .slice(-5)
                .reverse()
                .map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 theme-control bg-canvas border border-edge px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink truncate">
                        {m.attachment!.originalName}
                      </p>
                      <p className="text-[11px] text-muted font-mono-tabular">
                        {formatBytes(m.attachment!.sizeBytes)}
                      </p>
                    </div>
                    <a
                      href={`${resolveServerUrl(m.attachment!.downloadUrl)}&download=1`}
                      download={m.attachment!.originalName}
                      aria-label={`Download ${m.attachment!.originalName}`}
                      className="min-h-[36px] min-w-[36px] theme-control flex items-center justify-center text-accent-ink hover:bg-accent-soft"
                    >
                      <Download className="w-4 h-4" />
                    </a>
                  </div>
                ))}
            </div>
          )}
        </div>

        <hr className="border-edge" />

        <div className="space-y-2.5">
          {(photos.length > 0 || files.length > 0) && (
            <div>
              {confirmClearMedia ? (
                <div className="theme-control datapad-brackets bg-warn-soft border border-warn-edge p-3 space-y-2">
                  <p className="text-xs text-warn-ink">
                    Permanently delete all photos and files in {channel.name} from disk?
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await onClearRoomMedia();
                          playCue('alert');
                          setConfirmClearMedia(false);
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="flex-1 min-h-[38px] theme-control bg-warn text-white text-xs font-medium"
                    >
                      Clear Media
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearMedia(false)}
                      className="flex-1 min-h-[38px] theme-control bg-surface border border-edge text-xs font-medium text-ink"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    playCue('tap');
                    setConfirmClearMedia(true);
                  }}
                  className="w-full min-h-[44px] px-3.5 theme-control border border-edge text-sm font-medium text-warn-ink hover:bg-warn-soft flex items-center justify-center gap-2 transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>{preset === 'datapad' ? 'Purge Channel Media' : 'Clear Room Media'}</span>
                </button>
              )}
            </div>
          )}

          {!channel.isSystem && (
            <div>
              {confirmDeleteRoom ? (
                <div className="theme-control datapad-brackets bg-warn-soft border border-warn-edge p-3 space-y-2">
                  <p className="text-xs text-warn-ink">
                    Delete {channel.name} and all its messages permanently?
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          playCue('alert');
                          await onDeleteRoom();
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="flex-1 min-h-[38px] theme-control bg-danger text-white text-xs font-medium"
                    >
                      Delete {preset === 'datapad' ? 'Channel' : 'Room'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteRoom(false)}
                      className="flex-1 min-h-[38px] theme-control bg-surface border border-edge text-xs font-medium text-ink"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    playCue('tap');
                    setConfirmDeleteRoom(true);
                  }}
                  className="w-full min-h-[44px] px-3.5 theme-control border border-edge text-sm font-medium text-danger-ink hover:bg-warn-soft flex items-center justify-center gap-2 transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>
                    Delete{' '}
                    {channel.type === 'dm'
                      ? preset === 'datapad'
                        ? 'Direct Link'
                        : 'Conversation'
                      : preset === 'datapad'
                        ? 'Channel'
                        : 'Room'}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
