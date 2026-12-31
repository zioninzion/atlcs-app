import assert from 'node:assert/strict';
import test from 'node:test';
import {addsTo,dateKind,minuteFormula,serialText,strayTime,textSerial} from '../public/sheet-dates.js';
import {readWorkbook} from '../public/office-import.js';
import {workbookFile} from '../public/features/library-export.js';

test('number formats are told apart as dates, times or neither',()=>{
  const kind=p=>{const k=dateKind(p);return k&&(k.date?'d':'')+(k.time?'t':'')+(k.elapsed?'e':'');};
  assert.deepEqual(['h:mm AM/PM','m/d/yyyy','yyyy-mm-dd hh:mm','ddd','mmm','[h]:mm:ss','mm:ss','[$-409]h:mm am/pm;@'].map(kind),['t','d','dt','d','d','te','t','t']);
  for(const p of ['General','@','0.00','"$"#,##0_);[Red]("$"#,##0)','0%','0" days"','#,##0_h','0.00E+00','',undefined])assert.equal(dateKind(p),null,p);
});
test('dates and times keep their value as text',()=>{
  const time=dateKind('h:mm'),date=dateKind('m/d'),both=dateKind('m/d/yyyy h:mm'),long=dateKind('[h]:mm');
  assert.equal(serialText(8/24,time),'08:00');assert.equal(serialText(0,time),'00:00');
  assert.equal(serialText(46391,date),'2027-01-04');assert.equal(serialText(46391+8.5/24,both),'2027-01-04 08:30');
  assert.equal(serialText(26/24,long),'26:00');assert.equal(serialText(-1,date),'-1');
  for(let m=0;m<1440;m++)assert.ok(Math.abs(textSerial(serialText(m/1440,time))-m/1440)<1e-12);
  for(const [text,serial] of [['2027-01-04',46391],['26:00',26/24],['08:00:30',(8*3600+30)/86400],['1899-12-30 08:00',8/24]])assert.equal(textSerial(text),serial);
  for(const text of ['','8','2027','2027-02-30','2027-01-0408:00','2027-01-04 26:00','Time','8:00 AM',' 08:00'])assert.equal(textSerial(text),null,text);
  assert.ok(strayTime('1899-12-30 08:00'));assert.ok(!strayTime('1899-12-30'));
});
test('whole numbers added to a time are minutes',()=>{
  const time=()=>true;
  assert.equal(minuteFormula('=A2+30',time),'=A2+TIME(0,30,0)');
  assert.equal(minuteFormula('= $a$2 - 90 + 5',time),'=$A$2-TIME(0,90,0)+TIME(0,5,0)');
  for(const f of ['=A2+0.5','=A2+B2','=A2*2','=A2+TIME(0,30,0)','=SUM(A2:A3)+30','=A2+1/24'])assert.equal(minuteFormula(f,time),f);
  assert.equal(minuteFormula('=A2+30',()=>false),'=A2+30');
  assert.equal(addsTo('=$A$3+TIME(0,30,0)'),'A3');assert.equal(addsTo('=B2+7'),'B2');
  for(const f of ['=B2-A2','=SUM(A1:A2)','=A2',"=A2+Other!B2"])assert.equal(addsTo(f),null,f);
});
test('Excel copies keep dates and times as Excel has them, and read back the same',async()=>{
  const content={rows:[['2027-01-04','08:00'],['Notes','=B1+TIME(0,30,0)']],
    grid:{format:{0:{0:'d',1:'t'},1:{1:'t'}},styles:{d:{n:{pattern:'m/d/yyyy'}},t:{n:{pattern:'h:mm AM/PM'}}}}};
  const {sheets,styles}=await readWorkbook(new Uint8Array(await (await workbookFile(content,null)).arrayBuffer()));
  assert.deepEqual(sheets[0].rows,content.rows);
  const {format}=sheets[0].grid;
  assert.deepEqual([styles[format[0][0]].n.pattern,styles[format[0][1]].n.pattern,styles[format[1][1]].n.pattern],['m/d/yyyy','h:mm AM/PM','h:mm AM/PM']);
});
