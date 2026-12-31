import {
  FaceLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";
import { clamp01 } from "./state.js";

function dist(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.hypot(dx, dy, dz);
}

function getScore(shapes, name) {
  return shapes.find((s) => s.categoryName === name)?.score ?? 0;
}

function mapRange(val, min, max) {
  return clamp01((val - min) / (max - min));
}

/**
 * ランドマークとBlendshapesから仕様書の4特徴量＋表情を抽出する
 */
export function extractFaceFeatures(landmarks, blendshapes = []) {
  if (!landmarks || landmarks.length < 400) return null;

  // 顔幅（左右の頬骨外側 234 - 454）を基準スケールにする
  const faceWidth = Math.max(0.05, dist(landmarks[234], landmarks[454]));

  // 1. 目のサイズ → 頭の大きさ
  const leftEyeW = dist(landmarks[33], landmarks[133]);
  const leftEyeH = dist(landmarks[159], landmarks[145]);
  const rightEyeW = dist(landmarks[362], landmarks[263]);
  const rightEyeH = dist(landmarks[386], landmarks[374]);
  const eyeMetric = ((leftEyeW + rightEyeW) * 0.5 + (leftEyeH + rightEyeH) * 1.4) / faceWidth;
  const eyeSize = mapRange(eyeMetric, 0.24, 0.44);

  // 2. 口の大きさ → 胴体の幅
  const mouthW = dist(landmarks[61], landmarks[291]);
  const mouthH = dist(landmarks[13], landmarks[14]);
  const mouthMetric = (mouthW + mouthH * 1.15) / faceWidth;
  const mouthSize = mapRange(mouthMetric, 0.32, 0.68);

  // 3. 眉毛の角度 → 「かくばり」度合い
  // 眉の内側と外側の高さ差＋眉を下げるblendshape（怒り・凛々しさほど角張る）
  const leftBrowSlope = (landmarks[107].y - landmarks[70].y) / faceWidth; // 正だと内側が下がって鋭い
  const rightBrowSlope = (landmarks[336].y - landmarks[300].y) / faceWidth;
  const avgSlope = (leftBrowSlope + rightBrowSlope) * 0.5;
  const browDown =
    (getScore(blendshapes, "browDownLeft") + getScore(blendshapes, "browDownRight")) * 0.5;
  const browAngle = clamp01(mapRange(avgSlope, -0.09, 0.09) * 0.65 + browDown * 0.55);

  // 4. 鼻の大きさ → 手のリーチ（腕の長さ・攻撃範囲）
  const noseLen = dist(landmarks[168], landmarks[2]);
  const noseW = dist(landmarks[98], landmarks[327]);
  const noseMetric = (noseLen * 1.05 + noseW * 0.65) / faceWidth;
  const noseSize = mapRange(noseMetric, 0.34, 0.62);

  // 5. 表情分類（全体スケール・勢い・バランスへ補助反映）
  const smile =
    (getScore(blendshapes, "mouthSmileLeft") + getScore(blendshapes, "mouthSmileRight")) * 0.5;
  const frown =
    (getScore(blendshapes, "mouthFrownLeft") + getScore(blendshapes, "mouthFrownRight")) * 0.5;
  const browInnerUp = getScore(blendshapes, "browInnerUp");
  const jawOpen = getScore(blendshapes, "jawOpen");
  const eyeWide =
    (getScore(blendshapes, "eyeWideLeft") + getScore(blendshapes, "eyeWideRight")) * 0.5;

  const sadScore = frown * 0.65 + browInnerUp * 0.35;
  const angryScore = browDown * 0.75 + (1 - smile) * 0.25 * Math.min(1, browDown * 2);
  const surprisedScore = jawOpen * 0.55 + eyeWide * 0.45;

  let expression = "neutral";
  let best = 0.28;
  if (smile > best) {
    best = smile;
    expression = "happy";
  }
  if (angryScore > best && browDown > 0.22) {
    best = angryScore;
    expression = "angry";
  }
  if (surprisedScore > best) {
    best = surprisedScore;
    expression = "surprised";
  }
  if (sadScore > best && sadScore > smile + 0.08) {
    expression = "sad";
  }

  return {
    eyeSize: Number(eyeSize.toFixed(3)),
    mouthSize: Number(mouthSize.toFixed(3)),
    browAngle: Number(browAngle.toFixed(3)),
    noseSize: Number(noseSize.toFixed(3)),
    expression,
  };
}

export class FaceAnalyzer {
  constructor() {
    this.landmarker = null;
    this.stream = null;
    this.lastVideoTime = -1;
  }

  async init(videoEl, onStatus) {
    if (!this.landmarker) {
      onStatus?.("顔解析モデルを読み込み中...");
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
      );

      this.landmarker = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        outputFaceBlendshapes: true,
        numFaces: 1,
      });
    }

    if (!this.stream) {
      onStatus?.("カメラへアクセス中...");
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        audio: false,
      });
      videoEl.srcObject = this.stream;
      await videoEl.play();
    }

    onStatus?.("カメラ起動中：顔を映してください");
  }

  detect(videoEl) {
    if (!this.landmarker || !videoEl || videoEl.readyState < 2) return null;
    const now = performance.now();
    if (videoEl.currentTime === this.lastVideoTime) return undefined;
    this.lastVideoTime = videoEl.currentTime;

    const result = this.landmarker.detectForVideo(videoEl, now);
    const landmarks = result.faceLandmarks?.[0];
    if (!landmarks) return null;

    const shapes = result.faceBlendshapes?.[0]?.categories ?? [];
    const features = extractFaceFeatures(landmarks, shapes);
    if (!features) return null;
    return { features, landmarks };
  }

  stop(videoEl) {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
  }
}
