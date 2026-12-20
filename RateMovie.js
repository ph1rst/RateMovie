// Rate Movie: one 1-10 rating for a movie or TV show, sent to the services you tick.
// Runs in Scriptable on iPhone. Secrets stay in the iOS Keychain.
// Version 1.1.0 (20 December 2026)
//
// TMDb: official API.
// IMDb: no official write API exists, so this loads the title's real IMDb page in
//       a web view you are signed in to and presses the page's own star and
//       Rate buttons. It starts loading while you choose a rating. If it fails,
//       it can show you the page while it tries, and you can tap the star yourself.
// Letterboxd: opens the Letterboxd app with the rating filled in, using the link
//       format Letterboxd publishes. You confirm the film and save it there.
//       github.com/Letterboxd/letterboxd-ios-x-callback-url

const API = "https://api.themoviedb.org/3"
const KEY_TOKEN = "ratemovie.tmdb.token"
const KEY_SESSION = "ratemovie.tmdb.session"
const KEY_SERVICES = "ratemovie.services"
const KEY_IMDB_SETUP = "ratemovie.imdb.setup2"
const SERVICES = ["TMDb", "IMDb", "Letterboxd"]
const IMDB_LOAD_MS = 12000 // how long a page gets before it is reloaded, once
const IMDB_CLEAR_MS = 2000 // how long "no rating" must hold before it is believed
const NETWORK_RETRIES = 2
const NETWORK_RETRY_MS = 500
const DETAILS_CACHE_MS = 30000
const detailsCache = new Map()
const posterCache = new Map()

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

async function retryNetwork(work, what) {
  let last
  for (let attempt = 0; attempt <= NETWORK_RETRIES; attempt++) {
    try {
      return await work()
    } catch (e) {
      last = e
      if ((e.status && e.status < 500 && e.status !== 429) || attempt === NETWORK_RETRIES) throw e
      await sleep(NETWORK_RETRY_MS * (attempt + 1))
      console.log(`${what}: retry ${attempt + 1}`)
    }
  }
  throw last
}

// ---------- TMDb ----------

async function tmdb(path, { params = {}, body = null, method = body ? "POST" : "GET" } = {}) {
  return retryNetwork(async () => {
    const query = Object.entries(params)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join("&")
    const req = new Request(API + path + (query ? "?" + query : ""))
    req.headers = {
      Authorization: "Bearer " + getKey(KEY_TOKEN),
      Accept: "application/json",
      "Content-Type": "application/json;charset=utf-8",
    }
    req.method = method
    if (body !== null) req.body = JSON.stringify(body)
    let json = {}
    try {
      if (method === "DELETE") {
        const text = await withTimeout(req.loadString(), 30000, "TMDb")
        const status = req.response.statusCode
        if (text && status < 400) {
          try { json = JSON.parse(text) } catch (e) { json = {} }
        }
      } else {
        json = await withTimeout(req.loadJSON(), 30000, "TMDb")
      }
    } catch (e) {
      if (e.status) throw e
      throw e
    }
    const status = req.response.statusCode
    if (status >= 400 || json.success === false) {
      const err = new Error(`TMDb: ${json.status_message || "HTTP " + status}`)
      err.status = status
      err.code = json.status_code
      throw err
    }
    return json
  }, "TMDb")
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
    const token = a.textFieldValue(0).trim()
    if (!token) return false
    if (!/^eyJ[A-Za-z0-9_.-]+\.[A-Za-z0-9_.-]+\.[A-Za-z0-9_.-]+$/.test(token)) {
      await ask("Token not valid", "Paste the API Read Access Token, not the shorter API Key.", [], "OK")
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
    const approval = new WebView()
    await approval.loadURL("https://www.themoviedb.org/authenticate/" + request_token)
    await approval.present(true)
    let session_id
    try {
      ({ session_id } = await tmdb("/authentication/session/new", { body: { request_token } }))
    } catch (e) {
      if ([3, 17].includes(e.code)) {
        e.message = "TMDb approval was not completed or has expired. Run the script again and approve the request."
      }
      throw e
    }
    Keychain.set(KEY_SESSION, session_id)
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

// The page that is open: for which title, which try it is, when it started, and
// since when it has clearly shown whether you rated the title (0: not yet).
let imdb = { id: null, tries: 0, startedAt: 0, clearSince: 0 }

async function signInToImdb() {
  await letImdbSleep()
  imdb.id = null // so the title's page is opened again afterwards
  const page = imdbPage()
  await page.loadURL("https://www.imdb.com/registration/signin")
  await page.present(true)
  Keychain.set(KEY_IMDB_SETUP, "1")
}

// Starts loading and returns. Waiting for the load to finish would mean waiting
// for ads too, so the page is asked what it shows instead. The first try uses the
// ratings page, which has the same star button and half the code of the main one.
async function openOnImdb(id, tries = 1) {
  const again = imdb.id === id
  const mine = imdb = { id, tries, startedAt: Date.now(), clearSince: 0 }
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

// Runs inside the page: does one thing (look, open, star or send) and says what
// the page shows. It keeps no state or timers there, because a page can reload
// itself, and iOS pauses timers in pages that aren't on screen.
function imdbScript(id, action, rating, replaces) {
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
    // While your rating loads, the page shows a spinner and already says "Rate".
    var loading = !bars.length ||
      all('[data-testid="rating-button__loading"], [data-testid="hero-rating-bar__loading"]').length > 0;
    var press = function (b) {
      if (!b || b.disabled || b.getAttribute("aria-disabled") === "true") return false;
      b.click();
      return true;
    };
    var pressed = false, action = "${action}";
    if (action === "open") {
      var buttons = bars.map(function (b) { return b.querySelector("button"); });
      pressed = press(buttons.filter(function (b) { return b && b.getClientRects().length; })[0] || buttons[0]);
    } else if (action === "star") {
      pressed = press(box && box.querySelector('button[aria-label="Rate ${rating}"]'));
    } else if (action === "clear") {
      var clear = box && box.querySelector('button[aria-label*="clear" i], button[aria-label*="remove" i]');
      if (!clear && box) {
        clear = all("button").filter(function (b) { return /clear|remove/i.test(b.textContent); })[0] || null;
      }
      pressed = press(clear);
    } else if (action === "send" && (shown === null || shown === ${replaces})) {
      pressed = press(box && box.querySelector(".ipc-rating-prompt__rate-button"));
    }
    return JSON.stringify({
      shown: shown, loading: loading, found: bars.length > 0, box: !!openBox(), pressed: pressed,
      account: all('a[href*="/registration/logout"]').length ? "signed in"
        : all('a[href*="/registration/signin"]').length ? "signed out" : "unclear"
    });
  })()`
}

// null means the page isn't there yet, or didn't answer. The script checks that
// the page is for this title, so a star can't land on another one.
async function imdbDo(id, action = "look", rating = null, replaces = null) {
  const page = imdb
  let state = null
  try {
    const script = imdbScript(id, action, rating, replaces)
    state = JSON.parse(await withTimeout(imdbPage().evaluateJavaScript(script, false), 3000, "IMDb page"))
  } catch (e) { /* still loading, or paused */ }
  if (state && state.shown !== null) state.shown = normalizeRating(state.shown)
  page.clearSince = state && !state.loading ? page.clearSince || Date.now() : 0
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
let reading = null
function readImdb(id) {
  if (!reading || reading.id !== id) reading = { id, result: readImdbPage(id) }
  return reading.result
}

async function readImdbPage(id) {
  await letImdbSleep()
  await openOnImdb(id)
  let answer = null
  while (!answer) {
    if (imdb.id !== id) return { why: "another title was opened", account: "unclear" }
    const state = await imdbDo(id)
    if (imdb.id !== id) return { why: "another title was opened", account: "unclear" }
    if (state && state.shown !== null) answer = { rating: state.shown }
    else if (state && state.account === "signed out") answer = { why: "signed out", account: "signed out" }
    else if (imdb.clearSince && Date.now() - imdb.clearSince >= IMDB_CLEAR_MS) answer = { rating: null }
    else if (Date.now() - imdb.startedAt <= IMDB_LOAD_MS) await sleep(250)
    else if (imdb.tries === 1) await openOnImdb(id, 2)
    else answer = { why: imdbTrouble(state), account: state ? state.account : "unclear" }
  }
  keepImdbAwake()
  return answer
}

// Opens the rating box, picks the star and sends it. Stops before sending if it
// meets a rating other than replaces, the old one you agreed to overwrite (null
// for none). go.on = false makes it give up early.
async function pressStars(id, rating, replaces, go = { on: true }) {
  let step = "open", openedAt = 0, state = null
  let until = Date.now() + IMDB_LOAD_MS
  while (go.on && Date.now() < until) {
    let action = step
    if (step === "open") action = state && state.box ? "star" : Date.now() - openedAt > 1500 ? "open" : "look"
    if (step === "send" && !(imdb.clearSince && Date.now() - imdb.clearSince >= IMDB_CLEAR_MS)) action = "look"
    if (step === "sent") action = "look"

    state = await imdbDo(id, action, rating, replaces)
    if (state) {
      if (state.shown === rating) return { ok: true, why: step === "sent" ? "saved" : `already ${rating}` }
      if (step !== "sent" && state.shown !== null && state.shown !== replaces) {
        return { ok: false, why: `it already has a rating of ${state.shown}`, current: state.shown }
      }
      if (state.account === "signed out") return { ok: false, why: "signed out", account: "signed out" }
      if (state.pressed) {
        if (action === "open") openedAt = Date.now()
        if (action === "star") step = "send"
        if (action === "send") {
          step = "sent"
          until = Date.now() + IMDB_LOAD_MS
        }
      } else if (step === "send" && !state.box) {
        step = "open" // the page was replaced, and the box went with it
      }
    }
    await sleep(state && state.pressed ? 100 : 250)
  }
  const why = step === "sent" ? "pressed Rate, but the page never showed the new rating" : imdbTrouble(state)
  return { ok: false, why, account: state ? state.account : "unclear" }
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
  return pressStars(id, rating, replaces)
}

async function clearOnImdb(id) {
  await letImdbSleep()
  if (imdb.id !== id) await openOnImdb(id)
  const until = Date.now() + IMDB_LOAD_MS
  let state = null
  let openedAt = 0
  let pressedClear = false
  while (Date.now() < until) {
    const action = state && state.box && !pressedClear
      ? "clear"
      : Date.now() - openedAt > 1500 && !state?.box ? "open" : "look"
    state = await imdbDo(id, action)
    if (state && state.found && !state.loading && state.shown === null &&
        imdb.clearSince && Date.now() - imdb.clearSince >= IMDB_CLEAR_MS) {
      return { ok: true, why: "cleared" }
    }
    if (state && state.account === "signed out") return { ok: false, why: "signed out", account: "signed out" }
    if (state && state.pressed) {
      if (action === "open") openedAt = Date.now()
      if (action === "clear") {
        pressedClear = true
        imdb.clearSince = 0
      }
    }
    await sleep(state && state.pressed ? 100 : 250)
  }
  return { ok: false, why: "the page never showed the rating as cleared", account: state ? state.account : "unclear" }
}

// Does it with the page on screen, so you can see where it stops and finish by
// hand. Close the page to carry on.
async function showAndSaveOnImdb(id, rating, replaces) {
  await letImdbSleep()
  await openOnImdb(id, 2)
  const closed = imdbPage().present(true)
  const go = { on: true }
  const attempt = pressStars(id, rating, replaces, go)
  await closed
  go.on = false
  const result = await attempt
  const state = await imdbDo(id)
  return state && state.shown === rating ? { ok: true, why: "saved" } : result
}

async function showAndClearOnImdb(id) {
  await letImdbSleep()
  await openOnImdb(id, 2)
  const closed = imdbPage().present(true)
  const attempt = clearOnImdb(id)
  await closed
  return attempt
}

// Ends whatever is still going on with the page.
async function leaveImdb() {
  const pending = reading
  imdb = { id: null, tries: 0, startedAt: 0, clearSince: 0 }
  await letImdbSleep()
  if (pending) await pending.result
  reading = null
}

// ---------- Letterboxd ----------

// backTo: a link Letterboxd opens once you save or cancel there.
function openInLetterboxd(item, rating, backTo) {
  const name = encodeURIComponent(item.title)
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
const fetchDetails = async (type, id) => {
  const key = `${type}/${id}`
  const cached = detailsCache.get(key)
  if (cached && Date.now() - cached.time < DETAILS_CACHE_MS) return cached.value
  const value = await tmdb(`/${type}/${id}`, {
    params: {
      append_to_response: "account_states,external_ids",
      session_id: getKey(KEY_SESSION),
      fresh: Date.now(), // TMDb replies may be reused for hours, with an old rating in them
    },
  })
  detailsCache.set(key, { time: Date.now(), value })
  return value
}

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
const normalizeRating = value => {
  const rating = Number(value)
  return Number.isFinite(rating) && rating >= 1 && rating <= 10 ? rating : null
}
const tmdbRatingOf = details => normalizeRating(details.account_states?.rated?.value)
const labelOf = t => (t.type === "tv" ? "TV show" : "Movie")

async function rateOnTmdb(item, rating) {
  try {
    await tmdb(`/${item.type}/${item.id}/rating`, {
      params: { session_id: getKey(KEY_SESSION) },
      body: { value: rating },
    })
    detailsCache.delete(`${item.type}/${item.id}`)
    if (!item.details.account_states) item.details.account_states = {}
    item.details.account_states.rated = { value: rating }
    return "✓ saved"
  } catch (e) {
    const why = "✗ " + e.message.replace(/^TMDb: /, "")
    if (e.status !== 401) return why
    forgetTmdb(e)
    return why + ". Run the script again to reconnect."
  }
}

async function clearOnTmdb(item) {
  try {
    await tmdb(`/${item.type}/${item.id}/rating`, {
      params: { session_id: getKey(KEY_SESSION) },
      method: "DELETE",
    })
    detailsCache.delete(`${item.type}/${item.id}`)
    if (item.details.account_states) item.details.account_states.rated = false
    return "✓ cleared"
  } catch (e) {
    const why = "✗ " + e.message.replace(/^TMDb: /, "")
    if (e.status !== 401) return why
    forgetTmdb(e)
    return why + ". Run the script again to reconnect."
  }
}

// ---------- the list ----------

const BLUE = new Color("#0A84FF")
const AMBER = new Color("#FF9F0A")

// One row of left-aligned columns. Tapping it runs onTap and keeps the list open.
function listRow(height, cells, onTap) {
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
    row.dismissOnSelect = false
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
const boldRow = (height, text, size, color, onTap) =>
  listRow(height, [{ text, width: 100, font: Font.boldSystemFont(size), color }], onTap)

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
  let view = "home"
  let typed = "" // what you last typed, so the box doesn't start with clipboard text
  let chosen = savedServices()
  let titles = []
  let note = ""
  let searching = false
  let latest = 0 // a newer search or pick makes older replies irrelevant
  let fatal = null
  let item = null // the title being rated
  let imdbNow = null // what IMDb said you rated it, once it has
  let job = null // the rating being saved
  let next = null // what the row that closed the list wants to happen

  function draw() {
    table.removeAllRows()
    const rows = { home: homeRows, opening: openingRows, ratings: ratingRows, saving: savingRows }[view]()
    rows.forEach(row => table.addRow(row))
    table.reload()
  }
  function show(name) {
    view = name
    draw()
  }

  // Rows that close the list, as only a tap can.
  function closingRow(height, cells, what) {
    const row = listRow(height, cells)
    row.onSelect = () => { next = what }
    return row
  }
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
        { text: t.title, small: `${labelOf(t)} · ${t.year}${other}`, width: 82 },
      ], () => pick(t)))
    }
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
    // An IMDb link already says which page to load.
    const imdbId = text.match(IMDB_ID)
    if (imdbId) startImdb(imdbId[0])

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

    // Keep the posters, so that a redraw doesn't make them load again.
    await Promise.all(found.filter(t => t.poster).map(async t => {
      try {
        const key = "https://image.tmdb.org/t/p/w154" + t.poster
        t.image = posterCache.get(key) || await retryNetwork(
          () => withTimeout(new Request(key).loadImage(), 15000, "TMDb poster"),
          "TMDb poster"
        )
        if (t.image) posterCache.set(key, t.image)
      } catch (e) { /* the icon stays */ }
    }))
    if (mine === latest && found.some(t => t.image)) draw()
  }

  // ----- ratings -----

  function startImdb(id) {
    if (id && chosen.includes("IMDb") && getKey(KEY_IMDB_SETUP)) return readImdb(id)
    return null
  }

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
    try {
      await prepare(t, mine)
    } catch (e) {
      if (mine !== latest) return
      note = explain(e)
      return show("home")
    }
    if (mine !== latest) return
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
      if (picked !== item || a.why === "another title was opened") return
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

  // Every row keeps its height, so nothing moves under your finger when IMDb's
  // answer arrives, and they are sized so that 10 to 1 fit without scrolling.
  function ratingRows() {
    const TITLE = 96, RATED = 64, TICKS = 44
    const BARS = 160 // status bar, title bar and home indicator
    const fit = Math.floor((Device.screenSize().height - BARS - TITLE - RATED - TICKS) / 10)
    const height = Math.max(30, Math.min(64, fit))
    const onTmdb = tmdbRatingOf(item.details)
    const onImdb = (imdbNow && imdbNow.rating) || null
    const waiting = chosen.includes("IMDb") && imdbIdOf(item.details) && getKey(KEY_IMDB_SETUP) && !imdbNow

    const rated = listRow(RATED, [
      {
        text: ratedText(onTmdb, onImdb),
        small: waiting ? "Checking IMDb…"
          : imdbNow && imdbNow.why ? `Couldn't check IMDb: ${imdbNow.why}`
          : onTmdb || onImdb ? "Tap a new rating to change it" : "Tap a rating",
        width: 76,
        font: onTmdb || onImdb ? Font.boldSystemFont(19) : Font.systemFont(17),
        color: onTmdb || onImdb ? AMBER : Color.gray(),
      },
      {
        text: "Cancel", width: 24, font: Font.boldSystemFont(19), color: BLUE,
        closes: true, onTap: () => { next = "back" },
      },
    ])

    const rows = [
      listRow(TITLE, [
        { text: "‹", width: 8, font: Font.systemFont(30), color: BLUE },
        posterCell(item, 18),
        { text: item.title, small: `${labelOf(item)} · ${item.year}`, width: 74, font: Font.boldSystemFont(19) },
      ], () => { latest++; show("home") }),
      rated,
      listRow(TICKS, SERVICES.map(s => ({
        text: `${tick(s)} ${s}`, width: 33, font: Font.systemFont(16), color: tickColor(s), onTap: () => toggle(s),
      }))),
    ]
    for (let n = 10; n >= 1; n--) {
      const yours = n === onTmdb || n === onImdb ? "  ‹ yours" : ""
      rows.push(listRow(height, [
        { text: String(n), width: 15, font: Font.boldSystemFont(22) },
        { text: "★".repeat(n) + yours, width: 85, font: Font.systemFont(20), color: Color.orange() },
      ], () => rate(n)))
    }
    if ((chosen.includes("TMDb") && onTmdb) || (chosen.includes("IMDb") && onImdb)) {
      rows.push(boldRow(56, "Clear rating", 19, AMBER, () => rate(null)))
    }
    return rows
  }

  async function rate(rating) {
    if (job) return // a second tap on the way out
    if (!chosen.length) {
      await ask("Tick at least one service", "", [], "OK")
      return
    }
    latest++
    job = { rating, services: chosen, lines: {}, question: null, trouble: null, agreed: null, done: false }
    view = "saving"
    run(save)
  }

  // ----- saving -----

  function run(work) {
    Object.assign(job, { done: false, trouble: null, problem: null })
    job.finished = work()
      .catch(e => {
        console.error(e)
        job.problem = e.message
      })
      .then(() => {
        job.done = true
        draw()
      })
    draw()
  }

  function say(service, line) {
    job.lines[service] = line
    draw()
  }

  // Asks in the list. old is like { TMDb: 7, IMDb: 6 }. Gives true, false, or null
  // if you close the list instead of answering.
  async function askToOverwrite(old, also = "") {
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
    if (rating === null) {
      const sending = []
      if (services.includes("TMDb")) {
        if (!tmdbRatingOf(item.details)) say("TMDb", "✓ already clear")
        else {
          say("TMDb", "clearing…")
          sending.push((async () => say("TMDb", await clearOnTmdb(item)))())
        }
      }
      if (services.includes("IMDb")) {
        const imdbId = imdbIdOf(item.details)
        if (!imdbId) say("IMDb", "✗ TMDb has no IMDb link for this title")
        else if (!getKey(KEY_IMDB_SETUP)) say("IMDb", "✗ not signed in")
        else {
          say("IMDb", "checking…")
          const current = await readImdb(imdbId)
          if (current.why) imdbFailed(current)
          else if (current.rating === null) say("IMDb", "✓ already clear")
          else sending.push(clearImdbNow())
        }
      }
      await Promise.all(sending)
      return
    }
    const onTmdb = tmdbRatingOf(item.details)
    const imdbId = imdbIdOf(item.details)
    const old = {}
    const sending = []
    const sendToTmdb = async was => {
      say("TMDb", "saving…")
      const line = await rateOnTmdb(item, rating)
      say("TMDb", line === "✓ saved" && was ? `✓ saved (was ${was})` : line)
    }

    if (services.includes("TMDb")) {
      if (onTmdb === rating) say("TMDb", `✓ already ${rating}`)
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
    if (read) say("IMDb", read.rating === rating ? `✓ already ${rating}` : "waiting…")
    if (read && read.rating && read.rating !== rating) old.IMDb = read.rating

    let overwrite = true
    if (Object.keys(old).length) {
      overwrite = await askToOverwrite(old, read && read.rating === null ? "IMDb" : "")
      if (overwrite === null) return
    }
    if (old.TMDb) {
      if (overwrite) sending.push(sendToTmdb(old.TMDb))
      else say("TMDb", `kept ${old.TMDb}`)
    }
    if (read) {
      if (read.why) imdbFailed(read)
      else if (old.IMDb && !overwrite) say("IMDb", `kept ${old.IMDb}`)
      else if (read.rating !== rating) {
        job.agreed = read.rating
        sending.push(sendToImdb())
      }
    }
    await Promise.all(sending)
  }

  function imdbFailed({ why, account }) {
    job.trouble = { why, account }
    say("IMDb", "✗ not saved")
  }

  function finishImdbClear(result) {
    if (result.ok) say("IMDb", "✓ cleared")
    else imdbFailed(result)
  }

  async function clearImdbNow() {
    say("IMDb", "clearing…")
    finishImdbClear(await clearOnImdb(imdbIdOf(item.details)))
  }

  // job.agreed is the old rating you agreed to overwrite, or null.
  async function sendToImdb(send = saveOnImdb) {
    const { rating } = job
    for (;;) {
      say("IMDb", "saving…")
      const result = await send(imdbIdOf(item.details), rating, job.agreed)
      if (result.ok) {
        return say("IMDb", "✓ " + result.why + (job.agreed && result.why === "saved" ? ` (was ${job.agreed})` : ""))
      }
      if (!result.current) return imdbFailed(result)
      // An old rating only showed up now, so nothing has been sent yet.
      keepImdbAwake()
      const overwrite = await askToOverwrite({ IMDb: result.current })
      if (overwrite === null) return
      if (!overwrite) return say("IMDb", `kept ${result.current}`)
      job.agreed = result.current
      send = saveOnImdb
    }
  }

  function savingRows() {
    const { rating, services, lines, question, trouble } = job
    const rows = [
      listRow(96, [
        posterCell(item, 18),
        { text: item.title, small: `${labelOf(item)} · ${item.year}`, width: 82, font: Font.boldSystemFont(19) },
      ]),
      listRow(56, [
        { text: rating === null ? "Clear" : String(rating), width: 30, font: Font.boldSystemFont(24) },
        { text: rating === null ? "" : "★".repeat(rating), width: 70, font: Font.systemFont(20), color: Color.orange() },
      ]),
      headerRow(job.done ? "Finished" : "Saving"),
    ]
    const toLetterboxd = services.includes("Letterboxd") && item.type === "movie"
    const shown = { ...lines }
    if (services.includes("Letterboxd")) {
      shown.Letterboxd = rating === null
        ? "not cleared; Letterboxd must be changed in the app"
        : toLetterboxd ? `${rating / 2} stars, save it in the app` : "skipped, movies only"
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
      rows.push(
        headerRow("You have already rated this"),
        boldRow(56, values.length > 1 ? "Overwrite current ratings?" : `Overwrite current rating of ${values[0]}?`, 19, AMBER),
        ...names.map(s => textRow(40, `${s}: ${question.old[s]} → ${rating}`, 17)),
      )
      if (question.also) rows.push(textRow(40, `${question.also}: no rating yet, so ${rating} is saved either way`, 15, Color.gray()))
      rows.push(
        boldRow(56, `Overwrite with ${rating}`, 20, BLUE, () => question.answer(true)),
        boldRow(56, "Keep current", 20, BLUE, () => question.answer(false)),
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
          headerRow("IMDb didn't save it"),
          textRow(56, `Reason: ${trouble.why}.` +
            (trouble.why === trouble.account ? "" : ` Page looks: ${trouble.account}.`), 15, Color.gray()),
          closingRow(64, [{
            text: "Sign in to IMDb and retry", small: 'Tick "Keep me signed in", then close the page',
            width: 100, font: Font.boldSystemFont(18), color: BLUE,
          }], "signin"),
          closingText("Show the page and retry", "show"),
        )
      }
      if (toLetterboxd) rows.push(closingText("Open Letterboxd", "letterboxd"))
      rows.push(closingText(from ? `Back to ${from.app}` : "Done", "back"))
    }
    return rows
  }

  // ----- opening, closing and reopening -----

  // Links are searched straight away. Other clipboard text waits for your tap,
  // so nothing private is sent to TMDb by accident.
  for (;;) {
    table = new UITable()
    table.showSeparators = true
    next = null
    if (!job && isLink(text)) search()
    else draw()
    await table.present(true)
    latest++ // the list is closed, so nothing still under way may act on it
    if (fatal) throw fatal
    if (!job) break

    if (!job.done) {
      // Closed early. A question left unanswered means it isn't sent, and the rest
      // finishes first. The list comes back only if something needs you.
      if (job.question) job.question.answer(null)
      await Promise.race([job.finished, new Promise(resolve => { job.reopen = resolve })])
      job.reopen = null
      if (!job.question && !job.trouble) break
      continue
    }
    if (next === "signin") {
      await signInToImdb()
      run(() => job.rating === null ? clearImdbNow() : sendToImdb())
    } else if (next === "show") {
      if (job.rating === null) {
        const result = await showAndClearOnImdb(imdbIdOf(item.details))
        run(async () => finishImdbClear(result))
      } else {
        const result = await showAndSaveOnImdb(imdbIdOf(item.details), job.rating, job.agreed)
        run(() => sendToImdb(async () => result))
      }
    } else break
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
