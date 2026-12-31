// Dates and times in Library spreadsheets. A cell's text holds them in a readable form ("2027-01-04", "08:00",
// "2027-01-04 08:00") so search, CSV copies and older app versions can read them. The editor turns that text into the
// number Excel and Google Sheets use (days since 1899-12-30) when the cell has a date or time format, so formulas work.
const bare=pattern=>String(pattern??'').split(';')[0].replace(/"[^"]*"|\\.|[_*]./g,'').replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi,'');
// {date,time,elapsed} for a number format, or null when it shows neither dates nor times. "general" and "@" are neither.
export function dateKind(pattern){
  const code=bare(pattern);
  if(/general/i.test(code))return null;
  const time=/[hs]/i.test(code)||/\[m+\]/i.test(code);
  const date=/[dy]/i.test(code)||!time&&/m/i.test(code);
  return date||time?{date,time,elapsed:/\[[hms]+\]/i.test(code)}:null;
}
const pad=n=>String(n).padStart(2,'0');
// A serial number as text. Times keep seconds only when they have any.
export function serialText(serial,kind){
  let seconds=Math.round(serial*86400);
  if(!Number.isFinite(seconds)||seconds<0)return String(serial);
  const clock=s=>pad(Math.floor(s/3600))+':'+pad(Math.floor(s/60)%60)+(s%60?':'+pad(s%60):'');
  if(kind.time&&(kind.elapsed||!kind.date&&seconds<86400))return clock(seconds);
  const at=new Date((Math.floor(seconds/86400)-25569)*86400000);
  if(Number.isNaN(at.getTime()))return String(serial);
  seconds%=86400;
  return at.toISOString().slice(0,10)+(kind.time||seconds?' '+clock(seconds):'');
}
// The serial number for text written by serialText, or null for any other text.
export function textSerial(text){
  const match=/^(?:(\d{4})-(\d\d)-(\d\d))?(?:(^| )(\d{2,4}):([0-5]\d)(?::([0-5]\d))?)?$/.exec(text);
  if(!match||!text||match[5]&&(match[4]===' ')!==Boolean(match[1]))return null;
  let days=0;
  if(match[1]){
    const at=new Date(match[1]+'-'+match[2]+'-'+match[3]+'T00:00:00Z');
    if(Number.isNaN(at.getTime())||at.toISOString().slice(0,10)!==text.slice(0,10))return null;
    days=at.getTime()/86400000+25569;
    if(days<0||Number(match[5]??0)>23)return null;
  }
  return days+(Number(match[5]??0)*3600+Number(match[6]??0)*60+Number(match[7]??0))/86400;
}
// Files imported before times were understood hold a time of day as "1899-12-30 08:00", some with a date format to match.
export const strayTime=text=>/^1899-12-30 \d\d:\d\d$/.test(text);
// =A3+30 on a time means 30 minutes, not 30 days: whole numbers added to or taken from it become TIME(0,30,0).
// `isTime` says whether the cell a formula names shows a time of day.
export function minuteFormula(formula,isTime){
  const match=/^=\s*(\$?[A-Z]{1,3}\$?\d{1,4})((?:\s*[+-]\s*\d{1,4})+)\s*$/i.exec(formula);
  if(!match||!isTime(match[1].replace(/\$/g,'').toUpperCase()))return formula;
  return '='+match[1].toUpperCase()+match[2].replace(/\s/g,'').replace(/\d+/g,n=>`TIME(0,${Number(n)},0)`);
}
// The one cell a formula such as =A3+TIME(0,30,0) or =B2+7 adds to or takes from, or null when it names others too
// (one date less another is a number of days, not a date).
export function addsTo(formula){
  const match=/^=\s*(\$?[A-Z]{1,3}\$?\d{1,4})\s*[+-](.*)$/is.exec(formula);
  if(!match||/\$?\b[A-Z]{1,3}\$?\d+\b|!/i.test(match[2].replace(/"[^"]*"/g,'')))return null;
  return match[1].replace(/\$/g,'').toUpperCase();
}
