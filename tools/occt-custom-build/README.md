# FreeWebCAD Custom OCCT 8.0.2 WASM 雲端建置工作區

本目錄用於存放 **OCCT 8.0.2 (`V8_0_2`) Custom YAML Build** 配置、C++17 Facade 原始碼、鎖定工具鏈 `Dockerfile.occt8` 與分塊封裝腳本，配合 [.github/workflows/build-occt-wasm.yml](../../.github/workflows/build-occt-wasm.yml) 在 GitHub Actions `ubuntu-latest` 容器內自動產出精簡版 WASM（剃除 `TKV3d`，嚴守雙分塊與 `<= 20 MiB` 體積上限）。

## 檔案清單

- `Dockerfile.occt8`：鎖定 `emscripten/emsdk:6.0.1` + `OCCT V8_0_2` + `C++17` + 原生 `-fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=0`（`exnref`）與 Python bindgen 依賴（`libclang`、`pyyaml`、`cerberus`），搭配 GitHub Actions `type=gha` Docker layer cache。
- `FwcKernelFacade.hpp`：C++17 門面類別唯一維護來源（兼容 `OCCT 8.0.2` 與 `7.6.2+`；`FormatFailureMessage` 在 8.0+ 優先使用 `ex.what()`，集合迭代器統一改用 `::Iterator`）。
- `custom-occt-8.0.yml`：提供給 `opencascade.js` `buildFromYaml.py` 的裁剪 YAML 定義（共 **207 個符號** = 200 OCCT + 7 `Fwc*`；採用 `-fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=0` 並匯出 `getExceptionMessage`）。
- `render-yaml.mjs`：同步或檢驗 `FwcKernelFacade.hpp` 與 `custom-occt-8.0.yml` 內嵌 `additionalCppCode` 一致性及旗標守衛（`--sync` / `--check`）。
- `package-wasm-bundle.mjs`：將產出之 `.wasm` 切分為 `part0.bin`～`partN.bin`，檢驗 SHA-256、對照既有 `occt-7.6.2-2947da0` 基線 **`17,714,081 bytes`（16.89 MiB / 17.71 MB）** 計算增減量，並強制執行 `<= 20 MiB` 與 `<= 2 chunks` 體積守衛。

## 兩種雲端建置模式（於 GitHub Actions `workflow_dispatch` 選擇）

1. **`occt8-source`（預設）**：
   - 使用 `Dockerfile.occt8`（鎖死 `emscripten/emsdk:6.0.1`、`OCCT_TAG=V8_0_2`、`exnref` 例外模式）從原始碼編譯靜態庫並透過 `opencascade.js` (`pull/301/head`) 產生綁定。
2. **`prebuilt-image`（舊版 7.6.2 回退）**：
   - 保留 `donalffons/opencascade.js:2.0.0-beta.b5ff984` 預建映像路徑供緊急對照。

## 下載 Artifact 後如何合入開發測試

1. 至 GitHub Repository → **Actions** → **Build Custom OCCT WASM** 下載 Artifact `custom-occt-wasm-bundle.zip`。
2. 解壓後先對比 `opencascade.wasm.d.ts` 與 `build-report.json`（含 Emscripten 版本、`exnref` 模式與相對 `17.71 MB` 基線增減量），確認符號齊全且通過預算守衛後，再將 `occ/` 內容替換至 `FreeWebCad/public/occ/`（並刪除任何殘留舊分塊）。
