import * as THREE from "three";

const TEX_SIZE = 256;

// MediaPipe Face Landmarker の顔輪郭（Face Oval）順
const FACE_OVAL_INDICES = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

// 各パーツの輪郭ポリゴン（眉・目は左右2ポリゴン、鼻・口は1ポリゴン）
const PART_POLYGON_INDICES = {
  browAngle: [
    [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
    [300, 293, 334, 296, 336, 285, 295, 282, 283, 276],
  ],
  eyeSize: [
    [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7],
    [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382],
  ],
  noseSize: [
    [168, 417, 351, 419, 248, 281, 363, 344, 278, 294, 327, 326, 2, 97, 98, 64, 48, 115, 131, 134, 174, 196, 193],
  ],
  mouthSize: [
    [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146],
  ],
};

// パーツごとの膨張率（輪郭ぴったりすぎず少し肌を残して自然に合成するため）
const PART_EXPAND_FACTOR = {
  browAngle: { x: 1.18, y: 1.65 },
  eyeSize: { x: 1.24, y: 1.75 },
  noseSize: { x: 1.16, y: 1.1 },
  mouthSize: { x: 1.16, y: 1.32 },
};

// デフォルトの正規化パーツ矩形（フォールバック用）
export const DEFAULT_FACE_REGIONS = {
  browAngle: { x: 0.16, y: 0.25, w: 0.68, h: 0.12 },
  eyeSize: { x: 0.18, y: 0.36, w: 0.64, h: 0.14 },
  noseSize: { x: 0.36, y: 0.44, w: 0.28, h: 0.24 },
  mouthSize: { x: 0.26, y: 0.69, w: 0.48, h: 0.14 },
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function makeEllipsePolygon(cx, cy, rx, ry, steps = 24) {
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push({
      x: cx + Math.cos(a) * rx,
      y: cy + Math.sin(a) * ry,
    });
  }
  return pts;
}

/**
 * ポリゴン配列（1つ以上の閉ループ）のバウンディングボックスを算出する
 */
function getPolygonsBounds(polygons) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const poly of polygons) {
    for (const pt of poly) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  if (!Number.isFinite(minX)) {
    return { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };
  }
  return {
    x: minX,
    y: minY,
    w: Math.max(0.02, maxX - minX),
    h: Math.max(0.02, maxY - minY),
  };
}

/**
 * 単一ポリゴンを中心基準で拡大して少し余白を持たせる
 */
function expandPolygon(poly, factorX, factorY) {
  let cx = 0;
  let cy = 0;
  for (const pt of poly) {
    cx += pt.x;
    cy += pt.y;
  }
  cx /= poly.length;
  cy /= poly.length;

  return poly.map((pt) => ({
    x: clamp(cx + (pt.x - cx) * factorX, 0.01, 0.99),
    y: clamp(cy + (pt.y - cy) * factorY, 0.01, 0.99),
  }));
}

/**
 * Canvas コンテキストにポリゴン群のクリッピングパスを設定する
 */
function tracePolygonsPath(ctx, polygons, scaleX = TEX_SIZE, scaleY = TEX_SIZE, offsetX = 0, offsetY = 0) {
  ctx.beginPath();
  for (const poly of polygons) {
    if (!poly || poly.length < 3) continue;
    ctx.moveTo(poly[0].x * scaleX + offsetX, poly[0].y * scaleY + offsetY);
    for (let i = 1; i < poly.length; i++) {
      ctx.lineTo(poly[i].x * scaleX + offsetX, poly[i].y * scaleY + offsetY);
    }
    ctx.closePath();
  }
}

/**
 * ランドマーク群からミラー反転済みの正規化ポリゴンを取得する
 */
function extractNormalizedPolygons(landmarks, indexGroups, bbox, expand = { x: 1, y: 1 }) {
  return indexGroups.map((indices) => {
    const raw = indices
      .map((idx) => landmarks[idx])
      .filter(Boolean)
      .map((lm) => {
        const nx = (lm.x - bbox.x) / bbox.w;
        const ny = (lm.y - bbox.y) / bbox.h;
        // ミラー反転後の座標系に統一する
        return {
          x: clamp(1 - nx, 0.01, 0.99),
          y: clamp(ny, 0.01, 0.99),
        };
      });
    return expandPolygon(raw, expand.x, expand.y);
  });
}

function buildDefaultPlaceholdersPolygons() {
  return {
    faceOval: [makeEllipsePolygon(0.5, 0.51, 0.37, 0.42, 32)],
    browAngle: [
      makeEllipsePolygon(0.32, 0.28, 0.14, 0.06, 16),
      makeEllipsePolygon(0.68, 0.28, 0.14, 0.06, 16),
    ],
    eyeSize: [
      makeEllipsePolygon(0.33, 0.42, 0.12, 0.09, 18),
      makeEllipsePolygon(0.67, 0.42, 0.12, 0.09, 18),
    ],
    noseSize: [
      makeEllipsePolygon(0.5, 0.57, 0.12, 0.13, 18),
    ],
    mouthSize: [
      makeEllipsePolygon(0.5, 0.76, 0.23, 0.09, 22),
    ],
  };
}

/**
 * カメラ映像と MediaPipe ランドマークから、
 * 顔の輪郭（フェイスライン）に沿ってきれいに切り抜いた透過 256×256 Canvas と
 * 各パーツの輪郭ポリゴン座標を返す。
 */
export function extractFaceTextureFromVideo(videoEl, landmarks) {
  if (!videoEl || !landmarks || landmarks.length < 400 || videoEl.videoWidth === 0) {
    return null;
  }

  // フェイスラインのランドマークから顔の範囲を算出
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const idx of FACE_OVAL_INDICES) {
    const lm = landmarks[idx];
    if (!lm) continue;
    if (lm.x < minX) minX = lm.x;
    if (lm.x > maxX) maxX = lm.x;
    if (lm.y < minY) minY = lm.y;
    if (lm.y > maxY) maxY = lm.y;
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const rawW = Math.max(0.08, maxX - minX);
  const rawH = Math.max(0.08, maxY - minY);
  const half = Math.max(rawW, rawH) * 0.58;

  const bbox = {
    x: cx - half,
    y: cy - half,
    w: half * 2,
    h: half * 2,
  };

  // ミラー反転後の正規化輪郭ポリゴンを取得
  const faceOval = extractNormalizedPolygons(landmarks, [FACE_OVAL_INDICES], bbox, { x: 1.02, y: 1.02 });
  const polygons = {
    faceOval,
    browAngle: extractNormalizedPolygons(landmarks, PART_POLYGON_INDICES.browAngle, bbox, PART_EXPAND_FACTOR.browAngle),
    eyeSize: extractNormalizedPolygons(landmarks, PART_POLYGON_INDICES.eyeSize, bbox, PART_EXPAND_FACTOR.eyeSize),
    noseSize: extractNormalizedPolygons(landmarks, PART_POLYGON_INDICES.noseSize, bbox, PART_EXPAND_FACTOR.noseSize),
    mouthSize: extractNormalizedPolygons(landmarks, PART_POLYGON_INDICES.mouthSize, bbox, PART_EXPAND_FACTOR.mouthSize),
  };

  const regions = {
    browAngle: getPolygonsBounds(polygons.browAngle),
    eyeSize: getPolygonsBounds(polygons.eyeSize),
    noseSize: getPolygonsBounds(polygons.noseSize),
    mouthSize: getPolygonsBounds(polygons.mouthSize),
  };

  const canvas = document.createElement("canvas");
  canvas.width = TEX_SIZE;
  canvas.height = TEX_SIZE;
  const ctx = canvas.getContext("2d");

  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const sx = clamp(bbox.x * vw, 0, vw - 1);
  const sy = clamp(bbox.y * vh, 0, vh - 1);
  const sw = clamp(bbox.w * vw, 1, vw - sx);
  const sh = clamp(bbox.h * vh, 1, vh - sy);

  // 透過背景に顔の輪郭パスでクリッピングして描画
  ctx.clearRect(0, 0, TEX_SIZE, TEX_SIZE);
  ctx.save();
  tracePolygonsPath(ctx, faceOval, TEX_SIZE, TEX_SIZE);
  ctx.clip();

  // ミラープレビューと向きを合わせるため左右反転して転写
  ctx.save();
  ctx.translate(TEX_SIZE, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, TEX_SIZE, TEX_SIZE);
  ctx.restore();

  ctx.restore();

  return {
    canvas,
    isCamera: true,
    polygons,
    regions,
  };
}

/**
 * カメラ未使用時（プリセット／デバッグスライダー）のプレースホルダー顔テクスチャ。
 * 輪郭で切り抜かれた透過 Canvas と各パーツの輪郭ポリゴンを持つ。
 */
export function createPlaceholderFaceTexture(params, variant = "light") {
  const canvas = document.createElement("canvas");
  canvas.width = TEX_SIZE;
  canvas.height = TEX_SIZE;
  const ctx = canvas.getContext("2d");

  const bg = variant === "dark" ? "#343434" : "#ececec";
  const ink = variant === "dark" ? "#f2f2f2" : "#171717";
  const edge = variant === "dark" ? "#888888" : "#9c9c9c";

  const polygons = buildDefaultPlaceholdersPolygons();

  ctx.clearRect(0, 0, TEX_SIZE, TEX_SIZE);
  ctx.save();
  tracePolygonsPath(ctx, polygons.faceOval, TEX_SIZE, TEX_SIZE);
  ctx.clip();

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);

  // 眉（browAngle が高いほど鋭く傾く）
  const tilt = (params.browAngle - 0.35) * 24;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 9;
  ctx.lineCap = params.browAngle > 0.55 ? "butt" : "round";
  ctx.beginPath();
  ctx.moveTo(58, 72 - tilt * 0.4);
  ctx.lineTo(106, 72 + tilt * 0.5);
  ctx.moveTo(198, 72 - tilt * 0.4);
  ctx.lineTo(150, 72 + tilt * 0.5);
  ctx.stroke();

  // 目（eyeSize が大きいほど大きい）
  const eyeR = 11 + params.eyeSize * 11;
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(84, 108, eyeR, 0, Math.PI * 2);
  ctx.arc(172, 108, eyeR, 0, Math.PI * 2);
  ctx.fill();

  // 鼻（noseSize が大きいほど長い）
  const noseLen = 18 + params.noseSize * 26;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(128, 126);
  ctx.lineTo(122, 126 + noseLen);
  ctx.lineTo(138, 126 + noseLen);
  ctx.stroke();

  // 口（mouthSize が大きいほど広い）
  const mouthW = 24 + params.mouthSize * 44;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 8;
  ctx.beginPath();
  if (params.expression === "happy") {
    ctx.arc(128, 182, mouthW * 0.65, 0.15 * Math.PI, 0.85 * Math.PI);
  } else if (params.expression === "sad") {
    ctx.arc(128, 212, mouthW * 0.62, 1.15 * Math.PI, 1.85 * Math.PI);
  } else if (params.expression === "surprised") {
    ctx.ellipse(128, 196, mouthW * 0.35, 15, 0, 0, Math.PI * 2);
  } else if (params.expression === "angry") {
    ctx.moveTo(128 - mouthW * 0.7, 200);
    ctx.lineTo(128, 188);
    ctx.lineTo(128 + mouthW * 0.7, 200);
  } else {
    ctx.moveTo(128 - mouthW * 0.75, 196);
    ctx.lineTo(128 + mouthW * 0.75, 196);
  }
  ctx.stroke();

  ctx.restore();

  // 輪郭の薄い縁取り
  ctx.save();
  tracePolygonsPath(ctx, polygons.faceOval, TEX_SIZE, TEX_SIZE);
  ctx.strokeStyle = edge;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  return {
    canvas,
    isCamera: false,
    polygons,
    regions: {
      browAngle: getPolygonsBounds(polygons.browAngle),
      eyeSize: getPolygonsBounds(polygons.eyeSize),
      noseSize: getPolygonsBounds(polygons.noseSize),
      mouthSize: getPolygonsBounds(polygons.mouthSize),
    },
  };
}

/**
 * 親A・親Bの顔テクスチャから、各パーツの輪郭ポリゴンでクリッピングし、
 * 子キャラクター「AB」のベース顔画像に対して位置・サイズを合わせてコラージュ合成する。
 */
export function composeFusionFaceTexture(faceA, faceB, choices, fallbackParamsA, fallbackParamsB) {
  const srcA = faceA?.canvas ? faceA : createPlaceholderFaceTexture(fallbackParamsA, "light");
  const srcB = faceB?.canvas ? faceB : createPlaceholderFaceTexture(fallbackParamsB, "dark");

  const defaultPolys = buildDefaultPlaceholdersPolygons();
  const getPolys = (src, part) => src.polygons?.[part] ?? defaultPolys[part];

  // 選択数が多い親をベース顔にする
  const partOrder = ["browAngle", "eyeSize", "noseSize", "mouthSize"];
  const pickBCount = partOrder.filter((k) => choices[k] === "B").length;
  const baseSrc = pickBCount > 2 ? srcB : srcA;
  const baseOval = baseSrc.polygons?.faceOval ?? defaultPolys.faceOval;

  const out = document.createElement("canvas");
  out.width = TEX_SIZE;
  out.height = TEX_SIZE;
  const ctx = out.getContext("2d");

  ctx.clearRect(0, 0, TEX_SIZE, TEX_SIZE);
  ctx.save();
  // 子キャラクターの顔も輪郭ポリゴン内にきれいにクリップする
  tracePolygonsPath(ctx, baseOval, TEX_SIZE, TEX_SIZE);
  ctx.clip();

  // ベース顔を描画
  ctx.drawImage(baseSrc.canvas, 0, 0, TEX_SIZE, TEX_SIZE);

  const outPolygons = { faceOval: baseOval };
  const outRegions = {};

  for (const part of partOrder) {
    const parent = choices[part] === "B" ? srcB : srcA;
    const srcPolys = getPolys(parent, part);
    const dstPolys = getPolys(baseSrc, part);

    const sBox = getPolygonsBounds(srcPolys);
    const dBox = getPolygonsBounds(dstPolys);

    // 親と子ベース顔が異なる場合のみ、パーツ輪郭に沿ってクリッピングして位置・サイズを合わせて転写
    if (parent !== baseSrc) {
      const sx = sBox.x * TEX_SIZE;
      const sy = sBox.y * TEX_SIZE;
      const sw = Math.max(4, sBox.w * TEX_SIZE);
      const sh = Math.max(4, sBox.h * TEX_SIZE);

      const dx = dBox.x * TEX_SIZE;
      const dy = dBox.y * TEX_SIZE;
      const dw = Math.max(4, dBox.w * TEX_SIZE);
      const dh = Math.max(4, dBox.h * TEX_SIZE);

      // ソースの輪郭ポリゴンをターゲット矩形サイズにリマップしてクリッピング
      const mappedPolys = srcPolys.map((poly) =>
        poly.map((pt) => ({
          x: dBox.x + ((pt.x - sBox.x) / sBox.w) * dBox.w,
          y: dBox.y + ((pt.y - sBox.y) / sBox.h) * dBox.h,
        }))
      );

      ctx.save();
      tracePolygonsPath(ctx, mappedPolys, TEX_SIZE, TEX_SIZE);
      ctx.clip();
      ctx.drawImage(parent.canvas, sx, sy, sw, sh, dx, dy, dw, dh);
      ctx.restore();

      outPolygons[part] = mappedPolys;
    } else {
      outPolygons[part] = dstPolys;
    }

    outRegions[part] = getPolygonsBounds(outPolygons[part]);
  }

  ctx.restore();

  return {
    canvas: out,
    isCamera: Boolean(srcA.isCamera || srcB.isCamera),
    polygons: outPolygons,
    regions: outRegions,
  };
}

/**
 * FaceTexture データから透過対応の Three.js CanvasTexture を生成する
 */
export function buildThreeFaceTexture(faceData) {
  if (!faceData?.canvas) return null;
  const tex = new THREE.CanvasTexture(faceData.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
