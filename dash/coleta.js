// Consultas aos conectores. Recebe chamar(servidor, ferramenta, argumentos) para rodar igual na página e na conferência
const Coleta=(()=>{
  // As origens adicionais podem vir da linha da operação ou da configuração interna opcional.
  function regrasLocais(){
    if(typeof require==='function'&&typeof __dirname==='string'){
      const arquivo=require('node:path').join(__dirname,'coleta-config.local.js');
      return require('node:fs').existsSync(arquivo)?require(arquivo).origensResto:[];
    }
    return globalThis.AcessoColetaConfig?.origensResto??[];
  }
  const regrasResto=regrasLocais();
  const dia=(a,m,d)=>`${a}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`, ult=(a,m)=>new Date(Date.UTC(a,m,0)).getUTCDate();
  const maisUm=s=>{const d=new Date(s+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10)};
  function janela(ano,mes,hoje){const i=dia(ano,mes,1),f=dia(ano,mes,ult(ano,mes));if(f<hoje)return{i,f};const d=new Date(hoje+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-1);const o=d.toISOString().slice(0,10);return o<i?null:{i,f:o,parcial:o.slice(8)+'/'+o.slice(5,7)}}
  const R={google:{referenceKey:'gads:top_campaigns',metrics:['metrics.cost_micros','metrics.conversions'],dimensions:['campaign'],limit:100},
    meta:{referenceKey:'fb_ads:insights_by_campaign',metrics:['spend','results','actions:onsite_conversion.lead_grouped','actions:onsite_conversion.messaging_conversation_started_7d','actions:offsite_conversion.fb_pixel_lead'],dimensions:['campaign'],limit:100},
    ga4:{referenceKey:'google_analytics_4:session_default_channel_group_datatable',metrics:['sessions','newUsers'],dimensions:['sessionDefaultChannelGroup'],limit:50}};
  // consultas necessárias para uma operação e um mês: chave -> {srv, tool, args, rotulo}
  function plano(op,j){const q=new Map(),c=op.contas||{};for(const l of op.linhas){const s=l.src;if(!s||!c[s.c])continue;
      if(R[s.c]){const k=s.c+'|'+c[s.c]+'|'+j.i+'|'+j.f;q.set(k,{srv:'Reportei',tool:'get_custom_table_data',args:{integrationId:c[s.c],start:j.i,end:j.f,...R[s.c]},fonte:{google:'Google Ads',meta:'Meta Ads',ga4:'GA4'}[s.c]})}
      else for(const[st,up]of consExpad(s)){const k=chE(c[s.c],st,up,j);q.set(k,{srv:'EXPAD',tool:'list_leads',args:{account_id:c[s.c],from:j.i+'T03:00:00Z',to:maisUm(j.f)+'T02:59:59Z',date_field:up?'update':'creation',limit:1,...(st?{status:st}:{})},fonte:'EXPAD'})}}
    return q}
  const chE=(ac,st,up,j)=>['expad',ac,st,up?1:0,j.i,j.f].join('|');
  const consExpad=s=>(s.src||s.tp||s.up)&&s.st?s.st.map(x=>[x,s.up]):[['',0]];
  const n=v=>{if(v&&typeof v==='object')v=v.value;const x=typeof v==='string'?parseFloat(v):v;return isFinite(x)?+x:0};
  // reduz a resposta a agregados (descarta a amostra de leads da EXPAD)
  function enxuga(k,p){if(typeof p==='string')try{p=JSON.parse(p)}catch{}if(!p||p.error)throw Object.assign(Error(p?.message||'resposta vazia'),{tipo:p?.type});
    if(k.startsWith('expad')){if(typeof p.found!=='number')throw Error('sem contagem');const g=f=>(p.facets?.[f]||[]).map(x=>Array.isArray(x)?x:[x.value,x.count]);return{found:p.found,status:g('status'),source:g('source'),type:g('type')}}
    if(p.rows_truncated)throw Error('resposta cortada');return{rows:p.rows||[]}}
  const PAGO=/^paid|cross-network|^display/i;
  function valor(l,op,j,res){const s=l.src,c=op.contas[s.c];
    if(R[s.c]){const r=res.get(s.c+'|'+c+'|'+j.i+'|'+j.f);if(!r||!r.rows.length)return null;
      if(s.c==='ga4'){const f={total:()=>1,novos:()=>1,pagas:x=>PAGO.test(x),google:x=>/^(paid search|cross-network)$/i.test(x),busca:x=>/^paid search$/i.test(x),social:x=>/^paid social$/i.test(x)}[s.m];return r.rows.filter(x=>f(x[0])).reduce((t,x)=>t+n(x[s.m==='novos'?2:1]),0)}
      const ok=x=>{const nome=String(x);return(!s.com||RegExp(s.com,'i').test(nome))&&(!s.sem||!RegExp(s.sem,'i').test(nome))&&(!s.nomes||s.nomes.some(y=>y.toLowerCase()===nome.trim().toLowerCase()))};
      const col=s.c==='google'?{spend:1,conv:2}[s.m]:{spend:1,res:2,form:3,msg:4,site:5}[s.m];return r.rows.filter(x=>ok(x[0])).reduce((t,x)=>t+n(x[col]),0)*(s.x||1)}
    const soma=(L,f)=>L.filter(x=>f(x[0])).reduce((t,x)=>t+x[1],0);const adicionais=s.resto_ignorar_origens??regrasResto.find(r=>r.cid===op.cid&&r.operacao===op.operacao)?.origens??[];
    const conhecidas=['GOOGLE_ADS','FACEBOOK_ADS',...adicionais];
    let t=0;for(const[st,up]of consExpad(s)){const r=res.get(chE(c,st,up,j));if(!r)return null;
      if(s.src||s.tp||s.up){if(s.src)t+=s.src==='resto'?r.found-soma(r.source,x=>conhecidas.includes(x)):soma(r.source,x=>s.src.includes(x));else if(s.tp)t+=soma(r.type,x=>x===s.tp);else t+=r.found}
      else t+=s.st?soma(r.status,x=>s.st.includes(x)):r.found}
    return t}
  return{janela,plano,enxuga,valor}
})();
if(typeof module!=='undefined')module.exports=Coleta;
