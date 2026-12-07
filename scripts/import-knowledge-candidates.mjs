// Validated import of memory stage-two candidates into a DATABASE CLONE (spec
// 9.5; docs/memory-stage2-design.md §4.1). Every item lands as a candidate or
// for review; nothing becomes effective until User confirms it on the Memory
// page. Prints counts and per-item reasons only, never story text. Refuses the
// live database: opening it here would run start-up recovery beside the live
// server. The live import goes through the memory API (action knowledge-import).
// Usage: node scripts/import-knowledge-candidates.mjs --db <克隆> --conversation <故事 ID> --file <candidates.json> [--dry-run]
import {readFileSync,realpathSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openStore} from '../server/store.mjs';
const args={};for(let i=2;i<process.argv.length;i++){const k=process.argv[i].replace(/^--/,'');if(k==='dry-run')args.dryRun=true;else args[k]=process.argv[++i];}
if(!args.db||!args.conversation||!args.file)throw Error('用法：node scripts/import-knowledge-candidates.mjs --db <克隆> --conversation <故事 ID> --file <candidates.json> [--dry-run]');
const repo=fileURLToPath(new URL('../',import.meta.url)),target=realpathSync(resolve(args.db));
for(const live of [join(repo,'data','roche-limit.sqlite'),resolve(repo,'../../data/roche-limit.sqlite')])
 if(existsSync(live)&&target===realpathSync(live))throw Error('拒绝直接写正式库；请在克隆上运行，正式导入走记忆接口。');
const payload=JSON.parse(readFileSync(args.file,'utf8')),store=openStore(target);
try{
 if(!store.hasConversation(args.conversation))throw Error('克隆里没有这个故事。');
 const report=store.memory.knowledge.importCandidates(args.conversation,payload,{dryRun:Boolean(args.dryRun)});
 console.log(JSON.stringify({conversation:args.conversation,items:payload.items?.length??0,...report},null,1));
 if(report.rejected.length)process.exitCode=2;
}finally{store.close();}
