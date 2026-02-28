# Minimal Electron Browser: Concept

## Vision
A completely keyboard-centric, distraction-free browser powered by Electron. The primary philosophy is that the browser should get out of the way, displaying web pages as natively and cleanly as possible. All browser UI elements (omnibar, tab switching) are ephemeral overlays that appear only when requested via hotkeys, immediately disappearing after an action is taken.

## Core Principles
1. **Keyboard-First Navigation**
   - Driven entirely by hotkeys (`Cmd+T`, `Ctrl+Tab` / `Cmd+P`, `Cmd+W`).
   - No permanent tab bar, address bar, or sidebars. The screen is 100% dedicated to the web page content.
   
2. **Ephemeral UI Overlays**
   - All interactions with the browser application itself occur through transparent or localized UI widgets (floating menus) rendered on top of the web content.
   - When not in use, these UI overlays are completely hidden, consuming no screen real estate.

3. **Native Feel & Minimal Injection**
   - To preserve rendering performance and avoid compatibility issues with websites, injection into the actual web pages (e.g., content scripts modifying DOM) is strongly discouraged.
   - Browser UI is strictly separated from page content using Electron's native composition tools, ensuring stability and a pure browsing experience.

## Key Actions & Flow
*   **Spawn Omnibar (`Cmd+T`)**
    *   **Action:** Spawns a floating menu overlay in the center of the window.
    *   **Role:** Acts as the classic "Omnibar," accepting URLs, search queries, or user aliases.
    *   **Result:** Upon submission, opens a new page *in parallel* within the same main window, switching focus to it.
*   **Tab Switcher (`Ctrl+Tab` or `Cmd+P`)**
    *   **Action:** Spawns a floating vertical list menu overlay.
    *   **Role:** Displays a list of currently open tabs/pages, allowing the user to filter via fuzzy search and select one to switch to.
    *   **Result:** Brings the selected page to the foreground.
*   **Close Tab (`Cmd+W`)**
    *   **Action:** Closes the currently active tab/page and falls back to the previously active tab (or an empty state if no tabs remain).

## The "Floating Menu" Component
The browser relies on a highly reusable, centralized "Floating Menu" component.
*   **Placement:** Centered horizontally and vertically (or slightly offset towards the top, similar to macOS Spotlight or Raycast).
*   **Styling:** Minimalist, perhaps utilizing a glassmorphic effect with a subtle shadow to separate it from the chaotic content of underlying web pages.
*   **Engine:** Powered by a fuzzy search library (like `fuse.js`). It matches against URLs, open tab titles, history, and a predefined list of user aliases.
