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
                : 'MyLedPar',
      longName: '',
      shortName: '',
      description: '',
      weightKg: tpl.id === 'moving_head' ? 7.0 : tpl.id === 'led_wash_bar' ? 4.5 : tpl.id === 'static_par' ? 0.4 : 0.3,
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
    pixelConfig:
      tpl.id === 'led_wash_bar'
        ? {
            pixelCount: 8,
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
          createSimpleChannel(6, 'Shutter1Strobe', 'beam', 1, 0, 0, 0, 20),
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
        channels: [createSimpleChannel(1, 'Dimmer', 'root', 1, 255, 255, 0, 1, 'Grand')],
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
    channels.push(createSimpleChannel(offset, 'Shutter1Strobe', 'root', 1, 0, 0, 0, 20));
    offset += 1;
    channels.push(createSimpleChannel(offset, 'Zoom', 'root', 1, 128, 128, 8, 45));
    return channels;
  }

  channels.push(createSimpleChannel(offset, 'Dimmer', 'beam', 1, 0, 255, 0, 1, 'Grand'));
  offset += 1;
  channels.push(createSimpleChannel(offset, 'Shutter1Strobe', 'beam', 1, 0, 0, 0, 20));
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
) {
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
        dmxTo: resolution === 2 ? 65535 : 255,
        defaultVal,
        physicalFrom,
        physicalTo,
        wheelId: '',
        channelSets: [],
      },
    ],
  };
}

export function createWheelChannel(offset, attribute, geometryRole, wheelId) {
  return {
    id: `ch_${Math.random().toString(36).slice(2, 9)}`,
    offset,
    resolution: 1,
    geometryRole,
    highlightVal: 0,
    master: 'None',
    snap: true,
    functions: [
      {
        id: `cf_${Math.random().toString(36).slice(2, 9)}`,
        name: sanitizeGdtfName(attribute, 'Wheel'),
        attribute,
        dmxFrom: 0,
        dmxTo: 255,
        defaultVal: 0,
        physicalFrom: 0,
        physicalTo: 1,
        wheelId: wheelId || '',
        autoSplitWheel: true,
        channelSets: [],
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
          createSimpleChannel(5, 'Shutter1Strobe', 'beam', 1, 0, 0, 0, 20),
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
                physicalFrom: 0,
                physicalTo: 10,
                wheelId: 'w_gobo1',
                autoSplitWheel: false,
                channelSets: [],
              },
              {
                id: 'cf_g1_spin',
                name: 'Gobo1Spin',
                attribute: 'Gobo1WheelSpin',
                dmxFrom: 235,
                dmxTo: 255,
                defaultVal: 235,
                physicalFrom: 0,
                physicalTo: 360,
                wheelId: 'w_gobo1',
                autoSplitWheel: false,
                channelSets: [],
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
                physicalFrom: 0,
                physicalTo: 10,
                wheelId: 'w_gobo2',
                autoSplitWheel: false,
                channelSets: [],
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

/**
 * 旧バージョンデータ移行・DataURL サニタイズ・必須構造の補完を行う
 */
export function migrateProjectData(raw) {
  const base = createDefaultProject(raw?.templateId || 'static_par');
  const prevVersion = Number(raw?.version) || 1;
  const project = {
    ...base,
    ...raw,
    meta: { ...base.meta, ...(raw.meta || {}) },
    dimensionsMm: { ...base.dimensionsMm, ...(raw.dimensionsMm || {}) },
    models: {
      parts: {
        ...base.models.parts,
        ...(raw.models?.parts || {}),
      },
    },
    beam: { ...base.beam, ...(raw.beam || {}) },
    washConfig: { ...base.washConfig, ...(raw.washConfig || {}) },
    pixelConfig: {
      ...base.pixelConfig,
      ...(raw.pixelConfig || {}),
    },
    wheels: Array.isArray(raw.wheels) ? raw.wheels : [],
    dmxModes: Array.isArray(raw.dmxModes) ? raw.dmxModes : base.dmxModes,
    previewTest: { ...base.previewTest, ...(raw.previewTest || {}) },
    thumbnailDataUrl: sanitizeImageDataUrl(raw.thumbnailDataUrl || ''),
  };

  for (const w of project.wheels) {
    if (!Array.isArray(w.slots)) w.slots = [];
    for (const s of w.slots) {
      if (s.imageDataUrl) {
        s.imageDataUrl = sanitizeImageDataUrl(s.imageDataUrl);
      }
    }
  }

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

  project.version = CURRENT_PROJECT_VERSION;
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
    return parsed && parsed.meta && parsed.dmxModes ? migrateProjectData(parsed) : null;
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
