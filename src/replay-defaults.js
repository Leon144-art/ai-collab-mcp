// Only load the policy when Model defaults is opened. One read returns the
// picker options and first model. Further selections read just that model.
function historySettings(){
  const box=$('#model-settings');
  modelTab.hidden=false;
  modelTab.onclick=()=>{
    settingsPage(true);
    if(!box.childElementCount)void show();
  };
  let targets;
  async function show(selection,focusId){
    // Keep the last layout in place while switching. Closing the dialog
    // detaches the anchor, so a late response cannot replace a newer view.
    if(!selection){
      box.replaceChildren();
      node(box,'p',ui('正在读取模型设置…','Loading model defaults…')).setAttribute('role','status');
    }
    const anchor=box.firstElementChild;
    for(const child of box.children)child.inert=true;
    try{
      const p=await call({action:'model_defaults',key:listKey,selection});
      if(!anchor.isConnected||closed)return;
      if(p.targets)targets=p.targets;
      if(!targets.length){
        box.replaceChildren();
        node(box,'p',ui('暂无已放行的模型，请检查本地模型策略。','No models enabled. Check the local model policy.'));
        return;
      }
      const {provider,model}=p;
      const models=targets.find(t=>t.provider===provider).models;
      box.replaceChildren();
      const selectors=node(box,'div','','model-selectors');
      const platforms={codex:'Codex',claude:'Claude Code',antigravity:'Antigravity',dsh:'DeepSeek Harness'};
      function picker(id,label,values,current,display,change){
        const button=node(selectors,'button');
        button.id=id;
        node(button,'span',label);
        const value=node(button,'span','','choice');
        node(value,'span',display(current));
        button.title=current;
        const options={value:current,get options(){
          return values.map(value=>({value,textContent:display(value)}));
        }};
        bindPicker(options,label,()=>show(change(options.value),id),button);
        if(focusId===id)button.focus({preventScroll:true});
      }
      picker('default-platform',ui('平台','Platform'),targets.map(t=>t.provider),provider,
        id=>platforms[id]||id,id=>({provider:id,model:targets.find(t=>t.provider===id).models[0]}));
      picker('default-model',ui('模型','Model'),models,model,modelLabel,id=>({provider,model:id}));
      if(!p.available.length){
        node(box,'p',ui('此平台没有可调整的工具默认权限。','This platform has no configurable tool defaults.'));
        return;
      }
      if(!p.defaults){
        node(box,'p',ui('无法读取模型偏好，请检查本地设置。','Could not read model defaults. Check the local settings.'));
        return;
      }
      const fields=node(box,'div');
      defaultsEditor(fields,p,args=>manage({action:'save_defaults',preference:{provider,model,...args}}),
        {onDirty:dirty=>{
          for(const button of selectors.children)button.disabled=dirty;
        }});
    }catch(e){
      if(!anchor.isConnected||closed)return;
      box.replaceChildren();
      node(box,'p',e.message).setAttribute('role','alert');
      node(box,'button',ui('重新加载','Reload')).onclick=()=>show();
    }
  }
}
