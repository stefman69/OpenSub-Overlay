import {readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const here=dirname(fileURLToPath(import.meta.url));
const source=readFileSync(join(here,'offscreen.js'),'utf8');
const panel=readFileSync(join(here,'content.js'),'utf8');
const catalog=JSON.parse(readFileSync(join(here,'dictionary-packs/superdictionary/grammar/patterns.json'),'utf8'));
const begin=source.indexOf('function phraseGrammarTokensV21('),end=source.indexOf('\nasync function calculateContextualVocabularyOptions(');
assert.ok(begin>0&&end>begin);
const {phraseGrammarMatchV21}=runInNewContext(source.slice(begin,end)+'\n({phraseGrammarMatchV21})',{baseLanguageCode:s=>String(s||'').split('-')[0].toLowerCase()});
const look=(text,src,tr,ctx,translated,extra={})=>phraseGrammarMatchV21(catalog.rules,{text,sourceLanguage:src,targetLanguage:tr,sourceContext:ctx,translatedContext:translated,...extra});
const chooser=runInNewContext(panel.slice(panel.indexOf('  function dictionaryFirstVocabularyChoice('),panel.indexOf('  function mergePanelTranslationOptions('))+'\ndictionaryFirstVocabularyChoice',{
  cleanVocabularyTranslationText:s=>String(s||'').trim()});

test('actual dictionary scan provides provenance-tagged patterns, not invented independent dictionary votes',()=>{
 assert.equal(catalog.scan.pairs,437); assert.equal(catalog.scan.headwordOccurrences,7344315);
 assert.equal(catalog.scan.patterns,214); assert.equal(catalog.scan.lexicalizedDoubles,152);
 assert.ok(catalog.rules.every(r=>r.language&&r.id&&r.explanation&&r.provenance));
 assert.ok(catalog.rules.every(r=>!r.lexicalSources));
 assert.equal(catalog.rules.find(r=>r.id==='de-sep-wehtun').verifiedTextbook,true);
});
test('tut ... weh overrides individual tut and weh even with intervening words (within four words)',()=>{
 const sentence='Mein Arm tut mir seit gestern sehr weh.';
 for(const word of ['tut','weh']) {
  const hit=look(word,'de','en',sentence,'My arm has been hurting since yesterday.');
  assert.equal(hit?.override,true);assert.equal(hit?.id,'de-sep-wehtun');
  assert.equal(hit?.display,'tut … weh'); assert.deepEqual([...hit.indices],[2,7]);
  assert.ok(/wehtun/.test(hit.explanation));
 }
});
test('tut weh recognizes matching subtitle inflection without treating context as another dictionary publisher',()=>{
 const r=look('tut','de','en','Mein Kopf tut noch sehr weh.','My head really hurts.');
 assert.equal(r?.preferred,'hurts');assert.equal(r?.matchedTextbook,true);
 assert.ok(!('lexicalSources' in r));
});
test('wrong gap, wrong order, separate clauses, absent half do not trigger construction',()=>{
 assert.equal(look('tut','de','en','Das tut mir nach dieser sehr schweren langen Aufgabe schon weh.','It hurts'),null);
 assert.equal(look('weh','de','en','Weh tut mir alles.','It hurts'),null);
 assert.equal(look('tut','de','en','Er tut. Es ist weh.','He does. It hurts'),null);
 assert.equal(look('tut','de','en','Er tut gar nichts.','He does nothing'),null);
});
test('doch doch with a prior negative response becomes a contradiction, not two yes votes',()=>{
 const hit=look('doch','de','en','Doch, doch!','Yes, actually!',{previousSourceContext:'Nein, das kann nicht sein.'});
 assert.equal(hit?.id,'de-repeat-doch-doch');assert.equal(hit?.override,true);
 assert.equal(hit?.preferred,'yes, actually');
});
test('without negative conversational context, doch doch is explained but not force-translated',()=>{
 const hit=look('doch','de','en','Doch, doch!','Well, well!');
 assert.equal(hit?.id,'de-repeat-doch-doch');assert.equal(hit?.override,false);
 const only=look('doch','de','en','Das ist doch gut.','That is good.');
 assert.equal(only?.kind,'discourse');assert.equal(only?.override,false);
});
test('German and Turkish paired constructions can outrank isolated meanings',()=>{
 const de=look('weder','de','en','Ich nehme weder Tee noch Kaffee.','I want neither tea nor coffee.');
 assert.equal(de?.override,true);assert.match(de.display,/weder … noch/);
 const tr=look('ne','tr','en','Ne çok sıcak ne de çok soğuk.','Neither very hot nor very cold.');
 assert.equal(tr?.override,true);assert.equal(tr.id,'tr-paired-ne-ne');
 const both=look('hem','tr','en','Hem çalışıyorum hem okuyorum.','I both work and study.');
 assert.equal(both?.override,true);
 const either=look('ya','tr','en','Ya şimdi ya yarın.','Either now or tomorrow.');
 assert.equal(either?.override,true);
});
test('Indonesian and Malay hyphenated reduplication works when the entire form is clicked',()=>{
 const id=look('hati-hati','id','en','Hati-hati di jalan.','Be careful on the road.');
 assert.equal(id?.id,'id-repeat-hati-hati');assert.equal(id?.override,true);
 assert.equal(id?.display,'Hati-hati');
 assert.match(id.explanation,/caution/i);
 const ms=look('orang-orang','ms','en','Orang-orang datang.','People arrived.');
 assert.equal(ms?.id,'ms-repeat-orang-orang');assert.equal(ms?.override,true);
});
test('unspaced Korean and Japanese repetitions are recognized without segmenting arbitrary CJK',()=>{
 assert.equal(look('빨리빨리','ko','en','빨리빨리 가요!','Go quickly!')?.override,true);
 assert.equal(look('まだまだ','ja','en','まだまだだ。','Still not there.')?.id,'ja-repeat-mada-mada');
 assert.equal(look('빨리','ko','en','빨리 가요!','Go quickly!'),null);
});
test('grammar does not inject English meanings when target is Korean',()=>{
 const r=look('tut','de','ko','Das tut mir weh.','아파요.');
 assert.equal(r?.override,false);assert.equal(r?.preferred,'');assert.ok(r?.explanation);
});
test('verified construction outranks a wrong high-confidence single-word dictionary; community overrides all',()=>{
 const phrase={override:true,preferred:'hurts'};
 const wrong={standardText:'does',dictionaryCandidates:[{text:'does'}],phraseGrammar:phrase,
    consensusCandidates:[{text:'does',lexicalSources:['FreeDict','Wiktionary','Other'],subtitle:false}]};
 assert.equal(chooser(wrong).selected,'hurts');
 assert.equal(chooser({...wrong,communityPromoted:true,standardText:'aches'}).selected,'aches');
});
test('the word popup highlights linked text and suppresses community reports of generated constructions',()=>{
 assert.match(panel,/phraseGrammar/);
 assert.match(panel,/!lookup\.phraseGrammar && panel\._opensubLookupUserEdited/);
 assert.match(panel,/text-decoration-style:dotted/);
 assert.match(panel,/Selected expression/);
});

test('dictionary-attested lexicalized doubling does not generate artificial plurals',()=>{
 const hit=look('jari-jari','id','en','Hitung jari-jari lingkaran.','Calculate the radius of the circle.');
 assert.equal(hit?.kind,'lexicalized-reduplication');
 assert.equal(hit?.override,true);
 assert.equal(hit?.preferred,'radius');
 assert.match(hit.explanation,/Doubling does not always/);
 const noHyphen=look('jari','id','en','Jari jari lingkaran','radius');
 assert.equal(noHyphen?.id?.includes('lexrep')||false,false);
});
test('two identical source words do not share an unrelated later expression',()=>{
 const sentence='Er tut etwas, sie tut mir weh.';
 const first=look('tut','de','en',sentence,'He does something; she hurts me.',{sourceWordIndex:1});
 assert.equal(first,null);
 const second=look('tut','de','en',sentence,'He does something; she hurts me.',{sourceWordIndex:4});
 assert.equal(second?.id,'de-sep-wehtun');
});
test('Japanese and Korean word segmentation can select one component of contiguous repetition',()=>{
 const ja=look('まだ','ja','en','まだまだだ。','Still not done.');
 assert.equal(ja?.id,'ja-repeat-mada-mada');
 const ko=look('빨리','ko','en','빨리빨리 가!','Go quickly!');
 assert.equal(ko?.id,'ko-repeat-ppalli-ppalli');
});
