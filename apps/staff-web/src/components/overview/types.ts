/** Shapes of the /workspace queues (backend/src/modules/workspace.ts). */
export interface QueueItem { id: string; to: string; title: string; sub: string; badge: string | null; at: string | null }
export interface Queue { key: string; group: string; title: string; next: string; owner: string; to: string; tone: 'neutral' | 'warn' | 'bad' | 'info'; total: number; items: QueueItem[]; mode?: 'action' | 'waiting'; waiting_for?: string }
/** docs/35: records counted once across queues (a person with several roles is not told the same record twice). */
export interface WorkspaceSummary { action: number; waiting: number }
