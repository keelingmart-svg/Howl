const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  ipcMain,
  nativeImage,
  powerSaveBlocker,
  shell,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

const isSingleInstance = app.requestSingleInstanceLock();
if (!isSingleInstance) {
  app.quit();
  process.exit(0);
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.howl.homemessenger');
}

let mainWindow = null;
let tray = null;
let isQuitting = false;
let powerSaveBlockerId = null;
let hostInfo = {
  protocol: 'http',
  port: Number(process.env.PORT) || 3000,
  localUrls: ['http://localhost:3000'],
  dataDir: '',
};

function logServerFault(label, err) {
  try {
    const logDir = app.getPath('userData');
    const logFile = path.join(logDir, 'howl-server.log');
    const detail = err instanceof Error ? err.stack || err.message : String(err);
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${label}: ${detail}\n`, 'utf-8');
  } catch {
    // Ignore logging errors
  }
}

process.on('uncaughtException', (err) => {
  logServerFault('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  logServerFault('unhandledRejection', reason);
});

function getAppIconPath() {
  const candidates = [
    path.join(__dirname, '..', 'public', 'pwa-512x512.png'),
    path.join(__dirname, '..', 'dist', 'pwa-512x512.png'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function isSafeExternalUrl(raw) {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

async function bootEmbeddedServer() {
  const userDataDir = app.getPath('userData');
  const dataDir = path.join(userDataDir, 'data');
  const certsDir = path.join(userDataDir, 'certs');
  const distDir = path.join(__dirname, '..', 'dist');

  fs.mkdirSync(dataDir, {recursive: true});
  fs.mkdirSync(certsDir, {recursive: true});

  process.env.HOWL_EMBEDDED = 'true';
  process.env.NODE_ENV = 'production';
  process.env.LAN_ONLY_MODE = process.env.LAN_ONLY_MODE || 'true';
  process.env.PORT = String(process.env.PORT || 3000);
  process.env.HOWL_DATA_DIR = dataDir;
  process.env.HOWL_CERTS_DIR = certsDir;
  process.env.HOWL_DIST_DIR = distDir;

  // Auto-enable local HTTPS when certificates exist in the user's Howl certs folder
  const certExists =
    fs.existsSync(path.join(certsDir, 'howl-lan.pem')) &&
    fs.existsSync(path.join(certsDir, 'howl-lan-key.pem'));
  if (certExists && process.env.ENABLE_LOCAL_HTTPS === undefined) {
    process.env.ENABLE_LOCAL_HTTPS = 'true';
  }

  const serverBundlePath = path.join(__dirname, '..', 'dist-electron', 'server.mjs');
  const serverModule = await import(pathToFileURL(serverBundlePath).href);
  const started = await serverModule.startServer();

  hostInfo = {
    protocol: started.protocol,
    port: started.port,
    localUrls: started.localUrls,
    dataDir,
  };
  return hostInfo;
}

function createWindow(startUrl) {
  const iconPath = getAppIconPath();

  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 420,
    minHeight: 620,
    title: 'Howl — Private Home Family Messenger',
    backgroundColor: '#0E1311',
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Allow local self-signed certs for the embedded localhost server only
  mainWindow.webContents.session.setCertificateVerifyProc((request, callback) => {
    if (request.hostname === 'localhost' || request.hostname === '127.0.0.1') {
      callback(0);
      return;
    }
    callback(-3);
  });

  // Route external links safely to the OS browser and block untrusted schemes
  const allowedOrigin = new URL(startUrl).origin;
  mainWindow.webContents.setWindowOpenHandler(({url}) => {
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url);
    }
    return {action: 'deny'};
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const targetOrigin = new URL(targetUrl).origin;
      if (targetOrigin !== allowedOrigin) {
        event.preventDefault();
        if (isSafeExternalUrl(targetUrl)) {
          shell.openExternal(targetUrl);
        }
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.loadURL(startUrl);
}

function createTray() {
  const iconPath = getAppIconPath();
  if (!iconPath) return;

  const trayIcon = nativeImage.createFromPath(iconPath).resize({width: 16, height: 16});
  tray = new Tray(trayIcon);
  tray.setToolTip('Howl — Private Home Server Active');

  const primaryLanUrl = hostInfo.localUrls[0] || `${hostInfo.protocol}://localhost:${hostInfo.port}`;

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open Howl',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: `Copy Home Address (${primaryLanUrl})`,
      click: () => {
        clipboard.writeText(primaryLanUrl);
      },
    },
    {
      label: 'Open Local Data Folder',
      click: () => {
        if (hostInfo.dataDir) shell.openPath(hostInfo.dataDir);
      },
    },
    {type: 'separator'},
    {
      label: 'Quit Howl & Stop Home Server',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

ipcMain.handle('howl:get-host-info', () => hostInfo);
ipcMain.handle('howl:open-data-folder', () => {
  if (hostInfo.dataDir) {
    return shell.openPath(hostInfo.dataDir);
  }
  return '';
});

ipcMain.handle('howl:notify', (_event, payload) => {
  try {
    if (!Notification.isSupported()) return false;
    const rawTitle = typeof payload?.title === 'string' ? payload.title : 'Howl';
    const rawBody = typeof payload?.body === 'string' ? payload.body : 'New family message';
    const channelId = typeof payload?.channelId === 'string' ? payload.channelId.slice(0, 80) : '';
    const title = rawTitle.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Howl';
    const body = rawBody.replace(/\s+/g, ' ').trim().slice(0, 180) || 'New family message';
    const iconPath = getAppIconPath();
    let iconImage;
    if (iconPath) {
      try {
        const candidate = nativeImage.createFromPath(iconPath);
        if (!candidate.isEmpty()) iconImage = candidate;
      } catch {
        iconImage = undefined;
      }
    }

    const notification = new Notification({
      title,
      body,
      ...(iconImage ? {icon: iconImage} : {}),
      silent: Boolean(payload?.silent),
    });

    notification.on('click', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        if (channelId) {
          mainWindow.webContents.send('howl:notification-click', channelId);
        }
      }
    });

    notification.show();
    return true;
  } catch {
    return false;
  }
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  if (powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId)) {
    powerSaveBlocker.stop(powerSaveBlockerId);
    powerSaveBlockerId = null;
  }
});

app.whenReady().then(async () => {
  if (powerSaveBlockerId === null) {
    powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  }
  const info = await bootEmbeddedServer();
  const localDesktopUrl = `${info.protocol}://localhost:${info.port}`;
  createWindow(localDesktopUrl);
  createTray();
});
