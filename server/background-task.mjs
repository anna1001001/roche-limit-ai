// Timer callbacks have no HTTP request boundary to contain their failures.
// Skip overlapping polls and retry only on the next scheduled tick.
export function guardBackgroundTask(task,run,report=event=>console.error(JSON.stringify(event))){
 let running=false;
 return async()=>{
  if(running)return;
  running=true;
  try{return await run();}
  catch(error){
   const code=typeof error?.code==='string'&&/^[A-Z0-9_]{1,64}$/.test(error.code)?error.code:'BACKGROUND_TASK_ERROR';
   const event={at:new Date().toISOString(),task,code};
   if(Number.isInteger(error?.errcode))event.sqliteCode=error.errcode;
   // Diagnostics must not write to the possibly locked database or expose text.
   try{report(event);}catch{}
  }finally{running=false;}
 };
}
