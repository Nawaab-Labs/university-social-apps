# scrape-worker

One image that reads your own records on your own computer (`standalone`), and
runs Better University's queue on its servers (`managed`). The design is
`developer-portal/content/design/scrape-worker.md` in
`Nawaab-Labs/better-university`. The image holds no secret, no Google Chrome and
no security code reader: a person types the code.

## Releases and deployment

Releases are published as `ghcr.io/nawaab-labs/scrape-worker:X.Y.Z`, signed,
by pushing a tag `scrape-worker-vX.Y.Z` (the workflow is
`.github/workflows/scrape-worker-image.yml`). The cluster files, the Cloud Run
steps and the owner's guide are in [`deploy/`](deploy/README.md).

## Build

From the repository root:

```bash
docker build -f packages/scrape-worker/Dockerfile -t scrape-worker .
```

The image is for linux/amd64. Nothing in it is specific to that except the
Chrome download, because Google publishes it for amd64.

## Read your own records

```bash
docker run --rm --read-only --tmpfs /tmp --shm-size 1g \
  -e SCRAPE_WORKER_HOST=0.0.0.0 -p 127.0.0.1:8080:8080 \
  -e CHROME_DOWNLOAD=accept -v scrape-chrome:/chrome scrape-worker
```

Open the address it prints. Because the program listens on all of the
container's addresses, it prints an access token and asks for it; publish the
port on `127.0.0.1` as above so that only your computer can reach it. Details,
codes and results stay in memory. A result is dropped after 30 minutes.

**Chrome.** The MSRIT portal only accepts a real Google Chrome, which is not in
the image. `CHROME_DOWNLOAD=accept` downloads it from Google into the `/chrome`
volume the first time, checked against the SHA-256 in Google's package index.
Setting it means you accept
[Google's Chrome terms](https://www.google.com/chrome/terms/). The volume keeps
it for later runs; delete the volume to get a newer Chrome.

**Your own scraper.** Mount a folder with a `scraper.json`
(see [`scraper-host`](../scraper-host/README.md)) under `/scrapers`, for example
`-v "$PWD/my-college:/scrapers/my-college:ro"`. It runs with your rights and
receives your details, so the page asks first. The image has `node` to run it,
and no Python.

**Command line.** One run, with the result on stdout:

```bash
docker run --rm -it --user "$(id -u):$(id -g)" \
  -v scrape-chrome:/chrome -v "$PWD:/out" scrape-worker \
  scrape --code-image /out/code.png --out /out/records.json
```

`--user` lets the container write into your folder. Fetch Chrome with the
`standalone` command above first: the volume belongs to the image's own user, so
another user can read it but not download into it. With rootless Podman, add
`--userns=keep-id`.

Without a terminal, give the details as one JSON object on the first line of
input, then the code on the next.

## Managed mode

Refuses to start without a worker identity, and the long-running worker also
without Chrome. Build a private image with Chrome in it, and do not publish it:

```bash
docker build -f packages/scrape-worker/Dockerfile.chrome --build-arg BASE=scrape-worker -t scrape-worker-chrome .
```

With neither `SCRAPE_KIND` nor `SCRAPE_STAGES` set, it claims jobs until it is
told to stop. With one of them it runs one student's stages and exits, which is
how Cloud Run uses it; `/app/scraper/run_stage.js` and
`/app/scraper/run_stages.js` exist because the server starts executions by those
paths (with `node` as the command).

On SIGTERM it claims nothing new, waits `SHUTDOWN_GRACE_MS`, stops what is
still running and releases those jobs. Give the platform a longer grace period
than that. A server without shared limits answers 404 to the release, and the
lease lapses instead.

One execution has to stop inside Cloud Run's 10 seconds. It exits at most about
**9 seconds** after SIGTERM: 4 seconds for the stage to end, then up to 5 for the
releases, which are sent together. It exits sooner when both finish sooner.
Raising `SHUTDOWN_GRACE_MS` above 4000 there leaves too little time to release.
The long-running worker waits 20 seconds by default, so give its pod at least 30.

## Metrics mode

`metrics` serves `/stats` (JSON), `/metrics` (Prometheus), `/healthz` and
`/readyz` from the server's stats route: counts only. It has no authentication,
so keep it inside the cluster.

## Configuration

The mode is the first argument, or `SCRAPE_WORKER_MODE`: `standalone`
(default), `scrape`, `managed`, `metrics`, `chrome`.

| Variable | Mode | Default | Meaning |
| --- | --- | --- | --- |
| `SCRAPE_WORKER_HOST` | standalone | `127.0.0.1` | Listen address. Anything but loopback requires the printed token |
| `SCRAPE_WORKER_PORT` | standalone | `8080` | Listen port |
| `SCRAPE_WORKER_ALLOWED_HOSTS` | standalone | none | Extra host names to accept, comma separated. `localhost` and IP addresses always are |
| `SCRAPE_WORKER_HEADLESS` | standalone, scrape | `true` | `false` runs a scraper with a window (needs a display) |
| `SCRAPERS_DIR` | standalone, scrape | `/scrapers` | Folder of your own scrapers |
| `CHROME_DOWNLOAD` | standalone, scrape, managed | unset | `accept` downloads Google Chrome if it is missing |
| `CHROME_DIR` | all | `/chrome` | Where the download goes. The image looks for Chrome under `/chrome` |
| `WORKER_API_BASE` | managed, metrics | required | Server origin |
| `WORKER_AUTH_MODE` | managed, metrics | unset | `oidc-file`, `identity-token`, or unset to use the key |
| `WORKER_IDENTITY_TOKEN_FILE` | managed, metrics | | Projected service-account token, read for every request |
| `WORKER_JOB_AUDIENCE` | managed, metrics | | Audience of the Cloud Run identity token |
| `WORKER_API_KEY` | managed, metrics | | Per-worker key |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | managed, metrics | | Cloudflare Access service token; both or neither |
| `WORKER_API_TIMEOUT_MS` | managed, metrics | `30000` | Per request; doubled for result batches |
| `WORKER_ID` | managed | `worker-<hostname>` | Name in claims and heartbeats |
| `SHUTDOWN_GRACE_MS` | managed | `20000`, `4000` for one execution | How long to let stages finish |
| `PIPELINE_MAX_CONCURRENT` | managed | `4` | Ceiling; lowered on rate limits and failures |
| `PIPELINE_STAGE_MAX_MS` | managed | 30 minutes | A stage running longer is killed |
| `PIPELINE_RECOVERY_INTERVAL_MS` | managed | 5 minutes | Quiet time before the cap rises, and the pause after an outage |
| `POLL_INTERVAL_MS` | managed | `5000` | Claim interval |
| `PORTAL_SECURITY_CODE_WAIT_MS` | managed | `10000` | Wait for the student's code |
| `PORTAL_SECURITY_CODE_MAX_ATTEMPTS` | managed | `3` | Code attempts |
| `PORTAL_SECURITY_CODE_POLL_MS` | managed | `3000` | How often the relay is asked |
| `PORTAL_SECURITY_CODE_MAX_WAITING` | managed | `4` | Jobs waiting for a code before claiming stops |
| `PORTAL_SESSION_REUSE` | managed | `true` | One login at a time for a student |
| `PORTAL_SESSION_REUSE_DIR` | managed | `/tmp/bu-portal-sessions` | Lock files |
| `METRICS_PORT`, `METRICS_HOST` | metrics | `9090`, `0.0.0.0` | Listen address |

`SCRAPE_*` job variables (`SCRAPE_KIND`, `SCRAPE_STAGES`, `SCRAPE_USN` and the
rest) are set by the server for a single execution.

## What differs from the private worker

Left out on purpose: the egress proxy, request pacing, the browser identity
self-check and shared browser pool, the unused HTTP transport, the Python
academics reader (the library's navigation reader is used), and replay of saved
portal cookies (it was off because the portal refuses it).
