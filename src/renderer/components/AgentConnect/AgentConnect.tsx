import { Component, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { Bot, Check, Copy } from 'lucide-solid';
import type { AgentConnectInfo } from '../../../preload/preload-ui';
import { commandAccelerator } from '../../../shared/commands';
import { Keys } from '../Hotkeys/Hotkeys';
import { isMac } from '../Hotkeys/hotkeyGroups';
import './AgentConnect.css';

/*
 * How to connect an AI agent over MCP, on browser://home (docs/AGENT_MCP.md).
 * The main process builds the command, since only it knows where bin/sygn-mcp.cjs
 * is and whether this profile is the default one (src/main/mcpServer.ts, agentConnectInfo).
 */

const COPIED_MS = 1500;

export const AgentConnect: Component = () => {
  // Undefined until the first answer: nothing is drawn that might change a moment later
  const [info, setInfo] = createSignal<AgentConnectInfo>();
  const [copied, setCopied] = createSignal(false);
  const shareKey = commandAccelerator('agent.shareTab', isMac);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  async function load() {
    try {
      setInfo(await window.browserAPI.agentConnectInfo());
    } catch (err) {
      console.warn('[AgentConnect] Failed to load the connect info', err);
    }
  }

  // The server may have failed or come up meanwhile
  const onFocus = () => void load();
  onMount(() => {
    window.addEventListener('focus', onFocus);
    void load();
  });
  onCleanup(() => {
    window.removeEventListener('focus', onFocus);
    clearTimeout(copiedTimer);
  });

  const copy = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => setCopied(false), COPIED_MS);
    } catch (err) {
      console.warn('[AgentConnect] Failed to copy', err);
    }
  };

  return (
    <Show when={info()}>
      {(info) => (
        <section class="AgentConnect">
          <h2 class="AgentConnect__title">AI agents (MCP)</h2>
          <div class="AgentConnect__card">
            <div class="AgentConnect__icon">
              <Bot size={18} />
            </div>
            <div class="AgentConnect__body">
              <p class="AgentConnect__lead">
                Claude Code and other MCP clients can read and control the tabs you share with them, and no others. To
                connect Claude Code:
              </p>
              <div class="AgentConnect__command">
                <code class="AgentConnect__code">{info().command}</code>
                <button class="AgentConnect__copy" title="Copy the command" onClick={() => void copy(info().command)}>
                  <Show when={copied()} fallback={<Copy size={13} />}>
                    <Check size={13} />
                  </Show>
                  {copied() ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p class="AgentConnect__note">
                <Show when={shareKey}>{(key) => <Keys accelerator={key()} />}</Show>
                <span>
                  shares the tab in front with the site it is on, or stops sharing it. An agent asks before it opens a
                  tab or goes to another site.
                </span>
              </p>
              <Show when={!info().listening}>
                <p class="AgentConnect__error">The MCP server is not running: {info().error}</p>
              </Show>
            </div>
          </div>
        </section>
      )}
    </Show>
  );
};
