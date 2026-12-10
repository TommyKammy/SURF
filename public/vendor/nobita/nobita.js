/*!
 * Nobita core + element browser bundle (local vendor)
 * Upstream: https://github.com/TommyKammy/Nobita at 0bf531ecb19c18d1414ec15b55e8b7d31df619aa
 * License: MIT
 *
 * MIT License
 *
 * Copyright (c) 2026 Tomoaki Kawada
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
var La=Object.defineProperty;var G=(i,e,t)=>()=>{if(t)throw t[0];try{return i&&(e=i(i=0)),e}catch(n){throw t=[n],n}};var Ra=(i,e)=>{for(var t in e)La(i,t,{get:e[t],enumerable:!0})};function ue(i){return i.startsWith("custom:")}function at(i){return typeof i=="string"&&jt.includes(i)}var jt,qe,vt,le,mn=G(()=>{"use strict";jt=["red","orange","yellow","green","teal","blue","purple","grey"];qe=at,vt=["bold","italic","underline","strike","code"],le=i=>i.type!=="divider"&&i.type!=="image"&&i.type!=="database"&&i.type!=="table"&&i.type!=="page"&&!ue(i.type)});function ne(i){throw new Error("#"+i)}function Fs(i){let e=xn.get(i);if(e)return e;i.length>2e3&&ne("LIMIT");let t=/\s+|"(?:\\.|[^"\\])*"|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[a-zA-Z_]\w*|&&|\|\||[!=<>]=|./gy,n="",o=0,s=0,r=()=>{let d;do d=t.exec(i);while(d&&/^\s/.test(d[0]));n=d?.[0]??"",o=d?.index??i.length,s=o+n.length},a=d=>n!==d?!1:(r(),!0),l=(d,p)=>{p>32&&ne("LIMIT");let u=o,h=(f,m,g,y=o)=>{let k=1+m.reduce((w,C)=>Math.max(w,C.depth),0);return k>32&&ne("LIMIT"),{op:f,args:m,start:u,end:y,depth:k,...g!==void 0?{value:g}:{}}},b;if(a("("))b=l(0,p+1),a(")")||ne("SYNTAX");else{let f=n,m=s;if(r(),["!","-","+"].includes(f))b=h("unary"+f,[l(7,p+1)]);else if(f.startsWith('"'))b=h("literal",[],JSON.parse(f),m);else if(/^(?:\d|\.\d)/.test(f))b=h("literal",[],Number(f),m);else if(["true","false","null"].includes(f))b=h("literal",[],f==="null"?null:f==="true",m);else if(/^[a-zA-Z_]/.test(f)&&a("(")){let g=[];if(!a(")")){do g.push(l(0,p+1));while(a(","));a(")")||ne("SYNTAX")}(f==="literal"||f.startsWith("unary"))&&ne("SYNTAX"),f==="prop"&&(g.length!==1||typeof g[0]?.value!="string")&&ne("SYNTAX"),f==="pluck"&&(g.length!==2||g[0]?.op!=="prop"||typeof g[1]?.value!="string")&&ne("SYNTAX"),b=h(f,g)}else return ne("SYNTAX")}for(;(As.get(n)??-1)>=d;){let f=n;r(),b=h(f,[b,l(As.get(f)+1,p+1)])}if(d===0&&a("?")){let f=l(0,p+1);a(":")||ne("SYNTAX"),b=h("if",[b,f,l(0,p+1)])}return b};r();let c=l(0,0);return n&&ne("SYNTAX"),xn.size>=256&&xn.delete(xn.keys().next().value),xn.set(i,c),c}function yn(i,e){let t=[],n=o=>{let s=o.args[0],r=o.op==="prop"?s:o.op==="pluck"&&s?.op==="prop"?o.args[1]:void 0;if(r?.op==="literal"&&typeof r.value=="string"){let a=e(r.value,o.op==="pluck"?String(s?.args[0]?.value):void 0);a!==r.value&&t.push({...r,value:JSON.stringify(a)})}o.args.forEach(n)};try{n(Fs(i))}catch{return i}for(let o of t.sort((s,r)=>r.start-s.start))i=i.slice(0,o.start)+o.value+i.slice(o.end);return i}function Hs(i){let e=new Date(i);return Number.isFinite(e.getTime())||ne("TYPE"),e.toISOString()}function Ns(i){switch(i??"days"){case"days":return Na;case"hours":return 36e5;case"minutes":return 6e4;case"seconds":return 1e3;default:return ne("TYPE")}}function Fa(i,e,t){let[n,o,s]=e;switch(i){case"unary!":case"not":return!n;case"unary-":return-X(n);case"unary+":case"toNumber":return X(n);case"+":return typeof n=="string"||typeof o=="string"?K(n)+K(o):X(n)+X(o);case"-":return X(n)-X(o);case"*":return X(n)*X(o);case"/":case"%":return X(o)===0&&ne("DIV0"),i==="/"?X(n)/X(o):X(n)%X(o);case"==":return n===o;case"!=":return n!==o;case">":case"<":case">=":case"<=":{let r=typeof n=="number"?n:K(n),a=typeof o=="number"?o:K(o);return i===">"?r>a:i==="<"?r<a:i===">="?r>=a:r<=a}case"empty":return n==null||n===""||Array.isArray(n)&&!n.length;case"round":return Math.round(X(n));case"floor":return Math.floor(X(n));case"ceil":return Math.ceil(X(n));case"abs":return Math.abs(X(n));case"min":case"max":case"sum":case"avg":{let r=e.flat(1).filter(l=>l!==null&&l!=="").map(X);if(!r.length)return i==="sum"?0:null;if(i==="min")return Math.min(...r);if(i==="max")return Math.max(...r);let a=r.reduce((l,c)=>l+c,0);return i==="avg"?a/r.length:a}case"format":return K(n);case"concat":return e.map(K).join("");case"length":case"count":return Array.isArray(n)?n.length:K(n).length;case"lower":return K(n).toLowerCase();case"upper":return K(n).toUpperCase();case"trim":return K(n).trim();case"contains":return Array.isArray(n)?n.includes(o??null):K(n).includes(K(o));case"replace":return K(n).replace(K(o),()=>K(s));case"slice":return K(n).slice(X(o),s===void 0?void 0:X(s));case"join":return(Array.isArray(n)?n:e).join(K(o));case"unique":return[...new Set(Array.isArray(n)?n:e)];case"now":return t();case"today":return t().slice(0,10);case"dateBetween":return Math.trunc((Date.parse(K(n))-Date.parse(K(o)))/Ns(s));case"dateAdd":return Hs(Date.parse(K(n))+X(o)*Ns(s));case"formatDate":{let r=Hs(Date.parse(K(n)));return(K(o)||"YYYY-MM-DD").replace(/YYYY|MM|DD/g,a=>a==="YYYY"?r.slice(0,4):a==="MM"?r.slice(5,7):r.slice(8,10))}default:return ne("SYNTAX")}}function Os(i,e,t,n,o){let s=r=>{n();let{op:a,args:l}=r,c=p=>l[p]?s(l[p]):ne("SYNTAX");if(a==="literal")return r.value??null;if(a==="prop")return e(K(c(0)));if(a==="pluck")return t(l[0].args[0].value,K(c(1)));if(a==="if")return c(0)?c(1):c(2);if(a==="&&"||a==="and")return l.every(p=>!!s(p));if(a==="||"||a==="or")return l.some(p=>!!s(p));let d=Fa(a,l.map(s),o);return typeof d=="number"&&!Number.isFinite(d)&&ne("TYPE"),typeof d=="string"&&d.length>32e3&&ne("LIMIT"),d};return s(Fs(i))}var xn,Ha,As,X,K,Na,Qo=G(()=>{"use strict";xn=new Map,Ha=["||","&&","== !=","< <= > >=","+ -","* / %"],As=new Map(Ha.flatMap((i,e)=>i.split(" ").map(t=>[t,e+1])));X=i=>((i===void 0||Array.isArray(i)||!Number.isFinite(Number(i)))&&ne("TYPE"),Number(i)),K=i=>i==null?"":String(i);Na=864e5});function vn(i,e){let t;return new ve((n,o)=>!o&&(t??=Lt(i)).get(n)||e?.(n,o))}function zs(i){let e=Vs.get(i.columns);if(e)return e;let t=new Set,n=new Set,o=new Set,s=new Map,r=[],a=c=>{if(t.has(c.id)){let p=[...t];for(let u of p.slice(p.indexOf(c.id)))o.add(u);return}if(n.has(c.id))return;t.add(c.id);let d=[];c.formula&&yn(c.formula.expression,(p,u)=>{let h=u===void 0&&_t(i).columns.get(p);return u===void 0&&d.push(p),h&&(h.type==="formula"||h.type==="relation")&&a(h),p}),t.delete(c.id),n.add(c.id),s.set(c,d),r.push(c)};for(let c of i.columns)(c.type==="formula"||c.type==="relation")&&a(c);let l={cycles:o,inputs:s,order:r};return Vs.set(i.columns,l),l}function _t(i){let e=Us.get(i);return e||(e={columns:new Map(i.columns.map(t=>[t.id,t])),rows:new Map(i.rows.map(t=>[t.id,t]))},Us.set(i,e)),e}function Yn(i,e,t,n=!1){let o=(s,r)=>s?.columns.find(a=>a.id===r)??s?.columns.find(a=>a.name===r);return yn(i,(s,r)=>{let a=r===void 0?void 0:o(e,r)?.relation,l=r===void 0?e:a&&t(a.databaseId,a.pageId),c=o(l,s);return c?n&&!l?.columns.some(d=>d!==c&&(d.id===c.name||d.name===c.name))?c.name:c.id:s})}function Lt(i){let e=new Map,t=n=>{for(let o of n)o.type==="database"&&o.props.database&&e.set(o.id,o.props.database),o.children.length&&t(o.children)};return t(i),e}function Oa(i,e){if(e.type==="checkbox")return!!i?.checked;if(e.type==="multi-select")return i?.values??[];if(e.type==="people")return i?.people?.map(n=>n.label)??[];if(e.type==="files")return i?.files?.map(n=>n.name)??[];let t=se(i,e.type==="progress"?"progress":"text");return e.type==="number"||e.type==="progress"?t&&Number.isFinite(Number(t))?Number(t):null:t}function ei(i){let e=i.columns.filter(t=>t.type==="formula"||t.type==="relation");return!e.length&&!i.rows.some(t=>Zo.has(t))?i:{...i,rows:i.rows.map(t=>{let n=Zo.get(t);if(n?.columns===i.columns)return n.row;let o={...(n?.row??t).cells};for(let s of e){let r=o[s.id]?.relations;s.type==="relation"&&r?.length?o[s.id]={relations:s.relation?.limit===1?r.slice(0,1):r}:delete o[s.id]}return{...t,cells:o}})}}var Zo,$s,Ks,js,St,Vs,Us,ve,qt=G(()=>{"use strict";Rt();Qo();Zo=new WeakMap,$s=new WeakSet,Ks=new WeakMap,js=i=>Ks.get(i),St=i=>{throw new Error(i)};Vs=new WeakMap;Us=new WeakMap;ve=class{constructor(e=()=>null){this.resolve=e}resolve;#e;#n;#o;#i=new Map;#t=new WeakMap;row(e){return this.#t.get(e)??e}project(e){if($s.has(e))return e;let t=Date.now(),n=(this.#e===void 0||this.#e===t)&&[...this.#i].every(([m,g])=>this.resolve(m.databaseId,m.pageId)===g);if(n&&this.#n===e)return this.#o;let{order:o,inputs:s}=zs(e),r=o.length&&n&&this.#n?.columns===e.columns&&this.#o?_t(this.#o).rows:void 0;if((!n||this.#n?.columns!==e.columns)&&(this.#t=new WeakMap,this.#i.clear(),this.#e=void 0),this.#n=e,!o.length)return this.#o=e;let a=m=>{let g=m.relation;return g?(this.#i.has(g)||this.#i.set(g,this.resolve(g.databaseId,g.pageId)),this.#i.get(g)):null},l,c=()=>l??=new Date(this.#e=t).toISOString(),d=new Map,p=new Map,u=0,h=()=>{++u>500&&St("#LIMIT")},b=(m,g,y)=>{let k=g.cells[y.id];if(y.type!=="formula"&&y.type!=="relation")return Oa(k,y);let w=p.get(g);if(w?.has(y))return w.get(y);let C=d.get(g);if(C||d.set(g,C=new Set),C.has(y)||y.type==="formula"&&zs(m).cycles.has(y.id))return St("#CYCLE");C.add(y);let E=v=>_t(m).columns.get(v)??St("#REF");try{let v;if(y.type==="relation"){let D=a(y),T=D&&Gt(D);v=(k?.relations??[]).flatMap(M=>{if(h(),!D)return[M.label??M.rowId];let S=_t(D).rows.get(M.rowId);return S?[String(T?b(D,S,T)??"":"")||M.label||M.rowId]:[]})}else v=Os(y.formula?.expression??"",D=>b(m,g,E(D)),(D,T)=>{let M=E(D);if(M.type!=="relation")return St("#TYPE");let S=a(M);if(!S)return St("#REF");let F=_t(S).columns.get(T)??St("#REF"),U=[];for(let $ of g.cells[D]?.relations??[]){h();let N=_t(S).rows.get($.rowId);N&&U.push(b(S,N,F))}return U},h,c);if(Array.isArray(v)){let D=0,T=M=>{for(let S of M)h(),Array.isArray(S)?T(S):D+=String(S??"").length+1,D>32e3&&St("#LIMIT")};T(v)}let I=p.get(g);return I||p.set(g,I=new Map),I.set(y,v),v}finally{C.delete(y)}},f=e.rows.map(m=>{let g=this.#t.get(m);if(g)return g;let y={...m.cells},k=r?.get(m.id);for(let C of o){let E=k?.cells[C.id];if(E&&(C.type==="relation"?E.relations===y[C.id]?.relations:s.get(C).every(v=>k.cells[v]===y[v]))){y[C.id]=E;continue}u=0;try{let v=b(e,m,C),I=Array.isArray(v)?v.join(", "):String(v??""),D={...y[C.id],text:I,...C.type==="relation"&&Array.isArray(v)?{values:v.map(String)}:{}};y[C.id]=D;let T=C.formula?.format;if(typeof v=="number"&&T){let M=T.numberFormat==="number"?"decimal":T.numberFormat;Ks.set(D,new Intl.NumberFormat(void 0,{style:M??"decimal",currency:T.currency??"USD",...T.decimals===void 0?{}:{minimumFractionDigits:T.decimals,maximumFractionDigits:T.decimals}}).format(v))}}catch(v){y[C.id]={...m.cells[C.id],text:v instanceof Error&&/^#(SYNTAX|REF|CYCLE|TYPE|DIV0|LIMIT)$/.test(v.message)?v.message:"#SYNTAX"}}}let w={...m,cells:y};return Zo.set(w,{row:m,columns:e.columns}),this.#t.set(m,w),w});return this.#o={...e,rows:f},$s.add(this.#o),this.#o}}});function $a(i){let e="";for(let t=0;t<i;t+=1)e+=_s[Math.floor(Math.random()*_s.length)];return e}function V(i="b"){return ti=(ti+1)%1296,`${i}${Date.now().toString(36).slice(-5)}${ti.toString(36).padStart(2,"0")}${$a(4)}`}var ti,_s,ni,wn=G(()=>{"use strict";ti=0,_s="0123456789abcdefghijklmnopqrstuvwxyz";ni=()=>V("d")});var kn,oi,ii,si=G(()=>{"use strict";kn={red:"#fee2e2",orange:"#ffedd5",yellow:"#fef3c7",green:"#dcfce7",teal:"#ccfbf1",blue:"#dbeafe",purple:"#ede9fe",grey:"#eeeeec"},oi={red:"#b91c1c",orange:"#c2410c",yellow:"#a16207",green:"#15803d",teal:"#0f766e",blue:"#1d4ed8",purple:"#7e22ce",grey:"#6b7280"},ii=[{color:"red",rgb:[185,28,28]},{color:"red",rgb:[248,113,113]},{color:"orange",rgb:[194,65,12]},{color:"orange",rgb:[251,146,60]},{color:"yellow",rgb:[161,98,7]},{color:"yellow",rgb:[250,204,21]},{color:"green",rgb:[21,128,61]},{color:"green",rgb:[74,222,128]},{color:"teal",rgb:[15,118,110]},{color:"teal",rgb:[45,212,191]},{color:"blue",rgb:[29,78,216]},{color:"blue",rgb:[96,165,250]},{color:"purple",rgb:[126,34,206]},{color:"purple",rgb:[192,132,252]},{color:"grey",rgb:[107,114,128]},{color:"grey",rgb:[156,163,175]}]});function J(i){if(!i)return null;let e=i.trim();if(!e)return null;if(e.startsWith("#")||e.startsWith("/")||e.startsWith("./")||e.startsWith("../"))return e;try{let t=typeof location>"u"?"https://nobita.invalid/":location.href,n=new URL(e,t);if(n.protocol==="http:"||n.protocol==="https:"||n.protocol==="mailto:")return e}catch{return null}return null}function oe(i){if(!i)return null;let e=i.trim();if(!e)return null;if(e.startsWith("/")||e.startsWith("./")||e.startsWith("../")||/^data:image\//iu.test(e))return e;try{let t=typeof location>"u"?"https://nobita.invalid/":location.href,n=new URL(e,t);if(n.protocol==="http:"||n.protocol==="https:"||n.protocol==="blob:")return e}catch{return null}return null}var Wt=G(()=>{"use strict"});function pe(i){if(!i)return;let e={};if(i.bold===!0&&(e.bold=!0),i.italic===!0&&(e.italic=!0),i.underline===!0&&(e.underline=!0),i.strike===!0&&(e.strike=!0),i.code===!0&&(e.code=!0),qe(i.color)&&(e.color=i.color),at(i.highlight)&&(e.highlight=i.highlight),typeof i.link=="string"&&i.link.length>0&&(e.link=i.link),i.mention&&typeof i.mention.id=="string"&&i.mention.id.length>0&&typeof i.mention.label=="string"&&i.mention.label.length>0&&(e.mention={id:i.mention.id.slice(0,200),label:i.mention.label.slice(0,120),...typeof i.mention.kind=="string"&&i.mention.kind?{kind:i.mention.kind.slice(0,60)}:{}}),i.page&&typeof i.page.id=="string"&&i.page.id.length>0){let t=typeof i.page.title=="string"?i.page.title.trim():"",n=typeof i.page.icon=="string"?i.page.icon.trim():"";e.page={id:i.page.id,title:(t||"Untitled page").slice(0,200),...n?{icon:n.slice(0,40)}:{}}}return Object.keys(e).length===0?void 0:e}function ri(i){let e=pe(i);return e?ai.filter(t=>e[t]!==void 0).map(t=>`${t}:${JSON.stringify(e[t])}`).join("|"):""}function Xn(i,e){return ri(i)===ri(e)}function Ge(i){if(!Array.isArray(i))return[];let e=[];for(let t of i){if(!Va(t))continue;let n=typeof t.text=="string"?t.text.replace(/\r\n?/gu,`
`):"";if(!n)continue;let o=pe(t.marks);e.push(o?{text:n,marks:o}:{text:n})}return O(e)}function Ne(i){return i.map(e=>({...e,...e.marks?{marks:{...e.marks,...e.marks.mention?{mention:{...e.marks.mention}}:{},...e.marks.page?{page:{...e.marks.page}}:{}}}:{}}))}function O(i){let e=[];for(let t of i){if(t.text.length===0)continue;let n=pe(t.marks),o=e[e.length-1];o&&Xn(o.marks,n)&&!n?.mention&&!n?.page?o.text+=t.text:e.push(n?{text:t.text,marks:n}:{text:t.text})}return e}function qs(i,e){if(i.length===0)return[];let t=pe(e);return[t?{text:i,marks:t}:{text:i}]}function H(i){let e="";for(let t of i)e+=t.text;return e}function B(i){let e=0;for(let t of i)e+=t.text.length;return e}function j(i,e,t){let n=Math.max(0,e),o=Math.max(n,t),s=[],r=0;for(let a of i){let l=r,c=r+a.text.length;if(r=c,c<=n)continue;if(l>=o)break;let d=Math.max(0,n-l),p=Math.min(a.text.length,o-l);p<=d||s.push({text:a.text.slice(d,p),...a.marks?{marks:a.marks}:{}})}return O(s)}function Bt(i,e){if(i.length===0)return;let t=0,n=Math.max(0,e-1);for(let o of i){let s=t+o.text.length;if(n>=t&&n<s)return pe(o.marks);t=s}return pe(i[i.length-1]?.marks)}function Gs(i,e){let t=0;for(let n of i){let o=t+n.text.length;if(n.marks?.mention&&e>=t&&e<o)return{start:t,end:o};t=o}return null}function Ws(i,e){let t=0;for(let n of i){let o=t+n.text.length;if(n.marks?.page&&e>=t&&e<o)return{start:t,end:o};t=o}return null}function Jn(i,e){return Gs(i,e)??Ws(i,e)}function Fe(i,e,t,n){if(t.length===0)return O(i);let o=Math.max(0,Math.min(e,B(i))),s=n===void 0?Bt(i,o):void 0,r=n===void 0?s:pe(n);if(n===void 0&&(r?.mention||r?.page)){let{mention:a,page:l,...c}=r;r=pe(c)}return O([...j(i,0,o),...qs(t,r),...j(i,o,B(i))])}function We(i,e,t){let n=Math.max(0,Math.min(e,t)),o=Math.max(e,t),s=B(i);return O(n===o?i:[...j(i,0,Math.min(n,s)),...j(i,Math.min(o,s),s)])}function za(i,e){let t={...pe(i)??{}};return e.bold!==void 0&&(e.bold?t.bold=!0:delete t.bold),e.italic!==void 0&&(e.italic?t.italic=!0:delete t.italic),e.underline!==void 0&&(e.underline?t.underline=!0:delete t.underline),e.strike!==void 0&&(e.strike?t.strike=!0:delete t.strike),e.code!==void 0&&(e.code?t.code=!0:delete t.code),e.color!==void 0&&(e.color?t.color=e.color:delete t.color),e.highlight!==void 0&&(e.highlight?t.highlight=e.highlight:delete t.highlight),e.link!==void 0&&(e.link?t.link=e.link:delete t.link),pe(t)}function lt(i,e,t,n){let o=B(i),s=Math.max(0,Math.min(e,o)),r=Math.max(s,Math.min(t,o));if(s===r)return O(i);let a=j(i,s,r).map(l=>{let c=za(l.marks,n);return{text:l.text,...c?{marks:c}:{}}});return O([...j(i,0,s),...a,...j(i,r,o)])}function ct(i,e,t){let n=B(i),o=Math.max(0,Math.min(e,n)),s=Math.max(o,Math.min(t,n));if(o===s)return{...Bt(i,o)??{}};let r={},a=!1,l=0;for(let c of i){let d=l,p=l+c.text.length;if(l=p,p<=o||d>=s)continue;let u=pe(c.marks)??{};if(!a){Object.assign(r,u),a=!0;continue}for(let h of ai)h==="link"?r.link!==u.link&&delete r.link:h==="highlight"?r.highlight!==u.highlight&&delete r.highlight:h==="color"?r.color!==u.color&&delete r.color:h==="mention"?(r.mention?.id!==u.mention?.id||r.mention?.label!==u.mention?.label||r.mention?.kind!==u.mention?.kind)&&delete r.mention:h==="page"?(r.page?.id!==u.page?.id||r.page?.title!==u.page?.title||r.page?.icon!==u.page?.icon)&&delete r.page:u[h]!==!0&&delete r[h]}return r}function Cn(i,e,t,n){let o=ct(i,e,t);return lt(i,e,t,{[n]:o[n]!==!0})}function li(i,e,t,n){return lt(i,e,t,{highlight:n})}function ci(i,e,t,n){return lt(i,e,t,{color:n})}function di(i,e){let t="";for(let n of i){let o=e(n.text).replace(/\n/g,"<br>"),s=pe(n.marks);if(!s){t+=o;continue}if(s.code&&(o=`<code>${o}</code>`),s.bold&&(o=`<strong>${o}</strong>`),s.italic&&(o=`<em>${o}</em>`),s.underline&&(o=`<u>${o}</u>`),s.strike&&(o=`<s>${o}</s>`),s.color&&(o=`<span data-nb-color="${s.color}" style="color:var(--nb-fg-${s.color}, ${oi[s.color]})">${o}</span>`),s.highlight&&(o=`<mark data-nb-highlight="${s.highlight}" style="background-color:var(--nb-hl-${s.highlight}, ${kn[s.highlight]})">${o}</mark>`),s.link&&!s.page){let r=J(s.link);r&&(o=`<a href="${e(r).replace(/"/g,"&quot;")}" rel="noopener noreferrer nofollow">${o}</a>`)}if(s.mention){let r=e(s.mention.id).replace(/"/g,"&quot;"),a=e(s.mention.label).replace(/"/g,"&quot;"),l=s.mention.kind?` data-nb-mention-kind="${e(s.mention.kind).replace(/"/g,"&quot;")}"`:"";o=`<span data-nb-mention-id="${r}" data-nb-mention-label="${a}"${l} class="nb-m-mention" contenteditable="false">${o}</span>`}if(s.page){let r=e(s.page.id).replace(/"/g,"&quot;"),a=e(s.page.title).replace(/"/g,"&quot;"),l=s.page.icon?` data-nb-page-icon="${e(s.page.icon).replace(/"/g,"&quot;")}"`:"";o=`<a href="${`#page-${encodeURIComponent(s.page.id)}`}" data-nb-page-id="${r}" data-nb-page-title="${a}"${l} class="nb-m-page" contenteditable="false">${o}</a>`}t+=o}return t}var ai,Va,dt=G(()=>{"use strict";si();mn();Wt();ai=[...vt,"color","highlight","link","mention","page"];Va=i=>typeof i=="object"&&i!==null&&!Array.isArray(i)});function hi(i="table",e){return{id:V("v"),name:e??(i==="board"?"Board":"Table"),type:i,filters:[],filter:{type:"group",op:"and",conditions:[]}}}function De(i,e="text",t=[],n){return{id:V("c"),name:i,type:e,...n?{data:{...n}}:{},...e==="select"||e==="multi-select"?{options:t.length>0?t:["Todo","In progress","Done"]}:{}}}function we(i={}){return{id:V("r"),cells:i}}function Ye(i={}){let e=i.variant??"database";if(i.columns&&i.columns.length>0){let t=i.columns,n=i.rows??[we(),we()];return ui({variant:e,columns:t,rows:n})}return ui(e==="table"?{variant:e,columns:[De("Column 1"),De("Column 2"),De("Column 3")],rows:[we(),we(),we()]}:{variant:e,columns:[De("Name"),De("Status","select",["Todo","In progress","Done"]),De("Due","date"),De("Done","checkbox")],rows:[we(),we()]})}function ui(i){let e=hi("table");e.columns=i.columns.map(n=>({id:n.id,width:n.width??Dn}));let t=i.titleColumnId??i.columns[0]?.id;return{...i,...t?{titleColumnId:t}:{},views:[e],activeViewId:e.id}}function Js(i,e=100){if(!Array.isArray(i))return;let t=Array.from(new Set(i.filter(n=>typeof n=="string").map(n=>n.trim()).filter(Boolean))).slice(0,e);return t.length>0?t:void 0}function _a(i){if(!Array.isArray(i))return;let e=[];for(let t of i.slice(0,50)){if(!_(t))continue;let n=typeof t.name=="string"?t.name.trim().slice(0,200):"",o=typeof t.url=="string"?J(t.url):null;if(!n||!o)continue;let s={name:n,url:o};typeof t.id=="string"&&t.id&&(s.id=t.id.slice(0,120)),typeof t.mime=="string"&&t.mime&&(s.mime=t.mime.slice(0,120)),typeof t.size=="number"&&Number.isFinite(t.size)&&t.size>=0&&(s.size=t.size),e.push(s)}return e.length>0?e:void 0}function qa(i){if(!Array.isArray(i))return;let e=[];for(let t of i.slice(0,100)){if(!_(t))continue;let n=typeof t.id=="string"?t.id.trim().slice(0,200):"",o=typeof t.label=="string"?t.label.trim().slice(0,120):"";if(!n||!o)continue;let s={id:n,label:o};if(typeof t.avatarUrl=="string"){let r=oe(t.avatarUrl);r&&(s.avatarUrl=r)}e.push(s)}return e.length>0?e:void 0}function Zn(i){let e=i.trim();if(e.endsWith("%")&&(e=e.slice(0,-1).trim()),!e)return null;let t=Number(e);return Number.isFinite(t)?Math.max(0,Math.min(100,Math.round(t))):null}function Ga(i,e){if(!_(i))return{};if(e==="formula")return{};if(e==="relation"){let c=new Set,d=Array.isArray(i.relations)?i.relations.flatMap(p=>!_(p)||typeof p.rowId!="string"||!p.rowId||c.has(p.rowId)?[]:(c.add(p.rowId),[{rowId:p.rowId,...typeof p.label=="string"?{label:p.label}:{}}])):[];return d.length?{relations:d}:{}}let t=Ge(i.runs),o=(t.length>0?H(t):"")||(typeof i.text=="string"?i.text.replace(/\r\n?/gu,`
`):"");if(e==="progress"){let c=Zn(o);return c===null?{}:{text:String(c)}}if(e==="image"){let c=oe(o);return c?{text:c}:{}}let s=i.checked===!0,r=Js(i.values),a=_a(i.files),l=qa(i.people);return{...o?{text:o}:{},...t.length>0?{runs:t}:{},...s?{checked:!0}:{},...r?{values:r}:{},...a?{files:a}:{},...l?{people:l}:{}}}function Wa(i,e,t){if(!_(i))return null;let n=typeof i.id=="string"&&i.id.length>0?i.id:"";(!n||t.has(n))&&(n=V("c")),t.add(n);let o=typeof i.name=="string"&&i.name.trim().length>0?i.name.slice(0,120):`Column ${e+1}`,s=Ka(i.type)?i.type:"text",r=(s==="select"||s==="multi-select")&&Array.isArray(i.options)?Js(i.options):void 0,a=typeof i.width=="number"&&Number.isFinite(i.width)?Math.min(Mn,Math.max(In,Math.round(i.width))):void 0,l=_(i.data)?Object.fromEntries(Object.entries(i.data).filter(([,u])=>typeof u=="string"||typeof u=="number"||typeof u=="boolean").slice(0,20)):void 0,c=i.relation,d=i.formula,p=_(d)&&_(d.format)?d.format:{};return{id:n,name:o,type:s,...s==="relation"&&_(c)&&typeof c.databaseId=="string"?{relation:{databaseId:c.databaseId,...typeof c.pageId=="string"&&c.pageId?{pageId:c.pageId}:{},...c.limit===1?{limit:1}:{},...typeof c.syncedColumnId=="string"&&c.syncedColumnId?{syncedColumnId:c.syncedColumnId}:{}}}:{},...s==="formula"&&_(d)&&typeof d.expression=="string"?{formula:{expression:d.expression,..._(d.format)?{format:{...p.numberFormat==="percent"||p.numberFormat==="currency"||p.numberFormat==="number"?{numberFormat:p.numberFormat}:{},...typeof p.currency=="string"&&/^[A-Z]{3}$/.test(p.currency)?{currency:p.currency}:{},...typeof p.decimals=="number"&&Number.isInteger(p.decimals)?{decimals:Math.max(0,Math.min(20,p.decimals))}:{}}}:{}}}:{},...r?{options:r}:{},...l&&Object.keys(l).length>0?{data:l}:{},...a?{width:a}:{}}}function Ya(i,e,t){if(!_(i))return null;let n=typeof i.id=="string"&&i.id.length>0?i.id:"";(!n||t.has(n))&&(n=V("r")),t.add(n);let o={},s=_(i.cells)?i.cells:{};for(let a of e){let l=Ga(s[a.id],a.type);a.relation?.limit===1&&l.relations&&(l.relations=l.relations.slice(0,1)),Object.keys(l).length>0&&(o[a.id]=l)}let r=_(i.page)?Ge(i.page.content):[];return{id:n,cells:o,...r.length>0?{page:{content:r}}:{}}}function bi(i,e){if(_(i)&&!(typeof i.columnId!="string"||!e.some(t=>t.id===i.columnId)))return{columnId:i.columnId,direction:i.direction==="desc"?"desc":"asc"}}function Qs(i,e){if(!_(i)||typeof i.columnId!="string"||!e.some(n=>n.id===i.columnId)||typeof i.operator!="string"||!ja.includes(i.operator))return;let t={columnId:i.columnId,operator:i.operator};return typeof i.value=="string"&&(t.value=i.value.slice(0,300)),t}function Zs(i,e,t=0){if(!_(i)||t>4)return;let n=i.op==="or"?"or":"and",o=Array.isArray(i.conditions)?i.conditions.slice(0,30):[],s=[];for(let r of o){if(_(r)&&r.type==="group"){let l=Zs(r,e,t+1);l&&l.conditions.length>0&&s.push(l);continue}let a=Qs(r,e);a&&s.push(a)}return{type:"group",op:n,conditions:s}}function Xa(i,e,t,n,o){let s=new Set(e.map(c=>c.id)),r=new Set(t),a=new Set,l=[];if(Array.isArray(i))for(let c of i.slice(0,200)){if(!_(c)||typeof c.id!="string"||!s.has(c.id)||a.has(c.id))continue;a.add(c.id);let d=typeof c.width=="number"&&Number.isFinite(c.width)?Math.min(Mn,Math.max(In,Math.round(c.width))):o.get(c.id),p=typeof c.stat=="string"&&Tn.includes(c.stat)?c.stat:n[c.id];l.push({id:c.id,...d?{width:d}:{},...c.hide===!0||r.has(c.id)?{hide:!0}:{},...p?{stat:p}:{}})}for(let c of e){if(a.has(c.id))continue;let d=o.get(c.id)??Dn,p=n[c.id];l.push({id:c.id,width:d,...r.has(c.id)?{hide:!0}:{},...p?{stat:p}:{}})}return l}function Ja(i,e){if(!Array.isArray(i))return[];let t=[],n=new Set;for(let o of i.slice(0,100)){if(!_(o)||typeof o.key!="string"||o.key.length>200||n.has(o.key))continue;n.add(o.key);let s;if(Array.isArray(o.manuallyCardSort)){let r=new Set,a=e?e.size:5e4;for(let l of o.manuallyCardSort)if(typeof l=="string"&&!(e&&!e.has(l))&&!r.has(l)&&(r.add(l),r.size>=a))break;r.size>0&&(s=[...r])}t.push({key:o.key,...o.hide===!0?{hide:!0}:{},...o.collapsed===!0?{collapsed:!0}:{},...s&&s.length>0?{manuallyCardSort:s}:{}})}return t}function Qa(i,e){if(!Array.isArray(i))return[];let t=[],n=new Set;for(let o of i.slice(0,8)){let s=bi(o,e);!s||n.has(s.columnId)||(n.add(s.columnId),t.push(s))}return t}function Ys(i,e,t){if(!_(i))return;let n=i.type==="board"?"board":"table",o=Array.isArray(i.filters)?i.filters.map(g=>Qs(g,e)).filter(g=>!!g).slice(0,30):[],s=Zs(i.filter,e)??(o.length>0?{type:"group",op:i.filterMode==="or"?"or":"and",conditions:o}:{type:"group",op:"and",conditions:[]}),r=typeof i.groupBy=="string"&&e.some(g=>g.id===i.groupBy)?i.groupBy:void 0,a=bi(i.sort,e),l=Qa(i.sorts,e),c=Array.isArray(i.hiddenColumns)?[...new Set(i.hiddenColumns.filter(g=>typeof g=="string"))].filter(g=>e.some(y=>y.id===g)).slice(0,e.length):[],d={};if(_(i.stats))for(let[g,y]of Object.entries(i.stats))e.some(k=>k.id===g)&&typeof y=="string"&&Tn.includes(y)&&(d[g]=y);let p=new Map(e.filter(g=>typeof g.width=="number").map(g=>[g.id,g.width])),u=Xa(i.columns,e,c,d,p),h=Ja(i.groupProperties,t),b=_(i.header)?i.header:{},f={...typeof b.titleColumnId=="string"&&e.some(g=>g.id===b.titleColumnId)?{titleColumnId:b.titleColumnId}:{},...typeof b.iconColumnId=="string"&&e.some(g=>g.id===b.iconColumnId)?{iconColumnId:b.iconColumnId}:{}},m=typeof i.coverColumnId=="string"&&e.some(g=>g.id===i.coverColumnId&&g.type==="image")?i.coverColumnId:void 0;return{id:typeof i.id=="string"&&i.id.length>0?i.id:V("v"),name:typeof i.name=="string"&&i.name.trim()?i.name.trim().slice(0,120):n==="board"?"Board":"Table",type:n,filters:o,filter:s,...i.filterMode==="or"?{filterMode:"or"}:{},...r?{groupBy:r}:{},...h.length>0?{groupProperties:h}:{},...i.hideEmptyGroups===!0?{hideEmptyGroups:!0}:{},...l.length>0?{sorts:l}:{},...a?{sort:a}:{},columns:u,...c.length>0?{hiddenColumns:c}:{},...Object.keys(d).length>0?{stats:d}:{},...Object.keys(f).length>0?{header:f}:{},...m?{coverColumnId:m}:{}}}function er(i,e="database"){if(!_(i))return Ye({variant:e});let t=i.variant==="table"?"table":i.variant==="database"?"database":e,n=new Set,o=[];Array.isArray(i.columns)&&i.columns.forEach((b,f)=>{let m=Wa(b,f,n);m&&o.push(m)}),o.length===0&&o.push(De("Column 1"));let s=new Set,r=[];if(Array.isArray(i.rows))for(let b of i.rows){let f=Ya(b,o,s);f&&r.push(f)}let a=bi(i.sort,o),l=Ys(i.view,o,s),c=[];if(Array.isArray(i.views)){let b=new Set;for(let f of i.views.slice(0,100)){let m=Ys(f,o,s);!m?.id||b.has(m.id)||(b.add(m.id),c.push(m))}}let d=typeof i.activeViewId=="string"&&c.some(b=>b.id===i.activeViewId)?i.activeViewId:c[0]?.id,p=typeof i.title=="string"&&i.title.trim()?i.title.trim().slice(0,200):void 0,u=[l,...c].some(b=>{let f=b?.header?.titleColumnId;return typeof f=="string"&&o.some(m=>m.id===f)}),h=typeof i.titleColumnId=="string"&&o.some(b=>b.id===i.titleColumnId)?i.titleColumnId:u?void 0:o[0]?.id;return{variant:t,columns:o,rows:r,...p?{title:p}:{},...h?{titleColumnId:h}:{},...a?{sort:a}:{},...l?{view:l}:{},...c.length>0?{views:c}:{},...d?{activeViewId:d}:{}}}function Yt(i){return{...i,...i.runs?{runs:Ne(i.runs)}:{},...i.values?{values:[...i.values]}:{},...i.files?{files:i.files.map(e=>({...e}))}:{},...i.relations?{relations:i.relations.map(e=>({...e}))}:{},...i.people?{people:i.people.map(e=>({...e}))}:{}}}function Za(i){return{content:Ne(i.content)}}function tr(i,e){if(i.type==="group"){let n=i.conditions.flatMap(o=>{let s=tr(o,e);return s?[s]:[]});return{type:"group",op:i.op,conditions:n}}let t=e.get(i.columnId);return t?{...i,columnId:t}:void 0}function Xs(i,e,t,n){let o=i.filters.flatMap(m=>{let g=e.get(m.columnId);return g?[{...m,columnId:g}]:[]}),s=i.filter?tr(i.filter,e):void 0,r=i.groupBy?e.get(i.groupBy):void 0,a=(i.sorts??(i.sort?[i.sort]:[])).flatMap(m=>{let g=e.get(m.columnId);return g?[{...m,columnId:g}]:[]}),l=(i.hiddenColumns??[]).flatMap(m=>{let g=e.get(m);return g?[g]:[]}),c={};for(let[m,g]of Object.entries(i.stats??{})){let y=e.get(m);y&&(c[y]=g)}let d=i.columns?.flatMap(m=>{let g=e.get(m.id);return g?[{...m,id:g}]:[]}),p=i.groupProperties?.map(m=>({...m,...m.manuallyCardSort?{manuallyCardSort:m.manuallyCardSort.flatMap(g=>{let y=n?.get(g);return y?[y]:[]})}:{}})),u=i.header?.titleColumnId?e.get(i.header.titleColumnId):void 0,h=i.header?.iconColumnId?e.get(i.header.iconColumnId):void 0,b=u||h?{...u?{titleColumnId:u}:{},...h?{iconColumnId:h}:{}}:void 0,f=i.coverColumnId?e.get(i.coverColumnId):void 0;return{...t?{id:t}:i.id?{id:i.id}:{},...i.name?{name:i.name}:{},type:i.type,filters:o,...s?{filter:s}:{},...i.filterMode?{filterMode:i.filterMode}:{},...r?{groupBy:r}:{},...p?{groupProperties:p}:{},...i.hideEmptyGroups?{hideEmptyGroups:!0}:{},...a.length>0?{sorts:a}:{},...d?{columns:d}:{},...l.length>0?{hiddenColumns:l}:{},...Object.keys(c).length>0?{stats:c}:{},...b&&Object.keys(b).length>0?{header:b}:{},...f?{coverColumnId:f}:{}}}function nr(i,e,t){let n=new Map,o=i.columns.map(u=>{let h=V("c");return n.set(u.id,h),{...u,id:h,...u.options?{options:[...u.options]}:{},...u.data?{data:{...u.data}}:{}}}),s=new Map,r=i.rows.map(u=>{let h={};for(let[f,m]of Object.entries(u.cells)){let g=n.get(f);g&&(h[g]=Yt(m))}let b=V("r");return s.set(u.id,b),{id:b,cells:h,...u.page?{page:Za(u.page)}:{}}});for(let u of o){if(u.formula&&(u.formula={...u.formula,...u.formula.format?{format:{...u.formula.format}}:{},expression:yn(u.formula.expression,(f,m)=>{if(m){let g=i.columns.find(y=>y.id===m)?.relation;if(!g||g.pageId||g.databaseId!==e)return f}return n.get(f)??f})}),!u.relation)continue;let{syncedColumnId:h,...b}=u.relation;if(u.relation=b,!b.pageId&&t&&b.databaseId===e){b.databaseId=t;let f=h&&n.get(h);f&&(u.relation.syncedColumnId=f);for(let m of r)for(let g of m.cells[u.id]?.relations??[])g.rowId=s.get(g.rowId)??g.rowId}}let a=i.view?Xs(i.view,n,void 0,s):void 0,l=new Map,c=i.views?.map(u=>{let h=V("v");return u.id&&l.set(u.id,h),Xs(u,n,h,s)}),d=i.activeViewId?l.get(i.activeViewId):c?.[0]?.id,p=i.titleColumnId?n.get(i.titleColumnId):void 0;return{variant:i.variant,...i.title?{title:i.title}:{},...p?{titleColumnId:p}:{},columns:o,rows:r,...i.sort&&n.has(i.sort.columnId)?{sort:{columnId:n.get(i.sort.columnId),direction:i.sort.direction}}:{},...a?{view:a}:{},...c&&c.length>0?{views:c}:{},...d?{activeViewId:d}:{}}}function ut(i){return i.text??(i.runs?H(i.runs):"")}function se(i,e,t){if(t&&(i=t.context.row(t.row).cells[t.columnId]),!i)return"";if(e==="relation")return i.text??i.relations?.map(n=>n.label??n.rowId).join(", ")??"";if(e==="checkbox")return i.checked?"true":"";if(e==="multi-select")return(i.values??[]).join(", ");if(e==="files")return(i.files??[]).map(n=>n.name).join(", ");if(e==="people")return(i.people??[]).map(n=>n.label).join(", ");if(e==="progress"){let n=Zn(ut(i));return n===null?"":String(n)}return e==="image"?oe(ut(i))??"":ut(i)}function me(i,e,t){if(t&&(i=t.context.row(t.row).cells[t.columnId]),!i)return"";if(e==="formula")return js(i)??i.text??"";if(e==="relation")return se(i,e);if(e==="checkbox")return i.checked?"✓":"";if(e==="multi-select")return(i.values??[]).join(" · ");if(e==="files")return(i.files??[]).map(n=>n.name).join(" · ");if(e==="people")return(i.people??[]).map(n=>n.label).join(" · ");if(e==="progress"){let n=Zn(ut(i));return n===null?"":`${n}%`}return e==="image"?oe(ut(i))??"":ut(i)}function el(i,e){if(e==="formula"&&i.trim()&&Number.isFinite(Number(i)))return Number(i);if(e==="number"||e==="progress"){let t=Number.parseFloat(i);return Number.isFinite(t)?t:Number.NaN}if(e==="date"){let t=Date.parse(i);return Number.isFinite(t)?t:Number.NaN}return i.toLocaleLowerCase()}function ir(i,e,t){if(t.length===0)return[...i];let n=new Map(e.map(r=>[r.id,r])),o=[];for(let r of t){let a=n.get(r.columnId);a&&o.push({column:a,direction:r.direction})}if(o.length===0)return[...i];let s=i.map((r,a)=>({row:r,index:a,keys:o.map(({column:l})=>{let c=se(r.cells[l.id],l.type);return c?l.type==="checkbox"?r.cells[l.id]?.checked?1:0:el(c,l.type):null})}));return s.sort((r,a)=>{for(let l=0;l<o.length;l+=1){let c=o[l],d=r.keys[l]??null,p=a.keys[l]??null;if(d===null&&p===null)continue;if(d===null)return 1;if(p===null)return-1;let u=0;if(typeof d=="number"&&typeof p=="number"?Number.isNaN(d)&&Number.isNaN(p)?u=0:Number.isNaN(d)?u=1:Number.isNaN(p)?u=-1:u=d-p:u=or.compare(String(d),String(p)),u!==0)return c.direction==="desc"?-u:u}return r.index-a.index}),s.map(r=>r.row)}function Me(i){return i.sorts&&i.sorts.length>0?i.sorts:i.sort?[i.sort]:[]}function fi(i){return i.views&&i.views.length>0?i.views:i.view?[i.view]:[{id:"view-default",name:"Table",type:"table",filters:[],filter:{type:"group",op:"and",conditions:[]},columns:i.columns.map(e=>({id:e.id,width:e.width??Dn})),...i.sort?{sort:i.sort}:{}}]}function gi(i,e=wt(i)){let t=new Map(i.columns.map(a=>[a.id,a])),n=new Set(e.hiddenColumns??[]),o=e.stats??{},s=[],r=new Set;for(let a of e.columns??[]){let l=t.get(a.id);if(!l||r.has(a.id))continue;r.add(a.id);let c=a.stat??o[a.id];s.push({column:l,width:a.width??l.width??Dn,hide:a.hide===!0||n.has(a.id),...c?{stat:c}:{}})}for(let a of i.columns){if(r.has(a.id))continue;let l=o[a.id];s.push({column:a,width:a.width??Dn,hide:n.has(a.id),...l?{stat:l}:{}})}return s}function mi(i,e=wt(i)){return gi(i,e).filter(t=>!t.hide).map(t=>t.column)}function Gt(i,e=wt(i)){let t=i.titleColumnId??e.header?.titleColumnId;return(t?i.columns.find(n=>n.id===t):void 0)??mi(i,e)[0]??i.columns[0]}function wt(i){let e=fi(i);return e.find(t=>t.id===i.activeViewId)??e[0]}function sr(i,e){let t=Me(e);return t.length>0?t:i.sort?[i.sort]:[]}function rr(i,e){return e?e.project(i):i.columns.some(t=>t.type==="formula"||t.type==="relation")?new ve().project(i):i}function Sn(i,e){return i=rr(i,e),ir(i.rows,i.columns,sr(i,wt(i)))}function Qn(i,e){return i?e.type==="checkbox"?i.checked!==!0:e.type==="multi-select"?!i.values?.length:e.type==="files"?!i.files?.length:e.type==="people"?!i.people?.length:e.type==="progress"?Zn(ut(i))===null:e.type==="image"?!oe(ut(i)):!ut(i):!0}function tl(i){return(i.value??"").split(/[\n,]/u).map(e=>e.trim()).filter(Boolean)}function nl(i,e,t){if(t.operator==="isEmpty")return Qn(i.cells[e.id],e);if(t.operator==="isNotEmpty")return!Qn(i.cells[e.id],e);let n=i.cells[e.id],o=se(n,e.type).trim(),s=(t.value??"").trim(),r=o.toLocaleLowerCase(),a=s.toLocaleLowerCase(),l=tl(t).map(c=>c.toLocaleLowerCase());switch(e.type){case"checkbox":{let c=n?.checked===!0;return t.operator==="isChecked"?c:t.operator==="isUnchecked"?!c:t.operator==="is"?c===(s===""||a==="true"):t.operator==="isNot"?c!==(s===""||a==="true"):!0}case"formula":case"number":case"progress":{if(e.type==="formula"&&!["equal","notEqual","greaterThan","lessThan","greaterThanOrEqual","lessThanOrEqual"].includes(t.operator))break;let c=Number.parseFloat(o),d=e.type==="progress"&&s.endsWith("%")?s.slice(0,-1).trim():s,p=Number.parseFloat(d);if(!Number.isFinite(c)||!Number.isFinite(p))return t.operator==="notEqual";switch(t.operator){case"equal":return c===p;case"notEqual":return c!==p;case"greaterThan":return c>p;case"lessThan":return c<p;case"greaterThanOrEqual":return c>=p;case"lessThanOrEqual":return c<=p;default:break}break}case"date":{let c=Date.parse(o),d=Date.parse(s);if(!Number.isFinite(c)||!Number.isFinite(d))return!1;if(t.operator==="before")return c<d;if(t.operator==="after")return c>d;break}case"select":{if(t.operator==="isAnyOf")return l.includes(r);if(t.operator==="isNoneOf")return!l.includes(r);break}case"multi-select":{let c=(n?.values??[]).map(d=>d.toLocaleLowerCase());if(t.operator==="containsAny")return l.length===0||l.some(d=>c.includes(d));if(t.operator==="containsAll")return l.length===0||l.every(d=>c.includes(d));if(t.operator==="doesNotContainAny")return l.length===0||l.every(d=>!c.includes(d));if(t.operator==="doesNotContainAll")return l.length===0||!l.every(d=>c.includes(d));break}default:break}switch(t.operator){case"contains":return a===""||r.includes(a);case"doesNotContain":return a!==""&&!r.includes(a);case"startsWith":return r.startsWith(a);case"endsWith":return r.endsWith(a);case"is":return r===a;case"isNot":return r!==a;default:return!0}}function ar(i){return i.type!=="group"?!0:i.conditions.some(e=>ar(e))}function lr(i,e,t){if(e.type==="group"){let o=[];for(let s of e.conditions)s.type==="group"&&!ar(s)||s.type!=="group"&&!t.has(s.columnId)||o.push(lr(i,s,t));return o.length===0?!0:e.op==="or"?o.some(Boolean):o.every(Boolean)}let n=t.get(e.columnId);return n?nl(i,n,e):!0}function pt(i){return i.filter?i.filter:{type:"group",op:i.filterMode==="or"?"or":"and",conditions:i.filters??[]}}function xi(i,e=wt(i),t){i=rr(i,t);let n=pt(e),o;if(n.conditions.length===0)o=[...i.rows];else{let s=new Map(i.columns.map(r=>[r.id,r]));o=i.rows.filter(r=>lr(r,n,s))}return ir(o,i.columns,sr(i,e))}function cr(i,e,t,n){n&&(n.project(i),e=e.map(s=>n.row(s)));let o=t.trim().toLocaleLowerCase();return o?e.filter(s=>i.columns.some(r=>me(s.cells[r.id],r.type).toLocaleLowerCase().includes(o))):[...e]}function ol(i){return Number.isFinite(i)?Number.isInteger(i)?String(i):i.toLocaleString(void 0,{maximumFractionDigits:2}):""}function Ln(i,e,t,n){if(n&&(i=i.map(p=>n.row(p))),!t)return"";if(t==="count")return String(i.length);if(t==="countEmpty")return String(i.filter(p=>Qn(p.cells[e.id],e)).length);if(t==="countNotEmpty")return String(i.filter(p=>!Qn(p.cells[e.id],e)).length);let o=i.map(p=>se(p.cells[e.id],e.type).trim()).filter(Boolean);if(t==="countValues")return String(o.length);if(t==="countUnique")return String(new Set(o).size);let s=o.map(p=>Number.parseFloat(p)).filter(p=>Number.isFinite(p));if(t!=="sum"&&t!=="average"&&t!=="median"&&t!=="min"&&t!=="max"&&t!=="range"||s.length===0)return"";let r=e.type==="progress"?"%":"",a=p=>{let u=ol(p);return u?`${u}${r}`:""};if(t==="sum")return a(s.reduce((p,u)=>p+u,0));if(t==="min"||t==="max"||t==="range"){let p=s[0]??0,u=p;for(let h=1;h<s.length;h+=1){let b=s[h];b<p&&(p=b),b>u&&(u=b)}return a(t==="min"?p:t==="max"?u:u-p)}if(t==="average")return a(s.reduce((p,u)=>p+u,0)/s.length);let l=s.slice().sort((p,u)=>p-u),c=Math.floor(l.length/2),d=l.length%2===0?((l[c-1]??0)+(l[c]??0))/2:l[c]??0;return a(d)}function pi(i,e){let t=e.groupProperties??[],n=new Map(t.map(l=>[l.key,l])),o=new Map(t.map((l,c)=>[l.key,c])),r=n.size>0?[...i].sort((l,c)=>{let d=o.get(l.key)??-1,p=o.get(c.key)??-1;return d<0&&p<0?0:d<0?1:p<0?-1:d-p}):i,a=Me(e).length>0;return r.filter(l=>!(e.hideEmptyGroups&&l.rows.length===0)).map(l=>{let c=n.get(l.key),d=l.rows;if(!a&&c?.manuallyCardSort?.length){let p=new Map(c.manuallyCardSort.map((u,h)=>[u,h]));d=[...d].sort((u,h)=>{let b=p.get(u.id),f=p.get(h.id);return b===void 0&&f===void 0?0:b===void 0?1:f===void 0?-1:b-f})}return{...l,rows:d,...c?.hide?{hidden:!0}:{},...c?.collapsed?{collapsed:!0}:{}}})}function dr(i,e=wt(i),t){return yi(i,e,xi(i,e,t))}function yi(i,e,t){let n=e.groupBy?i.columns.find(s=>s.id===e.groupBy):void 0;if(!n)return[{key:"all",label:"All rows",rows:t}];if(n.type==="checkbox")return pi([{key:"true",label:"Checked",rows:t.filter(s=>s.cells[n.id]?.checked===!0)},{key:"false",label:"Unchecked",rows:t.filter(s=>s.cells[n.id]?.checked!==!0)}],e);if(n.type==="select"||n.type==="multi-select"){let s=[...n.options??[]],r=new Set(s),a=new Map,l=[];for(let u of t){let h=u.cells[n.id];if(n.type==="multi-select"){let b=h?.values;if(!b||b.length===0){l.push(u);continue}let f=b.length>1?new Set:null;for(let m of b){if(f){if(f.has(m))continue;f.add(m)}let g=a.get(m);g||(g=[],a.set(m,g)),g.push(u)}}else{let b=h?.text;if(!b){l.push(u);continue}let f=a.get(b);f||(f=[],a.set(b,f)),f.push(u)}}let c=[...a.keys()].filter(u=>!r.has(u)).sort(),p=[...s,...c].map(u=>({key:u,label:u,rows:a.get(u)??[]}));return l.length>0&&p.push({key:"",label:"No value",rows:l}),pi(p,e)}let o=new Map;for(let s of t){let r=me(s.cells[n.id],n.type),a=o.get(r)??[];a.push(s),o.set(r,a)}return pi([...o.entries()].sort(([s],[r])=>s===""?1:r===""?-1:or.compare(s,r)).map(([s,r])=>({key:s,label:s||"No value",rows:r})),e)}var Ua,Ka,ja,Tn,En,Dn,In,Mn,_,or,Rt=G(()=>{"use strict";qt();Qo();wn();dt();Wt();Ua=["text","number","progress","select","multi-select","date","checkbox","url","image","files","people","relation","formula"],Ka=i=>typeof i=="string"&&Ua.includes(i),ja=["contains","doesNotContain","startsWith","endsWith","is","isNot","isEmpty","isNotEmpty","equal","notEqual","greaterThan","lessThan","greaterThanOrEqual","lessThanOrEqual","before","after","isChecked","isUnchecked","isAnyOf","isNoneOf","containsAny","containsAll","doesNotContainAny","doesNotContainAll"],Tn=["count","countValues","countUnique","countEmpty","countNotEmpty","sum","average","median","min","max","range"],En={count:"Count all",countValues:"Count values",countUnique:"Count unique",countEmpty:"Count empty",countNotEmpty:"Count not empty",sum:"Sum",average:"Average",median:"Median",min:"Min",max:"Max",range:"Range"},Dn=180,In=100,Mn=480;_=i=>typeof i=="object"&&i!==null&&!Array.isArray(i);or=new Intl.Collator(void 0,{numeric:!0,sensitivity:"base"})});function vi(i,e,t,n,o){Object.defineProperty(e,ur,{value:{previous:new WeakRef(i),from:t,into:n,offset:o}})}function pr(i,e){let t=e[ur];return t?.previous.deref()===i?t:void 0}var ur,wi=G(()=>{"use strict";ur=Symbol.for("@nobita/core/blockMerge")});function il(i){let e=br.get(i);return e||(e=Object.entries(i.cells).filter(([,t])=>t.colspan||t.rowspan),br.set(i,e)),e}function ht(i){let e=hr.get(i);if(e)return e;let t={spans:[],slots:new Map},n=i.columns.length,o;for(let[s,r]of i.rows.entries()){let a=il(r);if(a.length){o??=new Map(i.columns.map((l,c)=>[l.id,c]));for(let[l,c]of a){let d=o.get(l);if(d===void 0)continue;let p={rowStart:s,columnStart:d,rowEnd:Math.min(i.rows.length,s+(c.rowspan??1))-1,columnEnd:Math.min(n,d+(c.colspan??1))-1};t.spans.push(p);for(let u=s;u<=p.rowEnd;u++)for(let h=d;h<=p.columnEnd;h++)t.slots.set(u*n+h,p)}}}return hr.set(i,t),t}function Te(i,e,t){if(!(t<0||t>=i.columns.length))return ht(i).slots.get(e*i.columns.length+t)}function eo(i,e){let t={...e},n;do{n=!1;for(let o of ht(i).spans)o.rowEnd<t.rowStart||o.rowStart>t.rowEnd||o.columnEnd<t.columnStart||o.columnStart>t.columnEnd||o.rowStart>=t.rowStart&&o.rowEnd<=t.rowEnd&&o.columnStart>=t.columnStart&&o.columnEnd<=t.columnEnd||(t.rowStart=Math.min(t.rowStart,o.rowStart),t.rowEnd=Math.max(t.rowEnd,o.rowEnd),t.columnStart=Math.min(t.columnStart,o.columnStart),t.columnEnd=Math.max(t.columnEnd,o.columnEnd),n=!0)}while(n);return t}function kt(i,e,t){let n={text:i.text};return i.runs&&(n.runs=i.runs),t>1&&(n.colspan=t),e>1&&(n.rowspan=e),n}function to(i){let e=i.rows;return{set(t,n,o){let s=i.columns[n].id,r=e[t];!o?.text&&!o?.colspan&&!o?.rowspan&&(o=void 0),r.cells[s]!==o&&(e===i.rows&&(e=e.slice()),r===i.rows[t]&&(e[t]=r={...r,cells:{...r.cells}}),o?r.cells[s]=o:delete r.cells[s])},result:()=>e===i.rows?i:{...i,rows:e}}}function Xt(i,e){if(!i.rows[e.rowStart]||!i.rows[e.rowEnd]||!i.columns[e.columnStart]||!i.columns[e.columnEnd])return i;let t=to(i);for(let n=e.rowStart;n<=e.rowEnd;n++)for(let o=e.columnStart;o<=e.columnEnd;o++){let s=Te(i,n,o);if(!s)t.set(n,o);else if(n===Math.max(e.rowStart,s.rowStart)&&o===Math.max(e.columnStart,s.columnStart)){let r=s.rowEnd-s.rowStart+1,a=s.columnEnd-s.columnStart+1;i.rows[s.rowStart].cells[i.columns[s.columnStart].id]?.text&&t.set(s.rowStart,s.columnStart,kt({text:""},r,a))}}return t.result()}function ki(i,e){let{rowStart:t,rowEnd:n,columnStart:o,columnEnd:s}=eo(i,e);if(!i.rows[t]||!i.rows[n]||!i.columns[o]||!i.columns[s]||t>n||o>s||t===n&&o===s)return i;let r=Te(i,t,o);if(r&&r.rowStart===t&&r.rowEnd===n&&r.columnStart===o&&r.columnEnd===s)return i;let a=[],l=0;for(let u=t;u<=n;u++)for(let h=o;h<=s;h++){let b=i.rows[u].cells[i.columns[h].id];if(b?.text){if(l+=b.text.length+(a.length?1:0),l>Pt)return i;a.length&&a.push({text:`
`});for(let f of b.runs??[{text:b.text}])a.push(f)}}let c=O(a),d={text:H(c)};c.some(u=>u.marks)&&(d.runs=c);let p=to(i);for(let u=t;u<=n;u++)for(let h=o;h<=s;h++)p.set(u,h,u===t&&h===o?kt(d,n-t+1,s-o+1):void 0);return p.result()}function fr(i,e){let t=to(i);for(let n of ht(i).spans){if(n.rowEnd<e.rowStart||n.rowStart>e.rowEnd||n.columnEnd<e.columnStart||n.columnStart>e.columnEnd)continue;let o=i.rows[n.rowStart].cells[i.columns[n.columnStart].id];t.set(n.rowStart,n.columnStart,kt(o,1,1))}return t.result()}function Ci(i,e,t){let n=i.rows.findIndex(s=>s.id===e),o=i.columns.findIndex(s=>s.id===t);return fr(i,{rowStart:n,rowEnd:n,columnStart:o,columnEnd:o})}function Oe(i,e,t){let{spans:n}=ht(i);if(!n.length)return e;let o=i[t],s=e[t],r=new Map(s.map((c,d)=>[c.id,d])),a=t==="rows",l=to(e);for(let c of n){let{rowStart:d,columnStart:p}=c,u=i.rows[d].cells[i.columns[p].id],h=a?d:p,b=a?c.rowEnd:c.columnEnd,f=o.slice(h,b+1).flatMap(S=>{let F=r.get(S.id);return F===void 0?[]:[F]});if(!f.length)continue;let m=o.length===s.length,g=Math.min(...f),y=Math.max(...f),k=m&&y-g+1!==f.length,w=k?f[0]:g,C=y-w+1,E=a?C:c.rowEnd-d+1,v=a?c.columnEnd-p+1:C;m&&w!==f[0]&&l.set(a?f[0]:d,a?p:f[0]);let I=a?w:d,D=a?p:w,T=k?1:E,M=k?1:v;if((e.rows[I].cells[e.columns[D].id]!==u||(u.rowspan??1)!==T||(u.colspan??1)!==M)&&l.set(I,D,kt(u,T,M)),s.length>o.length&&y-w>=f.length)for(let S=w+1;S<y;S++)f.includes(S)||l.set(a?S:d,a?p:S)}return l.result()}var Pt,hr,br,no=G(()=>{"use strict";dt();Pt=1e4,hr=new WeakMap,br=new WeakMap});function At(i){return i.some(e=>!!(e.marks&&(e.marks.bold||e.marks.italic||e.marks.underline||e.marks.strike||e.marks.code||e.marks.link||e.marks.highlight||e.marks.color||e.marks.mention||e.marks.page)))}function sl(i){let e=i.some(n=>n.text.includes("\r"))?i.map(n=>n.text.includes("\r")?{...n,text:n.text.replace(/\r\n?/gu,`
`)}:n):i,t=O(e);return B(t)>Pt?j(t,0,Pt):t}function rl(i,e){if(i.length!==e.length)return!1;for(let t=0;t<i.length;t+=1){let n=i[t],o=e[t];if(!n||!o||n.text!==o.text||!Xn(n.marks,o.marks))return!1}return!0}function Xe(i){return{id:i?.id??V("tc"),...i?.width!==void 0?{width:i.width}:{},...i?.backgroundColor?{backgroundColor:i.backgroundColor}:{}}}function $e(i){return{id:i?.id??V("tr"),...i?.backgroundColor?{backgroundColor:i.backgroundColor}:{},cells:{}}}function Ve(i={}){let e=Math.max(1,Math.min(oo,Math.floor(i.columns??3))),t=Math.max(1,Math.min(io,Math.floor(i.rows??3)));return{columns:Array.from({length:e},()=>Xe()),rows:Array.from({length:t},()=>$e())}}function al(i){if(i.runs!==void 0){let e=Ge(i.runs),t=B(e)>Pt?j(e,0,Pt):e;if(t.length>0){let n=H(t);return At(t)?{text:n,runs:t}:{text:n}}}return{text:gr(i.text)}}function so(i){if(!Rn(i))return Ve();let e=new Set,t=[];if(Array.isArray(i.columns))for(let a of i.columns.slice(0,oo)){if(!Rn(a))continue;let l=typeof a.id=="string"&&a.id.length>0?a.id:"",c=l&&!e.has(l)?l:V("tc");e.add(c);let d=typeof a.width=="number"&&Number.isFinite(a.width)?Math.max(60,Math.min(240,a.width)):void 0,p=typeof a.backgroundColor=="string"&&a.backgroundColor?a.backgroundColor.slice(0,40):void 0;t.push({id:c,...d!==void 0?{width:d}:{},...p?{backgroundColor:p}:{}})}t.length===0&&t.push(Xe(),Xe(),Xe());let n=new Set,o=[],s=new Array(t.length).fill(0),r=(a,l)=>typeof a=="number"&&Number.isInteger(a)&&a>1?Math.min(a,l):1;if(Array.isArray(i.rows)){let a=i.rows.slice(0,io).filter(Rn);for(let l of a){let c=typeof l.id=="string"&&l.id.length>0?l.id:"",d=c&&!n.has(c)?c:V("tr");n.add(d);let p={};if(Rn(l.cells))for(let[h,b]of t.entries()){if(s[h]>o.length)continue;let f=l.cells[b.id];if(!Rn(f))continue;let m=al(f),g=r(f.rowspan,a.length-o.length),y=r(f.colspan,t.length-h);for(let k=1;k<y;k++)if(s[h+k]>o.length){y=k;break}g>1||y>1?(p[b.id]=kt(m,g,y),s.fill(o.length+g,h,h+y)):m.text&&(p[b.id]=m)}let u=typeof l.backgroundColor=="string"&&l.backgroundColor?l.backgroundColor.slice(0,40):void 0;o.push({id:d,...u?{backgroundColor:u}:{},cells:p})}}return o.length===0&&o.push($e(),$e(),$e()),{columns:t,rows:o}}function ro(i,e){let t=i?.cells[e];return t?t.text??(t.runs?H(t.runs):""):""}function Di(i){let e=i.text??(i.runs?H(i.runs):"");return i.runs&&i.runs.length>0?{...i,text:e,runs:Ne(i.runs)}:{...i,text:e}}function Ti(i){let e=new Map,t=i.columns.map(o=>{let s=V("tc");return e.set(o.id,s),{...o,id:s}}),n=i.rows.map(o=>{let s={};for(let[r,a]of Object.entries(o.cells)){let l=e.get(r);l&&(a.text||a.colspan||a.rowspan||a.runs?.length)&&(s[l]=Di(a))}return{id:V("tr"),...o.backgroundColor?{backgroundColor:o.backgroundColor}:{},cells:s}});return{columns:t,rows:n}}function ll(i,e,t){if(!ht(i).spans.length)return[e,t];let n=i.rows.findIndex(r=>r.id===e),o=i.columns.findIndex(r=>r.id===t),s=n>=0&&o>=0?Te(i,n,o):void 0;return s?[i.rows[s.rowStart].id,i.columns[s.columnStart].id]:[e,t]}function cl(i,e,t,n){let o=gr(n),s=e[t];return(s?.text??"")===o&&!s?.runs||(e===i&&(e={...e}),o||s?.rowspan||s?.colspan?e[t]=kt({text:o},s?.rowspan??1,s?.colspan??1):delete e[t]),e}function Ei(i,e,t,n){let o=i.rows;for(let[s,r]of n.entries()){let a=e+s,l=o[a];if(!l)continue;let c=l.cells;for(let[d,p]of r.entries()){let u=i.columns[t+d],h=t+d,b=u&&Te(i,a,h);u&&(!b||b.rowStart===a&&b.columnStart===h)&&(c=cl(l.cells,c,u.id,p))}c!==l.cells&&(o===i.rows&&(o=o.slice()),o[a]={...l,cells:c})}return o===i.rows?i:{...i,rows:o}}function Ii(i,e,t,n){[e,t]=ll(i,e,t);let o=i.rows.find(d=>d.id===e);if(!o)return i;let s=sl(n),r=H(s),a=o.cells[t];if(!r&&!a?.colspan&&!a?.rowspan)return a?{...i,rows:i.rows.map(d=>{if(d.id!==e)return d;let p={...d.cells};return delete p[t],{...d,cells:p}})}:i;let l=At(s);if(a&&a.text===r&&(l?a.runs&&rl(a.runs,s):!a.runs))return i;let c=l?{text:r,runs:s}:{text:r};return{...i,rows:i.rows.map(d=>d.id!==e?d:{...d,cells:{...d.cells,[t]:kt(c,a?.rowspan??1,a?.colspan??1)}})}}function bt(i,e=null,t="after"){if(i.rows.length>=io)return{data:i,rowId:""};let n=$e(),o=e?i.rows.findIndex(a=>a.id===e):i.rows.length-1,s=o<0?i.rows.length:t==="before"?o:o+1,r=i.rows.slice();return r.splice(s,0,n),{data:Oe(i,{...i,rows:r},"rows"),rowId:n.id}}function ao(i,e){return i.rows.length<=1?i:Oe(i,{...i,rows:i.rows.filter(t=>t.id!==e)},"rows")}function ft(i,e=null,t="after"){if(i.columns.length>=oo)return{data:i,columnId:""};let n=Xe(),o=e?i.columns.findIndex(a=>a.id===e):i.columns.length-1,s=o<0?i.columns.length:t==="before"?o:o+1,r=i.columns.slice();return r.splice(s,0,n),{data:Oe(i,{...i,columns:r},"columns"),columnId:n.id}}function lo(i,e){return i.columns.length<=1?i:Oe(i,{columns:i.columns.filter(t=>t.id!==e),rows:i.rows.map(t=>{let n={...t.cells};return delete n[e],{...t,cells:n}})},"columns")}function Mi(i,e,t){let n=Math.max(60,Math.min(240,Math.round(t)));return{...i,columns:i.columns.map(o=>o.id===e?{...o,width:n}:o)}}function Ct(i){return i===""?'""':/[\t\n\r"]/u.test(i)?`"${i.replace(/"/gu,'""')}"`:i}function Si(i){return i.rows.map(t=>i.columns.map(n=>ro(t,n.id)).map(Ct).join("	")).join(`
`)}function co(i,e){if(i.rows.length>=io)return{data:i,rowId:e};let t=i.rows.findIndex(r=>r.id===e),n=i.rows[t];if(!n)return{data:i,rowId:e};let o={id:V("tr"),...n.backgroundColor?{backgroundColor:n.backgroundColor}:{},cells:Object.fromEntries(Object.entries(n.cells).map(([r,a])=>[r,Di(a)]))},s=i.rows.slice();return s.splice(t+1,0,o),{data:Oe(i,{...i,rows:s},"rows"),rowId:o.id}}function uo(i,e){if(i.columns.length>=oo)return{data:i,columnId:e};let t=i.columns.findIndex(r=>r.id===e),n=i.columns[t];if(!n)return{data:i,columnId:e};let o={...n.width!==void 0?{width:n.width}:{},...n.backgroundColor?{backgroundColor:n.backgroundColor}:{},id:V("tc")},s=i.columns.slice();return s.splice(t+1,0,o),{data:Oe(i,{columns:s,rows:i.rows.map(r=>{let a=r.cells[n.id];return a?{...r,cells:{...r.cells,[o.id]:Di(a)}}:r})},"columns"),columnId:o.id}}function po(i,e,t){let n=i.rows.findIndex(a=>a.id===e),o=n+t;if(n<0||o<0||o>=i.rows.length)return i;let s=i.rows.slice(),[r]=s.splice(n,1);return r?(s.splice(o,0,r),Oe(i,{...i,rows:s},"rows")):i}function ho(i,e,t){let n=i.columns.findIndex(a=>a.id===e),o=n+t;if(n<0||o<0||o>=i.columns.length)return i;let s=i.columns.slice(),[r]=s.splice(n,1);return r?(s.splice(o,0,r),Oe(i,{...i,columns:s},"columns")):i}function mr(i,e,t,n){if(e===t)return null;let o=i.findIndex(d=>d.id===e),s=i.findIndex(d=>d.id===t);if(o<0||s<0)return null;let r=o<s?s-1:s,a=n==="before"?r:r+1;if(a===o)return null;let l=i.slice(),[c]=l.splice(o,1);return c?(l.splice(a,0,c),l):null}function Li(i,e,t,n="before"){let o=mr(i.rows,e,t,n);return o?Oe(i,{...i,rows:o},"rows"):i}function Ri(i,e,t,n="before"){let o=mr(i.columns,e,t,n);return o?Oe(i,{...i,columns:o},"columns"):i}function bo(i,e){let t=i.rows.findIndex(n=>n.id===e);return Xt(i,{rowStart:t,rowEnd:t,columnStart:0,columnEnd:i.columns.length-1})}function Bi(i,e){let t=i.columns.findIndex(n=>n.id===e);return Xt(i,{rowStart:0,rowEnd:i.rows.length-1,columnStart:t,columnEnd:t})}function fo(i,e,t){return{...i,rows:i.rows.map(n=>{if(n.id!==e)return n;let o={...n};return t?o.backgroundColor=t:delete o.backgroundColor,o})}}function Pi(i,e,t){return{...i,columns:i.columns.map(n=>{if(n.id!==e)return n;let o={...n};return t?o.backgroundColor=t:delete o.backgroundColor,o})}}var Rn,oo,io,gr,Jt=G(()=>{"use strict";no();wn();dt();Rn=i=>typeof i=="object"&&i!==null&&!Array.isArray(i),oo=100,io=1e3,gr=i=>typeof i=="string"?i.replace(/\r\n?/gu,`
`).slice(0,Pt):""});function P(i,e){let t=e?.text===void 0?[]:typeof e.text=="string"?O([{text:e.text}]):O(e.text);return{id:e?.id??V(),type:i,text:t,props:e?.props?{...e.props}:xr(i),children:e?.children??[]}}function xr(i){switch(i){case"heading":return{level:1};case"todo":return{checked:!1};case"code":return{language:"ts"};case"callout":return{tone:"info"};case"database":return{database:Ye({variant:"database"})};case"table":return{table:Ve()};default:return{}}}function Tt(i){return{version:1,id:i?.id??ni(),title:i?.title??"",...i?.icon?{icon:i.icon}:{},blocks:i?.blocks??[P("paragraph")]}}function R(i,e){for(let t of i){if(t.id===e)return t;let n=R(t.children,e);if(n)return n}return null}function Q(i,e,t=null,n=0){for(let o=0;o<i.length;o+=1){let s=i[o];if(!s)continue;if(s.id===e)return{block:s,parent:t,siblings:i,index:o,depth:n};let r=Q(s.children,e,s,n+1);if(r)return r}return null}function Ai(i,e){for(let t of i){if(t.id===e)return[t];let n=Ai(t.children,e);if(n.length>0)return[t,...n]}return[]}function Hi(i,e,t=null,n=0){for(let o of i)e(o,t,n),Hi(o.children,e,o,n+1)}function Se(i){let e=[];return Hi(i,t=>e.push(t)),e}function Ni(i,e,t){for(let n=0;n<i.length;n+=1){let o=i[n];if(o.id===e){let s=t(o);if(s===o)return i;let r=i.slice();return r[n]=s,r}if(o.children.length>0){let s=Ni(o.children,e,t);if(s!==o.children){let r=i.slice();return r[n]={...o,children:s},r}}}return i}function ce(i,e,t){let n=Ni(i.blocks,e,t);return n===i.blocks?i:{...i,blocks:n}}function yr(i,e,t){return ce(i,e,n=>({...n,text:O(t)}))}function Dt(i,e,t){if(e===null){let n=t(i);return n?{blocks:n,changed:!0}:{blocks:i,changed:!1}}for(let n=0;n<i.length;n+=1){let o=i[n];if(o.id===e){let s=t(o.children);if(!s)return{blocks:i,changed:!1};let r=i.slice();return r[n]={...o,children:s},{blocks:r,changed:!0}}if(o.children.length>0){let s=Dt(o.children,e,t);if(s.changed){let r=i.slice();return r[n]={...o,children:s.blocks},{blocks:r,changed:!0}}}}return{blocks:i,changed:!1}}function Je(i,e,t){if(t.length===0)return i;if(e===null)return{...i,blocks:[...t,...i.blocks]};let n=Q(i.blocks,e);if(!n)return i;let o=Dt(i.blocks,n.parent?.id??null,s=>{let r=s.findIndex(l=>l.id===e);if(r<0)return null;let a=s.slice();return a.splice(r+1,0,...t),a});return o.changed?{...i,blocks:o.blocks}:i}function vr(i,e,t){if(e===null)return{...i,blocks:[...i.blocks,t]};let n=Dt(i.blocks,e,o=>[...o,t]);return n.changed?{...i,blocks:n.blocks}:i}function Fi(i,e){return Oi(i,e).doc}function Oi(i,e){let t=Q(i.blocks,e);if(!t)return{doc:i,block:null};let n=t.parent?.id??null,o=Dt(i.blocks,n,s=>{let r=s.findIndex(l=>l.id===e);if(r<0)return null;let a=s.slice();return a.splice(r,1),a});return{doc:o.changed?{...i,blocks:o.blocks}:i,block:t.block}}function Le(i,e,t,n){let o=Q(i.blocks,e);if(!o)return i;if(n==="child"){let a=Dt(i.blocks,e,l=>[...l,t]);return a.changed?{...i,blocks:a.blocks}:i}let s=o.parent?.id??null,r=Dt(i.blocks,s,a=>{let l=a.findIndex(d=>d.id===e);if(l<0)return null;let c=a.slice();return c.splice(n==="before"?l:l+1,0,t),c});return r.changed?{...i,blocks:r.blocks}:i}function Qt(i,e,t,n){if(e===t||!Q(i.blocks,e)||Ai(i.blocks,t).some(r=>r.id===e))return i;let s=Oi(i,e);return s.block?Le(s.doc,t,s.block,n):i}function Bn(i,e){let t=Q(i.blocks,e);if(!t||t.index===0)return i;let n=t.siblings[t.index-1];return n?Qt(i,e,n.id,"child"):i}function Zt(i,e){let t=Q(i.blocks,e);return!t||!t.parent?i:Qt(i,e,t.parent.id,"after")}function $i(i,e,t,n){let o=R(i.blocks,e);if(!o){let h=P("paragraph");return{doc:vr(i,null,h),newBlock:h,caretOffset:0}}let s=B(o.text),r=Math.max(0,Math.min(t,s)),a=j(o.text,0,r),l=j(o.text,r,s),c=o.type,d=c==="todo"?{...o.props,checked:!1}:c==="numbered"?{...o.props}:{...o.props},p={id:n??V(),type:c,text:l,props:d,children:[]},u=yr(i,e,a);return u=Je(u,e,[p]),r<s&&vi(i,u,e,p.id,r),{doc:u,newBlock:p,caretOffset:0}}function Vi(i,e){let t=Q(i.blocks,e);if(!t||t.index===0)return null;let n=t.siblings[t.index-1];return n?{doc:wr(i,n,t.block),caretBlockId:n.id,caretOffset:B(n.text)}:null}function zi(i,e){let t=Q(i.blocks,e);if(!t)return null;let n=t.siblings[t.index+1];return n?wr(i,t.block,n):null}function wr(i,e,t){let n=ce(i,e.id,s=>({...s,text:O([...s.text,...t.text]),children:[...s.children,...t.children]})),o=Fi(n,t.id);return vi(i,o,t.id,e.id),o}function Re(i){let e=V();return{id:e,type:i.type,text:i.text.map(t=>({text:t.text,...t.marks?{marks:{...t.marks}}:{}})),props:{...i.props,...i.props.data!==void 0&&{data:structuredClone(i.props.data)},...i.props.database?{database:nr(i.props.database,i.id,e)}:{},...i.props.table?{table:Ti(i.props.table)}:{}},children:i.children.map(Re)}}function Ui(i,e){if(e.size===0||i.length===0)return i;let t=!1,n=[];for(let o of i){if(e.has(o.id)){t=!0;continue}if(o.children.length>0){let s=Ui(o.children,e);if(s!==o.children){t=!0,n.push({...o,children:s});continue}}n.push(o)}return t?n:i}function Qe(i,e){if(e.size===0)return[];let t=[],n=o=>{for(let s of o)e.has(s.id)?t.push(s):s.children.length>0&&n(s.children)};return n(i),t}function Pn(i,e){if(e.size===0)return{doc:i,focusBlockId:i.blocks[0]?.id??""};let t=Se(i.blocks),n=new Set(Qe(i.blocks,e).map(c=>c.id));if(n.size===0)return{doc:i,focusBlockId:i.blocks[0]?.id??""};let o=Ui(i.blocks,n);if(o.length===0){let c=P("paragraph");return{doc:{...i,blocks:[c]},focusBlockId:c.id}}let s=Se(o),r=new Set(s.map(c=>c.id)),a=t.findIndex(c=>!r.has(c.id)),l="";if(a>=0){for(let c=a-1;c>=0;c-=1){let d=t[c];if(d&&r.has(d.id)){l=d.id;break}}if(!l)for(let c=a+1;c<t.length;c+=1){let d=t[c];if(d&&r.has(d.id)){l=d.id;break}}}return l||(l=s[0].id),{doc:{...i,blocks:o},focusBlockId:l}}function Ki(i,e){let t=Qe(i.blocks,e);if(t.length===0)return{doc:i,duplicatedIds:[]};let n=t.map(Re);return{doc:Je(i,t[t.length-1].id,n),duplicatedIds:n.map(s=>s.id)}}function ji(i,e,t,n){let o=Qe(i.blocks,e);if(o.length===0||o.some(c=>R([c],t)!==null)||!Q(i.blocks,t))return i;let s=new Set(o.map(c=>c.id)),r=Ui(i.blocks,s),a=Q(r,t);if(!a)return i;let l=n==="child"?Dt(r,t,c=>[...c,...o]):Dt(r,a.parent?.id??null,c=>{let d=c.findIndex(u=>u.id===t);if(d<0)return null;let p=c.slice();return p.splice(n==="before"?d:d+1,0,...o),p});return l.changed?{...i,blocks:l.blocks}:i}var Ht=G(()=>{"use strict";wi();wn();Rt();Jt();dt()});function en(i,e){return i?.cells[e]?.relations??[]}function _i(i,e,t,n){return!i||i.databaseId===e&&(!i.pageId||i.pageId===n)&&(!i.syncedColumnId||i.syncedColumnId===t)}function kr(i,e){return i?.databaseId===e.databaseId&&i.pageId===e.pageId&&i.syncedColumnId===e.syncedColumnId}function qi(i,e,t){let n=[],o=(s,r,a)=>{if(!s)return;let l=s.columns.filter(d=>d.type==="relation"&&d.relation?.syncedColumnId);if(!l.length)return;let c=new Map(r?.rows.map(d=>[d.id,d]));for(let d of l){let p=d.relation,u=r?.columns.find(b=>b.id===d.id)?.relation,h=kr(u,p);for(let b of s.rows){let f=en(b,d.id);if(!f.length)continue;let m=h?en(c.get(b.id),d.id):void 0;if(m===f)continue;let g=new Set(m?.map(y=>y.rowId));for(let y of f)g.has(y.rowId)||n.push({sourceId:i,sourceRowId:b.id,columnId:d.id,target:p,targetRowId:y.rowId,linked:a})}}};return o(e,t,!1),o(t,e,!0),n}function An(i,e){return i.map(t=>{if(!t.cells[e])return t;let n={...t.cells};return delete n[e],{...t,cells:n}})}function Gi(i,e,t,n){let o=new Map;n&&o.set(e,n);let s=n?qi(e,t,n).filter(a=>!a.target.pageId):[],r=t.columns!==n?.columns;if(s.length||r){let a=Lt(i.blocks),l=new WeakSet,c=new WeakMap,d=(b,f)=>{let m=c.get(b);if(m===void 0)return c.set(b,null),b.findIndex(g=>g.id===f);if(m===null){m=new Map;for(let g=0;g<b.length;g++)m.set(b[g].id,g);c.set(b,m)}return m.get(f)??-1},p=(b,f,m,g,y)=>{let k=o.get(b)??a.get(b);if(!k)return;let w=k.columns.find(M=>M.id===m);if(w?.type!=="relation")return;let C=k.rows;l.has(C)||(C=C.slice(),l.add(C),o.set(b,{...k,rows:C}));let E=d(C,f);if(E<0)return;let v=C[E],I=en(v,m),D=y&&w.relation?.limit===1?[]:I.filter(M=>M.rowId!==g);y&&D.push({rowId:g});let T={...v.cells};D.length?T[m]={relations:D}:delete T[m],C[E]={...v,cells:T}},u=(b,f,m)=>{let g=o.get(b.databaseId)??a.get(b.databaseId),y=g?.columns.find(w=>w.id===b.syncedColumnId);if(!g||y?.type!=="relation")return;let k=y.relation;if(_i(k,e,f)){if(!n||m!==void 0&&!!k?.syncedColumnId!==m){let{syncedColumnId:w,...C}=k??{databaseId:e},E=m?{...C,syncedColumnId:f}:C;o.set(b.databaseId,{...g,rows:n?g.rows:An(g.rows,y.id),columns:g.columns.map(v=>v===y?{...v,relation:E}:v)})}return{target:g,reverse:y}}},h=({target:b,sourceRowId:f,columnId:m,targetRowId:g,linked:y})=>{let{databaseId:k,syncedColumnId:w}=b,C=u(b,m,y||void 0);if(!(!C||!w)){if(y&&C.reverse.relation?.limit===1){let E=(v,I,D)=>en(v.rows[d(v.rows,I)],D);if(!E(o.get(e),f,m).some(v=>v.rowId===g))return;for(let v of E(C.target,g,w))v.rowId!==f&&p(e,v.rowId,m,g,!1)}p(k,g,w,f,y)}};for(let b of s)b.linked||h(b);if(r){let b=(f,m,g)=>{for(let y of f.columns){let k=y.relation;if(k?.syncedColumnId&&!k.pageId&&!kr(m?.columns.find(w=>w.id===y.id)?.relation,k)){let w=u(k,y.id,g);if(!g||!w)continue;let C=new Map(f.rows.map(v=>[v.id,new Set(en(v,y.id).map(I=>I.rowId))])),E=w.target.rows;for(let v of l.has(E)?E.slice():E)for(let I of en(v,k.syncedColumnId)){let D=C.get(I.rowId);!D||D.has(v.id)||(k.limit&&D.size?p(k.databaseId,v.id,k.syncedColumnId,I.rowId,!1):(p(e,I.rowId,y.id,v.id,!0),D.add(v.id)))}}}};b(t,n,!1),n&&b(n,t,!0)}for(let b of s)b.linked&&h(b)}for(let[a,l]of o)i=ce(i,a,c=>({...c,props:{...c.props,database:l}}));return i}var Cr=G(()=>{"use strict";qt();Ht()});function dl(i,e,t={}){let n={};switch(e.align&&(n.align=e.align),i){case"heading":n.level=t.level??e.level??1;break;case"todo":n.checked=t.checked??!1;break;case"code":n.language=t.language??e.language??"ts";break;case"callout":n.tone=t.tone??e.tone??"info";break;case"image":{let o=t.src??e.src,s=t.alt??e.alt,r=t.caption??e.caption;o&&(n.src=o),s&&(n.alt=s),r&&(n.caption=r);break}case"database":n.database=t.database??e.database??Ye({variant:"database"});break;case"table":n.table=t.table??e.table??Ve();break;case"page":{let o=t.pageId??e.pageId,s=t.pageTitle??e.pageTitle,r=t.pageIcon??e.pageIcon;o&&(n.pageId=o),s&&(n.pageTitle=s),r&&(n.pageIcon=r);break}default:if(ue(i)){let o=t.data===void 0?e.data:t.data;o!==void 0&&(n.data=o)}break}return n}function gt(i,e,t,n={}){return ce(i,e,o=>{if(o.type===t&&(t!=="heading"||(n.level??o.props.level)===o.props.level)&&Object.keys(n).length===0)return o;let s=t==="code"?O(o.text.map(r=>({text:r.text}))):t==="divider"||t==="image"||t==="database"||t==="page"||t==="table"?[]:o.text;return{...o,type:t,text:s,props:dl(t,o.props,n)}})}function Wi(i,e){return ce(i,e,t=>({...t,props:{...t.props,checked:!t.props.checked}}))}function go(i,e,t){return ce(i,e,n=>{let o={...n.props};return t?o.align=t:delete o.align,{...n,props:o}})}function Yi(i,e,t){return ce(i,e,n=>{let o={...n.props};return t==="info"?delete o.tone:o.tone=t,{...n,props:o}})}function Xi(i,e,t){return ce(i,e,n=>({...n,props:{...n.props,language:t}}))}function Ji(i,e,t){return ce(i,e,n=>({...n,props:{...n.props,...t}}))}var Hn,Dr=G(()=>{"use strict";Ht();Rt();Jt();dt();mn();Hn=[{type:"paragraph",label:"Text"},{type:"heading",level:1,label:"Heading 1"},{type:"heading",level:2,label:"Heading 2"},{type:"heading",level:3,label:"Heading 3"},{type:"heading",level:4,label:"Heading 4"},{type:"heading",level:5,label:"Heading 5"},{type:"heading",level:6,label:"Heading 6"},{type:"bulleted",label:"Bulleted List"},{type:"numbered",label:"Numbered List"},{type:"todo",label:"To-do List"},{type:"quote",label:"Quote"},{type:"callout",label:"Callout"},{type:"code",label:"Code Block"},{type:"divider",label:"Divider"}]});function Qi(i,e){return i===e?!0:!i||!e?!1:i.blockId===e.blockId&&i.offset===e.offset}function mo(i,e){return i===e?!0:!i||!e?!1:Qi(i.anchor,e.anchor)&&Qi(i.focus,e.focus)}var ul,pl,Nn,Tr=G(()=>{"use strict";Ht();ul=200,pl=700,Nn=class{#e;#n=null;#o=[];#i=[];#t=new Set;#s=new Set;#a;#u;#l=null;#r=!1;constructor(e,t={}){this.#e=e,this.#a=t.historyLimit??ul,this.#u=t.mergeWindowMs??pl}get doc(){return this.#e}get selection(){return this.#n}#d=null;setHistoryAdapter(e){this.#d=e,this.#o=[],this.#i=[],this.#l=null}applyRemote(e,t,n="remote",o){let s=o===void 0?this.selection:o;if(o===void 0&&s&&t){let r=t(s.anchor),a=t(s.focus);s=r&&a?{anchor:r,focus:a}:null}this.update(()=>e,{source:n,history:!1,selection:s})}get canUndo(){return this.#d?!!this.#d.undo&&(this.#d.canUndo??!0):this.#o.length>0}get canRedo(){return this.#d?!!this.#d.redo&&(this.#d.canRedo??!0):this.#i.length>0}subscribe(e){return this.#t.add(e),()=>this.#t.delete(e)}subscribeSelection(e){return this.#s.add(e),()=>this.#s.delete(e)}setSelection(e){if(!mo(this.#n,e)){this.#n=e;for(let t of this.#s)t(e)}}replaceDoc(e,t={}){if(e===this.#e)return;if(this.#d&&this.#e.id!==e.id)throw new Error("Disconnect collaboration before changing document IDs");let n=this.#e,o=this.#n;this.#e=e,this.#n=null,this.#l=null,!this.#d&&t.history&&n!==e?(this.#o.push({before:n,after:e,selectionBefore:null,selectionAfter:null,time:Date.now()}),this.#c(),this.#i=[]):(this.#o=[],this.#i=[]),this.#b({doc:e,previous:n,previousSelection:o,selection:null,source:"replace"})}update(e,t={}){if(this.#r)return this.#e;let n=this.#e,o=e(n);if(o===n)return t.selection!==void 0&&this.setSelection(t.selection),n;let s=this.#n,r=t.selection===void 0?this.#n:t.selection,a=Date.now();if(!this.#d&&t.history!==!1){let l=t.mergeKey,c=this.#o[this.#o.length-1];if(l!==void 0&&c!==void 0&&c===this.#l&&c.mergeKey===l&&a-c.time<=this.#u&&this.#i.length===0)c.after=o,c.selectionAfter=r,c.time=a;else{let p={before:t.undoBase?.doc??n,after:o,selectionBefore:t.undoBase?t.undoBase.selection:s,selectionAfter:r,time:a,...l?{mergeKey:l}:{}};this.#o.push(p),this.#l=p,this.#c(),this.#i=[]}}else this.#l=null;return this.#e=o,t.selection!==void 0&&(this.#n=r),this.#b({doc:o,previous:n,previousSelection:s,selection:this.#n,source:t.source??"update"}),o}undo(){if(this.#d)return this.canUndo&&(this.#d.undo?.()??!1);let e=this.#o.pop();if(!e)return!1;this.#i.push(e),this.#l=null;let t=this.#e;return this.#e=e.before,this.#n=e.selectionBefore,this.#b({doc:e.before,previous:t,selection:this.#n,source:"undo"}),!0}redo(){if(this.#d)return this.canRedo&&(this.#d.redo?.()??!1);let e=this.#i.pop();if(!e)return!1;this.#o.push(e),this.#l=null;let t=this.#e;return this.#e=e.after,this.#n=e.selectionAfter,this.#b({doc:e.after,previous:t,selection:this.#n,source:"redo"}),!0}hasBlock(e){return R(this.#e.blocks,e)!==null}destroy(){this.#r=!0,this.#t.clear(),this.#s.clear()}#c(){for(;this.#o.length>this.#a;)this.#o.shift()}#b(e){for(let t of this.#t)t(e)}}});function tn(i,e){return{text:i.text,marks:{...i.marks??{},...e}}}function Zi(i,e,t){let n=t;for(;n<i.length;){let o=i.indexOf(e,n);if(o<0)return-1;let s=o>0&&i[o-1]==="`",r=i[o+e.length]==="`";if(!s&&!r)return o;n=o+1}return-1}function Lr(i){return i.length>=2&&i.startsWith(" ")&&i.endsWith(" ")&&/[^ ]/u.test(i)?i.slice(1,-1):i}function bl(i,e){if(i[e]!=="[")return null;let t=e+1;for(;t<i.length;){let c=i[t];if(c==="\\"&&t+1<i.length){t+=2;continue}if(c==="]")break;t+=1}if(i[t]!=="]"||i[t+1]!=="(")return null;let n=i.slice(e+1,t),o=t+2,s=o,r=0;for(;o<i.length;){let c=i[o];if(c==="\\"&&o+1<i.length){o+=2;continue}if(/\s/u.test(c??""))break;if(c==="("){r+=1,o+=1;continue}if(c===")"){if(r===0)break;r-=1,o+=1;continue}o+=1}if(r!==0||o===s)return null;let a=i.slice(s,o);if(i[o]===")")return{rawLabel:n,href:a,length:o+1-e};let l=/^\s+"[^"]*"\)/u.exec(i.slice(o));return l?{rawLabel:n,href:a,length:o+l[0].length-e}:null}function fl(i){let e=0;for(let t of i)if(t==="(")e+=1;else if(t===")"){if(e===0)return!1;e-=1}return e===0}function gl(i,e){let t=fl(i)?i:i.replace(/\(/gu,"%28").replace(/\)/gu,"%29");return e&&(t=t.replace(/\|/gu,"\\|")),t}function nn(i,e){if(!i)return[];let t=[],n="",o=()=>{n&&(t.push({text:n}),n="")},s=(a,l)=>{let c=l;for(;c<i.length;){let d=i[c];if(d==="\\"&&c+1<i.length){c+=2;continue}if(d==="`"){let p="`";for(;i[c+p.length]==="`";)p+="`";let u=Zi(i,p,c+p.length);if(u>=0){c=u+p.length;continue}c+=p.length;continue}if(i.startsWith(a,c))return c;c+=1}return-1},r=0;for(;r<i.length;){let a=i[r];if(!a)break;if(a==="\\"&&r+1<i.length){let d=i[r+1];if(d&&hl.has(d)){n+=d,r+=2;continue}}if(a==="`"){let d="`";for(;i[r+d.length]==="`";)d+="`";let p=Zi(i,d,r+d.length);if(p>r){o();let u=Lr(i.slice(r+d.length,p));t.push({text:u,marks:{code:!0}}),r=p+d.length;continue}n+=d,r+=d.length;continue}if(e&&a==="["){let d=bl(i,r);if(d){o();for(let p of nn(d.rawLabel,!1))t.push(tn(p,{link:d.href}));r+=d.length;continue}}if(i.startsWith("***",r)||i.startsWith("___",r)){let d=i.slice(r,r+3),p=s(d,r+3);if(p>r+3){o();let u=i.slice(r+3,p);for(let h of nn(u,e))t.push(tn(tn(h,{bold:!0}),{italic:!0}));r=p+3;continue}}if(i.startsWith("**",r)||i.startsWith("__",r)){let d=i.slice(r,r+2),p=s(d,r+2);if(p>r+2){o();let u=i.slice(r+2,p);for(let h of nn(u,e))t.push(tn(h,{bold:!0}));r=p+2;continue}}if(i.startsWith("~~",r)){let d=s("~~",r+2);if(d>r+2){o();let p=i.slice(r+2,d);for(let u of nn(p,e))t.push(tn(u,{strike:!0}));r=d+2;continue}}if(a==="*"||a==="_"){let d=s(a,r+1);if(d>r+1&&i[d+1]!==a){o();let p=i.slice(r+1,d);if(p.trim().length>0){for(let u of nn(p,e))t.push(tn(u,{italic:!0}));r=d+1;continue}}}n+=a,r+=1}return o(),O(t)}function Et(i){return nn(i,!0)}function es(i){let e=i.trim().replace(/^\|/u,"").replace(/\|$/u,""),t="\0PIPE\0";return e.replace(/\\\|/gu,t).split("|").map(n=>n.trim().replaceAll(t,"|"))}function ml(i){let e="",t=0;for(;t<i.length;){if(i[t]!=="\\"){e+=i[t],t+=1;continue}let n=t;for(;i[n]==="\\";)n+=1;let o=n-t,s=i[n],r=Math.floor(o/2);e+="\\".repeat(r*2),o%2===1&&(s==="<"||s===">")?(e+=s==="<"?Rr:Br,t=n+1):(o%2===1&&(e+="\\"),t=n)}return e}function Er(i){let e=[],t="",n=0;for(;n<i.length;){let c=i[n];if(c==="\\"&&n+1<i.length){t+=i.slice(n,n+2),n+=2;continue}if(c==="`"){let d="`";for(;i[n+d.length]==="`";)d+="`";let p=Zi(i,d,n+d.length);if(p>=0){let u=`\0CODE${e.length}\0`;e.push(Lr(i.slice(n+d.length,p))),t+=u,n=p+d.length;continue}t+=d,n+=d.length;continue}t+=c,n+=1}let o=Et(ml(t).replace(/<br\s*\/?>/giu,`
`)),s=[],r=/(\u0000CODE\d+\u0000)/gu;for(let c of o){let d=c.text.replaceAll(Rr,"<").replaceAll(Br,">");if(e.length===0||!d.includes("\0CODE")){s.push(c.marks?{text:d,marks:c.marks}:{text:d});continue}for(let p of d.split(r)){if(!p)continue;let u=/^\u0000CODE(\d+)\u0000$/u.exec(p);if(u?.[1]){let h=e[Number(u[1])]??"";h&&s.push({text:h,marks:{...c.marks??{},code:!0}})}else s.push(c.marks?{text:p,marks:c.marks}:{text:p})}}let a=O(s),l=H(a);if(l)return At(a)?{text:l,runs:a}:{text:l}}function xl(i){let e=es(i);return e.length>0&&e.every(t=>/^:?-{3,}:?$/u.test(t))}function yl(i){let e=s=>s.replace(/\|/gu,"\\|").replace(/\r?\n/gu," "),t=`| ${i.columns.map(s=>e(s.name)).join(" | ")} |`,n=`| ${i.columns.map(()=>"---").join(" | ")} |`,o=[t,n];for(let s of Sn(i)){let r=i.columns.map(a=>{let l=s.cells[a.id];if(a.type==="checkbox")return l?.checked?"[x]":"[ ]";if(a.type==="progress")return e(me(l,"progress"));if(a.type==="image"){let c=oe(l?.text);if(!c)return"";let d=c.replace(/\(/gu,"%28").replace(/\)/gu,"%29");return e(`![image](${d})`)}return a.type==="text"&&l?.runs&&l.runs.length>0?e(Nr(l.runs)):e(se(l,a.type))});o.push(`| ${r.join(" | ")} |`)}return o}function sn(i,e={}){let t=i.replace(/\r\n?/gu,`
`).split(`
`),n=[],o=[],s,r=0,a=(l,c)=>{if(c===null){o.length=0,n.push(l);return}for(;o.length>0&&c<=(o[o.length-1]?.indent??0);)o.pop();let d=o[o.length-1];d?d.block.children.push(l):n.push(l),o.push({block:l,indent:c})};for(;r<t.length;){let c=(t[r]??"").replace(/\t/gu,"    "),d=c.trim();if(d.length===0){o.length=0,r+=1;continue}if(d.startsWith("```")){let m=d.slice(3).trim()||"text",g=[];for(r+=1;r<t.length&&!(t[r]??"").trimStart().startsWith("```");)g.push(t[r]??""),r+=1;r+=1,o.length=0,n.push(P("code",{props:{language:m},text:g.join(`
`)}));continue}if(d.startsWith("|")&&r+1<t.length&&xl((t[r+1]??"").trim())){o.length=0;let m=es(d),g=m.map(()=>Xe()),y=[$e()];for(m.forEach((k,w)=>{let C=g[w];if(!C||!k)return;let E=Er(k);E&&(y[0].cells[C.id]=E)}),r+=2;r<t.length;){let k=(t[r]??"").trim();if(!k.startsWith("|"))break;let w=es(k),C=$e();g.forEach((E,v)=>{let I=Er(w[v]??"");I&&(C.cells[E.id]=I)}),y.push(C),r+=1}n.push(P("table",{props:{table:{columns:g,rows:y}}}));continue}let p=/^(#{1,6})\s+(.*)$/u.exec(d);if(p?.[1]&&p[2]!==void 0){o.length=0;let m=Math.min(6,p[1].length);e.extractTitle&&!s&&m===1&&n.length===0?s=p[2].trim():n.push(P("heading",{props:{level:m},text:Et(p[2])})),r+=1;continue}if(/^(?:---+|\*\*\*+|___+)\s*$/u.test(d)){o.length=0,n.push(P("divider")),r+=1;continue}let u=c.length-c.trimStart().length,h=/^([-*+]|\d+[.)])\s+(.*)$/u.exec(c.trimStart());if(h?.[2]!==void 0){let m=h[1]??"-",g=h[2],y=/^\[([ xX])\]\s+(.*)$/u.exec(g),k;y?.[2]!==void 0?k=P("todo",{text:Et(y[2]),props:{checked:y[1]==="x"||y[1]==="X"}}):/^\d/u.test(m)?k=P("numbered",{text:Et(g)}):k=P("bulleted",{text:Et(g)}),a(k,u),r+=1;continue}let b=/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/u.exec(d);if(b?.[2]){o.length=0,n.push(P("image",{props:{src:b[2],...b[1]?{alt:b[1]}:{}}})),r+=1;continue}if(d.startsWith(">")){o.length=0;let m=[];for(;r<t.length;){let g=(t[r]??"").trimStart();if(!g.startsWith(">"))break;m.push(g.replace(/^>\s?/u,"")),r+=1}n.push(P("quote",{text:Et(m.join(`
`))}));continue}o.length=0;let f=[d];for(r+=1;r<t.length;){let m=(t[r]??"").trim();if(m.length===0||/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|`{3}|---|\*\*\*|___|[|])/u.test(m)||/^!\[[^\]]*\]\([^)]*\)$/u.test(m))break;f.push(m),r+=1}n.push(P("paragraph",{text:Et(f.join(`
`))}))}return n.length===0&&n.push(P("paragraph")),s===void 0?{blocks:n}:{title:s,blocks:n}}function Ir(i){return on(i).replace(/\|/gu,"\\|").replace(/</gu,"\\<").replace(/>/gu,"\\>").replace(/\n/gu,"<br>")}function on(i){let e="";for(let t of i)vl.has(t)?e+=`\\${t}`:e+=t;return e}function wl(i){let e=i?.marks;return!e||e.page||e.link&&J(e.link)||e.strike?!1:!!(e.bold||e.italic)}function Pr(i,e,t,n){let o="";for(let s=0;s<i.length;s+=1){let r=i[s],a=r.text,l=r.marks;if(!l){o+=e(a);continue}let c=l.code?t(a):e(a);if(l.code){let g="`";for(;c.includes(g);)g+="`";c=c.startsWith("`")||c.endsWith("`")||c.length>=2&&c.startsWith(" ")&&c.endsWith(" ")&&/[^ ]/u.test(c)?`${g} ${c} ${g}`:`${g}${c}${g}`}let p=(l.page?`#page-${encodeURIComponent(l.page.id).replace(/\(/gu,"%28").replace(/\)/gu,"%29")}`:null)??(l.link?J(l.link):null),u=!p&&!l.strike,h=o.endsWith("*"),b=o.endsWith("_"),f=wl(i[s+1]),m=u&&!b&&(h||f);l.bold&&l.italic?c=m?`_**${c}**_`:`***${c}***`:l.bold?c=m?`__${c}__`:`**${c}**`:l.italic&&(c=m?`_${c}_`:`*${c}*`),l.strike&&(c=`~~${c}~~`),p&&(c=`[${c}](${gl(p,n)})`),o+=c}return o}function Ar(i){return Pr(i,on,on,!1)}function kl(i){let e=[];for(let t of i){let n=t.marks;if(!n?.code||!t.text.includes(`
`)){e.push(t);continue}t.text.split(`
`).forEach((s,r)=>{r>0&&e.push({text:`
`}),s&&e.push({text:s,marks:n})})}return e}function Mr(i){return i?i.runs&&i.runs.length>0?Pr(kl(i.runs),Ir,e=>e.replace(/\|/gu,"\\|"),!0):Ir(i.text??""):""}function Sr(i,e){return i.split(`
`).map(t=>t.length>0?`${e}${t}`:t).join(`
`)}function Hr(i,e,t,n){let o=0;for(let s of i){let r="  ".repeat(e),a=Ar(s.text);switch(s.type){case"heading":t.push(`${r}${"#".repeat(s.props.level??1)} ${a}`);break;case"bulleted":t.push(`${r}- ${a}`);break;case"numbered":o+=1,t.push(`${r}${o}. ${a}`);break;case"todo":t.push(`${r}- [${s.props.checked?"x":" "}] ${a}`);break;case"quote":t.push(Sr(a,`${r}> `));break;case"code":t.push(`${r}\`\`\`${s.props.language??""}`),t.push(s.text.length>0?H(s.text):""),t.push(`${r}\`\`\``);break;case"divider":t.push(`${r}---`);break;case"image":{let l=oe(s.props.src);l?t.push(`${r}![${s.props.alt??""}](${l})`):s.props.alt&&t.push(`${r}${on(s.props.alt)}`),s.props.caption&&t.push(`${r}*${on(s.props.caption)}*`);break}case"database":{if(s.props.database){for(let l of yl(n.project(s.props.database)))t.push(`${r}${l}`);t.push("")}break}case"table":{let l=s.props.table??Ve({rows:1,columns:1}),c=l.columns.map(d=>Mr(l.rows[0]?.cells[d.id]));t.push(`${r}| ${c.join(" | ")} |`),t.push(`${r}| ${l.columns.map(()=>"---").join(" | ")} |`);for(let d of l.rows.slice(1))t.push(`${r}| ${l.columns.map(p=>Mr(d.cells[p.id])).join(" | ")} |`);break}case"page":{let l=on(s.props.pageTitle??s.props.pageId??"Untitled page"),c=s.props.pageId,d=c?`#page-${encodeURIComponent(c).replace(/\(/gu,"%28").replace(/\)/gu,"%29")}`:"";t.push(c?`${r}[${l}](${d})`:`${r}${l}`);break}case"callout":t.push(Sr(a,`${r}> `)),s.props.tone&&s.props.tone!=="info"&&(t.push(`${r}>`),t.push(`${r}> _${s.props.tone}_`));break;default:t.push(`${r}${a}`);break}s.type!=="bulleted"&&s.type!=="numbered"&&s.type!=="todo"&&s.children.length>0&&t.push(""),s.children.length>0&&Hr(s.children,e+1,t,n),s.type==="code"&&t.push("")}}function Fn(i,e={}){let t=[];return e.title!==!1&&i.title.trim()&&t.push(`# ${i.title.trim()}`,""),Hr(i.blocks,0,t,vn(i.blocks,e.resolveDatabase)),`${t.join(`
`).replace(/\n{3,}/gu,`

`).trim()}
`}function Nr(i){return Ar(i)}var hl,Rr,Br,vl,Fr=G(()=>{"use strict";qt();Ht();Jt();Rt();dt();Wt();hl=new Set(["\\","`","*","_","{","}","[","]","(",")","#","+","-",".","!","|",">","~"]);Rr="\0LT\0",Br="\0GT\0";vl=new Set(["\\","`","*","_","[","]"])});function ts(i){let e=/^(#{1,6})\s$/u.exec(i);if(e?.[1])return{type:"heading",props:{level:e[1].length},remove:i.length};if(/^[-*+]\s$/u.test(i))return{type:"bulleted",props:{},remove:i.length};if(/^1[.)]\s$/u.test(i))return{type:"numbered",props:{},remove:i.length};if(/^\[[ xX]?\]\s$/u.test(i))return{type:"todo",props:{checked:/^\[[xX]\]/u.test(i)},remove:i.length};if(/^>\s$/u.test(i))return{type:"quote",props:{},remove:i.length};let t=/^```([\w+-]*)\s$/u.exec(i);return t?{type:"code",props:{language:t[1]||"text"},remove:i.length}:/^(?:---|\*\*\*|___)\s$/u.test(i)?{type:"divider",props:{},remove:i.length}:null}function ns(i){for(let e of Cl){let t=e.pattern.exec(i);if(!t)continue;let n=t[0],o=t[e.textGroup];if(o===void 0)continue;let s=i.length-n.length,r={...e.marks};if(r.link===""){let a=t[2];if(!a)continue;r.link=a}return{start:s,end:i.length,text:o,marks:r}}return null}var Cl,Or=G(()=>{"use strict";Cl=[{pattern:/\*\*([^*\n]+)\*\*$/u,marks:{bold:!0},textGroup:1},{pattern:/__([^_\n]+)__$/u,marks:{bold:!0},textGroup:1},{pattern:/~~([^~\n]+)~~$/u,marks:{strike:!0},textGroup:1},{pattern:/`([^`\n]+)`$/u,marks:{code:!0},textGroup:1},{pattern:/(?<![\w*])\*([^*\n]+)\*$/u,marks:{italic:!0},textGroup:1},{pattern:/(?<![\w_])_([^_\n]+)_$/u,marks:{italic:!0},textGroup:1},{pattern:/\[([^\]\n]+)\]\(([^)\s]+)\)$/u,marks:{link:""},textGroup:1}]});function Il(i){if(!Nt(i))return{};let e={},t=i.level;(t===1||t===2||t===3||t===4||t===5||t===6)&&(e.level=t),typeof i.checked=="boolean"&&(e.checked=i.checked),typeof i.language=="string"&&(e.language=i.language);let n=i.tone;(n==="info"||n==="success"||n==="warning"||n==="danger")&&(e.tone=n);let o=i.align;return(o==="left"||o==="center"||o==="right")&&(e.align=o),typeof i.src=="string"&&(e.src=i.src),typeof i.alt=="string"&&(e.alt=i.alt),typeof i.caption=="string"&&(e.caption=i.caption),typeof i.collapsed=="boolean"&&(e.collapsed=i.collapsed),typeof i.pageId=="string"&&i.pageId.length>0&&(e.pageId=i.pageId),typeof i.pageTitle=="string"&&i.pageTitle.length>0&&(e.pageTitle=i.pageTitle.slice(0,200)),typeof i.pageIcon=="string"&&i.pageIcon.length>0&&(e.pageIcon=i.pageIcon.slice(0,40)),Nt(i.table)&&(e.table=so(i.table)),e}function $r(i,e){if(!Nt(i))return null;let t=typeof i.id=="string"&&i.id.length>0?i.id:"";(!t||e.has(t))&&(t=P("paragraph").id),e.add(t);let n=typeof i.type=="string"?i.type:"paragraph",o=Tl.includes(n)||ue(n)?n:"paragraph",s=Ge(i.text),r=Il(i.props);if(ue(o)&&Nt(i.props)&&i.props.data!==void 0)try{r.data=JSON.parse(JSON.stringify(i.props.data))}catch{}if(o==="database"){let l=Nt(i.props)?i.props:{};r.database=er(l.database,"database")}if(o==="table"){let l=Nt(i.props)?i.props:{};r.table=so(l.table)}let a=[];if(Array.isArray(i.children))for(let l of i.children){let c=$r(l,e);c&&a.push(c)}return o==="heading"&&r.level===void 0&&(r.level=1),o==="code"&&r.language===void 0&&(r.language="ts"),o==="todo"&&r.checked===void 0&&(r.checked=!1),o==="callout"&&r.tone===void 0&&(r.tone="info"),{id:t,type:o,text:s,props:r,children:a}}function It(i){let e=i;if(typeof i=="string")try{e=JSON.parse(i)}catch{return Tt()}if(!Nt(e))return Tt();let t=new Set,n=[];if(Array.isArray(e.blocks))for(let s of e.blocks){let r=$r(s,t);r&&n.push(r)}return n.length===0&&n.push(P("paragraph")),Tt({...typeof e.id=="string"&&e.id?{id:e.id}:{},title:El(e.title),...typeof e.icon=="string"?{icon:e.icon}:{},blocks:n})}function xo(i,e=!1){return JSON.stringify(i,null,e?2:0)}function yo(i){return di(i,he)}function Ml(i){return yo(i.text)}function Mt(i,e=vn(i)){let t=[];for(let n of i){let o=Ml(n),s=n.props.align?` style="text-align:${n.props.align}"`:"",r=n.children.length>0?`
${Mt(n.children,e)}`:"";switch(n.type){case"heading":{let a=n.props.level??1;t.push(`<h${a} data-block-id="${n.id}"${s}>${o}</h${a}>`);break}case"bulleted":t.push(`<ul><li data-block-id="${n.id}"${s}>${o}${r}</li></ul>`);break;case"numbered":t.push(`<ol><li data-block-id="${n.id}"${s}>${o}${r}</li></ol>`);break;case"todo":t.push(`<ul class="nb-todo"><li data-block-id="${n.id}"${s}><input type="checkbox" disabled${n.props.checked?" checked":""}> ${o}${r}</li></ul>`);break;case"quote":t.push(`<blockquote data-block-id="${n.id}"${s}>${o}${r}</blockquote>`);break;case"code":t.push(`<pre data-block-id="${n.id}"><code data-language="${he(n.props.language??"text")}">${he(Vr(n))}</code></pre>`);break;case"divider":t.push(`<hr data-block-id="${n.id}">`);break;case"callout":t.push(`<aside class="nb-callout nb-callout-${n.props.tone??"info"}" data-block-id="${n.id}">${o}${r}</aside>`);break;case"image":t.push(`<figure data-block-id="${n.id}"><img src="${he(oe(n.props.src)??"")}" alt="${he(n.props.alt??"")}">${n.props.caption?`<figcaption>${he(n.props.caption)}</figcaption>`:""}</figure>`);break;case"database":t.push(n.props.database?`<div data-block-id="${n.id}">${Ll(e.project(n.props.database))}</div>`:`<div data-block-id="${n.id}"></div>`);break;case"table":t.push(`${Sl(n)}${r}`);break;case"page":{let a=n.props.pageId??"",l=n.props.pageTitle??"Untitled page",c=n.props.pageIcon?`<span aria-hidden="true">${he(n.props.pageIcon)}</span> `:"";t.push(`<a class="nb-page-link" data-block-id="${n.id}" data-page-id="${he(a)}" data-page-title="${he(l)}" href="#page-${encodeURIComponent(a)}">${c}${he(l)}</a>${r}`);break}default:t.push(`<p data-block-id="${n.id}"${s}>${o}${r}</p>`);break}}return t.join(`
`)}function Vr(i){let e="";for(let t of i.text)e+=t.text;return e}function Sl(i){let e=i.props.table;if(!e)return`<table data-block-id="${i.id}"></table>`;let t=e.rows.map((n,o)=>`<tr>${e.columns.map((r,a)=>{let l=Te(e,o,a);if(l&&(l.rowStart!==o||l.columnStart!==a))return"";let c=n.cells[r.id],d=r.backgroundColor??n.backgroundColor,p=d?` style="background-color:${he(d)}"`:"",u=c?.runs&&c.runs.length>0?yo(c.runs):he(c?.text??""),h=c?.colspan?` colspan="${c.colspan}"`:"",b=c?.rowspan?` rowspan="${c.rowspan}"`:"";return`<td${h}${b}${p}>${u}</td>`}).join("")}</tr>`).join("");return`<table data-block-id="${i.id}">${t}</table>`}function Ll(i){let e=Sn(i),t=i.columns.map(o=>`<th>${he(o.name)}</th>`).join(""),n=e.map(o=>`<tr>${i.columns.map(r=>{let a=o.cells[r.id];if(r.type==="checkbox")return`<td><input type="checkbox" disabled${a?.checked?" checked":""}></td>`;if(r.type==="image"){let l=oe(a?.text);return l?`<td><img src="${he(l)}" alt="" loading="lazy"></td>`:"<td></td>"}return r.type==="text"&&a?.runs&&a.runs.length>0?`<td>${yo(a.runs)}</td>`:`<td>${he(me(a,r.type))}</td>`}).join("")}</tr>`).join(`
`);return`<table class="nb-database" data-variant="${he(i.variant)}">
<thead><tr>${t}</tr></thead>
<tbody>${n}</tbody>
</table>`}function vo(i,e=0,t=vn(i)){let n=[],o="  ".repeat(e),s=0;for(let r of i){let a=Vr(r);switch(r.type){case"heading":n.push(`${o}${"#".repeat(r.props.level??1)} ${a}`);break;case"bulleted":n.push(`${o}- ${a}`);break;case"numbered":s+=1,n.push(`${o}${s}. ${a}`);break;case"todo":n.push(`${o}${r.props.checked?"[x]":"[ ]"} ${a}`);break;case"quote":n.push(`${o}> ${a}`);break;case"code":n.push(`${o}${a}`);break;case"divider":n.push(`${o}---`);break;case"image":n.push(`${o}[image: ${r.props.alt??r.props.src??""}]`);break;case"database":{let l=r.props.database;if(l){n.push(`${o}${l.columns.map(c=>c.name).join(" | ")}`);for(let c of Sn(l,t))n.push(`${o}${l.columns.map(d=>d.type==="checkbox"?c.cells[d.id]?.checked?"[x]":"[ ]":me(c.cells[d.id],d.type)).join(" | ")}`)}break}case"table":for(let l of Si(r.props.table??{columns:[],rows:[]}).split(`
`))n.push(`${o}${l}`);break;case"page":n.push(`${o}[page: ${r.props.pageTitle??r.props.pageId??"Untitled page"}]`);break;default:a&&n.push(`${o}${a}`);break}r.children.length>0&&n.push(vo(r.children,e+1,t))}return n.join(`
`)}var Tl,Nt,El,he,zr=G(()=>{"use strict";qt();no();Ht();Rt();dt();Jt();mn();Wt();Tl=["paragraph","heading","bulleted","numbered","todo","quote","code","divider","callout","image","database","table","page"],Nt=i=>typeof i=="object"&&i!==null&&!Array.isArray(i),El=(i,e="")=>typeof i=="string"?i:e;he=i=>i.replace(/&/gu,"&amp;").replace(/</gu,"&lt;").replace(/>/gu,"&gt;").replace(/"/gu,"&quot;")});function Ur(i,e){let t=[],n=pr(i,e);i.title!==e.title&&t.push({type:"setTitle",title:e.title}),i.icon!==e.icon&&t.push({type:"setIcon",...e.icon!==void 0&&{icon:e.icon}});let o=new Map,s=new Map;function r(l,c,d){if(l===c)return;l.forEach((h,b)=>o.set(h.id,{block:h,parentId:d,index:b})),c.forEach((h,b)=>s.set(h.id,{block:h,parentId:d,index:b}));let p=new Map(l.map(h=>[h.id,h])),u=new Map(c.map(h=>[h.id,h]));for(let h of new Set([...p.keys(),...u.keys()])){let b=p.get(h)?.children,f=u.get(h)?.children;(b?.length||f?.length)&&r(b??[],f??[],h)}}r(i.blocks,e.blocks,null);for(let l of o.keys())s.has(l)||t.push({type:"deleteBlock",blockId:l});let a=new Map;for(let[l,{block:c,parentId:d,index:p}]of s){let u=o.get(l);if(!u){t.push({type:"insertBlock",parentId:d,index:p,block:{...c,children:[]},...n?.into===l&&n.offset!==void 0&&{split:{from:n.from,offset:n.offset}}});continue}u.parentId!==d||u.index<(a.get(d)??-1)?t.push({type:"moveBlock",blockId:l,parentId:d,index:p}):a.set(d,u.index);let h=u.block;if(h!==c){if(h.text!==c.text&&t.push({type:"replaceBlockText",blockId:l,...n?.into===l&&n.offset===void 0&&{mergedFrom:n.from},...n?.from===l&&n.offset!==void 0&&{splitSuffix:!0},previous:h.text,next:c.text}),h.type!==c.type)t.push({type:"setBlockType",blockId:l,blockType:c.type,props:c.props});else if(h.props!==c.props){let b={};for(let f of new Set([...Object.keys(h.props),...Object.keys(c.props)]))h.props[f]!==c.props[f]&&(f==="table"||f==="database"?f==="table"?t.push({type:"updateTable",blockId:l,...h.props.table&&{previous:h.props.table},...c.props.table&&{next:c.props.table}}):t.push({type:"updateDatabase",blockId:l,...h.props.database&&{previous:h.props.database},...c.props.database&&{next:c.props.database}}):b[f]=c.props[f]);Object.keys(b).length&&t.push({type:"updateBlockProps",blockId:l,patch:b})}}}return t}var Kr=G(()=>{"use strict";wi()});var Z=G(()=>{"use strict";mn();Rt();qt();Cr();no();Jt();wn();Ht();dt();Tr();Dr();Fr();Or();si();zr();Wt();Kr()});function rn(i){let e=0;for(let t=i.previousSibling;t;t=t.previousSibling)e+=1;return e}function wo(i){return i?.nodeType===Node.TEXT_NODE}function ss(i){if(wo(i))return i.data.length;if(i.nodeName==="BR")return 1;if(i.nodeType===Node.ELEMENT_NODE){let t=i.getAttribute("data-atomic-length");if(t!==null)return Number(t)||0}let e=0;for(let t=i.firstChild;t;t=t.nextSibling)e+=ss(t);return e}function Ze(i,e,t){let n=0,o=0,s=!1,r=a=>{if(!s){if(a!==i&&a.nodeType===Node.ELEMENT_NODE&&a.getAttribute("data-atomic-length")!==null){let l=Number(a.getAttribute("data-atomic-length"))||0;if(a===e||a.contains(e)){o=n+(t>0?l:0),s=!0;return}n+=l;return}if(a===e){if(wo(a))o=n+Math.max(0,Math.min(t,a.data.length));else{let l=0,c=0;for(let d=a.firstChild;d&&c<t;d=d.nextSibling,c+=1)l+=ss(d);o=n+l}s=!0;return}if(wo(a)){n+=a.data.length;return}if(a.nodeName==="BR"){n+=1;return}for(let l=a.firstChild;l;l=l.nextSibling)if(r(l),s)return}};return r(i),s?o:n}function et(i,e){let t=Math.max(0,e),n=0,o=null,s=l=>{if(wo(l)){let c=n+l.data.length;if(t<=c){let d=Math.max(0,t-n);return{node:l,offset:d}}return n=c,o=l,null}if(l.nodeName==="BR"){if(t<=n+1){let c=l.parentNode??i,d=rn(l);return{node:c,offset:Math.max(0,d)}}return n+=1,null}if(l!==i&&l.nodeType===Node.ELEMENT_NODE&&l.getAttribute("contenteditable")==="false"){let c=n+ss(l),d=l.parentNode??i,p=rn(l);return t<=n?{node:d,offset:Math.max(0,p)}:t<=c?{node:d,offset:Math.max(0,p+1)}:(n=c,o=null,null)}for(let c=l.firstChild;c;c=c.nextSibling){let d=s(c);if(d)return d}return null},r=s(i);if(r)return r;let a=o;return a?{node:a,offset:a.data.length}:{node:i,offset:i.childNodes.length}}function _r(i,e,t){if(e.blockId===t.blockId)return e.offset-t.offset;let n=i.indexOf(e.blockId),o=i.indexOf(t.blockId);return n-o}function be(i){let e=i;if(typeof e.getSelection=="function"){let t=e.getSelection();if(t&&t.rangeCount>0)return t}return i.ownerDocument.getSelection()}function qr(i,e){for(let t of[{shadowRoots:[i]},i])try{let n=e.getComposedRanges?.(t)[0];if(n&&i.contains(n.startContainer)&&i.contains(n.endContainer))return n}catch{}}function an(i){let e=be(i);if(!e)return null;let{anchorNode:t,focusNode:n}=e;if(t&&n&&i.contains(t)&&i.contains(n))return e;let o=qr(i,e);if(!o)return null;let{startContainer:s,startOffset:r,endContainer:a,endOffset:l}=o;return e.direction==="backward"?{anchorNode:a,anchorOffset:l,focusNode:s,focusOffset:r}:{anchorNode:s,anchorOffset:r,focusNode:a,focusOffset:l}}function Be(i){let e=be(i);if(!e)return null;if(e.rangeCount>0){let o=e.getRangeAt(0);if(i.contains(o.startContainer)&&i.contains(o.endContainer))return o}let t=qr(i,e);if(!t)return null;let n=i.ownerDocument.createRange();return n.setStart(t.startContainer,t.startOffset),n.setEnd(t.endContainer,t.endOffset),n}function Pe(i,e){let t=be(i.getRootNode());if(!t)return;let n=document.createRange();n.selectNodeContents(i),n.collapse(e==="start"),t.removeAllRanges(),t.addRange(n)}function Gr(i){let e=Be(i.getRootNode());if(e&&i.contains(e.endContainer)){let o=e.cloneRange();o.collapse(!1);let s=o.getClientRects(),r=s[s.length-1]??o.getBoundingClientRect();if(r.width+r.height>0)return r}let t=et(i,0),n=i.ownerDocument.createRange();try{n.setStart(t.node,t.offset),n.collapse(!0);let o=n.getBoundingClientRect();if(o.width+o.height>0)return o}catch{}return i.getBoundingClientRect()}function rs(i){let e=Be(i);if(!e)return null;let t=e.getBoundingClientRect();return t.width===0&&t.height===0?null:t}function as(i,e){let t=i;for(;t;){if(t===e)return!0;t=t.parentNode??(t instanceof ShadowRoot?t.host:null)}return!1}function mt(i,e){return i?(i.nodeType===Node.ELEMENT_NODE?i:i.parentElement)?.closest(e)??null:null}function ze(i,e,t=!1){if(!(i.metaKey||i.ctrlKey))return!1;let n=i.key.toLowerCase();return n!=="z"&&n!=="y"?!1:(i.preventDefault(),t&&i.stopPropagation(),e(n==="y"||i.shiftKey),!0)}function x(i,e,t){let n=document.createElement(i);return e&&(n.className=e),t!==void 0&&(n.textContent=t),n}var fe=G(()=>{"use strict"});var Ca={};Ra(Ca,{connect:()=>pc});function pc(i,e,t,n,o){let s=new AbortController,r={capture:!0,signal:s.signal},a=null,l=null,c=D=>t.querySelector('[data-block-id="'+CSS.escape(D)+'"]'),d=D=>c(D)?.querySelector(".nb-text");function p(D,T,M){return c(D)?.querySelector(`[data-row-id="${CSS.escape(T)}"][data-column-id="${CSS.escape(M)}"] :is(.nb-table-cell,.nb-db-rich-text)`)}function u(D){let T=D?.closest("[data-record-owner]")?.dataset,M=T?.rowId??D?.closest("[data-row-id]")?.dataset.rowId,S=D?.closest("[data-column-id]")?.dataset.columnId,F=T?.recordOwner??D?.closest("[data-block-id]")?.dataset.blockId;return{detail:T,rowId:M,columnId:S,id:F}}let h=({doc:D,remapPoint:T,remapCellOffset:M,remapPageOffset:S,history:F,historySelection:U})=>{if(a)return;let $=t.activeElement?.classList.contains("nb-body"),N=t.activeElement?.closest(".nb-table-cell,.nb-db-rich-text"),{detail:te,rowId:ae,columnId:ye,id:st}=u(N),rt=an(t),Ms;if(N&&st&&ae&&(ye?M:N.matches(".nb-db-page-text")&&S)&&rt&&N.contains(rt.anchorNode)&&N.contains(rt.focusNode)){let Ss=(Kt,Gn)=>{let gn=Ze(N,Kt,Gn);return ye?M(st,ae,ye,gn):S(st,ae,gn)},Ls=Ss(rt.anchorNode,rt.anchorOffset),Rs=Ss(rt.focusNode,rt.focusOffset);Ms=()=>{let Kt=N.isConnected?N:te?t.querySelector(`[data-record-owner="${CSS.escape(st)}"][data-row-id="${CSS.escape(ae)}"] ${ye?`[data-column-id="${CSS.escape(ye)}"] .nb-db-rich-text`:".nb-db-page-text"}`):ye?p(st,ae,ye):null;if(!Kt||Ls===null||Rs===null)return;Kt.focus({preventScroll:!0});let Gn=et(Kt,Ls),gn=et(Kt,Rs);be(t)?.setBaseAndExtent(Gn.node,Gn.offset,gn.node,gn.offset)}}e.applyRemote(D,T,F,U),Ms?.(),$&&o()};e.setHistoryAdapter(i),e.applyRemote(i.getDoc());let b=i.subscribe(h),f=e.subscribe(D=>{D.source!=="remote"&&D.source!=="undo"&&D.source!=="redo"&&i.applyLocalChange(D,Ur(D.previous,D.doc))}),m=".nb-text,.nb-table-cell,.nb-db-rich-text";t.addEventListener("compositionstart",D=>{let T=an(t);if(!T)return;let M=T.anchorNode,S=(M instanceof Element?M:M.parentElement)?.closest(m),{id:F,rowId:U,columnId:$}=u(S);if(!S||!F||!S.contains(T.focusNode)||S.closest("[contenteditable=false]")===S)return;let N=Ze(S,M,T.anchorOffset),te=Ze(S,T.focusNode,T.focusOffset);if(!S.classList.contains("nb-text")&&!(U&&($||S.matches(".nb-db-page-text"))))return;let ae={...N>te&&{backward:!0},blockId:F,from:Math.min(N,te),to:Math.max(N,te)};if(a=U?{...ae,rowId:U,...$&&{columnId:$}}:ae,U&&N===te){let ye=a;S.dispatchEvent(new CustomEvent("nb-composition-marks",{detail:(st,rt)=>{st===N&&(ye.pendingMarks=rt)}}))}l=S,i.beginComposition(a),D.stopPropagation()},r);for(let D of["beforeinput","input"])t.addEventListener(D,T=>{a&&T.stopPropagation()},r);t.addEventListener("compositionend",D=>{if(!a)return;D.stopPropagation();let T=l;l=null;let M=a,S=D.data;a=null;let F=S?i.commitComposition(S):i.cancelComposition(),U=F.remapPoint?.({blockId:M.blockId,offset:M.from});e.applyRemote(F.doc);let $=M.rowId===void 0?d(U?.blockId??M.blockId):T?.isConnected?T:M.columnId!==void 0?p(M.blockId,M.rowId,M.columnId):null;if($){let N=et($,U?.offset??M.from);be(t)?.collapse(N.node,N.offset)}},r);let g=document.createElement("div");n.append(g);let y=[],k=()=>{g.replaceChildren();let D=n.getBoundingClientRect();for(let{selection:T,user:M}of y){if(!T)continue;let S=d(T.anchor.blockId),F=d(T.focus.blockId);if(!S||!F)continue;let U=et(S,T.anchor.offset),$=et(F,T.focus.offset),N=document.createRange();N.setStart(U.node,U.offset),N.collapse(!0),N.comparePoint($.node,$.offset)<0?(N.setStart($.node,$.offset),N.setEnd(U.node,U.offset)):N.setEnd($.node,$.offset);for(let te of N.getClientRects()){let ae=document.createElement("div");ae.title=M.name,ae.className="nb-peer-selection",Object.assign(ae.style,{position:"absolute",pointerEvents:"none",backgroundColor:M.color,opacity:N.collapsed?"1":".25",top:te.top-D.top+"px",left:te.left-D.left+"px",width:Math.max(2,te.width)+"px",height:te.height+"px"}),g.append(ae)}}},w=i.subscribePresence?.(D=>{y=D,k()}),C=null,E=D=>{mo(D,C)||(C=D,i.setLocalPresence?.({user:{name:"",color:"#597ad4"},selection:D,focusedBlockId:D?.focus.blockId??null}))},v=e.subscribeSelection(E),I=e.subscribe(D=>{t.activeElement&&E(D.selection),y.length&&k()});return t.addEventListener("focusout",D=>{t.contains(D.relatedTarget)||(C=null,i.setLocalPresence?.(null))},r),t.addEventListener("scroll",k,r),window.addEventListener("resize",k,{signal:s.signal}),()=>{s.abort();let D=a?i.cancelComposition():void 0;a=null,b(),f(),I(),w?.(),v(),i.setLocalPresence?.(null),g.remove(),e.setHistoryAdapter(null),D&&e.applyRemote(D.doc,D.remapPoint)}}var Da=G(()=>{"use strict";Z();fe()});function Bs(i){let e=i&&Object.assign(Object.create(null),i);return(t,n)=>{let o=e?.[t]??t;return n===void 0?o:o.replace(/\{(?:name|count)\}/gu,()=>String(n))}}var Jo=`
:host {
  --nb-font-sans: var(--nb-font, Inter, "Source Sans 3", ui-sans-serif, -apple-system,
    BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif);
  --nb-font-mono: var(--nb-mono, ui-monospace, "SF Mono", "JetBrains Mono", Menlo,
    Consolas, monospace);
  --nb-bg: #ffffff;
  --nb-surface: #ffffff;
  --nb-bg-subtle: #f6f6f5;
  --nb-hover: #f1f1ef;
  --nb-text: #191919;
  --nb-text-secondary: #666664;
  --nb-text-tertiary: #9b9b97;
  --nb-text-placeholder: #b7b7b2;
  --nb-border: #e8e8e5;
  --nb-border-strong: #d8d8d3;
  --nb-accent: #2563eb;
  --nb-accent-soft: rgba(37, 99, 235, 0.1);
  --nb-selection: rgba(37, 99, 235, 0.18);
  --nb-code-bg: #f7f7f6;
  --nb-shadow: 0 1px 2px rgba(15, 15, 15, 0.05), 0 8px 24px rgba(15, 15, 15, 0.08);
  --nb-shadow-lg: 0 2px 4px rgba(15, 15, 15, 0.04), 0 18px 44px rgba(15, 15, 15, 0.14);
  --nb-min-height: 320px;
  --nb-page-width: 848px;
  --nb-page-padding-y: 56px;
  --nb-page-padding-x: 64px;
  --nb-callout-info: #eef4ff;
  --nb-callout-info-border: #cfe0ff;
  --nb-callout-success: #edf9f0;
  --nb-callout-success-border: #c9ecd5;
  --nb-callout-warning: #fff8e8;
  --nb-callout-warning-border: #f3e2b6;
  --nb-callout-danger: #fff0ee;
  --nb-callout-danger-border: #f4cdc7;

  --nb-hl-red: #fee2e2;
  --nb-hl-orange: #ffedd5;
  --nb-hl-yellow: #fef3c7;
  --nb-hl-green: #dcfce7;
  --nb-hl-teal: #ccfbf1;
  --nb-hl-blue: #dbeafe;
  --nb-hl-purple: #ede9fe;
  --nb-hl-grey: #eeeeec;
  --nb-fg-red: #b91c1c;
  --nb-fg-orange: #c2410c;
  --nb-fg-yellow: #a16207;
  --nb-fg-green: #15803d;
  --nb-fg-teal: #0f766e;
  --nb-fg-blue: #1d4ed8;
  --nb-fg-purple: #7e22ce;
  --nb-fg-grey: #6b7280;
  display: block;
  min-height: var(--nb-min-height);
  color: var(--nb-text);
  font-family: var(--nb-font-sans);
  font-size: 16px;
  line-height: 1.6;
  text-align: left;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
  color-scheme: light;
}

:host([hidden]) { display: none; }
:host([data-theme="dark"]) {
  --nb-bg: #1b1b1b;
  --nb-surface: #232323;
  --nb-bg-subtle: #262626;
  --nb-hover: #2d2d2d;
  --nb-text: #ededeb;
  --nb-text-secondary: #a6a6a1;
  --nb-text-tertiary: #7c7c77;
  --nb-text-placeholder: #5f5f5b;
  --nb-border: #303030;
  --nb-border-strong: #414141;
  --nb-accent: #7aa2ff;
  --nb-accent-soft: rgba(122, 162, 255, 0.14);
  --nb-selection: rgba(122, 162, 255, 0.24);
  --nb-code-bg: #202020;
  --nb-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), 0 10px 30px rgba(0, 0, 0, 0.4);
  --nb-shadow-lg: 0 2px 6px rgba(0, 0, 0, 0.4), 0 22px 50px rgba(0, 0, 0, 0.5);
  --nb-callout-info: #172235;
  --nb-callout-info-border: #25395a;
  --nb-callout-success: #15271b;
  --nb-callout-success-border: #24452f;
  --nb-callout-warning: #2a2315;
  --nb-callout-warning-border: #4b3d20;
  --nb-callout-danger: #2c1a18;
  --nb-callout-danger-border: #4c2a26;

  --nb-hl-red: #4a2222;
  --nb-hl-orange: #4a2e1a;
  --nb-hl-yellow: #4d4419;
  --nb-hl-green: #1d3a2a;
  --nb-hl-teal: #123c3a;
  --nb-hl-blue: #1e3a5f;
  --nb-hl-purple: #352a55;
  --nb-hl-grey: #333330;
  --nb-fg-red: #f87171;
  --nb-fg-orange: #fb923c;
  --nb-fg-yellow: #facc15;
  --nb-fg-green: #4ade80;
  --nb-fg-teal: #2dd4bf;
  --nb-fg-blue: #60a5fa;
  --nb-fg-purple: #c084fc;
  --nb-fg-grey: #9ca3af;
  color-scheme: dark;
}

@media (prefers-color-scheme: dark) {
  :host([data-theme="auto"]) {
    --nb-bg: #1b1b1b;
    --nb-surface: #232323;
    --nb-bg-subtle: #262626;
    --nb-hover: #2d2d2d;
    --nb-text: #ededeb;
    --nb-text-secondary: #a6a6a1;
    --nb-text-tertiary: #7c7c77;
    --nb-text-placeholder: #5f5f5b;
    --nb-border: #303030;
    --nb-border-strong: #414141;
    --nb-accent: #7aa2ff;
    --nb-accent-soft: rgba(122, 162, 255, 0.14);
    --nb-selection: rgba(122, 162, 255, 0.24);
    --nb-code-bg: #202020;
    --nb-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), 0 10px 30px rgba(0, 0, 0, 0.4);
    --nb-shadow-lg: 0 2px 6px rgba(0, 0, 0, 0.4), 0 22px 50px rgba(0, 0, 0, 0.5);
    --nb-callout-info: #172235;
    --nb-callout-info-border: #25395a;
    --nb-callout-success: #15271b;
    --nb-callout-success-border: #24452f;
    --nb-callout-warning: #2a2315;
    --nb-callout-warning-border: #4b3d20;
    --nb-callout-danger: #2c1a18;
    --nb-callout-danger-border: #4c2a26;

    --nb-hl-red: #4a2222;
    --nb-hl-orange: #4a2e1a;
    --nb-hl-yellow: #4d4419;
    --nb-hl-green: #1d3a2a;
    --nb-hl-teal: #123c3a;
    --nb-hl-blue: #1e3a5f;
    --nb-hl-purple: #352a55;
    --nb-hl-grey: #333330;
    --nb-fg-red: #f87171;
    --nb-fg-orange: #fb923c;
    --nb-fg-yellow: #facc15;
    --nb-fg-green: #4ade80;
    --nb-fg-teal: #2dd4bf;
    --nb-fg-blue: #60a5fa;
    --nb-fg-purple: #c084fc;
    --nb-fg-grey: #9ca3af;
    color-scheme: dark;
  }
}

*, *::before, *::after { box-sizing: border-box; }

button {
  font: inherit;
  color: inherit;
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
}
button:disabled { cursor: default; }

input, select, textarea { font: inherit; color: inherit; }

.nb-root {
  position: relative;
  min-height: inherit;
  background: var(--nb-bg);
  font-family: var(--nb-font-sans);
  font-size: 16px;
  line-height: 1.6;
  color: var(--nb-text);
}

.nb-root ::selection { background: var(--nb-selection); }

.nb-scroll { width: 100%; }

.nb-page {
  width: 100%;
  max-width: var(--nb-page-width, 848px);
  margin: 0 auto;
  padding: var(--nb-page-padding-y, 56px) var(--nb-page-padding-x, 64px) var(--nb-page-padding-bottom, 180px);
}

.nb-title-wrap { margin-bottom: 12px; }

.nb-title {
  font-size: 38px;
  font-weight: 700;
  line-height: 1.18;
  letter-spacing: -0.025em;
  color: var(--nb-text);
  outline: none;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  min-height: 1.2em;
  padding: 2px 0;
  caret-color: var(--nb-accent);
}

.nb-title:empty::before {
  content: attr(data-placeholder);
  color: var(--nb-text-placeholder);
  pointer-events: none;
}

.nb-body {
  display: flex;
  flex-direction: column;
  outline: none;
  caret-color: var(--nb-accent);
}

.nb-block { position: relative; }

.nb-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  border-radius: 6px;
}

.nb-gutter {
  position: absolute;
  left: -50px;
  top: 0;
  display: flex;
  align-items: center;
  gap: 1px;
  height: 28px;
  opacity: 0;
  transition: opacity 120ms ease;
  z-index: 2;
  user-select: none;
}

.nb-block:hover > .nb-row > .nb-gutter,
.nb-block:focus-within > .nb-row > .nb-gutter,
.nb-gutter.is-visible { opacity: 1; }

.nb-block.nb-block-selected > .nb-row {
  background: var(--nb-accent-soft);
  box-shadow: inset 0 0 0 1px var(--nb-accent);
}
.nb-block.nb-block-selected > .nb-row > .nb-gutter { opacity: 1; }

.nb-gutter-btn {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--nb-text-tertiary);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.nb-gutter-btn:hover { background: var(--nb-hover); color: var(--nb-text-secondary); }
.nb-gutter-btn:active { background: var(--nb-border); }
.nb-gutter-btn.nb-drag { cursor: grab; }
.nb-gutter-btn.nb-drag:active { cursor: grabbing; }
.nb-gutter-btn:focus-visible,
.nb-checkbox:focus-visible,
.nb-link-apply:focus-visible,
.nb-image-input:focus-visible {
  outline: 2px solid var(--nb-accent);
  outline-offset: 1px;
}

.nb-marker {
  flex: 0 0 26px;
  width: 26px;
  display: none;
  align-items: flex-start;
  justify-content: flex-start;
  padding-top: 3px;
  color: var(--nb-text-tertiary);
  user-select: none;
}

.nb-block[data-type="bulleted"] > .nb-row > .nb-marker,
.nb-block[data-type="numbered"] > .nb-row > .nb-marker,
.nb-block[data-type="todo"] > .nb-row > .nb-marker { display: flex; }

.nb-bullet {
  width: 6px;
  height: 6px;
  margin: 8px 0 0 3px;
  border-radius: 50%;
  background: currentColor;
}

.nb-bullet.nb-bullet-open {
  width: 5px;
  height: 5px;
  background: transparent;
  border: 1.5px solid currentColor;
}

.nb-number {
  min-width: 20px;
  padding-top: 0;
  font-size: 15px;
  line-height: 26px;
  font-variant-numeric: tabular-nums;
  text-align: left;
}

.nb-checkbox {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  margin-top: 3px;
  padding: 0;
  border: 1.5px solid var(--nb-border-strong);
  border-radius: 5px;
  background: transparent;
  color: transparent;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.nb-checkbox svg { width: 13px; height: 13px; stroke-width: 2.4; }
.nb-checkbox:hover { border-color: var(--nb-accent); }
.nb-checkbox[aria-checked="true"] {
  background: var(--nb-accent);
  border-color: var(--nb-accent);
  color: #fff;
}

.nb-content { flex: 1 1 auto; min-width: 0; }

.nb-text {
  outline: none;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  min-height: 1.6em;
  padding: 1px 0;
  caret-color: var(--nb-accent);
}

.nb-text:empty::before {
  content: attr(data-placeholder);
  color: var(--nb-text-placeholder);
  pointer-events: none;
}

.nb-m-bold { font-weight: 680; }
.nb-m-italic { font-style: italic; }
.nb-m-underline { text-decoration: underline; text-underline-offset: 2px; }
.nb-m-strike { text-decoration: line-through; }
.nb-m-strike.nb-m-underline { text-decoration: underline line-through; }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-highlight] {
  border-radius: 3px;
  padding: 0.02em 0.08em;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-highlight="red"] { background-color: var(--nb-hl-red); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-highlight="orange"] { background-color: var(--nb-hl-orange); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-highlight="yellow"] { background-color: var(--nb-hl-yellow); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-highlight="green"] { background-color: var(--nb-hl-green); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-highlight="teal"] { background-color: var(--nb-hl-teal); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-highlight="blue"] { background-color: var(--nb-hl-blue); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-highlight="purple"] { background-color: var(--nb-hl-purple); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-highlight="grey"] { background-color: var(--nb-hl-grey); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-text-color="red"] { color: var(--nb-fg-red); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-text-color="orange"] { color: var(--nb-fg-orange); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-text-color="yellow"] { color: var(--nb-fg-yellow); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-text-color="green"] { color: var(--nb-fg-green); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-text-color="teal"] { color: var(--nb-fg-teal); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-text-color="blue"] { color: var(--nb-fg-blue); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-text-color="purple"] { color: var(--nb-fg-purple); }
:is(.nb-text, .nb-db-rich-text, .nb-table-cell) [data-text-color="grey"] { color: var(--nb-fg-grey); }
.nb-m-code {
  font-family: var(--nb-font-mono);
  font-size: 0.87em;
  padding: 0.12em 0.32em;
  border: 1px solid var(--nb-border);
  border-radius: 4px;
  background: var(--nb-bg-subtle);
  color: #c2410c;
}
:host([data-theme="dark"]) .nb-m-code { color: #f0a878; }
@media (prefers-color-scheme: dark) {
  :host([data-theme="auto"]) .nb-m-code { color: #f0a878; }
}
.nb-m-link {
  color: var(--nb-accent);
  text-decoration: underline;
  text-decoration-color: color-mix(in oklab, var(--nb-accent) 40%, transparent);
  text-underline-offset: 2px;
  cursor: pointer;
}
.nb-m-mention {
  padding: 0 3px;
  border-radius: 4px;
  background: var(--nb-accent-soft);
  color: var(--nb-accent);
  font-weight: 500;
  user-select: none;
}
.nb-m-page {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--nb-hover);
  color: var(--nb-text);
  font-weight: 500;
  text-decoration: underline;
  text-decoration-color: var(--nb-border-strong);
  text-underline-offset: 2px;
  cursor: pointer;
  user-select: none;
  transition: background 120ms ease, color 120ms ease;
}
.nb-m-page::before {
  content: attr(data-page-icon);
  font-size: 0.9em;
  line-height: 1;
}
.nb-m-page:not([data-page-icon])::before {
  content: "📄";
  font-size: 0.85em;
  opacity: 0.7;
}
.nb-m-page:hover {
  background: var(--nb-accent-soft);
  color: var(--nb-accent);
  text-decoration-color: color-mix(in oklab, var(--nb-accent) 45%, transparent);
}
.nb-tail { min-height: max(8px, var(--nb-tail-min-height, 140px)); cursor: text; }

.nb-block[data-type="todo"][data-checked="true"] > .nb-row .nb-text {
  color: var(--nb-text-tertiary);
  text-decoration: line-through;
  text-decoration-color: var(--nb-border-strong);
}

.nb-block[data-type="heading"] > .nb-row > .nb-content > .nb-text {
  font-weight: 650;
  letter-spacing: -0.018em;
  line-height: 1.3;
}

.nb-block[data-type="heading"][data-level="1"] { margin-top: 22px; }
.nb-block[data-type="heading"][data-level="2"] { margin-top: 16px; }
.nb-block[data-type="heading"][data-level="3"] { margin-top: 10px; }
.nb-block[data-type="heading"][data-level="4"] { margin-top: 8px; }
.nb-block[data-type="heading"][data-level="5"] { margin-top: 6px; }
.nb-block[data-type="heading"][data-level="6"] { margin-top: 4px; }
.nb-body > .nb-block[data-type="heading"]:first-child { margin-top: 0; }

.nb-block[data-type="heading"][data-level="1"] > .nb-row > .nb-content > .nb-text { font-size: 30px; }
.nb-block[data-type="heading"][data-level="2"] > .nb-row > .nb-content > .nb-text { font-size: 23px; }
.nb-block[data-type="heading"][data-level="3"] > .nb-row > .nb-content > .nb-text { font-size: 19px; }
.nb-block[data-type="heading"][data-level="4"] > .nb-row > .nb-content > .nb-text { font-size: 17px; }
.nb-block[data-type="heading"][data-level="5"] > .nb-row > .nb-content > .nb-text { font-size: 15.5px; }
.nb-block[data-type="heading"][data-level="6"] > .nb-row > .nb-content > .nb-text {
  font-size: 14.5px;
  color: var(--nb-text-secondary);
  letter-spacing: 0.01em;
}

.nb-block[data-type="quote"] > .nb-row > .nb-content {
  padding-left: 14px;
  border-left: 3px solid var(--nb-border-strong);
  color: var(--nb-text-secondary);
}

.nb-block[data-type="quote"] > .nb-row > .nb-content > .nb-text { font-size: 16px; }

.nb-block[data-type="callout"] {
  margin: 6px 0;
  padding: 12px 16px 12px 9px;
  border: 1px solid var(--nb-callout-info-border);
  border-radius: 12px;
  background: var(--nb-callout-info);
}

.nb-block[data-type="callout"][data-tone="success"] { background: var(--nb-callout-success); border-color: var(--nb-callout-success-border); }
.nb-block[data-type="callout"][data-tone="warning"] { background: var(--nb-callout-warning); border-color: var(--nb-callout-warning-border); }
.nb-block[data-type="callout"][data-tone="danger"] { background: var(--nb-callout-danger); border-color: var(--nb-callout-danger-border); }
.nb-block[data-type="callout"] > .nb-row > .nb-marker { display: flex; color: var(--nb-text-secondary); padding-top: 7px; }
.nb-block[data-type="callout"] > .nb-row { padding-right: 4px; }
.nb-callout-tone {
  position: absolute;
  top: 8px;
  right: 10px;
  padding: 3px 5px;
  border: 1px solid var(--nb-border);
  border-radius: 5px;
  background: var(--nb-bg);
  color: var(--nb-text-tertiary);
  font-size: 11px;
  opacity: 0;
  transition: opacity 120ms ease;
}
.nb-block[data-type="callout"]:hover .nb-callout-tone,
.nb-callout-tone:focus { opacity: 1; }

.nb-block[data-type="code"] {
  margin: 8px 0;
  border: 1px solid var(--nb-border);
  border-radius: 10px;
  background: var(--nb-code-bg);
}

.nb-block[data-type="code"] > .nb-row { padding: 13px 16px; }
.nb-block[data-type="code"] .nb-text {
  font-family: var(--nb-font-mono);
  font-size: 13.5px;
  line-height: 1.62;
  min-height: 1.62em;
  white-space: pre-wrap;
}

.nb-code-lang {
  position: absolute;
  top: 8px;
  right: 10px;
  font-family: var(--nb-font-sans);
  font-size: 11px;
  line-height: 1;
  letter-spacing: 0.02em;
  color: var(--nb-text-tertiary);
  background: var(--nb-bg);
  border: 1px solid var(--nb-border);
  border-radius: 5px;
  padding: 4px 6px;
  user-select: none;
  opacity: 0;
  transition: opacity 120ms ease;
}

.nb-block[data-type="code"]:hover .nb-code-lang,
.nb-code-lang:focus { opacity: 1; }
.nb-code-lang { cursor: pointer; font: inherit; font-size: 11px; }
@media (hover: none) {
  .nb-code-lang,
  .nb-callout-tone { opacity: 1; }
}

.nb-table-scroll {
  overflow: auto;
}
.nb-table-canvas {
  position: relative;
  width: max-content;
  padding: 0 18px 18px 0;
}
.nb-table-grid {
  width: max-content;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 14px;
}
.nb-table-grid tr:empty { height: 28px; }
.nb-table-grid td {
  position: relative;
  border: 1px solid var(--nb-border);
  padding: 0;
  vertical-align: top;
  overflow-wrap: anywhere;
}
.nb-table-grid td[data-background="true"] {
  background-color: light-dark(
    var(--nb-cell-bg),
    color-mix(in srgb, var(--nb-cell-bg) 28%, var(--nb-surface))
  );
}
.nb-table-selection {
  position: absolute;
  z-index: 2;
  display: none;
  border: 2px solid var(--nb-accent);
  border-radius: 2px;
  background: var(--nb-accent-soft);
  pointer-events: none;
}
.nb-table-selection[data-visible="true"] { display: block; }
.nb-table.is-selecting .nb-table-cell { user-select: none; }
.nb-table-cell-wrap.is-row-selected {
  box-shadow: inset 0 2px 0 var(--nb-accent), inset 0 -2px 0 var(--nb-accent);
}
.nb-table-cell-wrap.is-row-selected:first-child {
  box-shadow: inset 2px 0 0 var(--nb-accent), inset 0 2px 0 var(--nb-accent), inset 0 -2px 0 var(--nb-accent);
}
.nb-table-cell-wrap.is-row-selected:last-child {
  box-shadow: inset -2px 0 0 var(--nb-accent), inset 0 2px 0 var(--nb-accent), inset 0 -2px 0 var(--nb-accent);
}
.nb-table-cell-wrap.is-column-selected {
  box-shadow: inset 2px 0 0 var(--nb-accent), inset -2px 0 0 var(--nb-accent);
}
.nb-table-grid tr:first-child td.is-column-selected {
  box-shadow: inset 2px 0 0 var(--nb-accent), inset -2px 0 0 var(--nb-accent), inset 0 2px 0 var(--nb-accent);
}
.nb-table-grid tr:last-child td.is-column-selected {
  box-shadow: inset 2px 0 0 var(--nb-accent), inset -2px 0 0 var(--nb-accent), inset 0 -2px 0 var(--nb-accent);
}
.nb-table-cell {
  min-height: 22px;
  padding: 8px 12px;
  outline: none;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.45;
}
.nb-table-cell:empty::before {
  content: '';
  display: inline-block;
  min-height: 1em;
}
.nb-table-cell:focus { box-shadow: inset 0 0 0 2px var(--nb-accent); }
.nb-table-resizer {
  position: absolute;
  top: 0;
  right: -3px;
  z-index: 3;
  width: 6px;
  height: 100%;
  cursor: col-resize;
}
.nb-table-row-handle,
.nb-table-column-handle {
  padding: 0;
  border: 0;
  position: absolute;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: var(--nb-surface);
  box-shadow: var(--nb-shadow);
  cursor: grab;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease, background 120ms ease;
}
.nb-table.is-reordering {
  user-select: none;
  cursor: grabbing;
}
.nb-table.is-reordering .nb-table-row-handle,
.nb-table.is-reordering .nb-table-column-handle { cursor: grabbing; }
.nb-table-grid tr.is-drag-source td,
.nb-table-grid td.is-drag-source { opacity: 0.45; }
.nb-table-drop-line {
  position: absolute;
  z-index: 5;
  display: none;
  background: var(--nb-accent);
  pointer-events: none;
}
.nb-table-drop-line[data-visible="true"] { display: block; }
.nb-table-drop-line[data-axis="row"] {
  height: 2px;
  transform: translateY(-1px);
}
.nb-table-drop-line[data-axis="column"] {
  width: 2px;
  transform: translateX(-1px);
}
.nb-table-row-handle:focus-visible,
.nb-table-column-handle:focus-visible,
.nb-table-row-handle[data-visible="true"],
.nb-table-column-handle[data-visible="true"],
.nb-table-row-handle:hover,
.nb-table-column-handle:hover {
  opacity: 1;
  pointer-events: auto;
}
.nb-table-row-handle:hover,
.nb-table-column-handle:hover { background: var(--nb-bg-subtle); }
.nb-table-row-handle[data-active="true"],
.nb-table-column-handle[data-active="true"] { background: var(--nb-accent); }
.nb-table-row-handle[data-active="true"] .nb-table-dots i,
.nb-table-column-handle[data-active="true"] .nb-table-dots i { background: #fff; }
.nb-table-row-handle {
  left: 0;
  top: 50%;
  width: 16px;
  height: 28px;
  transform: translate(-50%, -50%);
}
.nb-table-column-handle {
  left: 50%;
  top: 0;
  width: 28px;
  height: 16px;
  transform: translate(-50%, -50%);
}
.nb-table-dots {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
}
.nb-table-dots-vertical { flex-direction: column; }
.nb-table-dots i {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--nb-text-secondary);
}
.nb-table-add-column,
.nb-table-add-row,
.nb-table-add-corner {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: var(--nb-text-tertiary);
  opacity: 0;
  pointer-events: none;
  cursor: pointer;
  transition: opacity 120ms ease, background 120ms ease, color 120ms ease;
}
.nb-table-add-column[data-visible="true"],
.nb-table-add-row[data-visible="true"],
.nb-table-add-corner[data-visible="true"] {
  opacity: 1;
  pointer-events: auto;
}
.nb-table-add-column:hover,
.nb-table-add-row:hover,
.nb-table-add-corner:hover {
  background: var(--nb-hover);
  color: var(--nb-text);
}
.nb-table-add-column {
  right: 2px;
  top: 0;
  width: 16px;
  height: calc(100% - 18px);
}
.nb-table-add-row {
  left: 0;
  bottom: 2px;
  width: calc(100% - 18px);
  height: 16px;
}
.nb-table-add-corner {
  right: 2px;
  bottom: 2px;
  width: 16px;
  height: 16px;
}
.nb-table-add-tip {
  position: fixed;
  z-index: 1100;
  padding: 4px 7px;
  border-radius: 5px;
  background: var(--nb-text);
  color: var(--nb-bg);
  font-size: 11px;
  line-height: 1.2;
  pointer-events: none;
  white-space: nowrap;
}
.nb-table-menu {
  position: fixed;
  z-index: 1000;
  min-width: 320px;
  padding: 5px;
  border: 1px solid var(--nb-border);
  border-radius: 10px;
  background: var(--nb-surface);
  box-shadow: var(--nb-shadow-lg);
}
.nb-table-menu-content { display: flex; flex-direction: column; gap: 4px; }
.nb-table-menu-colors {
  padding: 5px 7px 7px;
  border-bottom: 1px solid var(--nb-border);
}
.nb-table-menu-label {
  display: block;
  margin-bottom: 6px;
  color: var(--nb-text-secondary);
  font-size: 12.5px;
  font-weight: 500;
}
.nb-table-color-list { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.nb-table-color {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--nb-border);
  border-radius: 50%;
  cursor: pointer;
}
.nb-table-color[data-active="true"] { box-shadow: 0 0 0 2px var(--nb-accent); }
.nb-table-color-default {
  background: linear-gradient(135deg, var(--nb-bg) 46%, transparent 46%, transparent 54%, var(--nb-bg) 54%);
  position: relative;
}
.nb-table-color-default::after {
  content: '';
  position: absolute;
  inset: 4px;
  border-top: 1px solid var(--nb-text-tertiary);
  transform: rotate(-45deg);
}
.nb-table-menu-actions { display: flex; flex-direction: column; }
.nb-table-menu-actions button {
  display: flex;
  align-items: center;
  gap: 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--nb-text);
  font: inherit;
  font-size: 13px;
  text-align: left;
  padding: 7px 9px;
  cursor: pointer;
}
.nb-table-menu-actions button svg {
  width: 16px;
  height: 16px;
  flex: 0 0 16px;
  color: var(--nb-text-secondary);
}
.nb-table-menu-actions button:disabled { color: var(--nb-text-tertiary); cursor: default; }
.nb-table-menu-actions button.danger { color: #b91c1c; }
.nb-block[data-type="table"],
.nb-block[data-type="page"] { margin: 6px 0; }

.nb-page-link {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 8px 12px;
  border: 1px solid var(--nb-border);
  border-radius: 10px;
  background: var(--nb-bg-subtle);
  color: var(--nb-text);
  cursor: pointer;
  user-select: none;
  transition: background 120ms ease, border-color 120ms ease;
}
.nb-page-link:hover {
  background: var(--nb-hover);
  border-color: var(--nb-border-strong);
}
.nb-page-link:focus-visible {
  outline: 2px solid var(--nb-accent);
  outline-offset: 2px;
}
.nb-page-icon {
  display: grid;
  place-items: center;
  flex: 0 0 20px;
  width: 20px;
  height: 20px;
  color: var(--nb-text-secondary);
  font-size: 16px;
  line-height: 1;
}
.nb-page-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 550;
}
.nb-page-arrow {
  flex: 0 0 auto;
  color: var(--nb-text-tertiary);
  opacity: 0;
  transition: opacity 120ms ease;
}
.nb-page-link:hover .nb-page-arrow,
.nb-page-link:focus-visible .nb-page-arrow { opacity: 1; }
.nb-page-link[data-missing="true"] .nb-page-label {
  color: var(--nb-text-tertiary);
  font-style: italic;
  font-weight: 400;
}

.nb-block[data-type="divider"] { padding: 9px 0; }
.nb-divider { height: 1px; background: var(--nb-border); }
.nb-block:is([data-type="code"], [data-type="divider"], [data-type="image"], [data-type="database"]) > .nb-row > .nb-marker { display: none; }

.nb-image { display: block; max-width: 100%; height: auto; border-radius: 10px; border: 1px solid var(--nb-border); }
.nb-image-placeholder {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 18px;
  border: 1px dashed var(--nb-border-strong);
  border-radius: 10px;
  background: var(--nb-bg-subtle);
}
.nb-image-placeholder-row { display: flex; gap: 8px; }
.nb-image-input {
  flex: 1;
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--nb-border);
  border-radius: 7px;
  background: var(--nb-surface);
  color: var(--nb-text);
  font: inherit;
  font-size: 14px;
  outline: none;
}
.nb-image-input:focus { border-color: var(--nb-accent); box-shadow: 0 0 0 3px var(--nb-accent-soft); }
.nb-image-hint { font-size: 12px; color: var(--nb-text-tertiary); }
.nb-caption {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
  color: var(--nb-text-tertiary);
  outline: none;
  min-height: 1.5em;
}
.nb-caption:empty::before { content: attr(data-placeholder); color: var(--nb-text-placeholder); }

.nb-children { display: flex; flex-direction: column; margin-left: 26px; position: relative; }
.nb-children::before {
  content: "";
  position: absolute;
  left: -13px;
  top: 2px;
  bottom: 2px;
  width: 1px;
  background: var(--nb-border);
  opacity: 0;
  transition: opacity 150ms ease;
}
.nb-block:hover > .nb-children::before { opacity: 1; }

.nb-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  pointer-events: none;
}

.nb-overlay > * { pointer-events: auto; }

.nb-menu {
  position: fixed;
  width: 322px;
  max-height: min(700px, 78vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  background: var(--nb-surface);
  border: 1px solid var(--nb-border);
  border-radius: 12px;
  box-shadow: var(--nb-shadow-lg);
  font-family: var(--nb-font-sans);
  color: var(--nb-text);
  animation: nb-pop 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.nb-menu-group {
  padding: 9px 10px 4px;
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--nb-text-tertiary);
}
.nb-menu-group:first-child { padding-top: 4px; }

.nb-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 42px;
  padding: 5px 8px;
  border-radius: 8px;
  cursor: pointer;
  user-select: none;
}

.nb-menu-icon {
  flex: 0 0 30px;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border: 1px solid var(--nb-border);
  border-radius: 7px;
  background: var(--nb-bg);
  color: var(--nb-text-secondary);
}
.nb-menu-icon svg { width: 17px; height: 17px; }

.nb-menu-copy { min-width: 0; display: flex; flex-direction: column; }
.nb-menu-label { font-size: 13.5px; line-height: 1.3; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nb-menu-desc { font-size: 11.5px; line-height: 1.35; color: var(--nb-text-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.nb-menu-key {
  margin-left: auto;
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--nb-text-tertiary);
  border: 1px solid var(--nb-border);
  border-radius: 4px;
  padding: 1px 4px;
  background: var(--nb-bg-subtle);
}

.nb-menu-empty { padding: 22px 12px; text-align: center; font-size: 13px; color: var(--nb-text-tertiary); }

/* ---------- toolbar ---------- */

.nb-toolbar {
  position: fixed;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 4px 6px;
  background: var(--nb-surface);
  border: 1px solid var(--nb-border);
  border-radius: 8px;
  box-shadow: 0 1px 2px rgba(15, 15, 15, 0.06), 0 10px 28px rgba(15, 15, 15, 0.12);
  animation: nb-pop 110ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
:host([data-theme="dark"]) .nb-toolbar {
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), 0 10px 30px rgba(0, 0, 0, 0.45);
}
@media (prefers-color-scheme: dark) {
  :host([data-theme="auto"]) .nb-toolbar {
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), 0 10px 30px rgba(0, 0, 0, 0.45);
  }
}

.nb-tool {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--nb-text-secondary);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.nb-tool > svg,
.nb-tool > .nb-chev { flex: 0 0 auto; pointer-events: none; }
.nb-tool:hover,
.nb-tool[aria-expanded="true"] { background: var(--nb-hover); color: var(--nb-text); }
.nb-tool[data-active="true"] { background: var(--nb-accent-soft); color: var(--nb-accent); }
.nb-tool-dropdown {
  width: auto;
  min-width: 34px;
  padding: 0 3px;
  gap: 1px;
}
.nb-tool-group-start { margin-left: 6px; }
.nb-chev {
  display: grid;
  place-items: center;
  width: 9px;
  height: 9px;
  color: var(--nb-text-tertiary);
}
.nb-chev svg { width: 9px; height: 9px; stroke-width: 1.8; }

.nb-popover {
  position: fixed;
  background: var(--nb-surface);
  border: 1px solid var(--nb-border);
  border-radius: 12px;
  box-shadow: var(--nb-shadow-lg);
  animation: nb-pop 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.nb-color-popover {
  width: 224px;
  max-height: min(70vh, 520px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
}
.nb-align-popover {
  width: 168px;
  padding: 6px;
}
.nb-turninto-popover {
  width: 220px;
  max-height: min(70vh, 480px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.nb-popover-heading {
  padding: 8px 8px 4px;
  font-size: 13px;
  font-weight: 500;
  color: var(--nb-text);
}
.nb-popover-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border-radius: 7px;
  color: var(--nb-text);
  font-size: 13px;
  text-align: left;
}
.nb-popover-row[data-selected="true"] { color: var(--nb-accent); }
.nb-popover-row > * { pointer-events: none; }
.nb-color-popover .nb-popover-row { border-radius: 6px; }
.nb-align-popover .nb-popover-row {
  gap: 8px;
  border-radius: 7px;
  font-size: 12.5px;
}
.nb-color-a {
  display: grid;
  place-items: center;
  flex: 0 0 20px;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  color: var(--nb-text);
}
.nb-color-a[data-kind="background"] { border: 1px solid var(--nb-border); }
.nb-color-label { flex: 1; white-space: nowrap; }
.nb-align-icon {
  display: grid;
  place-items: center;
  flex: 0 0 20px;
  width: 20px;
  height: 20px;
}
.nb-align-label { flex: 1; white-space: nowrap; }
.nb-popover-check {
  display: grid;
  place-items: center;
  flex: 0 0 14px;
  width: 14px;
  height: 14px;
  opacity: 0;
}
.nb-popover-row[data-selected="true"] .nb-popover-check { opacity: 1; }

.nb-link-popover {
  position: fixed;
  display: flex;
  gap: 6px;
  padding: 6px;
  background: var(--nb-surface);
  border: 1px solid var(--nb-border);
  border-radius: 10px;
  box-shadow: var(--nb-shadow-lg);
  animation: nb-pop 110ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.nb-link-input {
  width: 250px;
  height: 32px;
  padding: 0 9px;
  border: 1px solid var(--nb-border);
  border-radius: 6px;
  background: var(--nb-bg);
  color: var(--nb-text);
  font: inherit;
  font-size: 13px;
  outline: none;
}
.nb-link-input:focus { border-color: var(--nb-accent); box-shadow: 0 0 0 3px var(--nb-accent-soft); }
.nb-link-apply {
  height: 32px;
  padding: 0 11px;
  border: 0;
  border-radius: 6px;
  background: var(--nb-accent);
  color: #fff;
  font: inherit;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
}
.nb-link-apply:hover { filter: brightness(1.06); }

/* ---------- drag ---------- */

.nb-drop-line {
  position: fixed;
  height: 2px;
  border-radius: 2px;
  background: var(--nb-accent);
  pointer-events: none;
  z-index: 2147483001;
  box-shadow: 0 0 0 2px var(--nb-accent-soft);
}
.nb-drop-line::before {
  content: "";
  position: absolute;
  left: -3px;
  top: -3px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--nb-accent);
}
.nb-drop-child {
  border-radius: 8px;
  outline: 2px solid var(--nb-accent);
  outline-offset: -2px;
}
.nb-dragging { opacity: 0.45; }

@keyframes nb-pop {
  from { opacity: 0; transform: translateY(-4px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

@media (max-width: 380px) {
  .nb-toolbar { gap: 1px; padding: 3px 4px; }
  .nb-tool { width: 26px; height: 28px; }
  .nb-tool-dropdown { min-width: 31px; padding: 0 2px; }
  .nb-tool-group-start { margin-left: 3px; }
  .nb-color-popover { width: 216px; }
}

@media (max-width: 720px) {
  .nb-page { padding: 36px 24px var(--nb-page-padding-bottom, 140px); }
  .nb-title { font-size: 31px; }
  .nb-gutter { left: -34px; }
  .nb-gutter-btn { width: 22px; height: 22px; }
  .nb-block[data-type="heading"][data-level="1"] > .nb-row > .nb-content > .nb-text { font-size: 26px; }
}

@media (hover: none) {
  .nb-gutter { opacity: 1; left: -32px; }
  .nb-gutter-btn { width: 22px; height: 22px; }
  .nb-page { padding-left: 44px; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.001ms !important; transition-duration: 0.001ms !important; }
}

:host([readonly]) .nb-gutter { display: none; }

@media print {
  :host { --nb-bg: #fff; }
  .nb-gutter, .nb-overlay, .nb-db-tools, .nb-db-filter-bar { display: none !important; }
  .nb-page { max-width: none; padding: 0; }
}

/* ---------- database: AFFiNE-like data views ---------- */
.nb-body > .nb-block[data-type="database"] {
  width: calc(100% + var(--nb-db-bleed, 8px) * 2);
  margin-left: calc(-1 * var(--nb-db-bleed, 8px));
  margin-right: calc(-1 * var(--nb-db-bleed, 8px));
}
.nb-block[data-type="database"] > .nb-row > .nb-content { min-width: 0; }

.nb-db {
  margin: 8px 0;
  padding-inline: var(--nb-db-bleed, 8px);
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--nb-text);
  font-size: 14px;
}
.nb-db-head {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  padding: 0 0 6px;
  border-bottom: 0;
  container-type: inline-size;
}
.nb-db-head-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding-inline: 6px;
}
.nb-db-title {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 420px;
  font-size: 15px;
  font-weight: 600;
}
.nb-db-title svg { width: 18px; height: 18px; color: var(--nb-text-tertiary); }
.nb-db-title-input {
  flex: 1 1 auto;
  width: 260px;
  max-width: 100%;
  min-width: 0;
  padding: 2px 4px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--nb-text);
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  outline: none;
}
.nb-db-title-input:hover { border-color: var(--nb-border); }
.nb-db-title-input:focus { border-color: var(--nb-accent); box-shadow: 0 0 0 2px var(--nb-accent-soft); }
.nb-db-title-input::placeholder { color: var(--nb-text-placeholder); font-weight: 500; }
.nb-db-title-input:disabled { color: var(--nb-text-secondary); cursor: default; }
.nb-db-count {
  flex: 0 0 auto;
  margin-left: auto;
  color: var(--nb-text-tertiary);
  font-size: 11px;
  font-weight: 450;
  white-space: nowrap;
}
.nb-db-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.nb-db-viewbar {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 4px;
  min-width: 0;
  height: 28px;
  overflow-x: auto;
  scrollbar-width: none;
}
.nb-db-viewbar::-webkit-scrollbar { display: none; }
.nb-db-viewtab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  height: 28px;
  max-width: 180px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--nb-text-secondary);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
}
.nb-db-viewtab span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nb-db-viewtab:hover { background: var(--nb-hover); color: var(--nb-text); }
.nb-db-viewtab[data-active="true"] {
  background: var(--nb-hover);
  border-color: transparent;
  color: var(--nb-text);
  font-weight: 600;
}
.nb-db-viewtab-icon { display: inline-flex; color: var(--nb-text-tertiary); }
.nb-db-viewmore,
.nb-db-viewadd { padding: 0 8px; color: var(--nb-text-tertiary); font-size: 16px; }
.nb-db-tools {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  opacity: 0;
  transition: opacity 150ms cubic-bezier(0.42, 0, 1, 1);
}
.nb-db:hover .nb-db-tools,
.nb-db:has(.nb-db-popover) .nb-db-tools,
.nb-db-tools:focus-within { opacity: 1; }
.nb-db-btn {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--nb-text-secondary);
  font-size: 12.5px;
  white-space: nowrap;
}
.nb-db-btn:hover { background: var(--nb-hover); color: var(--nb-text); }
.nb-db-btn svg { width: 18px; height: 18px; color: var(--nb-text-tertiary); }
.nb-db-btn:hover svg { color: var(--nb-text); }
.nb-db-btn[data-active="true"] {
  border-color: transparent;
  color: var(--nb-accent);
}
.nb-db-btn[data-active="true"] svg { color: var(--nb-accent); }
.nb-db-btn-label {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.nb-db-new-record-toolbar {
  width: auto;
  margin-left: 4px;
  padding: 0 10px;
  border: 1px solid var(--nb-border);
  background: var(--nb-surface);
  color: var(--nb-text);
  font-weight: 500;
}
.nb-db-search-wrap {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  overflow: hidden;
  transition: width 200ms ease, background-color 150ms ease;
}
.nb-db-search-wrap[data-open="true"] {
  width: 168px;
  background: var(--nb-hover);
}
.nb-db-search-toggle {
  position: absolute;
  left: 0;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--nb-text-tertiary);
  cursor: pointer;
}
.nb-db-search-toggle:hover { color: var(--nb-text); }
.nb-db-search {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 28px;
  padding: 0 26px 0 30px;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  color: var(--nb-text);
  font: inherit;
  font-size: 12.5px;
  outline: none;
  opacity: 0;
  pointer-events: none;
}
.nb-db-search-wrap[data-open="true"] .nb-db-search {
  opacity: 1;
  pointer-events: auto;
}
.nb-db-search::placeholder { color: var(--nb-text-placeholder); }
.nb-db-search::-webkit-search-cancel-button { display: none; }
.nb-db-search-clear {
  position: absolute;
  right: 0;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 26px;
  height: 28px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--nb-text-tertiary);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
}
.nb-db-search-wrap[data-open="true"] .nb-db-search-clear {
  opacity: 1;
  pointer-events: auto;
}
.nb-db-search-clear:hover { color: var(--nb-text); }
.nb-db-scroll {
  overflow: auto;
  border-radius: 0;
}
.nb-db-table-area { min-width: 0; }
.nb-db-table {
  width: max-content;
  min-width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
}
.nb-db-table th,
.nb-db-table td {
  height: 34px;
  padding: 0;
  border-right: 1px solid var(--nb-border);
  border-bottom: 1px solid var(--nb-border);
  background: transparent;
  text-align: left;
  vertical-align: middle;
}
.nb-db-table tr > *:last-child { border-right: 0; }
.nb-db-table tbody tr:last-child > * { border-bottom: 0; }
.nb-db-table thead th {
  height: 32px;
  border-top: 1px solid var(--nb-border);
  background: transparent;
}
.nb-db-table tbody tr:hover > .nb-db-cell { background: transparent; }
.nb-db-table tbody tr.is-row-selected > .nb-db-cell { background: var(--nb-accent-soft); }
.nb-db-table tbody tr.is-row-selected > .nb-db-handle { background: var(--nb-accent-soft); }
.nb-db-table .nb-db-handle {
  width: 24px;
  position: relative;
  padding: 0;
  border-right: 0;
  background: transparent;
}
.nb-db-table .nb-db-spacer {
  padding: 0;
  border-right: 0;
  background: transparent;
}
.nb-db-table tfoot .nb-db-spacer { border-bottom: 0; }
.nb-db-corner { background: transparent; }
.nb-db-row-grip,
.nb-db-row-check {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--nb-text-tertiary);
  opacity: 0;
  pointer-events: auto;
}
.nb-db-row-grip { left: 0; width: 9px; height: 22px; cursor: grab; }
.nb-db-row-grip svg { width: 9px; height: 18px; transform: rotate(90deg); }
.nb-db-row-check { left: 8px; width: 15px; height: 15px; border-radius: 3px; }
.nb-db-table tbody tr:hover .nb-db-row-grip,
.nb-db-table tbody tr:hover .nb-db-row-check,
.nb-db-table tbody tr.is-row-selected .nb-db-row-check,
.nb-db-row-grip:focus-visible,
.nb-db-row-check:focus-visible {
  opacity: 1;
  pointer-events: auto;
}
.nb-db-row-check[aria-checked="true"] { color: var(--nb-accent); }
.nb-db-col-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 32px;
  padding: 0 6px;
  color: var(--nb-text-secondary);
  font-size: 12px;
  text-align: left;
}
.nb-db[data-readonly="true"] .nb-db-col-head { cursor: default; }
.nb-db-typeicon { display: grid; place-items: center; color: var(--nb-text-tertiary); }
.nb-db-colname {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 14px;
  font-weight: 500;
}
.nb-db-sort { font-size: 10px; color: var(--nb-accent); font-variant-numeric: tabular-nums; }
.nb-db-colhead-chevron { color: var(--nb-text-tertiary); opacity: 0; }
.nb-db-col-head:hover .nb-db-colhead-chevron { opacity: 1; }
.nb-db-th { position: relative; background: transparent; }
.nb-db-resizer {
  position: absolute;
  top: 0;
  right: -3px;
  z-index: 2;
  width: 7px;
  height: 100%;
  cursor: col-resize;
}
.nb-db-resizer:hover { background: color-mix(in oklab, var(--nb-accent) 45%, transparent); }
.nb-db-table th.nb-db-add-column-head {
  position: sticky;
  right: 0;
  z-index: 1;
  width: 40px;
  padding: 0;
  border-right: 0;
  background: var(--nb-bg);
  box-shadow: -1px 0 0 var(--nb-border);
}
.nb-db-add-column {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  min-height: 32px;
  color: var(--nb-text-tertiary);
  cursor: pointer;
}
.nb-db-table td.nb-db-cell { padding: 0 6px; position: relative; }
.nb-db-cell.is-active { box-shadow: inset 0 0 0 1px var(--nb-accent); }
.nb-db-cell.is-selected {
  background: color-mix(in oklab, var(--nb-accent) 12%, transparent);
}
.nb-db-fill-handle {
  position: fixed;
  z-index: 1200;
  display: none;
  width: 9px;
  height: 9px;
  border: 2px solid var(--nb-accent);
  border-radius: 50%;
  background: var(--nb-surface);
  transform: translate(-50%, -50%);
  cursor: crosshair;
}
.nb-db-fill-handle[data-visible="true"] { display: block; }
.nb-db-row-ops {
  position: absolute;
  right: 4px;
  top: 50%;
  z-index: 2;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 100ms ease;
}
.nb-db-table tbody tr:hover .nb-db-row-ops,
.nb-db-cell.has-row-ops:focus-within .nb-db-row-ops,
.nb-db-row-ops:focus-within {
  opacity: 1;
  pointer-events: auto;
}
.nb-db-row-expand,
.nb-db-row-ops .nb-db-rowmenu {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  margin: 0;
  border-radius: 4px;
  background: var(--nb-surface);
  box-shadow: var(--nb-shadow);
  color: var(--nb-text-tertiary);
  opacity: 1;
}
.nb-db-text {
  min-height: 22px;
  padding: 5.5px 0;
  line-height: 22px;
  outline: none;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  caret-color: var(--nb-accent);
}
.nb-db-text:empty::before { content: attr(data-placeholder); color: var(--nb-text-placeholder); pointer-events: none; }
.nb-db-input {
  width: 100%;
  height: 33px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  outline: none;
}
.nb-db-input[type="number"] { font-variant-numeric: tabular-nums; }
.nb-db-input::placeholder { color: var(--nb-text-placeholder); font-variant-numeric: tabular-nums; }
.nb-db-input:focus-visible { outline: 1px solid var(--nb-accent); outline-offset: -1px; border-radius: 3px; }
.nb-db-check {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 1.5px solid var(--nb-border-strong);
  border-radius: 4px;
  color: transparent;
  background: transparent;
}
.nb-db-check svg { width: 12px; height: 12px; stroke-width: 2.4; }
.nb-db-check[aria-checked="true"] { background: var(--nb-accent); border-color: var(--nb-accent); color: #fff; }
.nb-db-select {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--nb-border);
  border-radius: 5px;
  background: var(--nb-bg-subtle);
  color: var(--nb-text-secondary);
  font-size: 11.5px;
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.nb-db-select:hover { border-color: var(--nb-border-strong); color: var(--nb-text); }
.nb-db-select .nb-db-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--nb-accent); flex: 0 0 6px; }
.nb-db-select.is-empty { color: var(--nb-text-placeholder); background: transparent; border-style: dashed; }
.nb-db-multi {
  height: auto;
  min-height: 22px;
  flex-wrap: wrap;
  white-space: normal;
}
.nb-db-chip {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in oklab, var(--nb-accent) 12%, var(--nb-bg-subtle));
  color: var(--nb-accent);
  font-size: 10.5px;
  line-height: 1;
}
.nb-db-empty {
  height: 72px;
  text-align: center;
  color: var(--nb-text-tertiary);
  font-size: 12.5px;
}
.nb-db-table td.nb-db-foot {
  padding: 4px 6px;
  border-right: 0;
  border-bottom: 0;
  background: transparent;
}
.nb-db-foot-handle { background: transparent; }
.nb-db-stat {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  width: 100%;
  max-width: 100%;
  min-height: 26px;
  padding: 2px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--nb-text-tertiary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: opacity 150ms ease;
}
.nb-db-stat[data-calculated="true"] { color: var(--nb-text-secondary); font-weight: 550; }
.nb-db-foot .nb-db-stat[data-calculated="false"] { opacity: 0; }
.nb-db-table tfoot tr:hover .nb-db-stat,
.nb-db-foot .nb-db-stat:focus-visible,
.nb-db-foot .nb-db-stat[data-calculated="true"] { opacity: 1; }
.nb-db-column-list,
.nb-db-stat-list { display: flex; flex-direction: column; gap: 2px; max-height: 320px; overflow-y: auto; }
.nb-db-stat-option {
  padding: 6px 7px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--nb-text);
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.nb-db-stat-option[data-active="true"] { color: var(--nb-accent); font-weight: 550; }
.nb-db-new-record-row td {
  height: 28px;
  border-bottom: 1px solid var(--nb-border);
  padding: 0;
}
.nb-db-new-record {
  display: flex;
  align-items: center;
  width: 100%;
  height: 27px;
  padding: 0 8px 0 32px;
  color: var(--nb-text-tertiary);
  font-size: 13px;
  cursor: pointer;
}
.nb-db-new-record-label {
  position: sticky;
  left: 32px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.nb-db-group { border-bottom: 0; margin-bottom: 10px; }
.nb-db-group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: max-content;
  min-width: 220px;
  height: 30px;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: var(--nb-text);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: default;
}
.nb-db-group-head:hover { background: transparent; color: var(--nb-text); }
.nb-db-group-chevron { width: 12px; color: var(--nb-text-tertiary); }
.nb-db-group-label { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nb-db-group-toggle {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  color: var(--nb-text-secondary);
}
.nb-db-group-add {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  margin-left: 2px;
  border-radius: 4px;
  color: var(--nb-text-tertiary);
  opacity: 0;
}
.nb-db-group-head:hover .nb-db-group-add,
.nb-db-group-add:focus-visible { opacity: 1; }
.nb-db-group-count { color: var(--nb-text-tertiary); font-weight: 400; }

.nb-db-board {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-height: 150px;
  padding: 4px;
  overflow-x: auto;
}
.nb-db-board-column {
  flex: 0 0 260px;
  min-width: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
}
.nb-db-board-column.is-drop-target {
  background: color-mix(in oklab, var(--nb-accent) 8%, transparent);
}
.nb-db-board-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 32px;
  padding: 6px 4px;
  overflow: hidden;
  color: var(--nb-text);
  font-size: 14px;
  font-weight: 500;
}
.nb-db-board-group-title {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.nb-db-board-group-icon { display: inline-flex; flex: 0 0 auto; color: var(--nb-text-tertiary); }
.nb-db-board-group-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nb-db-board-count {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--nb-bg-subtle);
  color: var(--nb-text-tertiary);
  font-size: 12px;
  font-weight: 400;
}
.nb-db-board-group-ops {
  display: flex;
  flex: 0 0 auto;
  gap: 2px;
  opacity: 0;
  transition: opacity 150ms ease;
}
.nb-db-board-column:hover .nb-db-board-group-ops,
.nb-db-board-group-ops:focus-within { opacity: 1; }
.nb-db-board-group-op {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 4px;
  color: var(--nb-text-tertiary);
}
.nb-db-board-cards {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 0 4px;
}
.nb-db-card[draggable="true"] { cursor: grab; }
.nb-db-card[draggable="true"]:active { cursor: grabbing; }
.nb-db-card {
  position: relative;
  padding: 8px;
  border: 1px solid var(--nb-border);
  border-radius: 8px;
  background: var(--nb-surface);
  box-shadow: 0 2px 3px rgba(0, 0, 0, 0.05);
  transition: background-color 100ms ease;
}
.nb-db-card.is-dragging { opacity: 0.45; }
.nb-db-card.is-drop-before::before,
.nb-db-card.is-drop-after::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  border-radius: 2px;
  background: var(--nb-accent);
}
.nb-db-card.is-drop-before::before { top: -7px; }
.nb-db-card.is-drop-after::after { bottom: -7px; }
.nb-db-card-title {
  outline: none;
  color: var(--nb-text);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.nb-db-card-title[contenteditable="true"]:focus { outline: 1px solid var(--nb-accent); outline-offset: 2px; border-radius: 3px; }
.nb-db-card-title:empty::before { content: attr(data-placeholder); color: var(--nb-text-placeholder); }
.nb-db-card-fields { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
.nb-db-card-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--nb-bg-subtle);
  color: var(--nb-text-tertiary);
  font-size: 11px;
  line-height: 1.35;
}
.nb-db-card-field > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nb-db-card-field-icon { display: inline-flex; flex: 0 0 auto; }
.nb-db-card-field-icon svg { width: 12px; height: 12px; }
.nb-db-card-ops {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 1;
  display: flex;
  gap: 4px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 100ms ease;
}
.nb-db-card:hover .nb-db-card-ops,
.nb-db-card:focus-within .nb-db-card-ops,
.nb-db-card-ops:focus-within {
  opacity: 1;
  pointer-events: auto;
}
.nb-db-card-op {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 4px;
  background: var(--nb-surface);
  box-shadow: var(--nb-shadow);
  color: var(--nb-text-tertiary);
}
.nb-db-board-add {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 4px;
  border-radius: 4px;
  color: var(--nb-text-secondary);
  font-size: 13px;
  opacity: 0;
  transition: opacity 150ms ease, background-color 150ms ease;
}
.nb-db-board-column:hover .nb-db-board-add,
.nb-db-board-add:focus-visible { opacity: 1; }
.nb-db-board-empty {
  padding: 10px 4px;
  color: var(--nb-text-tertiary);
  font-size: 12px;
  text-align: center;
}
.nb-db-board-group-menu { flex-direction: column; align-items: stretch; }
.nb-db-board-group-menu button { width: 100%; justify-content: flex-start; }

.nb-db-popover {
  position: fixed;
  z-index: 2147483002;
  width: 266px;
  padding: 10px;
  border: 1px solid var(--nb-border);
  border-radius: 10px;
  background: var(--nb-surface);
  box-shadow: var(--nb-shadow-lg);
  color: var(--nb-text);
  font-size: 12.5px;
  animation: nb-pop 110ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.nb-db-popover:has(.nb-db-filter-popover) { width: 390px; }
.nb-db-popover:has(.nb-db-view-menu),
.nb-db-popover:has(.nb-db-column-popover) { width: 320px; }
.nb-db-popover:has(.nb-db-view-properties) { width: 300px; }
.nb-db-pop-title {
  margin-bottom: 8px;
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--nb-text-tertiary);
}
.nb-db-field { display: flex; flex-direction: column; gap: 3px; margin-bottom: 8px; }
.nb-db-field > span { font-size: 10.5px; font-weight: 550; letter-spacing: 0.04em; color: var(--nb-text-tertiary); }
.nb-db-field input,
.nb-db-field select {
  height: 30px;
  padding: 0 7px;
  border: 1px solid var(--nb-border);
  border-radius: 6px;
  background: var(--nb-bg);
  color: var(--nb-text);
  font: inherit;
  font-size: 12.5px;
  outline: none;
}
.nb-db-field input:focus,
.nb-db-field select:focus { border-color: var(--nb-accent); }
.nb-db-pop-actions { display: flex; flex-wrap: wrap; gap: 3px; }
.nb-db-pop-actions button {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 6px;
  border-radius: 5px;
  color: var(--nb-text-secondary);
  font-size: 11.5px;
}
.nb-db-pop-actions button.danger { color: #c2410c; }
.nb-db-pop-actions button.danger:hover { background: rgba(194, 65, 12, 0.1); }
.nb-db-opt {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 30px;
  padding: 0 7px;
  border-radius: 5px;
  color: var(--nb-text-secondary);
  font-size: 12.5px;
  text-align: left;
}
.nb-db-opt .nb-db-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--nb-accent); }
.nb-db-opt .nb-db-opt-clear { color: var(--nb-text-tertiary); }

.nb-db-filter-list,
.nb-db-file-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 240px;
  overflow-y: auto;
  padding: 4px 0;
}
.nb-db-filter-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.nb-db-filter-row select,
.nb-db-filter-row input {
  min-width: 0;
  height: 27px;
  padding: 0 5px;
  border: 1px solid var(--nb-border);
  border-radius: 5px;
  background: var(--nb-surface);
  color: var(--nb-text);
  font-size: 11.5px;
}
.nb-db-filter-row select:first-child { flex: 1 1 95px; }
.nb-db-filter-row select:nth-child(2) { flex: 0 0 88px; }
.nb-db-filter-row input { flex: 1 1 75px; }
.nb-db-filter-remove {
  display: grid;
  place-items: center;
  flex: 0 0 22px;
  width: 22px;
  height: 22px;
  border-radius: 4px;
  color: var(--nb-text-tertiary);
}
.nb-db-filter-remove:hover { background: var(--nb-hover); color: var(--nb-danger, #b83228); }
.nb-db-check-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 28px;
  padding: 0 3px;
  color: var(--nb-text);
  font-size: 12px;
}
.nb-db-check-row input { accent-color: var(--nb-accent); }
.nb-db-file-list a {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--nb-accent);
  font-size: 11.5px;
  text-decoration: underline;
}
.nb-db-error { color: var(--nb-danger, #b83228); font-size: 11.5px; }

.nb-db-filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 0 6px;
}
.nb-db-filter-chip {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--nb-border);
  border-radius: 6px;
  color: var(--nb-text-secondary);
  font-size: 12px;
}
.nb-db-filter-add-chip {
  padding: 4px 6px;
  border-radius: 4px;
  color: var(--nb-text-tertiary);
  font-size: 12px;
}
.nb-db-view-menu,
.nb-db-view-properties,
.nb-db-group-popover { min-width: 280px; }
.nb-db-view-menu .nb-db-pop-actions,
.nb-db-column-popover .nb-db-pop-actions,
.nb-db-view-properties .nb-db-pop-actions,
.nb-db-group-popover .nb-db-pop-actions {
  flex-direction: column;
  align-items: stretch;
  gap: 1px;
  margin-top: 6px;
}
.nb-db-view-menu .nb-db-pop-actions button,
.nb-db-column-popover .nb-db-pop-actions button,
.nb-db-view-properties .nb-db-pop-actions button,
.nb-db-group-popover .nb-db-pop-actions button {
  justify-content: flex-start;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  font-size: 13px;
  text-align: left;
}
.nb-db-view-name {
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--nb-border);
  border-radius: 6px;
  background: var(--nb-surface);
  color: var(--nb-text);
  font: inherit;
  font-size: 13px;
  outline: none;
}
.nb-db-view-name:focus { border-color: var(--nb-accent); box-shadow: 0 0 0 2px var(--nb-accent-soft); }
.nb-db-view-layout { display: flex; flex-direction: column; gap: 5px; margin: 2px 0 6px; }
.nb-db-view-layout > span { color: var(--nb-text-tertiary); font-size: 11px; font-weight: 600; }
.nb-db-view-layout > div { display: flex; gap: 4px; }
.nb-db-view-layout-btn {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 8px 4px;
  border: 1px solid var(--nb-border);
  border-radius: 6px;
  color: var(--nb-text-secondary);
  font-size: 11px;
}
.nb-db-view-layout-btn[data-active="true"] {
  border-color: var(--nb-accent);
  color: var(--nb-accent);
  background: var(--nb-accent-soft);
}
.nb-db-view-properties .nb-db-column-list { gap: 1px; }
.nb-db-properties-bulk {
  display: flex;
  gap: 4px;
  justify-content: flex-end;
  padding: 0 2px 4px;
}
.nb-db-properties-bulk button {
  padding: 3px 6px;
  border-radius: 4px;
  color: var(--nb-accent);
  font-size: 11.5px;
}
.nb-db-property-row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 5px;
  border-radius: 5px;
}
.nb-db-property-name { flex: 1; font-size: 12.5px; }
.nb-db-property-move,
.nb-db-property-eye,
.nb-db-group-setting .nb-db-property-move,
.nb-db-group-setting .nb-db-property-eye {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 4px;
  color: var(--nb-text-tertiary);
}
.nb-db-property-move:hover:not(:disabled),
.nb-db-property-eye:hover { background: var(--nb-border); color: var(--nb-text); }
.nb-db-property-move:disabled { opacity: 0.3; }
.nb-db-property-eye[data-hidden="true"] { color: var(--nb-text-placeholder); }
.nb-db-group-setting-list { display: flex; flex-direction: column; gap: 1px; margin-top: 4px; }
.nb-db-group-setting {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 4px;
  border-radius: 5px;
}
.nb-db-group-setting-name { flex: 1; font-size: 12.5px; }
.nb-db-inline-toolbar {
  position: fixed;
  z-index: 2147483003;
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 2px;
  border: 1px solid var(--nb-border);
  border-radius: 7px;
  background: var(--nb-surface);
  box-shadow: var(--nb-shadow-lg);
}
.nb-db-inline-tool {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--nb-text-secondary);
  cursor: pointer;
}
.nb-db-inline-tool:hover { background: var(--nb-hover); color: var(--nb-text); }
.nb-db-inline-tool[data-active="true"] { background: var(--nb-accent-soft); color: var(--nb-accent); }
.nb-db-rich-text { white-space: pre-wrap; }

.nb-db-detail-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 72px 24px 24px;
  background: color-mix(in srgb, #000 24%, transparent);
}
.nb-db-detail {
  display: flex;
  flex-direction: column;
  width: min(980px, 100%);
  height: min(780px, calc(100vh - 96px));
  padding: 18px 32px 24px;
  border-radius: 12px;
  background: var(--nb-surface);
  box-shadow: var(--nb-shadow-lg);
  overflow: auto;
}
.nb-db-detail-bar { display: flex; align-items: center; justify-content: space-between; }
.nb-db-detail-nav { display: flex; gap: 2px; }
.nb-db-detail-navbtn,
.nb-db-detail-close {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 5px;
  color: var(--nb-text-secondary);
}
.nb-db-detail-navbtn:disabled { opacity: 0.3; }
.nb-db-detail-title {
  margin: 18px 0 8px;
  padding: 4px 0;
  border: 0;
  border-bottom: 1px solid var(--nb-border);
  background: transparent;
  color: var(--nb-text);
  font: inherit;
  font-size: 21px;
  font-weight: 600;
  outline: none;
}
.nb-db-detail-fields { display: flex; flex-direction: column; gap: 1px; padding: 8px 0; }
.nb-db-detail-field {
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: 34px;
  padding: 2px 4px;
  border-radius: 5px;
}
.nb-db-detail-field-name {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 160px;
  flex: 0 0 160px;
  color: var(--nb-text-secondary);
  font-size: 13px;
}
.nb-db-detail-field-icon { display: inline-flex; color: var(--nb-text-tertiary); }
.nb-db-detail-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 4px 7px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--nb-text);
  font: inherit;
  font-size: 13px;
  outline: none;
}
.nb-db-detail-input:hover { background: var(--nb-bg-subtle); }
.nb-db-detail-input:focus { border-color: var(--nb-accent); background: var(--nb-surface); }
select.nb-db-detail-input {
  flex: 0 0 220px;
  max-width: 220px;
  border-color: var(--nb-border);
  background: var(--nb-surface);
}
select[multiple].nb-db-detail-input {
  height: auto;
  min-height: 76px;
  padding: 4px;
}
.nb-db-detail-picker {
  flex: 1;
  justify-content: flex-start;
  height: 30px;
}
.nb-db-detail-text { min-height: 30px; }
.nb-db-detail-add {
  display: flex;
  align-items: center;
  gap: 6px;
  width: max-content;
  padding: 7px 8px;
  border-radius: 5px;
  color: var(--nb-text-tertiary);
  font-size: 13px;
}
.nb-db-detail-page {
  margin-top: 22px;
  padding-top: 18px;
  border-top: 1px solid var(--nb-border);
}
.nb-db-detail-page-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  color: var(--nb-text-secondary);
  font-size: 12px;
  font-weight: 600;
}
.nb-db-page-text {
  min-height: 120px;
  padding: 2px 0;
  outline: none;
  color: var(--nb-text);
  font-size: 14px;
  line-height: 1.6;
  caret-color: var(--nb-accent);
}
.nb-db-page-text:empty::before {
  content: attr(data-placeholder);
  color: var(--nb-text-placeholder);
  pointer-events: none;
}
.nb-db-filter-root-group { display: flex; flex-direction: column; gap: 4px; }
.nb-db-filter-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--nb-border);
  border-radius: 6px;
  background: var(--nb-bg-subtle);
}
.nb-db-filter-group-head { display: flex; align-items: center; gap: 5px; }
.nb-db-filter-group-head select {
  height: 24px;
  border: 1px solid var(--nb-border);
  border-radius: 5px;
  background: var(--nb-surface);
  color: var(--nb-text);
  font-size: 11px;
}
.nb-db-filter-group-actions { display: flex; gap: 4px; }
.nb-db-filter-add {
  padding: 4px 5px;
  border-radius: 4px;
  color: var(--nb-text-secondary);
  font-size: 11.5px;
}
.nb-db-filter-empty { padding: 8px 4px; color: var(--nb-text-tertiary); font-size: 12px; }
.nb-db-progress { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 4px; cursor: pointer; border-radius: 4px; outline: none; }
.nb-db-progress:focus-visible { box-shadow: inset 0 0 0 1.5px var(--nb-accent); }
.nb-db[data-readonly="true"] .nb-db-progress { cursor: default; }
.nb-db-progress-track { flex: 1 1 auto; min-width: 48px; height: 6px; border-radius: 999px; background: var(--nb-border); overflow: hidden; }
.nb-db-progress-fill { height: 100%; border-radius: inherit; background: var(--nb-accent); transition: width 60ms ease; }
.nb-db-progress-label { flex: 0 0 auto; min-width: 32px; text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--nb-text-secondary); }
.nb-db-image-cell { padding: 2px 6px; }
.nb-db-thumb { height: 22px; max-width: 56px; border-radius: 3px; object-fit: cover; display: block; }
.nb-db-img-preview { margin-bottom: 8px; border-radius: 6px; overflow: hidden; background: var(--nb-bg-subtle); border: 1px solid var(--nb-border); }
.nb-db-img-preview img { display: block; width: 100%; max-height: 140px; object-fit: cover; }
.nb-db-detail-progress { display: flex; align-items: center; gap: 10px; width: 100%; }
.nb-db-detail-range { flex: 1 1 auto; accent-color: var(--nb-accent); }
.nb-db-detail-progress-val { min-width: 34px; text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--nb-text-secondary); }
.nb-db-detail-image .nb-db-thumb { height: 28px; max-width: 80px; }
.nb-db-card-cover { margin: -8px -8px 8px; border-radius: 7px 7px 0 0; overflow: hidden; background: var(--nb-bg-subtle); border-bottom: 1px solid var(--nb-border); }
.nb-db-card-cover img { display: block; width: 100%; height: 112px; object-fit: cover; }
.nb-db-card-thumb { width: 14px; height: 14px; border-radius: 2px; object-fit: cover; flex: 0 0 auto; }
.nb-db-mini-bar { width: 32px; height: 4px; border-radius: 999px; background: var(--nb-border); overflow: hidden; display: inline-flex; }
.nb-db-mini-bar > span { display: block; height: 100%; background: var(--nb-accent); }
.nb-db-cover-setting { margin-bottom: 8px; }
.nb-db-cover-hint { font-size: 11px; color: var(--nb-text-tertiary); margin-top: 2px; }

.nb-gutter-btn svg,
.nb-db-viewtab-icon svg,
.nb-db-typeicon svg,
.nb-db-add-column svg,
.nb-db-board-group-icon svg,
.nb-db-board-group-op svg,
.nb-db-board-add svg,
.nb-db-detail-navbtn svg,
.nb-db-detail-close svg,
.nb-db-detail-field-icon svg,
.nb-db-detail-page-head svg { width: 16px; height: 16px; }

.nb-table-add-column svg,
.nb-table-add-row svg,
.nb-table-add-corner svg,
.nb-popover-check svg,
.nb-db-search-clear svg,
.nb-db-colhead-chevron svg,
.nb-db-row-expand svg,
.nb-db-row-ops .nb-db-rowmenu svg,
.nb-db-group-add svg,
.nb-db-card-op svg { width: 14px; height: 14px; }

.nb-db-row-check svg,
.nb-db-new-record svg,
.nb-db-inline-tool svg,
.nb-db-detail-add svg { width: 15px; height: 15px; }

.nb-marker svg,
.nb-page-icon svg,
.nb-db-search-toggle svg { width: 18px; height: 18px; }

.nb-db-pop-actions button svg,
.nb-db-filter-remove svg,
.nb-db-property-move svg,
.nb-db-property-eye svg { width: 13px; height: 13px; }

.nb-tool > svg,
.nb-align-icon svg,
.nb-db-view-layout-btn svg { width: 20px; height: 20px; }

.nb-children:empty,
.nb-block[data-collapsed="true"] > .nb-children,
.nb-db-inline-toolbar[hidden] { display: none; }

.nb-menu-item[data-active="true"],
.nb-popover-row:hover,
.nb-popover-row[data-focus="true"],
.nb-table-menu-actions button:hover,
.nb-db-col-head:hover,
.nb-db-stat-option:hover,
.nb-db-group-toggle:hover,
.nb-db-card:hover,
.nb-db-properties-bulk button:hover,
.nb-db-property-row:hover,
.nb-db-group-setting:hover,
.nb-db-detail-field:hover { background: var(--nb-hover); }

.nb-db-add-column:hover,
.nb-db-row-expand:hover,
.nb-db-row-ops .nb-db-rowmenu:hover,
.nb-db-stat:hover,
.nb-db-new-record:hover,
.nb-db-group-add:hover,
.nb-db-board-group-op:hover,
.nb-db-card-op:hover,
.nb-db-board-add:hover,
.nb-db-pop-actions button:not(.danger):hover,
.nb-db-opt:hover,
.nb-db-filter-chip:hover,
.nb-db-filter-add-chip:hover,
.nb-db-detail-navbtn:hover:not(:disabled),
.nb-db-detail-close:hover,
.nb-db-detail-add:hover,
.nb-db-filter-add:hover { background: var(--nb-hover); color: var(--nb-text); }

:is(.nb-db, .nb-db-detail, .nb-db-popover, .nb-db-inline-toolbar)
  :is(button, [role="button"], select, a[href], input:not(.nb-db-input), [tabindex]:not(.nb-db)):focus-visible,
.nb-db-detail-text:focus-visible {
  outline: 2px solid var(--nb-accent);
  outline-offset: 1px;
}

@container (max-width: 560px) {
  .nb-db-search-wrap { display: none; }
}

@media (hover: none) {
  .nb-db-tools { opacity: 1; }
  .nb-db-foot .nb-db-stat,
  .nb-db-foot .nb-db-stat[data-calculated="false"] { opacity: 1; }
  .nb-db-board-group-ops,
  .nb-db-board-add,
  .nb-db-group-add,
  .nb-db-row-grip,
  .nb-db-row-check { opacity: 1; }
  .nb-db-row-ops { display: flex; opacity: 1; pointer-events: auto; }
  .nb-db-card-ops { opacity: 1; pointer-events: auto; }
}
`;function Ba(i,e,t,n){let o=new Set(n);for(let a=e;a<t;a++)o.add(a);let s=[],r=0;for(let a of[...o].sort((l,c)=>l-c))a>r&&s.push(i[r]-i[a]),s.push(a),r=a+1;return r<i.length-1&&s.push(i[r]-i[i.length-1]),s}function Pa(i){for(let e=i.parentNode;e;e=e instanceof ShadowRoot?e.host:e.parentNode)if(e!==document.body&&e!==document.documentElement&&e instanceof HTMLElement&&/^(auto|scroll)$/.test(getComputedStyle(e).overflowY))return e;return window}var Aa={heading:44,code:120,table:240,database:240};function Ps(i,e,t=!0){if(i===e)return!0;if(i.length!==e.length)return!1;let n=-1;for(let r=0;r<e.length;r++)if(i[r]!==e[r]){if(n>=0)return!1;n=r}if(n<0)return!0;let o=i[n],s=e[n];return o.id===s.id&&(!t||o.type===s.type)&&Ps(o.children,s.children,!1)}var Wn=class{constructor(e,t,n){this.body=e;this.overscan=t;this.refresh=n;this.#n=!e.isConnected,window.addEventListener("resize",this.#r),this.#o=new ResizeObserver(o=>{this.#n&&e.isConnected&&(this.#n=!1,this.rebindParent());for(let s of o){if(s.target===this.#e){this.#r();continue}let r=s.target,a=getComputedStyle(r),l=(s.borderBoxSize[0]?.blockSize??r.offsetHeight)+parseFloat(a.marginTop)+parseFloat(a.marginBottom),c=r.dataset.blockId;l>0&&this.#i.get(c)!==l&&(this.#t.set(c,l),this.#r())}}),this.rebindParent(),this.body.style.overflowAnchor="none"}body;overscan;refresh;#e=window;#n;#o;#i=new Map;#t=new Map;#s=[];#a=new Map;#u=new Float64Array(1);#l=0;#r=()=>{this.#l||(this.#l=requestAnimationFrame(()=>{this.#l=0,this.refresh()}))};rebindParent(){this.#e.removeEventListener("scroll",this.#r),this.#e instanceof HTMLElement&&this.#o.unobserve(this.#e),this.#e=Pa(this.body),this.#e.addEventListener("scroll",this.#r,{passive:!0}),this.#e instanceof HTMLElement&&this.#o.observe(this.#e),this.#r()}anchor(e){let t=this.#e instanceof HTMLElement?this.#e.getBoundingClientRect().top:0,n=t+(this.#e instanceof HTMLElement?this.#e.clientHeight:innerHeight);for(let{element:o}of e){let s=o.getBoundingClientRect();if(s.bottom>t&&s.top<n)return()=>{o.isConnected&&this.#e.scrollBy(0,o.getBoundingClientRect().top-s.top)}}}has(e){return this.#a.has(e)}observe(e){this.#o.observe(e)}unobserve(e){this.#o.unobserve(e)}destroy(){this.#o.disconnect(),this.#e.removeEventListener("scroll",this.#r),window.removeEventListener("resize",this.#r),cancelAnimationFrame(this.#l),this.body.style.overflowAnchor=""}#d(e){let t=0,n=this.#s.length;for(;t<n;){let o=t+n>>>1;this.#u[o+1]<=e?t=o+1:n=o}return t}layout(e,t){let n=this.#e,o=(n instanceof HTMLElement?n.getBoundingClientRect().top+n.clientTop:0)-this.body.getBoundingClientRect().top,s=n instanceof HTMLElement?n.clientHeight:window.innerHeight,r=e!==this.#s,a=this.#d(o),l=r&&!Ps(this.#s,e);this.#s=e;let c=0;if(l||this.#t.size){for(let[p,u]of this.#t){let h=this.#i.get(p);!r&&h!==void 0&&this.#a.get(p)<a&&(c+=u-h),this.#i.set(p,u)}if(this.#t.clear(),l){this.#a.clear();let p=(u,h)=>{this.#a.set(u.id,h);for(let b of u.children)p(b,h)};e.forEach(p);for(let u of this.#i.keys())this.#a.has(u)||this.#i.delete(u);this.#u.length!==e.length+1&&(this.#u=new Float64Array(e.length+1))}for(let p=0;p<e.length;p++){let u=e[p];this.#u[p+1]=this.#u[p]+(this.#i.get(u.id)??(Aa[u.type]??32)+u.children.length*32)}}c&&n.scrollBy(0,c);let d=[];for(let p of t){let u=p&&this.#a.get(p);typeof u=="number"&&(d.push(u),u>0&&d.push(u-1),u+1<e.length&&d.push(u+1))}return Ba(this.#u,this.#d(o+c-this.overscan),Math.min(e.length,this.#d(o+c+s+this.overscan)+1),d)}};Z();function jr(i,e,t,n){if(typeof i!="string"||!i.trim())return null;let o=e==="file"?J:oe,s=o(i);return s&&t&&(s=o(t(s,e)??void 0)),s||n?.(i,e),s}function Rl(i,e,t){if(e==="image"&&i.text){let n=t(i.text,"image");if(n===i.text)return i;let o={...i};return delete o.runs,n?o.text=n:delete o.text,o}if(e==="files"&&i.files?.length){let n=i.files.flatMap(o=>{let s=t(o.url,"file");return s?[s===o.url?o:{...o,url:s}]:[]});if(n.length!==i.files.length||n.some((o,s)=>o!==i.files[s]))return{...i,files:n}}if(e==="people"&&i.people?.length){let n=i.people.map(o=>{if(!o.avatarUrl)return o;let s=t(o.avatarUrl,"avatar");if(s===o.avatarUrl)return o;let r={...o};return s?r.avatarUrl=s:delete r.avatarUrl,r});if(n.some((o,s)=>o!==i.people[s]))return{...i,people:n}}return i}function os(i,e,t){let n=i.columns.filter(l=>l.type==="image"||l.type==="files"||l.type==="people");if(!n.length)return i;let o=new Map(t?.rows.map(l=>[l.id,l])),s=new Map(t?.columns.map(l=>[l.id,l.type])),r=!1,a=i.rows.map(l=>{let c=o.get(l.id);if(l===c&&i.columns===t?.columns)return l;let d=l.cells;for(let{id:p,type:u}of n){let h=l.cells[p];if(!h||h===c?.cells[p]&&s.get(p)===u)continue;let b=Rl(h,u,e);b!==h&&(d===l.cells&&(d={...d}),d[p]=b)}return d===l.cells?l:(r=!0,{...l,cells:d})});return r?{...i,rows:a}:i}function is(i,e){return i.flatMap(t=>{let n=is(t.children,e),o=t.props;if(t.type==="image"&&o.src){let s=e(o.src,"image");if(!s&&!n.length)return[];o={...o},s?o.src=s:delete o.src}else t.type==="database"&&o.database&&(o={...o,database:os(o.database,e)});return[{...t,props:o,children:n}]})}Z();Z();fe();fe();var Bl={viewBox:"0 0 20 20",width:"20",height:"20",fill:"none",stroke:"currentColor","stroke-width":"1.5","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true",focusable:"false"},Pl={viewBox:"0 0 24 24",width:"20",height:"20",fill:"none","aria-hidden":"true",focusable:"false"},W=(...i)=>({attributes:Bl,shapes:i}),Xr=(...i)=>({attributes:Pl,shapes:i}),ie=i=>["path",{d:i}],ee=i=>W(ie(i)),tt=i=>Xr(["path",{fill:"currentColor","fill-rule":"evenodd",d:i,"clip-rule":"evenodd"}]),Ee=(i,e,t)=>["circle",{cx:i,cy:e,r:t,fill:"currentColor",stroke:"none"}],xt=(i,e,t,n,o)=>["rect",{x:i,y:e,width:t,height:n,rx:o}],ls=(i,e)=>["text",{x:"1.5",y:e,"font-size":"6",fill:"currentColor",stroke:"none","font-weight":"600"},i],ln=i=>W(["text",{x:"3",y:"14.5","font-size":"10.5","font-weight":"700",fill:"currentColor",stroke:"none","font-family":"Inter, ui-sans-serif, system-ui, sans-serif","letter-spacing":"-0.3"},i]),Wr=ie("M7.5 5h9M7.5 10h9M7.5 15h6"),Yr=tt("M3.25 4A.75.75 0 0 1 4 3.25h16a.75.75 0 0 1 .75.75v2.667a.75.75 0 0 1-1.5 0V4.75h-6.5v14.5H16a.75.75 0 0 1 0 1.5H8a.75.75 0 0 1 0-1.5h3.25V4.75h-6.5v1.917a.75.75 0 0 1-1.5 0z"),Jr={text:Yr,h1:ln("H1"),h2:ln("H2"),h3:ln("H3"),h4:ln("H4"),h5:ln("H5"),h6:ln("H6"),bulleted:W(Ee("3","5","1"),Ee("3","10","1"),Ee("3","15","1"),Wr),numbered:W(Wr,ls("1","7"),ls("2","12"),ls("3","17")),todo:W(xt("2.5","2.5","15","15","4"),ie("m6 10.2 2.4 2.4L14 7.2")),quote:ee("M7.5 5.5H4.8A1.8 1.8 0 0 0 3 7.3v2.2a1.8 1.8 0 0 0 1.8 1.8h1.4c0 2-1 3.2-2.7 3.7M16.5 5.5h-2.7a1.8 1.8 0 0 0-1.8 1.8v2.2a1.8 1.8 0 0 0 1.8 1.8h1.4c0 2-1 3.2-2.7 3.7"),code:ee("M7.5 6 3.5 10l4 4M12.5 6l4 4-4 4"),divider:ee("M3 10h14"),callout:W(xt("2.5","3.5","15","13","3.5"),ie("M10 8.6v4"),["circle",{cx:"10",cy:"6.2",r:"0.4",fill:"currentColor"}]),page:W(ie("M5.5 3.5h6L15 7v9.5h-9.5z"),ie("M11.5 3.5V7H15")),plus:ee("M10 4.5v11M4.5 10h11"),drag:W(Ee("7","5","1.1"),Ee("13","5","1.1"),Ee("7","10","1.1"),Ee("13","10","1.1"),Ee("7","15","1.1"),Ee("13","15","1.1")),copy:W(xt("7","7","10","10","2.5"),ie("M13 4.5A2.5 2.5 0 0 0 10.5 3H6a3 3 0 0 0-3 3v4.5A2.5 2.5 0 0 0 5.5 13")),trash:ee("M3.5 5.5h13M8 3.5h4M5.5 5.5l.7 10a2 2 0 0 0 2 1.9h3.6a2 2 0 0 0 2-1.9l.7-10M8.4 9v5M11.6 9v5"),duplicate:W(xt("6.5","6.5","10","10","2.5"),ie("M13.5 6V5A2 2 0 0 0 11.5 3H5A2 2 0 0 0 3 5v6.5A2 2 0 0 0 5 13.5h1")),indent:ee("M3 5h14M9 10h8M9 15h8M3 8.5 5.5 11 3 13.5"),outdent:ee("M3 5h14M9 10h8M9 15h8M6 8.5 3.5 11 6 13.5"),bold:tt("M6.25 4A.75.75 0 0 1 7 3.25h5.958c2.67 0 4.875 2.105 4.875 4.75 0 1.515-.723 2.853-1.843 3.72 1.626.764 2.76 2.383 2.76 4.28 0 2.645-2.204 4.75-4.875 4.75H7a.75.75 0 0 1-.75-.75zm1.5 8.75v6.5h6.125c1.886 0 3.375-1.477 3.375-3.25s-1.49-3.25-3.375-3.25zm0-1.5h5.208c1.886 0 3.375-1.477 3.375-3.25s-1.489-3.25-3.375-3.25H7.75z"),italic:tt("M14.608 3.25H10.25a.75.75 0 0 0 0 1.5h3.34l-4.758 14.5H5a.75.75 0 0 0 0 1.5h8.75a.75.75 0 0 0 0-1.5h-3.34l4.758-14.5H19a.75.75 0 0 0 0-1.5h-4.392"),underline:tt("M7.744 3.968a.808.808 0 1 0-1.616 0v7.003a5.656 5.656 0 1 0 11.313 0V3.968a.808.808 0 1 0-1.616 0v7.003a4.04 4.04 0 1 1-8.08 0zM4.458 19.32a.808.808 0 0 0 0 1.616h15.084a.808.808 0 1 0 0-1.616z"),strike:tt("M8.406 7.464a3.468 3.468 0 0 1 6.59-1.513.77.77 0 0 0 1.385-.673 5.009 5.009 0 0 0-9.05 4.3h1.793a3.45 3.45 0 0 1-.718-2.114m6.512 8.476c0-.795-.268-1.528-.718-2.113h1.792a5.008 5.008 0 0 1-9.05 4.299.77.77 0 1 1 1.387-.673 3.468 3.468 0 0 0 6.589-1.513M4.297 10.905a.797.797 0 0 0 0 1.594h15.406a.797.797 0 0 0 0-1.594z"),inlineCode:tt("M13.982 4.272a.75.75 0 0 1 .546.91l-3.6 14.4a.75.75 0 1 1-1.456-.364l3.6-14.4a.75.75 0 0 1 .91-.546M7.13 8.07a.75.75 0 0 1 0 1.06L4.06 12.2l3.07 3.07a.75.75 0 0 1-1.06 1.06l-3.6-3.6a.75.75 0 0 1 0-1.06l3.6-3.6a.75.75 0 0 1 1.06 0m9.74 0a.75.75 0 0 1 1.06 0l3.6 3.6a.75.75 0 0 1 0 1.06l-3.6 3.6a.75.75 0 1 1-1.06-1.06l3.07-3.07-3.07-3.07a.75.75 0 0 1 0-1.06"),link:tt("M18.428 5.572a2.806 2.806 0 0 0-3.967 0l-.978.977a.75.75 0 0 1-1.06-1.06l.977-.978a4.305 4.305 0 1 1 6.089 6.089l-3.556 3.556a4.306 4.306 0 0 1-6.089 0 .75.75 0 0 1 1.061-1.061 2.805 2.805 0 0 0 3.968 0l3.555-3.556a2.806 2.806 0 0 0 0-3.967m-5.333 5.333a2.805 2.805 0 0 0-3.968 0l-3.555 3.556a2.806 2.806 0 0 0 3.967 3.967l.98-.979a.75.75 0 0 1 1.06 1.06l-.979.98A4.305 4.305 0 1 1 4.511 13.4l3.556-3.556a4.306 4.306 0 0 1 6.089 0 .75.75 0 0 1-1.061 1.061"),check:ee("m4 10.5 4 4L16 5.5"),chevron:ee("m6 8 4 4 4-4"),more:W(Ee("4.5","10","1.2"),Ee("10","10","1.2"),Ee("15.5","10","1.2")),arrowLeft:ee("M16 10H4M8.5 5.5 4 10l4.5 4.5"),arrowRight:ee("M4 10h12M11.5 5.5 16 10l-4.5 4.5"),arrowUp:ee("M10 16V4M5.5 8.5 10 4l4.5 4.5"),arrowDown:ee("M10 4v12M5.5 11.5 10 16l4.5-4.5"),x:ee("m5 5 10 10M15 5 5 15"),table:W(xt("2.5","3.5","15","13","2.5"),ie("M2.5 8h15M8 3.5v13M13 3.5v13M2.5 12.5h15")),database:W(["ellipse",{cx:"10",cy:"5.2",rx:"6.5",ry:"2.7"}],ie("M3.5 5.2v9.6c0 1.5 2.9 2.7 6.5 2.7s6.5-1.2 6.5-2.7V5.2M3.5 10c0 1.5 2.9 2.7 6.5 2.7s6.5-1.2 6.5-2.7")),hash:ee("M7.5 3.5 6 16.5M13 3.5l-1.5 13M3.5 7.5h13M3 12.5h13"),calendar:W(xt("3","4.5","14","12.5","2.5"),ie("M3 8.5h14M6.5 3v3M13.5 3v3")),tag:W(ie("M3.5 9.2V4.2a1 1 0 0 1 1-1h5l7.1 7.1a1.5 1.5 0 0 1 0 2.1l-4.9 4.9a1.5 1.5 0 0 1-2.1 0L3.5 9.2Z"),["circle",{cx:"7",cy:"6.9",r:"1"}]),file:W(ie("M5 3.5h6.5L15.5 7v9.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 5 3.5Z"),ie("M11 3.5V7h4")),user:W(["circle",{cx:"10",cy:"6.5",r:"3"}],ie("M4.5 16.5c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8")),checkboxSquare:W(xt("3","3","14","14","3.5"),ie("m6.3 10.2 2.4 2.4 5-5")),sortAsc:ee("M6 15V5M3 8l3-3 3 3M11 7h6M11 10.5h4M11 14h2"),sortDesc:ee("M6 5v10M3 12l3 3 3-3M11 7h2M11 10.5h4M11 14h6"),trashSmall:ee("M4 6h12M8 3.5h4M6 6l.6 9.5a1.5 1.5 0 0 0 1.5 1.4h3.8a1.5 1.5 0 0 0 1.5-1.4L14 6"),alignLeft:tt("M20.75 6a.75.75 0 0 0-.75-.75H5a.75.75 0 0 0 0 1.5h15a.75.75 0 0 0 .75-.75m-7 6a.75.75 0 0 0-.75-.75H5a.75.75 0 0 0 0 1.5h8a.75.75 0 0 0 .75-.75m3 6a.75.75 0 0 0-.75-.75H5a.75.75 0 0 0 0 1.5h11a.75.75 0 0 0 .75-.75"),alignCenter:tt("M3.75 6a.75.75 0 0 1 .75-.75h15a.75.75 0 0 1 0 1.5h-15A.75.75 0 0 1 3.75 6m3.5 6a.75.75 0 0 1 .75-.75h8a.75.75 0 0 1 0 1.5H8a.75.75 0 0 1-.75-.75M6 17.25a.75.75 0 0 0 0 1.5h12a.75.75 0 0 0 0-1.5z"),alignRight:tt("M4.25 6A.75.75 0 0 1 5 5.25h15a.75.75 0 0 1 0 1.5H5A.75.75 0 0 1 4.25 6m7 6a.75.75 0 0 1 .75-.75h8a.75.75 0 0 1 0 1.5h-8a.75.75 0 0 1-.75-.75m-3 6a.75.75 0 0 1 .75-.75h11a.75.75 0 0 1 0 1.5H9a.75.75 0 0 1-.75-.75"),clock:W(["circle",{cx:"10",cy:"10",r:"7"}],ie("M10 6v4.3l2.8 1.7")),highlight:Xr(["path",{fill:"#7C3AED",d:"m5.83 16.441 2.088 2.089-1.34 1.339a.2.2 0 0 1-.18.055L3.37 19.34a.2.2 0 0 1-.103-.338z"}],["path",{fill:"#7A7A7A","fill-rule":"evenodd",d:"M19.01 3.638a2.86 2.86 0 0 0-3.885-.149l-7.804 6.695a2.86 2.86 0 0 0-.74 3.357l.154.337-1.058 1.058a.96.96 0 0 0 0 1.359l2.387 2.386a.96.96 0 0 0 1.359 0l1.058-1.058.336.154a2.86 2.86 0 0 0 3.358-.74l6.694-7.804a2.86 2.86 0 0 0-.148-3.884zm-2.908.99a1.36 1.36 0 0 1 1.847.07L19.66 6.41a1.36 1.36 0 0 1 .07 1.846l-5.088 5.932-4.472-4.472zM9.03 10.696l-.731.626a1.36 1.36 0 0 0-.352 1.597l.352.77c.137.3.081.665-.164.911l-1.015 1.015 1.624 1.625 1.015-1.015a.81.81 0 0 1 .911-.164l.77.351a1.36 1.36 0 0 0 1.597-.351l.627-.731z","clip-rule":"evenodd"}]),turnInto:Yr,filter:ee("M3.5 5.5h13M6 10h8M8.5 14.5h3"),search:W(["circle",{cx:"8.8",cy:"8.8",r:"5.3"}],ie("m12.8 12.8 4.2 4.2")),expand:ee("M3.5 7V3.5H7M13 3.5h3.5V7M16.5 13v3.5H13M7 16.5H3.5V13"),progress:W(xt("2.5","7","15","6","3"),["rect",{x:"4",y:"8.5",width:"7.5",height:"3",rx:"1.5",fill:"currentColor",stroke:"none"}]),image:W(xt("2.5","4","15","12","2"),Ee("7.2","8.2","1.2"),ie("m4.5 14 3.5-3.5 2.5 2.5 2.2-2.2 2.8 3.2"))};function Qr(i,e){let t=i.shapes.map(n=>e(...n));return e("svg",i.attributes,t)}var Al=Object.fromEntries(Object.entries(Jr).map(([i,e])=>[i,Qr(e,(t,n,o)=>{let s=`<${t}`;for(let[r,a]of Object.entries(n))s+=` ${r}="${a}"`;return o===void 0?`${s}/>`:`${s}>${typeof o=="string"?o:o.join("")}</${t}>`})]));function Ue(i){let e=Jr[i];return e.template??=Qr(e,(t,n,o)=>{let s=document.createElementNS("http://www.w3.org/2000/svg",t);for(let[r,a]of Object.entries(n))s.setAttribute(r,a);return typeof o=="string"?s.textContent=o:o&&s.append(...o),s}),e.template.cloneNode(!0)}function re(i,e){let t=x("span",e);return t.append(Ue(i)),t}function On(i,e){switch(i){case"heading":return`h${e??1}`;case"bulleted":case"numbered":case"todo":case"quote":case"callout":case"code":case"divider":case"page":case"table":return i;default:return"text"}}Z();fe();function Hl(i,e){let t=e?{...e}:void 0,n=i.getAttribute("data-mark");if(n){let u=new Set(n.split(/\s+/u));for(let h of vt)u.has(h)&&(t={...t??{},[h]:!0})}let o=i.tagName;(o==="STRONG"||o==="B")&&(t={...t??{},bold:!0}),(o==="EM"||o==="I")&&(t={...t??{},italic:!0}),o==="U"&&(t={...t??{},underline:!0}),(o==="S"||o==="STRIKE"||o==="DEL")&&(t={...t??{},strike:!0}),o==="CODE"&&(t={...t??{},code:!0});let s=i.getAttribute("data-nb-page-id")??i.getAttribute("data-page-id");if(s){let u=i.getAttribute("data-nb-page-title")??i.getAttribute("data-page-title")??i.textContent?.trim()??"Untitled page",h=i.getAttribute("data-nb-page-icon")??i.getAttribute("data-page-icon");t={...t??{},page:{id:s,title:u||"Untitled page",...h?{icon:h}:{}}}}let r=i.getAttribute("data-link")??i.getAttribute("href");if(r&&!s){let u=J(r);u&&(t={...t??{},link:u})}let a=i.getAttribute("data-nb-mention-id")??i.getAttribute("data-mention-id"),l=i.getAttribute("data-nb-mention-label")??i.getAttribute("data-mention-label"),c=i.getAttribute("data-nb-mention-kind")??i.getAttribute("data-mention-kind");a&&l&&(t={...t??{},mention:{id:a,label:l,...c?{kind:c}:{}}});let d=i.getAttribute("data-highlight")??i.getAttribute("data-nb-highlight");at(d)&&(t={...t??{},highlight:d});let p=i.getAttribute("data-text-color")??i.getAttribute("data-nb-color");return qe(p)&&(t={...t??{},color:p}),t}var ko=i=>{if(i.nodeType!==Node.ELEMENT_NODE)return!1;let e=i.tagName;return e==="DIV"||e==="P"||e==="LI"},Co=i=>i.replace(/\u200B|\uFEFF/gu,"");function Nl(i,e){if(e<=0)return 0;let t=0;for(let n=0;n<i.length;n+=1){let o=i[n];if(!(o==="​"||o==="\uFEFF")&&(t+=1,t===e))return n+1}return i.length}function cn(i,e,t){let n=0,o=!1,s=0,r=!1,a=d=>{let p=Co(d);p&&(n+=p.length,o=p.endsWith(`
`))},l=()=>{n+=1,o=!0},c=d=>{if(r)return;if(d.nodeType===Node.TEXT_NODE){let f=d.data;if(d===e){let m=Math.max(0,Math.min(t,f.length));s=n+Co(f.slice(0,m)).length,r=!0;return}a(f);return}if(d.nodeType!==Node.ELEMENT_NODE)return;let p=d,u=d!==i?p.getAttribute("data-atomic-length"):null;if(u!==null){let f=Number(u)||0;if(d===e||d.contains(e)){s=n+(t>0?f:0),r=!0;return}n+=f,f>0&&(o=!1);return}if(p.tagName==="BR"){if(d===e){s=n,r=!0;return}l();return}d!==i&&ko(p)&&n>0&&!o&&l();let h=d===e,b=0;for(let f=p.firstChild;f&&(!h||b<t);f=f.nextSibling,b+=1)if(!(d===i&&f.nodeName==="BR"&&f===i.lastChild)&&(c(f),r))return;h&&(s=n,r=!0)};return c(i),r?s:n}function cs(i,e){let t=Math.max(0,e),n=0,o=!1,s=null,r=c=>{if(c.nodeType===Node.TEXT_NODE){let p=c,u=Co(p.data),h=n+u.length;if(t<=h){let b=Math.max(0,t-n);return{node:p,offset:Nl(p.data,b)}}return n=h,u.length>0&&(o=u.endsWith(`
`)),s=p,null}if(c.nodeType!==Node.ELEMENT_NODE)return null;let d=c;if(d.tagName==="BR"){let p=d.parentNode??i,u=rn(d);return t<=n?{node:p,offset:Math.max(0,u)}:t<=n+1?{node:p,offset:Math.max(0,u+1)}:(n+=1,o=!0,s=null,null)}if(d!==i&&d.getAttribute("contenteditable")==="false"){let p=d.getAttribute("data-atomic-length"),u=p!==null?Number(p)||0:cn(d,d,d.childNodes.length),h=n+u,b=d.parentNode??i,f=rn(d);return t<=n?{node:b,offset:Math.max(0,f)}:t<=h?{node:b,offset:Math.max(0,f+1)}:(n=h,u>0&&(o=!1),s=null,null)}if(d!==i&&ko(d)&&n>0&&!o){if(t<=n){if(s)return{node:s,offset:s.data.length};let p=d.parentNode??i,u=rn(d);return{node:p,offset:Math.max(0,u)}}n+=1,o=!0,s=null}for(let p=d.firstChild;p;p=p.nextSibling){if(d===i&&p.nodeName==="BR"&&p===i.lastChild)continue;let u=r(p);if(u)return u}return d!==i&&ko(d)&&t<=n&&d.childNodes.length===0?{node:d,offset:0}:null},a=r(i);if(a)return a;let l=s;return l?{node:l,offset:l.data.length}:i.lastChild?.nodeName==="BR"&&t<=n?{node:i,offset:Math.max(0,i.childNodes.length-1)}:{node:i,offset:i.childNodes.length}}function Ft(i){let e=[],t="",n,o=()=>{if(!t)return;let a=t.replace(/\u200B|\uFEFF/gu,"");a&&e.push(n?{text:a,marks:n}:{text:a}),t=""},s=(a,l)=>{if(!a)return;n===void 0&&l===void 0||n!==void 0&&l!==void 0&&vt.every(d=>!!n?.[d]==!!l[d])&&n.link===l.link&&n.highlight===l.highlight&&n.color===l.color&&n.mention?.id===l.mention?.id&&n.mention?.label===l.mention?.label&&n.mention?.kind===l.mention?.kind&&n.page?.id===l.page?.id&&n.page?.title===l.page?.title&&n.page?.icon===l.page?.icon||(o(),n=l),t+=a},r=(a,l)=>{if(a.nodeType===Node.TEXT_NODE){s(a.data,l);return}if(a.nodeType!==Node.ELEMENT_NODE)return;let c=a;if(c.tagName==="BR"){s(`
`,l);return}let d=Hl(c,l),p=Co(t),u=p?p[p.length-1]:e[e.length-1]?.text.slice(-1);ko(c)&&u&&u!==`
`&&s(`
`,void 0);let h=c.getAttribute("data-model-text");if(h!==null&&d?.page){s(h,d),o();return}for(let g=c.firstChild;g;g=g.nextSibling)r(g,d);let b=c.getAttribute("data-nb-mention-id")??c.getAttribute("data-mention-id"),f=c.getAttribute("data-nb-mention-label")??c.getAttribute("data-mention-label"),m=c.getAttribute("data-nb-page-id")??c.getAttribute("data-page-id");(b&&f||m)&&o()};for(let a=i.firstChild;a;a=a.nextSibling)a.nodeName==="BR"&&a===i.lastChild||r(a,void 0);return o(),O(e)}function nt(i,e,t){let n=i.firstChild;if(e.length===1&&!e[0].marks&&n instanceof HTMLSpanElement&&!n.nextSibling&&!n.hasAttributes()&&n.firstChild instanceof Text&&!n.firstChild.nextSibling){n.firstChild.data!==e[0].text&&(n.firstChild.data=e[0].text);return}let o=document.createDocumentFragment();for(let s of e){let r=document.createElement("span");r.textContent=s.text;let a=s.marks;if(a){let l=[],c=[];if(a.bold&&(l.push("nb-m-bold"),c.push("bold")),a.italic&&(l.push("nb-m-italic"),c.push("italic")),a.underline&&(l.push("nb-m-underline"),c.push("underline")),a.strike&&(l.push("nb-m-strike"),c.push("strike")),a.code&&(l.push("nb-m-code"),c.push("code")),a.link&&!a.page){let d=J(a.link);d&&(l.push("nb-m-link"),r.dataset.link=d,r.title=d)}if(a.highlight&&(r.dataset.highlight=a.highlight),a.color&&(r.dataset.textColor=a.color),a.mention&&(l.push("nb-m-mention"),r.dataset.mentionId=a.mention.id,r.dataset.mentionLabel=a.mention.label,a.mention.kind&&(r.dataset.mentionKind=a.mention.kind),r.dataset.atomicLength=String(s.text.length),r.contentEditable="false"),a.page){let d=t?.(a.page.id)??null,p=(d?.title??a.page.title??s.text).trim()||"Untitled page",u=(d?.icon??a.page.icon??"").trim();l.push("nb-m-page"),r.dataset.pageId=a.page.id,r.dataset.pageTitle=p,r.dataset.pageFallbackTitle=a.page.title,a.page.icon&&(r.dataset.pageFallbackIcon=a.page.icon),u&&(r.dataset.pageIcon=u),r.dataset.atomicLength=String(s.text.length),r.dataset.modelText=s.text,r.textContent=p,r.title=p,r.setAttribute("role","link"),r.setAttribute("aria-label",`Open page: ${p}`),r.contentEditable="false"}l.length>0&&(r.className=l.join(" ")),c.length>0&&(r.dataset.mark=c.join(" "))}o.append(r)}i.replaceChildren(o)}function ds(i,e){for(let t of i.querySelectorAll(".nb-m-page")){let n=t.dataset.pageId;if(!n)continue;let o=e?.(n)??null,s=(o?.title??t.dataset.pageFallbackTitle??t.dataset.modelText??"").trim()||"Untitled page",r=(o?.icon??t.dataset.pageFallbackIcon??"").trim();t.textContent=s,t.dataset.pageTitle=s,r?t.dataset.pageIcon=r:delete t.dataset.pageIcon,t.title=s,t.setAttribute("aria-label",`Open page: ${s}`)}}fe();var us=[{type:"text",label:"Text"},{type:"number",label:"Number"},{type:"progress",label:"Progress"},{type:"select",label:"Select"},{type:"multi-select",label:"Multi-select"},{type:"date",label:"Date"},{type:"checkbox",label:"Checkbox"},{type:"url",label:"URL"},{type:"image",label:"Image"},{type:"files",label:"Files"},{type:"people",label:"People"},{type:"formula",label:"Formula"},{type:"relation",label:"Relation"}],Ot={text:"text",number:"hash",progress:"progress",select:"tag","multi-select":"tag",date:"calendar",checkbox:"checkboxSquare",url:"link",image:"image",files:"file",people:"user",formula:"hash",relation:"link"},Do={contains:"contains",doesNotContain:"does not contain",startsWith:"starts with",endsWith:"ends with",is:"is",isNot:"is not",isEmpty:"is empty",isNotEmpty:"is not empty",equal:"equals",notEqual:"does not equal",greaterThan:"greater than",lessThan:"less than",greaterThanOrEqual:"greater than or equal",lessThanOrEqual:"less than or equal",before:"before",after:"after",isChecked:"is checked",isUnchecked:"is not checked",isAnyOf:"is any of",isNoneOf:"is none of",containsAny:"contains any of",containsAll:"contains all of",doesNotContainAny:"does not contain any of",doesNotContainAll:"does not contain all of"},ps={strong:"bold",em:"italic",u:"underline",s:"strike",code:"code"},hs="application/x-nobita-database-rows";function Ke(i){return i.type==="formula"||i.type==="relation"}function L(i,e={}){let t=document.createElement("button");if(t.type="button",i&&(t.className=i),e.icon!==void 0?t.append(Ue(e.icon)):e.text!==void 0&&(t.textContent=e.text),e.label!==void 0&&t.append(x("span",e.labelClass,e.label)),e.title&&(t.title=e.title),e.ariaLabel&&t.setAttribute("aria-label",e.ariaLabel),e.disabled!==void 0&&(t.disabled=e.disabled),e.dataset)for(let[n,o]of Object.entries(e.dataset))t.dataset[n]=o;return t}function z(i,e,t,n={}){return L(i,{...n,icon:e,title:n.title??t,ariaLabel:t})}function de(i){return x("div","nb-db-pop-title",i)}function Ae(i,e){let t=document.createElement("select");t.setAttribute("aria-label",i);for(let n of e){let o=document.createElement("option");o.value=n.value,o.textContent=n.label,n.selected&&(o.selected=!0),t.append(o)}return t}function bs(i){let e=["isEmpty","isNotEmpty"];return i==="checkbox"?["isChecked","isUnchecked","is","isNot"]:i==="number"||i==="progress"||i==="formula"?["equal","notEqual","greaterThan","lessThan","greaterThanOrEqual","lessThanOrEqual",...i==="formula"?["contains","is","isNot"]:[],...e]:i==="date"?["before","after","is","isNot",...e]:i==="select"?["is","isNot","isAnyOf","isNoneOf",...e]:i==="multi-select"?["containsAny","containsAll","doesNotContainAny","doesNotContainAll",...e]:i==="image"?["contains","doesNotContain","is","isNot",...e]:i==="files"||i==="people"?e:["contains","doesNotContain","startsWith","endsWith","is","isNot",...e]}function ea(i){return bs(i)[0]??"is"}var Zr=new Map;function Fl(i,e,t){let n=i==="percent"||i==="currency"?i:"decimal",o=`${n}|${e??""}|${n==="currency"?t:""}`,s=Zr.get(o);if(s)return s;let r=e===void 0?{}:{minimumFractionDigits:e,maximumFractionDigits:e};return n==="percent"?s=new Intl.NumberFormat(void 0,{style:"percent",useGrouping:!1,...r}):n==="currency"?s=new Intl.NumberFormat(void 0,{style:"currency",currency:t,...r}):s=new Intl.NumberFormat(void 0,{style:"decimal",useGrouping:!1,...e===void 0?{maximumFractionDigits:0}:r}),Zr.set(o,s),s}function ke(i,e){if(!i)return"";let t=Number.parseFloat(i);if(!Number.isFinite(t))return i;let n=typeof e.data?.decimal=="number"?e.data.decimal:void 0,o=n===void 0?void 0:Math.max(0,Math.min(6,Math.round(n))),s=typeof e.data?.format=="string"?e.data.format:"number",r=s==="currency"?typeof e.data?.currency=="string"?e.data.currency:"USD":"";try{return Fl(s,o,r).format(t)}catch{return t.toFixed(o??0)}}var q=(i,e)=>`${i}\0${e}`;function To(i){return`${i.type}\0${(i.options??[]).join("")}`}function Eo(i){return!!(i&&["text","number","date","url"].includes(i.type))}function $t(i,e){let t=new Set(e),n=[],o=0;for(let s of i)if(t.has(s)){let r=e[o];r!==void 0&&(n.push(r),o+=1)}else n.includes(s)||n.push(s);for(;o<e.length;){let s=e[o];s!==void 0&&n.push(s),o+=1}return n}function dn(i,e){let t=[...e];for(let o of i)t.includes(o.key)||t.push(o.key);let n=new Map(i.map(o=>[o.key,o]));return t.map(o=>{let s=n.get(o);return s?{...s,...s.manuallyCardSort?{manuallyCardSort:[...s.manuallyCardSort]}:{}}:{key:o}})}function ge(i){let e=Be(i.getRootNode());if(!e||!i.contains(e.startContainer)||!i.contains(e.endContainer))return null;let t=cn(i,e.startContainer,e.startOffset),n=cn(i,e.endContainer,e.endOffset);return{start:Math.min(t,n),end:Math.max(t,n)}}function Ie(i,e,t){let n=Math.min(e,t),o=Math.max(e,t),s=cs(i,n),r=cs(i,o);be(i.getRootNode())?.setBaseAndExtent(s.node,s.offset,r.node,r.offset)}function fs(i,e){let t=Be(i.getRootNode());if(!t?.collapsed||!i.contains(t.startContainer))return!1;let n=cn(i,t.startContainer,t.startOffset);return e==="start"?n===0:n>=cn(i,i,i.childNodes.length)}function ta(i,e,t){return i.isComposing||i.keyCode===229||!!(t&&e.has(t))}function Vt(i){if(!(i.metaKey||i.ctrlKey))return null;let e=i.key.toLowerCase();return e==="b"?"strong":e==="i"?"em":e==="u"?"u":e==="e"?"code":e==="s"&&i.shiftKey?"s":null}function Ce(i){return JSON.stringify(i??[])}function un(i,e,t){let n=e?.runs;i.dataset.runs=Ce(n),n&&n.length>0?nt(i,n,t):i.textContent=e?.text??""}function $n(i){return O(Ft(i).map(e=>({...e,text:e.text.replace(/\r?\n/gu," "),...e.marks?{marks:{...e.marks}}:{}})))}function Io(i){return i.classList.contains("nb-db-page-text")||i.dataset.multiline==="true"}function ot(i){return Io(i)?O(Ft(i)):$n(i)}function Vn(i,e,t){if(Io(i)){e.length>0?nt(i,e,t):i.replaceChildren();return}e.some(n=>n.marks)?nt(i,e,t):i.textContent=H(e)}function He(i,e){let t={...i??{}};return e?t.text=e:delete t.text,delete t.runs,t}function na(i,e,t,n=[],o){if(e.replaceChildren(),o&&e.setAttribute("aria-label",t?`${o}: ${t}`:o),!t){e.classList.add("is-empty"),e.append(x("span",void 0,i("Select…")));return}e.classList.remove("is-empty");let s=x("span","nb-db-dot"),r=["#3b82f6","#f59e0b","#10b981","#ef4444","#8b5cf6","#06b6d4"],a=n.indexOf(t),l=2166136261;for(let d of t)l^=d.charCodeAt(0),l=Math.imul(l,16777619);let c=a>=0?a:Math.abs(l);s.style.background=r[c%r.length]??"#3b82f6",e.append(s,x("span",void 0,t))}function gs(i,e,t,n){if(e.replaceChildren(),n&&e.setAttribute("aria-label",t.length>0?`${n}: ${t.join(", ")}`:n),e.classList.toggle("is-empty",t.length===0),t.length===0){e.append(x("span",void 0,i("Select…")));return}for(let o of t.slice(0,3))e.append(x("span","nb-db-chip",o));t.length>3&&e.append(x("span","nb-db-chip",`+${t.length-3}`))}function je(i){if(!i)return null;let e=i.trim();if(e.endsWith("%")&&(e=e.slice(0,-1).trim()),!e)return null;let t=Number(e);return Number.isFinite(t)?Math.max(0,Math.min(100,Math.round(t))):null}function pn(i,e,t){let n=je(e);i.setAttribute("aria-label",t),i.setAttribute("aria-valuemin","0"),i.setAttribute("aria-valuemax","100");let o=i.querySelector(".nb-db-progress-fill"),s=i.querySelector(".nb-db-progress-label");if(n===null){i.removeAttribute("aria-valuenow"),i.setAttribute("aria-valuetext","Empty"),i.dataset.value="",i.classList.add("is-empty"),o&&(o.style.width="0%"),s&&(s.textContent="");return}i.setAttribute("aria-valuenow",String(n)),i.setAttribute("aria-valuetext",`${n}%`),i.dataset.value=String(n),i.classList.remove("is-empty"),o&&(o.style.width=`${n}%`),s&&(s.textContent=`${n}%`)}function zn(i,e,t,n){if(e.replaceChildren(),e.classList.toggle("is-empty",!t),n&&e.setAttribute("aria-label",t?i("{name}: image",n):n),t){let o=x("img","nb-db-thumb");o.src=t,o.alt="",o.loading="lazy",o.draggable=!1,e.append(o);return}e.append(x("span","nb-db-image-empty",i("Add image…")))}function Mo(i,e,t,n){e.replaceChildren(),e.classList.toggle("is-empty",t.length===0);let o=t.length===0?"":t.length===1?t[0].name:i("{count} files",t.length);n&&e.setAttribute("aria-label",o?`${n}: ${o}`:n),e.append(x("span",void 0,o||i("Add file…")))}function So(i,e,t,n){e.replaceChildren(),e.classList.toggle("is-empty",t.length===0);let o=t.map(s=>s.label).join(", ");n&&e.setAttribute("aria-label",o?`${n}: ${o}`:n),e.append(x("span",void 0,o||i("Add people…")))}function oa(i,e,t){if(["files","people","formula","relation"].includes(t))return null;let n=se(i,e);if(t==="checkbox")return{checked:/^(true|1|yes|✓)$/iu.test(n.trim())};if(t==="multi-select"){let o=n.split(/[,;]/u).map(s=>s.trim()).filter(Boolean);return o.length>0?{values:o}:{}}if(t==="progress"){let o=je(n);return o===null?{}:{text:String(o)}}if(t==="image"){let o=oe(n);return o?{text:o}:{}}return n?{text:n}:{}}function hn(i,e,t){let n={...e??{}};if(i.type==="checkbox")return t==="true"?n.checked=!0:delete n.checked,n;if(i.type==="multi-select")return t?n.values=[t]:delete n.values,n;if(delete n.runs,i.type==="progress"){let o=je(t);return o!==null?n.text=String(o):delete n.text,n}return t?n.text=t:delete n.text,n}function Un(i){return i.type==="checkbox"?{columnId:i.id,operator:"isChecked"}:i.type==="select"?{columnId:i.id,operator:"is",value:i.options?.[0]??""}:i.type==="multi-select"?{columnId:i.id,operator:"containsAny",value:i.options?.[0]??""}:i.type==="number"||i.type==="progress"||i.type==="formula"?{columnId:i.id,operator:"equal",value:""}:i.type==="image"?{columnId:i.id,operator:"isNotEmpty"}:i.type==="date"?{columnId:i.id,operator:"is",value:""}:{columnId:i.id,operator:"contains",value:""}}function ia(i,e){let t=[];for(let n of i.conditions)if(n.type==="group"){let o=ia(n,e);o.conditions.length>0&&t.push(o)}else n.columnId!==e&&t.push(n);return{...i,conditions:t}}function ms(i,e){let t=i.filters.filter(b=>b.columnId!==e),n=i.filter?ia(i.filter,e):void 0,o=i.groupBy&&i.groupBy!==e?i.groupBy:void 0,s=i.groupBy===e,r=(i.sorts??(i.sort?[i.sort]:[])).filter(b=>b.columnId!==e),a=i.sort&&i.sort.columnId!==e?i.sort:void 0,l=(i.hiddenColumns??[]).filter(b=>b!==e),c={...i.stats??{}};delete c[e];let d=i.columns?.filter(b=>b.id!==e),p=i.header?{...i.header.titleColumnId===e?{}:{titleColumnId:i.header.titleColumnId},...i.header.iconColumnId===e?{}:{iconColumnId:i.header.iconColumnId}}:void 0,{coverColumnId:u,...h}=i;return{...h,filters:t,...n?{filter:n}:{},...o?{groupBy:o}:s?{groupProperties:[]}:{},...s?{hideEmptyGroups:!1}:{},...r.length>0?{sorts:r}:{},...a?{sort:a}:{},...d?{columns:d}:{},...l.length>0?{hiddenColumns:l}:{},...Object.keys(c).length>0?{stats:c}:{},...p&&Object.keys(p).length>0?{header:p}:{},...u&&u!==e?{coverColumnId:u}:{}}}function xs(i,e){if(e.size===0)return[...i];let t=!1,n=i.map(o=>{if(!o.groupProperties?.length)return o;let s=!1,r=o.groupProperties.map(a=>{if(!a.manuallyCardSort?.length)return a;let l=a.manuallyCardSort.filter(p=>!e.has(p));if(l.length===a.manuallyCardSort.length)return a;s=!0;let{manuallyCardSort:c,...d}=a;return l.length>0?{...d,manuallyCardSort:l}:d});return s?(t=!0,{...o,groupProperties:r}):o});return t?n:[...i]}function Lo(i,e,t,n,o,s,r){i.type="text",i.inputMode="decimal",i.value=ke(o(e.id,t.id)?.text??"",t),i.addEventListener("input",()=>{let a=i.value.replace(/[^0-9eE+.-]/gu,"");s(e.id,t.id,He(o(e.id,t.id),a),`db:${e.id}:${t.id}`)},{signal:n}),i.addEventListener("focus",()=>{r?.(),i.value=o(e.id,t.id)?.text??"",i.select()},{signal:n}),i.addEventListener("blur",()=>{i.value=ke(o(e.id,t.id)?.text??"",t)},{signal:n})}Z();Z();fe();function yt(i,e){return{left:i,right:i,top:e,bottom:e}}function it(i,e,t={}){let n=i.offsetWidth,o=i.offsetHeight,s=t.marginX??t.margin??8,r=t.marginY??t.margin??8,a=t.gap??6,l=t.align??"start",c=t.side??"below",d=t.fallback??"flip",p=l==="center"?e.left+(e.right-e.left)/2-n/2:e.left;p=Math.max(s,Math.min(p,window.innerWidth-n-s));let u;if(c==="above")u=e.top-o-a,u<r&&(u=e.bottom+a);else if(u=e.bottom+a,u+o>window.innerHeight-r){let h=e.top-o-a;u=d==="clamp"&&h<r?Math.max(r,window.innerHeight-o-r):Math.max(r,h)}i.style.left=`${Math.round(p)}px`,i.style.top=`${Math.round(u)}px`}function zt(i){let e=i.pointerTarget??window,t=[],n=o=>{let s=o.composedPath();s.includes(i.element)||i.trigger&&s.includes(i.trigger)||i.onDismiss()};if(e.addEventListener("pointerdown",n,!0),t.push(()=>e.removeEventListener("pointerdown",n,!0)),i.scroll){let o=s=>{!i.dismissOnInsideScroll&&s.composedPath().includes(i.element)||i.onDismiss()};window.addEventListener("scroll",o,{capture:!0,passive:!0}),t.push(()=>window.removeEventListener("scroll",o,{capture:!0}))}if(i.resize){let o=()=>i.onDismiss();window.addEventListener("resize",o),t.push(()=>window.removeEventListener("resize",o))}if(i.escape!==!1){let o=s=>{s.key==="Escape"&&(s.preventDefault(),s.stopPropagation(),i.onDismiss())};window.addEventListener("keydown",o,!0),t.push(()=>window.removeEventListener("keydown",o,!0))}return()=>{for(let o of t)o()}}function _e(i,e,t,n){if(i.aborted)return;let o=new AbortController,{signal:s}=o;i.addEventListener("abort",()=>{n?.(),o.abort()},{once:!0,signal:s}),window.addEventListener("pointermove",e,{signal:s});let r=a=>{o.abort(),t(a)};window.addEventListener("pointerup",r,{signal:s}),window.addEventListener("pointercancel",r,{signal:s})}function Ro(i){let e=document.createElement("div");e.className=i.className,e.append(i.content),i.host.append(e);let t=i.anchor instanceof Element?i.anchor.getBoundingClientRect():i.anchor;it(e,t,i.place);let n=zt({element:e,onDismiss:i.onDismiss,...i.dismiss});return{element:e,cleanup:n}}Z();function Bo(i){let e=i.replace(/\r\n?/gu,`
`),t=[],n=[],o="",s=!1,r=!1;for(let a=0;a<e.length;a+=1){let l=e[a];if(s){l==='"'&&e[a+1]==='"'?(o+='"',r=!0,a+=1):l==='"'?s=!1:(o+=l,r=!0);continue}l==='"'&&o===""?(s=!0,r=!0):l==="	"?(n.push(o),o="",r=!1):l===`
`?(n.push(o),t.push(n),n=[],o="",r=!1):(o+=l,r=!0)}return(r||n.length>0)&&(n.push(o),t.push(n)),t}Z();fe();var Po=class{#e;#n=null;#o=null;constructor(e){this.#e=e}isEditingGroupTitle(e){return!!(this.#n&&e.type==="board"&&e.groupBy===this.#n.columnId)}destroy(){this.#o!==null&&(window.clearTimeout(this.#o),this.#o=null),this.#n=null}render(e){let t=this.#e.getReadonly(),n=this.#e.getData(),o=this.#e.getContentSignal(),s=x("div","nb-db-board"),r=this.#e.groupsFor(e).filter(c=>!c.hidden),a=this.#e.visibleColumns(e),l=this.#e.titleColumn(e)??a[0];for(let c of r){let d=x("section","nb-db-board-column");d.dataset.group=c.key,!t&&e.groupBy&&(d.addEventListener("dragover",y=>{y.preventDefault(),d.classList.add("is-drop-target")},{signal:o}),d.addEventListener("dragleave",y=>{d.contains(y.relatedTarget)||d.classList.remove("is-drop-target")},{signal:o}),d.addEventListener("drop",y=>{if(y.preventDefault(),this.clearDropIndicators(),y.dataTransfer?.getData("text/nobita-db")!==this.#e.instanceId)return;let k=y.dataTransfer?.getData("text/nobita-row");k&&this.moveCard(k,c.key,void 0,!1,y.dataTransfer?.getData("text/nobita-group"))},{signal:o}));let p=x("div","nb-db-board-heading"),u=x("div","nb-db-board-group-title"),h=e.groupBy?n.columns.find(y=>y.id===e.groupBy):void 0,b=re(h?Ot[h.type]??"text":"database","nb-db-board-group-icon"),f=x("span","nb-db-board-group-label",c.label),m=x("span","nb-db-board-count",String(c.rows.length));if(u.append(b,f,m),p.append(u),!t){let y=x("div","nb-db-board-group-ops"),k=z("nb-db-board-group-op","plus",this.#e.t("Add card"));k.addEventListener("click",C=>{C.stopPropagation(),this.addCard(e,e.groupBy?c.key:void 0,"start")},{signal:o});let w=z("nb-db-board-group-op","more",this.#e.t("Group actions"));w.addEventListener("click",C=>{C.stopPropagation(),this.openGroupMenu(w,e,c.key,c.rows)},{signal:o}),y.append(k,w),p.append(y)}d.append(p);let g=x("div","nb-db-board-cards");for(let y of c.rows)g.append(this.#s(y,l,e,a));if(c.rows.length===0&&g.append(x("div","nb-db-board-empty",this.#e.t("No cards"))),!t){let y=L("nb-db-board-add",{icon:"plus",label:this.#e.t("Add")});y.addEventListener("click",()=>{this.addCard(e,e.groupBy?c.key:void 0,"end")},{signal:o}),g.append(y)}d.append(g),s.append(d)}return s}clearDropIndicators(){let e=this.#e.getScrollElement()??this.#e.rootElement;for(let t of e.querySelectorAll(".is-drop-target, .is-drop-before, .is-drop-after"))t.classList.remove("is-drop-target","is-drop-before","is-drop-after")}#i(e,t){let n=t.coverColumnId;return!n||!this.#e.getData().columns.some(o=>o.id===n&&o.type==="image")?null:this.#e.mediaUrl(e.cells[n]?.text,"image")}#t(e){let t=x("div","nb-db-card-cover"),n=document.createElement("img");return n.src=e,n.alt="",n.loading="lazy",n.draggable=!1,t.append(n),t}#s(e,t,n,o){let s=this.#e.getReadonly(),r=this.#e.getContentSignal(),a=x("article","nb-db-card");a.dataset.rowId=e.id,!s&&n.groupBy&&(a.draggable=!0,a.addEventListener("dragstart",b=>{b.dataTransfer?.setData("text/nobita-db",this.#e.instanceId),b.dataTransfer?.setData("text/nobita-row",e.id),b.dataTransfer?.setData("text/nobita-group",a.closest(".nb-db-board-column")?.dataset.group??""),b.dataTransfer?.setData("text/plain",e.id),a.classList.add("is-dragging")},{signal:r}),a.addEventListener("dragend",()=>{a.classList.remove("is-dragging"),this.clearDropIndicators()},{signal:r}),a.addEventListener("dragover",b=>{b.preventDefault(),b.stopPropagation();let f=a.getBoundingClientRect(),m=b.clientY<f.top+f.height/2;a.classList.toggle("is-drop-before",m),a.classList.toggle("is-drop-after",!m)},{signal:r}),a.addEventListener("dragleave",b=>{a.contains(b.relatedTarget)||a.classList.remove("is-drop-before","is-drop-after")},{signal:r}),a.addEventListener("drop",b=>{if(b.preventDefault(),b.stopPropagation(),this.clearDropIndicators(),b.dataTransfer?.getData("text/nobita-db")!==this.#e.instanceId)return;let f=b.dataTransfer?.getData("text/nobita-row");if(!f||f===e.id)return;let m=a.getBoundingClientRect(),g=b.clientY<m.top+m.height/2,y=a.closest(".nb-db-board-column")?.dataset.group;y!==void 0&&this.moveCard(f,y,e.id,g,b.dataTransfer?.getData("text/nobita-group"))},{signal:r})),a.addEventListener("click",b=>{b.target.closest(".nb-db-card-title, .nb-db-card-ops")||this.#e.openDetailPanel(e.id)},{signal:r}),a.addEventListener("contextmenu",b=>{s||b.shiftKey||(b.preventDefault(),b.stopPropagation(),this.#e.openRowPopover(e.id,yt(b.clientX,b.clientY)))},{signal:r});let l=this.#i(e,n);l&&(a.classList.add("has-cover"),a.append(this.#t(l)));let c=x("div","nb-db-card-title"),d=t?e.cells[t.id]:void 0,p=t?t.type==="number"?ke(d?.text??"",t):me(d,t.type):"",u=t!==void 0&&!s&&(t.type==="text"||t.type==="number"||t.type==="date"||t.type==="url");if(c.dataset.placeholder=this.#e.t("Untitled"),c.textContent=p||(u?"":this.#e.t("Untitled")),t&&u){c.contentEditable="true",c.spellcheck=!1,c.setAttribute("role","textbox"),c.setAttribute("aria-label",t.name),c.addEventListener("focus",()=>{this.#o!==null&&(window.clearTimeout(this.#o),this.#o=null),t.type==="number"&&(c.textContent=this.#e.currentCell(e.id,t.id)?.text??"",Pe(c,"end")),n.groupBy===t.id&&(this.#n={rowId:e.id,columnId:t.id})},{signal:r}),c.addEventListener("blur",()=>{let m=this.#n;m?.rowId===e.id&&m.columnId===t.id?(this.#n=null,this.#o!==null&&window.clearTimeout(this.#o),this.#o=window.setTimeout(()=>{this.#o=null,this.#e.render()},0)):t.type==="number"&&(c.textContent=ke(this.#e.currentCell(e.id,t.id)?.text??"",t))},{signal:r});let b=m=>{let g=m.replace(/\r?\n/gu," ");return t.type==="number"?g.replace(/[^0-9eE+.-]/gu,""):g},f=()=>{let m=b(c.textContent??""),g=this.#e.currentCell(e.id,t.id);(g?.text??"")!==m&&this.#e.commitCell(e.id,t.id,He(g,m),`db:${e.id}:${t.id}`)};this.#e.richText.attachCompositionHandlers(c,f,r),c.addEventListener("input",m=>{this.#e.richText.isComposing(c)||m.isComposing||f()},{signal:r}),c.addEventListener("keydown",m=>{this.#e.richText.isComposingKey(m,c)||ze(m,g=>this.#e.history(g))||m.key==="Enter"&&(m.preventDefault(),c.blur())},{signal:r}),c.addEventListener("paste",m=>{m.preventDefault();let g=b(m.clipboardData?.getData("text/plain")??"");g&&this.#e.richText.pastePlainText(c,g)},{signal:r})}a.append(c);let h=this.#a(e,t,n,o);if(h&&a.append(h),!s){let b=x("div","nb-db-card-ops"),f=z("nb-db-card-op","expand",this.#e.t("Open record"));f.addEventListener("click",g=>{g.stopPropagation(),this.#e.openDetailPanel(e.id)},{signal:r});let m=z("nb-db-card-op","more",this.#e.t("Card actions"));m.addEventListener("click",g=>{g.stopPropagation(),this.#e.openRowPopover(e.id,m)},{signal:r}),b.append(f,m),a.append(b)}return a}#a(e,t,n,o){let s=x("div","nb-db-card-fields");for(let r of o){if(r.id===t?.id||r.id===n.groupBy||r.id===n.coverColumnId&&r.type==="image")continue;if(r.type==="progress"){let d=je(e.cells[r.id]?.text);if(d===null)continue;let p=x("span","nb-db-card-field nb-db-card-progress");p.title=`${r.name}: ${d}%`;let u=x("span","nb-db-mini-bar"),h=document.createElement("span");h.style.width=`${d}%`,u.append(h),p.append(u,x("span",void 0,`${d}%`)),s.append(p);continue}if(r.type==="image"){let d=this.#e.mediaUrl(e.cells[r.id]?.text,"image");if(!d)continue;let p=x("span","nb-db-card-field nb-db-card-image");p.title=r.name;let u=x("img","nb-db-card-thumb");u.src=d,u.alt="",u.loading="lazy",u.draggable=!1,p.append(u,x("span",void 0,r.name)),s.append(p);continue}let a=r.type==="number"?ke(e.cells[r.id]?.text??"",r):me(e.cells[r.id],r.type);if(!a)continue;let l=x("span","nb-db-card-field");l.title=`${r.name}: ${a}`;let c=re(Ot[r.type]??"text","nb-db-card-field-icon");l.append(c,x("span",void 0,a)),s.append(l)}return s.childElementCount>0?s:null}syncValues(e=!1){let t=this.#e.activeView();if(t.type!=="board")return;let n=this.#e.getData(),s=this.#e.rootElement.getRootNode().activeElement,r=this.#e.visibleColumns(t),a=this.#e.titleColumn(t)??r[0],l=new Map(n.rows.map(u=>[u.id,u])),c=this.#e.getSyncedData(),d=c!==null&&c.columns===n.columns,p=!e&&c?new Map(c.rows.map(u=>[u.id,u])):null;for(let u of this.#e.rootElement.querySelectorAll(".nb-db-card[data-row-id]")){let h=u.dataset.rowId;if(!h)continue;let b=l.get(h);if(!b||!e&&d&&p?.get(h)===b)continue;let f=this.#i(b,t),m=u.querySelector(".nb-db-card-cover");if(f)if(m){let w=m.querySelector("img");w&&w.getAttribute("src")!==f&&(w.src=f)}else u.prepend(this.#t(f)),u.classList.add("has-cover");else m&&(m.remove(),u.classList.remove("has-cover"));let g=u.querySelector(".nb-db-card-title");if(g&&!this.#e.richText.isComposing(g)&&(e||s!==g)){let w=a?b.cells[a.id]?.text??"":"",C=s===g,v=(a?a.type==="number"?C?w:ke(w,a):me(b.cells[a.id],a.type):"")||(g.contentEditable==="true"?"":this.#e.t("Untitled"));g.textContent!==v&&(g.textContent=v)}let y=u.querySelector(".nb-db-card-fields"),k=this.#a(b,a,t,r);y&&k?y.replaceWith(k):y?y.remove():k&&u.append(k)}}addCard(e,t,n){if(this.#e.getReadonly())return;let o=this.#e.getData(),s=this.#e.activeView().id,r=we(),a=e.groupBy?o.columns.find(d=>d.id===e.groupBy):void 0;a&&t!==void 0&&(r.cells[a.id]=hn(a,void 0,t));let l=[...o.rows,r],c=this.#e.views();if(a&&t!==void 0&&Me(e).length===0){let d=this.#e.groupsFor(e),u=d.find(m=>m.key===t)?.rows.map(m=>m.id)??[],h=n==="start"?[r.id,...u]:[...u,r.id],f=dn(e.groupProperties??[],d.map(m=>m.key)).map(m=>m.key===t?{...m,manuallyCardSort:$t(m.manuallyCardSort??[],h)}:m);c=c.map(m=>m.id===s?{...m,groupProperties:f}:m)}this.#e.setPendingBoardFocus(r.id),this.#e.commit({...o,rows:l,views:c,activeViewId:s})}openGroupMenu(e,t,n,o){let s=x("div","nb-db-pop-actions nb-db-board-group-menu"),r=L(void 0,{text:this.#e.t("Add card")});r.addEventListener("click",()=>{this.#e.closePopover(),this.addCard(t,t.groupBy?n:void 0,"end")});let a=L("danger",{text:this.#e.t("Delete cards")});a.addEventListener("click",()=>{this.#e.closePopover();let l=new Set(o.map(c=>c.id));for(let c of l)this.#e.clearSelectedRow(c);this.#e.commitDeletedRows(l)}),s.append(r,a),this.#e.showPopover(e,s)}moveCard(e,t,n,o=!1,s){let r=this.#e.activeView(),a=this.#e.getData();if(r.type!=="board"||!r.groupBy)return;let l=a.columns.find(C=>C.id===r.groupBy),c=a.rows.find(C=>C.id===e);if(!l||!c)return;let d=this.#e.groupsFor(r),p=(s!==void 0?d.find(C=>C.key===s):void 0)??d.find(C=>C.rows.some(E=>E.id===e));if(!p)return;let u=Me(r).length>0,h=p.key===t;if(h&&u||h&&n===e)return;let b=(d.find(C=>C.key===t)?.rows??[]).map(C=>C.id);if(b=b.filter(C=>C!==e),n){let C=b.indexOf(n);C>=0?b.splice(o?C:C+1,0,e):b.push(e)}else b.push(e);let f=p.rows.map(C=>C.id).filter(C=>C!==e),m=a.rows;if(!h){if(Ke(l))return;let C={...c.cells},E;if(l.type==="multi-select"){let v=c.cells[l.id]??{};if(E={...v},!t)delete E.values;else{let I=v.values??[],D=p.key?I.filter(T=>T!==p.key):[...I];D.includes(t)||D.push(t),E.values=D}}else E=hn(l,c.cells[l.id],t);Object.keys(E).length>0?C[l.id]=E:delete C[l.id],m=m.map(v=>v.id===e?{...v,cells:C}:v)}let g=this.#e.views();if(!u){let E=dn(r.groupProperties??[],d.map(v=>v.key)).map(v=>v.key===t?{...v,manuallyCardSort:$t((v.manuallyCardSort??[]).filter(I=>I!==e),b)}:!h&&v.key===p.key?{...v,manuallyCardSort:$t((v.manuallyCardSort??[]).filter(I=>I!==e),f)}:v);g=g.map(v=>v.id===r.id?{...v,groupProperties:E}:v)}let{view:y,sort:k,...w}=a;this.#e.commit({...w,rows:m,views:g,activeViewId:r.id})}};Z();fe();var Ao=class{#e;#n=null;#o=null;#i=null;#t=new AbortController;constructor(e){this.#e=e}get element(){return this.#n}get rowId(){return this.#o}destroy(){this.close({restoreFocus:!1})}close(e={}){let{restoreFocus:t=!0,keepTrigger:n=!1}=e;if(this.#e.richText.hideToolbar(),this.#e.richText.clearPendingMarks(),this.#n?.remove(),this.#n=null,this.#o=null,this.#t.abort(),this.#t=new AbortController,n)return;let o=this.#i;this.#i=null,t&&o?.isConnected&&o.focus()}#s(e){let t=e.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [contenteditable="true"], [tabindex]:not([tabindex="-1"])'),n=[];for(let o of t){if(o.hasAttribute("hidden")||o.getAttribute("aria-hidden")==="true")continue;let s=getComputedStyle(o);s.display==="none"||s.visibility==="hidden"||o.getClientRects().length!==0&&n.push(o)}return n}open(e){let t=this.#e.getData(),n=this.#e.getReadonly(),o=t.rows.find(w=>w.id===e);if(!o)return;let s=this.#e.rootElement.getRootNode();if(!(this.#n!==null)){let w=s.activeElement??this.#e.rootElement.ownerDocument.activeElement;this.#i=w instanceof HTMLElement?w:null}this.close({restoreFocus:!1,keepTrigger:!0}),this.#o=e;let a=this.#e.activeView(),l=this.#e.titleColumn(a),c=x("div","nb-db-detail-backdrop");c.dataset.recordOwner=this.#e.databaseId,c.dataset.rowId=o.id;let d=x("section","nb-db-detail");d.setAttribute("role","dialog"),d.setAttribute("aria-modal","true"),d.setAttribute("aria-label",this.#e.t("Record page"));let p=x("div","nb-db-detail-bar"),u=x("div","nb-db-detail-nav"),h=w=>{let C=this.#e.navigationRows(this.#e.activeView()),E=C.findIndex(I=>I.id===this.#o),v=C[E+w];v&&this.open(v.id)},b=z("nb-db-detail-navbtn","arrowUp",this.#e.t("Previous record"),{dataset:{nav:"prev"}});b.addEventListener("click",()=>h(-1));let f=z("nb-db-detail-navbtn","arrowDown",this.#e.t("Next record"),{dataset:{nav:"next"}});f.addEventListener("click",()=>h(1)),this.#p(b,f,e),u.append(b,f);let m=z("nb-db-detail-close","x",this.#e.t("Close record page"));m.addEventListener("click",()=>this.close()),p.append(u,m),d.append(p);let g=this.#a(o,l);d.append(g);let y=x("div","nb-db-detail-fields");for(let w of this.#e.visibleColumns(a))w.id===l?.id&&Eo(l)||y.append(this.#b(o,w));d.append(y);let k=L("nb-db-detail-add",{icon:"plus",label:this.#e.t("Add Property"),disabled:n});k.addEventListener("click",()=>this.#e.openAddPropertyMenu(k)),d.append(k),d.append(this.#u(o)),d.addEventListener("keydown",w=>{if(w.key!=="Tab")return;let C=this.#s(d);if(C.length===0){w.preventDefault();return}let E=s.activeElement,v=E?C.indexOf(E):-1;if(w.preventDefault(),w.shiftKey){let I=v<=0?C.length-1:v-1;C[I]?.focus()}else{let I=v<0||v>=C.length-1?0:v+1;C[I]?.focus()}},{signal:this.#t.signal}),d.addEventListener("click",w=>{let E=w.target?.closest("[data-link]");if(E&&(w.metaKey||w.ctrlKey)){let v=J(E.dataset.link);v&&!v.startsWith("#page-")&&!v.startsWith("#block-")&&(w.preventDefault(),window.open(v,"_blank","noopener,noreferrer"))}},{signal:this.#t.signal}),c.append(d),c.addEventListener("pointerdown",w=>{w.target===c&&this.close()}),c.addEventListener("keydown",w=>{ze(w,C=>this.#e.history(C),!0)||w.key==="Escape"&&(w.preventDefault(),w.stopPropagation(),this.close())}),(s.querySelector(".nb-overlay")??s).append(c),this.#n=c,n?m.focus():(g.focus(),g.select())}#a(e,t){let n=this.#e.getReadonly(),o=x("input","nb-db-detail-title");return o.value=t?t.type==="number"?ke(e.cells[t.id]?.text??"",t):se(e.cells[t.id],t.type):"",o.placeholder=this.#e.t("Untitled"),o.setAttribute("aria-label",this.#e.t("Record title")),o.disabled=n,t&&(o.dataset.columnId=t.id),Eo(t)?(o.addEventListener("input",()=>{if(!t)return;let s=t.type==="number"?o.value.replace(/[^0-9eE+.-]/gu,""):o.value,r=this.#e.currentCell(e.id,t.id);(r?.text??"")!==s&&this.#e.commitCell(e.id,t.id,He(r,s),`db:${e.id}:${t.id}`)},{signal:this.#t.signal}),t?.type==="number"&&(o.addEventListener("focus",()=>{o.value=this.#e.currentCell(e.id,t.id)?.text??"",o.select()},{signal:this.#t.signal}),o.addEventListener("blur",()=>{o.value=ke(this.#e.currentCell(e.id,t.id)?.text??"",t)},{signal:this.#t.signal}))):(o.readOnly=!0,o.dataset.readonly="true"),o}#u(e){let t=this.#e.getReadonly(),n=x("section","nb-db-detail-page"),o=x("div","nb-db-detail-page-head"),s=re("page");o.append(s,x("span",void 0,this.#e.t("Page")));let r=x("div","nb-db-page-text nb-db-rich-text");if(r.contentEditable=t?"false":"true",r.spellcheck=!1,r.dataset.placeholder=this.#e.t("Write about this record…"),r.setAttribute("role","textbox"),r.setAttribute("aria-label",this.#e.t("Record page body")),this.#l(r,e),!t){let a=()=>{let l=O(Ft(r));r.dataset.runs=Ce(l),this.#e.commitRowPage(e.id,l,`db:${e.id}:page`)};this.#e.richText.attachCompositionHandlers(r,a,this.#t.signal,!0),r.addEventListener("input",l=>{this.#e.richText.isComposing(r)||l.isComposing||a()},{signal:this.#t.signal}),this.#e.richText.attachRichTextHandlers(r,this.#t.signal),r.addEventListener("paste",l=>{l.preventDefault(),l.stopPropagation();let c=(l.clipboardData?.getData("text/plain")??"").replace(/\r\n?/gu,`
`);c&&this.#e.richText.pasteIntoRichText(r,c)},{signal:this.#t.signal}),r.addEventListener("keydown",l=>{if(this.#e.richText.isComposingKey(l,r))return;let c=Vt(l);c&&(l.preventDefault(),this.#e.richText.toggleInlineTag(c))},{signal:this.#t.signal})}return n.append(o,r),n}#l(e,t){let n=t.page?.content??[];e.dataset.runs=Ce(n),n.length>0?nt(e,n,this.#e.resolvePage):e.replaceChildren()}#r(e,t,n){t.type==="files"?Mo(this.#e.t,e,n?.files??[],t.name):t.type==="people"?So(this.#e.t,e,n?.people??[],t.name):Ke(t)?e.textContent=me(n,t.type):t.type==="image"&&zn(this.#e.t,e,this.#e.mediaUrl(n?.text,"image"),t.name)}#d(e,t){let n=ge(e);n&&Ie(e,Math.min(n.start,t),Math.min(n.end,t))}#c(e,t,n){let o=t.type==="multi-select"?new Set(n?.values??[]):new Set(n?.text?[n.text]:[]),s=new Set(Array.from(e.options).map(a=>a.value)),r=(a,l)=>{if(s.has(a))return;let c=document.createElement("option");c.value=a,c.textContent=l,e.append(c),s.add(a)};e.options.length===0&&r("",this.#e.t("Empty"));for(let a of t.options??[])r(a,a);for(let a of o)a&&r(a,a);for(let a of e.options)a.value&&(a.selected=o.has(a.value))}#b(e,t){let n=this.#e.getReadonly(),o=x(t.type==="text"?"div":"label","nb-db-detail-field");o.dataset.columnId=t.id,o.dataset.schema=To(t);let s=x("span","nb-db-detail-field-name"),r=re(Ot[t.type]??"text","nb-db-detail-field-icon");s.append(r,x("span",void 0,t.name)),o.append(s);let a=e.cells[t.id];if(t.type==="checkbox"){let c=L("nb-db-check nb-db-detail-check",{icon:"check",disabled:n});return c.setAttribute("role","checkbox"),c.setAttribute("aria-checked",String(!!a?.checked)),c.addEventListener("click",()=>{let d=c.getAttribute("aria-checked")!=="true";c.setAttribute("aria-checked",String(d)),this.#e.commitCell(e.id,t.id,{...a??{},checked:d},`db:${e.id}:${t.id}`)},{signal:this.#t.signal}),o.append(c),o}if(t.type==="select"||t.type==="multi-select"){let c=x("select","nb-db-detail-input");return c.disabled=n,c.multiple=t.type==="multi-select",this.#c(c,t,a),c.addEventListener("change",()=>{let d=Array.from(c.selectedOptions).map(u=>u.value).filter(Boolean),p=t.type==="multi-select"?{...d.length>0?{values:d}:{}}:{...d[0]?{text:d[0]}:{}};this.#e.commitCell(e.id,t.id,p,`db:${e.id}:${t.id}`)},{signal:this.#t.signal}),o.append(c),o}if(t.type==="number"||t.type==="date"||t.type==="url"){let c=x("input","nb-db-detail-input");return c.disabled=n,t.type==="number"?Lo(c,e,t,this.#t.signal,(d,p)=>this.#e.currentCell(d,p),(d,p,u,h)=>this.#e.commitCell(d,p,u,h)):(c.type="text",c.value=a?.text??"",c.addEventListener("input",()=>{this.#e.commitCell(e.id,t.id,He(this.#e.currentCell(e.id,t.id),c.value),`db:${e.id}:${t.id}`)},{signal:this.#t.signal})),o.append(c),o}if(t.type==="progress"){let c=je(a?.text),d=x("div","nb-db-detail-progress"),p=x("input","nb-db-detail-range");p.type="range",p.min="0",p.max="100",p.step="1",p.disabled=n,p.setAttribute("aria-label",t.name),p.value=String(c??0);let u=x("span","nb-db-detail-progress-val",c===null?"—":`${c}%`);return p.addEventListener("input",()=>{u.textContent=`${p.value}%`,this.#e.commitCell(e.id,t.id,{text:p.value},`db:${e.id}:${t.id}`)},{signal:this.#t.signal}),d.append(p,u),o.append(d),o}if(t.type==="image"){let c=L("nb-db-detail-picker nb-db-detail-image",{disabled:n});return zn(this.#e.t,c,this.#e.mediaUrl(a?.text,"image"),t.name),c.addEventListener("click",()=>this.#e.openImagePopover(t.id,e.id,c),{signal:this.#t.signal}),o.append(c),o}if(["formula","relation","files","people"].includes(t.type)){let c=L("nb-db-select nb-db-multi nb-db-detail-picker",{disabled:n});return this.#r(c,t,a),c.addEventListener("click",()=>{Ke(t)?this.#e.openComputed(t.id,c,t.relation?e.id:void 0):t.type==="files"?this.#e.openFilesPopover(t.id,e.id,c):this.#e.openPeoplePopover(t.id,e.id,c)},{signal:this.#t.signal}),o.append(c),o}let l=x("div","nb-db-detail-input nb-db-detail-text nb-db-rich-text");if(l.contentEditable=n?"false":"true",l.spellcheck=!1,l.dataset.richText="true",l.setAttribute("role","textbox"),l.setAttribute("aria-label",t.name),l.setAttribute("aria-multiline","false"),un(l,a,this.#e.resolvePage),!n){let c=()=>{let d=$n(l);l.dataset.runs=Ce(d.some(p=>p.marks)?d:void 0),this.#e.commitTextRuns(e.id,t.id,d,`db:${e.id}:${t.id}`)};this.#e.richText.attachCompositionHandlers(l,c,this.#t.signal,!0),l.addEventListener("input",d=>{this.#e.richText.isComposing(l)||d.isComposing||c()},{signal:this.#t.signal}),this.#e.richText.attachRichTextHandlers(l,this.#t.signal),l.addEventListener("paste",d=>{d.preventDefault(),d.stopPropagation();let p=(d.clipboardData?.getData("text/plain")??"").replace(/\r?\n/gu," ");p&&this.#e.richText.pasteIntoRichText(l,p)},{signal:this.#t.signal}),l.addEventListener("keydown",d=>{if(this.#e.richText.isComposingKey(d,l))return;if(d.key==="Enter"){d.preventDefault(),l.blur();return}let p=Vt(d);p&&(d.preventDefault(),this.#e.richText.toggleInlineTag(p))},{signal:this.#t.signal})}return o.append(l),o}sync(){let e=this.#n,t=this.#o;if(!e||!t)return;let n=this.#e.getData(),o=n.rows.find(u=>u.id===t);if(!o)return;let s=e.querySelector('.nb-db-detail-navbtn[data-nav="prev"]'),r=e.querySelector('.nb-db-detail-navbtn[data-nav="next"]');s&&r&&this.#p(s,r,t);let a=e.querySelector(".nb-db-page-text");if(a&&!this.#e.richText.isComposing(a)){let u=this.#e.rootElement.getRootNode(),h=Ce(o.page?.content??[]);if(a.dataset.runs!==h){let b=u.activeElement===a;this.#l(a,o),b&&Pe(a,"end")}}let l=this.#e.activeView(),c=this.#e.titleColumn(l),d=e.querySelector(".nb-db-detail-fields");if(d){let u=this.#e.visibleColumns(l).filter(m=>!(m.id===c?.id&&Eo(c))),h=[...d.querySelectorAll(".nb-db-detail-field")],b=h.map(m=>`${m.dataset.columnId??""}\0${m.dataset.schema??""}`),f=u.map(m=>`${m.id}\0${To(m)}`);if(b.length!==f.length||b.some((m,g)=>m!==f[g])){let m=new Map(h.map(y=>[y.dataset.columnId??"",y])),g=new Set(u.map(y=>y.id));for(let y of h)g.has(y.dataset.columnId??"")||y.remove();for(let y of u){let k=To(y),w=m.get(y.id);w?.dataset.schema!==k&&(w?.remove(),w=this.#b(o,y)),d.append(w)}}}let p=e.querySelector(".nb-db-detail-title");if(p){if(p.dataset.columnId!==(c?.id??"")){let b=p.matches(":focus"),f=this.#a(o,c);if(p.replaceWith(f),b){f.focus();let m=f.value.length;f.setSelectionRange(m,m)}p=f}let u=p,h=u.dataset.columnId?n.columns.find(b=>b.id===u.dataset.columnId):void 0;if(h){let b=o.cells[h.id],f=h.type==="number"?b?.text??"":se(b,h.type),m=h.type==="number"?ke(f,h):f;this.#k(u,f,m)}}for(let u of e.querySelectorAll(".nb-db-detail-field[data-column-id]")){let h=n.columns.find(C=>C.id===u.dataset.columnId);if(!h)continue;let b=o.cells[h.id],f=u.querySelector('button[role="checkbox"]');if(f){f.setAttribute("aria-checked",String(!!b?.checked));continue}if(h.type==="progress"){let C=u.querySelector(".nb-db-detail-range"),E=u.querySelector(".nb-db-detail-progress-val"),v=je(b?.text);if(C){let I=String(v??0);C.value!==I&&(C.value=I)}E&&(E.textContent=v===null?"—":`${v}%`);continue}let m=u.querySelector("button.nb-db-detail-picker");if(m){this.#r(m,h,b);continue}let g=u.querySelector("select");if(g){this.#c(g,h,b);continue}let y=u.querySelector("input");if(y){let C=b?.text??"",E=h.type==="number"?ke(C,h):C;this.#k(y,C,E);continue}let k=u.querySelector(".nb-db-detail-text"),w=b?.text??"";if(!(k&&this.#e.richText.isComposing(k))){if(k&&k.dataset.richText==="true"){let C=Ce(b?.runs);if(k.dataset.runs!==C||k.textContent!==w){let v=k.matches(":focus")?ge(k):null;un(k,b,this.#e.resolvePage),v&&Ie(k,Math.min(v.start,w.length),Math.min(v.end,w.length))}}else if(k&&k.textContent!==w){let C=k.matches(":focus");k.textContent=w,C&&this.#d(k,w.length)}}}}#p(e,t,n){let o=this.#e.navigationRows(this.#e.activeView()),s=o.findIndex(r=>r.id===n);e.disabled=s<=0,t.disabled=s<0||s>=o.length-1}#k(e,t,n){let o=e.matches(":focus"),s=o?t:n;if(e.value===s)return;let r=e.selectionStart,a=e.selectionEnd;if(e.value=s,o&&r!==null&&a!==null)try{e.setSelectionRange(r,a)}catch{}}};Z();var Ho=class{#e;#n=null;constructor(e){this.#e=e}showPopover(e,t){this.closePopover();let{element:n,cleanup:o}=Ro({host:this.#e.rootElement,anchor:e,content:t,className:"nb-db-popover",onDismiss:()=>this.closePopover(),place:{align:"start",side:"below",gap:6,margin:10},dismiss:{pointerTarget:document,scroll:!0,dismissOnInsideScroll:!0}});this.#n=()=>{o(),n.remove()}}closePopover(){let e=this.#n;this.#n=null,e?.()}destroy(){this.closePopover()}#o(e,t,n){let o=x("div");o.append(de(this.#e.t(t)));let s=x("div","nb-db-pop-actions");for(let r of n){let a=L(r.danger?"danger":void 0,{text:this.#e.t(r.label)});a.addEventListener("click",()=>{this.closePopover(),r.action()}),s.append(a)}return o.append(s),this.showPopover(e,o),s}#i(e,t){if(this.#e.getReadonly())return null;let n=this.#e.getData(),o=n.columns.find(r=>r.id===e),s=n.rows.find(r=>r.id===t);return o&&s?{data:n,column:o,row:s}:null}openAddViewMenu(e){this.#o(e,"Add view",["table","board"].map(t=>({label:t==="board"?"Board view":"Table view",action:()=>this.#e.addView(t)})))}openViewMenu(e){if(this.#e.getReadonly())return;let t=this.#e.getData(),n=this.#e.getEventsSignal(),o=this.#e.activeView(),s=x("div","nb-db-view-menu");s.append(de(this.#e.t("View settings")));let r=x("input","nb-db-view-name");r.value=o.name,r.placeholder=this.#e.t("View name"),r.setAttribute("aria-label",this.#e.t("View name")),r.addEventListener("change",()=>{let f=r.value.trim();f&&f!==o.name&&this.#e.updateActiveView({name:f})},{signal:n}),s.append(r);let a=x("div","nb-db-view-layout"),l=x("span",void 0,this.#e.t("Layout")),c=x("div");for(let f of["table","board"]){let m=L("nb-db-view-layout-btn",{icon:f==="table"?"table":"database",label:f==="table"?this.#e.t("Table"):this.#e.t("Board"),dataset:{active:String(o.type===f)}});m.addEventListener("click",()=>{if(o.type===f)return;this.closePopover();let g=f==="board"&&!o.groupBy?this.#e.defaultGroupColumn():void 0;this.#e.updateActiveView({type:f,...g?{groupBy:g}:{}})},{signal:n}),c.append(m)}if(a.append(l,c),s.append(a),o.type==="board"){let f=t.columns.filter(y=>y.type==="image"),m=x("label","nb-db-field nb-db-cover-setting");m.append(x("span",void 0,this.#e.t("Card cover")));let g=Ae(this.#e.t("Card cover"),[{value:"",label:this.#e.t("None"),selected:!o.coverColumnId},...f.map(y=>({value:y.id,label:y.name,selected:o.coverColumnId===y.id}))]);g.disabled=f.length===0,g.addEventListener("change",()=>{this.#e.updateActiveView({coverColumnId:g.value||null}),this.closePopover()},{signal:n}),m.append(g),f.length===0&&m.append(x("span","nb-db-cover-hint",this.#e.t("Add an Image column to show covers"))),s.append(m)}let d=x("div","nb-db-pop-actions"),p=(f,m,g=!1)=>{let y=L(g?"danger":void 0,{text:f});y.addEventListener("click",()=>{this.closePopover(),m()}),d.append(y)},u=this.#e.columnStates(o).filter(f=>!f.hide).length;p(this.#e.t("Properties ({count} shown)",u),()=>this.openViewProperties(e)),p(this.#e.t("Filter"),()=>this.openFilterPopover(e)),p(`${this.#e.t("Sort")}${Me(o).length>0?` (${Me(o).length})`:""}`,()=>this.openSortPopover(e)),p(`${this.#e.t("Group")}${o.groupBy?`: ${t.columns.find(f=>f.id===o.groupBy)?.name??""}`:""}`,()=>this.openGroupPopover(e)),p(this.#e.t("Rename view"),()=>this.openRenameView(e)),p(this.#e.t("Duplicate view"),()=>{let f=this.#e.views();if(f.length>=100)return;let m=this.#e.activeView(),g=f.findIndex(v=>v.id===m.id),y={...JSON.parse(JSON.stringify(m)),id:V("v"),name:`${m.name} copy`},k=[...f];k.splice(g+1,0,y);let{view:w,sort:C,...E}=t;this.#e.commit({...E,views:k,activeViewId:y.id})});let h=this.#e.views(),b=h.findIndex(f=>f.id===o.id);b>0&&p(this.#e.t("Move view left"),()=>this.#e.moveView(-1)),b>=0&&b<h.length-1&&p(this.#e.t("Move view right"),()=>this.#e.moveView(1)),h.length>1&&p(this.#e.t("Delete view"),()=>{let f=this.#e.activeView(),m=this.#e.views().filter(C=>C.id!==f.id),{view:g,sort:y,...k}=this.#e.getData(),w=m[0]?.id;this.#e.commit({...k,views:m,...w?{activeViewId:w}:{}})},!0),s.append(d),this.showPopover(e,s),r.focus(),r.select()}#t(e,t,n,o,s,r,a,l,c,d,p,u){let h=x("div",e);h.append(x("span",t,n)),o!==void 0&&h.append(x("span","nb-db-group-count",String(o)));let b=z("nb-db-property-move","arrowUp",this.#e.t("Move {name} up",s),{title:r?this.#e.t("Move {name} up",r):this.#e.t("Move up"),disabled:l});b.addEventListener("click",()=>d(-1),{signal:u});let f=z("nb-db-property-move","arrowDown",this.#e.t("Move {name} down",s),{title:r?this.#e.t("Move {name} down",r):this.#e.t("Move down"),disabled:c});f.addEventListener("click",()=>d(1),{signal:u});let m=this.#e.t(a?"Show {name}":"Hide {name}",r?s:this.#e.t("property")),g=z("nb-db-property-eye",a?"expand":"checkboxSquare",m,{...r?{title:this.#e.t(a?"Show {name}":"Hide {name}",r)}:{},dataset:{hidden:String(a)}});return g.addEventListener("click",p,{signal:u}),h.append(b,f,g),h}openViewProperties(e){let t=this.#e.getEventsSignal(),n=this.#e.activeView(),o=x("div","nb-db-view-properties");o.append(de(this.#e.t("Properties")));let s=this.#e.columnStates(n),r=x("div","nb-db-properties-bulk"),a=L(void 0,{text:this.#e.t("Show all")});a.addEventListener("click",()=>{this.closePopover(),this.#e.updateActiveView({columns:this.#e.viewColumns(n).map(d=>({...d,hide:!1})),hiddenColumns:[]})},{signal:t});let l=L(void 0,{text:this.#e.t("Hide all")});l.addEventListener("click",()=>{this.closePopover();let d=this.#e.titleColumn(n)?.id,p=this.#e.viewColumns(n).map(u=>({...u,hide:u.id!==d}));this.#e.updateActiveView({columns:p,hiddenColumns:p.filter(u=>u.hide).map(u=>u.id)})},{signal:t}),r.append(a,l),o.append(r);let c=x("div","nb-db-column-list");s.forEach((d,p)=>{c.append(this.#t("nb-db-property-row","nb-db-property-name",d.column.name,void 0,d.column.name,"",d.hide,p===0,p===s.length-1,u=>{this.closePopover(),this.#e.patchViewColumn(d.column.id,{},{move:u})},()=>{this.closePopover(),this.#e.patchViewColumn(d.column.id,{hide:!d.hide})},t))}),o.append(c),this.showPopover(e,o)}openRenameView(e){let t=this.#e.activeView(),n=x("div"),o=x("label","nb-db-field"),s=x("input");s.value=t.name,o.append(x("span",void 0,this.#e.t("Name")),s);let r=x("div","nb-db-pop-actions"),a=L(void 0,{text:this.#e.t("Done")});a.addEventListener("click",()=>{let l=s.value.trim();l&&this.#e.updateActiveView({name:l}),this.closePopover()}),r.append(a),s.addEventListener("keydown",l=>{l.key==="Enter"&&(l.preventDefault(),a.click())}),n.append(de(this.#e.t("Rename view")),o,r),this.showPopover(e,n),s.focus(),s.select()}openSortPopover(e){let t=this.#e.getData(),n=this.#e.activeView(),o=(n.sorts??(n.sort?[n.sort]:[])).map(u=>({...u})),s=x("div","nb-db-sort-popover"),r=x("div","nb-db-filter-list"),a=()=>{r.replaceChildren(),o.length===0&&r.append(x("div","nb-db-filter-empty",this.#e.t("No sort keys."))),o.forEach((u,h)=>{let b=x("div","nb-db-filter-row"),f=Ae(this.#e.t("Sort column"),t.columns.map(y=>({value:y.id,label:y.name,selected:y.id===u.columnId})));f.addEventListener("change",()=>{u.columnId=f.value});let m=Ae(this.#e.t("Sort direction"),[{value:"asc",label:this.#e.t("Ascending"),selected:u.direction==="asc"},{value:"desc",label:this.#e.t("Descending"),selected:u.direction==="desc"}]);m.addEventListener("change",()=>{u.direction=m.value==="desc"?"desc":"asc"});let g=z("nb-db-filter-remove","x",this.#e.t("Remove sort"));g.addEventListener("click",()=>{o.splice(h,1),a()}),b.append(f,m,g),r.append(b)})},l=x("div","nb-db-pop-actions"),c=L(void 0,{text:this.#e.t("+ Add sort")});c.addEventListener("click",()=>{let u=t.columns[0];u&&(o.push({columnId:u.id,direction:"asc"}),a())});let d=L(void 0,{text:this.#e.t("Clear")});d.addEventListener("click",()=>{o.length=0,a()});let p=L(void 0,{text:this.#e.t("Apply")});p.addEventListener("click",()=>{this.#e.updateActiveView({sorts:o.filter(u=>t.columns.some(h=>h.id===u.columnId)),sort:null}),this.closePopover()}),l.append(c,d,p),s.append(de(this.#e.t("Sort")),r,l),a(),this.showPopover(e,s)}openStatPopover(e,t,n){let o=this.#e.getData().columns.find(d=>d.id===e);if(!o)return;let s=x("div");s.append(de(this.#e.t("Calculate {name}",o.name)));let r=x("div","nb-db-stat-list"),a=this.#e.columnStates().find(d=>d.column.id===e)?.stat,l=(d,p)=>{let u=L("nb-db-stat-option",{text:p?`${d} (${Ln(n,o,p)})`:this.#e.t("None"),dataset:{active:String((a??null)===p)}});u.addEventListener("click",()=>{let h=this.#e.activeView(),b={...h.stats??{}};p?b[e]=p:delete b[e];let f=this.#e.viewColumns(h).map(m=>{if(m.id!==e)return m;let g={...m};return p?g.stat=p:delete g.stat,g});this.#e.updateActiveView({stats:b,columns:f}),this.closePopover()}),r.append(u)};l(this.#e.t("None"),null);let c=o.type==="number"||o.type==="progress"?Tn:Tn.filter(d=>d==="count"||d==="countValues"||d==="countUnique"||d==="countEmpty"||d==="countNotEmpty");for(let d of c)l(this.#e.t(En[d]),d);s.append(r),this.showPopover(t,s)}openFilterPopover(e){let t=this.#e.getData(),n=this.#e.activeView(),o=JSON.parse(JSON.stringify(pt(n))),s=x("div","nb-db-filter-popover");s.append(de(this.#e.t("Filters")));let r=x("label","nb-db-field"),a=Ae(this.#e.t("Filter mode"),[{value:"and",label:this.#e.t("All filters"),selected:o.op==="and"},{value:"or",label:this.#e.t("Any filter"),selected:o.op==="or"}]);a.addEventListener("change",()=>{o.op=a.value==="or"?"or":"and"}),r.append(x("span",void 0,this.#e.t("Match")),a),s.append(r);let l=x("div","nb-db-filter-list");s.append(l);let c=()=>{l.replaceChildren(),this.#a(o,l,0,void 0,c),o.conditions.length===0&&l.append(x("div","nb-db-filter-empty",this.#e.t("No filters. Showing all rows.")))},d=x("div","nb-db-pop-actions"),p=L(void 0,{text:this.#e.t("+ Add filter")});p.addEventListener("click",()=>{let f=t.columns[0];f&&(o.conditions.push(Un(f)),c())});let u=L(void 0,{text:this.#e.t("+ Add group")});u.addEventListener("click",()=>{o.conditions.push({type:"group",op:"and",conditions:[]}),c()});let h=L(void 0,{text:this.#e.t("Clear all")});h.addEventListener("click",()=>{o.conditions=[],c()});let b=L(void 0,{text:this.#e.t("Apply")});b.addEventListener("click",()=>{o.op=a.value==="or"?"or":"and",this.#e.setFilterTree(o),this.closePopover()}),d.append(p,u,h,b),s.append(d),c(),this.showPopover(e,s)}#s(e,t,n){let o=this.#e.getData().columns,s=o.find(u=>u.id===e.columnId),r=x("div","nb-db-filter-row");if(!s){r.textContent=this.#e.t("This filter references a deleted column.");let u=z("nb-db-filter-remove","x",this.#e.t("Remove filter"));return u.addEventListener("click",()=>{t.conditions=t.conditions.filter(h=>h!==e),n()}),r.append(u),r}let a=Ae(this.#e.t("Filter column"),o.map(u=>({value:u.id,label:u.name,selected:u.id===e.columnId})));a.addEventListener("change",()=>{let u=o.find(h=>h.id===a.value);u&&(e.columnId=u.id,e.operator=ea(u.type),e.value=u.type==="checkbox"?"true":"",n())});let l=bs(s.type);l.includes(e.operator)||l.unshift(e.operator);let c=Ae(this.#e.t("Filter operator"),l.map(u=>({value:u,label:this.#e.t(Do[u]),selected:e.operator===u})));if(c.addEventListener("change",()=>{e.operator=c.value,n()}),r.append(a,c),e.operator!=="isEmpty"&&e.operator!=="isNotEmpty"&&e.operator!=="isChecked"&&e.operator!=="isUnchecked")if(s.type==="select"){let u=Ae(this.#e.t("Filter value"),[{value:"",label:this.#e.t("Choose…")},...(s.options??[]).map(h=>({value:h,label:h,selected:e.value===h}))]);u.addEventListener("change",()=>{e.value=u.value}),r.append(u)}else if(s.type==="checkbox"){let u=Ae(this.#e.t("Filter value"),[{value:"true",label:this.#e.t("Checked"),selected:(e.value??"true")==="true"},{value:"false",label:this.#e.t("Unchecked"),selected:(e.value??"true")==="false"}]);u.addEventListener("change",()=>{e.value=u.value}),r.append(u)}else{let u=x("input");s.type==="number"?u.type="number":s.type==="date"?u.type="date":u.placeholder=s.type==="multi-select"?this.#e.t("Option, Option"):this.#e.t("Value"),u.value=e.value??"",u.setAttribute("aria-label",this.#e.t("Filter value")),u.addEventListener("input",()=>{e.value=u.value}),r.append(u)}let p=z("nb-db-filter-remove","x",this.#e.t("Remove filter"));return p.addEventListener("click",()=>{t.conditions=t.conditions.filter(u=>u!==e),n()}),r.append(p),r}#a(e,t,n,o,s){let r=this.#e.getData().columns,a=x("div",n===0?"nb-db-filter-root-group":"nb-db-filter-group");if(n>0){let l=x("div","nb-db-filter-group-head"),c=Ae(this.#e.t("Filter group mode"),[{value:"and",label:this.#e.t("All"),selected:e.op==="and"},{value:"or",label:this.#e.t("Any"),selected:e.op==="or"}]);c.addEventListener("change",()=>{e.op=c.value==="or"?"or":"and"});let d=z("nb-db-filter-remove","x",this.#e.t("Remove group"));d.addEventListener("click",()=>{o&&(o.conditions=o.conditions.filter(p=>p!==e),s())}),l.append(c,d),a.append(l)}for(let l of e.conditions)l.type==="group"?this.#a(l,a,n+1,e,s):a.append(this.#s(l,e,s));if(n>0){let l=x("div","nb-db-filter-group-actions"),c=L("nb-db-filter-add",{text:this.#e.t("+ Add condition")});if(c.addEventListener("click",()=>{let d=r[0];d&&(e.conditions.push(Un(d)),s())}),l.append(c),n<4){let d=L("nb-db-filter-add",{text:this.#e.t("+ Add group")});d.addEventListener("click",()=>{e.conditions.push({type:"group",op:"and",conditions:[]}),s()}),l.append(d)}a.append(l)}t.append(a)}openGroupPopover(e){let t=this.#e.getData(),n=this.#e.getEventsSignal(),o=this.#e.activeView(),s=x("div","nb-db-group-popover");s.append(de(this.#e.t("Group")));let r=o.type==="board"?["select","multi-select","checkbox","formula","relation"]:["text","number","date","select","multi-select","checkbox","formula","relation"],a=Ae(this.#e.t("Group by column"),[{value:"",label:this.#e.t("None"),selected:!o.groupBy},...t.columns.filter(d=>r.includes(d.type)).map(d=>({value:d.id,label:d.name,selected:o.groupBy===d.id}))]);a.addEventListener("change",()=>{let d=a.value||null;if(!d){this.#e.updateActiveView({groupBy:null}),this.closePopover();return}let p=dr(t,{...o,groupBy:d});this.#e.updateActiveView({groupBy:d,groupProperties:p.map(u=>{let h=o.groupProperties?.find(b=>b.key===u.key);return h?{...h}:{key:u.key}})}),this.closePopover()}),s.append(a);let l=x("label","nb-db-check-row"),c=x("input");if(c.type="checkbox",c.checked=!!o.hideEmptyGroups,c.addEventListener("change",()=>{this.#e.updateActiveView({hideEmptyGroups:c.checked})},{signal:n}),l.append(c,x("span",void 0,this.#e.t("Hide empty groups"))),s.append(l),o.groupBy){let d=this.#e.groupsFor(o),p=x("div","nb-db-group-setting-list");d.forEach((u,h)=>{p.append(this.#t("nb-db-group-setting","nb-db-group-setting-name",u.label||this.#e.t("No value"),u.rows.length,u.label||this.#e.t("group"),this.#e.t("group"),!!u.hidden,h===0,h===d.length-1,b=>this.#e.moveGroup(u.key,b),()=>{this.closePopover(),this.#e.setGroupProperty(u.key,{hide:!u.hidden})},n))}),s.append(p)}this.showPopover(e,s),a.focus()}openAddPropertyMenu(e){this.#o(e,"Add property",us.map(t=>({label:t.label,action:()=>this.#e.addColumnOfType(t.type,!1)})))}openMultiSelectPopover(e,t,n){let o=this.#i(e,t);if(!o)return;let{column:s,row:r}=o,a=[...r.cells[e]?.values??[]],l=x("div");l.append(de(s.name));let c=[...new Set([...s.options??[],...a])];c.length===0&&l.append(x("div","nb-db-filter-empty",this.#e.t("Add options in the column settings first.")));for(let u of c){let h=x("label","nb-db-check-row"),b=x("input");b.type="checkbox",b.checked=a.includes(u),b.addEventListener("change",()=>{if(b.checked)a.includes(u)||a.push(u);else{let f=a.indexOf(u);f>=0&&a.splice(f,1)}}),h.append(b,x("span",void 0,u)),l.append(h)}let d=x("div","nb-db-pop-actions"),p=L(void 0,{text:this.#e.t("Done")});p.addEventListener("click",()=>{this.#e.commitCell(t,e,{...r.cells[e]??{},values:a},`db:${t}:${e}`),this.closePopover()}),d.append(p),l.append(d),this.showPopover(n,l),l.querySelector("input")?.focus()}openFilesPopover(e,t,n){let o=this.#i(e,t);if(!o)return;let{column:s,row:r}=o,a=(r.cells[e]?.files??[]).map(g=>({...g})),l=x("div");l.append(de(s.name));let c=x("input");c.placeholder=this.#e.t("File name"),c.setAttribute("aria-label",this.#e.t("File name"));let d=x("input");d.type="url",d.placeholder="https://…",d.setAttribute("aria-label",this.#e.t("File URL"));let p=x("div","nb-db-error");p.setAttribute("role","alert"),p.hidden=!0;let u=x("div","nb-db-file-list"),h=()=>{u.replaceChildren(),a.forEach((g,y)=>{let k=x("div","nb-db-filter-row"),w=x("a",void 0,g.name),C=this.#e.mediaUrl(g.url,"file");C&&(w.href=C),w.target="_blank",w.rel="noopener noreferrer";let E=z("nb-db-filter-remove","x",this.#e.t("Remove {name}",g.name));E.addEventListener("click",()=>{a.splice(y,1),h()}),k.append(w,E),u.append(k)})},b=L(void 0,{text:this.#e.t("Add file")});b.addEventListener("click",()=>{let g=c.value.trim(),y=this.#e.mediaUrl(d.value,"file",!0);if(!g||!y){p.textContent=this.#e.t("Name and a valid URL are required."),p.hidden=!1;return}a.push({id:V("f"),name:g,url:y}),c.value="",d.value="",p.hidden=!0,h()});let f=L(void 0,{text:this.#e.t("Done")});f.addEventListener("click",()=>{this.#e.commitCell(t,e,{...r.cells[e]??{},files:a},`db:${t}:${e}`),this.closePopover()});let m=x("div","nb-db-pop-actions");m.append(b,f),l.append(c,d,p,u,m),h(),this.showPopover(n,l),c.focus()}openImagePopover(e,t,n){let o=this.#i(e,t);if(!o)return;let{column:s,row:r}=o,a=this.#e.mediaUrl(r.cells[e]?.text,"image"),l=x("div");if(l.append(de(s.name)),a){let m=x("div","nb-db-img-preview"),g=x("img");g.src=a,g.alt="",g.loading="lazy",m.append(g),l.append(m)}let c=x("input");c.type="url",c.placeholder="https://…",c.setAttribute("aria-label",this.#e.t("Image URL")),c.value=a??"";let d=x("div","nb-db-error");d.setAttribute("role","alert"),d.hidden=!0;let p=`db:${t}:${e}`,u=()=>{if(!c.value.trim()){this.#e.commitCell(t,e,{},p),this.closePopover();return}let g=this.#e.mediaUrl(c.value,"image",!0);if(!g){d.textContent=this.#e.t("Enter a valid image URL."),d.hidden=!1;return}this.#e.commitCell(t,e,{text:g},p),this.closePopover()};c.addEventListener("keydown",m=>{m.key==="Enter"&&(m.preventDefault(),u())});let h=x("div","nb-db-pop-actions");if(this.#e.getUploadImage()){let m=x("input");m.type="file",m.accept="image/*",m.hidden=!0;let g=L(void 0,{text:this.#e.t("Upload image")});g.addEventListener("click",()=>m.click()),m.addEventListener("change",async()=>{let y=m.files?.[0],k=this.#e.getUploadImage();if(!y||!k)return;g.disabled=!0,g.textContent=this.#e.t("Uploading…"),d.hidden=!0;let w=()=>!l.isConnected||!this.#e.rootElement.isConnected||this.#e.getReadonly();try{let C=await k(y);if(w())return;let E=this.#e.getData();if(!E.rows.some(D=>D.id===t)||!E.columns.some(D=>D.id===e&&D.type==="image"))return;let v=typeof C=="string"?C:C?.src,I=this.#e.mediaUrl(v,"image",!0);if(I){this.#e.commitCell(t,e,{text:I},p),this.closePopover();return}d.textContent=this.#e.t("Could not upload image."),d.hidden=!1}catch{if(w())return;d.textContent=this.#e.t("Could not upload image."),d.hidden=!1}finally{g.disabled=!1,g.textContent=this.#e.t("Upload image"),m.value=""}}),h.append(m,g)}let f=L(void 0,{text:this.#e.t("Save")});if(f.addEventListener("click",u),h.append(f),a){let m=L("danger",{text:this.#e.t("Remove")});m.addEventListener("click",()=>{this.#e.commitCell(t,e,{},p),this.closePopover()}),h.append(m)}l.append(c,d,h),this.showPopover(n,l),c.focus(),c.select()}openPeoplePopover(e,t,n){let o=this.#i(e,t);if(!o)return;let{column:s,row:r}=o,a=r.cells[e]?.people??[],l=x("div");l.append(de(s.name));let c=x("input");c.value=a.map(h=>h.label).join(", "),c.placeholder=this.#e.t("Ada, Lin"),c.setAttribute("aria-label",this.#e.t("People"));let d=x("div","nb-db-filter-empty",this.#e.t("Separate names with commas.")),p=L(void 0,{text:this.#e.t("Done")}),u=x("div","nb-db-pop-actions");u.append(p),p.addEventListener("click",()=>{let h=c.value.split(",").map(g=>g.trim()).filter(Boolean),b=h.length===a.length&&h.every((g,y)=>g===a[y]?.label),f=new Set,m=b?a:h.map(g=>{let y=a.find(k=>k.label===g&&!f.has(k.id));return y?(f.add(y.id),y):{id:V("p"),label:g}});this.#e.commitCell(t,e,{...r.cells[e]??{},people:m},`db:${t}:${e}`),this.closePopover()}),l.append(c,d,u),this.showPopover(n,l),c.focus(),c.select()}#u(e){let t=x("div","nb-db-field nb-db-number-format"),n=Ae(this.#e.t("Number format"),[{value:"number",label:this.#e.t("Number"),selected:(e.data?.format??"number")==="number"},{value:"currency",label:this.#e.t("Currency"),selected:(e.data?.format??"number")==="currency"},{value:"percent",label:this.#e.t("Percent"),selected:(e.data?.format??"number")==="percent"},{value:"decimal",label:this.#e.t("Decimal"),selected:(e.data?.format??"number")==="decimal"}]),o=x("input");o.type="number",o.min="0",o.max="6",o.step="1";let s=typeof e.data?.decimal=="number"?e.data.decimal:e.data?.format==="currency"?2:0;o.value=String(s);let r=!1;o.addEventListener("input",()=>{r=!0}),o.setAttribute("aria-label",this.#e.t("Decimal places"));let a=()=>r||typeof e.data?.decimal=="number"?{decimal:Math.max(0,Math.min(6,Math.round(Number(o.value)||0)))}:{};return t.append(x("span",void 0,this.#e.t("Format")),n,o),t.style.display=e.type==="number"?"":"none",{field:t,formatSelect:n,decimals:o,decimalPatch:a}}async openComputed(e,t,n){let o=this.#e,{host:s}=o,{resolveDatabase:r}=s,a=o.getData(),l=a.columns.find(v=>v.id===e);if(!l||o.getReadonly())return;let c=x("div","nb-db-column-popover"),d=(v,I=!1)=>{let D=o.getData(),T=I?An(D.rows,e):D.rows;o.commit({...D,rows:T,columns:D.columns.map(M=>M.id===e?{...M,...v}:M)}),this.closePopover()},p=(v,I)=>{let D=L(void 0,{text:v});D.onclick=I,c.append(D)};if(l.type==="formula"){let v=x("textarea");v.setAttribute("aria-label",this.#e.t("Formula expression")),v.value=Yn(l.formula?.expression??"",a,r,!0),c.append(de(this.#e.t("Edit formula")),v),p(this.#e.t("Save formula"),()=>d({formula:{...l.formula,expression:Yn(v.value,o.getData(),r)}})),this.showPopover(t,c),v.focus();return}let u=l.relation,h=x("input");h.type="search";let b=x("div","nb-db-pop-actions");if(n&&u){let v=new ve(r);h.setAttribute("aria-label",this.#e.t("Search rows")),c.append(de(this.#e.t("Linked rows")),h,b);let I=()=>{let D=r(u.databaseId,u.pageId),T=D&&Gt(D),M=o.getData().rows.find($=>$.id===n)?.cells[e]?.relations??[],S=new Map(M.map($=>[$.rowId,$.label??$.rowId])),F=D&&T&&Ke(T)?v.project(D).rows:D?.rows;for(let $ of F??[]){let N=T&&se($.cells[T.id],T.type);S.set($.id,N||S.get($.id)||$.id)}let U=h.value.toLowerCase();b.replaceChildren();for(let[$,N]of S){if(!N.toLowerCase().includes(U))continue;let te=M.some(ye=>ye.rowId===$),ae=L(void 0,{text:N});ae.setAttribute("aria-pressed",String(te)),ae.onclick=()=>{let ye=te?M.filter(st=>st.rowId!==$):[...u.limit?[]:M,{rowId:$,label:N}];o.commitCell(n,e,ye.length?{relations:ye}:{}),I()},b.append(ae)}};h.oninput=I,I(),this.showPopover(t,c),h.focus();return}let f=x("select"),m=x("select"),g=x("input");g.type="checkbox",g.checked=u?.limit===1;let y=(v,I)=>{let D=x("label","nb-db-field");D.append(v,I),c.append(D)};y(this.#e.t("Search databases"),h),y(this.#e.t("Target database"),f),y(this.#e.t("Reverse property"),m),y(this.#e.t("Single row"),g);let k=[],w=(v=u?.syncedColumnId)=>{let I=k[f.selectedIndex],D=I&&r(I.databaseId,I.pageId);m.replaceChildren(new Option(this.#e.t("One-way"),""));for(let T of D?.columns??[])T.type==="relation"&&_i(T.relation,s.databaseId,e,I?.pageId&&s.pageId)&&m.add(new Option(T.name,T.id,!1,T.id===v))};f.onchange=()=>w();let C=0,E=async()=>{let v=++C,I=await s.databaseTargets(h.value);v===C&&(k=I,f.replaceChildren(...k.map(D=>new Option(D.title,D.databaseId,!1,D.databaseId===u?.databaseId&&D.pageId===u.pageId))),w())};h.oninput=E,p(this.#e.t("Save relation"),()=>{let v=k[f.selectedIndex];if(!v)return;let{databaseId:I,pageId:D}=v,T=m.value;w(T),T===m.value&&d({relation:{databaseId:I,...D?{pageId:D}:{},...g.checked?{limit:1}:{},...m.value?{syncedColumnId:m.value}:{}}},I!==u?.databaseId||D!==u?.pageId)}),this.showPopover(t,c),await E()}openColumnPopover(e,t){let{t:n}=this.#e;if(this.#e.getReadonly())return;let o=this.#e.getData(),s=o.columns.find(D=>D.id===e);if(!s)return;let r=this.#e.activeView(),a=this.#e.columnStates(r).find(D=>D.column.id===e),l=this.#e.titleColumn(r)?.id===e,c=x("div","nb-db-column-popover");c.append(de(n("Column")));let d=x("label","nb-db-field"),p=x("input");p.value=s.name,p.disabled=l,d.append(x("span",void 0,n("Name")),p);let u=x("label","nb-db-field"),h=x("select");h.disabled=l;for(let D of us){let T=x("option");T.value=D.type,T.textContent=n(D.label),T.selected=D.type===s.type,h.append(T)}u.append(x("span",void 0,n("Type")),h);let b=x("label","nb-db-field"),f=x("input");f.value=s.options?.join(", ")??"Todo, In progress, Done",b.append(x("span",void 0,n("Options (comma separated)")),f);let{field:m,formatSelect:g,decimals:y,decimalPatch:k}=this.#u(s),w=()=>{b.style.display=h.value==="select"||h.value==="multi-select"?"":"none",m.style.display=h.value==="number"?"":"none"};h.addEventListener("change",w),w();let C=x("div","nb-db-pop-actions"),E=()=>{this.#e.commitColumnFields(e,p.value,h.value,f.value,D=>h.value!=="number"?D:D.map(T=>T.id===e?{...T,data:{...T.data??{},format:g.value,...k()}}:T))},v=(D,T,M,S={})=>{let F=L(S.danger?"danger":void 0,{icon:T,label:D});F.addEventListener("click",()=>{S.applyFirst&&E(),this.closePopover(),M()}),C.append(F)};Ke(s)&&v(s.type==="formula"?n("Edit formula"):n("Configure relation"),"check",()=>{this.openComputed(e,t)}),v(n("Done"),"check",()=>{},{applyFirst:!0});let I=a?.hide??!1;if(v(n(I?"Show In View":"Hide In View"),"checkboxSquare",()=>{this.#e.patchViewColumn(e,{hide:!I})}),v(n("Filter"),"filter",()=>{this.#e.addFilterForColumn(e),queueMicrotask(()=>{let D=this.#e.rootElement.querySelector(`th[data-column-id="${CSS.escape(e)}"] .nb-db-col-head`)??t;this.openFilterPopover(D)})},{applyFirst:!0}),v(n("Sort Ascending"),"sortAsc",()=>this.#e.updateActiveView({sorts:[{columnId:e,direction:"asc"}],sort:null}),{applyFirst:!0}),v(n("Sort Descending"),"sortDesc",()=>this.#e.updateActiveView({sorts:[{columnId:e,direction:"desc"}],sort:null}),{applyFirst:!0}),v(n("Insert Left Column"),"arrowLeft",()=>this.#e.insertColumn(e,!1),{applyFirst:!0}),v(n("Insert Right Column"),"arrowRight",()=>this.#e.insertColumn(e,!0),{applyFirst:!0}),l||(v(n("Move Left"),"arrowLeft",()=>this.#e.moveColumn(e,-1)),v(n("Move Right"),"arrowRight",()=>this.#e.moveColumn(e,1))),v(n("Duplicate"),"duplicate",()=>this.#e.duplicateColumn(e)),o.columns.length>1&&v(n("Delete"),"trashSmall",()=>this.#e.deleteColumn(e),{danger:!0}),s.type==="number"){let D=()=>{let T=this.#e.getData(),M={...s.data??{},format:g.value,...k()};this.#e.commit({...T,columns:T.columns.map(S=>S.id===e?{...S,data:M}:S)})};g.addEventListener("change",D),y.addEventListener("change",D)}p.addEventListener("keydown",D=>{D.key==="Enter"&&(D.preventDefault(),E(),this.closePopover())}),c.append(d,u,b,m,C),this.showPopover(t,c),l||(p.focus(),p.select())}openRowPopover(e,t){if(this.#e.getReadonly())return;this.#o(t,"Row",[{label:"Open record",action:()=>this.#e.openDetailPanel(e)},{label:"Insert above",action:()=>this.#e.insertRow(e,!1)},{label:"Insert below",action:()=>this.#e.insertRow(e,!0)},{label:"Duplicate",action:()=>this.#e.duplicateRow(e)},{label:"Delete",action:()=>this.#e.deleteRow(e),danger:!0}]).querySelector("button")?.focus()}openSelectPopover(e,t,n){if(this.#e.getReadonly())return;let o=this.#e.getData(),s=o.columns.find(d=>d.id===e);if(!s)return;let r=x("div");r.append(de(s.name));let a=o.rows.find(d=>d.id===t)?.cells[e]?.text??"",l=s.options??[];for(let d of l){let p=L("nb-db-opt");p.append(x("span","nb-db-dot"),x("span",void 0,d)),d===a&&(p.style.fontWeight="600"),p.addEventListener("click",()=>{this.#e.commitCell(t,e,{text:d},`db:${t}:${e}`),this.closePopover()}),r.append(p)}if(l.length===0){let d=x("div","nb-db-empty",this.#e.t("No options yet."));d.style.height="auto",r.append(d)}if(a){let d=L("nb-db-opt");d.append(x("span","nb-db-opt-clear",this.#e.t("Clear"))),d.addEventListener("click",()=>{this.#e.commitCell(t,e,{},`db:${t}:${e}`),this.closePopover()}),r.append(d)}let c=L("nb-db-opt");c.append(x("span","nb-db-opt-clear",this.#e.t("Edit options…"))),c.addEventListener("click",()=>{this.closePopover(),this.openColumnPopover(e,n)}),r.append(c),this.showPopover(n,r),r.querySelector(".nb-db-opt")?.focus()}};Z();fe();var No=[{key:"bold",tag:"strong",label:"Bold",icon:"bold",shortcut:"B"},{key:"italic",tag:"em",label:"Italic",icon:"italic",shortcut:"I"},{key:"underline",tag:"u",label:"Underline",icon:"underline",shortcut:"U"},{key:"strike",tag:"s",label:"Strikethrough",icon:"strike",shortcut:"S"},{key:"code",tag:"code",label:"Inline code",icon:"inlineCode",shortcut:"E"}];var bn=class{#e;#n=null;#o=null;composingTargets=new WeakSet;constructor(e){this.#e=e}isComposing(e){return this.composingTargets.has(e)}isComposingKey(e,t){return ta(e,this.composingTargets,t)}handleSelectionChange(){if(this.#o){let e=ge(this.#o.target);(!e||e.start!==e.end||e.start!==this.#o.offset)&&(this.#o=null)}this.syncToolbar()}hideToolbar=()=>{this.#n&&(this.#n.hidden=!0)};clearPendingMarks(e){this.#o&&(!e||e.contains(this.#o.target))&&(this.#o=null)}resetToolbar(){this.#n=null}destroy(){this.#n?.remove(),this.#n=null,this.#o=null}syncToolbar(){if(this.#e.isReadonly()){this.hideToolbar();return}let e=this.#e.richTextSelector??".nb-db-rich-text",t=this.#e.rootElement.getRootNode(),n=t.activeElement;if(n&&n.isContentEditable!==!0&&!n.closest(e)){this.hideToolbar();return}let o=Be(t);if(!o||o.collapsed){this.hideToolbar();return}let s=o.commonAncestorContainer,a=(s.nodeType===Node.ELEMENT_NODE?s:s.parentElement)?.closest(e)??null,l=this.#e.getDetailElement?.()??null;if(!a||a.isContentEditable!==!0||!this.#e.rootElement.contains(a)&&!l?.contains(a)){this.hideToolbar();return}let c=o.getBoundingClientRect();if(c.width===0&&c.height===0){this.hideToolbar();return}let d=ge(a),p=d?ct(ot(a),d.start,d.end):{},u=this.#i();for(let h of u.querySelectorAll(".nb-db-inline-tool")){let b=h.dataset.tag?ps[h.dataset.tag]:void 0,f=!!(b&&p[b]===!0);h.dataset.active=String(f),h.setAttribute("aria-pressed",String(f))}u.hidden=!1,it(u,c,{align:"center",side:"above",gap:8,margin:8})}#i(){if(this.#n?.isConnected)return this.#n;let e=x("div","nb-db-inline-toolbar");e.setAttribute("role","toolbar"),e.setAttribute("aria-label",this.#e.t("Text formatting")),e.hidden=!0;for(let t of No){let n=z("nb-db-inline-tool",t.icon,this.#e.t(t.label),{dataset:{tag:t.tag}}),o=this.#e.getSignal();n.addEventListener("mousedown",s=>s.preventDefault(),{signal:o}),n.addEventListener("click",()=>{this.toggleInlineTag(t.tag)},{signal:o}),e.append(n)}return this.#e.rootElement.append(e),this.#n=e,e}attachCompositionHandlers(e,t,n,o=!1){let s=null,r=()=>{let a=this.#o;return!o||a?.target!==e?null:(this.#o=null,a)};o&&e.addEventListener("nb-composition-marks",a=>{let l=r();l&&a.detail(l.offset,l.marks)},{signal:n}),e.addEventListener("compositionstart",()=>{this.composingTargets.add(e),s=r()},{signal:n}),e.addEventListener("compositionend",()=>{if(this.composingTargets.delete(e),o&&s){let{offset:a,marks:l}=s;s=null;let c=ge(e),d=c?c.end:a;if(d>a){let p=ot(e),u={};for(let b of vt)u[b]=l[b]===!0;let h=lt(p,a,d,u);Vn(e,h,this.#e.resolvePage),Ie(e,d,d)}}t()},{signal:n})}attachRichTextHandlers(e,t){e.addEventListener("beforeinput",n=>{let o=n;if(o.isComposing)return;let s=this.#o;if(!s||s.target!==e)return;if(o.inputType!=="insertText"||typeof o.data!="string"||o.data.length===0){this.#o=null;return}let r=ge(e);if(!r||r.start!==r.end||r.start!==s.offset){this.#o=null;return}n.preventDefault();let{marks:a}=s;this.#o=null;let l=Io(e)?o.data:o.data.replace(/\r?\n/gu," "),c=ot(e),d=Fe(c,r.start,l,a);Vn(e,d,this.#e.resolvePage);let p=r.start+l.length;Ie(e,p,p),e.dispatchEvent(new InputEvent("input",{bubbles:!0,inputType:"insertText",data:l})),this.syncToolbar()},{signal:t}),e.addEventListener("blur",()=>{this.#o?.target===e&&(this.#o=null)},{signal:t})}pasteIntoRichText(e,t){let n=ot(e),o=B(n),s=ge(e)??{start:o,end:o},r=this.#o&&this.#o.target===e&&s.start===s.end&&s.start===this.#o.offset?this.#o.marks:void 0;this.#o=null;let a=We(n,s.start,s.end),l=Fe(a,s.start,t,r);Vn(e,l,this.#e.resolvePage);let c=s.start+t.length;Ie(e,c,c),e.dispatchEvent(new InputEvent("input",{bubbles:!0,inputType:"insertFromPaste",data:t})),this.syncToolbar()}pastePlainText(e,t){let n=e.textContent??"",o=ge(e)??{start:n.length,end:n.length},s=n.slice(0,o.start)+t+n.slice(o.end);e.textContent=s;let r=o.start+t.length;Ie(e,r,r),e.dispatchEvent(new InputEvent("input",{bubbles:!0,inputType:"insertFromPaste",data:t}))}toggleInlineTag(e){let t=ps[e];if(!t)return;let n=this.#e.rootElement.getRootNode(),o=Be(n);if(!o)return;let s=o.commonAncestorContainer,r=s.nodeType===Node.ELEMENT_NODE?s:s.parentElement,a=this.#e.richTextSelector??".nb-db-rich-text",l=r?.closest(a)??null,c=this.#e.getDetailElement?.()??null;if(!l||l.isContentEditable!==!0||!this.#e.rootElement.contains(l)&&!c?.contains(l))return;let d=ge(l);if(!d)return;let{start:p,end:u}=d,h=ot(l);if(u>p){this.#o=null;let m=Cn(h,p,u,t);Vn(l,m,this.#e.resolvePage),Ie(l,p,u),l.dispatchEvent(new InputEvent("input",{bubbles:!0,inputType:"format"})),this.syncToolbar();return}let f={...this.#o&&this.#o.target===l&&this.#o.offset===p?this.#o.marks:Bt(h,p)??{}};delete f.mention,delete f.page,f[t]===!0?delete f[t]:f[t]=!0,this.#o={target:l,offset:p,marks:pe(f)??{}}}};var Fo=class{element;#e;#n;#o;#i;#t;#s;#a="";#u=new Map;#l=null;#r=null;#d=new Set;#c=new Set;#b=new Set;#p=new Set;#k=null;#I=null;#P=null;#H=[];#g=null;#S=null;#A=null;#C=new AbortController;#v=new AbortController;#w=new AbortController;#N=null;#B=new Map;#G=0;#F=null;#R=new Set;#D=null;#he=null;#J=null;#E="";#Q=!1;#be=V("db");#O="";#Z=!1;#f=null;#T=null;#ee=!1;#M;#Y;#U;#x;#W=()=>{this.#Z=!1;let e=this.element.querySelector(".nb-db-search-wrap");if(e){e.dataset.open="false",e.querySelector(".nb-db-search-toggle")?.setAttribute("aria-expanded","false");let n=e.querySelector(".nb-db-search-clear");n&&(n.tabIndex=-1)}let t=this.element.querySelector(".nb-db-search");t&&(t.value=""),this.#O&&(this.#O="",this.#_())};#fe=e=>{e.matches&&this.#W()};get localState(){return{query:this.#O,open:this.#Z,view:this.#N,groups:this.#B,filters:this.#R}}constructor(e,t,n){n&&(this.#O=n.query,this.#Z=n.open,this.#R=n.filters,e.readonly&&(this.#N=n.view,this.#B=n.groups)),this.#e=e,this.#n=t,this.#o=new ve(e.resolveDatabase),this.#t=this.#o.project(t),this.#i=e.observeDatabases(()=>this.update(this.#n)),this.#s=e.readonly,this.element=x("div","nb-db"),this.element.contentEditable="false",this.element.tabIndex=-1,this.element.dataset.readonly=String(this.#s);let o=l=>this.#e.resolvePage?.(l)??null;this.#M=new bn({t:e.t,rootElement:this.element,getDetailElement:()=>this.#U.element,isReadonly:()=>this.#s,getSignal:()=>this.#C.signal,resolvePage:o});let s={t:e.t,rootElement:this.element,getReadonly:()=>this.#s,getData:()=>this.#t,activeView:()=>this.#m(),visibleColumns:l=>this.#ne(l),titleColumn:l=>this.#ke(l),currentCell:(l,c)=>this.#pe(l,c),commitCell:(l,c,d,p)=>this.#ie(l,c,d,p),history:l=>this.#at(l),richText:this.#M,mediaUrl:e.mediaUrl,resolvePage:o};this.#Y=new Po({...s,instanceId:this.#be,getSyncedData:()=>this.#k,getScrollElement:()=>this.#A,getContentSignal:()=>this.#v.signal,views:()=>this.#K(),groupsFor:l=>this.#j(l),commit:(l,c)=>this.#e.commit(l,c),commitDeletedRows:l=>this.#nt(l),clearSelectedRow:l=>this.#c.delete(l),setPendingBoardFocus:l=>{this.#P=l},render:()=>this.render(),openDetailPanel:l=>this.#U.open(l),openRowPopover:(l,c)=>this.#x.openRowPopover(l,c),showPopover:(l,c)=>this.#x.showPopover(l,c),closePopover:()=>this.#x.closePopover()}),this.#U=new Ao({...s,databaseId:e.databaseId,navigationRows:l=>this.#ht(l),commitTextRuns:(l,c,d,p)=>this.#ut(l,c,d,p),commitRowPage:(l,c,d)=>this.#pt(l,c,d),openAddPropertyMenu:l=>this.#x.openAddPropertyMenu(l),openFilesPopover:(l,c,d)=>this.#x.openFilesPopover(l,c,d),openComputed:(l,c,d)=>{this.#x.openComputed(l,c,d)},openPeoplePopover:(l,c,d)=>this.#x.openPeoplePopover(l,c,d),openImagePopover:(l,c,d)=>this.#x.openImagePopover(l,c,d)}),this.#x=new Ho({...s,host:e,getEventsSignal:()=>this.#C.signal,getUploadImage:()=>this.#e.uploadImage,views:()=>this.#K(),columnStates:l=>this.#ue(l),viewColumns:l=>this.#re(l),groupsFor:l=>this.#j(l),commit:(l,c)=>this.#e.commit(l,c),updateActiveView:l=>this.#se(l),patchViewColumn:(l,c,d)=>this.#ge(l,c,d),setFilterTree:l=>this.#we(l),setGroupProperty:(l,c)=>this.#me(l,c),addView:l=>this.#Le(l),moveView:l=>this.#Ze(l),moveGroup:(l,c)=>this.#lt(l,c),moveColumn:(l,c)=>this.#mt(l,c),duplicateColumn:l=>this.#vt(l),deleteColumn:l=>this.#Et(l),insertColumn:(l,c)=>this.#_t(l,c),commitColumnFields:(l,c,d,p,u)=>this.#It(l,c,d,p,u),addColumnOfType:(l,c)=>this.#je(l,c),addFilterForColumn:l=>this.#Oe(l),defaultGroupColumn:()=>this.#de(),insertRow:(l,c)=>this.#_e(l,c),duplicateRow:l=>this.#Tt(l),deleteRow:l=>this.#Dt(l),openDetailPanel:l=>this.#U.open(l)}),this.element.addEventListener("copy",this.#At,!0),this.element.addEventListener("cut",this.#Yt,!0),this.element.addEventListener("paste",this.#Ht,!0),this.element.addEventListener("click",this.#Gt,!0),this.element.addEventListener("keydown",this.#Wt,!0);let r=this.element.ownerDocument.defaultView;typeof ResizeObserver<"u"?this.#T=new ResizeObserver(l=>{let c=l[l.length-1];if(!c)return;let d=c.borderBoxSize?.[0]?.inlineSize??c.contentRect.width;if(!(d>0))return;let p=d<=560,u=p&&!this.#ee;this.#ee=p,u&&this.#W()}):(this.#f=r?.matchMedia("(max-width: 560px)")??null,this.#f?.addEventListener("change",this.#fe)),this.element.ownerDocument.addEventListener("selectionchange",()=>this.#M.handleSelectionChange(),{signal:this.#w.signal}),r?.addEventListener("scroll",this.#M.hideToolbar,{capture:!0,passive:!0,signal:this.#w.signal}),this.render()}update(e){if(this.#n=e,e=this.#o.project(e),e===this.#t)return;let t=this.#t;this.#t=e;let n=wt(e);if(this.#Y.isEditingGroupTitle(n)){this.#tt(n);return}if(this.#a!==""&&t.variant===e.variant&&t.columns===e.columns&&t.views===e.views&&t.view===e.view&&t.activeViewId===e.activeViewId&&t.titleColumnId===e.titleColumnId&&t.sort===e.sort&&t.rows.length===e.rows.length&&t.rows.every((a,l)=>a.id===e.rows[l]?.id)){let a=this.#m();if(a.type==="table"&&!a.groupBy&&!this.#O.trim()&&pt(a).conditions.length===0&&Me(a).length===0&&!e.sort){this.#ze();return}this.#Se()!==this.#E?this.render():this.#ze();return}let s=this.#Me(e),r=this.#Se();s!==this.#a||r!==this.#E?this.render():this.#ze()}setReadonly(e){e!==this.#s&&(this.#s=e,e||(this.#N=null,this.#B.size>0&&(this.#B.clear(),this.#G+=1)),e&&this.#U.close({restoreFocus:!1}),this.element.dataset.readonly=String(e),this.render())}focusFirstCell(){let t=this.#X(this.#m())[0],n=this.#ne(this.#m())[0];if(!t||!n){this.#t.columns.length===0?this.#Ct():this.#De();return}this.focusCell(t.id,n.id,"start")}focusCell(e,t,n="end"){let o=this.#u.get(q(e,t))?.[0];if(!o)return;let s=o.text??o.input??o.button??o.progress;if(!s)return;s.focus(),o.text&&Pe(o.text,n);let r=o.td.closest(".nb-db-group")?.dataset.group;this.#l={rowId:e,columnId:t,...r!==void 0?{groupKey:r}:{}},this.#Ie()}destroy(){this.#i(),this.#We(),this.#v.abort(),this.#C.abort(),this.#w.abort(),this.#T?.disconnect(),this.#T=null,this.#f?.removeEventListener("change",this.#fe),this.#f=null,this.#b.clear(),this.#p.clear(),this.#k=null,this.#F=null,this.#A=null,this.#Y.destroy(),this.#M.destroy(),this.#x.destroy(),this.#U.destroy(),this.element.remove()}#te(){let e=this.#s?this.#N:null;if(this.#F&&this.#F.data===this.#t&&this.#F.searchQuery===this.#O&&this.#F.readonly===this.#s&&this.#F.readonlyActiveViewId===e&&this.#F.overrideVersion===this.#G)return this.#F;let t=fi(this.#t).map((o,s)=>({...o,id:o.id??(s===0?"view-default":`view-${s}`),name:o.name??(o.type==="board"?"Board":"Table"),filters:o.filters??[]})),n=(e!==null?t.find(o=>o.id===e):void 0)??t.find(o=>o.id===this.#t.activeViewId)??t[0];return this.#F={data:this.#t,searchQuery:this.#O,readonly:this.#s,readonlyActiveViewId:e,overrideVersion:this.#G,views:t,activeView:n,rowsByViewId:new Map,groupsByViewId:new Map,statesByViewId:new Map},this.#F}#K(){return this.#te().views}#m(){return this.#te().activeView}#se(e){let t=this.#m(),n=this.#K().map(a=>{if(a.id!==t.id)return a;let l={...a,...e,id:t.id,name:e.name??a.name};return"coverColumnId"in e&&!e.coverColumnId&&delete l.coverColumnId,l}),{view:o,sort:s,...r}=this.#t;this.#e.commit({...r,views:n,activeViewId:t.id})}#Je(e){if(e===this.#m().id)return;if(this.#s){this.#N=e,this.render();return}let{view:t,sort:n,...o}=this.#t;this.#e.commit({...o,views:this.#K(),activeViewId:e})}#re(e=this.#m()){return this.#ue(e).map(t=>{let n={id:t.column.id,width:t.width};return t.hide&&(n.hide=!0),t.stat&&(n.stat=t.stat),n})}#Ae(e,t,n,o=180,s){return this.#K().map(r=>{let a=this.#re(r);if(a.some(d=>d.id===e))return r;let l=t?a.findIndex(d=>d.id===t):a.length;l<0?l=a.length:n&&(l+=1);let c=s?a.find(d=>d.id===s):void 0;return a.splice(l,0,{...c??{id:e,width:o},id:e}),{...r,columns:a}})}#ge(e,t,n={}){let o=this.#m(),s=this.#re(o),r=s.findIndex(c=>c.id===e);if(r<0)return;let a=s[r];if(a&&(s[r]={...a,...t,id:a.id,...t.width!==void 0?{width:t.width}:{}}),n.move){let c=r+n.move;if(c>=0&&c<s.length){let[d]=s.splice(r,1);d&&s.splice(c,0,d)}}let l=s.filter(c=>c.hide).map(c=>c.id);this.#se({columns:s,...l.length>0?{hiddenColumns:l}:{hiddenColumns:[]}})}#we(e){let t=e.conditions.filter(o=>o.type!=="group"),n=this.#m();e.conditions.length>0?this.#R.add(n.id):this.#R.delete(n.id),this.#se({filter:e,filters:t,filterMode:e.op})}#me(e,t){if(this.#s){this.#B.set(e,{...this.#B.get(e)??{},...t}),this.#G+=1,this.render();return}let n=this.#m(),o=dn(n.groupProperties??[],this.#j(n).map(r=>r.key));o.some(r=>r.key===e)||o.push({key:e});let s=o.findIndex(r=>r.key===e);if(s>=0){let r=o[s];r&&(o[s]={...r,...t})}this.#se({groupProperties:o})}#ue(e=this.#m()){let t=this.#te(),n=e.id??"",o=t.statesByViewId.get(n);if(o)return o;let s=gi(this.#t,e);return t.statesByViewId.set(n,s),s}#ne(e=this.#m()){return mi(this.#t,e)}#ke(e=this.#m()){return Gt(this.#t,e)}#He(e){let t=this.#te(),n=e.id??"",o=t.rowsByViewId.get(n);if(o)return o;let s=xi(this.#t,e),r=this.#O.trim().length>0?cr(this.#t,s,this.#O):s,a={filtered:s,matched:r};return t.rowsByViewId.set(n,a),a}#X(e=this.#m()){return this.#He(e).matched}#j(e=this.#m()){let t=this.#te(),n=e.id??"",o=t.groupsByViewId.get(n);if(o)return o;let{filtered:s,matched:r}=this.#He(e),a=r!==s?new Set(r.map(h=>h.id)):null,l=this.#s&&this.#B.size>0,c=yi(this.#t,e,s),d=this.#t.columns.find(h=>h.id===e.groupBy);for(let h of c)(!d||d.type==="checkbox"||!h.key)&&(h.label=this.#e.t(h.label));let p=a||l?c.map(h=>{let b=l?this.#B.get(h.key):void 0;return{...h,...b?.hide!==void 0?{hidden:b.hide}:{},...b?.collapsed!==void 0?{collapsed:b.collapsed}:{},...a?{rows:h.rows.filter(f=>a.has(f.id))}:{}}}):c,u=e.hideEmptyGroups?p.filter(h=>h.rows.length>0):p;return t.groupsByViewId.set(n,u),u}#Me(e){let t=e.views??(e.view?[e.view]:[]);return JSON.stringify({readonly:this.#s,variant:e.variant,columns:e.columns.map(n=>[n.id,n.name,n.type,n.options?.join("")??"",n.data??null]),rows:e.rows.map(n=>n.id),activeViewId:e.activeViewId??null,titleColumnId:e.titleColumnId??null,views:t.map(n=>({id:n.id??null,name:n.name??null,type:n.type,filter:n.filter??null,filters:n.filters,filterMode:n.filterMode??"and",groupBy:n.groupBy??null,groupProperties:n.groupProperties??[],hideEmptyGroups:n.hideEmptyGroups===!0,sorts:n.sorts??(n.sort?[n.sort]:[]),columns:n.columns??[],hiddenColumns:n.hiddenColumns??[],stats:n.stats??{},header:n.header??null,coverColumnId:n.coverColumnId??null})),sort:e.sort??null})}#Se(e=this.#m()){return e.type==="board"||e.groupBy?this.#j(e).map(t=>`${t.key}:${t.rows.map(n=>n.id).join(",")}`).join(""):this.#X(e).map(t=>t.id).join("")}render(){let e=this.#U.rowId;e&&!this.#t.rows.some(f=>f.id===e)&&this.#U.close(),this.#Y.destroy(),this.#We(),this.#v.abort(),this.#v=new AbortController,this.#C.abort(),this.#C=new AbortController,this.#x.closePopover(),this.#M.clearPendingMarks();let t=this.element.contains(this.element.getRootNode().activeElement),n=this.#m();this.#a=this.#Me(this.#t),this.#E=this.#Se(n),this.element.dataset.readonly=String(this.#s),this.element.dataset.view=n.type,this.element.replaceChildren(),this.#M.resetToolbar(),this.#A=null;let o=x("div","nb-db-head"),s=x("div","nb-db-head-top"),r=x("span","nb-db-title"),a=re(this.#t.variant==="table"?"table":"database"),l=x("input","nb-db-title-input");l.value=this.#t.title??"",l.placeholder=this.#t.variant==="table"?this.#e.t("Untitled table"):this.#e.t("Untitled database"),l.disabled=this.#s,l.setAttribute("aria-label",this.#e.t("Database title")),l.addEventListener("input",()=>{let f=l.value.replace(/\r?\n/gu," ").slice(0,200);(this.#t.title??"")!==f&&this.#e.commit({...this.#t,title:f},{mergeKey:"db:title"})},{signal:this.#C.signal}),this.#g=l,r.append(a,l);let c=x("span","nb-db-count");this.#S=c;let d=x("div","nb-db-tools");if(this.#$(n,d),!this.#s){let f=L("nb-db-btn nb-db-new-record-toolbar",{icon:"plus",label:this.#e.t("New Record"),title:this.#e.t("Add record")});f.addEventListener("click",()=>{let m=this.#De();m&&requestAnimationFrame(()=>this.#U.open(m))},{signal:this.#C.signal}),d.append(f)}s.append(r,c);let p=x("div","nb-db-bar");p.append(this.#Ne(n),d),o.append(s,p);let u=x("div","nb-db-scroll");u.dataset.view=n.type,this.#A=u;let h=x("div","nb-db-fill-handle");h.dataset.visible="false",h.setAttribute("role","button"),h.setAttribute("aria-label",this.#e.t("Fill selected cells")),h.addEventListener("pointerdown",f=>{f.preventDefault(),f.stopPropagation(),this.#Xe()},{signal:this.#C.signal}),this.element.append(h),this.#he=h,u.addEventListener("scroll",()=>this.#Ye(),{signal:this.#C.signal,passive:!0}),window.addEventListener("scroll",()=>this.#Ye(),{signal:this.#C.signal,passive:!0});let b=this.#le(n);if(this.element.append(o),this.#T&&(this.#T.disconnect(),this.#T.observe(o)),b&&this.element.append(b),this.element.append(u),this.#_(),n.type==="table"&&this.#I){let f=this.#I;this.#I=null,this.focusCell(f.rowId,f.columnId,f.at)}else if(n.type==="table"&&t&&this.#l)this.focusCell(this.#l.rowId,this.#l.columnId,"end");else if(n.type==="board"&&this.#P){let f=this.#P;this.#P=null,requestAnimationFrame(()=>{let m=this.element.querySelector(`.nb-db-card[data-row-id="${CSS.escape(f)}"] .nb-db-card-title`);!m||m.contentEditable!=="true"||(m.focus(),Pe(m,"end"))})}this.#k=this.#t}#_(){let e=this.#A;if(!e)return;let t=this.#m();this.#Y.destroy(),this.#We(),this.#v.abort(),this.#v=new AbortController,this.#x.closePopover(),this.#M.clearPendingMarks(e),this.#u.clear(),this.#b.clear(),this.#p.clear(),this.#Ge(),this.#H=[],this.#E=this.#Se(t),e.dataset.view=t.type,e.replaceChildren(t.type==="board"?this.#Y.render(t):this.#ce(t)),this.#tt(t),this.#U.sync(),this.#Fe(),this.#k=this.#t}#le(e){let t=pt(e);if(t.conditions.length===0)return null;let n=this.#m().id;if(!this.#s&&!this.#R.has(n))return null;let o=x("div","nb-db-filter-bar");o.id=`${this.#be}-filters`,o.setAttribute("role","region"),o.setAttribute("aria-label",this.#e.t("Active filters"));for(let s of t.conditions){let r;if(s.type==="group"){let l=s.conditions.length;r=this.#e.t(l===1?"{count} rule":"{count} rules",l)}else{let l=this.#t.columns.find(d=>d.id===s.columnId);if(!l)continue;let c=this.#e.t(Do[s.operator]??s.operator);r=`${l.name} ${c}${s.value?` ${s.value}`:""}`}let a=L("nb-db-filter-chip",{text:r});a.addEventListener("click",()=>this.#x.openFilterPopover(a),{signal:this.#C.signal}),o.append(a)}if(!this.#s){let s=L("nb-db-filter-add-chip",{text:this.#e.t("+ Add filter")});s.addEventListener("click",()=>this.#x.openFilterPopover(s),{signal:this.#C.signal}),o.append(s)}return o}#Ne(e){let t=x("div","nb-db-viewbar");t.setAttribute("role","tablist"),t.setAttribute("aria-label",this.#e.t("Database views"));for(let n of this.#K()){let o=L("nb-db-viewtab",{title:n.name,dataset:{active:String(n.id===e.id)}});o.setAttribute("role","tab"),o.setAttribute("aria-selected",String(n.id===e.id));let s=re(n.type==="board"?"database":"table","nb-db-viewtab-icon");o.append(s,x("span",void 0,n.name)),o.addEventListener("click",()=>{n.id===e.id?this.#x.openViewMenu(o):this.#Je(n.id)},{signal:this.#C.signal}),t.append(o)}if(!this.#s){let n=L("nb-db-viewtab nb-db-viewadd",{text:"+",title:this.#e.t("Add view"),ariaLabel:this.#e.t("Add view")});n.addEventListener("click",()=>this.#x.openAddViewMenu(n),{signal:this.#C.signal}),t.append(n)}return t}#$(e,t){if(!this.#s){let o=this.#m().id,s=pt(e).conditions.length,r=L("nb-db-btn",{icon:"filter",labelClass:"nb-db-btn-label",label:s>0?this.#e.t("Filter ({count})",s):this.#e.t("Filter"),title:this.#e.t("Filter rows"),ariaLabel:s>0?this.#e.t("Filter, {count} active",s):this.#e.t("Filter rows"),dataset:{active:String(s>0),filterToggle:"true"}});if(s>0){let a=this.#R.has(o);r.setAttribute("aria-expanded",String(a)),a?r.setAttribute("aria-controls",`${this.#be}-filters`):r.removeAttribute("aria-controls")}r.addEventListener("click",()=>{if(pt(e).conditions.length===0){this.#x.openFilterPopover(r);return}this.#R.has(o)?this.#R.delete(o):this.#R.add(o),this.render(),requestAnimationFrame(()=>{this.element.isConnected&&this.element.querySelector('[data-filter-toggle="true"]')?.focus()})},{signal:this.#C.signal}),t.append(r)}if(this.#rt(t),this.#s)return;let n=z("nb-db-btn nb-db-viewmore","more",this.#e.t("View settings"));n.addEventListener("click",()=>this.#x.openViewMenu(n),{signal:this.#C.signal}),t.append(n)}#rt(e){let t=x("div","nb-db-search-wrap"),n=z("nb-db-search-toggle","search",this.#e.t("Search"),{title:this.#e.t("Search rows")}),o=x("input","nb-db-search");o.type="search",o.placeholder=this.#e.t("Search"),o.value=this.#O,o.setAttribute("aria-label",this.#e.t("Search rows"));let s=z("nb-db-search-clear","x",this.#e.t("Clear search")),r=d=>{this.#Z=d,t.dataset.open=String(d),n.setAttribute("aria-expanded",String(d)),s.tabIndex=d?0:-1};r(this.#Z||this.#O.length>0);let a=!1,l=()=>{r(!0),this.#O=o.value,this.#_()},c=()=>{a=!1,o.value="",this.#O="",r(!0),o.focus(),this.#_()};n.addEventListener("click",()=>{r(!0),o.focus()},{signal:this.#C.signal}),o.addEventListener("focus",()=>r(!0),{signal:this.#C.signal}),o.addEventListener("blur",()=>{!t.isConnected||o.value||r(!1)},{signal:this.#C.signal}),o.addEventListener("compositionstart",()=>{a=!0},{signal:this.#C.signal}),o.addEventListener("compositionend",()=>{a=!1,l()},{signal:this.#C.signal}),o.addEventListener("input",d=>{a||d.isComposing||l()},{signal:this.#C.signal}),o.addEventListener("keydown",d=>{if(!(a||this.#M.isComposingKey(d,o))&&d.key==="Escape"){if(d.preventDefault(),d.stopPropagation(),o.value){c();return}r(!1),o.blur(),n.focus()}},{signal:this.#C.signal}),s.addEventListener("mousedown",d=>d.preventDefault(),{signal:this.#C.signal}),s.addEventListener("click",()=>{if(!o.value&&!this.#O){r(!1),o.blur(),n.focus();return}c()},{signal:this.#C.signal}),t.append(n,o,s),e.append(t)}#Qe(e){let t=e==="board"?"Board":"Table",n=new Set(this.#K().map(s=>s.name));if(!n.has(t))return t;let o=2;for(;n.has(`${t} ${o}`);)o+=1;return`${t} ${o}`}#Le(e){if(this.#K().length>=100)return;let t=hi(e,this.#Qe(e));if(t.columns=this.#re().map(a=>({id:a.id,...a.width!==void 0?{width:a.width}:{}})),e==="board"){let a=this.#de();a&&(t.groupBy=a)}let n=[...this.#K(),t],{view:o,sort:s,...r}=this.#t;this.#e.commit({...r,views:n,activeViewId:t.id})}#Ze(e){let t=this.#K(),n=this.#m(),o=t.findIndex(p=>p.id===n.id),s=o+e;if(o<0||s<0||s>=t.length)return;let r=[...t],[a]=r.splice(o,1);if(!a)return;r.splice(s,0,a);let{view:l,sort:c,...d}=this.#t;this.#e.commit({...d,views:r,activeViewId:a.id})}#ce(e){let t=x("div","nb-db-table-area"),n=this.#ne(e);if(e.groupBy){let o=this.#j(e);if(o.length===0)return t.append(x("div","nb-db-empty",this.#e.t("No groups"))),t;let s=o.filter(r=>!r.hidden);if(s.length===0)return t.append(x("div","nb-db-empty",this.#e.t("All groups are hidden"))),t;for(let r of s){let a=x("section","nb-db-group");a.dataset.group=r.key;let l=x("div","nb-db-group-head"),c=!!r.collapsed,d=L("nb-db-group-toggle",{ariaLabel:c?this.#e.t("Expand group"):this.#e.t("Collapse group")});d.setAttribute("aria-expanded",String(!c)),d.append(x("span","nb-db-group-chevron",c?"▸":"▾")),d.addEventListener("click",u=>{u.stopPropagation(),this.#me(r.key,{collapsed:!c})},{signal:this.#v.signal});let p=z("nb-db-group-add","plus",this.#e.t("Add row to {name}",r.label||this.#e.t("group")),{title:this.#e.t("Add row to group"),disabled:this.#s});p.addEventListener("click",u=>{u.stopPropagation(),this.#De(void 0,r.key)},{signal:this.#v.signal}),l.append(d,x("span","nb-db-group-label",r.label||this.#e.t("No value")),x("span","nb-db-group-count",String(r.rows.length)),p),l.addEventListener("click",()=>{this.#me(r.key,{collapsed:!c})},{signal:this.#v.signal}),a.append(l),c||a.append(this.#Ce(e,n,r.rows,r.key)),t.append(a)}return t}return t.append(this.#Ce(e,n,this.#X(e))),t}#Ce(e,t,n,o){let s=x("table","nb-db-table");s.setAttribute("aria-label",this.#t.title?.trim()||this.#e.t("Database"));let r=this.#ue(e).filter(c=>t.some(d=>d.id===c.column.id)),a=this.#ke(e),l=a&&t.some(c=>c.id===a.id)?a.id:t[0]?.id;return s.append(this.#xe(r),this.#ae(e,r),this.#Ot(t,n,l,o),this.#L(t,n,r,o)),s}#xe(e){let t=document.createElement("colgroup"),n=document.createElement("col");n.style.width="24px",t.append(n);for(let s of e){let r=document.createElement("col");r.style.width=`${s.width}px`,this.#H.push(r),t.append(r)}t.append(document.createElement("col"));let o=document.createElement("col");return o.style.width="40px",t.append(o),t}#ae(e,t){let n=document.createElement("thead"),o=document.createElement("tr");o.append(x("th","nb-db-handle nb-db-corner"));let s=Me(e),r=new Map(t.map(d=>[d.column.id,d.column]));for(let d of t){let p=d.column,u=x("th","nb-db-th");u.scope="col",u.dataset.columnId=p.id;let h=L("nb-db-col-head",{ariaLabel:this.#e.t("Edit column {name}",p.name),disabled:this.#s}),b=re(Ot[p.type]??"text","nb-db-typeicon");h.append(b,x("span","nb-db-colname",p.name));let f=s.findIndex(y=>y.columnId===p.id);if(f>=0){let y=s[f]?.direction==="desc"?"↓":"↑";h.append(x("span","nb-db-sort",s.length>1?`${f+1}${y}`:y))}let m=re("chevron","nb-db-colhead-chevron");h.append(m);let g=x("span","nb-db-resizer");g.setAttribute("role","separator"),g.setAttribute("aria-orientation","vertical"),g.setAttribute("aria-label",this.#e.t("Resize {name}",p.name)),u.append(h,g),o.append(u)}let a=x("th","nb-db-spacer");a.setAttribute("aria-hidden","true"),o.append(a);let l=x("th","nb-db-add-column-head");this.#s||l.append(z("nb-db-add-column","plus",this.#e.t("Add column"))),o.append(l),n.append(o);let c=this.#v.signal;return n.addEventListener("click",d=>{let p=d.target;if(!p)return;if(p.closest(".nb-db-add-column")){this.#Ct();return}let u=p.closest(".nb-db-col-head"),h=u?.closest("th.nb-db-th")?.dataset.columnId;u&&h&&this.#x.openColumnPopover(h,u)},{signal:c}),n.addEventListener("contextmenu",d=>{if(this.#s||d.shiftKey)return;let p=d.target?.closest("th.nb-db-th[data-column-id]");p?.dataset.columnId&&(d.preventDefault(),d.stopPropagation(),this.#x.openColumnPopover(p.dataset.columnId,yt(d.clientX,d.clientY)))},{signal:c}),n.addEventListener("pointerdown",d=>{let p=d.target;if(!p)return;let h=p.closest("th.nb-db-th[data-column-id]")?.dataset.columnId;if(h){if(p.closest(".nb-db-resizer")){let b=r.get(h);b&&this.#z(d,b);return}this.#Be(d,h)}},{signal:c}),n}#Ot(e,t,n,o){let s=document.createElement("tbody");for(let a of t)s.append(this.#V(a,e,n));if(t.length===0){let a=x("tr","nb-db-empty-row"),l=x("td","nb-db-empty",this.#s?this.#e.t("No rows"):this.#e.t("No rows yet. Add one below."));l.colSpan=Math.max(1,e.length+3),a.append(l),s.append(a)}let r=this.#v.signal;return s.addEventListener("pointerdown",a=>{let l=a.target;if(!l)return;let c=l.closest(".nb-db-row-grip");if(c){let p=c.closest("tr[data-row-id]")?.dataset.rowId;p&&this.#xt(a,p,o);return}if(l.closest(".nb-db-row-ops"))return;let d=l.closest("td.nb-db-cell[data-row-id][data-column-id]");d?.dataset.rowId&&d.dataset.columnId&&this.#ot(a,d,d.dataset.rowId,d.dataset.columnId)},{signal:r}),s.addEventListener("click",a=>{let l=a.target;if(!l)return;let c=l.closest(".nb-db-row-expand");if(c){a.stopPropagation();let h=c.closest("tr[data-row-id]")?.dataset.rowId;h&&this.#U.open(h);return}let d=l.closest(".nb-db-rowmenu");if(d){a.stopPropagation();let h=d.closest("tr[data-row-id]")?.dataset.rowId;h&&this.#x.openRowPopover(h,d);return}let p=l.closest(".nb-db-row-check");if(p){a.preventDefault();let h=p.closest("tr[data-row-id]")?.dataset.rowId;h&&this.#Re(h);return}let u=l.closest(".nb-db-row-grip");if(u){let h=u.closest("tr[data-row-id]")?.dataset.rowId;h&&this.#Re(h)}},{signal:r}),s.addEventListener("contextmenu",a=>{if(this.#s||a.shiftKey)return;let l=a.target?.closest("tr[data-row-id]");l?.dataset.rowId&&(a.preventDefault(),a.stopPropagation(),this.#M.hideToolbar(),this.#x.openRowPopover(l.dataset.rowId,yt(a.clientX,a.clientY)))},{signal:r}),s}#V(e,t,n){let o=document.createElement("tr");o.dataset.rowId=e.id,o.classList.toggle("is-row-selected",this.#c.has(e.id));let s=x("td","nb-db-handle");if(!this.#s){let r=z("nb-db-row-grip","more",this.#e.t("Select row")),a=z("nb-db-row-check","checkboxSquare",this.#e.t("Select row"),{dataset:{rowId:e.id}});a.setAttribute("role","checkbox"),a.setAttribute("aria-checked",String(this.#c.has(e.id))),s.append(r,a)}o.append(s);for(let r of t){let a=this.#Ut(e,r);r.id===n&&(a.classList.add("has-row-ops"),a.append(this.#y())),o.append(a)}return o.append(x("td","nb-db-spacer"),x("td","nb-db-add-cell")),o}#y(){let e=x("div","nb-db-row-ops");return e.append(z("nb-db-row-expand","expand",this.#e.t("Expand row"))),this.#s||e.append(z("nb-db-rowmenu","more",this.#e.t("Row actions"))),e}#L(e,t,n,o){let s=document.createElement("tfoot");if(n.length>0){let r=document.createElement("tr");r.append(x("td","nb-db-handle nb-db-foot-handle"));for(let a of n){let l=x("td","nb-db-foot"),c=a.stat,d=L("nb-db-stat",{text:c?`${this.#e.t(En[c])}: ${Ln(t,a.column,c)}`:this.#e.t("Calculate"),disabled:this.#s,dataset:{statColumn:a.column.id,calculated:String(!!c)}});d.addEventListener("click",()=>this.#x.openStatPopover(a.column.id,d,t),{signal:this.#v.signal}),l.append(d),r.append(l)}r.append(x("td","nb-db-spacer"),x("td","nb-db-foot nb-db-add-cell")),s.append(r)}if(!this.#s){let r=x("tr","nb-db-new-record-row"),a=document.createElement("td");a.colSpan=Math.max(1,e.length+3);let l=L("nb-db-new-record"),c=re("plus","nb-db-new-record-label");c.append(x("span",void 0,this.#e.t("New Record"))),l.append(c),l.addEventListener("click",()=>this.#De(void 0,o),{signal:this.#v.signal}),a.append(l),r.append(a),s.append(r)}return s}#at(e){this.#s||(e?this.#e.redo():this.#e.undo(),this.#Y.syncValues(!0))}#de(){let e=this.#ne();return e.find(t=>["select","multi-select","checkbox"].includes(t.type))?.id??e[0]?.id}#z(e,t){if(this.#s)return;let n=this.#ne(this.#m()).findIndex(a=>a.id===t.id),o=this.#H[n];if(!o)return;e.preventDefault(),e.stopPropagation();let s=e.clientX,r=o.getBoundingClientRect().width;_e(this.#v.signal,a=>{let l=Math.max(In,Math.min(Mn,Math.round(r+a.clientX-s)));o.style.width=`${l}px`},()=>{let a=Number.parseFloat(o.style.width);Number.isFinite(a)&&this.#ct(t.id,a)})}#lt(e,t){let n=this.#m();if(!n.groupBy)return;let o=this.#j(n),s=o.findIndex(u=>u.key===e),r=s+t;if(s<0||r<0||r>=o.length)return;let a=o.map(u=>u.key),[l]=a.splice(s,1);if(l===void 0)return;a.splice(r,0,l);let c=n.groupProperties??[],d=new Map(c.map(u=>[u.key,u])),p=$t(c.map(u=>u.key),a);this.#se({groupProperties:p.map(u=>d.get(u)??{key:u})})}#Re(e){this.#s||(this.#c.has(e)?this.#c.delete(e):this.#c.add(e),this.#Fe(),this.element.focus({preventScroll:!0}))}#Fe(){for(let e of this.element.querySelectorAll(".nb-db-table tbody tr[data-row-id]")){let t=e.dataset.rowId?this.#c.has(e.dataset.rowId):!1;e.classList.toggle("is-row-selected",t),e.querySelector(".nb-db-row-check")?.setAttribute("aria-checked",String(t))}this.#Ie()}#h(){let e=this.#oe();if(e.length===0)return;let t=new Set(e.map(n=>n.id));for(let n of t)this.#c.delete(n);this.#nt(t)}#oe(){if(this.#c.size===0)return[];let e=new Set,t=[];for(let n of this.#qe(this.#m()))!this.#c.has(n.id)||e.has(n.id)||(e.add(n.id),t.push(n));return t}#Oe(e){let t=this.#t.columns.find(o=>o.id===e);if(!t)return;let n=pt(this.#m());this.#we({...n,conditions:[...n.conditions,Un(t)]})}#mt(e,t){this.#ge(e,{},{move:t})}#$e(e,t){let n=e.clientX,o=e.clientY,s=!1;_e(this.#v.signal,r=>{Math.abs(r.clientX-n)<6&&Math.abs(r.clientY-o)<6||(s=!0)},r=>{s&&(this.#Q=!0,window.setTimeout(()=>{this.#Q=!1},0),t(r))})}#Be(e,t){this.#s||e.button!==0||e.target?.closest(".nb-db-resizer")||this.#$e(e,n=>{let o=this.#$t(n);o&&o!==t&&this.#et(t,o)})}#$t(e){for(let t of e.composedPath())if(t instanceof HTMLElement&&t.classList.contains("nb-db-th"))return t.dataset.columnId}#et(e,t){let n=this.#m(),o=this.#re(n),s=o.findIndex(l=>l.id===e),r=o.findIndex(l=>l.id===t);if(s<0||r<0||s===r)return;let[a]=o.splice(s,1);a&&(o.splice(r,0,a),this.#se({columns:o}))}#xt(e,t,n){this.#s||e.button!==0||this.#$e(e,o=>{let s=this.#yt(o);s&&s!==t&&this.#Ve(t,s,n)})}#yt(e){for(let t of e.composedPath())if(t instanceof HTMLTableRowElement)return t.dataset.rowId}#Ve(e,t,n){let o=this.#m();if(o.type==="table"&&o.groupBy){if(Me(o).length>0)return;let c=this.#j(o),d=n!==void 0?c.find(w=>w.key===n):c.find(w=>w.rows.some(C=>C.id===e));if(!d?.rows.some(w=>w.id===t))return;let p=[...d.rows],u=p.findIndex(w=>w.id===e),h=p.findIndex(w=>w.id===t);if(u<0||h<0||u===h)return;let[b]=p.splice(u,1);if(!b)return;p.splice(h,0,b);let f=dn(o.groupProperties??[],c.map(w=>w.key)),m=f.find(w=>w.key===d.key)?.manuallyCardSort??[],g=$t(m,p.map(w=>w.id)),y=f.map(w=>w.key===d.key?{...w,manuallyCardSort:g}:w),k=this.#K().map(w=>w.id===o.id?{...w,groupProperties:y}:w);this.#e.commit({...this.#t,views:k});return}let s=[...this.#t.rows],r=s.findIndex(c=>c.id===e),a=s.findIndex(c=>c.id===t);if(r<0||a<0||r===a)return;let[l]=s.splice(r,1);l&&(s.splice(a,0,l),this.#e.commit({...this.#t,rows:s}))}#ct(e,t){let n=Math.max(In,Math.min(Mn,Math.round(t))),o=this.#m(),s=this.#K().map(r=>{let a=this.#re(r).map(l=>r.id===o.id&&l.id===e?{...l,width:n}:l);return{...r,columns:a}});this.#e.commit({...this.#t,columns:this.#t.columns.map(r=>r.id===e?{...r,width:n}:r),views:s,activeViewId:o.id})}#vt(e){if(this.#t.columns.length>=200)return;let t=this.#t.columns.find(c=>c.id===e);if(!t)return;let n=this.#t.columns.findIndex(c=>c.id===e),o=De(`${t.name} copy`,t.type,t.options??[],t.data);if(t.formula&&(o.formula={...t.formula}),t.relation){let{syncedColumnId:c,...d}=t.relation;o.relation=d}let s=[...this.#t.columns];s.splice(n+1,0,o);let r=this.#t.rows.map(c=>{let d=c.cells[t.id];return d?{...c,cells:{...c.cells,[o.id]:Yt(d)}}:c}),a=this.#m(),l=this.#Ae(o.id,e,!0,180,e);this.#e.commit({...this.#t,columns:s,rows:r,views:l,activeViewId:a.id})}#tt(e=this.#m()){if(!this.#S)return;let t=this.#t.rows.length,n=this.#X(e).length,{t:o}=this.#e,s=n===t?String(t):o("{shown} of {total}").replaceAll("{shown}",String(n)).replaceAll("{total}",String(t)),r=this.#t.columns.length,a=o(n===1&&t===1?"{count} row":"{count} rows",s),l=o(r===1?"{count} column":"{count} columns",r);this.#S.textContent=`${a} · ${l}`}#wt(e,t){let n=this.#u.get(e);n?n.push(t):this.#u.set(e,[t])}#pe(e,t){return this.#t.rows.find(n=>n.id===e)?.cells[t]}#Pe(e,t,n){let o=e.closest(".nb-db-group")?.dataset.group;this.#l={rowId:t,columnId:n,...o!==void 0?{groupKey:o}:{}}}#Vt(){let e=this.#g;if(!e)return;let t=this.#t.title??"";e.value!==t&&(e.value=t)}#ze(){let e=this.element.getRootNode(),t=this.#k,n=t!==null&&t.columns===this.#t.columns,o=t?new Map(t.rows.map(r=>[r.id,r])):null,s=t&&!n?new Map(t.columns.map(r=>[r.id,r])):null;for(let r of this.#t.rows){let a=o?.get(r.id);if(!(a===r&&n))for(let l of this.#t.columns){let c=r.cells[l.id];if(a&&(n?l:s?.get(l.id))===l&&a.cells[l.id]===c)continue;let d=this.#u.get(q(r.id,l.id));if(!d)continue;let p=l.type==="checkbox"?"":c?.text??"";for(let u of d){if(u.text&&!this.#M.isComposing(u.text)){let h=u.text,b=(g,y)=>{let k=e.activeElement===h,w=k?ge(h):null;g(),k&&w&&Ie(h,Math.min(w.start,y),Math.min(w.end,y))},f=h.dataset.richText==="true",m=f?Ce(c?.runs):"";if(f&&h.dataset.runs!==m){let g=c?.runs?B(c.runs):p.length;b(()=>un(h,c,this.#e.resolvePage),g)}else(!f||!c?.runs)&&h.textContent!==p&&b(()=>{h.textContent=p},p.length)}if(u.input){let h=l.type==="number"&&!u.input.matches(":focus")?ke(p,l):p;u.input.value!==h&&(u.input.value=h)}u.button&&this.#q(u.button,l,c),u.progress&&l.type==="progress"&&pn(u.progress,p,l.name)}}}this.#Vt(),this.#Y.syncValues(),this.#zt(),this.#U.sync(),this.#tt(this.#m()),this.#k=this.#t}#zt(){let e=this.#m(),t=this.#ue(e),n=new Map,o=!1;for(let r of t)n.set(r.column.id,r),!r.hide&&r.stat&&(o=!0);if(!o){for(let r of this.element.querySelectorAll(".nb-db-table .nb-db-stat[data-stat-column]"))r.dataset.calculated!=="false"&&(r.dataset.calculated="false",r.textContent=this.#e.t("Calculate"));return}let s=null;for(let r of this.element.querySelectorAll(".nb-db-table")){let a=r.closest(".nb-db-group")?.dataset.group,l=null;for(let c of r.querySelectorAll(".nb-db-stat[data-stat-column]")){let d=c.dataset.statColumn,p=d?n.get(d):void 0;if(!p)continue;let u=p.stat;if(!u){c.dataset.calculated!=="false"&&(c.dataset.calculated="false",c.textContent=this.#e.t("Calculate"));continue}l||(a===void 0?l=this.#X(e):(s??=this.#j(e),l=s.find(h=>h.key===a)?.rows??[])),c.dataset.calculated="true",c.textContent=`${this.#e.t(En[u])}: ${Ln(l,p.column,u)}`}}}#Ut(e,t){let n=x("td",`nb-db-cell nb-db-cell-${t.type}`);n.dataset.rowId=e.id,n.dataset.columnId=t.id;let o=e.cells[t.id],s=q(e.id,t.id),r={td:n};return t.type==="checkbox"?this.#Ue(n,r,e,t,o):t.type==="progress"?this.#Ke(n,r,e,t,o):t.type==="select"||t.type==="multi-select"||t.type==="files"||t.type==="people"||Ke(t)||t.type==="image"?this.#dt(n,r,e,t,o):t.type==="number"||t.type==="date"?this.#kt(n,r,e,t,o):this.#Kt(n,r,e,t,o),this.#wt(s,r),n}#Ue(e,t,n,o,s){let r=this.#v.signal,a=z("nb-db-check","check",o.name,{disabled:this.#s});a.setAttribute("role","checkbox"),a.setAttribute("aria-checked",String(!!s?.checked)),a.addEventListener("click",l=>{l.preventDefault();let c=a.getAttribute("aria-checked")!=="true";a.setAttribute("aria-checked",String(c)),this.#ie(n.id,o.id,{...s?.text?{text:s.text}:{},checked:c},`db:${n.id}:${o.id}`)},{signal:r}),a.addEventListener("keydown",l=>this.#ye(l,n.id,o.id,"checkbox"),{signal:r}),e.append(a),t.button=a}#q(e,t,n){let o=n?.text??"";switch(t.type){case"formula":e.textContent=me(n,"formula");let s=/^#(?:SYNTAX|REF|CYCLE|TYPE|DIV0|LIMIT)$/.test(o);e.classList.toggle("nb-db-error",s),e.title=s?this.#e.t("Formula error ")+o:this.#e.t("Edit formula");break;case"relation":gs(this.#e.t,e,n?.values??[],t.name);break;case"checkbox":e.setAttribute("aria-checked",String(!!n?.checked));break;case"select":na(this.#e.t,e,o,t.options,t.name);break;case"multi-select":gs(this.#e.t,e,n?.values??[],t.name);break;case"files":Mo(this.#e.t,e,n?.files??[],t.name);break;case"people":So(this.#e.t,e,n?.people??[],t.name);break;case"image":zn(this.#e.t,e,this.#e.mediaUrl(o,"image"),t.name);break}}#dt(e,t,n,o,s){let r=this.#v.signal,a=o.type==="select"?"nb-db-select":o.type==="image"?"nb-db-select nb-db-image-cell":"nb-db-select nb-db-multi",l=L(a,{disabled:this.#s});this.#q(l,o,s);let c=()=>{Ke(o)?this.#x.openComputed(o.id,l,o.type==="relation"?n.id:void 0):o.type==="select"?this.#x.openSelectPopover(o.id,n.id,l):o.type==="image"?this.#x.openImagePopover(o.id,n.id,l):o.type==="multi-select"?this.#x.openMultiSelectPopover(o.id,n.id,l):o.type==="files"?this.#x.openFilesPopover(o.id,n.id,l):this.#x.openPeoplePopover(o.id,n.id,l)};l.addEventListener("click",c,{signal:r}),l.addEventListener("keydown",d=>{if(!(d.metaKey||d.ctrlKey)&&d.key==="Enter"&&!d.shiftKey){d.preventDefault(),c();return}this.#ye(d,n.id,o.id,o.type)},{signal:r}),e.append(l),t.button=l}#Ke(e,t,n,o,s){let r=this.#v.signal,a=x("div","nb-db-progress");a.setAttribute("role","slider"),a.setAttribute("aria-valuemin","0"),a.setAttribute("aria-valuemax","100"),a.tabIndex=this.#s?-1:0,this.#s&&a.setAttribute("aria-disabled","true");let l=x("div","nb-db-progress-track");l.append(x("div","nb-db-progress-fill"));let c=x("span","nb-db-progress-label");if(a.append(l,c),pn(a,s?.text,o.name),a.addEventListener("focus",()=>{this.#Pe(a,n.id,o.id),this.#Ie()},{signal:r}),this.#s)a.addEventListener("keydown",d=>this.#ye(d,n.id,o.id,"progress"),{signal:r});else{let d=`db:${n.id}:${o.id}`;a.addEventListener("pointerdown",p=>{if(p.button!==0||p.shiftKey)return;p.preventDefault(),p.stopPropagation(),this.#c.size>0&&(this.#c.clear(),this.#Fe()),this.#Q=!1,this.#r&&(this.#Ge(),this.#Ee()),a.focus(),this.#Pe(a,n.id,o.id),this.#Ie();let u=l.getBoundingClientRect(),h=m=>{let g=l.isConnected?l.getBoundingClientRect():u;return g.width<=0?null:Math.max(0,Math.min(100,Math.round((m-g.left)/g.width*100)))},b=h(p.clientX),f=b;b!==null&&pn(a,String(b),o.name),_e(this.#v.signal,m=>{let g=h(m.clientX);g===null||g===f||(f=g,pn(a,String(g),o.name))},m=>{if(m.type==="pointercancel"){pn(a,this.#pe(n.id,o.id)?.text,o.name);return}if(f===null)return;let g=String(f);(this.#pe(n.id,o.id)?.text??"")!==g&&this.#ie(n.id,o.id,{text:g},d)})},{signal:r}),a.addEventListener("keydown",p=>{if(!p.metaKey&&!p.ctrlKey&&!p.altKey){if(p.key==="Backspace"||p.key==="Delete"){p.preventDefault(),p.stopPropagation(),this.#ie(n.id,o.id,{},d);return}if(p.key==="Home"){p.preventDefault(),p.stopPropagation(),this.#ie(n.id,o.id,{text:"0"},d);return}if(p.key==="End"){p.preventDefault(),p.stopPropagation(),this.#ie(n.id,o.id,{text:"100"},d);return}if(p.key==="ArrowRight"||p.key==="ArrowLeft"){p.preventDefault(),p.stopPropagation();let u=je(this.#pe(n.id,o.id)?.text)??0,h=p.shiftKey?1:5,b=Math.max(0,Math.min(100,u+(p.key==="ArrowRight"?h:-h)));this.#ie(n.id,o.id,{text:String(b)},d);return}}this.#ye(p,n.id,o.id,"progress")},{signal:r})}e.append(a),t.progress=a}#kt(e,t,n,o,s){let r=this.#v.signal,a=x("input","nb-db-input");a.disabled=this.#s,a.setAttribute("aria-label",o.name),o.type==="number"?Lo(a,n,o,r,(l,c)=>this.#pe(l,c),(l,c,d,p)=>this.#ie(l,c,d,p),()=>this.#Pe(a,n.id,o.id)):(a.type="text",a.placeholder="YYYY-MM-DD",a.value=s?.text??"",a.addEventListener("input",()=>{this.#ie(n.id,o.id,He(this.#pe(n.id,o.id),a.value),`db:${n.id}:${o.id}`)},{signal:r}),a.addEventListener("focus",()=>this.#Pe(a,n.id,o.id),{signal:r})),a.addEventListener("keydown",l=>this.#ye(l,n.id,o.id,o.type),{signal:r}),e.append(a),t.input=a}#Kt(e,t,n,o,s){let r=this.#v.signal,a=x("div","nb-db-text");if(a.contentEditable=this.#s?"false":"true",a.spellcheck=!1,a.dataset.placeholder=o.type==="url"?"https://…":this.#e.t("Empty"),a.dataset.richText=String(o.type==="text"),a.setAttribute("role","textbox"),a.setAttribute("aria-label",o.name),o.type==="text"?(a.classList.add("nb-db-rich-text"),un(a,s,this.#e.resolvePage)):a.textContent=s?.text??"",!this.#s){let l=()=>{if(o.type!=="text"){let d=(a.textContent??"").replace(/\r?\n/gu," ");this.#ie(n.id,o.id,He(this.#pe(n.id,o.id),d),`db:${n.id}:${o.id}`);return}let c=$n(a);a.dataset.runs=Ce(c.some(d=>d.marks)?c:void 0),this.#ut(n.id,o.id,c,`db:${n.id}:${o.id}`)};this.#M.attachCompositionHandlers(a,l,r,o.type==="text"),a.addEventListener("input",c=>{this.#M.isComposing(a)||c.isComposing||l()},{signal:r}),o.type==="text"&&this.#M.attachRichTextHandlers(a,r),a.addEventListener("focus",()=>this.#Pe(a,n.id,o.id),{signal:r}),a.addEventListener("keydown",c=>this.#ye(c,n.id,o.id,"text"),{signal:r}),a.addEventListener("paste",c=>{c.preventDefault();let d=(c.clipboardData?.getData("text/plain")??"").replace(/\r?\n/gu," ");d&&(o.type==="text"?this.#M.pasteIntoRichText(a,d):this.#M.pastePlainText(a,d))},{signal:r})}e.append(a),t.text=a}#ut(e,t,n,o){let r={...this.#pe(e,t)??{}},a=H(n);a?r.text=a:delete r.text,n.some(l=>l.marks)?r.runs=Ne(n):delete r.runs,this.#ie(e,t,r,o)}#pt(e,t,n){let o=this.#t.rows.map(s=>{if(s.id!==e)return s;if(t.length===0){let{page:r,...a}=s;return a}return{...s,page:{content:Ne(t)}}});this.#e.commit({...this.#t,rows:o},n?{mergeKey:n}:void 0)}#ie(e,t,n,o){if(this.#t.columns.find(r=>r.id===t)?.type==="formula")return;let s=this.#t.rows.map(r=>{if(r.id!==e)return r;let a={...r.cells};return!n.text&&!n.checked&&!n.values?.length&&!n.files?.length&&!n.people?.length&&!n.relations?.length?delete a[t]:a[t]=n,{...r,cells:a}});this.#e.commit({...this.#t,rows:s},o?{mergeKey:o}:void 0)}#De(e=this.#t.columns[0]?.id??"",t){if(this.#s)return null;let n=we(),o=this.#m(),s=t!==void 0&&o.groupBy?this.#t.columns.find(r=>r.id===o.groupBy):void 0;return s&&(n.cells[s.id]=hn(s,void 0,t)),this.#I={rowId:n.id,columnId:e||this.#ke()?.id||"",at:"start"},this.#e.commit({...this.#t,rows:[...this.#t.rows,n]}),n.id}#Ct(){this.#je("text")}#je(e,t=!0){if(this.#s)return;let n=De(`Column ${this.#t.columns.length+1}`,e),o=this.#m(),s=this.#Ae(n.id,null,!1);this.#e.commit({...this.#t,columns:[...this.#t.columns,n],views:s,activeViewId:o.id}),queueMicrotask(()=>{if(!t)return;let r=this.element.querySelector(`th[data-column-id="${CSS.escape(n.id)}"] .nb-db-col-head`);r&&this.#x.openColumnPopover(n.id,r)})}#nt(e){let t=this.#t.views?xs(this.#t.views,e):void 0,n=this.#t.view?xs([this.#t.view],e)[0]:void 0;this.#e.commit({...this.#t,rows:this.#t.rows.filter(o=>!e.has(o.id)),...t?{views:t}:{},...n?{view:n}:{}})}#Dt(e){this.#nt(new Set([e])),this.#l?.rowId===e&&(this.#l=null)}#_e(e,t){let n=we(),o=e?this.#t.rows.findIndex(r=>r.id===e):-1,s=[...this.#t.rows];o<0?s.push(n):s.splice(t?o+1:o,0,n),this.#I={rowId:n.id,columnId:this.#t.columns[0]?.id??"",at:"start"},this.#e.commit({...this.#t,rows:s})}#Tt(e){let t=this.#t.rows.find(r=>r.id===e);if(!t)return;let n={id:we().id,cells:Object.fromEntries(Object.entries(t.cells).map(([r,a])=>[r,Yt(a)])),...t.page?{page:{content:Ne(t.page.content)}}:{}},o=this.#t.rows.findIndex(r=>r.id===e),s=[...this.#t.rows];s.splice(o+1,0,n),this.#I={rowId:n.id,columnId:this.#t.columns[0]?.id??"",at:"start"},this.#e.commit({...this.#t,rows:s})}#jt(e,t){return this.#t.columns.map(n=>{if(n.id!==e)return n;let o=t.type??n.type,s={id:n.id,name:t.name??n.name,type:o,...o==="formula"&&n.formula?{formula:n.formula}:{},...o==="relation"&&n.relation?{relation:n.relation}:{},...n.width?{width:n.width}:{},...t.data??n.data?{data:{...t.data??n.data}}:{}};if(o==="select"||o==="multi-select"){let r=t.options??n.options;r&&r.length>0&&(s.options=r)}return s})}#Et(e){if(this.#t.columns.length<=1)return;let t=this.#t.columns.filter(s=>s.id!==e),n=An(this.#t.rows,e),o={...this.#t,columns:t,rows:n,...this.#t.titleColumnId===e&&t[0]?{titleColumnId:t[0].id}:{}};this.#t.sort?.columnId===e&&delete o.sort,this.#t.views&&(o.views=this.#t.views.map(s=>ms(s,e))),this.#t.view&&(o.view=ms(this.#t.view,e)),this.#U.element?.querySelector(`[data-column-id="${CSS.escape(e)}"]`)&&this.#U.close(),this.#e.commit(o)}#_t(e,t){let n=De(`Column ${this.#t.columns.length+1}`),o=[...this.#t.columns],s=o.findIndex(l=>l.id===e);o.splice(s<0?o.length:t?s+1:s,0,n);let r=this.#m(),a=this.#Ae(n.id,e,t);this.#e.commit({...this.#t,columns:o,views:a,activeViewId:r.id}),queueMicrotask(()=>{let l=this.element.querySelector(`th[data-column-id="${CSS.escape(n.id)}"] .nb-db-col-head`);l&&this.#x.openColumnPopover(n.id,l)})}#It(e,t,n,o,s){let r=this.#t.columns.find(d=>d.id===e),a=o.split(",").map(d=>d.trim()).filter(Boolean),l=this.#jt(e,{name:t.trim()||"Column",type:n,...(n==="select"||n==="multi-select")&&a.length>0?{options:a}:{}}),c={...this.#t,columns:s?s(l):l};if(r?.type==="image"&&n!=="image"){let d=p=>{if(p.coverColumnId!==e)return p;let{coverColumnId:u,...h}=p;return h};this.#t.views&&(c.views=this.#t.views.map(d)),this.#t.view&&(c.view=d(this.#t.view))}this.#e.commit(c)}#Mt(){return this.#ht(this.#m())}#qe(e=this.#m()){return e.type==="table"&&e.groupBy?this.#j(e).flatMap(t=>t.collapsed||t.hidden?[]:t.rows):this.#X(e)}#ht(e=this.#m()){let t=new Set,n=[];for(let o of this.#qe(e))t.has(o.id)||(t.add(o.id),n.push(o));return n}#Te(e,t,n){this.#St(e,t,n?-1:1,!0)}#bt(e,t,n){let o=this.#Mt(),s=o.findIndex(a=>a.id===e);if(s<0)return;let r=o[s+n];if(!r){n>0&&!this.#s&&this.#De(t);return}this.focusCell(r.id,t,n>0?"start":"end")}#St(e,t,n,o=!1){let s=this.#Mt(),r=this.#ne(this.#m()),a=s.findIndex(h=>h.id===e),l=r.findIndex(h=>h.id===t);if(a<0||l<0)return;let c=l+n,d=a;if(c>=r.length?(c=0,d+=1):c<0&&(c=r.length-1,d-=1),o&&d>=s.length){this.#s||this.#De();return}let p=s[d],u=r[c];p&&u&&this.focusCell(p.id,u.id,o||n<0?"end":"start")}#ye(e,t,n,o){if(this.#M.isComposingKey(e,e.target instanceof HTMLElement?e.target:null))return;let s=e.metaKey||e.ctrlKey;if(ze(e,l=>l?this.#e.redo():this.#e.undo()))return;if(s&&o==="text"){let l=Vt(e);if(l){e.preventDefault(),this.#M.toggleInlineTag(l);return}}if(s&&["b","i","u","e","k"].includes(e.key.toLowerCase())){e.preventDefault();return}let r=this.#u.get(q(t,n))??[],a=r.find(l=>l.td.contains(e.target))??r[0];if(e.key==="Tab"){e.preventDefault(),this.#Te(t,n,e.shiftKey);return}if(s&&e.key==="Enter"){e.preventDefault(),this.#U.open(t);return}if(e.key==="Enter"&&!e.shiftKey){if(e.preventDefault(),o==="select"){a?.button&&this.#x.openSelectPopover(n,t,a.button);return}if(o==="multi-select"||o==="files"||o==="people"||o==="image"){a?.button?.click();return}this.#bt(t,n,1);return}if(e.key==="Escape"){e.preventDefault(),this.#x.closePopover(),this.#e.focusAfter();return}if(o==="text"||o==="select"||o==="checkbox"||o==="progress"||o==="image"){if(e.key==="ArrowDown"||e.key==="ArrowUp"){let l=e.key==="ArrowDown"?1:-1;if(o==="text"&&a?.text&&!fs(a.text,l>0?"end":"start"))return;e.preventDefault(),this.#bt(t,n,l)}else if((e.key==="ArrowLeft"||e.key==="ArrowRight")&&o==="text"&&a?.text){let l=e.key==="ArrowRight"?1:-1;if(!fs(a.text,l>0?"end":"start"))return;e.preventDefault(),this.#St(t,n,l)}}}#ot(e,t,n,o){if(this.#s||e.button!==0)return;let s=this.#l,r=t.closest(".nb-db-group")?.dataset.group;if(this.#l={rowId:n,columnId:o,...r!==void 0?{groupKey:r}:{}},this.#c.clear(),this.#Fe(),!e.shiftKey)this.#Q=!1,this.#r&&(this.#Ge(),this.#Ee());else{let c=s?.rowId??n,d=s?.columnId??o,p=s?.groupKey??r;this.#r={startRowId:c,startColumnId:d,endRowId:n,endColumnId:o,...p!==void 0?{groupKey:p}:{}},this.#Q=!0,this.#Ee(),e.preventDefault();return}let a={anchorRowId:n,anchorColumnId:o,moved:!1};this.#D=a;let l=this.element.getRootNode();_e(this.#v.signal,c=>{if(this.#D!==a)return;let d=this.#ft(c),p=d?.dataset.rowId,u=d?.dataset.columnId;!d||!p||!u||!a.moved&&p===a.anchorRowId&&u===a.anchorColumnId||(a.moved=!0,this.#r={startRowId:a.anchorRowId,startColumnId:a.anchorColumnId,endRowId:p,endColumnId:u,...r!==void 0?{groupKey:r}:{}},be(l)?.removeAllRanges(),c.preventDefault(),this.#Ee())},()=>{this.#D===a&&(this.#D=null,a.moved&&(this.#Q=!0,window.setTimeout(()=>{this.#Q=!1},0),this.#Ee()))},()=>{this.#D===a&&(this.#D=null)})}#ft(e){for(let t of e.composedPath())if(t instanceof HTMLElement&&t.classList.contains("nb-db-cell"))return t;return null}#ve(){if(!this.#r)return null;let e=this.#m(),t=this.#r.groupKey,n=t!==void 0?this.#j(e).find(c=>c.key===t)?.rows??[]:this.#qe(e),o=this.#ne(e),s=n.findIndex(c=>c.id===this.#r?.startRowId),r=n.findIndex(c=>c.id===this.#r?.endRowId),a=o.findIndex(c=>c.id===this.#r?.startColumnId),l=o.findIndex(c=>c.id===this.#r?.endColumnId);return s<0||r<0||a<0||l<0?null:{rows:n,columns:o,startRow:Math.min(s,r),endRow:Math.max(s,r),startColumn:Math.min(a,l),endColumn:Math.max(a,l)}}#Ee(){this.#d.clear();let e=this.#ve();if(e)for(let t=e.startRow;t<=e.endRow;t+=1){let n=e.rows[t];if(n)for(let o=e.startColumn;o<=e.endColumn;o+=1){let s=e.columns[o];s&&this.#d.add(q(n.id,s.id))}}this.#Ie()}#Ge(){this.#r=null,this.#d.clear(),this.#Ie()}#Ie(){let e=new Set;for(let o of this.#d){let s=this.#u.get(o);if(s)for(let r of s)e.add(r.td)}let t=new Set,n=this.#l;if(n){let o=this.#u.get(q(n.rowId,n.columnId));if(o)for(let s of o)(n.groupKey===void 0||s.td.closest(".nb-db-group")?.dataset.group===n.groupKey)&&t.add(s.td)}for(let o of this.#b)e.has(o)||(o.classList.remove("is-selected"),o.setAttribute("aria-selected","false"));for(let o of e)this.#b.has(o)||(o.classList.add("is-selected"),o.setAttribute("aria-selected","true"));for(let o of this.#p)t.has(o)||o.classList.remove("is-active");for(let o of t)this.#p.has(o)||o.classList.add("is-active");this.#b=e,this.#p=t,this.#it()}#We(){this.#J!==null&&(cancelAnimationFrame(this.#J),this.#J=null)}#Ye(){this.#J===null&&(this.#J=requestAnimationFrame(()=>{this.#J=null,this.#it()}))}#it(){let e=this.#he;if(!e)return;let t=this.#l;if(!t||this.#r&&this.#r.startColumnId!==this.#r.endColumnId){e.dataset.visible="false";return}let n=this.#u.get(q(t.rowId,t.columnId))??[],s=(n.find(a=>t.groupKey===void 0?!0:a.td.closest(".nb-db-group")?.dataset.group===t.groupKey)??n[0])?.td;if(!s||!s.isConnected){e.dataset.visible="false";return}let r=s.getBoundingClientRect();e.style.left=`${Math.round(r.right-1)}px`,e.style.top=`${Math.round(r.bottom-1)}px`,e.dataset.visible="true"}#Xe(){if(this.#s)return;let e=this.#l;if(!e)return;let t=this.#m(),n=this.#qe(t),o=n.findIndex(c=>c.id===e.rowId),s=this.#t.columns.find(c=>c.id===e.columnId);if(o<0||!s)return;let r=n[o];if(!r)return;let a=e.groupKey,l=!1;_e(this.#v.signal,c=>{let d=this.#ft(c);if(!d||d.dataset.columnId!==e.columnId)return;let p=d.dataset.rowId,u=n.findIndex(g=>g.id===p);if(u<0)return;l=!0;let h=Math.min(o,u),b=Math.max(o,u),f=n[h],m=n[b];!f||!m||(this.#r={startRowId:f.id,startColumnId:e.columnId,endRowId:m.id,endColumnId:e.columnId,...a!==void 0?{groupKey:a}:{}},this.#Ee())},()=>{if(!l)return;let c=this.#ve();if(!c)return;let d=r.cells[s.id],p=new Map;for(let u=c.startRow;u<=c.endRow;u+=1){let h=c.rows[u];if(!h||h.id===e.rowId)continue;let b={...h.cells};d?b[s.id]=Yt(d):delete b[s.id],p.set(h.id,{...h,cells:b})}p.size>0&&this.#e.commit({...this.#t,rows:this.#t.rows.map(u=>p.get(u.id)??u)})})}#Lt(){let e=this.#ve();if(!e)return"";let t=[];for(let n=e.startRow;n<=e.endRow;n+=1){let o=e.rows[n];if(!o)continue;let s=[];for(let r=e.startColumn;r<=e.endColumn;r+=1){let a=e.columns[r];a&&s.push(Ct(se(o.cells[a.id],a.type)))}t.push(s.join("	"))}return t.join(`
`)}#Rt(){let e=this.#ve();if(!e)return;let{rows:t,columns:n,startRow:o,endRow:s,startColumn:r,endColumn:a}=e,l=new Set(t.slice(o,s+1).map(d=>d.id)),c=n.slice(r,a+1).filter(d=>d.type!=="formula");this.#e.commit({...this.#t,rows:this.#t.rows.map(d=>{if(!l.has(d.id))return d;let p={...d.cells};for(let u of c)u.type==="checkbox"?p[u.id]={...p[u.id],checked:!1}:delete p[u.id];return{...d,cells:p}})}),c[0]&&(this.#I={rowId:t[o].id,columnId:c[0].id,at:"start"}),this.#Ge()}#qt(e,t,n,o){let s=this.#m(),r=o!==void 0?this.#j(s).find(k=>k.key===o):void 0,a=r?r.rows:this.#qe(s),l=r&&s.groupBy?this.#t.columns.find(k=>k.id===s.groupBy):void 0,c=this.#ne(s),d=a.findIndex(k=>k.id===e),p=c.findIndex(k=>k.id===t);if(d<0||p<0)return;let u=[...c],h=Math.max(0,...n.map(k=>k.length));for(;u.length<p+h;)u.push(De(`Column ${u.length+1}`));let b=u.slice(c.length),f=new Map(this.#t.rows.map(k=>[k.id,k])),m=[],g=null,y=null;n.forEach((k,w)=>{let C=a[d+w];if(!C){if(C=we(),r&&l){let I={...C.cells},D=hn(l,void 0,r.key);Object.keys(D).length>0&&(I[l.id]=D),C={...C,cells:I}}m.push(C)}let E=f.get(C.id)??C,v={...E.cells};k.forEach((I,D)=>{let T=u[p+D];if(!T)return;let M=v[T.id];if(T.type==="checkbox"){let S=/^(true|1|yes|✓)$/iu.test(I.trim());v[T.id]={...M??{},checked:S}}else if(T.type==="multi-select"){let S=I.split(/[,;]/u).map(F=>F.trim()).filter(Boolean);S.length>0?v[T.id]={...M??{},values:S}:delete v[T.id]}else if(T.type==="progress"){let S=je(I);S!==null?v[T.id]=He(M,String(S)):delete v[T.id]}else if(T.type==="image"){let S=oe(I);S?v[T.id]=He(M,S):delete v[T.id]}else{if(T.type==="formula")return;T.type==="files"||T.type==="people"||T.type==="relation"||(I?v[T.id]=He(M,I):delete v[T.id])}g||(g=C.id,y=T.id)}),f.set(C.id,{...E,cells:v})}),this.#e.commit({...this.#t,columns:[...this.#t.columns,...b],rows:[...this.#t.rows.map(k=>f.get(k.id)??k),...m.map(k=>f.get(k.id)??k)]}),g&&y&&(this.#I={rowId:g,columnId:y,at:"start"}),this.#Ge()}#Gt=e=>{this.#Q&&(this.#Q=!1,e.preventDefault(),e.stopPropagation(),e.stopImmediatePropagation())};#Wt=e=>{if(this.#s)return;let t=e.target;if(t===this.element&&ze(e,r=>this.#at(r),!0))return;let n=t instanceof HTMLInputElement||t instanceof HTMLTextAreaElement||t instanceof HTMLElement&&(t.matches('[contenteditable="true"]')||t.matches('.nb-db-progress[role="slider"]')||!!t.closest('.nb-db-text[contenteditable="true"]')),o=t instanceof HTMLElement&&!!t.closest(".nb-db-cell"),s=(e.key==="Delete"||e.key==="Backspace")&&!e.metaKey&&!e.ctrlKey&&this.#c.size===0&&this.#r!==null&&this.#d.size>1&&(!n||o);if(!(n&&!s)){if(!n&&this.#c.size>0){if(e.key==="Escape"){e.preventDefault(),this.#c.clear(),this.#Fe();return}if(e.key==="Delete"||e.key==="Backspace"){e.preventDefault(),this.#h();return}}s&&(e.preventDefault(),this.#Rt())}};#st(){if(this.#c.size===0)return"";let e=this.#m(),t=this.#ne(e);return this.#oe().map(n=>t.map(o=>Ct(se(n.cells[o.id],o.type))).join("	")).join(`
`)}#Bt(){return JSON.stringify({columns:this.#t.columns.map(e=>({id:e.id,name:e.name,type:e.type,relation:e.relation})),rows:this.#oe().map(e=>({cells:e.cells,...e.page?{page:e.page}:{}}))})}#gt(e,t){return e?.closest(t)?!0:(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement)&&!e.closest(".nb-db-cell")}#Pt(e,t){e.clipboardData?.setData("text/plain",t),e.clipboardData?.setData(hs,this.#Bt()),e.preventDefault()}#At=e=>{let t=e.target;if(this.#gt(t,".nb-db-popover, .nb-db-detail"))return;let n=this.#st();if(n){this.#Pt(e,n);return}let o=this.#d.size>1?this.#Lt():"";o&&(e.clipboardData?.setData("text/plain",o),e.preventDefault())};#Yt=e=>{if(this.#s)return;let t=e.target;if(this.#gt(t,".nb-db-popover, .nb-db-detail"))return;let n=this.#st();if(n){this.#Pt(e,n),this.#h();return}if(this.#d.size<=1)return;let o=this.#Lt();o&&(e.clipboardData?.setData("text/plain",o),e.preventDefault(),this.#Rt())};#Ht=e=>{if(this.#s)return;let t=e.target;if(this.#gt(t,".nb-db-popover, .nb-db-card-title"))return;let n=e.clipboardData?.getData(hs)??"";if(n)try{let u=JSON.parse(n),h=Array.isArray(u.columns)?u.columns:[],b=new Map;if(h.length>0){let g=new Set;for(let y of h){if(!y||typeof y.id!="string")continue;let k=typeof y.name=="string"?y.name:"",w=typeof y.type=="string"?y.type:"",C=this.#t.columns.find(E=>E.id===y.id&&!g.has(E.id))??this.#t.columns.find(E=>E.name===k&&(!w||E.type===w)&&!g.has(E.id))??this.#t.columns.find(E=>E.name===k&&!g.has(E.id));C?.type==="relation"&&(!y.relation||y.relation.databaseId!==C.relation?.databaseId||y.relation.pageId!==C.relation?.pageId)||C&&(g.add(C.id),b.set(y.id,{id:C.id,sourceType:w||C.type,targetType:C.type}))}}else for(let g of this.#t.columns)b.set(g.id,{id:g.id,sourceType:g.type,targetType:g.type});let m=(Array.isArray(u.rows)?u.rows:[]).map(g=>{let y={};for(let[w,C]of Object.entries(g.cells??{})){let E=b.get(w);if(!E||!C||typeof C!="object"||Array.isArray(C))continue;let v=E.sourceType===E.targetType?Yt(C):oa(C,E.sourceType,E.targetType);v&&(y[E.id]=v)}let k=Array.isArray(g.page?.content)?Ge(g.page.content):[];return{id:V("r"),cells:y,...k.length>0?{page:{content:k}}:{}}});if(m.length>0&&b.size>0){e.preventDefault(),e.stopPropagation();let y=t?.closest(".nb-db-cell[data-row-id]")?.dataset.rowId??this.#l?.rowId,k=y?this.#t.rows.findIndex(C=>C.id===y):-1,w=[...this.#t.rows];w.splice(k<0?w.length:k+1,0,...m),this.#e.commit({...this.#t,rows:w});return}}catch{}let o=e.clipboardData?.getData("text/plain")??"";if(!o||!(o.includes("	")||o.includes(`
`))&&this.#d.size<=1)return;let r=Bo(o);if(r.length===0)return;let a=t?.closest(".nb-db-cell[data-row-id][data-column-id]"),l=this.#ve(),c=l?.rows[l.startRow]?.id??a?.dataset.rowId??this.#l?.rowId,d=l?.columns[l.startColumn]?.id??a?.dataset.columnId??this.#l?.columnId;if(!c||!d)return;let p=a?.closest(".nb-db-group")?.dataset.group;e.preventDefault(),e.stopPropagation(),this.#qt(c,d,r,p)}};Z();fe();var ra=120,Ol=60,$l=240,Vl=jt.map(i=>({name:i.charAt(0).toUpperCase()+i.slice(1),color:kn[i]}));function zl(i,e){if(i.replaceChildren(),!e)return;e.split(`
`).forEach((n,o)=>{o>0&&i.append(document.createElement("br")),n&&i.append(document.createTextNode(n))}),e.endsWith(`
`)&&i.append(document.createElement("br"))}function Ul(i=!1){let e=x("span",i?"nb-table-dots nb-table-dots-vertical":"nb-table-dots");e.setAttribute("aria-hidden","true");for(let t=0;t<3;t+=1)e.append(document.createElement("i"));return e}function sa(i,e,t){return{rows:i==="column"?0:Math.max(1,Math.round(Math.abs(t)/39)),columns:i==="row"?0:Math.max(1,Math.round(Math.abs(e)/ra))}}var Oo=class{element;#e;#n;#o;#i=new AbortController;#t=new AbortController;#s;#a=new Map;#u=new Map;#l=new Map;#r=new Map;#d=new Map;#c=new Set;#b=new Set;#p=null;#k=null;#I=null;#P=null;#H=[];#g=null;#S="";#A=null;#C=null;#v=null;#w=null;#N=null;#B=null;#G=null;#F=null;#R=!1;#D=!1;#he=!1;#J=null;constructor(e,t){this.#e=e,this.#n=t,this.#o=e.readonly,this.element=x("div","nb-table"),this.element.contentEditable="false",this.element.dataset.readonly=String(this.#o),this.#s=new bn({t:e.t,rootElement:this.element,isReadonly:()=>this.#o,getSignal:()=>this.#t.signal,richTextSelector:".nb-table-cell",resolvePage:o=>this.#e.resolvePage?.(o)??null});let n=this.element.ownerDocument;n.addEventListener("selectionchange",()=>this.#s.handleSelectionChange(),{signal:this.#i.signal}),n.defaultView?.addEventListener("scroll",this.#s.hideToolbar,{capture:!0,passive:!0,signal:this.#i.signal}),this.element.addEventListener("mouseleave",()=>{this.#A=null,this.#C=null,this.#Z()}),this.element.addEventListener("copy",this.#Je,!0),this.element.addEventListener("cut",this.#re,!0),this.element.addEventListener("paste",this.#Ae,!0),this.element.addEventListener("click",this.#te,!0),this.element.addEventListener("contextmenu",this.#rt,{signal:this.#i.signal}),this.render()}update(e){e!==this.#n&&(this.#n=e,this.#Q()!==this.#S?this.render():(this.#O(),this.#T()))}setReadonly(e){e!==this.#o&&(this.#o=e,this.render())}focusFirstCell(){let e=this.#n.rows[0],t=this.#n.columns[0];e&&t&&this.focusCell(e.id,t.id,"start")}focusCell(e,t,n="end"){let o=this.#u.get(q(e,t))?.querySelector(".nb-table-cell");o&&(this.#M(),o.focus(),Pe(o,n))}#E(){this.#a.clear(),this.#u.clear(),this.#l.clear(),this.#r.clear(),this.#d.clear(),this.#c.clear(),this.#b.clear(),this.#p=null,this.#k=null,this.#I=null}destroy(){this.#i.abort(),this.#t.abort(),this.#s.destroy(),this.#ce(),this.#ue(),this.#E(),this.#P=null,this.element.remove()}#Q(){return JSON.stringify({spans:ht(this.#n).spans,readonly:this.#o,columns:this.#n.columns.map(e=>[e.id,e.width??null,e.backgroundColor??null]),rows:this.#n.rows.map(e=>[e.id,e.backgroundColor??null])})}#be(e,t){t?.runs&&t.runs.length>0?(e.dataset.runs=Ce(t.runs),nt(e,t.runs,this.#e.resolvePage)):(e.dataset.runs="",zl(e,t?.text??""))}render(){this.#t.abort(),this.#t=new AbortController,this.#s.clearPendingMarks(),this.#s.resetToolbar(),this.#ce();let e=this.element.getRootNode().activeElement,t=e instanceof HTMLButtonElement&&this.element.contains(e)?e.dataset:void 0;this.#E(),this.#H=[],this.#B=null,this.#G=null,this.#S=this.#Q(),this.element.dataset.readonly=String(this.#o),this.element.replaceChildren();let n=x("div","nb-table-scroll"),o=x("div","nb-table-canvas"),s=x("table","nb-table-grid"),r=document.createElement("colgroup");for(let u of this.#n.columns){let h=document.createElement("col");h.dataset.columnId=u.id,h.style.width=`${u.width??ra}px`,this.#H.push(h),r.append(h)}s.append(r);let a=document.createElement("tbody"),l={row:new Map,column:new Map};this.#n.rows.forEach((u,h)=>{let b=document.createElement("tr");b.dataset.rowId=u.id;for(let[f,m]of this.#n.columns.entries()){let g=Te(this.#n,h,f);if(g&&(g.rowStart!==h||g.columnStart!==f)){let v=q(this.#n.rows[g.rowStart].id,this.#n.columns[g.columnStart].id);this.#u.set(q(u.id,m.id),this.#u.get(v));continue}let y=x("td","nb-table-cell-wrap");g&&(y.rowSpan=g.rowEnd-h+1,y.colSpan=g.columnEnd-f+1),y.dataset.rowId=u.id,y.dataset.columnId=m.id,y.setAttribute("aria-selected","false");let k=m.backgroundColor??u.backgroundColor;k&&(y.dataset.background="true",y.style.setProperty("--nb-cell-bg",k));let w=x("div","nb-table-cell");w.contentEditable=this.#o?"false":"true",w.spellcheck=!1,w.dataset.rowId=u.id,w.dataset.columnId=m.id,w.dataset.multiline="true",w.dataset.richText="true",w.setAttribute("role","textbox"),w.setAttribute("aria-label",this.#e.t("Row {row}, column {column}").replaceAll("{row}",String(h+1)).replaceAll("{column}",String(f+1))),this.#be(w,u.cells[m.id]),this.#o||(this.#s.attachRichTextHandlers(w,this.#t.signal),this.#s.attachCompositionHandlers(w,()=>this.#ge(u.id,m.id,w),this.#t.signal,!0)),y.append(w);let C=(v,I,D,T,M,S)=>{let F=L(`nb-table-${v}-handle`,{ariaLabel:D});if(F.dataset[`${v}Id`]=I,F.dataset.visible="false",F.dataset.active="false",F.append(Ul(T)),(T?y.rowSpan:y.colSpan)>1){let U=()=>{let $=T?a.rows[M]:this.#H[M];if(!$)return;let N=y.getBoundingClientRect(),te=$.getBoundingClientRect();T?F.style.top=`${te.top-N.top+te.height/2}px`:F.style.left=`${te.left-N.left+te.width/2}px`};l[v].set(I,U),F.addEventListener("focus",U,{signal:this.#t.signal})}return F.addEventListener("pointerdown",U=>this.#Se(U,v,I),{signal:this.#t.signal}),F.addEventListener("click",U=>{if(U.preventDefault(),U.stopPropagation(),this.#he){this.#he=!1;return}this.#Le(v,I,F)},{signal:this.#t.signal}),S.set(I,F),F};if(!this.#o&&h===0)for(let v=f;v<=(g?.columnEnd??f);v++){let I=this.#n.columns[v].id;y.append(C("column",I,this.#e.t("Column {count} actions",v+1),!1,v,this.#d))}if(!this.#o&&f===0)for(let v=h;v<=(g?.rowEnd??h);v++){let I=this.#n.rows[v].id;y.append(C("row",I,this.#e.t("Row {count} actions",v+1),!0,v,this.#r))}this.#Ce(y,this.#n.columns[g?.columnEnd??f].id),b.append(y);let E=q(u.id,m.id);this.#a.set(E,w),this.#u.set(E,y)}a.append(b)});let c=u=>u instanceof Element?u.closest(".nb-table-cell"):null;a.addEventListener("input",u=>{let h=c(u.target),b=h?.dataset.rowId,f=h?.dataset.columnId;!h||!b||!f||this.#s.isComposing(h)||u.isComposing||(this.#M(),this.#ge(b,f,h))},{signal:this.#t.signal}),a.addEventListener("focusin",u=>{let h=c(u.target),b=h?.dataset.rowId,f=h?.dataset.columnId;!b||!f||(this.#F={rowId:b,columnId:f})},{signal:this.#t.signal}),a.addEventListener("pointerdown",u=>{let h=c(u.target),b=h?.dataset.rowId,f=h?.dataset.columnId;!b||!f||this.#Y(u,b,f)},{signal:this.#t.signal}),a.addEventListener("keydown",u=>{let h=c(u.target),b=h?.dataset.rowId,f=h?.dataset.columnId;!b||!f||this.#_(u,b,f)},{signal:this.#t.signal}),a.addEventListener("mousemove",u=>{let h=u.target.closest("td");if(!h)return;let{rowId:b,columnId:f}=h.dataset;if(h.colSpan>1||h.rowSpan>1){let m=(k,w,C)=>{let E=0,v=k.length-1;for(;E<v;){let I=Math.floor((E+v)/2),D=k[I].getBoundingClientRect();w>=(C?D.right:D.bottom)?E=I+1:v=I}return k[E]},g=m(this.#H,u.clientX,!0),y=m(a.rows,u.clientY,!1);f=g.dataset.columnId,b=y.dataset.rowId}!b||!f||this.#A===b&&this.#C===f||(l.row.get(b)?.(),l.column.get(f)?.(),this.#A=b,this.#C=f,this.#Z())},{signal:this.#t.signal}),s.append(a),o.append(s);let d=x("div","nb-table-selection");d.dataset.visible="false",o.append(d),this.#B=d;let p=x("div","nb-table-drop-line");if(p.dataset.visible="false",o.append(p),this.#G=p,window.addEventListener("resize",()=>this.#T(),{signal:this.#t.signal}),!this.#o){let u=(m,g,y,k)=>{let w=L(m,{icon:"plus",ariaLabel:g});return w.addEventListener("pointerdown",C=>this.#we(C,y),{signal:this.#t.signal}),w.addEventListener("click",C=>{if(C.preventDefault(),C.stopPropagation(),this.#D){this.#D=!1;return}k()},{signal:this.#t.signal}),w},h=u("nb-table-add-column",this.#e.t("Add column"),"column",()=>this.#He()),b=u("nb-table-add-row",this.#e.t("Add row"),"row",()=>this.#ke()),f=u("nb-table-add-corner",this.#e.t("Add row and column"),"corner",()=>this.#X());this.#p=h,this.#k=b,this.#I=f,o.append(h,b,f)}n.append(o),this.element.append(n),this.#P=this.#n,this.#Z(),this.#T(),t?.rowId?(this.#r.get(t.rowId)??this.#r.values().next().value)?.focus():t?.columnId&&(this.#d.get(t.columnId)??this.#d.values().next().value)?.focus()}#O(){let e=this.element.getRootNode(),t=this.#P,n=t?new Map(t.rows.map(o=>[o.id,o])):null;for(let o of this.#n.rows){let s=n?.get(o.id);if(s!==o)for(let r of this.#n.columns){let a=o.cells[r.id];if(s&&s.cells[r.id]===a)continue;let l=this.#a.get(q(o.id,r.id));if(!l||this.#s.isComposing(l))continue;let c=a?.runs&&a.runs.length>0?Ce(a.runs):"",d=a?.text??(a?.runs?H(a.runs):""),p=l.dataset.runs??"",u=H(ot(l));if(p===c&&u===d)continue;let h=e.activeElement===l,b=h?ge(l):null;if(this.#be(l,a),h){let f=a?.runs?B(a.runs):d.length;b?Ie(l,Math.min(b.start,f),Math.min(b.end,f)):Pe(l,"end")}}}this.#P=this.#n}#Z(){let e=(r,a,l,c,d)=>{let p=new Set;if(l){let u=a.get(l);u&&p.add(u)}if(c){let u=a.get(c);u&&p.add(u)}for(let u of r)p.has(u)||(u.dataset.visible="false",u.dataset.active="false");for(let u of p)u.dataset.visible="true",u.dataset.active=String(c!==null&&u.dataset[d]===c);return p};this.#c=e(this.#c,this.#r,this.#A,this.#v?.type==="row"?this.#v.id:null,"rowId"),this.#b=e(this.#b,this.#d,this.#C,this.#v?.type==="column"?this.#v.id:null,"columnId");let t=this.#n.rows[this.#n.rows.length-1],n=this.#n.columns[this.#n.columns.length-1],o=!!(t&&this.#A===t.id),s=!!(n&&this.#C===n.id);this.#p&&(this.#p.dataset.visible=String(s)),this.#k&&(this.#k.dataset.visible=String(o)),this.#I&&(this.#I.dataset.visible=String(o&&s))}#f(){let e=this.#w;if(!e)return null;let t=this.#n.rows.findIndex(r=>r.id===e.anchorRowId),n=this.#n.columns.findIndex(r=>r.id===e.anchorColumnId),o=this.#n.rows.findIndex(r=>r.id===e.focusRowId),s=this.#n.columns.findIndex(r=>r.id===e.focusColumnId);return t<0||n<0||o<0||s<0?(this.#w=null,null):eo(this.#n,{rowStart:Math.min(t,o),rowEnd:Math.max(t,o),columnStart:Math.min(n,s),columnEnd:Math.max(n,s)})}#T(){let e=this.#f(),t=new Map,n=(o,s)=>{o&&t.set(o,(t.get(o)??0)|s)};if(this.#v?.type==="row")for(let o of this.#n.columns)n(this.#u.get(q(this.#v.id,o.id)),1);else if(this.#v?.type==="column")for(let o of this.#n.rows)n(this.#u.get(q(o.id,this.#v.id)),2);if(e)for(let o=e.rowStart;o<=e.rowEnd;o+=1){let s=this.#n.rows[o];if(s)for(let r=e.columnStart;r<=e.columnEnd;r+=1){let a=this.#n.columns[r];a&&n(this.#u.get(q(s.id,a.id)),4)}}for(let[o]of this.#l)t.has(o)||(o.classList.remove("is-row-selected","is-column-selected","is-area-selected"),o.setAttribute("aria-selected","false"));for(let[o,s]of t)this.#l.get(o)!==s&&(o.classList.toggle("is-row-selected",(s&1)!==0),o.classList.toggle("is-column-selected",(s&2)!==0),o.classList.toggle("is-area-selected",(s&4)!==0),o.setAttribute("aria-selected","true"));this.#l=t,this.#ee(e)}#ee(e){let t=this.#B;if(!t)return;if(!e){t.dataset.visible="false";return}let n=this.#n.rows[e.rowStart],o=this.#n.rows[e.rowEnd],s=this.#n.columns[e.columnStart],r=this.#n.columns[e.columnEnd];if(!n||!o||!s||!r){t.dataset.visible="false";return}let a=this.#u.get(q(n.id,s.id)),l=this.#u.get(q(o.id,r.id)),c=t.parentElement;if(!a||!l||!c){t.dataset.visible="false";return}let d=c.getBoundingClientRect(),p=a.getBoundingClientRect(),u=l.getBoundingClientRect(),h=Math.min(p.left,u.left)-d.left,b=Math.min(p.top,u.top)-d.top,f=Math.max(p.right,u.right)-d.left,m=Math.max(p.bottom,u.bottom)-d.top;t.style.left=`${h}px`,t.style.top=`${b}px`,t.style.width=`${Math.max(0,f-h)}px`,t.style.height=`${Math.max(0,m-b)}px`,t.dataset.visible="true"}#M(){this.#w&&(this.#w=null,this.#T())}#Y(e,t,n){if(this.#o||e.button!==0||!e.isPrimary)return;if(e.shiftKey&&this.#F){e.preventDefault(),this.#w={anchorRowId:this.#w?.anchorRowId??this.#F.rowId,anchorColumnId:this.#w?.anchorColumnId??this.#F.columnId,focusRowId:t,focusColumnId:n},this.#T();return}this.#M();let o={anchorRowId:t,anchorColumnId:n,moved:!1};this.#N=o;let s=this.element.getRootNode();_e(this.#t.signal,r=>{if(this.#N!==o)return;let a=this.#U(r);if(!a)return;let l=a.dataset.rowId,c=a.dataset.columnId;!l||!c||!o.moved&&l===o.anchorRowId&&c===o.anchorColumnId||(o.moved=!0,this.element.classList.add("is-selecting"),this.#w={anchorRowId:o.anchorRowId,anchorColumnId:o.anchorColumnId,focusRowId:l,focusColumnId:c},be(s)?.removeAllRanges(),r.preventDefault(),this.#T())},()=>{this.#N===o&&(this.#N=null,this.element.classList.remove("is-selecting"),o.moved?(this.#R=!0,window.setTimeout(()=>{this.#R=!1},0)):this.#w=null,this.#T(),o.moved&&this.#x())},()=>{this.#N===o&&(this.#N=null),this.element.classList.remove("is-selecting")})}#U(e){for(let t of e.composedPath())if(t instanceof HTMLElement&&t.classList.contains("nb-table-cell"))return t;return null}#x(){let e=this.#F;if(!e)return;let t=this.#a.get(q(e.rowId,e.columnId));t&&(t.focus(),Pe(t,"end"))}#W(e){let t=this.#F,n=t?this.#n.rows.findIndex(l=>l.id===t.rowId):-1,o=t?this.#n.columns.findIndex(l=>l.id===t.columnId):-1;if(e?this.#e.redo():this.#e.undo(),!this.element.isConnected){this.#e.focusAfterHistory();return}let s=this.element.getRootNode(),r=t?this.#a.get(q(t.rowId,t.columnId)):void 0;if(r&&s.activeElement===r)return;let a=()=>this.#fe(t,n,o);a(),requestAnimationFrame(a)}#fe(e,t,n){if(this.#n.rows.length===0||this.#n.columns.length===0)return;let o=e&&this.#n.rows.find(r=>r.id===e.rowId)||this.#n.rows[Math.min(Math.max(t,0),this.#n.rows.length-1)],s=e&&this.#n.columns.find(r=>r.id===e.columnId)||this.#n.columns[Math.min(Math.max(n,0),this.#n.columns.length-1)];o&&s&&this.focusCell(o.id,s.id,"end")}#te=e=>{this.#R&&(this.#R=!1,e.preventDefault(),e.stopPropagation(),e.stopImmediatePropagation())};#K(){let e=this.#f();if(!e)return null;let t=[];for(let n=e.rowStart;n<=e.rowEnd;n+=1){let o=this.#n.rows[n];if(!o)continue;let s=[];for(let r=e.columnStart;r<=e.columnEnd;r+=1){let a=this.#n.columns[r];a&&s.push(Ct(ro(o,a.id)))}t.push(s.join("	"))}return t.join(`
`)}#m(){let e=this.#f();if(!e)return;this.#w=null;let t=Xt(this.#n,e);t!==this.#n&&this.#e.commit(t),this.#T()}#se(e,t){let n=this.#f(),o=this.#n.columns.slice(n.columnStart,n.columnEnd+1),s=this.#n.rows.slice(n.rowStart,n.rowEnd+1);e.clipboardData?.setData("text/plain",t),e.clipboardData?.setData("text/html",Mt([P("table",{props:{table:{rows:s,columns:o}}})]))}#Je=e=>{if(this.#o)return;let t=this.#K();t!==null&&(this.#se(e,t),e.preventDefault())};#re=e=>{if(this.#o)return;let t=this.#K();t!==null&&(this.#se(e,t),e.preventDefault(),this.#m())};#Ae=e=>{if(this.#o)return;let t=this.#f();if(!t){let h=this.#U(e);if(!h)return;let b=e.clipboardData?.getData("text/plain")??"";if(!b)return;e.preventDefault(),e.stopPropagation(),this.#s.pasteIntoRichText(h,b.replace(/\r\n?/gu,`
`));return}let n=e.clipboardData?.getData("text/plain")??"";if(!n)return;let o=Bo(n);if(o.length===0)return;e.preventDefault(),e.stopPropagation();let s=this.#n,r=o.reduce((h,b)=>Math.max(h,b.length),0),a=t.columnStart+r;for(;s.columns.length<a;){let h=s.columns[s.columns.length-1],b=ft(s,h?.id??null);if(!b.columnId)break;s=b.data}let l=t.rowStart+o.length;for(;s.rows.length<l;){let h=s.rows[s.rows.length-1],b=bt(s,h?.id??null);if(!b.rowId)break;s=b.data}s=Ei(s,t.rowStart,t.columnStart,o);let c=s.rows[Math.min(l,s.rows.length)-1],d=s.columns[Math.min(a,s.columns.length)-1],p=s.rows[t.rowStart],u=s.columns[t.columnStart];!p||!u||(this.#w={anchorRowId:p.id,anchorColumnId:u.id,focusRowId:c?.id??p.id,focusColumnId:d?.id??u.id},this.#e.commit(s),this.#T(),requestAnimationFrame(()=>{let h=this.#a.get(q(p.id,u.id));h&&(h.focus(),Pe(h,"end"))}))};#ge(e,t,n){let o=ot(n),s=Ii(this.#n,e,t,o),r=s.rows.find(a=>a.id===e)?.cells[t];n.dataset.runs=r?.runs&&r.runs.length>0?Ce(r.runs):"",s!==this.#n&&this.#e.commit(s,{mergeKey:`tb:${e}:${t}`})}#we(e,t){if(this.#o||e.button!==0)return;let n=e.clientX,o=e.clientY;_e(this.#t.signal,s=>{this.#me(s.clientX,s.clientY,t,n,o)},s=>{if(this.#ue(),s.type==="pointercancel")return;let r=s.clientX-n,a=s.clientY-o;if(Math.abs(r)<6&&Math.abs(a)<6)return;this.#D=!0,window.setTimeout(()=>{this.#D=!1},0);let{rows:l,columns:c}=sa(t,r,a);this.#ne(l,c)},()=>this.#ue())}#me(e,t,n,o,s){let r=this.#J;r||(r=x("div","nb-table-add-tip"),this.element.getRootNode().append(r),this.#J=r);let{rows:a,columns:l}=sa(n,e-o,t-s),{t:c}=this.#e;r.textContent=[a&&"+"+c(a===1?"{count} row":"{count} rows",a),l&&"+"+c(l===1?"{count} column":"{count} columns",l)].filter(Boolean).join(", "),r.style.left=`${e+14}px`,r.style.top=`${t+14}px`}#ue(){this.#J?.remove(),this.#J=null}#ne(e,t){let n=this.#n,o=n.rows[n.rows.length-1],s=n.columns[n.columns.length-1],r="",a="";for(let l=0;l<e&&o;l+=1){let c=bt(n,o.id);n=c.data,o=n.rows.find(d=>d.id===c.rowId),r=c.rowId}for(let l=0;l<t&&s;l+=1){let c=ft(n,s.id);n=c.data,s=n.columns.find(d=>d.id===c.columnId),a=c.columnId}this.#e.commit(n),n!==this.#n&&(r||a)&&requestAnimationFrame(()=>this.focusCell(r||n.rows[0]?.id||"",a||n.columns[0]?.id||"","start"))}#ke(e=null){let t=bt(this.#n,e);t.rowId&&(this.#e.commit(t.data),requestAnimationFrame(()=>this.focusCell(t.rowId,this.#n.columns[0]?.id??"","start")))}#He(e=null){let t=ft(this.#n,e);t.columnId&&(this.#e.commit(t.data),requestAnimationFrame(()=>this.focusCell(this.#n.rows[0]?.id??"",t.columnId,"start")))}#X(){let e=this.#n.rows[this.#n.rows.length-1],t=this.#n.columns[this.#n.columns.length-1];if(!e||!t)return;let n=bt(this.#n,e.id),o=ft(n.data,t.id);o.data!==this.#n&&(this.#e.commit(o.data),requestAnimationFrame(()=>this.focusCell(n.rowId||this.#n.rows[0]?.id||"",o.columnId||t.id,"start")))}#j(e,t){if(this.#o)return;let n=this.#n.columns.findIndex(c=>c.id===t),o=this.#H[n];if(!o)return;e.preventDefault(),e.stopPropagation();let s=e.clientX,r=o.getBoundingClientRect().width,a=o.style.width,l=()=>{o.style.width=a,this.#T()};_e(this.#t.signal,c=>{let d=Math.max(Ol,Math.min($l,Math.round(r+c.clientX-s)));o.style.width=`${d}px`,this.#T()},c=>{if(c.type==="pointercancel"){l();return}let d=Number.parseFloat(o.style.width);Number.isFinite(d)&&this.#e.commit(Mi(this.#n,t,d))},l)}#Me(e,t,n,o){if(this.#o||e.button!==0||!e.isPrimary)return;e.stopPropagation();let s=e.clientX,r=e.clientY,a=!1,l=!1,c=()=>{this.element.classList.remove("is-reordering");for(let d of this.element.querySelectorAll(".is-drag-source"))d.classList.remove("is-drag-source");this.#G&&(this.#G.dataset.visible="false")};_e(this.#t.signal,d=>{if(!a){if(Math.hypot(d.clientX-s,d.clientY-r)<5)return;a=!0,this.#ce(),this.#M(),this.element.classList.add("is-reordering"),t()}d.preventDefault(),l=n(d)},d=>{c(),a&&(this.#he=!0,window.setTimeout(()=>{this.#he=!1},0),d.type!=="pointercancel"&&l&&o())},c)}#Se(e,t,n){let o=null,s=t==="row",r=CSS.escape(n);this.#Me(e,()=>{let a=s?`.nb-table-grid tbody tr[data-row-id="${r}"]`:`.nb-table-grid td[data-column-id="${r}"]`;for(let l of this.element.querySelectorAll(a))l.classList.add("is-drag-source")},a=>{let l=this.#G,c=l?.parentElement,d=this.element.querySelector(".nb-table-grid"),p=this.element.querySelectorAll(s?".nb-table-grid tbody tr[data-row-id]":".nb-table-grid col[data-column-id]");if(!l||!c||!d||p.length===0)return!1;let u=c.getBoundingClientRect(),h=d.getBoundingClientRect(),b=null;for(let f of p){let m=s?f.dataset.rowId:f.dataset.columnId;if(!m)continue;let g=f.getBoundingClientRect();if(s?a.clientY<g.top+g.height/2:a.clientX<g.left+g.width/2){b={id:m,position:"before",coord:s?g.top-u.top:g.left-u.left};break}b={id:m,position:"after",coord:s?g.bottom-u.top:g.right-u.left}}return b?(o={id:b.id,position:b.position},l.dataset.axis=t,l.style.left=`${s?h.left-u.left:b.coord}px`,l.style.top=`${s?b.coord:h.top-u.top}px`,l.style.width=s?`${h.width}px`:"",l.style.height=s?"":`${h.height}px`,l.dataset.visible="true",!0):!1},()=>{if(!o)return;let a=s?Li(this.#n,n,o.id,o.position):Ri(this.#n,n,o.id,o.position);a!==this.#n&&this.#e.commit(a)})}#_(e,t,n){if(this.#s.isComposingKey(e,e.target))return;let o=Vt(e);if(o&&!this.#o){e.preventDefault(),this.#M(),this.#s.toggleInlineTag(o);return}let s=e.metaKey||e.ctrlKey;if(ze(e,c=>this.#W(c)))return;if(this.#w){if(e.key==="Escape"){e.preventDefault(),this.#M();return}if(e.key==="Delete"||e.key==="Backspace"){e.preventDefault(),this.#m();return}!s&&!e.shiftKey&&(e.key.startsWith("Arrow")||e.key==="Home"||e.key==="End"||e.key==="PageUp"||e.key==="PageDown")&&this.#M()}let r=this.#n.rows.findIndex(c=>c.id===t),a=this.#n.columns.findIndex(c=>c.id===n),l=e.target;if(e.key==="ContextMenu"||e.shiftKey&&e.key==="F10"){e.preventDefault(),this.#Qe(t,n,l);return}if(e.key==="Tab"){let c=e.shiftKey?-1:1,d=this.#n.columns.length,p=r*d+a+c;if(p<0)return;for(e.preventDefault();p>=0&&p<this.#n.rows.length*d;){let u=this.#n.rows[Math.floor(p/d)],h=this.#n.columns[p%d];if(this.#a.has(q(u.id,h.id))){this.focusCell(u.id,h.id,"start");return}p+=c}this.#d.get(this.#n.columns[0].id)?.focus();return}if(e.key.startsWith("Arrow")&&!s){let c=this.#w,d=c?this.#n.rows.findIndex(k=>k.id===c.focusRowId):r,p=c?this.#n.columns.findIndex(k=>k.id===c.focusColumnId):a,u=Te(this.#n,d,p),h=d,b=p;e.key==="ArrowDown"&&(h=(u?.rowEnd??h)+1),e.key==="ArrowUp"&&(h=(u?.rowStart??h)-1),e.key==="ArrowRight"&&(b=(u?.columnEnd??b)+1),e.key==="ArrowLeft"&&(b=(u?.columnStart??b)-1);let f=this.#n.rows[h],m=this.#n.columns[b];if(!f||!m)return;let g=ge(l),y=b<p||h<d;if(!c&&g&&(g.start!==g.end||g.start!==(y?0:H(ot(l)).length)))return;e.preventDefault(),e.shiftKey?(this.#w={anchorRowId:c?.anchorRowId??t,anchorColumnId:c?.anchorColumnId??n,focusRowId:f.id,focusColumnId:m.id},this.#T()):this.focusCell(f.id,m.id,y?"end":"start");return}if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();let c=Te(this.#n,r,a)?.rowEnd??r,d=this.#n.rows[c+1];d?this.focusCell(d.id,n,"start"):this.#ke()}}#le(){return x("div","nb-table-menu-content")}#Ne(e,t,n){let o=x("div","nb-table-menu-colors");o.append(x("span","nb-table-menu-label",this.#e.t("Background color")));let s=x("div","nb-table-color-list"),r=L("nb-table-color nb-table-color-default",{title:this.#e.t("Default"),ariaLabel:this.#e.t("Default background")});r.addEventListener("click",()=>{n(void 0),this.#ce()}),s.append(r);for(let a of Vl){let l=L("nb-table-color",{title:this.#e.t(a.name),ariaLabel:this.#e.t(`${a.name} background`),dataset:{active:String(a.color===t)}});l.style.background=a.color,l.addEventListener("click",()=>{n(a.color),this.#ce()}),s.append(l)}o.append(s),e.append(o)}#$(e,t,n,o=!1,s=!1,r){let a=this.#e.t(t),l=L(s?"danger":void 0,{disabled:o});if(r){let c=re(r);l.append(c,x("span",void 0,a))}else l.textContent=a;l.addEventListener("click",()=>{this.#ce(),n()}),e.append(l)}#rt=e=>{if(this.#o||e.shiftKey)return;let t=e.target instanceof Element?e.target:null;if(!t)return;this.#s.hideToolbar();let n=yt(e.clientX,e.clientY),o=t.closest(".nb-table-row-handle[data-row-id]");if(o?.dataset.rowId){e.preventDefault(),e.stopPropagation(),this.#Le("row",o.dataset.rowId,n);return}let s=t.closest(".nb-table-column-handle[data-column-id]");if(s?.dataset.columnId){e.preventDefault(),e.stopPropagation(),this.#Le("column",s.dataset.columnId,n);return}let r=t.closest("td.nb-table-cell-wrap[data-row-id][data-column-id]");r?.dataset.rowId&&r.dataset.columnId&&(e.preventDefault(),e.stopPropagation(),this.#Qe(r.dataset.rowId,r.dataset.columnId,n))};#Qe(e,t,n){if(this.#o)return;let o=this.#n.rows.find(h=>h.id===e),s=this.#n.columns.find(h=>h.id===t);if(!o||!s)return;let r=this.#le();this.#Ne(r,o.backgroundColor,h=>{this.#e.commit(fo(this.#n,e,h))});let a=x("div","nb-table-menu-actions"),l=this.#f(),c=o.cells[t],d=(h,b)=>this.focusCell(this.#n.rows[h].id,this.#n.columns[b].id),p=l&&Te(this.#n,l.rowStart,l.columnStart),u=p&&p.rowEnd===l.rowEnd&&p.columnEnd===l.columnEnd;l&&!u&&(l.rowStart!==l.rowEnd||l.columnStart!==l.columnEnd)&&this.#$(a,"Merge cells",()=>{let h=ki(this.#n,l);if(h===this.#n){window.alert(this.#e.t("Merged cell text exceeds the 10,000 character limit."));return}this.#e.commit(h),d(l.rowStart,l.columnStart)}),(c?.rowspan||c?.colspan)&&this.#$(a,"Split cell",()=>{this.#e.commit(Ci(this.#n,e,t)),this.focusCell(e,t)}),this.#w&&this.#$(a,"Clear selected cells",()=>this.#m(),!1,!1,"x"),this.#$(a,"Insert row above",()=>{let h=bt(this.#n,e,"before");this.#e.commit(h.data)},!1,!1,"arrowUp"),this.#$(a,"Insert row below",()=>{let h=bt(this.#n,e,"after");this.#e.commit(h.data)},!1,!1,"arrowDown"),this.#$(a,"Duplicate row",()=>{let h=co(this.#n,e);h.rowId&&this.#e.commit(h.data)},!1,!1,"duplicate"),this.#$(a,"Clear row contents",()=>this.#e.commit(bo(this.#n,e)),!1,!1,"x"),this.#$(a,"Delete row",()=>{let h=ao(this.#n,e);h!==this.#n&&this.#e.commit(h)},this.#n.rows.length<=1,!0,"trash"),this.#$(a,"Insert column left",()=>{let h=ft(this.#n,t,"before");this.#e.commit(h.data)},!1,!1,"arrowLeft"),this.#$(a,"Insert column right",()=>{let h=ft(this.#n,t,"after");this.#e.commit(h.data)},!1,!1,"arrowRight"),this.#$(a,"Duplicate column",()=>{let h=uo(this.#n,t);h.columnId&&this.#e.commit(h.data)},!1,!1,"duplicate"),this.#$(a,"Delete column",()=>{let h=lo(this.#n,t);h!==this.#n&&this.#e.commit(h)},this.#n.columns.length<=1,!0,"trash"),r.append(a),this.#Ze(n,r)}#Le(e,t,n){if(this.#o)return;let o=e==="row",s=o?this.#n.rows:this.#n.columns,r=s.findIndex(h=>h.id===t),a=s[r];if(!a)return;this.#M(),this.#v={type:e,id:t},this.#T(),this.#Z();let l=this.#le();this.#Ne(l,a.backgroundColor,h=>{this.#e.commit(o?fo(this.#n,t,h):Pi(this.#n,t,h))});let c=x("div","nb-table-menu-actions"),d=h=>{if(o){let b=bt(this.#n,t,h);this.#e.commit(b.data),requestAnimationFrame(()=>this.focusCell(b.rowId,this.#n.columns[0]?.id??"","start"))}else{let b=ft(this.#n,t,h);this.#e.commit(b.data),requestAnimationFrame(()=>this.focusCell(this.#n.rows[0]?.id??"",b.columnId,"start"))}},p=o?"arrowUp":"arrowLeft",u=o?"arrowDown":"arrowRight";this.#$(c,o?"Insert Above":"Insert Left",()=>d("before"),!1,!1,p),this.#$(c,o?"Insert Below":"Insert Right",()=>d("after"),!1,!1,u),this.#$(c,o?"Move Up":"Move Left",()=>this.#e.commit(o?po(this.#n,t,-1):ho(this.#n,t,-1)),r===0,!1,p),this.#$(c,o?"Move Down":"Move Right",()=>this.#e.commit(o?po(this.#n,t,1):ho(this.#n,t,1)),r===s.length-1,!1,u),this.#$(c,"Duplicate",()=>{if(o){let h=co(this.#n,t);h.rowId&&this.#e.commit(h.data)}else{let h=uo(this.#n,t);h.columnId&&this.#e.commit(h.data)}},!1,!1,"duplicate"),this.#$(c,o?"Clear row contents":"Clear column contents",()=>this.#e.commit(o?bo(this.#n,t):Bi(this.#n,t)),!1,!1,"x"),this.#$(c,"Delete",()=>{let h=o?ao(this.#n,t):lo(this.#n,t);h!==this.#n&&this.#e.commit(h)},s.length<=1,!0,"trash"),l.append(c),this.#Ze(n,l)}#Ze(e,t){this.#ce();let n=this.element.getRootNode(),o=n.querySelector(".nb-overlay"),s=Ro({host:o??n,anchor:e,content:t,className:"nb-table-menu",onDismiss:()=>this.#ce(),place:{side:"below",gap:6,margin:10,fallback:"flip"},dismiss:{pointerTarget:n}});e instanceof HTMLElement&&t.querySelector("button:not(:disabled)")?.focus(),s.element.contentEditable="false",this.#g={...s,cleanup:()=>{let r=e instanceof HTMLElement&&s.element.matches(":focus-within");s.cleanup(),r&&e.focus()}}}#ce(){let e=this.#g;if(!e)return;this.#g=null;let t=e.element.matches(":focus-within"),n=this.#v;e.cleanup(),e.element.remove(),this.#v&&(this.#v=null,this.#T(),this.#Z()),t&&n&&(n.type==="row"?this.#r:this.#d).get(n.id)?.focus()}#Ce(e,t){if(this.#o)return;let n=x("span","nb-table-resizer");n.setAttribute("role","separator"),n.setAttribute("aria-orientation","vertical"),n.setAttribute("aria-label",this.#e.t("Resize column")),n.addEventListener("pointerdown",o=>this.#j(o,t),{signal:this.#t.signal}),e.append(n)}};fe();var Kl=["text","typescript","javascript","tsx","jsx","json","html","css","python","go","rust","sql","bash","markdown","yaml"],jl=[{value:"info",label:"Info"},{value:"success",label:"Success"},{value:"warning",label:"Warning"},{value:"danger",label:"Danger"}];function aa(i,e,t=e){return L(`nb-gutter-btn nb-${i}`,{icon:i==="add"?"plus":"drag",ariaLabel:e,title:t})}var $o=class i{constructor(e,t,n,o){this.display=o;this.#e=e,this.block=t,this.id=t.id,e.registerView(this),this.element=x("div","nb-block"),this.element.dataset.blockId=t.id,this.#n=x("div","nb-row");let s=x("div","nb-gutter");s.contentEditable="false",s.append(aa("add",e.t("Add block below")),aa("drag",e.t("Drag to move, click for actions"),e.t("Drag to move · click for actions"))),this.#o=x("div","nb-marker"),this.#o.contentEditable="false",this.#i=x("div","nb-content"),this.#n.append(s,this.#o,this.#i),this.#t=x("div","nb-children"),this.element.append(this.#n,this.#t),this.update(t,n,!0)}display;element;id;block;#e;#n;#o;#i;#t;#s=null;#a=null;#u=null;#l=null;#r=null;#d=null;#c=null;#b=null;#p=null;#k=null;#I=new Map;#P=null;#H="";update(e,t,n=!1){let o=this.block,s=!this.#P||this.#P.depth!==t.depth||this.#P.number!==t.number;if(!n&&o===e&&!s)return;this.block=e,this.#P=t;let r=n||o.type!==e.type;if(r&&this.#g(e),(r||s||o.props.level!==e.props.level||o.props.checked!==e.props.checked||o.props.tone!==e.props.tone||o.props.collapsed!==e.props.collapsed||e.props.collapsed&&o.props!==e.props||o.props.align!==e.props.align)&&(this.element.dataset.type=e.type,this.element.dataset.depth=String(t.depth),e.type==="heading"?this.element.dataset.level=String(e.props.level??1):delete this.element.dataset.level,e.type==="todo"?this.element.dataset.checked=String(!!e.props.checked):delete this.element.dataset.checked,e.type==="callout"?this.element.dataset.tone=e.props.tone??"info":delete this.element.dataset.tone,e.props.collapsed&&!this.display.revealed.has(e.props)?this.element.dataset.collapsed="true":delete this.element.dataset.collapsed,e.props.align?this.#i.style.textAlign=e.props.align:this.#i.style.removeProperty("text-align")),this.#w(t),e.type==="database"&&this.#p&&this.#p.update(e.props.database??Ye({variant:"database"})),e.type==="table"&&this.#k&&this.#k.update(e.props.table??Ve()),!r&&o!==e&&ue(e.type)&&this.renderCustomBlock(),this.#s&&(r||o.text!==e.text)&&this.#S(),this.#a&&this.#v(e.props.language??"text"),this.#u&&(this.#u.value=e.props.tone??"info"),e.type==="page"&&this.#l&&this.#C(e),e.type==="image"&&((n||o.props.src!==e.props.src)&&this.#B(e),this.#b&&document.activeElement!==this.#b)){let a=e.props.caption??"";this.#b.textContent!==a&&(this.#b.textContent=a)}(n||o.children!==e.children)&&this.#G(e.children,t.depth+1)}renderCustomBlock(){let e=this.block;if(!ue(e.type))return;let t=this.display.custom.get(e.type),n=x("div","nb-custom",e.type);if(n.contentEditable="false",t)try{n.replaceChildren(t(e,this.#e.readonly))}catch{}this.#i.replaceChildren(n)}#g(e){if(this.#p?.destroy(),this.#p=null,this.#k?.destroy(),this.#k=null,this.#s=null,this.#a=null,this.#u=null,this.#l=null,this.#r=null,this.#d=null,this.#c=null,this.#b=null,this.#i.replaceChildren(),ue(e.type)){this.renderCustomBlock();return}if(e.type==="page"){let n=x("div","nb-page-link");n.contentEditable="false",n.tabIndex=0,n.setAttribute("role","link");let o=x("span","nb-page-icon"),s=x("span","nb-page-label"),r=x("span","nb-page-arrow");r.setAttribute("aria-hidden","true"),r.textContent="↗",n.append(o,s,r),n.addEventListener("click",a=>{a.preventDefault(),a.stopPropagation(),this.#A()}),n.addEventListener("keydown",a=>{a.key!=="Enter"&&a.key!==" "||(a.preventDefault(),a.stopPropagation(),this.#A())}),this.#l=n,this.#r=o,this.#d=s,this.#i.append(n),this.#C(e);return}if(e.type==="table"){let n=this.#e,o=this.id,s=new Oo({t:n.t,get readonly(){return n.readonly},resolvePage:r=>n.pageInfo(r),commit:(r,a)=>n.updateTable(o,r,a),undo:()=>n.undoTable(),redo:()=>n.redoTable(),focusAfterHistory:()=>n.focusAfterTableHistory(o)},e.props.table??Ve());this.#k=s,this.#i.append(s.element);return}if(e.type==="database"){let n=this.#e,o=this.id,s=new Fo({t:n.t,get readonly(){return n.readonly},get uploadImage(){return n.uploadImage},resolvePage:r=>n.pageInfo(r),databaseId:o,get pageId(){return n.doc.id},resolveDatabase:(r,a)=>n.resolveDatabase(r,a),databaseTargets:r=>n.databaseTargets(r),observeDatabases:r=>n.observeDatabases(r),mediaUrl:(r,a,l)=>n.mediaUrl(r,a,l),commit:(r,a)=>n.updateDatabase(o,r,a),undo:()=>n.undoDatabase(),redo:()=>n.redoDatabase(),focusAfter:()=>n.focusAfterBlock(o)},e.props.database??Ye({variant:"database"}),this.display.databases.get(o));this.display.databases.delete(o),this.#p=s,this.#i.append(s.element);return}if(e.type==="divider"){let n=x("div","nb-divider");n.contentEditable="false",this.#i.append(n);return}if(e.type==="image"){this.#c=document.createElement("div"),this.#i.append(this.#c),this.#B(e);return}let t=x("div","nb-text");if(this.#s=t,this.#i.append(t),e.type==="code"){let n=x("select","nb-code-lang");n.contentEditable="false",n.disabled=this.#e.readonly,n.setAttribute("aria-label",this.#e.t("Code language"));for(let o of Kl){let s=document.createElement("option");s.value=o,s.textContent=o,n.append(s)}n.addEventListener("change",()=>{this.#e.setCodeLanguage(this.id,n.value)}),this.#a=n,this.#i.append(n),this.#v(e.props.language??"text")}if(e.type==="callout"){let n=x("select","nb-callout-tone");n.contentEditable="false",n.disabled=this.#e.readonly,n.setAttribute("aria-label",this.#e.t("Callout tone"));for(let o of jl){let s=document.createElement("option");s.value=o.value,s.textContent=this.#e.t(o.label),n.append(s)}n.value=e.props.tone??"info",n.addEventListener("change",()=>{this.#e.setCalloutTone(this.id,n.value)}),this.#u=n,this.#i.append(n)}}#S(){let e=this.#s;e&&nt(e,this.block.text,t=>this.#e.pageInfo(t))}#A(){let e=this.block.props.pageId;e&&(this.#e.setFocusedBlock(this.id),this.#e.openPage(e))}#C(e){if(!this.#l||!this.#r||!this.#d)return;let t=e.props.pageId??"",n=t?this.#e.pageInfo(t):null,o=(n?.title??e.props.pageTitle??"").trim()||(t?this.#e.t("Untitled page"):this.#e.t("Missing page")),s=n?.icon??e.props.pageIcon;s?this.#r.textContent=s:this.#r.replaceChildren(Ue("page")),this.#d.textContent=o,this.#l.dataset.pageId=t,this.#l.dataset.missing=String(!t),this.#l.title=t?o:this.#e.t("Missing page link"),this.#l.setAttribute("aria-label",t?this.#e.t("Open page: {name}",o):this.#e.t("Missing page link"))}refreshPageLink(){this.block.type==="page"&&this.#C(this.block)}focusPageLink(){this.#l?.focus()}#v(e){let t=this.#a;if(t){if(!Array.from(t.options).some(n=>n.value===e)){let n=document.createElement("option");n.value=e,n.textContent=e,t.append(n)}t.value=e}}#w(e){let t=this.block,n=e.number,o=[t.type,t.props.checked?"1":"0",n,t.children.length,t.type==="callout"?t.props.tone??"info":""].join("|");if(o!==this.#H)switch(this.#H=o,this.#o.replaceChildren(),this.#o.style.display="",t.type){case"bulleted":{let s=document.createElement("span");s.className=t.children.length>0?"nb-bullet nb-bullet-open":"nb-bullet",this.#o.append(s);break}case"numbered":{let s=x("span","nb-number");s.textContent=String(e.number),this.#o.append(s);break}case"todo":{let s=L("nb-checkbox");s.setAttribute("role","checkbox"),s.setAttribute("aria-checked",String(!!t.props.checked)),s.setAttribute("aria-label",t.props.checked?this.#e.t("Mark as not done"):this.#e.t("Mark as done")),s.append(Ue("check")),s.addEventListener("mousedown",r=>r.preventDefault()),s.addEventListener("click",r=>{r.preventDefault(),r.stopPropagation(),this.#e.toggleTodo(this.id)}),this.#o.append(s);break}case"callout":this.#o.append(Ue("callout"));break;default:this.#o.style.display="none";break}}refreshMedia(){this.block.type==="image"&&this.#B(this.block,!0),this.#p?.render()}#N(e){let t=e.textContent??"";t!==(this.block.props.caption??"")&&this.#e.setImage(this.id,{caption:t})}#B(e,t=!1){if(!this.#c)return;let n=this.#e.mediaUrl(e.props.src,"image");if(t&&this.#b){if(n!==null){let r=this.#c.firstElementChild;r.getAttribute("src")!==n&&(r.alt=e.props.alt??"",r.src=n);return}this.#N(this.#b)}if(this.#c.replaceChildren(),this.#b=null,n===null){let r=x("div","nb-image-placeholder");r.contentEditable="false";let a=x("div","nb-image-placeholder-row"),l=x("input","nb-image-input");l.type="url",l.placeholder=this.#e.t("Paste an image URL…"),l.setAttribute("aria-label",this.#e.t("Image URL"));let c=x("button","nb-link-apply");c.type="button",c.textContent=this.#e.t("Add image");let d=()=>{let u=l.value.trim();u&&this.#e.setImage(this.id,{src:u})};c.addEventListener("click",u=>{u.preventDefault(),d()}),l.addEventListener("keydown",u=>{u.key==="Enter"&&(u.preventDefault(),d())}),l.addEventListener("mousedown",u=>u.stopPropagation()),a.append(l,c);let p=x("div","nb-image-hint");p.textContent=this.#e.t("Use a direct image link (https://…/photo.jpg)."),r.append(a,p),this.#c.append(r);return}let o=x("img","nb-image");o.src=n,o.alt=e.props.alt??"",o.loading="lazy",o.draggable=!1,o.contentEditable="false",o.addEventListener("error",()=>{o.alt=this.#e.t("Image failed to load")});let s=x("div","nb-caption");s.contentEditable=this.#e.readonly?"false":"true",s.dataset.placeholder=this.#e.t("Write a caption…"),s.spellcheck=!0,s.textContent=e.props.caption??"",s.addEventListener("blur",()=>this.#N(s)),s.addEventListener("keydown",r=>{r.key==="Enter"&&(r.preventDefault(),s.blur())}),s.addEventListener("paste",r=>{r.preventDefault();let a=r.clipboardData?.getData("text/plain")??"";document.execCommand("insertText",!1,a.replace(/\r?\n/gu," "))}),this.#b=s,this.#c.append(o,s)}#G(e,t){if(e.length===0&&this.#I.size===0)return;if(this.#I.size>0){let s=new Set(e.map(r=>r.id));for(let[r,a]of this.#I)s.has(r)||(a.destroy(),this.#I.delete(r))}let n=this.#t.firstChild,o=0;e.forEach((s,r)=>{o=s.type==="numbered"?o+1:0;let a=this.#I.get(s.id);a||(a=new i(this.#e,s,{depth:t,index:r,number:o},this.display),this.#I.set(s.id,a)),a.element===n?n=n.nextSibling:this.#t.insertBefore(a.element,n),a.update(s,{depth:t,index:r,number:o})})}get textElement(){return this.#s}setPlaceholder(e){this.#s&&(this.#s.dataset.placeholder??"")!==e&&(this.#s.dataset.placeholder=e)}focusTable(){this.#k?.focusFirstCell()}focusImageInput(){this.#c?.querySelector("input.nb-image-input")?.focus()}focusImageCaption(){this.#b?.focus()}focusDatabase(){this.#p?.focusFirstCell()}setReadonly(e){this.renderCustomBlock(),this.#k?.setReadonly(e),this.#a&&(this.#a.disabled=e),this.#u&&(this.#u.disabled=e),this.#b&&(this.#b.contentEditable=e?"false":"true"),this.#p?.setReadonly(e);for(let t of this.#I.values())t.setReadonly(e)}caretOffset(){let e=this.#s;if(!e)return 0;let t=Be(this.element.getRootNode());return!t||!e.contains(t.startContainer)?0:Ze(e,t.startContainer,t.startOffset)}destroy(e=!1){e&&this.#p&&this.display.databases.set(this.id,this.#p.localState),this.#p?.destroy(),this.#p=null,this.#k?.destroy(),this.#k=null;for(let t of this.#I.values())t.destroy(e);this.#I.clear(),this.#e.unregisterView(this.id),this.element.remove()}};Z();var Vo=new Set(["ADDRESS","ARTICLE","ASIDE","BLOCKQUOTE","DIV","DL","FIELDSET","FIGCAPTION","FIGURE","FOOTER","FORM","H1","H2","H3","H4","H5","H6","HEADER","HR","LI","MAIN","NAV","OL","P","PRE","SECTION","TABLE","UL"]),ys=i=>i.nodeType===Node.ELEMENT_NODE;function xe(i){return i.tagName.toUpperCase()}var _l={red:"red",orange:"orange",yellow:"yellow",green:"green",teal:"teal",blue:"blue",purple:"purple",grey:"grey",gray:"grey"};function ql(i){let e=i.trim().toLowerCase();if(e.startsWith("#")){let r=e.slice(1);if(r.length===3||r.length===4){let a=parseInt(r.charAt(0).repeat(2),16),l=parseInt(r.charAt(1).repeat(2),16),c=parseInt(r.charAt(2).repeat(2),16);return Number.isFinite(a)&&Number.isFinite(l)&&Number.isFinite(c)?[a,l,c]:null}if(r.length===6||r.length===8){let a=parseInt(r.slice(0,2),16),l=parseInt(r.slice(2,4),16),c=parseInt(r.slice(4,6),16);return Number.isFinite(a)&&Number.isFinite(l)&&Number.isFinite(c)?[a,l,c]:null}return null}let t=/^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*([\d.]+))?\s*\)$/u.exec(e);if(!t||t[4]!==void 0&&Number(t[4])<1)return null;let n=Number(t[1]),o=Number(t[2]),s=Number(t[3]);return[n,o,s].every(Number.isFinite)?[n,o,s]:null}function Gl(i){let e;for(let t of ii){let n=Math.hypot(i[0]-t.rgb[0],i[1]-t.rgb[1],i[2]-t.rgb[2]);(!e||n<e.distance)&&(e={color:t.color,distance:n})}return e&&e.distance<=100?e.color:void 0}function Wl(i){let e=i.trim().toLowerCase(),t=_l[e];if(t)return t;let n=/--affine-text-highlight-foreground-(red|orange|yellow|green|teal|blue|purple|grey)/u.exec(e);if(n?.[1]&&qe(n[1]))return n[1];let o=/--nb-fg-(red|orange|yellow|green|teal|blue|purple|grey)/u.exec(e);if(o?.[1]&&qe(o[1]))return o[1];let s=ql(e);return s?Gl(s):void 0}function Yl(i){let e=i.getAttribute("style");return e?/(?:^|;)\s*color\s*:\s*([^;]+)/iu.exec(e)?.[1]?.trim():void 0}function Xl(i){let e=i.getAttribute("data-nb-color")??i.getAttribute("data-text-color");if(qe(e))return e;if(xe(i)!=="MARK"){let n=i.getAttribute("data-color");if(qe(n))return n}let t=Yl(i);return t?Wl(t):void 0}function Jl(i){let e=i.getAttribute("data-nb-highlight")??i.getAttribute("data-highlight");if(at(e))return e;if(xe(i)==="MARK"){let t=i.getAttribute("style")??"";if(/background-color\s*:\s*transparent/iu.test(t))return;let n=i.getAttribute("data-color");return at(n)?n:"yellow"}}function Ql(i,e){let t={...e??{}},n=Xl(i);n&&(t.color=n);let o=Jl(i);o&&(t.highlight=o);let s=i.getAttribute("data-nb-mention-id")??i.getAttribute("data-mention-id"),r=i.getAttribute("data-nb-mention-label")??i.getAttribute("data-mention-label");if(s&&r){let l=i.getAttribute("data-nb-mention-kind")??i.getAttribute("data-mention-kind");t.mention={id:s,label:r,...l?{kind:l}:{}}}let a=i.getAttribute("data-nb-page-id")??i.getAttribute("data-page-id");if(a){let l=i.getAttribute("data-nb-page-title")??i.getAttribute("data-page-title")??i.textContent?.trim()??"Untitled page",c=i.getAttribute("data-nb-page-icon")??i.getAttribute("data-page-icon");t.page={id:a,title:l||"Untitled page",...c?{icon:c}:{}}}switch(xe(i)){case"STRONG":case"B":t.bold=!0;break;case"EM":case"I":t.italic=!0;break;case"U":t.underline=!0;break;case"S":case"STRIKE":case"DEL":t.strike=!0;break;case"CODE":t.code=!0;break;case"A":{let l=i.getAttribute("href");!a&&l&&/^(https?:|mailto:|#|\/)/iu.test(l)&&(t.link=l);break}default:break}return Object.keys(t).length>0?t:void 0}function la(i,e,t){e&&i.push(t?{text:e,marks:{...t}}:{text:e})}function jn(i,e=!1,t){let n=[],o=(s,r)=>{if(s.nodeType===Node.TEXT_NODE){let c=s.data.replace(/\u200B|\uFEFF/gu,"");la(n,c,r);return}if(!ys(s))return;let a=xe(s);if(a==="UL"||a==="OL")return;if(a==="BR"){la(n,`
`,r);return}if(a==="INPUT"||a==="BUTTON"||a==="SCRIPT"||a==="STYLE")return;if(a==="IMG"){t&&s.getAttribute("src")&&t(s,ca(n.splice(0)));return}let l=Ql(s,r);for(let c of Array.from(s.childNodes))o(c,l)};for(let s of Array.from(i.childNodes))o(s,void 0);return e?O(n):ca(n)}function ca(i){let e=i.map(s=>({text:s.text.replace(/[^\S\n]+/gu," "),...s.marks?{marks:s.marks}:{}})),t=O(e);if(t.length===0)return[];let n=t[0];n&&(n.text=n.text.replace(/^ +/u,""),n.text||t.shift());let o=t[t.length-1];return o&&(o.text=o.text.replace(/ +$/u,""),o.text||t.pop()),O(t)}function Uo(i){return Array.from(i.children)}function da(i,e,t){let n=xe(i)==="OL";for(let o of Uo(i)){if(xe(o)!=="LI")continue;let s=o.querySelector(':scope > input[type="checkbox"]'),r=s!==null,a=jn(o),l=P(r?"todo":n?"numbered":"bulleted",{text:a,props:r?{checked:!!s?.checked}:{}});if(t&&o.querySelector("img"))Ko(o,l.children,t),l.text=l.children[0]?.type==="paragraph"?l.children.shift().text:[];else for(let c of Uo(o))(xe(c)==="UL"||xe(c)==="OL")&&da(c,l.children,t);e.push(l)}}function Zl(i){let e=i.querySelector("code"),t=`${i.className} ${e?.className??""}`;return/(?:language-|lang-)([\w+#-]+)/u.exec(t)?.[1]??"text"}function ec(i){let e=Array.from(i.rows).slice(0,1e3),t=e.map(()=>$e()),n=[],o=[];for(let[s,r]of e.entries()){let a=0;for(let l of r.cells){for(;(o[a]??0)>s;)a++;if(a>=100)break;let c=r.parentElement,d=Math.min(t.length-s,(c.rows?.length??e.length)-r.sectionRowIndex),p=Math.max(1,Math.min(l.rowSpan||d,d)),u=Math.min(l.colSpan,100-a);for(let f=1;f<u;f++)if((o[a+f]??0)>s){u=f;break}for(;n.length<a+u;)n.push(Xe());let h=jn(l,!0),b=H(h);(b||u>1||p>1)&&(t[s].cells[n[a].id]={text:b,...At(h)?{runs:h}:{},...u>1?{colspan:u}:{},...p>1?{rowspan:p}:{}});for(let f=0;f<u;f++)o[a+f]=s+p;a+=u}}return n.length?{columns:n,rows:t}:null}function zo(i,e,t,n){let o=s=>{s.length&&e.push(P(n?"heading":"paragraph",{text:s,...n&&{props:{level:n}}}))};o(jn(i,!1,t?(s,r)=>{o(r),Kn(s,e,t)}:void 0))}function Kn(i,e,t){let n=xe(i);switch(n){case"H1":case"H2":case"H3":case"H4":case"H5":case"H6":{let o=Math.min(6,Number(n.slice(1)));zo(i,e,t,o);return}case"UL":case"OL":da(i,e,t);return;case"BLOCKQUOTE":{if(t&&i.querySelector("img")){let r=[];Ko(i,r,t),r.length&&e.push(P("quote",{children:r}));return}let o=jn(i),s=P("quote",{text:o});for(let r of Uo(i))Vo.has(xe(r))&&xe(r)!=="P"&&Kn(r,s.children,t);(s.text.length>0||s.children.length>0)&&e.push(s);return}case"PRE":{let o=i.textContent?.replace(/\u200B/gu,"")??"";e.push(P("code",{text:o.replace(/\n$/u,""),props:{language:Zl(i)}}));return}case"HR":e.push(P("divider"));return;case"IMG":{let o=i.getAttribute("src"),s=i.getAttribute("alt");o&&e.push(P("image",{props:{src:o,...s&&{alt:s}}}));return}case"TABLE":{let o=i instanceof HTMLTableElement?ec(i):null;if(o){if(e.push(P("table",{props:{table:o}})),t)for(let s of i.querySelectorAll("img"))Kn(s,e,t);return}for(let s of i.querySelectorAll("tr")){let r=Array.from(s.querySelectorAll("th,td")).map(a=>(a.textContent??"").trim()).filter(Boolean);r.length>0&&e.push(P("paragraph",{text:r.join("  ·  ")}))}return}case"DIV":case"SECTION":case"ARTICLE":case"MAIN":case"HEADER":case"FOOTER":case"ASIDE":case"FIGURE":case"FIGCAPTION":case"FORM":case"FIELDSET":case"ADDRESS":case"DL":case"NAV":{if(t&&i.querySelector("img")){Ko(i,e,t);return}if(Uo(i).some(s=>Vo.has(xe(s))))for(let s of Array.from(i.childNodes))if(ys(s)&&Vo.has(xe(s)))Kn(s,e,t);else{let r=jn(s);r.length>0&&e.push(P("paragraph",{text:r}))}else zo(i,e,t);return}default:zo(i,e,t)}}function ua(i,e=!1){if(!i.trim())return[];let t=[],n;if(e){let o=document.createElement("template");o.innerHTML=i,n=o.content}else n=new DOMParser().parseFromString(i,"text/html").body;return Ko(n,t,e),t}function Ko(i,e,t){let n=i.ownerDocument.createDocumentFragment(),o=()=>{n.firstChild&&(zo(n,e,t),n.replaceChildren())};for(let s of Array.from(i.childNodes))if(ys(s)&&(Vo.has(xe(s))||t&&xe(s)==="IMG"))o(),Kn(s,e,t);else{if(s.nodeType===Node.TEXT_NODE&&(s.textContent??"").trim()==="")continue;n.append(s)}o()}var tc=/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|!\[[^\]]*\]\(|\|)/mu;function pa(i){let e=i.replace(/\r\n?/gu,`
`);if(!e.trim())return[];if(tc.test(e)){let n=sn(e);if(n.blocks.length>0)return n.blocks}let t=[];for(let n of e.split(`
`))n.trim()&&t.push(P("paragraph",{text:n}));return t}function jo(i,e=!1){let t=i.clipboardData;if(!t)return null;let n=t.getData("application/x-nobita+json");if(n)try{let r=JSON.parse(n),a=It({blocks:Array.isArray(r.blocks)?r.blocks:[]});if(a.blocks.length>0)return{blocks:a.blocks,inline:!1}}catch{}let o=t.getData("text/html");if(o){let r=ua(o,e);if(r.length>0)return{blocks:r,inline:!1}}let s=t.getData("text/plain");if(s){let r=s.replace(/\r\n?/gu,`
`);return!r.includes(`
`)&&r.length<2e3&&!(e&&/^!\[/u.test(r))?{blocks:[P("paragraph",{text:r})],inline:!0}:{blocks:pa(r),inline:!1,markdown:r}}return null}function vs(i,e,t=i){let n=new ve(e);return{html:Mt(i,n),text:vo(i,0,n),json:JSON.stringify({version:1,blocks:t})}}fe();Z();fe();function ws(i,e){let t=Se(i),n=t.map(s=>s.id),o=_r(n,e.anchor,e.focus)<=0;return{flat:t,start:o?e.anchor:e.focus,end:o?e.focus:e.anchor}}function ks(i,e){let t=ws(i,e),n=t.flat.findIndex(s=>s.id===t.start.blockId),o=t.flat.findIndex(s=>s.id===t.end.blockId);return n<0||o<0?null:{...t,startIndex:n,endIndex:o}}function ha(i,e){let t=ks(i,e);if(!t)return[];let{flat:n,start:o,end:s,startIndex:r,endIndex:a}=t,l=(u,h,b)=>({...Re(u),text:j(u.text,h,b),children:[]});if(r===a){let u=n[r];return u?[l(u,o.offset,s.offset)]:[]}let c=[],d=n[r];d&&c.push(l(d,o.offset,B(d.text)));for(let u=r+1;u<a;u+=1){let h=n[u];h&&c.push(Re(h))}let p=n[a];return p&&c.push(l(p,0,s.offset)),c}fe();function Cs(i){return i.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/gu,"")}function ba(i,e){let t=Cs(i),n=0;for(let o of e){let s=t.indexOf(o,n);if(s<0)return!1;n=s+o.length}return!0}var _o=class{constructor(e,t,n,o){this.t=n;this.composing=o;this.#e=e,this.#n=t,this.element=x("div","nb-menu"),this.element.setAttribute("role","menu"),this.element.tabIndex=-1,this.element.addEventListener("mousemove",s=>{let r=s.target?.closest("[data-index]");if(!r)return;let a=Number(r.dataset.index??"-1");a>=0&&this.#P(a)}),this.element.addEventListener("pointerdown",s=>{s.preventDefault();let r=s.target?.closest("[data-index]");if(!r)return;let a=Number(r.dataset.index??"-1"),l=this.#i[a];l&&this.#H(l)})}t;composing;element;#e;#n;#o=[];#i=[];#t=0;#s=!1;#a=!1;#u="";#l;#r=null;#d=322;get query(){return this.#u}get isOpen(){return this.#s}open(e){this.close(!1),this.#o=e.items,this.#a=e.filterable??!1,this.#u=e.query??"",this.#d=e.width??322,this.#l=e.onClose,this.element.style.width=`${this.#d}px`,this.element.style.visibility="hidden",this.element.style.left="0px",this.element.style.top="0px",this.#n.append(this.element),this.#k(),this.#b(e.anchor),this.element.style.visibility="",this.#s=!0,this.#e.addEventListener("keydown",this.#g,!0),this.#r=zt({element:this.element,pointerTarget:this.#e,escape:!1,scroll:!0,resize:!0,onDismiss:()=>this.close()})}setItems(e){this.#o=[...e],this.#k(),this.#s&&this.#p()}setQuery(e){this.#a&&e!==this.#u&&(this.#u=e,this.#k(),this.#s&&this.#p())}close(e=!0){if(!this.#s)return;this.#s=!1,this.element.remove(),this.#e.removeEventListener("keydown",this.#g,!0),this.#r?.(),this.#r=null;let t=this.#l;this.#l=void 0,e&&t?.()}#c=null;#b(e){this.#c=e,this.#p()}#p(){let e=this.#c;e&&it(this.element,e,{align:"start",side:"below",gap:6,margin:10,fallback:"clamp"})}#k(){let e=Cs(this.#u);this.#i=e?this.#o.filter(t=>ba(t.label,e)||t.englishLabel&&ba(t.englishLabel,e)||t.keywords?.some(n=>Cs(n).includes(e))):this.#o,this.#t=Math.min(this.#t,Math.max(0,this.#i.length-1)),this.#I()}#I(){let e=document.createDocumentFragment();if(this.#i.length===0){e.append(x("div","nb-menu-empty",this.t("No results"))),this.element.replaceChildren(e);return}let t;this.#i.forEach((n,o)=>{n.group&&n.group!==t&&(t=n.group,e.append(x("div","nb-menu-group",n.group)));let s=x("div","nb-menu-item");s.dataset.index=String(o),s.dataset.active=String(o===this.#t),s.setAttribute("role","menuitem"),s.id=`nb-menu-item-${o}`;let r=x("span","nb-menu-icon");r.append(typeof n.icon=="string"?Ue(n.icon):x("span",void 0,n.icon.text));let a=x("span","nb-menu-copy");a.append(x("span","nb-menu-label",n.label)),n.description&&a.append(x("span","nb-menu-desc",n.description)),s.append(r,a),n.shortcut&&s.append(x("span","nb-menu-key",n.shortcut)),e.append(s)}),this.element.replaceChildren(e),this.element.setAttribute("aria-activedescendant",`nb-menu-item-${this.#t}`)}#P(e){if(e===this.#t)return;this.#t=e;for(let n of Array.from(this.element.querySelectorAll("[data-index]")))n.dataset.active=String(Number(n.dataset.index)===e);this.element.querySelector(`[data-index="${e}"]`)?.scrollIntoView({block:"nearest"})}#H(e){this.close(),e.action()}#g=e=>{if(!this.#s||this.composing(e))return;let t=this.#i.length;switch(e.key){case"ArrowDown":e.preventDefault(),e.stopPropagation(),t>0&&this.#P((this.#t+1)%t);break;case"ArrowUp":e.preventDefault(),e.stopPropagation(),t>0&&this.#P((this.#t-1+t)%t);break;case"Home":e.preventDefault(),e.stopPropagation(),this.#P(0);break;case"End":e.preventDefault(),e.stopPropagation(),this.#P(Math.max(0,t-1));break;case"Enter":e.preventDefault(),e.stopPropagation();{let n=this.#i[this.#t];n&&this.#H(n)}break;case"Escape":e.preventDefault(),e.stopPropagation(),this.close();break;case"Tab":e.preventDefault(),e.stopPropagation();break;default:break}}};Z();function nc(i,e){return`${i?"⌘":""}${e}`}function qo(i){let e=i.getFullYear(),t=String(i.getMonth()+1).padStart(2,"0"),n=String(i.getDate()).padStart(2,"0");return`${e}-${t}-${n}`}function oc(i){let e=String(i.getHours()).padStart(2,"0"),t=String(i.getMinutes()).padStart(2,"0");return`${qo(i)} ${e}:${t}`}function fa(i,e){let t=new Date(i);return t.setDate(t.getDate()+e),t}var ga="Basic blocks",ic=[{type:"paragraph",label:"Text",group:ga,keywords:["plain","p"],shortcut:"⌥0"},...[1,2,3,4,5,6].map(i=>({type:"heading",level:i,label:`Heading ${i}`,group:ga,keywords:[`h${i}`,...i===1?["title"]:i===2?["subtitle"]:[]],shortcut:`⌥${i}`})),{type:"bulleted",label:"Bulleted list",group:"Lists",keywords:["bullet","ul","unordered"]},{type:"numbered",label:"Numbered list",group:"Lists",keywords:["number","ol","ordered"]},{type:"todo",label:"To-do list",group:"Lists",keywords:["task","checkbox","check"]},{type:"quote",label:"Quote",group:"Blocks",keywords:["blockquote","citation"]},{type:"code",label:"Code block",group:"Blocks",keywords:["code","pre","snippet"]},{type:"divider",label:"Divider",group:"Blocks",keywords:["hr","line","separator"],description:"Visually separate content"},{type:"callout",label:"Callout",group:"Blocks",keywords:["note","info","warning"]}];function ma(i,e){for(let t of i){let n=e(t.label);n!==t.label&&(t.englishLabel=t.label,t.label=n),t.description&&t.group!=="Date"&&(t.description=e(t.description)),t.group&&(t.group=e(t.group))}return i}function xa(i){let e=/\bMac\b|\biPad\b|\biPhone\b/u.test(navigator.platform),t=ic.map(({type:s,level:r,shortcut:a,...l})=>({...l,icon:On(s,r),...a&&{shortcut:nc(e,a)},action:()=>i.convert(s,r?{level:r}:{})})),n=(s,r,a,l)=>({label:s,icon:a,group:"Alignment",keywords:["align",r,s.toLowerCase()],shortcut:l,action:()=>i.alignBlock(r)});t.push(n("Align left","left","alignLeft","⇧L"),n("Align center","center","alignCenter","⇧E"),n("Align right","right","alignRight","⇧R"));let o=(s,r,a)=>({label:s,description:a(),icon:r,group:"Date",keywords:["date","time",s.toLowerCase()],action:()=>i.insertText(a())});return t.push(o("Today","calendar",()=>qo(new Date)),o("Tomorrow","calendar",()=>qo(fa(new Date,1))),o("Yesterday","calendar",()=>qo(fa(new Date,-1))),o("Now","clock",()=>oc(new Date))),t.push({label:"Table",description:"Simple editable table",icon:"table",group:"Data",keywords:["grid","spreadsheet","sheet","rows"],action:()=>i.convert("table")},{label:"Database",description:"Rows with typed properties",icon:"database",group:"Data",keywords:["properties","data","table","records","select"],action:()=>i.convert("database",{database:Ye({variant:"database"})})}),i.linkPage&&t.push({label:"Link page",description:"Insert a link to another page",icon:"page",group:"Pages",keywords:["page","link","link-page","wiki","reference","subpage","[["],action:()=>i.linkPage?.()}),i.createPage&&t.push({label:"New page",description:"Create and link a new page",icon:"plus",group:"Pages",keywords:["page","new","new-page","subpage","create","doc"],action:()=>i.createPage?.()}),t.push({label:"Move Up",description:"Move this block one position up",icon:"arrowUp",group:"Actions",keywords:["move","up","moveup","shift","reorder"],action:()=>i.moveBlock("before")},{label:"Move Down",description:"Move this block one position down",icon:"arrowDown",group:"Actions",keywords:["move","down","movedown","shift","reorder"],action:()=>i.moveBlock("after")},{label:"Copy",description:"Copy this block to the clipboard",icon:"copy",group:"Actions",keywords:["copy","clipboard","duplicate"],action:()=>i.copyBlock()}),ma(t,i.t)}function ya(i){let e=i.block,t=e.id,n=[];for(let r of Hn){let a=e.type===r.type&&(r.type!=="heading"||(e.props.level??1)===(r.level??1));n.push({label:r.label,icon:On(r.type,r.level),group:"Turn into",...a?{description:"Current type"}:{},action:()=>{let l=i.pointFromCaret(),c=gt(i.getDoc(),t,r.type,r.level?{level:r.level}:{});i.commit(c,{anchor:l,focus:l})}})}let o=(r,a,l,c)=>({label:r,icon:a,group:"Actions",action:l,...c&&{shortcut:c}}),s=r=>{let a=i.pointFromCaret();i.commit(r(i.getDoc(),t),{anchor:a,focus:a})};return n.push({...o("Copy","copy",()=>i.copyBlock(i.pointFromCaret().offset)),description:"Copy this block to the clipboard"},o("Copy link","link",i.copyLink),o("Duplicate","duplicate",()=>{let r=Re(e),a=Le(i.getDoc(),t,r,"after"),l={blockId:r.id,offset:0};i.commit(a,{anchor:l,focus:l}),i.focusBlock(r.id,0)},"⌘D"),o("Copy as Markdown","copy",i.copyMarkdown),o("Indent","indent",()=>s(Bn),"Tab"),o("Outdent","outdent",()=>s(Zt),"⇧Tab"),o("Delete","trash",i.deleteBlock)),ma(n,i.t)}function va(i){let{t:e,count:t}=i,n=e("Selected ({count} blocks)",t),o=(s,r,a,l)=>({group:n,label:e(s,t),icon:r,shortcut:a,action:l});return[o("Copy {count} blocks","copy","⌘C",i.copyBlocks),{group:n,label:e("Copy as Markdown"),icon:"copy",action:i.copyMarkdown},o("Duplicate {count} blocks","duplicate","⌘D",i.duplicateBlocks),o("Delete {count} blocks","trash","⌫",i.deleteBlocks)]}fe();Z();var fn=class{element;onHide=null;#e;#n;#o;#i=new Set;#t=-1;#s=null;#a=null;#u=!1;constructor(e,t){this.#e=e,this.#n=[...t.rows],this.#o=t.selectable??!1,this.element=document.createElement("div"),this.element.className=`nb-popover ${t.className??""}`.trim(),this.element.setAttribute("role","menu"),this.element.setAttribute("aria-label",t.ariaLabel);let n;for(let o of this.#n){if(o.section&&o.section!==n){let s=document.createElement("div");s.className="nb-popover-heading",s.textContent=o.section,this.element.append(s),n=o.section}o.element.dataset.rowKey=o.key,this.element.append(o.element)}this.element.addEventListener("pointerdown",o=>{o.target?.closest("[data-row-key]")&&o.preventDefault()}),this.element.addEventListener("click",o=>{let s=o.target?.closest("[data-row-key]");if(!s)return;let r=this.#n.find(a=>a.element===s);r&&(o.preventDefault(),this.#p(r))})}get isVisible(){return this.#u}show(e,t,n){this.hide(),this.#a=n;let o=this.#n.findIndex(s=>this.#i.has(s.key));this.#t=o>=0?o:-1,this.#r(),this.#e.append(this.element),this.#u=!0,this.element.style.visibility="hidden",this.#l(e),this.element.style.visibility="",this.#s=zt({element:this.element,trigger:t,onDismiss:()=>this.hide()}),window.addEventListener("keydown",this.#k,!0)}setSelected(e){this.#i=new Set(e),this.#u&&this.#d()}hide(){this.#u&&(this.#u=!1,this.element.remove(),this.#a=null,this.#s?.(),this.#s=null,window.removeEventListener("keydown",this.#k,!0),this.onHide?.())}#l(e){it(this.element,e,{align:"center",side:"below",gap:6,margin:8})}#r(){this.#d(),this.#c()}#d(){if(this.#o)for(let e of this.#n){let t=this.#i.has(e.key);e.element.dataset.selected=String(t),e.element.setAttribute("aria-checked",String(t))}}#c(){this.#n.forEach((e,t)=>{e.element.dataset.focus=String(t===this.#t)})}#b(e){let t=this.#n.length;t!==0&&(this.#t<0?this.#t=e>0?0:t-1:this.#t=(this.#t+e+t)%t,this.#c(),this.#n[this.#t]?.element.scrollIntoView({block:"nearest"}))}#p(e){let t=this.#a;this.hide(),t?.(e.value)}#k=e=>{if(!this.#u)return;let t=!0;switch(e.key){case"ArrowDown":case"ArrowRight":this.#b(1);break;case"ArrowUp":case"ArrowLeft":this.#b(-1);break;case"Home":this.#t=0,this.#c();break;case"End":this.#t=this.#n.length-1,this.#c();break;case"Enter":case" ":{let n=this.#n[this.#t];n&&this.#p(n);break}case"Escape":this.hide();break;default:t=!1}t&&(e.preventDefault(),e.stopPropagation())}};var sc=["bold","code","italic","link","strike","underline"],rc=[{align:"left",label:"Align left",icon:"alignLeft"},{align:"center",label:"Align center",icon:"alignCenter"},{align:"right",label:"Align right",icon:"alignRight"}],wa=i=>i.charAt(0).toUpperCase()+i.slice(1),ac=[{kind:"color",title:"Color",defaultLabel:"Default Color"},{kind:"background",title:"Background",defaultLabel:"Default Background"}];function _n(i,e,t,n,{title:o=t,dropdown:s=!1,groupStart:r=!1}={}){let a="nb-tool"+(s?" nb-tool-dropdown":"")+(r?" nb-tool-group-start":""),l=L(a,{icon:e});return l.dataset.key=i,l.setAttribute("aria-label",t),l.title=o,s&&(l.setAttribute("aria-haspopup","menu"),l.setAttribute("aria-expanded","false"),l.append(re("chevron","nb-chev"))),l.addEventListener("pointerdown",c=>c.preventDefault()),l.addEventListener("click",c=>{c.preventDefault(),n()}),l}function ka(i,e,t,n){let o=L("nb-popover-row");return o.setAttribute("role","menuitemradio"),o.setAttribute("aria-label",t),o.append(re(n,"nb-align-icon"),x("span","nb-align-label",t),re("check","nb-popover-check")),{key:e,value:i,element:o}}function lc(i,e,t,n,o){let s=L("nb-popover-row");s.setAttribute("role","menuitem"),s.setAttribute("aria-label",t?i(`${wa(t)} ${e==="color"?"text color":"background"}`):n);let r=x("span","nb-color-a");r.textContent="A",r.dataset.kind=e,t&&(e==="color"?r.style.color=`var(--nb-fg-${t})`:r.style.background=`var(--nb-hl-${t})`);let a=x("span","nb-color-label");return a.textContent=n,s.append(r,a),{key:`${e}:${t??"default"}`,value:{kind:e,color:t},element:s,section:o}}function cc(i,e){let t=[];for(let n of ac)for(let o of[null,...jt]){let s=o?wa(o):n.defaultLabel;t.push(lc(e,n.kind,o,e(s),e(n.title)))}return new fn(i,{ariaLabel:e("Color and highlight"),className:"nb-color-popover",rows:t})}function Ds(i){return`align:${i}`}function dc(i,e){return new fn(i,{ariaLabel:e("Alignment"),className:"nb-align-popover",selectable:!0,rows:rc.map(t=>ka(t.align,Ds(t.align),e(t.label),t.icon))})}function Ts(i,e){return`turn:${i}:${e??""}`}function uc(i,e){return new fn(i,{ariaLabel:e("Turn into"),className:"nb-align-popover nb-turninto-popover",selectable:!0,rows:Hn.map(t=>ka({type:t.type,level:t.level},Ts(t.type,t.level),e(t.label),On(t.type,t.level)))})}var Go=class{constructor(e,t,n,o,s,r,a,l){this.t=e;this.#e=t,this.#i=n,this.#t=o,this.#s=s,this.#a=r,this.#u=a,this.#l=l,this.element=x("div","nb-toolbar"),this.element.setAttribute("role","toolbar"),this.element.setAttribute("aria-label",e("Text formatting")),this.element.style.visibility="hidden",this.#r=_n("turn-into","turnInto",e("Turn into"),()=>this.#w(),{dropdown:!0}),this.#d=_n("align","alignLeft",e("Alignment: Left"),()=>this.#N(),{title:e("Alignment"),dropdown:!0,groupStart:!0}),this.element.append(this.#r,this.#d);for(let c of sc){if(c==="link"){this.#o=_n(c,"link",e("Add link"),()=>this.#t(),{title:e("Link · K")}),this.element.append(this.#o);continue}let d=No.find(h=>h.key===c);if(!d)continue;let p=e(d.label),u=_n(c,d.icon,`${p} (${d.shortcut})`,()=>this.#i(c),{title:`${p} · ${d.shortcut}`,groupStart:c==="bold"});this.#n.set(d.key,u),this.element.append(u)}this.#c=_n("color","highlight",e("Highlight"),()=>this.#B(),{dropdown:!0,groupStart:!0}),this.element.append(this.#c)}t;element;#e;#n=new Map;#o=null;#i;#t;#s;#a;#u;#l;#r;#d;#c;#b=null;#p=null;#k=null;#I="left";#P="paragraph";#H;#g=!1;get isVisible(){return this.#g}#S(){if(!this.#b){let e=uc(this.#e,this.t);e.onHide=()=>{this.#r.setAttribute("aria-expanded","false")},this.#b=e}return this.#b}#A(){if(!this.#p){let e=dc(this.#e,this.t);e.onHide=()=>{this.#d.setAttribute("aria-expanded","false")},this.#p=e}return this.#p}#C(){if(!this.#k){let e=cc(this.#e,this.t);e.onHide=()=>{this.#c.setAttribute("aria-expanded","false")},this.#k=e}return this.#k}#v(){this.#b?.hide(),this.#p?.hide(),this.#k?.hide()}#w(){let e=this.#S();if(e.isVisible){e.hide();return}this.#v(),e.setSelected([Ts(this.#P,this.#H)]),e.show(this.#r.getBoundingClientRect(),this.#r,t=>this.#a(t.type,t.level)),this.#r.setAttribute("aria-expanded","true")}#N(){let e=this.#A();if(e.isVisible){e.hide();return}this.#v(),e.setSelected([Ds(this.#I)]),e.show(this.#d.getBoundingClientRect(),this.#d,t=>this.#s(t)),this.#d.setAttribute("aria-expanded","true")}#B(){let e=this.#C();if(e.isVisible){e.hide();return}this.#v(),e.show(this.#c.getBoundingClientRect(),this.#c,t=>t.kind==="color"?this.#l(t.color):this.#u(t.color)),this.#c.setAttribute("aria-expanded","true")}#G(e){let t=e==="center"?"alignCenter":e==="right"?"alignRight":"alignLeft";this.#d.firstElementChild.replaceWith(Ue(t)),this.#d.setAttribute("aria-label",this.t(`Alignment: ${e.charAt(0).toUpperCase()}${e.slice(1)}`))}show(e,t,n="left",o="paragraph",s){this.#g||(this.#e.append(this.element),this.#g=!0),this.update(t,n,o,s),this.element.style.visibility="hidden",it(this.element,e,{align:"center",side:"above",gap:8,margin:8}),this.element.style.visibility=""}update(e,t="left",n="paragraph",o){for(let[s,r]of this.#n)r.dataset.active=String(e[s]===!0),r.setAttribute("aria-pressed",String(e[s]===!0));this.#o&&(this.#o.dataset.active=String(!!e.link)),t!==this.#I&&(this.#I=t,this.#G(t)),this.#p?.setSelected([Ds(t)]),this.#P=n,this.#H=o,this.#b?.setSelected([Ts(n,o)])}hide(){this.#v(),this.#g&&(this.#g=!1,this.element.remove())}},Wo=class{element;#e;#n;#o=null;#i=!1;#t=null;constructor(e,t){this.#e=e,this.element=x("div","nb-link-popover"),this.element.style.visibility="hidden",this.#n=x("input","nb-link-input"),this.#n.type="url",this.#n.placeholder=t("Paste or type a link…"),this.#n.setAttribute("aria-label",t("Link URL"));let n=L("nb-link-apply");n.textContent=t("Apply"),n.addEventListener("pointerdown",o=>o.preventDefault()),n.addEventListener("click",()=>this.#s(this.#n.value.trim()||null)),this.#n.addEventListener("keydown",o=>{o.key==="Enter"?(o.preventDefault(),this.#s(this.#n.value.trim()||null)):o.key==="Escape"&&(o.preventDefault(),this.#s(null))}),this.element.append(this.#n,n)}show(e,t,n){this.hide(),this.#o=n,this.#n.value=t??"",this.#e.append(this.element),this.#i=!0,this.element.style.visibility="hidden",it(this.element,e,{align:"start",side:"above",gap:10,marginX:10,marginY:8}),this.element.style.visibility="",this.#t=zt({element:this.element,onDismiss:()=>this.#s(null)}),this.#n.focus(),this.#n.select()}hide(){this.#i&&(this.#i=!1,this.element.remove(),this.#t?.(),this.#t=null),this.#o=null}#s(e){let t=this.#o;this.hide(),t?.(e)}};function Ta(i,e){i&&(i.setData("text/plain",e.text),i.setData("text/html",e.html),i.setData("application/x-nobita+json",e.json))}function hc(i){let e=i.trim();return e?/^[a-z][a-z0-9+.-]*:/iu.test(e)||e.startsWith("#")||e.startsWith("/")?J(e)??"":/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(e)?`mailto:${e}`:J(`https://${e}`)??"":""}function Yo(i){return{x:i.left,y:i.top,left:i.left,right:i.right,top:i.top,bottom:i.bottom}}var Ea=new WeakMap;function bc(i){let e=i.ownerDocument,t=e.defaultView?.CSSStyleSheet,n=i.adoptedStyleSheets;if(!n||!t?.prototype.replaceSync){i.append(x("style",void 0,Jo));return}let o=Ea.get(e);if(o||(o=new t,o.replaceSync(Jo),Ea.set(e,o)),!n.includes(o))return i.adoptedStyleSheets=[o,...n],()=>{i.adoptedStyleSheets=i.adoptedStyleSheets.filter(s=>s!==o)}}var Es=Symbol(),Ut=class{t;root;store;#e;#n;#o;#i;#t;#s;#a;#u;#l;#r={custom:new Map,databases:new Map,revealed:new WeakSet};#d=!1;#c=new Map;#b=new Map;#p;#k=[];#I=[];#P=null;#H=null;#g;#S;#A;#C;#v;#w=null;#N;#B=null;#G="";#F=new Map;#R=null;#D=null;#he=0;#J=!1;#E=null;#Q=0;#be=!1;#O=null;#Z=null;#f=new Set;#T=null;#ee=null;#M=new Set;#Y=null;#U;#x=!1;#W=0;#fe=new AbortController;#te=!1;#K=null;#m=!1;#se=()=>{this.#Ht()};#Je=()=>{this.#S.hide(),this.#A.hide()};#re=e=>this.#te||e.isComposing||e.keyCode===229;#Ae=e=>{if(!(e.key!=="Escape"||this.#re(e)||!(this.#D!==null||this.#E!==null||this.#g.isOpen||this.#S.isVisible||this.#A.element.parentNode!==null))){if(this.#S.isVisible){let n=this.#L();this.#Y=n?this.#Nt(n):null}this.#D=null,this.#E=null,this.#g.close(),this.#S.hide(),this.#A.hide(),e.preventDefault(),e.stopPropagation()}};constructor(e,t={}){this.t=Bs(t.dictionary),this.#n=e,this.#o={...t},this.#e=t.placeholder??"Type '/' for commands",this.#i=t.readonly??!1;let n=t.doc===void 0?Tt():It(t.doc);this.store=new Nn(n,{...t.historyLimit===void 0?{}:{historyLimit:t.historyLimit}}),this.root=e.shadowRoot??e.attachShadow({mode:"open"}),this.root.replaceChildren();let o=t.theme??"light";this.#n.dataset.theme=o,this.#U=bc(this.root);let s=x("div","nb-root");s.dataset.theme=o,this.#t=x("div","nb-page");let r=x("div","nb-title-wrap");this.#s=x("div","nb-title"),this.#s.contentEditable=this.#i?"false":"true",this.#s.spellcheck=t.spellcheck??!0,this.#s.setAttribute("role","textbox"),this.#s.setAttribute("aria-label",this.t("Document title")),this.#s.dataset.placeholder=this.t("Untitled"),r.append(this.#s),this.#a=x("div","nb-body"),this.#a.tabIndex=-1,this.#a.contentEditable=this.#i?"false":"true",this.#a.spellcheck=t.spellcheck??!0,this.#a.setAttribute("role","textbox"),this.#a.setAttribute("aria-multiline","true"),this.#a.setAttribute("aria-label",this.t("Document body")),this.#u=x("div","nb-tail"),this.#t.append(r,this.#a,this.#u);let a=x("div","nb-scroll");a.append(this.#t),s.append(a),this.#l=x("div","nb-overlay"),s.append(this.#l),this.root.append(s),this.#g=new _o(this.root,this.#l,this.t,this.#re),this.#S=new Go(this.t,this.#l,c=>this.#Te(c),()=>this.#bt(),c=>this.#Et(c),(c,d)=>this.#jt(c,d),c=>this.#Mt(c),c=>this.#qe(c)),this.#A=new Wo(this.#l,this.t),this.#Qe(),this.#rt();let l=c=>{this.#d=c,this.#k=[],this.#xe(this.doc.blocks,[])};window.addEventListener("beforeprint",()=>l(!0),{signal:this.#fe.signal}),window.addEventListener("afterprint",()=>l(!1),{signal:this.#fe.signal}),this.#Ze(),this.#xe(this.store.doc.blocks),this.#Ce(),this.#C=this.store.subscribe(c=>this.#ce(c)),this.#v=this.store.subscribeSelection(c=>{this.#B=c}),this.#m=!0,t.collaboration&&this.setCollaboration(t.collaboration),t.autofocus&&this.focus()}#ge;#we=0;collaborationReady=Promise.resolve();setCollaboration(e){let t=++this.#we;return this.#ge?.(),this.#ge=void 0,this.#t.inert=!!e,this.collaborationReady=e?Promise.resolve().then(()=>(Da(),Ca)).then(({connect:n})=>{if(t!==this.#we)return;let o=n(e,this.store,this.root,this.#l,()=>this.#de(this.store.selection,!0));t===this.#we?this.#ge=o:o()}).finally(()=>{t===this.#we&&(this.#t.inert=!1)}):Promise.resolve(),this.collaborationReady}get doc(){return this.store.doc}get readonly(){return this.#i}get isReady(){return this.#m&&!this.#t.inert}get focusedBlockId(){return this.#w}get placeholder(){return this.#e}setPlaceholder(e){this.#e=e,this.#ae()}get mentionProvider(){return this.#o.mentionProvider}set mentionProvider(e){this.setMentionProvider(e)}setMentionProvider(e){this.#o.mentionProvider=e}get pageProvider(){return this.#o.pageProvider}set pageProvider(e){this.setPageProvider(e)}setPageProvider(e){this.#o.pageProvider=e}get uploadImage(){return this.#o.uploadImage}set uploadImage(e){this.setUploadImage(e)}setUploadImage(e){this.#o.uploadImage=e}setMediaUrlSanitizer(e){if(e!==this.#o.sanitizeMediaUrl){e?this.#o.sanitizeMediaUrl=e:delete this.#o.sanitizeMediaUrl;for(let t of this.#b.values())t.refreshMedia()}}setMediaUrlBlockedHandler(e){e?this.#o.onBlockedMediaUrl=e:delete this.#o.onBlockedMediaUrl}mediaUrl(e,t,n=!1){let o=this.#o.sanitizeMediaUrl;return jr(e,t,o,n?this.#o.onBlockedMediaUrl:void 0)??(!o&&!n&&e?"":null)}#me=(e,t)=>this.mediaUrl(e,t,!0);getSelection(){return this.#L()}getSelectedBlockIds(){return this.#f.size===0?[]:Se(this.store.doc.blocks).filter(e=>this.#f.has(e.id)).map(e=>e.id)}selectBlocks(e){let t=e.filter(n=>R(this.store.doc.blocks,n)!==null);if(t.length===0){this.clearBlockSelection();return}this.#q(t,t[0],t[t.length-1],!0)}clearBlockSelection(){this.#f.size===0&&this.#M.size===0&&this.#T===null&&this.#ee===null||(this.#f.clear(),this.#T=null,this.#ee=null,this.#Ue(),this.#ae())}registerCustomBlock(e,t){if(!ue(e))throw new TypeError("Expected a custom: block type");t?this.#r.custom.set(e,t):this.#r.custom.delete(e);for(let n of this.#b.values())n.block.type===e&&n.renderCustomBlock()}registerSlashBlock(e){let{id:t,label:n,keywords:o}=e,s={id:t,label:n,...o&&{keywords:o},create:()=>e.create()};return this.#F.set(s.id,s),this.#R&&this.#g.close(),()=>{this.#F.get(s.id)===s&&(this.#F.delete(s.id),this.#R&&this.#g.close())}}getDoc(){return this.store.doc}getJSON(e=!1){return xo(this.store.doc,e)}getMarkdown(){return Fn(this.store.doc,{resolveDatabase:this.#j})}getHTML(){return Mt(this.store.doc.blocks,new ve(this.#j))}getBlockLink(e){return this.#b.has(e)||R(this.store.doc.blocks,e)?`#block-${encodeURIComponent(e)}`:null}insertPageLink(e,t={}){if(this.#i)return null;let n=e.id.trim();if(!n)return null;let o=e.title.trim()||"Untitled page",s=e.icon?.trim(),r=P("page",{props:{pageId:n,pageTitle:o,...s?{pageIcon:s}:{}}}),a=t.afterBlockId??this.#w??this.store.selection?.focus.blockId??this.store.doc.blocks[this.store.doc.blocks.length-1]?.id??null,l=a?Le(this.store.doc,a,r,"after"):this.store.doc;return l===this.store.doc&&(l={...this.store.doc,blocks:[...this.store.doc.blocks,r]}),this.#h(l,this.store.selection),r.id}refreshPageLinks(){for(let t of this.#b.values())t.refreshPageLink();let e=t=>this.pageInfo(t);ds(this.#a,e),ds(this.#l,e)}insertInlinePageLink(e){if(this.#i)return!1;let t=e.id.trim();if(!t)return!1;let n=e.title.trim()||"Untitled page",o=e.icon?.trim(),s=this.#L()??this.#B,r=this.store.doc,a=null;if(s)if(this.#z(s))a=s.focus;else{let u=this.#$e(r,s);r=u.doc,a=u.caret}else if(this.#w){let u=R(r.blocks,this.#w);u&&le(u)&&(a={blockId:u.id,offset:B(u.text)})}if(!a)return!1;let l=R(r.blocks,a.blockId);if(!l||!le(l)||l.type==="code")return!1;let c=Fe(l.text,a.offset,n,{page:{id:t,title:n,...o?{icon:o}:{}}}),d=Y(r,l.id,c),p={blockId:l.id,offset:a.offset+n.length};return this.#h(d,A(p)),this.#y(l.id,p.offset),!0}get onOpenPage(){return this.#o.onOpenPage}set onOpenPage(e){this.#o.onOpenPage=e}get resolvePage(){return this.#o.resolvePage}set resolvePage(e){this.#o.resolvePage=e,this.refreshPageLinks()}setDoc(e,t={}){let n=It(e);this.clearBlockSelection(),this.#Y=null,this.#g.close(),this.#S.hide(),this.#R=null,this.#D=null,this.#E=null,this.#s.blur(),this.store.replaceDoc(n,t),this.#xe(this.store.doc.blocks),this.#Ce()}focus(e,t){if(e){this.#y(e,t??0);return}let n=this.store.doc.blocks[0];if(n){let o=B(n.text);this.#y(n.id,t??o)}else this.#s.focus()}blur(){document.activeElement?.blur()}focusTitle(){this.#s.focus();let e=be(this.root);if(!e)return;let t=document.createRange();t.selectNodeContents(this.#s),t.collapse(!1),e.removeAllRanges(),e.addRange(t)}setReadonly(e){if(this.#i!==e){if(this.#i=e,!e)for(let t of this.#r.databases.values())t.view=null,t.groups.clear();this.#n.toggleAttribute("readonly",e),this.#s.contentEditable=e?"false":"true",this.#a.contentEditable=e?"false":"true",e&&(this.#g.close(),this.#R=null,this.#D=null,this.#E=null,this.#S.hide(),this.#A.hide());for(let t of this.#c.values())t.setReadonly(e);this.#ae()}}setRelationSync(e){this.#o.onRelationSync=e}setTheme(e){this.#o.theme=e,this.#n.dataset.theme=e;let t=this.root.querySelector(".nb-root");t&&(t.dataset.theme=e)}setTitle(e){this.store.update(t=>t.title===e?t:{...t,title:e},{history:!1,source:"set-title"}),this.#Ce()}undo(){let e=this.root.activeElement===this.#s,t=this.store.undo();return t&&(e?this.focusTitle():this.#ue()),t}redo(){let e=this.root.activeElement===this.#s,t=this.store.redo();return t&&(e?this.focusTitle():this.#ue()),t}#ue(){let e=this.store.selection;if(!e)return;let t=R(this.store.doc.blocks,e.anchor.blockId),n=R(this.store.doc.blocks,e.focus.blockId);if(n){if(n.type==="table"&&e.anchor.blockId===e.focus.blockId){this.#y(n.id,0);return}if(!le(n)||t&&!le(t)){this.#Ke(t?.id??n.id,n.id);return}this.#de(e,!1)}}insertMarkdown(e){let t=sn(e);this.#Dt(t.blocks)}[Es](){this.#p?.rebindParent()}destroy(){if(this.setCollaboration(null),!this.#x){this.#x=!0,this.#p?.destroy(),this.#fe.abort(),this.#C(),this.#v(),this.#g.close(!1),this.#D=null,this.#E=null,this.#S.hide(),this.#A.hide(),this.#Ft(),this.clearBlockSelection(),this.#M.clear();for(let e of this.#c.values())e.destroy();this.#c.clear(),this.#b.clear(),this.#P=null,this.#H=null,this.store.destroy(),this.#U?.(),this.root.replaceChildren()}}setFocusedBlock(e){this.#w=e}registerView(e){this.#b.set(e.id,e)}unregisterView(e){this.#b.delete(e)}focusBlock(e,t=0){this.#y(e,t)}beforeInput(e,t){if(this.#i){t.preventDefault();return}if(t.isComposing)return;switch(t.inputType){case"insertText":t.preventDefault(),this.#Oe(e,t.data??"");return;case"insertParagraph":t.preventDefault(),this.#$t(e);return;case"insertLineBreak":t.preventDefault(),this.#Oe(e,`
`);return;case"deleteContentBackward":case"deleteWordBackward":case"deleteSoftLineBackward":case"deleteHardLineBackward":t.preventDefault(),this.#xt(e);return;case"deleteContentForward":case"deleteWordForward":case"deleteSoftLineForward":case"deleteHardLineForward":t.preventDefault(),this.#yt(e);return;case"formatBold":t.preventDefault(),this.#Te("bold");return;case"formatItalic":t.preventDefault(),this.#Te("italic");return;case"formatUnderline":t.preventDefault(),this.#Te("underline");return;case"formatStrikeThrough":t.preventDefault(),this.#Te("strike");return;case"historyUndo":t.preventDefault(),this.undo();return;case"historyRedo":t.preventDefault(),this.redo();return;case"insertFromDrop":t.preventDefault();return;default:return}}domInput(e){if(this.#i)return;let t=this.#V(e);if(!t)return;let n=t.textElement;if(!n)return;let o=Ft(n);if(H(o)===H(t.block.text))return;let s=Be(this.root),r=B(o);s&&n.contains(s.startContainer)&&(r=Ze(n,s.startContainer,s.startOffset));let a={blockId:e,offset:r},l=Y(this.store.doc,e,o);this.#h(l,A(a),{mergeKey:`text:${e}`})}keyDown(e,t){let n=t.metaKey||t.ctrlKey;if(t.key==="Escape"){t.preventDefault(),this.#q([e],e,e);return}if(n&&t.key.toLowerCase()==="a"){t.preventDefault(),this.#Ut(e);return}if(this.#p&&(t.key==="ArrowLeft"||t.key==="ArrowRight")&&this.#xe(this.doc.blocks,[e]),this.#i)return;let o=this.#L(),s=this.#V(e)?.block??R(this.store.doc.blocks,e),r=o?this.#Fe(e,o):0,a=s?B(s.text):0;if(n&&t.key.toLowerCase()==="z"&&!t.shiftKey){t.preventDefault(),this.undo();return}if(n&&t.key.toLowerCase()==="z"&&t.shiftKey||n&&t.key.toLowerCase()==="y"){t.preventDefault(),this.redo();return}if(n&&t.shiftKey){let l=t.key.toLowerCase(),d={l:"left",e:"center",r:"right"}[l];if(d){t.preventDefault(),this.#Et(d);return}}if(n&&!t.altKey){let l=t.key.toLowerCase();if(l==="b"||l==="i"||l==="u"||l==="e"){t.preventDefault();let c=l==="b"?"bold":l==="i"?"italic":l==="u"?"underline":"code";this.#Te(c);return}if(l==="k"){t.preventDefault(),this.#bt();return}if(t.shiftKey&&l==="s"){t.preventDefault(),this.#Te("strike");return}if(t.key==="Enter"){t.preventDefault(),this.#et(e);return}if(t.shiftKey&&(t.key==="ArrowUp"||t.key==="ArrowDown")){t.preventDefault(),this.#ct(e,t.key==="ArrowUp"?"before":"after");return}}if(n&&t.altKey){if(t.key==="ArrowUp"||t.key==="ArrowDown"){t.preventDefault(),this.#ct(e,t.key==="ArrowUp"?"before":"after");return}let l=t.key,d={0:{type:"paragraph"},1:{type:"heading",level:1},2:{type:"heading",level:2},3:{type:"heading",level:3},4:{type:"heading",level:4},5:{type:"heading",level:5},6:{type:"heading",level:6},8:{type:"bulleted"},9:{type:"numbered"},c:{type:"code"}}[l.toLowerCase()];if(d){t.preventDefault(),this.#Ve(e,d.type,d.level?{level:d.level}:{});return}}if(t.key==="Tab"){if(t.preventDefault(),s?.type==="code"){t.shiftKey||this.#Oe(e,"  ");return}t.shiftKey?this.#ze(e):this.#Vt(e);return}if(n&&t.key==="Backspace"){t.preventDefault(),this.#zt(e);return}if(t.key==="Backspace"&&!n){if(o&&!this.#z(o)){t.preventDefault(),this.#Be();return}r===0&&(t.preventDefault(),this.#xt(e));return}if(t.key==="Delete"&&!n){if(o&&!this.#z(o)){t.preventDefault(),this.#Be();return}r>=a&&(t.preventDefault(),this.#yt(e));return}if(t.key==="ArrowUp"&&!t.shiftKey&&r===0){let l=this.#je(e,-1);l&&(t.preventDefault(),this.#y(l.id,B(l.text)));return}if(t.key==="ArrowDown"&&!t.shiftKey&&r>=a){let l=this.#je(e,1);l&&(t.preventDefault(),this.#y(l.id,0));return}}paste(e,t){if(this.#i)return;let n=Array.from(t.clipboardData?.files??[]).find(s=>s.type.startsWith("image/"));if(n){t.preventDefault(),this.#o.uploadImage&&this.#Me(e,n);return}t.preventDefault();let o=jo(t,!!this.#o.sanitizeMediaUrl);if(o){if(o.inline&&o.blocks.length===1&&o.blocks[0]?.type==="paragraph"){let s=H(o.blocks[0].text);this.#Oe(e,s);return}this.#Dt(o.blocks)}}copy(e,t){let n=this.#L();if(!n||this.#z(n))return;let o=ha(this.store.doc.blocks,n);o.length!==0&&(e.preventDefault(),this.#ie(e,o),t&&this.#Be())}toggleTodo(e){this.#i||this.#h(Wi(this.store.doc,e),this.store.selection)}#ne=new Set;#ke;#He=new Map;#X(e=this.doc.blocks){return this.#ke!==e&&(this.#ke=e,this.#He=Lt(e)),this.#He}#j=this.resolveDatabase.bind(this);resolveDatabase(e,t){return(t?void 0:this.#X().get(e))??this.#o.resolveDatabase?.(e,t)}async databaseTargets(e){let n=[...this.#X()].map(([o,s])=>({databaseId:o,title:s.title||o})).filter(o=>o.title.toLowerCase().includes(e.toLowerCase()));try{return[...n,...await this.#o.databaseProvider?.(e)??[]]}catch{return n}}observeDatabases(e){return this.#ne.add(e),()=>{this.#ne.delete(e)}}refreshDatabases(){for(let e of this.#ne)e()}updateDatabase(e,t,n={}){if(this.#i)return;let o=this.#X().get(e);if(!o)return;t=ei(t);let s=Gi(this.doc,e,o,this.#o.sanitizeMediaUrl?os(t,this.#me,o):t);this.store.update(()=>s,{...n.mergeKey?{mergeKey:n.mergeKey}:{},source:"database"})}undoDatabase(){this.store.undo()}redoDatabase(){this.store.redo()}undoTable(){this.store.undo()}redoTable(){this.store.redo()}focusAfterTableHistory(e){R(this.store.doc.blocks,e)?this.#y(e,0):this.#de(this.store.selection,!1)}focusAfterBlock(e){let t=this.#je(e,1);if(t){this.#y(t.id,0);return}let{doc:n,block:o}=qn(this.store.doc,e),s={blockId:o.id,offset:0};this.#h(n,A(s)),this.#y(o.id,0)}updateTable(e,t,n={}){if(this.#i)return;let o=ce(this.store.doc,e,s=>({...s,props:{...s.props,table:t}}));this.store.update(()=>o,{...n.mergeKey?{mergeKey:n.mergeKey}:{},source:"table"})}setImage(e,t){if(this.#i)return;if(t.src&&this.#o.sanitizeMediaUrl){let o=this.#me(t.src,"image");if(!o)return;t={...t,src:o}}let n=Ji(this.store.doc,e,t);this.#h(n,this.store.selection),t.src&&this.#c.get(e)?.focusImageCaption()}async#Me(e,t,n){let o=this.#o.uploadImage;if(!o||this.#i)return;let s=this.#W;try{let r=await o(t);if(this.#x||this.#i||s!==this.#W||!R(this.store.doc.blocks,e))return;let a=typeof r=="string"?r:r.src,l=this.#o.sanitizeMediaUrl?this.#me(a??"","image"):a;if(!l)return;let c=typeof r=="string"?void 0:r.alt,d=typeof r=="string"?void 0:r.caption,p=P("image",{props:{src:l,...c?{alt:c}:{},...d?{caption:d}:{}}}),u=Le(this.store.doc,e,p,"after");if(n&&n.size>0){u=Pn(u,n).doc,this.clearBlockSelection();let h={blockId:p.id,offset:0};this.#h(u,A(h),{restore:!1})}else this.#h(u,this.store.selection);this.#V(p.id)?.focusImageCaption()}catch{}}pageInfo(e){return this.#o.resolvePage?.(e)??null}openPage(e){e&&this.#o.onOpenPage?.(e)}setCodeLanguage(e,t){this.#i||this.#h(Xi(this.store.doc,e,t),this.store.selection)}setCalloutTone(e,t){this.#i||this.#h(Yi(this.store.doc,e,t),this.store.selection)}openBlockMenu(e,t){let n=R(this.store.doc.blocks,e);if(!n)return;let o=ya({t:this.t,block:n,getDoc:()=>this.store.doc,pointFromCaret:()=>this.#oe(e),commit:(r,a)=>this.#h(r,a),focusBlock:(r,a)=>this.#y(r,a),copyBlock:r=>this.#vt(e,r),copyMarkdown:()=>this.#tt([n]),copyLink:()=>this.#Pt(e),deleteBlock:()=>this.#Yt(e)}),s=t instanceof Element?Yo(t.getBoundingClientRect()):{x:t.left,y:t.top,...t};this.#g.open({items:o,anchor:s,width:300})}#Se(e){let t=Qe(this.store.doc.blocks,this.#f);if(t.length===0)return;let n=va({t:this.t,count:t.length,copyBlocks:()=>this.#wt(t),copyMarkdown:()=>this.#tt(t),duplicateBlocks:()=>this.#ut(),deleteBlocks:()=>this.#pt()});this.#g.open({items:n,anchor:{x:e.left,y:e.top,...e},width:260})}addBlockAfter(e){if(this.#i)return;let{doc:t,block:n}=qn(this.store.doc,e);this.#h(t,A({blockId:n.id,offset:0})),this.#y(n.id,0)}beginDrag(e,t,n){if(this.#i)return;this.#O&&this.#Ft();let o=x("div","nb-drop-line");this.#O={blockId:e,startX:t.clientX,startY:t.clientY,moved:!1,pointerId:t.pointerId,handle:n,targetId:null,position:null,line:o,targetElement:null},window.addEventListener("pointermove",this.#Jt,!0),window.addEventListener("pointerup",this.#Qt,!0),window.addEventListener("pointercancel",this.#Zt,!0);try{n.setPointerCapture?.(t.pointerId)}catch{}}selectionChanged(){this.#Ht()}#_(e){return e instanceof Node?!!(e.nodeType===Node.ELEMENT_NODE?e:e.parentElement)?.closest(".nb-custom, .nb-caption, .nb-db, .nb-image-placeholder, .nb-page-link, .nb-table, input, textarea, select"):!1}#le(e){let t=this.#L();return t?t.focus.blockId:(e instanceof Node?mt(e,".nb-block"):null)?.dataset.blockId??this.#w}#Ne(e){return(e instanceof Node?mt(e,".nb-block"):null)?.dataset.blockId??null}#$(e){let t=null,n=Number.POSITIVE_INFINITY;for(let[o,s]of this.#c){let r=s.element.getBoundingClientRect(),a=e<r.top?r.top-e:e>r.bottom?e-r.bottom:0;a<n&&(n=a,t=o)}return t}#rt(){let e=this.#a,t=this.#fe.signal;e.addEventListener("keydown",n=>{if(this.#re(n))return;if(n.key==="Escape"&&n.target instanceof Element&&n.target.closest(".nb-page-link")){let s=this.#Ne(n.target);s&&(n.preventDefault(),this.#q([s],s,s));return}if(this.#_(n.target))return;if(this.#p&&!n.altKey&&!n.isComposing&&(n.ctrlKey||n.metaKey)&&(n.key==="Home"||n.key==="End")){let s=this.#dt(),r=n.key==="End",a=r?s.at(-1):s[0];if(!a)return;n.preventDefault();let l=n.shiftKey?this.#L()?.anchor:void 0;if(this.#f.size||!le(a))this.#Ke(n.shiftKey&&(this.#T??l?.blockId)||a.id,a.id);else{let c={blockId:a.id,offset:r?B(a.text):0};this.#de({anchor:l??c,focus:c})}return}if(this.#f.size>0){this.#Kt(n);return}let o=this.#le(n.target);o&&this.keyDown(o,n)},{signal:t}),e.addEventListener("beforeinput",n=>{if(this.#_(n.target))return;if(this.#f.size>0){n.preventDefault();return}let o=this.#le(n.target);o&&this.beforeInput(o,n)},{signal:t}),e.addEventListener("input",n=>{if(this.#_(n.target)||this.#te)return;let o=this.#le(n.target);o&&this.domInput(o)},{signal:t}),e.addEventListener("compositionstart",n=>{this.#_(n.target)||(this.#te=!0,this.#K=this.#le(null),this.#ae())},{signal:t}),e.addEventListener("compositionend",n=>{if(this.#_(n.target))return;this.#te=!1;let o=this.#K??this.#le(null);this.#K=null,o&&this.domInput(o),this.#st(),this.#ae()},{signal:t}),e.addEventListener("focusout",()=>{queueMicrotask(()=>this.#ae())},{signal:t}),e.addEventListener("paste",n=>{if(this.#_(n.target))return;if(this.#f.size>0){this.#Ct(n);return}let o=this.#le(n.target);o&&this.paste(o,n)},{signal:t}),e.addEventListener("copy",n=>{if(this.#_(n.target))return;if(this.#f.size>0){this.#De(n,!1);return}let o=this.#L();o&&this.#lt(o).start.blockId&&this.copy(n,!1)},{signal:t}),e.addEventListener("cut",n=>{if(this.#_(n.target))return;if(this.#f.size>0){this.#De(n,!0);return}let o=this.#L();o&&this.#lt(o).start.blockId&&this.copy(n,!0)},{signal:t}),e.addEventListener("focusin",n=>{let o=n.target instanceof Node?n.target:null,s=o?mt(o,".nb-page-link"):null;if(this.#f.size>0&&(s||this.#_(n.target))&&this.clearBlockSelection(),s){let l=mt(s,".nb-block");l?.dataset.blockId&&this.setFocusedBlock(l.dataset.blockId);return}if(this.#_(n.target))return;let a=mt(n.target,".nb-block")?.dataset.blockId;a&&this.setFocusedBlock(a),this.selectionChanged()},{signal:t}),e.addEventListener("click",n=>{let o=n.target instanceof Element?n.target:null;if(!o)return;let s=o.closest(".nb-add");if(s){let d=s.closest(".nb-block")?.dataset.blockId;d&&(n.preventDefault(),n.stopPropagation(),this.addBlockAfter(d));return}if(this.#Le(o,n))return;let r=o.closest("[data-link]");if(r&&(n.metaKey||n.ctrlKey)){n.preventDefault();let d=J(r.dataset.link);d&&window.open(d,"_blank","noopener,noreferrer")}if(o.closest(".nb-text")){this.clearBlockSelection();return}let a=o.closest(".nb-row");if(!a||o.closest("button, input, select, textarea, .nb-custom :focus, .nb-text, .nb-caption, .nb-db, .nb-table"))return;let l=a.closest(".nb-block")?.dataset.blockId;if(!l)return;let c=this.#V(l)?.block;if(c&&ue(c.type)||c?.type==="divider"||c?.type==="image"&&c.props.src){if(n.shiftKey){let d=this.#T??this.#w??l;this.#Ke(d,l)}else n.metaKey||n.ctrlKey?this.#kt(l):this.#q([l],l,l);return}this.clearBlockSelection(),this.focusBlock(l,0)},{signal:t}),e.addEventListener("pointerdown",n=>{if(n.button===2)return;let o=n.target instanceof Element?n.target:null,s=o?.closest(".nb-drag");if(s){let a=s.closest(".nb-block")?.dataset.blockId;if(a){if(n.shiftKey){n.preventDefault();let l=this.#T??this.#w??a;this.#Ke(l,a);return}if(n.metaKey||n.ctrlKey){n.preventDefault(),this.#kt(a);return}this.#i||(n.preventDefault(),this.beginDrag(a,n,s))}return}if(o?.closest(".nb-text")&&this.clearBlockSelection(),this.#_(n.target)||mt(n.target,".nb-block"))return;let r=this.#$(n.clientY);r&&(n.preventDefault(),this.#y(r,0))},{signal:t}),e.addEventListener("contextmenu",n=>{if(this.#i||n.shiftKey)return;let o=n.target instanceof Element?n.target:null;if(!o||o.closest(".nb-table, .nb-db, .nb-caption, .nb-image-placeholder, input, textarea, select"))return;let s=o.closest(".nb-block")?.dataset.blockId;if(!s)return;n.preventDefault(),this.#S.hide(),this.#A.hide();let r=yt(n.clientX,n.clientY);if(this.#f.size>1&&this.#f.has(s)){this.#Se(r);return}this.#q([s],s,s,!1),this.openBlockMenu(s,r)},{signal:t}),e.addEventListener("dragstart",n=>{this.#_(n.target)||n.preventDefault()},{signal:t}),e.addEventListener("dragover",n=>{Array.from(n.dataTransfer?.types??[]).includes("Files")&&(n.preventDefault(),!this.#i&&this.#o.uploadImage&&n.dataTransfer&&(n.dataTransfer.dropEffect="copy"))},{signal:t}),e.addEventListener("drop",n=>{let o=Array.from(n.dataTransfer?.files??[]).find(s=>s.type.startsWith("image/"));if(o){if(n.preventDefault(),this.#i||!this.#o.uploadImage)return;let s=this.#Ne(n.target)??this.#$(n.clientY)??this.#le(null);s&&this.#Me(s,o);return}n.preventDefault()},{signal:t})}#Qe(){let e=this.#s;e.addEventListener("input",()=>{if(this.#i)return;let t=(e.textContent??"").replace(/\r?\n/gu," ");this.store.update(n=>n.title===t?n:{...n,title:t},{mergeKey:"title",source:"title"})}),e.addEventListener("keydown",t=>{if(this.#re(t))return;let n=t.metaKey||t.ctrlKey;if(n&&t.key.toLowerCase()==="z"){t.preventDefault(),t.shiftKey?this.redo():this.undo();return}if(n&&t.key.toLowerCase()==="y"){t.preventDefault(),this.redo();return}if(t.key==="Enter")t.preventDefault(),this.focus();else if(t.key==="ArrowDown"){let o=an(this.root);if(o?.anchorNode&&e.contains(o.anchorNode)){let s=e.textContent??"";Ze(e,o.anchorNode,o.anchorOffset)>=s.length&&(t.preventDefault(),this.focus())}}}),e.addEventListener("paste",t=>{t.preventDefault();let n=t.clipboardData?.getData("text/plain")??"";document.execCommand("insertText",!1,n.replace(/\r?\n/gu," "))}),e.addEventListener("focus",()=>{this.clearBlockSelection(),this.#w=null,this.#S.hide(),this.#ae()})}#Le(e,t){let n=e.closest(".nb-m-page");if(n){let r=n.dataset.pageId;return r&&(t.preventDefault(),t.stopPropagation(),this.openPage(r)),!0}let o=e.closest("[data-link]");if(!o)return!1;let s=J(o.dataset.link);if(s?.startsWith("#block-")){t.preventDefault(),t.stopPropagation();let r=decodeURIComponent(s.slice(7));return(this.#b.has(r)||R(this.store.doc.blocks,r))&&this.#y(r,0),!0}if(s?.startsWith("#page-")){t.preventDefault(),t.stopPropagation();let r=s.slice(6),a=r;try{a=decodeURIComponent(r)}catch{}return a&&this.openPage(a),!0}return!1}#Ze(){let e=this.#fe.signal,t={capture:!0,signal:e};this.#l.addEventListener("click",n=>{let o=n.target instanceof Element?n.target:null;o&&this.#Le(o,n)},{signal:e}),document.addEventListener("selectionchange",this.#se,{signal:e}),this.root.addEventListener("pointerup",this.#se,t),this.root.addEventListener("keyup",this.#se,t),window.addEventListener("scroll",this.#Je,t),window.addEventListener("resize",this.#Je,{signal:e}),window.addEventListener("keydown",this.#Ae,t),this.#u.addEventListener("mousedown",n=>{n.preventDefault();let o=this.store.doc.blocks,s=o[o.length-1];if(!s){let a=P("paragraph");this.#h({...this.store.doc,blocks:[a]},A({blockId:a.id,offset:0})),this.#y(a.id,0);return}if(!le(s)){let{doc:a,block:l}=qn(this.store.doc,s.id),c={blockId:l.id,offset:0};this.#h(a,A(c)),this.#y(l.id,0);return}let r=Se(o).reverse().find(le);r&&this.#y(r.id,B(r.text))})}#ce(e){if(this.#x)return;if(e.source==="replace"&&(this.#r.databases.clear(),this.#W+=1,this.clearBlockSelection()),this.#xe(e.doc.blocks,void 0,e.source!=="replace"),this.#r.databases.size){let n=this.#X();for(let o of this.#r.databases.keys())n.has(o)||this.#r.databases.delete(o)}this.refreshDatabases();let t=this.#o.onRelationSync;if(t&&e.source!=="replace"&&e.source!=="remote"){let n=Lt(e.previous.blocks),o=this.#X();for(let s of new Set([...n.keys(),...o.keys()]))if(n.get(s)!==o.get(s))for(let r of qi(s,n.get(s),o.get(s)))(r.target.pageId||!n.has(r.target.databaseId)&&!o.has(r.target.databaseId))&&t(r)}if(e.source!=="replace"&&this.#f.size>0){for(let n of this.#f)!this.#V(n)&&!(this.#p?.has(n)??R(e.doc.blocks,n))&&this.#f.delete(n);if(this.#T&&!this.#V(this.#T)&&!R(e.doc.blocks,this.#T)&&(this.#T=this.#f.values().next().value??null),this.#ee&&!this.#V(this.#ee)&&!R(e.doc.blocks,this.#ee)){let n=Array.from(this.#f);this.#ee=n[n.length-1]??null}this.#Ue()}this.#Ce(),this.#ae(),this.#o.onChange?.(e.doc,{source:e.source})}#Ce(){let e=this.store.doc.title;(this.#s.textContent??"")!==e&&(this.#s.textContent=e),this.#s.contentEditable=this.#i?"false":"true"}#xe(e,t,n=!0){let o=e===this.#P;if(o&&!t)return;this.#P=e;let s=this.#o.virtualize,r=typeof s=="object"?s:void 0,a;if(!this.#d&&s!==!1&&e.length>=(r?.threshold??300)){this.#p??=new Wn(this.#a,Math.max(0,r?.overscanPx??800),()=>{this.#d||this.#xe(this.doc.blocks,[])});let h=this.#L()??this.#B,b=this.root.activeElement?.closest(".nb-block");if(a=this.#p.layout(e,[this.#K,this.#O?.blockId,b?.dataset.blockId,this.#w,h?.anchor.blockId,h?.focus.blockId,...t??[],...Array.from(this.#l.querySelectorAll("[data-record-owner]"),f=>f.dataset.recordOwner)]),o&&a.length===this.#k.length&&a.every((f,m)=>f===this.#k[m]))return;this.#k=a}else!this.#d&&this.#p&&(this.#p.destroy(),this.#p=void 0,this.#k=[]);let l=o&&this.#p?.anchor(this.#c.values());for(let h of this.#I)h.remove();if(this.#I.length=0,this.#c.size){let h=new Set(a?a.filter(b=>b>=0).map(b=>e[b].id):e.map(b=>b.id));for(let[b,f]of this.#c)h.has(b)||(this.#p?.unobserve(f.element),f.destroy(n&&!!a&&!!this.#p?.has(b)),this.#c.delete(b))}let c=this.#a.firstChild,d=0,p=-1,u=(h,b)=>{if(h.type==="numbered"&&p!==b-1){d=0;for(let g=b-1;g>=0&&e[g].type==="numbered";g--)d++}p=b,d=h.type==="numbered"?d+1:0;let f={depth:0,index:b,number:d},m=this.#c.get(h.id);m||(m=new $o(this,h,f,this.#r),this.#c.set(h.id,m)),m.element===c?c=c.nextSibling:this.#a.insertBefore(m.element,c),m.update(h,f),a&&this.#p.observe(m.element)};if(!a){e.forEach(u);return}for(let h of a)if(h>=0)u(e[h],h);else{let b=document.createElement("div");b.contentEditable="false",b.setAttribute("aria-hidden","true"),b.style.height=-h+"px",this.#a.insertBefore(b,c),this.#I.push(b)}l&&l(),this.#f.size&&this.#Ue()}scrollToBlock(e){this.#p&&this.#xe(this.doc.blocks,[e]);let t=this.#V(e),n=t?.element.parentElement?.closest('.nb-block[data-collapsed="true"]');for(;n;)this.#r.revealed.add(this.#b.get(n.dataset.blockId).block.props),delete n.dataset.collapsed,n=n.parentElement?.closest('.nb-block[data-collapsed="true"]');return t?.element.scrollIntoView({block:"nearest"}),!!t}#ae(){let e=this.#i||this.#te||this.#f.size>0?null:this.#L(),t=e&&this.#z(e)?e.focus.blockId:null,n=t?this.#V(t):null,o=n&&B(n.block.text)===0?this.#Ot(n.block):"",s=o?t:null;this.#H&&this.#H!==s&&this.#V(this.#H)?.setPlaceholder(""),s&&n&&n.setPlaceholder(o),this.#H=s}#Ot(e){return e.type==="paragraph"?this.placeholder:e.type==="heading"?this.t(`Heading ${e.props.level??1}`):""}#V(e){return this.#b.get(e)??null}#y(e,t){this.#p&&this.scrollToBlock(e);let n=this.#V(e),o=n?.block??R(this.store.doc.blocks,e);if(!n||!o)return;if(this.clearBlockSelection(),this.#g.close(),this.#R=null,o.type==="database"){n.focusDatabase();return}if(o.type==="table"){this.#w=e,n.focusTable();return}if(o.type==="image"){n.focusImageInput();return}if(ue(o.type)){this.#q([e],e,e);return}if(o.type==="divider"){let r=this.#je(e,1);r&&this.#y(r.id,0);return}if(o.type==="page"){this.#w=e,n.focusPageLink();return}let s={blockId:e,offset:t};this.#de(A(s),!1),this.#w=e}#L(){let e=an(this.root);if(!e)return null;let t=this.#at(e.anchorNode,e.anchorOffset),n=this.#at(e.focusNode,e.focusOffset);return!t||!n?null:{anchor:t,focus:n}}#at(e,t){if(!e||!as(e,this.root)||as(e,this.#s))return null;let n=mt(e,".nb-block");if(!n)return null;let o=n.dataset.blockId;if(!o)return null;let s=this.#V(o),r=s?.textElement;if(!s||!r)return null;let a=r.contains(e)?Ze(r,e,t):0;return{blockId:o,offset:Math.min(a,B(s.block.text))}}#de(e,t=!1){if(!e)return;this.#p&&this.#xe(this.doc.blocks,[e.anchor.blockId,e.focus.blockId]);let n=this.#V(e.anchor.blockId),o=this.#V(e.focus.blockId);if(!n?.textElement||!o?.textElement)return;this.#f.size>0&&this.clearBlockSelection();let s=et(n.textElement,e.anchor.offset),r=et(o.textElement,e.focus.offset);this.#a.focus({preventScroll:!0});let a=be(this.root);if(a){try{a.setBaseAndExtent(s.node,s.offset,r.node,r.offset)}catch{let l=document.createRange();l.setStart(s.node,s.offset),l.collapse(!0),a.removeAllRanges(),a.addRange(l)}if(!t){let l=o.element.getBoundingClientRect();(this.#p||l.top<8||l.bottom>window.innerHeight-8)&&o.element.scrollIntoView({block:"nearest",inline:"nearest"})}this.#B=e,this.store.setSelection(e),this.#ae()}}#z(e){return e.anchor.blockId===e.focus.blockId&&e.anchor.offset===e.focus.offset}#lt(e){let{start:t,end:n}=ws(this.store.doc.blocks,e);return{start:t,end:n}}#Re(e,t=this.store.doc.blocks){return ks(t,e)}#Fe(e,t){return t.focus.blockId===e?t.focus.offset:t.anchor.blockId===e?t.anchor.offset:0}#h(e,t,n={}){if(e===this.store.doc){t&&this.#de(t);return}let o=this.#X();if(o.size){let s=this.#X(e.blocks);for(let[r,a]of o)s.has(r)||(e=Gi(e,r,a))}this.store.update(()=>e,{...t?{selection:t}:{},...n.history===!1?{history:!1}:{},...n.mergeKey?{mergeKey:n.mergeKey}:{}}),t&&n.restore!==!1&&this.#de(t)}#oe(e){let t=this.#L();if(t&&this.#z(t)&&t.anchor.blockId===e)return t.anchor;let n=this.#V(e);return n?{blockId:e,offset:n.caretOffset()}:{blockId:e,offset:0}}#Oe(e,t){if(this.#i||!t)return;let n=this.store.doc,o=this.#oe(e),s=this.#L();if(s&&!this.#z(s)){let p=this.#$e(n,s);if(n=p.doc,!p.caret)return;o=p.caret}let r=R(n.blocks,o.blockId);if(!r)return;let a=H(r.text);if(t===" "){let p=ts(`${a} `);if(p&&o.offset===a.length){n=gt(n,o.blockId,p.type,p.props),n=Y(n,o.blockId,[]),this.#R=null,this.#g.close();let h={blockId:o.blockId,offset:0};if(p.type==="divider"){let b=P("paragraph");n=Le(n,o.blockId,b,"after"),h={blockId:b.id,offset:0}}this.#h(n,A(h)),p.type==="divider"&&this.#y(h.blockId,0);return}let u=ns(a);if(u&&u.end===o.offset){let h=Y(n,o.blockId,[...j(r.text,0,u.start),{text:u.text,marks:u.marks},...j(r.text,u.end,B(r.text))]),b=u.start+u.text.length,f=Fe(R(h.blocks,o.blockId)?.text??[],b," ");n=Y(h,o.blockId,f),this.#N=void 0;let m={blockId:o.blockId,offset:b+1};this.#h(n,A(m),{mergeKey:`text:${o.blockId}`});return}}let l=this.#N,c=Fe(r.text,o.offset,t,l===void 0?void 0:l);n=Y(n,o.blockId,c);let d={blockId:o.blockId,offset:o.offset+t.length};this.#N=void 0,this.#h(n,A(d),{mergeKey:`text:${o.blockId}`}),t==="/"&&this.#mt(a,o.offset)?this.#Gt(o.blockId,o.offset):t==="@"&&r.type!=="code"&&this.#o.mentionProvider&&this.#mt(a,o.offset)?this.#St(o.blockId,o.offset):t==="["&&r.type!=="code"&&this.#o.pageProvider&&o.offset>0&&a[o.offset-1]==="["&&!this.#E?this.#Ie(o.blockId,o.offset-1,"inline"):this.#R?this.#st():this.#D?this.#ve():this.#E&&this.#Ye()}#mt(e,t){if(t===0)return!0;let n=e[t-1];return n===" "||n===`
`||n==="	"}#$e(e,t){let n=this.#Re(t,e.blocks);if(!n)return{doc:e,caret:null};let{flat:o,start:s,end:r,startIndex:a,endIndex:l}=n;if(a===l){let h=o[a];if(!h)return{doc:e,caret:null};let b=We(h.text,s.offset,r.offset);return{doc:Y(e,s.blockId,b),caret:{blockId:s.blockId,offset:Math.min(s.offset,B(b))}}}let c=o[a],d=o[l];if(!c||!d)return{doc:e,caret:null};let p=o.slice(a+1,l).map(h=>h.id),u=Y(e,s.blockId,O([...j(c.text,0,s.offset),...j(d.text,r.offset,B(d.text))]));u={...u,blocks:Ma(u.blocks,s.blockId,[...c.children,...d.children])};for(let h of[...p,r.blockId])u=Ia(u,h);return{doc:u,caret:{blockId:s.blockId,offset:Math.min(s.offset,B(R(u.blocks,s.blockId)?.text??[]))}}}#Be(){this.#ye(),this.#We();let e=this.#L();if(!e||this.#z(e))return;let{doc:t,caret:n}=this.#$e(this.store.doc,e);this.#h(t,n?A(n):null)}#$t(e){let t=this.#L();t&&!this.#z(t)&&this.#Be();let n=this.#oe(e),o=R(this.store.doc.blocks,e);if(!o)return;if(o.type==="page"){this.#et(e);return}if(o.type==="table"){this.#et(e);return}let s=B(o.text),r=H(o.text);if(o.type!=="code"&&r==="---"){this.#Ve(e,"divider");return}if(o.type!=="code"&&r==="```"){this.#Ve(e,"code");return}if(o.type==="code"){this.#Oe(e,`
`);return}if(r.length===0&&(o.type==="bulleted"||o.type==="numbered"||o.type==="todo")){let c=Q(this.store.doc.blocks,e);c&&c.depth>0?this.#ze(e):this.#Ve(e,"paragraph");return}if(n.offset>=s&&(o.type==="heading"||o.type==="quote"||o.type==="callout")){this.#et(e);return}let a=$i(this.store.doc,e,n.offset),l={blockId:a.newBlock.id,offset:0};this.#h(a.doc,A(l)),this.#y(l.blockId,l.offset)}#et(e){let{doc:t,block:n}=qn(this.store.doc,e),o={blockId:n.id,offset:0};this.#h(t,A(o)),this.#y(n.id,0)}#xt(e){this.#ye(),this.#We();let t=this.#L();if(t&&!this.#z(t)){this.#Be();return}let n=this.#oe(e),o=R(this.store.doc.blocks,e);if(!o)return;if(n.offset>0){let c=Jn(o.text,n.offset-1),d=c?.start??n.offset-1,p=c?.end??n.offset,u=We(o.text,d,p),h={blockId:e,offset:d};this.#h(Y(this.store.doc,e,u),A(h),{mergeKey:`delete:${e}`});return}if(o.type!=="paragraph"&&le(o)){let c=gt(this.store.doc,e,"paragraph"),d={blockId:e,offset:0};this.#h(c,A(d));return}let s=Q(this.store.doc.blocks,e);if(s&&s.depth>0){this.#ze(e);return}let r=s?s.siblings[s.index-1]:void 0;if(r&&!le(r))return;let a=Vi(this.store.doc,e);if(!a)return;let l={blockId:a.caretBlockId,offset:a.caretOffset};this.#h(a.doc,A(l)),this.#y(l.blockId,l.offset)}#yt(e){this.#ye(),this.#We();let t=this.#L();if(t&&!this.#z(t)){this.#Be();return}let n=this.#oe(e),o=R(this.store.doc.blocks,e);if(!o)return;let s=B(o.text);if(n.offset<s){let d=Jn(o.text,n.offset),p=d?.start??n.offset,u=d?.end??n.offset+1,h=We(o.text,p,u),b={blockId:e,offset:p};this.#h(Y(this.store.doc,e,h),A(b),{mergeKey:`delete:${e}`});return}let r=Q(this.store.doc.blocks,e),a=r?r.siblings[r.index+1]:void 0;if(a&&!le(a))return;let l=zi(this.store.doc,e);if(!l)return;let c={blockId:e,offset:n.offset};this.#h(l,A(c))}#Ve(e,t,n={}){if(!R(this.store.doc.blocks,e))return;let s=gt(this.store.doc,e,t,n),r={blockId:e,offset:0};if(t==="divider"){let a=P("paragraph");s=Le(s,e,a,"after"),r={blockId:a.id,offset:0}}this.#h(s,A(r)),t==="image"?this.#V(e)?.focusImageInput():this.#y(r.blockId,r.offset)}#ct(e,t,n){let o=Q(this.store.doc.blocks,e);if(!o)return;let s={blockId:e,offset:n??this.#oe(e).offset},r=o.siblings[o.index+(t==="before"?-1:1)];if(!r){this.#y(e,s.offset);return}this.#h(Qt(this.store.doc,e,r.id,t),A(s)),this.#y(e,s.offset)}#vt(e,t){let n=R(this.store.doc.blocks,e);n&&this.#wt([n]).catch(()=>{}).finally(()=>{this.#y(e,t)})}#tt(e){return this.#At(Fn({...this.doc,blocks:e},{title:!1,resolveDatabase:this.#j}))}async#wt(e){let t=vs(e,this.#j,e.map(Re));if(!await this.#pe(t,!0)&&!this.#Pe(t.text,t)&&!await this.#pe(t,!1))try{await navigator.clipboard?.writeText(t.text)}catch{}}async#pe(e,t){let n=navigator.clipboard;if(!n?.write||typeof ClipboardItem>"u")return!1;let o={"text/plain":new Blob([e.text],{type:"text/plain"}),"text/html":new Blob([e.html],{type:"text/html"})};t&&(o["application/x-nobita+json"]=new Blob([e.json],{type:"application/x-nobita+json"}));try{return await n.write([new ClipboardItem(o)]),!0}catch{return!1}}#Pe(e,t){if(typeof document.execCommand!="function"||!document.body)return!1;let n=document.createElement("textarea");n.value=e,n.setAttribute("readonly",""),n.style.position="fixed",n.style.left="-9999px",n.style.top="0",n.style.opacity="0",n.style.pointerEvents="none";let o=s=>{!t||!s.clipboardData||(s.preventDefault(),Ta(s.clipboardData,t))};t&&document.addEventListener("copy",o,!0),document.body.append(n);try{return n.focus(),n.select(),document.execCommand("copy")}catch{return!1}finally{n.remove(),document.removeEventListener("copy",o,!0)}}#Vt(e){let t=Bn(this.store.doc,e);if(t===this.store.doc)return;let n=this.#oe(e);this.#h(t,A(n)),this.#y(e,n.offset)}#ze(e){let t=Zt(this.store.doc,e);if(t===this.store.doc)return;let n=this.#oe(e);this.#h(t,A(n)),this.#y(e,n.offset)}#zt(e){let t=this.store.doc,n=0;for(;(Q(t.blocks,e)?.depth??0)>0&&n<100;)t=Zt(t,e),n+=1;if(t===this.store.doc)return;let o=this.#oe(e);this.#h(t,A(o)),this.#y(e,o.offset)}#Ut(e){let t=this.#V(e),n=R(this.store.doc.blocks,e);if(!t||!n)return;let o=this.#L(),s=B(n.text),r=o!==null&&o.anchor.blockId===e&&o.focus.blockId===e&&(o.anchor.offset===0&&o.focus.offset===s||o.anchor.offset===s&&o.focus.offset===0);if(s>0&&!r){this.#de({anchor:{blockId:e,offset:0},focus:{blockId:e,offset:s}});return}let a=this.store.doc.blocks.map(l=>l.id);a.length>0&&this.#q(a,a[0],a[a.length-1])}#Ue(){let e=new Set;if(this.#f.size)for(let[t,n]of this.#b)this.#f.has(t)&&e.add(n.element);for(let t of this.#M)e.has(t)||(t.classList.remove("nb-block-selected"),t.removeAttribute("aria-selected"));for(let t of e)this.#M.has(t)||(t.classList.add("nb-block-selected"),t.setAttribute("aria-selected","true"));this.#M=e}#q(e,t,n,o=!0){if(this.#f=new Set(e),this.#T=t,this.#ee=n,this.#f.size>0&&(be(this.root)?.removeAllRanges(),this.#S.hide(),this.#A.hide(),this.#g.close(),this.#D=null,o&&this.#a.focus({preventScroll:!0}),n)){this.#p&&!this.#V(n)&&this.scrollToBlock(n);let s=this.#V(n)?.element;if(s){let r=s.getBoundingClientRect();(r.top<8||r.bottom>window.innerHeight-8)&&s.scrollIntoView({block:"nearest"})}}this.#Ue(),this.#ae()}#dt(e=this.store.doc.blocks){let t=[],n=o=>{for(let s of o)t.push(s),s.children.length&&(!s.props.collapsed||this.#r.revealed.has(s.props))&&n(s.children)};return n(e),t}#Ke(e,t,n=!0){let o=this.#dt(),s=o.findIndex(d=>d.id===e),r=o.findIndex(d=>d.id===t);if(s<0||r<0){R(this.store.doc.blocks,t)&&this.#q([t],t,t,n);return}let a=Math.min(s,r),l=Math.max(s,r),c=o.slice(a,l+1).map(d=>d.id);this.#q(c,e,t,n)}#kt(e,t=!0){let n=new Set(this.#f),o=this.#T,s=this.#ee;if(n.has(e)){if(n.delete(e),n.size===0){this.clearBlockSelection();return}if((o===e||!o||!n.has(o))&&(o=n.values().next().value??null),s===e||!s||!n.has(s)){let r=Array.from(n);s=r[r.length-1]??null}}else n.add(e),o??=e,s=e;this.#q(n,o,s,t)}#Kt(e){let t=e.metaKey||e.ctrlKey,n=e.key.toLowerCase();if(e.key==="Escape"){e.preventDefault();let o=this.#ee;this.clearBlockSelection();let s=o?R(this.store.doc.blocks,o):null;s&&le(s)&&this.#y(s.id,B(s.text));return}if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();let o=this.#dt();if(o.length===0)return;let s=this.#ee??this.#T,r=s?o.findIndex(d=>d.id===s):-1,a=e.key==="ArrowDown"?1:-1,l=r<0?a>0?0:o.length-1:Math.max(0,Math.min(o.length-1,r+a)),c=o[l]?.id;if(!c)return;e.shiftKey?this.#Ke(this.#T??c,c):this.#q([c],c,c);return}if(t&&n==="a"){e.preventDefault();let o=this.store.doc.blocks.map(s=>s.id);o.length>0&&this.#q(o,o[0],o[o.length-1]);return}if(!(!this.#i&&ze(e,o=>o?this.redo():this.undo()))){if(e.key==="Enter"&&!t&&!e.altKey&&!e.shiftKey){if(this.#i)return;e.preventDefault();let o=Qe(this.store.doc.blocks,this.#f),s=o[o.length-1];if(!s)return;let{doc:r,block:a}=qn(this.store.doc,s.id);this.clearBlockSelection();let l={blockId:a.id,offset:0};this.#h(r,A(l)),this.#y(a.id,0);return}if((e.key==="Backspace"||e.key==="Delete")&&!t){if(this.#i)return;e.preventDefault(),this.#pt();return}t&&n==="d"&&(e.preventDefault(),this.#ut())}}#ut(){if(this.#i||this.#f.size===0)return;let{doc:e,duplicatedIds:t}=Ki(this.store.doc,this.#f);if(t.length===0)return;let n=t[0],o=t[t.length-1];this.#h(e,{anchor:{blockId:n,offset:0},focus:{blockId:o,offset:0}},{restore:!1}),this.#q(t,n,o)}#pt(){if(this.#i||this.#f.size===0)return;let{doc:e,focusBlockId:t}=Pn(this.store.doc,this.#f);this.clearBlockSelection();let n=t?R(e.blocks,t):null;if(n&&le(n)){let s={blockId:n.id,offset:B(n.text)};this.#h(e,A(s)),this.#y(s.blockId,s.offset);return}let o=n?{blockId:n.id,offset:0}:null;this.#h(e,o?A(o):null,{restore:!1}),n&&this.#q([n.id],n.id,n.id)}#ie(e,t){Ta(e.clipboardData,vs(t,this.#j))}#De(e,t){e.preventDefault();let n=Qe(this.store.doc.blocks,this.#f);n.length!==0&&(this.#ie(e,n),t&&!this.#i&&this.#pt())}#Ct(e){if(e.preventDefault(),this.#i)return;let t=Qe(this.store.doc.blocks,this.#f);if(t.length===0)return;let n=t[t.length-1],o=Array.from(e.clipboardData?.files??[]).find(u=>u.type.startsWith("image/"));if(o){this.#o.uploadImage&&this.#Me(n.id,o,new Set(t.map(u=>u.id)));return}let s=jo(e,!!this.#o.sanitizeMediaUrl);if(!s)return;let r=this.#nt(s.blocks);if(r.length===0)return;let a=r.map(Re),l=Je(this.store.doc,n.id,a),{doc:c}=Pn(l,new Set(t.map(u=>u.id)));this.clearBlockSelection();let d=a[a.length-1];if(le(d)){let u={blockId:d.id,offset:B(d.text)};this.#h(c,A(u)),this.#y(u.blockId,u.offset);return}let p=a.map(u=>u.id);this.#h(c,{anchor:{blockId:p[0],offset:0},focus:{blockId:p[p.length-1],offset:0}},{restore:!1}),this.#q(p,p[0],p[p.length-1])}#je(e,t){let n=Se(this.store.doc.blocks).filter(le),o=n.findIndex(s=>s.id===e);return o<0?null:n[o+t]??null}#nt(e){return this.#o.sanitizeMediaUrl?is(e,this.#me):e}#Dt(e){if(e=this.#nt(e),e.length===0||this.#i)return;let t=this.#L(),n=this.store.doc,o=null;if(t&&!this.#z(t)){let h=this.#$e(n,t);n=h.doc,o=h.caret}let s=this.#w,r=n.blocks[n.blocks.length-1],a=o??(s?this.#oe(s):r?{blockId:r.id,offset:B(r.text)}:null);if(!a)return;let l=R(n.blocks,a.blockId);if(!l)return;let c=B(l.text),d=e.map(h=>Re(h)),p=d[0];if(!p)return;let u;if(!le(l)){n=Je(n,l.id,d);let h=d[d.length-1]??l;u={blockId:h.id,offset:B(h.text)},this.#h(n,A(u)),this.#y(u.blockId,u.offset);return}if(a.offset===0&&c===0){n=ce(n,l.id,()=>({...p,id:l.id,children:[...p.children,...l.children]})),n=Je(n,l.id,d.slice(1));let h=d[d.length-1];u={blockId:l.id,offset:B(p.text)},d.length>1&&h&&(u={blockId:h.id,offset:B(h.text)})}else{let h=j(l.text,0,a.offset),b=j(l.text,a.offset,c);n=Y(n,l.id,h);let f=[...d];b.length>0&&f.push(P(l.type==="code"?"paragraph":l.type,{text:b,props:l.props})),n=Je(n,l.id,f);let m=d[d.length-1];u={blockId:m?.id??l.id,offset:B(m?.text??[])}}this.#h(n,A(u)),this.#y(u.blockId,u.offset)}#_e(){if(this.#i||this.#g.isOpen){this.#S.hide();return}let e=this.#L();if(!e||this.#z(e)){this.#Y=null,this.#S.hide();return}let t=this.#Nt(e);if(this.#Y!==null){if(this.#Y===t){this.#S.hide();return}this.#Y=null}let n=rs(this.root);if(!n){this.#S.hide();return}let o=this.#Re(e),s=o?o.flat[o.startIndex]:null;if(!o||!s){this.#S.hide();return}let{start:r,end:a,flat:l,startIndex:c,endIndex:d}=o,p;if(c===d)p=ct(s.text,r.offset,a.offset);else{p={...ct(s.text,r.offset,B(s.text))};let u,h,b=!0;for(let f=c;f<=d;f+=1){let m=l[f];if(!m)continue;let g=f===c?r.offset:0,y=f===d?a.offset:B(m.text),k=ct(m.text,g,y);b?(u=k.highlight,h=k.color,b=!1):(u!==k.highlight&&(u=void 0),h!==k.color&&(h=void 0))}u?p.highlight=u:delete p.highlight,h?p.color=h:delete p.color}this.#S.show(n,p,s.props.align??"left",s.type,s.props.level)}#Tt(e,t=!1){if(!e)return t&&this.#w?[this.#w]:[];if(this.#z(e))return[e.focus.blockId];let n=this.#Re(e);return n?n.flat.slice(n.startIndex,n.endIndex+1).map(o=>o.id):[]}#jt(e,t){if(this.#i)return;let n=this.#L()??this.#B;if(!n)return;let o=this.#Tt(n);if(o.length===0)return;let s=this.store.doc;for(let r of o)s=gt(s,r,e,t?{level:t}:{});this.#h(s,n),this.#_e()}#Et(e){if(this.#i)return;let t=this.#L()??this.#B,n=this.#Tt(t,!0);if(n.length===0)return;let o=t??(this.#w?A({blockId:this.#w,offset:0}):null),s=this.store.doc;for(let r of n)s=go(s,r,e);this.#h(s,o),this.#_e()}#_t(e,t,n){let o=go(this.store.doc,e,t),s={blockId:e,offset:n};this.#h(o,A(s)),this.#y(e,n)}#It(e){this.#i||this.#ht(e)&&this.#_e()}#Mt(e){this.#It((t,n,o)=>li(t,n,o,e))}#qe(e){this.#It((t,n,o)=>ci(t,n,o,e))}#ht(e){let t=this.#L()??this.#B;if(!t||this.#z(t))return!1;let n=this.#Re(t);if(!n)return!1;let{start:o,end:s,flat:r,startIndex:a,endIndex:l}=n,c=this.store.doc;if(a===l){let d=r[a];if(!d)return!1;c=Y(c,o.blockId,e(d.text,o.offset,s.offset))}else for(let d=a;d<=l;d+=1){let p=r[d];if(!p)continue;let u=R(c.blocks,p.id);if(!u)continue;let h=d===a?o.offset:0,b=d===l?s.offset:B(u.text);c=Y(c,p.id,e(u.text,h,b))}return this.#h(c,t),!0}#Te(e){if(this.#i)return;let t=this.#L()??this.#B;if(!t)return;if(this.#z(t)){let o=R(this.store.doc.blocks,t.anchor.blockId);if(!o)return;let r={...this.#N??Bt(o.text,t.anchor.offset)??{}};delete r.mention,delete r.page,r[e]?delete r[e]:r[e]=!0,this.#N=r,this.#G=this.#Nt(t),this.#S.update(r,o.props.align??"left",o.type,o.props.level),this.#S.hide();return}this.#ht((o,s,r)=>Cn(o,s,r,e))&&this.#_e()}#bt(){if(this.#i)return;let e=this.#L();if(!e||this.#z(e))return;let t=rs(this.root);if(!t)return;this.#Z=e;let{start:n,end:o}=this.#lt(e),s=R(this.store.doc.blocks,n.blockId),r=s?ct(s.text,n.offset,Math.max(n.offset+1,o.offset)).link:void 0;this.#S.hide(),this.#A.show(t,r,a=>{let l=this.#Z;if(this.#Z=null,!l)return;this.#de(l);let c=a?hc(a):null,d=this.#Re(l);if(!d)return;let{start:p,end:u,flat:h,startIndex:b,endIndex:f}=d,m=this.store.doc,g=c?{link:c}:void 0;if(b===f){let y=h[b];y&&(m=Y(m,p.blockId,lt(y.text,p.offset,u.offset,{link:c})))}else for(let y=b;y<=f;y+=1){let k=h[y];if(!k)continue;let w=y===b?p.offset:0,C=y===f?u.offset:B(k.text);m=Y(m,k.id,lt(k.text,w,C,{link:g?c:null}))}this.#h(m,l,{restore:!0})})}async#St(e,t){let n=this.#o.mentionProvider;if(!n||this.#i)return;this.#R=null,this.#E=null;let o={blockId:e,start:t,end:t+1,query:""};this.#D=o;let s;try{s=await Promise.resolve(n.search(""))}catch{this.#D===o&&(this.#D=null);return}if(this.#D!==o)return;let r=this.#L(),a=this.root.activeElement;if(this.#i||!a||!this.#a.contains(a)||!r||!this.#z(r)||r.anchor.blockId!==e||r.anchor.offset<t){this.#D=null;return}this.#g.open({items:this.#Ee(s,o),anchor:Yo(this.#Xt(e)),filterable:!0,query:o.query,width:280,onClose:()=>{this.#D===o&&(this.#D=null)}}),o.query.length>0&&this.#ve(!0)}#ye(){!this.#D||this.#J||(this.#J=!0,queueMicrotask(()=>{this.#J=!1,this.#D&&this.#ve()}))}#ot(e){let t=this.#L();return t&&this.#z(t)&&t.anchor.blockId===e?t.anchor.offset:-1}#ft(e,t){if(t<=e.start)return null;let n=R(this.doc.blocks,e.blockId);if(!n)return null;let o=H(n.text).slice(e.start+1,t);return/\s/u.test(o)?null:o}#ve(e=!1){let t=this.#D;if(!t)return;let n=this.#ot(t.blockId),o=this.#ft(t,n);if(o===null){this.#D===t&&(this.#D=null),this.#g.close();return}let s=o!==t.query;if(t.end=n,t.query=o,!this.#g.isOpen)return;this.#g.setQuery(o);let r=this.#o.mentionProvider;if(!r||!e&&!s)return;let a=++this.#he;Promise.resolve(r.search(o)).then(l=>{this.#D!==t||a!==this.#he||this.#g.setItems(this.#Ee(l,t))}).catch(()=>{})}#Ee(e,t){return e.map(n=>({label:n.label,icon:"user",group:this.t("Mentions"),keywords:[n.id,...n.keywords??[]],action:()=>this.#Ge(t,n)}))}#Ge(e,t){let n=R(this.store.doc.blocks,e.blockId);if(!n)return;let o=Math.min(e.end,B(n.text)),s=We(n.text,e.start,o),r=`@${t.label}`,a=Fe(s,e.start,r,{mention:{id:t.id,label:t.label,...t.kind?{kind:t.kind}:{}}}),l=Y(this.store.doc,e.blockId,a);this.#D=null;let c={blockId:e.blockId,offset:e.start+r.length};this.#h(l,A(c)),this.#y(e.blockId,c.offset)}async#Ie(e,t,n){let o=this.#o.pageProvider;if(!o||this.#i)return;let s=n==="inline"?2:0,r={blockId:e,start:t,end:t+s,query:"",triggerLength:s,mode:n,items:[]};this.#R=null,this.#D=null,this.#E=r;let a=this.#W,l;try{l=await Promise.resolve(o.search(""))}catch{this.#E===r&&(this.#E=null);return}if(this.#x||this.#i||a!==this.#W||this.#E!==r)return;let c=this.#L(),d=this.root.activeElement;if(!d||!this.#a.contains(d)||!c||!this.#z(c)||c.anchor.blockId!==e||c.anchor.offset<r.start+r.triggerLength){this.#E=null;return}r.items=l,this.#g.open({items:this.#it(l,r),anchor:Yo(this.#Xt(e)),filterable:!0,query:r.query,width:300,onClose:()=>{this.#E===r&&(this.#E=null)}}),r.query.length>0&&this.#Ye(!0)}#We(){!this.#E||this.#be||(this.#be=!0,queueMicrotask(()=>{this.#be=!1,this.#E&&this.#Ye()}))}#Ye(e=!1){let t=this.#E;if(!t)return;let n=this.#ot(t.blockId),o=n>=0?R(this.doc.blocks,t.blockId):void 0,s=t.start+t.triggerLength,r=o?H(o.text):"",a=t.triggerLength===0||r.slice(t.start,t.start+2)==="[[",l=o&&n>=s?r.slice(s,n):"";if(!o||!a||n<s||l.includes(`
`)){this.#E===t&&(this.#E=null),this.#g.close();return}if(t.end=n,t.mode==="inline"&&l.endsWith("]]")){let b=l.slice(0,-2).trim(),f=b.toLowerCase(),m=f?t.items.find(w=>(w.title.trim()||this.t("Untitled page")).toLowerCase()===f):void 0;if(m){this.#g.close(!1),this.#Xe(t,m);return}let g=this.#o.pageProvider,y={...t,end:n},k=r.slice(y.start,y.end);this.#E===t&&(this.#E=null),this.#g.close(),b&&g&&this.#Lt(y,b,k);return}let c=t.mode==="inline"?l.replace(/\]+$/u,""):l,d=c!==t.query;if(t.query=c,!this.#g.isOpen)return;this.#g.setQuery(c);let p=this.#o.pageProvider;if(!p||!e&&!d){d&&this.#g.setItems(this.#it(t.items,t));return}let u=++this.#Q,h=this.#W;Promise.resolve(p.search(c)).then(b=>{this.#x||this.#i||h!==this.#W||this.#E!==t||u!==this.#Q||(t.items=b,this.#g.setItems(this.#it(b,t)))}).catch(()=>{})}#it(e,t){let n=e.map(a=>{let l=a.title.trim()||this.t("Untitled page"),c=a.icon?.trim();return{label:l,icon:c?{text:c}:"page",group:this.t("Pages"),keywords:[a.id,l],action:()=>this.#Xe(t,a)}}),o=this.#o.pageProvider,s=t.query.trim(),r=s.length>0&&e.some(a=>(a.title.trim()||this.t("Untitled page")).toLowerCase()===s.toLowerCase());return o?.create&&s.length>0&&!r&&n.push({label:this.t('Create "{name}"',s),description:this.t("New page"),icon:"plus",group:this.t("Create"),keywords:[s,"create","new"],action:()=>{this.#Rt(t,s)}}),n}#Xe(e,t,n=!1){let o=t.id.trim();if(!o)return;let s=t.title.trim()||"Untitled page",r=t.icon?.trim(),a=R(this.store.doc.blocks,e.blockId);if(!a)return;let l=Math.min(e.end,B(a.text)),c=We(a.text,e.start,l);(!n||this.#E===e)&&(this.#E=null);let d=n&&this.#f.size===0?this.#L():null,p=!n||d!==null&&(d.anchor.blockId===e.blockId||d.focus.blockId===e.blockId);if(e.mode==="block"){let g=Y(this.store.doc,e.blockId,c),y=R(g.blocks,e.blockId),k,w;if(y&&y.type==="paragraph"&&B(y.text)===0)k=gt(g,e.blockId,"page",{pageId:o,pageTitle:s,...r?{pageIcon:r}:{}}),w=e.blockId;else{let C=P("page",{props:{pageId:o,pageTitle:s,...r?{pageIcon:r}:{}}});k=Le(g,e.blockId,C,"after"),w=C.id}if(p){let C={blockId:w,offset:0};this.#h(k,A(C),{restore:!1}),this.#y(w,0)}else this.#h(k,d,{restore:!1});return}let u=Fe(c,e.start,s,{page:{id:o,title:s,...r?{icon:r}:{}}}),h=Y(this.store.doc,e.blockId,u);if(!n){let g={blockId:e.blockId,offset:e.start+s.length};this.#h(h,A(g)),this.#y(e.blockId,g.offset);return}let b=s.length-(l-e.start),f=g=>g.blockId!==e.blockId||g.offset<=e.start?g:g.offset>=l?{blockId:g.blockId,offset:Math.max(0,g.offset+b)}:{blockId:g.blockId,offset:e.start+s.length},m=d?{anchor:f(d.anchor),focus:f(d.focus)}:null;this.#h(h,m,{restore:p})}async#Lt(e,t,n){let o=this.#o.pageProvider;if(!o||this.#i)return;let s=this.#W,r;try{r=await Promise.resolve(o.search(t))}catch{return}if(this.#x||this.#i||s!==this.#W)return;let a=t.toLowerCase(),l=r.find(p=>(p.title.trim()||this.t("Untitled page")).toLowerCase()===a);if(!l?.id)return;let c=R(this.store.doc.blocks,e.blockId);if(!c)return;let d=H(c.text);e.end>d.length||d.slice(e.start,e.end)!==n||this.#Xe(e,l,!0)}async#Rt(e,t){let n=this.#o.pageProvider;if(!n?.create||this.#i)return;let o=R(this.store.doc.blocks,e.blockId);if(!o)return;let s=H(o.text),r={...e,end:Math.min(e.end,s.length)},a=this.#W;try{let l=await Promise.resolve(n.create(t));if(this.#x||this.#i||a!==this.#W||!l?.id)return;let c=R(this.store.doc.blocks,r.blockId);if(!c||H(c.text)!==s)return;this.#Xe(r,l,!0)}catch{}}async#qt(e,t){let n=this.#o.pageProvider;if(!n?.create||this.#i)return;let o=R(this.store.doc.blocks,e);if(!o)return;let s=H(o.text),r=o.type,a=this.#W;try{let l=await Promise.resolve(n.create("Untitled"));if(this.#x||this.#i||a!==this.#W||!l?.id)return;let c=R(this.store.doc.blocks,e);if(!c||c.type!==r||H(c.text)!==s)return;this.#Xe({blockId:e,start:t,end:t,query:"",triggerLength:0,mode:"block",items:[]},l,!0)}catch{}}#Gt(e,t){this.#D=null,this.#E=null;let n={blockId:e,start:t,end:t+1};this.#R=n;let o=l=>(...c)=>{this.#Bt(n),l(...c)},s=this.#Xt(e),r=this.#o.pageProvider,a=xa({t:this.t,convert:o((l,c)=>this.#Ve(e,l,c)),insertText:l=>this.#gt(n,e,l),alignBlock:o(l=>this.#_t(e,l,t)),moveBlock:o(l=>this.#ct(e,l,t)),copyBlock:o(()=>this.#vt(e,t)),...r&&{linkPage:o(()=>{this.#y(e,t),this.#Ie(e,t,"block")})},...r?.create&&{createPage:o(()=>{this.#y(e,t),this.#qt(e,t)})}});if(this.#F.size&&!t){let l=R(this.doc.blocks,e);if(l?.type==="paragraph"&&!l.children.length&&H(l.text)==="/")for(let c of this.#F.values())a.push({label:c.label,...c.keywords&&{keywords:c.keywords},icon:"file",action:()=>this.#Wt(n,c)})}this.#g.open({items:a,anchor:Yo(s),filterable:!0,query:"",width:330,onClose:()=>{this.#R=null}})}#Wt(e,t){let{blockId:n,end:o}=e,s=this.doc,r=()=>!this.#i&&!this.#te&&!this.#x&&this.doc===s&&this.#F.get(t.id)===t&&this.#ot(n)===o,a=R(s.blocks,n);if(!r()||a?.type!=="paragraph"||a.children.length||H(a.text)!=="/"+this.#g.query)return;let l=t.create();if(!r()||!ue(l.type))return;let c=Se([l]),d=new Set(c.map(h=>h.id));if(d.size!==c.length||Se(s.blocks).some(h=>d.has(h.id)))return;let p=Y(s,n,[]),u=A({blockId:n,offset:0});this.#ge&&(this.store.update(()=>p,{history:!1,selection:u}),this.doc!==p||this.#i||this.#x)||(this.store.update(()=>Le(p,n,l,"before"),{undoBase:{doc:p,selection:u},selection:u}),this.#y(n,0))}#st(){let e=this.#R;if(!e||this.#te)return;if(!this.#g.isOpen){this.#R=null;return}let t=this.#ot(e.blockId),n=this.#ft(e,t);if(n===null){this.#g.close();return}e.end=t,this.#g.setQuery(n)}#Bt(e){let t=R(this.store.doc.blocks,e.blockId);if(!t)return;let n=B(t.text),o=Math.min(e.end,n),s=We(t.text,e.start,o),r=Y(this.store.doc,e.blockId,s);this.#R=null,this.store.update(()=>r,{history:!1,selection:A({blockId:e.blockId,offset:e.start})})}#gt(e,t,n){let o=e.start;this.#Bt(e);let s=R(this.store.doc.blocks,t);if(!s)return;let r=Y(this.store.doc,t,Fe(s.text,o,n)),a={blockId:t,offset:o+n.length};this.#h(r,A(a)),this.#y(t,a.offset)}#Pt(e){let t=this.getBlockLink(e);t&&this.#At(t)}async#At(e){if(typeof navigator.clipboard?.writeText=="function")try{await navigator.clipboard.writeText(e);return}catch{}this.#Pe(e)}#Yt(e){let t=Se(this.store.doc.blocks);if(t.length<=1){let c=R(this.store.doc.blocks,e);if(!c)return;if(c.type!=="paragraph"){let d=P("paragraph",{id:e}),p=ce(this.store.doc,e,()=>d),u={blockId:e,offset:0};this.#h(p,A(u)),this.#y(e,0);return}this.#h(Y(this.store.doc,e,[]),A({blockId:e,offset:0}));return}let n=Q(this.store.doc.blocks,e),o=n&&n.index>0?n.siblings[n.index-1]:null,s=n?.siblings[n.index+1]??null,r=this.store.doc,a=R(r.blocks,e)?.children??[];a.length>0&&(r=Je(r,e,a)),r=Ia(r,e);let l={blockId:o?.id??s?.id??t[0]?.id??e,offset:0};this.#h(r,A(l)),this.#y(l.blockId,l.offset)}#Ht(){if(this.#x)return;let e=this.#L();this.#B=e,e?(this.store.setSelection(e),this.#w=e.focus.blockId):this.#w=null;let t=e?this.#Nt(e):"";t!==this.#G&&!this.#S.isVisible&&(this.#N=void 0),this.#G=t,this.#_e(),this.#st(),this.#ve(),this.#Ye(),this.#ae(),this.#o.onSelectionChange?.(e)}#Nt(e){return`${e.anchor.blockId}:${e.anchor.offset}:${e.focus.blockId}:${e.focus.offset}`}#Xt(e){let t=this.#V(e)?.textElement;return t?Gr(t):new DOMRect}#Jt=e=>{let t=this.#O;if(!t||e.pointerId!==t.pointerId)return;if(!t.moved){if(Math.hypot(e.clientX-t.startX,e.clientY-t.startY)<5)return;t.moved=!0,this.#V(t.blockId)?.element.classList.add("nb-dragging"),this.#g.close()}let n=this.root.elementFromPoint?.(e.clientX,e.clientY),o=n?mt(n,".nb-block"):null;if(this.#en(t),!o){t.targetId=null,t.position=null;return}let s=o.dataset.blockId??"";if(!s)return;if(s===t.blockId||this.#tn(t.blockId,s)||this.#f.has(t.blockId)&&Qe(this.store.doc.blocks,this.#f).some(d=>R([d],s)!==null)){t.targetId=null,t.position=null;return}let a=(o.querySelector(":scope > .nb-row")??o).getBoundingClientRect(),l=e.clientX>a.left+40&&e.clientY>a.top-4&&e.clientY<a.bottom+4;if(t.targetId=s,t.targetElement=o,l){t.position="child",o.classList.add("nb-drop-child");return}let c=e.clientY<a.top+a.height/2;t.position=c?"before":"after",t.line.style.left=`${a.left}px`,t.line.style.width=`${a.width}px`,t.line.style.top=`${(c?a.top:a.bottom)-1}px`,t.line.isConnected||this.#l.append(t.line)};#Qt=e=>{let t=this.#O;if(!t||e.pointerId!==t.pointerId)return;let{blockId:n,moved:o,targetId:s,position:r}=t,a=t.handle;if(this.#Ft(),!o){this.#q([n],n,n,!1),this.openBlockMenu(n,a);return}if(!s||!r)return;if(this.#f.has(n)&&this.#f.size>1){let d=ji(this.store.doc,this.#f,s,r);d!==this.store.doc&&(this.#h(d,null),this.#Ue());return}let l=Qt(this.store.doc,n,s,r);if(l===this.store.doc)return;let c={blockId:n,offset:0};this.#h(l,A(c)),this.#y(n,0)};#Zt=()=>{this.#Ft()};#Ft(){let e=this.#O;if(e){this.#O=null,window.removeEventListener("pointermove",this.#Jt,!0),window.removeEventListener("pointerup",this.#Qt,!0),window.removeEventListener("pointercancel",this.#Zt,!0);try{e.handle.releasePointerCapture?.(e.pointerId)}catch{}this.#V(e.blockId)?.element.classList.remove("nb-dragging"),e.targetElement?.classList.remove("nb-drop-child"),e.line.remove()}}#en(e){e.targetElement?.classList.remove("nb-drop-child"),e.targetElement=null,e.line.isConnected&&e.line.remove()}#tn(e,t){let n=R(this.store.doc.blocks,e);if(!n)return!1;let o=[...n.children];for(;o.length>0;){let s=o.pop();if(s){if(s.id===t)return!0;o.push(...s.children)}}return!1}};function A(i){return{anchor:i,focus:i}}function Y(i,e,t){return ce(i,e,n=>n.text===t?n:{...n,text:t})}function Ma(i,e,t){return i.map(n=>{if(n.id===e)return{...n,children:t};let o=Ma(n.children,e,t);return o===n.children?n:{...n,children:o}})}function Ia(i,e){let t=o=>{let s=o.findIndex(l=>l.id===e);if(s>=0){let l=o.slice();return l.splice(s,1),l}let r=!1,a=o.map(l=>{let c=t(l.children);return c?(r=!0,{...l,children:c}):l});return r?a:null},n=t(i.blocks);return n?{...i,blocks:n}:i}function qn(i,e){let t=P("paragraph");return{doc:Le(i,e,t,"after"),block:t}}Z();var fc=typeof HTMLElement>"u"?class{}:HTMLElement,Xo=class extends fc{static observedAttributes=["readonly","theme","placeholder","min-height","doc"];#e=null;#n;#o=null;#i;#t;#s;dictionary;databaseProvider;resolveDatabase;#a;get collaboration(){return this.#a}set collaboration(e){e!==this.#a&&(this.#a=e,this.#e?.setCollaboration(e??null))}#u;#l;#r;get sanitizeMediaUrl(){return this.#l}set sanitizeMediaUrl(e){this.#l=e,this.#e?.setMediaUrlSanitizer(e)}get onBlockedMediaUrl(){return this.#r}set onBlockedMediaUrl(e){this.#r=e,this.#e?.setMediaUrlBlockedHandler(e)}get onRelationSync(){return this.#u}set onRelationSync(e){this.#u=e,this.#e?.setRelationSync(e)}#d;#c;constructor(){super(),this.attachShadow({mode:"open"})}connectedCallback(){if(this.#e){this.connectedMoveCallback();return}let e=this.#n??this.#o??this.getAttribute("doc")??void 0;this.#e=new Ut(this,{...e===void 0?{}:{doc:e},...this.dictionary&&{dictionary:this.dictionary},readonly:this.hasAttribute("readonly"),theme:this.getAttribute("theme")??"light",...this.getAttribute("placeholder")?{placeholder:this.getAttribute("placeholder")}:{},onChange:(o,s)=>{this.#o=o,this.dispatchEvent(new CustomEvent("nobita-change",{detail:{doc:o,source:s.source},bubbles:!0,composed:!0}))},onSelectionChange:o=>{this.dispatchEvent(new CustomEvent("nobita-selection",{detail:{selection:o},bubbles:!0,composed:!0}))},...this.#i?{mentionProvider:this.#i}:{},...this.#t?{pageProvider:this.#t}:{},...this.#s?{uploadImage:this.#s}:{},onOpenPage:o=>{this.#d?.(o),this.dispatchEvent(new CustomEvent("nobita-page-open",{detail:{pageId:o},bubbles:!0,composed:!0}))},databaseProvider:o=>this.databaseProvider?.(o)??[],resolveDatabase:(o,s)=>this.resolveDatabase?.(o,s),onRelationSync:this.onRelationSync,...this.#l&&{sanitizeMediaUrl:this.#l},...this.#r&&{onBlockedMediaUrl:this.#r},...this.collaboration&&{collaboration:this.collaboration},resolvePage:o=>this.#c?.(o)??null}),this.#b(),this.#n=void 0;let t=this.#e,n=()=>{t===this.#e&&this.dispatchEvent(new CustomEvent("nobita-ready",{bubbles:!0,composed:!0}))};this.collaboration?t.collaborationReady.then(n):n()}connectedMoveCallback(){this.#e?.[Es]()}disconnectedCallback(){let e=this.#e;e&&queueMicrotask(()=>{this.isConnected||this.#e!==e||(this.#o=e.getDoc(),e.destroy(),this.#e=null)})}attributeChangedCallback(e,t,n){if(!this.#e){e==="doc"&&n&&(this.#n=n);return}switch(e){case"readonly":this.#e.setReadonly(n!==null);break;case"theme":this.#e.setTheme(n??"light");break;case"placeholder":this.#e.setPlaceholder(n??"Write something, or press '/' for commands");break;case"min-height":this.#b();break;case"doc":n!==null&&this.#e.setDoc(n);break;default:break}}get editor(){return this.#e}get doc(){return this.#e?.getDoc()??this.#o}set doc(e){this.#e&&e===this.#e.doc||(this.#e?this.#e.setDoc(e):this.#n=typeof e=="string"?It(e):e)}get mentionProvider(){return this.#i}set mentionProvider(e){this.#i=e,this.#e?.setMentionProvider(e)}get pageProvider(){return this.#t}set pageProvider(e){this.#t=e,this.#e?.setPageProvider(e)}get uploadImage(){return this.#s}set uploadImage(e){this.#s=e,this.#e?.setUploadImage(e)}get onOpenPage(){return this.#d}set onOpenPage(e){this.#d=e}get resolvePage(){return this.#c}set resolvePage(e){this.#c=e,this.#e?.refreshPageLinks()}get value(){return this.#e?.getJSON()??""}set value(e){this.doc=e}get markdown(){return this.#e?.getMarkdown()??""}focus(e){this.#e?.focus()}undo(){return this.#e?.undo()??!1}redo(){return this.#e?.redo()??!1}getMarkdown(){return this.#e?.getMarkdown()??""}getJSON(){return this.#e?.getJSON()??""}insertPageLink(e,t={}){return this.#e?.insertPageLink(e,t)??null}insertInlinePageLink(e){return this.#e?.insertInlinePageLink(e)??!1}refreshPageLinks(){this.#e?.refreshPageLinks()}getSelectedBlockIds(){return this.#e?.getSelectedBlockIds()??[]}selectBlocks(e){this.#e?.selectBlocks(e)}clearBlockSelection(){this.#e?.clearBlockSelection()}setReadonly(e){e?this.setAttribute("readonly",""):this.removeAttribute("readonly"),this.#e?.setReadonly(e)}setTheme(e){this.setAttribute("theme",e),this.#e?.setTheme(e)}#b(){let e=this.getAttribute("min-height");e?this.style.setProperty("--nb-min-height",e):this.style.removeProperty("--nb-min-height")}};function Is(i="nobita-editor"){typeof customElements>"u"||customElements.get(i)||customElements.define(i,Xo)}function Sa(i,e={}){return new Ut(i,e)}typeof window<"u"&&typeof customElements<"u"&&Is();Z();var gc={"Table of contents":"目次","No headings yet":"見出しはまだありません","Untitled heading":"無題の見出し","+ Add condition":"+ 条件を追加","+ Add filter":"+ フィルターを追加","+ Add group":"+ グループを追加","+ Add sort":"+ 並べ替え条件を追加",Actions:"操作","Active filters":"適用中のフィルター","Ada, Lin":"田中, 佐藤",Add:"追加","Add Property":"プロパティを追加","Add an Image column to show covers":"カバーを表示するには画像列を追加してください","Add block below":"下にブロックを追加","Add card":"カードを追加","Add column":"列を追加","Add file":"ファイルを追加","Add file…":"ファイルを追加…","Add image":"画像を追加","Add image…":"画像を追加…","Add link":"リンクを追加","Add options in the column settings first.":"先に列の設定で選択肢を追加してください。","Add people…":"ユーザーを追加…","Add property":"プロパティを追加","Add record":"レコードを追加","Add row":"行を追加","Add row and column":"行と列を追加","Add row to group":"グループに行を追加","Add row to {name}":"「{name}」に行を追加","Add view":"ビューを追加","Align center":"中央揃え","Align left":"左揃え","Align right":"右揃え",Alignment:"配置","Alignment: Center":"配置：中央揃え","Alignment: Left":"配置：左揃え","Alignment: Right":"配置：右揃え",All:"すべて","All filters":"すべての条件に一致","All groups are hidden":"すべてのグループが非表示です","All rows":"すべての行",Any:"いずれか","Any filter":"いずれかの条件に一致",Apply:"適用",Ascending:"昇順",Average:"平均",Background:"背景色","Background color":"背景色","Basic blocks":"基本ブロック",Blocks:"ブロック",Blue:"青","Blue background":"青の背景色","Blue text color":"青の文字色",Board:"ボード","Board view":"ボードビュー",Bold:"太字","Bulleted List":"箇条書き","Bulleted list":"箇条書き",Calculate:"集計","Calculate {name}":"「{name}」を集計",Callout:"コールアウト","Callout tone":"コールアウトの種類","Card actions":"カードの操作","Card cover":"カードのカバー",Checkbox:"チェックボックス",Checked:"チェックあり","Choose…":"選択…",Clear:"クリア","Clear all":"すべてクリア","Clear column contents":"列の内容をクリア","Clear row contents":"行の内容をクリア","Clear search":"検索をクリア","Clear selected cells":"選択したセルをクリア","Close record page":"レコードページを閉じる","Code Block":"コードブロック","Code block":"コードブロック","Code language":"コードの言語","Collapse group":"グループを折りたたむ",Color:"文字色","Color and highlight":"文字色と背景色",Column:"列","Column {count} actions":"{count}列目の操作","Configure relation":"リレーションを設定",Copy:"コピー","Copy a link to this block":"このブロックへのリンクをコピー","Copy as Markdown":"Markdownとしてコピー","Copy link":"リンクをコピー","Copy this block to the clipboard":"このブロックをクリップボードにコピー","Copy {count} blocks":"{count}個のブロックをコピー","Could not upload image.":"画像をアップロードできませんでした。","Count all":"全件数","Count empty":"空欄の数","Count not empty":"入力済みの数","Count unique":"一意の値の数","Count values":"値の件数",Create:"作成",'Create "{name}"':"「{name}」を作成","Create and link a new page":"新しいページを作成してリンク",Currency:"通貨","Current type":"現在の種類",Danger:"危険",Data:"データ",Database:"データベース","Database title":"データベース名","Database views":"データベースのビュー",Date:"日付",Decimal:"小数","Decimal places":"小数点以下の桁数",Default:"標準","Default Background":"標準の背景色","Default Color":"標準の文字色","Default background":"標準の背景色",Delete:"削除","Delete cards":"カードを削除","Delete column":"列を削除","Delete row":"行を削除","Delete view":"ビューを削除","Delete {count} blocks":"{count}個のブロックを削除",Descending:"降順",Divider:"区切り線","Document body":"文書本文","Document title":"文書タイトル",Done:"完了","Drag to move · click for actions":"ドラッグで移動・クリックで操作メニューを表示","Drag to move, click for actions":"ドラッグで移動、クリックで操作メニューを表示",Duplicate:"複製","Duplicate column":"列を複製","Duplicate row":"行を複製","Duplicate view":"ビューを複製","Duplicate {count} blocks":"{count}個のブロックを複製","Edit column {name}":"列「{name}」を編集","Edit formula":"数式を編集","Edit options…":"選択肢を編集…",Empty:"空","Enter a valid image URL.":"有効な画像URLを入力してください。","Expand group":"グループを展開","Expand row":"行を開く","File URL":"ファイルのURL","File name":"ファイル名",Files:"ファイル","Fill selected cells":"選択したセルに入力",Filter:"フィルター","Filter ({count})":"フィルター（{count}）","Filter column":"フィルター対象の列","Filter group mode":"条件グループの一致方法","Filter mode":"条件の一致方法","Filter operator":"比較方法","Filter rows":"行を絞り込む","Filter value":"比較する値","Filter, {count} active":"フィルター、{count}件適用中",Filters:"フィルター",Format:"表示形式",Formula:"数式","Formula error ":"数式エラー ","Formula expression":"数式",Green:"緑","Green background":"緑の背景色","Green text color":"緑の文字色",Grey:"グレー","Grey background":"グレーの背景色","Grey text color":"グレーの文字色",Group:"グループ","Group actions":"グループの操作","Group by column":"グループ化する列","Heading 1":"見出し1","Heading 2":"見出し2","Heading 3":"見出し3","Heading 4":"見出し4","Heading 5":"見出し5","Heading 6":"見出し6",Hide:"非表示","Hide In View":"このビューで非表示","Hide all":"すべて非表示","Hide empty groups":"空のグループを非表示","Hide {name}":"「{name}」を非表示",Highlight:"ハイライト",Image:"画像","Image URL":"画像のURL","Image failed to load":"画像を読み込めませんでした",Indent:"インデントを増やす",Info:"情報","Inline code":"インラインコード","Insert Above":"上に挿入","Insert Below":"下に挿入","Insert Left":"左に挿入","Insert Left Column":"左に列を挿入","Insert Right":"右に挿入","Insert Right Column":"右に列を挿入","Insert a link to another page":"別のページへのリンクを挿入","Insert above":"上に挿入","Insert below":"下に挿入","Insert column left":"左に列を挿入","Insert column right":"右に列を挿入","Insert row above":"上に行を挿入","Insert row below":"下に行を挿入",Italic:"斜体",Layout:"レイアウト","Link URL":"リンク先のURL","Link page":"ページにリンク","Link · K":"リンク · K","Linked rows":"リンクされた行",Lists:"リスト","Mark as done":"完了にする","Mark as not done":"未完了に戻す",Match:"一致条件",Max:"最大値",Median:"中央値",Mentions:"メンション","Merge cells":"セルを結合","Merged cell text exceeds the 10,000 character limit.":"結合後のテキストが1万文字の上限を超えています。",Min:"最小値","Missing page":"ページがありません","Missing page link":"リンク先のページがありません","Move Down":"下へ移動","Move Left":"左へ移動","Move Right":"右へ移動","Move Up":"上へ移動","Move down":"下へ移動","Move this block one position down":"このブロックを1つ下へ移動","Move this block one position up":"このブロックを1つ上へ移動","Move up":"上へ移動","Move view left":"ビューを左へ移動","Move view right":"ビューを右へ移動","Move {name} down":"「{name}」を下へ移動","Move {name} up":"「{name}」を上へ移動","Multi-select":"複数選択",Name:"名前","Name and a valid URL are required.":"名前と有効なURLを入力してください。","New Record":"新規レコード","New page":"新規ページ","Next record":"次のレコード","No cards":"カードがありません","No filters. Showing all rows.":"フィルターがないため、すべての行を表示しています。","No groups":"グループがありません","No options yet.":"選択肢がありません。","No results":"該当する項目がありません","No rows":"行がありません","No rows yet. Add one below.":"行がありません。下から行を追加できます。","No sort keys.":"並べ替え条件がありません。","No value":"値なし",None:"なし",Now:"現在の日時",Number:"数値","Number format":"数値の表示形式","Numbered List":"番号付きリスト","Numbered list":"番号付きリスト","One-way":"一方向","Open page: {name}":"ページ「{name}」を開く","Open record":"レコードを開く","Option, Option":"選択肢1, 選択肢2","Options (comma separated)":"選択肢（カンマ区切り）",Orange:"オレンジ","Orange background":"オレンジの背景色","Orange text color":"オレンジの文字色",Outdent:"インデントを減らす",Page:"ページ",Pages:"ページ","Paste an image URL…":"画像のURLを貼り付け…","Paste or type a link…":"リンクを貼り付けるか入力…",People:"ユーザー",Percent:"パーセント","Previous record":"前のレコード",Progress:"進捗",Properties:"プロパティ","Properties ({count} shown)":"プロパティ（{count}件表示）",Purple:"紫","Purple background":"紫の背景色","Purple text color":"紫の文字色",Quote:"引用",Range:"範囲","Record page":"レコードページ","Record page body":"レコード本文","Record title":"レコード名",Red:"赤","Red background":"赤の背景色","Red text color":"赤の文字色",Relation:"リレーション",Remove:"削除","Remove filter":"条件を削除","Remove group":"グループを削除","Remove sort":"並べ替え条件を削除","Remove {name}":"「{name}」を削除","Rename view":"ビュー名を変更","Resize column":"列幅を変更","Resize {name}":"「{name}」の幅を変更","Reverse property":"逆方向のプロパティ",Row:"行","Row actions":"行の操作","Row {count} actions":"{count}行目の操作","Row {row}, column {column}":"{row}行{column}列","Rows with typed properties":"型付きのプロパティを持つレコード",Save:"保存","Save formula":"数式を保存","Save relation":"リレーションを保存",Search:"検索","Search databases":"データベースを検索","Search rows":"行を検索",Select:"選択","Select row":"行を選択","Selected ({count} blocks)":"{count}個のブロックを選択中","Select…":"選択…","Separate names with commas.":"名前をカンマで区切って入力してください。",Show:"表示","Show In View":"このビューで表示","Show all":"すべて表示","Show {name}":"「{name}」を表示","Simple editable table":"編集可能なシンプルテーブル","Single row":"単一行",Sort:"並べ替え","Sort Ascending":"昇順で並べ替え","Sort Descending":"降順で並べ替え","Sort column":"並べ替える列","Sort direction":"並べ替えの方向","Split cell":"セルを分割",Strikethrough:"取り消し線",Success:"成功",Sum:"合計",Table:"テーブル","Table view":"テーブルビュー","Target database":"対象のデータベース",Teal:"青緑","Teal background":"青緑の背景色","Teal text color":"青緑の文字色",Text:"テキスト","Text formatting":"テキストの書式","This filter references a deleted column.":"この条件は削除済みの列を参照しています。","To-do List":"チェックリスト","To-do list":"チェックリスト",Today:"今日",Tomorrow:"明日","Turn into":"ブロックの種類を変更",Type:"種類",URL:"URL",Unchecked:"チェックなし",Underline:"下線",Untitled:"無題","Untitled database":"無題のデータベース","Untitled page":"無題のページ","Untitled table":"無題のテーブル","Upload image":"画像をアップロード","Uploading…":"アップロード中…","Use a direct image link (https://…/photo.jpg).":"画像への直接リンク（https://…/photo.jpg）を入力してください。",Value:"値","View name":"ビュー名","View settings":"ビューの設定","Visually separate content":"内容を区切る線を挿入",Warning:"注意","Write a caption…":"キャプションを入力…","Write about this record…":"このレコードの本文を入力…",Yellow:"黄","Yellow background":"黄の背景色","Yellow text color":"黄の文字色",Yesterday:"昨日",after:"より後",before:"より前",contains:"含む","contains all of":"すべてを含む","contains any of":"いずれかを含む","does not contain":"含まない","does not contain all of":"すべては含まない","does not contain any of":"いずれも含まない","does not equal":"と等しくない","ends with":"で終わる",equals:"と等しい","greater than":"より大きい","greater than or equal":"以上",group:"グループ",is:"と一致する","is any of":"いずれかと一致","is checked":"チェックあり","is empty":"が空","is none of":"いずれとも一致しない","is not":"と一致しない","is not checked":"チェックなし","is not empty":"が空ではない","less than":"より小さい","less than or equal":"以下",property:"プロパティ","starts with":"で始まる","{count} column":"{count}列","{count} columns":"{count}列","{count} files":"{count}件のファイル","{count} row":"{count}行","{count} rows":"{count}行","{count} rule":"条件{count}件","{count} rules":"条件{count}件","{name}: image":"{name}の画像","{shown} of {total}":"{total}件中{shown}件"};export{Ut as NobitaEditor,Fn as blocksToMarkdown,Tt as createDoc,Sa as createEditor,xo as docToJSON,gc as ja,sn as markdownToBlocks};
