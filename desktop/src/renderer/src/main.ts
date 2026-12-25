import { PUSHABLE_DATASETS, type AcademicHistory, type Academics, type FeeProfile, type PushableDataset } from '../../shared/datasets'
import { DEFAULT_OCR_ENDPOINT, OCR_ENDPOINT_GUIDANCE, normalizeOcrEndpoint, type AppState, type DesktopApi, type LastScrape, type OcrSettings, type ScrapeStatus, type SecondFactorType, type SendHistoryEntry, type ScraperResults, type SendOutcome, type StepId, type StepProgress, type StoredResults } from '../../shared/ipc'
import { FOLDER_ID, MSRIT_ID, type CollegeOption } from '../../shared/ipc'
import { buildParts, describeLeftOut, leftOutTotal, summarizeParts } from '../../shared/pushBody'
import { asksForKeychainAccess, detailsSavedMessage, detailsStorageSentence, keychainPromptHint, diagnosticsOffWhileRefused, keychainRefusedNotice, keychainStillRefused, livesInSentence, noKeychainHelp, platformFromUserAgent } from '../../shared/wording'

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
// What a scraper other than MSRIT fetched, and what is typed into its form. Both belong to one scraper only.
let scraperResults: ScraperResults | null = null
let scraperResultsKey = ''
let scraperDraft: { id: string; values: Record<string, string> } = { id: '', values: {} }
let resultsKey = ''
let lastState: AppState | null = null
// What the student has ticked to send. It starts as their last choice (none, the first time) and changes only when they tick.
const ticks: Record<PushableDataset, boolean> = { academics: false, academic_history: false }
let ticksReady = false
let lastSend: SendOutcome | null = null
let sendNotice: { text: string; bad: boolean } | null = null
let sendHistory: SendHistoryEntry[] = []
let historyKey = ''
// The version whose "new version" card the student closed with "Not now". It comes back for a newer one, and from Settings.
let dismissedUpdate = ''
// Drafts survive progress broadcasts, but a code belongs to exactly one challenge.
let codeRequestId: string | null = null
let codeSubmitting: string | null = null
let manualSwitching: string | null = null
let ocrDraft: OcrSettings | null = null
let ocrSaving = false
let consentSaving = false
let ocrNotice: { text: string; bad: boolean } | null = null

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
        noKeychainHelp(state.platform),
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
    h('p', { class: 'muted' }, detailsStorageSentence(state.keychain)),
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
          say(result.ok ? detailsSavedMessage(state.keychain) : result.message, !result.ok)
        },
      },
      'Save',
    ),
  )
  return card
}

/** Run an action and show why it did not work, if it did not. */
function act(action: Promise<{ ok: true } | { ok: false; message: string }>): void {
  void action.then((result) => say(result.ok ? '' : result.message, !result.ok))
}

const COLLEGE_STATUS: Record<CollegeOption['status'], string> = {
  built_in: 'Built in',
  not_ready: 'Not ready yet',
  not_installed: 'Not installed',
  installed: 'Installed',
  update: 'Update available',
}

function collegeCard(state: AppState): HTMLElement {
  const { selected, colleges, folder, installing } = state.scrapers
  const running = state.scrape.phase === 'running'
  const button = (label: string, onclick: () => void, extra: { primary?: boolean; disabled?: boolean } = {}): HTMLElement =>
    h('button', { onclick, disabled: running || extra.disabled === true, ...(extra.primary ? { class: 'primary' } : {}) }, label)
  const row = (name: string, draftScraper: boolean, note: string, ...actions: (HTMLElement | null)[]): HTMLElement =>
    h(
      'li',
      {},
      h(
        'div',
        { class: 'college-name' },
        h('strong', {}, name),
        draftScraper ? h('span', { class: 'pill warn' }, 'Draft') : null,
        h('span', { class: 'muted' }, note),
      ),
      h('div', { class: 'row' }, ...actions),
    )
  const use = (id: string): HTMLElement =>
    selected.id === id ? h('span', { class: 'pill ok' }, 'Selected') : button('Use', () => act(api.selectScraper(id)))

  const rows = colleges.map((college) => {
    if (installing?.id === college.id) {
      return row(college.name, college.draft, `Downloading… ${installing.percent}%`, h('button', { onclick: () => act(api.cancelInstall()) }, 'Cancel download'))
    }
    const install = (label: string): HTMLElement => button(label, () => act(api.installScraper(college.id)), { disabled: installing !== null, primary: label !== 'Repair' })
    const remove = college.removable
      ? button('Remove', () => {
          if (confirm(`Remove the ${college.name} scraper? Its saved details and the records it fetched are deleted from this computer too.`)) act(api.removeScraper(college.id))
        })
      : null
    return row(
      college.name,
      college.draft,
      COLLEGE_STATUS[college.status],
      college.status === 'built_in' || college.status === 'installed' ? use(college.id) : null,
      college.status === 'not_installed' ? install('Install') : null,
      college.status === 'update' ? install('Update') : null,
      college.status === 'installed' ? install('Repair') : null,
      remove,
    )
  })

  if (folder) {
    rows.push(
      row(
        folder.name,
        folder.draft,
        `${folder.changed ? 'Changed since you allowed it. ' : 'Your own scraper: '}${folder.path}`,
        folder.changed ? button('Review again', () => act(api.approveFolder()), { primary: true }) : use(FOLDER_ID),
        button('Remove', () => {
          if (confirm('Stop using this folder? Its saved details and the records it fetched are deleted. The folder itself is not touched.')) act(api.detachFolder())
        }),
      ),
    )
  }

  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Your college'),
    h('ul', { class: 'colleges' }, ...rows),
    h('div', { class: 'row spaced' }, button('Add a scraper folder…', () => act(api.attachFolder())), h('span', { class: 'muted' }, 'A compatible scraper you have on this computer.')),
  )
}

/** The form for a scraper other than MSRIT: the fields its manifest names. */
function scraperSetupCard(state: AppState): HTMLElement {
  const { selected } = state.scrapers
  const card = h('section', { class: 'card' }, h('h2', {}, `Your ${selected.name} details`))
  if (!state.secureStorageAvailable) {
    card.append(h('p', {}, h('span', { class: 'pill bad' }, 'No keychain')), h('p', { class: 'muted' }, noKeychainHelp(state.platform)))
    return card
  }
  if (selected.problem) {
    card.append(h('p', { class: 'muted' }, selected.problem))
    return card
  }
  const inputs = selected.fields.map((field) => {
    const input = h('input', { name: `detail-${field.key}`, type: field.type, autocomplete: 'off', spellcheck: 'false', value: scraperDraft.values[field.key] ?? '' })
    input.addEventListener('input', () => (scraperDraft.values[field.key] = input.value))
    return h('label', {}, field.label, input)
  })
  card.append(
    h('p', { class: 'muted' }, `${detailsStorageSentence(state.keychain)} These details are given to this scraper only.`),
    ...inputs,
    h(
      'button',
      {
        class: 'primary',
        onclick: async () => {
          const values = Object.fromEntries(selected.fields.map((field) => [field.key, scraperDraft.values[field.key] ?? '']))
          const result = await api.saveScraperDetails(selected.id, values)
          if (result.ok) scraperDraft = { id: selected.id, values: {} }
          say(result.ok ? detailsSavedMessage(state.keychain) : result.message, !result.ok)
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
        `${Object.hasOwn(STEP_LABELS, step.id) ? STEP_LABELS[step.id as StepId] : step.id.replaceAll('_', ' ')}${count}`,
      )
    }),
  )
}

function currentCodeRequest(requestId: string): boolean {
  return lastState?.scrape.phase === 'running' && lastState.scrape.securityCode?.requestId === requestId
}

function codeBox(status: Extract<ScrapeStatus, { phase: 'running' }>): HTMLElement | null {
  const prompt = status.securityCode
  if (!prompt) return null
  const deadline = h('p', { class: 'muted' }, `The app stops waiting at ${new Date(prompt.expiresAt).toLocaleTimeString()}.`)
  if (prompt.mode === 'automatic') {
    return h(
      'div',
      { class: 'code-box', role: 'group', 'aria-label': 'Security code' },
      h('h2', {}, 'Recognizing the portal security code…'),
      h('p', { class: 'muted', role: 'status' }, 'Automatic recognition is running. Stay at the computer; you can type the code yourself at any time.'),
      h(
        'button',
        {
          disabled: status.cancelling || manualSwitching === prompt.requestId,
          onclick: async () => {
            if (manualSwitching === prompt.requestId || !currentCodeRequest(prompt.requestId)) return
            manualSwitching = prompt.requestId
            if (lastState) render(lastState)
            try {
              const result = await api.useManualSecurityCode(prompt.requestId)
              if (!result.ok && currentCodeRequest(prompt.requestId)) say(result.message, true)
            } finally {
              if (manualSwitching === prompt.requestId) manualSwitching = null
              if (lastState) render(lastState)
            }
          },
        },
        manualSwitching === prompt.requestId ? 'Switching to manual entry…' : 'Type it myself',
      ),
      deadline,
    )
  }
  const reasons = {
    unavailable: 'Automatic recognition is unavailable. Type the code below to continue. Check on-device OCR permission and status or your external endpoint in Settings, or choose Manual.',
    abstained: 'Automatic recognition could not read this picture confidently. Type the code below to continue.',
    rejected: `The portal rejected the previous code. Type the new code below to continue (try ${prompt.attempt} of ${prompt.maxAttempts}).`,
  }
  const input = h('input', { name: 'code', autocomplete: 'off', spellcheck: 'false', maxlength: '12', value: draft.code, disabled: status.cancelling || codeSubmitting === prompt.requestId })
  input.addEventListener('input', () => (draft.code = input.value))
  const send = async (): Promise<void> => {
    if (status.cancelling || codeSubmitting === prompt.requestId || !currentCodeRequest(prompt.requestId)) return
    codeSubmitting = prompt.requestId
    const code = draft.code
    if (lastState) render(lastState)
    try {
      const result = await api.submitSecurityCode(code, prompt.requestId)
      if (codeRequestId === prompt.requestId && result.ok) draft.code = ''
      if (currentCodeRequest(prompt.requestId)) say(result.ok ? 'Sent to the portal.' : result.message, !result.ok)
    } finally {
      if (codeSubmitting === prompt.requestId) codeSubmitting = null
      if (lastState) render(lastState)
    }
  }
  const form = h('form', {
    onsubmit: (event) => {
      event.preventDefault()
      void send()
    },
  },
    h('label', {}, 'The characters in the picture', input),
    h('button', { class: 'primary', type: 'submit', disabled: status.cancelling || codeSubmitting === prompt.requestId }, codeSubmitting === prompt.requestId ? 'Sending code…' : 'Send code'),
  )
  return h(
    'div',
    { class: 'code-box', role: 'group', 'aria-label': 'Security code' },
    h('h2', {}, 'Type the code from the portal'),
    prompt.reason ? h('p', { class: 'danger', role: 'status' }, reasons[prompt.reason]) : null,
    prompt.attempt > 1 && prompt.reason !== 'rejected'
      ? h('p', { class: 'danger' }, `The portal did not accept the previous code. Try the new one (try ${prompt.attempt} of ${prompt.maxAttempts}).`)
      : null,
    h('img', { class: 'code-image', alt: 'The portal security code', src: `data:${prompt.mime};base64,${prompt.imageBase64}` }),
    form,
    deadline,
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
  const { selected } = state.scrapers
  const msrit = selected.id === MSRIT_ID
  const card = h('section', { class: 'card' }, h('h2', {}, 'Fetch my records'))
  if (status.phase === 'running') {
    add(
      card,
      h(
        'p',
        { class: 'muted' },
        status.cancelling
          ? 'Cancelling…'
          : msrit
            ? 'A Chrome window opened on your computer. Leave it open and do not click in it: the app is reading the portal for you.'
            : `The ${selected.name} scraper is running. If it opens a browser window, leave it open.`,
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
  if (!msrit) {
    add(
      card,
      h('p', { class: 'muted' }, `Runs the ${selected.name} scraper on this computer. If the portal shows a security code, you type it. Stay at the computer. These records stay on this computer: only MSRIT records can be sent to Better University.`),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'primary', onclick: () => act(api.startScrape({ feeProfile: false })) }, 'Fetch my records'),
        h('button', { onclick: () => act(api.clearScraperDetails()) }, 'Change my details'),
      ),
      status.last ? lastResult(status.last) : null,
    )
    return card
  }
  const fee = h('input', { type: 'checkbox', name: 'fee-profile', ...(draft.feeProfile ? { checked: true } : {}) })
  fee.addEventListener('change', () => (draft.feeProfile = fee.checked))
  card.append(
    h(
      'p',
      { class: 'muted' },
      `Opens Chrome on this computer and reads your attendance, CIE marks and exam history from the college portal. ${state.settings.ocr.mode === 'automatic' ? 'Only the security-code image is recognized by your selected OCR provider; you can choose “Type it myself” during recognition.' : 'You will type the portal’s security code yourself.'} Stay at the computer. Records are sent to Better University only when you choose Send below.`,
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

function scraperResultsCard(state: AppState): HTMLElement {
  const card = h('section', { class: 'card' }, h('h2', {}, `Your ${state.scrapers.selected.name} records on this computer`))
  const data = scraperResults
  if (!data || (!data.academics && !data.academic_history && data.other.length === 0)) {
    card.append(h('p', { class: 'muted' }, 'Nothing here yet.'))
  } else {
    if (data.academics) card.append(h('h2', { class: 'spaced' }, 'Attendance and marks'), h('p', { class: 'muted' }, `Fetched ${time(data.academics.savedAt)}.`), academicsView(data.academics.value))
    if (data.academic_history) card.append(h('h2', { class: 'spaced' }, 'Exam history'), h('p', { class: 'muted' }, `Fetched ${time(data.academic_history.savedAt)}.`), historyView(data.academic_history.value))
    if (data.other.length > 0) card.append(h('p', { class: 'muted spaced' }, `Also fetched, in the exported file only: ${data.other.join(', ').replaceAll('_', ' ')}.`))
  }
  card.append(
    h(
      'div',
      { class: 'row spaced' },
      h('button', { disabled: !data || (!data.academics && !data.academic_history && data.other.length === 0), onclick: () => act(api.exportScraperResults()) }, 'Export to a file…'),
      h(
        'button',
        {
          disabled: state.scrape.phase === 'running',
          onclick: async () => {
            if (!confirm('Delete the records saved on this computer, for every college? Your saved details stay.')) return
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

// ---- updates ------------------------------------------------------------------------

/** Restarting would cut off a fetch, a send, a sign-in or the test Chrome. */
function restartBlocked(state: AppState): boolean {
  return state.scrape.phase === 'running' || state.account.busy !== null || state.chromeRunning
}

async function restartToUpdate(): Promise<void> {
  const result = await api.installUpdate()
  if (!result.ok) say(result.message, true)
}

/** A new version, shown only while there is something to decide. Nothing is downloaded or installed until the student clicks. */
function updateCard(state: AppState): HTMLElement | null {
  const update = state.update
  const notNow = (): HTMLElement =>
    h(
      'button',
      {
        onclick: () => {
          if (update.phase === 'available' || update.phase === 'ready') dismissedUpdate = update.version
          if (lastState) render(lastState)
        },
      },
      update.phase === 'ready' ? 'Later' : 'Not now',
    )
  if (update.phase === 'available' && (dismissedUpdate !== update.version || update.error)) {
    return h(
      'section',
      { class: 'card' },
      h('h2', {}, `A new version is out: ${update.version}`),
      h('p', { class: 'muted' }, `You have ${state.appVersion}.`),
      update.notes
        ? h('div', {}, h('h2', { class: 'spaced' }, 'What is new'), h('p', { class: 'notes' }, update.notes))
        : h('p', { class: 'muted' }, 'No notes were written for this version.'),
      update.manual
        ? h(
            'p',
            { class: 'muted' },
            'This copy was installed from a .deb file, so it cannot update itself. Open the download page, get the new .deb file and install it the same way.',
          )
        : h('p', { class: 'muted' }, 'Nothing is downloaded until you click. When the download is done, the app asks again before it restarts.'),
      update.error ? h('p', { class: 'message bad' }, update.error) : null,
      h(
        'div',
        { class: 'row' },
        update.manual
          ? h('button', { class: 'primary', onclick: () => void api.openUpdatePage().then((result) => (result.ok ? undefined : say(result.message, true))) }, 'Open the download page')
          : h('button', { class: 'primary', onclick: () => void api.downloadUpdate().then((result) => (result.ok ? undefined : say(result.message, true))) }, 'Download the update'),
        notNow(),
      ),
    )
  }
  if (update.phase === 'downloading') {
    return h('section', { class: 'card' }, h('h2', {}, `Downloading version ${update.version}`), h('p', { class: 'muted' }, `${update.percent}% done. You can keep using the app.`))
  }
  if (update.phase === 'ready' && dismissedUpdate !== update.version) {
    const blocked = restartBlocked(state)
    return h(
      'section',
      { class: 'card' },
      h('h2', {}, `Version ${update.version} is ready`),
      h('p', { class: 'muted' }, 'The app closes for a moment and opens again as the new version. Your saved details and records stay on this computer.'),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'primary', disabled: blocked, onclick: () => void restartToUpdate() }, 'Restart and update'),
        notNow(),
        blocked ? h('span', { class: 'muted' }, 'Finish what the app is doing first (a fetch, a send, a sign-in or the test Chrome).') : null,
      ),
    )
  }
  return null
}

/** The Settings line: what version this is, and a way to look again. */
function updateSettingsRow(state: AppState): HTMLElement {
  const update = state.update
  if (update.phase === 'off') return h('p', { class: 'muted' }, `Better University ${state.appVersion}. Updates are not available in this copy of the app.`)
  const checking = update.phase === 'checking'
  const status =
    update.phase === 'checking'
      ? 'Checking for updates…'
      : update.phase === 'available'
        ? `Version ${update.version} is available.`
        : update.phase === 'downloading'
          ? `Downloading version ${update.version}… ${update.percent}%`
          : update.phase === 'ready'
            ? `Version ${update.version} is downloaded and waits for a restart.`
            : update.pausedUntil && Date.parse(update.pausedUntil) > Date.now()
              ? `GitHub asked the app to slow down, so update checks wait until ${new Date(update.pausedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
              : update.checkFailed
                ? `Could not check for updates just now.${update.checkedAt ? ` Last checked ${time(update.checkedAt)}.` : ''}`
                : update.checkedAt
                  ? `Up to date. Checked ${time(update.checkedAt)}.`
                  : 'Not checked yet.'
  return h(
    'div',
    { class: 'row spaced' },
    h('span', {}, `Better University ${state.appVersion}. ${status}`),
    update.phase === 'available'
      ? h(
          'button',
          {
            onclick: () => {
              dismissedUpdate = ''
              if (lastState) render(lastState)
            },
          },
          'See what is new',
        )
      : update.phase === 'ready'
        ? h('button', { disabled: restartBlocked(state), onclick: () => void restartToUpdate() }, 'Restart and update')
        : update.phase === 'downloading'
          ? null
          : h(
              'button',
              {
                disabled: checking,
                onclick: async () => {
                  const result = await api.checkForUpdate()
                  if (!result.ok) say(result.message, true)
                  else if (result.note) say(result.note)
                },
              },
              'Check for updates',
            ),
  )
}

// ---- sign-in, sending, history -------------------------------------------------------

function accountCard(state: AppState): HTMLElement {
  const account = state.account
  const card = h('section', { class: 'card' }, h('h2', {}, 'Your Better University sign-in'))
  if (!account.available) {
    card.append(h('p', { class: 'muted' }, 'Signing in is not available in this build of the app, so it cannot send anything. Fetching and viewing your records still work.'))
    return card
  }
  if (account.busy === 'signing_in') {
    card.append(
      h('p', {}, 'Finish signing in with Google in your browser, then come back here.'),
      h(
        'button',
        {
          onclick: async () => {
            const result = await api.cancelSignIn()
            if (!result.ok) say(result.message, true)
          },
        },
        'Cancel sign-in',
      ),
    )
    return card
  }
  if (account.user) {
    card.append(
      h(
        'div',
        { class: 'row' },
        h('span', {}, 'Signed in as ', h('strong', {}, account.user.email), '.'),
        h(
          'button',
          {
            disabled: account.busy !== null,
            onclick: async () => {
              const result = await api.signOut()
              if (!result.ok) say(result.message, true)
              else say(result.serverNotified ? 'Signed out.' : 'Signed out on this computer. Better University could not be reached to end it there; it ends by itself after a while.')
            },
          },
          'Sign out',
        ),
      ),
    )
    return card
  }
  card.append(
    h(
      'p',
      { class: 'muted' },
      'To send your records you sign in with your college Google account (the one that ends in @msrit.edu), in your own browser. The app never sees your Google password. You need to have signed up in the Better University mobile app first.',
    ),
    h(
      'button',
      {
        class: 'primary',
        onclick: async () => {
          const result = await api.signIn()
          say(result.ok ? 'Signed in.' : result.message, !result.ok)
        },
      },
      'Sign in with Google',
    ),
  )
  return card
}

const SEND_LABELS: Record<PushableDataset, string> = {
  academics: 'Attendance and CIE marks',
  academic_history: 'Exam history (SGPA and CGPA)',
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/** What is stored for each sendable data set, in the same counts the send will hold; null when nothing is stored. */
function whatWillBeSent(): Record<PushableDataset, { savedAt: string; text: string; note: string } | null> {
  const stored = {
    academics: results?.academics ?? null,
    academic_history: results?.academic_history ?? null,
  }
  // Each set on its own, so the "left out" note belongs to the box it is shown in.
  const academics = buildParts(['academics'], { academics: stored.academics?.value ?? null })
  const history = buildParts(['academic_history'], { academic_history: stored.academic_history?.value ?? null })
  const note = (left: Parameters<typeof describeLeftOut>[0]): string =>
    leftOutTotal(left) > 0 ? ` The app will leave out ${describeLeftOut(left).join(', ')}, which the server would refuse.` : ''
  const summary = { academics: summarizeParts(academics.parts).academics, academicHistory: summarizeParts(history.parts).academicHistory }
  return {
    academics:
      stored.academics && summary.academics
        ? {
            savedAt: stored.academics.savedAt,
            text: `${plural(summary.academics.courses, 'course')}${summary.academics.courseCodes.length > 0 ? ` (${summary.academics.courseCodes.join(', ')})` : ''}, ${plural(summary.academics.attendanceRecords, 'attendance entry', 'attendance entries')}, ${plural(summary.academics.cieMarks, 'CIE mark')}`,
            note: note(academics.leftOut),
          }
        : null,
    academic_history:
      stored.academic_history && summary.academicHistory
        ? {
            savedAt: stored.academic_history.savedAt,
            text: `${plural(summary.academicHistory.sessions, 'exam session')}, ${plural(summary.academicHistory.sessionCourses, 'course result')}, ${plural(summary.academicHistory.backlogs, 'backlog')}`,
            note: note(history.leftOut),
          }
        : null,
  }
}

function sendOutcomeView(outcome: SendOutcome): HTMLElement {
  const storedAny = outcome.storedCourses.length > 0 || outcome.historyStored
  return h(
    'div',
    { class: 'spaced' },
    h('p', {}, h('span', { class: storedAny ? 'pill ok' : 'pill warn' }, storedAny ? 'Sent' : 'Nothing stored'), ` Answered ${time(outcome.receivedAt)}.`),
    outcome.storedCourses.length > 0 ? h('p', {}, `Stored: ${plural(outcome.storedCourses.length, 'course')} (${outcome.storedCourses.join(', ')}).`) : null,
    outcome.historyStored ? h('p', {}, 'Stored: your exam history.') : null,
    outcome.rejected.length > 0
      ? h(
          'div',
          {},
          h('p', {}, `Not stored (${outcome.rejected.length}):`),
          h('ul', { class: 'issues' }, ...outcome.rejected.map((r) => h('li', {}, `${r.kind === 'course' ? (r.courseCode ?? 'A course') : 'Exam history'}: ${r.message}`))),
        )
      : null,
    leftOutTotal(outcome.leftOut) > 0
      ? h('p', { class: 'muted' }, `Left out by the app before sending, because the server would have refused the whole send: ${describeLeftOut(outcome.leftOut).join(', ')}.`)
      : null,
    outcome.droppedFields.length > 0
      ? h('p', { class: 'muted' }, `The server ignored these fields it does not use: ${outcome.droppedFields.join(', ')}.`)
      : null,
    h('p', { class: 'muted' }, 'Better University shows this only to you, marked “From your computer”, until its own fetch of your records confirms it.'),
  )
}

function sendCard(state: AppState): HTMLElement {
  const card = h('section', { class: 'card' }, h('h2', {}, 'Send to Better University'))
  const available = whatWillBeSent()
  const signedIn = state.account.user !== null
  const sending = state.account.busy === 'sending'
  card.append(
    h(
      'p',
      { class: 'muted' },
      'You choose what goes, every time, and nothing is sent unless you click Send while this window is showing. What you send is your own report: the app does not prove it. It is shown only to you.',
    ),
  )
  for (const name of PUSHABLE_DATASETS) {
    const info = available[name]
    const box = h('input', { type: 'checkbox', name: `send-${name}`, ...(ticks[name] && info ? { checked: true } : {}), ...(info ? {} : { disabled: true }) })
    box.addEventListener('change', () => {
      ticks[name] = box.checked
      if (lastState) render(lastState)
    })
    card.append(
      h(
        'label',
        { class: 'checkbox' },
        box,
        h('span', {}, h('strong', {}, SEND_LABELS[name]), info ? ` — ${info.text}. Fetched ${time(info.savedAt)}.${info.note}` : ' — nothing fetched yet.'),
      ),
    )
  }
  card.append(
    h('p', { class: 'muted' }, 'Never sent: your fee profile, name, USN, photo, timetable, or your portal details. They stay on this computer.'),
  )
  const chosen = PUSHABLE_DATASETS.filter((name) => ticks[name] && available[name])
  add(
    card,
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          class: 'primary',
          disabled: !signedIn || chosen.length === 0 || state.account.busy !== null || state.scrape.phase === 'running',
          onclick: async () => {
            sendNotice = null
            lastSend = null
            const result = await api.sendRecords({ datasets: [...chosen] })
            if (result.ok) lastSend = result.outcome
            else sendNotice = { text: result.message, bad: true }
            if (lastState) render(lastState)
          },
        },
        sending ? 'Sending…' : 'Send',
      ),
      !signedIn ? h('span', { class: 'muted' }, 'Sign in first.') : chosen.length === 0 ? h('span', { class: 'muted' }, 'Tick what to send.') : null,
    ),
    sendNotice ? h('p', { class: sendNotice.bad ? 'message bad' : 'message' }, sendNotice.text) : null,
    lastSend ? sendOutcomeView(lastSend) : null,
  )
  return card
}

function historyCard(): HTMLElement {
  const card = h('section', { class: 'card' }, h('h2', {}, 'What you sent'))
  if (sendHistory.length === 0) {
    card.append(h('p', { class: 'muted' }, 'Nothing sent yet.'))
    return card
  }
  card.append(
    h('p', { class: 'muted' }, 'A record kept on this computer only: when, what, and how many things were stored. No marks or names. “Forget my details” deletes it.'),
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'What'), h('th', {}, 'Stored'), h('th', {}, 'Not stored'))),
      h(
        'tbody',
        {},
        ...sendHistory.map((entry) =>
          h(
            'tr',
            {},
            h('td', {}, time(entry.at)),
            h('td', {}, entry.datasets.map((name) => SEND_LABELS[name]).join(', ')),
            h('td', { class: 'num' }, entry.result === 'refused' ? 'Refused' : entry.result === 'sent_unreadable' ? 'Sent, answer not readable' : `${plural(entry.coursesStored, 'course')}${entry.historyStored ? ' + exam history' : ''}`),
            h('td', { class: 'num' }, `${entry.result === 'sent' ? String(entry.rejected) : '–'}${entry.leftOut > 0 ? ` (+${entry.leftOut} left out by the app)` : ''}`),
          ),
        ),
      ),
    ),
  )
  return card
}

async function setLocalOcrConsent(allowed: boolean): Promise<void> {
  if (consentSaving) return
  consentSaving = true
  if (lastState) render(lastState)
  try {
    const result = await api.setLocalOcrConsent(allowed)
    if (!result.ok) ocrNotice = { text: result.message, bad: true }
  } finally {
    consentSaving = false
    if (lastState) render(lastState)
  }
}

function localOcrPermissionCard(): HTMLElement {
  return h('section', { class: 'card' },
    h('h2', {}, 'Enable on-device OCR?'),
    h('p', {}, 'The app includes offline security-code recognition. Allow it to run on this computer while Better University is open, including in the tray. No model downloads or Python installation are needed.'),
    h('p', { class: 'muted' }, `Other apps and local scrapers on this computer can also use ${DEFAULT_OCR_ENDPOINT}. Images are processed here and are not stored. Chrome is needed only to fetch portal records, not to run this service.`),
    h('button', { class: 'primary', disabled: consentSaving, onclick: () => void setLocalOcrConsent(true) }, 'Enable on-device OCR'),
    h('button', { disabled: consentSaving, onclick: () => void setLocalOcrConsent(false) }, 'Decline'),
  )
}

function ocrSettings(state: AppState): HTMLElement {
  const settings = ocrDraft ?? state.settings.ocr
  const disabled = state.scrape.phase === 'running' || ocrSaving
  const mode = h('select', { name: 'ocr-mode', disabled })
  mode.append(
    h('option', { value: 'automatic', selected: settings.mode === 'automatic' }, 'Automatic'),
    h('option', { value: 'manual', selected: settings.mode === 'manual' }, 'Manual — type the code myself'),
  )
  mode.addEventListener('change', () => {
    ocrDraft = { ...(ocrDraft ?? settings), mode: mode.value as OcrSettings['mode'] }
    ocrNotice = null
  })
  const provider = h('select', { name: 'ocr-provider', disabled })
  provider.append(
    h('option', { value: 'bundled', selected: settings.provider === 'bundled' }, 'On-device — bundled, offline'),
    h('option', { value: 'external', selected: settings.provider === 'external' }, 'External OCR endpoint'),
  )
  provider.addEventListener('change', () => {
    ocrDraft = { ...(ocrDraft ?? settings), provider: provider.value as OcrSettings['provider'] }
    ocrNotice = null
    if (lastState) render(lastState)
  })
  const permission = h('input', { type: 'checkbox', name: 'local-ocr-permission', checked: state.settings.ocr.localConsent === 'allowed', disabled: consentSaving })
  permission.addEventListener('change', () => void setLocalOcrConsent(permission.checked))
  const endpoint = h('input', { name: 'ocr-endpoint', type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', value: settings.endpoint, disabled: disabled || settings.provider !== 'external', 'aria-describedby': 'ocr-endpoint-help ocr-settings-feedback' })
  endpoint.addEventListener('input', () => {
    ocrDraft = { ...(ocrDraft ?? settings), endpoint: endpoint.value }
    ocrNotice = null
  })
  const save = async (): Promise<void> => {
    if (ocrSaving || lastState?.scrape.phase === 'running') return
    const value = { ...(ocrDraft ?? state.settings.ocr) }
    const normalized = normalizeOcrEndpoint(value.endpoint)
    if (!normalized) {
      ocrNotice = { text: OCR_ENDPOINT_GUIDANCE, bad: true }
      if (lastState) render(lastState)
      return
    }
    value.endpoint = normalized
    ocrSaving = true
    if (lastState) render(lastState)
    try {
      const result = await api.setOcrSettings(value)
      if (result.ok) ocrDraft = value
      ocrNotice = { text: result.ok ? 'Security-code settings saved.' : result.message, bad: !result.ok }
    } finally {
      ocrSaving = false
      if (lastState) render(lastState)
    }
  }
  return h(
    'form',
    {
      class: 'ocr-settings',
      onsubmit: (event) => {
        event.preventDefault()
        void save()
      },
    },
    h('h2', {}, 'Portal security code'),
    h('p', { class: 'muted' }, 'Automatic sends only the security-code image to your selected provider, never portal details, cookies or records. Manual asks you to type the code.'),
    h('label', {}, 'Security-code mode', mode),
    h('label', {}, 'Recognition provider', provider),
    h('label', {}, 'External OCR endpoint URL', endpoint),
    h('p', { id: 'ocr-endpoint-help', class: 'muted' }, `On-device OCR runs offline using the included runtime and models. External receives images at the URL you choose; use a service you trust. ${OCR_ENDPOINT_GUIDANCE}`),
    h('label', { class: 'checkbox' }, permission, 'Allow on-device OCR while the tray app is running'),
    h('p', { role: 'status', class: state.localOcr.status === 'error' ? 'message bad' : 'message' }, state.localOcr.message),
    h('p', { class: 'muted' }, `Shared local address for other apps: ${state.localOcr.endpoint}. Permission also keeps this service available when this app uses Manual or External. Quit Better University to stop it.`),
    h('p', { id: 'ocr-settings-feedback', class: ocrNotice?.bad ? 'message bad' : 'message', role: 'status' }, ocrNotice?.text ?? (state.scrape.phase === 'running' ? 'Security-code settings can be changed after this fetch finishes.' : 'Settings apply to your next fetch.')),
    h('button', { disabled, type: 'submit' }, ocrSaving ? 'Saving…' : 'Save security-code settings'),
  )
}

function settingsCard(state: AppState): HTMLElement {
  const refused = state.keychain === 'refused'
  const diagnostics = h('input', { type: 'checkbox', name: 'diagnostics', ...(state.settings.diagnostics ? { checked: true } : {}), ...(refused ? { disabled: true } : {}) })
  diagnostics.addEventListener('change', () => void api.setDiagnostics(diagnostics.checked))
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Settings'),
    ocrSettings(state),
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
    refused ? h('p', { class: 'muted' }, diagnosticsOffWhileRefused()) : null,
    h('p', {}, h('span', { class: state.chrome.found ? 'pill ok' : 'pill bad' }, state.chrome.found ? 'Chrome found' : 'No Chrome'), state.chrome.found ? ` ${state.chrome.path}` : ''),
    updateSettingsRow(state),
    state.credentials.saved || state.scrapers.selected.detailsSaved || state.account.user || state.send.history.count > 0
      ? h(
          'div',
          { class: 'row' },
          h(
            'span',
            {},
            `On this computer: ${[state.credentials.saved ? `your portal details (${state.credentials.usn})` : null, state.scrapers.selected.detailsSaved ? `your ${state.scrapers.selected.name} details` : null, state.account.user ? 'your sign-in' : null, state.send.history.count > 0 ? 'your send history' : null].filter((x) => x !== null).join(', ')}.`,
          ),
          h(
            'button',
            {
              disabled: state.scrape.phase === 'running' || state.account.busy !== null,
              onclick: async () => {
                const result = await api.clearCredentials()
                say(result.ok ? 'Your details, sign-in and send history were removed from this computer.' : result.message, !result.ok)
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

/** Shown while the student has refused keychain access: the app works, but keeps nothing. */
function keychainRefusedCard(state: AppState): HTMLElement | null {
  if (state.keychain !== 'refused') return null
  const { title, body } = keychainRefusedNotice(state.platform)
  const button = h(
    'button',
    {
      class: 'primary',
      onclick: async (event) => {
        ;(event.currentTarget as HTMLButtonElement).disabled = true
        const result = await api.saveToKeychain()
        say(result.ok ? 'Saved to your keychain.' : result.error === 'keychain_refused' ? keychainStillRefused(state.platform) : result.message, !result.ok)
      },
    },
    'Save my details',
  )
  return h('section', { class: 'card' }, h('h2', {}, title), h('p', { class: 'muted' }, body), button)
}

function homeScreen(state: AppState): HTMLElement {
  const { selected } = state.scrapers
  const msrit = selected.id === MSRIT_ID
  return h(
    'div',
    {},
    h('h1', {}, 'Better University'),
    h('p', { class: 'muted' }, livesInSentence(state.appVersion, state.platform)),
    h('p', { class: notice?.bad ? 'message bad' : 'message' }, notice?.text ?? ''),
    keychainRefusedCard(state),
    updateCard(state),
    collegeCard(state),
    msrit
      ? state.credentials.saved ? fetchCard(state) : setupCard(state)
      : selected.detailsSaved && !selected.problem ? fetchCard(state) : scraperSetupCard(state),
    msrit ? resultsCard(state) : scraperResultsCard(state),
    // Sending is for MSRIT records only; a sign-in stays visible so it can be ended.
    msrit || state.account.user ? accountCard(state) : null,
    msrit ? sendCard(state) : null,
    historyCard(),
    settingsCard(state),
  )
}

// ---- drawing -----------------------------------------------------------------------

function render(state: AppState): void {
  lastState = state
  const requestId = state.scrape.phase === 'running' ? state.scrape.securityCode?.requestId ?? null : null
  if (codeRequestId !== requestId) {
    codeRequestId = requestId
    draft.code = ''
  }
  if (scraperDraft.id !== state.scrapers.selected.id) scraperDraft = { id: state.scrapers.selected.id, values: {} }
  if (!ocrDraft) ocrDraft = { ...state.settings.ocr }
  if (!ticksReady) {
    ticksReady = true
    for (const name of state.settings.sendSelection) ticks[name] = true
  }
  // Rebuilding the page must not steal the student's cursor while they type.
  const active = document.activeElement
  const focusName = active instanceof HTMLInputElement || active instanceof HTMLSelectElement ? active.name : ''
  const caret = active instanceof HTMLInputElement ? active.selectionStart : null

  // Only MSRIT needs Chrome from the start; without it the other colleges can still be chosen.
  const needsChrome = !state.chrome.found && state.scrapers.selected.id === MSRIT_ID
  root.replaceChildren(
    ...(state.settings.ocr.localConsent === 'pending' ? [localOcrPermissionCard()] : []),
    needsChrome ? chromeScreen(state) : homeScreen(state),
    ...(needsChrome ? [collegeCard(state), h('section', { class: 'card' }, ocrSettings(state))] : []),
  )

  if (focusName) {
    const again = root.querySelector<HTMLInputElement | HTMLSelectElement>(`input[name="${focusName}"], select[name="${focusName}"]`)
    if (again && !again.disabled) {
      again.focus()
      if (again instanceof HTMLInputElement && caret !== null) again.setSelectionRange(caret, caret)
    }
  }
  // The code box appears while the student may be elsewhere: put the cursor in it.
  if (state.scrape.phase === 'running' && state.scrape.securityCode && !focusName) root.querySelector<HTMLInputElement>('input[name="code"]')?.focus()

  void loadResults(state)
  void loadHistory(state)
  void loadScraperResults(state)
}

/** Read the chosen scraper's records again when the choice or what it saved changed. */
async function loadScraperResults(state: AppState): Promise<void> {
  const { id, savedAt } = state.scrapers.selected
  const key = `${id}|${savedAt ?? ''}`
  if (key === scraperResultsKey) return
  scraperResultsKey = key
  scraperResults = null
  const loaded = id === MSRIT_ID ? null : await api.getScraperResults()
  if (key !== scraperResultsKey) return
  scraperResults = loaded
  if (lastState) render(lastState)
}

/** Read the stored records again whenever something was saved or deleted. */
async function loadResults(state: AppState): Promise<void> {
  const key = Object.values(state.stored).join('|')
  if (key === resultsKey) return
  resultsKey = key
  results = await api.getResults()
  if (lastState) render(lastState)
}

/** Read the send history again whenever a send was recorded or the history was cleared. */
async function loadHistory(state: AppState): Promise<void> {
  const key = `${state.send.history.count}|${state.send.history.lastAt ?? ''}`
  if (key === historyKey) return
  historyKey = key
  sendHistory = await api.getSendHistory()
  if (lastState) render(lastState)
}

api.onStateChanged(render)

// The first state can take a moment (macOS may ask to use the keychain). Say so instead of showing a blank page.
root.replaceChildren(h('p', { class: 'muted' }, 'Starting…'))
const keychainHint = setTimeout(() => {
  if (lastState || !asksForKeychainAccess(platformFromUserAgent(navigator.userAgent))) return
  root.replaceChildren(
    h('p', { class: 'muted' }, 'Starting…'),
    h('p', {}, keychainPromptHint()),
  )
}, 2500)
void api.getState().then((state) => {
  clearTimeout(keychainHint)
  render(state)
})
