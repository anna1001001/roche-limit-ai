import {registerCatalog} from './i18n.js';
registerCatalog({
 '本故事的写作邀请':'Writing invitations for this story',
 '日记与小纸条邀请':'Diary and note invitations',
 '选择邀请时间':'Choose invitation times',
 '每天 {count} 次 · {times}':'Daily ({count}) · {times}',
 'Roche 运行时，每个选中的时间都会用当前写作模型邀请一篇日记和一张小纸条。可以为不同故事分别设置。':'While Roche is running, the writing model is invited to write one diary entry and one note at each selected time. Each story has its own schedule.',
 '为这个故事开启写作邀请':'Enable writing invitations for this story',
 '每天邀请时间（悉尼时间）':'Daily invitation times (Sydney time)',
 '保存本故事写作邀请':'Save this story’s writing invitations',
 '每个故事分别保存开关与时间，新故事默认关闭。每个时段仅邀请一次随笔和纸条；只处理当前六小时时段，错过的旧时段不补发。失败时仅补齐缺少的内容，同一时段最多尝试三次。':'Each story has its own switch and times. New stories start with invitations off. Each slot invites one essay and one note. Only the current six-hour window is processed; missed earlier windows are skipped. Retries fill only missing items, with at most three attempts per slot.',
 '请选择至少一个有效写作时段。':'Select at least one valid writing time.',
 '写作邀请设置无效。':'Invalid writing invitation settings.'
});
