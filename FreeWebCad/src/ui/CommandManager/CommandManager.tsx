import React from 'react';
import {
  CadBrandIcon,
  FileNewCadIcon,
  FileOpenCadIcon,
  FileExportCadIcon,
  SketchDrawIcon,
  PadBossIcon,
  PocketCutIcon,
  HoleWizardIcon,
  RevolveBossIcon,
  RevolveCutIcon,
  SweepBossIcon,
  SweepCutIcon,
  LoftBossIcon,
  LoftCutIcon,
  Fillet3DIcon,
  Chamfer3DIcon,
  Shell3DIcon,
  Draft3DIcon,
  Rib3DIcon,
  Boolean3DIcon,
  SplitBodyIcon,
  WrapEmbossIcon,
  LinearPattern3DIcon,
  CircularPattern3DIcon,
  Mirror3DIcon,
  MoveBodyIcon,
  DatumPlaneIcon,
  DatumAxisIcon,
  DatumPointIcon,
  CoordSystemIcon,
  HelixCurveIcon,
  SpiralCurveIcon,
  ProjectedCurveIcon,
} from '../../components/icons/CadIcons';
import { useUIStore, RibbonTab } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { FeatureType } from '../../types/features';
import { SketchRibbon, tryStartSketch } from './SketchRibbon';
import { SurfaceRibbon } from './SurfaceRibbon';
import { AssemblyRibbon } from './AssemblyRibbon';
import { EvaluateRibbon } from './EvaluateRibbon';

interface RibbonButtonProps {
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  badge?: string;
}

const RibbonButton: React.FC<RibbonButtonProps> = ({
  label,
  icon,
  active = false,
  disabled = false,
  onClick,
  badge,
}) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className={`flex flex-col items-center justify-center px-2 py-1 min-w-[54px] h-[60px] rounded transition-colors text-xs select-none relative ${
      disabled
        ? 'opacity-40 cursor-not-allowed text-slate-400'
        : active
        ? 'bg-blue-600/30 text-blue-300 border border-blue-500/50 hover:bg-blue-600/40'
        : 'text-slate-300 hover:bg-slate-700/60 hover:text-white'
    }`}
    title={label}
  >
    <div className="w-6 h-6 flex items-center justify-center mb-1">{icon}</div>
    <span className="leading-tight text-[11px] text-center font-medium line-clamp-1">
      {label}
    </span>
    {badge && (
      <span className="absolute top-0.5 right-0.5 text-[9px] bg-blue-500 text-white px-1 rounded-full font-bold">
        {badge}
      </span>
    )}
  </button>
);

const RibbonDivider: React.FC = () => (
  <div className="w-[1px] h-10 bg-slate-700/80 my-auto mx-1" />
);

export const CommandManager: React.FC = () => {
  const { activeRibbonTab, setActiveRibbonTab, openPropertyManager, closePropertyManager, openDialog, setStatusMessage } = useUIStore();
  const { document, createNewDocument } = useCadStore();

  const handleNewDocument = () => {
    if (useSketchStore.getState().isSketching) {
      useSketchStore.getState().exitSketch();
    }
    if (useUIStore.getState().activePropertyManager) {
      closePropertyManager();
    }
    createNewDocument('Part1');
    setStatusMessage('已建立新零件文件 (Part1)');
  };

  const handleOpenFeature = async (
    type: FeatureType,
    title: string,
    data?: Record<string, unknown>
  ) => {
    if (useSketchStore.getState().isSketching) {
      await useSketchStore.getState().confirmSketch();
    }
    if (
      type === 'THICK_SOLID' ||
      type === 'MIRRORED' ||
      type === 'DRAFT' ||
      type === 'SPLIT_BODY' ||
      type === 'EMBOSS_WRAP'
    ) {
      useCadStore.getState().setSelectionMode('FACE');
    }
    openPropertyManager({
      title,
      featureType: type,
      data,
    });
  };

  return (
    <header className="w-full bg-slate-800 border-b border-slate-700 flex flex-col z-20 shrink-0 shadow-md">
      {/* 頂層選單與 Ribbon 分頁標籤列 */}
      <div className="flex items-center justify-between px-3 h-8 bg-slate-900 border-b border-slate-700/80 text-xs">
        <div className="flex items-center space-x-1">
          <div className="font-bold text-blue-400 mr-3 flex items-center gap-1.5 tracking-wider">
            <CadBrandIcon className="w-4 h-4" />
            <span>FreeWebCad</span>
          </div>

          <div className="flex space-x-0.5 ml-2">
            {(
              [
                { id: 'FEATURES', label: '特徵 (Features)' },
                { id: 'SKETCH', label: '草圖 (Sketch)' },
                { id: 'SURFACES', label: '曲面 (Surfaces)' },
                { id: 'ASSEMBLY', label: '組裝件 (Assembly)' },
                { id: 'EVALUATE', label: '評估 (Evaluate)' },
              ] as { id: RibbonTab; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveRibbonTab(tab.id)}
                className={`px-3 py-1 text-xs font-medium rounded-t transition-colors ${
                  activeRibbonTab === tab.id
                    ? 'bg-slate-800 text-blue-300 border-t-2 border-blue-500 font-semibold shadow-inner'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* 檔案與系統快捷指示 */}
        <div className="flex items-center space-x-2 text-slate-400 text-xs">
          <button
            type="button"
            data-testid="btn-new-document"
            onClick={handleNewDocument}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 transition-colors"
            title="新建零件文件 (Ctrl+N)"
          >
            <FileNewCadIcon className="w-3.5 h-3.5" />
            <span>新建</span>
          </button>
          <button
            type="button"
            onClick={() => openDialog('OPEN_FILE')}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 transition-colors"
            title="開啟檔案 (Ctrl+O)"
          >
            <FileOpenCadIcon className="w-3.5 h-3.5" />
            <span>開啟</span>
          </button>
          <button
            type="button"
            onClick={() => openDialog('EXPORT')}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 transition-colors"
            title="匯出模型"
          >
            <FileExportCadIcon className="w-3.5 h-3.5" />
            <span>匯出</span>
          </button>
          <span className="text-[11px] bg-slate-800 px-2 py-0.5 rounded border border-slate-700">
            {document?.name || '未命名零件'}
          </span>
          <span className="text-emerald-400 text-[11px] flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block"></span>
            WASM B-Rep
          </span>
        </div>
      </div>

      {/* 動態 Ribbon 工具列 */}
      <div className="flex items-center h-[68px] px-2 bg-slate-800/95 overflow-x-auto gap-0.5">
        {activeRibbonTab === 'FEATURES' && (
          <>
            <RibbonButton
              label="草圖繪製"
              icon={<SketchDrawIcon className="w-6 h-6" />}
              onClick={() => {
                setActiveRibbonTab('SKETCH');
                tryStartSketch('SELECT');
              }}
            />
            <RibbonDivider />
            <RibbonButton
              label="伸長填料"
              icon={<PadBossIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('PAD', '伸長填料 (Pad)')}
            />
            <RibbonButton
              label="伸長除料"
              icon={<PocketCutIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('POCKET', '伸長除料 (Pocket)')}
            />
            <RibbonButton
              label="螺紋孔精靈"
              icon={<HoleWizardIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('HOLE', '螺紋孔精靈 (Hole Wizard)')}
            />
            <RibbonButton
              label="旋轉填料"
              icon={<RevolveBossIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('REVOLVE', '旋轉填料 (Revolve Boss)')}
            />
            <RibbonButton
              label="旋轉切除"
              icon={<RevolveCutIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('GROOVE', '旋轉切除 (Groove / Revolve Cut)')}
            />
            <RibbonButton
              label="掃掠填料"
              icon={<SweepBossIcon className="w-6 h-6" />}
              onClick={() =>
                handleOpenFeature('SWEEP', '掃掠填料 (Sweep Boss)', { operation: 'ADD' })
              }
            />
            <RibbonButton
              label="掃掠除料"
              icon={<SweepCutIcon className="w-6 h-6" />}
              onClick={() =>
                handleOpenFeature('SWEEP', '掃掠除料 (Sweep Cut)', { operation: 'SUBTRACT' })
              }
            />
            <RibbonButton
              label="放樣填料"
              icon={<LoftBossIcon className="w-6 h-6" />}
              onClick={() =>
                handleOpenFeature('LOFT', '放樣填料 (Loft Boss)', { operation: 'ADD' })
              }
            />
            <RibbonButton
              label="放樣除料"
              icon={<LoftCutIcon className="w-6 h-6" />}
              onClick={() =>
                handleOpenFeature('LOFT', '放樣除料 (Loft Cut)', { operation: 'SUBTRACT' })
              }
            />
            <RibbonDivider />
            <RibbonButton
              label="圓角"
              icon={<Fillet3DIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('FILLET', '圓角 (Fillet)')}
            />
            <RibbonButton
              label="倒角"
              icon={<Chamfer3DIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('CHAMFER', '倒角 (Chamfer)')}
            />
            <RibbonButton
              label="薄殼"
              icon={<Shell3DIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('THICK_SOLID', '薄殼 (Shell)')}
            />
            <RibbonButton
              label="拔模"
              icon={<Draft3DIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('DRAFT', '拔模 (Draft)')}
            />
            <RibbonButton
              label="加強肋"
              icon={<Rib3DIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('RIB', '加強肋 (Rib)')}
            />
            <RibbonButton
              label="布林組合"
              icon={<Boolean3DIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('BOOLEAN', '布林組合 (Boolean)')}
            />
            <RibbonButton
              label="分割"
              icon={<SplitBodyIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('SPLIT_BODY', '分割 (Split)')}
            />
            <RibbonButton
              label="包覆"
              icon={<WrapEmbossIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('EMBOSS_WRAP', '曲面包覆 (Wrap)')}
            />
            <RibbonDivider />
            <RibbonButton
              label="線性陣列"
              icon={<LinearPattern3DIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('LINEAR_PATTERN', '線性陣列 (Pattern)')}
            />
            <RibbonButton
              label="環狀陣列"
              icon={<CircularPattern3DIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('CIRCULAR_PATTERN', '環狀陣列 (Pattern)')}
            />
            <RibbonButton
              label="鏡射"
              icon={<Mirror3DIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('MIRRORED', '鏡射 (Mirror)')}
            />
            <RibbonButton
              label="移動/旋轉"
              icon={<MoveBodyIcon className="w-6 h-6" />}
              onClick={() => handleOpenFeature('MOVE_BODY', '移動/旋轉實體 (Move / Transform)')}
            />
            <RibbonDivider />
            <div
              className="flex items-center gap-0.5"
              role="group"
              aria-label="參考幾何 (Reference Geometry)"
            >
              <RibbonButton
                label="基準面"
                icon={<DatumPlaneIcon className="w-6 h-6" />}
                onClick={() => handleOpenFeature('DATUM_PLANE', '基準面 (Datum Plane)')}
              />
              <RibbonButton
                label="基準軸"
                icon={<DatumAxisIcon className="w-6 h-6" />}
                onClick={() => handleOpenFeature('DATUM_LINE', '基準軸 (Datum Axis)')}
              />
              <RibbonButton
                label="基準點"
                icon={<DatumPointIcon className="w-6 h-6" />}
                onClick={() => handleOpenFeature('DATUM_POINT', '基準點 (Datum Point)')}
              />
              <RibbonButton
                label="座標系"
                icon={<CoordSystemIcon className="w-6 h-6" />}
                onClick={() => handleOpenFeature('COORDINATE_SYSTEM', '局部座標系 (Coordinate System)')}
              />
              <RibbonButton
                label="螺旋曲線"
                icon={<HelixCurveIcon className="w-6 h-6" />}
                onClick={() => handleOpenFeature('HELIX', '3D 螺旋曲線 (Helix Curve)')}
              />
              <RibbonButton
                label="平面蝸線"
                icon={<SpiralCurveIcon className="w-6 h-6" />}
                onClick={() => handleOpenFeature('SPIRAL', '平面蝸線 (Planar Spiral)')}
              />
              <RibbonButton
                label="投影曲線"
                icon={<ProjectedCurveIcon className="w-6 h-6" />}
                onClick={() => handleOpenFeature('PROJECTED_CURVE', '3D 投影曲線 (Projected Curve)')}
              />
            </div>
          </>
        )}

        {activeRibbonTab === 'SKETCH' && <SketchRibbon />}

        {activeRibbonTab === 'SURFACES' && <SurfaceRibbon />}

        {activeRibbonTab === 'ASSEMBLY' && <AssemblyRibbon />}

        {activeRibbonTab === 'EVALUATE' && <EvaluateRibbon />}
      </div>
    </header>
  );
};
