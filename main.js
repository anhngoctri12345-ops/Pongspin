// Topspin 3D — Bright Monotone Comic Table Tennis
// Three.js 0.187.0 (ES Module via jsDelivr importmap)
// Uses performance.now() (no deprecated THREE.Clock), procedural canvas textures,
// strict monotone palette, cel-shaded ink borders, symmetric 0.50s power boxes,
// and full-viewport 2D manga scoring impact frames.

import * as THREE from 'three';
import {
  CONSTANTS,
  clamp,
  cloneVec3,
  computeClickPower,
  computeServeLaunch,
  createBallState,
  predictIntercept,
  runPhysicsSelfTest,
  stepBallSubstep,
} from './physics.js';
import {
  createBotController,
  planBotServe,
  resetBotForPoint,
  setBotDifficulty,
  startBotPowerWindow,
  stepBotPowerWindow,
  updateBotAI,
} from './ai.js';

// ============================================================
// STRICT MONOTONE PALETTE (ZERO COLOR ANYWHERE)
// ============================================================
const PALETTE = Object.freeze({
  PAPER_BG: 0xf0f0ec,
  WALL_PANEL: 0xe2e2dd,
  SIDE_WALL: 0xe6e6e1,
  FLOOR_BASE: 0xd8d8d2,
  TABLE_GRAY: 0x8f959e,
  TABLE_APRON: 0x6e737b,
  TABLE_LEG: 0x555a62,
  PLAYER_RUBBER: 0x454950,
  PLAYER_HANDLE: 0xcfcfc8,
  BOT_RUBBER: 0x1b1d21,
  BOT_BEVEL: 0xcfd3da,
  BOT_HANDLE: 0xbdbdb6,
  NET_POST: 0x4a4e54,
  INK_BLACK: 0x0b0b0c,
  INK_LINE: 0x151517,
  PURE_WHITE: 0xffffff,
});

// Deterministic PRNG (Mulberry32) for cosmetic comic ink-splatter placement
function createSeededRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================
// DOM REFERENCES
// ============================================================
const webglCanvas = document.getElementById('webgl-canvas');
const impactCanvas = document.getElementById('impact-canvas');
const impactCtx = impactCanvas.getContext('2d');

const dom = {
  scorePlayer: document.getElementById('score-player'),
  scoreBot: document.getElementById('score-bot'),
  serveDotPlayer: document.getElementById('serve-dot-player'),
  serveDotBot: document.getElementById('serve-dot-bot'),
  rallyCounter: document.getElementById('rally-counter'),
  hudSpeed: document.getElementById('hud-speed'),
  hudRpm: document.getElementById('hud-rpm'),
  spinBadge: document.getElementById('spin-badge'),
  rematchBtn: document.getElementById('rematch-btn'),
  muteBtn: document.getElementById('mute-btn'),
  serveBanner: document.getElementById('serve-banner'),
  startOverlay: document.getElementById('start-overlay'),
  playBtn: document.getElementById('play-btn'),
  gameoverOverlay: document.getElementById('gameover-overlay'),
  gameoverTitle: document.getElementById('gameover-title'),
  gameoverScore: document.getElementById('gameover-score'),
  gameoverStats: document.getElementById('gameover-stats'),
  gameoverRematchBtn: document.getElementById('gameover-rematch-btn'),

  // Power Charge Boxes (Symmetric Player & Bot)
  playerPowerBox: document.getElementById('player-power-box'),
  playerPowerClicks: document.getElementById('player-power-clicks'),
  playerPowerTimer: document.getElementById('player-power-timer'),
  playerPowerBar: document.getElementById('player-power-bar'),
  playerPowerTier: document.getElementById('player-power-tier'),

  botPowerBox: document.getElementById('bot-power-box'),
  botPowerTitle: document.getElementById('bot-power-title'),
  botPowerTimer: document.getElementById('bot-power-timer'),
  botPowerBar: document.getElementById('bot-power-bar'),
  botPowerTier: document.getElementById('bot-power-tier'),
};

// ============================================================
// PROCEDURAL WEB AUDIO ENGINE
// ============================================================
class AudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.muted = false;
  }

  ensure() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);

      const len = Math.floor(this.ctx.sampleRate * 0.4);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      const rng = createSeededRng(42077);
      for (let i = 0; i < len; i++) data[i] = rng() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  tone(freq, dur, type, vol, endFreq = null, delay = 0) {
    const ac = this.ensure();
    if (!ac) return;
    const t = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + dur);
    }
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  noise(dur, freq, q, vol, delay = 0) {
    const ac = this.ensure();
    if (!ac || !this.noiseBuf) return;
    const t = ac.currentTime + delay;
    const src = ac.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ac.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ac.createGain();
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  paddleHit(powerRatio = 0.5, isOverdrive = false) {
    const p = clamp(powerRatio, 0, 1);
    this.noise(0.055, 1900 + p * 1700, 1.3, 0.38 + p * 0.25);
    this.tone(420 + p * 260, 0.065, 'triangle', 0.24 + p * 0.14, 170);
    this.tone(1150 + p * 520, 0.045, 'sine', 0.16 + p * 0.12, 620);
    if (isOverdrive) {
      this.tone(150, 0.13, 'sine', 0.36, 52);
      this.noise(0.08, 3400, 0.9, 0.42);
    }
  }

  tableBounce(speed = 6) {
    const k = clamp((speed - 3) / 10, 0, 1);
    this.tone(940 + k * 210, 0.052, 'sine', 0.16 + k * 0.09, 530);
    this.noise(0.025, 3600, 2.2, 0.12 + k * 0.08);
  }

  netHit(isTape = false) {
    if (isTape) {
      this.tone(1220, 0.04, 'triangle', 0.14, 780);
      this.noise(0.03, 2400, 1.8, 0.14);
    } else {
      this.tone(190, 0.11, 'triangle', 0.22, 85);
      this.noise(0.075, 720, 1.1, 0.24);
    }
  }

  powerClick(clickNum) {
    const f = 560 + clamp(clickNum, 1, 8) * 105;
    this.tone(f, 0.042, 'square', 0.10, f * 1.15);
    this.noise(0.018, 3200, 2.5, 0.08);
  }

  impactFrame(playerWon) {
    // Punchy anime bass drop + crisp comic snap
    this.tone(playerWon ? 165 : 130, 0.26, 'sine', 0.46, 38);
    this.noise(0.09, 2600, 0.85, 0.46);
    if (playerWon) {
      this.tone(520, 0.11, 'triangle', 0.18, 780, 0.04);
      this.tone(780, 0.18, 'triangle', 0.16, 1040, 0.09);
    } else {
      this.tone(310, 0.16, 'sawtooth', 0.09, 145, 0.04);
      this.tone(195, 0.24, 'triangle', 0.16, 98, 0.08);
    }
  }
}

const sfx = new AudioEngine();

// ============================================================
// PROCEDURAL CANVAS TEXTURES (ZERO EXTERNAL ASSETS, MONOTONE)
// ============================================================
function createToonGradientMap() {
  // Bright 3-step grayscale ramp so cel shading stays clean & high-key
  const data = new Uint8Array([
    168, 168, 168, 255,
    220, 220, 220, 255,
    255, 255, 255, 255,
  ]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createFloorPlankTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 1024;
  const g = c.getContext('2d');
  const rng = createSeededRng(1009);

  g.fillStyle = '#D8D8D2';
  g.fillRect(0, 0, 1024, 1024);

  const rows = 10;
  const rowH = 1024 / rows;
  const plankShades = ['#DCDCD6', '#D6D6D0', '#DFDFD9', '#D3D3CD'];

  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    const offset = ((r * 237) % 512) - 256;
    let x = offset;
    let idx = 0;
    while (x < 1024) {
      const len = 340 + ((r * 73 + idx * 131) % 240);
      g.fillStyle = plankShades[(r + idx) % plankShades.length];
      g.fillRect(x, y, len, rowH);

      // Subtle minimal ink wood grain lines
      g.strokeStyle = 'rgba(21, 21, 23, 0.08)';
      g.lineWidth = 1.2;
      for (let k = 0; k < 5; k++) {
        const gy = y + 14 + k * ((rowH - 24) / 4);
        g.beginPath();
        g.moveTo(x + 6, gy);
        g.bezierCurveTo(
          x + len * 0.33,
          gy + (rng() - 0.5) * 4,
          x + len * 0.66,
          gy + (rng() - 0.5) * 4,
          x + len - 6,
          gy
        );
        g.stroke();
      }

      // Subtle halftone stipple near joint edges
      g.fillStyle = 'rgba(21, 21, 23, 0.11)';
      for (let d = 0; d < 10; d++) {
        const dx = x + 6 + (d % 2) * 5;
        const dy = y + 10 + d * (rowH / 11);
        g.fillRect(dx, dy, 1.8, 1.8);
      }

      // Crisp black ink vertical plank joint
      g.fillStyle = '#151517';
      g.fillRect(x, y, 2.5, rowH);
      x += len;
      idx++;
    }
    // Crisp black ink horizontal plank seam
    g.fillStyle = '#151517';
    g.fillRect(0, y, 1024, 2.8);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 5);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWallPanelTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const g = c.getContext('2d');
  const rng = createSeededRng(2027);

  g.fillStyle = '#E6E6E1';
  g.fillRect(0, 0, 1024, 512);

  // Subtle architectural manga wall panels
  const cols = 6;
  const colW = 1024 / cols;
  for (let i = 0; i < cols; i++) {
    const px = i * colW;
    g.fillStyle = i % 2 === 0 ? '#E4E4DF' : '#E0E0DA';
    g.fillRect(px + 10, 26, colW - 20, 326);
    g.strokeStyle = '#151517';
    g.lineWidth = 2.5;
    g.strokeRect(px + 10, 26, colW - 20, 326);

    // Subtle upper corner comic hatching
    g.strokeStyle = 'rgba(21, 21, 23, 0.12)';
    g.lineWidth = 1.1;
    for (let h = 0; h < 6; h++) {
      g.beginPath();
      g.moveTo(px + 14 + h * 7, 30);
      g.lineTo(px + 14, 30 + h * 7);
      g.stroke();
    }
  }

  // Lower wainscot band
  g.fillStyle = '#DDDDD7';
  g.fillRect(0, 366, 1024, 146);
  g.fillStyle = '#0B0B0C';
  g.fillRect(0, 364, 1024, 4);
  g.fillRect(0, 488, 1024, 4);

  // Light paper grain dots
  g.fillStyle = 'rgba(21, 21, 23, 0.045)';
  for (let i = 0; i < 1200; i++) {
    g.fillRect(rng() * 1024, rng() * 512, 1.5, 1.5);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(2, 1);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTabletopTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 2048;
  const g = c.getContext('2d');
  const rng = createSeededRng(3037);

  // Matte mid-light cool gray surface (#8F959E)
  g.fillStyle = '#8F959E';
  g.fillRect(0, 0, 1024, 2048);

  // Very subtle paper/ink grain so the table stays bright and clean
  for (let i = 0; i < 18000; i++) {
    const shade = rng() > 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(11,11,12,0.045)';
    g.fillStyle = shade;
    g.fillRect(rng() * 1024, rng() * 2048, 2, 2);
  }

  // Crisp #FFFFFF perimeter lines (0.02 m regulation width mapped to texture)
  const linePxX = Math.round((0.020 / CONSTANTS.TABLE_WIDTH) * 1024); // ~13 px
  const linePxZ = Math.round((0.020 / CONSTANTS.TABLE_LENGTH) * 2048); // ~15 px

  // Subtle dark ink framing lines right inside white lines so lines pop like manga art
  g.fillStyle = '#1B1D21';
  g.fillRect(0, 0, 1024, linePxZ + 3);
  g.fillRect(0, 2048 - linePxZ - 3, 1024, linePxZ + 3);
  g.fillRect(0, 0, linePxX + 3, 2048);
  g.fillRect(1024 - linePxX - 3, 0, linePxX + 3, 2048);

  // Pure white outer border lines
  g.fillStyle = '#FFFFFF';
  g.fillRect(0, 0, 1024, linePxZ);
  g.fillRect(0, 2048 - linePxZ, 1024, linePxZ);
  g.fillRect(0, 0, linePxX, 2048);
  g.fillRect(1024 - linePxX, 0, linePxX, 2048);

  // Crisp center line (clearly readable in perspective, outlined sharply)
  const centerW = 6;
  g.fillStyle = '#1B1D21';
  g.fillRect(512 - centerW / 2 - 2, linePxZ, centerW + 4, 2048 - linePxZ * 2);
  g.fillStyle = '#FFFFFF';
  g.fillRect(512 - centerW / 2, linePxZ, centerW, 2048 - linePxZ * 2);

  // Crisp ink net shadow seam at midpoint z = 0
  g.fillStyle = 'rgba(11, 11, 12, 0.25)';
  g.fillRect(0, 1024 - 4, 1024, 8);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 16;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createNetTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 128;
  const g = c.getContext('2d');

  g.clearRect(0, 0, 1024, 128);

  // Bright #FFFFFF top tape (top ~17 px) bordered sharply in #0B0B0C black ink
  const tapeH = 18;
  g.fillStyle = '#FFFFFF';
  g.fillRect(0, 0, 1024, tapeH);
  g.fillStyle = '#0B0B0C';
  g.fillRect(0, 0, 1024, 3);
  g.fillRect(0, tapeH - 3, 1024, 3);

  // Crisp black-and-white crosshatched mesh below top tape
  const stepX = 12;
  const stepY = 11;

  // Fine white highlight threads offset 1 px for crisp manga contrast
  g.strokeStyle = 'rgba(255, 255, 255, 0.65)';
  g.lineWidth = 1.2;
  for (let x = 1; x <= 1024; x += stepX) {
    g.beginPath();
    g.moveTo(x, tapeH);
    g.lineTo(x, 128);
    g.stroke();
  }
  for (let y = tapeH + 1; y <= 128; y += stepY) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(1024, y);
    g.stroke();
  }

  // Primary bold #0B0B0C mesh grid
  g.strokeStyle = '#0B0B0C';
  g.lineWidth = 1.9;
  for (let x = 0; x <= 1024; x += stepX) {
    g.beginPath();
    g.moveTo(x, tapeH);
    g.lineTo(x, 128);
    g.stroke();
  }
  for (let y = tapeH; y <= 128; y += stepY) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(1024, y);
    g.stroke();
  }

  // Bottom border cord
  g.fillStyle = '#0B0B0C';
  g.fillRect(0, 125, 1024, 3);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createRubberStippleTexture(baseHex, dotDark, dotLight) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = baseHex;
  g.fillRect(0, 0, 256, 256);

  const step = 7;
  for (let y = 0; y < 256; y += step) {
    const shift = ((y / step) % 2) * (step * 0.5);
    for (let x = 0; x < 256; x += step) {
      g.fillStyle = dotDark;
      g.fillRect(x + shift, y, 2.2, 2.2);
      g.fillStyle = dotLight;
      g.fillRect(x + shift + 1.4, y + 1.4, 1.3, 1.3);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createHandleGrainTexture(baseHex) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = baseHex;
  g.fillRect(0, 0, 128, 256);

  // Subtle vertical ash-gray ink grain
  g.strokeStyle = 'rgba(11, 11, 12, 0.14)';
  g.lineWidth = 1.5;
  for (let x = 8; x < 128; x += 12) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + ((x % 24) - 12) * 0.15, 256);
    g.stroke();
  }
  // Crisp monotone grip stripe accent
  g.fillStyle = '#151517';
  g.fillRect(54, 0, 20, 256);
  g.fillStyle = '#FFFFFF';
  g.fillRect(61, 0, 6, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBallShadowTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 6, 64, 64, 60);
  grad.addColorStop(0.0, 'rgba(11, 11, 12, 0.80)');
  grad.addColorStop(0.55, 'rgba(11, 11, 12, 0.52)');
  grad.addColorStop(0.85, 'rgba(11, 11, 12, 0.16)');
  grad.addColorStop(1.0, 'rgba(11, 11, 12, 0.0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTrailTextures() {
  const make = (drawFn) => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const g = c.getContext('2d');
    g.clearRect(0, 0, 256, 64);
    drawFn(g);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };

  // Heavy Topspin: solid crisp #0B0B0C ink ribbon with sharp white angled chevrons
  const topspin = make((g) => {
    g.fillStyle = '#0B0B0C';
    g.fillRect(0, 6, 256, 52);
    g.strokeStyle = '#FFFFFF';
    g.lineWidth = 6;
    g.lineJoin = 'miter';
    for (let x = 20; x < 260; x += 48) {
      g.beginPath();
      g.moveTo(x - 16, 12);
      g.lineTo(x + 10, 32);
      g.lineTo(x - 16, 52);
      g.stroke();
    }
  });

  // Backspin / Downspin: crisp dashed #FFFFFF ribbon with thin #0B0B0C border
  const backspin = make((g) => {
    for (let x = 8; x < 256; x += 52) {
      g.fillStyle = '#0B0B0C';
      g.fillRect(x, 10, 34, 44);
      g.fillStyle = '#FFFFFF';
      g.fillRect(x + 4, 15, 26, 34);
    }
  });

  // Flat: subtle translucent light-gray speed streak
  const flat = make((g) => {
    g.fillStyle = 'rgba(130, 134, 140, 0.42)';
    g.fillRect(0, 14, 256, 36);
    g.fillStyle = 'rgba(11, 11, 12, 0.32)';
    g.fillRect(0, 14, 256, 3);
    g.fillRect(0, 47, 256, 3);
  });

  // High Power (7-8+ clicks): thick double-bordered B&W impact streak + trailing speed ticks
  const overdrive = make((g) => {
    g.fillStyle = '#0B0B0C';
    g.fillRect(0, 2, 256, 60);
    g.fillStyle = '#FFFFFF';
    g.fillRect(0, 10, 256, 44);
    g.fillStyle = '#0B0B0C';
    g.fillRect(0, 17, 256, 6);
    g.fillRect(0, 41, 256, 6);
    // Sharp trailing speed ticks inside the white core
    g.fillStyle = '#0B0B0C';
    for (let x = 14; x < 256; x += 32) {
      g.beginPath();
      g.moveTo(x, 26);
      g.lineTo(x + 18, 32);
      g.lineTo(x, 38);
      g.closePath();
      g.fill();
    }
  });

  return { topspin, backspin, flat, overdrive };
}

// ============================================================
// THREE.JS SCENE, CEL SHADING & BOLD BLACK INK OUTLINES
// ============================================================
const renderer = new THREE.WebGLRenderer({
  canvas: webglCanvas,
  antialias: true,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: true,
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(PALETTE.PAPER_BG);

// Classic Centered Over-the-Shoulder Camera
const BASE_CAM_POS = new THREE.Vector3(0, 1.38, 2.28);
const BASE_CAM_LOOK = new THREE.Vector3(0, 0.72, -0.25);
const camera = new THREE.PerspectiveCamera(48, 1, 0.05, 45);
camera.position.copy(BASE_CAM_POS);
camera.lookAt(BASE_CAM_LOOK);

// Bright, clean, high-key lighting (never muddy or dark)
const hemiLight = new THREE.HemisphereLight(0xffffff, 0xeaeae5, 1.42);
scene.add(hemiLight);

const overheadLight = new THREE.DirectionalLight(0xffffff, 1.05);
overheadLight.position.set(1.1, 4.5, 1.65);
overheadLight.castShadow = true;
overheadLight.shadow.mapSize.set(2048, 2048);
overheadLight.shadow.camera.near = 0.5;
overheadLight.shadow.camera.far = 10;
overheadLight.shadow.camera.left = -2.3;
overheadLight.shadow.camera.right = 2.3;
overheadLight.shadow.camera.top = 2.5;
overheadLight.shadow.camera.bottom = -2.5;
overheadLight.shadow.bias = -0.0004;
overheadLight.shadow.normalBias = 0.015;
scene.add(overheadLight);

const rimLight = new THREE.DirectionalLight(0xffffff, 0.36);
rimLight.position.set(-1.6, 2.1, -2.6);
scene.add(rimLight);

const toonGradient = createToonGradientMap();
const inkLineMat = new THREE.LineBasicMaterial({ color: PALETTE.INK_BLACK });
const inkHullMat = new THREE.MeshBasicMaterial({
  color: PALETTE.INK_BLACK,
  side: THREE.BackSide,
});

function addInkEdges(mesh, thresholdAngle = 15) {
  const edges = new THREE.EdgesGeometry(mesh.geometry, thresholdAngle);
  const lines = new THREE.LineSegments(edges, inkLineMat);
  lines.scale.setScalar(1.0015);
  mesh.add(lines);
  return lines;
}

function addInvertedHull(mesh, sx, sy, sz, mat = inkHullMat) {
  const hull = new THREE.Mesh(mesh.geometry, mat);
  hull.scale.set(sx, sy, sz);
  hull.castShadow = false;
  hull.receiveShadow = false;
  mesh.add(hull);
  return hull;
}

// ============================================================
// ROOM: FLOOR & WALL PANELING
// ============================================================
function buildRoom() {
  const floorTex = createFloorPlankTexture();
  const floorMat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    map: floorTex,
    gradientMap: toonGradient,
  });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0;
  floor.receiveShadow = true;
  scene.add(floor);

  const wallTex = createWallPanelTexture();
  const wallMat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    map: wallTex,
    gradientMap: toonGradient,
  });

  // Back wall behind bot
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(11.6, 4.4, 0.16), wallMat);
  backWall.position.set(0, 2.2, -3.55);
  backWall.receiveShadow = true;
  addInkEdges(backWall);
  scene.add(backWall);

  // Subtle recessed architectural comic frame strips on back wall
  const panelFrameMat = new THREE.MeshToonMaterial({
    color: PALETTE.WALL_PANEL,
    gradientMap: toonGradient,
  });
  for (let i = -2; i <= 2; i++) {
    const pilaster = new THREE.Mesh(new THREE.BoxGeometry(0.14, 4.3, 0.08), panelFrameMat);
    pilaster.position.set(i * 1.9, 2.15, -3.44);
    addInkEdges(pilaster);
    scene.add(pilaster);
  }
  const dadoRail = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.09, 0.10), panelFrameMat);
  dadoRail.position.set(0, 1.24, -3.44);
  addInkEdges(dadoRail);
  scene.add(dadoRail);

  const baseboard = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.14, 0.10), panelFrameMat);
  baseboard.position.set(0, 0.07, -3.44);
  addInkEdges(baseboard);
  scene.add(baseboard);

  // Distant side walls so wide aspect ratios stay enclosed cleanly
  const sideMat = new THREE.MeshToonMaterial({
    color: PALETTE.SIDE_WALL,
    gradientMap: toonGradient,
  });
  for (const s of [-1, 1]) {
    const sw = new THREE.Mesh(new THREE.BoxGeometry(0.16, 4.4, 12.0), sideMat);
    sw.position.set(s * 5.2, 2.2, 0.4);
    addInkEdges(sw);
    scene.add(sw);
  }
}

// ============================================================
// REGULATION TABLE & NET (EXACT METRIC UNITS)
// ============================================================
function buildTableAndNet() {
  const group = new THREE.Group();

  // Tabletop slab: surface strictly at y = 0.76 (thickness 0.04 m -> center y = 0.74)
  const topTex = createTabletopTexture();
  const topMat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    map: topTex,
    gradientMap: toonGradient,
  });
  const sideMat = new THREE.MeshToonMaterial({
    color: PALETTE.TABLE_APRON,
    gradientMap: toonGradient,
  });

  const slabGeo = new THREE.BoxGeometry(CONSTANTS.TABLE_WIDTH, 0.04, CONSTANTS.TABLE_LENGTH);
  const slabMats = [sideMat, sideMat, topMat, sideMat, sideMat, sideMat];
  const slab = new THREE.Mesh(slabGeo, slabMats);
  slab.position.set(0, CONSTANTS.TABLE_Y - 0.02, 0);
  slab.castShadow = true;
  slab.receiveShadow = true;
  addInkEdges(slab);
  group.add(slab);

  // Outer apron beneath tabletop
  const apronMat = new THREE.MeshToonMaterial({
    color: PALETTE.TABLE_APRON,
    gradientMap: toonGradient,
  });
  const apron = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.075, 2.52), apronMat);
  apron.position.set(0, CONSTANTS.TABLE_Y - 0.04 - 0.0375, 0);
  apron.castShadow = true;
  addInkEdges(apron);
  group.add(apron);

  // Four ink-outlined legs + structural crossbars
  const legMat = new THREE.MeshToonMaterial({
    color: PALETTE.TABLE_LEG,
    gradientMap: toonGradient,
  });
  const legH = CONSTANTS.TABLE_Y - 0.04;
  const legGeo = new THREE.BoxGeometry(0.055, legH, 0.055);
  const legX = 0.62;
  const legZ = 1.12;

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.position.set(sx * legX, legH * 0.5, sz * legZ);
      leg.castShadow = true;
      leg.receiveShadow = true;
      addInkEdges(leg);
      group.add(leg);
    }
    // Side lower bar
    const sideBar = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, legZ * 2), legMat);
    sideBar.position.set(sx * legX, 0.24, 0);
    sideBar.castShadow = true;
    addInkEdges(sideBar);
    group.add(sideBar);
  }
  for (const sz of [-1, 1]) {
    const endBar = new THREE.Mesh(new THREE.BoxGeometry(legX * 2, 0.04, 0.04), legMat);
    endBar.position.set(0, 0.24, sz * legZ);
    endBar.castShadow = true;
    addInkEdges(endBar);
    group.add(endBar);
  }

  // Regulation Net at z = 0, x in [-0.915, +0.915], y in [0.76, 0.9125]
  const netWidth = CONSTANTS.NET_HALF_X * 2;
  const netTex = createNetTexture();
  const netMat = new THREE.MeshBasicMaterial({
    map: netTex,
    transparent: true,
    alphaTest: 0.08,
    side: THREE.DoubleSide,
  });
  const netMesh = new THREE.Mesh(new THREE.PlaneGeometry(netWidth, CONSTANTS.NET_HEIGHT), netMat);
  netMesh.position.set(0, CONSTANTS.TABLE_Y + CONSTANTS.NET_HEIGHT * 0.5, 0);
  netMesh.renderOrder = 3;
  group.add(netMesh);

  // Crisp top tape 3D rib (thin white bar with black ink edges so top tape pops in 3D)
  const tapeMat = new THREE.MeshBasicMaterial({ color: PALETTE.PURE_WHITE });
  const tapeBar = new THREE.Mesh(new THREE.BoxGeometry(netWidth, 0.015, 0.008), tapeMat);
  tapeBar.position.set(0, CONSTANTS.NET_TOP_Y - 0.0075, 0);
  addInkEdges(tapeBar);
  group.add(tapeBar);

  // Ink-outlined end posts & clamps at x = ±0.915 bridging to tabletop edge ±0.7625
  const postMat = new THREE.MeshToonMaterial({
    color: PALETTE.NET_POST,
    gradientMap: toonGradient,
  });
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.024, CONSTANTS.NET_HEIGHT + 0.055, 0.024), postMat);
    post.position.set(sx * CONSTANTS.NET_HALF_X, CONSTANTS.TABLE_Y + (CONSTANTS.NET_HEIGHT - 0.03) * 0.5, 0);
    post.castShadow = true;
    addInkEdges(post);
    group.add(post);

    // Clamp arm connecting post to table edge
    const armLen = CONSTANTS.NET_HALF_X - CONSTANTS.TABLE_HALF_X + 0.04;
    const clampArm = new THREE.Mesh(new THREE.BoxGeometry(armLen, 0.028, 0.042), postMat);
    clampArm.position.set(
      sx * (CONSTANTS.TABLE_HALF_X + armLen * 0.5 - 0.025),
      CONSTANTS.TABLE_Y - 0.025,
      0
    );
    clampArm.castShadow = true;
    addInkEdges(clampArm);
    group.add(clampArm);

    // Clamp jaw gripping table edge
    const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.072, 0.048), postMat);
    jaw.position.set(sx * (CONSTANTS.TABLE_HALF_X - 0.006), CONSTANTS.TABLE_Y - 0.036, 0);
    addInkEdges(jaw);
    group.add(jaw);
  }

  scene.add(group);
}

// ============================================================
// FLAT REALISTIC MONOTONE RACKETS
// ============================================================
function createBladeShape(scale = 1) {
  const rx = 0.075 * scale; // 0.150 m wide
  const ry = 0.0785 * scale; // 0.157 m tall
  const shape = new THREE.Shape();
  const segments = 40;
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    let x = Math.cos(a) * rx;
    let y = Math.sin(a) * ry;
    // Slight classic regulation shoulder taper at the bottom where handle joins
    if (y < -ry * 0.58) {
      const k = (-y - ry * 0.58) / (ry * 0.42);
      x *= 1 - k * 0.28;
    }
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

function createPaddleMesh(isPlayer) {
  const root = new THREE.Group();
  const pivot = new THREE.Group();
  root.add(pivot);

  const bladeShape = createBladeShape(1.0);
  const rubberShape = createBladeShape(0.965);

  // Thin wood-layered blade core (~0.006 m thick)
  const coreGeo = new THREE.ExtrudeGeometry(bladeShape, {
    depth: 0.0056,
    bevelEnabled: true,
    bevelThickness: 0.0008,
    bevelSize: 0.0008,
    bevelSegments: 2,
    curveSegments: 28,
  });
  coreGeo.translate(0, 0, -0.0028);

  const coreMat = new THREE.MeshToonMaterial({
    color: isPlayer ? PALETTE.PLAYER_HANDLE : PALETTE.BOT_BEVEL,
    gradientMap: toonGradient,
  });
  const coreMesh = new THREE.Mesh(coreGeo, coreMat);
  coreMesh.castShadow = true;
  coreMesh.receiveShadow = true;
  pivot.add(coreMesh);

  // Front & back flat rubber sheets (total blade thickness ~0.011 m)
  const rubberTex = isPlayer
    ? createRubberStippleTexture('#454950', 'rgba(11,11,12,0.22)', 'rgba(255,255,255,0.10)')
    : createRubberStippleTexture('#1B1D21', 'rgba(0,0,0,0.35)', 'rgba(235,235,240,0.11)');

  const rubberMat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    map: rubberTex,
    gradientMap: toonGradient,
  });

  const sheetGeo = new THREE.ExtrudeGeometry(rubberShape, {
    depth: 0.0023,
    bevelEnabled: false,
    curveSegments: 28,
  });

  const frontRubber = new THREE.Mesh(sheetGeo, rubberMat);
  frontRubber.position.z = 0.0031;
  frontRubber.castShadow = true;
  pivot.add(frontRubber);

  const backRubber = new THREE.Mesh(sheetGeo, rubberMat);
  backRubber.position.z = -0.0054;
  backRubber.castShadow = true;
  pivot.add(backRubber);

  // Tuned inverted-hull black ink outline on the flat blade
  // Inflated ~1.055 on X/Y and carefully tuned on Z so flat blades have a razor-sharp
  // uniform comic border with zero puffy side distortion.
  const bladeHullGeo = new THREE.ExtrudeGeometry(bladeShape, {
    depth: 0.0108,
    bevelEnabled: true,
    bevelThickness: 0.001,
    bevelSize: 0.001,
    bevelSegments: 2,
    curveSegments: 28,
  });
  bladeHullGeo.translate(0, 0, -0.0054);
  const bladeHull = new THREE.Mesh(bladeHullGeo, inkHullMat);
  bladeHull.scale.set(1.055, 1.05, 1.18);
  pivot.add(bladeHull);

  // Crisp subtle white rim highlight on blade edge
  // (for Player: crisp inner rim edge; for Bot: bright white outline rim so it pops behind the net)
  const rimPts = bladeShape.getPoints(44).map((p) => new THREE.Vector3(p.x * 0.985, p.y * 0.985, 0));
  const rimGeo = new THREE.BufferGeometry().setFromPoints(rimPts);
  const rimMat = new THREE.LineBasicMaterial({
    color: PALETTE.PURE_WHITE,
    transparent: true,
    opacity: isPlayer ? 0.72 : 0.92,
  });
  const rimFront = new THREE.LineLoop(rimGeo, rimMat);
  rimFront.position.z = 0.0057;
  pivot.add(rimFront);
  const rimBack = new THREE.LineLoop(rimGeo, rimMat);
  rimBack.position.z = -0.0057;
  pivot.add(rimBack);

  // Flared ergonomic wood handle
  const handleShape = new THREE.Shape();
  handleShape.moveTo(-0.0135, 0);
  handleShape.lineTo(0.0135, 0);
  handleShape.quadraticCurveTo(0.013, -0.048, 0.0175, -0.098);
  handleShape.lineTo(-0.0175, -0.098);
  handleShape.quadraticCurveTo(-0.013, -0.048, -0.0135, 0);
  handleShape.closePath();

  const handleGeo = new THREE.ExtrudeGeometry(handleShape, {
    depth: 0.017,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.0022,
    bevelSegments: 2,
  });
  handleGeo.translate(0, 0, -0.0085);

  const handleTex = createHandleGrainTexture(isPlayer ? '#CFCFC8' : '#BDBDB6');
  const handleMat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    map: handleTex,
    gradientMap: toonGradient,
  });
  const handleMesh = new THREE.Mesh(handleGeo, handleMat);
  handleMesh.position.set(0, -0.068, 0);
  handleMesh.castShadow = true;

  // Inverted-hull ink border around handle
  addInvertedHull(handleMesh, 1.13, 1.03, 1.15);
  pivot.add(handleMesh);

  // Subtle white-bordered ink collar where handle meets blade
  const collar = new THREE.Mesh(
    new THREE.BoxGeometry(0.036, 0.010, 0.022),
    new THREE.MeshToonMaterial({ color: PALETTE.INK_BLACK, gradientMap: toonGradient })
  );
  collar.position.set(0, -0.070, 0);
  pivot.add(collar);

  return { root, pivot };
}

// ============================================================
// BALL, VERTICALLY PINNED SHADOW & MONOTONE SPIN TRAILS
// ============================================================
function createBallVisuals() {
  // Pure matte #FFFFFF ball (r = 0.020 m) with bold #0B0B0C inverted-hull border
  const ballGeo = new THREE.SphereGeometry(CONSTANTS.BALL_RADIUS, 24, 18);
  const ballMat = new THREE.MeshToonMaterial({
    color: PALETTE.PURE_WHITE,
    emissive: 0x303030, // slight neutral lift so pure white reads brightly in cel shadows
    gradientMap: toonGradient,
  });
  const ballMesh = new THREE.Mesh(ballGeo, ballMat);
  ballMesh.castShadow = false; // dedicated crisp vertical drop-shadow handles table/floor tracking
  addInvertedHull(ballMesh, 1.21, 1.21, 1.21);
  scene.add(ballMesh);

  // Crisp dark ink drop-shadow ellipse pinned strictly vertically beneath the ball
  const shadowGeo = new THREE.CircleGeometry(0.034, 24);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: createBallShadowTexture(),
    transparent: true,
    depthWrite: false,
    opacity: 0.78,
  });
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.set(0, CONSTANTS.TABLE_Y + 0.001, 0);
  shadowMesh.renderOrder = 2;
  scene.add(shadowMesh);

  // Crisp monochrome bounce ripple ring on tabletop
  const ringGeo = new THREE.RingGeometry(0.014, 0.024, 24);
  const ringMat = new THREE.MeshBasicMaterial({
    color: PALETTE.INK_BLACK,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const bounceRing = new THREE.Mesh(ringGeo, ringMat);
  bounceRing.rotation.x = -Math.PI / 2;
  bounceRing.position.set(0, CONSTANTS.TABLE_Y + 0.002, 0);
  bounceRing.renderOrder = 3;
  scene.add(bounceRing);

  return { ballMesh, shadowMesh, bounceRing };
}

class MonotoneTrailRibbon {
  constructor(maxPoints = 28) {
    this.maxPoints = maxPoints;
    this.points = [];
    this.textures = createTrailTextures();
    this.materials = {
      topspin: new THREE.MeshBasicMaterial({
        map: this.textures.topspin,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        opacity: 0.92,
      }),
      backspin: new THREE.MeshBasicMaterial({
        map: this.textures.backspin,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        opacity: 0.92,
      }),
      flat: new THREE.MeshBasicMaterial({
        map: this.textures.flat,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        opacity: 0.78,
      }),
      overdrive: new THREE.MeshBasicMaterial({
        map: this.textures.overdrive,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        opacity: 0.98,
      }),
    };

    const vertCount = maxPoints * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.uvs = new Float32Array(vertCount * 2);
    const indices = [];
    for (let i = 0; i < maxPoints - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setIndex(indices);
    this.geometry.setDrawRange(0, 0);

    this.mesh = new THREE.Mesh(this.geometry, this.materials.flat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    scene.add(this.mesh);

    this._tmpTan = new THREE.Vector3();
    this._tmpCam = new THREE.Vector3();
    this._tmpSide = new THREE.Vector3();
    this._mode = 'flat';
  }

  clear() {
    this.points.length = 0;
    this.geometry.setDrawRange(0, 0);
  }

  push(pos, mode) {
    if (mode !== this._mode) {
      this._mode = mode;
      this.mesh.material = this.materials[mode] || this.materials.flat;
    }
    const last = this.points[this.points.length - 1];
    if (last && Math.hypot(pos.x - last.x, pos.y - last.y, pos.z - last.z) < 0.015) {
      return;
    }
    this.points.push({ x: pos.x, y: pos.y, z: pos.z });
    if (this.points.length > this.maxPoints) {
      this.points.shift();
    }
  }

  update(camPos) {
    const n = this.points.length;
    if (n < 2) {
      this.geometry.setDrawRange(0, 0);
      return;
    }

    const baseHalfW = this._mode === 'overdrive' ? 0.030 : this._mode === 'flat' ? 0.016 : 0.022;
    let totalLen = 0;

    for (let i = 0; i < n; i++) {
      const curr = this.points[i];
      const prev = this.points[Math.max(0, i - 1)];
      const next = this.points[Math.min(n - 1, i + 1)];

      if (i > 0) {
        totalLen += Math.hypot(curr.x - prev.x, curr.y - prev.y, curr.z - prev.z);
      }

      this._tmpTan.set(next.x - prev.x, next.y - prev.y, next.z - prev.z);
      if (this._tmpTan.lengthSq() < 1e-8) this._tmpTan.set(0, 0, -1);
      else this._tmpTan.normalize();

      this._tmpCam.set(camPos.x - curr.x, camPos.y - curr.y, camPos.z - curr.z).normalize();
      this._tmpSide.crossVectors(this._tmpTan, this._tmpCam);
      if (this._tmpSide.lengthSq() < 1e-8) this._tmpSide.set(1, 0, 0);
      else this._tmpSide.normalize();

      const t = i / (n - 1); // 0 = tail, 1 = head behind ball
      const halfW = baseHalfW * Math.pow(t, 0.85);

      const vi = i * 6;
      this.positions[vi + 0] = curr.x - this._tmpSide.x * halfW;
      this.positions[vi + 1] = curr.y - this._tmpSide.y * halfW;
      this.positions[vi + 2] = curr.z - this._tmpSide.z * halfW;

      this.positions[vi + 3] = curr.x + this._tmpSide.x * halfW;
      this.positions[vi + 4] = curr.y + this._tmpSide.y * halfW;
      this.positions[vi + 5] = curr.z + this._tmpSide.z * halfW;

      const u = totalLen * 3.8;
      const ui = i * 4;
      this.uvs[ui + 0] = u;
      this.uvs[ui + 1] = 0;
      this.uvs[ui + 2] = u;
      this.uvs[ui + 3] = 1;
    }

    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.uv.needsUpdate = true;
    this.geometry.setDrawRange(0, (n - 1) * 6);
  }
}

// ============================================================
// FULL-VIEWPORT 2D MANGA SCORING IMPACT FRAMES + MINI FLASH
// ============================================================
class ImpactFrameEngine {
  constructor(canvas, ctx) {
    this.canvas = canvas;
    this.ctx = ctx;
    this.w = 1;
    this.h = 1;
    this.dpr = 1;

    this.active = false;
    this.elapsed = 0;
    this.flashDuration = 0.072; // 2 stark inverted frames (~36ms each)
    this.holdDuration = 0.62;   // 0.60s+ comic panel hold
    this.totalDuration = 0.72;
    this.winner = 'player';
    this.reason = 'POINT!';
    this.scoreText = 'SCORE: 1 - 0';
    this.originX = 0.5;
    this.originY = 0.5;
    this.seed = 1;

    // Mini contact flash for 7-8+ click smashes
    this.miniActive = false;
    this.miniElapsed = 0;
    this.miniDuration = 0.075;
    this.miniX = 0.5;
    this.miniY = 0.5;
    this.miniSeed = 1;
  }

  resize(width, height, dpr) {
    this.w = width;
    this.h = height;
    this.dpr = dpr;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
  }

  projectWorldToScreen(worldPos) {
    const v = new THREE.Vector3(worldPos.x, worldPos.y, worldPos.z).project(camera);
    const sx = clamp((v.x * 0.5 + 0.5) * this.w, this.w * 0.12, this.w * 0.88);
    const sy = clamp((-v.y * 0.5 + 0.5) * this.h, this.h * 0.15, this.h * 0.85);
    return { x: sx, y: sy };
  }

  triggerPointImpact({ winner, reason, scorePlayer, scoreBot, rallyCount, worldPos }) {
    const pt = this.projectWorldToScreen(worldPos);
    this.active = true;
    this.elapsed = 0;
    this.winner = winner;
    this.reason = reason || (winner === 'player' ? 'WINNER!' : 'SCORED!');
    this.scoreText = `SCORE: ${scorePlayer} - ${scoreBot}`;
    this.originX = pt.x;
    this.originY = pt.y;
    this.seed = scorePlayer * 131 + scoreBot * 73 + rallyCount * 19 + 7;
  }

  triggerMiniContactFlash(worldPos, seed) {
    const pt = this.projectWorldToScreen(worldPos);
    this.miniActive = true;
    this.miniElapsed = 0;
    this.miniX = pt.x;
    this.miniY = pt.y;
    this.miniSeed = seed || 17;
  }

  clear() {
    this.active = false;
    this.miniActive = false;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  updateAndDraw(realDt) {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    if (!this.active && !this.miniActive) return;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Mini contact flash for 7-8+ click overdrive smash
    if (this.miniActive) {
      this.miniElapsed += realDt;
      if (this.miniElapsed >= this.miniDuration) {
        this.miniActive = false;
      } else {
        this._drawMiniFlash(ctx);
      }
    }

    // 2. Full-screen scoring impact frames
    if (this.active) {
      this.elapsed += realDt;
      if (this.elapsed >= this.totalDuration) {
        this.active = false;
        return;
      }

      if (this.elapsed < this.flashDuration) {
        // Phase 1: 2 stark high-contrast B&W inverted frames (~36ms each)
        const frameIdx = this.elapsed < this.flashDuration * 0.5 ? 0 : 1;
        this._drawInvertedFlash(ctx, frameIdx);
      } else {
        // Phase 2: Speed-line comic panel hold (~0.60s) with smooth crisp exit
        const holdT = (this.elapsed - this.flashDuration) / (this.totalDuration - this.flashDuration);
        const alpha = holdT > 0.88 ? clamp(1 - (holdT - 0.88) / 0.12, 0, 1) : 1;
        this._drawComicPanelHold(ctx, holdT, alpha);
      }
    }
  }

  _drawMiniFlash(ctx) {
    const p = this.miniElapsed / this.miniDuration;
    const x = this.miniX;
    const y = this.miniY;
    const r = 16 + p * 74;
    const rng = createSeededRng(this.miniSeed);

    ctx.save();
    ctx.globalAlpha = 1 - p * 0.7;

    // Stark white shock ring with bold black ink outline
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.strokeStyle = '#0B0B0C';
    ctx.lineWidth = 8 * (1 - p * 0.5);
    ctx.stroke();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 4 * (1 - p * 0.5);
    ctx.stroke();

    // 14 jagged radial speed ticks
    const spikes = 14;
    for (let i = 0; i < spikes; i++) {
      const a = (i / spikes) * Math.PI * 2 + rng() * 0.16;
      const r0 = r * 0.75;
      const r1 = r + 26 + rng() * 34;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
      ctx.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
      ctx.strokeStyle = i % 2 === 0 ? '#0B0B0C' : '#FFFFFF';
      ctx.lineWidth = i % 2 === 0 ? 3.5 : 2.2;
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawInvertedFlash(ctx, frameIdx) {
    const bg = frameIdx === 0 ? '#0B0B0C' : '#FFFFFF';
    const fg = frameIdx === 0 ? '#FFFFFF' : '#0B0B0C';
    const ox = this.originX;
    const oy = this.originY;
    const maxR = Math.hypot(this.w, this.h);
    const rng = createSeededRng(this.seed + frameIdx * 97);

    // Stark full-viewport solid B&W fill
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.w, this.h);

    // Sharp jagged starburst radiating directly from projected ball/miss point
    const rayCount = 34;
    ctx.fillStyle = fg;
    ctx.beginPath();
    for (let i = 0; i < rayCount * 2; i++) {
      const a = (i / (rayCount * 2)) * Math.PI * 2 + frameIdx * 0.08;
      const radius = i % 2 === 0
        ? maxR * (0.55 + rng() * 0.55)
        : 34 + rng() * 64;
      const px = ox + Math.cos(a) * radius;
      const py = oy + Math.sin(a) * radius;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();

    // Inner contrasting shock circle at exact contact/miss origin
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(ox, oy, 26 + frameIdx * 18, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = fg;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(ox, oy, 48 + frameIdx * 28, 0, Math.PI * 2);
    ctx.stroke();
  }

  _drawComicPanelHold(ctx, holdT, alpha) {
    const isPlayer = this.winner === 'player';
    const ox = this.originX;
    const oy = this.originY;
    const maxR = Math.hypot(this.w, this.h) * 1.05;
    const rng = createSeededRng(this.seed + 503);

    ctx.save();
    ctx.globalAlpha = alpha;

    // Subtle high-contrast comic tint around edges (lighter for Player, darker for Bot)
    const edgeGrad = ctx.createRadialGradient(
      this.w * 0.5,
      this.h * 0.5,
      Math.min(this.w, this.h) * 0.22,
      this.w * 0.5,
      this.h * 0.5,
      maxR * 0.68
    );
    if (isPlayer) {
      edgeGrad.addColorStop(0, 'rgba(255, 255, 255, 0.0)');
      edgeGrad.addColorStop(0.75, 'rgba(255, 255, 255, 0.25)');
      edgeGrad.addColorStop(1, 'rgba(11, 11, 12, 0.45)');
    } else {
      edgeGrad.addColorStop(0, 'rgba(11, 11, 12, 0.14)');
      edgeGrad.addColorStop(0.7, 'rgba(11, 11, 12, 0.42)');
      edgeGrad.addColorStop(1, 'rgba(11, 11, 12, 0.80)');
    }
    ctx.fillStyle = edgeGrad;
    ctx.fillRect(0, 0, this.w, this.h);

    // Dense tapered black-and-white manga radial speed lines framing the viewport edges
    const lineCount = 88;
    const innerBase = Math.min(this.w, this.h) * (isPlayer ? 0.34 : 0.30);
    for (let i = 0; i < lineCount; i++) {
      const a = (i / lineCount) * Math.PI * 2 + (rng() - 0.5) * 0.03;
      const innerR = innerBase + rng() * Math.min(this.w, this.h) * 0.18;
      const spread = (0.008 + rng() * 0.017) * (i % 3 === 0 ? 1.5 : 0.85);
      const isBlack = isPlayer ? (i % 5 !== 0) : (i % 3 !== 0);

      ctx.fillStyle = isBlack ? '#0B0B0C' : '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(ox + Math.cos(a) * innerR, oy + Math.sin(a) * innerR);
      ctx.lineTo(ox + Math.cos(a - spread) * maxR, oy + Math.sin(a - spread) * maxR);
      ctx.lineTo(ox + Math.cos(a + spread) * maxR, oy + Math.sin(a + spread) * maxR);
      ctx.closePath();
      ctx.fill();
    }

    // Subtle deterministic flying ink-splatter dots & streaks
    const splatCount = 42;
    for (let i = 0; i < splatCount; i++) {
      const a = rng() * Math.PI * 2;
      const dist = (0.18 + rng() * 0.36 + holdT * 0.08) * Math.min(this.w, this.h);
      const px = this.w * 0.5 + Math.cos(a) * dist * 1.25;
      const py = this.h * 0.5 + Math.sin(a) * dist * 0.82;
      const rad = 2.0 + rng() * 5.2;
      ctx.fillStyle = i % 3 === 0 ? '#FFFFFF' : '#0B0B0C';
      ctx.beginPath();
      ctx.ellipse(px, py, rad * 1.45, rad * 0.8, a, 0, Math.PI * 2);
      ctx.fill();
      if (i % 3 === 0) {
        ctx.strokeStyle = '#0B0B0C';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // Centered jagged comic starburst banner
    const cx = this.w * 0.5;
    const cy = this.h * 0.48;
    const scalePop = holdT < 0.08 ? 0.78 + (holdT / 0.08) * 0.28 : 1.0 + Math.sin(holdT * Math.PI) * 0.03;
    const rx = Math.min(265, this.w * 0.36);
    const ry = Math.min(118, this.h * 0.22);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scalePop, scalePop);
    ctx.rotate(isPlayer ? -0.045 : 0.045);

    const drawBurstPath = (sx, sy, oxOff, oyOff) => {
      const pts = 24;
      const burstRng = createSeededRng(this.seed + 911);
      ctx.beginPath();
      for (let i = 0; i < pts * 2; i++) {
        const ang = (i / (pts * 2)) * Math.PI * 2;
        const mult = i % 2 === 0 ? 1.14 + burstRng() * 0.14 : 0.80 + burstRng() * 0.08;
        const bx = oxOff + Math.cos(ang) * sx * mult;
        const by = oyOff + Math.sin(ang) * sy * mult;
        if (i === 0) ctx.moveTo(bx, by);
        else ctx.lineTo(bx, by);
      }
      ctx.closePath();
    };

    // Hard comic offset shadow
    drawBurstPath(rx, ry, 10, 10);
    ctx.fillStyle = isPlayer ? '#0B0B0C' : '#FFFFFF';
    ctx.fill();
    if (!isPlayer) {
      ctx.strokeStyle = '#0B0B0C';
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    // Main jagged starburst polygon
    drawBurstPath(rx, ry, 0, 0);
    ctx.fillStyle = isPlayer ? '#FFFFFF' : '#0B0B0C';
    ctx.fill();
    ctx.strokeStyle = '#0B0B0C';
    ctx.lineWidth = 6;
    ctx.stroke();

    // Inner contrasting comic rim for Bot inverted burst (and crisp accent for Player)
    drawBurstPath(rx * 0.90, ry * 0.86, 0, 0);
    ctx.strokeStyle = isPlayer ? '#0B0B0C' : '#FFFFFF';
    ctx.lineWidth = isPlayer ? 2 : 3.5;
    ctx.stroke();

    // Bold angled comic typography
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const headline = isPlayer ? 'POINT!' : 'BOT +1';
    const subline = isPlayer ? `PLAYER +1  ·  ${this.reason}` : `SCORED!  ·  ${this.reason}`;
    const mainSize = Math.round(clamp(this.w * 0.068, 44, 72));
    const subSize = Math.round(clamp(this.w * 0.020, 14, 21));
    const scoreSize = Math.round(clamp(this.w * 0.023, 16, 24));

    // Headline with thick stroke + hard offset shadow
    ctx.font = `italic 900 ${mainSize}px Impact, "Arial Black", sans-serif`;
    ctx.fillStyle = isPlayer ? '#0B0B0C' : '#FFFFFF';
    ctx.fillText(headline, 4, -22 + 4);

    ctx.lineWidth = 9;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = isPlayer ? '#0B0B0C' : '#FFFFFF';
    ctx.strokeText(headline, 0, -22);
    ctx.fillStyle = isPlayer ? '#FFFFFF' : '#0B0B0C';
    ctx.fillText(headline, 0, -22);

    // Extra crisp inner text clarity for inverted Bot frame
    if (!isPlayer) {
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#0B0B0C';
      ctx.strokeText(headline, 0, -22);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(headline, 0, -22);
    }

    // Sub-badge line (PLAYER +1 / SCORED!)
    ctx.font = `900 ${subSize}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = isPlayer ? '#0B0B0C' : '#FFFFFF';
    ctx.fillText(subline, 0, 22);

    // Score pill
    ctx.font = `900 ${scoreSize}px Impact, "Arial Black", sans-serif`;
    const pillW = ctx.measureText(this.scoreText).width + 28;
    const pillH = scoreSize + 10;
    ctx.fillStyle = isPlayer ? '#0B0B0C' : '#FFFFFF';
    ctx.fillRect(-pillW * 0.5, 42, pillW, pillH);
    ctx.strokeStyle = isPlayer ? '#0B0B0C' : '#0B0B0C';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(-pillW * 0.5, 42, pillW, pillH);
    ctx.fillStyle = isPlayer ? '#FFFFFF' : '#0B0B0C';
    ctx.fillText(this.scoreText, 0, 42 + pillH * 0.5 + 1);

    ctx.restore();
    ctx.restore();
  }
}

// ============================================================
// BUILD SCENE OBJECTS
// ============================================================
buildRoom();
buildTableAndNet();

const playerPaddleVisual = createPaddleMesh(true);
const botPaddleVisual = createPaddleMesh(false);
scene.add(playerPaddleVisual.root);
scene.add(botPaddleVisual.root);

const { ballMesh, shadowMesh, bounceRing } = createBallVisuals();
const trailRibbon = new MonotoneTrailRibbon(28);
const impactEngine = new ImpactFrameEngine(impactCanvas, impactCtx);

// ============================================================
// GAME STATE, CONTROLS & SYMMETRIC 0.50s POWER BOX
// ============================================================
const ball = createBallState();
const bot = createBotController('superReflex');

const player = {
  x: 0,
  y: 0.94,
  z: CONSTANTS.PLAYER_BASE_Z,
  vx: 0,
  targetX: 0,
  spinInput: 0,      // [-1 = backspin, 0 = flat, +1 = topspin]
  targetSpin: 0,
  clicks: 0,
  swingPulse: 0,
  active: true,
};

const match = {
  started: false,
  phase: 'menu', // 'menu' | 'serve' | 'rally' | 'impact' | 'gameover'
  scorePlayer: 0,
  scoreBot: 0,
  server: 'player',
  rally: 0,
  longestRally: 0,
  topSpeedKmh: 0,
  botServeTimer: 0,
  pointCooldown: 0,
  hitstopTimer: 0,
  shakeIntensity: 0,
  bounceRingTimer: 0,
  lastDisplayedSpeedKmh: 0,
  lastDisplayedRpm: 0,
};

// Active 0.50s Power Charge Box (shared symmetric slot for Player OR Bot)
const powerWindow = {
  active: false,
  side: null, // 'player' | 'bot'
  elapsed: 0,
  duration: CONSTANTS.POWER_WINDOW_DURATION,
  clicks: 0,
};

// Input state
const input = {
  keys: new Set(),
  lastPointerY: null,
  swipeSpinBias: 0,
  useKeyboardSpin: false,
};

// ============================================================
// UI SYNC HELPERS
// ============================================================
function syncScoreHUD() {
  dom.scorePlayer.textContent = String(match.scorePlayer);
  dom.scoreBot.textContent = String(match.scoreBot);
  dom.serveDotPlayer.classList.toggle('active', match.server === 'player');
  dom.serveDotBot.classList.toggle('active', match.server === 'bot');
  dom.rallyCounter.textContent = `RALLY: ${match.rally}`;
}

function syncSpinBadge(spinVal) {
  dom.spinBadge.classList.remove('topspin', 'backspin');
  if (spinVal > 0.22) {
    dom.spinBadge.textContent = 'TOPSPIN ↑';
    dom.spinBadge.classList.add('topspin');
  } else if (spinVal < -0.22) {
    dom.spinBadge.textContent = 'BACKSPIN ↓';
    dom.spinBadge.classList.add('backspin');
  } else {
    dom.spinBadge.textContent = 'FLAT •';
  }
}

function syncDifficultyButtons(diffId) {
  document.querySelectorAll('.diff-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.diff === diffId);
  });
}

function triggerBoxPop(el) {
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');
}

function updatePowerBoxUI() {
  if (!powerWindow.active) {
    dom.playerPowerBox.classList.add('hidden');
    dom.botPowerBox.classList.add('hidden');
    return;
  }

  const remain = Math.max(0, powerWindow.duration - powerWindow.elapsed);
  const pct = clamp((remain / powerWindow.duration) * 100, 0, 100);

  if (powerWindow.side === 'player') {
    dom.botPowerBox.classList.add('hidden');
    dom.playerPowerBox.classList.remove('hidden');
    const info = computeClickPower(powerWindow.clicks);
    const clickLabel = powerWindow.clicks >= 8 ? `${powerWindow.clicks}+` : `${powerWindow.clicks}`;
    dom.playerPowerClicks.textContent = `CLICKS: ${clickLabel}`;
    dom.playerPowerTimer.textContent = `${remain.toFixed(2)}s`;
    dom.playerPowerBar.style.width = `${pct.toFixed(1)}%`;
    dom.playerPowerTier.textContent = info.tier;
    dom.playerPowerTier.classList.toggle('tier-overdrive', info.isOverdrive);

    // Position cleanly beside the player's paddle so neither paddle nor incoming ball is occluded
    const projected = new THREE.Vector3(player.x, player.y, player.z).project(camera);
    const vw = window.innerWidth;
    const padSx = (projected.x * 0.5 + 0.5) * vw;
    const offset = padSx > vw * 0.5 ? -215 : 215;
    const boxX = clamp(padSx + offset, 148, vw - 148);
    dom.playerPowerBox.style.left = `${boxX}px`;
  } else if (powerWindow.side === 'bot') {
    dom.playerPowerBox.classList.add('hidden');
    dom.botPowerBox.classList.remove('hidden');
    const info = computeClickPower(bot.clicks);
    dom.botPowerTitle.textContent = `BOT POWER: ${bot.clicks} CLICKS`;
    dom.botPowerTimer.textContent = `${remain.toFixed(2)}s`;
    dom.botPowerBar.style.width = `${pct.toFixed(1)}%`;
    dom.botPowerTier.textContent = info.tier;
    dom.botPowerTier.classList.toggle('tier-overdrive', info.isOverdrive);

    // Position cleanly above the bot's 3D paddle via screen projection
    const projected = new THREE.Vector3(bot.x, bot.y + 0.28, bot.z).project(camera);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const sx = clamp((projected.x * 0.5 + 0.5) * vw, 140, vw - 140);
    const sy = clamp((-projected.y * 0.5 + 0.5) * vh, 138, vh * 0.52);
    dom.botPowerBox.style.left = `${sx}px`;
    dom.botPowerBox.style.top = `${sy}px`;
  }
}

function updateServeBanner() {
  if (!match.started || match.phase !== 'serve') {
    dom.serveBanner.classList.add('hidden');
    return;
  }
  dom.serveBanner.classList.remove('hidden');
  dom.serveBanner.textContent =
    match.server === 'player' ? 'CLICK OR PRESS SPACE TO SERVE' : 'BOT SERVING...';
}

// ============================================================
// MATCH FLOW & RULES (FIRST TO 11, WIN BY 2, 2-SERVE RULE)
// ============================================================
function computeCurrentServer(scoreP, scoreB) {
  const total = scoreP + scoreB;
  if (scoreP >= 10 && scoreB >= 10) {
    // Deuce: alternating every 1 point
    return total % 2 === 0 ? 'player' : 'bot';
  }
  // Standard: alternating every 2 points
  return Math.floor(total / 2) % 2 === 0 ? 'player' : 'bot';
}

function startNewMatch() {
  sfx.ensure();
  match.started = true;
  match.scorePlayer = 0;
  match.scoreBot = 0;
  match.server = 'player';
  match.rally = 0;
  match.longestRally = 0;
  match.topSpeedKmh = 0;
  match.hitstopTimer = 0;
  match.shakeIntensity = 0;
  match.lastDisplayedSpeedKmh = 0;
  match.lastDisplayedRpm = 0;

  dom.startOverlay.classList.add('hidden');
  dom.gameoverOverlay.classList.add('hidden');
  impactEngine.clear();
  closePowerWindow();

  prepareServe();
}

function prepareServe() {
  match.phase = 'serve';
  match.rally = 0;
  match.botServeTimer = 0.72;
  closePowerWindow();
  resetBotForPoint(bot);
  trailRibbon.clear();

  ball.inPlay = false;
  ball.isServe = true;
  ball.serveServer = match.server;
  ball.lastHitter = match.server;
  ball.bouncesOnSide.player = 0;
  ball.bouncesOnSide.bot = 0;
  ball.serveOwnBounceDone = false;
  ball.netTouchedOnShot = false;
  ball.hasCrossedNet = false;
  ball.powerWindowTriggeredForShot = -1;
  ball.lastShotPower = computeClickPower(0);
  ball.lastSpinType = 'flat';
  ball.vel = { x: 0, y: 0, z: 0 };
  ball.omega = { x: 0, y: 0, z: 0 };

  if (match.server === 'bot') {
    planBotServe(bot, match.scorePlayer, match.scoreBot, player.x);
  }

  player.z = CONSTANTS.PLAYER_BASE_Z;
  player.y = 0.94;
  player.clicks = 0;

  syncScoreHUD();
  updateServeBanner();
}

function launchServe(side) {
  if (match.phase !== 'serve' || match.server !== side) return;

  let launch;
  if (side === 'player') {
    const aimX = clamp(player.x * 0.75, -0.52, 0.52);
    launch = computeServeLaunch({
      side: 'player',
      paddleX: player.x,
      spinInput: player.spinInput,
      targetX: aimX,
    });
    player.swingPulse = 1.0;
  } else {
    const plan = planBotServe(bot, match.scorePlayer, match.scoreBot, player.x);
    launch = computeServeLaunch({
      side: 'bot',
      paddleX: bot.x,
      spinInput: plan.spinInput,
      targetX: plan.targetX,
    });
    bot.swingPulse = 1.0;
  }

  ball.pos = cloneVec3(launch.pos);
  ball.vel = cloneVec3(launch.vel);
  ball.omega = cloneVec3(launch.omega);
  ball.inPlay = true;
  ball.isServe = true;
  ball.serveServer = side;
  ball.lastHitter = side;
  ball.lastSpinType = launch.spinType;
  ball.lastShotPower = computeClickPower(2);
  ball.shotId += 1;
  ball.bouncesOnSide.player = 0;
  ball.bouncesOnSide.bot = 0;
  ball.serveOwnBounceDone = false;
  ball.netTouchedOnShot = false;
  ball.hasCrossedNet = false;
  ball.powerWindowTriggeredForShot = -1;

  trailRibbon.clear();
  match.phase = 'rally';
  updateServeBanner();
  sfx.paddleHit(0.25, false);
}

function closePowerWindow() {
  powerWindow.active = false;
  powerWindow.side = null;
  powerWindow.elapsed = 0;
  powerWindow.clicks = 0;
  bot.powerActive = false;
  updatePowerBoxUI();
}

function triggerPlayerPowerClick() {
  if (!powerWindow.active || powerWindow.side !== 'player') return;
  powerWindow.clicks += 1;
  player.clicks = powerWindow.clicks;
  sfx.powerClick(powerWindow.clicks);
  triggerBoxPop(dom.playerPowerBox);
  updatePowerBoxUI();
}

function awardPoint(winner, reason, worldPos) {
  if (match.phase === 'impact' || match.phase === 'gameover') return;

  closePowerWindow();
  ball.inPlay = false;

  if (winner === 'player') match.scorePlayer += 1;
  else match.scoreBot += 1;

  match.longestRally = Math.max(match.longestRally, match.rally);
  match.server = computeCurrentServer(match.scorePlayer, match.scoreBot);

  // Trigger anime hitstop + camera punch + full-viewport B&W impact frames
  match.phase = 'impact';
  match.hitstopTimer = 0.072;
  match.shakeIntensity = 0.055;
  match.pointCooldown = 0.88;

  impactEngine.triggerPointImpact({
    winner,
    reason,
    scorePlayer: match.scorePlayer,
    scoreBot: match.scoreBot,
    rallyCount: match.rally,
    worldPos,
  });

  sfx.impactFrame(winner === 'player');
  syncScoreHUD();
  updateServeBanner();
}

function checkMatchOver() {
  const p = match.scorePlayer;
  const b = match.scoreBot;
  if ((p >= 11 || b >= 11) && Math.abs(p - b) >= 2) {
    match.phase = 'gameover';
    dom.gameoverTitle.textContent = p > b ? 'PLAYER WINS!' : 'BOT WINS!';
    dom.gameoverScore.textContent = `${p} - ${b}`;
    dom.gameoverStats.innerHTML =
      `LONGEST RALLY: ${match.longestRally} SHOTS<br>` +
      `TOP SPEED: ${Math.round(match.topSpeedKmh)} KM/H · BOT: ${bot.preset.label}`;
    dom.gameoverOverlay.classList.remove('hidden');
    return true;
  }
  return false;
}

// ============================================================
// INPUT LISTENERS (ZERO DRAG-VS-CLICK CONFLICT)
// ============================================================
function updatePointerControls(e) {
  const rect = webglCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1; // [-1, 1]
  const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1; // [-1 top, +1 bottom]

  // Horizontal mouse tracks player paddle cleanly across full baseline
  player.targetX = clamp(nx * 1.18, -CONSTANTS.PADDLE_MAX_X, CONSTANTS.PADDLE_MAX_X);

  // Vertical mouse position + swipe delta drives Topspin (UP ↑) vs Backspin (DOWN ↓)
  if (input.lastPointerY !== null) {
    const dy = e.clientY - input.lastPointerY;
    if (Math.abs(dy) > 1.5) {
      input.useKeyboardSpin = false;
      input.swipeSpinBias = clamp(input.swipeSpinBias - dy * 0.018, -0.75, 0.75);
    }
  }
  input.lastPointerY = e.clientY;

  if (!input.useKeyboardSpin) {
    // Upper zone = Topspin (+1), middle deadzone = Flat (0), lower zone = Backspin (-1)
    const rawZone = -ny;
    let zoneSpin = 0;
    if (Math.abs(rawZone) > 0.14) {
      zoneSpin = Math.sign(rawZone) * clamp((Math.abs(rawZone) - 0.14) / 0.56, 0, 1);
    }
    player.targetSpin = clamp(zoneSpin + input.swipeSpinBias, -1, 1);
  }
}

window.addEventListener('pointermove', updatePointerControls);

webglCanvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  sfx.ensure();
  updatePointerControls(e);

  if (!match.started) return;
  if (powerWindow.active && powerWindow.side === 'player') {
    triggerPlayerPowerClick();
    return;
  }
  if (match.phase === 'serve' && match.server === 'player') {
    launchServe('player');
  }
});

// Prevent double-click text selection / zoom artifacts
window.addEventListener('dblclick', (e) => e.preventDefault());

window.addEventListener('keydown', (e) => {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) {
    e.preventDefault();
  }
  input.keys.add(e.code);

  if (e.code === 'KeyW' || e.code === 'ArrowUp' || e.code === 'KeyS' || e.code === 'ArrowDown') {
    input.useKeyboardSpin = true;
  }

  if (e.code === 'Space' && !e.repeat) {
    sfx.ensure();
    if (!match.started) {
      startNewMatch();
      return;
    }
    if (match.phase === 'gameover') {
      startNewMatch();
      return;
    }
    if (powerWindow.active && powerWindow.side === 'player') {
      triggerPlayerPowerClick();
      return;
    }
    if (match.phase === 'serve' && match.server === 'player') {
      launchServe('player');
    }
  }
});

window.addEventListener('keyup', (e) => {
  input.keys.delete(e.code);
});

// UI Button Bindings
document.querySelectorAll('.diff-btn').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const diffId = btn.dataset.diff;
    setBotDifficulty(bot, diffId);
    syncDifficultyButtons(bot.difficultyId);
  });
});

dom.playBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  startNewMatch();
});

dom.rematchBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  startNewMatch();
});

dom.gameoverRematchBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  startNewMatch();
});

dom.muteBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.muted = !sfx.muted;
  dom.muteBtn.textContent = sfx.muted ? 'MUTED' : 'SFX ON';
  dom.muteBtn.setAttribute('aria-pressed', String(sfx.muted));
  dom.muteBtn.classList.toggle('inverted', sfx.muted);
});

// ============================================================
// PLAYER PADDLE SMOOTH TRACKING & APPROACH ZONE CHECKS
// ============================================================
function updatePlayerPaddle(realDt) {
  // Smooth decay of swipe bias
  input.swipeSpinBias *= Math.exp(-3.2 * realDt);

  // Keyboard horizontal backup (A/D or Left/Right)
  const moveDir =
    (input.keys.has('KeyD') || input.keys.has('ArrowRight') ? 1 : 0) -
    (input.keys.has('KeyA') || input.keys.has('ArrowLeft') ? 1 : 0);
  if (moveDir !== 0) {
    player.targetX = clamp(player.targetX + moveDir * 2.25 * realDt, -CONSTANTS.PADDLE_MAX_X, CONSTANTS.PADDLE_MAX_X);
  }

  // Keyboard spin backup (W/S or Up/Down)
  const spinKeyDir =
    (input.keys.has('KeyW') || input.keys.has('ArrowUp') ? 1 : 0) -
    (input.keys.has('KeyS') || input.keys.has('ArrowDown') ? 1 : 0);
  if (spinKeyDir !== 0) {
    player.targetSpin = clamp(player.targetSpin + spinKeyDir * 2.8 * realDt, -1, 1);
  }

  // Zero-lag responsive horizontal follow
  const prevX = player.x;
  const followX = 1 - Math.exp(-36 * realDt);
  player.x = clamp(player.x + (player.targetX - player.x) * followX, -CONSTANTS.PADDLE_MAX_X, CONSTANTS.PADDLE_MAX_X);
  player.vx = realDt > 1e-4 ? (player.x - prevX) / realDt : 0;

  // Smooth blade pitch transition
  const followSpin = 1 - Math.exp(-20 * realDt);
  player.spinInput += (player.targetSpin - player.spinInput) * followSpin;
  syncSpinBadge(player.spinInput);

  // Smooth automatic Y & Z contact-plane tracking inside player's hitting zone
  // so player skill focuses on horizontal aim, spin, and 0.50s click power
  let targetY = 0.94;
  let targetZ = CONSTANTS.PLAYER_BASE_Z;

  if (ball.inPlay && ball.vel.z > 0.1) {
    const speedZ = Math.abs(ball.vel.z);
    const desiredPlaneZ = clamp(
      CONSTANTS.PLAYER_BASE_Z + clamp((speedZ - 7.5) * 0.028, 0, 0.16),
      CONSTANTS.PLAYER_MIN_Z,
      CONSTANTS.PLAYER_MAX_Z
    );
    const pred = predictIntercept(ball, desiredPlaneZ, 1.5);
    if (pred.willReach && pred.willLandValid) {
      targetY = clamp(pred.y, 0.80, 1.42);
      targetZ = desiredPlaneZ;
    } else if (ball.bouncesOnSide.player >= 1) {
      targetY = clamp(ball.pos.y, 0.80, 1.42);
      targetZ = clamp(Math.max(ball.pos.z + 0.08, CONSTANTS.PLAYER_MIN_Z), CONSTANTS.PLAYER_MIN_Z, CONSTANTS.PLAYER_MAX_Z);
    }
  }

  const trackRate = 1 - Math.exp(-18 * realDt);
  player.y += (targetY - player.y) * trackRate;
  // Hold player Z plane cleanly in front of incoming ball during active 0.50s power window
  if (powerWindow.active && powerWindow.side === 'player') {
    player.z = Math.max(player.z, ball.pos.z + 0.04);
  } else {
    player.z += (targetZ - player.z) * trackRate;
  }
  player.swingPulse = Math.max(0, player.swingPulse - realDt * 5.2);
}

function checkPowerWindowTriggers() {
  if (powerWindow.active || !ball.inPlay || match.phase !== 'rally') return;
  if (ball.powerWindowTriggeredForShot === ball.shotId) return;

  // Player approach zone trigger (after bouncing on player's half, approaching player paddle)
  if (
    ball.vel.z > 0.25 &&
    ball.bouncesOnSide.player >= 1 &&
    ball.pos.z >= 0.78 &&
    ball.pos.z < player.z - 0.03
  ) {
    const timeToPlane = (player.z - ball.pos.z) / Math.max(0.5, ball.vel.z);
    if (timeToPlane <= 0.16 || ball.pos.z >= 1.05) {
      ball.powerWindowTriggeredForShot = ball.shotId;
      powerWindow.active = true;
      powerWindow.side = 'player';
      powerWindow.elapsed = 0;
      powerWindow.duration = CONSTANTS.POWER_WINDOW_DURATION;
      powerWindow.clicks = 0;
      player.clicks = 0;
      updatePowerBoxUI();
      return;
    }
  }

  // Bot approach zone trigger (EXACT SAME 0.50s system!)
  if (
    ball.vel.z < -0.25 &&
    ball.bouncesOnSide.bot >= 1 &&
    bot.shouldReturn &&
    ball.pos.z <= -0.78 &&
    ball.pos.z > bot.z + 0.03
  ) {
    const timeToPlane = (ball.pos.z - bot.z) / Math.max(0.5, Math.abs(ball.vel.z));
    if (timeToPlane <= 0.16 || ball.pos.z <= -1.05) {
      ball.powerWindowTriggeredForShot = ball.shotId;
      startBotPowerWindow(bot, ball, match.rally);
      powerWindow.active = true;
      powerWindow.side = 'bot';
      powerWindow.elapsed = 0;
      powerWindow.duration = CONSTANTS.POWER_WINDOW_DURATION;
      powerWindow.clicks = 0;
      updatePowerBoxUI();
    }
  }
}

// ============================================================
// VISUAL SYNC (PADDLES, BALL, SHADOW, BOUNCE RING, CAMERA)
// ============================================================
function syncVisuals(realDt, nowSec) {
  // Position paddles with natural wrist roll, visible spin pitch & follow-through kick
  const pSwing = player.swingPulse;
  playerPaddleVisual.root.position.set(player.x, player.y, player.z - pSwing * 0.09);
  const pNaturalRoll = clamp(-player.x * 0.32, -0.28, 0.28);
  const pSpinPitch = -player.spinInput * 0.44 - pSwing * 0.24; // topspin tilts forward (-X)
  playerPaddleVisual.pivot.rotation.set(pSpinPitch, 0, pNaturalRoll);

  const bSwing = bot.swingPulse;
  botPaddleVisual.root.position.set(bot.x, bot.y, bot.z + bSwing * 0.09);
  const bNaturalRoll = clamp(bot.x * 0.32, -0.28, 0.28);
  const bSpinPitch = bot.spinInput * 0.44 + bSwing * 0.24; // bot faces +Z, topspin tilts forward (+X)
  botPaddleVisual.pivot.rotation.set(bSpinPitch, 0, bNaturalRoll);

  // Serve toss animation when waiting to serve
  if (match.phase === 'serve') {
    const hoverZ = match.server === 'player' ? player.z - 0.15 : bot.z + 0.15;
    const hoverX = match.server === 'player' ? player.x : bot.x;
    const tossBob = Math.abs(Math.sin(nowSec * 3.6)) * 0.055;
    ball.pos.x = hoverX;
    ball.pos.y = 0.94 + tossBob;
    ball.pos.z = hoverZ;
  }

  ballMesh.position.set(ball.pos.x, ball.pos.y, ball.pos.z);

  // Vertically pinned drop shadow strictly beneath ball (y = 0.761 over table, y = 0.002 over floor)
  const overTable =
    Math.abs(ball.pos.x) <= CONSTANTS.TABLE_HALF_X + 0.01 &&
    Math.abs(ball.pos.z) <= CONSTANTS.TABLE_HALF_Z + 0.01 &&
    ball.pos.y >= CONSTANTS.TABLE_Y - 0.01;
  const shadowY = overTable ? CONSTANTS.TABLE_Y + 0.001 : 0.002;
  const heightAbove = Math.max(0, ball.pos.y - shadowY);
  const shadowScale = clamp(1.0 + heightAbove * 0.62, 0.95, 2.05);
  const shadowAlpha = clamp(0.84 - heightAbove * 0.58, 0.14, 0.84);
  shadowMesh.position.set(ball.pos.x, shadowY, ball.pos.z);
  shadowMesh.scale.setScalar(shadowScale);
  shadowMesh.material.opacity = shadowAlpha;

  // Monotone spin/power ribbon trail
  if (ball.inPlay) {
    const trailMode = ball.lastShotPower.isOverdrive ? 'overdrive' : ball.lastSpinType;
    trailRibbon.push(ball.pos, trailMode);
  }
  trailRibbon.update(camera.position);

  // Tabletop bounce ring animation
  if (match.bounceRingTimer > 0) {
    match.bounceRingTimer = Math.max(0, match.bounceRingTimer - realDt);
    const p = 1 - match.bounceRingTimer / 0.24;
    bounceRing.scale.setScalar(0.8 + p * 3.1);
    bounceRing.material.opacity = (1 - p) * 0.78;
  } else {
    bounceRing.material.opacity = 0;
  }

  // Centered over-the-shoulder camera + crisp transient punch/shake
  match.shakeIntensity *= Math.exp(-15 * realDt);
  if (match.shakeIntensity < 0.0005) match.shakeIntensity = 0;
  const shakeX = Math.sin(nowSec * 92) * match.shakeIntensity;
  const shakeY = Math.cos(nowSec * 117) * match.shakeIntensity * 0.7;
  const shakeZ = Math.sin(nowSec * 73) * match.shakeIntensity * 0.45;
  camera.position.set(
    BASE_CAM_POS.x + shakeX,
    BASE_CAM_POS.y + shakeY,
    BASE_CAM_POS.z + shakeZ
  );
  camera.lookAt(BASE_CAM_LOOK);

  // Update live telemetry HUD
  if (ball.inPlay) {
    const speedKmh = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z) * 3.6;
    const rpm = (Math.hypot(ball.omega.x, ball.omega.y, ball.omega.z) * 60) / (2 * Math.PI);
    match.lastDisplayedSpeedKmh = speedKmh;
    match.lastDisplayedRpm = rpm;
    if (speedKmh > match.topSpeedKmh) match.topSpeedKmh = speedKmh;
  } else if (match.phase === 'serve') {
    match.lastDisplayedSpeedKmh *= Math.exp(-8 * realDt);
    match.lastDisplayedRpm *= Math.exp(-8 * realDt);
  }
  dom.hudSpeed.textContent = String(Math.round(match.lastDisplayedSpeedKmh));
  dom.hudRpm.textContent = String(Math.round(match.lastDisplayedRpm));
}

// ============================================================
// FIXED-TIMESTEP SIMULATION LOOP (performance.now())
// ============================================================
let accumulator = 0;
let lastFrameMs = performance.now();

function handlePhysicsEvents(events) {
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];

    if (ev.type === 'table_bounce') {
      const spd = Math.hypot(ev.vel.x, ev.vel.y, ev.vel.z);
      sfx.tableBounce(spd);
      bounceRing.position.set(ev.pos.x, CONSTANTS.TABLE_Y + 0.002, ev.pos.z);
      match.bounceRingTimer = 0.24;
    } else if (ev.type === 'net_hit' || ev.type === 'net_tape') {
      sfx.netHit(ev.type === 'net_tape');
    } else if (ev.type === 'paddle_hit') {
      match.rally += 1;
      syncScoreHUD();
      trailRibbon.clear();
      if (ev.side === 'player') {
        player.swingPulse = 1.0;
        player.clicks = 0;
      } else {
        bot.swingPulse = 1.0;
        bot.clicks = 0;
      }

      sfx.paddleHit(ev.power.ratio, ev.power.isOverdrive);

      // Crisp hitstop + camera kick + mini white contact flash on high-power 7-8+ click hits
      if (ev.power.isOverdrive) {
        match.hitstopTimer = 0.032;
        match.shakeIntensity = Math.max(match.shakeIntensity, 0.042);
        impactEngine.triggerMiniContactFlash(ev.pos, match.rally * 37 + ball.shotId * 13);
      } else if (ev.power.clicks >= 5) {
        match.hitstopTimer = 0.018;
        match.shakeIntensity = Math.max(match.shakeIntensity, 0.022);
      }
    } else if (ev.type === 'point') {
      awardPoint(ev.winner, ev.reason, ev.pos);
    }
  }
}

function stepGame(nowMs) {
  const realDt = clamp((nowMs - lastFrameMs) / 1000, 0, CONSTANTS.MAX_ACCUM_DT);
  lastFrameMs = nowMs;
  const nowSec = nowMs / 1000;

  // Player & Bot controls stay alive and smooth
  updatePlayerPaddle(realDt);

  if (match.phase === 'serve') {
    updateBotAI(bot, ball, player.x, match.rally, realDt);
    if (match.started && match.server === 'bot') {
      match.botServeTimer -= realDt;
      if (match.botServeTimer <= 0) {
        launchServe('bot');
      }
    }
  } else if (match.phase === 'impact') {
    // Hitstop freeze during scoring impact frames, then transition cleanly
    match.pointCooldown -= realDt;
    if (match.pointCooldown <= 0) {
      if (!checkMatchOver()) {
        prepareServe();
      }
    }
  } else if (match.phase === 'rally') {
    // Check if incoming ball entered Player or Bot 0.50s strike approach zone
    checkPowerWindowTriggers();

    // Advance active 0.50s Power Charge Box in real-world time
    let timeScale = 1.0;
    if (powerWindow.active) {
      powerWindow.elapsed += realDt;

      if (powerWindow.side === 'bot') {
        const stepRes = stepBotPowerWindow(bot, realDt);
        if (stepRes.clickedThisFrame) {
          sfx.powerClick(bot.clicks);
          triggerBoxPop(dom.botPowerBox);
        }
      }

      // Dynamic slow-motion (<= 0.12x) keeping ball gliding dramatically in front of
      // the paddle for the entire 0.50s window, then snapping back to 1.0x on expiry
      const distToPlane =
        powerWindow.side === 'player'
          ? Math.max(0, player.z - ball.pos.z)
          : Math.max(0, ball.pos.z - bot.z);
      const speedZ = Math.max(0.5, Math.abs(ball.vel.z));
      const safeSimAdvance = Math.max(0.002, (distToPlane - 0.045) / speedZ);
      const remainReal = Math.max(0.016, powerWindow.duration - powerWindow.elapsed);
      timeScale = Math.min(CONSTANTS.POWER_SLOWMO_SCALE, safeSimAdvance / remainReal);

      if (powerWindow.elapsed >= powerWindow.duration) {
        if (powerWindow.side === 'player') {
          player.clicks = powerWindow.clicks;
        } else if (powerWindow.side === 'bot') {
          bot.clicks = bot.targetClicks;
          bot.powerActive = false;
        }
        powerWindow.active = false;
        powerWindow.side = null;
        timeScale = 1.0;
      }
      updatePowerBoxUI();
    }

    // Brief hitstop freeze on heavy smashes
    if (match.hitstopTimer > 0) {
      match.hitstopTimer = Math.max(0, match.hitstopTimer - realDt);
      timeScale = 0;
    }

    // Advance AI smoothly (even during slow-mo so bot positions cleanly to meet ball)
    const aiDt = powerWindow.active ? realDt * 0.45 : realDt;
    updateBotAI(bot, ball, player.x, match.rally, aiDt);
    if (powerWindow.active && powerWindow.side === 'bot') {
      bot.z = Math.min(bot.z, ball.pos.z - 0.04);
    }

    // Fixed 1/240s physics accumulator
    const simDt = Math.min(CONSTANTS.MAX_ACCUM_DT, realDt * timeScale);
    accumulator = Math.min(accumulator + simDt, CONSTANTS.MAX_ACCUM_DT);

    const paddles = {
      player: {
        active: !powerWindow.active || powerWindow.side !== 'player',
        x: player.x,
        y: player.y,
        z: player.z,
        vx: player.vx,
        spinInput: player.spinInput,
        clicks: player.clicks,
      },
      bot: {
        active: bot.shouldReturn && (!powerWindow.active || powerWindow.side !== 'bot'),
        x: bot.x,
        y: bot.y,
        z: bot.z,
        vx: bot.vx,
        spinInput: bot.spinInput,
        clicks: bot.clicks,
        targetXOverride: bot.targetXOverride,
      },
    };

    while (accumulator >= CONSTANTS.FIXED_DT && match.phase === 'rally') {
      const events = stepBallSubstep(ball, CONSTANTS.FIXED_DT, paddles);
      accumulator -= CONSTANTS.FIXED_DT;
      if (events.length > 0) {
        handlePhysicsEvents(events);
      }
    }
  } else {
    // Menu / Game Over idle framing: subtle centered stances
    updateBotAI(bot, ball, 0, 0, realDt);
  }

  syncVisuals(realDt, nowSec);
  renderer.render(scene, camera);
  impactEngine.updateAndDraw(realDt);
  requestAnimationFrame(stepGame);
}

// ============================================================
// RESIZE HANDLING & BOOT
// ============================================================
function handleResize() {
  const frame = document.getElementById('viewport-frame');
  const w = Math.max(1, frame.clientWidth);
  const h = Math.max(1, frame.clientHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  impactEngine.resize(w, h, dpr);
}

window.addEventListener('resize', handleResize);
handleResize();
syncScoreHUD();
syncDifficultyButtons(bot.difficultyId);

// Expose deterministic physics self-test & inspection handle for verification
window.__runPhysicsSelfTest = runPhysicsSelfTest;
window.__TOPSPIN__ = {
  THREE_REVISION: THREE.REVISION,
  CONSTANTS,
  ball,
  player,
  bot,
  match,
  powerWindow,
  startNewMatch,
  launchServe,
  awardPoint,
  triggerPlayerPowerClick,
  setDifficulty: (id) => {
    setBotDifficulty(bot, id);
    syncDifficultyButtons(bot.difficultyId);
  },
  auditMonotonePixels: () => {
    // Sample rendered WebGL + 2D impact frame pixels to confirm strictly monotone palette
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let maxChroma = 0;
    let coloredPixels = 0;
    let sampled = 0;
    let worstRgb = [0, 0, 0];
    // Sample stride 4 for speed across entire frame
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        const idx = (y * w + x) * 4;
        const r = buf[idx];
        const g = buf[idx + 1];
        const b = buf[idx + 2];
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        sampled++;
        if (chroma > maxChroma) {
          maxChroma = chroma;
          worstRgb = [r, g, b];
        }
        // Any chromatic tint > 24 out of 255 would indicate color leakage
        if (chroma > 24) coloredPixels++;
      }
    }
    return { sampled, maxChroma, coloredPixels, worstRgb };
  },
};

requestAnimationFrame(stepGame);

// Optional diagnostic readout when loaded with ?selftest=1 (never shown in normal play)
if (new URLSearchParams(window.location.search).get('selftest') === '1') {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const physicsReport = runPhysicsSelfTest();
      const pixelReport = window.__TOPSPIN__.auditMonotonePixels();
      const report = {
        window___THREE__: window.__THREE__,
        THREE_REVISION: THREE.REVISION,
        physicsPassed: physicsReport.passed,
        physicsChecks: physicsReport.checks,
        monotoneAudit: pixelReport,
      };
      const pre = document.createElement('pre');
      pre.id = 'selftest-report';
      pre.style.cssText =
        'position:fixed;inset:16px;z-index:999;background:#FFFFFF;color:#0B0B0C;' +
        'border:3px solid #0B0B0C;box-shadow:6px 6px 0 #0B0B0C;padding:18px;' +
        'font:700 13px/1.5 ui-monospace,Consolas,monospace;overflow:auto;white-space:pre-wrap;';
      pre.textContent = JSON.stringify(report, null, 2);
      document.body.appendChild(pre);
    });
  });
}
