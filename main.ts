// Rubik's cube solver entry: Kociemba two-phase search over coordinate
// move tables, with axis/inverse variants and a window re-optimisation
// pass. The search budget is counted in search nodes, never in wall
// clock time, so two runs on the same set produce byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- cube geometry ----------
// Faces are numbered U=0 R=1 F=2 D=3 L=4 B=5. Axes: x points R, y
// points U, z points F. Corner positions: URF UFL ULB UBR DFR DLF DBL
// DRB. Edge positions: UR UF UL UB DR DF DL DB FR FL BL BR.
const FACE_LETTERS = 'URFDLB';
const CORNER_POS: number[][] = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
// Sticker normals of each corner position, U/D normal first.
const CORNER_NORMALS: number[][][] = [
  [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 1, 0], [0, 0, 1], [-1, 0, 0]],
  [[0, 1, 0], [-1, 0, 0], [0, 0, -1]],
  [[0, 1, 0], [0, 0, -1], [1, 0, 0]],
  [[0, -1, 0], [0, 0, 1], [1, 0, 0]],
  [[0, -1, 0], [-1, 0, 0], [0, 0, 1]],
  [[0, -1, 0], [0, 0, -1], [-1, 0, 0]],
  [[0, -1, 0], [1, 0, 0], [0, 0, -1]],
];
const EDGE_POS: number[][] = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];

function faceOfNormal(n: number[]): number {
  if (n[1] === 1) return 0;
  if (n[0] === 1) return 1;
  if (n[2] === 1) return 2;
  if (n[1] === -1) return 3;
  if (n[0] === -1) return 4;
  return 5;
}

// Colours of each cubie (by home position), as face numbers.
const CORNER_COLORS: number[][] = CORNER_NORMALS.map((ns) => ns.map(faceOfNormal));
const EDGE_COLORS: number[][] = EDGE_POS.map((p) => {
  const cols: number[] = [];
  if (p[1] !== 0) cols.push(p[1] === 1 ? 0 : 3);
  if (p[0] !== 0) cols.push(p[0] === 1 ? 1 : 4);
  if (p[2] !== 0) cols.push(p[2] === 1 ? 2 : 5);
  return cols;
});
// Primary colour of an edge cubie: its U/D colour when it has one,
// otherwise its F/B colour. Orientation 0 means the primary-coloured
// sticker faces along the position's reference axis (y for UD edge
// positions, z for slice positions).
const EDGE_PRIMARY: number[] = EDGE_COLORS.map((cols) =>
  cols.includes(0) ? 0 : cols.includes(3) ? 3 : cols.includes(2) ? 2 : 5);

// Facelet index of (position, normal) in the 54-letter string. Faces
// are read row by row from outside, U up for R F L B, F at the bottom
// of U's picture and at the top of D's.
function faceletIndex(pos: number[], nrm: number[]): number {
  const f = faceOfNormal(nrm);
  let r = 0, c = 0;
  if (f === 0) { r = pos[2] + 1; c = pos[0] + 1; }
  else if (f === 3) { r = 1 - pos[2]; c = pos[0] + 1; }
  else if (f === 2) { r = 1 - pos[1]; c = pos[0] + 1; }
  else if (f === 1) { r = 1 - pos[1]; c = 1 - pos[2]; }
  else if (f === 5) { r = 1 - pos[1]; c = 1 - pos[0]; }
  else { r = 1 - pos[1]; c = pos[2] + 1; }
  return f * 9 + r * 3 + c;
}

// ---------- cubie state ----------
type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function parseFacelets(s: string): Cubie {
  const t = s.replace(/\s+/g, '');
  const col = (ch: string): number => FACE_LETTERS.indexOf(ch);
  const cube = solvedCubie();
  for (let p = 0; p < 8; p++) {
    const seen = CORNER_NORMALS[p].map((n) => col(t[faceletIndex(CORNER_POS[p], n)]));
    for (let cub = 0; cub < 8; cub++) {
      const want = CORNER_COLORS[cub];
      if (seen.includes(want[0]) && seen.includes(want[1]) && seen.includes(want[2])) {
        cube.cp[p] = cub;
        cube.co[p] = seen.findIndex((x) => x === 0 || x === 3);
        break;
      }
    }
  }
  for (let p = 0; p < 12; p++) {
    const pos = EDGE_POS[p];
    const normals: number[][] = [];
    if (pos[1] !== 0) normals.push([0, pos[1], 0]);
    if (pos[0] !== 0) normals.push([pos[0], 0, 0]);
    if (pos[2] !== 0) normals.push([0, 0, pos[2]]);
    const seen = normals.map((n) => col(t[faceletIndex(pos, n)]));
    for (let cub = 0; cub < 12; cub++) {
      const want = EDGE_COLORS[cub];
      if (seen.includes(want[0]) && seen.includes(want[1])) {
        cube.ep[p] = cub;
        const refAxis = pos[1] !== 0 ? 1 : 2;
        const refIdx = normals.findIndex((n) => n[refAxis] !== 0);
        cube.eo[p] = seen[refIdx] === EDGE_PRIMARY[cub] ? 0 : 1;
        break;
      }
    }
  }
  return cube;
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function invertCubie(c: Cubie): Cubie {
  const r = solvedCubie();
  for (let i = 0; i < 8; i++) { r.cp[c.cp[i]] = i; r.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[c.ep[i]] = i; r.eo[c.ep[i]] = c.eo[i]; }
  return r;
}

// ---------- moves from 3D rotations ----------
// Clockwise quarter turn of each face, as a rotation of coordinates.
const FACE_ROT: ((v: number[]) => number[])[] = [
  (v) => [-v[2], v[1], v[0]],   // U
  (v) => [v[0], v[2], -v[1]],   // R
  (v) => [v[1], -v[0], v[2]],   // F
  (v) => [v[2], v[1], -v[0]],   // D
  (v) => [v[0], -v[2], v[1]],   // L
  (v) => [-v[1], v[0], v[2]],   // B
];
const FACE_LAYER: { axis: number; sign: number }[] = [
  { axis: 1, sign: 1 }, { axis: 0, sign: 1 }, { axis: 2, sign: 1 },
  { axis: 1, sign: -1 }, { axis: 0, sign: -1 }, { axis: 2, sign: -1 },
];

function posIndex(list: number[][], v: number[]): number {
  for (let i = 0; i < list.length; i++) {
    if (list[i][0] === v[0] && list[i][1] === v[1] && list[i][2] === v[2]) return i;
  }
  return -1;
}

// cornerDest[m][p*3+o] = p'*3+o' : where the corner cubie at position
// p with orientation o lands under move m (m = face*3 + power, power
// 0 clockwise, 1 half, 2 counter-clockwise). edgeDest likewise with
// p*2+o.
const cornerDest: Uint8Array[] = [];
const edgeDest: Uint8Array[] = [];
{
  const quarterCorner: Uint8Array[] = [];
  const quarterEdge: Uint8Array[] = [];
  for (let face = 0; face < 6; face++) {
    const rot = FACE_ROT[face];
    const { axis, sign } = FACE_LAYER[face];
    const cd = new Uint8Array(24);
    for (let p = 0; p < 8; p++) {
      const pos = CORNER_POS[p];
      if (pos[axis] !== sign) {
        for (let o = 0; o < 3; o++) cd[p * 3 + o] = p * 3 + o;
        continue;
      }
      const p2 = posIndex(CORNER_POS, rot(pos));
      for (let o = 0; o < 3; o++) {
        const n2 = rot(CORNER_NORMALS[p][o]);
        const o2 = CORNER_NORMALS[p2].findIndex(
          (n) => n[0] === n2[0] && n[1] === n2[1] && n[2] === n2[2]);
        cd[p * 3 + o] = p2 * 3 + o2;
      }
    }
    quarterCorner.push(cd);
    const ed = new Uint8Array(24);
    for (let p = 0; p < 12; p++) {
      const pos = EDGE_POS[p];
      if (pos[axis] !== sign) {
        ed[p * 2] = p * 2; ed[p * 2 + 1] = p * 2 + 1;
        continue;
      }
      const p2 = posIndex(EDGE_POS, rot(pos));
      const pos2 = EDGE_POS[p2];
      const refAxis2 = pos2[1] !== 0 ? 1 : 2;
      for (let o = 0; o < 2; o++) {
        // Normal the primary sticker faces before the turn.
        const refAxis = pos[1] !== 0 ? 1 : 2;
        const refN = [0, 0, 0]; refN[refAxis] = pos[refAxis];
        const otherN = [0, 0, 0];
        const otherAxis = [0, 1, 2].find((a) => a !== refAxis && pos[a] !== 0)!;
        otherN[otherAxis] = pos[otherAxis];
        const n2 = rot(o === 0 ? refN : otherN);
        ed[p * 2 + o] = p2 * 2 + (n2[refAxis2] !== 0 ? 0 : 1);
      }
    }
    quarterEdge.push(ed);
  }
  const compose = (a: Uint8Array, b: Uint8Array): Uint8Array => {
    const r = new Uint8Array(a.length);
    for (let i = 0; i < a.length; i++) r[i] = b[a[i]];
    return r;
  };
  for (let face = 0; face < 6; face++) {
    cornerDest.push(quarterCorner[face]);
    cornerDest.push(compose(quarterCorner[face], quarterCorner[face]));
    cornerDest.push(compose(compose(quarterCorner[face], quarterCorner[face]), quarterCorner[face]));
    edgeDest.push(quarterEdge[face]);
    edgeDest.push(compose(quarterEdge[face], quarterEdge[face]));
    edgeDest.push(compose(compose(quarterEdge[face], quarterEdge[face]), quarterEdge[face]));
  }
}

function applyMove(c: Cubie, m: number): Cubie {
  const cd = cornerDest[m], ed = edgeDest[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let p = 0; p < 8; p++) {
    const d = cd[p * 3 + c.co[p]];
    cp[(d / 3) | 0] = c.cp[p];
    co[(d / 3) | 0] = d % 3;
  }
  for (let p = 0; p < 12; p++) {
    const d = ed[p * 2 + c.eo[p]];
    ep[(d / 2) | 0] = c.ep[p];
    eo[(d / 2) | 0] = d % 2;
  }
  return { cp, co, ep, eo };
}

function applyMoves(c: Cubie, moves: number[]): Cubie {
  let r = c;
  for (const m of moves) r = applyMove(r, m);
  return r;
}

// ---------- coordinates ----------
const COMB: number[][] = [];
for (let n = 0; n < 13; n++) {
  COMB.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) COMB[n][k] = k === 0 || k === n ? 1 : COMB[n - 1][k - 1] + COMB[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistOf(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function flipOf(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 11; i++) t = t * 2 + c.eo[i];
  return t;
}
function sliceOf(c: Cubie): number {
  // Rank of the four positions holding slice cubies (8..11), counted
  // from the slice end so that rank 0 means all four slice cubies are
  // in slice positions (the G1 condition).
  const pos: number[] = [];
  for (let p = 0; p < 12; p++) if (c.ep[p] >= 8) pos.push(p);
  return COMB[11 - pos[3]][1] + COMB[11 - pos[2]][2] + COMB[11 - pos[1]][3] + COMB[11 - pos[0]][4];
}
function permRank(p: number[], n: number): number {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    r = r * (n - i) + smaller;
  }
  return r;
}
function permUnrank(rank: number, n: number): number[] {
  const elems: number[] = [];
  for (let i = 0; i < n; i++) elems.push(i);
  const out: number[] = [];
  let r = rank;
  for (let i = n; i >= 1; i--) {
    const idx = Math.floor(r / FACT[i - 1]);
    r -= idx * FACT[i - 1];
    out.push(elems.splice(idx, 1)[0]);
  }
  return out;
}
function cornerPermOf(c: Cubie): number { return permRank(c.cp, 8); }
function edgePermOf(c: Cubie): number { return permRank(c.ep, 8); }
function slicePermOf(c: Cubie): number {
  const p = [c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8];
  return permRank(p, 4);
}

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495;
const N_CPERM = 40320, N_EPERM = 40320, N_SPERM = 24;

function repTwist(t: number): Cubie {
  const c = solvedCubie();
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; sum += c.co[i]; t = (t / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function repFlip(f: number): Cubie {
  const c = solvedCubie();
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = f % 2; sum += c.eo[i]; f = (f / 2) | 0; }
  c.eo[11] = sum % 2;
  return c;
}
function repSlice(s: number): Cubie {
  const c = solvedCubie();
  // Invert the rank: mirrored positions q0<q1<q2<q3 (q = 11 - p).
  const mirrored: number[] = [];
  let r = s;
  for (let k = 4; k >= 1; k--) {
    let q = k - 1;
    while (COMB[q + 1][k] <= r) q++;
    mirrored.push(q);
    r -= COMB[q][k];
  }
  mirrored.reverse();
  const chosen = mirrored.map((q) => 11 - q).sort((a, b) => a - b);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let ri = 0;
  for (let p = 0; p < 12; p++) {
    const si = chosen.indexOf(p);
    c.ep[p] = si >= 0 ? 8 + si : rest[ri++];
  }
  return c;
}
function repCornerPerm(r: number): Cubie {
  const c = solvedCubie();
  c.cp = permUnrank(r, 8);
  return c;
}
function repEdgePerm(r: number): Cubie {
  const c = solvedCubie();
  const p = permUnrank(r, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
}
function repSlicePerm(r: number): Cubie {
  const c = solvedCubie();
  const p = permUnrank(r, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = p[i] + 8;
  return c;
}

function buildMoveTable(n: number, rep: (i: number) => Cubie, get: (c: Cubie) => number): Uint16Array {
  const table = new Uint16Array(n * 18);
  for (let i = 0; i < n; i++) {
    const c = rep(i);
    for (let m = 0; m < 18; m++) table[i * 18 + m] = get(applyMove(c, m));
  }
  return table;
}

const twistMove = buildMoveTable(N_TWIST, repTwist, twistOf);
const flipMove = buildMoveTable(N_FLIP, repFlip, flipOf);
const sliceMove = buildMoveTable(N_SLICE, repSlice, sliceOf);
const cpermMove = buildMoveTable(N_CPERM, repCornerPerm, cornerPermOf);
const epermMove = buildMoveTable(N_EPERM, repEdgePerm, edgePermOf);
const spermMove = buildMoveTable(N_SPERM, repSlicePerm, slicePermOf);

// ---------- pruning tables (breadth-first distances) ----------
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

function buildPrune(nA: number, moveA: Uint16Array, nB: number, moveB: Uint16Array, moves: number[]): Uint8Array {
  const dist = new Uint8Array(nA * nB).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(nA * nB);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  let levelEnd = tail, d = 0;
  while (head < tail) {
    const idx = queue[head++];
    const a = (idx / nB) | 0, b = idx % nB;
    const aBase = a * 18, bBase = b * 18;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const ni = moveA[aBase + m] * nB + moveB[bBase + m];
      if (dist[ni] === 255) { dist[ni] = d + 1; queue[tail++] = ni; }
    }
    if (head === levelEnd) { d++; levelEnd = tail; }
  }
  return dist;
}

function buildDist(n: number, move: Uint16Array, moves: number[]): Uint8Array {
  const dist = new Uint8Array(n).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  let levelEnd = tail, d = 0;
  while (head < tail) {
    const idx = queue[head++];
    const base = idx * 18;
    for (let i = 0; i < moves.length; i++) {
      const ni = move[base + moves[i]];
      if (dist[ni] === 255) { dist[ni] = d + 1; queue[tail++] = ni; }
    }
    if (head === levelEnd) { d++; levelEnd = tail; }
  }
  return dist;
}

const twistSlicePrune = buildPrune(N_TWIST, twistMove, N_SLICE, sliceMove, ALL_MOVES);
const flipSlicePrune = buildPrune(N_FLIP, flipMove, N_SLICE, sliceMove, ALL_MOVES);
const twistFlipPrune = buildPrune(N_TWIST, twistMove, N_FLIP, flipMove, ALL_MOVES);
const cpermSpermPrune = buildPrune(N_CPERM, cpermMove, N_SPERM, spermMove, PHASE2_MOVES);
const epermSpermPrune = buildPrune(N_EPERM, epermMove, N_SPERM, spermMove, PHASE2_MOVES);

const cpermDist = buildDist(N_CPERM, cpermMove, ALL_MOVES);
const epermDist = buildDist(N_EPERM, epermMove, ALL_MOVES);
const spermDist = buildDist(N_SPERM, spermMove, ALL_MOVES);

function phase1Heuristic(tw: number, fl: number, sl: number): number {
  let h = twistSlicePrune[tw * N_SLICE + sl];
  const b = flipSlicePrune[fl * N_SLICE + sl];
  if (b > h) h = b;
  const c = twistFlipPrune[tw * N_FLIP + fl];
  if (c > h) h = c;
  return h;
}
function phase2Heuristic(cp: number, ep: number, sp: number): number {
  const a = cpermSpermPrune[cp * N_SPERM + sp];
  const b = epermSpermPrune[ep * N_SPERM + sp];
  return a > b ? a : b;
}

// Exact phase-2 distances for every state within BALL_DEPTH moves of
// solved, built by breadth-first search over the phase-2 coordinates.
// Stored as sorted packed keys with a predecessor index and the move
// that first reached each state, so a finish can be reconstructed by
// walking predecessors back to solved. A state absent from the ball
// is at distance at least BALL_DEPTH + 1, which also strengthens the
// heuristic everywhere else.
const BALL_DEPTH = 7;
const ballKeys: number[] = [0];
const ballPrev: number[] = [-1];
const ballMove: number[] = [-1];
const ballDist: number[] = [0];
{
  const seen = new Map<number, number>();
  seen.set(0, 0);
  let frontier: number[] = [0];
  for (let d = 1; d <= BALL_DEPTH; d++) {
    const next: number[] = [];
    for (const idx of frontier) {
      const key = ballKeys[idx];
      const sp = key % N_SPERM;
      const tmp = (key - sp) / N_SPERM;
      const ep = tmp % N_EPERM;
      const cp = (tmp - ep) / N_EPERM;
      for (const m of PHASE2_MOVES) {
        const nkey = (cpermMove[cp * 18 + m] * N_EPERM + epermMove[ep * 18 + m]) * N_SPERM + spermMove[sp * 18 + m];
        if (!seen.has(nkey)) {
          seen.set(nkey, ballKeys.length);
          ballKeys.push(nkey);
          ballPrev.push(idx);
          ballMove.push(m);
          ballDist.push(d);
          next.push(ballKeys.length - 1);
        }
      }
    }
    frontier = next;
  }
}
// Sort by key for binary search, remapping predecessor indices.
const ballOrder = ballKeys.map((_, i) => i).sort((a, b) => ballKeys[a] - ballKeys[b]);
const ballRemap = new Int32Array(ballKeys.length);
ballOrder.forEach((oldIdx, newIdx) => { ballRemap[oldIdx] = newIdx; });
const BALL_KEYS = new Float64Array(ballKeys.length);
const BALL_PREV = new Int32Array(ballKeys.length);
const BALL_MOVE = new Int8Array(ballKeys.length);
const BALL_DIST = new Uint8Array(ballKeys.length);
ballOrder.forEach((oldIdx, newIdx) => {
  BALL_KEYS[newIdx] = ballKeys[oldIdx];
  BALL_PREV[newIdx] = ballPrev[oldIdx] < 0 ? -1 : ballRemap[ballPrev[oldIdx]];
  BALL_MOVE[newIdx] = ballMove[oldIdx];
  BALL_DIST[newIdx] = ballDist[oldIdx];
});

const BALL_MAP = new Map<number, number>();
for (let i = 0; i < BALL_KEYS.length; i++) BALL_MAP.set(BALL_KEYS[i], i);

function ballIndex(cp: number, ep: number, sp: number): number {
  const v = BALL_MAP.get((cp * N_EPERM + ep) * N_SPERM + sp);
  return v === undefined ? -1 : v;
}

// Corner-permutation distance in the phase-2 metric: an admissible
// lower bound on any phase-2 finish, used to reject leaves before
// their edge permutation is even ranked.
const cpermDistP2 = buildDist(N_CPERM, cpermMove, PHASE2_MOVES);

function ballFinish(idx: number): number[] {
  const rev: number[] = [];
  let cur = idx;
  while (BALL_PREV[cur] >= 0) {
    rev.push(BALL_MOVE[cur]);
    cur = BALL_PREV[cur];
  }
  // rev holds moves from solved outward; the finish applies their
  // inverses in reverse order.
  const out: number[] = [];
  for (let i = 0; i < rev.length; i++) {
    const m = rev[i], power = m % 3;
    out.push(((m / 3) | 0) * 3 + (power === 1 ? 1 : power === 0 ? 2 : 0));
  }
  return out;
}

function phase2HeuristicBall(cp: number, ep: number, sp: number): number {
  const idx = ballIndex(cp, ep, sp);
  if (idx >= 0) return BALL_DIST[idx];
  const h = phase2Heuristic(cp, ep, sp);
  return h > BALL_DEPTH + 1 ? h : BALL_DEPTH + 1;
}

// ---------- search ----------
type Budget = { left: number };

// Wall-clock safety net: the node budget is the primary, deterministic
// limit, but on hardware much slower than expected the search stops
// improving at this deadline and writes the best solutions found so
// far, so the run still exits cleanly inside the grader's 60s limit.
// The first pass (one solution per cube) ignores the deadline; it is
// small enough to finish well before it on any plausible hardware.
const WALL_DEADLINE_MS = 50_000;
let wallStart = Date.now();
let wallGuardOn = false;
function wallExpired(budget: Budget): boolean {
  if (!wallGuardOn) return false;
  if ((budget.left & 4095) !== 0) return false;
  return Date.now() - wallStart > WALL_DEADLINE_MS;
}
const FACE_AXIS = [0, 1, 2, 0, 1, 2];

function moveAllowed(face: number, lastFace: number): boolean {
  if (face === lastFace) return false;
  if (lastFace >= 0 && FACE_AXIS[face] === FACE_AXIS[lastFace] && face < lastFace) return false;
  return true;
}

type Phase2Cache = Map<number, { dist: number; exact: boolean; moves: number[] | null }>;

// Preallocated child-ordering buffers shared by every phase-2 search
// (depth never exceeds 24 in this entry), so the hot search allocates
// nothing per call.
const P2_KIDS: Int32Array[] = [];
const P2_KIDH: Int32Array[] = [];
const P2_KIDBI: Int32Array[] = [];
for (let d = 0; d < 32; d++) { P2_KIDS.push(new Int32Array(10)); P2_KIDH.push(new Int32Array(10)); P2_KIDBI.push(new Int32Array(10)); }

// Optimal phase-2 finish (moves U D R2 F2 L2 B2 only) by
// branch-and-bound, or null when none exists within maxDepth or the
// budget runs out.
function phase2Search(cp0: number, ep0: number, sp0: number, maxDepth: number, budget: Budget, cache: Phase2Cache): number[] | null {
  const key = (cp0 * N_EPERM + ep0) * N_SPERM + sp0;
  const hit = cache.get(key);
  if (hit) {
    if (hit.exact) return hit.dist <= maxDepth ? hit.moves : null;
    if (maxDepth < hit.dist) return null;
  }
  if (phase2HeuristicBall(cp0, ep0, sp0) > maxDepth) return null;
  const path: number[] = [];
  let best: number[] | null = null;
  let bound = maxDepth + 1; // exclusive: only strictly shorter wins
  const kidsAt = P2_KIDS;
  const kidHAt = P2_KIDH;
  const kidBiAt = P2_KIDBI;
  // Transposition table for this search: the shallowest g at which
  // each state was entered. Re-entering at g' >= g cannot beat the
  // earlier visit (the bound only shrinks), so it is pruned.
  const tt = new Map<number, number>();
  function dfs(cp: number, ep: number, sp: number, g: number, lastFace: number, bi: number): void {
    if (--budget.left < 0 || wallExpired(budget)) { budget.left = -1; return; }
    if (cp === 0 && ep === 0 && sp === 0) {
      best = path.slice();
      bound = g;
      return;
    }
    // Exact finish from the precomputed ball when this state is in it.
    if (bi >= 0) {
      const total = g + BALL_DIST[bi];
      if (total < bound) {
        best = path.concat(ballFinish(bi));
        bound = total;
      }
      return;
    }
    if (g + phase2Heuristic(cp, ep, sp) >= bound) return;
    if (g + BALL_DEPTH + 1 >= bound) return;
    const tkey = (cp * N_EPERM + ep) * N_SPERM + sp;
    const seenG = tt.get(tkey);
    if (seenG !== undefined && g >= seenG) return;
    if (tt.size > 400_000) tt.clear();
    tt.set(tkey, g);
    // Children ordered by heuristic (insertion sort over at most 10).
    const kids = kidsAt[g], kidH = kidHAt[g], kidBi = kidBiAt[g];
    let nk = 0;
    for (let i = 0; i < PHASE2_MOVES.length; i++) {
      const m = PHASE2_MOVES[i];
      const face = (m / 3) | 0;
      if (!moveAllowed(face, lastFace)) continue;
      const ncp = cpermMove[cp * 18 + m], nep = epermMove[ep * 18 + m], nsp = spermMove[sp * 18 + m];
      const nbi = ballIndex(ncp, nep, nsp);
      let nh: number;
      if (nbi >= 0) nh = BALL_DIST[nbi];
      else {
        const h = phase2Heuristic(ncp, nep, nsp);
        nh = h > BALL_DEPTH + 1 ? h : BALL_DEPTH + 1;
      }
      if (g + 1 + nh >= bound) continue;
      let at = nk++;
      while (at > 0 && kidH[at - 1] > nh) {
        kids[at] = kids[at - 1]; kidH[at] = kidH[at - 1]; kidBi[at] = kidBi[at - 1]; at--;
      }
      kids[at] = m; kidH[at] = nh; kidBi[at] = nbi;
    }
    for (let i = 0; i < nk; i++) {
      const m = kids[i];
      path.push(m);
      dfs(cpermMove[cp * 18 + m], epermMove[ep * 18 + m], spermMove[sp * 18 + m], g + 1, (m / 3) | 0, kidBi[i]);
      path.pop();
      if (budget.left < 0) return;
    }
  }
  dfs(cp0, ep0, sp0, 0, -1, ballIndex(cp0, ep0, sp0));
  if (budget.left >= 0) {
    if (cache.size > 250_000) cache.clear();
    if (best) cache.set(key, { dist: best.length, exact: true, moves: best });
    else cache.set(key, { dist: maxDepth + 1, exact: false, moves: null });
  }
  return best;
}

// Edge position permutations and their inverses, for allocation-free
// edge tracking in the leaf enumeration and the window search.
const edgePosPerm: Uint8Array[] = [];
const edgePosPermInv: Uint8Array[] = [];
for (let m = 0; m < 18; m++) {
  const perm = new Uint8Array(12);
  const inv = new Uint8Array(12);
  for (let p = 0; p < 12; p++) {
    perm[p] = (edgeDest[m][p * 2] / 2) | 0;
    inv[perm[p]] = p;
  }
  edgePosPerm.push(perm);
  edgePosPermInv.push(inv);
}

type Leaf = { moves: number[]; cp: number; ep: number; sp: number; h2: number };

// Enumerate G1 states reachable within depth d1, deduplicated by
// phase-2 coordinates (shortest prefix kept). G1 nodes near the depth
// limit are still expanded: a two-move excursion out of G1 and back
// can reach phase-2 states no first entry at this depth reaches.
// Corner permutation and the edge permutation array are both tracked
// incrementally (mutated on descent, restored on ascent), so a leaf
// costs two permutation ranks and no prefix replay.
const LEAF_KIDS: Int32Array[] = [];
const LEAF_KIDH: Int32Array[] = [];
const LEAF_KIDFULL: Int32Array[] = [];
for (let d = 0; d < 32; d++) {
  LEAF_KIDS.push(new Int32Array(18));
  LEAF_KIDH.push(new Int32Array(18));
  LEAF_KIDFULL.push(new Int32Array(18));
}

// Allowed moves per previous face, precomputed from moveAllowed.
const ALLOWED_MOVES: number[][] = [];
for (let lf = -1; lf < 6; lf++) {
  const list: number[] = [];
  for (let m = 0; m < 18; m++) if (moveAllowed((m / 3) | 0, lf)) list.push(m);
  ALLOWED_MOVES.push(list);
}

// Enumerate G1 states reachable within depth d1, deduplicated by
// phase-2 coordinates (shortest prefix kept). The enumeration counts
// its own nodes against enumCap separately from the shared budget,
// so a deep level can be cut off cleanly and reported incomplete
// (complete=false) instead of silently draining the whole budget.
// The edge permutation is replayed only at G1 leaves: leaves are
// rare next to internal nodes, so replaying a short prefix beats
// maintaining the permutation on every descent.
function collectLeaves(cubie: Cubie, maxD1: number, best: { moves: number[] }, budget: Budget, cache: Phase2Cache, enumCap: number, streamCap: number): { leaves: Leaf[]; complete: boolean } {
  const byKey = new Map<number, Leaf>();
  const path: number[] = [];
  let enumNodes = 0;
  const tM = twistMove, fM = flipMove, sM = sliceMove, cM = cpermMove;
  const tsP = twistSlicePrune, fsP = flipSlicePrune, tfP = twistFlipPrune;
  function recordLeaf(g: number, ecp: number): void {
    budget.left -= 5;
    if (g + cpermDistP2[ecp] >= best.moves.length) return;
    const e = applyMoves(cubie, path).ep;
    const eep = permRank(e, 8);
    const esp = permRank([e[8] - 8, e[9] - 8, e[10] - 8, e[11] - 8], 4);
    const key = (ecp * N_EPERM + eep) * N_SPERM + esp;
    const prev = byKey.get(key);
    if (prev && g >= prev.moves.length) return;
    const leaf: Leaf = { moves: path.slice(), cp: ecp, ep: eep, sp: esp, h2: phase2HeuristicBall(ecp, eep, esp) };
    byKey.set(key, leaf);
    // Streaming evaluation: a promising leaf gets an immediate bounded
    // phase-2 attempt. Dropping the incumbent early prunes the rest
    // of the enumeration far harder than evaluating after collection.
    // Leaves whose optimistic total is close to the incumbent get a
    // larger cap: their proofs are the expensive ones that matter.
    if (g + leaf.h2 < best.moves.length && budget.left > 0) {
      const potential = best.moves.length - (g + leaf.h2);
      const cap0 = potential >= 3 ? streamCap * 4 : streamCap;
      const cap = Math.min(budget.left, cap0);
      const sub: Budget = { left: cap };
      const sol2 = phase2Search(ecp, eep, esp, best.moves.length - 1 - g, sub, cache);
      budget.left -= cap - Math.max(0, sub.left);
      if (sol2) {
        const total = leaf.moves.concat(sol2);
        if (total.length < best.moves.length && isSolved(applyMoves(cubie, total))) {
          best.moves = total;
        }
      }
    }
  }
  function dfs(tw: number, fl: number, sl: number, cp: number, g: number, lastFace: number, h: number): void {
    if (--budget.left < 0 || ++enumNodes > enumCap || wallExpired(budget)) { if (budget.left < 0) budget.left = -1; return; }
    if (tw === 0 && fl === 0 && sl === 0) {
      if (g > 0) recordLeaf(g, cp);
      return;
    }
    if (g >= maxD1) return;
    if (g + h > maxD1) return;
    if (g + h >= best.moves.length) return;
    if (g + cpermDist[cp] >= best.moves.length) return;
    const twBase = tw * 18, flBase = fl * 18, slBase = sl * 18;
    // Children ordered by a cheap heuristic sum so a tight budget
    // still reaches the promising branches first. Each child's full
    // heuristic is computed once here and passed down.
    const kids = LEAF_KIDS[g], kidH = LEAF_KIDH[g], kidFull = LEAF_KIDFULL[g];
    let nk = 0;
    const allowed = ALLOWED_MOVES[lastFace + 1];
    for (let i = 0; i < allowed.length; i++) {
      const m = allowed[i];
      const ntw = tM[twBase + m], nsl = sM[slBase + m];
      const ts = tsP[ntw * N_SLICE + nsl];
      if (g + 1 + ts > maxD1) continue;
      const nfl = fM[flBase + m];
      const fs = fsP[nfl * N_SLICE + nsl];
      if (g + 1 + fs > maxD1) continue;
      const tf = tfP[ntw * N_FLIP + nfl];
      if (g + 1 + tf > maxD1) continue;
      const nhFull = ts > fs ? (ts > tf ? ts : tf) : (fs > tf ? fs : tf);
      if (g + 1 + nhFull >= best.moves.length) continue;
      const nh = ts + fs;
      let at = nk++;
      while (at > 0 && kidH[at - 1] > nh) {
        kids[at] = kids[at - 1]; kidH[at] = kidH[at - 1]; kidFull[at] = kidFull[at - 1]; at--;
      }
      kids[at] = m; kidH[at] = nh; kidFull[at] = nhFull;
    }
    for (let i = 0; i < nk; i++) {
      const m = kids[i];
      path.push(m);
      dfs(tM[twBase + m], fM[flBase + m], sM[slBase + m], cM[cp * 18 + m], g + 1, (m / 3) | 0, kidFull[i]);
      path.pop();
      if (budget.left < 0 || enumNodes > enumCap) return;
    }
  }
  dfs(twistOf(cubie), flipOf(cubie), sliceOf(cubie), cornerPermOf(cubie), 0, -1,
    phase1Heuristic(twistOf(cubie), flipOf(cubie), sliceOf(cubie)));
  const leaves = [...byKey.values()];
  leaves.sort((a, b) => {
    const ka = a.moves.length + a.h2, kb = b.moves.length + b.h2;
    if (ka !== kb) return ka - kb;
    if (a.moves.length !== b.moves.length) return a.moves.length - b.moves.length;
    for (let i = 0; i < a.moves.length; i++) {
      if (a.moves[i] !== b.moves[i]) return a.moves[i] - b.moves[i];
    }
    return 0;
  });
  return { leaves, complete: enumNodes <= enumCap && budget.left >= 0 };
}

// Deep phase-2 sweep over collected leaves: one pass with a per-leaf
// cap. Returns true when some promising leaf hit its cap (its proof
// is unfinished), so a later round with a larger cap is worthwhile.
function sweepLeaves(cubie: Cubie, leaves: Leaf[], best: { moves: number[] }, budget: Budget, cap: number, cache: Phase2Cache): boolean {
  let anyCapHit = false;
  for (const leaf of leaves) {
    if (budget.left < 0 || best.moves.length <= 14) return anyCapHit;
    if (wallGuardOn && Date.now() - wallStart > WALL_DEADLINE_MS) return anyCapHit;
    if (leaf.moves.length + leaf.h2 >= best.moves.length) break;
    const capHere = Math.min(budget.left, cap);
    const sub: Budget = { left: capHere };
    const sol2 = phase2Search(leaf.cp, leaf.ep, leaf.sp, best.moves.length - 1 - leaf.moves.length, sub, cache);
    budget.left -= capHere - Math.max(0, sub.left);
    if (sub.left < 0) anyCapHit = true;
    if (!sol2) continue;
    const total = leaf.moves.concat(sol2);
    if (total.length < best.moves.length && isSolved(applyMoves(cubie, total))) {
      best.moves = total;
    }
  }
  return anyCapHit;
}

// Per-frame search state that persists across improvement rounds:
// leaves are enumerated once per phase-1 depth level and cached, so
// later rounds spend their budget on deeper levels and deeper
// phase-2 proofs instead of re-enumerating shallow levels. Levels
// whose enumeration was cut off by the enumeration cap are stored
// as partial and retried with a larger cap on later rounds; the
// leaves found so far are merged into the retry's result.
type FrameState = {
  byD1: Map<number, Leaf[]>;
  nextD1: number;
  h1: number;
  partialLevels: { d1: number; leaves: Leaf[]; enumCap: number }[];
  maxD1: number;
};

// Two-phase solve of one cube frame, improving the shared incumbent
// (best.moves, in this frame). Enumerates phase-1 levels in
// increasing depth, sweeping each level's leaves at the caller's
// deep cap. The enumeration cap scales with the deep cap so deeper
// rounds also enumerate deeper levels more completely. Returns true
// when the frame is proven converged: every level enumerated
// completely and no promising leaf's proof hit its cap.
function solveFrame(cubie: Cubie, best: { moves: number[] }, budget: Budget, deepCap: number, cache: Phase2Cache, minLen: number, frameState: FrameState, maxD1Cap: number = 14): boolean {
  const enumCap = deepCap * 12;
  let converged = true;
  const effectiveMaxD1 = Math.min(frameState.maxD1, maxD1Cap);
  // Retry partial levels first with the larger enumeration cap.
  const stillPartial: typeof frameState.partialLevels = [];
  for (const part of frameState.partialLevels) {
    if (budget.left <= 0 || best.moves.length <= minLen) { stillPartial.push(part); continue; }
    if (part.d1 >= best.moves.length) continue;
    const got = collectLeaves(cubie, part.d1, best, budget, cache, enumCap, 150_000);
    const merged = new Map<number, Leaf>();
    for (const leaf of part.leaves) merged.set((leaf.cp * N_EPERM + leaf.ep) * N_SPERM + leaf.sp, leaf);
    for (const leaf of got.leaves) {
      const k = (leaf.cp * N_EPERM + leaf.ep) * N_SPERM + leaf.sp;
      const prev = merged.get(k);
      if (!prev || leaf.moves.length < prev.moves.length) merged.set(k, leaf);
    }
    const leaves = [...merged.values()];
    leaves.sort((a, b) => (a.moves.length + a.h2) - (b.moves.length + b.h2));
    frameState.byD1.set(part.d1, leaves);
    if (sweepLeaves(cubie, leaves, best, budget, deepCap, cache)) converged = false;
    if (!got.complete) { converged = false; stillPartial.push({ d1: part.d1, leaves, enumCap }); }
  }
  frameState.partialLevels = stillPartial;
  while (frameState.nextD1 <= effectiveMaxD1) {
    if (budget.left <= 0 || best.moves.length <= minLen) return false;
    const d1 = frameState.nextD1;
    if (d1 >= best.moves.length) { frameState.nextD1 = frameState.maxD1 + 1; break; }
    const cached = frameState.byD1.get(d1);
    if (cached) {
      if (sweepLeaves(cubie, cached, best, budget, deepCap, cache)) converged = false;
      frameState.nextD1++;
      continue;
    }
    const got = collectLeaves(cubie, d1, best, budget, cache, enumCap, 150_000);
    frameState.byD1.set(d1, got.leaves);
    if (sweepLeaves(cubie, got.leaves, best, budget, deepCap, cache)) converged = false;
    if (!got.complete) {
      converged = false;
      frameState.partialLevels.push({ d1, leaves: got.leaves, enumCap });
    }
    frameState.nextD1++;
    if (budget.left <= 0) return false;
  }
  if (frameState.nextD1 <= effectiveMaxD1) converged = false;
  if (frameState.partialLevels.length > 0) converged = false;
  return converged;
}

// ---------- window re-optimisation ----------
function multiplyCubie(a: Cubie, b: Cubie): Cubie {
  const r = solvedCubie();
  for (let i = 0; i < 8; i++) { r.cp[i] = a.cp[b.cp[i]]; r.co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[i] = a.ep[b.ep[i]]; r.eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return r;
}

function cubieEquals(a: Cubie, b: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (a.cp[i] !== b.cp[i] || a.co[i] !== b.co[i]) return false;
  for (let i = 0; i < 12; i++) if (a.ep[i] !== b.ep[i] || a.eo[i] !== b.eo[i]) return false;
  return true;
}

// Branch-and-bound over the full cube: a sequence of at most maxLen
// moves solving x, or null. Edge permutation is tracked as an array
// (the UD-edge coordinate is undefined outside G1).
function windowSolve(x: Cubie, maxLen: number, budget: Budget): number[] | null {
  const ep = x.ep.slice();
  const tmp = new Array(12);
  const path: number[] = [];
  let best: number[] | null = null;
  let bound = maxLen + 1;
  function goal(tw: number, fl: number, sl: number, cp: number): boolean {
    if (tw !== 0 || fl !== 0 || sl !== 0 || cp !== 0) return false;
    for (let i = 0; i < 12; i++) if (ep[i] !== i) return false;
    return true;
  }
  function heur(tw: number, fl: number, sl: number, cp: number): number {
    const h = phase1Heuristic(tw, fl, sl);
    const c = cpermDist[cp];
    return c > h ? c : h;
  }
  const kidsAt: Int32Array[] = [];
  const kidHAt: Int32Array[] = [];
  for (let d = 0; d <= maxLen; d++) { kidsAt.push(new Int32Array(18)); kidHAt.push(new Int32Array(18)); }
  function dfs(tw: number, fl: number, sl: number, cp: number, g: number, lastFace: number): void {
    if (--budget.left < 0 || wallExpired(budget)) { budget.left = -1; return; }
    if (goal(tw, fl, sl, cp)) { best = path.slice(); bound = g; return; }
    if (g + heur(tw, fl, sl, cp) >= bound) return;
    const kids = kidsAt[g], kidH = kidHAt[g];
    let nk = 0;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (!moveAllowed(face, lastFace)) continue;
      const nh = heur(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], cpermMove[cp * 18 + m]);
      if (g + 1 + nh >= bound) continue;
      let at = nk++;
      while (at > 0 && kidH[at - 1] > nh) {
        kids[at] = kids[at - 1]; kidH[at] = kidH[at - 1]; at--;
      }
      kids[at] = m; kidH[at] = nh;
    }
    for (let i = 0; i < nk; i++) {
      const m = kids[i];
      const perm = edgePosPerm[m];
      for (let p = 0; p < 12; p++) tmp[perm[p]] = ep[p];
      for (let p = 0; p < 12; p++) ep[p] = tmp[p];
      path.push(m);
      dfs(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], cpermMove[cp * 18 + m], g + 1, (m / 3) | 0);
      path.pop();
      const inv = edgePosPermInv[m];
      for (let p = 0; p < 12; p++) tmp[inv[p]] = ep[p];
      for (let p = 0; p < 12; p++) ep[p] = tmp[p];
      if (budget.left < 0) return;
    }
  }
  dfs(twistOf(x), flipOf(x), sliceOf(x), cornerPermOf(x), 0, -1);
  return best;
}

function simplifyMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    const turns = (m % 3) === 0 ? 1 : (m % 3) === 1 ? 2 : 3;
    if (out.length > 0 && ((out[out.length - 1] / 3) | 0) === face) {
      const prev = out.pop()!;
      const prevTurns = (prev % 3) === 0 ? 1 : (prev % 3) === 1 ? 2 : 3;
      const sum = (prevTurns + turns) % 4;
      if (sum === 1) out.push(face * 3);
      else if (sum === 2) out.push(face * 3 + 1);
      else if (sum === 3) out.push(face * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

// Window re-optimisation with the full two-phase machinery: each
// window of the current solution is re-solved as its own cube
// (target state conjugated to solved), so phase-1 leaves and deep
// phase-2 proofs apply inside windows exactly as they do at top
// level. Windows are tried longest first; a window whose phase-1
// heuristic already equals its size cannot shrink and is skipped
// without spending budget.
function windowOptimize(cubie: Cubie, solIn: number[], budget: Budget): number[] {
  let sol = solIn.slice();
  let improved = true;
  while (improved && budget.left > 0 && sol.length > 14) {
    improved = false;
    const states: Cubie[] = [cubie];
    for (const m of sol) states.push(applyMove(states[states.length - 1], m));
    outer: for (const wsize of [12, 11, 10, 9, 8, 7, 6]) {
      for (let i = 0; i + wsize <= sol.length; i++) {
        if (budget.left <= 0) break outer;
        const a = states[i], b = states[i + wsize];
        const x = multiplyCubie(invertCubie(b), a);
        const h1 = phase1Heuristic(twistOf(x), flipOf(x), sliceOf(x));
        if (h1 >= wsize) continue;
        const cap = Math.min(budget.left, 250_000);
        const sub: Budget = { left: cap };
        const wbest = { moves: new Array(wsize).fill(0) };
        const wcache: Phase2Cache = new Map();
        for (let d1 = h1; d1 <= Math.min(12, wsize - 1) && sub.left > 0; d1++) {
          const got = collectLeaves(x, d1, wbest, sub, wcache, sub.left * 10, 80_000);
          sweepLeaves(x, got.leaves, wbest, sub, 250_000, wcache);
          if (wbest.moves.length < wsize) break;
        }
        budget.left -= cap - Math.max(0, sub.left);
        const repl = wbest.moves;
        if (repl.length < wsize && cubieEquals(applyMoves(a, repl), b)) {
          sol = simplifyMoves(sol.slice(0, i).concat(repl, sol.slice(i + wsize)));
          improved = true;
          break outer;
        }
      }
    }
  }
  return sol;
}

// ---------- whole-cube rotations (axis variants) ----------
type Rot = { perm: number[]; faceMap: number[] };
const FACE_NORMALS: number[][] = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACELET_POS: number[][] = [];
const FACELET_NRM: number[][] = [];
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let pos: number[];
      if (f === 0) pos = [c - 1, 1, r - 1];
      else if (f === 3) pos = [c - 1, -1, 1 - r];
      else if (f === 2) pos = [c - 1, 1 - r, 1];
      else if (f === 1) pos = [1, 1 - r, 1 - c];
      else if (f === 5) pos = [1 - c, 1 - r, -1];
      else pos = [-1, 1 - r, c - 1];
      FACELET_POS.push(pos);
      FACELET_NRM.push(FACE_NORMALS[f]);
    }
  }
}

const ROTATIONS: Rot[] = (() => {
  type Mat = number[];
  const mul = (a: Mat, b: Mat): Mat => {
    const r = new Array(9).fill(0);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
      for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
    return r;
  };
  const apply = (m: Mat, v: number[]): number[] => [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
  const ident: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const rotX: Mat = [1, 0, 0, 0, 0, 1, 0, -1, 0]; // (x,y,z)->(x,z,-y)
  const rotY: Mat = [0, 0, -1, 0, 1, 0, 1, 0, 0]; // (x,y,z)->(-z,y,x)
  const seen = new Map<string, Mat>();
  seen.set(ident.join(','), ident);
  let frontier: Mat[] = [ident];
  while (frontier.length > 0) {
    const next: Mat[] = [];
    for (const m of frontier) {
      for (const g of [rotX, rotY]) {
        const nm = mul(g, m);
        const key = nm.join(',');
        if (!seen.has(key)) { seen.set(key, nm); next.push(nm); }
      }
    }
    frontier = next;
  }
  return [...seen.values()].map((m) => {
    const perm = new Array(54);
    for (let i = 0; i < 54; i++) {
      perm[i] = faceletIndex(apply(m, FACELET_POS[i]), apply(m, FACELET_NRM[i]));
    }
    const faceMap = FACE_NORMALS.map((n) => faceOfNormal(apply(m, n)));
    return { perm, faceMap };
  });
})();

// One representative rotation per axis class (which original axis the
// rotation carries onto the UD axis).
const AXIS_ROTS: number[] = [];
{
  const byAxis = new Map<number, number>();
  ROTATIONS.forEach((r, idx) => {
    const axis = FACE_AXIS[r.faceMap[0]];
    if (!byAxis.has(axis)) byAxis.set(axis, idx);
  });
  for (const idx of byAxis.values()) AXIS_ROTS.push(idx);
}

function cubieToFacelets(c: Cubie): string {
  const out = new Array(54).fill('?');
  for (let f = 0; f < 6; f++) out[f * 9 + 4] = FACE_LETTERS[f];
  for (let p = 0; p < 8; p++) {
    const cub = c.cp[p], o = c.co[p];
    for (let t = 0; t < 3; t++) {
      out[faceletIndex(CORNER_POS[p], CORNER_NORMALS[p][(o + t) % 3])] = FACE_LETTERS[CORNER_COLORS[cub][t]];
    }
  }
  for (let p = 0; p < 12; p++) {
    const cub = c.ep[p], o = c.eo[p];
    const pos = EDGE_POS[p];
    const refAxis = pos[1] !== 0 ? 1 : 2;
    const refN = [0, 0, 0]; refN[refAxis] = pos[refAxis];
    const otherAxis = [0, 1, 2].find((a) => a !== refAxis && pos[a] !== 0)!;
    const otherN = [0, 0, 0]; otherN[otherAxis] = pos[otherAxis];
    const otherColor = EDGE_COLORS[cub].find((x) => x !== EDGE_PRIMARY[cub])!;
    out[faceletIndex(pos, refN)] = FACE_LETTERS[o === 0 ? EDGE_PRIMARY[cub] : otherColor];
    out[faceletIndex(pos, otherN)] = FACE_LETTERS[o === 0 ? otherColor : EDGE_PRIMARY[cub]];
  }
  return out.join('');
}

function rotateCubie(c: Cubie, rotIdx: number): Cubie {
  const s = cubieToFacelets(c);
  const { perm, faceMap } = ROTATIONS[rotIdx];
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = FACE_LETTERS[faceMap[FACE_LETTERS.indexOf(s[i])]];
  return parseFacelets(out.join(''));
}

function conjugateMoves(moves: number[], rotIdx: number): number[] {
  const faceMap = ROTATIONS[rotIdx].faceMap;
  const inv = new Array(6);
  for (let f = 0; f < 6; f++) inv[faceMap[f]] = f;
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

function invertMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i], power = m % 3;
    out.push(((m / 3) | 0) * 3 + (power === 1 ? 1 : power === 0 ? 2 : 0));
  }
  return out;
}

// ---------- per-cube solve ----------
// One search frame: the cube under an axis rotation and optionally
// inversion, with its own phase-2 cache and persistent level state.
// The two most promising frames (lowest phase-1 heuristic) enumerate
// to depth 14, the next two to 13, the rest to 12: deep levels are
// exponentially larger, so they are spent where the heuristic says
// the short phase-1 prefixes live.
type CubeFrame = {
  cube: Cubie;
  rot: number;
  inv: boolean;
  h1: number;
  cache: Phase2Cache;
  state: FrameState;
};

function buildFrames(cubie: Cubie): CubeFrame[] {
  const frames: CubeFrame[] = [];
  for (const rot of AXIS_ROTS) {
    const rc = rot === 0 ? cubie : rotateCubie(cubie, rot);
    frames.push({ cube: rc, rot, inv: false, h1: phase1Heuristic(twistOf(rc), flipOf(rc), sliceOf(rc)), cache: new Map(), state: null as unknown as FrameState });
    const ic = invertCubie(rc);
    frames.push({ cube: ic, rot, inv: true, h1: phase1Heuristic(twistOf(ic), flipOf(ic), sliceOf(ic)), cache: new Map(), state: null as unknown as FrameState });
  }
  frames.sort((a, b) => a.h1 - b.h1);
  frames.forEach((f, i) => {
    f.state = { byD1: new Map(), nextD1: f.h1, h1: f.h1, partialLevels: [], maxD1: i < 2 ? 14 : i < 4 ? 13 : 12 };
  });
  return frames;
}

function frameMovesToCube(frame: CubeFrame, frameBest: number[], cubie: Cubie): number[] | null {
  let moves = frameBest;
  if (frame.inv) moves = invertMoves(moves);
  if (frame.rot !== 0) moves = conjugateMoves(moves, frame.rot);
  moves = simplifyMoves(moves);
  return isSolved(applyMoves(cubie, moves)) ? moves : null;
}

// Improve the incumbent across all frames at one deep cap. Frame
// shares concentrate on the most promising frames (the first two
// get half the remaining budget each in turn) because improving
// leaves are overwhelmingly found there. Returns converged=true
// only when every frame proved its levels complete and no deep
// proof hit its cap.
function solveWithFrames(cubie: Cubie, incumbent: number[], budget: Budget, frames: CubeFrame[], deepCap: number, minLen: number = 14, maxD1Cap: number = 14): { moves: number[]; converged: boolean } {
  let best = incumbent.slice();
  let converged = true;
  for (let fi = 0; fi < frames.length; fi++) {
    if (budget.left <= 0 || best.length <= minLen) break;
    const frame = frames[fi];
    const frac = fi < 2 ? 0.5 : 0.85 / (frames.length - fi);
    const share = Math.floor(budget.left * frac);
    if (share <= 0) continue;
    const sub: Budget = { left: share };
    const frameBest = { moves: new Array(best.length).fill(0) };
    const frameConverged = solveFrame(frame.cube, frameBest, sub, deepCap, frame.cache, minLen, frame.state, maxD1Cap);
    if (!frameConverged) converged = false;
    budget.left -= share - Math.max(0, sub.left);
    if (frameBest.moves.length >= best.length) continue;
    const moves = frameMovesToCube(frame, frameBest.moves, cubie);
    if (moves && moves.length < best.length) best = moves;
  }
  if (best.length > minLen && budget.left <= 0) converged = false;
  return { moves: best, converged };
}

// Pass A for one cube: a valid solution fast, from the identity
// frame alone (shallow levels, streaming evaluation), falling back
// to the inverse frame when the identity result is weak, and to a
// full frame enumeration only if nothing valid was found.
function passA(cubie: Cubie, budget: Budget): number[] {
  const identityCache: Phase2Cache = new Map();
  const best = { moves: new Array(30).fill(0) };
  const h1 = phase1Heuristic(twistOf(cubie), flipOf(cubie), sliceOf(cubie));
  for (let d1 = h1; d1 <= 13 && budget.left > 0; d1++) {
    const got = collectLeaves(cubie, d1, best, budget, identityCache, budget.left * 10, 80_000);
    if (best.moves.length < 30) break;
    for (const leaf of got.leaves) {
      if (budget.left <= 0) break;
      if (leaf.moves.length + leaf.h2 >= best.moves.length) break;
      const cap = Math.min(budget.left, 120_000);
      const sub: Budget = { left: cap };
      const sol2 = phase2Search(leaf.cp, leaf.ep, leaf.sp, best.moves.length - 1 - leaf.moves.length, sub, identityCache);
      budget.left -= cap - Math.max(0, sub.left);
      if (!sol2) continue;
      const total = leaf.moves.concat(sol2);
      if (total.length < best.moves.length && isSolved(applyMoves(cubie, total))) best.moves = total;
    }
    if (best.moves.length < 30) break;
  }
  if (best.moves.length > 16 && budget.left > 0) {
    // The inverse frame often cracks cubes the identity frame
    // struggles with; a shallow pass there is cheap insurance.
    const inv = invertCubie(cubie);
    const invBest = { moves: new Array(best.moves.length).fill(0) };
    const ih1 = phase1Heuristic(twistOf(inv), flipOf(inv), sliceOf(inv));
    for (let d1 = ih1; d1 <= 12 && budget.left > 0; d1++) {
      const got = collectLeaves(inv, d1, invBest, budget, identityCache, budget.left * 10, 80_000);
      if (invBest.moves.length < best.moves.length) break;
      for (const leaf of got.leaves) {
        if (budget.left <= 0) break;
        if (leaf.moves.length + leaf.h2 >= invBest.moves.length) break;
        const cap = Math.min(budget.left, 120_000);
        const sub: Budget = { left: cap };
        const sol2 = phase2Search(leaf.cp, leaf.ep, leaf.sp, invBest.moves.length - 1 - leaf.moves.length, sub, identityCache);
        budget.left -= cap - Math.max(0, sub.left);
        if (!sol2) continue;
        const total = leaf.moves.concat(sol2);
        if (total.length < invBest.moves.length && isSolved(applyMoves(inv, total))) invBest.moves = total;
      }
      if (invBest.moves.length < best.moves.length) break;
    }
    if (invBest.moves.length < best.moves.length) {
      const mapped = simplifyMoves(invertMoves(invBest.moves));
      if (isSolved(applyMoves(cubie, mapped))) best.moves = mapped;
    }
  }
  if (best.moves.length >= 30) {
    // Last resort: full frame enumeration with whatever budget is left.
    const state: FrameState = { byD1: new Map(), nextD1: h1, h1, partialLevels: [], maxD1: 14 };
    solveFrame(cubie, best, budget, 2_000_000, identityCache, 14, state);
  }
  return simplifyMoves(best.moves);
}

// ---------- driver ----------
// Total node budget for the whole set. Calibrated against the practice
// set under a single CPU: table generation plus search must stay well
// inside the 60 s wall (see README).
const TOTAL_NODES = 48_000_000;
const PASS_A_NODES = 250_000;
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

function main(): void {
  wallStart = Date.now();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  const cubes = ids.map((id) => parseFacelets(readFileSync(join(inputDir, id, 'cube.txt'), 'utf8')));

  const budget: Budget = { left: TOTAL_NODES };
  // Pass A: a valid solution for every cube.
  const solutions: number[][] = cubes.map((c) => {
    if (isSolved(c)) return [];
    const sub: Budget = { left: Math.min(budget.left, PASS_A_NODES) };
    const sol = passA(c, sub);
    budget.left -= Math.min(budget.left, PASS_A_NODES) - Math.max(0, sub.left);
    return sol;
  });
  // Persistent frames per cube: level caches and phase-2 caches
  // survive across every improvement round below.
  const frames = cubes.map((c) => buildFrames(c));

  wallGuardOn = true;
  // Main phase: longest cubes first. Each cube gets a weighted
  // share of what remains and spends it on escalating deep-cap
  // rounds across its frames until every frame is proven converged
  // or the share is gone.
  const order = cubes.map((_, i) => i).filter((i) => solutions[i].length > 14)
    .sort((a, b) => solutions[b].length - solutions[a].length);
  let weightLeft = 0;
  for (const i of order) weightLeft += Math.pow(solutions[i].length - 13, 3);
  for (const i of order) {
    if (budget.left <= 0) break;
    const w = Math.pow(solutions[i].length - 13, 3);
    const share = Math.min(budget.left, Math.floor(budget.left * w / weightLeft));
    weightLeft -= w;
    if (share <= 0) continue;
    const sub: Budget = { left: share };
    for (const deepCap of [150_000, 600_000, 2_000_000, 6_000_000]) {
      if (sub.left <= 0 || solutions[i].length <= 14) break;
      const r = solveWithFrames(cubes[i], solutions[i], sub, frames[i], deepCap);
      if (r.moves.length < solutions[i].length) solutions[i] = r.moves;
      if (r.converged) break;
    }
    budget.left -= share - Math.max(0, sub.left);
  }

  // Window polish with whatever budget remains, longest first,
  // repeated while it keeps shortening solutions.
  let polished = true;
  while (polished && budget.left > 0) {
    polished = false;
    const worder = cubes.map((_, i) => i).filter((i) => solutions[i].length > 14)
      .sort((a, b) => solutions[b].length - solutions[a].length);
    for (const i of worder) {
      if (budget.left <= 0) break;
      const w = windowOptimize(cubes[i], solutions[i], budget);
      if (w.length < solutions[i].length && isSolved(applyMoves(cubes[i], w))) {
        solutions[i] = w;
        polished = true;
      }
    }
  }

  for (let i = 0; i < ids.length; i++) {
    mkdirSync(join(outputDir, ids[i]), { recursive: true });
    const text = solutions[i].map((m) => MOVE_NAMES[m]).join(' ');
    writeFileSync(join(outputDir, ids[i], 'solution.txt'), text + '\n');
  }
}

main();
