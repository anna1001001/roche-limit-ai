export function createWeather(request=fetch,now=Date.now){
 let cache,pending,retryAt=0;
 return async()=>{
  if(cache&&now()-cache.fetchedAt<1800000)return{...cache,stale:false};
  if(now()<retryAt)return cache?{...cache,stale:true}:{unavailable:true};
  if(pending)return pending;
  pending=(async()=>{try{
   const r=await request('https://api.open-meteo.com/v1/forecast?latitude=-37.8136&longitude=144.9631&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=Australia%2FMelbourne&forecast_days=1',{signal:AbortSignal.timeout(10000),redirect:'error'});
   if(!r.ok)throw Error();const d=await r.json();if(!Number.isFinite(d.current?.temperature_2m)||!Number.isFinite(d.current?.weather_code)||!Number.isFinite(d.daily?.temperature_2m_max?.[0])||!Number.isFinite(d.daily?.temperature_2m_min?.[0]))throw Error();
   cache={temperature:d.current.temperature_2m,code:d.current.weather_code,high:d.daily.temperature_2m_max[0],low:d.daily.temperature_2m_min[0],date:d.daily.time[0],fetchedAt:now(),source:'Open-Meteo'};return{...cache,stale:false};
  }catch{retryAt=now()+300000;return cache?{...cache,stale:true}:{unavailable:true};}finally{pending=null;}})();return pending;
 };
}
