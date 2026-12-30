/**
 * All-in-one non-blocking AI Speech Cleanup pipeline:
 * 1. AI Noise Removal (RNNoise WASM in 256-frame async batches, wet/dry blend)
 * 2. Echo Remover / De-Echo (dynamic slapback tail suppression with transient hold)
 * 3. Reverb Remover / De-Reverb (diffuse tail tightening between syllables)
 * 4. Soft True-Peak Limiter (-1.0 dBTP ceiling, zero EQ coloring or pumping)
 */

import {
  applyBackgroundVoiceSuppressionAsync,
  denoiseAudioBufferWithRnnoiseAsync,
} from "./audioCleaner.js";

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    const err = new Error("AI cleaning cancelled by user.");
    err.name = "AbortError";
    throw err;
  }
}

/**
 * Dynamic envelope De-Echo pass (targets late slapback room reflections
 * while preserving sharp speech consonant transients & natural voice tone).
 */
export async function applyDeEchoAsync(
  channels,
  sampleRate,
  strengthPct = 40,
  { onProgress = null, signal = null } = {}
) {
  const strength = Math.max(0, Math.min(100, Number(strengthPct))) / 100;
  if (strength <= 0 || channels.length === 0) return;

  const numChannels = channels.length;
  const numSamples = channels[0].length;
  const maxAttenLin = Math.pow(10, -(strength * 14) / 20); // up to -14 dB tail cut

  // Dual envelope trackers: fast captures speech onset, slow captures room slapback
  const fastAtk = Math.exp(-1 / Math.max(1, sampleRate * 0.004));
  const fastRel = Math.exp(-1 / Math.max(1, sampleRate * 0.025));
  const slowAtk = Math.exp(-1 / Math.max(1, sampleRate * 0.065));
  const slowRel = Math.exp(-1 / Math.max(1, sampleRate * 0.28));
  const gainAtk = Math.exp(-1 / Math.max(1, sampleRate * 0.005));
  const gainRel = Math.exp(-1 / Math.max(1, sampleRate * 0.085));

  let fastEnv = 0;
  let slowEnv = 0;
  let gain = 1.0;

  const yieldEvery = 180000;
  for (let i = 0; i < numSamples; i++) {
    if (i > 0 && i % yieldEvery === 0) {
      throwIfAborted(signal);
      if (onProgress) onProgress(Math.floor((i / numSamples) * 100));
      await new Promise((r) => setTimeout(r, 0));
    }

    let maxAbs = 0;
    for (let c = 0; c < numChannels; c++) {
      const a = Math.abs(channels[c][i]);
      if (a > maxAbs) maxAbs = a;
    }

    fastEnv = (maxAbs > fastEnv ? fastAtk : fastRel) * fastEnv + (1 - (maxAbs > fastEnv ? fastAtk : fastRel)) * maxAbs;
    slowEnv = (maxAbs > slowEnv ? slowAtk : slowRel) * slowEnv + (1 - (maxAbs > slowEnv ? slowAtk : slowRel)) * maxAbs;

    // When slow decaying energy dominates fast direct-sound energy, attenuate echo tail
    const ratio = fastEnv / Math.max(slowEnv, 1e-5);
    let targetGain = 1.0;
    if (ratio < 0.72 && slowEnv > 0.002) {
      const tailAmount = Math.min(1, (0.72 - ratio) / 0.55);
      targetGain = 1.0 - tailAmount * (1.0 - maxAttenLin);
    }

    const gc = targetGain > gain ? gainAtk : gainRel;
    gain = gc * gain + (1 - gc) * targetGain;

    for (let c = 0; c < numChannels; c++) {
      channels[c][i] *= gain;
    }
  }

  if (onProgress) onProgress(100);
}

/**
 * Diffuse De-Reverb pass (tightens hollow/boxy room tails between syllables
 * without chopping off natural soft word endings).
 */
export async function applyDeReverbAsync(
  channels,
  sampleRate,
  strengthPct = 40,
  { onProgress = null, signal = null } = {}
) {
  const strength = Math.max(0, Math.min(100, Number(strengthPct))) / 100;
  if (strength <= 0 || channels.length === 0) return;

  const numChannels = channels.length;
  const numSamples = channels[0].length;
  const floorGain = Math.pow(10, -(strength * 18) / 20); // up to -18 dB reverb tail tightening

  // Track short syllable energy vs long room reverb cloud
  const directAtk = Math.exp(-1 / Math.max(1, sampleRate * 0.006));
  const directRel = Math.exp(-1 / Math.max(1, sampleRate * 0.055));
  const verbAtk = Math.exp(-1 / Math.max(1, sampleRate * 0.14));
  const verbRel = Math.exp(-1 / Math.max(1, sampleRate * 0.45));
  const holdSamples = Math.floor(sampleRate * 0.06); // protects word endings
  const gainAtk = Math.exp(-1 / Math.max(1, sampleRate * 0.006));
  const gainRel = Math.exp(-1 / Math.max(1, sampleRate * 0.12));

  let directEnv = 0;
  let verbEnv = 0;
  let gain = 1.0;
  let hold = 0;

  const yieldEvery = 180000;
  for (let i = 0; i < numSamples; i++) {
    if (i > 0 && i % yieldEvery === 0) {
      throwIfAborted(signal);
      if (onProgress) onProgress(Math.floor((i / numSamples) * 100));
      await new Promise((r) => setTimeout(r, 0));
    }

    let maxSq = 0;
    for (let c = 0; c < numChannels; c++) {
      const s = channels[c][i];
      const sq = s * s;
      if (sq > maxSq) maxSq = sq;
    }

    const dc = maxSq > directEnv ? directAtk : directRel;
    const vc = maxSq > verbEnv ? verbAtk : verbRel;
    directEnv = dc * directEnv + (1 - dc) * maxSq;
    verbEnv = vc * verbEnv + (1 - vc) * maxSq;

    const directRms = Math.sqrt(directEnv);
    const verbRms = Math.sqrt(verbEnv);

    let targetGain = 1.0;
    if (directRms >= verbRms * 0.92 && directRms > 0.006) {
      hold = holdSamples;
      targetGain = 1.0;
    } else if (hold > 0) {
      hold--;
      targetGain = 1.0;
    } else if (verbRms > 1e-4) {
      const reverbness = Math.max(0, Math.min(1, 1 - directRms / (verbRms * 0.92)));
      targetGain = 1.0 - reverbness * (1.0 - floorGain);
    }

    const gc = targetGain > gain ? gainAtk : gainRel;
    gain = gc * gain + (1 - gc) * targetGain;

    for (let c = 0; c < numChannels; c++) {
      channels[c][i] *= gain;
    }
  }

  if (onProgress) onProgress(100);
}

/**
 * Runs the complete non-blocking AI Noise + Echo + Reverb cleanup pipeline
 * with a gentle -1.0 dBTP soft limiter ceiling and zero EQ/compressor coloring.
 */
export async function runAiSpeechCleanupAsync(
  audioContext,
  audioBuffer,
  {
    noiseEnabled = true,
    noiseStrength = 88,
    bgVoiceEnabled = true,
    bgVoiceStrength = 65,
    echoEnabled = true,
    echoStrength = 40,
    reverbEnabled = true,
    reverbStrength = 40,
    onProgress = null,
    signal = null,
  } = {}
) {
  throwIfAborted(signal);

  const stages = [];
  if (noiseEnabled && noiseStrength > 0) stages.push({ name: "noise", weight: 0.45 });
  if (bgVoiceEnabled && bgVoiceStrength > 0) stages.push({ name: "bgvoice", weight: 0.25 });
  if (echoEnabled && echoStrength > 0) stages.push({ name: "echo", weight: 0.15 });
  if (reverbEnabled && reverbStrength > 0) stages.push({ name: "reverb", weight: 0.15 });

  const totalWeight = stages.reduce((acc, s) => acc + s.weight, 0) || 1;
  let weightDone = 0;

  const emitProgress = (stageWeight, localPct, stageLabel) => {
    if (!onProgress) return;
    const pct = Math.min(
      99,
      Math.floor(((weightDone + stageWeight * (localPct / 100)) / totalWeight) * 100)
    );
    onProgress({ percent: pct, stage: stageLabel });
  };

  let workingBuffer = audioBuffer;

  // Stage 1: AI Noise Removal (RNNoise WASM wet/dry blend)
  // Stay on natural "medium" VAD floor below 90% so silent pockets never drop to dead zero
  if (noiseEnabled && noiseStrength > 0) {
    const stageW = 0.45;
    const rnnoiseStrength =
      noiseStrength >= 92 ? "aggressive" : noiseStrength >= 45 ? "medium" : "light";
    const denoised = await denoiseAudioBufferWithRnnoiseAsync(
      workingBuffer,
      rnnoiseStrength,
      {
        batchFrames: 256,
        signal,
        onProgress: ({ percent }) => emitProgress(stageW, percent, "AI Noise"),
      }
    );

    const wet = Math.max(0, Math.min(1, noiseStrength / 100));
    if (wet < 0.99 && denoised.length === workingBuffer.length) {
      // Blend cleanly with original to match slider strength without artifacts
      const blended = audioContext.createBuffer(
        denoised.numberOfChannels,
        denoised.length,
        denoised.sampleRate
      );
      for (let c = 0; c < denoised.numberOfChannels; c++) {
        const dryData = workingBuffer.getChannelData(c);
        const wetData = denoised.getChannelData(c);
        const outData = blended.getChannelData(c);
        const dry = 1 - wet;
        for (let i = 0; i < denoised.length; i++) {
          outData[i] = dryData[i] * dry + wetData[i] * wet;
        }
      }
      workingBuffer = blended;
    } else {
      workingBuffer = denoised;
    }
    weightDone += stageW;
  }

  // Copy channels once for in-place Echo + Reverb + Limiter passes
  const numChannels = workingBuffer.numberOfChannels;
  const numSamples = workingBuffer.length;
  const sr = workingBuffer.sampleRate;
  const channels = Array.from({ length: numChannels }, (_, c) =>
    new Float32Array(workingBuffer.getChannelData(c))
  );

  // Stage 2: Background Voice / Chatter Suppression (Target Speaker Focus)
  if (bgVoiceEnabled && bgVoiceStrength > 0) {
    const stageW = 0.25;
    await applyBackgroundVoiceSuppressionAsync(channels, sr, bgVoiceStrength, {
      signal,
      onProgress: (p) => emitProgress(stageW, p, "Voice Isolation"),
    });
    weightDone += stageW;
  }

  // Stage 3: Echo Remover (De-Echo)
  if (echoEnabled && echoStrength > 0) {
    const stageW = 0.15;
    await applyDeEchoAsync(channels, sr, echoStrength, {
      signal,
      onProgress: (p) => emitProgress(stageW, p, "Echo"),
    });
    weightDone += stageW;
  }

  // Stage 4: Reverb Remover (De-Reverb)
  if (reverbEnabled && reverbStrength > 0) {
    const stageW = 0.15;
    await applyDeReverbAsync(channels, sr, reverbStrength, {
      signal,
      onProgress: (p) => emitProgress(stageW, p, "Reverb"),
    });
    weightDone += stageW;
  }

  // Stage 4: Soft True-Peak Limiter (-1.0 dBTP ceiling) — zero EQ/compression coloring
  const limiterCeiling = Math.pow(10, -1.0 / 20);
  const softKneeStart = limiterCeiling * 0.86;
  const kneeRange = limiterCeiling - softKneeStart;
  const yieldEvery = 250000;

  const outBuf = audioContext.createBuffer(numChannels, numSamples, sr);
  for (let c = 0; c < numChannels; c++) {
    const src = channels[c];
    const dst = outBuf.getChannelData(c);
    for (let i = 0; i < numSamples; i++) {
      if (i > 0 && i % yieldEvery === 0) {
        throwIfAborted(signal);
        await new Promise((r) => setTimeout(r, 0));
      }
      const x = src[i];
      const abs = Math.abs(x);
      if (abs > softKneeStart) {
        const sign = x < 0 ? -1 : 1;
        const over = (abs - softKneeStart) / kneeRange;
        dst[i] = sign * (softKneeStart + kneeRange * Math.tanh(over));
      } else {
        dst[i] = x;
      }
    }
  }

  if (onProgress) onProgress({ percent: 100, stage: "Done" });
  return outBuf;
}
