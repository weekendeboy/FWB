#!/usr/bin/env node
/**
 * Syncs or verifies top-level `additionalCppCode` in `custom-occt-8.0.yml` against `FwcKernelFacade.hpp`
 * and checks compliance with donalffons/opencascade.js `customBuildSchema.py`.
 *
 * Usage:
 *   node render-yaml.mjs --sync
 *   node render-yaml.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const hppPath = path.join(__dirname, 'FwcKernelFacade.hpp');
const ymlPath = path.join(__dirname, 'custom-occt-8.0.yml');

const mode = process.argv[2] ?? '--check';
if (mode !== '--sync' && mode !== '--check') {
  console.error('Usage: node render-yaml.mjs [--sync|--check]');
  process.exit(2);
}

const hppRaw = fs.readFileSync(hppPath, 'utf8').replace(/\r\n/g, '\n').trimEnd();
const ymlRaw = fs.readFileSync(ymlPath, 'utf8').replace(/\r\n/g, '\n');

if (ymlRaw.includes('\t')) {
  console.error('ERROR: custom-occt-8.0.yml contains tab characters; YAML indentation must use spaces.');
  process.exit(1);
}

if (/^[ ]+additionalCppCode:/m.test(ymlRaw)) {
  console.error('ERROR: additionalCppCode must be top-level (column 0), not nested under mainBuild.');
  process.exit(1);
}

const marker = '\nadditionalCppCode: |\n';
const markerIdx = ymlRaw.indexOf(marker);
if (markerIdx === -1) {
  console.error('ERROR: Could not locate top-level "additionalCppCode: |" in custom-occt-8.0.yml');
  process.exit(1);
}

const expectedIndented = hppRaw
  .split('\n')
  .map((line) => (line.length > 0 ? `  ${line}` : ''))
  .join('\n');

const currentBlock = ymlRaw.slice(markerIdx + marker.length).trimEnd();

if (mode === '--sync') {
  const nextYml = `${ymlRaw.slice(0, markerIdx + marker.length)}${expectedIndented}\n`;
  fs.writeFileSync(ymlPath, nextYml, 'utf8');
  console.log('Synced top-level additionalCppCode in custom-occt-8.0.yml from FwcKernelFacade.hpp.');
  process.exit(0);
}

if (currentBlock !== expectedIndented) {
  console.error('ERROR: custom-occt-8.0.yml additionalCppCode is out of sync with FwcKernelFacade.hpp.');
  console.error('Run: node tools/occt-custom-build/render-yaml.mjs --sync');
  process.exit(1);
}

const forbiddenTokens = [
  '-sDISABLE_EXCEPTION_CATCHING=1',
  '-sWASM_LEGACY_EXCEPTIONS=1',
  '-sUSE_ES6_IMPORT_META=0',
  '-fexceptions',
  'StdPrs_ToolTriangulatedShape',
  '- symbol: Standard_Version',
  '- symbol: BRepLib_ToolTriangulatedShape',
  '- symbol: Poly_MeshPurpose',
];
for (const forbidden of forbiddenTokens) {
  if (ymlRaw.includes(forbidden)) {
    console.error(`ERROR: Forbidden token "${forbidden}" detected in custom-occt-8.0.yml`);
    process.exit(1);
  }
}

const requiredFlags = ['-flto', '-fwasm-exceptions', '-sWASM_LEGACY_EXCEPTIONS=0', '--no-entry'];
for (const flag of requiredFlags) {
  if (!ymlRaw.includes(flag)) {
    console.error(`ERROR: Required emccFlag "${flag}" missing in custom-occt-8.0.yml`);
    process.exit(1);
  }
}

console.log('OK: custom-occt-8.0.yml passes schema checks and is strictly in sync with FwcKernelFacade.hpp.');
