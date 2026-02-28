# Minimal Electron Browser: Architecture

## High-Level Architecture

The architecture relies heavily on the clean separation of concerns mandated by Electron, utilizing Main and Renderer processes to isolate the browser's chrome (UI overlays) from the web content.

### 1. Main Process (The Orchestrator)
The Main process is the heart of the browser. It handles:
*   **Window Management:** Creates the primary `BrowserWindow`.
*   **State Management:** Maintains an internal state dictating which tabs (pages) are open, their URLs, and which one is active.
*   **Hotkey Interception:** Listens for `Cmd+T`, `Cmd+P`, `Ctrl+Tab`, and `Cmd+W` using local application menu shortcuts (to avoid stealing global OS shortcuts when the browser isn't focused).
*   **View Composition:** Dynamically attaches, removes, hides, and resizes native views (`WebContentsView`) onto the main `BrowserWindow`.
*   **IPC Routing:** Facilitates communication between the "Floating Menu" UI overlay and the web pages (e.g., taking an input URL from the menu renderer and telling a web view to navigate to it).

### 2. UI Overlay Renderer (Browser Chrome)
This is a small, lightweight internal web application (e.g., built with React, Vue, or Vanilla JS + Tailwind) running in a restricted, transparent overlay.
*   **Role:** Renders the Floating Menu (Omnibar, Tab Switcher).
*   **Interactivity:** Listens for keyboard navigation (up/down arrows) and selection (Enter) within its own bounds.
*   **Communication:** Relays user input (e.g., "Open URL: https://example.com" or "Switch to Tab ID: 3") to the Main Process via standard `contextBridge` IPC APIs.

### 3. Web Views (The "Tabs")
These are independent instances displaying user-requested websites. They run standard web content without any heavy DOM injection from our application.
*   Composed directly over the root `BrowserWindow`.
*   Handled securely with `contextIsolation` and `sandbox` enabled to ensure websites cannot escape into the Node.js environment.

## Data Flow (Example: Opening a new tab)
1. **User presses `Cmd+T`.**
2. **Main Process** intercepts the keystroke.
3. **Main Process** makes the "Floating Menu" overlay visible and focuses it, placing it into "Omnibar" mode.
4. **User types `github.com` and hits Enter.**
5. **Renderer (Floating Menu)** sends an IPC message: `IPC.send('omnibar-submit', 'https://github.com')`.
6. **Main Process** receives the message. It immediately hides the Floating Menu overlay.
7. **Main Process** instantiates a new `WebContentsView`, loads the URL, and attaches it to the main `BrowserWindow`, bringing it to the front.
