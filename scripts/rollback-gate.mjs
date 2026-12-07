// Pass/fail gate for the rollback round trip (spec 9.6, ASTRA RB-01).
// Snapshots map table → row key → {column: value hash}. Every row present
// before the new code ran must survive, and may change only in explicitly
// allowed metadata columns of explicitly allowed rows. Any other change to
// text, evidence, lifecycle or persona fails, however small.
export function rollbackGate(base,end,allowed=[]){
 const lost={},changed={},violations=[];
 const permitted=(table,key,column)=>allowed.some(a=>a.table===table&&a.columns.includes(column)&&(!a.rows||a.rows.includes(key)));
 for(const [table,rows] of Object.entries(base))for(const [key,columns] of Object.entries(rows)){
  const after=end[table]?.[key];if(!after){lost[table]=(lost[table]||0)+1;continue;}
  for(const [column,value] of Object.entries(columns)){
   // A missing column is never allowed, even where its value may change.
   if(!(column in after)){const name=table+'.'+column+'(missing)';if(!violations.includes(name))violations.push(name);continue;}
   if(after[column]===value)continue;
   const name=table+'.'+column;changed[name]=(changed[name]||0)+1;
   if(!permitted(table,key,column)&&!violations.includes(name))violations.push(name);
  }
 }
 return {ok:!Object.keys(lost).length&&!violations.length,lost,changed,violations};
}
// Expected in a round trip: new turns bump the target story's revision counter.
export const roundTripAllowance=conversation=>[{table:'conversations',columns:['revision'],rows:[JSON.stringify([conversation])]}];
