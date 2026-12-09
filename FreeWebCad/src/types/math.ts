export interface Vector3D {
  x: number;
  y: number;
  z: number;
}

export interface Quaternion {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** 4x4 齊次幾何變換矩陣，Col-Major 16 元素陣列 (相容 Three.js 與 OCCT gp_Trsf) */
export type Matrix4x4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number
];

export interface Placement {
  position: Vector3D;
  rotation: Quaternion;
}

export interface BoundingBox3D {
  min: Vector3D;
  max: Vector3D;
}
