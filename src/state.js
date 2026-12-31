// メモリ上の状態管理・ステータス計算・Fusionロジック（永続化なし）
import { composeFusionFaceTexture, createPlaceholderFaceTexture } from "./faceTexture.js";

export const DEFAULT_BODY_SCALE = 0.8;
export const HP_MULTIPLIER = 1.5;

export const EXPRESSIONS = {
  neutral: { label: "ニュートラル", scale: 1.0, energy: 0.5, balance: 0.5 },
  happy: { label: "笑顔", scale: 1.06, energy: 0.72, balance: 0.65 },
  angry: { label: "怒り", scale: 1.12, energy: 0.95, balance: 0.48 },
  surprised: { label: "驚き", scale: 0.96, energy: 0.8, balance: 0.35 },
  sad: { label: "悲しみ", scale: 0.92, energy: 0.32, balance: 0.6 },
};

export const PART_DEFS = [
  { key: "eyeSize", label: "目", mapped: "頭の大きさ" },
  { key: "mouthSize", label: "口", mapped: "胴体の幅" },
  { key: "browAngle", label: "眉", mapped: "かくばり度合い" },
  { key: "noseSize", label: "鼻", mapped: "手のリーチ" },
];

export function clamp01(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.5));
}

export function randomLegLength() {
  return Number((0.1 + Math.random() * 0.85).toFixed(2));
}

export function normalizeParams(raw = {}) {
  const expression = EXPRESSIONS[raw.expression] ? raw.expression : "neutral";
  const legLength =
    raw.legLength !== undefined ? clamp01(raw.legLength) : randomLegLength();
  return {
    eyeSize: clamp01(raw.eyeSize ?? 0.5),
    mouthSize: clamp01(raw.mouthSize ?? 0.5),
    browAngle: clamp01(raw.browAngle ?? 0.5),
    noseSize: clamp01(raw.noseSize ?? 0.5),
    legLength,
    expression,
  };
}

/**
 * 造形パラメータからバトルステータスを算出する
 * - 鼻の大きさ → 手のリーチ（腕の長さ・攻撃範囲）
 * - 足の長さ（ランダム値）→ 歩幅・移動速度・揺れやすさ
 * - HP はこれまでの 1.5倍
 */
export function computeStats(params) {
  const p = normalizeParams(params);
  const expr = EXPRESSIONS[p.expression];
  const scale = expr.scale;

  const baseHp = (80 + p.mouthSize * 70 + p.eyeSize * 20 + (1 - p.browAngle) * 15) * scale;
  const hp = Math.round(baseHp * HP_MULTIPLIER);

  const mass = Number(
    ((2.2 + p.mouthSize * 3.4 + p.eyeSize * 1.4 + p.noseSize * 0.45) * scale).toFixed(2)
  );
  const speed = Number(
    (4.5 + p.legLength * 3.1 + (1 - p.mouthSize) * 1.8 + expr.energy * 1.2).toFixed(2)
  );
  const attack = Number(
    (8 + p.eyeSize * 7 + p.browAngle * 8 + p.noseSize * 2.5 + expr.energy * 5).toFixed(1)
  );
  const reach = Number(
    ((0.9 + p.noseSize * 1.05 + p.mouthSize * 0.22) * scale).toFixed(2)
  );
  const wobble = Number(
    (0.35 + p.eyeSize * 0.35 + p.legLength * 0.25 + (1 - expr.balance) * 0.25).toFixed(2)
  );
  const restitution = Number((0.2 + p.browAngle * 0.55).toFixed(2));

  return { hp, mass, speed, attack, reach, wobble, restitution };
}

/**
 * 2体のキャラクターから部位単位でパラメータを選び、
 * 顔テクスチャも切り貼り合成（コラージュ）した子キャラクター「AB」を作る。
 * 足の長さはランダムに再生成する。
 */
export function fuseCharacters(parentA, parentB, choices, nextId, fixedLegLength = null) {
  const fusedParams = {
    eyeSize: choices.eyeSize === "B" ? parentB.params.eyeSize : parentA.params.eyeSize,
    mouthSize: choices.mouthSize === "B" ? parentB.params.mouthSize : parentA.params.mouthSize,
    browAngle: choices.browAngle === "B" ? parentB.params.browAngle : parentA.params.browAngle,
    noseSize: choices.noseSize === "B" ? parentB.params.noseSize : parentA.params.noseSize,
    legLength: fixedLegLength !== null ? clamp01(fixedLegLength) : randomLegLength(),
    expression:
      choices.expression === "B" ? parentB.params.expression : parentA.params.expression,
  };

  const faceData = composeFusionFaceTexture(
    parentA.faceData,
    parentB.faceData,
    choices,
    parentA.params,
    parentB.params
  );

  return {
    id: nextId,
    name: `${parentA.name}×${parentB.name}`,
    source: "fusion",
    parents: [parentA.name, parentB.name],
    params: normalizeParams(fusedParams),
    stats: computeStats(fusedParams),
    faceData,
  };
}

let idCounter = 1;
export function nextCharId() {
  return `char-${idCounter++}`;
}

export function createCharacter(name, params, source = "manual", faceData = null, variant = "light") {
  const normalized = normalizeParams(params);
  const resolvedFace =
    faceData?.canvas ? faceData : createPlaceholderFaceTexture(normalized, variant);

  return {
    id: nextCharId(),
    name,
    source,
    parents: null,
    params: normalized,
    stats: computeStats(normalized),
    faceData: resolvedFace,
  };
}

export function createInitialRoster() {
  return [
    createCharacter(
      "ROUND-01",
      {
        eyeSize: 0.85,
        mouthSize: 0.78,
        browAngle: 0.08,
        noseSize: 0.3,
        legLength: randomLegLength(),
        expression: "happy",
      },
      "preset",
      null,
      "light"
    ),
    createCharacter(
      "BLOCK-02",
      {
        eyeSize: 0.28,
        mouthSize: 0.32,
        browAngle: 0.94,
        noseSize: 0.9,
        legLength: randomLegLength(),
        expression: "angry",
      },
      "preset",
      null,
      "dark"
    ),
  ];
}
