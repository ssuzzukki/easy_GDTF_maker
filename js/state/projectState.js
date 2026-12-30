/**
 * projectState.js
 * アプリ全体の状態（FixtureProject）の生成・更新・JSON保存/読込・localStorage下書き管理
 */

import { FIXTURE_TEMPLATES } from './presets.js';
import { convertDmx8To16, generateUuid, sanitizeGdtfName, sanitizeImageDataUrl } from '../gdtf/sanitize.js';

const DRAFT_STORAGE_KEY = 'easy_gdtf_maker_draft_v1';
const CURRENT_PROJECT_VERSION = 2;

/**
 * テンプレートIDから初期プロジェクト状態を生成する
 */
export function createDefaultProject(templateId = 'static_par') {
  const tpl = FIXTURE_TEMPLATES.find((t) => t.id === templateId) || FIXTURE_TEMPLATES[0];

  const baseProject = {
    version: CURRENT_PROJECT_VERSION,
    templateId: tpl.id,
    meta: {
      manufacturer: 'SampleMaker',
      name:
        tpl.id === 'moving_head'
          ? 'MyMovingSpot'
          : tpl.id === 'led_tape_single'
            ? 'MyLedTape'
            : tpl.id === 'led_tape_pixel'
              ? 'MyPixelTape'
              : tpl.id === 'led_wash_bar'
                ? 'MyWashBar'
                : tpl.id === 'custom'
                  ? 'MyCustomFixture'
                  : 'MyLedPar',
      longName: '',
      shortName: '',
      description: '',
      weightKg:
        tpl.id === 'moving_head'
          ? 7.0
          : tpl.id === 'led_wash_bar'
            ? 4.5
            : tpl.id === 'custom'
              ? 2.0
              : tpl.id === 'static_par'
                ? 0.4
                : 0.3,
      operatingTempLow: 0,
      operatingTempHigh: 40,
      fixtureTypeId: generateUuid(),
    },
    dimensionsMm: { ...tpl.defaultDimensionsMm },
    models: createDefaultModelsConfig(tpl.id),
    beam: { ...tpl.defaultBeam },
    washConfig: {
      hasTilt: true,
      pixelMode: false,
      lensCount: 8,
    },
    customConfig: createDefaultCustomConfig(),
    pixelConfig:
      tpl.id === 'led_wash_bar'
        ? {
            pixelCount: 8,
            outputMode: 'reference', // 'reference' | 'direct_beams'
            presetId: 'rgbw',
            pixelChannels: [
              { attribute: 'ColorAdd_R', label: 'Red', defaultVal: 255, highlightVal: 255 },
              { attribute: 'ColorAdd_G', label: 'Green', defaultVal: 255, highlightVal: 255 },
              { attribute: 'ColorAdd_B', label: 'Blue', defaultVal: 255, highlightVal: 255 },
              { attribute: 'ColorAdd_W', label: 'White', defaultVal: 0, highlightVal: 255 },
            ],
          }
        : {
            pixelCount: 10,
            outputMode: 'reference', // 'reference' | 'direct_beams'
            presetId: 'rgb',
            pixelChannels: [
              { attribute: 'ColorAdd_R', label: 'Red', defaultVal: 255, highlightVal: 255 },
              { attribute: 'ColorAdd_G', label: 'Green', defaultVal: 255, highlightVal: 255 },
              { attribute: 'ColorAdd_B', label: 'Blue', defaultVal: 255, highlightVal: 255 },
            ],
          },
    wheels: createDefaultWheels(tpl.id),
    dmxModes: createDefaultDmxModes(tpl.id),
    previewTest: {
      panDeg: 0,
      tiltDeg: 0,
      beamColor: '#ffffff',
    },
    thumbnailDataUrl: '',
  };

  return baseProject;
}

/**
 * テンプレートごとの 3D モデル設定初期値
 */
function createDefaultModelsConfig(templateId) {
  if (templateId === 'moving_head') {
    return {
      parts: {
        base: createPartModelConfig('moving_base'),
        yoke: createPartModelConfig('moving_yoke'),
        head: createPartModelConfig('moving_head'),
      },
    };
  }
  if (templateId === 'led_wash_bar') {
    return {
      parts: {
        base: createPartModelConfig('wash_bar_base'),
        head: createPartModelConfig('wash_bar_head'),
        body: createPartModelConfig('wash_bar_body'),
      },
    };
  }
  const shape = templateId.startsWith('led_tape') ? 'led_tape' : 'static_par';
  return {
    parts: {
      body: createPartModelConfig(shape),
    },
  };
}

export function createCustomNode(type = 'geometry', overrides = {}) {
  const validType = type === 'axis' || type === 'beam' || type === 'display' ? type : 'geometry';
  const defaultName =
    validType === 'axis'
      ? 'Axis1'
      : validType === 'beam'
        ? 'Beam1'
        : validType === 'display'
          ? 'Display1'
          : 'Part1';
  const defaultSize =
    validType === 'display'
      ? { x: 400, y: 40, z: 250 }
      : validType === 'axis'
        ? { x: 160, y: 140, z: 140 }
        : { x: 250, y: 200, z: 200 };
  const basePart = {
    ...createPartModelConfig(validType === 'display' ? 'panel' : 'box'),
    hasModel: validType !== 'beam',
    sizeMm: defaultSize,
  };
  const srcPart = overrides.part || {};
  return {
    id: overrides.id || `node_${Math.random().toString(36).slice(2, 9)}`,
    name: overrides.name ?? defaultName,
    type: validType,
    parentId: overrides.parentId !== undefined ? overrides.parentId : 'node_body',
    positionMm: {
      x: overrides.positionMm?.x ?? 0,
      y: overrides.positionMm?.y ?? 0,
      z: overrides.positionMm?.z ?? (validType === 'beam' ? -200 : 0),
    },
    rotationDeg: {
      x: overrides.rotationDeg?.x ?? 0,
      y: overrides.rotationDeg?.y ?? 0,
      z: overrides.rotationDeg?.z ?? 0,
    },
    part: {
      ...basePart,
      ...srcPart,
      sizeMm: { ...basePart.sizeMm, ...(srcPart.sizeMm || {}) },
      offsetMm: { ...basePart.offsetMm, ...(srcPart.offsetMm || {}) },
      rotationDeg: { ...basePart.rotationDeg, ...(srcPart.rotationDeg || {}) },
      customSizeMm: srcPart.customSizeMm ? { ...srcPart.customSizeMm } : null,
    },
    beam: {
      lampType: 'LED',
      beamType: 'Wash',
      beamAngle: 20,
      fieldAngle: 30,
      beamRadius: 30,
      throwRatio: 1.5,
      rectangleRatio: 1.7778,
      powerConsumption: 100,
      luminousFlux: 3000,
      colorTemperature: 6000,
      colorRenderingIndex: 80,
      ...(overrides.beam || {}),
    },
    display: {
      textureName: '',
      ...(overrides.display || {}),
    },
  };
}

function createDefaultCustomConfig() {
  return {
    nodes: [
      createCustomNode('geometry', {
        id: 'node_body',
        name: 'Body',
        parentId: null,
        positionMm: { x: 0, y: 0, z: 0 },
        part: {
          hasModel: true,
          templateShape: 'box',
          sizeMm: { x: 250, y: 200, z: 200 },
        },
      }),
      createCustomNode('beam', {
        id: 'node_beam',
        name: 'Beam',
        parentId: 'node_body',
        positionMm: { x: 0, y: 0, z: -200 },
        part: {
          hasModel: false,
          templateShape: 'box',
          sizeMm: { x: 60, y: 60, z: 20 },
        },
      }),
    ],
  };
}

function createPartModelConfig(templateShape) {
  return {
    source: 'template', // 'template' | 'custom'
    templateShape, // 'static_par' | 'box' | 'cylinder' | 'moving_base' | 'moving_yoke' | 'moving_head' | 'led_tape'
    customGlbBase64: '',
    customFileName: '',
    originSnap: 'top', // GDTF 吊り下げ基準（'top' = 取付面に合わせる, 'center', 'bottom', 'none'）
    offsetMm: { x: 0, y: 0, z: 0 },
    rotationDeg: { x: 0, y: 0, z: 0 },
    customSizeMm: null, // custom 時の目標サイズ（未設定時は実寸）
    vertexCount: 0,
  };
}

function createDefaultWheels(templateId) {
  if (templateId === 'moving_head') {
    return [
      {
        id: 'wheel_color_1',
        name: 'ColorWheel',
        type: 'color', // 'color' | 'gobo'
        slots: [
          { id: 'cs_open', isOpen: true, name: 'Open', colorHex: '#ffffff' },
          { id: 'cs_1', isOpen: false, name: 'Red', colorHex: '#ff2222' },
          { id: 'cs_2', isOpen: false, name: 'Blue', colorHex: '#2266ff' },
          { id: 'cs_3', isOpen: false, name: 'Green', colorHex: '#22cc44' },
        ],
      },
      {
        id: 'wheel_gobo_1',
        name: 'GoboWheel',
        type: 'gobo',
        slots: [
          { id: 'gs_open', isOpen: true, name: 'Open', imageDataUrl: '', isCustomImage: false },
          { id: 'gs_1', isOpen: false, name: 'Gobo 1', imageDataUrl: '', isCustomImage: false },
          { id: 'gs_2', isOpen: false, name: 'Gobo 2', imageDataUrl: '', isCustomImage: false },
          { id: 'gs_3', isOpen: false, name: 'Gobo 3', imageDataUrl: '', isCustomImage: false },
        ],
      },
    ];
  }
  return [];
}

function createDefaultDmxModes(templateId) {
  if (templateId === 'moving_head') {
    return [
      {
        id: 'mode_1',
        name: 'Standard',
        channels: [
          createSimpleChannel(1, 'Pan', 'yoke', 2, 32768, 32768, -270, 270),
          createSimpleChannel(3, 'Tilt', 'head', 2, 32768, 32768, -135, 135),
          createSimpleChannel(5, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'),
          createStrobeChannel(6, 'beam'),
          createWheelChannel(7, 'Color1', 'beam', 'wheel_color_1'),
          createWheelChannel(8, 'Gobo1', 'beam', 'wheel_gobo_1'),
        ],
      },
    ];
  }

  if (templateId === 'led_tape_pixel') {
    return [
      {
        id: 'mode_1',
        name: 'PixelMode',
        // ピクセル制御モードでは channels は「共通チャンネル（Body）」を表す
        channels: [createSimpleChannel(1, 'Dimmer', 'root', 1, 0, 255, 0, 1, 'Grand')],
      },
    ];
  }

  if (templateId === 'led_wash_bar') {
    return [
      {
        id: 'mode_1',
        name: 'WashStandard',
        channels: buildDefaultWashBarChannels(true, false),
      },
    ];
  }

  if (templateId === 'custom') {
    return [
      {
        id: 'mode_1',
        name: 'Standard',
        channels: [
          {
            ...createSimpleChannel(1, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'),
            geometryId: 'node_beam',
          },
        ],
      },
    ];
  }

  // static_par & led_tape_single
  return [
    {
      id: 'mode_1',
      name: 'Standard',
      channels: [
        createSimpleChannel(1, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'),
        createSimpleChannel(2, 'ColorAdd_R', 'beam', 1, 255, 255, 0, 1),
        createSimpleChannel(3, 'ColorAdd_G', 'beam', 1, 255, 255, 0, 1),
        createSimpleChannel(4, 'ColorAdd_B', 'beam', 1, 255, 255, 0, 1),
      ],
    },
  ];
}

export function buildDefaultWashBarChannels(hasTilt = true, pixelMode = false) {
  const channels = [];
  let offset = 1;

  if (hasTilt) {
    channels.push(createSimpleChannel(offset, 'Tilt', 'head', 2, 32768, 32768, -110, 110));
    offset += 2;
  }

  if (pixelMode) {
    channels.push(createSimpleChannel(offset, 'Dimmer', 'root', 1, 0, 255, 0, 1, 'Grand'));
    offset += 1;
    channels.push(createStrobeChannel(offset, 'root'));
    offset += 1;
    channels.push(createSimpleChannel(offset, 'Zoom', 'root', 1, 128, 128, 8, 45));
    return channels;
  }

  channels.push(createSimpleChannel(offset, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'));
  offset += 1;
  channels.push(createStrobeChannel(offset, 'beam'));
  offset += 1;
  channels.push(createSimpleChannel(offset, 'ColorAdd_R', 'beam', 1, 255, 255, 0, 1));
  offset += 1;
  channels.push(createSimpleChannel(offset, 'ColorAdd_G', 'beam', 1, 255, 255, 0, 1));
  offset += 1;
  channels.push(createSimpleChannel(offset, 'ColorAdd_B', 'beam', 1, 255, 255, 0, 1));
  offset += 1;
  channels.push(createSimpleChannel(offset, 'ColorAdd_W', 'beam', 1, 0, 255, 0, 1));
  offset += 1;
  channels.push(createSimpleChannel(offset, 'Zoom', 'beam', 1, 128, 128, 8, 45));
  return channels;
}

/**
 * 連続回転（PosRotate / WheelSpin 等）向けの CW / Stop / CCW 3区間 ChannelSet を生成する
 */
export function buildSpinDirectionChannelSets(startDmx = 0, endDmx = 255, maxSpeed = 180) {
  const s = Math.round(startDmx);
  const e = Math.round(endDmx);
  const span = e - s + 1;
  const absMax = Math.max(1, Math.abs(Number(maxSpeed) || 180));
  if (span < 3) return [];
  const stopStart = s + Math.floor(span * 0.48);
  const stopEnd = Math.min(e - 1, Math.max(stopStart, s + Math.floor(span * 0.52)));
  const ccwStart = stopEnd + 1;
  return [
    { name: 'CW', dmxFrom: s, physicalFrom: -absMax, physicalTo: 0 },
    { name: 'Stop', dmxFrom: stopStart, physicalFrom: 0, physicalTo: 0 },
    { name: 'CCW', dmxFrom: ccwStart, physicalFrom: 0, physicalTo: absMax },
  ];
}

export function createStrobeChannel(offset, geometryRole = 'beam') {
  return {
    id: `ch_${Math.random().toString(36).slice(2, 9)}`,
    offset,
    resolution: 1,
    geometryRole,
    highlightVal: 0,
    master: 'None',
    snap: false,
    functions: [
      {
        id: `cf_${Math.random().toString(36).slice(2, 9)}`,
        name: 'Open',
        attribute: 'Shutter1',
        dmxFrom: 0,
        dmxTo: 9,
        defaultVal: 0,
        physicalFrom: 1,
        physicalTo: 1,
        wheelId: '',
        excludeOpenFromAutoSplit: false,
        modeMasterChannelId: '',
        modeFrom: 0,
        modeTo: 255,
        channelSets: [],
      },
      {
        id: `cf_${Math.random().toString(36).slice(2, 9)}`,
        name: 'Strobe',
        attribute: 'Shutter1Strobe',
        dmxFrom: 10,
        dmxTo: 255,
        defaultVal: 10,
        physicalFrom: 1,
        physicalTo: 20,
        wheelId: '',
        excludeOpenFromAutoSplit: false,
        modeMasterChannelId: '',
        modeFrom: 0,
        modeTo: 255,
        channelSets: [],
      },
    ],
  };
}

export function createSimpleChannel(
  offset,
  attribute,
  geometryRole = 'beam',
  resolution = 1,
  defaultVal = 0,
  highlightVal = 0,
  physicalFrom = 0,
  physicalTo = 1,
  master = 'None',
  options = {},
) {
  const maxDmx = resolution === 2 ? 65535 : 255;
  const initialSets = options.autoSpinSets
    ? buildSpinDirectionChannelSets(0, maxDmx, Math.max(Math.abs(physicalFrom || 0), Math.abs(physicalTo || 0)) || 180)
    : [];
  return {
    id: `ch_${Math.random().toString(36).slice(2, 9)}`,
    offset,
    resolution,
    geometryRole, // 'root' | 'yoke' | 'head' | 'beam'
    highlightVal,
    master,
    snap: false,
    functions: [
      {
        id: `cf_${Math.random().toString(36).slice(2, 9)}`,
        name: sanitizeGdtfName(attribute, 'Func'),
        attribute,
        dmxFrom: 0,
        dmxTo: maxDmx,
        defaultVal,
        physicalFrom,
        physicalTo,
        wheelId: '',
        excludeOpenFromAutoSplit: false,
        modeMasterChannelId: '',
        modeFrom: 0,
        modeTo: maxDmx,
        channelSets: initialSets,
      },
    ],
  };
}

export function createWheelChannel(offset, attribute, geometryRole, wheelId, options = {}) {
  const {
    defaultVal = 0,
    highlightVal = 0,
    physicalFrom = 0,
    physicalTo = 1,
    excludeOpenFromAutoSplit = false,
    autoSpinSets = false,
  } = options;
  const initialSets = autoSpinSets
    ? buildSpinDirectionChannelSets(0, 255, Math.max(Math.abs(physicalFrom || 0), Math.abs(physicalTo || 0)) || 60)
    : [];
  return {
    id: `ch_${Math.random().toString(36).slice(2, 9)}`,
    offset,
    resolution: 1,
    geometryRole,
    highlightVal,
    master: 'None',
    snap: !autoSpinSets,
    functions: [
      {
        id: `cf_${Math.random().toString(36).slice(2, 9)}`,
        name: sanitizeGdtfName(attribute, 'Wheel'),
        attribute,
        dmxFrom: 0,
        dmxTo: 255,
        defaultVal,
        physicalFrom,
        physicalTo,
        wheelId: wheelId || '',
        autoSplitWheel: !autoSpinSets,
        excludeOpenFromAutoSplit: Boolean(excludeOpenFromAutoSplit),
        modeMasterChannelId: '',
        modeFrom: 0,
        modeTo: 255,
        channelSets: initialSets,
      },
    ],
  };
}

/**
 * サンプルプリセット（動作確認用：汎用 LED パー 7ch / 汎用 ムービングスポット 14ch）を読み込む
 */
export function createSamplePreset(sampleId) {
  if (sampleId === 'sample_led_par_7ch') {
    const p = createDefaultProject('static_par');
    p.meta.manufacturer = 'GenericMaker';
    p.meta.name = 'SampleLedPar7ch';
    p.meta.longName = 'Generic Sample LED Par 7ch';
    p.meta.shortName = 'SamplePar';
    p.meta.description = 'RGB + Dimmer + Strobe + Macro Sample LED Par';
    p.meta.weightKg = 0.4;
    p.dimensionsMm = { x: 120, y: 100, z: 90 };
    p.beam.beamAngle = 15;
    p.beam.fieldAngle = 25;
    p.beam.beamRadius = 40;
    p.beam.powerConsumption = 20;
    p.beam.luminousFlux = 800;
    p.dmxModes = [
      {
        id: 'mode_7ch',
        name: '7ch',
        channels: [
          createSimpleChannel(1, 'ColorAdd_R', 'beam', 1, 255, 255, 0, 1),
          createSimpleChannel(2, 'ColorAdd_G', 'beam', 1, 255, 255, 0, 1),
          createSimpleChannel(3, 'ColorAdd_B', 'beam', 1, 255, 255, 0, 1),
          createSimpleChannel(4, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'),
          createStrobeChannel(5, 'beam'),
          createSimpleChannel(6, 'ColorMacro1', 'beam', 1, 0, 0, 0, 1),
          createSimpleChannel(7, 'Effects1Rate', 'root', 1, 0, 0, 0, 1),
        ],
      },
    ];
    return p;
  }

  if (sampleId === 'sample_moving_spot_14ch') {
    const p = createDefaultProject('moving_head');
    p.meta.manufacturer = 'GenericMaker';
    p.meta.name = 'SampleMovingSpot14ch';
    p.meta.longName = 'Generic Sample Moving Spot 14ch';
    p.meta.shortName = 'SampleSpot';
    p.meta.description = '60W White LED Moving Head Spot Sample';
    p.meta.weightKg = 7.0;
    p.dimensionsMm = { x: 295, y: 290, z: 485 };
    p.beam.beamAngle = 16;
    p.beam.fieldAngle = 22;
    p.beam.powerConsumption = 150;
    p.beam.luminousFlux = 4500;
    p.wheels = [
      {
        id: 'w_color',
        name: 'ColorWheel',
        type: 'color',
        slots: [
          { id: 'c0', isOpen: true, name: 'Open', colorHex: '#ffffff' },
          { id: 'c1', isOpen: false, name: 'Red', colorHex: '#ff1e1e' },
          { id: 'c2', isOpen: false, name: 'Yellow', colorHex: '#ffee00' },
          { id: 'c3', isOpen: false, name: 'Green', colorHex: '#18cc38' },
          { id: 'c4', isOpen: false, name: 'Pink', colorHex: '#ff70b8' },
          { id: 'c5', isOpen: false, name: 'Blue', colorHex: '#1a4cff' },
          { id: 'c6', isOpen: false, name: 'Orange', colorHex: '#ff7b00' },
          { id: 'c7', isOpen: false, name: 'Magenta', colorHex: '#e600e6' },
          { id: 'c8', isOpen: false, name: 'LightBlue', colorHex: '#55c8ff' },
          { id: 'c9', isOpen: false, name: 'LightGreen', colorHex: '#8cff70' },
        ],
      },
      {
        id: 'w_gobo1',
        name: 'FixedGobo',
        type: 'gobo',
        slots: [
          { id: 'g1_0', isOpen: true, name: 'Open', imageDataUrl: '', isCustomImage: false },
          ...Array.from({ length: 9 }, (_, i) => ({
            id: `g1_${i + 1}`,
            isOpen: false,
            name: `Gobo ${i + 1}`,
            imageDataUrl: '',
            isCustomImage: false,
          })),
        ],
      },
      {
        id: 'w_gobo2',
        name: 'RotatingGobo',
        type: 'gobo',
        slots: [
          { id: 'g2_0', isOpen: true, name: 'Open', imageDataUrl: '', isCustomImage: false },
          ...Array.from({ length: 7 }, (_, i) => ({
            id: `g2_${i + 1}`,
            isOpen: false,
            name: `Gobo ${i + 1}`,
            imageDataUrl: '',
            isCustomImage: false,
          })),
        ],
      },
    ];
    p.dmxModes = [
      {
        id: 'mode_adv14',
        name: '14chMode',
        channels: [
          createSimpleChannel(1, 'Pan', 'yoke', 2, 32768, 32768, -270, 270),
          createSimpleChannel(3, 'Tilt', 'head', 2, 32768, 32768, -135, 135),
          createSimpleChannel(5, 'PositionMSpeed', 'root', 1, 0, 0, 0, 1),
          {
            id: 'ch_color',
            offset: 6,
            resolution: 1,
            geometryRole: 'beam',
            highlightVal: 0,
            master: 'None',
            snap: true,
            functions: [
              {
                id: 'cf_col_sel',
                name: 'Color1',
                attribute: 'Color1',
                dmxFrom: 0,
                dmxTo: 149,
                defaultVal: 0,
                physicalFrom: 0,
                physicalTo: 1,
                wheelId: 'w_color',
                autoSplitWheel: false,
                channelSets: [
                  { name: 'Open', dmxFrom: 0, dmxTo: 14, wheelSlotIndex: 1 },
                  { name: 'Red', dmxFrom: 15, dmxTo: 29, wheelSlotIndex: 2 },
                  { name: 'Yellow', dmxFrom: 30, dmxTo: 44, wheelSlotIndex: 3 },
                  { name: 'Green', dmxFrom: 45, dmxTo: 59, wheelSlotIndex: 4 },
                  { name: 'Pink', dmxFrom: 60, dmxTo: 74, wheelSlotIndex: 5 },
                  { name: 'Blue', dmxFrom: 75, dmxTo: 89, wheelSlotIndex: 6 },
                  { name: 'Orange', dmxFrom: 90, dmxTo: 104, wheelSlotIndex: 7 },
                  { name: 'Magenta', dmxFrom: 105, dmxTo: 119, wheelSlotIndex: 8 },
                  { name: 'LightBlue', dmxFrom: 120, dmxTo: 134, wheelSlotIndex: 9 },
                  { name: 'LightGreen', dmxFrom: 135, dmxTo: 149, wheelSlotIndex: 10 },
                ],
              },
              {
                id: 'cf_col_spin',
                name: 'Rainbow',
                attribute: 'Color1WheelSpin',
                dmxFrom: 150,
                dmxTo: 255,
                defaultVal: 150,
                physicalFrom: 0,
                physicalTo: 360,
                wheelId: 'w_color',
                autoSplitWheel: false,
                channelSets: [],
              },
            ],
          },
          {
            id: 'ch_gobo1',
            offset: 7,
            resolution: 1,
            geometryRole: 'beam',
            highlightVal: 0,
            master: 'None',
            snap: true,
            functions: [
              {
                id: 'cf_g1_sel',
                name: 'Gobo1',
                attribute: 'Gobo1',
                dmxFrom: 0,
                dmxTo: 99,
                defaultVal: 0,
                physicalFrom: 0,
                physicalTo: 1,
                wheelId: 'w_gobo1',
                autoSplitWheel: false,
                channelSets: Array.from({ length: 10 }, (_, i) => ({
                  name: i === 0 ? 'Open' : `Gobo ${i}`,
                  dmxFrom: i * 10,
                  dmxTo: i * 10 + 9,
                  wheelSlotIndex: i + 1,
                })),
              },
              {
                id: 'cf_g1_shake',
                name: 'Gobo1Shake',
                attribute: 'Gobo1SelectShake',
                dmxFrom: 100,
                dmxTo: 234,
                defaultVal: 100,
                physicalFrom: 1,
                physicalTo: 10,
                wheelId: 'w_gobo1',
                autoSplitWheel: false,
                excludeOpenFromAutoSplit: true,
                channelSets: Array.from({ length: 9 }, (_, i) => ({
                  name: `Gobo ${i + 1} Shake`,
                  dmxFrom: 100 + i * 15,
                  wheelSlotIndex: i + 2,
                  physicalFrom: 1,
                  physicalTo: 10,
                })),
              },
              {
                id: 'cf_g1_spin',
                name: 'Gobo1Spin',
                attribute: 'Gobo1WheelSpin',
                dmxFrom: 235,
                dmxTo: 255,
                defaultVal: 245,
                physicalFrom: -360,
                physicalTo: 360,
                wheelId: 'w_gobo1',
                autoSplitWheel: false,
                channelSets: buildSpinDirectionChannelSets(235, 255, 360),
              },
            ],
          },
          {
            id: 'ch_gobo2',
            offset: 8,
            resolution: 1,
            geometryRole: 'beam',
            highlightVal: 0,
            master: 'None',
            snap: true,
            functions: [
              {
                id: 'cf_g2_sel',
                name: 'Gobo2',
                attribute: 'Gobo2',
                dmxFrom: 0,
                dmxTo: 79,
                defaultVal: 0,
                physicalFrom: 0,
                physicalTo: 1,
                wheelId: 'w_gobo2',
                autoSplitWheel: false,
                channelSets: Array.from({ length: 8 }, (_, i) => ({
                  name: i === 0 ? 'Open' : `Gobo ${i}`,
                  dmxFrom: i * 10,
                  dmxTo: i * 10 + 9,
                  wheelSlotIndex: i + 1,
                })),
              },
              {
                id: 'cf_g2_shake',
                name: 'Gobo2Shake',
                attribute: 'Gobo2SelectShake',
                dmxFrom: 80,
                dmxTo: 219,
                defaultVal: 80,
                physicalFrom: 1,
                physicalTo: 10,
                wheelId: 'w_gobo2',
                autoSplitWheel: false,
                excludeOpenFromAutoSplit: true,
                channelSets: Array.from({ length: 7 }, (_, i) => ({
                  name: `Gobo ${i + 1} Shake`,
                  dmxFrom: 80 + i * 20,
                  wheelSlotIndex: i + 2,
                  physicalFrom: 1,
                  physicalTo: 10,
                })),
              },
              {
                id: 'cf_g2_spin',
                name: 'Gobo2Spin',
                attribute: 'Gobo2WheelSpin',
                dmxFrom: 220,
                dmxTo: 255,
                defaultVal: 220,
                physicalFrom: 0,
                physicalTo: 360,
                wheelId: 'w_gobo2',
                autoSplitWheel: false,
                channelSets: [],
              },
            ],
          },
          {
            id: 'ch_gobo2rot',
            offset: 9,
            resolution: 1,
            geometryRole: 'beam',
            highlightVal: 0,
            master: 'None',
            snap: false,
            functions: [
              {
                id: 'cf_g2_idx',
                name: 'Gobo2Pos',
                attribute: 'Gobo2Pos',
                dmxFrom: 0,
                dmxTo: 60,
                defaultVal: 0,
                physicalFrom: 0,
                physicalTo: 360,
                wheelId: '',
                channelSets: [],
              },
              {
                id: 'cf_g2_cw',
                name: 'Gobo2PosRotateCW',
                attribute: 'Gobo2PosRotate',
                dmxFrom: 61,
                dmxTo: 158,
                defaultVal: 61,
                physicalFrom: 0,
                physicalTo: 360,
                wheelId: '',
                channelSets: [],
              },
              {
                id: 'cf_g2_ccw',
                name: 'Gobo2PosRotateCCW',
                attribute: 'Gobo2PosRotate',
                dmxFrom: 159,
                dmxTo: 255,
                defaultVal: 159,
                physicalFrom: 0,
                physicalTo: -360,
                wheelId: '',
                channelSets: [],
              },
            ],
          },
          createSimpleChannel(10, 'Prism1', 'beam', 1, 0, 0, 0, 1),
          createSimpleChannel(11, 'Focus1', 'beam', 1, 128, 128, 0, 1),
          createSimpleChannel(12, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'),
          {
            id: 'ch_strobe',
            offset: 13,
            resolution: 1,
            geometryRole: 'beam',
            highlightVal: 32,
            master: 'None',
            snap: false,
            functions: [
              {
                id: 'cf_st_closed',
                name: 'Closed',
                attribute: 'Shutter1',
                dmxFrom: 0,
                dmxTo: 31,
                defaultVal: 0,
                physicalFrom: 0,
                physicalTo: 0,
                wheelId: '',
                channelSets: [],
              },
              {
                id: 'cf_st_open1',
                name: 'Open',
                attribute: 'Shutter1',
                dmxFrom: 32,
                dmxTo: 63,
                defaultVal: 32,
                physicalFrom: 1,
                physicalTo: 1,
                wheelId: '',
                channelSets: [],
              },
              {
                id: 'cf_st_strobe',
                name: 'Strobe',
                attribute: 'Shutter1Strobe',
                dmxFrom: 64,
                dmxTo: 95,
                defaultVal: 64,
                physicalFrom: 0.5,
                physicalTo: 20,
                wheelId: '',
                channelSets: [],
              },
              {
                id: 'cf_st_open2',
                name: 'Open2',
                attribute: 'Shutter1',
                dmxFrom: 96,
                dmxTo: 127,
                defaultVal: 96,
                physicalFrom: 1,
                physicalTo: 1,
                wheelId: '',
                channelSets: [],
              },
              {
                id: 'cf_st_pulse',
                name: 'PulseStrobe',
                attribute: 'Shutter1StrobePulse',
                dmxFrom: 128,
                dmxTo: 159,
                defaultVal: 128,
                physicalFrom: 0.5,
                physicalTo: 20,
                wheelId: '',
                channelSets: [],
              },
              {
                id: 'cf_st_open3',
                name: 'Open3',
                attribute: 'Shutter1',
                dmxFrom: 160,
                dmxTo: 191,
                defaultVal: 160,
                physicalFrom: 1,
                physicalTo: 1,
                wheelId: '',
                channelSets: [],
              },
              {
                id: 'cf_st_rand',
                name: 'RandomStrobe',
                attribute: 'Shutter1StrobeRandom',
                dmxFrom: 192,
                dmxTo: 223,
                defaultVal: 192,
                physicalFrom: 0.5,
                physicalTo: 20,
                wheelId: '',
                channelSets: [],
              },
              {
                id: 'cf_st_open4',
                name: 'Open4',
                attribute: 'Shutter1',
                dmxFrom: 224,
                dmxTo: 255,
                defaultVal: 224,
                physicalFrom: 1,
                physicalTo: 1,
                wheelId: '',
                channelSets: [],
              },
            ],
          },
          createSimpleChannel(14, 'Control1', 'root', 1, 0, 0, 0, 1),
        ],
      },
    ];
    return p;
  }

  if (sampleId === 'sample_wash_bar_tilt_pixel') {
    const p = createDefaultProject('led_wash_bar');
    p.meta.manufacturer = 'GenericMaker';
    p.meta.name = 'SampleWashBar8px';
    p.meta.longName = 'Generic Sample Tilt LED Wash Bar 8px';
    p.meta.shortName = 'WashBar8';
    p.meta.description = '8x RGBW Tilt LED Wash Bar (Pixel Control Sample)';
    p.meta.weightKg = 5.2;
    p.dimensionsMm = { x: 1000, y: 140, z: 185 };
    p.beam.beamAngle = 12;
    p.beam.fieldAngle = 28;
    p.beam.beamRadius = 28;
    p.beam.powerConsumption = 220;
    p.beam.luminousFlux = 7200;
    p.washConfig = {
      hasTilt: true,
      pixelMode: true,
      lensCount: 8,
    };
    p.pixelConfig = {
      pixelCount: 8,
      presetId: 'rgbw',
      pixelChannels: [
        { attribute: 'ColorAdd_R', label: 'Red', defaultVal: 255, highlightVal: 255 },
        { attribute: 'ColorAdd_G', label: 'Green', defaultVal: 255, highlightVal: 255 },
        { attribute: 'ColorAdd_B', label: 'Blue', defaultVal: 255, highlightVal: 255 },
        { attribute: 'ColorAdd_W', label: 'White', defaultVal: 0, highlightVal: 255 },
      ],
    };
    p.dmxModes = [
      {
        id: 'mode_pixel_37ch',
        name: '37chPixel',
        channels: buildDefaultWashBarChannels(true, true),
      },
    ];
    return p;
  }

  return createDefaultProject('static_par');
}

function toFiniteNumber(val, fallback = 0, min = -Infinity, max = Infinity) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function sanitizeHexColor(val, fallback = '#ffffff') {
  const str = String(val ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(str) ? str.toLowerCase() : fallback;
}

const VALID_TEMPLATES = new Set([
  'static_par',
  'moving_head',
  'led_tape_single',
  'led_tape_pixel',
  'led_wash_bar',
  'custom',
]);
const VALID_CUSTOM_NODE_TYPES = new Set(['geometry', 'axis', 'beam', 'display']);
const VALID_LAMP_TYPES = new Set(['LED', 'Discharge', 'Tungsten', 'Halogen']);
const VALID_BEAM_TYPES = new Set(['Wash', 'Spot', 'Glow', 'PC', 'Fresnel', 'None', 'Rectangle']);
const VALID_ORIGIN_SNAPS = new Set(['top', 'center', 'bottom', 'none']);
const VALID_GEOM_ROLES = new Set(['root', 'yoke', 'head', 'beam']);
const VALID_MASTERS = new Set(['None', 'Grand', 'Group']);

/**
 * 旧バージョンデータ移行・DataURL/数値サニタイズ・必須構造の補完を行う
 */
export function migrateProjectData(raw) {
  const templateId = VALID_TEMPLATES.has(raw?.templateId) ? raw.templateId : 'static_par';
  const base = createDefaultProject(templateId);
  const prevVersion = toFiniteNumber(raw?.version, 1, 1, 100);

  const sanitizedParts = {};
  for (const [partKey, defPart] of Object.entries(base.models.parts)) {
    const srcPart = raw?.models?.parts?.[partKey] || {};
    sanitizedParts[partKey] = {
      ...defPart,
      source: srcPart.source === 'custom' ? 'custom' : 'template',
      templateShape: String(srcPart.templateShape || defPart.templateShape),
      customGlbBase64: typeof srcPart.customGlbBase64 === 'string' ? srcPart.customGlbBase64 : '',
      customFileName: String(srcPart.customFileName || ''),
      originSnap: VALID_ORIGIN_SNAPS.has(srcPart.originSnap) ? srcPart.originSnap : defPart.originSnap,
      offsetMm: {
        x: toFiniteNumber(srcPart.offsetMm?.x, 0),
        y: toFiniteNumber(srcPart.offsetMm?.y, 0),
        z: toFiniteNumber(srcPart.offsetMm?.z, 0),
      },
      rotationDeg: {
        x: toFiniteNumber(srcPart.rotationDeg?.x, 0),
        y: toFiniteNumber(srcPart.rotationDeg?.y, 0),
        z: toFiniteNumber(srcPart.rotationDeg?.z, 0),
      },
      customSizeMm: srcPart.customSizeMm
        ? {
            x: toFiniteNumber(srcPart.customSizeMm.x, 100, 1),
            y: toFiniteNumber(srcPart.customSizeMm.y, 100, 1),
            z: toFiniteNumber(srcPart.customSizeMm.z, 100, 1),
          }
        : null,
      vertexCount: toFiniteNumber(srcPart.vertexCount, 0, 0),
    };
  }

  const rawModes = Array.isArray(raw?.dmxModes) ? raw.dmxModes : base.dmxModes;
  const sanitizedModes = rawModes.map((m, mIdx) => ({
    id: String(m?.id || `mode_${mIdx + 1}`),
    name: String(m?.name ?? `Mode${mIdx + 1}`),
    description: String(m?.description || ''),
    relations: (Array.isArray(m?.relations) ? m.relations : []).map((rel, rIdx) => ({
      id: String(rel?.id || `rel_${mIdx}_${rIdx}`),
      name: String(rel?.name ?? `Relation${rIdx + 1}`),
      masterChannelId: String(rel?.masterChannelId || ''),
      followerChannelId: String(rel?.followerChannelId || ''),
      type: rel?.type === 'Override' ? 'Override' : 'Multiply',
    })),
    channels: (Array.isArray(m?.channels) ? m.channels : []).map((ch, cIdx) => {
      const res = Number(ch?.resolution) === 2 ? 2 : 1;
      const maxDmx = prevVersion < 2 ? 255 : res === 2 ? 65535 : 255;
      return {
        id: String(ch?.id || `ch_${mIdx}_${cIdx}`),
        offset: Math.round(toFiniteNumber(ch?.offset, cIdx + 1, 1, 512)),
        resolution: res,
        geometryRole: VALID_GEOM_ROLES.has(ch?.geometryRole) ? ch.geometryRole : 'beam',
        ...(ch?.geometryId ? { geometryId: String(ch.geometryId) } : {}),
        highlightVal: Math.round(toFiniteNumber(ch?.highlightVal, 0, 0, maxDmx)),
        master: VALID_MASTERS.has(ch?.master) ? ch.master : 'None',
        snap: Boolean(ch?.snap),
        functions: (Array.isArray(ch?.functions) ? ch.functions : []).map((fn, fIdx) => ({
          id: String(fn?.id || `cf_${cIdx}_${fIdx}`),
          name: String(fn?.name ?? fn?.attribute ?? 'Func'),
          attribute: String(fn?.attribute || 'NoFeature'),
          dmxFrom: Math.round(toFiniteNumber(fn?.dmxFrom, 0, 0, maxDmx)),
          dmxTo: Math.round(toFiniteNumber(fn?.dmxTo, maxDmx, 0, maxDmx)),
          defaultVal: Math.round(toFiniteNumber(fn?.defaultVal, 0, 0, maxDmx)),
          physicalFrom: toFiniteNumber(fn?.physicalFrom, 0),
          physicalTo: toFiniteNumber(fn?.physicalTo, 1),
          realFade: toFiniteNumber(fn?.realFade, 0, 0),
          realAcceleration: toFiniteNumber(fn?.realAcceleration, 0, 0),
          originalAttribute: String(fn?.originalAttribute || ''),
          wheelId: String(fn?.wheelId || ''),
          autoSplitWheel: Boolean(fn?.autoSplitWheel),
          excludeOpenFromAutoSplit: Boolean(fn?.excludeOpenFromAutoSplit),
          modeMasterChannelId: String(fn?.modeMasterChannelId || ''),
          modeFrom: Math.round(toFiniteNumber(fn?.modeFrom, 0, 0, 65535)),
          modeTo: Math.round(toFiniteNumber(fn?.modeTo, 255, 0, 65535)),
          channelSets: (Array.isArray(fn?.channelSets) ? fn.channelSets : []).map((cs) => ({
            name: String(cs?.name ?? ''),
            dmxFrom: Math.round(toFiniteNumber(cs?.dmxFrom, 0, 0, maxDmx)),
            ...(cs?.dmxTo != null ? { dmxTo: Math.round(toFiniteNumber(cs.dmxTo, maxDmx, 0, maxDmx)) } : {}),
            ...(cs?.wheelSlotIndex != null
              ? { wheelSlotIndex: Math.round(toFiniteNumber(cs.wheelSlotIndex, 1, 1)) }
              : {}),
            ...(cs?.physicalFrom != null && cs.physicalFrom !== ''
              ? { physicalFrom: toFiniteNumber(cs.physicalFrom, 0) }
              : {}),
            ...(cs?.physicalTo != null && cs.physicalTo !== ''
              ? { physicalTo: toFiniteNumber(cs.physicalTo, 1) }
              : {}),
          })),
        })),
      };
    }),
  }));

  const rawWheels = Array.isArray(raw?.wheels) ? raw.wheels : [];
  const sanitizedWheels = rawWheels.map((w, wIdx) => ({
    id: String(w?.id || `wheel_${wIdx + 1}`),
    name: String(w?.name ?? `Wheel${wIdx + 1}`),
    type: w?.type === 'gobo' ? 'gobo' : 'color',
    slots: (Array.isArray(w?.slots) ? w.slots : []).map((s, sIdx) => ({
      id: String(s?.id || `slot_${wIdx}_${sIdx}`),
      isOpen: Boolean(s?.isOpen),
      name: String(s?.name ?? `Slot ${sIdx + 1}`),
      colorHex: sanitizeHexColor(s?.colorHex, '#ffffff'),
      imageDataUrl: s?.imageDataUrl ? sanitizeImageDataUrl(s.imageDataUrl) : '',
      isCustomImage: Boolean(s?.isCustomImage && s?.imageDataUrl),
    })),
  }));

  const rawPixelChannels = Array.isArray(raw?.pixelConfig?.pixelChannels)
    ? raw.pixelConfig.pixelChannels
    : base.pixelConfig.pixelChannels;

  const rawNodes = Array.isArray(raw?.customConfig?.nodes) ? raw.customConfig.nodes : [];
  const sanitizedCustomNodes =
    rawNodes.length > 0
      ? rawNodes.map((n, nIdx) => {
          const nType = VALID_CUSTOM_NODE_TYPES.has(n?.type) ? n.type : 'geometry';
          const nPart = n?.part || {};
          return {
            id: String(n?.id || `node_${nIdx + 1}`),
            name: String(n?.name ?? (nIdx === 0 ? 'Body' : `Part${nIdx}`)),
            type: nType,
            parentId: nIdx === 0 || n?.parentId == null || n?.parentId === '' ? null : String(n.parentId),
            positionMm: {
              x: toFiniteNumber(n?.positionMm?.x, 0),
              y: toFiniteNumber(n?.positionMm?.y, 0),
              z: toFiniteNumber(n?.positionMm?.z, 0),
            },
            rotationDeg: {
              x: toFiniteNumber(n?.rotationDeg?.x, 0, -360, 360),
              y: toFiniteNumber(n?.rotationDeg?.y, 0, -360, 360),
              z: toFiniteNumber(n?.rotationDeg?.z, 0, -360, 360),
            },
            part: {
              hasModel: nPart.hasModel !== undefined ? Boolean(nPart.hasModel) : nType !== 'beam',
              source: nPart.source === 'custom' ? 'custom' : 'template',
              templateShape: String(nPart.templateShape || (nType === 'display' ? 'panel' : 'box')),
              sizeMm: {
                x: toFiniteNumber(nPart.sizeMm?.x, 250, 1),
                y: toFiniteNumber(nPart.sizeMm?.y, 200, 1),
                z: toFiniteNumber(nPart.sizeMm?.z, 200, 1),
              },
              customGlbBase64: typeof nPart.customGlbBase64 === 'string' ? nPart.customGlbBase64 : '',
              customFileName: String(nPart.customFileName || ''),
              originSnap: VALID_ORIGIN_SNAPS.has(nPart.originSnap) ? nPart.originSnap : 'top',
              offsetMm: {
                x: toFiniteNumber(nPart.offsetMm?.x, 0),
                y: toFiniteNumber(nPart.offsetMm?.y, 0),
                z: toFiniteNumber(nPart.offsetMm?.z, 0),
              },
              rotationDeg: {
                x: toFiniteNumber(nPart.rotationDeg?.x, 0),
                y: toFiniteNumber(nPart.rotationDeg?.y, 0),
                z: toFiniteNumber(nPart.rotationDeg?.z, 0),
              },
              customSizeMm: nPart.customSizeMm
                ? {
                    x: toFiniteNumber(nPart.customSizeMm.x, 100, 1),
                    y: toFiniteNumber(nPart.customSizeMm.y, 100, 1),
                    z: toFiniteNumber(nPart.customSizeMm.z, 100, 1),
                  }
                : null,
              vertexCount: toFiniteNumber(nPart.vertexCount, 0, 0),
            },
            beam: {
              lampType: VALID_LAMP_TYPES.has(n?.beam?.lampType) ? n.beam.lampType : 'LED',
              beamType: VALID_BEAM_TYPES.has(n?.beam?.beamType) ? n.beam.beamType : 'Wash',
              beamAngle: toFiniteNumber(n?.beam?.beamAngle, 20, 1, 170),
              fieldAngle: toFiniteNumber(n?.beam?.fieldAngle, 30, 1, 175),
              beamRadius: toFiniteNumber(n?.beam?.beamRadius, 30, 2, 500),
              throwRatio: toFiniteNumber(n?.beam?.throwRatio, 1.5, 0.1, 20),
              rectangleRatio: toFiniteNumber(n?.beam?.rectangleRatio, 1.7778, 0.1, 10),
              powerConsumption: toFiniteNumber(n?.beam?.powerConsumption, 100, 0),
              luminousFlux: toFiniteNumber(n?.beam?.luminousFlux, 3000, 1),
              colorTemperature: toFiniteNumber(n?.beam?.colorTemperature, 6000, 1000, 15000),
              colorRenderingIndex: Math.round(toFiniteNumber(n?.beam?.colorRenderingIndex, 80, 0, 100)),
            },
            display: {
              textureName: String(n?.display?.textureName || ''),
            },
          };
        })
      : base.customConfig.nodes;

  const project = {
    version: CURRENT_PROJECT_VERSION,
    templateId,
    meta: {
      manufacturer: String(raw?.meta?.manufacturer ?? base.meta.manufacturer),
      name: String(raw?.meta?.name ?? base.meta.name),
      longName: String(raw?.meta?.longName ?? ''),
      shortName: String(raw?.meta?.shortName ?? ''),
      description: String(raw?.meta?.description ?? ''),
      weightKg: toFiniteNumber(raw?.meta?.weightKg, base.meta.weightKg, 0),
      operatingTempLow: toFiniteNumber(raw?.meta?.operatingTempLow, 0, -50, 100),
      operatingTempHigh: toFiniteNumber(raw?.meta?.operatingTempHigh, 40, -50, 150),
      fixtureTypeId: String(raw?.meta?.fixtureTypeId || base.meta.fixtureTypeId),
    },
    dimensionsMm: {
      x: toFiniteNumber(raw?.dimensionsMm?.x, base.dimensionsMm.x, 1),
      y: toFiniteNumber(raw?.dimensionsMm?.y, base.dimensionsMm.y, 1),
      z: toFiniteNumber(raw?.dimensionsMm?.z, base.dimensionsMm.z, 1),
    },
    models: { parts: sanitizedParts },
    beam: {
      lampType: VALID_LAMP_TYPES.has(raw?.beam?.lampType) ? raw.beam.lampType : base.beam.lampType,
      beamType: VALID_BEAM_TYPES.has(raw?.beam?.beamType) ? raw.beam.beamType : base.beam.beamType,
      beamAngle: toFiniteNumber(raw?.beam?.beamAngle, base.beam.beamAngle, 1, 170),
      fieldAngle: toFiniteNumber(raw?.beam?.fieldAngle, base.beam.fieldAngle, 1, 175),
      beamRadius: toFiniteNumber(raw?.beam?.beamRadius, base.beam.beamRadius, 2, 500),
      powerConsumption: toFiniteNumber(raw?.beam?.powerConsumption, base.beam.powerConsumption, 0),
      luminousFlux: toFiniteNumber(raw?.beam?.luminousFlux, base.beam.luminousFlux, 1),
      colorTemperature: toFiniteNumber(raw?.beam?.colorTemperature, base.beam.colorTemperature, 1000, 15000),
      colorRenderingIndex: Math.round(toFiniteNumber(raw?.beam?.colorRenderingIndex, 80, 0, 100)),
    },
    washConfig: {
      hasTilt: raw?.washConfig?.hasTilt !== undefined ? Boolean(raw.washConfig.hasTilt) : base.washConfig.hasTilt,
      pixelMode: Boolean(raw?.washConfig?.pixelMode),
      lensCount: Math.round(toFiniteNumber(raw?.washConfig?.lensCount, base.washConfig.lensCount, 1, 64)),
    },
    customConfig: {
      nodes: sanitizedCustomNodes,
    },
    pixelConfig: {
      pixelCount: Math.round(toFiniteNumber(raw?.pixelConfig?.pixelCount, base.pixelConfig.pixelCount, 1, 300)),
      outputMode: raw?.pixelConfig?.outputMode === 'direct_beams' ? 'direct_beams' : 'reference',
      presetId: String(raw?.pixelConfig?.presetId || base.pixelConfig.presetId),
      pixelChannels: rawPixelChannels.map((px) => ({
        attribute: String(px?.attribute || 'Dimmer'),
        label: String(px?.label || px?.attribute || 'Dimmer'),
        defaultVal: Math.round(toFiniteNumber(px?.defaultVal, 255, 0, 255)),
        highlightVal: Math.round(toFiniteNumber(px?.highlightVal, 255, 0, 255)),
      })),
    },
    wheels: sanitizedWheels,
    dmxModes: sanitizedModes,
    previewTest: {
      panDeg: toFiniteNumber(raw?.previewTest?.panDeg, 0, -270, 270),
      tiltDeg: toFiniteNumber(raw?.previewTest?.tiltDeg, 0, -135, 135),
      beamColor: sanitizeHexColor(raw?.previewTest?.beamColor, '#ffffff'),
    },
    thumbnailDataUrl: sanitizeImageDataUrl(raw?.thumbnailDataUrl || ''),
  };

  // v1 -> v2: 16bit チャンネルの 0..255 表現を 0..65535 へ移行
  if (prevVersion < 2) {
    for (const mode of project.dmxModes) {
      for (const ch of mode.channels || []) {
        if (ch.resolution === 2) {
          ch.highlightVal = convertDmx8To16(ch.highlightVal ?? 0);
          for (const fn of ch.functions || []) {
            fn.dmxFrom = convertDmx8To16(fn.dmxFrom ?? 0);
            fn.dmxTo = fn.dmxTo != null ? convertDmx8To16(fn.dmxTo) : 65535;
            fn.defaultVal = convertDmx8To16(fn.defaultVal ?? 0);
            for (const cs of fn.channelSets || []) {
              cs.dmxFrom = convertDmx8To16(cs.dmxFrom ?? 0);
              if (cs.dmxTo != null) cs.dmxTo = convertDmx8To16(cs.dmxTo);
            }
          }
        }
      }
    }
  }

  return project;
}

/**
 * localStorage へ下書き保存（成否を返す）
 */
export function saveDraftToStorage(project) {
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(project));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err };
  }
}

/**
 * localStorage から下書き復元
 */
export function loadDraftFromStorage() {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && parsed.meta && Array.isArray(parsed.dmxModes)
      ? migrateProjectData(parsed)
      : null;
  } catch {
    return null;
  }
}

/**
 * プロジェクト JSON を安全にパース・補完する
 */
export function parseProjectJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object' || !parsed.meta || !Array.isArray(parsed.dmxModes)) {
    throw new Error('有効な easy_GDTF_maker プロジェクト JSON ではありません');
  }
  return migrateProjectData(parsed);
}

/**
 * DMX モードからチャンネルを削除し、連動条件 (ModeMaster) の参照も初期化する
 */
export function removeChannelFromMode(mode, channelId) {
  if (!mode || !Array.isArray(mode.channels) || !channelId) return;
  mode.channels = mode.channels.filter((c) => c.id !== channelId);
  if (Array.isArray(mode.relations)) {
    mode.relations = mode.relations.filter(
      (r) => r.masterChannelId !== channelId && r.followerChannelId !== channelId,
    );
  }
  for (const ch of mode.channels) {
    for (const fn of ch.functions || []) {
      if (fn.modeMasterChannelId === channelId) {
        fn.modeMasterChannelId = '';
        fn.modeFrom = 0;
        fn.modeTo = 255;
      }
    }
  }
}

/**
 * DMX モードを複製し、ModeMaster / Relations のチャンネル ID 参照も新 ID へ付け替える
 */
export function cloneDmxMode(srcMode, newName = 'Mode Copy') {
  const stamp = Date.now().toString(36);
  const rand = () => Math.random().toString(36).slice(2, 5);
  const chIdMap = new Map();
  const clonedChannels = (srcMode?.channels || []).map((ch, cIdx) => {
    const newChId = `ch_${stamp}_${cIdx}_${rand()}`;
    chIdMap.set(ch.id, newChId);
    return {
      ...ch,
      id: newChId,
      functions: (ch.functions || []).map((fn, fIdx) => ({
        ...fn,
        id: `cf_${stamp}_${cIdx}_${fIdx}_${rand()}`,
        channelSets: (fn.channelSets || []).map((cs) => ({ ...cs })),
      })),
    };
  });
  for (const ch of clonedChannels) {
    for (const fn of ch.functions || []) {
      if (fn.modeMasterChannelId) {
        fn.modeMasterChannelId = chIdMap.get(fn.modeMasterChannelId) || '';
      }
    }
  }
  const clonedRelations = (srcMode?.relations || [])
    .map((rel, rIdx) => ({
      ...rel,
      id: `rel_${stamp}_${rIdx}_${rand()}`,
      masterChannelId: chIdMap.get(rel.masterChannelId) || '',
      followerChannelId: chIdMap.get(rel.followerChannelId) || '',
    }))
    .filter((rel) => rel.masterChannelId && rel.followerChannelId);
  return {
    id: `mode_${stamp}_${rand()}`,
    name: String(newName || `${srcMode?.name || 'Mode'}_Copy`),
    description: String(srcMode?.description || ''),
    channels: clonedChannels,
    relations: clonedRelations,
  };
}

/**
 * ホイール内のスロットを上下に移動し、全 DMX モードの ChannelSet.wheelSlotIndex も追従させる
 */
export function moveWheelSlot(project, wheelIdx, slotIdx, direction) {
  const wheel = project?.wheels?.[wheelIdx];
  if (!wheel || !Array.isArray(wheel.slots)) return false;
  const targetIdx = direction === 'up' ? slotIdx - 1 : slotIdx + 1;
  if (slotIdx < 0 || slotIdx >= wheel.slots.length || targetIdx < 0 || targetIdx >= wheel.slots.length) {
    return false;
  }
  const tmp = wheel.slots[slotIdx];
  wheel.slots[slotIdx] = wheel.slots[targetIdx];
  wheel.slots[targetIdx] = tmp;

  const numA = slotIdx + 1;
  const numB = targetIdx + 1;
  for (const mode of project.dmxModes || []) {
    for (const ch of mode.channels || []) {
      for (const fn of ch.functions || []) {
        if (fn.wheelId !== wheel.id || !Array.isArray(fn.channelSets)) continue;
        for (const cs of fn.channelSets) {
          const cur = Number(cs.wheelSlotIndex);
          if (cur === numA) cs.wheelSlotIndex = numB;
          else if (cur === numB) cs.wheelSlotIndex = numA;
        }
      }
    }
  }
  return true;
}
