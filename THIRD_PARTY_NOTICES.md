# Third-party notices

## msrit-scraper 0.4.0

The app installs [`msrit-scraper` 0.4.0 from npm](https://www.npmjs.com/package/msrit-scraper/v/0.4.0),
pinned to that exact version in `desktop/package.json` and
`packages/scrape-worker/package.json`. Its
[upstream source](https://github.com/nawaab-code/MSRIT-scraper) is by Nawaab Labs,
under the PolyForm Strict License 1.0.0, the same licence as this repository.
Its licence is included in the installed package's `LICENSE` file.

Packaged builds include the offline OCR service supplied by the
[upstream msrit-scraper project](https://github.com/nawaab-code/MSRIT-scraper#local-ocr-service),
including its frozen Python runtime, dependencies and pinned model weights.
The service runs on the user's device after explicit permission; it does not
install packages or download model files at runtime. The app's External option
can instead call a separately operated compatible HTTP service.

The bundled helper includes its upstream licence and the distribution's
third-party dependency and model licence notices under `resources/ocr/`.
Those notices are generated from the pinned helper build and shipped alongside
the runtime. Consult them for the exact components and model versions in a
particular desktop release.

The npm dependencies of the app keep their own licences.

## The scrape-worker image

`ghcr.io/nawaab-labs/scrape-worker` is built from
`packages/scrape-worker/Dockerfile` and published by Nawaab Labs. Its own code
and `msrit-scraper` are under the PolyForm Strict License 1.0.0 (`/app/LICENSE`
in the image). It holds `msrit-scraper` without its OCR service, and no Google
Chrome.

| Component | Licence |
| --- | --- |
| `playwright-core` | Apache-2.0 |
| `ajv`, `ajv-formats`, `fast-deep-equal`, `json-schema-traverse`, `require-from-string` | MIT |
| `fast-uri` | BSD-3-Clause |
| Node.js | MIT, with the notices in its `LICENSE` file |
| Debian packages | Each package's own, in `/usr/share/doc/<package>/copyright` |

Each npm package keeps its licence file under `/app/node_modules` or
`/app/packages/scraper-host/node_modules`.
