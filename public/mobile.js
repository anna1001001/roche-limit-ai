import './i18n-settings.js';
import {uiText,uiAttr,localize,getLanguage,setLanguage,onLanguageChange} from './i18n.js';
import {applyScheme,savedScheme} from './look.js?v=look-1';
const $=s=>document.querySelector(s);
const loginForm=$('#login-form');
if(loginForm){
  const languageSelect=$('#login-language-select');languageSelect.value=getLanguage();languageSelect.onchange=()=>setLanguage(languageSelect.value);onLanguageChange(()=>{languageSelect.value=getLanguage();});localize();
  // The login page follows the same light/dark choice and colour scheme as the app on this device.
  let theme='system';try{theme=localStorage.getItem('roche-theme')||'system';}catch{}
  const dark=theme==='dark'||(theme!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme=dark?'dark':'light';applyScheme(savedScheme());
  if($('#lx-stars'))paintLoginSky(dark);
  const code=$('#pair-code'),error=$('#login-error'),submit=loginForm.querySelector('[type="submit"]'),label=$('#login-submit-label'),visibility=$('#pair-code-visibility');
  const clearError=()=>{uiText(error,'');code.removeAttribute('aria-invalid');};
  code.addEventListener('input',clearError);
  visibility?.addEventListener('click',()=>{
    const shown=code.type==='password';code.type=shown?'text':'password';
    visibility.setAttribute('aria-pressed',String(shown));uiAttr(visibility,'aria-label',shown?'隐藏配对码':'显示配对码');
  });
  loginForm.onsubmit=async e=>{
    e.preventDefault();if(submit.disabled)return;
    clearError();submit.disabled=true;code.readOnly=true;loginForm.setAttribute('aria-busy','true');if(label)uiText(label,'正在连接…');
    try{
      const response=await fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:code.value})});
      let result;try{result=await response.json();}catch{throw Error('电脑暂时没有响应，请稍后重试。');}
      if(!response.ok){if(response.status===401)code.setAttribute('aria-invalid','true');throw Error(result.error||'暂时无法登录，请稍后重试。');}
      location.replace('/');
    }catch(failure){
      uiText(error,failure instanceof TypeError?'暂时无法连接电脑，请确认同一 Wi-Fi 且 Roche 正在运行，再试一次。':failure.message);
    }finally{
      submit.disabled=false;code.readOnly=false;loginForm.removeAttribute('aria-busy');if(label)uiText(label,'进入 Roche');
    }
  };
}
export function initMobile(){
  const backup=document.createElement('button');backup.className='text-button export-backup';uiText(backup,'导出数据备份');$('.dialog-footer').before(backup);backup.onclick=async()=>{backup.disabled=true;try{const r=await fetch('/api/export');if(!r.ok)throw new Error('导出失败，请重新登录后重试。');const blob=await r.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='roche-limit-'+new Date().toISOString().slice(0,10)+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}catch(e){uiText(backup,e.message);}finally{backup.disabled=false;}};

  $('.settings-tabs').insertAdjacentHTML('beforeend','<button role="tab" id="mobile-tab" aria-selected="false" aria-controls="mobile-panel" data-settings-tab="mobile" tabindex="-1" data-i18n="手机">手机</button>');
  const panel=document.createElement('div');panel.id='mobile-panel';panel.hidden=true;panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby','mobile-tab');$('.dialog-footer').before(panel);
  document.addEventListener('roche-settings',async e=>{if(e.detail!=='mobile')return;uiText(panel,'正在读取…');try{const d=await fetch('/api/access').then(r=>r.json());panel.removeAttribute('data-i18n');panel.replaceChildren();const add=(tag,text,system=true)=>{const n=document.createElement(tag);if(system)uiText(n,text);else n.textContent=text;panel.append(n);return n;};add('h3','手机连接');if(d.httpsPort){add('h4','本地 HTTPS · 定位与摄像头');add('p','仍由这台电脑运行，不需要服务器订阅。先下载证书，再到 iPhone 设置 → 通用 → VPN 与设备管理安装描述文件；然后到通用 → 关于本机 → 证书信任设置，开启 Roche Limit Local CA 的完全信任。');const cert=add('a','下载本地证书');cert.href='/local-ca.cer';cert.className='text-button';add('p','完成后用 Safari 打开下面的 HTTPS 地址：');for(const url of d.httpsUrls){const link=add('a',url,false);link.href=url;link.className='mobile-url';}add('p','首次打开可能需要用原配对码登录。定位和相机授权会在使用时弹出。只安装你在本机 App 下载的这份证书。');}if(d.local){if(!d.enabled){add('p','当前为仅本机模式，请使用手机测试启动方式。');return;}add('p','手机与电脑连接同一 Wi-Fi，在 Safari 输入下面的地址：');for(const url of d.urls){const a=add('a',url,false);a.href=url;a.className='mobile-url';}add('p','配对码（只在这台电脑显示）：');add('code',d.code,false).className='pair-code';add('p','电脑不能关机、休眠或退出程序。配对登录有效期 7 天，后端重启后需重新登录。');add('p','这是家庭 Wi-Fi 内的 HTTP 测试连接；外网使用会改用 HTTPS 部署。');}else{add('p','手机已连接。聊天、设置和记录直接保存到电脑。');const b=add('button','退出手机登录');b.className='text-button';b.onclick=async()=>{await fetch('/api/logout',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});location.replace('/login');};}}catch{uiText(panel,'无法连接电脑，请检查网络。');}});
}
export {uuid} from './uuid.js';
// Login sky (the Roche limit): a ring of particles around the planet, denser along one arc where
// the moon is still coming apart, and a field of slowly twinkling stars. Seeded, so the sky looks
// the same each visit; still when the device asks for reduced motion.
function paintLoginSky(dark){
  let seed=20261025;const rand=()=>(seed=(seed*1664525+1013904223)>>>0)/4294967296;
  const svgNS='http://www.w3.org/2000/svg',dots=[];
  for(let i=0;i<230;i++){const a=rand()*Math.PI*2,r=150+Math.pow(rand(),1.6)*58;dots.push({a,r,s:.5+rand()*1.5,o:.35+rand()*.6});}
  // The torn moon: a bright head of larger fragments and a tail that thins out along the orbit.
  for(let i=0;i<90;i++){const t=Math.pow(rand(),1.8);dots.push({a:-.35-t*1.25+(rand()-.5)*.05,r:176+(rand()-.5)*(10+t*26),s:(1-t)*2.6+.5,o:.85-t*.55});}
  for(let i=0;i<6;i++)dots.push({a:-.33+(rand()-.5)*.06,r:176+(rand()-.5)*8,s:3+rand()*2.4,o:.95});
  for(const id of ['lx-ring-back','lx-ring-front']){const g=document.getElementById(id);if(!g)continue;
    for(const d of dots){const c=document.createElementNS(svgNS,'circle');c.setAttribute('cx',(Math.cos(d.a)*d.r).toFixed(1));c.setAttribute('cy',(Math.sin(d.a)*d.r).toFixed(1));
      // Seen at an angle, the specks flatten with the ring, like real ring particles.
      c.setAttribute('r',(d.s*1.25).toFixed(2));c.setAttribute('opacity',d.o.toFixed(2));g.append(c);}}
  const canvas=document.getElementById('lx-stars'),ctx=canvas.getContext('2d');if(!ctx)return;
  const still=matchMedia('(prefers-reduced-motion: reduce)').matches,stars=[];
  for(let i=0;i<160;i++)stars.push({x:rand(),y:Math.pow(rand(),1.35),s:.35+Math.pow(rand(),3)*1.4,p:rand()*Math.PI*2,v:.4+rand()*1.2});
  const fit=()=>{const k=Math.min(2,devicePixelRatio||1);canvas.width=innerWidth*k;canvas.height=innerHeight*k;ctx.setTransform(k,0,0,k,0,0);};
  const draw=t=>{ctx.clearRect(0,0,innerWidth,innerHeight);
    for(const s of stars){const tw=still?.8:.55+.45*Math.sin(t/1000*s.v+s.p);ctx.globalAlpha=(dark?.85:.22)*tw;ctx.fillStyle=dark?'#FFF6EC':'#8E7FA6';
      ctx.beginPath();ctx.arc(s.x*innerWidth,s.y*innerHeight*.8,s.s,0,Math.PI*2);ctx.fill();}};
  fit();addEventListener('resize',()=>{fit();draw(performance.now());});
  if(still){draw(0);return;}
  // About 20 frames a second is plenty for a twinkle and keeps the phone cool.
  let last=0;const loop=t=>{if(t-last>48){draw(t);last=t;}requestAnimationFrame(loop);};requestAnimationFrame(loop);
}
