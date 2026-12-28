// Mocked Scriptable runtime: checks logic only, not the live sites or the phone.
// The mocks are strict: using a property or method that Scriptable's docs don't
// list fails, and changes to a list only show up after reload(), as on iPhone.
//   node run.js                 every test
//   node run.js "one tap"       only tests whose names match
// BAIL=1 stops at the first failure. SCRIPT=path tests another copy of the script.
const fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert")
const SCRIPT = process.env.SCRIPT || path.join(__dirname, "..", "RateMovie.js")
if (!fs.existsSync(SCRIPT)) { console.error(`Can't find ${SCRIPT}. Put this test folder next to RateMovie.js, or set SCRIPT to the script's path.`); process.exit(2) }
const src = fs.readFileSync(SCRIPT, "utf8")
const AsyncFunction = (async () => {}).constructor
// The script catches errors itself, so failures inside mocks are also kept here.
let failures = []
const real = assert
const must = (v, m) => { try { real(v, m) } catch (e) { failures.push(e); throw e } }
for (const k of ["equal", "deepEqual", "match"]) must[k] = (...a) => { try { real[k](...a) } catch (e) { failures.push(e); throw e } }
const { JSDOM } = require("jsdom")
const FAST = 25 // the phone's clock runs this much faster in here
const sleep = ms => new Promise(r => setTimeout(r, ms))

function strict(name, target, props) {
  return new Proxy(target, {
    set(t, k, v) { must(props.includes(k), `${name}.${String(k)} is not a documented property`); must(v !== undefined && v !== null, `${name}.${String(k)} set to ${v}`); t[k] = v; return true },
    get(t, k) { if (typeof k === "symbol" || k in t || props.includes(k)) return t[k]; must(false, `${name}.${String(k)} is not documented`) },
  })
}

async function run(o) {
  failures = []; const SPEED = o.speed || FAST
  const steps = [...(o.steps || [])], repairs = [...(o.repairs || [])]; const log = { questions: [], results: [], http: [], alerts: [], imdb: [], views: [], presented: 0, loads: 0, urls: [], presses: [], evals: 0, longestNap: 0, tables: 0, images: 0, screens: [], banners: [] }
  const keys = new Map(Object.entries(o.keys ?? { "ratemovie.tmdb.token": "T", "ratemovie.tmdb.session": "S", "ratemovie.imdb.setup2": "1", "ratemovie.services": '["TMDb","IMDb"]' }))
  const answers = [...(o.answers || [])]; o = { ...o }
  class Alert {
    constructor() { this.actions = []; this.fields = [] }
    addAction(t) { this.actions.push(t) } addCancelAction(t) { this.cancel = t }
    addTextField(p, v) { this.fields.push(v); this.startedWith = v } addSecureTextField() { this.fields.push("") }
    textFieldValue(i) { return this.fields[i] }
    async presentAlert() {
      this.overList = log.listOpen === true
      log.alerts.push(this)
      if (!this.actions.length) return -1
      must(answers.length, "unexpected alert: " + this.title)
      const a = answers.shift()
      if (o.thinkFor && !this.overList) await new Promise(r => setTimeout(r, o.thinkFor / SPEED))
      if (a && typeof a === "object") { if (a.text !== undefined) this.fields[0] = a.text; return a.tap ?? 0 }
      return a
    }
  }
  async function answer(req) {
    const u = new URL(req.url); log.http.push({ m: req.method, p: u.pathname, q: Object.fromEntries(u.searchParams), b: req.body && JSON.parse(req.body), h: req.headers, at: clock() })
    const stalled = new Promise((_, no) => setTimeout(() => no(new Error("The request timed out.")), (req.timeoutInterval ?? 60) * 1000 / SPEED)); stalled.catch(() => {})
    const [status, json] = await Promise.race([o.tmdb(req.method, u.pathname.replace("/3", ""), u.searchParams), stalled])
    req.response = { statusCode: status }; log.answered = (log.answered || 0) + 1; return json
  }
  function Request(url) {
    return strict("Request", { url, method: "GET",
      async loadJSON() { return answer(this) },
      async loadString() { const json = await answer(this); return json === null ? "" : JSON.stringify(json) },
      async loadImage() { log.images++; await sleep(o.poster ? await o.poster(this.url, log.images) : 2); if (o.noImages) throw new Error("offline"); return { image: this.url } } },
    ["url", "method", "body", "headers", "timeoutInterval", "response", "onRedirect", "allowInsecureRequest"])
  }
  const t0 = Date.now(), clock = () => t0 + (Date.now() - t0) * SPEED, real = ms => ms / SPEED
  class PhoneDate extends Date { static now() { return clock() } }
  // o.page: how IMDb behaves, or a list with one entry per page load (the last repeats).
  const pageOptions = () => { const p = o.page ?? {}; return Array.isArray(p) ? p[Math.min(log.loads - 1, p.length - 1)] : p }
  const onImdb = log.onImdb = {}, seeded = new Set() // what the account has rated
  function imdbDocument(url, view) {
    const c = pageOptions(), id = url.match(/title\/(tt\d+)/)[1], ratings = /\/ratings\/$/.test(url), P = ratings ? "rating-button__" : "hero-rating-bar__", U = P + "user-rating", word = c.lang === "de" ? "Bewerten" : "Rate"
    const had = typeof c.rated === "object" && c.rated ? c.rated[id] : c.rated; if (had !== undefined && !seeded.has(id)) { onImdb[id] = had; seeded.add(id) }
    // "Recently viewed" has its own Clear all button, and comes before the rating box.
    const known = c.account !== "signed out", nextData = c.noFlag ? "" : `<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"requestContext":{"sidecar":{"account":{"isLoggedIn":${known},"isAmazonAccountPool":false},"x":{}}}}}}</script>`
    const w = new JSDOM(`<header>${(c.strayLink || !known) && !c.noLinks ? '<a href="/registration/signin/?u=x"></a>' : ""}${c.strayLink || !known ? "" : '<a href="/registration/logout/"></a>'}</header><div id=r></div><section>Recently viewed <button data-testid="rvi-clear-all-btn"><span>Clear all</span></button></section>${nextData}`, { url, runScripts: "outside-only" }).window, d = w.document
    d.querySelector('[data-testid="rvi-clear-all-btn"]').onclick = () => { log.presses.push("CLEAR ALL") }
    // Requests the page has made. Once the list is full, new ones aren't added.
    const entries = [], seen = startTime => { if (entries.length < w.limit) entries.push({ name: "https://api.graphql.imdb.com/", startTime }) }; w.limit = 250
    for (let n = 0; n < (c.requests ?? 240); n++) entries.push({ name: "https://m.media-amazon.com/x.png", startTime: 1 })
    if (!c.noTimings) Object.assign(w.performance, { getEntriesByType: type => (must.equal(type, "resource"), entries), setResourceTimingBufferSize: n => { w.limit = n } })
    let value = null, busy = false, box = null
    const draw = () => { d.querySelectorAll(`[data-testid="${U}"] button`).forEach(b => { b.disabled = busy && !c.eager
      b.innerHTML = (busy && !c.noSpinner ? `<i data-testid="${P}loading"></i>` : "") + (value ? `<div data-testid="${U}__score"><span>${value}</span>/10</div>` : `<div data-testid="${U}__unrated">${word}</div>`) })
    }
    if (!c.noButton) d.getElementById("r").innerHTML = `<div data-testid="${U}"><div>YOUR RATING</div><button></button></div>`.repeat(ratings ? 1 : 2)
    const settle = () => { if (c.spinsForever) return; busy = false; if (c.lateScore) { draw(); setTimeout(() => { value = onImdb[id] ?? null; draw() }, real(c.lateScore)) } else { value = onImdb[id] ?? null; draw() } }
    const load = c.spinner ?? 600
    if (!known) draw(); else if (c.unratedFlash) { draw(); setTimeout(() => { busy = true; draw(); setTimeout(settle, real(load)) }, real(c.unratedFlash)) } else { busy = true; draw(); setTimeout(settle, real(load)) }
    // The page shows a change at once, and takes it back if IMDb refuses.
    function change(v) {
      const before = value, at = w.performance.now(), older = at - 20
      value = v; draw(); log.imdb.push({ id, rating: v, at: clock() })
      setTimeout(() => seen(older), real(60)) // something it asked earlier is answered first
      setTimeout(() => {
        if (log.done) { log.lost = (log.lost || 0) + 1; return } // the script had already ended
        seen(at); if (c.refuses) setTimeout(() => { value = before; draw() }, real(c.rollback ?? 0)); else if (v === null) delete onImdb[id]; else onImdb[id] = v
      }, real(c.answers ?? 400))
    }
    d.querySelectorAll("#r button").forEach(b => b.onclick = () => { if (c.noBox || box && box.isConnected) return; log.presses.push("open")
      box = d.createElement("div"); box.className = "ipc-rating-prompt"; let sel; const mine = box
      const close = d.createElement("button"); close.setAttribute("aria-label", "Close Prompt"); box.append(close)
      const send = d.createElement("button"); send.className = "ipc-rating-prompt__rate-button"; send.setAttribute("aria-disabled", "true"); send.textContent = word
      for (let n = 1; n <= 10; n++) { const s = d.createElement("button"); s.className = "ipc-starbar__rating__button"; s.setAttribute("aria-label", word + " " + n); s.onclick = () => { sel = n; log.presses.push("star" + n); if (c.replacedOnStar && !log.replaced) { log.replaced = true; setTimeout(() => { view.w = imdbDocument(url, view) }, real(30)) } setTimeout(() => send.setAttribute("aria-disabled", "false"), real(80)) }; box.append(s) }
      send.onclick = () => { log.presses.push("send"); mine.remove(); if (c.silent) setTimeout(() => { onImdb[id] = sel }, real(400)); else if (c.saves !== false) change(sel) }
      box.append(send); d.body.append(box)
      // "Remove rating" is only in the box while there is a rating.
      const remove = d.createElement("button"); remove.className = "ipc-btn ipc-text-button ipc-rating-prompt__secondary-button"; remove.innerHTML = '<span class="ipc-btn__text">Remove rating</span>'
      remove.onclick = () => { log.presses.push("remove"); mine.remove(); if (c.saves !== false) change(null) }
      const tend = () => { if (!mine.isConnected) return; if (value && !remove.isConnected) mine.append(remove); if (!value && remove.isConnected) remove.remove(); setTimeout(tend, 1) }; tend() })
    if (c.arrives) { // so far only the top of the page has come in
      const rest = [...d.body.children].slice(1); rest.forEach(x => x.remove()); Object.defineProperty(d, "readyState", { value: "loading", configurable: true })
      setTimeout(() => { d.body.append(...rest); delete d.readyState; draw() }, real(c.arrives)) }
    return w
  }
  class WebView {
    static async loadURL(u) { log.views.push(u) }
    constructor() { log.made = (log.made || 0) + 1 }
    async loadHTML(html) { must(/^<link rel="preconnect" href="https:\/\/www\.imdb\.com">$/.test(html)); must(!this.w && !this.turn, "warmed up too late"); (log.warm ??= []).push({ at: clock(), answered: log.answered || 0 }); await sleep(1); throw new Error("cancelled") }
    async loadURL(u) {
      if (u.includes("authenticate")) { log.views.push(u); if (o.approvalHangs) await new Promise(() => {}); if (o.approvalFails) throw new Error("cancelled"); return }
      if (u.includes("signin") && o.signInFails) { log.views.push(u); throw new Error("offline") }
      if (u.includes("signin")) { log.views.push(u); this.turn = {}; this.w = new JSDOM("", { url: u, runScripts: "outside-only" }).window; if (o.signInWorks) o.page = o.signInWorks; return }
      log.loads++; log.urls.push(u.replace("https://www.imdb.com", "")); const c = pageOptions(), turn = this.turn = {}
      if (c.offline) throw new Error("offline")
      await new Promise(r => setTimeout(r, real(c.slow ?? 800))); if (this.turn !== turn) throw new Error("cancelled"); if (c.sleepsAfter) setTimeout(() => { if (this.turn === turn) this.asleep = true }, real(c.sleepsAfter))
      this.w = c.challenge ? new JSDOM("<p>checking</p>", { url: u, runScripts: "outside-only" }).window : imdbDocument(u, this); this.asleep = c.paused
      if (c.challenge) setTimeout(() => { if (this.turn === turn) this.w = imdbDocument(u, this) }, real(1500)) // reloads itself
      return new Promise(() => {}) // ads: the load never counts as finished
    }
    async evaluateJavaScript(js, cb) {
      must.equal(cb, false); log.evals++; if (/rateMovieOld = true/.test(js)) log.marking = true; new vm.Script(js)
      const now = clock(); if (this.last) log.longestNap = Math.max(log.longestNap, now - this.last); this.last = now
      if (this.asleep) return new Promise(() => {})
      if (this.blink) { this.blink = false; return new Promise(() => {}) }
      if (!this.w) return vm.runInNewContext(js, { window: {}, location: { pathname: "blank" } })
      const out = this.w.eval(js); must(["string", "number"].includes(typeof out)); return out
    }
    async present() { must(!log.listOpen); log.presented++; if (this.asleep) this.asleep = false; if (o.byHand !== undefined) setTimeout(() => { const id = "tt0133093"; if (o.byHand === null) delete onImdb[id]; else onImdb[id] = o.byHand; this.w = imdbDocument("https://www.imdb.com/title/" + id + "/"); if (o.handRefused) setTimeout(() => { delete onImdb[id]; this.w = imdbDocument("https://www.imdb.com/title/" + id + "/") }, real(o.handRefused)) }, real(o.handAfter ?? 3000)); await new Promise(r => setTimeout(r, real(o.watchFor ?? 100))); this.blink = o.blink }
  }

  // ---- the list ----
  const cell = t => strict("UITableCell", Object.assign(t, { leftAligned() { t.align = "left" }, centerAligned() { t.align = "center" }, rightAligned() { t.align = "right" } }), ["widthWeight", "titleColor", "titleFont", "subtitleColor", "subtitleFont", "onTap", "dismissOnTap"])
  function UITableRow() {
    const cells = []
    const add = t => { const c = cell(t); cells.push(t); return c }
    return strict("UITableRow", { cells, dismissOnSelect: true, height: 44, isHeader: false,
      addText(title, subtitle) { must.equal(typeof title, "string"); must(arguments.length < 2 || typeof subtitle === "string"); return add({ title, subtitle }) },
      addImage(img) { must(img && img.image); return add({ title: "[poster]", img }) },
      addButton(title) { must.equal(typeof title, "string"); return add({ title, button: true, dismissOnTap: false }) } },
    ["height", "isHeader", "dismissOnSelect", "onSelect", "backgroundColor", "cellSpacing"])
  }
  function UITable() {
    let rows = [], visible = [], close = null, closing = false, gone = false // gone: a tap has closed it, so nothing may be drawn
    const show = () => { visible = [...rows]; visible.shownAt = clock(); log.screens.push(visible) }
    const stars = r => r.cells.length === 2 && /^★+/.test(r.cells[1].title)
    const find = step => visible.find(r => r.onSelect && (typeof step === "number" ? stars(r) && r.cells[0].title === String(step) : r.cells.some(c => c.title === step)))
    const findButton = step => visible.flatMap(r => r.cells).find(c => c.button && typeof step === "string" && c.title.replace(/^\S+ /, "") === step)
    function tap(label) {
      const row = find(label), button = row ? null : findButton(label); if (!row && !button) return false
      if (typeof label === "number") log.ratedAt = clock()
      const act = () => { if (row) row.onSelect(visible.indexOf(row)); else button.onTap() }
      if (!(row ? row.dismissOnSelect : button.dismissOnTap)) { act(); return true }
      (log.closedBy ??= []).push(label); gone = true
      if (o.lateTaps) { close(); setTimeout(() => { try { act() } catch (e) { failures.push(e) } }, real(100)) } else { act(); close() } // the docs don't say which comes first
      return true
    }
    async function drive() {
      while (steps.length && log.listOpen && !closing) {
        const step = steps.shift()
        if (step && step.close) return close()
        if (step && step.until) { for (const end = Date.now() + 15000; !step.until(log); await sleep(1)) must(Date.now() < end, "waited in vain"); continue }
        if (step && step.check) { await sleep(step.after ?? 15); step.check(visible, log); continue }
        const label = step && step.type !== undefined ? "✎" : step && step.tap !== undefined ? step.tap : step
        if (step && step.type !== undefined) answers.unshift({ text: step.type })
        let ok; for (let i = 0; i < 60 && !(ok = tap(label)); i++) await sleep(2)
        must(ok, `no row "${label}" in: ` + labels(visible).join(" / "))
        if (!(step && step.fast)) await sleep(3)
      }
      if (!log.listOpen || closing) return
      // Steps done. While a rating is being saved, answer and finish as o says.
      const has = text => labels(visible).some(l => l.startsWith(text))
      await sleep(10)
      for (const end = Date.now() + 15000; log.listOpen && !closing && (has("Saving") || has("Clearing") || has("Finished")); await sleep(2)) {
        must(Date.now() < end, "never finished: " + labels(visible).join(" / "))
        if (has("Keep current")) {
          const from = visible.findIndex(r => /^(You have already rated this|This can't be undone)$/.test(r.cells[0].title)), keep = visible.findIndex(r => r.cells[0].title === "Keep current")
          log.questions.push(labels(visible.slice(from + 1)).join("\n")); must(!has("IMDb|checking"), "says checking during the question"); must(o.overwrite !== undefined, "unexpected question: " + log.questions.at(-1))
          if (o.thinkFor) await sleep(o.thinkFor / SPEED)
          if (o.overwrite === "close") return close()
          must(tap(o.overwrite ? visible[keep - 1].cells[0].title : "Keep current"))
        } else if (has("Finished")) {
          const at = t => visible.findIndex(r => r.cells[0].title.startsWith(t)), rows = visible.slice(at("Finished") + 1).filter(r => r.cells.length === 2)
          log.finishedAt ??= clock(); log.result = rows.map(r => `${r.cells[0].title}: ${r.cells[1].title}`).join("\n"); log.finished = labels(visible); log.results.push(log.result)
          if (o.closeAtEnd) return close()
          const next = repairs.shift() || (o.letterboxd || labels(visible).at(-1)); if (next.includes("retry") || next.startsWith("Sign in")) log.repairs = (log.repairs || 0) + 1
          must(tap(next), `no "${next}" in: ` + labels(visible).join(" / "))
        }
      }
      if (log.listOpen && !closing) close()
    }
    return strict("UITable", {
      addRow(r) { rows.push(r) }, removeAllRows() { rows = [] }, reload() { must(!gone, "drew on a list that a tap has closed"); if (log.listOpen) show() },
      present(full) { must.equal(full, true); must(!log.listOpen); log.tables++; log.listOpen = true; show()
        return new Promise(res => { close = () => { closing = true; const end = () => { log.listOpen = false; log.closedAt = clock(); res() }; if (o.closeTakes) setTimeout(end, real(o.closeTakes)); else end() }; drive().catch(e => { failures.push(e); close() }) }) } },
    ["showSeparators"])
  }
  const only = (name, list) => new Proxy({}, { get(_, k) { must(list.includes(k), `${name}.${String(k)} is not documented`); return (...a) => `${name}.${k}(${a})` } })
  const Color = function (hex) { must.match(hex, /^#[0-9A-F]{6}$/i); return { hex } }
  Object.assign(Color, { orange: () => "orange", gray: () => "gray", dynamic: (light, dark) => ({ light: light.hex, dark: dark.hex }) })

  const SOUNDS = ["default", "accept", "alert", "complete", "event", "failure", "piano_error", "piano_success", "popup"]
  function Notification() {
    let wait = 0; const listOpen = !!log.listOpen
    const n = strict("Notification", {
      setTriggerDate(d) { must.equal(Object.prototype.toString.call(d), "[object Date]"); wait = d.getTime() - clock() },
      async schedule() {
        if (o.bannersHang) await new Promise(() => {}); await sleep(1); if (o.noBanners) throw new Error("Notifications are not allowed"); must(n.title && n.body && SOUNDS.includes(n.sound))
        log.banners.push({ id: n.identifier, title: n.title, body: n.body, sound: n.sound, url: n.openURL, wait, at: clock(), listOpen, opened: log.opened })
      } }, ["identifier", "title", "subtitle", "body", "sound", "openURL", "scriptName", "threadIdentifier", "badge", "userInfo"])
    return n
  }
  const g = { Date: PhoneDate, Alert, Request, WebView, UITable, UITableRow, Color, Notification,
    Font: only("Font", ["systemFont", "boldSystemFont"]),
    Device: { screenSize: () => ({ width: 390, height: o.height || 874 }) },
    Keychain: { contains: k => { if (o.locked && !log.broke && o.locked(log, k)) { log.broke = true; throw new Error("the Keychain is locked") } return keys.has(k) }, get: k => keys.get(k), set: (k, v) => { must.equal(typeof v, "string"); keys.set(k, v) }, remove: k => keys.delete(k) },
    Timer: { schedule: (ms, r, f) => { if (o.breaks && !log.broke && o.breaks(log, ms)) { log.broke = true; throw new Error("something odd") } const t = setTimeout(f, ms / SPEED); return { invalidate: () => clearTimeout(t) } } },
    Pasteboard: { paste: () => { log.pasted = true; return o.clip ?? null } }, args: o.args || { plainTexts: [], urls: [] },
    Safari: { open: u => { must(!log.listOpen); log.opened = u; log.opens = (log.opens || 0) + 1 } },
    Script: { complete() { log.done = true } }, console: { error() {}, log() {} } }
  await new AsyncFunction(...Object.keys(g), src)(...Object.values(g))
  if (failures.length) throw failures[0]
  const evals = log.evals; await sleep(60); must.equal(log.evals, evals, "still talking to IMDb after the end")
  must(log.done); must.equal(answers.length, 0, "unused answers"); must.equal(log.lost || 0, 0, "left before IMDb had answered"); must(!log.presses.includes("CLEAR ALL"), "pressed Clear all in Recently viewed")
  must.equal(repairs.length, 0, "unused repairs"); must.equal(steps.length, 0, "unused steps"); must.equal(log.tables, o.tables ?? 1 + (log.repairs || 0) + (o.reopens || 0), "times the list was opened")
  log.keys = keys; log.banner = log.banners.at(-1); log.last = log.alerts.at(-1); log.posts = log.http.filter(h => h.m === "POST"); return log
}

const M = { id: 603, title: "The Matrix", original_title: "The Matrix", release_date: "1999-03-31", poster_path: "/x.jpg" }
const T = { id: 1396, name: "Breaking Bad", original_name: "Breaking Bad", first_air_date: "2008-01-20", poster_path: null }
const api = (over = {}) => (m, p, q) => {
  for (const k in over) if (p.startsWith(k)) return over[k](m, p, q)
  const none = (q.get("query") || "").includes("None")
  if (p === "/search/movie") return [200, { results: none ? [] : [{ ...M, popularity: 5 }] }]
  if (p === "/search/tv") return [200, { results: none ? [] : [{ ...T, popularity: 9 }] }]
  if (p === "/search/multi") return [200, { results: none ? [] : [{ media_type: "person", id: 9, name: "P" }, { ...M, media_type: "movie" }, { ...T, media_type: "tv" }] }]
  if (p.startsWith("/find/")) return [200, p.endsWith("tt0903747") ? { movie_results: [], tv_results: [T] } : p.endsWith("tt0959621") ? { movie_results: [], tv_results: [], tv_episode_results: [{}] } : { movie_results: [M], tv_results: [] }]
  if (p.endsWith("/rating")) return [201, { success: true }]
  if (p === "/authentication/token/new") return [200, { success: true, request_token: "RT" }]
  if (p === "/authentication/session/new") return [200, { success: true, session_id: "SID" }]
  if (p === "/tv/1396") return [200, { ...T, external_ids: { imdb_id: "tt0903747" }, account_states: { rated: false } }]
  return [200, { ...M, imdb_id: "tt0133093", account_states: { rated: false } }]
}
const rated = value => api({ "/movie/603": (m, p) => p.endsWith("rating") ? (m === "DELETE" ? [200, { success: true, status_code: 13, status_message: "The item/record was deleted successfully." }] : [201, { success: true }]) : [200, { ...M, imdb_id: "tt0133093", account_states: { rated: { value } } }] })
const CREDIT = "This product uses the TMDB API but is not endorsed or certified by TMDB."
const labels = rows => rows.map(r => r.cells.map(c => c.title).join("|")).filter(l => l !== CREDIT)
const only = list => ({ "ratemovie.tmdb.token": "T", "ratemovie.tmdb.session": "S", "ratemovie.imdb.setup2": "1", "ratemovie.services": JSON.stringify(list) })

const both = "TMDb: ✓ saved\nIMDb: ✓ saved"
const cs = "callsheet://open/movie/603", known = { check: v => isRatings(v), after: 250 } // long enough for IMDb's answer
const went = (r, body, { sound = "event", tables = 1, to = cs } = {}) => { // it ended with the list closed, and took you back
  assert.equal(r.opened, to); assert.equal(r.opens, 1); assert.equal(r.tables, tables, "times the list was opened"); const b = r.banner; assert.deepEqual([b.body, b.sound, b.title], [body, sound, b.title])
  assert(b.wait > 1200 && b.wait < 3000, "comes at the wrong time: " + b.wait); assert(!b.opened, "planned only after leaving"); assert(!b.listOpen); assert.equal(b.id, "ratemovie"); assert.match(b.url, /^(callsheet|https):/) }
const link = "https://callsheetapp.com/movie/603", tvLink = "https://callsheetapp.com/tv/1396", shared = l => ({ args: { shortcutParameter: l } })
const sent = r => r.imdb.map(x => [x.id, x.rating])
const has = (v, re) => assert(labels(v).some(t => re.test(t)), labels(v).join(" / "))
const isRatings = v => { assert.equal(v[0].cells[0].title, "‹", labels(v).join(" / ")); assert.equal(v.filter(x => /^★/.test(x.cells[1]?.title)).length, 10) }
// What iOS's bars take. Measured on a screenshot from an iPhone 17 Pro (874 high): the list starts at
// 116, and the last 34 are the home indicator's. The old iPhone SE has no such strip at the bottom.
const fits = (v, height = 874, spare = 0) => { const total = v.reduce((n, x) => n + x.height, 0); assert(total <= height - (height < 800 ? 74 : 150) - spare, `needs scrolling on ${height}: ${total}`) }
// Nothing on the ratings screen may move while you look at it.
const steady = r => { const h = r.screens.filter(v => v[0].cells[0].title === "‹").map(v => v.slice(0, 13).map(x => x.height).join()); assert(h.length > 1); assert.equal(new Set(h).size, 1, "rows moved") }
const JWT = "eyJfake-test-value.not-a-real-token.x" // made up: only shaped like a TMDb Read Access Token
const tests = {
  async "typed or clipboard title waits for a tap, then 8 to both"() {
    const r = await run({ clip: "  “The Matrix (1999)”\nmore", steps: [{ check: (v, l) => { assert.equal(l.http.length, 0); assert.equal(v[0].cells[0].title, "The Matrix (1999)") } }, "Search", "The Matrix", 8], tmdb: api() })
    assert.deepEqual(r.http[0].q, { query: "The Matrix", year: "1999" })
    assert.equal(r.posts.length, 1); assert.deepEqual(r.posts[0].b, { value: 8 }); assert.equal(r.posts[0].q.session_id, "S"); assert.equal(r.posts[0].p, "/3/movie/603/rating")
    assert.deepEqual(sent(r), [["tt0133093", 8]]); assert.equal(r.result, both); assert.equal(r.finished.at(-1), "Done"); assert.equal(r.alerts.length, 0)
  },
  async "a link goes straight to the ratings: IMDb, TMDb, Callsheet, movie and TV"() {
    for (const [clip, path, gets] of [["Look https://www.imdb.com/title/tt0133093/?ref=x", "/3/movie/603", ["/3/find/tt0133093", "/3/movie/603"]], ["https://m.imdb.com/title/tt0903747/", "/3/tv/1396", ["/3/find/tt0903747", "/3/tv/1396"]],
      ["https://www.themoviedb.org/movie/603-the-matrix", "/3/movie/603"], ["https://www.themoviedb.org/tv/1396-breaking-bad", "/3/tv/1396"], ["https://www.themoviedb.org/movie/603-open-season", "/3/movie/603"], [link, "/3/movie/603"], [tvLink, "/3/tv/1396"]]) {
      const r = await run({ clip, steps: [1], tmdb: api() })
      assert.deepEqual(r.http.filter(h => h.m === "GET").map(h => h.p), gets || [path]); assert.equal(r.posts[0].p, path + "/rating"); assert.deepEqual(r.posts[0].b, { value: 1 })
      assert.deepEqual(labels(r.screens[0]), [`Opening your ${clip.includes("imdb") ? "IMDb" : clip.includes("callsheet") ? "Callsheet" : "TMDb"} link…`]); assert(!r.screens.some(v => labels(v).includes("Tap one to rate it"))) }
  },
  async "a search never jumps, even with one result"() {
    const r = await run({ clip: "Matrix", steps: ["Search", { check: v => has(v, /^Tap one to rate it/) }, "The Matrix", 4], tmdb: api({ "/search/multi": () => [200, { results: [{ ...M, media_type: "movie" }] }] }) }); assert.equal(r.result, both)
  },
  async "share sheet input: text, link list, list, dictionary; clipboard untouched"() {
    for (const args of [{ shortcutParameter: link }, { shortcutParameter: "Wildcat " + link }, { shortcutParameter: ["Wildcat", link] }, { shortcutParameter: { title: "Wildcat", url: link } }, { urls: [link] }, { plainTexts: ["Wildcat", link], urls: [] }]) {
      const r = await run({ clip: "secret", args, steps: [5], tmdb: api() }); assert.equal(r.http[0].p, "/3/movie/603"); assert(!r.pasted) }
    const t = await run({ args: { shortcutParameter: "Wildcat" }, steps: ["Search", "The Matrix", 5], tmdb: api() }); assert.deepEqual(t.http[0].q, { query: "Wildcat" })
    const f = await run({ args: { shortcutParameter: "/private/var/mobile/x.png" }, steps: [{ check: v => assert.equal(v[0].cells[0].title, "Tap to type a title") }], tmdb: api() }); assert.equal(f.http.length, 0)
  },
  async "typed title: 2049 stays a title, junk clipboard ignored, box starts empty"() {
    const r = await run({ clip: "https://example.com/x", steps: [{ type: " Blade Runner 2049 " }, "The Matrix", 10], tmdb: api() })
    assert.deepEqual(r.http[0].q, { query: "Blade Runner 2049" }); assert(r.alerts[0].overList)
    const s = await run({ clip: "dinner at 7", steps: [{ type: "Dune" }, { type: "Dune (2021)" }, "The Matrix", 10], tmdb: api() })
    const q = s.http.filter(h => h.p.includes("search")); assert.equal(q[0].q.query, "Dune"); assert.equal(q[1].q.year, "2021"); assert(!JSON.stringify(s.http).includes("dinner"))
    assert.deepEqual(s.alerts.slice(0, 2).map(a => a.startedWith), ["", "Dune"])
  },
  async "everything is left aligned, and the poster is on every screen with a title"() {
    const r = await run({ clip: link, steps: [{ check: v => { isRatings(v); assert.equal(v[0].cells[1].title, "[poster]") }, after: 30 }, 3], overwrite: true, tmdb: rated(7) })
    for (const v of r.screens) for (const row of v) for (const c of row.cells) assert.equal(c.align, "left")
    const saving = r.screens.filter(v => labels(v).some(l => /^(Saving|Finished)/.test(l))); assert(saving.length > 3); for (const v of saving) { assert.equal(labels(v)[0], "[poster]|The Matrix"); assert.equal(labels(v)[1], "3|★★★") }
    const n = await run({ clip: link, noImages: true, steps: [{ check: v => assert.equal(v[0].cells[1].title, "🎬") }, 3], tmdb: api() }); assert.equal(labels(n.screens.at(-1))[0], "🎬|The Matrix")
  },
  async "ticks on the first screen flip in place, results and posters kept"() {
    let before, asked
    const r = await run({ clip: "Matrix", steps: ["Search", { check: (v, l) => { before = l.images; asked = l.http.length; assert.deepEqual(labels(v).slice(1), ["Send my rating to", "☑\uFE0E|TMDb", "☑\uFE0E|IMDb", "☐|Letterboxd", "Tap one to rate it", "[poster]|The Matrix", "📺|Breaking Bad"]) } },
      "IMDb", { check: (v, l) => { assert.deepEqual(labels(v).slice(2, 5), ["☑\uFE0E|TMDb", "☐|IMDb", "☐|Letterboxd"]); assert.equal(l.images, before); assert.equal(l.http.length, asked); assert.equal(l.alerts.length, 0) } },
      "Letterboxd", "Letterboxd", "The Matrix", 9], tmdb: api() })
    assert.equal(r.imdb.length, 0); assert.equal(r.result, "TMDb: ✓ saved"); assert.equal(r.keys.get("ratemovie.services"), '["TMDb"]')
  },
  async "ticks on the ratings screen too, remembered, none ticked is caught"() {
    const r = await run({ clip: link, steps: [{ check: v => { assert.equal(labels(v)[2], "☑\uFE0E TMDb|☑\uFE0E IMDb|☐ Letterboxd") } }, "TMDb", "IMDb", { check: v => { isRatings(v); assert.equal(labels(v)[2], "☐ TMDb|☐ IMDb|☐ Letterboxd") } }, 4, { check: (v, l) => { assert.match(l.alerts.at(-1).title, /at least one/); isRatings(v) } }, "IMDb", 4], tmdb: api() })
    assert.equal(r.posts.length, 0); assert.equal(r.result, "IMDb: ✓ saved"); assert.equal(r.keys.get("ratemovie.services"), '["IMDb"]')
    const c = await run({ clip: "", steps: ["Letterboxd", { close: true }], tmdb: api() }); assert.equal(c.keys.get("ratemovie.services"), '["TMDb","IMDb","Letterboxd"]')
    const f = await run({ keys: { "ratemovie.tmdb.token": "T", "ratemovie.tmdb.session": "S" }, steps: [{ check: v => assert.deepEqual(labels(v).slice(2, 5), ["☑\uFE0E|TMDb", "☑\uFE0E|IMDb", "☑\uFE0E|Letterboxd"]) }], tmdb: api() }); assert(f.done)
  },
  async "closing or cancelling at any point before a rating writes nothing"() {
    for (const steps of [[], [{ close: true }], [{ check() {} }, { close: true }], [{ check() {} }, "Cancel"], [{ check() {} }, "‹", { close: true }]]) { const r = await run({ clip: link, steps, tmdb: rated(7) }); assert.equal(r.posts.length, 0); assert.equal(r.imdb.length, 0); assert(!r.opened); assert.equal(r.alerts.length, 0) }
  },
  async "already rated: bold at the top with Cancel beside it, before IMDb has answered"() {
    const r = await run({ ...shared(link), tmdb: rated(7), page: { rated: 6, spinner: 4000 }, steps: [{ check: v => {
      isRatings(v); const [text, cancel] = v[1].cells; assert.equal(text.title, "You rated this 7 on TMDb"); assert.equal(text.titleFont, "Font.boldSystemFont(17)"); assert.equal(text.subtitle, "Checking IMDb…"); assert(!v[1].onSelect); assert(cancel.button && cancel.dismissOnTap); assert.deepEqual(labels(v).filter(l => /yours/.test(l)), ["7|★★★★★★★  ‹ yours"]) } },
      { check: v => { assert.equal(v[1].cells[0].title, "You rated: TMDb 7, IMDb 6"); assert.equal(labels(v).filter(l => /yours/.test(l)).length, 2) }, after: 400 }, "Cancel"] })
    assert.equal(r.opened, "callsheet://open/movie/603"); assert.equal(r.posts.length, 0); assert.equal(r.imdb.length, 0); steady(r)
    await run({ clip: link, tmdb: rated(7), page: { rated: 7 }, steps: [{ check: v => assert.equal(v[1].cells[0].title, "You rated this 7 on both"), after: 250 }] })
    await run({ clip: link, tmdb: api(), page: { rated: 5 }, steps: [{ check: v => { assert.equal(v[1].cells[0].title, "Not rated on TMDb yet"); assert.equal(v[1].cells[0].titleFont, "Font.systemFont(17)") } }, { check: v => assert.equal(v[1].cells[0].title, "You rated this 5 on IMDb"), after: 250 }] })
    await run({ clip: link, tmdb: api(), steps: [{ check: v => { assert.equal(v[1].cells[0].title, "Not rated yet"); assert.equal(v[1].cells[0].subtitle, "Tap a rating") }, after: 300 }] })
    await run({ clip: link, tmdb: rated(7), page: { account: "signed out" }, steps: [{ check: v => { assert.equal(v[1].cells[0].title, "You rated this 7 on TMDb"); assert.equal(v[1].cells[0].subtitle, "Couldn't check IMDb: signed out") }, after: 200 }] })
  },
  async "back from the ratings keeps results, then pick another"() {
    const r = await run({ clip: "Bad", steps: ["Search", "The Matrix", { check: v => { assert.equal(v[0].cells[2].title, "The Matrix"); assert.equal(v[0].cells[2].subtitle, "Movie · 1999"); assert.match(v[1].cells[0].title, /rated this 7 on TMDb/) } }, "‹", "Breaking Bad", { check: v => { assert.equal(v[0].cells[2].subtitle, "TV show · 2008"); assert.match(v[1].cells[0].title, /^Not rated/) } }, 6], tmdb: rated(7) })
    assert.equal(r.posts[0].p, "/3/tv/1396/rating"); assert.deepEqual(sent(r), [["tt0903747", 6]])
    const l = await run({ clip: link, steps: [{ check() {} }, "‹", { check: v => assert.deepEqual(labels(v).slice(-2), ["Tap one to rate it", "[poster]|The Matrix"]) }, { type: "Bad" }, "Breaking Bad", 6], tmdb: api() }); assert.deepEqual(sent(l), [["tt0903747", 6]])
  },
  async "people filtered out; title with year mixes movies and TV"() {
    await run({ clip: "Bad", steps: ["Search", { check: v => assert.deepEqual(labels(v).slice(-2), ["[poster]|The Matrix", "📺|Breaking Bad"]) }], tmdb: api() })
    await run({ clip: "Breaking Bad (2008)", steps: ["Search", { check: v => assert.deepEqual(labels(v).slice(-2), ["📺|Breaking Bad", "[poster]|The Matrix"]) }], tmdb: api() })
  },
  async "an older search or link can't replace a newer search"() {
    const slow = api()
    const r = await run({ clip: "", steps: [{ type: "Slow", fast: true }, { type: "Breaking Bad" }, { check: v => assert.deepEqual(labels(v).slice(-1), ["📺|Breaking Bad"]), after: 60 }],
      tmdb: async (m, p, q) => { if (q.get("query") === "Slow") { await sleep(30); return [200, { results: [{ ...M, media_type: "movie" }] }] } return p.startsWith("/search") ? [200, { results: [{ ...T, media_type: "tv" }] }] : slow(m, p, q) } }); assert.deepEqual(r.http.map(h => h.q.query).filter(Boolean), ["Slow", "Breaking Bad"]); assert(!r.urls.some(u => /tt0133093/.test(u)))
    const late = async (m, p, q) => { if (p === "/movie/603") await sleep(40); return slow(m, p, q) }
    const s = await run({ clip: "Bad", steps: ["Search", { tap: "The Matrix", fast: true }, { type: "Bad" }, { check: v => has(v, /Tap one/), after: 70 }], tmdb: late }); assert.equal(s.posts.length, 0)
  },
  async "a late poster doesn't change the screen you are on"() { await run({ clip: "Bad", steps: ["Search", { tap: "The Matrix", fast: true }, { check: isRatings, after: 30 }], tmdb: api() }) },
  async "season and episode links are refused clearly, on the first screen"() {
    for (const [clip, re] of [["tt0959621", /single episode/], [tvLink + "/season/1/episode/2", /season or episode/]]) { const r = await run({ clip, steps: [{ check: v => { has(v, re); has(v, /^Send my rating to/) } }], tmdb: api() }); assert.equal(r.posts.length, 0); assert.equal(r.alerts.length, 0) }
  },
  async "nothing found, offline, then search again"() {
    await run({ clip: "None", steps: ["Search", { check: v => has(v, /Nothing found/) }], tmdb: api() })
    for (const clip of ["Matrix", link]) { let down = true
      const r = await run({ clip, steps: [...(clip === link ? [] : ["Search"]), { check: v => { has(v, /offline/); down = false }, after: 120 }, "Search", ...(clip === link ? [] : ["The Matrix"]), 2], tmdb: (...a) => { if (down) throw new Error("offline"); return api()(...a) } }); assert.equal(r.result, both) }
    let broken = true // opening one title fails, then works on the next tap
    const d = await run({ clip: "Bad", steps: ["Search", "The Matrix", { check: v => { has(v, /oops/); has(v, /poster.*The Matrix/); broken = false }, after: 120 }, "The Matrix", 3], tmdb: api({ "/movie/603": (m, p) => broken ? [500, { status_message: "oops" }] : api()(m, p, new URLSearchParams()) }) }); assert.equal(d.result, both)
  },
  async "the ratings fit every iPhone in full, the last row and Cancel too"() {
    for (const height of [667, 812, 844, 852, 874, 912, 932, 956]) { const r = await run({ height, clip: link, steps: [{ check: v => { assert.deepEqual(v.slice(3).map(x => x.cells[0].title), ["10", "9", "8", "7", "6", "5", "4", "3", "2", "1", "Clear rating"]); fits(v, height, 8); assert(v[3].height >= (height < 800 ? 30 : height < 874 ? 42 : 48), "rows too small: " + v[3].height); assert(v[1].cells[1].widthWeight >= 28, "Cancel is squeezed") } }, 7], overwrite: true, tmdb: rated(6) }); assert.match(r.result, /saved \(was 6\)/) }
  },
  async "the question and the trouble after it fit too, with every service ticked"() {
    const keys = only(["TMDb", "IMDb", "Letterboxd"])
    let r = await run({ keys, clip: link, steps: [8], overwrite: true, tmdb: rated(7), page: { rated: 6 } }); for (const v of r.screens) fits(v)
    r = await run({ keys, clip: link, steps: [8], overwrite: false, tmdb: rated(7) }); assert.match(r.questions[0], /no rating yet/); for (const v of r.screens) fits(v)
    r = await run({ keys, clip: link, steps: [8], overwrite: true, tmdb: rated(7), page: { rated: 6, noBox: true } }); assert(r.finished.includes("Show the page and retry") && r.finished.includes("Open Letterboxd")); for (const v of r.screens) fits(v)
  },
  async "first IMDb sign-in: only when ticked, offered after rating, TMDb not held up"() {
    const keys = { "ratemovie.tmdb.token": "T", "ratemovie.tmdb.session": "S", "ratemovie.services": '["TMDb"]' }
    let r = await run({ keys, clip: link, steps: [10], tmdb: api() }); assert.equal(r.views.length, 0); assert.equal(r.loads, 0)
    r = await run({ keys, clip: link, steps: [{ check() {} }, "IMDb", 10], repairs: ["Sign in to IMDb"], tmdb: api() }); assert.match(r.views[0], /signin/); assert.deepEqual(r.results, ["TMDb: ✓ saved\nIMDb: ✗ not saved", both]); assert.equal(r.posts.length, 1); assert.equal(r.made, 1)
    r = await run({ keys, clip: link, steps: [{ check() {} }, "IMDb", 10], repairs: ["Sign in to IMDb"], overwrite: false, page: { rated: 4 }, tmdb: api() }); assert.match(r.questions[0], /IMDb: 4 → 10/); assert.equal(r.result, "TMDb: ✓ saved\nIMDb: kept 4"); assert.equal(r.imdb.length, 0)
  },
  async "Letterboxd: half stars, TV skipped, can be declined"() {
    const keys = only(["Letterboxd"])
    let r = await run({ keys, clip: link, steps: [7], letterboxd: "Open Letterboxd", tmdb: api() }); assert.equal(r.opened, "letterboxd://x-callback-url/log?name=The%20Matrix&rating=3.5"); assert.equal(r.posts.length, 0); assert.match(r.result, /3.5 stars/)
    r = await run({ keys, clip: link, steps: [7], tmdb: api() }); assert(!r.opened)
    r = await run({ keys, clip: tvLink, steps: [7], tmdb: api() }); assert(!r.opened); assert.match(r.result, /movies only/); assert(!r.finished.includes("Open Letterboxd"))
  },
  async "same rating everywhere: nothing sent, no question"() {
    const r = await run({ clip: link, steps: [8], tmdb: rated(8), page: { rated: 8 } }); assert.equal(r.posts.length, 0); assert.equal(r.imdb.length, 0); assert.equal(r.result, "TMDb: ✓ already 8\nIMDb: ✓ already 8")
  },
  async "one question for both, asked before anything is sent"() {
    let r = await run({ clip: link, steps: [8], overwrite: true, tmdb: rated(6), page: { rated: 6 } })
    assert.deepEqual(r.questions, ["Overwrite current rating of 6?\nTMDb: 6 → 8\nIMDb: 6 → 8\nOverwrite with 8\nKeep current"])
    assert.equal(r.posts.length, 1); assert.deepEqual(r.presses, ["open", "star8", "send"]); assert.equal(r.loads, 1); assert.equal(r.result, "TMDb: ✓ saved (was 6)\nIMDb: ✓ saved (was 6)")
    r = await run({ clip: link, steps: [8], overwrite: false, tmdb: rated(1), page: { rated: 6 } }); assert.match(r.questions[0], /^Overwrite current ratings\?/); assert.equal(r.posts.length, 0); assert.equal(r.imdb.length, 0); assert.equal(r.result, "TMDb: kept 1\nIMDb: kept 6")
    r = await run({ ...shared(link), steps: [8], overwrite: "close", tmdb: rated(1), page: { rated: 6 } }); assert.equal(r.posts.length, 0); assert.equal(r.imdb.length, 0); assert.equal(r.opened, "callsheet://open/movie/603")
  },
  async "mixed: same on one, different or missing on the other"() {
    let r = await run({ clip: link, steps: [8], overwrite: true, tmdb: rated(8), page: { rated: 1 } }); assert.equal(r.questions[0], "Overwrite current rating of 1?\nIMDb: 1 → 8\nOverwrite with 8\nKeep current"); assert.equal(r.posts.length, 0); assert.equal(r.result, "TMDb: ✓ already 8\nIMDb: ✓ saved (was 1)")
    r = await run({ clip: link, steps: [8], overwrite: false, tmdb: rated(7) }); assert.match(r.questions[0], /TMDb: 7 → 8\nIMDb: no rating yet, so 8 is saved either way/); assert.equal(r.posts.length, 0); assert.equal(r.result, "TMDb: kept 7\nIMDb: ✓ saved")
  },
  async "TMDb is sent at once when it has no old rating, while IMDb is still loading"() {
    let at, seen
    const r = await run({ clip: link, steps: [8, { check: (v, l) => { seen = labels(v); at = l.posts0 ?? l.http.filter(h => h.m === "POST").length } }], overwrite: false, tmdb: api(), page: { rated: 5, spinner: 8000 } }); assert.equal(at, 1); assert(seen.includes("TMDb|✓ saved")); assert(seen.includes("IMDb|checking…")); assert.equal(r.result, "TMDb: ✓ saved\nIMDb: kept 5")
  },
  async "unticked services aren't checked or asked about"() {
    const r = await run({ keys: only(["IMDb"]), clip: link, steps: [8], tmdb: rated(3) }); assert.equal(r.result, "IMDb: ✓ saved")
    const s = await run({ keys: only(["TMDb"]), clip: link, steps: [8], overwrite: true, tmdb: rated(3) }); assert.equal(s.loads, 0); assert.match(s.questions[0], /TMDb: 3 → 8\nOverwrite/)
  },
  async "old rating that loads late is noticed, never overwritten unasked"() {
    for (const page of [{ rated: 5, spinner: 4000 }, { rated: 5, arrives: 2000, spinner: 4000 }, { rated: 5, noFlag: true, spinner: 4000 }, { rated: 5, noSpinner: true, spinner: 2500 }, { rated: 5, noSpinner: true, eager: true, spinner: 2500 }, { rated: 5, noSpinner: true, arrives: 1000, spinner: 3000 }, { rated: 5, unratedFlash: 2500, spinner: 1500 }, { rated: 5, unratedFlash: 900, spinner: 5000 }, { rated: 5, lateScore: 180 }]) { const r = await run({ clip: link, steps: [8], overwrite: false, tmdb: api(), page }); assert.match(r.questions[0], /rating of 5\?/); assert.equal(r.imdb.length, 0); assert.match(r.result, /IMDb: kept 5/) }
  },
  async "never says a title isn't rated on IMDb when it is, however oddly the page loads"() {
    for (const page of [{ spinner: 4000 }, { arrives: 2000, spinner: 4000 }, { noFlag: true, spinner: 3000 }, { noSpinner: true, spinner: 2500 }, { noSpinner: true, arrives: 1000, spinner: 3000 }, { unratedFlash: 2500, spinner: 1500 }, { unratedFlash: 900, spinner: 3000 }, { lateScore: 180 }]) {
      const r = await run({ clip: link, tmdb: api(), page: { ...page, rated: 5 }, steps: [{ check: v => assert.equal(v[1].cells[0].title, "You rated this 5 on IMDb", JSON.stringify(page)), after: 400 }] }); assert(!r.screens.some(v => v[1]?.cells[0].title === "Not rated yet"), "said it wasn't rated: " + JSON.stringify(page)) }
  },
  async "an old rating that only shows up after a reload is asked about, not overwritten"() {
    for (const second of [{ rated: 5 }, { rated: 5, noSpinner: true, eager: true, spinner: 2000 }, { rated: 5, lateScore: 180 }]) { const r = await run({ clip: link, steps: [8], overwrite: false, tmdb: api(), page: [{ noBox: true }, second] }); assert.match(r.questions[0], /rating of 5\?/); assert.equal(r.imdb.length, 0); assert.equal(r.result, "TMDb: ✓ saved\nIMDb: kept 5"); assert.equal(r.loads, 2) }
  },
  async "time in which iOS paused the app doesn't count as proof"() {
    const freeze = ms => { const end = performance.now() + ms / FAST; while (performance.now() < end); } // nothing runs, the clock goes on
    for (const page of [{ answers: 2500, refuses: true }, { answers: 2500, refuses: true, noTimings: true }, { answers: 2500, refuses: true, rated: 5 }]) { let at = 0
      const r = await run({ clip: link, steps: [8, ...(page.rated ? ["Overwrite with 8"] : []), { until: l => l.presses.includes("send") && (at = l.evals) }, { until: l => l.evals >= at + 2 }, { until: () => { freeze(4000); return true } }], overwrite: true, tmdb: api(), page: [page, { saves: false, noBox: true }] }); assert.equal(r.results[0], "TMDb: ✓ saved\nIMDb: ✗ not saved", "a pause was taken for proof") }
  },
  async "an error nobody expected is shown, never swallowed"() {
    let r = await run({ clip: link, steps: [{ check: v => { assert.equal(v[1].cells[0].title, "You rated this 7 on TMDb"); assert.equal(v[1].cells[0].subtitle, "Couldn't check IMDb: something odd") }, after: 200 }, 8], overwrite: true, tmdb: rated(7), breaks: (l, ms) => l.evals >= 2 && ms === 100, repairs: ["Show the page and retry"] , watchFor: 8000 }); assert.equal(r.results[0], "TMDb: ✓ saved (was 7)\nIMDb: ✗ not saved"); assert.equal(r.result, "TMDb: ✓ saved (was 7)\nIMDb: ✓ saved")
    r = await run({ ...shared(link), steps: [8], reopens: 1, tmdb: api(), page: { spinner: 3000 }, breaks: (l, ms) => !l.listOpen && l.presses.includes("open") && ms === 100 }); assert(r.finished.some(l => /Something went wrong: something odd/.test(l)), r.finished); assert.equal(r.result, "TMDb: ✓ saved\nIMDb: ✗ not saved"); assert.equal(r.banner.sound, "piano_error"); assert.equal(r.opened, cs)
    r = await run({ ...shared(link), keys: only(["IMDb"]), steps: [8], reopens: 1, tmdb: api(), locked: (l, k) => l.ratedAt && /imdb/.test(k) }); assert(r.finished.some(l => /Something went wrong: the Keychain is locked/.test(l)), r.finished); assert.deepEqual([r.banner.body, r.banner.sound], ["Something went wrong", "piano_error"])
  },
  async "one tap from Callsheet: closes the list, saves to both, goes back, then pings"() {
    for (const page of [{}, { spinner: 4000 }, { answers: 1500 }]) for (const steps of [[8], [known, 8]]) { const r = await run({ ...shared(link), steps, tmdb: api(), page }); went(r, "8 saved to TMDb and IMDb"); assert.equal(r.banner.title, "The Matrix"); assert.equal(r.banner.url, cs); assert.equal(r.banners.length, 1); assert.deepEqual(r.closedBy, [8]); assert.equal(r.posts.length, 1); assert.deepEqual(sent(r), [["tt0133093", 8]]); assert.equal(r.onImdb.tt0133093, 8) }
    let r = await run({ ...shared(link), steps: [known, 7], tmdb: rated(7), page: { rated: 7 } }); went(r, "TMDb: already 7\nIMDb: already 7"); assert.equal(r.posts.length + r.imdb.length, 0)
    r = await run({ ...shared(link), steps: [known, 7], tmdb: rated(7) }); went(r, "TMDb: already 7\nIMDb: saved"); assert.equal(r.posts.length, 0)
    r = await run({ ...shared(link), keys: only(["TMDb"]), steps: [8], tmdb: api() }); went(r, "8 saved to TMDb"); r = await run({ ...shared(link), keys: only(["IMDb"]), steps: [8], tmdb: rated(5) }); went(r, "8 saved to IMDb")
  },
  async "one tap, but you rated it differently: asks in the same list, and your answer closes it"() {
    for (const [tmdb, page, kept, sends] of [[rated(7), { rated: 7 }, null, 0], [rated(7), {}, "TMDb: kept 7\nIMDb: saved", 1], [api(), { rated: 6 }, "TMDb: saved\nIMDb: kept 6", 1]]) {
      let r = await run({ ...shared(link), steps: [known, 8], overwrite: true, tmdb, page }); assert.equal(r.questions.length, 1); assert.deepEqual(r.closedBy, ["Overwrite with 8"]); went(r, "8 saved to TMDb and IMDb"); assert.equal(r.posts.length + r.imdb.length, 2)
      r = await run({ ...shared(link), steps: [known, 8], overwrite: false, tmdb, page }); assert.deepEqual(r.closedBy, ["Keep current"]); assert.equal(r.posts.length + r.imdb.length, sends); if (kept) went(r, kept); else { assert.equal(r.banners.length, 0, "pinged though nothing changed"); assert.equal(r.opened, cs); assert.equal(r.tables, 1) } }
    const r = await run({ ...shared(link), steps: [known, "Clear rating"], overwrite: true, tmdb: rated(7), page: { rated: 6 } }); assert.deepEqual(r.closedBy, ["Clear it"]); went(r, "Rating cleared on TMDb and IMDb"); assert.equal(r.onImdb.tt0133093, undefined)
  },
  async "one tap before IMDb has answered: an old rating there brings the list back to ask"() {
    for (const o of [{ page: { rated: 6, spinner: 4000 } }, { page: { rated: 6, spinner: 100 }, closeTakes: 1800 }]) { // also if it turns up while the list is still closing
      let r = await run({ ...shared(link), steps: [8], overwrite: true, reopens: 1, tmdb: api(), ...o }); assert.equal(r.questions.length, 1); assert.deepEqual(r.closedBy, [8, "Overwrite with 8"]); went(r, "8 saved to TMDb and IMDb", { tables: 2 }); const back = r.screens.find(v => labels(v).includes("Keep current")).shownAt - r.ratedAt; assert(back < 7000, "only came back after " + back)
      r = await run({ ...shared(link), steps: [8], overwrite: false, reopens: 1, tmdb: api(), ...o }); went(r, "TMDb: saved\nIMDb: kept 6", { tables: 2 }); assert.equal(r.imdb.length, 0)
      r = await run({ ...shared(link), steps: [8], overwrite: "close", reopens: 1, tmdb: api(), ...o }); went(r, "TMDb: saved\nIMDb: not changed", { tables: 2 }); assert.equal(r.imdb.length, 0) }
    const r = await run({ ...shared(link), steps: [8], reopens: 1, overwrite: true, tmdb: rated(5), keys: only(["IMDb"]), page: [{ noBox: true }, { rated: 5 }] }); assert.equal(r.questions.length, 1); went(r, "8 saved to IMDb", { tables: 2 })
    const c = await run({ ...shared(link), steps: [8], reopens: 1, overwrite: "close", tmdb: api(), page: [{ noBox: true }, { rated: 5 }] }); went(c, "TMDb: saved\nIMDb: not changed", { tables: 2 })
  },
  async "one tap that fails: the list comes back with the reason and the other sound, and a retry takes you back"() {
    const bad = (r, body) => { assert.deepEqual([r.banners[0].body, r.banners[0].sound, r.banners[0].wait, r.banners[0].url], [body, "piano_error", 0, undefined]) }
    let r = await run({ ...shared(link), steps: [8], reopens: 1, tmdb: api(), page: { noBox: true } }); bad(r, "TMDb: saved\nIMDb: not saved"); assert.equal(r.banners.length, 1); assert.equal(r.result, "TMDb: ✓ saved\nIMDb: ✗ not saved"); assert(r.finished.includes("Show the page and retry")); assert.equal(r.finished.at(-1), "Back to Callsheet"); assert.equal(r.opened, cs)
    for (const page of [{}, { spinner: 3000 }]) { r = await run({ ...shared(link), steps: [8], reopens: 1, tmdb: api({ "/movie/603/rating": () => [500, { status_message: "oops" }] }), page }); bad(r, "TMDb: oops\nIMDb: saved"); assert.equal(r.result, "TMDb: ✗ oops\nIMDb: ✓ saved", "TMDb failed in silence"); assert.equal(r.opened, cs) }
    r = await run({ ...shared(link), steps: [8], tables: 2, tmdb: api(), page: [{ noBox: true }, { noBox: true }, {}], repairs: ["Show the page and retry"], watchFor: 5000 }); bad(r, "TMDb: saved\nIMDb: not saved"); went(r, "8 saved to TMDb and IMDb", { tables: 2 }); assert.equal(r.banners.length, 2)
    r = await run({ ...shared(link), steps: [8], tables: 2, tmdb: api(), page: { account: "signed out" }, signInWorks: {}, repairs: ["Sign in to IMDb and retry"] }); bad(r, "TMDb: saved\nIMDb: not saved"); went(r, "8 saved to TMDb and IMDb", { tables: 2 })
    r = await run({ ...shared(link), steps: [8], tables: 3, tmdb: api(), page: { noBox: true }, repairs: ["Show the page and retry"], watchFor: 3000 }); assert.equal(r.banners.length, 2); assert.equal(r.banner.sound, "piano_error"); assert.equal(r.opened, cs)
  },
  async "the list stays open when it is already clear that something has to be shown"() {
    const setUp = { "ratemovie.tmdb.token": "T", "ratemovie.tmdb.session": "S", "ratemovie.services": '["TMDb","IMDb"]' }
    let r = await run({ ...shared(link), keys: setUp, steps: [8], tmdb: api(), page: {}, repairs: ["Sign in to IMDb"], tables: 1 }); assert.deepEqual(r.closedBy, ["Sign in to IMDb"]); went(r, "8 saved to TMDb and IMDb"); assert.equal(r.banners.length, 1, "the first sign-in isn't a failure")
    r = await run({ ...shared(link), steps: [8], tmdb: api({ "/movie/603": (m, p) => p.endsWith("rating") ? [201, { success: true }] : [200, { ...M, imdb_id: null }] }) }); assert.match(r.result, /no IMDb link/); assert.deepEqual(r.closedBy, ["Back to Callsheet"]); assert.equal(r.banner.sound, "piano_error")
    r = await run({ ...shared(link), steps: [known, 8], overwrite: true, tmdb: rated(5), page: { account: "signed out" } }); assert.deepEqual(r.closedBy, ["Back to Callsheet"]); assert.equal(r.result, "TMDb: ✓ saved (was 5)\nIMDb: ✗ not saved"); assert.equal(r.tables, 1)
    r = await run({ ...shared(tvLink), keys: only(["Letterboxd"]), steps: [8], tmdb: api() }); assert(labels(r.screens.at(-1)).includes("Letterboxd|skipped, movies only")); assert.equal(r.banners.length, 0); assert.deepEqual(r.closedBy, ["Back to Callsheet"])
    r = await run({ ...shared(link), keys: only([]), steps: [8, { check() {} }, { close: true }], tmdb: api() }); assert.equal(r.last.title, "Tick at least one service"); assert.equal(r.posts.length, 0)
  },
  async "one tap that takes long: the list comes back after 8 seconds to show it, unless you close that too"() {
    const slow = { slow: 800, spinner: 10500 }
    let r = await run({ ...shared(link), steps: [8], reopens: 1, tmdb: api(), page: slow }); assert.equal(r.result, both); assert.deepEqual(r.closedBy, [8, "Back to Callsheet"]); assert.deepEqual([r.banner.body, r.banner.sound, r.banner.wait, r.banner.listOpen], ["8 saved to TMDb and IMDb", "event", 0, true]); assert.equal(r.banners.length, 1); const back = r.screens.findIndex((v, i) => i && v[0].cells[0].title !== "‹" && r.screens[i - 1][0].cells[0].title === "‹"), waited = r.screens[back].shownAt - r.ratedAt; assert(labels(r.screens[back]).includes("IMDb|checking…")); assert(waited > 7900 && waited < 9500, "came back after " + waited)
    r = await run({ ...shared(link), steps: [8, { close: true }], reopens: 1, tmdb: api(), page: slow }); went(r, "8 saved to TMDb and IMDb", { tables: 2 })
    r = await run({ ...shared(link), keys: only(["TMDb", "IMDb", "Letterboxd"]), steps: [8, { close: true }], reopens: 1, tmdb: api(), page: slow }); went(r, "8 saved to TMDb and IMDb", { tables: 2 }) // not to Letterboxd, as you closed it
    r = await run({ clip: link, steps: [8, { close: true }], tmdb: api(), page: slow }); assert.equal(r.tables, 1); assert(!r.opened); assert.equal(r.onImdb.tt0133093, 8); assert.equal(r.banner.sound, "event")
  },
  async "no banner possible: the list comes back to show that it was saved"() {
    for (const o of [{ noBanners: true }, { bannersHang: true }]) { const r = await run({ ...shared(link), steps: [8], reopens: 1, tmdb: api(), ...o }); assert.equal(r.result, both); assert.equal(r.finished.at(-1), "Back to Callsheet"); assert.equal(r.opened, cs); assert.equal(r.posts.length, 1) }
    const r = await run({ clip: link, steps: [8], tmdb: api(), noBanners: true }); assert.equal(r.result, both); assert.equal(r.tables, 1)
  },
  async "works whichever way round iOS reports the tap and closes the list"() {
    let r = await run({ ...shared(link), steps: [8], tmdb: api(), lateTaps: true }); went(r, "8 saved to TMDb and IMDb"); assert.equal(r.posts.length, 1)
    r = await run({ ...shared(link), steps: [known, 8], overwrite: true, tmdb: rated(7), page: { rated: 7 }, lateTaps: true }); went(r, "8 saved to TMDb and IMDb")
    r = await run({ ...shared(link), steps: [8], tables: 2, tmdb: api(), page: [{ noBox: true }, { noBox: true }, {}], repairs: ["Show the page and retry"], watchFor: 5000, lateTaps: true }); went(r, "8 saved to TMDb and IMDb", { tables: 2 })
    r = await run({ ...shared(link), steps: [8], closeTakes: 900, tmdb: api() }); went(r, "8 saved to TMDb and IMDb")
  },
  async "not from an app: the list stays, shows both, and pings there"() {
    const r = await run({ clip: link, steps: [8], tmdb: api() }); assert.equal(r.result, both); assert.deepEqual(r.closedBy, ["Done"]); assert.equal(r.banners.length, 1); assert.deepEqual([r.banner.body, r.banner.sound, r.banner.wait, r.banner.url, r.banner.listOpen], ["8 saved to TMDb and IMDb", "event", 0, undefined, true]); assert(!r.opened)
    const q = await run({ clip: link, steps: [known, 8], overwrite: true, tmdb: rated(7), page: { noBox: true, rated: 7 } }); assert.equal(q.banner.sound, "piano_error"); assert.equal(q.tables, 1); assert.deepEqual(q.closedBy, ["Done"])
  },
  async "stars go from red for 1 to green for 10, readable in light and dark mode, and match while saving"() {
    const lum = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((n, c, i) => n + c * [.2126, .7152, .0722][i], 0), contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05) }
    const hue = h => { const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)), hi = Math.max(r, g, b), d = hi - Math.min(r, g, b); return ((hi === r ? (g - b) / d : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 540) % 360 - 180 }
    let stars; const r = await run({ clip: link, steps: [{ check: v => { stars = v.slice(3, 13).map(x => x.cells[1].titleColor).reverse() } }, 3], tmdb: api() })
    for (const [mode, ground] of [["light", "#FFFFFF"], ["dark", "#000000"]]) { const hues = stars.map(c => hue(c[mode])); hues.reduce((a, b) => { assert(b > a, mode + " doesn't run from red to green: " + hues.map(Math.round)); return b }); assert(Math.abs(hues[0]) < 15, "1 isn't red"); assert(hues[9] > 110 && hues[9] < 160, "10 isn't green"); for (const c of stars) assert(contrast(c[mode], ground) >= 3, `${c[mode]} is hard to see in ${mode} mode`) }
    const saving = r.screens.at(-1).find(x => /^★+$/.test(x.cells[1]?.title)); assert.equal(saving.cells[1].title, "★★★"); assert.deepEqual(saving.cells[1].titleColor, stars[2])
  },
  async "loads early: IMDb link before TMDb answers, Callsheet link in one request, top search result unasked"() {
    const slow = async (m, p, q) => { if (p.startsWith("/find")) await sleep(40); return api()(m, p, q) }
    let r = await run({ ...shared("https://www.imdb.com/title/tt0133093/?ref_=ext_shr_lnk"), steps: [{ check: (v, l) => { assert.deepEqual(labels(v), ["Opening your IMDb link…"]); assert.deepEqual(l.urls, ["/title/tt0133093/ratings/"]) }, after: 8 }, 8], tmdb: slow }); assert.equal(r.loads, 1); went(r, "8 saved to TMDb and IMDb", { to: "https://www.imdb.com/title/tt0133093/" })
    r = await run({ clip: "Bad", steps: ["Search", { check: (v, l) => { assert.deepEqual(l.urls, ["/title/tt0133093/ratings/"]); has(v, /Tap one/) } }, "The Matrix", 8], tmdb: api() }); assert.equal(r.loads, 1); assert.equal(r.http.filter(h => h.m === "GET").length, 2); assert.equal(r.result, both)
    const late = async (m, p, q) => { if (p === "/movie/603") await sleep(30); return api()(m, p, q) }
    r = await run({ clip: "Bad", steps: ["Search", { tap: "The Matrix", fast: true }, 8], tmdb: late }); assert.equal(r.http.filter(h => h.p === "/3/movie/603").length, 1, "asked twice"); assert.equal(r.result, both)
  },
  async "page loads while you choose: light page first, one load, quick save"() {
    const r = await run({ clip: link, steps: [{ check() {}, after: 2000 }, 8], tmdb: api(), page: { slow: 1000 }, speed: 3 })
    assert.deepEqual(r.urls, ["/title/tt0133093/ratings/"]); assert.deepEqual(r.presses, ["open", "star8", "send"]); assert.equal(r.result, both)
    assert(r.imdb[0].at - r.ratedAt < 650, "took " + (r.imdb[0].at - r.ratedAt)); console.log(`      ${Math.round(r.imdb[0].at - r.ratedAt)} ms from tap to sent`)
  },
  async "an unrated title is known at once: no fixed wait once the spinner has gone, 3 seconds if there was none"() {
    const known = async page => { const r = await run({ clip: link, steps: [{ until: l => l.screens.at(-1)[1]?.cells[0].title === "Not rated yet" }, 8], tmdb: api(), page: { slow: 800, spinner: 600, ...page }, speed: 8 }); assert.equal(r.result, both); return { known: r.screens.find(v => v[1]?.cells[0].title === "Not rated yet").shownAt - r.screens[0].shownAt, sent: r.imdb[0].at - r.ratedAt } }
    const fast = await known({}), slow = await known({ noSpinner: true }); console.log(`      known ${Math.round(fast.known)} ms after the start (page 1400 ms), or ${Math.round(slow.known)} if no spinner was seen`)
    assert(fast.known < 2100, "took " + fast.known); assert(slow.known > 3500, "believed after " + slow.known)
    const quick = await run({ clip: link, steps: [8], tmdb: api(), page: { slow: 800, spinner: 600 }, speed: 8 }); console.log(`      tapped straight away: sent after ${Math.round(quick.imdb[0].at - quick.ratedAt)} ms, done after ${Math.round(quick.finishedAt - quick.ratedAt)}`); assert(quick.finishedAt - quick.ratedAt < 3600, "took " + (quick.finishedAt - quick.ratedAt)); assert.equal(quick.result, both)
  },
  async "a slow page that has only just settled isn't loaded again"() { const r = await run({ clip: link, steps: [8], tmdb: api(), page: { noSpinner: true, slow: 10500, spinner: 10 } }); assert.equal(r.loads, 1); assert.equal(r.result, both) },
  async "signed in or out is taken from the page's own data, not from a stray Sign in link"() {
    for (const page of [{ strayLink: true }, { strayLink: true, arrives: 3000 }, { strayLink: true, rated: 4, arrives: 1000 }]) { const r = await run({ clip: link, steps: [8], overwrite: true, tmdb: api(), page }); assert.match(r.result, /IMDb: ✓ saved/); assert.equal(r.loads, 1) }
    for (const page of [{ account: "signed out" }, { account: "signed out", noLinks: true }, { account: "signed out", noFlag: true }, { account: "signed out", noFlag: true, arrives: 1500 }]) { const r = await run({ clip: link, steps: [8], tmdb: api(), page }); assert.equal(r.result, "TMDb: ✓ saved\nIMDb: ✗ not saved"); assert(r.finished.some(l => /^Reason: signed out\.$/.test(l)), r.finished); assert.equal(r.loads, 1); assert.deepEqual(r.presses, []) }
    const old = await run({ clip: link, steps: [8], tmdb: api(), page: { noFlag: true } }); assert.equal(old.result, both)
  },
  async "gets IMDb's connection going while TMDb looks the title up, but only if IMDb is used"() {
    const slow = async (...a) => { await sleep(20); return api()(...a) }
    let r = await run({ ...shared(link), steps: [8], tmdb: slow }); assert.equal(r.warm.length, 1); assert.equal(r.warm[0].answered, 0, "waited for TMDb"); assert.equal(r.made, 1); went(r, "8 saved to TMDb and IMDb")
    r = await run({ clip: "Matrix", steps: [{ check: (v, l) => { assert(!l.warm); assert(!l.made) } }, "Search", { check() {} }, { type: "Bad" }, "Breaking Bad", 8], tmdb: slow }); assert.equal(r.warm.length, 1); assert.equal(r.made, 1)
    r = await run({ ...shared(link), keys: only(["TMDb"]), steps: [8], tmdb: slow }); assert(!r.warm); assert(!r.made)
    r = await run({ ...shared(link), keys: { "ratemovie.tmdb.token": "T", "ratemovie.tmdb.session": "S", "ratemovie.services": '["TMDb","IMDb"]' }, steps: [8], tmdb: slow }); assert(!r.warm)
    r = await run({ ...shared("https://www.imdb.com/title/tt0133093/"), steps: [8], tmdb: slow }); assert(!r.warm); assert.equal(r.onImdb.tt0133093, 8)
  },
  async "rated on one service only: says so, and one tap copies it to the other"() {
    let r = await run({ clip: link, steps: [{ check: v => { assert.equal(v[1].cells[0].title, "You rated this 7 on TMDb"); assert.equal(v[1].cells[0].subtitle, "Not on IMDb yet. Tap 7 to add it") }, after: 300 }, 7], tmdb: rated(7) }); assert.equal(r.result, "TMDb: ✓ already 7\nIMDb: ✓ saved"); assert.equal(r.posts.length, 0)
    r = await run({ clip: link, steps: [{ check: v => { assert.equal(v[1].cells[0].title, "You rated this 4 on IMDb"); assert.equal(v[1].cells[0].subtitle, "Not on TMDb yet. Tap 4 to add it") }, after: 300 }, 4], tmdb: api(), page: { rated: 4 } }); assert.equal(r.result, "TMDb: ✓ saved\nIMDb: ✓ already 4"); assert.equal(r.imdb.length, 0)
    const says = async (text, o) => run({ clip: link, steps: [{ check: v => assert.equal(v[1].cells[0].subtitle, text), after: 300 }], ...o })
    await says("Tap a new rating to change it", { tmdb: rated(7), page: { rated: 6 } }); await says("Tap a new rating to change it", { tmdb: rated(7), keys: only(["TMDb"]) }); await says("Tap a new rating to change it", { tmdb: rated(7.5) })
    await says("Tap a new rating to change it", { tmdb: api(), keys: only(["IMDb"]), page: { rated: 4 } }); await says("Tap a rating", { tmdb: api() })
  },
  async "nothing redraws the ratings needlessly while you aim"() {
    const many = api({ "/search/multi": () => [200, { results: [{ ...M, media_type: "movie" }, ...[1, 2, 3].map(n => ({ ...M, id: 700 + n, title: "Other " + n, original_title: "Other " + n, poster_path: `/o${n}.jpg`, media_type: "movie" }))] }] })
    let r = await run({ clip: "Matrix", keys: only(["TMDb"]), tmdb: many, poster: async u => /\/o/.test(u) ? 60 : 2, steps: ["Search", { tap: "The Matrix", fast: true }, { check: isRatings, after: 120 }, "‹", { check: v => assert.equal(labels(v).filter(l => /^\[poster\]/.test(l)).length, 4) }] }); assert(r.screens.filter(v => v[0].cells[0].title === "‹").length <= 2, "drawn " + r.screens.filter(v => v[0].cells[0].title === "‹").length)
    r = await run({ clip: link, keys: only(["TMDb"]), tmdb: api(), poster: async () => 60, steps: [{ check: v => assert.equal(v[0].cells[1].title, "[poster]"), after: 120 }] }); assert.equal(r.screens.filter(v => v[0].cells[0].title === "‹").length, 2)
    r = await run({ clip: link, tmdb: api(), noImages: true, steps: [{ check() {}, after: 300 }] }); assert.equal(r.screens.filter(v => v[0].cells[0].title === "‹").length, 2, "once, and once for IMDb's answer")
  },
  async "the coloured text can be read in light and in dark mode"() {
    const lum = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((n, c, i) => n + c * [.2126, .7152, .0722][i], 0), contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05) }
    await run({ clip: link, tmdb: rated(7), steps: [{ check: v => { const [text, cancel] = v[1].cells; for (const [c, least] of [[text.titleColor, 4.5], [cancel.titleColor, 3], [v.at(-1).cells[0].titleColor, 4.5]]) { assert(contrast(c.light, "#FFFFFF") >= least, "light " + c.light); assert(contrast(c.dark, "#000000") >= least, "dark " + c.dark) } } }] })
  },
  async "stays awake through a long choice and a long question"() {
    let r = await run({ clip: link, steps: [{ check() {}, after: 400 }, 8], overwrite: true, thinkFor: 10000, tmdb: api(), page: { rated: 3 } }); assert(r.longestNap < 2500, "napped " + r.longestNap); assert.equal(r.loads, 1); assert.match(r.result, /IMDb: ✓ saved \(was 3\)/)
    r = await run({ clip: link, keys: { "ratemovie.tmdb.token": "T", "ratemovie.tmdb.session": "S" }, steps: [8], repairs: ["Sign in to IMDb"], overwrite: true, thinkFor: 10000, tmdb: api(), page: { rated: 3 } }); assert(r.longestNap < 2500, "napped " + r.longestNap)
  },
  async "recovers by itself: paused page, dead load, stuck spinner, no button, self-reloading check"() {
    for (const [name, first] of Object.entries({ paused: { paused: true }, offline: { offline: true }, never: { slow: 1e7 }, spinner: { spinsForever: true }, button: { noButton: true }, box: { noBox: true } })) {
      const r = await run({ clip: link, steps: [8], tmdb: api(), page: [first, {}] }); assert.equal(r.result, both, name); assert.deepEqual(r.urls, ["/title/tt0133093/ratings/", "/title/tt0133093/"], name); assert.equal(r.imdb.length, 1) }
    const d = await run({ clip: link, steps: [8], tmdb: api(), page: { replacedOnStar: true } }); assert.deepEqual(d.presses, ["open", "star8", "open", "star8", "send"]); assert.equal(d.loads, 1); assert.equal(d.result, both)
    const c = await run({ clip: link, steps: [8], tmdb: api(), page: { challenge: true } }); assert.equal(c.loads, 1); assert.equal(c.result, both)
  },
  async "gives up after one reload, says why, TMDb still saved"() {
    for (const [page, why] of [[{ paused: true }, /didn't answer/], [{ spinsForever: true }, /never finished loading your rating/], [{ noButton: true }, /no rating button/], [{ noBox: true }, /rating box didn't work/], [{ saves: false }, /didn't keep the change/]]) {
      const r = await run({ clip: link, steps: [8], tmdb: api(), page }); assert.equal(r.loads, 2, String(why)); assert(r.finished.some(t => why.test(t)), r.finished); assert.equal(r.result, "TMDb: ✓ saved\nIMDb: ✗ not saved"); assert(r.finished.includes("Show the page and retry")) }
  },
  async "changing your mind: the star only lands on the title you rated"() {
    const two = api({ "/search/multi": () => [200, { results: [{ ...M, media_type: "movie" }, { ...T, media_type: "tv" }] }] })
    for (const after of [1, 5, 20, 60, 250]) for (const slow of [800, 3000]) {
      const r = await run({ clip: "Bad", steps: ["Search", "The Matrix", { check() {}, after }, "‹", "Breaking Bad", 6], tmdb: two, page: { rated: { tt0133093: 9 }, slow } }); assert.deepEqual(sent(r), [["tt0903747", 6]]); assert.equal(r.urls.at(-1), "/title/tt0903747/ratings/"); assert.equal(r.questions.length, 0); assert.equal(r.result, both); assert(!r.screens.some(v => v.some(x => /another title/.test(x.cells[0].subtitle || "")))) }
    // switching just as the first title's page is being reloaded
    for (const after of [470, 480, 490, 500, 510]) { const r = await run({ clip: link, steps: [{ check() {}, after }, "‹", { type: "Bad" }, "Breaking Bad", 6], tmdb: two, page: [{ spinsForever: true }, {}] }); assert.deepEqual(sent(r), [["tt0903747", 6]], String(after)); assert.equal(r.result, both) }
  },
  async "switching titles during a reload, or before the first one's details arrive"() {
    const two = api({ "/search/multi": () => [200, { results: [{ ...M, media_type: "movie" }, { ...T, media_type: "tv" }] }] })
    for (const after of [0, 5, 10, 20, 35, 50]) { const r = await run({ clip: "Bad", steps: ["Search", "The Matrix", { until: l => l.marking }, { check() {}, after }, "‹", "Breaking Bad", 6], tmdb: two, page: [{ paused: true }, {}] }); assert.deepEqual(sent(r), [["tt0903747", 6]], String(after)); assert.equal(r.result, both, String(after)); assert.equal(r.urls.at(-1), "/title/tt0903747/ratings/", String(after))
      assert(!r.screens.some(v => labels(v).some(l => /another title/.test(l)) || v.some(x => /another title/.test(x.cells[0].subtitle || "")))) }
    const late = async (m, p, q) => { if (p === "/movie/603") await sleep(40); return two(m, p, q) }
    const s = await run({ clip: "Bad", steps: ["Search", "Breaking Bad", { check: (v, l) => assert.deepEqual(l.urls, ["/title/tt0903747/ratings/"]), after: 80 }, 6], tmdb: late }); assert.deepEqual(sent(s), [["tt0903747", 6]])
  },
  async "two quick taps send only the first rating"() {
    const r = await run({ clip: link, steps: [{ check: v => { const row = n => v.find(x => x.cells[0].title === n); row("8").onSelect(); row("9").onSelect() } }], tmdb: api() }); assert.deepEqual(r.posts.map(p => p.b.value), [8]); assert.deepEqual(sent(r), [["tt0133093", 8]])
  },
  async "waits for the spinner, so both ratings go in one question"() { const r = await run({ clip: link, steps: [8], overwrite: true, tmdb: rated(5), page: { rated: 5, spinner: 6000 } }); assert.equal(r.questions.length, 1); assert.match(r.questions[0], /TMDb: 5 → 8\nIMDb: 5 → 8/) },
  async "a page about to be reloaded isn't pressed again"() { const r = await run({ clip: link, steps: [8], tmdb: api(), page: [{ saves: false }, { slow: 4000 }] }); assert.deepEqual(r.presses, ["open", "star8", "send", "open", "star8", "send"]); assert.equal(r.result, both) },
  async "the page itself refuses to send over a rating you weren't asked about"() {
    const script = new Function(src.slice(src.indexOf("function imdbScript("), src.indexOf("// null means the page isn't there yet")) + "; return imdbScript")()
    for (const [replaces, want] of [[null, false], [4, false], [5, true]]) {
      const w = new JSDOM('<div data-testid="rating-button__user-rating"><button>5/10</button></div><div class="ipc-rating-prompt"><button class="ipc-rating-prompt__rate-button"></button></div>', { url: "https://www.imdb.com/title/tt1/ratings/", runScripts: "outside-only" }).window; let sent = false
      w.document.querySelector(".ipc-rating-prompt__rate-button").onclick = () => { sent = true }; const s = JSON.parse(w.eval(script("tt1", "send", 8, replaces))); assert.equal(sent, want); assert.equal(s.pressed, want); assert.equal(s.shown, 5)
      const x = new JSDOM('<div data-testid="rating-button__user-rating"><button>5/10</button></div><div class="ipc-rating-prompt"><button class="ipc-rating-prompt__secondary-button"></button></div>', { url: "https://www.imdb.com/title/tt1/ratings/", runScripts: "outside-only" }).window; let removed = false
      x.document.querySelector(".ipc-rating-prompt__secondary-button").onclick = () => { removed = true }; assert.equal(JSON.parse(x.eval(script("tt1", "remove", null, replaces))).pressed, want); assert.equal(removed, want) }
  },
  async "unticked IMDb is never loaded; ticking it on either screen starts it"() {
    let r = await run({ keys: only(["TMDb"]), clip: link, steps: [8], tmdb: api() }); assert.equal(r.loads, 0)
    r = await run({ keys: only(["TMDb"]), clip: link, steps: [{ check() {} }, "IMDb", { check: (v, l) => { assert.equal(l.loads, 1); assert.equal(v[1].cells[0].subtitle, "Checking IMDb…") } }, 8], tmdb: api() }); assert.equal(r.result, both); assert.equal(r.loads, 1)
    r = await run({ keys: only(["TMDb"]), clip: "Bad", steps: ["IMDb", "Search", "The Matrix", 8], tmdb: api() }); assert.equal(r.result, both)
  },
  async "TMDb is asked for a fresh rating"() { const r = await run({ clip: link, steps: [8], tmdb: api() }); const q = r.http[0].q; assert.equal(q.append_to_response, "account_states,external_ids"); assert.equal(q.session_id, "S"); assert(Number(q.fresh) > 1e12) },
  async "shared from Callsheet or IMDb: goes back there after rating, closing, or Letterboxd"() {
    const film = { ...shared(link), tmdb: api() }
    let r = await run({ ...shared(tvLink), tmdb: api(), steps: [8] }); went(r, "8 saved to TMDb and IMDb", { to: "callsheet://open/tv/1396" }); assert.equal(r.banner.title, "Breaking Bad")
    for (const way of [{ close: true }, "Cancel"]) { r = await run({ ...film, steps: [way] }); assert.equal(r.opened, cs); assert.equal(r.posts.length, 0); assert.equal(r.banners.length, 0) }
    r = await run({ ...film, steps: [{ check() {} }, "‹", { type: "Bad" }, "Breaking Bad", 8] }); assert.equal(r.opened, cs); assert.equal(r.banner.title, "Breaking Bad")
    r = await run({ ...shared(tvLink + "/season/1/episode/2"), tmdb: api(), steps: [{ check() {} }, { close: true }] }); assert.equal(r.opened, "callsheet://open/tv/1396/season/1/episode/2")
    for (const l of ["https://www.imdb.com/title/tt0133093/?ref_=ext_shr_lnk", "The Matrix on IMDb https://m.imdb.com/title/tt0133093/", "https://www.imdb.com/de/title/tt0133093"]) { r = await run({ ...shared(l), tmdb: api(), steps: [8] }); went(r, "8 saved to TMDb and IMDb", { to: "https://www.imdb.com/title/tt0133093/" }); r = await run({ ...shared(l), tmdb: api(), steps: [8], reopens: 1, page: { noBox: true } }); assert.equal(r.finished.at(-1), "Back to IMDb") }
    // With Letterboxd ticked it goes there instead, and Letterboxd takes you back.
    const there = (r, rating) => { assert.equal(r.opens, 1); const u = new URL(r.opened); assert.equal(u.protocol, "letterboxd:"); assert.equal(u.searchParams.get("rating"), rating); if (rating) { assert.equal(u.searchParams.get("x-success"), cs); assert.equal(u.searchParams.get("x-cancel"), cs) } }
    r = await run({ ...film, keys: only(["Letterboxd"]), steps: [7] }); there(r, "3.5"); assert.equal(r.banners.length, 0); assert.equal(r.tables, 1)
    r = await run({ ...film, keys: only(["TMDb", "IMDb", "Letterboxd"]), steps: [8] }); there(r, "4"); assert.equal(r.banner.body, "8 saved to TMDb and IMDb"); assert.equal(r.tables, 1); assert.equal(r.onImdb.tt0133093, 8)
    r = await run({ ...film, keys: only(["TMDb", "Letterboxd"]), tmdb: rated(7), steps: ["Clear rating"], overwrite: true }); there(r, null); assert.match(r.opened, /search/)
    r = await run({ ...film, keys: only(["TMDb", "IMDb", "Letterboxd"]), steps: [8], reopens: 1, page: { noBox: true } }); assert.equal(r.opened, cs)
    r = await run({ ...film, keys: only(["TMDb", "IMDb", "Letterboxd"]), steps: [8], reopens: 1, page: { noBox: true }, letterboxd: "Open Letterboxd" }); there(r, "4")
    r = await run({ ...film, keys: only(["TMDb", "IMDb", "Letterboxd"]), steps: [8], tables: 2, page: [{ noBox: true }, { noBox: true }, {}], repairs: ["Show the page and retry"], watchFor: 5000 }); there(r, "4"); assert.equal(r.banner.body, "8 saved to TMDb and IMDb")
    r = await run({ ...shared(tvLink), keys: only(["TMDb", "Letterboxd"]), tmdb: api(), steps: [8] }); went(r, "8 saved to TMDb", { to: "callsheet://open/tv/1396" })
  },
  async "not shared from an app: stays put"() { for (const o of [{ clip: link }, { clip: "https://www.imdb.com/title/tt0133093/" }, shared("https://www.themoviedb.org/movie/603"), shared("tt0133093")]) { const r = await run({ ...o, steps: [8], tmdb: api() }); assert(!r.opened); assert.equal(r.finished.at(-1), "Done") } },
  async "IMDb signed out, sign in, retry"() { const r = await run({ clip: link, steps: [10], repairs: ["Sign in to IMDb and retry"], tmdb: api(), page: { account: "signed out" }, signInWorks: {} }); assert.match(r.views[0], /signin/); assert.equal(r.made, 1); assert.deepEqual(r.results, ["TMDb: ✓ saved\nIMDb: ✗ not saved", both]); assert.equal(r.posts.length, 1); assert(!r.finished.includes("IMDb didn't save it")); assert.deepEqual(r.urls, ["/title/tt0133093/ratings/", "/title/tt0133093/ratings/"]) },
  async "show page: confirmed only if the page shows the rating"() {
    const show = ["Show the page and retry"]
    let r = await run({ clip: link, steps: [10], repairs: show, tmdb: api(), page: { noBox: true }, byHand: 10, watchFor: 6000 }); assert.equal(r.presented, 1); assert.equal(r.result, both)
    r = await run({ clip: link, steps: [10], repairs: show, tmdb: api(), page: { noBox: true }, byHand: 10, watchFor: 6000, blink: true }); assert.equal(r.result, both, "gave up when the page took a moment to answer")
    r = await run({ clip: link, steps: [10], repairs: show, tmdb: api(), page: { noBox: true }, byHand: 10, watchFor: 5000, handRefused: 3000 }); assert.match(r.result, /IMDb: ✗ not saved/)
    r = await run({ clip: link, steps: [10], repairs: show, tmdb: api(), page: { noBox: true }, watchFor: 3000 }); assert.match(r.result, /IMDb: ✗ not saved/)
    r = await run({ clip: link, steps: [10], repairs: show, tmdb: api(), page: [{ paused: true }, { paused: true }, {}], watchFor: 15000 }); assert.equal(r.result, both); assert.equal(r.imdb.length, 1)
  },
  async "clearing: asks first, then removes it from both, and presses nothing else"() {
    let r = await run({ clip: link, steps: [{ check: v => { assert.equal(labels(v).at(-1), "Clear rating"); fits(v) }, after: 300 }, "Clear rating"], overwrite: true, tmdb: rated(7), page: { rated: 6 } })
    assert.deepEqual(r.questions, ["Clear your ratings?\nTMDb: 7 → none\nIMDb: 6 → none\nClear it\nKeep current"]); assert.equal(r.result, "TMDb: ✓ cleared (was 7)\nIMDb: ✓ cleared (was 6)")
    assert.deepEqual(r.http.filter(h => h.m !== "GET").map(h => [h.m, h.p, h.q.session_id, h.b]), [["DELETE", "/3/movie/603/rating", "S", undefined]]); assert.deepEqual(r.presses, ["open", "remove"]); assert.equal(r.loads, 1); assert(!("tt0133093" in r.onImdb))
    assert(r.screens.some(v => labels(v).includes("This can't be undone"))); assert.equal(labels(r.screens.at(-1))[1], "Clear rating"); assert.equal(labels(r.screens.at(-1))[0], "[poster]|The Matrix")
    r = await run({ clip: tvLink, steps: [{ check() {}, after: 300 }, "Clear rating"], overwrite: true, tmdb: api(), page: { rated: 6 } }); assert.equal(r.questions[0], "Clear your rating of 6?\nIMDb: 6 → none\nClear it\nKeep current"); assert.equal(r.result, "TMDb: ✓ no rating to clear\nIMDb: ✓ cleared (was 6)"); assert.equal(r.http.filter(h => h.m !== "GET").length, 0)
    r = await run({ clip: link, steps: ["Clear rating"], overwrite: true, tmdb: rated(7) }); assert.equal(r.result, "TMDb: ✓ cleared (was 7)\nIMDb: ✓ no rating to clear"); assert.deepEqual(r.presses.filter(p => p !== "open"), [])
  },
  async "clearing: keeping it, or closing the list, changes nothing"() {
    let r = await run({ clip: link, steps: ["Clear rating"], overwrite: false, tmdb: rated(7), page: { rated: 6 } }); assert.equal(r.result, "TMDb: kept 7\nIMDb: kept 6"); assert.equal(r.http.filter(h => h.m !== "GET").length, 0); assert.equal(r.imdb.length, 0); assert.equal(r.onImdb.tt0133093, 6)
    r = await run({ ...shared(link), steps: ["Clear rating"], overwrite: "close", tmdb: rated(7), page: { rated: 6 } }); assert.equal(r.http.filter(h => h.m !== "GET").length, 0); assert.equal(r.imdb.length, 0); assert.equal(r.opened, "callsheet://open/movie/603")
    r = await run({ clip: link, steps: ["Clear rating"], overwrite: false, tmdb: rated(7), page: { account: "signed out" } }); assert.equal(r.result, "TMDb: kept 7\nIMDb: not changed"); assert(!r.finished.some(l => /retry/.test(l)))
  },
  async "clearing is only offered for a ticked service that has a rating"() {
    const gone = v => assert(!labels(v).includes("Clear rating")), there = v => assert(labels(v).includes("Clear rating"))
    await run({ clip: link, tmdb: api(), steps: [{ check: gone, after: 300 }] })
    await run({ clip: link, tmdb: rated(7), steps: [{ check: there }, "TMDb", { check: gone, after: 300 }, "TMDb", { check: there }] })
    const r = await run({ clip: link, tmdb: api(), page: { rated: 5 }, steps: [{ check: gone }, { check: there, after: 300 }] }); steady(r)
    const t = await run({ keys: only(["TMDb"]), clip: link, steps: ["Clear rating"], overwrite: true, tmdb: rated(7) }); assert.equal(t.result, "TMDb: ✓ cleared (was 7)"); assert.equal(t.loads, 0)
  },
  async "clearing goes wrong: says so in the right words, and can be retried"() {
    let r = await run({ clip: link, steps: ["Clear rating"], overwrite: true, repairs: ["Sign in to IMDb and retry"], tmdb: rated(7), page: { account: "signed out" }, signInWorks: { rated: 4 } })
    assert.deepEqual(r.results, ["TMDb: ✓ cleared (was 7)\nIMDb: ✗ not cleared", "TMDb: ✓ cleared (was 7)\nIMDb: ✓ cleared (was 4)"]); assert.match(r.questions[1], /rating of 4/); assert.equal(r.http.filter(h => h.m === "DELETE").length, 1)
    r = await run({ clip: link, steps: ["Clear rating"], overwrite: true, tmdb: rated(7), page: { rated: 6, refuses: true } }); assert.equal(r.result, "TMDb: ✓ cleared (was 7)\nIMDb: ✗ not cleared"); assert(r.finished.includes("IMDb didn't clear it")); assert.equal(r.onImdb.tt0133093, 6)
    r = await run({ clip: link, steps: ["Clear rating"], overwrite: true, repairs: ["Show the page and retry"], tmdb: rated(7), page: { rated: 6, noBox: true }, byHand: null, handAfter: 20000, watchFor: 24000 }); assert.equal(r.result, "TMDb: ✓ cleared (was 7)\nIMDb: ✓ cleared (was 6)")
    r = await run({ clip: link, steps: ["Clear rating"], overwrite: true, repairs: ["Show the page and retry"], tmdb: rated(7), page: { rated: 6, noBox: true }, watchFor: 2000 }); assert.equal(r.result, "TMDb: ✓ cleared (was 7)\nIMDb: ✗ not cleared")
    r = await run({ clip: link, steps: ["Clear rating"], overwrite: true, tmdb: rated(7), page: [{ rated: 6, noBox: true }, {}] }); assert.match(r.result, /IMDb: ✓ cleared \(was 6\)/); assert.equal(r.loads, 2)
  },
  async "clearing with Letterboxd ticked finds the film, and never starts a new entry"() {
    const keys = only(["TMDb", "Letterboxd"])
    let r = await run({ keys, clip: link, steps: ["Clear rating"], overwrite: true, letterboxd: "Find it in Letterboxd", tmdb: rated(7) }); assert.equal(r.opened, "letterboxd://x-callback-url/search?query=The%20Matrix&type=film"); assert.equal(r.result, "TMDb: ✓ cleared (was 7)\nLetterboxd: change it in the app")
    r = await run({ keys, clip: tvLink, steps: ["Clear rating"], overwrite: true, tmdb: api({ "/tv/1396": (m, p) => p.endsWith("rating") ? [200, { status_code: 13 }] : [200, { ...T, account_states: { rated: { value: 9 } } }] }) }); assert.equal(r.result, "TMDb: ✓ cleared (was 9)\nLetterboxd: skipped, movies only"); assert(!r.finished.some(l => /Find it|Open/.test(l)))
  },
  async "an expired TMDb session keeps the token, also when clearing; an empty reply is fine"() {
    const reply = (status, json) => api({ "/movie/603": (m, p) => p.endsWith("rating") ? [status, json] : [200, { ...M, imdb_id: "tt0133093", account_states: { rated: { value: 7 } } }] }), keys = only(["TMDb"])
    let r = await run({ keys, clip: link, steps: ["Clear rating"], overwrite: true, tmdb: reply(401, { success: false, status_code: 3, status_message: "Session denied" }) }); assert.match(r.result, /^TMDb: ✗ Session denied\. Run the script again to reconnect\.$/); assert(r.keys.has("ratemovie.tmdb.token")); assert(!r.keys.has("ratemovie.tmdb.session"))
    r = await run({ keys, clip: link, steps: ["Clear rating"], overwrite: true, tmdb: reply(200, null) }); assert.equal(r.result, "TMDb: ✓ cleared (was 7)")
  },
  async "not called saved until IMDb has answered, even if you close the list"() {
    for (const page of [{ answers: 1500 }, { answers: 1500, noTimings: true }]) { const r = await run({ ...shared(link), steps: [8], tmdb: api(), page }); went(r, "8 saved to TMDb and IMDb"); assert.equal(r.onImdb.tt0133093, 8); assert.equal(r.loads, 1) }
    const r = await run({ clip: link, steps: [8], tmdb: api(), page: { refuses: true } }); assert.equal(r.result, "TMDb: ✓ saved\nIMDb: ✗ not saved"); assert(r.finished.some(l => /didn't keep the change/.test(l))); assert.equal(r.loads, 2); assert(r.finishedAt - r.ratedAt < 18000, "took " + (r.finishedAt - r.ratedAt))
    const s = await run({ clip: link, steps: [8], overwrite: true, tmdb: rated(5), page: { rated: 5, refuses: true, rollback: 180 } }); assert.equal(s.result, "TMDb: ✓ saved (was 5)\nIMDb: ✗ not saved", "believed before IMDb's page took it back")
    const t = await run({ clip: link, steps: [8], tmdb: api(), page: [{ refuses: true }, {}] }); assert.equal(t.result, both); assert.equal(t.onImdb.tt0133093, 8)
    const late = await run({ clip: link, steps: [8], tmdb: api(), page: [{ silent: true }, {}] }); assert.equal(late.result, both); assert.deepEqual(late.presses.filter(p => p === "send"), ["send"])
    const full = await run({ clip: link, steps: [{ check() {}, after: 200 }, 8], tmdb: api(), page: { requests: 250 }, speed: 10 }); assert.equal(full.result, both); assert(full.finishedAt - full.imdb[0].at < 1600, "waited " + (full.finishedAt - full.imdb[0].at))
  },
  async "posters appear as soon as they load, whatever you have tapped, and a slow one holds up nothing"() {
    const at = poster => ({ tmdb: rated(7), poster: async () => poster }), shows = v => assert.equal(v[0].cells[1].title, "[poster]")
    await run({ ...at(10), keys: only(["TMDb"]), clip: link, steps: [{ check: v => assert.equal(v[0].cells[1].title, "🎬"), after: 4 }, { check: shows, after: 14 }] })
    await run({ ...at(10), clip: link, page: { slow: 1e7 }, steps: [{ check: shows, after: 20 }] }) // IMDb hasn't answered
    await run({ ...at(10), clip: "Bad", steps: ["Search", { tap: "The Matrix", fast: true }, { check: shows, after: 20 }] })
    const two = api({ "/search/multi": () => [200, { results: [{ ...M, media_type: "movie" }, { ...M, id: 604, title: "Reloaded", original_title: "Reloaded", poster_path: "/slow.jpg", media_type: "movie" }] }] })
    const r = await run({ clip: "Matrix", tmdb: two, poster: async u => /slow/.test(u) ? 120 : 2, steps: ["Search", { check: v => assert.deepEqual(labels(v).slice(-2), ["[poster]|The Matrix", "🎬|Reloaded"]), after: 50 }, { check: v => assert.equal(labels(v).at(-1), "[poster]|Reloaded"), after: 110 }] }); assert.equal(r.images, 2)
    const five = api({ "/search/multi": () => [200, { results: [1, 2, 3, 4, 5].map(n => ({ ...M, id: 800 + n, title: "Film " + n, original_title: "Film " + n, poster_path: `/p${n}.jpg`, media_type: "movie" })) }] }) // one is stuck
    await run({ clip: "Film", keys: only(["TMDb"]), tmdb: five, poster: async u => /p3/.test(u) ? 1e6 : /p[45]/.test(u) ? 60 : 2, steps: ["Search", { check: v => assert.equal(labels(v).filter(l => /^\[poster\]/.test(l)).length, 2), after: 45 }, { check: v => assert.equal(labels(v).filter(l => /^\[poster\]/.test(l)).length, 4, "held up by the stuck one"), after: 60 }] })
  },
  async "a stalled TMDb is given up after seconds, and a tapped title says it is opening"() {
    let calls = 0, stuck = true
    const tmdb = async (m, p, q) => { if (p === "/tv/1396" && stuck) { calls++; return new Promise(() => {}) } return api()(m, p, q) }
    const r = await run({ clip: "Bad", tmdb, steps: ["Search", { tap: "Breaking Bad", fast: true }, { check: v => assert.equal(v.at(-2).cells[1].subtitle, "Opening…"), after: 30 }, { check: v => { has(v, /timed out/); assert.match(v.at(-2).cells[1].subtitle, /^TV show · 2008/); stuck = false }, after: 1500 }, "Breaking Bad", 6] }); assert.equal(calls, 3); assert.equal(r.result, both)
  },
  async "TMDb is asked again after a hiccup, but not after a clear no"() {
    for (const [status, tries, works] of [[503, 2, true], [429, 2, true], [404, 1, false]]) { let n = 0
      const r = await run({ keys: only(["TMDb"]), clip: link, steps: [8], tmdb: api({ "/movie/603/rating": () => ++n === 1 ? [status, { success: false, status_message: "hiccup" }] : [201, { success: true }] }) }); assert.equal(n, tries, status); assert.equal(r.result, works ? "TMDb: ✓ saved" : "TMDb: ✗ hiccup") }
  },
  async "half ratings on TMDb count as ratings, down to 0.5"() { for (const half of [0.5, 7.5]) { const r = await run({ keys: only(["TMDb"]), clip: link, steps: [{ check: v => assert.equal(v[1].cells[0].title, `You rated this ${half} on TMDb`) }, 8], overwrite: false, tmdb: rated(half) }); assert.equal(r.result, "TMDb: kept " + half); assert.equal(r.posts.length, 0) } },
  async "IMDb in another language works too"() { const r = await run({ clip: link, steps: [8], tmdb: api(), page: { lang: "de" } }); assert.equal(r.result, both); assert.deepEqual(r.presses, ["open", "star8", "send"]) },
  async "switching twice while the old title's page is slow to stop"() {
    // the page shown first stops answering, so it takes seconds to let go of it
    const three = api({ "/search/multi": () => [200, { results: [{ ...M, media_type: "movie" }, { ...T, media_type: "tv" }] }] })
    for (const gap of [0, 10, 40]) { const r = await run({ clip: "Bad", tmdb: three, page: [{ sleepsAfter: 5000 }, {}], steps: ["Search", { check() {}, after: 300 }, { tap: "Breaking Bad", fast: true }, { check() {}, after: gap }, "‹", "The Matrix", { check() {}, after: 10 }, 6] }); assert.deepEqual(sent(r), [["tt0133093", 6]], String(gap)); assert.equal(r.result, both, String(gap)) }
  },
  async "first run: wrong token refused, and a slow or failing approval page is still shown"() {
    const bad = await run({ keys: {}, clip: link, answers: [{ text: "0123456789abcdef0123456789abcdef" }], reopens: -1, tmdb: api() }); assert(!bad.keys.has("ratemovie.tmdb.token")); assert.equal(bad.http.length, 0); assert.match(bad.last.message, /not the shorter API Key/)
    for (const how of [{ approvalHangs: true }, { approvalFails: true }]) { const r = await run({ ...how, keys: { "ratemovie.services": '["TMDb"]' }, clip: link, steps: [10], answers: [{ text: JWT }, 0], tmdb: api() }); assert.equal(r.keys.get("ratemovie.tmdb.session"), "SID"); assert.equal(r.presented, 1) }
    const offline = await run({ clip: link, steps: [8], repairs: ["Sign in to IMDb and retry"], tmdb: api(), page: { account: "signed out" }, signInFails: true }); assert.equal(offline.result, "TMDb: ✓ saved\nIMDb: ✗ not saved")
  },
  async "TMDb's credit is on the first screen"() { await run({ clip: "", steps: [{ check: v => assert.equal(v.at(-1).cells[0].title, CREDIT) }], tmdb: api() }); assert(src.slice(0, 900).includes("not endorsed or certified")) },
  async "no IMDb id; TMDb failure still rates IMDb"() {
    let r = await run({ clip: "Matrix", steps: ["Search", "The Matrix", 10], tmdb: api({ "/movie/603": (m, p) => p.endsWith("rating") ? [201, { success: true }] : [200, { ...M, imdb_id: null }] }) }); assert.match(r.result, /no IMDb link/); assert.equal(r.loads, 0)
    r = await run({ clip: link, steps: [10], tmdb: api({ "/movie/603/rating": () => [500, { status_message: "oops" }] }) }); assert.match(r.result, /TMDb: ✗ oops\nIMDb: ✓/)
    r = await run({ clip: link, steps: [10], tmdb: api({ "/movie/603/rating": () => [401, { success: false, status_code: 3, status_message: "denied" }] }) }); assert.match(r.result, /TMDb: ✗ denied\. Run.*again to reconnect\.\nIMDb: ✓/); assert(!r.keys.has("ratemovie.tmdb.session")); assert(r.keys.has("ratemovie.tmdb.token"))
  },
  async "first run setup"() { const r = await run({ keys: {}, clip: link, steps: [10], answers: [{ text: ` ${JWT.slice(0, 20)}\n${JWT.slice(20)} ` }, 0], repairs: ["Sign in to IMDb"], tmdb: api() }); assert.equal(r.keys.get("ratemovie.tmdb.session"), "SID"); assert.equal(r.http[0].h.Authorization, "Bearer " + JWT); assert.equal(r.views[0], "https://www.themoviedb.org/authenticate/RT"); assert.match(r.views[1], /signin/); assert.equal(r.presented, 2); assert.match(r.result, /TMDb: ✓ saved\nIMDb: ✓ saved/) },
  async "unapproved session keeps the token"() { const r = await run({ keys: { "ratemovie.tmdb.token": "T" }, answers: [0], reopens: -1, tmdb: api({ "/authentication/session/new": () => [401, { success: false, status_code: 17, status_message: "Session denied." }] }) }); assert(r.keys.has("ratemovie.tmdb.token")); assert(!r.keys.has("ratemovie.tmdb.session")) },
  async "expired TMDb sign-in: shown in the list, cleared on close"() { for (const clip of ["x", link]) { const r = await run({ clip, steps: [...(clip === "x" ? ["Search"] : []), { check: v => has(v, /sign-in failed/) }, { close: true }], tmdb: () => [401, { success: false, status_message: "Invalid" }] }); assert(!r.keys.has("ratemovie.tmdb.token")); assert.match(r.last.title, /sign-in failed/); assert(!r.last.overList) } },
}
;(async () => { let f = 0; for (const [n, t] of Object.entries(tests).filter(([n]) => !process.argv[2] || new RegExp(process.argv[2]).test(n))) try { await t(); console.log("ok  ", n) } catch (e) { f++; console.log("FAIL", n, "\n     ", e.message.split("\n").slice(0, 12).join("\n      ")); if (process.env.BAIL) break } console.log(f ? f + " failed" : "all passed"); process.exit(f ? 1 : 0) })()
