import { ui } from './locale.js';
export { modelLabel } from './model-label.js';
export { inlineIdleMs } from './types.js';

// Plain text projections of recorded events. No evaluation, file lookups or extra model calls.
const labels = {
  read: () => ui('读取', 'Read'), edit: () => ui('编辑', 'Edit'), write: () => ui('写入', 'Write'), change: () => ui('变更', 'Change'),
  list: () => ui('列出目录', 'List directory'), find: () => ui('查找文件', 'Find files'), grep: () => ui('搜索内容', 'Search'),
  command: () => ui('运行命令', 'Run'), search: () => ui('搜索网页', 'Search the web'), fetch: () => ui('访问网页', 'Fetch'),
};
const groups = new Map<string, keyof typeof labels>();
for (const [action,names] of [
  ['read','read read_file view_file'], ['edit','edit multiedit replace_file_content multi_replace_file_content'],
  ['write','write write_file write_to_file'], ['change','file_change'], ['list','list_dir list_directory ls'],
  ['find','glob find_by_name'], ['grep','grep grep_search search_files'],
  ['command','command_execution run_command bash shell'], ['search','web_search websearch search_web'],
  ['fetch','web_fetch webfetch read_url_content'],
] as const) for (const name of names.split(' ')) groups.set(name,action);
const rangePrefix = () => ui(' · 第 ', ' · L');
const pathLabel = () => ui('路径', 'Path');
const parametersByName = new Map([['file_path',pathLabel],['path',pathLabel],['absolutepath',pathLabel],['targetfile',pathLabel],
  ['startline',() => ui('起始行','Start line')],['endline',() => ui('结束行','End line')],['limit',() => ui('数量限制','Limit')],
  ['offset',() => ui('偏移量','Offset')],['query',() => ui('查询','Query')],['pattern',() => ui('模式','Pattern')],
  ['command',() => ui('命令','Command')],['commandline',() => ui('命令','Command')],['cwd',() => ui('工作目录','Working directory')],['url',() => ui('网址','URL')]]);

const structured=/^\s*[\[{]/;
function parse(text: string) {
  if (structured.test(text)) try { return JSON.parse(text); } catch { /* partial or plain text */ }
  return text;
}
function compact(text: string, max=72) {
  const line = text.replace(/\s+/g,' ').trim();
  return line.length > max ? line.slice(0,max).replace(/[\uD800-\uDBFF]$/,'')+'…' : line;
}
export const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;

export function actionTitle(name: string, input?: string) {
  if(name==='codex_auto_review')return ui('Codex 自动审查','Codex auto-review');
  const action=groups.get(name.toLowerCase());
  if (!action) return compact(name);
  const value=parse(input || '');
  const args=Array.isArray(value) ? value[0] : value;
  const file=args?.file_path ?? args?.path ?? args?.Path ?? args?.AbsolutePath ?? args?.TargetFile ?? args?.absolute_path;
  let target: unknown;
  if (action==='command') target=args?.command ?? args?.CommandLine ?? args?.cmd ?? args;
  else if (action==='fetch') target=args?.url ?? args?.Url ?? args;
  else if (['find','grep','search'].includes(action)) target=args?.query ?? args?.Query ?? args?.pattern ?? args;
  else if (typeof file==='string') target=basename(file);
  const subject=typeof target==='string' ? compact(target) : '';
  const label=labels[action]();
  if (!subject) return ['read','edit','change','write'].includes(action) ? label+ui('文件', ' file') : label;
  let suffix=Array.isArray(value)&&value.length>1 ? ui(` 等 ${value.length} 项`, ` · ${value.length} items`) : '';
  if (action==='read') {
    const start=args.StartLine ?? args.start_line, end=args.EndLine ?? args.end_line;
    if (Number.isSafeInteger(start)&&start>0&&Number.isSafeInteger(end)&&end>=start)
      suffix=rangePrefix()+start+(end===start?'':'–'+end)+ui(' 行', '');
  }
  return label+' '+subject+suffix;
}

export function resultText(name: string, output: string, status: string) {
  const size=output.trim().match(/^(\d+) lines?,\s*(\d+) bytes?$/i);
  if (size && status==='completed' && groups.get(name.toLowerCase())==='read')
    return ui(`读取了 ${size[1]} 行，共 ${size[2]} 字节`, `Lines read: ${size[1]} · Bytes: ${size[2]}`);
  const value=parse(output);
  if (typeof value==='string') return structured.test(value) ? ui('已收到部分结构化输出', 'Partial structured output') : compact(value,180);
  const content=Array.isArray(value) ? value : value.content;
  const excerpt=Array.isArray(content) ? content.find(v=>v?.type==='text')?.text : undefined;
  const text=[value.error?.message,value.error,value.message,value.summary,excerpt,value.stdout,value.text]
    .find(v=>typeof v==='string' && v.trim());
  if (text && !structured.test(text)) return compact(text,180);
  if (Array.isArray(value)) return ui(`返回 ${value.length} 项`, `Items returned: ${value.length}`);
  if (Array.isArray(value.results)) return ui(`返回 ${value.results.length} 项结果`, `Results: ${value.results.length}`);
  return ui('返回 ', 'Fields: ')+Object.keys(value).length+ui(' 个字段', '');
}

export function parameters(input: string, title: string) {
  const value=parse(input);
  if (typeof value==='string') return structured.test(value) || title.endsWith(compact(value,130)) ? [] : [[ui('输入', 'Input'),compact(value,130)]];
  if (Array.isArray(value)) return [[ui('输入', 'Input'),value.length+ui(' 项', ' items')]];
  const range=title.includes(rangePrefix());
  return Object.entries(value).filter(([key])=>!range||!/^(start|end)_?line$/i.test(key)).slice(0,4).map(([key,v])=>{
    const label=parametersByName.get(key.toLowerCase())?.() ?? compact(key,22);
    const text=Array.isArray(v) ? v.length+ui(' 项', ' items') : v && typeof v==='object' ? Object.keys(v).length+ui(' 个字段', ' fields') : compact(String(v),100);
    return [label,text];
  }).filter(([label,text])=>label===pathLabel()||!text||!title.endsWith(text));
}
