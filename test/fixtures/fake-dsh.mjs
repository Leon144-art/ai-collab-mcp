#!/usr/bin/env node
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const args=process.argv.slice(2);
assert.deepEqual(args.slice(0,2),['headless','--patch']);
assert.match(fs.readFileSync(args[2],'utf8'),/model: deepseek-flash/);
assert.deepEqual(args.slice(3,8),['--json','--permission-mode','read-only','--approval-policy','never']);
assert.equal(args.at(-1),'-');
const id=args.includes('--session-id')?args[args.indexOf('--session-id')+1]:'session-'+randomUUID();
const input=fs.readFileSync(0,'utf8');
const emit=e=>console.log(JSON.stringify(e));
if (!input.includes('LATE_SESSION_FIXTURE')) emit({type:'session',sessionId:id});
emit({type:'thinking',text:'INTERNAL_FIXTURE'});
emit({type:'text',text:'not final'});
if (input.includes("WAIT_FOR_CANCEL")) await new Promise(resolve => setTimeout(resolve, 30000));
if (input.includes("FAIL_NATIVE")) {
  emit({type:"final", sessionId:id, reason:{kind:"failed"}, text:"partial"});
  process.exit(0);
}
if (input.includes("LONG_OUTPUT")) {
  emit({type:"final", sessionId:id, reason:{kind:"completed"}, text:"x".repeat(64000)+"END"});
  process.exit(0);
}
emit({type:'final',sessionId:input.includes('MISMATCH')?'session-'+randomUUID():id,reason:{kind:'completed'},text:args.includes('--session-id')?'continued':'first'});
