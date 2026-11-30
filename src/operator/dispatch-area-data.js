'use strict';
// Coverage is containment; adjacency is a separate relation and never grants coverage.
const sectors={NORTH:'شمال',NORTHEAST:'شمال شرق',EAST:'شرق',SOUTHEAST:'جنوب شرق',SOUTH:'جنوب',SOUTHWEST:'جنوب غرب',WEST:'غرب',NORTHWEST:'شمال غرب',CENTER:'مرکز'};
const sectorAliases={NORTH:['شمال تهران'],NORTHEAST:['شمال شرقی','شمالشرق'],EAST:['شرق تهران'],SOUTHEAST:['جنوب شرقی','جنوبشرق'],SOUTH:['جنوب تهران'],SOUTHWEST:['جنوب غربی','جنوبغرب'],WEST:['غرب تهران'],NORTHWEST:['شمال غربی','شمالغرب'],CENTER:['مرکزی','مرکز شهر','مرکز تهران']};
const neighborhoods={
 NORTH:['جماران','نیاوران','تجریش','قیطریه','زعفرانیه','فرمانیه','اقدسیه','ولنجک','دربند','الهیه','ازگل','دارآباد','دزاشیب','اوین'],
 NORTHEAST:['پاسداران','هروی','لویزان','دروس','قلهک','شمیران نو','حسین آباد','ضرابخانه','شیان'],
 EAST:['تهرانپارس','نارمک','حکیمیه','مجیدیه','رسالت','دردشت','استخر'],
 SOUTHEAST:['پیروزی','نیروی هوایی','افسریه','مشیریه'],
 SOUTH:['نازی آباد','خزانه','شوش','راه آهن','یاخچی آباد','جوانمرد قصاب','شهرری','خانی آباد','دولت آباد','مولوی','جوادیه','چهارصد دستگاه'],
 SOUTHWEST:['عبدل آباد','یافت آباد','شادآباد','نعمت آباد'],
 WEST:['مرزداران','صادقیه','ستارخان','سازمان برنامه','اکباتان','چیتگر','تهرانسر','وردآورد','دهکده المپیک','کوی فردوس','شهر زیبا','طرشت'],
 NORTHWEST:['سعادت آباد','شهرک غرب','پونک','جنت آباد','شهران','باغ فیض'],
 CENTER:['یوسف آباد','فاطمی','امیرآباد','ونک','عباس آباد','سهروردی','مطهری','بهشتی','هفت تیر','ولیعصر','انقلاب','آزادی','حسن آباد','بهارستان']
};
const aliases={'مرزداران':['مرزاداران'],'صادقیه':['آریاشهر'],'شهرک غرب':['شهرک قدس'],'تهرانپارس':['تهران پارس'],'شهرری':['شهر ری'],'آزادی':['میدان آزادی'],'کوی فردوس':['فردوس']};
const neighborPairs=[['مرزداران','پونک'],['مرزداران','شهرک غرب'],['مرزداران','صادقیه'],['مرزداران','ستارخان'],['شهرک غرب','سعادت آباد'],['سعادت آباد','پونک'],['پونک','جنت آباد'],['پونک','باغ فیض'],['جنت آباد','شهران'],['باغ فیض','مرزداران'],['ستارخان','صادقیه'],['صادقیه','کوی فردوس'],['پاسداران','هروی'],['پاسداران','دروس'],['پاسداران','قلهک'],['هروی','حسین آباد'],['هروی','لویزان'],['لویزان','شیان'],['دروس','قلهک'],['قلهک','قیطریه'],['تهرانپارس','نارمک'],['تهرانپارس','حکیمیه'],['نارمک','دردشت'],['نارمک','مجیدیه'],['تجریش','زعفرانیه'],['نیاوران','جماران'],['نیاوران','فرمانیه'],['فرمانیه','اقدسیه'],['ونک','یوسف آباد'],['یوسف آباد','امیرآباد'],['فاطمی','امیرآباد']];
function buildCatalog(){
 const areas=Object.entries(sectors).map(([id,name])=>({id,name,kind:'sector',aliases:sectorAliases[id]||[]})),contains=[];
 for(const [parent,children] of Object.entries({WEST:['NORTHWEST','SOUTHWEST'],EAST:['NORTHEAST','SOUTHEAST'],NORTH:['NORTHWEST','NORTHEAST'],SOUTH:['SOUTHWEST','SOUTHEAST']}))for(const child of children)contains.push([parent,child]);
 for(const [parent,names] of Object.entries(neighborhoods))for(const name of names){areas.push({id:name,name,kind:'neighborhood',aliases:aliases[name]||[]});contains.push([parent,name]);}
 // These broad operational areas overlap; northeast coverage includes the eastern edge.
 contains.push(['NORTHEAST','تهرانپارس'],['NORTHEAST','حکیمیه']);
 const sectorNeighbors=[['NORTHEAST','NORTH'],['NORTHEAST','EAST'],['NORTHEAST','CENTER'],['NORTHWEST','NORTH'],['NORTHWEST','WEST'],['NORTHWEST','CENTER'],['WEST','SOUTHWEST'],['WEST','CENTER'],['EAST','SOUTHEAST'],['EAST','CENTER'],['SOUTH','SOUTHEAST'],['SOUTH','SOUTHWEST'],['SOUTH','CENTER'],['NORTH','CENTER'],['SOUTHEAST','CENTER'],['SOUTHWEST','CENTER']];
 return {areas,contains,neighbors:[...neighborPairs,...sectorNeighbors]};
}
module.exports={buildCatalog};
