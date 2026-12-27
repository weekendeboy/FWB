import { DocumentTree } from './document';

export type SupportedFormat = 'FCSTD' | 'STEP' | 'STL' | 'DXF' | 'SVG' | 'WCAD' | 'WCASM';

export interface FCStdMetadata {
  author?: string;
  creationDate?: string;
  lastModifiedBy?: string;
  programVersion?: string;
}

export interface ExportOptions {
  format: SupportedFormat;
  linearDeflection?: number;
  angularDeflection?: number;
  includeHidden?: boolean;
}

export interface ImportResult {
  success: boolean;
  document?: DocumentTree;
  error?: string;
}
