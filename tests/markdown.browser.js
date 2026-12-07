import {renderMarkdown} from '/markdown.js';
const results=[],target=document.querySelector('#sample');
function check(name,fn){try{fn();results.push('通过：'+name);}catch(e){results.push('失败：'+name+' '+e.message);}}
const assert=(ok,message='断言失败')=>{if(!ok)throw Error(message);};
check('粗体、斜体、标题、列表、引用和代码',()=>{
 renderMarkdown(target,'## 今晚\n\n**重要**，*轻轻抱住你*。\n\n- 牛奶\n- 面包\n\n> 一句引用\n\n`a*b`\n\n```js\nconst x = "<b>";\n```');
 for(const selector of ['h2','strong','em','ul li','blockquote','pre code'])assert(target.querySelector(selector),selector);
 assert(target.querySelector('pre code').textContent.includes('<b>'));
});
check('原始 HTML 不执行，图片地址不自动加载，危险链接不可点击',()=>{
 renderMarkdown(target,'<img src=x onerror="alert(1)"><script>alert(1)</script>\n\n![图片](https://example.com/track.png)\n\n[危险](javascript:alert%281%29) [正常](https://example.com/)');
 assert(!target.querySelector('img,script,iframe,svg,style'));assert(!target.querySelector('[onerror]'));
 assert(target.querySelectorAll('a').length===1);assert(target.querySelector('a').rel.includes('noopener'));
});
check('流式未闭合标记可恢复，不丢失文字',()=>{renderMarkdown(target,'**还没写完');assert(target.textContent.includes('还没写完'));renderMarkdown(target,'**还没写完，现在完成了**');assert(target.querySelector('strong').textContent==='还没写完，现在完成了');});
check('普通星号、转义、任务列表与嵌套列表',()=>{renderMarkdown(target,'2 * 3 = 6，\\*原样\\*\n\n- [x] 已完成\n- 外层\n  - 内层');assert(target.textContent.includes('2 * 3 = 6，*原样*'));assert(target.querySelector('input').disabled);assert(target.querySelector('ul ul'));});
const sample='## 轻轻留在这里\n\n**这句话很重要。**\n*轻轻抱住你*，今天也慢慢来。\n\n- 一起吃晚饭\n- 把想说的话留在纸条上\n\n> 不着急，我们慢慢说。\n\n| 日期 | 计划 | 备注 |\n| --- | --- | --- |\n| 周一 | 一起看电影 | 选一部喜欢的电影，准备一些零食 |\n| 周二 | 散步 | 看看晚上的天空 |\n\n```text\n一段保留原始格式的文字，比较长时可以左右滑动查看，不应该撑宽手机页面。\n```';
renderMarkdown(target,sample);
check('390px 宽度下表格和代码局部滚动，页面不被撑宽',()=>{assert(document.documentElement.scrollWidth<=window.innerWidth+1);for(const node of target.querySelectorAll('.markdown-table,pre'))assert(node.getBoundingClientRect().right<=window.innerWidth);});
document.querySelector('#results').textContent=results.join('\n');
