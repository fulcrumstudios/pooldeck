/** Reads the JSON object in a model's reply, with or without a Markdown code fence or chatter around it. */
export function parseJsonReply(reply: string): Record<string, unknown> {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply);
  const parsed: unknown = JSON.parse((fence ? fence[1] : reply).trim());
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('The reply is not a JSON object.');
  return parsed as Record<string, unknown>;
}
