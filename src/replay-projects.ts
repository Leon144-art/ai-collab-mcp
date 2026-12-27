// Replay-only labels. The worker never consults these files or changes its cwd.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { publicRoot, binStore } from './history-bin.js';
import { ui } from './locale.js';
import type { Store } from './store.js';
import type { Task } from './types.js';

const label = z.string().trim().min(1).max(100).regex(/^[^\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]+$/u);
const directoryId = z.string().regex(/^dir-[a-f0-9]{24}$/);
const folder = z.strictObject({ id: directoryId, name: z.string().min(1).max(256) });
const projects = z.array(z.strictObject({ id: z.uuid(), name: label }));
type Projects = z.infer<typeof projects>;
const layout = z.strictObject({
  title: label.optional(), favorite: z.literal(true).optional(),
  project: z.union([z.uuid(), folder]).optional(),
});
const registry = (store: Store) => join(store.dir, '.replay-projects-v1.json');
const sidecar = (store: Store, id: string) => join(store.path(id), '.replay-v1.json');
const stale = () => Error(ui('项目或会话已变化，请刷新后重试。','The project or conversation changed. Refresh and try again.'));

const id = z.uuid();
const conversation = { task: id };
const edit = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create_project'), name: label }),
  z.strictObject({ action: z.literal('rename_project'), project: id, name: label }),
  z.strictObject({ action: z.literal('remove_project'), project: id }),
  z.strictObject({ ...conversation, action: z.literal('rename'), name: z.union([label, z.literal('')]) }),
  z.strictObject({ ...conversation, action: z.literal('favorite'), favorite: z.boolean() }),
  z.strictObject({ ...conversation, action: z.literal('move'), project: z.union([id, directoryId]).optional(), target: id.optional() }),
]);

async function read<T>(path: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
  const info = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (!info) return fallback;
  if (!info.isFile() || info.nlink !== 1) throw stale();
  return schema.parse(JSON.parse(await readFile(path, 'utf8')));
}

async function save(path: string, data: unknown) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(data)+'\n', {flag:'wx',mode:0o600});
    await rename(temp,path);
  } finally { await unlink(temp).catch(()=>{}); }
}

export function readProjects(store: Store) {
  return read(registry(store), projects, []);
}

// Use a stable opaque ID. Two unrelated folders named "src" must stay distinct.
function workspace(task: Task) {
  if (!task.cwd) return;
  const id = createHash('sha256').update(task.cwd).digest('hex').slice(0,24);
  return { id:'dir-'+id, name:(basename(task.cwd) || task.cwd).slice(0,256) };
}

function displayTitle(root: Task, prefs: z.infer<typeof layout>) {
  return prefs.title ?? (root.sessionName ?? root.sidebar?.title)?.slice(0,100);
}

export async function queryTitle(store: Store, root: Task) {
  return displayTitle(root, await read(sidecar(store,root.id),layout,{}));
}

function describe(root: Task, prefs: z.infer<typeof layout>, groups: Projects) {
  const home = workspace(root);
  const assigned = typeof prefs.project === 'string' ? groups.find(p=>p.id===prefs.project) : prefs.project;
  return { id: root.id, title: displayTitle(root,prefs), favorite: !!prefs.favorite,
    model: (root.reportedModel || root.model || root.provider).slice(0,128), created: root.createdAt.slice(0,32),
    workspace: home, project: assigned };
}

export async function listItem(store: Store, id: string, groups: Projects, trash: boolean) {
  const source = trash ? await binStore(store,id) : store;
  const root = await publicRoot(source,id);
  const prefs=await read(sidecar(source,id),layout,{}).catch(()=>undefined);
  return { ...describe(root,prefs||{},groups), unavailable:prefs===undefined||undefined };
}

// Only explicit location requests return paths. No client-supplied paths, OS
// commands, file contents or links parsed out of the Markdown index.
export async function location(store: Store, id: string) {
  const task = await publicRoot(store,id);
  const base = resolve(store.records.dir);
  const index = join(base,id,'README.md');
  const info = async (path: string) => lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
  const exists = (await info(join(base,id)))?.isDirectory() && (await info(index))?.isFile();
  const tail = await store.displayTail(task,false).catch(()=>undefined);
  return { taskId: tail?.privateTurn ? undefined : tail?.id, workspace: task.cwd,
    relative: exists ? relative(base,index) : undefined, absolute: exists ? index : undefined };
}

export function organize(store: Store, input: unknown, signal: AbortSignal) {
  const change = edit.parse(input);
  return store.locked(async()=>{
    signal.throwIfAborted();
    const groups = await readProjects(store);
    if (!('task' in change)) {
      const key = change.action==='create_project' ? randomUUID() : change.project;
      if ('name' in change && groups.some(p=>p.id!==key && p.name.toLowerCase()===change.name.toLowerCase()))
        return { issue:ui('项目名称已存在。','A project with this name already exists.') };
      if (change.action==='create_project') groups.push({id:key,name:change.name});
      else {
        const i=groups.findIndex(g=>g.id===key);
        if(i<0)throw stale();
        if(change.action==='rename_project')groups[i]!.name=change.name;
        else groups.splice(i,1); // Unknown project IDs fall back to the original workspace.
      }
      signal.throwIfAborted();
      await save(registry(store),groups);
      return { projects:groups, project:key };
    }
    const root=await publicRoot(store,change.task);
    const path=sidecar(store,root.id);
    const prefs=await read(path,layout,{});
    if(typeof prefs.project==='string'&&!groups.some(p=>p.id===prefs.project))prefs.project=undefined;
    if(change.action==='favorite')prefs.favorite=change.favorite || undefined;
    else if(change.action==='rename')prefs.title=change.name || undefined;
    else if(change.target){
      const dest=await publicRoot(store,change.target);
      const home=workspace(dest);
      if(!home || change.project!==home.id)throw stale();
      prefs.project=home.id===workspace(root)?.id ? undefined : home;
    }else{
      if(change.project && !groups.some(p=>p.id===change.project))throw stale();
      prefs.project=change.project;
    }
    signal.throwIfAborted();
    if(!prefs.project&&!prefs.title&&!prefs.favorite)await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
    else await save(path,prefs);
    return { item:describe(root,prefs,groups), projects:groups };
  });
}
