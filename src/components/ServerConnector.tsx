import React, {useState} from 'react';
import {CheckCircle2, Loader2, Radar, RotateCcw, Server, Wifi} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import {api} from '../lib/api';
import {getServerBaseUrl, setServerBaseUrl} from '../lib/serverEndpoint';
import type {DiscoveredServer} from '../shared/types';

interface ServerConnectorProps {
  onServerChanged: () => void;
  defaultExpanded?: boolean;
  compact?: boolean;
}

export const ServerConnector: React.FC<ServerConnectorProps> = ({
  onServerChanged,
  defaultExpanded = false,
  compact = false,
}) => {
  const {playCue} = useTheme();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [savedUrl, setSavedUrl] = useState<string>(() => getServerBaseUrl());
  const [inputUrl, setInputUrl] = useState<string>(() => getServerBaseUrl());
  const [testing, setTesting] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredServer[]>([]);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectedInfo, setConnectedInfo] = useState<string | null>(null);

  const canAutoScan =
    typeof window !== 'undefined' && typeof window.HowlAndroid?.discoverServersAsync === 'function';

  const connectToAddress = async (rawAddress: string) => {
    setError(null);
    setConnectedInfo(null);
    setScanNotice(null);

    if (!rawAddress.trim()) {
      setServerBaseUrl('');
      setSavedUrl('');
      playCue('tap');
      onServerChanged();
      return;
    }

    setTesting(true);
    try {
      const {normalizedUrl, status} = await api.testServerConnection(rawAddress);
      setServerBaseUrl(normalizedUrl);
      setSavedUrl(normalizedUrl);
      setInputUrl(normalizedUrl);
      setConnectedInfo(`Connected to ${status.householdName}`);
      playCue('unlock');
      onServerChanged();
    } catch (err) {
      playCue('alert');
      setError(err instanceof Error ? err.message : 'Unable to reach home server.');
    } finally {
      setTesting(false);
    }
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    await connectToAddress(inputUrl);
  };

  const handleScanWifi = async () => {
    if (scanning || testing) return;
    playCue('tap');
    setError(null);
    setConnectedInfo(null);
    setScanNotice(null);
    setDiscovered([]);
    setScanning(true);
    try {
      const servers = await api.discoverLanServers(2400);
      setDiscovered(servers);
      if (servers.length === 0) {
        setScanNotice(
          'No Howl PC server responded on this Wi-Fi. Make sure Howl is running on your Windows 11 PC or enter its IP below.',
        );
      } else if (servers.length === 1) {
        setInputUrl(servers[0].url);
        setScanNotice(`Found ${servers[0].householdName}. Tap it below to connect.`);
        playCue('unlock');
      } else {
        setScanNotice(`Found ${servers.length} Howl home servers on Wi-Fi.`);
        playCue('unlock');
      }
    } catch {
      setScanNotice('Could not scan home Wi-Fi right now. Enter your PC address manually below.');
    } finally {
      setScanning(false);
    }
  };

  const handleReset = () => {
    setServerBaseUrl('');
    setSavedUrl('');
    setInputUrl('');
    setError(null);
    setConnectedInfo(null);
    setScanNotice(null);
    setDiscovered([]);
    playCue('tap');
    onServerChanged();
  };

  if (!expanded) {
    return (
      <div className="flex items-center justify-between gap-2 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5 truncate">
          <Server className="w-3.5 h-3.5 text-accent-ink shrink-0" />
          <span className="truncate">
            {savedUrl ? `Home Server: ${savedUrl.replace(/^https?:\/\//, '')}` : 'Connected to current host'}
          </span>
        </span>
        <button
          type="button"
          onClick={() => {
            setExpanded(true);
            playCue('tap');
          }}
          className="text-accent-ink font-medium hover:underline whitespace-nowrap shrink-0"
        >
          Change Server
        </button>
      </div>
    );
  }

  return (
    <div
      className={`theme-control bg-subtle border border-edge ${compact ? 'p-3.5' : 'p-4'} space-y-3`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Wifi className="w-4 h-4 text-accent-ink shrink-0" />
          <p className="text-xs font-semibold text-ink truncate">Home Windows 11 Server Address</p>
        </div>
        {!defaultExpanded && (
          <button
            type="button"
            onClick={() => {
              setExpanded(false);
              playCue('tap');
            }}
            className="text-xs text-muted hover:text-ink whitespace-nowrap shrink-0"
          >
            Hide
          </button>
        )}
      </div>

      {canAutoScan && (
        <div className="space-y-2">
          <button
            type="button"
            disabled={scanning || testing}
            onClick={() => void handleScanWifi()}
            className="w-full min-h-[44px] px-3.5 theme-control bg-accent-soft border border-accent/35 text-accent-ink text-xs font-semibold hover:bg-accent hover:text-on-accent disabled:opacity-60 inline-flex items-center justify-center gap-2 transition-colors"
          >
            {scanning ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>Scanning Home Wi-Fi…</span>
              </>
            ) : (
              <>
                <Radar className="w-4 h-4 shrink-0" />
                <span>Scan Home Wi-Fi Automatically</span>
              </>
            )}
          </button>

          {discovered.length > 0 && (
            <div className="space-y-1.5">
              {discovered.map((srv) => (
                <button
                  key={srv.url}
                  type="button"
                  disabled={testing}
                  onClick={() => {
                    setInputUrl(srv.url);
                    void connectToAddress(srv.url);
                  }}
                  className="w-full min-h-[46px] px-3 py-2 theme-control bg-canvas border border-accent/45 hover:bg-accent-soft flex items-center justify-between gap-2 text-left transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-ink truncate">{srv.householdName}</p>
                    <p className="text-[11px] font-mono-tabular text-muted truncate">{srv.url}</p>
                  </div>
                  <span className="text-xs font-semibold text-accent-ink whitespace-nowrap shrink-0">
                    Connect
                  </span>
                </button>
              ))}
            </div>
          )}

          {scanNotice && (
            <p className="text-xs text-muted leading-relaxed">{scanNotice}</p>
          )}
        </div>
      )}

      <p className="text-xs text-muted leading-relaxed">
        {canAutoScan
          ? 'Or enter the address shown in your Windows 11 Howl app manually:'
          : 'Enter the address shown in your Windows 11 Howl desktop app (for example '}
        {!canAutoScan && (
          <>
            <span className="font-mono-tabular text-ink">http://192.168.1.42:3000</span> or{' '}
            <span className="font-mono-tabular text-ink">https://192.168.1.42:3000</span>).
          </>
        )}
      </p>

      <form onSubmit={handleConnect} className="space-y-2.5">
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={inputUrl}
            onChange={(e) => setInputUrl(e.target.value)}
            placeholder="http://192.168.1.42:3000"
            className="flex-1 min-h-[44px] px-3 py-2 theme-control bg-canvas border border-edge text-xs font-mono-tabular text-ink placeholder:text-muted/60 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent"
          />
          <button
            type="submit"
            disabled={testing || scanning}
            className="min-h-[44px] px-4 theme-control bg-accent text-on-accent text-xs font-semibold hover:bg-accent-hover disabled:opacity-60 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {testing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>Testing...</span>
              </>
            ) : (
              <span>Test & Save</span>
            )}
          </button>
        </div>

        {connectedInfo && (
          <p className="text-xs text-accent-ink font-medium inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{connectedInfo}</span>
          </p>
        )}

        {error && (
          <p role="alert" className="text-xs text-warn-ink leading-relaxed">
            {error}
          </p>
        )}

        {savedUrl && (
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink"
          >
            <RotateCcw className="w-3 h-3 shrink-0" />
            <span>Reset to default host</span>
          </button>
        )}
      </form>
    </div>
  );
};
