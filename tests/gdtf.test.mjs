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

const { setAttributeDictionary } = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/attributeResolver.js')).href);
const { createDefaultProject, createSamplePreset, parseProjectJson } = await import(
  pathToFileURL(path.join(repoDir, 'js/state/projectState.js')).href
);
const { buildGdtfDescriptionXml } = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/xmlBuilder.js')).href);
const { validateProject } = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/validator.js')).href);
const {
  hasInvalidGdtfNameChars,
  sanitizeArchiveFileNamePart,
  sanitizeGdtfName,
  sanitizeImageDataUrl,
} = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/sanitize.js')).href);
const { buildPartObject3D, computeFixtureLayout, exportObject3DToGlb, normalizeCustomMesh, resolveEffectiveGeometryRole } =
  await import(pathToFileURL(path.join(repoDir, 'js/gdtf/modelBuilder.js')).href);
const { getStandardEmitterForAttribute, hexToCieXyY, parseHexRgb } = await import(
  pathToFileURL(path.join(repoDir, 'js/gdtf/color.js')).href
);
const { buildGdtfPackage } = await import(pathToFileURL(path.join(repoDir, 'js/gdtf/exporter.js')).href);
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

test('Multiple NoFeature channels use logical child geometries with standard NoFeature attribute', () => {
  const p = createSamplePreset('sample_led_par_7ch');
  p.dmxModes[0].channels[5].geometryRole = 'root';
  p.dmxModes[0].channels[5].functions[0].attribute = 'NoFeature';
  p.dmxModes[0].channels[5].functions[0].name = 'NoFeature';
  p.dmxModes[0].channels[6].geometryRole = 'root';
  p.dmxModes[0].channels[6].functions[0].attribute = 'NoFeature';
  p.dmxModes[0].channels[6].functions[0].name = 'NoFeature';

  const v = validateProject(p, 100);
  assert.equal(v.isValid, true);

  const { xml } = buildGdtfDescriptionXml(p);
  assert.ok(xml.includes('<Geometry Name="Unused_CH7"'));
  assert.ok(!xml.includes('NoFeature2'));
  assert.ok(xml.includes('InitialFunction="Unused_CH7_NoFeature.NoFeature.NoFeature"'));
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
  assert.ok(baseBlock.includes('<Geometry Name="Unused_CH3"'), 'Base should contain Unused_CH3');
  assert.ok(base4Block.includes('<Geometry Name="Unused_CH3_2"'), 'Base_4ch should contain its own Unused_CH3_2');
  assert.ok(!base4Block.includes('Name="Unused_CH3"'), 'Base_4ch must not duplicate Unused_CH3 name');

  const m2Block = xml.match(/<DMXMode Name="M2" Geometry="Base_4ch">[\s\S]*?<\/DMXMode>/)?.[0] || '';
  assert.ok(m2Block.includes('Geometry="Unused_CH3_2"'), 'M2 must reference Unused_CH3_2 inside Base_4ch tree');
  assert.ok(!m2Block.includes('Geometry="Unused_CH3"'), 'M2 must not reference Unused_CH3 outside Base_4ch tree');
});

test('All 5 default templates and 3 sample presets validate cleanly and build XML', () => {
  for (const tplId of ['static_par', 'moving_head', 'led_tape_single', 'led_tape_pixel', 'led_wash_bar']) {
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
