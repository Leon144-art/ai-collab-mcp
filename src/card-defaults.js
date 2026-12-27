const toolNames={web_search:ui('网页搜索','Web search'),web_fetch:ui('网页读取','Web fetch'),shell:ui('命令执行','Shell')};
const scopes={turn:ui('仅下一轮','Next turn only'),session:ui('后续沿用','Rest of session')};
// Build controls only on demand. Scope only preselects the card editor.
function modelSettings(p){
  const box=$('#model-settings'), config=p?.defaults;
  box.onchange=null;
  modelTab.hidden=config===undefined;
  if(modelTab.hidden){modelTab.onclick=null;settingsPage(false);box.replaceChildren();return}
  modelTab.onclick=()=>{settingsPage(true);if(!box.childElementCount)build()};
  box.replaceChildren();
  if(!box.hidden)build();
  function build(){
    if(!config){node(box,'p',ui('无法读取模型偏好，请检查本地设置。','Could not read model defaults. Check the local settings.'));return}
    node(box,'div',p.provider,'provider');
    node(box,'strong',config.model);
    node(box,'p',ui('仅用于此平台和模型的新协作。明确指定的选项优先，扩权仍需确认。','Applies to new collaborations. Explicit options take priority. Extra access still needs approval.'));
    const inputs={};
    for(const id of p.available){
      const row=node(box,'label',toolNames[id]);
      if(id==='shell'&&p.nativeShell){node(row,'small',ui('原生自带','Built in'));continue}
      if(!config.available.includes(id)){node(row,'small',ui('受策略限制','Policy restriction'));continue}
      const field=node(row,'input');field.type='checkbox';field.setAttribute('role','switch');
      field.name='default-'+id;field.checked=config.tools.includes(id);inputs[id]=field;
    }
    if(p.provider==='antigravity')node(box,'p',ui('网页读取也允许沙箱命令联网。原生搜索独立控制。','Web fetch also permits sandboxed commands to use the network. Native search is separate.'));
    if(p.provider==='claude')node(box,'p',ui('命令联网域名仍按会话设置。','Shell network domains are still set per session.'));
    const caption=ui('权限变更的默认范围','Apply card permission changes to');
    node(box,'div',caption,'scope-label');
    const picker=node(box,'div','','scope-options');
    picker.setAttribute('role','group');picker.setAttribute('aria-label',caption);
    let scope=config.scope;
    for(const [key,label] of Object.entries(scopes)){
      const button=node(picker,'button',label);
      button.value=key;button.onclick=()=>{scope=key;update()};
    }
    node(box,'p',ui('仅影响卡片中的预选项。现有会话权限和待生效的更改保持不变。','Preselects the scope only. Existing sessions and saved next-turn changes stay intact.'));
    const bar=node(box,'div','','save-row'),status=node(bar,'span'),save=node(bar,'button',ui('保存','Save'));
    status.setAttribute('role','status');
    function update(){
      for(const b of picker.children)b.setAttribute('aria-pressed',String(b.value===scope));
      save.disabled=scope===config.scope&&Object.entries(inputs).every(([id,field])=>field.checked===config.tools.includes(id));
      status.textContent='';
    }
    box.onchange=update;update();
    save.onclick=async()=>{
      if(save.disabled||box.inert||!save.isConnected)return;
      const defaults={permission_scope:scope};
      for(const [id,input] of Object.entries(inputs))defaults[id]=input.checked;
      save.disabled=true;box.inert=true;
      status.textContent=ui('正在保存…','Saving…');
      try{
        const result=await eventCall('defaults',{defaults,draft_id:config.id});
        if(!save.isConnected)return;
        Object.assign(config,result.defaults);
        preview?.updateScope?.();
        status.textContent=ui('已保存','Saved');
      }catch(e){save.disabled=false;status.textContent=e.message}
      finally{box.inert=false}
    };
  }
}
