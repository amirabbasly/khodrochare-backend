'use strict';
const normalize=value=>String(value||'').replace(/[آأإٱ]/g,'ا').replace(/[\u064b-\u065f\u0670]/g,'').replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/[\s‌\-،,]+/g,'').toLowerCase();
const areas={
 WEST:['غرب','مرزداران','مرزاداران','سعادت آباد','شهرک غرب','شهرک قدس','پونک','جنت آباد','صادقیه','آریاشهر','ستارخان','شهران','سازمان برنامه','اکباتان','چیتگر','تهرانسر','وردآورد','دهکده المپیک','کوی فردوس','شهر زیبا','شهرزیبا','باغ فیض','طرشت'],
 EAST:['شرق','پاسداران','تهرانپارس','تهران پارس','نارمک','حکیمیه','مجیدیه','رسالت','هروی','لویزان','شمیران نو','دردشت','پیروزی','نیروی هوایی','افسریه','حکیمیه','استخر'],
 NORTH:['شمال','جماران','نیاوران','تجریش','قیطریه','زعفرانیه','فرمانیه','اقدسیه','ولنجک','دربند','دروس','قلهک','الهیه','ازگل','دارآباد','دزاشیب','اوین'],
 CENTER:['مرکز','مرکزی','یوسف آباد','فاطمی','امیرآباد','ونک','عباس آباد','سهروردی','مطهری','بهشتی','هفت تیر','ولیعصر','انقلاب','میدان آزادی','آزادی','حسن آباد','بهارستان'],
 SOUTH:['جنوب','نازی آباد','خزانه','شوش','راه آهن','یاخچی آباد','جوانمرد قصاب','شهرری','شهر ری','خانی آباد','دولت آباد','مولوی','جوادیه','عبدل آباد','چهارصد دستگاه']
};
const labels={WEST:'غرب',EAST:'شرق',NORTH:'شمال',CENTER:'مرکز',SOUTH:'جنوب'};
const adjacent={WEST:['CENTER','NORTH'],EAST:['CENTER','NORTH'],NORTH:['WEST','EAST','CENTER'],CENTER:['WEST','EAST','NORTH','SOUTH'],SOUTH:['CENTER']};
function detectArea(text,city){
 const value=normalize(text),tehran=normalize(city).includes('تهران');
 const matches=Object.entries(areas).flatMap(([area,names])=>names.filter((_,index)=>tehran||index===0).map(name=>({area,name,key:normalize(name)}))).filter(v=>value.includes(v.key)).sort((a,b)=>b.key.length-a.key.length);
 const best=matches[0];return {area:best?.area||null,label:best?labels[best.area]:null,neighborhood:best&&best.key!==normalize(labels[best.area])?best.key:null,name:best?.name||text};
}
function matchArea(query,driver){
 const target=detectArea([query.zoneName,query.address].filter(Boolean).join(' '),query.cityName),registered=detectArea(driver.activityDistrict,driver.activityCity);
 const district=normalize(driver.activityDistrict),requested=normalize([query.zoneName,query.address].join(' '));
 let priority=0,reason='';
 if(district&&((district.length>3&&requested.includes(district))||(target.neighborhood&&target.neighborhood===registered.neighborhood))){priority=3;reason='محدوده فعالیت منطبق با محله درخواست';}
 else if(target.area&&target.area===registered.area){priority=2;reason=`محدوده فعالیت ${labels[target.area]}؛ متناسب با آدرس درخواست`;}
 else if(target.area&&registered.area&&adjacent[target.area].includes(registered.area)){priority=1;reason=`محدوده نزدیک: ${labels[registered.area]}`;}
 return {priority,reason,origin:target};
}
module.exports={normalize,detectArea,matchArea};
