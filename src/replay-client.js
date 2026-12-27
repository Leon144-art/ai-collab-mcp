// Only the sidebar loads these controls. Reading never starts a subscription.
replay=(()=>{
  const status=$('#reader-status'), list=$('#recent'), lookup=$('#lookup-id');
  const openButton=$('#lookup-open'), reload=$('#reload'), folders=$('#folders');
  const menu=$('#history-menu'), modal=$('#history-dialog'), empty=$('#reader-empty');
  const more=$('#load-older'), clear=$('#empty-bin'), initial=empty.textContent;
  const library=$('#library'), positions=new Map();
  const underline=document.createElement('i');
  let listKey, selected, busy, nextRead, section='recent', cursor;
  const trusted=e=>e.isTrusted&&!closed&&!document.hidden;
  async function call(args,name='replay_event'){
    const r=await request('tools/call',{name,arguments:args});
    if(r.isError||!r._meta?.replay)throw Error(r.content?.[0]?.text||ui('客户端未传递回看数据。','The client did not provide replay data.'));
    return r._meta.replay;
  }
  const manage=args=>call({key:listKey,...args},'replay_manage');
  /* replay-defaults */
  function highlight(){
    for(const b of list.querySelectorAll('.history-open'))b.setAttribute('aria-current',String(b.value===selected));
  }
  function selectTab(){
    const active=folders.querySelector('[data-section="'+section+'"]');
    if(underline.parentNode===active)return;
    // The line follows the tab at any width without observing layout.
    // Sample its current position so rapid clicks can take over mid-flight.
    const from=underline.isConnected&&motionOK()&&underline.animate&&underline.getBoundingClientRect();
    cancelTransition(underline);
    for(const b of folders.children)b.setAttribute('aria-pressed',String(b===active));
    active.append(underline);
    if(!from?.width)return;
    const end=underline.getBoundingClientRect();
    if(end.width)tween(underline,[
      {transform:'translateX('+(from.left-end.left)+'px) scaleX('+(from.width/end.width)+')'},
      {transform:'none'}
    ],225);
  }
  function returnToList(){
    delete document.body.dataset.reading;
    appear(library,'translateX(-8px)');
  }
  function reset(keepPreview=false){
    stopMotion();rows.clear();
    turns.inert=keepPreview;
    if(!keepPreview)turns.replaceChildren();
    latest=current=card=selected=undefined;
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
        try{await work()}catch(e){if(!nextRead)(org.open?orgStatus:status).textContent=e.message}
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
      if(fromLookup&&lookup.value.trim()===task){query=lookup.value='';draw()}
      document.body.dataset.reading='true';
      highlight();render(current);
      if(changed&&matchMedia('(max-width:720px)').matches)appear($('#card'),'translateX(8px)');
      else if(changed)appear(turns);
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
  /* replay-organizer */
  /* replay-motion */
  /* replay-pane */
  const items=new Map(),collapsed=new Set(), favorites=$('#favorites'), projectBar=$('#project-bar');
  const collapseAll=$('#collapse-projects'), create=$('#new-project');
  const dates=new Intl.DateTimeFormat(ui('zh-CN','en-US'),{month:'short',day:'numeric'});
  const source=tab=>tab==='projects'?'recent':tab;
  let projects=[],custom=new Map(),onlyFavorites=false,query='';
  function setProjects(next){
    projects=next||[];
    custom=new Map(projects.map(p=>[p.id,p]));
  }
  function groupFor(item){
    const dest=item.project;
    return (dest?.id.startsWith('dir-')?dest:custom.get(dest?.id))||item.workspace;
  }
  function matches(item){
    return (!onlyFavorites||item.favorite)&&(!query||
      [item.title,item.model,modelLabel(item.model),item.id,item.workspace?.name,groupFor(item)?.name].some(v=>v?.toLowerCase().includes(query)));
  }
  function groupsForList(){
    const groups=new Map();
    for(const p of projects)groups.set(p.id,{...p,custom:true,members:[]});
    function auto(p){
      if(!groups.has(p.id))groups.set(p.id,{...p,members:[]});
      return groups.get(p.id);
    }
    for(const item of items.values()){
      if(item.workspace)auto(item.workspace).target=item.id;
      const group=auto(groupFor(item)||{id:'',name:ui('其他会话','Other conversations')});
      if(matches(item))group.members.push(item);
    }
    const counts=new Map();
    for(const group of groups.values())counts.set(group.name,(counts.get(group.name)||0)+1);
    for(const group of groups.values()){
      group.label=group.name;
      if(counts.get(group.name)>1)group.label+=' · '+group.id.slice(-5);
    }
    return groups;
  }
  function appendRow(parent,item){
    const row=node(parent,'div','','history-row');
    const b=node(row,'button','','history-open');
    b.value=item.id;b.setAttribute('value',item.id);
    b.setAttribute('aria-current',String(item.id===selected));
    b.title=[item.title,item.model,item.created.slice(0,10),item.id].filter(Boolean).join(' · ');
    const title=node(b,'span',item.title||modelLabel(item.model));
    if(item.favorite)glyph(title,'star').setAttribute('class','favorite-mark');
    const meta=node(b,'small'), date=new Date(item.created);
    node(meta,'span',item.title?modelLabel(item.model):item.id.slice(0,8));
    if(Number.isFinite(+date))node(meta,'time',dates.format(date));
    const options=node(row,'button','···','row-actions');
    options.setAttribute('aria-label',ui('会话操作','Conversation actions')+' · '+(item.title||item.model));
    options.setAttribute('aria-expanded','false');
    options.onclick=()=>actions(options,item);
    b.onclick=e=>{
      if(e.detail&&b.dataset.dragged)return;
      if(section==='trash')actions(options,item);
      else if(selected!==item.id||busy)chooseConversation(item.id);
      else if(!document.body.dataset.reading){
        document.body.dataset.reading='true';appear($('#card'),'translateX(8px)');
      }
    };
  }
  const favoritesFirst=(a,b)=>Number(!!b.favorite)-Number(!!a.favorite);
  function drawGroup(parent,group){
    const el=node(parent,'section','','project');
    el.dataset.project=group.id;
    const head=node(el,'div','','project-head'), toggle=node(head,'button','','project-toggle');
    glyph(toggle,'folder');glyph(toggle,'chevron');
    node(toggle,'span',group.label);toggle.title=group.label;
    node(toggle,'small',String(group.members.length));
    if(group.custom){
      const options=named(node(head,'button','···'),ui('项目操作','Project actions')+' · '+group.name);
      options.onclick=()=>projectMenu(options,group);
    }
    const body=node(el,'div','','project-body');
    body.dataset.empty=ui('拖到此处归组','Drop a conversation here');
    function populate(){
      if(!body.childElementCount)for(const item of group.members.sort(favoritesFirst))appendRow(body,item);
    }
    body.hidden=collapsed.has(group.id);
    toggle.setAttribute('aria-expanded',String(!body.hidden));
    if(!body.hidden)populate();
    function expand(open,changes){
      if(open===!collapsed.has(group.id))return;
      if(open)collapsed.delete(group.id);else collapsed.add(group.id);
      changes.push({
        el:body,open,
        update(){
          toggle.setAttribute('aria-expanded',String(open));
          body.dataset.folding='true';
          if(open)populate();
        },
        done(){
          delete body.dataset.folding;
          if(!open)body.replaceChildren();
        }
      });
    }
    toggle.onclick=()=>{
      const changes=[];
      expand(collapsed.has(group.id),changes);
      discloseTogether(changes);updateCollapse();
    };
    expanders.set(el,expand);
    if(group.target||group.custom)destinations.set(el,group);
  }
  function updateCollapse(){
    const any=!!list.querySelector('.project-toggle[aria-expanded=true]');
    const icon=any?'collapse':'expand';
    if(collapseAll.dataset.icon===icon)return;
    collapseAll.dataset.icon=icon;
    collapseAll.replaceChildren();glyph(collapseAll,icon);
    named(collapseAll,any?ui('全部收起','Collapse all'):ui('全部展开','Expand all'));
    collapseAll.onclick=()=>{
      const changes=[];
      for(const group of list.querySelectorAll('.project'))expanders.get(group)(!any,changes);
      discloseTogether(changes);updateCollapse();
    };
  }
  function draw(){
    cancelDrag?.();
    landing?.();
    closePopup(menu);
    const grouped=section==='projects',frag=document.createDocumentFragment();
    projectBar.hidden=!grouped;
    if(grouped){
      let count=0;
      for(const g of groupsForList().values()){
        if(!g.members.length&&(!g.custom||onlyFavorites||query&&!g.name.toLowerCase().includes(query)))continue;
        drawGroup(frag,g);count++;
      }
      projectBar.querySelector('span').textContent=ui('项目','Projects')+' · '+count;
      collapseAll.hidden=!count;
    }else for(const item of [...items.values()].filter(matches).sort(favoritesFirst))appendRow(frag,item);
    if(!frag.firstChild&&(query||onlyFavorites))node(frag,'p',cursor?
      ui('已加载的记录中没有匹配项，可加载更多。','No matches on these pages. Load more to search earlier entries.'):
      ui('没有匹配的会话。','No matching conversations.'),'no-matches');
    list.replaceChildren(frag);
    if(grouped)updateCollapse();
    $('#bin-bar').hidden=section!=='trash'||!items.size||!!query||onlyFavorites;
  }
  async function catalog(target,append=false){
    const previous=section,switching=section!==target;
    const refreshRows=listKey&&!switching&&!append;
    const reuse=listKey&&switching&&source(target)===source(section);
    const data=reuse?null:await call({action:'list',section:source(target),offset:append?cursor:undefined});
    if(closed||nextRead)return;
    const changeHint=switching&&!reuse&&(selected||section==='trash'||target==='trash');
    if(switching){
      positions.set(section,[list.scrollLeft,list.scrollTop]);
      if(!reuse)reset();
    }
    section=target;
    selectTab();
    empty.textContent=section==='trash'?ui('从菜单恢复会话，或永久删除本地记录。','Use the menu to restore a conversation or delete it permanently.'):initial;
    if(data){
      if(!listKey)historySettings();
      listKey=data.key;cursor=data.next;more.hidden=!cursor;
      if(!append)items.clear();
      for(const item of data.items)items.set(item.id,item);
      setProjects(data.projects);
      status.textContent=data.notice||'';
    }
    if(refreshRows)reflowList();else draw();
    if(switching){
      [list.scrollLeft,list.scrollTop]=positions.get(section)||[0,0];
      const tabs=[...folders.children].map(b=>b.dataset.section);
      appear($('#catalog'),tabs.indexOf(target)>tabs.indexOf(previous)?'translateX(7px)':'translateX(-7px)');
      if(changeHint)appear(empty);
    }
  }
  return {
    start(){
      selectTab();
      $('#library-title').append(palette,tones);
      $('#editor').inert=true;
      $('#card').append(note);
      if(!pane)submit.onclick=withdraw.onclick=null;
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
      const header=$('#card header'),back=node(header,'button',ui('目录','History'));
      back.id='back-list';glyph(back,'back');header.prepend(back);
      back.onclick=returnToList;
      pane?.start(back);
      refresh.onclick=()=>chooseConversation(selected);
      glyph(favorites,'star');glyph(create,'plus');
      favorites.onclick=()=>{
        onlyFavorites=!onlyFavorites;
        favorites.setAttribute('aria-pressed',String(onlyFavorites));reflowList();
      };
      create.onclick=e=>{if(trusted(e)&&!busy)rename()};
      lookup.oninput=()=>{query=lookup.value.trim().toLowerCase();draw()};
      openButton.onclick=()=>{
        const value=lookup.value.trim();
        if(/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value))chooseConversation(value,true);
        else if(cursor&&(value||onlyFavorites))void load(()=>catalog(section,true),true);
        else lookup.focus();
      };
      lookup.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)openButton.click()};
      void load(()=>catalog(section),true);
    },
    closeDefaults(){
      settingsPage(false);
      $('#model-settings').replaceChildren();
    },
    fail(message){status.textContent=message},
    read(action,args){return call({action,key:card.key,task:card.task,...args})},
  };
})();
