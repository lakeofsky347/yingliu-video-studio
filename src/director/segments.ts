import type {DirectorPlan} from './contracts.ts';

// Only absorb floating-point noise at a boundary, never a fraction of a frame.
function nearInteger(value:number) {
  const nearest=Math.round(value);
  return Math.abs(value-nearest)<=4*Number.EPSILON*Math.max(1,value)?nearest:value;
}

/** Pure planning for a validated director plan. All ranges are global and half-open. */
export function planSegments(plan:DirectorPlan,fps:{num:number;den:number},maxSegmentSeconds:number,allowedSeconds?:readonly number[]) {
  if(!Number.isInteger(maxSegmentSeconds)||maxSegmentSeconds<2||maxSegmentSeconds>45)
    throw new Error('maxSegmentSeconds 必须是 2–45 之间的整数秒');
  if(!Number.isSafeInteger(fps.num)||!Number.isSafeInteger(fps.den)||fps.num<=0||fps.den<=0||fps.num/fps.den>120)
    throw new Error('工程帧率 FPS 的分子和分母须为正整数，且帧率不能超过 120');
  const n=plan.shots.length;
  if(!n)throw new Error('导演计划至少需要一个镜头');

  // Compensated prefix sums keep decimal shot lengths stable across a long plan.
  const seconds=[0],frames=[0];
  let sum=0,correction=0;
  for(const [i,shot] of plan.shots.entries()){
    const duration=shot.durationSeconds;
    if(!Number.isFinite(duration)||duration<=0||duration>maxSegmentSeconds)
      throw new Error(`镜头 ${shot.shotId} 时长为 ${duration} 秒，须大于 0 且不能超过分段上限 ${maxSegmentSeconds} 秒`);
    const increment=duration-correction, next=sum+increment;
    correction=(next-sum)-increment;
    sum=next;
    const end=nearInteger(sum);
    // Round once per absolute boundary, including exact half-frame ties.
    const frame=Math.round(nearInteger(2*end*fps.num/fps.den)/2);
    if(frame<=frames[i])throw new Error(`镜头 ${shot.shotId} 在当前帧率下不足一帧，无法保留该镜头`);
    seconds.push(end);
    frames.push(frame);
  }
  const totalSeconds=seconds[n],totalFrames=frames[n];
  if(!Number.isInteger(totalSeconds))throw new Error(`镜头总时长 ${totalSeconds} 秒不是整秒，无法按原时长分段`);
  if(plan.targetSeconds!==undefined&&nearInteger(plan.targetSeconds)!==totalSeconds)
    throw new Error(`镜头总时长 ${totalSeconds} 秒与计划目标 ${plan.targetSeconds} 秒不一致，请先核对时长`);

  // A valid cut must lie on a whole second measured from the start of the film.
  // Minimize the number of remaining requests. On ties keep the later cut.
  const count=Array<number>(n+1).fill(Infinity),cut=Array<number>(n);
  count[n]=0;
  for(let i=n-1;i>=0;i--){
    if(!Number.isInteger(seconds[i]))continue;
    for(let j=i+1;j<=n;j++){
      const duration=seconds[j]-seconds[i];
      if(duration>maxSegmentSeconds)break;
      if(duration<2||!Number.isFinite(count[j])||allowedSeconds&&!allowedSeconds.includes(duration))continue;
      if(1+count[j]<=count[i]){
        count[i]=1+count[j];
        cut[i]=j;
      }
    }
  }
  if(!Number.isFinite(count[0]))
    throw new Error(`无法沿镜头边界将 ${totalSeconds} 秒分成每段 ${allowedSeconds?.join('/')??`2–${maxSegmentSeconds}`} 整秒，请调整镜头时长或分段上限`);

  const range=(i:number,j:number)=>({startSeconds:seconds[i],endSeconds:seconds[j],startFrame:frames[i],endFrame:frames[j]});
  const segments=[],shots=[];
  for(let i=0;i<n;i=cut[i]){
    const j=cut[i],durationFrames=frames[j]-frames[i];
    segments.push({
      ...range(i,j),durationSeconds:seconds[j]-seconds[i],durationFrames,
      shots:plan.shots.slice(i,j).map(({shotId},k)=>({shotId,...range(i+k,i+k+1)})),
    });
    const label=j===i+1?`${j}`:`${i+1}–${j}`;
    shots.push({title:`第 ${segments.length} 段（镜头 ${label}）`,durationFrames});
  }
  return {totalSeconds,totalFrames,segments,shots};
}
