import {
  FaceLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";

const startBtn = document.getElementById("start");
const statusEl = document.getElementById("status");
const video = document.getElementById("video");
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

let landmarker = null;
let lastTime = -1;
let isRunning = false;

let currentEmotion = "neutral";
let smileVal = 0;
let sadVal = 0;

const game = {
  timeLeft: 15,
  playerScore: 0,
  cpuScore: 0,
  target: "happy", // "happy" | "sad"
  lastTick: performance.now(),
  switchTimer: 0,
  feedback: "",
};

function getScore(shapes, name) {
  return shapes.find((s) => s.categoryName === name)?.score ?? 0;
}

function classifyEmotion(shapes) {
  const smile =
    (getScore(shapes, "mouthSmileLeft") + getScore(shapes, "mouthSmileRight")) /
    2;
  const frown =
    (getScore(shapes, "mouthFrownLeft") + getScore(shapes, "mouthFrownRight")) /
    2;
  const browInnerUp = getScore(shapes, "browInnerUp");
  const sadScore = frown * 0.7 + browInnerUp * 0.3;

  let emotion = "neutral";
  if (smile > 0.5 && smile > sadScore + 0.15) {
    emotion = "happy";
  } else if (sadScore > 0.35 && sadScore > smile + 0.1) {
    emotion = "sad";
  }

  return { emotion, smile, sadScore };
}

function updateGame(now) {
  const dt = Math.min(0.1, (now - game.lastTick) / 1000);
  game.lastTick = now;

  if (isRunning && game.timeLeft > 0) {
    game.timeLeft = Math.max(0, game.timeLeft - dt);

    game.switchTimer += dt;
    if (game.switchTimer > 3.0) {
      game.switchTimer = 0;
      game.target = game.target === "happy" ? "sad" : "happy";
    }

    const matched =
      (game.target === "happy" && currentEmotion === "happy") ||
      (game.target === "sad" && currentEmotion === "sad");

    if (matched) {
      game.playerScore += dt * 40;
      game.feedback = "HIT!";
    } else {
      game.feedback = "";
    }
    game.cpuScore += dt * 14;
  }

  drawGame();
}

function drawBar(label, val, y, color) {
  ctx.fillStyle = "#e5e7eb";
  ctx.font = "16px sans-serif";
  ctx.fillText(`${label}: ${Math.floor(val)}`, 24, y - 8);
  ctx.fillStyle = "#374151";
  ctx.fillRect(24, y, 592, 24);
  ctx.fillStyle = color;
  ctx.fillRect(24, y, Math.min(592, val * 3), 24);
}

function drawGame() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "#111827";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "#f9fafb";
  ctx.font = "bold 24px sans-serif";
  const targetLabel =
    game.target === "happy" ? "笑顔になれ！" : "悲しみ顔になれ！";
  ctx.fillText(`お題: ${targetLabel}`, 24, 42);

  ctx.font = "16px sans-serif";
  ctx.fillText(
    `残り: ${game.timeLeft.toFixed(1)}s  /  判定: ${currentEmotion}`,
    24,
    74
  );

  if (game.feedback) {
    ctx.fillStyle = "#34d399";
    ctx.fillText(game.feedback, 460, 42);
  }

  drawBar("YOU", game.playerScore, 130, "#38bdf8");
  drawBar("CPU", game.cpuScore, 195, "#f87171");

  if (!isRunning) {
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText("「カメラ開始」でスタート", 185, 130);
  } else if (game.timeLeft <= 0) {
    ctx.fillStyle = "rgba(0,0,0,0.65)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 32px sans-serif";
    const result =
      game.playerScore >= game.cpuScore ? "YOU WIN!" : "CPU WIN...";
    ctx.fillText(result, 230, 130);
  }
}

function loop() {
  if (landmarker && video.readyState >= 2) {
    const now = performance.now();
    if (now !== lastTime) {
      lastTime = now;

      const res = landmarker.detectForVideo(video, now);
      const shapes = res.faceBlendshapes?.[0]?.categories ?? [];
      const { emotion, smile, sadScore } = classifyEmotion(shapes);

      currentEmotion = emotion;
      smileVal = smile;
      sadVal = sadScore;

      statusEl.textContent =
        `判定: ${emotion} / 笑顔: ${smile.toFixed(2)} / 悲しみ: ${sadScore.toFixed(2)}`;

      updateGame(now);
    }
  }
  requestAnimationFrame(loop);
}

startBtn.addEventListener("click", async () => {
  startBtn.disabled = true;
  statusEl.textContent = "モデル読み込み中...";

  try {
    const vision = await FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
    );

    landmarker = await FaceLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      outputFaceBlendshapes: true,
      numFaces: 1,
    });

    const stream = await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: false,
    });
    video.srcObject = stream;
    await video.play();

    // ゲーム開始時にタイマーと基準時刻をリセット
    game.timeLeft = 15;
    game.playerScore = 0;
    game.cpuScore = 0;
    game.target = "happy";
    game.switchTimer = 0;
    game.lastTick = performance.now();
    isRunning = true;

    statusEl.textContent = "検出中";
    requestAnimationFrame(loop);
  } catch (err) {
    startBtn.disabled = false;
    statusEl.textContent = `エラー: ${err.message}`;
  }
});

// 初期描画
drawGame();