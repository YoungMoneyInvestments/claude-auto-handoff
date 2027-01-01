import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// Code Mode: the model calls REPL and Poll, and a script calls the other tools. Only what REPL and
// Poll return reaches the conversation, so only that may count toward the handoff line.

const STEP = { turnId: 't1', index: 1, model: 'claude-opus-5-5', messageCount: 10 }

function engine(on: On, size: Record<string, number>) {
  const calls = { steps: 0, ran: [] as string[] }
  mock.env(on, { HOME: '/home/test', AUTO_HANDOFF_TOKENS: '600000' })
  mock.clock(on)
  mock.store(on)
  on('session.surfaces', async () => ({ value: ['terminal'] }))
  on('session.usage', async () => ({ value: { startedAt: 0, context: { tokens: 75_746, window: 1_000_000 }, rateLimits: [] } }))
  on('session.id', async () => ({ value: 'scripted' }))
  on('session.cwd', async () => ({ value: '/home/test/proj' }))
  on('session.model', async () => ({ value: 'claude-opus-5-5' }))
  on('session.messages', async () => ({ value: [] }))
  on('model.complete', async () => ({ value: { isAnswered: false, reason: 'empty-reply', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }))
  on('fs.read', async (_$, e) => { throw new Error(`ENOENT ${e.path}`) })
  on('fs.write', async () => ({ value: undefined }))
  on('fs.list', async () => ({ value: [] }))
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.run', async () => ({}))
  on('classic.SessionStart', async () => ({}))
  on('turn.step', async function* (_$, e) {
    calls.steps++
    yield { kind: 'stop', stopReason: 'tool_use', usage: null }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'tool_use', usage: null }
  })
  const answer = (tool: string) => (calls.ran.push(tool), { result: { content: '' }, text: 'x'.repeat(size[tool] ?? 0) }) as never
  on('tool.call', async (_$, e) => answer(e.tool))
  // @ts-expect-error The engine emits REPL, which the SDK matcher union omits.
  on('tool.call', { tool: 'REPL' }, async () => answer('REPL'))
  on('tool.call', { tool: 'Poll' } as never, async () => answer('Poll'))
  return calls
}

describe('tool calls made by a script', () => {
  test('a huge file read inside a script does not count: the conversation never receives it', async ($, on) => {
    // Seen live 2026-12-06: edit() on a 2.6 MB log projected 609,951 for a session measured at 75,746.
    const calls = engine(on, { REPL: 200, Read: 2_613_898 })
    await $.tool.call({ tool: 'REPL', code: 'edit(...)' } as never)
    await $.tool.call({ tool: 'Read', file_path: '/fix-log.md' })
    const second = await $.tool.call({ tool: 'Read', file_path: '/fix-log.md' })
    expect('deny' in second).toBe(false)
    for await (const _ of $.turn.step(STEP)) {}
    expect(calls.steps).toBe(1)
  })

  test("a script's own result still counts", async ($, on) => {
    const calls = engine(on, { REPL: 2_613_898 })
    await $.tool.call({ tool: 'REPL', code: 'x' } as never)
    for await (const _ of $.turn.step(STEP)) {}
    expect(calls.steps).toBe(0)
  })

  test('output delivered by Poll still counts', async ($, on) => {
    const calls = engine(on, { REPL: 20, Poll: 2_613_898 })
    await $.tool.call({ tool: 'REPL', code: 'x' } as never)
    await $.tool.call({ tool: 'Poll' } as never)
    for await (const _ of $.turn.step(STEP)) {}
    expect(calls.steps).toBe(0)
  })

  test('a subagent running scripts does not change how the main session counts', async ($, on) => {
    const calls = engine(on, { Read: 2_613_898 })
    await $.tool.call({ tool: 'REPL', code: 'x', agentId: 'sub-1' } as never)
    await $.tool.call({ tool: 'Read', file_path: '/big.txt' })
    for await (const _ of $.turn.step(STEP)) {}
    expect(calls.steps).toBe(0)
  })
})
