// Only compiled into the Antigravity side pane. A history selection never
// becomes writable until a separate, user-initiated live attachment succeeds.
pane=(()=>{
  let session,reader,connect,back,liveRefresh;
  const editor=$('#editor');
  const title=ui('接入实时','Connect live');
  function connection(args){
    return request('tools/call',{name:'pane_connection',arguments:{pane:session,...args}});
  }
  function enableLive(e){
    if(!trusted(e)||!replay||!selected||busy||!session)return;
    const root=selected;
    connect.disabled=true;
    void load(async()=>{
      try{
        const response=await connection({task:root}),binding=response._meta?.card;
        if(closed)return;
        if(response.isError||!binding?.key||!binding.task)
          throw Error(response.content?.[0]?.text||ui('未能连接实时卡片。','Unable to connect to the live card.'));
        // Keep the read-only view inert until the first live snapshot arrives.
        closePopup(tones);modelSettings(undefined);
        reset(true);selected=root;replay=undefined;
        card=binding;
        document.body.dataset.reading=document.body.dataset.live='true';
        editor.inert=false;
        editor.querySelector('footer').prepend(note);
        connect.hidden=true;
        back.textContent=ui('返回目录','Back to history');glyph(back,'back');
        state.textContent=ui('同步中','Syncing');state.className='';
        syncUI.before(palette);$('#history').prepend(tones);
        syncSetting(true);
        refresh.onclick=liveRefresh;
        wake();
      }catch(error){note.textContent=error.message}
      finally{connect.disabled=false}
    });
  }
  function leave(e){
    if(!trusted(e)||busy||sending)return;
    if(replay){returnToList();return}
    if(current?.pending){
      receipt.textContent=ui('这条插话还在排队，请先撤回或等待投递。','Withdraw the queued message or wait for delivery first.');
      return;
    }
    const key=card.key;
    clearTimeout(timer);grace.reset();showApproval(undefined);
    closePopup(tones);$('#library-title').append(palette,tones);
    modelSettings(undefined);
    reset();replay=reader;historySettings();syncing=urgent=false;syncSetting(true);
    void connection({disconnect:key}).catch(()=>{});
    delete document.body.dataset.live;
    returnToList();
    editor.inert=true;
    $('#card').append(note);
    form.hidden=route.hidden=withdraw.hidden=stopTurn.hidden=true;
    clearTimeout(preview?.delay);closePicker();
    preview=permissionChange=stopping=pressedTurn=undefined;
    permissions.open=false;choices.replaceChildren();
    receipt.textContent=input.value='';input.style.height='';
    to.value=reply.value='b';
    refresh.onclick=()=>chooseConversation(selected);
    refresh.title=ui('刷新会话','Refresh conversation');
    refresh.disabled=true;
    connect.hidden=false;
    back.textContent=ui('目录','History');glyph(back,'back');
    highlight();
  }
  return {
    ready(){
      if(!turns.inert)return;
      turns.replaceChildren();turns.inert=false;
      appear(turns);
    },
    notice(method,params){
      if(method!=='ui/notifications/tool-result'||!params?._meta?.pane)return;
      session=params._meta.pane;
      if(connect)connect.disabled=false;
    },
    start(button){
      reader=replay;back=button;liveRefresh=refresh.onclick;
      $('#library h1').textContent=ui('协作面板','Collaboration panel');
      const bar=node($('#card'),'div','','pane-nav');
      $('#card').prepend(bar);bar.append(back);
      back.onclick=leave;
      connect=node(bar,'button',title);connect.id='connect-live';
      connect.disabled=!session;connect.onclick=enableLive;
      connect.title=ui('接入所选会话，向接收方插话并处理审批。','Follow this conversation, message its recipient and review approvals.');
      // A standalone tab has no verified initiating chat. Do not route a note
      // into whichever unrelated conversation happens to be in the foreground.
      to.value='b';to.disabled=true;
      for(const o of to.options)if(o.value!=='b')o.disabled=true;
      to.parentElement.hidden=true;
    }
  };
})();
