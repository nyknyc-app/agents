// One MCP tool: its input as a zod schema (the JSON Schema clients see is made from it, so the two never drift), and a
// `run` that answers in plain words. `call` parses the model's arguments first: a wrong input comes back as a tool
// error the model can read and fix (MCP: input errors are tool errors, not protocol errors), and anything `run` throws
// becomes a tool error with `errorText` (no URL, no stack).
import { z } from 'zod';
import { errorText, failed } from './answers.ts';
import type { ToolAnswer } from './answers.ts';

export type ToolAnnotations = {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
};

export type ToolSpec<I> = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly input: z.ZodType<I>;
  readonly annotations: ToolAnnotations;
  readonly run: (input: I) => Promise<ToolAnswer>;
};

export type Tool = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly annotations: ToolAnnotations;
  readonly call: (args: unknown) => Promise<ToolAnswer>;
};

export function defineTool<I>(spec: ToolSpec<I>): Tool {
  // `$schema` left out: MCP's inputSchema is a plain object schema.
  const inputSchema = Object.fromEntries(
    Object.entries(z.toJSONSchema(spec.input, { io: 'input' })).filter(
      ([key]) => key !== '$schema',
    ),
  );
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    inputSchema,
    annotations: spec.annotations,
    async call(args) {
      const parsed = spec.input.safeParse(args ?? {});
      if (!parsed.success)
        return failed(`Invalid input for ${spec.name}:\n${z.prettifyError(parsed.error)}`);
      try {
        return await spec.run(parsed.data);
      } catch (error) {
        return failed(`${spec.name} didn't happen: ${errorText(error)}`);
      }
    },
  };
}
