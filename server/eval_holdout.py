"""Real holdout evaluation for QuickMark classifier plugins. No synthetic results.
Usage: python eval_holdout.py --manifest holdout.csv --plugin my_model --recall 0.90
Manifest CSV columns: path,label,split,generator,kind
label: ai or human; split: train/validation/holdout; kind: photo/HDR/screenshot/CGI/etc.
Use disjoint subjects and generators between training and holdout. Only holdout rows are evaluated.
The plugin must expose predict(PIL.Image)->dict with ai_probability in [0,1].
"""
import argparse
import csv
import importlib
import io
import math
import random
from collections import defaultdict
from pathlib import Path
from PIL import Image, ImageEnhance

def augment(im, name):
    im=im.convert('RGB')
    if name=='jpeg':
        b=io.BytesIO(); im.save(b,format='JPEG',quality=60); b.seek(0); return Image.open(b).convert('RGB')
    if name=='resize':
        w,h=im.size; return im.resize((max(1,w//2),max(1,h//2)))
    if name=='crop':
        w,h=im.size; return im.crop((w//10,h//10,max(w//10+1,9*w//10),max(h//10+1,9*h//10)))
    return im

def auc(y,s):
    pos=[v for label,v in zip(y,s) if label==1]
    neg=[v for label,v in zip(y,s) if label==0]
    if not pos or not neg:return None
    return sum(1 if p>n else .5 if p==n else 0 for p in pos for n in neg)/(len(pos)*len(neg))

def fpr_at_recall(y,s,target):
    pos=sorted((v for label,v in zip(y,s) if label==1),reverse=True)
    neg=[v for label,v in zip(y,s) if label==0]
    if not pos or not neg:return None
    threshold=pos[min(len(pos)-1,math.ceil(target*len(pos))-1)]
    return {'fpr':sum(v>=threshold for v in neg)/len(neg),'threshold':threshold,'observed_recall':sum(v>=threshold for v in pos)/len(pos)}

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--manifest',required=True);ap.add_argument('--plugin',required=True);ap.add_argument('--recall',type=float,default=.90);ap.add_argument('--heldout-generator',action='append',default=[])
    args=ap.parse_args()
    if not 0<args.recall<=1:ap.error('--recall must be in (0,1]')
    plugin=importlib.import_module(args.plugin)
    with open(args.manifest,newline='',encoding='utf-8') as f: rows=list(csv.DictReader(f))
    rows=[r for r in rows if r.get('split')=='holdout' and (not args.heldout_generator or r.get('generator') in args.heldout_generator or r.get('label')=='human')]
    if not rows: raise SystemExit('No matching holdout rows; no metrics computed')
    groups=defaultdict(lambda:([],[]))
    for r in rows:
        if r['label'] not in ('ai','human'):raise ValueError('Invalid label')
        with Image.open(r['path']) as source: im=source.convert('RGB')
        for variant in ('original','jpeg','resize','crop'):
            pred=plugin.predict(augment(im,variant))
            prob=pred.get('ai_probability')
            if not isinstance(prob,(int,float)) or not math.isfinite(prob) or not 0<=prob<=1:raise ValueError('Plugin must return real ai_probability in [0,1]')
            for key in (('overall',variant),(r.get('kind','unknown'),variant),(r.get('generator','unknown'),variant)):
                groups[key][0].append(int(r['label']=='ai'));groups[key][1].append(float(prob))
    for key,(y,s) in sorted(groups.items()):
        print(key,'n=',len(y),'AUROC=',auc(y,s),'FPR@recall=',fpr_at_recall(y,s,args.recall))
    print('Important: report sample counts, holdout provenance, confidence intervals and model version before making accuracy claims.')

if __name__=='__main__':main()
