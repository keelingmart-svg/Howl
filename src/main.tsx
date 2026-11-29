import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import {ThemeProvider} from './hooks/useTheme.tsx';
import './index.css';

// Register PWA service worker for Android & Windows 11 standalone installability
registerSW({immediate: true});

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <App />
  </ThemeProvider>,
);
