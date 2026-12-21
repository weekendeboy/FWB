#!/usr/bin/env node
/**
 * Packages opencascade.js custom build outputs (.wasm, .js, .d.ts) into a chunked
 * FreeWebCAD public/occ/ bundle with manifest.json + SHA-256 verification + .d.ts audit.
 *
 * Usage:
 *   node package-wasm-bundle.mjs \
 *     --input-dir tools/occt-custom-build \
 *     --output-dir tools/occt-custom-build/dist-bundle \
 *     --chunk-mb 10 \
 *     --occt-version 7.8.1 \
 *     --version-tag occt-7.8.1-custom-v1
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function parseArgs(argv) {
  const out = {
    inputDir: '.',
    outputDir: './dist-bundle',
    chunkMb: 10,
    occtVersion: 'unknown',
    versionTag: '',
    baseName: 'opencascade.wasm',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--input-dir' && next) {
      out.inputDir = next;
      i++;
    } else if (arg === '--output-dir' && next) {
      out.outputDir = next;
      i++;
    } else if (arg === '--chunk-mb' && next) {
      out.chunkMb = Number(next);
      i++;
    } else if (arg === '--occt-version' && next) {
      out.occtVersion = next;
      i++;
    } else if (arg === '--version-tag' && next) {
      out.versionTag = next;
      i++;
    } else if (arg === '--base-name' && next) {
      out.baseName = next;
      i++;
    }
  }
  return out;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function resolveFile(dir, candidates) {
  for (const name of candidates) {
    const full = path.join(dir, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

const args = parseArgs(process.argv.slice(2));
if (!Number.isFinite(args.chunkMb) || args.chunkMb <= 0) {
  throw new Error(`Invalid --chunk-mb: ${args.chunkMb}`);
}

const inputDir = path.resolve(args.inputDir);
const outputDir = path.resolve(args.outputDir);
const occOutDir = path.join(outputDir, 'occ');

const wasmFile = resolveFile(inputDir, [
  `${args.baseName}.wasm`,
  'opencascade.wasm.wasm',
  'opencascade.wasm',
]);
const jsFile = resolveFile(inputDir, [`${args.baseName}.js`, 'opencascade.wasm.js']);
const dtsFile = resolveFile(inputDir, [`${args.baseName}.d.ts`, 'opencascade.wasm.d.ts']);

if (!wasmFile) {
  throw new Error(`Missing compiled WASM binary under ${inputDir}`);
}
if (!jsFile) {
  throw new Error(`Missing compiled JS glue under ${inputDir}`);
}

const wasmBytes = fs.readFileSync(wasmFile);
const totalSize = wasmBytes.byteLength;
const origSha = sha256Hex(wasmBytes);
const gzipBytes = zlib.gzipSync(wasmBytes, { level: 9 });
const chunkSizeBytes = Math.max(1024 * 1024, Math.floor(args.chunkMb * 1024 * 1024));

fs.rmSync(outputDir, { recursive: true, force: true });
fs.mkdirSync(occOutDir, { recursive: true });

const parts = [];
for (let offset = 0, partIdx = 0; offset < totalSize; offset += chunkSizeBytes, partIdx++) {
  const end = Math.min(totalSize, offset + chunkSizeBytes);
  const slice = wasmBytes.subarray(offset, end);
  const partName = `opencascade.wasm.part${partIdx}.bin`;
  fs.writeFileSync(path.join(occOutDir, partName), slice);
  parts.push(partName);
}

// Re-read stitched parts from disk and verify SHA-256 byte-for-byte parity
const stitched = Buffer.allocUnsafe(totalSize);
let writeOff = 0;
for (const partName of parts) {
  const partBuf = fs.readFileSync(path.join(occOutDir, partName));
  partBuf.copy(stitched, writeOff);
  writeOff += partBuf.byteLength;
}
if (writeOff !== totalSize || sha256Hex(stitched) !== origSha) {
  throw new Error('Chunked WASM integrity check failed after stitching.');
}

fs.copyFileSync(jsFile, path.join(occOutDir, 'opencascade.wasm.js'));

let dtsAudit = {
  dtsPresent: false,
  requiredSymbols: {},
  forbiddenSymbols: {},
};

if (dtsFile) {
  fs.copyFileSync(dtsFile, path.join(outputDir, 'opencascade.wasm.d.ts'));
  const dtsText = fs.readFileSync(dtsFile, 'utf8');
  const required = [
    'FwcKernelFacade',
    'FwcBooleanResult',
    'FwcBinaryBuffer',
    'FwcShellPreflightReport',
    'FwcShellResult',
    'FwcCapResult',
    'FwcShapeDiagResult',
    'WriteBinShape',
    'ReadBinShape',
    'PreflightShellSolid',
    'ShellSolidV2',
    'BuildNonPlanarCapFaces',
    'OffsetShapeWithDeadline',
    'BuildOffsetCavityVolume',
    'BuildVolumeFromFaces',
    'HealShellOrSolid',
    'InspectShapeDiagnostics',
    'ComputeFaceNormals',
    'SetFuzzyValue',
    'SetUseOBB',
    'Message_ProgressRange',
    'TopTools_IndexedMapOfShape',
  ];
  const forbidden = ['StdPrs_ToolTriangulatedShape'];

  for (const sym of required) {
    dtsAudit.requiredSymbols[sym] = dtsText.includes(sym);
  }
  for (const sym of forbidden) {
    dtsAudit.forbiddenSymbols[sym] = dtsText.includes(sym);
  }
  dtsAudit.dtsPresent = true;
}

const builtAt = new Date().toISOString();
const version = args.versionTag || `occt-${args.occtVersion}-${builtAt.slice(0, 10)}`;

const manifest = {
  totalSize,
  parts,
  version,
  occtVersion: args.occtVersion,
  builtAt,
  sha256: origSha,
};
fs.writeFileSync(
  path.join(occOutDir, 'manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8'
);

const report = {
  version,
  occtVersion: args.occtVersion,
  builtAt,
  rawBytes: totalSize,
  rawMiB: Number((totalSize / (1024 * 1024)).toFixed(2)),
  gzipBytes: gzipBytes.byteLength,
  gzipMiB: Number((gzipBytes.byteLength / (1024 * 1024)).toFixed(2)),
  chunkCount: parts.length,
  parts,
  sha256: origSha,
  dtsAudit,
};
fs.writeFileSync(
  path.join(outputDir, 'build-report.json'),
  `${JSON.stringify(report, null, 2)}\n`,
  'utf8'
);

console.log(JSON.stringify(report, null, 2));
