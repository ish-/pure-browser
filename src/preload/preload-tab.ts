import { ipcRenderer } from 'electron';

// Minimal preload for tabs. Currently just testing ground.
document.addEventListener('DOMContentLoaded', () => {
    // We can extract title/favicon here later if needed
    // However, Main Process can also extract title.
});
