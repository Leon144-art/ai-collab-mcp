import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const flags = process.argv.slice(2);
const dir = flags.find(x => x.startsWith('--gemini-dir=')).split('=')[1];
assert.ok(flags.includes('--sandbox'));
const settings = JSON.parse(readFileSync(join(dir,'cli/settings.json')));
for (const rule of ['command(*)','write_file(*)','mcp(*)']) assert.ok(settings.permissions.deny.includes(rule));
const models = ['fixture-model', 'fixture-model-low', 'fixture-model-high', 'gemini-4-hydrogen-low'];
let sessionId, promptId, mode, model;
const emit = value => console.log(JSON.stringify({jsonrpc:'2.0',...value}));
const update = update => emit({method:'session/update',params:{sessionId,update}});
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params,result} = JSON.parse(line);
  const reply = result => emit({id,result});
  if (method === 'initialize') reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}});
  else if (method === 'session/new' || method === 'session/resume') {
    sessionId=params.sessionId||randomUUID();
    reply({sessionId,models:{availableModels:models.map(modelId=>({modelId}))},modes:{availableModes:['default','auto'].map(id=>({id}))}});
  } else if (method === 'session/set_model') {
    assert.ok(models.includes(params.modelId));
    model=params.modelId;
    reply({});
  } else if (method === 'session/set_config_option') {
    mode=params.value;
    const options=[{id:'model',currentValue:model},{id:'mode',currentValue:mode}];
    const level=model.match(/-(low|high)$/)?.[1];
    if (level) options.push({id:'thought_level',currentValue:level});
    reply({configOptions:options});
  } else if (method === 'session/prompt') {
    promptId=id;
    const rawInput={Path:join(process.cwd(),'example.txt')};
    // Only the approval fixtures provide a file. Ordinary turns need no decision.
    if (!existsSync(rawInput.Path)) {
      const prompt=params.prompt[0].text.split('\n\nDo the requested task only;')[0].replace(/^【[^\n]*】\n/, '').trim();
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'fixture:'+prompt}});
      reply({stopReason:'end_turn'});
      break;
    }
    const toolCall={toolCallId:'read',name:'read_file',kind:'read',args:rawInput,rawInput};
    update({sessionUpdate:'tool_call',...toolCall,status:'pending'});
    emit({id:90,method:'session/request_permission',params:{sessionId,toolCall,options:[
      {kind:'allow_always',optionId:'always'},{kind:'reject_once',optionId:'no'},{kind:'allow_once',optionId:'yes'}]}});
  } else if (id===90) {
    const decision=result.outcome.optionId;
    update({sessionUpdate:'tool_call_update',toolCallId:'read',status:decision==='yes'?'completed':'failed',rawOutput:decision});
    for(const text of [mode,':',decision]) update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
    emit({id:promptId,result:{stopReason:'end_turn',usage:{inputTokens:11,cachedReadTokens:8,outputTokens:2}}});
    break;
  } else throw Error('unexpected request');
}
