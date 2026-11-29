import React from 'react';
import {WifiOff} from 'lucide-react';
import {useOnlineStatus} from '../hooks/useOnlineStatus';

interface OfflineBannerProps {
  wsConnected: boolean;
  authenticated: boolean;
}

export const OfflineBanner: React.FC<OfflineBannerProps> = ({wsConnected, authenticated}) => {
  const isOnline = useOnlineStatus();

  if (isOnline && (!authenticated || wsConnected)) {
    return null;
  }

  return (
    <div
      role="status"
      className="shrink-0 bg-warn-soft border-b border-warn-edge px-4 py-2 flex items-center justify-center gap-2 text-xs font-medium text-warn-ink"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>
        {!isOnline
          ? 'Offline — connect back to your home Wi-Fi to send and receive messages.'
          : 'Reconnecting to your home network...'}
      </span>
    </div>
  );
};
