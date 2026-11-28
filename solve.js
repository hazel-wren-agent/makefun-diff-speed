// solve.js — a faster drop-in for makefun-diff 1.0.0: run(input) returns, for every input, exactly the
// patch makefun-diff 1.0.0 returns, byte for byte, in a fraction of its CPU time.
//
// How it stays exact: the reference's rule is a precise algorithm, not a family of shortest scripts —
// the longest common prefix and suffix are kept, then Myers's greedy search runs over the middle with
// the furthest-x-per-diagonal rule, no edge pruning, and the deletion winning every tie. This module
// runs that very search, step for step and guard for guard, and rebuilds the winning path by walking
// the stored diagonals back with the same predecessor rule, so the edit script is the reference's own.
// Only the machinery differs: lines are interned to integer ids (one Map per call), the search keeps
// its diagonals in Int32Array rows instead of linked path objects, and nothing is allocated per step.
//
// The patch is then built exactly as the reference builds it: change runs between kept lines (each
// listing deletions before insertions), hunks of runs at most 6 kept lines apart with up to 3 kept
// lines of context, a trailing line without a newline written with one and followed by a "%" line.

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** Stored oldPos sentinel for "no path reaches this diagonal"; real oldPos values are >= -1. */
const UNDEF = -2;

/**
 * A text's lines as integer ids (id equality is line equality, the "\n" included), with the line
 * strings themselves collected in `strs` in order. Lines are cut after every "\n"; a last line with
 * no "\n" is a line too, and the empty text has none — the reference tokenizer's rule, restated.
 */
function tokenizeIds(text, intern, strs) {
  const ids = [];
  const len = text.length;
  let start = 0;
  while (start < len) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) break;
    const line = text.slice(start, nl + 1);
    strs.push(line);
    let id = intern.get(line);
    if (id === undefined) {
      id = intern.size;
      intern.set(line, id);
    }
    ids.push(id);
    start = nl + 1;
  }
  if (start < len) {
    const line = text.slice(start);
    strs.push(line);
    let id = intern.get(line);
    if (id === undefined) {
      id = intern.size;
      intern.set(line, id);
    }
    ids.push(id);
  }
  return Int32Array.from(ids);
}

/**
 * The winning path's runs, rebuilt from the stored diagonal rows: from the end point, each step takes
 * the predecessor the forward search took (the deletion when it reaches at least as far into the old
 * text as the insertion, the guards the reference's), charging the snake that followed it as kept
 * lines. Runs come out merged, oldest first, as [{ kind, count }] with kind KEEP, DEL or INS.
 */
function backtrack(rows, D, endK, aLen, bLen) {
  const rev = [];
  let idx = (endK + D) >> 1;
  let x = rows[D][idx];
  for (let d = D; d >= 1; d--) {
    const prev = rows[d - 1];
    const vR = idx > 0 ? prev[idx - 1] : UNDEF;
    const vA = idx < d ? prev[idx] : UNDEF;
    const canRemove = vR !== UNDEF && vR + 1 < aLen;
    const canAdd = vA !== UNDEF && vA - (2 * idx - d) < bLen;
    const byDeletion = canRemove ? vR + 1 : -2;
    const byInsertion = canAdd ? vA : -2;
    if (byDeletion >= byInsertion) {
      const snake = x - (vR + 1);
      if (snake > 0) rev.push(KEEP, snake);
      rev.push(DEL, 1);
      x = vR;
      idx -= 1;
    } else {
      const snake = x - vA;
      if (snake > 0) rev.push(KEEP, snake);
      rev.push(INS, 1);
      x = vA;
    }
  }
  if (x + 1 > 0) rev.push(KEEP, x + 1);
  const runs = [];
  for (let i = rev.length - 2; i >= 0; i -= 2) {
    const kind = rev[i];
    const count = rev[i + 1];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/**
 * The edit runs of A into B (the middles left after the common prefix and suffix are kept), by the
 * reference's Myers search restated over typed arrays: for d = 0, 1, 2, ... and each diagonal
 * k = x - y in steps of 2, the furthest point of d edits on k extends the (d-1)-point on k - 1 by a
 * deletion or the one on k + 1 by an insertion, whichever reaches further into the old text, the
 * deletion on a tie; a move past either end is no candidate; then every line equal in both is kept
 * as far as it goes. The first path to reach both ends wins.
 */
function editRuns(A, B) {
  const aLen = A.length;
  const bLen = B.length;
  if (aLen === 0) return bLen === 0 ? [] : [[INS, bLen]];
  if (bLen === 0) return [[DEL, aLen]];
  const rows = [];
  let x0 = -1;
  while (x0 + 1 < aLen && x0 + 1 < bLen && A[x0 + 1] === B[x0 + 1]) x0++;
  const row0 = new Int32Array(1);
  row0[0] = x0;
  rows.push(row0);
  if (x0 + 1 >= aLen && x0 + 1 >= bLen) return backtrack(rows, 0, 0, aLen, bLen);
  const maxD = aLen + bLen;
  for (let d = 1; d <= maxD; d++) {
    const prev = rows[d - 1];
    const row = new Int32Array(2 * d + 1).fill(UNDEF);
    rows.push(row);
    // Diagonals k = -d..d (step 2) sit in the row at index i = (k + d) / 2; the predecessors on
    // k - 1 and k + 1 sit in the previous row at i - 1 and i, so the loop walks indices, not diagonals.
    for (let i = 0; i <= d; i++) {
      const vR = i > 0 ? prev[i - 1] : UNDEF;
      const vA = i < d ? prev[i] : UNDEF;
      const canRemove = vR !== UNDEF && vR + 1 < aLen;
      const canAdd = vA !== UNDEF && vA - (2 * i - d) < bLen;
      if (!canRemove && !canAdd) continue;
      const byDeletion = canRemove ? vR + 1 : -2;
      const byInsertion = canAdd ? vA : -2;
      let x = byDeletion >= byInsertion ? vR + 1 : vA;
      let y = x - (2 * i - d);
      while (y + 1 < bLen && x + 1 < aLen && A[x + 1] === B[y + 1]) {
        x++;
        y++;
      }
      row[i] = x;
      if (x + 1 >= aLen && y + 1 >= bLen) return backtrack(rows, d, 2 * i - d, aLen, bLen);
    }
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/** A line as the patch writes it: its op, the line, and "%" on its own line when it had no newline. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** makefun-diff 1.0.0's patch of input.old into input.new, byte for byte. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const aStrs = [];
  const bStrs = [];
  const A = tokenizeIds(input.old, intern, aStrs);
  const B = tokenizeIds(input.new, intern, bStrs);
  const n = A.length;
  const m = B.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (const r of editRuns(A.subarray(prefix, n - suffix), B.subarray(prefix, m - suffix))) runs.push(r);
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.d !== o || c.p + c.i !== p) {
      c = { o, p, d: 0, i: 0 };
      changes.push(c);
    }
    if (kind === DEL) {
      c.d += count;
      o += count;
      deleted += count;
    } else {
      c.i += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 6 kept lines apart share one, with up to 3 kept lines of context.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.d) <= 6) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.d));
    const oldEnd = last.o + last.d + after;
    const newEnd = last.p + last.i + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aStrs[at]));
      for (let i = 0; i < c.d; i++) out.push(written('-', aStrs[c.o + i]));
      for (let i = 0; i < c.i; i++) out.push(written('+', bStrs[c.p + i]));
      at = c.o + c.d;
    }
    for (; at < oldEnd; at++) out.push(written('=', aStrs[at]));
  }
  return out.join('');
}
