// Shared by the sidebar's project controls and conversation menus. Only a user
// gesture can send an edit or put a selected value on the clipboard.
const org=$('#organizer'), fields=$('#organizer-body'), saveButton=$('#org-save'), closeButton=$('#org-close');
const orgStatus=org.querySelector('[role=status]');
const shapes={
  star:'M10 2 12.46 7 18 7.8 14 11.7 14.94 17.2 10 14.6 5.06 17.2 6 11.7 2 7.8 7.54 7Z',
  folder:'M2 6V4a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Zm0 1h16',
  chevron:'m7 4 6 6-6 6', back:'m12 4-6 6 6 6', plus:'M10 3v14M3 10h14',
  collapse:'m5 5 5 4 5-4M5 15l5-4 5 4', expand:'m5 7 5-4 5 4M5 13l5 4 5-4',
  edit:'m3 13 10-10q1-1 2 0l2 2q1 1 0 2L7 17l-5 1Zm9-9 4 4',
  copy:'M7 7h10v10H7zM4 13H3V3h10v1',
  file:'M4 2h8l4 4v12H4zM12 2v5h4M7 10h6M7 13h4',
  archive:'M2 3h16v4H2zM4 7v10h12V7M8 10h4',
  restore:'M2 8h6M2 8V2m0 6a8 8 0 1 1 1 7',
  trash:'M3 5h14M7 5V2h6v3M5 5l1 13h8l1-13M8 8v6M12 8v6',
};
function glyph(el,name){
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 20 20');svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',shapes[name]);svg.append(path);el.prepend(svg);return svg;
}
function named(button,text){
  button.title=text;button.setAttribute('aria-label',text);return button;
}
function popupActions(button,choices){
  if(busy)return;
  menu.replaceChildren();
  for(const spec of choices){
    if(!spec){node(menu,'hr');continue}
    const [icon,text,run,danger]=spec;
    const b=node(menu,'button',text,danger?'history-danger':'');
    glyph(b,icon);
    b.onclick=e=>{if(trusted(e)){closePopup(menu,true);run()}};
  }
  togglePopup(menu,button,()=>{
    const r=button.getBoundingClientRect();
    menu.style.left=Math.max(8,Math.min(r.right-menu.offsetWidth,innerWidth-menu.offsetWidth-8))+'px';
    menu.style.top=Math.max(8,r.bottom+menu.offsetHeight+12>innerHeight?r.top-menu.offsetHeight-4:r.bottom+4)+'px';
  });
}
function formDialog(title,submit,run){
  fields.replaceChildren();orgStatus.textContent='';
  $('#organizer-title').textContent=title;
  saveButton.hidden=!run;
  saveButton.textContent=submit||'';
  saveButton.classList.remove('history-danger');
  closeButton.textContent=run?ui('取消','Cancel'):ui('关闭','Close');
  closeButton.onclick=()=>org.close();
  saveButton.onclick=e=>{if(trusted(e)&&org.open&&!busy)run?.()};
  fields.onkeydown=e=>{
    if(run&&trusted(e)&&!e.isComposing&&e.key==='Enter'&&e.target.tagName==='INPUT'){
      e.preventDefault();run();
    }
  };
  org.showModal();
}
function editValues(edit){
  return load(async()=>{
    const data=await manage({action:'organize',edit});
    if(closed)return;
    if(data.issue){(org.open?orgStatus:status).textContent=data.issue;return}
    if(org.open)org.close();
    if(data.projects)setProjects(data.projects);
    if(data.item)items.set(data.item.id,data.item);
    if(data.project)collapsed.delete(data.project);
    if(edit.action==='create_project'&&(query||onlyFavorites)){
      query=lookup.value='';onlyFavorites=false;favorites.setAttribute('aria-pressed','false');
    }
    if(edit.action==='move')collapsed.delete(groupFor(data.item)?.id);
    status.textContent='';
    draw();
    const target=edit.action==='create_project'?list.querySelector('[data-project="'+data.project+'"]'):
      edit.task?list.querySelector('.history-open[value="'+edit.task+'"]'):null;
    if(target){target.scrollIntoView?.({block:'nearest'});appear(target)}
  });
}
function rename(item,group){
  const title=item?ui('重命名会话','Rename conversation'):group?ui('重命名项目','Rename project'):ui('新建项目','New project');
  formDialog(title,!item&&!group?ui('创建','Create'):ui('保存','Save'),()=>{
    const name=input.value.trim();
    if(!item&&!name){input.focus();return}
    void editValues(item?{action:'rename',task:item.id,name}:group?
      {action:'rename_project',project:group.id,name}:{action:'create_project',name});
  });
  const input=node(fields,'input');
  input.setAttribute('aria-label',title);input.maxLength=100;
  input.value=item?.title||group?.name||'';
  if(item)node(fields,'p',ui('只改回看标题，留空恢复原名。','Changes only the history title. Clear it to restore the original.'));
  input.focus();input.select();
}
function projectMenu(button,group){
  popupActions(button,[
    ['edit',ui('重命名项目','Rename project'),()=>rename(null,group)],
    ['trash',ui('移除项目分组','Remove project group'),()=>{
      formDialog(ui('移除项目分组？','Remove project group?'),ui('移除分组','Remove group'),
        ()=>editValues({action:'remove_project',project:group.id}));
      saveButton.classList.add('history-danger');
      node(fields,'strong',group.name);
      node(fields,'p',ui('其中的会话将按原工作目录归组。所有会话和文件都会保留。',
        'Conversations return to their original workspace groups. All conversations and files are kept.'));
    },true],
  ]);
}
function move(item,group){
  if(group&&groupFor(item)?.id===group.id)return;
  void editValues({action:'move',task:item.id,project:group?.id,target:group?.target});
}
function moveMenu(item){
  const choices=groupsForList();
  formDialog(ui('移到项目','Move to project'),ui('移动','Move'),()=>{
    if(select.value===(item.project?.id||'')){org.close();return}
    move(item,choices.get(select.value));
  });
  node(fields,'p',item.title||item.model);
  const select=node(fields,'select');
  select.setAttribute('aria-label',ui('项目','Project'));
  node(select,'option',ui('按工作目录自动归组','Group by workspace')).value='';
  for(const group of choices.values()){
    if(group.id===item.workspace?.id||!group.id||(!group.custom&&!group.target))continue;
    node(select,'option',group.label).value=group.id;
  }
  select.value=item.project?.id||'';
  node(fields,'p',ui('只调整回看分组，工作目录和权限保持不变。','Only changes the history group. Workspace and permissions stay the same.'));
  select.focus();
}
async function copyValue(title,value){
  const feedback=org.open?orgStatus:status;
  try{
    await navigator.clipboard.writeText(value);
    feedback.textContent=ui('已复制','Copied')+' · '+title;
  }catch{
    // Some embedded hosts deny clipboard access. Keep a selectable fallback.
    if(closed)return;
    if(!org.open)formDialog(title);
    const input=fields.querySelector('input[readonly]')||node(fields,'input');
    input.readOnly=true;input.value=value;input.setAttribute('aria-label',title);
    input.focus();input.select();
    orgStatus.textContent=ui('客户端限制了剪贴板，已选中内容，请手动复制。','Clipboard access is blocked. Copy the selected text manually.');
  }
}
function locations(item){
  return load(async()=>{
    const paths=await call({action:'location',task:item.id,key:listKey});
    if(closed)return;
    formDialog(ui('会话位置','Conversation location'));
    node(fields,'p',item.title||item.model);
    function entry(label,value){
      if(!value)return;
      const line=node(fields,'div','','location'),body=node(line,'div');
      node(body,'span',label);node(body,'code',value);
      const button=named(node(line,'button'),ui('复制','Copy')+' · '+label);
      glyph(button,'copy');
      button.onclick=e=>{if(trusted(e))void copyValue(label,value)};
    }
    entry(ui('会话 ID','Conversation ID'),item.id);
    entry(ui('最新任务 ID','Latest task ID'),paths.taskId);
    entry(ui('工作目录','Workspace'),paths.workspace);
    entry(ui('记录相对路径','Relative record path'),paths.relative);
    entry(ui('记录绝对路径','Absolute record path'),paths.absolute);
    node(fields,'p',paths.absolute?ui('相对路径以协作记录目录为起点。','Relative to the collaboration records folder.'):
      ui('未找到可读记录副本。','The readable record copy is unavailable.'));
  });
}
function actions(button,item){
  const trash=section==='trash';
  const choices=trash?[]:[
    ['star',item.favorite?ui('取消收藏','Remove favorite'):ui('收藏','Add to favorites'),
      ()=>editValues({action:'favorite',task:item.id,favorite:!item.favorite})],
    ['edit',ui('重命名','Rename'),()=>rename(item)],
    ['folder',ui('移到项目','Move to project'),()=>moveMenu(item)],null,
  ];
  choices.push(['copy',ui('复制会话 ID','Copy conversation ID'),()=>copyValue(ui('会话 ID','Conversation ID'),item.id)]);
  if(!trash)choices.push(['file',ui('查看位置与复制路径','Location and paths'),()=>locations(item)]);
  const first=trash?'restore':section==='archived'?'unarchive':'archive',last=trash?'purge':'trash';
  choices.push(null,[first==='archive'?'archive':'restore',label[first],()=>act(first,item)],
    ['trash',label[last],()=>act(last,item),true]);
  popupActions(button,choices);
}
