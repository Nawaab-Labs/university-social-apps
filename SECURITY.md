# Security policy

The Better University desktop app handles a student's college portal details,
their records and a Google sign-in on their own computer, so we take reports
about it seriously.

## Report a problem privately

Use GitHub's private vulnerability reporting:

1. Open the **Security** tab of this repository.
2. Choose **Report a vulnerability** and describe what you found.

Only the maintainers can see the report. Please do not open a public issue or
pull request, or post in a discussion, about a vulnerability before it is fixed.

If the **Report a vulnerability** button is missing, open a public issue that
says only that you want to report a security problem, with no details, and a
maintainer will set up a private channel.

## What to include

- The app version (the app's window shows it, and so does the name of the file
  you downloaded) and your operating system.
- The steps that show the problem, and what you expected to happen.
- What an attacker could do with it.

**Never put real student data in a report**: no real USN, date of birth, portal
cookie, token, saved portal page or screenshot of one. Invented values are
enough to show the problem. If you came across real data or a real secret while
looking, say where, and do not copy it.

## What is in scope

- The Electron app in `desktop/`: how it stores the portal details and the
  Better University session, what its windows can reach, the Google sign-in, and
  what it sends to the server.
- The release process in `.github/workflows/`: for example a way to run
  workflow code with the signing secrets, or to publish a build that did not come
  from a `desktop-v*` tag on `main`.
- The signed and notarized macOS builds and the checksums published with each
  release.

Problems in the college portal itself, in Google, or in a third-party package
belong with their owners. Tell us as well if the app makes one worse.

## Supported versions

The project is at its first test builds. Only the latest release gets fixes.

## What happens next

A maintainer will reply in the report, tell you whether we can reproduce it, and
keep you informed until it is fixed. When a fix ships we will credit you in the
release notes if you want that.
