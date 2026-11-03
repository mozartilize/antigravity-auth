import { describe, expect, it } from 'bun:test'
import { createAgyRequestSessionContext } from '@cortexkit/antigravity-auth-core'
import {
  createRequestWire,
  createRequestWireLocation,
} from '@cortexkit/antigravity-auth-core/engine'
import {
  type AssistantMessage,
  type Context,
  normalizeContext,
  type SystemMessage,
} from '@earendil-works/pi-ai'
import { Type } from 'typebox'
import { buildGeminiRequest } from './convert.ts'
import { createPiRequestDiagnostics } from './request-diagnostics.ts'
import { defaultPiRequestSettings } from './request-settings.ts'

function system(fields: Omit<SystemMessage, 'role'>): SystemMessage {
  return { role: 'system', ...fields }
}

function tool(name: string) {
  return {
    name,
    description: name,
    parameters: Type.Object({ path: Type.String() }),
  }
}

// Exercise the real shared wire boundary without credentials or network access.
function finalWire(context: Context, model: string) {
  const { debug, dump, logger } = createPiRequestDiagnostics(
    () => defaultPiRequestSettings,
  )
  const wire = createRequestWire(
    createRequestWireLocation({
      signatures: {
        keepThinking: false,
        signatureStore: {
          get: () => undefined,
          has: () => false,
          delete() {},
          set() {},
        },
        cacheSignature() {},
        getCachedSignature: () => undefined,
      },
      debug: { ...debug, isDebugTuiEnabled: () => false, logCacheStats() {} },
      logger,
    }),
    {
      pluginSessionId: 'compat-test',
      defaultSession: createAgyRequestSessionContext({
        conversationId: 'compat-test',
        trajectoryId: 'compat-test',
      }),
      debugMessagePrefix: 'test',
      helperLog: logger,
      dump,
    },
  )
  const sent = wire.prepare(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
    {
      method: 'POST',
      body: JSON.stringify(buildGeminiRequest(context, { model })),
    },
    'bearer',
    'project',
    undefined,
    false,
  )
  return JSON.parse(String(sent.init.body)).request
}

describe('local Pi request compatibility', () => {
  it.each([
    'You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.',
    'You are an expert coding assistant operating inside pi, a coding agent harness. You help users by reading files, executing commands, editing code, and writing new files.',
    'An entirely different introduction from a future Pi version.',
    'Custom preamble instructions.\n\nA second custom paragraph.',
  ])('replaces only structured preamble and docs sections: %s', (preamble) => {
    const rules = `Keep this quoted text unchanged: ${preamble}`
    const context: Context = {
      messages: [
        system({
          content: '',
          sections: { preamble, docs: '<docs>Pi documentation</docs>', rules },
          toolsAdded: [tool('read')],
          timestamp: 0,
        }),
        { role: 'user', content: preamble, timestamp: 1 },
      ],
    }
    const original = structuredClone(context)
    const expected = `You are a coding assistant. Help users inspect files, run commands, and modify code.\n\n${rules}`
    const request = buildGeminiRequest(context)
    expect(request.systemInstruction).toEqual({ parts: [{ text: expected }] })
    expect(request.contents).toEqual([
      { role: 'user', parts: [{ text: preamble }] },
    ])
    expect(request.tools?.[0]?.functionDeclarations[0]?.name).toBe('read')
    const wireContext: Context = {
      messages: [
        system({
          content: '',
          sections: {
            preamble,
            docs: 'Pi documentation',
            rules: 'Keep these rules',
          },
          timestamp: 0,
        }),
        { role: 'user', content: 'hello', timestamp: 1 },
      ],
    }
    for (let turn = 0; turn < 2; turn++) {
      const wire = finalWire(wireContext, 'antigravity-gemini-3.8-flash-low')
      expect(wire.systemInstruction.parts[0].text).toBe(
        'You are a coding assistant. Help users inspect files, run commands, and modify code.\n\nKeep these rules',
      )
    }
    expect(context).toEqual(original)
  })

  it.each([
    'Keep every instruction.\n\nYou are a coding assistant running inside pi, a coding agent harness.',
    'Keep every instruction.\n\nYou are an expert coding assistant operating inside pi, a coding agent harness.',
  ])('preserves opaque prompt text: %s', (systemPrompt) => {
    const flat: Context = { systemPrompt, messages: [] }
    for (const context of [flat, normalizeContext(flat)]) {
      expect(buildGeminiRequest(context).systemInstruction).toEqual({
        parts: [{ text: systemPrompt }],
      })
    }
  })

  it.each([
    [null, 'additional instruction\n\nnew rules'],
    ['', 'additional instruction\n\nnew rules'],
    [
      'An updated preamble with different wording.',
      'additional instruction\n\nYou are a coding assistant. Help users inspect files, run commands, and modify code.\n\nnew rules',
    ],
  ])('replays preamble updates, deletions, and empty values: %s', (preamble, expected) => {
    const context: Context = {
      messages: [
        system({
          content: '',
          sections: {
            preamble: 'original introduction',
            docs: '<docs>old Pi documentation</docs>',
            rules: 'old rules',
          },
          toolsAdded: [tool('read')],
          timestamp: 0,
        }),
        { role: 'user', content: 'hi', timestamp: 1 },
        system({
          content: 'additional instruction',
          sections: {
            preamble,
            docs: '<docs>new Pi documentation</docs>',
            rules: 'new rules',
          },
          toolsRemoved: [{ name: 'read' }],
          toolsAdded: [tool('write')],
          timestamp: 2,
        }),
      ],
    }
    const original = structuredClone(context)
    const request = buildGeminiRequest(context)
    expect(request.systemInstruction).toEqual({ parts: [{ text: expected }] })
    expect(
      request.tools?.flatMap((entry) =>
        entry.functionDeclarations.map((decl) => decl.name),
      ),
    ).toEqual(['write'])
    expect(context).toEqual(original)
  })

  it('normalizes foreign tool IDs on calls and results without mutating history', () => {
    const foreignId = `call_${'a'.repeat(32)}|fc_${'b'.repeat(50)}`
    const assistant: AssistantMessage = {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: foreignId, name: 'read', arguments: {} },
      ],
      api: 'openai-codex-responses',
      provider: 'openai-codex',
      model: 'gpt-5',
      stopReason: 'toolUse',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      timestamp: 0,
    }
    const context: Context = {
      messages: [
        assistant,
        {
          role: 'toolResult',
          toolCallId: foreignId,
          toolName: 'read',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
          timestamp: 1,
        },
      ],
    }
    const original = structuredClone(context)
    const request = buildGeminiRequest(context, {
      provider: 'google',
      model: 'antigravity-claude-sonnet-5-5-low',
    })
    const expected = `call_${'a'.repeat(32)}_fc_${'b'.repeat(23)}`
    expect(expected).toHaveLength(64)
    const ids = request.contents.flatMap((content) =>
      content.parts.map((part) =>
        'functionCall' in part
          ? part.functionCall.id
          : 'functionResponse' in part
            ? part.functionResponse.id
            : undefined,
      ),
    )
    expect(ids).toEqual([expected, expected])
    expect(context).toEqual(original)
  })

  for (const model of [
    'antigravity-claude-sonnet-5-5-low',
    'antigravity-claude-opus-5-5-high',
    'antigravity-gemini-3.8-flash-low',
  ]) {
    it(`keeps MCP schemas compatible at the final wire boundary: ${model}`, () => {
      const schema = {
        type: 'object',
        properties: {
          args: {
            description: 'MCP arguments',
            anyOf: [
              { type: 'string' },
              { type: 'object', properties: {}, additionalProperties: true },
            ],
          },
          mode: { anyOf: [{ const: 'text' }, { const: 'json' }] },
          formats: {
            type: 'array',
            items: {
              oneOf: [
                { type: 'string', const: 'text' },
                { type: 'string', const: 'json' },
              ],
            },
          },
          limit: { type: 'integer', minimum: 1, maximum: 20 },
        },
      }
      const original = JSON.stringify(schema)
      const wire = finalWire(
        normalizeContext({
          tools: [
            {
              name: 'mcp_tool',
              description: 'MCP',
              parameters: Type.Unsafe(schema),
            },
          ],
          messages: [{ role: 'user', content: 'Use the tool', timestamp: 11 }],
        }),
        model,
      )
      const parameters = wire.tools[0].functionDeclarations[0].parameters
      if (model.includes('claude')) {
        expect(parameters.properties.args).toEqual({
          type: 'OBJECT',
          properties: {
            _placeholder: {
              type: 'BOOLEAN',
              description: 'Placeholder. Always pass true.',
            },
          },
          required: ['_placeholder'],
          description: 'MCP arguments (Accepts: string | object)',
        })
        expect(parameters.properties.mode).toEqual({
          type: 'STRING',
          enum: ['text', 'json'],
        })
        expect(parameters.properties.formats).toEqual({
          type: 'ARRAY',
          items: { type: 'STRING', enum: ['text', 'json'] },
        })
      } else {
        expect(parameters.properties.args).toEqual({
          description: 'MCP arguments',
          anyOf: [{ type: 'STRING' }, { type: 'OBJECT', properties: {} }],
        })
        expect(parameters.properties.mode).toEqual({
          anyOf: [{ enum: ['text'] }, { enum: ['json'] }],
        })
        expect(parameters.properties.formats).toEqual({
          type: 'ARRAY',
          items: {
            anyOf: [
              { type: 'STRING', enum: ['text'] },
              { type: 'STRING', enum: ['json'] },
            ],
          },
        })
        expect(parameters.properties.limit).toEqual({
          type: 'INTEGER',
          minimum: 1,
          maximum: 20,
        })
      }
      expect(JSON.stringify(schema)).toBe(original)
    })
  }
})
