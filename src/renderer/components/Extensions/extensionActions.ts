import type { BrowserActionState, ExtensionActionState } from '@/preload/preload-ui';

/** browserAction APIs take a session partition; '_self' is the overlay's own (default) session. */
export const PARTITION = '_self';

/** Per-tab action values (title, badge, popup) override the extension-wide ones. */
export function actionValue<K extends 'title' | 'popup' | 'text' | 'color' | 'iconModified'>(
  state: BrowserActionState,
  action: ExtensionActionState | undefined,
  key: K,
) {
  if (!action) return undefined;
  const tabId = state.activeTabId;
  const perTab = tabId !== undefined ? action.tabs?.[tabId]?.[key] : undefined;
  return perTab ?? action[key];
}

/**
 * Do what clicking an extension's toolbar button does: open its popup, as a window
 * below `anchor` (the overlay panel's top-left corner, in overlay coordinates), or
 * send the click to chrome.action.onClicked and close the overlay.
 */
export function runExtensionAction(extensionId: string, state: BrowserActionState, anchor: { x: number; y: number }) {
  const popup = actionValue(state, state.actions.find((a) => a.id === extensionId), 'popup');
  if (popup) {
    const anchorRect = { x: anchor.x, y: anchor.y - 5, width: 0, height: 0 };
    window.browserAPI?.extensionsOpenPopup(extensionId, popup, anchorRect, 'bottom right');
    return;
  }
  window.browserAction?.activate(PARTITION, {
    eventType: 'click',
    extensionId,
    tabId: state.activeTabId ?? -1,
    anchorRect: { x: 0, y: 0, width: 0, height: 0 },
  });
  window.browserAPI?.hideUi();
}
