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
- **Mends** — three streak repairs to start, one more for each full week kept,
  never more than three at a time. A mended day still shows as missed.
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

Everything is in `localStorage` under the key `daybook.v1`. No accounts,
no network calls, no analytics, no third-party anything. Settings → backup
exports a JSON file (or copies it to the clipboard) and restores from one.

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
Daybook.reset()                // wipe
```

## Updating

Bump `VERSION` in `sw.js` whenever `app.js` or `app.css` changes, otherwise
installed copies keep serving the cached shell.
