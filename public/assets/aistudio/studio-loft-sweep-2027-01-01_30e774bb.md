# Studio 派工：LOFT/SWEEP 曲面特徵（2027-01-01）
缺口：渦輪葉片/螺旋槳扭轉只能階梯PAD近似，無放樣/掃掠。
要求：Part JSON新增 LOFT（多剖面放樣，剖面可不同位置/旋轉/縮放，OCCT BRepOffsetAPI_ThruSections）與 SWEEP（剖面沿路徑，BRepOffsetAPI_MakePipeShell），含manifest/schema/範例/錯誤碼、UI特徵入口、測試（扭轉葉片單一實體驗證）。依範本驗收tsc/vitest/E2E/build，同步部署，回報根因式說明與範例JSON。
