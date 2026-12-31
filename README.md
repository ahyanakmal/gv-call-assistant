# GV Call Assistant

A small Chrome extension that turns a spreadsheet of phone numbers into a calm call queue inside Google Voice, one number at a time. No cloud, no API key, no subscription. Everything stays in your browser.

![Side panel](screenshots/side-panel.png)

## Why I built it

Working through a long call list means copy-pasting numbers, losing your place and forgetting what happened on each call. This tool keeps the list, dials the next number, and makes you record the outcome before you continue.

## What it does

- Imports a queue in CSV format (name, phone, company, notes) and cleans up number formats
- Opens the next number in Google Voice and presses its call button
- Follows each call: `CALLING → IN_CALL → ENDED`, and moves on only once the call has really finished
- Refuses to start a new call if a call is already showing on screen
- One-key outcomes: Connected, No answer, Voicemail, Busy, Wrong number, Callback, Do not call, Skip
- Imports a Do-Not-Call list, and blocked numbers are never dialed
- Pause, resume, recovery after a crash, CSV export of results, backup and restore

## Installation

1. Download or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select this folder.
4. Open [voice.google.com](https://voice.google.com) and then the extension's side panel.

## Please use it responsibly

This tool helps you manage *your own* calls. It is up to you to follow the Google Voice terms and the calling laws where you and the person you're calling live (consent, do-not-solicit rules, and so on). Only call people you are allowed to call.

The Google Voice page changes from time to time. If a selector breaks, the extension reports a dialing failure rather than pretending a call has started.

## Tests

```bash
npm test
```

15 tests cover number normalization, CSV parsing, call state transitions, queue progress, recovery after a crash and handling of excluded numbers.

## Structure

```
background/   service worker (queue and state machine)
content/      Google Voice page adapter
sidepanel/    the interface
lib/          tools for numbers, CSV, state and storage
tests/        node:test suites
```

## License

MIT

---

Created by **Ahyan Akmal**, from Bahawalpur (Pakistan).
[GitHub](https://github.com/ahyanakmal) · [LinkedIn](https://linkedin.com/in/ahyan-akmal-jaam-19bb4b3a2) · [Portfolio](https://github.com/ahyanakmal/portfolio)

If this was useful to you, a ⭐ on the repository would make me very happy. A bug or an idea? Open an issue, I read all of them.
