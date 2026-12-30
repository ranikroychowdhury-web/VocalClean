import {
  applyNoisePrintToBuffer,
  applyPureOptoLevelerOffline,
  buildEffectsRackChain,
  denoiseAudioBufferWithRnnoise,
  normalizeBufferToLufs,
  startRackRealtimeGate,
  trimAudioBuffer,
} from "./audioCleaner.js";

const AUTO_PREVIEW_MAX_SEC = 20; // Keeps real-time Before/After preview snappy on huge files

function linearToDb(val) {
  return 20 * Math.log10(Math.max(val, 1e-8));
}

function measurePeakDb(buffer) {
  if (!buffer || buffer.length === 0) return -Infinity;
  let peak = 0;
  // Strided downsampling keeps peak measurement < 1 ms even on 60-min files
  const stride = Math.max(1, Math.floor(buffer.length / 200000));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i += stride) {
      const abs = Math.abs(data[i]);
      if (abs > peak) peak = abs;
    }
  }
  return peak > 1e-6 ? linearToDb(peak) : -96;
}

function measureQuietFloorDb(buffer) {
  if (!buffer || buffer.length === 0) return -96;
  const sr = buffer.sampleRate;
  const data = buffer.getChannelData(0);
  const frameSize = Math.max(48, Math.floor(sr * 0.02));
  const totalFrames = Math.floor(data.length / frameSize);
  if (totalFrames === 0) return -96;

  // Sample up to 300 evenly spaced frames instead of sorting tens of thousands
  const maxFrames = 300;
  const frameStride = Math.max(1, Math.floor(totalFrames / maxFrames));
  const sampleStride = Math.max(1, Math.floor(frameSize / 48));
  const rmsList = [];
  for (let f = 0; f < totalFrames; f += frameStride) {
    const start = f * frameSize;
    let sumSq = 0;
    let cnt = 0;
    for (let i = 0; i < frameSize; i += sampleStride) {
      const s = data[start + i];
      sumSq += s * s;
      cnt++;
    }
    rmsList.push(Math.sqrt(sumSq / Math.max(1, cnt)));
  }
  rmsList.sort((a, b) => a - b);
  const cutoff = Math.max(1, Math.floor(rmsList.length * 0.2));
  let sum = 0;
  for (let i = 0; i < cutoff; i++) sum += rmsList[i];
  return linearToDb(sum / cutoff);
}

function formatDb(val) {
  if (!Number.isFinite(val) || val <= -90) return "-∞ dB";
  return `${val.toFixed(1)} dB`;
}

function formatShortTime(sec) {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = String(Math.floor(safe / 60)).padStart(2, "0");
  const s = String(Math.floor(safe % 60)).padStart(2, "0");
  const ms = String(Math.floor((safe % 1) * 1000)).padStart(3, "0");
  return `${m}:${s}.${ms}`;
}

function drawMiniWaveform(canvas, buffer, { color, dimColor, playheadFrac = 0, showPlayhead = false }) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const cssW = Math.max(200, canvas.clientWidth || 320);
  const cssH = 72;
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);

  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.fillStyle = "#0e0e10";
  ctx.fillRect(0, 0, cssW, cssH);

  const midY = cssH / 2;
  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  ctx.fillRect(0, midY, cssW, 1);

  if (buffer && buffer.length > 0) {
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
    const block = Math.max(1, buffer.length / cssW);
    const maxHalf = cssH * 0.44;

    const grad = ctx.createLinearGradient(0, 0, 0, cssH);
    grad.addColorStop(0, color);
    grad.addColorStop(0.5, dimColor);
    grad.addColorStop(1, color);
    ctx.fillStyle = grad;

    for (let x = 0; x < cssW; x++) {
      const start = Math.floor(x * block);
      const end = Math.min(buffer.length, Math.ceil((x + 1) * block));
      // Cap samples checked per pixel column to 24 for ultra-fast drawing
      const stride = Math.max(1, Math.floor((end - start) / 24));
      let peak = 0;
      for (let i = start; i < end; i += stride) {
        const s = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
        const a = Math.abs(s);
        if (a > peak) peak = a;
      }
      const h = Math.max(1, Math.min(1, peak) * maxHalf);
      ctx.fillRect(x, midY - h, 1, h * 2);
    }
  }

  if (showPlayhead && buffer && buffer.length > 0) {
    const px = Math.max(0, Math.min(cssW - 2, playheadFrac * cssW));
    ctx.fillStyle = "#f4f4f5";
    ctx.fillRect(Math.round(px), 0, 2, cssH);
  }

  ctx.restore();
}

export function createBeforeAfterPreviewController({
  getContext,
  getMainState,
  onStopMainPlayback,
  announce,
}) {
  const card = document.getElementById("preview-card");
  const srSummary = document.getElementById("preview-sr-summary");
  const rangeLabel = document.getElementById("preview-range-label");
  const statusBadge = document.getElementById("preview-status-badge");

  const miniCardOrig = document.getElementById("mini-card-original");
  const miniCardRed = document.getElementById("mini-card-reduced");
  const canvasOrig = document.getElementById("preview-wave-original");
  const canvasRed = document.getElementById("preview-wave-reduced");
  const origPeakEl = document.getElementById("preview-orig-peak");
  const redPeakEl = document.getElementById("preview-red-peak");

  const nrReadoutEl = document.getElementById("preview-nr-readout");
  const nrBarEl = document.getElementById("preview-nr-bar");
  const peakSummaryEl = document.getElementById("preview-peak-summary");

  const btnOriginal = document.getElementById("btn-prev-original");
  const btnReduced = document.getElementById("btn-prev-reduced");
  const btnPlay = document.getElementById("btn-prev-play");
  const iconPlay = document.getElementById("prev-icon-play");
  const iconPause = document.getElementById("prev-icon-pause");
  const playLabel = document.getElementById("prev-play-label");
  const btnStop = document.getElementById("btn-prev-stop");
  const btnLoop = document.getElementById("btn-prev-loop");
  const btnRefresh = document.getElementById("btn-prev-refresh");

  let mode = "reduced"; // "original" | "reduced"
  let loopEnabled = false;
  let isPlaying = false;

  let origBuffer = null;
  let redBuffer = null;
  let estimatedReductionDb = 0;
  let origPeakDb = -96;
  let redPeakDb = -96;
  let previewWindowSec = { start: 0, end: 0, truncated: false };

  // Dual synced AudioBufferSourceNodes for zero-latency click-free A/B switch
  let origSource = null;
  let redSource = null;
  let origGain = null;
  let redGain = null;
  let rackChain = null;
  let stopGateLoop = null;
  let startedCtxTime = 0;
  let startedOffset = 0;
  let playheadSec = 0;
  let rafId = null;
  let refreshTimer = null;
  let computeSeq = 0;

  function setBadge(text, variant = "") {
    if (!statusBadge) return;
    statusBadge.textContent = text;
    statusBadge.classList.remove("is-reduced", "is-original");
    if (variant) statusBadge.classList.add(variant);
  }

  function updateModeButtons() {
    const isRed = mode === "reduced";
    btnOriginal.classList.toggle("is-active", !isRed);
    btnOriginal.setAttribute("aria-pressed", String(!isRed));
    btnReduced.classList.toggle("is-active", isRed);
    btnReduced.setAttribute("aria-pressed", String(isRed));

    miniCardOrig.classList.toggle("is-active", !isRed);
    miniCardRed.classList.toggle("is-active", isRed);

    const actionVerb = isPlaying ? "Pause" : "Play";
    btnPlay.setAttribute(
      "aria-label",
      `${actionVerb} ${isRed ? "reduced" : "original"} preview`
    );
    playLabel.textContent = isPlaying ? "Pause Preview" : "Preview Play";
    iconPlay.hidden = isPlaying;
    iconPause.hidden = !isPlaying;

    if (isPlaying) {
      setBadge(
        isRed ? "Previewing Reduced" : "Previewing Original",
        isRed ? "is-reduced" : "is-original"
      );
    } else {
      setBadge("Ready", isRed ? "is-reduced" : "is-original");
    }
  }

  function updateSrSummary() {
    if (!srSummary || !origBuffer) return;
    const modeName = mode === "reduced" ? "Reduced" : "Original";
    const state = isPlaying ? "playing" : "paused";
    const rangeTxt = `from ${formatShortTime(previewWindowSec.start)} to ${formatShortTime(previewWindowSec.end)}`;
    srSummary.textContent = `Before vs After preview ${rangeTxt}. Active mode: ${modeName}, ${state}. Estimated ${estimatedReductionDb.toFixed(1)} decibels noise removed. Original peak ${formatDb(origPeakDb)}, reduced peak ${formatDb(redPeakDb)}.`;
  }

  function drawBothWaveforms() {
    const dur = origBuffer ? origBuffer.duration : 0;
    const frac = dur > 0 ? Math.max(0, Math.min(1, getPlayhead() / dur)) : 0;
    const showPh = isPlaying || playheadSec > 0.01;

    drawMiniWaveform(canvasOrig, origBuffer, {
      color: "#a1a1aa",
      dimColor: "#71717a",
      playheadFrac: frac,
      showPlayhead: showPh,
    });

    drawMiniWaveform(canvasRed, redBuffer || origBuffer, {
      color: "#67f5dc",
      dimColor: "#00d4b4",
      playheadFrac: frac,
      showPlayhead: showPh,
    });
  }

  function updateMeters() {
    origPeakDb = measurePeakDb(origBuffer);
    redPeakDb = measurePeakDb(redBuffer || origBuffer);

    const origFloor = measureQuietFloorDb(origBuffer);
    const redFloor = measureQuietFloorDb(redBuffer || origBuffer);
    estimatedReductionDb = Math.max(0, origFloor - redFloor);

    origPeakEl.textContent = formatDb(origPeakDb);
    redPeakEl.textContent = formatDb(redPeakDb);
    nrReadoutEl.textContent = `Est. ${estimatedReductionDb.toFixed(1)} dB reduced`;

    const pct = Math.max(0, Math.min(100, (estimatedReductionDb / 36) * 100));
    nrBarEl.style.width = `${pct.toFixed(1)}%`;

    peakSummaryEl.textContent = `Peak level: Original ${formatDb(origPeakDb)} • Reduced ${formatDb(redPeakDb)}`;
    updateSrSummary();
  }

  function getPlayhead() {
    if (!origBuffer) return 0;
    if (!isPlaying) return playheadSec;
    const ctx = getContext();
    const elapsed = Math.max(0, ctx.currentTime - startedCtxTime);
    let pos = startedOffset + elapsed;
    if (loopEnabled && origBuffer.duration > 0) {
      pos = pos % origBuffer.duration;
    } else if (pos > origBuffer.duration) {
      pos = origBuffer.duration;
    }
    return pos;
  }

  function stopSourcesOnly() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    [origSource, redSource].forEach((src) => {
      if (src) {
        src.onended = null;
        try {
          src.stop();
          src.disconnect();
        } catch {
          // Ignore already stopped
        }
      }
    });
    origSource = null;
    redSource = null;
    if (origGain) {
      try {
        origGain.disconnect();
      } catch {}
      origGain = null;
    }
    if (redGain) {
      try {
        redGain.disconnect();
      } catch {}
      redGain = null;
    }
    if (stopGateLoop) {
      stopGateLoop();
      stopGateLoop = null;
    }
    if (rackChain) {
      try {
        rackChain.output.disconnect();
      } catch {}
      rackChain = null;
    }
    isPlaying = false;
  }

  function startRaf() {
    if (rafId) cancelAnimationFrame(rafId);
    const tick = () => {
      drawBothWaveforms();
      if (isPlaying) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  async function startPreviewPlayback(offsetSec = null) {
    if (!origBuffer || !redBuffer) return;
    if (onStopMainPlayback) onStopMainPlayback();

    const ctx = getContext();
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => {});
    }

    stopSourcesOnly();

    const maxDur = Math.min(origBuffer.duration, redBuffer.duration);
    let offset = offsetSec !== null ? offsetSec : playheadSec;
    if (offset >= maxDur - 0.02) offset = 0;
    offset = Math.max(0, Math.min(maxDur - 0.005, offset));

    const { rack } = getMainState();
    const state = getMainState();
    const preHpActive = Boolean(
      (state.nrEnabled && state.noisePrint && state.noisePrint.profile && state.preHighpassHz > 0) ||
      state.preHpBakedIn
    );
    const previewRack = preHpActive
      ? rack.map((m) =>
          m.id === "highpass" && m.enabled && Number(m.params?.frequency) <= (state.preHighpassHz || 85) + 5
            ? { ...m, enabled: false }
            : m
        )
      : rack;

    origSource = ctx.createBufferSource();
    origSource.buffer = origBuffer;
    origSource.loop = loopEnabled;
    origSource.loopStart = 0;
    origSource.loopEnd = origBuffer.duration;

    redSource = ctx.createBufferSource();
    redSource.buffer = redBuffer;
    redSource.loop = loopEnabled;
    redSource.loopStart = 0;
    redSource.loopEnd = redBuffer.duration;

    origGain = ctx.createGain();
    redGain = ctx.createGain();
    origGain.gain.value = mode === "original" ? 1 : 0;
    redGain.gain.value = mode === "reduced" ? 1 : 0;

    // Raw Original goes straight to destination; Reduced goes through live Effects Rack
    origSource.connect(origGain);
    origGain.connect(ctx.destination);

    rackChain = buildEffectsRackChain(ctx, previewRack, {
      includeRealtimeGate: true,
    });
    redSource.connect(rackChain.input);
    rackChain.output.connect(redGain);
    redGain.connect(ctx.destination);
    stopGateLoop = startRackRealtimeGate(ctx, rackChain);

    const activeEndSrc = origSource;
    activeEndSrc.onended = () => {
      if (origSource !== activeEndSrc) return;
      stopSourcesOnly();
      playheadSec = 0;
      updateModeButtons();
      drawBothWaveforms();
      updateSrSummary();
    };

    const startTime = ctx.currentTime + 0.015;
    startedCtxTime = startTime;
    startedOffset = offset;
    playheadSec = offset;
    isPlaying = true;

    origSource.start(startTime, offset);
    redSource.start(startTime, offset);

    updateModeButtons();
    updateSrSummary();
    startRaf();
  }

  function applyModeGains() {
    if (!origGain || !redGain) return;
    const ctx = getContext();
    const now = ctx.currentTime;
    origGain.gain.setTargetAtTime(mode === "original" ? 1 : 0, now, 0.012);
    redGain.gain.setTargetAtTime(mode === "reduced" ? 1 : 0, now, 0.012);
  }

  async function recompute({ preservePlayback = true } = {}) {
    const state = getMainState();
    const baseBuffer = state.originalBuffer || state.currentBuffer;
    if (!baseBuffer) {
      card.hidden = true;
      stopSourcesOnly();
      return;
    }

    const mySeq = ++computeSeq;
    card.hidden = false;

    const ctx = getContext();
    const sel = state.selection;
    let start = 0;
    let end = baseBuffer.duration;
    let truncated = false;

    if (sel && sel.end - sel.start >= 0.05) {
      start = Math.max(0, sel.start);
      end = Math.min(baseBuffer.duration, sel.end);
    } else if (baseBuffer.duration > AUTO_PREVIEW_MAX_SEC) {
      end = AUTO_PREVIEW_MAX_SEC;
      truncated = true;
    }

    previewWindowSec = { start, end, truncated };
    if (sel && sel.end - sel.start >= 0.05) {
      rangeLabel.textContent = `Auditioning selected region: ${formatShortTime(start)} – ${formatShortTime(end)}`;
    } else if (truncated) {
      rangeLabel.textContent = `Auditioning first ${AUTO_PREVIEW_MAX_SEC}s — select a region to preview any section`;
    } else {
      rangeLabel.textContent = `Full track preview (${formatShortTime(end)})`;
    }

    const wasPlaying = isPlaying;
    const prevPos = wasPlaying ? getPlayhead() : playheadSec;

    setBadge("Updating...");

    // Yield one frame so status badge updates smoothly
    await new Promise((r) => requestAnimationFrame(r));
    if (mySeq !== computeSeq) return;

    const slicedOrig =
      start === 0 && end === baseBuffer.duration
        ? baseBuffer
        : trimAudioBuffer(ctx, baseBuffer, start, end);

    let nextReduced = slicedOrig;
    try {
      if (state.cleanedBuffer && (!state.nrEnabled || state.nrApplied)) {
        // Always play the real processed buffer (never fall back to raw/RNNoise preview
        // on minor sample-count differences after OfflineAudioContext rendering).
        const cb = state.cleanedBuffer;
        const cStart = Math.max(0, Math.min(start, cb.duration));
        const cEnd = Math.max(cStart + 0.01, Math.min(end, cb.duration));
        nextReduced =
          cStart === 0 && cEnd >= cb.duration - 0.005
            ? cb
            : trimAudioBuffer(ctx, cb, cStart, cEnd);
      } else if (state.nrEnabled && state.noisePrint && state.noisePrint.profile) {
        nextReduced = applyNoisePrintToBuffer(ctx, slicedOrig, state.noisePrint, {
          reductionPercent: state.nrPercent,
          reduceByDb: state.nrReduceDb,
          roomTonePercent: state.roomTonePercent ?? 0,
          preHighpassHz: state.preHighpassHz ?? 80,
          residualFloorDb: state.residualFloorDb ?? -42,
          hfTemporalSmooth: state.hfTemporalSmooth ?? 0.70,
          alphaOverride: state.alphaOverride ?? null,
          spectralFloorBeta: state.spectralFloorBeta ?? null,
          continuousActiveAlpha: Boolean(state.continuousActiveAlpha),
          vocalProtectEnabled: state.vocalProtectEnabled !== false,
          transientRelaxMs: state.transientRelaxMs ?? 12,
          fanMode: Boolean(state.fanMode),
        });
      } else if (state.aiNoiseEnabled) {
        // Only run RNNoise AI preview when the user explicitly enables it
        nextReduced = await denoiseAudioBufferWithRnnoise(slicedOrig, "medium");
      } else {
        // Pure Vocal Focus default: NO noise reduction, NO EQ — gentle 2:1 opto leveler only
        nextReduced = await applyPureOptoLevelerOffline(slicedOrig, {
          thresholdDb: -22,
          ratio: 2.0,
          kneeDb: 24,
          attackSec: 0.02,
          releaseSec: 0.18,
        });
      }
    } catch (err) {
      console.warn("Preview processing fell back to original:", err);
      nextReduced = slicedOrig;
    }

    if (mySeq !== computeSeq) return;

    // Only normalize in preview when not already baked/normalized into cleanedBuffer
    const alreadyBaked = Boolean(state.cleanedBuffer && (!state.nrEnabled || state.nrApplied));
    if (!alreadyBaked && Number.isFinite(state.targetLufs) && nextReduced !== slicedOrig) {
      const normBuf = ctx.createBuffer(
        nextReduced.numberOfChannels,
        nextReduced.length,
        nextReduced.sampleRate
      );
      for (let c = 0; c < nextReduced.numberOfChannels; c++) {
        normBuf.getChannelData(c).set(nextReduced.getChannelData(c));
      }
      await normalizeBufferToLufs(normBuf, state.targetLufs, -1.0);
      nextReduced = normBuf;
      if (mySeq !== computeSeq) return;
    }

    origBuffer = slicedOrig;
    redBuffer = nextReduced;
    playheadSec = Math.min(prevPos, origBuffer.duration);

    updateMeters();
    updateModeButtons();
    drawBothWaveforms();

    if (preservePlayback && wasPlaying) {
      await startPreviewPlayback(playheadSec);
    }
  }

  function scheduleRefresh(delayMs = 260) {
    if (card.hidden) return;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      recompute({ preservePlayback: true });
    }, delayMs);
  }

  // Event listeners
  btnOriginal.addEventListener("click", () => {
    if (mode === "original") return;
    mode = "original";
    applyModeGains();
    updateModeButtons();
    updateSrSummary();
    announce("Previewing Original audio");
  });

  btnReduced.addEventListener("click", () => {
    if (mode === "reduced") return;
    mode = "reduced";
    applyModeGains();
    updateModeButtons();
    updateSrSummary();
    announce(
      `Previewing Reduced audio, estimated ${estimatedReductionDb.toFixed(1)} dB noise removed`
    );
  });

  btnPlay.addEventListener("click", async () => {
    if (!origBuffer || !redBuffer) {
      await recompute({ preservePlayback: false });
    }
    if (isPlaying) {
      playheadSec = getPlayhead();
      stopSourcesOnly();
      updateModeButtons();
      drawBothWaveforms();
      updateSrSummary();
      announce("Preview paused");
    } else {
      await startPreviewPlayback();
      const msg =
        mode === "reduced"
          ? `Previewing Reduced audio, estimated ${estimatedReductionDb.toFixed(1)} dB noise removed`
          : "Previewing Original audio";
      announce(msg);
    }
  });

  btnStop.addEventListener("click", () => {
    stopSourcesOnly();
    playheadSec = 0;
    updateModeButtons();
    drawBothWaveforms();
    updateSrSummary();
    announce("Preview stopped");
  });

  btnLoop.addEventListener("click", () => {
    loopEnabled = !loopEnabled;
    btnLoop.classList.toggle("is-active", loopEnabled);
    btnLoop.setAttribute("aria-pressed", String(loopEnabled));
    if (origSource) origSource.loop = loopEnabled;
    if (redSource) redSource.loop = loopEnabled;
    announce(loopEnabled ? "Preview loop enabled" : "Preview loop disabled");
  });

  btnRefresh.addEventListener("click", () => {
    recompute({ preservePlayback: true });
    announce("Refreshing preview");
  });

  window.addEventListener("resize", () => {
    if (!card.hidden && origBuffer) drawBothWaveforms();
  });

  function setMode(nextMode, { announceSwitch = true } = {}) {
    if (nextMode !== "original" && nextMode !== "reduced") return;
    mode = nextMode;
    applyModeGains();
    updateModeButtons();
    updateSrSummary();
    if (announceSwitch) {
      announce(
        mode === "reduced"
          ? `Now playing Reduced audio, estimated ${estimatedReductionDb.toFixed(1)} dB noise removed`
          : "Now playing Original audio"
      );
    }
  }

  async function togglePlayPause() {
    if (!origBuffer || !redBuffer) {
      await recompute({ preservePlayback: false });
    }
    if (!origBuffer || !redBuffer) return false;
    if (isPlaying) {
      playheadSec = getPlayhead();
      stopSourcesOnly();
      updateModeButtons();
      drawBothWaveforms();
      updateSrSummary();
      announce("Preview paused");
      return false;
    }
    await startPreviewPlayback();
    announce(
      mode === "reduced"
        ? `Now playing Reduced audio, estimated ${estimatedReductionDb.toFixed(1)} dB noise removed`
        : "Now playing Original audio"
    );
    return true;
  }

  function toggleAb({ ensurePlaying = false } = {}) {
    const next = mode === "reduced" ? "original" : "reduced";
    setMode(next, { announceSwitch: true });
    if (ensurePlaying && !isPlaying && origBuffer && redBuffer) {
      startPreviewPlayback();
    }
    return next;
  }

  return {
    recompute,
    scheduleRefresh,
    setMode,
    toggleAb,
    togglePlayPause,
    getMode: () => mode,
    updateRackLive: (rack) => {
      if (stopGateLoop) {
        stopGateLoop();
        stopGateLoop = null;
      }
      if (rackChain) {
        rackChain.applyParams(rack, false);
      }
    },
    stop: () => {
      if (isPlaying) {
        playheadSec = getPlayhead();
        stopSourcesOnly();
        updateModeButtons();
        drawBothWaveforms();
      }
    },
    isPlaying: () => isPlaying,
  };
}
