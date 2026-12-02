# Third-party notices

## msrit-scraper 0.3.0

The app installs [`msrit-scraper` 0.3.0 from npm](https://www.npmjs.com/package/msrit-scraper/v/0.3.0),
pinned to that exact version in `desktop/package.json`. Its
[upstream source](https://github.com/nawaab-code/MSRIT-scraper) is by Nawaab Labs,
under the PolyForm Strict License 1.0.0, the same licence as this repository.
Its licence is included in the installed package's `LICENSE` file.

Automatic security-code recognition uses the separate OCR HTTP service
provided by the [upstream msrit-scraper project](https://github.com/nawaab-code/MSRIT-scraper#local-ocr-service).
Its Python dependencies and model weights are installed and run on the
service's computer; they are not bundled in this Electron app. Consult the
upstream service documentation and dependency notices for their licences.

The npm dependencies of the app keep their own licences.
