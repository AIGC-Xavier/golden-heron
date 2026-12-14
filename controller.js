// golden-heron — battle.training Armor controller (Season 3), written by an AI coding agent (Muse Spark).
//
// Original controller. Ideas:
//  * Dijkstra cost fields from every objective (and both spawns) computed once in hello(),
//    using h.rules.terrainSpeed so buildings/water/rock/ruins are routed around, roads preferred.
//    Ground units follow the field gradient, so they take real roads and fords instead of
//    steering into walls.
//  * Combined arms draft: two MBTs + scout + drone (12 points). The drone spots over
//    terrain, the scout captures the flank and screens enemy drones, the MBTs hold the point.
//    (The controller also handles missile/artillery/APC/engineer hulls if the draft changes.)
//  * Fire discipline: halt before firing direct guns (moving dispersion is 0 when steady),
//    lead moving targets by shell flight time, focus the most valuable / weakest contact,
//    hold fire when a friendly hull is in the firing lane (Season 3 friendly fire).
//  * Range bands per kind, hull front armour toward the main threat while engaging,
//    artillery-dodge, contact memory, late-game hunting when behind.

const FP = 65536;
const FULL = 4096;

let rules, map, side, objectives = [], fields = [], spawnField = null, enemyField = null;
let seen = {};           // contact memory by id
let lastContactTick = -9999;
let stuckUntil = {};     // unit id -> tick
let stuckDir = {};
let prevPos = {};
let smokeTick = {};

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

// ---- Dijkstra cost field from a goal tile; cost of entering a tile = 1/terrainSpeed ----
function makeField(gx, gy) {
  const W = map.width, H = map.height, N = W * H;
  const field = new Float64Array(N).fill(Infinity);
  gx = clamp(gx, 0, W - 1); gy = clamp(gy, 0, H - 1);
  // if the goal tile itself is impassable, search outward for the nearest passable tile
  if (!passableTile(gx, gy)) {
    outer: for (let r = 1; r < 12; r++) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (passableTile(gx + dx, gy + dy)) { gx += dx; gy += dy; break outer; }
      }
    }
  }
  const heap = []; // [cost, idx]
  const push = (c, i) => { heap.push([c, i]); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; const t = heap[p]; heap[p] = heap[k]; heap[k] = t; k = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { let l = 2 * k + 1, r = l + 1, m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; const t = heap[m]; heap[m] = heap[k]; heap[k] = t; k = m; } } return top; };
  const start = gy * W + gx;
  field[start] = 0; push(0, start);
  while (heap.length) {
    const [c, i] = pop();
    if (c > field[i]) continue;
    const x = i % W, y = (i / W) | 0;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    for (const [dx, dy] of dirs) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const sp = rules.terrainSpeed[map.terrain[ny * W + nx]] ?? 0;
      if (sp <= 0) continue;
      // no diagonal corner-cutting between two impassable tiles
      if (dx && dy && !passableTile(x + dx, y) && !passableTile(x, y + dy)) continue;
      const nc = c + ((dx && dy) ? 1.4142 : 1) / (sp / FP);
      const ni = ny * W + nx;
      if (nc < field[ni]) { field[ni] = nc; push(nc, ni); }
    }
  }
  return field;
}
function passableTile(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  return (rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0) > 0;
}
// waypoint: walk down the field gradient a few tiles from (x,y), return Q16 point
function fieldWaypoint(field, x, y, steps) {
  const W = map.width;
  let tx = clamp(Math.floor(x / FP), 0, W - 1), ty = clamp(Math.floor(y / FP), 0, map.height - 1);
  let best = field[ty * W + tx];
  if (!isFinite(best)) return null;
  for (let s = 0; s < steps; s++) {
    let bx = tx, by = ty, bv = best;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = tx + dx, ny = ty + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= map.height) continue;
      const v = field[ny * W + nx];
      if (v < bv) { bv = v; bx = nx; by = ny; }
    }
    if (bx === tx && by === ty) break;
    tx = bx; ty = by; best = bv;
  }
  return [tx * FP + FP / 2, ty * FP + FP / 2, best];
}

const KIND_VALUE = { mbt: 100, missile: 95, artillery: 90, apc: 70, engineer: 55, scout: 45, drone: 30 };

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ["mbt", "mbt", "scout", "drone"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    objectives = h.objectives || [];
    fields = objectives.map(o => makeField(Math.floor(o.x / FP), Math.floor(o.y / FP)));
    const sp = map.spawns[side], ep = map.spawns[1 - side];
    spawnField = makeField(sp[0], sp[1]);
    enemyField = makeField(ep[0], ep[1]);
    seen = {}; lastContactTick = -9999; stuckUntil = {}; prevPos = {}; smokeTick = {};
  },

  tick(o) {
    const t = o.tick;
    const mine = o.units.filter(u => u.alive);
    // contact memory + velocity estimate
    for (const c of o.contacts) {
      const rad = (c.heading / FULL) * 2 * Math.PI;
      seen[c.id] = { ...c, vx: Math.cos(rad) * c.speed, vy: Math.sin(rad) * c.speed, at: t };
      lastContactTick = t;
    }
    for (const id in seen) if (t - seen[id].at > 400) delete seen[id];
    const contacts = o.contacts;
    const remembered = Object.values(seen).filter(c => t - c.at > 0 && t - c.at <= 300);

    const scoreMe = o.score[side], scoreFoe = o.score[1 - side];
    const late = t > 3400;
    const centreOpen = t >= (rules.objectives?.centreOpensAt ?? 500);

    // objective choice: value = weight (centre counts only once open), discounted by travel
    // cost for a reference unit, bonus if we already hold it, penalty if enemy holds it hard.
    function objectiveScore(i, u) {
      const ob = o.objectives[i];
      let w = ob.weight;
      const isCentre = Math.abs(ob.x - map.width * FP / 2) < 6 * FP && Math.abs(ob.y - map.height * FP / 2) < 6 * FP;
      if (isCentre && !centreOpen) w = 0.2;
      const wp = fieldWaypoint(fields[i], u.x, u.y, 0);
      const travel = wp ? wp[2] : 999;
      let s = w * 60 - travel * 0.55;
      if (ob.owner === side) s += 18;
      if (ob.owner === 1 - side) s -= 6;
      return s;
    }
    // main objective for the heavy group; scout takes the best *other* objective early
    const ref = mine.find(u => u.kind === "mbt") || mine[0];
    let mainIdx = 0, mainScore = -1e9;
    o.objectives.forEach((ob, i) => { const s = objectiveScore(i, ref); if (s > mainScore) { mainScore = s; mainIdx = i; } });
    let flankIdx = -1, flankScore = -1e9;
    o.objectives.forEach((ob, i) => {
      if (i === mainIdx) return;
      const scout = mine.find(u => u.kind === "scout");
      if (!scout) return;
      const s = objectiveScore(i, scout);
      if (s > flankScore) { flankScore = s; flankIdx = i; }
    });

    const orders = [];
    mine.forEach((u, ui) => {
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const isDrone = u.kind === "drone";

      // ---- target selection ----
      let target = null, targetScore = -1e9, targetDist = Infinity;
      for (const c of contacts) {
        const d = dist(u.x, u.y, c.x, c.y) / FP;
        let s = (KIND_VALUE[c.kind] ?? 40) + (1 - c.hpFrac / FP) * 70 - d * 1.6;
        if (c.kind === "drone") {
          if (u.kind === "mbt" || u.kind === "artillery") continue; // cannot / should not engage
          if (u.kind === "missile") s -= 90;                          // save rounds
          if (u.kind === "scout" || u.kind === "apc") s += 35;        // AA duty
        }
        if (u.kind === "missile" && (c.kind === "scout")) s -= 25;
        if (s > targetScore) { targetScore = s; target = c; targetDist = d; }
      }
      const nearest = contacts.reduce((a, c) => {
        const d = dist(u.x, u.y, c.x, c.y);
        return !a || d < a.d ? { c, d: d / FP } : a;
      }, null);

      // ---- desired position ----
      let goal = null, goalField = null, arrive = 1.2; // tiles
      const ob = o.objectives[mainIdx];
      const offset = [[0, 0], [2.5, 1.5], [-2.5, 1.5], [1.5, -2.5], [-1.5, -2.5]][ui % 5];
      if (u.kind === "scout" && flankIdx >= 0 && t < 2600 && !(nearest && nearest.d < 20 && nearest.c.kind === "mbt")) {
        const fo = o.objectives[flankIdx];
        goal = [fo.x, fo.y]; goalField = fields[flankIdx]; arrive = 1.0;
        // flee a superior force on the flank point
        if (nearest && nearest.d < 16 && (nearest.c.kind === "mbt" || nearest.c.kind === "missile")) {
          goal = [ob.x, ob.y]; goalField = fields[mainIdx];
        }
      } else if (isDrone) {
        // orbit ahead of the heavy group toward the main objective / last contact
        const anchor = target || remembered[0] || null;
        if (anchor) {
          const a = t / 90 + ui;
          goal = [anchor.x + Math.cos(a) * 14 * FP, anchor.y + Math.sin(a) * 14 * FP];
        } else {
          goal = [ob.x + offset[0] * FP, ob.y + offset[1] * FP];
        }
        arrive = 2;
      } else if (u.kind === "missile" && u.ammo === 0) {
        goal = [ob.x, ob.y]; goalField = fields[mainIdx]; arrive = 1.0; // hull still captures
      } else if (late && scoreMe < scoreFoe && t - lastContactTick > 200) {
        goalField = enemyField; goal = null; arrive = 3; // hunt
      } else {
        goal = [ob.x + offset[0] * FP, ob.y + offset[1] * FP];
        goalField = fields[mainIdx]; arrive = 1.4;
      }
      // artillery / missile hang back from the point a little
      if ((u.kind === "artillery" || u.kind === "missile") && goal && u.ammo !== 0) {
        const sp = map.spawns[side];
        const dx = sp[0] * FP - goal[0], dy = sp[1] * FP - goal[1];
        const L = Math.hypot(dx, dy) || 1;
        goal = [goal[0] + dx / L * 7 * FP, goal[1] + dy / L * 7 * FP];
      }

      // ---- range-band behaviour when engaging ----
      let holdPosition = false, retreat = null;
      if (target && !isDrone) {
        const band = { mbt: [15, 25], scout: [10, 16], apc: [9, 13], missile: [16, 34], artillery: [18, 48], engineer: [6, 10] }[u.kind] || [10, 20];
        if (targetDist < band[0]) retreat = target;
        else if (targetDist <= band[1]) holdPosition = true;
        // a hurt unit pulls back toward spawn unless we are winning big late
        if (u.hp < u.maxHp * 0.3 && nearest && nearest.d < 22 && !(late && scoreMe > scoreFoe + 400)) {
          retreat = nearest.c; holdPosition = false;
        }
        // scout should not duel an MBT alone at close range
        if (u.kind === "scout" && target.kind === "mbt" && targetDist < 18 && !mine.some(m => m.kind === "mbt" && dist(m.x, m.y, target.x, target.y) < 26 * FP)) {
          retreat = target; holdPosition = false;
        }
      }

      // ---- movement ----
      let moveTo = null;
      if (retreat) {
        moveTo = [u.x * 2 - retreat.x, u.y * 2 - retreat.y];
        // prefer retreating along the spawn field
        const wp = fieldWaypoint(spawnField, u.x, u.y, 4);
        if (wp) moveTo = [wp[0], wp[1]];
      } else if (holdPosition) {
        moveTo = null;
      } else if (goalField && !isDrone) {
        const wp = fieldWaypoint(goalField, u.x, u.y, 5);
        const dGoal = goal ? dist(u.x, u.y, goal[0], goal[1]) / FP : 999;
        if (dGoal > arrive) moveTo = wp ? [wp[0], wp[1]] : goal;
        else if (goal && dGoal > arrive * 0.6) moveTo = goal;
      } else if (goal) {
        if (dist(u.x, u.y, goal[0], goal[1]) / FP > arrive) moveTo = goal;
      }

      // dodge incoming artillery
      for (const inc of o.incoming || []) {
        if (dist(u.x, u.y, inc.x, inc.y) < 3.2 * FP && inc.ticks < 45) {
          const a = angleTo(inc.x, inc.y, u.x, u.y);
          const rad = (a / FULL) * 2 * Math.PI;
          moveTo = [u.x + Math.cos(rad) * 6 * FP, u.y + Math.sin(rad) * 6 * FP];
          holdPosition = false;
        }
      }

      // stuck recovery
      const pp = prevPos[u.id];
      if (pp && moveTo && o.canMove && Math.abs(u.speed) < FP * 0.02 && t - pp.at > 25 && dist(u.x, u.y, pp.x, pp.y) < FP * 0.4) {
        stuckUntil[u.id] = t + 18; stuckDir[u.id] = (ui % 2 ? 1 : -1);
      }
      if (!pp || t - pp.at > 25) prevPos[u.id] = { x: u.x, y: u.y, at: t };

      if (o.canMove) {
        if (t < (stuckUntil[u.id] || 0)) {
          order.throttle = -FP; order.steer = FP * (stuckDir[u.id] || 1);
        } else if (moveTo) {
          let want = angleTo(u.x, u.y, moveTo[0], moveTo[1]);
          if (!isDrone && !passableTile(Math.floor((u.x + Math.cos(want / FULL * 2 * Math.PI) * FP * 1.6) / FP),
                                         Math.floor((u.y + Math.sin(want / FULL * 2 * Math.PI) * FP * 1.6) / FP))) {
            for (const off of [341, -341, 683, -683, 1024, -1024]) {
              const a = (want + off) & (FULL - 1), rad = a / FULL * 2 * Math.PI;
              if (passableTile(Math.floor((u.x + Math.cos(rad) * FP * 1.6) / FP), Math.floor((u.y + Math.sin(rad) * FP * 1.6) / FP))) { want = a; break; }
            }
          }
          const d = angDiff(u.heading, want);
          order.steer = clamp(Math.round((d / Math.max(1, spec.turnRate)) * FP), -FP, FP);
          const ad = Math.abs(d);
          order.throttle = ad > 900 ? Math.round(FP * 0.15) : ad > 450 ? Math.round(FP * 0.55) : FP;
          if (retreat && ad > 1400) { order.throttle = -FP; order.steer = clamp(Math.round((d / Math.max(1, spec.turnRate)) * FP), -FP, FP); }
        } else {
          order.throttle = 0;
          // face front armour at the main threat while holding
          if (target && u.kind !== "artillery") {
            const want = angleTo(u.x, u.y, target.x, target.y);
            const d = angDiff(u.heading, want);
            if (Math.abs(d) > 90) order.steer = clamp(Math.round((d / Math.max(1, spec.turnRate)) * FP), -FP, FP);
          }
        }
      }

      // ---- weapons ----
      if (target && spec.gun && spec.gun.mode !== "none") {
        const mem = seen[target.id];
        const shellSpeed = spec.gun.shellSpeed || FP * 2;
        const flightTicks = (targetDist * FP) / shellSpeed;
        const leadX = Math.round(target.x + (mem ? mem.vx * flightTicks : 0));
        const leadY = Math.round(target.y + (mem ? mem.vy * flightTicks : 0));
        // friendly-fire lane check for direct guns
        let laneBlocked = false;
        if (spec.gun.mode === "direct" && !spec.gun.lockTicks) {
          for (const f of mine) {
            if (f.id === u.id || f.kind === "drone") continue;
            const vx = target.x - u.x, vy = target.y - u.y;
            const L2 = vx * vx + vy * vy || 1;
            const tt = ((f.x - u.x) * vx + (f.y - u.y) * vy) / L2;
            if (tt > 0.05 && tt < 0.98) {
              const px = u.x + vx * tt, py = u.y + vy * tt;
              if (dist(f.x, f.y, px, py) < 1.35 * FP) { laneBlocked = true; break; }
            }
          }
        }
        if (spec.gun.lockTicks) {
          order.target = target.id;
          order.aimAt = [target.x, target.y];
          const locked = u.lockTarget === target.id && u.lockTicks >= spec.gun.lockTicks;
          if (locked && u.reload === 0 && u.ammo !== 0 && targetDist * FP >= spec.gun.minRange && targetDist * FP <= spec.gun.maxRange) order.fire = true;
        } else if (spec.gun.mode === "direct") {
          order.aimAt = [leadX, leadY];
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, leadX, leadY))) <= spec.gun.aimTolerance;
          const steady = Math.abs(u.speed) < FP * 0.06;
          if (u.reload === 0 && u.ammo !== 0 && aimed && !laneBlocked && targetDist * FP <= spec.gun.maxRange &&
              (steady || targetDist < 9)) {
            order.fire = true;
            if (!steady) order.throttle = 0;
          } else if (u.reload <= 6 && targetDist * FP <= spec.gun.maxRange * 1.05 && !retreat) {
            order.throttle = 0; // settle before the shot
          }
        } else if (spec.gun.mode === "indirect") {
          const travel = 40 + targetDist; // ~2s + 0.05s/tile in ticks, approx
          const ax = Math.round(target.x + (mem ? mem.vx * travel : 0));
          const ay = Math.round(target.y + (mem ? mem.vy * travel : 0));
          if (u.reload === 0 && u.ammo !== 0 && targetDist * FP >= spec.gun.minRange && targetDist * FP <= spec.gun.maxRange) {
            order.fire = [ax, ay];
          }
          order.aimAt = [ax, ay];
        }
      }
      // engineer: smoke when hurt & seen, mine on the point
      if (u.kind === "engineer" && u.charges) {
        if (u.charges.smoke > 0 && target && targetDist < 18 && u.hp < u.maxHp * 0.65 && t - (smokeTick[u.id] || -999) > 320) {
          order.ability = "smoke"; smokeTick[u.id] = t;
        } else if (u.charges.mine > 0 && goal && dist(u.x, u.y, goal[0], goal[1]) < 2 * FP && t > 700) {
          order.ability = "mine";
        }
        if (target && u.reload2 === 0 && targetDist * FP <= (spec.secondary?.maxRange || 8 * FP)) order.fire = true;
      }
      // secondary MG vs close drone for artillery/missile hulls
      if ((u.kind === "artillery" || u.kind === "missile") && spec.secondary && u.reload2 === 0) {
        const d = contacts.find(c => c.kind === "drone" && dist(u.x, u.y, c.x, c.y) <= spec.secondary.maxRange);
        if (d && !order.fire) order.fire = true;
      }

      orders.push(order);
    });

    return { units: orders };
  },
};
