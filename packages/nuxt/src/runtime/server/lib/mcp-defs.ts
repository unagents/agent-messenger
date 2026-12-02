import type { z } from 'zod'
import { CLOSED, NOT_CONNECTED } from '@unagents/messenger-core'
import type { ToolSet } from '@unagents/messenger-core'
import { toolDescriptors } from '@unagents/messenger-core/tools'
import type { ToolResult } from '@unagents/messenger-core/tools'
import { jsonSchemaToZodShape } from './zod-shape'

export interface McpToolDefinitionInput {
  name: string
  title: string
  description: string
  annotations: { title: string }
  inputSchema: Record<string, z.ZodType>
  handler: (args: Record<string, unknown>) => Promise<ToolResult>
}

export type ToolSource = Pick<ToolSet, 'list' | 'call'>

/**
 * Map the tools of the `AgentMessenger` (its ToolSet, design 5.8 / 6.2) to the shape `defineMcpTool` of
 * @nuxtjs/mcp-toolkit takes. The list comes from `getTools()` when the messenger exists (else the default set);
 * `getTools` is evaluated on every call so a reloaded worker uses its current messenger.
 * Unregistered guard, unknown tool and the `Error (<name>): ...` wrapping come from the ToolSet. Without a messenger (not
 * started, prerender) the answer is the core code `NOT_CONNECTED: ...`, after close `CLOSED: ...` (design 6.2 / 形122 (5)).
 * `ready` (optional) is awaited before a call: the plugin's connect result (design 6.2).
 * `isClosed` (optional) tells a closed messenger from one never started.
 */
export function toMcpToolDefinitions(getTools: () => ToolSource | undefined, ready?: () => Promise<void> | undefined, isClosed?: () => boolean): McpToolDefinitionInput[] {
  const list = getTools()?.list() ?? toolDescriptors()
  return list.map((d) => ({
    name: d.name,
    title: d.annotations.title,
    description: d.description,
    annotations: { title: d.annotations.title },
    inputSchema: jsonSchemaToZodShape(d.inputSchema),
    handler: async (args) => {
      const t = getTools()
      if (!t) {
        const text = isClosed?.() ? `${CLOSED}: messenger closed` : `${NOT_CONNECTED}: messenger not started (call connect() first)`
        return { content: [{ type: 'text', text }], isError: true }
      }
      try {
        await ready?.()
      }
      catch (e) {
        const code = (e as { code?: unknown }).code
        const msg = e instanceof Error ? e.message : String(e)
        return { content: [{ type: 'text', text: `Error (${d.name}): ${typeof code === 'string' ? `${code}: ` : ''}${msg}` }], isError: true }
      }
      return t.call(d.name, args ?? {})
    },
  }))
}
