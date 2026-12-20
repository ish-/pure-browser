import { Component, For, Show } from 'solid-js';
import { hotkeyGroups, formatAccelerator } from './hotkeyGroups';
import './Hotkeys.css';

/** One key combination as keycaps; also used outside the cheat sheet (AgentConnect). */
export const Keys: Component<{ accelerator: string }> = (props) => (
  <span class="Hotkeys__combo">
    <For each={formatAccelerator(props.accelerator)}>
      {(key) => <kbd class="Hotkeys__key">{key}</kbd>}
    </For>
  </span>
);

/** Cheat sheet of every shortcut, grouped. The list itself lives in hotkeyGroups.ts. */
export const Hotkeys: Component = () => (
  <div class="Hotkeys">
    <For each={hotkeyGroups()}>
      {(group) => (
        <section class="Hotkeys__group">
          <h2 class="Hotkeys__title">{group.title}</h2>
          <For each={group.items}>
            {(item) => (
              <div class="Hotkeys__row">
                <span class="Hotkeys__label" classList={{ '--main': !!item.main }}>{item.label}</span>
                <span class="Hotkeys__keys">
                  <Show when={item.gesture}>
                    <span class="Hotkeys__gesture">{item.gesture}</span>
                  </Show>
                  <For each={item.keys}>
                    {(accelerator, i) => (
                      <>
                        <Show when={i() > 0}>
                          <span class="Hotkeys__sep">/</span>
                        </Show>
                        <Keys accelerator={accelerator} />
                      </>
                    )}
                  </For>
                </span>
              </div>
            )}
          </For>
        </section>
      )}
    </For>
  </div>
);
