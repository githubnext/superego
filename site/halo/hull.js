import * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

export function halo() {
  const group = new T.Group(),
    tau = 2 * Math.PI;
  const metal = (color, emissive) =>
    new T.MeshStandardMaterial({
      color,
      emissive,
      roughness: 0.4,
      metalness: 0.22,
      side: T.DoubleSide,
    });
  const accent = metal(0xe0cfc0, 0x938072),
    shell = metal(0xeadacf, 0x988678),
    trim = metal(0xac9887, 0x766456),
    seam = metal(0x615456, 0x423c39);
  const light = new T.MeshBasicMaterial({
    color: 0xfff8e8,
    side: T.DoubleSide,
  });
  // Revolve a chamfered structural core, then fit individually spaced ceramic skins.
  function turn(points, material, n = 512, start = 0, length = tau) {
    const geo = new T.LatheGeometry(
      points.map((p) => new T.Vector2(...p)),
      n,
      start,
      length,
    );
    group.add(new T.Mesh(geo, material));
  }
  turn(
    [
      [7.67, -0.19],
      [7.76, -0.25],
      [8.42, -0.25],
      [8.5, -0.18],
      [8.5, 0.18],
      [8.42, 0.25],
      [7.76, 0.25],
      [7.67, 0.19],
      [7.67, -0.19],
    ],
    seam,
  );
  for (const side of [-1, 1]) {
    const profile = [
      [7.656, 0],
      [7.656, 0.162],
      [7.68, 0.212],
      [7.77, 0.268],
      [7.91, 0.268],
      [7.92, 0.256],
      [7.94, 0.268],
      [8.29, 0.268],
      [8.31, 0.256],
      [8.33, 0.268],
      [8.415, 0.268],
      [8.504, 0.192],
      [8.504, 0],
    ];
    for (let i = 0; i < 64; i++)
      turn(
        profile.map(([x, y]) => [x, y * side]),
        i % 4 === 0 ? accent : shell,
        10,
        ((i - 0.5) * tau) / 64 + 0.0008,
        tau / 64 - 0.0016,
      );
  }
  turn(
    [
      [8.51, 0.048],
      [8.51, 0.18],
      [8.46, 0.23],
      [8.405, 0.272],
      [8.34, 0.272],
    ],
    light,
  );

  turn(
    [
      [7.65, -0.025],
      [7.65, -0.17],
      [7.71, -0.236],
      [7.77, -0.272],
      [7.82, -0.272],
    ],
    light,
  );
  const batches = new Map();
  function part(a, r, y, w, h, d, m) {
    const g = new RoundedBoxGeometry(w, h, d, 1, 0.012)
      .translate(0, y, r)
      .rotateY(a);
    if (!batches.has(m)) batches.set(m, []);
    batches.get(m).push(g);
  }
  for (let i = 0; i < 32; i++) {
    const a = (i * tau) / 32;
    for (const sign of [-1, 1]) {
      if (i % 2 === 0) {
        part(a, 8.1, sign * 0.27, 1.36, 0.026, 0.29, trim);
        part(a, 8.1, sign * 0.286, 1.29, 0.02, 0.224, seam);
        for (let j = -4; j <= 4; j++)
          part(a + j * 0.0168, 8.1, sign * 0.3, 0.109, 0.035, 0.158, light);
      } else {
        for (let k = -2; k <= 2; k++)
          part(a + k * 0.013, 8.1, sign * 0.27, 0.055, 0.012, 0.11, trim);
      }
      for (const x of [-0.038, 0.038])
        part(a + x, 8.204, sign * 0.27, 0.024, 0.012, 0.024, seam);
    }
    if (i % 2 === 0) {
      turn(
        [
          [8.51, -0.158],
          [8.51, 0.019],
        ],
        seam,
        16,
        a - 0.077,
        0.154,
      );
      for (let k = -4; k <= 4; k++)
        part(a + k * 0.016, 8.522, -0.065, 0.105, 0.117, 0.026, light);
    } else part(a, 8.515, -0.065, 0.115, 0.115, 0.028, trim);
  }
  for (const [material, list] of batches)
    group.add(new T.Mesh(mergeGeometries(list), material));
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d"),
    grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [p, v] of [
    [0, 1],
    [0.1, 0.6],
    [0.25, 0.25],
    [0.5, 0.075],
    [1, 0],
  ])
    grad.addColorStop(p, `rgba(255,237,216,${v})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const map = new T.CanvasTexture(c);
  for (const [size, opacity] of [
    [5.6, 0.055],
    [1.45, 0.29],
  ]) {
    const mat = new T.SpriteMaterial({
      map,
      opacity,
      transparent: true,
      blending: T.AdditiveBlending,
      depthWrite: false,
    });
    for (let i = 0; i < 192; i++) {
      const a = (i * tau) / 192,
        s = new T.Sprite(mat);
      s.position.set(8.2 * Math.sin(a), 0, 8.2 * Math.cos(a));
      s.scale.setScalar(size);
      group.add(s);
    }
  }
  return group;
}
