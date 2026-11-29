import type { AcademicHistory, Academics, FeeProfile } from '../../shared/datasets'
import type { AppState, DesktopApi, LastScrape, ScrapeStatus, SecondFactorType, StepId, StepProgress, StoredResults } from '../../shared/ipc'

declare global {
  interface Window {
    desktop: DesktopApi
  }
}

const root = document.getElementById('app')!
const api = window.desktop

type Child = Node | string | null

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
  add(element, ...children)
  return element
}

/** Append, skipping the nulls that stand for "nothing here". */
function add(parent: HTMLElement, ...children: Child[]): void {
  parent.append(...children.filter((child): child is Node | string => child !== null))
}

// ---- what the student has typed but not yet sent ------------------------------
// Kept only until it is sent (and cleared then); never stored.
const draft = { usn: '', dob: '', factorType: 'father_mobile' as SecondFactorType, factorValue: '', code: '', feeProfile: false }
let notice: { text: string; bad: boolean } | null = null
let results: StoredResults | null = null
let resultsKey = ''
let lastState: AppState | null = null

function say(text: string, bad = false): void {
  notice = { text, bad }
  if (lastState) render(lastState)
}

function time(iso: string): string {
  return new Date(iso).toLocaleString()
}

// ---- screens ---------------------------------------------------------------------

function chromeScreen(state: AppState): HTMLElement {
  return h(
    'div',
    { class: 'centre' },
    h('h1', {}, 'Google Chrome is needed'),
    h(
      'p',
      { class: 'muted' },
      'Better University reads your records through the Google Chrome installed on this computer. Install Chrome from google.com/chrome, then come back.',
    ),
    h(
      'div',
      { class: 'row centre-row' },
      h('button', { class: 'primary', onclick: () => void api.openChromeDownload() }, 'Download Chrome'),
      h('button', { onclick: () => void api.getState().then(render) }, 'Check again'),
    ),
    h('p', { class: 'muted spaced' }, `Version ${state.appVersion}`),
  )
}

const FACTOR_LABELS: Record<SecondFactorType, string> = {
  father_mobile: "Father's mobile number",
  mother_mobile: "Mother's mobile number",
  abc_id: 'ABC ID',
}

function setupCard(state: AppState): HTMLElement {
  const card = h('section', { class: 'card' }, h('h2', {}, 'Your portal details'))
  if (!state.secureStorageAvailable) {
    card.append(
      h('p', {}, h('span', { class: 'pill bad' }, 'No keychain')),
      h(
        'p',
        { class: 'muted' },
        'This computer has no keychain the app can use, so it will not keep your details. On Linux, install and unlock GNOME Keyring or KWallet.',
      ),
    )
    return card
  }
  const usn = h('input', { name: 'usn', autocomplete: 'off', spellcheck: 'false', value: draft.usn })
  usn.addEventListener('input', () => (draft.usn = usn.value))
  const dob = h('input', { name: 'dob', type: 'date', value: draft.dob })
  dob.addEventListener('input', () => (draft.dob = dob.value))
  const factorType = h('select', { name: 'factor-type' })
  for (const [value, label] of Object.entries(FACTOR_LABELS)) {
    factorType.append(h('option', { value, ...(draft.factorType === value ? { selected: true } : {}) }, label))
  }
  factorType.addEventListener('change', () => (draft.factorType = factorType.value as SecondFactorType))
  const factorValue = h('input', { name: 'factor-value', type: 'password', inputmode: 'numeric', autocomplete: 'off', value: draft.factorValue })
  factorValue.addEventListener('input', () => (draft.factorValue = factorValue.value))

  card.append(
    h('p', { class: 'muted' }, 'The portal asks for these when you sign in. They are kept encrypted by your operating system and never leave this computer.'),
    h('label', {}, 'USN', usn),
    h('label', { class: 'dob' }, 'Date of birth', dob),
    h('label', {}, 'Second factor', factorType),
    h('label', {}, 'Digits for the second factor', factorValue),
    h(
      'button',
      {
        class: 'primary',
        onclick: async () => {
          const [yyyy = '', mm = '', dd = ''] = draft.dob.split('-')
          const result = await api.saveCredentials({
            usn: draft.usn,
            dob: { dd, mm, yyyy },
            secondFactor: { type: draft.factorType, value: draft.factorValue },
          })
          if (result.ok) Object.assign(draft, { usn: '', dob: '', factorValue: '' })
          say(result.ok ? 'Saved to your keychain.' : result.message, !result.ok)
        },
      },
      'Save',
    ),
  )
  return card
}

const STEP_LABELS: Record<StepId, string> = {
  login: 'Signing in to the portal',
  fee_profile: 'Fee profile',
  academics: 'Attendance and CIE marks',
  academic_history: 'Exam history (SGPA and CGPA)',
}

const STEP_MARKS: Record<StepProgress['state'], string> = {
  pending: '·',
  running: '…',
  done: '✓',
  failed: '✗',
  skipped: '–',
}

function stepList(steps: StepProgress[]): HTMLElement {
  return h(
    'ul',
    { class: 'steps' },
    ...steps.map((step) => {
      const count = step.state === 'running' && step.total ? ` (${step.done ?? 0} of ${step.total})` : ''
      return h(
        'li',
        { class: step.state === 'failed' ? 'step-failed' : step.state === 'done' ? 'step-done' : '' },
        h('span', { class: 'step-mark' }, STEP_MARKS[step.state]),
        `${STEP_LABELS[step.id]}${count}`,
      )
    }),
  )
}

function codeBox(status: Extract<ScrapeStatus, { phase: 'running' }>): HTMLElement | null {
  const prompt = status.securityCode
  if (!prompt) return null
  const input = h('input', { name: 'code', autocomplete: 'off', spellcheck: 'false', maxlength: '12', value: draft.code })
  input.addEventListener('input', () => (draft.code = input.value))
  const send = async (): Promise<void> => {
    const result = await api.submitSecurityCode(draft.code)
    if (result.ok) draft.code = ''
    say(result.ok ? 'Sent to the portal.' : result.message, !result.ok)
  }
  input.addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Enter') void send()
  })
  return h(
    'div',
    { class: 'code-box', role: 'group', 'aria-label': 'Security code' },
    h('h2', {}, 'Type the code from the portal'),
    prompt.attempt > 1
      ? h('p', { class: 'danger' }, `The portal did not accept that code. Try the new one (try ${prompt.attempt} of ${prompt.maxAttempts}).`)
      : null,
    h('img', { class: 'code-image', alt: 'The portal security code', src: `data:${prompt.mime};base64,${prompt.imageBase64}` }),
    h('label', {}, 'The characters in the picture', input),
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'primary', onclick: () => void send() }, 'Send code'),
      h('span', { class: 'muted' }, `The app stops waiting at ${new Date(prompt.expiresAt).toLocaleTimeString()}.`),
    ),
  )
}

function lastResult(last: LastScrape): HTMLElement {
  const pill = { ok: 'ok', partial: 'warn', failed: 'bad', cancelled: 'warn' }[last.outcome]
  const word = { ok: 'Done', partial: 'Partly done', failed: 'Not done', cancelled: 'Cancelled' }[last.outcome]
  return h(
    'div',
    { class: 'spaced' },
    h('p', {}, h('span', { class: `pill ${pill}` }, word), ' ', last.summary),
    last.issues.length > 1 || (last.outcome === 'partial' && last.issues.length > 0)
      ? h('ul', { class: 'issues' }, ...last.issues.map((issue) => h('li', {}, issue.message)))
      : null,
    ...last.issues.flatMap((issue) => (issue.detail ? [h('p', { class: 'muted' }, h('code', {}, `Diagnostics: ${issue.detail}`))] : [])),
    last.steps.length > 0 ? stepList(last.steps) : null,
    last.needs === 'details'
      ? h('button', { onclick: () => void api.clearCredentials() }, 'Enter my details again')
      : last.needs === 'chrome'
        ? h('button', { onclick: () => void api.openChromeDownload() }, 'Download Chrome')
        : null,
    h('p', { class: 'muted' }, `Finished ${time(last.finishedAt)}.`),
  )
}

function fetchCard(state: AppState): HTMLElement {
  const status = state.scrape
  const card = h('section', { class: 'card' }, h('h2', {}, 'Fetch my records'))
  if (status.phase === 'running') {
    add(
      card,
      h(
        'p',
        { class: 'muted' },
        status.cancelling
          ? 'Cancelling…'
          : 'A Chrome window opened on your computer. Leave it open and do not click in it: the app is reading the portal for you.',
      ),
      stepList(status.steps),
      codeBox(status),
      status.securityCode === null && !status.cancelling && status.steps.some((s) => s.id === 'login' && s.state === 'running')
        ? h('p', { class: 'muted' }, 'Waiting for the portal…')
        : null,
      h(
        'button',
        {
          disabled: status.cancelling,
          onclick: async () => {
            const result = await api.cancelScrape()
            if (!result.ok) say(result.message, true)
          },
        },
        'Cancel',
      ),
    )
    return card
  }
  const fee = h('input', { type: 'checkbox', name: 'fee-profile', ...(draft.feeProfile ? { checked: true } : {}) })
  fee.addEventListener('change', () => (draft.feeProfile = fee.checked))
  card.append(
    h(
      'p',
      { class: 'muted' },
      'Opens Chrome on this computer and reads your attendance, CIE marks and exam history from the college portal. You will type the portal’s security code yourself, so stay at the computer. Nothing is sent to anyone.',
    ),
    h(
      'label',
      { class: 'checkbox' },
      fee,
      h('span', {}, 'Also read my fee profile (email, mobile, quota). It stays on this computer.'),
    ),
    h(
      'button',
      {
        class: 'primary',
        onclick: async () => {
          const result = await api.startScrape({ feeProfile: draft.feeProfile })
          if (!result.ok) say(result.message, true)
          else say('')
        },
      },
      'Fetch my records',
    ),
  )
  if (status.last) card.append(lastResult(status.last))
  return card
}

// ---- results -----------------------------------------------------------------------

function number(value: number | null | undefined, digits = 2): string {
  return value === null || value === undefined ? '–' : String(Number(value.toFixed(digits)))
}

function academicsView(value: Academics): HTMLElement {
  if (value.courses.length === 0) return h('p', { class: 'muted' }, 'No courses were found.')
  return h(
    'table',
    {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Course'), h('th', {}, 'Attendance'), h('th', {}, 'CIE'))),
    h(
      'tbody',
      {},
      ...value.courses.map((course) => {
        const attendance = course.attendance
        const cie = course.cie ?? []
        return h(
          'tr',
          {},
          h('td', {}, course.course_code),
          h(
            'td',
            { class: 'num' },
            attendance
              ? `${number(attendance.percentage, 1)}%  (${number(attendance.total_present, 0)} present, ${number(attendance.total_absent, 0)} absent)`
              : '–',
          ),
          h('td', { class: 'num' }, cie.length > 0 ? cie.map((m) => `${m.component}: ${m.marks_obtained}${m.marks_max ? ` / ${m.marks_max}` : ''}`).join('; ') : '–'),
        )
      }),
    ),
  )
}

function historyView(value: AcademicHistory): HTMLElement {
  return h(
    'div',
    {},
    h(
      'p',
      {},
      `CGPA ${number(value.cumulative.cgpa)}`,
      value.cumulative.credits_earned !== null ? `, ${number(value.cumulative.credits_earned, 0)} credits earned` : '',
      value.backlogs.length > 0 ? `, ${value.backlogs.length} backlog${value.backlogs.length === 1 ? '' : 's'}` : '',
    ),
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Semester'), h('th', {}, 'SGPA'), h('th', {}, 'CGPA'), h('th', {}, 'Credits earned'))),
      h(
        'tbody',
        {},
        ...value.semesters.map((semester) =>
          h(
            'tr',
            {},
            h('td', {}, semester.term),
            h('td', { class: 'num' }, number(semester.sgpa)),
            h('td', { class: 'num' }, number(semester.cgpa)),
            h('td', { class: 'num' }, `${number(semester.credits_earned, 0)} of ${number(semester.credits_registered, 0)}`),
          ),
        ),
      ),
    ),
  )
}

function feeProfileView(value: FeeProfile): HTMLElement {
  const rows: [string, string | null][] = [
    ['Email', value.email],
    ['Mobile', value.mobile],
    ['Course', value.course_full],
    ['Batch', value.batch],
    ['Quota', value.quota],
    ['Category', value.category_alloted ?? value.category_claimed],
  ]
  return h('table', {}, h('tbody', {}, ...rows.map(([label, text]) => h('tr', {}, h('th', {}, label), h('td', {}, text ?? '–')))))
}

function resultsCard(state: AppState): HTMLElement {
  const card = h('section', { class: 'card' }, h('h2', {}, 'Your records on this computer'))
  const data = results
  if (!data || (!data.academics && !data.academic_history && !data.fee_profile)) {
    card.append(h('p', { class: 'muted' }, state.credentials.saved ? 'Nothing here yet. Use “Fetch my records” above.' : 'Nothing here yet. Save your portal details first, then fetch your records.'))
  } else {
    if (data.academics) {
      card.append(h('h2', { class: 'spaced' }, 'Attendance and CIE'), h('p', { class: 'muted' }, `Fetched ${time(data.academics.savedAt)}.`), academicsView(data.academics.value))
    }
    if (data.academic_history) {
      card.append(h('h2', { class: 'spaced' }, 'SGPA and CGPA'), h('p', { class: 'muted' }, `Fetched ${time(data.academic_history.savedAt)}.`), historyView(data.academic_history.value))
    }
    if (data.fee_profile) {
      card.append(h('h2', { class: 'spaced' }, 'Fee profile'), h('p', { class: 'muted' }, `Fetched ${time(data.fee_profile.savedAt)}.`), feeProfileView(data.fee_profile.value))
    }
  }
  card.append(
    h(
      'div',
      { class: 'row spaced' },
      // DESK-09 turns this on, after the desktop sign-in exists.
      h('button', { disabled: true, title: 'Not available yet' }, 'Send to Better University (coming soon)'),
      h(
        'button',
        {
          disabled: state.scrape.phase === 'running',
          onclick: async () => {
            if (!confirm('Delete the records saved on this computer? Your portal details stay.')) return
            const result = await api.deleteLocalData()
            say(result.ok ? 'Local records deleted.' : result.message, !result.ok)
          },
        },
        'Delete local data',
      ),
    ),
  )
  return card
}

function settingsCard(state: AppState): HTMLElement {
  const diagnostics = h('input', { type: 'checkbox', name: 'diagnostics', ...(state.settings.diagnostics ? { checked: true } : {}) })
  diagnostics.addEventListener('change', () => void api.setDiagnostics(diagnostics.checked))
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Settings'),
    h(
      'label',
      { class: 'checkbox' },
      diagnostics,
      h(
        'span',
        {},
        'Save diagnostic snapshots when a fetch fails. They are copies of portal pages and contain your personal data, kept unencrypted on this computer until you choose “Delete local data” or “Forget my details”, which both delete them. They can show the details you typed on the portal’s page. Off unless you turn it on.',
      ),
    ),
    h('p', {}, h('span', { class: state.chrome.found ? 'pill ok' : 'pill bad' }, state.chrome.found ? 'Chrome found' : 'No Chrome'), state.chrome.found ? ` ${state.chrome.path}` : ''),
    state.credentials.saved
      ? h(
          'div',
          { class: 'row' },
          h('span', {}, `Details saved for ${state.credentials.usn}.`),
          h(
            'button',
            {
              disabled: state.scrape.phase === 'running',
              onclick: async () => {
                const result = await api.clearCredentials()
                say(result.ok ? 'Your details were removed from this computer.' : result.message, !result.ok)
              },
            },
            'Forget my details',
          ),
        )
      : null,
    h(
      'div',
      { class: 'row spaced' },
      h(
        'button',
        {
          disabled: state.chromeRunning || state.scrape.phase === 'running',
          onclick: async () => {
            const result = await api.chromeSmokeTest()
            say(result.ok ? `Chrome ${result.chromeVersion} opened a blank page. You can close it.` : result.message, !result.ok)
          },
        },
        state.chromeRunning ? 'Chrome is open' : 'Open Chrome (test)',
      ),
      h('span', { class: 'muted' }, 'Opens a blank page. Nothing is sent anywhere.'),
    ),
  )
}

function homeScreen(state: AppState): HTMLElement {
  return h(
    'div',
    {},
    h('h1', {}, 'Better University'),
    h('p', { class: 'muted' }, `Desktop app ${state.appVersion}. It lives in your menu bar or tray; closing this window keeps it running.`),
    h('p', { class: notice?.bad ? 'message bad' : 'message' }, notice?.text ?? ''),
    state.credentials.saved ? fetchCard(state) : setupCard(state),
    resultsCard(state),
    settingsCard(state),
  )
}

// ---- drawing -----------------------------------------------------------------------

function render(state: AppState): void {
  lastState = state
  // Rebuilding the page must not steal the student's cursor while they type.
  const active = document.activeElement
  const focusName = active instanceof HTMLInputElement ? active.name : ''
  const caret = active instanceof HTMLInputElement ? active.selectionStart : null

  root.replaceChildren(state.chrome.found ? homeScreen(state) : chromeScreen(state))

  if (focusName) {
    const again = root.querySelector<HTMLInputElement>(`input[name="${focusName}"]`)
    if (again && again.type !== 'checkbox') {
      again.focus()
      if (caret !== null) again.setSelectionRange(caret, caret)
    }
  }
  // The code box appears while the student may be elsewhere: put the cursor in it.
  if (state.scrape.phase === 'running' && state.scrape.securityCode && !focusName) root.querySelector<HTMLInputElement>('input[name="code"]')?.focus()

  void loadResults(state)
}

/** Read the stored records again whenever something was saved or deleted. */
async function loadResults(state: AppState): Promise<void> {
  const key = Object.values(state.stored).join('|')
  if (key === resultsKey) return
  resultsKey = key
  results = await api.getResults()
  if (lastState) render(lastState)
}

api.onStateChanged(render)

// The first state can take a moment (macOS may ask to use the keychain). Say so instead of showing a blank page.
root.replaceChildren(h('p', { class: 'muted' }, 'Starting…'))
const keychainHint = setTimeout(() => {
  if (lastState) return
  root.replaceChildren(
    h('p', { class: 'muted' }, 'Starting…'),
    h('p', {}, 'If your computer asks to let Better University use its “Safe Storage” key in your keychain, choose Allow. The app keeps your details encrypted with that key.'),
  )
}, 2500)
void api.getState().then((state) => {
  clearTimeout(keychainHint)
  render(state)
})
