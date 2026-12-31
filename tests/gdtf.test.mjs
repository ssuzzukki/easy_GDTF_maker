import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as THREE from '../vendor/three/three.module.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoDir = path.resolve(__dirname, '..');

// 'three' / 'three/addons/*' を vendor/three に解決し、DOM なしで実行できるようにする
const hookCode = `
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const threeDir = ${JSON.stringify(path.join(repoDir, 'vendor/three'))};
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'three') {
    return { shortCircuit: true, url: pathToFileURL(path.join(threeDir, 'three.module.js')).href };
  }
  if (specifier.startsWith('three/addons/')) {
    const rel = specifier.slice('three/addons/'.length);
    return { shortCircuit: true, url: pathToFileURL(path.join(threeDir, 'addons', rel)).href };
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript;base64,${Buffer.from(hookCode).toString('base64')}`, import.meta.url);

if (typeof globalThis.FileReader === 'undefined') {
  globalThis.FileReader = class {
    readAsArrayBuffer(blob) {
      blob.arrayBuffer().then((buf) => {
        this.result = buf;
        this.onloadend?.({ target: this });
        this.onload?.({ target: this });
      });
    }
  };
}

const { isAttributeDictionaryLoaded, setAttributeDictionary } = await import(
  pathToFileURL(path.join(repoDir, 'js/gdtf/attributeResolver.js')).href
);
const {
  buildSpinDirectionChannelSets,
  cloneDmxMode,
  createCustomNode,
  createDefaultProject,
  createSamplePreset,
  createSimpleChannel,
  createStrobeChannel,
  createWheelChannel,
  moveWheelSlot,
  parseProjectJson,
  removeChannelFromMode,
} = await import(pathToFileURL(path.join(repoDir, 'js/state/projectState.js')).href);
const { buildGdtfDescriptionXml } = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/xmlBuilder.js')).href);
const { validateProject } = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/validator.js')).href);
const {
  convertDmx16To8,
  convertDmx8To16,
  eulerXyzDegToRot3x3,
  hasInvalidGdtfNameChars,
  sanitizeArchiveFileNamePart,
  sanitizeGdtfName,
  sanitizeImageDataUrl,
} = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/sanitize.js')).href);
const {
  buildPartObject3D,
  composeChildTransformOnDelete,
  computeFixtureLayout,
  exportObject3DToGlb,
  normalizeCustomMesh,
  resolveCustomNodes,
  resolveEffectiveGeometryRole,
} = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/modelBuilder.js')).href);
const { DIRECTION_PRESETS } = await import(pathToFileURL(path.join(repoDir, 'js/ui/step2Models.js')).href);
const { buildGdtfPackage } = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/exporter.js')).href);
const { cieXyYToHex, getStandardEmitterForAttribute, hexToCieXyY, parseHexRgb } = await import(
  pathToFileURL(path.join(repoDir, 'js/gdtf/color.js')).href
);
const { inspectGdtfPackage, parseGdtfDescriptionXml, parseGlbMetadata, parseXmlDocument, runImportedGdtfChecks } = await import(
  pathToFileURL(path.join(repoDir, 'js/gdtf/importer.js')).href
);
const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');

const attrJson = JSON.parse(fs.readFileSync(path.join(repoDir, 'data/gdtf-attributes.json'), 'utf8'));
setAttributeDictionary(attrJson.attributes);

function parseGlbJsonChunk(glbBytes) {
  const view = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
  assert.equal(view.getUint32(0, true), 0x46546c67, 'Invalid glTF magic');
  assert.equal(view.getUint32(4, true), 2, 'Expected glTF 2.0');
  const jsonLen = view.getUint32(12, true);
  assert.equal(view.getUint32(16, true), 0x4e4f534a, 'Expected JSON chunk');
  const jsonText = new TextDecoder().decode(glbBytes.subarray(20, 20 + jsonLen));
  return JSON.parse(jsonText);
}

test('Annex C Name validation allows UTF-8 Japanese and rejects forbidden ASCII symbols consistently', () => {
  assert.equal(hasInvalidGdtfNameChars('赤色ホイール'), false);
  assert.equal(hasInvalidGdtfNameChars('赤'), false);
  assert.equal(hasInvalidGdtfNameChars('青'), false);
  // repeated calls remain stateless (no /g lastIndex drift)
  assert.equal(hasInvalidGdtfNameChars('Red!'), true);
  assert.equal(hasInvalidGdtfNameChars('Red$'), true);
  assert.equal(hasInvalidGdtfNameChars('Red&Blue'), true);
  assert.equal(hasInvalidGdtfNameChars('What?'), true);
  assert.equal(hasInvalidGdtfNameChars('Model.v1'), true);

  assert.equal(sanitizeGdtfName('赤'), '赤');
  assert.equal(sanitizeGdtfName('日本語!モデル.v1'), '日本語_モデル_v1');
  assert.equal(sanitizeArchiveFileNamePart('Foo/Bar:Baz*'), 'Foo_Bar_Baz');
});

test('Exported GLB templates contain zero glTF extensions (no KHR_materials_emissive_strength)', async () => {
  for (const tplId of ['static_par', 'moving_head', 'led_tape_single', 'led_wash_bar']) {
    const project = createDefaultProject(tplId);
    const layout = computeFixtureLayout(project);
    for (const [partKey, partInfo] of Object.entries(layout.parts)) {
      const obj = await buildPartObject3D(project.models.parts[partKey], partInfo.sizeM, {
        omitLenses: false,
        lensCount: 8,
      });
      const glb = await exportObject3DToGlb(obj);
      const gltfJson = parseGlbJsonChunk(glb);
      assert.equal(gltfJson.extensionsUsed, undefined, `${tplId}/${partKey} must not emit extensionsUsed`);
      assert.equal(gltfJson.extensionsRequired, undefined, `${tplId}/${partKey} must not emit extensionsRequired`);
      for (const mat of gltfJson.materials || []) {
        assert.equal(mat.extensions, undefined, `${tplId}/${partKey} material must not emit extensions`);
      }
    }
  }
});

test('Moving head assembled height matches requested dimensionsMm.z', async () => {
  const mh = createDefaultProject('moving_head');
  mh.dimensionsMm = { x: 295, y: 290, z: 485 };
  const layout = computeFixtureLayout(mh);
  const baseObj = await buildPartObject3D(mh.models.parts.base, layout.parts.base.sizeM);
  const yokeObj = await buildPartObject3D(mh.models.parts.yoke, layout.parts.yoke.sizeM);
  const headObj = await buildPartObject3D(mh.models.parts.head, layout.parts.head.sizeM);

  const root = new THREE.Group();
  yokeObj.position.set(0, layout.parts.yoke.gdtfPos.z, 0);
  headObj.position.set(0, layout.parts.head.gdtfPos.z, 0);
  yokeObj.add(headObj);
  root.add(baseObj);
  root.add(yokeObj);
  root.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  box.getSize(size);
  assert.ok(Math.abs(size.z - 0.29) < 0.01, `Y/depth should match ~0.29m, got ${size.z}`);
  assert.ok(Math.abs(size.y - 0.485) < 0.002, `Total height must match 0.485m, got ${size.y}`);
});

test('Wash bar head lenses touch head housing without a gap even when scaled up', async () => {
  const wb = createDefaultProject('led_wash_bar');
  wb.dimensionsMm = { x: 1000, y: 140, z: 300 };
  const layout = computeFixtureLayout(wb);
  const headObj = await buildPartObject3D(wb.models.parts.head, layout.parts.head.sizeM, {
    omitLenses: false,
    lensCount: 8,
  });

  const bodyBox = new THREE.Box3();
  const lensBox = new THREE.Box3();
  headObj.updateMatrixWorld(true);
  headObj.traverse((child) => {
    if (!child.isMesh) return;
    if (child.userData?.isLensMesh) lensBox.expandByObject(child);
    else bodyBox.expandByObject(child);
  });
  assert.ok(lensBox.max.y >= bodyBox.min.y - 1e-5, 'Lenses must contact head housing bottom');
});

test('LED tape template exposes full-length emitting strip without overlap and exports extension-free GLB', async () => {
  const p = createDefaultProject('led_tape_single');
  const layout = computeFixtureLayout(p);
  const tapeObj = await buildPartObject3D(p.models.parts.body, layout.parts.body.sizeM);
  tapeObj.updateMatrixWorld(true);

  let lensCount = 0;
  const housingBox = new THREE.Box3();
  const stripBox = new THREE.Box3();
  tapeObj.traverse((child) => {
    if (!child.isMesh) return;
    if (child.userData?.isLensMesh) {
      lensCount += 1;
      stripBox.expandByObject(child);
    } else {
      housingBox.expandByObject(child);
    }
  });
  assert.equal(lensCount, 1);
  assert.ok(Math.abs(stripBox.max.y - housingBox.min.y) < 1e-5, 'Strip top should meet housing bottom cleanly');
  const stripSize = new THREE.Vector3();
  stripBox.getSize(stripSize);
  assert.ok(Math.abs(stripSize.x - 0.98) < 1e-4, 'Strip should span full tape length (98%)');

  const glb = await exportObject3DToGlb(tapeObj);
  const gltfJson = parseGlbJsonChunk(glb);
  assert.equal(gltfJson.extensionsUsed, undefined);
});

test('ChannelFunction Default out-of-range is flagged by validator and clamped in XML', () => {
  const p = createDefaultProject('static_par');
  p.dmxModes[0].channels[0].functions = [
    { id: 'f1', name: 'Off', attribute: 'Shutter1', dmxFrom: 0, dmxTo: 127, defaultVal: 0, physicalFrom: 0, physicalTo: 0, wheelId: '', channelSets: [] },
    { id: 'f2', name: 'Strobe', attribute: 'Shutter1Strobe', dmxFrom: 128, dmxTo: 255, defaultVal: 0, physicalFrom: 1, physicalTo: 20, wheelId: '', channelSets: [] },
  ];
  const v = validateProject(p, 100);
  assert.equal(v.isValid, false);
  assert.ok(v.errors.some((e) => e.includes('Default (0)') && e.includes('128〜255')));

  const { xml } = buildGdtfDescriptionXml(p);
  assert.match(xml, /Name="Strobe"[^>]*DMXFrom="128\/1" Default="128\/1"/);
});

test('Pixel fixture > 512 total channels is rejected as an error', () => {
  const p = createDefaultProject('led_tape_pixel');
  p.pixelConfig.pixelCount = 200; // 1 + 200*3 = 601ch
  const v = validateProject(p, 100);
  assert.equal(v.isValid, false);
  assert.ok(v.errors.some((e) => e.includes('601ch') && e.includes('512ch')));
});

test('Multiple NoFeature channels reuse existing geometries first before creating Unused_CHn', () => {
  const p = createSamplePreset('sample_led_par_7ch');
  p.dmxModes[0].channels[5].geometryRole = 'root';
  p.dmxModes[0].channels[5].functions[0].attribute = 'NoFeature';
  p.dmxModes[0].channels[5].functions[0].name = 'NoFeature';
  p.dmxModes[0].channels[6].geometryRole = 'root';
  p.dmxModes[0].channels[6].functions[0].attribute = 'NoFeature';
  p.dmxModes[0].channels[6].functions[0].name = 'NoFeature';

  const v = validateProject(p, 100);
  assert.equal(v.isValid, true);

  // 2つ目の NoFeature は空の Unused_CH7 を作らず、既存の Beam を再利用すること（MagicVis 対策）
  const { xml } = buildGdtfDescriptionXml(p);
  assert.ok(!xml.includes('Unused_CH7'), '2nd NoFeature should reuse existing Beam instead of creating Unused_CH7');
  assert.ok(!xml.includes('NoFeature2'));
  assert.ok(xml.includes('InitialFunction="Body_NoFeature.NoFeature.NoFeature"'));
  assert.ok(xml.includes('InitialFunction="Beam_NoFeature.NoFeature.NoFeature"'));

  // 3つ目の NoFeature を追加したときはじめて Unused_CH8 が生成されること
  p.dmxModes[0].channels.push({
    id: 'ch_nf_8',
    offset: 8,
    resolution: 1,
    geometryRole: 'root',
    highlightVal: 0,
    master: 'None',
    snap: false,
    functions: [{ id: 'f_nf_8', name: 'NoFeature', attribute: 'NoFeature', dmxFrom: 0, dmxTo: 255, defaultVal: 0, physicalFrom: 0, physicalTo: 1, wheelId: '', channelSets: [] }],
  });
  const { xml: xml3 } = buildGdtfDescriptionXml(p);
  assert.ok(xml3.includes('<Geometry Name="Unused_CH8"'));
  assert.ok(xml3.includes('InitialFunction="Unused_CH8_NoFeature.NoFeature.NoFeature"'));
});

test('parseProjectJson sanitizes injected HTML/XSS payloads in numeric, enum, and URL fields', () => {
  const malicious = JSON.stringify({
    version: 2,
    templateId: 'static_par" onclick="alert(1)',
    meta: { manufacturer: 'Test', name: 'XSS_Test', weightKg: 'bad" onclick="x()' },
    dimensionsMm: { x: '120" onfocus="alert(1)', y: 'bad', z: 90 },
    beam: { beamType: 'Wash" onload="x()', beamAngle: '15"><script>', fieldAngle: 25 },
    dmxModes: [],
    previewTest: { beamColor: '#ff0000" onclick="x()' },
    thumbnailDataUrl: 'data:text/html,<script>alert(1)</script>',
  });
  const clean = parseProjectJson(malicious);
  assert.equal(clean.templateId, 'static_par');
  assert.equal(typeof clean.dimensionsMm.x, 'number');
  assert.equal(clean.dimensionsMm.x, 120);
  assert.equal(clean.beam.beamType, 'Wash');
  assert.equal(clean.beam.beamAngle, 15);
  assert.equal(clean.previewTest.beamColor, '#ffffff');
  assert.equal(clean.thumbnailDataUrl, '');
  assert.ok(sanitizeImageDataUrl('data:image/png;base64,iVBORw0KGgo=') !== '');
});

test('Pixel multi-mode keeps Unused_CHn scoped within each mode root Geometry tree', () => {
  const wb = createDefaultProject('led_wash_bar');
  wb.washConfig.hasTilt = true;
  wb.washConfig.pixelMode = true;
  wb.washConfig.lensCount = 4;

  const makeNoFeature = (offset) => ({
    id: `ch_nf_${offset}`,
    offset,
    resolution: 1,
    geometryRole: 'root',
    highlightVal: 0,
    master: 'None',
    snap: false,
    functions: [
      { id: `fn_nf_${offset}`, name: 'NoFeature', attribute: 'NoFeature', dmxFrom: 0, dmxTo: 255, defaultVal: 0, physicalFrom: 0, physicalTo: 1, wheelId: '', channelSets: [] },
    ],
  });

  // Mode 1: common 3ch (CH1: NoFeature, CH2: NoFeature, CH3: NoFeature) -> root "Base"
  wb.dmxModes = [
    { id: 'm1', name: 'M1', channels: [makeNoFeature(1), makeNoFeature(2), makeNoFeature(3)] },
    // Mode 2: common 4ch (CH1: Dimmer, CH2: NoFeature, CH3: NoFeature, CH4: NoFeature) -> root "Base_4ch"
    {
      id: 'm2',
      name: 'M2',
      channels: [
        {
          id: 'ch_dim',
          offset: 1,
          resolution: 1,
          geometryRole: 'root',
          highlightVal: 255,
          master: 'Grand',
          snap: false,
          functions: [{ id: 'f_dim', name: 'Dimmer', attribute: 'Dimmer', dmxFrom: 0, dmxTo: 255, defaultVal: 0, physicalFrom: 0, physicalTo: 1, wheelId: '', channelSets: [] }],
        },
        makeNoFeature(2),
        makeNoFeature(3),
        makeNoFeature(4),
      ],
    },
  ];

  const v = validateProject(wb, 200);
  assert.equal(v.isValid, true);

  const { xml } = buildGdtfDescriptionXml(wb);
  const baseBlock = xml.match(/<Geometry Name="Base"[\s\S]*?<\/Geometry>\s*(?=<Geometry Name="Base_4ch")/)?.[0] || '';
  const base4Block = xml.match(/<Geometry Name="Base_4ch"[\s\S]*?<\/Geometry>\s*(?=<\/Geometries>)/)?.[0] || '';
  // Base / Head が既存パーツとして優先使われ、3つ目の NoFeature (CH3 / CH4) のみ Unused_CH* が作成される
  assert.ok(baseBlock.includes('<Geometry Name="Unused_CH3"'), 'Base should contain Unused_CH3');
  assert.ok(base4Block.includes('<Geometry Name="Unused_CH4"'), 'Base_4ch should contain its own Unused_CH4');
  assert.ok(!base4Block.includes('Name="Unused_CH3"'), 'Base_4ch must not duplicate Unused_CH3 name');

  const m2Block = xml.match(/<DMXMode Name="M2" Geometry="Base_4ch">[\s\S]*?<\/DMXMode>/)?.[0] || '';
  assert.ok(m2Block.includes('Geometry="Head_4ch"'), 'M2 should reuse Head_4ch inside Base_4ch tree');
  assert.ok(m2Block.includes('Geometry="Unused_CH4"'), 'M2 must reference Unused_CH4 inside Base_4ch tree');
  assert.ok(!m2Block.includes('Geometry="Unused_CH3"'), 'M2 must not reference Unused_CH3 outside Base_4ch tree');
});

test('All 6 default templates and 3 sample presets validate cleanly and build XML', () => {
  for (const tplId of ['static_par', 'moving_head', 'led_tape_single', 'led_tape_pixel', 'led_wash_bar', 'custom']) {
    const p = createDefaultProject(tplId);
    const v = validateProject(p, 150);
    assert.equal(v.isValid, true, `Default template ${tplId} failed validation: ${v.errors.join('; ')}`);
    const { xml } = buildGdtfDescriptionXml(p);
    assert.ok(xml.includes('<GDTF DataVersion="1.2">'), `Default template ${tplId} should output GDTF 1.2 XML`);
  }
  for (const sampleId of ['sample_led_par_7ch', 'sample_moving_spot_14ch', 'sample_wash_bar_tilt_pixel']) {
    const p = createSamplePreset(sampleId);
    const v = validateProject(p, 200);
    assert.equal(v.isValid, true, `Sample preset ${sampleId} failed validation: ${v.errors.join('; ')}`);
    const { xml } = buildGdtfDescriptionXml(p);
    assert.ok(xml.includes('<DMXModes>'), `Sample preset ${sampleId} should output DMXModes`);
  }
});

test('color.js converts sRGB hex codes to CIE xyY and resolves emitters accurately', () => {
  assert.deepEqual(parseHexRgb('#f0a'), { r: 255, g: 0, b: 170 });
  assert.deepEqual(parseHexRgb('not-hex'), { r: 255, g: 255, b: 255 });

  const white = hexToCieXyY('#ffffff');
  assert.equal(white.formatted, '0.3127,0.329,100');

  const black = hexToCieXyY('#000000');
  assert.equal(black.formatted, '0.3127,0.329,0');

  const red = hexToCieXyY('#ff0000');
  assert.ok(Math.abs(red.x - 0.64) < 0.002);
  assert.ok(Math.abs(red.y - 0.33) < 0.002);

  assert.equal(getStandardEmitterForAttribute('ColorAdd_R')?.name, 'Red');
  assert.equal(getStandardEmitterForAttribute('ColorAdd_UV')?.color, null);
  assert.equal(getStandardEmitterForAttribute('ColorAdd_UV')?.dominantWaveLength, 365);
});

test('Custom scene normalization bakes transforms and strips disallowed glTF extensions', async () => {
  const customScene = new THREE.Group();

  const physMat = new THREE.MeshPhysicalMaterial({
    color: 0xff2200,
    emissive: 0x0044ff,
    emissiveIntensity: 0.25,
    clearcoat: 1.0,
    transmission: 0.5,
  });
  const unlitMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const boxMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 1), physMat);
  customScene.add(boxMesh);

  const instMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), unlitMat, 2);
  instMesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 0));
  instMesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0.5, 0));
  customScene.add(instMesh);

  const light = new THREE.SpotLight(0xffffff, 5);
  customScene.add(light);

  const normalized = normalizeCustomMesh(
    customScene,
    { originSnap: 'top', rotationDeg: { x: 0, y: 0, z: 90 }, offsetMm: { x: 0, y: 0, z: 0 } },
    { x: 0.4, y: 0.2, z: 0.6 },
  );

  // ライトや非メッシュが除かれ、変換行列が頂点へ焼き込まれていること
  let meshCount = 0;
  let hasLightOrInstanced = false;
  normalized.traverse((obj) => {
    if (obj.isLight || obj.isInstancedMesh) hasLightOrInstanced = true;
    if (obj.isMesh) meshCount += 1;
  });
  assert.equal(hasLightOrInstanced, false);
  assert.equal(meshCount, 3, 'Box + 2 expanded instances should produce 3 baked meshes');

  const outBox = new THREE.Box3().setFromObject(normalized);
  const outSize = new THREE.Vector3();
  outBox.getSize(outSize);
  assert.ok(Math.abs(outSize.x - 0.4) < 0.002, `Expected X 0.4m, got ${outSize.x}`);
  assert.ok(Math.abs(outSize.y - 0.6) < 0.002, `Expected Y(GDTF Z) 0.6m, got ${outSize.y}`);
  assert.ok(Math.abs(outSize.z - 0.2) < 0.002, `Expected Z(GDTF Y) 0.2m, got ${outSize.z}`);
  assert.ok(Math.abs(outBox.max.y) < 1e-4, 'originSnap=top should align max.y to 0');

  const glb = await exportObject3DToGlb(normalized);
  const gltfJson = parseGlbJsonChunk(glb);
  assert.equal(gltfJson.extensionsUsed, undefined, 'Normalized custom GLB must not emit extensionsUsed');
  assert.equal(gltfJson.extensionsRequired, undefined, 'Normalized custom GLB must not emit extensionsRequired');
  for (const mat of gltfJson.materials || []) {
    assert.equal(mat.extensions, undefined, 'Normalized custom GLB material must not emit extensions');
  }
  for (const node of gltfJson.nodes || []) {
    assert.equal(node.extensions, undefined, 'Normalized custom GLB node must not emit extensions');
  }
});

test('WheelSlotIndex out-of-range is flagged by validator and dropped from XML', () => {
  const p = createSamplePreset('sample_moving_spot_14ch');
  const chWheel = p.dmxModes[0].channels.find((c) => c.functions.some((f) => f.wheelId));
  assert.ok(chWheel);
  chWheel.functions[0].autoSplitWheel = false;
  chWheel.functions[0].channelSets = [
    { name: 'Open', dmxFrom: 0, wheelSlotIndex: 1 },
    { name: 'Dangling', dmxFrom: 128, wheelSlotIndex: 99 },
  ];

  const v = validateProject(p, 200);
  assert.equal(v.isValid, false);
  assert.ok(v.errors.some((e) => e.includes('WheelSlotIndex (99)')));

  const { xml } = buildGdtfDescriptionXml(p);
  assert.ok(xml.includes('Name="Open" DMXFrom="0/1" WheelSlotIndex="1"'));
  assert.ok(xml.includes('Name="Dangling" DMXFrom="128/1" />'));
  assert.ok(!xml.includes('WheelSlotIndex="99"'));
});

test('resolveEffectiveGeometryRole stays consistent across wash bar toggle modes', () => {
  const wb = createDefaultProject('led_wash_bar');
  wb.washConfig = { hasTilt: false, pixelMode: false, lensCount: 8 };
  assert.equal(resolveEffectiveGeometryRole(wb, 'head'), 'root');
  assert.equal(resolveEffectiveGeometryRole(wb, 'yoke'), 'root');
  assert.equal(resolveEffectiveGeometryRole(wb, 'beam'), 'beam');

  wb.washConfig = { hasTilt: true, pixelMode: false, lensCount: 8 };
  assert.equal(resolveEffectiveGeometryRole(wb, 'head'), 'head');
  assert.equal(resolveEffectiveGeometryRole(wb, 'yoke'), 'root');

  wb.washConfig = { hasTilt: true, pixelMode: true, lensCount: 8 };
  assert.equal(resolveEffectiveGeometryRole(wb, 'beam'), 'root');
  assert.equal(resolveEffectiveGeometryRole(wb, 'head'), 'head');
});

test('Wash bar keeps Tilt on Head and Dimmer on Beam across option toggles without overwriting geometryRole', () => {
  const wb = createDefaultProject('led_wash_bar');
  const tiltCh = wb.dmxModes[0].channels.find((c) => c.functions[0].attribute === 'Tilt');
  const dimCh = wb.dmxModes[0].channels.find((c) => c.functions[0].attribute === 'Dimmer');
  assert.equal(tiltCh.geometryRole, 'head');
  assert.equal(dimCh.geometryRole, 'beam');

  // チルトなし -> チルトありへ戻しても、XML の Geometry="Head" が維持される
  wb.washConfig.hasTilt = false;
  assert.equal(resolveEffectiveGeometryRole(wb, tiltCh.geometryRole), 'root');
  wb.washConfig.hasTilt = true;
  assert.equal(resolveEffectiveGeometryRole(wb, tiltCh.geometryRole), 'head');

  // ピクセル ON -> OFF へ戻しても Dimmer が Beam へ戻る
  wb.washConfig.pixelMode = true;
  assert.equal(resolveEffectiveGeometryRole(wb, dimCh.geometryRole), 'root');
  wb.washConfig.pixelMode = false;
  assert.equal(resolveEffectiveGeometryRole(wb, dimCh.geometryRole), 'beam');

  const { xml } = buildGdtfDescriptionXml(wb);
  assert.match(xml, /InitialFunction="Head_Tilt\.Tilt\.Tilt" Geometry="Head"/);
  assert.match(xml, /InitialFunction="Beam_Dimmer\.Dimmer\.Dimmer" Geometry="Beam"/);
});

test('Custom GLB bake converts all vertex attributes to GL_FLOAT and preserves winding on negative scale', async () => {
  const scene = new THREE.Group();

  // 非float (Uint16 UV / Uint8 Color) + skinIndex/skinWeight を持つメッシュ
  const geom = new THREE.BoxGeometry(1, 1, 1);
  const vCount = geom.attributes.position.count;
  const uvU16 = new Uint16Array(vCount * 2);
  const colU8 = new Uint8Array(vCount * 4);
  const skinIdx = new Uint16Array(vCount * 4);
  const skinW = new Float32Array(vCount * 4);
  for (let i = 0; i < vCount; i += 1) {
    uvU16[i * 2] = 32768;
    uvU16[i * 2 + 1] = 65535;
    colU8[i * 4] = 255;
    colU8[i * 4 + 1] = 128;
    colU8[i * 4 + 2] = 0;
    colU8[i * 4 + 3] = 255;
    skinW[i * 4] = 1;
  }
  geom.setAttribute('uv', new THREE.BufferAttribute(uvU16, 2, true));
  geom.setAttribute('color', new THREE.BufferAttribute(colU8, 4, true));
  geom.setAttribute('skinIndex', new THREE.BufferAttribute(skinIdx, 4, false));
  geom.setAttribute('skinWeight', new THREE.BufferAttribute(skinW, 4, false));

  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });

  // indexed + 負スケール(-1, 1, 1) と non-indexed + 負スケール(-1, 1, 1) の両方を検証
  const mirroredIndexed = new THREE.Mesh(geom, mat);
  mirroredIndexed.scale.set(-1, 1, 1);
  scene.add(mirroredIndexed);

  const mirroredNonIndexed = new THREE.Mesh(geom.toNonIndexed(), mat);
  mirroredNonIndexed.scale.set(-1, 1, 1);
  mirroredNonIndexed.position.set(2, 0, 0);
  scene.add(mirroredNonIndexed);

  const normalized = normalizeCustomMesh(
    scene,
    { originSnap: 'center', rotationDeg: { x: 0, y: 0, z: 0 }, offsetMm: { x: 0, y: 0, z: 0 } },
    { x: 0.6, y: 0.3, z: 0.3 },
  );

  const glb = await exportObject3DToGlb(normalized);
  const gltfJson = parseGlbJsonChunk(glb);
  for (const meshDef of gltfJson.meshes || []) {
    for (const prim of meshDef.primitives || []) {
      assert.equal(prim.attributes.JOINTS_0, undefined, 'JOINTS_0 must be stripped');
      assert.equal(prim.attributes.WEIGHTS_0, undefined, 'WEIGHTS_0 must be stripped');
      for (const [attrName, accIdx] of Object.entries(prim.attributes)) {
        const acc = gltfJson.accessors[accIdx];
        assert.equal(acc.componentType, 5126, `${attrName} accessor must be GL_FLOAT (5126)`);
        assert.ok(!acc.normalized, `${attrName} float accessor must not set normalized`);
      }
    }
  }

  // GLB を再パースして全三角形の幾何面法線と頂点法線が同じ向き（内積 > 0.99）であることを確認
  const loader = new GLTFLoader();
  const parsed = await new Promise((resolve, reject) => loader.parse(glb.buffer, '', resolve, reject));
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const faceN = new THREE.Vector3();
  const vertN = new THREE.Vector3();

  let checkedTris = 0;
  parsed.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    const pos = obj.geometry.attributes.position;
    const nrm = obj.geometry.attributes.normal;
    const idx = obj.geometry.index;
    const count = idx ? idx.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const i0 = idx ? idx.getX(i) : i;
      const i1 = idx ? idx.getX(i + 1) : i + 1;
      const i2 = idx ? idx.getX(i + 2) : i + 2;
      a.fromBufferAttribute(pos, i0);
      b.fromBufferAttribute(pos, i1);
      c.fromBufferAttribute(pos, i2);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      faceN.crossVectors(ab, ac).normalize();
      vertN.fromBufferAttribute(nrm, i0).normalize();
      assert.ok(faceN.dot(vertN) > 0.99, `Triangle winding flipped! dot=${faceN.dot(vertN)}`);
      checkedTris += 1;
    }
  });
  assert.equal(checkedTris, 24);
});

test('Custom Attribute names are sanitized per Annex C without breaking InitialFunction paths', () => {
  const p = createDefaultProject('static_par');
  p.dmxModes[0].channels[0].functions[0].attribute = 'My.Attr!';

  const v = validateProject(p, 100);
  assert.equal(v.isValid, true);
  assert.ok(v.warnings.some((w) => w.includes('Attribute「My.Attr!」')));

  const { xml } = buildGdtfDescriptionXml(p);
  assert.ok(xml.includes('<Attribute Name="My_Attr"'));
  assert.ok(xml.includes('<LogicalChannel Attribute="My_Attr"'));
  assert.ok(xml.includes('InitialFunction="Beam_My_Attr.My_Attr.Dimmer"'));
  assert.ok(!xml.includes('My.Attr!'));

  p.dmxModes[0].channels[0].functions[0].attribute = '   ';
  const vEmpty = validateProject(p, 100);
  assert.equal(vEmpty.isValid, false);
  assert.ok(vEmpty.errors.some((e) => e.includes('Attribute が入力されていません')));
});

test('Validator warns when Pan/Tilt channel exists without matching axis role', () => {
  const wb = createDefaultProject('led_wash_bar');
  assert.equal(validateProject(wb, 100).warnings.length, 0);

  wb.washConfig.hasTilt = false;
  const v = validateProject(wb, 100);
  assert.equal(v.isValid, true);
  assert.ok(v.warnings.some((w) => w.includes('Tilt') && w.includes('チルト軸')));
});

test('eulerXyzDegToRot3x3 matches Three.js XYZ Euler matrix', () => {
  assert.equal(eulerXyzDegToRot3x3(0, 0, 0), null);
  const rot = eulerXyzDegToRot3x3(-90, 35, 15);
  const m = new THREE.Matrix4().makeRotationFromEuler(
    new THREE.Euler(THREE.MathUtils.degToRad(-90), THREE.MathUtils.degToRad(35), THREE.MathUtils.degToRad(15), 'XYZ'),
  );
  const e = m.elements; // column-major
  const expectedRowMajor = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
  for (let i = 0; i < 9; i += 1) {
    assert.ok(Math.abs(rot[i] - expectedRowMajor[i]) < 1e-6, `Mismatch at index ${i}`);
  }
});

test('Custom template supports 0-beam fixtures (e.g. smoke machine) and nested Axis/Rectangle/Display trees', async () => {
  // 1. Beam 0個（Body のみ）
  const smoke = createDefaultProject('custom');
  smoke.meta.name = 'SmokeUnit';
  smoke.customConfig.nodes = smoke.customConfig.nodes.filter((n) => n.type !== 'beam');
  smoke.dmxModes[0].channels = [
    { ...createSimpleChannel(1, 'Fog1', 'root', 1, 0, 255, 0, 1), geometryId: 'node_body' },
    { ...createSimpleChannel(2, 'Fan1', 'root', 1, 0, 255, 0, 1), geometryId: 'node_body' },
  ];
  const vSmoke = validateProject(smoke, 100);
  assert.equal(vSmoke.isValid, true, vSmoke.errors.join('; '));
  const { xml: smokeXml } = buildGdtfDescriptionXml(smoke);
  assert.ok(!smokeXml.includes('<Beam '), '0-beam custom fixture should not emit <Beam>');
  assert.ok(smokeXml.includes('Geometry="Body"'));

  // 2. 複合ツリー（Body -> Axis(Tilt) -> Beam(Rectangle, forward -Y) + Display(panel) + 重複NoFeature）
  const complex = createDefaultProject('custom');
  complex.meta.name = 'CustomProjDisplay';
  const bodyNode = complex.customConfig.nodes[0];
  const tiltAxis = createCustomNode('axis', {
    id: 'node_tilt',
    name: 'HeadTilt',
    parentId: bodyNode.id,
    positionMm: { x: 0, y: 0, z: -150 },
  });
  const rectBeam = createCustomNode('beam', {
    id: 'node_rect',
    name: 'ProjectorBeam',
    parentId: tiltAxis.id,
    positionMm: { x: 0, y: -100, z: 0 },
    rotationDeg: { x: -90, y: 0, z: 0 },
    beam: {
      lampType: 'LED',
      beamType: 'Rectangle',
      beamAngle: 20,
      fieldAngle: 25,
      beamRadius: 35,
      throwRatio: 1.5,
      rectangleRatio: 1.7778,
      powerConsumption: 300,
      luminousFlux: 5000,
      colorTemperature: 6500,
    },
  });
  const panelDisplay = createCustomNode('display', {
    id: 'node_disp',
    name: 'FrontScreen',
    parentId: bodyNode.id,
    positionMm: { x: 0, y: -110, z: -80 },
    part: { hasModel: true, templateShape: 'panel', sizeMm: { x: 400, y: 30, z: 240 } },
    display: { textureName: 'PanelTex' },
  });
  complex.customConfig.nodes = [bodyNode, tiltAxis, rectBeam, panelDisplay];
  complex.dmxModes[0].channels = [
    { ...createSimpleChannel(1, 'Tilt', 'head', 2, 32768, 32768, -45, 45), geometryId: tiltAxis.id },
    { ...createSimpleChannel(3, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'), geometryId: rectBeam.id },
    { ...createSimpleChannel(4, 'NoFeature', 'root', 1, 0, 0, 0, 1), geometryId: bodyNode.id },
    { ...createSimpleChannel(5, 'NoFeature', 'root', 1, 0, 0, 0, 1), geometryId: bodyNode.id },
  ];

  const vComp = validateProject(complex, 200);
  assert.equal(vComp.isValid, true, vComp.errors.join('; '));
  assert.ok(!vComp.warnings.some((w) => w.includes('3Dモデルなし')), 'HeadTilt has model so should not warn');
  assert.ok(vComp.warnings.some((w) => w.includes('Rectangle')), 'Tilt + Rectangle triggers compatibility note');

  const { xml: compXml } = buildGdtfDescriptionXml(complex);
  assert.ok(compXml.includes('<Axis Name="HeadTilt"'));
  assert.ok(compXml.includes('<Beam Name="ProjectorBeam"'));
  assert.ok(compXml.includes('BeamType="Rectangle"'));
  assert.ok(compXml.includes('ThrowRatio="1.5"'));
  assert.ok(compXml.includes('RectangleRatio="1.7778"'));
  assert.ok(compXml.includes('<Display Name="FrontScreen"'));
  assert.ok(compXml.includes('Texture="PanelTex"'));
  assert.ok(compXml.includes('{0.000000,0.000000,1.000000,0.000000}') && compXml.includes('{0.000000,-1.000000,0.000000'));
  assert.ok(!compXml.includes('Unused_CH5'), '2nd NoFeature should reuse existing geometry instead of Unused_CH5');
  assert.ok(compXml.includes('HeadTilt_NoFeature.NoFeature.NoFeature'));

  // バリデータ異常系: ThrowRatio <= 0 / 非 Axis への Tilt 警告 / 循環防止
  rectBeam.beam.throwRatio = 0;
  const vBadThrow = validateProject(complex, 100);
  assert.equal(vBadThrow.isValid, false);
  assert.ok(vBadThrow.errors.some((e) => e.includes('ThrowRatio')));
  rectBeam.beam.throwRatio = 1.5;

  complex.dmxModes[0].channels[0].geometryId = bodyNode.id;
  const vNonAxis = validateProject(complex, 100);
  assert.ok(vNonAxis.warnings.some((w) => w.includes('回転軸 (Axis) 以外')));

  // 循環参照を仕込んでも resolveCustomNodes が安全にルート直下へ補正すること
  bodyNode.parentId = tiltAxis.id;
  tiltAxis.parentId = rectBeam.id;
  const safeTree = resolveCustomNodes(complex);
  assert.equal(safeTree.rootNode.id, bodyNode.id);
  assert.equal(safeTree.rootNode.parentId, null);

  // JSZip パッケージ生成テスト
  const require = createRequire(import.meta.url);
  const JSZip = require(path.join(repoDir, 'vendor/jszip/jszip.min.js'));
  const prevWindow = globalThis.window;
  globalThis.window = { ...(prevWindow || {}), JSZip };
  try {
    const pkg = await buildGdtfPackage(complex);
    const zip = await JSZip.loadAsync(await pkg.blob.arrayBuffer());
    assert.ok(zip.file('description.xml'));
    assert.ok(zip.file('models/gltf/body.glb'));
    assert.ok(zip.file('models/gltf/headtilt.glb'));
    assert.ok(zip.file('models/gltf/frontscreen.glb'));
    assert.equal(zip.file('models/gltf/projectorbeam.glb'), null, 'hasModel=false node should not emit GLB');
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('DIRECTION_PRESETS orient -Z beam toward exact expected GDTF world vectors', () => {
  const expectedByLabelPrefix = {
    下向き: [0, 0, -1],
    正面向き: [0, -1, 0],
    上向き: [0, 0, 1],
    後ろ向き: [0, 1, 0],
    左向き: [-1, 0, 0],
    右向き: [1, 0, 0],
  };
  for (const preset of DIRECTION_PRESETS) {
    const [rx, ry, rz] = preset.value.split(',').map(Number);
    const r = eulerXyzDegToRot3x3(rx, ry, rz) || [1, 0, 0, 0, 1, 0, 0, 0, 1];
    // Beam local direction = (0, 0, -1) -> R * (0,0,-1) = (-r02, -r12, -r22)
    const dir = [-r[2], -r[5], -r[8]].map((v) => (Math.abs(v) < 1e-6 ? 0 : Math.round(v * 1000) / 1000));
    const prefix = Object.keys(expectedByLabelPrefix).find((k) => preset.label.startsWith(k));
    assert.ok(prefix, `Unexpected preset label: ${preset.label}`);
    assert.deepEqual(dir, expectedByLabelPrefix[prefix], `${preset.label} (${preset.value}) pointed to ${dir}`);
  }
});

test('Display Texture preserves dots/UTF-8, child transform composes on delete, and Pan+Tilt on same Axis warns', () => {
  // 1. Display Texture 名がサニタイズで欠落せずそのまま保たれること
  const p = createDefaultProject('custom');
  const body = p.customConfig.nodes[0];
  const disp = createCustomNode('display', {
    id: 'n_disp',
    name: 'Screen',
    parentId: body.id,
    display: { textureName: 'Screen.Tex_日本語' },
  });
  p.customConfig.nodes.push(disp);
  const { xml } = buildGdtfDescriptionXml(p);
  assert.ok(xml.includes('Texture="Screen.Tex_日本語"'));

  // 2. 回転済み親パーツ削除時に子パーツの位置・回転が正しく合成変換されること
  const delParent = createCustomNode('geometry', {
    id: 'n_arm',
    parentId: body.id,
    positionMm: { x: 100, y: 0, z: -200 },
    rotationDeg: { x: 0, y: 90, z: 0 }, // local -Z becomes +X
  });
  const child = createCustomNode('beam', {
    id: 'n_child',
    parentId: delParent.id,
    positionMm: { x: 0, y: 0, z: -50 },
    rotationDeg: { x: 0, y: 0, z: 0 },
  });
  composeChildTransformOnDelete(child, delParent);
  assert.deepEqual(child.positionMm, { x: 50, y: 0, z: -200 });
  assert.equal(child.rotationDeg.y, 90);

  // 3. 同じ Axis に Pan と Tilt を両方置いたとき注意が出ること
  const singleAxis = createCustomNode('axis', { id: 'n_ax', name: 'DualAxis', parentId: body.id });
  p.customConfig.nodes = [body, singleAxis];
  p.dmxModes[0].channels = [
    { ...createSimpleChannel(1, 'Pan', 'yoke', 2, 32768, 32768, -270, 270), geometryId: singleAxis.id },
    { ...createSimpleChannel(3, 'Tilt', 'head', 2, 32768, 32768, -135, 135), geometryId: singleAxis.id },
  ];
  const vDual = validateProject(p, 100);
  assert.equal(vDual.isValid, true);
  assert.ok(vDual.warnings.some((w) => w.includes('Pan と Tilt の両方')));

  // 4. 同じモード内で複数 Beam に Dimmer を割り当てた場合、GDTF 上は有効だが MagicVis 向け注意が出ること
  const b2 = createCustomNode('beam', { id: 'n_beam2', name: 'LaserBeam', parentId: body.id });
  p.customConfig.nodes = [body, singleAxis, b2];
  p.dmxModes[0].channels = [
    { ...createSimpleChannel(1, 'Dimmer', 'beam', 1, 0, 255, 0, 1), geometryId: singleAxis.id },
    { ...createSimpleChannel(2, 'Dimmer', 'beam', 1, 0, 255, 0, 1), geometryId: b2.id },
  ];
  const vMulti = validateProject(p, 100);
  assert.equal(vMulti.isValid, true);
  assert.ok(vMulti.warnings.some((w) => w.includes('MagicVis') && w.includes('Dimmer')));
});

test('parseProjectJson sanitizes customConfig XSS and invalid values safely', () => {
  const raw = JSON.stringify({
    version: 2,
    templateId: 'custom',
    meta: { manufacturer: 'Test', name: 'CustomXSS' },
    dmxModes: [],
    customConfig: {
      nodes: [
        {
          id: 'n1',
          name: 'Body',
          type: 'geometry',
          parentId: null,
          part: { hasModel: true, sizeMm: { x: '300" onclick="x()', y: -5, z: 100 } },
        },
        {
          id: 'n2',
          name: 'Beam',
          type: 'beam',
          parentId: 'n1',
          beam: { beamType: 'Rectangle', throwRatio: '1.8"><script>', rectangleRatio: 'bad' },
        },
      ],
    },
  });
  const clean = parseProjectJson(raw);
  assert.equal(clean.templateId, 'custom');
  assert.equal(typeof clean.customConfig.nodes[0].part.sizeMm.x, 'number');
  assert.equal(clean.customConfig.nodes[0].part.sizeMm.x, 250);
  assert.equal(clean.customConfig.nodes[0].part.sizeMm.y, 1);
  assert.equal(clean.customConfig.nodes[1].beam.throwRatio, 1.5);
  assert.equal(clean.customConfig.nodes[1].beam.rectangleRatio, 1.7778);
});

test('Gobo Shake & Gobo Rotate share Gobo wheel slots, emit SubPhysicalUnit Amplitude, CW/Stop/CCW, and ModeMaster', () => {
  const p = createDefaultProject('moving_head');
  const chGobo = p.dmxModes[0].channels.find((c) => c.functions[0].attribute === 'Gobo1');
  assert.ok(chGobo);

  // 1. Gobo1SelectShake に Open 除外自動分割を設定 -> 元の WheelSlotIndex (2, 3, 4) を維持して共有すること
  chGobo.functions[0].dmxFrom = 0;
  chGobo.functions[0].dmxTo = 127;
  chGobo.functions.push({
    id: 'cf_shake',
    name: 'Gobo1Shake',
    attribute: 'Gobo1SelectShake',
    dmxFrom: 128,
    dmxTo: 255,
    defaultVal: 128,
    physicalFrom: 0.5,
    physicalTo: 10,
    wheelId: 'wheel_gobo_1',
    autoSplitWheel: true,
    excludeOpenFromAutoSplit: true,
    channelSets: [],
  });

  // 2. Gobo1Pos / Gobo1PosRotate チャンネル追加（ModeMaster 連動 ＋ CW/Stop/CCW 物理値）
  const chGoboRot = {
    id: 'ch_gobo_pos',
    offset: 9,
    resolution: 1,
    geometryRole: 'beam',
    highlightVal: 0,
    master: 'None',
    snap: false,
    functions: [
      {
        id: 'cf_g_idx',
        name: 'Gobo1Pos',
        attribute: 'Gobo1Pos',
        dmxFrom: 0,
        dmxTo: 127,
        defaultVal: 0,
        physicalFrom: 0,
        physicalTo: 540,
        wheelId: '',
        modeMasterChannelId: chGobo.id,
        modeFrom: 0,
        modeTo: 127,
        channelSets: [],
      },
      {
        id: 'cf_g_rot',
        name: 'Gobo1PosRotate',
        attribute: 'Gobo1PosRotate',
        dmxFrom: 128,
        dmxTo: 255,
        defaultVal: 192,
        physicalFrom: -180,
        physicalTo: 180,
        wheelId: '',
        modeMasterChannelId: chGobo.id,
        modeFrom: 128,
        modeTo: 255,
        channelSets: buildSpinDirectionChannelSets(128, 255, 180),
      },
    ],
  };
  p.dmxModes[0].channels.push(chGoboRot);

  const v = validateProject(p, 200);
  assert.equal(v.isValid, true, v.errors.join('; '));

  const { xml, wheelImages } = buildGdtfDescriptionXml(p);
  // Gobo Wheel 画像は二重生成されず 3枚 (Gobo 1..3) のみ
  assert.equal(wheelImages.length, 3);
  // シェイク属性に Amplitude SubPhysicalUnit が出力される
  assert.match(xml, /<Attribute Name="Gobo1SelectShake"[\s\S]*?<SubPhysicalUnit Type="Amplitude" PhysicalUnit="Percent" PhysicalFrom="20" PhysicalTo="20" \/>/);
  // Open(#1) 除外の Gobo1SelectShake は WheelSlotIndex 2, 3, 4 を出力する
  const shakeBlock = xml.match(/Name="Gobo1Shake"[^>]*>[\s\S]*?<\/ChannelFunction>/)?.[0] || '';
  assert.ok(shakeBlock.includes('WheelSlotIndex="2"'));
  assert.ok(shakeBlock.includes('WheelSlotIndex="3"'));
  assert.ok(shakeBlock.includes('WheelSlotIndex="4"'));
  assert.ok(!shakeBlock.includes('WheelSlotIndex="1"'));
  // ModeMaster と CW/Stop/CCW PhysicalFrom/PhysicalTo が出力される
  assert.ok(xml.includes('ModeMaster="Beam_Gobo1" ModeFrom="0/1" ModeTo="127/1"'));
  assert.ok(xml.includes('ModeMaster="Beam_Gobo1" ModeFrom="128/1" ModeTo="255/1"'));
  assert.match(xml, /<ChannelSet Name="CW" DMXFrom="128\/1" PhysicalFrom="-180" PhysicalTo="0" \/>/);
  assert.match(xml, /<ChannelSet Name="Stop" DMXFrom="\d+\/1" PhysicalFrom="0" PhysicalTo="0" \/>/);
  assert.match(xml, /<ChannelSet Name="CCW" DMXFrom="\d+\/1" PhysicalFrom="0" PhysicalTo="180" \/>/);

  // 異常系: ModeMaster 自己参照・ModeFrom > ModeTo の検証エラー
  chGoboRot.functions[0].modeMasterChannelId = chGoboRot.id;
  const vSelf = validateProject(p, 200);
  assert.equal(vSelf.isValid, false);
  assert.ok(vSelf.errors.some((e) => e.includes('自分自身を連動元')));

  chGoboRot.functions[0].modeMasterChannelId = chGobo.id;
  chGoboRot.functions[0].modeFrom = 200;
  chGoboRot.functions[0].modeTo = 100;
  const vRange = validateProject(p, 200);
  assert.equal(vRange.isValid, false);
  assert.ok(vRange.errors.some((e) => e.includes('ModeFrom')));

  // 連動元チャンネル削除時、他機能に残った ModeMaster 参照と範囲が初期化されること
  removeChannelFromMode(p.dmxModes[0], chGobo.id);
  assert.equal(chGoboRot.functions[0].modeMasterChannelId, '');
  assert.equal(chGoboRot.functions[0].modeFrom, 0);
  assert.equal(chGoboRot.functions[0].modeTo, 255);
  assert.equal(chGoboRot.functions[1].modeMasterChannelId, '');
  const vAfterDel = validateProject(p, 200);
  assert.equal(vAfterDel.isValid, true, vAfterDel.errors.join('; '));
});

test('buildGdtfPackage bundles description.xml and extension-free GLBs via JSZip', async () => {
  const require = createRequire(import.meta.url);
  const JSZip = require(path.join(repoDir, 'vendor/jszip/jszip.min.js'));
  const prevWindow = globalThis.window;
  globalThis.window = { ...(prevWindow || {}), JSZip };

  try {
    const p = createDefaultProject('static_par');
    p.meta.manufacturer = 'Test/Mfg';
    p.meta.name = 'Unit:Par*1';
    const pkg = await buildGdtfPackage(p);
    assert.equal(pkg.fileName, 'Test_Mfg@Unit_Par_1.gdtf');

    const buf = await pkg.blob.arrayBuffer();
    const zip = await JSZip.loadAsync(buf);
    const xmlFile = zip.file('description.xml');
    const glbFile = zip.file('models/gltf/body.glb');
    assert.ok(xmlFile, 'description.xml must exist in .gdtf ZIP');
    assert.ok(glbFile, 'models/gltf/body.glb must exist in .gdtf ZIP');

    const glbBytes = await glbFile.async('uint8array');
    const gltfJson = parseGlbJsonChunk(glbBytes);
    assert.equal(gltfJson.extensionsUsed, undefined);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('cieXyYToHex converts CIE xyY back to sRGB hex accurately', () => {
  const redXyY = hexToCieXyY('#ff0000').formatted;
  assert.equal(cieXyYToHex(redXyY), '#ff0000');
  const blueXyY = hexToCieXyY('#0000ff').formatted;
  assert.equal(cieXyYToHex(blueXyY), '#0000ff');
  assert.equal(cieXyYToHex('0.3127,0.3290,0'), '#000000');
  assert.match(cieXyYToHex('0.68,0.31,100'), /^#[0-9a-f]{6}$/);
});

test('parseXmlDocument parses comments, CDATA, entities, and self-closing tags', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <!-- header comment -->
    <GDTF DataVersion="1.2">
      <FixtureType Name="Spot &amp; Wash" Description="A &lt;B&gt; &quot;1&quot;">
        <Meta><![CDATA[raw <text> & kept]]></Meta>
      </FixtureType>
    </GDTF>`;
  const doc = parseXmlDocument(xml);
  assert.equal(doc.tag, 'GDTF');
  assert.equal(doc.attrs.DataVersion, '1.2');
  const ft = doc.children[0];
  assert.equal(ft.attrs.Name, 'Spot & Wash');
  assert.equal(ft.attrs.Description, 'A <B> "1"');
  assert.equal(ft.children[0].text, 'raw <text> & kept');
});

test('inspectGdtfPackage round-trips exported moving spot & pixel wash bar .gdtf packages', async () => {
  const require = createRequire(import.meta.url);
  const JSZip = require(path.join(repoDir, 'vendor/jszip/jszip.min.js'));
  const prevWindow = globalThis.window;
  globalThis.window = { ...(prevWindow || {}), JSZip };

  try {
    // 1. ムービングスポットサンプル（ColorWheel・GoboWheel・ModeMaster・GLB・Thumbnail）
    const png1x1 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0X8AAAAASUVORK5CYII=';
    const spot = createSamplePreset('sample_moving_spot_14ch');
    spot.thumbnailDataUrl = png1x1;
    const gobo2RotCh = spot.dmxModes[0].channels.find((c) => c.id === 'ch_gobo2rot');
    if (gobo2RotCh) {
      gobo2RotCh.functions[1].modeMasterChannelId = 'ch_gobo2';
      gobo2RotCh.functions[1].modeFrom = 0;
      gobo2RotCh.functions[1].modeTo = 219;
    }
    // Node 環境には Canvas が無いため、ブラウザでのゴボPNG生成・同梱状態を再現する
    for (const w of spot.wheels) {
      if (w.type !== 'gobo') continue;
      for (const s of w.slots) {
        if (!s.isOpen) {
          s.imageDataUrl = png1x1;
          s.isCustomImage = true;
        }
      }
    }
    const spotPkg = await buildGdtfPackage(spot);
    const spotInspect = await inspectGdtfPackage(await spotPkg.blob.arrayBuffer(), {
      JSZip,
      fileName: spotPkg.fileName,
    });

    assert.equal(spotInspect.checks.isValid, true, spotInspect.checks.errors.join('; '));
    assert.equal(spotInspect.checks.warnings.length, 0, spotInspect.checks.warnings.join('; '));
    assert.equal(spotInspect.parsed.meta.dataVersion, '1.2');
    assert.ok(spotInspect.thumbnailDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(spotInspect.totalGlbVertices > 0);
    assert.ok(spotInspect.parsed.models.every((m) => m.glbMeta?.validGlb && m.glbMeta.extensionsUsed.length === 0));

    // Wheel の CIE 色見本変換と実ゴボ PNG 解決
    const colorWheel = spotInspect.parsed.wheels[0];
    assert.match(colorWheel.slots[1].previewHex, /^#[0-9a-f]{6}$/);
    const goboWheel = spotInspect.parsed.wheels[1];
    assert.ok(goboWheel.slots.length >= 2);
    for (const s of goboWheel.slots) {
      if (s.mediaFileName) {
        assert.ok(s.imageDataUrl.startsWith('data:image/png;base64,'));
      }
    }
    const goboPosCh = spotInspect.parsed.dmxModes[0].channels.find((c) =>
      c.functions.some((fn) => fn.attribute === 'Gobo2PosRotate'),
    );
    assert.ok(goboPosCh);
    assert.ok(goboPosCh.functions[1].modeMaster.includes('Gobo2'));

    // 2. ピクセルウォッシャーバーサンプル（GeometryReference + Break 展開）
    const wash = createSamplePreset('sample_wash_bar_tilt_pixel');
    const washPkg = await buildGdtfPackage(wash);
    const washInspect = await inspectGdtfPackage(await washPkg.blob.arrayBuffer(), {
      JSZip,
      fileName: washPkg.fileName,
    });
    assert.equal(washInspect.checks.isValid, true, washInspect.checks.errors.join('; '));
    assert.ok(washInspect.parsed.dmxModes[0].footprint >= 25);
    assert.ok(washInspect.parsed.dmxModes[0].expandedChannels.some((c) => c.geometryPath.includes('.')));

    // 3. 異常系: アセット欠損・DMX 重複・description.xml 欠損を検出すること
    const brokenZip = new JSZip();
    brokenZip.file(
      'description.xml',
      `<GDTF DataVersion="1.2">
        <FixtureType Name="Broken" Manufacturer="Test" FixtureTypeID="00000000-0000-4000-8000-000000000000">
          <AttributeDefinitions>
            <ActivationGroups />
            <FeatureGroups><FeatureGroup Name="Dimmer"><Feature Name="Dimmer" /></FeatureGroup></FeatureGroups>
            <Attributes><Attribute Name="Dimmer" Feature="Dimmer.Dimmer" /></Attributes>
          </AttributeDefinitions>
          <Wheels><Wheel Name="G1"><Slot Name="Gobo 1" MediaFileName="missing_gobo" /></Wheel></Wheels>
          <PhysicalDescriptions />
          <Models><Model Name="Body" Length="0.2" Width="0.2" Height="0.2" PrimitiveType="Cube" File="missing_body" /></Models>
          <Geometries><Geometry Name="Body" Model="Body" /></Geometries>
          <DMXModes>
            <DMXMode Name="M1" Geometry="Body">
              <DMXChannels>
                <DMXChannel DMXBreak="1" Offset="1" Geometry="Body"><LogicalChannel Attribute="Dimmer"><ChannelFunction Attribute="Dimmer" DMXFrom="0/1" Default="0/1" /></LogicalChannel></DMXChannel>
                <DMXChannel DMXBreak="1" Offset="1" Geometry="Body"><LogicalChannel Attribute="Dimmer"><ChannelFunction Attribute="Dimmer" DMXFrom="0/1" Default="0/1" /></LogicalChannel></DMXChannel>
              </DMXChannels>
            </DMXMode>
          </DMXModes>
        </FixtureType>
      </GDTF>`,
    );
    const brokenBytes = await brokenZip.generateAsync({ type: 'uint8array' });
    const brokenInspect = await inspectGdtfPackage(brokenBytes, { JSZip, fileName: 'broken.gdtf' });
    assert.equal(brokenInspect.checks.isValid, false);
    assert.ok(brokenInspect.checks.errors.some((e) => e.includes('3D ファイルが見つかりません')));
    assert.ok(brokenInspect.checks.errors.some((e) => e.includes('重複')));
    assert.ok(brokenInspect.checks.warnings.some((w) => w.includes('画像ファイルが見つかりません')));

    const noXmlZip = new JSZip();
    noXmlZip.file('dummy.txt', 'hello');
    const noXmlBytes = await noXmlZip.generateAsync({ type: 'uint8array' });
    await assert.rejects(() => inspectGdtfPackage(noXmlBytes, { JSZip }), /description\.xml/);

    // 4. ModeMaster の ChannelFunction パス参照・models/svg・models/gltf_high・.gltf 警告の仕様判定
    const specZip = new JSZip();
    specZip.file('models/svg/symbol_only.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');
    specZip.file(
      'models/gltf_high/alt_body.gltf',
      JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] }),
    );
    specZip.file(
      'description.xml',
      `<GDTF DataVersion="1.2">
        <FixtureType Name="SpecEdge" Manufacturer="Test" FixtureTypeID="00000000-0000-4000-8000-000000000001">
          <AttributeDefinitions>
            <ActivationGroups />
            <FeatureGroups><FeatureGroup Name="Gobo"><Feature Name="Gobo" /></FeatureGroup></FeatureGroups>
            <Attributes>
              <Attribute Name="Gobo1" Feature="Gobo.Gobo" />
              <Attribute Name="Gobo1Pos" Feature="Gobo.Gobo" />
            </Attributes>
          </AttributeDefinitions>
          <Wheels><Wheel Name="GW1"><Slot Name="Open" Color="0.3127,0.329,100" /></Wheel></Wheels>
          <PhysicalDescriptions />
          <Models>
            <Model Name="Sym" Length="0.2" Width="0.2" Height="0.2" PrimitiveType="Cube" File="symbol_only" />
            <Model Name="AltGltf" Length="0.2" Width="0.2" Height="0.2" PrimitiveType="Cube" File="alt_body" />
          </Models>
          <Geometries>
            <Geometry Name="Body" Model="Sym" />
            <Geometry Name="Head" Model="AltGltf" />
          </Geometries>
          <DMXModes>
            <DMXMode Name="M1" Geometry="Body">
              <DMXChannels>
                <DMXChannel DMXBreak="1" Offset="1" Geometry="Body" InitialFunction="Body_Gobo1.Gobo1.Open">
                  <LogicalChannel Attribute="Gobo1">
                    <ChannelFunction Name="Open" Attribute="Gobo1" DMXFrom="0/1" Default="0/1" Wheel="GW1" />
                    <ChannelFunction Name="Select" Attribute="Gobo1" DMXFrom="128/1" Default="128/1" Wheel="GW1" />
                  </LogicalChannel>
                </DMXChannel>
                <DMXChannel DMXBreak="1" Offset="2" Geometry="Body">
                  <LogicalChannel Attribute="Gobo1Pos">
                    <ChannelFunction Name="Idx" Attribute="Gobo1Pos" DMXFrom="0/1" Default="0/1" ModeMaster="Body_Gobo1.Gobo1.Select" ModeFrom="128/1" ModeTo="255/1" />
                  </LogicalChannel>
                </DMXChannel>
              </DMXChannels>
            </DMXMode>
          </DMXModes>
        </FixtureType>
      </GDTF>`,
    );
    const specInspect = await inspectGdtfPackage(await specZip.generateAsync({ type: 'uint8array' }), {
      JSZip,
      fileName: 'spec_edge.gdtf',
    });
    assert.equal(specInspect.checks.isValid, true, specInspect.checks.errors.join('; '));
    assert.ok(!specInspect.checks.warnings.some((w) => w.includes('ModeMaster')), 'ChannelFunction ModeMaster must be accepted');
    assert.ok(specInspect.checks.infos.some((i) => i.includes('SVG 形式')), 'SVG model should be reported as info');
    assert.ok(specInspect.checks.warnings.some((w) => w.includes('.gltf 形式')), '.gltf should trigger spec warning');

    // 5. 主要属性が Control.Control へ退化した .gdtf を読み込んだとき注意が出ること
    const degradedZip = new JSZip();
    degradedZip.file(
      'description.xml',
      `<GDTF DataVersion="1.2">
        <FixtureType Name="Degraded" Manufacturer="Test" FixtureTypeID="00000000-0000-4000-8000-000000000002">
          <AttributeDefinitions>
            <ActivationGroups />
            <FeatureGroups><FeatureGroup Name="Control"><Feature Name="Control" /></FeatureGroup></FeatureGroups>
            <Attributes>
              <Attribute Name="Dimmer" Feature="Control.Control" />
              <Attribute Name="ColorAdd_R" Feature="Control.Control" />
            </Attributes>
          </AttributeDefinitions>
          <PhysicalDescriptions />
          <Models><Model Name="Body" Length="0.2" Width="0.2" Height="0.2" PrimitiveType="Cube" /></Models>
          <Geometries><Geometry Name="Body" Model="Body" /></Geometries>
          <DMXModes>
            <DMXMode Name="M1" Geometry="Body">
              <DMXChannels>
                <DMXChannel DMXBreak="1" Offset="1" Geometry="Body"><LogicalChannel Attribute="Dimmer"><ChannelFunction Attribute="Dimmer" DMXFrom="0/1" Default="0/1" /></LogicalChannel></DMXChannel>
              </DMXChannels>
            </DMXMode>
          </DMXModes>
        </FixtureType>
      </GDTF>`,
    );
    const degradedInspect = await inspectGdtfPackage(await degradedZip.generateAsync({ type: 'uint8array' }), {
      JSZip,
      fileName: 'degraded.gdtf',
    });
    assert.ok(degradedInspect.checks.warnings.some((w) => w.includes('Control.Control') && w.includes('Dimmer')));
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('Attribute dictionary guard blocks export when unloaded and exported XML avoids Control.Control fallback', async () => {
  assert.equal(isAttributeDictionaryLoaded(), true);

  // 1. 全テンプレート・サンプルで標準属性が Control.Control に退化していないこと
  const coreAttrs = ['Dimmer', 'ColorAdd_R', 'ColorAdd_G', 'ColorAdd_B', 'Pan', 'Tilt', 'Shutter1', 'Gobo1', 'Color1'];
  for (const tplId of ['static_par', 'moving_head', 'led_tape_single', 'led_tape_pixel', 'led_wash_bar', 'custom']) {
    const p = createDefaultProject(tplId);
    const { xml } = buildGdtfDescriptionXml(p);
    const parsed = parseGdtfDescriptionXml(xml);
    for (const a of parsed.attributeDefinitions.attributes) {
      if (coreAttrs.includes(a.name)) {
        assert.notEqual(a.feature, 'Control.Control', `${tplId}: ${a.name} fell back to Control.Control`);
      }
    }
  }
  const spotXml = buildGdtfDescriptionXml(createSamplePreset('sample_moving_spot_14ch')).xml;
  const spotParsed = parseGdtfDescriptionXml(spotXml);
  assert.ok(spotParsed.attributeDefinitions.activationGroups.length > 0, 'ActivationGroups must not be empty');

  // 2. 辞書未読込時は validateProject がエラーになり、buildGdtfPackage が拒否されること
  const require = createRequire(import.meta.url);
  const JSZip = require(path.join(repoDir, 'vendor/jszip/jszip.min.js'));
  const prevWindow = globalThis.window;
  globalThis.window = { ...(prevWindow || {}), JSZip };
  setAttributeDictionary([]);
  try {
    assert.equal(isAttributeDictionaryLoaded(), false);
    const par = createDefaultProject('static_par');
    const v = validateProject(par, 100);
    assert.equal(v.isValid, false);
    assert.ok(v.errors.some((e) => e.includes('属性辞書')));
    await assert.rejects(() => buildGdtfPackage(par), /属性辞書/);
  } finally {
    setAttributeDictionary(attrJson.attributes);
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('Pixel direct_beams output mode emits individual Beam elements and visualizer compatibility warnings work', async () => {
  // 1. direct_beams モードで LED テープが GeometryReference ではなく個別 Beam で展開されること
  const tape = createDefaultProject('led_tape_pixel');
  tape.pixelConfig.pixelCount = 4;
  tape.pixelConfig.outputMode = 'direct_beams';
  const vTape = validateProject(tape, 100);
  assert.equal(vTape.isValid, true, vTape.errors.join('; '));

  const { xml: tapeXml } = buildGdtfDescriptionXml(tape);
  const tapeParsed = parseGdtfDescriptionXml(tapeXml);
  assert.ok(!tapeXml.includes('<GeometryReference '), 'direct_beams must not emit GeometryReference');
  assert.ok(!tapeXml.includes('File="pixel"'), 'direct_beams must not emit pixel.glb model');
  assert.ok(!tapeXml.includes('Model="Pixel"'), 'direct_beams <Beam> nodes must not attach Model="Pixel"');
  assert.ok(tapeXml.includes('<Beam Name="Pixel1"'));
  assert.ok(tapeXml.includes('<Beam Name="Pixel4"'));
  assert.equal(tapeParsed.dmxModes[0].footprint, 13); // 1 common Dimmer + 4 * 3 RGB

  // direct_beams の ZIP パッケージにも pixel.glb が入らず、inspectGdtfPackage がエラー0で通ること
  const require = createRequire(import.meta.url);
  const JSZip = require(path.join(repoDir, 'vendor/jszip/jszip.min.js'));
  const prevWindow = globalThis.window;
  globalThis.window = { ...(prevWindow || {}), JSZip };
  try {
    const pkg = await buildGdtfPackage(tape);
    const buf = await pkg.blob.arrayBuffer();
    const zip = await JSZip.loadAsync(buf);
    assert.equal(zip.file('models/gltf/pixel.glb'), null);
    const ins = await inspectGdtfPackage(buf, { JSZip, fileName: pkg.fileName });
    assert.equal(ins.checks.isValid, true, ins.checks.errors.join('; '));
    assert.equal(ins.checks.warnings.length, 0, ins.checks.warnings.join('; '));
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }

  // 2. 制御専用 (発光属性なし) に Beam が残っている場合・Axis モデルなし・Rectangle+Pan の注意検出
  const ctrl = createDefaultProject('custom');
  ctrl.dmxModes[0].channels = [
    { ...createSimpleChannel(1, 'Control1', 'root', 1, 0, 255, 0, 1), geometryId: 'node_body' },
  ];
  const vCtrl = validateProject(ctrl, 100);
  assert.equal(vCtrl.isValid, true);
  assert.ok(vCtrl.warnings.some((w) => w.includes('Beam パーツが残っています')));

  const axisProj = createDefaultProject('custom');
  const body = axisProj.customConfig.nodes[0];
  const axNoModel = createCustomNode('axis', {
    id: 'n_ax_nomodel',
    name: 'PanAxis',
    parentId: body.id,
    part: { hasModel: false },
  });
  const rectBeam = createCustomNode('beam', {
    id: 'n_rect_b',
    name: 'RectBeam',
    parentId: axNoModel.id,
    beam: { beamType: 'Rectangle', throwRatio: 1.5, rectangleRatio: 1.7778 },
  });
  axisProj.customConfig.nodes = [body, axNoModel, rectBeam];
  axisProj.dmxModes[0].channels = [
    { ...createSimpleChannel(1, 'Pan', 'yoke', 2, 32768, 32768, -270, 270), geometryId: axNoModel.id },
    { ...createSimpleChannel(3, 'Dimmer', 'beam', 1, 0, 255, 0, 1), geometryId: rectBeam.id },
  ];
  const vAx = validateProject(axisProj, 100);
  assert.equal(vAx.isValid, true);
  assert.ok(vAx.warnings.some((w) => w.includes('3Dモデルなし')));
  assert.ok(vAx.warnings.some((w) => w.includes('Rectangle')));

  // 3. 86 ピクセル超えで MagicVis 上限注意が出ること（86 以下は出ないこと）
  tape.pixelConfig.pixelCount = 86;
  const v86 = validateProject(tape, 100);
  assert.equal(v86.isValid, true);
  assert.ok(!v86.warnings.some((w) => w.includes('86 ピクセル')));

  tape.pixelConfig.pixelCount = 100;
  const v100 = validateProject(tape, 100);
  assert.equal(v100.isValid, true);
  assert.ok(v100.warnings.some((w) => w.includes('86 ピクセル')));
});

test('Console/Visualizer compatibility: ActivationGroup expansion, Dimmer default 0, 2-range Strobe, GLB Model dimensions, MainAttribute, and DMXChannel sort', async () => {
  // 1. (n) 付き ActivationGroup の展開 & MainAttribute 出力（存在しない親属性は出力しない）
  const spot = createSamplePreset('sample_moving_spot_14ch');
  const { xml: spotXml } = buildGdtfDescriptionXml(spot);
  assert.ok(!spotXml.includes('(n)'), 'ActivationGroup must not contain literal (n)');
  assert.ok(spotXml.includes('<ActivationGroup Name="Gobo1" />'));
  assert.ok(spotXml.includes('<ActivationGroup Name="Gobo2" />'));
  assert.ok(spotXml.includes('<ActivationGroup Name="Gobo2Pos" />'));
  assert.match(spotXml, /<Attribute Name="Gobo1WheelSpin"[^>]*ActivationGroup="Gobo1"[^>]*MainAttribute="Gobo1"/);
  assert.match(spotXml, /<Attribute Name="Gobo2WheelSpin"[^>]*ActivationGroup="Gobo2"[^>]*MainAttribute="Gobo2"/);
  assert.match(spotXml, /<Attribute Name="Gobo2PosRotate"[^>]*ActivationGroup="Gobo2Pos"[^>]*MainAttribute="Gobo2Pos"/);
  assert.match(spotXml, /<Attribute Name="Gobo1"[^>]*ActivationGroup="Gobo1"/);
  assert.match(spotXml, /<Attribute Name="Gobo2"[^>]*ActivationGroup="Gobo2"/);

  // 親属性が存在しない場合は MainAttribute を出力しないこと
  const orphan = createDefaultProject('static_par');
  orphan.dmxModes[0].channels.push(createSimpleChannel(5, 'Gobo1WheelSpin', 'beam', 1, 0, 0, -180, 180));
  const { xml: orphanXml } = buildGdtfDescriptionXml(orphan);
  assert.ok(!orphanXml.includes('MainAttribute="Gobo1"'), 'MainAttribute must not dangle when Gobo1 is absent');

  // Effects1Pos + Effects1PosRotate で MainAttribute="Effects1Pos" が出力されること
  const fxProj = createDefaultProject('static_par');
  const fxRotCh = createSimpleChannel(5, 'Effects1Pos', 'beam', 1, 0, 0, 0, 360);
  fxRotCh.functions[0].dmxTo = 127;
  fxRotCh.functions.push({
    ...fxRotCh.functions[0],
    id: 'cf_fx_rot',
    name: 'Effects1PosRotate',
    attribute: 'Effects1PosRotate',
    dmxFrom: 128,
    dmxTo: 255,
    defaultVal: 192,
  });
  fxProj.dmxModes[0].channels.push(fxRotCh);
  const { xml: fxXml } = buildGdtfDescriptionXml(fxProj);
  assert.match(fxXml, /<Attribute Name="Effects1PosRotate"[^>]*MainAttribute="Effects1Pos"/);

  // 2. led_tape_pixel の Dimmer 既定値が 0/1 であること
  const tape = createDefaultProject('led_tape_pixel');
  const { xml: tapeXml } = buildGdtfDescriptionXml(tape);
  assert.match(tapeXml, /Attribute="Dimmer"[\s\S]*?DMXFrom="0\/1" Default="0\/1"/);

  // 3. Strobe チャンネルが Open (0..9, Shutter1) と Strobe (10..255, Shutter1Strobe) の2区間かつ MainAttribute="Shutter1" であること
  for (const proj of [
    createDefaultProject('led_wash_bar'),
    createSamplePreset('sample_led_par_7ch'),
    createSamplePreset('sample_wash_bar_tilt_pixel'),
  ]) {
    const v = validateProject(proj, 200);
    assert.equal(v.isValid, true, v.errors.join('; '));
    const { xml } = buildGdtfDescriptionXml(proj);
    assert.match(xml, /<Attribute Name="Shutter1Strobe"[^>]*MainAttribute="Shutter1"/);
    assert.match(xml, /<ChannelFunction Name="Open" Attribute="Shutter1" DMXFrom="0\/1" Default="0\/1" PhysicalFrom="1" PhysicalTo="1"/);
    assert.match(xml, /<ChannelFunction Name="Strobe" Attribute="Shutter1Strobe" DMXFrom="10\/1" Default="10\/1" PhysicalFrom="1" PhysicalTo="20"/);
  }

  const standaloneStrobe = createStrobeChannel(5, 'beam');
  assert.equal(standaloneStrobe.functions.length, 2);
  assert.equal(standaloneStrobe.functions[0].attribute, 'Shutter1');
  assert.equal(standaloneStrobe.functions[1].attribute, 'Shutter1Strobe');

  // 4. DMXChannel が DMX Offset 昇順で出力されること
  const unsorted = createDefaultProject('static_par');
  unsorted.dmxModes[0].channels = [
    createSimpleChannel(4, 'ColorAdd_B', 'beam', 1, 0, 255, 0, 1),
    createSimpleChannel(1, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'),
    createSimpleChannel(3, 'ColorAdd_G', 'beam', 1, 0, 255, 0, 1),
    createSimpleChannel(2, 'ColorAdd_R', 'beam', 1, 0, 255, 0, 1),
  ];
  const { xml: sortedXml } = buildGdtfDescriptionXml(unsorted);
  const offsets = [...sortedXml.matchAll(/<DMXChannel[^>]*Offset="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(offsets, [1, 2, 3, 4]);

  // 5. 各テンプレートで <Model L/W/H> と書き出した GLB の実寸バウンディングボックスが一致すること
  const require = createRequire(import.meta.url);
  const JSZip = require(path.join(repoDir, 'vendor/jszip/jszip.min.js'));
  const prevWindow = globalThis.window;
  globalThis.window = { ...(prevWindow || {}), JSZip };
  const loader = new GLTFLoader();
  try {
    for (const p of [
      createDefaultProject('static_par'),
      createDefaultProject('moving_head'),
      createDefaultProject('led_tape_pixel'),
      createDefaultProject('led_wash_bar'),
      createDefaultProject('custom'),
    ]) {
      const pkg = await buildGdtfPackage(p);
      const buf = await pkg.blob.arrayBuffer();
      const zip = await JSZip.loadAsync(buf);
      const descXml = await zip.file('description.xml').async('string');
      const modelTags = [...descXml.matchAll(/<Model Name="([^"]+)" Length="([^"]+)" Width="([^"]+)" Height="([^"]+)"[^>]*File="([^"]+)"/g)];
      assert.ok(modelTags.length >= 1);
      for (const mTag of modelTags) {
        const [, , lenStr, widStr, hgtStr, fileBase] = mTag;
        const glbEntry = zip.file(`models/gltf/${fileBase}.glb`);
        assert.ok(glbEntry, `Missing GLB ${fileBase}.glb`);
        const glbU8 = await glbEntry.async('uint8array');
        const glbAb = glbU8.buffer.slice(glbU8.byteOffset, glbU8.byteOffset + glbU8.byteLength);
        const gltf = await loader.parseAsync(glbAb, '');
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const size = new THREE.Vector3();
        box.getSize(size);
        assert.ok(Math.abs(size.x - Number(lenStr)) < 0.001, `${p.templateId}:${fileBase} Length mismatch`);
        assert.ok(Math.abs(size.z - Number(widStr)) < 0.001, `${p.templateId}:${fileBase} Width mismatch`);
        assert.ok(Math.abs(size.y - Number(hgtStr)) < 0.001, `${p.templateId}:${fileBase} Height mismatch`);
      }
    }
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});


test('audit improvements: corrupt GLB JSON, XML parser guards, validator checks, ChannelSet dedup, and parseHexRgb', () => {
  // 1. parseGlbMetadata catches corrupted JSON chunk instead of throwing
  const badJson = new TextEncoder().encode('{not-valid-json');
  const glbLen = 12 + 8 + badJson.length;
  const badGlb = new Uint8Array(glbLen);
  const view = new DataView(badGlb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, glbLen, true);
  view.setUint32(12, badJson.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  badGlb.set(badJson, 20);
  const glbRes = parseGlbMetadata(badGlb);
  assert.equal(glbRes.validGlb, false);
  assert.ok(glbRes.error.includes('破損'));

  // 2. parseXmlDocument rejects unclosed tags, mismatched closing tags, and survives out-of-range entities
  assert.throws(() => parseXmlDocument('<GDTF><FixtureType></GDTF>'), /一致しません/);
  assert.throws(() => parseXmlDocument('<GDTF><FixtureType>'), /閉じられていません/);
  const entDoc = parseXmlDocument('<GDTF Name="&#x9999999;&#65;" />');
  assert.equal(entDoc.attrs.Name, '&#x9999999;A');

  // 3. validator checks integer offset, ChannelSet duplicates, NoFeature ModeMaster, circular ModeMaster
  const p = createDefaultProject('static_par');
  const ch1 = createSimpleChannel(1, 'Dimmer', 'beam', 1, 0, 255, 0, 1);
  const ch2 = createSimpleChannel(2, 'ColorAdd_R', 'beam', 1, 0, 255, 0, 1);
  const chNoFeat = createSimpleChannel(3, 'NoFeature', 'root', 1, 0, 0, 0, 1);
  ch1.functions[0].modeMasterChannelId = ch2.id;
  ch2.functions[0].modeMasterChannelId = ch1.id;
  ch2.functions[0].channelSets = [
    { name: 'Dup', dmxFrom: 0 },
    { name: 'Dup', dmxFrom: 0 },
  ];
  const chFrac = createSimpleChannel(4.5, 'ColorAdd_G', 'beam', 1, 0, 255, 0, 1);
  chFrac.functions[0].modeMasterChannelId = chNoFeat.id;
  p.dmxModes[0].channels = [ch1, ch2, chNoFeat, chFrac];

  const vRes = validateProject(p, 100);
  assert.equal(vRes.isValid, false);
  assert.ok(vRes.errors.some((e) => e.includes('整数範囲外')));
  assert.ok(vRes.errors.some((e) => e.includes('循環参照')));
  assert.ok(vRes.warnings.some((w) => w.includes('NoFeature')));
  assert.ok(vRes.warnings.some((w) => w.includes('DMX 開始値 0')));

  // 4. ChannelSet names deduplicated in XML output
  const pDedup = createDefaultProject('static_par');
  pDedup.dmxModes[0].channels = [
    {
      ...createSimpleChannel(1, 'Control1', 'beam', 1, 0, 255, 0, 1),
      functions: [
        {
          id: 'f1',
          name: 'Control1',
          attribute: 'Control1',
          dmxFrom: 0,
          dmxTo: 255,
          defaultVal: 0,
          physicalFrom: 0,
          physicalTo: 1,
          channelSets: [
            { name: 'Mode', dmxFrom: 0 },
            { name: 'Mode', dmxFrom: 128 },
          ],
        },
      ],
    },
  ];
  const { xml: dedupXml } = buildGdtfDescriptionXml(pDedup);
  assert.ok(dedupXml.includes('Name="Mode"'));
  assert.ok(dedupXml.includes('Name="Mode_2"'));

  // 5. parseHexRgb rejects malformed short hex strings instead of zero-padding
  assert.deepEqual(parseHexRgb('#12'), { r: 255, g: 255, b: 255 });
  assert.deepEqual(parseHexRgb('#f0a'), { r: 255, g: 0, b: 170 });
});

test('PhysicalDescriptions child elements follow GDTF 1.2 gdtf.xsd xs:sequence order', () => {
  const p = createDefaultProject('static_par');
  const { xml } = buildGdtfDescriptionXml(p);
  const doc = parseXmlDocument(xml);
  const ft = doc.children.find((c) => c.tag === 'FixtureType');
  const phys = ft?.children.find((c) => c.tag === 'PhysicalDescriptions');
  assert.ok(phys);
  assert.deepEqual(
    phys.children.map((c) => c.tag),
    ['ColorSpace', 'Filters', 'Emitters', 'DMXProfiles', 'CRIs', 'Properties'],
  );
});

test('moving_head default strobe channel uses 2-range Open + Strobe', () => {
  const mh = createDefaultProject('moving_head');
  const ch6 = mh.dmxModes[0].channels.find((c) => c.offset === 6);
  assert.ok(ch6);
  assert.equal(ch6.functions.length, 2);
  assert.equal(ch6.functions[0].attribute, 'Shutter1');
  assert.equal(ch6.functions[0].dmxFrom, 0);
  assert.equal(ch6.functions[0].physicalFrom, 1);
  assert.equal(ch6.functions[1].attribute, 'Shutter1Strobe');
  assert.equal(ch6.functions[1].dmxFrom, 10);
  assert.equal(ch6.functions[1].physicalFrom, 1);
});

test('spec-driven enhancements: OperatingTemperature, CRI, RealFade, OriginalAttribute, Master/Snap', () => {
  const p = createDefaultProject('moving_head');
  p.meta.operatingTempLow = -10;
  p.meta.operatingTempHigh = 45;
  p.beam.colorRenderingIndex = 92;
  const chPan = p.dmxModes[0].channels.find((c) => c.offset === 1);
  chPan.functions[0].realFade = 2.4;
  chPan.functions[0].originalAttribute = 'Pan Motion';
  const chGobo = p.dmxModes[0].channels.find((c) => c.offset === 8);
  chGobo.snap = true;
  chGobo.master = 'Group';

  const vOk = validateProject(p, 100);
  assert.equal(vOk.isValid, true);
  assert.equal(vOk.warnings.some((w) => w.includes('OperatingTemperature')), false);

  const { xml } = buildGdtfDescriptionXml(p);
  assert.ok(xml.includes('<OperatingTemperature Low="-10" High="45" />'));
  assert.ok(xml.includes('ColorRenderingIndex="92"'));
  assert.ok(xml.includes('RealFade="2.4"'));
  assert.ok(xml.includes('OriginalAttribute="Pan Motion"'));
  assert.ok(xml.includes('Snap="Yes"'));
  assert.ok(xml.includes('Master="Group"'));

  // 逆転した動作温度と範囲外 CRI は警告、負の RealFade はエラー、NaN CRI は 80 にフォールバック
  p.meta.operatingTempLow = 50;
  p.meta.operatingTempHigh = 40;
  p.beam.colorRenderingIndex = 120;
  chPan.functions[0].realFade = -1;
  const vBad = validateProject(p, 100);
  assert.equal(vBad.isValid, false);
  assert.ok(vBad.warnings.some((w) => w.includes('OperatingTemperature')));
  assert.ok(vBad.warnings.some((w) => w.includes('CRI')));
  assert.ok(vBad.errors.some((e) => e.includes('RealFade')));

  p.beam.colorRenderingIndex = 'abc';
  const { xml: nanCriXml } = buildGdtfDescriptionXml(p);
  assert.ok(nanCriXml.includes('ColorRenderingIndex="80"'));
});

test('GDTF 1.2 XSD structural contract holds for all templates, samples, and nested custom fixture', async () => {
  const require = createRequire(import.meta.url);
  const JSZip = require(path.join(repoDir, 'vendor/jszip/jszip.min.js'));
  const prevWindow = globalThis.window;
  globalThis.window = { ...(prevWindow || {}), JSZip };

  const fixtures = [
    createDefaultProject('static_par'),
    createDefaultProject('moving_head'),
    createDefaultProject('led_tape_single'),
    createDefaultProject('led_tape_pixel'),
    createDefaultProject('led_wash_bar'),
    createDefaultProject('custom'),
    createSamplePreset('sample_led_par_7ch'),
    createSamplePreset('sample_moving_spot_14ch'),
    createSamplePreset('sample_wash_bar_tilt_pixel'),
  ];

  // Add a rich nested custom fixture (Pan -> Tilt -> Spot Beam + Display)
  const richCustom = createDefaultProject('custom');
  const body = richCustom.customConfig.nodes[0];
  const pan = createCustomNode('axis', { id: 'ax_pan', name: 'PanAxis', parentId: body.id });
  const tilt = createCustomNode('axis', { id: 'ax_tilt', name: 'TiltAxis', parentId: pan.id });
  const beam = createCustomNode('beam', {
    id: 'bm_spot',
    name: 'SpotBeam',
    parentId: tilt.id,
    beam: { beamType: 'Spot', beamAngle: 5, fieldAngle: 10, colorRenderingIndex: 90 },
  });
  const disp = createCustomNode('display', { id: 'dsp_1', name: 'Panel', parentId: body.id });
  richCustom.customConfig.nodes = [body, pan, tilt, beam, disp];
  richCustom.dmxModes[0].channels = [
    { ...createSimpleChannel(1, 'Pan', 'yoke', 2, 32768, 32768, -270, 270), geometryId: pan.id },
    { ...createSimpleChannel(3, 'Tilt', 'head', 2, 32768, 32768, -135, 135), geometryId: tilt.id },
    { ...createSimpleChannel(5, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'), geometryId: beam.id },
    { ...createStrobeChannel(6, 'beam'), geometryId: beam.id },
  ];
  fixtures.push(richCustom);

  try {
    for (const p of fixtures) {
      const val = validateProject(p, 100);
      assert.equal(val.isValid, true, `${p.meta.name} failed validation: ${val.errors.join('; ')}`);

      const pkg = await buildGdtfPackage(p);
      const buf = await pkg.blob.arrayBuffer();
      const insp = await inspectGdtfPackage(buf, { JSZip, fileName: pkg.fileName });
      assert.equal(insp.checks.isValid, true, `${p.meta.name} failed inspect: ${insp.checks.errors.join('; ')}`);

      const doc = parseXmlDocument(insp.xmlText);
      assert.equal(doc.tag, 'GDTF');
      assert.equal(doc.attrs.DataVersion, '1.2');
      const ft = doc.children.find((c) => c.tag === 'FixtureType');
      assert.ok(ft, `${p.meta.name}: missing FixtureType`);

      // FixtureType child order (gdtf-spec.md Table 4)
      assert.deepEqual(
        ft.children.map((c) => c.tag),
        ['AttributeDefinitions', 'Wheels', 'PhysicalDescriptions', 'Models', 'Geometries', 'DMXModes', 'Revisions'],
        `${p.meta.name}: wrong FixtureType child order`,
      );

      // PhysicalDescriptions child order (gdtf.xsd xs:sequence)
      const phys = ft.children.find((c) => c.tag === 'PhysicalDescriptions');
      assert.deepEqual(
        phys.children.map((c) => c.tag),
        ['ColorSpace', 'Filters', 'Emitters', 'DMXProfiles', 'CRIs', 'Properties'],
        `${p.meta.name}: wrong PhysicalDescriptions child order`,
      );

      // Revision Date must match UTC yyyy-mm-ddThh:mm:ss (no trailing Z)
      const rev = ft.children.find((c) => c.tag === 'Revisions')?.children?.[0];
      assert.ok(rev && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(rev.attrs.Date));

      // Verify all InitialFunction references exist inside their DMXMode
      for (const mode of insp.parsed.dmxModes) {
        for (const ch of mode.channels) {
          if (!ch.initialFunction) continue;
          const [chPart, lcPart, fnPart] = ch.initialFunction.split('.');
          assert.equal(chPart, `${ch.geometry}_${ch.logicalChannels[0]?.attribute}`);
          const lc = ch.logicalChannels.find((l) => l.attribute === lcPart);
          assert.ok(lc, `${p.meta.name}: missing LogicalChannel ${lcPart}`);
          assert.ok(
            lc.functions.some((f) => f.name === fnPart),
            `${p.meta.name}: missing ChannelFunction ${fnPart}`,
          );
        }
      }
    }
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('validator catches duplicate mode, wheel, and slot names plus non-integer dmxFrom', () => {
  const p = createDefaultProject('moving_head');
  p.dmxModes.push({ id: 'mode_dup', name: 'Standard', channels: [createSimpleChannel(1, 'Dimmer', 'beam', 1, 0, 255, 0, 1)] });
  p.wheels.push({
    id: 'wheel_dup',
    name: 'ColorWheel',
    type: 'color',
    slots: [
      { id: 's1', isOpen: false, name: 'Red', colorHex: '#ff0000' },
      { id: 's2', isOpen: false, name: 'Red', colorHex: '#cc0000' },
    ],
  });
  p.dmxModes[0].channels[0].functions[0].dmxFrom = 1.5;

  const res = validateProject(p, 100);
  assert.equal(res.isValid, false);
  assert.ok(res.warnings.some((w) => w.includes('DMX モード名') && w.includes('重複')));
  assert.ok(res.warnings.some((w) => w.includes('ホイール名') && w.includes('重複')));
  assert.ok(res.warnings.some((w) => w.includes('スロット名') && w.includes('重複')));
  assert.ok(res.errors.some((e) => e.includes('整数範囲外')));
});

test('importer flags out-of-order PhysicalDescriptions, invalid Revision Date, and incomplete Emitter', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<GDTF DataVersion="1.2">
  <FixtureType Name="BadOrder" Manufacturer="Test" FixtureTypeID="00000000-0000-4000-8000-000000000001">
    <AttributeDefinitions><ActivationGroups /><FeatureGroups /><Attributes /></AttributeDefinitions>
    <PhysicalDescriptions>
      <Emitters><Emitter Name="NoColorOrWl" /></Emitters>
      <Filters />
      <ColorSpace Mode="sRGB" Name="Default" />
    </PhysicalDescriptions>
    <Geometries><Geometry Name="Body" /></Geometries>
    <DMXModes><DMXMode Name="M1" Geometry="Body"><DMXChannels /></DMXMode></DMXModes>
    <Revisions><Revision Text="bad" Date="2026-12-31T00:00:00Z" /></Revisions>
  </FixtureType>
</GDTF>`;
  const parsed = parseGdtfDescriptionXml(xml);
  const res = runImportedGdtfChecks(parsed);
  assert.ok(res.warnings.some((w) => w.includes('PhysicalDescriptions')));
  assert.ok(res.warnings.some((w) => w.includes('Revision Date')));
  assert.ok(res.warnings.some((w) => w.includes('Emitter "NoColorOrWl"')));
});

test('importer flags duplicate Model, Wheel, Emitter, DMXMode, and ChannelFunction names (gdtf.xsd xs:unique)', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<GDTF DataVersion="1.2">
  <FixtureType Name="DupUnique" Manufacturer="Test" FixtureTypeID="00000000-0000-4000-8000-000000000002">
    <AttributeDefinitions>
      <ActivationGroups />
      <FeatureGroups><FeatureGroup Name="Dimmer" Pretty="Dimmer"><Feature Name="Dimmer" /></FeatureGroup></FeatureGroups>
      <Attributes><Attribute Name="Dimmer" Pretty="Dimmer" Feature="Dimmer.Dimmer" /></Attributes>
    </AttributeDefinitions>
    <Wheels>
      <Wheel Name="W1" />
      <Wheel Name="W1" />
    </Wheels>
    <PhysicalDescriptions>
      <ColorSpace Mode="sRGB" Name="Default" />
      <Filters />
      <Emitters>
        <Emitter Name="Red" Color="0.64,0.33,21.26" />
        <Emitter Name="Red" Color="0.64,0.33,21.26" />
      </Emitters>
    </PhysicalDescriptions>
    <Models>
      <Model Name="Body" Length="0.2" Width="0.2" Height="0.2" PrimitiveType="Cube" />
      <Model Name="Body" Length="0.2" Width="0.2" Height="0.2" PrimitiveType="Cube" />
    </Models>
    <Geometries><Geometry Name="Body" Model="Body" /></Geometries>
    <DMXModes>
      <DMXMode Name="M1" Geometry="Body">
        <DMXChannels>
          <DMXChannel Offset="1" Geometry="Body">
            <LogicalChannel Attribute="Dimmer">
              <ChannelFunction Name="DupFn" Attribute="Dimmer" DMXFrom="0/1" Default="0/1" />
              <ChannelFunction Name="DupFn" Attribute="Dimmer" DMXFrom="128/1" Default="128/1" />
            </LogicalChannel>
          </DMXChannel>
        </DMXChannels>
      </DMXMode>
      <DMXMode Name="M1" Geometry="Body"><DMXChannels /></DMXMode>
    </DMXModes>
  </FixtureType>
</GDTF>`;
  const parsed = parseGdtfDescriptionXml(xml);
  const res = runImportedGdtfChecks(parsed);
  assert.equal(res.isValid, false);
  assert.ok(res.errors.some((e) => e.includes('Model 名が重複')));
  assert.ok(res.errors.some((e) => e.includes('Wheel 名が重複')));
  assert.ok(res.errors.some((e) => e.includes('Emitter 名が重複')));
  assert.ok(res.errors.some((e) => e.includes('DMXMode 名が重複')));
  assert.ok(res.errors.some((e) => e.includes('ChannelFunction 名が重複')));
});

test('DMXMode Description, RealAcceleration, Relations (Multiply/Override), and dangling relation cleanup', () => {
  const p = createDefaultProject('static_par');
  const mode = p.dmxModes[0];
  mode.description = 'Standard 4ch RGBD';
  const chDim = mode.channels.find((c) => c.offset === 1);
  const chRed = mode.channels.find((c) => c.offset === 2);
  chDim.functions[0].realAcceleration = 0.35;
  mode.relations = [
    { id: 'r1', name: 'DimRed', masterChannelId: chDim.id, followerChannelId: chRed.id, type: 'Multiply' },
  ];

  const vOk = validateProject(p, 100);
  assert.equal(vOk.isValid, true);

  const { xml } = buildGdtfDescriptionXml(p);
  assert.ok(xml.includes('Description="Standard 4ch RGBD"'));
  assert.ok(xml.includes('RealAcceleration="0.35"'));
  assert.ok(xml.includes('<Relation Name="DimRed" Master="Beam_Dimmer" Follower="Beam_ColorAdd_R.ColorAdd_R.ColorAdd_R" Type="Multiply" />'));

  // 自己参照 Relation と負の RealAcceleration はエラー
  chDim.functions[0].realAcceleration = -0.2;
  mode.relations.push({ id: 'r2', name: 'SelfRel', masterChannelId: chDim.id, followerChannelId: chDim.id, type: 'Override' });
  const vBad = validateProject(p, 100);
  assert.equal(vBad.isValid, false);
  assert.ok(vBad.errors.some((e) => e.includes('RealAcceleration')));
  assert.ok(vBad.errors.some((e) => e.includes('SelfRel')));

  // チャンネル削除で参照 Relation も自動削除されること
  removeChannelFromMode(mode, chDim.id);
  assert.equal(mode.relations.length, 0);
});

test('importer validates Relation Master/Follower references and Type', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<GDTF DataVersion="1.2">
  <FixtureType Name="BadRel" Manufacturer="Test" FixtureTypeID="00000000-0000-4000-8000-000000000003">
    <AttributeDefinitions>
      <ActivationGroups />
      <FeatureGroups><FeatureGroup Name="Dimmer" Pretty="Dimmer"><Feature Name="Dimmer" /></FeatureGroup></FeatureGroups>
      <Attributes><Attribute Name="Dimmer" Pretty="Dimmer" Feature="Dimmer.Dimmer" /></Attributes>
    </AttributeDefinitions>
    <Geometries><Geometry Name="Body" /></Geometries>
    <DMXModes>
      <DMXMode Name="M1" Geometry="Body">
        <DMXChannels>
          <DMXChannel Offset="1" Geometry="Body">
            <LogicalChannel Attribute="Dimmer">
              <ChannelFunction Name="Dimmer" Attribute="Dimmer" DMXFrom="0/1" Default="0/1" />
            </LogicalChannel>
          </DMXChannel>
        </DMXChannels>
        <Relations>
          <Relation Name="R1" Master="MissingCh" Follower="MissingCh.Dimmer.Fn" Type="Add" />
        </Relations>
      </DMXMode>
    </DMXModes>
  </FixtureType>
</GDTF>`;
  const parsed = parseGdtfDescriptionXml(xml);
  const res = runImportedGdtfChecks(parsed);
  assert.equal(res.isValid, false);
  assert.ok(res.errors.some((e) => e.includes('Type "Add"')));
  assert.ok(res.warnings.some((w) => w.includes('Master "MissingCh"')));
  assert.ok(res.warnings.some((w) => w.includes('Follower "MissingCh.Dimmer.Fn"')));
});

test('cloneDmxMode remaps ModeMaster/Relations IDs, moveWheelSlot updates WheelSlotIndex, and importer checks ChannelSets', () => {
  // 1. cloneDmxMode
  const p = createDefaultProject('moving_head');
  const srcMode = p.dmxModes[0];
  srcMode.description = 'Orig mode';
  const chDim = srcMode.channels.find((c) => c.offset === 5);
  const chColor = srcMode.channels.find((c) => c.offset === 7);
  chColor.functions[0].modeMasterChannelId = chDim.id;
  srcMode.relations = [
    { id: 'r1', name: 'DimCol', masterChannelId: chDim.id, followerChannelId: chColor.id, type: 'Multiply' },
  ];
  const copy = cloneDmxMode(srcMode, 'Standard_Copy');
  assert.notEqual(copy.id, srcMode.id);
  assert.equal(copy.description, 'Orig mode');
  const copyDim = copy.channels.find((c) => c.offset === 5);
  const copyColor = copy.channels.find((c) => c.offset === 7);
  assert.notEqual(copyDim.id, chDim.id);
  assert.equal(copyColor.functions[0].modeMasterChannelId, copyDim.id);
  assert.equal(copy.relations[0].masterChannelId, copyDim.id);
  assert.equal(copy.relations[0].followerChannelId, copyColor.id);
  copyDim.offset = 99;
  assert.equal(chDim.offset, 5);

  // 2. moveWheelSlot updates WheelSlotIndex references across modes
  assert.equal(moveWheelSlot(p, 0, 0, 'up'), false);
  chColor.functions[0].channelSets = [
    { name: 'Red', dmxFrom: 0, wheelSlotIndex: 2 },
    { name: 'Blue', dmxFrom: 128, wheelSlotIndex: 3 },
  ];
  assert.equal(moveWheelSlot(p, 0, 1, 'down'), true);
  assert.equal(p.wheels[0].slots[1].name, 'Blue');
  assert.equal(p.wheels[0].slots[2].name, 'Red');
  assert.equal(chColor.functions[0].channelSets[0].wheelSlotIndex, 3);
  assert.equal(chColor.functions[0].channelSets[1].wheelSlotIndex, 2);

  // 3. importer catches WheelSlotIndex out-of-range and duplicate ChannelSet DMXFrom
  const badCsXml = `<?xml version="1.0" encoding="UTF-8"?>
<GDTF DataVersion="1.2">
  <FixtureType Name="BadCs" Manufacturer="Test" FixtureTypeID="00000000-0000-4000-8000-000000000004">
    <AttributeDefinitions>
      <ActivationGroups />
      <FeatureGroups><FeatureGroup Name="Color" Pretty="Color"><Feature Name="Color" /></FeatureGroup></FeatureGroups>
      <Attributes><Attribute Name="Color1" Pretty="Color1" Feature="Color.Color" /></Attributes>
    </AttributeDefinitions>
    <Wheels><Wheel Name="CW"><Slot Name="Open" /><Slot Name="Red" /></Wheel></Wheels>
    <Geometries><Geometry Name="Body" /></Geometries>
    <DMXModes>
      <DMXMode Name="M1" Geometry="Body">
        <DMXChannels>
          <DMXChannel Offset="1" Geometry="Body">
            <LogicalChannel Attribute="Color1">
              <ChannelFunction Name="Color1" Attribute="Color1" DMXFrom="0/1" Default="0/1" Wheel="CW">
                <ChannelSet Name="A" DMXFrom="0/1" WheelSlotIndex="1" />
                <ChannelSet Name="B" DMXFrom="0/1" WheelSlotIndex="5" />
              </ChannelFunction>
            </LogicalChannel>
          </DMXChannel>
        </DMXChannels>
      </DMXMode>
    </DMXModes>
  </FixtureType>
</GDTF>`;
  const parsed = parseGdtfDescriptionXml(badCsXml);
  const res = runImportedGdtfChecks(parsed);
  assert.equal(res.isValid, false);
  assert.ok(res.errors.some((e) => e.includes('WheelSlotIndex (5)')));
  assert.ok(res.warnings.some((w) => w.includes('DMXFrom (0/1)')));
});

test('validator catches duplicate pixelChannels attributes and warns on unbundled Display.Texture', () => {
  const pxProj = createDefaultProject('led_tape_pixel');
  pxProj.pixelConfig.pixelChannels = [
    { attribute: 'ColorAdd_R', defaultVal: 255, highlightVal: 255 },
    { attribute: 'ColorAdd_R', defaultVal: 255, highlightVal: 255 },
  ];
  const vPx = validateProject(pxProj, 100);
  assert.equal(vPx.isValid, false);
  assert.ok(vPx.errors.some((e) => e.includes('ColorAdd_R') && e.includes('重複')));

  const customProj = createDefaultProject('custom');
  const body = customProj.customConfig.nodes[0];
  const disp = createCustomNode('display', {
    id: 'n_disp_tex',
    name: 'Panel1',
    parentId: body.id,
    display: { textureName: 'panel_tex.png' },
  });
  customProj.customConfig.nodes.push(disp);
  const vCustom = validateProject(customProj, 100);
  assert.ok(vCustom.warnings.some((w) => w.includes('panel_tex.png') && w.includes('自動同梱されません')));
});

test('Full .gdtf export -> import round-trip has zero errors for sample_led_par_7ch and nested custom fixture', async () => {
  const require = createRequire(import.meta.url);
  const JSZip = require('../vendor/jszip/jszip.min.js');
  const prevWindow = globalThis.window;
  globalThis.window = { JSZip };
  try {
    // 1. sample_led_par_7ch
    const par = createSamplePreset('sample_led_par_7ch');
    const parPkg = await buildGdtfPackage(par);
    const parInspect = await inspectGdtfPackage(await parPkg.blob.arrayBuffer(), {
      JSZip,
      fileName: parPkg.fileName,
    });
    assert.equal(parInspect.checks.isValid, true, `par errors: ${parInspect.checks.errors.join('; ')}`);
    assert.equal(parInspect.parsed.dmxModes[0].channels.length, 7);

    // 2. nested custom fixture (Base -> PanAxis -> TiltAxis -> Beam + ModeMaster 16bit)
    const custom = createDefaultProject('custom');
    custom.meta.manufacturer = 'RoundTripLab';
    custom.meta.name = 'CustomRig';
    const root = custom.customConfig.nodes[0];
    const panAx = createCustomNode('axis', { id: 'ax_pan', name: 'PanAxis', parentId: root.id });
    const tiltAx = createCustomNode('axis', { id: 'ax_tilt', name: 'TiltAxis', parentId: panAx.id });
    const beam = createCustomNode('beam', { id: 'bm_main', name: 'MainBeam', parentId: tiltAx.id });
    custom.customConfig.nodes.push(panAx, tiltAx, beam);
    const chPan = { ...createSimpleChannel(1, 'Pan', 'yoke', 2, 32768, 32768, -270, 270), geometryId: panAx.id };
    const chTilt = { ...createSimpleChannel(3, 'Tilt', 'head', 2, 32768, 32768, -135, 135), geometryId: tiltAx.id };
    const chDim = { ...createSimpleChannel(5, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'), geometryId: beam.id };
    chDim.functions[0].modeMasterChannelId = chPan.id;
    chDim.functions[0].modeFrom = 10000;
    chDim.functions[0].modeTo = 50000;
    custom.dmxModes[0].channels = [chPan, chTilt, chDim];

    const customPkg = await buildGdtfPackage(custom);
    const customInspect = await inspectGdtfPackage(await customPkg.blob.arrayBuffer(), {
      JSZip,
      fileName: customPkg.fileName,
    });
    assert.equal(customInspect.checks.isValid, true, `custom errors: ${customInspect.checks.errors.join('; ')}`);
    const importedDimFn = customInspect.parsed.dmxModes[0].channels.find((c) => c.offsets[0] === 5).functions[0];
    assert.equal(importedDimFn.modeFrom, 10000);
    assert.equal(importedDimFn.modeTo, 50000);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('property invariants: sanitizeGdtfName is idempotent/valid and 8<->16bit DMX conversion is monotonic', () => {
  const samples = [
    '',
    '   ',
    '!!!$$$???',
    'Red.Blue!v1',
    '日本語テスト!@#$%^&*().png',
    'A_B__C___',
    'Mode/1 (Pro) [2026]',
    '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-',
  ];
  for (const s of samples) {
    const once = sanitizeGdtfName(s, 'Fallback');
    const twice = sanitizeGdtfName(once, 'Fallback');
    assert.equal(twice, once, `sanitizeGdtfName must be idempotent for ${JSON.stringify(s)}`);
    assert.equal(hasInvalidGdtfNameChars(once), false, `sanitized output must satisfy Annex C: ${JSON.stringify(once)}`);
  }

  assert.equal(convertDmx8To16(0), 0);
  assert.equal(convertDmx8To16(128), 32768);
  assert.equal(convertDmx8To16(255), 65535);
  assert.equal(convertDmx16To8(0), 0);
  assert.equal(convertDmx16To8(32768), 128);
  assert.equal(convertDmx16To8(65535), 255);

  let prev16 = -1;
  for (let v = 0; v <= 255; v += 1) {
    const v16 = convertDmx8To16(v);
    assert.ok(v16 >= prev16 && v16 >= 0 && v16 <= 65535, `non-monotonic at ${v}: ${v16}`);
    prev16 = v16;
  }
});

test('escapeXml strips XML 1.0 forbidden control characters from pasted fixture text', () => {
  const dirty = 'A\x00B\x07C\x0BD\x0CE\x1FF\tG\nH';
  const proj = createDefaultProject('static_par');
  proj.meta.description = dirty;
  proj.meta.longName = dirty;
  const { xml } = buildGdtfDescriptionXml(proj);
  assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(xml), false, 'XML must not contain forbidden XML 1.0 control chars');
  assert.ok(xml.includes('Description="ABCDEF\tG\nH"'));
});

test('xmlBuilder clamps invalid/negative Weight and Beam optical properties safely', () => {
  const proj = createDefaultProject('static_par');
  proj.meta.weightKg = -10;
  Object.assign(proj.beam, {
    powerConsumption: -5,
    luminousFlux: -100,
    colorTemperature: 0,
    beamAngle: -5,
    fieldAngle: -20,
    beamRadius: NaN,
    beamType: 'Rectangle',
    throwRatio: 'bad',
    rectangleRatio: -1,
  });
  const { xml } = buildGdtfDescriptionXml(proj);
  assert.ok(xml.includes('<Weight Value="0" />'));
  assert.ok(xml.includes('PowerConsumption="0"'));
  assert.ok(xml.includes('LuminousFlux="0"'));
  assert.ok(xml.includes('ColorTemperature="6000"'));
  assert.ok(xml.includes('BeamAngle="0"'));
  assert.ok(xml.includes('FieldAngle="0"'));
  assert.ok(xml.includes('ThrowRatio="1.5"'));
  assert.ok(xml.includes('RectangleRatio="1.7778"'));
});

test('importer flags circular GeometryReference cycles as an error', () => {
  const cycXml = `<?xml version="1.0" encoding="UTF-8"?>
<GDTF DataVersion="1.2">
  <FixtureType Name="Cyc" Manufacturer="T" FixtureTypeID="00000000-0000-4000-8000-000000000001">
    <Geometries>
      <Geometry Name="A"><GeometryReference Name="R1" Geometry="B" /></Geometry>
      <Geometry Name="B"><GeometryReference Name="R2" Geometry="A" /></Geometry>
    </Geometries>
    <DMXModes>
      <DMXMode Name="M1" Geometry="A">
        <DMXChannels>
          <DMXChannel DMXBreak="Overwrite" Offset="1" Geometry="A">
            <LogicalChannel Attribute="Dimmer"><ChannelFunction Attribute="Dimmer" DMXFrom="0/1" Default="0/1" /></LogicalChannel>
          </DMXChannel>
        </DMXChannels>
      </DMXMode>
    </DMXModes>
  </FixtureType>
</GDTF>`;
  const parsed = parseGdtfDescriptionXml(cycXml);
  const res = runImportedGdtfChecks(parsed);
  assert.equal(res.isValid, false);
  assert.ok(res.errors.some((e) => e.includes('循環参照')));
});

test('xmlBuilder clamps zero, negative, or NaN Model dimension overrides to >= 0.001m', () => {
  const proj = createDefaultProject('static_par');
  const { xml } = buildGdtfDescriptionXml(proj, {
    modelSizeOverrides: new Map([['body', { x: 0, y: -0.5, z: NaN }]]),
  });
  assert.match(xml, /<Model[^>]*Length="0\.001" Width="0\.001" Height="0\.1"/);
});
