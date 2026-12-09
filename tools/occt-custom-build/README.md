# FreeWebCAD Custom OCCT WASM 雲端建置工作區

本目錄用於存放 **OCCT 7.6.2 / 7.7.x / 7.8.x Custom YAML Build** 配置、C++17 Facade 原始碼與分塊封裝腳本，配合 [.github/workflows/build-occt-wasm.yml](../../.github/workflows/build-occt-wasm.yml) 在 GitHub Actions `ubuntu-latest` 容器內自動產出精簡版 WASM（目標未壓縮 **15–25 MiB**，剃除 `TKV3d`）。

## 檔案清單

- `FwcKernelFacade.hpp`：C++17 門面類別唯一維護來源（含 `FuzzyBoolean`、`CopyWithoutMesh`、`SewShapes`、`FixShape`、`ExtractIndexedSubShapes`、`WriteBRepToString` / `ReadBRepFromString`）。
- `custom-occt-7.8.yml`：提供給 `donalffons/opencascade.js` `buildFromYaml.py` 的裁剪 YAML 定義（涵蓋 141 個現用符號與基底類、禁止 `-sDISABLE_EXCEPTION_CATCHING=1`）。
- `render-yaml.mjs`：同步或檢驗 `FwcKernelFacade.hpp` 與 `custom-occt-7.8.yml` 內嵌 `additionalCppCode` 一致性（`--sync` / `--check`）。
- `package-wasm-bundle.mjs`：將產出之 `.wasm` 切分為 `part0.bin`～`partN.bin`，檢驗 SHA-256 並生成含 `version`、`occtVersion` 的 `manifest.json` 與 `.d.ts` 審計報告 `build-report.json`。

## 兩種雲端建置模式（於 GitHub Actions `workflow_dispatch` 選擇）

1. **`prebuilt-image`（預設，約 5–15 分鐘完成）**：
   - 使用預建映像 `donalffons/opencascade.js:2.0.0-beta.b5ff984`（注意：官方公開預建映像多為 **OCCT 7.6.2**，實測已含 `SetFuzzyValue`、`SetUseOBB`、`Message_ProgressRange`、`TopTools_IndexedMapOfShape` 與 `BRepLib_ToolTriangulatedShape`，適合快速驗證裁剪體積、`.d.ts` 多載清單與 `FwcKernelFacade` 綁定）。
2. **`rebuild-occt-base`（從零編譯 OCCT 7.7.2 / 7.8.1，耗時約 45–90 分鐘）**：
   - 會在 `ubuntu-latest` 上 Clone `donalffons/opencascade.js`，將建置基底之 OCCT Git Tag 切換為指定 `occt_tag`（例如 `V7_8_1` 或 `V7_7_2`）並重新建置 Docker 映像檔後，再編譯 `custom-occt-7.8.yml`。

## 下載 Artifact 後如何合入開發測試

1. 至 GitHub Repository → **Actions** → **Build Custom OCCT WASM** 下載 Artifact `custom-occt-wasm-bundle.zip`。
2. 解壓後可於不覆蓋主線的前提下先對比 `opencascade.wasm.d.ts` 與 `build-report.json`，確認符號齊全後再將 `occ/` 內容替換至 `FreeWebCad/public/occ/` 並進行 `7.4 -> 7.7+/7.8+` TS 適配層回歸測試。
