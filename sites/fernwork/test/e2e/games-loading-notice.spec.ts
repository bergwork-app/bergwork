import {expect,test} from '@playwright/test';

for(const width of [1100,390])test(`storage notice leaves the loading exit usable at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:850});
 await page.route('**/loading-notice-fixture',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html><head><link rel="stylesheet" href="/assets/kit/tokens.css"><link rel="stylesheet" href="/assets/style.css"><link rel="stylesheet" href="/assets/kit/components.css"><link rel="stylesheet" href="/tools/games.css"></head><body><div class="gm-stage" style="position:fixed;inset:0"><section class="gm-screen gm-loading"></section></div><script type="module">import{loadingBarHTML,bindLoadingStatus}from'/tools/js/games/loading-status.js';import{showCookieBanner}from'/assets/consent-notice.js';const screen=document.querySelector('.gm-loading');screen.innerHTML=loadingBarHTML('<button type="button" id="exit" class="fw-btn fw-btn--ghost fw-btn--sm gm-loadbar__action" data-act="menu">Back to map</button>');bindLoadingStatus(screen).begin('Viridis');document.querySelector('#exit').addEventListener('click',e=>{e.currentTarget.dataset.clicked='yes';});showCookieBanner();</script></body></html>`}));
 await page.goto('/loading-notice-fixture');
 await expect(page.locator('#oo-consent-notice')).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>{
  const n=document.querySelector('#oo-consent-notice')!.getBoundingClientRect(),b=document.querySelector('#exit')!.getBoundingClientRect();
  return n.right<=b.left||n.left>=b.right||n.bottom<=b.top||n.top>=b.bottom;
 })).toBe(true);
 await page.locator('#exit').click();await expect(page.locator('#exit')).toHaveAttribute('data-clicked','yes');
 await expect(page.locator('#oo-consent-notice')).toBeVisible();
});
