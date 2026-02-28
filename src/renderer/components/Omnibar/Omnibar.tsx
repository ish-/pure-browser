import { createSignal, onMount, onCleanup, createEffect } from 'solid-js';
import { Search } from 'lucide-solid';
import './Omnibar.css';

export function Omnibar(props: { initialUrl?: string, intent?: 'new-tab' | 'current-tab' }) {
  const [inputUrl, setInputUrl] = createSignal(props.initialUrl || '');
  let inputRef: HTMLInputElement | undefined;

  onMount(() => {
    createEffect(() => {
      const url = props.initialUrl || '';
      setInputUrl(url);
      
      if (inputRef) {
        // Use a small delay to ensure the browser has finished DOM updates and default focus handling
        setTimeout(() => {
          inputRef?.focus();
          if (url) {
            inputRef?.select();
          }
        }, 0);
      }
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        const val = inputUrl().trim();
        if (val && window.browserAPI) {
          let finalUrl = val;

          if (/^https?:\/\//i.test(val) || /^file:\/\//i.test(val)) {
            finalUrl = val;
          } else if (val.includes(' ')) {
            finalUrl = `https://www.google.com/search?q=${encodeURIComponent(val)}`;
          } else if (val.startsWith('localhost') || /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(val)) {
            finalUrl = `http://${val}`;
          } else if (val.includes('.')) {
            finalUrl = `https://${val}`;
          } else {
            finalUrl = `https://www.google.com/search?q=${encodeURIComponent(val)}`;
          }

          // Send to main process based on intent
          if (props.intent === 'current-tab') {
             window.browserAPI.navigateActiveTab(finalUrl);
          } else {
             window.browserAPI.openUrl(finalUrl);
          }
          
          // UI will be hidden by Main process, but clear input anyway
          setInputUrl('');
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    onCleanup(() => window.removeEventListener('keydown', handleKeyDown));
  });

  return (
    <div class="Omnibar">
      <div class="Omnibar__container">
        <Search class="Omnibar__icon" size={20} />
        <input
          ref={inputRef}
          type="text"
          class="Omnibar__input"
          placeholder="Search or type a URL..."
          value={inputUrl()}
          onInput={(e) => setInputUrl(e.currentTarget.value)}
        />
      </div>
    </div>
  );
}
