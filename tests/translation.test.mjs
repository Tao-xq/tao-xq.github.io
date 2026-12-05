import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {DOMParser} from 'linkedom';

const post={id:'daily-translation-example',title:'饮酒记录',lang:'zh',version:'published-revision',body:'<p>Fish&amp;chips and beer&nbsp;at the bar <strong>很好喝</strong>。</p><figure><img src="https://example.com/photo.jpg"><figcaption>照片 &amp; 说明</figcaption></figure><p><a href="https://example.com/?a=1&amp;b=2">链接</a></p><pre><code>const a = 1 &amp; 2;</code></pre>'};
const texts=[post.title,'Fish&chips and beer\u00a0at the bar ','很好喝','。','照片 & 说明','链接'];
const translatedTexts=['Drinks journal','Fish & chips and beer at the bar ','Delicious','.','Photo & caption','Link'];
let cacheReads=0;
globalThis.__translationTestDb={from(table){assert.equal(table,'post_translations');return {select(){return this;},eq(){return this;},async maybeSingle(){cacheReads++;return {error:null,data:{state:'ready',texts:translatedTexts}};}};}};
globalThis.Deno={env:{get:n=>({SUPABASE_URL:'https://test.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture-key'}[n])}};
globalThis.fetch=async url=>{assert.equal(String(url),'https://tao-xq.github.io/content/posts.json');return new Response(JSON.stringify([post]));};
let source=fs.readFileSync(new URL('../supabase/functions/rest-api/index.ts',import.meta.url),'utf8');
for(const [spec,pkg] of [['npm:@supabase/supabase-js@2.119.0','@supabase/supabase-js'],['npm:sanitize-html@2.18.2','sanitize-html'],['npm:linkedom@0.18.12','linkedom'],['npm:image-size@2.1.0','image-size']])source=source.replace(spec,import.meta.resolve(pkg));
source=source.replace("const db = createClient(URL_BASE,SERVER_KEY,{auth:{persistSession:false,autoRefreshToken:false}});",'const db = globalThis.__translationTestDb;').replace('Deno.serve(handler);','export {parseBody,textNodes,handler};');
const api=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
function request(input){return api.handler(new Request('https://test.supabase.co/functions/v1/rest-api/translate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}));}
const input=()=>({postId:post.id,revision:post.version,sourceVersion:'browser-fingerprint',sourceLanguage:'zh',targetLanguage:'en',texts});

test('server groups named and numeric entities into the same text nodes as an HTML browser',()=>{
 assert.deepEqual(api.textNodes(api.parseBody(post.body)).map(n=>n.textContent),texts.slice(1));
 assert.deepEqual(api.textNodes(api.parseBody('<p>A&#38;B &lt;3 &#x1F408; &nbsp;C</p>')).map(n=>n.textContent),['A&B <3 🐈 \u00a0C']);
});

test('a valid entity-containing article passes the original-text check and uses its translation cache',async()=>{
 const response=await request(input());assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{texts:translatedTexts,targetLanguage:'en',sourceVersion:'browser-fingerprint',machine:true});
});

test('changed revisions, languages and text are still rejected before reading translations',async()=>{
 const before=cacheReads;
 for(const change of [{revision:'outdated'},{sourceLanguage:'ja'},{texts:[post.title,'arbitrary replacement']},{texts:[post.title,...texts.slice(1).map(t=>t.replace('&','and'))]}]){
  const response=await request({...input(),...change});assert.equal(response.status,409);assert.deepEqual(await response.json(),{error:'SOURCE_CHANGED'});
 }
 assert.equal(cacheReads,before);
});

test('browser and server translate entity text while retaining images, links, inline markup and code',async()=>{
 // Browser HTML parsing joins entity fragments; linkedom needs this step to emulate that DOM.
 class BrowserDOMParser extends DOMParser{parseFromString(body,type){const doc=super.parseFromString('<html><body>'+body+'</body></html>',type);doc.body.normalize();return doc;}}
 let requests=0;const cache=new Map();
 const window={REST_BACKEND:{translationEndpoint:'https://test.supabase.co/functions/v1/rest-api/translate'},REST_API:{headers:async()=>({}),error:code=>new Error(code)}};
 const ctx={window,DOMParser:BrowserDOMParser,NodeFilter:{SHOW_TEXT:4},crypto,TextEncoder,URL,location:{href:'https://tao-xq.github.io/'},fetch:async(_url,options)=>{requests++;const payload=JSON.parse(options.body);assert.deepEqual(payload.texts,texts);return request(payload);}};
 vm.runInNewContext(fs.readFileSync(new URL('../web/translation-client.js',import.meta.url),'utf8'),ctx);
 const options={postId:post.id,sourceVersion:post.version,sourceLanguage:'zh',targetLanguage:'en',title:post.title,body:post.body,readCache:async key=>cache.get(key),writeCache:async(key,value)=>cache.set(key,value)};
 const result=await window.REST_TRANSLATION.translate(options);assert.equal(result.title,'Drinks journal');
 const doc=new BrowserDOMParser().parseFromString(result.body,'text/html');
 assert.equal(doc.querySelector('img').getAttribute('src'),'https://example.com/photo.jpg');
 assert.equal(doc.querySelector('a').getAttribute('href'),'https://example.com/?a=1&b=2');
 assert.equal(doc.querySelector('strong').textContent,'Delicious');assert.equal(doc.querySelector('figcaption').textContent,'Photo & caption');
 assert.equal(doc.querySelector('code').textContent,'const a = 1 & 2;');
 assert.equal((await window.REST_TRANSLATION.translate(options)).fromCache,true);assert.equal(requests,1);
});
