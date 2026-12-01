import React, {useMemo, useState} from 'react';
import {Camera, Image as ImageIcon, Timer} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import {formatBytes, formatTimeShort} from '../lib/api';
import {resolveServerUrl} from '../lib/serverEndpoint';
import type {Channel, GalleryItem, Member} from '../shared/types';
import {GalacticGlyphs, getDatapadCopy} from './DatapadChrome';
import {LightboxModal} from './LightboxModal';
import type {LightboxPhoto} from './LightboxModal';

interface GalleryViewProps {
  items: GalleryItem[];
  loading: boolean;
  channels: Channel[];
  members: Member[];
  onDeletePhoto: (messageId: string) => Promise<void>;
  onJumpToChats: () => void;
}

export const GalleryView: React.FC<GalleryViewProps> = ({
  items,
  loading,
  channels,
  members,
  onDeletePhoto,
  onJumpToChats,
}) => {
  const {preset, playCue} = useTheme();
  const copy = getDatapadCopy(preset);
  const [roomFilter, setRoomFilter] = useState<string>('all');
  const [senderFilter, setSenderFilter] = useState<string>('all');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const filtered = useMemo(() => {
    return items.filter((item) => {
      if (roomFilter !== 'all' && item.channelId !== roomFilter) return false;
      if (senderFilter !== 'all' && item.senderId !== senderFilter) return false;
      return true;
    });
  }, [items, roomFilter, senderFilter]);

  const lightboxPhotos: LightboxPhoto[] = useMemo(
    () =>
      filtered.map((item) => ({
        messageId: item.messageId,
        url: resolveServerUrl(item.attachment.downloadUrl),
        fileName: item.attachment.originalName,
        sizeBytes: item.attachment.sizeBytes,
        senderName: item.senderName,
        channelName: item.channelName,
        caption: item.caption,
        createdAt: item.createdAt,
      })),
    [filtered],
  );

  const totalBytes = useMemo(
    () => filtered.reduce((sum, item) => sum + item.attachment.sizeBytes, 0),
    [filtered],
  );

  return (
    <div className="h-full flex flex-col bg-canvas datapad-grid overflow-hidden">
      <header className="shrink-0 px-5 sm:px-8 py-4 sm:py-5 bg-surface border-b border-edge">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="font-display text-2xl sm:text-3xl font-semibold text-ink">
                {copy.galleryTitle}
              </h2>
              <GalacticGlyphs text="IMAGECASTER" />
            </div>
            <p className="mt-1 text-xs sm:text-sm text-muted">
              <span className="font-mono-tabular">{filtered.length}</span>{' '}
              {filtered.length === 1 ? 'photo' : 'photos'} ·{' '}
              <span className="font-mono-tabular">{formatBytes(totalBytes)}</span> shared in your
              household
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by room"
              value={roomFilter}
              onChange={(e) => {
                setRoomFilter(e.target.value);
                playCue('tap');
              }}
              className="min-h-[44px] px-3.5 theme-control bg-canvas border border-edge text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/30"
            >
              <option value="all">{preset === 'datapad' ? 'All channels' : 'All rooms'}</option>
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by family member"
              value={senderFilter}
              onChange={(e) => {
                setSenderFilter(e.target.value);
                playCue('tap');
              }}
              className="min-h-[44px] px-3.5 theme-control bg-canvas border border-edge text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/30"
            >
              <option value="all">Everyone</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-5 sm:p-8">
        {loading ? (
          <div className="py-16 text-center text-sm text-muted">Loading household photos...</div>
        ) : filtered.length === 0 ? (
          <div className="max-w-sm mx-auto my-14 text-center">
            <div className="w-14 h-14 theme-card datapad-brackets bg-subtle border border-edge text-accent-ink flex items-center justify-center mx-auto mb-3">
              <ImageIcon className="w-7 h-7" />
            </div>
            <h3 className="font-display text-2xl font-semibold text-ink">No photos here yet</h3>
            <p className="mt-1.5 text-sm text-muted leading-relaxed">
              Photos snapped with the camera or dropped into any room automatically appear in your
              shared family gallery.
            </p>
            <button
              type="button"
              onClick={() => {
                playCue('tap');
                onJumpToChats();
              }}
              className="mt-5 inline-flex items-center gap-2 min-h-[44px] px-5 theme-control bg-accent text-on-accent text-sm font-medium hover:bg-accent-hover"
            >
              <Camera className="w-4 h-4" />
              <span>
                {preset === 'datapad'
                  ? 'Open Comlink to Share Capture'
                  : 'Go to Chats to Share a Photo'}
              </span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {filtered.map((item, idx) => (
              <button
                key={item.messageId}
                type="button"
                onClick={() => {
                  playCue('tap');
                  setLightboxIndex(idx);
                }}
                className="group text-left theme-card datapad-panel datapad-brackets overflow-hidden bg-surface border border-edge hover:border-accent/60 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <div className="relative aspect-[4/3] bg-subtle overflow-hidden">
                  {item.attachment.downloadUrl ? (
                    <img
                      src={resolveServerUrl(item.attachment.downloadUrl)}
                      alt={item.caption || item.attachment.originalName}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-200"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-xs text-muted">
                      Loading photo...
                    </div>
                  )}
                  {item.expiresAt !== null && (
                    <span className="absolute top-2 right-2 w-7 h-7 theme-control bg-black/70 text-[#F6D6A8] flex items-center justify-center">
                      <Timer className="w-3.5 h-3.5" />
                    </span>
                  )}
                </div>
                <div className="p-3">
                  <p className="text-sm font-medium text-ink truncate">
                    {item.caption || item.attachment.originalName}
                  </p>
                  <p className="mt-0.5 text-xs text-muted truncate">
                    {item.senderName} · {item.channelName} · {formatTimeShort(item.createdAt)}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {lightboxIndex !== null && (
        <LightboxModal
          photos={lightboxPhotos}
          activeIndex={lightboxIndex}
          onChangeIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onDelete={async (messageId) => {
            await onDeletePhoto(messageId);
            playCue('alert');
            setLightboxIndex(null);
          }}
        />
      )}
    </div>
  );
};
