// Deliberate breakages: each one makes one small fault in a copy of RateMovie.js, then
// runs the tests on that copy. The tests should notice every one of them.
//   node breakage.js                   all of them
//   node breakage.js "sound|stars"     only those whose names match
// JOBS sets how many run at once (default: one per CPU core, at most 4).
// SCRIPT tests another copy of the script (default: ../RateMovie.js).
const fs = require("fs"), os = require("os"), path = require("path"), { spawn } = require("child_process")

// [name, text in the script, what it becomes]
const BREAKAGES = [
  // 1.2.0: one-tap finish, banners and sounds, star colours, spacing
  ["empty banner says saved", "services.length > 0 && services.every", "services.every"],
  ["banner without words", " || \"Something went wrong\"", ""],
  ["sounds swapped", "failed() ? SOUND_FAILED : SOUND_SAVED", "failed() ? SOUND_SAVED : SOUND_FAILED"],
  ["other success sound", "SOUND_SAVED = \"event\"", "SOUND_SAVED = \"default\""],
  ["other fail sound", "SOUND_FAILED = \"piano_error\"", "SOUND_FAILED = \"failure\""],
  ["banner too early", "        n.setTriggerDate(new Date(Date.now() + 2000))\n", ""],
  ["banner can't take you back", "        n.openURL = from.url\n", ""],
  ["banners pile up", "      n.identifier = \"ratemovie\" // so each one replaces the last\n", ""],
  ["pings though nothing changed", "    if (!failed() && !services.some(s => lines[s].startsWith(\"✓\"))) return true // nothing changed\n", ""],
  ["first sign-in sounds like failure", "    if (job.trouble && !getKey(KEY_IMDB_SETUP)) return true // you only have to sign in first\n", ""],
  ["leaves before the banner", "else if (await announce(!!from))", "else if (announce(!!from), true)"],
  ["banner failure ignored", "      console.error(e)\n      return false\n", "      console.error(e)\n      return true\n"],
  ["banner can hang it", "await withTimeout(n.schedule(), 10000, \"The banner\")", "await n.schedule()"],
  ["closes though tmdb asks", "!differs(\"TMDb\", tmdbRatingOf(item.details)) && ", ""],
  ["closes though imdb asks", " && !differs(\"IMDb\", imdbNow && imdbNow.rating)", ""],
  ["closes though imdb is out", "canSend && !imdbIsOut() &&", "canSend &&"],
  ["closes with nothing to send", "!!from && canSend &&", "!!from &&"],
  ["closes with nowhere to go", "return !!from && canSend", "return canSend"],
  ["never closes", "const closes = canClose(n)", "const closes = false"],
  ["answer never closes", "const closes = !!from && !imdbIsOut()", "const closes = false"],
  ["answer closes before trouble", "const closes = !!from && !imdbIsOut()", "const closes = !!from"],
  ["draws on a closed list", "    if (!open) return\n", ""],
  ["rating tap goes on drawing", "    if (closes) open = false\n    view", "    view"],
  ["answer tap goes on drawing", "        if (closes) open = false\n        question", "        question"],
  ["question while closing is lost", "    } else if (job.question && !job.question.seen) {\n      continue // it came up while the list was closing\n", ""],
  ["never comes back when slow", "const limit = job.quick ? PATIENCE_MS : 120000", "const limit = 120000"],
  ["comes back though you closed it", "const limit = job.quick ? PATIENCE_MS : 120000", "const limit = PATIENCE_MS"],
  ["late tap is lost", "    if (!next && !(job && job.quick)) await sleep(300)\n", ""],
  ["fails without a sound", "if (failed()) announce()", "if (failed()) {}"],
  ["fails in silence", "    if (failed()) announce()\n    else if (await", "    if (await"],
  ["open list is silent", "        if (open) announce()\n", ""],
  ["announced twice", "if (open) announce()", "announce()"],
  ["retry never takes you back", "if (!from) continue // there", "continue // there"],
  ["retry hides the list", "      if (!from) continue // there is no app to go back to, so show how it goes\n", ""],
  ["retry isn't quick", "      job.quick = true\n", ""],
  ["letterboxd is skipped", "      if (job.quick && toLetterboxd()) next = \"letterboxd\"\n", ""],
  ["letterboxd though you closed it", "if (job.quick && toLetterboxd())", "if (toLetterboxd())"],
  ["unanswered says waiting", "        for (const s of services) if (job.lines[s] === \"waiting…\") say(s, \"not changed\")\n", ""],
  ["unanswered says saving", "if (agreed === null) return say(\"IMDb\", \"not changed\")", "if (agreed === null) return"],
  ["error leaves saving up", "        for (const s of Object.keys(job.lines)) if (job.lines[s].endsWith(\"…\")) job.lines[s] = badLine()\n", ""],
  ["unexpected error unnoticed", "!!job.problem || ", ""],
  ["ended counts as seen", "        job.done = true\n", "        job.done = job.seen = true\n"],
  ["question never counts as seen", "    if (question) question.seen = true\n", ""],
  ["stars all alike", "color: STARS[n - 1]", "color: STARS[9]"],
  ["stars upside down", "color: STARS[n - 1]", "color: STARS[10 - n]"],
  ["saving stars differ", "color: STARS[rating - 1]", "color: STARS[0]"],
  ["light and dark swapped", "Color.dynamic(new Color(light), new Color(dark))", "Color.dynamic(new Color(dark), new Color(light))"],
  ["bars as in 1.1.2", "const BARS = 160", "const BARS = 234"],
  ["bars too small", "const BARS = 160", "const BARS = 120"],

  // clearing
  ["copilot's button guess", "pressed = press(box && box.querySelector(\".ipc-rating-prompt__secondary-button\"));", "pressed = press(box && all(\"button\").filter(function (b) { return /clear|remove/i.test(b.textContent); })[0]);"],
  ["remove without checking", "action === \"remove\" && shown !== null && shown === ${replaces}", "action === \"remove\""],
  ["clears unasked", "if (Object.keys(old).length) {\n      agreed", "if (Object.keys(old).length && rating !== null) {\n      agreed"],
  ["closing means yes", "      if (agreed === null) {\n        for", "      if (agreed === null) agreed = true\n      if (agreed === null) {\n        for"],
  ["keep still retries", "if (read.why && rating === null && !agreed) say(\"IMDb\", \"not changed\")\n      else if", "if"],
  ["clear offered unticked", "(chosen.includes(\"TMDb\") && onTmdb) || (chosen.includes(\"IMDb\") && onImdb)", "onTmdb || onImdb"],
  ["clear row not reserved", "- TICKS - CLEAR) / 10", "- TICKS) / 10"],
  ["clear logs in letterboxd", "  if (rating === null) {\n    Safari.open(`letterboxd://x-callback-url/search?query=${name}&type=film`)\n    return\n  }\n", ""],
  ["wrong word when clearing fails", "job.rating === null ? \"✗ not cleared\" : \"✗ not saved\"", "\"✗ not saved\""],
  ["wrong header when clearing fails", "clearing ? \"IMDb didn't clear it\" : \"IMDb didn't save it\"", "\"IMDb didn't save it\""],
  ["delete error not read", "parseReply(await req.loadString())", "(await req.loadString(), {})"],
  ["empty reply fails", "  try {\n    return JSON.parse(text) || {}\n  } catch (e) {\n    return {}\n  }", "  return JSON.parse(text)"],
  // saved only once IMDb has answered
  ["saved too early", "if (right && kept) return", "if (right) return"],
  ["any answer counts", " && r.startTime > ${pressedAt} - 5", ""],
  ["request list full", "      performance.setResourceTimingBufferSize(2000);\n", ""],
  ["no fallback without timings", " || rightLooks >= IMDB_UNSURE", ""],
  ["answer believed at once", "answeredLooks >= IMDB_SURE", "answeredLooks"],
  ["by hand not held", "    if (looks === IMDB_UNSURE) return true", "    if (state) return true"],
  ["by hand not noticed", "    if (await keptOnImdb(id, rating)) return { ok: true, changed: true } // done by hand\n", ""],
  ["stars by label only", "pressed = press(box && (box.querySelector('button[aria-label=\"Rate ${rating}\"]') ||\n        box.querySelectorAll(\".ipc-starbar__rating__button\")[${rating} - 1]));", "pressed = press(box && box.querySelector('button[aria-label=\"Rate ${rating}\"]'));"],
  ["stars off by one", "[${rating} - 1]", "[${rating}]"],
  ["refusal waited out", "        if (answeredLooks && !right && !state.loading) until = Math.min(until, Date.now() + 1500)\n", ""],
  ["kept first time called already", "  return again.ok && result === NOT_KEPT ? { ok: true, changed: true } : again", "  return again"],
  // switching
  ["old title reopens", "  if (!reading || reading.id !== id) return MOVED_ON\n", ""],
  ["reload race", "    if (imdb !== mine) return // another title was opened meanwhile\n", ""],
  ["stale imdb answer", "if (picked !== item || a === MOVED_ON) return", ""],
  ["stale prepare", "if (mine === latest) startImdb(imdbIdOf(t.details))", "startImdb(imdbIdOf(t.details))"],
  ["stale pick", "    if (mine !== latest) return\n    opening = null\n    item = t", "    opening = null\n    item = t"],
  ["details twice", "t.loading = t.loading || fetchDetails(t.type, t.id)", "t.loading = fetchDetails(t.type, t.id)"],
  // network
  ["no timeout", "    req.timeoutInterval = TMDB_TIMEOUT_S\n", ""],
  ["retries a clear no", "if (clear || attempt === TMDB_TRIES) throw e", "if (attempt === TMDB_TRIES) throw e"],
  ["never retries", "if (clear || attempt === TMDB_TRIES) throw e", "throw e"],
  ["no opening sign", "t === opening ? \"Opening…\" : ", ""],
  ["opening sign stuck", "      opening = null\n      note = explain(e)", "      note = explain(e)"],
  ["half ratings ignored", "Number(details.account_states?.rated?.value) || null", "(details.account_states?.rated?.value >= 1 ? details.account_states.rated.value : null)"],
  // posters
  ["poster not drawn", "      if (fresh) draw()\n", ""],
  ["slow poster holds up", "      await Promise.race([all, sleep(600)])\n", "      await all\n"],
  ["only two rounds of posters", "    while (loading) {\n      await Promise.race([all, sleep(600)])", "    for (const wait of [Promise.race([all, sleep(600)]), all]) {\n      await wait"],
  ["other posters redraw", "if (view === \"home\" || t === item) fresh = true", "fresh = true"],
  ["own poster not drawn", "if (view === \"home\" || t === item) fresh = true", "if (view === \"home\") fresh = true"],
  ["redraws for nothing", "      if (fresh) draw()\n", "      draw()\n"],
  // first run
  ["wrong token kept", "    if (!/^eyJ", "    if (false && !/^eyJ"],
  ["approval page must load", "await withTimeout(view.loadURL(url), 8000, \"The page\").catch(e => console.log(e.message))", "await view.loadURL(url)"],
  ["credit missing", "    rows.push(textRow(50, \"This product uses", "    if (0) rows.push(textRow(50, \"This product uses"],
  // kept from before
  ["jump on search", "if (exact && found.length === 1) pick(found[0])", "if (found.length === 1) pick(found[0])"],
  ["no jump", "if (exact && found.length === 1) pick(found[0])", "if (false) pick(found[0])"],
  ["no early imdb link", "if (imdbId) startImdb(imdbId[0])", ""],
  ["no top preload", "if (found.length) prepare(found[0], mine).catch(() => { /* pick will try again */ })", ""],
  ["no reopen for question", "      if (job.reopen) job.reopen()\n", ""],
  ["unanswered = yes", "job.question.answer(null)", "job.question.answer(true)"],
  ["rows jump", "TICKS = 44, CLEAR = 44", "TICKS = imdbNow ? 50 : 44, CLEAR = 44"],
  ["not bold", "font: onTmdb || onImdb ? Font.boldSystemFont(17) : Font.systemFont(17)", "font: Font.systemFont(17)"],
  ["cancel doesn't close", "if (c.closes) cell.dismissOnTap = true", ""],
  ["overwrite unasked tmdb", "      if (agreed) sending.push(sendToTmdb())", "      sending.push(sendToTmdb())"],
  ["overwrite unasked imdb", "else if (old.IMDb && !agreed) say", "else if (false) say"],
  ["same rating resent", "if (onTmdb === rating) say(\"TMDb\", sameLine())\n      else if (onTmdb) {", "if (onTmdb) {"],
  ["no awake in late question", "      keepImdbAwake()\n      const agreed", "      const agreed"],
  ["no awake", "  keepImdbAwake()\n  return answer", "  return answer"],
  ["leave talking", "  await letImdbSleep()\n  if (last) await last.result", "  if (last) await last.result"],
  ["tick doesn't load", "if (service === \"IMDb\" && view === \"ratings\") checkImdb()", ""],
  ["double tap", "    if (job) return // a second tap on the way out\n", ""],
  ["imdb not back", "return onImdb ? {", "return false ? {"],
  ["no poster while saving", "        posterCell(item, 18),\n        { text: item.title, small: `${labelOf(item)} · ${item.year}`, width: 82", "        { text: item.title, small: `${labelOf(item)} · ${item.year}`, width: 82"],
  ["sign-in keeps old page", "  imdb.id = null // so the title's page is opened again afterwards\n", ""],
  ["fatal ignored", "    if (fatal) throw fatal\n", ""],
  ["stale cache", "fresh: Date.now(),", "fresh: 1,"],
  ["keeps trouble", "{ done: false, seen: false, trouble: null, problem: null }", "{ done: false }"],
  // 1.1.2
  ["always waits 3 s", "imdb.sawLoading ? IMDB_SURE : IMDB_UNSURE", "IMDB_UNSURE"],
  ["always sure", "imdb.sawLoading ? IMDB_SURE : IMDB_UNSURE", "IMDB_SURE"],
  ["believed at first sight", "const IMDB_SURE = 4", "const IMDB_SURE = 1"],
  ["looks not in a row", "page.doneLooks = state && !state.loading ? page.doneLooks + 1 : 0", "if (state && !state.loading) page.doneLooks++"],

  ["no page counts as loading", "state && state.found && state.loading) page", "state && state.loading) page"],
  ["imdb error ends the run", ".catch(e => ({ why: e.message, account: \"unclear\" }))", ""],
  ["one silence means no", "if (state && (!state.found || state.loading || state.shown !== rating)) return false", "if (!state || !state.found || state.loading || state.shown !== rating) return false"],
  ["links decide", "var signedOut = flag ? !signedIn : !signedIn &&", "var signedOut = all('a[href*=\"/registration/signin\"]').length > 0 &&"],
  ["data not used", "var flag = data && data.textContent.match", "var flag = false && data.textContent.match"],
  ["signed out while arriving", " && document.readyState !== \"loading\"", ""],
  ["settled page reloaded", "else if (imdb.doneLooks || Date.now()", "else if (Date.now()"],
  ["sends before settled", "if (step === \"send\" && !settled() || step === \"sent\")", "if (step === \"sent\")"],
  ["no warm-up", "    else if (usesImdb()) warmUpImdb()\n", ""],
  ["warm-up unasked", "else if (usesImdb()) warmUpImdb()", "else warmUpImdb()"],
  ["warms up again", "if (!imdbView) await", "await"],
  ["warm-up failure stops it", "  try {\n    if (!imdbView) await imdbPage().loadHTML('<link rel=\"preconnect\" href=\"https://www.imdb.com\">')\n  } catch (e) { /* the title's page still loads, only no sooner */ }", "  if (!imdbView) await imdbPage().loadHTML('<link rel=\"preconnect\" href=\"https://www.imdb.com\">')"],
  ["cancel squeezed", "text: \"Cancel\", width: 30", "text: \"Cancel\", width: 24"],
  ["hint though unticked", "!tmdb && chosen.includes(\"TMDb\") ? \"TMDb\"", "!tmdb ? \"TMDb\""],
  ["hint before imdb answered", "!imdb && imdbNow ? \"IMDb\"", "!imdb ? \"IMDb\""],
  ["hint with half a point", "missing && Number.isInteger(tmdb || imdb)", "missing"],
  ["amber pale on white", "Color.dynamic(new Color(\"#B25000\")", "Color.dynamic(new Color(\"#FF9F0A\")"],
  ["imdb checked though unticked", "const usesImdb = () => chosen.includes(\"IMDb\") && ", "const usesImdb = () => "],
  ["imdb checked though not set up", "chosen.includes(\"IMDb\") && !!getKey(KEY_IMDB_SETUP)", "chosen.includes(\"IMDb\")"],
  ["saving title row tall", "      listRow(TITLE, [\n        posterCell(item, 18),\n        { text: item.title, small: `${labelOf(item)} · ${item.year}`, width: 82", "      listRow(170, [\n        posterCell(item, 18),\n        { text: item.title, small: `${labelOf(item)} · ${item.year}`, width: 82"],
  ["stuck on checking", "if (read) say(\"IMDb\", read.rating === rating ? sameLine() : \"waiting…\")\n", ""],
]

const SCRIPT = process.env.SCRIPT || path.join(__dirname, "..", "RateMovie.js")
if (!fs.existsSync(SCRIPT)) { console.error(`Can't find ${SCRIPT}. Put this test folder next to RateMovie.js, or set SCRIPT to the script's path.`); process.exit(2) }
const src = fs.readFileSync(SCRIPT, "utf8")
const RUN = path.join(__dirname, "run.js")
const JOBS = Math.max(1, Number(process.env.JOBS) || Math.min(4, os.cpus().length))
const LIMIT_MS = 300000 // a run that takes longer has hung, which counts as caught
const filter = process.argv[2] ? new RegExp(process.argv[2]) : null
const chosen = BREAKAGES.map((b, i) => [i, ...b]).filter(([, name]) => !filter || filter.test(name))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ratemovie-breakage-"))
const running = new Set()

// Runs the tests on one copy of the script, stopping at the first failure.
function runTests(file) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [RUN], { env: { ...process.env, SCRIPT: file, BAIL: "1" } })
    running.add(child)
    let out = ""
    child.stdout.on("data", d => { out += d })
    child.stderr.resume()
    const timer = setTimeout(() => { child.kill(); resolve({ hung: true, out }) }, LIMIT_MS)
    child.on("close", () => { clearTimeout(timer); running.delete(child); resolve({ hung: false, out }) })
  })
}

async function judge([i, name, find, replace]) {
  const times = src.split(find).length - 1
  if (times !== 1) return `NO LONGER FITS: found ${times} times in the script`
  const file = path.join(dir, `${i}-${name.replace(/[^a-z0-9]+/gi, "_")}.js`)
  fs.writeFileSync(file, src.replace(find, () => replace))
  const { hung, out } = await runTests(file)
  if (hung) return "caught (hung)"
  const failed = out.split("\n").find(line => line.startsWith("FAIL "))
  if (failed) return "caught: " + failed.slice(5).trim().slice(0, 70)
  return out.includes("all passed") ? "MISSED" : "caught (crashed)"
}

function cleanUp() {
  for (const child of running) child.kill()
  fs.rmSync(dir, { recursive: true, force: true })
}
process.on("SIGINT", () => { cleanUp(); process.exit(130) })

;(async () => {
  console.log(`${BREAKAGES.length} breakages, running ${chosen.length}, ${JOBS} at a time`)
  console.log("First, the tests on the unbroken script…")
  const base = await runTests(SCRIPT)
  if (base.hung || !base.out.includes("all passed")) {
    console.log("The tests fail on the unbroken script, so the breakages can't be judged. Run npm test to see why.")
    cleanUp()
    process.exit(1)
  }
  const results = []
  let next = 0
  const worker = async () => {
    while (next < chosen.length) {
      const breakage = chosen[next++]
      const verdict = await judge(breakage)
      results.push([breakage[1], verdict])
      console.log(breakage[1].padEnd(36) + verdict)
    }
  }
  await Promise.all(Array.from({ length: Math.min(JOBS, chosen.length) }, worker))
  cleanUp()
  const missed = results.filter(([, verdict]) => !verdict.startsWith("caught"))
  console.log(missed.length ? `${missed.length} not caught: ${missed.map(([name]) => name).join(", ")}` : `all ${results.length} caught`)
  process.exit(missed.length ? 1 : 0)
})()
