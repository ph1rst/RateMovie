# RateMovie

One Scriptable (iOS) script, `RateMovie.js`, that sends a 1-10 rating to TMDb, IMDb and Letterboxd. The code's comments explain how it works, and `README.md` covers setup and use. This file covers what they don't.

## Working on it

- If asked a question about a change, answer it and wait for a go-ahead before changing code.
- Run the tests after any change to `RateMovie.js`: `cd test && npm install && npm test`. `npm test -- "one tap"` runs only the tests whose names match. See `test/README.md`.
- The tests are a simulation. Say plainly what has only been tested there and what has been tried on a phone.
- If the code a breakage targets changes, update `test/breakage.js` too.
- Each release: bump the version and date in the script's header, and update `README.md` if behaviour changed.
- Reports and screenshots from a real phone beat docs and inference. Measure layout, don't guess it.
- This repo is public. Never put tokens, sessions or personal details in code, tests, commits or issues.

## Decisions to keep

- **IMDb: only press the page's own buttons.** No private API calls, header spoofing, hooking the page's `fetch` or ad blocking. If IMDb is unticked, its page is never loaded.
- **TMDb is always required**, as it does every lookup. Its attribution line stays on the first screen.
- **Secrets live only in the iOS Keychain.**
- **Clipboard text goes nowhere until Search is tapped.** Callsheet, IMDb and TMDb links are looked up at once.
- **Ask before overwriting or clearing a rating**, and send nothing if the rating is the same.
- **One list redrawn in place, not alerts.** Alerts close on every tap, can't show posters, and made ten ratings scroll.
- **One-tap finish only when shared from Callsheet or IMDb**, with nothing to ask and IMDb not already known to fail. Otherwise there is no app to go back to, or something to show first.
- **Whatever finishes after the list closes must report back**, with a banner and a sound. The list returns for a question, a failure, or after 8 seconds.
- **The script takes you back, not the Shortcut.** Only the script knows the title's link and which app it came from.

## Tried and dropped

- A new web view for each sign-in or try: cookies without an expiry die with their web view. Use one per run.
- A loop on a timer inside the IMDb page: iOS pauses timers off screen, and the page can reload itself. Poll from the script with one-shot page scripts.
- Waiting for `loadURL` to finish: it waits for ads. Start the load, then poll.
- Judging sign-in by the page's sign-in and sign-out links alone: often unclear. Use the page data first.
- Time limits in seconds as proof of "not rated" or "saved": an iOS pause can count as proof. Count looks, and wait for IMDb's reply.

## Quirks

**IMDb page (December 2026)**

- `__NEXT_DATA__` holds `"account":{"isLoggedIn":…}`, which decides the page's sign-in state.
- While your rating loads, the button shows a spinner but already says "Rate". "Not rated" is only true once the spinner has gone.
- A new rating shows at once and is put back if IMDb refuses it, so seeing it isn't proof.
- Star labels such as `Rate 7` are English only. Other languages go by position.
- "Remove rating" is only in the box once the title is rated.

**Scriptable and iOS**

- A list can't close itself. Only a tap on a row or cell marked beforehand (`dismissOnSelect`, `dismissOnTap`) closes it. The docs don't say whether `onSelect` runs before or after closing, so the code allows for both.
- Button cells ignore `titleFont` and `titleColor`, so on the ratings screen only ☐ or ☑ shows whether a service is ticked.
- There is a `piano_error` sound, but no `piano_failure`.
- Shared input can be in `args.shortcutParameter`, `args.urls` or `args.plainTexts`, as text, a link, a list or a dictionary.

**TMDb, Letterboxd and Callsheet**

- TMDb can serve an old rating for hours, so requests for details carry a cache-busting parameter.
- TMDb can answer a DELETE with nothing, which isn't valid JSON.
- TMDb error codes 3 and 17 mean the approval failed. The token is still good.
- TMDb's `/find` returns an episode, not a show, for an IMDb episode link. Episodes and seasons are refused on purpose.
- Letterboxd links can log a film with a rating, but can't edit or clear an entry.

## Tested on a phone

Version 1.2.0 on an iPhone 17 Pro: normal use, the `piano_error` sound while Scriptable is on screen, and clearing an IMDb rating.

Not confirmed on a phone:

- notifications turned off, when a one-tap save might go back with no confirmation
- IMDb in another language
- how the ratings screen fits on other iPhones
