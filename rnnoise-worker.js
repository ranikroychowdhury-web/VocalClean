/* eslint-disable no-restricted-globals */
/**
 * VocalClean Dedicated RNNoise Neural Speech Enhancement Worker (`rnnoise-worker.js`)
 *
 * Runs the bundled 48 kHz RNNoise WebAssembly neural model (`rnnoise-jitsi.js`
 * + `rnnoise-jitsi.wasm`) completely off the main UI thread using Transferable
 * Float32Array buffers.
 *
 * Processes 480-sample (10 ms @ 48 kHz) frames continuously across the full
 * audio buffer with zero dropouts or UI freezes.
 *
 * Messages IN:
 *   {
 *     type: "rnnoise",
 *     channels: Float32Array[], // transferred, 48 kHz
 *     wasmBinary?: ArrayBuffer  // optional pre-fetched WASM binary (transferred)
 *   }
 *
 * Messages OUT:
 *   { type: "progress", percent: number, completedFrames: number, totalFrames: number }
 *   { type: "done", channels: Float32Array[], avgVad: number } // transferred
 *   { type: "error", message: string }
 */

import createRNNWasmModule from "./src/vendor/rnnoise/rnnoise-jitsi.js";

const FRAME_SIZE = 480; // 10 ms @ 48 kHz
const PCM_SCALE = 32767;
const WASM_URL = new URL("./src/vendor/rnnoise/rnnoise-jitsi.wasm", import.meta.url).href;

let cachedModulePromise = null;

async function getRnnoiseModule(wasmBinaryOverride = null) {
  if (wasmBinaryOverride) {
    return createRNNWasmModule({ wasmBinary: wasmBinaryOverride });
  }
  if (!cachedModulePromise) {
    cachedModulePromise = (async () => {
      const res = await fetch(WASM_URL, { credentials: "same-origin" });
      if (!res.ok) {
        throw new Error(`Failed to fetch RNNoise WASM (${res.status} ${res.statusText})`);
      }
      const binary = await res.arrayBuffer();
      return createRNNWasmModule({ wasmBinary: binary });
    })().catch((err) => {
      cachedModulePromise = null;
      throw err;
    });
  }
  return cachedModulePromise;
}

self.onmessage = async (event) => {
  const data = event.data;
  if (!data || data.type !== "rnnoise") return;

  let mod = null;
  let inPtr = 0;
  let outPtr = 0;
  const states = [];

  try {
    const { channels, wasmBinary = null } = data;
    if (!channels || channels.length === 0) {
      self.postMessage({ type: "done", channels: [], avgVad: 0 });
      return;
    }

    const numChannels = channels.length;
    const numSamples = channels[0].length;
    if (numSamples === 0) {
      const transfers = channels.map((ch) => ch.buffer);
      self.postMessage({ type: "done", channels, avgVad: 0 }, transfers);
      return;
    }

    mod = await getRnnoiseModule(wasmBinary);
    inPtr = mod._malloc(FRAME_SIZE * 4);
    outPtr = mod._malloc(FRAME_SIZE * 4);
    if (!inPtr || !outPtr) {
      throw new Error("Failed to allocate RNNoise WASM PCM buffers.");
    }

    for (let c = 0; c < numChannels; c++) {
      const st = mod._rnnoise_create();
      if (!st) throw new Error("Failed to create RNNoise denoiser state.");
      states.push(st);
    }

    const frameCount = Math.ceil(numSamples / FRAME_SIZE);
    const reportEvery = Math.max(128, Math.min(1024, Math.floor(frameCount / 60)));
    const outputs = channels.map(() => new Float32Array(numSamples));
    const frameBuf = new Float32Array(FRAME_SIZE);
    const inHeapIdx = inPtr >> 2;
    const outHeapIdx = outPtr >> 2;

    let vadSum = 0;
    let lastPct = -1;
    let smoothVad = 0.5;
    let frameGain = 1.0;

    for (let f = 0; f < frameCount; f++) {
      const offset = f * FRAME_SIZE;
      const validLen = Math.min(FRAME_SIZE, numSamples - offset);
      let maxFrameVad = 0;

      for (let c = 0; c < numChannels; c++) {
        const src = channels[c];
        const dst = outputs[c];
        for (let i = 0; i < validLen; i++) {
          frameBuf[i] = src[offset + i] * PCM_SCALE;
        }
        if (validLen < FRAME_SIZE) {
          frameBuf.fill(0, validLen);
        }

        mod.HEAPF32.set(frameBuf, inHeapIdx);
        const vad = mod._rnnoise_process_frame(states[c], outPtr, inPtr);
        if (vad > maxFrameVad) maxFrameVad = vad;

        const denoised = mod.HEAPF32.subarray(outHeapIdx, outHeapIdx + validLen);
        for (let i = 0; i < validLen; i++) {
          dst[offset + i] = denoised[i] / PCM_SCALE;
        }
      }

      // Adaptive frame smoothing: keep speech frames (vad >= 0.30) at exact unity 1.0,
      // and smoothly settle residual hum/chatter on low-VAD frames (up to -1.5 dB, zero pumping).
      const vadCoeff = maxFrameVad > smoothVad ? 0.65 : 0.25;
      smoothVad = smoothVad * (1 - vadCoeff) + maxFrameVad * vadCoeff;
      const targetGain = smoothVad >= 0.30 ? 1.0 : 0.84 + 0.16 * (smoothVad / 0.30);
      const prevGain = frameGain;
      frameGain = frameGain * 0.60 + targetGain * 0.40;

      if (prevGain < 0.999 || frameGain < 0.999) {
        const invLen = validLen > 1 ? 1 / (validLen - 1) : 0;
        for (let c = 0; c < numChannels; c++) {
          const dst = outputs[c];
          for (let i = 0; i < validLen; i++) {
            const g = prevGain + (frameGain - prevGain) * (i * invLen);
            dst[offset + i] *= g;
          }
        }
      }

      vadSum += maxFrameVad;

      if (f > 0 && f % reportEvery === 0) {
        const percent = Math.min(99, Math.floor((f / frameCount) * 100));
        if (percent !== lastPct) {
          lastPct = percent;
          self.postMessage({
            type: "progress",
            percent,
            completedFrames: f,
            totalFrames: frameCount,
          });
        }
      }
    }

    self.postMessage({
      type: "progress",
      percent: 100,
      completedFrames: frameCount,
      totalFrames: frameCount,
    });

    const transfers = outputs.map((buf) => buf.buffer);
    self.postMessage(
      {
        type: "done",
        channels: outputs,
        avgVad: frameCount > 0 ? vadSum / frameCount : 0,
      },
      transfers
    );
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err && err.message ? err.message : "RNNoise worker error",
    });
  } finally {
    if (mod) {
      for (let c = 0; c < states.length; c++) {
        try {
          mod._rnnoise_destroy(states[c]);
        } catch {
          // Ignore
        }
      }
      if (inPtr) mod._free(inPtr);
      if (outPtr) mod._free(outPtr);
    }
  }
};
