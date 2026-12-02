/**
 * The version of the vendored `msrit-scraper` (see `desktop/vendor` and the
 * README), reported to the server with every send as `client.library_version`.
 * `test/pushBody.test.ts` fails if it drifts from the tarball in package.json.
 */
export const LIBRARY_VERSION = '0.2.0'
