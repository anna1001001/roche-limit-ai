import './i18n-media.js';
import {uploadLimits} from './upload-limits.js';
export async function prepareImage(file,{maxEdge=1280,maxLength=uploadLimits.chatImageChars,quality=0.8}={}){
 if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>uploadLimits.imageFileBytes)throw new Error('请选择 80 MB 内的 JPG、PNG 或 WebP 图片。');
 const source=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('无法读取图片文件，请重新选择。'));reader.readAsDataURL(file);});
 const img=new Image();img.src=source;try{await img.decode();}catch{throw new Error('无法解码这张图片，请尝试 JPG、PNG 或手机截图。');}
 const scale=Math.min(1,maxEdge/Math.max(img.naturalWidth,img.naturalHeight)),canvas=document.createElement('canvas');canvas.width=Math.round(img.naturalWidth*scale);canvas.height=Math.round(img.naturalHeight*scale);const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);const result=canvas.toDataURL('image/jpeg',quality);if(result.length>maxLength)throw new Error('图片仍太大，请选择较小的图片。');return result;
}
