import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { RelayConfig } from '../src/config.js'
import type { RelayFacade } from '../src/relay-broker/index.js'
import { createServer } from '../src/server.js'
import type { RunSnapshot } from '../src/types.js'

test('exposes setup and monitoring Facades as read-only MCP tools', async () => {
  ;(globalThis as Record<string, unknown>).__DSH_RELAY_VERSION__ = 'test'
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const dispatched: Array<Record<string, unknown>> = []
  const relay = {
    async getRun(runId: string): Promise<RunSnapshot> {
      return snapshot(runId)
    },
    async listWorkspaces() {
      return {
        mode: 'harness-registry',
        roots: [],
        workspaces: [{ workspaceId: 'workspace-1', path: 'D:\\work\\demo', title: 'demo', sessionCount: 2 }],
      }
    },
    async listWorkspaceSessions() {
      return {
        workspace: { workspaceId: 'workspace-1', path: 'D:\\work\\demo', title: 'demo' },
        sessions: [],
      }
    },
    async startRun(input: Record<string, unknown>): Promise<RunSnapshot> {
      dispatched.push(input)
      return snapshot('5f502f03-3a5e-4e3d-9b18-373306961a79')
    },
    async waitRun(runId: string): Promise<RunSnapshot> {
      return snapshot(runId)
    },
    async replyRun(runId: string): Promise<RunSnapshot> {
      return snapshot(runId)
    },
    async cancelRun(runId: string): Promise<RunSnapshot> {
      return { ...snapshot(runId), status: 'cancelled', finishedAt: '2026-08-19T00:01:00.000Z' }
    },
  } as unknown as RelayFacade
  const server = createServer(relay, config())
  const client = new Client({ name: 'product-tools-test', version: '1.0.0' })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  try {
    const tools = await client.listTools()
    for (const name of [
      'setup_plan',
      'setup_doctor',
      'get_run_summary',
      'read_notifications',
      'list_workspaces',
      'list_workspace_sessions',
    ]) {
      const tool = tools.tools.find(item => item.name === name)
      assert.notEqual(tool, undefined)
      assert.equal(tool?.annotations?.readOnlyHint, true)
      assert.equal(tool?.annotations?.destructiveHint, false)
      assert.notEqual(tool?.outputSchema, undefined)
    }

    const setupPlan = await client.callTool({ name: 'setup_plan', arguments: setupArguments() })
    assert.equal((setupPlan.structuredContent as { ready?: boolean }).ready, true)
    assert.equal((setupPlan.structuredContent as { writeAuthorized?: boolean }).writeAuthorized, false)

    const setupDoctor = await client.callTool({
      name: 'setup_doctor',
      arguments: { ...setupArguments(), facts: { nodeExecutableExists: true, relayEntryExists: true } },
    })
    assert.equal((setupDoctor.structuredContent as { schemaVersion?: number }).schemaVersion, 1)

    const antigravity = await client.callTool({
      name: 'setup_doctor',
      arguments: { ...setupArguments(), client: 'antigravity' },
    })
    assert.notEqual(antigravity.isError, true)
    assert.equal((antigravity.structuredContent as { client?: string } | undefined)?.client, 'antigravity')

    const summary = await client.callTool({ name: 'get_run_summary', arguments: { runId: '5f502f03-3a5e-4e3d-9b18-373306961a79' } })
    assert.deepEqual(summary.structuredContent, {
      runId: '5f502f03-3a5e-4e3d-9b18-373306961a79',
      serviceId: 'service-1',
      webUrl: 'http://127.0.0.1:3080/?sessionId=session-1',
      status: 'running',
      permissionMode: 'read-only',
      startedAt: '2026-08-19T00:00:00.000Z',
      updatedAt: '2026-08-19T00:00:00.000Z',
      nextAction: 'wait',
      elapsedMs: 0,
      lastEventSeq: 1,
      provider: 'kimi-coding',
      model: 'k3',
      reasoningEffort: 'max',
    })

    const notifications = await client.callTool({ name: 'read_notifications', arguments: {} })
    assert.deepEqual(notifications.structuredContent, { notifications: [], nextCursor: '0' })

    const workspaces = await client.callTool({ name: 'list_workspaces', arguments: {} })
    assert.equal((workspaces.structuredContent as { mode?: string }).mode, 'harness-registry')
    const sessions = await client.callTool({ name: 'list_workspace_sessions', arguments: { workspace: 'D:\\work\\demo' } })
    assert.deepEqual((sessions.structuredContent as { sessions?: unknown[] }).sessions, [])

    const missingAuthorization = await client.callTool({
      name: 'start_review',
      arguments: { workspace: 'D:\\work\\demo', task: 'review', provider: 'kimi-coding', model: 'k3' },
    })
    assert.equal(missingAuthorization.isError, true)
    const missingRoute = await client.callTool({
      name: 'start_review',
      arguments: { workspace: 'D:\\work\\demo', task: 'review', authorizationBasis: 'explicit-user-request' },
    })
    assert.equal(missingRoute.isError, true)
    assert.equal(dispatched.length, 0)

    await client.callTool({
      name: 'start_review',
      arguments: {
        workspace: 'D:\\work\\demo', task: 'review', sessionMode: 'latest-idle',
        provider: 'kimi-coding', model: 'k3',
        reviewTargets: ['docs/plan.md'], contextReadScope: ['.'], excludedPaths: ['secrets'],
        authorizationBasis: 'explicit-user-request',
      },
    })
    assert.equal(dispatched[0]?.sessionMode, 'latest-idle')
    assert.equal(dispatched[0]?.permissionPreset, 'auto')
    assert.deepEqual(dispatched[0]?.reviewTargets, ['docs/plan.md'])
    assert.deepEqual(dispatched[0]?.contextReadScope, ['.'])
    assert.deepEqual(dispatched[0]?.excludedPaths, ['secrets'])
    assert.equal(dispatched[0]?.provider, 'kimi-coding')
    assert.equal(dispatched[0]?.model, 'k3')
    assert.equal(dispatched[0]?.authorizationBasis, 'explicit-user-request')

    await client.callTool({
      name: 'start_review',
      arguments: {
        workspace: 'D:\\work\\demo', task: 'strict review',
        provider: 'kimi-coding', model: 'k3',
        permissionPreset: 'read-only',
        authorizationBasis: 'explicit-user-request',
      },
    })
    assert.equal(dispatched[1]?.permissionPreset, 'read-only')

    await client.callTool({
      name: 'start_review',
      arguments: {
        workspace: 'D:\\work\\demo', task: 'escalated review',
        provider: 'kimi-coding', model: 'k3',
        permissionPreset: 'danger-full-access',
        confirmedDangerousPermission: true,
        authorizationBasis: 'explicit-user-request',
      },
    })
    assert.equal(dispatched[2]?.permissionPreset, 'danger-full-access')
    assert.equal(dispatched[2]?.confirmedDangerousPermission, true)

    const waitRun = tools.tools.find(item => item.name === 'wait_run')
    const startRun = tools.tools.find(item => item.name === 'start_run')
    const startReview = tools.tools.find(item => item.name === 'start_review')
    const replyRun = tools.tools.find(item => item.name === 'reply_run')
    const openRun = tools.tools.find(item => item.name === 'open_run')
    assert.match(waitRun?.description ?? '', /A timeout is a slice, not completion/)
    assert.match(waitRun?.description ?? '', /MUST call wait_run again immediately/)
    assert.match(waitRun?.description ?? '', /never poll through a temporary Node, PowerShell, Python, or shell client/)
    assert.match(startReview?.description ?? '', /MUST read assistantText/)
    assert.match(startReview?.description ?? '', /defaulting to native Harness Auto review \(auto\)/)
    assert.match(startReview?.description ?? '', /primary delegating agent escalates to full access on demand/)
    assert.match(startRun?.description ?? '', /defaulting to native Harness Auto review: auto/)
    assert.match(startRun?.description ?? '', /primary delegating agent may escalate on demand/)
    assert.match(startRun?.description ?? '', /path-reference-only/)
    assert.match(startReview?.description ?? '', /Never embed source text/)
    assert.match(startReview?.description ?? '', /task instructions, not enforced per-path filesystem isolation/)
    assert.match(startReview?.description ?? '', /not a read whitelist/)
    assert.match(startReview?.description ?? '', /configured model provider/)
    assert.equal(startReview?.annotations?.openWorldHint, true)
    assert.match(openRun?.description ?? '', /only when the user explicitly asks/)
    const startRunProperties = startRun?.inputSchema.properties as Record<string, { description?: string }> | undefined
    const startReviewProperties = startReview?.inputSchema.properties as Record<string, { description?: string }> | undefined
    const replyRunProperties = replyRun?.inputSchema.properties as Record<string, { description?: string }> | undefined
    const startReviewRequired = startReview?.inputSchema.required as string[] | undefined
    assert.match(startRunProperties?.openBrowser?.description ?? '', /Keep false unless the user explicitly asks/)
    assert.match(startReviewProperties?.openBrowser?.description ?? '', /Keep false unless the user explicitly asks/)
    assert.notEqual(startReviewProperties?.permissionPreset, undefined)
    assert.notEqual(startReviewProperties?.confirmedDangerousPermission, undefined)
    assert.match(startRunProperties?.permissionPreset?.description ?? '', /Defaults to native Harness Auto review \(auto\)/)
    assert.match(startReviewProperties?.permissionPreset?.description ?? '', /Defaults to native Harness Auto review \(auto\)/)
    assert.match(replyRunProperties?.permissionPreset?.description ?? '', /primary delegating agent may escalate on demand to danger-full-access/)
    assert.deepEqual(startReviewRequired?.filter(name => ['provider', 'model', 'authorizationBasis'].includes(name)).sort(), ['authorizationBasis', 'model', 'provider'])
    assert.match(startReviewProperties?.authorizationBasis?.description ?? '', /current explicit request is sufficient authorization/)
    assert.match(startReviewProperties?.authorizationBasis?.description ?? '', /do not ask the user to repeat authorization/)
    const waited = await client.callTool({
      name: 'wait_run',
      arguments: { runId: '5f502f03-3a5e-4e3d-9b18-373306961a79', timeoutMs: 0 },
    })
    assert.deepEqual((waited.structuredContent as { hostPollContract?: unknown }).hostPollContract, {
      schemaVersion: 1,
      waitRunIsASlice: true,
      runComplete: false,
      hostMustCallWaitRunAgain: true,
      doNotConcludeHostTurn: true,
      nextTool: 'wait_run',
      consumeAssistantTextBeforeClosing: false,
    })

    const replied = await client.callTool({
      name: 'reply_run',
      arguments: { runId: '5f502f03-3a5e-4e3d-9b18-373306961a79', task: 'continue' },
    })
    assert.equal(pollContract(replied).hostMustCallWaitRunAgain, true)
    assert.equal(pollContract(replied).runComplete, false)

    const status = await client.callTool({
      name: 'status_run',
      arguments: { runId: '5f502f03-3a5e-4e3d-9b18-373306961a79' },
    })
    assert.equal(pollContract(status).hostMustCallWaitRunAgain, true)
    assert.equal(pollContract(status).runComplete, false)

    const cancelled = await client.callTool({
      name: 'cancel_run',
      arguments: { runId: '5f502f03-3a5e-4e3d-9b18-373306961a79' },
    })
    assert.equal(pollContract(cancelled).hostMustCallWaitRunAgain, false)
    assert.equal(pollContract(cancelled).runComplete, true)
    assert.equal(pollContract(cancelled).nextTool, 'inspect_error')
  } finally {
    await client.close()
    await server.close()
  }
})

test('schema-bearing tools preserve their original error without invalid structured content', async () => {
  ;(globalThis as Record<string, unknown>).__DSH_RELAY_VERSION__ = 'test'
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const relay = {
    async listWorkspaces() {
      throw new Error('workspace registry unavailable')
    },
  } as unknown as RelayFacade
  const server = createServer(relay, config())
  const client = new Client({ name: 'product-error-test', version: '1.0.0' })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  try {
    const failed = await client.callTool({ name: 'list_workspaces', arguments: {} })
    assert.equal(failed.isError, true)
    assert.equal(failed.structuredContent, undefined)
    const failedContent = failed.content as Array<{ type: string; text?: string }>
    assert.match(failedContent[0]?.type === 'text' ? failedContent[0].text ?? '' : '', /workspace registry unavailable/)
  } finally {
    await client.close()
    await server.close()
  }
})

function setupArguments(): Record<string, unknown> {
  return {
    client: 'cursor',
    scope: 'project',
    platform: 'win32',
    homeDirectory: 'C:\\Users\\Ada',
    workspaceDirectory: 'D:\\work\\demo',
    nodeExecutable: 'C:\\Program Files\\nodejs\\node.exe',
    relayEntry: 'C:\\Program Files\\DSH Relay\\dist\\dsh-relay.mjs',
    endpointDescriptor: 'C:\\Users\\Ada\\.dsh\\profiles\\web\\dsh-relay\\relay-endpoint.json',
  }
}

interface PollContractProjection {
  hostMustCallWaitRunAgain?: boolean
  runComplete?: boolean
  nextTool?: string
}

function pollContract(result: unknown): PollContractProjection {
  return (result as { structuredContent: { hostPollContract: PollContractProjection } }).structuredContent.hostPollContract
}

function snapshot(runId: string): RunSnapshot {
  return {
    runId,
    serviceId: 'service-1',
    sessionId: 'session-1',
    sessionReused: false,
    parentRunId: null,
    workspace: 'D:\\work\\demo',
    webUrl: 'http://127.0.0.1:3080/?sessionId=session-1',
    status: 'running',
    modelSelection: { provider: 'kimi-coding', model: 'k3', reasoningEffort: 'max' },
    permissionPreset: 'read-only',
    agentPreset: null,
    modelDefaultRestore: 'not-needed',
    warnings: [],
    task: '',
    taskPersisted: false,
    taskImageCount: 0,
    cancelRequested: false,
    startedAt: '2026-08-19T00:00:00.000Z',
    finishedAt: null,
    promptAdmission: 'accepted',
    promptMessageId: 'message-1',
    assistantText: '',
    assistantTextBytes: 0,
    assistantTextTruncated: false,
    lastEventSeq: 1,
    error: null,
  }
}

function config(): RelayConfig {
  return {
    hostUrl: 'http://127.0.0.1:3080/',
    allowedWorkspaceRoots: [],
    rpcTimeoutMs: 30_000,
    pollIntervalMs: 750,
    maxTaskCharacters: 100_000,
    maxAssistantTextBytes: 256_000,
    maxImageBytes: 5 * 1024 * 1024,
    maxImagesPerMessage: 20,
    maxMessageImageBytes: 100 * 1024 * 1024,
    stateFile: 'D:\\state.json',
    persistPromptText: false,
    clientPrincipalId: 'test-client',
    permissionLeaseMs: 86_400_000,
    maxHistoryPages: 100,
    runStallMs: 300_000,
  }
}
