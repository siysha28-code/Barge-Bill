# independent re-check from raw PDF text, sharing no code with the tool
import subprocess,glob,re,math,os,datetime as dt
os.chdir(os.path.dirname(os.path.abspath(__file__)))
D={'05':5.124,'06':4.606,'07':4.700,'08':5.253}
tot=0;disp=[];esc={}
n=lambda s:float(s.replace(',','').replace('$',''))
for f in sorted(glob.glob('../data/invoices/*.pdf')):
    t=subprocess.run(['pdftotext','-layout',f,'-'],capture_output=True,text=True).stdout
    if not t.strip(): tot+=7200; continue
    num=re.search(r'Number:\s+(\S+)',t)[1]
    if num.startswith('CM'): tot-=600; continue
    tot+=n(re.findall(r'(?:Total|Invoice Amount):?[^$\n]*\$([\d,.]+)',t)[-1])
    ohio='Ohio Valley Stone' in t
    for l in t.splitlines():
        p=l.split()
        if not p or not p[0].startswith('PRT'): continue
        if num.startswith('FR'):
            amt=n(p[-1]); bt=n(p[-2]); at=n(p[-3])
            if 'Escalator' in l: r=round((D[p[1][:2]]-2.5)*(1.4 if ohio else 1.75)+1e-9,2)
            else: r={'Gulf':19.85 if ohio else 18.40,'River':16.65,'Tensas':12.9}['Gulf' if 'Gulf Terminal' in t else 'River' if 'River Road' in t else 'Tensas']
            owe=round(r*max(at,1500)+1e-9,2)
        elif num.startswith('DA'):
            m=re.findall(r'(\d\d)/(\d\d) (\d\d):00',re.sub(r'\s+',' ',l)); ts=[dt.datetime(2026,int(a),int(b),int(c)) for a,b,c in m]
            tot_d=0;h=0
            for s,e in ((ts[0],ts[1]),(ts[2],ts[3])):
                k=math.ceil((e-s).total_seconds()/86400); tot_d+=k
                h+=sum((s+dt.timedelta(i)).strftime('%m-%d') in('05-25','07-04','09-07') for i in range(k))
            owe=300*max(0,tot_d-8-h); amt=n(p[-1])
        else: continue
        if abs(owe-amt)>0.011: disp.append((num,p[0],amt,owe))
print(round(tot,2)); [print(d) for d in disp]; print(round(sum(a-o for *_,a,o in disp),2))
