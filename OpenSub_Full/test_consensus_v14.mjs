import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const root = new URL('.', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');
const norm = text => String(text || '').trim().normalize('NFKC').toLocaleLowerCase();
const tokens = text => norm(text).match(/[\p{L}\p{M}]+/gu) || [];
const inContext = (word, subtitle) => {
  const words = tokens(subtitle);
  const wanted = tokens(word);
  if (!wanted.length) return false;
  return words.some((_, i) => wanted.every((part, j) => part === words[i + j]));
};
const mock = {
  cleanVocabularyCandidateText: text => String(text || '').trim(),
  cleanVocabularyTranslationText: text => String(text || '').trim(),
  cleanLookupTranslationText: text => String(text || '').trim(),
  normalizedCacheWord:norm, normalizedVocabularyTokens:tokens,
  vocabularyLiteralPhraseInContext:inContext,
  vocabularyPhraseOccursInContext:inContext,
  baseLanguageCode:code => String(code).split('-')[0].toLowerCase(),
  normalizeAnswer:norm,
  exactContextSpan: (text, context) => inContext(text,context) ? text : '',
  exactPanelContextSpan: (text, context) => inContext(text,context) ? text : ''
};
function extract(source, start, end, symbol) {
  const begin = source.indexOf(start);
  const finish = source.indexOf(end, begin + start.length);
  assert.ok(begin >= 0 && finish > begin, `${symbol}: function boundaries found`);
  return runInNewContext(`${source.slice(begin, finish)}\n${symbol}`, mock);
}
const engine = read('offscreen.js');
const panel = read('content.js');
const practice = read('vocab.js');
const publisherHelpers = runInNewContext(`${engine.slice(engine.indexOf('function vocabularyConsensusSenseText('),engine.indexOf('// A second dictionary is useful only if'))}\n({vocabularyConsensusSenseText,vocabularyConsensusSenseKey,vocabularyPublisherFamily})`, mock);
Object.assign(mock, publisherHelpers);
const rank = extract(engine, 'function rankVocabularySenseConsensus(', '\nasync function reciprocalOfflineVocabularyEvidence(', 'rankVocabularySenseConsensus');
const choose = extract(panel, 'function dictionaryFirstVocabularyChoice(', '\n  function mergePanelTranslationOptions(', 'dictionaryFirstVocabularyChoice');
const mergePanel = extract(panel, 'function mergePanelTranslationOptions(', '\n  async function openVocabularyLookup(', 'mergePanelTranslationOptions');
const mergePractice = extract(practice, 'function mergedLookupOptions(', '\nfunction renderInteractiveText(', 'mergedLookupOptions');
const dict = (meaning, source = 'freedict') => ({text:meaning, dictionaryEvidence:source});

test('dictionary wins against repeated forms of the SAME subtitle evidence (de-en)', () => {
  const result = rank({offline:[dict('house'), dict('family')], translatedContext:'family',
    pretranslatedCue:{text:'family'}, modelStandard:'family', isolated:'family',
    sourceLanguage:'de', targetLanguage:'en', word:'Haus'});
  assert.equal(result.standardText, 'house');
  assert.equal(result.ranked.find(x => x.text === 'family').contextualCorroborated, false);
});

test('a second dictionary sense wins with separate reference AND context (de-en)', () => {
  const result = rank({offline:[dict('house'), dict('family')],
    reference:[dict('family','wiktionary-entry')], translatedContext:'family',
    sourceLanguage:'de', targetLanguage:'en', word:'Haus'});
  assert.equal(result.standardText, 'family');
  assert.equal(result.standardLexicalSources.length, 2);
  assert.ok(result.standardSources.includes('Translated subtitle'));
});

test('separate reference without subtitle does not veto core (fr-es)', () => {
  const result = rank({offline:[dict('maison'), dict('familia')],
    reference:[dict('familia','wiktionary-entry')], translatedContext:'hola',
    sourceLanguage:'fr', targetLanguage:'es', word:'maison'});
  assert.equal(result.standardText, 'maison');
});

test('reverse dictionary + subtitle can corroborate a nonprimary sense in any pair', () => {
  for (const [sourceLanguage,targetLanguage] of [['fr','es'],['en','it'],['ja','en']]) {
    const result = rank({offline:[dict('first'),dict('second')],
      reciprocal:[{text:'second',rank:1}], translatedContext:'second',
      sourceLanguage,targetLanguage,word:'word'});
    assert.equal(result.standardText, 'second', `${sourceLanguage}-${targetLanguage}`);
    assert.equal(result.standardLexicalSources.length, 1);
  }
});

test('reverse-cue guess only displaces a weak bridge when exact and ranked high', () => {
  const weak = [dict('ordinary','freedict-english-pivot')];
  const unsupported = rank({offline:weak,reverseCue:[{text:'rescue',reverseRank:9,exactSourceMatch:false}],
    translatedContext:'rescue',sourceLanguage:'sv',targetLanguage:'pt',word:'ord'});
  assert.equal(unsupported.standardText, 'ordinary');
  const corroborated = rank({offline:weak,reverseCue:[{text:'rescue',reverseRank:1,exactSourceMatch:true}],
    translatedContext:'rescue',sourceLanguage:'sv',targetLanguage:'pt',word:'ord'});
  assert.equal(corroborated.standardText, 'rescue');
});

test('one Wiktionary data family is not counted as two independent sources', () => {
  const result = rank({offline:[dict('house','wikdict-local'),dict('family','wikdict-local')],
    reference:[dict('family','wiktionary-entry')],translatedContext:'family',
    sourceLanguage:'fr',targetLanguage:'en',word:'maison'});
  assert.equal(result.standardText, 'house');
  const family = result.ranked.find(x=>x.text==='family');
  assert.equal(family.wiktionaryIndependent,false);
  assert.equal(family.lexicalSources.length,1);
});

test('popup honors corroborated engine winner and keeps dictionary senses for flashcards', () => {
  const response = {standardText:'family', dictionaryCandidates:[{text:'house'},{text:'family'}],
    consensusCandidates:[{text:'family',subtitle:true,contextualCorroborated:true,
      lexicalSources:['Offline dictionary','Wiktionary reference']}]};
  const selection=choose(response);
  assert.equal(selection.selected,'family');
  assert.equal(selection.contextualCorroborated,true);
  assert.equal(JSON.stringify(selection.dictionaryMeanings),JSON.stringify(['house','family']));
});

test('popup refuses context only, including when backend emits a misleading standard', () => {
  const response = {standardText:'family', contextText:'family',contextVerified:true,
    dictionaryCandidates:[{text:'house'},{text:'family'}],
    consensusCandidates:[{text:'family',subtitle:true,contextualCorroborated:false,lexicalSources:['Offline dictionary']}]};
  assert.equal(choose(response).selected,'house');
});

test('dropdown preserves the compact 2 sources + context label when aligned', () => {
  const list=mergePanel([{text:'family',label:'2 sources + context'}],
    'house','family','family','family','family',['Offline dictionary','Wiktionary reference','Translated subtitle']);
  assert.equal(list.options[0].text,'family');
  assert.equal(list.options[0].label,'2 sources + context');
});

test('Context Practice ranks the same consensus first and retains cue alternative', () => {
  const list=mergePractice([{text:'family',label:'2 sources + context'}],
    'house','family','family','family','family');
  assert.equal(list.options[0].text,'family');
  assert.equal(list.options[0].label,'2 sources + context');
});

test('deep result cache is invalidated; original WikDict order survives fast lookup', () => {
  assert.match(engine,/VOCAB_CORE_REVISION\s*\=\s*22/);
  assert.match(engine,/const standardCandidate = initialStandardCandidate;/);
  assert.doesNotMatch(engine,/vote\.score \+= 4\.2/);
});


test('real reported regression: helfen does NOT show befriend when help is independently attested in the subtitle', () => {
 const result=rank({offline:[dict('befriend'),dict('help'),dict('assist')],
   reciprocal:[{text:'befriend',rank:4}],reference:[dict('help','wiktionary-entry'),dict('assist','wiktionary-entry')],
   translatedContext:'We will help you.',sourceContext:'Wir werden dir helfen.',
   sourceLanguage:'de',targetLanguage:'en',word:'helfen'});
 assert.equal(result.standardText,'help');
 const bad=result.ranked.find(x=>x.text==='befriend');
 assert.equal(bad.lexicalSources.length,1,'backward same-family lookup is NOT second publisher');
 assert.ok(bad.sourceLabels.some(x=>x.startsWith('Bidirectional dictionary')));
 const good=result.ranked.find(x=>x.text==='help');
 assert.equal(good.lexicalSources.length,2);
});

test('a verified top reference wins over anomalous first offline entry in unrelated language pairs', () => {
 for(const [src,dst,wrong,good] of [['es','en','befriend','assist'],['fr','en','friend','support'],['pt','en','embrace','aid']]){
   const result=rank({offline:[dict(wrong),dict(good)],
     reciprocal:[{text:wrong,rank:4}],reference:[dict(good,'wiktionary-entry')],
     translatedContext:`They ${good} us`,sourceLanguage:src,targetLanguage:dst,word:'sourceword'});
   assert.equal(result.standardText,good,`${src}->${dst}`);
 }
});

test('reverse dictionary exact phrase can rescue unranked translation without calling same publisher two sources', () => {
 for(const [src,dst] of [['de','en'],['fr','pt'],['es','it']]){
  const result=rank({offline:[dict('wrong')],reverseCue:[{text:'correct',reverseRank:1,exactSourceMatch:true}],
    translatedContext:'correct',sourceLanguage:src,targetLanguage:dst,word:'sourceword'});
  assert.equal(result.standardText,'correct');
  const winner=result.ranked.find(x=>x.text==='correct');
  assert.equal(winner.lexicalSources.length,1);
  assert.equal(winner.reverseCrossCheck,true);
 }
});

test('context alone still cannot override a first dictionary sense even if isolated and model agree', () => {
 const result=rank({offline:[dict('help'),dict('befriend')],translatedContext:'befriend',
   isolated:'befriend',modelStandard:'befriend',pretranslatedCue:{text:'befriend'},
   sourceLanguage:'de',targetLanguage:'en',word:'helfen'});
 assert.equal(result.standardText,'help');
});

test('source badges never describe reverse-only checks as independent publishers', () => {
 const result=rank({offline:[dict('assist')],reciprocal:[{text:'assist',rank:1}],translatedContext:'assist'});
 assert.equal(result.ranked[0].lexicalSources.length,1);
 assert.equal(result.ranked[0].reverseCrossCheck,true);
});

// Extract the real runtime label builder, rather than restating the formatting
// algorithm in a test. Provider names remain stored in diagnostic sourceLabels.
const labelStart = engine.indexOf('  const consensusLabel = (text, fallback');
const labelEnd = engine.indexOf('  const validOptions = uniqueCandidateOptions(', labelStart);
assert.ok(labelStart > 0 && labelEnd > labelStart, 'runtime label builder is available');
const labelBuilder = runInNewContext(`(function(candidate) {
  const targetLanguage = 'en';
  const decorated = {...candidate, displaySourceCount: (candidate.lexicalSources?.length || 0) +
    (candidate.reverseCrossCheck && !candidate.lexicalSources?.includes('Reverse dictionary') ? 1 : 0)};
  const consensusByText = new Map([[vocabularyConsensusSenseKey(candidate.text, targetLanguage), decorated]]);
  ${engine.slice(labelStart, labelEnd)}
  return consensusLabel(candidate.text);
})`, mock);

test('source badges show only numeric verification counts, without naming dictionaries', () => {
  const candidate = {text:'help', lexicalSources:['Offline dictionary','Wiktionary reference','Another independent reference'],
    subtitle:true,reverseCrossCheck:true, isolated:true};
  assert.equal(labelBuilder(candidate), '4 sources + context');
  assert.equal(labelBuilder({...candidate, lexicalSources:['Offline dictionary','Wiktionary reference'], subtitle:false}), '3 sources');
  assert.equal(labelBuilder({...candidate, lexicalSources:['Offline dictionary']}), '2 sources + context');
});

test('a same-family reverse lookup is not visually counted as a second independent source', () => {
  const candidate={text:'support',lexicalSources:['Offline dictionary'],reverseCrossCheck:true,subtitle:true};
  assert.equal(labelBuilder(candidate),'2 sources + context');
  assert.equal(labelBuilder({...candidate,subtitle:false}),'2 sources');
});

test('subtitle alone never pretends to be dictionary verification', () => {
  assert.equal(labelBuilder({text:'guess',lexicalSources:[],subtitle:true}),'Context · unverified');
  assert.equal(labelBuilder({text:'guess',lexicalSources:[],subtitle:false}),'Verified alternative');
});

test('manual/selected option dropdown displays compact labels and does not re-append context', () => {
  const responseOptions=[{text:'assist',label:'3 sources + context'},{text:'aid',label:'2 sources'}];
  const popup=mergePanel(responseOptions,'quick','assist','We assist','assist','assist',[]);
  assert.equal(popup.options[0].label,'3 sources + context');
  assert.equal(popup.options[1].label,'2 sources');
  const practiceList=mergePractice(responseOptions,'quick','aid','We aid','assist','assist');
  assert.equal(practiceList.options[0].label,'3 sources + context');
  assert.equal(practiceList.options[1].label,'2 sources + context');
});

test('ranked evidence and detailed internal diagnostic sources remain untouched', () => {
  const result=rank({offline:[dict('befriend'),dict('help')],reference:[dict('help','wiktionary-entry')],
    reciprocal:[{text:'help',rank:1}],translatedContext:'We will help you',sourceLanguage:'de',targetLanguage:'en',word:'helfen'});
  assert.equal(result.standardText,'help');
  const chosen=result.ranked.find(x=>x.text==='help');
  assert.equal(chosen.lexicalSources.length,2);
  assert.ok(chosen.sourceLabels.includes('Translated subtitle'));
  assert.equal(labelBuilder(chosen),'3 sources + context');
  assert.match(panel,/Selected meaning · \$\{sourceCount\} source/);
});
