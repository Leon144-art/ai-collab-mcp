// Only the static shell exists here. Resolve its text and accessibility labels
// before handing any notifications to the card. Never scan conversation data.
const root=document.documentElement;
let english=root.lang==='en';
const ui=(zh,en)=>english?en:zh;
function language(tag){
  if(typeof tag!=='string')return;
  const match=/^(en|zh)(?:[-_][a-z0-9]+)*$/i.exec(tag.trim());
  if(match)return match[1].toLowerCase()==='en'?'en':'zh-CN';
}
function shellLabels(){
  const labels=[];
  for(const element of document.querySelectorAll('#card *, #library, #library *, #reader-empty')){
    for(const node of [...element.attributes,...element.childNodes]){
      if(node.nodeType!==2&&node.nodeType!==3)continue;
      const field=node.nodeType===2?'value':'nodeValue';
      const match=/^\{\{([^{}|]+)\|([^{}|]+)\}\}$/.exec(node[field]);
      if(match)labels.push(()=>{node[field]=ui(match[1],match[2])});
    }
  }
  return ()=>{for(const apply of labels)apply()};
}
function start(result,translate){
  if(closed)return;
  const selected=language(result?.hostContext?.locale)??language(early.get('ui/notifications/host-context-changed')?.locale)??language(globalThis.openai?.locale);
  if(selected&&selected!==root.lang){
    root.lang=selected;
    english=selected==='en';
    translate();
  }
  appLocale=root.lang;
  mount();
}
// Show the server fallback during a slow handshake. Release the label bindings
// once the host has supplied its locale.
{
  const translate=shellLabels();
  translate();
  initialized.then(result=>start(result,translate),()=>start(undefined,translate));
}
