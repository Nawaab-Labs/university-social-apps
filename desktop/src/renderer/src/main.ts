import type { AppState, DesktopApi } from '../../shared/ipc'

declare global {
  interface Window {
    desktop: DesktopApi
  }
}

const root = document.getElementById('app')!
const api = window.desktop

type Child = Node | string

/** Build an element. Text goes in as text nodes only, never as HTML. */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string | boolean | ((event: Event) => void)>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'function') element.addEventListener(key.replace(/^on/, ''), value)
    else if (typeof value === 'boolean') {
      if (value) element.setAttribute(key, '')
    } else if (value !== undefined) element.setAttribute(key, value)
  }
  element.append(...children)
  return element
}

/** Typed values stay in the page only until they are sent; they are never kept in state. */
let draftUsn = ''
let notice: { text: string; bad: boolean } | null = null

function say(text: string, bad = false): void {
  notice = { text, bad }
  void refresh()
}

function chromeScreen(state: AppState): HTMLElement {
  return h(
    'div',
    { class: 'centre' },
    h('h1', {}, 'Google Chrome is needed'),
    h(
      'p',
      { class: 'muted' },
      'Better University reads your records through the Google Chrome installed on this computer. Install Chrome, then come back.',
    ),
    h(
      'div',
      { class: 'row', style: 'justify-content:center' },
      h('button', { class: 'primary', onclick: () => void api.openChromeDownload() }, 'Download Chrome'),
      h('button', { onclick: () => void refresh() }, 'Check again'),
    ),
    h('p', { class: 'muted', style: 'margin-top:18px' }, `Version ${state.appVersion}`),
  )
}

function chromeCard(state: AppState): HTMLElement {
  if (!state.chrome.found) return h('div')
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Google Chrome'),
    h('p', {}, h('span', { class: 'pill ok' }, 'Found'), ' ', h('code', {}, state.chrome.path)),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          disabled: state.chromeRunning,
          onclick: async () => {
            const result = await api.chromeSmokeTest()
            if (!result.ok) say(result.message, true)
            else say(`Chrome ${result.chromeVersion} opened a blank page. You can close it.`)
          },
        },
        state.chromeRunning ? 'Chrome is open' : 'Open Chrome (test)',
      ),
      h('span', { class: 'muted' }, 'Opens a blank page. Nothing is sent anywhere.'),
    ),
  )
}

function signInCard(state: AppState): HTMLElement {
  const card = h('section', { class: 'card' }, h('h2', {}, 'College portal sign-in'))
  if (!state.secureStorageAvailable) {
    card.append(
      h('p', {}, h('span', { class: 'pill bad' }, 'No keychain')),
      h(
        'p',
        { class: 'muted' },
        'This computer has no keychain the app can use, so it will not keep your password. On Linux, install and unlock GNOME Keyring or KWallet.',
      ),
    )
    return card
  }
  if (state.credentials.saved) {
    card.append(
      h('p', {}, h('span', { class: 'pill ok' }, 'Saved'), ` Signed in as ${state.credentials.usn}. The password is in your keychain.`),
      h('button', { onclick: () => void api.clearCredentials() }, 'Remove from this computer'),
    )
    return card
  }
  const usn = h('input', { name: 'usn', autocomplete: 'off', spellcheck: 'false', value: draftUsn })
  usn.value = draftUsn
  usn.addEventListener('input', () => (draftUsn = usn.value))
  const password = h('input', { name: 'password', type: 'password', autocomplete: 'off' })
  card.append(
    h('p', { class: 'muted' }, 'Kept encrypted by your operating system. It never leaves this computer.'),
    h('label', {}, 'USN', usn),
    h('label', {}, 'Portal password', password),
    h(
      'button',
      {
        class: 'primary',
        onclick: async () => {
          const result = await api.saveCredentials({ usn: usn.value, password: password.value })
          password.value = ''
          if (result.ok) draftUsn = ''
          say(result.ok ? 'Saved to your keychain.' : result.message, !result.ok)
        },
      },
      'Save',
    ),
  )
  return card
}

function dataCard(state: AppState): HTMLElement {
  const lines = (Object.entries(state.stored) as [string, string | null][]).map(([name, at]) =>
    h('p', { class: 'muted' }, `${name.replace('_', ' ')}: `, at ? `stored ${new Date(at).toLocaleString()}` : 'nothing yet'),
  )
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Your records'),
    ...lines,
    h('p', { class: 'muted' }, 'Refreshing your records from the portal arrives in a later version.'),
  )
}

function homeScreen(state: AppState): HTMLElement {
  return h(
    'div',
    {},
    h('h1', {}, 'Better University'),
    h('p', { class: 'muted' }, `Desktop app ${state.appVersion}. It lives in your menu bar or tray; closing this window keeps it running.`),
    chromeCard(state),
    signInCard(state),
    dataCard(state),
    h('p', { class: notice?.bad ? 'message bad' : 'message' }, notice?.text ?? ''),
  )
}

function render(state: AppState): void {
  root.replaceChildren(state.chrome.found ? homeScreen(state) : chromeScreen(state))
}

async function refresh(): Promise<void> {
  render(await api.getState())
}

api.onStateChanged(render)
void refresh()
