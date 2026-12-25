import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { InProcessPermissionProvider, PermissionGatewayFacade } from '../src/permission-gateway/index.js'
import { RelayFacade } from '../src/relay-broker/index.js'
import { RelayStateStore } from '../src/state-store.js'

test('selects the model, enforces read-only, then submits the task', async () => {
  const calls: Array<{ method: string; payload: Record<string, unknown>; rpcId: string }> = []
  let historyCalls = 0
  let taskRpcId = ''
  const fakeFetch: typeof fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body)) as { method: string; payload: Record<string, unknown>; rpcId: string }
    calls.push(request)
    let value: unknown
    switch (request.method) {
      case 'host.describe': value = {}; break
      case 'workspace.create': value = { workspace: { workspaceId: 'workspace-1', path: request.payload.path, sessionIds: [] } }; break
      case 'workspace.list': value = { items: [{ workspaceId: 'workspace-1', path: fileURLToPath(new URL('../', import.meta.url)), sessionIds: [] }] }; break
      case 'session.create': value = { sessionId: 'session-1', agentPreset: 'standard' }; break
      case 'settings.describe': value = { writable: false, namespaces: [] }; break
      case 'session.selectModel': value = { selected: { provider: 'kimi-coding', model: 'k3', reasoningEffort: 'max' } }; break
      case 'session.list': value = { items: [{ sessionId: 'session-1', running: false, agentPreset: 'standard', projections: { asOfSeq: 6 } }] }; break
      case 'commands/execute': value = { commandId: 'command-1', result: { kind: 'success', text: 'preset read-only' } }; break
      case 'session.prompt': taskRpcId = request.rpcId; value = { accepted: true }; break
      case 'session.history': {
        historyCalls += 1
        if (historyCalls === 1) value = { events: [], hasMore: false, projections: { values: { permissions: { currentValue: 'read-only' } } } }
        else if (historyCalls === 2) value = { events: [{ event: { type: 'permission/preset', seq: 1, time: 1, data: {} } }], hasMore: false }
        else value = { events: [
          { event: { type: 'user/message', seq: 2, time: 2, data: { id: 'message-1', source: { kind: 'user', rpcId: taskRpcId } } } },
          { event: { type: 'user/message', seq: 3, time: 3, data: { id: 'runtime-context', source: { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt' } } } },
          { event: { type: 'assistant/message', seq: 4, time: 4, data: { message: { content: [{ type: 'text', text: 'partial' }] } } } },
          { event: { type: 'turn/end', seq: 5, time: 5, data: { reason: { kind: 'error', error: { code: 'TRANSPORT', message: 'retry' } } } } },
          { event: { type: 'assistant/message', seq: 6, time: 6, data: { message: { content: [{ type: 'text', text: 'reviewed' }] } } } },
          { event: { type: 'turn/end', seq: 7, time: 7, data: { reason: { kind: 'completed' } } } },
          { event: { type: 'user/message', seq: 8, time: 8, data: { id: 'other-user', source: { kind: 'user', rpcId: 'other-rpc' } } } },
          { event: { type: 'assistant/message', seq: 9, time: 9, data: { message: { content: 'other client result' } } } },
          { event: { type: 'turn/end', seq: 10, time: 10, data: { reason: { kind: 'completed' } } } },
        ], hasMore: false }
        break
      }
      default: throw new Error(`unexpected method: ${request.method}`)
    }
    return new Response(JSON.stringify({ type: 'server-response', rpcId: request.rpcId, result: { ok: true, value } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  const config = resolveConfig({
    DSH_RELAY_HOST_URL: 'http://127.0.0.1:3080/',
    DSH_RELAY_ALLOWED_WORKSPACE_ROOTS: fileURLToPath(new URL('../', import.meta.url)),
    DSH_RELAY_STATE_FILE: join(tmpdir(), `dsh-relay-${randomUUID()}.json`),
  })
  const relay = new RelayFacade(config, fakeFetch)
  const snapshot = await relay.startRun({
    workspace: fileURLToPath(new URL('../', import.meta.url)),
    task: 'review',
    provider: 'kimi-coding',
    model: 'k3',
    reasoningEffort: 'max',
    permissionPreset: 'read-only',
  })
  const selectionIndex = calls.findIndex(call => call.method === 'session.selectModel')
  const prompts = calls.filter(call => call.method === 'session.prompt')
  assert.ok(selectionIndex >= 0)
  assert.equal(calls.filter(call => call.method === 'commands/execute').length, 0)
  assert.equal((prompts[0]?.payload.content as Array<{ text: string }>)[0]?.text, 'review')
  assert.ok(selectionIndex < calls.indexOf(prompts[0]!))
  assert.equal(snapshot.permissionPreset, 'read-only')
  assert.equal(snapshot.promptAdmission, 'accepted')
  assert.equal(snapshot.status, 'succeeded')
  assert.equal(snapshot.assistantText, 'partial\n\nreviewed')
  const recovered = new RelayFacade(config, fakeFetch)
  const [restored] = await recovered.listRuns()
  assert.equal(restored?.runId, snapshot.runId)
  assert.equal(restored?.status, 'succeeded')
  assert.equal(restored?.task, '[prompt text not persisted]')
  assert.equal(restored?.taskPersisted, false)
})

test('defaults writes to native Auto review and restores the permission after completion', async () => {
  const workspace = fileURLToPath(new URL('../', import.meta.url))
  const config = resolveConfig({
    DSH_RELAY_HOST_URL: 'http://127.0.0.1:3080/',
    DSH_RELAY_STATE_FILE: join(tmpdir(), `dsh-relay-${randomUUID()}.json`),
  })
  const session = { preset: 'workspace-write' }
  const permissionSelections: string[] = []
  const permissionGateway = new PermissionGatewayFacade(new InProcessPermissionProvider(
    () => session,
    {
      names: ['read-only', 'workspace-write', 'danger-full-access', 'auto'],
      current: value => value.preset,
      set(value, preset) {
        permissionSelections.push(preset)
        value.preset = preset
      },
    },
  ))
  let promptRpcId: string | undefined
  const fakeFetch: typeof fetch = async (_input, init) => {
    const { rpcId, method } = JSON.parse(String(init?.body)) as { rpcId: string; method: string }
    let value: unknown
    switch (method) {
      case 'host.describe': value = {}; break
      case 'workspace.list': value = { items: [{ workspaceId: 'workspace-1', path: workspace, sessionIds: [] }] }; break
      case 'session.create': value = { sessionId: 'session-1', agentPreset: 'standard' }; break
      case 'session.prompt':
        assert.equal(session.preset, 'auto')
        promptRpcId = rpcId
        value = { accepted: true, messageId: 'message-1' }
        break
      case 'session.history':
        value = { hasMore: false, events: promptRpcId === undefined ? [] : [
          { event: { type: 'user/message', seq: 1, time: 1, data: { id: 'message-1', source: { kind: 'user', rpcId: promptRpcId } } } },
          { event: { type: 'assistant/message', seq: 2, time: 2, data: { message: { content: 'done' } } } },
          { event: { type: 'turn/end', seq: 3, time: 3, data: { reason: { kind: 'completed' } } } },
        ] }
        break
      case 'session.list': value = { items: [{ sessionId: 'session-1', running: false }] }; break
      default: throw new Error(`unexpected method: ${method}`)
    }
    return new Response(JSON.stringify({ rpcId, result: { ok: true, value } }))
  }
  const relay = new RelayFacade(config, fakeFetch, undefined, { permissionGateway })
  const run = await relay.startRun({
    workspace,
    task: 'write',
    reviewTargets: ['output.txt'],
    contextReadScope: ['.'],
    writeScope: ['output.txt'],
  })
  assert.equal(run.permissionPreset, 'auto')
  assert.equal(run.status, 'succeeded')
  assert.deepEqual(permissionSelections, ['auto', 'workspace-write'])
  const recovered = new RelayFacade(config, fakeFetch)
  assert.equal((await recovered.listRuns())[0]?.permissionPreset, 'auto')
  const saved = await new RelayStateStore(config.stateFile).load()
  assert.equal(saved?.permissionLeases[0]?.grantedPermission, 'auto')
  assert.equal(saved?.permissionLeases[0]?.state, 'released')
})

test('defaults startRun without writeScope to native Auto review and supports on-demand danger-full-access escalation via replyRun', async () => {
  const workspace = fileURLToPath(new URL('../', import.meta.url))
  const config = resolveConfig({
    DSH_RELAY_HOST_URL: 'http://127.0.0.1:3080/',
    DSH_RELAY_STATE_FILE: join(tmpdir(), `dsh-relay-${randomUUID()}.json`),
  })
  const session = { preset: 'read-only' }
  const permissionSelections: string[] = []
  const permissionGateway = new PermissionGatewayFacade(new InProcessPermissionProvider(
    () => session,
    {
      names: ['read-only', 'workspace-write', 'danger-full-access', 'auto'],
      current: value => value.preset,
      set(value, preset) {
        permissionSelections.push(preset)
        value.preset = preset
      },
    },
  ))
  let turn = 0
  let sessionCreated = false
  const events: Array<{ event: Record<string, unknown> }> = []
  const fakeFetch: typeof fetch = async (_input, init) => {
    const { rpcId, method } = JSON.parse(String(init?.body)) as { rpcId: string; method: string }
    let value: unknown
    switch (method) {
      case 'host.describe': value = {}; break
      case 'workspace.list': value = { items: [{ workspaceId: 'workspace-1', path: workspace, sessionIds: sessionCreated ? ['session-1'] : [] }] }; break
      case 'session.create': sessionCreated = true; value = { sessionId: 'session-1', agentPreset: 'standard' }; break
      case 'session.prompt': {
        turn += 1
        assert.equal(session.preset, turn === 1 ? 'auto' : 'danger-full-access')
        const baseSeq = (turn - 1) * 3
        events.push(
          { event: { type: 'user/message', seq: baseSeq + 1, time: baseSeq + 1, data: { id: `message-${turn}`, source: { kind: 'user', rpcId } } } },
          { event: { type: 'assistant/message', seq: baseSeq + 2, time: baseSeq + 2, data: { message: { content: `done-${turn}` } } } },
          { event: { type: 'turn/end', seq: baseSeq + 3, time: baseSeq + 3, data: { reason: { kind: 'completed' } } } },
        )
        value = { accepted: true, messageId: `message-${turn}` }
        break
      }
      case 'session.history':
        value = { hasMore: false, events }
        break
      case 'session.list': value = { items: [{ sessionId: 'session-1', running: false }] }; break
      default: throw new Error(`unexpected method: ${method}`)
    }
    return new Response(JSON.stringify({ rpcId, result: { ok: true, value } }))
  }
  const relay = new RelayFacade(config, fakeFetch, undefined, { permissionGateway })
  const firstRun = await relay.startRun({
    workspace,
    task: 'inspect without writeScope',
  })
  assert.equal(firstRun.permissionPreset, 'auto')
  assert.equal(firstRun.status, 'succeeded')

  await assert.rejects(
    relay.replyRun(firstRun.runId, { task: 'escalate', permissionPreset: 'danger-full-access' }),
    /confirmedDangerousPermission=true/,
  )

  const escalated = await relay.replyRun(firstRun.runId, {
    task: 'escalate to full access',
    permissionPreset: 'danger-full-access',
    confirmedDangerousPermission: true,
  })
  assert.equal(escalated.permissionPreset, 'danger-full-access')
  assert.equal(escalated.status, 'succeeded')
  assert.deepEqual(permissionSelections, ['auto', 'read-only', 'danger-full-access', 'read-only'])
  const saved = await new RelayStateStore(config.stateFile).load()
  assert.deepEqual(saved?.permissionLeases.map(lease => [lease.grantedPermission, lease.state]), [
    ['auto', 'released'],
    ['danger-full-access', 'released'],
  ])
})
