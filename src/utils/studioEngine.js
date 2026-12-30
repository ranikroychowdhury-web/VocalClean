import { buildEffectsRackChain, startRackRealtimeGate } from "./audioCleaner.js";

/**
 * Sample-accurate Web Audio API playback engine for the Audition-style
 * VocalClean Studio.
 *
 * Uses AudioBufferSourceNode so the playhead, timecode (00:00.000), loop
 * region, waveform edits, and toggleable/reorderable Effects Rack all work
 * cleanly together with zero browser <audio> buffering lag.
 */
export class StudioPlaybackEngine {
  constructor() {
    this.audioCtx = null;
    this.sourceNode = null;
    this.rackChain = null;
    this.stopGateLoop = null;
    this.buffer = null;
    this.rack = [];
    this.isPlaying = false;
    this.loopEnabled = false;
    this.selection = null; // { start, end } or null
    this.playheadSec = 0;
    this.startedAtCtxTime = 0;
    this.startedOffsetSec = 0;
    this.onEnded = null;
  }

  ensureContext() {
    if (!this.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error("Web Audio API is not supported in this browser.");
      }
      this.audioCtx = new AudioCtx();
    }
    return this.audioCtx;
  }

  async decodeBlob(blob) {
    const ctx = this.ensureContext();
    const arrayBuffer = await blob.arrayBuffer();
    return ctx.decodeAudioData(arrayBuffer.slice(0));
  }

  setBuffer(audioBuffer, { preservePlayhead = false } = {}) {
    const wasPlaying = this.isPlaying;
    const prevPos = preservePlayhead ? this.getPlayhead() : 0;
    this.stopSourceOnly();
    this.buffer = audioBuffer;

    if (audioBuffer) {
      this.playheadSec = Math.max(0, Math.min(prevPos, audioBuffer.duration));
    } else {
      this.playheadSec = 0;
    }

    if (wasPlaying && audioBuffer) {
      this.play(this.playheadSec);
    }
  }

  setRack(rack, { rebuild = false } = {}) {
    this.rack = rack;
    if (!this.isPlaying || !this.audioCtx || !this.sourceNode) return;

    if (rebuild) {
      // Rebuild live chain cleanly in the new module order without losing playhead
      const currentPos = this.getPlayhead();
      this.stopSourceOnly();
      this.play(currentPos);
    } else if (this.rackChain) {
      this.rackChain.applyParams(rack, false);
    }
  }

  setLoop(enabled) {
    this.loopEnabled = Boolean(enabled);
    if (this.sourceNode && this.buffer) {
      this.applyLoopBounds(this.sourceNode);
    }
  }

  setSelection(selection) {
    this.selection = selection;
    if (this.sourceNode && this.buffer) {
      this.applyLoopBounds(this.sourceNode);
    }
  }

  applyLoopBounds(node) {
    if (!this.buffer) return;
    if (!this.loopEnabled) {
      node.loop = false;
      return;
    }
    node.loop = true;
    if (
      this.selection &&
      this.selection.end - this.selection.start >= 0.05
    ) {
      node.loopStart = Math.max(0, this.selection.start);
      node.loopEnd = Math.min(this.buffer.duration, this.selection.end);
    } else {
      node.loopStart = 0;
      node.loopEnd = this.buffer.duration;
    }
  }

  getPlayhead() {
    if (!this.buffer) return 0;
    if (!this.isPlaying || !this.audioCtx) return this.playheadSec;

    const elapsed = Math.max(0, this.audioCtx.currentTime - this.startedAtCtxTime);
    let pos = this.startedOffsetSec + elapsed;

    if (this.loopEnabled) {
      const hasSel =
        this.selection && this.selection.end - this.selection.start >= 0.05;
      const lStart = hasSel ? this.selection.start : 0;
      const lEnd = hasSel ? this.selection.end : this.buffer.duration;
      const lLen = Math.max(0.01, lEnd - lStart);
      if (pos >= lEnd) {
        pos = lStart + ((pos - lStart) % lLen);
      }
    } else if (pos > this.buffer.duration) {
      pos = this.buffer.duration;
    }

    return Math.max(0, Math.min(this.buffer.duration, pos));
  }

  async play(startSec = null) {
    if (!this.buffer) return;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => {});
    }

    this.stopSourceOnly();

    let offset = startSec !== null ? startSec : this.playheadSec;
    if (offset >= this.buffer.duration - 0.01) {
      offset =
        this.selection && this.selection.end - this.selection.start >= 0.05
          ? this.selection.start
          : 0;
    }
    offset = Math.max(0, Math.min(this.buffer.duration - 0.005, offset));

    const source = ctx.createBufferSource();
    source.buffer = this.buffer;
    this.applyLoopBounds(source);

    const chain = buildEffectsRackChain(ctx, this.rack, {
      includeRealtimeGate: true,
    });
    source.connect(chain.input);
    chain.output.connect(ctx.destination);
    this.stopGateLoop = startRackRealtimeGate(ctx, chain);

    source.onended = () => {
      // Ignore manual stopSourceOnly disconnects
      if (this.sourceNode !== source) return;
      this.sourceNode = null;
      this.rackChain = null;
      this.isPlaying = false;
      this.playheadSec = 0;
      if (this.onEnded) this.onEnded();
    };

    this.sourceNode = source;
    this.rackChain = chain;
    this.startedAtCtxTime = ctx.currentTime;
    this.startedOffsetSec = offset;
    this.playheadSec = offset;
    this.isPlaying = true;

    source.start(0, offset);
  }

  pause() {
    if (!this.isPlaying) return;
    this.playheadSec = this.getPlayhead();
    this.stopSourceOnly();
  }

  stop() {
    this.stopSourceOnly();
    this.playheadSec =
      this.selection && this.selection.end - this.selection.start >= 0.05
        ? this.selection.start
        : 0;
  }

  seek(timeSec) {
    if (!this.buffer) return;
    const clamped = Math.max(0, Math.min(this.buffer.duration, timeSec));
    this.playheadSec = clamped;
    if (this.isPlaying) {
      this.play(clamped);
    }
  }

  stopSourceOnly() {
    if (this.sourceNode) {
      const old = this.sourceNode;
      this.sourceNode = null;
      old.onended = null;
      try {
        old.stop();
        old.disconnect();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    if (this.stopGateLoop) {
      this.stopGateLoop();
      this.stopGateLoop = null;
    }
    if (this.rackChain) {
      try {
        this.rackChain.output.disconnect();
      } catch {
        // Ignore
      }
      this.rackChain = null;
    }
    this.isPlaying = false;
  }

  destroy() {
    this.stopSourceOnly();
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }
}
