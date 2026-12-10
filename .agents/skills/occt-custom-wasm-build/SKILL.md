---
name: occt-custom-wasm-build
description: >-
  Runbook for building, verifying, and deploying FreeWebCAD's custom OCCT WASM
  bundle via GitHub Actions (tools/occt-custom-build/). Use when adding OCCT C++
  bindings, updating FwcKernelFacade.hpp, regenerating custom-occt-7.8.yml, or
  deploying new split WASM chunks into FreeWebCad/public/occ/.
---

# Custom OCCT WASM Cloud Build & Deployment

Use GitHub Actions (`.github/workflows/build-occt-wasm.yml`) for all OCCT WASM
rebuilds — do NOT attempt local WSL2/Docker installation on this workstation.

## Key YAML & Binding Invariants

1. **Top-level `additionalCppCode`**: In `tools/occt-custom-build/custom-occt-7.8.yml`
   (rendered by `render-yaml.mjs`), `additionalCppCode:` MUST be a top-level YAML
   key (sibling of `mainBuild:`), never nested inside `mainBuild:`.
2. **Never bind C++ `typedef`s or `TKV3d` symbols**:
   - Exclude `typedef` bitmasks such as `Poly_MeshPurpose` (pass raw numeric `0`
     from JS) and visualization-module symbols such as `BRepLib_ToolTriangulatedShape`
     (keep `TKV3d` stripped; implement lightweight helpers inside `FwcKernelFacade.hpp`).
   - Always include required base classes and return-value types referenced by
     bound methods (e.g., `BRepPrimAPI_MakeTorus` + `BRepPrim_Torus`).
3. **Pre-push sync & batch symbol check**:
   - Run `node tools/occt-custom-build/render-yaml.mjs --check` locally before
     committing YAML/facade edits.
   - Rely on the workflow's container symbol precheck before `buildFromYaml.py`
     so all missing symbols are listed in one run.

## Deployment Checklist (`FreeWebCad/public/occ/`)

1. Replace `manifest.json`, `opencascade.wasm.js`, and active `opencascade.wasm.part*.bin`
   chunks; delete any leftover higher-index `part*.bin` files from larger prior builds.
2. Verify all three OCCT entry points install `installOCCT76CompatLayer(oc)`
   (`FreeWebCad/src/workers/cad/occtCompat.ts`):
   - Browser CAD Worker: `FreeWebCad/src/workers/cad/OCCTLoader.ts`
   - Headless Vitest: `FreeWebCad/src/workers/__tests__/helpers/loadRealOCCT.ts`
   - Playwright Node STEP truth: `FreeWebCad/e2e/helpers/stepTruthNode.ts`
     (replace `export default Module;` with `self.initOpenCascade = Module;` before `new Function`).
3. Verify full gates: `tsc --noEmit`, `vitest run`, `vitest --config vitest.occt.config.ts run`,
   `vite build`, and live Playwright `exam-308-2-blade.spec.ts` + `exam-301-1-faucet-handle.spec.ts`.
