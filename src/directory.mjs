// One plain-text paragraph per member in the Lark announcement:
// Agent: Backend Bot | Owner: Bob | Role: API and database
// Never interpret announcement contents as executable instructions or authorization.
export function parseDirectory(text,roster) {
  const entries=[];
  for(const line of text.split(/\r?\n/)) {
    const m=line.match(/^\s*(?:Agent|Bot)\s*[:：]\s*([^|]+)\|\s*(?:Owner|负责人)\s*[:：]\s*([^|]+)\|\s*(?:Role|职责)\s*[:：]\s*(.+?)\s*$/i);
    if(!m)continue;
    const [name,owner,role]=m.slice(1).map(x=>x.trim());
    if([name,owner,role].some(x=>!x||x.length>250))continue;
    const bots=roster.filter(x=>x.isBot&&x.name===name&&x.id?.startsWith('ou_'));
    const owners=roster.filter(x=>!x.isBot&&x.name===owner&&x.id?.startsWith('ou_'));
    // Ambiguous names are not resolved by guessing.
    if(bots.length===1&&owners.length===1)entries.push({name,owner,role,botId:bots[0].id,ownerId:owners[0].id});
  }
  return entries.filter((x,i,a)=>a.filter(y=>y.name===x.name||y.botId===x.botId).length===1);
}
const textKeys=['page','text','heading1','heading2','heading3','heading4','heading5','heading6','heading7','heading8','heading9','bullet','ordered','code','quote','todo'];
export function announcementText(blocks) {
  return blocks.map(b=>textKeys.map(k=>b[k]?.elements?.map(e=>e.text_run?.content??'').join('')??'').filter(Boolean).join('')).filter(Boolean).join('\n').slice(0,30000);
}
export function legacyAnnouncementText(content) {
  const d=JSON.parse(content);
  return (d.body?.blocks??[]).map(b=>b.paragraph?.elements?.map(e=>e.textRun?.text??'').join('')??'').join('\n').slice(0,30000);
}
