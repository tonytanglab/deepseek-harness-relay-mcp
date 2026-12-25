import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { resolveConfig } from '../src/config.js'
import {
  createTypertHarnessGateway,
  HostRpcError,
  type TypertGatewayPort,
  type TypertPeerScope,
} from '../src/harness-gateway/index.js'
import { PermissionGatewayFacade, type PermissionProvider } from '../src/permission-gateway/index.js'
import { RelayFacade } from '../src/relay-broker/index.js'

const peer: TypertPeerScope = {
  id: 'relay-test-peer', ctx: {}, principal: { kind: 'owner' },
  signal: new AbortController().signal, interactions: 'none',
  async dispose() {},
}

test('Typert adapter consumes Workspace and Session baselines from Harness 0.1.2 streams', async () => {
  const typert = new RecordingTypertGateway()
  const gateway = createTypertHarnessGateway(typert, permissions(), peer)

  assert.deepEqual(await gateway.listWorkspaces(), {
    items: [workspace],
    archivedSessionIds: ['archived-1'],
  })
  assert.deepEqual(await gateway.listSessions(), [{
    sessionId: 'session-1',
    updatedAt: 1,
    running: false,
    blank: false,
    projections: { asOfSeq: 8, values: { agentPreset: 'coding' } },
    agentPreset: 'coding',
  }])
  assert.deepEqual(typert.streamCalls.map(call => `${call.namespace}.${call.method}`), ['workspace.follow'])
  assert.deepEqual(typert.invokeCalls[0], { namespace: 'session', method: 'list', args: { _request: {} }, peer })
  assert.equal(typert.invokeCalls[0]?.peer, peer)
  assert.equal(typert.streamCalls[0]?.peer, peer)
})

test('listCapabilities preserves the Host default, reasoning options, provider failures and presets', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'relay-typert-catalog-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const models = {
    default: { provider: 'demo', model: 'model' },
    routableProviders: ['demo'],
    groups: [{ id: 'demo', name: 'Demo', models: [{
      id: 'model', name: 'Model', reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
    }] }],
    failures: [{ id: 'offline', name: 'Offline', message: 'catalog offline' }],
  }
  const presets = { items: [{ id: 'coding' }] }
  const gateway = createTypertHarnessGateway({
    async invoke(request) {
      assert.equal(request.peer, peer)
      assert.deepEqual(request.args, {})
      if (request.namespace === 'models' && request.method === 'catalog') return models
      if (request.namespace === 'agentPresets' && request.method === 'list') return presets
      throw new Error(`unexpected invocation ${request.namespace}.${request.method}`)
    },
    async stream() { throw new Error('unexpected stream') },
  }, permissions(), peer)
  const config = resolveConfig({ DSH_RELAY_STATE_FILE: join(stateDir, 'state.json') })
  const relay = new RelayFacade(config, fetch, gateway)
  assert.deepEqual(await relay.listCapabilities(), {
    models, presets, permissionPresets: ['read-only', 'workspace-write', 'danger-full-access'],
  })
})

test('Typert adapter falls back only when the Host does not export models/catalog', async () => {
  const calls: string[] = []
  const catalog = { groups: [{ id: 'demo', models: [{ id: 'model' }] }] }
  let failure = { code: 'gateway/invocation-unavailable', details: { endpoint: 'models/catalog' } }
  const gateway = createTypertHarnessGateway({
    async invoke(request) {
      assert.equal(request.peer, peer)
      assert.deepEqual(request.args, {})
      calls.push(`${request.namespace}.${request.method}`)
      if (request.namespace === 'models') throw Object.assign(new Error('catalog error'), failure)
      return catalog
    },
    async stream() { throw new Error('unexpected stream') },
  }, permissions(), peer)
  assert.deepEqual(await gateway.listModels(), catalog)
  assert.deepEqual(calls.splice(0), ['models.catalog', 'session.modelCatalog'])
  for (const error of [
    { code: 'gateway/invocation-unavailable', details: { endpoint: 'llm/listProviders' } },
    { code: 'gateway/forbidden', details: { endpoint: 'models/catalog' } },
    { code: 'gateway/context-unavailable', details: { endpoint: 'models/catalog' } },
    { code: 'gateway/peer-disposed', details: { endpoint: 'models/catalog' } },
    { code: 'gateway/definition-unavailable', details: { endpoint: 'models/catalog' } },
    { code: 'remote-access/denied', details: { endpoint: 'models/catalog' } },
    { code: 'gateway/internal', details: { endpoint: 'models/catalog' } },
  ]) {
    failure = error
    await assert.rejects(gateway.listModels(), error)
    assert.deepEqual(calls.splice(0), ['models.catalog'])
  }
})

test('Typert adapter surfaces the legacy catalog failure without repeating discovery', async () => {
  const calls: string[] = []
  const gateway = createTypertHarnessGateway({
    async invoke({ namespace, method }) {
      calls.push(`${namespace}.${method}`)
      const code = namespace === 'models' ? 'gateway/invocation-unavailable' : 'gateway/service-unavailable'
      throw Object.assign(new Error('unavailable'), { code })
    },
    async stream() { throw new Error('unexpected stream') },
  }, permissions(), peer)
  await assert.rejects(gateway.listModels(), { code: 'gateway/service-unavailable', retryable: true })
  assert.deepEqual(calls, ['models.catalog', 'session.modelCatalog'])
})

test('Typert adapter maps Session follow/events history and current projections', async () => {
  const typert = new RecordingTypertGateway()
  const gateway = createTypertHarnessGateway(typert, permissions(), peer)

  const latest = await gateway.readHistory({ sessionId: 'session-1', maxMessages: 100 })
  assert.equal(latest.events[0]?.event.type, 'assistant/message')
  assert.equal(latest.projections?.asOfSeq, 8)

  const previous = await gateway.readHistory({ sessionId: 'session-1', maxMessages: 100, beforeSeq: 8 })
  assert.equal(previous.events[0]?.event.seq, 4)
  assert.deepEqual(typert.invokeCalls.at(-1), {
    namespace: 'session',
    method: 'events',
    peer,
    args: {
      request: {
        address: { kind: 'session', sessionId: 'session-1' },
        throughSeq: 8,
        beforeSeq: 8,
        maxMessages: 100,
      },
    },
  })
})

test('Typert adapter falls back to session.page only when the Host lacks session/events', async () => {
  const calls: string[] = []
  let failure: { code: string; details?: Record<string, unknown> } = {
    code: 'gateway/invocation-unavailable',
    details: { endpoint: 'session/events' },
  }
  const gateway = createTypertHarnessGateway({
    async invoke(request) {
      assert.equal(request.peer, peer)
      calls.push(`${request.namespace}.${request.method}`)
      if (request.namespace === 'session' && request.method === 'events') {
        throw Object.assign(new Error('history error'), failure)
      }
      if (request.namespace === 'session' && request.method === 'page') {
        return { records: [{ type: 'event', event: event(4) }], hasMore: false }
      }
      throw new Error(`unexpected invocation ${request.namespace}.${request.method}`)
    },
    async stream() {
      return values({
        type: 'snapshot',
        cursor: 8,
        records: [{ type: 'event', event: event(8) }],
        hasMore: true,
        projections: { asOfSeq: 8, values: {} },
      })
    },
  }, permissions(), peer)

  const fallbackResult = await gateway.readHistory({ sessionId: 'session-1', maxMessages: 100, beforeSeq: 8 })
  assert.equal(fallbackResult.events[0]?.event.seq, 4)
  assert.deepEqual(calls.splice(0), ['session.events', 'session.page'])

  failure = { code: 'gateway/invocation-unavailable' }
  await gateway.readHistory({ sessionId: 'session-1', maxMessages: 100, beforeSeq: 8 })
  assert.deepEqual(calls.splice(0), ['session.events', 'session.page'])

  for (const error of [
    { code: 'gateway/invocation-unavailable', details: { endpoint: 'sessionQuery/observe' } },
    { code: 'gateway/forbidden', details: { endpoint: 'session/events' } },
    { code: 'gateway/internal', details: { endpoint: 'session/events' } },
    { code: 'session/not-found', details: { endpoint: 'session/events' } },
  ]) {
    failure = error
    await assert.rejects(gateway.readHistory({ sessionId: 'session-1', maxMessages: 100, beforeSeq: 8 }), { code: error.code })
    assert.deepEqual(calls.splice(0), ['session.events'])
  }
})

test('Typert adapter opens paths via desktopFiles.open and falls back to session.openWorkspacePath only when unavailable', async () => {
  const calls: string[] = []
  let failure: { code: string; details?: Record<string, unknown> } | undefined
  const gateway = createTypertHarnessGateway({
    async invoke(request) {
      assert.equal(request.peer, peer)
      assert.deepEqual(request.args, { request: { path: 'D:\\workspace\\file.ts' } })
      calls.push(`${request.namespace}.${request.method}`)
      if (request.namespace === 'desktopFiles' && request.method === 'open') {
        if (failure !== undefined) throw Object.assign(new Error('open error'), failure)
        return { opened: true }
      }
      if (request.namespace === 'session' && request.method === 'openWorkspacePath') {
        return { opened: true }
      }
      throw new Error(`unexpected invocation ${request.namespace}.${request.method}`)
    },
    async stream() { throw new Error('unexpected stream') },
  }, permissions(), peer)

  await gateway.openPath('D:\\workspace\\file.ts')
  assert.deepEqual(calls.splice(0), ['desktopFiles.open'])

  failure = { code: 'gateway/invocation-unavailable', details: { endpoint: 'desktopFiles/open' } }
  await gateway.openPath('D:\\workspace\\file.ts')
  assert.deepEqual(calls.splice(0), ['desktopFiles.open', 'session.openWorkspacePath'])

  failure = { code: 'gateway/invocation-unavailable' }
  await gateway.openPath('D:\\workspace\\file.ts')
  assert.deepEqual(calls.splice(0), ['desktopFiles.open', 'session.openWorkspacePath'])

  for (const error of [
    { code: 'gateway/invocation-unavailable', details: { endpoint: 'fs/resolve' } },
    { code: 'gateway/forbidden', details: { endpoint: 'desktopFiles/open' } },
    { code: 'gateway/internal', details: { endpoint: 'desktopFiles/open' } },
    { code: 'gateway/bad-request', details: { endpoint: 'desktopFiles/open' } },
  ]) {
    failure = error
    await assert.rejects(gateway.openPath('D:\\workspace\\file.ts'), { code: error.code })
    assert.deepEqual(calls.splice(0), ['desktopFiles.open'])
  }
})

test('Typert cancels a slow list history read without disposing its shared Peer', async () => {
  const controller = new AbortController()
  const waiting = Promise.withResolvers<void>()
  const gateway = createTypertHarnessGateway({
    async invoke(request) {
      assert.equal(request.signal, controller.signal)
      return { items: [] }
    },
    async stream({ signal }) {
      assert.ok(signal)
      waiting.resolve()
      return new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    },
  }, permissions(), peer)
  await gateway.listSessions(controller.signal)
  const reading = gateway.readHistory({ sessionId: 'session-1', maxMessages: 100 }, controller.signal)
  await waiting.promise
  controller.abort()
  await assert.rejects(reading, HostRpcError)
  assert.equal(peer.signal.aborted, false)
})

test('Typert adapter persists the Relay request id before direct prompt dispatch', async () => {
  const order: string[] = []
  const typert = new RecordingTypertGateway(order)
  const gateway = createTypertHarnessGateway(typert, permissions(), peer)

  const accepted = await gateway.submitPrompt(
    'session-1',
    'queue',
    [{ type: 'text', text: 'review' }],
    'relay-request-1',
    async rpcId => { order.push(`persist:${rpcId}`) },
  )

  assert.deepEqual(accepted, { accepted: true, rpcId: 'relay-request-1' })
  assert.deepEqual(order, ['persist:relay-request-1', 'invoke:session.prompt'])
  assert.deepEqual(typert.invokeCalls.at(-1)?.args, {
    request: {
      requestId: 'relay-request-1',
      sessionId: 'session-1',
      mode: 'queue',
      content: [{ type: 'text', text: 'review' }],
    },
  })
})

test('Typert adapter preserves new namespaced business and transient error codes', async () => {
  const business = createTypertHarnessGateway(new ThrowingTypertGateway('session/not-found'), permissions(), peer)
  await assert.rejects(business.listSessions(), (error: unknown) => {
    assert(error instanceof HostRpcError)
    assert.equal(error.code, 'session/not-found')
    assert.equal(error.definitiveRejection, true)
    return true
  })

  const transient = createTypertHarnessGateway(new ThrowingTypertGateway('gateway/internal'), permissions(), peer)
  await assert.rejects(transient.listSessions(), (error: unknown) => {
    assert(error instanceof HostRpcError)
    assert.equal(error.code, 'gateway/internal')
    assert.equal(error.retryable, true)
    return true
  })

  const unavailable = createTypertHarnessGateway(new ThrowingTypertGateway('gateway/context-unavailable'), permissions(), peer)
  await assert.rejects(unavailable.listSessions(), (error: unknown) => {
    assert(error instanceof HostRpcError)
    assert.equal(error.code, 'gateway/context-unavailable')
    assert.equal(error.retryable, true)
    return true
  })
})

test('Typert adapter preserves Host rejection after its Peer is disposed on both call paths', async () => {
  const lifetime = new AbortController()
  const scopedPeer: TypertPeerScope = {
    ...peer, signal: lifetime.signal,
    async dispose() { lifetime.abort() },
  }
  const validate = (request: Parameters<TypertGatewayPort['invoke']>[0]) => {
    assert.equal(request.peer, scopedPeer)
    if (request.peer.signal.aborted) {
      throw Object.assign(new Error('the calling Peer has been disposed'), { code: 'gateway/peer-disposed' })
    }
  }
  const gateway = createTypertHarnessGateway({
    async invoke(request) { validate(request); return { items: [] } },
    async stream(request) { validate(request); return values({ type: 'baseline', value: { items: [], archivedSessionIds: [] } }) },
  }, permissions(), scopedPeer)
  assert.deepEqual(await gateway.listSessions(), [])
  await gateway.listWorkspaces()
  await scopedPeer.dispose()
  for (const operation of [() => gateway.listSessions(), () => gateway.listWorkspaces()]) {
    await assert.rejects(operation, (error: unknown) => {
      assert(error instanceof HostRpcError)
      assert.equal(error.code, 'gateway/peer-disposed')
      return true
    })
  }
})

const workspace = {
  workspaceId: 'workspace-1',
  path: 'D:\\workspace',
  title: 'workspace',
  sessionIds: ['session-1'],
  createdAt: '2026-08-31T00:00:00.000Z',
  updatedAt: '2026-08-31T00:00:00.000Z',
}

class RecordingTypertGateway implements TypertGatewayPort {
  readonly invokeCalls: Array<Parameters<TypertGatewayPort['invoke']>[0]> = []
  readonly streamCalls: Array<Parameters<TypertGatewayPort['stream']>[0]> = []

  constructor(private readonly order: string[] = []) {}

  async invoke(request: Parameters<TypertGatewayPort['invoke']>[0]): Promise<unknown> {
    assert.equal(request.peer, peer, 'new Host requires the exact admitted Peer on unary calls')
    this.invokeCalls.push(request)
    this.order.push(`invoke:${request.namespace}.${request.method}`)
    if (request.namespace === 'session' && request.method === 'list') {
      return {
        items: [{
          sessionId: 'session-1', updatedAt: 1, running: false, blank: false,
          projections: { asOfSeq: 8, values: { agentPreset: 'coding' } },
        }],
      }
    }
    if (request.namespace === 'session' && request.method === 'events') {
      return { records: [{ type: 'event', event: event(4) }], hasMore: false }
    }
    if (request.namespace === 'session' && request.method === 'prompt') return { accepted: true }
    throw new Error(`unexpected invocation ${request.namespace}.${request.method}`)
  }

  async stream(request: Parameters<TypertGatewayPort['stream']>[0]): Promise<AsyncIterable<unknown>> {
    assert.equal(request.peer, peer, 'new Host requires the exact admitted Peer on streams')
    this.streamCalls.push(request)
    if (request.namespace === 'workspace' && request.method === 'follow') {
      return values({ type: 'baseline', value: { items: [workspace], archivedSessionIds: ['archived-1'] } })
    }
    if (request.namespace === 'session' && request.method === 'follow') {
      return values({
        type: 'snapshot',
        cursor: 8,
        records: [{ type: 'event', event: event(8) }],
        hasMore: true,
        projections: { asOfSeq: 8, values: { permissions: { currentValue: 'workspace-write' } } },
      })
    }
    throw new Error(`unexpected stream ${request.namespace}.${request.method}`)
  }
}

class ThrowingTypertGateway implements TypertGatewayPort {
  constructor(private readonly code: string) {}
  async invoke(): Promise<unknown> {
    throw Object.assign(new Error('fixture failure'), { code: this.code, details: { fixture: true } })
  }
  async stream(): Promise<AsyncIterable<unknown>> { return values() }
}

function permissions(): PermissionGatewayFacade {
  let current = 'workspace-write' as const
  const provider: PermissionProvider = {
    async readCurrent() { return current },
    async select(_sessionId, preset) { current = preset as typeof current; return { accepted: true } },
  }
  return new PermissionGatewayFacade(provider)
}

function event(seq: number) {
  return {
    type: 'assistant/message',
    seq,
    time: seq,
    data: { message: { content: [{ type: 'text', text: `result-${seq}` }] } },
  }
}

async function* values(...items: unknown[]): AsyncGenerator<unknown> {
  yield* items
}
