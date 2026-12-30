import test from 'node:test';
import assert from 'node:assert/strict';
import { momo, KINDS } from '../../../tools/js/games/momo.js';
import { SIDE, END, BALL, SUNBALL_COURTS } from '../../../tools/js/games/sunball-courts.js';
import { advanceBall, SunField, TICK, looseBall, PULSE } from '../../../tools/js/games/sunball-physics.js';
import { CHARGE, HOLD } from '../../../tools/js/games/sunball.js';
import { courtFit } from '../../../tools/js/games/sunball-view.js';

const make=(level=0,starter='glimmo')=>momo.create(level,{starter,cup:'momo-sunball'});
function step(s,n){for(let i=0;i<n&&!s.result;i++)s.update(1/60);}
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-8,x+' != '+y);
function field(...obstacles){return new SunField({net:{width:5,travel:0,rate:1},obstacles});}
function flight(f,part,steps=1){
  const b=Object.assign(looseBall(),part);
  for(let i=1;i<=steps;i++){
    f.update(TICK*i,TICK);
    const goal=advanceBall(b,f,TICK);
    if(goal)return {b,goal};
  }
  return {b,goal:0};
}

test('all 44 pitches have independent rosters and working goal geometry',()=>{
  assert.equal(SUNBALL_COURTS.length,44);
  assert.equal(new Set(SUNBALL_COURTS.map(c=>c.name)).size,44);
  for(const [index,c] of SUNBALL_COURTS.entries()){
    const s=make(index),m=s.match;
    assert.equal(s.L,c);
    assert.equal(c.world,Math.floor(index/11));
    assert.equal(c.boss,index%11===10);
    assert.ok(c.net.width/2+c.net.travel<=SIDE);
    assert.ok(c.time>c.par);
    assert.ok(m.field.portals.length===0||m.field.portals.length===2);
    assert.ok(!s.gen&&!s.choice&&!s.trials);
    for(const p of c.players)assert.ok(c.mix[KINDS[p.kind]]);
    for(const z of m.field.marks){
      assert.ok(Math.abs(z.x0)+(z.kind==='post'?Math.abs(z.dx||0):0)+z.r<=SIDE,c.name);
      assert.ok(Math.abs(z.y0)+(z.kind==='post'?Math.abs(z.dy||0):0)+z.r<=END,c.name);
    }
    assert.equal(s.sleeping,true);
    step(s,5);
    assert.equal(m.clock,0);
    s.key('KeyW',true);
    step(s,22);
    assert.equal(s.sleeping,false);
    assert.ok(Number.isFinite(s.x+s.y+m.ball.x+m.ball.y));
    assert.equal(make(index).match.clock,0);
  }
  assert.ok(momo.create(0,{cup:'momo'}).trials);
  const watch=momo.create(0,{cup:'momo-sunball',challenge:true});
  assert.ok(watch.night&&!watch.match);
});

test('from kick-off to the first goal using only real controls and a charged shot',()=>{
  for(const [id,nature] of [['glimmo','ember'],['mossel','green'],['plashling','tide']]){
    const s=make(0,id),m=s.match;
    assert.equal(s.nature,nature);
    assert.ok(s.key('Space',true));
    step(s,20);assert.equal(m.mine,true);
    s.key('KeyQ',true);
    step(s,Math.ceil(CHARGE*60)+2);
    assert.equal(m.charge,1);
    const path=m.path();
    assert.equal(path.at(-1).scored,1);
    s.key('KeyQ',false);
    assert.equal(m.ball.power,nature);
    step(s,120);
    assert.deepEqual([s.result.won,s.result.stars,m.home,m.away,m.powerGoals],[true,3,1,0,1]);
    const score=s.score;
    assert.equal(m.begin('key'),false);
    s.update(.1);
    assert.equal(s.score,score);
  }
});

test('turning mid-match changes screen directions, never the state of the pitch',()=>{
  const s=make(4),m=s.match;
  const before=JSON.stringify(m.players);
  m.sideways=courtFit(640,360).sideways;
  assert.equal(m.sideways,true);
  s.key('KeyD',true);
  assert.deepEqual(m.axes(s),{x:0,y:-1});
  m.sideways=courtFit(360,640).sideways;
  assert.deepEqual(m.axes(s),{x:1,y:0});
  assert.equal(JSON.stringify(m.players),before);
  s.cancelInput();
  m.begin('thumb');m.aimAlong(1,0);
  assert.equal(m.release(s,'key'),false);
  assert.equal(m.aim.source,'thumb');
  s.cancelInput();
  assert.ok(!m.aim&&!m.queued);
});

test('crossing the painted line counts once, glancing the outside of a post is a bank',()=>{
  for(const dir of [-1,1]){
    const f=field();
    assert.equal(flight(f,{x:1,y:dir*9,vy:dir*13},6).goal,-dir);
    const wide=flight(f,{x:2.4,y:dir*9,vy:dir*13},6);
    assert.equal(wide.goal,0);
    assert.equal(wide.b.banks,1);
    assert.ok(wide.b.vy*dir<0);
  }
  const bank=flight(field(),{x:SIDE-BALL-.02,vx:12,power:'tide'}).b;
  assert.ok(bank.vx< -12);
  const post=flight(field({kind:'post',x:0,y:0,r:.83}),{x:1.28,vx:-14});
  assert.equal(post.b.banks,1);
  assert.ok(post.b.vx>0);
});

test('tubes conserve the direction and cannot immediately send the ball back',()=>{
  const f=field({kind:'portal',x:1,y:2,r:.8},{kind:'portal',x:-3,y:-2,r:.8});
  const b=flight(f,{x:1,y:2,vx:1.8,vy:-2},10).b;
  assert.ok(b.x< -2.7&&b.y< -2&&b.vx>0&&b.vy<0&&b.warp>0);
  const sand=flight(field(),{vx:8},22).b;
  const ice=flight(field({kind:'ice',x:0,y:0,r:3}),{vx:8},22).b;
  assert.ok(ice.vx>sand.vx);
  const wind=flight(field({kind:'wind',x:0,y:0,r:2,dx:1,dy:0}),{vy:-2},14).b;
  assert.ok(wind.vx>0&&wind.vy<0);
  const bell=field({kind:'bell',x:0,y:0,r:2,phase:0});
  assert.ok(flight(bell,{x:1},Math.ceil(PULSE/TICK)+1).b.vx>10);
});

test('the aiming preview and actual moving obstacle simulation agree step by step',()=>{
  const s=make(17),m=s.match;
  m.waiting=false;
  m.players.splice(1);
  m.captain.x=-1;m.captain.y=2;
  m.take(s,m.captain);
  m.begin('thumb');m.aimAlong(.5,-1);
  const before=JSON.stringify(m.field.marks);
  const path=m.path();
  assert.equal(JSON.stringify(m.field.marks),before);
  assert.equal(m.owner,m.captain);
  m.release(s,'thumb');
  let i=0;
  for(const v of path){
    if(i++>15)break;
    step(s,2);
    if(s.result)break;
    near(m.ball.x,v.x);near(m.ball.y,v.y);near(m.ball.h,v.h);
  }
  assert.ok(i>=12);
});

test('a completed pass charges the receiver and a call returns possession to the player',()=>{
  const s=make(4),m=s.match,wing=m.players.find(p=>p.role==='wing');
  m.players=[m.captain,wing];
  m.captain.x=0;m.captain.y=2;wing.x=2.7;wing.y=2;
  m.take(s,m.captain);s.key('KeyE',true);
  assert.equal(m.ball.relay,wing);
  for(let i=0;i<38&&m.owner!==wing;i++)step(s,1);
  assert.equal(m.owner,wing);
  assert.ok(wing.charged>0);
  assert.equal(m.passes,1);
  s.key('KeyE',true);
  for(let i=0;i<100&&!m.mine;i++)step(s,1);
  assert.equal(m.owner,m.captain);
  assert.equal(m.passes,2);
  assert.ok(m.currentShot);
});

test('the first defender can block a fireball by dashing, a static one is pierced',()=>{
  const s=make(2),m=s.match,rival=m.players[1];
  m.take(s,m.captain);
  m.kick(s,m.captain,{x:0,y:-1},true);
  const ball=m.ball;
  rival.x=ball.x;rival.y=ball.y-.68;
  m.intercept(s,rival,ball);
  assert.equal(ball.pierced,rival);
  assert.equal(m.owner,null);
  assert.ok(rival.stun>0);
  m.take(s,m.captain);
  m.kick(s,m.captain,{x:0,y:-1},true);
  rival.stun=0;rival.rush=.16;
  m.intercept(s,rival,m.ball);
  assert.equal(m.owner,rival);
});

test('steal protection, ball release and restart belong to the side in possession',()=>{
  const s=make(3),m=s.match,p=m.captain,q=m.players[1];
  p.x=0;p.y=0;q.x=0;q.y=-1;
  m.take(s,q);p.rush=.1;
  m.duel(s,p,q);assert.equal(m.owner,q);
  q.protect=0;m.duel(s,p,q);
  assert.equal(m.owner,p);
  assert.equal(m.steals,1);
  m.held=HOLD;
  m.control(s,TICK);
  assert.equal(m.owner,null);assert.ok(p.ignore>0);
  m.waiting=false;
  m.score(s,1);
  const old=m.clock;
  step(s,30);near(m.clock,old);
  assert.equal(m.begin('key'),false);
  step(s,53);
  assert.equal(m.owner,q);assert.ok(q.protect>.68);
  assert.equal(m.home,1);
});

test('a tie reaches golden goal, and a goal ending the match cannot award points twice',()=>{
  const s=make(5),m=s.match;
  m.waiting=false;m.clock=s.L.time-.001;
  step(s,1);assert.equal(m.sudden,true);assert.ok(!s.result);
  Object.assign(m.ball,{x:0,y:END-.04,vx:0,vy:9});
  step(s,1);
  assert.equal(s.result.won,false);assert.equal(s.result.stars,0);
  for(let i=0;i<12;i++)s.update(1/60);
  assert.equal(m.away,1);assert.equal(m.home,0);
});
