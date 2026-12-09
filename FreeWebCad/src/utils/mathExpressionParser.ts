/**
 * SolidWorks 風格智慧尺寸算式引擎 (Math Expression Engine)
 * File: FreeWebCad/src/utils/mathExpressionParser.ts
 *
 * 規格說明：
 * 1. 純 TypeScript 輕量無外部依賴、純安全算術表達式解析器 (嚴禁使用 eval / new Function)。
 * 2. 支援運算子：四則運算 (+, -, *, /)、冪次 (^)、正負單元號 (+, -)、括號優先級 (...)。
 * 3. 支援常用工程數學函式：sqrt, sin, cos, tan, abs。
 * 4. 支援常用數學常數：pi / PI (Math.PI), e / E (Math.E)。
 * 5. 支援工程單位字尾自動換算：
 *    - 長度：in (1 in = 25.4 mm), cm (10 mm), mm (1 mm), m (1000 mm)。
 *    - 角度：deg (角度轉弧度或度數), rad (弧度)。
 * 6. 完備防禦機制：除以零、負數平方根、非法字元、括號未對齊等回傳語法錯誤而不引發例外。
 */

import { MathExpressionResult, SketchConstraint } from '../types/sketch';

export type UnitType = 'mm' | 'deg';

interface Token {
  type:
    | 'NUMBER'
    | 'IDENT'
    | 'PLUS'
    | 'MINUS'
    | 'MUL'
    | 'DIV'
    | 'POW'
    | 'LPAREN'
    | 'RPAREN'
    | 'COMMA'
    | 'EOF';
  value?: string | number;
  pos: number;
}

const BUILTIN_FUNCTIONS = new Set([
  'sqrt',
  'sin',
  'cos',
  'tan',
  'abs',
  'asin',
  'acos',
  'atan',
  'min',
  'max',
]);

const BUILTIN_CONSTANTS = new Set(['pi', 'e']);

const UNIT_IDENTIFIERS = new Set([
  'in',
  'inch',
  'inches',
  'cm',
  'mm',
  'm',
  'ft',
  'feet',
  'foot',
  'deg',
  '度',
  'rad',
]);

export const RESERVED_IDENTIFIERS = new Set([
  ...BUILTIN_FUNCTIONS,
  ...BUILTIN_CONSTANTS,
  ...UNIT_IDENTIFIERS,
]);

class Lexer {
  private pos = 0;
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  tokenize(): { tokens: Token[]; error?: string } {
    const tokens: Token[] = [];

    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];

      // 跳過空白字元
      if (/\s/.test(ch)) {
        this.pos++;
        continue;
      }

      const currentPos = this.pos;

      // 數字 (支援整數、小數與科學記號，例如 10, 25.4, 1e-3)
      if (/[0-9]/.test(ch) || (ch === '.' && this.pos + 1 < this.text.length && /[0-9]/.test(this.text[this.pos + 1]))) {
        let numStr = '';
        let hasDot = false;
        let hasExp = false;

        while (this.pos < this.text.length) {
          const c = this.text[this.pos];
          if (/[0-9]/.test(c)) {
            numStr += c;
            this.pos++;
          } else if (c === '.' && !hasDot && !hasExp) {
            hasDot = true;
            numStr += c;
            this.pos++;
          } else if ((c === 'e' || c === 'E') && !hasExp) {
            hasExp = true;
            numStr += c;
            this.pos++;
            if (this.pos < this.text.length && (this.text[this.pos] === '+' || this.text[this.pos] === '-')) {
              numStr += this.text[this.pos];
              this.pos++;
            }
          } else {
            break;
          }
        }

        const numVal = parseFloat(numStr);
        if (isNaN(numVal)) {
          return { tokens: [], error: `無效的數值格式 "${numStr}" (位置: ${currentPos})` };
        }
        tokens.push({ type: 'NUMBER', value: numVal, pos: currentPos });
        continue;
      }

      // 識別碼 (函式名稱、常數、變數或單位字尾，保留原始大小寫供變數查表與錯誤提示)
      if (/[a-zA-Z_]/.test(ch)) {
        let ident = '';
        while (this.pos < this.text.length && /[a-zA-Z0-9_]/.test(this.text[this.pos])) {
          ident += this.text[this.pos];
          this.pos++;
        }
        tokens.push({ type: 'IDENT', value: ident, pos: currentPos });
        continue;
      }

      // 符號
      switch (ch) {
        case '+':
          tokens.push({ type: 'PLUS', pos: currentPos });
          this.pos++;
          break;
        case '-':
          tokens.push({ type: 'MINUS', pos: currentPos });
          this.pos++;
          break;
        case '*':
          tokens.push({ type: 'MUL', pos: currentPos });
          this.pos++;
          break;
        case '/':
          tokens.push({ type: 'DIV', pos: currentPos });
          this.pos++;
          break;
        case '^':
          tokens.push({ type: 'POW', pos: currentPos });
          this.pos++;
          break;
        case '(':
          tokens.push({ type: 'LPAREN', pos: currentPos });
          this.pos++;
          break;
        case ')':
          tokens.push({ type: 'RPAREN', pos: currentPos });
          this.pos++;
          break;
        case ',':
          tokens.push({ type: 'COMMA', pos: currentPos });
          this.pos++;
          break;
        default:
          return { tokens: [], error: `不支援的非法字元 "${ch}" (位置: ${currentPos})` };
      }
    }

    tokens.push({ type: 'EOF', pos: this.pos });
    return { tokens };
  }
}

class Parser {
  private tokens: Token[];
  private current = 0;
  private defaultUnit: UnitType;
  private variables: Record<string, number>;

  constructor(
    tokens: Token[],
    defaultUnit: UnitType = 'mm',
    variables?: Record<string, number>
  ) {
    this.tokens = tokens;
    this.defaultUnit = defaultUnit;
    this.variables = variables ?? {};
  }

  private peek(): Token {
    return this.tokens[this.current] || { type: 'EOF', pos: -1 };
  }

  private advance(): Token {
    const tok = this.peek();
    if (this.current < this.tokens.length) {
      this.current++;
    }
    return tok;
  }

  private match(...types: Token['type'][]): boolean {
    const next = this.peek();
    return types.includes(next.type);
  }

  private resolveVariable(name: string): number | undefined {
    if (Object.prototype.hasOwnProperty.call(this.variables, name)) {
      return this.variables[name];
    }
    const lower = name.toLowerCase();
    for (const key of Object.keys(this.variables)) {
      if (key.toLowerCase() === lower) {
        return this.variables[key];
      }
    }
    return undefined;
  }

  parse(): { value: number; error?: string } {
    try {
      if (this.peek().type === 'EOF') {
        return { value: 0, error: '算式不得為空' };
      }
      const val = this.expression();
      if (this.peek().type !== 'EOF') {
        const extra = this.peek();
        return { value: 0, error: `未預期的語法結尾 "${extra.value ?? extra.type}" (位置: ${extra.pos})` };
      }
      if (!isFinite(val) || isNaN(val)) {
        return { value: 0, error: '計算結果溢位或未定義' };
      }
      return { value: val };
    } catch (err: unknown) {
      return { value: 0, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // Expression -> Term (( '+' | '-' ) Term)*
  private expression(): number {
    let result = this.term();

    while (this.match('PLUS', 'MINUS')) {
      const op = this.advance().type;
      const right = this.term();
      if (op === 'PLUS') {
        result += right;
      } else {
        result -= right;
      }
    }

    return result;
  }

  // Term -> Exponent (( '*' | '/' ) Exponent)*
  private term(): number {
    let result = this.exponent();

    while (this.match('MUL', 'DIV')) {
      const op = this.advance().type;
      const right = this.exponent();
      if (op === 'MUL') {
        result *= right;
      } else {
        if (Math.abs(right) < 1e-15) {
          throw new Error('除以零錯誤 (Division by zero)');
        }
        result /= right;
      }
    }

    return result;
  }

  // Exponent -> Factor ( '^' Exponent )?  [右結合]
  private exponent(): number {
    const left = this.factor();

    if (this.match('POW')) {
      this.advance();
      const right = this.exponent();
      return Math.pow(left, right);
    }

    return left;
  }

  // Factor -> ( '+' | '-' ) Factor | Primary
  private factor(): number {
    if (this.match('PLUS')) {
      this.advance();
      return this.factor();
    }
    if (this.match('MINUS')) {
      this.advance();
      return -this.factor();
    }
    return this.primary();
  }

  // Primary -> (NUMBER | FunctionCall | '(' Expression ')' | CONSTANT | VARIABLE) Unit?
  private primary(): number {
    const tok = this.peek();

    let val: number;

    if (tok.type === 'NUMBER') {
      this.advance();
      val = tok.value as number;
    } else if (tok.type === 'LPAREN') {
      this.advance();
      val = this.expression();
      if (!this.match('RPAREN')) {
        throw new Error('缺少成對的閉合括號 ")"');
      }
      this.advance();
    } else if (tok.type === 'IDENT') {
      const rawName = String(tok.value ?? '');
      const lowerName = rawName.toLowerCase();

      // 檢查是否為數學常數
      if (lowerName === 'pi') {
        this.advance();
        val = Math.PI;
      } else if (lowerName === 'e') {
        this.advance();
        val = Math.E;
      } else if (BUILTIN_FUNCTIONS.has(lowerName)) {
        // 函式呼叫
        this.advance();
        if (!this.match('LPAREN')) {
          throw new Error(`函式 "${rawName}" 後方缺少引數括號 "("`);
        }
        this.advance();

        if (lowerName === 'min' || lowerName === 'max') {
          if (this.match('RPAREN')) {
            throw new Error(`函式 "${rawName}" 缺少引數`);
          }
          const args: number[] = [this.expression()];
          while (this.match('COMMA')) {
            this.advance();
            args.push(this.expression());
          }
          if (!this.match('RPAREN')) {
            throw new Error(`函式 "${rawName}" 缺少閉合括號 ")"`);
          }
          this.advance();
          if (args.length < 2) {
            throw new Error(`函式 "${rawName}" 至少需要 2 個引數`);
          }
          val = lowerName === 'min' ? Math.min(...args) : Math.max(...args);
        } else {
          const arg = this.expression();
          if (!this.match('RPAREN')) {
            throw new Error(`函式 "${rawName}" 缺少閉合括號 ")"`);
          }
          this.advance();

          switch (lowerName) {
            case 'sqrt':
              if (arg < 0) {
                throw new Error('平方根引數不得為負數');
              }
              val = Math.sqrt(arg);
              break;
            case 'sin':
              val = Math.sin(arg);
              break;
            case 'cos':
              val = Math.cos(arg);
              break;
            case 'tan':
              val = Math.tan(arg);
              break;
            case 'abs':
              val = Math.abs(arg);
              break;
            case 'asin':
              if (arg < -1 || arg > 1) {
                throw new Error('反弦函式 asin 引數必須介於 -1 與 1 之間');
              }
              val = Math.asin(arg);
              break;
            case 'acos':
              if (arg < -1 || arg > 1) {
                throw new Error('反餘弦函式 acos 引數必須介於 -1 與 1 之間');
              }
              val = Math.acos(arg);
              break;
            case 'atan':
              val = Math.atan(arg);
              break;
            default:
              throw new Error(`未知的函式 "${rawName}"`);
          }
        }
      } else {
        const resolvedVar = this.resolveVariable(rawName);
        if (resolvedVar !== undefined) {
          this.advance();
          val = resolvedVar;
        } else {
          throw new Error(`未知的參數變數 "${rawName}"`);
        }
      }
    } else {
      throw new Error(`語法錯誤：未預期的符號 "${tok.value ?? tok.type}" (位置: ${tok.pos})`);
    }

    // 檢查後續是否緊跟單位字尾 (例如 2 in, 10 cm, 1 m, 50 mm, 30 deg, 1 rad)
    if (this.peek().type === 'IDENT') {
      const unitName = String(this.peek().value ?? '').toLowerCase();
      const unitScale = this.getUnitScale(unitName);
      if (unitScale !== null) {
        this.advance();
        val *= unitScale;
      }
    }

    return val;
  }

  private getUnitScale(unit: string): number | null {
    if (this.defaultUnit === 'deg') {
      // 角度模式
      if (unit === 'deg' || unit === '度') return 1.0;
      if (unit === 'rad') return 180 / Math.PI;
      return null;
    }

    // 長度模式 (標準基準單位為 mm)
    switch (unit) {
      case 'in':
      case 'inch':
      case 'inches':
        return 25.4;
      case 'ft':
      case 'feet':
      case 'foot':
        return 304.8;
      case 'cm':
        return 10.0;
      case 'mm':
        return 1.0;
      case 'm':
        return 1000.0;
      case 'deg':
        // 當在長度模式或三角函式內部出現 deg 時，轉為弧度以利 Math.sin/cos/tan 正確計算
        return Math.PI / 180;
      case 'rad':
        return 1.0;
      default:
        return null;
    }
  }
}

/**
 * 判斷輸入字串是否屬於動態公式 (含有前導 = 號、變數名稱、函式或算術運算子)
 */
export function isFormulaExpression(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('=')) return true;
  // 若非純浮點數常數，即視為公式表達式
  return !/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(trimmed);
}

/**
 * 萃取表達式內引用的所有參數變數識別碼
 */
export function extractReferencedVariables(input: string): string[] {
  let trimmed = input.trim();
  if (trimmed.startsWith('=')) {
    trimmed = trimmed.slice(1).trim();
  }
  if (!trimmed) return [];

  const lexer = new Lexer(trimmed);
  const { tokens, error } = lexer.tokenize();
  if (error) return [];

  const refs: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type !== 'IDENT') continue;

    const rawName = String(tok.value ?? '');
    const lowerName = rawName.toLowerCase();

    // 排除常數與函式呼叫
    if (BUILTIN_CONSTANTS.has(lowerName) || BUILTIN_FUNCTIONS.has(lowerName)) {
      continue;
    }
    if (tokens[i + 1]?.type === 'LPAREN') {
      continue;
    }
    // 排除緊接在數值、右括號或變數後的單位字尾
    const prevType = i > 0 ? tokens[i - 1].type : null;
    if (
      (prevType === 'NUMBER' || prevType === 'RPAREN' || prevType === 'IDENT') &&
      UNIT_IDENTIFIERS.has(lowerName)
    ) {
      continue;
    }

    refs.push(rawName);
  }

  return refs;
}

/**
 * CAD 實體建模最小物理幾何容差門檻 (1e-6 mm) (P13-BOUND-05)
 * 任何小於此容差之微小非零數值將被視為潛在奇異退化幾何，提出警示或進行下限截斷
 */
export const CAD_MIN_GEOMETRIC_TOLERANCE = 1e-6;

export interface MathExpressionOptions {
  enforceMinTolerance?: boolean; // 若為 true，小於 1e-6 的非零數值將回傳 error 阻止輸入
  clampMinTolerance?: boolean;   // 若為 true，小於 1e-6 的非零數值將截斷至 1e-6
}

/**
 * 將數值截斷至 CAD 最小幾何容差 (1e-6 mm) 下限，防止極小退化幾何送入幾何核心
 */
export function clampToGeometricTolerance(val: number): number {
  if (val !== 0 && Math.abs(val) < CAD_MIN_GEOMETRIC_TOLERANCE) {
    return Math.sign(val) * CAD_MIN_GEOMETRIC_TOLERANCE;
  }
  return val;
}

/**
 * 算式解析主入口函式 (parseMathExpression)
 *
 * @param input 使用者鍵入之表達式字串 (如 "= Width * 2", "100/2", "2 in", "50 + sqrt(100)")
 * @param defaultUnit 預期單位 (預設為 'mm'，角度時傳入 'deg')
 * @param variables 選填，可用之參數變數映射表 (如 { Width: 100, d1: 50 })
 * @param options 選填，容差強制或截斷選項
 * @returns MathExpressionResult 契約物件
 */
export function parseMathExpression(
  input: string,
  defaultUnit: UnitType = 'mm',
  variables?: Record<string, number>,
  options?: MathExpressionOptions
): MathExpressionResult {
  let trimmed = input.trim();
  if (trimmed.startsWith('=')) {
    trimmed = trimmed.slice(1).trim();
  }
  if (!trimmed) {
    return { success: false, value: 0, error: '算式不得為空' };
  }

  const lexer = new Lexer(trimmed);
  const { tokens, error: lexError } = lexer.tokenize();
  if (lexError) {
    return { success: false, value: 0, error: lexError };
  }

  const parser = new Parser(tokens, defaultUnit, variables);
  const { value, error: parseError } = parser.parse();

  if (parseError) {
    return { success: false, value: 0, error: parseError };
  }

  // CAD 最小幾何容差下限檢驗與警示/截斷護欄 (P13-BOUND-05)
  let finalValue = value;
  let warning: string | undefined;

  if (defaultUnit !== 'deg' && finalValue !== 0 && Math.abs(finalValue) < CAD_MIN_GEOMETRIC_TOLERANCE) {
    if (options?.enforceMinTolerance) {
      return {
        success: false,
        value: 0,
        error: `尺寸小於 CAD 最小幾何容差 (${CAD_MIN_GEOMETRIC_TOLERANCE} mm)，請輸入有效尺寸`,
      };
    }
    if (options?.clampMinTolerance) {
      finalValue = Math.sign(finalValue) * CAD_MIN_GEOMETRIC_TOLERANCE;
    }
    warning = `尺寸小於 CAD 最小幾何容差 (${CAD_MIN_GEOMETRIC_TOLERANCE} mm)，請輸入有效尺寸`;
  }

  return { success: true, value: finalValue, warning };
}

/**
 * 建立參數變數依賴圖 (Dependency DAG) 並以拓撲順序求值，同時攔截循環參照 (Cycle Detection)
 *
 * @param rawExpressions 變數名稱對原始公式字串之映射表
 * @param externalContext 選填，外部常數或上游已求值之參數表
 * @param units 選填，各變數對應之預設單位 ('mm' | 'deg')
 */
export function evaluateVariableTable(
  rawExpressions: Record<string, string>,
  externalContext?: Record<string, number>,
  units?: Record<string, UnitType>
): { values: Record<string, number>; errors: Record<string, string> } {
  const values: Record<string, number> = {};
  const errors: Record<string, string> = {};
  const varNames = Object.keys(rawExpressions);

  // 建立大小寫精確與不分大小寫之正規鍵名對照表
  const canonicalKeyMap = new Map<string, string>();
  for (const name of varNames) {
    canonicalKeyMap.set(name, name);
    canonicalKeyMap.set(name.toLowerCase(), name);
  }

  // 建立每個變數的直接依賴清單 (Dependencies)
  const depsMap = new Map<string, string[]>();
  for (const name of varNames) {
    const refs = extractReferencedVariables(rawExpressions[name] ?? '');
    const resolvedDeps: string[] = [];
    for (const ref of refs) {
      const targetKey = canonicalKeyMap.get(ref) ?? canonicalKeyMap.get(ref.toLowerCase());
      if (targetKey && !resolvedDeps.includes(targetKey)) {
        resolvedDeps.push(targetKey);
      }
    }
    depsMap.set(name, resolvedDeps);
  }

  // DFS 狀態: 0 = UNVISITED, 1 = VISITING, 2 = VISITED
  const visitState = new Map<string, 0 | 1 | 2>();
  for (const name of varNames) {
    visitState.set(name, 0);
  }

  const activePath: string[] = [];

  const dfs = (node: string): void => {
    const currentState = visitState.get(node) ?? 0;
    if (currentState === 2) return;

    visitState.set(node, 1);
    activePath.push(node);

    const deps = depsMap.get(node) ?? [];
    for (const dep of deps) {
      const depState = visitState.get(dep) ?? 0;
      if (depState === 1) {
        // 偵測到循環依賴 (Cycle Detected)
        const cycleStartIdx = activePath.indexOf(dep);
        const cycleNodes = [...activePath.slice(cycleStartIdx), dep];
        const cycleMessage = `循環參照錯誤: ${cycleNodes.join(' -> ')}`;
        for (let i = cycleStartIdx; i < activePath.length; i++) {
          errors[activePath[i]] = cycleMessage;
        }
      } else if (depState === 0) {
        dfs(dep);
        if (errors[dep] && !errors[node]) {
          errors[node] = errors[dep];
        }
      } else if (depState === 2) {
        if (errors[dep] && !errors[node]) {
          errors[node] = errors[dep];
        }
      }
    }

    activePath.pop();
    visitState.set(node, 2);

    if (errors[node]) {
      return;
    }

    const combinedContext: Record<string, number> = {
      ...(externalContext ?? {}),
      ...values,
    };
    const unit = units?.[node] ?? 'mm';
    const evalRes = parseMathExpression(rawExpressions[node] ?? '', unit, combinedContext);
    if (evalRes.success) {
      values[node] = evalRes.value;
    } else {
      errors[node] = evalRes.error ?? '算式求值失敗';
    }
  };

  for (const name of varNames) {
    if ((visitState.get(name) ?? 0) === 0) {
      dfs(name);
    }
  }

  return { values, errors };
}

/**
 * 依據文件全域設計變數與草圖內已命名的約束，拓撲排序並同步重算所有具 expression 之約束數值
 */
export function syncSketchConstraintExpressions(
  constraints: Record<string, SketchConstraint>,
  globalVariables?: Record<
    string,
    {
      expression: string;
      value: number;
      unit?: 'mm' | 'deg';
      description?: string;
    }
  >
): { values: Record<string, number>; errors: Record<string, string>; updated: boolean } {
  const externalContext: Record<string, number> = {};

  if (globalVariables) {
    for (const [varName, varDef] of Object.entries(globalVariables)) {
      if (isFinite(varDef.value)) {
        externalContext[varName] = varDef.value;
      }
    }
  }

  const rawExpressions: Record<string, string> = {};
  const units: Record<string, UnitType> = {};
  const keyToConstraintIds: Record<string, string[]> = {};

  for (const c of Object.values(constraints)) {
    const hasExpr = Boolean(c.expression && c.expression.trim());
    if (hasExpr && c.expression) {
      const key = c.name?.trim() ? c.name.trim() : c.id;
      rawExpressions[key] = c.expression;
      units[key] = c.type === 'ANGLE' ? 'deg' : 'mm';
      if (!keyToConstraintIds[key]) {
        keyToConstraintIds[key] = [];
      }
      keyToConstraintIds[key].push(c.id);
    } else if (c.value !== undefined && isFinite(c.value)) {
      if (c.name?.trim()) {
        externalContext[c.name.trim()] = c.value;
      }
      externalContext[c.id] = c.value;
    }
  }

  if (Object.keys(rawExpressions).length === 0) {
    return { values: {}, errors: {}, updated: false };
  }

  const { values, errors } = evaluateVariableTable(rawExpressions, externalContext, units);
  let updated = false;

  for (const [key, val] of Object.entries(values)) {
    if (isFinite(val) && val > 0) {
      const targetIds = keyToConstraintIds[key] ?? [];
      for (const cId of targetIds) {
        const target = constraints[cId];
        if (target && target.value !== val) {
          target.value = val;
          updated = true;
        }
      }
    }
  }

  return { values, errors, updated };
}
