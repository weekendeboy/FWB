/**
 * FreeCAD .FCStd 檔案封裝解壓器
 * File: FreeWebCad/src/io/fcstd/FCStdArchive.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 第 3.1 節規範：
 * .FCStd 本質為標準 ZIP 封裝，依序包含 Document.xml、GuiDocument.xml 與各形體 .brp 檔案。
 * 本模組使用 fflate 進行純記憶體解壓，零拷貝提取 XML 與二進位串流。
 */

import * as fflate from 'fflate';

export interface FCStdPackage {
  /** Document.xml 內容 (物件階層、參數與 Placement) */
  documentXml: string;
  /** GuiDocument.xml 內容 (外觀色彩、透明度與可見度) */
  guiDocumentXml?: string;
  /** 實體形體 .brp 檔案對照表 (Key: 檔案路徑/檔名，Value: 二進位資料) */
  brepFiles: Record<string, Uint8Array>;
  /** 壓縮檔內所有檔案名稱清單 */
  fileList: string[];
}

export class FCStdArchive {
  /**
   * 解壓 .FCStd 二進位緩衝區並提取 XML 與 .brp 串流
   * @param data ArrayBuffer 或 Uint8Array
   * @returns FCStdPackage
   */
  public static extract(data: ArrayBuffer | Uint8Array): FCStdPackage {
    const uint8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    
    let unzipped: Record<string, Uint8Array>;
    try {
      unzipped = fflate.unzipSync(uint8);
    } catch (err) {
      throw new Error(`無法解開 .FCStd ZIP 封裝: ${err instanceof Error ? err.message : String(err)}`);
    }

    const fileList = Object.keys(unzipped);
    if (fileList.length === 0) {
      throw new Error('.FCStd 壓縮檔內容為空');
    }

    // 尋找 Document.xml (相容大小寫與根目錄前綴)
    const docXmlKey = fileList.find((name) => {
      const lower = name.toLowerCase();
      return lower === 'document.xml' || lower.endsWith('/document.xml');
    });

    if (!docXmlKey || !unzipped[docXmlKey]) {
      throw new Error('.FCStd 封裝缺少核心 Document.xml 描述檔');
    }

    const documentXml = fflate.strFromU8(unzipped[docXmlKey]);

    // 尋找 GuiDocument.xml (可選)
    let guiDocumentXml: string | undefined;
    const guiXmlKey = fileList.find((name) => {
      const lower = name.toLowerCase();
      return lower === 'guidocument.xml' || lower.endsWith('/guidocument.xml');
    });

    if (guiXmlKey && unzipped[guiXmlKey]) {
      guiDocumentXml = fflate.strFromU8(unzipped[guiXmlKey]);
    }

    // 收集所有 .brp 幾何形體檔案
    const brepFiles: Record<string, Uint8Array> = {};
    for (const fileName of fileList) {
      if (fileName.toLowerCase().endsWith('.brp')) {
        // 標準化鍵值：保留純檔名 (除去目錄前綴以利比對)
        const pureName = fileName.includes('/')
          ? fileName.substring(fileName.lastIndexOf('/') + 1)
          : fileName;
        brepFiles[pureName] = unzipped[fileName];
        // 同時保留原始路徑
        brepFiles[fileName] = unzipped[fileName];
      }
    }

    return {
      documentXml,
      guiDocumentXml,
      brepFiles,
      fileList,
    };
  }
}
