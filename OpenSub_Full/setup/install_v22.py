#!/usr/bin/env python3
"""Apply OpenSub V22 to an existing unpacked Full extension without clearing its profile.

Preflight: python3 -u install_v22.py --extension-dir /path/to/OpenSub --preflight
Install:   python3 -u install_v22.py --extension-dir /path/to/OpenSub
No network; the complete uncompressed superdictionary is in this package.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import pathlib
import shutil
import sys
import tempfile
import zipfile

HERE=pathlib.Path(__file__).resolve().parent
SOURCE=(HERE/'extension') if (HERE/'extension/manifest.json').is_file() else HERE.parent
CODE=('manifest.json','dictionary_packs.js','vocab.js','offscreen.js','content.js')


def fail(reason):
    raise RuntimeError('STOP_V22_'+reason)


def verify(dest):
    if not dest.is_dir():
        fail('EXTENSION_DIRECTORY_MISSING '+str(dest))
    for name in CODE:
        if not (SOURCE/name).is_file() or not (dest/name).is_file():
            fail('CODE_FILE_MISSING '+name)
    old=json.loads((dest/'manifest.json').read_text(encoding='utf8'))
    new=json.loads((SOURCE/'manifest.json').read_text(encoding='utf8'))
    if old.get('manifest_version')!=3 or old.get('name')!=new.get('name'):
        fail('NOT_MATCHING_FULL_EXTENSION')
    if new.get('version')!='1.0.25':
        fail('PACKAGE_MANIFEST_WRONG')
    index=(dest/'dictionary-packs/index.json')
    if not index.is_file():
        fail('ORIGINAL_BILINGUAL_DICTIONARY_MISSING')
    sha=hashlib.sha256(index.read_bytes()).hexdigest()
    data=SOURCE/'dictionary-packs/superdictionary'
    try:
        direct=json.loads((data/'direct/index.json').read_text('utf8'))
        inferred=json.loads((data/'inferred/index.json').read_text('utf8'))
        concept=json.loads((data/'concept/index.json').read_text('utf8'))
        grammar=json.loads((data/'grammar/patterns.json').read_text('utf8'))
    except Exception as ex:
        fail('SUPERDICTIONARY_INDEX_MISSING '+str(ex))
    if not (sha==direct.get('sourceIndexSha256')==concept.get('sourceIndexSha256')):
        fail('ORIGINAL_DICTIONARY_INDEX_MISMATCH')
    if inferred.get('seedBuildId')!=direct.get('buildId'):
        fail('MESH_INFERENCE_MISMATCH')
    if len(concept.get('languages',{}))!=40 or concept.get('independentPublisherVotes')!=0:
        fail('CONCEPT_INDEX_INVALID')
    if not grammar.get('rules'):
        fail('GRAMMAR_MISSING')
    for lang in concept['languages']:
        for kind in ('lex','gloss'):
            for n in range(concept['shards']):
                if not (data/'concept'/kind/lang/(str(n)+'.json')).is_file():
                    fail(f'CONCEPT_SHARD_MISSING_{kind}_{lang}_{n}')
    if shutil.disk_usage(dest.parent).free < 750*1024**2:
        fail('FREE_SPACE_BELOW_750MB')
    print('PASS_V22_PREFLIGHT','current',old['version'],'target',new['version'],
          'dictionary_pairs',len(json.loads(index.read_text('utf8'))['pairs']),
          'concept_languages',len(concept['languages']),'dictionary_index_sha256',sha,flush=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--extension-dir',required=True,type=pathlib.Path)
    parser.add_argument('--preflight',action='store_true')
    a=parser.parse_args()
    dest=a.extension_dir.expanduser().resolve()
    verify(dest)
    if a.preflight:
        print('DONE_V22_PREFLIGHT_READ_ONLY',flush=True)
        return
    staging=pathlib.Path(tempfile.mkdtemp(prefix='opensub-v22-stage-',dir=dest.parent))
    stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
    backup=dest.parent/f'OpenSub_V22_CODE_BACKUP_{stamp}.zip'
    old_data=dest.parent/f'OpenSub_SUPERDICTIONARY_BEFORE_V22_{stamp}'
    target_data=dest/'dictionary-packs/superdictionary'
    code_backed=False
    old_data_moved=False
    new_data_moved=False
    try:
        print('PHASE_V22_STAGE_COMPLETE_UNCOMPRESSED_DICTIONARIES',flush=True)
        shutil.copytree(SOURCE/'dictionary-packs/superdictionary',staging/'superdictionary')
        for name in CODE:
            shutil.copy2(SOURCE/name,staging/name)
        with zipfile.ZipFile(backup,'w',compression=zipfile.ZIP_DEFLATED) as z:
            for name in CODE:
                z.write(dest/name,arcname=name)
        code_backed=True
        print('SAFE_V22_CODE_BACKUP',backup,flush=True)
        if target_data.exists():
            os.replace(target_data,old_data)
            old_data_moved=True
        os.replace(staging/'superdictionary',target_data)
        new_data_moved=True
        for name in CODE:
            incoming=dest/(name+'.opensub-v22-new')
            shutil.copy2(staging/name,incoming)
            os.replace(incoming,dest/name)
            print('PATCHED_V22',name,flush=True)
        if json.loads((dest/'manifest.json').read_text('utf8'))['version']!='1.0.25':
            fail('POSTINSTALL_MANIFEST_MISMATCH')
        print('DONE_V22_INSTALLED','version','1.0.25','backups_retained',
              str(backup),str(old_data) if old_data_moved else 'none',flush=True)
    except Exception:
        if code_backed:
            with zipfile.ZipFile(backup) as z:
                for name in CODE:
                    restore=dest/(name+'.opensub-v22-restore')
                    restore.write_bytes(z.read(name))
                    os.replace(restore,dest/name)
            print('ROLLBACK_V22_CODE',flush=True)
        if new_data_moved and target_data.exists():
            # Data is in the staging directory until rollback completes.
            os.replace(target_data,staging/'superdictionary')
        if old_data_moved:
            os.replace(old_data,target_data)
        print('ROLLBACK_V22_DATA',flush=True)
        raise
    finally:
        shutil.rmtree(staging,ignore_errors=True)


if __name__=='__main__':
    try:
        main()
    except Exception as ex:
        print(str(ex) if str(ex).startswith('STOP_') else
              'STOP_V22_'+type(ex).__name__+' '+str(ex),file=sys.stderr,flush=True)
        raise SystemExit(2)
