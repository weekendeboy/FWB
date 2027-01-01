# Studio派工 EXPORT+EDIT 2027-01-01
缺口：JSON無檔案匯出、無特徵編輯/抑制。
要求：Part/ASM JSON新增 EXPORT（STEP/STL/OBJ/GLB，回傳下載或base64/Blob URL，manifest文件化）與 EDIT_FEATURE（依featureId改參數重建）、SUPPRESS/UNSUPPRESS、DELETE_FEATURE（含依賴檢查錯誤碼）。含schema/驗證/範例Preview通過。驗收：葉輪EXPORT STL成功、EDIT改葉片數或尺寸重建成功。tsc/vitest/E2E/build同步部署。不碰mergeSolids、不超額。
