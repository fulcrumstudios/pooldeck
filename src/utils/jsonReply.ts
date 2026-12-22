/** Reads the JSON object in a model's reply, with or without a Markdown code fence or chatter around it. */
export function parseJsonReply(reply: string): Record<string, unknown> {
  const outermost = reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1);
  // Second choice, because prompts inside the JSON can contain code fences of their own.
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply)?.[1] ?? '';
  for (const text of [outermost, fenced]) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Not in this part of the reply.
    }
  }
  throw new Error('The reply does not contain a complete JSON object.');
}
