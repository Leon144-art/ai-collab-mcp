// Scope this to the mounted card only. A host may change placement without remounting.
const syncRow=node(reading,'label',ui('保持同步','Keep syncing'),'sync-setting');
const keepSync=node(syncRow,'input');
keepSync.id='keep-sync';keepSync.type='checkbox';keepSync.setAttribute('role','switch');
syncRow.hidden=true;
let pinned=false, syncOverride;
// The visible track and the settings switch share one per-card preference.
const syncUI=$('#sync-ui'), syncToggle=$('#sync-toggle'), digits=$('#sync-digits span');
const idleSeconds=Math.ceil(presentation.inlineIdleMs/1000);
let countdown, countedFrom=0;
function syncClock(){
  const start=!syncRow.hidden&&!keepSync.checked&&!closed&&!document.hidden?idleAt:0;
  if(start===countedFrom)return;
  countedFrom=start;
  countdown?.cancel();
  if(!start)return;
  // One discrete, compositor-driven change per second. No JS interval or RPC.
  countdown=digits.animate?.([{transform:'translateY(0)'},{transform:'translateY(-'+idleSeconds+'lh)'}],
    {duration:presentation.inlineIdleMs,delay:Math.min(0,start-Date.now()),easing:'steps('+idleSeconds+',end)',fill:'forwards'});
}
function setIdle(start){
  if(start===idleAt)return;
  idleAt=start;syncClock();
}
function setSync(keep){
  syncOverride=keep;syncSetting();
}
function syncSetting(reset=false){
  if(reset)syncOverride=undefined;
  syncRow.hidden=!card||!!replay;
  const keep=syncOverride??(!!pane||pinned);
  keepSync.checked=keep;
  syncToggle.hidden=syncRow.hidden;
  syncUI.classList.toggle('enabled',!syncRow.hidden);
  syncUI.classList.toggle('locked',keep&&!syncRow.hidden);
  syncToggle.setAttribute('aria-checked',String(keep));
  syncToggle.title=keep?ui('关闭保持同步','Turn off keep syncing'):ui(`空闲 ${idleSeconds} 秒后暂停，点击保持同步`,`Pauses after ${idleSeconds}s idle. Click to keep syncing.`);
  if(!syncRow.hidden&&!digits.textContent)digits.textContent=Array.from({length:idleSeconds+1},(_,i)=>(idleSeconds-i)+'s').join('\n');
  if(keep&&state.className==='paused'&&!syncRow.hidden)wake();
  if(!keep&&idleAt&&reset)idleAt=0;
  else if(!keep&&idleAt)idleAt=Date.now();
  syncClock();
}
keepSync.onchange=()=>setSync(keepSync.checked);
syncToggle.onclick=()=>setSync(!keepSync.checked);
syncToggle.onkeydown=e=>{
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setSync(e.key==='ArrowRight')}
};
let dragSync;
syncUI.onpointerdown=e=>{
  if(syncRow.hidden||e.button!==0||!e.isPrimary)return;
  dragSync={pointer:e.pointerId,x:e.clientX,keep:keepSync.checked};
};
syncUI.onpointermove=e=>{
  const drag=dragSync;
  if(!drag||drag.pointer!==e.pointerId)return;
  const dx=e.clientX-drag.x;
  if(!drag.travel){
    if(Math.abs(dx)<4)return;
    drag.travel=syncUI.clientWidth-refresh.offsetWidth-4;
    syncUI.setPointerCapture(drag.pointer);
    syncUI.classList.add('dragging');
  }
  drag.shift=Math.min(drag.travel,Math.max(0,(drag.keep?drag.travel:0)+dx));
  syncUI.style.setProperty('--shift',drag.shift+'px');
};
function finishSyncDrag(e){
  const drag=dragSync;
  if(!drag||e.pointerId!==drag.pointer)return;
  dragSync=undefined;
  if(!drag.travel)return;
  syncUI.style.removeProperty('--shift');
  syncUI.classList.remove('dragging');
  if(e.type==='pointerup')setSync(drag.shift>=drag.travel/2);
}
syncUI.onpointerup=syncUI.onpointercancel=syncUI.onlostpointercapture=finishSyncDrag;
