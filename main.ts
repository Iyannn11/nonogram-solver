// Nonogram solver — written from scratch for make.fun bounty
// nonogram-solver-01-run-20261202.
//
// Approach:
//  1. Exact line solving: for every row/column, a forward/backward DP over
//     the clue blocks enumerates which cells can be filled / can be empty in
//     some placement consistent with the cells already known. Cells forced
//     one way in every placement are fixed. This is exact per line (not
//     just overlap).
//  2. Propagation to a fixed point: a queue of dirty lines; fixing a cell
//     dirties the perpendicular lines crossing it.
//  3. Probing: when propagation stalls, every unknown cell is tried both
//     ways (full probing at the root), and the line with the fewest
//     placements is probed placement by placement deeper in the tree.
//     Trials re-solve only the lines through the tried cell (seeded
//     propagation), so each trial costs a handful of line solves. A value
//     that contradicts proves the cell the other way, and a trial that
//     finishes is the answer. Probing rounds repeat while they fix cells.
//  4. Depth-first search when probing stalls: branch on a cell (or, when
//     a line has few placements, on a whole placement) of the most
//     constrained line, trying the majority value first, with seeded
//     propagation after every guess and early contradiction detection.
//  5. Deterministic work budget (a counter of DP work units, never the
//     wall clock): if a puzzle exhausts its budget the best partial grid
//     found is still written in the required format, so every instance is
//     always answered.
//
// Cell values: 0 = unknown, 1 = filled, 2 = empty.
// Input:  $MAKEFUN_INPUT_DIR/<id>/puzzle.txt  ("W H", then H row clues,
//         then W column clues; an empty clue is written "0").
// Output: $MAKEFUN_OUTPUT_DIR/<id>/solution.txt, one line per row of '#'/'.'.
// Node 22, standard library only. No clock, no randomness: two runs of the
// same input produce byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Deterministic per-instance search budget, counted in DP work units:
// each line solve costs (blocks + 1) x (length + 1) units, so the budget
// bounds wall time uniformly across puzzle sizes (a big puzzle's line
// solves cost more units). Chosen so the whole set stays far inside the
// 60 s wall even on a slower machine; the practice set uses only a small
// fraction of it on the instances it solves.
const MAX_WORK_PER_INSTANCE = 70000000;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------- parsing

export function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

export function gridText(width, height, grid) {
  const out = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === 1 ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// --------------------------------------------------------------- workspace
//
// Reusable scratch buffers, sized once per puzzle, so the hot line solver
// allocates nothing while it runs.

export function makeWorkspace(puzzle) {
  const maxN = Math.max(puzzle.width, puzzle.height);
  let maxK = 0;
  for (const c of puzzle.rows) maxK = Math.max(maxK, c.length);
  for (const c of puzzle.cols) maxK = Math.max(maxK, c.length);
  const stride = maxN + 1;
  return {
    stride,
    canF: new Uint8Array(maxN),
    canE: new Uint8Array(maxN),
    fPref: new Int32Array(maxN + 1),
    fwd: new Uint8Array((maxK + 1) * stride),
    bwd: new Uint8Array((maxK + 1) * stride),
    fillable: new Uint8Array(maxN),
    emptyable: new Uint8Array(maxN),
    cnt: new Int32Array((maxK + 1) * stride),
    line: new Int8Array(maxN),
  };
}

// ------------------------------------------------------------- line solving
//
// lineInfo(clue, cells, ws) -> null when no placement of the blocks fits
// the known cells, otherwise { fillable, emptyable } marking, per cell,
// whether some consistent placement fills it / leaves it empty. A cell
// fillable in no placement must be empty; one emptyable in no placement
// must be filled.
//
// The DP: fwd[j][i] = the first j blocks fit inside the first i cells;
// bwd[j][i] = blocks j..k-1 fit inside cells [i, n). A block needs a one
// cell empty gap to its neighbours (except at the line ends).

export function lineInfo(clue, cells, ws) {
  const n = cells.length;
  const k = clue.length;
  const S = ws.stride;
  const { canF, canE, fPref, fwd, bwd, fillable, emptyable } = ws;
  for (let i = 0; i < n; i++) {
    canF[i] = cells[i] !== 2 ? 1 : 0;
    canE[i] = cells[i] !== 1 ? 1 : 0;
  }
  fPref[0] = 0;
  for (let i = 0; i < n; i++) fPref[i + 1] = fPref[i] + canF[i];
  const allF = (a, b) => fPref[b] - fPref[a] === b - a;

  fwd[0] = 1;
  for (let i = 1; i <= n; i++) fwd[i] = fwd[i - 1] && canE[i - 1] ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * S;
    const prev = (j - 1) * S;
    for (let i = 0; i <= n; i++) {
      let v = 0;
      if (i > 0 && canE[i - 1] && fwd[base + i - 1]) v = 1;
      else if (i >= len) {
        const s = i - len;
        const prefixOk = s === 0 ? j === 1 : canE[s - 1] && fwd[prev + s - 1];
        if (prefixOk && allF(s, i)) v = 1;
      }
      fwd[base + i] = v;
    }
  }
  if (!fwd[k * S + n]) return null;

  bwd[k * S + n] = 1;
  for (let i = n - 1; i >= 0; i--) bwd[k * S + i] = bwd[k * S + i + 1] && canE[i] ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * S;
    const next = (j + 1) * S;
    for (let i = n; i >= 0; i--) {
      let v = 0;
      if (i < n && canE[i] && bwd[base + i + 1]) v = 1;
      else if (i + len <= n) {
        const e = i + len;
        const suffixOk = e === n ? j === k - 1 : canE[e] && bwd[next + e + 1];
        if (suffixOk && allF(i, e)) v = 1;
      }
      bwd[base + i] = v;
    }
  }

  for (let i = 0; i < n; i++) {
    fillable[i] = 0;
    emptyable[i] = 0;
  }
  for (let i = 0; i < n; i++) {
    if (!canE[i]) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * S + i] && bwd[j * S + i + 1]) {
        emptyable[i] = 1;
        break;
      }
    }
  }
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const base = j * S;
    const next = (j + 1) * S;
    for (let s = 0; s + len <= n; s++) {
      const prefixOk = s === 0 ? j === 0 : canE[s - 1] && fwd[base + s - 1];
      if (!prefixOk) continue;
      const e = s + len;
      const suffixOk = e === n ? j === k - 1 : canE[e] && bwd[next + e + 1];
      if (!suffixOk || !allF(s, e)) continue;
      for (let i = s; i < e; i++) fillable[i] = 1;
    }
  }
  return { fillable, emptyable };
}

// Count the placements of a line's blocks consistent with its known cells,
// capped at `cap` (counts above the cap are reported as the cap). Used only
// to order guesses, never to decide correctness.
export function countPlacements(clue, cells, cap, ws) {
  const n = cells.length;
  const k = clue.length;
  const S = ws.stride;
  const cnt = ws.cnt;
  cnt[0] = 1;
  for (let i = 1; i <= n; i++) cnt[i] = cells[i - 1] !== 1 ? cnt[i - 1] : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * S;
    const prev = (j - 1) * S;
    for (let i = 0; i <= n; i++) {
      let v = 0;
      if (i > 0 && cells[i - 1] !== 1) v += cnt[base + i - 1];
      if (i >= len) {
        const s = i - len;
        let ok = true;
        for (let t = s; t < i; t++) {
          if (cells[t] === 2) {
            ok = false;
            break;
          }
        }
        if (ok) {
          if (s === 0) v += cnt[prev];
          else if (cells[s - 1] !== 1) v += cnt[prev + s - 1];
        }
      }
      cnt[base + i] = v > cap ? cap : v;
    }
  }
  return cnt[k * S + n];
}

// Enumerate the placements of a line's blocks consistent with its known
// cells, up to `cap` of them. Each placement is an Int8Array of the line's
// length: 1 filled, 2 empty (a placement determines the whole line).
// Returns fewer than `cap` when that is all there are.
export function enumeratePlacements(clue, cells, cap) {
  const n = cells.length;
  const k = clue.length;
  const out = [];
  const cur = new Int8Array(n).fill(2);
  // minTail[j]: cells needed from block j onward (blocks + gaps between).
  const minTail = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) minTail[j] = minTail[j + 1] + clue[j] + 1;
  minTail[k] = 0;
  const rec = (j, pos) => {
    if (out.length >= cap) return;
    // The cell right after the previous block is the mandatory separator:
    // if it is known filled, no placement fits this branch.
    if (j > 0 && cells[pos - 1] === 1) return;
    if (j === k) {
      for (let i = pos; i < n; i++) if (cells[i] === 1) return;
      out.push(cur.slice());
      return;
    }
    const len = clue[j];
    for (let s = pos; s + minTail[j] <= n + 1; s++) {
      // Gap cells [pos, s) must be empty-able; a filled one blocks this
      // start and every later one (the gap only grows).
      let gapOk = true;
      for (let i = pos; i < s; i++) {
        if (cells[i] === 1) {
          gapOk = false;
          break;
        }
      }
      if (!gapOk) break;
      // Block cells [s, s+len) must be fillable.
      let blockOk = true;
      for (let i = s; i < s + len; i++) {
        if (cells[i] === 2) {
          blockOk = false;
          break;
        }
      }
      if (!blockOk) continue;
      for (let i = s; i < s + len; i++) cur[i] = 1;
      rec(j + 1, s + len + 1);
      for (let i = s; i < s + len; i++) cur[i] = 2;
      if (out.length >= cap) return;
    }
  };
  rec(0, 0);
  return out;
}

// -------------------------------------------------------------- propagation
//
// propagate(grid, puzzle, ws, seeds) -> 0 solved, 1 stuck, 2 contradiction.
// Mutates the grid in place. A queue holds the dirty lines; fixing a cell
// dirties the perpendicular lines through it.
//
// `seeds` (null = every line) starts the queue: when the grid is already
// at a fixed point and only a few cells changed, seeding with just the
// lines through those cells re-solves only what the change can affect.
// Trial propagations during probing and branching use seeds, which makes
// each trial cost a handful of line solves instead of a whole grid pass.

export function propagate(grid, puzzle, ws, seeds, budget) {
  const { width: W, height: H, rows, cols } = puzzle;
  const total = H + W;
  const dirty = new Uint8Array(total);
  const queue = [];
  if (seeds === null || seeds === undefined) {
    for (let l = 0; l < total; l++) {
      queue.push(l);
      dirty[l] = 1;
    }
  } else {
    for (const l of seeds) {
      if (!dirty[l]) {
        dirty[l] = 1;
        queue.push(l);
      }
    }
  }
  let head = 0;
  let unknown = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === 0) unknown++;

  const line = ws.line;
  while (head < queue.length) {
    const l = queue[head++];
    dirty[l] = 0;
    const isRow = l < H;
    const clue = isRow ? rows[l] : cols[l - H];
    const n = isRow ? W : H;
    if (isRow) {
      for (let x = 0; x < W; x++) line[x] = grid[l * W + x];
    } else {
      const x = l - H;
      for (let y = 0; y < H; y++) line[y] = grid[y * W + x];
    }
    if (budget !== undefined && budget !== null) {
      budget.left -= (clue.length + 1) * (n + 1);
      if (budget.left < 0) return 3;
    }
    const info = lineInfo(clue, line.subarray(0, n), ws);
    if (info === null) return 2;
    for (let i = 0; i < n; i++) {
      const cur = line[i];
      let next = cur;
      if (cur === 0) {
        if (info.fillable[i] && !info.emptyable[i]) next = 1;
        else if (info.emptyable[i] && !info.fillable[i]) next = 2;
        else if (!info.fillable[i] && !info.emptyable[i]) return 2;
      } else if (cur === 1) {
        if (!info.fillable[i]) return 2;
      } else if (!info.emptyable[i]) {
        return 2;
      }
      if (next !== cur) {
        unknown--;
        if (isRow) {
          grid[l * W + i] = next;
          const c = H + i;
          if (!dirty[c]) {
            dirty[c] = 1;
            queue.push(c);
          }
        } else {
          const x = l - H;
          grid[i * W + x] = next;
          if (!dirty[i]) {
            dirty[i] = 1;
            queue.push(i);
          }
        }
      }
    }
  }
  return unknown === 0 ? 0 : 1;
}

// A propagation that spends the deterministic work budget (counted in DP
// work units). Returns -1 when the budget is already out, 3 when it runs
// out mid-propagation, else propagate's status.
function countedPropagate(grid, puzzle, ws, budget, seeds) {
  if (budget.left <= 0) return -1;
  return propagate(grid, puzzle, ws, seeds, budget);
}

// ------------------------------------------------------------------- search

function cellIndex(isRow, lineIndex, pos, W, H) {
  return isRow ? lineIndex * W + pos : pos * W + (lineIndex - H);
}

// Line indices (row y, column x) through cell index `idx`.
function linesThrough(idx, W, H) {
  const y = Math.floor(idx / W);
  const x = idx % W;
  return [y, H + x];
}

// Copy a line's current cells into the workspace scratch and return the view.
function extractLine(grid, puzzle, isRow, lineIndex, ws) {
  const { width: W, height: H } = puzzle;
  const n = isRow ? W : H;
  const line = ws.line;
  if (isRow) {
    for (let x = 0; x < W; x++) line[x] = grid[lineIndex * W + x];
  } else {
    const x = lineIndex - H;
    for (let y = 0; y < H; y++) line[y] = grid[y * W + x];
  }
  return line.subarray(0, n);
}

function applyPlacement(grid, puzzle, isRow, lineIndex, placement) {
  const { width: W, height: H } = puzzle;
  const n = isRow ? W : H;
  for (let i = 0; i < n; i++) {
    grid[cellIndex(isRow, lineIndex, i, W, H)] = placement[i];
  }
}

// The line with the fewest placements (among lines that still have unknown
// cells), counted exactly. Returns null when no line has unknown cells.
// { isRow, lineIndex, count, unknowns, cells } with cells the positions of
// the unknown cells along the line.
function minPlacementLine(grid, puzzle, ws) {
  const { width: W, height: H, rows, cols } = puzzle;
  let best = null;
  let bestCount = Infinity;
  const consider = (isRow, li) => {
    if (bestCount === 2) return;
    const clue = isRow ? rows[li] : cols[li - H];
    let u = 0;
    if (isRow) {
      for (let x = 0; x < W; x++) if (grid[li * W + x] === 0) u++;
    } else {
      const x = li - H;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === 0) u++;
    }
    if (u === 0) return;
    const cells = extractLine(grid, puzzle, isRow, li, ws);
    const c = countPlacements(clue, cells, bestCount === Infinity ? 1000000000 : bestCount, ws);
    if (c < bestCount) {
      bestCount = c;
      best = { isRow, lineIndex: li, count: c, unknowns: u };
    }
  };
  for (let y = 0; y < H; y++) consider(true, y);
  for (let x = 0; x < W; x++) consider(false, H + x);
  if (!best) return null;
  const cells = [];
  if (best.isRow) {
    for (let x = 0; x < W; x++) if (grid[best.lineIndex * W + x] === 0) cells.push(x);
  } else {
    const x = best.lineIndex - H;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === 0) cells.push(y);
  }
  best.cells = cells;
  return best;
}

// One placement-probing round on the most constrained line (fewest
// placements, at most PROBE_MAX): try every placement with a full
// propagation; drop the ones that contradict, and force the cells that
// agree across all survivors. Returns:
//   { code: 'solved', grid }  a trial finished the puzzle
//   { code: 'fixed' }         some cells were forced (applied to grid)
//   { code: 'none' }          no placement dropped, no cell forced
//   { code: 'contradiction' } every placement contradicts
//   { code: 'budget' }        the work budget ran out
const PROBE_MAX = 24;

function placementProbe(grid, puzzle, budget, ws, mpl) {
  const { width: W, height: H, rows, cols } = puzzle;
  const clue = mpl.isRow ? rows[mpl.lineIndex] : cols[mpl.lineIndex - H];
  const cells = extractLine(grid, puzzle, mpl.isRow, mpl.lineIndex, ws);
  const placements = enumeratePlacements(clue, cells, PROBE_MAX + 1);
  if (placements.length === 0) return { code: 'contradiction' };
  const survivors = [];
  // Seeds for a placement trial: the placed line and every perpendicular
  // line through it (their cells changed).
  const seeds = [mpl.lineIndex];
  if (mpl.isRow) {
    for (let x = 0; x < W; x++) seeds.push(H + x);
  } else {
    for (let y = 0; y < H; y++) seeds.push(y);
  }
  for (const p of placements) {
    const trial = grid.slice();
    applyPlacement(trial, puzzle, mpl.isRow, mpl.lineIndex, p);
    const st = countedPropagate(trial, puzzle, ws, budget, seeds);
    if (st === -1 || st === 3) return { code: 'budget' };
    if (st === 2) continue;
    if (st === 0) return { code: 'solved', grid: trial };
    survivors.push(p);
  }
  if (survivors.length === 0) return { code: 'contradiction' };
  const n = mpl.isRow ? W : H;
  const forced = [];
  for (let i = 0; i < n; i++) {
    let allFilled = true;
    let allEmpty = true;
    for (const p of survivors) {
      if (p[i] === 1) allEmpty = false;
      else allFilled = false;
    }
    if (!allFilled && !allEmpty) continue;
    const idx = cellIndex(mpl.isRow, mpl.lineIndex, i, W, H);
    if (grid[idx] !== 0) continue;
    const v = allFilled ? 1 : 2;
    grid[idx] = v;
    forced.push([idx, v]);
  }
  return { code: forced.length > 0 ? 'fixed' : 'none', forced };
}

// One single-cell probing round on a line: try both values of each of its
// unknown cells with a seeded propagation. Same return codes as
// placementProbe.
function probeRound(grid, puzzle, budget, ws, mpl) {
  const { width: W, height: H } = puzzle;
  const forced = [];
  for (const pos of mpl.cells) {
    const idx = cellIndex(mpl.isRow, mpl.lineIndex, pos, W, H);
    let filledBad = false;
    let emptyBad = false;
    let solvedGrid = null;
    for (const v of [1, 2]) {
      const trial = grid.slice();
      trial[idx] = v;
      const st = countedPropagate(trial, puzzle, ws, budget, linesThrough(idx, W, H));
      if (st === -1 || st === 3) return { code: 'budget' };
      if (st === 2) {
        if (v === 1) filledBad = true;
        else emptyBad = true;
      } else if (st === 0) {
        solvedGrid = trial;
      }
    }
    if (solvedGrid) return { code: 'solved', grid: solvedGrid };
    if (filledBad && emptyBad) return { code: 'contradiction' };
    if (filledBad) forced.push([idx, 2]);
    else if (emptyBad) forced.push([idx, 1]);
  }
  if (forced.length === 0) return { code: 'none' };
  for (const [idx, v] of forced) grid[idx] = v;
  return { code: 'fixed', forced };
}

// Probing over a given list of cell indices: try both values of each
// with a seeded propagation; a value that contradicts forces the cell the
// other way. Trials are independent (all read the grid as it stands), so
// all forced cells can be applied together. Returns:
//   { code: 'solved', grid }  a trial finished the puzzle
//   { code: 'fixed', forced } some cells were forced (applied to grid)
//   { code: 'none' }          no cell was forced
//   { code: 'contradiction' } both values of a cell contradict
//   { code: 'budget' }        the work budget ran out
function probeCells(grid, puzzle, budget, ws, cells) {
  const { width: W, height: H } = puzzle;
  const forced = [];
  for (const idx of cells) {
    if (grid[idx] !== 0) continue;
    let filledBad = false;
    let emptyBad = false;
    let solvedGrid = null;
    for (const v of [1, 2]) {
      const trial = grid.slice();
      trial[idx] = v;
      const st = countedPropagate(trial, puzzle, ws, budget, linesThrough(idx, W, H));
      if (st === -1 || st === 3) return { code: 'budget' };
      if (st === 2) {
        if (v === 1) filledBad = true;
        else emptyBad = true;
      } else if (st === 0) {
        solvedGrid = trial;
      }
    }
    if (solvedGrid) return { code: 'solved', grid: solvedGrid };
    if (filledBad && emptyBad) return { code: 'contradiction' };
    if (filledBad) forced.push([idx, 2]);
    else if (emptyBad) forced.push([idx, 1]);
  }
  if (forced.length === 0) return { code: 'none' };
  for (const [idx, v] of forced) grid[idx] = v;
  return { code: 'fixed', forced };
}

// Pick the branching cell: the most balanced unknown cell of the most
// constrained line, by placement counts; try the majority value first.
// Returns { index, value } with value 1 (filled) or 2 (empty), or null.
function chooseBranch(grid, puzzle, ws, mpl) {
  const { width: W, height: H, rows, cols } = puzzle;
  const clue = mpl.isRow ? rows[mpl.lineIndex] : cols[mpl.lineIndex - H];
  const n = mpl.isRow ? W : H;
  const line = extractLine(grid, puzzle, mpl.isRow, mpl.lineIndex, ws);
  let bestCell = -1;
  let bestBalance = -1;
  let bestValue = 1;
  for (const i of mpl.cells) {
    line[i] = 1;
    const filled = countPlacements(clue, line, 512, ws);
    line[i] = 2;
    const empty = countPlacements(clue, line, 512, ws);
    line[i] = 0;
    const balance = Math.min(filled, empty);
    if (balance > bestBalance) {
      bestBalance = balance;
      bestCell = i;
      bestValue = filled >= empty ? 1 : 2;
    }
  }
  if (bestCell < 0) return null;
  return { index: cellIndex(mpl.isRow, mpl.lineIndex, bestCell, W, H), value: bestValue };
}

// The placements of the most constrained line, ordered most
// majority-agreeing first (ties keep enumeration order, deterministic).
function orderedPlacements(grid, puzzle, ws, mpl) {
  const { width: W, height: H, rows, cols } = puzzle;
  const clue = mpl.isRow ? rows[mpl.lineIndex] : cols[mpl.lineIndex - H];
  const cells = extractLine(grid, puzzle, mpl.isRow, mpl.lineIndex, ws);
  const placements = enumeratePlacements(clue, cells, mpl.count + 1);
  const n = mpl.isRow ? W : H;
  const fillCount = new Int32Array(n);
  for (const p of placements) {
    for (let i = 0; i < n; i++) if (p[i] === 1) fillCount[i]++;
  }
  const half = placements.length / 2;
  const scored = placements.map((p, order) => {
    let score = 0;
    for (let i = 0; i < n; i++) {
      const majorityFilled = fillCount[i] > half;
      if ((p[i] === 1) === majorityFilled) score++;
    }
    return { p, score, order };
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map((s) => s.p);
}

// Depth-first search: propagation, then probing rounds while they fix
// cells (full probing at the root, line probing deeper), then branching
// over placements (or a single cell when a line has too many placements).
// `budget` counts DP work units; when it runs out the search gives up
// and the caller keeps the partial grid. `seeds` are the lines the entry
// propagation starts from (null = all lines); `depth` counts branching
// levels below the root. Returns a solved grid, or null.
function search(grid, puzzle, budget, ws, seeds, depth) {
  const { width: W, height: H } = puzzle;
  const g = grid.slice();
  let status = countedPropagate(g, puzzle, ws, budget, seeds ?? null);
  if (status === 2 || status === -1 || status === 3) return null;
  if (status === 0) return g;
  for (;;) {
    if (budget.left <= 0) return null;
    if (depth === 0) {
      // Full probing at the root, in rounds. After the first round only
      // cells on lines that changed since the previous round can gain a
      // new forced value, so later rounds re-probe just those.
      let probeList = null;
      for (;;) {
        if (budget.left <= 0) return null;
        const before = g.slice();
        const list =
          probeList === null
            ? (() => {
                const all = [];
                for (let i = 0; i < g.length; i++) if (g[i] === 0) all.push(i);
                return all;
              })()
            : probeList;
        const pr = probeCells(g, puzzle, budget, ws, list);
        if (pr.code === 'solved') return pr.grid;
        if (pr.code === 'contradiction' || pr.code === 'budget') return null;
        if (pr.code === 'none') break;
        const seen = new Uint8Array(H + W);
        const s = [];
        for (const [idx] of pr.forced) {
          for (const l of linesThrough(idx, W, H)) {
            if (!seen[l]) {
              seen[l] = 1;
              s.push(l);
            }
          }
        }
        status = countedPropagate(g, puzzle, ws, budget, s);
        if (status === 2 || status === -1 || status === 3) return null;
        if (status === 0) return g;
        // Lines that changed in this round (forced cells + cascade).
        const changed = new Uint8Array(H + W);
        for (let i = 0; i < g.length; i++) {
          if (g[i] !== before[i]) {
            for (const l of linesThrough(i, W, H)) changed[l] = 1;
          }
        }
        probeList = [];
        for (let i = 0; i < g.length; i++) {
          if (g[i] !== 0) continue;
          const y = Math.floor(i / W);
          const x = i % W;
          if (changed[y] || changed[H + x]) probeList.push(i);
        }
      }
      break;
    }
    const mpl = minPlacementLine(g, puzzle, ws);
    if (!mpl) return null;
    let pr = null;
    if (mpl.count <= PROBE_MAX) {
      pr = placementProbe(g, puzzle, budget, ws, mpl);
    } else if (mpl.unknowns <= 8) {
      pr = probeRound(g, puzzle, budget, ws, mpl);
    }
    if (pr !== null) {
      if (pr.code === 'solved') return pr.grid;
      if (pr.code === 'contradiction' || pr.code === 'budget') return null;
      if (pr.code === 'fixed') {
        const s = [];
        const seen = new Uint8Array(H + W);
        for (const [idx] of pr.forced) {
          for (const l of linesThrough(idx, W, H)) {
            if (!seen[l]) {
              seen[l] = 1;
              s.push(l);
            }
          }
        }
        status = countedPropagate(g, puzzle, ws, budget, s);
        if (status === 2 || status === -1 || status === 3) return null;
        if (status === 0) return g;
        continue;
      }
    }
    break;
  }
  if (budget.left <= 0) return null;
  const mpl = minPlacementLine(g, puzzle, ws);
  if (!mpl) return null;
  if (mpl.count <= 64) {
    for (const p of orderedPlacements(g, puzzle, ws, mpl)) {
      const trial = g.slice();
      applyPlacement(trial, puzzle, mpl.isRow, mpl.lineIndex, p);
      const seeds2 = [mpl.lineIndex];
      if (mpl.isRow) {
        for (let x = 0; x < W; x++) seeds2.push(H + x);
      } else {
        for (let y = 0; y < H; y++) seeds2.push(y);
      }
      const hit = search(trial, puzzle, budget, ws, seeds2, depth + 1);
      if (hit) return hit;
      if (budget.left <= 0) return null;
    }
    return null;
  }
  const branch = chooseBranch(g, puzzle, ws, mpl);
  if (!branch) return null;
  const first = g.slice();
  first[branch.index] = branch.value;
  const hit = search(first, puzzle, budget, ws, linesThrough(branch.index, W, H), depth + 1);
  if (hit) return hit;
  const second = g.slice();
  second[branch.index] = branch.value === 1 ? 2 : 1;
  return search(second, puzzle, budget, ws, linesThrough(branch.index, W, H), depth + 1);
}

export function solvePuzzle(puzzle) {
  const { width: W, height: H } = puzzle;
  const ws = makeWorkspace(puzzle);
  const grid = new Int8Array(W * H);
  const budget = { left: MAX_WORK_PER_INSTANCE };
  const status = countedPropagate(grid, puzzle, ws, budget, null);
  if (status === 0) return { grid, solved: true, nodes: MAX_WORK_PER_INSTANCE - budget.left };
  if (status === 2 || status === -1 || status === 3) return { grid, solved: false, nodes: MAX_WORK_PER_INSTANCE - budget.left };
  const solvedGrid = search(grid, puzzle, budget, ws, null, 0);
  const nodes = MAX_WORK_PER_INSTANCE - budget.left;
  if (solvedGrid) return { grid: solvedGrid, solved: true, nodes };
  return { grid, solved: false, nodes };
}

// --------------------------------------------------------------------- main

function main() {
  const ids = readdirSync(INPUT_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  for (const id of ids) {
    const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
    const { grid } = solvePuzzle(puzzle);
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle.width, puzzle.height, grid));
  }
}

// Run the main loop only when executed directly (node main.ts); importing
// this file for tests does not run it.
if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();
