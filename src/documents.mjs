// Only newly authored, bounded plain-text collaboration documents, never an
// arbitrary existing document ID, local path, folder or sharing target.
const secret=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b)/;
export function validateDocuments(input=[]){
  if(!Array.isArray(input)||input.length>1)throw Error('Invalid document list');
  return input.map(d=>{
    if(!d||typeof d.title!=='string'||typeof d.content!=='string'||!d.title.trim()||d.title.length>150||/[\r\n\u0000-\u001f]/.test(d.title)||!d.content.trim()||Buffer.byteLength(d.content)>64*1024||secret.test(d.title+'\n'+d.content))throw Error('Invalid document');
    const content=d.content.replace(/\r\n/g,'\n');
    if(content.split('\n').length>200||content.split('\n').some(x=>x.length>3000))throw Error('Document block limit exceeded');
    return {title:d.title.trim(),content};
  });
}
export function documentBlocks(content){
  return content.split('\n').map(line=>{
    const heading=line.match(/^(#{1,6})\s+(.+)$/),bullet=line.match(/^[-*]\s+(.+)$/),ordered=line.match(/^\d+\.\s+(.+)$/);
    const [key,type,value]=heading?['heading'+heading[1].length,2+heading[1].length,heading[2]]:bullet?['bullet',12,bullet[1]]:ordered?['ordered',13,ordered[1]]:['text',2,line];
    return {block_type:type,[key]:{elements:[{text_run:{content:value||' '}}]}};
  });
}
