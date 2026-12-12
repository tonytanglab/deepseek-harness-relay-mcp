import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { resolveConfig } from '../src/config.js'
import { McpHttpFacade } from '../src/mcp-http/index.js'
import { RelayFacade } from '../src/relay-broker/index.js'
import { createServer } from '../src/server.js'
import { StdioProxyFacade } from '../src/stdio-proxy/index.js'
import type { PersistedRun, RunSnapshot } from '../src/types.js'

const serviceId = randomUUID()

function record(index: number, status: RunSnapshot['status'] = 'succeeded', text = 'result'): PersistedRun {
  const sessionId = `session-${index}`
  const startedAt = new Date(1_800_000_000_000 + index).toISOString()
  return {
    baselineSeq: 0, promptRpcId: `rpc-${index}`,
    snapshot: {
      runId: randomUUID(), serviceId, sessionId, sessionReused: false, parentRunId: null,
      workspace: tmpdir(), webUrl: `http://127.0.0.1:3080/?sessionId=${sessionId}`, status,
      modelSelection: { provider: 'demo', model: 'model' }, permissionPreset: 'read-only',
      agentPreset: null, modelDefaultRestore: 'not-needed', warnings: [], task: 'private prompt',
      taskPersisted: true, taskImageCount: 0, cancelRequested: false, startedAt,
      finishedAt: status === 'running' ? null : startedAt, promptAdmission: 'accepted', promptMessageId: 'm',
      assistantText: text, assistantTextBytes: Buffer.byteLength(text), assistantTextTruncated: false,
      lastEventSeq: 1, error: null,
    },
  }
}

async function fixture(t: TestContext, runs: PersistedRun[], fetchImpl?: typeof fetch) {
  const directory = await mkdtemp(join(tmpdir(), 'relay-list-runs-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const stateFile = join(directory, 'state.json')
  const source = JSON.stringify({ schemaVersion: 2, services: [], runs, operations: [], permissionLeases: [] })
  await writeFile(stateFile, source, 'utf8')
  const config = resolveConfig({ DSH_RELAY_STATE_FILE: stateFile })
  config.rpcTimeoutMs = 150
  config.runStallMs = Number.MAX_SAFE_INTEGER
  const relay = new RelayFacade(config, fetchImpl ?? (async () => { throw new Error('Unexpected Host request') }), undefined, { stateStore: { permissions: {
    platform: 'linux', async restrict() {}, async check() { return { restricted: true } },
  } } })
  const server = createServer(relay, config)
  const client = new Client({ name: 'run-list-test', version: '1' })
  const [local, remote] = InMemoryTransport.createLinkedPair()
  await server.connect(remote)
  await client.connect(local)
  t.after(async () => { await client.close(); await server.close() })
  const list = async (args: Record<string, unknown> = {}) => {
    const response = await client.callTool({ name: 'list_runs', arguments: args })
    assert.notEqual(response.isError, true)
    return response.structuredContent as {
      runs: Array<{ runId: string; sessionId: string; status: string }>
      total: number; nextCursor: string | null; staleRunIds: string[]
    }
  }
  return { client, list, source, stateFile, directory, relay, config }
}

// Use an isolated loopback authority and the production proxy. Never contact a user's Harness from a test.
async function proxyClient(t: TestContext, { directory, relay, config }: Awaited<ReturnType<typeof fixture>>) {
  const token = 'P'.repeat(43)
  const tokenFile = join(directory, 'relay-token')
  const descriptorFile = join(directory, 'relay-endpoint.json')
  let facade: McpHttpFacade
  const http = createHttpServer((req, res) => { void facade.handle(req, res) })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const host = `127.0.0.1:${address.port}`
  const hostWebUrl = `http://${host}/`
  facade = new McpHttpFacade({
    token, allowedHosts: [host], allowedOrigins: [], maxBodyBytes: 65536, maxConcurrent: 4,
    requestsPerMinute: 100, drainTimeoutMs: 100,
  }, principal => createServer(relay, config, undefined, principal))
  const runtime = { schemaVersion: 1, authorityId: 'test-list', mode: 'embedded', ownerEpoch: 1, updatedAt: new Date().toISOString() }
  await writeFile(tokenFile, token, { encoding: 'utf8', mode: 0o600 })
  await writeFile(descriptorFile, JSON.stringify({
    ...runtime, hostWebUrl, mcpUrl: `${hostWebUrl}plugins/dsh-relay/mcp`, tokenFilePath: tokenFile,
  }), 'utf8')
  await writeFile(join(directory, 'relay-status.json'), JSON.stringify({
    ...runtime, state: 'ready', instanceId: runtime.authorityId, ownerPid: process.pid, processStartedAt: runtime.updatedAt,
    hostIdentity: hostWebUrl, profile: 'web', dshHome: directory, lastError: null,
  }), 'utf8')
  const proxy = new StdioProxyFacade({ descriptorFile, clientPrincipalId: 'codex:user', requestTimeoutMs: 5_000 })
  const [local, remote] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'run-list-proxy', version: '1' })
  t.after(async () => {
    await client.close()
    await proxy.close()
    await facade.drain()
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  await proxy.connect(remote)
  await client.connect(local)
  return client
}

test('list_runs bounds both MCP representations for a large archive without rewriting it', async t => {
  const text = '报告正文'.repeat(750)
  const records = Array.from({ length: 1_168 }, (_, i) => record(i, 'succeeded', text))
  const data = await fixture(t, records)
  const { source, stateFile } = data
  const client = await proxyClient(t, data)
  const started = performance.now()
  const response = await client.callTool({ name: 'list_runs', arguments: {} })
  assert.notEqual(response.isError, true)
  const bytes = Buffer.byteLength(JSON.stringify(response))
  t.diagnostic(`list_runs: ${records.length} stored runs, ${bytes} bytes, ${Math.round(performance.now() - started)} ms through proxy + HTTP`)
  assert.ok(bytes < 64 * 1024, `list_runs returned ${bytes} bytes`)
  const page = response.structuredContent as { runs: Record<string, unknown>[]; total: number }
  assert.equal(page.total, records.length)
  assert.equal(page.runs.length, 20)
  assert.equal(page.runs[0]?.sessionId, 'session-1167')
  assert.ok(page.runs.every(item => !('assistantText' in item || 'task' in item || 'pendingInteractions' in item)))
  assert.ok(!JSON.stringify(response).includes('报告正文'))
  assert.ok(await readFile(stateFile, 'utf8') === source, 'read-only listing changed the durable archive')
  const next = await client.callTool({ name: 'list_runs', arguments: { cursor: page.runs.at(-1)?.runId, limit: 1 } })
  assert.equal((next.structuredContent as { runs: RunSnapshot[] }).runs[0]?.sessionId, 'session-1147')
  const detail = await client.callTool({ name: 'get_run', arguments: { runId: page.runs[0]?.runId } })
  assert.equal((detail.structuredContent as RunSnapshot).assistantText, text)
})

test('list_runs scopes cursors to a service and visits tied timestamps once across pages', async t => {
  const records = [record(1), record(2), record(3), record(4), record(5)]
  const other = randomUUID()
  records[1]!.snapshot.serviceId = other
  records[2]!.snapshot.startedAt = records[3]!.snapshot.startedAt
  const { client, list } = await fixture(t, records)
  const first = await list({ serviceId, limit: 2 })
  assert.equal(first.total, 4)
  assert.ok(first.nextCursor)
  const second = await list({ serviceId, limit: 2, cursor: first.nextCursor })
  assert.equal(second.nextCursor, null)
  const ids = [...first.runs, ...second.runs].map(item => item.runId)
  assert.equal(ids.length, 4)
  assert.deepEqual(new Set(ids), new Set(records.filter(r => r.snapshot.serviceId === serviceId).map(r => r.snapshot.runId)))
  for (const args of [{ limit: 0 }, { limit: 51 }, { cursor: randomUUID() }, { serviceId: other, cursor: first.nextCursor }]) {
    const bad = await client.callTool({ name: 'list_runs', arguments: args })
    assert.equal(bad.isError, true)
  }
  assert.equal((await list({ serviceId: randomUUID() })).runs.length, 0)
})

test('list_runs skips off-page history and isolates a slow run while reconciling its peers', async t => {
  const records = [record(1, 'running'), record(2, 'running'), record(3, 'running'), record(4)]
  const calls: string[] = []
  const delayed = Promise.withResolvers<Response>()
  let signal: AbortSignal | null | undefined
  let rpcId = ''
  const { list } = await fixture(t, records, async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as { method: string; rpcId: string; payload: { sessionId: string } }
    const session = request.payload.sessionId
    calls.push(session ?? request.method)
    if (session === 'session-2') {
      signal = init?.signal
      rpcId = request.rpcId
      return delayed.promise
    }
    const value = request.method === 'session.list'
      ? { items: records.map(r => ({ sessionId: r.snapshot.sessionId, running: false })) }
      : { events: [
        { event: { type: 'user/message', seq: 1, time: 1, data: { id: 'm', source: { rpcId: 'rpc-3' } } } },
        { event: { type: 'turn/end', seq: 2, time: 2, data: { reason: { kind: 'completed' } } } },
      ], hasMore: false }
    return new Response(JSON.stringify({ type: 'server-response', rpcId: request.rpcId, result: { ok: true, value } }))
  })
  assert.equal((await list({ limit: 1 })).runs[0]?.status, 'succeeded')
  assert.deepEqual(calls, [])
  const active = await list({ activeOnly: true, limit: 2 })
  assert.deepEqual(active.staleRunIds, [records[1]!.snapshot.runId])
  assert.deepEqual(active.runs.map(r => r.status), ['succeeded', 'running'])
  assert.deepEqual(calls.sort(), ['session-2', 'session-3', 'session.list'])
  assert.equal(signal?.aborted, true)
  const events = [
    { event: { type: 'user/message', seq: 1, time: 1, data: { id: 'm', source: { rpcId: 'rpc-2' } } } },
    { event: { type: 'turn/end', seq: 2, time: 2, data: { reason: { kind: 'completed' } } } },
  ]
  delayed.resolve(new Response(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value: { events, hasMore: false } } })))
  await new Promise(resolve => setImmediate(resolve))
  const remaining = await list({ activeOnly: true, limit: 1 })
  assert.equal(remaining.runs[0]?.sessionId, 'session-2', 'a late response must not finalize a stale run')
  assert.deepEqual(remaining.staleRunIds, [records[1]!.snapshot.runId])
})

test('a failed session list returns marked snapshots without writing or failing the whole page', async t => {
  const run = record(1, 'running')
  const { list, source, stateFile } = await fixture(t, [run], async () => { throw new Error('offline') })
  const page = await list()
  assert.deepEqual(page.staleRunIds, [run.snapshot.runId])
  assert.equal(page.runs[0]?.status, 'running')
  assert.equal(await readFile(stateFile, 'utf8'), source)
})
