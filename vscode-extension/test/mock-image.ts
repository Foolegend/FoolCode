/**
 * Test-only Anthropic Messages mock that reports whether the request contained
 * an image content block. Used by imageInput.test.js.
 *
 * Run: bun run vscode-extension/test/mock-image.ts
 */

const PORT = Number(process.env.MOCK_PORT ?? 8790)
const encoder = new TextEncoder()

function sse(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

Bun.serve({
  port: PORT,
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url)
    if (req.method !== 'POST') return new Response('mock image server')
    if (url.pathname.endsWith('/count_tokens')) {
      return Response.json({ input_tokens: 7 })
    }
    if (!url.pathname.endsWith('/messages')) {
      return Response.json({ error: 'not found' }, { status: 404 })
    }

    const body = (await req.json()) as {
      messages?: unknown
      model?: string
    }
    const hasImage = JSON.stringify(body.messages ?? {}).includes(
      '"type":"image"',
    )
    const text = hasImage ? 'saw-image' : 'no-image'

    const message = {
      id: 'msg_mock_image_0001',
      type: 'message',
      role: 'assistant',
      model: body.model ?? 'claude-mock',
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 7, output_tokens: 3 },
    }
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
  },
})

console.log(`mock image server listening on http://127.0.0.1:${PORT}`)
