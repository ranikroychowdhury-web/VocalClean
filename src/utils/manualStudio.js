import {
  DEFAULT_MANUAL_SETTINGS,
  createManualProcessingGraph,
  renderManualEditWav,
} from "./audioCleaner.js";

const SLIDER_DEFS = [
  {
    key: "lowCutHz",
    label: "Low Cut / High-Pass Filter",
    desc: "Cuts rumble, wind, and fan hum",
    min: 20,
    max: 300,
    step: 1,
    format: (v) => `${Math.round(v)} Hz`,
  },
  {
    key: "highCutHz",
    label: "High Cut / Low-Pass Filter",
    desc: "Reduces sharp hiss and static",
    min: 4000,
    max: 16000,
    step: 100,
    format: (v) =>
      v >= 1000 ? `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`,
  },
  {
    key: "vocalClarityDb",
    label: "Vocal Clarity Boost",
    desc: "2.5 kHz peaking EQ — brings voice forward",
    min: -6,
    max: 12,
    step: 0.5,
    format: (v) => `${v > 0 ? "+" : ""}${Number(v).toFixed(1).replace(/\.0$/, "")} dB`,
  },
  {
    key: "bassWarmthDb",
    label: "Bass Warmth",
    desc: "180 Hz low-shelf — controls voice thickness",
    min: -10,
    max: 10,
    step: 0.5,
    format: (v) => `${v > 0 ? "+" : ""}${Number(v).toFixed(1).replace(/\.0$/, "")} dB`,
  },
  {
    key: "gateThresholdDb",
    label: "Noise Gate Threshold",
    desc: "Controls how aggressively quiet background noise is muted",
    min: -60,
    max: -15,
    step: 1,
    format: (v) => `${Math.round(v)} dB`,
  },
  {
    key: "compressionRatio",
    label: "Compression Amount",
    desc: "Evens out loud and quiet parts of speech",
    min: 1,
    max: 10,
    step: 0.5,
    format: (v) => `${Number(v).toFixed(1).replace(/\.0$/, "")}:1`,
  },
  {
    key: "outputGain",
    label: "Output Volume / Makeup Gain",
    desc: "Adjusts final playback and export loudness",
    min: 0.5,
    max: 2.0,
    step: 0.05,
    format: (v) => `${Number(v).toFixed(2)}x`,
  },
];

const GATE_FLOOR_GAIN = Math.pow(10, -52 / 20); // ~ -52 dB

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function updateSliderFill(inputEl) {
  const min = Number(inputEl.min);
  const max = Number(inputEl.max);
  const val = Number(inputEl.value);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  inputEl.style.setProperty("--slider-pct", `${pct}%`);
}

/**
 * Mounts a collapsible "Manual Studio Editor" panel bound to a specific
 * <audio> element so sliders adjust playback in real time and export an
 * OfflineAudioContext-rendered 16-bit PCM .wav file.
 */
export function createManualStudioController({
  mountEl,
  audioEl,
  idPrefix,
  getSourceBlob,
  getExportFileName,
  onError,
}) {
  const settings = { ...DEFAULT_MANUAL_SETTINGS };
  let isOpen = false;
  let audioCtx = null;
  let mediaSource = null;
  let graph = null;
  let manualBusGain = null;
  let bypassBusGain = null;
  let gateIntervalId = null;

  // Build clean accessible markup
  mountEl.className = "studio-panel";
  const bodyId = `${idPrefix}-studio-body`;

  mountEl.innerHTML = `
    <button
      type="button"
      class="studio-toggle"
      aria-expanded="false"
      aria-controls="${bodyId}"
    >
      <span class="studio-toggle-left">
        <svg class="studio-toggle-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="4" y1="21" x2="4" y2="14" />
          <line x1="4" y1="10" x2="4" y2="3" />
          <line x1="12" y1="21" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12" y2="3" />
          <line x1="20" y1="21" x2="20" y2="16" />
          <line x1="20" y1="12" x2="20" y2="3" />
          <line x1="1" y1="14" x2="7" y2="14" />
          <line x1="9" y1="8" x2="15" y2="8" />
          <line x1="17" y1="16" x2="23" y2="16" />
        </svg>
        <span class="studio-toggle-title">Manual Edit</span>
        <span class="studio-live-pill" hidden>Live</span>
      </span>
      <svg class="studio-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="6 9 12 15 18 9" />
      </svg>
    </button>

    <div id="${bodyId}" class="studio-body" hidden>
      <p class="studio-hint">
        Adjust sliders while playing to hear changes in real time.
      </p>

      <div class="studio-sliders">
        ${SLIDER_DEFS.map((def) => {
          const inputId = `${idPrefix}-slider-${def.key}`;
          const valueId = `${idPrefix}-val-${def.key}`;
          const initial = DEFAULT_MANUAL_SETTINGS[def.key];
          return `
            <div class="studio-control">
              <div class="studio-control-header">
                <label class="studio-label" for="${inputId}">${def.label}</label>
                <span id="${valueId}" class="studio-value">${def.format(initial)}</span>
              </div>
              <input
                id="${inputId}"
                class="studio-slider"
                type="range"
                min="${def.min}"
                max="${def.max}"
                step="${def.step}"
                value="${initial}"
                data-key="${def.key}"
              />
              <p class="studio-control-desc">${def.desc}</p>
            </div>
          `;
        }).join("")}
      </div>

      <div class="studio-status" role="status" aria-live="polite" hidden>
        <span class="spinner" aria-hidden="true"></span>
        <span>Rendering edited .wav...</span>
      </div>

      <div class="studio-actions">
        <button type="button" class="btn btn-primary studio-export-btn">
          <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          <span>Save / Download Edited .wav</span>
        </button>
        <button type="button" class="btn btn-ghost studio-reset-btn">
          Reset Sliders
        </button>
      </div>
    </div>
  `;

  const toggleBtn = mountEl.querySelector(".studio-toggle");
  const livePill = mountEl.querySelector(".studio-live-pill");
  const bodyEl = mountEl.querySelector(".studio-body");
  const statusEl = mountEl.querySelector(".studio-status");
  const exportBtn = mountEl.querySelector(".studio-export-btn");
  const resetBtn = mountEl.querySelector(".studio-reset-btn");
  const sliderEls = Array.from(mountEl.querySelectorAll(".studio-slider"));

  const valueEls = {};
  SLIDER_DEFS.forEach((def) => {
    valueEls[def.key] = mountEl.querySelector(`#${idPrefix}-val-${def.key}`);
  });

  function syncSliderVisuals() {
    SLIDER_DEFS.forEach((def) => {
      const input = sliderEls.find((el) => el.dataset.key === def.key);
      if (input) {
        input.value = String(settings[def.key]);
        updateSliderFill(input);
      }
      if (valueEls[def.key]) {
        valueEls[def.key].textContent = def.format(settings[def.key]);
      }
    });
  }

  function startLiveGateLoop() {
    if (gateIntervalId || !graph || !graph.nodes.gateAnalyser || !graph.nodes.gateGain) {
      return;
    }

    const gateAnalyser = graph.nodes.gateAnalyser;
    const gateGain = graph.nodes.gateGain;
    const hasFloat = typeof gateAnalyser.getFloatTimeDomainData === "function";
    const floatData = hasFloat ? new Float32Array(gateAnalyser.fftSize) : null;
    const byteData = !hasFloat ? new Uint8Array(gateAnalyser.fftSize) : null;

    let gateOpen = true;
    let lastOpenMs = 0;

    gateIntervalId = setInterval(() => {
      if (!audioCtx || !isOpen || audioEl.paused) {
        if (audioCtx && gateGain) {
          gateGain.gain.setTargetAtTime(1.0, audioCtx.currentTime, 0.02);
        }
        return;
      }

      let sumSq = 0;
      if (hasFloat) {
        gateAnalyser.getFloatTimeDomainData(floatData);
        for (let i = 0; i < floatData.length; i++) {
          sumSq += floatData[i] * floatData[i];
        }
        sumSq /= floatData.length;
      } else {
        gateAnalyser.getByteTimeDomainData(byteData);
        for (let i = 0; i < byteData.length; i++) {
          const s = (byteData[i] - 128) / 128;
          sumSq += s * s;
        }
        sumSq /= byteData.length;
      }

      const rms = Math.sqrt(sumSq);
      const levelDb = 20 * Math.log10(Math.max(rms, 1e-8));
      const thresholdDb = settings.gateThresholdDb;
      const nowMs = performance.now();
      const nowAudio = audioCtx.currentTime;

      if (levelDb >= thresholdDb + 2) {
        lastOpenMs = nowMs;
        if (!gateOpen) {
          gateOpen = true;
          gateGain.gain.setTargetAtTime(1.0, nowAudio, 0.006);
        }
      } else if (
        gateOpen &&
        levelDb < thresholdDb - 2 &&
        nowMs - lastOpenMs >= 110
      ) {
        gateOpen = false;
        gateGain.gain.setTargetAtTime(GATE_FLOOR_GAIN, nowAudio, 0.055);
      }
    }, 12);
  }

  function ensureAudioGraph() {
    if (audioCtx) return true;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    try {
      audioCtx = new AudioCtx();
      mediaSource = audioCtx.createMediaElementSource(audioEl);

      graph = createManualProcessingGraph(audioCtx, settings, {
        includeRealtimeGate: true,
      });

      manualBusGain = audioCtx.createGain();
      bypassBusGain = audioCtx.createGain();

      // Dual-bus routing for click-free bypass when editor is collapsed
      mediaSource.connect(graph.input);
      graph.output.connect(manualBusGain);
      manualBusGain.connect(audioCtx.destination);

      mediaSource.connect(bypassBusGain);
      bypassBusGain.connect(audioCtx.destination);

      applyActiveBus(true);
      startLiveGateLoop();
      return true;
    } catch (err) {
      console.warn("Could not initialize Manual Studio live audio graph:", err);
      return false;
    }
  }

  function applyActiveBus(immediate = false) {
    if (!audioCtx || !manualBusGain || !bypassBusGain) return;
    const now = audioCtx.currentTime;
    const manualTarget = isOpen ? 1.0 : 0.0;
    const bypassTarget = isOpen ? 0.0 : 1.0;

    if (immediate) {
      manualBusGain.gain.setValueAtTime(manualTarget, now);
      bypassBusGain.gain.setValueAtTime(bypassTarget, now);
    } else {
      manualBusGain.gain.setTargetAtTime(manualTarget, now, 0.015);
      bypassBusGain.gain.setTargetAtTime(bypassTarget, now, 0.015);
    }
  }

  function setOpen(nextOpen) {
    isOpen = Boolean(nextOpen);
    toggleBtn.setAttribute("aria-expanded", String(isOpen));
    toggleBtn.classList.toggle("is-open", isOpen);
    bodyEl.hidden = !isOpen;
    livePill.hidden = !isOpen;

    if (isOpen) {
      ensureAudioGraph();
      if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      if (graph) {
        graph.applySettings(settings, false);
      }
    }
    applyActiveBus(false);
  }

  toggleBtn.addEventListener("click", () => setOpen(!isOpen));

  // Ensure AudioContext resumes whenever the user presses play
  audioEl.addEventListener("play", () => {
    if (isOpen) {
      ensureAudioGraph();
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
  });

  // Live slider bindings
  sliderEls.forEach((input) => {
    const key = input.dataset.key;
    const def = SLIDER_DEFS.find((d) => d.key === key);
    if (!def) return;

    const handleChange = () => {
      const val = Number(input.value);
      settings[key] = val;
      valueEls[key].textContent = def.format(val);
      updateSliderFill(input);

      if (ensureAudioGraph() && audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      if (graph) {
        graph.applySettings(settings, false);
      }
    };

    input.addEventListener("input", handleChange);
    input.addEventListener("change", handleChange);
  });

  // Reset Sliders
  resetBtn.addEventListener("click", () => {
    Object.assign(settings, DEFAULT_MANUAL_SETTINGS);
    syncSliderVisuals();
    if (graph) {
      graph.applySettings(settings, false);
    }
  });

  // Save / Download Edited .wav (OfflineAudioContext)
  exportBtn.addEventListener("click", async () => {
    const sourceBlob = getSourceBlob();
    if (!sourceBlob) {
      if (onError) onError("No audio clip loaded to export.");
      return;
    }

    if (onError) onError("");
    exportBtn.disabled = true;
    resetBtn.disabled = true;
    statusEl.hidden = false;

    try {
      const { wavBlob } = await renderManualEditWav(sourceBlob, settings);
      const filename = getExportFileName() || "vocalclean-edited.wav";
      triggerBlobDownload(wavBlob, filename);
    } catch (err) {
      console.error("Manual Studio export failed:", err);
      if (onError) {
        onError("Could not export edited .wav file. Please try again.");
      }
    } finally {
      statusEl.hidden = true;
      exportBtn.disabled = false;
      resetBtn.disabled = false;
    }
  });

  syncSliderVisuals();

  return {
    getSettings: () => ({ ...settings }),
    setOpen,
    reset: () => {
      Object.assign(settings, DEFAULT_MANUAL_SETTINGS);
      syncSliderVisuals();
      if (graph) {
        graph.applySettings(settings, true);
      }
    },
    destroy: () => {
      if (gateIntervalId) {
        clearInterval(gateIntervalId);
        gateIntervalId = null;
      }
      if (audioCtx) {
        audioCtx.close().catch(() => {});
        audioCtx = null;
      }
    },
  };
}
