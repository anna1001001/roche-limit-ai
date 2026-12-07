// Original, local vector stickers. No external tracking or remote image generation.
const faces=[
 ['收到啦','M48 64l8 8 17-18','收到'],
 ['嘴硬地想你','M47 72q17-11 33 0','想你了'],
 ['有点委屈','M48 74q16-13 31 0','委屈'],
 ['偷偷开心','M48 64q16 22 31 0','嘿嘿'],
 ['无语地看着你','M49 71h30','……'],
 ['晚安，抱一下','M47 56q6 8 12 0m11 0q6 8 12 0','抱抱']
];
export function seedWechatStickers(db){if(db.config('stickersSeeded'))return;
 for(const [label,mouth,word] of faces){const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 128 128"><path d="M31 45 28 19q15 1 24 14h24q10-13 25-14l-3 26q14 15 8 37-8 18-41 18S21 89 21 72q0-16 10-27Z" fill="#efe6d7" stroke="#5e5149" stroke-width="3" stroke-linejoin="round"/><path d="m33 27 4 16 10-6m47-10-4 16-10-6" fill="#e9b7b0"/><circle cx="47" cy="55" r="3" fill="#53463e"/><circle cx="81" cy="55" r="3" fill="#53463e"/><ellipse cx="36" cy="67" rx="8" ry="4" fill="#e9b7b0"/><ellipse cx="92" cy="67" rx="8" ry="4" fill="#e9b7b0"/><path d="${mouth}" fill="none" stroke="#53463e" stroke-width="3" stroke-linecap="round"/><text x="64" y="121" text-anchor="middle" fill="#efe6d7" font-family="Microsoft YaHei,sans-serif" font-size="17" font-weight="bold">${word}</text></svg>`;
  const a=db.saveAsset({name:word+'.svg',mime:'image/svg+xml',kind:'image',bytes:Buffer.from(svg)});db.addSticker(a.id,label);
 }db.set('stickersSeeded',true);
}
