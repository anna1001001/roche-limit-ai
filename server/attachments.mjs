import {uploadLimits} from '../public/upload-limits.js';
import {ChatError} from './anthropic.mjs';
import {videoPolicy,videoSampleTimes} from '../public/video-policy.js';
import {validateTranscript,videoVisualTokens,videoBlocks} from './video-attachments.mjs';
function jpegDimensions(image){
 const b=Buffer.from(image.split(',')[1],'base64');let p=2;
 while(p+4<=b.length){if(b[p++]!==255)return null;let marker=b[p++];while(marker===255&&p<b.length)marker=b[p++];if(marker===0xd9||marker===0xda)return null;const size=b.readUInt16BE(p);if(size<2||p+size>b.length)return null;if([0xc0,0xc1,0xc2].includes(marker)&&size>=7)return {height:b.readUInt16BE(p+3),width:b.readUInt16BE(p+5)};p+=size;}return null;
}
function checkVideoBudget(items){const videos=items.filter(x=>x.kind==='video');if(videos.reduce((n,a)=>n+videoVisualTokens(a),0)>videoPolicy.maxRequestTokens||videos.reduce((n,a)=>n+a.frames.length,items.filter(x=>x.kind==='image').length)>videoPolicy.maxRequestImages)throw new ChatError('这批视频的画面预算过大，请分条发送；没有跳过采样或调用模型。');}
export function validateAttachment(input){
 if(input===undefined||input===null)return null;
 const fail=message=>{throw new ChatError(message);};
 if(typeof input!=='object'||Array.isArray(input))fail('附件格式无效。');
 const value=(s,max)=>typeof s==='string'&&s.trim()&&s.length<=max;
 if(input.kind==='bundle'){
  if(!Array.isArray(input.items)||!input.items.length||input.items.length>20)fail('每条消息最多 10 张图片和 10 个文件。');
  if(input.items.some(a=>!a||!['image','pdf','text','video'].includes(a.kind)))fail('附件组合无效。');
  if(input.items.filter(a=>a.kind==='image').length>10||input.items.filter(a=>a.kind!=='image').length>10)fail('图片和文件分别最多 10 个。');
  const items=input.items.map(validateAttachment);
  checkVideoBudget(items);
  if(Buffer.byteLength(JSON.stringify(items))>uploadLimits.bundleBytes)fail('这批附件的传输体积超过 60 MB，请分批发送；未截断任何文件。');
  return {kind:'bundle',items};
 }
 if(input.kind==='image'){
  const image=input.image;
  if(typeof image!=='string'||image.length>uploadLimits.chatImageChars||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(image)||!Buffer.from(image.split(',')[1],'base64').subarray(0,3).equals(Buffer.from([255,216,255])))fail('请选择有效的聊天图片。');
  return {kind:'image',image};
 }
 if(input.kind==='location'){
  if(!value(input.name,100)||typeof input.address!=='string'||input.address.length>300)fail('请填写地点名称，地址最多 300 字。');
  const result={kind:'location',name:input.name.trim(),address:input.address.trim()};
  if(input.latitude!==undefined||input.longitude!==undefined){if(!Number.isFinite(input.latitude)||Math.abs(input.latitude)>90||!Number.isFinite(input.longitude)||Math.abs(input.longitude)>180)fail('经纬度无效。');Object.assign(result,{latitude:input.latitude,longitude:input.longitude});}
  return result;
 }
 if(!value(input.name,150))fail('文件名无效。');
 if(input.kind==='video'){
  const mimeByExtension={mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm'},ext=input.name.split('.').at(-1).toLowerCase();
  if(!mimeByExtension[ext]||input.mime!==mimeByExtension[ext]||typeof input.data!=='string'||input.data.length>uploadLimits.binaryBase64Chars||input.data.length%4||!input.data||!/^[A-Za-z0-9+/]+={0,2}$/.test(input.data))fail('请选择有效的 40 MB 以内的 MP4、MOV 或 WebM 视频。');
  const bytes=Buffer.from(input.data,'base64');
  if(bytes.length>uploadLimits.videoFileBytes)fail('视频请控制在 40 MB 以内。');
  if(bytes.length<12||bytes.length>uploadLimits.videoFileBytes||(ext==='webm'?!bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])):!['ftyp','moov','mdat','wide'].includes(bytes.toString('ascii',4,8))))fail('视频文件内容与格式不符。');
  const modern=input.samplingVersion===2;if(input.samplingVersion!==undefined&&!modern)fail('视频采样版本无效。');
  if(!Number.isFinite(input.duration)||input.duration<=0||input.duration>300||!Array.isArray(input.frames)||input.frames.length<1||input.frames.length>(modern?videoPolicy.maxSheets:8))fail('视频需在 5 分钟以内；旧版需1–8张，新版最多91张四宫格。');
  let previous=-1,totalChars=0;const allTimes=[];
  const frames=input.frames.map(frame=>{
   if(!frame||!Number.isFinite(frame.time)||frame.time<0||frame.time>input.duration||frame.time<=previous||typeof frame.image!=='string'||frame.image.length>80000)fail('视频采样画面或时间点无效。');
   const image=validateAttachment({kind:'image',image:frame.image}).image;totalChars+=image.length;
   if(modern){
    const dimensions=jpegDimensions(image);
    if(!dimensions||dimensions.width!==frame.width||dimensions.height!==frame.height||frame.width>768||frame.height>816||!Array.isArray(frame.times)||!frame.times.length||frame.times.length>4||frame.times[0]!==frame.time)fail('视频四宫格尺寸或时间标签无效。');
    for(const t of frame.times){if(!Number.isFinite(t)||t<0||t>input.duration||t<=previous)fail('视频画面时间点无效。');previous=t;allTimes.push(t);}
    return {time:frame.time,times:[...frame.times],width:frame.width,height:frame.height,image};
   }
   previous=frame.time;return {time:frame.time,image};
  });
  if(modern&&(totalChars>videoPolicy.maxPayloadChars||allTimes.length>361||videoSampleTimes(input.duration).some(t=>!allTimes.some(x=>Math.abs(x-t)<.002))))fail('视频采样超出预算或缺少每秒基准画面，请重新添加。');
  const result={kind:'video',name:input.name,mime:input.mime,data:input.data,duration:input.duration,frames,...(modern?{samplingVersion:2}:{})},transcript=validateTranscript(input.transcript,input.duration);
  if(transcript!==undefined)result.transcript=transcript;checkVideoBudget([result]);return result;
 }
 if(input.kind==='text'){
  if(!/\.(txt|md|csv|json|log)$/i.test(input.name)||!value(input.text,uploadLimits.textFileChars)||input.text.includes('\u0000'))fail('文字文件需为 UTF-8，最多 60000 字，支持 TXT、MD、CSV、JSON 和 LOG。');
  return {kind:'text',name:input.name,text:input.text};
 }
 if(input.kind==='pdf'){
  if(typeof input.data!=='string'||input.data.length>uploadLimits.binaryBase64Chars||!/^JVBERi0[A-Za-z0-9+/]*={0,2}$/.test(input.data)||Buffer.from(input.data,'base64').length>uploadLimits.binaryFileBytes)fail('请选择 40 MB 以内的 PDF。');
  return {kind:'pdf',name:input.name,data:input.data};
 }
 fail('暂不支持这个附件格式。');
}
export function attachmentSize(raw){if(!raw)return 0;const a=JSON.parse(raw);return a.kind==='bundle'?a.items.reduce((n,item)=>n+attachmentSize(JSON.stringify(item)),0):a.kind==='video'?a.frames.reduce((n,f)=>n+f.image.length+100,1000)+JSON.stringify(a.transcript||'').length:a.image?.length||a.data?.length||a.text?.length||500;}
export function attachmentBlocks(raw,options){
 if(!raw)return[];const a=JSON.parse(raw);
 if(a.kind==='bundle')return a.items.flatMap(item=>attachmentBlocks(JSON.stringify(item),options));
 if(a.kind==='image')return[{type:'image',source:{type:'base64',media_type:'image/jpeg',data:a.image.split(',')[1]}}];
 if(a.kind==='pdf')return[{type:'document',title:a.name,source:{type:'base64',media_type:'application/pdf',data:a.data}}];
 if(a.kind==='text')return[{type:'document',title:a.name,source:{type:'text',media_type:'text/plain',data:a.text}}];
 if(a.kind==='video')return videoBlocks(a,options);
 return[{type:'text',text:'用户主动分享的地点（不是实时追踪）：'+JSON.stringify(a)}];
}

// Keys address server-owned payloads only. An edit never fetches client URLs.
export function messageAttachmentItems(turn,role='user'){
 if(!turn||!['user','assistant'].includes(role)||turn[role+'_deleted'])return[];
 const legacy=role==='user'&&turn.attached_image?[{key:'legacy',item:{kind:'image',image:turn.attached_image},segment:0}]:[];
 const raw=role==='assistant'?turn.assistant_attachment_json:turn.attachment_json;
 let a;try{a=raw?JSON.parse(raw):null;}catch{return legacy;}
 const items=a?.kind==='bundle'?a.items:a?[a]:[];if(!Array.isArray(items)||items.length>20)return legacy;
 return [...legacy,
  ...items.map((item,i)=>({key:String(i),item,segment:Number.isInteger(item?.segment)&&item.segment>=0?item.segment:0})).filter(e=>e.item&&typeof e.item==='object')];
}
function checkedItems(items){
 checkVideoBudget(items);
 if(items.length>20||items.filter(a=>a.kind==='image').length>10||items.filter(a=>a.kind!=='image').length>10)throw new ChatError('图片和文件分别最多 10 个。');
 if(Buffer.byteLength(JSON.stringify(items))>uploadLimits.bundleBytes)throw new ChatError('这批附件的传输体积超过 60 MB，请分批发送；未截断任何文件。');
 return items.length?JSON.stringify({kind:'bundle',items}):'';
}
export function editMessageAttachments(turn,role,input,segment){
 if(input===undefined)return null;
 if(!Array.isArray(input)||input.length>20)throw new ChatError('附件列表无效；图片和文件分别最多 10 个。');
 const owned=messageAttachmentItems(turn,role),seen=new Set(),newPhotos=[];
 const replacements=input.map(a=>{
  if(!a||typeof a!=='object'||Array.isArray(a))throw new ChatError('附件格式无效。');
  let item;
  if(a.kind==='existing'){
   if(Object.keys(a).some(k=>!['kind','key'].includes(k))||typeof a.key!=='string'||! /^(?:legacy|0|[1-9]\d?)$/.test(a.key)||seen.has(a.key))throw new ChatError('保留附件引用无效，请刷新后重试。');
   const found=owned.find(e=>e.key===a.key&&(segment===undefined||e.segment===segment));
   if(!found)throw new ChatError('保留附件已不存在或不属于这条消息分条，请刷新后重试。');
   seen.add(a.key);item={...found.item};
   // Old malformed data is removable, but never reusable as a resource URL.
   const validated=validateAttachment(item);item={...validated,...Object.fromEntries(['name','title'].filter(k=>typeof item[k]==='string').map(k=>[k,item[k]]))};
  }else{
   if(!['image','pdf','text','video'].includes(a.kind)||Object.keys(a).some(k=>!['kind','image','name','text','data',...(a.kind==='video'?['mime','duration','frames','samplingVersion','transcript']:[])].includes(k)))throw new ChatError('新附件格式无效。');
   item=validateAttachment(a);if(item.kind==='image')newPhotos.push(item.image);
  }
  // Whole-reply edits attach materials to its first segment. Segment edits
  // cannot move payloads from another bubble or leave orphan segment indexes.
  if(role==='assistant')item.segment=segment??0;else delete item.segment;
  return item;
 });
 const kept=segment===undefined?[]:owned.filter(e=>e.segment!==segment).map(e=>({...e.item,segment:e.segment}));
 return {raw:checkedItems([...kept,...replacements]),newPhotos:[...new Set(newPhotos)]};
}
export function deleteSegmentAttachments(turn,segment){
 return checkedItems(messageAttachmentItems(turn,'assistant').filter(e=>e.segment!==segment).map(e=>({...e.item,segment:e.segment>segment?e.segment-1:e.segment})));
}
export function normalizeAssistantAttachments(raw,partCount){
 if(!raw)return'';
 let a;try{a=JSON.parse(raw);}catch{return'';}const items=a?.kind==='bundle'?a.items:a?[a]:[];if(!Array.isArray(items))return'';
 return checkedItems(items.filter(item=>item&&typeof item==='object').map(item=>({...item,segment:Number.isInteger(item.segment)&&item.segment>=0&&item.segment<partCount?item.segment:0})));
}
