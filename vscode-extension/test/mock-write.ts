/**
 * Test-only Anthropic Messages mock used by session.test.js.
 *
 * When the prompt contains WRITECALL it asks for the Write tool so the
 * extension bridge exercises the can_use_tool permission round trip.
 *
 * Run: bun run vscode-extension/test/mock-write.ts
 */

const PORT = Number(process.env.MOCK_PORT ?? 8788)
const encoder = new TextEncoder()

function sse(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function messageBody(text: string) {
  return {
    id: 'msg_mock_write_0001',
    type: 'message',
    role: 'assistant',
    model: 'claude-mock',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 7, output_tokens: 3 },
  }
}

function streamToolUse(toolUse: Record<string, unknown>): Response {
  const message = messageBody('')
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        sse('message_start', {
          type: 'message_start',
          message: { ...message, content: [], stop_reason: null },
        }),
      )
      controller.enqueue(
        sse('content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: {
            type: 'tool_use',
            id: toolUse.id,
            name: toolUse.name,
            input: {},
          },
        }),
      )
      controller.enqueue(
        sse('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: {
            type: 'input_json_delta',
            partial_json: JSON.stringify(toolUse.input),
          },
        }),
      )
      controller.enqueue(
        sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
      )
      controller.enqueue(
        sse('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'tool_use', stop_sequence: null },
          usage: { output_tokens: 5 },
        }),
      )
      controller.enqueue(sse('message_stop', { type: 'message_stop' }))
      controller.close()
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    },
  })
}

function streamText(text: string): Response {
  const message = messageBody(text)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        sse('message_start', {
          type: 'message_start',
          message: { ...message, content: [], stop_reason: null },
        }),
      )
      controller.enqueue(
        sse('content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        }),
      )
      controller.enqueue(
        sse('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text },
        }),
      )
      controller.enqueue(
        sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
      )
      controller.enqueue(
        sse('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 3 },
        }),
      )
      controller.enqueue(sse('message_stop', { type: 'message_stop' }))
      controller.close()
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    },
  })
}

Bun.serve({
  port: PORT,
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url)
    if (req.method !== 'POST') {
      return new Response('mock write server', { status: 200 })
    }
    if (url.pathname.endsWith('/count_tokens')) {
      return Response.json({ input_tokens: 7 })
    }
    if (!url.pathname.endsWith('/messages')) {
      return Response.json({ error: 'not found' }, { status: 404 })
    }

    const body = (await req.json()) as {
      stream?: boolean
      messages?: Array<{ role?: string; content?: unknown }>
    }
    const messages = body.messages ?? []
    const serialized = JSON.stringify(messages)
    const hasToolResult = serialized.includes('"tool_result"')
    const lastUser = [...messages].reverse().find(message => message.role === 'user')
    const wantsWrite =
      JSON.stringify(lastUser ?? {}).includes('WRITECALL') && !hasToolResult

    if (wantsWrite) {
      return streamToolUse({
        type: 'tool_use',
        id: 'toolu_mock_write_0001',
        name: 'Write',
        input: {
          file_path: 'mock-permission-write.txt',
          content: 'written after the extension approved the tool call\n',
        },
      })
    }

    const text = hasToolResult
      ? 'pong-after-write (tool executed)'
      : 'pong (write mock)'
    return streamText(text)
  },
})

console.log(`mock write server listening on http://127.0.0.1:${PORT}`)
