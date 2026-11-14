/**
 * Hold Audio Service for WebRTC Calls.
 *
 * When a call is placed on hold:
 * 1. Replaces the WebRTC RTP audio sender track with a synthesized MediaStream track.
 * 2. Plays a polite opening chime followed by the spoken voice announcement:
 *    "Please hold. Your call has been placed on hold. Please stay on the line, and someone will be with you shortly."
 * 3. Plays gentle ambient hold chimes between loops so the caller knows the line is alive.
 * 4. Repeats the announcement every ~18 seconds until the agent unholds.
 * 5. When unheld, immediately terminates the hold audio loop and restores the agent's
 *    original microphone track to the WebRTC sender without dropping the call.
 */

// Cached decoded AudioBuffer so we only fetch/decode the announcement WAV once.
let cachedAnnouncementBuffer = null;

export function getCallAudioSender(call) {
  if (!call) return null;
  try {
    const pc = call._mediaHandler?.version?.pc || call.peerConnection;
    if (pc && typeof pc.getSenders === "function") {
      const senders = pc.getSenders();
      const audioSender = senders.find(s => s && s.track && s.track.kind === "audio");
      if (audioSender) return audioSender;
      if (senders.length > 0 && senders[0]) return senders[0];
    }
    if (call._mediaHandler?._sender) {
      return call._mediaHandler._sender;
    }
  } catch (e) {
    console.warn("Could not retrieve WebRTC audio sender:", e);
  }
  return null;
}

/**
 * Loads and caches the hold announcement WAV buffer using the provided AudioContext.
 */
async function loadAnnouncementBuffer(ctx) {
  if (cachedAnnouncementBuffer) {
    return cachedAnnouncementBuffer;
  }
  try {
    const res = await fetch("/audio/hold_announcement.wav");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arrayBuffer = await res.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    cachedAnnouncementBuffer = decoded;
    return decoded;
  } catch (err) {
    console.warn("Hold announcement WAV load notice (fallback will be used):", err);
    return null;
  }
}

/**
 * Plays a pleasant musical chime chord.
 */
function playChime(ctx, destination, freqs, duration = 0.5, startTime = 0, peakGain = 0.12) {
  freqs.forEach(freq => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, ctx.currentTime + startTime);

    gain.gain.setValueAtTime(0.0001, ctx.currentTime + startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, ctx.currentTime + startTime + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + startTime + duration);

    osc.connect(gain);
    gain.connect(destination);

    osc.start(ctx.currentTime + startTime);
    osc.stop(ctx.currentTime + startTime + duration);
  });
}

/**
 * Plays a gentle, calming hold melody note sequence between announcements.
 */
function scheduleInterludeMelody(ctx, destination, activeSources) {
  // Soothing pentatonic melody notes: E4 (329.63), G4 (392.0), A4 (440.0), B4 (493.88), D5 (587.33), E5 (659.25)
  const pattern = [
    { freq: 523.25, time: 10.0, dur: 0.8 }, // C5
    { freq: 659.25, time: 11.2, dur: 0.8 }, // E5
    { freq: 783.99, time: 12.5, dur: 1.0 }, // G5
    { freq: 587.33, time: 14.0, dur: 0.8 }, // D5
    { freq: 523.25, time: 15.2, dur: 1.2 }, // C5
  ];

  pattern.forEach(({ freq, time, dur }) => {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, ctx.currentTime + time);

      gain.gain.setValueAtTime(0.0001, ctx.currentTime + time);
      gain.gain.exponentialRampToValueAtTime(0.05, ctx.currentTime + time + 0.06);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + time + dur);

      osc.connect(gain);
      gain.connect(destination);

      osc.start(ctx.currentTime + time);
      osc.stop(ctx.currentTime + time + dur);
      activeSources.push(osc);
    } catch (e) {
      console.debug("holdAudio tone generation error:", e);
    }
  });
}

export class HoldAudioManager {
  constructor() {
    this.ctx = null;
    this.destination = null;
    this.masterGain = null;
    this.sender = null;
    this.originalTrack = null;
    this.loopInterval = null;
    this.activeSources = [];
    this.isHolding = false;
  }

  /**
   * Starts playing the hold announcement to the other end of the call.
   * @param {object} call - The active Twilio Call object.
   * @param {boolean} currentMuted - Whether the agent mic is currently muted.
   */
  async startHold(call, currentMuted = false) {
    if (this.isHolding) return;
    this.isHolding = true;

    try {
      // 1. Locate WebRTC audio sender
      this.sender = getCallAudioSender(call);
      if (this.sender && this.sender.track) {
        this.originalTrack = this.sender.track;
        // Temporarily mute mic track so agent is not heard while on hold
        this.originalTrack.enabled = false;
      }

      // 2. Initialize AudioContext for generating hold stream
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) {
        console.warn("Web Audio API not supported on this browser.");
        return;
      }
      this.ctx = new AC();
      if (this.ctx.state === "suspended") {
        await this.ctx.resume();
      }

      // 3. Create MediaStream destination
      this.destination = this.ctx.createMediaStreamDestination();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(0.85, this.ctx.currentTime);
      this.masterGain.connect(this.destination);

      // 4. Swap WebRTC sender's track with hold audio track
      const holdTrack = this.destination.stream?.getAudioTracks()?.[0];
      if (this.sender && holdTrack) {
        await this.sender.replaceTrack(holdTrack);
      } else if (call && typeof call.mute === "function") {
        call.mute(true);
      }

      // 5. Pre-load announcement audio buffer
      const buffer = await loadAnnouncementBuffer(this.ctx);

      // 6. Play loop routine
      const playCycle = () => {
        if (!this.isHolding || !this.ctx || this.ctx.state === "closed") return;

        // Clear previous active sources
        this.stopActiveSources();

        // A. Polite greeting chime (C5 + E5 + G5)
        playChime(this.ctx, this.masterGain, [523.25, 659.25, 783.99], 0.45, 0.0, 0.12);

        // B. Spoken Voice Announcement
        if (buffer) {
          try {
            const bufferSource = this.ctx.createBufferSource();
            bufferSource.buffer = buffer;
            bufferSource.connect(this.masterGain);
            bufferSource.start(this.ctx.currentTime + 0.5);
            this.activeSources.push(bufferSource);
          } catch (e) {
            console.warn("Error starting hold announcement playback:", e);
          }
        } else {
          // Fallback: Pleasant repeating hold chimes if WAV is unavailable
          playChime(this.ctx, this.masterGain, [440, 554.37, 659.25], 0.8, 0.6, 0.14);
          playChime(this.ctx, this.masterGain, [523.25, 659.25, 783.99], 0.8, 2.0, 0.14);
        }

        // C. Ambient Melody between announcements (seconds 10 to 16)
        scheduleInterludeMelody(this.ctx, this.masterGain, this.activeSources);
      };

      // Play first cycle immediately
      playCycle();

      // Repeat announcement every 18 seconds
      this.loopInterval = setInterval(playCycle, 18000);

    } catch (err) {
      console.error("Failed to start hold announcement on other end:", err);
      // Fallback: ensure mic is at least muted
      if (call && typeof call.mute === "function") {
        try { call.mute(true); } catch (e) { console.debug("holdAudio call.mute error:", e); }
      }
    }
  }

  stopActiveSources() {
    this.activeSources.forEach(source => {
      try {
        source.stop();
        source.disconnect();
      } catch (e) {
        console.debug("holdAudio stopActiveSources error:", e);
      }
    });
    this.activeSources = [];
  }

  /**
   * Resumes call, terminates hold audio and announcement, and restores mic to caller.
   * @param {object} call - Active Twilio Call object.
   * @param {boolean} currentMuted - Whether mic should be muted after resuming.
   */
  async stopHold(call, currentMuted = false) {
    if (!this.isHolding) return;
    this.isHolding = false;

    // 1. Clear interval and sources
    if (this.loopInterval) {
      clearInterval(this.loopInterval);
      this.loopInterval = null;
    }
    this.stopActiveSources();

    // 2. Restore original microphone track to WebRTC sender
    try {
      const sender = this.sender || getCallAudioSender(call);
      if (sender && this.originalTrack) {
        await sender.replaceTrack(this.originalTrack);
        this.originalTrack.enabled = !currentMuted;
      } else if (call && typeof call.mute === "function") {
        call.mute(currentMuted);
      }
    } catch (e) {
      console.warn("Could not restore original mic track on unhold:", e);
      if (call && typeof call.mute === "function") {
        call.mute(currentMuted);
      }
    }

    // 3. Close Hold AudioContext
    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch (e) {
        console.debug("holdAudio ctx.close error:", e);
      }
      this.ctx = null;
      this.destination = null;
      this.masterGain = null;
    }

    this.sender = null;
    this.originalTrack = null;
  }

  /**
   * Clean up all state on call hangup or unmount.
   */
  cleanup() {
    if (this.loopInterval) {
      clearInterval(this.loopInterval);
      this.loopInterval = null;
    }
    this.stopActiveSources();
    if (this.ctx) {
      try { this.ctx.close(); } catch (e) { console.debug("holdAudio cleanup ctx.close error:", e); }
      this.ctx = null;
      this.destination = null;
      this.masterGain = null;
    }
    this.sender = null;
    this.originalTrack = null;
    this.isHolding = false;
  }
}
