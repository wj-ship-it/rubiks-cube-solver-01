// main.ts — entry point for the make.fun harness (program/v1).
// Reads one cube.txt per input directory, solves it from both directions with
// the two-phase solver in solver.mjs, and writes the shorter solution as a
// space-separated move string. Deterministic: the search counts nodes, never
// the clock, so two runs write identical bytes.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { cubeFromFacelets, solveBest, moveName } from './solver.mjs';

// 15M search nodes per direction: about 16 seconds for all ten cubes on this
// machine, well inside the 60-second wall clock, with the table build on top.
const NODES_PER_DIRECTION = 15_000_000;
const MAX_LENGTH = 22;

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? 'input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? 'output';

for (const id of readdirSync(inputDir).sort()) {
  const cubePath = join(inputDir, id, 'cube.txt');
  if (!existsSync(cubePath)) continue;
  const text = readFileSync(cubePath, 'utf8').trim();
  const cube = cubeFromFacelets(text);
  let solution = '';
  if (cube !== null) {
    const { moves } = solveBest(cube, { maxLength: MAX_LENGTH, nodes: NODES_PER_DIRECTION });
    if (moves !== null) solution = moves.map(moveName).join(' ');
  }
  mkdirSync(join(outputDir, id), { recursive: true });
  writeFileSync(join(outputDir, id, 'solution.txt'), solution);
}
