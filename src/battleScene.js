import * as THREE from "three";
import * as CANNON from "cannon-es";
import { buildCharacterRig } from "./characterMesh.js";
import { EXPRESSIONS } from "./state.js";

/**
 * Three.js + cannon-es による 1vs1 物理演算オートバトルシーン
 */
export class BattleScene {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.onUpdate = callbacks.onUpdate ?? (() => {});
    this.onFinish = callbacks.onFinish ?? (() => {});

    this.rafId = null;
    this.isRunning = false;
    this.isFinished = false;
    this.lastTime = 0;
    this.elapsed = 0;
    this.shake = 0;
    this.hitCooldown = new Map();
    this.effects = [];

    this.fighters = [];
    this.world = null;

    this._initThree();
    this.resize();
  }

  _initThree() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf2f2f2);
    this.scene.fog = new THREE.Fog(0xf2f2f2, 14, 34);

    const w = Math.max(10, this.canvas.clientWidth || 800);
    const h = Math.max(10, this.canvas.clientHeight || 480);
    this.camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 100);
    this.camera.position.set(0, 4.6, 10.2);
    this.camera.lookAt(0, 1.1, 0);

    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // モノクロームで立体感が際立つライティング
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.56));

    const sun = new THREE.DirectionalLight(0xffffff, 1.35);
    sun.position.set(7, 13, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sd = 8;
    sun.shadow.camera.left = -sd;
    sun.shadow.camera.right = sd;
    sun.shadow.camera.top = sd;
    sun.shadow.camera.bottom = -sd;
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 30;
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0xffffff, 0.42);
    rim.position.set(-8, 6, -7);
    this.scene.add(rim);

    // アリーナ床（白黒グリッド＋円形リング）
    const floor = new THREE.Mesh(
      new THREE.CylinderGeometry(7.6, 8.0, 0.3, 48),
      new THREE.MeshStandardMaterial({ color: 0xe6e6e6, roughness: 0.92 })
    );
    floor.position.y = -0.15;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const grid = new THREE.GridHelper(14, 14, 0x999999, 0xd0d0d0);
    grid.position.y = 0.005;
    this.scene.add(grid);

    const boundary = new THREE.Mesh(
      new THREE.RingGeometry(6.6, 6.72, 64),
      new THREE.MeshBasicMaterial({ color: 0x262626, side: THREE.DoubleSide })
    );
    boundary.rotation.x = -Math.PI / 2;
    boundary.position.y = 0.01;
    this.scene.add(boundary);

    this.fighterGroup = new THREE.Group();
    this.scene.add(this.fighterGroup);

    this.fxGroup = new THREE.Group();
    this.scene.add(this.fxGroup);
  }

  _clearBattle() {
    for (const f of this.fighters) {
      this.fighterGroup.remove(f.rig.root);
      f.rig.dispose();
    }
    this.fighters = [];

    while (this.fxGroup.children.length > 0) {
      const m = this.fxGroup.children[0];
      m.geometry?.dispose();
      m.material?.dispose();
      this.fxGroup.remove(m);
    }
    this.effects = [];
    this.hitCooldown.clear();
  }

  startBattle(charA, charB) {
    this._clearBattle();
    this.elapsed = 0;
    this.isRunning = true;
    this.isFinished = false;
    this.shake = 0;

    // 物理ワールド初期化
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -16, 0),
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = false;
    this.world.solver.iterations = 10;

    const floorMat = new CANNON.Material("floor");
    const bodyMat = new CANNON.Material("body");
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(floorMat, bodyMat, {
        friction: 0.45,
        restitution: 0.18,
      })
    );
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(bodyMat, bodyMat, {
        friction: 0.25,
        restitution: 0.42,
      })
    );

    // 地面
    const groundBody = new CANNON.Body({
      mass: 0,
      material: floorMat,
      shape: new CANNON.Plane(),
    });
    groundBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(groundBody);

    // 左右に配置（Aは左・ライトグレー、Bは右・ダークグレー）
    const fA = this._spawnFighter(charA, "A", -3.1, "light", bodyMat);
    const fB = this._spawnFighter(charB, "B", 3.1, "dark", bodyMat);
    this.fighters = [fA, fB];

    this.onUpdate(this._getHudSnapshot());

    if (!this.rafId) {
      this.lastTime = performance.now();
      this._loop(this.lastTime);
    }
  }

  _spawnFighter(charData, team, spawnX, variant, physMat) {
    const rig = buildCharacterRig(charData.params, variant, charData.faceData);
    const d = rig.dims;
    const stats = charData.stats;
    const expr = EXPRESSIONS[charData.params.expression];

    // Battleではパーツをワールド座標の剛体に直接同期させるため root に直置き
    this.fighterGroup.add(rig.root);

    const torsoMass = Math.max(1.4, stats.mass * 0.56);
    const headMass = Math.max(0.45, stats.mass * 0.18 + charData.params.eyeSize * 0.8);
    const limbMass = Math.max(0.28, stats.mass * 0.08);

    const baseRot = new CANNON.Quaternion();
    baseRot.setFromEuler(0, team === "A" ? Math.PI / 2 : -Math.PI / 2, 0);

    const makeBody = (mass, shape, localPos) => {
      const b = new CANNON.Body({
        mass,
        material: physMat,
        shape,
        linearDamping: 0.25,
        angularDamping: 0.42,
      });
      const offset = baseRot.vmult(new CANNON.Vec3(localPos[0], localPos[1], localPos[2]));
      b.position.set(spawnX + offset.x, offset.y, offset.z);
      b.quaternion.copy(baseRot);
      b.userData = { team };
      this.world.addBody(b);
      return b;
    };

    const yLift = 0.18;
    const hipOffsetX = d.torsoWidth * 0.3;
    const shoulderOffsetX = d.torsoWidth * 0.56 + d.armRadius * 0.6;
    const shoulderY = d.torsoCenterY + d.torsoHeight * 0.28;

    const torso = makeBody(
      torsoMass,
      new CANNON.Box(
        new CANNON.Vec3(d.torsoWidth * 0.46, d.torsoHeight * 0.46, d.torsoDepth * 0.46)
      ),
      [0, d.torsoCenterY + yLift, 0]
    );

    const head = makeBody(
      headMass,
      new CANNON.Sphere(d.headRadius * 0.92),
      [0, d.torsoCenterY + d.torsoHeight * 0.5 + d.headRadius * 0.88 + yLift, 0]
    );

    const legL = makeBody(
      limbMass,
      new CANNON.Box(new CANNON.Vec3(d.legRadius * 0.9, d.legLength * 0.45, d.legRadius * 0.9)),
      [-hipOffsetX, d.legLength * 0.5 + yLift, 0]
    );
    const legR = makeBody(
      limbMass,
      new CANNON.Box(new CANNON.Vec3(d.legRadius * 0.9, d.legLength * 0.45, d.legRadius * 0.9)),
      [hipOffsetX, d.legLength * 0.5 + yLift, 0]
    );

    const armL = makeBody(
      limbMass,
      new CANNON.Box(new CANNON.Vec3(d.armRadius * 0.9, d.armLength * 0.45, d.armRadius * 0.9)),
      [-shoulderOffsetX, shoulderY - d.armLength * 0.32 + yLift, 0]
    );
    const armR = makeBody(
      limbMass,
      new CANNON.Box(new CANNON.Vec3(d.armRadius * 0.9, d.armLength * 0.45, d.armRadius * 0.9)),
      [shoulderOffsetX, shoulderY - d.armLength * 0.32 + yLift, 0]
    );

    // 関節コンストレイント（ぐにゃぐにゃ揺れるけど抜けない）
    const addJoint = (bA, pA, bB, pB, angle = 0.65, twist = 0.4) => {
      const c = new CANNON.ConeTwistConstraint(bA, bB, {
        pivotA: new CANNON.Vec3(...pA),
        pivotB: new CANNON.Vec3(...pB),
        axisA: new CANNON.Vec3(0, 1, 0),
        axisB: new CANNON.Vec3(0, 1, 0),
        angle,
        twistAngle: twist,
      });
      this.world.addConstraint(c);
    };

    // 首（頭が大きいとぐらぐら揺れやすい）
    addJoint(
      torso,
      [0, d.torsoHeight * 0.5, 0],
      head,
      [0, -d.headRadius * 0.85, 0],
      0.42 + charData.params.eyeSize * 0.38,
      0.35
    );

    // 股関節
    addJoint(
      torso,
      [-hipOffsetX, -d.torsoHeight * 0.44, 0],
      legL,
      [0, d.legLength * 0.44, 0],
      0.72,
      0.25
    );
    addJoint(
      torso,
      [hipOffsetX, -d.torsoHeight * 0.44, 0],
      legR,
      [0, d.legLength * 0.44, 0],
      0.72,
      0.25
    );

    // 肩（大きくぶん回せるように柔らかめ）
    addJoint(
      torso,
      [-shoulderOffsetX, d.torsoHeight * 0.28, 0],
      armL,
      [0, d.armLength * 0.36, 0],
      1.25,
      0.6
    );
    addJoint(
      torso,
      [shoulderOffsetX, d.torsoHeight * 0.28, 0],
      armR,
      [0, d.armLength * 0.36, 0],
      1.25,
      0.6
    );

    const fighter = {
      team,
      charData,
      rig,
      stats,
      expr,
      hp: stats.hp,
      maxHp: stats.hp,
      alive: true,
      phaseOffset: team === "A" ? 0 : Math.PI * 0.65,
      bodies: { torso, head, legL, legR, armL, armR },
    };

    // 衝突イベントでダメージ判定
    const allBodies = [torso, head, legL, legR, armL, armR];
    for (const b of allBodies) {
      b.addEventListener("collide", (e) => {
        if (!this.isRunning || this.isFinished) return;
        const other = e.body;
        if (!other?.userData?.team || other.userData.team === team) return;
        this._handleCollision(fighter, other.userData.team, e);
      });
    }

    return fighter;
  }

  _handleCollision(attacker, targetTeam, event) {
    const key = `${attacker.team}->${targetTeam}`;
    const lastHit = this.hitCooldown.get(key) ?? -10;
    if (this.elapsed - lastHit < 0.26) return;

    const target = this.fighters.find((f) => f.team === targetTeam);
    if (!target || !target.alive || !attacker.alive) return;

    const impact = Math.abs(event.contact.getImpactVelocityAlongNormal());
    if (impact < 0.85) return;

    this.hitCooldown.set(key, this.elapsed);

    // 造形＆ステータスに応じたダメージ（スピード・攻撃力・かくばり・衝突速度）
    const rawDamage =
      attacker.stats.attack * 0.56 +
      impact * (1.35 + attacker.charData.params.browAngle * 0.85) +
      attacker.expr.energy * 3.0;
    const damage = Math.max(4, Math.round(rawDamage));

    target.hp = Math.max(0, target.hp - damage);
    this.shake = Math.min(0.28, this.shake + Math.min(0.18, impact * 0.028));

    // ノックバック（重い胴体は吹き飛びにくい）
    const dir = new THREE.Vector3()
      .subVectors(
        new THREE.Vector3(target.bodies.torso.position.x, 0, target.bodies.torso.position.z),
        new THREE.Vector3(attacker.bodies.torso.position.x, 0, attacker.bodies.torso.position.z)
      )
      .normalize();
    const knock = (4.8 + impact * 1.15) * (1 + attacker.stats.restitution * 0.6);
    target.bodies.torso.applyImpulse(new CANNON.Vec3(dir.x * knock, 2.5, dir.z * knock));

    // ヒットリング演出（接触点のワールド座標）
    const cp = event.contact.bi.position.vadd(event.contact.ri);
    this._spawnHitRing(cp.x, Math.max(0.35, cp.y), cp.z, target.team === "B" ? 0x111111 : 0xffffff);

    if (target.hp <= 0) {
      target.alive = false;
      this._finishBattle(attacker.team);
    }

    this.onUpdate(this._getHudSnapshot());
  }

  _spawnHitRing(x, y, z, color) {
    const geom = new THREE.RingGeometry(0.16, 0.25, 24);
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(x, y, z);
    mesh.lookAt(this.camera.position);
    this.fxGroup.add(mesh);
    this.effects.push({ mesh, age: 0, life: 0.34 });
  }

  _finishBattle(winnerTeam) {
    this.isFinished = true;
    const winner = this.fighters.find((f) => f.team === winnerTeam);
    this.onFinish({
      winnerTeam,
      winnerName: winner?.charData.name ?? winnerTeam,
      elapsed: this.elapsed,
      hud: this._getHudSnapshot(),
    });
  }

  _stepAI(dt) {
    const [a, b] = this.fighters;
    if (!a || !b) return;

    const pairs = [
      [a, b],
      [b, a],
    ];

    for (const [me, foe] of pairs) {
      const torso = me.bodies.torso;
      const d = me.rig.dims;

      // 生存中のみ直立バネと突進・腕振りを行う。負けたらぐにゃっと脱力！
      if (me.alive) {
        // 1. アリーナ中央方向への軽い補正（場外落ち防止）
        const distFromCenter = Math.hypot(torso.position.x, torso.position.z);
        if (distFromCenter > 5.8) {
          const pull = (distFromCenter - 5.8) * 18;
          torso.applyForce(
            new CANNON.Vec3(
              (-torso.position.x / distFromCenter) * pull,
              0,
              (-torso.position.z / distFromCenter) * pull
            )
          );
        }

        // 2. 柔らかい直立スプリング（頭デッカチ・長い脚ほど揺れる）
        const desiredY = d.torsoCenterY + 0.08;
        const heightErr = desiredY - torso.position.y;
        const uprightBoost = Math.max(-18, Math.min(72, heightErr * 95 - torso.velocity.y * 12));
        torso.applyForce(new CANNON.Vec3(0, uprightBoost * torso.mass * 0.48, 0));

        // 姿勢を戻すトルク
        const upWorld = torso.quaternion.vmult(new CANNON.Vec3(0, 1, 0));
        const tiltAxis = upWorld.cross(new CANNON.Vec3(0, 1, 0));
        const stiffness = Math.max(8, 28 - me.stats.wobble * 14);
        torso.torque.x += tiltAxis.x * stiffness * torso.mass - torso.angularVelocity.x * 4.5 * torso.mass;
        torso.torque.y += -torso.angularVelocity.y * 2.5 * torso.mass;
        torso.torque.z += tiltAxis.z * stiffness * torso.mass - torso.angularVelocity.z * 4.5 * torso.mass;

        // 3. 相手方向へ向かう推進力 & ぴょこぴょこ揺れ
        const dx = foe.bodies.torso.position.x - torso.position.x;
        const dz = foe.bodies.torso.position.z - torso.position.z;
        const dist = Math.max(0.01, Math.hypot(dx, dz));
        const nx = dx / dist;
        const nz = dz / dist;

        // 相手の方へじわじわ向きを合わせる
        const fwd = torso.quaternion.vmult(new CANNON.Vec3(0, 0, 1));
        const yawCross = fwd.x * nz - fwd.z * nx;
        torso.torque.y -= yawCross * 18 * torso.mass;

        const pace = Math.sin(this.elapsed * (5.2 + me.stats.speed * 0.45) + me.phaseOffset);
        const targetDist = me.stats.reach * 0.9;
        const moveMul = dist > targetDist ? 1.0 : 0.45 + 0.35 * Math.max(0, pace);
        const drive = me.stats.speed * 7.2 * moveMul * (me.alive && !this.isFinished ? 1 : 0.15);

        torso.applyForce(
          new CANNON.Vec3(nx * drive, Math.max(0, pace) * me.expr.energy * 11, nz * drive)
        );

        // 4. 足をバタバタ踏み出す & 腕をぶん回す
        const swing = pace * (16 + me.expr.energy * 14);
        me.bodies.legL.applyForce(new CANNON.Vec3(nx * swing * 0.45, 0, nz * swing * 0.45));
        me.bodies.legR.applyForce(new CANNON.Vec3(-nx * swing * 0.45, 0, -nz * swing * 0.45));

        const punchPhase = Math.sin(this.elapsed * (7.2 + me.expr.energy * 4.0) + me.phaseOffset);
        const punchL = Math.max(0, punchPhase) * (14 + me.stats.attack * 0.8);
        const punchR = Math.max(0, -punchPhase) * (14 + me.stats.attack * 0.8);
        me.bodies.armL.applyForce(new CANNON.Vec3(nx * punchL, 2.5, nz * punchL));
        me.bodies.armR.applyForce(new CANNON.Vec3(nx * punchR, 2.5, nz * punchR));

        // 頭が揺れるコミカル感
        me.bodies.head.applyForce(
          new CANNON.Vec3(
            -nz * Math.sin(this.elapsed * 4.3 + me.phaseOffset) * 3.5 * me.stats.wobble,
            0,
            nx * Math.sin(this.elapsed * 4.3 + me.phaseOffset) * 3.5 * me.stats.wobble
          )
        );
      }

      // 5. Three.jsメッシュへ物理座標・回転を同期
      for (const partName of ["torso", "head", "legL", "legR", "armL", "armR"]) {
        const body = me.bodies[partName];
        const mesh = me.rig.parts[partName];
        mesh.position.set(body.position.x, body.position.y, body.position.z);
        if (partName === "head") {
          // 物理演算でぐにゃぐにゃ動いても顔（頭部）が常にカメラ側を向くように固定
          mesh.lookAt(this.camera.position);
        } else {
          mesh.quaternion.set(
            body.quaternion.x,
            body.quaternion.y,
            body.quaternion.z,
            body.quaternion.w
          );
        }
      }
    }

    // カメラが2体の中央を心地よく追う
    const midX = (a.bodies.torso.position.x + b.bodies.torso.position.x) * 0.5;
    const midZ = (a.bodies.torso.position.z + b.bodies.torso.position.z) * 0.5;
    const separation = Math.hypot(
      a.bodies.torso.position.x - b.bodies.torso.position.x,
      a.bodies.torso.position.z - b.bodies.torso.position.z
    );
    const camZ = Math.max(7.8, Math.min(13.5, 6.2 + separation * 0.95));
    const camY = Math.max(3.8, 3.0 + separation * 0.35);

    this.shake = Math.max(0, this.shake - dt * 1.4);
    const sx = (Math.random() - 0.5) * this.shake;
    const sy = (Math.random() - 0.5) * this.shake;

    this.camera.position.lerp(new THREE.Vector3(midX + sx, camY + sy, midZ + camZ), 0.08);
    this.camera.lookAt(midX, 1.05, midZ);
  }

  _updateEffects(dt) {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.age += dt;
      const p = fx.age / fx.life;
      if (p >= 1) {
        this.fxGroup.remove(fx.mesh);
        fx.mesh.geometry.dispose();
        fx.mesh.material.dispose();
        this.effects.splice(i, 1);
      } else {
        const s = 1 + p * 3.8;
        fx.mesh.scale.set(s, s, s);
        fx.mesh.material.opacity = 1 - p;
        fx.mesh.lookAt(this.camera.position);
      }
    }
  }

  _getHudSnapshot() {
    const a = this.fighters[0];
    const b = this.fighters[1];
    return {
      elapsed: this.elapsed,
      isFinished: this.isFinished,
      a: a ? { name: a.charData.name, hp: a.hp, maxHp: a.maxHp, stats: a.stats } : null,
      b: b ? { name: b.charData.name, hp: b.hp, maxHp: b.maxHp, stats: b.stats } : null,
    };
  }

  _loop(now) {
    this.rafId = requestAnimationFrame((t) => this._loop(t));
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    if (this.isRunning && this.world) {
      if (!this.isFinished) {
        this.elapsed += dt;
      }
      this._stepAI(dt);
      this.world.step(1 / 60, dt, 3);
      this._updateEffects(dt);
    }

    // カメラ位置更新後に全キャラクターの頭部をカメラ方向へ揃える
    for (const f of this.fighters) {
      f.rig.parts.head.lookAt(this.camera.position);
    }

    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const parent = this.canvas.parentElement;
    const w = Math.max(10, parent ? parent.clientWidth : this.canvas.clientWidth || 800);
    const h = Math.max(10, parent ? parent.clientHeight : this.canvas.clientHeight || 480);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  dispose() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this._clearBattle();
    this.renderer.dispose();
  }
}
