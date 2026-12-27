/**
 * OCCT 7.6.2 原型局部質量與 6 軸慣性張量重建核心
 * File: FreeWebCad/src/workers/cad/assembly/massPropertiesKernel.ts
 *
 * 因客製 OCCT 7.6.2 WASM 未綁定 gp_Mat，改採 6 軸 GProp_GProps.MomentOfInertia(gp_Ax1)
 * 通過質心 C 精確還原完整對稱慣性張量 (零誤差、零額外 WASM 編譯)：
 *   Ixy = M((ex + ey)/sqrt(2)) - 0.5*(Ixx + Iyy)
 *   Note: M(n) = n^T I n = 0.5*(Ixx + Iyy) + 2*(0.5)*Ixy => Ixy = M(n) - 0.5*(Ixx + Iyy)
 *   其中 Ixy = -∫(x*y) dV 與標準剛體慣性張量符號完全一致！
 */

import type { AssemblyLocalMassProps } from '../../../types/assembly';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';

const INV_SQRT2 = 1 / Math.SQRT2;

export function computePrototypeLocalMassProps(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  outerScope?: OCCTScope
): AssemblyLocalMassProps {
  const scope = outerScope ? new OCCTScope() : new OCCTScope();
  try {
    const vProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, vProps, false, false, false);
    const volume = Math.max(0, vProps.Mass());
    const com = scope.track(vProps.CentreOfMass());
    const cx = com.X();
    const cy = com.Y();
    const cz = com.Z();

    const sProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(shape, sProps, false, false);
    const surfaceArea = Math.max(0, sProps.Mass());

    let ixx = 0;
    let iyy = 0;
    let izz = 0;
    let ixy = 0;
    let ixz = 0;
    let iyz = 0;

    if (typeof vProps.MomentOfInertia === 'function') {
      const origin = scope.track(new oc.gp_Pnt_3(cx, cy, cz));
      const momentAlong = (dx: number, dy: number, dz: number): number => {
        const dir = scope.track(new oc.gp_Dir_4(dx, dy, dz));
        const ax = scope.track(new oc.gp_Ax1_2(origin, dir));
        return vProps.MomentOfInertia!(ax);
      };

      ixx = momentAlong(1, 0, 0);
      iyy = momentAlong(0, 1, 0);
      izz = momentAlong(0, 0, 1);

      const mXY = momentAlong(INV_SQRT2, INV_SQRT2, 0);
      const mXZ = momentAlong(INV_SQRT2, 0, INV_SQRT2);
      const mYZ = momentAlong(0, INV_SQRT2, INV_SQRT2);

      // M(n) = n^T I n = 0.5*(Iaa + Ibb) + Iab (with Iab = -∫a*b dV)
      ixy = mXY - 0.5 * (ixx + iyy);
      ixz = mXZ - 0.5 * (ixx + izz);
      iyz = mYZ - 0.5 * (iyy + izz);
    }

    return {
      volume,
      surfaceArea,
      localCenterOfMass: { x: cx, y: cy, z: cz },
      unitInertiaTensor: [ixx, iyy, izz, ixy, ixz, iyz],
    };
  } finally {
    scope.dispose();
  }
}
