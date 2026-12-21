import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Plus, X } from 'lucide-solid';
import type { ContextMenuItem, SpaceRowInfo } from '@/preload/preload-ui';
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
 * border are (windowControls.ts): one of SPACE_COLORS from the menu, or any from the editor's
 * colour field (Custom…), which shows it live while the system's picker is open. Icons are dragged
 * sideways to reorder the spaces (spaces:move),
 * with pointer events as the tab rows are (tabDrag.ts): the row captures the pointer.
 */

/** How far the pointer moves sideways before a press on an icon becomes a drag, not a click. */
const DRAG_THRESHOLD_PX = 4;
/** A dropped order shows until main's new list arrives, at most this long. */
const DROPPED_MAX_MS = 1000;
/** The colour picked in the editor goes to main at most this often, to be seen live. Not requestAnimationFrame: none in an occluded window. */
const COLOR_PREVIEW_MS = 40;
/** The colour field's value while the space has none: an input of type color always holds one. */
const NO_COLOR_VALUE = '#7c828d';

/** Editor fields: the name, the emoji, the colour. */
type EditField = 'name' | 'icon' | 'color';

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

/** The menu's Custom… item: checked, with its swatch, when the space's colour is none of SPACE_COLORS. */
function customItem(space: SpaceRowInfo): ContextMenuItem {
  const custom = !!space.color && !SPACE_COLORS.some((c) => c.hex === space.color);
  return { id: 'custom-color', label: 'Custom…', checked: custom, color: custom ? space.color : undefined };
}

export function SpaceBar(props: SpaceBarProps) {
  const [spaces, setSpaces] = createSignal<SpaceRowInfo[]>([]);
  /** The space being named, and the field that has the keyboard. */
  const [editing, setEditing] = createSignal<{ id: string; field: EditField } | null>(null);
  const [name, setName] = createSignal('');
  const [icon, setIcon] = createSignal('');
  /** `#rrggbb`, or '' for none; sent to main as it changes (preview), so the window shows it at once. */
  const [color, setColor] = createSignal('');
  /** The colour when the editor opened: Escape puts it back. */
  let colorAtStart = '';
  let pendingColor: string | null = null;
  let colorTimer: ReturnType<typeof setTimeout> | undefined;
  let nameRef: HTMLInputElement | undefined;
  let iconRef: HTMLInputElement | undefined;
  let colorRef: HTMLInputElement | undefined;
  let barRef: HTMLDivElement | undefined;

  /** An icon being dragged: the order shown meanwhile, and whether it was dropped. */
  const [drag, setDrag] = createSignal<{ id: string; order: string[]; dropped?: boolean } | null>(null);
  let press: { id: string; x: number; pointerId: number } | null = null;
  let clickSuppressed = false;
  let droppedTimer: ReturnType<typeof setTimeout> | undefined;

  const listed = (list: SpaceRowInfo[]) => {
    setSpaces(list);
    if (drag()?.dropped) {
      clearTimeout(droppedTimer);
      setDrag(null);
    }
  };

  onMount(() => {
    window.browserAPI?.spacesList().then(listed, () => setSpaces([]));
    const off = window.browserAPI?.onSpacesUpdated?.(listed);
    onCleanup(() => off?.());
  });

  /** The spaces as the row shows them: while an icon is dragged, in the order the drag shows. */
  const shown = () => {
    const d = drag();
    if (!d) return spaces();
    const byId = new Map(spaces().map((s) => [s.id, s]));
    return d.order.flatMap((id) => byId.get(id) ?? []);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId || drag()?.dropped) return;
    let d = drag();
    if (!d) {
      if (Math.abs(e.clientX - press.x) < DRAG_THRESHOLD_PX) return;
      d = { id: press.id, order: spaces().map((s) => s.id) };
      try {
        barRef?.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is gone */
      }
    }
    // Its place: after every other icon whose middle the pointer has passed
    let index = 0;
    for (const tile of Array.from(barRef?.querySelectorAll<HTMLElement>('[data-space-id]') ?? [])) {
      if (tile.dataset.spaceId === d.id) continue;
      const r = tile.getBoundingClientRect();
      if (e.clientX > r.left + r.width / 2) index++;
    }
    const order = d.order.filter((id) => id !== d!.id);
    order.splice(index, 0, d.id);
    if (drag() !== d || order.some((id, i) => id !== d!.order[i])) setDrag({ ...d, order });
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return;
    press = null;
    const d = drag();
    if (!d || d.dropped) return;
    // The click that ends a drag is no click on an icon.
    clickSuppressed = true;
    setTimeout(() => (clickSuppressed = false));
    const from = spaces().map((s) => s.id);
    if (d.order.every((id, i) => id === from[i])) return void setDrag(null);
    setDrag({ ...d, dropped: true });
    clearTimeout(droppedTimer);
    droppedTimer = setTimeout(() => setDrag(null), DROPPED_MAX_MS);
    window.browserAPI?.spacesMove(d.id, d.order[d.order.indexOf(d.id) + 1] ?? null);
  };

  const onPointerCancel = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return;
    press = null;
    if (!drag()?.dropped) setDrag(null);
  };

  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  onCleanup(() => {
    clearTimeout(droppedTimer);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
  });

  const current = () => spaces().find((s) => s.current);

  const edit = (space: SpaceRowInfo, field: EditField) => {
    setName(space.name ?? '');
    setIcon(space.icon ?? '');
    setColor(space.color ?? '');
    colorAtStart = space.color ?? '';
    setEditing({ id: space.id, field });
    // Not requestAnimationFrame: the picker needs the user activation of the right-click, which
    // lasts a few seconds, and a frame may be late.
    setTimeout(() => {
      const input = field === 'name' ? nameRef : field === 'icon' ? iconRef : colorRef;
      input?.focus();
      if (field !== 'color') input?.select();
      if (field === 'icon') window.browserAPI?.showEmojiPanel();
      if (field === 'color') {
        try {
          colorRef?.showPicker();
        } catch {
          // No user activation left (the menu stayed open long): a click on the field opens it.
        }
      }
    });
  };

  const sendColor = () => {
    clearTimeout(colorTimer);
    colorTimer = undefined;
    const c = pendingColor;
    pendingColor = null;
    const e = editing();
    if (c !== null && e) window.browserAPI?.spacesEdit(e.id, { color: c });
  };

  /** A colour picked or cleared in the editor: shown at once in the window (title bar, page border). */
  const previewColor = (hex: string) => {
    setColor(hex);
    pendingColor = hex;
    colorTimer ??= setTimeout(sendColor, COLOR_PREVIEW_MS);
  };

  const endEdit = (save: boolean) => {
    const e = editing();
    if (!e) return;
    if (save) sendColor();
    clearTimeout(colorTimer);
    colorTimer = undefined;
    pendingColor = null;
    setEditing(null);
    if (save) window.browserAPI?.spacesEdit(e.id, { name: name(), icon: icon(), color: color() });
    else if (color() !== colorAtStart) window.browserAPI?.spacesEdit(e.id, { color: colorAtStart });
    props.onEditEnd?.();
  };
  onCleanup(() => clearTimeout(colorTimer));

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
          { type: 'separator' },
          customItem(space),
        ],
      },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Space' },
    ]);
    if (choice === 'name' || choice === 'icon') edit(space, choice);
    else if (choice === 'custom-color') edit(space, 'color');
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
          // Leaving the editor (a click elsewhere in the switcher) keeps what was typed. The window
          // losing the focus (the system's colour picker, another app) leaves it open.
          on:focusout={(e) => {
            const next = e.relatedTarget as Node | null;
            if (next && e.currentTarget.contains(next)) return;
            if (!document.hasFocus()) return;
            endEdit(true);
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
          <span class={`SpaceBar__color ${color() ? '' : '--none'}`}>
            <input
              ref={colorRef}
              type="color"
              class="SpaceBar__color-input"
              value={color() || NO_COLOR_VALUE}
              title={color() ? `Color ${color()}: click to pick another` : 'No color: click to pick one'}
              onInput={(e) => previewColor(e.currentTarget.value)}
            />
          </span>
          <Show when={color()}>
            <button
              type="button"
              class="SpaceBar__color-clear"
              title="No color"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => previewColor('')}
            >
              <X size={12} />
            </button>
          </Show>
          <span class="SpaceBar__hint">Enter to save · Esc to cancel</span>
        </div>
      }
    >
      <div ref={barRef} class={`SpaceBar ${drag() && !drag()!.dropped ? '--reordering' : ''}`}>
        <For each={shown()}>
          {(space) => (
            <button
              type="button"
              data-space-id={space.id}
              class={`SpaceBar__space ${space.current ? '--current' : ''} ${space.name ? '' : '--unnamed'} ${space.color ? '--colored' : ''} ${props.dropTarget === space.id ? '--drop' : ''} ${drag()?.id === space.id ? '--dragging' : ''}`}
              style={space.color ? { '--space-color': space.color } : undefined}
              title={tooltip(space)}
              // Keeps the keyboard in the search box
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (e.button === 0 && !drag()) press = { id: space.id, x: e.clientX, pointerId: e.pointerId };
              }}
              onClick={() => {
                if (!clickSuppressed && !space.current) window.browserAPI?.spacesShow(space.id);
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
