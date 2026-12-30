// Ask: type or dictate a request in the Team portal. Answers come from worker/staff-assistant.js. A change arrives as
// a card holding an ordinary Team request, which is sent only when the person presses its button.
import {api,staffDeviceAccount,whileHolding} from '../api.js';
import {esc,get,icon,iconButton,put,showDialog} from '../ui.js';
import {jsonRequest} from './forms.js';
import {modal} from './staff-ui.js';
import {rememberEdit,rememberSchedule,rememberTask} from './team-history.js';
import {detectedZone} from './timesheet-zone.js';
import {staffZone} from '../staff-calc.js';

const examples=['What do I have tomorrow?','Lunch with a student Friday at noon','Who haven’t I met with in two weeks?','Find the retreat packing list'];
const draftKey='team-ask-draft';
// The conversation lasts while the app is open. Nothing said here is written to storage except the unsent draft.
let chat=null,available=null;
const conversation=user=>{if(chat?.user!==user)chat={user,turns:[],busy:false,error:''};return chat;};

async function enabled(){
  available??=api('staff/ask').then(result=>result.enabled===true);
  try{const value=await available;if(!value)available=null;return value;}
  catch{available=null;return false;}
}
// The same choice Today and the Sheet use for showing times.
function displayZone(user){
  const device=detectedZone();
  try{
    const saved=JSON.parse(localStorage.getItem('acs:staff-ui:timesheet-zone:'+user));
    return saved?.device===device&&saved.local?device:staffZone;
  }catch{return staffZone;}
}
// Links are only followed into the app's own Team and event pages.
const linked=text=>esc(text).replace(/\[([^\]\n]{1,200})\]\((#(?:team|events)\/[A-Za-z0-9/-]+)\)/g,'<a href="$2">$1</a>');
function answerHtml(text){
  return text.split(/\n{2,}/).map(block=>{
    const lines=block.split('\n').filter(line=>line.trim());
    let html='',items=[];
    const flush=()=>{if(items.length)html+='<ul>'+items.map(item=>'<li>'+linked(item)+'</li>').join('')+'</ul>';items=[];};
    for(const line of lines){
      const item=/^\s*[-•*]\s+(.*)$/.exec(line);
      if(item)items.push(item[1]);else{flush();html+='<p>'+linked(line)+'</p>';}
    }
    flush();
    return html;
  }).join('');
}
// What the assistant is told about its earlier cards: saved, or not saved and gone.
const said=turn=>turn.role==='user'?turn.text:[turn.text,...turn.cards.map(card=>
  `(Card · ${card.title}: ${card.lines.join('; ')} · ${card.state==='saved'?'the person saved it':'not saved'})`)].join('\n').slice(0,8000);

async function saveSchedule(user,card){
  const {term_id,weeks}=card.body;
  const before=await Promise.all(weeks.map(({week})=>api(`staff/weeks/${term_id}/${week}`)));
  if(before.some(row=>row.submitted_at!=null))throw new Error('This week is submitted and locked. Reopen it on the Sheet first.');
  // Each activity carries its own revision, so a change someone made since the card was prepared is still refused.
  const saved=[await api('staff/entries/weeks',jsonRequest('POST',{term_id,weeks:weeks.map((week,i)=>({...week,revision:before[i].revision}))}))].flat();
  rememberSchedule(user,term_id,'Ask · '+card.lines[0],saved.length===1?{kind:'entries',before:before[0],after:saved[0]}:{kind:'range',before,after:saved});
}
async function saveCard(user,card){
  if(card.kind==='schedule')return saveSchedule(user,card);
  const {method,path,body,before}=card;
  const saved=await api('staff/'+path,jsonRequest(method,body));
  if(card.kind==='status')rememberEdit(user,'Ask · '+card.lines[0],path,before,saved,{status:before.status},{status:body.status});
  else if(card.kind==='todo')rememberTask(user,before??null,saved,before?card.action:'add');
  else if(before){
    const {revision,...fields}=before,{revision:sent,...after}=body;
    rememberEdit(user,'Edited project · '+saved.title,path,before,saved,fields,after);
  }else{
    card.link='#team/coord/project/'+saved.id;
    rememberEdit(user,'Created project · '+saved.title,'coord/projects/'+saved.id+'/archive',{revision:-1},saved,{archived:true},{archived:false},'POST','coord/projects/'+saved.id);
  }
  window.dispatchEvent(new Event('acs-todos-changed'));
}

function openAsk(user,refresh){
  const state=conversation(user);
  let changed=false;
  const dialog=modal(document.body,'Ask',`<div class="ask-log" role="log" aria-live="polite" tabindex="0" aria-label="Conversation"></div>
    <form class="ask-form"><label><span class="sr-only">Ask or tell</span><textarea name="text" rows="2" maxlength="2000" enterkeyhint="send"
      placeholder="Ask, or say what to change"></textarea></label>${iconButton('send','Send',{type:'submit'})}</form>
    <details class="ask-about"><summary>About Ask</summary><p>Ask uses Claude, an AI service from Anthropic. Your question and the records needed to answer it, such as schedules,
      student names and file excerpts, are sent to Anthropic. Student notes, activity notes, emails and phone numbers are not. ACS doesn’t keep the conversation. Answers can be wrong, so check each card before saving.</p></details>`,
    `<div class="staff-row"><button type="button" class="button outline" data-new>New conversation</button>${iconButton('x','Close',{attributes:'data-dismiss'})}</div>`);
  dialog.classList.add('ask-dialog');
  const log=dialog.querySelector('.ask-log'),form=dialog.querySelector('form'),input=form.elements.text;
  input.value=get(draftKey,'');
  const same=()=>staffDeviceAccount()===user&&chat===state;

  function cardHtml(card,turn,index){
    const open=card.state==='open'||card.state==='saving',lines=card.groups?card.groups.map(group=>'<li>'+group.map((line,i)=>i?'<small>'+esc(line)+'</small>':'<strong>'+esc(line)+'</strong>').join('')+'</li>').join(''):
      card.lines.map((line,i)=>'<li>'+(i?esc(line):'<strong>'+esc(line)+'</strong>')+'</li>').join('');
    return `<section class="ask-card" data-state="${card.state}" aria-label="${esc(card.title)}"><h3>${esc(card.title)}</h3><ul>${lines}</ul>
      ${card.error?`<p class="staff-error" role="alert">${esc(card.error)}</p>`:''}
      <div class="staff-row">${open?`<button type="button" class="button primary" data-save="${turn}:${index}" ${card.state==='saving'?'disabled':''}>${card.state==='saving'?'Saving…':esc(card.label)}</button>
        <button type="button" class="button outline" data-dismiss-card="${turn}:${index}" ${card.state==='saving'?'disabled':''}>Dismiss</button>`:
        card.state==='saved'?`<span class="ask-saved">${icon('check')}Saved</span><a href="${esc(card.link)}">Open</a>`:'<span class="muted">Not saved</span>'}</div></section>`;
  }
  function draw(){
    if(!dialog.isConnected)return;
    log.innerHTML=state.turns.length?state.turns.map((turn,i)=>turn.role==='user'?`<div class="ask-mine"><span class="sr-only">You: </span>${esc(turn.text)}</div>`:
      `<div class="ask-answer">${answerHtml(turn.text)}${turn.cards.map((card,j)=>cardHtml(card,i,j)).join('')}</div>`).join(''):
      `<p>Look something up or change your schedule, to-dos and projects in your own words. Tap the microphone on your keyboard to speak. You confirm every change before it is saved.</p>
      <div class="ask-examples">${examples.map(text=>`<button type="button" class="button outline" data-example>${esc(text)}</button>`).join('')}</div>`;
    log.insertAdjacentHTML('beforeend',(state.busy?'<p class="ask-busy" role="status">Working on it…</p>':'')+
      (state.error?`<p class="staff-error" role="alert">${esc(state.error)}</p>`:''));
    form.querySelector('[type=submit]').disabled=state.busy;
    dialog.querySelector('[data-new]').hidden=!state.turns.length||state.busy;
    dialog.querySelector('.ask-about').hidden=Boolean(state.turns.length);
  }
  const toEnd=()=>{log.scrollTop=log.scrollHeight;};
  async function send(text){
    if(!text||state.busy)return;
    // Cards are only for the latest answer. Whatever is still wanted is prepared again, so nothing is saved twice.
    const open=state.turns.flatMap(turn=>turn.cards??[]).filter(card=>card.state==='open');
    if(state.turns.some(turn=>turn.cards?.some(card=>card.state==='saving')))return;
    for(const card of open){card.state='closed';card.error='';}
    state.turns.push({role:'user',text});
    state.busy=true;state.error='';input.value='';put(draftKey,'');
    draw();toEnd();
    try{
      const messages=state.turns.slice(-12).map(turn=>({role:turn.role,text:said(turn)}));
      const answer=await whileHolding('Ask',()=>api('staff/ask',jsonRequest('POST',{messages,zone:displayZone(user)})),{quiet:true});
      if(!same())return;
      state.turns.push({role:'assistant',text:answer.text,cards:answer.cards.map(card=>({...card,state:'open',error:''}))});
    }catch(error){
      if(!same())return;
      state.turns.pop();
      for(const card of open)card.state='open';
      state.error=error.message;
      if(!input.value){input.value=text;put(draftKey,text);}
    }finally{
      state.busy=false;draw();
      // Start reading at the top of a long answer.
      const last=log.querySelector('.ask-answer:last-of-type');
      if(!state.error&&last)last.scrollIntoView({block:'start'});else toEnd();
    }
  }
  const cardAt=value=>{const [turn,index]=value.split(':').map(Number);return state.turns[turn].cards[index];};
  dialog.addEventListener('click',async event=>{
    const target=event.target.closest('button,a[href]');
    if(!target)return;
    if(target.matches('a')||target.hasAttribute('data-dismiss')){dialog.close();return;}
    if(target.hasAttribute('data-example')){input.value=target.textContent;put(draftKey,input.value);input.focus();return;}
    if(target.hasAttribute('data-new')){state.turns=[];state.error='';draw();input.focus();return;}
    if(target.dataset.dismissCard){cardAt(target.dataset.dismissCard).state='closed';draw();log.focus({preventScroll:true});return;}
    if(!target.dataset.save)return;
    const card=cardAt(target.dataset.save);
    if(card.state!=='open')return;
    card.state='saving';card.error='';draw();
    try{
      await whileHolding('Saving a change',()=>saveCard(user,card));
      card.state='saved';changed=true;
    }catch(error){
      card.state='open';
      card.error=error.status===409?'This changed since the card was prepared. Ask again to see it as it is now.':error.message;
    }
    draw();log.focus({preventScroll:true});
  });
  form.addEventListener('submit',event=>{event.preventDefault();void send(input.value.trim());});
  input.addEventListener('input',()=>put(draftKey,input.value));
  input.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.shiftKey||event.isComposing)return;
    event.preventDefault();form.requestSubmit();
  });
  dialog.addEventListener('close',()=>{if(changed)void refresh?.();},{once:true});
  draw();
  showDialog(dialog);
  toEnd();
  input.focus({preventScroll:true});
}

// The button sits in the app header while a Team page is open.
export async function mountAsk({active,signal,user,refresh}){
  const place=document.querySelector('.header-actions .header-announcements');
  if(!place||!await enabled()||!active()||signal.aborted)return;
  const button=document.createElement('button');
  button.type='button';
  button.className='icon-button header-ask';
  button.title='Ask';
  button.setAttribute('aria-label','Ask');
  button.innerHTML=icon('ask')+'<span>Ask</span>';
  button.onclick=()=>{if(active()&&!document.querySelector('dialog[open]'))openAsk(user,refresh);};
  place.before(button);
  signal.addEventListener('abort',()=>button.remove(),{once:true});
}
