import * as THREE from "three";
import { buildCharacterRig } from "./characterMesh.js";

/**
 * Create / Forge 用の軽量3Dプレビューシーン
 * マウスドラッグで回転可能、パラメータ変化を即座に再構築して表示する
 */
export class PreviewScene {
  constructor(canvas, variant = "light") {
    this.canvas = canvas;
    this.variant = variant;
    this.rig = null;
    this.rotationY = 0.25;
    this.isDragging = false;
    this.lastX = 0;
    this.clock = new THREE.Clock();
    this.rafId = null;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(variant === "dark" ? 0x161616 : 0xf4f4f4);

    const w = Math.max(10, canvas.clientWidth || 360);
    const h = Math.max(10, canvas.clientHeight || 360);
    this.camera = new THREE.PerspectiveCamera(36, w / h, 0.1, 100);
    this.camera.position.set(0, 1.55, 4.4);
    this.camera.lookAt(0, 1.05, 0);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // モノクロの陰影がはっきり出るスタジオライティング
    const ambient = new THREE.AmbientLight(0xffffff, variant === "dark" ? 0.52 : 0.6);
    this.scene.add(ambient);

    const key = new THREE.DirectionalLight(0xffffff, variant === "dark" ? 1.55 : 1.35);
    key.position.set(3.5, 6, 4.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 16;
    const d = 2.8;
    key.shadow.camera.left = -d;
    key.shadow.camera.right = d;
    key.shadow.camera.top = d;
    key.shadow.camera.bottom = -d;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0xffffff, variant === "dark" ? 0.75 : 0.45);
    rim.position.set(-4, 3, -4);
    this.scene.add(rim);

    // 台座フロア
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(2.1, 48),
      new THREE.MeshStandardMaterial({
        color: variant === "dark" ? 0x222222 : 0xe8e8e8,
        roughness: 0.92,
      })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.72, 1.76, 48),
      new THREE.MeshBasicMaterial({
        color: variant === "dark" ? 0x525252 : 0xbdbdbd,
        side: THREE.DoubleSide,
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.004;
    this.scene.add(ring);

    this.pivot = new THREE.Group();
    this.scene.add(this.pivot);

    this._bindEvents();
    this.resize();
    this._animate();
  }

  _bindEvents() {
    this._onPointerDown = (e) => {
      this.isDragging = true;
      this.lastX = e.clientX;
      this.canvas.setPointerCapture?.(e.pointerId);
    };
    this._onPointerMove = (e) => {
      if (!this.isDragging) return;
      const dx = e.clientX - this.lastX;
      this.lastX = e.clientX;
      this.rotationY += dx * 0.012;
    };
    this._onPointerUp = () => {
      this.isDragging = false;
    };

    this.canvas.addEventListener("pointerdown", this._onPointerDown);
    window.addEventListener("pointermove", this._onPointerMove);
    window.addEventListener("pointerup", this._onPointerUp);
  }

  setCharacter(params, variant = this.variant, faceData = null) {
    if (this.rig) {
      this.pivot.remove(this.rig.root);
      this.rig.dispose();
    }
    this.rig = buildCharacterRig(params, variant, faceData);
    this.pivot.add(this.rig.root);

    // 身長に応じてカメラ距離を自動調整
    const topY =
      this.rig.dims.torsoCenterY +
      this.rig.dims.torsoHeight * 0.5 +
      this.rig.dims.headRadius * 1.9;
    const targetY = Math.max(0.8, topY * 0.48);
    const dist = Math.max(3.6, topY * 2.05);
    this.camera.position.set(0, targetY + 0.55, dist);
    this.camera.lookAt(0, targetY, 0);
  }

  resize() {
    const parent = this.canvas.parentElement;
    const w = Math.max(10, parent ? parent.clientWidth : this.canvas.clientWidth || 360);
    const h = Math.max(10, parent ? parent.clientHeight : this.canvas.clientHeight || 360);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  _animate() {
    this.rafId = requestAnimationFrame(() => this._animate());
    const t = this.clock.getElapsedTime();

    if (!this.isDragging) {
      this.rotationY += 0.004;
    }
    this.pivot.rotation.y = this.rotationY;

    // 生きてる感じの微かなぐにゃ揺れ
    if (this.rig) {
      const d = this.rig.dims;
      this.rig.parts.torso.position.y = d.torsoCenterY + Math.sin(t * 2.8) * 0.035;
      this.rig.parts.torso.rotation.z = Math.sin(t * 1.9) * 0.04;
      this.rig.parts.armL.rotation.z = 0.08 + Math.sin(t * 2.4) * 0.06;
      this.rig.parts.armR.rotation.z = -0.08 - Math.sin(t * 2.4) * 0.06;
      // プレビューで回転させても顔（頭部）が常にカメラ側を向くように固定
      this.rig.parts.head.lookAt(this.camera.position);
    }

    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.canvas.removeEventListener("pointerdown", this._onPointerDown);
    window.removeEventListener("pointermove", this._onPointerMove);
    window.removeEventListener("pointerup", this._onPointerUp);
    if (this.rig) this.rig.dispose();
    this.renderer.dispose();
  }
}
