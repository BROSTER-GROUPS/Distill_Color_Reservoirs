(function () {
  'use strict';

  /* ============================================================================
     1. GAME STATES, LEVEL DEFINITIONS & CONSTANTS
     ========================================================================== */
  const LOGICAL_WIDTH = 1280;
  const LOGICAL_HEIGHT = 720;
  const TRANSFER_PIPE_Y = 346;

  const GAME_STATES = {
    MENU: 'MENU',
    INTRO: 'INTRO',
    PLAYING: 'PLAYING',
    PAUSED: 'PAUSED',
    LEVEL_COMPLETE: 'LEVEL_COMPLETE',
    GAME_OVER: 'GAME_OVER',
    VICTORY: 'VICTORY',
  };

  const RESERVOIR_COLORS = {
    red: { r: 255, g: 59, b: 92, hex: '#ff3b5c', label: 'Red' },
    green: { r: 34, g: 229, b: 138, hex: '#22e58a', label: 'Green' },
    blue: { r: 45, g: 140, b: 255, hex: '#2d8cff', label: 'Blue' },
  };

  const MUDDY_COLOR = { r: 102, g: 84, b: 54 };

  /**
   * Computes the median of an odd-length array of numeric readings.
   */
  function computeMedian(readings) {
    const sorted = readings.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  /**
   * Deterministic discrete RGB mixture calculation:
   * Maps each channel's mL used against total target capacity into 0..255 RGB.
   */
  function computeMixtureRgb(used, totalCapacity) {
    if (totalCapacity <= 0) return { r: 0, g: 0, b: 0 };
    return {
      r: Math.min(255, Math.round((used.red / totalCapacity) * 255)),
      g: Math.min(255, Math.round((used.green / totalCapacity) * 255)),
      b: Math.min(255, Math.round((used.blue / totalCapacity) * 255)),
    };
  }

  const LEVELS = [
    {
      id: 1,
      code: '01',
      name: 'Primary Calibration',
      description:
        'Distill the median signal for Red, Green, and Blue from the noisy readings, then transfer the exact volumes to fill the Target Vessel.',
      reservoirCapacity: 100,
      initialReservoirs: {
        red: { volume: 100, purity: 100 },
        green: { volume: 100, purity: 100 },
        blue: { volume: 100, purity: 100 },
      },
      resourceBudget: 160,
      maxTransfers: 10,
      targetVolume: 100,
      clues: {
        red: [48, 53, 50],   // median = 50 mL
        green: [28, 33, 30], // median = 30 mL
        blue: [18, 23, 20],  // median = 20 mL
      },
      conduitDirty: false,
      contaminationThreshold: 100,
      blockerConfigs: [],
      obstacleSlot: {
        label: 'OBSTACLE BAY A-01',
        status: 'CLEAR (TUTORIAL)',
      },
    },
    {
      id: 2,
      code: '02',
      name: 'Harmonic Synthesis',
      description:
        'Filter 5-point noisy sensor spikes, manage tighter reservoirs and 6 transfer attempts, and time transfers between moving dirty blockers.',
      reservoirCapacity: 100,
      initialReservoirs: {
        red: { volume: 40, purity: 100 },
        green: { volume: 70, purity: 94 },
        blue: { volume: 50, purity: 100 },
      },
      resourceBudget: 110,
      maxTransfers: 6,
      targetVolume: 100,
      clues: {
        red: [14, 20, 68, 22, 18],   // sorted: 14,18,20,22,68 -> median = 20 mL
        green: [95, 48, 50, 12, 54], // sorted: 12,48,50,54,95 -> median = 50 mL
        blue: [27, 81, 30, 34, 11],  // sorted: 11,27,30,34,81 -> median = 30 mL
      },
      conduitDirty: false,
      contaminationThreshold: 80,
      blockerConfigs: [
        { x: 812, w: 34, h: 42, minY: 292, maxY: 368, speed: 1.7, phase: 0 },
        { x: 904, w: 34, h: 42, minY: 292, maxY: 368, speed: 1.7, phase: Math.PI },
      ],
      obstacleSlot: {
        label: 'OBSTACLE BAY B-02',
        status: 'ACTIVE BLOCKERS',
      },
    },
  ];

  function getLevelConfig(index) {
    const safeIndex = Math.max(0, Math.min(index, LEVELS.length - 1));
    return LEVELS[safeIndex];
  }

  /* ============================================================================
     2. GAME STATE & CORE MECHANICS
     ========================================================================== */
  function createInitialBubbles() {
    const list = [];
    for (let i = 0; i < 20; i++) {
      list.push({
        x: Math.random(),
        y: Math.random(),
        r: 2 + Math.random() * 3.2,
        speed: 0.14 + Math.random() * 0.22,
      });
    }
    return list;
  }

  function createBlockers(configs) {
    return (configs || []).map((b, idx) => {
      const mid = (b.minY + b.maxY) / 2;
      const amp = (b.maxY - b.minY) / 2;
      return {
        id: idx + 1,
        x: b.x,
        y: mid + Math.sin(b.phase) * amp,
        w: b.w,
        h: b.h,
        minY: b.minY,
        maxY: b.maxY,
        speed: b.speed,
        phase: b.phase,
        blocking: false,
      };
    });
  }

  function updateBlockerPositions(state) {
    state.blockers.forEach((b) => {
      const mid = (b.minY + b.maxY) / 2;
      const amp = (b.maxY - b.minY) / 2;
      b.y = mid + Math.sin(state.time * b.speed + b.phase) * amp;
      b.blocking = b.y <= TRANSFER_PIPE_Y + 10 && b.y + b.h >= TRANSFER_PIPE_Y - 10;
    });
  }

  function isTransferBlocked(state) {
    return state.blockers.some((b) => b.blocking);
  }

  function createLevelState(levelIndex, carriedScore) {
    const cfg = getLevelConfig(levelIndex);
    const hiddenTargetMix = {
      red: computeMedian(cfg.clues.red),
      green: computeMedian(cfg.clues.green),
      blue: computeMedian(cfg.clues.blue),
    };
    const hiddenTargetRgb = computeMixtureRgb(hiddenTargetMix, cfg.targetVolume);

    const state = {
      levelIndex,
      level: cfg,
      score: carriedScore || 0,
      remainingResource: cfg.resourceBudget,
      transfersRemaining: cfg.maxTransfers,
      maxTransfers: cfg.maxTransfers,
      selectedReservoir: 'red',
      doseAmount: 10,
      minDose: 10,
      maxDose: 50,
      doseStep: 10,

      reservoirs: {
        red: {
          id: 'red',
          color: RESERVOIR_COLORS.red.hex,
          volume: cfg.initialReservoirs.red.volume,
          capacity: cfg.reservoirCapacity,
          purity: cfg.initialReservoirs.red.purity,
          visualVolume: cfg.initialReservoirs.red.volume,
        },
        green: {
          id: 'green',
          color: RESERVOIR_COLORS.green.hex,
          volume: cfg.initialReservoirs.green.volume,
          capacity: cfg.reservoirCapacity,
          purity: cfg.initialReservoirs.green.purity,
          visualVolume: cfg.initialReservoirs.green.volume,
        },
        blue: {
          id: 'blue',
          color: RESERVOIR_COLORS.blue.hex,
          volume: cfg.initialReservoirs.blue.volume,
          capacity: cfg.reservoirCapacity,
          purity: cfg.initialReservoirs.blue.purity,
          visualVolume: cfg.initialReservoirs.blue.volume,
        },
      },

      distiller: {
        signals: { red: null, green: null, blue: null },
        pulseTimer: 0,
        lastDistilledChannel: null,
      },

      target: {
        volume: 0,
        capacity: cfg.targetVolume,
        visualVolume: 0,
        used: { red: 0, green: 0, blue: 0 },
        mix: { r: 0, g: 0, b: 0 },
        hiddenTargetMix,
        hiddenTargetRgb,
      },

      blockers: createBlockers(cfg.blockerConfigs),
      contamination: 0,
      contaminationThreshold: cfg.contaminationThreshold,
      conduitDirty: cfg.conduitDirty,
      invalidTransferStreak: 0,

      flowParticles: [],
      bubbles: createInitialBubbles(),
      time: 0,
      outcome: null, // 'win' | 'lose' | null
      loseReason: '',
    };

    updateBlockerPositions(state);
    return state;
  }

  function rgbToCss(rgb, alpha) {
    const a = alpha === undefined ? 1 : alpha;
    return `rgba(${rgb.r || 0}, ${rgb.g || 0}, ${rgb.b || 0}, ${a})`;
  }

  function applyMuddyContamination(rgb, contamination) {
    const t = Math.max(0, Math.min(1, contamination / 100)) * 0.85;
    return {
      r: Math.round(rgb.r + (MUDDY_COLOR.r - rgb.r) * t),
      g: Math.round(rgb.g + (MUDDY_COLOR.g - rgb.g) * t),
      b: Math.round(rgb.b + (MUDDY_COLOR.b - rgb.b) * t),
    };
  }

  function spawnFlow(state, kind, colorHex, sourceId) {
    for (let i = 0; i < 12; i++) {
      state.flowParticles.push({
        kind,
        sourceId,
        color: colorHex,
        progress: -i * 0.055,
        speed: 1.6,
        radius: 3.5 + Math.random() * 2,
      });
    }
  }

  function selectReservoir(state, reservoirId) {
    if (!state.reservoirs[reservoirId]) return false;
    state.selectedReservoir = reservoirId;
    return true;
  }

  function adjustDose(state, delta) {
    const next = Math.max(state.minDose, Math.min(state.maxDose, state.doseAmount + delta));
    const changed = next !== state.doseAmount;
    state.doseAmount = next;
    return changed;
  }

  function allChannelsDistilled(state) {
    const s = state.distiller.signals;
    return s.red !== null && s.green !== null && s.blue !== null;
  }

  function checkImpossibleState(state) {
    const remainingNeeded = state.target.capacity - state.target.volume;
    if (remainingNeeded <= 0) return null;

    if (state.transfersRemaining <= 0) {
      return 'No transfer attempts remaining before filling Target Vessel.';
    }
    if (state.remainingResource < remainingNeeded) {
      return 'Remaining resource budget is too low to complete Target Vessel.';
    }

    const channels = ['red', 'green', 'blue'];
    for (let i = 0; i < channels.length; i++) {
      const ch = channels[i];
      const neededForCh = state.target.hiddenTargetMix[ch] - state.target.used[ch];
      if (neededForCh > 0 && state.reservoirs[ch].volume < neededForCh) {
        return `${RESERVOIR_COLORS[ch].label} reservoir exhausted below required ${neededForCh} mL.`;
      }
    }
    return null;
  }

  /**
   * Distills the selected RGB channel by computing the median of its noisy readings.
   */
  function distillChannel(state, channelOverride) {
    if (state.outcome) {
      return { ok: false, kind: 'error', message: 'Experiment already finished.' };
    }

    const ch = channelOverride || state.selectedReservoir;
    const readings = state.level.clues[ch];
    if (!readings || readings.length < 3) {
      return { ok: false, kind: 'error', message: 'No sensor readings available for channel.' };
    }

    if (state.distiller.signals[ch] !== null) {
      return {
        ok: true,
        kind: 'info',
        message: `${RESERVOIR_COLORS[ch].label} already distilled (${state.distiller.signals[ch]} mL).`,
      };
    }

    const median = computeMedian(readings);
    state.distiller.signals[ch] = median;
    state.distiller.pulseTimer = 0.7;
    state.distiller.lastDistilledChannel = ch;
    state.score += 50;

    spawnFlow(state, 'distill', RESERVOIR_COLORS[ch].hex, ch);

    return {
      ok: true,
      kind: 'success',
      message: `Distilled ${RESERVOIR_COLORS[ch].label} median: ${median} mL`,
    };
  }

  function applyInvalidPenalty(state, basePenalty, reason) {
    state.invalidTransferStreak += 1;
    const streakBonus = state.invalidTransferStreak >= 2 ? 15 : 0;
    const totalAdd = basePenalty + streakBonus;
    state.contamination = Math.min(100, state.contamination + totalAdd);

    if (state.contamination >= state.contaminationThreshold) {
      state.outcome = 'lose';
      state.loseReason = `Contamination reached ${state.contamination}% (limit ${state.contaminationThreshold}%).`;
      return { ok: false, kind: 'error', message: state.loseReason };
    }

    const impossible = checkImpossibleState(state);
    if (impossible) {
      state.outcome = 'lose';
      state.loseReason = impossible;
      return { ok: false, kind: 'error', message: impossible };
    }

    const streakNote = streakBonus > 0 ? ` +${streakBonus}% repeat penalty` : '';
    return {
      ok: false,
      kind: 'error',
      message: `${reason} (+${basePenalty}%${streakNote})`,
    };
  }

  /**
   * Transfers the selected dose from the active reservoir to the Target Vessel.
   */
  function transferLiquid(state) {
    if (state.outcome) {
      return { ok: false, kind: 'error', message: 'Experiment already finished.' };
    }

    if (state.transfersRemaining <= 0) {
      state.outcome = 'lose';
      state.loseReason = 'No transfer attempts remaining!';
      return { ok: false, kind: 'error', message: state.loseReason };
    }

    const ch = state.selectedReservoir;
    const res = state.reservoirs[ch];
    const amount = state.doseAmount;

    if (amount <= 0) {
      return applyInvalidPenalty(state, 10, 'Invalid transfer dose');
    }
    if (res.volume < amount) {
      return applyInvalidPenalty(
        state,
        15,
        `Insufficient ${RESERVOIR_COLORS[ch].label} liquid (${res.volume} mL left)`
      );
    }
    if (state.remainingResource < amount) {
      return applyInvalidPenalty(
        state,
        15,
        `Insufficient resource budget (${state.remainingResource} mL left)`
      );
    }
    if (state.target.volume + amount > state.target.capacity) {
      return applyInvalidPenalty(
        state,
        15,
        `Overfill rejected: ${amount} mL exceeds Target Vessel`
      );
    }

    // Consume 1 transfer attempt
    state.transfersRemaining -= 1;

    // Moving dirty blocker check
    if (isTransferBlocked(state)) {
      spawnFlow(state, 'transfer', rgbToCss(MUDDY_COLOR), 'distiller');
      return applyInvalidPenalty(state, 35, 'Transfer hit moving dirty blocker!');
    }

    // Valid timing: reset invalid streak and apply liquid transfer
    state.invalidTransferStreak = 0;
    res.volume -= amount;
    state.remainingResource -= amount;
    state.target.used[ch] += amount;
    state.target.volume += amount;
    state.target.mix = computeMixtureRgb(state.target.used, state.target.capacity);

    let contaminationAdded = 0;
    const reasons = [];

    if (state.distiller.signals[ch] === null) {
      contaminationAdded += 25;
      reasons.push('unverified channel (+25%)');
    } else if (state.target.used[ch] > state.distiller.signals[ch]) {
      contaminationAdded += 30;
      reasons.push(`${RESERVOIR_COLORS[ch].label} over-saturation (+30%)`);
    }

    if (res.purity < 100) {
      const impurityPenalty = Math.round((100 - res.purity) * 0.5);
      contaminationAdded += impurityPenalty;
      reasons.push(`impure source (+${impurityPenalty}%)`);
    }

    if (state.conduitDirty) {
      contaminationAdded += 25;
      reasons.push('dirty conduit (+25%)');
    }

    if (contaminationAdded > 0) {
      state.contamination = Math.min(100, state.contamination + contaminationAdded);
    }

    const particleColor =
      state.contamination >= 40
        ? rgbToCss(applyMuddyContamination(RESERVOIR_COLORS[ch], state.contamination))
        : RESERVOIR_COLORS[ch].hex;
    spawnFlow(state, 'transfer', particleColor, 'distiller');

    if (state.contamination >= state.contaminationThreshold) {
      state.outcome = 'lose';
      state.loseReason = `Contamination reached ${state.contamination}% (limit ${state.contaminationThreshold}%).`;
      return { ok: false, kind: 'error', message: state.loseReason };
    }

    // Check completion when Target Vessel is full
    if (state.target.volume >= state.target.capacity) {
      const exactMatch =
        allChannelsDistilled(state) &&
        state.target.used.red === state.target.hiddenTargetMix.red &&
        state.target.used.green === state.target.hiddenTargetMix.green &&
        state.target.used.blue === state.target.hiddenTargetMix.blue;

      if (exactMatch) {
        state.score +=
          300 + state.remainingResource * 3 + state.transfersRemaining * 40 - state.contamination * 2;
        state.outcome = 'win';
        return { ok: true, kind: 'success', message: 'Exact mixture achieved! Level complete.' };
      }

      state.outcome = 'lose';
      state.loseReason = allChannelsDistilled(state)
        ? 'Target filled with incorrect RGB proportions.'
        : 'Target filled before all RGB signals were distilled.';
      return { ok: false, kind: 'error', message: state.loseReason };
    }

    // Check if puzzle became impossible to solve
    const impossible = checkImpossibleState(state);
    if (impossible) {
      state.outcome = 'lose';
      state.loseReason = impossible;
      return { ok: false, kind: 'error', message: impossible };
    }

    if (contaminationAdded > 0) {
      return {
        ok: true,
        kind: 'error',
        message: `Transferred ${amount} mL — Contamination: ${reasons.join(', ')}.`,
      };
    }

    state.score += amount * 5;
    return {
      ok: true,
      kind: 'success',
      message: `Transferred ${amount} mL of ${RESERVOIR_COLORS[ch].label} cleanly.`,
    };
  }

  function updateMechanics(state, dt) {
    state.time += dt;
    const lerp = Math.min(1, dt * 8);

    ['red', 'green', 'blue'].forEach((id) => {
      const r = state.reservoirs[id];
      r.visualVolume += (r.volume - r.visualVolume) * lerp;
    });
    state.target.visualVolume += (state.target.volume - state.target.visualVolume) * lerp;

    if (state.distiller.pulseTimer > 0) {
      state.distiller.pulseTimer = Math.max(0, state.distiller.pulseTimer - dt);
    }

    updateBlockerPositions(state);

    for (let i = state.flowParticles.length - 1; i >= 0; i--) {
      const p = state.flowParticles[i];
      p.progress += p.speed * dt;
      if (p.progress > 1.05) {
        state.flowParticles.splice(i, 1);
      }
    }

    for (let i = 0; i < state.bubbles.length; i++) {
      const b = state.bubbles[i];
      b.y -= b.speed * dt;
      if (b.y < 0) {
        b.y = 1;
        b.x = Math.random();
      }
    }
  }

  /* ============================================================================
     3. CANVAS RENDERER (FUTURISTIC LAB ENVIRONMENT)
     ========================================================================== */
  const LAYOUT = {
    reservoirs: [
      { id: 'red', x: 74, y: 148, w: 96, h: 360 },
      { id: 'green', x: 196, y: 148, w: 96, h: 360 },
      { id: 'blue', x: 318, y: 148, w: 96, h: 360 },
    ],
    distiller: { id: 'distiller', x: 520, y: 174, w: 220, h: 334 },
    transferZone: { x: 760, y: 274, w: 224, h: 164 },
    target: { id: 'target', x: 1018, y: 174, w: 182, h: 334 },
  };

  function getHitBoxes() {
    return [
      ...LAYOUT.reservoirs.map((r) => ({ id: r.id, x: r.x, y: r.y, w: r.w, h: r.h })),
      {
        id: 'distiller',
        x: LAYOUT.distiller.x,
        y: LAYOUT.distiller.y,
        w: LAYOUT.distiller.w,
        h: LAYOUT.distiller.h,
      },
      {
        id: 'target',
        x: LAYOUT.target.x,
        y: LAYOUT.target.y,
        w: LAYOUT.target.w,
        h: LAYOUT.target.h,
      },
    ];
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function drawBackground(ctx, time) {
    const grad = ctx.createLinearGradient(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    grad.addColorStop(0, '#071128');
    grad.addColorStop(0.55, '#091632');
    grad.addColorStop(1, '#050b1a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    const cyanGlow = ctx.createRadialGradient(630, 330, 20, 630, 330, 380);
    cyanGlow.addColorStop(0, 'rgba(56, 232, 255, 0.11)');
    cyanGlow.addColorStop(1, 'rgba(56, 232, 255, 0)');
    ctx.fillStyle = cyanGlow;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    const violetGlow = ctx.createRadialGradient(1100, 320, 20, 1100, 320, 310);
    violetGlow.addColorStop(0, 'rgba(155, 109, 255, 0.12)');
    violetGlow.addColorStop(1, 'rgba(155, 109, 255, 0)');
    ctx.fillStyle = violetGlow;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    ctx.strokeStyle = 'rgba(84, 178, 255, 0.06)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= LOGICAL_WIDTH; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, LOGICAL_HEIGHT);
      ctx.stroke();
    }
    for (let y = 0; y <= LOGICAL_HEIGHT; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(LOGICAL_WIDTH, y);
      ctx.stroke();
    }

    roundRectPath(ctx, 44, 528, LOGICAL_WIDTH - 88, 134, 18);
    ctx.fillStyle = 'rgba(10, 20, 44, 0.85)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 232, 255, 0.18)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.font = '600 12px "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = 'rgba(138, 162, 200, 0.85)';
    ctx.textAlign = 'center';
    ctx.fillText('PRIMARY RESERVOIRS', 244, 116);
    ctx.fillText('SIGNAL DISTILLATION CORE', 630, 116);
    ctx.fillText('TRANSFER CONDUIT', 872, 254);
    ctx.fillText('TARGET VESSEL', 1109, 116);

    const scanX = ((time * 90) % (LOGICAL_WIDTH - 120)) + 60;
    const scanGrad = ctx.createLinearGradient(scanX - 60, 0, scanX + 60, 0);
    scanGrad.addColorStop(0, 'rgba(56, 232, 255, 0)');
    scanGrad.addColorStop(0.5, 'rgba(56, 232, 255, 0.22)');
    scanGrad.addColorStop(1, 'rgba(56, 232, 255, 0)');
    ctx.fillStyle = scanGrad;
    ctx.fillRect(48, 528, LOGICAL_WIDTH - 96, 2);

    // Subtle corner telemetry brackets
    ctx.strokeStyle = 'rgba(56, 232, 255, 0.26)';
    ctx.lineWidth = 2;
    const bLen = 18;
    [
      [18, 18, 1, 1],
      [LOGICAL_WIDTH - 18, 18, -1, 1],
      [18, LOGICAL_HEIGHT - 18, 1, -1],
      [LOGICAL_WIDTH - 18, LOGICAL_HEIGHT - 18, -1, -1],
    ].forEach(([cx, cy, dx, dy]) => {
      ctx.beginPath();
      ctx.moveTo(cx + dx * bLen, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * bLen);
      ctx.stroke();
    });
  }

  function getReservoirPipePoints(resBox) {
    const startX = resBox.x + resBox.w / 2;
    const startY = resBox.y + resBox.h;
    const busY = 582;
    const endX = LAYOUT.distiller.x + LAYOUT.distiller.w / 2;
    const endY = LAYOUT.distiller.y + LAYOUT.distiller.h;
    return [
      { x: startX, y: startY },
      { x: startX, y: busY },
      { x: endX, y: busY },
      { x: endX, y: endY },
    ];
  }

  function getTransferPipePoints() {
    return [
      { x: LAYOUT.distiller.x + LAYOUT.distiller.w, y: TRANSFER_PIPE_Y },
      { x: LAYOUT.target.x, y: TRANSFER_PIPE_Y },
    ];
  }

  function drawPipePath(ctx, points, strokeColor, width) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.strokeStyle = 'rgba(7, 15, 34, 0.95)';
    ctx.lineWidth = width + 6;
    ctx.stroke();

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.restore();
  }

  function pointAlongPolyline(points, t) {
    const clamped = Math.max(0, Math.min(1, t));
    let total = 0;
    const segs = [];
    for (let i = 0; i < points.length - 1; i++) {
      const dx = points[i + 1].x - points[i].x;
      const dy = points[i + 1].y - points[i].y;
      const len = Math.hypot(dx, dy);
      segs.push({ p0: points[i], p1: points[i + 1], len });
      total += len;
    }
    let targetDist = clamped * total;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (targetDist <= s.len || i === segs.length - 1) {
        const localT = s.len === 0 ? 0 : targetDist / s.len;
        return {
          x: s.p0.x + (s.p1.x - s.p0.x) * localT,
          y: s.p0.y + (s.p1.y - s.p0.y) * localT,
        };
      }
      targetDist -= s.len;
    }
    return points[points.length - 1];
  }

  function drawPipeworkAndTransferZone(ctx, state) {
    LAYOUT.reservoirs.forEach((r) => {
      const pts = getReservoirPipePoints(r);
      const isSelected = state.selectedReservoir === r.id;
      const color = isSelected ? RESERVOIR_COLORS[r.id].hex : 'rgba(66, 132, 198, 0.4)';
      drawPipePath(ctx, pts, color, isSelected ? 7 : 5);
    });

    const blocked = isTransferBlocked(state);
    const tPts = getTransferPipePoints();
    const conduitColor = blocked
      ? 'rgba(255, 59, 92, 0.8)'
      : state.conduitDirty
      ? 'rgba(140, 108, 64, 0.8)'
      : 'rgba(155, 109, 255, 0.55)';
    drawPipePath(ctx, tPts, conduitColor, 9);

    const tz = LAYOUT.transferZone;
    roundRectPath(ctx, tz.x, tz.y, tz.w, tz.h, 14);
    ctx.fillStyle = 'rgba(11, 22, 48, 0.72)';
    ctx.fill();
    ctx.save();
    ctx.setLineDash([7, 6]);
    ctx.strokeStyle = blocked ? 'rgba(255, 59, 92, 0.7)' : 'rgba(56, 232, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.font = '700 11px "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = '#38e8ff';
    ctx.fillText(state.level.obstacleSlot.label, tz.x + tz.w / 2, tz.y + 22);

    // Draw moving dirty blockers (Level 2)
    if (state.blockers.length > 0) {
      state.blockers.forEach((b) => {
        // Vertical rail track
        ctx.strokeStyle = 'rgba(255, 184, 77, 0.22)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(b.x + b.w / 2, b.minY);
        ctx.lineTo(b.x + b.w / 2, b.maxY + b.h);
        ctx.stroke();

        // Blocker body + visible collision box
        ctx.save();
        roundRectPath(ctx, b.x, b.y, b.w, b.h, 7);
        ctx.fillStyle = b.blocking ? 'rgba(165, 56, 44, 0.94)' : 'rgba(110, 82, 46, 0.92)';
        ctx.fill();
        ctx.strokeStyle = b.blocking ? '#ff3b5c' : '#ffb84d';
        ctx.lineWidth = b.blocking ? 2.5 : 1.5;
        ctx.stroke();

        // Hazard stripes
        ctx.strokeStyle = 'rgba(255, 200, 90, 0.45)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(b.x + 6, b.y + 10);
        ctx.lineTo(b.x + b.w - 6, b.y + 18);
        ctx.moveTo(b.x + 6, b.y + 24);
        ctx.lineTo(b.x + b.w - 6, b.y + 32);
        ctx.stroke();
        ctx.restore();
      });

      ctx.font = '700 11px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = blocked ? '#ff3b5c' : '#22e58a';
      ctx.fillText(
        blocked ? 'CONDUIT BLOCKED — WAIT' : 'CONDUIT CLEAR — TRANSFER NOW',
        tz.x + tz.w / 2,
        tz.y + tz.h - 12
      );
    } else {
      ctx.font = '600 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = 'rgba(155, 109, 255, 0.9)';
      ctx.fillText(state.level.obstacleSlot.status, tz.x + tz.w / 2, tz.y + tz.h - 14);
    }

    // Flow particles
    state.flowParticles.forEach((p) => {
      if (p.progress < 0 || p.progress > 1) return;
      let pts;
      if (p.kind === 'distill') {
        const resBox = LAYOUT.reservoirs.find((b) => b.id === p.sourceId);
        pts = getReservoirPipePoints(resBox);
      } else {
        pts = tPts;
      }
      const pos = pointAlongPolyline(pts, p.progress);
      ctx.save();
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, p.radius, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 12;
      ctx.fill();
      ctx.restore();
    });
  }

  function drawGlassVessel(ctx, opts) {
    const {
      x,
      y,
      w,
      h,
      fillRatio,
      liquidColor,
      bubbles,
      time,
      selected,
      hovered,
      label,
      readout,
      subReadout,
    } = opts;

    ctx.save();
    if (selected || hovered) {
      ctx.shadowColor = selected ? liquidColor : 'rgba(56, 232, 255, 0.5)';
      ctx.shadowBlur = selected ? 26 : 16;
    }
    roundRectPath(ctx, x, y, w, h, 18);
    ctx.fillStyle = 'rgba(9, 19, 42, 0.76)';
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRectPath(ctx, x + 5, y + 5, w - 10, h - 10, 14);
    ctx.clip();

    const innerH = h - 10;
    const clampedRatio = Math.max(0, Math.min(1, fillRatio));
    const liquidH = innerH * clampedRatio;
    const topY = y + h - 5 - liquidH;

    if (liquidH > 1) {
      ctx.beginPath();
      ctx.moveTo(x + 5, y + h - 5);
      ctx.lineTo(x + 5, topY);
      const segments = 14;
      for (let i = 0; i <= segments; i++) {
        const px = x + 5 + ((w - 10) * i) / segments;
        const wave =
          Math.sin(time * 3.2 + i * 0.75) * 2.6 + Math.cos(time * 2.1 - i * 0.5) * 1.1;
        ctx.lineTo(px, topY + wave);
      }
      ctx.lineTo(x + w - 5, y + h - 5);
      ctx.closePath();

      const liqGrad = ctx.createLinearGradient(0, topY, 0, y + h);
      liqGrad.addColorStop(0, liquidColor);
      liqGrad.addColorStop(1, 'rgba(8, 16, 38, 0.92)');
      ctx.fillStyle = liqGrad;
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.fillRect(x + 6, topY - 1, w - 12, 3);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
      for (let i = 0; i < bubbles.length; i++) {
        const b = bubbles[i];
        const bx = x + 12 + b.x * (w - 24);
        const by = topY + 8 + b.y * Math.max(10, liquidH - 12);
        if (by < y + h - 8 && by > topY + 4) {
          ctx.beginPath();
          ctx.arc(bx, by, b.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    const streak = ctx.createLinearGradient(x, y, x + 28, y);
    streak.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
    streak.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = streak;
    ctx.fillRect(x + 8, y + 10, 22, h - 20);
    ctx.restore();

    ctx.strokeStyle = 'rgba(200, 230, 255, 0.26)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const ty = y + (h * i) / 5;
      ctx.beginPath();
      ctx.moveTo(x + w - 18, ty);
      ctx.lineTo(x + w - 8, ty);
      ctx.stroke();
    }

    roundRectPath(ctx, x, y, w, h, 18);
    ctx.strokeStyle = selected
      ? liquidColor
      : hovered
      ? 'rgba(56, 232, 255, 0.8)'
      : 'rgba(120, 200, 255, 0.34)';
    ctx.lineWidth = selected ? 3 : 2;
    ctx.stroke();

    roundRectPath(ctx, x + 12, y - 10, w - 24, 14, 6);
    ctx.fillStyle = '#182b56';
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 232, 255, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.font = '700 13px Inter, "Segoe UI", sans-serif';
    ctx.fillStyle = '#eaf4ff';
    ctx.fillText(label, x + w / 2, y + h + 42);

    ctx.font = '600 12px "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = 'rgba(138, 162, 200, 0.95)';
    ctx.fillText(readout, x + w / 2, y + h + 61);

    if (subReadout) {
      ctx.font = '600 11px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = 'rgba(56, 232, 255, 0.82)';
      ctx.fillText(subReadout, x + w / 2, y + h + 78);
    }
  }

  function drawDistillationCore(ctx, state, hoverZone) {
    const dBox = LAYOUT.distiller;
    const signals = state.distiller.signals;
    const isPulsing = state.distiller.pulseTimer > 0;
    const hovered = hoverZone === 'distiller';

    ctx.save();
    if (isPulsing || hovered) {
      ctx.shadowColor = isPulsing ? '#38e8ff' : 'rgba(56, 232, 255, 0.45)';
      ctx.shadowBlur = isPulsing ? 26 : 14;
    }
    roundRectPath(ctx, dBox.x - 14, dBox.y - 14, dBox.w + 28, dBox.h + 28, 22);
    ctx.fillStyle = 'rgba(11, 22, 48, 0.88)';
    ctx.fill();
    ctx.strokeStyle = isPulsing ? '#38e8ff' : 'rgba(155, 109, 255, 0.45)';
    ctx.lineWidth = isPulsing ? 2.5 : 2;
    ctx.stroke();
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.font = '700 12px "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = '#38e8ff';
    ctx.fillText('MEDIAN DISTILLER', dBox.x + dBox.w / 2, dBox.y + 18);

    const channels = ['red', 'green', 'blue'];
    channels.forEach((ch, idx) => {
      const cy = dBox.y + 38 + idx * 82;
      const cx = dBox.x + 12;
      const cw = dBox.w - 24;
      const chH = 68;
      const sig = signals[ch];
      const readings = state.level.clues[ch];
      const isSelected = state.selectedReservoir === ch;

      roundRectPath(ctx, cx, cy, cw, chH, 12);
      ctx.fillStyle = 'rgba(6, 13, 30, 0.9)';
      ctx.fill();
      ctx.strokeStyle =
        sig !== null
          ? 'rgba(34, 229, 138, 0.6)'
          : isSelected
          ? RESERVOIR_COLORS[ch].hex
          : 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = isSelected || sig !== null ? 2 : 1;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.font = '700 12px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = RESERVOIR_COLORS[ch].hex;
      ctx.fillText(RESERVOIR_COLORS[ch].label.toUpperCase(), cx + 12, cy + 22);

      ctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = 'rgba(138, 162, 200, 0.9)';
      ctx.fillText(`[${readings.join(',')}]`, cx + 12, cy + 48);

      ctx.textAlign = 'right';
      ctx.font = '700 14px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = sig !== null ? '#22e58a' : '#8aa2c8';
      ctx.fillText(sig !== null ? `${sig} mL` : '???', cx + cw - 12, cy + 25);
    });

    ctx.textAlign = 'center';
    ctx.font = '700 13px Inter, "Segoe UI", sans-serif';
    ctx.fillStyle = '#eaf4ff';
    ctx.fillText('DISTILLATION CORE', dBox.x + dBox.w / 2, dBox.y + dBox.h + 42);

    const distilledCount = channels.filter((c) => signals[c] !== null).length;
    ctx.font = '600 12px "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = distilledCount === 3 ? '#22e58a' : 'rgba(138, 162, 200, 0.95)';
    ctx.fillText(`${distilledCount} / 3 CHANNELS LOCKED`, dBox.x + dBox.w / 2, dBox.y + dBox.h + 61);
  }

  function renderGameCanvas(ctx, state, hoverZone) {
    ctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    drawBackground(ctx, state.time);
    drawPipeworkAndTransferZone(ctx, state);

    LAYOUT.reservoirs.forEach((box) => {
      const rState = state.reservoirs[box.id];
      const meta = RESERVOIR_COLORS[box.id];
      drawGlassVessel(ctx, {
        x: box.x,
        y: box.y,
        w: box.w,
        h: box.h,
        fillRatio: rState.visualVolume / rState.capacity,
        liquidColor: meta.hex,
        bubbles: state.bubbles,
        time: state.time,
        selected: state.selectedReservoir === box.id,
        hovered: hoverZone === box.id,
        label: meta.label.toUpperCase(),
        readout: `${Math.round(rState.volume)} / ${rState.capacity} mL`,
        subReadout: `Purity ${rState.purity}%`,
      });
    });

    drawDistillationCore(ctx, state, hoverZone);

    const tBox = LAYOUT.target;
    const tState = state.target;
    const displayRgb =
      tState.volume > 0
        ? applyMuddyContamination(tState.mix, state.contamination)
        : { r: 155, g: 109, b: 255 };
    const targetFillCss = rgbToCss(displayRgb, 0.95);

    drawGlassVessel(ctx, {
      x: tBox.x,
      y: tBox.y,
      w: tBox.w,
      h: tBox.h,
      fillRatio: tState.visualVolume / tState.capacity,
      liquidColor: targetFillCss,
      bubbles: state.bubbles,
      time: state.time,
      selected: false,
      hovered: hoverZone === 'target',
      label: 'TARGET VESSEL',
      readout: `${Math.round(tState.volume)} / ${tState.capacity} mL`,
      subReadout: `Used R:${tState.used.red} G:${tState.used.green} B:${tState.used.blue}`,
    });

    const revealed = allChannelsDistilled(state);
    roundRectPath(ctx, tBox.x + 8, tBox.y - 44, tBox.w - 16, 28, 9);
    ctx.fillStyle = 'rgba(9, 18, 40, 0.92)';
    ctx.fill();
    ctx.strokeStyle = revealed ? 'rgba(34, 229, 138, 0.55)' : 'rgba(56, 232, 255, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    if (revealed) {
      ctx.fillStyle = rgbToCss(tState.hiddenTargetRgb, 1);
      roundRectPath(ctx, tBox.x + 15, tBox.y - 38, 16, 16, 4);
      ctx.fill();
      ctx.textAlign = 'left';
      ctx.font = '600 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = '#eaf4ff';
      ctx.fillText(
        `GOAL ${tState.hiddenTargetMix.red}/${tState.hiddenTargetMix.green}/${tState.hiddenTargetMix.blue}`,
        tBox.x + 37,
        tBox.y - 26
      );
    } else {
      ctx.textAlign = 'center';
      ctx.font = '600 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = '#38e8ff';
      ctx.fillText('TARGET: ENCRYPTED', tBox.x + tBox.w / 2, tBox.y - 26);
    }
  }

  /* ============================================================================
     4. LIGHTWEIGHT WEB AUDIO SOUND EFFECTS
     ========================================================================== */
  function createSoundEngine() {
    let enabled = true;
    let audioCtx = null;

    function getCtx() {
      if (!enabled || typeof window === 'undefined') return null;
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx) {
        audioCtx = new Ctx();
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    }

    function playTone(freqStart, freqEnd, duration, type, gainVal) {
      const ctx = getCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freqStart, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
      gain.gain.setValueAtTime(gainVal || 0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration);
    }

    return {
      isEnabled: () => enabled,
      toggle() {
        enabled = !enabled;
        return enabled;
      },
      playSelect() {
        playTone(520, 660, 0.06, 'sine', 0.045);
      },
      playDistill() {
        playTone(420, 840, 0.16, 'triangle', 0.06);
      },
      playTransfer() {
        playTone(300, 480, 0.13, 'sine', 0.055);
      },
      playWarning() {
        playTone(210, 145, 0.18, 'sawtooth', 0.05);
      },
      playWin() {
        playTone(523.25, 659.25, 0.14, 'triangle', 0.06);
        setTimeout(() => playTone(783.99, 1046.5, 0.22, 'triangle', 0.06), 110);
      },
    };
  }

  /* ============================================================================
     5. INPUT CONTROLLER (MOUSE + KEYBOARD)
     ========================================================================== */
  function createInputController(canvas, callbacks) {
    let hoverZone = null;

    function toLogicalPoint(event) {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width || LOGICAL_WIDTH;
      const h = rect.height || LOGICAL_HEIGHT;
      return {
        x: ((event.clientX - rect.left) * LOGICAL_WIDTH) / w,
        y: ((event.clientY - rect.top) * LOGICAL_HEIGHT) / h,
      };
    }

    function hitTest(pt, boxes) {
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h) {
          return b.id;
        }
      }
      return null;
    }

    function onMouseMove(event) {
      const pt = toLogicalPoint(event);
      hoverZone = hitTest(pt, getHitBoxes());
      canvas.style.cursor = hoverZone ? 'pointer' : 'default';
    }

    function onClick(event) {
      const pt = toLogicalPoint(event);
      const hitId = hitTest(pt, getHitBoxes());
      if (hitId && callbacks.onCanvasZoneClick) {
        callbacks.onCanvasZoneClick(hitId);
      }
    }

    function onKeyDown(event) {
      if (event.repeat) return;
      const key = event.key.toLowerCase();

      if (key === 'm') {
        event.preventDefault();
        callbacks.onToggleSound();
        return;
      }

      if (key === 'p' || key === 'escape') {
        event.preventDefault();
        callbacks.onTogglePause();
        return;
      }

      if (!callbacks.isPlaying()) return;

      if (key === '1') {
        callbacks.onSelectReservoir('red');
      } else if (key === '2') {
        callbacks.onSelectReservoir('green');
      } else if (key === '3') {
        callbacks.onSelectReservoir('blue');
      } else if (key === 'arrowleft' || key === '-' || key === '_') {
        event.preventDefault();
        callbacks.onAdjustDose(-10);
      } else if (key === 'arrowright' || key === '=' || key === '+') {
        event.preventDefault();
        callbacks.onAdjustDose(10);
      } else if (key === 'd' || key === ' ') {
        event.preventDefault();
        callbacks.onDistill();
      } else if (key === 't' || key === 'enter') {
        event.preventDefault();
        callbacks.onTransfer();
      } else if (key === 'r') {
        event.preventDefault();
        callbacks.onRestart();
      }
    }

    canvas.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('click', onClick);
    window.addEventListener('keydown', onKeyDown);

    return {
      getHoverZone: () => hoverZone,
      destroy() {
        canvas.removeEventListener('mousemove', onMouseMove);
        canvas.removeEventListener('click', onClick);
        window.removeEventListener('keydown', onKeyDown);
      },
    };
  }

  /* ============================================================================
     5. UI & OVERLAY MANAGER
     ========================================================================== */
  function createUI(handlers) {
    const els = {
      hudLevel: document.getElementById('hud-level'),
      hudScore: document.getElementById('hud-score'),
      hudTransfers: document.getElementById('hud-transfers'),
      hudTransfersPill: document.getElementById('hud-transfers').closest('.hud-pill'),
      hudResources: document.getElementById('hud-resources'),
      hudResourcesPill: document.getElementById('hud-resources').closest('.hud-pill'),
      hudResourcesBar: document.getElementById('hud-resources-bar'),
      hudContamination: document.getElementById('hud-contamination'),
      hudContaminationPill: document.getElementById('hud-contamination').closest('.hud-pill'),
      hudContaminationBar: document.getElementById('hud-contamination-bar'),
      soundIcon: document.getElementById('sound-icon'),
      soundLabel: document.getElementById('sound-label'),
      qtyValue: document.getElementById('qty-value'),
      toast: document.getElementById('status-toast'),

      backdrop: document.getElementById('overlay-backdrop'),
      overlays: {
        [GAME_STATES.MENU]: document.getElementById('overlay-menu'),
        [GAME_STATES.INTRO]: document.getElementById('overlay-intro'),
        [GAME_STATES.PAUSED]: document.getElementById('overlay-pause'),
        [GAME_STATES.LEVEL_COMPLETE]: document.getElementById('overlay-level-complete'),
        [GAME_STATES.VICTORY]: document.getElementById('overlay-victory'),
        [GAME_STATES.GAME_OVER]: document.getElementById('overlay-game-over'),
      },

      introEyebrow: document.getElementById('intro-eyebrow'),
      introTitle: document.getElementById('intro-title'),
      introDesc: document.getElementById('intro-desc'),
      introSwatch: document.getElementById('intro-swatch'),
      introTargetInfo: document.getElementById('intro-target-info'),

      lcDesc: document.getElementById('lc-desc'),
      lcScore: document.getElementById('lc-score'),
      lcContamination: document.getElementById('lc-contamination'),

      vicScore: document.getElementById('vic-score'),
      vicContamination: document.getElementById('vic-contamination'),

      loseTitle: document.getElementById('lose-title'),
      loseDesc: document.getElementById('lose-desc'),

      resButtons: document.querySelectorAll('.res-btn'),
      clueRows: document.querySelectorAll('.clue-row'),
      btnDistill: document.getElementById('btn-distill'),
      btnTransfer: document.getElementById('btn-transfer'),
    };

    let toastTimer = null;

    function showToast(text, kind) {
      els.toast.textContent = text;
      els.toast.classList.remove('error', 'success');
      if (kind === 'error' || kind === 'success') {
        els.toast.classList.add(kind);
      }
      els.toast.classList.add('visible');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        els.toast.classList.remove('visible');
      }, 2400);
    }

    function showOverlay(gameState) {
      Object.keys(els.overlays).forEach((k) => {
        els.overlays[k].classList.toggle('hidden', k !== gameState);
      });
      els.backdrop.classList.toggle('hidden', gameState === GAME_STATES.PLAYING);
    }

    function updateHUD(state) {
      els.hudLevel.textContent = `${state.level.code} / 0${LEVELS.length}`;
      els.hudScore.textContent = String(Math.max(0, state.score)).padStart(4, '0');
      els.hudTransfers.textContent = `${state.transfersRemaining} / ${state.maxTransfers}`;
      els.hudResources.textContent = `${state.remainingResource} mL`;
      const resPct = Math.max(
        0,
        Math.min(100, (state.remainingResource / state.level.resourceBudget) * 100)
      );
      els.hudResourcesBar.style.width = `${resPct}%`;

      els.hudContamination.textContent = `${state.contamination}% / ${state.contaminationThreshold}%`;
      const contPct = Math.max(
        0,
        Math.min(100, (state.contamination / state.contaminationThreshold) * 100)
      );
      els.hudContaminationBar.style.width = `${contPct}%`;

      els.hudTransfersPill.classList.toggle('warning', state.transfersRemaining <= 2);
      els.hudResourcesPill.classList.toggle('warning', state.remainingResource <= 30);
      els.hudContaminationPill.classList.toggle(
        'warning',
        state.contamination >= Math.floor(state.contaminationThreshold * 0.5)
      );

      els.qtyValue.textContent = String(state.doseAmount);
      els.resButtons.forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.reservoir === state.selectedReservoir);
      });

      ['red', 'green', 'blue'].forEach((ch) => {
        const readingsEl = document.getElementById(`clue-readings-${ch}`);
        const signalEl = document.getElementById(`clue-signal-${ch}`);
        const rowEl = document.querySelector(`.clue-row[data-channel="${ch}"]`);
        const sig = state.distiller.signals[ch];
        readingsEl.textContent = `[${state.level.clues[ch].join(', ')}]`;
        signalEl.textContent = sig !== null ? `${sig} mL` : '?';
        rowEl.classList.toggle('selected', state.selectedReservoir === ch);
        rowEl.classList.toggle('distilled', sig !== null);
      });

      els.btnDistill.disabled = Boolean(state.outcome);
      els.btnTransfer.disabled = Boolean(state.outcome);
    }

    function populateIntro(levelCfg) {
      els.introEyebrow.textContent = `LEVEL ${levelCfg.code}`;
      els.introTitle.textContent = levelCfg.name;
      els.introDesc.textContent = levelCfg.description;
      els.introSwatch.textContent = '?';
      els.introTargetInfo.textContent = `ENCRYPTED • ${levelCfg.targetVolume} mL • ${levelCfg.maxTransfers} Transfers`;
    }

    function populateLevelComplete(state) {
      els.lcDesc.textContent = `Level ${state.level.code} (${state.level.name}) calibrated accurately.`;
      els.lcScore.textContent = String(Math.max(0, state.score));
      els.lcContamination.textContent = `${state.contamination}%`;
    }

    function populateVictory(state) {
      els.vicScore.textContent = String(Math.max(0, state.score));
      els.vicContamination.textContent = `${state.contamination}%`;
    }

    function populateGameOver(state) {
      els.loseTitle.textContent =
        state.contamination >= state.contaminationThreshold
          ? 'Contamination Limit Exceeded'
          : 'Calibration Failed';
      els.loseDesc.textContent = state.loseReason || 'Experiment failed before target calibration.';
    }

    els.resButtons.forEach((btn) => {
      btn.addEventListener('click', () => handlers.onSelectReservoir(btn.dataset.reservoir));
    });
    els.clueRows.forEach((row) => {
      row.addEventListener('click', () => handlers.onSelectReservoir(row.dataset.channel));
    });
    document.getElementById('btn-qty-dec').addEventListener('click', () => handlers.onAdjustDose(-10));
    document.getElementById('btn-qty-inc').addEventListener('click', () => handlers.onAdjustDose(10));
    els.btnDistill.addEventListener('click', handlers.onDistill);
    els.btnTransfer.addEventListener('click', handlers.onTransfer);
    document.getElementById('btn-restart').addEventListener('click', handlers.onRestart);
    document.getElementById('btn-pause').addEventListener('click', handlers.onTogglePause);
    document.getElementById('btn-sound').addEventListener('click', handlers.onToggleSound);

    document.getElementById('btn-start-game').addEventListener('click', () => handlers.onStartLevel(0));
    document.getElementById('btn-select-lvl2').addEventListener('click', () => handlers.onStartLevel(1));
    document.getElementById('btn-begin-level').addEventListener('click', handlers.onBeginLevel);
    document.getElementById('btn-intro-menu').addEventListener('click', handlers.onMainMenu);
    document.getElementById('btn-resume').addEventListener('click', handlers.onResume);
    document.getElementById('btn-pause-restart').addEventListener('click', handlers.onRestart);
    document.getElementById('btn-pause-menu').addEventListener('click', handlers.onMainMenu);
    document.getElementById('btn-continue-level').addEventListener('click', handlers.onContinueLevel);
    document.getElementById('btn-lc-replay').addEventListener('click', handlers.onRestart);
    document.getElementById('btn-lc-menu').addEventListener('click', handlers.onMainMenu);
    document.getElementById('btn-vic-replay').addEventListener('click', () => handlers.onStartLevel(0));
    document.getElementById('btn-vic-menu').addEventListener('click', handlers.onMainMenu);
    document.getElementById('btn-lose-retry').addEventListener('click', handlers.onRestart);
    document.getElementById('btn-lose-menu').addEventListener('click', handlers.onMainMenu);

    return {
      showToast,
      showOverlay,
      updateHUD,
      updateSoundButton(enabled) {
        els.soundIcon.textContent = enabled ? '🔊' : '🔇';
        els.soundLabel.textContent = enabled ? 'Sound' : 'Muted';
      },
      populateIntro,
      populateLevelComplete,
      populateVictory,
      populateGameOver,
    };
  }

  /* ============================================================================
     6. GAME CONTROLLER & ANIMATION LOOP
     ========================================================================== */
  function startGameApp() {
    const canvas = document.getElementById('game-canvas');
    const ctx = canvas.getContext('2d');
    const sound = createSoundEngine();

    let gameState = GAME_STATES.MENU;
    let state = createLevelState(0, 0);
    let lastTimestamp = 0;

    function syncCanvasResolution() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = LOGICAL_WIDTH * dpr;
      const targetH = LOGICAL_HEIGHT * dpr;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function setGameState(nextState) {
      gameState = nextState;
      ui.showOverlay(gameState);
    }

    function loadLevel(index, showIntroOverlay, carriedScore) {
      state = createLevelState(index, carriedScore || 0);
      ui.updateHUD(state);
      if (showIntroOverlay) {
        ui.populateIntro(state.level);
        setGameState(GAME_STATES.INTRO);
      } else {
        setGameState(GAME_STATES.PLAYING);
      }
    }

    function handleOutcomeIfEnded() {
      if (state.outcome === 'win') {
        sound.playWin();
        if (state.levelIndex < LEVELS.length - 1) {
          ui.populateLevelComplete(state);
          setGameState(GAME_STATES.LEVEL_COMPLETE);
        } else {
          ui.populateVictory(state);
          setGameState(GAME_STATES.VICTORY);
        }
      } else if (state.outcome === 'lose') {
        sound.playWarning();
        ui.populateGameOver(state);
        setGameState(GAME_STATES.GAME_OVER);
      }
    }

    const actions = {
      isPlaying: () => gameState === GAME_STATES.PLAYING,
      onToggleSound: () => {
        const enabled = sound.toggle();
        ui.updateSoundButton(enabled);
        ui.showToast(enabled ? 'Sound effects enabled' : 'Sound effects muted', 'info');
      },
      onSelectReservoir: (id) => {
        if (gameState !== GAME_STATES.PLAYING) return;
        if (selectReservoir(state, id)) {
          sound.playSelect();
          ui.updateHUD(state);
          ui.showToast(`${RESERVOIR_COLORS[id].label} channel selected`, 'info');
        }
      },
      onAdjustDose: (delta) => {
        if (gameState !== GAME_STATES.PLAYING) return;
        if (adjustDose(state, delta)) {
          sound.playSelect();
          ui.updateHUD(state);
        }
      },
      onDistill: () => {
        if (gameState !== GAME_STATES.PLAYING) return;
        const result = distillChannel(state);
        if (result.ok) sound.playDistill();
        else sound.playWarning();
        ui.updateHUD(state);
        ui.showToast(result.message, result.kind);
      },
      onTransfer: () => {
        if (gameState !== GAME_STATES.PLAYING) return;
        const result = transferLiquid(state);
        if (result.kind === 'error') sound.playWarning();
        else sound.playTransfer();
        ui.updateHUD(state);
        ui.showToast(result.message, result.kind);
        handleOutcomeIfEnded();
      },
      onRestart: () => {
        lastTimestamp = 0;
        loadLevel(state.levelIndex, false, 0);
        ui.showToast(`Level ${state.level.code} restarted`, 'info');
      },
      onTogglePause: () => {
        if (gameState === GAME_STATES.PLAYING) {
          setGameState(GAME_STATES.PAUSED);
        } else if (gameState === GAME_STATES.PAUSED) {
          lastTimestamp = 0;
          setGameState(GAME_STATES.PLAYING);
        }
      },
      onStartLevel: (index) => loadLevel(index, true, 0),
      onBeginLevel: () => {
        lastTimestamp = 0;
        setGameState(GAME_STATES.PLAYING);
      },
      onResume: () => {
        lastTimestamp = 0;
        setGameState(GAME_STATES.PLAYING);
      },
      onContinueLevel: () => {
        const nextIdx = Math.min(LEVELS.length - 1, state.levelIndex + 1);
        loadLevel(nextIdx, true, state.score);
      },
      onMainMenu: () => {
        state = createLevelState(0, 0);
        ui.updateHUD(state);
        setGameState(GAME_STATES.MENU);
      },
      onCanvasZoneClick: (zoneId) => {
        if (gameState !== GAME_STATES.PLAYING) return;
        if (zoneId === 'red' || zoneId === 'green' || zoneId === 'blue') {
          actions.onSelectReservoir(zoneId);
        } else if (zoneId === 'distiller') {
          actions.onDistill();
        } else if (zoneId === 'target') {
          actions.onTransfer();
        }
      },
    };

    const ui = createUI(actions);
    const input = createInputController(canvas, actions);

    function frame(timestamp) {
      if (!lastTimestamp) lastTimestamp = timestamp;
      const dt = Math.min(0.05, (timestamp - lastTimestamp) / 1000);
      lastTimestamp = timestamp;

      syncCanvasResolution();
      // Moving blockers and animations halt when PAUSED
      if (gameState === GAME_STATES.PLAYING) {
        updateMechanics(state, dt);
      }
      renderGameCanvas(ctx, state, input.getHoverZone());
      requestAnimationFrame(frame);
    }

    ui.updateHUD(state);
    setGameState(GAME_STATES.MENU);
    requestAnimationFrame(frame);
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('DOMContentLoaded', startGameApp);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      GAME_STATES,
      LEVELS,
      computeMedian,
      computeMixtureRgb,
      createLevelState,
      selectReservoir,
      adjustDose,
      distillChannel,
      transferLiquid,
      updateMechanics,
      isTransferBlocked,
      allChannelsDistilled,
      applyMuddyContamination,
    };
  }
})();
