/**
 * API error classification (src/services/api/errors.ts).
 */
import { APIConnectionError, APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk'
import { describe, expect, test } from 'bun:test'

import {
  categorizeRetryableAPIError,
  classifyAPIError,
  extractUnknownErrorFormat,
  getPromptTooLongTokenGap,
  isMediaSizeError,
  isMediaSizeErrorMessage,
  isPromptTooLongMessage,
  isValidAPIMessage,
  parsePromptTooLongTokenCounts,
  startsWithApiErrorPrefix,
} from 'src/services/api/errors.js'

/** Minimal shape of the assistant message the predicates look at. */
type Msg = Parameters<typeof isPromptTooLongMessage>[0]

const assistantMessage = (
  overrides: Partial<{
    isApiErrorMessage: boolean
    errorDetails: string | undefined
    text: string
  }> = {},
): Msg =>
  ({
    isApiErrorMessage: overrides.isApiErrorMessage ?? true,
    errorDetails: overrides.errorDetails,
    message: { content: [{ type: 'text', text: overrides.text ?? '' }] },
  }) as unknown as Msg

const apiError = (status: number, message: string) =>
  new APIError(status, undefined, message, undefined)

describe('startsWithApiErrorPrefix', () => {
  test('matches the plain prefix', () => {
    expect(startsWithApiErrorPrefix('API Error: boom')).toBe(true)
  })

  test('matches the login hint prefix', () => {
    expect(startsWithApiErrorPrefix('Please run /login · API Error')).toBe(true)
  })

  test('does not match unrelated text', () => {
    expect(startsWithApiErrorPrefix('boom')).toBe(false)
  })
})

describe('parsePromptTooLongTokenCounts', () => {
  test('parses the token counts', () => {
    expect(
      parsePromptTooLongTokenCounts(
        'prompt is too long: 137500 tokens > 135000 maximum',
      ),
    ).toEqual({ actualTokens: 137500, limitTokens: 135000 })
  })

  test('is lenient about casing and prefixes', () => {
    expect(
      parsePromptTooLongTokenCounts(
        'API Error: Prompt is too long: 10 tokens > 5 maximum',
      ),
    ).toEqual({ actualTokens: 10, limitTokens: 5 })
  })

  test('returns undefined for an unrelated message', () => {
    expect(parsePromptTooLongTokenCounts('something else')).toEqual({
      actualTokens: undefined,
      limitTokens: undefined,
    })
  })
})

describe('getPromptTooLongTokenGap', () => {
  test('reports how many tokens over the limit', () => {
    const msg = assistantMessage({
      text: 'Prompt is too long',
      errorDetails: 'prompt is too long: 137500 tokens > 135000 maximum',
    })
    expect(getPromptTooLongTokenGap(msg)).toBe(2500)
  })

  test('is undefined for another kind of error', () => {
    const msg = assistantMessage({
      text: 'Something else',
      errorDetails: 'prompt is too long: 10 tokens > 5 maximum',
    })
    expect(getPromptTooLongTokenGap(msg)).toBeUndefined()
  })

  test('is undefined when the details cannot be parsed', () => {
    const msg = assistantMessage({
      text: 'Prompt is too long',
      errorDetails: 'prompt is too long',
    })
    expect(getPromptTooLongTokenGap(msg)).toBeUndefined()
  })
})

describe('isPromptTooLongMessage', () => {
  test('matches the message content', () => {
    expect(isPromptTooLongMessage(assistantMessage({ text: 'Prompt is too long' }))).toBe(
      true,
    )
  })

  test('does not match a normal message', () => {
    expect(isPromptTooLongMessage(assistantMessage({ text: 'hello' }))).toBe(false)
  })

  test('does not match a non-API-error message', () => {
    expect(
      isPromptTooLongMessage(
        assistantMessage({ text: 'Prompt is too long', isApiErrorMessage: false }),
      ),
    ).toBe(false)
  })
})

describe('isMediaSizeError', () => {
  test('matches an oversized image', () => {
    expect(isMediaSizeError('image exceeds 5MB maximum')).toBe(true)
  })

  test('matches too many images', () => {
    expect(isMediaSizeError('image dimensions exceed limit (many-image)')).toBe(
      true,
    )
  })

  test('matches a PDF with too many pages', () => {
    expect(isMediaSizeError('maximum of 100 PDF pages')).toBe(true)
  })

  test('does not match an unrelated error', () => {
    expect(isMediaSizeError('overloaded')).toBe(false)
  })
})

describe('isMediaSizeErrorMessage', () => {
  test('follows the error details', () => {
    expect(
      isMediaSizeErrorMessage(
        assistantMessage({ errorDetails: 'image exceeds 5MB maximum' }),
      ),
    ).toBe(true)
  })

  test('is false without error details', () => {
    expect(isMediaSizeErrorMessage(assistantMessage())).toBe(false)
  })
})

describe('classifyAPIError', () => {
  test('classifies an aborted request', () => {
    expect(classifyAPIError(new Error('Request was aborted.'))).toBe('aborted')
  })

  test('classifies a timeout', () => {
    expect(
      classifyAPIError(new APIConnectionTimeoutError({ message: 'timeout' })),
    ).toBe('api_timeout')
    expect(
      classifyAPIError(
        new APIConnectionError({ message: 'Connection timeout' }),
      ),
    ).toBe('api_timeout')
  })

  test('classifies a plain connection error', () => {
    expect(
      classifyAPIError(new APIConnectionError({ message: 'ECONNREFUSED' })),
    ).toBe('connection_error')
  })

  test('classifies a rate limit', () => {
    expect(classifyAPIError(apiError(429, 'rate limited'))).toBe('rate_limit')
  })

  test('classifies a server overload', () => {
    expect(classifyAPIError(apiError(529, 'overloaded'))).toBe('server_overload')
  })

  test('classifies a prompt-too-long error', () => {
    expect(classifyAPIError(new Error('Prompt is too long'))).toBe(
      'prompt_too_long',
    )
  })

  test('classifies an oversized PDF', () => {
    expect(classifyAPIError(new Error('maximum of 100 PDF pages'))).toBe(
      'pdf_too_large',
    )
  })

  test('classifies a password-protected PDF', () => {
    expect(
      classifyAPIError(new Error('The PDF specified is password protected')),
    ).toBe('pdf_password_protected')
  })

  test('classifies an oversized image', () => {
    expect(
      classifyAPIError(apiError(400, 'image exceeds 5MB maximum')),
    ).toBe('image_too_large')
  })

  test('classifies a tool-use mismatch', () => {
    expect(
      classifyAPIError(
        apiError(
          400,
          '`tool_use` ids were found without `tool_result` blocks immediately after',
        ),
      ),
    ).toBe('tool_use_mismatch')
  })

  test('classifies an invalid model', () => {
    expect(classifyAPIError(apiError(400, 'Invalid model name'))).toBe(
      'invalid_model',
    )
  })

  test('classifies a low credit balance', () => {
    expect(classifyAPIError(new Error('Credit balance is too low'))).toBe(
      'credit_balance_low',
    )
  })

  test('classifies a revoked token', () => {
    expect(
      classifyAPIError(apiError(403, 'OAuth token has been revoked')),
    ).toBe('token_revoked')
  })

  test('classifies a generic auth error', () => {
    expect(classifyAPIError(apiError(401, 'nope'))).toBe('auth_error')
  })

  test('falls back to the status code', () => {
    expect(classifyAPIError(apiError(500, 'boom'))).toBe('server_error')
    expect(classifyAPIError(apiError(404, 'boom'))).toBe('client_error')
  })

  test('classifies an unknown error', () => {
    expect(classifyAPIError(new Error('who knows'))).toBe('unknown')
    expect(classifyAPIError('not an error')).toBe('unknown')
  })
})

describe('categorizeRetryableAPIError', () => {
  test('treats 429 and 529 as rate limits', () => {
    expect(categorizeRetryableAPIError(apiError(429, 'x'))).toBe('rate_limit')
    expect(categorizeRetryableAPIError(apiError(529, 'x'))).toBe('rate_limit')
  })

  test('treats 401 and 403 as authentication failures', () => {
    expect(categorizeRetryableAPIError(apiError(401, 'x'))).toBe(
      'authentication_failed',
    )
    expect(categorizeRetryableAPIError(apiError(403, 'x'))).toBe(
      'authentication_failed',
    )
  })

  test('treats 5xx as a server error', () => {
    expect(categorizeRetryableAPIError(apiError(500, 'x'))).toBe('server_error')
  })

  test('is unknown for a client error', () => {
    expect(categorizeRetryableAPIError(apiError(400, 'x'))).toBe('unknown')
  })
})

describe('isValidAPIMessage', () => {
  test('accepts a message shape', () => {
    expect(
      isValidAPIMessage({
        content: [],
        model: 'claude-opus-4-6',
        usage: { input_tokens: 1 },
      }),
    ).toBe(true)
  })

  test('rejects anything else', () => {
    expect(isValidAPIMessage(null)).toBe(false)
    expect(isValidAPIMessage({ content: [], model: 'x' })).toBe(false)
    expect(isValidAPIMessage('nope')).toBe(false)
  })
})

describe('extractUnknownErrorFormat', () => {
  test('extracts a Bedrock error type', () => {
    expect(
      extractUnknownErrorFormat({ Output: { __type: 'ThrottlingException' } }),
    ).toBe('ThrottlingException')
  })

  test('returns undefined for anything else', () => {
    expect(extractUnknownErrorFormat({ foo: 'bar' })).toBeUndefined()
    expect(extractUnknownErrorFormat('nope')).toBeUndefined()
  })
})
