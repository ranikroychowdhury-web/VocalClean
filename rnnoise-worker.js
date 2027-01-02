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
    const {
      channels,
      wasmBinary = null,
      wetMix = 0.88,
      floorDb = -22,
      smoothMs = 12,
    } = data;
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

    const safeWet = Math.max(0.5, Math.min(1.0, Number(wetMix) || 0.88));
    const safeDry = 1.0 - safeWet;
    const minGainFloor = Math.pow(10, Math.min(-6, Math.max(-40, Number(floorDb) || -22)) / 20);
    const sr = 48000;
    const envAtk = Math.exp(-1 / Math.max(1, sr * 0.0015));
    const fastRel = Math.exp(-1 / Math.max(1, sr * 0.002)); // fast 2 ms detector catches sudden consonant drops
    const gainAtk = Math.exp(-1 / Math.max(1, sr * 0.002));
    const gainRel = Math.exp(-1 / Math.max(1, sr * (Math.max(5, Math.min(30, Number(smoothMs) || 12)) / 1000))); // 10–15 ms smooth envelope

    const drySq = new Float32Array(numChannels);
    const wetSq = new Float32Array(numChannels);
    const smoothGain = new Float32Array(numChannels);
    smoothGain.fill(1.0);

    let vadSum = 0;
    let lastPct = -1;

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
        let dSq = drySq[c];
        let wSq = wetSq[c];
        let sg = smoothGain[c];

        for (let i = 0; i < validLen; i++) {
          const dry = src[offset + i];
          const wet = denoised[i] / PCM_SCALE;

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

          // Rescue fast/soft consonants (f, s, ch, k, kh) if RNNoise ducks faster than
          // the 12 ms smoothing envelope or deeper than the -22 dB floor, then blend 88/12 wet/dry.
          const lift = Math.min(1.0, Math.max(0.0, sg - instGain));
          const lifted = wet + dry * lift;
          dst[offset + i] = lifted * safeWet + dry * safeDry;
        }

        drySq[c] = dSq;
        wetSq[c] = wSq;
        smoothGain[c] = sg;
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
