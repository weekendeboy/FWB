import type { DatumPlaneFeature } from '../../../types/features';
import { DEFAULT_DATUM_PLANES } from '../../../utils/datumPlanes';
import type { TopoSubShapeRef } from '../../../types/tnp';

export function createPlaneSelectRenderer(datumPlanes: DatumPlaneFeature[]) {
  return (
    value: string | TopoSubShapeRef,
    onChange: (val: string | TopoSubShapeRef) => void,
    slotTag?: string
  ) => (
    <select
      value={typeof value === 'string' ? value : '__subshape__'}
      onChange={(e) => {
        if (e.target.value !== '__subshape__') {
          onChange(e.target.value);
        }
      }}
      data-testid={slotTag}
      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
    >
      {typeof value !== 'string' && (
        <option value="__subshape__">
          3D 表面: {value.sourceFeatureId} (#{value.localIndex})
        </option>
      )}
      <optgroup label="預設基準面">
        {DEFAULT_DATUM_PLANES.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </optgroup>
      {datumPlanes.filter((p) => !DEFAULT_DATUM_PLANES.some((d) => d.id === p.id)).length > 0 && (
        <optgroup label="自訂基準面">
          {datumPlanes
            .filter((p) => !DEFAULT_DATUM_PLANES.some((d) => d.id === p.id))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </optgroup>
      )}
    </select>
  );
}
