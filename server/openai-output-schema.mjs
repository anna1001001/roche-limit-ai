import {validateOutputSchema} from './structured-output.mjs';

function allowsNull(schema){
 try{validateOutputSchema(null,schema);return true;}catch{return false;}
}

// OpenAI strict output requires every property to be required. Represent our
// optional fields as nullable on the wire; keep the original local schema.
export function openaiOutputSchema(schema){
 if(typeof schema==='boolean')return schema;
 const result=structuredClone(schema);
 if(result.type==='object'){
  const required=new Set(schema.required||[]),properties=schema.properties||{};
  if([...required].some(key=>!Object.hasOwn(properties,key)))throw Error('OpenAI 结构化格式中的必填字段没有定义。');
  result.properties=Object.fromEntries(Object.entries(properties).map(([key,rule])=>{
   const converted=openaiOutputSchema(rule);
   return [key,required.has(key)||allowsNull(rule)?converted:{anyOf:[converted,{type:'null'}]}];
  }));
  result.required=Object.keys(properties);result.additionalProperties=false;
 }
 if(result.items)result.items=openaiOutputSchema(schema.items);
 return result;
}

// Only a null newly introduced to represent an optional field means omission.
// Required fields, real nullable values and unknown fields remain for validation.
export function normalizeOpenaiOutput(value,schema){
 if(schema.type==='array'&&Array.isArray(value)&&schema.items)return value.map(item=>normalizeOpenaiOutput(item,schema.items));
 if(schema.type!=='object'||value===null||typeof value!=='object'||Array.isArray(value))return structuredClone(value);
 const required=new Set(schema.required||[]);
 return Object.fromEntries(Object.entries(value).flatMap(([key,item])=>{
  const rule=Object.hasOwn(schema.properties||{},key)?schema.properties[key]:undefined;
  if(rule===undefined)return [[key,structuredClone(item)]];
  if(item===null&&!required.has(key)&&!allowsNull(rule))return [];
  return [[key,normalizeOpenaiOutput(item,rule)]];
 }));
}
