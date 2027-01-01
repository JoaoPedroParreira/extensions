const {chromium}=require('playwright');
const fs=require('node:fs'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
 const page=await browser.newPage();
 await page.setContent('<style>body{background:#111;color:white}.kix-page{width:200px;height:100px}.light{background:white}.dark{background:black}</style><header id="chrome">Native UI</header><div class="kix-page light"><canvas id="light" width="200" height="100"></canvas></div><div class="kix-page dark"><canvas id="dark" width="200" height="100"></canvas></div><canvas id="outside" width="20" height="20"></canvas>');
 await page.evaluate(()=>{let listener;window.chrome={storage:{sync:{get:(keys,fn)=>fn({dme_enabled:true,dme_theme:'black'})},onChanged:{addListener:fn=>listener=fn}}};window.changeSettings=values=>listener(Object.fromEntries(Object.entries(values).map(([key,newValue])=>[key,{newValue}])),'sync');});
 await page.addStyleTag({content:fs.readFileSync('styles.css','utf8')});
 for(const file of ['settings.js','docs-paint.js','docs.js'])await page.addScriptTag({content:fs.readFileSync(file,'utf8')});
 const result=await page.evaluate(()=>{
 const light=document.getElementById('light').getContext('2d'),dark=document.getElementById('dark').getContext('2d');
 light.fillStyle='#ffffff';light.fillRect(0,0,200,100);
 dark.fillStyle='#000000';dark.fillRect(0,0,200,100);
 const lightPixel=[...light.getImageData(5,5,1,1).data],darkPixel=[...dark.getImageData(5,5,1,1).data];
 dark.fillStyle='#2255aa';dark.fillRect(0,0,10,10);
 const darkColor=[...dark.getImageData(5,5,1,1).data];
 const image=document.createElement('canvas');image.width=image.height=10;
 const context=image.getContext('2d');context.fillStyle='#e02070';context.fillRect(0,0,10,10);
 light.drawImage(image,0,0);
 return {lightPixel,darkPixel,darkColor,image:[...light.getImageData(5,5,1,1).data],surface:getComputedStyle(document.querySelector('.light')).backgroundColor,chrome:getComputedStyle(document.body).backgroundColor};
 });
 assert.deepEqual(result.lightPixel,[0,0,0,255]);
 assert.deepEqual(result.darkPixel,[0,0,0,255]);
 assert.deepEqual(result.darkColor,[34,85,170,255]);
 assert.deepEqual(result.image,[224,32,112,255]);
 assert.equal(result.surface,'rgb(0, 0, 0)');
 assert.equal(result.chrome,'rgb(17, 17, 17)');
 await page.evaluate(()=>window.changeSettings({dme_enabled:false}));
 assert.equal(await page.locator('.light').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 255, 255)');
 assert.equal(await page.locator('html').getAttribute('data-dme-docs-paint'),null);
 assert.equal(await page.locator('[data-dme-docs-light]').count(),0);
 await page.evaluate(()=>document.querySelector('.light').insertAdjacentHTML('afterend','<div class="kix-page light" id="new-page"></div>'));
 assert.equal(await page.locator('#new-page').getAttribute('data-dme-docs-light'),null);
 await page.evaluate(()=>window.changeSettings({dme_enabled:true}));
 assert.equal(await page.locator('#new-page').getAttribute('data-dme-docs-light'),'');
 console.log('Docs regression passed: dark chrome, light/dark document pages, original image pixels, original dark-page colors, and disabling.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
