import * as THREE from "three";
import { DEFAULT_BODY_SCALE, EXPRESSIONS, normalizeParams } from "./state.js";
import { buildThreeFaceTexture, createPlaceholderFaceTexture } from "./faceTexture.js";

/**
 * 超楕円体（Superellipsoid）風のジオメトリを生成する。
 * angularity (0..1) が 0 なら滑らかな球/楕円体、1 に近づくほど角張ったボックス形状になる。
 */
export function createMorphablePartGeometry(angularity, segs = 16) {
  const a = Math.max(0, Math.min(1, angularity));
  // 指数 e: 1.0 = 球, 0.18 = かなり角張ったボックス寄り
  const e = 1.0 - a * 0.82;
  const geom = new THREE.SphereGeometry(0.5, segs, Math.max(10, Math.floor(segs * 0.75)));
  const pos = geom.attributes.position;

  const sgnPow = (v, p) => Math.sign(v) * Math.pow(Math.abs(v), p);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) * 2;
    const y = pos.getY(i) * 2;
    const z = pos.getZ(i) * 2;
    const nx = sgnPow(x, e) * 0.5;
    const ny = sgnPow(y, e) * 0.5;
    const nz = sgnPow(z, e) * 0.5;
    pos.setXYZ(i, nx, ny, nz);
  }

  geom.computeVertexNormals();
  return geom;
}

/**
 * 頭部前面にフィットするわずかに湾曲した顔プレート用ジオメトリを作る
 */
function createFacePlateGeometry(angularity) {
  const geom = new THREE.PlaneGeometry(1, 1, 12, 12);
  const pos = geom.attributes.position;
  // 丸い頭ほど少し前に膨らみ、角張った頭ほど平面寄りになる
  const curve = 0.14 * (1 - angularity * 0.78);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const r2 = Math.min(0.5, x * x + y * y);
    pos.setZ(i, (0.5 - r2) * curve);
  }
  geom.computeVertexNormals();
  return geom;
}

/**
 * キャラクターの寸法情報をパラメータから一意に決定する
 * - 全体デフォルトスケールは 0.8倍
 * - 鼻の大きさ → 手のリーチ（腕の長さ）
 * - 足の長さ → ランダム値（legLength）
 */
export function computeBodyDimensions(params) {
  const p = normalizeParams(params);
  const scale = EXPRESSIONS[p.expression].scale * DEFAULT_BODY_SCALE;

  const headRadius = (0.3 + p.eyeSize * 0.34) * scale;
  const torsoWidth = (0.48 + p.mouthSize * 0.78) * scale;
  const torsoHeight = (0.72 + p.mouthSize * 0.28) * scale;
  const torsoDepth = (0.36 + p.mouthSize * 0.42) * scale;
  const legLength = (0.32 + p.legLength * 0.96) * scale;
  const legRadius = (0.11 + p.mouthSize * 0.05) * scale;
  const armLength = (0.42 + p.noseSize * 0.74 + p.mouthSize * 0.12) * scale;
  const armRadius = (0.095 + p.mouthSize * 0.04) * scale;

  return {
    scale,
    angularity: p.browAngle,
    headRadius,
    torsoWidth,
    torsoHeight,
    torsoDepth,
    legLength,
    legRadius,
    armLength,
    armRadius,
    hipY: legLength + torsoHeight * 0.08,
    torsoCenterY: legLength + torsoHeight * 0.5,
  };
}

/**
 * モノクロームの3Dキャラクターメッシュ一式を構築する
 * 頭部前面には切り抜き/合成した顔テクスチャを貼り付け、
 * ボディ本体は引き続き白黒の単色マテリアルを維持する。
 */
export function buildCharacterRig(params, variant = "light", faceData = null) {
  const p = normalizeParams(params);
  const dims = computeBodyDimensions(p);

  const isDark = variant === "dark";
  const bodyColor = isDark ? 0x262626 : 0xf0f0f0;
  const accentColor = isDark ? 0xf2f2f2 : 0x171717;
  const secondaryColor = isDark ? 0x454545 : 0xcfcfcf;
  const flatShading = dims.angularity > 0.58;

  const mainMat = new THREE.MeshStandardMaterial({
    color: bodyColor,
    roughness: 0.72 - dims.angularity * 0.2,
    metalness: 0.06,
    flatShading,
  });

  const secondaryMat = new THREE.MeshStandardMaterial({
    color: secondaryColor,
    roughness: 0.65,
    metalness: 0.08,
    flatShading,
  });

  const accentMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    roughness: 0.45,
    metalness: 0.1,
    flatShading: false,
  });

  const segs = dims.angularity > 0.7 ? 10 : 18;
  const partGeom = createMorphablePartGeometry(dims.angularity, segs);

  const makeMesh = (geom, mat, sx, sy, sz) => {
    const m = new THREE.Mesh(geom, mat);
    m.scale.set(sx, sy, sz);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  };

  // --- 胴体 ---
  const torso = new THREE.Group();
  const torsoCore = makeMesh(
    partGeom,
    mainMat,
    dims.torsoWidth,
    dims.torsoHeight,
    dims.torsoDepth
  );
  torso.add(torsoCore);

  // 胸のモノクロアクセント
  const chestBand = makeMesh(
    partGeom,
    secondaryMat,
    dims.torsoWidth * 0.86,
    dims.torsoHeight * 0.18,
    dims.torsoDepth * 0.88
  );
  chestBand.position.set(0, -dims.torsoHeight * 0.08, dims.torsoDepth * 0.06);
  torso.add(chestBand);

  // --- 頭（前面に顔テクスチャを貼り付け） ---
  const head = new THREE.Group();
  const headSize = dims.headRadius * 2;
  const headCore = makeMesh(partGeom, mainMat, headSize, headSize * 0.96, headSize * 0.94);
  head.add(headCore);

  const resolvedFace = faceData?.canvas
    ? faceData
    : createPlaceholderFaceTexture(p, variant);
  const faceTexture = buildThreeFaceTexture(resolvedFace);
  const facePlateGeom = createFacePlateGeometry(dims.angularity);
  const faceMat = new THREE.MeshStandardMaterial({
    map: faceTexture,
    transparent: true,
    alphaTest: 0.02,
    roughness: 0.78,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  const facePlate = new THREE.Mesh(facePlateGeom, faceMat);
  const plateSize = dims.headRadius * 1.98;
  facePlate.scale.set(plateSize, plateSize, 1);
  facePlate.position.set(0, 0, dims.headRadius * 0.99);
  head.add(facePlate);

  // --- 手足 ---
  const createLimbGroup = (length, radius) => {
    const g = new THREE.Group();
    const mesh = makeMesh(partGeom, secondaryMat, radius * 2.1, length, radius * 2.1);
    g.add(mesh);
    return g;
  };

  const legL = createLimbGroup(dims.legLength, dims.legRadius);
  const legR = createLimbGroup(dims.legLength, dims.legRadius);

  const addFoot = (legGroup) => {
    const foot = makeMesh(
      partGeom,
      accentMat,
      dims.legRadius * 2.3,
      dims.legRadius * 1.1,
      dims.legRadius * 3.1
    );
    foot.position.set(0, -dims.legLength * 0.44, dims.legRadius * 0.65);
    legGroup.add(foot);
  };
  addFoot(legL);
  addFoot(legR);

  const armL = createLimbGroup(dims.armLength, dims.armRadius);
  const armR = createLimbGroup(dims.armLength, dims.armRadius);

  const addFist = (armGroup) => {
    const fist = makeMesh(
      partGeom,
      mainMat,
      dims.armRadius * 2.7,
      dims.armRadius * 2.7,
      dims.armRadius * 2.7
    );
    fist.position.set(0, -dims.armLength * 0.44, 0);
    armGroup.add(fist);
  };
  addFist(armL);
  addFist(armR);

  const root = new THREE.Group();
  root.add(torso, head, legL, legR, armL, armR);

  const hipOffsetX = dims.torsoWidth * 0.3;
  const shoulderOffsetX = dims.torsoWidth * 0.56 + dims.armRadius * 0.6;
  const shoulderY = dims.torsoCenterY + dims.torsoHeight * 0.28;

  torso.position.set(0, dims.torsoCenterY, 0);
  head.position.set(0, dims.torsoCenterY + dims.torsoHeight * 0.5 + dims.headRadius * 0.88, 0);
  legL.position.set(-hipOffsetX, dims.legLength * 0.5, 0);
  legR.position.set(hipOffsetX, dims.legLength * 0.5, 0);
  armL.position.set(-shoulderOffsetX, shoulderY - dims.armLength * 0.32, 0);
  armR.position.set(shoulderOffsetX, shoulderY - dims.armLength * 0.32, 0);

  return {
    root,
    parts: { torso, head, legL, legR, armL, armR },
    dims,
    dispose() {
      partGeom.dispose();
      facePlateGeom.dispose();
      faceTexture?.dispose();
      faceMat.dispose();
      mainMat.dispose();
      secondaryMat.dispose();
      accentMat.dispose();
    },
  };
}
