# Rubik's Cube solver

A two-phase (Kociemba-style) solver for the make.fun Rubik's Cube
bounty: one program answers 10 scrambled cubes, each solution scored
against par (scramble length minus two) in the half-turn metric.

## Approach

- Cubie model and all move tables are generated at startup from 3D
  geometry: face turns are coordinate rotations, so corner/edge
  destination tables, coordinate move tables (twist, flip, slice,
  corner perm, edge perm, slice perm) and BFS pruning tables are all
  derived, never embedded as literals.
- Phase 1 enumerates G1 states by increasing depth with heuristic
  pruning (twist/flip/slice tables plus a corner-permutation bound).
  G1 nodes near the depth limit are still expanded, so two-move
  excursions out of G1 and back are covered; leaves are deduplicated
  by phase-2 coordinates and evaluated streaming, so an early
  incumbent prunes the rest of the enumeration.
- Phase 2 finishes are optimal by branch-and-bound over the phase-2
  move set, with an exact-result cache.
- Each cube is searched in six frames (three axis classes, each
  plain and inverted), then a window re-optimisation pass tries to
  replace windows of the incumbent with shorter equivalents.
- Budget: the whole set shares one node budget (21M nodes). Every
  search loop charges the same counter, including leaf handling and
  fallback paths, so the budget is an honest bound on work. No wall
  clock is read anywhere: two runs on the same set produce
  byte-identical output.

## Calibration

Measured on the practice set pinned to one CPU: table generation
plus search completes in about 19 s of the 60 s wall, scoring
710,629 against the house baseline's 585,405 (official local grade:
slowest of two executions 25 s). On a freshly drawn set of ten
16–18 move scrambles the same build scored 754,194 in the same
time, so the budget holds across sets with roughly a 2.5x margin
for a slower grader core.
