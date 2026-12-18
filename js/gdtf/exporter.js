/**
 * exporter.js
 * JSZip を用いて GDTF パッケージ（.gdtf ZIP アーカイブ）を構築・ダウンロードする
 */

import { isAttributeDictionaryLoaded } from './attributeResolver.js';
import { buildGdtfDescriptionXml } from './xmlBuilder.js';
import {
  buildPartObject3D,
  computeFixtureLayout,
  computePixelModelSizeM,
  countVertices,
  disposeObject3D,
  exportObject3DToGlb,
  getEffectivePixelCount,
  isCustomProject,
  isPixelProject,
  isWashBarProject,
  measureObject3DSizeM,
  resolveCustomNodes,
} from './modelBuilder.js';
import { dataUrlToUint8Array, ensurePngDataUrl, generateNumberedGoboDataUrl } from './goboGenerator.js';
import { sanitizeArchiveFileNamePart, sanitizeGdtfName } from './sanitize.js';

/**
 * 現在のプロジェクトから .gdtf パッケージ（Blob とファイル名、総頂点数）を生成する
 */
export async function buildGdtfPackage(project) {
  if (typeof window === 'undefined' || typeof window.JSZip !== 'function') {
    throw new Error('JSZip ライブラリが読み込まれていません。');
  }
  if (!isAttributeDictionaryLoaded()) {
    throw new Error(
      'GDTF 属性辞書 (data/gdtf-attributes.json) が読み込めていないため .gdtf を生成できません。ローカル HTTP サーバー経由で開いているか確認し、辞書を再読み込みしてください。',
    );
  }

  const zip = new window.JSZip();
  const layout = computeFixtureLayout(project);

  // 1. 3Dモデル (.glb) を先に生成し、実際のバウンディングボックス実寸を計測する
  let totalVertexCount = 0;
  const modelsFolder = zip.folder('models').folder('gltf');
  const modelSizeOverrides = new Map();
  const isCustom = isCustomProject(project);
  const isPixel = !isCustom && isPixelProject(project);
  const isDirectBeamPixel = isPixel && project.pixelConfig?.outputMode === 'direct_beams';
  const isWashBar = !isCustom && isWashBarProject(project);
  const lensCount = getEffectivePixelCount(project);

  const exportPartGlb = async (modelKey, fileName, partConfig, sizeM, partOptions = {}) => {
    const obj = await buildPartObject3D(partConfig, sizeM, partOptions);
    try {
      totalVertexCount += countVertices(obj);
      const measured = measureObject3DSizeM(obj);
      if (measured) {
        modelSizeOverrides.set(modelKey, measured);
      }
      const glbBytes = await exportObject3DToGlb(obj);
      modelsFolder.file(fileName, glbBytes);
    } finally {
      disposeObject3D(obj);
    }
  };

  if (isCustom) {
    const customTree = resolveCustomNodes(project);
    for (const node of customTree.resolvedList) {
      if (!node.hasModel) continue;
      await exportPartGlb(node.id, `${node.modelFile}.glb`, node.raw?.part, node.sizeM);
    }
  } else if (layout.isMoving) {
    await exportPartGlb('base', 'base.glb', project.models?.parts?.base, layout.parts.base.sizeM);
    await exportPartGlb('yoke', 'yoke.glb', project.models?.parts?.yoke, layout.parts.yoke.sizeM);
    await exportPartGlb('head', 'head.glb', project.models?.parts?.head, layout.parts.head.sizeM);
  } else if (layout.hasTilt) {
    await exportPartGlb('base', 'base.glb', project.models?.parts?.base, layout.parts.base.sizeM, {
      omitLenses: isPixel,
      lensCount,
    });
    await exportPartGlb('head', 'head.glb', project.models?.parts?.head, layout.parts.head.sizeM, {
      omitLenses: isPixel,
      lensCount,
    });
  } else {
    await exportPartGlb('body', 'body.glb', project.models?.parts?.body, layout.parts.body.sizeM, {
      omitLenses: isPixel,
      lensCount,
    });
  }

  if (isPixel && !isDirectBeamPixel) {
    const pxLayout = computePixelModelSizeM(project, layout);
    await exportPartGlb(
      'pixel',
      'pixel.glb',
      { source: 'template', templateShape: isWashBar ? 'wash_pixel' : 'box' },
      { x: pxLayout.x, y: pxLayout.y, z: pxLayout.z },
    );
  }

  // 2. GLB 実寸反映済みで description.xml を生成しルートに格納
  const { xml, wheelImages } = buildGdtfDescriptionXml(project, { modelSizeOverrides });
  zip.file('description.xml', xml);

  // 3. ゴボ画像（アップロード画像 または 自動生成番号入りPNG）を wheels/ に格納（Annex E 準拠で必ず PNG 化）
  if (wheelImages.length > 0) {
    const wheelsFolder = zip.folder('wheels');
    for (const item of wheelImages) {
      const rawDataUrl = item.dataUrl || generateNumberedGoboDataUrl(item.label);
      const pngDataUrl = rawDataUrl ? await ensurePngDataUrl(rawDataUrl, 1024) : '';
      if (pngDataUrl) {
        wheelsFolder.file(`${item.resourceName}.png`, dataUrlToUint8Array(pngDataUrl));
      }
    }
  }

  // 4. サムネイル画像 (thumbnail.png) をルートに格納（PNG へ正規化）
  if (project.thumbnailDataUrl) {
    const thumbPngUrl = await ensurePngDataUrl(project.thumbnailDataUrl, 1024);
    if (thumbPngUrl) {
      zip.file('thumbnail.png', dataUrlToUint8Array(thumbPngUrl));
    }
  }

  // 5. ZIP バイナリ生成（GDTF ファイル名慣例: Manufacturer@Name.gdtf）
  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const safeMfg = sanitizeArchiveFileNamePart(sanitizeGdtfName(project.meta.manufacturer || 'Generic', 'Generic'), 'Generic');
  const safeName = sanitizeArchiveFileNamePart(sanitizeGdtfName(project.meta.name || 'Fixture', 'Fixture'), 'Fixture');
  const fileName = `${safeMfg}@${safeName}.gdtf`;

  return { blob, fileName, xml, totalVertexCount };
}

/**
 * ブラウザ上でファイルをダウンロードさせる
 */
export function triggerBrowserDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
