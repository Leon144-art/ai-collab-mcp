// Only the sidebar loads these controls. Reading never starts a subscription.
replay=(()=>{
  const status=$('#reader-status'), list=$('#recent'), lookup=$('#lookup-id');
  const openButton=$('#lookup-open'), reload=$('#reload'), folders=$('#folders');
  const menu=$('#history-menu'), modal=$('#history-dialog'), empty=$('#reader-empty');
  const more=$('#load-older'), clear=$('#empty-bin'), initial=empty.textContent;
  const library=$('#library'), positions=new Map();
  let listKey, selected, busy, nextRead, section='recent', cursor;
  const trusted=e=>e.isTrusted&&!closed&&!document.hidden;
  async function call(args,name='replay_event'){
    const r=await request('tools/call',{name,arguments:args});
    if(r.isError||!r._meta?.replay)throw Error(r.content?.[0]?.text||ui('客户端未传递回看数据。','The client did not provide replay data.'));
    return r._meta.replay;
  }
  const manage=args=>call({key:listKey,...args},'replay_manage');
  function highlight(){
    for(const b of list.querySelectorAll('.history-open'))b.setAttribute('aria-current',String(b.value===selected));
  }
  function reset(){
    stopMotion();rows.clear();turns.replaceChildren();latest=current=card=selected=undefined;
    // A late page from the previous conversation must not block or unlock this one.
    paging=undefined;earlier.disabled=later.disabled=false;
    delete document.body.dataset.reading;
    note.textContent='';
  }
  // Keep the controls in place. Coalesce rapid navigation to one pending read.
  // Management actions never queue, replace a read, or get replayed.
  async function load(work,navigate=false){
    if(closed)return;
    if(busy){
      if(navigate&&busy==='read')nextRead=work;
      return;
    }
    closePopup(menu);
    busy=navigate?'read':'exclusive';
    library.setAttribute('aria-busy','true');
    try{
      while(work&&!closed){
        nextRead=undefined;
        try{await work()}catch(e){if(!nextRead)status.textContent=e.message}
        work=nextRead;
      }
    }
    finally{
      busy=nextRead=undefined;
      library.removeAttribute('aria-busy');
      reload.disabled=false;
      refresh.disabled=!selected;
      openButton.disabled=!listKey;
    }
  }
  function chooseConversation(task,fromLookup=false){
    if(!task||!listKey)return;
    if(!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(task)){
      status.textContent=ui('请输入完整会话或任务 ID。','Enter a full session or task ID.');return;
    }
    return load(async()=>{
      const data=await call({action:'open',key:listKey,task:task.toLowerCase()});
      if(closed||nextRead)return;
      const changed=selected!==data.root;
      reset();card=data.card;current=data.turn;selected=data.root;
      status.textContent='';
      if(fromLookup&&lookup.value.trim()===task)lookup.value='';
      document.body.dataset.reading='true';
      highlight();render(current);
      if(changed)appear(turns);
    },true);
  }
  const label={
    archive:ui('归档','Archive'),unarchive:ui('取消归档','Unarchive'),
    trash:ui('移到回收站','Move to trash'),restore:ui('恢复到最近','Restore to recent'),
    purge:ui('永久删除','Delete permanently'),empty:ui('清空回收站','Empty trash'),
  };
  const success={
    archive:ui('已归档，可在「已归档」中查看。','Moved to Archived.'),
    unarchive:ui('已取消归档。','Moved to Recent.'),
    trash:ui('已移到回收站，可从那里恢复。','Moved to Trash. You can restore it there.'),
    restore:ui('已恢复到「最近」。','Restored to Recent.'),
    purge:ui('已永久删除本地记录。','Local history deleted permanently.'),
    empty:ui('已删除确认时列出的记录。','Deleted the confirmed conversations.'),
  };
  function size(bytes){
    const n=bytes>=1048576?2:bytes>=1024?1:0;
    return Number((bytes/1024**n).toFixed(1))+' '+['B','KiB','MiB'][n];
  }
  async function changed(action,item){
    if(closed)return;
    if(item&&item.id===selected)reset();
    await catalog(section);
    status.textContent=[success[action],status.textContent].filter(Boolean).join(' ');
  }
  function act(action,item){
    return load(async()=>{
      const info=await manage({action,task:item?.id});
      if(closed)return;
      if(info.done)return changed(action,item);
      if(!info.token)throw Error(ui('请重新预览。','Preview again.'));
      status.textContent='';
      const move=action==='trash',count=info.count,turns=info.turns,p=info.privateTurns;
      $('#history-heading').textContent=move?ui('移到协作回收站？','Move to collaboration trash?'):
        action==='empty'?ui('清空协作回收站？','Empty collaboration trash?'):ui('永久删除会话？','Delete conversation permanently?');
      const summary=$('#history-summary');
      summary.textContent=item?(item.title||item.model):ui(`全部 ${count} 段协作`,`All conversations (${count})`);
      node(summary,'small',[
        item?.id.slice(0,8),ui(`${turns} 轮`,`Turns: ${turns}`),
        p&&ui(`含 ${p} 轮私聊`,`Private turns included: ${p}`),
        ui(`预计可释放 ${size(info.bytes)}`,`Estimated space: ${size(info.bytes)}`),
      ].filter(Boolean).join(' · '));
      $('#history-detail').textContent=move?
        ui('整段记录和工具结果会保留在 MCP 回收站，可随时恢复。清空或永久删除后才会释放空间。原生会话不受影响。',
          'The MCP keeps all turns and tool results until you empty Trash or delete them permanently. You can restore them before then. Native sessions are unaffected.'):
        ui('本地记录、工具结果和可读副本将永久删除，无法撤销。原生会话不受影响。',
          'Local turns, tool results and readable copies will be permanently deleted. This cannot be undone. Native sessions are unaffected.');
      const confirm=$('#history-confirm');
      confirm.textContent=label[action];
      confirm.onclick=e=>{
        if(!trusted(e)||!modal.open||busy)return;
        modal.close();
        void load(async()=>{
          await manage({action:'confirm',token:info.token});
          await changed(action,item);
        });
      };
      modal.onclose=()=>{if(!modal.open)confirm.onclick=null};
      modal.showModal();
    });
  }
  function actions(button,item){
    if(busy)return;
    menu.replaceChildren();
    const choices=section==='trash'?['restore','purge']:[section==='archived'?'unarchive':'archive','trash'];
    for(const [i,action] of choices.entries()){
      const b=node(menu,'button',label[action],i?'history-danger':'');
      b.onclick=e=>{if(trusted(e)){closePopup(menu,true);void act(action,item)}};
    }
    togglePopup(menu,button,()=>{
      const r=button.getBoundingClientRect();
      menu.style.left=Math.max(8,Math.min(r.right-menu.offsetWidth,innerWidth-menu.offsetWidth-8))+'px';
      menu.style.top=Math.max(8,r.bottom+menu.offsetHeight+12>innerHeight?r.top-menu.offsetHeight-4:r.bottom+4)+'px';
    });
  }
  async function catalog(target,append=false){
    const data=await call({action:'list',section:target,offset:append?cursor:undefined});
    if(closed||nextRead)return;
    const switching=section!==target;
    if(switching){
      positions.set(section,[list.scrollLeft,list.scrollTop]);
      reset();
    }
    section=target;
    for(const b of folders.children)b.setAttribute('aria-pressed',String(b.dataset.section===section));
    const trash=section==='trash';
    empty.textContent=trash?ui('从菜单恢复会话，或永久删除本地记录。','Use the menu to restore a conversation or delete it permanently.'):initial;
    listKey=data.key;cursor=data.next;more.hidden=!cursor;
    if(!append)list.replaceChildren();
    status.textContent=data.notice||'';
    const known=new Set(Array.from(list.children,row=>row.firstChild.value));
    for(const item of data.items){
      if(known.has(item.id))continue;
      const row=node(list,'div','','history-row');
      const b=node(row,'button','','history-open');
      const date=new Date(item.created).toLocaleDateString(ui('zh-CN','en-US'),{month:'short',day:'numeric'});
      b.value=item.id;b.title=[item.title,item.model,item.created.slice(0,10),item.id].filter(Boolean).join(' · ');
      node(b,'span',item.title||item.model);
      const meta=node(b,'small');
      node(meta,'span',item.title?item.model:item.id.slice(0,8));
      node(meta,'time',date);
      const options=node(row,'button','···','row-actions');
      options.setAttribute('aria-label',ui('会话操作','Conversation actions')+' · '+(item.title||item.model));
      options.setAttribute('aria-expanded','false');
      options.onclick=()=>actions(options,item);
      b.onclick=()=>{
        if(trash)actions(options,item);
        else if(selected!==item.id||busy)chooseConversation(item.id);
      };
    }
    $('#bin-bar').hidden=!trash||!list.children.length;
    highlight();
    if(switching){
      [list.scrollLeft,list.scrollTop]=positions.get(section)||[0,0];
      appear(list,'translateX(5px)');
      appear(empty);
    }
  }
  return {
    start(){
      $('#library-title').append(palette,tones);
      $('#editor').inert=true;
      $('#card').append(note);
      submit.onclick=withdraw.onclick=null;
      refresh.onclick=()=>chooseConversation(selected);
      reload.onclick=()=>load(()=>catalog(section));
      for(const b of folders.children)b.onclick=()=>{
        const target=b.dataset.section;
        if(target!==section||busy)void load(()=>{if(!listKey||target!==section)return catalog(target)},true);
      };
      more.onclick=()=>load(()=>catalog(section,true));
      clear.onclick=e=>{if(trusted(e))void act('empty')};
      $('#history-cancel').onclick=()=>modal.close();
      list.onscroll=()=>closePopup(menu);
      addEventListener('resize',()=>closePopup(menu));
      openButton.onclick=()=>chooseConversation(lookup.value.trim(),true);
      lookup.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)openButton.click()};
      void load(()=>catalog(section),true);
    },
    fail(message){status.textContent=message},
    read(action,args){return call({action,key:card.key,task:card.task,...args})},
  };
})();
