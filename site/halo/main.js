import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { halo } from "./hull.js";

const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(50, 1, 0.05, 1200);
const renderer = new T.WebGLRenderer({ antialias: true });
document.body.append(renderer.domElement);
const controls = new OrbitControls(camera, renderer.domElement);
const ship = halo();
scene.add(ship);
ship.position.set(0, 13.56, -54);

controls.minDistance = 3;
controls.maxDistance = 55;
const loader = new T.TextureLoader();
const sky = await loader.loadAsync("./sky.jpg");
sky.colorSpace = T.SRGBColorSpace;
sky.wrapS = T.RepeatWrapping;
// Project the nearby clouds onto a finite shell. The horizon fades into
// the infinitely distant star field. At the initial eye the UVs are unchanged.
const home = new T.Vector3(0, 4, 0);
const eye = new T.Vector3();
const background = new T.ShaderMaterial({
  side: T.BackSide,
  depthWrite: false,
  uniforms: { panorama: { value: sky }, eye: { value: eye } },
  vertexShader: `
    varying vec3 ray;
    void main() {
      ray = position;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: `
    varying vec3 ray;
    uniform sampler2D panorama;
    uniform vec3 eye;
    void main() {
      vec3 d = normalize(ray);
      vec3 offset = eye * smoothstep(0.15, 0.52, -d.y) / 310.0;
      float b = dot(d, offset);
      vec3 p = offset + d * (sqrt(1.0 - dot(offset, offset) + b*b) - b);
      vec2 uv = vec2(atan(p.x, -p.z) / 6.2831853, asin(clamp(p.y,-1.,1.)) / 3.14159265) + .5;
      vec2 dx = dFdx(uv), dy = dFdy(uv);
      dx.x -= round(dx.x);
      dy.x -= round(dy.x);
      gl_FragColor = textureGrad(panorama, uv, dx, dy);
      #include <colorspace_fragment>
    }`,
});
const dome = new T.Mesh(new T.SphereGeometry(800, 192, 96), background);
scene.add(dome);
const sun = new T.DirectionalLight(0xffdfbf, 3.9);
sun.position.set(13, 14, -9);
sun.target.position.set(0, 0, -1);
scene.add(sun, sun.target);
scene.add(new T.HemisphereLight(0xd5edff, 0xb0a4a0, 1.06));

function draw() {
  const dist = camera.position.distanceTo(ship.position),
    blend = T.MathUtils.smoothstep(dist, 14, 54);
  // Ease out the off-axis composition when dollying in for inspection.
  const q = camera.quaternion.clone();
  camera.rotateX(-0.1752 * blend);
  camera.updateProjectionMatrix();
  camera.projectionMatrix.elements[9] = -0.033 * blend;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  eye.subVectors(camera.position, home).clampLength(0, 150);
  dome.position.copy(camera.position);
  renderer.render(scene, camera);
  camera.quaternion.copy(q);
}
function resize() {
  camera.aspect = innerWidth / innerHeight;
  camera.fov = 51.96;
  renderer.setPixelRatio(Math.min(2, devicePixelRatio * 1.4));
  renderer.setSize(innerWidth, innerHeight);
  draw();
}
function reset() {
  setOrbit(false);
  controls.target.copy(ship.position);
  camera.position.copy(home);
  controls.update();
  draw();
}
controls.autoRotateSpeed = 0.25; // four minutes per orbit
let previous;
function orbit(time) {
  if (previous !== undefined)
    controls.update(Math.min((time - previous) / 1000, 0.1));
  previous = time;
}
function setOrbit(enabled) {
  controls.autoRotate = enabled;
  previous = undefined;
  renderer.setAnimationLoop(enabled ? orbit : null);
}
controls.addEventListener("change", draw);
controls.addEventListener("start", () => setOrbit(false));
addEventListener("resize", resize);
addEventListener("dblclick", reset);
addEventListener("keydown", (e) => {
  if (e.repeat) return;
  if (e.code === "Space") setOrbit(!controls.autoRotate);
  if (["r", "R", "Home"].includes(e.key)) reset();
});
reset();
resize();
setOrbit(!matchMedia("(prefers-reduced-motion: reduce)").matches);
