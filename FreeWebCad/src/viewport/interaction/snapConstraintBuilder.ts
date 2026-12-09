/**
 * 2D 草圖智慧推論吸附引擎 (Snap Inference Engine)
 * File: FreeWebCad/src/viewport/interaction/snapInference.ts
 *
 * 規格說明：
 * 1. 支援所有 2D 草圖幾何特徵點之自動吸附 (Snap)：
 *    - 原點 (ORIGIN)
 *    - 端點 (ENDPOINT) 與 B-Spline 控制頂點 (CONTROL_POINT)
 *    - 線段中點 (MIDPOINT)
 *    - 幾何中心 (CENTER: 圓心、弧心、雙中心槽口、橢圓中心、雙曲線中心)
 *    - 象限點 (QUADRANT: 圓形/圓弧/橢圓長短軸 4 個極值頂點)
 *    - 幾何焦點 (FOCUS: 橢圓焦點 F1/F2、拋物線焦點 F、雙曲線焦點)
 *    - 圖元本體投影吸附 (ON_ENTITY)
 *    - 繪製期相切 (TANGENT)、垂直 (PERPENDICULAR)、平行 (PARALLEL)
 * 2. 雙向複合鎖點推論 (Dual Snap Inference: 在線上 + 水平/垂直引導線)。
 */

import {
  Point2D,
  SketchConstraint,
  SnapInference,
} from '../../types/sketch';
import { useSketchStore } from '../../store/useSketchStore';


export interface FindSnapOptions {
  thresholdPixels?: number;
  thresholdWorld?: number;
  sketchToScreen?: (p: Point2D) => { x: number; y: number } | null;
  refPoint?: Point2D | null;
  snapEnabled?: boolean;
  gridSnapEnabled?: boolean;
  gridSize?: number;
  excludePoints?: Point2D[];
  disableEntitySnap?: boolean;
}


function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 依據吸附資訊自動建立約束
 */
export function buildSnapConstraintsForPoint(
  target: { entityId: string; subIndex: number },
  snap: SnapInference | null | undefined,
  onCurveOnly: boolean | { onCurveOnly?: boolean; autoConstraintsEnabled?: boolean } = false,
  autoConstraintsEnabled?: boolean
): SketchConstraint[] {
  let curveOnly = false;
  let autoEnabled = autoConstraintsEnabled;

  if (typeof onCurveOnly === 'object' && onCurveOnly !== null) {
    curveOnly = onCurveOnly.onCurveOnly ?? false;
    if (onCurveOnly.autoConstraintsEnabled !== undefined) {
      autoEnabled = onCurveOnly.autoConstraintsEnabled;
    }
  } else {
    curveOnly = Boolean(onCurveOnly);
  }

  if (autoEnabled === undefined) {
    try {
      autoEnabled = useSketchStore.getState().autoConstraintsEnabled;
    } catch {
      autoEnabled = true;
    }
  }

  if (autoEnabled === false) return [];
  if (!snap || snap.type === 'GRID') return [];

  if (curveOnly) {
    if (snap.targetEntityId) {
      if (
        snap.type === 'ENDPOINT' ||
        snap.type === 'CENTER' ||
        snap.type === 'CONTROL_POINT' ||
        snap.type === 'FOCUS'
      ) {
        return [
          {
            id: generateId('c-oncurve'),
            type: 'POINT_ON_CURVE',
            targets: [
              { entityId: snap.targetEntityId, subIndex: snap.targetSubIndex ?? 0 },
              { entityId: target.entityId, subIndex: -1 },
            ],
            isDriving: true,
          },
        ];
      }
      if (snap.type === 'ON_ENTITY' || snap.type === 'QUADRANT') {
        return [
          {
            id: generateId('c-tangent'),
            type: 'TANGENT',
            targets: [
              { entityId: target.entityId, subIndex: -1 },
              { entityId: snap.targetEntityId, subIndex: -1 },
            ],
            isDriving: true,
          },
        ];
      }
    }
    return [];
  }

  if (snap.type === 'ORIGIN') {
    return [
      {
        id: generateId('c-fixed'),
        type: 'FIXED',
        targets: [target],
        isDriving: true,
      },
    ];
  }

  if (snap.type === 'MIDPOINT' && snap.targetEntityId) {
    return [
      {
        id: generateId('c-mid'),
        type: 'MIDPOINT',
        targets: [target, { entityId: snap.targetEntityId, subIndex: -1 }],
        isDriving: true,
      },
    ];
  }

  if (
    snap.targetEntityId &&
    (snap.type === 'ENDPOINT' ||
      snap.type === 'CENTER' ||
      snap.type === 'CONTROL_POINT' ||
      snap.type === 'FOCUS')
  ) {
    return [
      {
        id: generateId('c-coinc'),
        type: 'COINCIDENT',
        targets: [
          target,
          { entityId: snap.targetEntityId, subIndex: snap.targetSubIndex ?? 0 },
        ],
        isDriving: true,
      },
    ];
  }

  if (snap.type === 'ON_ENTITY' && snap.targetEntityId) {
    const list: SketchConstraint[] = [
      {
        id: generateId('c-poc'),
        type: 'POINT_ON_CURVE',
        targets: [
          target,
          { entityId: snap.targetEntityId, subIndex: -1 },
        ],
        isDriving: true,
      },
    ];

    if (snap.secondaryConstraint && snap.secondaryTargetId) {
      if (snap.secondaryConstraint === 'HORIZONTAL') {
        list.push({
          id: generateId('c-horiz'),
          type: 'HORIZONTAL',
          targets: [target],
          isDriving: true,
        });
      } else if (snap.secondaryConstraint === 'VERTICAL') {
        list.push({
          id: generateId('c-vert'),
          type: 'VERTICAL',
          targets: [target],
          isDriving: true,
        });
      } else if (
        snap.secondaryConstraint === 'TANGENT' ||
        snap.secondaryConstraint === 'PERPENDICULAR' ||
        snap.secondaryConstraint === 'PARALLEL'
      ) {
        list.push({
          id: generateId(`c-${snap.secondaryConstraint.toLowerCase()}`),
          type: snap.secondaryConstraint,
          targets: [
            { entityId: target.entityId, subIndex: -1 },
            { entityId: snap.secondaryTargetId, subIndex: -1 },
          ],
          isDriving: true,
        });
      }
    }
    return list;
  }

  if (snap.type === 'QUADRANT' && snap.targetEntityId) {
    const axisConstraintType = snap.quadrantAxis === 'VERTICAL' ? 'VERTICAL' : 'HORIZONTAL';
    return [
      {
        id: generateId('c-poc-quad'),
        type: 'POINT_ON_CURVE',
        targets: [
          target,
          { entityId: snap.targetEntityId, subIndex: -1 },
        ],
        isDriving: true,
      },
      {
        id: generateId(snap.quadrantAxis === 'VERTICAL' ? 'c-vert-quad' : 'c-horiz-quad'),
        type: axisConstraintType,
        targets: [
          target,
          { entityId: snap.targetEntityId, subIndex: 2 },
        ],
        isDriving: true,
      },
    ];
  }

  return [];
}
