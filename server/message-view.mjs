import {cleanReply} from './reply-clean.mjs';
import {createHash} from 'node:crypto';
import {videoVisualTokens} from './video-attachments.mjs';

// Browser views deliberately exclude model snapshots and attachment payloads.
const messageFields = ['seq','id','conversation_id','revision','user_text','assistant_text',
  'status','error','model','created_at','replied_at','stop_reason','proactive','continuation',
  'user_deleted','assistant_deleted','regenerating'];

function objectJSON(raw) {
  try { const value=JSON.parse(raw || 'null');return value && typeof value==='object' ? value : null; }
  catch { return null; }
}

function validTurn(turn) {
  return Boolean(turn && typeof turn.id==='string' && turn.id &&
    typeof turn.conversation_id==='string' && turn.conversation_id &&
    Number.isSafeInteger(turn.revision) && turn.revision>0);
}

function resourceURL(turn, suffix,role='user') {
  if(!validTurn(turn))return null;
  const query=new URLSearchParams({revision:String(turn.revision),conversation:turn.conversation_id});
  if(role==='assistant')query.set('role',role);
  return `/api/messages/${encodeURIComponent(turn.id)}/${suffix}?${query}`;
}

function base64Bytes(data) {
  return data.length/4*3-(data.endsWith('==')?2:data.endsWith('=')?1:0);
}

function imagePayload(value) {
  if(typeof value!=='string')return null;
  const match=/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  return match && match[2].length%4===0 ? {contentType:match[1],data:match[2],bytes:base64Bytes(match[2])} : null;
}

function attachmentItems(turn,role='user') {
  if(!validTurn(turn) || !['user','assistant'].includes(role) || turn[role+'_deleted'])return [];
  const attachment=objectJSON(role==='assistant'?turn.assistant_attachment_json:turn.attachment_json);
  if(!attachment)return [];
  const items=attachment.kind==='bundle' ? attachment.items : [attachment];
  if(!Array.isArray(items) || items.length>20)return [];
  return items.map((item,index)=>({item,key:String(index)})).filter(({item})=>item && typeof item==='object');
}

function labelFields(item) {
  return Object.fromEntries(['name','title'].filter(key=>typeof item[key]==='string').map(key=>[key,item[key]]));
}

function describeAttachment(turn,item,key,role='user') {
  const url=resourceURL(turn,`attachments/${key}`,role),labels={...labelFields(item),key,role,...(role==='assistant'?{segment:Number.isInteger(item.segment)&&item.segment>=0?item.segment:0}:{})};
  if(item.kind==='image') {
    const payload=imagePayload(item.image);
    return payload ? {kind:'image',...labels,image:url,url,bytes:payload.bytes} : null;
  }
  if(item.kind==='pdf') {
    if(typeof item.data!=='string' || !/^JVBERi0[A-Za-z0-9+/]*={0,2}$/.test(item.data) || item.data.length%4)return null;
    return {kind:'pdf',...labels,url,bytes:base64Bytes(item.data)};
  }
  if(item.kind==='video') {
    if(!['video/mp4','video/quicktime','video/webm'].includes(item.mime)||typeof item.data!=='string'||!item.data||item.data.length%4||!Number.isFinite(item.duration)||!Array.isArray(item.frames))return null;
    return {kind:'video',...labels,url,...(item.transcript?.status==='complete'?{transcriptUrl:url+'&transcript=1'}:{}),mime:item.mime,duration:item.duration,frameCount:item.frames.reduce((n,f)=>n+(f.times?.length||1),0),sheetCount:item.frames.length,visualTokens:videoVisualTokens(item),samplingVersion:item.samplingVersion,transcriptStatus:item.transcript?.status,bytes:base64Bytes(item.data),payloadBytes:Buffer.byteLength(JSON.stringify(item))};
  }
  if(item.kind==='text') {
    if(typeof item.text!=='string')return null;
    return {kind:'text',...labels,url,bytes:Buffer.byteLength(item.text,'utf8'),characters:item.text.length};
  }
  if(item.kind==='location') {
    const meta={kind:'location',...labels,address:typeof item.address==='string'?item.address:''};
    for(const key of ['latitude','longitude'])if(Number.isFinite(item[key]))meta[key]=item[key];
    return meta;
  }
  return null;
}

function hasDetail(raw) { return Boolean(objectJSON(raw)); }

export function toMessageView(turn) {
  if(!turn)return turn;
  const view=Object.fromEntries(messageFields.filter(key=>Object.hasOwn(turn,key)).map(key=>[key,turn[key]]));
  view.assistant_text=turn.assistant_deleted ? '' : cleanReply(turn.assistant_text);
  if(turn.user_deleted)view.user_text='';
  view.naturalChat=objectJSON(turn.persona_json)?.naturalChat===true;
  view.attached_image='';view.attachment_json='';view.assistant_attachment_json='';
  if(validTurn(turn) && !turn.user_deleted) {
    if(imagePayload(turn.attached_image))view.attached_image=resourceURL(turn,'attachments/legacy');
    const source=objectJSON(turn.attachment_json);
    const items=attachmentItems(turn).map(({item,key})=>describeAttachment(turn,item,key)).filter(Boolean);
    if(items.length)view.attachment_json=JSON.stringify(source.kind==='bundle'?{kind:'bundle',items}:items[0]);
  }
  if(validTurn(turn)&&!turn.assistant_deleted){
    const source=objectJSON(turn.assistant_attachment_json);
    const items=attachmentItems(turn,'assistant').map(({item,key})=>describeAttachment(turn,item,key,'assistant')).filter(Boolean);
    if(items.length)view.assistant_attachment_json=JSON.stringify(source.kind==='bundle'?{kind:'bundle',items}:items[0]);
  }
  view.hasThinking=!turn.assistant_deleted && hasDetail(turn.thinking_json);
  view.hasMonologue=!turn.assistant_deleted && hasDetail(turn.monologue_json);
  view.detailUrl=view.hasThinking || view.hasMonologue ? resourceURL(turn,'details') : null;
  view.detailVersion=view.detailUrl ? createHash('sha256').update(turn.thinking_json||'').update('\0').update(turn.monologue_json||'').digest('hex') : null;
  return view;
}

// These resources stay on the server. Routes must also verify that the requested
// conversation is current and not deleted, then serve with private revalidation.
export function attachmentResource(turn,key,revision,role='user',transcript=false) {
  if(!validTurn(turn) || !['user','assistant'].includes(role) || turn[role+'_deleted'] || turn.revision!==revision ||
    typeof key!=='string' || !/^(?:legacy|0|[1-9]\d?)$/.test(key))return null;
  let item;
  if(key==='legacy'&&role==='user')item={kind:'image',image:turn.attached_image};
  else item=attachmentItems(turn,role).find(entry=>entry.key===key)?.item;
  if(!item)return null;
  if(transcript){if(item.kind!=='video'||item.transcript?.status!=='complete')return null;const body=Buffer.from(item.transcript.text,'utf8');return {key,role,kind:'text',contentType:'text/plain; charset=utf-8',bytes:body.length,body};}
  const description=describeAttachment(turn,item,key,role);
  if(!description || item.kind==='location')return null;
  let body,contentType;
  if(item.kind==='image') {
    const payload=imagePayload(item.image);body=Buffer.from(payload.data,'base64');contentType=payload.contentType;
  } else if(item.kind==='pdf') {
    body=Buffer.from(item.data,'base64');contentType='application/pdf';
  } else if(item.kind==='video') {
    body=Buffer.from(item.data,'base64');contentType=item.mime;
  } else if(item.kind==='text') {
    body=Buffer.from(item.text,'utf8');contentType='text/plain; charset=utf-8';
  }
  return {key,role,kind:item.kind,url:description.url,contentType,...labelFields(item),bytes:body.length,body};
}

export function attachmentResources(turn,role='user') {
  if(!validTurn(turn) || !['user','assistant'].includes(role) || turn[role+'_deleted'])return [];
  return [...(role==='user'?['legacy']:[]),...attachmentItems(turn,role).map(entry=>entry.key)]
    .map(key=>attachmentResource(turn,key,turn.revision,role)).filter(Boolean);
}

export function detailView(turn,revision=turn?.revision) {
  if(!validTurn(turn) || turn.assistant_deleted || turn.revision!==revision)return null;
  return {id:turn.id,conversation_id:turn.conversation_id,revision:turn.revision,
    thinking_json:typeof turn.thinking_json==='string'?turn.thinking_json:'',
    monologue_json:typeof turn.monologue_json==='string'?turn.monologue_json:''};
}
