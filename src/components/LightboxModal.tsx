import React, {useEffect, useState} from 'react';
import {Check, ChevronLeft, ChevronRight, Download, Trash2, X} from 'lucide-react';
import {formatBytes, formatTimeShort} from '../lib/api';
import {downloadAttachmentFile} from '../lib/download';

export interface LightboxPhoto {
  messageId: string;
  url: string;
  fileName: string;
  sizeBytes: number;
  senderName: string;
  channelName?: string;
  caption: string;
  createdAt: number;
}

interface LightboxModalProps {
  photos: LightboxPhoto[];
  activeIndex: number;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
  onDelete?: (messageId: string) => void;
}

export const LightboxModal: React.FC<LightboxModalProps> = ({
  photos,
  activeIndex,
  onChangeIndex,
  onClose,
  onDelete,
}) => {
  const photo = photos[activeIndex];
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  useEffect(() => {
    setSaveStatus('idle');
  }, [activeIndex]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && activeIndex > 0) onChangeIndex(activeIndex - 1);
      if (e.key === 'ArrowRight' && activeIndex < photos.length - 1) {
        onChangeIndex(activeIndex + 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeIndex, photos.length, onChangeIndex, onClose]);

  if (!photo) return null;

  const handleSavePhoto = async () => {
    setSaveStatus('saving');
    const res = await downloadAttachmentFile({
      url: photo.url,
      fileName: photo.fileName,
      mimeType: 'image/jpeg',
    });
    if (res.ok) {
      setSaveStatus('saved');
      window.setTimeout(() => setSaveStatus('idle'), 2400);
    } else {
      setSaveStatus('idle');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#1A1715]/95 text-[#FAF8F5]"
      onClick={onClose}
    >
      {/* Top Bar */}
      <div
        className="flex items-center justify-between gap-4 px-4 sm:px-6 py-3 border-b border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{photo.fileName}</p>
          <p className="text-xs text-[#FAF8F5]/65 truncate">
            {photo.senderName}
            {photo.channelName ? ` · ${photo.channelName}` : ''}
            {' · '}
            {formatTimeShort(photo.createdAt)}
            {' · '}
            <span className="font-mono-tabular">{formatBytes(photo.sizeBytes)}</span>
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={saveStatus === 'saving'}
            onClick={() => void handleSavePhoto()}
            aria-label={`Save ${photo.fileName}`}
            className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-60 flex items-center justify-center gap-2 text-sm font-medium transition-colors"
          >
            {saveStatus === 'saved' ? (
              <Check className="w-4 h-4 text-emerald-300" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span className="hidden sm:inline">
              {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved' : 'Save'}
            </span>
          </button>
          {onDelete && (
            <button
              type="button"
              onClick={() => onDelete(photo.messageId)}
              aria-label="Delete photo"
              className="min-h-[44px] min-w-[44px] rounded-xl bg-white/10 hover:bg-[#8F423B] flex items-center justify-center transition-colors"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close photo viewer"
            className="min-h-[44px] min-w-[44px] rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Main Image */}
      <div className="relative flex-1 flex items-center justify-center p-4 sm:p-8 overflow-hidden">
        {activeIndex > 0 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(activeIndex - 1);
            }}
            aria-label="Previous photo"
            className="absolute left-3 sm:left-6 z-10 min-h-[48px] min-w-[48px] rounded-full bg-black/50 hover:bg-black/75 flex items-center justify-center transition-colors"
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}

        <img
          src={photo.url}
          alt={photo.caption || photo.fileName}
          referrerPolicy="no-referrer"
          onClick={(e) => e.stopPropagation()}
          className="max-h-full max-w-full rounded-xl object-contain shadow-2xl"
        />

        {activeIndex < photos.length - 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(activeIndex + 1);
            }}
            aria-label="Next photo"
            className="absolute right-3 sm:right-6 z-10 min-h-[48px] min-w-[48px] rounded-full bg-black/50 hover:bg-black/75 flex items-center justify-center transition-colors"
          >
            <ChevronRight className="w-6 h-6" />
          </button>
        )}
      </div>

      {/* Caption footer */}
      {photo.caption && (
        <div
          className="px-6 py-4 text-center text-sm text-[#FAF8F5]/90 border-t border-white/10 max-w-2xl mx-auto"
          onClick={(e) => e.stopPropagation()}
        >
          {photo.caption}
        </div>
      )}
    </div>
  );
};
