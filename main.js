
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

const CONFIG = {
    colors: {
        bg: 0x000000,
        champagneGold: 0xffd966,
        deepGreen: 0x03180a,
        accentRed: 0x990000,
    },
    particles: {
        count: 2500,
        dustCount: 2500,
        treeHeight: 24,
        treeRadius: 8
    },
    camera: {
        z: 50
    },
    interaction: {
        swipeSensitivity: 0.005,
    }
};

const STATE = {
    mode: 'TREE',
    controlMode: 'INTERACTIVE',
    focusIndex: -1,
    focusTarget: null,
    input: {
        x: 0,
        y: 0,
        isActive: false
    },
    rotation: { x: 0, y: 0 },
    hand: { detected: false, x: 0, y: 0 }
};

let scene, camera, renderer, composer;
let mainGroup;
let clock = new THREE.Clock();
let particleSystem = [];
let photoMeshGroup = new THREE.Group();
let caneTexture;

let handLandmarker, video, webcamCanvas, webcamCtx;
let lastVideoTime = -1;
let webcamRunning = false;

let touchStart = { x: 0, y: 0 };
let currentRotation = { x: 0, y: 0 };
let isLoading = true;

async function init() {
    initThree();
    setupEnvironment();
    setupLights();
    createTextures();
    createParticles();
    createDust();
    setupPostProcessing();
    setupEvents();

    await initMediaPipe();

    const loader = document.getElementById('loader');
    if (loader) {
        setTimeout(() => {
            loader.style.opacity = 0;
            isLoading = false;
            setTimeout(() => loader.remove(), 800);
        }, 2500);
    }

    animate();
}

function initThree() {
    const container = document.getElementById('canvas-container');
    scene = new THREE.Scene();
    scene.background = new THREE.Color(CONFIG.colors.bg);
    scene.fog = new THREE.FogExp2(CONFIG.colors.bg, 0.01);

    camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 1000);
    camera.position.set(0, 2, 100);

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ReinhardToneMapping;
    renderer.toneMappingExposure = 2.2;
    container.appendChild(renderer.domElement);

    mainGroup = new THREE.Group();
    scene.add(mainGroup);
}

function setupEnvironment() {
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
}

function setupLights() {
    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    scene.add(ambient);

    const innerLight = new THREE.PointLight(0xffaa00, 2, 20);
    innerLight.position.set(0, 5, 0);
    mainGroup.add(innerLight);

    const spotGold = new THREE.SpotLight(0xffcc66, 1200);
    spotGold.position.set(30, 40, 40);
    spotGold.angle = 0.5;
    spotGold.penumbra = 0.5;
    scene.add(spotGold);

    const spotBlue = new THREE.SpotLight(0x6688ff, 600);
    spotBlue.position.set(-30, 20, -30);
    scene.add(spotBlue);

    const fill = new THREE.DirectionalLight(0xffeebb, 0.8);
    fill.position.set(0, 0, 50);
    scene.add(fill);
}

function setupPostProcessing() {
    const renderScene = new RenderPass(scene, camera);
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 1.5, 0.4, 0.85);
    bloomPass.threshold = 0.7;
    bloomPass.strength = 0.45;
    bloomPass.radius = 0.4;

    composer = new EffectComposer(renderer);
    composer.addPass(renderScene);
    composer.addPass(bloomPass);
}

function createTextures() {
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = '#880000';
    ctx.beginPath();
    for (let i = -128; i < 256; i += 32) {
        ctx.moveTo(i, 0); ctx.lineTo(i + 32, 128); ctx.lineTo(i + 16, 128); ctx.lineTo(i - 16, 0);
    }
    ctx.fill();
    caneTexture = new THREE.CanvasTexture(canvas);
    caneTexture.wrapS = THREE.RepeatWrapping;
    caneTexture.wrapT = THREE.RepeatWrapping;
    caneTexture.repeat.set(3, 3);
}

class Particle {
    constructor(mesh, type, isDust = false) {
        this.mesh = mesh;
        this.type = type;
        this.isDust = isDust;

        this.posTree = new THREE.Vector3();
        this.posScatter = new THREE.Vector3();
        this.baseScale = mesh.scale.x;
        const speedMult = (type === 'PHOTO') ? 0.3 : 2.0;

        this.spinSpeed = new THREE.Vector3(
            (Math.random() - 0.5) * speedMult,
            (Math.random() - 0.5) * speedMult,
            (Math.random() - 0.5) * speedMult
        );
        this.calculatePositions();
    }

    calculatePositions() {
        const h = CONFIG.particles.treeHeight;
        const halfH = h / 2;
        let t = Math.random();
        t = Math.pow(t, 0.8);
        const y = (t * h) - halfH;
        let rMax = CONFIG.particles.treeRadius * (1.0 - t);
        if (rMax < 0.5) rMax = 0.5;
        const angle = t * 50 * Math.PI + Math.random() * Math.PI;
        const r = rMax * (0.8 + Math.random() * 0.4);
        this.posTree.set(Math.cos(angle) * r, y, Math.sin(angle) * r);

        let rScatter = this.isDust ? (12 + Math.random() * 20) : (8 + Math.random() * 12);
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        this.posScatter.set(
            rScatter * Math.sin(phi) * Math.cos(theta),
            rScatter * Math.sin(phi) * Math.sin(theta),
            rScatter * Math.cos(phi)
        );
    }

    update(dt, mode, focusTargetMesh) {
        let target = this.posTree;
        if (mode === 'SCATTER') target = this.posScatter;
        else if (mode === 'FOCUS') {
            if (this.mesh === focusTargetMesh) {
                const desiredWorldPos = new THREE.Vector3(0, 0, 42);
                const invMatrix = new THREE.Matrix4().copy(mainGroup.matrixWorld).invert();
                target = desiredWorldPos.applyMatrix4(invMatrix);
            } else {
                target = this.posScatter;
            }
        }

        const lerpSpeed = (mode === 'FOCUS' && this.mesh === focusTargetMesh) ? 5.0 : 2.0;
        this.mesh.position.lerp(target, lerpSpeed * dt);

        if (this.type === 'PHOTO') {
            this.mesh.lookAt(camera.position);
        } else {
            if (mode === 'SCATTER') {
                this.mesh.rotation.x += this.spinSpeed.x * dt;
                this.mesh.rotation.y += this.spinSpeed.y * dt;
                this.mesh.rotation.z += this.spinSpeed.z * dt;
            } else if (mode === 'TREE') {
                this.mesh.rotation.x = THREE.MathUtils.lerp(this.mesh.rotation.x, 0, dt);
                this.mesh.rotation.z = THREE.MathUtils.lerp(this.mesh.rotation.z, 0, dt);
                this.mesh.rotation.y += 0.5 * dt;
            }
        }

        if (mode === 'FOCUS' && this.mesh === focusTargetMesh && this.type !== 'PHOTO') {
            this.mesh.lookAt(camera.position);
        }

        let s = this.baseScale;
        if (this.isDust) {
            s = this.baseScale * (0.8 + 0.4 * Math.sin(clock.elapsedTime * 4 + this.mesh.id));
            if (mode === 'TREE') s = 0;
        } else if (mode === 'SCATTER' && this.type === 'PHOTO') {
            s = this.baseScale * 2.5;
        } else if (mode === 'FOCUS') {
            if (this.mesh === focusTargetMesh) s = 6.0;
            else s = this.baseScale * 0.8;
        }
        this.mesh.scale.lerp(new THREE.Vector3(s, s, s), 4 * dt);
    }
}

function createParticles() {
    const gemGeo = new THREE.IcosahedronGeometry(0.25, 0);
    const starPointGeo = new THREE.OctahedronGeometry(0.2, 0);

    const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, -0.5, 0), new THREE.Vector3(0, 0.3, 0),
        new THREE.Vector3(0.1, 0.5, 0), new THREE.Vector3(0.3, 0.4, 0)
    ]);
    const candyGeo = new THREE.TubeGeometry(curve, 16, 0.08, 8, false);

    const goldMat = new THREE.MeshStandardMaterial({
        color: CONFIG.colors.champagneGold,
        metalness: 1.0, roughness: 0.1,
        envMapIntensity: 2.0,
        emissive: 0x886600,
        emissiveIntensity: 0.5
    });

    const glowStarMat = new THREE.MeshStandardMaterial({
        color: 0xffffee,
        emissive: 0xffaa00,
        emissiveIntensity: 2.0,
        metalness: 0.8, roughness: 0
    });

    const greenMat = new THREE.MeshStandardMaterial({
        color: CONFIG.colors.deepGreen,
        metalness: 0.2, roughness: 0.8,
        emissive: 0x002200,
        emissiveIntensity: 0.2
    });
    const redMat = new THREE.MeshPhysicalMaterial({
        color: CONFIG.colors.accentRed,
        metalness: 0.3, roughness: 0.2, clearcoat: 1.0,
        emissive: 0x330000
    });
    const candyMat = new THREE.MeshStandardMaterial({ map: caneTexture, roughness: 0.4 });

    for (let i = 0; i < CONFIG.particles.count; i++) {
        const rand = Math.random();
        let mesh, type;

        if (rand < 0.30) {
            mesh = new THREE.Mesh(starPointGeo, glowStarMat);
            type = 'GLOW_STAR';
        } else if (rand < 0.60) {
            mesh = new THREE.Mesh(gemGeo, goldMat);
            type = 'GOLD_GEM';
        } else if (rand < 0.90) {
            mesh = new THREE.Mesh(starPointGeo, greenMat);
            type = 'CRYSTAL';
        } else if (rand < 0.97) {
            mesh = new THREE.Mesh(gemGeo, redMat);
            type = 'RUBY';
        } else {
            mesh = new THREE.Mesh(candyGeo, candyMat);
            type = 'CANE';
        }

        const s = 0.4 + Math.random() * 0.5;
        mesh.scale.set(s, s, s);
        mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);

        mainGroup.add(mesh);
        particleSystem.push(new Particle(mesh, type, false));
    }

    const topStarGeo = new THREE.OctahedronGeometry(1.5, 0);
    const topStarMat = new THREE.MeshStandardMaterial({
        color: 0xffdd88,
        emissive: 0xffcc00,
        emissiveIntensity: 5.0,
        metalness: 1.0, roughness: 0,
        toneMapped: false
    });
    const star = new THREE.Mesh(topStarGeo, topStarMat);
    star.position.set(0, CONFIG.particles.treeHeight / 2 + 1.2, 0);

    const starLight = new THREE.PointLight(0xffaa00, 5, 20);
    starLight.position.set(0, 0, 0);
    star.add(starLight);

    mainGroup.add(star);

    mainGroup.add(photoMeshGroup);
}

function createDust() {
    const geo = new THREE.TetrahedronGeometry(0.08, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffeebb, transparent: true, opacity: 0.8 });

    for (let i = 0; i < CONFIG.particles.dustCount; i++) {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.scale.setScalar(0.5 + Math.random());
        mainGroup.add(mesh);
        particleSystem.push(new Particle(mesh, 'DUST', true));
    }
}

function addPhotoToScene(texture) {
    const imageAspect = texture.image.width / texture.image.height;
    const aspect = 1.0;

    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;

    if (imageAspect > aspect) {
        texture.repeat.set(aspect / imageAspect, 1);
        texture.offset.x = (1 - (aspect / imageAspect)) / 2;
    } else {
        texture.repeat.set(1, imageAspect / aspect);
        texture.offset.y = (1 - (imageAspect / aspect)) / 2;
    }

    const frameGeo = new THREE.BoxGeometry(1.4, 1.4, 0.05);
    const frameMat = new THREE.MeshStandardMaterial({
        color: CONFIG.colors.champagneGold,
        metalness: 0.2,
        roughness: 0.8
    });
    const frame = new THREE.Mesh(frameGeo, frameMat);
    const photoGeo = new THREE.PlaneGeometry(1.2, 1.2);
    const photoMat = new THREE.MeshBasicMaterial({ map: texture });
    const photo = new THREE.Mesh(photoGeo, photoMat);
    photo.position.z = 0.04;

    const group = new THREE.Group();
    group.add(frame);
    group.add(photo);
    const s = 0.8;
    group.scale.set(s, s, s);
    photoMeshGroup.add(group);
    particleSystem.push(new Particle(group, 'PHOTO', false));
}

function handleImageUpload(e) {
    const files = e.target.files;
    if (!files.length) return;
    Array.from(files).forEach(f => {
        const reader = new FileReader();
        reader.onload = (ev) => {
            new THREE.TextureLoader().load(ev.target.result, (t) => {
                t.colorSpace = THREE.SRGBColorSpace;
                addPhotoToScene(t);
            });
        }
        reader.readAsDataURL(f);
    });
}

async function initMediaPipe() {
    video = document.getElementById('webcam');
    webcamCanvas = document.getElementById('webcam-preview');
    webcamCtx = webcamCanvas.getContext('2d');
    webcamCanvas.width = 160; webcamCanvas.height = 120;

    const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm"
    );
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
            modelAssetPath: `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`,
            delegate: "GPU"
        },
        runningMode: "VIDEO",
        numHands: 1
    });
}

function startWebcam() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    navigator.mediaDevices.getUserMedia({ video: true }).then((stream) => {
        video.srcObject = stream;
        video.addEventListener("loadeddata", () => {
            webcamRunning = true;
            predictWebcam();
        });
        document.getElementById('webcam-wrapper').classList.add('visible');
    });
}

function stopWebcam() {
    webcamRunning = false;
    if (video.srcObject) {
        const tracks = video.srcObject.getTracks();
        tracks.forEach(track => track.stop());
        video.srcObject = null;
    }
    document.getElementById('webcam-wrapper').classList.remove('visible');
}

async function predictWebcam() {
    if (!webcamRunning) return;
    if (video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        if (handLandmarker) {
            const result = handLandmarker.detectForVideo(video, performance.now());
            processGestures(result);
        }
    }
    requestAnimationFrame(predictWebcam);
}

function processGestures(result) {
    if (result.landmarks && result.landmarks.length > 0) {
        STATE.hand.detected = true;
        const lm = result.landmarks[0];
        STATE.hand.x = (lm[9].x - 0.5) * 2;
        STATE.hand.y = (lm[9].y - 0.5) * 2;

        const wrist = lm[0];
        const middleMCP = lm[9];
        const scale = Math.hypot(middleMCP.x - wrist.x, middleMCP.y - wrist.y);
        STATE.hand.scale = scale;

        const dIndex = Math.hypot(lm[8].x - wrist.x, lm[8].y - wrist.y);
        const dMiddle = Math.hypot(lm[12].x - wrist.x, lm[12].y - wrist.y);
        const dRing = Math.hypot(lm[16].x - wrist.x, lm[16].y - wrist.y);
        const dPinky = Math.hypot(lm[20].x - wrist.x, lm[20].y - wrist.y);

        const isPalm = (dIndex > 0.25) && (dMiddle > 0.25) && (dRing > 0.25) && (dPinky > 0.25);
        const isFist = (dIndex < 0.2) && (dMiddle < 0.2) && (dRing < 0.2) && (dPinky < 0.2);

        if (isPalm) {
            if (STATE.mode === 'FOCUS' || STATE.mode === 'TREE') {
                STATE.mode = 'SCATTER';
                STATE.focusTarget = null;
            }
        } else if (isFist) {
            STATE.mode = 'TREE';
            STATE.focusTarget = null;
        }
    } else {
        STATE.hand.detected = false;
        STATE.hand.scale = null;
    }
}

function setControlMode(mode) {
    STATE.controlMode = mode;
    const btnTouch = document.getElementById('btn-touch');
    const btnCam = document.getElementById('btn-cam');

    if (mode === 'WEBCAM') {
        btnTouch.classList.remove('active');
        btnCam.classList.add('active');
        startWebcam();
    } else {
        btnTouch.classList.add('active');
        btnCam.classList.remove('active');
        stopWebcam();
    }
}

function setupEvents() {
    window.addEventListener('resize', () => {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
        composer.setSize(window.innerWidth, window.innerHeight);
    });
    document.getElementById('file-input').addEventListener('change', handleImageUpload);

    window.addEventListener('keydown', (e) => {
        if (e.key.toLowerCase() === 'h') {
            const controls = document.querySelector('.upload-wrapper');
            if (controls) controls.classList.toggle('ui-hidden');
            const menu = document.getElementById('control-menu');
            if (menu) menu.classList.toggle('ui-hidden');
        }
        if (e.code === 'Space') {
            if (STATE.mode === 'TREE') STATE.mode = 'SCATTER';
            else STATE.mode = 'TREE';
        }
    });

    document.getElementById('btn-touch').addEventListener('click', () => setControlMode('INTERACTIVE'));
    document.getElementById('btn-cam').addEventListener('click', () => setControlMode('WEBCAM'));

    document.getElementById('ui-toggle-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        const menu = document.getElementById('main-menu-container');
        const btn = document.getElementById('ui-toggle-btn');

        menu.classList.toggle('open');
        btn.classList.toggle('active');
    });

    document.addEventListener('mousemove', (e) => {
        if (STATE.controlMode !== 'INTERACTIVE') return;
        const x = (e.clientX / window.innerWidth) * 2 - 1;
        const y = -(e.clientY / window.innerHeight) * 2 + 1;
        STATE.input.x = x;
        STATE.input.y = y;

        if (STATE.mode === 'SCATTER') {
            STATE.rotation.y = x * Math.PI * 0.5;
            STATE.rotation.x = y * Math.PI * 0.2;
        }
    });

    document.addEventListener('touchstart', (e) => {
        if (STATE.controlMode !== 'INTERACTIVE') return;
        if (e.touches.length === 1) {
            touchStart.x = e.touches[0].clientX;
            touchStart.y = e.touches[0].clientY;
            currentRotation.x = STATE.rotation.x;
            currentRotation.y = STATE.rotation.y;
        }
    }, { passive: false });

    document.addEventListener('touchmove', (e) => {
        if (STATE.controlMode !== 'INTERACTIVE') return;
        if (STATE.mode === 'SCATTER' && e.touches.length === 1) {
            const deltaX = (e.touches[0].clientX - touchStart.x) * CONFIG.interaction.swipeSensitivity;
            const deltaY = (e.touches[0].clientY - touchStart.y) * CONFIG.interaction.swipeSensitivity;

            STATE.rotation.y = currentRotation.y + deltaX;
            STATE.rotation.x = currentRotation.x + deltaY;
        }
    }, { passive: false });

    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();

    document.addEventListener('click', (e) => {
        if (e.target.closest('#main-menu-container') || e.target.closest('#ui-toggle-btn')) return;

        if (STATE.mode === 'FOCUS') {
            STATE.mode = 'SCATTER';
            STATE.focusTarget = null;
        } else if (STATE.mode === 'TREE') {
            STATE.mode = 'SCATTER';
        } else if (STATE.mode === 'SCATTER') {
            STATE.mode = 'TREE';
        }
    });

    document.addEventListener('dblclick', (e) => {
        if (STATE.controlMode !== 'INTERACTIVE') return;

        if (STATE.mode === 'SCATTER' || STATE.mode === 'TREE') {
            mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
            mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
            raycaster.setFromCamera(mouse, camera);
            const photos = particleSystem.filter(p => p.type === 'PHOTO').map(p => p.mesh);
            const intersects = raycaster.intersectObjects(photos, true);

            if (intersects.length > 0) {
                const hitObj = intersects[0].object;
                STATE.mode = 'FOCUS';
                STATE.focusTarget = hitObj.parent;
            }
        }
    });

    if (window.DeviceOrientationEvent && 'ontouchstart' in window) {
        window.addEventListener('deviceorientation', (e) => {
            if (STATE.controlMode !== 'INTERACTIVE') return;

            let x = e.gamma ? e.gamma / 45 : 0;
            let y = e.beta ? (e.beta - 45) / 45 : 0;

            if (x > 1) x = 1; if (x < -1) x = -1;
            if (y > 1) y = 1; if (y < -1) y = -1;

            if (STATE.mode === 'SCATTER') {
                STATE.rotation.y += x * 0.08;
                STATE.rotation.x += y * 0.08;
            }
        });
    }
}

function animate() {
    requestAnimationFrame(animate);
    const dt = clock.getDelta();

    let targetZ = CONFIG.camera.z;

    if (isLoading) {
        targetZ = 120;
    } else if (STATE.controlMode === 'WEBCAM' && STATE.hand.detected && STATE.mode === 'SCATTER') {
        const targetRotY = STATE.hand.x * Math.PI * 0.9;
        const targetRotX = STATE.hand.y * Math.PI * 0.25;
        STATE.rotation.y += (targetRotY - STATE.rotation.y) * 3.0 * dt;
        STATE.rotation.x += (targetRotX - STATE.rotation.x) * 3.0 * dt;

        if (STATE.hand.scale) {
            const targetZoom = THREE.MathUtils.mapLinear(STATE.hand.scale, 0.05, 0.4, 60, 10);
            targetZ = THREE.MathUtils.clamp(targetZoom, 10, 60);
        }

    } else {
        if (STATE.mode === 'TREE') {
            STATE.rotation.y += 0.3 * dt;
            STATE.rotation.x += (0 - STATE.rotation.x) * 2.0 * dt;
        } else if (STATE.mode === 'FOCUS') {
            STATE.rotation.y += 0.1 * dt;
        } else if (STATE.mode === 'SCATTER') {
        }
    }

    camera.position.z = THREE.MathUtils.lerp(camera.position.z, targetZ, dt * 2);

    mainGroup.rotation.y = THREE.MathUtils.lerp(mainGroup.rotation.y, STATE.rotation.y, dt * 5);
    mainGroup.rotation.x = THREE.MathUtils.lerp(mainGroup.rotation.x, STATE.rotation.x, dt * 5);

    particleSystem.forEach(p => p.update(dt, STATE.mode, STATE.focusTarget));
    composer.render();
}

init();
