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

## JSON schema validation

The desktop app's main bundle contains these packages, which check what a
scraper returns.

- `ajv` 8.20.0, MIT, Copyright (c) 2015-2021 Evgeny Poberezkin
- `ajv-formats` 3.0.1, MIT, Copyright (c) 2020 Evgeny Poberezkin
- `fast-deep-equal` 3.1.3, MIT, Copyright (c) 2017 Evgeny Poberezkin
- `json-schema-traverse` 1.0.0, MIT, Copyright (c) 2017 Evgeny Poberezkin
- `require-from-string` 2.0.2, MIT, Copyright (c) Vsevolod Strukchinsky
- `fast-uri` 3.1.9, BSD-3-Clause, see below

### MIT License

```
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### fast-uri

```
Copyright (c) 2011-2021, Gary Court until https://github.com/garycourt/uri-js/commit/a1acf730b4bba3f1097c9f52e7d9d3aba8cdcaae
Copyright (c) 2021-present The Fastify team <https://github.com/fastify/fastify#team>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in the
      documentation and/or other materials provided with the distribution.
    * The names of any contributors may not be used to endorse or promote
      products derived from this software without specific prior written
      permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDERS AND CONTRIBUTORS BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
