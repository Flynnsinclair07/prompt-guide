# Daybook

A private habit journal that runs entirely in the browser. Built as an
installable PWA for iPhone: add it to the Home Screen and it behaves like
a native app, offline included.

Live at **https://snipprompts.com/habit/** (noindex — not part of the site's
search footprint).

## What it does

- **Unlimited habits**, scheduled either on chosen weekdays or as a flexible
  weekly target (1–6 times a week, any days)
- **One tap to keep a day** — the circle on each card
- **Current and best streaks**, counting only the days a habit was actually due.
  Weekly habits count in weeks: a week is kept once its target is met, and the
  current, unfinished week never breaks a run
- **Habits to quit**, with a days-clean counter, a reset, and a best-clean-run record
- **Year heatmap** (dot grid), rolling consistency chart, month grid, per-habit rates
- **Daily journal** and a short list of daily goals
- **Mends** — three streak repairs to start; each full week kept without one
  earns one back, never more than three in hand. A mended day still shows as missed.
- **Morning / anytime / night** grouping on the Today page
- **Four inks**: ink, oxblood, indigo, night

## Design

Paper-and-ink: a warm off-white ground with a faint speckle, a high-contrast
serif for display type, letterspaced lowercase labels, and hand-cut tally marks
drawn as SVG. The visual language is modelled on the iOS app
[Hexis](https://apps.apple.com/app/id6790734249) at the owner's request;
the name, wordmark and icon are this project's own.

Typography uses `ui-serif` (New York on Apple platforms) and the system sans —
no webfonts, so nothing to download and nothing to break offline.

## Data

No accounts, no network calls, no analytics, no third-party anything. The data
never leaves the device, so keeping it safe is the app's job:

- **Written at once.** Every tap is saved synchronously to `localStorage`
  (key `daybook.v1`) before the screen redraws. Only journal typing is
  debounced, and that is flushed whenever the app is hidden or closed.
- **Two live copies.** Each save is mirrored to IndexedDB (database `daybook`,
  store `kv`). On launch the two are compared: if `localStorage` is missing,
  empty or unreadable, or the mirror is newer, the mirror is restored.
- **Fourteen days of history.** The last state of each day is kept in the
  `snaps` store, plus a copy taken before every restore. Settings → *Go back to
  an earlier copy* lists them.
- **Nothing is overwritten blind.** A save that will not parse is parked under
  `daybook.rescue` rather than replaced with an empty book.
- **Persistent storage** is requested (`navigator.storage.persist()`), which
  asks the browser not to evict the data under storage pressure.
- **Backups off the device.** Settings → *Save a backup file* opens the share
  sheet (Save to Files / iCloud Drive) or downloads a JSON file; it can also be
  copied as text. Restore takes a file or pasted text. The app nudges for a
  backup a week after first use and monthly after that.

What none of this can survive: deleting the app from the Home Screen, clearing
website data, or losing the phone. A backup file is the only copy that does.

On iOS the Home Screen app and Safari keep **separate** storage. To move a book
from one to the other: *Copy backup to clipboard* in one, *Restore from pasted
text* in the other.

## Files

| | |
|---|---|
| `index.html` | shell + inline SVG symbol sprite |
| `app.css` | design tokens, four ink themes, components |
| `app.js` | state, date maths, streaks, SVG drawing, views, events |
| `sw.js` | service worker — cache-first shell, network-first navigation |
| `manifest.webmanifest` | PWA manifest |
| `icons/` | generated app icons (tally marks on paper) |

No build step and no dependencies. Serve the folder over HTTPS and it works.

## Development

```sh
npx serve . -p 3111     # from the repo root, then open /habit/
```

`window.Daybook` exposes state and the streak functions for testing:

```js
Daybook.state                  // read or replace the whole store
Daybook.currentStreak(habit)
Daybook.reset()                // wipe (returns a promise)
Daybook.vault                  // the IndexedDB mirror and snapshots
await Daybook.idle()           // resolves once pending writes have landed
```

## Updating

Bump `VERSION` in `sw.js` whenever `app.js` or `app.css` changes, otherwise
installed copies keep serving the cached shell. An open app reloads itself once
when a new version takes over; saved data is untouched by updates.
