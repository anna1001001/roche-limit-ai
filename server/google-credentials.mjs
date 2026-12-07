// These two environment fields contain APIPod credentials for the named
// Google routes. They are not credentials for a direct Google connection.
// Snapshot only the explicit model keys; never fall back to a shared/legacy key.
const fields={'google/gemini-4-argon':'GEMINI_ARGON_API_KEY','google/gemini-4-neon':'GEMINI_NEON_API_KEY'};
export function createGoogleCredentials({env=process.env}={}){
 const keys=new Map();
 for(const [model,field]of Object.entries(fields)){
  const key=typeof env[field]==='string'?env[field].trim():'';
  if(key.length>=12&&key.length<=512&&!/[\x00-\x20\x7f]/.test(key))keys.set(model,key);
 }
 return Object.freeze({has:model=>keys.has(model),get:model=>keys.get(model)||'',values:()=>[...keys.values()]});
}
