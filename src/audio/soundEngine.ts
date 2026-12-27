import { clamp } from '../sim/detMath';

/**
 * Pure Web Audio Procedural Synthesizer for BLUEPLATE:
 * - Speed-modulated wind rush (0-350 km/h)
 * - Ground ski-hover harmonic hum
 * - Jetpack turbine roar + Legions-style Downjet deep bass thrust
 * - Iconic Spinfusor "thwomp-whirrr", Chaingun pulse, Mortar thoom, Nitron crack
 * - Crisp hitmarker tick, triumphant BLUE PLATE SPECIAL harmonic chord, and VGS radio chirp
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private skiGain: GainNode | null = null;
  private skiOsc: OscillatorNode | null = null;
  private jetGain: GainNode | null = null;
  private jetFilter: BiquadFilterNode | null = null;
  private downjetGain: GainNode | null = null;
  private downjetOsc: OscillatorNode | null = null;

  private muted = false;
  private voiceEnabled = true;

  unlock(): void {
    if (typeof window === 'undefined') return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.42;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Shared looping white noise buffer for wind, jetpack, explosions
      const noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const ch = noiseBuf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) {
        ch[i] = Math.random() * 2 - 1;
      }

      // 1. Speed Wind Rush
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = noiseBuf;
      windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 320;
      windFilter.Q.value = 1.4;
      const windGain = ctx.createGain();
      windGain.gain.value = 0;
      windSrc.connect(windFilter).connect(windGain).connect(master);
      windSrc.start();
      this.windFilter = windFilter;
      this.windGain = windGain;

      // 2. Ski Hover-Glide Hum
      const skiOsc = ctx.createOscillator();
      skiOsc.type = 'triangle';
      skiOsc.frequency.value = 110;
      const skiFilter = ctx.createBiquadFilter();
      skiFilter.type = 'lowpass';
      skiFilter.frequency.value = 480;
      const skiGain = ctx.createGain();
      skiGain.gain.value = 0;
      skiOsc.connect(skiFilter).connect(skiGain).connect(master);
      skiOsc.start();
      this.skiOsc = skiOsc;
      this.skiGain = skiGain;

      // 3. Jetpack Turbine Roar
      const jetSrc = ctx.createBufferSource();
      jetSrc.buffer = noiseBuf;
      jetSrc.loop = true;
      const jetFilter = ctx.createBiquadFilter();
      jetFilter.type = 'bandpass';
      jetFilter.frequency.value = 540;
      jetFilter.Q.value = 0.85;
      const jetGain = ctx.createGain();
      jetGain.gain.value = 0;
      jetSrc.connect(jetFilter).connect(jetGain).connect(master);
      jetSrc.start();
      this.jetFilter = jetFilter;
      this.jetGain = jetGain;

      // 4. Downjet Sub-Bass Thruster (Legions signature rumble!)
      const djOsc = ctx.createOscillator();
      djOsc.type = 'sawtooth';
      djOsc.frequency.value = 62;
      const djFilter = ctx.createBiquadFilter();
      djFilter.type = 'lowpass';
      djFilter.frequency.value = 190;
      const djGain = ctx.createGain();
      djGain.gain.value = 0;
      djOsc.connect(djFilter).connect(djGain).connect(master);
      djOsc.start();
      this.downjetOsc = djOsc;
      this.downjetGain = djGain;
    } catch {
      this.ctx = null;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.03);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setVoiceEnabled(enabled: boolean): void {
    this.voiceEnabled = enabled;
  }

  updateContinuous(params: {
    speedKmh: number;
    grounded: boolean;
    skiing: boolean;
    jetting: boolean;
    downjetting: boolean;
    alive: boolean;
  }): void {
    if (
      !this.ctx ||
      !this.windGain ||
      !this.windFilter ||
      !this.skiGain ||
      !this.skiOsc ||
      !this.jetGain ||
      !this.jetFilter ||
      !this.downjetGain ||
      !this.downjetOsc
    ) {
      return;
    }
    const t = this.ctx.currentTime;
    if (!params.alive) {
      this.windGain.gain.setTargetAtTime(0, t, 0.08);
      this.skiGain.gain.setTargetAtTime(0, t, 0.05);
      this.jetGain.gain.setTargetAtTime(0, t, 0.05);
      this.downjetGain.gain.setTargetAtTime(0, t, 0.05);
      return;
    }

    const speedNorm = clamp((params.speedKmh - 40) / 260, 0, 1);
    this.windGain.gain.setTargetAtTime(speedNorm * 0.24, t, 0.08);
    this.windFilter.frequency.setTargetAtTime(240 + speedNorm * 1200, t, 0.08);

    const skiVol =
      params.grounded && params.skiing && params.speedKmh > 18 ? 0.05 + speedNorm * 0.14 : 0;
    this.skiGain.gain.setTargetAtTime(skiVol, t, 0.05);
    this.skiOsc.frequency.setTargetAtTime(95 + speedNorm * 195, t, 0.05);

    this.jetGain.gain.setTargetAtTime(params.jetting ? 0.28 : 0, t, 0.04);
    this.jetFilter.frequency.setTargetAtTime(params.jetting ? 560 + speedNorm * 320 : 380, t, 0.05);

    this.downjetGain.gain.setTargetAtTime(params.downjetting ? 0.24 : 0, t, 0.035);
    this.downjetOsc.frequency.setTargetAtTime(58 + speedNorm * 34, t, 0.05);
  }

  playWeaponFire(weaponId: string, volume = 1.0): void {
    if (!this.ctx || !this.masterGain || this.muted || volume <= 0.02) return;
    const t = this.ctx.currentTime;
    const v = clamp(volume, 0, 1);

    if (weaponId.includes('spinfusor')) {
      // Iconic Spinfusor THWOMP + spinning disc WHIRRR!
      const thump = this.ctx.createOscillator();
      const thumpGain = this.ctx.createGain();
      thump.type = 'sine';
      thump.frequency.setValueAtTime(195, t);
      thump.frequency.exponentialRampToValueAtTime(52, t + 0.16);
      thumpGain.gain.setValueAtTime(0.45 * v, t);
      thumpGain.gain.exponentialRampToValueAtTime(0.001, t + 0.19);
      thump.connect(thumpGain).connect(this.masterGain);
      thump.start(t);
      thump.stop(t + 0.2);

      const whir = this.ctx.createOscillator();
      const whirGain = this.ctx.createGain();
      whir.type = 'sawtooth';
      whir.frequency.setValueAtTime(620, t);
      whir.frequency.exponentialRampToValueAtTime(1320, t + 0.11);
      whir.frequency.exponentialRampToValueAtTime(420, t + 0.28);
      whirGain.gain.setValueAtTime(0.14 * v, t);
      whirGain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      whir.connect(whirGain).connect(this.masterGain);
      whir.start(t);
      whir.stop(t + 0.31);
    } else if (weaponId === 'chaingun') {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(340, t);
      osc.frequency.exponentialRampToValueAtTime(110, t + 0.055);
      gain.gain.setValueAtTime(0.16 * v, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      osc.connect(gain).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.065);
    } else if (weaponId === 'fusion_mortar') {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(135, t);
      osc.frequency.exponentialRampToValueAtTime(38, t + 0.32);
      gain.gain.setValueAtTime(0.55 * v, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      osc.connect(gain).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.36);
    } else {
      // Bolt / Sniper / Nitron throw
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(weaponId === 'bxt_sniper' ? 980 : 420, t);
      osc.frequency.exponentialRampToValueAtTime(150, t + 0.14);
      gain.gain.setValueAtTime(0.26 * v, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(gain).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.17);
    }
  }

  playExplosion(volume = 1.0, radius = 10): void {
    if (!this.ctx || !this.masterGain || this.muted || volume <= 0.03) return;
    const t = this.ctx.currentTime;
    const v = clamp(volume, 0, 1);
    const dur = radius > 14 ? 0.55 : 0.34;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(radius > 14 ? 95 : 130, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + dur);
    gain.gain.setValueAtTime(0.42 * v, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  playHitmarker(isDirect: boolean, damage = 200): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const heavy = clamp(damage / 750, 0.15, 1.0);

    // Classic Tribes: Ascend crisp metallic tick + damage-weighted body punch!
    const hi = this.ctx.createOscillator();
    const hiGain = this.ctx.createGain();
    hi.type = isDirect ? 'triangle' : 'sine';
    const baseFreq = isDirect ? 1680 : 1220 - heavy * 260;
    hi.frequency.setValueAtTime(baseFreq, t);
    hi.frequency.exponentialRampToValueAtTime(isDirect ? 2420 : baseFreq * 0.72, t + 0.065);
    hiGain.gain.setValueAtTime((isDirect ? 0.34 : 0.22) * (0.7 + heavy * 0.3), t);
    hiGain.gain.exponentialRampToValueAtTime(0.001, t + 0.085);
    hi.connect(hiGain).connect(this.masterGain);
    hi.start(t);
    hi.stop(t + 0.09);

    if (isDirect || damage >= 250) {
      const body = this.ctx.createOscillator();
      const bodyGain = this.ctx.createGain();
      body.type = 'sine';
      body.frequency.setValueAtTime(isDirect ? 420 : 280, t);
      body.frequency.exponentialRampToValueAtTime(140, t + 0.09);
      bodyGain.gain.setValueAtTime(isDirect ? 0.28 : 0.16, t);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      body.connect(bodyGain).connect(this.masterGain);
      body.start(t);
      body.stop(t + 0.11);
    }
  }

  playKillConfirm(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    // Punchy Tribes: Ascend kill confirmation double-bell (K-CHING!)
    const notes = [659.25, 1318.51];
    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const st = t + i * 0.055;
      osc.frequency.setValueAtTime(notes[i], st);
      gain.gain.setValueAtTime(0.32, st);
      gain.gain.exponentialRampToValueAtTime(0.001, st + 0.24);
      osc.connect(gain).connect(this.masterGain);
      osc.start(st);
      osc.stop(st + 0.26);
    }
  }

  playDamageTaken(damage = 150): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const scale = clamp(damage / 500, 0.35, 1.0);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.12);
    gain.gain.setValueAtTime(0.26 * scale, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.15);
  }

  playBluePlateChime(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    // Iconic crystalline 3-note rising triad ("KA-CHING!" midair blue plate satisfaction!)
    const notes = [880, 1108.73, 1318.51, 1760];
    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const start = t + i * 0.045;
      osc.frequency.setValueAtTime(notes[i], start);
      gain.gain.setValueAtTime(0.24, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.38);
      osc.connect(gain).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.4);
    }
  }

  playFlagEvent(kind: 'grab' | 'cap' | 'return'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const seq =
      kind === 'cap'
        ? [523.25, 659.25, 783.99, 1046.5]
        : kind === 'grab'
          ? [440, 587.33, 880]
          : [587.33, 440];
    for (let i = 0; i < seq.length; i++) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      const start = t + i * 0.07;
      osc.frequency.setValueAtTime(seq[i], start);
      gain.gain.setValueAtTime(0.22, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
      osc.connect(gain).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.27);
    }
  }

  playThrustDash(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(520, t + 0.16);
    gain.gain.setValueAtTime(0.26, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.21);
  }

  playVgsCallout(text: string, pitch = 1.0): void {
    // Crisp futuristic radio chirp first
    if (this.ctx && this.masterGain && !this.muted) {
      const t = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1240, t);
      osc.frequency.setValueAtTime(1620, t + 0.035);
      gain.gain.setValueAtTime(0.12, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      osc.connect(gain).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.1);
    }
    if (
      !this.voiceEnabled ||
      this.muted ||
      typeof window === 'undefined' ||
      !('speechSynthesis' in window)
    ) {
      return;
    }
    try {
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.18;
      utter.pitch = clamp(pitch, 0.7, 1.4);
      utter.volume = 0.65;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore unavailable speech synth in headless environments
    }
  }
}
