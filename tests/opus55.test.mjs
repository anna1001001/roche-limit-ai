import test from 'node:test';
import assert from 'node:assert/strict';
import {thinkingOptions} from '../server/capabilities.mjs';
import {streamReply} from '../server/anthropic.mjs';
import {models} from '../server/subscription.mjs';
import {costBreakdown} from '../server/budget.mjs';

test('Opus 5.5 cannot disable thinking, including prefixed and snapshot model IDs',()=>{
 for(const id of ['claude-opus-5-5','claude-opus-5-5-20260922','claude-max/claude-opus-5-5']){
  assert.deepEqual(thinkingOptions(id,false),{thinking:{type:'adaptive'},output_config:{effort:'low'}});
  assert.equal(thinkingOptions(id,true).output_config.effort,'medium');
 }
 assert.deepEqual(thinkingOptions('claude-opus-4-6',false),{});
 assert.ok(models.some(m=>m.id==='claude-opus-5-5'));
});

test('Opus 5.5 official cache pricing distinguishes reads, five minute and hour writes',()=>{
 const cost=costBreakdown({input_tokens:1e6,output_tokens:1e6,cache_read_input_tokens:1e6,cache_creation_input_tokens:2e6,cache_creation:{ephemeral_1h_input_tokens:1e6}},'claude-opus-5-5');
 assert.equal(cost.input,4);assert.equal(cost.output,20);assert.equal(cost.cacheRead,.2);assert.equal(cost.cacheWrite,13);assert.equal(cost.unknown,false);
});

test('chat and background structured memory requests both use valid Opus 5.5 options',async()=>{
 for(const structured of [false,true]){
  let body;
  const format={type:'json_schema',schema:{type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false}};
  const result=await streamReply({apiKey:'synthetic',model:'claude-opus-5-5',messages:[{role:'user',content:'Synthetic test'}],thinking:{type:'disabled'},...(structured?{max_tokens:1500,output_config:{format}}:{}),request:async(_,options)=>{
   body=JSON.parse(options.body);
   return new Response([
    {type:'message_start',message:{model:'claude-opus-5-5',usage:{input_tokens:10}}},
    {type:'content_block_start',index:0,content_block:{type:'thinking',thinking:'',signature:''}},
    {type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'synthetic-signature'}},
    {type:'content_block_start',index:1,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:1,delta:{type:'text_delta',text:'{"ok":true}'}},
    {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:10}},
    {type:'message_stop'}
   ].map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
  }});
  assert.deepEqual(body.thinking,{type:'adaptive'});assert.equal(body.output_config.effort,'low');
  assert.equal(body.max_tokens,structured?1500:128000);
  if(structured)assert.deepEqual(body.output_config.format,format);
  assert.equal(result.content[0].signature,'synthetic-signature');assert.equal(result.text,'{"ok":true}');
 }
});
