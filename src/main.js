import {
  EXPRESSIONS,
  PART_DEFS,
  computeStats,
  createCharacter,
  createInitialRoster,
  fuseCharacters,
  nextCharId,
  normalizeParams,
  randomLegLength,
} from "./state.js";
import { FaceAnalyzer } from "./faceAnalyzer.js";
import { extractFaceTextureFromVideo } from "./faceTexture.js";
import { PreviewScene } from "./previewScene.js";
import { BattleScene } from "./battleScene.js";

// --- アプリ状態（メモリのみ・永続化なし） ---
const state = {
  activeTab: "create",
  roster: createInitialRoster(),
  draft: normalizeParams({
    eyeSize: 0.5,
    mouthSize: 0.5,
    browAngle: 0.5,
    noseSize: 0.5,
    legLength: randomLegLength(),
    expression: "neutral",
  }),
  draftFaceData: null, // カメラ撮影で切り抜いた顔テクスチャ
  cameraActive: false,
  latestFaceFeatures: null,
  latestLandmarks: null,
  forge: {
    parentAId: null,
    parentBId: null,
    previewLegLength: randomLegLength(),
    choices: {
      eyeSize: "A",
      mouthSize: "B",
      browAngle: "A",
      noseSize: "B",
      expression: "A",
    },
  },
  battle: {
    charAId: null,
    charBId: null,
  },
};

state.forge.parentAId = state.roster[0].id;
state.forge.parentBId = state.roster[1].id;
state.battle.charAId = state.roster[0].id;
state.battle.charBId = state.roster[1].id;

// --- DOM参照 ---
const tabs = [...document.querySelectorAll(".tab")];
const views = {
  create: document.getElementById("view-create"),
  forge: document.getElementById("view-forge"),
  battle: document.getElementById("view-battle"),
};

// Create UI
const videoEl = document.getElementById("camera-video");
const videoPlaceholder = document.getElementById("video-placeholder");
const cameraBadge = document.getElementById("camera-badge");
const cameraStatus = document.getElementById("camera-status");
const btnCamStart = document.getElementById("btn-cam-start");
const btnCamCapture = document.getElementById("btn-cam-capture");
const btnCamStop = document.getElementById("btn-cam-stop");
const chkLiveSync = document.getElementById("chk-live-sync");

const sliderEls = {
  eyeSize: document.getElementById("slider-eyeSize"),
  mouthSize: document.getElementById("slider-mouthSize"),
  browAngle: document.getElementById("slider-browAngle"),
  noseSize: document.getElementById("slider-noseSize"),
};
const valEls = {
  eyeSize: document.getElementById("val-eyeSize"),
  mouthSize: document.getElementById("val-mouthSize"),
  browAngle: document.getElementById("val-browAngle"),
  noseSize: document.getElementById("val-noseSize"),
};
const valLegLength = document.getElementById("val-legLength");
const btnRerollLeg = document.getElementById("btn-reroll-leg");
const exprSelect = document.getElementById("select-expression");
const btnRandomize = document.getElementById("btn-randomize");
const charNameInput = document.getElementById("char-name");
const btnSaveChar = document.getElementById("btn-save-char");
const createFeedback = document.getElementById("create-feedback");
const createStatsEl = document.getElementById("create-stats");

// Forge UI
const forgeParentA = document.getElementById("forge-parent-a");
const forgeParentB = document.getElementById("forge-parent-b");
const forgeFaceA = document.getElementById("forge-face-a");
const forgeFaceB = document.getElementById("forge-face-b");
const forgeFaceAB = document.getElementById("forge-face-ab");
const fusionControls = document.getElementById("fusion-controls");
const forgeNameInput = document.getElementById("forge-name");
const btnForgeCreate = document.getElementById("btn-forge-create");
const forgeFeedback = document.getElementById("forge-feedback");
const forgeStatsEl = document.getElementById("forge-stats");

// Battle UI
const battleSelectA = document.getElementById("battle-select-a");
const battleSelectB = document.getElementById("battle-select-b");
const btnBattleStart = document.getElementById("btn-battle-start");
const btnBattleRetry = document.getElementById("btn-battle-retry");
const hudNameA = document.getElementById("hud-name-a");
const hudNameB = document.getElementById("hud-name-b");
const hudHpTextA = document.getElementById("hud-hp-text-a");
const hudHpTextB = document.getElementById("hud-hp-text-b");
const hudHpBarA = document.getElementById("hud-hp-bar-a");
const hudHpBarB = document.getElementById("hud-hp-bar-b");
const hudTimer = document.getElementById("hud-timer");
const winnerBanner = document.getElementById("winner-banner");
const winnerName = document.getElementById("winner-name");
const winnerTime = document.getElementById("winner-time");
const btnWinnerRematch = document.getElementById("btn-winner-rematch");

const rosterListEl = document.getElementById("roster-list");

// --- 3D シーン & 解析器 ---
const faceAnalyzer = new FaceAnalyzer();
const createPreview = new PreviewScene(document.getElementById("create-canvas"), "light");
const forgePreview = new PreviewScene(document.getElementById("forge-canvas"), "light");
const battleScene = new BattleScene(document.getElementById("battle-canvas"), {
  onUpdate: updateBattleHud,
  onFinish: (result) => {
    updateBattleHud(result.hud);
    winnerName.textContent = `${result.winnerName} (${result.winnerTeam})`;
    winnerTime.textContent = `決着タイム: ${result.elapsed.toFixed(1)}s`;
    winnerBanner.classList.remove("hidden");
    btnBattleRetry.disabled = false;
  },
});

// --- ヘルパー ---
function getCharById(id) {
  return state.roster.find((c) => c.id === id) ?? state.roster[0];
}

function drawThumb(targetCanvas, faceData) {
  const ctx = targetCanvas.getContext("2d");
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  if (faceData?.canvas) {
    ctx.drawImage(faceData.canvas, 0, 0, targetCanvas.width, targetCanvas.height);
  }
}

function renderStats(targetEl, stats) {
  const items = [
    ["HP", stats.hp],
    ["質量", stats.mass],
    ["速度", stats.speed],
    ["攻撃", stats.attack],
    ["リーチ", stats.reach],
  ];
  targetEl.innerHTML = items
    .map(
      ([k, v]) =>
        `<div class="stat-chip"><span class="k">${k}</span><span class="v">${v}</span></div>`
    )
    .join("");
}

function syncDraftToUI() {
  for (const key of ["eyeSize", "mouthSize", "browAngle", "noseSize"]) {
    sliderEls[key].value = String(state.draft[key]);
    valEls[key].textContent = Number(state.draft[key]).toFixed(2);
  }
  valLegLength.textContent = Number(state.draft.legLength).toFixed(2);
  exprSelect.value = state.draft.expression;
  createPreview.setCharacter(state.draft, "light", state.draftFaceData);
  renderStats(createStatsEl, computeStats(state.draft));
}

function populateSelect(selectEl, selectedId) {
  selectEl.innerHTML = state.roster
    .map(
      (c) =>
        `<option value="${c.id}" ${c.id === selectedId ? "selected" : ""}>${c.name} (HP:${c.stats.hp})</option>`
    )
    .join("");
}

function renderRoster() {
  rosterListEl.innerHTML = state.roster
    .map((c) => {
      const tag =
        c.source === "fusion"
          ? "FUSION"
          : c.source === "camera"
          ? "CAM"
          : c.source === "preset"
          ? "PRESET"
          : "EDIT";
      return `<div class="roster-chip"><span class="tag">${tag}</span><span>${c.name}</span></div>`;
    })
    .join("");

  populateSelect(forgeParentA, state.forge.parentAId);
  populateSelect(forgeParentB, state.forge.parentBId);
  populateSelect(battleSelectA, state.battle.charAId);
  populateSelect(battleSelectB, state.battle.charBId);

  renderForgeUI();
}

function renderForgeUI() {
  const parentA = getCharById(state.forge.parentAId);
  const parentB = getCharById(state.forge.parentBId);
  if (!parentA || !parentB) return;

  const rows = [
    ...PART_DEFS.map((p) => ({
      key: p.key,
      title: `${p.label} → ${p.mapped}`,
      valA: parentA.params[p.key].toFixed(2),
      valB: parentB.params[p.key].toFixed(2),
    })),
    {
      key: "expression",
      title: "表情（スケール・勢い）",
      valA: EXPRESSIONS[parentA.params.expression].label,
      valB: EXPRESSIONS[parentB.params.expression].label,
    },
  ];

  fusionControls.innerHTML = rows
    .map((r) => {
      const pick = state.forge.choices[r.key] === "B" ? "B" : "A";
      return `
        <div class="fusion-row">
          <div class="part-name">${r.title}<span class="part-sub">A: ${r.valA} / B: ${r.valB}</span></div>
          <button type="button" class="pick-btn ${pick === "A" ? "selected" : ""}" data-part="${r.key}" data-pick="A">A (${r.valA})</button>
          <button type="button" class="pick-btn ${pick === "B" ? "selected" : ""}" data-part="${r.key}" data-pick="B">B (${r.valB})</button>
        </div>
      `;
    })
    .join("");

  fusionControls.querySelectorAll(".pick-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const part = btn.dataset.part;
      const pick = btn.dataset.pick;
      state.forge.choices[part] = pick;
      renderForgeUI();
    });
  });

  const previewChild = fuseCharacters(
    parentA,
    parentB,
    state.forge.choices,
    "preview",
    state.forge.previewLegLength
  );

  // 顔テクスチャの切り貼りサムネイルを更新
  drawThumb(forgeFaceA, parentA.faceData);
  drawThumb(forgeFaceB, parentB.faceData);
  drawThumb(forgeFaceAB, previewChild.faceData);

  forgePreview.setCharacter(previewChild.params, "light", previewChild.faceData);
  renderStats(forgeStatsEl, previewChild.stats);
}

function updateBattleHud(hud) {
  if (!hud) return;
  hudTimer.textContent = `${hud.elapsed.toFixed(1)}s`;
  if (hud.a) {
    hudNameA.textContent = hud.a.name;
    hudHpTextA.textContent = `${hud.a.hp} / ${hud.a.maxHp}`;
    hudHpBarA.style.width = `${Math.max(0, (hud.a.hp / hud.a.maxHp) * 100)}%`;
  }
  if (hud.b) {
    hudNameB.textContent = hud.b.name;
    hudHpTextB.textContent = `${hud.b.hp} / ${hud.b.maxHp}`;
    hudHpBarB.style.width = `${Math.max(0, (hud.b.hp / hud.b.maxHp) * 100)}%`;
  }
}

function startBattleNow() {
  const charA = getCharById(state.battle.charAId);
  const charB = getCharById(state.battle.charBId);
  if (!charA || !charB) return;

  winnerBanner.classList.add("hidden");
  btnBattleRetry.disabled = false;
  battleScene.resize();
  battleScene.startBattle(charA, charB);
}

function switchTab(tabName) {
  state.activeTab = tabName;
  for (const t of tabs) {
    t.classList.toggle("active", t.dataset.tab === tabName);
  }
  for (const [k, el] of Object.entries(views)) {
    el.classList.toggle("active", k === tabName);
  }

  requestAnimationFrame(() => {
    createPreview.resize();
    forgePreview.resize();
    battleScene.resize();
  });
}

// --- イベント配線 ---
tabs.forEach((t) => {
  t.addEventListener("click", () => switchTab(t.dataset.tab));
});

// デバッグスライダー入力
for (const key of ["eyeSize", "mouthSize", "browAngle", "noseSize"]) {
  sliderEls[key].addEventListener("input", () => {
    state.draft[key] = parseFloat(sliderEls[key].value);
    valEls[key].textContent = state.draft[key].toFixed(2);
    createPreview.setCharacter(state.draft, "light", state.draftFaceData);
    renderStats(createStatsEl, computeStats(state.draft));
  });
}

exprSelect.addEventListener("change", () => {
  state.draft.expression = exprSelect.value;
  createPreview.setCharacter(state.draft, "light", state.draftFaceData);
  renderStats(createStatsEl, computeStats(state.draft));
});

btnRerollLeg.addEventListener("click", () => {
  state.draft.legLength = randomLegLength();
  syncDraftToUI();
  createFeedback.textContent = `足の長さを再抽選しました (${state.draft.legLength.toFixed(2)})`;
});

btnRandomize.addEventListener("click", () => {
  const keys = Object.keys(EXPRESSIONS);
  state.draftFaceData = null; // ランダム時はプレースホルダー顔に戻す
  state.draft = normalizeParams({
    eyeSize: Number(Math.random().toFixed(2)),
    mouthSize: Number(Math.random().toFixed(2)),
    browAngle: Number(Math.random().toFixed(2)),
    noseSize: Number(Math.random().toFixed(2)),
    legLength: randomLegLength(),
    expression: keys[Math.floor(Math.random() * keys.length)],
  });
  syncDraftToUI();
  createFeedback.textContent = "ランダムなパラメータと足の長さを生成しました";
});

btnSaveChar.addEventListener("click", () => {
  const count = state.roster.length + 1;
  const rawName = charNameInput.value.trim();
  const name = rawName || `BODY-${String(count).padStart(2, "0")}`;
  const source = state.draftFaceData?.isCamera ? "camera" : "manual";
  const created = createCharacter(name, state.draft, source, state.draftFaceData, "light");

  state.roster.push(created);
  state.forge.parentBId = created.id;
  state.battle.charAId = created.id;
  charNameInput.value = "";
  createFeedback.textContent = `「${created.name}」を登録しました（足の長さ:${created.params.legLength.toFixed(2)}）`;

  // 次のキャラクター作成用に足の長さを新しくランダム化
  state.draft.legLength = randomLegLength();
  syncDraftToUI();
  renderRoster();
});

// カメラ制御
let cameraLoopId = null;
function runCameraLoop() {
  if (!state.cameraActive) return;
  const detected = faceAnalyzer.detect(videoEl);
  if (detected) {
    const { features, landmarks } = detected;
    state.latestFaceFeatures = features;
    state.latestLandmarks = landmarks;
    cameraStatus.textContent =
      `検出中｜目:${features.eyeSize.toFixed(2)} 口:${features.mouthSize.toFixed(2)} 眉:${features.browAngle.toFixed(2)} 鼻:${features.noseSize.toFixed(2)} (${EXPRESSIONS[features.expression].label})`;

    if (chkLiveSync.checked) {
      const currentLeg = state.draft.legLength;
      state.draft = normalizeParams({ ...features, legLength: currentLeg });
      state.draftFaceData = extractFaceTextureFromVideo(videoEl, landmarks);
      syncDraftToUI();
    }
  } else if (detected === null) {
    cameraStatus.textContent = "顔が見つかりません（正面を向いてください）";
  }
  cameraLoopId = requestAnimationFrame(runCameraLoop);
}

btnCamStart.addEventListener("click", async () => {
  btnCamStart.disabled = true;
  try {
    await faceAnalyzer.init(videoEl, (msg) => {
      cameraStatus.textContent = msg;
    });
    state.cameraActive = true;
    videoPlaceholder.classList.add("hidden");
    cameraBadge.textContent = "ON";
    btnCamCapture.disabled = false;
    btnCamStop.disabled = false;
    runCameraLoop();
  } catch (err) {
    btnCamStart.disabled = false;
    cameraStatus.textContent = `カメラエラー: ${err.message}`;
  }
});

btnCamCapture.addEventListener("click", () => {
  if (!state.latestFaceFeatures || !state.latestLandmarks) {
    cameraStatus.textContent = "先に顔を検出させてください";
    return;
  }
  const currentLeg = state.draft.legLength;
  state.draft = normalizeParams({ ...state.latestFaceFeatures, legLength: currentLeg });
  state.draftFaceData = extractFaceTextureFromVideo(videoEl, state.latestLandmarks);
  chkLiveSync.checked = false;
  syncDraftToUI();
  createFeedback.textContent = "顔画像を切り抜いて反映しました（スライダーで体型を微調整できます）";
});

btnCamStop.addEventListener("click", () => {
  state.cameraActive = false;
  if (cameraLoopId) cancelAnimationFrame(cameraLoopId);
  faceAnalyzer.stop(videoEl);
  videoPlaceholder.classList.remove("hidden");
  cameraBadge.textContent = "OFF";
  btnCamStart.disabled = false;
  btnCamCapture.disabled = true;
  btnCamStop.disabled = true;
  cameraStatus.textContent = "停止中";
});

// Forge イベント
forgeParentA.addEventListener("change", () => {
  state.forge.parentAId = forgeParentA.value;
  renderForgeUI();
});
forgeParentB.addEventListener("change", () => {
  state.forge.parentBId = forgeParentB.value;
  renderForgeUI();
});

btnForgeCreate.addEventListener("click", () => {
  const parentA = getCharById(state.forge.parentAId);
  const parentB = getCharById(state.forge.parentBId);
  if (!parentA || !parentB) return;

  // Fusion時は足の長さもランダムに再生成する
  const child = fuseCharacters(parentA, parentB, state.forge.choices, nextCharId(), randomLegLength());
  const customName = forgeNameInput.value.trim();
  if (customName) child.name = customName;

  state.roster.push(child);
  state.battle.charAId = child.id;
  state.forge.previewLegLength = randomLegLength();
  forgeNameInput.value = "";
  forgeFeedback.textContent = `子キャラクター「${child.name}」を生成しました（足の長さ:${child.params.legLength.toFixed(2)}）`;
  renderRoster();
});

// Battle イベント
battleSelectA.addEventListener("change", () => {
  state.battle.charAId = battleSelectA.value;
});
battleSelectB.addEventListener("change", () => {
  state.battle.charBId = battleSelectB.value;
});

btnBattleStart.addEventListener("click", startBattleNow);
btnBattleRetry.addEventListener("click", startBattleNow);
btnWinnerRematch.addEventListener("click", startBattleNow);

window.addEventListener("resize", () => {
  createPreview.resize();
  forgePreview.resize();
  battleScene.resize();
});

// --- 初期描画 ---
syncDraftToUI();
renderRoster();
updateBattleHud({
  elapsed: 0,
  a: { name: state.roster[0].name, hp: state.roster[0].stats.hp, maxHp: state.roster[0].stats.hp },
  b: { name: state.roster[1].name, hp: state.roster[1].stats.hp, maxHp: state.roster[1].stats.hp },
});
