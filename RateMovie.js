// Rate Movie: one 1-10 rating for a movie or TV show, sent to the services you tick.
// Runs in Scriptable on iPhone. Secrets stay in the iOS Keychain.
// Version 1.2.0 (20 December 2026)
//
// TMDb: official API. This product uses the TMDB API but is not endorsed or certified
//       by TMDB.
// IMDb: no official write API exists, so this loads the title's real IMDb page in
//       a web view you are signed in to and presses the page's own star, Rate and
//       Remove rating buttons. It starts loading while you choose a rating. If it
//       fails, it can show you the page while it tries, and you can finish by hand.
// Letterboxd: opens the Letterboxd app with the rating filled in, using the link
//       format Letterboxd publishes. You confirm the film and save it there.
//       github.com/Letterboxd/letterboxd-ios-x-callback-url

const API = "https://api.themoviedb.org/3"
const KEY_TOKEN = "ratemovie.tmdb.token"
const KEY_SESSION = "ratemovie.tmdb.session"
const KEY_SERVICES = "ratemovie.services"
const KEY_IMDB_SETUP = "ratemovie.imdb.setup2"
const SERVICES = ["TMDb", "IMDb", "Letterboxd"]
const TMDB_TRIES = 3
const TMDB_TIMEOUT_S = 10 // how long TMDb may stay silent before it is asked again
const IMDB_LOAD_MS = 12000 // how long a page gets before it is reloaded, once
const IMDB_LOOK_MS = 100 // how often the page is asked what it shows
// How many looks in a row must agree before they are believed: once IMDb has clearly
// answered, or if that can't be seen. This isn't counted in seconds, as iOS can pause
// everything for a while.
const IMDB_SURE = 4
const IMDB_UNSURE = 30
const PATIENCE_MS = 8000 // how long a save may take before the list comes back to show it

// Change these to any sound listed at docs.scriptable.app/notification, or null for none.
const SOUND_SAVED = "event"
const SOUND_FAILED = "piano_error"

// ---------- small helpers ----------

const getKey = k => (Keychain.contains(k) ? Keychain.get(k) : null)
const dropKey = k => { if (Keychain.contains(k)) Keychain.remove(k) }

async function ask(title, message, actions, cancel = "Cancel") {
  const a = new Alert()
  a.title = title
  a.message = message || ""
  actions.forEach(t => a.addAction(t))
  if (cancel) a.addCancelAction(cancel)
  return a.presentAlert() // index of the action, -1 if cancelled
}

const sleep = ms => new Promise(resolve => Timer.schedule(ms, false, () => resolve()))

function withTimeout(promise, ms, what) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = Timer.schedule(ms, false, () => reject(new Error(`${what} timed out`)))
  })
  const stop = () => timer.invalidate()
  return Promise.race([promise, timeout]).then(
    v => { stop(); return v },
    e => { stop(); throw e }
  )
}

// Tries again after a dropped connection or a fault at the other end, but not after a
// clear answer such as "not found" or "sign in again".
async function retry(work) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work()
    } catch (e) {
      const clear = e.status && e.status < 500 && e.status !== 429
      if (clear || attempt === TMDB_TRIES) throw e
      console.log(e.message + ". Trying again.")
      await sleep(500 * attempt)
    }
  }
}

// Shows a page to sign in on, even if it never quite finishes loading.
async function showPage(view, url) {
  await withTimeout(view.loadURL(url), 8000, "The page").catch(e => console.log(e.message))
  await view.present(true)
}

// ---------- TMDb ----------

async function tmdb(path, { params = {}, body = null, method = body ? "POST" : "GET" } = {}) {
  const query = Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&")
  return retry(async () => {
    const req = new Request(API + path + (query ? "?" + query : ""))
    req.method = method
    req.timeoutInterval = TMDB_TIMEOUT_S
    req.headers = {
      Authorization: "Bearer " + getKey(KEY_TOKEN),
      Accept: "application/json",
      "Content-Type": "application/json;charset=utf-8",
    }
    if (body) req.body = JSON.stringify(body)
    const json = method === "DELETE" ? parseReply(await req.loadString()) : await req.loadJSON()
    const status = req.response.statusCode
    if (status >= 400 || json.success === false) {
      const err = new Error(`TMDb: ${json.status_message || "HTTP " + status}`)
      err.status = status
      err.code = json.status_code
      throw err
    }
    return json
  })
}

// A deletion may be answered with nothing at all, which isn't valid JSON.
function parseReply(text) {
  try {
    return JSON.parse(text) || {}
  } catch (e) {
    return {}
  }
}

// Clears what failed so the next run asks again. Codes 3 and 17 mean the session
// was refused or not approved, so the token itself is still good.
function forgetTmdb(e) {
  dropKey(KEY_SESSION)
  if (![3, 17].includes(e.code)) dropKey(KEY_TOKEN)
}

async function setUpTmdb() {
  if (!getKey(KEY_TOKEN)) {
    const a = new Alert()
    a.title = "TMDb access token"
    a.message = "Paste the API Read Access Token (the long one) from themoviedb.org > Settings > API."
    a.addSecureTextField("eyJ...")
    a.addAction("Save")
    a.addCancelAction("Cancel")
    if ((await a.presentAlert()) === -1) return false
    const token = a.textFieldValue(0).replace(/\s/g, "")
    if (!token) return false
    if (!/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
      await ask("That isn't the right token", "Copy the API Read Access Token, not the shorter API Key, then run the script again.", [], "OK")
      return false
    }
    Keychain.set(KEY_TOKEN, token)
  }
  if (!getKey(KEY_SESSION)) {
    const { request_token } = await tmdb("/authentication/token/new")
    const go = await ask(
      "Approve on TMDb",
      "Sign in on the next page, tap Approve, then close the page.",
      ["Continue"]
    )
    if (go === -1) return false
    await showPage(new WebView(), "https://www.themoviedb.org/authenticate/" + request_token)
    try {
      const { session_id } = await tmdb("/authentication/session/new", { body: { request_token } })
      Keychain.set(KEY_SESSION, session_id)
    } catch (e) {
      if ([3, 17].includes(e.code)) e.message = "The approval wasn't finished, or it expired."
      throw e
    }
  }
  return true
}

// ---------- IMDb ----------

// One web view for the whole run. Cookies without an expiry date can vanish with
// the web view that received them, so signing in and rating must share it.
let imdbView = null
function imdbPage() {
  if (!imdbView) imdbView = new WebView()
  return imdbView
}

// Starts the web view and the connection to IMDb while a title is still being looked up.
async function warmUpImdb() {
  try {
    if (!imdbView) await imdbPage().loadHTML('<link rel="preconnect" href="https://www.imdb.com">')
  } catch (e) { /* the title's page still loads, only no sooner */ }
}

// The page that is open: for which title, which try it is, when it started, whether it
// has been seen loading your rating, and for how many looks in a row it has been done.
const noPage = () => ({ id: null, tries: 0, startedAt: 0, sawLoading: false, doneLooks: 0 })
let imdb = noPage()

// Whether "no rating" can be believed yet. A page that was seen loading your rating has
// IMDb's answer once that stops.
const settled = () => imdb.doneLooks >= (imdb.sawLoading ? IMDB_SURE : IMDB_UNSURE)

async function signInToImdb() {
  await letImdbSleep()
  imdb.id = null // so the title's page is opened again afterwards
  await showPage(imdbPage(), "https://www.imdb.com/registration/signin")
  Keychain.set(KEY_IMDB_SETUP, "1")
}

// Starts loading and returns. Waiting for the load to finish would mean waiting
// for ads too, so the page is asked what it shows instead. The first try uses the
// ratings page, which has the same star button and half the code of the main one.
async function openOnImdb(id, tries = 1) {
  const again = imdb.id === id
  const mine = imdb = { ...noPage(), id, tries, startedAt: Date.now() }
  if (again) {
    // Mark the old page, so it isn't mistaken for the new one while that loads.
    const mark = imdbPage().evaluateJavaScript("window.rateMovieOld = true; 0", false)
    await withTimeout(mark, 1000, "IMDb page").catch(() => {})
    if (imdb !== mine) return // another title was opened meanwhile
  }
  imdbPage()
    .loadURL(`https://www.imdb.com/title/${id}/${tries === 1 ? "ratings/" : ""}`)
    .catch(e => console.log("IMDb load: " + e.message))
}

// Runs inside the page: does one thing (look, open, star, send or remove) and says what
// the page shows. It keeps no state or timers there, because a page can reload itself,
// and iOS pauses timers in pages that aren't on screen.
function imdbScript(id, action, rating, replaces, pressedAt) {
  return `(function () {
    if (window.rateMovieOld || location.pathname.indexOf("/title/${id}/") < 0) return "null";
    var all = function (q) { return Array.prototype.slice.call(document.querySelectorAll(q)); };
    var bars = all('[data-testid="rating-button__user-rating"], [data-testid="hero-rating-bar__user-rating"]');
    var openBox = function () { return document.querySelector(".ipc-rating-prompt"); };
    var box = openBox();
    var shown = null;
    bars.forEach(function (b) {
      var m = b.textContent.match(/\\d+/);
      if (m && shown === null) shown = Number(m[0]);
    });
    // The page's own data says whether you are signed in. If that is ever missing, go by
    // the links, but not while the page is still arriving.
    var data = document.getElementById("__NEXT_DATA__");
    var flag = data && data.textContent.match(/"account":\\{[^{}]*"isLoggedIn":(true|false)/);
    var signedIn = flag ? flag[1] === "true" : all('a[href*="/registration/logout"]').length > 0;
    var signedOut = flag ? !signedIn : !signedIn && document.readyState !== "loading" &&
      all('a[href*="/registration/signin"]').length > 0;
    // While your rating loads, the page shows a spinner and already says "Rate".
    var loading = !bars.length ||
      all('[data-testid="rating-button__loading"], [data-testid="hero-rating-bar__loading"]').length > 0;
    var press = function (b) {
      if (!b || b.disabled || b.getAttribute("aria-disabled") === "true") return false;
      b.click();
      return true;
    };
    // Whether IMDb has answered anything the page asked it since pressedAt.
    var now = performance.now(), answered = false;
    try {
      performance.setResourceTimingBufferSize(2000);
      answered = performance.getEntriesByType("resource").some(function (r) {
        return r.name.indexOf("https://api.graphql.imdb.com") === 0 && r.startTime > ${pressedAt} - 5;
      });
    } catch (e) {}
    var pressed = false, action = "${action}";
    if (action === "open") {
      var buttons = bars.map(function (b) { return b.querySelector("button"); });
      pressed = press(buttons.filter(function (b) { return b && b.getClientRects().length; })[0] || buttons[0]);
    } else if (action === "star") {
      // The label is only "Rate 7" in English. In other languages, go by position.
      pressed = press(box && (box.querySelector('button[aria-label="Rate ${rating}"]') ||
        box.querySelectorAll(".ipc-starbar__rating__button")[${rating} - 1]));
    } else if (action === "send" && (shown === null || shown === ${replaces})) {
      pressed = press(box && box.querySelector(".ipc-rating-prompt__rate-button"));
    } else if (action === "remove" && shown !== null && shown === ${replaces}) {
      // This is "Remove rating", which IMDb adds to the box once you have rated a title.
      pressed = press(box && box.querySelector(".ipc-rating-prompt__secondary-button"));
    }
    return JSON.stringify({
      shown: shown, loading: loading, found: bars.length > 0, box: !!openBox(), pressed: pressed,
      now: now, answered: answered,
      account: signedIn ? "signed in" : signedOut ? "signed out" : "unclear"
    });
  })()`
}

// null means the page isn't there yet, or didn't answer. The script checks that
// the page is for this title, so a star can't land on another one.
async function imdbDo(id, action = "look", rating = null, replaces = null, pressedAt = Infinity) {
  const page = imdb
  let state = null
  try {
    const script = imdbScript(id, action, rating, replaces, pressedAt)
    state = JSON.parse(await withTimeout(imdbPage().evaluateJavaScript(script, false), 3000, "IMDb page"))
  } catch (e) { /* still loading, or paused */ }
  if (state && state.found && state.loading) page.sawLoading = true
  page.doneLooks = state && !state.loading ? page.doneLooks + 1 : 0
  return state
}

// iOS pauses a page that isn't on screen. Asking it something twice a second
// keeps it going while you are busy with the list or a question.
let awake = null
function keepImdbAwake() {
  if (awake) return
  const loop = { on: true }
  const stopped = new Promise(resolve => { loop.stop = resolve })
  loop.done = (async () => {
    while (loop.on) {
      await imdbDo(imdb.id)
      await Promise.race([sleep(500), stopped])
    }
  })()
  awake = loop
}
async function letImdbSleep() {
  if (!awake) return
  const loop = awake
  awake = null
  loop.on = false
  loop.stop()
  await loop.done
}

const imdbTrouble = state =>
  !state ? "the page didn't answer"
    : !state.found ? "the page has no rating button"
    : state.loading ? "IMDb never finished loading your rating" : "the rating box didn't work"

// Opens the title's page and finds out what you rated it: { rating } with null for
// none, or { why, account }. Started as early as possible, as it is the slow part.
// Asking again for the same title gives the same answer; asking for another title
// makes this one give up.
const MOVED_ON = { why: "another title was opened", account: "unclear" }
let reading = null
function readImdb(id) {
  if (!reading || reading.id !== id) {
    const result = readImdbPage(id).catch(e => ({ why: e.message, account: "unclear" }))
    reading = { id, result }
  }
  return reading.result
}

async function readImdbPage(id) {
  await letImdbSleep()
  if (!reading || reading.id !== id) return MOVED_ON
  await openOnImdb(id)
  let answer = null
  while (!answer) {
    if (imdb.id !== id) return MOVED_ON
    const state = await imdbDo(id)
    if (imdb.id !== id) return MOVED_ON
    if (state && state.shown !== null) answer = { rating: state.shown }
    else if (state && state.account === "signed out") answer = { why: "signed out", account: "signed out" }
    else if (settled()) answer = { rating: null }
    else if (imdb.doneLooks || Date.now() - imdb.startedAt <= IMDB_LOAD_MS) await sleep(IMDB_LOOK_MS)
    else if (imdb.tries === 1) await openOnImdb(id, 2)
    else answer = { why: imdbTrouble(state), account: state ? state.account : "unclear" }
  }
  keepImdbAwake()
  return answer
}

// Opens the rating box, then picks the star and sends it, or removes your rating if
// rating is null. Stops before that if it meets a rating other than replaces, the old
// one you agreed to change (null for none). go.on = false makes it give up early.
//
// The page shows a change before IMDb has accepted it, and puts the old rating back if
// IMDb refuses. So it counts once IMDb has answered and the page still shows it.
const NOT_KEPT = { ok: false, why: "IMDb didn't keep the change", account: "signed in" }
async function pressStars(id, rating, replaces, go = { on: true }) {
  let step = "open", openedAt = 0, pressedAt = Infinity, rightLooks = 0, answeredLooks = 0, state = null
  let until = Date.now() + IMDB_LOAD_MS
  while (go.on && Date.now() < until) {
    let action = step
    if (step === "open" && state && state.box) action = rating === null ? "remove" : "star"
    else if (step === "open") action = Date.now() - openedAt > 1500 ? "open" : "look"
    if (step === "send" && !settled() || step === "sent") action = "look"

    state = await imdbDo(id, action, rating, replaces, pressedAt)
    if (state) {
      const right = state.found && !state.loading && state.shown === rating
      rightLooks = right ? rightLooks + 1 : 0
      if (step === "sent") {
        if (state.answered) answeredLooks++
        const kept = answeredLooks >= IMDB_SURE || rightLooks >= IMDB_UNSURE
        if (right && kept) return { ok: true, changed: true }
        // Answered, but the old rating is back: IMDb refused, so don't wait much longer.
        if (answeredLooks && !right && !state.loading) until = Math.min(until, Date.now() + 1500)
      } else {
        if (right && (rating !== null || settled())) return { ok: true, changed: false }
        if (state.shown !== null && state.shown !== replaces && !right) {
          return { ok: false, why: `it already has a rating of ${state.shown}`, current: state.shown }
        }
      }
      if (state.account === "signed out") return { ok: false, why: "signed out", account: "signed out" }
      if (state.pressed) {
        if (action === "open") openedAt = Date.now()
        if (action === "star") step = "send"
        if (action === "send" || action === "remove") {
          step = "sent"
          pressedAt = state.now
          until = Date.now() + IMDB_LOAD_MS
        }
      } else if (step === "send" && !state.box) {
        step = "open" // the page was replaced, and the box went with it
      }
    }
    await sleep(IMDB_LOOK_MS)
  }
  if (step === "sent") return NOT_KEPT
  return { ok: false, why: imdbTrouble(state), account: state ? state.account : "unclear" }
}

// Sends the rating, reloading the page once if it gets stuck. That is safe, as it
// looks at your rating again before sending anything.
async function saveOnImdb(id, rating, replaces) {
  await letImdbSleep()
  if (imdb.id !== id) await openOnImdb(id)
  const result = await pressStars(id, rating, replaces)
  if (result.ok || result.current || result.why === "signed out" || imdb.tries > 1) return result
  console.error("IMDb: " + result.why)
  await openOnImdb(id, 2)
  const again = await pressStars(id, rating, replaces)
  // Already right after the reload means that the first try did work.
  return again.ok && result === NOT_KEPT ? { ok: true, changed: true } : again
}

// Does it with the page on screen, so you can see where it stops and finish by hand.
// Returns once you close the page, with a function that says how it went.
async function showImdb(id, rating, replaces) {
  await letImdbSleep()
  await openOnImdb(id, 2)
  const closed = imdbPage().present(true)
  const go = { on: true }
  const attempt = pressStars(id, rating, replaces, go)
  await closed
  go.on = false
  return async () => {
    const result = await attempt
    if (result.ok && result.changed) return result
    if (await keptOnImdb(id, rating)) return { ok: true, changed: true } // done by hand
    return result.ok ? NOT_KEPT : result
  }
}

// Whether the page shows this rating (null for none) and goes on showing it. It may
// need a moment to answer after it has been closed.
async function keptOnImdb(id, rating) {
  let looks = 0
  for (const until = Date.now() + IMDB_LOAD_MS; Date.now() < until; await sleep(IMDB_LOOK_MS)) {
    const state = await imdbDo(id)
    if (state && (!state.found || state.loading || state.shown !== rating)) return false
    looks = state ? looks + 1 : 0
    if (looks === IMDB_UNSURE) return true
  }
  return false
}

// Ends whatever is still going on with the page.
async function leaveImdb() {
  const last = reading
  reading = null
  imdb = noPage()
  await letImdbSleep()
  if (last) await last.result
}

// ---------- Letterboxd ----------

// Starts a log entry with the rating filled in. Letterboxd has no link for changing an
// entry you already have, so for clearing a rating this only finds the film.
// backTo: a link Letterboxd opens once you save or cancel there.
function openInLetterboxd(item, rating, backTo) {
  const name = encodeURIComponent(item.title)
  if (rating === null) {
    Safari.open(`letterboxd://x-callback-url/search?query=${name}&type=film`)
    return
  }
  const back = encodeURIComponent(backTo)
  const then = backTo ? `&x-success=${back}&x-cancel=${back}` : ""
  Safari.open(`letterboxd://x-callback-url/log?name=${name}&rating=${rating / 2}${then}`)
}

// ---------- finding the movie or show ----------

// TMDb and Callsheet links both carry the TMDb id: /movie/123 or /tv/123.
const ID_LINK = /(?:themoviedb\.org|callsheetapp\.com|callsheet:\/\/open)\/(movie|tv)\/(\d+)([^\s?#]*)/

const IMDB_ID = /\btt\d{7,}\b/
const isLink = text => IMDB_ID.test(text) || ID_LINK.test(text)

// Links are long, so the list names where they came from instead.
function shortName(text) {
  if (!isLink(text)) return text
  if (IMDB_ID.test(text)) return "IMDb link"
  return /callsheet/.test(text) ? "Callsheet link" : "TMDb link"
}

// What the share sheet or a shortcut passed in. It can arrive as text, a link, a
// list or a dictionary, so collect every string and prefer one with a known link.
function sharedText() {
  const strings = v => (v && typeof v === "object" ? Object.values(v).flatMap(strings) : [v])
  const found = strings([args.shortcutParameter, args.urls, args.plainTexts])
    .filter(v => typeof v === "string" && v.trim())
  return found.find(isLink) || found[0] || ""
}

// The app you shared from, and a link that opens it at the same title.
function cameFrom(shared) {
  const callsheet = shared.match(/callsheet(?:app\.com|:\/\/open)(\/(?:movie|tv)\/\d+(?:\/[\w/]+)?)/)
  if (callsheet) return { app: "Callsheet", url: "callsheet://open" + callsheet[1] }
  const onImdb = shared.match(/imdb\.com\/\S*?(tt\d{7,})/)
  return onImdb ? { app: "IMDb", url: `https://www.imdb.com/title/${onImdb[1]}/` } : null
}

// Turns clipboard or shared text into something worth searching for, or "".
function guessFromText(text) {
  if (!text) return ""
  const imdb = text.match(IMDB_ID)
  if (imdb) return imdb[0]
  const link = text.match(ID_LINK)
  if (link) return link[0]
  const line = text.split("\n").map(s => s.trim()).find(Boolean) || ""
  if (line.length > 100 || /^(https?:|file:|\/)/i.test(line)) return ""
  return line.replace(/^["'“‘]+|["'”’]+$/g, "")
}

// Only a year in brackets counts, so "Blade Runner 2049" stays a title.
function splitYear(text) {
  const m = text.match(/^(.+?)\s*\((\d{4})\)\s*$/)
  return m ? { title: m[1], year: m[2] } : { title: text.trim(), year: null }
}

// Everything about one title in one request, with your rating and its IMDb id.
const fetchDetails = (type, id) => tmdb(`/${type}/${id}`, {
  params: {
    append_to_response: "account_states,external_ids",
    session_id: getKey(KEY_SESSION),
    fresh: Date.now(), // TMDb replies may be reused for hours, with an old rating in them
  },
})

// TMDb names the same things differently for movies and TV; make them match.
function toTitle(type, t) {
  return {
    type,
    id: t.id,
    title: t.title || t.name,
    original: t.original_title || t.original_name,
    year: (t.release_date || t.first_air_date || "").slice(0, 4) || "year unknown",
    poster: t.poster_path,
    popularity: t.popularity || 0,
  }
}

async function findTitles(text) {
  const imdb = text.match(IMDB_ID)
  if (imdb) {
    const r = await tmdb("/find/" + imdb[0], { params: { external_source: "imdb_id" } })
    const found = [
      ...(r.movie_results || []).map(t => toTitle("movie", t)),
      ...(r.tv_results || []).map(t => toTitle("tv", t)),
    ]
    if (!found.length && r.tv_episode_results?.length) {
      throw new Error("That link is for a single episode. This rates whole shows, so use the show's own link or title.")
    }
    return found
  }
  const link = text.match(ID_LINK)
  if (link) {
    const [, type, id, rest] = link
    if (type === "tv" && /\/season\//.test(rest)) {
      throw new Error("That link is for a season or episode. This rates whole shows, so share the show itself.")
    }
    const details = await fetchDetails(type, id)
    return [{ ...toTitle(type, details), details }]
  }

  const { title, year } = splitYear(text)
  if (year) {
    const [movies, shows] = await Promise.all([
      tmdb("/search/movie", { params: { query: title, year } }),
      tmdb("/search/tv", { params: { query: title, first_air_date_year: year } }),
    ])
    const found = [
      ...movies.results.map(t => toTitle("movie", t)),
      ...shows.results.map(t => toTitle("tv", t)),
    ].sort((x, y) => y.popularity - x.popularity)
    if (found.length) return found
  }
  const r = await tmdb("/search/multi", { params: { query: title } })
  return r.results
    .filter(t => t.media_type === "movie" || t.media_type === "tv")
    .map(t => toTitle(t.media_type, t))
}

const imdbIdOf = details => details.external_ids?.imdb_id || details.imdb_id || null
const tmdbRatingOf = details => Number(details.account_states?.rated?.value) || null
const labelOf = t => (t.type === "tv" ? "TV show" : "Movie")

// Saves the rating, or clears it if rating is null. Gives "" or what went wrong.
async function changeOnTmdb(item, rating) {
  try {
    await tmdb(`/${item.type}/${item.id}/rating`, {
      params: { session_id: getKey(KEY_SESSION) },
      ...(rating === null ? { method: "DELETE" } : { body: { value: rating } }),
    })
    return ""
  } catch (e) {
    const why = e.message.replace(/^TMDb: /, "")
    if (e.status !== 401) return why
    forgetTmdb(e)
    return why + ". Run the script again to reconnect."
  }
}

// ---------- the list ----------

const BLUE = Color.dynamic(new Color("#007AFF"), new Color("#0A84FF"))
const AMBER = Color.dynamic(new Color("#B25000"), new Color("#FF9F0A"))

// The stars, from red for 1 to green for 10. Each has a darker colour for light mode.
const STARS = [
  ["#D50017", "#FE0A20"], ["#C83F03", "#FD5204"], ["#BE5904", "#F97707"], ["#B66C06", "#F69309"],
  ["#AE7C02", "#F0AD0B"], ["#9B8601", "#DABD0A"], ["#808C05", "#B0C100"], ["#5D8E02", "#7BBB08"],
  ["#338E04", "#41B104"], ["#008A2A", "#06A234"],
].map(([light, dark]) => Color.dynamic(new Color(light), new Color(dark)))

// What iOS's bars take from the height of the screen, with a little to spare. On an
// iPhone 17 Pro that is 150 of its 874 points: 116 at the top and 34 at the bottom.
const BARS = 160
const TITLE = 84 // the height of the row with the poster

// One row of left-aligned columns. Tapping it runs onTap. Only a tap can close the list,
// so a row that should do that has to say so beforehand, with closes.
function listRow(height, cells, onTap, closes = false) {
  const row = new UITableRow()
  row.height = height
  for (const c of cells) {
    const cell = c.image ? row.addImage(c.image)
      : c.onTap ? row.addButton(c.text)
      : c.small ? row.addText(c.text, c.small) : row.addText(c.text)
    cell.widthWeight = c.width
    if (c.onTap) cell.onTap = () => { c.onTap() }
    if (c.closes) cell.dismissOnTap = true
    if (c.font) cell.titleFont = c.font
    if (c.color) cell.titleColor = c.color
    cell.leftAligned()
  }
  if (onTap) {
    row.dismissOnSelect = closes
    row.onSelect = () => { onTap() }
  }
  return row
}

function headerRow(text) {
  const row = listRow(34, [{ text, width: 100, font: Font.boldSystemFont(14) }])
  row.isHeader = true
  return row
}

const textRow = (height, text, size, color) =>
  listRow(height, [{ text, width: 100, font: Font.systemFont(size), color }])
const boldRow = (height, text, size, color, onTap, closes) =>
  listRow(height, [{ text, width: 100, font: Font.boldSystemFont(size), color }], onTap, closes)

const posterCell = (item, width) =>
  item.image ? { image: item.image, width } : { text: item.type === "tv" ? "📺" : "🎬", width }

function savedServices() {
  try {
    const saved = JSON.parse(getKey(KEY_SERVICES))
    if (Array.isArray(saved)) return SERVICES.filter(s => saved.includes(s))
  } catch (e) { /* first run */ }
  return [...SERVICES]
}

// The whole app is one list that redraws in place, because iOS pop-ups close on
// every tap and can't show a poster. It has four views:
//   home     the title, the services and what the search found
//   opening  a shared link being looked up
//   ratings  what you have rated it so far, and 10 to 1
//   saving   what happened on each service, and any question about it
// from is the app you shared from, or null.
async function runList(text, from) {
  let table = null
  let open = false // whether the list is on screen, and staying there
  let view = "home"
  let typed = "" // what you last typed, so the box doesn't start with clipboard text
  let chosen = savedServices()
  let titles = []
  let note = ""
  let searching = false
  let latest = 0 // a newer search or pick makes older replies irrelevant
  let fatal = null
  let opening = null // the title you tapped, until its details arrive
  let item = null // the title being rated
  let imdbNow = null // what IMDb said you rated it, once it has
  let job = null // the rating being saved
  let next = null // what the row that closed the list wants to happen

  function draw() {
    if (!open) return
    table.removeAllRows()
    const rows = { home: homeRows, opening: openingRows, ratings: ratingRows, saving: savingRows }[view]()
    rows.forEach(row => table.addRow(row))
    table.reload()
  }
  function show(name) {
    view = name
    draw()
  }

  // Rows that close the list, and say what to do next.
  function leave(what) {
    next = what
    open = false
  }
  const closingRow = (height, cells, what) => listRow(height, cells, () => leave(what), true)
  const closingText = (text, what) =>
    closingRow(56, [{ text, width: 100, font: Font.boldSystemFont(20), color: BLUE }], what)

  function explain(e) {
    console.error(e)
    if (e.status !== 401) return e.message
    fatal = e
    return "TMDb sign-in failed. Close this list to reconnect."
  }

  // ----- home -----

  function toggle(service) {
    chosen = SERVICES.filter(s => (s === service) !== chosen.includes(s))
    Keychain.set(KEY_SERVICES, JSON.stringify(chosen))
    if (service === "IMDb" && view === "ratings") checkImdb()
    draw()
  }

  const tick = service => (chosen.includes(service) ? "☑\uFE0E" : "☐")
  const tickColor = service => (chosen.includes(service) ? BLUE : Color.gray())

  function homeRows() {
    const rows = [
      listRow(72, [
        {
          text: shortName(text) || "Tap to type a title",
          small: text ? "Tap to change" : "Or an IMDb, TMDb or Callsheet link",
          width: 86, font: Font.systemFont(20), color: text ? null : Color.gray(),
        },
        { text: "✎", width: 14, font: Font.systemFont(24), color: BLUE },
      ], editTitle),
      headerRow("Send my rating to"),
      ...SERVICES.map(s => listRow(52, [
        { text: tick(s), width: 14, font: Font.systemFont(28), color: tickColor(s) },
        { text: s, width: 86, font: Font.systemFont(20) },
      ], () => toggle(s))),
    ]
    if (note) rows.push(textRow(70, note, 15, Color.gray()))
    if (text && !titles.length && !searching) rows.push(boldRow(56, "Search", 20, BLUE, search))
    if (titles.length) rows.push(headerRow("Tap one to rate it"))
    for (const t of titles) {
      const other = t.original !== t.title ? " · " + t.original : ""
      rows.push(listRow(90, [
        posterCell(t, 18),
        { text: t.title, small: t === opening ? "Opening…" : `${labelOf(t)} · ${t.year}${other}`, width: 82 },
      ], () => pick(t)))
    }
    rows.push(textRow(50, "This product uses the TMDB API but is not endorsed or certified by TMDB.", 12, Color.gray()))
    return rows
  }

  const openingRows = () => [textRow(72, `Opening your ${shortName(text)}…`, 20, Color.gray())]

  async function editTitle() {
    const a = new Alert()
    a.title = "Movie or TV show"
    a.message = "Title, title (year), or an IMDb, TMDb or Callsheet link"
    a.addTextField("Title or link", typed)
    a.addAction("Search")
    a.addCancelAction("Cancel")
    if ((await a.presentAlert()) === -1) return
    const entered = a.textFieldValue(0).trim()
    if (!entered) return
    typed = text = entered
    await search()
  }

  async function search() {
    const mine = ++latest
    const exact = isLink(text)
    titles = []
    searching = true
    note = "Searching…"
    show(exact ? "opening" : "home")
    // An IMDb link already says which page to load. Any other has to be looked up first.
    const imdbId = text.match(IMDB_ID)
    if (imdbId) startImdb(imdbId[0])
    else if (usesImdb()) warmUpImdb()

    let found = []
    let problem = ""
    try {
      found = (await findTitles(text)).slice(0, 15)
      if (!found.length) problem = "Nothing found. Tap the title to change it."
    } catch (e) {
      problem = explain(e)
    }
    if (mine !== latest) return
    titles = found
    searching = false
    note = problem
    // A link is one exact title, so there is nothing to choose.
    if (exact && found.length === 1) pick(found[0])
    else {
      show("home")
      // The first result is the likeliest, so get it ready.
      if (found.length) prepare(found[0], mine).catch(() => { /* pick will try again */ })
    }

    loadPosters(found)
  }

  // Posters are kept on the titles, so a redraw doesn't load them again. They are drawn
  // a few at a time, so a slow one doesn't hold up the rest. One that isn't on the
  // screen you are on isn't drawn, as a redraw can swallow a tap.
  async function loadPosters(found) {
    let loading = true
    let fresh = false
    const all = Promise.all(found.filter(t => t.poster).map(async t => {
      try {
        t.image = await retry(() => new Request("https://image.tmdb.org/t/p/w154" + t.poster).loadImage())
        if (view === "home" || t === item) fresh = true
      } catch (e) { /* the icon stays */ }
    })).then(() => { loading = false })
    while (loading) {
      await Promise.race([all, sleep(600)])
      if (fresh) draw()
      fresh = false
    }
  }

  // ----- ratings -----

  const usesImdb = () => chosen.includes("IMDb") && !!getKey(KEY_IMDB_SETUP)
  const startImdb = id => (id && usesImdb() ? readImdb(id) : null)

  // Gets a title's details once, and IMDb's page going, unless you have moved on.
  async function prepare(t, mine) {
    if (!t.details) {
      t.loading = t.loading || fetchDetails(t.type, t.id)
      try {
        t.details = await t.loading
      } finally {
        t.loading = null
      }
    }
    if (mine === latest) startImdb(imdbIdOf(t.details))
  }

  async function pick(t) {
    const mine = ++latest
    opening = t
    if (!t.details) draw()
    try {
      await prepare(t, mine)
    } catch (e) {
      if (mine !== latest) return
      opening = null
      note = explain(e)
      return show("home")
    }
    if (mine !== latest) return
    opening = null
    item = t
    checkImdb()
    show("ratings")
  }

  // Shows your IMDb rating as soon as it is known.
  function checkImdb() {
    imdbNow = null
    const picked = item
    const answer = startImdb(imdbIdOf(item.details))
    if (answer) answer.then(a => {
      if (picked !== item || a === MOVED_ON) return
      imdbNow = a
      if (view === "ratings") draw()
    })
  }

  function ratedText(tmdb, imdb) {
    if (tmdb && tmdb === imdb) return `You rated this ${tmdb} on both`
    if (tmdb && imdb) return `You rated: TMDb ${tmdb}, IMDb ${imdb}`
    if (tmdb || imdb) return `You rated this ${tmdb || imdb} on ${tmdb ? "TMDb" : "IMDb"}`
    return imdbNow && !imdbNow.why ? "Not rated yet" : "Not rated on TMDb yet"
  }

  // What you could do next, or why IMDb's rating isn't there.
  function ratedHint(tmdb, imdb) {
    if (usesImdb() && imdbIdOf(item.details) && !imdbNow) return "Checking IMDb…"
    if (imdbNow && imdbNow.why) return `Couldn't check IMDb: ${imdbNow.why}`
    if (!tmdb && !imdb) return "Tap a rating"
    const missing = !tmdb && chosen.includes("TMDb") ? "TMDb" : !imdb && imdbNow ? "IMDb" : null
    if (missing && Number.isInteger(tmdb || imdb)) return `Not on ${missing} yet. Tap ${tmdb || imdb} to add it`
    return "Tap a new rating to change it"
  }

  // Whether it is already clear that IMDb won't work out.
  const imdbIsOut = () => chosen.includes("IMDb") &&
    (!usesImdb() || !imdbIdOf(item.details) || !!(imdbNow && imdbNow.why))

  // Whether tapping this rating can close the list, save and take you back. That needs an
  // app to go back to, and nothing to ask or tell you, such as a different old rating.
  function canClose(rating) {
    const differs = (service, old) => chosen.includes(service) && !!old && old !== rating
    const canSend = chosen.some(s => s !== "Letterboxd" || item.type === "movie")
    return !!from && canSend && !imdbIsOut() &&
      !differs("TMDb", tmdbRatingOf(item.details)) && !differs("IMDb", imdbNow && imdbNow.rating)
  }

  // Every row keeps its height, so nothing moves under your finger when IMDb's
  // answer arrives. They are sized to fit without scrolling, with room for the last
  // row even while it isn't there.
  function ratingRows() {
    const RATED = 56, TICKS = 44, CLEAR = 44
    const fit = Math.floor((Device.screenSize().height - BARS - TITLE - RATED - TICKS - CLEAR) / 10)
    const height = Math.max(30, Math.min(60, fit))
    const onTmdb = tmdbRatingOf(item.details)
    const onImdb = (imdbNow && imdbNow.rating) || null

    const rated = listRow(RATED, [
      {
        text: ratedText(onTmdb, onImdb), small: ratedHint(onTmdb, onImdb), width: 70,
        font: onTmdb || onImdb ? Font.boldSystemFont(17) : Font.systemFont(17),
        color: onTmdb || onImdb ? AMBER : Color.gray(),
      },
      {
        text: "Cancel", width: 30, font: Font.boldSystemFont(17), color: BLUE,
        closes: true, onTap: () => leave("back"),
      },
    ])

    const rows = [
      listRow(TITLE, [
        { text: "‹", width: 8, font: Font.systemFont(30), color: BLUE },
        posterCell(item, 18),
        { text: item.title, small: `${labelOf(item)} · ${item.year}`, width: 74, font: Font.boldSystemFont(18) },
      ], () => { latest++; show("home") }),
      rated,
      listRow(TICKS, SERVICES.map(s => ({
        text: `${tick(s)} ${s}`, width: 33, font: Font.systemFont(16), color: tickColor(s), onTap: () => toggle(s),
      }))),
    ]
    for (let n = 10; n >= 1; n--) {
      const yours = n === onTmdb || n === onImdb ? "  ‹ yours" : ""
      const closes = canClose(n)
      rows.push(listRow(height, [
        { text: String(n), width: 15, font: Font.boldSystemFont(22) },
        { text: "★".repeat(n) + yours, width: 85, font: Font.systemFont(20), color: STARS[n - 1] },
      ], () => rate(n, closes), closes))
    }
    if ((chosen.includes("TMDb") && onTmdb) || (chosen.includes("IMDb") && onImdb)) {
      rows.push(boldRow(CLEAR, "Clear rating", 17, AMBER, () => rate(null)))
    }
    return rows
  }

  // rating is 1 to 10, or null to clear it. closes: whether the tap also closes the list.
  async function rate(rating, closes = false) {
    if (job) return // a second tap on the way out
    if (!chosen.length) {
      await ask("Tick at least one service", "", [], "OK")
      return
    }
    latest++
    // quick: the list was closed by tapping a rating or an answer, not by you
    job = { rating, services: chosen, lines: {}, question: null, agreed: null, quick: closes }
    if (closes) open = false
    view = "saving"
    run(save)
  }

  // ----- saving -----

  // job.done: it has ended. job.seen: and the list has shown you how.
  function run(work) {
    Object.assign(job, { done: false, seen: false, trouble: null, problem: null })
    job.finished = work()
      .catch(e => {
        console.error(e)
        job.problem = e.message
        for (const s of Object.keys(job.lines)) if (job.lines[s].endsWith("…")) job.lines[s] = badLine()
      })
      .then(() => {
        job.done = true
        draw()
        if (open) announce()
      })
    draw()
  }

  function say(service, line) {
    job.lines[service] = line
    draw()
  }

  // Whether something you asked for didn't happen.
  const failed = () => !!job.problem || Object.values(job.lines).some(line => line.startsWith("✗"))
  const badLine = () => (job.rating === null ? "✗ not cleared" : "✗ not saved")
  const doneLine = was => (job.rating === null ? "✓ cleared" : "✓ saved") + (was ? ` (was ${was})` : "")
  const sameLine = () => (job.rating === null ? "✓ no rating to clear" : `✓ already ${job.rating}`)

  // Asks in the list before an old rating is overwritten or cleared. old is like
  // { TMDb: 7, IMDb: 6 }. Gives true, false, or null if you close the list instead.
  async function askToChange(old, also = "") {
    const answer = await new Promise(resolve => {
      job.question = { old, also, answer: resolve }
      draw()
      if (job.reopen) job.reopen()
    })
    job.question = null
    draw()
    return answer
  }

  async function save() {
    const { rating, services } = job
    const onTmdb = tmdbRatingOf(item.details)
    const imdbId = imdbIdOf(item.details)
    const old = {}
    const sending = []
    const sendToTmdb = async () => {
      say("TMDb", rating === null ? "clearing…" : "saving…")
      const problem = await changeOnTmdb(item, rating)
      say("TMDb", problem ? "✗ " + problem : doneLine(onTmdb))
    }

    if (services.includes("TMDb")) {
      if (onTmdb === rating) say("TMDb", sameLine())
      else if (onTmdb) {
        old.TMDb = onTmdb
        say("TMDb", "waiting…")
      } else sending.push(sendToTmdb()) // nothing to overwrite, so no need to wait for IMDb
    }

    let read = null
    if (services.includes("IMDb")) {
      if (!imdbId) say("IMDb", "✗ TMDb has no IMDb link for this title")
      else if (!getKey(KEY_IMDB_SETUP)) read = { why: "not signed in yet", account: "signed out" }
      else {
        say("IMDb", "checking…")
        read = await readImdb(imdbId)
      }
    }
    if (read) say("IMDb", read.rating === rating ? sameLine() : "waiting…")
    if (read && read.rating && read.rating !== rating) old.IMDb = read.rating

    let agreed = true
    if (Object.keys(old).length) {
      agreed = await askToChange(old, rating !== null && read && read.rating === null ? "IMDb" : "")
      if (agreed === null) {
        for (const s of services) if (job.lines[s] === "waiting…") say(s, "not changed")
        return
      }
    }
    if (old.TMDb) {
      if (agreed) sending.push(sendToTmdb())
      else say("TMDb", `kept ${old.TMDb}`)
    }
    if (read) {
      if (read.why && rating === null && !agreed) say("IMDb", "not changed")
      else if (read.why) imdbFailed(read)
      else if (old.IMDb && !agreed) say("IMDb", `kept ${old.IMDb}`)
      else if (read.rating !== rating) {
        job.agreed = read.rating
        sending.push(sendToImdb())
      }
    }
    await Promise.all(sending)
  }

  function imdbFailed({ why, account }) {
    job.trouble = { why, account }
    say("IMDb", badLine())
  }

  // job.agreed is the old rating you agreed to change, or null.
  async function sendToImdb(send = saveOnImdb) {
    for (;;) {
      say("IMDb", job.rating === null ? "clearing…" : "saving…")
      const result = await send(imdbIdOf(item.details), job.rating, job.agreed)
      if (result.ok) return say("IMDb", result.changed ? doneLine(job.agreed) : sameLine())
      if (!result.current) return imdbFailed(result)
      // An old rating only showed up now, so nothing has been sent yet.
      keepImdbAwake()
      const agreed = await askToChange({ IMDb: result.current })
      if (agreed === null) return say("IMDb", "not changed")
      if (!agreed) return say("IMDb", `kept ${result.current}`)
      job.agreed = result.current
      send = saveOnImdb
    }
  }

  // Ends a save with a banner and a sound. If you are being taken back, it comes once you
  // are there, as iOS may not show a banner from the app on screen. Gives false if it
  // couldn't be shown.
  async function announce(leaving = false) {
    const { rating, lines } = job
    const services = Object.keys(lines)
    const all = word => services.length > 0 && services.every(s => lines[s].startsWith("✓ " + word))
    if (!failed() && !services.some(s => lines[s].startsWith("✓"))) return true // nothing changed
    if (job.trouble && !getKey(KEY_IMDB_SETUP)) return true // you only have to sign in first
    const names = services.join(" and ")
    try {
      const n = new Notification()
      n.identifier = "ratemovie" // so each one replaces the last
      n.title = item.title
      n.body = all("saved") ? `${rating} saved to ${names}`
        : all("cleared") ? `Rating cleared on ${names}`
        : services.map(s => `${s}: ${lines[s].replace(/^[✓✗] /, "")}`).join("\n") || "Something went wrong"
      n.sound = failed() ? SOUND_FAILED : SOUND_SAVED
      if (leaving) {
        n.openURL = from.url
        n.setTriggerDate(new Date(Date.now() + 2000))
      }
      await withTimeout(n.schedule(), 10000, "The banner")
      return true
    } catch (e) {
      console.error(e)
      return false
    }
  }

  const toLetterboxd = () => job.services.includes("Letterboxd") && item.type === "movie"

  // This only runs while the list is on screen, so what it draws has been seen.
  function savingRows() {
    const { rating, services, lines, question, trouble } = job
    const clearing = rating === null
    job.seen = job.done
    if (question) question.seen = true
    const rows = [
      listRow(TITLE, [
        posterCell(item, 18),
        { text: item.title, small: `${labelOf(item)} · ${item.year}`, width: 82, font: Font.boldSystemFont(18) },
      ]),
      clearing ? boldRow(56, "Clear rating", 22) : listRow(56, [
        { text: String(rating), width: 15, font: Font.boldSystemFont(26) },
        { text: "★".repeat(rating), width: 85, font: Font.systemFont(20), color: STARS[rating - 1] },
      ]),
      headerRow(job.done ? "Finished" : clearing ? "Clearing" : "Saving"),
    ]
    const shown = { ...lines }
    if (services.includes("Letterboxd")) {
      shown.Letterboxd = !toLetterboxd() ? "skipped, movies only"
        : clearing ? "change it in the app" : `${rating / 2} stars, save it in the app`
    }
    for (const s of services) {
      const line = shown[s] || "waiting…"
      rows.push(listRow(line.length > 28 ? 80 : 52, [
        { text: s, width: 30, font: Font.boldSystemFont(17) },
        { text: line, width: 70, font: Font.systemFont(17) },
      ]))
    }
    if (job.problem) rows.push(textRow(70, "Something went wrong: " + job.problem, 15, Color.gray()))

    if (question) {
      const names = Object.keys(question.old)
      const values = [...new Set(Object.values(question.old))]
      const ratings = values.length > 1 ? "ratings" : `rating of ${values[0]}`
      rows.push(
        headerRow(clearing ? "This can't be undone" : "You have already rated this"),
        boldRow(56, clearing ? `Clear your ${ratings}?` : `Overwrite current ${ratings}?`, 19, AMBER),
        ...names.map(s => textRow(40, `${s}: ${question.old[s]} → ${clearing ? "none" : rating}`, 17)),
      )
      if (question.also) rows.push(textRow(40, `${question.also}: no rating yet, so ${rating} is saved either way`, 15, Color.gray()))
      // Your answer closes the list too, unless IMDb's trouble has to be shown next.
      const closes = !!from && !imdbIsOut()
      const reply = yes => {
        job.quick = closes
        if (closes) open = false
        question.answer(yes)
      }
      rows.push(
        boldRow(56, clearing ? "Clear it" : `Overwrite with ${rating}`, 20, BLUE, () => reply(true), closes),
        boldRow(56, "Keep current", 20, BLUE, () => reply(false), closes),
      )
    }

    if (job.done) {
      if (trouble && !getKey(KEY_IMDB_SETUP)) {
        rows.push(
          headerRow("IMDb needs you to sign in once"),
          closingRow(64, [{
            text: "Sign in to IMDb", small: 'Tick "Keep me signed in", then close the page',
            width: 100, font: Font.boldSystemFont(18), color: BLUE,
          }], "signin"),
        )
      } else if (trouble) {
        rows.push(
          headerRow(clearing ? "IMDb didn't clear it" : "IMDb didn't save it"),
          textRow(56, `Reason: ${trouble.why}.` +
            (trouble.why === trouble.account ? "" : ` Page looks: ${trouble.account}.`), 15, Color.gray()),
          closingRow(64, [{
            text: "Sign in to IMDb and retry", small: 'Tick "Keep me signed in", then close the page',
            width: 100, font: Font.boldSystemFont(18), color: BLUE,
          }], "signin"),
          closingText("Show the page and retry", "show"),
        )
      }
      if (toLetterboxd()) rows.push(closingText(clearing ? "Find it in Letterboxd" : "Open Letterboxd", "letterboxd"))
      rows.push(closingText(from ? `Back to ${from.app}` : "Done", "back"))
    }
    return rows
  }

  // ----- opening, closing and coming back -----

  // Links are searched straight away. Other clipboard text waits for your tap,
  // so nothing private is sent to TMDb by accident.
  for (;;) {
    table = new UITable()
    table.showSeparators = true
    next = null
    open = true
    if (job) job.quick = false
    if (!job && isLink(text)) search()
    else draw()
    await table.present(true)
    open = false
    // Unless a tap closed it, wait a moment, in case that is only reported now.
    if (!next && !(job && job.quick)) await sleep(300)
    latest++ // the list is closed, so nothing still under way may act on it
    if (fatal) throw fatal
    if (!job) break

    if (job.seen) {
      if (next === "signin") {
        await signInToImdb()
        run(() => sendToImdb())
      } else if (next === "show") {
        const outcome = await showImdb(imdbIdOf(item.details), job.rating, job.agreed)
        run(() => sendToImdb(outcome))
      } else break
      if (!from) continue // there is no app to go back to, so show how it goes
      job.quick = true
    } else if (job.question && !job.question.seen) {
      continue // it came up while the list was closing
    } else if (job.question) {
      job.question.answer(null) // closed without an answer, so it isn't sent
    }

    // It is being saved with the list closed. The list comes back to ask you something,
    // if something goes wrong, or if it takes long, unless you closed it yourself.
    const asked = new Promise(resolve => { job.reopen = resolve })
    const limit = job.quick ? PATIENCE_MS : 120000
    await withTimeout(Promise.race([job.finished, asked]), limit, "Saving").catch(() => {})
    job.reopen = null
    if (!job.done) continue
    if (failed()) announce()
    else if (await announce(!!from)) {
      if (job.quick && toLetterboxd()) next = "letterboxd"
      break
    }
  }

  if (next === "letterboxd") openInLetterboxd(item, job.rating, from ? from.url : "")
  else if (from) Safari.open(from.url)
}

// ---------- main ----------

async function main() {
  if (!(await setUpTmdb())) return
  // Only something shared in has an app to go back to, so an old link on the
  // clipboard doesn't send you anywhere.
  const shared = sharedText()
  await runList(guessFromText(shared || Pasteboard.paste()), cameFrom(shared))
}

try {
  await main()
} catch (e) {
  console.error(e)
  if (e.status === 401) {
    forgetTmdb(e)
    await ask("TMDb sign-in failed", e.message + "\n\nRun the script again to reconnect.", [], "OK")
  } else {
    await ask("Something went wrong", e.message, [], "OK")
  }
}
await leaveImdb()
Script.complete()
