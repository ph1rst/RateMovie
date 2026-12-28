# Tests for RateMovie.js

These run the real `RateMovie.js` in Node, with mocks of Scriptable, TMDb and IMDb's rating page. They check the script's logic without a phone, and never contact TMDb, IMDb, Letterboxd or Callsheet.

## Set up

1. Put this `test` folder in the repo, next to `RateMovie.js`.
2. Install Node.js 22.22.2 or later, or 24.15 or later. jsdom 31, the only dependency, needs one of these.
3. In the `test` folder, run `npm install`.

## Run the tests

```
npm test                        # all 83 tests, about 2 minutes
npm test -- "one tap"           # only tests whose names match
BAIL=1 npm test                 # stop at the first failure
SCRIPT=../other.js npm test     # test another copy of the script
```

Each test prints `ok`, or `FAIL` with the reason. The last line says `all passed` or how many failed.

## Run the deliberate breakages

```
npm run breakage                     # all 141
npm run breakage -- "sound|stars"    # only those whose names match
JOBS=2 npm run breakage              # how many run at once
```

Each breakage makes one small fault in a temporary copy of the script, such as swapping the two sounds, then runs the tests on it. It checks first that the tests pass on the unbroken script.

- `caught` is what you want. It names the test that noticed. `caught (hung)` and `caught (crashed)` count too: the fault stopped the tests.
- `MISSED` means no test noticed that fault, so a test is missing.
- `NO LONGER FITS` means the script has changed there, so that breakage needs updating.

A full run took about an hour with 2 at a time on a 2-core machine.

## What the mocks cover

- They're strict. Using a Scriptable property or method that isn't in Scriptable's documentation fails the test, and a list only changes on screen after `reload()`, as on the phone.
- The clock runs 25 times faster, so waits of seconds take milliseconds.
- The IMDb page can be signed in or out, slow, paused, stuck loading, missing its button, reloading itself, refusing a change, or in German.
- The fit checks use the bars measured on an iPhone 17 Pro, across eight screen heights.

They can't show what only the phone does: how Scriptable closes the list, whether banners and sounds appear, and how the live TMDb and IMDb sites behave. Check those on the phone.

## Files

- `run.js`: the mocks and all the tests
- `breakage.js`: the breakages and the runner
- `package.json`, `package-lock.json`: the jsdom dependency, pinned
- `.gitignore`: keeps `node_modules` out of the repo
