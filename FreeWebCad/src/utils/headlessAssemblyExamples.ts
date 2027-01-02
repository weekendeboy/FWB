/**
 * Headless Assembly JSON 內建範例腳本（可直接貼上 Headless Debug Drawer 執行）
 * File: FreeWebCad/src/utils/headlessAssemblyExamples.ts
 */

export interface AssemblyBatchExamplePayload {
  commands: readonly Record<string, unknown>[];
  options: {
    atomic: boolean;
    autoChainRevision: boolean;
  };
}

/**
 * 底板 + 墊塊重合結合（COINCIDENT）完整自包含範例 JSON：
 * 1. 建立組合件
 * 2. 插入固定底板（100 x 12 x 80 mm）
 * 3. 插入浮動墊塊（40 x 20 x 40 mm，初始懸浮於 y=45 mm）
 * 4. 以 $ref 查詢底板頂面（+Y, maxY）
 * 5. 以 $ref 查詢墊塊底面（-Y, minY）
 * 6. 以 $ref 引用前兩步查詢到的 target 建立 ANTI_ALIGNED 重合結合（DOF 由 6 降至 3）
 * 7. 唯讀 ASM_SNAPSHOT 回傳實例位姿、結合清單、DOF 與 BOM 摘要
 */
export function createBasePlatePadCoincidentExample(
  startRevision = 'rev-0'
): AssemblyBatchExamplePayload {
  return {
    commands: [
      {
        schemaVersion: '1.0',
        commandId: 'step0_create',
        baseRevision: startRevision,
        mode: 'COMMIT',
        operation: {
          type: 'ASM_CREATE',
          name: 'BasePlate_Pad_Coincident',
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'step1_plate',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          name: 'BasePlate',
          fixed: true,
          source: {
            kind: 'PRIMITIVE',
            spec: {
              kind: 'box',
              width: 100,
              height: 12,
              depth: 80,
            },
          },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'step2_pad',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          name: 'PadBlock',
          fixed: false,
          initialTransform: {
            position: { x: 10, y: 45, z: 5 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          source: {
            kind: 'PRIMITIVE',
            spec: {
              kind: 'box',
              width: 40,
              height: 20,
              depth: 40,
            },
          },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'step3_query_plate_top',
        baseRevision: 'rev-3',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_QUERY_ENTITIES',
          instanceId: { $ref: 'step1_plate.instanceId' },
          kind: 'face',
          surfaceType: 'PLANE',
          normalHint: { x: 0, y: 1, z: 0 },
          extremeBy: 'maxY',
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'step4_query_pad_bottom',
        baseRevision: 'rev-3',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_QUERY_ENTITIES',
          instanceId: { $ref: 'step2_pad.instanceId' },
          kind: 'face',
          surfaceType: 'PLANE',
          normalHint: { x: 0, y: -1, z: 0 },
          extremeBy: 'minY',
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'step5_mate_coincident',
        baseRevision: 'rev-3',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_ADD_MATE',
          name: 'PlateTop_PadBottom_Coincident',
          mateType: 'COINCIDENT',
          alignment: 'ANTI_ALIGNED',
          targetA: { $ref: 'step3_query_plate_top.entities[0].target' },
          targetB: { $ref: 'step4_query_pad_bottom.entities[0].target' },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'step6_snapshot',
        baseRevision: 'rev-4',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_SNAPSHOT',
          bomMode: 'PARTS_ONLY',
        },
      },
    ],
    options: {
      atomic: true,
      autoChainRevision: true,
    },
  };
}

export const BASE_PLATE_PAD_COINCIDENT_EXAMPLE_JSON: string = JSON.stringify(
  createBasePlatePadCoincidentExample('rev-0'),
  null,
  2
);
