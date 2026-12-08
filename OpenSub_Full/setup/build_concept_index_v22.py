#!/usr/bin/env python3
"""Build a standalone ranked English-gloss concept index from the installed licensed dictionaries.

Only lexical source heads that really appear in L->English packs are emitted.
The English->L pack is reciprocal evidence, not an independent vote. No network.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import pathlib
import re
import sys
from collections import defaultdict

FIELDS = ('lower', 'upper', 'wikdictLower', 'wikdictUpper', 'kaikkiLower', 'kaikkiUpper')
ENGLISH = re.compile(r"^[a-z][a-z' -]{0,39}$")


def norm(word):
    import unicodedata
    return unicodedata.normalize('NFKC', str(word)).strip().casefold().replace('’', "'")


def gloss_ok(word):
    return bool(ENGLISH.fullmatch(word) and len(word.split()) <= 2 and '  ' not in word)


def term_ok(word):
    return 1 <= len(word) <= 52 and len(word.split()) <= 3 and not any(
        ord(char) < 32 or char in '<>{}[]' for char in word)


def shard_for(value, count):
    # Same FNV-1a over UTF-16 code units as JS String.charCodeAt().
    h = 2166136261
    data = value.encode('utf-16-le', 'surrogatepass')
    for i in range(0, len(data), 2):
        unit = data[i] | (data[i + 1] << 8)
        h = ((h ^ unit) * 16777619) & 0xffffffff
    return h % count


def senses(row, limit):
    seen = set()
    for field in FIELDS:
        values = row.get(field, [])
        if not isinstance(values, list):
            continue
        for value in values:
            cleaned = norm(value)
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                yield cleaned
                if len(seen) >= limit:
                    return


def read_pair(root, pair, shards):
    for i in range(shards):
        filename = root / pair / f'{i}.json.gz'
        if not filename.is_file():
            raise RuntimeError(f'STOP_V22_MISSING_SHARD {filename}')
        with gzip.open(filename, 'rt', encoding='utf8') as handle:
            data = json.load(handle)
        if not isinstance(data, dict):
            raise RuntimeError(f'STOP_V22_BAD_SHARD {filename}')
        yield data


def save_shards(root, kind, lang, entries, count):
    buckets = [dict() for _ in range(count)]
    for word, values in entries.items():
        buckets[shard_for(word, count)][word] = values
    folder = root / kind / lang
    folder.mkdir(parents=True, exist_ok=True)
    for idx, bucket in enumerate(buckets):
        (folder / f'{idx}.json').write_text(
            json.dumps(bucket, ensure_ascii=False, separators=(',', ':'), sort_keys=True), encoding='utf8')


def build(source, destination, count):
    index_path = source / 'index.json'
    source_bytes = index_path.read_bytes()
    source_index = json.loads(source_bytes)
    pairs = source_index['pairs']
    languages = {}
    for language in sorted({pair[:-3] for pair in pairs if pair.endswith('-en')} - {'en'}):
        forward = pairs.get(f'{language}-en')
        if not forward:
            continue
        # Reverse pack corroborates one already-attested L->English sense.
        reverse = defaultdict(dict)
        en_pair = pairs.get(f'en-{language}')
        if en_pair:
            for contents in read_pair(source, f'en-{language}', en_pair['shards']):
                for english, row in contents.items():
                    gloss = norm(english)
                    if not gloss_ok(gloss):
                        continue
                    for rank, foreign in enumerate(senses(row, 40)):
                        if not term_ok(foreign):
                            continue
                        earlier = reverse[gloss].get(foreign)
                        if earlier is None or earlier > rank:
                            reverse[gloss][foreign] = rank
        lex = {}
        glosses = defaultdict(list)
        for contents in read_pair(source, f'{language}-en', forward['shards']):
            for original, row in contents.items():
                word = norm(original)
                if not term_ok(word):
                    continue
                hits = [g for g in senses(row, 8) if gloss_ok(g)]
                if not hits:
                    continue
                # Duplicate normalized case forms combine, never overwrite.
                stored = lex.setdefault(word, [])
                known = {g for g, _ in stored}
                for gloss in hits:
                    if gloss not in known and len(stored) < 6:
                        stored.append([gloss, len(stored)])
                        known.add(gloss)
        for word, hits in lex.items():
            for gloss, rank in hits:
                reciprocal_rank = reverse.get(gloss, {}).get(word, -1)
                glosses[gloss].append([word, rank, reciprocal_rank])
        ranked = {}
        for gloss, candidates in glosses.items():
            # Source-side sense rank outweighs even a misleading first entry
            # in the reverse dictionary (e.g. en->ko water lists 수 before 물).
            candidates.sort(key=lambda row: (row[1], 0 if row[2] >= 0 else 1,
                row[2] if row[2] >= 0 else 999, len(row[0]), row[0]))
            ranked[gloss] = candidates[:12]
        save_shards(destination, 'lex', language, lex, count)
        save_shards(destination, 'gloss', language, ranked, count)
        languages[language] = {'words':len(lex), 'englishConcepts':len(ranked),
            'reciprocalConcepts':sum(any(x[2] >= 0 for x in vs) for vs in ranked.values())}
        print('BUILT_V22_CONCEPT', language, languages[language], flush=True)
    meta = {'formatVersion':1, 'kind':'opensub-ranked-english-concept-index',
        'sourceIndexSha256':hashlib.sha256(source_bytes).hexdigest(), 'shards':count,
        'languages':languages, 'limits':{'glossesPerSource':6, 'targetsPerGloss':12},
        'independentPublisherVotes':0}
    meta['buildId'] = hashlib.sha256(json.dumps(meta,sort_keys=True).encode()).hexdigest()[:16]
    (destination / 'index.json').write_text(
        json.dumps(meta,ensure_ascii=False,separators=(',', ':'),sort_keys=True),encoding='utf8')
    print('PASS_V22_CONCEPT_INDEX',len(languages),'languages',sum(x['words'] for x in languages.values()),
          'lexical heads',flush=True)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--dictionary-root',type=pathlib.Path,required=True)
    p.add_argument('--output',type=pathlib.Path,required=True)
    p.add_argument('--shards',type=int,default=32)
    args = p.parse_args()
    if args.shards < 8 or args.shards > 128:
        raise RuntimeError('STOP_V22_BAD_SHARD_COUNT')
    if args.output.exists():
        raise RuntimeError('STOP_V22_OUTPUT_EXISTS')
    args.output.mkdir(parents=True)
    build(args.dictionary_root,args.output,args.shards)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(str(exc) if str(exc).startswith('STOP_') else
              f'STOP_V22_{type(exc).__name__} {exc}',file=sys.stderr,flush=True)
        sys.exit(2)
