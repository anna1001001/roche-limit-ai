import {createHash} from 'node:crypto';
export function entryUpdateToken(entries){const rows=entries.filter(e=>(e.data.author==='claude'||(e.kind==='memory'&&e.data.sourceTurnId))&&!e.data.trashed).map(e=>[e.id,e.revision,e.updated_at]).sort((a,b)=>a[0].localeCompare(b[0]));return rows.length?createHash('sha256').update(JSON.stringify(rows)).digest('hex'):'';}
export function cameraUpdateToken(homeCamera){return 'camera-v1-'+Boolean(homeCamera);}
export function toolsUpdateToken(homeCamera){return cameraUpdateToken(homeCamera)+'-web-v2';}
export function memoryUpdateGroups(entries){return Object.fromEntries(['core','card','draft','archived'].map(group=>[group,entryUpdateToken(entries.filter(e=>['draft','archived'].includes(e.data.status)?e.data.status===group:e.data.type===group))]));}
