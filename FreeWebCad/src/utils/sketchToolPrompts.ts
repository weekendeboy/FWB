/**
 * 統一草圖工具提示字典與狀態訊息優先級工具
 * File: FreeWebCad/src/utils/sketchToolPrompts.ts
 */

export type StatusSeverity = 'info' | 'warning' | 'error';

export interface StatusGuardState {
  currentSeverity: StatusSeverity;
  lockedUntilMs: number;
  activeSketchId: string | null;
}

const INIT_MESSAGE_PATTERNS = [
  '幾何核心已就緒',
  '載入 WASM',
  '正在初始化',
  '幾何核心待命',
];

export function isInitStatusMessage(msg: string): boolean {
  return INIT_MESSAGE_PATTERNS.some((pattern) => msg.includes(pattern));
}

/**
 * 判斷新進的狀態訊息是否允許覆蓋目前顯示中的訊息。
 * - 草圖模式下忽略核心初始化訊息
 * - 警告／錯誤訊息在鎖定視窗內不被一般 info 訊息覆蓋
 */
export function shouldApplyStatusMessage(
  state: StatusGuardState,
  msg: string,
  nextSeverity: StatusSeverity,
  nowMs: number
): boolean {
  if (state.activeSketchId !== null && isInitStatusMessage(msg)) {
    return false;
  }
  if (
    nextSeverity === 'info' &&
    (state.currentSeverity === 'warning' || state.currentSeverity === 'error') &&
    nowMs < state.lockedUntilMs
  ) {
    return false;
  }
  return true;
}

const TOUCH_TOOL_PROMPTS: Record<string, string> = {
  SELECT: '選取模式：點選圖元編輯；拖曳圓邊可移動，拖曳圓周把手改半徑',
  LINE: '直線：點選起點與終點（連續點選自動接合）',
  RECT: '邊角矩形：拖曳並放開立即完成，或點選兩個對角點',
  RECT_CENTER: '中心矩形：由中心向外拖曳並放開立即完成，或點選兩點',
  RECT_3POINT: '三點矩形：依序點選底邊兩點與高度點',
  RECT_PARALLELOGRAM: '平行四邊形：依序點選底邊兩點與斜邊方向點',
  CIRCLE: '圓心圓：拖曳並放開立即完成，或先點圓心再點圓周',
  CIRCLE_3POINT: '三點圓：依序點選圓周上三個點',
  ARC: '圓弧：依序點選定義點以建立圓弧',
  ELLIPSE: '橢圓：依序點選中心、長軸端點與短軸端點',
  ARC_OF_ELLIPSE: '部分橢圓弧：依序點選中心、長短軸與起訖角',
  PARABOLA: '拋物線：依序點選頂點、焦點與開口範圍',
  BSPLINE: 'B-Spline 曲線：連續點選控制點後按「完成線段」結束',
  POLYGON: '正多邊形：點選中心並向外拖曳，可於左側屬性面板調整邊數',
  SLOT: '槽口：依序點選中心點與槽寬半徑',
  POINT: '草圖點：點選畫布建立參考點',
  TEXT: '草圖文字：於左側屬性面板輸入文字後點選畫布放置',
  SMART_DIMENSION: '智慧型尺寸：點選線段／圓或兩點後，再點空白處放置並輸入數值',
  TRIM: '剪裁圖元：手指劃過欲修剪線段，或單擊修剪至最近交點',
  EXTEND: '延伸邊線：點選線段或圓弧端點延伸至鄰近邊界',
  SPLIT: '分割邊線：點選線段或圓弧上欲切斷的位置',
  FILLET: '草圖圓角：點選兩相鄰線段或角隅建立圓角',
  CHAMFER: '草圖倒角：點選兩相鄰線段或角隅建立倒角',
  CONVERT: '轉換實體圖元：點選 3D 邊線、平面或其他草圖進行投影',
  OFFSET: '等距圖元：點選線段、圓弧或封閉輪廓進行偏移',
  MIRROR: '鏡射圖元：於左側屬性面板指定圖元與對稱軸',
  PATTERN: '草圖陣列：於左側屬性面板設定線性或環狀陣列參數',
  MOVE: '移動圖元：於左側屬性面板設定平移位移量',
  ROTATE: '旋轉圖元：於左側屬性面板設定中心點與角度',
  SCALE: '縮放圖元：於左側屬性面板設定基準點與倍率',
  JOIN: '合併端點：選取兩圖元或兩相鄰端點以建立重合約束',
};

const DESKTOP_TOOL_PROMPTS: Record<string, string> = {
  ...TOUCH_TOOL_PROMPTS,
  RECT: '邊角矩形：拖曳放開或依序點擊兩對角點建立矩形',
  RECT_CENTER: '中心矩形：拖曳放開或先點中心再點邊界建立矩形',
  CIRCLE: '圓心圓：拖曳放開或先點圓心再點圓周建立圓形',
  TRIM: '剪裁圖元：按住劃過欲修剪之實體線段 (Power Trim)，或單擊修剪至最近交點',
  SMART_DIMENSION: '智慧型尺寸：點選線段、圓弧或兩點後，移動游標並點擊空白處放置',
};

export interface SketchPromptOptions {
  isTouch: boolean;
  rectMode?: string;
  circleMode?: string;
}

export function getSketchToolPrompt(
  tool: string | null,
  options: SketchPromptOptions
): string {
  const dict = options.isTouch ? TOUCH_TOOL_PROMPTS : DESKTOP_TOOL_PROMPTS;
  if (!tool) return dict.SELECT;
  if (tool === 'RECT') {
    if (options.rectMode === 'CENTER') return dict.RECT_CENTER;
    if (options.rectMode === '3POINT') return dict.RECT_3POINT;
    if (options.rectMode === 'PARALLELOGRAM') return dict.RECT_PARALLELOGRAM;
    return dict.RECT;
  }
  if (tool === 'CIRCLE' && options.circleMode === '3POINT') {
    return dict.CIRCLE_3POINT;
  }
  return dict[tool] ?? `已切換工具：${tool}`;
}

export function getDimensionPlacementPrompt(
  kind: 'PARALLEL_LINES' | 'ANGLE' | 'TWO_CIRCLES' | 'DIRECTIONAL' | 'SINGLE',
  isTouch: boolean,
  dist?: number
): string {
  if (kind === 'PARALLEL_LINES') {
    const dStr = dist !== undefined ? ` (${dist.toFixed(2)} mm)` : '';
    return isTouch
      ? `智慧型尺寸：兩平行線距離${dStr}，拖移或點選空白處放置標註`
      : `智慧型尺寸：兩平行線距離${dStr}，移動游標並點擊空白處確認放置`;
  }
  if (kind === 'ANGLE') {
    return isTouch
      ? '智慧型尺寸：點選欲顯示角度標註的位置放置'
      : '智慧型尺寸：移動游標調整角度標註位置，點擊空白處確認放置';
  }
  if (kind === 'TWO_CIRCLES') {
    return isTouch
      ? '智慧型尺寸：兩圓／弧間距離，點選空白處放置標註'
      : '智慧型尺寸：兩圓／弧間距離，移動游標調整位置並點擊空白處確認放置';
  }
  if (kind === 'DIRECTIONAL') {
    return isTouch
      ? '智慧型尺寸：點選欲放置方向的位置確認水平／垂直／對齊尺寸'
      : '智慧型尺寸：移動游標決定水平／垂直／對齊方向，點擊空白處確認放置';
  }
  return isTouch
    ? '智慧型尺寸：點選空白處放置標註並輸入數值'
    : '智慧型尺寸：移動游標調整標註位置，再次點擊空白處確認放置';
}
