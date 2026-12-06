// HDR post stack: bloom, then vignette + dither + ACES. Renderer stays on NoToneMapping.
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Vector2 } from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

const GRADE = {
  uniforms: {
    tDiffuse: { value: null as null },
  },
  vertexShader: /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`,
  fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;

// Fitted ACES filmic curve.
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

// Interleaved-gradient dither to break banding after the grade.
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
  vec3 hdr = texture2D(tDiffuse, vUv).rgb;
  vec2 q = vUv * 2.0 - 1.0;
  float vig = smoothstep(1.32, 0.22, length(q));
  hdr *= mix(0.48, 1.0, vig);
  vec3 ldr = aces(hdr);
  ldr += (ign(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(ldr, 1.0);
}
`,
};

// MSAA samples for the composer's buffers; the canvas's own antialias does not reach them.
const MSAA_SAMPLES = 4;

// Full-screen Frostbite-style grade after the 3D pass.
export function PostStack() {
  const { gl, scene, camera, size } = useThree();
  const bloomRef = useRef<InstanceType<typeof UnrealBloomPass> | null>(null);
  const composer = useMemo(() => {
    const c = new EffectComposer(gl);
    c.renderTarget1.samples = MSAA_SAMPLES;
    c.renderTarget2.samples = MSAA_SAMPLES;
    c.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new Vector2(size.width, size.height), 0.38, 0.42, 0.84);
    bloomRef.current = bloom;
    c.addPass(bloom);
    c.addPass(new ShaderPass(GRADE));
    return c;
  }, [gl, scene, camera, size.width, size.height]);

  useEffect(() => {
    composer.setSize(size.width, size.height);
    bloomRef.current?.setSize(size.width, size.height);
  }, [composer, size.width, size.height]);

  useEffect(() => () => composer.dispose(), [composer]);

  useFrame(() => {
    composer.render();
  }, 1);

  return null;
}
