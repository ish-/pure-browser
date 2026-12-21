import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Plus } from 'lucide-solid';
import type { SpaceRowInfo } from '@/preload/preload-ui';
import type { CommandId } from '@/shared/commands';
import { SPACE_COLORS } from '@/shared/spaceColors';
import { commandKeysText } from '@/renderer/components/Hotkeys/hotkeyGroups';
import { PageKindIcon } from '@/renderer/components/PageKindIcon/PageKindIcon';
import './SpaceBar.css';

/*
 * The row of spaces at the top of the tab switcher (src/main/spaces.ts), as Arc's: a click shows a
 * space in this window (the switcher stays, with its tabs), "+" makes one and shows it, and the
 * right-click menu names, gives an emoji or a colour to, or deletes one. A named space shows its emoji, or the
 * first letter of its name; an unnamed one, transit, the icon of its active tab in grey. A dot
 * under a space says another window shows it: choosing it brings that window to the front. A space
 * with a colour has its icon tinted with it (--space-color), as its window's title bar and page
 * border are (windowControls.ts).
 */

/** The last character as the eye sees it: what was just typed or picked in the emoji panel. */
function lastGrapheme(text: string): string {
  let last = '';
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.trim())) last = segment;
  return last;
}

function tooltip(space: SpaceRowInfo): string {
  const tabs = `${space.tabCount} ${space.tabCount === 1 ? 'tab' : 'tabs'}`;
  const where = space.elsewhere ? ' · in another window' : '';
  const keys = space.number ? commandKeysText(`space.select${space.number}` as CommandId) : undefined;
  const what = space.name ?? `Unnamed space${space.activeTitle ? `: ${space.activeTitle}` : ''}`;
  return `${what} (${tabs}${where})${keys ? `  ${keys}` : ''}`;
}

function SpaceIcon(props: { space: SpaceRowInfo }) {
  const [failed, setFailed] = createSignal(false);
  return (
    <Show when={!props.space.icon} fallback={<span class="SpaceBar__emoji">{props.space.icon}</span>}>
      <Show
        when={!props.space.name}
        fallback={<span class="SpaceBar__letter">{[...props.space.name!][0]?.toUpperCase()}</span>}
      >
        <Show when={props.space.activeFavicon && !failed()} fallback={<PageKindIcon url={props.space.activeUrl ?? ''} size={14} />}>
          <img class="SpaceBar__favicon" src={props.space.activeFavicon} alt="" onError={() => setFailed(true)} />
        </Show>
      </Show>
    </Show>
  );
}

export interface SpaceBarProps {
  /** The space a tab row is dragged over (tabDrag.ts): it lights up as the drop target. */
  dropTarget?: string | null;
  /** The editor closed: the keyboard goes back to the search box. */
  onEditEnd?: () => void;
}

export function SpaceBar(props: SpaceBarProps) {
  const [spaces, setSpaces] = createSignal<SpaceRowInfo[]>([]);
  /** The space being named, and the field that has the keyboard. */
  const [editing, setEditing] = createSignal<{ id: string; field: 'name' | 'icon' } | null>(null);
  const [name, setName] = createSignal('');
  const [icon, setIcon] = createSignal('');
  let nameRef: HTMLInputElement | undefined;
  let iconRef: HTMLInputElement | undefined;

  onMount(() => {
    window.browserAPI?.spacesList().then(setSpaces, () => setSpaces([]));
    const off = window.browserAPI?.onSpacesUpdated?.(setSpaces);
    onCleanup(() => off?.());
  });

  const current = () => spaces().find((s) => s.current);

  const edit = (space: SpaceRowInfo, field: 'name' | 'icon') => {
    setName(space.name ?? '');
    setIcon(space.icon ?? '');
    setEditing({ id: space.id, field });
    requestAnimationFrame(() => {
      const input = field === 'name' ? nameRef : iconRef;
      input?.focus();
      input?.select();
      if (field === 'icon') window.browserAPI?.showEmojiPanel();
    });
  };

  const endEdit = (save: boolean) => {
    const e = editing();
    if (!e) return;
    setEditing(null);
    if (save) window.browserAPI?.spacesEdit(e.id, { name: name(), icon: icon() });
    props.onEditEnd?.();
  };

  const menu = async (space: SpaceRowInfo) => {
    const choice = await window.browserAPI?.showContextMenu([
      { id: 'name', label: space.name ? 'Rename…' : 'Name Space…' },
      { id: 'icon', label: 'Change Icon…' },
      {
        id: 'color',
        label: 'Color',
        submenu: [
          { id: 'color:', label: 'None', checked: !space.color },
          { type: 'separator' },
          ...SPACE_COLORS.map((c) => ({ id: `color:${c.hex}`, label: c.name, color: c.hex, checked: space.color === c.hex })),
        ],
      },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Space' },
    ]);
    if (choice === 'name' || choice === 'icon') edit(space, choice);
    else if (choice?.startsWith('color:')) window.browserAPI?.spacesEdit(space.id, { color: choice.slice('color:'.length) });
    else if (choice === 'delete') window.browserAPI?.spacesDelete(space.id);
  };

  /** The editor's own keys: none of them reach the switcher (its list) or App (Escape hides the overlay). */
  const editorKeys = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      endEdit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      endEdit(false);
    }
  };

  return (
    <Show
      when={!editing()}
      fallback={
        <div
          class="SpaceBar --editing"
          on:keydown={editorKeys}
          // Leaving the editor (a click elsewhere in the switcher) keeps what was typed.
          on:focusout={(e) => {
            const next = e.relatedTarget as Node | null;
            if (!next || !e.currentTarget.contains(next)) endEdit(true);
          }}
        >
          <input
            ref={iconRef}
            class="SpaceBar__icon-input"
            value={icon()}
            placeholder="🙂"
            title="An emoji: type one, or pick one from the panel"
            spellcheck={false}
            onInput={(e) => {
              const picked = lastGrapheme(e.currentTarget.value);
              setIcon(picked);
              e.currentTarget.value = picked;
            }}
            onDblClick={() => window.browserAPI?.showEmojiPanel()}
          />
          <input
            ref={nameRef}
            class="SpaceBar__name-input"
            value={name()}
            placeholder="Name: a named space stays when its window closes"
            spellcheck={false}
            maxLength={60}
            onInput={(e) => setName(e.currentTarget.value)}
          />
          <span class="SpaceBar__hint">Enter to save · Esc to cancel</span>
        </div>
      }
    >
      <div class="SpaceBar">
        <For each={spaces()}>
          {(space) => (
            <button
              type="button"
              data-space-id={space.id}
              class={`SpaceBar__space ${space.current ? '--current' : ''} ${space.name ? '' : '--unnamed'} ${space.color ? '--colored' : ''} ${props.dropTarget === space.id ? '--drop' : ''}`}
              style={space.color ? { '--space-color': space.color } : undefined}
              title={tooltip(space)}
              // Keeps the keyboard in the search box
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (!space.current) window.browserAPI?.spacesShow(space.id);
              }}
              onDblClick={() => edit(space, 'name')}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void menu(space);
              }}
            >
              <SpaceIcon space={space} />
              <Show when={space.elsewhere}>
                <span class="SpaceBar__elsewhere" />
              </Show>
            </button>
          )}
        </For>
        <button
          type="button"
          class="SpaceBar__add"
          title="New space"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => window.browserAPI?.spacesNew()}
        >
          <Plus size={16} />
        </button>
        <Show when={current()}>
          {(space) => (
            <button
              type="button"
              class={`SpaceBar__title ${space().name ? '' : '--unnamed'}`}
              title={space().name ? 'Rename this space' : 'Name this space: a named space stays when its window closes'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => edit(space(), 'name')}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void menu(space());
              }}
            >
              {space().name ?? 'Unnamed space'}
            </button>
          )}
        </Show>
      </div>
    </Show>
  );
}
