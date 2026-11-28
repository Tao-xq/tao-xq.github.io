import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {parseHTML,DOMParser} from 'linkedom';

const posts=Array.from({length:120},(_,i)=>({id:`daily-count-${String(i).padStart(3,'0')}`,title:`Post ${i}`,author:'Owner',section:'daily',body:'<p>Text</p>',cover:'assets/cover.jpg',publishedAt:new Date(Date.UTC(2026,0,120-i)).toISOString()}));
const countFor=id=>100+posts.findIndex(p=>p.id===id);
const settle=()=>new Promise(resolve=>setImmediate(resolve));

async function board(request){
 const {document,Event}=parseHTML(fs.readFileSync(new URL('../web/index.html',import.meta.url),'utf8'));
 const location={href:'https://site.test/#/daily',hash:'#/daily'};
 const window={REST_CONTENT:{community:[],daily:posts,owner:{nickname:'Owner',avatar:'assets/avatar.jpg',about:{},friends:[]}},REST_I18N:{t:s=>s,language:'zh',locale:'zh-CN',picker:()=>'',apply(){}},REST_API:{request},addEventListener(){}};
 const context={window,document,location,URL,Intl,crypto,DOMParser,sessionStorage:{getItem:()=>null},localStorage:{getItem:()=>null,setItem(){}},setTimeout,clearTimeout,matchMedia:()=>({matches:true}),requestAnimationFrame(){}};
 const source=fs.readFileSync(new URL('../web/community.js',import.meta.url),'utf8').replace("storage.init().then(()=>render()).catch(()=>{toast('草稿存储暂不可用。');render();});",'window.testRender=render;');
 vm.runInNewContext(source,context);await window.testRender();await settle();
 return {document,Event,window,location,values:()=>[...document.querySelectorAll('.post-card .card-views .view-count > span')].map(n=>Number(n.textContent))};
}

test('Daily cards retain correct counts through repeated load-more batches beyond the 50-ID API limit',async()=>{
 const requests=[];
 const ui=await board(async path=>{const url=new URL(path,'https://api.test');assert.equal(url.pathname,'/views');const ids=url.searchParams.getAll('id');requests.push(ids);return {views:Object.fromEntries(ids.slice(0,50).map(id=>[id,countFor(id)]))};});
 for(const visible of [24,48,72,96,120]){
  if(visible>24){ui.document.querySelector('#more-posts').click();await settle();}
  assert.equal(ui.values().length,visible);
  assert.deepEqual(ui.values(),posts.slice(0,visible).map(p=>countFor(p.id)));
 }
 assert(requests.every(ids=>ids.length<=50));
 assert.equal(ui.document.querySelector('#more-posts'),null);
});

test('changing the Daily search only updates counts for the matching cards',async()=>{
 const requests=[];
 const ui=await board(async path=>{const ids=new URL(path,'https://api.test').searchParams.getAll('id');requests.push(ids);return {views:Object.fromEntries(ids.map(id=>[id,countFor(id)]))};});
 const input=ui.document.querySelector('#post-search');input.value='Post 119';input.dispatchEvent(new ui.Event('input'));await settle();
 assert.deepEqual(ui.values(),[219]);assert.deepEqual(requests.at(-1),['daily-count-119']);
});

test('an unavailable count service leaves Daily cards readable',async()=>{
 const ui=await board(async()=>{throw Error('unavailable');});assert.equal(ui.values().length,24);
 assert(ui.document.querySelector('.post-card').getAttribute('href').startsWith('#/post/daily-'));
});

test('a late count response cannot overwrite a newer search',async()=>{
 const pending=[];
 const ui=await board(path=>new Promise(resolve=>pending.push({path,resolve})));
 const input=ui.document.querySelector('#post-search');input.value='Post 119';input.dispatchEvent(new ui.Event('input'));
 pending[1].resolve({views:{'daily-count-119':219}});await settle();
 pending[0].resolve({views:Object.fromEntries(posts.slice(0,24).map(p=>[p.id,countFor(p.id)]))});await settle();
 assert.deepEqual(ui.values(),[219]);
});

const calls=[];
globalThis.__restViewTestDb={from(table){assert.equal(table,'post_view_counts');return {select(fields){assert.equal(fields,'post_id,views');return {async in(column,ids){assert.equal(column,'post_id');calls.push([...ids]);return {data:ids.filter(id=>posts.some(p=>p.id===id)).map(id=>({post_id:id,views:countFor(id)})),error:null};}};}};}};
globalThis.Deno={env:{get:n=>({SUPABASE_URL:'https://test.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture-key'}[n])}};
let backend=fs.readFileSync(new URL('../supabase/functions/rest-api/index.ts',import.meta.url),'utf8');
for(const [spec,pkg] of [['npm:@supabase/supabase-js@2.119.0','@supabase/supabase-js'],['npm:sanitize-html@2.18.2','sanitize-html'],['npm:linkedom@0.18.12','linkedom'],['npm:image-size@2.1.0','image-size']])backend=backend.replace(spec,import.meta.resolve(pkg));
backend=backend.replace("const db = createClient(URL_BASE,SERVER_KEY,{auth:{persistSession:false,autoRefreshToken:false}});",'const db = globalThis.__restViewTestDb;').replace('Deno.serve(handler);','export {handler};');
const {handler}=await import('data:text/javascript;base64,'+Buffer.from(backend).toString('base64'));
const get=async query=>{const response=await handler(new Request('https://test.supabase.co/functions/v1/rest-api/views'+query));return {status:response.status,body:await response.json()};};

test('bulk view reads deduplicate IDs and return zero for an unviewed post without incrementing counts',async()=>{
 const result=await get('?id=daily-count-000&id=daily-count-000&id=unviewed');assert.equal(result.status,200);
 assert.deepEqual(result.body,{views:{'daily-count-000':100,unviewed:0}});assert.deepEqual(calls.at(-1),['daily-count-000','unviewed']);
});

test('bulk view reads accept at most 50 distinct IDs per request',async()=>{
 const result=await get('?'+posts.slice(0,72).map(p=>'id='+p.id).join('&'));assert.equal(result.status,200);
 assert.equal(Object.keys(result.body.views).length,50);assert.equal(calls.at(-1).length,50);
});

test('empty view queries and invalid IDs do not touch the database',async()=>{
 const before=calls.length;assert.deepEqual((await get('')).body,{views:{}});
 for(const query of ['?id=','?id='+'a'.repeat(201)])assert.equal((await get(query)).status,400);
 assert.equal(calls.length,before);
});
