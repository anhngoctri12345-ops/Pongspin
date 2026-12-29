// Deterministic 3D Table Tennis Physics Engine & Trajectory Predictor
// Strict constraint: ZERO Math.random() anywhere in this module.
// Right-handed Three.js coordinates: +X right, +Y up, +Z toward player, -Z toward bot.
// Metric units: 1 unit = 1 meter.

export const CONSTANTS = Object.freeze({
  BALL_RADIUS: 0.020,
  BALL_MASS: 0.0027,
  BALL_AREA: Math.PI * 0.020 * 0.020,
  RHO_AIR: 1.225,
  MU_AIR: 1.81e-5,
  GRAVITY: 9.81,
  SPIN_DECAY: 0.08,
  FIXED_DT: 1 / 240,
  MAX_ACCUM_DT: 0.05,

  // Regulation table (meters)
  TABLE_Y: 0.76,
  TABLE_LENGTH: 2.74,
  TABLE_WIDTH: 1.525,
  TABLE_HALF_Z: 1.37,
  TABLE_HALF_X: 0.7625,

  // Regulation net (meters)
  NET_HALF_X: 0.915,
  NET_HEIGHT: 0.1525,
  NET_TOP_Y: 0.76 + 0.1525, // 0.9125
  NET_TAPE_MARGIN: 0.02,

  // Bounce & contact coefficients
  TABLE_RESTITUTION: 0.89,
  TABLE_FRICTION: 0.25,
  NET_RESTITUTION: 0.25,

  // Paddle hitbox & baseline geometry
  HIT_HALF_W: 0.115,
  HIT_HALF_H: 0.125,
  PLAYER_BASE_Z: 1.52,
  PLAYER_MIN_Z: 1.39,
  PLAYER_MAX_Z: 1.72,
  BOT_BASE_Z: -1.52,
  BOT_MIN_Z: -1.72,
  BOT_MAX_Z: -1.39,
  PADDLE_MAX_X: 0.96,

  // Symmetric 0.50s rapid-click power charge system
  POWER_WINDOW_DURATION: 0.50,
  POWER_SLOWMO_SCALE: 0.12,
  MAX_POWER_CLICKS: 8,

  // Match bounds
  OUT_Z: 2.75,
  OUT_X: 2.25,
});

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function vec3(x = 0, y = 0, z = 0) {
  return { x, y, z };
}

export function cloneVec3(v) {
  return { x: v.x, y: v.y, z: v.z };
}

/**
 * Shared click-to-power formula used identically by BOTH Player and Bot.
 * Clamps clicks to [0, 8], linearly scaling return speed from 0.90x to 1.75x
 * and boosting spin potency up to 1.45x.
 */
export function computeClickPower(clicks) {
  const clamped = clamp(Math.floor(clicks || 0), 0, CONSTANTS.MAX_POWER_CLICKS);
  const ratio = clamped / CONSTANTS.MAX_POWER_CLICKS;
  const speedScale = 0.90 + ratio * (1.75 - 0.90);
  const spinScale = 1.00 + ratio * 0.45;
  let tier = 'SOFT';
  if (clamped >= 7) tier = 'OVERDRIVE';
  else if (clamped >= 5) tier = 'SMASH';
  else if (clamped >= 3) tier = 'DRIVE';
  return {
    clicks: clamped,
    ratio,
    speedScale,
    spinScale,
    tier,
    isOverdrive: clamped >= 7,
  };
}

/**
 * Compute total ball acceleration (gravity + Reynolds drag + Watts-Ferrer Magnus).
 */
export function computeAeroAccel(vx, vy, vz, wx, wy, wz) {
  const r = CONSTANTS.BALL_RADIUS;
  const m = CONSTANTS.BALL_MASS;
  const A = CONSTANTS.BALL_AREA;
  const rho = CONSTANTS.RHO_AIR;

  const vMag = Math.hypot(vx, vy, vz);
  let ax = 0;
  let ay = -CONSTANTS.GRAVITY;
  let az = 0;

  if (vMag > 1e-7) {
    // Reynolds number & smooth drag coefficient
    const Re = (rho * vMag * 2 * r) / CONSTANTS.MU_AIR;
    const Cd = 0.55 - 0.08 / (1 + Math.exp(1.5e-4 * (Re - 28000)));
    const dragFactor = (-0.5 * rho * A * Cd * vMag) / m;
    ax += dragFactor * vx;
    ay += dragFactor * vy;
    az += dragFactor * vz;

    // Spin parameter & Watts-Ferrer lift coefficient
    const wMag = Math.hypot(wx, wy, wz);
    const S = (r * wMag) / (vMag + 1e-6);
    const Cl = S > 0 ? 1 / (2 + 1 / S) : 0;

    if (Cl > 0) {
      // Magnus direction: normalize(omega x v)
      const cx = wy * vz - wz * vy;
      const cy = wz * vx - wx * vz;
      const cz = wx * vy - wy * vx;
      const cMag = Math.hypot(cx, cy, cz);
      if (cMag > 1e-9) {
        const magAccel = (0.5 * rho * A * Cl * vMag * vMag) / m;
        const invC = magAccel / cMag;
        ax += cx * invC;
        ay += cy * invC;
        az += cz * invC;
      }
    }
  }

  return { ax, ay, az };
}

/**
 * Advance (pos, vel, omega) by dt using deterministic 4th-order Runge-Kutta (RK4)
 * with exponential spin decay.
 */
export function rk4Integrate(pos, vel, omega, dt) {
  const decayHalf = Math.exp(-CONSTANTS.SPIN_DECAY * dt * 0.5);
  const decayFull = Math.exp(-CONSTANTS.SPIN_DECAY * dt);

  const w1x = omega.x, w1y = omega.y, w1z = omega.z;
  const w2x = w1x * decayHalf, w2y = w1y * decayHalf, w2z = w1z * decayHalf;
  const w4x = w1x * decayFull, w4y = w1y * decayFull, w4z = w1z * decayFull;

  // Stage 1
  const k1vx = vel.x, k1vy = vel.y, k1vz = vel.z;
  const a1 = computeAeroAccel(k1vx, k1vy, k1vz, w1x, w1y, w1z);

  // Stage 2
  const k2vx = vel.x + 0.5 * dt * a1.ax;
  const k2vy = vel.y + 0.5 * dt * a1.ay;
  const k2vz = vel.z + 0.5 * dt * a1.az;
  const a2 = computeAeroAccel(k2vx, k2vy, k2vz, w2x, w2y, w2z);

  // Stage 3
  const k3vx = vel.x + 0.5 * dt * a2.ax;
  const k3vy = vel.y + 0.5 * dt * a2.ay;
  const k3vz = vel.z + 0.5 * dt * a2.az;
  const a3 = computeAeroAccel(k3vx, k3vy, k3vz, w2x, w2y, w2z);

  // Stage 4
  const k4vx = vel.x + dt * a3.ax;
  const k4vy = vel.y + dt * a3.ay;
  const k4vz = vel.z + dt * a3.az;
  const a4 = computeAeroAccel(k4vx, k4vy, k4vz, w4x, w4y, w4z);

  const dt6 = dt / 6;
  return {
    pos: {
      x: pos.x + dt6 * (k1vx + 2 * k2vx + 2 * k3vx + k4vx),
      y: pos.y + dt6 * (k1vy + 2 * k2vy + 2 * k3vy + k4vy),
      z: pos.z + dt6 * (k1vz + 2 * k2vz + 2 * k3vz + k4vz),
    },
    vel: {
      x: vel.x + dt6 * (a1.ax + 2 * a2.ax + 2 * a3.ax + a4.ax),
      y: vel.y + dt6 * (a1.ay + 2 * a2.ay + 2 * a3.ay + a4.ay),
      z: vel.z + dt6 * (a1.az + 2 * a2.az + 2 * a3.az + a4.az),
    },
    omega: { x: w4x, y: w4y, z: w4z },
  };
}

/**
 * Apply rigid-body table bounce impulse with hollow-sphere friction & spin coupling.
 */
export function applyTableBounce(vel, omega) {
  const r = CONSTANTS.BALL_RADIUS;
  const e_n = CONSTANTS.TABLE_RESTITUTION;
  const mu_t = CONSTANTS.TABLE_FRICTION;

  // Slip velocity at bottom contact point (0, -r, 0)
  const ux = vel.x + r * omega.z;
  const uz = vel.z - r * omega.x;
  const uMag = Math.hypot(ux, uz);

  const jn = (1 + e_n) * Math.abs(vel.y);
  // Hollow spherical shell inertia factor: 2/5 = 0.4
  const jt = Math.min(0.4 * uMag, mu_t * jn);

  let vx = vel.x;
  let vz = vel.z;
  let wx = omega.x;
  let wz = omega.z;

  if (uMag > 1e-9 && jt > 0) {
    const Jx = -jt * (ux / uMag);
    const Jz = -jt * (uz / uMag);
    vx += Jx;
    vz += Jz;
    wx += -(1.5 / r) * Jz;
    wz += (1.5 / r) * Jx;
  }

  return {
    vel: { x: vx, y: -e_n * vel.y, z: vz },
    omega: { x: wx, y: omega.y * 0.96, z: wz },
  };
}

/**
 * Deterministic ballistic arc solver:
 * Finds exact launch velocity (vx, vy, vz) accounting for drag + Magnus lift
 * so a shot from hitPos lands near (targetX, targetZ) on the opponent's half.
 */
function simulateShotLanding(hitPos, vx, vy, vz, omega, dir) {
  const dt = 1 / 120;
  let pos = cloneVec3(hitPos);
  let vel = { x: vx, y: vy, z: vz };
  let w = cloneVec3(omega);
  const surfaceY = CONSTANTS.TABLE_Y + CONSTANTS.BALL_RADIUS;
  let hitNet = false;
  let minNetClearance = 99;
  let t = 0;

  for (let i = 0; i < 180; i++) {
    const prev = pos;
    const next = rk4Integrate(pos, vel, w, dt);
    pos = next.pos;
    vel = next.vel;
    w = next.omega;
    t += dt;

    // Check net plane crossing
    if ((prev.z > 0 && pos.z <= 0) || (prev.z < 0 && pos.z >= 0)) {
      const alpha = Math.abs(prev.z) / (Math.abs(prev.z - pos.z) + 1e-12);
      const netY = prev.y + (pos.y - prev.y) * alpha;
      const netX = prev.x + (pos.x - prev.x) * alpha;
      if (Math.abs(netX) <= CONSTANTS.NET_HALF_X + CONSTANTS.BALL_RADIUS) {
        const clearance = netY - (CONSTANTS.NET_TOP_Y + CONSTANTS.BALL_RADIUS);
        minNetClearance = Math.min(minNetClearance, clearance);
        if (netY < CONSTANTS.NET_TOP_Y + CONSTANTS.BALL_RADIUS * 0.5) {
          hitNet = true;
          return {
            hitNet: true,
            landed: false,
            landX: netX,
            landZ: 0,
            flightTime: t,
            minNetClearance,
          };
        }
      }
    }

    // Check table surface crossing (descending)
    if (prev.y >= surfaceY - 1e-6 && pos.y < surfaceY && vel.y < 0) {
      const alpha = (prev.y - surfaceY) / (prev.y - pos.y + 1e-12);
      const landX = prev.x + (pos.x - prev.x) * alpha;
      const landZ = prev.z + (pos.z - prev.z) * alpha;
      // Only count landing on opponent side (or past net)
      if (landZ * dir > 0) {
        return {
          hitNet: false,
          landed: true,
          landX,
          landZ,
          flightTime: t - dt * (1 - alpha),
          minNetClearance,
        };
      }
      // Landed short on own side
      return {
        hitNet: true,
        landed: false,
        landX,
        landZ,
        flightTime: t,
        minNetClearance,
      };
    }

    if (pos.z * dir > 2.3 || pos.y < 0.1) {
      return {
        hitNet: false,
        landed: false,
        landX: pos.x,
        landZ: pos.z,
        flightTime: t,
        minNetClearance,
      };
    }
  }

  return {
    hitNet: false,
    landed: false,
    landX: pos.x,
    landZ: pos.z,
    flightTime: t,
    minNetClearance,
  };
}

/**
 * Compute deterministic paddle return velocity & spin vector from contact state.
 */
export function computePaddleReturn({
  side,
  hitPos,
  incomingVel,
  incomingOmega,
  paddleX,
  paddleVx,
  spinInput,
  clicks,
  targetXOverride = null,
  targetZOverride = null,
}) {
  const dir = side === 'player' ? -1 : 1; // player shoots toward -Z, bot toward +Z
  const power = computeClickPower(clicks);
  const spin = clamp(spinInput || 0, -1, 1);

  // Normalized horizontal contact offset in [-1, 1]
  const offsetX = clamp((hitPos.x - paddleX) / CONSTANTS.HIT_HALF_W, -1, 1);

  // Horizontal aim: dead-center goes straight, edges steer cleanly left/right
  let targetX;
  if (targetXOverride !== null && targetXOverride !== undefined) {
    targetX = clamp(targetXOverride, -0.71, 0.71);
  } else {
    const straightX = clamp(hitPos.x * 0.88, -0.60, 0.60);
    const steerFromOffset = offsetX * 0.66;
    const steerFromMotion = clamp(paddleVx || 0, -5, 5) * 0.045;
    // Allow slight risk of going wide only on extreme outer-edge overdrive
    const maxAimX = power.isOverdrive && Math.abs(offsetX) > 0.90 ? 0.79 : 0.71;
    targetX = clamp(straightX + steerFromOffset + steerFromMotion, -maxAimX, maxAimX);
  }

  // Spin vector:
  // Player topspin (+1, dir = -1) => negative omega.x (up to -420 rad/s at 8 clicks)
  // Player backspin (-1, dir = -1) => positive omega.x (up to +360 rad/s at 8 clicks)
  // Bot mirrors cleanly so topspin always dives DOWN and backspin floats UP.
  let targetWx;
  if (spin >= 0) {
    targetWx = dir * spin * 290 * power.spinScale; // max magnitude ~420.5 rad/s
  } else {
    targetWx = dir * spin * 248 * power.spinScale; // max magnitude ~359.6 rad/s
  }

  // Slight deterministic bleed-through from incoming spin (~14%) so heavy incoming spin matters
  const bleedWx = (incomingOmega ? incomingOmega.x : 0) * 0.14;
  const omega = {
    x: clamp(targetWx + bleedWx, -440, 440),
    y: clamp((paddleVx || 0) * 14 + offsetX * 32, -85, 85) * dir,
    z: clamp(-offsetX * 18, -30, 30),
  };

  // Horizontal launch speed scaled cleanly by click power (0.90x -> 1.75x)
  // At 0 clicks (0.90x): ~6.1 m/s; at 4 clicks (1.325x): ~9.0 m/s; at 8 clicks (1.75x): ~12.4 m/s
  const baseHorizSpeed = 6.95 * power.speedScale;
  // Backspin floats slower/choppier; topspin drives slightly brisker
  const spinSpeedFactor = spin >= 0 ? 1 + spin * 0.08 : 1 + spin * 0.11;
  const horizSpeed = clamp(baseHorizSpeed * spinSpeedFactor, 5.2, 13.8);

  // Depth target on opponent half (dir * [0.65 .. 1.30])
  let depthDist;
  if (targetZOverride !== null && targetZOverride !== undefined) {
    depthDist = Math.abs(targetZOverride);
  } else {
    depthDist = 0.74 + power.ratio * 0.44; // 0.74 m soft -> 1.18 m overdrive
    if (spin > 0) {
      // Topspin dips decisively onto the far baseline
      depthDist -= spin * 0.05;
    } else if (spin < 0) {
      // Overpowered flat/backspin risks sailing deeper toward/past end line
      depthDist += (-spin) * (power.ratio > 0.75 ? 0.24 : 0.04);
    }
    // Slight realistic risk when overpowering a heavy incoming topspin with flat/backspin
    if (power.isOverdrive && spin < -0.35 && incomingVel && Math.hypot(incomingVel.x, incomingVel.z) > 9.5) {
      depthDist += 0.12;
    }
  }
  const targetZ = dir * clamp(depthDist, 0.52, 1.44);

  // Initial horizontal velocity vector pointing from hitPos toward (targetX, targetZ)
  const dx = targetX - hitPos.x;
  const dz = targetZ - hitPos.z;
  const distXZ = Math.hypot(dx, dz) + 1e-6;
  let vx = (dx / distXZ) * horizSpeed;
  let vz = (dz / distXZ) * horizSpeed;

  // Deterministic bisection for exact vy clearing net and hitting targetZ
  let vyLo = -1.2;
  let vyHi = 5.4;
  let bestVy = 1.6;
  let bestSim = null;

  for (let iter = 0; iter < 13; iter++) {
    const vyMid = 0.5 * (vyLo + vyHi);
    const sim = simulateShotLanding(hitPos, vx, vyMid, vz, omega, dir);
    bestVy = vyMid;
    bestSim = sim;

    if (sim.hitNet) {
      vyLo = vyMid;
    } else {
      const signedDepth = sim.landZ * dir;
      const desiredDepth = targetZ * dir;
      if (signedDepth < desiredDepth) {
        vyLo = vyMid;
      } else {
        vyHi = vyMid;
      }
    }
  }

  // Ensure crisp net clearance on normal non-faulting shots
  // (steep low backspin chops from below table height keep slightly tighter net margin)
  const desiredClearance = spin < -0.6 && hitPos.y < 0.84 ? 0.012 : 0.042;
  if (bestSim && (bestSim.hitNet || bestSim.minNetClearance < desiredClearance)) {
    for (let k = 0; k < 6; k++) {
      bestVy += 0.16;
      bestSim = simulateShotLanding(hitPos, vx, bestVy, vz, omega, dir);
      if (!bestSim.hitNet && bestSim.minNetClearance >= desiredClearance) break;
    }
  }

  // One-pass lateral drag/sidespin correction so targetX lands cleanly
  if (bestSim && bestSim.landed && bestSim.flightTime > 0.08) {
    const errX = targetX - bestSim.landX;
    vx += clamp(errX / bestSim.flightTime, -1.6, 1.6);
  }

  return {
    vel: { x: vx, y: bestVy, z: vz },
    omega,
    power,
    spinType: spin > 0.22 ? 'topspin' : spin < -0.22 ? 'backspin' : 'flat',
    targetX,
    targetZ,
  };
}

/**
 * Deterministic legal serve launcher (bounces once on server half, clears net,
 * lands cleanly on receiver half).
 */
export function computeServeLaunch({ side, paddleX, spinInput, targetX = 0 }) {
  const dir = side === 'player' ? -1 : 1;
  const spin = clamp(spinInput || 0, -1, 1);

  const startPos = {
    x: clamp(paddleX, -0.68, 0.68),
    y: 0.99,
    z: side === 'player' ? 1.36 : -1.36,
  };

  // Own-side bounce around z = ±0.78 m, aimed toward targetX on opponent half
  const desiredX = clamp(targetX, -0.58, 0.58);
  const wx = dir * (spin >= 0 ? spin * 180 : spin * 165);
  const omega = { x: wx, y: 0, z: 0 };

  // Deterministic velocity that hits own half (~0.84 m), rebounds cleanly over net,
  // lands deep (~1.05..1.20 m) on opponent half, and carries cleanly past the ±1.52 m baseline.
  const totalZSpan = 2.48;
  const vz = dir * 5.75;
  const approxTime = totalZSpan / Math.abs(vz);
  const vx = clamp((desiredX - startPos.x) / approxTime, -2.6, 2.6);
  // Downward angle into own half so first bounce happens cleanly around 0.80..0.88 m from net
  const vy = -1.85;

  return {
    pos: startPos,
    vel: { x: vx, y: vy, z: vz },
    omega,
    spinType: spin > 0.22 ? 'topspin' : spin < -0.22 ? 'backspin' : 'flat',
  };
}

/**
 * Create a clean physics ball state container.
 */
export function createBallState() {
  return {
    pos: vec3(0, 0.98, CONSTANTS.PLAYER_BASE_Z - 0.14),
    vel: vec3(0, 0, 0),
    omega: vec3(0, 0, 0),
    inPlay: false,
    isServe: false,
    serveServer: 'player',
    lastHitter: 'player',
    lastShotPower: computeClickPower(0),
    lastSpinType: 'flat',
    shotId: 0,
    bouncesOnSide: { player: 0, bot: 0 },
    serveOwnBounceDone: false,
    netTouchedOnShot: false,
    hasCrossedNet: false,
    powerWindowTriggeredForShot: -1,
  };
}

/**
 * Advance ball state by a single fixed substep dt (default 1/240 s) with
 * continuous swept collision detection against table, net, paddles, and floor.
 * Returns array of collision/point events occurring during this substep.
 */
export function stepBallSubstep(ball, dt, paddles = null, options = {}) {
  const events = [];
  if (!ball.inPlay) return events;

  const r = CONSTANTS.BALL_RADIUS;
  const surfaceY = CONSTANTS.TABLE_Y + r;
  const allowVolley = !!options.allowVolley;

  let remainingDt = dt;

  for (let sub = 0; sub < 3 && remainingDt > 1e-7; sub++) {
    const prevPos = cloneVec3(ball.pos);
    const prevVel = cloneVec3(ball.vel);
    const prevOmega = cloneVec3(ball.omega);

    const next = rk4Integrate(prevPos, prevVel, prevOmega, remainingDt);
    const currPos = next.pos;

    // Collect candidate swept collisions with exact fraction alpha in [0, 1]
    let earliest = null;
    const consider = (cand) => {
      if (!earliest || cand.alpha < earliest.alpha) earliest = cand;
    };

    // 1. Swept Tabletop Collision (y = TABLE_Y + r, descending)
    if (prevPos.y >= surfaceY - 1e-6 && currPos.y < surfaceY && prevVel.y < 0) {
      const denom = prevPos.y - currPos.y;
      const alpha = denom > 1e-12 ? clamp((prevPos.y - surfaceY) / denom, 0, 1) : 0;
      const hitX = prevPos.x + (currPos.x - prevPos.x) * alpha;
      const hitZ = prevPos.z + (currPos.z - prevPos.z) * alpha;
      if (
        Math.abs(hitX) <= CONSTANTS.TABLE_HALF_X + r &&
        Math.abs(hitZ) <= CONSTANTS.TABLE_HALF_Z + r
      ) {
        consider({ type: 'table', alpha, hitX, hitY: surfaceY, hitZ });
      }
    }

    // 2. Swept Net Collision (crossing z = 0)
    if (
      (prevPos.z > 0 && currPos.z <= 0) ||
      (prevPos.z < 0 && currPos.z >= 0)
    ) {
      const denom = Math.abs(prevPos.z - currPos.z);
      const alpha = denom > 1e-12 ? clamp(Math.abs(prevPos.z) / denom, 0, 1) : 0;
      const hitX = prevPos.x + (currPos.x - prevPos.x) * alpha;
      const hitY = prevPos.y + (currPos.y - prevPos.y) * alpha;
      if (
        Math.abs(hitX) <= CONSTANTS.NET_HALF_X + r &&
        hitY < CONSTANTS.NET_TOP_Y + r &&
        hitY >= CONSTANTS.TABLE_Y - r
      ) {
        const isTape = hitY >= CONSTANTS.NET_TOP_Y - CONSTANTS.NET_TAPE_MARGIN;
        consider({
          type: isTape ? 'net_tape' : 'net_hit',
          alpha,
          hitX,
          hitY,
          hitZ: 0,
          fromSide: prevPos.z > 0 ? 1 : -1,
        });
      }
    }

    // 3. Swept Paddle Collision (Player & Bot)
    if (paddles) {
      // Player paddle (ball moving +Z)
      const pp = paddles.player;
      if (
        pp &&
        pp.active &&
        prevVel.z > 0 &&
        (allowVolley || ball.bouncesOnSide.player >= 1) &&
        prevPos.z <= pp.z &&
        currPos.z >= pp.z
      ) {
        const denom = currPos.z - prevPos.z;
        const alpha = denom > 1e-12 ? clamp((pp.z - prevPos.z) / denom, 0, 1) : 0;
        const hitX = prevPos.x + (currPos.x - prevPos.x) * alpha;
        const hitY = prevPos.y + (currPos.y - prevPos.y) * alpha;
        if (
          Math.abs(hitX - pp.x) <= CONSTANTS.HIT_HALF_W + r &&
          Math.abs(hitY - pp.y) <= CONSTANTS.HIT_HALF_H + r
        ) {
          consider({ type: 'paddle_player', alpha, hitX, hitY, hitZ: pp.z, paddle: pp });
        }
      }

      // Bot paddle (ball moving -Z)
      const bp = paddles.bot;
      if (
        bp &&
        bp.active &&
        prevVel.z < 0 &&
        (allowVolley || ball.bouncesOnSide.bot >= 1) &&
        prevPos.z >= bp.z &&
        currPos.z <= bp.z
      ) {
        const denom = prevPos.z - currPos.z;
        const alpha = denom > 1e-12 ? clamp((prevPos.z - bp.z) / denom, 0, 1) : 0;
        const hitX = prevPos.x + (currPos.x - prevPos.x) * alpha;
        const hitY = prevPos.y + (currPos.y - prevPos.y) * alpha;
        if (
          Math.abs(hitX - bp.x) <= CONSTANTS.HIT_HALF_W + r &&
          Math.abs(hitY - bp.y) <= CONSTANTS.HIT_HALF_H + r
        ) {
          consider({ type: 'paddle_bot', alpha, hitX, hitY, hitZ: bp.z, paddle: bp });
        }
      }
    }

    // 4. Floor contact (y <= r)
    if (prevPos.y > r && currPos.y <= r) {
      const denom = prevPos.y - currPos.y;
      const alpha = denom > 1e-12 ? clamp((prevPos.y - r) / denom, 0, 1) : 0;
      const hitX = prevPos.x + (currPos.x - prevPos.x) * alpha;
      const hitZ = prevPos.z + (currPos.z - prevPos.z) * alpha;
      consider({ type: 'floor', alpha, hitX, hitY: r, hitZ });
    }

    if (!earliest) {
      // No collision during remainingDt
      if ((prevPos.z > 0 && currPos.z <= 0) || (prevPos.z < 0 && currPos.z >= 0)) {
        ball.hasCrossedNet = true;
      }
      ball.pos = next.pos;
      ball.vel = next.vel;
      ball.omega = next.omega;
      remainingDt = 0;
      break;
    }

    // Advance exactly to collision instant alpha * remainingDt
    const dtHit = earliest.alpha * remainingDt;
    if (dtHit > 1e-9) {
      const atHit = rk4Integrate(prevPos, prevVel, prevOmega, dtHit);
      ball.pos = atHit.pos;
      ball.vel = atHit.vel;
      ball.omega = atHit.omega;
    }

    if (earliest.type === 'table') {
      ball.pos.x = earliest.hitX;
      ball.pos.y = surfaceY + 1e-5;
      ball.pos.z = earliest.hitZ;
      const post = applyTableBounce(ball.vel, ball.omega);
      ball.vel = post.vel;
      ball.omega = post.omega;

      const side = earliest.hitZ >= 0 ? 'player' : 'bot';
      ball.bouncesOnSide[side] += 1;

      events.push({
        type: 'table_bounce',
        side,
        pos: cloneVec3(ball.pos),
        vel: cloneVec3(ball.vel),
        omega: cloneVec3(ball.omega),
      });

      // Rule evaluation on table bounce (skipped if rules disabled e.g. predictor/test)
      if (!options.ignoreRules) {
        const fault = evaluateBounceFault(ball, side);
        if (fault) {
          events.push(fault);
          ball.inPlay = false;
          return events;
        }
      }
    } else if (earliest.type === 'net_tape') {
      // Deterministic top-tape skim: slight speed & spin damping, keeps moving across
      ball.pos.x = earliest.hitX;
      ball.pos.y = Math.max(earliest.hitY, CONSTANTS.NET_TOP_Y + r * 0.45);
      ball.pos.z = -earliest.fromSide * (r * 0.6);
      ball.vel.z *= 0.84;
      ball.vel.x *= 0.90;
      ball.vel.y = Math.max(ball.vel.y * 0.82, 0.52);
      ball.omega.x *= 0.78;
      ball.omega.y *= 0.78;
      ball.omega.z *= 0.78;
      ball.netTouchedOnShot = true;
      ball.hasCrossedNet = true;

      events.push({
        type: 'net_tape',
        pos: cloneVec3(ball.pos),
      });
    } else if (earliest.type === 'net_hit') {
      // Deterministic lower mesh reflection (e_net = 0.25)
      ball.pos.x = earliest.hitX;
      ball.pos.y = earliest.hitY;
      ball.pos.z = earliest.fromSide * (r + 0.002);
      ball.vel.z = -ball.vel.z * CONSTANTS.NET_RESTITUTION;
      ball.vel.x *= 0.35;
      ball.vel.y = Math.min(ball.vel.y * 0.30, 0.25);
      ball.omega.x *= 0.40;
      ball.omega.y *= 0.40;
      ball.omega.z *= 0.40;
      ball.netTouchedOnShot = true;

      events.push({
        type: 'net_hit',
        pos: cloneVec3(ball.pos),
      });
    } else if (earliest.type === 'paddle_player' || earliest.type === 'paddle_bot') {
      const side = earliest.type === 'paddle_player' ? 'player' : 'bot';
      const pp = earliest.paddle;
      const hitPos = { x: earliest.hitX, y: earliest.hitY, z: earliest.hitZ };

      const ret = computePaddleReturn({
        side,
        hitPos,
        incomingVel: ball.vel,
        incomingOmega: ball.omega,
        paddleX: pp.x,
        paddleVx: pp.vx || 0,
        spinInput: pp.spinInput || 0,
        clicks: pp.clicks || 0,
        targetXOverride: pp.targetXOverride ?? null,
        targetZOverride: pp.targetZOverride ?? null,
      });

      ball.pos = {
        x: hitPos.x,
        y: hitPos.y,
        z: hitPos.z + (side === 'player' ? -0.004 : 0.004),
      };
      ball.vel = ret.vel;
      ball.omega = ret.omega;
      ball.lastHitter = side;
      ball.isServe = false;
      ball.lastShotPower = ret.power;
      ball.lastSpinType = ret.spinType;
      ball.shotId += 1;
      ball.bouncesOnSide.player = 0;
      ball.bouncesOnSide.bot = 0;
      ball.netTouchedOnShot = false;
      ball.hasCrossedNet = false;

      events.push({
        type: 'paddle_hit',
        side,
        pos: cloneVec3(hitPos),
        vel: cloneVec3(ret.vel),
        omega: cloneVec3(ret.omega),
        power: ret.power,
        spinType: ret.spinType,
      });
    } else if (earliest.type === 'floor') {
      ball.pos = { x: earliest.hitX, y: r, z: earliest.hitZ };
      ball.vel.y = -ball.vel.y * 0.55;
      ball.vel.x *= 0.75;
      ball.vel.z *= 0.75;

      events.push({
        type: 'floor_hit',
        pos: cloneVec3(ball.pos),
      });

      if (!options.ignoreRules) {
        const pointEv = evaluateOutOfPlay(ball);
        events.push(pointEv);
        ball.inPlay = false;
        return events;
      }
    }

    remainingDt = Math.max(0, remainingDt - dtHit);
  }

  // Check out-of-bounds volume
  if (
    !options.ignoreRules &&
    ball.inPlay &&
    (Math.abs(ball.pos.z) > CONSTANTS.OUT_Z ||
      Math.abs(ball.pos.x) > CONSTANTS.OUT_X ||
      ball.pos.y < 0)
  ) {
    events.push(evaluateOutOfPlay(ball));
    ball.inPlay = false;
  }

  return events;
}

/**
 * Evaluate table tennis fault on a table bounce.
 */
function evaluateBounceFault(ball, bounceSide) {
  const hitter = ball.lastHitter;
  const opponent = hitter === 'player' ? 'bot' : 'player';

  if (ball.isServe) {
    if (bounceSide === hitter) {
      if (ball.bouncesOnSide[hitter] > 1) {
        return {
          type: 'point',
          winner: opponent,
          reason: 'SERVE FAULT',
          pos: cloneVec3(ball.pos),
        };
      }
      ball.serveOwnBounceDone = true;
      return null;
    }
    // Bounced on receiver side during serve
    if (!ball.serveOwnBounceDone) {
      return {
        type: 'point',
        winner: opponent,
        reason: 'SERVE FAULT',
        pos: cloneVec3(ball.pos),
      };
    }
    if (ball.bouncesOnSide[opponent] >= 2) {
      return {
        type: 'point',
        winner: hitter,
        reason: 'ACE!',
        pos: cloneVec3(ball.pos),
      };
    }
    return null;
  }

  // Regular rally bounce
  if (bounceSide === hitter) {
    // Hitting own side first is a fault (unless already bounced on opponent side somehow)
    if (ball.bouncesOnSide[opponent] === 0) {
      return {
        type: 'point',
        winner: opponent,
        reason: ball.netTouchedOnShot ? 'NET!' : 'FAULT',
        pos: cloneVec3(ball.pos),
      };
    }
  }

  if (ball.bouncesOnSide[opponent] >= 2) {
    return {
      type: 'point',
      winner: hitter,
      reason: 'DOUBLE BOUNCE',
      pos: cloneVec3(ball.pos),
    };
  }

  return null;
}

/**
 * Evaluate point winner when the ball hits the floor or leaves play bounds.
 */
function evaluateOutOfPlay(ball) {
  const hitter = ball.lastHitter;
  const opponent = hitter === 'player' ? 'bot' : 'player';

  if (ball.isServe) {
    const validServe = ball.serveOwnBounceDone && ball.bouncesOnSide[opponent] >= 1;
    return {
      type: 'point',
      winner: validServe ? hitter : opponent,
      reason: validServe ? 'ACE!' : ball.netTouchedOnShot ? 'NET!' : 'SERVE OUT',
      pos: cloneVec3(ball.pos),
    };
  }

  if (ball.bouncesOnSide[opponent] >= 1) {
    return {
      type: 'point',
      winner: hitter,
      reason: 'WINNER!',
      pos: cloneVec3(ball.pos),
    };
  }

  return {
    type: 'point',
    winner: opponent,
    reason: ball.netTouchedOnShot && !ball.hasCrossedNet ? 'NET!' : 'OUT!',
    pos: cloneVec3(ball.pos),
  };
}

/**
 * Deterministic trajectory predictor used by ai.js (and approach-zone detection).
 * Runs the EXACT same RK4 + drag + Magnus + swept bounce + swept net math forward.
 */
export function predictIntercept(ballState, targetPlaneZ, maxTime = 1.8) {
  const sim = {
    pos: cloneVec3(ballState.pos),
    vel: cloneVec3(ballState.vel),
    omega: cloneVec3(ballState.omega),
    inPlay: true,
    isServe: ballState.isServe,
    serveServer: ballState.serveServer,
    lastHitter: ballState.lastHitter,
    lastShotPower: ballState.lastShotPower,
    lastSpinType: ballState.lastSpinType,
    shotId: ballState.shotId,
    bouncesOnSide: {
      player: ballState.bouncesOnSide.player,
      bot: ballState.bouncesOnSide.bot,
    },
    serveOwnBounceDone: ballState.serveOwnBounceDone,
    netTouchedOnShot: ballState.netTouchedOnShot,
    hasCrossedNet: ballState.hasCrossedNet,
  };

  const dt = CONSTANTS.FIXED_DT;
  const maxSteps = Math.ceil(maxTime / dt);
  const targetSide = targetPlaneZ < 0 ? 'bot' : 'player';
  const expectingNegZ = targetPlaneZ < 0;

  let bouncePos = null;
  let bounceTime = -1;
  let hitNet = false;
  let elapsed = 0;

  for (let i = 0; i < maxSteps; i++) {
    const prevZ = sim.pos.z;
    const prevX = sim.pos.x;
    const prevY = sim.pos.y;

    const evs = stepBallSubstep(sim, dt, null, { ignoreRules: true });
    elapsed += dt;

    for (let e = 0; e < evs.length; e++) {
      const ev = evs[e];
      if (ev.type === 'table_bounce' && ev.side === targetSide && !bouncePos) {
        bouncePos = cloneVec3(ev.pos);
        bounceTime = elapsed;
      } else if (ev.type === 'net_hit') {
        hitNet = true;
      } else if (ev.type === 'floor_hit') {
        return {
          willReach: false,
          x: sim.pos.x,
          y: sim.pos.y,
          z: sim.pos.z,
          vx: sim.vel.x,
          vy: sim.vel.y,
          vz: sim.vel.z,
          wx: sim.omega.x,
          wy: sim.omega.y,
          wz: sim.omega.z,
          timeToImpact: elapsed,
          bouncePos,
          bounceTime,
          hitNet,
          willLandValid: sim.bouncesOnSide[targetSide] >= 1,
        };
      }
    }

    // Detect crossing targetPlaneZ in expected travel direction
    const crossed = expectingNegZ
      ? prevZ >= targetPlaneZ && sim.pos.z <= targetPlaneZ && sim.vel.z < 0
      : prevZ <= targetPlaneZ && sim.pos.z >= targetPlaneZ && sim.vel.z > 0;

    if (crossed) {
      const denom = Math.abs(sim.pos.z - prevZ);
      const alpha = denom > 1e-12 ? clamp(Math.abs(targetPlaneZ - prevZ) / denom, 0, 1) : 1;
      const ix = prevX + (sim.pos.x - prevX) * alpha;
      const iy = prevY + (sim.pos.y - prevY) * alpha;
      const tHit = elapsed - dt * (1 - alpha);
      return {
        willReach: true,
        x: ix,
        y: iy,
        z: targetPlaneZ,
        vx: sim.vel.x,
        vy: sim.vel.y,
        vz: sim.vel.z,
        wx: sim.omega.x,
        wy: sim.omega.y,
        wz: sim.omega.z,
        timeToImpact: tHit,
        bouncePos,
        bounceTime,
        hitNet,
        willLandValid: sim.bouncesOnSide[targetSide] >= 1,
      };
    }

    // Early abort if ball reversed back away from target side
    if (hitNet || (expectingNegZ && sim.vel.z > 0.2) || (!expectingNegZ && sim.vel.z < -0.2)) {
      break;
    }
  }

  return {
    willReach: false,
    x: sim.pos.x,
    y: sim.pos.y,
    z: sim.pos.z,
    vx: sim.vel.x,
    vy: sim.vel.y,
    vz: sim.vel.z,
    wx: sim.omega.x,
    wy: sim.omega.y,
    wz: sim.omega.z,
    timeToImpact: elapsed,
    bouncePos,
    bounceTime,
    hitNet,
    willLandValid: sim.bouncesOnSide[targetSide] >= 1,
  };
}

/**
 * Automated deterministic physics self-test verifying:
 * (a) Bit-for-bit identical trajectories & bounce coordinates across identical runs
 * (b) Topspin dips faster and bounces lower/faster than flat and backspin
 * (c) 22 m/s smashes cannot tunnel through net, tabletop, or paddle plane at dt = 1/240
 */
export function runPhysicsSelfTest() {
  const results = { passed: true, checks: [] };
  const record = (name, ok, detail) => {
    results.checks.push({ name, ok, detail });
    if (!ok) results.passed = false;
  };

  // (a) Bit-for-bit determinism
  const runSingleTrajectory = (wx) => {
    const b = createBallState();
    b.inPlay = true;
    b.lastHitter = 'player';
    b.pos = vec3(0.18, 1.02, 1.28);
    b.vel = vec3(-0.9, 0.72, -8.8);
    b.omega = vec3(wx, 25, -10);
    let bounce = null;
    let postBounceVz = 0;
    let reboundApexY = 0;
    for (let i = 0; i < 360; i++) {
      const evs = stepBallSubstep(b, CONSTANTS.FIXED_DT, null, { ignoreRules: true });
      for (const ev of evs) {
        if (ev.type === 'table_bounce' && !bounce) {
          bounce = { x: ev.pos.x, y: ev.pos.y, z: ev.pos.z, step: i };
          postBounceVz = ev.vel.z;
        }
      }
      if (bounce && b.pos.y > reboundApexY) {
        reboundApexY = b.pos.y;
      }
    }
    return {
      finalPos: cloneVec3(b.pos),
      finalVel: cloneVec3(b.vel),
      finalOmega: cloneVec3(b.omega),
      bounce,
      postBounceVz,
      reboundApexY,
    };
  };

  const run1 = runSingleTrajectory(-340);
  const run2 = runSingleTrajectory(-340);
  const bitIdentical =
    run1.bounce !== null &&
    run2.bounce !== null &&
    run1.bounce.x === run2.bounce.x &&
    run1.bounce.y === run2.bounce.y &&
    run1.bounce.z === run2.bounce.z &&
    run1.bounce.step === run2.bounce.step &&
    run1.finalPos.x === run2.finalPos.x &&
    run1.finalPos.y === run2.finalPos.y &&
    run1.finalPos.z === run2.finalPos.z &&
    run1.finalVel.x === run2.finalVel.x &&
    run1.finalVel.y === run2.finalVel.y &&
    run1.finalVel.z === run2.finalVel.z &&
    run1.finalOmega.x === run2.finalOmega.x;
  record(
    'determinism_bit_exact',
    bitIdentical,
    run1.bounce
      ? `bounce=(${run1.bounce.x.toFixed(6)}, ${run1.bounce.z.toFixed(6)}) step=${run1.bounce.step}`
      : 'no bounce'
  );

  // (b1) Spin aerodynamics: Topspin dips faster & lands shorter than Flat, which lands shorter than Backspin
  const runFlightTrial = (wx) => {
    const b = createBallState();
    b.inPlay = true;
    b.lastHitter = 'player';
    b.pos = vec3(0, 1.24, 1.22);
    b.vel = vec3(0, 0.45, -6.5);
    b.omega = vec3(wx, 0, 0);
    let bounce = null;
    let touchedNet = false;
    for (let i = 0; i < 420; i++) {
      const evs = stepBallSubstep(b, CONSTANTS.FIXED_DT, null, { ignoreRules: true });
      for (const ev of evs) {
        if (ev.type === 'net_hit' || ev.type === 'net_tape') touchedNet = true;
        if (ev.type === 'table_bounce' && !bounce) {
          bounce = { x: ev.pos.x, y: ev.pos.y, z: ev.pos.z, step: i };
        }
      }
    }
    return { bounce, touchedNet };
  };

  const fTop = runFlightTrial(-260);
  const fFlat = runFlightTrial(0);
  const fBack = runFlightTrial(+150);

  const dipsFaster =
    !fTop.touchedNet && !fFlat.touchedNet && !fBack.touchedNet &&
    fTop.bounce && fFlat.bounce && fBack.bounce &&
    fTop.bounce.step < fFlat.bounce.step &&
    fFlat.bounce.step < fBack.bounce.step &&
    fTop.bounce.z > fFlat.bounce.z &&
    fFlat.bounce.z > fBack.bounce.z;

  record(
    'spin_magnus_flight_dip',
    Boolean(dipsFaster),
    `steps=(${fTop.bounce?.step},${fFlat.bounce?.step},${fBack.bounce?.step}) | bounceZ: top=${fTop.bounce?.z.toFixed(3)} flat=${fFlat.bounce?.z.toFixed(3)} back=${fBack.bounce?.z.toFixed(3)}`
  );

  // (b2) Spin-coupled bounce: from identical entry velocity, Topspin kicks faster and rebounds lower than Flat & Backspin
  const runBounceTrial = (wx) => {
    const b = createBallState();
    b.inPlay = true;
    b.lastHitter = 'player';
    b.pos = vec3(0, CONSTANTS.TABLE_Y + CONSTANTS.BALL_RADIUS + 0.02, -0.40);
    b.vel = vec3(0, -3.5, -3.5);
    b.omega = vec3(wx, 0, 0);
    let postBounceVz = 0;
    let bounced = false;
    let reboundApexY = 0;
    for (let i = 0; i < 240; i++) {
      const evs = stepBallSubstep(b, CONSTANTS.FIXED_DT, null, { ignoreRules: true });
      for (const ev of evs) {
        if (ev.type === 'table_bounce' && !bounced) {
          bounced = true;
          postBounceVz = ev.vel.z;
        }
      }
      if (bounced && b.pos.y > reboundApexY) {
        reboundApexY = b.pos.y;
      }
    }
    return { bounced, postBounceVz, reboundApexY };
  };

  const bTop = runBounceTrial(-260);
  const bFlat = runBounceTrial(0);
  const bBack = runBounceTrial(+260);

  const bouncesFasterAndLower =
    bTop.bounced && bFlat.bounced && bBack.bounced &&
    Math.abs(bTop.postBounceVz) > Math.abs(bFlat.postBounceVz) &&
    Math.abs(bFlat.postBounceVz) > Math.abs(bBack.postBounceVz) &&
    bTop.reboundApexY < bFlat.reboundApexY &&
    bFlat.reboundApexY < bBack.reboundApexY;

  record(
    'spin_bounce_faster_and_lower',
    Boolean(bouncesFasterAndLower),
    `post|Vz|: top=${Math.abs(bTop.postBounceVz).toFixed(2)} flat=${Math.abs(bFlat.postBounceVz).toFixed(2)} back=${Math.abs(bBack.postBounceVz).toFixed(2)} | apexY: top=${bTop.reboundApexY.toFixed(3)} flat=${bFlat.reboundApexY.toFixed(3)} back=${bBack.reboundApexY.toFixed(3)}`
  );

  // (c1) 22 m/s smash anti-tunneling: Net
  const netBall = createBallState();
  netBall.inPlay = true;
  netBall.pos = vec3(0, 0.84, 0.45);
  netBall.vel = vec3(0, 0, -22.0);
  let netHitTriggered = false;
  let netMinZ = 99;
  for (let i = 0; i < 40; i++) {
    const evs = stepBallSubstep(netBall, CONSTANTS.FIXED_DT, null, { ignoreRules: true });
    if (evs.some((e) => e.type === 'net_hit')) netHitTriggered = true;
    netMinZ = Math.min(netMinZ, netBall.pos.z);
  }
  record(
    'anti_tunnel_net_22ms',
    netHitTriggered && netMinZ >= 0 && netBall.vel.z > 0,
    `netHit=${netHitTriggered} minZ=${netMinZ.toFixed(4)} postVz=${netBall.vel.z.toFixed(2)}`
  );

  // (c2) 22 m/s smash anti-tunneling: Tabletop
  const tableBall = createBallState();
  tableBall.inPlay = true;
  tableBall.pos = vec3(0, 1.15, 0.60);
  tableBall.vel = vec3(0, -14.0, -17.0); // |v| = 22.02 m/s
  let tableBounceTriggered = false;
  let tableMinY = 99;
  for (let i = 0; i < 35; i++) {
    const evs = stepBallSubstep(tableBall, CONSTANTS.FIXED_DT, null, { ignoreRules: true });
    if (evs.some((e) => e.type === 'table_bounce')) tableBounceTriggered = true;
    tableMinY = Math.min(tableMinY, tableBall.pos.y);
  }
  record(
    'anti_tunnel_table_22ms',
    tableBounceTriggered && tableMinY >= CONSTANTS.TABLE_Y + CONSTANTS.BALL_RADIUS - 1e-4,
    `bounce=${tableBounceTriggered} minY=${tableMinY.toFixed(4)}`
  );

  // (c3) 22 m/s smash anti-tunneling: Paddle plane
  const padBall = createBallState();
  padBall.inPlay = true;
  padBall.lastHitter = 'bot';
  padBall.pos = vec3(0, 0.96, 0.40);
  padBall.vel = vec3(0, 0, 22.0);
  const testPaddles = {
    player: { active: true, x: 0, y: 0.96, z: CONSTANTS.PLAYER_BASE_Z, vx: 0, spinInput: 0.6, clicks: 4 },
    bot: { active: false, x: 0, y: 0.96, z: CONSTANTS.BOT_BASE_Z, vx: 0, spinInput: 0, clicks: 0 },
  };
  let padHitTriggered = false;
  let padMaxZ = -99;
  for (let i = 0; i < 40; i++) {
    const evs = stepBallSubstep(padBall, CONSTANTS.FIXED_DT, testPaddles, { ignoreRules: true, allowVolley: true });
    if (evs.some((e) => e.type === 'paddle_hit' && e.side === 'player')) padHitTriggered = true;
    padMaxZ = Math.max(padMaxZ, padBall.pos.z);
  }
  record(
    'anti_tunnel_paddle_22ms',
    padHitTriggered && padMaxZ <= CONSTANTS.PLAYER_BASE_Z + 0.01 && padBall.vel.z < 0,
    `paddleHit=${padHitTriggered} maxZ=${padMaxZ.toFixed(4)} postVz=${padBall.vel.z.toFixed(2)}`
  );

  // (d) Legal serve reaches receiver baseline cleanly for topspin, flat & backspin
  let allServesReach = true;
  const serveDetails = [];
  for (const sIn of [-1, 0, 1]) {
    const sb = createBallState();
    const launch = computeServeLaunch({ side: 'player', paddleX: 0.1, spinInput: sIn, targetX: -0.2 });
    sb.pos = cloneVec3(launch.pos);
    sb.vel = cloneVec3(launch.vel);
    sb.omega = cloneVec3(launch.omega);
    sb.inPlay = true;
    sb.isServe = true;
    sb.serveServer = 'player';
    sb.lastHitter = 'player';
    const pred = predictIntercept(sb, CONSTANTS.BOT_BASE_Z, 1.8);
    const ok = pred.willReach && pred.willLandValid && !pred.hitNet;
    if (!ok) allServesReach = false;
    serveDetails.push(`spin=${sIn}:reach=${pred.willReach},valid=${pred.willLandValid},y=${pred.y.toFixed(2)}`);
  }
  record('serve_reaches_baseline', allServesReach, serveDetails.join(' | '));

  return results;
}
