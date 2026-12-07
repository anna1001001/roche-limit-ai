// The official API accepts a subset of JSON Schema. Keep unsupported bounds as
// generation guidance, then enforce the original schema locally before saving.
const moved=new Set(['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf','minLength','maxLength','maxItems','uniqueItems']);
export function apiOutputSchema(schema){
 if(typeof schema==='boolean')return schema;
 const result=structuredClone(schema),notes=[];
 for(const key of Object.keys(result))if(moved.has(key)||(key==='minItems'&&result[key]>1)){notes.push(`${key}: ${JSON.stringify(result[key])}`);delete result[key];}
 if(notes.length)result.description=[result.description,'Local validation requires '+notes.join(', ')+'.'].filter(Boolean).join(' ');
 for(const key of ['properties','$defs','definitions'])if(result[key])for(const [name,value] of Object.entries(result[key]))result[key][name]=apiOutputSchema(value);
 for(const key of ['items','additionalProperties'])if(result[key]&&typeof result[key]==='object')result[key]=apiOutputSchema(result[key]);
 for(const key of ['anyOf','allOf','oneOf','prefixItems'])if(result[key])result[key]=result[key].map(apiOutputSchema);
 return result;
}

// Roche's structured responses use this small schema vocabulary. Fail closed
// on unsupported validation keywords rather than silently dropping a rule.
const supported=new Set(['type','properties','required','additionalProperties','items','enum','const','description','title','default','minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf','minLength','maxLength','minItems','maxItems','uniqueItems']);
export function validateOutputSchema(value,schema,path='$'){
 const fail=rule=>{throw Error(`结构化结果未通过本地校验（${path}: ${rule}）`);};
 if(schema===true)return;
 if(schema===false)fail('不允许该值');
 for(const key of Object.keys(schema))if(!supported.has(key))fail('不支持的校验规则 '+key);
 const type=schema.type;
 const types={object:()=>value!==null&&typeof value==='object'&&!Array.isArray(value),array:()=>Array.isArray(value),string:()=>typeof value==='string',number:()=>typeof value==='number'&&Number.isFinite(value),integer:()=>Number.isInteger(value),boolean:()=>typeof value==='boolean',null:()=>value===null};
 if(type&&(!types[type]||!types[type]()))fail('type');
 if(schema.enum&&!schema.enum.some(v=>JSON.stringify(v)===JSON.stringify(value)))fail('enum');
 if('const' in schema&&JSON.stringify(schema.const)!==JSON.stringify(value))fail('const');
 if(type==='object'){
  for(const key of schema.required||[])if(!Object.hasOwn(value,key))fail('缺少 '+key);
  for(const [key,item] of Object.entries(value)){
   if(Object.hasOwn(schema.properties||{},key))validateOutputSchema(item,schema.properties[key],path+'.'+key);
   else if(schema.additionalProperties===false)fail('额外字段');
   else if(schema.additionalProperties&&typeof schema.additionalProperties==='object')validateOutputSchema(item,schema.additionalProperties,path+'.additional');
  }
 }
 if(type==='array'){
  if(schema.minItems!==undefined&&value.length<schema.minItems)fail('minItems');
  if(schema.maxItems!==undefined&&value.length>schema.maxItems)fail('maxItems');
  if(schema.uniqueItems&&new Set(value.map(v=>JSON.stringify(v))).size!==value.length)fail('uniqueItems');
  if(schema.items)value.forEach((item,i)=>validateOutputSchema(item,schema.items,`${path}[${i}]`));
 }
 if(type==='string'){
  const length=Array.from(value).length;
  if(schema.minLength!==undefined&&length<schema.minLength)fail('minLength');
  if(schema.maxLength!==undefined&&length>schema.maxLength)fail('maxLength');
 }
 if(type==='number'||type==='integer'){
  if(schema.minimum!==undefined&&value<schema.minimum)fail('minimum');
  if(schema.maximum!==undefined&&value>schema.maximum)fail('maximum');
  if(schema.exclusiveMinimum!==undefined&&value<=schema.exclusiveMinimum)fail('exclusiveMinimum');
  if(schema.exclusiveMaximum!==undefined&&value>=schema.exclusiveMaximum)fail('exclusiveMaximum');
  if(schema.multipleOf!==undefined&&Math.abs(value/schema.multipleOf-Math.round(value/schema.multipleOf))>1e-9)fail('multipleOf');
 }
}
