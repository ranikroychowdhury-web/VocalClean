import {
  RNNOISE_SAMPLE_RATE,
  DEFAULT_EFFECTS_RACK,
  DEFAULT_PRE_HIGHPASS_HZ,
  DEFAULT_ROOM_TONE_PCT,
  STUDIO_NARRATION_NR,
  createStudioNarrationRack,
  PURE_REAL_VOCAL_NR,
  createPureRealVocalRack,
  AUDIOLAB_CLEAN_NR,
  createAudioLabCleanRack,
  STUDIO_ZERO_NOISE_NR,
  createStudioZeroNoiseRack,
  FAN_AC_REMOVER_NR,
  FAN_AC_REMOVER_AI,
  createFanAcRemoverRack,
  findQuietestWindowAsync,
  captureNoisePrint,
  applyHighpass12dB,
  applyHighpass18dB,
  applyNoisePrintToBufferAsync,
  runRnnoiseNeuralPassAsync,
  applyTransparentCompressorOffline,
  applyPostAiStudioPolishOffline,
  applyStudioVocalEnhancerOffline,
  applyBackgroundVoiceSuppressionAsync,
  applyHfTailDamper,
  applyStudioDeEsser,
  estimateAdaptiveGateThresholdDb,
  applySoftDownwardExpander,
  applyVocalDetailEnhancerOffline,
  applyStudioZeroNoiseToneOffline,
  applyNarrationToneEqOffline,
  denoiseAudioBufferWithRnnoiseAsync,
  computeSpectrogram,
  trimAudioBuffer,
  deleteAudioRegion,
  silenceAudioRegion,
  normalizeBufferToLufs,
  renderStudioExportWav,
  createRnnoiseWorkletNode,
  loadWorkletRnnoiseWasmBinary,
  loadOfflineRnnoiseModule,
} from "./src/utils/audioCleaner.js";
import {
  applyDeEchoAsync,
  applyDeReverbAsync,
  runAiSpeechCleanupAsync,
} from "./src/utils/aiSpeechCleaner.js";
import { StudioPlaybackEngine } from "./src/utils/studioEngine.js";
import { generateSampleAudioFile } from "./src/utils/sampleAudio.js";
import { createBeforeAfterPreviewController } from "./src/utils/previewPanel.js";

/* -------------------------------------------------------------------------- */
/* DOM References                                                             */
/* -------------------------------------------------------------------------- */

const appRoot = document.getElementById("app-root");
const srAnnouncer = document.getElementById("sr-announcer");
const btnSimpleUpload = document.getElementById("btn-simple-upload");
const btnSimpleClean = document.getElementById("btn-simple-clean");
const spinnerSimpleClean = document.getElementById("spinner-simple-clean");
const btnSimpleCompare = document.getElementById("btn-simple-compare");
const simpleCompareLabel = document.getElementById("simple-compare-label");
const btnSimpleDownload = document.getElementById("btn-simple-download");
const simpleModeStatus = document.getElementById("simple-mode-status");
const simpleProgressBox = document.getElementById("simple-progress-box");
const simpleProgressText = document.getElementById("simple-progress-text");
const simpleProgressTrack = document.getElementById("simple-progress-track");
const simpleProgressBar = document.getElementById("simple-progress-bar");
const btnCancelSimple = document.getElementById("btn-cancel-simple");
const btnOpenRecord = document.getElementById("btn-open-record");
const btnOpenUpload = document.getElementById("btn-open-upload");
const sourceDrawer = document.getElementById("source-drawer");
const btnCloseDrawer = document.getElementById("btn-close-drawer");
const srcTabUpload = document.getElementById("src-tab-upload");
const srcTabRecord = document.getElementById("src-tab-record");
const srcPanelUpload = document.getElementById("src-panel-upload");
const srcPanelRecord = document.getElementById("src-panel-record");

// Transport
const transportPlay = document.getElementById("transport-play");
const iconPlay = document.getElementById("icon-play");
const iconPause = document.getElementById("icon-pause");
const transportStop = document.getElementById("transport-stop");
const transportRecord = document.getElementById("transport-record");
const transportLoop = document.getElementById("transport-loop");
const timecodeCurrent = document.getElementById("timecode-current");
const timecodeTotal = document.getElementById("timecode-total");
const zoomOutBtn = document.getElementById("zoom-out");
const zoomInBtn = document.getElementById("zoom-in");
const zoomLabel = document.getElementById("zoom-label");
const btnUndo = document.getElementById("btn-undo");
const btnRedo = document.getElementById("btn-redo");

// Banners
const studioToast = document.getElementById("studio-toast");
const studioError = document.getElementById("studio-error");

// Upload / Samples
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("audio-file-input");
const sampleChips = Array.from(document.querySelectorAll(".sample-chip"));

// Recorder
const voiceFocusToggle = document.getElementById("voice-focus-toggle");
const liveAiBadge = document.getElementById("live-ai-badge");
const recordStatus = document.getElementById("record-status");
const recordTimer = document.getElementById("record-timer");
const recordBtn = document.getElementById("record-btn");
const liveWaveCanvas = document.getElementById("live-wave-canvas");
const liveWaveCtx = liveWaveCanvas.getContext("2d");

// Editor
const editorWorkspace = document.getElementById("editor-workspace");
const studioPanels = document.getElementById("studio-panels");
const trackSrSummary = document.getElementById("track-sr-summary");
const trackNameEl = document.getElementById("track-name");
const trackSpecsEl = document.getElementById("track-specs");
const abCompareGroup = document.getElementById("ab-compare-group");
const btnAbOriginal = document.getElementById("btn-ab-original");
const btnAbCleaned = document.getElementById("btn-ab-cleaned");
const selectionReadout = document.getElementById("selection-readout");
const btnToggleSpectral = document.getElementById("btn-toggle-spectral");
const waveViewport = document.getElementById("wave-viewport");
const waveInner = document.getElementById("wave-inner");
const waveformCanvas = document.getElementById("waveform-canvas");
const waveformCtx = waveformCanvas.getContext("2d");
const spectralWrap = document.getElementById("spectral-wrap");
const spectralCanvas = document.getElementById("spectral-canvas");
const spectralCtx = spectralCanvas.getContext("2d");

// Quick edits
const editTrim = document.getElementById("edit-trim");
const editDelete = document.getElementById("edit-delete");
const editSilence = document.getElementById("edit-silence");
const editSelectAll = document.getElementById("edit-select-all");
const editClearSel = document.getElementById("edit-clear-sel");
const selectionRangeForm = document.getElementById("selection-range-form");
const selStartInput = document.getElementById("sel-start-input");
const selEndInput = document.getElementById("sel-end-input");

// Noise Reduction (Process)
const nrProcessToggle = document.getElementById("nr-process-toggle");
const btnCapturePrint = document.getElementById("btn-capture-print");
const btnAutoPickNoise = document.getElementById("btn-auto-pick-noise");
const noisePrintStatus = document.getElementById("noise-print-status");
const sliderNrPercent = document.getElementById("slider-nr-percent");
const valNrPercent = document.getElementById("val-nr-percent");
const sliderNrDb = document.getElementById("slider-nr-db");
const valNrDb = document.getElementById("val-nr-db");
const sliderRoomTone = document.getElementById("slider-room-tone");
const valRoomTone = document.getElementById("val-room-tone");
const btnApplyNr = document.getElementById("btn-apply-nr");
const spinnerNr = document.getElementById("spinner-nr");
const nrProgressBox = document.getElementById("nr-progress-box");
const nrProgressText = document.getElementById("nr-progress-text");
const nrProgressTrack = document.getElementById("nr-progress-track");
const nrProgressBar = document.getElementById("nr-progress-bar");
const btnCancelNr = document.getElementById("btn-cancel-nr");
const btnRnnoiseClean = document.getElementById("btn-rnnoise-clean");
const spinnerAi = document.getElementById("spinner-ai");

// AI Noise, Echo & Reverb Remover
const aiNoiseToggle = document.getElementById("ai-noise-toggle");
const sliderAiNoise = document.getElementById("slider-ai-noise");
const valAiNoise = document.getElementById("val-ai-noise");
const aiBgVoiceToggle = document.getElementById("ai-bgvoice-toggle");
const sliderAiBgVoice = document.getElementById("slider-ai-bgvoice");
const valAiBgVoice = document.getElementById("val-ai-bgvoice");
const aiDetailToggle = document.getElementById("ai-detail-toggle");
const sliderAiDetail = document.getElementById("slider-ai-detail");
const valAiDetail = document.getElementById("val-ai-detail");
const aiEnhanceToggle = document.getElementById("ai-enhance-toggle");
const sliderAiEnhance = document.getElementById("slider-ai-enhance");
const valAiEnhance = document.getElementById("val-ai-enhance");
const aiEchoToggle = document.getElementById("ai-echo-toggle");
const sliderAiEcho = document.getElementById("slider-ai-echo");
const valAiEcho = document.getElementById("val-ai-echo");
const aiReverbToggle = document.getElementById("ai-reverb-toggle");
const sliderAiReverb = document.getElementById("slider-ai-reverb");
const valAiReverb = document.getElementById("val-ai-reverb");
const btnAiCleanAll = document.getElementById("btn-ai-clean-all");
const spinnerAiAll = document.getElementById("spinner-ai-all");
const aiProgressBox = document.getElementById("ai-progress-box");
const aiProgressText = document.getElementById("ai-progress-text");
const aiProgressTrack = document.getElementById("ai-progress-track");
const aiProgressBar = document.getElementById("ai-progress-bar");
const btnCancelAi = document.getElementById("btn-cancel-ai");

// Effects Rack & Export
const effectsRackList = document.getElementById("effects-rack-list");
const rackStatusSub = document.getElementById("rack-status-sub");
const btnPresetZeroNoise = document.getElementById("btn-preset-zero-noise");
const btnPresetFan = document.getElementById("btn-preset-fan");
const btnPresetAudiolab = document.getElementById("btn-preset-audiolab");
const btnPresetPure = document.getElementById("btn-preset-pure");
const btnPresetNarration = document.getElementById("btn-preset-narration");
const btnResetRack = document.getElementById("btn-reset-rack");
const loudnessTargetBadge = document.getElementById("loudness-target-badge");
const loudnessTargetText = document.getElementById("loudness-target-text");
const btnExportWav = document.getElementById("btn-export-wav");
const spinnerExport = document.getElementById("spinner-export");

/* -------------------------------------------------------------------------- */
/* Studio State                                                               */
/* -------------------------------------------------------------------------- */

const engine = new StudioPlaybackEngine();
const MAX_HISTORY = 15;
const ZOOM_STEPS = [1, 1.5, 2, 3, 4, 6, 8];

let previewPanel = null;

let currentBuffer = null;
let originalLoadedBuffer = null;
let cleanedBufferRef = null;
let activeAbVersion = "original"; // "original" | "cleaned"
let currentTrackName = "Untitled.wav";
let undoStack = [];
let redoStack = [];
let zoomIndex = 0;
let selection = null; // { start, end } in seconds
let noisePrint = null;
let nrEnabled = true;
let nrApplied = false;
let nrPercent = STUDIO_ZERO_NOISE_NR.reductionPercent;
let nrReduceDb = STUDIO_ZERO_NOISE_NR.reduceByDb;
let roomTonePercent = STUDIO_ZERO_NOISE_NR.roomTonePercent;
let preHighpassHz = STUDIO_ZERO_NOISE_NR.preHighpassHz;
let activeResidualFloorDb = STUDIO_ZERO_NOISE_NR.residualFloorDb;
let activeHfTemporalSmooth = STUDIO_ZERO_NOISE_NR.hfTemporalSmooth;
let activeAlphaOverride = STUDIO_ZERO_NOISE_NR.alphaOverride;
let activeSpectralFloorBeta = STUDIO_ZERO_NOISE_NR.spectralFloorBeta;
let activeContinuousAlpha = STUDIO_ZERO_NOISE_NR.continuousActiveAlpha;
let preHpBakedIn = false;
let activeFanMode = true;
let aiNoiseEnabled = true;
let aiNoiseStrength = 88;
let aiBgVoiceEnabled = STUDIO_ZERO_NOISE_NR.bgVoiceEnabled;
let aiBgVoiceStrength = STUDIO_ZERO_NOISE_NR.bgVoiceStrength;
let aiDetailEnabled = STUDIO_ZERO_NOISE_NR.vocalDetailEnabled;
let aiDetailStrength = STUDIO_ZERO_NOISE_NR.vocalDetailStrength;
let aiEnhanceEnabled = STUDIO_ZERO_NOISE_NR.studioEnhanceEnabled;
let aiEnhanceStrength = STUDIO_ZERO_NOISE_NR.studioEnhanceStrength;
let aiEchoEnabled = STUDIO_ZERO_NOISE_NR.echoEnabled;
let aiEchoStrength = STUDIO_ZERO_NOISE_NR.echoStrength;
let aiReverbEnabled = STUDIO_ZERO_NOISE_NR.reverbEnabled;
let aiReverbStrength = STUDIO_ZERO_NOISE_NR.reverbStrength;
let showSpectral = false;
let cachedSpectrogram = null;
let cachedSpectrogramBufferRef = null;
let effectsRack = createStudioZeroNoiseRack();
let activeTargetLufs = STUDIO_ZERO_NOISE_NR.targetLufs; // -14.0 LUFS default (Studio Narration Zero Noise)
let playheadRafId = null;
let toastTimerId = null;
let announceTimerId = null;
let sliderAnnounceTimerId = null;

// Pre-warm RNNoise WASM quietly
loadWorkletRnnoiseWasmBinary().catch(() => {});
loadOfflineRnnoiseModule().catch(() => {});

/* -------------------------------------------------------------------------- */
/* Utility Helpers                                                            */
/* -------------------------------------------------------------------------- */

function formatTimecode(sec) {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const mins = String(Math.floor(safe / 60)).padStart(2, "0");
  const secs = String(Math.floor(safe % 60)).padStart(2, "0");
  const ms = String(Math.floor((safe % 1) * 1000)).padStart(3, "0");
  return `${mins}:${secs}.${ms}`;
}

function formatClock(sec) {
  const safe = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
  const mins = String(Math.floor(safe / 60)).padStart(2, "0");
  const secs = String(safe % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

function updateSliderFill(el) {
  const min = Number(el.min);
  const max = Number(el.max);
  const val = Number(el.value);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  el.style.setProperty("--slider-pct", `${pct}%`);
}

function announce(message) {
  if (!srAnnouncer || !message) return;
  if (announceTimerId) clearTimeout(announceTimerId);
  srAnnouncer.textContent = "";
  announceTimerId = setTimeout(() => {
    srAnnouncer.textContent = message;
  }, 25);
}

function announceSliderDebounced(label, spokenValue) {
  if (sliderAnnounceTimerId) clearTimeout(sliderAnnounceTimerId);
  sliderAnnounceTimerId = setTimeout(() => {
    announce(`${label}: ${spokenValue}`);
  }, 320);
}

function updateTrackSrSummary() {
  if (!trackSrSummary) return;
  if (!currentBuffer) {
    trackSrSummary.textContent = "No audio loaded.";
    return;
  }
  const khz = (currentBuffer.sampleRate / 1000).toFixed(1);
  const ch = currentBuffer.numberOfChannels === 1 ? "mono" : `${currentBuffer.numberOfChannels} channels`;
  const dur = currentBuffer.duration.toFixed(1);
  const state = engine.isPlaying ? "playing" : "paused";
  const pos = engine.getPlayhead().toFixed(1);
  const versionText = cleanedBufferRef
    ? ` Viewing ${activeAbVersion === "cleaned" ? "Cleaned" : "Original"} version.`
    : "";
  const selText = hasValidSelection()
    ? ` Selected region from ${selection.start.toFixed(1)} to ${selection.end.toFixed(1)} seconds.`
    : " No region selected.";
  trackSrSummary.textContent = `Loaded ${currentTrackName}, duration ${dur} seconds, ${khz} kilohertz ${ch}. Current state: ${state} at ${pos} seconds.${versionText}${selText}`;
}

function showToast(message, durationMs = 2800, { skipAnnounce = false } = {}) {
  studioError.hidden = true;
  studioToast.textContent = message;
  studioToast.hidden = false;
  if (!skipAnnounce) announce(message);
  if (toastTimerId) clearTimeout(toastTimerId);
  if (durationMs > 0) {
    toastTimerId = setTimeout(() => {
      studioToast.hidden = true;
    }, durationMs);
  }
}

function showError(message) {
  if (!message) {
    studioError.hidden = true;
    studioError.textContent = "";
    return;
  }
  studioToast.hidden = true;
  studioError.textContent = message;
  studioError.hidden = false;
  announce(message);
}

function hasValidSelection() {
  return Boolean(selection && selection.end - selection.start >= 0.03);
}

function cloneAudioBuffer(ctx, buf) {
  const copy = ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    copy.getChannelData(c).set(buf.getChannelData(c));
  }
  return copy;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/* -------------------------------------------------------------------------- */
/* Source Drawer & Tabs                                                       */
/* -------------------------------------------------------------------------- */

function setSourceTab(tab, focusTab = false) {
  const isUpload = tab === "upload";
  srcTabUpload.classList.toggle("is-active", isUpload);
  srcTabUpload.setAttribute("aria-selected", String(isUpload));
  srcTabUpload.setAttribute("tabindex", isUpload ? "0" : "-1");
  srcPanelUpload.hidden = !isUpload;

  srcTabRecord.classList.toggle("is-active", !isUpload);
  srcTabRecord.setAttribute("aria-selected", String(!isUpload));
  srcTabRecord.setAttribute("tabindex", !isUpload ? "0" : "-1");
  srcPanelRecord.hidden = isUpload;

  if (focusTab) {
    (isUpload ? srcTabUpload : srcTabRecord).focus();
  }
}

function openDrawer(tab) {
  setSourceTab(tab, true);
  sourceDrawer.hidden = false;
  btnCloseDrawer.hidden = !currentBuffer;
}

srcTabUpload.addEventListener("click", () => setSourceTab("upload"));
srcTabRecord.addEventListener("click", () => setSourceTab("record"));

[srcTabUpload, srcTabRecord].forEach((tabEl, idx, list) => {
  tabEl.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const next = idx === 0 ? "record" : "upload";
      setSourceTab(next, true);
    } else if (e.key === "Home") {
      e.preventDefault();
      setSourceTab("upload", true);
    } else if (e.key === "End") {
      e.preventDefault();
      setSourceTab("record", true);
    }
  });
});

btnOpenUpload.addEventListener("click", () => openDrawer("upload"));
btnOpenRecord.addEventListener("click", () => openDrawer("record"));
btnCloseDrawer.addEventListener("click", () => {
  sourceDrawer.hidden = true;
  if (btnOpenUpload) btnOpenUpload.focus();
});

/* -------------------------------------------------------------------------- */
/* Undo / Redo & Loading Audio Buffers                                        */
/* -------------------------------------------------------------------------- */

function updateHistoryButtons() {
  btnUndo.disabled = undoStack.length === 0;
  btnRedo.disabled = redoStack.length === 0;
}

function pushUndoSnapshot() {
  if (!currentBuffer) return;
  const ctx = engine.ensureContext();
  undoStack.push({
    buffer: cloneAudioBuffer(ctx, currentBuffer),
    selection: selection ? { ...selection } : null,
  });
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack = [];
  updateHistoryButtons();
}

function updateAbToggleUI() {
  if (!abCompareGroup) return;
  const showAb = Boolean(originalLoadedBuffer && cleanedBufferRef);
  abCompareGroup.hidden = !showAb;
  if (!showAb) return;
  const isCleaned = activeAbVersion === "cleaned";
  btnAbOriginal.classList.toggle("is-active", !isCleaned);
  btnAbOriginal.setAttribute("aria-pressed", String(!isCleaned));
  btnAbCleaned.classList.toggle("is-active", isCleaned);
  btnAbCleaned.setAttribute("aria-pressed", String(isCleaned));
}

if (btnAbOriginal) {
  btnAbOriginal.addEventListener("click", () => {
    if (!originalLoadedBuffer || activeAbVersion === "original") return;
    activeAbVersion = "original";
    applyBuffer(originalLoadedBuffer, { preserveSelection: true });
    updateAbToggleUI();
    showToast("Switched to Original audio");
  });
}

if (btnAbCleaned) {
  btnAbCleaned.addEventListener("click", () => {
    if (!cleanedBufferRef || activeAbVersion === "cleaned") return;
    activeAbVersion = "cleaned";
    applyBuffer(cleanedBufferRef, { preserveSelection: true });
    updateAbToggleUI();
    showToast("Switched to Cleaned audio");
  });
}

function applyBuffer(nextBuffer, { resetHistory = false, name = null, preserveSelection = false } = {}) {
  currentBuffer = nextBuffer;
  if (name) currentTrackName = name;
  if (resetHistory) {
    undoStack = [];
    redoStack = [];
    noisePrint = null;
    nrEnabled = true;
    nrApplied = false;
    preHpBakedIn = false;
    originalLoadedBuffer = cloneAudioBuffer(engine.ensureContext(), nextBuffer);
    cleanedBufferRef = null;
    activeAbVersion = "original";
    nrProcessToggle.classList.add("is-on");
    nrProcessToggle.setAttribute("aria-checked", "true");
    nrProcessToggle.disabled = true;
    btnApplyNr.disabled = true;
    noisePrintStatus.textContent =
      "Highlight a quiet noisy section on the waveform and click Capture Noise Print.";
    noisePrintStatus.classList.remove("has-print");
    zoomIndex = 0;
  }

  if (!preserveSelection) {
    selection = null;
  } else if (selection) {
    selection.start = Math.max(0, Math.min(selection.start, currentBuffer.duration));
    selection.end = Math.max(0, Math.min(selection.end, currentBuffer.duration));
    if (selection.end - selection.start < 0.03) selection = null;
  }

  cachedSpectrogram = null;
  cachedSpectrogramBufferRef = null;

  engine.setRack(effectsRack);
  engine.setSelection(selection);
  engine.setBuffer(currentBuffer, { preservePlayhead: !resetHistory });

  // Reveal Studio panels & collapse drawer cleanly on new audio load
  editorWorkspace.hidden = false;
  studioPanels.hidden = false;
  if (resetHistory) {
    sourceDrawer.hidden = true;
  }
  btnCloseDrawer.hidden = false;

  // Enable transport
  transportPlay.disabled = false;
  transportStop.disabled = false;
  transportLoop.disabled = false;
  zoomInBtn.disabled = false;
  zoomOutBtn.disabled = false;

  // Enable Simple Mode Steps 2 & 3
  if (btnSimpleClean) btnSimpleClean.disabled = Boolean(activeProcessingAbort);
  if (btnSimpleCompare) btnSimpleCompare.disabled = false;
  if (btnSimpleDownload) btnSimpleDownload.disabled = false;
  if (simpleModeStatus && resetHistory) {
    simpleModeStatus.textContent = `Loaded "${currentTrackName}". Press Step 2 (or C) to clean automatically.`;
  }

  updateTrackHeader();
  updateAbToggleUI();
  updateSelectionUI();
  updateHistoryButtons();
  updateTimecodeDisplay();
  updateTrackSrSummary();
  renderCanvases();
  if (previewPanel) {
    previewPanel.scheduleRefresh(resetHistory ? 80 : 140);
  }
}

function updateTrackHeader() {
  if (!currentBuffer) return;
  trackNameEl.textContent = currentTrackName;
  const khz = (currentBuffer.sampleRate / 1000).toFixed(1);
  const ch = currentBuffer.numberOfChannels === 1 ? "Mono" : `${currentBuffer.numberOfChannels}ch`;
  trackSpecsEl.textContent = `${khz} kHz • ${ch} • ${formatTimecode(currentBuffer.duration)}`;
  timecodeTotal.textContent = formatTimecode(currentBuffer.duration);
}

function updateSelectionUI() {
  const valid = hasValidSelection();
  editTrim.disabled = !valid;
  editDelete.disabled = !valid;
  editSilence.disabled = !valid;
  editClearSel.disabled = !valid;
  btnCapturePrint.disabled = !valid;
  if (btnAutoPickNoise) btnAutoPickNoise.disabled = !currentBuffer;
  if (editSelectAll) editSelectAll.disabled = !currentBuffer;

  if (valid) {
    selectionReadout.textContent = `Sel: ${formatTimecode(selection.start)} – ${formatTimecode(selection.end)}`;
    selectionReadout.hidden = false;
    if (selStartInput && document.activeElement !== selStartInput) {
      selStartInput.value = formatTimecode(selection.start);
    }
    if (selEndInput && document.activeElement !== selEndInput) {
      selEndInput.value = formatTimecode(selection.end);
    }
  } else {
    selectionReadout.hidden = true;
    if (selStartInput && document.activeElement !== selStartInput) {
      selStartInput.value = "";
    }
    if (selEndInput && document.activeElement !== selEndInput) {
      selEndInput.value = "";
    }
  }
  updateTrackSrSummary();
}

function updateTimecodeDisplay() {
  const pos = engine.getPlayhead();
  timecodeCurrent.textContent = formatTimecode(pos);
}

function setPlayButtonState(playing) {
  iconPlay.hidden = playing;
  iconPause.hidden = !playing;
  transportPlay.setAttribute("aria-label", playing ? "Pause audio" : "Play audio");
  updateTrackSrSummary();
}

function undo() {
  if (undoStack.length === 0 || !currentBuffer) return;
  const ctx = engine.ensureContext();
  redoStack.push({
    buffer: cloneAudioBuffer(ctx, currentBuffer),
    selection: selection ? { ...selection } : null,
  });
  const snap = undoStack.pop();
  selection = snap.selection;
  applyBuffer(snap.buffer, { preserveSelection: true });
  showToast("Undid last edit");
}

function redo() {
  if (redoStack.length === 0 || !currentBuffer) return;
  const ctx = engine.ensureContext();
  undoStack.push({
    buffer: cloneAudioBuffer(ctx, currentBuffer),
    selection: selection ? { ...selection } : null,
  });
  const snap = redoStack.pop();
  selection = snap.selection;
  applyBuffer(snap.buffer, { preserveSelection: true });
  showToast("Redid edit");
}

btnUndo.addEventListener("click", undo);
btnRedo.addEventListener("click", redo);

/* -------------------------------------------------------------------------- */
/* Loading Files & Sample Test Clips                                          */
/* -------------------------------------------------------------------------- */

async function loadBlobIntoStudio(blob, name) {
  showError("");
  try {
    const buffer = await engine.decodeBlob(blob);
    applyBuffer(buffer, { resetHistory: true, name });
    const secs = buffer.duration.toFixed(1);
    showToast(`Audio file loaded: ${name}, duration ${secs} seconds`);
  } catch (err) {
    console.error("Failed to decode audio:", err);
    showError(
      "Could not decode this audio file. Try a standard audio format (.mp3, .wav, .m4a, .aac, .ogg, .flac, .opus, or .webm)."
    );
  }
}

dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fileInput.click();
  }
});

fileInput.addEventListener("change", () => {
  const file = fileInput.files && fileInput.files[0];
  if (file) loadBlobIntoStudio(file, file.name);
  fileInput.value = "";
});

["dragenter", "dragover"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add("is-dragover");
  });
});

["dragleave", "drop"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove("is-dragover");
  });
});

dropzone.addEventListener("drop", (e) => {
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) loadBlobIntoStudio(file, file.name);
});

sampleChips.forEach((btn) => {
  btn.addEventListener("click", async () => {
    const sampleId = btn.dataset.sample;
    if (!sampleId) return;
    sampleChips.forEach((b) => (b.disabled = true));
    const oldText = btn.textContent;
    btn.textContent = "Generating...";
    try {
      const sampleFile = await generateSampleAudioFile(sampleId);
      await loadBlobIntoStudio(sampleFile, sampleFile.name);
    } catch {
      showError("Could not generate sample audio in this browser.");
    } finally {
      btn.textContent = oldText;
      sampleChips.forEach((b) => (b.disabled = false));
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Transport Controls                                                         */
/* -------------------------------------------------------------------------- */

function startPlayheadAnimation() {
  if (playheadRafId) cancelAnimationFrame(playheadRafId);
  const tick = () => {
    updateTimecodeDisplay();
    drawOverlays();
    if (engine.isPlaying) {
      // Gently keep playhead inside viewport when zoomed in
      if (ZOOM_STEPS[zoomIndex] > 1 && currentBuffer) {
        const w = waveInner.clientWidth;
        const px = (engine.getPlayhead() / currentBuffer.duration) * w;
        const left = waveViewport.scrollLeft;
        const viewW = waveViewport.clientWidth;
        if (px > left + viewW - 24 || px < left) {
          waveViewport.scrollLeft = Math.max(0, px - viewW * 0.25);
        }
      }
      playheadRafId = requestAnimationFrame(tick);
    } else {
      playheadRafId = null;
    }
  };
  playheadRafId = requestAnimationFrame(tick);
}

engine.onEnded = () => {
  setPlayButtonState(false);
  updateTimecodeDisplay();
  renderCanvases();
};

async function togglePlayPause() {
  if (!currentBuffer) return;
  if (previewPanel && previewPanel.isPlaying()) {
    previewPanel.stop();
  }
  if (engine.isPlaying) {
    engine.pause();
    setPlayButtonState(false);
    updateTimecodeDisplay();
    renderCanvases();
    announce("Playback paused");
  } else {
    await engine.play();
    setPlayButtonState(true);
    startPlayheadAnimation();
    announce("Playing audio");
  }
}

transportPlay.addEventListener("click", togglePlayPause);

transportStop.addEventListener("click", () => {
  if (!currentBuffer) return;
  engine.stop();
  setPlayButtonState(false);
  updateTimecodeDisplay();
  renderCanvases();
  announce("Playback stopped");
});

transportLoop.addEventListener("click", () => {
  const next = !engine.loopEnabled;
  engine.setLoop(next);
  transportLoop.classList.toggle("is-active", next);
  transportLoop.setAttribute("aria-pressed", String(next));
  showToast(next ? "Loop enabled" : "Loop disabled", 1500);
});

transportRecord.addEventListener("click", () => {
  if (isRecording) {
    stopRecording();
    return;
  }
  openDrawer("record");
  startRecording();
});

function setZoom(nextIdx) {
  zoomIndex = Math.max(0, Math.min(ZOOM_STEPS.length - 1, nextIdx));
  zoomLabel.textContent = `${ZOOM_STEPS[zoomIndex]}x`;
  zoomOutBtn.disabled = !currentBuffer || zoomIndex === 0;
  zoomInBtn.disabled = !currentBuffer || zoomIndex === ZOOM_STEPS.length - 1;
  renderCanvases();
}

zoomInBtn.addEventListener("click", () => setZoom(zoomIndex + 1));
zoomOutBtn.addEventListener("click", () => setZoom(zoomIndex - 1));

// Keyboard shortcuts (ignore when typing inside inputs/textareas/selects)
window.addEventListener("keydown", (e) => {
  const target = e.target;
  const tag = (target && target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (target && target.isContentEditable)) {
    return;
  }

  const key = (e.key || "").toLowerCase();
  const modalOpen = Boolean(guideModal && !guideModal.hidden);

  // Ctrl/Cmd shortcuts
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (key === "a" && currentBuffer && !modalOpen) {
      e.preventDefault();
      selectAllAudio();
    } else if (key === "z") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (key === "y") {
      e.preventDefault();
      redo();
    }
    return;
  }

  if (e.altKey) return;

  // Guide modal open shortcut (G or ?)
  if ((key === "g" || e.key === "?") && !modalOpen) {
    e.preventDefault();
    openGuideModal();
    return;
  }

  if (modalOpen) return;

  // Space: Play / Pause current Preview audio (do not hijack focused buttons)
  if (e.code === "Space" && currentBuffer && tag !== "BUTTON") {
    e.preventDefault();
    if (previewPanel) {
      previewPanel.togglePlayPause();
    } else {
      togglePlayPause();
    }
  } else if (key === "a" && currentBuffer) {
    e.preventDefault();
    handleCompareToggle();
  } else if (key === "c" && currentBuffer) {
    e.preventDefault();
    runSimpleAutoClean();
  } else if (key === "d" && currentBuffer) {
    e.preventDefault();
    exportCleanWav();
  }
});

/* -------------------------------------------------------------------------- */
/* Waveform & Spectral Frequency Display Rendering                            */
/* -------------------------------------------------------------------------- */

function getCanvasLogicalWidth() {
  const base = Math.max(300, waveViewport.clientWidth || 720);
  return Math.round(base * ZOOM_STEPS[zoomIndex]);
}

function getSpectrogramColor(norm) {
  // Charcoal -> deep teal -> cyan (#00D4B4) -> amber -> bright peak (no violet)
  if (norm < 0.22) {
    const t = norm / 0.22;
    return [
      Math.round(14 - t * 5),
      Math.round(14 + t * 40),
      Math.round(16 + t * 40),
    ];
  }
  if (norm < 0.5) {
    const t = (norm - 0.22) / 0.28;
    return [
      Math.round(9 - t * 9),
      Math.round(54 + t * 158),
      Math.round(56 + t * 124),
    ];
  }
  if (norm < 0.78) {
    const t = (norm - 0.5) / 0.28;
    return [
      Math.round(0 + t * 245),
      Math.round(212 - t * 54),
      Math.round(180 - t * 169),
    ];
  }
  const t = (norm - 0.78) / 0.22;
  return [
    Math.round(245 + t * 9),
    Math.round(158 + t * 85),
    Math.round(11 + t * 188),
  ];
}

function renderSpectrogramCanvas(width) {
  if (!showSpectral || !currentBuffer) return;
  const height = 128;
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  spectralCanvas.width = Math.round(width * dpr);
  spectralCanvas.height = Math.round(height * dpr);
  spectralCanvas.style.width = `${width}px`;
  spectralCanvas.style.height = `${height}px`;

  // Cache STFT matrix per buffer so zoom/scrubbing stays snappy
  if (!cachedSpectrogram || cachedSpectrogramBufferRef !== currentBuffer) {
    const cols = Math.min(480, Math.max(160, Math.round(currentBuffer.duration * 60)));
    cachedSpectrogram = computeSpectrogram(currentBuffer, cols, 64);
    cachedSpectrogramBufferRef = currentBuffer;
  }

  const { numColumns, numBands, matrix } = cachedSpectrogram;
  const off = document.createElement("canvas");
  off.width = numColumns;
  off.height = numBands;
  const offCtx = off.getContext("2d");
  const img = offCtx.createImageData(numColumns, numBands);
  const px = img.data;

  for (let x = 0; x < numColumns; x++) {
    for (let b = 0; b < numBands; b++) {
      const y = numBands - 1 - b; // high freq at top, low freq at bottom
      const norm = matrix[x * numBands + b];
      const [r, g, bl] = getSpectrogramColor(norm);
      const idx = (y * numColumns + x) * 4;
      px[idx] = r;
      px[idx + 1] = g;
      px[idx + 2] = bl;
      px[idx + 3] = 255;
    }
  }
  offCtx.putImageData(img, 0, 0);

  spectralCtx.save();
  spectralCtx.scale(dpr, dpr);
  spectralCtx.imageSmoothingEnabled = true;
  spectralCtx.drawImage(off, 0, 0, width, height);
  spectralCtx.restore();

  drawOverlayOnCanvas(spectralCtx, width, height, 0);
}

function drawOverlayOnCanvas(ctx, width, height, topOffset = 22) {
  if (!currentBuffer) return;
  const dur = currentBuffer.duration;
  if (dur <= 0) return;

  // Captured Noise Print subtle cyan highlight strip
  if (noisePrint) {
    const nx0 = (noisePrint.startSec / dur) * width;
    const nx1 = (noisePrint.endSec / dur) * width;
    ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
    ctx.fillRect(nx0, topOffset, Math.max(2, nx1 - nx0), height - topOffset);
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(nx0, height - 3, Math.max(2, nx1 - nx0), 3);
  }

  // Highlighted selection region
  if (hasValidSelection()) {
    const sx0 = (selection.start / dur) * width;
    const sx1 = (selection.end / dur) * width;
    ctx.fillStyle = "rgba(0, 212, 180, 0.2)";
    ctx.fillRect(sx0, topOffset, Math.max(2, sx1 - sx0), height - topOffset);

    ctx.fillStyle = "#00d4b4";
    ctx.fillRect(sx0, topOffset, 2, height - topOffset);
    ctx.fillRect(sx1 - 2, topOffset, 2, height - topOffset);
  }

  // Playhead needle
  const playX = (engine.getPlayhead() / dur) * width;
  ctx.fillStyle = "#f4f4f5";
  ctx.fillRect(Math.round(playX) - 1, 0, 2, height);

  if (topOffset > 0) {
    ctx.beginPath();
    ctx.moveTo(playX - 6, 0);
    ctx.lineTo(playX + 6, 0);
    ctx.lineTo(playX, 9);
    ctx.closePath();
    ctx.fillStyle = "#67f5dc";
    ctx.fill();
  }
}

let cachedWavePeaks = null;
let cachedWaveWidth = 0;
let cachedWaveBufferRef = null;

function renderWaveformCanvas(width) {
  if (!currentBuffer) return;
  const height = 176;
  const rulerH = 22;
  const bodyH = height - rulerH;
  const centerY = rulerH + bodyH / 2;
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  waveformCanvas.width = Math.round(width * dpr);
  waveformCanvas.height = Math.round(height * dpr);
  waveformCanvas.style.width = `${width}px`;
  waveformCanvas.style.height = `${height}px`;

  waveformCtx.save();
  waveformCtx.scale(dpr, dpr);

  // Background
  waveformCtx.fillStyle = "#111114";
  waveformCtx.fillRect(0, 0, width, height);

  // Ruler bar
  waveformCtx.fillStyle = "#18181b";
  waveformCtx.fillRect(0, 0, width, rulerH);
  waveformCtx.fillStyle = "rgba(255,255,255,0.08)";
  waveformCtx.fillRect(0, rulerH - 1, width, 1);

  // Adaptive time ruler ticks
  const dur = currentBuffer.duration;
  const pxPerSec = width / Math.max(0.01, dur);
  const stepOptions = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
  const tickStep =
    stepOptions.find((s) => s * pxPerSec >= 64) || 60;

  waveformCtx.font = '500 10px "JetBrains Mono", monospace';
  waveformCtx.fillStyle = "#8a8aa3";
  waveformCtx.textBaseline = "middle";

  for (let t = 0; t <= dur + 0.001; t += tickStep) {
    const x = Math.round((t / dur) * width);
    waveformCtx.fillStyle = "rgba(255,255,255,0.12)";
    waveformCtx.fillRect(x, rulerH - 6, 1, 6);
    waveformCtx.fillStyle = "rgba(255,255,255,0.04)";
    waveformCtx.fillRect(x, rulerH, 1, bodyH);
    if (x < width - 38) {
      waveformCtx.fillStyle = "#8e8ea8";
      const label =
        tickStep < 1
          ? `${t.toFixed(1)}s`
          : formatClock(t);
      waveformCtx.fillText(label, x + 4, rulerH / 2);
    }
  }

  // Center zero-crossing guideline
  waveformCtx.fillStyle = "rgba(255,255,255,0.07)";
  waveformCtx.fillRect(0, Math.round(centerY), width, 1);

  // Recompute peaks when buffer or zoom width changes
  if (
    !cachedWavePeaks ||
    cachedWaveBufferRef !== currentBuffer ||
    cachedWaveWidth !== width
  ) {
    const numSamples = currentBuffer.length;
    const ch0 = currentBuffer.getChannelData(0);
    const ch1 =
      currentBuffer.numberOfChannels > 1
        ? currentBuffer.getChannelData(1)
        : null;
    const peaks = new Float32Array(width);
    const block = Math.max(1, numSamples / width);
    for (let x = 0; x < width; x++) {
      const start = Math.floor(x * block);
      const end = Math.min(numSamples, Math.ceil((x + 1) * block));
      // Downsampled min/max peaks per pixel (max 24 samples per column)
      const stride = Math.max(1, Math.floor((end - start) / 24));
      let minVal = 0;
      let maxVal = 0;
      for (let i = start; i < end; i += stride) {
        const s = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
        if (s < minVal) minVal = s;
        if (s > maxVal) maxVal = s;
      }
      peaks[x] = Math.min(1, Math.max(-minVal, maxVal));
    }
    cachedWavePeaks = peaks;
    cachedWaveWidth = width;
    cachedWaveBufferRef = currentBuffer;
  }

  // Draw crisp dual-tone cyan waveform
  const maxHalfH = bodyH * 0.45;
  const grad = waveformCtx.createLinearGradient(0, rulerH, 0, height);
  grad.addColorStop(0, "#67f5dc");
  grad.addColorStop(0.5, "#00d4b4");
  grad.addColorStop(1, "#67f5dc");
  waveformCtx.fillStyle = grad;

  for (let x = 0; x < width; x++) {
    const h = Math.max(1.5, cachedWavePeaks[x] * maxHalfH);
    waveformCtx.fillRect(x, centerY - h, 1, h * 2);
  }

  drawOverlayOnCanvas(waveformCtx, width, height, rulerH);
  waveformCtx.restore();
}

function renderCanvases() {
  if (!currentBuffer) return;
  const width = getCanvasLogicalWidth();
  waveInner.style.width = `${width}px`;
  renderWaveformCanvas(width);
  if (showSpectral) {
    renderSpectrogramCanvas(width);
  }
}

function drawOverlays() {
  renderCanvases();
}

btnToggleSpectral.addEventListener("click", () => {
  showSpectral = !showSpectral;
  btnToggleSpectral.classList.toggle("is-active", showSpectral);
  btnToggleSpectral.setAttribute("aria-pressed", String(showSpectral));
  spectralWrap.hidden = !showSpectral;
  renderCanvases();
});

window.addEventListener("resize", () => {
  if (currentBuffer) renderCanvases();
});

/* -------------------------------------------------------------------------- */
/* Interactive Scrubbing & Region Selection (Mouse + Touch Pointer Events)    */
/* -------------------------------------------------------------------------- */

let dragState = null; // { mode: 'new'|'start'|'end', anchorSec, startX, moved }

function pointerToTimeSec(canvasEl, clientX) {
  const rect = canvasEl.getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  return frac * currentBuffer.duration;
}

function attachCanvasPointerHandlers(canvasEl) {
  canvasEl.addEventListener("pointerdown", (e) => {
    if (!currentBuffer) return;
    canvasEl.setPointerCapture(e.pointerId);
    const t = pointerToTimeSec(canvasEl, e.clientX);
    const rect = canvasEl.getBoundingClientRect();
    const tolSec = (10 / Math.max(1, rect.width)) * currentBuffer.duration;

    let mode = "new";
    if (hasValidSelection()) {
      if (Math.abs(t - selection.start) <= tolSec) {
        mode = "start";
      } else if (Math.abs(t - selection.end) <= tolSec) {
        mode = "end";
      }
    }

    dragState = {
      mode,
      anchorSec: t,
      startX: e.clientX,
      moved: false,
    };
  });

  canvasEl.addEventListener("pointermove", (e) => {
    if (!dragState || !currentBuffer) return;
    const t = pointerToTimeSec(canvasEl, e.clientX);
    if (Math.abs(e.clientX - dragState.startX) > 4) {
      dragState.moved = true;
    }

    if (dragState.mode === "new" && dragState.moved) {
      selection = {
        start: Math.min(dragState.anchorSec, t),
        end: Math.max(dragState.anchorSec, t),
      };
      engine.setSelection(selection);
      updateSelectionUI();
      renderCanvases();
    } else if (dragState.mode === "start" && selection) {
      selection = {
        start: Math.min(t, selection.end - 0.04),
        end: selection.end,
      };
      engine.setSelection(selection);
      updateSelectionUI();
      renderCanvases();
    } else if (dragState.mode === "end" && selection) {
      selection = {
        start: selection.start,
        end: Math.max(t, selection.start + 0.04),
      };
      engine.setSelection(selection);
      updateSelectionUI();
      renderCanvases();
    }
  });

  const endDrag = (e) => {
    if (!dragState || !currentBuffer) return;
    const t = pointerToTimeSec(canvasEl, e.clientX);
    if (!dragState.moved) {
      // Short click/tap -> seek playhead
      engine.seek(t);
      updateTimecodeDisplay();
      renderCanvases();
    } else if (previewPanel) {
      previewPanel.scheduleRefresh(160);
    }
    dragState = null;
  };

  canvasEl.addEventListener("pointerup", endDrag);
  canvasEl.addEventListener("pointercancel", () => {
    dragState = null;
  });
}

attachCanvasPointerHandlers(waveformCanvas);
attachCanvasPointerHandlers(spectralCanvas);

/* -------------------------------------------------------------------------- */
/* Quick Edit Tools (Trim, Delete, Silence/Mute)                              */
/* -------------------------------------------------------------------------- */

editTrim.addEventListener("click", () => {
  if (!currentBuffer || !hasValidSelection()) return;
  pushUndoSnapshot();
  const next = trimAudioBuffer(
    engine.ensureContext(),
    currentBuffer,
    selection.start,
    selection.end
  );
  selection = null;
  noisePrint = null;
  applyBuffer(next);
  showToast("Trimmed clip to selected region");
});

editDelete.addEventListener("click", () => {
  if (!currentBuffer || !hasValidSelection()) return;
  pushUndoSnapshot();
  const next = deleteAudioRegion(
    engine.ensureContext(),
    currentBuffer,
    selection.start,
    selection.end
  );
  selection = null;
  applyBuffer(next);
  showToast("Deleted selected region");
});

editSilence.addEventListener("click", () => {
  if (!currentBuffer || !hasValidSelection()) return;
  pushUndoSnapshot();
  const next = silenceAudioRegion(
    engine.ensureContext(),
    currentBuffer,
    selection.start,
    selection.end
  );
  applyBuffer(next, { preserveSelection: true });
  showToast("Silenced / muted selected region");
});

function parseTimeInput(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Plain numeric seconds (e.g. "5", "12.5", "0.75")
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }

  // MM:SS(.mmm) or HH:MM:SS(.mmm)
  const parts = trimmed.split(":");
  if (parts.length === 2 || parts.length === 3) {
    if (!parts.every((p, idx) => (idx === parts.length - 1 ? /^\d+(\.\d+)?$/.test(p) : /^\d+$/.test(p)))) {
      return null;
    }
    const nums = parts.map(Number);
    const total =
      parts.length === 2
        ? nums[0] * 60 + nums[1]
        : nums[0] * 3600 + nums[1] * 60 + nums[2];
    return Number.isFinite(total) && total >= 0 ? total : null;
  }

  return null;
}

function selectAllAudio() {
  if (!currentBuffer) return;
  showError("");
  selection = { start: 0, end: currentBuffer.duration };
  engine.setSelection(selection);
  updateSelectionUI();
  renderCanvases();
  if (previewPanel) previewPanel.scheduleRefresh(120);
  showToast(`Full audio selected, from 00:00.000 to ${formatTimecode(currentBuffer.duration)}.`);
}

if (editSelectAll) {
  editSelectAll.addEventListener("click", selectAllAudio);
}

if (selectionRangeForm) {
  selectionRangeForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!currentBuffer) {
      showError("Load or record an audio clip first.");
      return;
    }

    const parsedStart = parseTimeInput(selStartInput.value);
    const parsedEnd = parseTimeInput(selEndInput.value);

    if (parsedStart === null || parsedEnd === null) {
      showError("Enter valid start and end times in seconds or MM:SS format (for example, 00:05 to 00:10).");
      return;
    }

    const start = Math.max(0, Math.min(parsedStart, currentBuffer.duration));
    const end = Math.max(0, Math.min(parsedEnd, currentBuffer.duration));

    if (end - start < 0.03) {
      showError("Selection End must be greater than Selection Start.");
      return;
    }

    showError("");
    selection = { start, end };
    engine.setSelection(selection);
    if (selStartInput) selStartInput.value = formatTimecode(start);
    if (selEndInput) selEndInput.value = formatTimecode(end);
    updateSelectionUI();
    renderCanvases();
    if (previewPanel) previewPanel.scheduleRefresh(120);

    const lengthSec = (end - start).toFixed(2).replace(/\.00$/, "");
    showToast(`Selected region from ${formatTimecode(start)} to ${formatTimecode(end)}, duration ${lengthSec} seconds.`);
  });
}

editClearSel.addEventListener("click", () => {
  selection = null;
  engine.setSelection(null);
  if (selStartInput) selStartInput.value = "";
  if (selEndInput) selEndInput.value = "";
  updateSelectionUI();
  renderCanvases();
  if (previewPanel) previewPanel.scheduleRefresh(120);
  showToast("Selection cleared.");
});

/* -------------------------------------------------------------------------- */
/* Noise Reduction (Capture Noise Print + RNNoise AI Clean)                   */
/* -------------------------------------------------------------------------- */

updateSliderFill(sliderNrPercent);
updateSliderFill(sliderNrDb);
if (sliderRoomTone) updateSliderFill(sliderRoomTone);

sliderNrPercent.addEventListener("input", () => {
  nrPercent = Number(sliderNrPercent.value);
  valNrPercent.textContent = `${nrPercent}%`;
  sliderNrPercent.setAttribute("aria-valuetext", `Noise Reduction: ${nrPercent} percent`);
  nrApplied = false;
  updateSliderFill(sliderNrPercent);
  announceSliderDebounced("Noise Reduction", `${nrPercent} percent`);
  if (previewPanel && noisePrint && nrEnabled) previewPanel.scheduleRefresh(260);
});

sliderNrDb.addEventListener("input", () => {
  nrReduceDb = Number(sliderNrDb.value);
  valNrDb.textContent = `${nrReduceDb} dB`;
  sliderNrDb.setAttribute("aria-valuetext", `Reduce By: ${nrReduceDb} decibels`);
  nrApplied = false;
  updateSliderFill(sliderNrDb);
  announceSliderDebounced("Reduce By", `${nrReduceDb} decibels`);
  if (previewPanel && noisePrint && nrEnabled) previewPanel.scheduleRefresh(260);
});

if (sliderRoomTone) {
  sliderRoomTone.addEventListener("input", () => {
    roomTonePercent = Number(sliderRoomTone.value);
    if (valRoomTone) valRoomTone.textContent = `${roomTonePercent}%`;
    sliderRoomTone.setAttribute(
      "aria-valuetext",
      `Room Tone and Naturalness: ${roomTonePercent} percent`
    );
    nrApplied = false;
    updateSliderFill(sliderRoomTone);
    announceSliderDebounced("Room Tone / Naturalness", `${roomTonePercent} percent`);
    if (previewPanel && noisePrint && nrEnabled) previewPanel.scheduleRefresh(260);
  });
}

function formatNoiseProfileStatus(win, print) {
  const dur = Math.max(0.1, win.durationSec || (win.endSec - win.startSec)).toFixed(1);
  if (win.strategy === "lowest-energy-fallback" || print.usedFallbackWindows) {
    return `Auto-sampled lowest-energy windows (0.4s+ fallback, ${print.rmsDb} dB floor after ${preHighpassHz} Hz HPF, ${print.framesAnalyzed} frames).`;
  }
  return `Auto-sampled ${dur}s quietest noise profile: ${formatTimecode(print.startSec)} – ${formatTimecode(print.endSec)} (${print.rmsDb} dB floor after ${preHighpassHz} Hz HPF, ${print.framesAnalyzed} frames).`;
}

function syncAiControlsUI() {
  const syncOne = (toggleEl, sliderEl, valEl, enabled, strength, labelName) => {
    if (toggleEl) {
      toggleEl.classList.toggle("is-on", enabled);
      toggleEl.setAttribute("aria-checked", String(enabled));
    }
    if (sliderEl) {
      sliderEl.value = String(strength);
      sliderEl.disabled = !enabled;
      sliderEl.setAttribute("aria-valuetext", `${labelName} strength: ${strength} percent`);
      updateSliderFill(sliderEl);
    }
    if (valEl) valEl.textContent = `${strength}%`;
  };
  syncOne(aiNoiseToggle, sliderAiNoise, valAiNoise, aiNoiseEnabled, aiNoiseStrength, "AI Noise Removal");
  syncOne(aiBgVoiceToggle, sliderAiBgVoice, valAiBgVoice, aiBgVoiceEnabled, aiBgVoiceStrength, "Background Voice Removal");
  syncOne(aiEnhanceToggle, sliderAiEnhance, valAiEnhance, aiEnhanceEnabled, aiEnhanceStrength, "Studio Vocal Enhance");
  syncOne(aiDetailToggle, sliderAiDetail, valAiDetail, aiDetailEnabled, aiDetailStrength, "Vocal Detail and Clarity");
  syncOne(aiEchoToggle, sliderAiEcho, valAiEcho, aiEchoEnabled, aiEchoStrength, "Echo Remover");
  syncOne(aiReverbToggle, sliderAiReverb, valAiReverb, aiReverbEnabled, aiReverbStrength, "Reverb Remover");
}

nrProcessToggle.addEventListener("click", () => {
  if (!noisePrint) return;
  nrEnabled = !nrEnabled;
  nrProcessToggle.classList.toggle("is-on", nrEnabled);
  nrProcessToggle.setAttribute("aria-checked", String(nrEnabled));
  btnApplyNr.disabled = !nrEnabled;
  announce(`Noise Reduction Process ${nrEnabled ? "enabled" : "disabled"}`);
  if (previewPanel) previewPanel.scheduleRefresh(100);
});

btnCapturePrint.addEventListener("click", () => {
  if (!currentBuffer || !hasValidSelection()) {
    showError("Drag across a quiet noisy section on the waveform first.");
    return;
  }
  showError("");
  noisePrint = captureNoisePrint(currentBuffer, selection.start, selection.end, {
    preHighpassHz,
  });
  const capNote = noisePrint.wasCapped
    ? " Sampled first 5s for noise print (keeps browser fast)."
    : "";
  noisePrintStatus.textContent = `Captured: ${formatTimecode(noisePrint.startSec)} – ${formatTimecode(noisePrint.endSec)} (${noisePrint.rmsDb} dB floor after ${preHighpassHz} Hz HPF, ${noisePrint.framesAnalyzed} frames).${capNote}`;
  noisePrintStatus.classList.add("has-print");

  nrProcessToggle.disabled = false;
  nrEnabled = true;
  nrApplied = false;
  nrProcessToggle.classList.add("is-on");
  nrProcessToggle.setAttribute("aria-checked", "true");
  btnApplyNr.disabled = false;

  renderCanvases();
  showToast(
    noisePrint.wasCapped
      ? "Sampled first 5s for noise print (keeps browser fast)."
      : "Noise print captured"
  );
  if (previewPanel) previewPanel.scheduleRefresh(80);
});

if (btnAutoPickNoise) {
  btnAutoPickNoise.addEventListener("click", async () => {
    if (!currentBuffer || activeProcessingAbort) return;
    showError("");
    btnAutoPickNoise.disabled = true;
    const oldLabel = btnAutoPickNoise.textContent;
    btnAutoPickNoise.textContent = "Scanning quietest spot…";
    try {
      const win = await findQuietestWindowAsync(currentBuffer, 2.0, {
        minWindowSec: 0.4,
        preHighpassHz,
      });
      selection = { start: win.startSec, end: win.endSec };
      engine.setSelection(selection);
      updateSelectionUI();

      noisePrint = captureNoisePrint(currentBuffer, selection.start, selection.end, {
        preHighpassHz,
        fallbackWindows: win.fallbackWindows,
      });
      noisePrintStatus.textContent = formatNoiseProfileStatus(win, noisePrint);
      noisePrintStatus.classList.add("has-print");

      nrProcessToggle.disabled = false;
      nrEnabled = true;
      nrApplied = false;
      nrProcessToggle.classList.add("is-on");
      nrProcessToggle.setAttribute("aria-checked", "true");
      btnApplyNr.disabled = false;

      renderCanvases();
      showToast(
        win.strategy === "lowest-energy-fallback"
          ? "Auto-sampled lowest-energy noise windows (no long silence found)."
          : `Auto-sampled quietest ${(win.endSec - win.startSec).toFixed(1)}s fan noise profile.`
      );
      if (previewPanel) previewPanel.scheduleRefresh(80);
    } catch (err) {
      console.error("Auto-pick quietest spot failed:", err);
      showError("Could not scan for a quiet noise spot.");
    } finally {
      btnAutoPickNoise.textContent = oldLabel;
      btnAutoPickNoise.disabled = !currentBuffer;
    }
  });
}

let activeProcessingAbort = null;

function formatProgressLabel(prefix, info) {
  const pct = typeof info === "number" ? info : info.percent;
  const done = typeof info === "object" && info.completedFrames ? info.completedFrames : 0;
  const total = typeof info === "object" && info.totalFrames ? info.totalFrames : 0;
  if (total > 0) {
    return `${prefix}… ${pct}% (${done.toLocaleString()} / ${total.toLocaleString()} frames)`;
  }
  return `${prefix}… ${pct}%`;
}

if (btnCancelNr) {
  btnCancelNr.addEventListener("click", () => {
    if (activeProcessingAbort) {
      activeProcessingAbort.abort();
      nrProgressText.textContent = "Cancelling…";
    }
  });
}

btnApplyNr.addEventListener("click", async () => {
  if (!currentBuffer || !noisePrint || activeProcessingAbort) return;
  showError("");
  const controller = new AbortController();
  activeProcessingAbort = controller;

  btnApplyNr.disabled = true;
  btnRnnoiseClean.disabled = true;
  if (btnAiCleanAll) btnAiCleanAll.disabled = true;
  spinnerNr.hidden = false;

  if (nrProgressBox) nrProgressBox.hidden = false;
  if (nrProgressText) nrProgressText.textContent = "Reducing noise… 0%";
  if (nrProgressBar) nrProgressBar.style.width = "0%";
  if (nrProgressTrack) nrProgressTrack.setAttribute("aria-valuenow", "0");

  announce("Processing audio, please wait");
  let lastMilestone = 0;

  try {
    pushUndoSnapshot();
    const cleaned = await applyNoisePrintToBufferAsync(
      engine.ensureContext(),
      currentBuffer,
      noisePrint,
      {
        reductionPercent: nrPercent,
        reduceByDb: nrReduceDb,
        roomTonePercent,
        preHighpassHz,
        fanMode: activeFanMode,
        chunkFrames: 256,
        signal: controller.signal,
        onProgress: (info) => {
          const pct = typeof info === "number" ? info : info.percent;
          if (nrProgressText) {
            nrProgressText.textContent = formatProgressLabel("Reducing noise", info);
          }
          if (nrProgressBar) nrProgressBar.style.width = `${pct}%`;
          if (nrProgressTrack) nrProgressTrack.setAttribute("aria-valuenow", String(pct));
          if (pct >= lastMilestone + 25 && pct < 100) {
            lastMilestone = Math.floor(pct / 25) * 25;
            announce(`${lastMilestone}%`);
          }
        },
      }
    );
    cleanedBufferRef = cloneAudioBuffer(engine.ensureContext(), cleaned);
    activeAbVersion = "cleaned";
    preHpBakedIn = preHighpassHz > 0;
    // Single redraw of main waveform & preview canvases after processing completes
    applyBuffer(cleaned, { preserveSelection: true });
    nrApplied = true;
    announce("Done. Audio cleaned and ready to export");
    showToast("Audio cleaned and ready to export", 3000, { skipAnnounce: true });
  } catch (err) {
    if (err && err.name === "AbortError") {
      if (undoStack.length > 0) {
        undoStack.pop();
        updateHistoryButtons();
      }
      showToast("Noise reduction cancelled.");
    } else {
      console.error("Noise print reduction failed:", err);
      showError("Failed to apply noise reduction.");
    }
  } finally {
    activeProcessingAbort = null;
    spinnerNr.hidden = true;
    if (nrProgressBox) nrProgressBox.hidden = true;
    btnApplyNr.disabled = !noisePrint || !nrEnabled;
    btnRnnoiseClean.disabled = false;
    if (btnAiCleanAll) btnAiCleanAll.disabled = false;
  }
});

btnRnnoiseClean.addEventListener("click", async () => {
  if (!currentBuffer || activeProcessingAbort) return;
  showError("");
  const controller = new AbortController();
  activeProcessingAbort = controller;

  btnRnnoiseClean.disabled = true;
  btnApplyNr.disabled = true;
  if (btnAiCleanAll) btnAiCleanAll.disabled = true;
  spinnerAi.hidden = false;

  if (nrProgressBox) nrProgressBox.hidden = false;
  if (nrProgressText) nrProgressText.textContent = "RNNoise AI cleaning… 0%";
  if (nrProgressBar) nrProgressBar.style.width = "0%";
  if (nrProgressTrack) nrProgressTrack.setAttribute("aria-valuenow", "0");

  announce("Processing audio with RNNoise AI, please wait");
  let lastMilestone = 0;

  try {
    pushUndoSnapshot();
    const cleaned = await denoiseAudioBufferWithRnnoiseAsync(currentBuffer, "medium", {
      batchFrames: 256,
      signal: controller.signal,
      onProgress: (info) => {
        const pct = typeof info === "number" ? info : info.percent;
        if (nrProgressText) {
          nrProgressText.textContent = formatProgressLabel("RNNoise AI cleaning", info);
        }
        if (nrProgressBar) nrProgressBar.style.width = `${pct}%`;
        if (nrProgressTrack) nrProgressTrack.setAttribute("aria-valuenow", String(pct));
        if (pct >= lastMilestone + 25 && pct < 100) {
          lastMilestone = Math.floor(pct / 25) * 25;
          announce(`${lastMilestone}%`);
        }
      },
    });
    cleanedBufferRef = cloneAudioBuffer(engine.ensureContext(), cleaned);
    activeAbVersion = "cleaned";
    // Single redraw of main waveform & preview canvases after processing completes
    applyBuffer(cleaned, { preserveSelection: true });
    announce("Done. Audio cleaned and ready to export");
    showToast("Audio cleaned and ready to export", 3000, { skipAnnounce: true });
  } catch (err) {
    if (err && err.name === "AbortError") {
      if (undoStack.length > 0) {
        undoStack.pop();
        updateHistoryButtons();
      }
      showToast("RNNoise cleaning cancelled.");
    } else {
      console.error("RNNoise AI clean failed:", err);
      showError("Could not run RNNoise AI on this clip.");
    }
  } finally {
    activeProcessingAbort = null;
    spinnerAi.hidden = true;
    if (nrProgressBox) nrProgressBox.hidden = true;
    btnRnnoiseClean.disabled = false;
    btnApplyNr.disabled = !noisePrint || !nrEnabled;
    if (btnAiCleanAll) btnAiCleanAll.disabled = false;
  }
});

/* -------------------------------------------------------------------------- */
/* AI Noise, Echo & Reverb Remover                                            */
/* -------------------------------------------------------------------------- */

function wireAiSlider(sliderEl, valEl, labelName, onChange) {
  if (!sliderEl || !valEl) return;
  updateSliderFill(sliderEl);
  sliderEl.setAttribute("aria-valuetext", `${labelName} strength: ${sliderEl.value} percent`);
  sliderEl.addEventListener("input", () => {
    const val = Number(sliderEl.value);
    valEl.textContent = `${val}%`;
    sliderEl.setAttribute("aria-valuetext", `${labelName} strength: ${val} percent`);
    updateSliderFill(sliderEl);
    onChange(val);
    announceSliderDebounced(`${labelName} strength`, `${val} percent`);
  });
}

function wireAiToggle(toggleEl, sliderEl, initialOn, labelName, onToggle) {
  if (!toggleEl) return;
  toggleEl.addEventListener("click", () => {
    const next = toggleEl.getAttribute("aria-checked") !== "true";
    toggleEl.classList.toggle("is-on", next);
    toggleEl.setAttribute("aria-checked", String(next));
    if (sliderEl) sliderEl.disabled = !next;
    onToggle(next);
    announce(`${labelName} ${next ? "enabled" : "disabled"}`);
  });
  if (sliderEl) sliderEl.disabled = !initialOn;
}

wireAiSlider(sliderAiNoise, valAiNoise, "AI Noise Removal", (v) => {
  aiNoiseStrength = v;
});
wireAiSlider(sliderAiBgVoice, valAiBgVoice, "Background Voice Removal", (v) => {
  aiBgVoiceStrength = v;
});
wireAiSlider(sliderAiEnhance, valAiEnhance, "Studio Vocal Enhance", (v) => {
  aiEnhanceStrength = v;
});
wireAiSlider(sliderAiDetail, valAiDetail, "Vocal Detail and Clarity", (v) => {
  aiDetailStrength = v;
});
wireAiSlider(sliderAiEcho, valAiEcho, "Echo Remover", (v) => {
  aiEchoStrength = v;
});
wireAiSlider(sliderAiReverb, valAiReverb, "Reverb Remover", (v) => {
  aiReverbStrength = v;
});

wireAiToggle(aiNoiseToggle, sliderAiNoise, aiNoiseEnabled, "AI Noise Removal", (on) => {
  aiNoiseEnabled = on;
});
wireAiToggle(aiBgVoiceToggle, sliderAiBgVoice, aiBgVoiceEnabled, "Background Voice Removal", (on) => {
  aiBgVoiceEnabled = on;
});
wireAiToggle(aiEnhanceToggle, sliderAiEnhance, aiEnhanceEnabled, "Studio Vocal Enhance", (on) => {
  aiEnhanceEnabled = on;
});
wireAiToggle(aiDetailToggle, sliderAiDetail, aiDetailEnabled, "Vocal Detail and Clarity", (on) => {
  aiDetailEnabled = on;
});
wireAiToggle(aiEchoToggle, sliderAiEcho, aiEchoEnabled, "Echo Remover", (on) => {
  aiEchoEnabled = on;
});
wireAiToggle(aiReverbToggle, sliderAiReverb, aiReverbEnabled, "Reverb Remover", (on) => {
  aiReverbEnabled = on;
});

if (btnCancelAi) {
  btnCancelAi.addEventListener("click", () => {
    if (activeProcessingAbort) {
      activeProcessingAbort.abort();
      if (aiProgressText) aiProgressText.textContent = "Cancelling…";
    }
  });
}

if (btnAiCleanAll) {
  btnAiCleanAll.addEventListener("click", async () => {
    if (!currentBuffer || activeProcessingAbort) return;
    if (!aiNoiseEnabled && !aiBgVoiceEnabled && !aiEchoEnabled && !aiReverbEnabled) {
      showError("Enable at least one option (AI Noise, Background Voice, Echo, or Reverb) before cleaning.");
      return;
    }

    showError("");
    const controller = new AbortController();
    activeProcessingAbort = controller;

    btnAiCleanAll.disabled = true;
    btnApplyNr.disabled = true;
    btnRnnoiseClean.disabled = true;
    if (btnAutoPickNoise) btnAutoPickNoise.disabled = true;
    if (spinnerAiAll) spinnerAiAll.hidden = false;

    if (aiProgressBox) aiProgressBox.hidden = false;
    if (aiProgressText) aiProgressText.textContent = "Cleaning noise, echo & reverb… 0%";
    if (aiProgressBar) aiProgressBar.style.width = "0%";
    if (aiProgressTrack) aiProgressTrack.setAttribute("aria-valuenow", "0");

    announce("Starting AI noise, echo, and reverb removal. Please wait.");
    let lastMilestone = 0;

    try {
      pushUndoSnapshot();
      const baseForAi = originalLoadedBuffer || currentBuffer;
      const cleaned = await runAiSpeechCleanupAsync(engine.ensureContext(), baseForAi, {
        noiseEnabled: aiNoiseEnabled,
        noiseStrength: aiNoiseStrength,
        bgVoiceEnabled: aiBgVoiceEnabled,
        bgVoiceStrength: aiBgVoiceStrength,
        echoEnabled: aiEchoEnabled,
        echoStrength: aiEchoStrength,
        reverbEnabled: aiReverbEnabled,
        reverbStrength: aiReverbStrength,
        signal: controller.signal,
        onProgress: ({ percent, stage }) => {
          const pct = Math.max(0, Math.min(100, Number(percent) || 0));
          if (aiProgressText) {
            const stageTag = stage && stage !== "Done" ? ` (${stage})` : "";
            aiProgressText.textContent = `Cleaning noise, echo & reverb… ${pct}%${stageTag}`;
          }
          if (aiProgressBar) aiProgressBar.style.width = `${pct}%`;
          if (aiProgressTrack) aiProgressTrack.setAttribute("aria-valuenow", String(pct));
          if (pct >= lastMilestone + 25 && pct < 100) {
            lastMilestone = Math.floor(pct / 25) * 25;
            announce(`${lastMilestone}%`);
          }
        },
      });

      // Keep EQ, DeEsser, Compressor, High-Pass, Noise Gate & Hum Notch bypassed
      // so the AI-cleaned vocal stays 100% natural, open, and crisp.
      effectsRack = effectsRack.map((mod) => ({ ...mod, enabled: false }));
      activeTargetLufs = null;
      activeFanMode = false;
      updateLoudnessBadge();
      clearPresetHighlights();
      renderEffectsRack();
      engine.setRack(effectsRack, { rebuild: true });
      if (rackStatusSub) {
        rackStatusSub.textContent =
          "AI Clean applied — EQ, DeEsser & Compressor bypassed for natural voice.";
      }

      // Disable manual noise-print toggle so Preview Before vs After plays AI-cleaned output directly
      nrEnabled = false;
      nrApplied = true;
      nrProcessToggle.classList.remove("is-on");
      nrProcessToggle.setAttribute("aria-checked", "false");

      cleanedBufferRef = cloneAudioBuffer(engine.ensureContext(), cleaned);
      activeAbVersion = "cleaned";
      applyBuffer(cleaned, { preserveSelection: true });

      announce("Done. AI Noise, Echo, and Reverb removed with natural voice preserved.");
      showToast(
        "AI Clean complete — compare Original vs. Reduced in the Preview panel above.",
        3600,
        { skipAnnounce: true }
      );
    } catch (err) {
      if (err && err.name === "AbortError") {
        if (undoStack.length > 0) {
          undoStack.pop();
          updateHistoryButtons();
        }
        showToast("AI cleaning cancelled.");
      } else {
        console.error("AI speech cleanup failed:", err);
        showError("Could not complete AI Noise, Echo & Reverb removal.");
      }
    } finally {
      activeProcessingAbort = null;
      if (spinnerAiAll) spinnerAiAll.hidden = true;
      if (aiProgressBox) aiProgressBox.hidden = true;
      btnAiCleanAll.disabled = false;
      btnRnnoiseClean.disabled = false;
      btnApplyNr.disabled = !noisePrint || !nrEnabled;
      if (btnAutoPickNoise) btnAutoPickNoise.disabled = !currentBuffer;
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Toggleable & Reorderable Effects Rack                                      */
/* -------------------------------------------------------------------------- */

function getModuleSliders(mod) {
  if (mod.id === "highpass") {
    return [
      {
        key: "frequency",
        label: "Low-Cut Frequency",
        min: 20,
        max: 300,
        step: 1,
        format: (v) => `${Math.round(v)} Hz`,
      },
    ];
  }
  if (mod.id === "humnotch") {
    return [
      {
        key: "q",
        label: "Notch Sharpness (Q)",
        min: 2,
        max: 20,
        step: 0.5,
        format: (v) => `Q ${Number(v).toFixed(1).replace(/\.0$/, "")}`,
      },
    ];
  }
  if (mod.id === "noisegate") {
    return [
      {
        key: "threshold",
        label: "Gate Threshold",
        min: -60,
        max: -15,
        step: 1,
        format: (v) => `${Math.round(v)} dB`,
      },
    ];
  }
  if (mod.id === "eq") {
    return [
      {
        key: "lowGain",
        label: "Low (180 Hz)",
        min: -12,
        max: 12,
        step: 0.5,
        format: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1).replace(/\.0$/, "")} dB`,
      },
      {
        key: "midGain",
        label: "Mid / Vocal (2.5 kHz)",
        min: -12,
        max: 12,
        step: 0.5,
        format: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1).replace(/\.0$/, "")} dB`,
      },
      {
        key: "highGain",
        label: "High / Air (8 kHz)",
        min: -12,
        max: 12,
        step: 0.5,
        format: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1).replace(/\.0$/, "")} dB`,
      },
    ];
  }
  if (mod.id === "deesser") {
    return [
      {
        key: "frequency",
        label: "Hiss Cut Frequency",
        min: 4000,
        max: 16000,
        step: 100,
        format: (v) => `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)} kHz`,
      },
    ];
  }
  return [
    {
      key: "threshold",
      label: "Threshold",
      min: -50,
      max: 0,
      step: 1,
      format: (v) => `${Math.round(v)} dB`,
    },
    {
      key: "ratio",
      label: "Ratio",
      min: 1,
      max: 12,
      step: 0.5,
      format: (v) => `${v.toFixed(1).replace(/\.0$/, "")}:1`,
    },
    {
      key: "makeupGain",
      label: "Makeup Gain",
      min: 0.5,
      max: 2.0,
      step: 0.05,
      format: (v) => `${Number(v).toFixed(2)}x`,
    },
  ];
}

function formatSpokenSliderValue(paramKey, val) {
  const num = Number(val);
  if (paramKey === "frequency") {
    if (num >= 1000) {
      const khz = (num / 1000).toFixed(num % 1000 === 0 ? 0 : 1);
      return `${khz} kilohertz`;
    }
    return `${Math.round(num)} Hertz`;
  }
  if (paramKey === "lowGain" || paramKey === "midGain" || paramKey === "highGain" || paramKey === "threshold") {
    const rounded = num.toFixed(1).replace(/\.0$/, "");
    return `${num > 0 ? "+" : ""}${rounded} decibels`;
  }
  if (paramKey === "ratio") {
    return `${num.toFixed(1).replace(/\.0$/, "")} to 1`;
  }
  if (paramKey === "makeupGain") {
    return `${num.toFixed(2)} times`;
  }
  if (paramKey === "q") {
    return `Q factor ${num.toFixed(1).replace(/\.0$/, "")}`;
  }
  return String(val);
}

function renderEffectsRack() {
  effectsRackList.innerHTML = "";

  effectsRack.forEach((mod, index) => {
    const card = document.createElement("div");
    card.className = `fx-module${mod.enabled ? " is-enabled" : ""}${mod.expanded ? " is-expanded" : ""}`;

    const sliders = getModuleSliders(mod);
    const bodyHtml = mod.expanded
      ? `<div class="fx-body">
          ${sliders
            .map(
              (s) => `
            <div class="slider-item">
              <div class="slider-head">
                <label for="fx-${mod.id}-${s.key}">${s.label}</label>
                <span id="fxval-${mod.id}-${s.key}" class="slider-val" aria-hidden="true">${s.format(mod.params[s.key])}</span>
              </div>
              <input
                id="fx-${mod.id}-${s.key}"
                class="studio-slider"
                type="range"
                min="${s.min}"
                max="${s.max}"
                step="${s.step}"
                value="${mod.params[s.key]}"
                aria-valuetext="${formatSpokenSliderValue(s.key, mod.params[s.key])}"
                data-mod="${mod.id}"
                data-param="${s.key}"
              />
            </div>`
            )
            .join("")}
        </div>`
      : "";

    card.innerHTML = `
      <div class="fx-head">
        <div class="fx-order-btns">
          <button class="fx-move-btn" type="button" data-move="up" data-idx="${index}" aria-label="Move ${mod.name} up" ${index === 0 ? "disabled" : ""}>▲</button>
          <button class="fx-move-btn" type="button" data-move="down" data-idx="${index}" aria-label="Move ${mod.name} down" ${index === effectsRack.length - 1 ? "disabled" : ""}>▼</button>
        </div>
        <button class="fx-info" type="button" data-expand="${index}" aria-expanded="${mod.expanded}">
          <span class="fx-name">${mod.name}</span>
          <span class="fx-desc">${mod.desc}</span>
        </button>
        <button
          class="switch-btn${mod.enabled ? " is-on" : ""}"
          type="button"
          role="switch"
          aria-checked="${mod.enabled}"
          aria-label="Toggle ${mod.name}"
          data-toggle="${index}"
        >
          <span class="switch-thumb" aria-hidden="true"></span>
        </button>
        <button class="fx-expand-btn" type="button" aria-label="${mod.expanded ? "Collapse" : "Expand"} ${mod.name} controls" aria-expanded="${mod.expanded}" data-expand="${index}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      </div>
      ${bodyHtml}
    `;

    effectsRackList.appendChild(card);
  });

  // Update gradient fills & wire sliders
  effectsRackList.querySelectorAll(".studio-slider").forEach((input) => {
    updateSliderFill(input);
    input.addEventListener("input", () => {
      const modId = input.dataset.mod;
      const paramKey = input.dataset.param;
      const mod = effectsRack.find((m) => m.id === modId);
      if (!mod) return;
      const val = Number(input.value);
      mod.params[paramKey] = val;
      updateSliderFill(input);
      const def = getModuleSliders(mod).find((s) => s.key === paramKey);
      const valEl = document.getElementById(`fxval-${modId}-${paramKey}`);
      if (valEl && def) valEl.textContent = def.format(val);
      const spoken = formatSpokenSliderValue(paramKey, val);
      input.setAttribute("aria-valuetext", spoken);
      if (def) announceSliderDebounced(def.label, spoken);
      engine.setRack(effectsRack, { rebuild: false });
      if (previewPanel) previewPanel.updateRackLive(effectsRack);
    });
  });

  // Reorder buttons
  effectsRackList.querySelectorAll("[data-move]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.idx);
      const target = btn.dataset.move === "up" ? idx - 1 : idx + 1;
      if (target < 0 || target >= effectsRack.length) return;
      const temp = effectsRack[idx];
      effectsRack[idx] = effectsRack[target];
      effectsRack[target] = temp;
      engine.setRack(effectsRack, { rebuild: true });
      renderEffectsRack();
    });
  });

  // Toggle ON/OFF
  effectsRackList.querySelectorAll("[data-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.toggle);
      const mod = effectsRack[idx];
      mod.enabled = !mod.enabled;
      engine.setRack(effectsRack, { rebuild: false });
      renderEffectsRack();
      announce(`${mod.name} ${mod.enabled ? "enabled" : "disabled"}`);
    });
  });

  // Expand / collapse
  effectsRackList.querySelectorAll("[data-expand]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.expand);
      effectsRack[idx].expanded = !effectsRack[idx].expanded;
      renderEffectsRack();
    });
  });
}

function applyNrPresetSliders(percent, db, roomTonePct = roomTonePercent) {
  nrPercent = percent;
  nrReduceDb = db;
  roomTonePercent = roomTonePct;
  nrApplied = false;

  sliderNrPercent.value = String(nrPercent);
  valNrPercent.textContent = `${nrPercent}%`;
  sliderNrPercent.setAttribute("aria-valuetext", `Noise Reduction: ${nrPercent} percent`);
  updateSliderFill(sliderNrPercent);

  sliderNrDb.value = String(nrReduceDb);
  valNrDb.textContent = `${nrReduceDb} dB`;
  sliderNrDb.setAttribute("aria-valuetext", `Reduce By: ${nrReduceDb} decibels`);
  updateSliderFill(sliderNrDb);

  if (sliderRoomTone) {
    sliderRoomTone.value = String(roomTonePercent);
    if (valRoomTone) valRoomTone.textContent = `${roomTonePercent}%`;
    sliderRoomTone.setAttribute(
      "aria-valuetext",
      `Room Tone and Naturalness: ${roomTonePercent} percent`
    );
    updateSliderFill(sliderRoomTone);
  }

  if (noisePrint) {
    nrEnabled = true;
    nrProcessToggle.disabled = false;
    nrProcessToggle.classList.add("is-on");
    nrProcessToggle.setAttribute("aria-checked", "true");
    btnApplyNr.disabled = false;
  }
}

function clearPresetHighlights() {
  if (btnPresetZeroNoise) btnPresetZeroNoise.classList.remove("is-applied");
  if (btnPresetFan) btnPresetFan.classList.remove("is-applied");
  if (btnPresetAudiolab) btnPresetAudiolab.classList.remove("is-applied");
  if (btnPresetPure) btnPresetPure.classList.remove("is-applied");
  if (btnPresetNarration) btnPresetNarration.classList.remove("is-applied");
}

if (btnPresetZeroNoise) {
  btnPresetZeroNoise.addEventListener("click", async () => {
    if (currentBuffer && !activeProcessingAbort) {
      await runStudioZeroNoisePipeline({ triggerSource: "preset" });
      return;
    }

    effectsRack = createStudioZeroNoiseRack();
    activeTargetLufs = STUDIO_ZERO_NOISE_NR.targetLufs;
    preHighpassHz = STUDIO_ZERO_NOISE_NR.preHighpassHz;
    activeResidualFloorDb = STUDIO_ZERO_NOISE_NR.residualFloorDb;
    activeHfTemporalSmooth = STUDIO_ZERO_NOISE_NR.hfTemporalSmooth;
    activeAlphaOverride = STUDIO_ZERO_NOISE_NR.alphaOverride;
    activeSpectralFloorBeta = STUDIO_ZERO_NOISE_NR.spectralFloorBeta;
    activeContinuousAlpha = STUDIO_ZERO_NOISE_NR.continuousActiveAlpha;
    activeFanMode = true;
    preHpBakedIn = false;
    aiBgVoiceEnabled = STUDIO_ZERO_NOISE_NR.bgVoiceEnabled;
    aiBgVoiceStrength = STUDIO_ZERO_NOISE_NR.bgVoiceStrength;
    aiDetailEnabled = STUDIO_ZERO_NOISE_NR.vocalDetailEnabled;
    aiDetailStrength = STUDIO_ZERO_NOISE_NR.vocalDetailStrength;
    aiEnhanceEnabled = STUDIO_ZERO_NOISE_NR.studioEnhanceEnabled;
    aiEnhanceStrength = STUDIO_ZERO_NOISE_NR.studioEnhanceStrength;
    aiEchoEnabled = STUDIO_ZERO_NOISE_NR.echoEnabled;
    aiEchoStrength = STUDIO_ZERO_NOISE_NR.echoStrength;
    aiReverbEnabled = STUDIO_ZERO_NOISE_NR.reverbEnabled;
    aiReverbStrength = STUDIO_ZERO_NOISE_NR.reverbStrength;
    syncAiControlsUI();
    updateLoudnessBadge();
    engine.setRack(effectsRack, { rebuild: true });
    renderEffectsRack();
    applyNrPresetSliders(
      STUDIO_ZERO_NOISE_NR.reductionPercent,
      STUDIO_ZERO_NOISE_NR.reduceByDb,
      STUDIO_ZERO_NOISE_NR.roomTonePercent
    );

    clearPresetHighlights();
    btnPresetZeroNoise.classList.add("is-applied");
    if (rackStatusSub) {
      rackStatusSub.textContent =
        "Studio Narration (Zero Noise) — 80Hz 12dB/oct, RNNoise AI (88/12 blend, 12ms smooth), Gate OFF, uncolored 2:1 comp, -14.0 LUFS.";
    }
    if (previewPanel) {
      previewPanel.updateRackLive(effectsRack);
      previewPanel.scheduleRefresh(100);
    }

    showToast(
      "Studio Narration Zero Noise preset selected: 80 Hertz 12 dB per octave filter, RNNoise AI with 88 percent wet and 12 percent dry safety blend plus 12 millisecond consonant smoothing, soft noise gate turned OFF, EQ bypassed for natural tone, gentle 2 to 1 compressor, and minus 14 LUFS target."
    );
  });
}

function updateLoudnessBadge() {
  if (!loudnessTargetBadge) return;
  if (Number.isFinite(activeTargetLufs)) {
    loudnessTargetBadge.hidden = false;
    if (loudnessTargetText) {
      loudnessTargetText.textContent = `Output Target: ${activeTargetLufs.toFixed(1)} LUFS / -1.0 dBTP`;
    }
  } else {
    loudnessTargetBadge.hidden = true;
  }
}

if (btnPresetFan) {
  btnPresetFan.addEventListener("click", async () => {
    effectsRack = createFanAcRemoverRack();
    activeTargetLufs = FAN_AC_REMOVER_NR.targetLufs;
    preHighpassHz = FAN_AC_REMOVER_NR.preHighpassHz;
    activeResidualFloorDb = -28;
    activeHfTemporalSmooth = 0.70;
    activeAlphaOverride = null;
    activeSpectralFloorBeta = null;
    activeContinuousAlpha = false;
    activeFanMode = true;
    updateLoudnessBadge();

    // Balance AI Noise Removal + Echo Remover to keep warmth (200–500 Hz) & clarity (2.5–5 kHz)
    aiNoiseEnabled = FAN_AC_REMOVER_AI.noiseEnabled;
    aiNoiseStrength = FAN_AC_REMOVER_AI.noiseStrength;
    aiEchoEnabled = FAN_AC_REMOVER_AI.echoEnabled;
    aiEchoStrength = FAN_AC_REMOVER_AI.echoStrength;
    aiReverbEnabled = FAN_AC_REMOVER_AI.reverbEnabled;
    aiReverbStrength = FAN_AC_REMOVER_AI.reverbStrength;
    syncAiControlsUI();

    engine.setRack(effectsRack, { rebuild: true });
    renderEffectsRack();
    applyNrPresetSliders(
      FAN_AC_REMOVER_NR.reductionPercent,
      FAN_AC_REMOVER_NR.reduceByDb,
      FAN_AC_REMOVER_NR.roomTonePercent
    );

    clearPresetHighlights();
    btnPresetFan.classList.add("is-applied");
    if (rackStatusSub) {
      rackStatusSub.textContent =
        "Fan & AC Remover active — 85Hz 12dB/oct HPF, multi-band hum/hiss NR, 10% room tone, -14.0 LUFS target.";
    }

    // Auto-pick quietest clean noise profile (>= 0.4s min, fallback to lowest-energy windows)
    if (currentBuffer && !activeProcessingAbort) {
      try {
        const baseForProfile = originalLoadedBuffer || currentBuffer;
        const win = await findQuietestWindowAsync(baseForProfile, 2.0, {
          minWindowSec: 0.4,
          preHighpassHz,
        });
        selection = { start: win.startSec, end: win.endSec };
        engine.setSelection(selection);
        updateSelectionUI();

        noisePrint = captureNoisePrint(baseForProfile, selection.start, selection.end, {
          preHighpassHz,
          fallbackWindows: win.fallbackWindows,
        });
        noisePrintStatus.textContent = formatNoiseProfileStatus(win, noisePrint);
        noisePrintStatus.classList.add("has-print");
        nrEnabled = true;
        nrApplied = false;
        nrProcessToggle.disabled = false;
        nrProcessToggle.classList.add("is-on");
        nrProcessToggle.setAttribute("aria-checked", "true");
        btnApplyNr.disabled = false;
        renderCanvases();
      } catch (err) {
        console.warn("Fan preset auto-profile failed:", err);
      }
    }

    if (previewPanel) {
      previewPanel.updateRackLive(effectsRack);
      previewPanel.scheduleRefresh(100);
    }

    showToast(
      "Fan & AC Remover preset applied: 85 Hertz sub-rumble filter, auto-picked noise profile, multi-band fan and hiss reduction, 10 percent room tone blend, balanced AI Noise and Echo removal, and minus 14 LUFS target."
    );
  });
}

if (btnPresetAudiolab) {
  btnPresetAudiolab.addEventListener("click", async () => {
    if (currentBuffer && !activeProcessingAbort) {
      await runAudioLabCleanPipeline({ triggerSource: "preset" });
      return;
    }

    effectsRack = createAudioLabCleanRack();
    activeTargetLufs = AUDIOLAB_CLEAN_NR.targetLufs;
    preHighpassHz = AUDIOLAB_CLEAN_NR.preHighpassHz;
    activeResidualFloorDb = AUDIOLAB_CLEAN_NR.residualFloorDb;
    activeHfTemporalSmooth = AUDIOLAB_CLEAN_NR.hfTemporalSmooth;
    activeAlphaOverride = AUDIOLAB_CLEAN_NR.alphaOverride;
    activeSpectralFloorBeta = AUDIOLAB_CLEAN_NR.spectralFloorBeta;
    activeContinuousAlpha = AUDIOLAB_CLEAN_NR.continuousActiveAlpha;
    activeFanMode = true;
    preHpBakedIn = false;
    updateLoudnessBadge();
    engine.setRack(effectsRack, { rebuild: true });
    renderEffectsRack();
    applyNrPresetSliders(
      AUDIOLAB_CLEAN_NR.reductionPercent,
      AUDIOLAB_CLEAN_NR.reduceByDb,
      AUDIOLAB_CLEAN_NR.roomTonePercent
    );

    clearPresetHighlights();
    btnPresetAudiolab.classList.add("is-applied");
    if (rackStatusSub) {
      rackStatusSub.textContent =
        "AudioLab Clean Vocal active — 80Hz HPF, Vocal Detail 75%, α=2.4 / β=0.015 two-pass NR, adaptive 4:1 gate, -14.0 LUFS.";
    }
    if (previewPanel) {
      previewPanel.updateRackLive(effectsRack);
      previewPanel.scheduleRefresh(100);
    }

    showToast(
      "AudioLab Clean Vocal preset selected: 85 Hertz sub-rumble filter, two-pass active-speech noise subtraction, 4 to 1 adaptive soft gate, warm body and 3 kilohertz presence EQ, and minus 14 LUFS target."
    );
  });
}

if (btnPresetPure) {
  btnPresetPure.addEventListener("click", () => {
    effectsRack = createPureRealVocalRack();
    activeTargetLufs = null;
    activeFanMode = false;
    updateLoudnessBadge();
    engine.setRack(effectsRack, { rebuild: true });
    renderEffectsRack();
    applyNrPresetSliders(
      PURE_REAL_VOCAL_NR.reductionPercent,
      PURE_REAL_VOCAL_NR.reduceByDb
    );

    clearPresetHighlights();
    btnPresetPure.classList.add("is-applied");
    if (rackStatusSub) {
      rackStatusSub.textContent =
        "Natural voice untouched — no bass boost, no muffling, gentle noise reduction only.";
    }
    if (previewPanel) {
      previewPanel.updateRackLive(effectsRack);
      previewPanel.scheduleRefresh(100);
    }

    showToast(
      "Pure Real Vocal preset applied. Natural voice untouched — no bass boost, no muffling, gentle noise reduction only."
    );
  });
}

if (btnPresetNarration) {
  btnPresetNarration.addEventListener("click", () => {
    effectsRack = createStudioNarrationRack();
    activeTargetLufs = null;
    activeFanMode = false;
    updateLoudnessBadge();
    engine.setRack(effectsRack, { rebuild: true });
    renderEffectsRack();
    applyNrPresetSliders(
      STUDIO_NARRATION_NR.reductionPercent,
      STUDIO_NARRATION_NR.reduceByDb
    );

    clearPresetHighlights();
    btnPresetNarration.classList.add("is-applied");
    if (rackStatusSub) {
      rackStatusSub.textContent =
        "Studio Narration active — dead-silent pauses & warm voice focus.";
    }
    if (previewPanel) {
      previewPanel.updateRackLive(effectsRack);
      previewPanel.scheduleRefresh(100);
    }

    showToast(
      "Studio Narration preset applied. Dead-silent pauses and warm voice focus enabled."
    );
  });
}

btnResetRack.addEventListener("click", () => {
  effectsRack = createStudioZeroNoiseRack();
  activeTargetLufs = STUDIO_ZERO_NOISE_NR.targetLufs;
  activeFanMode = true;
  preHighpassHz = STUDIO_ZERO_NOISE_NR.preHighpassHz;
  activeResidualFloorDb = STUDIO_ZERO_NOISE_NR.residualFloorDb;
  activeHfTemporalSmooth = STUDIO_ZERO_NOISE_NR.hfTemporalSmooth;
  activeAlphaOverride = STUDIO_ZERO_NOISE_NR.alphaOverride;
  activeSpectralFloorBeta = STUDIO_ZERO_NOISE_NR.spectralFloorBeta;
  activeContinuousAlpha = STUDIO_ZERO_NOISE_NR.continuousActiveAlpha;
  aiBgVoiceEnabled = STUDIO_ZERO_NOISE_NR.bgVoiceEnabled;
  aiBgVoiceStrength = STUDIO_ZERO_NOISE_NR.bgVoiceStrength;
  aiDetailEnabled = STUDIO_ZERO_NOISE_NR.vocalDetailEnabled;
  aiDetailStrength = STUDIO_ZERO_NOISE_NR.vocalDetailStrength;
  aiEnhanceEnabled = STUDIO_ZERO_NOISE_NR.studioEnhanceEnabled;
  aiEnhanceStrength = STUDIO_ZERO_NOISE_NR.studioEnhanceStrength;
  aiEchoEnabled = STUDIO_ZERO_NOISE_NR.echoEnabled;
  aiEchoStrength = STUDIO_ZERO_NOISE_NR.echoStrength;
  aiReverbEnabled = STUDIO_ZERO_NOISE_NR.reverbEnabled;
  aiReverbStrength = STUDIO_ZERO_NOISE_NR.reverbStrength;
  syncAiControlsUI();
  preHpBakedIn = false;
  updateLoudnessBadge();
  clearPresetHighlights();
  if (btnPresetZeroNoise) btnPresetZeroNoise.classList.add("is-applied");
  applyNrPresetSliders(
    STUDIO_ZERO_NOISE_NR.reductionPercent,
    STUDIO_ZERO_NOISE_NR.reduceByDb,
    STUDIO_ZERO_NOISE_NR.roomTonePercent
  );
  nrEnabled = true;
  nrProcessToggle.classList.add("is-on");
  nrProcessToggle.setAttribute("aria-checked", "true");
  if (rackStatusSub) {
    rackStatusSub.textContent =
      "Studio Narration (Zero Noise) — 80Hz 12dB/oct, RNNoise AI (88/12 blend, 12ms smooth), Gate OFF, uncolored 2:1 comp, -14.0 LUFS.";
  }
  engine.setRack(effectsRack, { rebuild: true });
  renderEffectsRack();
  if (previewPanel) previewPanel.updateRackLive(effectsRack);
  showToast("Effects Rack reset to default Studio Narration (Zero Noise) settings");
});

// Initialize default preset UI state ("Studio Narration (Zero Noise)")
applyNrPresetSliders(
  STUDIO_ZERO_NOISE_NR.reductionPercent,
  STUDIO_ZERO_NOISE_NR.reduceByDb,
  STUDIO_ZERO_NOISE_NR.roomTonePercent
);
syncAiControlsUI();
updateLoudnessBadge();
if (btnPresetZeroNoise) btnPresetZeroNoise.classList.add("is-applied");
renderEffectsRack();

/* -------------------------------------------------------------------------- */
/* Apply Effects & Export 16-bit PCM .wav                                     */
/* -------------------------------------------------------------------------- */

async function exportCleanWav() {
  if (!currentBuffer) {
    showError("Upload or record an audio file first.");
    return;
  }
  showError("");
  btnExportWav.disabled = true;
  if (btnSimpleDownload) btnSimpleDownload.disabled = true;
  spinnerExport.hidden = false;
  announce("Exporting clean WAV file");

  await new Promise((r) => requestAnimationFrame(r));

  try {
    // Always export the processed buffer when cleaned (even if A/B view is on "Original")
    const exportSource =
      cleanedBufferRef && (nrApplied || activeAbVersion === "original")
        ? cleanedBufferRef
        : currentBuffer;
    const { wavBlob, normalizationStats } = await renderStudioExportWav(exportSource, {
      rack: effectsRack,
      noisePrint,
      nrEnabled: Boolean(nrEnabled && noisePrint && !nrApplied),
      nrPercent,
      nrReduceDb,
      roomTonePercent,
      preHighpassHz,
      residualFloorDb: activeResidualFloorDb,
      hfTemporalSmooth: activeHfTemporalSmooth,
      alphaOverride: activeAlphaOverride,
      spectralFloorBeta: activeSpectralFloorBeta,
      continuousActiveAlpha: activeContinuousAlpha,
      fanMode: activeFanMode,
      targetLufs: nrApplied ? null : activeTargetLufs,
      ceilingDb: -1.0,
    });
    const base = currentTrackName.replace(/\.[^/.]+$/, "") || "vocalclean";
    triggerDownload(wavBlob, `${base}-clean.wav`);
    const normNote =
      normalizationStats && Number.isFinite(activeTargetLufs)
        ? ` — normalized to ${activeTargetLufs.toFixed(1)} LUFS / -1.0 dBTP`
        : "";
    if (simpleModeStatus) {
      simpleModeStatus.textContent = `Downloaded "${base}-clean.wav"${normNote}.`;
    }
    showToast(`Downloaded "${base}-clean.wav" (16-bit PCM${normNote})`);
  } catch (err) {
    console.error("Export failed:", err);
    showError("Failed to export .wav file. Please try again.");
  } finally {
    spinnerExport.hidden = true;
    btnExportWav.disabled = false;
    if (btnSimpleDownload) btnSimpleDownload.disabled = !currentBuffer;
  }
}

btnExportWav.addEventListener("click", exportCleanWav);

/* -------------------------------------------------------------------------- */
/* Simple Mode (One-Tap Clean) Workflow                                       */
/* -------------------------------------------------------------------------- */

function updateSimpleCompareLabel() {
  if (!simpleCompareLabel || !previewPanel) return;
  const mode = previewPanel.getMode ? previewPanel.getMode() : "reduced";
  simpleCompareLabel.textContent =
    mode === "reduced" ? "Now: Reduced (Tap for Original)" : "Now: Original (Tap for Reduced)";
}

function handleCompareToggle() {
  if (!currentBuffer || !previewPanel) return;
  previewPanel.toggleAb({ ensurePlaying: true });
  updateSimpleCompareLabel();
}

async function runAudioLabCleanPipeline({ triggerSource = "simple" } = {}) {
  if (!currentBuffer || activeProcessingAbort) {
    if (!currentBuffer) {
      showError("Step 1: Upload or record an audio file first.");
    }
    return;
  }

  showError("");
  const controller = new AbortController();
  activeProcessingAbort = controller;

  if (btnSimpleClean) btnSimpleClean.disabled = true;
  if (btnPresetAudiolab) btnPresetAudiolab.disabled = true;
  if (btnAiCleanAll) btnAiCleanAll.disabled = true;
  btnApplyNr.disabled = true;
  btnRnnoiseClean.disabled = true;
  if (btnAutoPickNoise) btnAutoPickNoise.disabled = true;
  if (spinnerSimpleClean) spinnerSimpleClean.hidden = false;

  if (simpleProgressBox) simpleProgressBox.hidden = false;
  if (simpleProgressText) {
    simpleProgressText.textContent = "Auto-picking quietest noise profile… 5%";
  }
  if (simpleProgressBar) simpleProgressBar.style.width = "5%";
  if (simpleProgressTrack) simpleProgressTrack.setAttribute("aria-valuenow", "5");
  if (simpleModeStatus) {
    simpleModeStatus.textContent = "Running AudioLab Clean Vocal pipeline — please wait…";
  }

  announce(
    triggerSource === "preset"
      ? "Applying AudioLab Clean Vocal pipeline. Please wait."
      : "Automatic cleaning started with AudioLab Clean Vocal pipeline. Please wait."
  );
  let lastMilestone = 0;

  const setSimpleProgress = (pct, label) => {
    const safe = Math.max(0, Math.min(100, Math.round(pct)));
    if (simpleProgressText) simpleProgressText.textContent = `${label}… ${safe}%`;
    if (simpleProgressBar) simpleProgressBar.style.width = `${safe}%`;
    if (simpleProgressTrack) simpleProgressTrack.setAttribute("aria-valuenow", String(safe));
    if (safe >= lastMilestone + 25 && safe < 100) {
      lastMilestone = Math.floor(safe / 25) * 25;
      announce(`${lastMilestone}% complete`);
    }
  };

  try {
    pushUndoSnapshot();
    const ctx = engine.ensureContext();
    const baseBuffer = originalLoadedBuffer || currentBuffer;

    // 1. Auto-Pick lowest-RMS 0.5–1.0s noise profile (across short windows if needed)
    preHighpassHz = AUDIOLAB_CLEAN_NR.preHighpassHz; // 80 Hz (12 dB/oct)
    const win = await findQuietestWindowAsync(baseBuffer, 1.0, {
      minWindowSec: 0.5,
      preHighpassHz,
    });
    if (controller.signal.aborted) {
      const err = new Error("AudioLab Clean Vocal cancelled.");
      err.name = "AbortError";
      throw err;
    }
    selection = { start: win.startSec, end: win.endSec };
    engine.setSelection(selection);
    updateSelectionUI();

    noisePrint = captureNoisePrint(baseBuffer, selection.start, selection.end, {
      preHighpassHz,
      fallbackWindows: win.fallbackWindows,
    });
    noisePrintStatus.textContent = formatNoiseProfileStatus(win, noisePrint);
    noisePrintStatus.classList.add("has-print");
    setSimpleProgress(14, "Pass 1: Filtering 80 Hz rumble & profiling noise");

    // Sync AudioLab Clean Vocal preset defaults (including Background Voice Removal 65%)
    effectsRack = createAudioLabCleanRack();
    activeFanMode = true;
    activeTargetLufs = AUDIOLAB_CLEAN_NR.targetLufs; // -14.0 LUFS
    if (triggerSource === "preset" || triggerSource === "simple") {
      aiBgVoiceEnabled = AUDIOLAB_CLEAN_NR.bgVoiceEnabled;
      aiBgVoiceStrength = AUDIOLAB_CLEAN_NR.bgVoiceStrength;
      aiDetailEnabled = AUDIOLAB_CLEAN_NR.vocalDetailEnabled;
      aiDetailStrength = AUDIOLAB_CLEAN_NR.vocalDetailStrength;
      syncAiControlsUI();
    }
    updateLoudnessBadge();
    applyNrPresetSliders(
      AUDIOLAB_CLEAN_NR.reductionPercent,
      AUDIOLAB_CLEAN_NR.reduceByDb,
      AUDIOLAB_CLEAN_NR.roomTonePercent
    );
    clearPresetHighlights();
    if (btnPresetAudiolab) btnPresetAudiolab.classList.add("is-applied");
    renderEffectsRack();

    // Pass 1: Continuous active-speech spectral subtraction (alpha=2.4, beta=0.015)
    const specCleaned = await applyNoisePrintToBufferAsync(ctx, baseBuffer, noisePrint, {
      reductionPercent: AUDIOLAB_CLEAN_NR.reductionPercent,
      reduceByDb: AUDIOLAB_CLEAN_NR.reduceByDb,
      roomTonePercent: AUDIOLAB_CLEAN_NR.roomTonePercent,
      preHighpassHz: AUDIOLAB_CLEAN_NR.preHighpassHz,
      attackMs: AUDIOLAB_CLEAN_NR.attackMs,
      releaseMs: AUDIOLAB_CLEAN_NR.releaseMs,
      residualFloorDb: AUDIOLAB_CLEAN_NR.residualFloorDb,
      hfTemporalSmooth: AUDIOLAB_CLEAN_NR.hfTemporalSmooth,
      alphaOverride: AUDIOLAB_CLEAN_NR.alphaOverride,
      spectralFloorBeta: AUDIOLAB_CLEAN_NR.spectralFloorBeta,
      continuousActiveAlpha: AUDIOLAB_CLEAN_NR.continuousActiveAlpha,
      vocalProtectEnabled: aiDetailEnabled && aiDetailStrength > 0,
      transientRelaxMs: AUDIOLAB_CLEAN_NR.transientRelaxMs,
      fanMode: true,
      chunkFrames: 256,
      signal: controller.signal,
      onProgress: ({ percent }) => {
        setSimpleProgress(14 + percent * 0.34, "Pass 1: Continuous active-speech noise subtraction");
      },
    });
    activeResidualFloorDb = AUDIOLAB_CLEAN_NR.residualFloorDb;
    activeHfTemporalSmooth = AUDIOLAB_CLEAN_NR.hfTemporalSmooth;
    activeAlphaOverride = AUDIOLAB_CLEAN_NR.alphaOverride;
    activeSpectralFloorBeta = AUDIOLAB_CLEAN_NR.spectralFloorBeta;
    activeContinuousAlpha = AUDIOLAB_CLEAN_NR.continuousActiveAlpha;
    preHpBakedIn = true;

    // 3. Background Voice / Chatter Suppression (Target Speaker Focus, 300 Hz–3.5 kHz)
    const workChannels = Array.from({ length: specCleaned.numberOfChannels }, (_, c) =>
      new Float32Array(specCleaned.getChannelData(c))
    );
    if (aiBgVoiceEnabled && aiBgVoiceStrength > 0) {
      setSimpleProgress(50, "Isolating main speaker & suppressing background voices");
      await applyBackgroundVoiceSuppressionAsync(
        workChannels,
        specCleaned.sampleRate,
        aiBgVoiceStrength,
        {
          signal: controller.signal,
          onProgress: (p) => {
            setSimpleProgress(50 + p * 0.16, "Suppressing background chatter");
          },
        }
      );
    }

    // Pass 2: Voice-band focus filter (85 Hz HPF already applied in Pass 1 +
    // gentle dynamic 4–8 kHz attenuation when quieter than peaks + -7.5 dB below -30 dB)
    applyHfTailDamper(workChannels, specCleaned.sampleRate, {
      thresholdDb: AUDIOLAB_CLEAN_NR.hfTailDamperThresholdDb,
      maxCutDb: AUDIOLAB_CLEAN_NR.hfTailDamperCutDb,
      relativeToPeakDb: AUDIOLAB_CLEAN_NR.hfRelativeToPeakDb,
      relativeMaxCutDb: AUDIOLAB_CLEAN_NR.hfRelativeMaxCutDb,
    });

    // 5. Adaptive Soft Noise Gate / Downward Expander (15ms hold, 45ms release + 8ms cosine fade-out)
    setSimpleProgress(68, "Applying tight soft noise gate for dead-quiet tails");
    const gateStats = applySoftDownwardExpander(workChannels, specCleaned.sampleRate, {
      thresholdDb: null, // auto-detect just above residual floor (-42..-36 dB)
      ratio: AUDIOLAB_CLEAN_NR.gateRatio,
      floorDb: AUDIOLAB_CLEAN_NR.gateFloorDb,
      attackMs: AUDIOLAB_CLEAN_NR.gateAttackMs,
      holdMs: AUDIOLAB_CLEAN_NR.gateHoldMs,
      releaseMs: AUDIOLAB_CLEAN_NR.gateReleaseMs,
      fadeOutMs: AUDIOLAB_CLEAN_NR.gateFadeOutMs,
    });
    const gatedBuf = ctx.createBuffer(
      specCleaned.numberOfChannels,
      specCleaned.length,
      specCleaned.sampleRate
    );
    for (let c = 0; c < workChannels.length; c++) {
      gatedBuf.getChannelData(c).set(workChannels[c]);
    }

    // 6. Main Vocal Detail & Clarity Enhancer (Adobe Audition-style EQ + 2.5:1 gentle compressor)
    setSimpleProgress(80, "Enhancing main vocal warmth, clarity & dynamics");
    const tonedBuf =
      aiDetailEnabled && aiDetailStrength > 0
        ? await applyVocalDetailEnhancerOffline(gatedBuf, aiDetailStrength, {
            skipHighpass: true, // 80 Hz 12 dB/oct already applied in Pass 1
            highpassHz: AUDIOLAB_CLEAN_NR.preHighpassHz,
            includeHumNotch: true,
            humNotchQ: 10,
          })
        : await applyNarrationToneEqOffline(gatedBuf, {
            skipHighpass: true,
            highpassHz: AUDIOLAB_CLEAN_NR.preHighpassHz,
            includeHumNotch: true,
            humNotchQ: 10,
            lowFreq: 200,
            lowGainDb: 0,
            midFreq: 3100,
            midQ: 0.7,
            midGainDb: 0,
          });

    // 5. Loudness Normalization (-14.0 LUFS, -1.0 dBTP soft true-peak limiter)
    setSimpleProgress(92, "Normalizing loudness to -14 LUFS / -1.0 dBTP");
    await normalizeBufferToLufs(
      tonedBuf,
      AUDIOLAB_CLEAN_NR.targetLufs,
      AUDIOLAB_CLEAN_NR.ceilingDb
    );

    // Mark baked-in modules bypassed in live rack so playback/export never double-processes
    effectsRack = effectsRack.map((mod) => {
      if (mod.id === "highpass") {
        return { ...mod, enabled: false, desc: "80 Hz 12 dB/oct applied in AudioLab Clean" };
      }
      if (mod.id === "humnotch") {
        return { ...mod, enabled: false, desc: "50/100/120 Hz notch applied in AudioLab Clean" };
      }
      if (mod.id === "noisegate") {
        return {
          ...mod,
          enabled: false,
          params: { ...mod.params, threshold: gateStats.thresholdDb },
          desc: `4:1 applied (auto threshold ${gateStats.thresholdDb} dB)`,
        };
      }
      if (mod.id === "eq") {
        return {
          ...mod,
          enabled: false,
          desc: "Vocal Detail EQ + 2.5:1 compressor applied in AudioLab Clean",
        };
      }
      return mod;
    });
    renderEffectsRack();
    engine.setRack(effectsRack, { rebuild: true });

    // Disable double-subtraction in Preview so Before vs After shows the exact processed output
    nrEnabled = false;
    nrApplied = true;
    nrProcessToggle.classList.remove("is-on");
    nrProcessToggle.setAttribute("aria-checked", "false");

    cleanedBufferRef = cloneAudioBuffer(ctx, tonedBuf);
    activeAbVersion = "cleaned";
    applyBuffer(tonedBuf, { preserveSelection: true });

    if (previewPanel && previewPanel.setMode) {
      previewPanel.setMode("reduced", { announceSwitch: false });
      updateSimpleCompareLabel();
    }
    if (rackStatusSub) {
      rackStatusSub.textContent = `AudioLab Clean Vocal applied — 80Hz HPF, Vocal Detail ${aiDetailEnabled ? aiDetailStrength : 0}%, Solo Voice ${aiBgVoiceStrength}%, auto gate ${gateStats.thresholdDb} dB (4:1), -14.0 LUFS.`;
    }
    if (simpleModeStatus) {
      simpleModeStatus.textContent = `Done! Vocal Detail ${aiDetailEnabled ? aiDetailStrength : 0}%, Background Voice ${aiBgVoiceStrength}%, auto gate ${gateStats.thresholdDb} dB, -14 LUFS / -1.0 dBTP. Press A to compare or D to download.`;
    }
    announce(
      `Done! AudioLab Clean Vocal complete with Vocal Detail and Clarity at ${aiDetailEnabled ? aiDetailStrength : 0} percent, Background Voice Removal at ${aiBgVoiceStrength} percent, 80 Hertz filter, adaptive ${gateStats.thresholdDb} decibel soft noise gate, gentle 2.5 to 1 vocal compressor, and minus 14 LUFS normalization. Press A to compare Original and Reduced, or D to download your clean WAV.`
    );
    showToast("AudioLab Clean Vocal complete — ready to compare and download!", 3600, {
      skipAnnounce: true,
    });
  } catch (err) {
    if (err && err.name === "AbortError") {
      if (undoStack.length > 0) {
        undoStack.pop();
        updateHistoryButtons();
      }
      if (simpleModeStatus) simpleModeStatus.textContent = "Automatic cleaning cancelled.";
      showToast("Automatic cleaning cancelled.");
    } else {
      console.error("AudioLab Clean Vocal pipeline failed:", err);
      if (simpleModeStatus) simpleModeStatus.textContent = "Automatic cleaning failed. Please try again.";
      showError("Could not complete automatic cleaning on this file.");
    }
  } finally {
    activeProcessingAbort = null;
    if (spinnerSimpleClean) spinnerSimpleClean.hidden = true;
    if (simpleProgressBox) simpleProgressBox.hidden = true;
    if (btnSimpleClean) btnSimpleClean.disabled = !currentBuffer;
    if (btnPresetAudiolab) btnPresetAudiolab.disabled = false;
    if (btnAiCleanAll) btnAiCleanAll.disabled = false;
    btnRnnoiseClean.disabled = false;
    btnApplyNr.disabled = !noisePrint || !nrEnabled;
    if (btnAutoPickNoise) btnAutoPickNoise.disabled = !currentBuffer;
  }
}

async function runStudioZeroNoisePipeline({ triggerSource = "simple" } = {}) {
  if (!currentBuffer || activeProcessingAbort) {
    if (!currentBuffer) {
      showError("Step 1: Upload or record an audio file first.");
    }
    return;
  }

  showError("");
  const controller = new AbortController();
  activeProcessingAbort = controller;

  if (btnSimpleClean) btnSimpleClean.disabled = true;
  if (btnPresetZeroNoise) btnPresetZeroNoise.disabled = true;
  if (btnPresetAudiolab) btnPresetAudiolab.disabled = true;
  if (btnAiCleanAll) btnAiCleanAll.disabled = true;
  btnApplyNr.disabled = true;
  btnRnnoiseClean.disabled = true;
  if (btnAutoPickNoise) btnAutoPickNoise.disabled = true;
  if (spinnerSimpleClean) spinnerSimpleClean.hidden = false;

  if (simpleProgressBox) simpleProgressBox.hidden = false;
  if (simpleProgressText) simpleProgressText.textContent = "Step 1: 80 Hz (12 dB/oct) sub-rumble cut… 5%";
  if (simpleProgressBar) simpleProgressBar.style.width = "5%";
  if (simpleProgressTrack) simpleProgressTrack.setAttribute("aria-valuenow", "5");
  if (simpleModeStatus) {
    simpleModeStatus.textContent = "Running RNNoise AI Neural Speech Enhancement — please wait…";
  }

  announce(
    triggerSource === "preset"
      ? "Applying Studio Narration Zero Noise with RNNoise AI neural enhancement. Please wait."
      : "Automatic cleaning started with RNNoise AI neural speech enhancement. Please wait."
  );
  let lastMilestone = 0;

  const setSimpleProgress = (pct, label) => {
    const safe = Math.max(0, Math.min(100, Math.round(pct)));
    if (simpleProgressText) simpleProgressText.textContent = `${label}… ${safe}%`;
    if (simpleProgressBar) simpleProgressBar.style.width = `${safe}%`;
    if (simpleProgressTrack) simpleProgressTrack.setAttribute("aria-valuenow", String(safe));
    if (safe >= lastMilestone + 25 && safe < 100) {
      lastMilestone = Math.floor(safe / 25) * 25;
      announce(`${lastMilestone}% complete`);
    }
  };

  try {
    pushUndoSnapshot();
    const ctx = engine.ensureContext();
    const baseBuffer = originalLoadedBuffer || currentBuffer;

    // Sync UI to Studio Narration (Zero Noise) defaults
    effectsRack = createStudioZeroNoiseRack();
    activeFanMode = true;
    activeTargetLufs = STUDIO_ZERO_NOISE_NR.targetLufs;
    preHighpassHz = STUDIO_ZERO_NOISE_NR.preHighpassHz;
    activeResidualFloorDb = STUDIO_ZERO_NOISE_NR.residualFloorDb;
    activeHfTemporalSmooth = STUDIO_ZERO_NOISE_NR.hfTemporalSmooth;
    activeAlphaOverride = STUDIO_ZERO_NOISE_NR.alphaOverride;
    activeSpectralFloorBeta = STUDIO_ZERO_NOISE_NR.spectralFloorBeta;
    activeContinuousAlpha = STUDIO_ZERO_NOISE_NR.continuousActiveAlpha;
    aiBgVoiceEnabled = STUDIO_ZERO_NOISE_NR.bgVoiceEnabled;
    aiBgVoiceStrength = STUDIO_ZERO_NOISE_NR.bgVoiceStrength;
    if (triggerSource === "preset") {
      aiDetailEnabled = STUDIO_ZERO_NOISE_NR.vocalDetailEnabled;
      aiDetailStrength = STUDIO_ZERO_NOISE_NR.vocalDetailStrength;
      aiEnhanceEnabled = STUDIO_ZERO_NOISE_NR.studioEnhanceEnabled;
      aiEnhanceStrength = STUDIO_ZERO_NOISE_NR.studioEnhanceStrength;
      aiEchoEnabled = STUDIO_ZERO_NOISE_NR.echoEnabled;
      aiEchoStrength = STUDIO_ZERO_NOISE_NR.echoStrength;
      aiReverbEnabled = STUDIO_ZERO_NOISE_NR.reverbEnabled;
      aiReverbStrength = STUDIO_ZERO_NOISE_NR.reverbStrength;
    }
    syncAiControlsUI();
    updateLoudnessBadge();
    applyNrPresetSliders(
      STUDIO_ZERO_NOISE_NR.reductionPercent,
      STUDIO_ZERO_NOISE_NR.reduceByDb,
      STUDIO_ZERO_NOISE_NR.roomTonePercent
    );
    clearPresetHighlights();
    if (btnPresetZeroNoise) btnPresetZeroNoise.classList.add("is-applied");
    renderEffectsRack();

    let tonedBuf = null;
    let usedFallback = false;
    let gateLabel = "OFF (consonant-safe)";
    let engineLabel = "RNNoise WASM AI";

    // PRIMARY PATH: AudioLab-Style Clean, Uncolored, Consonant-Safe Vocal Chain
    try {
      // 1. Sub-Rumble Cut: Gentle 80 Hz (12 dB/oct) high-pass filter
      const hp80Buf = ctx.createBuffer(
        baseBuffer.numberOfChannels,
        baseBuffer.length,
        baseBuffer.sampleRate
      );
      for (let c = 0; c < baseBuffer.numberOfChannels; c++) {
        const filtered = applyHighpass12dB(
          baseBuffer.getChannelData(c),
          STUDIO_ZERO_NOISE_NR.preHighpassHz,
          baseBuffer.sampleRate
        );
        hp80Buf.getChannelData(c).set(filtered);
      }
      preHpBakedIn = true;

      // 2. Clean Consonant-Safe RNNoise AI (88/12 wet/dry, -22 dB floor, 12 ms smoothing envelope)
      setSimpleProgress(10, "RNNoise AI denoising (88/12 blend, 12ms consonant smooth)");
      const aiRes = await runRnnoiseNeuralPassAsync(hp80Buf, {
        wetMix: STUDIO_ZERO_NOISE_NR.rnnoiseWetMix,
        floorDb: STUDIO_ZERO_NOISE_NR.rnnoiseFloorDb,
        smoothMs: STUDIO_ZERO_NOISE_NR.rnnoiseSmoothMs,
        signal: controller.signal,
        onProgress: ({ percent }) => {
          setSimpleProgress(10 + percent * 0.64, "RNNoise AI consonant-safe denoising");
        },
      });
      engineLabel = aiRes.engine || "RNNoise WASM AI";

      // Optional manual De-Echo / De-Reverb (OFF by default for uncolored tone)
      let workBuf = aiRes.buffer;
      if ((aiEchoEnabled && aiEchoStrength > 0) || (aiReverbEnabled && aiReverbStrength > 0)) {
        const fxChannels = Array.from({ length: workBuf.numberOfChannels }, (_, c) =>
          new Float32Array(workBuf.getChannelData(c))
        );
        if (aiEchoEnabled && aiEchoStrength > 0) {
          setSimpleProgress(74, `De-Echo (${aiEchoStrength}%)`);
          await applyDeEchoAsync(fxChannels, workBuf.sampleRate, aiEchoStrength, {
            signal: controller.signal,
          });
        }
        if (aiReverbEnabled && aiReverbStrength > 0) {
          setSimpleProgress(77, `De-Reverb (${aiReverbStrength}%)`);
          await applyDeReverbAsync(fxChannels, workBuf.sampleRate, aiReverbStrength, {
            signal: controller.signal,
          });
        }
        const fxBuf = ctx.createBuffer(
          workBuf.numberOfChannels,
          workBuf.length,
          workBuf.sampleRate
        );
        for (let c = 0; c < fxChannels.length; c++) {
          fxBuf.getChannelData(c).set(fxChannels[c]);
        }
        workBuf = fxBuf;
      }

      // Soft Noise Gate BYPASSED by default so quiet consonants (f, s, ch, k, kh) never clip
      if (STUDIO_ZERO_NOISE_NR.gateEnabled) {
        const gateChannels = Array.from({ length: workBuf.numberOfChannels }, (_, c) =>
          new Float32Array(workBuf.getChannelData(c))
        );
        applySoftDownwardExpander(gateChannels, workBuf.sampleRate, {
          lookaheadMs: STUDIO_ZERO_NOISE_NR.gateLookaheadMs,
          thresholdDb: STUDIO_ZERO_NOISE_NR.gateThresholdDb,
          ratio: STUDIO_ZERO_NOISE_NR.gateRatio,
          floorDb: STUDIO_ZERO_NOISE_NR.gateFloorDb,
          attackMs: STUDIO_ZERO_NOISE_NR.gateAttackMs,
          holdMs: STUDIO_ZERO_NOISE_NR.gateHoldMs,
          releaseMs: STUDIO_ZERO_NOISE_NR.gateReleaseMs,
          fadeOutMs: STUDIO_ZERO_NOISE_NR.gateFadeOutMs,
        });
        const gatedBuf = ctx.createBuffer(
          workBuf.numberOfChannels,
          workBuf.length,
          workBuf.sampleRate
        );
        for (let c = 0; c < gateChannels.length; c++) {
          gatedBuf.getChannelData(c).set(gateChannels[c]);
        }
        workBuf = gatedBuf;
        gateLabel = `${STUDIO_ZERO_NOISE_NR.gateThresholdDb} dB (${STUDIO_ZERO_NOISE_NR.gateRatio}:1)`;
      }

      // 3. Clean Uncolored Leveling: Transparent 2:1 compressor (15ms atk / 120ms rel)
      const enhancePct = aiEnhanceEnabled ? aiEnhanceStrength : 0;
      if (enhancePct > 0) {
        setSimpleProgress(84, `Optional Vocal Enhance (${enhancePct}%) & leveling`);
        tonedBuf = await applyStudioVocalEnhancerOffline(workBuf, enhancePct);
      } else {
        setSimpleProgress(84, "Transparent 2:1 leveling (natural uncolored tone)");
        tonedBuf = await applyTransparentCompressorOffline(workBuf, {
          thresholdDb: -22,
          ratio: STUDIO_ZERO_NOISE_NR.compRatio, // 2:1
          kneeDb: 24,
          attackSec: STUDIO_ZERO_NOISE_NR.compAttackMs / 1000, // 15 ms
          releaseSec: STUDIO_ZERO_NOISE_NR.compReleaseMs / 1000, // 120 ms
        });
      }

      // 4. Final Loudness Normalization (-14.0 LUFS / -1.0 dBTP true-peak brickwall limiter)
      setSimpleProgress(94, "Normalizing to -14 LUFS / -1.0 dBTP");
      await normalizeBufferToLufs(
        tonedBuf,
        STUDIO_ZERO_NOISE_NR.targetLufs,
        STUDIO_ZERO_NOISE_NR.ceilingDb
      );

      noisePrintStatus.textContent = `Cleaned with ${engineLabel} (88/12 wet/dry, 12ms smooth, Gate OFF — consonants protected).`;
      noisePrintStatus.classList.add("has-print");
    } catch (wasmErr) {
      if (wasmErr && wasmErr.name === "AbortError") throw wasmErr;

      // FALLBACK PATH: WASM failed to load on older device — announce via aria-live & run two-pass spectral
      usedFallback = true;
      engineLabel = "Two-Pass Spectral Fallback";
      console.warn("RNNoise WASM failed, falling back to two-pass spectral subtraction:", wasmErr);
      announce(
        "AI neural model could not load on this device. Falling back to two-pass spectral noise reduction."
      );
      if (simpleModeStatus) {
        simpleModeStatus.textContent =
          "AI WASM unavailable — falling back to two-pass spectral noise reduction…";
      }

      const hpBuf = ctx.createBuffer(
        baseBuffer.numberOfChannels,
        baseBuffer.length,
        baseBuffer.sampleRate
      );
      for (let c = 0; c < baseBuffer.numberOfChannels; c++) {
        hpBuf.getChannelData(c).set(
          applyHighpass18dB(baseBuffer.getChannelData(c), 90, baseBuffer.sampleRate)
        );
      }
      preHpBakedIn = true;

      setSimpleProgress(14, "Fallback: Profiling quietest noise floor");
      const win = await findQuietestWindowAsync(hpBuf, 1.0, {
        minWindowSec: 0.4,
        preHighpassHz: 0,
        fallbackPercent: 0.10,
      });
      if (controller.signal.aborted) {
        const err = new Error("Automatic cleaning cancelled.");
        err.name = "AbortError";
        throw err;
      }
      selection = { start: win.startSec, end: win.endSec };
      engine.setSelection(selection);
      updateSelectionUI();

      const p1 = captureNoisePrint(hpBuf, selection.start, selection.end, {
        preHighpassHz: 0,
        fallbackWindows: win.fallbackWindows,
      });
      noisePrint = p1;
      noisePrintStatus.textContent = formatNoiseProfileStatus(win, p1);
      noisePrintStatus.classList.add("has-print");

      const pass1Buf = await applyNoisePrintToBufferAsync(ctx, hpBuf, p1, {
        reductionPercent: STUDIO_ZERO_NOISE_NR.reductionPercent,
        reduceByDb: STUDIO_ZERO_NOISE_NR.reduceByDb,
        roomTonePercent: 0,
        preHighpassHz: 0,
        residualFloorDb: STUDIO_ZERO_NOISE_NR.residualFloorDb,
        hfTemporalSmooth: STUDIO_ZERO_NOISE_NR.hfTemporalSmooth,
        alphaOverride: STUDIO_ZERO_NOISE_NR.alphaOverride,
        spectralFloorBeta: STUDIO_ZERO_NOISE_NR.spectralFloorBeta,
        continuousActiveAlpha: true,
        vocalProtectEnabled: true,
        transientRelaxMs: STUDIO_ZERO_NOISE_NR.transientRelaxMs,
        fanMode: true,
        signal: controller.signal,
        onProgress: ({ percent }) => {
          setSimpleProgress(14 + percent * 0.24, "Fallback Pass 1: Spectral subtraction");
        },
      });

      const p2 = captureNoisePrint(pass1Buf, selection.start, selection.end, {
        preHighpassHz: 0,
        fallbackWindows: win.fallbackWindows,
      });
      const pass2Buf = await applyNoisePrintToBufferAsync(ctx, pass1Buf, p2, {
        reductionPercent: STUDIO_ZERO_NOISE_NR.reductionPercent,
        reduceByDb: STUDIO_ZERO_NOISE_NR.reduceByDb,
        roomTonePercent: 0,
        preHighpassHz: 0,
        residualFloorDb: STUDIO_ZERO_NOISE_NR.residualFloorDb,
        hfTemporalSmooth: STUDIO_ZERO_NOISE_NR.hfTemporalSmooth,
        alphaOverride: STUDIO_ZERO_NOISE_NR.alphaOverride,
        spectralFloorBeta: STUDIO_ZERO_NOISE_NR.spectralFloorBeta,
        continuousActiveAlpha: true,
        vocalProtectEnabled: true,
        transientRelaxMs: STUDIO_ZERO_NOISE_NR.transientRelaxMs,
        fanMode: true,
        signal: controller.signal,
        onProgress: ({ percent }) => {
          setSimpleProgress(38 + percent * 0.22, "Fallback Pass 2: Residual hum removal");
        },
      });

      const fbChannels = Array.from({ length: pass2Buf.numberOfChannels }, (_, c) =>
        new Float32Array(pass2Buf.getChannelData(c))
      );
      await applyBackgroundVoiceSuppressionAsync(
        fbChannels,
        pass2Buf.sampleRate,
        STUDIO_ZERO_NOISE_NR.bgVoiceStrength,
        {
          thresholdDb: STUDIO_ZERO_NOISE_NR.bgVoiceThresholdDb,
          vocalEndHz: STUDIO_ZERO_NOISE_NR.bgVoiceEndHz,
          signal: controller.signal,
          onProgress: (p) => setSimpleProgress(60 + p * 0.14, "Fallback: Isolating main speaker"),
        }
      );

      if (STUDIO_ZERO_NOISE_NR.gateEnabled) {
        const autoThresh = estimateAdaptiveGateThresholdDb(fbChannels, pass2Buf.sampleRate, {
          marginDb: STUDIO_ZERO_NOISE_NR.fallbackGateMarginDb,
          minThreshDb: STUDIO_ZERO_NOISE_NR.fallbackGateMinThreshDb,
          maxThreshDb: STUDIO_ZERO_NOISE_NR.fallbackGateMaxThreshDb,
        });
        applySoftDownwardExpander(fbChannels, pass2Buf.sampleRate, {
          thresholdDb: autoThresh,
          ratio: STUDIO_ZERO_NOISE_NR.fallbackGateRatio,
          floorDb: STUDIO_ZERO_NOISE_NR.fallbackGateFloorDb,
          attackMs: STUDIO_ZERO_NOISE_NR.fallbackGateAttackMs,
          holdMs: STUDIO_ZERO_NOISE_NR.fallbackGateHoldMs,
          releaseMs: STUDIO_ZERO_NOISE_NR.fallbackGateReleaseMs,
          fadeOutMs: STUDIO_ZERO_NOISE_NR.gateFadeOutMs,
        });
        gateLabel = `${autoThresh} dB (fallback)`;
      } else {
        gateLabel = "OFF (consonant-safe)";
      }
      applyStudioDeEsser(fbChannels, pass2Buf.sampleRate, {
        centerHz: STUDIO_ZERO_NOISE_NR.deEsserCenterHz,
        q: 0.75,
        maxCutDb: STUDIO_ZERO_NOISE_NR.deEsserCutDb,
      });

      const preTone = ctx.createBuffer(
        pass2Buf.numberOfChannels,
        pass2Buf.length,
        pass2Buf.sampleRate
      );
      for (let c = 0; c < fbChannels.length; c++) {
        preTone.getChannelData(c).set(fbChannels[c]);
      }
      setSimpleProgress(86, "Fallback: Studio tone EQ, 3:1 compressor & -14 LUFS");
      tonedBuf = await applyStudioZeroNoiseToneOffline(preTone);
      await normalizeBufferToLufs(
        tonedBuf,
        STUDIO_ZERO_NOISE_NR.targetLufs,
        STUDIO_ZERO_NOISE_NR.ceilingDb
      );
    }

    // Bypass baked-in rack modules so live playback & export never double-process;
    // keep Noise Gate clearly OFF by default.
    effectsRack = effectsRack.map((mod) => ({
      ...mod,
      enabled: false,
      desc:
        mod.id === "noisegate"
          ? "OFF by default (prevents clipping soft consonants like f/s/ch/k)"
          : `${mod.desc} (applied)`,
    }));
    renderEffectsRack();
    engine.setRack(effectsRack, { rebuild: true });

    nrEnabled = false;
    nrApplied = true;
    nrProcessToggle.classList.remove("is-on");
    nrProcessToggle.setAttribute("aria-checked", "false");

    cleanedBufferRef = cloneAudioBuffer(ctx, tonedBuf);
    activeAbVersion = "cleaned";
    applyBuffer(tonedBuf, { preserveSelection: true });

    if (previewPanel && previewPanel.setMode) {
      previewPanel.setMode("reduced", { announceSwitch: false });
      updateSimpleCompareLabel();
    }
    if (rackStatusSub) {
      rackStatusSub.textContent = usedFallback
        ? `Studio Narration (Zero Noise) applied via spectral fallback — gate ${gateLabel}, -14.0 LUFS.`
        : `Studio Narration (Zero Noise) applied via ${engineLabel} — 80Hz 12dB/oct, 88/12 RNNoise, Gate OFF, 2:1 comp, -14.0 LUFS.`;
    }
    if (simpleModeStatus) {
      simpleModeStatus.textContent = usedFallback
        ? `Done (Spectral Fallback)! Gate ${gateLabel}, -14 LUFS / -1.0 dBTP. Press A to compare or D to download.`
        : `Done with ${engineLabel}! Gate OFF (consonants safe), 2:1 comp, -14 LUFS / -1.0 dBTP. Press A to compare or D to download.`;
    }
    announce(
      usedFallback
        ? `Done using two-pass spectral fallback with noise gate off. Press A to compare Original and Reduced, or D to download your clean WAV.`
        : `Done! Audio cleaned with Studio Narration Zero Noise: 80 Hertz 12 dB per octave filter, RNNoise AI with 88 percent wet and 12 percent dry blend plus 12 millisecond consonant smoothing, soft noise gate off to protect quiet consonants, EQ flat and bypassed, transparent 2 to 1 compressor, and minus 14 LUFS normalization with minus 1 dB true-peak limiter. Press A to compare Original and Reduced, or D to download your clean WAV.`
    );
    showToast(
      usedFallback
        ? "Cleaned with two-pass spectral fallback — ready to compare & download!"
        : "RNNoise AI neural cleanup complete — ready to compare and download!",
      3600,
      { skipAnnounce: true }
    );
  } catch (err) {
    if (err && err.name === "AbortError") {
      if (undoStack.length > 0) {
        undoStack.pop();
        updateHistoryButtons();
      }
      if (simpleModeStatus) simpleModeStatus.textContent = "Automatic cleaning cancelled.";
      showToast("Automatic cleaning cancelled.");
    } else {
      console.error("Studio Narration (Zero Noise) pipeline failed:", err);
      if (simpleModeStatus) simpleModeStatus.textContent = "Automatic cleaning failed. Please try again.";
      showError("Could not complete automatic cleaning on this file.");
    }
  } finally {
    activeProcessingAbort = null;
    if (spinnerSimpleClean) spinnerSimpleClean.hidden = true;
    if (simpleProgressBox) simpleProgressBox.hidden = true;
    if (btnSimpleClean) btnSimpleClean.disabled = !currentBuffer;
    if (btnPresetZeroNoise) btnPresetZeroNoise.disabled = false;
    if (btnPresetAudiolab) btnPresetAudiolab.disabled = false;
    if (btnAiCleanAll) btnAiCleanAll.disabled = false;
    btnRnnoiseClean.disabled = false;
    btnApplyNr.disabled = !noisePrint || !nrEnabled;
    if (btnAutoPickNoise) btnAutoPickNoise.disabled = !currentBuffer;
  }
}

async function runSimpleAutoClean() {
  return runStudioZeroNoisePipeline({ triggerSource: "simple" });
}

if (btnSimpleUpload) {
  btnSimpleUpload.addEventListener("click", () => {
    fileInput.click();
  });
}
if (btnSimpleClean) {
  btnSimpleClean.addEventListener("click", runSimpleAutoClean);
}
if (btnSimpleCompare) {
  btnSimpleCompare.addEventListener("click", handleCompareToggle);
}
if (btnSimpleDownload) {
  btnSimpleDownload.addEventListener("click", exportCleanWav);
}
if (btnCancelSimple) {
  btnCancelSimple.addEventListener("click", () => {
    if (activeProcessingAbort) {
      activeProcessingAbort.abort();
      if (simpleProgressText) simpleProgressText.textContent = "Cancelling…";
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Real-Time RNNoise 48kHz Voice Recorder (loads directly into Studio)        */
/* -------------------------------------------------------------------------- */

let voiceFocusEnabled = true;
let mediaRecorder = null;
let mediaStream = null;
let recAudioCtx = null;
let rnnoiseNode = null;
let usingRnnoiseWorklet = false;
let recAnalyser = null;
let recTimerId = null;
let recWaveRaf = null;
let recStartMs = 0;
let recChunks = [];
let isRecording = false;
let processedBusGain = null;
let rawBusGain = null;

function drawIdleRecWave() {
  const w = liveWaveCanvas.width;
  const h = liveWaveCanvas.height;
  liveWaveCtx.clearRect(0, 0, w, h);
  liveWaveCtx.fillStyle = "rgba(0, 212, 180, 0.28)";
  const bars = 40;
  const step = w / bars;
  for (let i = 0; i < bars; i++) {
    liveWaveCtx.fillRect(i * step + 2, h / 2 - 2, Math.max(2, step * 0.45), 4);
  }
}

function drawLiveRecWave() {
  if (!recAnalyser) return;
  const data = new Uint8Array(recAnalyser.fftSize);
  const w = liveWaveCanvas.width;
  const h = liveWaveCanvas.height;
  const render = () => {
    recWaveRaf = requestAnimationFrame(render);
    recAnalyser.getByteTimeDomainData(data);
    liveWaveCtx.clearRect(0, 0, w, h);
    liveWaveCtx.strokeStyle = "#00d4b4";
    liveWaveCtx.lineWidth = 2;
    liveWaveCtx.beginPath();
    const slice = w / data.length;
    for (let i = 0; i < data.length; i++) {
      const y = h / 2 + ((data[i] - 128) / 128) * (h * 0.45);
      if (i === 0) liveWaveCtx.moveTo(0, y);
      else liveWaveCtx.lineTo(i * slice, y);
    }
    liveWaveCtx.stroke();
  };
  render();
}

function applyVoiceFocusBus() {
  if (!recAudioCtx || !processedBusGain || !rawBusGain) return;
  const now = recAudioCtx.currentTime;
  processedBusGain.gain.setTargetAtTime(voiceFocusEnabled ? 1 : 0, now, 0.015);
  rawBusGain.gain.setTargetAtTime(voiceFocusEnabled ? 0 : 1, now, 0.015);
}

voiceFocusToggle.addEventListener("click", () => {
  voiceFocusEnabled = !voiceFocusEnabled;
  voiceFocusToggle.classList.toggle("is-on", voiceFocusEnabled);
  voiceFocusToggle.setAttribute("aria-checked", String(voiceFocusEnabled));
  applyVoiceFocusBus();
  announce(`Real-time Voice Focus ${voiceFocusEnabled ? "enabled" : "disabled"}`);
  if (isRecording) {
    liveAiBadge.hidden = !(voiceFocusEnabled && usingRnnoiseWorklet);
    recordStatus.textContent = voiceFocusEnabled
      ? usingRnnoiseWorklet
        ? "Recording with RNNoise AI..."
        : "Recording with mic filters..."
      : "Recording raw audio...";
  }
});

function cleanupRecorder() {
  if (recWaveRaf) {
    cancelAnimationFrame(recWaveRaf);
    recWaveRaf = null;
  }
  if (recTimerId) {
    clearInterval(recTimerId);
    recTimerId = null;
  }
  if (rnnoiseNode) {
    try {
      rnnoiseNode.port.postMessage("destroy");
      rnnoiseNode.disconnect();
    } catch {
      // Ignore
    }
    rnnoiseNode = null;
  }
  usingRnnoiseWorklet = false;
  recAnalyser = null;
  processedBusGain = null;
  rawBusGain = null;
  if (recAudioCtx) {
    recAudioCtx.close().catch(() => {});
    recAudioCtx = null;
  }
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  liveAiBadge.hidden = true;
  drawIdleRecWave();
}

function pickMimeType() {
  const list = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) {
    return "";
  }
  return list.find((m) => MediaRecorder.isTypeSupported(m)) || "";
}

async function startRecording() {
  showError("");
  if (previewPanel && previewPanel.isPlaying()) {
    previewPanel.stop();
  }
  if (engine.isPlaying) {
    engine.pause();
    setPlayButtonState(false);
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showError("Voice recording is not supported in this browser.");
    return;
  }

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        noiseSuppression: voiceFocusEnabled,
        echoCancellation: voiceFocusEnabled,
        autoGainControl: voiceFocusEnabled,
      },
    });
  } catch {
    showError("Microphone permission denied. Please allow access in browser settings.");
    return;
  }

  let recStream = mediaStream;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (AudioCtx) {
    try {
      try {
        recAudioCtx = new AudioCtx({ sampleRate: RNNOISE_SAMPLE_RATE });
      } catch {
        recAudioCtx = new AudioCtx();
      }
      if (recAudioCtx.state === "suspended") {
        await recAudioCtx.resume().catch(() => {});
      }

      const micSource = recAudioCtx.createMediaStreamSource(mediaStream);
      processedBusGain = recAudioCtx.createGain();
      rawBusGain = recAudioCtx.createGain();
      recAnalyser = recAudioCtx.createAnalyser();
      recAnalyser.fftSize = 256;

      micSource.connect(rawBusGain);
      rawBusGain.connect(recAnalyser);

      usingRnnoiseWorklet = false;
      if (
        recAudioCtx.sampleRate === RNNOISE_SAMPLE_RATE &&
        recAudioCtx.audioWorklet
      ) {
        try {
          rnnoiseNode = await createRnnoiseWorkletNode(recAudioCtx, 1);
          const hp = recAudioCtx.createBiquadFilter();
          hp.type = "highpass";
          hp.frequency.value = 100;
          hp.Q.value = 0.707;
          const comp = recAudioCtx.createDynamicsCompressor();
          comp.threshold.value = -22;
          comp.ratio.value = 3;
          comp.knee.value = 18;
          comp.attack.value = 0.008;
          comp.release.value = 0.18;
          micSource.connect(rnnoiseNode);
          rnnoiseNode.connect(hp);
          hp.connect(comp);
          comp.connect(processedBusGain);
          processedBusGain.connect(recAnalyser);
          usingRnnoiseWorklet = true;
        } catch (err) {
          console.warn("RNNoise worklet unavailable, using filter chain:", err);
          rnnoiseNode = null;
        }
      }

      if (!usingRnnoiseWorklet) {
        const hp = recAudioCtx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 120;
        const lp = recAudioCtx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 7500;
        micSource.connect(hp);
        hp.connect(lp);
        lp.connect(processedBusGain);
        processedBusGain.connect(recAnalyser);
      }

      if (typeof recAudioCtx.createMediaStreamDestination === "function") {
        const dest = recAudioCtx.createMediaStreamDestination();
        recAnalyser.connect(dest);
        if (dest.stream.getAudioTracks().length > 0) {
          recStream = dest.stream;
        }
      }

      applyVoiceFocusBus();
      drawLiveRecWave();
    } catch (err) {
      console.warn("Live graph failed, recording raw mic:", err);
      recStream = mediaStream;
    }
  }

  const mime = pickMimeType();
  try {
    mediaRecorder = mime
      ? new MediaRecorder(recStream, { mimeType: mime })
      : new MediaRecorder(recStream);
  } catch {
    cleanupRecorder();
    showError("Could not start audio recorder.");
    return;
  }

  recChunks = [];
  isRecording = true;
  recStartMs = Date.now();
  recordBtn.classList.add("is-recording");
  transportRecord.classList.add("is-recording");
  recordBtn.setAttribute("aria-pressed", "true");
  recordBtn.setAttribute("aria-label", "Stop recording");
  transportRecord.setAttribute("aria-label", "Stop recording voice");
  recordTimer.textContent = "00:00";
  liveAiBadge.hidden = !(voiceFocusEnabled && usingRnnoiseWorklet);
  recordStatus.classList.add("is-recording");
  recordStatus.textContent = voiceFocusEnabled
    ? usingRnnoiseWorklet
      ? "Recording with RNNoise AI..."
      : "Recording with mic filters..."
    : "Recording raw audio...";
  announce("Recording started — microphone active");

  recTimerId = setInterval(() => {
    recordTimer.textContent = formatClock((Date.now() - recStartMs) / 1000);
  }, 250);

  mediaRecorder.addEventListener("dataavailable", (e) => {
    if (e.data && e.data.size > 0) recChunks.push(e.data);
  });

  mediaRecorder.addEventListener("stop", async () => {
    const finalMime = mediaRecorder.mimeType || mime || "audio/webm";
    const blob = new Blob(recChunks, { type: finalMime });
    isRecording = false;
    recordBtn.classList.remove("is-recording");
    transportRecord.classList.remove("is-recording");
    recordBtn.setAttribute("aria-pressed", "false");
    recordBtn.setAttribute("aria-label", "Start recording");
    transportRecord.setAttribute("aria-label", "Record voice");
    recordStatus.classList.remove("is-recording");
    recordStatus.textContent = "Tap to record directly into the editor";
    announce("Recording stopped");
    cleanupRecorder();

    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "-");
    await loadBlobIntoStudio(blob, `recording-${stamp}.wav`);
  });

  mediaRecorder.start();
}

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    mediaRecorder.stop();
  }
}

recordBtn.addEventListener("click", () => {
  if (isRecording) stopRecording();
  else startRecording();
});

drawIdleRecWave();

/* -------------------------------------------------------------------------- */
/* Guide Modal & Dismissible First-Time Hint                                  */
/* -------------------------------------------------------------------------- */

const GUIDE_HINT_KEY = "vocalclean_guide_hint_dismissed";
const btnOpenGuide = document.getElementById("btn-open-guide");
const guideModal = document.getElementById("guide-modal");
const btnCloseGuide = document.getElementById("btn-close-guide");
const btnGuideDone = document.getElementById("btn-guide-done");
const guideHint = document.getElementById("guide-hint");
const btnHintOpenGuide = document.getElementById("btn-hint-open-guide");
const btnDismissHint = document.getElementById("btn-dismiss-hint");

function dismissGuideHint() {
  if (guideHint) guideHint.hidden = true;
  try {
    localStorage.setItem(GUIDE_HINT_KEY, "1");
  } catch {
    // Ignore storage errors in restricted WebViews
  }
}

try {
  if (localStorage.getItem(GUIDE_HINT_KEY) === "1" && guideHint) {
    guideHint.hidden = true;
  }
} catch {
  // Ignore
}

let lastFocusedBeforeModal = null;

function getModalFocusableElements() {
  if (!guideModal) return [];
  return Array.from(
    guideModal.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null);
}

function openGuideModal() {
  if (!guideModal) return;
  lastFocusedBeforeModal = document.activeElement;
  dismissGuideHint();
  guideModal.hidden = false;
  document.body.classList.add("modal-open");
  if (appRoot) {
    appRoot.setAttribute("aria-hidden", "true");
    appRoot.inert = true;
  }
  if (btnOpenGuide) btnOpenGuide.setAttribute("aria-expanded", "true");
  if (btnCloseGuide) btnCloseGuide.focus();
}

function closeGuideModal() {
  if (!guideModal || guideModal.hidden) return;
  guideModal.hidden = true;
  document.body.classList.remove("modal-open");
  if (appRoot) {
    appRoot.removeAttribute("aria-hidden");
    appRoot.inert = false;
  }
  if (btnOpenGuide) {
    btnOpenGuide.setAttribute("aria-expanded", "false");
  }
  const returnTarget =
    lastFocusedBeforeModal && document.contains(lastFocusedBeforeModal)
      ? lastFocusedBeforeModal
      : btnOpenGuide;
  if (returnTarget && typeof returnTarget.focus === "function") {
    returnTarget.focus();
  }
  lastFocusedBeforeModal = null;
}

if (btnOpenGuide) btnOpenGuide.addEventListener("click", openGuideModal);
if (btnHintOpenGuide) btnHintOpenGuide.addEventListener("click", openGuideModal);
if (btnDismissHint) {
  btnDismissHint.addEventListener("click", () => {
    dismissGuideHint();
    announce("Guide tip dismissed");
  });
}
if (btnCloseGuide) btnCloseGuide.addEventListener("click", closeGuideModal);
if (btnGuideDone) btnGuideDone.addEventListener("click", closeGuideModal);

if (guideModal) {
  guideModal.addEventListener("click", (e) => {
    if (e.target === guideModal) {
      closeGuideModal();
    }
  });
}

window.addEventListener("keydown", (e) => {
  if (!guideModal || guideModal.hidden) return;

  if (e.key === "Escape") {
    e.preventDefault();
    closeGuideModal();
    return;
  }

  // Strict keyboard focus trap inside the Guide modal
  if (e.key === "Tab") {
    const focusables = getModalFocusableElements();
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !guideModal.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last || !guideModal.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  }
});

// Initialize Before vs. After Preview Controller
previewPanel = createBeforeAfterPreviewController({
  getContext: () => engine.ensureContext(),
  getMainState: () => ({
    currentBuffer,
    originalBuffer: originalLoadedBuffer,
    cleanedBuffer: cleanedBufferRef,
    selection,
    noisePrint,
    nrEnabled,
    nrApplied,
    nrPercent,
    nrReduceDb,
    roomTonePercent,
    preHighpassHz,
    residualFloorDb: activeResidualFloorDb,
    hfTemporalSmooth: activeHfTemporalSmooth,
    alphaOverride: activeAlphaOverride,
    spectralFloorBeta: activeSpectralFloorBeta,
    continuousActiveAlpha: activeContinuousAlpha,
    vocalProtectEnabled: aiDetailEnabled && aiDetailStrength > 0,
    transientRelaxMs: AUDIOLAB_CLEAN_NR.transientRelaxMs,
    preHpBakedIn,
    fanMode: activeFanMode,
    targetLufs: activeTargetLufs,
    rack: effectsRack,
  }),
  onStopMainPlayback: () => {
    if (engine.isPlaying) {
      engine.pause();
      setPlayButtonState(false);
      updateTimecodeDisplay();
      renderCanvases();
    }
  },
  announce,
});

window.addEventListener("beforeunload", () => {
  if (previewPanel) previewPanel.stop();
  cleanupRecorder();
  engine.destroy();
});
