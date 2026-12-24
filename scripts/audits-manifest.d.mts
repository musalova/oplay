// Tipi per scripts/audits-manifest.mjs (importato da runner e test).
export interface AuditEntry {
  id: string;
  file: string;
  category: 'core' | 'full' | 'manuale';
  timeoutMin: number;
  reason?: string;
}
export const AUDITS: AuditEntry[];
export function selectAudits(opts?: { full?: boolean; only?: string[] | null }): {
  list: AuditEntry[];
  unknown: string[];
};
