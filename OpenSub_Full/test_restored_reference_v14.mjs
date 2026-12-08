import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const engine=readFileSync(new URL('./offscreen.js',import.meta.url),'utf8');
const norm=s=>String(s||'').trim().normalize('NFKC').toLocaleLowerCase();
const baseLanguageCode=s=>String(s||'').split('-')[0].toLowerCase();
const ctx={normalizedCacheWord:norm,baseLanguageCode,cleanVocabularyCandidateText:s=>String(s||'').trim(),
  normalizedVocabularyTokens:s=>(String(s||'').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu)||[]),
  vocabularyLiteralPhraseInContext:(a,b)=>{
    const wanted=norm(a).match(/[\p{L}\p{N}]+/gu)||[];
    const content=norm(b).match(/[\p{L}\p{N}]+/gu)||[];
    return content.some((_,i)=>wanted.length>0&&wanted.every((part,j)=>part===content[i+j]));
  }, console,URL,AbortController,setTimeout,clearTimeout,Date};
ctx.vocabularyPhraseOccursInContext = ctx.vocabularyLiteralPhraseInContext;
function evalSlice(from,to,name,scope={}){
 const a=engine.indexOf(from),b=engine.indexOf(to,a+from.length);
 assert.ok(a>=0&&b>a, `${name} function boundaries`);
 const wikiExtra = from === 'const WIKTIONARY_LANGUAGE_NAMES ='
   ? engine.slice(engine.indexOf('async function checkedWiktionaryVocabularyCandidates('),
       engine.indexOf('\nfunction subtitleContextAlignmentScore(')) : '';
 return runInNewContext(`${engine.slice(a,b)}\n${wikiExtra}\n${name}`,{...ctx,...scope});
}
const originalBrokenRx=wiki=>wiki.match(/^==German==\s*$([\s\S]*?)(?=^==[^=].*?==\s*$|$)/mi)?.[1];
const fixture=`==English==\n# help in general\n\n==German==\n===Verb===\n# to [[help]], to [[assist]]\n## subordinate example\n#: example usage\n===Etymology===\n## ignored\n\n==Italian==\n# to befriend\n`;
test('regression: prior language-section regex wrongly returned empty on valid wikitext',()=>{
 assert.equal(originalBrokenRx(fixture),'');
 const parser=evalSlice('function wiktionaryLanguageSection(', '\nfunction wiktionaryFormLemmas(','wiktionaryLanguageSection');
 assert.match(parser(fixture,'German'),/# to \[\[help\]\], to \[\[assist\]\]/);
 assert.ok(!parser(fixture,'German').includes('to befriend'));
 assert.match(parser('== German ==\r\n===Verb===\r\n# [[help]]\r\n== Italian ==\r\n# [[befriend]]','German'),/# \[\[help\]\]/);
 assert.equal(parser(fixture,'Spanish'),'');
});
test('real glossary parser reaches German word meanings and excludes another language',async()=>{
 let calls=0;
 const mockFetch=async url=>{
  calls++;
  assert.match(url,/page=helfen/);
  return {ok:true,json:async()=>({parse:{wikitext:fixture}})};
 };
 const fx=evalSlice('const WIKTIONARY_LANGUAGE_NAMES =', '\nfunction normalizedVocabularyTokens(value)',
  '({wiktionaryVocabularyCandidates,checkedWiktionaryVocabularyCandidates,wiktionaryVocabularyStatus})',
  {...ctx,fetch:mockFetch,lexicalSingleWord:s=>/^[\p{L}]+$/u.test(s)});
 const checked=await fx.checkedWiktionaryVocabularyCandidates('helfen','de','en');
 assert.equal(checked.status,'verified');
 assert.deepEqual(Array.from(checked.entries,x=>x.text),['to help','to assist']);
 assert.equal(calls,1);
 assert.equal(fx.wiktionaryVocabularyStatus.get('de|helfen'),'verified');
});
test('reference failures are distinguished from a valid but empty dictionary entry',async()=>{
 const fx=evalSlice('const WIKTIONARY_LANGUAGE_NAMES =', '\nfunction normalizedVocabularyTokens(value)',
  '({checkedWiktionaryVocabularyCandidates})',
  {...ctx,fetch:async()=>({ok:false,status:403}),lexicalSingleWord:s=>/^[\p{L}]+$/u.test(s)});
 const result=await fx.checkedWiktionaryVocabularyCandidates('helfen','de','en');
 assert.equal(result.status,'http-403');
 assert.equal(result.entries.length,0);
});
const familyHelpers=evalSlice('function vocabularyConsensusSenseText(', '// A second dictionary is useful only if',
 '({vocabularyConsensusSenseText,vocabularyConsensusSenseKey,vocabularyPublisherFamily})');
const rank=evalSlice('function rankVocabularySenseConsensus(', '\nasync function reciprocalOfflineVocabularyEvidence(',
  'rankVocabularySenseConsensus', {...familyHelpers});
const dict=(text,dictionaryEvidence)=>({text,dictionaryEvidence});
test('separate FreeDict meaning is Wiktionary-verifiable despite unrelated WikDict option',()=>{
 const result=rank({offline:[dict('befriend','freedict-local'),dict('help','freedict-local'),dict('endow','wikdict-local')],
  reference:[dict('to help','wiktionary-entry')], translatedContext:'We will help you',sourceLanguage:'de',
  targetLanguage:'en',word:'helfen'});
 assert.equal(result.standardText,'help');
 const help=result.ranked.find(x=>x.text==='help');
 assert.equal(help.lexicalSources.length,2);
 assert.equal(help.wiktionaryIndependent,true);
 assert.equal(help.contextualCorroborated,true);
});
test('FreeDict and offline WikDict on the same exact meaning count as two dictionaries',()=>{
 const result=rank({offline:[dict('mobile','freedict-local'),dict('cell phone','freedict-local'),
   dict('cell phone','wikdict-local')],translatedContext:'cell phone',
   sourceLanguage:'de',targetLanguage:'en',word:'Handy'});
 const found=result.ranked.find(x=>x.text==='cell phone');
 assert.equal(found.lexicalSources.length,2);
 assert.equal(found.contextualCorroborated,true);
 assert.equal(result.standardText,'cell phone');
});
test('WikDict plus online Wiktionary is one publisher; same-family reverse is only a check',()=>{
 const result=rank({offline:[dict('house','wikdict-local'),dict('family','wikdict-local')],
  reference:[dict('family','wiktionary-entry')],reciprocal:[{text:'family',rank:1}],
  translatedContext:'family', sourceLanguage:'de',targetLanguage:'en',word:'Haus'});
 const family=result.ranked.find(x=>x.text==='family');
 assert.equal(family.lexicalSources.length,1);
 assert.equal(family.wiktionaryIndependent,false);
 assert.equal(family.reverseCrossCheck,true);
});
test('all target languages still use generic independent-family rule when references exist',()=>{
 for(const [s,t] of [['fr','es'],['de','it'],['ja','en']]){
  const r=rank({offline:[dict('wrong','freedict-local'),dict('right','freedict-local')],
   reference:[dict('right','wiktionary-entry')],translatedContext:'right',
   sourceLanguage:s,targetLanguage:t,word:'source'});
  assert.equal(r.standardText,'right');
  assert.equal(r.standardLexicalSources.length,2);
 }
});
