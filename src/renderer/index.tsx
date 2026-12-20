import { render } from 'solid-js/web';
import { App } from './App';
import { startKeyBindings } from './keyBindings';
import './index.css';

// The user's hotkeys, for every page that shows them
startKeyBindings();

const root = document.getElementById('root');

if (import.meta.env.DEV && !(root instanceof HTMLElement)) {
  throw new Error(
    'Root element not found. Did you forget to add it to your index.html? Or maybe the id prop got misspelled?',
  );
}

const hash = window.location.hash;

if (
  hash.startsWith('#/home') ||
  hash.startsWith('#/settings') ||
  hash.startsWith('#/downloads') ||
  hash.startsWith('#/extensions') ||
  hash.startsWith('#/site-settings')
) {
  // Internal browser:// page – render standalone (not as overlay)
  // Override the transparent/pointer-events-none styles on #root
  root!.style.pointerEvents = 'auto';
  root!.style.justifyContent = 'stretch';
  root!.style.alignItems = 'stretch';

  if (hash.startsWith('#/home')) {
    import('./components/Home/Home').then(({ Home }) => {
      render(() => <Home />, root!);
    });
  } else if (hash.startsWith('#/downloads')) {
    import('./components/Downloads/Downloads').then(({ Downloads }) => {
      render(() => <Downloads />, root!);
    });
  } else if (hash.startsWith('#/site-settings')) {
    import('./components/SiteSettings/SiteSettings').then(({ SiteSettings }) => {
      render(() => <SiteSettings />, root!);
    });
  } else if (hash.startsWith('#/extensions')) {
    import('./components/ExtensionsPage/ExtensionsPage').then(({ ExtensionsPage }) => {
      render(() => <ExtensionsPage />, root!);
    });
  } else {
    import('./components/Settings/Settings').then(({ Settings }) => {
      render(() => <Settings />, root!);
    });
  }
} else {
  // Overlay UI (omnibar, tab-switcher, history)
  render(() => <App />, root!);
}
