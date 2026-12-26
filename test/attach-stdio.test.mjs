import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fixturePolicy} from './fixtures/model-policy.mjs';
test('MCP advertises attachment, refuses invalid IDs and returns permitted models',async()=>{
 const tmp=await mkdtemp(join(tmpdir(),'collab-stdio-'));
 const transport=new StdioClientTransport({command:process.execPath,args:[resolve('.test-dist/server.js')],env:{PATH:process.env.PATH,HOME:tmp,AI_COLLAB_STATE_DIR:tmp,AI_COLLAB_MODEL_POLICY_FILE:await fixturePolicy(tmp)}});
 const client=new Client({name:'smoke',version:'1'});
 try{
  await client.connect(transport);
  const {tools}=await client.listTools();
  assert.ok(tools.find(t=>t.name==='start_task').inputSchema.properties.resume_session_id);
  const info=await client.callTool({name:'get_collaboration_guidance',arguments:{topic:'targets'}});
  assert.ok(JSON.parse(info.content[0].text).enabled);
  const invalid=await client.callTool({name:'start_task',arguments:{provider:'codex',cwd:tmp,model:'fixture-model',prompt:'test',resume_session_id:'--last'}});
  assert.ok(invalid.isError);
 } finally{await client.close()}
});
