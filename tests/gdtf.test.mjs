import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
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
const { buildPartObject3D, computeFixtureLayout, exportObject3DToGlb } = await import(
  pathToFileURL(path.join(repoDir, 'js/gdtf/modelBuilder.js')).href
);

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
