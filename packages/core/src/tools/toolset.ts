// ToolSet (design 5.8, form 21): the tools an AgentMessenger puts on an MCP server (attach, 5.15).
// 0.14.0: the default set only (TOOL_DEFS, no options.tools / defineMessengerTool. form 102).
import type { ToolDescriptor, ToolRegistry, ToolResult } from "./types.js";

export interface ToolSet {
  /** The tools to put out (name, description, input schema, annotations). */
  list(): ToolDescriptor[];
  /** Call one tool. `signal` (the MCP request's cancel) ends the call with a CALL_CANCELLED error result. */
  call(name: string, args: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<ToolResult>;
  /** The list changed (the outside turns it into notifications/tools/list_changed). Returns the remover. */
  onChange(fn: () => void): () => void;
}

/** What a ToolSet runs a call on. The one place the tools are joined to the messenger (see createToolSet). */
export type ToolRunner = Pick<ToolRegistry, "list" | "call">;

/** The code of a tool call ended by its signal (design 5.10, form 107 (1)). */
export const CALL_CANCELLED = "CALL_CANCELLED";
export const CALL_CANCELLED_TEXT = `${CALL_CANCELLED}: the call was cancelled`;

/**
 * Build a ToolSet on a runner. Today the runner is the tool registry (`createToolRegistry`, TOOL_DEFS); the
 * core stage 2 methods replace it here (one joint). `changed()` is for the core to call when it adds tools.
 */
export function createToolSet(runner: ToolRunner): ToolSet & { changed(): void } {
  const listeners = new Set<() => void>();
  return {
    list: () => runner.list(),
    async call(name, args, opts) {
      const signal = opts?.signal;
      const aborted: ToolResult = { content: [{ type: "text", text: CALL_CANCELLED_TEXT }], isError: true };
      if (signal?.aborted) return aborted;
      if (!signal) return runner.call(name, args ?? {});
      const run = runner.call(name, args ?? {}, { signal });
      let off = () => {};
      const stop = new Promise<ToolResult>((resolve) => {
        const h = () => resolve(aborted);
        signal.addEventListener("abort", h, { once: true });
        off = () => signal.removeEventListener("abort", h);
      });
      try {
        return await Promise.race([run, stop]);
      } finally {
        off();
      }
    },
    onChange(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    changed() {
      for (const fn of [...listeners]) {
        try {
          fn();
        } catch {
          // a listener that throws changes nothing in the set
        }
      }
    },
  };
}
