// Exercise the real app with isolated storage and a controllable clock. No Google account required.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const source = file => readFileSync(join(__dirname, '..', file), 'utf8');
const main = source('index.html').split('<script>')[1].split('</script>')[0];

function openApp(data=new Map()) {
  let clock=Date.UTC(2026,4,10,12);
  const dom={app:{},nav:{},driveNotice:{}};
  const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const ctx=vm.createContext({
    localStorage:storage,sessionStorage:storage,navigator:{},location:{protocol:'file:'},
    Date:class extends Date {constructor(...args){super(...(args.length?args:[clock]))} static now(){return clock}},
    document:{getElementById:k=>dom[k]||null,createElement:()=>({remove(){}}),
      addEventListener(){},body:{append(){}},querySelectorAll:()=>[],querySelector:()=>null},
    window:{addEventListener(){},scrollTo(){}},setInterval(){},setTimeout(){},clearTimeout(){},
    confirm:()=>true, FormData:class {constructor(fields){this.fields=fields}get(k){return this.fields[k]??null}},
    form:{name:'Extra press',muscle:'Chest',count:'2',min:'8',max:'12',equipment:'Dumbbell'},
    event:{preventDefault(){}}
  });
  const run=code=>vm.runInContext(code,ctx);
  run(source('nutrition.js'));run(main);
  run("changeGymChoice('Speedflex')");
  return {run,dom,ctx,data,advance:seconds=>{clock+=seconds*1000},view:()=>dom.app.innerHTML,
    submit:(fields={})=>{ctx.event.target={...ctx.form,...fields};run('addSessionExercise(event)')}};
}

function history(p) {
  // The most recent record is a different machine. The record on the same workout day is at a different gym.
  p.run(`
    const mainDay=db.plans[0];
    const planned=mainDay.exercises[0];
    planned.equipment='Machine (plate-loaded)';
    function log(id,gym,kg,equipment,plan=mainDay) {
      db.history.push({id:'w'+id, date:'2026-05-0'+id, name:plan.name, planId:plan.id,
        gym,exercises:[{...planned,equipment,sets:[{kg,reps:10,done:true,rir:2}]}]});
    }
    log(1,'Speedflex',42,'Machine (plate-loaded)',db.plans[2]);
    log(2,'Hacettepe Atletik',90,'Machine (plate-loaded)');
    log(3,'Speedflex',61,'Machine (selectorized)');
  `);
}

test('previous sets, advice and best use the active gym and equipment together',()=>{
  const p=openApp();history(p);
  p.run('start(mainDay.id)');
  assert.equal(p.run('db.active.exercises[0].sets[0].kg'),42);
  assert.match(p.run('previousSetCell(db.active.exercises[0],0)'),/42 × 10/);
  const panel=p.run('comparisonPanel(db.active.exercises[0])');
  assert.match(panel,/Speedflex/);assert.match(panel,/Machine \(plate-loaded\)/);
  assert.match(panel,/Hacettepe Atletik/);
  assert.equal(p.run('personalBest(planned.name,planned.equipment,db.active.gym).kg'),42);
});

test('a new location displays other records without silently filling in their weights',()=>{
  const p=openApp();history(p);
  p.run("changeGymChoice('Other'); changeOtherGym('Gym C');start(mainDay.id)");
  assert.equal(p.run('db.active.exercises[0].sets[0].kg'),'');
  assert.match(p.run('comparisonPanel(db.active.exercises[0])'),/Hacettepe Atletik/);
  assert.match(p.run('advice(db.active.exercises[0])'),/comfortable/);
});

test('changing location updates untouched suggestions and preserves checked sets, edits and notes',()=>{
  const p=openApp();history(p);
  p.run("changeGymChoice('Hacettepe Atletik');start(mainDay.id);changeGymChoice('Speedflex',true)");
  assert.equal(p.run('db.active.exercises[0].sets[0].kg'),42);
  p.run("setVal(0,0,'kg','44');check(0,0);setVal(0,1,'kg','40');db.active.exercises[0].notes='Keep';changeGymChoice('Hacettepe Atletik',true)");
  assert.equal(p.run('db.active.exercises[0].sets[0].kg'),44);
  assert.equal(p.run('db.active.exercises[0].sets[0].done'),true);
  assert.equal(p.run('db.active.exercises[0].sets[1].kg'),40);
  assert.equal(p.run('db.active.exercises[0].notes'),'Keep');
  assert.equal(p.run('db.active.exercises[0].sets[2].kg'),90);
});

test('an optional equipment choice follows the gym without editing the programme',()=>{
  const p=openApp();history(p);
  p.run("delete planned.equipment;start(mainDay.id)");
  assert.equal(p.run('equipmentOf(db.active.exercises[0])'),'Machine (selectorized)');
  assert.equal(p.run('db.active.exercises[0].sets[0].kg'),61);
  p.run("changeGymChoice('Hacettepe Atletik',true)");
  assert.equal(p.run('equipmentOf(db.active.exercises[0])'),'Machine (plate-loaded)');
  assert.equal(p.run('db.active.exercises[0].sets[0].kg'),90);
  assert.equal(p.run('equipmentOf(planned)'),'');
  p.run("setSessionEquipment(0,'Cable');changeGymChoice('Speedflex',true)");
  assert.equal(p.run('equipmentOf(db.active.exercises[0])'),'Cable');
});

test('progress filters same exercise and equipment by gym including unknown older locations',()=>{
  const p=openApp();history(p);
  p.run("log(4,undefined,101,planned.equipment);go('Progress');selectedProgressGym='Speedflex';render()");
  const chart=p.view().split('Heaviest recorded working set')[1].split('<h3>Workout history')[0];
  assert.match(chart,/42 kg/);assert.doesNotMatch(chart,/(90|101|61) kg/);
  assert.match(p.view(),/All locations/);
  assert.match(p.view(),/Location not recorded/);
});

test('the library filters by equipment and keeps both leg curl variants available',()=>{
  const p=openApp();history(p);
  assert.equal(p.run("exerciseMatches('bench press','','Dumbbell').some(e=>e.name==='Barbell Bench Press')"),false);
  assert.equal(p.run("exerciseMatches('bench press','','Dumbbell').some(e=>e.name==='Dumbbell Bench Press')"),true);
  assert.equal(p.run("exerciseMatches('leg curl','Legs','Machine').filter(e=>['Seated Leg Curl','Lying Leg Curl'].includes(e.name)).length"),2);
  assert.ok(p.run("exerciseMatches('hip thrust','','Machine (selectorized)').some(e=>e.name==='Hip Thrust')"));
});

test('switching the curl position preserves logged sets and leaves the generic plan unchanged',()=>{
  const p=openApp();
  p.run('start(db.plans[1].id)');
  assert.match(p.view(),/Leg curl position/);
  p.run("setVal(1,0,'kg','25');setVal(1,0,'reps','12');check(1,0);setSessionCurl(1,'Seated Leg Curl')");
  assert.equal(p.run('db.active.exercises[1].sets[0].done'),true);
  assert.equal(p.run('db.plans[1].exercises[1].name'),'Leg Curl');
  p.run("finish()");
  assert.equal(p.run("exerciseRecords('Seated Leg Curl').length"),1);
  assert.equal(p.run("exerciseRecords('Lying Leg Curl').length"),0);
  assert.equal(p.run("exerciseRecords('Leg Curl').length"),0);
});

test('indoor and outdoor walking are distinct choices before starting a workout',()=>{
  const p=openApp();
  assert.match(p.view(),/Indoor walking/);
  assert.match(p.view(),/Outdoor walking/);
  assert.match(p.view(),/>Start cardio</);
  p.run("changeGymChoice('Outdoors');changeCardioType('Outdoor walking');startCardioOnly()");
  assert.equal(p.run('db.active.gym'),'Outdoors');
  assert.equal(p.run('db.active.timing.running.type'),'Outdoor walking');
  p.advance(120);p.run('finish()');
  assert.equal(p.run('db.history[0].timing.cardioSeconds'),120);
  assert.equal(p.run('db.history[0].timing.totalSeconds'),120);
});

test('a separate cardio start immediately starts the selected timer and survives reopening',()=>{
  const p=openApp();
  p.run("changeCardioType('Stationary bike');startCardioOnly()");
  assert.equal(p.run('db.active.timing.running?.type'),'Stationary bike');
  const q=openApp(p.data);
  q.advance(65);q.run('stopCardioTimer()');q.advance(15);q.run('finish()');
  assert.equal(q.run('db.history[0].timing.cardioSeconds'),65);
  assert.equal(q.run('db.history[0].timing.nonCardioSeconds'),15);
});

test('strength days start without cardio and the gym timer can be removed independently',()=>{
  const p=openApp();
  p.run("start(db.plans[0].id)");
  assert.equal(p.run('db.active.timing.running'),null);
  p.run("startCardioTimer()");p.advance(45);
  p.run("stopCardioTimer();cancelWorkoutTiming();finish()");
  assert.equal(p.run('db.history[0].timing.totalSeconds'),null);
  assert.equal(p.run('db.history[0].timing.cardioSeconds'),45);
});

test('saved duration can be removed directly, keeping both sets and logged cardio',()=>{
  const p=openApp();
  p.run("start(db.plans[0].id);setVal(0,0,'kg','40');setVal(0,0,'reps','8');check(0,0);startCardioTimer()");
  p.advance(60);p.run('finish()');
  assert.match(p.view(),/Remove duration/);
  p.ctx.confirm=()=>false;p.run('removeSavedDuration(0)');
  assert.equal(p.run('db.history[0].timing.totalSeconds'),60);
  p.ctx.confirm=()=>true;p.run('removeSavedDuration(0)');
  const q=openApp(p.data);
  assert.equal(q.run('db.history[0].timing.totalSeconds'),null);
  assert.equal(q.run('db.history[0].timing.nonCardioSeconds'),null);
  assert.equal(q.run('db.history[0].timing.cardioSeconds'),60);
  assert.equal(q.run('db.history[0].exercises[0].sets[0].kg'),40);
  assert.ok(q.run('valid(db)'));
});

test('adding an exercise is possible during a cardio session without resetting either clock',()=>{
  const p=openApp();
  p.run("startCardioOnly()");
  assert.match(p.view(),/Add exercise/);
  p.advance(30);p.submit();p.advance(30);
  assert.equal(p.run('db.active.exercises[0].name'),'Extra press');
  assert.equal(p.run('cardioSeconds(db.active.timing)'),60);
  p.run("setVal(0,0,'kg','7');setVal(0,0,'reps','12');check(0,0);finish()");
  assert.ok(p.run('valid(db)'));
  assert.equal(p.run('db.history[0].cardioOnly'),false);
  assert.equal(p.run('db.history[0].timing.cardioSeconds'),60);
});

test('adding never replaces exercise zero and keeps the addition through a plan refresh',()=>{
  const p=openApp();p.run("start(db.plans[0].id)");
  const n=p.run('db.active.exercises.length');
  p.submit();
  assert.equal(p.run('db.active.exercises.length'),n+1);
  assert.equal(p.run('db.active.exercises[0].name'),'Hip Thrust');
  p.run('applyActivePlan()');
  const q=openApp(p.data);
  assert.equal(q.run('db.active.exercises.at(-1).name'),'Extra press');
  assert.equal(q.run('db.plans[0].exercises.length'),n);
});

test('a swap cannot overwrite completed sets and an invalid exercise is rejected',()=>{
  const p=openApp();
  p.run("start(db.plans[0].id);setVal(0,0,'kg','40');setVal(0,0,'reps','8');check(0,0)");
  p.submit({replace:'0'});
  p.submit({replace:'',min:'20',max:'10'});
  assert.equal(p.run('db.active.exercises[0].name'),'Hip Thrust');
  assert.equal(p.run('db.active.exercises.length'),p.run('db.plans[0].exercises.length'));
});

test('a manual indoor walk saves the entered time without a running gym timer',()=>{
  const p=openApp();
  p.run("changeGymChoice('Home');changeCardioType('Indoor walking');startCardioOnly(true)");
  assert.equal(p.run('db.active.timing.running'),null);
  p.dom.cardioMinutes={value:'22.5'};
  p.run('addManualCardio();finish()');
  const q=openApp(p.data);
  assert.equal(q.run('db.history[0].timing.totalSeconds'),null);
  assert.equal(q.run('db.history[0].timing.cardioSeconds'),1350);
  assert.equal(q.run('db.history[0].timing.cardio[0].type'),'Indoor walking');
  assert.equal(q.run('db.history[0].gym'),'Home');
});

test('invalid custom cardio cannot open a workout and double starts keep the original clock',()=>{
  const p=openApp();
  p.run("changeCardioType('Other');startCardioOnly()");
  assert.equal(p.run('db.active'),null);
  p.dom.cardioCustom={value:'Park circuit'};
  p.run('startCardioOnly()');p.advance(35);p.run('startCardioOnly();startCardioTimer();finish()');
  assert.equal(p.run('db.history[0].timing.cardio[0].type'),'Park circuit');
  assert.equal(p.run('db.history[0].timing.cardioSeconds'),35);
});

test('a saved generic leg curl can be corrected without reclassifying other sessions or the plan',()=>{
  const p=openApp();
  p.run("start(db.plans[1].id);setVal(1,0,'kg','30');setVal(1,0,'reps','10');check(1,0)");
  p.advance(120);
  p.run('finish()');
  assert.match(p.run('historyEditor(db.history[0])'),/name="curl-0"/);
  const id=p.run('db.history[0].id');
  p.ctx.event.target={'curl-0':'Lying Leg Curl','equipment-0':'Machine','kg-0-0':'30','reps-0-0':'0',minutes:'2'};
  p.run('saveHistoryEdit(event,0)');
  assert.equal(p.run('db.history[0].exercises[0].name'),'Leg Curl');
  p.ctx.event.target['reps-0-0']='10';
  p.run('saveHistoryEdit(event,0)');
  const q=openApp(p.data);
  assert.equal(q.run('db.history[0].id'),id);
  assert.equal(q.run("exerciseRecords('Lying Leg Curl',null,'Machine','Speedflex')[0].sets[0].kg"),30);
  assert.equal(q.run('db.plans[1].exercises[1].name'),'Leg Curl');
  assert.equal(q.run('db.history[0].timing.totalSeconds'),120);
  assert.ok(q.run('valid(db)'));
});

test('selecting seated or lying in Plan persists to Train and later workouts',()=>{
  const p=openApp();
  p.run("selectedPlan=db.plans[1].id;go('Plan');setPlanCurl(1,'Lying Leg Curl');setPlanEquipment(1,'Machine')");
  const q=openApp(p.data);
  q.run("start(db.plans[1].id)");
  assert.equal(q.run('db.active.exercises[1].name'),'Lying Leg Curl');
  assert.equal(q.run('db.active.exercises[1].equipment'),'Machine');
  q.run("setSessionCurl(1,'Seated Leg Curl')");
  assert.equal(q.run('db.plans[1].exercises[1].name'),'Lying Leg Curl');
});

test('changing equipment updates only untouched sets and keeps later additions and notes',()=>{
  const p=openApp();history(p);p.run('start(mainDay.id)');
  p.run("check(0,0);setVal(0,1,'reps','9');db.active.exercises[0].notes='Keep';addSet(0);setSessionEquipment(0,'Machine (selectorized)')");
  assert.equal(p.run('db.active.exercises[0].sets[0].kg'),42);
  assert.equal(p.run('db.active.exercises[0].sets[0].done'),true);
  assert.equal(p.run('db.active.exercises[0].sets[1].reps'),9);
  assert.equal(p.run('db.active.exercises[0].sets[2].kg'),61);
  assert.equal(p.run('db.active.exercises[0].sets.length'),p.run('planned.count+1'));
  assert.equal(p.run('db.active.exercises[0].notes'),'Keep');
});

test('a later matching record is preferred even if an older session is imported last',()=>{
  const p=openApp();history(p);
  p.run("log(4,'  SPEEDFLEX ',47,planned.equipment,db.plans[2]);db.history.reverse();start(mainDay.id)");
  assert.equal(p.run('db.active.exercises[0].sets[0].kg'),47);
  assert.equal(p.run('previousComparison(planned.name,db.active,planned.equipment).reference.date'),'2026-05-04');
});

test('the session form adds by default and a separate swap preserves the session-only addition',()=>{
  const p=openApp();p.run('start(db.plans[0].id)');
  const form=p.run('sessionEditor()');
  assert.match(form,/Add to this workout/);assert.doesNotMatch(form,/name="replace"/);
  const index=p.run('db.active.exercises.length');
  p.submit();
  p.submit({name:'Another extra press',replace:String(index)});
  p.run('applyActivePlan()');
  assert.equal(p.run('db.active.exercises.at(-1).name'),'Another extra press');
  assert.equal(p.run('db.active.exercises.length'),index+1);
  assert.equal(p.run('db.plans[0].exercises.length'),index);
});

test('equipment from history at a different gym cannot become a local filter match',()=>{
  const p=openApp();
  p.run(`db.history.push({id:'past',gym:'Gym B',date:'2026-05-02',name:'Workout',
    exercises:[{name:'My press',muscle:'Chest',equipment:'Cable',sets:[{kg:10,reps:8,done:true}]}]})`);
  assert.equal(p.run("exerciseMatches('My press','','Cable').length"),0);
  p.run("changeGymChoice('Other');changeOtherGym('Gym B')");
  assert.equal(p.run("exerciseMatches('My press','','Cable').length"),1);
});

test('choosing a search result keeps a specific local machine or applies an explicit filter',()=>{
  const p=openApp();history(p);p.run("start(mainDay.id)");
  const fields={name:{},muscle:{options:[{value:'Legs'}]},equipment:{}};
  const toggle={setAttribute(){}},filter={value:'Machine'},panel={},count={},results={};
  const picker={querySelector:sel=>({'[data-equipment-filter]':filter,button:toggle,'.exercise-picker-panel':panel})[sel]};
  panel.querySelector=sel=>({'[data-equipment-filter]':filter,'[data-library-count]':count,
    '[data-library-results]':results,input:{value:'Hip Thrust'},select:{value:''}})[sel];
  p.ctx.pickerPanel=panel;
  p.ctx.choice={dataset:{exercise:'Hip Thrust'},closest:sel=>sel==='form'?{elements:{namedItem:name=>fields[name]}}:picker};
  p.run('renderExercisePicker(pickerPanel);pickLibraryExercise(choice)');
  assert.match(results.innerHTML,/Last at Speedflex/);
  assert.equal(fields.name.value,'Hip Thrust');
  assert.equal(fields.equipment.value,'Machine (selectorized)');
  assert.equal(panel.hidden,true);
  filter.value='Machine (plate-loaded)';
  p.run('pickLibraryExercise(choice)');
  assert.equal(fields.equipment.value,'Machine (plate-loaded)');
  p.submit({name:fields.name.value,equipment:fields.equipment.value});
  assert.equal(p.run('db.active.exercises.at(-1).sets[0].kg'),42);
});
