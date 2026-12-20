import { createSignal } from 'solid-js';
import { CommandId, KeyBindings, commandAccelerator, setKeyBindings } from '@/shared/commands';

/**
 * The user's hotkeys in this renderer (overlay or browser:// page): read from the main process
 * (src/main/keyBindings.ts) when the page starts and again on every change, so everything that
 * shows a command's keys follows a rebinding at once. Read keys with `accelerator`, which a
 * component's JSX or memo re-runs when they change.
 */

const isMac = navigator.platform.startsWith('Mac');
const [version, setVersion] = createSignal(0);

function apply(bindings: KeyBindings | undefined) {
  setKeyBindings(bindings ?? {});
  setVersion((v) => v + 1);
}

let started = false;

/** Called once by src/renderer/index.tsx. */
export function startKeyBindings() {
  const api = window.browserAPI;
  if (started || !api?.keyBindingsGet) return;
  started = true;
  api.onKeyBindingsChanged?.(apply);
  api.keyBindingsGet().then(apply, () => {});
}

/** A command's keys on this platform with the user's bindings; undefined for none. Reactive. */
export function accelerator(id: CommandId): string | undefined {
  version();
  return commandAccelerator(id, isMac);
}
