/* eslint-disable no-restricted-globals */
/**
 * VocalClean Dedicated Web Worker (`noise-worker.js`)
 *
 * Runs steady-noise STFT spectral subtraction off the main UI thread using
 * Transferable Float32Array buffers so even 30–60+ minute audio files never
 * trigger Chrome's "Page Unresponsive" dialog.
 *
 * Upgrades:
 * - Pre-profiling / pre-subtraction 12 dB/oct Butterworth high-pass filter
 *   (default 85 Hz) to clear sub-rumble fan/AC motor drone cleanly.
 * - Multi-band SNR-adaptive hybrid Wiener + spectral subtraction tuned for
 *   steady fan hum (60–300 Hz) and broadband air hiss (2–8 kHz) while
 *   preserving voice warmth (200–500 Hz) and clarity (2.5–5 kHz).
 * - 5-bin binomial frequency smoothing + sample-rate-accurate asymmetric
 *   time smoothing (~15 ms attack, ~120 ms release) to eliminate musical noise
 *   and underwater/watery artifacts.
 * - Residual Floor Guard + subtle Room Tone / Naturalness blend (default 10%)
 *   so silent pockets never drop to unnatural dead digital zero.
 */

const EPS = 1e-10;
const FFT_SIZE = 1024;
const HOP_SIZE = 256;
const DEFAULT_PRE_HIGHPASS_HZ = 85;
const DEFAULT_ATTACK_MS = 15;
const DEFAULT_RELEASE_MS = 120;
const DEFAULT_ROOM_TONE_PCT = 10;
const DEFAULT_RESIDUAL_FLOOR_DB = -28;
const DEFAULT_HF_TEMPORAL_SMOOTH = 0.70; // 2–8 kHz musical-noise / buzz suppression (0.65–0.75)

const BIT_REV = (() => {
  const bits = Math.round(Math.log2(FFT_SIZE));
  const table = new Uint32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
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

const HANN = (() => {
  const win = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / FFT_SIZE));
  }
  return win;
})();

const COS_TABLE = new Float32Array(FFT_SIZE / 2);
const SIN_TABLE = new Float32Array(FFT_SIZE / 2);
for (let i = 0; i < FFT_SIZE / 2; i++) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE;
  COS_TABLE[i] = Math.cos(angle);
  SIN_TABLE[i] = Math.sin(angle);
}

function fftInPlace(real, imag, inverse) {
  const n = real.length;
  for (let i = 0; i < n; i++) {
    const j = BIT_REV[i];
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
        const wr = COS_TABLE[tw];
        const wi = inverse ? -SIN_TABLE[tw] : SIN_TABLE[tw];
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

/**
 * 2nd-order Butterworth high-pass filter (12 dB/oct, Q = 1/sqrt(2)).
 * Returns a fresh Float32Array so the caller can safely blend room tone.
 */
function applyHighpass12dB(input, cutoffHz, sampleRate) {
  if (!cutoffHz || cutoffHz <= 0 || input.length === 0) {
    return input;
  }
  const nyquist = sampleRate * 0.5;
  const fc = Math.max(10, Math.min(cutoffHz, nyquist * 0.85));
  const omega = (2 * Math.PI * fc) / sampleRate;
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);
  const alpha = sinW / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  const b0 = ((1 + cosW) * 0.5) / a0;
  const b1 = -(1 + cosW) / a0;
  const b2 = b0;
  const a1 = (-2 * cosW) / a0;
  const a2 = (1 - alpha) / a0;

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
        // Steady fan / AC motor hum band (60–300 Hz)
        mult = betaOverride !== null ? 1.08 : 1.22;
        floorK = baseFloor;
        if (freq >= 200) binProtect[k] = 1;
      } else if (freq <= 500) {
        // Voice warmth preservation (200–500 Hz)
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
        // Broadband hiss band (1.5–6 kHz) subtracted continuously even during speech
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

self.onmessage = (event) => {
  const data = event.data;
  if (!data || data.type !== "spectral") return;

  try {
    const {
      channels,
      noiseProfile,
      reductionPercent,
      reduceByDb,
      sampleRate = 48000,
      fanMode = false,
      preHighpassHz = DEFAULT_PRE_HIGHPASS_HZ,
      roomTonePercent = DEFAULT_ROOM_TONE_PCT,
      attackMs = DEFAULT_ATTACK_MS,
      releaseMs = DEFAULT_RELEASE_MS,
      residualFloorDb = DEFAULT_RESIDUAL_FLOOR_DB,
      hfTemporalSmooth = DEFAULT_HF_TEMPORAL_SMOOTH,
      alphaOverride = null,
      spectralFloorBeta = null,
      continuousActiveAlpha = false,
      vocalProtectEnabled = true,
      transientRelaxMs = 12,
    } = data;

    const numChannels = channels.length;
    if (numChannels === 0) {
      self.postMessage({ type: "done", channels: [] });
      return;
    }

    const numSamples = channels[0].length;
    const pct = Math.max(0, Math.min(100, Number(reductionPercent))) / 100;
    const maxAttenDb = Math.max(0, Math.min(30, Number(reduceByDb)));
    const hpHz = Math.max(0, Math.min(250, Number(preHighpassHz) || 0));
    const roomToneBlend = Math.max(0, Math.min(0.35, Number(roomTonePercent) / 100));
    const safeAttackMs = Math.max(2, Math.min(80, Number(attackMs) || DEFAULT_ATTACK_MS));
    const safeReleaseMs = Math.max(15, Math.min(400, Number(releaseMs) || DEFAULT_RELEASE_MS));

    if (!noiseProfile || numSamples < FFT_SIZE || pct <= 0 || maxAttenDb <= 0) {
      const transfers = channels.map((ch) => ch.buffer);
      self.postMessage({ type: "done", channels }, transfers);
      return;
    }

    const numBins = FFT_SIZE / 2 + 1;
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

    const hopSec = HOP_SIZE / Math.max(8000, sampleRate);
    const atkCoeff = Math.exp(-hopSec / (safeAttackMs / 1000));
    const relCoeff = Math.exp(-hopSec / (safeReleaseMs / 1000));
    const atkMix = 1 - atkCoeff;
    const relMix = 1 - relCoeff;
    // Dedicated 2–8 kHz smoothing (0.65–0.75) kills rapid flickering / "zzzzz" buzz
    const hfSmooth = Math.max(0.55, Math.min(0.85, Number(hfTemporalSmooth) || DEFAULT_HF_TEMPORAL_SMOOTH));
    const hfSmoothClose = Math.max(hfSmooth, 0.72);
    const hfMix = 1 - hfSmooth;
    const hfMixClose = 1 - hfSmoothClose;

    const framesPerChannel = Math.ceil((numSamples - FFT_SIZE) / HOP_SIZE) + 1;
    const totalFrames = Math.max(1, framesPerChannel * numChannels);
    const reportEvery = Math.max(256, Math.min(2000, Math.floor(totalFrames / 80)));

    let completedFrames = 0;
    let lastPercent = -1;

    const outputs = [];
    const real = new Float32Array(FFT_SIZE);
    const imag = new Float32Array(FFT_SIZE);
    const magBuf = new Float32Array(numBins);
    const rawGain = new Float32Array(numBins);
    const smoothGain = new Float32Array(numBins);

    const hzPerBin = (sampleRate * 0.5) / (numBins - 1);
    const harmStartBin = Math.max(2, Math.floor(120 / hzPerBin));
    const harmEndBin = Math.min(numBins - 3, Math.ceil(4500 / hzPerBin));
    const hfBurstStartBin = Math.max(harmStartBin, Math.floor(1500 / hzPerBin));
    const hfBurstEndBin = Math.min(numBins - 1, Math.ceil(8000 / hzPerBin));
    const transientHoldFrames = Math.max(2, Math.round((Math.max(8, Math.min(20, Number(transientRelaxMs) || 12)) / 1000) / hopSec));

    for (let c = 0; c < numChannels; c++) {
      // Pre-filter sub-rumble (12 dB/oct) before STFT subtraction & room-tone blend
      const src = hpHz > 0 ? applyHighpass12dB(channels[c], hpHz, sampleRate) : channels[c];
      const out = new Float32Array(numSamples);
      const winSum = new Float32Array(numSamples);
      const prevGain = new Float32Array(numBins).fill(1);
      let prevBroadEnergy = 0;
      let prevHfEnergy = 0;
      let transientCounter = 0;

      for (let f = 0; f < framesPerChannel; f++) {
        const offset = f * HOP_SIZE;
        for (let i = 0; i < FFT_SIZE; i++) {
          const idx = offset + i;
          real[i] = idx < numSamples ? src[idx] * HANN[i] : 0;
          imag[i] = 0;
        }

        fftInPlace(real, imag, false);

        // Compute bin magnitudes & detect transient/consonant energy bursts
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
          if (broadBurst || hfBurst) {
            transientCounter = transientHoldFrames;
          }
        }
        prevBroadEnergy = prevBroadEnergy * 0.35 + broadEnergy * 0.65;
        prevHfEnergy = prevHfEnergy * 0.35 + hfEnergy * 0.65;
        const inTransient = transientCounter > 0;
        if (transientCounter > 0) transientCounter--;

        for (let k = 0; k < numBins; k++) {
          const m = magBuf[k];
          const noiseK = noiseProfile[k];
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

          // Transient / consonant protector: relax NR for ~10–15 ms on plosives/consonant bursts
          if (inTransient) {
            alphaK *= 0.52;
          }

          const magSub = Math.max(0, 1 - (alphaK * noiseK) / m);
          const snrSq = snr * snr;
          const wiener = noiseK > EPS ? Math.max(0, (snrSq - alphaK * 0.8) / snrSq) : 1;
          let g = Math.max(floorK, Math.min(1, fanMode ? Math.sqrt(magSub * wiener) : magSub));

          // Harmonic / formant protection mask (120 Hz – 4.5 kHz):
          // Keep core vocal pitch & harmonic peaks rich while steady flat fan/hiss stays suppressed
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

          // Lift transient floor gently so sharp consonants never dull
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
            const mirror = FFT_SIZE - k;
            real[mirror] *= g;
            imag[mirror] *= g;
          }
        }

        fftInPlace(real, imag, true);

        for (let i = 0; i < FFT_SIZE; i++) {
          const idx = offset + i;
          if (idx < numSamples) {
            const w = HANN[i];
            out[idx] += real[i] * w;
            winSum[idx] += w * w;
          }
        }

        completedFrames++;
        if (completedFrames % reportEvery === 0) {
          const percent = Math.min(99, Math.floor((completedFrames / totalFrames) * 100));
          if (percent !== lastPercent) {
            lastPercent = percent;
            self.postMessage({
              type: "progress",
              percent,
              completedFrames,
              totalFrames,
            });
          }
        }
      }

      // Normalize COLA window sum + subtle Room Tone / Naturalness blend
      const cleanMix = 1 - roomToneBlend;
      for (let i = 0; i < numSamples; i++) {
        const cleaned = winSum[i] > 1e-4 ? out[i] / winSum[i] : src[i];
        out[i] = roomToneBlend > 0 ? cleaned * cleanMix + src[i] * roomToneBlend : cleaned;
      }

      outputs.push(out);
    }

    self.postMessage({
      type: "progress",
      percent: 100,
      completedFrames: totalFrames,
      totalFrames,
    });

    const transferList = outputs.map((buf) => buf.buffer);
    self.postMessage({ type: "done", channels: outputs }, transferList);
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err && err.message ? err.message : "Worker processing error",
    });
  }
};
