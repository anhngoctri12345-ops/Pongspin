// Predictive Super-Reflex Table Tennis Bot
// Uses predictIntercept() from physics.js and the IDENTICAL 0.50s click-to-power system.
// Zero Math.random() anywhere: 100% deterministic decisions & zero teleporting.

import { CONSTANTS, clamp, predictIntercept } from './physics.js';

export const AI_DIFFICULTIES = Object.freeze({
  hard: {
    id: 'hard',
    label: 'HARD',
    reactionDelay: 0.160,
    maxSpeed: 5.0,
    maxAccel: 26.0,
    spinReadAccuracy: 0.72,
    minClicks: 3,
    maxClicks: 6,
    cornerAggression: 0.64,
    readyBias: 0.25,
  },
  superReflex: {
    id: 'superReflex',
    label: 'SUPER REFLEX',
    reactionDelay: 0.045,
    maxSpeed: 9.0,
    maxAccel: 58.0,
    spinReadAccuracy: 0.94,
    minClicks: 5,
    maxClicks: 8,
    cornerAggression: 0.88,
    readyBias: 0.40,
  },
  nightmare: {
    id: 'nightmare',
    label: 'NIGHTMARE',
    reactionDelay: 0.010,
    maxSpeed: 12.6,
    maxAccel: 90.0,
    spinReadAccuracy: 1.0,
    minClicks: 7,
    maxClicks: 8,
    cornerAggression: 0.97,
    readyBias: 0.50,
  },
});

// Deterministic realistic human-like click timestamps inside the 0.50s power window
const BOT_CLICK_TIMES = [0.045, 0.095, 0.148, 0.200, 0.252, 0.304, 0.356, 0.410];

export function createBotController(initialDifficulty = 'superReflex') {
  return {
    difficultyId: initialDifficulty,
    preset: AI_DIFFICULTIES[initialDifficulty] || AI_DIFFICULTIES.superReflex,

    // Physical paddle state (smooth motion, zero teleporting)
    x: 0,
    y: 0.95,
    z: CONSTANTS.BOT_BASE_Z,
    vx: 0,
    vy: 0,
    vz: 0,
    spinInput: 0,
    clicks: 0,
    targetXOverride: 0,
    swingPulse: 0,

    // Prediction & reaction tracking
    trackedShotId: -1,
    reactionTimer: 0,
    prediction: null,
    desiredX: 0,
    desiredY: 0.95,
    desiredZ: CONSTANTS.BOT_BASE_Z,
    desiredSpin: 0,
    shouldReturn: true,

    // 0.50s visible power charge state
    powerActive: false,
    powerElapsed: 0,
    targetClicks: 6,
    nextClickIdx: 0,
  };
}

export function setBotDifficulty(bot, difficultyId) {
  const preset = AI_DIFFICULTIES[difficultyId] || AI_DIFFICULTIES.superReflex;
  bot.difficultyId = preset.id;
  bot.preset = preset;
}

export function resetBotForPoint(bot) {
  bot.trackedShotId = -1;
  bot.reactionTimer = 0;
  bot.prediction = null;
  bot.desiredX = 0;
  bot.desiredY = 0.95;
  bot.desiredZ = CONSTANTS.BOT_BASE_Z;
  bot.desiredSpin = 0;
  bot.shouldReturn = true;
  bot.clicks = 0;
  bot.powerActive = false;
  bot.powerElapsed = 0;
  bot.nextClickIdx = 0;
}

/**
 * Start the bot's visible 0.50s Power Charge Box when ball enters its strike zone.
 */
export function startBotPowerWindow(bot, ball, rallyCount) {
  const p = bot.preset;
  const pred = bot.prediction;

  // Deterministically pick click count in [minClicks, maxClicks] based on shot quality:
  // Centered/high balls invite higher click smashes; wide stretched rescues use fewer clicks.
  const lateralStretch = pred ? Math.abs(pred.x - bot.x) : 0;
  const heightQuality = pred ? clamp((pred.y - 0.80) / 0.35, 0, 1) : 0.6;
  const stretchPenalty = clamp(lateralStretch / 0.45, 0, 1);
  const rhythmWave = 0.5 + 0.5 * Math.sin(rallyCount * 1.9 + ball.shotId * 1.3);

  const score01 = clamp(
    0.58 * heightQuality + 0.27 * (1 - stretchPenalty) + 0.15 * rhythmWave,
    0,
    1
  );
  const span = p.maxClicks - p.minClicks;
  bot.targetClicks = clamp(Math.round(p.minClicks + score01 * span), p.minClicks, p.maxClicks);
  bot.clicks = 0;
  bot.powerActive = true;
  bot.powerElapsed = 0;
  bot.nextClickIdx = 0;
}

/**
 * Advance bot's visible 0.50s click charging in real-world seconds.
 * Returns { clickedThisFrame: boolean, finished: boolean }.
 */
export function stepBotPowerWindow(bot, realDt) {
  if (!bot.powerActive) return { clickedThisFrame: false, finished: false };

  bot.powerElapsed += realDt;
  let clickedThisFrame = false;

  while (
    bot.nextClickIdx < bot.targetClicks &&
    bot.nextClickIdx < BOT_CLICK_TIMES.length &&
    bot.powerElapsed >= BOT_CLICK_TIMES[bot.nextClickIdx]
  ) {
    bot.clicks += 1;
    bot.nextClickIdx += 1;
    clickedThisFrame = true;
  }

  if (bot.powerElapsed >= CONSTANTS.POWER_WINDOW_DURATION) {
    bot.clicks = bot.targetClicks;
    bot.powerActive = false;
    return { clickedThisFrame, finished: true };
  }

  return { clickedThisFrame, finished: false };
}

/**
 * Choose deterministic serve parameters for the bot (no randomness).
 */
export function planBotServe(bot, scorePlayer, scoreBot, playerX) {
  const seed = scorePlayer * 7 + scoreBot * 13 + 3;
  // Aim away from player's current stance, alternating subtle topspin/backspin
  const farSide = playerX >= 0 ? -1 : 1;
  const serveX = clamp(farSide * 0.28 + Math.sin(seed * 1.7) * 0.18, -0.52, 0.52);
  const targetX = clamp(farSide * 0.44 + Math.cos(seed * 1.3) * 0.14, -0.56, 0.56);
  const spinInput = seed % 2 === 0 ? 0.65 : -0.55;
  bot.desiredX = serveX;
  bot.desiredY = 0.96;
  bot.desiredZ = CONSTANTS.BOT_BASE_Z + 0.08;
  bot.desiredSpin = spinInput;
  bot.spinInput = spinInput;
  return { paddleX: serveX, targetX, spinInput };
}

/**
 * Per-frame physical AI update (smooth acceleration/deceleration, zero teleporting).
 */
export function updateBotAI(bot, ball, playerX, rallyCount, dt) {
  const p = bot.preset;

  // Decay follow-through visual pulse
  bot.swingPulse = Math.max(0, bot.swingPulse - dt * 5.2);

  const incoming = ball.inPlay && ball.vel.z < -0.05 && ball.lastHitter === 'player';

  if (incoming) {
    if (bot.trackedShotId !== ball.shotId) {
      bot.trackedShotId = ball.shotId;
      bot.reactionTimer = p.reactionDelay;
      bot.prediction = null;
      bot.shouldReturn = true;
    }

    if (bot.reactionTimer > 0) {
      bot.reactionTimer = Math.max(0, bot.reactionTimer - dt);
    } else {
      // Pick optimal hitting depth smoothly in bot's hitting zone based on ball speed
      const speedZ = Math.abs(ball.vel.z);
      const optimalPlaneZ = clamp(
        CONSTANTS.BOT_BASE_Z - clamp((speedZ - 7.5) * 0.032, 0, 0.16),
        CONSTANTS.BOT_MIN_Z,
        CONSTANTS.BOT_MAX_Z
      );

      // Run exact deterministic trajectory predictor
      const pred = predictIntercept(ball, optimalPlaneZ, 1.8);
      bot.prediction = pred;

      // Also check shallow plane if ball slows down after heavy backspin
      if (!pred.willReach && ball.bouncesOnSide.bot >= 1 && ball.pos.z < -0.6) {
        const nearPred = predictIntercept(ball, CONSTANTS.BOT_MAX_Z, 1.2);
        if (nearPred.willReach) {
          bot.prediction = nearPred;
        }
      }

      const activePred = bot.prediction;
      if (activePred && activePred.willReach && activePred.willLandValid) {
        bot.shouldReturn = true;

        // Deterministic spin-read imperfection on lower difficulties (zero on Nightmare)
        const spinErrorMag = (1 - p.spinReadAccuracy) * clamp(Math.abs(ball.omega.x) / 360, 0, 1) * 0.16;
        const readSign = Math.sin(ball.shotId * 2.7 + rallyCount * 1.1) >= 0 ? 1 : -1;
        const lateralErr = readSign * spinErrorMag;

        bot.desiredX = clamp(activePred.x + lateralErr, -CONSTANTS.PADDLE_MAX_X, CONSTANTS.PADDLE_MAX_X);
        bot.desiredY = clamp(activePred.y, 0.80, 1.42);
        bot.desiredZ = clamp(activePred.z, CONSTANTS.BOT_MIN_Z, CONSTANTS.BOT_MAX_Z);

        // Choose corner farthest from player's current X
        const farSign = playerX >= 0 ? -1 : 1;
        // Subtle deterministic angle mix when player sits dead-center
        const centerTie = Math.abs(playerX) < 0.08
          ? ((rallyCount + ball.shotId) % 2 === 0 ? 1 : -1)
          : farSign;
        const cornerReach = 0.44 + 0.23 * p.cornerAggression;
        const angleVariance = Math.sin(rallyCount * 2.1 + ball.shotId * 0.9) * 0.06;
        bot.targetXOverride = clamp(centerTie * cornerReach + angleVariance, -0.69, 0.69);

        // Mix heavy topspin drives and sharp backspin chops deterministically
        const isHighBall = activePred.y >= 0.92;
        const isChopTurn = (rallyCount + ball.shotId) % 3 === 2 && !isHighBall;
        if (isChopTurn || activePred.y < 0.85) {
          bot.desiredSpin = -(0.72 + 0.24 * p.spinReadAccuracy); // sharp backspin chop
        } else {
          bot.desiredSpin = 0.78 + 0.22 * p.spinReadAccuracy; // heavy topspin drive
        }
      } else if (activePred && !activePred.willLandValid && activePred.willReach) {
        // Ball is going OUT long without bouncing on bot's side — smartly hold back!
        bot.shouldReturn = false;
        bot.desiredX = clamp(bot.x * 0.7, -0.45, 0.45);
        bot.desiredY = 0.96;
        bot.desiredZ = CONSTANTS.BOT_MIN_Z - 0.14;
      }
    }
  } else {
    // Smooth recovery toward tactical ready stance (slightly mirroring player X)
    bot.desiredX = clamp(playerX * p.readyBias, -0.34, 0.34);
    bot.desiredY = 0.95;
    bot.desiredZ = CONSTANTS.BOT_BASE_Z;
    bot.desiredSpin = 0;
  }

  // Smooth acceleration-limited physical movement (ZERO teleporting)
  const dx = bot.desiredX - bot.x;
  const kpX = 16.0;
  const targetVx = clamp(dx * kpX, -p.maxSpeed, p.maxSpeed);
  const dvx = targetVx - bot.vx;
  const maxStepVx = p.maxAccel * dt;
  bot.vx += clamp(dvx, -maxStepVx, maxStepVx);
  bot.x = clamp(bot.x + bot.vx * dt, -CONSTANTS.PADDLE_MAX_X, CONSTANTS.PADDLE_MAX_X);

  // Smooth Y & Z tracking
  const followRate = 1 - Math.exp(-16 * dt);
  bot.y += (bot.desiredY - bot.y) * followRate;
  bot.z += (bot.desiredZ - bot.z) * followRate;

  // Smooth visible blade pitch transition
  const spinRate = 1 - Math.exp(-14 * dt);
  bot.spinInput += (bot.desiredSpin - bot.spinInput) * spinRate;
}
