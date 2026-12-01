import type { HarnessSnapshot, CollaborationReview, CollaborationDelivery } from './sessions.ts'
export type HarnessSessionSummary = Omit<HarnessSnapshot, 'turns' | 'approvals'> & {
  turnCount: number
  lastReviewDecision?: CollaborationReview['decision']
  lastDeliveryState?: CollaborationDelivery['state']
}
export interface HarnessSessionsRequest {
  cursor?: string
  limit?: number
  revision?: string
}
export interface HarnessSessionsPage {
  items: HarnessSessionSummary[]
  revision: string
  unchanged: boolean
  nextCursor?: string
}
export interface HarnessDetailRequest {
  sessionId: string
  revision?: string
  beforeTurn?: number
  limit?: number
}
export interface HarnessDetailPage {
  revision: string
  unchanged: boolean
  session?: HarnessSnapshot
  totalTurns: number
  beforeTurn: number
}

export type HarnessTaskSummary = HarnessSessionSummary & {
  latestTurn?: {
    operationId: string
    review?: CollaborationReview
    delivery?: CollaborationDelivery
  }
}

export interface DesktopSessionSummary {
  sessionId: string
  title: string
  cwd?: string
  updatedAt?: string
  active?: boolean
}

export interface DesktopSessionDiscoveryResult {
  harnessId: string
  supported: boolean
  sessions: DesktopSessionSummary[]
  unsupportedReason?: string
  /** External desktop session ID currently bound to the queried DSH conversation, if any. */
  boundSessionId?: string
  /** Whether the queried DSH conversation is eligible to bind/switch to a desktop session. */
  canBind?: boolean
  /** Actionable reason when `canBind === false`. */
  cannotBindReason?: string
}

export interface DesktopSessionDiscoveryRequest {
  harnessId: string
  cwd?: string
  sessionId?: string
}

export interface BindDesktopSessionRequest {
  sessionId: string
  harnessId: string
  externalSessionId: string
  title?: string
}

export interface BindDesktopSessionResult {
  sessionId: string
  harnessId: string
  combination: string
  externalSessionId: string
  title: string
}
