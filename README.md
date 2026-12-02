# token-radar-muse-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/zoujiapu99-wq/token-radar-muse-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/zoujiapu99-wq/token-radar-muse-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: 40 watchlist protocols plus every other rankable pre-token protocol, ranked by fitted implied value. Value is fit from the snapshot itself — an OLS fit of log market cap on log TVL, 7-day growth and category, blended 0.8/0.2 with the median market-cap-to-TVL multiple of the 5 nearest priced peers, then multiplied by launch odds from a logistic fit on age and category. The board covers all 758 protocols in the snapshot: 198 ranked, 128 live-token set aside at market cap, 288 token-without-market-cap, 144 set aside with a reason each. Every row carries a costed 9-step farm plan with a verdict and a net-dollars-per-hour waterfall.

## Run it

```sh
node main.ts --input /input/snapshot.json
```

That reads the sealed snapshot, writes `board.json`, `data.js` and `dossier.json` to `/output`, and copies `dashboard/` and `screenshots/` there. Locally:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

Then open `out/dashboard/index.html` in a browser. The dashboard recomputes every row's implied value from the fitted model it ships and says whether it matches `board.json`.

## How the model was chosen

Three held-out tests decide everything, run by `main.ts` on every build and shown on the dashboard: leave-one-out over the 128 priced peers, a 5-fold split, and a walk-forward split (fit before 2025-01-01, test after). This model misses by 3.65x / 3.26x / 3.22x on those three; the starter model misses by 5.24x on the two it was measured on. The odds logistic scores a held-out log-loss of 0.61 against 0.69 for the base rate, and a Brier score of 0.21 against 0.25.

Every candidate term was added to the model and scored on leave-one-out and walk-forward; a term stays only if it beats the random-noise control on both tests. Log age, chain count, relative TVL, logT x growth, TVL percentile and the noise control itself were all tested — none cleared the bar, so none is in the model. The control improved walk-forward by 0.11x on pure noise, which is how much that test moves without any signal; reporting it is what makes the bar honest. Odds fall with age: the fitted age coefficient is positive on P(has token), so the longer a protocol has run with no token, the lower its launch odds. Each row's rank carries a 10th–90th percentile range from 100 bootstrap refits, and each detail view shows the held-out prediction for its five nearest peers — what the model said about them when it had never seen them.

## Layout

- `main.ts` — entry point (Node 22, standard library only)
- `lib/model.ts` — snapshot parsing, the fitted model, the board, farm plans, validation
- `dashboard/` — the radar dashboard (no network, reads `data.js`)
- `screenshots/` — board, detail and filtered views of the dashboard
- `vendor/makefun-board.ts` — the make.fun dossier builder, vendored from the competition kit

---

<sub>Entered on [make.fun](https://make.fun/?ref=crisp-wren-18-8917&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
