import * as THREE from 'three';
import type { computeBoundsTree, disposeBoundsTree, MeshBVH } from 'three-mesh-bvh';

declare module 'three-mesh-bvh' {
  interface MeshBVHOptions {
    indirect?: boolean;
  }

  interface MeshBVH {
    readonly indirect: boolean;
  }
}

export type SelectionMode = 'VERTEX' | 'EDGE' | 'FACE' | 'BODY' | 'COMPONENT' | 'CONTOUR_REGION';

export type ViewportStyle = 'SHADED_EDGES' | 'SHADED' | 'HIDDEN_EDGES' | 'WIREFRAME';

export type ViewOrientation =
  | 'TOP'
  | 'BOTTOM'
  | 'FRONT'
  | 'BACK'
  | 'LEFT'
  | 'RIGHT'
  | 'ISOMETRIC'
  | 'NORMAL_TO';

export type BoxSelectionMode = 'WINDOW' | 'CROSSING';

export interface SelectionTarget {
  id: string;
  type: SelectionMode;
  subIndex?: number;
}

export interface HighlightState {
  hoveredTarget: SelectionTarget | null;
  selectedTargets: SelectionTarget[];
}

export interface BVHBufferGeometry extends THREE.BufferGeometry {
  boundsTree?: MeshBVH;
  computeBoundsTree: typeof computeBoundsTree;
  disposeBoundsTree: typeof disposeBoundsTree;
}

