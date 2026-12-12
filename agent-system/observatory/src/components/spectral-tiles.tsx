"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useSyncExternalStore, type CSSProperties, type RefObject } from "react";
import * as THREE from "three";
import { cn } from "../lib/utils";

export interface SpectralTilesHandle {
  replay: () => void;
}

export interface SpectralTilesProps {
  color?: string;
  glowColor?: string;
  backgroundColor?: string;
  grid?: number;
  gap?: number;
  thickness?: number;
  radius?: number;
  bevel?: number;
  density?: number;
  scatter?: number;
  heightVariance?: number;
  angle?: number;
  tilt?: number;
  perspective?: number;
  zoom?: number;
  lights?: number;
  lightIntensity?: number;
  lightSize?: number;
  edgeGlow?: number;
  rim?: number;
  frost?: number;
  grain?: number;
  fog?: number;
  speed?: number;
  interactive?: boolean;
  lift?: number;
  lean?: number;
  ripple?: boolean;
  intro?: boolean;
  seed?: number;
  className?: string;
  style?: CSSProperties;
  tileLayout?: RefObject<HTMLElement | null>;
}

interface Tile {
  x: number;
  z: number;
  base: number;
  link?: HTMLElement;
  seed: number;
  delay: number;
  lift: number;
  liftV: number;
  tiltX: number;
  tiltXV: number;
  tiltZ: number;
  tiltZV: number;
  wave: number;
}

const MAX_LIGHTS = 4;

const VERTEX = `
attribute float aSeed;
attribute float aLink;
attribute vec2 aState;
varying vec3 vLocal;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vCenter;
varying float vSeed;
varying float vLink;
varying vec2 vState;
void main() {
  mat4 world = modelMatrix * instanceMatrix;
  vec4 position4 = world * vec4(position, 1.0);
  vLocal = position;
  vWorld = position4.xyz;
  vNormal = normalize(mat3(world) * normal);
  vCenter = (world * vec4(0.0, 0.0, 0.0, 1.0)).xz;
  vSeed = aSeed;
  vLink = aLink;
  vState = aState;
  gl_Position = projectionMatrix * viewMatrix * position4;
}
`;

const FRAGMENT = `
precision highp float;
uniform vec3 uBase;
uniform vec3 uDeep;
uniform vec3 uMid;
uniform vec3 uBright;
uniform vec3 uGlow;
uniform vec3 uBackground;
uniform vec4 uLights[${MAX_LIGHTS}];
uniform int uCount;
uniform float uEdge;
uniform float uRim;
uniform float uFrost;
uniform float uGrain;
uniform float uFog;
uniform float uFogNear;
uniform float uFogFar;
uniform float uTick;
uniform float uPower;
uniform float uDark;
uniform float uThick;
uniform float uCorner;
varying vec3 vLocal;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vCenter;
varying float vSeed;
varying float vLink;
varying vec2 vState;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float field(vec2 q) {
  float total = 0.0;
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uCount) break;
    vec4 light = uLights[i];
    vec2 d = q - light.xy;
    total += light.w * exp(-dot(d, d) / (light.z * light.z));
  }
  return total;
}

float haze(vec2 q, float spread) {
  float total = 0.0;
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uCount) break;
    vec4 light = uLights[i];
    float r2 = light.z * light.z;
    float s2 = r2 + spread;
    vec2 d = q - light.xy;
    total += light.w * (r2 / s2) * exp(-dot(d, d) / s2);
  }
  return total;
}

float edgeGlow(vec2 q, vec4 walls) {
  vec4 d = max(vec4(0.5 - q.x, 0.5 + q.x, 0.5 - q.y, 0.5 + q.y), 0.0);
  return dot(walls, exp(-d * 7.0) * 0.46 + exp(-d * 2.6) * 0.4);
}

float roundedBox(vec2 q, float r) {
  vec2 a = abs(q) - vec2(0.5 - r);
  return length(max(a, 0.0)) + min(max(a.x, a.y), 0.0) - r;
}

vec3 toSRGB(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 D = normalize(vWorld - cameraPosition);
  vec3 V = -D;
  vec2 p = clamp(vLocal.xz, vec2(-0.5), vec2(0.5));
  vec2 c = vCenter;
  float raised = vState.x;

  vec4 walls = vec4(
    field(c + vec2(0.5, p.y)),
    field(c + vec2(-0.5, p.y)),
    field(c + vec2(p.x, 0.5)),
    field(c + vec2(p.x, -0.5))
  );

  float topW = smoothstep(0.965, 0.998, N.y);
  float sideW = 1.0 - smoothstep(0.12, 0.42, N.y);
  float bevelW = clamp(1.0 - topW - sideW, 0.0, 1.0);
  float facing = 1.0 - max(dot(N, V), 0.0);

  vec3 R = refract(D, vec3(0.0, 1.0, 0.0), 0.667);
  vec2 travel = R.xz / max(-R.y, 0.25);
  vec2 q = p + travel * uThick * 0.5;
  vec2 qb = p + travel * uThick;

  float smudge = noise(p * 0.95 + vSeed * 17.3) * 0.65 + noise(p * 2.1 - vSeed * 9.1) * 0.35;
  float cloud = mix(1.0, 0.45 + 0.85 * smoothstep(0.1, 0.9, smudge), uFrost);
  vec2 g = p * 64.0 + vSeed * 13.0;
  float fine = 1.0 - smoothstep(0.3, 0.9, length(fwidth(g)));
  float speckle = (noise(g) * 0.65 + noise(g * 2.3 + 7.3) * 0.35 - 0.5) * fine;
  float frost = cloud * (1.0 + speckle * 0.07 * uFrost);

  float body = haze(c + q, 0.3) * 0.45;
  float top = (edgeGlow(q, walls) * uEdge + body) * frost;

  float wall = roundedBox(qb, uCorner);
  float wallLight = edgeGlow(clamp(qb, vec2(-0.5), vec2(0.5)), walls) * uEdge + body;
  float seamWidth = max(fwidth(wall) * 1.25, 0.002);
  float seam = exp(-(wall * wall) / (seamWidth * seamWidth));
  float band = smoothstep(-seamWidth, seamWidth, wall);
  top = mix(top, wallLight * 1.05, band * 0.7) + seam * wallLight * uRim * 0.45;

  float edgeLight = edgeGlow(p, walls);
  float edgeTop = edgeLight * uEdge * 0.85 + body;
  float leak = edgeLight * edgeLight * 0.7 * uRim * (1.0 + 0.3 * facing);
  float below = clamp((uThick * 0.5 - vLocal.y) / uThick, 0.0, 1.0);
  float side = (edgeTop + leak * 1.2) * mix(1.0, 0.72, below);
  float up = max(N.y, 0.0);
  float lobe = exp(-pow((up - 0.68) / 0.24, 2.0));
  float bevel = (edgeTop * 1.12 + leak * 1.5) * (1.0 + 0.22 * lobe);
  float seat = 1.0 - 0.28 * exp(-pow((up - 0.955) / 0.03, 2.0));

  float I = (top * topW * (1.0 + raised * 0.45) + (bevel * bevelW + side * sideW) * (1.0 + raised * 1.8)) * seat * uPower;

  float t = 1.0 - exp(-pow(max(I, 0.0), 1.25));
  vec3 color = mix(uBase, uDeep, smoothstep(0.0, 0.25, t));
  color = mix(color, uMid, smoothstep(0.25, 0.5, t));
  color = mix(color, uBright, smoothstep(0.5, 0.72, t));
  color = mix(color, uGlow, smoothstep(0.72, 0.97, t));

  float depth = distance(cameraPosition, vWorld);
  float fog = smoothstep(uFogNear, uFogFar, depth) * uFog;
  color = mix(color, uBackground, fog);
  color = mix(uBackground, color, vState.y);

  // Clickable slabs need a visible boundary when the spectral lights drift away.
  if (vLink > 0.5) {
    float rimDistance = abs(roundedBox(p, uCorner));
    float rim = exp(-rimDistance * 45.0);
    float sheen = exp(-pow((p.y + p.x * 0.25 + 0.35) * 2.7, 2.0));
    vec3 readableGlass = mix(uBackground, uMid, 0.18 + sheen * 0.18);
    color = max(color, readableGlass);
    color = mix(color, uGlow, rim * (0.10 + 0.15 * raised));
  }

  vec3 display = toSRGB(color);
  float luma = dot(display, vec3(0.2126, 0.7152, 0.0722));
  float response = mix(0.45, smoothstep(0.0, 0.6, luma), uDark) * vState.y * (1.0 - fog);
  float speck = hash13(vec3(gl_FragCoord.xy, uTick)) + hash13(vec3(gl_FragCoord.yx + 41.7, uTick + 19.3)) - 1.0;
  display += speck * uGrain * 0.08 * response;
  display += (hash12(gl_FragCoord.xy * 1.7 + 0.5) - 0.5) / 255.0;

  gl_FragColor = vec4(display, 1.0);
}
`;

const FLOOR_VERTEX = `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FLOOR_FRAGMENT = `
precision highp float;
uniform vec3 uFloor;
uniform vec3 uBackground;
uniform float uFogNear;
uniform float uFogFar;
uniform float uPower;
varying vec3 vWorld;
void main() {
  float depth = distance(cameraPosition, vWorld);
  float fade = max(smoothstep(uFogNear, uFogFar, depth), 1.0 - uPower);
  vec3 c = clamp(mix(uFloor, uBackground, fade), 0.0, 1.0);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  gl_FragColor = vec4(c, 1.0);
}
`;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const finite = (value: number | undefined, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

const subscribeToMotion = (notify: () => void) => {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};

const readMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const random = (seed: number) => {
  let state = (Math.floor(seed * 2654435761) >>> 0) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 100000) / 100000;
  };
};

const slabGeometry = (corner: number, bevel: number, thickness: number) => {
  const half = 0.5;
  const rb = clamp(bevel, 0.002, Math.min(thickness / 2, corner, 0.2));
  const rc = Math.max(corner, rb);
  const inner = half - rb;
  const arc = Math.max(0, rc - rb);
  const steps = 8;
  const outline: [number, number, number, number][] = [];
  const quadrants: [number, number, number][] = [
    [1, 1, 0],
    [-1, 1, Math.PI / 2],
    [-1, -1, Math.PI],
    [1, -1, (Math.PI * 3) / 2],
  ];
  for (const [sx, sz, start] of quadrants) {
    const cx = sx * (inner - arc);
    const cz = sz * (inner - arc);
    for (let k = 0; k <= steps; k += 1) {
      const a = start + (k / steps) * (Math.PI / 2);
      outline.push([cx + Math.cos(a) * arc, cz + Math.sin(a) * arc, Math.cos(a), Math.sin(a)]);
    }
  }
  const rings: [number, number, number, number][] = [];
  const arcSteps = 5;
  const lower = -(thickness / 2 - rb);
  const upper = thickness / 2 - rb;
  for (let k = 0; k <= arcSteps; k += 1) {
    const theta = -Math.PI / 2 + (k / arcSteps) * (Math.PI / 2);
    rings.push([rb * Math.cos(theta), lower + rb * Math.sin(theta), Math.cos(theta), Math.sin(theta)]);
  }
  for (let k = 0; k <= arcSteps; k += 1) {
    const theta = (k / arcSteps) * (Math.PI / 2);
    rings.push([rb * Math.cos(theta), upper + rb * Math.sin(theta), Math.cos(theta), Math.sin(theta)]);
  }
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const count = outline.length;
  for (const [x, z, nx, nz] of outline) {
    for (const [out, y, ch, sh] of rings) {
      positions.push(x + nx * out, y, z + nz * out);
      normals.push(nx * ch, sh, nz * ch);
    }
  }
  const ringCount = rings.length;
  const at = (i: number, k: number) => (i % count) * ringCount + k;
  const push = (a: number, b: number, c: number) => {
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const ux = positions[b * 3] - ax;
    const uy = positions[b * 3 + 1] - ay;
    const uz = positions[b * 3 + 2] - az;
    const vx = positions[c * 3] - ax;
    const vy = positions[c * 3 + 1] - ay;
    const vz = positions[c * 3 + 2] - az;
    const fx = uy * vz - uz * vy;
    const fy = uz * vx - ux * vz;
    const fz = ux * vy - uy * vx;
    const nx = normals[a * 3] + normals[b * 3] + normals[c * 3];
    const ny = normals[a * 3 + 1] + normals[b * 3 + 1] + normals[c * 3 + 1];
    const nz = normals[a * 3 + 2] + normals[b * 3 + 2] + normals[c * 3 + 2];
    if (fx * nx + fy * ny + fz * nz >= 0) indices.push(a, b, c);
    else indices.push(a, c, b);
  };
  for (let i = 0; i < count; i += 1) {
    for (let k = 0; k < ringCount - 1; k += 1) {
      push(at(i, k), at(i + 1, k), at(i + 1, k + 1));
      push(at(i, k), at(i + 1, k + 1), at(i, k + 1));
    }
  }
  const topCenter = positions.length / 3;
  positions.push(0, thickness / 2, 0);
  normals.push(0, 1, 0);
  const bottomCenter = positions.length / 3;
  positions.push(0, -thickness / 2, 0);
  normals.push(0, -1, 0);
  for (let i = 0; i < count; i += 1) {
    push(topCenter, at(i, ringCount - 1), at(i + 1, ringCount - 1));
    push(bottomCenter, at(i, 0), at(i + 1, 0));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
};

const linear = (hex: string, fallback: string) => {
  const color = new THREE.Color();
  try {
    color.set(hex);
  } catch {
    color.set(fallback);
  }
  return color;
};

const luminanceOf = (color: THREE.Color) => 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;

const SpectralTiles = forwardRef<SpectralTilesHandle, SpectralTilesProps>(function SpectralTiles(
  {
    color = "#375A9C",
    glowColor = "#E1EBFD",
    backgroundColor = "#000000",
    grid = 16,
    gap = 0.06,
    thickness = 0.12,
    radius = 0.07,
    bevel = 0.025,
    density = 0.94,
    scatter = 0.9,
    heightVariance = 0.08,
    angle = 45,
    tilt = 44,
    perspective = 24,
    zoom = 1,
    lights = 4,
    lightIntensity = 1,
    lightSize = 1,
    edgeGlow = 1,
    rim = 1,
    frost = 0.5,
    grain = 0.3,
    fog = 0.7,
    speed = 1,
    interactive = true,
    lift = 1,
    lean = 1,
    ripple = true,
    intro = true,
    seed = 7,
    className,
    style,
    tileLayout,
  },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const replayRef = useRef<() => void>(() => {});
  const syncRef = useRef<() => void>(() => {});
  const playedRef = useRef(false);
  const reduced = useSyncExternalStore(subscribeToMotion, readMotion, () => false);
  const settingsRef = useRef({
    color,
    glowColor,
    backgroundColor,
    angle,
    tilt,
    perspective,
    zoom,
    lights,
    lightIntensity,
    lightSize,
    edgeGlow,
    rim,
    frost,
    grain,
    fog,
    speed,
    interactive,
    lift,
    lean,
    ripple,
    intro,
  });
  const cells = clamp(Math.round(finite(grid, 16)), 4, 40);
  const shape = `${cells}|${finite(gap, 0.06)}|${finite(thickness, 0.12)}|${finite(radius, 0.07)}|${finite(bevel, 0.025)}|${finite(density, 0.94)}|${finite(scatter, 0.9)}|${finite(heightVariance, 0.08)}|${finite(seed, 7)}`;

  useEffect(() => {
    settingsRef.current = {
      color,
      glowColor,
      backgroundColor,
      angle,
      tilt,
      perspective,
      zoom,
      lights,
      lightIntensity,
      lightSize,
      edgeGlow,
      rim,
      frost,
      grain,
      fog,
      speed,
      interactive,
      lift,
      lean,
      ripple,
      intro,
    };
  });

  useImperativeHandle(ref, () => ({ replay: () => replayRef.current() }), []);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!root || !canvas) return;
    const doc = root.ownerDocument;
    const viewport = doc.defaultView ?? window;
    const [cellText, gapText, thickText, radiusText, bevelText, densityText, scatterText, varianceText, seedText] = shape.split("|");
    const count = Number(cellText);
    const spacing = 1 + clamp(Number(gapText), 0, 0.5);
    const slab = clamp(Number(thickText), 0.02, 0.4);
    const corner = clamp(Number(radiusText), 0, 0.5);
    const edge = clamp(Number(bevelText), 0.002, 0.2);
    const fill = clamp(Number(densityText), 0.2, 1);
    const drift = clamp(Number(scatterText), 0, 1) * (spacing - 1) * 0.48;
    const nudge = random(Number(seedText) + 0.25);
    const variance = clamp(Number(varianceText), 0, 0.5);
    const rand = random(Number(seedText) + 0.5);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    } catch {
      return;
    }
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

    const scene = new THREE.Scene();
    const layout = tileLayout?.current;
    const links = layout ? [...layout.querySelectorAll<HTMLElement>("[data-spectral-tile]")] : [];
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
    const geometry = slabGeometry(corner, edge, slab);

    // Reserve a continuous block of the original floor for the Settings links.
    // Unlabelled slabs stay in the same scene and continue the floor to its edges.
    const columns = Math.min(3, count);
    const rows = Math.ceil(links.length / columns);
    const firstColumn = Math.floor((count - columns) / 2);
    const firstRow = Math.floor((count - rows) / 2);
    const offset = ((count - 1) * spacing) / 2;
    const tiles: Tile[] = [];
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        const inLinkBlock = col >= firstColumn && col < firstColumn + columns && row >= firstRow && row < firstRow + rows;
        const link = inLinkBlock ? links[(row - firstRow) * columns + col - firstColumn] : undefined;
        const keep = rand() < fill;
        const jitter = rand();
        const nx = (nudge() * 2 - 1) * drift;
        const nz = (nudge() * 2 - 1) * drift;
        if (!keep && !link) continue;
        tiles.push({
          x: col * spacing - offset + nx, z: row * spacing - offset + nz,
          base: -jitter * variance, link, seed: rand() * 10, delay: 0,
          lift: 0, liftV: 0, tiltX: 0, tiltXV: 0, tiltZ: 0, tiltZV: 0, wave: -1,
        });
      }
    }
    const linkedTiles = tiles.filter(tile => tile.link);

    const uniforms = {
      uBase: { value: new THREE.Color() },
      uDeep: { value: new THREE.Color() },
      uMid: { value: new THREE.Color() },
      uBright: { value: new THREE.Color() },
      uGlow: { value: new THREE.Color() },
      uBackground: { value: new THREE.Color() },
      uLights: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector4()) },
      uCount: { value: 3 },
      uEdge: { value: 1 },
      uRim: { value: 1 },
      uFrost: { value: 0.6 },
      uGrain: { value: 0.3 },
      uFog: { value: 0.7 },
      uFogNear: { value: 4 },
      uFogFar: { value: 14 },
      uTick: { value: 0 },
      uPower: { value: 1 },
      uDark: { value: 1 },
      uThick: { value: slab },
      uCorner: { value: Math.max(corner, clamp(edge, 0.002, Math.min(slab / 2, corner, 0.2))) },
    };
    const material = new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms });
    const mesh = new THREE.InstancedMesh(geometry, material, tiles.length);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    const seeds = new Float32Array(tiles.length);
    const interactiveFaces = new Float32Array(tiles.length);
    const states = new Float32Array(tiles.length * 2);
    tiles.forEach((tile, index) => {
      seeds[index] = tile.seed;
      interactiveFaces[index] = tile.link ? 1 : 0;
      states[index * 2 + 1] = 1;
    });
    const stateAttribute = new THREE.InstancedBufferAttribute(states, 2);
    stateAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seeds, 1));
    geometry.setAttribute("aLink", new THREE.InstancedBufferAttribute(interactiveFaces, 1));
    geometry.setAttribute("aState", stateAttribute);
    scene.add(mesh);

    const floorGeometry = new THREE.PlaneGeometry(count * spacing + 8, count * spacing + 8).rotateX(-Math.PI / 2);
    const floorMaterial = new THREE.ShaderMaterial({
      vertexShader: FLOOR_VERTEX,
      fragmentShader: FLOOR_FRAGMENT,
      uniforms: {
        uFloor: { value: new THREE.Color() },
        uBackground: uniforms.uBackground,
        uFogNear: uniforms.uFogNear,
        uFogFar: uniforms.uFogFar,
        uPower: uniforms.uPower,
      },
    });
    const floor = new THREE.Mesh(floorGeometry, floorMaterial);
    floor.position.y = -slab / 2 - variance - 0.01;
    floor.visible = false;
    scene.add(floor);

    const target = new THREE.Vector3(0, 0, 0);
    const right = new THREE.Vector2(1, 0);
    const toward = new THREE.Vector2(0, 1);
    const raycaster = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3(1, 1, 1);
    const pointer = { x: 0, z: 0, active: false, strength: 0 };
    const waves: { x: number; z: number; start: number; id: number }[] = [];
    let waveId = 0;
    let cssW = 1;
    let cssH = 1;
    let time = 0;
    let grainClock = 0;
    let introClock = 0;
    let introActive = false;
    let introQueued = intro && !reduced && !playedRef.current;
    let raf = 0;
    let ticking = false;
    let last = 0;
    let visible = true;
    let disposed = false;

    const projected = new THREE.Vector3();
    const framing = new THREE.Matrix4();
    const localCorners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const;

    const fitLinkedTiles = () => {
      let left = Infinity, rightEdge = -Infinity, bottom = Infinity, top = -Infinity;
      camera.updateMatrixWorld(true);
      for (const tile of linkedTiles) {
        // Include the stock rise-in, hover and ripple travel in the framing.
        const heights = reduced ? [slab / 2] : [slab / 2 - 0.55, slab / 2 + 0.29];
        for (const y of heights) {
          for (const [x, z] of localCorners) {
            projected.set(tile.x + x, tile.base + y, tile.z + z).project(camera);
            left = Math.min(left, projected.x);
            rightEdge = Math.max(rightEdge, projected.x);
            bottom = Math.min(bottom, projected.y);
            top = Math.max(top, projected.y);
          }
        }
      }
      const inset = cssW < 550 ? 10 : 32;
      const fit = Math.min((2 - 4 * inset / cssW) / (rightEdge - left), (2 - 4 * inset / cssH) / (top - bottom));
      // Reframe the projection while keeping the stock camera and depth foreshortening.
      framing.set(fit, 0, 0, -(left + rightEdge) * fit / 2, 0, fit, 0, -(top + bottom) * fit / 2, 0, 0, 1, 0, 0, 0, 0, 1);
      camera.projectionMatrix.premultiply(framing);
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    };

    const place = () => {
      const settings = settingsRef.current;
      const yaw = THREE.MathUtils.degToRad(finite(settings.angle, 45));
      const pitch = THREE.MathUtils.degToRad(clamp(finite(settings.tilt, 44), 8, 85));
      camera.fov = clamp(finite(settings.perspective, 24), 10, 80);
      const distance = (6.9 * (24 / camera.fov) ** 0.9) / clamp(finite(settings.zoom, 1), 0.3, 4);
      if (linkedTiles.length) target.set(0, 0, 0);
      else target.set(-Math.sin(yaw) * spacing * Math.SQRT2, 0, -Math.cos(yaw) * spacing * Math.SQRT2);
      camera.position.set(target.x + Math.sin(yaw) * Math.cos(pitch) * distance, Math.sin(pitch) * distance, target.z + Math.cos(yaw) * Math.cos(pitch) * distance);
      camera.lookAt(target);
      camera.aspect = cssW / cssH;
      camera.updateProjectionMatrix();
      if (linkedTiles.length) fitLinkedTiles();
      right.set(Math.cos(yaw), -Math.sin(yaw));
      toward.set(Math.sin(yaw), Math.cos(yaw));
      uniforms.uFogNear.value = distance * 0.98;
      uniforms.uFogFar.value = distance * 1.5;
      anchor();
    };

    const paint = () => {
      const settings = settingsRef.current;
      const background = linear(settings.backgroundColor, "#000000");
      const tint = linear(settings.color, "#3A5CBA");
      const glow = linear(settings.glowColor, "#D7E4FF");
      const dark = luminanceOf(background) < 0.2;
      uniforms.uBackground.value.copy(background);
      uniforms.uDark.value = dark ? 1 : 0;
      floor.visible = !dark;
      floorMaterial.uniforms.uFloor.value.copy(background).lerp(tint, 0.06).multiplyScalar(0.84);
      const deep = new THREE.Color(Math.pow(tint.r, 1.6) * 0.55, Math.pow(tint.g, 1.6) * 0.55, Math.pow(tint.b, 1.6) * 0.55);
      const bright = new THREE.Color(Math.min(1, tint.r * 2.6), Math.min(1, tint.g * 2.6), Math.min(1, tint.b * 2.6)).lerp(glow, 0.2);
      if (dark) {
        uniforms.uBase.value.copy(background);
        uniforms.uDeep.value.copy(deep).lerp(background, 0.15);
        uniforms.uMid.value.copy(tint);
        uniforms.uBright.value.copy(bright);
        uniforms.uGlow.value.copy(glow);
      } else {
        uniforms.uBase.value.copy(background).lerp(tint, 0.04).multiplyScalar(0.93);
        uniforms.uDeep.value.copy(background).lerp(tint, 0.14).multiplyScalar(0.96);
        uniforms.uMid.value.copy(background).lerp(tint, 0.3);
        uniforms.uBright.value.copy(background).lerp(tint, 0.48);
        uniforms.uGlow.value.copy(background).lerp(tint, 0.62).lerp(glow, 0.12);
      }
      uniforms.uEdge.value = clamp(finite(settings.edgeGlow, 1), 0, 4);
      uniforms.uRim.value = clamp(finite(settings.rim, 1), 0, 4);
      uniforms.uFrost.value = clamp(finite(settings.frost, 0.6), 0, 1);
      uniforms.uGrain.value = clamp(finite(settings.grain, 0.3), 0, 1);
      uniforms.uFog.value = clamp(finite(settings.fog, 0.7), 0, 1);
      uniforms.uCount.value = clamp(Math.round(finite(settings.lights, 3)), 1, MAX_LIGHTS);
    };

    const PATHS = [
      { sx: 0.62, sy: 0.43, ax: 0.45, az: 0.3, fx: 0.071, fz: 0.053, px: 0.3, pz: 1.7, r: 0.5, w: 1.28 },
      { sx: 0.29, sy: 0.72, ax: 0.4, az: 0.3, fx: 0.047, fz: 0.061, px: 2.1, pz: 0.4, r: 0.48, w: 1.31 },
      { sx: 0.8, sy: 0.95, ax: 0.45, az: 0.35, fx: 0.058, fz: 0.043, px: 4.0, pz: 2.9, r: 0.58, w: 1.16 },
      { sx: 0.93, sy: 0.6, ax: 0.5, az: 0.35, fx: 0.039, fz: 0.051, px: 5.2, pz: 3.6, r: 0.55, w: 0.9 },
    ];
    const anchors = PATHS.map(() => new THREE.Vector2());
    const anchorRay = new THREE.Raycaster();
    const anchorHit = new THREE.Vector3();

    const anchor = () => {
      camera.updateMatrixWorld(true);
      PATHS.forEach((path, index) => {
        anchorRay.setFromCamera(new THREE.Vector2(path.sx * 2 - 1, -(path.sy * 2 - 1)), camera);
        if (anchorRay.ray.intersectPlane(plane, anchorHit)) anchors[index].set(anchorHit.x, anchorHit.z);
        else anchors[index].set(target.x, target.z);
      });
    };

    const updateLights = () => {
      const settings = settingsRef.current;
      const size = clamp(finite(settings.lightSize, 1), 0.2, 4);
      const strength = clamp(finite(settings.lightIntensity, 1), 0, 4);
      PATHS.forEach((path, index) => {
        const u = (Math.sin(time * path.fx * Math.PI * 2 + path.px) - Math.sin(path.px)) * path.ax * 0.7;
        const v = (Math.sin(time * path.fz * Math.PI * 2 + path.pz) - Math.sin(path.pz)) * path.az * 0.7;
        const x = anchors[index].x + right.x * u + toward.x * v;
        const z = anchors[index].y + right.y * u + toward.y * v;
        const breathe = 1 + 0.14 * (Math.sin(time * 0.21 * Math.PI * 2 + index * 1.7) - Math.sin(index * 1.7));
        uniforms.uLights.value[index].set(x, z, path.r * size, path.w * strength * breathe);
      });
    };

    const projectIntoScene = (x: number, z: number) => {
      projected.set(x, slab / 2, z).applyMatrix4(matrix).project(camera);
      return [(1 + projected.x) * cssW / 2, (1 - projected.y) * cssH / 2];
    };

    const alignedLinks = new Set<HTMLElement>();
    const alignLink = (link: HTMLElement) => {
      const points = localCorners.map(([x, z]) => projectIntoScene(x, z));
      const left = Math.min(...points.map(point => point[0]));
      const top = Math.min(...points.map(point => point[1]));
      const width = Math.max(...points.map(point => point[0])) - left;
      const height = Math.max(...points.map(point => point[1])) - top;
      const [centerX, centerY] = projectIntoScene(0, 0);
      if (![left, top, width, height, centerX, centerY].every(Number.isFinite) ||
          width < 12 || height < 12 || left >= cssW || top >= cssH || left + width <= 0 || top + height <= 0) {
        alignedLinks.delete(link);
        return;
      }
      alignedLinks.add(link);
      const css = link.style;
      css.setProperty("--tile-left", left.toFixed(2) + "px");
      css.setProperty("--tile-top", top.toFixed(2) + "px");
      css.setProperty("--tile-width", width.toFixed(2) + "px");
      css.setProperty("--tile-height", height.toFixed(2) + "px");
      css.setProperty("--tile-label-x", (centerX - left).toFixed(2) + "px");
      css.setProperty("--tile-label-y", (centerY - top).toFixed(2) + "px");
      css.setProperty("--tile-font", clamp(width * 0.105, 10, 18).toFixed(1) + "px");
      const vertices = points.map(([x, y]) => (x - left).toFixed(2) + "px " + (y - top).toFixed(2) + "px");
      css.setProperty("--tile-face", "polygon(" + vertices.join(",") + ")");
    };

    const resize = () => {
      cssW = Math.max(1, root.clientWidth);
      cssH = Math.max(1, root.clientHeight);
      renderer.setPixelRatio(Math.min(1.75, viewport.devicePixelRatio || 1));
      renderer.setSize(cssW, cssH, false);
      place();
    };

    const scheduleIntro = () => {
      tiles.forEach((tile, index) => {
        const v = tile.x * toward.x + tile.z * toward.y;
        const u = tile.x * right.x + tile.z * right.y;
        tile.delay = clamp((4 - v) * 0.11 + Math.abs(u) * 0.03 + ((index * 7919) % 97) / 97 * 0.12, 0, 2.4);
      });
    };

    const step = (dt: number) => {
      const settings = settingsRef.current;
      const rate = clamp(finite(settings.speed, 1), 0, 4);
      if (!reduced) time += dt * rate;
      grainClock += dt;
      updateLights();
      const liftScale = clamp(finite(settings.lift, 1), 0, 3);
      const leanScale = clamp(finite(settings.lean, 1), 0, 3);
      const canInteract = settings.interactive && !reduced;
      pointer.strength += ((pointer.active && canInteract ? 1 : 0) - pointer.strength) * (1 - Math.exp(-dt * 6));
      if (introActive) introClock += dt;
      let introDone = true;
      let moving = false;
      const now = time;
      tiles.forEach((tile, index) => {
        let reveal = 1;
        let rise = 0;
        if (introActive || introQueued) {
          const t = clamp((introClock - tile.delay) / 1.1, 0, 1);
          const eased = 1 - Math.pow(1 - t, 3);
          reveal = eased;
          rise = -(1 - eased) * 0.55;
          if (t < 1) introDone = false;
        }
        let goalLift = 0;
        let goalX = 0;
        let goalZ = 0;
        if (pointer.strength > 0.001) {
          const dx = pointer.x - tile.x;
          const dz = pointer.z - tile.z;
          const dist = Math.hypot(dx, dz);
          const influence = Math.exp(-(dist * dist) / 2.2) * pointer.strength;
          goalLift = 0.16 * liftScale * influence;
          const leanAmount = 0.16 * leanScale * influence * clamp(dist / 0.9, 0, 1);
          if (dist > 1e-4) {
            goalX = (dz / dist) * leanAmount;
            goalZ = (-dx / dist) * leanAmount;
          }
        }
        for (const wave of waves) {
          if (wave.id <= tile.wave) continue;
          const dist = Math.hypot(tile.x - wave.x, tile.z - wave.z);
          if ((now - wave.start) * 4.2 >= dist) {
            tile.wave = wave.id;
            tile.liftV += 1.1 * liftScale * Math.exp(-dist * 0.18);
          }
        }
        const k = 70;
        const damp = 2 * Math.sqrt(k) * 0.55;
        tile.liftV += (k * (goalLift - tile.lift) - damp * tile.liftV) * dt;
        tile.lift += tile.liftV * dt;
        tile.tiltXV += (k * (goalX - tile.tiltX) - damp * tile.tiltXV) * dt;
        tile.tiltX += tile.tiltXV * dt;
        tile.tiltZV += (k * (goalZ - tile.tiltZ) - damp * tile.tiltZV) * dt;
        tile.tiltZ += tile.tiltZV * dt;
        if (Math.abs(tile.liftV) + Math.abs(tile.tiltXV) + Math.abs(tile.tiltZV) > 0.002 || Math.abs(goalLift - tile.lift) > 0.0015) moving = true;
        position.set(tile.x, tile.base + rise + tile.lift, tile.z);
        euler.set(tile.tiltX, 0, tile.tiltZ);
        quaternion.setFromEuler(euler);
        matrix.compose(position, quaternion, scale);
        mesh.setMatrixAt(index, matrix);
        if (tile.link) alignLink(tile.link);
        states[index * 2] = Math.max(0, tile.lift) * 3;
        states[index * 2 + 1] = reveal * (layout && !tile.link ? 0.34 : 1);
      });
      if (introActive && introDone) introActive = false;
      uniforms.uPower.value = introActive || introQueued ? clamp(introClock / 1.6, 0, 1) : 1;
      for (let w = waves.length - 1; w >= 0; w -= 1) {
        if ((now - waves[w].start) * 4.2 > count * spacing * 1.5) waves.splice(w, 1);
      }
      mesh.instanceMatrix.needsUpdate = true;
      stateAttribute.needsUpdate = true;
      uniforms.uTick.value = Math.floor(grainClock * 24) % 1000;
      return moving || introActive;
    };

    const render = () => {
      if (renderer.getContext().isContextLost()) return;
      renderer.render(scene, camera);
      if (layout && links.length && alignedLinks.size === links.length) root.dataset.spectralReady = "";
      else delete root.dataset.spectralReady;
    };

    const tick = (stamp: number) => {
      raf = 0;
      ticking = true;
      const dt = Math.min(0.05, last ? (stamp - last) / 1000 : 1 / 60);
      last = stamp;
      step(dt);
      render();
      ticking = false;
      if (visible && !doc.hidden && !disposed && !reduced) raf = viewport.requestAnimationFrame(tick);
      else last = 0;
    };

    const wake = () => {
      if (raf || ticking || disposed) return;
      if (!visible || doc.hidden || reduced) {
        step(1 / 60);
        render();
        return;
      }
      raf = viewport.requestAnimationFrame(tick);
    };

    const locate = (clientX: number, clientY: number) => {
      const rect = root.getBoundingClientRect();
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return false;
      const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -(((clientY - rect.top) / rect.height) * 2 - 1));
      raycaster.setFromCamera(ndc, camera);
      if (!raycaster.ray.intersectPlane(plane, hit)) return false;
      pointer.x = hit.x;
      pointer.z = hit.z;
      return true;
    };

    const onMove = (event: PointerEvent) => {
      pointer.active = locate(event.clientX, event.clientY);
      if (pointer.active) wake();
    };
    const onLeave = () => {
      pointer.active = false;
    };
    const onDown = (event: PointerEvent) => {
      const settings = settingsRef.current;
      if (!settings.interactive || !settings.ripple || reduced) return;
      if (!locate(event.clientX, event.clientY)) return;
      waveId += 1;
      waves.push({ x: pointer.x, z: pointer.z, start: time, id: waveId });
      if (waves.length > 4) waves.shift();
      wake();
    };

    const startIntro = () => {
      if (!introQueued || !visible) return;
      introQueued = false;
      playedRef.current = true;
      introActive = true;
      introClock = 0;
      scheduleIntro();
      wake();
    };

    replayRef.current = () => {
      if (reduced) return;
      introQueued = true;
      introActive = false;
      introClock = 0;
      playedRef.current = false;
      startIntro();
    };
    syncRef.current = () => {
      paint();
      place();
      if (introActive) scheduleIntro();
      wake();
    };

    paint();
    resize();
    scheduleIntro();
    step(0);
    render();

    const observer = new ResizeObserver(() => {
      resize();
      step(0);
      render();
    });
    observer.observe(root);
    const onContextLost = () => { delete root.dataset.spectralReady; };
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", wake);
    const sight = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible) {
        startIntro();
        wake();
      }
    });
    sight.observe(root);
    const onVisibility = () => wake();
    doc.addEventListener("visibilitychange", onVisibility);
    doc.addEventListener("pointermove", onMove, { passive: true });
    doc.addEventListener("pointerdown", onDown, { passive: true });
    doc.documentElement.addEventListener("pointerleave", onLeave);
    wake();

    return () => {
      disposed = true;
      viewport.cancelAnimationFrame(raf);
      observer.disconnect();
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", wake);
      delete root.dataset.spectralReady;
      sight.disconnect();
      doc.removeEventListener("visibilitychange", onVisibility);
      doc.removeEventListener("pointermove", onMove);
      doc.removeEventListener("pointerdown", onDown);
      doc.documentElement.removeEventListener("pointerleave", onLeave);
      replayRef.current = () => {};
      syncRef.current = () => {};
      geometry.dispose();
      material.dispose();
      mesh.dispose();
      floorGeometry.dispose();
      floorMaterial.dispose();
      renderer.dispose();
      if (layout) renderer.forceContextLoss();
    };
  }, [intro, reduced, shape, tileLayout]);

  useEffect(() => {
    syncRef.current();
  }, [color, glowColor, backgroundColor, angle, tilt, perspective, zoom, lights, edgeGlow, rim, frost, grain, fog]);

  return (
    <div ref={rootRef} className={cn("relative h-full w-full overflow-hidden", className)} style={{ background: backgroundColor, ...style }}>
      <canvas ref={canvasRef} aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }} />
    </div>
  );
});

SpectralTiles.displayName = "SpectralTiles";

export { SpectralTiles };
export default SpectralTiles;
