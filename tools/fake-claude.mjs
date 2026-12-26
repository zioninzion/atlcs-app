// Stands in for the Claude API in browser fixtures: it answers a few set phrases with the tool calls Claude would make,
// so the whole of Ask (lookups, cards, saving, undo) runs without a key or a network.
//   node tools/fake-claude.mjs <port>, then ACS_ASK_TEST_URL=http://localhost:<port> ANTHROPIC_API_KEY=fake npm run preview
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';

const say=text=>({content:[{type:'text',text}],stop_reason:'end_turn'});
const call=(...calls)=>({content:calls.map(([name,input],i)=>({type:'tool_use',id:'toolu_'+Date.now()+'_'+i,name,input})),stop_reason:'tool_use'});

export function reply({system,messages}){
  const context=system.map(block=>block.text).join('\n');
  const today=/Now: .*?(\d{4}-\d{2}-\d{2})/.exec(context)[1],id=name=>new RegExp('^'+name+'(?: \\[can have students\\])?: ([a-f0-9-]{36})$','m').exec(context)?.[1];
  const start=messages.findLastIndex(message=>message.role==='user'&&typeof message.content==='string');
  const asked=messages[start].content.toLowerCase();
  const results=messages.slice(start+1).filter(message=>message.role==='user').map(message=>message.content.map(block=>JSON.parse(block.content)));
  const last=results.at(-1)?.[0];
  if(last?.error)return say('That did not work: '+last.error);
  if(asked.includes('slow'))return say('Here is a slow answer.');
  if(asked.includes('lunch')){
    if(!results.length)return call(['find_students',{name:'Sample'}]);
    if(results.length===1)return call(['prepare_activity',{title:'Lunch',category_id:id('Appointment'),date:today,start:'12:00',end:'13:00',student_ids:[last.students[0].id]}]);
    return say('Lunch with ['+results[0][0].students[0].name+']('+results[0][0].students[0].link+') is ready to confirm.');
  }
  if(asked.includes('to-do'))return results.length?say('The to-do is ready to confirm.'):call(['prepare_todo',{title:'Buy snacks',due_date:today}]);
  if(asked.includes('ready')){
    if(!results.length)return call(['list_projects',{}]);
    if(results.length===1)return call(['prepare_project_change',{project_id:last.projects[0].id,stage:'ready'}]);
    return say('The stage change is ready to confirm.');
  }
  if(asked.includes('find')){
    if(!results.length)return call(['search_library',{query:'packing'}]);
    return say(last.files.length?'- ['+last.files[0].name+']('+last.files[0].link+')':'No files match.');
  }
  if(!results.length)return call(['get_schedule',{from:today,to:today}]);
  return say(last.activities.length?'You have:\n'+last.activities.map(item=>'- '+(item.title??item.category)+', '+item.when).join('\n'):'Nothing is scheduled.');
}

export function fakeClaude(answer=reply){
  return createServer(async(request,response)=>{
    let body='';
    for await(const chunk of request)body+=chunk;
    let status=200,value;
    try{
      const result=await answer(JSON.parse(body));
      status=result.status??200;
      value=status===200?{id:'msg_fake',type:'message',role:'assistant',model:'claude-opus-5-6',stop_sequence:null,usage:{input_tokens:1,output_tokens:1},...result}:
        {type:'error',error:{type:'api_error',message:'Fixture error'}};
    }catch(error){status=400;value={type:'error',error:{type:'invalid_request_error',message:error.message}};}
    response.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(value));
  });
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href)fakeClaude().listen(Number(process.argv[2]),'127.0.0.1');
