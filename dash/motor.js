// Motor de fórmulas do dash: mesma semântica das planilhas (vazio, IFERROR, divisão por zero)
const Motor=(()=>{
  const cache=new Map(), ERR={erro:1};
  function tokens(s){const o=[];const rx=/\s*(?:(\d+(?:\.\d+)?)|\{([^}]+)\}|"([^"]*)"|([A-Z]+)(?=\()|(<>|<=|>=|[-+*\/()<>=;%&]))/gy;let m;rx.lastIndex=0;
    while(rx.lastIndex<s.length){const p=rx.lastIndex;m=rx.exec(s);if(!m){if(!s.slice(p).trim())break;throw Error('fórmula: '+s)}
      o.push(m[1]!=null?{n:+m[1]}:m[2]!=null?{r:m[2]}:m[3]!=null?{s:m[3]}:m[4]?{f:m[4]}:{o:m[5]})}return o}
  function parse(src){if(cache.has(src))return cache.get(src);const t=tokens(src);let i=0;const is=x=>t[i]&&t[i].o===x;
    const cmp=()=>{let a=add();while(t[i]&&['<>','<=','>=','<','>','='].includes(t[i].o)){const op=t[i++].o;a=[op,a,add()]}return a};
    const add=()=>{let a=mul();while(is('+')||is('-')){const op=t[i++].o;a=[op,a,mul()]}return a};
    const mul=()=>{let a=un();while(is('*')||is('/')){const op=t[i++].o;a=[op,a,un()]}return a};
    const un=()=>{if(is('-')){i++;return['neg',un()]}if(is('+')){i++;return un()}let a=at();while(is('%')){i++;a=['/',a,['n',100]]}return a};
    const at=()=>{const k=t[i++];if(!k)throw Error('fim '+src);if('n'in k)return['n',k.n];if('r'in k)return['r',k.r];if('s'in k)return['s',k.s];
      if(k.f){i++;const a=[];while(!is(')')){a.push(is(';')||is(')')?['s','']:cmp());if(is(';')){i++;if(is(')'))a.push(['s',''])}}i++;return['f',k.f,a]}
      if(k.o==='('){const a=cmp();i++;return a}throw Error('token '+src)};
    const r=cmp();if(i<t.length)throw Error('sobra '+src);cache.set(src,r);return r}
  const num=v=>{if(v===ERR)throw ERR;if(v==null)return 0;if(v===true)return 1;if(v===false)return 0;if(typeof v==='number')return v;throw ERR};
  function ev(a,g){switch(a[0]){case'n':case's':return a[1];case'r':return g(a[1]);case'neg':return-num(ev(a[1],g));
    case'+':return num(ev(a[1],g))+num(ev(a[2],g));case'-':return num(ev(a[1],g))-num(ev(a[2],g));case'*':return num(ev(a[1],g))*num(ev(a[2],g));
    case'/':{const x=num(ev(a[1],g)),y=num(ev(a[2],g));if(!y)throw ERR;return x/y}
    case'f':{const[,f,p]=a;
      if(f==='IFERROR'){try{const v=ev(p[0],g);if(v===ERR)throw ERR;return v}catch(e){if(e!==ERR)throw e;return p[1]?ev(p[1],g):''}}
      if(f==='IF')return cond(ev(p[0],g))?ev(p[1],g):p[2]?ev(p[2],g):false;
      if(f==='ISNUMBER'){try{return typeof ev(p[0],g)==='number'}catch(e){if(e===ERR)return false;throw e}}
      if(f==='AND')return p.every(x=>cond(ev(x,g)));if(f==='OR')return p.some(x=>cond(ev(x,g)));
      const v=p.map(x=>ev(x,g)).filter(x=>typeof x==='number');
      if(f==='SUM')return v.reduce((s,x)=>s+x,0);if(f==='COUNT')return v.length;if(f==='MAX')return Math.max(0,...v);if(f==='AVERAGE'){if(!v.length)throw ERR;return v.reduce((s,x)=>s+x,0)/v.length}
      throw Error('função '+f)}
    default:{let x=ev(a[1],g),y=ev(a[2],g);if(x==null&&y==='')x='';if(y==null&&x==='')y='';if(x==null)x=0;if(y==null)y=0;const tx=typeof x==='string',ty=typeof y==='string';
      if(tx!==ty)return a[0]==='<>'?true:a[0]==='='?false:a[0][0]==='<'?ty:tx;
      switch(a[0]){case'=':return x===y;case'<>':return x!==y;case'<':return x<y;case'>':return x>y;case'<=':return x<=y;default:return x>=y}}}}
  const cond=v=>{if(typeof v==='string')throw ERR;return!!num(v)};
  // calcula(op, ano, get) -> devolve função (id,mes) com memória; get devolve valor gravado ou null
  function calc(linhas,formula,get){const por=new Map(linhas.map(l=>[l.id,l])),mem=new Map(),emAndamento=new Set();
    const val=(id,m)=>{const k=id+'|'+m;if(mem.has(k))return mem.get(k);const l=por.get(id);if(!l)return null;let v=get(id,m);
      if(v==null){const f=formula(l,m);if(f){if(emAndamento.has(k))return 0;emAndamento.add(k);try{v=ev(parse(f),val2(m));if(v===''||typeof v==='boolean')v=v===''?'':null}catch(e){if(e!==ERR)throw e;v=ERR}emAndamento.delete(k)}}
      mem.set(k,v);return v};
    const val2=m=>id=>{const v=val(id,m);if(v===ERR)throw ERR;return v};
    return(id,m)=>{const v=val(id,m);return typeof v==='number'&&isFinite(v)?v:null}}
  const um=(f,g)=>{try{const v=ev(parse(f),g);return typeof v==='number'&&isFinite(v)?v:null}catch(e){if(e===ERR)return null;throw e}};
  return{calc,um,parse,refs:f=>[...f.matchAll(/\{([^}]+)\}/g)].map(m=>m[1])}
})();
if(typeof module!=='undefined')module.exports=Motor;
