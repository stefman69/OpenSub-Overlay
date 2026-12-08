#!/usr/bin/env python3
"""Evidence-conservative phrase/grammar catalog from the bundled OpenSub language packs.

Scans ALL direct dictionary directions for candidate headword patterns, but only
ships manually reviewed, bounded rule templates. The aggregate scan itself does
not magically establish the meaning of a separated source expression.

No network, user words, telemetry, or generated 'third dictionary' publishers.
"""
from __future__ import annotations
import argparse, collections, gzip, json, pathlib, re, time, zipfile, hashlib

# German separable verbs. A lemma's headword MUST be attested in the installed
# German->English dictionary, and the selected sentence must contain both forms.
# Surface rules are deliberately explicit: guessing conjugations is unsafe.
GERMAN_VERBS = [
 ('wehtun', ['tue','tut','tust','tun','tat','tatest','tatet','taten'], ['weh'], 'hurt or ache', 4),
 ('aufstehen', ['stehe','stehst','steht','stehen','stand','standen'], ['auf'], 'to get up or stand up', 7),
 ('anrufen', ['rufe','rufst','ruft','rufen','rief','riefen'], ['an'], 'to call someone', 8),
 ('anfangen', ['fange','fängst','fängt','fangen','fing','fingen'], ['an'], 'to begin or start', 8),
 ('mitmachen', ['mache','machst','macht','machen','machte','machten'], ['mit'], 'to participate', 8),
 ('teilnehmen', ['nehme','nimmst','nimmt','nehmen','nahm','nahmen'], ['teil'], 'to take part', 8),
 ('zumachen', ['mache','machst','macht','machen','machte','machten'], ['zu'], 'to close', 7),
 ('aufmachen', ['mache','machst','macht','machen','machte','machten'], ['auf'], 'to open', 7),
 ('einladen', ['lade','lädst','lädt','laden','lud','luden'], ['ein'], 'to invite', 8),
 ('zuhören', ['höre','hörst','hört','hören','hörte','hörten'], ['zu'], 'to listen', 8),
 ('zurückkommen', ['komme','kommst','kommt','kommen','kam','kamen'], ['zurück'], 'to return', 9),
 ('aussehen', ['sehe','siehst','sieht','sehen','sah','sahen'], ['aus'], 'to look or appear', 7),
 ('ausmachen', ['mache','machst','macht','machen','machte','machten'], ['aus'], 'to switch off or make up', 7),
 ('weggehen', ['gehe','gehst','geht','gehen','ging','gingen'], ['weg'], 'to go away', 7),
 ('aufhören', ['höre','hörst','hört','hören','hörte','hörten'], ['auf'], 'to stop', 7),
 ('aufwachen', ['wache','wachst','wacht','wachen','wachte','wachten'], ['auf'], 'to wake up', 7),
 ('einschlafen', ['schlafe','schläfst','schläft','schlafen','schlief','schliefen'], ['ein'], 'to fall asleep', 7),
 ('vorbeikommen', ['komme','kommst','kommt','kommen','kam','kamen'], ['vorbei'], 'to come by', 8),
]

# Translation hints below are ENGLISH EXPLANATIONS, not hard-coded target-language
# translations and never represent another lexical publisher. Avoid inference
# on clauses where the context disagrees with the pattern.
PAIRED = [
 ('tr','hem-hem',['hem'],['hem'],'both … and','The repeated hem includes both things or actions.'),
 ('tr','ya-ya',['ya'],['ya'],'either … or','The repeated ya introduces two alternatives.'),
 ('de','weder-noch',['weder'],['noch'],'neither … nor', 'The two parts jointly exclude both alternatives.'),
 ('de','entweder-oder',['entweder'],['oder'],'either … or', 'The two parts present alternatives.'),
 ('de','nicht-nur-sondern-auch',['nicht','nur'],['sondern','auch'],'not only … but also','The second part adds information beyond the first.'),
 ('fr','ne-pas',['ne','n'],['pas'],'not','French standard negation uses ne … pas; ne may be omitted in informal speech.'),
 ('fr','ne-jamais',['ne','n'],['jamais'],'never','Ne … jamais negates an action over time.'),
 ('fr','ni-ni',['ni'],['ni'],'neither … nor','Repeated ni links two negative alternatives.'),
 ('es','ni-ni',['ni'],['ni'],'neither … nor','Repeated ni excludes both alternatives.'),
 ('it','ne-ne',['né'],['né'],'neither … nor','Repeated né links two negative alternatives.'),
 ('pt','nem-nem',['nem'],['nem'],'neither … nor','Repeated nem links two negative alternatives.'),
 ('ro','nici-nici',['nici'],['nici'],'neither … nor','Repeated nici excludes both alternatives.'),
 ('tr','ne-ne',['ne'],['ne'],'neither … nor','Repeated ne links two negative alternatives, not the ordinary question word meaning.'),
 ('nl','noch-noch',['noch'],['noch'],'neither … nor','Repeated noch excludes both alternatives.'),
 ('sv','varken-eller',['varken'],['eller'],'neither … nor','The two parts jointly exclude both alternatives.'),
 ('da','hverken-eller',['hverken'],['eller'],'neither … nor','The two parts jointly exclude both alternatives.'),
 ('no','verken-eller',['verken'],['eller'],'neither … nor','The two parts jointly exclude both alternatives.'),
 ('pl','ani-ani',['ani'],['ani'],'neither … nor','Repeated ani excludes both alternatives.'),
 ('cs','ani-ani',['ani'],['ani'],'neither … nor','Repeated ani excludes both alternatives.'),
 ('ru','ni-ni',['ни'],['ни'],'neither … nor','Repeated ни excludes both alternatives.'),
 ('uk','ni-ni',['ні'],['ні'],'neither … nor','Repeated ні excludes both alternatives.'),
 ('el','oute-oute',['ούτε'],['ούτε'],'neither … nor','Repeated ούτε excludes both alternatives.'),
 ('bg','nito-nito',['нито'],['нито'],'neither … nor','Repeated нито excludes both alternatives.'),
 ('hu','sem-sem',['sem'],['sem'],'neither … nor','Repeated sem links negative alternatives.'),
 ('en','neither-nor',['neither'],['nor'],'neither … nor','The two parts jointly exclude both alternatives.'),
 ('en','not-only-but-also',['not','only'],['but','also'],'not only … but also','The second part adds a further point.'),
 ('en','either-or',['either'],['or'],'either … or','The two parts present alternatives.'),
]

REPEATED = [
 ('de','doch-doch','doch','yes, actually', 'Repeated doch can emphatically contradict a negative claim; context determines whether that is intended.'),
 ('en','no-no','no','no, no', 'Repetition emphasizes or corrects a refusal; tone and context determine the force.'),
 ('tr','yavas-yavas','yavaş','little by little', 'Repeated yavaş yavaş usually describes a gradual or slow action.'),
 ('id','hati-hati','hati','be careful', 'Reduplicated hati-hati is a caution, not simply two uses of the word heart.'),
 ('ms','hati-hati','hati','be careful', 'Reduplicated hati-hati expresses caution.'),
 ('id','orang-orang','orang','people', 'Reduplication can mark plural reference; it does not always do so for every Indonesian word.'),
 ('ms','orang-orang','orang','people', 'Reduplication can mark a plural group.'),
 ('ko','ppalli-ppalli','빨리','quickly', 'Repeating 빨리 adds urgency; it does not create a second lexical source.'),
 ('ja','mada-mada','まだ','not yet / still', 'Repeating まだ can emphasize that something is not yet sufficient; the pragmatic meaning depends on context.'),
]

AMBIGUOUS = [
 ('de','doch','Doch can contradict a negative assertion (roughly “yes, actually”), but elsewhere can mean “however” or add emphasis. Use the surrounding dialogue; it has no universal one-word English equivalent.'),
 ('de','ja','Ja may mean “yes” or function as a modal particle indicating something the speaker treats as known; check the context.'),
 ('tr','ya','Turkish ya can be a discourse particle or part of a question/exclamation; its meaning depends on surrounding words and tone.'),
 ('fr','si','French si can affirm something against a negative question (“yes, actually”), but it can also mean “if”.'),
 ('es','ya','Spanish ya often concerns a change of state (“already”, “now”, “not anymore”); the best translation depends on the verb and context.'),
 ('ja','よ','Japanese sentence-final よ adds speaker emphasis or information status; it is not always translated as a separate English word.'),
 ('ko','요','Korean 요 often marks politeness and may not have a direct word-for-word translation.'),
 ('en','well','Well can introduce hesitation, qualification, or a response, beyond the adjective or adverb meaning.'),
]

def scan(zf, direct_prefix='dictionary-packs/'):
    dictionary_names=[n for n in zf.namelist() if n.startswith(direct_prefix) and n.endswith('.json.gz')
                      and re.search(r'/[0-9]+\.json\.gz$', n)]
    by_pair=collections.defaultdict(lambda:collections.Counter())
    samples=collections.defaultdict(list)
    lemma_attestation={}
    lexicalized_repetitions={}
    total_headwords=0
    for idx,name in enumerate(dictionary_names):
        pair=name.split('/')[1]
        try:
            data=json.loads(gzip.decompress(zf.read(name)))
        except (ValueError, OSError) as exc:
            raise RuntimeError(f'INVALID_SHARD {name}: {exc}')
        by_pair[pair]['shards']+=1
        by_pair[pair]['headwords']+=len(data)
        total_headwords+=len(data)
        for word, senses in data.items():
            if re.search(r'\s',word):
                by_pair[pair]['multiword_headwords']+=1
                if len(samples[pair])<4:samples[pair].append(word)
            if re.search(r'[\-‐‑–]',word): by_pair[pair]['hyphenated_headwords']+=1
            parts=re.split(r'[\-‐‑–\s]+',word)
            if len(parts)==2 and parts[0].casefold()==parts[1].casefold() and len(parts[0])>=2:
                by_pair[pair]['reduplicated_headwords']+=1
                if len(samples[pair])<4:samples[pair].append(word)
                # A source headword X-X is DIRECTLY attested, but its gloss is
                # not a grammatical explanation. Never infer X+X means plural.
                if pair.endswith('-en') and isinstance(senses,dict) and len(word)<=45:
                    glosses=[]
                    for sensesList in senses.values():
                        if isinstance(sensesList,list):
                            for gloss in sensesList[:8]:
                                if not isinstance(gloss,str):continue
                                gloss=gloss.strip()
                                if (2<=len(gloss)<=65 and len(gloss.split())<=8 and
                                    not any(x in gloss for x in '<>#{}\\') and gloss not in glosses):
                                    glosses.append(gloss)
                    if glosses:
                        src=pair[:-3]
                        lexicalized_repetitions[(src,word.casefold())]=(src,word,parts[0],glosses[:4],pair)
            # English glosses containing whitespace can suggest an idiom but do
            # not prove that the SOURCE is composed of separated words.
            if isinstance(senses,dict) and any(isinstance(v,list) and any(' ' in item for item in v[:16] if isinstance(item,str)) for v in senses.values()):
                by_pair[pair]['heads_with_multiword_gloss']+=1
            if pair=='de-en' and word in {x[0] for x in GERMAN_VERBS}:
                lemma_attestation[word]=senses
        if idx % 1500 == 0 and idx:
            print('SCAN_PROGRESS',idx,'of',len(dictionary_names),'shards',total_headwords,'headwords',flush=True)
    return by_pair,samples,lemma_attestation,lexicalized_repetitions,total_headwords,len(dictionary_names)

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--dictionary-zip',type=pathlib.Path,required=True)
    ap.add_argument('--output',type=pathlib.Path,required=True)
    args=ap.parse_args()
    start=time.monotonic()
    with zipfile.ZipFile(args.dictionary_zip) as zf:
        by_pair,samples,attested,repeats,total_headwords,shards=scan(zf)
    output=args.output
    output.mkdir(parents=True,exist_ok=True)
    rules=[]
    for lemma,heads,tails,hint,gap in GERMAN_VERBS:
        if lemma not in attested:continue
        rules.append(dict(id=f'de-sep-{lemma}',language='de',kind='separable-verb',lemma=lemma,
            head=heads,tail=tails,maxGap=gap,englishHint=hint,
            explanation=f'The two parts form the separable verb {lemma}; its meaning comes from the whole verb, not from translating each part separately.',
            provenance=['curated-grammar','attested-de-en-headword'],requiresTranslationSupport=(lemma != 'wehtun'),
            verifiedTextbook=(lemma == 'wehtun'),
            sourceUrl=('https://grammis.ids-mannheim.de/verbs/view/401208' if lemma == 'wehtun' else '')))
    for lang,id,left,right,hint,explain in PAIRED:
        rules.append(dict(id=f'{lang}-paired-{id}',language=lang,kind='paired',head=left,tail=right,
            maxGap=17,englishHint=hint,explanation=explain,
            provenance=['reviewed-grammar-pattern'],requiresTranslationSupport=True,
            verifiedTextbook=(lang == 'de' and id in {'weder-noch','entweder-oder','nicht-nur-sondern-auch'}) or
                             (lang == 'tr' and id in {'hem-hem','ne-ne','ya-ya'}),
            sourceUrl=('https://dict.leo.org/grammatik/deutsch/Wort/Konjunktion/Gebrauch/mehrteilig.xml?lang=de' if lang == 'de' else
                      'https://www.turkishtextbook.com/lesson/both-and-neither-nor/' if lang == 'tr' else '')))
    for lang,id,word,hint,explain in REPEATED:
        rules.append(dict(id=f'{lang}-repeat-{id}',language=lang,kind='reduplication',head=[word],tail=[word],
            maxGap=1,englishHint=hint,explanation=explain,
            provenance=['reviewed-grammar-pattern'],requiresTranslationSupport=True,verifiedTextbook=False))
    for lang,word,explain in AMBIGUOUS:
        rules.append(dict(id=f'{lang}-pragmatic-{word}',language=lang,kind='discourse',head=[word],tail=[],
            maxGap=0,englishHint='',explanation=explain,
            provenance=['reviewed-grammar-usage'],requiresTranslationSupport=False,verifiedTextbook=False))
    for lang,word,part,glosses,pair in sorted(repeats.values()):
        # These are mechanically mined, not textbook-reviewed constructions.
        # They are only eligible when the selected word appears EXACTLY with a
        # hyphen and the target-language subtitle independently matches.
        rules.append(dict(id=f'{lang}-lexrep-{hashlib.sha256(word.encode()).hexdigest()[:12]}',
            language=lang,kind='lexicalized-reduplication',head=[part],tail=[part],
            maxGap=0,englishHint=glosses[0],glosses=glosses,
            explanation=f'{word} is a dictionary-attested fixed doubled form (for example, “{glosses[0]}”). Doubling does not always mean plural or emphasis.',
            provenance=['packed-direct-dictionary',pair,'auto-mined-single-publisher'],
            verifiedTextbook=False,requiresTranslationSupport=True,sourceUrl=''))
    # The English hints never count as lexical sources. The lemma dictionary
    # and actual subtitle support are checked in the runtime before promotion.
    catalog={'formatVersion':1,'buildId':'v21-grammar-'+hashlib.sha256(json.dumps(rules,ensure_ascii=False,sort_keys=True).encode()).hexdigest()[:14],
      'roles':{'catalog':'contextual phrase/grammar recognition, not additional lexical publisher',
               'sourceScan':'candidate discovery only; unattested semantic matches are not promoted',
               'priority':'Only exact, cited textbook patterns override a single-token dictionary; all other rules need contextual corroboration'},
      'rules':rules,'scan':{'pairs':len(by_pair),'headwordOccurrences':total_headwords,'shards':shards,
                         'patterns':len(rules),'lexicalizedDoubles':len(repeats),'languages':sorted(set(x['language'] for x in rules))}}
    (output/'patterns.json').write_text(json.dumps(catalog,ensure_ascii=False,separators=(',',':')),encoding='utf8')
    top=sorted(by_pair.items(),key=lambda p:p[1]['heads_with_multiword_gloss'],reverse=True)
    (output/'audit.json').write_text(json.dumps({'scan':catalog['scan'],'pairs':{p:dict(c) for p,c in sorted(by_pair.items())},
       'examples':dict(samples),'attestedGermanLemmas':sorted(attested)},ensure_ascii=False,indent=2),encoding='utf8')
    lines=['# OpenSub V21: multilingual expression discovery and conservative recognition','',
     'This is an **audit of the original installed dictionary data**; it does not claim all glosses are independently certified idioms.','',
     f'- Pairs scanned: **{len(by_pair)}**; source headword occurrences: **{total_headwords:,}**; compressed shards: **{shards:,}**.',
     f'- Catalog patterns: **{len(rules)}** in **{len(catalog["scan"]["languages"])}** languages (including **{len(repeats)}** automatically mined dictionary-attested doubles, which require subtitle support).',
     f'- German separable-verb lemmas verified in bundled de-en lexicon: **{len(attested)}/{len(GERMAN_VERBS)}**.',
     f'- Source headwords containing literal whitespace: **{sum(v["multiword_headwords"] for v in by_pair.values()):,}**.',
     f'- Source headwords containing hyphens: **{sum(v["hyphenated_headwords"] for v in by_pair.values()):,}**.',
     f'- Reduplicated source headwords: **{sum(v["reduplicated_headwords"] for v in by_pair.values()):,}**.',
     '', '## Most multiword target-gloss coverage (not grammar validation)','',
     '| Pair | Headwords | With multiword gloss | Source multiword headwords |','|---|---:|---:|---:|']
    for pair,c in top[:30]:lines.append(f'| {pair} | {c["headwords"]:,} | {c["heads_with_multiword_gloss"]:,} | {c["multiword_headwords"]:,} |')
    lines+=['','## Safety boundaries','',
      '- A target gloss containing spaces is NOT proof that the source is a discontinuous expression.',
      '- Templates match bounded spans within a sentence; individual components are highlighted but never uploaded as standalone corrections.',
      '- Literal pattern recognition is separate from lexical evidence. A separable-verb lemma only displaces a single-word candidate after subtitle support.',
      '- No inferred phrase counts as a new independent dictionary publisher or a community correction.',
      '- Language-specific explanation coverage is intentionally incomplete; unreviewed patterns from the 383 directions remain audit candidates only.',
      '',f'Scan duration (seconds): {time.monotonic()-start:.1f}.','']
    (output/'AUDIT.md').write_text('\n'.join(lines),encoding='utf8')
    print('PASS_V21_EXPRESSION_SCAN',json.dumps(catalog['scan'],ensure_ascii=False),'elapsed_s',round(time.monotonic()-start,1),flush=True)

if __name__=='__main__': main()
