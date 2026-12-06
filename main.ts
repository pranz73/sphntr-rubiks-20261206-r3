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

// ---------- search ----------
type Budget = { left: number };
const FACE_AXIS = [0, 1, 2, 0, 1, 2];

function moveAllowed(face: number, lastFace: number): boolean {
  if (face === lastFace) return false;
  if (lastFace >= 0 && FACE_AXIS[face] === FACE_AXIS[lastFace] && face < lastFace) return false;
  return true;
}

type Phase2Cache = Map<number, { dist: number; exact: boolean; moves: number[] | null }>;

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
  if (phase2Heuristic(cp0, ep0, sp0) > maxDepth) return null;
  const path: number[] = [];
  let best: number[] | null = null;
  let bound = maxDepth + 1; // exclusive: only strictly shorter wins
  const kidsAt: Int32Array[] = [];
  const kidHAt: Int32Array[] = [];
  for (let d = 0; d <= maxDepth; d++) { kidsAt.push(new Int32Array(10)); kidHAt.push(new Int32Array(10)); }
  function dfs(cp: number, ep: number, sp: number, g: number, lastFace: number): void {
    if (--budget.left < 0) return;
    if (cp === 0 && ep === 0 && sp === 0) {
      best = path.slice();
      bound = g;
      return;
    }
    if (g + phase2Heuristic(cp, ep, sp) >= bound) return;
    // Children ordered by heuristic (insertion sort over at most 10).
    const kids = kidsAt[g], kidH = kidHAt[g];
    let nk = 0;
    for (let i = 0; i < PHASE2_MOVES.length; i++) {
      const m = PHASE2_MOVES[i];
      const face = (m / 3) | 0;
      if (!moveAllowed(face, lastFace)) continue;
      const nh = phase2Heuristic(cpermMove[cp * 18 + m], epermMove[ep * 18 + m], spermMove[sp * 18 + m]);
      if (g + 1 + nh >= bound) continue;
      let at = nk++;
      while (at > 0 && kidH[at - 1] > nh) {
        kids[at] = kids[at - 1]; kidH[at] = kidH[at - 1]; at--;
      }
      kids[at] = m; kidH[at] = nh;
    }
    for (let i = 0; i < nk; i++) {
      const m = kids[i];
      path.push(m);
      dfs(cpermMove[cp * 18 + m], epermMove[ep * 18 + m], spermMove[sp * 18 + m], g + 1, (m / 3) | 0);
      path.pop();
      if (budget.left < 0) return;
    }
  }
  dfs(cp0, ep0, sp0, 0, -1);
  if (budget.left >= 0) {
    if (cache.size > 250_000) cache.clear();
    if (best) cache.set(key, { dist: best.length, exact: true, moves: best });
    else cache.set(key, { dist: maxDepth + 1, exact: false, moves: null });
  }
  return best;
}

type Leaf = { moves: number[]; cp: number; ep: number; sp: number; h2: number };

// Enumerate G1 states reachable within depth d1, deduplicated by
// phase-2 coordinates (shortest prefix kept). G1 nodes near the depth
// limit are still expanded: a two-move excursion out of G1 and back
// can reach phase-2 states no first entry at this depth reaches.
// Corner permutation is tracked incrementally; edge coordinates come
// from replaying the (short) prefix at a leaf.
function collectLeaves(cubie: Cubie, d1: number, best: { moves: number[] }, budget: Budget, cache: Phase2Cache): Leaf[] {
  const byKey = new Map<number, Leaf>();
  const path: number[] = [];
  const epScratch = new Array(12);
  const epTmp = new Array(12);
  function recordLeaf(g: number, ecp: number): void {
    budget.left -= 15;
    // Edge coordinates by replaying the prefix's edge permutations;
    // corner permutation is already tracked by the caller.
    for (let p = 0; p < 12; p++) epScratch[p] = cubie.ep[p];
    for (const m of path) {
      const perm = edgePosPerm[m];
      for (let p = 0; p < 12; p++) epTmp[perm[p]] = epScratch[p];
      for (let p = 0; p < 12; p++) epScratch[p] = epTmp[p];
    }
    const eep = permRank(epScratch, 8);
    const esp = permRank([epScratch[8] - 8, epScratch[9] - 8, epScratch[10] - 8, epScratch[11] - 8], 4);
    const key = (ecp * N_EPERM + eep) * N_SPERM + esp;
    const prev = byKey.get(key);
    if (prev && g >= prev.moves.length) return;
    const leaf: Leaf = { moves: path.slice(), cp: ecp, ep: eep, sp: esp, h2: phase2Heuristic(ecp, eep, esp) };
    byKey.set(key, leaf);
    // Streaming evaluation: a promising leaf gets an immediate bounded
    // phase-2 attempt. Dropping the incumbent early prunes the rest
    // of the enumeration far harder than evaluating after collection.
    if (g + leaf.h2 < best.moves.length && budget.left > 0) {
      const cap = Math.min(budget.left, 40_000);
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
    if (--budget.left < 0) return;
    if (tw === 0 && fl === 0 && sl === 0) {
      if (g > 0) recordLeaf(g, cp);
      if (g < d1 - 2) return;
    }
    if (g >= d1) return;
    if (g + h > d1) return;
    if (g + h >= best.moves.length) return;
    if (g + cpermDist[cp] >= best.moves.length) return;
    // Children ordered by a cheap heuristic sum so a tight budget
    // still reaches the promising branches first. Each child's full
    // heuristic is computed once here and passed down.
    const kids: number[] = [];
    const kidH: number[] = [];
    const kidFull: number[] = [];
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (!moveAllowed(face, lastFace)) continue;
      const ntw = twistMove[tw * 18 + m], nfl = flipMove[fl * 18 + m], nsl = sliceMove[sl * 18 + m];
      const nhFull = phase1Heuristic(ntw, nfl, nsl);
      if (g + 1 + nhFull > d1) continue;
      const nh = twistSlicePrune[ntw * N_SLICE + nsl] + flipSlicePrune[nfl * N_SLICE + nsl];
      let at = kids.length;
      kids.push(m); kidH.push(nh); kidFull.push(nhFull);
      while (at > 0 && kidH[at - 1] > nh) {
        kids[at] = kids[at - 1]; kidH[at] = kidH[at - 1]; kidFull[at] = kidFull[at - 1]; at--;
      }
      kids[at] = m; kidH[at] = nh; kidFull[at] = nhFull;
    }
    for (let i = 0; i < kids.length; i++) {
      const m = kids[i];
      path.push(m);
      dfs(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], cpermMove[cp * 18 + m], g + 1, (m / 3) | 0, kidFull[i]);
      path.pop();
      if (budget.left < 0) return;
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
  return leaves;
}

// Two-phase solve of one cube frame, improving the shared incumbent
// (best.moves, in this frame). With greedy=true it first secures any
// solution, then keeps improving while budget remains.
function solveFrame(cubie: Cubie, best: { moves: number[] }, budget: Budget, leafCap: number): void {
  const h1 = phase1Heuristic(twistOf(cubie), flipOf(cubie), sliceOf(cubie));
  const cache: Phase2Cache = new Map();
  for (let d1 = h1; d1 <= 14; d1++) {
    if (budget.left < 0 || best.moves.length <= 14) return;
    if (d1 >= best.moves.length) return;
    const leaves = collectLeaves(cubie, d1, best, budget, cache);
    // Two passes: a cheap pass so every promising leaf gets a bounded
    // phase-2 attempt, then a deep pass for the survivors.
    for (const cap of [50_000, leafCap]) {
      for (const leaf of leaves) {
        if (budget.left < 0 || best.moves.length <= 14) return;
        if (leaf.moves.length + leaf.h2 >= best.moves.length) break;
        const sub: Budget = { left: Math.min(budget.left, cap) };
        const sol2 = phase2Search(leaf.cp, leaf.ep, leaf.sp, best.moves.length - 1 - leaf.moves.length, sub, cache);
        budget.left -= Math.min(budget.left, cap) - Math.max(0, sub.left);
        if (!sol2) continue;
        const total = leaf.moves.concat(sol2);
        if (total.length < best.moves.length && isSolved(applyMoves(cubie, total))) {
          best.moves = total;
        }
      }
    }
  }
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

// Edge position permutations and their inverses, for allocation-free
// edge tracking in the window search.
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
    if (--budget.left < 0) return;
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
        const cap = Math.min(budget.left, 150_000);
        const sub: Budget = { left: cap };
        const repl = windowSolve(x, wsize - 1, sub);
        budget.left -= cap - Math.max(0, sub.left);
        if (repl && repl.length < wsize && cubieEquals(applyMoves(a, repl), b)) {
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
const LEAF_CAP = 600_000;

function solveWithFrames(cubie: Cubie, incumbent: number[] | null, budget: Budget, useWindows: boolean): number[] {
  let best: number[] = incumbent ? incumbent.slice() : new Array(30).fill(0);
  let found = incumbent !== null;
  const frames: { cube: Cubie; rot: number; inv: boolean; h1: number }[] = [];
  for (const rot of AXIS_ROTS) {
    const rc = rot === 0 ? cubie : rotateCubie(cubie, rot);
    frames.push({ cube: rc, rot, inv: false, h1: phase1Heuristic(twistOf(rc), flipOf(rc), sliceOf(rc)) });
    const ic = invertCubie(rc);
    frames.push({ cube: ic, rot, inv: true, h1: phase1Heuristic(twistOf(ic), flipOf(ic), sliceOf(ic)) });
  }
  frames.sort((a, b) => a.h1 - b.h1);
  for (let fi = 0; fi < frames.length; fi++) {
    if (budget.left <= 0 || best.length <= 14) break;
    const frame = frames[fi];
    const share = found
      ? Math.floor(budget.left * 0.85 / (frames.length - fi))
      : Math.min(budget.left, 600_000);
    const sub: Budget = { left: share };
    const frameBest = { moves: new Array(best.length).fill(0) };
    solveFrame(frame.cube, frameBest, sub, LEAF_CAP);
    budget.left -= share - Math.max(0, sub.left);
    if (frameBest.moves.length >= best.length && found) continue;
    let moves = frameBest.moves;
    if (moves.length >= 30 && !found) continue;
    if (frame.inv) moves = invertMoves(moves);
    if (frame.rot !== 0) moves = conjugateMoves(moves, frame.rot);
    moves = simplifyMoves(moves);
    if (moves.length < best.length && isSolved(applyMoves(cubie, moves))) {
      best = moves;
      found = true;
    }
  }
  if (!found) {
    // Last resort: plain frame with a large cap drawn from what is left.
    const frameBest = { moves: new Array(30).fill(0) };
    solveFrame(cubie, frameBest, budget, 2_000_000);
    if (frameBest.moves.length < 30) best = simplifyMoves(frameBest.moves);
  }
  if (useWindows && best.length > 14 && budget.left > 0) {
    const w = windowOptimize(cubie, best, budget);
    if (w.length < best.length && isSolved(applyMoves(cubie, w))) best = w;
  }
  return best;
}

// ---------- driver ----------
// Total node budget for the whole set. Calibrated against the practice
// set under a single CPU: table generation plus search must stay well
// inside the 60 s wall (see README).
const TOTAL_NODES = 24_000_000;
const PASS_A_NODES = 800_000;
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  const cubes = ids.map((id) => parseFacelets(readFileSync(join(inputDir, id, 'cube.txt'), 'utf8')));

  const budget: Budget = { left: TOTAL_NODES };
  // Pass A: a valid solution for every cube.
  const solutions: number[][] = cubes.map((c) => {
    if (isSolved(c)) return [];
    const sub: Budget = { left: Math.min(budget.left, PASS_A_NODES) };
    const sol = solveWithFrames(c, null, sub, false);
    budget.left -= Math.min(budget.left, PASS_A_NODES) - Math.max(0, sub.left);
    return sol;
  });

  // Pass B: two improvement rounds. Each round splits the remaining
  // budget across unfinished cubes weighted by how far their solution
  // sits above the 14-move floor, longest first. Two rounds bound the
  // re-enumeration cost of restarting a cube's search.
  for (let round = 0; round < 2 && budget.left > 0; round++) {
    const order = cubes
      .map((_, i) => i)
      .filter((i) => solutions[i].length > 14)
      .sort((a, b) => solutions[b].length - solutions[a].length);
    if (order.length === 0) break;
    const roundBudget = budget.left;
    let weightSum = 0;
    for (const i of order) weightSum += (solutions[i].length - 13) * (solutions[i].length - 13);
    for (const i of order) {
      if (budget.left <= 0) break;
      const w = (solutions[i].length - 13) * (solutions[i].length - 13);
      const share = Math.min(budget.left, Math.floor(roundBudget * w / weightSum));
      if (share <= 0) continue;
      const sub: Budget = { left: share };
      const improved = solveWithFrames(cubes[i], solutions[i], sub, true);
      budget.left -= share - Math.max(0, sub.left);
      if (improved.length < solutions[i].length) solutions[i] = improved;
    }
  }

  for (let i = 0; i < ids.length; i++) {
    mkdirSync(join(outputDir, ids[i]), { recursive: true });
    const text = solutions[i].map((m) => MOVE_NAMES[m]).join(' ');
    writeFileSync(join(outputDir, ids[i], 'solution.txt'), text + '\n');
  }
}

main();
