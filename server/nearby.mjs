import {ChatError} from './anthropic.mjs';
export function createNearby(request=fetch,now=Date.now){
 let cache,pending,retryAt=0;
 return async({latitude,longitude})=>{
  if(!Number.isFinite(latitude)||Math.abs(latitude)>90||!Number.isFinite(longitude)||Math.abs(longitude)>180)throw new ChatError('位置无效，请重新定位。');
  const lat=Number(latitude.toFixed(4)),lon=Number(longitude.toFixed(4)),key=`${lat},${lon}`;
  if(cache?.key===key&&now()-cache.at<600000)return cache.data;
  if(pending||now()<retryAt)throw new ChatError('地图服务正忙，请稍后再查找。');
  pending=true;retryAt=now()+30000;
  try{
   const query=`[out:json][timeout:20];nwr(around:600,${lat},${lon})[name][amenity];out center tags;`;
   const response=await request('https://overpass.private.coffee/api/interpreter',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded','user-agent':'RocheLimit-PrivateCompanion/1.0'},body:new URLSearchParams({data:query}),signal:AbortSignal.timeout(30000),redirect:'error'});
   if(!response.ok)throw Error();const raw=await response.json();if(!Array.isArray(raw.elements)||raw.remark)throw Error();
   const rad=x=>x*Math.PI/180;const seen=new Set();
   const places=raw.elements.map(e=>{const t=e.tags||{},p=e.center||e,latitude=p.lat,longitude=p.lon;if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180||typeof t.name!=='string')return null;
    const a=Math.sin(rad(latitude-lat)/2)**2+Math.cos(rad(lat))*Math.cos(rad(latitude))*Math.sin(rad(longitude-lon)/2)**2;
    const distance=Math.round(6371000*2*Math.asin(Math.sqrt(Math.min(1,a))));
    return{name:String(t['name:zh']||t.name).slice(0,100),address:[t['addr:housenumber'],t['addr:street'],t['addr:suburb']].filter(Boolean).join(' ').slice(0,300),latitude,longitude,distance};
   }).filter(p=>p&&p.distance<=1200).sort((a,b)=>a.distance-b.distance).filter(p=>{const k=p.name+'|'+p.latitude.toFixed(3)+'|'+p.longitude.toFixed(3);if(seen.has(k))return false;seen.add(k);return true;}).slice(0,40);
   const data={places,source:'OpenStreetMap'};cache={key,at:now(),data};return data;
  }catch{throw new ChatError('附近地点暂时查询失败。可以稍后重试，或给当前位置填写地点名称。');}finally{pending=false;}
 };
}

