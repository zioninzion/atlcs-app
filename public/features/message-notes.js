import {api} from '../api.js';
import {get,put,deviceAccountId,notice} from '../ui.js';
import {contentRows,saveContent,syncContent} from '../account-content.js';
import {parseBibleReference} from '../bible-references.js';
import {fetchJSON} from './data.js';

const kind='message-notes';
function referenceLink(label,books){
  const ref=parseBibleReference(label,books);
  if(!ref||ref.chapter<1||ref.chapter>books[ref.book][1])return null;
  const {book,chapter,first,last=first}=ref;
  if(first!==undefined&&(first<1||last<first||last>200))return null;
  const verses=first?'/'+Array.from({length:last-first+1},(_,i)=>first+i).join(','):'';
  return '#bible/'+get('bible-translation','rcv')+'/'+book+'/'+chapter+verses;
}

export function mountMessageNotes(parent,item,player){
  const panel=document.createElement('details');
  panel.className='panel recording-transcript';
  panel.innerHTML='<summary>Message notes</summary><div class="stack"></div>';
  parent.append(panel);
  const area=panel.querySelector('div');
  const key='message-outline:'+item.id;
  const latest=api('transcripts/'+item.id+'/outline').then(({body})=>{
    put(key,body);
    return body;
  }).catch(()=>get(key,''));
  let started=false;
  panel.ontoggle=async()=>{
    if(!panel.open||started)return;
    started=true;
    area.textContent='Opening notes…';
    const [published,books]=await Promise.all([latest,fetchJSON('assets/rcv/books.json').catch(()=>null),syncContent(kind).catch(()=>{})]);
    if(!panel.isConnected)return;
    const saved=contentRows(kind)[item.id];
    let expected=saved?.mutation??null;
    const outline=saved?.value?.outline??published;
    area.replaceChildren();
    const fields=[],parts=[item.title,'\n\n'];
    function field(root,blank,section){
      const input=document.createElement(blank?'input':'textarea');
      input.maxLength=blank?160:4000;
      input.placeholder=blank?'Your answer':'Your notes';
      input.setAttribute('aria-label',input.placeholder+' for section '+section+', field '+(fields.length+1));
      if(blank)input.style.cssText='width:12em;max-width:100%;border-bottom:2px solid currentColor';
      else input.rows=3;
      input.value=saved?.value?.fields[fields.length]??'';
      fields.push(input);
      parts.push(input);
      root.append(input);
    }
    if(outline!==published&&published){
      const update=document.createElement('p');
      update.textContent='The published outline has changed. Your answers stay with the original. Current outline: '+published;
      area.append(update);
    }
    for(const [index,section] of outline.split(/\n\s*\n/).entries()){
      const block=document.createElement('div');
      block.className='field';
      const prompt=document.createElement('div');
      prompt.style.whiteSpace='pre-wrap';
      for(const token of section.split(/(_{3,}|\[[^\]\n]{1,80}\])/g)){
        if(/^_{3,}$/.test(token)){field(prompt,true,index+1);continue;}
        parts.push(token);
        const label=token.slice(1,-1);
        if(token.startsWith('[')&&/^\d{1,4}:[0-5]\d$/.test(label)){
          const [m,s]=label.split(':').map(Number);
          const jump=document.createElement('button');
          jump.type='button';
          jump.className='button text-button';
          jump.textContent=label;
          jump.onclick=()=>player.openBookmark(item,m*60+s);
          prompt.append(jump);
        }else{
          const href=books&&token.startsWith('[')&&referenceLink(label,books);
          if(!href){prompt.append(token);continue;}
          const link=document.createElement('a');
          link.href=href;
          link.textContent=label;
          prompt.append(link);
        }
      }
      block.append(prompt);
      parts.push('\n');
      field(block,false,index+1);
      parts.push('\n\n');
      area.append(block);
    }
    const status=document.createElement('small');
    status.setAttribute('role','status');
    status.textContent=deviceAccountId?'Private notes sync with your account.':'Guest notes stay on this device.';
    area.append(status);
    area.oninput=()=>{
      const value={outline,fields:fields.map(input=>input.value)};
      if(JSON.stringify(value).length>40000){
        status.textContent='Not saved. Shorten your notes or export a copy.';
        return;
      }
      if(!saveContent(kind,item.id,value,{expected})){
        status.textContent='Could not save. Export your edits before reopening the recording.';
        return;
      }
      expected=contentRows(kind)[item.id].mutation;
      status.textContent='Saved on this device.';
    };
    const actions=document.createElement('div');
    actions.className='form-actions';
    area.append(actions);
    for(const share of navigator.share?[false,true]:[false]){
      const button=document.createElement('button');
      button.type='button';
      button.className='button outline';
      button.textContent=share?'Share notes':'Export notes';
      button.onclick=async()=>{
        const text=parts.map(part=>typeof part==='string'?part:part.value|| (part.tagName==='INPUT'?'___':'')).join('').trim();
        if(share){
          try{await navigator.share({title:item.title,text});}
          catch(error){if(error.name!=='AbortError')notice('Unable to share. Export a copy instead.');}
          return;
        }
        const link=document.createElement('a');
        link.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
        link.download=item.title+' notes.txt';
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      };
      actions.append(button);
    }
  };
}
