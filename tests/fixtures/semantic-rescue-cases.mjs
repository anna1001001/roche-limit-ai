// Additional functional relationships and near-topic unanswerable questions.
// Freeze before evaluating the second-pass implementation; never production text.
export const rescueCases=[
 ['light','突然断电了，去哪里找点光','应急照明','抽屉第二层有一支充满电的手电筒。'],
 ['dry','快赶不上出门的时间了，衣服还湿着','洗衣间','洗衣房右侧是一台滚筒烘干机，插上电就能用。'],
 ['stairs','腿受伤了，上楼怎么办','无障碍通道','大堂后侧的电梯可以到达每一层。'],
 ['power','手机要没电了，出门怎么撑到晚上','随身电源','背包内袋装着充满电的充电宝和线。'],
 ['pay','忘记带钱包还能怎么买单','付款方式','店里支持手机扫码和银行卡支付。'],
 ['switch','进屋后看不清，怎么让房间亮一点','墙上开关','玄关右手边的按钮控制客厅吊灯。'],
 ['cold','屋里冷得发抖，怎么让身体暖和起来','取暖设备','卧室里的电暖器可以正常使用，插座就在旁边。'],
 ['water','走了好远的路，渴得嗓子都快冒烟了','饮水处','大厅左侧的饮水机提供可直接饮用的凉水。']
].map(([id,query,title,body])=>({id,query,title,body}));
export const absentRescueQueries=[
 '他家浴室的防水施工是哪年做的','这台笔记本的CPU型号是什么','那只宠物狗的名字叫什么','她的电话号码是多少',
 '大楼消防通道每月哪天检查','他的出生日期是几号','怎样给书桌木板上防水漆','针织毛衣缩水了用什么修复',
 '哪种芯片可以防止电路过载','行李托运的重量限制是多少','地下车库的停车费是多少','打印机墨盒是什么型号'
];
