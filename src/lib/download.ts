import {detectNativeRuntime, resolveServerUrl} from './serverEndpoint';

export interface DownloadAttachmentParams {
  url: string;
  fileName: string;
  mimeType?: string;
}

export interface DownloadAttachmentResult {
  ok: boolean;
  message: string;
}

function sanitizeDownloadFilename(rawName: string): string {
  const cleaned = (rawName || 'howl-file')
    .replace(/[/\\:*?"<>|\r\n]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'howl-file').slice(0, 140);
}

function parseDataUrl(dataUrl: string): {mimeType: string; base64: string} | null {
  const match = dataUrl.match(/^data:([^;,]*)(?:;charset=[^;,]*)?;base64,([\s\S]+)$/i);
  if (!match) return null;
  return {
    mimeType: match[1] || 'application/octet-stream',
    base64: match[2].replace(/\s+/g, ''),
  };
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], {type: mimeType || 'application/octet-stream'});
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      if (comma === -1) {
        reject(new Error('Could not encode file data.'));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(new Error('Could not read file data.'));
    reader.readAsDataURL(blob);
  });
}

function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 15_000);
}

export async function downloadAttachmentFile(
  params: DownloadAttachmentParams,
): Promise<DownloadAttachmentResult> {
  const safeName = sanitizeDownloadFilename(params.fileName);
  const rawUrl = (params.url || '').trim();
  if (!rawUrl) {
    return {ok: false, message: 'File is still loading. Try again in a moment.'};
  }

  const {isNativeAndroid} = detectNativeRuntime();
  const isDataUrl = /^data:/i.test(rawUrl);
  const isBlobUrl = /^blob:/i.test(rawUrl);
  const resolvedUrl = isDataUrl || isBlobUrl ? rawUrl : resolveServerUrl(rawUrl);
  const remoteDownloadUrl =
    isDataUrl || isBlobUrl
      ? resolvedUrl
      : `${resolvedUrl}${resolvedUrl.includes('?') ? '&' : '?'}download=1`;

  // 1. Native Android APK path -> saves directly to system Downloads folder via MediaStore / DownloadManager
  if (isNativeAndroid && window.HowlAndroid) {
    try {
      if (isDataUrl) {
        const parsed = parseDataUrl(rawUrl);
        if (!parsed) {
          return {ok: false, message: 'Could not read attachment data.'};
        }
        const mime = params.mimeType || parsed.mimeType;
        if (window.HowlAndroid.saveFileFromBase64) {
          const started = window.HowlAndroid.saveFileFromBase64(safeName, mime, parsed.base64);
          return started
            ? {ok: true, message: `Saved ${safeName} to Downloads`}
            : {ok: false, message: 'Could not save file to Downloads.'};
        }
      } else if (isBlobUrl) {
        const res = await fetch(rawUrl);
        const blob = await res.blob();
        const base64 = await blobToBase64(blob);
        const mime = params.mimeType || blob.type || 'application/octet-stream';
        if (window.HowlAndroid.saveFileFromBase64) {
          const started = window.HowlAndroid.saveFileFromBase64(safeName, mime, base64);
          return started
            ? {ok: true, message: `Saved ${safeName} to Downloads`}
            : {ok: false, message: 'Could not save file to Downloads.'};
        }
      } else {
        // Remote Home Server HTTP(S) file: prefer native DownloadManager for zero memory overhead
        const mime = params.mimeType || 'application/octet-stream';
        if (window.HowlAndroid.saveFileFromUrl) {
          const started = window.HowlAndroid.saveFileFromUrl(safeName, mime, remoteDownloadUrl);
          if (started) {
            return {ok: true, message: `Saving ${safeName} to Downloads`};
          }
        }
        if (window.HowlAndroid.saveFileFromBase64) {
          const res = await fetch(remoteDownloadUrl);
          if (!res.ok) {
            return {ok: false, message: 'Could not fetch file from Home Server.'};
          }
          const blob = await res.blob();
          const base64 = await blobToBase64(blob);
          const started = window.HowlAndroid.saveFileFromBase64(
            safeName,
            params.mimeType || blob.type || mime,
            base64,
          );
          return started
            ? {ok: true, message: `Saved ${safeName} to Downloads`}
            : {ok: false, message: 'Could not save file to Downloads.'};
        }
      }
    } catch {
      return {ok: false, message: 'Could not save file to phone Downloads.'};
    }
  }

  // 2. Web / PWA / Windows Desktop path -> reliable Blob-backed download (works for data:, blob:, and HTTP)
  try {
    if (isDataUrl) {
      const parsed = parseDataUrl(rawUrl);
      if (!parsed) {
        return {ok: false, message: 'Could not decode attachment data.'};
      }
      const blob = base64ToBlob(parsed.base64, params.mimeType || parsed.mimeType);
      triggerBrowserBlobDownload(blob, safeName);
      return {ok: true, message: `Downloaded ${safeName}`};
    }

    const res = await fetch(remoteDownloadUrl);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    triggerBrowserBlobDownload(blob, safeName);
    return {ok: true, message: `Downloaded ${safeName}`};
  } catch {
    // Fallback direct anchor click for remote URLs if fetch was blocked by CORS
    if (!isDataUrl) {
      const anchor = document.createElement('a');
      anchor.href = remoteDownloadUrl;
      anchor.download = safeName;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      return {ok: true, message: `Downloading ${safeName}`};
    }
    return {ok: false, message: 'Download failed. Please try again.'};
  }
}
