import type { Context } from '@earendil-works/pi-ai'

// Claude rejects foreign IDs such as OpenAI's `call_…|fc_…`; keep pairs aligned.
function wireToolCallId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
}

/** Local ingress adjustments; leave schema and wire shaping to the shared engine. */
export function preparePiContext(context: Context): Context {
  return {
    ...context,
    messages: context.messages.map((message) => {
      if (message.role === 'system' && message.sections) {
        // Use section names, not Pi's version-dependent introduction wording.
        const { docs: _docs, ...sections } = message.sections
        if (sections.preamble) {
          sections.preamble =
            'You are a coding assistant. Help users inspect files, run commands, and modify code.'
        }
        return { ...message, sections }
      }
      if (message.role === 'assistant') {
        return {
          ...message,
          content: message.content.map((block) =>
            block.type === 'toolCall'
              ? { ...block, id: wireToolCallId(block.id) }
              : block,
          ),
        }
      }
      if (message.role === 'toolResult') {
        return { ...message, toolCallId: wireToolCallId(message.toolCallId) }
      }
      return message
    }),
  }
}
