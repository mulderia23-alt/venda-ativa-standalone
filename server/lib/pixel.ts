// Pixel + UTMs do Venda Ativa (modelo UTMify, mapeado em 17/12/2026).
// Fluxo: preencher dados no painel -> Salvar gera o "Código do Pixel"
// (loader curto com globals pixelId/dashboardId) -> colar na página ->
// loader injeta o script remoto versionado daqui -> eventos chegam no
// coletor /api/events/collect e aparecem em Eventos/Resumo.
// O token da Conversions API NUNCA vai para a página: fica só no servidor.

export const PIXEL_SCRIPT_VERSION = 'v3';

export const UTM_KEYS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'src', 'sck', 'xcod'
] as const;
export const CLICK_ID_KEYS = ['fbclid', 'gclid', 'kclid', 'ttclid'] as const;

// Templates de parâmetros para colar no anúncio (nome|id, padrão UTMify).
export const UTM_TEMPLATES: Record<string, { label: string; template: string }> = {
  meta: {
    label: 'Meta (Facebook/Instagram)',
    template:
      'utm_source=FB&utm_campaign={{campaign.name}}|{{campaign.id}}&utm_medium={{adset.name}}|{{adset.id}}&utm_content={{ad.name}}|{{ad.id}}&utm_term={{placement}}'
  },
  google: {
    label: 'Google Ads',
    template:
      'utm_source=Google&utm_medium={adgroupname}&utm_campaign={campaignname}|{campaignid}&utm_content={creative}|{creative}&utm_term={keyword}'
  },
  kwai: {
    label: 'Kwai Ads',
    template:
      'utm_source=Kwai&utm_medium={{adset.name}}&utm_campaign={{campaign.name}}|{{campaign.id}}&utm_content={{ad.name}}|{{ad.id}}&utm_term={{placement}}'
  },
  tiktok: {
    label: 'TikTok Ads',
    template:
      'utm_source=TikTok&utm_medium=__AID_NAME__&utm_campaign=__CAMPAIGN_NAME__|__CAMPAIGN_ID__&utm_content=__CID_NAME__|__CID__&utm_term=__PLACEMENT__'
  },
  taboola: {
    label: 'Taboola',
    template:
      'utm_source=Taboola&utm_medium={site}&utm_campaign={campaign_name}|{campaign_id}&utm_content={title}|{item_id}&utm_term={thumbnail}'
  }
};

export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'pixel';
}

// Regra de detecção do InitiateCheckout (clique): contem = href contém o
// texto; contem_texto = texto visível do elemento contém; igual = href ou
// texto exatamente igual; regex = expressão regular sobre href+texto.
export function matchIcRule(
  ruleType: string,
  ruleText: string,
  href: string,
  text: string
): boolean {
  const needle = (ruleText || '').trim();
  if (!needle) return false;
  const h = href || '';
  const t = (text || '').trim();
  switch (ruleType) {
    case 'contem':
      return h.toLowerCase().includes(needle.toLowerCase());
    case 'contem_texto':
      return t.toLowerCase().includes(needle.toLowerCase());
    case 'igual':
      return h === needle || t.toLowerCase() === needle.toLowerCase();
    case 'regex':
      try {
        return new RegExp(needle, 'i').test(h + ' ' + t);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

// Loader curto que o painel gera ao salvar o pixel (colar no <head>).
export function pixelLoaderSnippet(origin: string, publicId: string, dashboardId = 1): string {
  return `<!-- Venda Ativa Pixel -->
<script>
window.vaPixelId = ${JSON.stringify(publicId)};
window.vaDashboardId = ${dashboardId};
(function(){var s=document.createElement('script');s.async=true;s.defer=true;
s.src=${JSON.stringify(`${origin}/api/pixel/script.js?v=${PIXEL_SCRIPT_VERSION}`)};
(document.head||document.documentElement).appendChild(s);})();
</script>
<!-- End Venda Ativa Pixel -->`;
}

// Script de UTMs gerado no painel: captura utm_*/src/sck/xcod/click IDs,
// persiste (cookie + localStorage) e reescreve os hrefs de checkout
// anexando os parâmetros — é ele que conecta a página à plataforma de
// venda (Wiapy): a venda volta pelo webhook já com as UTMs.
export function utmScriptSnippet(origin: string, checkoutDomains = 'pay.wiapy.com'): string {
  return `<!-- Venda Ativa UTMs — cole no <head> da página de vendas -->
<script>
window.vaUtmCheckoutDomains = ${JSON.stringify(checkoutDomains)};
(function(){var s=document.createElement('script');s.async=true;s.defer=true;
s.src=${JSON.stringify(`${origin}/api/pixel/utms.js?v=${PIXEL_SCRIPT_VERSION}`)};
(document.head||document.documentElement).appendChild(s);})();
</script>
<!-- End Venda Ativa UTMs -->`;
}

// Núcleo compartilhado (captura/persistência/repasse) embutido nos dois
// scripts remotos. Sem dependência, roda em qualquer página.
const CORE_JS = `
var VA_KEYS=['utm_source','utm_medium','utm_campaign','utm_content','utm_term','src','sck','xcod'];
var VA_CLICKS=['fbclid','gclid','kclid','ttclid'];
function vaCookie(n){var m=document.cookie.match(new RegExp('(?:^|; )'+n+'=([^;]*)'));return m?decodeURIComponent(m[1]):'';}
function vaSetCookie(n,v,days){try{document.cookie=n+'='+encodeURIComponent(v)+';path=/;max-age='+(days*86400)+';SameSite=Lax';}catch(e){}}
function vaCapture(){
  var q=new URLSearchParams(location.search),saved={},found=false;
  VA_KEYS.concat(VA_CLICKS).forEach(function(k){var v=q.get(k);if(v){saved[k]=v;found=true;}});
  if(found){
    try{localStorage.setItem('va_utms',JSON.stringify(saved));}catch(e){}
    vaSetCookie('va_utms',JSON.stringify(saved),30);
  }else{
    try{saved=JSON.parse(localStorage.getItem('va_utms')||'{}');}catch(e){saved={};}
    if(!Object.keys(saved).length){try{saved=JSON.parse(vaCookie('va_utms')||'{}');}catch(e){saved={};}}
  }
  if(saved.fbclid&&!vaCookie('_fbc')){vaSetCookie('_fbc','fb.1.'+Date.now()+'.'+saved.fbclid,90);}
  return saved;
}
function vaVisitorId(){
  var id='';try{id=localStorage.getItem('va_visitor')||'';}catch(e){}
  if(!id){id=vaCookie('va_visitor');}
  if(!id){id='v'+Date.now().toString(36)+Math.random().toString(36).slice(2,10);
    try{localStorage.setItem('va_visitor',id);}catch(e){}vaSetCookie('va_visitor',id,365);}
  return id;
}
function vaRewriteCheckout(params,domains){
  var list=(domains||'pay.wiapy.com').split(',').map(function(d){return d.trim();}).filter(Boolean);
  document.querySelectorAll('a[href]').forEach(function(a){
    try{
      var u=new URL(a.href);
      if(!list.some(function(d){return u.hostname===d||u.hostname.endsWith('.'+d);}))return;
      Object.keys(params).forEach(function(k){if(params[k])u.searchParams.set(k,params[k]);});
      var fbc=vaCookie('_fbc'),fbp=vaCookie('_fbp');
      if(fbc)u.searchParams.set('fbc',fbc);
      if(fbp)u.searchParams.set('fbp',fbp);
      // Hotmart/Zuptos podem não devolver utm_* no webhook: xcod =
      // visitorId (recupera as UTMs completas no painel pelo evento de
      // página) e sck = id do anúncio (utm_content "nome|id", até 30
      // caracteres). As UTMs completas também vão na URL do checkout.
      if(u.hostname==='pay.hotmart.com'||u.hostname.endsWith('.hotmart.com')||u.hostname==='app.zuptos.com.br'||u.hostname.endsWith('.zuptos.com.br')){
        if(!params.xcod)u.searchParams.set('xcod',vaVisitorId());
        if(!params.sck&&params.utm_content){
          var parts=String(params.utm_content).split('|');
          var adId=(parts[parts.length-1]||'').trim();
          if(adId&&adId!==params.utm_content)u.searchParams.set('sck',adId.slice(0,30));
        }
      }
      a.href=u.toString();
    }catch(e){}
  });
}
`;

// Script remoto de UTMs (servido em /api/pixel/utms.js).
export function utmRemoteScript(): string {
  return `(function(){'use strict';${CORE_JS}
var params=vaCapture();
function run(){vaRewriteCheckout(params,window.vaUtmCheckoutDomains||'pay.wiapy.com');}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run);else run();
document.addEventListener('click',function(){run();},true);
})();`;
}

// Script remoto do pixel (servido em /api/pixel/script.js). Busca a config
// pública do pixel (sem token), dispara PageView/ViewContent, ouve cliques
// para InitiateCheckout/AddToCart/Lead pela regra, captura UTMs/click IDs,
// repassa ao checkout e envia tudo ao coletor do dashboard. Se houver pixel
// da Meta cadastrado, carrega o fbq e dispara no navegador com o mesmo
// event_id que o servidor usa na CAPI (dedup navegador+servidor).
export function pixelRemoteScript(origin: string): string {
  return `(function(){'use strict';${CORE_JS}
var ORIGIN=${JSON.stringify(origin)};
var publicId=window.vaPixelId||'';
window.__vaPixelLoaded=window.__vaPixelLoaded||{};
if(publicId&&window.__vaPixelLoaded[publicId])return;
if(publicId)window.__vaPixelLoaded[publicId]=1;
var dashboardId=window.vaDashboardId||1;
var params=vaCapture();
var visitorId=vaVisitorId();
var cfg=null;
function eventId(name){return name.toLowerCase()+'-'+visitorId+'-'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);}
function send(name,extra){
  var id=eventId(name);
  var payload={event:name,pixelId:publicId,dashboardId:dashboardId,visitorId:visitorId,
    eventId:id,url:location.href,referrer:document.referrer||'',
    utms:{},clickIds:{},fbc:vaCookie('_fbc'),fbp:vaCookie('_fbp')};
  VA_KEYS.forEach(function(k){if(params[k])payload.utms[k]=params[k];});
  VA_CLICKS.forEach(function(k){if(params[k])payload.clickIds[k]=params[k];});
  if(extra)Object.keys(extra).forEach(function(k){payload[k]=extra[k];});
  try{
    var body=JSON.stringify(payload);
    if(navigator.sendBeacon){navigator.sendBeacon(ORIGIN+'/api/events/collect',new Blob([body],{type:'text/plain'}));}
    else{fetch(ORIGIN+'/api/events/collect',{method:'POST',headers:{'Content-Type':'text/plain'},body:body,keepalive:true});}
  }catch(e){}
  if(window.fbq){try{
    var custom={};
    // Valor por botão (data-va-value em centavos + data-va-content): página
    // com dois planos (ex.: Encaderna Básico 14 / Premium 27) manda o valor
    // certo no InitiateCheckout de cada botão.
    var cents=(extra&&extra.valueCents>0)?extra.valueCents:(cfg?cfg.valueCents:0);
    if(cfg&&cents>0&&(name==='ViewContent'||name==='InitiateCheckout'||name==='AddToCart')){
      custom.value=cents/100;custom.currency=cfg.currency||'BRL';
      custom.content_name=(extra&&extra.contentName)||cfg.contentName||undefined;
      custom.content_type='product';
      if(name==='InitiateCheckout')custom.num_items=1;
    }
    window.fbq('track',name,custom,{eventID:id});
  }catch(e){}}
  return id;
}
function matchRule(href,text){
  if(!cfg)return false;
  var needle=(cfg.icRuleText||'').trim();if(!needle)return false;
  var type=cfg.icRuleType||'contem_texto';
  if(type==='contem')return href.toLowerCase().indexOf(needle.toLowerCase())!==-1;
  if(type==='contem_texto')return (text||'').trim().toLowerCase().indexOf(needle.toLowerCase())!==-1;
  if(type==='igual')return href===needle||(text||'').trim().toLowerCase()===needle.toLowerCase();
  if(type==='regex'){try{return new RegExp(needle,'i').test(href+' '+(text||''));}catch(e){return false;}}
  return false;
}
function onClick(e){
  if(!cfg)return;
  var el=e.target.closest?e.target.closest('a,button'):null;
  if(!el)return;
  var href=el.href||el.getAttribute&&el.getAttribute('href')||'';
  var text=(el.innerText||el.textContent||'').trim();
  vaRewriteCheckout(params,cfg.checkoutDomains);
  if(cfg.initiateCheckoutEnabled&&matchRule(href,text)){
    var rawHref=el.getAttribute&&el.getAttribute('href')||'';
    if(rawHref.charAt(0)==='#')return;
    try{
      var icKey='va_ic_'+publicId+'_'+location.pathname+'_'+href.split('?')[0];
      if(sessionStorage.getItem(icKey))return;
      sessionStorage.setItem(icKey,'1');
    }catch(err){}
    var vaValue=parseInt(el.getAttribute&&el.getAttribute('data-va-value')||'',10);
    var vaContent=el.getAttribute&&el.getAttribute('data-va-content')||'';
    send('InitiateCheckout',{href:href,valueCents:vaValue>0?vaValue:undefined,contentName:vaContent||undefined});return;
  }
  if(cfg.addToCartEnabled&&/carrinho|adicionar|add to cart/i.test(text)){send('AddToCart',{href:href});return;}
  if(cfg.leadEnabled&&/whatsapp|wa\\.me|api\\.whatsapp/i.test(href)){send('Lead',{href:href});}
}
function loadFbq(metaPixelId){
  if(!metaPixelId||window.fbq)return;
  !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
  n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
  n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
  t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}
  (window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
  window.fbq('init',metaPixelId);
}
fetch(ORIGIN+'/api/pixel/config?pixelId='+encodeURIComponent(publicId))
  .then(function(r){return r.json();})
  .then(function(j){
    cfg=j&&j.config?j.config:null;
    if(!cfg||cfg.enabled===false)return;
    if(cfg.platform==='meta'&&cfg.metaPixelId)loadFbq(cfg.metaPixelId);
    send('PageView');
    send('ViewContent');
    vaRewriteCheckout(params,cfg.checkoutDomains);
    document.addEventListener('click',onClick,true);
  })
  .catch(function(){});
})();`;
}
