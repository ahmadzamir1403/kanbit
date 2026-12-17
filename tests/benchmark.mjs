import {chromium} from '@playwright/test';
import {writeFileSync} from 'node:fs';
const browser=await chromium.launch();const results=[];
for(const mode of ['grouped','flat']) for(const port of [1422,1420]){
 const page=await browser.newPage({viewport:{width:1440,height:1000}});const cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});await page.goto(`http://127.0.0.1:${port}`);await page.locator('[data-issue-id], [aria-label="Todo column"] article, [aria-label="Todo column"] [role="button"]').first().waitFor();
 const result=await page.evaluate(async mode=>{
 const {useBoardStore}=await import('/src/store/boardStore.ts');const store=useBoardStore.getState();const seed=store.snapshot.issues[0];const issues=Array.from({length:1800},(_,n)=>({...seed,id:`bench-${n}`,number:n+1,repoFullName:store.snapshot.repositories[n%6]?.fullName??seed.repoFullName,repoId:store.snapshot.repositories[n%6]?.id??seed.repoId,columnId:store.snapshot.columns[n%3].id,isPinned:false,subIssues:[],linkedPrs:[],dependencies:{blocks:[],blockedBy:[]}}));
 const start=performance.now();useBoardStore.setState({snapshot:{...store.snapshot,issues,pinnedIssueIds:[]},cardDisplayMode:mode});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const firstPaint=performance.now()-start;const gaps=[];let last=performance.now();
 for(let n=0;n<24;n++){document.querySelectorAll('section[aria-label$=" column"] > div:last-child').forEach(el=>el.scrollTop=n*240);await new Promise(r=>requestAnimationFrame(r));const now=performance.now();gaps.push(now-last);last=now;}
 return{firstPaintMs:Math.round(firstPaint),scrollFrameP95Ms:Math.round(gaps.sort((a,b)=>a-b)[Math.floor(gaps.length*.95)]),domElements:document.querySelectorAll('*').length,renderedCards:document.querySelectorAll('[data-issue-id]').length};
 },mode);
 const metrics=await cdp.send('Performance.getMetrics');results.push({version:port===1422?'baseline':'updated',mode,...result,jsHeapMiB:Math.round(metrics.metrics.find(m=>m.name==='JSHeapUsedSize').value/1048576)});await page.close();
}
await browser.close();writeFileSync('tests/performance-results.json',JSON.stringify({fixture:'1800 issues, six repositories, 1440x1000, Chromium headless, 4x CPU throttle',results},null,2));console.log(JSON.stringify(results,null,2));
