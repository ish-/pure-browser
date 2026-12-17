import { createSignal, onMount, Show } from 'solid-js';
import type { AuthPromptInfo } from '../../../preload/preload-ui';
import './AuthPrompt.css';

/**
 * Sign-in prompt for HTTP authentication of the active tab's page (UiMode 'auth', see
 * src/main/httpAuth.ts). Return signs in; Escape, Cancel or a click on the backdrop hide the
 * overlay, which cancels the request: the page then shows the server's 401 response.
 */
export function AuthPrompt(props: { request: AuthPromptInfo }) {
  let usernameInput!: HTMLInputElement;
  const [username, setUsername] = createSignal('');
  const [password, setPassword] = createSignal('');

  onMount(() => usernameInput.focus());

  const submit = (e: Event) => {
    e.preventDefault();
    window.browserAPI.authSubmit(username(), password());
  };

  return (
    <form class="AuthPrompt" onSubmit={submit} autocomplete="off">
      <div class="AuthPrompt__title">{props.request.isProxy ? 'Sign in to the proxy' : 'Sign in'}</div>
      <div class="AuthPrompt__origin">{props.request.origin}</div>
      <Show when={props.request.realm}>
        <div class="AuthPrompt__realm">{props.request.isProxy ? 'The proxy says' : 'The site says'}: “{props.request.realm}”</div>
      </Show>
      <Show when={props.request.retry}>
        <div class="AuthPrompt__note --error">The username or password was not accepted.</div>
      </Show>
      <Show when={props.request.insecure}>
        <div class="AuthPrompt__note">Your connection to this site is not private: the password is sent unencrypted.</div>
      </Show>
      <input
        ref={usernameInput}
        class="AuthPrompt__input"
        placeholder="Username"
        spellcheck={false}
        value={username()}
        onInput={(e) => setUsername(e.currentTarget.value)}
      />
      <input
        class="AuthPrompt__input"
        type="password"
        placeholder="Password"
        value={password()}
        onInput={(e) => setPassword(e.currentTarget.value)}
      />
      <div class="AuthPrompt__actions">
        <button type="button" class="AuthPrompt__button" onClick={() => window.browserAPI.hideUi()}>Cancel</button>
        <button type="submit" class="AuthPrompt__button --primary">Sign In</button>
      </div>
    </form>
  );
}
