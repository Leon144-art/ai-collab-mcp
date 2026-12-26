// Injected only in the standalone resource. Reuse the card's renderer and
// history controls, without starting its live subscription or editor.
replay=(()=>{
  const status=$('#reader-status'), list=$('#recent'), lookup=$('#lookup-id');
  const openButton=$('#lookup-open'), reload=$('#reload');
  let listKey, selected, busy=false;
  async function call(args){
    const r=await request('tools/call',{name:'replay_event',arguments:args});
    if(r.isError||!r._meta?.replay)throw Error(r.content?.[0]?.text||ui('客户端未传递回看数据。','The client did not provide replay data.'));
    return r._meta.replay;
  }
  function highlight(){
    for(const b of list.children)b.setAttribute('aria-current',String(b.value===selected));
  }
  async function load(work){
    if(busy||closed)return;
    busy=true;
    list.inert=reload.disabled=openButton.disabled=refresh.disabled=true;
    status.textContent=ui('读取中…','Loading…');
    try{await work()}
    catch(e){status.textContent=e.message}
    finally{
      list.inert=reload.disabled=busy=false;
      refresh.disabled=!selected;
      openButton.disabled=!listKey;
    }
  }
  function chooseConversation(task){
    if(!task||!listKey)return;
    if(!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(task)){
      status.textContent=ui('请输入完整会话或任务 ID。','Enter a full session or task ID.');return;
    }
    return load(async()=>{
      const data=await call({action:'open',key:listKey,task:task.toLowerCase()});
      if(closed)return;
      stopMotion();rows.clear();turns.replaceChildren();latest=undefined;
      card=data.card;current=data.turn;selected=data.root;
      note.textContent=status.textContent=lookup.value='';
      document.body.dataset.reading='true';
      highlight();render(current);
    });
  }
  function catalog(){
    return load(async()=>{
      const data=await call({action:'list'});
      if(closed)return;
      listKey=data.key;list.replaceChildren();
      status.textContent=data.notice||'';
      for(const item of data.items){
        const b=node(list,'button');
        const date=new Date(item.created).toLocaleDateString(ui('zh-CN','en-US'));
        b.value=item.id;b.title=item.id;
        node(b,'span',item.title||item.model);
        node(b,'small',[item.title&&item.model,date,item.id.slice(0,8)].filter(Boolean).join(' · '));
        b.onclick=()=>chooseConversation(b.value);
      }
      highlight();
    });
  }
  return {
    start(){
      $('#editor').inert=true;
      $('#card').append(note);
      submit.onclick=withdraw.onclick=null;
      refresh.onclick=()=>chooseConversation(selected);
      reload.onclick=catalog;
      openButton.onclick=()=>chooseConversation(lookup.value.trim());
      lookup.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)openButton.click()};
      void catalog();
    },
    fail(message){status.textContent=message},
    read(action,args){return call({action,key:card.key,task:card.task,...args})},
  };
})();
