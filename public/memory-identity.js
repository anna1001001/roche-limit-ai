// Compatibility is a view, never a rewrite of User's original cards.
export const isTaggedIdentity=card=>String(card?.fact_key||'').startsWith('character.identity.');
export function isIdentityCard(card){
 if(isTaggedIdentity(card))return true;
 if(!['canon','detail'].includes(card?.kind))return false;
 const title=String(card.title||'').normalize('NFKC').trim();
 return /^(?:人物身份卡[:：]\s*\S.+|\S.+?(?:的身份(?:卡)?|身份卡|的人物资料))$/u.test(title);
}
export const memorySearchText=value=>String(value??'').normalize('NFKC').trim().toLowerCase();
