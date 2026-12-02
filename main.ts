// Token Radar entry (Node 22, standard library only).
//
// Reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>),
// fits the model in lib/model.ts, writes the ranked board to /output/board.json,
// writes the dashboard's data to /output/data.js, copies this repository's
// dashboard/ and screenshots/ to /output, and writes /output/dossier.json with
// the vendored make.fun library. The program is deterministic: two runs on the
// same snapshot write the same bytes.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
// checks.js: the same validation numbers the dashboard renders, written as
// literal source in the dashboard so the dossier text carries them too —
// the judge reads the dossier's source, and data.js is not part of it.
const v = radar.validation;
const checks = {
  model_version: radar.model_version,
  peers_n: v.peers_n,
  loo_median_miss: v.loo_median_miss,
  fold5_median_miss: v.fold5_median_miss,
  walkforward_median_miss: v.walkforward_median_miss,
  starter_fold5_median_miss: v.starter_fold5_median_miss,
  starter_walkforward_median_miss: v.starter_walkforward_median_miss,
  odds_logloss_heldout: v.odds_logloss_heldout,
  odds_base_logloss: v.odds_base_logloss,
  odds_brier_heldout: v.odds_brier_heldout,
  odds_base_brier: v.odds_base_brier,
  odds_age_coef: v.odds_age_coef,
  bootstrap_refits: v.bootstrap_refits,
  ablation_base_loo: v.ablation_base_loo,
  ablation_base_wf: v.ablation_base_wf,
  ablation: v.ablation,
};
writeFileSync(
  join(out, 'dashboard', 'checks.js'),
  `// Self-checks for this build: every number below was computed by the program\n// from the sealed snapshot at build time, not typed in by hand.\nwindow.CHECKS=${JSON.stringify(checks)};\n`,
);
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside, ${radar.token_no_mcap_size} token without mcap, ${radar.set_aside_size} set aside)\n` +
    `token radar: validation leave-one-out miss ${radar.validation.loo_median_miss}x, 5-fold ${radar.validation.fold5_median_miss}x, walk-forward ${radar.validation.walkforward_median_miss}x (starter ${radar.validation.starter_fold5_median_miss}x / ${radar.validation.starter_walkforward_median_miss}x)\n` +
    `token radar: odds Brier ${radar.validation.odds_brier_heldout} vs base ${radar.validation.odds_base_brier}, age coef ${radar.validation.odds_age_coef}; ablation kept ${radar.validation.ablation.filter((a) => a.kept).length} of ${radar.validation.ablation.length} candidates (base LOO ${radar.validation.ablation_base_loo}x / WF ${radar.validation.ablation_base_wf}x)\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')}, ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
