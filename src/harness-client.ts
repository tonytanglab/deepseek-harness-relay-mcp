/** Browser-side navigation through Harness's regular session and workspace services. */
type Disposer = () => void

interface SnapshotSource<T> {
  getSnapshot(): T
  subscribe(listener: () => void): Disposer
}

interface HarnessClientContext {
  sessions: { list: SnapshotSource<{ phase: string; ids: readonly string[] }> }
  workspaces: { list: SnapshotSource<{ phase: string; state: string; archivedSessionIds: readonly string[] }> }
  uiWorkspace: { openSession(sessionId: string): void }
  effect(install: () => Disposer, label: string): unknown
}

export const inject = ['sessions', 'workspaces', 'uiWorkspace']

export function apply(ctx: HarnessClientContext): void {
  const sessionId = new URLSearchParams(globalThis.location?.search).get('sessionId')
  if (!sessionId) return

  const sessions = ctx.sessions.list
  const workspaces = ctx.workspaces.list
  ctx.effect(() => {
    let listening = true
    const openWhenReady = (): void => {
      if (!listening) return
      const sessionList = sessions.getSnapshot()
      const workspaceList = workspaces.getSnapshot()
      if (sessionList.phase !== 'ready' || workspaceList.phase !== 'ready' || workspaceList.state === 'error') return

      // Stop listening before navigation, which can itself update the session list.
      stop()
      if (sessionList.ids.includes(sessionId) && !workspaceList.archivedSessionIds.includes(sessionId)) {
        ctx.uiWorkspace.openSession(sessionId)
      }
    }
    // Let Harness finish synchronous restoration of its last selected session first.
    const scheduleNavigation = (): void => queueMicrotask(openWhenReady)
    const stopSessions = sessions.subscribe(scheduleNavigation)
    const stopWorkspaces = workspaces.subscribe(scheduleNavigation)
    const stop = (): void => {
      if (!listening) return
      listening = false
      stopSessions()
      stopWorkspaces()
    }
    scheduleNavigation()
    return stop
  }, 'harness-relay-mcp: open linked session')
}
