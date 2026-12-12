import type { RelayConfig } from '../config.js'
import type { HarnessGatewayFacade, SessionSummary } from '../harness-gateway/index.js'
import { finalAssistantInterrupted, finalAssistantText, highestSeq, mergeEvents, stringAt, terminalOutcome, userRpcId, utf8Tail } from '../run-events.js'
import type { OperationRecord, RpcEvent, RunStatus } from '../types.js'
import type { RunRecord } from './internal-types.js'
import type { OperationJournal } from './operation-journal.js'
import type { PermissionController } from './permission-controller.js'

interface PageRefresh {
  sessions: ReadonlyMap<string, SessionSummary>
  deadline: Promise<never>
  signal: AbortSignal
  stale: Set<string>
}

export class RunReconciler {
  constructor(
    private readonly gateway: HarnessGatewayFacade,
    private readonly config: RelayConfig,
    private readonly activeSessions: Map<string, string>,
    private readonly operations: Map<string, OperationRecord>,
    private readonly journal: OperationJournal,
    private readonly permissions: PermissionController,
    private readonly hasPendingInteraction: (runId: string) => boolean = () => false,
  ) {}

  /** One session index and one Host read budget per page, independent of the number of runs or history pages. */
  async refreshPage(active: RunRecord[]): Promise<string[]> {
    if (active.length === 0) return []
    const controller = new AbortController()
    const { promise: deadline, reject } = Promise.withResolvers<never>()
    const timer = setTimeout(() => {
      controller.abort()
      reject(controller.signal.reason)
    }, Math.min(3_000, this.config.rpcTimeoutMs))
    try {
      const sessions = await Promise.race([this.gateway.listSessions(controller.signal), deadline]).catch(() => undefined)
      if (sessions === undefined) return active.map(run => run.snapshot.runId)
      const page: PageRefresh = {
        sessions: new Map(sessions.map(session => [session.sessionId, session])),
        deadline, signal: controller.signal, stale: new Set(),
      }
      await Promise.all(active.map(run => this.refresh(run, page)))
      return active.map(run => run.snapshot.runId).filter(id => page.stale.has(id))
    } finally {
      clearTimeout(timer)
    }
  }

  async refresh(run: RunRecord, page?: PageRefresh): Promise<void> {
    const stalled = run.snapshot.status === 'needs_attention' && run.snapshot.attentionReason === 'run_stalled'
    if (run.snapshot.status !== 'running' && !stalled) return
    const previousLastSeq = run.snapshot.lastEventSeq
    const session = page === undefined
      ? (await this.gateway.listSessions()).find(item => item.sessionId === run.snapshot.sessionId)
      : page.sessions.get(run.snapshot.sessionId)
    if (session === undefined) {
      await this.finalize(run, 'failed', `Harness session is no longer listed: ${run.snapshot.sessionId}`)
      return
    }
    // First/recovery refresh pulls from baselineSeq; later refreshes continue
    // from the highest durable seq already loaded instead of replaying history.
    const previousDurableSeq = incrementalStartSeq(run.events, run.baselineSeq)
    let history: RpcEvent[]
    try {
      history = await this.historyAfter(run.snapshot.sessionId, previousDurableSeq, page)
    } catch (error) {
      if (page === undefined) throw error
      page.stale.add(run.snapshot.runId)
      return
    }
    if (session.running) this.activeSessions.set(activeKey(run), run.snapshot.runId)
    run.events = mergeEvents(run.events, history)
    const durableLastSeq = highestSeq(run.events, run.baselineSeq)
    const projectionLastSeq = session.projections?.asOfSeq
    const projectionProgress = typeof projectionLastSeq === 'number'
      && run.lastObservedProjectionSeq !== undefined
      && projectionLastSeq > run.lastObservedProjectionSeq
    if (typeof projectionLastSeq === 'number') {
      run.lastObservedProjectionSeq = Math.max(run.lastObservedProjectionSeq ?? projectionLastSeq, projectionLastSeq)
    }
    run.snapshot.lastEventSeq = Math.max(
      run.snapshot.lastEventSeq,
      durableLastSeq,
      typeof projectionLastSeq === 'number' ? projectionLastSeq : run.snapshot.lastEventSeq,
    )
    if (durableLastSeq > previousDurableSeq || projectionProgress) this.recordProgress(run)
    const promptEvent = run.events.find(event => userRpcId(event) === run.promptRpcId)
    if (promptEvent === undefined) {
      if (session.running && run.snapshot.promptAdmission === 'accepted') this.markStalled(run)
      await this.reconcileMissingPrompt(run, session.running, previousLastSeq)
      return
    }
    run.snapshot.promptAdmission = 'accepted'
    run.snapshot.error = null
    run.snapshot.promptMessageId = stringAt(promptEvent.data, 'id')
    const operation = run.snapshot.operationId === undefined ? undefined : this.operations.get(run.snapshot.operationId)
    if (operation !== undefined && (operation.state === 'prepared' || operation.state === 'submitted' || operation.state === 'unknown')) {
      await this.journal.transition(operation, operation.state === 'unknown' ? 'reconciled' : 'acknowledged', { messageId: run.snapshot.promptMessageId })
    }
    const owned = this.ownedEvents(run, promptEvent)
    const terminal = [...owned].reverse().find(event => event.type === 'turn/end')
    const relevant = owned.filter(event => terminal === undefined || event.seq <= terminal.seq)
    const retained = utf8Tail(finalAssistantText(relevant), this.config.maxAssistantTextBytes)
    run.snapshot.assistantText = retained.text
    run.snapshot.assistantTextBytes = retained.bytes
    run.snapshot.assistantTextTruncated = retained.truncated
    if (terminal === undefined) {
      if (session.running) this.markStalled(run)
      return
    }
    const outcome = terminalOutcome(terminal, run.snapshot.cancelRequested, finalAssistantInterrupted(relevant))
    if (outcome.warning !== undefined && !run.snapshot.warnings.includes(outcome.warning)) run.snapshot.warnings.push(outcome.warning)
    await this.finalize(run, outcome.status, outcome.error)
  }

  private ownedEvents(run: RunRecord, promptEvent: RpcEvent): RpcEvent[] {
    const ownedRpcIds = new Set<string>([run.promptRpcId])
    const ownedMessageIds = new Set<string>()
    if (run.snapshot.promptMessageId !== null) ownedMessageIds.add(run.snapshot.promptMessageId)
    for (const operation of this.operations.values()) {
      if (operation.runId !== run.snapshot.runId || operation.kind !== 'steer') continue
      ownedRpcIds.add(operation.rpcId)
      if (operation.messageId !== null) ownedMessageIds.add(operation.messageId)
    }
    const nextForeignUser = run.events.find(event => {
      if (event.seq <= promptEvent.seq) return false
      const rpcId = userRpcId(event)
      if (rpcId === null) return false
      if (ownedRpcIds.has(rpcId)) return false
      const messageId = stringAt(event.data, 'id')
      return messageId === null || !ownedMessageIds.has(messageId)
    })
    return run.events.filter(event => event.seq > promptEvent.seq
      && (nextForeignUser === undefined || event.seq < nextForeignUser.seq))
  }

  /** Incremental history fetch from the run's current highest loaded durable seq. */
  historySince(run: RunRecord): Promise<RpcEvent[]> {
    return this.historyAfter(run.snapshot.sessionId, incrementalStartSeq(run.events, run.baselineSeq))
  }

  async historyAfter(sessionId: string, fromSeq: number, refresh?: PageRefresh): Promise<RpcEvent[]> {
    const events: RpcEvent[] = []
    let beforeSeq: number | undefined
    for (let pageNumber = 0; pageNumber < this.config.maxHistoryPages; pageNumber += 1) {
      const read = this.gateway.readHistory({
        sessionId,
        maxMessages: 100,
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
      }, refresh?.signal)
      // Only race reads. A late reply must never finalize a run or restore permissions after a stale result.
      const page = await (refresh === undefined ? read : Promise.race([read, refresh.deadline]))
      const pageEvents = page.events.map(entry => entry.event)
      events.push(...pageEvents.filter(event => event.seq > fromSeq))
      const oldest = pageEvents.reduce((value, event) => Math.min(value, event.seq), Number.POSITIVE_INFINITY)
      if (!page.hasMore || !Number.isFinite(oldest) || oldest <= fromSeq) break
      if (beforeSeq !== undefined && oldest >= beforeSeq) {
        throw new Error(`Harness history pagination made no progress for session ${sessionId}`)
      }
      beforeSeq = oldest
      if (pageNumber + 1 === this.config.maxHistoryPages) {
        throw new Error(`Harness history exceeded DSH_RELAY_MAX_HISTORY_PAGES for session ${sessionId}`)
      }
    }
    return mergeEvents([], events)
  }

  async latestSeq(sessionId: string): Promise<number> {
    const page = await this.gateway.readHistory({ sessionId, maxMessages: 1 })
    return highestSeq(page.events.map(entry => entry.event), -1)
  }

  async finalize(run: RunRecord, status: Exclude<RunStatus, 'running' | 'unknown'>, error: string | null): Promise<void> {
    const finishedAt = new Date().toISOString()
    run.snapshot.status = status
    run.snapshot.error = error
    delete run.snapshot.attentionReason
    run.snapshot.finishedAt = finishedAt
    run.snapshot.lastProgressAt = finishedAt
    this.activeSessions.delete(activeKey(run))
    await this.restorePermission(run)
  }

  private async reconcileMissingPrompt(run: RunRecord, sessionRunning: boolean, previousLastSeq: number): Promise<void> {
    if (!sessionRunning && run.snapshot.cancelRequested) {
      await this.finalize(run, 'cancelled', null)
      return
    }
    const admissionExpired = Date.now() - Date.parse(run.snapshot.startedAt) >= this.config.rpcTimeoutMs
    const operation = run.snapshot.operationId === undefined ? undefined : this.operations.get(run.snapshot.operationId)
    const submissionStillRecoverable = operation?.state === 'prepared' || operation?.state === 'submitted'
    if (!sessionRunning && run.snapshot.promptAdmission !== 'accepted' && admissionExpired
      && run.snapshot.lastEventSeq <= previousLastSeq && !submissionStillRecoverable) {
      run.snapshot.promptAdmission = 'rejected'
      if (operation !== undefined && operation.state !== 'failed') {
        await this.journal.transition(operation, 'failed', { error: run.snapshot.error ?? 'Harness did not persist the submitted prompt' })
      }
      await this.finalize(run, 'failed', run.snapshot.error ?? 'Harness did not persist the submitted prompt')
    }
  }

  private async restorePermission(run: RunRecord): Promise<void> {
    if (await this.permissions.restoreSession(run.snapshot.sessionId, run.snapshot.operationId)) return
    run.snapshot.status = 'needs_attention'
    run.snapshot.attentionReason = 'permission_restore_failed'
    run.snapshot.error = 'The run completed, but the previous Harness permission preset could not be restored'
    const warning = 'Permission restoration requires attention before this session is reused'
    if (!run.snapshot.warnings.includes(warning)) run.snapshot.warnings.push(warning)
  }

  private recordProgress(run: RunRecord): void {
    run.snapshot.lastProgressAt = new Date().toISOString()
    if (run.snapshot.attentionReason !== 'run_stalled') return
    run.snapshot.status = 'running'
    run.snapshot.error = null
    delete run.snapshot.attentionReason
  }

  private markStalled(run: RunRecord): void {
    if (this.hasPendingInteraction(run.snapshot.runId)) return
    const lastProgressAt = run.snapshot.lastProgressAt ?? run.snapshot.startedAt
    if (Date.now() - Date.parse(lastProgressAt) < this.config.runStallMs) return
    run.snapshot.status = 'needs_attention'
    run.snapshot.attentionReason = 'run_stalled'
    run.snapshot.error = 'Harness reports the session as running, but no durable progress was observed before the stall timeout'
  }
}

function activeKey(run: RunRecord): string {
  return `${run.snapshot.serviceId}:${run.snapshot.sessionId}`
}

/**
 * Monotonic after-cursor for a run: the highest durable event seq already
 * loaded in this process, falling back to baselineSeq on first or recovery
 * refresh so history is resumed from the persisted checkpoint instead of
 * being replayed from the beginning of the session.
 *
 * Harness may finalize the newest event in place. Treat that trailing event
 * as not yet durable and keep it inside the next cursor window; older durable
 * history is never replayed.
 */
export function incrementalStartSeq(events: RpcEvent[], baselineSeq: number): number {
  const highest = highestSeq(events, baselineSeq)
  return highest === baselineSeq ? baselineSeq : Math.max(baselineSeq, highest - 1)
}
