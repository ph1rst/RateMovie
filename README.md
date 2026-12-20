# RateMovie

Rate a movie or TV show once on your iPhone, or check what you rated it, and send the rating to **TMDb**, **IMDb** and **Letterboxd**.

It is a single script for [Scriptable](https://scriptable.app), a free iOS app that runs JavaScript. You can start it from the share sheet in [Callsheet](https://callsheetapp.com) or IMDb, or run it on its own and type a title.

## Why ?
I love movies and TV and have rated almost 2,000 titles. I have been manually keeping them in sync, each time having to open both IMDB and TMDb, often while I'm already in [Callsheet](https://callsheetapp.com), the fantastic movie app by [Casey Liss](https://github.com/cliss). I also wanted to check what I'd rated a title while browsing in [Callsheet](https://callsheetapp.com). This gives me a couple of taps to add or just check my ratings in a few seconds...

> **Unofficial.** This is a personal project, not affiliated with any of the services it uses. Please read [IMDb and its terms](#imdb-and-its-terms) before using the IMDb option.

## What it does

- Takes a shared link, the clipboard, or a typed title. Adding a year helps: `Dune (2021)`.
- Opens an exact link straight on the ratings screen. A typed title shows a list to pick from.
- Shows what you have already rated the title on TMDb and IMDb.
- Asks before overwriting a different rating, and sends nothing if the rating is the same.
- Lets you tick which services to use, and remembers your choice.
- Clears your rating from TMDb and IMDb, after asking first. Letterboxd ratings have to be changed in its app.
- Tries again by itself if TMDb is slow or drops the connection.
- Takes one tap from [Callsheet](https://callsheetapp.com) or IMDb: tap a rating, and it saves, takes you back to the app, and confirms with a notification and a sound.
- Comes back to tell you, with a different sound, if something couldn't be saved.

| Service | Movies | TV shows | How the rating is sent |
|---|---|---|---|
| TMDb | Yes | Yes | Official API |
| IMDb | Yes | Yes | Presses the buttons on IMDb's own web page, in a web view you are signed in to |
| Letterboxd | Yes | No | Opens the Letterboxd app with the rating filled in (half of your score, in stars). You save it there |

## What you need

- An iPhone with [Scriptable](https://apps.apple.com/app/id1405459188). The steps below were written for version 1.8.
- A free [TMDb](https://www.themoviedb.org) account and API Read Access Token. TMDb is always needed, because it is also used to find titles.
- Optional: an IMDb account.
- Optional: the Letterboxd app.

## Install

### 1. Add the script

Either:

- download `RateMovie.js`, rename it to `Rate Movie.js` (with a space), and save it to the **Scriptable** folder in iCloud Drive, or
- tap **+** in Scriptable, paste in the contents of `RateMovie.js`, and name the script `Rate Movie`.

The name matters, because the shortcut looks for a script called `Rate Movie`.

### 2. Get a TMDb Read Access Token

TMDb gives each user their own free token, which lets the script search for titles and save your ratings.

1. Create a free account at [themoviedb.org](https://www.themoviedb.org/signup), or sign in. This is easiest in a web browser.
2. Open **Settings > API**, or go straight to [themoviedb.org/settings/api](https://www.themoviedb.org/settings/api).
3. If you don't have an API key yet, request one. Choose personal use, fill in the short form and accept the terms. For the description, something like "Personal script to rate movies from my iPhone" is fine.
4. The page then shows two codes. Copy the **API Read Access Token**, the very long one that starts with `eyJ`. Don't use the shorter **API Key**, as it won't work here.
5. Paste the token into Rate Movie when it asks on the first run.

Treat the token like a password: don't share it or post it in an issue. The script keeps it in your iPhone's Keychain, so you only enter it once.

### 3. Run it once

1. Run the script and paste the token when asked.
2. Approve the script on the TMDb page that opens, then close the page.
3. Rate something. If IMDb is ticked, you will be offered an IMDb sign-in. Tick **Keep me signed in**, then close the page.
4. Allow notifications when iOS asks for Scriptable. That is how you hear and see that a rating was saved.

### 4. Add it to the share sheet

In the Shortcuts app, create a shortcut named `Rate Movie`:

Or Download it here: [Rate Movie iOS Shortcut](https://www.icloud.com/shortcuts/ecc60ce1b6cb4193871ae698cc9b8fce)

1. In the shortcut's details, turn on **Show in Share Sheet**, and set it to receive **URLs** and **Text**.
2. Set **If there's no input** to **Get Clipboard**.
3. Add Scriptable's **Run Saved Script** action and set it up like this:

| Setting | Value |
|---|---|
| Script | Rate Movie |
| Input type | Text, with **Shortcut Input** in the field |
| Allow Long Running | On |

## Use

1. In [Callsheet](https://callsheetapp.com) or IMDb, open a title and tap **Share > Rate Movie**.
2. Check the ticks, then tap a rating from 10 to 1. The list closes while it saves.
3. You are taken back to the app, and a notification says where the rating was saved.

If you had rated the title differently, it asks before overwriting. The list also comes back if something goes wrong, or if saving takes longer than 8 seconds. With Letterboxd ticked, a movie opens there once the other services are done.

If you start the script on its own, the list stays open and shows the result. Tap **Done** to close it.

To clear a rating, tick TMDb or IMDb on the ratings screen, tap **Clear rating**, then confirm. This can't be undone. For Letterboxd, the script finds the film in the app and you change it there.

To rate something else, tap **‹** on the ratings screen and type a title.

To change the sounds, edit `SOUND_SAVED` and `SOUND_FAILED` near the top of the script. Scriptable's documentation [lists the ones you can use](https://docs.scriptable.app/notification/).

## Privacy

- The script contains no keys or passwords. Your TMDb token and session are kept in the iOS Keychain.
- You type your IMDb password into IMDb's own page. The script never reads or stores it.
- There is no server and no analytics. The script only talks to TMDb and IMDb, and opens other apps by link.
- Clipboard text is not sent anywhere until you tap **Search**. The exception is a [Callsheet](https://callsheetapp.com), IMDb or TMDb link, which is looked up straight away.

## Limits

- It rates whole shows, not single seasons or episodes.
- The IMDb step depends on the layout of IMDb's page, so a redesign can break it. TMDb and Letterboxd would keep working.
- IMDb can take a few seconds to load. It starts loading while you choose a rating.

## Troubleshooting

| Problem | Try |
|---|---|
| The shortcut opens a blank page | Check that the **Run Script** action has Rate Movie selected |
| "TMDb sign-in failed" | Close the list and run the script again to reconnect |
| No notification or sound | Check that the phone isn't on silent or in a Focus, and that Scriptable may send notifications in the iOS Settings app |
| "IMDb didn't save it", signed out | Tap **Sign in to IMDb and retry**, and tick **Keep me signed in** |
| "IMDb didn't save it", other reasons | Tap **Show the page and retry**. You can also tap the star yourself while the page is open |

If it still fails, open an issue with the **Reason** line, your iOS version and your Scriptable version. Never post your TMDb token.

## IMDb and its terms

IMDb has no public API for submitting ratings. This script loads the title's page and presses the rating buttons for you, one title at a time, when you ask it to.

[IMDb's conditions of use](https://www.imdb.com/conditions) restrict robots, screen scraping and similar tools without written consent. Read them and decide for yourself, as you use this option at your own risk. To leave IMDb out, untick it. Its page is then never loaded.

## Credits

- This product uses the TMDB API but is not endorsed or certified by TMDB. Title data and posters come from [TMDB](https://www.themoviedb.org).
- Letterboxd opens through its published [x-callback-url links](https://github.com/Letterboxd/letterboxd-ios-x-callback-url).
- Runs in [Scriptable](https://scriptable.app) by Simon B. Støvring.
- Works with links from [Callsheet](https://callsheetapp.com) by [Casey Liss](https://github.com/cliss).

All names and trademarks belong to their owners.

## Licence

[MIT](LICENSE)