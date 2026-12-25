# scraper-host

Runs a compatible scraper for the desktop app and the worker image. The contract
is `developer-portal/content/design/scrape-worker.md` SW-03 and SW-08 in
`Nawaab-Labs/better-university`; this package is its host side.

## Writing a compatible scraper

A scraper is a folder with a program in any language and a `scraper.json`.
[`examples/sample-node`](examples/sample-node) and
[`examples/sample-python`](examples/sample-python) are complete ones.

```json
{
  "protocol": 1,
  "id": "my-college",
  "name": "My College",
  "version": "1.0.0",
  "command": ["python3", "scraper.py"],
  "status": "draft",
  "credentials": [{ "key": "username", "label": "Username", "type": "text" }],
  "stages": ["academics", "academic_history"],
  "uploads": ["academics"]
}
```

- Every field is required and no other is allowed. `type` is `text` or
  `password`. `status` is `stable` or `draft`.
- `command` is run without a shell, in the folder. No entry may be an absolute
  path or lead outside the folder. The first may be a program on `PATH`.
- `uploads` may list `academics` and `academic_history`. Their shapes are the
  schemas in the [`msrit-scraper`](https://www.npmjs.com/package/msrit-scraper)
  version this package pins (`schema/`). A set that does not match is dropped.

The host writes one JSON object per line to stdin and reads one per line from
stdout. Print nothing else on stdout, and flush after each line.

1. Read `{"type":"start","protocol":1,"credentials":{…},"stages":[…],"headless":false}`.
2. While working you may send
   `{"type":"stage","stage":"academics"}` and
   `{"type":"progress","stage":"academics","done":2,"total":9}`.
3. If the portal shows a security code, send
   `{"type":"code_request","request_id":"1","image":"<base64>","mime":"image/png","attempt":1,"max_attempts":3}`
   and wait for `{"type":"code","request_id":"1","code":"…"}`. A person types it.
   Ask one at a time.
4. Send exactly one result and exit:
   `{"type":"result","result":{"schema_version":1,"errors":[],"academics":{…}}}`.

Put a portal failure in `errors` as `{"stage","code","message"}` (`stage` and
`code` in lower snake case). Never put credentials, codes or page text there.

Exit when you read `{"type":"cancel"}` or stdin closes. Ignore message types you
do not know. Do not write credentials to arguments, environment variables, files
or logs. stderr is discarded.

You receive only a few environment variables (`PATH`, the home and temporary
folders, locale and display). Close your browser before exiting: what is still
running is killed.

## Releasing a college scraper

The desktop app installs a college's scraper from one self-contained file on a
GitHub release. The college's repository needs:

1. `scraper.json`, with `command` exactly `["node", "<script>"]`: students have no
   Node or Python of their own. `id` is the college's id in the app's catalogue.
2. The entry script, speaking the protocol above. It runs on the Node inside the
   desktop app.
3. `package.json` with a `files` list (files and folders, no globs) that holds
   everything the script loads, and a `package-lock.json` if it has dependencies.

Then, from this repository:

```bash
npm ci --omit=dev --prefix /path/to/scraper
npm run pack -w packages/scraper-host -- /path/to/scraper /path/to/output
```

It writes `<id>-<version>.scraper.gz` (the manifest, `package.json`, `LICENSE`,
the `files` entries and the production dependencies; no links, dot files or
timestamps) and prints its size and SHA-256. The same files give the same bytes.
Attach it to a GitHub release without rebuilding it, and put the release URL,
size, hash and version in `desktop/src/main/scraper/catalogue.ts`. Limits:
32 MiB compressed, 128 MiB unpacked, 8000 files.

## Using the host

```ts
import { msritScraperDir, runScraper } from '@university-social/scraper-host'

const outcome = await runScraper({
  manifestDir: msritScraperDir,
  credentials: { usn, dob, second_factor_type, second_factor_value },
  onCodeRequest: (request, signal) => askThePerson(request, signal),
  signal: abort.signal,
})
if (outcome.status === 'completed') use(outcome.result, outcome.uploads)
else explain(outcome.reason)
```

A custom scraper runs with the person's own rights and receives their portal
details: ask them before adding one.

In Electron, pass `executables: { node: process.execPath }` and
`env: { ELECTRON_RUN_AS_NODE: '1' }`, and keep the adapter and its dependencies
outside the ASAR archive.

## Limits of stopping a scraper

A cancelled or timed-out run sends `cancel`, then `SIGTERM`, then `SIGKILL` to
the process group and its descendants. On Windows there is no `SIGTERM`: the
tree is ended with `taskkill /T /F`. A helper that left the group and outlived a
scraper that crashed (or, on Windows, one that exited first) cannot be found.

## Tests

`npm test` builds and runs the tests. [`test/conformance.ts`](test/conformance.ts)
checks a scraper against the contract; add yours in `test/conformance.test.ts`
with a scraper that answers from invented data. No test contacts a portal.
