# independent re-check from raw PDF text, sharing no code with the tool
import subprocess,glob,re,math,os,tempfile,datetime as dt
os.chdir(os.path.dirname(os.path.abspath(__file__)))
# diesel prices come from the saved EIA file, invoice figures only from the PDFs
y=re.search(r'2026:\s*\[([\d.,]+)\]',open('../data/diesel.js').read())[1]
D={f'{i:02d}':float(v) for i,v in enumerate(y.split(','),1)}
def ocr(f):
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(['pdftoppm','-r','300','-png',f,d+'/p'],check=True)
        return '\n'.join(subprocess.run(['tesseract',p,'stdout','--psm','6'],capture_output=True,text=True,check=True).stdout for p in sorted(glob.glob(d+'/p*.png')))
tot=0;disp=[];esc={}
n=lambda s:float(s.replace(',','').replace('$',''))
for f in sorted(glob.glob('../data/invoices/*.pdf')):
    t=subprocess.run(['pdftotext','-layout',f,'-'],capture_output=True,text=True).stdout
    if not t.strip(): t=ocr(f)  # scanned invoice (needs tesseract)
    num=re.search(r'Number:\s+(\S+)',t)[1]
    if num.startswith('CM'): tot-=n(re.search(r'Credit amount:[^$\n]*\$\s?([\d,.]+)',t)[1]); continue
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
            seq=[]
            for s,e in ((ts[0],ts[1]),(ts[2],ts[3])):
                k=math.ceil((e-s).total_seconds()/86400)
                seq+=[(s+dt.timedelta(i)).strftime('%m-%d') for i in range(k)]
            # holidays save free time only while free time is running; after that they are charged
            left=8;net=0
            for d in seq:
                if left>0:
                    if d not in('05-25','07-04','09-07'): left-=1
                else: net+=1
            owe=300*net; amt=n(p[-1])
        else: continue
        if abs(owe-amt)>0.011: disp.append((num,p[0],amt,owe))
print(round(tot,2)); [print(d) for d in disp]; print(round(sum(a-o for *_,a,o in disp),2))
