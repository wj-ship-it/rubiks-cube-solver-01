# rubiks-cube-solver-01

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) "Build the best Rubik's Cube solver, 6 December 2026".

## What it does

Reads up to ten scrambled 3x3 cubes (`cube.txt`, 54 facelets in Kociemba order U, R, F, D, L, B) and writes a solution for each (`solution.txt`, space-separated moves in half-turn metric) — in under 30 seconds for all ten, inside the 60-second limit.

## How it works

A from-scratch implementation of Herbert Kociemba's two-phase algorithm:

- **Cubie model** — corner/edge permutation and orientation, parsed from the facelet string with full validity checks (parity, orientation sums).
- **Phase 1** — IDA* over corner twist (2,187), edge flip (2,048) and the middle-slice edges (11,880), driving the cube into the subgroup `<U, D, R2, F2, L2, B2>`.
- **Phase 2** — IDA* inside that subgroup over corner permutation (20,160) and edge permutation (20,160), with parity.
- **Both directions** — every cube is solved forward and inverted; the shorter of the two solutions wins. The inverse is a different state to this search, so it often finds a shorter route.
- **Pruning tables** are built at runtime (about 2 seconds), so the repository stays tiny and nothing is shipped as data.
- **Deterministic** — the search counts nodes, never the clock, so two runs write identical bytes. 15,000,000 nodes per direction.

## Results (practice set)

| | this solver | house baseline (two-phase 1.0.0) |
|---|---|---|
| Score | **698,131** | 585,405 |
| Solved | 10 / 10 | 10 / 10 |
| Mean moves | 19.2 | 22.0 |
| Runtime | ~28 s | ~2.6 s |

Scored with the kit's own scorer (`program/scorer/score.ts`) on the practice set.

## Files

- `main.ts` — harness entry point: reads `MAKEFUN_INPUT_DIR`, writes `MAKEFUN_OUTPUT_DIR`.
- `solver.mjs` — the solver (cube model, coordinates, tables, two-phase search).

## License

MIT.
