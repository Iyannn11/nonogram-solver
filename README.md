[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Iyannn11/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Iyannn11/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram solver

A nonogram (paint-by-numbers) solver for the [make.fun bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202): one program answers all 10 instances of a set in a single run.

## Approach

- **Exact line solving.** For every row and column, a forward/backward dynamic program over the clue blocks computes which cells can be filled and which can be empty in some placement consistent with the cells already known. Cells forced one way in every placement are fixed. This is exact per line, not just overlap.
- **Propagation to a fixed point.** A queue of dirty lines; fixing a cell re-solves the perpendicular lines through it.
- **Probing.** When propagation stalls, every unknown cell is tried both ways (full probing at the root; line probing deeper in the tree). A value that contradicts proves the cell the other way, and a trial that finishes is the answer. Trials re-solve only the lines through the tried cell (seeded propagation), so each trial costs a handful of line solves. Later probing rounds only re-try cells on lines that changed.
- **Placement branching.** When probing stalls, the search branches over the placements of the most constrained line (most majority-agreeing first), falling back to single-cell branching when a line has too many placements to enumerate.
- **Deterministic work budget.** The search is bounded by a counter of DP work units — never the wall clock — so two runs of the same input produce byte-identical output. If a puzzle exhausts its budget, the best partial grid found is still written in the required format, so every instance is always answered.

## Usage

```sh
MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts
```

Reads `$MAKEFUN_INPUT_DIR/<id>/puzzle.txt` for each instance and writes
`$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (`#` filled, `.` empty, one line per row). Node 22, standard library only.

## Practice score

**500,000 / 1,000,000** on the kit's practice set (5 of 10 instances solved: i001, i002, i003, i004, i006; all 10 answered in the required format), in ~16 s total on this machine — well inside the 60 s wall budget. The house baseline (line-guess 1.0.0) scores **200,000** on the same set, so this entry beats it by 300,000.
