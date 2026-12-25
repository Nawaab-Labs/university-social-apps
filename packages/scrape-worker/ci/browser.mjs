// Starts Chrome exactly as msrit-scraper does, against a page served here.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'

const require = createRequire('/app/node_modules/msrit-scraper/src/playwrightSession.js')
const { chromium } = require('playwright-core')
const { launchPortalBrowser } = require('./browserIdentity')

const server = createServer((_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html' })
  response.end('<title>smoke</title><h1 id="x"></h1><script>document.getElementById("x").textContent = 6 * 7</script>')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await launchPortalBrowser(chromium, { headless: true })
const page = await browser.newPage()
await page.goto(`http://127.0.0.1:${server.address().port}/`)
const [title, text] = [await page.title(), await page.textContent('#x')]
process.stdout.write(`Chrome ${browser.version()}: ${title} ${text}\n`)
await browser.close()
server.close()
if (title !== 'smoke' || text !== '42') process.exit(1)
