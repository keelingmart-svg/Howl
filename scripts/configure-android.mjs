import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const androidAppDir = path.resolve(rootDir, 'android', 'app');

if (!fs.existsSync(androidAppDir)) {
  console.error('Android project folder not found. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Patch AndroidManifest.xml with camera, network state, and local Wi-Fi cleartext traffic
const manifestPath = path.join(androidAppDir, 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf-8');

  if (!manifest.includes('android:usesCleartextTraffic')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="true"',
    );
  }

  const requiredPermissions = [
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
    '<uses-permission android:name="android.permission.CAMERA" />',
  ];

  for (const perm of requiredPermissions) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace('</manifest>', `    ${perm}\n</manifest>`);
    }
  }

  fs.writeFileSync(manifestPath, manifest, 'utf-8');
  console.log('Updated AndroidManifest.xml with Camera & Home Wi-Fi permissions.');
}

// 2. Copy Howl howling-wolf PNG icons into Android mipmap launcher folders
const icon512 = path.join(rootDir, 'public', 'pwa-512x512.png');
const icon192 = path.join(rootDir, 'public', 'pwa-192x192.png');
const iconMaskable = path.join(rootDir, 'public', 'pwa-maskable-512x512.png');
const resDir = path.join(androidAppDir, 'src', 'main', 'res');

if (fs.existsSync(icon512) && fs.existsSync(resDir)) {
  const mipmapTargets = [
    {dir: 'mipmap-mdpi', src: icon192},
    {dir: 'mipmap-hdpi', src: icon192},
    {dir: 'mipmap-xhdpi', src: icon192},
    {dir: 'mipmap-xxhdpi', src: icon512},
    {dir: 'mipmap-xxxhdpi', src: icon512},
  ];

  for (const {dir, src} of mipmapTargets) {
    const targetDir = path.join(resDir, dir);
    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, {recursive: true});
    const sourceFile = fs.existsSync(src) ? src : icon512;
    fs.copyFileSync(sourceFile, path.join(targetDir, 'ic_launcher.png'));
    fs.copyFileSync(sourceFile, path.join(targetDir, 'ic_launcher_round.png'));
    fs.copyFileSync(
      fs.existsSync(iconMaskable) ? iconMaskable : sourceFile,
      path.join(targetDir, 'ic_launcher_foreground.png'),
    );
  }

  // Remove default Capacitor adaptive XML wrappers so our crisp wolf PNG icons render directly
  const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  if (fs.existsSync(anydpiDir)) {
    fs.rmSync(anydpiDir, {recursive: true, force: true});
  }

  console.log('Installed Howl wolf launcher icons across Android mipmap densities.');
}
