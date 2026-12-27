import * as THREE from 'three';

export const ALPINE_SUN_DIR = new THREE.Vector3(0.48, 0.64, 0.34).normalize();
export const ALPINE_FOG_COLOR = new THREE.Color(0x8bc2e8);
export const ALPINE_FOG_DENSITY = 0.00088;

/**
 * Rich Art-Directed Katabatic Alpine Terrain Shader:
 * - World-space multi-octave procedural fBm snowdrifts, wind-carved sastrugi ripples, & rock strata
 * - Crystalline glacier-ice sheen in deep speed bowls + sunlit crisp snow + slate-granite cliff rock
 * - Warm sunlit key + deep cobalt shadow hue-shifting (zero muddy gray)
 * - Sparkling snow micro-glint + crisp slope-readable topographic contours + team territory beacons
 * - Sun-scattered exponential aerial haze matching sky horizon
 */
export function createAlpineTerrainMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: ALPINE_SUN_DIR.clone() },
      uFogColor: { value: ALPINE_FOG_COLOR.clone() },
      uFogDensity: { value: ALPINE_FOG_DENSITY },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying vec3 vNormal;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float amp = 0.5;
        mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 4; i++) {
          v += amp * noise2(p);
          p = rot * p * 2.05;
          amp *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 smoothN = normalize(vNormal);
        vec3 flatN = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        float slope = 1.0 - clamp(smoothN.y, 0.0, 1.0);
        float h = vWorldPos.y;

        // Multi-scale procedural detail (gives huge visceral speed feel while skiing!)
        float drift = fbm(vWorldPos.xz * 0.022);
        float sastrugi = noise2(vWorldPos.xz * vec2(0.11, 0.34) + vec2(drift * 2.4, 0.0));
        float microGrain = noise2(vWorldPos.xz * 0.85);
        float rockStrata = fbm(vec2(vWorldPos.x * 0.05 + vWorldPos.z * 0.05, h * 0.16));

        // Perturb surface normal subtly for crisp sunlit snow ripples & rocky cliffs
        vec3 rockN = normalize(mix(smoothN, flatN, 0.58));
        // Note: 1 - cos(20 deg) = 0.06, 1 - cos(32 deg) = 0.15 -> trigger dramatic alpine granite cliffs on steep faces!
        float rockMask = smoothstep(0.058, 0.165, slope + (drift - 0.5) * 0.038);
        vec3 N = normalize(mix(smoothN, rockN, rockMask));
        N = normalize(N + vec3((sastrugi - 0.5) * 0.16, 0.0, (microGrain - 0.5) * 0.11) * (1.0 - rockMask * 0.5));

        // Palette: vibrant glacier-blue speed bowls, crisp sunlit snow, deep alpine granite cliffs
        vec3 glacierIce = vec3(0.32, 0.66, 0.88);
        vec3 midSnow = vec3(0.75, 0.85, 0.95);
        vec3 peakSnow = vec3(0.90, 0.95, 0.99);
        vec3 graniteDark = vec3(0.14, 0.21, 0.34);
        vec3 graniteLight = vec3(0.33, 0.43, 0.58);

        vec3 snowCol = mix(glacierIce, midSnow, smoothstep(8.0, 34.0, h + (drift - 0.5) * 16.0));
        snowCol = mix(snowCol, peakSnow, smoothstep(42.0, 88.0, h) * (0.72 + 0.28 * sastrugi));
        snowCol *= 0.88 + 0.18 * sastrugi;

        vec3 rockCol = mix(graniteDark, graniteLight, rockStrata);
        float snowCrevice = smoothstep(0.62, 0.86, smoothN.y + rockStrata * 0.22);
        rockCol = mix(rockCol, midSnow * 0.86, snowCrevice * 0.32);

        vec3 baseCol = mix(snowCol, rockCol, rockMask);

        // Team territory ground glow pads near base aprons (+Z Diamond Sword Cyan, -Z Blood Eagle Crimson)
        float dsZone = smoothstep(255.0, 345.0, vWorldPos.z) * (1.0 - smoothstep(32.0, 110.0, abs(vWorldPos.x)));
        float beZone = smoothstep(255.0, 345.0, -vWorldPos.z) * (1.0 - smoothstep(32.0, 110.0, abs(vWorldPos.x)));
        baseCol = mix(baseCol, vec3(0.08, 0.76, 1.0), dsZone * 0.28 * (0.65 + 0.35 * sastrugi));
        baseCol = mix(baseCol, vec3(1.0, 0.18, 0.36), beZone * 0.28 * (0.65 + 0.35 * sastrugi));

        // Crisp tactical ski-bowl elevation contours (every 10m) + subtle 24m speed grid for ground-rush perception!
        float contourPhase = abs(fract(h / 10.0 + 0.5) - 0.5);
        float contourLine = 1.0 - smoothstep(0.0, 0.036, contourPhase);
        vec2 g24 = abs(fract(vWorldPos.xz / 24.0 + 0.5) - 0.5);
        float gridLine = 1.0 - smoothstep(0.0, 0.016, min(g24.x, g24.y));
        baseCol = mix(baseCol, vec3(0.08, 0.68, 0.96), contourLine * 0.24 * (1.0 - rockMask * 0.6));
        baseCol = mix(baseCol, vec3(0.24, 0.72, 0.94), gridLine * 0.12 * (1.0 - rockMask));

        // Hyper-crisp sunlit shading with deep cobalt/indigo shadow hue-shift (kept below clipping!)
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotl = dot(N, L);
        float sunWrap = smoothstep(-0.22, 0.68, ndotl);
        vec3 shadowTint = vec3(0.32, 0.49, 0.78);
        vec3 sunTint = vec3(1.04, 1.01, 0.96);
        vec3 direct = mix(shadowTint, sunTint, sunWrap);

        // Specular ice/snow crystalline glint + Fresnel sky bounce
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), mix(46.0, 18.0, rockMask)) * mix(0.34, 0.14, rockMask) * smoothstep(0.0, 0.3, ndotl);
        float sparkle = pow(microGrain, 14.0) * pow(max(dot(N, H), 0.0), 12.0) * (1.0 - rockMask) * 0.65;
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2) * 0.18;

        vec3 lit = baseCol * direct + vec3(0.95, 0.98, 1.0) * (spec + sparkle) + vec3(0.38, 0.74, 1.0) * fresnel;

        // Sun-scattered exponential aerial perspective
        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 1.85));
        float sunScatter = pow(max(dot(-V, L), 0.0), 6.0);
        vec3 fogTint = mix(uFogColor, vec3(1.0, 0.94, 0.84), sunScatter * 0.38);
        vec3 finalCol = mix(lit, fogTint, clamp(fogFactor, 0.0, 0.92));

        gl_FragColor = vec4(finalCol, 1.0);
      }
    `,
  });
}

/**
 * Faceted Sci-Fi Alloy & Armor Shader (inspired by Blue Sky Circuit's Sega '94 shader):
 * Analytical flat normals + cobalt shadow shift + glossy specular + Fresnel sky rim!
 */
export function createFacetAlloyMaterial(opts: {
  color: number;
  emissive?: number;
  specStrength?: number;
  shininess?: number;
  rimStrength?: number;
  metallic?: number;
  fogScale?: number;
  vertexColors?: boolean;
}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexColors: opts.vertexColors ?? false,
    uniforms: {
      uSunDir: { value: ALPINE_SUN_DIR.clone() },
      uFogColor: { value: ALPINE_FOG_COLOR.clone() },
      uFogDensity: { value: ALPINE_FOG_DENSITY },
      uColor: { value: new THREE.Color(opts.color) },
      uEmissive: { value: new THREE.Color(opts.emissive ?? 0x000000) },
      uSpec: { value: opts.specStrength ?? 0.42 },
      uShine: { value: opts.shininess ?? 36.0 },
      uRim: { value: opts.rimStrength ?? 0.32 },
      uMetallic: { value: opts.metallic ?? 0.35 },
      uFogScale: { value: opts.fogScale ?? 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vColor;
      void main() {
        vec3 baseColor = vec3(1.0);
        #ifdef USE_COLOR
          baseColor *= color.rgb;
        #endif
        #ifdef USE_INSTANCING_COLOR
          baseColor *= instanceColor.rgb;
        #endif
        vColor = baseColor;
        vec4 lp = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          lp = instanceMatrix * lp;
        #endif
        vec4 wp = modelMatrix * lp;
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uColor;
      uniform vec3 uEmissive;
      uniform float uSpec;
      uniform float uShine;
      uniform float uRim;
      uniform float uMetallic;
      uniform float uFogScale;

      varying vec3 vWorldPos;
      varying vec3 vColor;

      void main() {
        vec3 N = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        vec3 albedo = uColor * vColor;
        float ndotl = dot(N, L);
        float wrap = smoothstep(-0.2, 0.65, ndotl);
        vec3 direct = mix(vec3(0.28, 0.40, 0.68), vec3(1.22, 1.16, 1.06), wrap);

        float hemi = N.y * 0.5 + 0.5;
        vec3 ambient = mix(vec3(0.22, 0.34, 0.52), vec3(0.68, 0.88, 1.0), hemi) * 0.36;

        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), uShine) * uSpec * smoothstep(-0.05, 0.25, ndotl);
        vec3 specCol = mix(vec3(1.0, 0.97, 0.92), albedo * 1.45, uMetallic);

        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);
        vec3 rim = vec3(0.42, 0.84, 1.0) * fresnel * uRim;

        vec3 col = albedo * (direct * 0.82 + ambient) + specCol * spec + rim + uEmissive;

        float dist = length(cameraPosition - vWorldPos);
        float fog = (1.0 - exp(-pow(dist * uFogDensity * uFogScale, 1.85))) * step(0.01, uFogScale);
        col = mix(col, uFogColor, clamp(fog, 0.0, 0.9));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Dramatic Sunlit Alpine Sky Dome with layered cumulus bands, solar halo, and subtle high-altitude aurora!
 */
export function createAlpineSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSunDir: { value: ALPINE_SUN_DIR.clone() },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vDir = normalize(wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      varying vec3 vDir;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);

        vec3 horizon = vec3(0.68, 0.86, 0.98);
        vec3 mid = vec3(0.20, 0.50, 0.82);
        vec3 zenith = vec3(0.05, 0.16, 0.38);

        vec3 col = mix(horizon, mid, smoothstep(0.0, 0.34, h));
        col = mix(col, zenith, smoothstep(0.30, 0.92, h));

        // Sun disc + warm atmospheric Mie scatter
        float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
        col += vec3(1.0, 0.95, 0.82) * pow(sunDot, 220.0) * 1.9;
        col += vec3(1.0, 0.88, 0.68) * pow(sunDot, 16.0) * 0.38;
        col += vec3(0.42, 0.84, 1.0) * pow(sunDot, 4.0) * 0.14;

        // Crisp multi-octave high-altitude alpine cumulus clouds with sunlit silver lining
        if (d.y > 0.03) {
          vec2 uv = d.xz / (d.y + 0.28) * 1.85 + vec2(uTime * 0.008, -uTime * 0.004);
          float c1 = vnoise(uv) * 0.52 + vnoise(uv * 2.3 + 3.1) * 0.30 + vnoise(uv * 5.2 - 1.7) * 0.18;
          float cloudMask = smoothstep(0.56, 0.76, c1) * smoothstep(0.03, 0.22, d.y) * (1.0 - smoothstep(0.58, 0.92, d.y));
          float edgeRim = smoothstep(0.52, 0.66, c1) * (1.0 - smoothstep(0.68, 0.80, c1));
          vec3 cloudShadow = vec3(0.56, 0.74, 0.90);
          vec3 cloudBright = vec3(0.98, 0.99, 1.0);
          vec3 cloudCol = mix(cloudShadow, cloudBright, clamp(0.45 + sunDot * 0.55 + edgeRim * 0.35, 0.0, 1.0));
          col = mix(col, cloudCol, cloudMask * 0.62);
        }

        // Subtle cyan/emerald high-atmosphere sci-fi aurora ribbon
        float az = atan(d.z, d.x);
        float ribbon = exp(-pow((d.y - 0.42 - sin(az * 2.5 + uTime * 0.12) * 0.07) * 11.0, 2.0));
        col += vec3(0.12, 0.88, 0.85) * ribbon * 0.14;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// ==================== MULTI-PASS KAWASE BLOOM + ACES + SPEEDLINES ====================

export function createBloomExtractMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDiffuse: { value: null },
      uThreshold: { value: 0.85 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uThreshold;
      varying vec2 vUv;
      void main() {
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        float lum = max(max(c.r, c.g), c.b);
        float knee = smoothstep(uThreshold, uThreshold + 0.30, lum);
        gl_FragColor = vec4(c * knee, 1.0);
      }
    `,
  });
}

export function createKawaseBlurMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDiffuse: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
      uOffset: { value: 1.5 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform vec2 uTexelSize;
      uniform float uOffset;
      varying vec2 vUv;
      void main() {
        vec2 o = uTexelSize * uOffset;
        vec3 sum =
          texture2D(tDiffuse, vUv + vec2( o.x,  o.y)).rgb +
          texture2D(tDiffuse, vUv + vec2(-o.x,  o.y)).rgb +
          texture2D(tDiffuse, vUv + vec2( o.x, -o.y)).rgb +
          texture2D(tDiffuse, vUv + vec2(-o.x, -o.y)).rgb;
        gl_FragColor = vec4(sum * 0.25, 1.0);
      }
    `,
  });
}

export function createCompositeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tScene: { value: null },
      tBloom: { value: null },
      uBloomStrength: { value: 0.44 },
      uSpeedIntensity: { value: 0.0 },
      uTime: { value: 0.0 },
      uDownjetTint: { value: 0.0 },
      uReducedMotion: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tScene;
      uniform sampler2D tBloom;
      uniform float uBloomStrength;
      uniform float uSpeedIntensity;
      uniform float uTime;
      uniform float uDownjetTint;
      uniform float uReducedMotion;
      varying vec2 vUv;

      vec3 aces(vec3 x) {
        const float a = 2.51;
        const float b = 0.03;
        const float c = 2.43;
        const float d = 0.59;
        const float e = 0.14;
        return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
      }

      void main() {
        vec2 centered = vUv - 0.5;
        float dist = length(centered);

        // Subtle high-speed peripheral chromatic punch
        vec3 sceneCol = texture2D(tScene, vUv).rgb;
        if (uSpeedIntensity > 0.04 && uReducedMotion < 0.5) {
          float ca = uSpeedIntensity * smoothstep(0.22, 0.72, dist) * 0.0042;
          sceneCol.r = texture2D(tScene, vUv + centered * ca).r;
          sceneCol.b = texture2D(tScene, vUv - centered * ca).b;
        }

        vec3 bloomCol = texture2D(tBloom, vUv).rgb;
        vec3 col = sceneCol + bloomCol * (uBloomStrength + uDownjetTint * 0.18);

        // Crisp high-speed peripheral radial speedlines above ~145 km/h
        if (uSpeedIntensity > 0.05 && uReducedMotion < 0.5) {
          float ang = atan(centered.y, centered.x);
          float rays = sin(ang * 46.0 + sin(uTime * 3.8) * 0.5) * 0.5 + 0.5;
          float pulse = sin(dist * 18.0 - uTime * 28.0) * 0.35 + 0.65;
          float streak = pow(rays, 10.0) * pulse * smoothstep(0.36, 0.74, dist) * uSpeedIntensity;
          vec3 streakCol = mix(vec3(0.70, 0.95, 1.0), vec3(1.0, 0.78, 0.32), uDownjetTint);
          col += streakCol * streak * 0.34;
        }

        // ACES filmic tonemap + crisp alpine vibrance + gentle vignette
        col = aces(col * 1.08);
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(vec3(luma), col, 1.14);
        float vig = 1.0 - smoothstep(0.54, 0.96, dist) * 0.13;
        col *= vig;

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
  });
}
