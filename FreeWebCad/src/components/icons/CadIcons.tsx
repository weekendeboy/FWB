/**
 * FreeWebCad 客製等角雙色 CAD SVG 圖示系統 (24x24 viewBox)
 *
 * 色彩語意規範：
 * - 長料特徵（伸長填料 / 旋轉填料 / 掃出 / 疊層）：琥珀金 (#F59E0B / #FCD34D) 實心立體幾何 + 生長箭頭
 * - 除料特徵（伸長除料 / 旋轉切除 / 掃出除料 / 疊層除料 / 孔）：半透明藍灰塊體 + 珊瑚紅 (#EF4444) 挖空凹槽 + 切除箭頭
 * - 工程修飾與特徵操作（圓角 / 倒角 / 薄殼 / 拔模 / 肋 / 陣列 / 鏡射 / 布林）：藍灰基材 + 亮青色 (#38BDF8) 高亮邊/面
 * - 曲面工具：半透明亮青色 (#38BDF8) 薄壁開放曲面片
 * - 草圖與視埠控制：高對比幾何線條 (#E2E8F0) + 翠綠控制點 (#34D399) + 立體視面高亮
 */

export type { CadIconProps } from './iconBase';
export { CAD_ICON_PALETTE, CadSvg, ControlDot } from './iconBase';
export * from './FeatureIcons';
export * from './SurfaceIcons';
export * from './SketchIcons';
export * from './AssemblyEvalViewIcons';
export * from './FeatureIconMapper';
