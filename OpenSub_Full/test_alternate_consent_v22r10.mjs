import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('./content.js', import.meta.url),'utf8');
const start = source.indexOf('    const selectOption = (option, button) => {');
const end = source.indexOf('    for (const option of list) {',start);
assert.ok(start>=0&&end>start,'actual alternate selection handler found');
const selection = source.slice(start,end) + '\n({selectOption})';

function fakeAlternative(firstMeaning='head') {
  let refreshes=0;
  const text={value:firstMeaning};
  const current={textContent:'',dataset:{}};
  const label={textContent:''};
  const manual={value:''};
  const save={disabled:true};
  const box={querySelectorAll(){return []}};
  const panel={_opensubAlternateChoiceMade:false,_opensubLookupUserEdited:false,
    _opensubUpdateContribute(){refreshes++},
    querySelector(query){
      return {
        '.opensub-vocab-choice-label':label,
        '[data-field="manual-translation"]':manual,
        '[data-action="save"]':save,
        '[data-field="original"]':{value:'Kopf'},
        '[data-field="translations"]':text
      }[query];
    }};
  const {selectOption}=runInNewContext(selection,{
    panel,translationInput:text,current,box,
    showManualVocabularyInput(){},closeVocabularyOptions(){},
    cleanVocabularyTranslationText:value=>String(value||'').trim(),
    splitVocabularyAnswers:value=>String(value||'').trim()?[value]:[]
  });
  return {selectOption,panel,text,label,current,save,get refreshes(){return refreshes}};
}

test('a different alternate is deliberately user-selected and signals consent',()=>{
  const mock=fakeAlternative('mind');
  mock.selectOption({text:'head',label:'3 sources + context'},
    {classList:{add(){}}});
  assert.equal(mock.panel._opensubAlternateChoiceMade,true);
  assert.equal(mock.panel._opensubLookupUserEdited,true);
  assert.equal(mock.text.value,'head');
  assert.equal(mock.label.textContent,'Selected meaning · 3 sources + context');
  assert.equal(mock.refreshes,1);
  assert.equal(mock.save.disabled,false);
});

test('clicking the already-selected meaning does not count as an alternate change',()=>{
  const mock=fakeAlternative('head');
  mock.selectOption({text:'head',label:'3 sources'},null);
  assert.equal(mock.panel._opensubAlternateChoiceMade,false);
  assert.equal(mock.panel._opensubLookupUserEdited,true);
});

test('a deliberate alternate shows the offer even without an initial dictionary standard',()=>{
  const begin=source.indexOf('    const showFirstCorrectionOffer = () => {');
  const finish=source.indexOf('    panel._opensubShowFirstCorrectionOffer = showFirstCorrectionOffer;',begin);
  assert.ok(begin>=0&&finish>begin);
  const intro={classList:{hidden:true,remove(name){if(name==='hidden')this.hidden=false}}};
  const panel={isConnected:true,_opensubCommunityStatusReady:true,
    _opensubCommunityDecision:'undecided',_opensubCommunityOfferDismissed:false,
    _opensubAlternateChoiceMade:true,_opensubCorrectionEligible(){return false}};
  const {showFirstCorrectionOffer}=runInNewContext(source.slice(begin,finish)+'\n({showFirstCorrectionOffer})',{panel,intro});
  showFirstCorrectionOffer();
  assert.equal(intro.classList.hidden,false);
});
