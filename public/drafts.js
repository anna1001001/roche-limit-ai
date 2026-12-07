const prefix='roche-draft-v1:';
export function readDraft(id,storage){try{return (storage??globalThis.localStorage).getItem(prefix+id)||'';}catch{return '';}}
export function saveDraft(id,text,storage){try{storage??=globalThis.localStorage;if(text)storage.setItem(prefix+id,text);else storage.removeItem(prefix+id);return true;}catch{return false;}}
