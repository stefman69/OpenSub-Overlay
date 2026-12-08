import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
const src=readFileSync(new URL('./offscreen.js', import.meta.url),'utf8');
const panel=readFileSync(new URL('./content.js', import.meta.url),'utf8');
const norm=value=>String(value||'').trim().toLocaleLowerCase();
const baseLanguageCode=v=>String(v||'').split('-')[0].toLocaleLowerCase();
function extract(start,end,code,scope){const a=src.indexOf(start),b=src.indexOf(end,a+start.length);assert.ok(a>=0&&b>a,'found '+start);return runInNewContext(`${src.slice(a,b)}\n${code}`,scope);}
const cleaning=extract('function cleanVocabularyCandidateText(', '\nfunction uniqueCandidateOptions(', 'cleanVocabularyCandidateText',{});
const tokens=extract('function normalizedVocabularyTokens(', '\n// Keep the *word sense* stable', '({normalizedVocabularyTokens,vocabularyLiteralPhraseInContext,vocabularyPhraseOccursInContext,vocabularySubtitleSurface,vocabularyPhraseOccurrences})', {normalizedCacheWord:norm});
const cleaned=(input)=>cleaning(input);
const family=extract('function vocabularyConsensusSenseText(', '// A second dictionary is useful only if','({vocabularyConsensusSenseText,vocabularyConsensusSenseKey,vocabularyPublisherFamily})',{cleanVocabularyCandidateText:cleaning,normalizedCacheWord:norm,baseLanguageCode});
const rank=extract('function rankVocabularySenseConsensus(', '\nasync function reciprocalOfflineVocabularyEvidence(', 'rankVocabularySenseConsensus', {
 ...family,...tokens,cleanVocabularyCandidateText:cleaning,normalizedCacheWord:norm,baseLanguageCode});
const make=(text,dictionaryEvidence='freedict-local')=>({text,dictionaryEvidence});

test('parenthetical entire dictionary meaning is de-annotated; apostrophes and hyphens survive',()=>{
 assert.equal(cleaned(' (have) '),'have');
 assert.equal(cleaned('((have))'),'have');
 assert.equal(cleaned("mother-in-law"),'mother-in-law');
 assert.equal(cleaned("don't"),"don't");
 assert.equal(cleaned('to help (someone)'),'to help');
 assert.equal(family.vocabularyConsensusSenseText('to help (someone)','en'),'help');
 assert.equal(family.vocabularyConsensusSenseText('to help','en'),'help');
});
test('reported hat: (have) and to have reconcile, has is the same verb form in context',()=>{
 assert.equal(tokens.vocabularyPhraseOccursInContext('have','Or maybe she just has good contacts.'),true);
 const r=rank({offline:[],reference:[make('(have)','wiktionary-lemma'),make('to have','wiktionary-lemma'),make('own','wiktionary-lemma')],
 translatedContext:'Or maybe she just has good contacts.',sourceLanguage:'de',targetLanguage:'en',word:'hat',isolated:'Has'});
 assert.equal(r.standardText,'have');
 const meaning=r.ranked.find(x=>x.text==='have');
 assert.ok(meaning.subtitle,'inflected subtitle is recognized');
 assert.equal(meaning.lexicalSources.length,1,'duplicate written forms not multiple publishers');
 assert.equal(r.ranked.filter(x=>x.text==='have').length,1);
});
test('contacts/contact collapse into same *meaning* for evidence, but surface keeps dictionary plural',()=>{
 const r=rank({offline:[make('contacts')],reference:[make('contact','wiktionary-entry')],
 translatedContext:'They have good contacts',targetLanguage:'en',sourceLanguage:'de',word:'Kontakte',reciprocal:[{text:'contacts',rank:1}]});
 const item=r.ranked.find(x=>x.text==='contacts');
 assert.equal(item.lexicalSources.length,2);
 assert.equal(item.displaySourceCount,3);
 assert.equal(item.subtitle,true);
});
test('real helfen pattern merges Wiktionary infinitive annotation with WikDict sense',()=>{
 const r=rank({offline:[make('befriend'),make('help','wikdict-local')],reference:[make('to help (someone)','wiktionary-entry')],
 reciprocal:[{text:'help',rank:1}],translatedContext:'I think I can help you',word:'helfen',sourceLanguage:'de',targetLanguage:'en'});
 const help=r.ranked.find(x=>x.text==='help');
 assert.equal(r.standardText,'help');
 assert.equal(r.ranked.filter(x=>x.text==='help').length,1);
 assert.equal(help.lexicalSources.length,1,'wikdict and wiktionary same family');
 assert.equal(help.displaySourceCount,2,'reverse adds one DISPLAY source not a lexical publisher');
});
test('source badges show a single source count plus context; no explanatory reverse label',()=>{
 assert.match(src, /return label \+ \(item.subtitle && count \? ' \+ context' : ''\)/);
 assert.doesNotMatch(panel,/\$\{selectedEvidence\?\.reverseCrossCheck \? ' \+ reverse'/);
 assert.match(panel,/const sourceCount = selectedEvidence\?\.displaySourceCount/);
});
test('no 3-source inflation from multiple 2-hop bridges sharing same local dictionary',()=>{
 const r=rank({offline:[make('unusual')],reference:[],bridge:[
 {text:'correct',bridgeVia:'en',confirmed:true},{text:'correct',bridgeVia:'fr',confirmed:true},
 {text:'correct',bridgeVia:'es',confirmed:true},{text:'correct',bridgeVia:'it',confirmed:true}],
 translatedContext:'correct',sourceLanguage:'pt',targetLanguage:'de',word:'palavra'});
 const candidate=r.ranked.find(x=>x.text==='correct');
 assert.equal(candidate.bridgePivots.size,4);
 assert.equal(candidate.lexicalSources.length,1);
 assert.equal(candidate.displaySourceCount,1);
 assert.equal(r.standardText,'unusual','context plus correlated bridges cannot veto direct dictionary');
});
const bridgeStart='const VOCABULARY_BRIDGE_PIVOTS =';
const bridgeEnd='\nasync function calculateContextualVocabularyOptions(';
function bridgeMock(dictionary,extra={}){
 const fn=extract(bridgeStart,bridgeEnd,'supplementalOfflineVocabularyBridges',{
 normalizedCacheWord:norm,baseLanguageCode,lexicalSingleWord:w=>/^[a-z]+$/i.test(w),
 OpenSubDictionary:dictionary,vocabularyBridgeCache:new Map(),vocabularyPublisherFamily:family.vocabularyPublisherFamily,
 vocabularyConsensusSenseText:family.vocabularyConsensusSenseText,vocabularyConsensusSenseKey:family.vocabularyConsensusSenseKey,
 vocabularyPhraseOccursInContext:tokens.vocabularyPhraseOccursInContext,normalizedVocabularyTokens:tokens.normalizedVocabularyTokens,
 cleanVocabularyCandidateText:cleaning,
 WIKTIONARY_LANGUAGE_NAMES:{de:'German',en:'English',pt:'Portuguese',fr:'French'},
 wiktionaryVocabularyCandidates:async()=>[],...extra}); return fn;
}
test('poorly covered pair tries at most four available offline pivot paths',async()=>{
 const index={pairs:{'pt-en':{},'en-de':{},'pt-fr':{},'fr-de':{},'pt-es':{},'es-de':{},'pt-it':{},'it-de':{},'pt-nl':{},'nl-de':{}}};
 const calls=[];
 const dictionary={localIndex:async()=>index,lookup:async(w,from,to)=>{
  calls.push([w,from,to]);if(from==='pt')return [{text:'aid'}];if(to==='de')return [{text:'hilfe'},{text:'verkehr'}];return [];
 }};
 const fn=bridgeMock(dictionary);
 const r=await fn('ajuda','pt','de',[],[],'Du brauchst Hilfe',[]);
 assert.equal(r.attempted,4);
 assert.equal(r.routes.length,4);
 assert.ok(r.entries.length>0);
 assert.ok(r.entries.every(x=>x.text==='hilfe'&&x.dictionarySourceFamily==='bridge-derived'));
 assert.equal(r.entries.length,4);
 assert.equal(calls.filter(x=>x[2]==='de').length,4);
});
test('bridge fallback skips wrong paraphrases that lack reverse or subtitle confirmation',async()=>{
 const dict={localIndex:async()=>({pairs:{'pt-en':{},'en-de':{}}}),lookup:async(w,from,to)=>from==='pt'?[{text:'aid'}]:[{text:'traffic'}]};
 const r=await bridgeMock(dict)('ajuda','pt','de',[],[],'Wir brauchen Hilfe',[]);
 assert.equal(r.entries.length,0);
 assert.equal(r.status,'no-confirmed-match');
});
test('fully attested word does not generate extra bridge lookups',async()=>{
 const dict={localIndex:async()=>{throw new Error('should skip');},lookup:async()=>{throw new Error('should skip');}};
 const r=await bridgeMock(dict)('wort','de','en',[make('help')],[make('help','wiktionary-entry')],'we help',[]);
 assert.equal(r.status,'covered');
 assert.equal(r.attempted,0);
});
test('non-English to non-English pair can use Wiktionary→English→target local bridge',async()=>{
 const dict={localIndex:async()=>({pairs:{'en-de':{}}}),
  lookup:async (word,from,to)=>from==='en'&&to==='de'&&norm(word)==='help'?[{text:'Hilfe'}]:[]};
 const fn=bridgeMock(dict,{wiktionaryVocabularyCandidates:async()=>[{text:'to help (someone)'}]});
 const r=await fn('ajuda','pt','de',[],[],'Ich brauche Hilfe',[]);
 assert.equal(r.attempted,1);
 assert.equal(r.routes[0].pivot,'wiktionary-en');
 assert.equal(r.entries[0].text,'Hilfe');
 assert.equal(r.entries[0].dictionarySourceFamily,'bridge-derived');
});
test('Wiktionary-English bridge does not invent a third publisher',()=>{
 const r=rank({offline:[make('plain')],bridge:[{text:'clear',bridgeVia:'wiktionary-en',confirmed:true}],
  translatedContext:'The answer is clear',sourceLanguage:'pt',targetLanguage:'de',word:'word'});
 assert.equal(r.standardText,'plain');
 assert.equal(r.ranked.find(x=>x.text==='clear').lexicalSources.length,1);
});
