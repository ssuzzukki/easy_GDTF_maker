/**
 * exporter.js
 * JSZip を用いて GDTF パッケージ（.gdtf ZIP アーカイブ）を構築・ダウンロードする
 */

import { buildGdtfDescriptionXml } from './xmlBuilder.js';
import { buildPartObject3D, computeFixtureLayout, countVertices, exportObject3DToGlb } from './modelBuilder.js';
import { dataUrlToUint8Array, generateNumberedGoboDataUrl } from './goboGenerator.js';
import { sanitizeGdtfName } from './sanitize.js';

/**
 * 現在のプロジェクトから .gdtf パッケージ（Blob とファイル名、総頂点数）を生成する
 */
export async function buildGdtfPackage(project) {
  if (typeof window === 'undefined' || typeof window.JSZip !== 'function') {
    throw new Error('JSZip ライブラリが読み込まれていません。');
  }

  const zip = new window.JSZip();
  const layout = computeFixtureLayout(project);
  const { xml, wheelImages } = buildGdtfDescriptionXml(project);

  // 1. description.xml をルートに格納
  zip.file('description.xml', xml);

  // 2. 3Dモデル (.glb) を生成して models/gltf/ に格納
  let totalVertexCount = 0;
  const modelsFolder = zip.folder('models').folder('gltf');

  if (layout.isMoving) {
    const partDefs = [
      { key: 'base', fileName: 'base.glb', config: project.models?.parts?.base, sizeM: layout.parts.base.sizeM },
      { key: 'yoke', fileName: 'yoke.glb', config: project.models?.parts?.yoke, sizeM: layout.parts.yoke.sizeM },
      { key: 'head', fileName: 'head.glb', config: project.models?.parts?.head, sizeM: layout.parts.head.sizeM },
    ];
    for (const part of partDefs) {
      const obj = await buildPartObject3D(part.config, part.sizeM);
      totalVertexCount += countVertices(obj);
      const glbBytes = await exportObject3DToGlb(obj);
      modelsFolder.file(part.fileName, glbBytes);
    }
  } else {
    const bodyObj = await buildPartObject3D(project.models?.parts?.body, layout.parts.body.sizeM);
    totalVertexCount += countVertices(bodyObj);
    const bodyBytes = await exportObject3DToGlb(bodyObj);
    modelsFolder.file('body.glb', bodyBytes);

    if (project.templateId === 'led_tape_pixel') {
      const count = Math.max(1, Number(project.pixelConfig?.pixelCount) || 1);
      const pitchM = layout.parts.body.sizeM.x / count;
      const pixelW = Math.max(0.004, Math.min(pitchM * 0.7, layout.parts.body.sizeM.y));
      const pixelSizeM = {
        x: pixelW,
        y: pixelW,
        z: Math.max(0.002, layout.parts.body.sizeM.z * 0.25),
      };
      const pixelObj = await buildPartObject3D({ source: 'template', templateShape: 'box' }, pixelSizeM);
      totalVertexCount += countVertices(pixelObj);
      const pixelBytes = await exportObject3DToGlb(pixelObj);
      modelsFolder.file('pixel.glb', pixelBytes);
    }
  }

  // 3. ゴボ画像（アップロード画像 または 自動生成番号入りPNG）を wheels/ に格納
  if (wheelImages.length > 0) {
    const wheelsFolder = zip.folder('wheels');
    for (const item of wheelImages) {
      const dataUrl = item.dataUrl || generateNumberedGoboDataUrl(item.label);
      if (dataUrl) {
        wheelsFolder.file(`${item.resourceName}.png`, dataUrlToUint8Array(dataUrl));
      }
    }
  }

  // 4. サムネイル画像 (thumbnail.png) をルートに格納
  if (project.thumbnailDataUrl) {
    zip.file('thumbnail.png', dataUrlToUint8Array(project.thumbnailDataUrl));
  }

  // 5. ZIP バイナリ生成（GDTF ファイル名慣例: Manufacturer@Name.gdtf）
  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const safeMfg = sanitizeGdtfName(project.meta.manufacturer || 'Generic', 'Generic').replace(/\s+/g, '_');
  const safeName = sanitizeGdtfName(project.meta.name || 'Fixture', 'Fixture').replace(/\s+/g, '_');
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
