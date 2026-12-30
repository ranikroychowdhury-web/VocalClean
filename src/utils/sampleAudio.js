import { encodeAudioBufferToWav } from "./audioCleaner.js";

const SAMPLE_RATE = 44100;
const DURATION_SEC = 4.0;

function createOfflineContext(durationSec = DURATION_SEC, sampleRate = SAMPLE_RATE) {
  const OfflineCtx =
    window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtx) {
    throw new Error("OfflineAudioContext is not supported in this browser.");
  }
  return new OfflineCtx(1, Math.floor(sampleRate * durationSec), sampleRate);
}

/**
 * Deterministic white noise buffer so test clips are reproducible.
 */
function createNoiseBuffer(ctx, durationSec, seedStart = 1337) {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let seed = seedStart >>> 0;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    data[i] = (seed / 4294967296) * 2 - 1;
  }
  return buffer;
}

/**
 * Schedules a smooth speech-like harmonic tone burst on an OfflineAudioContext.
 */
function scheduleVoiceBurst(ctx, startSec, endSec, harmonics, peakGain) {
  const attack = Math.min(0.05, (endSec - startSec) * 0.2);
  const release = Math.min(0.07, (endSec - startSec) * 0.25);

  const envGain = ctx.createGain();
  envGain.gain.setValueAtTime(0.0001, startSec);
  envGain.gain.linearRampToValueAtTime(peakGain, startSec + attack);
  envGain.gain.setValueAtTime(peakGain, Math.max(startSec + attack, endSec - release));
  envGain.gain.exponentialRampToValueAtTime(0.0001, endSec);
  envGain.connect(ctx.destination);

  harmonics.forEach(({ freq, endFreq, weight, type = "sine" }) => {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startSec);
    if (endFreq && endFreq !== freq) {
      osc.frequency.linearRampToValueAtTime(endFreq, endSec);
    }

    const partialGain = ctx.createGain();
    partialGain.gain.value = weight;

    osc.connect(partialGain);
    partialGain.connect(envGain);
    osc.start(startSec);
    osc.stop(endSec + 0.02);
  });
}

function scheduleOsc(ctx, freq, gainValue, durationSec, type = "sine") {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const gain = ctx.createGain();
  gain.gain.value = gainValue;
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(0);
  osc.stop(durationSec);
}

/**
 * 1. Fan + Voice Test:
 *    Low 120 Hz hum + steady white noise + clear mid-range speech-like tone bursts (300 Hz - 2500 Hz).
 */
async function generateFanVoiceSample() {
  const ctx = createOfflineContext();

  // Low 120 Hz fan hum + slight 180 Hz overtone
  scheduleOsc(ctx, 120, 0.085, DURATION_SEC);
  scheduleOsc(ctx, 180, 0.032, DURATION_SEC);

  // Steady white noise (fan airflow)
  const noiseSrc = ctx.createBufferSource();
  noiseSrc.buffer = createNoiseBuffer(ctx, DURATION_SEC, 4242);
  const noiseGain = ctx.createGain();
  noiseGain.gain.value = 0.055;
  noiseSrc.connect(noiseGain);
  noiseGain.connect(ctx.destination);
  noiseSrc.start(0);

  // Clear mid-range speech-like tone bursts (300 Hz - 2500 Hz)
  const bursts = [
    { start: 0.65, end: 1.4, f0: 300, f1: 360 },
    { start: 1.95, end: 2.7, f0: 340, f1: 290 },
    { start: 3.15, end: 3.7, f0: 320, f1: 380 },
  ];

  bursts.forEach(({ start, end, f0, f1 }) => {
    scheduleVoiceBurst(
      ctx,
      start,
      end,
      [
        { freq: f0, endFreq: f1, weight: 0.42 },
        { freq: 650, endFreq: 720, weight: 0.28 },
        { freq: 1350, endFreq: 1500, weight: 0.18 },
        { freq: 2400, endFreq: 2500, weight: 0.12 },
      ],
      0.42
    );
  });

  const rendered = await ctx.startRendering();
  const wavBlob = encodeAudioBufferToWav(rendered);
  return new File([wavBlob], "fan-and-voice-test.wav", { type: "audio/wav" });
}

/**
 * 2. Static Hiss + Voice Test:
 *    Heavy high-frequency hiss + soft intermittent tone bursts.
 */
async function generateStaticHissVoiceSample() {
  const ctx = createOfflineContext();

  // Heavy high-frequency static hiss
  const noiseSrc = ctx.createBufferSource();
  noiseSrc.buffer = createNoiseBuffer(ctx, DURATION_SEC, 8888);
  const hissHp = ctx.createBiquadFilter();
  hissHp.type = "highpass";
  hissHp.frequency.value = 2600;
  hissHp.Q.value = 0.7;

  const hissGain = ctx.createGain();
  hissGain.gain.value = 0.14;
  noiseSrc.connect(hissHp);
  hissHp.connect(hissGain);
  hissGain.connect(ctx.destination);
  noiseSrc.start(0);

  // Light broadband floor so it sounds like real radio/mic static
  const floorSrc = ctx.createBufferSource();
  floorSrc.buffer = createNoiseBuffer(ctx, DURATION_SEC, 7777);
  const floorGain = ctx.createGain();
  floorGain.gain.value = 0.025;
  floorSrc.connect(floorGain);
  floorGain.connect(ctx.destination);
  floorSrc.start(0);

  // Soft intermittent vocal-band tone bursts
  const bursts = [
    { start: 0.65, end: 1.25, f0: 360, f1: 410 },
    { start: 1.85, end: 2.35, f0: 420, f1: 350 },
    { start: 2.95, end: 3.55, f0: 340, f1: 390 },
  ];

  bursts.forEach(({ start, end, f0, f1 }) => {
    scheduleVoiceBurst(
      ctx,
      start,
      end,
      [
        { freq: f0, endFreq: f1, weight: 0.45 },
        { freq: 880, endFreq: 960, weight: 0.3 },
        { freq: 1750, endFreq: 1900, weight: 0.15 },
        { freq: 2300, endFreq: 2200, weight: 0.1 },
      ],
      0.22
    );
  });

  const rendered = await ctx.startRendering();
  const wavBlob = encodeAudioBufferToWav(rendered);
  return new File([wavBlob], "static-hiss-and-voice-test.wav", {
    type: "audio/wav",
  });
}

/**
 * 3. Room Hum + Quiet Voice Test:
 *    50 Hz / 100 Hz electrical hum + low-volume vocal-band tones.
 */
async function generateRoomHumQuietVoiceSample() {
  const ctx = createOfflineContext();

  // 50 Hz / 100 Hz mains electrical hum + slight 150 Hz buzz
  scheduleOsc(ctx, 50, 0.16, DURATION_SEC);
  scheduleOsc(ctx, 100, 0.11, DURATION_SEC);
  scheduleOsc(ctx, 150, 0.025, DURATION_SEC);

  // Subtle room air tone
  const roomSrc = ctx.createBufferSource();
  roomSrc.buffer = createNoiseBuffer(ctx, DURATION_SEC, 5555);
  const roomLp = ctx.createBiquadFilter();
  roomLp.type = "lowpass";
  roomLp.frequency.value = 1800;
  const roomGain = ctx.createGain();
  roomGain.gain.value = 0.022;
  roomSrc.connect(roomLp);
  roomLp.connect(roomGain);
  roomGain.connect(ctx.destination);
  roomSrc.start(0);

  // Low-volume vocal-band tones
  const bursts = [
    { start: 0.7, end: 1.45, f0: 380, f1: 420 },
    { start: 2.05, end: 2.85, f0: 350, f1: 310 },
    { start: 3.25, end: 3.75, f0: 400, f1: 450 },
  ];

  bursts.forEach(({ start, end, f0, f1 }) => {
    scheduleVoiceBurst(
      ctx,
      start,
      end,
      [
        { freq: f0, endFreq: f1, weight: 0.44 },
        { freq: 920, endFreq: 1020, weight: 0.3 },
        { freq: 1850, endFreq: 2050, weight: 0.18 },
        { freq: 2450, endFreq: 2550, weight: 0.08 },
      ],
      0.16
    );
  });

  const rendered = await ctx.startRendering();
  const wavBlob = encodeAudioBufferToWav(rendered);
  return new File([wavBlob], "room-hum-quiet-voice-test.wav", {
    type: "audio/wav",
  });
}

export async function generateSampleAudioFile(sampleId) {
  switch (sampleId) {
    case "fan":
      return generateFanVoiceSample();
    case "hiss":
      return generateStaticHissVoiceSample();
    case "hum":
      return generateRoomHumQuietVoiceSample();
    default:
      throw new Error(`Unknown sample preset: ${sampleId}`);
  }
}
