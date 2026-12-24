// Everything shown is set as text, never as markup.
const $ = (id) => document.getElementById(id)
const fragment = new URLSearchParams(location.hash.slice(1))
let token = fragment.get('token') ?? ''
// The token is not left in the address bar or the history.
history.replaceState(null, '', location.pathname)
let scrapers = []
let jobId = null
let timer = null
let result = null
let shownImage = ''

function say(text) {
  $('message').textContent = text
  $('message').hidden = !text
}

async function call(method, path, body) {
  const headers = { 'X-Scrape-Worker': '1' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (body) headers['Content-Type'] = 'application/json'
  const response = await fetch(path, { method, headers, body: body && JSON.stringify(body) })
  const data = response.status === 204 ? null : await response.json()
  if (!response.ok) throw Object.assign(new Error(data?.message ?? data?.error ?? 'Request failed'), { status: response.status })
  return data
}

function choose() {
  const scraper = scrapers.find((item) => item.key === $('scraper').value)
  $('fields').replaceChildren(...scraper.credentials.map((field) => {
    const label = document.createElement('label')
    label.textContent = field.label
    const input = document.createElement('input')
    Object.assign(input, { type: field.type, name: field.key, required: true, autocomplete: 'off', maxLength: 200 })
    label.append(input)
    return label
  }))
  $('trust-row').hidden = scraper.builtin
  $('trust').required = !scraper.builtin
  $('trust').checked = false
}

async function load() {
  try {
    scrapers = await call('GET', '/api/scrapers')
  } catch (error) {
    if (error.status !== 401) return say(error.message)
    $('token-form').hidden = false
    return
  }
  say('')
  $('token-form').hidden = true
  $('scraper').replaceChildren(...scrapers.map((item) => new Option(`${item.name} ${item.version}${item.builtin ? '' : ' (mounted)'}`, item.key)))
  choose()
  $('start-form').hidden = false
}

function reset() {
  clearTimeout(timer)
  jobId = null
  result = null
  shownImage = ''
  $('run').hidden = true
  $('start-form').hidden = false
}

function show(job) {
  const progress = job.progress ? ` (${job.progress.done} of ${job.progress.total})` : ''
  const words = { queued: 'Waiting for the run before this one.', running: `Working${job.stage ? `: ${job.stage.replaceAll('_', ' ')}` : ''}${progress}`, completed: 'Done.', failed: `It did not finish: ${String(job.reason).replaceAll('_', ' ')}.` }
  $('status').textContent = words[job.status]
  const waiting = Boolean(job.code)
  $('code-form').hidden = !waiting
  if (waiting && job.code.image !== shownImage) {
    shownImage = job.code.image
    $('code-image').src = `data:${job.code.mime};base64,${job.code.image}`
    $('code').value = ''
    $('code').focus()
  }
  result = job.result ?? null
  const errors = result?.errors ?? []
  $('errors').textContent = errors.map((entry) => `${entry.stage}: ${entry.message}`).join('\n')
  $('errors').hidden = errors.length === 0
  $('download').hidden = !result
  $('forget').textContent = job.status === 'completed' || job.status === 'failed' ? 'Clear and start again' : 'Cancel'
}

async function poll() {
  const id = jobId
  if (!id) return
  try {
    const job = await call('GET', `/api/jobs/${id}`)
    if (id !== jobId) return
    show(job)
    if (job.status === 'completed' || job.status === 'failed') return
  } catch (error) {
    say(error.message)
    if (error.status === 404) return reset()
  }
  timer = setTimeout(poll, 1000)
}

$('token-form').addEventListener('submit', (event) => {
  event.preventDefault()
  token = $('token').value.trim()
  $('token').value = ''
  load()
})
$('scraper').addEventListener('change', choose)
$('start-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  const credentials = Object.fromEntries([...$('fields').querySelectorAll('input')].map((input) => [input.name, input.value]))
  try {
    const { id } = await call('POST', '/api/jobs', { scraper: $('scraper').value, credentials, trust: $('trust').checked })
    say('')
    jobId = id
    for (const input of $('fields').querySelectorAll('input')) input.value = ''
    $('start-form').hidden = true
    $('run').hidden = false
    show({ status: 'queued' })
    poll()
  } catch (error) {
    say(error.message)
  }
})
$('code-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  try {
    await call('POST', `/api/jobs/${jobId}/code`, { code: $('code').value })
    say('')
    $('code-form').hidden = true
  } catch (error) {
    say(error.message)
  }
})
$('download').addEventListener('click', () => {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }))
  link.download = 'records.json'
  link.click()
  URL.revokeObjectURL(link.href)
})
$('forget').addEventListener('click', async () => {
  if (jobId) await call('DELETE', `/api/jobs/${jobId}`).catch(() => {})
  reset()
})

load()
