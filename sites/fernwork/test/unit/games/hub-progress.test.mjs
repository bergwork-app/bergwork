import {test,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {profile,resetProfile,exportCode,importCode} from '../../../tools/js/games/profile.js';
import {purchaseUpgrade,acceptJob,claimJob,jobs,selectTournamentRing} from '../../../tools/js/games/hub-progress.js';
beforeEach(()=>resetProfile());
test('capped purchases deduct the exact escalating price and survive a save transfer',()=>{
 const p=profile();p.coins=1000;assert.equal(purchaseUpgrade('rangers-squad'),true);assert.equal(p.coins,880);
 assert.equal(purchaseUpgrade('rangers-squad'),true);assert.equal(p.coins,640);assert.equal(purchaseUpgrade('rangers-squad'),true);assert.equal(p.coins,280);
 assert.equal(purchaseUpgrade('rangers-squad'),false);assert.equal(purchaseUpgrade('unknown'),false);assert.equal(p.coins,280);
 const code=exportCode();resetProfile();importCode(code);assert.equal(profile().upgrades['rangers-squad'],3);assert.equal(profile().coins,280);
});
test('insufficient money cannot buy or partially mutate a purchase',()=>{
 profile().coins=99;assert.equal(purchaseUpgrade('pip-hint'),false);assert.equal(profile().coins,99);assert.equal(profile().upgrades['pip-hint'],undefined);
});
test('daily job counts only progress after acceptance and can be claimed once',()=>{
 profile().games.momo={stars:{'w1-01':3},best:{},plays:1};assert.equal(claimJob('stars'),false);assert.equal(acceptJob('stars'),true);assert.equal(acceptJob('stars'),false);
 assert.equal(jobs().find(j=>j.id==='stars').progress,0);assert.equal(claimJob('stars'),false);
 profile().games.momo.stars['w1-02']=3;assert.equal(claimJob('stars'),true);assert.equal(profile().coins,50);assert.equal(claimJob('stars'),false);assert.equal(profile().coins,50);
 const code=exportCode();resetProfile();importCode(code);assert.equal(claimJob('stars'),false);
});
test('bonus stars do not accidentally count as main campaign jobs',()=>{
 acceptJob('stars');profile().games['fern-rangers-sturmbastion']={stars:{'sb-01':3},best:{}};assert.equal(jobs().find(j=>j.id==='stars').progress,0);
});

test('a cosmetic is bought once and can be re-equipped without spending again',()=>{
 profile().coins=60;assert.equal(selectTournamentRing('gold'),true);assert.equal(profile().coins,10);assert.equal(profile().cosmetics.equipped['tournament-ring'],'gold');
 assert.equal(selectTournamentRing('sky'),false);assert.equal(selectTournamentRing('fern'),true);assert.equal(selectTournamentRing('gold'),true);assert.equal(profile().coins,10);assert.deepEqual(profile().cosmetics.owned,['tournament-ring:gold']);
});
