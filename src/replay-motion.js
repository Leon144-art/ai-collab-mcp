// History and side pane only. Measure row positions on edits and filter changes,
// never on each pointer event, search keystroke or incoming turn.
const destinations=new WeakMap(),expanders=new WeakMap();
let cancelDrag,landing;
function visibleRows(){
  const positions=new Map();
  const {top,bottom}=list.getBoundingClientRect();
  for(const el of list.querySelectorAll('.project-head,.history-row')){
    const rect=el.getBoundingClientRect();
    if(rect.top>=bottom)break;
    if(rect.height&&rect.bottom>top){
      const key=el.firstElementChild.value||'group:'+el.parentElement.dataset.project;
      positions.set(key,{el,y:rect.top});
    }
  }
  return positions;
}
function reflowList(edit={},project){
  const before=motionOK()&&list.animate&&visibleRows();
  draw();
  const target=edit.action==='create_project'?list.querySelector('[data-project="'+project+'"]'):
    edit.task?list.querySelector('.history-open[value="'+edit.task+'"]'):null;
  // Dragging already positions the viewport. Never scroll the outer client.
  if(target&&!document.body.dataset.dragging&&target.getBoundingClientRect){
    const box=target.getBoundingClientRect(),view=list.getBoundingClientRect();
    if(box.top<view.top)list.scrollTop+=box.top-view.top;
    else if(box.bottom>view.bottom)list.scrollTop+=box.bottom-view.bottom;
  }
  if(!before)return;
  for(const [key,{el,y}] of visibleRows()){
    if(edit.task===key&&document.body.dataset.dragging)continue;
    const dy=before.get(key)?.y-y;
    if(!Number.isFinite(dy)||Math.abs(dy)>list.clientHeight/2)appear(el);
    else if(Math.abs(dy)>1)tween(el,[{transform:'translateY('+dy+'px)'},{transform:'none'}]);
  }
}

list.onpointerdown=e=>{
  const b=e.target.closest('.history-open');
  if(!b||!e.isPrimary||e.button!==0)return;
  delete b.dataset.dragged;
  if(section!=='projects'||busy||!trusted(e)||e.pointerType==='touch')return;
  cancelDrag?.();
  landing?.();
  const item=items.get(b.value),id=e.pointerId;
  const events=new AbortController(),options={signal:events.signal};
  let ghost,target,origin,x,y,frame,last;
  function preview(){
    b.dataset.dragged=document.body.dataset.dragging='true';
    origin=b.getBoundingClientRect();
    ghost=b.cloneNode(true);
    ghost.classList.add('drag-preview');
    ghost.removeAttribute('value');ghost.removeAttribute('title');
    ghost.setAttribute('aria-hidden','true');ghost.inert=true;
    ghost.style.width=origin.width+'px';
    ghost.style.transform='translate3d('+origin.left+'px,'+origin.top+'px,0)';
    document.body.append(ghost);
    b.parentElement.classList.add('dragging');
    // Lift below the pointer so the destination's name remains readable.
    tween(ghost,[{translate:'-10px '+(origin.top-e.clientY-18)+'px'},{translate:'none'}],130);
  }
  function point(now){
    frame=0;
    const bounds=list.getBoundingClientRect();
    const hit=document.elementFromPoint(x,y)?.closest('.project');
    const group=destinations.get(hit);
    const next=group&&group.id!==groupFor(item)?.id?hit:null;
    if(target!==next){
      if(target)delete target.dataset.drop;
      target=next;
      if(target)target.dataset.drop='true';
    }
    const left=Math.max(0,Math.min(innerWidth-origin.width,x+origin.left-e.clientX+10));
    const top=Math.max(0,Math.min(innerHeight-origin.height,y+18));
    ghost.style.transform='translate3d('+left+'px,'+top+'px,0)';
    // Only keep a frame scheduled while moving through a scrollable edge.
    if(!now||x<bounds.left||x>bounds.right||y<bounds.top||y>bounds.bottom)return;
    const edge=Math.min(36,bounds.height/4);
    const speed=Math.max(0,y-bounds.bottom+edge)-Math.max(0,bounds.top+edge-y);
    if(!speed){last=0;return}
    const start=list.scrollTop;
    list.scrollTop+=speed*Math.min(32,last?now-last:16)/45;
    last=now;
    if(list.scrollTop!==start)frame=requestAnimationFrame(point);
  }
  function settle(){
    const start=ghost.getBoundingClientRect();
    cancelTransition(ghost);
    if(target)delete target.dataset.drop;
    delete document.body.dataset.dragging;
    const row=list.querySelector('.history-open[value="'+item.id+'"]');
    const rect=row?.getBoundingClientRect(),bounds=list.getBoundingClientRect();
    const landed=rect&&rect.bottom>bounds.top&&rect.top<bounds.bottom;
    const host=row?.parentElement;
    const returning=host?.classList.contains('dragging');
    host?.classList.remove('dragging');
    const finish=()=>{ghost.remove();landing=undefined};
    landing=()=>{cancelTransition(ghost);cancelTransition(host);finish()};
    ghost.style.transform='translate3d('+start.left+'px,'+start.top+'px,0)';
    if(!landed){tween(ghost,[{opacity:.92},{opacity:0}],110,finish);return}
    const destination='translate3d('+rect.left+'px,'+rect.top+'px,0)';
    const base=returning ? .32 : 0;
    tween(host,[{opacity:base},{opacity:base,offset:.4},{opacity:1}],190);
    tween(ghost,[{transform:ghost.style.transform,opacity:.92},
      {transform:destination,opacity:0}],190,finish);
  }
  function end(up){
    if(up&&up.pointerId!==id)return;
    cancelDrag=undefined;
    events.abort();
    if(frame)cancelAnimationFrame(frame);
    if(b.hasPointerCapture(id))b.releasePointerCapture(id);
    if(!ghost)return;
    if(up&&trusted(up)&&!busy&&b.isConnected){
      x=up.clientX;y=up.clientY;point();
      if(target){move(item,destinations.get(target)).finally(settle);return}
    }
    settle();
  }
  function track(event){
    if(event.pointerId!==id)return;
    x=event.clientX;y=event.clientY;
    if(!ghost){
      if(Math.hypot(x-e.clientX,y-e.clientY)<5)return;
      preview();
    }
    if(!frame)frame=requestAnimationFrame(point);
  }
  b.setPointerCapture(id);
  cancelDrag=()=>end();
  b.addEventListener('pointermove',track,options);
  b.addEventListener('pointerup',end,options);
  b.addEventListener('lostpointercapture',cancelDrag,options);
  b.addEventListener('pointercancel',cancelDrag,options);
  addEventListener('blur',cancelDrag,options);
  addEventListener('resize',cancelDrag,options);
  addEventListener('keydown',key=>{if(key.key==='Escape')end()},options);
  document.addEventListener('visibilitychange',cancelDrag,options);
};
