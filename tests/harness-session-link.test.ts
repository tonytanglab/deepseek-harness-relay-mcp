import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import type { apply } from '../src/harness-client.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  name: string
  exports: { './client': string }
  files: string[]
  dsh: { client: { platform: string } }
}
const clientPath = manifest.exports['./client']
const bundle = readFileSync(new URL(clientPath, new URL('../', import.meta.url)), 'utf8')

function snapshotSource<T>(initial: T) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(value: T) {
      snapshot = value
      for (const listener of [...listeners]) listener()
    },
  }
}

function mountLink(search: string) {
  const sessions = snapshotSource({ phase: 'pending', ids: [] as string[] })
  const workspaces = snapshotSource({ phase: 'pending', state: 'loading', archivedSessionIds: [] as string[] })
  const opened: string[] = []
  let dispose: (() => void) | undefined
  runInNewContext(bundle, {
    URLSearchParams,
    queueMicrotask,
    location: { search },
    window: {
      __ModuleLoader__: {
        load({ id, factory }: { id: string; factory: () => { apply: typeof apply } }) {
          assert.equal(id, manifest.name)
          factory().apply({
            sessions: { list: sessions },
            workspaces: { list: workspaces },
            uiWorkspace: { openSession: sessionId => { opened.push(sessionId) } },
            effect: install => { dispose = install() },
          })
        },
      },
    },
  })
  return { sessions, workspaces, opened, dispose: () => dispose?.() }
}

test('the published browser bundle opens the linked session after Harness restores its last session', async () => {
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.ok(manifest.files.includes(clientPath.slice(2)))
  const client = mountLink('?sessionId=session%2Brelay')
  client.sessions.set({ phase: 'ready', ids: ['session-other', 'session+relay'] })
  await Promise.resolve()
  assert.equal(client.opened.length, 0)
  client.workspaces.set({ phase: 'ready', state: 'idle', archivedSessionIds: [] })
  // Harness can synchronously restore a different session as the lists finish loading.
  client.opened.push('session-other')
  client.sessions.set({ phase: 'ready', ids: ['session+relay'] })
  await Promise.resolve()
  assert.deepEqual(client.opened, ['session-other', 'session+relay'])
  client.dispose()
})

test('ordinary pages and links to missing or archived sessions leave native navigation in control', async () => {
  for (const search of ['', '?sessionId=session-missing', '?sessionId=session-archived']) {
    const client = mountLink(search)
    client.workspaces.set({ phase: 'ready', state: 'idle', archivedSessionIds: ['session-archived'] })
    client.sessions.set({ phase: 'ready', ids: ['session-archived', 'session-visible'] })
    await Promise.resolve()
    assert.deepEqual(client.opened, [], search)
    client.dispose()
  }
})

test('disposing the browser plugin stops pending link navigation', async () => {
  const client = mountLink('?sessionId=session-relay')
  client.sessions.set({ phase: 'ready', ids: ['session-relay'] })
  client.workspaces.set({ phase: 'ready', state: 'idle', archivedSessionIds: [] })
  client.dispose()
  await Promise.resolve()
  assert.deepEqual(client.opened, [])
})
