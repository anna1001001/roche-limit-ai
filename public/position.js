import './i18n-media.js';
export function locateOnce({geo=globalThis.navigator?.geolocation,secure=globalThis.isSecureContext,signal,deadline=18000}={}){
 return new Promise((resolve,reject)=>{
  let done=false,timer;const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);error?reject(error):resolve(value);};
  const cancel=()=>finish(new Error('定位已取消。'));
  if(!secure)return finish(new Error('当前是 HTTP 连接。请从 HTTPS 手机地址打开 App 后再定位。'));
  if(!geo)return finish(new Error('当前浏览器不支持定位。请使用 Safari 打开 App。'));
  if(signal?.aborted)return cancel();signal?.addEventListener('abort',cancel,{once:true});
  timer=setTimeout(()=>finish(new Error('没有收到定位结果。请检查 iPhone 定位服务和 Safari 的位置权限，再重试。')),deadline);
  try{geo.getCurrentPosition(pos=>{
   const {latitude,longitude,accuracy}=pos.coords;
   if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||!Number.isFinite(accuracy)||Math.abs(latitude)>90||Math.abs(longitude)>180)return finish(new Error('设备没有返回有效位置，请重试。'));
   finish(null,{latitude,longitude,accuracy});
  },error=>finish(new Error(error.code===1?'位置权限未允许。请检查 iPhone 设置 → 隐私与安全性 → 定位服务，以及 Safari 网站的位置权限。':error.code===3?'定位超时。请检查位置服务，或换到信号较好的地方重试。':'暂时无法获取位置。请检查设备的位置服务。')),{enableHighAccuracy:true,timeout:12000,maximumAge:30000});}catch{finish(new Error('浏览器无法启动定位，请检查位置权限后重试。'));}
 });
}
