import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Sound} from '../../../tools/js/games/core.js';

test('the games share the device and a lazy sample with independent effect controls',t=>{
  const w=globalThis.window;
  t.after(()=>{if(w===undefined)delete globalThis.window;else globalThis.window=w;});
  let devices=0,buffers=0,ended=0,suspended=0,resumed=0;
  const passthrough=()=>({
    gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},frequency:{},
    connect(next){return next;},disconnect(){},start(){},stop(){},
  });
  class AudioContext {
    constructor(){devices++;this.state='running';this.currentTime=1;this.sampleRate=24000;}
    createBuffer(channels,n){
      buffers++;assert.equal(channels,1);assert.equal(n,12000);
      return {getChannelData:()=>new Float32Array(n)};
    }
    createGain(){return passthrough();}
    createBufferSource(){return passthrough();}
    createBiquadFilter(){return passthrough();}
    async close(){this.state='closed';ended++;}
    async suspend(){this.state='suspended';suspended++;}
    async resume(){this.state='running';resumed++;}
  }
  globalThis.window={AudioContext};
  const first=new Sound(),second=new Sound();
  assert.equal(devices,0);
  first.unlock();second.unlock();
  assert.equal(devices,1);assert.equal(buffers,0);
  assert.notEqual(first.master,second.master);
  first.play('shot');second.play('shot');assert.equal(buffers,1);
  first.toggle();assert.equal(second.on,false);assert.equal(suspended,1);
  second.toggle();assert.ok(first.on);assert.equal(resumed,1);
  first.dispose();assert.equal(ended,0);
  second.noise(.1);assert.equal(buffers,1);
  second.dispose();assert.equal(ended,1);
  const next=new Sound();next.unlock();next.noise(.1);
  assert.equal(buffers,2);assert.equal(devices,2);
  next.dispose();
});
