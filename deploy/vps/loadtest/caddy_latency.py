import sys, json, re, collections
by = collections.defaultdict(list); allr=[]; status=collections.Counter(); n=0; tmin=tmax=None
idre = re.compile(r'/[A-Za-z0-9_-]{15,}(?=/|$)')
for line in sys.stdin:
    i=line.find('{')
    if i<0: continue
    try: e=json.loads(line[i:])
    except Exception: continue
    if e.get('msg')!='handled request': continue
    r=e.get('request',{}); uri=r.get('uri','')
    if not uri.startswith('/api/'): continue
    ts=e.get('ts'); tmin=ts if tmin is None else min(tmin,ts); tmax=ts if tmax is None else max(tmax,ts)
    d=e.get('duration',0)*1000; st=e.get('status',0); status[st//100]+=1; n+=1
    p=idre.sub('/:id', uri.split('?')[0]); key=r.get('method','')+' '+p
    by[key].append(d); allr.append(d)
def pct(a,q):
    a=sorted(a); return a[min(len(a)-1,int(q*len(a)))]
import datetime  # usage: sudo sh -c 'cat /var/log/nirantar/caddy/access.log' | python3 caddy_latency.py  (logs before the logs release: docker compose -p nirantar logs --no-log-prefix --since 24h caddy)
print('requests',n,'span', datetime.datetime.fromtimestamp(tmin or 0, datetime.timezone.utc), '->', datetime.datetime.fromtimestamp(tmax or 0, datetime.timezone.utc))
print('status classes', dict(status))
if allr: print('ALL p50 %.0f p95 %.0f p99 %.0f max %.0f ms' % (pct(allr,.5),pct(allr,.95),pct(allr,.99),max(allr)))
print('--- top by p95 (n>=20)')
rows=[(k,len(v),pct(v,.5),pct(v,.95),max(v),sum(1 for x in v if x>2000)) for k,v in by.items() if len(v)>=20]
for k,c,p5,p95,mx,slow in sorted(rows,key=lambda x:-x[3])[:30]: print('%6d p50 %6.0f p95 %7.0f max %7.0f >2s %4d  %s'%(c,p5,p95,mx,slow,k[:110]))
print('--- top by volume')
for k,c,p5,p95,mx,slow in sorted(rows,key=lambda x:-x[1])[:20]: print('%6d p50 %6.0f p95 %7.0f max %7.0f >2s %4d  %s'%(c,p5,p95,mx,slow,k[:110]))
print('--- any request >2s, by route')
s=collections.Counter()
for k,v in by.items():
  for x in v:
    if x>2000: s[k]+=1
for k,c in s.most_common(25): print(c, k[:120])
