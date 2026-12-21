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
- **Amount goals** — a habit can ask for a number (20 pages, 30 minutes, 5 km).
  The card counts up and down, the day is kept when the number is reached, and
  tapping the figure lets you type an exact amount
- **Current and best streaks**, counting only the days a habit was actually due.
  Weekly habits count in weeks: a week is kept once its target is met, and the
  current, unfinished week never breaks a run
- **Habits to quit**, with a days-clean counter, a reset, and a best-clean-run record
- **Year heatmap** (dot grid), rolling consistency chart, month grid, per-habit rates
- **Daily journal** and a short list of daily goals
- **Plan** — the day drawn to scale. Type a task in one line (`gym 6pm 45m`)
  and it is placed where it falls and drawn as long as it lasts; overlapping
  tasks sit side by side. A task can be linked to a habit, and then one mark
  keeps both. Tasks are the same list the journal calls goals
- **Routines** — named sets of steps, each with its own timer, run one after
  the other; plus a stopwatch. Timers are worked out from the clock, so locking
  the phone or switching apps never loses time
- **Reminders with a cue** — a habit can carry a cue ("after dinner") and a
  time. *Add the alert to Calendar* hands the phone's Calendar a repeating
  event with an alert, as a standard `.ics` file. Tasks can be sent the same way
- **Together** — a habit can be kept with other people. One person starts a
  group and passes on its code; each member marks their own days and sees the
  others' week and streak. See *Groups* below
- **Mends** — three streak repairs to start; each full week kept without one
  earns one back, never more than three in hand. A mended day still shows as missed.
- **The week in review** — on the first day of each week (Monday by default) the
  Today page opens with last week's average, a bar for each day, and the three
  habits that slipped most. It is always on the stats page too.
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

No accounts, no analytics, no third-party anything. Unless a recovery code is
turned on, nothing leaves the device at all. Keeping the data safe is the app's job:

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

What none of that can survive: deleting the app from the Home Screen, clearing
website data, or losing the phone. Two things do: a backup file, or a recovery code.

### Recovery code

Optional, one tap to turn on. The app makes a twelve-character code
(`K7QM-2HXD-9RFT`; ~59 bits, no look-alike characters) and from then on keeps an
encrypted copy of the book online, sent again about a second after every change.
Typing the code into a fresh install brings everything back, and two installs on
the same code stay in step (useful on iOS, where Safari and the Home Screen app
do not share storage).

- The code never leaves the device. PBKDF2-SHA-256 (200,000 rounds) turns it
  into three independent values: a 128-bit id (where the copy lives), a write
  key (sent in `X-Daybook-Key`) and an AES-256-GCM key (never sent).
- The book is gzipped and encrypted on the device, with a fresh IV each time.
  The store only ever holds ciphertext and a hash of the write key.
- Before sending, the app checks what the store has. If another device changed
  it, the later change wins and the other version is kept under *earlier copies*.
  A blank, never-used page is never sent over an existing copy.
- No signal or store down: everything keeps working on the device, and the
  copy is sent later (retry after 5 s, 15 s, 1 min, then every 5 min).
- *Erase everything* and *Turn off* both delete the online copy.
- There is no reset: lose the code and the device, and the copy cannot be opened
  by anyone.

The store is `vault/` — one Netlify Function over Netlify Blobs, deployed as its
own project (`daybook-vault.netlify.app`). `GET`, `PUT`, `DELETE /book/:id`; the
first `PUT` claims an id for its write key; 1.5 MB per book; rate-limited per IP.
It is deployed by hand from that folder (`netlify deploy --prod`), not by this
repo's GitHub Pages build.

On iOS the Home Screen app and Safari keep **separate** storage. To move a book
from one to the other: *Copy backup to clipboard* in one, *Restore from pasted
text* in the other.

### Groups

A group is a 12-character code passed on by hand. From it the app derives an
id, a group key and an encryption key (PBKDF2, a different salt from recovery
codes). Each member stores one small note — display name, the habit's name and
the days it was marked over the last five weeks — encrypted with AES-256-GCM on
the phone. The server (`vault/netlify/functions/group.mts`) holds only
ciphertext: it cannot read a name, a habit or a mark.

- Only `?new=1` can start a group; joining needs one that exists
- Each member's note can only be replaced by the phone that wrote it
- The person who started it can remove a member (who cannot return on the same
  seat), and closes the group for everyone by leaving
- Anyone can hide another member on their own phone
- Up to twelve people; membership travels in the book, so a restore keeps it

### What a web app cannot do

Siri and Shortcuts, Home Screen widgets, an Apple Watch app and reading the
phone's Calendar are not open to web pages on iOS. A web page also cannot ring
by itself once it is closed, which is why reminders go through Calendar.

## Files

| | |
|---|---|
| `index.html` | shell + inline SVG symbol sprite |
| `app.css` | design tokens, four ink themes, components |
| `app.js` | state, date maths, streaks, SVG drawing, views, events |
| `sw.js` | service worker — cache-first shell, network-first navigation |
| `manifest.webmanifest` | PWA manifest |
| `icons/` | generated app icons (tally marks on paper) |
| `vault/` | the online store for recovery codes and groups (Netlify Functions + Blobs) |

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
Daybook.cloud                  // recovery code: enable(), find(code), sync(), status()
Daybook.weekReview()           // last week's figures, or null
await Daybook.idle()           // resolves once pending writes have landed
```

## Updating

Bump `VERSION` in `sw.js` whenever `app.js` or `app.css` changes, otherwise
installed copies keep serving the cached shell. An open app reloads itself once
when a new version takes over; saved data is untouched by updates.
