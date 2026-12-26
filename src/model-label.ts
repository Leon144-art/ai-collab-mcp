export function modelLabel(value?: string) {
  if(!value)return '';
  // Preserve arbitrary model IDs. Only prettify known plain naming conventions.
  if(!/^(gpt|gemini|claude)-[a-z0-9.]+(-[a-z0-9.]+)*$/i.test(value))return value;
  return value.split('-').map((part,i)=>i===0&&part.toLowerCase()==='gpt'?'GPT':
    part[0]!.toUpperCase()+part.slice(1)).join(' ').replace(/^GPT (\d)/,'GPT-$1');
}
