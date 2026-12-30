/**
 * 無頭 STEP Ground Truth 一鍵量測 CLI 工具
 * File: FreeWebCad/scripts/inspect-step.mjs
 *
 * 直接複用 e2e/helpers/stepTruthNode.ts（透過 Vite ssrLoadModule 載入），
 * 單次指令即可輸出 solids / faces / 曲面分類 / sortedSpans / OCCT volume / 主要圓弧半徑，
 * 避免人工推算或開啟瀏覽器重讀浪費 Token。
 *
 * 用法：
 *   node scripts/inspect-step.mjs <stepPath1> [stepPath2 ...] [--json]
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function extractRadiiSummary(content) {
  const collect = (re) => {
    const counts = new Map();
    for (const m of content.matchAll(re)) {
      const r = Number(m[1]);
      if (!Number.isFinite(r) || r <= 0) continue;
      const key = Number(r.toFixed(4));
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([r, count]) => `${r}x${count}`);
  };
  return {
    cylinders: collect(/CYLINDRICAL_SURFACE\s*\(\s*'[^']*'\s*,\s*#\d+\s*,\s*([^)]+)\s*\)/g),
    circles: collect(/CIRCLE\s*\(\s*'[^']*'\s*,\s*#\d+\s*,\s*([^)]+)\s*\)/g),
  };
}

function round(n, digits = 3) {
  return Number(n.toFixed(digits));
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const asJson = rawArgs.includes('--json');
  const fileArgs = rawArgs.filter((a) => !a.startsWith('--'));

  if (fileArgs.length === 0) {
    console.error('Usage: node scripts/inspect-step.mjs <stepPath1> [stepPath2 ...] [--json]');
    process.exit(1);
  }

  const server = await createServer({
    root: projectRoot,
    server: { middlewareMode: true },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    logLevel: 'silent',
  });

  try {
    const { measureGroundTruthStepNode } = await server.ssrLoadModule('/e2e/helpers/stepTruthNode.ts');
    const results = [];

    for (const inputPath of fileArgs) {
      const resolved = path.isAbsolute(inputPath)
        ? inputPath
        : path.resolve(process.cwd(), inputPath);
      if (!fs.existsSync(resolved)) {
        throw new Error(`STEP file not found: ${resolved}`);
      }

      const content = fs.readFileSync(resolved, 'utf8');
      const truth = await measureGroundTruthStepNode(resolved);
      const radii = extractRadiiSummary(content);

      const summary = {
        file: path.basename(resolved),
        solids: truth.report.solids,
        faces: truth.report.faces,
        volume: round(truth.volume, 3),
        sortedSpans: truth.report.bbox.sortedSpans.map((v) => round(v, 3)),
        occtSpans: [
          round(truth.boundingBox.spanX, 3),
          round(truth.boundingBox.spanY, 3),
          round(truth.boundingBox.spanZ, 3),
        ],
        surfaces: {
          plane: truth.report.planes,
          cyl: truth.report.cylindricalSurfaces,
          cone: truth.report.conicalSurfaces,
          torus: truth.report.toroidalSurfaces,
          sphere: truth.report.sphericalSurfaces,
          rev: truth.report.surfaceOfRevolution,
          bspline: truth.report.bsplineSurfaces,
        },
        cylRadii: radii.cylinders.slice(0, 12),
        circleRadii: radii.circles.slice(0, 12),
      };
      results.push(summary);

      if (!asJson) {
        console.log(JSON.stringify(summary));
      }
    }

    if (asJson) {
      console.log(JSON.stringify(results, null, 2));
    }
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
