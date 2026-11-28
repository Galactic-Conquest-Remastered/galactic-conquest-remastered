// Space light probe for hull PBR: cool sky fill, warm sun lobe on the map sun, dim warm bounce from below, blue backlight.
import {
  BackSide,
  Mesh,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  type Texture,
  type Vector3,
  type WebGLRenderer,
} from "three";

const PROBE_VERT = /* glsl */ `
varying vec3 vDir;

void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const PROBE_FRAG = /* glsl */ `
uniform vec3 uSun;
varying vec3 vDir;

void main() {
  vec3 d = normalize(vDir);
  vec3 sky = mix(vec3(0.11, 0.095, 0.08), vec3(0.15, 0.18, 0.24), smoothstep(-0.5, 0.7, d.y));
  float s = max(dot(d, uSun), 0.0);
  vec3 sun = vec3(1.0, 0.93, 0.82) * (pow(s, 48.0) * 5.0 + pow(s, 4.0) * 0.45);
  float back = max(dot(d, -uSun), 0.0);
  vec3 rim = vec3(0.12, 0.17, 0.28) * pow(back, 3.0);
  gl_FragColor = vec4(sky + sun + rim, 1.0);
}
`;

/** Builds the prefiltered environment the hulls light from. */
export class SpaceEnvironment {
  /** Prefiltered cube texture for `scene.environment`; dispose it with the renderer's lifetime. */
  static build(gl: WebGLRenderer, sunDir: Vector3): Texture {
    const scene = new Scene();
    const geometry = new SphereGeometry(10, 64, 32);
    const material = new ShaderMaterial({
      vertexShader: PROBE_VERT,
      fragmentShader: PROBE_FRAG,
      uniforms: { uSun: { value: sunDir.clone().normalize() } },
      side: BackSide,
      depthWrite: false,
    });
    scene.add(new Mesh(geometry, material));
    const pmrem = new PMREMGenerator(gl);
    const target = pmrem.fromScene(scene, 0, 0.1, 100);
    pmrem.dispose();
    geometry.dispose();
    material.dispose();
    return target.texture;
  }
}
