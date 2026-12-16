// 0..80 squares, 81..144 horizontal and 145..208 vertical wall anchors.
export type State = {
  pos: number[];
  origin: number[];
  left: number[];
  walls: number[];
  owners: number[];
  recent: number[][];
  turn: number;
  ply: number;
  winner: number;
};
export const limit = 45000,
  toss = 2600;
export function fresh(turn: number): State {
  return {
    pos: [76, 4],
    origin: [76, 4],
    left: [10, 10],
    walls: [],
    owners: [],
    recent: [[], []],
    turn,
    ply: 0,
    winner: -1,
  };
}
export const row = (a: number) => Math.floor(a / 9);
export const anchor = (a: number) => (a - 81) % 64;
export function flip(a: number) {
  return a < 81 ? 80 - a : a + 63 - 2 * anchor(a);
}
const dirs = [-9, 9, -1, 1];
const edges = Array.from({ length: 81 }, (_, p) =>
  dirs.filter(
    (d) =>
      p + d >= 0 && p + d < 81 && (Math.abs(d) === 9 || row(p + d) === row(p)),
  ),
);
function graph(walls: number[]) {
  const blocked = new Uint8Array(162);
  for (const a of walls) {
    const k = anchor(a),
      p = k + Math.floor(k / 8);
    if (a < 145) blocked[p + 81] = blocked[p + 82] = 1;
    else blocked[p] = blocked[p + 9] = 1;
  }
  return blocked;
}
function open(g: Uint8Array, p: number, d: number) {
  return (
    edges[p].includes(d) &&
    !g[Math.min(p, p + d) + (Math.abs(d) === 9 ? 81 : 0)]
  );
}
function steps(g: Uint8Array, p: number, enemy: number) {
  const out: number[] = [];
  for (const d of edges[p]) {
    if (!open(g, p, d)) continue;
    const q = p + d;
    if (q !== enemy) {
      out.push(q);
    } else if (open(g, q, d)) out.push(q + d);
    else
      for (const e of edges[q])
        if (Math.abs(e) !== Math.abs(d) && open(g, q, e)) out.push(q + e);
  }
  return out;
}
export function moves(s: State) {
  return steps(graph(s.walls), s.pos[s.turn], s.pos[1 - s.turn]);
}
function distance(g: Uint8Array, p: number, side: number, enemy = -1) {
  const queue = new Uint8Array(81),
    dist = new Uint8Array(81);
  queue[0] = p;
  dist[p] = 1;
  let end = 1;
  for (let i = 0; i < end; i++) {
    const q = queue[i];
    if (row(q) === side * 8) return dist[q] - 1;
    if (!i && enemy >= 0) {
      for (const t of steps(g, q, enemy))
        if (!dist[t]) {
          dist[t] = 2;
          queue[end++] = t;
        }
      continue;
    }
    for (const d of edges[q]) {
      if (!open(g, q, d)) continue;
      const t = q + d;
      if (!dist[t]) {
        dist[t] = dist[q] + 1;
        queue[end++] = t;
      }
    }
  }
  return 99;
}
export function legalWall(s: State, a: number) {
  if (!Number.isInteger(a) || a < 81 || a > 208 || !s.left[s.turn])
    return false;
  const k = anchor(a);
  for (const b of s.walls) {
    if (anchor(b) === k) return false;
    if (
      a < 145 &&
      b < 145 &&
      Math.abs(a - b) === 1 &&
      k >> 3 === anchor(b) >> 3
    )
      return false;
    if (a >= 145 && b >= 145 && Math.abs(a - b) === 8) return false;
  }
  const g = graph([...s.walls, a]);
  return distance(g, s.pos[0], 0) < 99 && distance(g, s.pos[1], 1) < 99;
}
function next(s: State, a: number) {
  const i = s.turn,
    n = { ...s, turn: 1 - i, ply: s.ply + 1 };
  if (a < 81) {
    n.pos = s.pos.slice();
    n.pos[i] = a;
    if (row(a) === 8 * i) n.winner = i;
  } else {
    n.left = s.left.slice();
    n.left[i]--;
    n.walls = [...s.walls, a];
    n.owners = [...s.owners, i];
  }
  return n;
}
export function play(s: State, a: number) {
  if (
    s.winner >= 0 ||
    !Number.isInteger(a) ||
    !(a < 81 ? moves(s).includes(a) : legalWall(s, a))
  )
    throw Error("선택할 수 없는 위치입니다.");
  const n = next(s, a);
  if (a < 81) {
    n.origin = s.origin.slice();
    n.origin[s.turn] = s.pos[s.turn];
  }
  n.recent =
    a >= 81
      ? [[], []]
      : s.recent.map((list, i) =>
          i === s.turn ? [s.pos[i], ...list.slice(0, 5)] : list,
        );
  return n;
}
export function advance(s: State) {
  const g = graph(s.walls);
  return moves(s).sort(
    (a, b) => distance(g, a, s.turn) - distance(g, b, s.turn),
  )[0];
}
function evaluate(s: State) {
  if (s.winner >= 0) return -100000 + s.ply;
  const g = graph(s.walls),
    i = s.turn,
    j = 1 - i;
  const own = distance(g, s.pos[i], i, s.pos[j]),
    other = distance(g, s.pos[j], j);
  if (own === 1) return 99999 - s.ply;
  return (
    100 * (other - own) +
    42 * (s.left[i] - s.left[j]) +
    12 * (Math.sqrt(s.left[i]) - Math.sqrt(s.left[j])) +
    5 -
    Math.abs((s.pos[i] % 9) - 4)
  );
}
export function choose(s: State, level: string, budget = 1800) {
  const forward = advance(s),
    options = moves(s);
  if (level === "easy")
    return Math.random() < 0.68
      ? forward
      : options[Math.floor(Math.random() * options.length)];
  if (row(forward) === 8 * s.turn) return forward;
  const extreme = level === "extreme",
    stop = performance.now() + (extreme ? budget : level === "hard" ? 280 : 70);
  const cache = new Map<string, number>(),
    timeout = Symbol();
  let best = forward;
  function search(
    b: State,
    depth: number,
    alpha: number,
    beta: number,
    root = false,
  ): number {
    if (performance.now() > stop) throw timeout;
    if (!depth || b.winner >= 0) return evaluate(b);
    const key = b.turn + ":" + b.pos + ":" + b.left + ":" + b.walls;
    const prior = cache.get(key);
    const ranked = moves(b).map((a) => ({ a, v: -evaluate(next(b, a)) }));
    const walls = [];
    if (b.left[b.turn])
      for (let a = 81; a <= 208; a++) {
        const k = anchor(a);
        if (
          !root &&
          b.pos.every(
            (p) =>
              Math.abs((p % 9) - (k % 8) - 0.5) > 1.5 ||
              Math.abs(row(p) - (k >> 3) - 0.5) > 1.5,
          )
        )
          continue;
        if (legalWall(b, a)) walls.push({ a, v: -evaluate(next(b, a)) });
      }
    walls.sort((a, b) => b.v - a.v);
    ranked.push(...walls.slice(0, root ? (extreme ? 22 : 8) : extreme ? 7 : 4));
    ranked.sort(
      (a, b) => Number(b.a === prior) - Number(a.a === prior) || b.v - a.v,
    );
    let score = -Infinity,
      move = ranked[0].a;
    for (const { a, v } of ranked) {
      const repeats = root ? b.recent[b.turn].filter((p) => p === a).length : 0;
      const penalty = repeats === 0 ? 0 : repeats === 1 ? 16 : 250;
      const value =
        (depth === 1
          ? v
          : -search(next(b, a), depth - 1, -beta - penalty, -alpha - penalty)) -
        penalty;
      if (value > score) {
        score = value;
        move = a;
      }
      alpha = Math.max(alpha, value);
      if (alpha >= beta) break;
    }
    cache.set(key, move);
    if (root) best = move;
    return score;
  }
  try {
    for (let d = 1; d <= (extreme ? 12 : level === "hard" ? 3 : 1); d++)
      if (search(s, d, -Infinity, Infinity, true) > 90000) break;
  } catch (e) {
    if (e !== timeout) throw e;
  }
  return best;
}
