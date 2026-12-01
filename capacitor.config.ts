const config = {
  appId: 'com.howl.homemessenger',
  appName: 'Howl',
  webDir: 'dist',
  server: {
    androidScheme: 'http',
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#0E1311',
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'disable',
    },
  },
} as const;

export default config;
