export function modelLabel(value?: string) {
  if(!value)return '';
  // Preserve arbitrary model IDs. Only prettify known plain naming conventions.
  if(!/^(gpt|gemini|claude)-[a-z0-9.]+(-[a-z0-9.]+)*$/i.test(value))return value;
  return value.split('-').map((part,i)=>i===0&&part.toLowerCase()==='gpt'?'GPT':
    part[0]!.toUpperCase()+part.slice(1)).join(' ').replace(/^GPT (\d)/,'GPT-$1');
}

// Only a hint on this specific tool call can identify its sender. A desktop
// client may share a single MCP connection across unrelated models and chats.
export function initiatorHint(meta?: Record<string, unknown>) {
  if (!meta) return;
  for (const key of ['ai-collab/initiator_model','openai/model','com.google.antigravity/model','model','modelId','model_id']) {
    const value = meta[key];
    if (typeof value !== 'string') continue;
    const name = value.trim();
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ._:+/()\-]{0,127}$/u.test(name) ||
        /^(?:default|auto|unknown|initiator|codex(?:-mcp-client)?|antigravity|claude code|chatgpt)$/i.test(name)) continue;
    return name;
  }
}
