/**
 * FreeCAD GuiDocument.xml 視圖與外觀解析器
 * File: FreeWebCad/src/io/fcstd/GuiXmlParser.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 第 3.1 節規範：
 * 解析 GuiDocument.xml 取得零件色彩 (ShapeColor)、透明度 (Transparency) 與預設可見度狀態。
 */

export interface ObjectVisualProperties {
  name: string;
  color?: [number, number, number]; // [r, g, b] 範圍 0..1
  alpha?: number;                   // 範圍 0..1
  transparency?: number;            // 範圍 0..100
  isVisible?: boolean;
  displayMode?: string;
}

export interface ParsedGuiDocument {
  viewProviders: Record<string, ObjectVisualProperties>;
}

export class GuiXmlParser {
  /**
   * 解析 GuiDocument.xml 字串
   */
  public static parse(xmlContent: string): ParsedGuiDocument {
    const viewProviders: Record<string, ObjectVisualProperties> = {};
    if (!xmlContent || xmlContent.trim().length === 0) {
      return { viewProviders };
    }

    // 匹配每個 <ViewProvider name="..."> ... </ViewProvider>
    const vpRegex = /<ViewProvider\s+([^>]+)>([\s\S]*?)<\/ViewProvider>/gi;
    let match: RegExpExecArray | null;

    while ((match = vpRegex.exec(xmlContent)) !== null) {
      const header = match[1];
      const body = match[2];

      const nameMatch = header.match(/name="([^"]+)"/i);
      if (!nameMatch) continue;
      const name = nameMatch[1];

      const visualProps: ObjectVisualProperties = { name };

      // 1. 解析 ShapeColor: <Property name="ShapeColor" ...><PropertyColor value="3368703999"/>
      const colorMatch = body.match(
        /<Property\s+name="ShapeColor"[^>]*>[\s\S]*?<PropertyColor\s+value="([^"]+)"/i
      );
      if (colorMatch && colorMatch[1]) {
        const valStr = colorMatch[1].trim();
        // 判斷是否為數字 (FreeCAD 32-bit unsigned RGBA: (r<<24)|(g<<16)|(b<<8)|a)
        const intVal = Number(valStr);
        if (!isNaN(intVal) && intVal > 0) {
          const r = ((intVal >>> 24) & 0xff) / 255;
          const g = ((intVal >>> 16) & 0xff) / 255;
          const b = ((intVal >>> 8) & 0xff) / 255;
          const a = (intVal & 0xff) / 255;
          visualProps.color = [r, g, b];
          visualProps.alpha = a;
        } else if (valStr.startsWith('#')) {
          // Hex 顏色表示法
          const hex = valStr.substring(1);
          if (hex.length >= 6) {
            const r = parseInt(hex.substring(0, 2), 16) / 255;
            const g = parseInt(hex.substring(2, 4), 16) / 255;
            const b = parseInt(hex.substring(4, 6), 16) / 255;
            visualProps.color = [r, g, b];
          }
        }
      }

      // 2. 解析 Transparency: <Property name="Transparency" ...><Integer value="0"/>
      const transMatch = body.match(
        /<Property\s+name="Transparency"[^>]*>[\s\S]*?<Integer\s+value="([^"]+)"/i
      );
      if (transMatch && transMatch[1]) {
        const transVal = parseInt(transMatch[1], 10);
        if (!isNaN(transVal)) {
          visualProps.transparency = transVal;
          visualProps.alpha = Math.max(0, Math.min(1, 1 - transVal / 100));
        }
      }

      // 3. 解析 Visibility: <Property name="Visibility" ...><Bool value="true"/>
      const visMatch = body.match(
        /<Property\s+name="Visibility"[^>]*>[\s\S]*?<Bool\s+value="([^"]+)"/i
      );
      if (visMatch && visMatch[1]) {
        visualProps.isVisible = visMatch[1].toLowerCase() !== 'false';
      }

      // 4. 解析 DisplayMode
      const dispMatch = body.match(
        /<Property\s+name="DisplayMode"[^>]*>[\s\S]*?<String\s+value="([^"]+)"/i
      );
      if (dispMatch && dispMatch[1]) {
        visualProps.displayMode = dispMatch[1];
      }

      viewProviders[name] = visualProps;
    }

    return { viewProviders };
  }
}
