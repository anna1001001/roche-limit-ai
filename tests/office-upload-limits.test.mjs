import test from 'node:test';
import assert from 'node:assert/strict';
import {readOffice} from '../server/office.mjs';
import {openStore} from '../server/store.mjs';
import {uploadLimits} from '../public/upload-limits.js';

// Standards-compliant stored ZIPs exercise the production Node -> Python path.
// Padding is an ordinary, ignored ZIP member; no external package is required.
const MiB=1024*1024;
const crcTable=Array.from({length:256},(_,n)=>{
 for(let bit=0;bit<8;bit++)n=(n>>>1)^((n&1)?0xedb88320:0);
 return n>>>0;
});
function crc32(data){let crc=0xffffffff;for(const byte of data)crc=(crc>>>8)^crcTable[(crc^byte)&255];return (crc^0xffffffff)>>>0;}
function zip(entries){
 let offset=0;const local=[],central=[];
 for(const [name,value,declaredSize] of entries){
  const path=Buffer.from(name),data=Buffer.isBuffer(value)?value:Buffer.from(value),crc=crc32(data),size=declaredSize??data.length;
  const header=Buffer.alloc(30);header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt32LE(crc,14);header.writeUInt32LE(data.length,18);header.writeUInt32LE(size,22);header.writeUInt16LE(path.length,26);local.push(header,path,data);
  const directory=Buffer.alloc(46);directory.writeUInt32LE(0x02014b50);directory.writeUInt16LE(20,4);directory.writeUInt16LE(20,6);directory.writeUInt32LE(crc,16);directory.writeUInt32LE(data.length,20);directory.writeUInt32LE(size,24);directory.writeUInt16LE(path.length,28);directory.writeUInt32LE(offset,42);central.push(directory,path);offset+=header.length+path.length+data.length;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,directory,end]);
}
const documentXml=text=>`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
const doc=(text,extra=[])=>zip([['word/document.xml',documentXml(text)],...extra]).toString('base64');

test('Office accepts a real file above the former upload and expanded-size caps, preserving text beyond 30K',async()=>{
 const text='完整正文'.repeat(11000)+'末尾必须保留',bytes=zip([['word/document.xml',documentXml(text)],['word/media/unused-padding.bin',Buffer.alloc(26*MiB)]]);
 assert.ok(bytes.length>25*MiB&&bytes.length<uploadLimits.binaryFileBytes);
 const result=await readOffice({name:'expanded.docx',data:bytes.toString('base64')});
 assert.equal(result.kind,'text');assert.ok(result.text.endsWith(text));assert.ok(result.text.length>30000&&result.text.length<=uploadLimits.textFileChars);assert.ok(result.warnings.length);
});

test('Office extracted text accepts the 60K boundary and rejects an extra character without truncation',async()=>{
 const probe='边界',headerLength=(await readOffice({name:'probe.docx',data:doc(probe)})).text.length-probe.length;
 const text='界'.repeat(uploadLimits.textFileChars-headerLength);
 const result=await readOffice({name:'exact.docx',data:doc(text)});
 assert.equal(result.text.length,uploadLimits.textFileChars);assert.ok(result.text.endsWith(text));
 await assert.rejects(readOffice({name:'over.docx',data:doc(text+'界')}),/60000/);
});

test('Office rejects decoded bytes above 40 MiB even when base64 length is still at the allowed boundary',async()=>{
 // 40 MiB and 40 MiB + 1 share the same encoded length, so the Python byte
 // guard must remain effective after Node has accepted this encoded size.
 const data='A'.repeat(uploadLimits.binaryBase64Chars-1)+'=';
 assert.equal(data.length,uploadLimits.binaryBase64Chars);
 await assert.rejects(readOffice({name:'oversize.docx',data}),/40 MB/);
 assert.throws(()=>readOffice({name:'too-long.docx',data:data+'AAAA'}),/40 MB/);
});

test('Office preserves ZIP entry-count, expansion and hostile XML guards',async()=>{
 const tooMany=Array.from({length:3000},(_,i)=>['unused/'+i,'']);
 await assert.rejects(readOffice({name:'entries.docx',data:doc('合法正文',tooMany)}),/解压后文件过大/);
 // A hostile ZIP may declare a huge expanded member without supplying its
 // bytes. Reject that directory claim before attempting extraction.
 await assert.rejects(readOffice({name:'expansion.docx',data:doc('合法正文',[['oversize.bin','x',50*MiB+1]])}),/解压后文件过大/);
 for(const xml of ['<!DOCTYPE x><x/>','<!DOCTYPE x [<!ENTITY evil "text">]><x>&evil;</x>']){
  await assert.rejects(readOffice({name:'hostile.docx',data:zip([['word/document.xml',xml]]).toString('base64')}),/XML/);
 }
});

test('Office memory-import extraction and preview accept more than 2M while remaining preview-only and story-isolated',async t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 const other=store.newConversation('隔离故事').id,text='记'.repeat(2000001)+'材料末尾';
 const result=await readOffice({name:'memory.docx',data:doc(text),memoryImport:true});
 assert.ok(result.text.endsWith(text));assert.ok(result.text.length>2000000&&result.text.length<=uploadLimits.memoryImportChars);
 const preview=store.memory.preview('main','扩容材料',result.text);
 assert.equal(preview.status,'preview');assert.equal(preview.characters,result.text.length);
 const exported=store.memory.export();
 assert.equal(exported.imports.length,1);assert.equal(exported.imports[0].conversation,'main');assert.equal(exported.imports[0].body,result.text);
 assert.equal(exported.sources.length,0);assert.equal(exported.cards.length,0);assert.equal(exported.evidence.length,0);assert.equal(exported.currentStates.length,0);
 assert.equal(store.memory.status('main').pending,0);assert.equal(store.memory.status(other).imports.length,0);
});

test('memory-import preview accepts 4M exactly and rejects 4M plus one without saving a partial import',t=>{
 const store=openStore(':memory:');t.after(()=>store.close());
 const text='界'.repeat(uploadLimits.memoryImportChars),preview=store.memory.preview('main','上限材料',text);
 assert.equal(preview.characters,uploadLimits.memoryImportChars);
 assert.throws(()=>store.memory.preview('main','超限材料',text+'界'),/长度限制/);
 assert.equal(store.memory.export().imports.length,1);assert.equal(store.memory.status('main').pending,0);
});
