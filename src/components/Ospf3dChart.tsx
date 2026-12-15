import {
  Camera,
  ChevronDown,
  ChevronUp,
  Download,
  RotateCw,
  Wrench,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  VENDOR_LABELS,
  type OspfInterface,
  type TopologyEdge,
  type TopologyNode,
  type UserRole,
} from '../types/ospf';

export type Chart3dMode = 'matrix' | 'topology';
type CameraPreset = 'iso' | 'top' | 'front';

interface Ospf3dChartProps {
  interfaces: OspfInterface[];
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  userRole: UserRole;
  onEditInterface: (iface: OspfInterface) => void;
}

interface PickedItem {
  kind: 'interface' | 'router' | 'edge';
  interfaceId?: number;
  title: string;
  subtitle: string;
  metricA: string;
  metricB: string;
}

const _raycaster = new THREE.Raycaster();
const _pointer = new THREE.Vector2();
const _camGoalPos = new THREE.Vector3();
const _camGoalTarget = new THREE.Vector3();

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createGridTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 512, 512);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    const step = 32;
    for (let i = 0; i <= 512; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(59, 130, 246, 0.28)';
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, 512, 512);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.anisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  return tex;
}

function createLabelSprite(text: string, maxAnisotropy: number, accent = '#cbd5e1'): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.fillRect(8, 18, 496, 92);
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.8)';
    ctx.lineWidth = 3;
    ctx.strokeRect(8, 18, 496, 92);
    ctx.fillStyle = accent;
    ctx.font = '600 34px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text.slice(0, 24), 256, 65);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.9, 0.72, 1);
  return sprite;
}

function utilHexColor(peakUtil: number, operStatus: string): number {
  if (operStatus !== 'up') return 0x475569;
  if (peakUtil >= 85) return 0xe11d48;
  if (peakUtil >= 75) return 0xd97706;
  if (peakUtil >= 50) return 0x0284c7;
  return 0x2563eb;
}

function disposeSceneResources(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
      obj.geometry?.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        if ('map' in m && m.map instanceof THREE.Texture) {
          m.map.dispose();
        }
        m.dispose();
      }
    }
  });
}

export function Ospf3dChart({
  interfaces,
  nodes,
  edges,
  userRole,
  onEditInterface,
}: Ospf3dChartProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<Chart3dMode>('matrix');
  const [preset, setPreset] = useState<CameraPreset>('iso');
  const [autoRotate, setAutoRotate] = useState<boolean>(false);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [isSoftGl, setIsSoftGl] = useState<boolean>(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [picked, setPicked] = useState<PickedItem | null>(null);

  const canOperate = userRole === 'operator' || userRole === 'admin';

  const presetTriggerRef = useRef<{ active: boolean; preset: CameraPreset }>({
    active: false,
    preset: 'iso',
  });
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const requestRenderRef = useRef<(() => void) | null>(null);
  const dataGroupRef = useRef<THREE.Group | null>(null);
  const pickablesRef = useRef<THREE.Object3D[]>([]);
  const autoRotateRef = useRef<boolean>(autoRotate);
  autoRotateRef.current = autoRotate;

  const ifaceById = useMemo(() => new Map(interfaces.map((i) => [i.id, i])), [interfaces]);

  // Initialize Three.js WebGLRenderer, studio RoomEnvironment, lighting rig, and floor once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const softwareGl = detectSoftwareWebGL();
    setIsSoftGl(softwareGl);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !softwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglError('WebGL context could not be initialized on this browser.');
      return;
    }

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(420, container.clientHeight);
    renderer.setSize(width, height);
    renderer.setPixelRatio(softwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = !softwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f172a);
    scene.fog = new THREE.FogExp2(0x0f172a, 0.017);
    sceneRef.current = scene;

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 160);
    camera.position.set(13.5, 11.0, 14.5);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !softwareGl;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.minDistance = 6;
    controls.maxDistance = 42;
    controls.target.set(0, 1.5, 0);
    controls.autoRotate = false;
    controls.autoRotateSpeed = 0.85;

    // 3-Point studio lighting (warm key + cool sky/ground fill + rim)
    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x0f172a, 0.9);
    hemiLight.position.set(0, 20, 0);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1d6, 1.85);
    keyLight.position.set(12, 18, 10);
    keyLight.castShadow = !softwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 48;
    keyLight.shadow.camera.left = -15;
    keyLight.shadow.camera.right = 15;
    keyLight.shadow.camera.top = 15;
    keyLight.shadow.camera.bottom = -15;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.65);
    rimLight.position.set(-14, 9, -12);
    scene.add(rimLight);

    // Studio floor + procedural grid
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const gridTex = createGridTexture(maxAniso);
    const floorGeo = new THREE.CircleGeometry(28, 64);
    const floorMat = new THREE.MeshStandardMaterial({
      map: gridTex,
      roughness: 0.85,
      metalness: 0.15,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.01;
    floor.receiveShadow = !softwareGl;
    scene.add(floor);

    const dataGroup = new THREE.Group();
    scene.add(dataGroup);
    dataGroupRef.current = dataGroup;

    if (!softwareGl) {
      renderer.compile(scene, camera);
    }

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;
    let lastClockTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl || typeof gl.fenceSync !== 'function') {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function applyCameraPresetTarget(targetPreset: CameraPreset) {
      if (targetPreset === 'top') {
        _camGoalPos.set(0.01, 22, 0.01);
        _camGoalTarget.set(0, 0.5, 0);
      } else if (targetPreset === 'front') {
        _camGoalPos.set(0, 6.2, 18.5);
        _camGoalTarget.set(0, 2.0, 0);
      } else {
        _camGoalPos.set(13.5, 11.0, 14.5);
        _camGoalTarget.set(0, 1.5, 0);
      }
    }

    function requestRender() {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        const now = performance.now();
        const delta = Math.min(0.1, (now - lastClockTime) / 1000);
        lastClockTime = now;

        if (presetTriggerRef.current.active) {
          applyCameraPresetTarget(presetTriggerRef.current.preset);
          camera.position.x = THREE.MathUtils.damp(camera.position.x, _camGoalPos.x, 7, delta);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, _camGoalPos.y, 7, delta);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, _camGoalPos.z, 7, delta);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, _camGoalTarget.x, 7, delta);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, _camGoalTarget.y, 7, delta);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, _camGoalTarget.z, 7, delta);
          if (camera.position.distanceTo(_camGoalPos) < 0.06) {
            camera.position.copy(_camGoalPos);
            controls.target.copy(_camGoalTarget);
            presetTriggerRef.current.active = false;
          } else {
            renderDirty = true;
          }
        }

        controls.autoRotate = !softwareGl && autoRotateRef.current;
        if (controls.autoRotate) {
          renderDirty = true;
        }

        controls.update();
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty && !disposed) requestRender();
        };
        if (softwareGl) afterDraw(done);
        else done();
      });
    }

    requestRenderRef.current = requestRender;

    const onControlStart = () => {
      presetTriggerRef.current.active = false;
    };
    const onControlChange = () => {
      requestRender();
    };
    controls.addEventListener('start', onControlStart);
    controls.addEventListener('change', onControlChange);

    const onResize = () => {
      if (!container) return;
      const w = Math.max(320, container.clientWidth);
      const h = Math.max(420, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    };
    window.addEventListener('resize', onResize);

    const onPointerClick = (event: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.layers.set(1);
      _raycaster.setFromCamera(_pointer, camera);
      const hits = _raycaster.intersectObjects(pickablesRef.current, false);
      if (hits.length > 0) {
        const meta = hits[0].object.userData.picked as PickedItem | undefined;
        if (meta) {
          setPicked(meta);
        }
      }
    };

    let lastHoverCheck = 0;
    const onPointerMove = (event: MouseEvent) => {
      const now = performance.now();
      if (now - lastHoverCheck < 50) return;
      lastHoverCheck = now;
      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.layers.set(1);
      _raycaster.setFromCamera(_pointer, camera);
      const hits = _raycaster.intersectObjects(pickablesRef.current, false);
      renderer.domElement.style.cursor = hits.length > 0 ? 'pointer' : 'grab';
    };

    renderer.domElement.addEventListener('click', onPointerClick);
    renderer.domElement.addEventListener('mousemove', onPointerMove);

    requestRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('change', onControlChange);
      renderer.domElement.removeEventListener('click', onPointerClick);
      renderer.domElement.removeEventListener('mousemove', onPointerMove);
      controls.dispose();
      disposeSceneResources(scene);
      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
      rendererRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      requestRenderRef.current = null;
      dataGroupRef.current = null;
      pickablesRef.current = [];
    };
  }, []);

  // Trigger camera preset damping when user picks a camera angle
  useEffect(() => {
    presetTriggerRef.current = { active: true, preset };
    requestRenderRef.current?.();
  }, [preset]);

  // Trigger auto-rotate loop if toggled on GPU
  useEffect(() => {
    requestRenderRef.current?.();
  }, [autoRotate]);

  // Rebuild 3D chart geometry cleanly whenever data or chart mode changes
  useEffect(() => {
    const dataGroup = dataGroupRef.current;
    const renderer = rendererRef.current;
    if (!dataGroup || !renderer) return;

    disposeSceneResources(dataGroup);
    dataGroup.clear();
    pickablesRef.current = [];

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const soft = isSoftGl;

    if (mode === 'matrix') {
      // Group interfaces by router hostname
      const byRouter = new Map<string, OspfInterface[]>();
      for (const iface of interfaces) {
        const list = byRouter.get(iface.hostname) ?? [];
        list.push(iface);
        byRouter.set(iface.hostname, list);
      }
      const routerNames = Array.from(byRouter.keys()).sort();
      const maxIfsPerRouter = Math.max(1, ...Array.from(byRouter.values()).map((l) => l.length));

      const xSpacing = 2.6;
      const zSpacing = 2.5;
      const xOffset = ((routerNames.length - 1) * xSpacing) / 2;
      const zOffset = ((maxIfsPerRouter - 1) * zSpacing) / 2;

      const plinthMat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.78,
        metalness: 0.25,
      });
      const capMat = new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        roughness: 0.18,
        metalness: 0.92,
      });
      const costStdMat = new THREE.MeshStandardMaterial({
        color: 0x64748b,
        roughness: 0.3,
        metalness: 0.78,
      });
      const costModMat = new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        roughness: 0.25,
        metalness: 0.72,
      });

      // Scale reference gantry on left side (0%, 50%, 100%)
      const axisMat = new THREE.MeshStandardMaterial({
        color: 0x475569,
        roughness: 0.5,
        metalness: 0.6,
      });
      const axisPost = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 5.2, 12), axisMat);
      axisPost.position.set(-xOffset - 2.0, 2.6, zOffset + 1.2);
      dataGroup.add(axisPost);

      for (const pct of [0, 50, 100]) {
        const y = (pct / 100) * 5.0;
        const lbl = createLabelSprite(`${pct}% Util`, maxAniso, '#94a3b8');
        lbl.scale.set(1.75, 0.44, 1);
        lbl.position.set(-xOffset - 3.1, Math.max(0.25, y), zOffset + 1.2);
        dataGroup.add(lbl);
      }

      routerNames.forEach((rName, rIdx) => {
        const list = byRouter.get(rName) ?? [];
        const x = rIdx * xSpacing - xOffset;

        const rLabel = createLabelSprite(rName, maxAniso, '#e2e8f0');
        rLabel.position.set(x, 0.45, zOffset + 2.0);
        dataGroup.add(rLabel);

        list.forEach((iface, iIdx) => {
          const z = iIdx * zSpacing - zOffset;
          const peakUtil = Math.max(iface.util_in_pct, iface.util_out_pct);
          const utilHeight = Math.max(0.22, (peakUtil / 100) * 5.0);
          const costHeight = Math.max(0.25, (Math.log10(Math.max(10, iface.current_cost)) / 4.82) * 4.4);

          const group = new THREE.Group();
          group.position.set(x, 0, z);

          // Part 1: Grounded chamfered plinth base
          const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.16, 1.4), plinthMat);
          plinth.position.y = 0.08;
          plinth.receiveShadow = !soft;
          plinth.castShadow = !soft;
          group.add(plinth);

          // Part 2: Primary Utilization Column (interactive raycast target)
          const utilMat = new THREE.MeshStandardMaterial({
            color: utilHexColor(peakUtil, iface.oper_status),
            roughness: 0.3,
            metalness: 0.42,
          });
          const utilCol = new THREE.Mesh(new THREE.BoxGeometry(0.68, utilHeight, 0.72), utilMat);
          utilCol.position.set(-0.26, 0.16 + utilHeight / 2, 0);
          utilCol.castShadow = !soft;
          utilCol.receiveShadow = !soft;
          utilCol.layers.enable(1);
          utilCol.userData.picked = {
            kind: 'interface',
            interfaceId: iface.id,
            title: `${iface.hostname} · ${iface.if_name}`,
            subtitle: `${VENDOR_LABELS[iface.vendor]} · Area ${iface.area_id}`,
            metricA: `Util In/Out: ${iface.util_in_pct.toFixed(1)}% / ${iface.util_out_pct.toFixed(1)}%`,
            metricB: `Cost: ${iface.current_cost} · /30 RTT: ${
              iface.rtt_avg_ms !== null ? `${iface.rtt_avg_ms.toFixed(1)}ms` : 'N/A'
            } (${iface.packet_loss_pct.toFixed(1)}% loss)`,
          } satisfies PickedItem;
          pickablesRef.current.push(utilCol);
          group.add(utilCol);

          // Part 3: Brushed Metallic Cap on Utilization Column
          const cap = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.08, 0.78), capMat);
          cap.position.set(-0.26, 0.16 + utilHeight + 0.04, 0);
          group.add(cap);

          // Part 4: Secondary OSPF Cost Log-Scale Cylinder Pillar
          const isModified = iface.current_cost !== iface.default_cost;
          const costCyl = new THREE.Mesh(
            new THREE.CylinderGeometry(0.22, 0.25, costHeight, 16),
            isModified ? costModMat : costStdMat
          );
          costCyl.position.set(0.36, 0.16 + costHeight / 2, 0);
          costCyl.castShadow = !soft;
          costCyl.layers.enable(1);
          costCyl.userData.picked = utilCol.userData.picked;
          pickablesRef.current.push(costCyl);
          group.add(costCyl);

          dataGroup.add(group);
        });
      });

      if (interfaces.length > 0 && !picked) {
        const top = [...interfaces].sort(
          (a, b) => Math.max(b.util_in_pct, b.util_out_pct) - Math.max(a.util_in_pct, a.util_out_pct)
        )[0];
        if (top) {
          setPicked({
            kind: 'interface',
            interfaceId: top.id,
            title: `${top.hostname} · ${top.if_name}`,
            subtitle: `${VENDOR_LABELS[top.vendor]} · Area ${top.area_id}`,
            metricA: `Util In/Out: ${top.util_in_pct.toFixed(1)}% / ${top.util_out_pct.toFixed(1)}%`,
            metricB: `Cost: ${top.current_cost} · /30 RTT: ${
              top.rtt_avg_ms !== null ? `${top.rtt_avg_ms.toFixed(1)}ms` : 'N/A'
            } (${top.packet_loss_pct.toFixed(1)}% loss)`,
          });
        }
      }
    } else {
      // 3D Topology Elevation Mode
      const routerNodes = nodes.filter((n) => n.kind === 'router');
      const segmentNodes = nodes.filter((n) => n.kind === 'area_segment');
      const posMap = new Map<string, THREE.Vector3>();

      routerNodes.forEach((n, idx) => {
        const angle = (idx / Math.max(1, routerNodes.length)) * Math.PI * 2 - Math.PI / 2;
        const radius = 6.5;
        posMap.set(n.id, new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius));
      });
      segmentNodes.forEach((n, idx) => {
        const offset = (idx - (segmentNodes.length - 1) / 2) * 3.0;
        posMap.set(n.id, new THREE.Vector3(offset, 0, 0));
      });

      const chassisMat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.45,
        metalness: 0.65,
      });
      const plateMat = new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.2,
        metalness: 0.9,
      });

      for (const n of nodes) {
        const basePos = posMap.get(n.id);
        if (!basePos) continue;
        const chassisGroup = new THREE.Group();
        chassisGroup.position.copy(basePos);

        if (n.kind === 'area_segment') {
          const disc = new THREE.Mesh(
            new THREE.CylinderGeometry(1.0, 1.1, 0.28, 24),
            new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6, metalness: 0.3 })
          );
          disc.position.y = 0.14;
          disc.receiveShadow = !soft;
          chassisGroup.add(disc);
          const lbl = createLabelSprite(n.label, maxAniso, '#94a3b8');
          lbl.position.set(0, 0.9, 0);
          lbl.scale.set(2.4, 0.6, 1);
          chassisGroup.add(lbl);
        } else {
          const pedestalHeight = Math.max(0.45, (n.avg_util_pct / 100) * 2.8);
          // Part 1: Utilization pedestal
          const pedestal = new THREE.Mesh(
            new THREE.CylinderGeometry(0.95, 1.1, pedestalHeight, 24),
            new THREE.MeshStandardMaterial({
              color: utilHexColor(n.avg_util_pct, 'up'),
              roughness: 0.35,
              metalness: 0.4,
            })
          );
          pedestal.position.y = pedestalHeight / 2;
          pedestal.castShadow = !soft;
          pedestal.receiveShadow = !soft;
          chassisGroup.add(pedestal);

          // Part 2: Router Chassis Box
          const body = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.56, 1.25), chassisMat);
          body.position.y = pedestalHeight + 0.28;
          body.castShadow = !soft;
          body.layers.enable(1);
          body.userData.picked = {
            kind: 'router',
            title: n.label,
            subtitle: `${n.mgmt_ip ?? ''} · ${n.vendor ? VENDOR_LABELS[n.vendor] : ''}`,
            metricA: `Interfaces: ${n.interface_count} · Areas: ${n.areas.join(', ')}`,
            metricB: `Avg Router Util: ${n.avg_util_pct.toFixed(1)}%`,
          } satisfies PickedItem;
          pickablesRef.current.push(body);
          chassisGroup.add(body);

          // Part 3: Brushed Aluminum Top Heatsink Plate
          const topPlate = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.08, 1.3), plateMat);
          topPlate.position.y = pedestalHeight + 0.6;
          chassisGroup.add(topPlate);

          // Part 4: Front Status Bar
          const led = new THREE.Mesh(
            new THREE.BoxGeometry(1.2, 0.09, 0.06),
            new THREE.MeshStandardMaterial({
              color: 0x38bdf8,
              emissive: 0x0284c7,
              emissiveIntensity: 0.6,
              roughness: 0.2,
            })
          );
          led.position.set(0, pedestalHeight + 0.3, 0.64);
          chassisGroup.add(led);

          const lbl = createLabelSprite(n.label, maxAniso, '#f8fafc');
          lbl.position.set(0, pedestalHeight + 1.25, 0);
          chassisGroup.add(lbl);
        }

        dataGroup.add(chassisGroup);
      }

      // Elevated 3D Fiber Tube Links
      edges.forEach((edge, idx) => {
        const p1 = posMap.get(edge.source);
        const p2 = posMap.get(edge.target);
        if (!p1 || !p2) return;

        const n1 = nodes.find((n) => n.id === edge.source);
        const n2 = nodes.find((n) => n.id === edge.target);
        const y1 = n1?.kind === 'router' ? Math.max(0.45, (n1.avg_util_pct / 100) * 2.8) + 0.35 : 0.25;
        const y2 = n2?.kind === 'router' ? Math.max(0.45, (n2.avg_util_pct / 100) * 2.8) + 0.35 : 0.25;

        const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
        mid.y = Math.max(y1, y2) + 1.6 + (idx % 3) * 0.45;

        const curve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(p1.x, y1, p1.z),
          mid,
          new THREE.Vector3(p2.x, y2, p2.z),
        ]);

        const radius = edge.oper_status === 'up' ? 0.06 + (edge.max_util_pct / 100) * 0.08 : 0.045;
        const tubeGeo = new THREE.TubeGeometry(curve, 24, radius, 10, false);
        const tubeMat = new THREE.MeshStandardMaterial({
          color: utilHexColor(edge.max_util_pct, edge.oper_status),
          roughness: 0.32,
          metalness: 0.35,
        });
        const tube = new THREE.Mesh(tubeGeo, tubeMat);
        tube.layers.enable(1);
        tube.userData.picked = {
          kind: 'edge',
          interfaceId: edge.a_interface_id,
          title: edge.label,
          subtitle: `${edge.a_hostname} (${edge.a_if_name}) → ${edge.b_hostname ?? ''}`,
          metricA: `Peak Util: ${edge.max_util_pct.toFixed(1)}% · Status: ${edge.oper_status}`,
          metricB: `Cost: ${edge.a_cost} · /30 RTT: ${
            typeof edge.rtt_avg_ms === 'number' ? `${edge.rtt_avg_ms.toFixed(1)}ms` : 'N/A'
          } (${(edge.packet_loss_pct ?? 0).toFixed(1)}% loss)`,
        } satisfies PickedItem;
        pickablesRef.current.push(tube);
        dataGroup.add(tube);
      });
    }

    requestRenderRef.current?.();
  }, [interfaces, nodes, edges, mode, isSoftGl, picked]);

  const handleSnapshotPng = () => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!renderer || !scene || !camera) return;

    renderer.render(scene, camera);
    const dataUrl = renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `ospf-3d-${mode}-chart.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const pickedInterface =
    picked?.interfaceId !== undefined ? ifaceById.get(picked.interfaceId) : undefined;

  if (webglError) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 px-6 py-10 text-center text-xs text-red-800">
        {webglError}
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-lg border border-slate-800 bg-slate-900">
      {/* Unobstructed 3D WebGL Canvas Mount */}
      <div ref={mountRef} className="h-[540px] w-full select-none" />

      {/* Minimal Top-Left Readout & Inspector */}
      <div className="pointer-events-none absolute left-4 top-4 max-w-sm">
        <div className="pointer-events-auto rounded-md border border-slate-700 bg-slate-900/95 px-3.5 py-2.5 text-xs text-slate-100 shadow-lg">
          <div className="flex items-center justify-between gap-4">
            <span className="font-semibold text-white">
              {mode === 'matrix' ? '3D Utilization & Cost Matrix' : '3D OSPF Topology Elevation'}
            </span>
            <span className="font-mono text-[10px] text-slate-400">
              {interfaces.length} links · Drag to orbit
            </span>
          </div>

          {picked && (
            <div className="mt-2 border-t border-slate-800 pt-2 space-y-0.5">
              <div className="font-mono font-semibold text-sky-300">{picked.title}</div>
              <div className="text-[11px] text-slate-300">{picked.subtitle}</div>
              <div className="font-mono text-[11px] text-slate-200 tabular-nums">{picked.metricA}</div>
              <div className="font-mono text-[11px] text-amber-300 tabular-nums">{picked.metricB}</div>
              {canOperate && pickedInterface && (
                <button
                  type="button"
                  onClick={() => onEditInterface(pickedInterface)}
                  className="mt-1.5 inline-flex items-center gap-1.5 rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-500"
                >
                  <Wrench className="h-3 w-3" />
                  <span>Edit Cost ({pickedInterface.current_cost})</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Bottom Control Dock (Zero Viewport Occlusion) */}
      <div className="pointer-events-none absolute bottom-4 left-1/2 flex -translate-x-1/2 flex-col items-center">
        <button
          type="button"
          onClick={() => setDockCollapsed((v) => !v)}
          className="pointer-events-auto mb-1.5 inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900/95 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
        >
          {dockCollapsed ? (
            <>
              <ChevronUp className="h-3 w-3" />
              <span>Show 3D Controls</span>
            </>
          ) : (
            <>
              <ChevronDown className="h-3 w-3" />
              <span>Hide Controls</span>
            </>
          )}
        </button>

        {!dockCollapsed && (
          <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900/95 px-3 py-2 text-xs text-slate-200 shadow-xl max-w-[92vw]">
            <div className="inline-flex rounded border border-slate-700 bg-slate-950 p-0.5">
              <button
                type="button"
                onClick={() => setMode('matrix')}
                className={`rounded px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                  mode === 'matrix' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                3D Matrix
              </button>
              <button
                type="button"
                onClick={() => setMode('topology')}
                className={`rounded px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                  mode === 'topology' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                3D Topology
              </button>
            </div>

            <div className="h-4 w-px bg-slate-700 hidden sm:block" />

            <div className="inline-flex items-center gap-1">
              <Camera className="h-3.5 w-3.5 text-slate-400 mr-0.5" />
              {(['iso', 'top', 'front'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPreset(p)}
                  className={`rounded border px-2 py-1 text-[11px] font-medium uppercase ${
                    preset === p
                      ? 'border-blue-500 bg-slate-800 text-white'
                      : 'border-slate-700 bg-slate-950 text-slate-300 hover:text-white'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>

            {!isSoftGl && (
              <button
                type="button"
                onClick={() => setAutoRotate((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                  autoRotate
                    ? 'border-blue-500 bg-blue-600/20 text-blue-200'
                    : 'border-slate-700 bg-slate-950 text-slate-300 hover:text-white'
                }`}
              >
                <RotateCw className="h-3 w-3" />
                <span>Orbit</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleSnapshotPng}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
            >
              <Download className="h-3 w-3" />
              <span>Save 3D PNG</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
