export { modelLabel } from './model-label.js';
export { inlineIdleMs } from './types.js';

// Plain text projections of recorded events. No evaluation, file lookups or extra model calls.
const groups = new Map<string,string>();
for (const [action,names] of [
  ['读取','read read_file view_file'], ['编辑','edit multiedit replace_file_content multi_replace_file_content'],
  ['写入','write write_file write_to_file'], ['变更','file_change'], ['列出目录','list_dir list_directory ls'],
  ['查找文件','glob find_by_name'], ['搜索内容','grep grep_search search_files'],
  ['运行命令','command_execution run_command bash shell'], ['搜索网页','web_search websearch search_web'],
  ['访问网页','web_fetch webfetch read_url_content'],
] as const) for (const name of names.split(' ')) groups.set(name,action);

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
  const action=groups.get(name.toLowerCase());
  if (!action) return compact(name);
  const value=parse(input || '');
  const args=Array.isArray(value) ? value[0] : value;
  const file=args?.file_path ?? args?.path ?? args?.Path ?? args?.AbsolutePath ?? args?.TargetFile ?? args?.absolute_path;
  let target: unknown;
  if (action==='运行命令') target=args?.command ?? args?.CommandLine ?? args?.cmd ?? args;
  else if (action==='访问网页') target=args?.url ?? args?.Url ?? args;
  else if (['查找文件','搜索内容','搜索网页'].includes(action)) target=args?.query ?? args?.Query ?? args?.pattern ?? args;
  else if (typeof file==='string') target=basename(file);
  const subject=typeof target==='string' ? compact(target) : '';
  if (!subject) return ['读取','编辑','变更','写入'].includes(action) ? action+'文件' : action;
  let suffix=Array.isArray(value)&&value.length>1 ? ' 等 '+value.length+' 项' : '';
  if (action==='读取') {
    const start=args.StartLine ?? args.start_line, end=args.EndLine ?? args.end_line;
    if (Number.isSafeInteger(start)&&start>0&&Number.isSafeInteger(end)&&end>=start)
      suffix=' · 第 '+start+(end===start?'':'–'+end)+' 行';
  }
  return action+' '+subject+suffix;
}

export function resultText(name: string, output: string, status: string) {
  const size=output.trim().match(/^(\d+) lines?,\s*(\d+) bytes?$/i);
  if (size && status==='completed' && groups.get(name.toLowerCase())==='读取')
    return '读取了 '+size[1]+' 行，共 '+size[2]+' 字节';
  const value=parse(output);
  if (typeof value==='string') return structured.test(value) ? '已收到部分结构化输出' : compact(value,180);
  const content=Array.isArray(value) ? value : value.content;
  const excerpt=Array.isArray(content) ? content.find(v=>v?.type==='text')?.text : undefined;
  const text=[value.error?.message,value.error,value.message,value.summary,excerpt,value.stdout,value.text]
    .find(v=>typeof v==='string' && v.trim());
  if (text && !structured.test(text)) return compact(text,180);
  if (Array.isArray(value)) return '返回 '+value.length+' 项';
  if (Array.isArray(value.results)) return '返回 '+value.results.length+' 项结果';
  return '返回 '+Object.keys(value).length+' 个字段';
}

export function parameters(input: string, title: string) {
  const value=parse(input);
  if (typeof value==='string') return structured.test(value) || title.endsWith(compact(value,130)) ? [] : [['输入',compact(value,130)]];
  if (Array.isArray(value)) return [['输入',value.length+' 项']];
  const labels=new Map([['file_path','路径'],['path','路径'],['absolutepath','路径'],['targetfile','路径'],
    ['startline','起始行'],['endline','结束行'],['limit','数量限制'],['offset','偏移量'],['query','查询'],
    ['pattern','模式'],['command','命令'],['commandline','命令'],['cwd','工作目录'],['url','网址']]);
  const range=title.includes(' · 第 ');
  return Object.entries(value).filter(([key])=>!range||!/^(start|end)_?line$/i.test(key)).slice(0,4).map(([key,v])=>{
    const label=labels.get(key.toLowerCase()) ?? compact(key,22);
    const text=Array.isArray(v) ? v.length+' 项' : v && typeof v==='object' ? Object.keys(v).length+' 个字段' : compact(String(v),100);
    return [label,text];
  }).filter(([label,text])=>label==='路径'||!text||!title.endsWith(text));
}
