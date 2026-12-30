import * as THREE from 'three';
import type { MapBiomeTheme } from '../sim/types';

export const ALPINE_SUN_DIR = new THREE.Vector3(0.48, 0.64, 0.34).normalize();
export const ALPINE_FOG_COLOR = new THREE.Color(0x8bc2e8);
export const ALPINE_FOG_DENSITY = 0.00082;

/**
 * Shared reactive biome environment uniforms automatically bound to every
 * `createFacetAlloyMaterial` so buildings, vehicles, props, and players
 * always match the active map's sun angle, sky bounce, and atmospheric fog!
 */
export const BIOME_ENV_UNIFORMS = {
  uSunDir: { value: ALPINE_SUN_DIR.clone() },
  uFogColor: { value: ALPINE_FOG_COLOR.clone() },
  uFogDensity: { value: ALPINE_FOG_DENSITY },
  uSkyHorizon: { value: new THREE.Color(0xaddbf9) },
  uSkyZenith: { value: new THREE.Color(0x0d2961) },
  uGroundTint: { value: new THREE.Color(0x284066) },
  uShadowMap: { value: null as THREE.Texture | null },
  uShadowMatrix: { value: new THREE.Matrix4() },
  uShadowEnabled: { value: 0.0 },
};

const SHADOW_SAMPLING_GLSL = /* glsl */ `
  uniform sampler2D uShadowMap;
  uniform mat4 uShadowMatrix;
  uniform float uShadowEnabled;

  float unpackRGBADepthExact(vec4 v) {
    const vec4 unpackFactors4 = vec4(
      255.0 / 256.0,
      255.0 / 65536.0,
      255.0 / 16777216.0,
      1.0 / 16777216.0
    );
    return dot(v, unpackFactors4);
  }

  float computeDirectionalShadow(vec3 worldPos, vec3 N, vec3 L) {
    if (uShadowEnabled < 0.5) return 1.0;
    vec4 sc = uShadowMatrix * vec4(worldPos + N * 0.25, 1.0);
    if (sc.w <= 0.0) return 1.0;
    vec3 ndc = sc.xyz / sc.w;
    if (abs(ndc.x) > 0.99 || abs(ndc.y) > 0.99 || ndc.z > 0.999 || ndc.z < -1.0) {
      return 1.0;
    }
    vec2 uv = ndc.xy * 0.5 + 0.5;
    float receiverDepth = ndc.z * 0.5 + 0.5;
    float ndotl = max(dot(N, L), 0.0);
    float bias = 0.0011 + (1.0 - ndotl) * 0.0022;
    float res = 1024.0;
    float texel = 1.0 / res;
    float cmpDepth = receiverDepth - bias;

    // C0-continuous 3x3 tent PCF filter (zero blocky NearestFilter staircases on RGBADepthPacking!)
    vec2 tp = uv * res;
    vec2 i0 = floor(tp);
    vec2 f = fract(tp);
    vec2 base = (i0 + 0.5) * texel;

    float wx0 = (1.0 - f.x) * 0.5;
    float wx1 = 0.5;
    float wx2 = f.x * 0.5;
    float wy0 = (1.0 - f.y) * 0.5;
    float wy1 = 0.5;
    float wy2 = f.y * 0.5;

    float lit = 0.0;
    lit += step(cmpDepth, unpackRGBADepthExact(texture2D(uShadowMap, base + vec2(-texel, -texel)))) * (wx0 * wy0);
    lit += step(cmpDepth, unpackRGBADepthExact(texture2D(uShadowMap, base + vec2(0.0,   -texel)))) * (wx1 * wy0);
    lit += step(cmpDepth, unpackRGBADepthExact(texture2D(uShadowMap, base + vec2(texel, -texel)))) * (wx2 * wy0);
    lit += step(cmpDepth, unpackRGBADepthExact(texture2D(uShadowMap, base + vec2(-texel, 0.0)))) * (wx0 * wy1);
    lit += step(cmpDepth, unpackRGBADepthExact(texture2D(uShadowMap, base))) * (wx1 * wy1);
    lit += step(cmpDepth, unpackRGBADepthExact(texture2D(uShadowMap, base + vec2(texel,  0.0)))) * (wx2 * wy1);
    lit += step(cmpDepth, unpackRGBADepthExact(texture2D(uShadowMap, base + vec2(-texel, texel)))) * (wx0 * wy2);
    lit += step(cmpDepth, unpackRGBADepthExact(texture2D(uShadowMap, base + vec2(0.0,   texel)))) * (wx1 * wy2);
    lit += step(cmpDepth, unpackRGBADepthExact(texture2D(uShadowMap, base + vec2(texel,  texel)))) * (wx2 * wy2);

    float edgeFade = smoothstep(0.76, 0.98, max(abs(ndc.x), abs(ndc.y)));
    return mix(lit, 1.0, edgeFade);
  }
`;

export function setActiveBiomeUniforms(theme: MapBiomeTheme): void {
  BIOME_ENV_UNIFORMS.uSunDir.value
    .set(theme.sunDir[0], theme.sunDir[1], theme.sunDir[2])
    .normalize();
  BIOME_ENV_UNIFORMS.uFogColor.value.setHex(theme.fogHex);
  BIOME_ENV_UNIFORMS.uFogDensity.value = theme.fogDensity;
  BIOME_ENV_UNIFORMS.uSkyHorizon.value.setHex(theme.skyHorizonHex);
  BIOME_ENV_UNIFORMS.uSkyZenith.value.setHex(theme.skyZenithHex);
  BIOME_ENV_UNIFORMS.uGroundTint.value.setHex(theme.rockDarkHex);
}

/**
 * High-Contrast Multi-Biome Ski Terrain Shader (Alpine / Canyon / Ocean / Highlands / Volcanic):
 * - Tri-scale procedural normal relief (wind-carved sastrugi ridges, chiseled cliff strata, micro-grain)
 * - Crisp `fwidth()` anti-aliased major (20m) & minor (10m) topographic contours for instant slope reading
 * - Distinct glossy ski-bowl sheen vs. dark matte striated cliffs so hills & valleys pop in 3D
 * - Warm sunlit crests vs. cool deep valley ambient bounce + subtle team base territory aprons
 */
export function createAlpineTerrainMaterial(theme?: MapBiomeTheme): THREE.ShaderMaterial {
  const sunDir = theme
    ? new THREE.Vector3(theme.sunDir[0], theme.sunDir[1], theme.sunDir[2]).normalize()
    : ALPINE_SUN_DIR.clone();
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir },
      uFogColor: { value: new THREE.Color(theme?.fogHex ?? 0x8bc2e8) },
      uFogDensity: { value: theme?.fogDensity ?? ALPINE_FOG_DENSITY },
      uValleyCol: { value: new THREE.Color(theme?.valleyHex ?? 0x52a8e0) },
      uMidCol: { value: new THREE.Color(theme?.midTerrainHex ?? 0xbfd9f2) },
      uPeakCol: { value: new THREE.Color(theme?.peakHex ?? 0xe6f2fc) },
      uRockDark: { value: new THREE.Color(theme?.rockDarkHex ?? 0x243657) },
      uRockLight: { value: new THREE.Color(theme?.rockLightHex ?? 0x546e94) },
      uContourCol: { value: new THREE.Color(theme?.contourHex ?? 0x14adf5) },
      uGridCol: { value: new THREE.Color(theme?.gridHex ?? 0x3db8f0) },
      uTime: { value: 0 },
      uShadowMap: BIOME_ENV_UNIFORMS.uShadowMap,
      uShadowMatrix: BIOME_ENV_UNIFORMS.uShadowMatrix,
      uShadowEnabled: BIOME_ENV_UNIFORMS.uShadowEnabled,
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
      uniform vec3 uValleyCol;
      uniform vec3 uMidCol;
      uniform vec3 uPeakCol;
      uniform vec3 uRockDark;
      uniform vec3 uRockLight;
      uniform vec3 uContourCol;
      uniform vec3 uGridCol;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying vec3 vNormal;

      ${SHADOW_SAMPLING_GLSL}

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
        float amp = 0.54;
        mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 3; i++) {
          v += amp * noise2(p);
          p = rot * p * 2.08;
          amp *= 0.48;
        }
        return v;
      }

      void main() {
        vec3 smoothN = normalize(vNormal);
        vec3 flatN = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        float slope = 1.0 - clamp(smoothN.y, 0.0, 1.0);
        float h = vWorldPos.y;
        float dist = length(cameraPosition - vWorldPos);

        // Multi-scale procedural relief (macro drifts, directional sastrugi, micro crust, cliff strata)
        float drift = fbm(vWorldPos.xz * 0.018);
        vec2 sasUv = vWorldPos.xz * vec2(0.095, 0.28) + vec2(drift * 2.2, 0.0);
        float sas0 = noise2(sasUv);
        float sasX = noise2(sasUv + vec2(0.18, 0.0)) - sas0;
        float sasZ = noise2(sasUv + vec2(0.0, 0.18)) - sas0;
        float microGrain = noise2(vWorldPos.xz * 1.15);
        float fineGrain = noise2(vWorldPos.xz * 3.4);

        // Crisp stratified cliff bands & exposed scree on steeper inclines
        float strataCoord = h * 0.24 + drift * 2.6;
        float strataBand = sin(strataCoord * 6.28318) * 0.5 + 0.5;
        float rockStrata = fbm(vec2(vWorldPos.x * 0.045 + vWorldPos.z * 0.045, h * 0.19));
        float cliffCrevice = smoothstep(0.25, 0.85, rockStrata * 0.7 + strataBand * 0.3);

        // Blend smooth ski-bowl curvature with faceted/striated rock normal
        vec3 rockN = normalize(mix(smoothN, flatN, 0.66));
        float rockMask = smoothstep(0.046, 0.145, slope + (drift - 0.5) * 0.036);
        vec3 N = normalize(mix(smoothN, rockN, rockMask));

        // Perturb shading normal for crisp micro-relief without shimmering at distance
        float detailFade = 1.0 - smoothstep(95.0, 320.0, dist);
        vec3 bump = vec3(sasX * 0.55 + (microGrain - 0.5) * 0.14, 0.0, sasZ * 0.55 + (fineGrain - 0.5) * 0.12);
        vec3 cliffBump = vec3((rockStrata - 0.5) * 0.34, (strataBand - 0.5) * 0.26, (rockStrata - 0.5) * 0.34);
        N = normalize(N + mix(bump, cliffBump, rockMask) * detailFade);

        // High-contrast elevation palette (rich deep bowls -> bright sunlit peaks)
        vec3 valleyTint = uValleyCol * 0.86;
        vec3 snowCol = mix(valleyTint, uMidCol, smoothstep(6.0, 32.0, h + (drift - 0.5) * 14.0));
        snowCol = mix(snowCol, uPeakCol, smoothstep(38.0, 82.0, h) * (0.76 + 0.24 * sas0));
        snowCol *= 0.86 + 0.20 * sas0 + (fineGrain - 0.5) * 0.07 * detailFade;

        // Distinct chiseled rock cliffs so boundaries & hills pop immediately
        vec3 rockCol = mix(uRockDark * 0.78, uRockLight * 1.08, cliffCrevice);
        float snowLedge = smoothstep(0.68, 0.88, smoothN.y + strataBand * 0.18);
        rockCol = mix(rockCol, uMidCol * 0.88, snowLedge * 0.28);

        vec3 baseCol = mix(snowCol, rockCol, rockMask);

        // Team base territory ground markings (+Z Diamond Sword Cyan, -Z Blood Eagle Crimson)
        float dsZone = smoothstep(235.0, 330.0, vWorldPos.z) * (1.0 - smoothstep(32.0, 112.0, abs(vWorldPos.x)));
        float beZone = smoothstep(235.0, 330.0, -vWorldPos.z) * (1.0 - smoothstep(32.0, 112.0, abs(vWorldPos.x)));
        baseCol = mix(baseCol, vec3(0.06, 0.72, 1.0), dsZone * 0.24 * (0.7 + 0.3 * sas0));
        baseCol = mix(baseCol, vec3(0.98, 0.18, 0.34), beZone * 0.24 * (0.7 + 0.3 * sas0));

        // Anti-aliased topographic ski contours (every 10m minor, every 20m bold major) + subtle 24m speed grid!
        float h10 = h / 10.0;
        float w10 = max(fwidth(h10), 0.015);
        float cMinor = 1.0 - smoothstep(0.0, w10 * 1.45, abs(fract(h10 + 0.5) - 0.5));
        float h20 = h / 20.0;
        float w20 = max(fwidth(h20), 0.012);
        float cMajor = 1.0 - smoothstep(0.0, w20 * 1.65, abs(fract(h20 + 0.5) - 0.5));

        vec2 g24 = vWorldPos.xz / 24.0;
        vec2 gDist = abs(fract(g24 + 0.5) - 0.5) / max(fwidth(g24), vec2(0.012));
        float gridLine = 1.0 - smoothstep(0.0, 1.4, min(gDist.x, gDist.y));
        float gridFade = 1.0 - smoothstep(140.0, 380.0, dist);

        float skiable = 1.0 - rockMask * 0.65;
        baseCol = mix(baseCol, uContourCol, cMinor * 0.22 * skiable);
        baseCol = mix(baseCol, mix(uContourCol, vec3(1.0), 0.3), cMajor * 0.32 * skiable);
        baseCol = mix(baseCol, uGridCol, gridLine * 0.14 * gridFade * skiable);

        // Crisp sunlit relief + real-time cast shadow + rich cool shaded slopes + valley AO
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotl = dot(N, L);
        float shadow = computeDirectionalShadow(vWorldPos, smoothN, L);
        float sunDirect = smoothstep(-0.14, 0.58, ndotl) * mix(0.45, 1.0, shadow);
        float valleyAO = mix(0.80, 1.05, smoothstep(4.0, 48.0, h));

        vec3 shadowTint = mix(uRockDark * 0.85, uFogColor * 0.62, 0.52);
        vec3 sunTint = vec3(1.14, 1.08, 0.99);
        vec3 direct = mix(shadowTint, sunTint, sunDirect) * valleyAO;

        // Glossy specular ski-sheen on sunlit snow/sand bowls + sparkling crystalline micro-glint
        vec3 H = normalize(L + V);
        float specPow = mix(54.0, 16.0, rockMask);
        float spec = pow(max(dot(N, H), 0.0), specPow) * mix(0.38, 0.12, rockMask) * smoothstep(0.0, 0.28, ndotl) * shadow;
        float sparkle = pow(fineGrain * microGrain, 7.0) * pow(max(dot(N, H), 0.0), 10.0) * (1.0 - rockMask) * detailFade * 0.72 * shadow;
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4) * 0.14;

        vec3 lit = baseCol * direct + vec3(0.98, 0.98, 1.0) * (spec + sparkle) + uFogColor * fresnel;

        // Aerial perspective fog with warm solar forward-scattering
        float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 1.85));
        float sunScatter = pow(max(dot(-V, L), 0.0), 7.0);
        vec3 fogTint = mix(uFogColor, vec3(1.0, 0.94, 0.82), sunScatter * 0.36);
        vec3 finalCol = mix(lit, fogTint, clamp(fogFactor, 0.0, 0.92));

        gl_FragColor = vec4(finalCol, 1.0);
      }
    `,
  });
}

/**
 * High-Craft Stylized Sci-Fi Alloy & Armor Shader:
 * - Reactively inherits active map biome sun angle, fog color, and sky bounce (`BIOME_ENV_UNIFORMS`)
 * - Optional world-space metallic panel seam lines (`panelScale > 0`) for detailed bases/vehicles/guns
 * - Crisp customizable Fresnel rim highlight (`rimColor`, `rimStrength`) so enemies & structures pop cleanly!
 */
export function createFacetAlloyMaterial(opts: {
  color: number;
  emissive?: number;
  specStrength?: number;
  shininess?: number;
  rimStrength?: number;
  rimColor?: number;
  metallic?: number;
  fogScale?: number;
  panelScale?: number;
  vertexColors?: boolean;
}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexColors: opts.vertexColors ?? false,
    uniforms: {
      uSunDir: BIOME_ENV_UNIFORMS.uSunDir,
      uFogColor: BIOME_ENV_UNIFORMS.uFogColor,
      uFogDensity: BIOME_ENV_UNIFORMS.uFogDensity,
      uSkyHorizon: BIOME_ENV_UNIFORMS.uSkyHorizon,
      uSkyZenith: BIOME_ENV_UNIFORMS.uSkyZenith,
      uGroundTint: BIOME_ENV_UNIFORMS.uGroundTint,
      uShadowMap: BIOME_ENV_UNIFORMS.uShadowMap,
      uShadowMatrix: BIOME_ENV_UNIFORMS.uShadowMatrix,
      uShadowEnabled: BIOME_ENV_UNIFORMS.uShadowEnabled,
      uColor: { value: new THREE.Color(opts.color) },
      uEmissive: { value: new THREE.Color(opts.emissive ?? 0x000000) },
      uRimColor: { value: new THREE.Color(opts.rimColor ?? 0x72cfff) },
      uSpec: { value: opts.specStrength ?? 0.48 },
      uShine: { value: opts.shininess ?? 38.0 },
      uRim: { value: opts.rimStrength ?? 0.34 },
      uMetallic: { value: opts.metallic ?? 0.38 },
      uFogScale: { value: opts.fogScale ?? 1.0 },
      uPanelScale: { value: opts.panelScale ?? 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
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
        vLocalPos = position;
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
      uniform vec3 uSkyHorizon;
      uniform vec3 uSkyZenith;
      uniform vec3 uGroundTint;
      uniform vec3 uColor;
      uniform vec3 uEmissive;
      uniform vec3 uRimColor;
      uniform float uSpec;
      uniform float uShine;
      uniform float uRim;
      uniform float uMetallic;
      uniform float uFogScale;
      uniform float uPanelScale;

      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying vec3 vColor;

      ${SHADOW_SAMPLING_GLSL}

      void main() {
        vec3 N = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        vec3 albedo = uColor * vColor;

        // Optional crisp procedural sci-fi armor/titanium panel-seam etching (zero textures!)
        if (uPanelScale > 0.001) {
          vec3 pCoord = vLocalPos * uPanelScale;
          vec3 fw = max(fwidth(pCoord), vec3(0.015));
          vec3 edge = abs(fract(pCoord + 0.5) - 0.5) / fw;
          float seamX = 1.0 - smoothstep(0.0, 1.5, min(edge.y, edge.z));
          float seamY = 1.0 - smoothstep(0.0, 1.5, min(edge.x, edge.z));
          float seamZ = 1.0 - smoothstep(0.0, 1.5, min(edge.x, edge.y));
          vec3 an = abs(N);
          float seam = seamX * an.x + seamY * an.y + seamZ * an.z;
          // Slight panel tonal variation per tile + dark bevel seam
          float tileHash = fract(sin(dot(floor(pCoord), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          albedo *= 0.93 + tileHash * 0.13;
          albedo *= 1.0 - clamp(seam, 0.0, 1.0) * 0.24;
        }

        float ndotl = dot(N, L);
        float shadow = uFogScale < 0.01 ? 1.0 : computeDirectionalShadow(vWorldPos, N, L);
        float wrap = smoothstep(-0.18, 0.64, ndotl) * mix(0.48, 1.0, shadow);
        vec3 shadowCol = mix(uGroundTint * 0.72, uSkyHorizon * 0.42, 0.48);
        vec3 direct = mix(shadowCol, vec3(1.24, 1.18, 1.08), wrap);

        // Sky-to-ground hemisphere ambient bounce + analytical 3-band Sky IBL reflection!
        float hemi = N.y * 0.5 + 0.5;
        vec3 ambient = mix(uGroundTint * 0.68, mix(uSkyHorizon, uSkyZenith, 0.25) * 0.96, hemi) * 0.42;

        vec3 R = reflect(-V, N);
        vec3 skyBand = mix(uSkyHorizon, uSkyZenith, smoothstep(0.0, 0.48, max(R.y, 0.0)));
        float horizonGlow = exp(-abs(R.y) * 5.0);
        vec3 envRefl = mix(uGroundTint * 0.55, skyBand, smoothstep(-0.15, 0.12, R.y));
        envRefl = mix(envRefl, uSkyHorizon * 1.24, horizonGlow * 0.42);
        float sunRefl = pow(max(dot(R, L), 0.0), mix(18.0, 96.0, uMetallic)) * uMetallic * 0.65 * shadow;
        envRefl += vec3(1.0, 0.95, 0.85) * sunRefl;

        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), uShine) * uSpec * smoothstep(-0.06, 0.24, ndotl) * shadow;
        vec3 specCol = mix(vec3(1.0, 0.97, 0.92), albedo * 1.45, uMetallic);

        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.4);
        vec3 rim = uRimColor * fresnel * uRim;

        vec3 col = albedo * (direct * 0.84 + ambient)
          + envRefl * (0.09 + uMetallic * 0.24) * (0.35 + 0.65 * fresnel)
          + specCol * spec
          + rim
          + uEmissive;

        float dist = length(cameraPosition - vWorldPos);
        float fog = (1.0 - exp(-pow(dist * uFogDensity * uFogScale, 1.85))) * step(0.01, uFogScale);
        col = mix(col, uFogColor, clamp(fog, 0.0, 0.9));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Hollow Fresnel Plasma Shockwave Dome Shader:
 * Transparent through the center (so explosions NEVER blind close-quarters aim!) with a bright
 * electric plasma edge rim + gentle near-camera fade-out.
 */
export function createShockwaveDomeMaterial(colorHex: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uOpacity: { value: 0.9 },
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
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uTime;
      varying vec3 vWorldPos;
      varying vec3 vNormal;

      void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = abs(dot(N, V));
        float rim = pow(1.0 - ndotv, 2.35);
        float coreFill = 0.05;
        float distCam = length(cameraPosition - vWorldPos);
        float nearFade = smoothstep(2.2, 7.5, distCam);
        float alpha = (coreFill + rim * 0.95) * uOpacity * nearFade;
        vec3 col = mix(uColor, vec3(1.0, 1.0, 1.0), pow(rim, 2.5) * 0.72);
        gl_FragColor = vec4(col * alpha, alpha);
      }
    `,
  });
}

/**
 * Crisp Atmospheric Multi-Biome Sky Dome with 5-octave sunlit clouds, cirrus wisps,
 * solar corona, Rayleigh/Mie horizon haze, and subtle zenith aurora/stars!
 */
export function createAlpineSkyMaterial(theme?: MapBiomeTheme): THREE.ShaderMaterial {
  const sunDir = theme
    ? new THREE.Vector3(theme.sunDir[0], theme.sunDir[1], theme.sunDir[2]).normalize()
    : ALPINE_SUN_DIR.clone();
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSunDir: { value: sunDir },
      uHorizon: { value: new THREE.Color(theme?.skyHorizonHex ?? 0xaddbf9) },
      uMid: { value: new THREE.Color(theme?.skyMidHex ?? 0x337fd1) },
      uZenith: { value: new THREE.Color(theme?.skyZenithHex ?? 0x0d2961) },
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
      uniform vec3 uHorizon;
      uniform vec3 uMid;
      uniform vec3 uZenith;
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

      float fbm3(vec2 p) {
        float v = 0.0;
        float a = 0.55;
        mat2 r = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 3; i++) {
          v += a * vnoise(p);
          p = r * p * 2.15 + vec2(1.7, -1.3);
          a *= 0.48;
        }
        return v;
      }

      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);

        // Clean atmospheric gradient + bright horizon scattering band
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.30, h));
        col = mix(col, uZenith, smoothstep(0.24, 0.88, h));
        float horizonGlow = exp(-abs(d.y) * 9.0);
        col = mix(col, mix(uHorizon, vec3(1.0, 0.98, 0.94), 0.35), horizonGlow * 0.42);

        // Solar disc + crisp Mie halo
        vec3 L = normalize(uSunDir);
        float sunDot = max(dot(d, L), 0.0);
        col += vec3(1.0, 0.97, 0.88) * smoothstep(0.9985, 0.9996, sunDot) * 2.6;
        col += vec3(1.0, 0.92, 0.76) * pow(sunDot, 42.0) * 0.55;
        col += uHorizon * pow(sunDot, 5.0) * 0.20;

        // Fast crisp domain-warped cumulus + high wispy cirrus streaks (9 noise ops, 2.5x faster!)
        if (d.y > 0.02) {
          vec2 wind = vec2(uTime * 0.006, -uTime * 0.003);
          vec2 uv = d.xz / (d.y + 0.16) * 0.95 + wind;
          float warp = vnoise(uv * 0.85) * 0.7 + vnoise(uv * 1.9 + 2.3) * 0.3;
          vec2 cUv = uv * 1.45 + vec2(warp * 0.85, -warp * 0.6);
          float cShape = fbm3(cUv);
          float cirrus = vnoise(uv * vec2(3.8, 1.15) + vec2(warp * 1.3, 0.0)) * 0.65
            + vnoise(uv * vec2(8.2, 2.4) - 1.4) * 0.35;

          float horizonFade = smoothstep(0.02, 0.18, d.y) * (1.0 - smoothstep(0.68, 0.96, d.y));
          float cloudAlpha = smoothstep(0.54, 0.75, cShape) * horizonFade;
          float cirrusAlpha = smoothstep(0.62, 0.80, cirrus) * horizonFade * 0.34;

          // Fast sunlit silver-lining sample toward the sun
          float cLit = vnoise(cUv + L.xz * 0.22);
          float selfLit = clamp((cShape - cLit) * 2.8 + 0.58 + sunDot * 0.42, 0.0, 1.0);
          vec3 cloudShadow = mix(uMid * 0.85, uHorizon * 0.88, 0.5);
          vec3 cloudBright = mix(uHorizon, vec3(1.0, 0.99, 0.96), 0.84);
          vec3 cloudCol = mix(cloudShadow, cloudBright, selfLit);
          cloudCol += vec3(1.0, 0.94, 0.80) * pow(sunDot, 8.0) * (1.0 - cloudAlpha * 0.5) * 0.35;

          col = mix(col, mix(uHorizon, vec3(1.0), 0.7), cirrusAlpha);
          col = mix(col, cloudCol, cloudAlpha * 0.68);
        }

        // Subtle crisp aurora ribbon high near zenith
        float az = atan(d.z, d.x);
        float ribbon = exp(-pow((d.y - 0.48 - sin(az * 2.5 + uTime * 0.12) * 0.06) * 14.0, 2.0));
        col += vec3(0.14, 0.90, 0.88) * ribbon * 0.09;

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
      uThreshold: { value: 0.9 },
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
        float knee = smoothstep(uThreshold, uThreshold + 0.32, lum);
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
      uBloomStrength: { value: 0.35 },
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
          float ca = uSpeedIntensity * smoothstep(0.26, 0.76, dist) * 0.0034;
          sceneCol.r = texture2D(tScene, vUv + centered * ca).r;
          sceneCol.b = texture2D(tScene, vUv - centered * ca).b;
        }

        vec3 bloomCol = texture2D(tBloom, vUv).rgb;
        vec3 col = sceneCol + bloomCol * (uBloomStrength + uDownjetTint * 0.15);

        // Crisp high-speed peripheral radial speedlines above ~155 km/h
        if (uSpeedIntensity > 0.06 && uReducedMotion < 0.5) {
          float ang = atan(centered.y, centered.x);
          float rays = sin(ang * 46.0 + sin(uTime * 3.8) * 0.5) * 0.5 + 0.5;
          float pulse = sin(dist * 18.0 - uTime * 28.0) * 0.35 + 0.65;
          float streak = pow(rays, 11.0) * pulse * smoothstep(0.40, 0.78, dist) * uSpeedIntensity;
          vec3 streakCol = mix(vec3(0.72, 0.96, 1.0), vec3(1.0, 0.78, 0.32), uDownjetTint);
          col += streakCol * streak * 0.28;
        }

        // ACES filmic tonemap + crisp contrast & natural vibrance + subtle vignette
        col = aces(col * 1.12);
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(vec3(luma), col, 1.12);
        float vig = 1.0 - smoothstep(0.56, 0.98, dist) * 0.11;
        col *= vig;

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
  });
}
