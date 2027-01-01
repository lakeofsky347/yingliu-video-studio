import test from 'node:test';
import assert from 'node:assert/strict';
import {DIRECTOR_RULESET_VERSION,validateDirectorPlan,type DirectorPlan} from '../src/director/index.ts';
import {planSegments} from '../src/director/segments.ts';

const fps={num:24,den:1};
function plan(durations:number[]):DirectorPlan {
  const checked=validateDirectorPlan({
    version:1,ruleSetVersion:DIRECTOR_RULESET_VERSION,filmKind:'general',
    characters:[],storyBeats:[],worldLayouts:[],identityMap:[],
    shots:durations.map((durationSeconds,i)=>({
      shotId:`leaf-${i+1}`,title:`叶片 ${i+1}`,visualPrompt:'一片银杏叶滑过水面',durationSeconds,
      narration:'',audioStrategy:'silent',performance:[],dialogue:[],events:[],references:[],acceptance:[],
    })),
  });
  assert.ok(checked.plan,checked.errors.join('\n'));
  return checked.plan;
}

test('model-specific segment lengths preserve whole shots or fail without rounding',()=>{
  assert.deepEqual(planSegments(plan([4,2,4]),fps,8,[4,6,8]).segments.map(s=>s.durationSeconds),[6,4]);
  assert.throws(()=>planSegments(plan([5,5]),fps,8,[4,6,8]),/4\/6\/8/);
});

test('九镜按原顺序组成两个 15 秒请求，保留半秒切点和完整镜头映射',()=>{
  const input=plan([4,3,4,2.5,1.5,4,4,3.5,3.5]);
  input.targetSeconds=30;
  const before=structuredClone(input);
  const result=planSegments(input,fps,15);
  assert.deepEqual(input,before);
  assert.equal(result.totalSeconds,30);
  assert.equal(result.totalFrames,720);
  assert.deepEqual(result.segments.map(({shots,...range})=>[shots.length,range]),[
    [5,{startSeconds:0,endSeconds:15,durationSeconds:15,startFrame:0,endFrame:360,durationFrames:360}],
    [4,{startSeconds:15,endSeconds:30,durationSeconds:15,startFrame:360,endFrame:720,durationFrames:360}],
  ]);
  const boundaries=[0,4,7,11,13.5,15,19,23,26.5,30];
  assert.deepEqual(result.segments.flatMap(s=>s.shots),input.shots.map(({shotId},i)=>({
    shotId,startSeconds:boundaries[i],endSeconds:boundaries[i+1],
    startFrame:24*boundaries[i],endFrame:24*boundaries[i+1],
  })));
  assert.equal(result.shots.length,2);
  for(const shot of result.shots){
    assert.deepEqual(Object.keys(shot).sort(),['durationFrames','title']);
    assert.ok(shot.title.trim());
    assert.equal(shot.durationFrames,360);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(result)),result);
  assert.ok(!JSON.stringify(result).includes(input.shots[0].visualPrompt));
});

test('避免贪心留下 1 秒尾段，最少段数相同则优先让前段更长',()=>{
  const split=(durations:number[])=>planSegments(plan(durations),fps,5).segments.map(s=>s.durationSeconds);
  assert.deepEqual(split([3,2,1]),[3,3]);
  assert.deepEqual(split([3,2,3]),[5,3]);
  assert.deepEqual(split([1.5,0.5,1.5,0.5]),[4]);
});

test('非整数帧率和小数镜头按全片累计边界取整，不逐段或逐镜累积误差',()=>{
  const result=planSegments(plan([15,15]),{num:30000,den:1001},15);
  assert.equal(result.totalFrames,899);
  assert.deepEqual(result.shots.map(s=>s.durationFrames),[450,449]);
  assert.equal(result.segments[1].shots[0].startFrame,450);
  const short=planSegments(plan(Array(20).fill(0.1)),fps,2);
  assert.equal(short.totalSeconds,2);
  assert.equal(short.totalFrames,48);
  assert.deepEqual(short.segments[0].shots.map(s=>s.endFrame),Array.from({length:20},(_,i)=>Math.round((i+1)*24/10)));
});

test('不可行时拒绝改写时长、截断镜头或补帧',()=>{
  assert.throws(()=>planSegments(plan([4.5]),fps,5),/总时长.*整秒/);
  assert.throws(()=>planSegments(plan([2.000001]),fps,5),/整秒/);
  assert.throws(()=>planSegments(plan([3.5,3.5]),fps,5),/镜头边界/);
  assert.throws(()=>planSegments(plan([1]),fps,5),/2–5/);
  assert.throws(()=>planSegments(plan([6]),fps,5),/leaf-1.*上限/);
  assert.throws(()=>planSegments(plan([0.01,1.99]),fps,5),/leaf-1.*一帧/);
  assert.throws(()=>planSegments({...plan([4]),targetSeconds:5},fps,5),/目标/);
});

test('分段上限为 2 到 45 的整数，使用工程帧率限制',()=>{
  assert.equal(planSegments(plan([45]),fps,45).totalFrames,1080);
  for(const max of [1,2.5,46,NaN,Infinity])assert.throws(()=>planSegments(plan([2]),fps,max),/maxSegmentSeconds/);
  for(const bad of [{num:0,den:1},{num:24,den:0},{num:24.5,den:1},{num:121,den:1}])
    assert.throws(()=>planSegments(plan([2]),bad,15),/FPS/);
});
