import { clamp, dist3, horizontalBasis, type Vec3 } from '../sim/detMath';
import type { PlayerState, ProjectileState } from '../sim/types';

/**
 * Pure Web Audio Spatial 3D Procedural Synthesizer for BLUEPLATE:
 * - 3D Web Audio listener + equalpower inverse-distance PannerNode spatialization
 * - Speed-modulated wind rush (0-350 km/h), ski-hover hum & bandpass grit snow-carve
 * - Jetpack turbine roar, Legions-style Downjet sub-bass & flag-chase tension pad
 * - Layered weapon acoustics (Spinfusor rail-snap + thwomp + dual whir, Chaingun click, Mortar thoom/clunk, Bolt snap, Rail crack)
 * - Bandpass + valley-boom explosions, touchdown boot thump + gravel crunch, Doppler disc fly-by WHOOOSH
 * - Crisp hitmarker tick, kill double-bell, BLUE PLATE SPECIAL triad, and VGS radio chirp
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private skiGain: GainNode | null = null;
  private skiOsc: OscillatorNode | null = null;
  private skiGritGain: GainNode | null = null;
  private skiGritFilter: BiquadFilterNode | null = null;
  private jetGain: GainNode | null = null;
  private jetFilter: BiquadFilterNode | null = null;
  private downjetGain: GainNode | null = null;
  private downjetOsc: OscillatorNode | null = null;
  private chaseGain: GainNode | null = null;
  private chaseOsc: OscillatorNode | null = null;
  private passingProjIds = new Set<number>();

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

      // Shared looping white noise buffer for wind, grit, jetpack, weapons, explosions & fly-bys
      const noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const ch = noiseBuf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) {
        ch[i] = Math.random() * 2 - 1;
      }
      this.noiseBuf = noiseBuf;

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

      // 2b. Continuous Ski Snow/Gravel Grit Noise
      const gritSrc = ctx.createBufferSource();
      gritSrc.buffer = noiseBuf;
      gritSrc.loop = true;
      const gritFilter = ctx.createBiquadFilter();
      gritFilter.type = 'bandpass';
      gritFilter.frequency.value = 1100;
      gritFilter.Q.value = 1.6;
      const gritGain = ctx.createGain();
      gritGain.gain.value = 0;
      gritSrc.connect(gritFilter).connect(gritGain).connect(master);
      gritSrc.start();
      this.skiGritFilter = gritFilter;
      this.skiGritGain = gritGain;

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

      // 5. Subtle Flag-Chase Tension Drone
      const chaseOsc = ctx.createOscillator();
      chaseOsc.type = 'sawtooth';
      chaseOsc.frequency.value = 82.41; // E2
      const chaseFilter = ctx.createBiquadFilter();
      chaseFilter.type = 'lowpass';
      chaseFilter.frequency.value = 210;
      const chaseGain = ctx.createGain();
      chaseGain.gain.value = 0;
      chaseOsc.connect(chaseFilter).connect(chaseGain).connect(master);
      chaseOsc.start();
      this.chaseOsc = chaseOsc;
      this.chaseGain = chaseGain;
    } catch {
      this.ctx = null;
    }
  }

  private connectSpatial(source: AudioNode, worldPos?: Vec3): void {
    if (!this.ctx || !this.masterGain) return;
    if (worldPos && typeof this.ctx.createPanner === 'function') {
      const panner = this.ctx.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = 16;
      panner.maxDistance = 260;
      panner.rolloffFactor = 1.15;
      if ('positionX' in panner) {
        panner.positionX.value = worldPos.x;
        panner.positionY.value = worldPos.y;
        panner.positionZ.value = worldPos.z;
      } else {
        (
          panner as PannerNode & { setPosition: (x: number, y: number, z: number) => void }
        ).setPosition(worldPos.x, worldPos.y, worldPos.z);
      }
      source.connect(panner).connect(this.masterGain);
    } else {
      source.connect(this.masterGain);
    }
  }

  updateListener(pos: Vec3, fwd: Vec3, up: Vec3): void {
    if (!this.ctx) return;
    const l = this.ctx.listener;
    if ('positionX' in l) {
      const t = this.ctx.currentTime;
      l.positionX.setValueAtTime(pos.x, t);
      l.positionY.setValueAtTime(pos.y, t);
      l.positionZ.setValueAtTime(pos.z, t);
      l.forwardX.setValueAtTime(fwd.x, t);
      l.forwardY.setValueAtTime(fwd.y, t);
      l.forwardZ.setValueAtTime(fwd.z, t);
      l.upX.setValueAtTime(up.x, t);
      l.upY.setValueAtTime(up.y, t);
      l.upZ.setValueAtTime(up.z, t);
    } else {
      const leg = l as AudioListener & {
        setPosition: (x: number, y: number, z: number) => void;
        setOrientation: (
          fx: number,
          fy: number,
          fz: number,
          ux: number,
          uy: number,
          uz: number,
        ) => void;
      };
      leg.setPosition(pos.x, pos.y, pos.z);
      leg.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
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
    flagActive?: boolean;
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
      this.skiGritGain?.gain.setTargetAtTime(0, t, 0.05);
      this.jetGain.gain.setTargetAtTime(0, t, 0.05);
      this.downjetGain.gain.setTargetAtTime(0, t, 0.05);
      this.chaseGain?.gain.setTargetAtTime(0, t, 0.14);
      return;
    }

    const speedNorm = clamp((params.speedKmh - 40) / 260, 0, 1);
    this.windGain.gain.setTargetAtTime(speedNorm * 0.24, t, 0.08);
    this.windFilter.frequency.setTargetAtTime(240 + speedNorm * 1200, t, 0.08);

    const isSkiSliding = params.grounded && params.skiing && params.speedKmh > 18;
    const skiVol = isSkiSliding ? 0.05 + speedNorm * 0.14 : 0;
    this.skiGain.gain.setTargetAtTime(skiVol, t, 0.05);
    this.skiOsc.frequency.setTargetAtTime(95 + speedNorm * 195, t, 0.05);

    if (this.skiGritGain && this.skiGritFilter) {
      this.skiGritGain.gain.setTargetAtTime(isSkiSliding ? 0.055 + speedNorm * 0.13 : 0, t, 0.045);
      this.skiGritFilter.frequency.setTargetAtTime(900 + speedNorm * 1300, t, 0.06);
    }

    this.jetGain.gain.setTargetAtTime(params.jetting ? 0.28 : 0, t, 0.04);
    this.jetFilter.frequency.setTargetAtTime(params.jetting ? 560 + speedNorm * 320 : 380, t, 0.05);

    this.downjetGain.gain.setTargetAtTime(params.downjetting ? 0.24 : 0, t, 0.035);
    this.downjetOsc.frequency.setTargetAtTime(58 + speedNorm * 34, t, 0.05);

    if (this.chaseGain && this.chaseOsc) {
      const pulse = 0.72 + 0.28 * Math.sin(t * 7.2);
      this.chaseGain.gain.setTargetAtTime(params.flagActive ? 0.045 * pulse : 0, t, 0.18);
      this.chaseOsc.frequency.setTargetAtTime(
        params.flagActive ? 82.41 + speedNorm * 16 : 82.41,
        t,
        0.2,
      );
    }
  }

  private playNoiseBurst(params: {
    duration: number;
    gain: number;
    filterType: BiquadFilterType;
    freqStart: number;
    freqEnd: number;
    q?: number;
    worldPos?: Vec3;
    pan?: number;
  }): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuf) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = params.filterType;
    filter.Q.value = params.q ?? 1.0;
    filter.frequency.setValueAtTime(params.freqStart, t);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(20, params.freqEnd),
      t + params.duration,
    );
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(params.gain, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + params.duration);
    src.connect(filter).connect(gain);

    if (params.pan !== undefined && typeof this.ctx.createStereoPanner === 'function') {
      const st = this.ctx.createStereoPanner();
      st.pan.value = clamp(params.pan, -1, 1);
      gain.connect(st).connect(this.masterGain);
    } else {
      this.connectSpatial(gain, params.worldPos);
    }

    const offset = Math.random() * 1.2;
    src.start(t, offset, params.duration + 0.04);
  }

  playWeaponFire(weaponId: string, volume = 1.0, worldPos?: Vec3): void {
    if (!this.ctx || !this.masterGain || this.muted || volume <= 0.02) return;
    const t = this.ctx.currentTime;
    const v = clamp(volume, 0, 1);

    if (weaponId.includes('spinfusor')) {
      // Iconic Spinfusor: electromagnetic rail-snap + THWOMP + dual-harmonic spinning disc WHIRRR!
      this.playNoiseBurst({
        duration: 0.085,
        gain: 0.24 * v,
        filterType: 'bandpass',
        freqStart: 2200,
        freqEnd: 460,
        q: 1.3,
        worldPos,
      });

      const thump = this.ctx.createOscillator();
      const thumpGain = this.ctx.createGain();
      thump.type = 'sine';
      thump.frequency.setValueAtTime(205, t);
      thump.frequency.exponentialRampToValueAtTime(48, t + 0.18);
      thumpGain.gain.setValueAtTime(0.46 * v, t);
      thumpGain.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
      thump.connect(thumpGain);
      this.connectSpatial(thumpGain, worldPos);
      thump.start(t);
      thump.stop(t + 0.21);

      const whirA = this.ctx.createOscillator();
      const whirB = this.ctx.createOscillator();
      const whirGain = this.ctx.createGain();
      whirA.type = 'sawtooth';
      whirB.type = 'triangle';
      whirA.frequency.setValueAtTime(610, t);
      whirA.frequency.exponentialRampToValueAtTime(1340, t + 0.11);
      whirA.frequency.exponentialRampToValueAtTime(420, t + 0.28);
      whirB.frequency.setValueAtTime(305, t);
      whirB.frequency.exponentialRampToValueAtTime(670, t + 0.11);
      whirB.frequency.exponentialRampToValueAtTime(210, t + 0.28);
      whirGain.gain.setValueAtTime(0.13 * v, t);
      whirGain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      whirA.connect(whirGain);
      whirB.connect(whirGain);
      this.connectSpatial(whirGain, worldPos);
      whirA.start(t);
      whirB.start(t);
      whirA.stop(t + 0.31);
      whirB.stop(t + 0.31);
    } else if (weaponId === 'chaingun') {
      // Transient mechanical bolt click + crisp brass-pulse pop
      this.playNoiseBurst({
        duration: 0.03,
        gain: 0.2 * v,
        filterType: 'highpass',
        freqStart: 1900,
        freqEnd: 950,
        q: 1.0,
        worldPos,
      });
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(360, t);
      osc.frequency.exponentialRampToValueAtTime(105, t + 0.055);
      gain.gain.setValueAtTime(0.15 * v, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      osc.connect(gain);
      this.connectSpatial(gain, worldPos);
      osc.start(t);
      osc.stop(t + 0.065);
    } else if (weaponId === 'fusion_mortar') {
      // Hollow deep mortar THOOM + metallic chamber clunk
      this.playNoiseBurst({
        duration: 0.12,
        gain: 0.26 * v,
        filterType: 'bandpass',
        freqStart: 520,
        freqEnd: 180,
        q: 1.8,
        worldPos,
      });
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(138, t);
      osc.frequency.exponentialRampToValueAtTime(36, t + 0.34);
      gain.gain.setValueAtTime(0.56 * v, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
      osc.connect(gain);
      this.connectSpatial(gain, worldPos);
      osc.start(t);
      osc.stop(t + 0.37);
    } else if (weaponId === 'bxt_sniper') {
      // Phase Rail capacitor crack + whine + low sub tail
      this.playNoiseBurst({
        duration: 0.09,
        gain: 0.3 * v,
        filterType: 'bandpass',
        freqStart: 3200,
        freqEnd: 540,
        q: 1.1,
        worldPos,
      });
      const whine = this.ctx.createOscillator();
      const whineGain = this.ctx.createGain();
      whine.type = 'sawtooth';
      whine.frequency.setValueAtTime(1180, t);
      whine.frequency.exponentialRampToValueAtTime(210, t + 0.22);
      whineGain.gain.setValueAtTime(0.2 * v, t);
      whineGain.gain.exponentialRampToValueAtTime(0.001, t + 0.23);
      whine.connect(whineGain);
      this.connectSpatial(whineGain, worldPos);
      whine.start(t);
      whine.stop(t + 0.24);

      const sub = this.ctx.createOscillator();
      const subGain = this.ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(115, t);
      sub.frequency.exponentialRampToValueAtTime(36, t + 0.28);
      subGain.gain.setValueAtTime(0.32 * v, t);
      subGain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      sub.connect(subGain);
      this.connectSpatial(subGain, worldPos);
      sub.start(t);
      sub.stop(t + 0.31);
    } else if (weaponId === 'bolt_launcher') {
      // Electric snap + arcing discharge
      this.playNoiseBurst({
        duration: 0.1,
        gain: 0.24 * v,
        filterType: 'bandpass',
        freqStart: 2400,
        freqEnd: 600,
        q: 1.5,
        worldPos,
      });
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(580, t);
      osc.frequency.exponentialRampToValueAtTime(135, t + 0.16);
      gain.gain.setValueAtTime(0.28 * v, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      osc.connect(gain);
      this.connectSpatial(gain, worldPos);
      osc.start(t);
      osc.stop(t + 0.19);
    } else {
      // Nitron / grenade throw
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(420, t);
      osc.frequency.exponentialRampToValueAtTime(150, t + 0.14);
      gain.gain.setValueAtTime(0.26 * v, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(gain);
      this.connectSpatial(gain, worldPos);
      osc.start(t);
      osc.stop(t + 0.17);
    }
  }

  playExplosion(volume = 1.0, radius = 10, worldPos?: Vec3): void {
    if (!this.ctx || !this.masterGain || this.muted || volume <= 0.03) return;
    const t = this.ctx.currentTime;
    const v = clamp(volume, 0, 1);
    const big = radius > 14;
    const dur = big ? 0.62 : 0.36;

    // 1. Sub-bass concussive punch
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(big ? 92 : 128, t);
    osc.frequency.exponentialRampToValueAtTime(26, t + dur);
    gain.gain.setValueAtTime(0.46 * v, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain);
    this.connectSpatial(gain, worldPos);
    osc.start(t);
    osc.stop(t + dur + 0.02);

    // 2. Bandpass white-noise crack (1200 -> 280 Hz, Q = 0.9)
    this.playNoiseBurst({
      duration: big ? 0.36 : 0.24,
      gain: (big ? 0.44 : 0.34) * v,
      filterType: 'bandpass',
      freqStart: 1200,
      freqEnd: 280,
      q: 0.9,
      worldPos,
    });

    // 3. Low-pass valley boom tail (240 Hz)
    this.playNoiseBurst({
      duration: big ? 0.85 : 0.5,
      gain: (big ? 0.3 : 0.2) * v,
      filterType: 'lowpass',
      freqStart: 240,
      freqEnd: 85,
      q: 0.7,
      worldPos,
    });
  }

  playTouchdown(impactSpeedMs: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const intensity = clamp((impactSpeedMs - 6) / 28, 0.2, 1.0);

    // Boot shock-absorber thump (95 -> 32 Hz)
    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(95, t);
    thump.frequency.exponentialRampToValueAtTime(32, t + 0.14);
    thumpGain.gain.setValueAtTime(0.32 * intensity, t);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    thump.connect(thumpGain).connect(this.masterGain);
    thump.start(t);
    thump.stop(t + 0.17);

    // Filtered snow/gravel landing crunch (650 Hz, 0.11s)
    this.playNoiseBurst({
      duration: 0.11,
      gain: 0.22 * intensity,
      filterType: 'bandpass',
      freqStart: 650,
      freqEnd: 240,
      q: 1.2,
    });
  }

  updatePassingProjectiles(projectiles: readonly ProjectileState[], human: PlayerState): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const activeIds = new Set<number>();
    const { rightX, rightZ } = horizontalBasis(human.yaw);

    for (let i = 0; i < projectiles.length; i++) {
      const proj = projectiles[i];
      activeIds.add(proj.id);
      if (proj.ownerId === human.id) continue;
      if (
        !proj.discShape &&
        proj.weaponId !== 'fusion_mortar' &&
        proj.weaponId !== 'bolt_launcher'
      ) {
        continue;
      }
      if (this.passingProjIds.has(proj.id)) continue;

      const d = dist3(proj.pos, human.pos);
      if (d < 15) {
        this.passingProjIds.add(proj.id);
        const dx = proj.pos.x - human.pos.x;
        const dz = proj.pos.z - human.pos.z;
        const pan = clamp((dx * rightX + dz * rightZ) / Math.max(4, d), -1, 1);
        const vol = clamp(1 - d / 16, 0.2, 0.9) * 0.28;
        this.playNoiseBurst({
          duration: 0.18,
          gain: vol,
          filterType: 'bandpass',
          freqStart: 880,
          freqEnd: 260,
          q: 2.2,
          pan,
        });
      }
    }

    for (const id of this.passingProjIds) {
      if (!activeIds.has(id)) this.passingProjIds.delete(id);
    }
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

  playPickup(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const notes = [659.25, 987.77, 1318.51];
    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const st = t + i * 0.04;
      osc.frequency.setValueAtTime(notes[i], st);
      gain.gain.setValueAtTime(0.2, st);
      gain.gain.exponentialRampToValueAtTime(0.001, st + 0.16);
      osc.connect(gain).connect(this.masterGain);
      osc.start(st);
      osc.stop(st + 0.18);
    }
  }

  playRegenStart(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, t);
    osc.frequency.exponentialRampToValueAtTime(680, t + 0.24);
    gain.gain.setValueAtTime(0.08, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  playRadioChirp(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1180, t);
    osc.frequency.setValueAtTime(1560, t + 0.03);
    gain.gain.setValueAtTime(0.085, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.09);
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
