/**
 * Task 3.11：Phase 1～3 維度二「前端語法與靜態架構」深度審計測試套件
 * File: FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts
 *
 * 審計維度：
 * 1. S-AUDIT-1: TypeScript Strict Mode、Zero-Any、禁用語法與動態程式碼執行審計
 * 2. S-AUDIT-2: 雙執行緒嚴格隔離、零拷貝 ArrayBuffer 傳輸與 Worker OCCTScope 生命週期審計
 * 3. S-AUDIT-3: Zustand + Immer 狀態契約、UI 空殼回護、React 生命週期與分層依賴審計
 * 4. S-AUDIT-4: Vite 正式打包、靜態模組有向圖循環依賴 (Circular Dependencies) 與 Chunk 輸出審計
 * 5. S-AUDIT-5: 統一問題登錄冊 (UNIFIED_FAILURE_REGISTER.md) 第二章 P13-SYNTAX-XX 同步審計
 *
 * 嚴格遵循 GEMINI.md 與 TESTING_CONSTITUTION.md 唯讀審計鐵律。
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

// 工作區路徑解析
const FREEWEBCAD_ROOT = path.resolve(__dirname, '../../../');
const SRC_DIR = path.join(FREEWEBCAD_ROOT, 'src');
const TSCONFIG_PATH = path.join(FREEWEBCAD_ROOT, 'tsconfig.json');
const VITE_CONFIG_PATH = path.join(FREEWEBCAD_ROOT, 'vite.config.ts');
const REGISTER_PATH = path.join(
  FREEWEBCAD_ROOT,
  'test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md'
);

/**
 * 遞迴走訪目錄提取指定副檔名檔案
 */
function walkFiles(dir: string, extensions: string[] = ['.ts', '.tsx']): string[] {
  const result: string[] = [];
  if (!fs.existsSync(dir)) return result;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'dist' && entry.name !== '__tests__') {
        result.push(...walkFiles(fullPath, extensions));
      }
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      result.push(fullPath);
    }
  }
  return result;
}

/**
 * 解析相對路徑用於斷言與日誌回報
 */
function toRelative(filePath: string): string {
  return path.relative(FREEWEBCAD_ROOT, filePath).replace(/\\/g, '/');
}

describe('Task 3.11 前端語法與靜態架構契約深度審計套件', () => {
  // =========================================================================
  // S-AUDIT-1: TypeScript Strict Mode、Zero-Any 與禁用語法
  // =========================================================================
  describe('1. S-AUDIT-1: TypeScript Strict Mode、Zero-Any 與禁用危險語法靜態掃描', () => {
    it('1.1 tsconfig.json 編譯器配置審計 (Strict Mode, Zero-Any & C++ 參考目錄排除)', () => {
      expect(fs.existsSync(TSCONFIG_PATH)).toBe(true);
      const raw = fs.readFileSync(TSCONFIG_PATH, 'utf8');
      const config = JSON.parse(raw);

      const opts = config.compilerOptions;
      expect(opts.strict).toBe(true);
      expect(opts.noImplicitAny).toBe(true);
      expect(opts.noUnusedLocals).toBe(true);
      expect(opts.noUnusedParameters).toBe(true);
      expect(opts.noFallthroughCasesInSwitch).toBe(true);

      const excludes: string[] = config.exclude || [];
      expect(excludes.some((e) => e.includes('FreeCAD-main'))).toBe(true);
      expect(excludes.some((e) => e.includes('refs'))).toBe(true);
    });

    it('1.2 TypeScript AST 全量掃描：Zero-Any 鐵律與禁用型別抹除註解審計', () => {
      const srcFiles = walkFiles(SRC_DIR);
      expect(srcFiles.length).toBeGreaterThan(50);

      const violations: { file: string; line: number; type: string; code: string }[] = [];

      for (const filePath of srcFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);

        // 檢查 AST 節點
        const visit = (node: ts.Node) => {
          if (node.kind === ts.SyntaxKind.AnyKeyword) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
            violations.push({
              file: toRelative(filePath),
              line: line + 1,
              type: 'AnyKeyword',
              code: node.parent.getText(sf),
            });
          }
          ts.forEachChild(node, visit);
        };
        ts.forEachChild(sf, visit);

        // 檢查型別抑制註解
        const lines = content.split('\n');
        lines.forEach((l, idx) => {
          if (
            l.includes('@ts-ignore') ||
            l.includes('@ts-nocheck') ||
            l.includes('@ts-expect-error')
          ) {
            violations.push({
              file: toRelative(filePath),
              line: idx + 1,
              type: 'TypeSuppressionComment',
              code: l.trim(),
            });
          }
        });
      }

      // 嚴格斷言：正式業務代碼中 AnyKeyword 與 @ts-ignore 必須為 0
      expect(violations).toEqual([]);
    });

    it('1.3 禁用危險動態執行語法與腳本引擎審計 (eval, new Function, Pyodide) 與取證 P13-SYNTAX-06', () => {
      const srcFiles = walkFiles(SRC_DIR);
      const evalViolations: { file: string; line: number; code: string }[] = [];
      const newFunctionViolations: { file: string; line: number; code: string }[] = [];
      const pyodideViolations: { file: string; line: number; code: string }[] = [];

      for (const filePath of srcFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        const lines = content.split('\n');

        lines.forEach((l, idx) => {
          const trimmed = l.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;

          if (/\beval\s*\(/.test(l)) {
            evalViolations.push({ file: toRelative(filePath), line: idx + 1, code: trimmed });
          }
          if (/new\s+Function\s*\(/.test(l)) {
            newFunctionViolations.push({ file: toRelative(filePath), line: idx + 1, code: trimmed });
          }
          if (/pyodide/i.test(l)) {
            pyodideViolations.push({ file: toRelative(filePath), line: idx + 1, code: trimmed });
          }
        });
      }

      // 嚴格斷言：全庫絕對禁止 eval() 與 Pyodide
      expect(evalViolations).toEqual([]);
      expect(pyodideViolations).toEqual([]);

      // 硬斷言：P13-SYNTAX-06 已修復，全庫零 new Function 動態腳本注入，100% 符合 CSP 規範
      expect(newFunctionViolations).toEqual([]);
    });
  });

  // =========================================================================
  // S-AUDIT-2: 雙執行緒嚴格隔離與零拷貝傳輸契約 (鐵律三)
  // =========================================================================
  describe('2. S-AUDIT-2: 雙執行緒嚴格隔離與零拷貝傳輸契約審計 (鐵律三)', () => {
    it('2.1 主執行緒嚴格隔離審計：UI/Viewport/Store/IO/Utils 零 C++/WASM 核心引入', () => {
      const mainDirs = ['ui', 'viewport', 'store', 'io', 'utils'];
      const mainFiles: string[] = [];
      for (const d of mainDirs) {
        mainFiles.push(...walkFiles(path.join(SRC_DIR, d)));
      }

      const illegalImports: { file: string; line: number; module: string; elements?: string[] }[] = [];

      for (const filePath of mainFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);

        ts.forEachChild(sf, (node) => {
          if (ts.isImportDeclaration(node)) {
            const moduleName = (node.moduleSpecifier as ts.StringLiteral).text;
            if (moduleName.includes('opencascade') || moduleName.includes('planegcs')) {
              if (!node.importClause?.isTypeOnly) {
                const namedBindings = node.importClause?.namedBindings;
                if (namedBindings && ts.isNamedImports(namedBindings)) {
                  const nonType = namedBindings.elements.filter((e) => !e.isTypeOnly);
                  if (nonType.length > 0) {
                    const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
                    illegalImports.push({
                      file: toRelative(filePath),
                      line: line + 1,
                      module: moduleName,
                      elements: nonType.map((e) => e.name.text),
                    });
                  }
                } else {
                  const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
                  illegalImports.push({
                    file: toRelative(filePath),
                    line: line + 1,
                    module: moduleName,
                  });
                }
              }
            }
          }
        });
      }

      // 嚴格斷言：主執行緒禁止以值形式引入 OCCT 或 PlaneGCS
      expect(illegalImports).toEqual([]);
    });

    it('2.2 Worker 零拷貝網格傳輸契約審計 (Comlink.transfer & ArrayBuffer ownership)', () => {
      const cadWorkerFile = path.join(SRC_DIR, 'workers/cad/cad.worker.ts');
      expect(fs.existsSync(cadWorkerFile)).toBe(true);

      const content = fs.readFileSync(cadWorkerFile, 'utf8');

      // 驗證 transferMeshPayload 與 transferMeshPayloads 定義
      expect(content).toContain('Comlink.transfer(payload, [');
      expect(content).toContain('payload.facePositions.buffer');
      expect(content).toContain('payload.faceIndices.buffer');
      expect(content).toContain('payload.faceNormals.buffer');
      expect(content).toContain('payload.edgePositions.buffer');
      expect(content).toContain('payload.vertexPositions.buffer');

      // 驗證所有回傳 TransferableMeshPayload 的 API 均經由 transfer 函式包裹
      expect(content).toContain('return transferMeshPayloads(payloads);');
      expect(content).toContain('return transferMeshPayload(payload);');
      expect(content).toContain('return transferMeshPayload(empty);');
    });

    it('2.3 Worker C++ 實例化生命週期審計：未受控 new oc.* 裸實例檢測與取證 P13-SYNTAX-01', () => {
      const workerFiles = walkFiles(path.join(SRC_DIR, 'workers'));
      const ocCalls: { file: string; line: number; code: string; isTracked: boolean }[] = [];

      for (const filePath of workerFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);

        const checkNode = (node: ts.Node) => {
          if (ts.isNewExpression(node)) {
            const expr = node.expression;
            let isOc = false;
            if (ts.isPropertyAccessExpression(expr)) {
              const exprText = expr.expression.getText(sf);
              if (exprText === 'oc' || exprText.startsWith('oc.')) {
                isOc = true;
              }
            }
            if (isOc) {
              // 檢查是否有 scope.track / this.scope.track 或 shapeRegistry 納管
              let isTracked = false;
              let current: ts.Node | undefined = node.parent;
              while (current && !ts.isStatement(current)) {
                if (ts.isCallExpression(current)) {
                  const callText = current.expression.getText(sf);
                  if (
                    callText.includes('track') ||
                    callText.includes('register') ||
                    callText.includes('Scope')
                  ) {
                    isTracked = true;
                    break;
                  }
                }
                current = current.parent;
              }

              const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
              ocCalls.push({
                file: toRelative(filePath),
                line: line + 1,
                code: node.getText(sf).split('\n')[0].substring(0, 80),
                isTracked,
              });
            }
          }
          ts.forEachChild(node, checkNode);
        };
        ts.forEachChild(sf, checkNode);
      }

      expect(ocCalls.length).toBeGreaterThan(50);
      const untracked = ocCalls.filter((c) => !c.isTracked);

      // 硬斷言：P13-SYNTAX-01 已修復，所有 Worker 內 new oc.* 實例化均納入 scope.track 追蹤
      expect(untracked).toEqual([]);
    });
  });

  // =========================================================================
  // S-AUDIT-3: Zustand + Immer 不可變契約與 UI ⇄ Store ⇄ Worker 完整性
  // =========================================================================
  describe('3. S-AUDIT-3: Zustand + Immer 狀態契約、UI 空殼回呼、React 生命週期與分層依賴審計', () => {
    it('3.1 CommandManager 頂部工具列空殼回呼與按鈕錯接審計與取證 P13-SYNTAX-03', () => {
      const cmPath = path.join(SRC_DIR, 'ui/CommandManager/CommandManager.tsx');
      expect(fs.existsSync(cmPath)).toBe(true);

      const content = fs.readFileSync(cmPath, 'utf8');
      const lines = content.split('\n');

      const noopButtons: { line: number; label: string }[] = [];
      let miswiredMate: { line: number; code: string } | null = null;

      lines.forEach((l, idx) => {
        if (l.includes('onClick={() => {}}')) {
          // 往前找 label
          let label = 'unknown';
          for (let j = idx - 1; j >= Math.max(0, idx - 5); j--) {
            const m = lines[j].match(/label="([^"]+)"/);
            if (m) {
              label = m[1];
              break;
            }
          }
          noopButtons.push({ line: idx + 1, label });
        }
        if (l.includes("handleOpenFeature('PAD', '裝配結合 (Mates)')")) {
          miswiredMate = { line: idx + 1, code: l.trim() };
        }
      });

      // 驗證 P13-SYNTAX-03 已修復：ASSEMBLY / EVALUATE 分頁空殼 onClick 與 Mates 錯接 PAD 已全數消除，且拆分至獨立 Ribbon
      expect(noopButtons.length).toBe(0);
      expect(miswiredMate).toBeNull();
      expect(content).toContain('<AssemblyRibbon />');
      expect(content).toContain('<EvaluateRibbon />');
    });

    it('3.2 HeadsUpViewToolbar 懸浮工具列空殼按鈕審計與取證 P13-SYNTAX-04', () => {
      const toolbarPath = path.join(SRC_DIR, 'viewport/HeadsUpViewToolbar.tsx');
      expect(fs.existsSync(toolbarPath)).toBe(true);

      const content = fs.readFileSync(toolbarPath, 'utf8');
      const lines = content.split('\n');

      const noopItems: { line: number; title: string }[] = [];
      lines.forEach((l, idx) => {
        if (l.includes('onClick={() => {}}')) {
          let title = 'unknown';
          for (let j = idx - 1; j >= Math.max(0, idx - 5); j--) {
            const m = lines[j].match(/title="([^"]+)"/);
            if (m) {
              title = m[1];
              break;
            }
          }
          noopItems.push({ line: idx + 1, title });
        }
      });

      // 驗證 P13-SYNTAX-04 已修復：HeadsUpViewToolbar 零空殼按鈕，視角方位、剖面與顯隱全數接線
      expect(noopItems.length).toBe(0);
      expect(content).toContain('toggleOrientationDialog');
      expect(content).toContain('toggleSectionView');
      expect(content).toContain('toggleVisibleItem');
    });

    it('3.3 2D 草圖面板 React Lifecycle 審計：無依賴陣列 useEffect 效能退化與取證 P13-SYNTAX-05', () => {
      const panelFiles = walkFiles(path.join(SRC_DIR, 'ui/LeftPanel'));
      const missingDeps: { file: string; line: number }[] = [];

      for (const filePath of panelFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);

        const checkNode = (node: ts.Node) => {
          if (ts.isCallExpression(node)) {
            const exprText = node.expression.getText(sf);
            if (exprText === 'useEffect' || exprText === 'useLayoutEffect') {
              if (node.arguments.length === 1) {
                const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
                missingDeps.push({
                  file: toRelative(filePath),
                  line: line + 1,
                });
              }
            }
          }
          ts.forEachChild(node, checkNode);
        };
        ts.forEachChild(sf, checkNode);
      }

      // 驗證 P13-SYNTAX-05 已修復：5 個 2D 草圖修改面板 useEffect 依賴項已全數補齊
      expect(missingDeps.length).toBe(0);
    });

    it('3.4 架構分層倒置審計：Store 對 Viewport Tools 反向依賴與取證 P13-SYNTAX-07', () => {
      const sketchStorePath = path.join(SRC_DIR, 'store/useSketchStore.ts');
      expect(fs.existsSync(sketchStorePath)).toBe(true);

      const content = fs.readFileSync(sketchStorePath, 'utf8');
      const sf = ts.createSourceFile(sketchStorePath, content, ts.ScriptTarget.Latest, true);

      const invertedImports: { line: number; importPath: string }[] = [];
      for (const statement of sf.statements) {
        if (ts.isImportDeclaration(statement)) {
          const modSpec = (statement.moduleSpecifier as ts.StringLiteral).text;
          if (modSpec.includes('../viewport/')) {
            const { line } = sf.getLineAndCharacterOfPosition(statement.getStart());
            invertedImports.push({ line: line + 1, importPath: modSpec });
          }
        }
      }

      // 驗證 P13-SYNTAX-07 已修復：Store 狀態層零反向依賴 Viewport Tools，演算法已抽離至 utils/sketchTransformUtils
      expect(invertedImports.length).toBe(0);
      expect(content).toContain("from '../utils/sketchTransformUtils'");
    });

    it('3.5 ConfirmationCorner 與 2D 草圖修改工具委派斷裂審計與驗證 P13-SYNTAX-08', () => {
      const cornerPath = path.join(SRC_DIR, 'viewport/ConfirmationCorner.tsx');
      expect(fs.existsSync(cornerPath)).toBe(true);

      const content = fs.readFileSync(cornerPath, 'utf8');

      // 驗證 P13-SYNTAX-08 已修復：handleConfirm 優先委派至次級工具回呼
      expect(content).toContain('hasSecondaryToolCallbacks');
      expect(content).toContain('triggerSecondaryToolConfirm();');
      expect(content).toContain('confirmationCornerPos');
    });
  });

  // =========================================================================
  // S-AUDIT-4: Vite 正式打包、模組循環依賴與分塊審計
  // =========================================================================
  describe('4. S-AUDIT-4: Vite 正式打包、模組循環依賴與分塊審計', () => {
    it('4.1 vite.config.ts 打包隔離與配置審計', () => {
      expect(fs.existsSync(VITE_CONFIG_PATH)).toBe(true);
      const content = fs.readFileSync(VITE_CONFIG_PATH, 'utf8');

      // 驗證 worker 格式為 es
      expect(content).toContain("format: 'es'");

      // 驗證 server.watch.ignored 正確排除 C++ 目錄
      expect(content).toContain('**/FreeCAD-main/**');
      expect(content).toContain('**/refs/**');

      // 驗證 optimizeDeps.exclude 正確排除 C++ 目錄
      expect(content).toContain("'FreeCAD-main'");
      expect(content).toContain("'refs'");

      // 驗證 manualChunks 分塊策略
      expect(content).toContain('vendor-three');
      expect(content).toContain('vendor-react');
      expect(content).toContain('vendor-state');
    });

    it('4.2 靜態模組有向圖建構與跨層循環依賴檢測與取證 P13-SYNTAX-02', () => {
      const allFiles = walkFiles(SRC_DIR);
      const graph = new Map<string, Set<string>>();

      const resolveImport = (importPath: string, currentFile: string): string | null => {
        if (!importPath.startsWith('.')) return null;
        const currentDir = path.dirname(currentFile);
        const resolvedBase = path.resolve(currentDir, importPath);

        const candidates = [
          resolvedBase + '.ts',
          resolvedBase + '.tsx',
          resolvedBase + '.d.ts',
          path.join(resolvedBase, 'index.ts'),
          path.join(resolvedBase, 'index.tsx'),
          resolvedBase,
        ];

        for (const c of candidates) {
          if (fs.existsSync(c) && fs.statSync(c).isFile()) {
            return c;
          }
        }
        return null;
      };

      for (const filePath of allFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
        const neighbors = new Set<string>();

        ts.forEachChild(sf, (node) => {
          if (ts.isImportDeclaration(node)) {
            if (node.importClause?.isTypeOnly) return;
            const spec = (node.moduleSpecifier as ts.StringLiteral).text;
            const target = resolveImport(spec, filePath);
            if (target && target.startsWith(SRC_DIR)) {
              neighbors.add(target);
            }
          }
        });

        graph.set(filePath, neighbors);
      }

      // DFS 尋找環
      const cycles: string[][] = [];
      const visited = new Set<string>();
      const stack: string[] = [];
      const inStack = new Set<string>();

      const dfs = (node: string) => {
        visited.add(node);
        stack.push(node);
        inStack.add(node);

        const neighbors = graph.get(node) || new Set();
        for (const n of neighbors) {
          if (!visited.has(n)) {
            dfs(n);
          } else if (inStack.has(n)) {
            const startIdx = stack.indexOf(n);
            const cyclePath = stack.slice(startIdx).map(toRelative);
            cyclePath.push(toRelative(n));
            cycles.push(cyclePath);
          }
        }

        stack.pop();
        inStack.delete(node);
      };

      for (const node of graph.keys()) {
        if (!visited.has(node)) {
          dfs(node);
        }
      }

      // 驗證 P13-SYNTAX-02 已修復：features.ts 與 sketchPlaneMath.ts 間循環依賴已徹底消除，模組有向圖無非型別循環
      const cycleStrings = cycles.map((c) => c.join(' -> '));
      const hasSketchPlaneCycle = cycleStrings.some(
        (c) => c.includes('features.ts') && c.includes('sketchPlaneMath.ts')
      );
      expect(hasSketchPlaneCycle).toBe(false);
      expect(cycles.length).toBe(0);
    });

    it('4.3 Vite 正式環境打包產物與 Chunk 分塊指標審計', () => {
      const distDir = path.join(FREEWEBCAD_ROOT, 'dist');
      expect(fs.existsSync(distDir)).toBe(true);

      const assetsDir = path.join(distDir, 'assets');
      expect(fs.existsSync(assetsDir)).toBe(true);

      const assetFiles = fs.readdirSync(assetsDir);

      // 驗證 Worker 獨立分塊輸出
      const hasCadWorker = assetFiles.some((f) => f.startsWith('cad.worker-') && f.endsWith('.js'));
      const hasSketchWorker = assetFiles.some(
        (f) => f.startsWith('sketch.worker-') && f.endsWith('.js')
      );
      expect(hasCadWorker).toBe(true);
      expect(hasSketchWorker).toBe(true);

      // 驗證 Vendor 分塊
      const hasThreeVendor = assetFiles.some((f) => f.startsWith('vendor-three-'));
      const hasReactVendor = assetFiles.some((f) => f.startsWith('vendor-react-'));
      expect(hasThreeVendor).toBe(true);
      expect(hasReactVendor).toBe(true);
    });
  });

  // =========================================================================
  // S-AUDIT-5: 統一問題登錄冊 (UNIFIED_FAILURE_REGISTER.md) 第二章同步檢驗
  // =========================================================================
  describe('5. S-AUDIT-5: 統一問題登錄冊 (UNIFIED_FAILURE_REGISTER.md) 第二章同步檢驗', () => {
    it('5.1 驗證 UNIFIED_FAILURE_REGISTER.md 第二章 P13-SYNTAX-01 ～ P13-SYNTAX-08 全量完備登錄', () => {
      expect(fs.existsSync(REGISTER_PATH)).toBe(true);
      const content = fs.readFileSync(REGISTER_PATH, 'utf8');

      const expectedIds = [
        'P13-SYNTAX-01',
        'P13-SYNTAX-02',
        'P13-SYNTAX-03',
        'P13-SYNTAX-04',
        'P13-SYNTAX-05',
        'P13-SYNTAX-06',
        'P13-SYNTAX-07',
        'P13-SYNTAX-08',
      ];

      for (const id of expectedIds) {
        expect(content).toContain(id);
      }

      // 驗證統計總表中 Task 3.11 狀態為 COMPLETED
      expect(content).toContain('| **Task 3.11** | **2. 前端語法**');
      expect(content).toContain('`COMPLETED`');
    });
  });
});
