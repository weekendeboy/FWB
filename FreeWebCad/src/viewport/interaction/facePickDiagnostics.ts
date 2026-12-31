import type { SelectionMode } from '../../types/viewport';

export interface FacePickRaycastHitSummary {
  id: string;
  type: string;
  subIndex?: number;
  distance?: number;
}

export interface FacePickDatumHitSummary {
  planeId: string;
  distance: number;
}

export type FacePickDiagnosticStage =
  | 'pointerdown'
  | 'pointermove'
  | 'pointerup'
  | 'click_dispatch'
  | 'raycast'
  | 'outcome';

export interface FacePickDiagnosticEvent {
  ts: number;
  stage: FacePickDiagnosticStage;
  pointerType?: string;
  pointerId?: number;
  button?: number;
  activeTouchCount?: number;
  controllerTouchCount?: number;
  isMouseDown?: boolean;
  hasMoved?: boolean;
  selectionMode?: SelectionMode;
  effectiveMode?: SelectionMode;
  isWaitingForSketchPlane?: boolean;
  isMeasuring?: boolean;
  isAssemblyMode?: boolean;
  isMatePicking?: boolean;
  raycastHit?: FacePickRaycastHitSummary | null;
  datumHit?: FacePickDatumHitSummary | null;
  earlyReturnReason?: string;
  outcome?: string;
}

interface WindowWithFacePickDiag extends Window {
  __FWC_DEBUG_PICK__?: boolean;
  __FWC_PICK_DIAG_LOG__?: FacePickDiagnosticEvent[];
}

const MAX_DIAG_LOG_ENTRIES = 120;

export function isFacePickDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as WindowWithFacePickDiag;
  if (win.__FWC_DEBUG_PICK__ === true) return true;
  try {
    if (window.localStorage?.getItem('fwc_debug_pick') === '1') {
      return true;
    }
  } catch {
    // Ignore restricted storage access
  }
  try {
    if (window.location?.search) {
      const params = new URLSearchParams(window.location.search);
      if (params.get('debugPick') === '1') {
        return true;
      }
    }
  } catch {
    // Ignore URL parsing errors
  }
  return false;
}

export function logFacePickDiag(event: Omit<FacePickDiagnosticEvent, 'ts'>): void {
  if (!isFacePickDebugEnabled()) return;
  const record: FacePickDiagnosticEvent = {
    ts: Date.now(),
    ...event,
  };
  const win = window as WindowWithFacePickDiag;
  if (!Array.isArray(win.__FWC_PICK_DIAG_LOG__)) {
    win.__FWC_PICK_DIAG_LOG__ = [];
  }
  win.__FWC_PICK_DIAG_LOG__.push(record);
  if (win.__FWC_PICK_DIAG_LOG__.length > MAX_DIAG_LOG_ENTRIES) {
    win.__FWC_PICK_DIAG_LOG__.splice(0, win.__FWC_PICK_DIAG_LOG__.length - MAX_DIAG_LOG_ENTRIES);
  }
  // eslint-disable-next-line no-console
  console.info(`[FWC:PickDiag] ${record.stage}`, record);
}

export function getFacePickDiagLog(): FacePickDiagnosticEvent[] {
  if (typeof window === 'undefined') return [];
  const win = window as WindowWithFacePickDiag;
  return Array.isArray(win.__FWC_PICK_DIAG_LOG__) ? [...win.__FWC_PICK_DIAG_LOG__] : [];
}

export function clearFacePickDiagLog(): void {
  if (typeof window === 'undefined') return;
  const win = window as WindowWithFacePickDiag;
  win.__FWC_PICK_DIAG_LOG__ = [];
}
