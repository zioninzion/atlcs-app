import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../worker/index.js';
import {dailyLimit,instantOf,tools} from '../worker/staff-assistant.js';
import {addDays,staffDay,weekStart} from '../public/staff-calc.js';
import {fakeClaude} from '../tools/fake-claude.mjs';

// The stand-in model plays a list of answers; `seen` holds what the Worker sent it.
let script=[],seen=[],server,base;
before(async()=>{
  server=fakeClaude(body=>{
    seen.push(body);
    const next=script.shift();
    return typeof next==='function'?next(body):next;
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
after(()=>server.close());
const say=(text,stop_reason='end_turn')=>({content:[{type:'text',text}],stop_reason});
const use=(...calls)=>({content:calls.map(([name,input])=>({type:'tool_use',id:'toolu_'+randomUUID().slice(0,8),name,input})),stop_reason:'tool_use'});
const results=body=>body.messages.at(-1).content.map(block=>({...JSON.parse(block.content),is_error:block.is_error}));

async function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for(const file of readdirSync('drizzle').filter(file=>file.endsWith('.sql')).sort())db.exec(readFileSync('drizzle/'+file,'utf8'));
  const prepare=(sql,values=[])=>({
    bind:(...args)=>prepare(sql,args),first:async()=>db.prepare(sql).get(...values)??null,
    all:async()=>({results:db.prepare(sql).all(...values),meta:{size_after:4096}}),
    run(){const query=db.prepare(sql);return query.columns().length?{results:query.all(...values)}:{meta:query.run(...values)};}
  });
  const adapter={prepare,batch:async queries=>{
    db.exec('BEGIN');
    try{const done=queries.map(query=>query.run());db.exec('COMMIT');return done;}catch(error){db.exec('ROLLBACK');throw error;}
  }};
  const people=Object.fromEntries(['admin','staff','other','member'].map((name,i)=>{
    const id=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,name+'@example.test','salt','hash');
    db.prepare("INSERT INTO profiles(user_id,name) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET name=excluded.name").run(id,'Fixture '+name);
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+3600000);
    if(i===0)db.prepare('INSERT INTO media_admins VALUES (?)').run(id);
    if(name==='staff'||name==='other')db.prepare('INSERT INTO account_roles VALUES (?,?)').run(id,'staff');
    return [name,{id,token}];
  }));
  const env={DB:adapter,ACS_SESSION_SECRET:'test-only',ANTHROPIC_API_KEY:'fake',ACS_ASK_TEST_URL:base};
  async function send(person,path,method='GET',body,extra={}){
    const answer=await worker.fetch(new Request('https://example.test/api/staff/'+path,{method,headers:{cookie:'acs_account='+people[person].token,...(body?{'content-type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined}),{...env,...extra},{waitUntil(){}});
    return {status:answer.status,value:await answer.json()};
  }
  const today=staffDay().date,sunday=addDays(today,-new Date(today+'T00:00:00Z').getUTCDay());
  assert.equal((await send('admin','setup','POST',{name:'Fixture term',start_date:sunday,weeks:4})).status,200);
  // Setup fills everyone's weeks from the standard template; these tests start empty.
  db.exec('DELETE FROM staff_entries');
  const me=(await send('staff','me')).value;
  const student=(await send('staff','students','POST',{name:'Sam Sample',email:'sam@example.test',phone:'4045550100',revision:0})).value;
  const ask=(person,text,answers,extra)=>{
    script=answers;seen=[];
    return send(person,'ask','POST',{messages:Array.isArray(text)?text:[{role:'user',text}],...extra});
  };
  return {db,people,send,ask,me,today,sunday,student,category:name=>me.categories.find(item=>item.name===name||item.code===name)};
}
// What the app does with a timesheet card.
async function save(app,person,card){
  if(card.kind!=='schedule')return app.send(person,card.path,card.method,card.body);
  const weeks=await Promise.all(card.body.weeks.map(async week=>({...week,revision:(await app.send(person,`weeks/${card.body.term_id}/${week.week}`)).value.revision})));
  return app.send(person,'entries/weeks','POST',{...card.body,weeks});
}

test('clock times in another zone become the right instant across a clock change',()=>{
  assert.equal(new Date(instantOf('2026-12-23',720,'America/New_York')).toISOString(),'2026-12-23T17:00:00.000Z');
  assert.equal(new Date(instantOf('2027-07-01',720,'America/New_York')).toISOString(),'2027-07-01T16:00:00.000Z');
  assert.equal(new Date(instantOf('2026-12-24',60,'Asia/Tokyo')).toISOString(),'2026-12-23T16:00:00.000Z');
});

test('Ask is for staff, says when it is not set up, and stops at the daily limit',async()=>{
  const app=await fixture();
  assert.equal((await app.send('member','ask')).status,403);
  assert.equal((await app.ask('member','Hi',[])).status,403);
  assert.deepEqual((await app.send('staff','ask')).value,{enabled:true});
  assert.deepEqual((await app.send('staff','ask','GET',undefined,{ANTHROPIC_API_KEY:undefined})).value,{enabled:false});
  assert.equal((await app.send('staff','ask','POST',{messages:[{role:'user',text:'Hi'}]},{ANTHROPIC_API_KEY:undefined})).status,503);
  for(const messages of [[],[{role:'assistant',text:'Hi'}],[{role:'user',text:'x'.repeat(2001)}],[{role:'system',text:'Hi'}],[{role:'user',text:'a'},{role:'user',text:'b'}]])
    assert.equal((await app.ask('staff',messages,[])).status,400);
  assert.equal(seen.length,0);
  const first=await app.ask('staff','Hi',[say('Hello.')]);
  assert.deepEqual(first.value,{text:'Hello.',cards:[],left:dailyLimit-1});
  app.db.prepare('UPDATE auth_attempts SET count=?').run(dailyLimit);
  assert.equal((await app.ask('staff','Hi',[])).status,429);
  assert.equal((await app.ask('other','Hi',[say('Hello.')])).status,200);
  // The row outlives the ten-minute cleanup until the staff day ends.
  assert.ok(app.db.prepare('SELECT min(window) AS w FROM auth_attempts').get().w>=Math.floor(Date.now()/600000));
});

test('requests use the documented shape and private fields never leave the app',async()=>{
  const app=await fixture();
  assert.equal((await app.send('staff','students/'+app.student.id+'/notes','POST',{body:'PRIVATE-NOTE',id:randomUUID(),revision:0})).status<300,true);
  const done=await app.ask('staff',[{role:'user',text:'one'},{role:'assistant',text:'two'},{role:'user',text:'Who is Sam?'}],
    [use(['find_students',{name:'sam'}],['get_student',{student_id:app.student.id}]),say('Sam.')]);
  assert.equal(done.status,200);
  const [body,second]=seen;
  assert.equal(body.model,'claude-opus-5-6');
  assert.equal(body.fallbacks,'default');
  assert.deepEqual(body.output_config,{effort:'medium'});
  assert.ok(!('thinking' in body)&&!('tool_choice' in body)&&!('temperature' in body));
  assert.deepEqual(body.tools.map(tool=>tool.name),tools.map(tool=>tool.name));
  assert.deepEqual(body.messages.map(message=>message.role),['user','assistant','user']);
  assert.deepEqual(second.messages.slice(0,3),body.messages);
  const [found,detail]=results(second);
  assert.equal(found.students[0].name,'Sam Sample');
  assert.equal(detail.name,'Sam Sample');
  const sent=JSON.stringify(seen);
  for(const secret of ['PRIVATE-NOTE','sam@example.test','4045550100','staff@example.test'])assert.ok(!sent.includes(secret),secret);
});

test('a new activity and a change are one card, and nothing is saved until it is confirmed',async()=>{
  const app=await fixture(),appointment=app.category('Appointment');
  const count=()=>app.db.prepare('SELECT count(*) AS n FROM staff_entries').get().n;
  const answer=await app.ask('staff','Lunch with Sam at noon and dinner after',[
    use(['prepare_activity',{title:'Lunch',category_id:appointment.id,date:app.today,start:'12:00',end:'13:00',student_ids:[app.student.id]}]),
    use(['prepare_activity',{title:'Late study',category_id:appointment.id,date:addDays(app.today,1),start:'01:00',end:'02:00',student_ids:[app.student.id]}]),
    body=>use(['prepare_activity_change',{activity_id:results(body)[0].activity_id,end:'02:30'}]),
    say('Ready.')
  ]);
  assert.equal(count(),0);
  const {cards}=answer.value;
  assert.equal(cards.length,1);
  assert.equal(cards[0].groups.length,2);
  assert.match(cards[0].groups[0][0],/^Add Lunch · .*12:00 PM – 1:00 PM$/);
  assert.match(cards[0].groups[1][0],/^Add Late study · .*1:00 AM – 2:30 AM$/);
  const [change]=cards[0].body.weeks[0].changes.filter(item=>item.title==='Late study');
  // 1 AM belongs to the staff day that began the morning before.
  assert.deepEqual([change.date,change.start_minute,change.end_minute],[app.today,1500,1590]);
  assert.equal((await save(app,'staff',cards[0])).status,200);
  assert.equal(count(),2);

  const lunch=app.db.prepare("SELECT id FROM staff_entries WHERE title='Lunch'").get().id;
  const moved=await app.ask('staff','Move lunch to 1',[use(['prepare_activity_change',{activity_id:lunch,start:'13:00',status:'done',add_note:'Talked'}]),say('Ready.')]);
  assert.match(moved.value.cards[0].groups[0].join('\n'),/When: .*1:00 PM – 2:00 PM\nStatus: planned → done\nAdd to note: Talked/);
  assert.equal((await save(app,'staff',moved.value.cards[0])).status,200);
  // The same card again no longer matches the activity.
  assert.equal((await save(app,'staff',moved.value.cards[0])).status,409);
  const row=app.db.prepare('SELECT start_minute,end_minute,status,note FROM staff_entries WHERE id=?').get(lunch);
  assert.deepEqual({...row},{start_minute:780,end_minute:840,status:'done',note:'Talked'});
  const overlap=await app.ask('staff','Coffee at 1:30',[use(['prepare_activity',{title:'Coffee',category_id:appointment.id,date:app.today,start:'13:30',end:'14:00',student_ids:[app.student.id]}]),say('Ready.')]);
  assert.match(overlap.value.cards[0].groups[0].at(-1),/^Overlaps Lunch/);
  const seenNote=await app.ask('staff','What is on today?',[use(['get_schedule',{from:app.today,to:app.today}]),say('Lunch.')]);
  assert.equal(seenNote.status,200);
  assert.ok(!JSON.stringify(seen).includes('Talked'));
});

test('moving to another week, other zones, locks and bad input',async()=>{
  const app=await fixture(),appointment=app.category('Appointment'),next=weekStart(app.me.term,2);
  const first=await app.ask('staff','Add',[use(['prepare_activity',{title:'Visit',category_id:appointment.id,date:app.today,start:'12:00',end:'13:00',student_ids:[app.student.id]}]),say('Ready.')]);
  await save(app,'staff',first.value.cards[0]);
  const id=app.db.prepare('SELECT id FROM staff_entries').get().id;
  const move=await app.ask('staff','Next week',[use(['prepare_activity_change',{activity_id:id,date:next}]),say('Ready.')]);
  assert.deepEqual(move.value.cards[0].body.weeks.map(week=>week.week),[1,2]);
  assert.equal(move.value.cards[0].groups.length,1);
  assert.equal((await save(app,'staff',move.value.cards[0])).status,200);
  assert.deepEqual(app.db.prepare('SELECT week,date,title FROM staff_entries').all().map(row=>({...row})),[{week:2,date:next,title:'Visit'}]);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM staff_entry_students').get().n,1);

  const tokyo=await app.ask('staff','Call',[use(['prepare_activity',{category_id:appointment.id,date:addDays(next,2),start:'09:00',end:'10:00',student_ids:[app.student.id]}]),say('Ready.')],{zone:'Asia/Tokyo'});
  const change=tokyo.value.cards[0].body.weeks[0].changes[0];
  assert.equal(instantOf(change.date,change.start_minute,'America/New_York'),instantOf(addDays(next,2),540,'Asia/Tokyo'));
  assert.match(tokyo.value.cards[0].groups[0][0],/9:00 AM – 10:00 AM/);

  await app.send('staff',`weeks/${app.me.term.id}/2/submit`,'POST',{revision:(await app.send('staff',`weeks/${app.me.term.id}/2`)).value.revision});
  const bad=await app.ask('staff','Try these',[use(
    ['prepare_activity_change',{activity_id:app.db.prepare('SELECT id FROM staff_entries').get().id,start:'14:00'}],
    ['prepare_activity',{category_id:appointment.id,date:app.today,start:'12:00',end:'13:00'}],
    ['prepare_activity',{category_id:appointment.id,date:app.today,start:'12:03',end:'13:00',student_ids:[app.student.id]}],
    ['prepare_activity',{category_id:appointment.id,date:addDays(app.sunday,60),start:'12:00',end:'13:00',student_ids:[app.student.id]}],
    ['prepare_activity',{category_id:randomUUID(),date:app.today,start:'12:00',end:'13:00'}],
    ['get_schedule',{from:app.today,to:addDays(app.today,40)}],['delete_everything',{}],['constructor',{}]
  ),say('None worked.')]);
  assert.ok(results(seen[1]).every(result=>result.is_error&&result.error));
  assert.match(results(seen[1])[0].error,/submitted/);
  assert.deepEqual(bad.value.cards,[]);
});

test('someone added to an activity can only change their own status',async()=>{
  const app=await fixture(),appointment=app.category('Appointment');
  const made=await app.ask('staff','With other',[use(['prepare_activity',{title:'Shared',category_id:appointment.id,date:app.today,start:'12:00',end:'13:00',student_ids:[app.student.id],staff_ids:[app.people.other.id]}]),say('Ready.')]);
  await save(app,'staff',made.value.cards[0]);
  const id=app.db.prepare('SELECT id FROM staff_entries').get().id;
  const answer=await app.ask('other','I was late',[use(['prepare_activity_change',{activity_id:id,start:'14:00'}],['prepare_activity_change',{activity_id:id,status:'tardy'}]),say('Ready.')]);
  assert.match(results(seen[1])[0].error,/organizes/);
  const [card]=answer.value.cards;
  assert.equal(card.kind,'status');
  assert.equal((await save(app,'other',card)).status,200);
  assert.equal(app.db.prepare('SELECT status FROM staff_entry_participants WHERE entry_id=?').get(id).status,'tardy');
});

test('to-dos, projects and their checklists are prepared as ordinary Team requests',async()=>{
  const app=await fixture(),{staff,other}=app.people;
  await app.send('admin','coord/years','PUT',{name:'This year',start_date:addDays(app.today,-30),end_date:addDays(app.today,300)});
  const answer=await app.ask('staff','Set these up',[use(['prepare_todo',{title:'Buy snacks',due_date:app.today}],
    ['prepare_project',{title:'Retreat',start_date:addDays(app.today,20),end_date:addDays(app.today,22),member_ids:[other.id]}]),say('Ready.')]);
  assert.equal(answer.value.cards.length,2,JSON.stringify(seen[1].messages.at(-1)));
  const [todo,project]=answer.value.cards;
  assert.equal(todo.body.due_at,instantOf(app.today,1020,'America/New_York'));
  const savedTodo=await save(app,'staff',todo),savedProject=await save(app,'staff',project);
  assert.deepEqual([savedTodo.status,savedProject.status],[201,201]);

  const more=await app.ask('staff','Update them',[use(['prepare_todo_change',{todo_id:savedTodo.value.id,done:true}],['prepare_todo_change',{todo_id:savedTodo.value.id,assignee_id:other.id}],
    ['prepare_project_change',{project_id:savedProject.value.id,stage:'planning',add_member_ids:[staff.id]}],
    ['prepare_project_todo',{project_id:savedProject.value.id,text:'Book cabins',due_date:addDays(app.today,3)}],
    ['prepare_project_todo',{project_id:savedProject.value.id,text:'Not on it',due_date:app.today,assignee_id:staff.id}],
    ['prepare_project_change',{project_id:savedProject.value.id,end_date:app.today}]),say('Ready.')]);
  const outcome=results(seen[1]);
  assert.deepEqual(outcome.map(result=>Boolean(result.is_error)),[false,true,false,false,true,true]);
  const cards=more.value.cards;
  assert.equal(cards.length,3);
  assert.deepEqual(cards[1].before,{revision:0,stage:'not_started',members:[{id:other.id}]});
  for(const card of cards)assert.ok((await save(app,'staff',card)).status<300,card.title);
  assert.equal(app.db.prepare('SELECT done FROM staff_todos').get().done,1);
  const row=app.db.prepare('SELECT stage,members_json FROM staff_coord_projects').get();
  assert.deepEqual([row.stage,JSON.parse(row.members_json).length],['planning',2]);
  const task=app.db.prepare('SELECT id,assignee_id FROM staff_coord_tasks').get();
  assert.equal(task.assignee_id,other.id);
  // Only the assigned person can complete it, and the lookup shows both kinds of to-do.
  await app.ask('staff','Done',[use(['prepare_todo_change',{todo_id:task.id,done:true}],['list_todos',{include_done:true}],['get_project',{project_id:savedProject.value.id}],['list_projects',{}],['get_today',{}],['get_team_schedule',{from:app.today,to:app.today}]),say('No.')]);
  const looked=results(seen[1]);
  assert.match(looked[0].error,/assigned person/);
  assert.equal(looked[1].total,2);
  assert.equal(looked[2].checklist[0].text,'Book cabins');
  assert.equal(looked[3].projects[0].stage,'Planning');
  assert.ok(looked.slice(1).every(result=>!result.is_error));
});

test('refusals, cut-off answers, long loops and service failures offer nothing to save',async()=>{
  const app=await fixture(),prepare=()=>use(['prepare_todo',{title:'Buy snacks',due_date:app.today}]);
  for(const last of [say('','refusal'),say('Half an ans','max_tokens')]){
    const answer=await app.ask('staff','Go',[prepare(),last]);
    assert.equal(answer.status,200);
    assert.deepEqual(answer.value.cards,[]);
    assert.ok(!answer.value.text.includes('Half'));
  }
  const loop=await app.ask('staff','Go',Array.from({length:20},prepare));
  assert.equal(seen.length,8);
  assert.deepEqual(loop.value.cards,[]);
  const logged=console.error;console.error=()=>{};
  try{
    for(const [status,expected] of [[401,503],[400,503],[429,503]])assert.equal((await app.ask('staff','Go',[{status},{status}])).status,expected);
  }finally{console.error=logged;}
  // A model that takes over after a refusal is not sent the first one's reasoning or tool calls.
  await app.ask('staff','Go',[{content:[{type:'thinking',thinking:'',signature:'s'},{type:'fallback',from:{model:'a'},to:{model:'b'}},...prepare().content],stop_reason:'tool_use'},say('Ready.')]);
  assert.deepEqual(seen[1].messages[1].content.map(block=>block.type),['fallback','tool_use']);
});
