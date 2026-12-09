import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';

describe('V1 Positive Control Leak Measurement', () => {
  it('probes embind instance counting symbols and verifies heap growth upon intentional leak', async () => {
    // 每個量測測試使用全新的 OCCT 實例，避免 free-list 殘留干擾
    const oc = await loadFreshOCCT();
    expect(oc).toBeDefined();

    const ocRecord = oc as unknown as Record<string, unknown>;

    // 1. 探測 embind 相關符號是否匯出
    const hasGetInheritedInstanceCount = typeof ocRecord.getInheritedInstanceCount === 'function';
    const hasGetLiveInheritedInstances = typeof ocRecord.getLiveInheritedInstances === 'function';

    console.log('=== [V1 embind 存活實例探測結果] ===');
    console.log('getInheritedInstanceCount available in Module:', hasGetInheritedInstanceCount);
    console.log('getLiveInheritedInstances available in Module:', hasGetLiveInheritedInstances);

    // 實測是否能追蹤 OCCT 類別實例
    const testTrsf = new oc.gp_Trsf_1();
    const countAfterTrsf = hasGetInheritedInstanceCount
      ? (ocRecord.getInheritedInstanceCount as () => number)()
      : null;
    const liveAfterTrsf = hasGetLiveInheritedInstances
      ? (ocRecord.getLiveInheritedInstances as () => unknown[])()
      : null;
    console.log('After creating 1 gp_Trsf, getInheritedInstanceCount():', countAfterTrsf);
    console.log('After creating 1 gp_Trsf, getLiveInheritedInstances():', liveAfterTrsf);
    testTrsf.delete();

    // 結論：雖有匯出符號，但 OCCT C++ 實例非由 embind 繼承表註冊追蹤，計數始終為 0 / 空陣列，故不可用於追蹤幾何實例。

    // 2. 堆積量測方式：直接讀取 WASM 線性記憶體 HEAPU8.length
    const heapArray = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
    const initialHeapBytes = heapArray ? heapArray.length : 0;
    console.log('Initial WASM HEAP bytes:', initialHeapBytes, `(${(initialHeapBytes / 1024 / 1024).toFixed(2)} MB)`);

    // 3. 陽性對照：刻意迴圈配置 gp_Trsf 並保留引用不呼叫 delete，直到 WASM HEAP 成長
    const leakedList: { delete(): void }[] = [];
    const maxObjects = 1200000;
    let growthCount: number | null = null;
    let grownHeapBytes = initialHeapBytes;

    const startTime = Date.now();
    for (let count = 1; count <= maxObjects; count++) {
      const trsf = new oc.gp_Trsf_1();
      leakedList.push(trsf);

      const currentHeapBytes = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
      if (currentHeapBytes > initialHeapBytes) {
        growthCount = count;
        grownHeapBytes = currentHeapBytes;
        console.log(
          `[Positive Control] Heap growth detected at object #${count}: ${initialHeapBytes} -> ${grownHeapBytes} bytes (+${(
            (grownHeapBytes - initialHeapBytes) /
            1024 /
            1024
          ).toFixed(2)} MB) in ${Date.now() - startTime}ms`
        );
        break;
      }
    }

    console.log(
      `[Positive Control] Result: growthCount = ${growthCount}, leaked count = ${leakedList.length}, grownHeap = ${grownHeapBytes} bytes`
    );

    // 清理陽性對照配置之物件，避免進程記憶體累積
    const cleanStart = Date.now();
    for (let i = 0; i < leakedList.length; i++) {
      leakedList[i].delete();
    }
    leakedList.length = 0;
    console.log(`[Positive Control] Cleaned up all leaked objects in ${Date.now() - cleanStart}ms`);

    expect(initialHeapBytes).toBeGreaterThanOrEqual(67108864);
    expect(growthCount).not.toBeNull();
    expect(growthCount!).toBeGreaterThan(0);
    expect(grownHeapBytes).toBeGreaterThan(initialHeapBytes);
  }, 120000);
});
