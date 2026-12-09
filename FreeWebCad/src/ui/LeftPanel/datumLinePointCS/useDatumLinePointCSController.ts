/**
 * SolidWorks 風格參考基準幾何屬性面板 (DatumLinePointCSPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/DatumLinePointCSPropertyManager.tsx
 *
 * 支援三大工程參考幾何：
 * 1. 基準軸 (DATUM_LINE)：TWO_POINTS / TWO_PLANES / CYLINDER_AXIS / POINT_NORMAL / EDGE
 * 2. 基準點 (DATUM_POINT)：COORDINATES / CENTER_OF_MASS / ON_CURVE_RATIO / THREE_PLANES / MIDPOINT
 * 3. 局部座標系 (COORDINATE_SYSTEM)：ORIGIN_AXES / OFFSET_EULER
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  FeatureNode,
  DatumPlaneFeature,
  DatumLineFeature,
  DatumLineMode,
  DatumPointFeature,
  DatumPointMode,
  DatumPointRef,
  CoordinateSystemFeature,
  CoordinateSystemMode,
} from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import { SelectionMode } from '../../../types/viewport';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { setDatumGeometryPreview } from '../../../viewport/scene/DatumGeometryRenderer';
import { DatumCategory, buildDatumCandidateFeature } from './datumFormatHelpers';
import { useDatumPreviewSync } from './useDatumPreviewSync';

export type DatumLinePointCSController = ReturnType<typeof useDatumLinePointCSController>;

export function useDatumLinePointCSController() {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedIds,
    selectedSubShapes,
    selectionMode,
    setSelectionMode,
    setSelectedSubShapes,
    addFeature,
    updateFeature,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const activeFeatures = useMemo<FeatureNode[]>(() => {
    if (!document) return [];
    const body = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return body?.features ?? [];
  }, [document]);

  const editingFeature = useMemo(() => {
    if (!editingFeatureId) return undefined;
    return activeFeatures.find((f) => f.id === editingFeatureId);
  }, [editingFeatureId, activeFeatures]);

  const initialCategory: DatumCategory =
    activePropertyManager?.featureType === 'DATUM_POINT' ||
    activePropertyManager?.featureType === 'COORDINATE_SYSTEM' ||
    activePropertyManager?.featureType === 'DATUM_LINE'
      ? activePropertyManager.featureType
      : 'DATUM_LINE';

  const [category, setCategory] = useState<DatumCategory>(initialCategory);

  useEffect(() => {
    if (
      activePropertyManager?.featureType === 'DATUM_LINE' ||
      activePropertyManager?.featureType === 'DATUM_POINT' ||
      activePropertyManager?.featureType === 'COORDINATE_SYSTEM'
    ) {
      setCategory(activePropertyManager.featureType);
    }
  }, [activePropertyManager?.featureType]);

  // 上游可用參考幾何清單
  const datumPlanes = useMemo(
    () =>
      activeFeatures.filter(
        (f): f is DatumPlaneFeature =>
          f.type === 'DATUM_PLANE' && !f.isSuppressed && f.id !== editingFeatureId
      ),
    [activeFeatures, editingFeatureId]
  );
  const datumPoints = useMemo(
    () =>
      activeFeatures.filter(
        (f): f is DatumPointFeature =>
          f.type === 'DATUM_POINT' && !f.isSuppressed && f.id !== editingFeatureId
      ),
    [activeFeatures, editingFeatureId]
  );
  const datumLines = useMemo(
    () =>
      activeFeatures.filter(
        (f): f is DatumLineFeature =>
          f.type === 'DATUM_LINE' && !f.isSuppressed && f.id !== editingFeatureId
      ),
    [activeFeatures, editingFeatureId]
  );
  const coordSystems = useMemo(
    () =>
      activeFeatures.filter(
        (f): f is CoordinateSystemFeature =>
          f.type === 'COORDINATE_SYSTEM' && !f.isSuppressed && f.id !== editingFeatureId
      ),
    [activeFeatures, editingFeatureId]
  );

  // ==========================
  // 1. 基準軸 (DATUM_LINE) 狀態
  // ==========================
  const [lineMode, setLineMode] = useState<DatumLineMode>('TWO_PLANES');
  const [linePointRef1, setLinePointRef1] = useState<DatumPointRef>('origin');
  const [linePointRef2, setLinePointRef2] = useState<DatumPointRef>({ x: 0, y: 50, z: 0 });
  const [linePlaneRef1, setLinePlaneRef1] = useState<string | TopoSubShapeRef>('plane-front');
  const [linePlaneRef2, setLinePlaneRef2] = useState<string | TopoSubShapeRef>('plane-right');
  const [lineTargetRef, setLineTargetRef] = useState<TopoSubShapeRef | null>(null);
  const [lineNormalRef, setLineNormalRef] = useState<string | TopoSubShapeRef>('plane-top');
  const [lineIsReversed, setLineIsReversed] = useState<boolean>(false);
  const [lineActiveSlot, setLineActiveSlot] = useState<'p1' | 'p2' | 'pl1' | 'pl2' | 'target' | 'normal'>('pl1');

  // ==========================
  // 2. 基準點 (DATUM_POINT) 狀態
  // ==========================
  const [pointMode, setPointMode] = useState<DatumPointMode>('COORDINATES');
  const [coordXExpr, setCoordXExpr] = useState<string>('0');
  const [coordYExpr, setCoordYExpr] = useState<string>('0');
  const [coordZExpr, setCoordZExpr] = useState<string>('0');
  const [pointBaseCsId, setPointBaseCsId] = useState<string>('world');
  const [pointTargetRef, setPointTargetRef] = useState<TopoSubShapeRef | null>(null);
  const [pointDatumLineId, setPointDatumLineId] = useState<string>('');
  const [pointRatio, setPointRatio] = useState<number>(0.5);
  const [pointMidRef1, setPointMidRef1] = useState<DatumPointRef>('origin');
  const [pointMidRef2, setPointMidRef2] = useState<DatumPointRef>({ x: 20, y: 20, z: 0 });
  const [pointPlane1, setPointPlane1] = useState<string | TopoSubShapeRef>('plane-front');
  const [pointPlane2, setPointPlane2] = useState<string | TopoSubShapeRef>('plane-top');
  const [pointPlane3, setPointPlane3] = useState<string | TopoSubShapeRef>('plane-right');
  const [pointActiveSlot, setPointActiveSlot] = useState<'target' | 'm1' | 'm2' | 'pl1' | 'pl2' | 'pl3'>('target');

  // ==========================
  // 3. 局部座標系 (COORDINATE_SYSTEM) 狀態
  // ==========================
  const [csMode, setCsMode] = useState<CoordinateSystemMode>('OFFSET_EULER');
  const [csOriginRef, setCsOriginRef] = useState<DatumPointRef>('origin');
  const [csXAxisRef, setCsXAxisRef] = useState<string | TopoSubShapeRef>('axis-x');
  const [csZAxisRef, setCsZAxisRef] = useState<string | TopoSubShapeRef>('axis-z');
  const [csBaseId, setCsBaseId] = useState<string>('world');
  const [csOffsetXExpr, setCsOffsetXExpr] = useState<string>('0');
  const [csOffsetYExpr, setCsOffsetYExpr] = useState<string>('0');
  const [csOffsetZExpr, setCsOffsetZExpr] = useState<string>('0');
  const [csRotXExpr, setCsRotXExpr] = useState<string>('0');
  const [csRotYExpr, setCsRotYExpr] = useState<string>('0');
  const [csRotZExpr, setCsRotZExpr] = useState<string>('0');
  const [csActiveSlot, setCsActiveSlot] = useState<'origin' | 'xaxis' | 'zaxis'>('origin');

  const [previewError, setPreviewError] = useState<string | null>(null);

  // 回填既有編輯特徵
  useEffect(() => {
    if (!editingFeature) return;
    if (editingFeature.type === 'DATUM_LINE') {
      const dl = editingFeature as DatumLineFeature;
      setCategory('DATUM_LINE');
      setLineMode(dl.mode);
      if (dl.pointRef1 !== undefined) setLinePointRef1(dl.pointRef1);
      if (dl.pointRef2 !== undefined) setLinePointRef2(dl.pointRef2);
      if (dl.planeRef1 !== undefined) setLinePlaneRef1(dl.planeRef1);
      if (dl.planeRef2 !== undefined) setLinePlaneRef2(dl.planeRef2);
      if (dl.targetRef !== undefined) setLineTargetRef(dl.targetRef);
      if (dl.normalRef !== undefined) setLineNormalRef(dl.normalRef);
      setLineIsReversed(Boolean(dl.isReversed));
    } else if (editingFeature.type === 'DATUM_POINT') {
      const dp = editingFeature as DatumPointFeature;
      setCategory('DATUM_POINT');
      setPointMode(dp.mode);
      if (dp.coordinates) {
        setCoordXExpr(String(dp.coordinates.x));
        setCoordYExpr(String(dp.coordinates.y));
        setCoordZExpr(String(dp.coordinates.z));
      }
      setPointBaseCsId(dp.baseCoordSystemId ?? 'world');
      if (dp.targetRef) setPointTargetRef(dp.targetRef);
      if (dp.datumLineId) setPointDatumLineId(dp.datumLineId);
      if (dp.ratio !== undefined) setPointRatio(dp.ratio);
      if (dp.pointRef1 !== undefined) setPointMidRef1(dp.pointRef1);
      if (dp.pointRef2 !== undefined) setPointMidRef2(dp.pointRef2);
      if (dp.planeRefs && dp.planeRefs.length >= 3) {
        setPointPlane1(dp.planeRefs[0]);
        setPointPlane2(dp.planeRefs[1]);
        setPointPlane3(dp.planeRefs[2]);
      }
    } else if (editingFeature.type === 'COORDINATE_SYSTEM') {
      const cs = editingFeature as CoordinateSystemFeature;
      setCategory('COORDINATE_SYSTEM');
      setCsMode(cs.mode);
      if (cs.originRef !== undefined) setCsOriginRef(cs.originRef);
      if (cs.xAxisRef !== undefined) setCsXAxisRef(cs.xAxisRef);
      if (cs.zAxisRef !== undefined) setCsZAxisRef(cs.zAxisRef);
      setCsBaseId(cs.baseCoordSystemId ?? 'world');
      setCsOffsetXExpr(String(cs.offsetX ?? 0));
      setCsOffsetYExpr(String(cs.offsetY ?? 0));
      setCsOffsetZExpr(String(cs.offsetZ ?? 0));
      setCsRotXExpr(String(cs.rotX ?? 0));
      setCsRotYExpr(String(cs.rotY ?? 0));
      setCsRotZExpr(String(cs.rotZ ?? 0));
    }
  }, [editingFeature]);

  // 預先填入視埠已選取之子圖元
  useEffect(() => {
    if (editingFeature) return;
    const latest = selectedSubShapes[selectedSubShapes.length - 1];
    if (!latest) return;
    if (category === 'DATUM_LINE') {
      if (latest.subType === 'FACE') {
        setLineMode('CYLINDER_AXIS');
        setLineTargetRef(latest);
      } else if (latest.subType === 'EDGE') {
        setLineMode('EDGE');
        setLineTargetRef(latest);
      } else if (latest.subType === 'VERTEX') {
        setLineMode('TWO_POINTS');
        setLinePointRef1(latest);
        setLineActiveSlot('p2');
      }
    } else if (category === 'DATUM_POINT') {
      if (latest.subType === 'EDGE') {
        setPointMode('ON_CURVE_RATIO');
        setPointTargetRef(latest);
      } else if (latest.subType === 'FACE') {
        setPointMode('CENTER_OF_MASS');
        setPointTargetRef(latest);
      }
    } else if (category === 'COORDINATE_SYSTEM') {
      if (latest.subType === 'VERTEX') {
        setCsMode('ORIGIN_AXES');
        setCsOriginRef(latest);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 卸載時還原選取模式並清除預覽
  const initialSelectionModeRef = useRef<SelectionMode>(selectionMode);
  useEffect(() => {
    const restoreMode = initialSelectionModeRef.current;
    return () => {
      setDatumGeometryPreview(null);
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(restoreMode);
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 依據當前模式與作用槽自動切換視埠選取模式
  useEffect(() => {
    if (category === 'DATUM_LINE') {
      if (lineMode === 'TWO_POINTS') {
        setSelectionMode('VERTEX');
      } else if (lineMode === 'TWO_PLANES' || lineMode === 'CYLINDER_AXIS') {
        setSelectionMode('FACE');
      } else if (lineMode === 'EDGE') {
        setSelectionMode('EDGE');
      } else if (lineMode === 'POINT_NORMAL') {
        setSelectionMode(lineActiveSlot === 'p1' ? 'VERTEX' : 'FACE');
      }
    } else if (category === 'DATUM_POINT') {
      if (pointMode === 'CENTER_OF_MASS' || pointMode === 'THREE_PLANES') {
        setSelectionMode('FACE');
      } else if (pointMode === 'ON_CURVE_RATIO') {
        setSelectionMode('EDGE');
      } else if (pointMode === 'MIDPOINT') {
        setSelectionMode(pointActiveSlot === 'target' ? 'EDGE' : 'VERTEX');
      }
    } else if (category === 'COORDINATE_SYSTEM' && csMode === 'ORIGIN_AXES') {
      setSelectionMode(csActiveSlot === 'origin' ? 'VERTEX' : 'EDGE');
    }
  }, [category, lineMode, lineActiveSlot, pointMode, pointActiveSlot, csMode, csActiveSlot, setSelectionMode]);

  // 監聽視埠 3D 子圖元點擊並寫入作用中插槽
  const lastHandledSubRef = useRef<TopoSubShapeRef | null>(
    selectedSubShapes.length > 0 ? selectedSubShapes[selectedSubShapes.length - 1] : null
  );
  useEffect(() => {
    const latest = selectedSubShapes[selectedSubShapes.length - 1] ?? null;
    if (!latest || latest === lastHandledSubRef.current) return;
    lastHandledSubRef.current = latest;

    if (category === 'DATUM_LINE') {
      if (lineMode === 'TWO_POINTS' && latest.subType === 'VERTEX') {
        if (lineActiveSlot === 'p1') {
          setLinePointRef1(latest);
          setLineActiveSlot('p2');
        } else {
          setLinePointRef2(latest);
        }
      } else if (lineMode === 'TWO_PLANES' && latest.subType === 'FACE') {
        if (lineActiveSlot === 'pl1') {
          setLinePlaneRef1(latest);
          setLineActiveSlot('pl2');
        } else {
          setLinePlaneRef2(latest);
        }
      } else if (lineMode === 'CYLINDER_AXIS' && (latest.subType === 'FACE' || latest.subType === 'EDGE')) {
        setLineTargetRef(latest);
      } else if (lineMode === 'EDGE' && latest.subType === 'EDGE') {
        setLineTargetRef(latest);
      } else if (lineMode === 'POINT_NORMAL') {
        if (lineActiveSlot === 'p1' && latest.subType === 'VERTEX') {
          setLinePointRef1(latest);
          setLineActiveSlot('normal');
        } else if (latest.subType === 'FACE' || latest.subType === 'EDGE') {
          setLineNormalRef(latest);
        }
      }
    } else if (category === 'DATUM_POINT') {
      if (pointMode === 'CENTER_OF_MASS' && (latest.subType === 'FACE' || latest.subType === 'EDGE')) {
        setPointTargetRef(latest);
      } else if (pointMode === 'ON_CURVE_RATIO' && latest.subType === 'EDGE') {
        setPointTargetRef(latest);
        setPointDatumLineId('');
      } else if (pointMode === 'MIDPOINT') {
        if (latest.subType === 'EDGE') {
          setPointTargetRef(latest);
        } else if (latest.subType === 'VERTEX') {
          if (pointActiveSlot === 'm1') {
            setPointMidRef1(latest);
            setPointActiveSlot('m2');
          } else {
            setPointMidRef2(latest);
          }
        }
      } else if (pointMode === 'THREE_PLANES' && latest.subType === 'FACE') {
        if (pointActiveSlot === 'pl1') {
          setPointPlane1(latest);
          setPointActiveSlot('pl2');
        } else if (pointActiveSlot === 'pl2') {
          setPointPlane2(latest);
          setPointActiveSlot('pl3');
        } else {
          setPointPlane3(latest);
        }
      }
    } else if (category === 'COORDINATE_SYSTEM' && csMode === 'ORIGIN_AXES') {
      if (csActiveSlot === 'origin' && latest.subType === 'VERTEX') {
        setCsOriginRef(latest);
        setCsActiveSlot('xaxis');
      } else if (csActiveSlot === 'xaxis' && (latest.subType === 'EDGE' || latest.subType === 'FACE')) {
        setCsXAxisRef(latest);
        setCsActiveSlot('zaxis');
      } else if (csActiveSlot === 'zaxis' && (latest.subType === 'EDGE' || latest.subType === 'FACE')) {
        setCsZAxisRef(latest);
      }
    }
  }, [
    selectedSubShapes,
    category,
    lineMode,
    lineActiveSlot,
    pointMode,
    pointActiveSlot,
    csMode,
    csActiveSlot,
  ]);

  // 監聽視埠/特徵樹點選既有的基準面/點/軸/座標系
  const lastHandledIdRef = useRef<string | null>(null);
  useEffect(() => {
    const latestId = selectedIds[selectedIds.length - 1] ?? null;
    if (!latestId || latestId === lastHandledIdRef.current || latestId === editingFeatureId) return;
    if (latestId.includes(':Face:') || latestId.includes(':Edge:') || latestId.includes(':Vertex:')) {
      return;
    }
    lastHandledIdRef.current = latestId;

    const baseId = latestId.split(':')[0];
    const feat = activeFeatures.find((f) => f.id === baseId);
    if (!feat) return;

    if (category === 'DATUM_LINE') {
      if (feat.type === 'DATUM_POINT' && (lineMode === 'TWO_POINTS' || lineMode === 'POINT_NORMAL')) {
        if (lineActiveSlot === 'p2') setLinePointRef2(feat.id);
        else setLinePointRef1(feat.id);
      } else if (feat.type === 'DATUM_PLANE') {
        if (lineMode === 'TWO_PLANES') {
          if (lineActiveSlot === 'pl2') setLinePlaneRef2(feat.id);
          else setLinePlaneRef1(feat.id);
        } else if (lineMode === 'POINT_NORMAL') {
          setLineNormalRef(feat.id);
        }
      }
    } else if (category === 'DATUM_POINT') {
      if (feat.type === 'DATUM_LINE' && pointMode === 'ON_CURVE_RATIO') {
        setPointDatumLineId(feat.id);
        setPointTargetRef(null);
      } else if (feat.type === 'DATUM_PLANE' && pointMode === 'THREE_PLANES') {
        if (pointActiveSlot === 'pl2') setPointPlane2(feat.id);
        else if (pointActiveSlot === 'pl3') setPointPlane3(feat.id);
        else setPointPlane1(feat.id);
      } else if (feat.type === 'DATUM_POINT' && pointMode === 'MIDPOINT') {
        if (pointActiveSlot === 'm2') setPointMidRef2(feat.id);
        else setPointMidRef1(feat.id);
      }
    } else if (category === 'COORDINATE_SYSTEM' && csMode === 'ORIGIN_AXES') {
      if (feat.type === 'DATUM_POINT' && csActiveSlot === 'origin') {
        setCsOriginRef(feat.id);
      } else if (feat.type === 'DATUM_LINE' || feat.type === 'COORDINATE_SYSTEM') {
        const refVal = feat.type === 'COORDINATE_SYSTEM' && !latestId.includes(':') ? `${feat.id}:Z` : latestId;
        if (csActiveSlot === 'xaxis') setCsXAxisRef(refVal);
        else if (csActiveSlot === 'zaxis') setCsZAxisRef(refVal);
      }
    }
  }, [
    selectedIds,
    activeFeatures,
    editingFeatureId,
    category,
    lineMode,
    lineActiveSlot,
    pointMode,
    pointActiveSlot,
    csMode,
    csActiveSlot,
  ]);

  // 變數表
  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const evalNum = (expr: string, unit: 'mm' | 'deg', fallback = 0): number => {
    const res = parseMathExpression(expr, unit, variableMap);
    return res.success && Number.isFinite(res.value) ? res.value : fallback;
  };

  const candidateFeature = useMemo(
    () =>
      buildDatumCandidateFeature({
        editingFeatureId,
        editingFeatureName: editingFeature?.name,
        category,
        lineMode,
        linePointRef1,
        linePointRef2,
        linePlaneRef1,
        linePlaneRef2,
        lineTargetRef,
        lineNormalRef,
        lineIsReversed,
        pointMode,
        coordXExpr,
        coordYExpr,
        coordZExpr,
        pointBaseCsId,
        pointTargetRef,
        pointDatumLineId,
        pointRatio,
        pointMidRef1,
        pointMidRef2,
        pointPlane1,
        pointPlane2,
        pointPlane3,
        csMode,
        csOriginRef,
        csXAxisRef,
        csZAxisRef,
        csBaseId,
        csOffsetXExpr,
        csOffsetYExpr,
        csOffsetZExpr,
        csRotXExpr,
        csRotYExpr,
        csRotZExpr,
        variableMap,
        evalNum,
      }),
    [
      editingFeatureId,
      editingFeature?.name,
      category,
      lineMode,
      linePointRef1,
      linePointRef2,
      linePlaneRef1,
      linePlaneRef2,
      lineTargetRef,
      lineNormalRef,
      lineIsReversed,
      pointMode,
      coordXExpr,
      coordYExpr,
      coordZExpr,
      pointBaseCsId,
      pointTargetRef,
      pointDatumLineId,
      pointRatio,
      pointMidRef1,
      pointMidRef2,
      pointPlane1,
      pointPlane2,
      pointPlane3,
      csMode,
      csOriginRef,
      csXAxisRef,
      csZAxisRef,
      csBaseId,
      csOffsetXExpr,
      csOffsetYExpr,
      csOffsetZExpr,
      csRotXExpr,
      csRotYExpr,
      csRotZExpr,
      variableMap,
    ]
  );

  useDatumPreviewSync({
    candidateFeature,
    document,
    datumPoints,
    datumLines,
    coordSystems,
    setPreviewError,
    setDatumGeometryPreview,
  });

  const handleConfirm = async () => {
    try {
      setDatumGeometryPreview(null);
      if (editingFeatureId && editingFeature) {
        updateFeature(editingFeatureId, candidateFeature);
        closePropertyManager();
        setSelectedSubShapes([]);
        setStatusMessage(`已更新參考幾何「${editingFeature.name}」`);
        return;
      }

      const prefix =
        category === 'DATUM_LINE'
          ? 'datum-line'
          : category === 'DATUM_POINT'
          ? 'datum-point'
          : 'coord-sys';
      const labelPrefix =
        category === 'DATUM_LINE'
          ? '基準軸'
          : category === 'DATUM_POINT'
          ? '基準點'
          : '座標系';
      const count = activeFeatures.filter((f) => f.type === category).length + 1;

      const newFeat: FeatureNode = {
        ...candidateFeature,
        id: `${prefix}-${Date.now()}`,
        name: `${labelPrefix}${count}`,
      };

      addFeature(newFeat);
      closePropertyManager();
      setSelectedSubShapes([]);
      setStatusMessage(`已建立${labelPrefix}「${newFeat.name}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`建立參考幾何失敗: ${msg}`);
    }
  };

  const handleCancel = () => {
    setDatumGeometryPreview(null);
    closePropertyManager();
    setSelectedSubShapes([]);
  };

  const confirmRef = useRef(handleConfirm);
  const cancelRef = useRef(handleCancel);
  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => confirmRef.current(),
      onCancel: () => cancelRef.current(),
    });
    return () => {
      registerPropertyManagerCallbacks({});
    };
  }, [registerPropertyManagerCallbacks]);

  const headerTitle =
    activePropertyManager?.title ||
    (category === 'DATUM_LINE'
      ? '基準軸 (Datum Axis)'
      : category === 'DATUM_POINT'
      ? '基準點 (Datum Point)'
      : '局部座標系 (Coordinate System)');

  return {
    datumPlanes,
    headerTitle,
    handleConfirm,
    handleCancel,
    editingFeatureId,
    setCategory,
    category,
    previewError,
    lineMode,
    setLineMode,
    setLineActiveSlot,
    lineActiveSlot,
    linePlaneRef1,
    setLinePlaneRef1,
    linePlaneRef2,
    setLinePlaneRef2,
    linePointRef1,
    activeFeatures,
    setLinePointRef1,
    datumPoints,
    linePointRef2,
    setLinePointRef2,
    lineTargetRef,
    lineNormalRef,
    setLineNormalRef,
    setLineIsReversed,
    lineIsReversed,
    pointMode,
    setPointMode,
    coordSystems,
    pointBaseCsId,
    setPointBaseCsId,
    coordXExpr,
    setCoordXExpr,
    coordYExpr,
    setCoordYExpr,
    coordZExpr,
    setCoordZExpr,
    setPointActiveSlot,
    pointPlane1,
    setPointPlane1,
    pointPlane2,
    setPointPlane2,
    pointPlane3,
    setPointPlane3,
    pointTargetRef,
    datumLines,
    pointDatumLineId,
    setPointDatumLineId,
    setPointTargetRef,
    pointRatio,
    setPointRatio,
    pointMidRef1,
    pointMidRef2,
    csMode,
    setCsMode,
    csBaseId,
    setCsBaseId,
    csOffsetXExpr,
    setCsOffsetXExpr,
    csOffsetYExpr,
    setCsOffsetYExpr,
    csOffsetZExpr,
    setCsOffsetZExpr,
    csRotXExpr,
    setCsRotXExpr,
    csRotYExpr,
    setCsRotYExpr,
    csRotZExpr,
    setCsRotZExpr,
    setCsActiveSlot,
    csActiveSlot,
    csOriginRef,
    setCsOriginRef,
    csXAxisRef,
    setCsXAxisRef,
    csZAxisRef,
    setCsZAxisRef,
  };
}
