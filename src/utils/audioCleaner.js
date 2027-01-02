/**
 * Real AI noise suppression engine powered by RNNoise (WebAssembly).
 *
 * Bundled locally inside `src/vendor/rnnoise/` so it works completely offline
 * with zero backend server — in desktop browsers, mobile browsers, and
 * Android Capacitor APKs.
 *
 * Assets used:
 * - Real-time AudioWorklet (48 kHz): `workletProcessor.js` + `rnnoise_simd.wasm` / `rnnoise.wasm`
 *   (from @sapphi-red/web-noise-suppressor / @shiguredo/rnnoise-wasm)
 * - Offline frame-by-frame (480 samples @ 48 kHz): `rnnoise-jitsi.js` + `rnnoise-jitsi.wasm`
 *   (from @jitsi/rnnoise-wasm)
 */

import createRNNWasmModule from "../vendor/rnnoise/rnnoise-jitsi.js";

export const RNNOISE_SAMPLE_RATE = 48000;
export const RNNOISE_FRAME_SIZE = 480;
export const RNNOISE_PROCESSOR_ID = "@sapphi-red/web-noise-suppressor/rnnoise";

const EPS = 1e-10;
const PCM_SCALE = 32767;
const PEAK_CEILING = 0.94; // Strict makeup limit: never boost quiet parts/hiss

const WORKLET_URL = new URL(
  "../vendor/rnnoise/workletProcessor.js",
  import.meta.url
).href;
const WORKLET_WASM_URL = new URL(
  "../vendor/rnnoise/rnnoise.wasm",
  import.meta.url
).href;
const WORKLET_SIMD_WASM_URL = new URL(
  "../vendor/rnnoise/rnnoise_simd.wasm",
  import.meta.url
).href;
const OFFLINE_WASM_URL = new URL(
  "../vendor/rnnoise/rnnoise-jitsi.wasm",
  import.meta.url
).href;

export const CLEANING_PRESETS = {
  light: {
    id: "light",
    label: "Light",
    summary: "RNNoise AI • 100 Hz HP • +2 dB vocal clarity",
    highpassHz: 100,
    vocalBoostDb: 2,
    vadThreshold: 0.0, // Pure RNNoise output, zero extra muting
    vadFloorGain: 1.0,
    vadHoldFrames: 18,
    compressorThreshold: -18,
    compressorRatio: 2,
    compressorKnee: 24,
    compressorAttack: 0.008,
    compressorRelease: 0.18,
  },
  medium: {
    id: "medium",
    label: "Medium",
    summary: "RNNoise AI • 100 Hz HP • +3 dB vocal boost",
    highpassHz: 100,
    vocalBoostDb: 3,
    vadThreshold: 0.24,
    vadFloorGain: 0.03, // ~ -30 dB on non-speech frames so hiss stays silent
    vadHoldFrames: 16, // ~160 ms hold tail prevents clipping word endings
    compressorThreshold: -22,
    compressorRatio: 2.5,
    compressorKnee: 20,
    compressorAttack: 0.008,
    compressorRelease: 0.18,
  },
  aggressive: {
    id: "aggressive",
    label: "Aggressive",
    summary: "RNNoise AI • 120 Hz HP • +3 dB boost • deep silence",
    highpassHz: 120,
    vocalBoostDb: 3,
    vadThreshold: 0.38,
    vadFloorGain: 0.0015, // ~ -56 dB mute between spoken words
    vadHoldFrames: 12, // ~120 ms hold tail
    compressorThreshold: -22,
    compressorRatio: 3,
    compressorKnee: 16,
    compressorAttack: 0.006,
    compressorRelease: 0.16,
  },
};

/* -------------------------------------------------------------------------- */
/* Cached WASM Loaders (Offline + Real-time Worklet)                          */
/* -------------------------------------------------------------------------- */

let offlineRnnoisePromise = null;
let workletWasmBinaryPromise = null;

async function supportsWasmSimd() {
  try {
    return WebAssembly.validate(
      new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10,
        1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
      ])
    );
  } catch {
    return false;
  }
}

export async function loadOfflineRnnoiseModule(wasmBinaryOverride = null) {
  if (wasmBinaryOverride) {
    return createRNNWasmModule({ wasmBinary: wasmBinaryOverride });
  }
  if (!offlineRnnoisePromise) {
    offlineRnnoisePromise = (async () => {
      const response = await fetch(OFFLINE_WASM_URL, {
        credentials: "same-origin",
      });
      if (!response.ok) {
        throw new Error(
          `Failed to load RNNoise WASM (${response.status} ${response.statusText})`
        );
      }
      const wasmBinary = await response.arrayBuffer();
      return createRNNWasmModule({ wasmBinary });
    })().catch((err) => {
      offlineRnnoisePromise = null;
      throw err;
    });
  }
  return offlineRnnoisePromise;
}

export async function loadWorkletRnnoiseWasmBinary() {
  if (!workletWasmBinaryPromise) {
    workletWasmBinaryPromise = (async () => {
      const useSimd = await supportsWasmSimd();
      const targetUrl = useSimd ? WORKLET_SIMD_WASM_URL : WORKLET_WASM_URL;
      const response = await fetch(targetUrl, { credentials: "same-origin" });
      if (!response.ok) {
        throw new Error(
          `Failed to load RNNoise worklet WASM (${response.status} ${response.statusText})`
        );
      }
      return response.arrayBuffer();
    })().catch((err) => {
      workletWasmBinaryPromise = null;
      throw err;
    });
  }
  return workletWasmBinaryPromise;
}

/**
 * Registers the RNNoise AudioWorkletProcessor on a 48 kHz AudioContext and
 * returns a fresh AudioWorkletNode ready for real-time mic noise suppression.
 *
 * @param {AudioContext} audioContext
 * @param {number} [maxChannels=1]
 * @returns {Promise<AudioWorkletNode>}
 */
export async function createRnnoiseWorkletNode(audioContext, maxChannels = 1) {
  if (!audioContext || !audioContext.audioWorklet) {
    throw new Error("AudioWorklet is not supported in this browser.");
  }

  const [wasmBinary] = await Promise.all([
    loadWorkletRnnoiseWasmBinary(),
    audioContext.audioWorklet.addModule(WORKLET_URL),
  ]);

  // Slice a fresh ArrayBuffer copy so the cached binary is never detached
  return new AudioWorkletNode(audioContext, RNNOISE_PROCESSOR_ID, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [maxChannels],
    processorOptions: {
      maxChannels,
      wasmBinary: wasmBinary.slice(0),
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function linearToDb(val) {
  return 20 * Math.log10(Math.max(val, 1e-8));
}

function measureQuietFloorRms(channelData, sampleRate) {
  const frameSize = Math.max(48, Math.floor(sampleRate * 0.02)); // 20 ms
  const numFrames = Math.floor(channelData.length / frameSize);
  if (numFrames === 0) return 0;

  const energies = [];
  for (let f = 0; f < numFrames; f++) {
    const start = f * frameSize;
    let sumSq = 0;
    for (let i = 0; i < frameSize; i++) {
      const s = channelData[start + i];
      sumSq += s * s;
    }
    energies.push(Math.sqrt(sumSq / frameSize));
  }
  energies.sort((a, b) => a - b);
  const cutoff = Math.max(1, Math.floor(energies.length * 0.2));
  let sum = 0;
  for (let i = 0; i < cutoff; i++) {
    sum += energies[i];
  }
  return sum / cutoff;
}

/**
 * Encodes an AudioBuffer into a 16-bit PCM WAV Blob.
 * @param {AudioBuffer} audioBuffer
 * @returns {Blob}
 */
export function encodeAudioBufferToWav(audioBuffer) {
  const numChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const numFrames = audioBuffer.length;
  const bytesPerSample = 2; // 16-bit PCM
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset, text) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");

  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // 16-bit

  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(
        offset,
        sample < 0 ? sample * 0x8000 : sample * 0x7fff,
        true
      );
      offset += 2;
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}

/* -------------------------------------------------------------------------- */
/* Offline RNNoise Frame-by-Frame Processor (480 samples @ 48 kHz)            */
/* -------------------------------------------------------------------------- */

/**
 * Runs RNNoise neural noise suppression frame-by-frame (480 samples @ 48 kHz)
 * across one or more Float32Array channels.
 *
 * Also applies an optional VAD-assisted soft muting envelope on confirmed
 * non-speech frames (Medium / Aggressive presets) so residual hiss stays silent.
 *
 * @param {object} rnnoiseMod
 * @param {Float32Array[]} channels
 * @param {object} preset
 * @returns {{ channels: Float32Array[], avgVad: number }}
 */
export function processChannelsWithRnnoise(rnnoiseMod, channels, preset) {
  const numChannels = channels.length;
  const numSamples = channels[0].length;
  const frameCount = Math.ceil(numSamples / RNNOISE_FRAME_SIZE);
  const outputs = channels.map(() => new Float32Array(numSamples));
  const vads = new Float32Array(frameCount);

  const states = [];
  const inPtr = rnnoiseMod._malloc(RNNOISE_FRAME_SIZE * 4);
  const outPtr = rnnoiseMod._malloc(RNNOISE_FRAME_SIZE * 4);
  const frameBuf = new Float32Array(RNNOISE_FRAME_SIZE);

  if (!inPtr || !outPtr) {
    if (inPtr) rnnoiseMod._free(inPtr);
    if (outPtr) rnnoiseMod._free(outPtr);
    throw new Error("Failed to allocate RNNoise PCM buffers.");
  }

  try {
    for (let c = 0; c < numChannels; c++) {
      const state = rnnoiseMod._rnnoise_create();
      if (!state) {
        throw new Error("Failed to create RNNoise denoiser state.");
      }
      states.push(state);
    }

    const inHeapIdx = inPtr >> 2;
    const outHeapIdx = outPtr >> 2;
    let vadSum = 0;

    for (let f = 0; f < frameCount; f++) {
      const offset = f * RNNOISE_FRAME_SIZE;
      const validLen = Math.min(RNNOISE_FRAME_SIZE, numSamples - offset);
      let maxFrameVad = 0;

      for (let c = 0; c < numChannels; c++) {
        const src = channels[c];
        const dst = outputs[c];

        for (let i = 0; i < validLen; i++) {
          frameBuf[i] = src[offset + i] * PCM_SCALE;
        }
        if (validLen < RNNOISE_FRAME_SIZE) {
          frameBuf.fill(0, validLen);
        }

        rnnoiseMod.HEAPF32.set(frameBuf, inHeapIdx);
        const vad = rnnoiseMod._rnnoise_process_frame(states[c], outPtr, inPtr);
        if (vad > maxFrameVad) maxFrameVad = vad;

        const denoised = rnnoiseMod.HEAPF32.subarray(
          outHeapIdx,
          outHeapIdx + validLen
        );
        for (let i = 0; i < validLen; i++) {
          dst[offset + i] = denoised[i] / PCM_SCALE;
        }
      }

      vads[f] = maxFrameVad;
      vadSum += maxFrameVad;
    }

    // Optional VAD-guided soft attenuation (never boosts gain above 1.0!)
    if (preset.vadThreshold > 0 && preset.vadFloorGain < 1.0) {
      let holdCounter = 0;
      let prevGain = preset.vadFloorGain;

      // Apply subtle 1-frame lookahead so speech onsets open cleanly
      for (let f = 0; f < frameCount; f++) {
        const offset = f * RNNOISE_FRAME_SIZE;
        const validLen = Math.min(RNNOISE_FRAME_SIZE, numSamples - offset);
        const vadNow = vads[f];
        const vadNext = f + 1 < frameCount ? vads[f + 1] : vadNow;
        const vadLevel = Math.max(vadNow, vadNext * 0.9);

        let targetGain;
        if (vadLevel >= preset.vadThreshold) {
          targetGain = 1.0;
          holdCounter = preset.vadHoldFrames;
        } else if (holdCounter > 0) {
          targetGain = 1.0;
          holdCounter--;
        } else {
          targetGain = preset.vadFloorGain;
        }

        const startGain = prevGain;
        const endGain =
          targetGain > startGain
            ? targetGain // Fast open on speech onset
            : startGain * 0.45 + targetGain * 0.55; // Smooth close

        const invLen = validLen > 1 ? 1 / (validLen - 1) : 1;
        for (let c = 0; c < numChannels; c++) {
          const dst = outputs[c];
          for (let i = 0; i < validLen; i++) {
            const g = startGain + (endGain - startGain) * (i * invLen);
            dst[offset + i] *= g;
          }
        }
        prevGain = endGain;
      }
    }

    return {
      channels: outputs,
      avgVad: frameCount > 0 ? vadSum / frameCount : 0,
    };
  } finally {
    for (let c = 0; c < states.length; c++) {
      rnnoiseMod._rnnoise_destroy(states[c]);
    }
    rnnoiseMod._free(inPtr);
    rnnoiseMod._free(outPtr);
  }
}

/* -------------------------------------------------------------------------- */
/* Full Offline Cleaning Pipeline                                             */
/* -------------------------------------------------------------------------- */

/**
 * Decodes an audio Blob/File, resamples to 48 kHz, runs frame-by-frame
 * RNNoise WASM suppression (480 samples/frame), applies mild high-pass +
 * gentle vocal EQ (+3 dB at 2.5 kHz) + subtle compressor with strict makeup
 * gain limit (never boosts quiet hiss), and exports a 16-bit PCM .wav Blob.
 *
 * @param {Blob} sourceBlob
 * @param {"light" | "medium" | "aggressive"} [strength="medium"]
 * @returns {Promise<{
 *   wavBlob: Blob,
 *   duration: number,
 *   sampleRate: number,
 *   numberOfChannels: number,
 *   noiseReductionDb: number,
 *   engine: string,
 *   preset: object
 * }>}
 */
export async function cleanAudio(sourceBlob, strength = "medium") {
  const preset =
    CLEANING_PRESETS[String(strength).toLowerCase()] || CLEANING_PRESETS.medium;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;

  if (!AudioCtx || !OfflineCtx) {
    throw new Error("OfflineAudioContext is not supported in this browser.");
  }

  // Decode input audio and load RNNoise WASM in parallel
  const [arrayBuffer, rnnoiseMod] = await Promise.all([
    sourceBlob.arrayBuffer(),
    loadOfflineRnnoiseModule(),
  ]);

  const decodeCtx = new AudioCtx();
  let decodedBuffer;
  try {
    decodedBuffer = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    decodeCtx.close().catch(() => {});
  }

  const numChannels = decodedBuffer.numberOfChannels;
  const targetLength = Math.max(
    RNNOISE_FRAME_SIZE,
    Math.ceil(decodedBuffer.duration * RNNOISE_SAMPLE_RATE)
  );

  // Step 1: Resample cleanly to 48 kHz (required by RNNoise)
  let resampledBuffer;
  if (decodedBuffer.sampleRate === RNNOISE_SAMPLE_RATE) {
    resampledBuffer = decodedBuffer;
  } else {
    const resampleCtx = new OfflineCtx(
      numChannels,
      targetLength,
      RNNOISE_SAMPLE_RATE
    );
    const src = resampleCtx.createBufferSource();
    src.buffer = decodedBuffer;
    src.connect(resampleCtx.destination);
    src.start(0);
    resampledBuffer = await resampleCtx.startRendering();
  }

  const inputChannels = [];
  for (let c = 0; c < numChannels; c++) {
    inputChannels.push(new Float32Array(resampledBuffer.getChannelData(c)));
  }

  const preNoiseFloorRms = measureQuietFloorRms(
    inputChannels[0],
    RNNOISE_SAMPLE_RATE
  );

  // Step 2: Frame-by-frame RNNoise WASM suppression (480 samples @ 48 kHz)
  const { channels: denoisedChannels } = processChannelsWithRnnoise(
    rnnoiseMod,
    inputChannels,
    preset
  );

  // Step 3: Post-RNNoise mild High-Pass (100/120 Hz) + gentle vocal boost
  // (+3 dB at 2.5 kHz) + subtle Compressor (never over-boosting noise)
  const postCtx = new OfflineCtx(
    numChannels,
    denoisedChannels[0].length,
    RNNOISE_SAMPLE_RATE
  );
  const denoisedBuffer = postCtx.createBuffer(
    numChannels,
    denoisedChannels[0].length,
    RNNOISE_SAMPLE_RATE
  );
  for (let c = 0; c < numChannels; c++) {
    denoisedBuffer.getChannelData(c).set(denoisedChannels[c]);
  }

  const postSource = postCtx.createBufferSource();
  postSource.buffer = denoisedBuffer;

  const highpass = postCtx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = preset.highpassHz;
  highpass.Q.value = 0.707;

  const vocalEq = postCtx.createBiquadFilter();
  vocalEq.type = "peaking";
  vocalEq.frequency.value = 2500;
  vocalEq.Q.value = 1.0;
  vocalEq.gain.value = preset.vocalBoostDb;

  const compressor = postCtx.createDynamicsCompressor();
  compressor.threshold.value = preset.compressorThreshold;
  compressor.ratio.value = preset.compressorRatio;
  compressor.knee.value = preset.compressorKnee;
  compressor.attack.value = preset.compressorAttack;
  compressor.release.value = preset.compressorRelease;

  postSource.connect(highpass);
  highpass.connect(vocalEq);
  vocalEq.connect(compressor);
  compressor.connect(postCtx.destination);
  postSource.start(0);

  const renderedBuffer = await postCtx.startRendering();

  // Step 4: Strict Makeup Gain Limit (ONLY attenuate peaks > PEAK_CEILING;
  // NEVER amplify quiet audio so background hiss always stays silent)
  let peak = 0;
  for (let c = 0; c < numChannels; c++) {
    const data = renderedBuffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const abs = Math.abs(data[i]);
      if (abs > peak) peak = abs;
    }
  }

  if (peak > PEAK_CEILING) {
    const attenuate = PEAK_CEILING / peak;
    for (let c = 0; c < numChannels; c++) {
      const data = renderedBuffer.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        data[i] *= attenuate;
      }
    }
  }

  const postNoiseFloorRms = measureQuietFloorRms(
    renderedBuffer.getChannelData(0),
    RNNOISE_SAMPLE_RATE
  );
  const noiseReductionDb =
    preNoiseFloorRms > 1e-6
      ? Math.max(
          0,
          Math.round(
            linearToDb(preNoiseFloorRms + EPS) -
              linearToDb(postNoiseFloorRms + EPS)
          )
        )
      : 0;

  const wavBlob = encodeAudioBufferToWav(renderedBuffer);

  return {
    wavBlob,
    duration: renderedBuffer.duration,
    sampleRate: renderedBuffer.sampleRate,
    numberOfChannels: renderedBuffer.numberOfChannels,
    noiseReductionDb,
    engine: "RNNoise WASM",
    preset,
  };
}

/* -------------------------------------------------------------------------- */
/* Manual Studio Editor (Real-time graph + Offline .wav export)               */
/* -------------------------------------------------------------------------- */

export const DEFAULT_MANUAL_SETTINGS = Object.freeze({
  lowCutHz: 100, // 20 Hz .. 300 Hz
  highCutHz: 10000, // 4000 Hz .. 16000 Hz
  vocalClarityDb: 4, // 2.5 kHz peaking EQ, -6 dB .. +12 dB
  bassWarmthDb: 0, // 180 Hz low-shelf, -10 dB .. +10 dB
  gateThresholdDb: -40, // -60 dB .. -15 dB
  compressionRatio: 4, // 1:1 .. 10:1
  outputGain: 1.0, // 0.5x .. 2.0x
});

export function normalizeManualSettings(raw = {}) {
  const clamp = (val, min, max, fallback) => {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
  };

  return {
    lowCutHz: clamp(raw.lowCutHz, 20, 300, DEFAULT_MANUAL_SETTINGS.lowCutHz),
    highCutHz: clamp(
      raw.highCutHz,
      4000,
      16000,
      DEFAULT_MANUAL_SETTINGS.highCutHz
    ),
    vocalClarityDb: clamp(
      raw.vocalClarityDb,
      -6,
      12,
      DEFAULT_MANUAL_SETTINGS.vocalClarityDb
    ),
    bassWarmthDb: clamp(
      raw.bassWarmthDb,
      -10,
      10,
      DEFAULT_MANUAL_SETTINGS.bassWarmthDb
    ),
    gateThresholdDb: clamp(
      raw.gateThresholdDb,
      -60,
      -15,
      DEFAULT_MANUAL_SETTINGS.gateThresholdDb
    ),
    compressionRatio: clamp(
      raw.compressionRatio,
      1,
      10,
      DEFAULT_MANUAL_SETTINGS.compressionRatio
    ),
    outputGain: clamp(
      raw.outputGain,
      0.5,
      2.0,
      DEFAULT_MANUAL_SETTINGS.outputGain
    ),
  };
}

/**
 * Builds the Manual Studio processing chain for either a real-time
 * AudioContext (with live gateAnalyser + gateGain) or an OfflineAudioContext.
 *
 * Chain:
 *   High-Pass (lowCutHz)
 *     -> Low-Pass (highCutHz)
 *     -> Low-Shelf 180 Hz (bassWarmthDb)
 *     -> Peaking EQ 2.5 kHz (vocalClarityDb)
 *     -> [Optional real-time Gate Analyser + Gate Gain]
 *     -> DynamicsCompressor (threshold -24 dB, ratio = compressionRatio)
 *     -> GainNode (outputGain)
 */
export function createManualProcessingGraph(
  audioContext,
  initialSettings = DEFAULT_MANUAL_SETTINGS,
  options = {}
) {
  const settings = normalizeManualSettings(initialSettings);
  const includeRealtimeGate = Boolean(options.includeRealtimeGate);

  const highpass = audioContext.createBiquadFilter();
  highpass.type = "highpass";
  highpass.Q.value = 0.707;

  const lowpass = audioContext.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.Q.value = 0.707;

  const bassShelf = audioContext.createBiquadFilter();
  bassShelf.type = "lowshelf";
  bassShelf.frequency.value = 180;

  const vocalEq = audioContext.createBiquadFilter();
  vocalEq.type = "peaking";
  vocalEq.frequency.value = 2500;
  vocalEq.Q.value = 1.0;

  let gateAnalyser = null;
  let gateGain = null;

  const compressor = audioContext.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.knee.value = 18;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.15;

  const makeupGain = audioContext.createGain();

  // Connect graph
  highpass.connect(lowpass);
  lowpass.connect(bassShelf);
  bassShelf.connect(vocalEq);

  if (includeRealtimeGate && typeof audioContext.createAnalyser === "function") {
    gateAnalyser = audioContext.createAnalyser();
    gateAnalyser.fftSize = 512;
    gateAnalyser.smoothingTimeConstant = 0.2;

    gateGain = audioContext.createGain();
    gateGain.gain.value = 1.0;

    vocalEq.connect(gateAnalyser);
    gateAnalyser.connect(gateGain);
    gateGain.connect(compressor);
  } else {
    vocalEq.connect(compressor);
  }

  compressor.connect(makeupGain);

  const applySettings = (nextRaw, immediate = false) => {
    const next = normalizeManualSettings(nextRaw);
    const now = audioContext.currentTime || 0;
    const setParam = (param, value) => {
      if (immediate || typeof param.setTargetAtTime !== "function") {
        param.value = value;
      } else {
        param.setTargetAtTime(value, now, 0.015);
      }
    };

    setParam(highpass.frequency, next.lowCutHz);
    setParam(lowpass.frequency, next.highCutHz);
    setParam(bassShelf.gain, next.bassWarmthDb);
    setParam(vocalEq.gain, next.vocalClarityDb);
    setParam(compressor.ratio, next.compressionRatio);
    setParam(makeupGain.gain, next.outputGain);
  };

  applySettings(settings, true);

  return {
    input: highpass,
    output: makeupGain,
    nodes: {
      highpass,
      lowpass,
      bassShelf,
      vocalEq,
      gateAnalyser,
      gateGain,
      compressor,
      makeupGain,
    },
    applySettings,
  };
}

/**
 * Auto-detects an adaptive soft-gate / downward-expander threshold just above
 * the post-denoising residual noise floor (clamped cleanly to [-42 dB, -36 dB]).
 */
export function estimateAdaptiveGateThresholdDb(
  channels,
  sampleRate,
  { marginDb = 8.0, minThreshDb = -42, maxThreshDb = -36 } = {}
) {
  if (!channels || channels.length === 0 || !channels[0] || channels[0].length === 0) {
    return Math.round((minThreshDb + maxThreshDb) * 0.5);
  }
  const numChannels = channels.length;
  const numSamples = channels[0].length;
  const blockSamples = Math.max(64, Math.floor(sampleRate * 0.02)); // 20 ms blocks
  const totalBlocks = Math.floor(numSamples / blockSamples);
  if (totalBlocks === 0) return Math.round((minThreshDb + maxThreshDb) * 0.5);

  const stride = Math.max(1, Math.floor(blockSamples / 48));
  const blockDbs = [];
  for (let b = 0; b < totalBlocks; b++) {
    const start = b * blockSamples;
    const end = Math.min(numSamples, start + blockSamples);
    let maxSq = 0;
    for (let c = 0; c < numChannels; c++) {
      const data = channels[c];
      let sumSq = 0;
      let cnt = 0;
      for (let i = start; i < end; i += stride) {
        const s = data[i];
        sumSq += s * s;
        cnt++;
      }
      const meanSq = sumSq / Math.max(1, cnt);
      if (meanSq > maxSq) maxSq = meanSq;
    }
    const rms = Math.sqrt(maxSq);
    if (rms > 1e-6) {
      blockDbs.push(linearToDb(rms));
    }
  }

  if (blockDbs.length === 0) return minThreshDb;
  blockDbs.sort((a, b) => a - b);
  const floorDb = blockDbs[Math.floor(blockDbs.length * 0.18)];
  const speechDb = blockDbs[Math.floor(blockDbs.length * 0.88)];
  const candidate = Math.min(floorDb + marginDb, speechDb - 10.0);
  return Math.round(Math.max(minThreshDb, Math.min(maxThreshDb, candidate)));
}

/**
 * Pass 2 voice-band focus filter:
 * - Applies gentle dynamic attenuation around 4 kHz – 8 kHz whenever local
 *   energy falls below the main speaker's peak level (so background hiss stays
 *   tucked behind the voice even during softer words), plus extra -7.5 dB
 *   damping when overall energy drops below -30 dB (word endings).
 */
export function applyHfTailDamper(
  channels,
  sampleRate,
  {
    thresholdDb = -30,
    maxCutDb = 7.5,
    centerHz = 5657, // geometric center of 4 kHz – 8 kHz
    q = 0.55, // wide smooth bell across the full 4–8 kHz sizzle band
    attackMs = 4, // fast damp as word fades below -30 dB
    releaseMs = 22, // quick open when next word begins
    relativeToPeakDb = null, // optional: e.g. 6 dB gentle cut whenever >8 dB quieter than speaker peak
    relativeMaxCutDb = 4.0,
  } = {}
) {
  const numChannels = channels.length;
  const numSamples = channels[0] ? channels[0].length : 0;
  if (numSamples === 0 || (maxCutDb <= 0 && relativeMaxCutDb <= 0)) {
    return { applied: false, maxCutDb: 0 };
  }

  // Constant-0 dB-peak bandpass biquad (Audio EQ Cookbook)
  const fc = Math.max(200, Math.min(centerHz, sampleRate * 0.45));
  const omega = (2 * Math.PI * fc) / sampleRate;
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b1 = 0;
  const b2 = -alpha / a0;
  const a1 = (-2 * cosW) / a0;
  const a2 = (1 - alpha) / a0;

  // Estimate main speaker active peak when relative-to-peak focus is enabled
  let peakThreshDb = null;
  if (Number.isFinite(relativeToPeakDb)) {
    const blockSamples = Math.max(128, Math.floor(sampleRate * 0.025));
    const totalBlocks = Math.max(1, Math.floor(numSamples / blockSamples));
    const stride = Math.max(1, Math.floor(blockSamples / 32));
    const dbs = [];
    for (let b = 0; b < totalBlocks; b++) {
      const start = b * blockSamples;
      const end = Math.min(numSamples, start + blockSamples);
      let maxSq = 0;
      for (let c = 0; c < numChannels; c++) {
        const d = channels[c];
        let sumSq = 0;
        let cnt = 0;
        for (let i = start; i < end; i += stride) {
          sumSq += d[i] * d[i];
          cnt++;
        }
        const mSq = sumSq / Math.max(1, cnt);
        if (mSq > maxSq) maxSq = mSq;
      }
      const rms = Math.sqrt(maxSq);
      if (rms > 1e-5) dbs.push(linearToDb(rms));
    }
    if (dbs.length > 0) {
      dbs.sort((a, b) => a - b);
      const speakerPeakDb = dbs[Math.floor(dbs.length * 0.88)];
      peakThreshDb = speakerPeakDb - Math.max(2, Number(relativeToPeakDb));
    }
  }

  // Target subtraction mix k so H(fc) = 1 - k = 10^(-maxCutDb/20)
  const maxMix = 1 - Math.pow(10, -Math.max(0, Math.min(18, maxCutDb)) / 20);
  const relMaxMix = 1 - Math.pow(10, -Math.max(0, Math.min(10, relativeMaxCutDb)) / 20);

  const envAtk = Math.exp(-1 / Math.max(1, sampleRate * 0.003));
  const envRel = Math.exp(-1 / Math.max(1, sampleRate * 0.018));
  const dampAtk = Math.exp(-1 / Math.max(1, sampleRate * (Math.max(1, attackMs) / 1000)));
  const dampRel = Math.exp(-1 / Math.max(1, sampleRate * (Math.max(4, releaseMs) / 1000)));

  const startDb = thresholdDb + 2.0; // -28 dB onset of smooth ramp
  const fullDb = thresholdDb - 2.0; // -32 dB reaches full extra 6–8 dB damping immediately
  const invRangeDb = 1 / Math.max(1, startDb - fullDb);

  // Per-channel biquad filter states
  const x1 = new Float32Array(numChannels);
  const x2 = new Float32Array(numChannels);
  const y1 = new Float32Array(numChannels);
  const y2 = new Float32Array(numChannels);

  let runningSq = 0;
  let mix = 0;

  for (let i = 0; i < numSamples; i++) {
    let maxSq = 0;
    for (let c = 0; c < numChannels; c++) {
      const s = channels[c][i];
      const sq = s * s;
      if (sq > maxSq) maxSq = sq;
    }

    const ec = maxSq > runningSq ? envAtk : envRel;
    runningSq = ec * runningSq + (1 - ec) * maxSq;
    const levelDb = linearToDb(Math.sqrt(runningSq));

    let targetMix = 0;
    if (levelDb < startDb) {
      const frac = Math.min(1, (startDb - levelDb) * invRangeDb);
      targetMix = frac * maxMix;
    }
    if (peakThreshDb !== null && levelDb < peakThreshDb) {
      const relFrac = Math.min(1, (peakThreshDb - levelDb) / 8.0);
      const relMix = relFrac * relMaxMix;
      if (relMix > targetMix) targetMix = relMix;
    }

    const mc = targetMix > mix ? dampAtk : dampRel;
    mix = mc * mix + (1 - mc) * targetMix;

    for (let c = 0; c < numChannels; c++) {
      const x0 = channels[c][i];
      const bp = b0 * x0 + b1 * x1[c] + b2 * x2[c] - a1 * y1[c] - a2 * y2[c];
      x2[c] = x1[c];
      x1[c] = x0;
      y2[c] = y1[c];
      y1[c] = bp;
      channels[c][i] = x0 - mix * bp;
    }
  }

  return { applied: true, thresholdDb, maxCutDb, centerHz: fc, peakThreshDb };
}

/**
 * Stereo-linked adaptive soft noise gate / downward expander:
 * - Threshold: auto-detected just above residual floor (-42 dB to -36 dB)
 * - Ratio: 4:1 gentle downward expansion down to -68 dB (keeps pauses dead silent)
 * - Attack: ~6 ms (captures quiet breaths & consonant starts cleanly)
 * - Hold: ~25 ms (preserves full word endings & soft syllables)
 * - Release: ~65 ms + ~8 ms smooth cosine fade-out (no abrupt chops or clicks)
 */
export function applySoftDownwardExpander(
  channels,
  sampleRate,
  {
    thresholdDb = null,
    ratio = 4.0,
    floorDb = -68,
    kneeDb = 6,
    attackMs = 6,
    holdMs = 25,
    releaseMs = 65,
    fadeOutMs = 8,
    lookaheadMs = 5,
  } = {}
) {
  const numChannels = channels.length;
  const numSamples = channels[0] ? channels[0].length : 0;
  if (numSamples === 0) {
    return { thresholdDb: thresholdDb ?? -39, ratio, floorDb };
  }

  const effectiveThreshold = Number.isFinite(thresholdDb)
    ? Math.max(-60, Math.min(-15, Number(thresholdDb)))
    : estimateAdaptiveGateThresholdDb(channels, sampleRate);
  const safeRatio = Math.max(1.5, Math.min(10, Number(ratio) || 4.0));
  const floorGain = Math.pow(10, (Number(floorDb) || -66) / 20);
  const maxAttenDb = Math.abs(Number(floorDb) || 66);
  const halfKnee = Math.max(0.5, Number(kneeDb) || 6) * 0.5;
  const kneeWidth = halfKnee * 2;
  const expSlope = safeRatio - 1;

  // Tightened dB-domain gate ballistics eliminate trailing "zzzzz" hiss after word endings:
  // 8 ms attack, 15 ms hold, 45 ms release + 8 ms smooth cosine fade-out on close (zero clicks)
  const envAttack = Math.exp(-1 / Math.max(1, sampleRate * 0.003));
  const envRelease = Math.exp(-1 / Math.max(1, sampleRate * 0.016));
  const gateAttack = Math.exp(-1 / Math.max(1, sampleRate * (Math.max(1, attackMs) / 1000)));
  const gateRelease = Math.exp(-1 / Math.max(1, sampleRate * (Math.max(15, releaseMs) / 1000)));
  const holdSamples = Math.max(1, Math.floor(sampleRate * (Math.max(0, holdMs) / 1000)));
  const fadeOutSamples = Math.max(1, Math.floor(sampleRate * (Math.max(5, Math.min(12, fadeOutMs)) / 1000)));
  const lookaheadSamples = Math.max(0, Math.floor(sampleRate * (Math.max(0, lookaheadMs) / 1000)));

  const envRms = new Float32Array(numSamples);
  let runningSq = 0;

  for (let i = 0; i < numSamples; i++) {
    let peakSq = 0;
    for (let c = 0; c < numChannels; c++) {
      const s = channels[c][i];
      const sq = s * s;
      if (sq > peakSq) peakSq = sq;
    }
    const coeff = peakSq > runningSq ? envAttack : envRelease;
    runningSq = coeff * runningSq + (1 - coeff) * peakSq;
    envRms[i] = Math.sqrt(runningSq);
  }

  // O(N) sliding-window maximum over [i, i + lookaheadSamples] so the gate
  // genuinely pre-opens before sharp consonants/word onsets (zero clipped starts).
  const lookEnv = lookaheadSamples > 0 ? new Float32Array(numSamples) : envRms;
  if (lookaheadSamples > 0) {
    const dq = new Int32Array(numSamples);
    let head = 0;
    let tail = 0;
    let pushedTo = -1;
    for (let i = 0; i < numSamples; i++) {
      const winEnd = Math.min(numSamples - 1, i + lookaheadSamples);
      while (pushedTo < winEnd) {
        pushedTo++;
        const v = envRms[pushedTo];
        while (tail > head && envRms[dq[tail - 1]] <= v) {
          tail--;
        }
        dq[tail++] = pushedTo;
      }
      while (head < tail && dq[head] < i) {
        head++;
      }
      lookEnv[i] = envRms[dq[head]];
    }
  }

  let attenDbSmooth = 0;
  let holdCounter = 0;
  let closingProgress = 0; // 0..fadeOutSamples smooth cosine close-onset ramp
  let wasOpen = true;

  for (let i = 0; i < numSamples; i++) {
    const levelRms = lookEnv[i];
    const levelDb = linearToDb(levelRms);

    let targetAttenDb;
    if (levelDb >= effectiveThreshold + halfKnee) {
      targetAttenDb = 0;
      holdCounter = holdSamples;
      wasOpen = true;
      closingProgress = 0;
    } else if (holdCounter > 0) {
      targetAttenDb = 0;
      holdCounter--;
      wasOpen = true;
      closingProgress = 0;
    } else {
      if (wasOpen) {
        wasOpen = false;
        closingProgress = 0;
      }
      if (levelDb > effectiveThreshold - halfKnee) {
        const under = effectiveThreshold + halfKnee - levelDb;
        targetAttenDb = ((under * under) / (2 * kneeWidth)) * expSlope;
      } else {
        const under = effectiveThreshold - levelDb;
        targetAttenDb = under * expSlope;
      }
      targetAttenDb = Math.min(maxAttenDb, Math.max(0, targetAttenDb));
      // Apply smooth cosine taper (5–10 ms) as gate begins closing so word endings never click
      if (closingProgress < fadeOutSamples) {
        closingProgress++;
        const cosScale = 0.5 * (1 - Math.cos((Math.PI * closingProgress) / fadeOutSamples));
        targetAttenDb *= cosScale;
      }
    }

    const smoothCoeff = targetAttenDb < attenDbSmooth ? gateAttack : gateRelease;
    attenDbSmooth = smoothCoeff * attenDbSmooth + (1 - smoothCoeff) * targetAttenDb;
    const gain = Math.max(floorGain, Math.pow(10, -attenDbSmooth / 20));

    for (let c = 0; c < numChannels; c++) {
      channels[c][i] *= gain;
    }
  }

  return {
    thresholdDb: effectiveThreshold,
    ratio: safeRatio,
    floorDb: Number(floorDb) || -66,
    lookaheadMs: Number(lookaheadMs) || 0,
    attackMs: Number(attackMs) || 0,
    holdMs: Number(holdMs) || 0,
    releaseMs: Number(releaseMs) || 0,
  };
}

/**
 * 3rd-order Butterworth high-pass filter (18 dB/oct, fc = 90 Hz default):
 * Exact cascade of 1st-order HPF (6 dB/oct) + 2nd-order HPF (12 dB/oct, Q = 1.0)
 * => s^3 + 2s^2 + 2s + 1 = (s + 1)(s^2 + s + 1), maximally flat passband.
 */
export function applyHighpass18dB(input, cutoffHz = 90, sampleRate = 48000) {
  if (!cutoffHz || cutoffHz <= 0 || !input || input.length === 0) {
    return input;
  }
  const nyquist = sampleRate * 0.5;
  const fc = Math.max(10, Math.min(cutoffHz, nyquist * 0.85));

  // Stage 1: 1st-order bilinear high-pass (6 dB/oct)
  const k = Math.tan((Math.PI * fc) / sampleRate);
  const b0_1 = 1 / (1 + k);
  const b1_1 = -b0_1;
  const a1_1 = (k - 1) / (1 + k);

  // Stage 2: 2nd-order high-pass (12 dB/oct, Q = 1.0)
  const stage2 = createHighpassBiquad(fc, sampleRate, 1.0);

  const out = new Float32Array(input.length);
  let px1 = 0;
  let py1 = 0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  for (let i = 0; i < input.length; i++) {
    const raw = input[i];
    const s1 = b0_1 * raw + b1_1 * px1 - a1_1 * py1;
    px1 = raw;
    py1 = s1;

    const s2 =
      stage2.b0 * s1 +
      stage2.b1 * x1 +
      stage2.b2 * x2 -
      stage2.a1 * y1 -
      stage2.a2 * y2;
    x2 = x1;
    x1 = s1;
    y2 = y1;
    y1 = s2;
    out[i] = s2;
  }
  return out;
}

/**
 * Step 5: Dynamic sibilance & word-tail de-esser (4.5 kHz – 8 kHz, 6–8 dB cut).
 * Triggers smoothly BOTH on sharp 's'/'sh' sibilance peaks AND on dropping word
 * tails below -30 dB so trailing "zzzzz" hiss is completely eliminated.
 */
export function applyStudioDeEsser(
  channels,
  sampleRate,
  {
    centerHz = 6000, // geometric center of 4.5 kHz – 8 kHz
    q = 0.75,
    maxCutDb = 7.5, // inside 6–8 dB
    tailThresholdDb = -30,
    sibilanceOnly = false,
    attackMs = 3,
    releaseMs = 20,
  } = {}
) {
  const numChannels = channels.length;
  const numSamples = channels[0] ? channels[0].length : 0;
  if (numSamples === 0 || maxCutDb <= 0) {
    return { applied: false, maxCutDb: 0 };
  }

  const fc = Math.max(400, Math.min(centerHz, sampleRate * 0.45));
  const omega = (2 * Math.PI * fc) / sampleRate;
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * cosW) / a0;
  const a2 = (1 - alpha) / a0;

  const maxMix = 1 - Math.pow(10, -Math.max(0, Math.min(18, maxCutDb)) / 20);
  const envAtk = Math.exp(-1 / Math.max(1, sampleRate * 0.002));
  const envRel = Math.exp(-1 / Math.max(1, sampleRate * 0.016));
  const dampAtk = Math.exp(-1 / Math.max(1, sampleRate * (attackMs / 1000)));
  const dampRel = Math.exp(-1 / Math.max(1, sampleRate * (releaseMs / 1000)));

  const x1 = new Float32Array(numChannels);
  const x2 = new Float32Array(numChannels);
  const y1 = new Float32Array(numChannels);
  const y2 = new Float32Array(numChannels);
  const bpCur = new Float32Array(numChannels);

  let fullSq = 0;
  let sibSq = 0;
  let mix = 0;

  for (let i = 0; i < numSamples; i++) {
    let maxFullSq = 0;
    let maxSibSq = 0;
    for (let c = 0; c < numChannels; c++) {
      const x0 = channels[c][i];
      const bp = b0 * x0 + b2 * x2[c] - a1 * y1[c] - a2 * y2[c];
      x2[c] = x1[c];
      x1[c] = x0;
      y2[c] = y1[c];
      y1[c] = bp;
      bpCur[c] = bp;
      const fs = x0 * x0;
      const ss = bp * bp;
      if (fs > maxFullSq) maxFullSq = fs;
      if (ss > maxSibSq) maxSibSq = ss;
    }

    fullSq = (maxFullSq > fullSq ? envAtk : envRel) * fullSq + (1 - (maxFullSq > fullSq ? envAtk : envRel)) * maxFullSq;
    sibSq = (maxSibSq > sibSq ? envAtk : envRel) * sibSq + (1 - (maxSibSq > sibSq ? envAtk : envRel)) * maxSibSq;

    const fullDb = linearToDb(Math.sqrt(fullSq));
    const sibRms = Math.sqrt(sibSq);
    const fullRms = Math.sqrt(fullSq);

    // Trigger 1: dropping word tail below threshold (disabled when sibilanceOnly is true)
    let tailFrac = 0;
    if (!sibilanceOnly && fullDb < tailThresholdDb + 2.0) {
      tailFrac = Math.min(1, (tailThresholdDb + 2.0 - fullDb) / 4.0);
    }

    // Trigger 2: sharp 's'/'sh' sibilance peak (high sibilance-band ratio vs overall vocal)
    let sibFrac = 0;
    const ratio = sibRms / Math.max(fullRms, 1e-5);
    if (ratio > 0.34 && fullDb > -38) {
      sibFrac = Math.min(1, (ratio - 0.34) / 0.32);
    }

    const targetMix = Math.max(tailFrac, sibFrac) * maxMix;
    const mc = targetMix > mix ? dampAtk : dampRel;
    mix = mc * mix + (1 - mc) * targetMix;

    for (let c = 0; c < numChannels; c++) {
      channels[c][i] -= mix * bpCur[c];
    }
  }

  return { applied: true, centerHz: fc, maxCutDb };
}

/**
 * Transparent Clean Leveler (AudioLab-style uncolored dynamics):
 * Zero EQ, zero exciter, zero air shelf, zero de-mud, zero coloration.
 * Gentle 2:1 ratio, 15 ms attack, 120 ms release, soft knee + safe auto makeup gain [0, +6 dB].
 */
export async function applyTransparentCompressorOffline(
  audioBuffer,
  {
    thresholdDb = -22,
    ratio = 2.0,
    kneeDb = 24,
    attackSec = 0.015,
    releaseSec = 0.12,
  } = {}
) {
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) return audioBuffer;

  const sr = audioBuffer.sampleRate;
  const numChannels = audioBuffer.numberOfChannels;
  const numSamples = audioBuffer.length;
  const ctx = new OfflineCtx(numChannels, numSamples, sr);

  const src = ctx.createBufferSource();
  src.buffer = audioBuffer;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = thresholdDb;
  comp.ratio.value = ratio;
  comp.knee.value = kneeDb;
  comp.attack.value = attackSec;
  comp.release.value = releaseSec;

  src.connect(comp);
  comp.connect(ctx.destination);
  src.start(0);
  const rendered = await ctx.startRendering();

  const activeRms = (buf) => {
    const ch0 = buf.getChannelData(0);
    const block = Math.max(64, Math.floor(buf.sampleRate * 0.025));
    const total = Math.floor(ch0.length / block);
    if (total === 0) return 0;
    const vals = [];
    const stride = Math.max(1, Math.floor(block / 32));
    for (let b = 0; b < total; b++) {
      const start = b * block;
      let sum = 0;
      let cnt = 0;
      for (let i = start; i < start + block && i < ch0.length; i += stride) {
        sum += ch0[i] * ch0[i];
        cnt++;
      }
      const r = Math.sqrt(sum / Math.max(1, cnt));
      if (r > 1e-4) vals.push(r);
    }
    if (vals.length === 0) return 0;
    vals.sort((a, b) => a - b);
    return vals[Math.floor(vals.length * 0.7)];
  };

  const inR = activeRms(audioBuffer);
  const outR = activeRms(rendered);
  if (inR > 1e-5 && outR > 1e-5) {
    const makeupDb = Math.max(0, Math.min(6, linearToDb(inR / outR)));
    if (makeupDb > 0.15) {
      const g = Math.pow(10, makeupDb / 20);
      for (let c = 0; c < rendered.numberOfChannels; c++) {
        const d = rendered.getChannelData(c);
        for (let i = 0; i < d.length; i++) d[i] *= g;
      }
    }
  }
  return rendered;
}

/**
 * Flagship Broadcast-Mastering Vocal Detail & Dynamics Chain (after RNNoise + 12ms lookahead gate, before Limiter):
 * Scaled around default 80% inside "Studio Narration (Zero Noise)" (1.0x nominal at 80%):
 * - Dynamic De-Mud: up to -2.5 dB @ 260–350 Hz (302 Hz center, Q = 1.6) when boxy energy builds up
 * - Subtle Even-Harmonic Exciter: ~12% blend (10–14%) in 2.5–9 kHz band (DC-blocked asymmetric tanh)
 * - Tone Sculpting EQ:
 *     * Warm Chest Body: +2.0 dB wide bell @ 175 Hz (160–190 Hz, Q = 0.72)
 *     * Presence & Articulation: +2.6 dB wide bell @ 3.3 kHz (3.0–3.6 kHz, Q = 0.7)
 *     * Studio Air Shelf: +1.8 dB high shelf @ 10 kHz
 * - Smart De-Esser: 4.8–8.2 kHz dynamic attenuation (up to 5.5 dB) strictly on harsh 's'/'sh' peaks
 * - Dual-Stage Broadcast Compression:
 *     * Gentle Opto Leveler: 2.2:1 ratio, 18 ms attack, 170 ms release, soft knee
 *     * Fast Peak Tamer:     3.8:1 ratio, 5 ms attack, 65 ms release, soft knee
 */
export async function applyStudioVocalEnhancerOffline(
  audioBuffer,
  strengthPct = 80
) {
  const pct = Math.max(0, Math.min(100, Number(strengthPct) || 0));
  if (pct <= 0) return audioBuffer;

  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) return audioBuffer;

  const scale = pct / 80; // 1.0x nominal curve at default 80%
  const sr = audioBuffer.sampleRate;
  const numChannels = audioBuffer.numberOfChannels;
  const numSamples = audioBuffer.length;

  // Stage A: Dynamic De-Mud (260–350 Hz, 302 Hz center, up to -2.5 dB)
  // + Subtle Even-Harmonic Exciter (~12% blend in 2.5–9 kHz band, DC-blocked)
  const channels = Array.from({ length: numChannels }, (_, c) =>
    new Float32Array(audioBuffer.getChannelData(c))
  );

  // Dynamic 302 Hz (260–350 Hz) boxy-room detector & constant-Q subtraction
  const mudOmega = (2 * Math.PI * 302) / sr;
  const mudAlpha = Math.sin(mudOmega) / (2 * 1.6);
  const mudA0 = 1 + mudAlpha;
  const mB0 = mudAlpha / mudA0;
  const mB2 = -mudAlpha / mudA0;
  const mA1 = (-2 * Math.cos(mudOmega)) / mudA0;
  const mA2 = (1 - mudAlpha) / mudA0;

  // Geometric center of 2.5–9 kHz: sqrt(2500 * 9000) ≈ 4743 Hz, Q ≈ 0.73
  const excOmega = (2 * Math.PI * 4743) / sr;
  const excAlpha = Math.sin(excOmega) / (2 * 0.73);
  const excA0 = 1 + excAlpha;
  const eB0 = excAlpha / excA0;
  const eB2 = -excAlpha / excA0;
  const eA1 = (-2 * Math.cos(excOmega)) / excA0;
  const eA2 = (1 - excAlpha) / excA0;

  const dynamicMudMaxMix = 1 - Math.pow(10, -(2.5 * Math.min(1.2, scale)) / 20); // up to -2.5 dB dynamic cut
  const excMix = 0.12 * Math.min(1.16, scale); // ~12% blend (10–14% range)
  const bias = 0.35;
  const drive = 1.8;
  const biasOut = Math.tanh(bias);
  const slopeNorm = drive * (1 - biasOut * biasOut); // exact unity small-signal slope => pure even harmonics

  const envAtk = Math.exp(-1 / Math.max(1, sr * 0.006));
  const envRel = Math.exp(-1 / Math.max(1, sr * 0.05));
  const mX1 = new Float32Array(numChannels);
  const mX2 = new Float32Array(numChannels);
  const mY1 = new Float32Array(numChannels);
  const mY2 = new Float32Array(numChannels);
  const eX1 = new Float32Array(numChannels);
  const eX2 = new Float32Array(numChannels);
  const eY1 = new Float32Array(numChannels);
  const eY2 = new Float32Array(numChannels);
  const dcPrevIn = new Float32Array(numChannels);
  const dcPrevOut = new Float32Array(numChannels);
  let fullSq = 0;
  let mudSq = 0;
  let mudMix = 0;

  for (let i = 0; i < numSamples; i++) {
    let maxFull = 0;
    let maxMud = 0;
    for (let c = 0; c < numChannels; c++) {
      const x = channels[c][i];
      const mbp = mB0 * x + mB2 * mX2[c] - mA1 * mY1[c] - mA2 * mY2[c];
      mX2[c] = mX1[c];
      mX1[c] = x;
      mY2[c] = mY1[c];
      mY1[c] = mbp;

      const ebp = eB0 * x + eB2 * eX2[c] - eA1 * eY1[c] - eA2 * eY2[c];
      eX2[c] = eX1[c];
      eX1[c] = x;
      eY2[c] = eY1[c];
      eY1[c] = ebp;

      // Subtle asymmetric even-harmonic exciter (studio-condenser sheen, DC-blocked)
      const normSat = (Math.tanh(ebp * drive + bias) - biasOut) / slopeNorm;
      const rawHarmonic = (normSat - ebp) * excMix;
      const harmonic = rawHarmonic - dcPrevIn[c] + 0.995 * dcPrevOut[c];
      dcPrevIn[c] = rawHarmonic;
      dcPrevOut[c] = harmonic;
      channels[c][i] = x + harmonic;

      const fs = x * x;
      const ms = mbp * mbp;
      if (fs > maxFull) maxFull = fs;
      if (ms > maxMud) maxMud = ms;
    }

    const fc = maxFull > fullSq ? envAtk : envRel;
    const mc = maxMud > mudSq ? envAtk : envRel;
    fullSq = fc * fullSq + (1 - fc) * maxFull;
    mudSq = mc * mudSq + (1 - mc) * maxMud;

    const mudRatio = Math.sqrt(mudSq) / Math.max(Math.sqrt(fullSq), 1e-5);
    const targetMudMix =
      mudRatio > 0.36
        ? Math.min(1, (mudRatio - 0.36) / 0.30) * dynamicMudMaxMix
        : 0;
    mudMix = mudMix * 0.992 + targetMudMix * 0.008;

    if (mudMix > 1e-4) {
      for (let c = 0; c < numChannels; c++) {
        channels[c][i] -= mudMix * mY1[c];
      }
    }
  }

  // Stage B: Tone Sculpting EQ (Warmth 175Hz +2.0dB, Presence 3.3kHz +2.6dB, Air 10kHz +1.8dB)
  const eqCtx = new OfflineCtx(numChannels, numSamples, sr);
  const preEqBuf = eqCtx.createBuffer(numChannels, numSamples, sr);
  for (let c = 0; c < numChannels; c++) {
    preEqBuf.getChannelData(c).set(channels[c]);
  }
  const eqSrc = eqCtx.createBufferSource();
  eqSrc.buffer = preEqBuf;

  // Warm Chest Body: +2.0 dB wide bell @ 175 Hz (160–190 Hz)
  const warmth = eqCtx.createBiquadFilter();
  warmth.type = "peaking";
  warmth.frequency.value = 175;
  warmth.Q.value = 0.72;
  warmth.gain.value = 2.0 * scale;

  // Presence & Articulation: +2.6 dB wide bell @ 3.3 kHz (3.0–3.6 kHz)
  const presence = eqCtx.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = 3300;
  presence.Q.value = 0.7;
  presence.gain.value = 2.6 * scale;

  // Studio Air Shelf: +1.8 dB high shelf @ 10 kHz
  const air = eqCtx.createBiquadFilter();
  air.type = "highshelf";
  air.frequency.value = 10000;
  air.gain.value = 1.8 * scale;

  eqSrc.connect(warmth);
  warmth.connect(presence);
  presence.connect(air);
  air.connect(eqCtx.destination);
  eqSrc.start(0);
  const eqRendered = await eqCtx.startRendering();

  // Stage C: Smart De-Esser (4.8–8.2 kHz, up to 5.5 dB strictly on harsh 's'/'sh' peaks)
  const deEssChannels = Array.from({ length: numChannels }, (_, c) =>
    new Float32Array(eqRendered.getChannelData(c))
  );
  applyStudioDeEsser(deEssChannels, sr, {
    centerHz: 6274, // geometric center of 4.8–8.2 kHz
    q: 1.18,
    maxCutDb: 5.5 * Math.min(1.2, scale),
    sibilanceOnly: true,
    attackMs: 2.5,
    releaseMs: 22,
  });

  // Stage D: Dual-Stage Broadcast Compression (Opto 2.2:1 18/170ms -> Peak 3.8:1 5/65ms)
  const dynCtx = new OfflineCtx(numChannels, numSamples, sr);
  const preDynBuf = dynCtx.createBuffer(numChannels, numSamples, sr);
  for (let c = 0; c < numChannels; c++) {
    preDynBuf.getChannelData(c).set(deEssChannels[c]);
  }
  const dynSrc = dynCtx.createBufferSource();
  dynSrc.buffer = preDynBuf;

  const optoLeveler = dynCtx.createDynamicsCompressor();
  optoLeveler.threshold.value = -22;
  optoLeveler.ratio.value = 1 + 1.2 * Math.min(1.25, scale); // 2.2:1 at default 80%
  optoLeveler.knee.value = 24;
  optoLeveler.attack.value = 0.018; // 18 ms
  optoLeveler.release.value = 0.17; // 170 ms

  const peakTamer = dynCtx.createDynamicsCompressor();
  peakTamer.threshold.value = -14;
  peakTamer.ratio.value = 1 + 2.8 * Math.min(1.2, scale); // 3.8:1 at default 80%
  peakTamer.knee.value = 12;
  peakTamer.attack.value = 0.005; // 5 ms
  peakTamer.release.value = 0.065; // 65 ms

  dynSrc.connect(optoLeveler);
  optoLeveler.connect(peakTamer);
  peakTamer.connect(dynCtx.destination);
  dynSrc.start(0);

  const rendered = await dynCtx.startRendering();

  // Gentle auto makeup gain [0, +6 dB]
  const activeRms = (buf) => {
    const ch0 = buf.getChannelData(0);
    const block = Math.max(64, Math.floor(buf.sampleRate * 0.025));
    const total = Math.floor(ch0.length / block);
    if (total === 0) return 0;
    const vals = [];
    const stride = Math.max(1, Math.floor(block / 32));
    for (let b = 0; b < total; b++) {
      const start = b * block;
      let sum = 0;
      let cnt = 0;
      for (let i = start; i < start + block && i < ch0.length; i += stride) {
        sum += ch0[i] * ch0[i];
        cnt++;
      }
      const r = Math.sqrt(sum / Math.max(1, cnt));
      if (r > 1e-4) vals.push(r);
    }
    if (vals.length === 0) return 0;
    vals.sort((a, b) => a - b);
    return vals[Math.floor(vals.length * 0.7)];
  };

  const inR = activeRms(audioBuffer);
  const outR = activeRms(rendered);
  if (inR > 1e-5 && outR > 1e-5) {
    const makeupDb = Math.max(0, Math.min(6, linearToDb(inR / outR)));
    if (makeupDb > 0.15) {
      const g = Math.pow(10, makeupDb / 20);
      for (let c = 0; c < rendered.numberOfChannels; c++) {
        const d = rendered.getChannelData(c);
        for (let i = 0; i < d.length; i++) d[i] *= g;
      }
    }
  }
  return rendered;
}

/**
 * Step 4 of the RNNoise AI Neural Studio Polish Chain:
 * Gentle Studio EQ & Compressor (applied after RNNoise + gentle soft gate):
 * - Warmth: +1.0 dB wide bell at 200 Hz
 * - Presence: +1.5 dB wide bell at 3 kHz
 * - Gentle Compressor: 2.5:1 ratio, 10 ms attack, 120 ms release, soft knee + auto makeup
 */
export async function applyPostAiStudioPolishOffline(audioBuffer) {
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) return audioBuffer;

  const ctx = new OfflineCtx(
    audioBuffer.numberOfChannels,
    audioBuffer.length,
    audioBuffer.sampleRate
  );
  const src = ctx.createBufferSource();
  src.buffer = audioBuffer;

  const warmth = ctx.createBiquadFilter();
  warmth.type = "peaking";
  warmth.frequency.value = 200;
  warmth.Q.value = 0.75;
  warmth.gain.value = 1.0;

  const presence = ctx.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = 3000;
  presence.Q.value = 0.7;
  presence.gain.value = 1.5;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.ratio.value = 2.5;
  comp.knee.value = 18;
  comp.attack.value = 0.01;
  comp.release.value = 0.12;

  src.connect(warmth);
  warmth.connect(presence);
  presence.connect(comp);
  comp.connect(ctx.destination);
  src.start(0);

  const rendered = await ctx.startRendering();

  // Gentle auto makeup gain [0, +5 dB]
  const activeRms = (buf) => {
    const ch0 = buf.getChannelData(0);
    const block = Math.max(64, Math.floor(buf.sampleRate * 0.025));
    const total = Math.floor(ch0.length / block);
    if (total === 0) return 0;
    const vals = [];
    const stride = Math.max(1, Math.floor(block / 32));
    for (let b = 0; b < total; b++) {
      const start = b * block;
      let sum = 0;
      let cnt = 0;
      for (let i = start; i < start + block && i < ch0.length; i += stride) {
        sum += ch0[i] * ch0[i];
        cnt++;
      }
      const r = Math.sqrt(sum / Math.max(1, cnt));
      if (r > 1e-4) vals.push(r);
    }
    if (vals.length === 0) return 0;
    vals.sort((a, b) => a - b);
    return vals[Math.floor(vals.length * 0.7)];
  };

  const inR = activeRms(audioBuffer);
  const outR = activeRms(rendered);
  if (inR > 1e-5 && outR > 1e-5) {
    const makeupDb = Math.max(0, Math.min(5, linearToDb(inR / outR)));
    if (makeupDb > 0.15) {
      const g = Math.pow(10, makeupDb / 20);
      for (let c = 0; c < rendered.numberOfChannels; c++) {
        const d = rendered.getChannelData(c);
        for (let i = 0; i < d.length; i++) d[i] *= g;
      }
    }
  }
  return rendered;
}

/**
 * Runs the full RNNoise WASM neural speech enhancement model offline in a
 * dedicated ES module Web Worker (`rnnoise-worker.js`):
 * - Resamples input buffer cleanly to 48 kHz (480 samples / 10 ms per frame)
 * - Runs pure RNNoise neural inference (zero glitches/dropouts, zero buzz)
 * - Resamples cleanly back to the original sample rate if needed
 * - Falls back to chunked main-thread RNNoise WASM if module Workers are unavailable
 */
/**
 * Consonant-Protection Safety Envelope & Wet/Dry Blend for RNNoise AI:
 * Prevents aggressive neural ducking on soft unvoiced Bengali/English consonants
 * (f, s, ch, k, kh) and word transitions:
 * - 12 ms smoothed suppression-gain envelope (fast 2 ms rise, smooth 10–15 ms decay)
 * - Gentle -22 dB suppression floor (never hard -inf muting)
 * - 88% wet / 12% dry safety blend so natural vocal transients stay fully intact
 */
export function applyRnnoiseConsonantProtection(
  dryChannels,
  wetChannels,
  sampleRate,
  { wetMix = 0.88, floorDb = -22, smoothMs = 12 } = {}
) {
  const numChannels = Math.min(dryChannels.length, wetChannels.length);
  if (numChannels === 0) return { wetMix: 0.88, floorDb: -22, smoothMs: 12 };
  const safeWet = Math.max(0.5, Math.min(1.0, Number(wetMix) || 0.88));
  const safeDry = 1.0 - safeWet;
  const minGainFloor = Math.pow(10, Math.min(-6, Math.max(-40, Number(floorDb) || -22)) / 20);
  const sr = Math.max(8000, Number(sampleRate) || 48000);
  const envAtk = Math.exp(-1 / Math.max(1, sr * 0.0015));
  const fastRel = Math.exp(-1 / Math.max(1, sr * 0.002));
  const gainAtk = Math.exp(-1 / Math.max(1, sr * 0.002));
  const gainRel = Math.exp(-1 / Math.max(1, sr * (Math.max(5, Math.min(30, Number(smoothMs) || 12)) / 1000)));

  for (let c = 0; c < numChannels; c++) {
    const dryBuf = dryChannels[c];
    const wetBuf = wetChannels[c];
    const len = Math.min(dryBuf.length, wetBuf.length);
    let dSq = 0;
    let wSq = 0;
    let sg = 1.0;
    for (let i = 0; i < len; i++) {
      const dry = dryBuf[i];
      const wet = wetBuf[i];
      const ds = dry * dry;
      const ws = wet * wet;
      dSq = (ds > dSq ? envAtk : fastRel) * dSq + (1 - (ds > dSq ? envAtk : fastRel)) * ds;
      wSq = (ws > wSq ? envAtk : fastRel) * wSq + (1 - (ws > wSq ? envAtk : fastRel)) * ws;
      const dryRms = Math.sqrt(dSq);
      const wetRms = Math.sqrt(wSq);
      const instGain = dryRms > 1e-5 ? Math.min(1.0, wetRms / dryRms) : 1.0;
      const targetGain = Math.max(minGainFloor, instGain);
      const gc = targetGain > sg ? gainAtk : gainRel;
      sg = gc * sg + (1 - gc) * targetGain;
      const lift = Math.min(1.0, Math.max(0.0, sg - instGain));
      const lifted = wet + dry * lift;
      wetBuf[i] = lifted * safeWet + dry * safeDry;
    }
  }
  return { wetMix: safeWet, floorDb: Number(floorDb) || -22, smoothMs: Number(smoothMs) || 12 };
}

export async function runRnnoiseNeuralPassAsync(
  audioBuffer,
  {
    onProgress = null,
    signal = null,
    wetMix = 0.88,
    floorDb = -22,
    smoothMs = 12,
  } = {}
) {
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) {
    throw new Error("OfflineAudioContext is not supported in this browser.");
  }

  const origRate = audioBuffer.sampleRate;
  const origLen = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;

  // Step A: Resample cleanly to 48 kHz for RNNoise (480 samples / 10 ms frames)
  let workBuf = audioBuffer;
  if (origRate !== RNNOISE_SAMPLE_RATE) {
    const targetLen = Math.max(
      RNNOISE_FRAME_SIZE,
      Math.ceil(audioBuffer.duration * RNNOISE_SAMPLE_RATE)
    );
    const upCtx = new OfflineCtx(numChannels, targetLen, RNNOISE_SAMPLE_RATE);
    const src = upCtx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(upCtx.destination);
    src.start(0);
    workBuf = await upCtx.startRendering();
  }

  if (signal && signal.aborted) {
    const err = new Error("RNNoise neural pass cancelled by user.");
    err.name = "AbortError";
    throw err;
  }

  // Step B: Run RNNoise WASM in dedicated Web Worker (transferable Float32Array buffers)
  let denoised48k = null;
  let avgVad = 0;
  let usedWorker = false;

  if (typeof Worker === "function") {
    try {
      const response = await fetch(OFFLINE_WASM_URL, { credentials: "same-origin" });
      if (!response.ok) {
        throw new Error(`Failed to fetch RNNoise WASM (${response.status})`);
      }
      const wasmBinary = await response.arrayBuffer();

      const workerResult = await new Promise((resolve, reject) => {
        const workerUrl = new URL("../../rnnoise-worker.js", import.meta.url);
        const worker = new Worker(workerUrl, { type: "module" });
        let settled = false;

        const cleanup = () => {
          if (signal) signal.removeEventListener("abort", onAbort);
          worker.terminate();
        };

        const onAbort = () => {
          if (settled) return;
          settled = true;
          cleanup();
          const err = new Error("RNNoise neural pass cancelled by user.");
          err.name = "AbortError";
          reject(err);
        };

        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
        }

        worker.onmessage = (event) => {
          const msg = event.data;
          if (!msg) return;
          if (msg.type === "progress") {
            if (onProgress) {
              onProgress({
                percent: msg.percent,
                completedFrames: msg.completedFrames,
                totalFrames: msg.totalFrames,
              });
            }
          } else if (msg.type === "done") {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(msg);
          } else if (msg.type === "error") {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error(msg.message || "RNNoise worker error."));
          }
        };

        worker.onerror = (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err || new Error("RNNoise Web Worker error."));
        };

        const copiedChannels = [];
        const transfers = [];
        for (let c = 0; c < numChannels; c++) {
          const copy = new Float32Array(workBuf.getChannelData(c));
          copiedChannels.push(copy);
          transfers.push(copy.buffer);
        }
        transfers.push(wasmBinary);

        worker.postMessage(
          {
            type: "rnnoise",
            channels: copiedChannels,
            wasmBinary,
            wetMix,
            floorDb,
            smoothMs,
          },
          transfers
        );
      });

      const tmpCtx = new OfflineCtx(
        numChannels,
        workerResult.channels[0].length,
        RNNOISE_SAMPLE_RATE
      );
      denoised48k = tmpCtx.createBuffer(
        numChannels,
        workerResult.channels[0].length,
        RNNOISE_SAMPLE_RATE
      );
      for (let c = 0; c < numChannels; c++) {
        denoised48k.getChannelData(c).set(workerResult.channels[c]);
      }
      avgVad = workerResult.avgVad || 0;
      usedWorker = true;
    } catch (err) {
      if (err && err.name === "AbortError") throw err;
      console.warn("RNNoise module Worker unavailable, trying chunked WASM:", err);
    }
  }

  // Fallback inside RNNoise tier: chunked main-thread RNNoise WASM + identical consonant protection
  if (!denoised48k) {
    denoised48k = await denoiseAudioBufferWithRnnoiseAsync(workBuf, "light", {
      batchFrames: 256,
      signal,
      onProgress,
    });
    const dryCh = Array.from({ length: numChannels }, (_, c) => workBuf.getChannelData(c));
    const wetCh = Array.from({ length: numChannels }, (_, c) => denoised48k.getChannelData(c));
    applyRnnoiseConsonantProtection(dryCh, wetCh, RNNOISE_SAMPLE_RATE, {
      wetMix,
      floorDb,
      smoothMs,
    });
  }

  // Step C: Resample cleanly back to original sample rate if it wasn't 48 kHz
  let finalBuf = denoised48k;
  if (origRate !== RNNOISE_SAMPLE_RATE) {
    const downCtx = new OfflineCtx(numChannels, origLen, origRate);
    const src = downCtx.createBufferSource();
    src.buffer = denoised48k;
    src.connect(downCtx.destination);
    src.start(0);
    finalBuf = await downCtx.startRendering();
  }

  return {
    buffer: finalBuf,
    avgVad,
    usedWorker,
    engine: usedWorker ? "RNNoise WASM Worker" : "RNNoise WASM",
  };
}

/**
 * Step 6: Studio Narration (Zero Noise) Tone & Leveling (applied ONLY after all noise is gone):
 * - Warm body: +1.5 dB wide bell at 200 Hz (180–220 Hz)
 * - Boxiness cut: -2.0 dB at 350 Hz
 * - Crisp presence: +2.0 dB wide bell at 3 kHz
 * - Gentle compressor: 3:1 ratio, 8 ms attack, 100 ms release, soft knee + auto makeup gain
 */
export async function applyStudioZeroNoiseToneOffline(audioBuffer) {
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) return audioBuffer;

  const ctx = new OfflineCtx(
    audioBuffer.numberOfChannels,
    audioBuffer.length,
    audioBuffer.sampleRate
  );
  const src = ctx.createBufferSource();
  src.buffer = audioBuffer;

  const warmth = ctx.createBiquadFilter();
  warmth.type = "peaking";
  warmth.frequency.value = 200;
  warmth.Q.value = 0.75;
  warmth.gain.value = 1.5;

  const boxyCut = ctx.createBiquadFilter();
  boxyCut.type = "peaking";
  boxyCut.frequency.value = 350;
  boxyCut.Q.value = 1.2;
  boxyCut.gain.value = -2.0;

  const presence = ctx.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = 3000;
  presence.Q.value = 0.7;
  presence.gain.value = 2.0;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.ratio.value = 3.0; // 3:1
  comp.knee.value = 18; // soft knee
  comp.attack.value = 0.008; // 8 ms
  comp.release.value = 0.1; // 100 ms

  src.connect(warmth);
  warmth.connect(boxyCut);
  boxyCut.connect(presence);
  presence.connect(comp);
  comp.connect(ctx.destination);
  src.start(0);

  const rendered = await ctx.startRendering();

  // Safe auto makeup gain [0, +6 dB]
  const activeRms = (buf) => {
    const ch0 = buf.getChannelData(0);
    const block = Math.max(64, Math.floor(buf.sampleRate * 0.025));
    const total = Math.floor(ch0.length / block);
    if (total === 0) return 0;
    const vals = [];
    const stride = Math.max(1, Math.floor(block / 32));
    for (let b = 0; b < total; b++) {
      const start = b * block;
      let sum = 0;
      let cnt = 0;
      for (let i = start; i < start + block && i < ch0.length; i += stride) {
        sum += ch0[i] * ch0[i];
        cnt++;
      }
      const r = Math.sqrt(sum / Math.max(1, cnt));
      if (r > 1e-4) vals.push(r);
    }
    if (vals.length === 0) return 0;
    vals.sort((a, b) => a - b);
    return vals[Math.floor(vals.length * 0.7)];
  };

  const inR = activeRms(audioBuffer);
  const outR = activeRms(rendered);
  if (inR > 1e-5 && outR > 1e-5) {
    const makeupDb = Math.max(0, Math.min(6, linearToDb(inR / outR)));
    if (makeupDb > 0.15) {
      const g = Math.pow(10, makeupDb / 20);
      for (let c = 0; c < rendered.numberOfChannels; c++) {
        const d = rendered.getChannelData(c);
        for (let i = 0; i < d.length; i++) d[i] *= g;
      }
    }
  }
  return rendered;
}

/**
 * Applies the natural male narration tone EQ offline (plus optional 78 Hz
 * 12 dB/oct high-pass and 50/100/120 Hz motor hum notches):
 * - Warm body: +1.0 dB around 200 Hz
 * - Presence:  +1.5 dB wide bell (Q=0.7) around 3 kHz
 */
export async function applyNarrationToneEqOffline(
  audioBuffer,
  {
    skipHighpass = true,
    highpassHz = 78,
    includeHumNotch = true,
    humNotchQ = 10,
    lowFreq = 200,
    lowGainDb = 1.0,
    midFreq = 3000,
    midQ = 0.7,
    midGainDb = 1.5,
  } = {}
) {
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) return audioBuffer;

  const ctx = new OfflineCtx(
    audioBuffer.numberOfChannels,
    audioBuffer.length,
    audioBuffer.sampleRate
  );
  const src = ctx.createBufferSource();
  src.buffer = audioBuffer;
  let current = src;

  if (!skipHighpass && highpassHz > 0) {
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = highpassHz;
    hp.Q.value = Math.SQRT1_2;
    current.connect(hp);
    current = hp;
  }

  if (includeHumNotch) {
    [50, 100, 120].forEach((hz) => {
      const notch = ctx.createBiquadFilter();
      notch.type = "notch";
      notch.frequency.value = hz;
      notch.Q.value = humNotchQ;
      current.connect(notch);
      current = notch;
    });
  }

  const warmBody = ctx.createBiquadFilter();
  warmBody.type = "peaking";
  warmBody.frequency.value = lowFreq;
  warmBody.Q.value = 0.85;
  warmBody.gain.value = lowGainDb;
  current.connect(warmBody);
  current = warmBody;

  const presence = ctx.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = midFreq;
  presence.Q.value = midQ;
  presence.gain.value = midGainDb;
  current.connect(presence);
  current = presence;

  current.connect(ctx.destination);
  src.start(0);
  return ctx.startRendering();
}

/**
 * Sample-accurate stereo-linked soft-knee noise gate using an explicit dBFS
 * threshold slider value (-60 dB .. -15 dB).
 */
/**
 * Dedicated "Main Vocal Detail & Clarity" Enhancer (Adobe Audition-Style):
 * Scaled around 75% default inside AudioLab Clean Vocal (1.0x nominal polish at 75%):
 * - Low-Cut (Sub-Rumble): 80 Hz (12 dB/oct Butterworth) — optional skip if applied in Pass 1
 * - Warmth / Body: +1.5 dB wide bell around 200 Hz (180–220 Hz)
 * - Mud Cleanup: -1.5 dB gentle dip around 360 Hz (320–400 Hz)
 * - Presence / Articulation: +2.0 dB wide bell around 3100 Hz (2.8–3.5 kHz)
 * - Air / Crispness: +1.2 dB high shelf above 8 kHz (paired with 4–8 kHz de-esser)
 * - Gentle Vocal Compressor: Ratio 2.5:1, Attack 10 ms, Release 120 ms, soft knee, auto makeup gain
 */
export async function applyVocalDetailEnhancerOffline(
  audioBuffer,
  strengthPct = 75,
  {
    skipHighpass = true,
    highpassHz = 80,
    includeHumNotch = true,
    humNotchQ = 10,
  } = {}
) {
  const pct = Math.max(0, Math.min(100, Number(strengthPct) || 0));
  if (pct <= 0) return audioBuffer;

  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) return audioBuffer;

  // Nominal 1.0x curve hits exact target dB polish at default 75%
  const scale = pct / 75;
  const ctx = new OfflineCtx(
    audioBuffer.numberOfChannels,
    audioBuffer.length,
    audioBuffer.sampleRate
  );
  const src = ctx.createBufferSource();
  src.buffer = audioBuffer;
  let current = src;

  if (!skipHighpass && highpassHz > 0) {
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = highpassHz;
    hp.Q.value = Math.SQRT1_2;
    current.connect(hp);
    current = hp;
  }

  if (includeHumNotch) {
    [50, 100, 120].forEach((hz) => {
      const notch = ctx.createBiquadFilter();
      notch.type = "notch";
      notch.frequency.value = hz;
      notch.Q.value = humNotchQ;
      current.connect(notch);
      current = notch;
    });
  }

  // Warmth / Body: +1.5 dB wide bell around 180–220 Hz
  const warmth = ctx.createBiquadFilter();
  warmth.type = "peaking";
  warmth.frequency.value = 200;
  warmth.Q.value = 0.75;
  warmth.gain.value = 1.5 * scale;
  current.connect(warmth);
  current = warmth;

  // Mud Cleanup: -1.5 dB gentle dip around 320–400 Hz
  const mudCut = ctx.createBiquadFilter();
  mudCut.type = "peaking";
  mudCut.frequency.value = 360;
  mudCut.Q.value = 1.2;
  mudCut.gain.value = -1.5 * scale;
  current.connect(mudCut);
  current = mudCut;

  // Presence / Articulation: +2.0 dB wide bell around 2.8–3.5 kHz
  const presence = ctx.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = 3100;
  presence.Q.value = 0.7;
  presence.gain.value = 2.0 * scale;
  current.connect(presence);
  current = presence;

  // Air / Crispness: +1.2 dB high shelf above 8 kHz
  const air = ctx.createBiquadFilter();
  air.type = "highshelf";
  air.frequency.value = 8000;
  air.gain.value = 1.2 * scale;
  current.connect(air);
  current = air;

  // Gentle Vocal Compressor (2.5:1, 10 ms attack, 120 ms release, soft knee)
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.ratio.value = 1 + 1.5 * Math.min(1.2, scale); // 2.5:1 at default 75%
  comp.knee.value = 18;
  comp.attack.value = 0.01; // 10 ms
  comp.release.value = 0.12; // 120 ms
  current.connect(comp);
  current = comp;

  current.connect(ctx.destination);
  src.start(0);
  const rendered = await ctx.startRendering();

  // Auto makeup gain (measure active speech RMS before vs after, clamp safely [0, +6 dB])
  const measureActiveRms = (buf) => {
    const ch0 = buf.getChannelData(0);
    const block = Math.max(64, Math.floor(buf.sampleRate * 0.025));
    const total = Math.floor(ch0.length / block);
    if (total === 0) return 0;
    const vals = [];
    const stride = Math.max(1, Math.floor(block / 32));
    for (let b = 0; b < total; b++) {
      const start = b * block;
      let sum = 0;
      let cnt = 0;
      for (let i = start; i < start + block && i < ch0.length; i += stride) {
        const s = ch0[i];
        sum += s * s;
        cnt++;
      }
      const r = Math.sqrt(sum / Math.max(1, cnt));
      if (r > 1e-4) vals.push(r);
    }
    if (vals.length === 0) return 0;
    vals.sort((a, b) => a - b);
    return vals[Math.floor(vals.length * 0.7)];
  };

  const inRms = measureActiveRms(audioBuffer);
  const outRms = measureActiveRms(rendered);
  if (inRms > 1e-5 && outRms > 1e-5) {
    const makeupDb = Math.max(0, Math.min(6, linearToDb(inRms / outRms)));
    if (makeupDb > 0.15) {
      const makeupLin = Math.pow(10, makeupDb / 20);
      for (let c = 0; c < rendered.numberOfChannels; c++) {
        const data = rendered.getChannelData(c);
        for (let i = 0; i < data.length; i++) data[i] *= makeupLin;
      }
    }
  }

  return rendered;
}

export function applyManualNoiseGate(channels, sampleRate, thresholdDb = -40) {
  applySoftDownwardExpander(channels, sampleRate, {
    thresholdDb,
    ratio: 4.0,
    floorDb: -68,
    kneeDb: 6,
    attackMs: 6,
    holdMs: 25,
    releaseMs: 65,
    fadeOutMs: 8,
    lookaheadMs: 5,
  });
}

/**
 * Renders the exact Manual Studio Editor slider settings using
 * OfflineAudioContext into a downloadable 16-bit PCM .wav Blob.
 *
 * @param {Blob} sourceBlob
 * @param {object} rawSettings
 * @returns {Promise<{ wavBlob: Blob, duration: number, sampleRate: number, numberOfChannels: number, settings: object }>}
 */
export async function renderManualEditWav(
  sourceBlob,
  rawSettings = DEFAULT_MANUAL_SETTINGS
) {
  const settings = normalizeManualSettings(rawSettings);
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;

  if (!AudioCtx || !OfflineCtx) {
    throw new Error("OfflineAudioContext is not supported in this browser.");
  }

  const arrayBuffer = await sourceBlob.arrayBuffer();
  const decodeCtx = new AudioCtx();
  let decodedBuffer;
  try {
    decodedBuffer = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    decodeCtx.close().catch(() => {});
  }

  const { numberOfChannels, length, sampleRate } = decodedBuffer;

  // Pass 1: EQ & filter shaping (HP -> LP -> Bass Shelf -> Vocal Clarity EQ)
  const eqCtx = new OfflineCtx(numberOfChannels, length, sampleRate);
  const eqSource = eqCtx.createBufferSource();
  eqSource.buffer = decodedBuffer;

  const highpass = eqCtx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = settings.lowCutHz;
  highpass.Q.value = 0.707;

  const lowpass = eqCtx.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.value = settings.highCutHz;
  lowpass.Q.value = 0.707;

  const bassShelf = eqCtx.createBiquadFilter();
  bassShelf.type = "lowshelf";
  bassShelf.frequency.value = 180;
  bassShelf.gain.value = settings.bassWarmthDb;

  const vocalEq = eqCtx.createBiquadFilter();
  vocalEq.type = "peaking";
  vocalEq.frequency.value = 2500;
  vocalEq.Q.value = 1.0;
  vocalEq.gain.value = settings.vocalClarityDb;

  eqSource.connect(highpass);
  highpass.connect(lowpass);
  lowpass.connect(bassShelf);
  bassShelf.connect(vocalEq);
  vocalEq.connect(eqCtx.destination);
  eqSource.start(0);

  const eqBuffer = await eqCtx.startRendering();

  // Pass 2: Manual threshold Noise Gate (Float32Array)
  const channels = [];
  for (let c = 0; c < numberOfChannels; c++) {
    channels.push(new Float32Array(eqBuffer.getChannelData(c)));
  }
  applyManualNoiseGate(channels, sampleRate, settings.gateThresholdDb);

  // Pass 3: Compression + Output Volume / Makeup Gain
  const finalCtx = new OfflineCtx(numberOfChannels, length, sampleRate);
  const gatedBuffer = finalCtx.createBuffer(
    numberOfChannels,
    length,
    sampleRate
  );
  for (let c = 0; c < numberOfChannels; c++) {
    gatedBuffer.getChannelData(c).set(channels[c]);
  }

  const finalSource = finalCtx.createBufferSource();
  finalSource.buffer = gatedBuffer;

  const compressor = finalCtx.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.ratio.value = settings.compressionRatio;
  compressor.knee.value = 18;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.15;

  const makeupGain = finalCtx.createGain();
  makeupGain.gain.value = settings.outputGain;

  finalSource.connect(compressor);
  compressor.connect(makeupGain);
  makeupGain.connect(finalCtx.destination);
  finalSource.start(0);

  const renderedBuffer = await finalCtx.startRendering();

  const wavBlob = encodeAudioBufferToWav(renderedBuffer);

  return {
    wavBlob,
    duration: renderedBuffer.duration,
    sampleRate: renderedBuffer.sampleRate,
    numberOfChannels: renderedBuffer.numberOfChannels,
    settings,
  };
}

/* -------------------------------------------------------------------------- */
/* Audition-Style Studio DSP: FFT, Noise Print, Spectrogram, Edits & Rack     */
/* -------------------------------------------------------------------------- */

const STUDIO_FFT_SIZE = 1024;
const STUDIO_HOP_SIZE = 256;

const STUDIO_BIT_REV = (() => {
  const bits = Math.round(Math.log2(STUDIO_FFT_SIZE));
  const table = new Uint32Array(STUDIO_FFT_SIZE);
  for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    table[i] = rev;
  }
  return table;
})();

const STUDIO_HANN = (() => {
  const win = new Float32Array(STUDIO_FFT_SIZE);
  for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / STUDIO_FFT_SIZE));
  }
  return win;
})();

const STUDIO_COS = new Float32Array(STUDIO_FFT_SIZE / 2);
const STUDIO_SIN = new Float32Array(STUDIO_FFT_SIZE / 2);
for (let i = 0; i < STUDIO_FFT_SIZE / 2; i++) {
  const angle = (-2 * Math.PI * i) / STUDIO_FFT_SIZE;
  STUDIO_COS[i] = Math.cos(angle);
  STUDIO_SIN[i] = Math.sin(angle);
}

function studioFft(real, imag, inverse = false) {
  const n = real.length;
  for (let i = 0; i < n; i++) {
    const j = STUDIO_BIT_REV[i];
    if (j > i) {
      let tmp = real[i];
      real[i] = real[j];
      real[j] = tmp;
      tmp = imag[i];
      imag[i] = imag[j];
      imag[j] = tmp;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const tw = k * step;
        const wr = STUDIO_COS[tw];
        const wi = inverse ? -STUDIO_SIN[tw] : STUDIO_SIN[tw];
        const even = start + k;
        const odd = even + half;
        const tr = wr * real[odd] - wi * imag[odd];
        const ti = wr * imag[odd] + wi * real[odd];
        real[odd] = real[even] - tr;
        imag[odd] = imag[even] - ti;
        real[even] += tr;
        imag[even] += ti;
      }
    }
  }
  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      real[i] *= invN;
      imag[i] *= invN;
    }
  }
}

export const DEFAULT_EFFECTS_RACK = () => createStudioZeroNoiseRack();

/**
 * One-click "Studio Narration (Voice Focus)" preset:
 * Clean, dead-silent backgrounds with warm, upfront audiobook/podcast vocals.
 */
export const STUDIO_NARRATION_NR = Object.freeze({
  enabled: true,
  reductionPercent: 82,
  reduceByDb: 18,
});

export function createStudioNarrationRack() {
  return [
    {
      id: "highpass",
      name: "High-Pass / Low-Cut",
      desc: "Cuts rumble, wind & fan hum",
      enabled: true,
      expanded: false,
      params: { frequency: 80 },
    },
    {
      id: "noisegate",
      name: "Noise Gate",
      desc: "Smooth-tail gate mutes pauses cleanly",
      enabled: true,
      expanded: false,
      params: { threshold: -44 },
    },
    {
      id: "eq",
      name: "Parametric EQ (3-Band)",
      desc: "Low 180Hz • Vocal 2.5kHz • Air 8kHz",
      enabled: true,
      expanded: false,
      params: {
        lowGain: 1.5, // warm chest resonance
        midGain: 3.5, // clear upfront speech clarity
        highGain: 1.5, // natural crisp studio sheen
      },
    },
    {
      id: "deesser",
      name: "DeEsser / Hiss Cut",
      desc: "Low-pass cuts sharp sibilance & static",
      enabled: true,
      expanded: false,
      params: { frequency: 9500 },
    },
    {
      id: "compressor",
      name: "Dynamics / Compressor",
      desc: "Balances voice loudness & presence",
      enabled: true,
      expanded: false,
      params: {
        threshold: -18,
        ratio: 3.5,
        makeupGain: 1.2,
      },
    },
  ];
}

/**
 * One-click "Pure Real Vocal (Noise Only)" preset:
 * Transparent background noise subtraction ONLY — zero EQ coloring, zero
 * compression pumping, zero gating so the human voice stays 100% raw and real.
 */
export const PURE_REAL_VOCAL_NR = Object.freeze({
  enabled: true,
  reductionPercent: 55,
  reduceByDb: 9,
});

export function createPureRealVocalRack() {
  return [
    {
      id: "highpass",
      name: "High-Pass / Low-Cut",
      desc: "Cuts rumble, wind & fan hum",
      enabled: false,
      expanded: false,
      params: { frequency: 60 },
    },
    {
      id: "noisegate",
      name: "Noise Gate",
      desc: "Smooth-tail gate mutes pauses cleanly",
      enabled: false,
      expanded: false,
      params: { threshold: -44 },
    },
    {
      id: "eq",
      name: "Parametric EQ (3-Band)",
      desc: "Low 180Hz • Vocal 2.5kHz • Air 8kHz",
      enabled: false,
      expanded: false,
      params: {
        lowGain: 0,
        midGain: 0,
        highGain: 0,
      },
    },
    {
      id: "deesser",
      name: "DeEsser / Hiss Cut",
      desc: "Low-pass cuts sharp sibilance & static",
      enabled: false,
      expanded: false,
      params: { frequency: 12000 },
    },
    {
      id: "compressor",
      name: "Dynamics / Compressor",
      desc: "Balances voice loudness & presence",
      enabled: false,
      expanded: false,
      params: {
        threshold: 0,
        ratio: 1,
        makeupGain: 1.0,
      },
    },
  ];
}

export const DEFAULT_PRE_HIGHPASS_HZ = 85;
export const DEFAULT_SPECTRAL_ATTACK_MS = 15;
export const DEFAULT_SPECTRAL_RELEASE_MS = 120;
export const DEFAULT_ROOM_TONE_PCT = 10;
export const DEFAULT_RESIDUAL_FLOOR_DB = -28;
export const DEFAULT_HF_TEMPORAL_SMOOTH = 0.70; // 2–8 kHz musical-noise / buzz suppression

/**
 * 2nd-order Butterworth high-pass filter coefficients (12 dB/oct, Q = 1/sqrt(2)).
 */
function createHighpassBiquad(cutoffHz, sampleRate, Q = Math.SQRT1_2) {
  const nyquist = sampleRate * 0.5;
  const fc = Math.max(10, Math.min(cutoffHz, nyquist * 0.85));
  const omega = (2 * Math.PI * fc) / sampleRate;
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);
  const alpha = sinW / (2 * Q);
  const a0 = 1 + alpha;
  const b0 = ((1 + cosW) * 0.5) / a0;
  const b1 = -(1 + cosW) / a0;
  const b2 = b0;
  const a1 = (-2 * cosW) / a0;
  const a2 = (1 - alpha) / a0;
  return { b0, b1, b2, a1, a2 };
}

/**
 * Applies a 12 dB/oct Butterworth high-pass filter (default 85 Hz) to clear
 * steady ceiling fan / AC motor sub-rumble without thinning vocal warmth.
 */
export function applyHighpass12dB(input, cutoffHz = DEFAULT_PRE_HIGHPASS_HZ, sampleRate = 48000) {
  if (!cutoffHz || cutoffHz <= 0 || !input || input.length === 0) {
    return input;
  }
  const { b0, b1, b2, a1, a2 } = createHighpassBiquad(cutoffHz, sampleRate);
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    out[i] = y0;
  }
  return out;
}

function buildMultiBandTables(
  numBins,
  sampleRate,
  pct,
  maxAttenDb,
  fanMode,
  residualFloorDb = DEFAULT_RESIDUAL_FLOOR_DB,
  alphaOverride = null,
  spectralFloorBeta = null
) {
  const safeFloorDb = Math.max(-54, Math.min(-18, Number(residualFloorDb) || DEFAULT_RESIDUAL_FLOOR_DB));
  const minResidualFloor = Math.pow(10, safeFloorDb / 20);
  const lowFloorMode = safeFloorDb <= -34;
  const betaOverride =
    Number.isFinite(spectralFloorBeta) && spectralFloorBeta > 0
      ? Math.max(0.005, Math.min(0.15, Number(spectralFloorBeta)))
      : null;
  const baseFloor = betaOverride !== null
    ? betaOverride
    : Math.max(Math.pow(10, -maxAttenDb / 20), minResidualFloor);
  const baseAlpha =
    Number.isFinite(alphaOverride) && alphaOverride > 0
      ? Math.max(0.5, Math.min(3.5, Number(alphaOverride)))
      : fanMode
        ? 0.6 + pct * 1.55
        : 0.35 + pct * 1.25;
  const binAlpha = new Float32Array(numBins);
  const binFloor = new Float32Array(numBins);
  const binProtect = new Uint8Array(numBins); // 1 = voice warmth / clarity zone
  const binIsHfBuzz = new Uint8Array(numBins); // 1 = 2–8 kHz dedicated temporal smoothing
  const hzPerBin = (sampleRate * 0.5) / (numBins - 1);

  const hfClarityFloor = betaOverride !== null
    ? betaOverride
    : lowFloorMode
      ? Math.max(baseFloor, 0.05)
      : fanMode
        ? Math.max(baseFloor, 0.22)
        : Math.max(baseFloor, 0.34);
  const hfAirFloor = betaOverride !== null
    ? Math.max(betaOverride * 0.85, 0.005)
    : lowFloorMode
      ? Math.max(baseFloor, 0.028)
      : fanMode
        ? Math.max(baseFloor, 0.14)
        : Math.max(baseFloor, 0.26);

  for (let k = 0; k < numBins; k++) {
    const freq = k * hzPerBin;
    let mult = 1.0;
    let floorK = baseFloor;

    if (freq >= 2000 && freq <= 8000) {
      binIsHfBuzz[k] = 1;
    }

    if (fanMode) {
      if (freq <= 300) {
        mult = betaOverride !== null ? 1.08 : 1.22;
        floorK = baseFloor;
        if (freq >= 200) binProtect[k] = 1;
      } else if (freq <= 500) {
        mult = betaOverride !== null ? 0.96 : 0.95;
        floorK = betaOverride !== null ? betaOverride : Math.max(baseFloor, lowFloorMode ? 0.03 : 0.065);
        binProtect[k] = 1;
      } else if (freq < 1500) {
        const t = (freq - 500) / 1000;
        mult = 0.96 + (1.06 - 0.96) * t;
        const warmFloor = betaOverride !== null ? betaOverride : Math.max(baseFloor, lowFloorMode ? 0.03 : 0.065);
        const midFloor = betaOverride !== null ? betaOverride : lowFloorMode ? Math.max(baseFloor, 0.05) : 0.14;
        floorK = warmFloor + (midFloor - warmFloor) * t;
      } else if (freq <= 6000) {
        mult = betaOverride !== null ? 1.08 : 1.14;
        floorK = hfClarityFloor;
        if (freq >= 2500 && freq <= 5000) binProtect[k] = 1;
      } else if (freq <= 8000) {
        const t = (freq - 6000) / 2000;
        mult = 1.08 + (1.12 - 1.08) * t;
        floorK = hfClarityFloor + (hfAirFloor - hfClarityFloor) * t;
      } else {
        mult = 1.06;
        floorK = hfAirFloor;
      }
    } else {
      if (freq <= 1000) {
        floorK = baseFloor;
      } else {
        const t = Math.min(1, (freq - 1000) / 3000);
        floorK = baseFloor + (hfClarityFloor - baseFloor) * t;
      }
      if ((freq >= 200 && freq <= 500) || (freq >= 2500 && freq <= 5000)) {
        binProtect[k] = 1;
      }
    }

    binAlpha[k] = Math.min(betaOverride !== null ? 3.2 : 3.2, baseAlpha * mult);
    binFloor[k] = Math.max(betaOverride !== null ? 0.005 : minResidualFloor, Math.min(0.95, floorK));
  }

  return { binAlpha, binFloor, binProtect, binIsHfBuzz };
}

/**
 * One-click "Fan & AC Remover" preset:
 * - 85 Hz 12 dB/oct sub-rumble high-pass filter
 * - Narrow 50/100/120 Hz motor hum notches
 * - Multi-band steady-noise spectral reduction (fan hum 60–300 Hz & air hiss 2–8 kHz)
 * - Balanced voice warmth (200–500 Hz) & clarity (2.5–5 kHz) preservation
 * - 10% subtle Room Tone / Naturalness blend + Residual Floor Guard
 * - Target loudness: -14.0 LUFS / -1.0 dBTP true-peak limiter
 */
export const FAN_AC_REMOVER_NR = Object.freeze({
  enabled: true,
  reductionPercent: 78,
  reduceByDb: 18,
  roomTonePercent: DEFAULT_ROOM_TONE_PCT,
  preHighpassHz: DEFAULT_PRE_HIGHPASS_HZ,
  attackMs: DEFAULT_SPECTRAL_ATTACK_MS,
  releaseMs: DEFAULT_SPECTRAL_RELEASE_MS,
  fanMode: true,
  targetLufs: -14.0,
});

export const FAN_AC_REMOVER_AI = Object.freeze({
  noiseEnabled: true,
  noiseStrength: 78,
  echoEnabled: true,
  echoStrength: 28,
  reverbEnabled: false,
  reverbStrength: 20,
});

export function createFanAcRemoverRack() {
  return [
    {
      id: "highpass",
      name: "High-Pass / Low-Cut",
      desc: "85 Hz 12 dB/oct clears fan/AC motor sub-rumble",
      enabled: true,
      expanded: false,
      params: { frequency: DEFAULT_PRE_HIGHPASS_HZ, slope24: false },
    },
    {
      id: "humnotch",
      name: "Fan Hum Notch (50/100/120 Hz)",
      desc: "Narrow surgical cuts for motor & AC hum",
      enabled: true,
      expanded: false,
      params: { q: 10 },
    },
    {
      id: "noisegate",
      name: "Noise Gate",
      desc: "Smooth-tail gate mutes pauses cleanly",
      enabled: false,
      expanded: false,
      params: { threshold: -46 },
    },
    {
      id: "eq",
      name: "Parametric EQ (3-Band)",
      desc: "Low 180Hz • Vocal 2.5kHz • Air 8kHz",
      enabled: true,
      expanded: false,
      params: {
        lowGain: 0.5, // gentle voice warmth (200–500 Hz)
        midGain: 1.5, // clear natural presence (2.5–5 kHz)
        highGain: 0, // avoid boosting residual AC hiss
      },
    },
    {
      id: "deesser",
      name: "DeEsser / Hiss Cut",
      desc: "Low-pass cuts sharp sibilance & static",
      enabled: false,
      expanded: false,
      params: { frequency: 12000 },
    },
    {
      id: "compressor",
      name: "Dynamics / Compressor",
      desc: "Balances voice loudness & presence",
      enabled: false,
      expanded: false,
      params: {
        threshold: 0,
        ratio: 1,
        makeupGain: 1.0,
      },
    },
  ];
}

/**
 * Scans the AudioBuffer in fast non-blocking 100 ms blocks (after an 85 Hz
 * 12 dB/oct sub-rumble pre-filter) to auto-pick the quietest clean noise profile.
 *
 * Strategy:
 * 1. Prefer a contiguous clean segment up to `windowSec` (default 2.0s).
 * 2. Step down to at least `minWindowSec` (default 0.4s) if pauses are short.
 * 3. If no contiguous silence >= 0.4s exists (non-stop speech), fall back to
 *    collecting the lowest-energy non-zero windows across the clip.
 */
export async function findQuietestWindowAsync(
  audioBuffer,
  windowSec = 1.0,
  { minWindowSec = 0.5, preHighpassHz = DEFAULT_PRE_HIGHPASS_HZ, fallbackPercent = 0.10 } = {}
) {
  const sr = audioBuffer.sampleRate;
  const len = audioBuffer.length;
  const duration = len / sr;
  const blockSec = 0.1; // 100 ms fine resolution
  if (duration <= minWindowSec) {
    return {
      startSec: 0,
      endSec: duration,
      durationSec: duration,
      fallbackWindows: null,
      strategy: "clean-short",
    };
  }

  const ch0 = audioBuffer.getChannelData(0);
  const blockSamples = Math.max(64, Math.floor(sr * blockSec));
  const totalBlocks = Math.floor(len / blockSamples);
  const sampleStride = Math.max(1, Math.floor(blockSamples / 64));

  // Streaming 12 dB/oct Butterworth high-pass filter so DC / sub-rumble doesn't bias scan
  const hp = preHighpassHz > 0 ? createHighpassBiquad(preHighpassHz, sr) : null;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  const blockEnergies = new Float32Array(totalBlocks);
  const nonZero = [];
  for (let b = 0; b < totalBlocks; b++) {
    if (b > 0 && b % 2500 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const start = b * blockSamples;
    const end = Math.min(len, start + blockSamples);
    let sumSq = 0;
    let cnt = 0;
    for (let i = start; i < end; i++) {
      let s = ch0[i];
      if (hp) {
        const y0 = hp.b0 * s + hp.b1 * x1 + hp.b2 * x2 - hp.a1 * y1 - hp.a2 * y2;
        x2 = x1;
        x1 = s;
        y2 = y1;
        y1 = y0;
        s = y0;
      }
      if ((i - start) % sampleStride === 0) {
        sumSq += s * s;
        cnt++;
      }
    }
    const energy = sumSq / Math.max(1, cnt);
    blockEnergies[b] = energy;
    if (energy > 1e-11) nonZero.push(energy);
  }

  if (nonZero.length === 0) {
    return {
      startSec: 0,
      endSec: Math.min(duration, windowSec),
      durationSec: Math.min(duration, windowSec),
      fallbackWindows: null,
      strategy: "clean-window",
    };
  }

  // Percentile noise-floor estimate
  const sorted = nonZero.slice().sort((a, b) => a - b);
  const p15 = sorted[Math.floor(sorted.length * 0.15)];
  const p25 = sorted[Math.floor(sorted.length * 0.25)];
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const cleanThresh =
    p50 <= p15 * 1.35 ? p50 * 1.05 : Math.max(p15 * 1.8, Math.min(p25 * 2.2, p50 * 0.65));

  const minBlocks = Math.max(1, Math.round(minWindowSec / blockSec)); // >= 4 blocks (0.4s)
  const targetBlocks = Math.max(minBlocks, Math.min(totalBlocks, Math.round(windowSec / blockSec)));

  const findCleanRun = (runLen) => {
    let bestStart = -1;
    let bestMean = Infinity;
    for (let b = 0; b <= totalBlocks - runLen; b++) {
      let sum = 0;
      let clean = true;
      for (let j = 0; j < runLen; j++) {
        const e = blockEnergies[b + j];
        if (e <= 1e-11 || e > cleanThresh) {
          clean = false;
          break;
        }
        sum += e;
      }
      if (clean) {
        const mean = sum / runLen;
        if (mean < bestMean) {
          bestMean = mean;
          bestStart = b;
        }
      }
    }
    return bestStart;
  };

  // Try preferred lowest-RMS 0.5–1.0s clean window first
  const candidateLengths = [];
  for (const sec of [windowSec, 0.8, 0.6, minWindowSec]) {
    const blocks = Math.max(minBlocks, Math.min(totalBlocks, Math.round(sec / blockSec)));
    if (!candidateLengths.includes(blocks)) candidateLengths.push(blocks);
  }

  for (let idx = 0; idx < candidateLengths.length; idx++) {
    const runLen = candidateLengths[idx];
    const startBlock = findCleanRun(runLen);
    if (startBlock >= 0) {
      const startSec = (startBlock * blockSamples) / sr;
      const endSec = Math.min(duration, ((startBlock + runLen) * blockSamples) / sr);
      return {
        startSec,
        endSec,
        durationSec: endSec - startSec,
        fallbackWindows: null,
        strategy: runLen >= targetBlocks ? "clean-window" : "clean-short",
      };
    }
  }

  // Fallback: collect the lowest-RMS 0.5–1.0s (5–10 short 100 ms windows) across the file
  const rankedBlocks = [];
  for (let b = 0; b < totalBlocks; b++) {
    if (blockEnergies[b] > 1e-11) {
      rankedBlocks.push({ idx: b, energy: blockEnergies[b] });
    }
  }
  rankedBlocks.sort((a, b) => a.energy - b.energy);
  const pctBlocks = Math.ceil(rankedBlocks.length * Math.max(0.05, Math.min(0.25, Number(fallbackPercent) || 0.10)));
  const maxFallbackBlocks = Math.max(minBlocks, Math.round(1.0 / blockSec)); // up to 1.0s
  const pickCount = Math.max(
    minBlocks,
    Math.min(maxFallbackBlocks, Math.max(minBlocks, pctBlocks), rankedBlocks.length)
  );
  const fallbackWindows = rankedBlocks
    .slice(0, pickCount)
    .sort((a, b) => a.idx - b.idx)
    .map((item) => ({
      startSec: (item.idx * blockSamples) / sr,
      endSec: Math.min(duration, ((item.idx + 1) * blockSamples) / sr),
    }));

  // Also report the quietest single contiguous 0.4s region for waveform highlighting
  let bestStartBlock = 0;
  let bestEnergy = Infinity;
  let rolling = 0;
  for (let b = 0; b < totalBlocks; b++) {
    rolling += blockEnergies[b];
    if (b >= minBlocks) rolling -= blockEnergies[b - minBlocks];
    if (b >= minBlocks - 1) {
      const candidate = rolling > 1e-11 ? rolling : rolling + 1e3;
      if (candidate < bestEnergy) {
        bestEnergy = candidate;
        bestStartBlock = b - minBlocks + 1;
      }
    }
  }
  const startSec = (bestStartBlock * blockSamples) / sr;
  const endSec = Math.min(duration, startSec + Math.max(minWindowSec, blockSec * minBlocks));

  return {
    startSec,
    endSec,
    durationSec: endSec - startSec,
    fallbackWindows,
    strategy: "lowest-energy-fallback",
  };
}

/**
 * Default & one-click "AudioLab Clean Vocal" preset:
 * Matches AudioLab's clean male narration polish:
 * - 78 Hz 12 dB/oct high-pass (clears fan/AC motor rumble, keeps chest warmth)
 * - Gentle multi-band spectral NR (15 ms attack / 120 ms release, 5-bin smoothing)
 * - Adaptive soft downward expander (3.5:1 ratio, 8 ms atk / 60 ms hold / 160 ms rel, -66 dB floor)
 * - Natural narration EQ: +1.0 dB warm body @ 200 Hz, +1.5 dB wide presence bell @ 3 kHz
 * - Loudness normalized to -14.0 LUFS / -1.0 dBTP true-peak limiter
 */
export const STUDIO_ZERO_NOISE_NR = Object.freeze({
  enabled: true,
  engine: "rnnoise-wasm",
  preHighpassHz: 80, // Gentle 80 Hz 12 dB/oct sub-rumble cut
  preHighpassSlopeDb: 12,
  reductionPercent: 95,
  reduceByDb: 30,
  roomTonePercent: 0,
  residualFloorDb: -48,
  alphaOverride: 2.4, // fallback two-pass spectral subtraction only if WASM fails
  spectralFloorBeta: 0.015,
  continuousActiveAlpha: true,
  vocalProtectEnabled: true,
  transientRelaxMs: 12,
  hfTemporalSmooth: 0.70,
  attackMs: 15,
  releaseMs: 120,
  fanMode: true,
  // Keep voice uncolored by default (all optional heavy processing OFF; visible for manual tweaking)
  bgVoiceEnabled: false,
  bgVoiceStrength: 0,
  bgVoiceThresholdDb: -8.0,
  bgVoiceEndHz: 3800,
  echoEnabled: false,
  echoStrength: 0,
  reverbEnabled: false,
  reverbStrength: 0,
  // Consonant-safe RNNoise tuning: 88% processed / 12% dry, -22 dB floor, 12 ms smoothing envelope
  rnnoiseWetMix: 0.88,
  rnnoiseFloorDb: -22,
  rnnoiseSmoothMs: 12,
  // Soft Noise Gate DISABLED / BYPASSED by default (never clip soft consonants like f/s/ch/k)
  gateEnabled: false,
  gateLookaheadMs: 8,
  gateThresholdDb: -48,
  gateRatio: 3.0,
  gateFloorDb: -72,
  gateAttackMs: 8,
  gateHoldMs: 50,
  gateReleaseMs: 110,
  gateFadeOutMs: 8,
  // Fallback-only gate constants
  fallbackGateMarginDb: 6.0,
  fallbackGateMinThreshDb: -42,
  fallbackGateMaxThreshDb: -36,
  fallbackGateRatio: 3.0,
  fallbackGateFloorDb: -68,
  fallbackGateAttackMs: 8,
  fallbackGateHoldMs: 50,
  fallbackGateReleaseMs: 110,
  // Heavy EQ, Harmonic Exciter, Air Shelf, De-Mud & De-Esser ALL OFF / flat by default
  studioEnhanceEnabled: false,
  studioEnhanceStrength: 0,
  vocalDetailEnabled: false,
  vocalDetailStrength: 0,
  deEsserCenterHz: 6000,
  deEsserCutDb: 0,
  eqWarmthDb: 0,
  eqDeMudDb: 0,
  eqPresenceDb: 0,
  eqAirDb: 0,
  exciterBlendPct: 0,
  // Clean transparent leveling: 2:1 compressor (15ms atk / 120ms rel) + -14.0 LUFS / -1.0 dBTP limiter
  compRatio: 2.0,
  compAttackMs: 15,
  compReleaseMs: 120,
  targetLufs: -14.0,
  ceilingDb: -1.0,
});

export function createStudioZeroNoiseRack() {
  return [
    {
      id: "highpass",
      name: "High-Pass / Low-Cut",
      desc: "80 Hz 12 dB/oct gentle sub-rumble cut",
      enabled: true,
      expanded: false,
      params: { frequency: 80, slope24: false },
    },
    {
      id: "humnotch",
      name: "Fan Hum Notch (50/100/120 Hz)",
      desc: "OFF by default (optional narrow cuts)",
      enabled: false,
      expanded: false,
      params: { q: 10 },
    },
    {
      id: "noisegate",
      name: "Soft Noise Gate (OFF)",
      desc: "OFF by default (prevents clipping soft consonants like f/s/ch/k)",
      enabled: false,
      expanded: false,
      params: { threshold: -48 },
    },
    {
      id: "eq",
      name: "Parametric EQ (3-Band)",
      desc: "OFF / flat by default (natural uncolored speaker tone)",
      enabled: false,
      expanded: false,
      params: {
        lowFreq: 180,
        lowGain: 0,
        midFreq: 3200,
        midQ: 0.7,
        midGain: 0,
        highGain: 0,
      },
    },
    {
      id: "deesser",
      name: "DeEsser / Hiss Cut",
      desc: "OFF by default (optional sibilance cut)",
      enabled: false,
      expanded: false,
      params: { frequency: 6000 },
    },
    {
      id: "compressor",
      name: "Dynamics / Compressor",
      desc: "Transparent 2:1 leveler (15ms atk / 120ms rel)",
      enabled: true,
      expanded: false,
      params: {
        threshold: -22,
        ratio: 2.0,
        makeupGain: 1.0,
      },
    },
  ];
}

export const AUDIOLAB_CLEAN_NR = Object.freeze({
  enabled: true,
  reductionPercent: 90,
  reduceByDb: 30,
  roomTonePercent: 0,
  residualFloorDb: -42,
  alphaOverride: 2.4, // deep continuous active-speech oversubtraction
  spectralFloorBeta: 0.015, // ultra-low spectral floor (-36.5 dB) with smooth masking
  continuousActiveAlpha: true,
  vocalProtectEnabled: true, // harmonic/formant (120Hz–4.5kHz) + transient protector
  transientRelaxMs: 12, // 10–15 ms consonant burst relaxation
  hfTemporalSmooth: 0.70,
  preHighpassHz: 80, // 80 Hz 12 dB/oct sub-rumble filter (preserves deep chest warmth)
  attackMs: 15,
  releaseMs: 120,
  fanMode: true,
  bgVoiceEnabled: true,
  bgVoiceStrength: 65,
  vocalDetailEnabled: true,
  vocalDetailStrength: 75, // default 75% Adobe Audition-style Main Vocal Detail & Clarity
  gateRatio: 4.0,
  gateFloorDb: -68,
  gateAttackMs: 6, // quiet breaths & consonant starts intact
  gateHoldMs: 25, // full word endings intact
  gateReleaseMs: 65, // gentle fade into dead pauses
  gateFadeOutMs: 8,
  hfTailDamperThresholdDb: -30,
  hfTailDamperCutDb: 7.5,
  hfRelativeToPeakDb: 7.0,
  hfRelativeMaxCutDb: 4.5,
  eqLowFreq: 200,
  eqLowGainDb: 1.5,
  eqMidFreq: 3100,
  eqMidQ: 0.7,
  eqMidGainDb: 2.0,
  targetLufs: -14.0,
  ceilingDb: -1.0,
});

export function createAudioLabCleanRack() {
  return [
    {
      id: "highpass",
      name: "High-Pass / Low-Cut",
      desc: "80 Hz 12 dB/oct clears rumble, keeps chest warmth",
      enabled: true,
      expanded: false,
      params: { frequency: 80, slope24: false },
    },
    {
      id: "humnotch",
      name: "Fan Hum Notch (50/100/120 Hz)",
      desc: "Narrow surgical cuts for motor & AC hum",
      enabled: true,
      expanded: false,
      params: { q: 10 },
    },
    {
      id: "noisegate",
      name: "Soft Noise Gate / Expander",
      desc: "4:1 adaptive (-42 to -36 dB) • 6ms/25ms/65ms + 8ms cosine",
      enabled: true,
      expanded: false,
      params: { threshold: -39 },
    },
    {
      id: "eq",
      name: "Parametric EQ (3-Band)",
      desc: "Body 200Hz (+1.5dB) • Presence 3.1kHz (+2dB) • Air 8kHz (+1.2dB)",
      enabled: true,
      expanded: false,
      params: {
        lowFreq: 200,
        lowGain: 1.5, // rich narration warmth/body
        midFreq: 3100,
        midQ: 0.7, // wide smooth articulation bell
        midGain: 2.0, // crisp presence / articulation
        highGain: 1.2, // airy crispness (paired with 4–8 kHz de-esser)
      },
    },
    {
      id: "deesser",
      name: "DeEsser / Hiss Cut",
      desc: "Low-pass cuts sharp sibilance & static",
      enabled: false,
      expanded: false,
      params: { frequency: 12000 },
    },
    {
      id: "compressor",
      name: "Dynamics / Compressor",
      desc: "Balances voice loudness & presence",
      enabled: false,
      expanded: false,
      params: {
        threshold: 0,
        ratio: 1,
        makeupGain: 1.0,
      },
    },
  ];
}

const MAX_NOISE_PRINT_SEC = 5.0;
const MAX_NOISE_PRINT_FRAMES = 240;

/**
 * Captures a real STFT frequency magnitude noise print from the highlighted
 * audio region [startSec, endSec] (or from `fallbackWindows` when no single
 * >=0.4s silent segment exists).
 *
 * Applies a 12 dB/oct sub-rumble high-pass filter (default 85 Hz) before
 * profiling so ceiling fan / AC motor rumble never contaminates the noise floor.
 * Automatically caps analysis to <= 5 seconds (max 240 frames) for speed.
 */
export function captureNoisePrint(
  audioBuffer,
  startSec,
  endSec,
  { preHighpassHz = DEFAULT_PRE_HIGHPASS_HZ, fallbackWindows = null } = {}
) {
  const sr = audioBuffer.sampleRate;
  const numChannels = audioBuffer.numberOfChannels;
  const startSample = Math.max(
    0,
    Math.min(audioBuffer.length - 1, Math.floor(startSec * sr))
  );
  const requestedEndSample = Math.max(
    startSample + Math.min(256, audioBuffer.length - startSample),
    Math.min(audioBuffer.length, Math.floor(endSec * sr))
  );

  const maxSamples = Math.floor(MAX_NOISE_PRINT_SEC * sr);
  const useFallback = Array.isArray(fallbackWindows) && fallbackWindows.length > 0;
  const wasCapped = !useFallback && requestedEndSample - startSample > maxSamples;
  const endSample = wasCapped
    ? Math.min(audioBuffer.length, startSample + maxSamples)
    : requestedEndSample;

  let mono;
  if (useFallback) {
    // Concatenate lowest-energy windows (capped at 5s total) for continuous-speech clips
    const chunks = [];
    let totalLen = 0;
    for (let w = 0; w < fallbackWindows.length && totalLen < maxSamples; w++) {
      const ws = Math.max(0, Math.min(audioBuffer.length - 1, Math.floor(fallbackWindows[w].startSec * sr)));
      const we = Math.max(ws + 1, Math.min(audioBuffer.length, Math.floor(fallbackWindows[w].endSec * sr)));
      const segLen = Math.min(we - ws, maxSamples - totalLen);
      if (segLen > 0) {
        chunks.push({ ws, segLen });
        totalLen += segLen;
      }
    }
    mono = new Float32Array(Math.max(totalLen, STUDIO_FFT_SIZE));
    let writePos = 0;
    for (let i = 0; i < chunks.length; i++) {
      const { ws, segLen } = chunks[i];
      for (let c = 0; c < numChannels; c++) {
        const data = audioBuffer.getChannelData(c);
        for (let j = 0; j < segLen; j++) {
          mono[writePos + j] += data[ws + j] / numChannels;
        }
      }
      writePos += segLen;
    }
  } else {
    const regionLen = endSample - startSample;
    mono = new Float32Array(Math.max(regionLen, STUDIO_FFT_SIZE));
    for (let c = 0; c < numChannels; c++) {
      const data = audioBuffer.getChannelData(c);
      for (let i = 0; i < regionLen; i++) {
        mono[i] += data[startSample + i] / numChannels;
      }
    }
  }

  // Apply 85 Hz 12 dB/oct sub-rumble high-pass before profiling
  const profiledMono =
    preHighpassHz > 0 ? applyHighpass12dB(mono, preHighpassHz, sr) : mono;

  const numBins = STUDIO_FFT_SIZE / 2 + 1;
  const profile = new Float32Array(numBins);
  const real = new Float32Array(STUDIO_FFT_SIZE);
  const imag = new Float32Array(STUDIO_FFT_SIZE);

  const totalAvailableFrames = Math.max(
    1,
    Math.floor((profiledMono.length - STUDIO_FFT_SIZE) / STUDIO_HOP_SIZE) + 1
  );
  const frameStride = Math.max(
    1,
    Math.ceil(totalAvailableFrames / MAX_NOISE_PRINT_FRAMES)
  );

  let energySum = 0;
  let analyzedCount = 0;
  for (let f = 0; f < totalAvailableFrames; f += frameStride) {
    const offset = f * STUDIO_HOP_SIZE;
    for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
      const idx = offset + i;
      real[i] = idx < profiledMono.length ? profiledMono[idx] * STUDIO_HANN[i] : 0;
      imag[i] = 0;
    }
    studioFft(real, imag, false);
    for (let k = 0; k < numBins; k++) {
      const mag = Math.hypot(real[k], imag[k]);
      profile[k] += mag;
      energySum += mag * mag;
    }
    analyzedCount++;
  }

  const invFrames = 1 / Math.max(1, analyzedCount);
  for (let k = 0; k < numBins; k++) {
    profile[k] *= invFrames;
  }

  // RMS level of profiled noise (after sub-rumble high-pass)
  const rmsStride = Math.max(1, Math.floor(profiledMono.length / 50000));
  let sumSq = 0;
  let rmsCount = 0;
  for (let i = 0; i < profiledMono.length; i += rmsStride) {
    sumSq += profiledMono[i] * profiledMono[i];
    rmsCount++;
  }
  const rmsDb = linearToDb(Math.sqrt(sumSq / Math.max(1, rmsCount)));

  return {
    fftSize: STUDIO_FFT_SIZE,
    sampleRate: sr,
    profile,
    startSec: startSample / sr,
    endSec: endSample / sr,
    durationSec: (endSample - startSample) / sr,
    rmsDb: Math.round(rmsDb),
    framesAnalyzed: analyzedCount,
    wasCapped,
    usedFallbackWindows: useFallback,
    preHighpassHz,
    hasEnergy: energySum > 1e-8,
  };
}

/**
 * Applies steady-noise multi-band spectral reduction using a captured noise print:
 * - Pre-filters sub-rumble at `preHighpassHz` (default 85 Hz, 12 dB/oct)
 * - SNR-adaptive hybrid Wiener + spectral subtraction (60–300 Hz fan hum, 2–8 kHz air hiss)
 * - 5-bin binomial frequency smoothing + 15 ms attack / 120 ms release time smoothing
 * - Residual Floor Guard + subtle Room Tone / Naturalness blend (default 10%)
 */
export function applyNoisePrintToChannels(
  channels,
  noisePrint,
  {
    reductionPercent = 78,
    reduceByDb = 18,
    fanMode = false,
    preHighpassHz = DEFAULT_PRE_HIGHPASS_HZ,
    roomTonePercent = DEFAULT_ROOM_TONE_PCT,
    attackMs = DEFAULT_SPECTRAL_ATTACK_MS,
    releaseMs = DEFAULT_SPECTRAL_RELEASE_MS,
    residualFloorDb = DEFAULT_RESIDUAL_FLOOR_DB,
    hfTemporalSmooth = DEFAULT_HF_TEMPORAL_SMOOTH,
    alphaOverride = null,
    spectralFloorBeta = null,
    continuousActiveAlpha = false,
    vocalProtectEnabled = true,
    transientRelaxMs = 12,
  } = {}
) {
  if (!noisePrint || !noisePrint.profile || channels.length === 0) {
    return channels.map((ch) => new Float32Array(ch));
  }

  const pct = Math.max(0, Math.min(100, Number(reductionPercent))) / 100;
  const maxAttenDb = Math.max(0, Math.min(30, Number(reduceByDb)));
  if (pct <= 0 || maxAttenDb <= 0) {
    return channels.map((ch) => new Float32Array(ch));
  }

  const noiseMag = noisePrint.profile;
  const sampleRate = noisePrint.sampleRate || 48000;
  const hpHz = Math.max(0, Math.min(250, Number(preHighpassHz) || 0));
  const roomToneBlend = Math.max(0, Math.min(0.35, Number(roomTonePercent) / 100));
  const cleanMix = 1 - roomToneBlend;
  const safeAttackMs = Math.max(2, Math.min(80, Number(attackMs) || DEFAULT_SPECTRAL_ATTACK_MS));
  const safeReleaseMs = Math.max(15, Math.min(400, Number(releaseMs) || DEFAULT_SPECTRAL_RELEASE_MS));

  const numBins = STUDIO_FFT_SIZE / 2 + 1;
  const { binAlpha, binFloor, binProtect, binIsHfBuzz } = buildMultiBandTables(
    numBins,
    sampleRate,
    pct,
    maxAttenDb,
    Boolean(fanMode),
    residualFloorDb,
    alphaOverride,
    spectralFloorBeta
  );

  const hopSec = STUDIO_HOP_SIZE / Math.max(8000, sampleRate);
  const atkCoeff = Math.exp(-hopSec / (safeAttackMs / 1000));
  const relCoeff = Math.exp(-hopSec / (safeReleaseMs / 1000));
  const atkMix = 1 - atkCoeff;
  const relMix = 1 - relCoeff;
  const hfSmooth = Math.max(0.55, Math.min(0.85, Number(hfTemporalSmooth) || DEFAULT_HF_TEMPORAL_SMOOTH));
  const hfSmoothClose = Math.max(hfSmooth, 0.72);
  const hfMix = 1 - hfSmooth;
  const hfMixClose = 1 - hfSmoothClose;

  const hzPerBin = (sampleRate * 0.5) / (numBins - 1);
  const harmStartBin = Math.max(2, Math.floor(120 / hzPerBin));
  const harmEndBin = Math.min(numBins - 3, Math.ceil(4500 / hzPerBin));
  const hfBurstStartBin = Math.max(harmStartBin, Math.floor(1500 / hzPerBin));
  const hfBurstEndBin = Math.min(numBins - 1, Math.ceil(8000 / hzPerBin));
  const transientHoldFrames = Math.max(2, Math.round((Math.max(8, Math.min(20, Number(transientRelaxMs) || 12)) / 1000) / hopSec));

  return channels.map((rawChannelData) => {
    const numSamples = rawChannelData.length;
    if (numSamples < STUDIO_FFT_SIZE) return new Float32Array(rawChannelData);

    const channelData =
      hpHz > 0 ? applyHighpass12dB(rawChannelData, hpHz, sampleRate) : rawChannelData;
    const output = new Float32Array(numSamples);
    const windowSum = new Float32Array(numSamples);
    const real = new Float32Array(STUDIO_FFT_SIZE);
    const imag = new Float32Array(STUDIO_FFT_SIZE);
    const magBuf = new Float32Array(numBins);
    const rawGain = new Float32Array(numBins);
    const smoothGain = new Float32Array(numBins);
    const prevGain = new Float32Array(numBins).fill(1);
    const numFrames =
      Math.ceil((numSamples - STUDIO_FFT_SIZE) / STUDIO_HOP_SIZE) + 1;
    let prevBroadEnergy = 0;
    let prevHfEnergy = 0;
    let transientCounter = 0;

    for (let f = 0; f < numFrames; f++) {
      const offset = f * STUDIO_HOP_SIZE;
      for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
        const idx = offset + i;
        real[i] = idx < numSamples ? channelData[idx] * STUDIO_HANN[i] : 0;
        imag[i] = 0;
      }

      studioFft(real, imag, false);

      let broadEnergy = 0;
      let hfEnergy = 0;
      for (let k = 0; k < numBins; k++) {
        const m = Math.hypot(real[k], imag[k]);
        magBuf[k] = m;
        const e = m * m;
        if (k >= harmStartBin && k <= hfBurstEndBin) broadEnergy += e;
        if (k >= hfBurstStartBin && k <= hfBurstEndBin) hfEnergy += e;
      }

      if (vocalProtectEnabled && f > 0) {
        const broadBurst = prevBroadEnergy > 1e-6 && broadEnergy > prevBroadEnergy * 1.48 && broadEnergy > 0.04;
        const hfBurst = prevHfEnergy > 1e-6 && hfEnergy > prevHfEnergy * 1.55 && hfEnergy > 0.008;
        if (broadBurst || hfBurst) transientCounter = transientHoldFrames;
      }
      prevBroadEnergy = prevBroadEnergy * 0.35 + broadEnergy * 0.65;
      prevHfEnergy = prevHfEnergy * 0.35 + hfEnergy * 0.65;
      const inTransient = transientCounter > 0;
      if (transientCounter > 0) transientCounter--;

      // Multi-band SNR-adaptive hybrid Wiener + spectral subtraction + vocal protection
      for (let k = 0; k < numBins; k++) {
        const m = magBuf[k];
        const noiseK = noiseMag[k];
        const floorK = binFloor[k];
        if (m <= EPS) {
          rawGain[k] = floorK;
          continue;
        }
        let alphaK = binAlpha[k];
        const snr = noiseK > EPS ? m / noiseK : 100;
        if (!continuousActiveAlpha && binProtect[k] && snr > 2.2) {
          const ease = Math.min(1, (snr - 2.2) / 3.8);
          alphaK *= 1 - ease * 0.55;
        }
        if (inTransient) {
          alphaK *= 0.52;
        }
        const magSub = Math.max(0, 1 - (alphaK * noiseK) / m);
        const snrSq = snr * snr;
        const wiener = noiseK > EPS ? Math.max(0, (snrSq - alphaK * 0.8) / snrSq) : 1;
        let g = Math.max(floorK, Math.min(1, fanMode ? Math.sqrt(magSub * wiener) : magSub));

        if (vocalProtectEnabled && k >= harmStartBin && k <= harmEndBin && snr > 2.0) {
          let nbrSum = 0;
          let nbrCnt = 0;
          for (let d = -3; d <= 3; d++) {
            if (d === 0) continue;
            const nk = k + d;
            if (nk >= 0 && nk < numBins) {
              nbrSum += magBuf[nk];
              nbrCnt++;
            }
          }
          const nbrAvg = nbrSum / Math.max(1, nbrCnt);
          const prominence = m / Math.max(nbrAvg, EPS);
          if (prominence > 1.32) {
            const pFrac = Math.min(1, (prominence - 1.32) / 1.4);
            const snrBoost = Math.min(1, (snr - 2.0) / 3.5);
            const protectTarget = 0.72 + 0.28 * Math.max(pFrac, snrBoost);
            g = Math.max(g, g + (protectTarget - g) * pFrac * snrBoost);
          }
        }
        if (inTransient && k >= harmStartBin && k <= hfBurstEndBin && snr > 1.4) {
          g = Math.max(g, Math.min(0.92, g + (0.88 - g) * 0.45));
        }
        rawGain[k] = Math.min(1, g);
      }

      // 5-bin binomial frequency smoothing [1, 4, 6, 4, 1] / 16 suppresses musical noise
      for (let k = 0; k < numBins; k++) {
        const gM2 = rawGain[Math.max(0, k - 2)];
        const gM1 = rawGain[Math.max(0, k - 1)];
        const g0 = rawGain[k];
        const gP1 = rawGain[Math.min(numBins - 1, k + 1)];
        const gP2 = rawGain[Math.min(numBins - 1, k + 2)];
        smoothGain[k] =
          0.0625 * gM2 + 0.25 * gM1 + 0.375 * g0 + 0.25 * gP1 + 0.0625 * gP2;
      }

      // Sample-rate-accurate temporal smoothing + dedicated 2–8 kHz anti-buzz smoothing (~0.70)
      for (let k = 0; k < numBins; k++) {
        const target = Math.max(binFloor[k], smoothGain[k]);
        const prev = prevGain[k];
        const g = binIsHfBuzz[k]
          ? target > prev
            ? prev * hfSmooth + target * hfMix
            : prev * hfSmoothClose + target * hfMixClose
          : target > prev
            ? prev * atkCoeff + target * atkMix
            : prev * relCoeff + target * relMix;
        prevGain[k] = g;
        real[k] *= g;
        imag[k] *= g;
        if (k > 0 && k < numBins - 1) {
          const mirror = STUDIO_FFT_SIZE - k;
          real[mirror] *= g;
          imag[mirror] *= g;
        }
      }

      studioFft(real, imag, true);

      for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
        const idx = offset + i;
        if (idx < numSamples) {
          const w = STUDIO_HANN[i];
          output[idx] += real[i] * w;
          windowSum[idx] += w * w;
        }
      }
    }

    for (let i = 0; i < numSamples; i++) {
      const cleaned =
        windowSum[i] > 1e-4 ? output[i] / windowSum[i] : channelData[i];
      output[i] =
        roomToneBlend > 0 ? cleaned * cleanMix + channelData[i] * roomToneBlend : cleaned;
    }

    return output;
  });
}

export function applyNoisePrintToBuffer(audioContext, audioBuffer, noisePrint, options) {
  const numChannels = audioBuffer.numberOfChannels;
  const channels = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }
  const processed = applyNoisePrintToChannels(channels, noisePrint, options);
  const outBuf = audioContext.createBuffer(
    numChannels,
    audioBuffer.length,
    audioBuffer.sampleRate
  );
  for (let c = 0; c < numChannels; c++) {
    outBuf.getChannelData(c).set(processed[c]);
  }
  return outBuf;
}

/**
 * Main-Vocal Isolation / Background Voice & Chatter Suppression:
 * Compares each time-frequency bin in the competing speech band (300 Hz–3.5 kHz)
 * against the dominant close-mic main speaker vocal envelope.
 *
 * - Attenuates lower-energy competing speech/chatter falling > 10 dB below
 *   the main speaker's peak vocal envelope (even during overlapping speech).
 * - Preserves core warmth (180–250 Hz) and crisp consonants (3–6 kHz) so the
 *   main speaker never sounds thin or robotic.
 * - Uses 5-bin binomial frequency smoothing + gentle temporal attack/release
 *   (~12 ms / ~95 ms) for natural, artifact-free separation.
 * - Intended to run right before the soft noise gate / downward expander.
 */
export async function applyBackgroundVoiceSuppressionAsync(
  channels,
  sampleRate,
  strengthPct = 65,
  {
    thresholdDb = -10.0,
    vocalEndHz = 3500,
    onProgress = null,
    signal = null,
  } = {}
) {
  const strength = Math.max(0, Math.min(100, Number(strengthPct))) / 100;
  if (!channels || channels.length === 0 || strength <= 0) {
    if (onProgress) onProgress(100);
    return { strengthPct: 0, speakerPeakDb: -96 };
  }

  const numChannels = channels.length;
  const numSamples = channels[0].length;
  if (numSamples < STUDIO_FFT_SIZE) {
    if (onProgress) onProgress(100);
    return { strengthPct: Math.round(strength * 100), speakerPeakDb: -96 };
  }

  const numBins = STUDIO_FFT_SIZE / 2 + 1;
  const hzPerBin = (sampleRate * 0.5) / (numBins - 1);
  const numFrames =
    Math.ceil((numSamples - STUDIO_FFT_SIZE) / STUDIO_HOP_SIZE) + 1;

  // Fast pre-scan: estimate main speaker's close-mic vocal peak RMS (88th percentile)
  // so background voices in the very first second are caught immediately.
  const blockSamples = Math.max(128, Math.floor(sampleRate * 0.025)); // 25 ms
  const totalBlocks = Math.max(1, Math.floor(numSamples / blockSamples));
  const blockStride = Math.max(1, Math.floor(blockSamples / 32));
  const blockDbs = [];
  for (let b = 0; b < totalBlocks; b++) {
    const start = b * blockSamples;
    const end = Math.min(numSamples, start + blockSamples);
    let maxSq = 0;
    for (let c = 0; c < numChannels; c++) {
      const ch = channels[c];
      let sumSq = 0;
      let cnt = 0;
      for (let i = start; i < end; i += blockStride) {
        const s = ch[i];
        sumSq += s * s;
        cnt++;
      }
      const meanSq = sumSq / Math.max(1, cnt);
      if (meanSq > maxSq) maxSq = meanSq;
    }
    const rms = Math.sqrt(maxSq);
    if (rms > 1e-5) blockDbs.push(linearToDb(rms));
  }
  blockDbs.sort((a, b) => a - b);
  const globalSpeakerPeakDb =
    blockDbs.length > 0
      ? blockDbs[Math.floor(blockDbs.length * 0.88)]
      : -18;
  const globalSpeakerPeakLin = Math.pow(10, globalSpeakerPeakDb / 20);

  // Per-bin band weighting:
  //   180–250 Hz: protected core warmth
  //   300 Hz–3.5 kHz: full competing-voice / chatter suppression
  //   3.0–6.0 kHz: smooth taper to preserve crisp consonants
  const binWeight = new Float32Array(numBins);
  const binTilt = new Float32Array(numBins); // gentle vocal tilt compensation above 500 Hz
  const binMinFloor = new Float32Array(numBins);
  const maxCutDb = 6 + strength * 16; // at 65% => ~16.4 dB chatter cut; at 100% => 22 dB
  const fullCutFloor = Math.pow(10, -maxCutDb / 20);

  const vocalStartBin = Math.max(1, Math.floor(180 / hzPerBin));
  const vocalEndBin = Math.min(numBins - 1, Math.ceil(vocalEndHz / hzPerBin));
  const midSplitBin = Math.max(vocalStartBin + 1, Math.min(vocalEndBin - 1, Math.floor(1200 / hzPerBin)));

  for (let k = 0; k < numBins; k++) {
    const f = k * hzPerBin;
    let w = 0;
    if (f < 250) {
      // Preserve main speaker's core warmth (180–250 Hz) & below
      w = 0;
    } else if (f < 300) {
      w = (f - 250) / 50;
    } else if (f <= vocalEndHz) {
      w = 1.0;
    } else if (f <= vocalEndHz + 500) {
      // Smoothly protect crisp consonants above vocalEndHz
      w = 1.0 - ((f - vocalEndHz) / 500) * 0.72;
    } else if (f <= 6000) {
      // Gentle residual protection for natural consonant sparkle (never thin/robotic)
      w = 0.28 * Math.max(0, 1.0 - (f - (vocalEndHz + 500)) / Math.max(500, 6000 - (vocalEndHz + 500)));
    } else {
      w = 0;
    }
    binWeight[k] = w;
    binMinFloor[k] = 1.0 - w * (1.0 - fullCutFloor);

    // Gentle -2.5 dB/oct tilt compensation above 1.2 kHz (capped at -6 dB)
    // so main speaker's natural upper harmonics aren't mistaken for chatter.
    if (f <= 1200) {
      binTilt[k] = 1.0;
    } else {
      const octaves = Math.log2(f / 1200);
      const tiltDb = Math.max(-6, -2.5 * octaves);
      binTilt[k] = Math.pow(10, tiltDb / 20);
    }
  }

  const hopSec = STUDIO_HOP_SIZE / Math.max(8000, sampleRate);
  const atkCoeff = Math.exp(-hopSec / 0.012); // ~12 ms fast onset tracking
  const relCoeff = Math.exp(-hopSec / 0.095); // ~95 ms natural release
  const atkMix = 1 - atkCoeff;
  const relMix = 1 - relCoeff;
  const effThresholdDb = Number.isFinite(thresholdDb) ? Number(thresholdDb) : -10.0;
  const invSoftRangeDb = 1 / 7.5; // smooth full suppression reached cleanly over 7.5 dB below threshold

  const real = new Float32Array(STUDIO_FFT_SIZE);
  const imag = new Float32Array(STUDIO_FFT_SIZE);
  const mag = new Float32Array(numBins);
  const magSmooth = new Float32Array(numBins);
  const rawGain = new Float32Array(numBins);
  const smoothGain = new Float32Array(numBins);

  // Stereo-linked analysis: compute shared time-frequency mask from channel mix
  // so left/right imaging stays 100% locked.
  const outChannels = Array.from({ length: numChannels }, () => new Float32Array(numSamples));
  const winSums = Array.from({ length: numChannels }, () => new Float32Array(numSamples));
  const chReals = Array.from({ length: numChannels }, () => new Float32Array(STUDIO_FFT_SIZE));
  const chImags = Array.from({ length: numChannels }, () => new Float32Array(STUDIO_FFT_SIZE));
  const prevGain = new Float32Array(numBins).fill(1.0);

  // Hann-windowed STFT peak factor (0.25 * FFT_SIZE for coherent tone / RMS)
  const peakAnchor = globalSpeakerPeakLin * STUDIO_FFT_SIZE * 0.25;
  let dominantEnv = peakAnchor;
  const domAtk = Math.exp(-hopSec / 0.025);
  const domRel = Math.exp(-hopSec / 0.35);

  const safeBatch = 256;
  let lastPct = -1;

  for (let f = 0; f < numFrames; f++) {
    if (f > 0 && f % safeBatch === 0) {
      if (signal && signal.aborted) {
        const err = new Error("Background voice removal cancelled by user.");
        err.name = "AbortError";
        throw err;
      }
      const pct = Math.min(99, Math.floor((f / numFrames) * 100));
      if (onProgress && pct !== lastPct) {
        lastPct = pct;
        onProgress(pct);
      }
      await new Promise((r) => setTimeout(r, 0));
    }

    const offset = f * STUDIO_HOP_SIZE;

    // FFT each channel & measure shared stereo-linked energy
    let sumVocalSq = 0;
    let vocalCount = 0;
    for (let c = 0; c < numChannels; c++) {
      const src = channels[c];
      const cr = chReals[c];
      const ci = chImags[c];
      for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
        const idx = offset + i;
        cr[i] = idx < numSamples ? src[idx] * STUDIO_HANN[i] : 0;
        ci[i] = 0;
      }
      studioFft(cr, ci, false);
    }

    if (numChannels === 1) {
      const cr = chReals[0];
      const ci = chImags[0];
      for (let k = 0; k < numBins; k++) mag[k] = Math.hypot(cr[k], ci[k]);
    } else {
      for (let k = 0; k < numBins; k++) {
        let maxM = 0;
        for (let c = 0; c < numChannels; c++) {
          const m = Math.hypot(chReals[c][k], chImags[c][k]);
          if (m > maxM) maxM = m;
        }
        mag[k] = maxM;
      }
    }

    // 3-bin smooth for stable envelope tracking (ignores narrow single-bin glitches)
    for (let k = 0; k < numBins; k++) {
      const m0 = mag[k];
      const mL = mag[Math.max(0, k - 1)];
      const mR = mag[Math.min(numBins - 1, k + 1)];
      magSmooth[k] = 0.25 * mL + 0.5 * m0 + 0.25 * mR;
    }

    // Dominant vocal harmonic peak in [180, 3500] Hz
    let peakVocal = 0;
    let peakLowMid = 0;
    let peakMidHigh = 0;
    for (let k = vocalStartBin; k <= vocalEndBin; k++) {
      const m = magSmooth[k];
      sumVocalSq += m * m;
      vocalCount++;
      if (m > peakVocal) peakVocal = m;
      if (k <= midSplitBin && m > peakLowMid) peakLowMid = m;
      if (k > midSplitBin && m > peakMidHigh) peakMidHigh = m;
    }

    // Track main speaker peak envelope (anchored to global speaker peak so
    // distant chatter during brief pauses is suppressed instead of becoming the target)
    const dc = peakVocal > dominantEnv ? domAtk : domRel;
    dominantEnv = dc * dominantEnv + (1 - dc) * Math.max(peakVocal, peakAnchor * 0.9);

    // Frame-level deficit when a quieter distant voice speaks alone between main sentences
    const frameRms = Math.sqrt(sumVocalSq / Math.max(1, vocalCount));
    const framePeakRef = Math.max(peakVocal, frameRms * 1.8);
    const frameDeficitDb = linearToDb(Math.max(framePeakRef, EPS) / Math.max(dominantEnv, EPS));
    const frameChatterFactor =
      frameDeficitDb < effThresholdDb
        ? Math.min(1, (effThresholdDb - frameDeficitDb) * invSoftRangeDb)
        : 0;

    // Build speech-priority gain mask
    for (let k = 0; k < numBins; k++) {
      const w = binWeight[k];
      if (w <= 0) {
        rawGain[k] = 1.0;
        continue;
      }

      const localPeak = k <= midSplitBin ? peakLowMid : peakMidHigh;
      const globalRef = dominantEnv * binTilt[k];
      const binRef = Math.max(localPeak * 0.85, globalRef * 0.82);
      const relDb = linearToDb(Math.max(magSmooth[k], EPS) / Math.max(binRef, EPS));

      let binChatterFactor = 0;
      if (relDb < effThresholdDb) {
        binChatterFactor = Math.min(1, (effThresholdDb - relDb) * invSoftRangeDb);
      }
      const combined = Math.max(binChatterFactor, frameChatterFactor);
      const cutDb = combined * maxCutDb * w;
      rawGain[k] = Math.max(binMinFloor[k], Math.pow(10, -cutDb / 20));
    }

    // 5-bin binomial frequency smoothing [1, 4, 6, 4, 1] / 16 prevents watery artifacts
    for (let k = 0; k < numBins; k++) {
      const gM2 = rawGain[Math.max(0, k - 2)];
      const gM1 = rawGain[Math.max(0, k - 1)];
      const g0 = rawGain[k];
      const gP1 = rawGain[Math.min(numBins - 1, k + 1)];
      const gP2 = rawGain[Math.min(numBins - 1, k + 2)];
      smoothGain[k] =
        0.0625 * gM2 + 0.25 * gM1 + 0.375 * g0 + 0.25 * gP1 + 0.0625 * gP2;
    }

    // Dedicated 2–8 kHz anti-buzz temporal smoothing (~0.70) inside BG Voice Suppression
    for (let k = 0; k < numBins; k++) {
      const target = Math.max(binMinFloor[k], smoothGain[k]);
      const prev = prevGain[k];
      const fHz = k * hzPerBin;
      const g =
        fHz >= 2000 && fHz <= 8000
          ? target > prev
            ? prev * 0.70 + target * 0.30
            : prev * 0.72 + target * 0.28
          : target > prev
            ? prev * atkCoeff + target * atkMix
            : prev * relCoeff + target * relMix;
      prevGain[k] = g;
      smoothGain[k] = g;
    }

    // Apply shared mask to each channel & overlap-add
    for (let c = 0; c < numChannels; c++) {
      const cr = chReals[c];
      const ci = chImags[c];
      for (let k = 0; k < numBins; k++) {
        const g = smoothGain[k];
        cr[k] *= g;
        ci[k] *= g;
        if (k > 0 && k < numBins - 1) {
          const mirror = STUDIO_FFT_SIZE - k;
          cr[mirror] *= g;
          ci[mirror] *= g;
        }
      }
      studioFft(cr, ci, true);
      const out = outChannels[c];
      const ws = winSums[c];
      for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
        const idx = offset + i;
        if (idx < numSamples) {
          const w = STUDIO_HANN[i];
          out[idx] += cr[i] * w;
          ws[idx] += w * w;
        }
      }
    }
  }

  // Normalize COLA window sums back in place
  for (let c = 0; c < numChannels; c++) {
    const out = outChannels[c];
    const ws = winSums[c];
    const dst = channels[c];
    for (let i = 0; i < numSamples; i++) {
      dst[i] = ws[i] > 1e-4 ? out[i] / ws[i] : dst[i];
    }
  }

  if (onProgress) onProgress(100);
  return {
    strengthPct: Math.round(strength * 100),
    speakerPeakDb: Math.round(globalSpeakerPeakDb),
  };
}

/**
 * Non-blocking version of applyNoisePrintToBuffer.
 *
 * 1. Runs STFT spectral subtraction inside the dedicated Web Worker
 *    (`/noise-worker.js`) using Transferable Float32Array buffers so the main
 *    UI thread stays 100% free even on 30–60+ minute recordings.
 * 2. Falls back cleanly to tiny 256-frame async chunks on the main thread if
 *    Web Workers are unavailable.
 *
 * Supports live progress `{ percent, completedFrames, totalFrames }` and
 * instant cancellation via `signal` (AbortController) or `isCancelled()`.
 */
export async function applyNoisePrintToBufferAsync(
  audioContext,
  audioBuffer,
  noisePrint,
  {
    reductionPercent = 78,
    reduceByDb = 18,
    fanMode = false,
    preHighpassHz = DEFAULT_PRE_HIGHPASS_HZ,
    roomTonePercent = DEFAULT_ROOM_TONE_PCT,
    attackMs = DEFAULT_SPECTRAL_ATTACK_MS,
    releaseMs = DEFAULT_SPECTRAL_RELEASE_MS,
    residualFloorDb = DEFAULT_RESIDUAL_FLOOR_DB,
    hfTemporalSmooth = DEFAULT_HF_TEMPORAL_SMOOTH,
    alphaOverride = null,
    spectralFloorBeta = null,
    continuousActiveAlpha = false,
    vocalProtectEnabled = true,
    transientRelaxMs = 12,
    chunkFrames = 256,
    onProgress = null,
    isCancelled = null,
    signal = null,
  } = {}
) {
  const numChannels = audioBuffer.numberOfChannels;
  const numSamples = audioBuffer.length;
  const sampleRate = audioBuffer.sampleRate;
  const checkCancelled = () =>
    Boolean((signal && signal.aborted) || (isCancelled && isCancelled()));

  const outBuf = audioContext.createBuffer(numChannels, numSamples, sampleRate);

  if (!noisePrint || !noisePrint.profile || numSamples === 0) {
    for (let c = 0; c < numChannels; c++) {
      outBuf.getChannelData(c).set(audioBuffer.getChannelData(c));
    }
    if (onProgress) onProgress({ percent: 100, completedFrames: 0, totalFrames: 0 });
    return outBuf;
  }

  const pct = Math.max(0, Math.min(100, Number(reductionPercent))) / 100;
  const maxAttenDb = Math.max(0, Math.min(30, Number(reduceByDb)));
  if (pct <= 0 || maxAttenDb <= 0) {
    for (let c = 0; c < numChannels; c++) {
      outBuf.getChannelData(c).set(audioBuffer.getChannelData(c));
    }
    if (onProgress) onProgress({ percent: 100, completedFrames: 0, totalFrames: 0 });
    return outBuf;
  }

  // Prefer dedicated Web Worker with zero-copy Transferable Float32Array buffers
  if (typeof Worker === "function") {
    try {
      const processedChannels = await new Promise((resolve, reject) => {
        const workerUrl = new URL("../../noise-worker.js", import.meta.url);
        const worker = new Worker(workerUrl);

        let settled = false;
        const cleanup = () => {
          if (signal) signal.removeEventListener("abort", onAbort);
          worker.terminate();
        };

        const onAbort = () => {
          if (settled) return;
          settled = true;
          cleanup();
          const err = new Error("Noise reduction cancelled by user.");
          err.name = "AbortError";
          reject(err);
        };

        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
        }

        worker.onmessage = (event) => {
          const msg = event.data;
          if (!msg) return;
          if (msg.type === "progress") {
            if (checkCancelled()) {
              onAbort();
              return;
            }
            if (onProgress) {
              onProgress({
                percent: msg.percent,
                completedFrames: msg.completedFrames,
                totalFrames: msg.totalFrames,
              });
            }
          } else if (msg.type === "done") {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(msg.channels);
          } else if (msg.type === "error") {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error(msg.message || "Noise worker failed."));
          }
        };

        worker.onerror = (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err || new Error("Web Worker error."));
        };

        const copiedChannels = [];
        const transfers = [];
        for (let c = 0; c < numChannels; c++) {
          const copy = new Float32Array(audioBuffer.getChannelData(c));
          copiedChannels.push(copy);
          transfers.push(copy.buffer);
        }
        const noiseProfileCopy = new Float32Array(noisePrint.profile);
        transfers.push(noiseProfileCopy.buffer);

        worker.postMessage(
          {
            type: "spectral",
            channels: copiedChannels,
            noiseProfile: noiseProfileCopy,
            reductionPercent,
            reduceByDb,
            sampleRate,
            fanMode,
            preHighpassHz,
            roomTonePercent,
            attackMs,
            releaseMs,
            residualFloorDb,
            hfTemporalSmooth,
            alphaOverride,
            spectralFloorBeta,
            continuousActiveAlpha,
            vocalProtectEnabled,
            transientRelaxMs,
          },
          transfers
        );
      });

      for (let c = 0; c < numChannels; c++) {
        outBuf.getChannelData(c).set(processedChannels[c]);
      }
      return outBuf;
    } catch (err) {
      if (err && err.name === "AbortError") throw err;
      console.warn("Web Worker unavailable, falling back to async chunks:", err);
    }
  }

  // Fallback: tiny 256-frame async batches yielding to event loop every batch
  const noiseMag = noisePrint.profile;
  const hpHz = Math.max(0, Math.min(250, Number(preHighpassHz) || 0));
  const roomToneBlend = Math.max(0, Math.min(0.35, Number(roomTonePercent) / 100));
  const cleanMix = 1 - roomToneBlend;
  const safeAttackMs = Math.max(2, Math.min(80, Number(attackMs) || DEFAULT_SPECTRAL_ATTACK_MS));
  const safeReleaseMs = Math.max(15, Math.min(400, Number(releaseMs) || DEFAULT_SPECTRAL_RELEASE_MS));

  const numBins = STUDIO_FFT_SIZE / 2 + 1;
  const { binAlpha, binFloor, binProtect, binIsHfBuzz } = buildMultiBandTables(
    numBins,
    sampleRate,
    pct,
    maxAttenDb,
    Boolean(fanMode),
    residualFloorDb,
    alphaOverride,
    spectralFloorBeta
  );

  const hopSec = STUDIO_HOP_SIZE / Math.max(8000, sampleRate);
  const atkCoeff = Math.exp(-hopSec / (safeAttackMs / 1000));
  const relCoeff = Math.exp(-hopSec / (safeReleaseMs / 1000));
  const atkMix = 1 - atkCoeff;
  const relMix = 1 - relCoeff;
  const hfSmooth = Math.max(0.55, Math.min(0.85, Number(hfTemporalSmooth) || DEFAULT_HF_TEMPORAL_SMOOTH));
  const hfSmoothClose = Math.max(hfSmooth, 0.72);
  const hfMix = 1 - hfSmooth;
  const hfMixClose = 1 - hfSmoothClose;

  const numFrames =
    numSamples < STUDIO_FFT_SIZE
      ? 0
      : Math.ceil((numSamples - STUDIO_FFT_SIZE) / STUDIO_HOP_SIZE) + 1;
  const totalWorkFrames = Math.max(1, numFrames * numChannels);
  const safeBatch = Math.max(128, Math.min(512, chunkFrames));
  let completedFrames = 0;
  let lastReportedPct = -1;

  for (let c = 0; c < numChannels; c++) {
    const rawChannelData = audioBuffer.getChannelData(c);
    const channelData =
      hpHz > 0 ? applyHighpass12dB(rawChannelData, hpHz, sampleRate) : rawChannelData;
    const output = outBuf.getChannelData(c);

    if (numSamples < STUDIO_FFT_SIZE) {
      output.set(channelData);
      continue;
    }

    const windowSum = new Float32Array(numSamples);
    const real = new Float32Array(STUDIO_FFT_SIZE);
    const imag = new Float32Array(STUDIO_FFT_SIZE);
    const rawGain = new Float32Array(numBins);
    const smoothGain = new Float32Array(numBins);
    const prevGain = new Float32Array(numBins).fill(1);

    for (let f = 0; f < numFrames; f++) {
      if (f > 0 && f % safeBatch === 0) {
        if (checkCancelled()) {
          const err = new Error("Noise reduction cancelled by user.");
          err.name = "AbortError";
          throw err;
        }
        const progressPct = Math.min(
          99,
          Math.floor((completedFrames / totalWorkFrames) * 100)
        );
        if (onProgress && progressPct !== lastReportedPct) {
          lastReportedPct = progressPct;
          onProgress({
            percent: progressPct,
            completedFrames,
            totalFrames: totalWorkFrames,
          });
        }
        await new Promise((r) => setTimeout(r, 0));
      }

      const offset = f * STUDIO_HOP_SIZE;
      for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
        const idx = offset + i;
        real[i] = idx < numSamples ? channelData[idx] * STUDIO_HANN[i] : 0;
        imag[i] = 0;
      }

      studioFft(real, imag, false);

      for (let k = 0; k < numBins; k++) {
        const m = Math.hypot(real[k], imag[k]);
        const noiseK = noiseMag[k];
        const floorK = binFloor[k];
        if (m <= EPS) {
          rawGain[k] = floorK;
          continue;
        }
        let alphaK = binAlpha[k];
        const snr = noiseK > EPS ? m / noiseK : 100;
        if (!continuousActiveAlpha && binProtect[k] && snr > 2.2) {
          const ease = Math.min(1, (snr - 2.2) / 3.8);
          alphaK *= 1 - ease * 0.55;
        }
        const magSub = Math.max(0, 1 - (alphaK * noiseK) / m);
        const snrSq = snr * snr;
        const wiener = noiseK > EPS ? Math.max(0, (snrSq - alphaK * 0.8) / snrSq) : 1;
        const hybrid = fanMode ? Math.sqrt(magSub * wiener) : magSub;
        rawGain[k] = Math.max(floorK, Math.min(1, hybrid));
      }

      for (let k = 0; k < numBins; k++) {
        const gM2 = rawGain[Math.max(0, k - 2)];
        const gM1 = rawGain[Math.max(0, k - 1)];
        const g0 = rawGain[k];
        const gP1 = rawGain[Math.min(numBins - 1, k + 1)];
        const gP2 = rawGain[Math.min(numBins - 1, k + 2)];
        smoothGain[k] =
          0.0625 * gM2 + 0.25 * gM1 + 0.375 * g0 + 0.25 * gP1 + 0.0625 * gP2;
      }

      for (let k = 0; k < numBins; k++) {
        const target = Math.max(binFloor[k], smoothGain[k]);
        const prev = prevGain[k];
        const g = binIsHfBuzz[k]
          ? target > prev
            ? prev * hfSmooth + target * hfMix
            : prev * hfSmoothClose + target * hfMixClose
          : target > prev
            ? prev * atkCoeff + target * atkMix
            : prev * relCoeff + target * relMix;
        prevGain[k] = g;
        real[k] *= g;
        imag[k] *= g;
        if (k > 0 && k < numBins - 1) {
          const mirror = STUDIO_FFT_SIZE - k;
          real[mirror] *= g;
          imag[mirror] *= g;
        }
      }

      studioFft(real, imag, true);

      for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
        const idx = offset + i;
        if (idx < numSamples) {
          const w = STUDIO_HANN[i];
          output[idx] += real[i] * w;
          windowSum[idx] += w * w;
        }
      }

      completedFrames++;
    }

    const normChunk = 250000;
    for (let i = 0; i < numSamples; i++) {
      if (i > 0 && i % normChunk === 0) {
        if (checkCancelled()) {
          const err = new Error("Noise reduction cancelled by user.");
          err.name = "AbortError";
          throw err;
        }
        await new Promise((r) => setTimeout(r, 0));
      }
      const cleaned =
        windowSum[i] > 1e-4 ? output[i] / windowSum[i] : channelData[i];
      output[i] =
        roomToneBlend > 0 ? cleaned * cleanMix + channelData[i] * roomToneBlend : cleaned;
    }
  }

  if (onProgress) {
    onProgress({
      percent: 100,
      completedFrames: totalWorkFrames,
      totalFrames: totalWorkFrames,
    });
  }
  return outBuf;
}

/**
 * Non-blocking chunked RNNoise WASM processor (256 frames per batch, yields
 * to the event loop between batches) so even 30–60+ minute recordings never
 * freeze Chrome or Android WebView.
 */
export async function denoiseAudioBufferWithRnnoiseAsync(
  audioBuffer,
  strength = "medium",
  { batchFrames = 256, onProgress = null, signal = null } = {}
) {
  const preset =
    CLEANING_PRESETS[String(strength).toLowerCase()] || CLEANING_PRESETS.medium;
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const rnnoiseMod = await loadOfflineRnnoiseModule();

  const numChannels = audioBuffer.numberOfChannels;
  const targetLen = Math.max(
    RNNOISE_FRAME_SIZE,
    Math.ceil(audioBuffer.duration * RNNOISE_SAMPLE_RATE)
  );

  let resampled = audioBuffer;
  if (audioBuffer.sampleRate !== RNNOISE_SAMPLE_RATE) {
    const rCtx = new OfflineCtx(numChannels, targetLen, RNNOISE_SAMPLE_RATE);
    const src = rCtx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(rCtx.destination);
    src.start(0);
    resampled = await rCtx.startRendering();
  }

  const numSamples = resampled.length;
  const frameCount = Math.ceil(numSamples / RNNOISE_FRAME_SIZE);
  const outputs = Array.from({ length: numChannels }, () => new Float32Array(numSamples));
  const vads = new Float32Array(frameCount);

  const states = [];
  const inPtr = rnnoiseMod._malloc(RNNOISE_FRAME_SIZE * 4);
  const outPtr = rnnoiseMod._malloc(RNNOISE_FRAME_SIZE * 4);
  const frameBuf = new Float32Array(RNNOISE_FRAME_SIZE);

  if (!inPtr || !outPtr) {
    if (inPtr) rnnoiseMod._free(inPtr);
    if (outPtr) rnnoiseMod._free(outPtr);
    throw new Error("Failed to allocate RNNoise PCM buffers.");
  }

  const safeBatch = Math.max(128, Math.min(512, batchFrames));
  let lastPercent = -1;

  try {
    for (let c = 0; c < numChannels; c++) {
      const state = rnnoiseMod._rnnoise_create();
      if (!state) throw new Error("Failed to create RNNoise denoiser state.");
      states.push(state);
    }

    const inHeapIdx = inPtr >> 2;
    const outHeapIdx = outPtr >> 2;
    const inChannels = Array.from({ length: numChannels }, (_, c) =>
      resampled.getChannelData(c)
    );

    for (let f = 0; f < frameCount; f++) {
      if (f > 0 && f % safeBatch === 0) {
        if (signal && signal.aborted) {
          const err = new Error("RNNoise cleaning cancelled by user.");
          err.name = "AbortError";
          throw err;
        }
        const percent = Math.min(99, Math.floor((f / frameCount) * 100));
        if (onProgress && percent !== lastPercent) {
          lastPercent = percent;
          onProgress({ percent, completedFrames: f, totalFrames: frameCount });
        }
        await new Promise((r) => setTimeout(r, 0));
      }

      const offset = f * RNNOISE_FRAME_SIZE;
      const validLen = Math.min(RNNOISE_FRAME_SIZE, numSamples - offset);
      let maxFrameVad = 0;

      for (let c = 0; c < numChannels; c++) {
        const src = inChannels[c];
        const dst = outputs[c];
        for (let i = 0; i < validLen; i++) frameBuf[i] = src[offset + i] * PCM_SCALE;
        if (validLen < RNNOISE_FRAME_SIZE) frameBuf.fill(0, validLen);

        rnnoiseMod.HEAPF32.set(frameBuf, inHeapIdx);
        const vad = rnnoiseMod._rnnoise_process_frame(states[c], outPtr, inPtr);
        if (vad > maxFrameVad) maxFrameVad = vad;

        const denoised = rnnoiseMod.HEAPF32.subarray(outHeapIdx, outHeapIdx + validLen);
        for (let i = 0; i < validLen; i++) dst[offset + i] = denoised[i] / PCM_SCALE;
      }

      vads[f] = maxFrameVad;
    }

    // Optional VAD-guided smooth attenuation (yields every 4096 frames on huge clips)
    if (preset.vadThreshold > 0 && preset.vadFloorGain < 1.0) {
      let holdCounter = 0;
      let prevGain = preset.vadFloorGain;
      for (let f = 0; f < frameCount; f++) {
        if (f > 0 && f % 4096 === 0) {
          if (signal && signal.aborted) {
            const err = new Error("RNNoise cleaning cancelled by user.");
            err.name = "AbortError";
            throw err;
          }
          await new Promise((r) => setTimeout(r, 0));
        }
        const offset = f * RNNOISE_FRAME_SIZE;
        const validLen = Math.min(RNNOISE_FRAME_SIZE, numSamples - offset);
        const vadNow = vads[f];
        const vadNext = f + 1 < frameCount ? vads[f + 1] : vadNow;
        const vadLevel = Math.max(vadNow, vadNext * 0.9);
        let targetGain;
        if (vadLevel >= preset.vadThreshold) {
          targetGain = 1.0;
          holdCounter = preset.vadHoldFrames;
        } else if (holdCounter > 0) {
          targetGain = 1.0;
          holdCounter--;
        } else {
          targetGain = preset.vadFloorGain;
        }
        const startGain = prevGain;
        const endGain =
          targetGain > startGain ? targetGain : startGain * 0.45 + targetGain * 0.55;
        const invLen = validLen > 1 ? 1 / (validLen - 1) : 1;
        for (let c = 0; c < numChannels; c++) {
          const dst = outputs[c];
          for (let i = 0; i < validLen; i++) {
            dst[offset + i] *= startGain + (endGain - startGain) * (i * invLen);
          }
        }
        prevGain = endGain;
      }
    }

    if (onProgress) {
      onProgress({ percent: 100, completedFrames: frameCount, totalFrames: frameCount });
    }

    const outCtx = new OfflineCtx(numChannels, numSamples, RNNOISE_SAMPLE_RATE);
    const outBuf = outCtx.createBuffer(numChannels, numSamples, RNNOISE_SAMPLE_RATE);
    for (let c = 0; c < numChannels; c++) {
      outBuf.getChannelData(c).set(outputs[c]);
    }
    return outBuf;
  } finally {
    for (let c = 0; c < states.length; c++) rnnoiseMod._rnnoise_destroy(states[c]);
    rnnoiseMod._free(inPtr);
    rnnoiseMod._free(outPtr);
  }
}

/**
 * Runs the bundled 48 kHz RNNoise WASM denoiser directly on an AudioBuffer
 * and returns a clean AudioBuffer at 48 kHz.
 */
export async function denoiseAudioBufferWithRnnoise(audioBuffer, strength = "medium") {
  return denoiseAudioBufferWithRnnoiseAsync(audioBuffer, strength);
}

/**
 * Computes a compact frequency-intensity spectrogram matrix for the
 * Spectral Frequency Display heatmap (logarithmic/perceptual pitch scaling).
 */
export function computeSpectrogram(audioBuffer, numColumns = 320, numBands = 72) {
  const sr = audioBuffer.sampleRate;
  const len = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;
  const numBins = STUDIO_FFT_SIZE / 2 + 1;

  // Downmix once for fast spectrogram computation
  const mono = new Float32Array(len);
  for (let c = 0; c < numChannels; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += data[i] / numChannels;
  }

  const real = new Float32Array(STUDIO_FFT_SIZE);
  const imag = new Float32Array(STUDIO_FFT_SIZE);
  const matrix = new Float32Array(numColumns * numBands);

  // Map vertical bands log-spaced from 40 Hz to min(12000 Hz, sr/2)
  const minFreq = 40;
  const maxFreq = Math.min(12000, sr * 0.49);
  const logMin = Math.log(minFreq);
  const logMax = Math.log(maxFreq);

  const bandBinStart = new Int32Array(numBands);
  const bandBinEnd = new Int32Array(numBands);
  for (let b = 0; b < numBands; b++) {
    const f0 = Math.exp(logMin + (b / numBands) * (logMax - logMin));
    const f1 = Math.exp(logMin + ((b + 1) / numBands) * (logMax - logMin));
    const k0 = Math.max(1, Math.min(numBins - 1, Math.floor((f0 / sr) * STUDIO_FFT_SIZE)));
    const k1 = Math.max(k0 + 1, Math.min(numBins, Math.ceil((f1 / sr) * STUDIO_FFT_SIZE)));
    bandBinStart[b] = k0;
    bandBinEnd[b] = k1;
  }

  const maxOffset = Math.max(0, len - STUDIO_FFT_SIZE);
  for (let col = 0; col < numColumns; col++) {
    const offset =
      numColumns > 1 ? Math.floor((col / (numColumns - 1)) * maxOffset) : 0;
    for (let i = 0; i < STUDIO_FFT_SIZE; i++) {
      const idx = offset + i;
      real[i] = idx < len ? mono[idx] * STUDIO_HANN[i] : 0;
      imag[i] = 0;
    }
    studioFft(real, imag, false);

    for (let b = 0; b < numBands; b++) {
      let maxMag = 0;
      for (let k = bandBinStart[b]; k < bandBinEnd[b]; k++) {
        const m = Math.hypot(real[k], imag[k]);
        if (m > maxMag) maxMag = m;
      }
      // Convert magnitude to normalized intensity [0..1] over ~72 dB dynamic range
      const db = 20 * Math.log10(maxMag / (STUDIO_FFT_SIZE * 0.25) + 1e-6);
      const norm = Math.max(0, Math.min(1, (db + 72) / 68));
      matrix[col * numBands + b] = norm;
    }
  }

  return { numColumns, numBands, minFreq, maxFreq, matrix };
}

/**
 * Sample-accurate non-destructive AudioBuffer edit helpers with tiny
 * micro-fades (3 ms) at edit boundaries to avoid clicks or pops.
 */
export function trimAudioBuffer(audioContext, audioBuffer, startSec, endSec) {
  const sr = audioBuffer.sampleRate;
  const start = Math.max(0, Math.floor(startSec * sr));
  const end = Math.min(audioBuffer.length, Math.floor(endSec * sr));
  const newLen = Math.max(1, end - start);
  const fadeSamples = Math.min(Math.floor(sr * 0.003), Math.floor(newLen / 4));

  const out = audioContext.createBuffer(
    audioBuffer.numberOfChannels,
    newLen,
    sr
  );
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    const src = audioBuffer.getChannelData(c);
    const dst = out.getChannelData(c);
    dst.set(src.subarray(start, start + newLen));
    for (let i = 0; i < fadeSamples; i++) {
      const g = i / fadeSamples;
      dst[i] *= g;
      dst[newLen - 1 - i] *= g;
    }
  }
  return out;
}

export function deleteAudioRegion(audioContext, audioBuffer, startSec, endSec) {
  const sr = audioBuffer.sampleRate;
  const start = Math.max(0, Math.floor(startSec * sr));
  const end = Math.min(audioBuffer.length, Math.floor(endSec * sr));
  const removed = end - start;
  const newLen = audioBuffer.length - removed;
  if (removed <= 0 || newLen < Math.floor(sr * 0.02)) {
    return audioBuffer;
  }

  const fadeSamples = Math.min(
    Math.floor(sr * 0.004),
    start,
    audioBuffer.length - end
  );
  const out = audioContext.createBuffer(
    audioBuffer.numberOfChannels,
    newLen,
    sr
  );

  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    const src = audioBuffer.getChannelData(c);
    const dst = out.getChannelData(c);
    dst.set(src.subarray(0, start), 0);
    dst.set(src.subarray(end), start);
    for (let i = 0; i < fadeSamples; i++) {
      const gOut = 1 - i / fadeSamples;
      const gIn = i / fadeSamples;
      if (start - fadeSamples + i >= 0) dst[start - fadeSamples + i] *= gOut;
      if (start + i < newLen) dst[start + i] *= gIn;
    }
  }
  return out;
}

export function silenceAudioRegion(audioContext, audioBuffer, startSec, endSec) {
  const sr = audioBuffer.sampleRate;
  const start = Math.max(0, Math.floor(startSec * sr));
  const end = Math.min(audioBuffer.length, Math.floor(endSec * sr));
  const fadeSamples = Math.min(Math.floor(sr * 0.004), Math.floor((end - start) / 2));

  const out = audioContext.createBuffer(
    audioBuffer.numberOfChannels,
    audioBuffer.length,
    sr
  );
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    const src = audioBuffer.getChannelData(c);
    const dst = out.getChannelData(c);
    dst.set(src);
    for (let i = start; i < end; i++) dst[i] = 0;
    for (let i = 0; i < fadeSamples; i++) {
      const gOut = 1 - i / fadeSamples;
      const gIn = i / fadeSamples;
      if (start - fadeSamples + i >= 0) dst[start - fadeSamples + i] *= gOut;
      if (end + i < audioBuffer.length) dst[end + i] *= gIn;
    }
  }
  return out;
}

/**
 * Wires an ordered Effects Rack array onto ANY BaseAudioContext
 * (live AudioContext OR OfflineAudioContext).
 * Returns `{ input, output, modulesById, applyParams }`.
 */
export function buildEffectsRackChain(audioContext, rack, options = {}) {
  const includeRealtimeGate = Boolean(options.includeRealtimeGate);
  const modulesById = {};
  let head = audioContext.createGain();
  let current = head;

  rack.forEach((mod) => {
    if (mod.id === "highpass") {
      const hp1 = audioContext.createBiquadFilter();
      hp1.type = "highpass";
      hp1.frequency.value = mod.enabled ? mod.params.frequency : 10;
      hp1.Q.value = 0.707;
      current.connect(hp1);
      current = hp1;

      const hp2 = audioContext.createBiquadFilter();
      hp2.type = "highpass";
      hp2.frequency.value = mod.enabled && mod.params.slope24 ? mod.params.frequency : 10;
      hp2.Q.value = 0.707;
      current.connect(hp2);
      current = hp2;

      modulesById.highpass = { hp: hp1, hp2 };
    } else if (mod.id === "humnotch") {
      const freqs = [50, 100, 120];
      const notches = freqs.map((hz) => {
        const n = audioContext.createBiquadFilter();
        n.type = mod.enabled ? "notch" : "allpass";
        n.frequency.value = hz;
        n.Q.value = mod.params.q || 10;
        current.connect(n);
        current = n;
        return n;
      });
      modulesById.humnotch = { notches };
    } else if (mod.id === "noisegate") {
      if (includeRealtimeGate && typeof audioContext.createAnalyser === "function") {
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.2;
        const gateGain = audioContext.createGain();
        gateGain.gain.value = 1.0;
        current.connect(analyser);
        analyser.connect(gateGain);
        current = gateGain;
        modulesById.noisegate = {
          analyser,
          gateGain,
          enabled: mod.enabled,
          threshold: mod.params.threshold,
        };
      }
    } else if (mod.id === "eq") {
      const low = audioContext.createBiquadFilter();
      low.type = mod.params.lowFreq ? "peaking" : "lowshelf";
      low.frequency.value = mod.params.lowFreq || 180;
      if (mod.params.lowFreq) low.Q.value = 0.85;
      low.gain.value = mod.enabled ? mod.params.lowGain : 0;

      const mid = audioContext.createBiquadFilter();
      mid.type = "peaking";
      mid.frequency.value = mod.params.midFreq || 2500;
      mid.Q.value = mod.params.midQ || 1.0;
      mid.gain.value = mod.enabled ? mod.params.midGain : 0;

      const high = audioContext.createBiquadFilter();
      high.type = "highshelf";
      high.frequency.value = 8000;
      high.gain.value = mod.enabled ? mod.params.highGain : 0;

      current.connect(low);
      low.connect(mid);
      mid.connect(high);
      current = high;
      modulesById.eq = { low, mid, high };
    } else if (mod.id === "deesser") {
      const lp = audioContext.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = mod.enabled
        ? mod.params.frequency
        : Math.min(22000, audioContext.sampleRate * 0.49);
      lp.Q.value = 0.707;
      current.connect(lp);
      current = lp;
      modulesById.deesser = { lp };
    } else if (mod.id === "compressor") {
      const comp = audioContext.createDynamicsCompressor();
      comp.threshold.value = mod.enabled ? mod.params.threshold : 0;
      comp.ratio.value = mod.enabled ? mod.params.ratio : 1;
      comp.knee.value = 18;
      comp.attack.value = 0.005;
      comp.release.value = 0.15;

      const makeup = audioContext.createGain();
      makeup.gain.value = mod.enabled ? mod.params.makeupGain : 1;

      current.connect(comp);
      comp.connect(makeup);
      current = makeup;
      modulesById.compressor = { comp, makeup };
    }
  });

  // Subtle output safety limiter (-1.0 dB ceiling) so live playback never clips
  const limiter = audioContext.createDynamicsCompressor();
  limiter.threshold.value = -1.0;
  limiter.knee.value = 3;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.08;
  current.connect(limiter);
  current = limiter;
  modulesById.limiter = { limiter };

  const applyParams = (nextRack, immediate = false) => {
    const now = audioContext.currentTime || 0;
    const set = (param, value) => {
      if (immediate || typeof param.setTargetAtTime !== "function") {
        param.value = value;
      } else {
        param.setTargetAtTime(value, now, 0.015);
      }
    };

    nextRack.forEach((mod) => {
      const refs = modulesById[mod.id];
      if (!refs) return;
      if (mod.id === "highpass") {
        set(refs.hp.frequency, mod.enabled ? mod.params.frequency : 10);
        if (refs.hp2) {
          set(
            refs.hp2.frequency,
            mod.enabled && mod.params.slope24 ? mod.params.frequency : 10
          );
        }
      } else if (mod.id === "humnotch") {
        refs.notches.forEach((n) => {
          n.type = mod.enabled ? "notch" : "allpass";
          set(n.Q, mod.params.q || 10);
        });
      } else if (mod.id === "noisegate") {
        refs.enabled = mod.enabled;
        refs.threshold = mod.params.threshold;
        if (!mod.enabled) {
          set(refs.gateGain.gain, 1.0);
        }
      } else if (mod.id === "eq") {
        set(refs.low.gain, mod.enabled ? mod.params.lowGain : 0);
        set(refs.mid.gain, mod.enabled ? mod.params.midGain : 0);
        set(refs.high.gain, mod.enabled ? mod.params.highGain : 0);
      } else if (mod.id === "deesser") {
        set(
          refs.lp.frequency,
          mod.enabled
            ? mod.params.frequency
            : Math.min(22000, audioContext.sampleRate * 0.49)
        );
      } else if (mod.id === "compressor") {
        set(refs.comp.threshold, mod.enabled ? mod.params.threshold : 0);
        set(refs.comp.ratio, mod.enabled ? mod.params.ratio : 1);
        set(refs.makeup.gain, mod.enabled ? mod.params.makeupGain : 1);
      }
    });
  };

  return { input: head, output: current, modulesById, applyParams };
}

/**
 * Starts a lightweight real-time Noise Gate loop for a live
 * buildEffectsRackChain(..., { includeRealtimeGate: true }) instance.
 * Uses smooth release (~65 ms time constant) and 130 ms hold tail so word
 * endings are never clipped. Returns a cleanup stop() function.
 */
export function startRackRealtimeGate(audioContext, chain) {
  const gate = chain && chain.modulesById && chain.modulesById.noisegate;
  if (!gate || !gate.analyser || !gate.gateGain) return () => {};

  const { analyser, gateGain } = gate;
  const hasFloat = typeof analyser.getFloatTimeDomainData === "function";
  const floatData = hasFloat ? new Float32Array(analyser.fftSize) : null;
  const byteData = !hasFloat ? new Uint8Array(analyser.fftSize) : null;
  const floorGain = Math.pow(10, -68 / 20);
  const holdMs = 25;

  let gateOpen = true;
  let lastOpenMs = performance.now();

  const timerId = setInterval(() => {
    if (!gate.enabled) {
      if (!gateOpen) {
        gateOpen = true;
        gateGain.gain.setTargetAtTime(1.0, audioContext.currentTime, 0.008);
      }
      return;
    }

    let sumSq = 0;
    if (hasFloat) {
      analyser.getFloatTimeDomainData(floatData);
      for (let i = 0; i < floatData.length; i++) {
        sumSq += floatData[i] * floatData[i];
      }
      sumSq /= floatData.length;
    } else {
      analyser.getByteTimeDomainData(byteData);
      for (let i = 0; i < byteData.length; i++) {
        const s = (byteData[i] - 128) / 128;
        sumSq += s * s;
      }
      sumSq /= byteData.length;
    }

    const rms = Math.sqrt(sumSq);
    const levelDb = linearToDb(rms);
    const thresholdDb = Number(gate.threshold ?? -39);
    const nowMs = performance.now();
    const nowAudio = audioContext.currentTime;

    if (levelDb >= thresholdDb + 3) {
      lastOpenMs = nowMs;
      if (!gateOpen) {
        gateOpen = true;
        gateGain.gain.setTargetAtTime(1.0, nowAudio, 0.006); // ~6 ms fast attack for quiet breaths
      }
    } else if (levelDb < thresholdDb + 3) {
      if (nowMs - lastOpenMs >= holdMs) {
        gateOpen = false;
        const underDb = Math.max(0, thresholdDb + 3 - levelDb);
        const targetGain = Math.max(floorGain, Math.pow(10, -(underDb * 3.0) / 20)); // ~4:1 downward expansion
        gateGain.gain.setTargetAtTime(targetGain, nowAudio, 0.028); // ~65 ms smooth release tail
      }
    }
  }, 12);

  return () => clearInterval(timerId);
}

/**
 * Measures BS.1770-style gated loudness (LUFS approximation) using 400 ms
 * RMS blocks with absolute (-70 LUFS) and relative (-10 LU) gating so pauses
 * between words don't skew the spoken loudness measurement.
 * Yields to the event loop on long files so the browser never freezes.
 */
export async function measureIntegratedLufs(audioBuffer, { yieldEveryBlocks = 2500 } = {}) {
  const numChannels = audioBuffer.numberOfChannels;
  const numSamples = audioBuffer.length;
  const sr = audioBuffer.sampleRate;
  if (numSamples === 0) return -96;

  const blockSamples = Math.max(128, Math.floor(sr * 0.4));
  const hopSamples = Math.max(64, Math.floor(sr * 0.1));
  const totalBlocks = Math.max(1, Math.floor((numSamples - blockSamples) / hopSamples) + 1);
  const sampleStride = Math.max(1, Math.floor(blockSamples / 400));

  const absGatePow = Math.pow(10, (-70 + 0.691) / 10);
  const blockPows = [];
  const channels = [];
  for (let c = 0; c < numChannels; c++) channels.push(audioBuffer.getChannelData(c));

  for (let b = 0; b < totalBlocks; b++) {
    if (b > 0 && b % yieldEveryBlocks === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const start = b * hopSamples;
    const end = Math.min(numSamples, start + blockSamples);
    let sumPow = 0;
    for (let c = 0; c < numChannels; c++) {
      const data = channels[c];
      let chSum = 0;
      let count = 0;
      for (let i = start; i < end; i += sampleStride) {
        const s = data[i];
        chSum += s * s;
        count++;
      }
      sumPow += chSum / Math.max(1, count);
    }
    if (sumPow >= absGatePow) {
      blockPows.push(sumPow);
    }
  }

  if (blockPows.length === 0) return -96;

  let ungatedMean = 0;
  for (let i = 0; i < blockPows.length; i++) ungatedMean += blockPows[i];
  ungatedMean /= blockPows.length;

  // Relative gate at -10 LU below ungated mean
  const relGatePow = ungatedMean * Math.pow(10, -10 / 10);
  let gatedSum = 0;
  let gatedCount = 0;
  for (let i = 0; i < blockPows.length; i++) {
    if (blockPows[i] >= relGatePow) {
      gatedSum += blockPows[i];
      gatedCount++;
    }
  }
  const finalMean = gatedCount > 0 ? gatedSum / gatedCount : ungatedMean;
  return -0.691 + 10 * Math.log10(Math.max(finalMean, 1e-12));
}

/**
 * Normalizes an AudioBuffer in place to `targetLufs` (default -14.0 LUFS for
 * YouTube, Instagram Reels & Shorts) with a max +16 dB safety cap and a soft
 * True-Peak limiter ceiling at `ceilingDb` (-1.0 dBTP).
 */
export async function normalizeBufferToLufs(
  audioBuffer,
  targetLufs = -14.0,
  ceilingDb = -1.0
) {
  const measuredLufs = await measureIntegratedLufs(audioBuffer);
  if (!Number.isFinite(measuredLufs) || measuredLufs <= -70) {
    return { measuredLufs, appliedGainDb: 0, finalLufs: measuredLufs };
  }

  // Cap upward boost to +16 dB so quiet room noise is never blasted
  const desiredGainDb = Math.max(-24, Math.min(16, targetLufs - measuredLufs));
  const gainLin = Math.pow(10, desiredGainDb / 20);
  const limiterCeiling = Math.pow(10, ceilingDb / 20);
  const softKneeStart = limiterCeiling * 0.86;
  const kneeRange = limiterCeiling - softKneeStart;

  const numChannels = audioBuffer.numberOfChannels;
  const numSamples = audioBuffer.length;
  const chunkSamples = 250000;

  for (let c = 0; c < numChannels; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < numSamples; i++) {
      if (i > 0 && i % chunkSamples === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
      const x = data[i] * gainLin;
      const abs = Math.abs(x);
      if (abs > softKneeStart) {
        const sign = x < 0 ? -1 : 1;
        const over = (abs - softKneeStart) / kneeRange;
        const shaped = sign * (softKneeStart + kneeRange * Math.tanh(over));
        // True-peak brickwall safety clamp at ceilingDb (-1.0 dBTP)
        data[i] = Math.max(-limiterCeiling, Math.min(limiterCeiling, shaped));
      } else {
        data[i] = x;
      }
    }
  }

  return {
    measuredLufs,
    appliedGainDb: desiredGainDb,
    finalLufs: targetLufs,
  };
}

/**
 * Renders the full Studio state (optional Noise Print Reduction + exact
 * ordered Effects Rack + optional -14 LUFS loudness normalization) through
 * OfflineAudioContext into a 16-bit PCM .wav Blob.
 */
export async function renderStudioExportWav(
  audioBuffer,
  {
    rack,
    noisePrint = null,
    nrEnabled = true,
    nrPercent = 78,
    nrReduceDb = 18,
    roomTonePercent = DEFAULT_ROOM_TONE_PCT,
    preHighpassHz = DEFAULT_PRE_HIGHPASS_HZ,
    attackMs = DEFAULT_SPECTRAL_ATTACK_MS,
    releaseMs = DEFAULT_SPECTRAL_RELEASE_MS,
    residualFloorDb = DEFAULT_RESIDUAL_FLOOR_DB,
    hfTemporalSmooth = DEFAULT_HF_TEMPORAL_SMOOTH,
    alphaOverride = null,
    spectralFloorBeta = null,
    continuousActiveAlpha = false,
    fanMode = false,
    targetLufs = null,
    ceilingDb = -1.0,
  } = {}
) {
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) {
    throw new Error("OfflineAudioContext is not supported in this browser.");
  }

  let workingBuffer = audioBuffer;
  let preHpApplied = false;
  if (nrEnabled && noisePrint && noisePrint.profile) {
    const nrCtx = new OfflineCtx(
      audioBuffer.numberOfChannels,
      audioBuffer.length,
      audioBuffer.sampleRate
    );
    workingBuffer = await applyNoisePrintToBufferAsync(
      nrCtx,
      audioBuffer,
      noisePrint,
      {
        reductionPercent: nrPercent,
        reduceByDb: nrReduceDb,
        roomTonePercent,
        preHighpassHz,
        attackMs,
        releaseMs,
        residualFloorDb,
        hfTemporalSmooth,
        alphaOverride,
        spectralFloorBeta,
        continuousActiveAlpha,
        fanMode,
      }
    );
    preHpApplied = preHighpassHz > 0;
  }

  // Avoid double high-passing when preHighpassHz already cleared sub-rumble offline
  const baseRack = rack || DEFAULT_EFFECTS_RACK();
  const activeRack = preHpApplied
    ? baseRack.map((m) =>
        m.id === "highpass" && m.enabled && Number(m.params?.frequency) <= preHighpassHz + 5
          ? { ...m, enabled: false }
          : m
      )
    : baseRack;
  const gateMod = activeRack.find((m) => m.id === "noisegate" && m.enabled);
  if (gateMod) {
    const gateCtx = new OfflineCtx(
      workingBuffer.numberOfChannels,
      workingBuffer.length,
      workingBuffer.sampleRate
    );
    const channels = [];
    for (let c = 0; c < workingBuffer.numberOfChannels; c++) {
      channels.push(new Float32Array(workingBuffer.getChannelData(c)));
    }
    applyHfTailDamper(channels, workingBuffer.sampleRate, {
      thresholdDb: AUDIOLAB_CLEAN_NR.hfTailDamperThresholdDb,
      maxCutDb: AUDIOLAB_CLEAN_NR.hfTailDamperCutDb,
      relativeToPeakDb: AUDIOLAB_CLEAN_NR.hfRelativeToPeakDb,
      relativeMaxCutDb: AUDIOLAB_CLEAN_NR.hfRelativeMaxCutDb,
    });
    applySoftDownwardExpander(channels, workingBuffer.sampleRate, {
      thresholdDb: gateMod.params.threshold,
      ratio: AUDIOLAB_CLEAN_NR.gateRatio,
      floorDb: AUDIOLAB_CLEAN_NR.gateFloorDb,
      attackMs: AUDIOLAB_CLEAN_NR.gateAttackMs,
      holdMs: AUDIOLAB_CLEAN_NR.gateHoldMs,
      releaseMs: AUDIOLAB_CLEAN_NR.gateReleaseMs,
      fadeOutMs: AUDIOLAB_CLEAN_NR.gateFadeOutMs,
    });
    const gatedBuf = gateCtx.createBuffer(
      workingBuffer.numberOfChannels,
      workingBuffer.length,
      workingBuffer.sampleRate
    );
    for (let c = 0; c < workingBuffer.numberOfChannels; c++) {
      gatedBuf.getChannelData(c).set(channels[c]);
    }
    workingBuffer = gatedBuf;
  }

  // Build chain with noisegate already applied offline (no duplicate processing)
  const offlineRack = gateMod
    ? activeRack.map((m) => (m.id === "noisegate" ? { ...m, enabled: false } : m))
    : activeRack;

  const offlineCtx = new OfflineCtx(
    workingBuffer.numberOfChannels,
    workingBuffer.length,
    workingBuffer.sampleRate
  );
  const src = offlineCtx.createBufferSource();
  src.buffer = workingBuffer;

  const chain = buildEffectsRackChain(offlineCtx, offlineRack);
  src.connect(chain.input);
  chain.output.connect(offlineCtx.destination);
  src.start(0);

  const rendered = await offlineCtx.startRendering();

  let normalizationStats = null;
  if (Number.isFinite(targetLufs)) {
    normalizationStats = await normalizeBufferToLufs(
      rendered,
      targetLufs,
      ceilingDb
    );
  } else {
    // Output Soft Limiter (-1.0 dBFS ceiling = 0.89125) so loud lines never clip
    const limiterCeiling = Math.pow(10, ceilingDb / 20);
    const softKneeStart = limiterCeiling * 0.85;
    const kneeRange = limiterCeiling - softKneeStart;

    for (let c = 0; c < rendered.numberOfChannels; c++) {
      const data = rendered.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        const x = data[i];
        const abs = Math.abs(x);
        if (abs > softKneeStart) {
          const sign = x < 0 ? -1 : 1;
          const over = (abs - softKneeStart) / kneeRange;
          data[i] = sign * (softKneeStart + kneeRange * Math.tanh(over));
        }
      }
    }
  }

  return {
    wavBlob: encodeAudioBufferToWav(rendered),
    duration: rendered.duration,
    sampleRate: rendered.sampleRate,
    numberOfChannels: rendered.numberOfChannels,
    normalizationStats,
  };
}
