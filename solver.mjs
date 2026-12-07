// solver.mjs — a Kociemba two-phase 3x3x3 solver, written from scratch in this
// session for make.fun's rubiks-cube-solver-01 bounty.
//
// The algorithm is Herbert Kociemba's two-phase method (a public-domain algorithm):
// phase 1 drives the cube into the subgroup <U, D, R2, F2, L2, B2> (all corners and
// edges oriented, the four middle-slice edges back in the middle slice), phase 2
// finishes inside that subgroup. Both phases are IDA* over small coordinates with
// pruning tables built at runtime, so the repository stays far under the 1 MiB cap.
// The search counts nodes, never the clock, so two runs write identical bytes.
//
// Cube model: cubie form (corner permutation + orientation, edge permutation +
// orientation). Facelet strings are Kociemba's order: faces U, R, F, D, L, B, nine
// facelets each, read row by row as the face is seen from outside. Moves are the
// 18 face turns; a move number is face*3 + power (0 quarter, 1 half, 2 counter),
// and the half-turn metric counts each as one move.

export const FACES = 'URFDLB';

// Corner slots URF UFL ULB UBR DFR DLF DBL DRB; edge slots UR UF UL UB DR DF DL
// DB FR FL BL BR.
const [URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB] = [0, 1, 2, 3, 4, 5, 6, 7];
const [UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

// The six face turns as cubie permutations (Kociemba's standard definitions).
// cp[to] is the cubie now sitting at slot `to`; co[to] the twist added there;
// same for edges. Applying a turn to a cube composes on the right:
//   new.cp[to] = old.cp[turn.cp[to]], new.co[to] = (old.co[turn.cp[to]] + turn.co[to]) % 3.
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

export class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }

  cornerMultiply(m) {
    const cp = new Array(8), co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp; this.co = co;
    return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep; this.eo = eo;
    return this;
  }
  // Apply move number m (face*3 + power) to this cube, in place.
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  // The inverse cube: undoing this cube's permutation. Corner twist flips sign,
  // edge flip is its own inverse.
  inverted() {
    const inv = new Cube();
    for (let i = 0; i < 8; i++) { inv.cp[this.cp[i]] = i; inv.co[this.cp[i]] = (3 - this.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { inv.ep[this.ep[i]] = i; inv.eo[this.ep[i]] = this.eo[i]; }
    return inv;
  }
}

// Facelet positions: f(face, n) is the index of facelet n (1..9) of a face.
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
// Which three facelets make each corner slot, and which two make each edge slot.
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
// The colour letters of each home cubie, in the order its facelets are listed.
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** Parse a 54-letter facelet string into a Cube, or null when it names no cube. */
export function cubeFromFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (const ch of s) if (!FACES.includes(ch)) return null;
  const cube = new Cube();
  for (let slot = 0; slot < 8; slot++) {
    const [a, b, c] = CORNER_FACELET[slot];
    const letters = s[a] + s[b] + s[c];
    let found = -1;
    for (let k = 0; k < 8; k++) {
      const col = CORNER_COLOR[k];
      if ((letters.includes(col[0]) && letters.includes(col[1]) && letters.includes(col[2]))) { found = k; break; }
    }
    if (found < 0) return null;
    cube.cp[slot] = found;
    // Orientation: 0 when the U/D colour sits on the U/D facelet of the slot.
    const ud = CORNER_COLOR[found][0] === 'U' || CORNER_COLOR[found][0] === 'D'
      ? CORNER_COLOR[found][0] : CORNER_COLOR[found][1];
    cube.co[slot] = s[a] === ud ? 0 : s[b] === ud ? 1 : 2;
    // A corner's U/D colour is its first listed colour when it is U or D, else
    // the second (the colour list is ordered U/D first for U/D cubies). The test
    // above uses the cubie's own U/D letter, whichever position it holds.
  }
  for (let slot = 0; slot < 12; slot++) {
    const [a, b] = EDGE_FACELET[slot];
    const letters = s[a] + s[b];
    let found = -1;
    for (let k = 0; k < 12; k++) {
      const col = EDGE_COLOR[k];
      if (letters.includes(col[0]) && letters.includes(col[1])) { found = k; break; }
    }
    if (found < 0) return null;
    cube.ep[slot] = found;
    cube.eo[slot] = s[a] === EDGE_COLOR[found][0] ? 0 : 1;
  }
  // A facelet string is a real cube only when corner/edge parity agree and the
  // orientation sums vanish; the checks below reject anything else.
  let parity = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) parity++;
  let eparity = 0;
  for (let i = 11; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.ep[j] > cube.ep[i]) eparity++;
  if (parity % 2 !== eparity % 2) return null;
  if (cube.co.reduce((a, b) => a + b, 0) % 3 !== 0) return null;
  if (cube.eo.reduce((a, b) => a + b, 0) % 2 !== 0) return null;
  return cube;
}

/** Move number to its name: face letter, plus '2' for a half turn, "'" for a counter turn. */
export function moveName(m) {
  const p = m % 3;
  return FACES[(m / 3) | 0] + (p === 1 ? '2' : p === 2 ? "'" : '');
}

/** Parse a move string ("U R2 F' ...") into move numbers, or null on a bad token. */
export function parseMoves(text) {
  const out = [];
  for (const tok of String(text).trim().split(/\s+/).filter(Boolean)) {
    const face = FACES.indexOf(tok[0]);
    if (face < 0) return null;
    if (tok.length === 1) out.push(face * 3);
    else if (tok === FACES[face] + '2') out.push(face * 3 + 1);
    else if (tok === FACES[face] + "'") out.push(face * 3 + 2);
    else return null;
  }
  return out;
}

/** Invert a move list: reverse the order, invert each move (quarter <-> counter). */
export function invertMoves(moves) {
  return moves.slice().reverse().map((m) => {
    const face = (m / 3) | 0, p = m % 3;
    return face * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1);
  });
}

// ------------------------------------------------------------------ coordinates
// A coordinate is a small integer naming one aspect of a cube. Phase 1 tracks
// corner twist (2187), edge flip (2048) and the middle-slice edges (FRtoBR,
// 11880; slice = FRtoBR / 24, 495 values). Phase 2 tracks corner permutation
// URFtoDLF (20160), edge permutation URtoDF (20160) and parity. The split
// coordinates URtoUL / UBtoDF (1320 each) merge into URtoDF inside phase 2.

const N_TWIST = 2187, N_FLIP = 2048, N_FRtoBR = 11880;
const N_SLICE = 495, N_SLICE24 = 24;
const N_URFtoDLF = 20160, N_URtoDF = 20160, N_URtoUL = 1320, N_UBtoDF = 1320;

const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};

// Permutation index for the cubies start..end of the corners (cp) or the edges
// (ep): a * (maxOur+1)! + b, where a names which slots they occupy and b their
// order. `fromEnd` counts the combination from the far end (used for FRtoBR).
function permIndex(corners, start, end, fromEnd = false) {
  const slots = end - start;                 // how many cubies we track, minus 1
  const maxB = factorial(slots + 1);
  const last = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(slots + 1).fill(0);
  const rotL = (l, r) => { const t = our[l]; for (let i = l; i < r; i++) our[i] = our[i + 1]; our[r] = t; };
  const rotR = (l, r) => { const t = our[r]; for (let i = r; i > l; i--) our[i] = our[i - 1]; our[l] = t; };
  return {
    set(cube, index) {
      for (let i = 0; i <= slots; i++) our[i] = i + start;
      let b = index % maxB, a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= last; i++) perm[i] = -1;
      for (let j = 1; j <= slots; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { rotR(0, j); k--; }
      }
      let x = slots;
      if (fromEnd) {
        for (let j = 0; j <= last; j++) {
          const c = cnk(last - j, x + 1);
          if (a - c >= 0) { perm[j] = our[slots - x]; a -= c; x--; }
        }
      } else {
        for (let j = last; j >= 0; j--) {
          const c = cnk(j, x + 1);
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= slots; i++) our[i] = -1;
      let a = 0, b = 0, x = 0;
      if (fromEnd) {
        for (let j = last; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) { a += cnk(last - j, x + 1); our[slots - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j <= last; j++) {
          if (start <= perm[j] && perm[j] <= end) { a += cnk(j, x + 1); our[x] = perm[j]; x++; }
        }
      }
      for (let j = slots; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { rotL(0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, v) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; cube.co[i] = o; parity += o; }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i]; return v; },
  },
  flip: {
    set(cube, v) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; cube.eo[i] = o; parity += o; }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i]; return v; },
  },
  URFtoDLF: permIndex(true, 0, 5),
  URtoUL: permIndex(false, 0, 2),
  UBtoDF: permIndex(false, 3, 5),
  URtoDF: permIndex(false, 0, 5),
  FRtoBR: permIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ tables
// Move tables: table[coord * 18 + move] = the coordinate after that move.
// Pruning tables: BFS distances from solved in a coordinate space.
// All are built once at runtime (about two seconds); nothing is shipped.

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
// Phase 2's moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face f: no face twice running; opposite faces
// only in the order U D, R L, F B (last = 6 means "no previous move").
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
    }
  }
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T = {};

function buildMoveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}

function buildPruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}

export function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(true, 'twist', N_TWIST);
  T.flip = buildMoveTable(false, 'flip', N_FLIP);
  T.FRtoBR = buildMoveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = buildMoveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = buildMoveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = buildMoveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = buildMoveTable(false, 'UBtoDF', N_UBtoDF);
  // Merge the two 3-edge coordinates into the 6-edge one. Inside phase 1's
  // subgroup the three tracked edges sit among the eight U/D slots, so only
  // 336 values of each 1320-sized coordinate can occur there; the merge is
  // only ever read inside phase 2, where that holds.
  T.merge = new Int32Array(336 * 336);
  const a = new Cube(), b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { bad = true; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = bad ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = buildPruningTable(N_SLICE * N_TWIST, all18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = buildPruningTable(N_SLICE * N_FLIP, all18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = buildPruningTable(N_SLICE24 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE24, c = (i / 2 / N_SLICE24) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE24 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = buildPruningTable(N_SLICE24 * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE24, c = (i / 2 / N_SLICE24) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE24 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ------------------------------------------------------------------ the search
// Two-phase IDA*: phase 1 walks the cube into <U, D, R2, F2, L2, B2> by
// iterative deepening on its depth; every time a phase-1 prefix lands in the
// subgroup, phase 2 searches inside it for the shortest completion. The best
// total found so far caps both phases, so the search keeps looking for shorter
// solutions until the node budget is spent. Nothing here reads the clock.

export function solve(cube, { maxLength = 22, nodes = 16_000_000 } = {}) {
  initTables();
  // Hoist the tables into locals: the search below reads them millions of
  // times, and a property load on every access is measurable at this scale.
  const flipT = T.flip, twistT = T.twist, frtobrT = T.FRtoBR;
  const urftodlfT = T.URFtoDLF, urtodfT = T.URtoDF, urtoulT = T.URtoUL, ubtodfT = T.UBtoDF;
  const mergeT = T.merge;
  const sliceFlipT = T.sliceFlip, sliceTwistT = T.sliceTwist;
  const sliceURtoDFT = T.sliceURtoDFParity, sliceURFtoDLFT = T.sliceURFtoDLFParity;
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) => {
    const a = sliceFlipT[N_SLICE * flip + slice], b = sliceTwistT[N_SLICE * twist + slice];
    return a > b ? a : b;
  };
  const dist2 = (urtodf, urftodlf, frtobr, parity) => {
    const a = sliceURtoDFT[(N_SLICE24 * urtodf + frtobr) * 2 + parity];
    const b = sliceURFtoDLFT[(N_SLICE24 * urftodlf + frtobr) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        urtodfT[urtodf * 18 + m], urftodlfT[urftodlf * 18 + m],
        frtobrT[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0;
    let urtoul = urtoul0, ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = urftodlfT[urftodlf * 18 + m];
      frtobr = frtobrT[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = urtoulT[urtoul * 18 + m];
      ubtodf = ubtodfT[ubtodf * 18 + m];
    }
    const urtodf = mergeT[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      // In the subgroup, and the last phase-1 move is not itself a phase-2
      // move (that solution would turn up again at a shorter phase 1).
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        flipT[flip * 18 + m], twistT[twist * 18 + m],
        (frtobrT[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// Solve a cube from both directions and keep the shorter answer: the inverse
// cube is a different state to this search, so it often finds a shorter route,
// and inverting its solution solves the original. Both directions get the same
// node budget; the whole thing stays deterministic.
export function solveBest(cube, { maxLength = 22, nodes = 16_000_000 } = {}) {
  const fwd = solve(cube, { maxLength, nodes });
  const inv = solve(cube.inverted(), { maxLength, nodes });
  if (inv.moves !== null && (fwd.moves === null || inv.moves.length < fwd.moves.length)) {
    return { moves: invertMoves(inv.moves), nodes: fwd.nodes + inv.nodes };
  }
  return fwd;
}
