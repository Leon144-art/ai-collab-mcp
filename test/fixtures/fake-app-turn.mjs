import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export function fakeTurn(emit, behavior) {
  let threadId, turnId;
  const event = (method, data) => emit({ method, params: { threadId, turnId, ...data } });
  const complete = text => {
    event('item/completed', { item: { type:'agentMessage', phase:'final_answer', text } });
    event('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens:30, cachedInputTokens:20, outputTokens:5 } } });
    event('turn/completed', { turn: { id:turnId, status:'completed' } });
  };
  return ({ method, id, params }) => {
    appendFileSync('turn-trace.jsonl', JSON.stringify({ method, id, params }) + '\n');
    const ok = result => emit({ id, result });
    if (method === 'initialized') return;
    if (method === 'thread/start' || method === 'thread/resume') {
      threadId = params.threadId ?? randomUUID();
      return ok({ thread:{ id:threadId }, model:behavior==='deny-model'?'not-allowed':params.model,
        sandbox:{ type:behavior==='bad-sandbox'?'dangerFullAccess':params.sandbox==='read-only'?'readOnly':'workspaceWrite' },
        approvalPolicy:params.approvalPolicy,approvalsReviewer:params.approvalsReviewer });
    }
    if (method === 'threadSection/list') {
      if (behavior==='unsupported') return emit({id,error:{message:'unsupported'}});
      return ok({data:behavior==='create'?[]:[{name:'协作',id:'existing'}]});
    }
    if (method === 'threadSection/create') return ok({section:{name:'协作',id:'new'}});
    if (method === 'turn/start') {
      turnId=randomUUID();
      ok({turn:{id:turnId}});
      event('turn/completed',{turn:{id:'another-turn',status:'failed'}});
      event('item/agentMessage/delta',{delta:'streaming'});
      event('item/completed',{item:{type:'commandExecution',id:'cmd',command:'pwd',exitCode:0,aggregatedOutput:'fixture'}});
      if (behavior.startsWith('hold')) return;
      complete('fixture:'+params.input[0].text.split('\n\n')[0]);
      return;
    }
    if (method === 'turn/steer') {
      if (params.threadId !== threadId || params.expectedTurnId !== turnId) return emit({id,error:{message:'wrong turn'}});
      ok({turnId:behavior==='hold-reject'?'wrong':turnId});
      complete('steered');
      return;
    }
    ok({});
  };
}
