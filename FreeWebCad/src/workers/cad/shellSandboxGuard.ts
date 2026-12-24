/**
 * 隔離抽殼沙盒執行守衛旗標 (Leaf module — zero imports to prevent cycles)
 * File: FreeWebCad/src/workers/cad/shellSandboxGuard.ts
 */

let globalShellSandboxEnforced = false;

export function setGlobalShellSandboxEnforced(enforced: boolean): void {
  globalShellSandboxEnforced = enforced;
}

export function isGlobalShellSandboxEnforced(): boolean {
  return globalShellSandboxEnforced;
}
