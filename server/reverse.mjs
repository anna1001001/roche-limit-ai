import {ChatError} from './anthropic.mjs';
export function createReverse(request=fetch,now=Date.now){
 const cache=new Map();let busy=false,next=0;
 return async({latitude,longitude})=>{
  if(!Number.isFinite(latitude)||Math.abs(latitude)>85||!Number.isFinite(longitude)||Math.abs(longitude)>180)throw new ChatError('所选位置无效。');
  const key=latitude.toFixed(5)+','+longitude.toFixed(5);const cached=cache.get(key);if(cached&&now()-cached.at<86400000)return cached.value;
  if(busy||now()<next)return {unavailable:true};busy=true;next=now()+1100;
  try{const url=new URL(process.env.ROCHE_REVERSE_URL||'https://nominatim.openstreetmap.org/reverse');url.search=new URLSearchParams({format:'jsonv2',lat:latitude.toFixed(5),lon:longitude.toFixed(5),zoom:'18','accept-language':'zh-CN,en'});
   const r=await request(url,{headers:{'user-agent':'RocheLimit-PrivateCompanion/1.0'},signal:AbortSignal.timeout(10000),redirect:'error'});if(!r.ok)throw Error();const d=await r.json();if(d.error)throw Error();const a=d.address||{};
   const value={name:String(d.name||a.amenity||a.shop||a.road||a.suburb||a.city||'地图上选择的位置').slice(0,100),address:String(d.display_name||'').slice(0,300)};
   if(cache.size>=100)cache.delete(cache.keys().next().value);cache.set(key,{at:now(),value});return value;
  }catch{next=now()+10000;return{unavailable:true};}finally{busy=false;}
 };
}
