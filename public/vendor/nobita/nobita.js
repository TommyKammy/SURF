/*!
 * Nobita core + element browser bundle (local vendor)
 * Upstream: https://github.com/TommyKammy/Nobita at 58eb31e06dc51e198a4ad2416c9128f37bb935e0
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
var al=Object.defineProperty;var Z=(i,e,t)=>()=>{if(t)throw t[0];try{return i&&(e=i(i=0)),e}catch(n){throw t=[n],n}};var ll=(i,e)=>{for(var t in e)al(i,t,{get:e[t],enumerable:!0})};function se(i){return i.isComposing||i.keyCode===229}function ti(i){let e=0;for(let t=i.previousSibling;t;t=t.previousSibling)e+=1;return e}function cl(i,e){if(e<=0)return 0;let t=0;for(let n=0;n<i.length;n+=1){let o=i[n];if(!(o==="​"||o==="\uFEFF")&&(t+=1,t===e))return n+1}return i.length}function fe(i,e,t){let n=0,o=!1,r=0,s=!1,a=d=>{let p=Zt(d);p&&(n+=p.length,o=p.endsWith(`
`))},l=()=>{n+=1,o=!0},c=d=>{if(s)return;if(d.nodeType===Node.TEXT_NODE){let b=d.data;if(d===e){let m=Math.max(0,Math.min(t,b.length));r=n+Zt(b.slice(0,m)).length,s=!0;return}a(b);return}if(d.nodeType!==Node.ELEMENT_NODE)return;let p=d,u=d!==i?p.getAttribute("data-atomic-length"):null;if(u!==null){let b=Number(u)||0;if(d===e||d.contains(e)){r=n+(t>0?b:0),s=!0;return}n+=b,b>0&&(o=!1);return}if(p.tagName==="BR"){if(d===e){r=n,s=!0;return}l();return}d!==i&&Tn(p)&&n>0&&!o&&l();let h=d===e,f=0;for(let b=p.firstChild;b&&(!h||f<t);b=b.nextSibling,f+=1)if(!(d===i&&b.nodeName==="BR"&&b===i.lastChild)&&(c(b),s))return;h&&(r=n,s=!0)};return c(i),s?r:n}function Be(i,e){let t=Math.max(0,e),n=0,o=!1,r=null,s=c=>{if(c.nodeType===Node.TEXT_NODE){let p=c,u=Zt(p.data),h=n+u.length;if(t<=h){let f=Math.max(0,t-n);return{node:p,offset:cl(p.data,f)}}return n=h,u.length>0&&(o=u.endsWith(`
`)),r=p,null}if(c.nodeType!==Node.ELEMENT_NODE)return null;let d=c;if(d.tagName==="BR"){let p=d.parentNode??i,u=ti(d);return t<=n?{node:p,offset:Math.max(0,u)}:t<=n+1?{node:p,offset:Math.max(0,u+1)}:(n+=1,o=!0,r=null,null)}if(d!==i&&d.getAttribute("contenteditable")==="false"){let p=d.getAttribute("data-atomic-length"),u=p!==null?Number(p)||0:fe(d,d,d.childNodes.length),h=n+u,f=d.parentNode??i,b=ti(d);return t<=n?{node:f,offset:Math.max(0,b)}:t<=h?{node:f,offset:Math.max(0,b+1)}:(n=h,u>0&&(o=!1),r=null,null)}if(d!==i&&Tn(d)&&n>0&&!o){if(t<=n){if(r)return{node:r,offset:r.data.length};let p=d.parentNode??i,u=ti(d);return{node:p,offset:Math.max(0,u)}}n+=1,o=!0,r=null}for(let p=d.firstChild;p;p=p.nextSibling){if(d===i&&p.nodeName==="BR"&&p===i.lastChild)continue;let u=s(p);if(u)return u}return d!==i&&Tn(d)&&t<=n&&d.childNodes.length===0?{node:d,offset:0}:null},a=s(i);if(a)return a;let l=r;return l?{node:l,offset:l.data.length}:i.lastChild?.nodeName==="BR"&&t<=n?{node:i,offset:Math.max(0,i.childNodes.length-1)}:{node:i,offset:i.childNodes.length}}function Te(i){let e=i;if(typeof e.getSelection=="function"){let t=e.getSelection();if(t&&t.rangeCount>0)return t}return i.ownerDocument.getSelection()}function Wr(i,e){for(let t of[{shadowRoots:[i]},i])try{let n=e.getComposedRanges?.(t)[0];if(n&&i.contains(n.startContainer)&&i.contains(n.endContainer))return n}catch{}}function en(i){let e=Te(i);if(!e)return null;let{anchorNode:t,focusNode:n}=e;if(t&&n&&i.contains(t)&&i.contains(n))return e;let o=Wr(i,e);if(!o)return null;let{startContainer:r,startOffset:s,endContainer:a,endOffset:l}=o;return e.direction==="backward"?{anchorNode:a,anchorOffset:l,focusNode:r,focusOffset:s}:{anchorNode:r,anchorOffset:s,focusNode:a,focusOffset:l}}function Oe(i){let e=Te(i);if(!e)return null;if(e.rangeCount>0){let o=e.getRangeAt(0);if(i.contains(o.startContainer)&&i.contains(o.endContainer))return o}let t=Wr(i,e);if(!t)return null;let n=i.ownerDocument.createRange();return n.setStart(t.startContainer,t.startOffset),n.setEnd(t.endContainer,t.endOffset),n}function ye(i){let e=Oe(i.getRootNode());if(!e||!i.contains(e.startContainer)||!i.contains(e.endContainer))return null;let t=fe(i,e.startContainer,e.startOffset),n=fe(i,e.endContainer,e.endOffset);return{start:Math.min(t,n),end:Math.max(t,n)}}function Yr(i,e){if(!e||e.start===e.end)return;let t=i.cloneNode(!0);return()=>{i.replaceChildren(...t.childNodes),De(i,e.start,e.end)}}function De(i,e,t){let n=Math.min(e,t),o=Math.max(e,t),r=Be(i,n),s=Be(i,o);Te(i.getRootNode())?.setBaseAndExtent(r.node,r.offset,s.node,s.offset)}function Ee(i,e){let t=Te(i.getRootNode());if(!t)return;let n=document.createRange();n.selectNodeContents(i),n.collapse(e==="start"),t.removeAllRanges(),t.addRange(n)}function Xr(i){let e=Oe(i.getRootNode());if(e&&i.contains(e.endContainer)){let o=e.cloneRange();o.collapse(!1);let r=o.getClientRects(),s=r[r.length-1]??o.getBoundingClientRect();if(s.width+s.height>0)return s}let t=Be(i,0),n=i.ownerDocument.createRange();try{n.setStart(t.node,t.offset),n.collapse(!0);let o=n.getBoundingClientRect();if(o.width+o.height>0)return o}catch{}return i.getBoundingClientRect()}function ni(i){let e=Oe(i);if(!e)return null;let t=e.getBoundingClientRect();return t.width===0&&t.height===0?null:t}function oi(i,e){let t=i;for(;t;){if(t===e)return!0;t=t.parentNode??(t instanceof ShadowRoot?t.host:null)}return!1}function _e(i,e){return i?(i.nodeType===Node.ELEMENT_NODE?i:i.parentElement)?.closest(e)??null:null}function Ae(i,e,t=!1){if(!(i.metaKey||i.ctrlKey))return!1;let n=i.key.toLowerCase();return n!=="z"&&n!=="y"?!1:(i.preventDefault(),t&&i.stopPropagation(),e(n==="y"||i.shiftKey),!0)}function y(i,e,t){let n=document.createElement(i);return e&&(n.className=e),t!==void 0&&(n.textContent=t),n}var Tn,Zt,ee=Z(()=>{"use strict";Tn=i=>{if(i.nodeType!==Node.ELEMENT_NODE)return!1;let e=i.tagName;return e==="DIV"||e==="P"||e==="LI"},Zt=i=>i.replace(/\u200B|\uFEFF/gu,"")});function ve(i){return i.startsWith("custom:")}function xt(i){return typeof i=="string"&&tn.includes(i)}var tn,dt,vt,we,Dn=Z(()=>{"use strict";tn=["red","orange","yellow","green","teal","blue","purple","grey"];dt=xt,vt=["bold","italic","underline","strike","code"],we=i=>i.type!=="divider"&&i.type!=="image"&&i.type!=="database"&&i.type!=="table"&&i.type!=="page"&&!ve(i.type)});function dl(i){let e="";for(let t=0;t<i;t+=1)e+=Zr[Math.floor(Math.random()*Zr.length)];return e}function q(i="b"){return ii=(ii+1)%1296,`${i}${Date.now().toString(36).slice(-5)}${ii.toString(36).padStart(2,"0")}${dl(4)}`}function ne(i){return Object.assign(Object.create(null),i)}var ii,Zr,ri,wt=Z(()=>{"use strict";ii=0,Zr="0123456789abcdefghijklmnopqrstuvwxyz";ri=()=>q("d")});function re(i){throw new Error("#"+i)}function os(i){let e=En.get(i);if(e)return e;i.length>2e3&&re("LIMIT");let t=/\s+|"(?:\\.|[^"\\])*"|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[a-zA-Z_]\w*|&&|\|\||[!=<>]=|./gy,n="",o=0,r=0,s=()=>{let d;do d=t.exec(i);while(d&&/^\s/.test(d[0]));n=d?.[0]??"",o=d?.index??i.length,r=o+n.length},a=d=>n!==d?!1:(s(),!0),l=(d,p)=>{p>32&&re("LIMIT");let u=o,h=(b,m,g,x=o)=>{let w=1+m.reduce((v,C)=>Math.max(v,C.depth),0);return w>32&&re("LIMIT"),{op:b,args:m,start:u,end:x,depth:w,...g!==void 0?{value:g}:{}}},f;if(a("("))f=l(0,p+1),a(")")||re("SYNTAX");else{let b=n,m=r;if(s(),["!","-","+"].includes(b))f=h("unary"+b,[l(7,p+1)]);else if(b.startsWith('"'))f=h("literal",[],JSON.parse(b),m);else if(/^(?:\d|\.\d)/.test(b)){let g=Number(b);Number.isFinite(g)||re("TYPE"),f=h("literal",[],g,m)}else if(["true","false","null"].includes(b))f=h("literal",[],b==="null"?null:b==="true",m);else if(/^[a-zA-Z_]/.test(b)&&a("(")){let g=[];if(!a(")")){do g.push(l(0,p+1));while(a(","));a(")")||re("SYNTAX")}(b==="literal"||b.startsWith("unary"))&&re("SYNTAX"),b==="prop"&&(g.length!==1||typeof g[0]?.value!="string")&&re("SYNTAX"),b==="pluck"&&(g.length!==2||g[0]?.op!=="prop"||typeof g[1]?.value!="string")&&re("SYNTAX"),f=h(b,g)}else return re("SYNTAX")}for(;(es.get(n)??-1)>=d;){let b=n;s(),f=h(b,[f,l(es.get(b)+1,p+1)])}if(d===0&&a("?")){let b=l(0,p+1);a(":")||re("SYNTAX"),f=h("if",[f,b,l(0,p+1)])}return f};s();let c=l(0,0);return n&&re("SYNTAX"),En.size>=256&&En.delete(En.keys().next().value),En.set(i,c),c}function In(i,e){let t=[],n=o=>{let r=o.args[0],s=o.op==="prop"?r:o.op==="pluck"&&r?.op==="prop"?o.args[1]:void 0;if(s?.op==="literal"&&typeof s.value=="string"){let a=e(s.value,o.op==="pluck"?String(r?.args[0]?.value):void 0);a!==s.value&&t.push({...s,value:JSON.stringify(a)})}o.args.forEach(n)};try{n(os(i))}catch{return i}for(let o of t.sort((r,s)=>s.start-r.start))i=i.slice(0,o.start)+o.value+i.slice(o.end);return i}function ts(i){let e=new Date(i);return Number.isFinite(e.getTime())||re("TYPE"),e.toISOString()}function ns(i){switch(i??"days"){case"days":return pl;case"hours":return 36e5;case"minutes":return 6e4;case"seconds":return 1e3;default:return re("TYPE")}}function hl(i,e,t){let[n,o,r]=e;switch(i){case"unary!":case"not":return!n;case"unary-":return-ie(n);case"unary+":case"toNumber":return ie(n);case"+":return typeof n=="string"||typeof o=="string"?Y(n)+Y(o):ie(n)+ie(o);case"-":return ie(n)-ie(o);case"*":return ie(n)*ie(o);case"/":case"%":return ie(o)===0&&re("DIV0"),i==="/"?ie(n)/ie(o):ie(n)%ie(o);case"==":return n===o;case"!=":return n!==o;case">":case"<":case">=":case"<=":{let s=typeof n=="number"?n:Y(n),a=typeof o=="number"?o:Y(o);return i===">"?s>a:i==="<"?s<a:i===">="?s>=a:s<=a}case"empty":return n==null||n===""||Array.isArray(n)&&!n.length;case"round":return Math.round(ie(n));case"floor":return Math.floor(ie(n));case"ceil":return Math.ceil(ie(n));case"abs":return Math.abs(ie(n));case"min":case"max":case"sum":case"avg":{let s=e.flat(1).filter(l=>Y(l).trim()!=="").map(ie);if(!s.length)return i==="sum"?0:null;if(i==="min")return Math.min(...s);if(i==="max")return Math.max(...s);let a=s.reduce((l,c)=>l+c,0);return i==="avg"?a/s.length:a}case"format":return Y(n);case"concat":return e.map(Y).join("");case"length":case"count":return Array.isArray(n)?n.length:Y(n).length;case"lower":return Y(n).toLowerCase();case"upper":return Y(n).toUpperCase();case"trim":return Y(n).trim();case"contains":return Array.isArray(n)?n.includes(o??null):Y(n).includes(Y(o));case"replace":return Y(n).replace(Y(o),()=>Y(r));case"slice":return Y(n).slice(ie(o),r===void 0?void 0:ie(r));case"join":return!Array.isArray(n)||e.length!==2?re("TYPE"):n.join(Y(o));case"unique":return[...new Set(Array.isArray(n)?n:e)];case"now":return t();case"today":return t(!0).slice(0,10);case"dateBetween":return Math.trunc((Date.parse(Y(n))-Date.parse(Y(o)))/ns(r));case"dateAdd":return ts(Date.parse(Y(n))+ie(o)*ns(r));case"formatDate":{let s=ts(Date.parse(Y(n)));return(Y(o)||"YYYY-MM-DD").replace(/YYYY|MM|DD/g,a=>a==="YYYY"?s.slice(0,4):a==="MM"?s.slice(5,7):s.slice(8,10))}default:return re("SYNTAX")}}function is(i,e,t,n,o){let r=s=>{n();let{op:a,args:l}=s,c=p=>l[p]?r(l[p]):re("SYNTAX");if(a==="literal")return s.value??null;if(a==="prop")return e(Y(c(0)));if(a==="pluck")return t(l[0].args[0].value,Y(c(1)));if(a==="if")return c(0)?c(1):c(2);if(a==="&&"||a==="and")return l.every(p=>!!r(p));if(a==="||"||a==="or")return l.some(p=>!!r(p));let d=hl(a,l.map(r),o);return typeof d=="number"&&!Number.isFinite(d)&&re("TYPE"),typeof d=="string"&&d.length>32e3&&re("LIMIT"),d};return r(os(i))}var En,ul,es,ie,Y,pl,si=Z(()=>{"use strict";En=new Map,ul=["||","&&","== !=","< <= > >=","+ -","* / %"],es=new Map(ul.flatMap((i,e)=>i.split(" ").map(t=>[t,e+1])));ie=i=>((i===void 0||Array.isArray(i)||!Number.isFinite(Number(i)))&&re("TYPE"),Number(i)),Y=i=>i==null?"":String(i);pl=864e5});function Mn(i,e){let t;return new Ie((n,o)=>!o&&(t??=Vt(i)).get(n)||e?.(n,o))}function as(i){let e=ss.get(i.columns);if(e)return e;let t=new Set,n=new Set,o=new Set,r=new Map,s=[],a=c=>{if(t.has(c.id)){let p=[...t];for(let u of p.slice(p.indexOf(c.id)))o.add(u);return}if(n.has(c.id))return;t.add(c.id);let d=[];c.formula&&In(c.formula.expression,(p,u)=>{let h=u===void 0&&nn(i).columns.get(p);return u===void 0&&d.push(p),h&&(h.type==="formula"||h.type==="relation")&&a(h),p}),t.delete(c.id),n.add(c.id),r.set(c,d),s.push(c)};for(let c of i.columns)(c.type==="formula"||c.type==="relation")&&a(c);let l={cycles:o,inputs:r,order:s};return ss.set(i.columns,l),l}function nn(i){let e=ls.get(i);return e||(e={columns:new Map(i.columns.map(t=>[t.id,t])),rows:new Map(i.rows.map(t=>[t.id,t]))},ls.set(i,e)),e}function so(i,e,t,n=!1){let o=(r,s)=>r?.columns.find(a=>a.id===s)??r?.columns.find(a=>a.name===s);return In(i,(r,s)=>{let a=s===void 0?void 0:o(e,s)?.relation,l=s===void 0?e:a&&t(a.databaseId,a.pageId),c=o(l,r);return c?n&&!l?.columns.some(d=>d!==c&&(d.id===c.name||d.name===c.name))?c.name:c.id:r})}function Vt(i){let e=new Map,t=n=>{for(let o of n)o.type==="database"&&o.props.database&&e.set(o.id,o.props.database),o.children.length&&t(o.children)};return t(i),e}function fl(i,e){if(e.type==="checkbox")return!!i?.checked;if(e.type==="multi-select")return i?.values??[];if(e.type==="people")return i?.people?.map(n=>n.label)??[];if(e.type==="files")return i?.files?.map(n=>n.name)??[];let t=be(i,e.type==="progress"?"progress":"text");return e.type==="number"||e.type==="progress"?t&&Number.isFinite(Number(t))?Number(t):null:t}function li(i){let e=i.columns.filter(t=>t.type==="formula"||t.type==="relation");return!e.length&&!i.rows.some(t=>ai.has(t))?i:{...i,rows:i.rows.map(t=>{let n=ai.get(t);if(n?.columns===i.columns)return n.row;let o=ne((n?.row??t).cells);for(let r of e){let s=o[r.id]?.relations;r.type==="relation"&&s?.length?o[r.id]={relations:r.relation?.limit===1?s.slice(0,1):s}:delete o[r.id]}return{...t,cells:o}})}}var ai,rs,cs,ds,Ot,ss,ls,Ie,on=Z(()=>{"use strict";wt();$t();si();ai=new WeakMap,rs=new WeakSet,cs=new WeakMap,ds=i=>cs.get(i),Ot=i=>{throw new Error(i)};ss=new WeakMap;ls=new WeakMap;Ie=class{constructor(e=()=>null){this.resolve=e}resolve;#e;#n=!0;#o;#i;#t=new Map;#r=new WeakMap;row(e){return this.#r.get(e)??e}project(e){if(rs.has(e))return e;let t=Date.now(),n=Math.floor(t/864e5),o=(this.#e===void 0||this.#e===(this.#n?n:t))&&[...this.#t].every(([x,w])=>this.resolve(x.databaseId,x.pageId)===w);if(o&&this.#o===e)return this.#i;let{order:r,inputs:s}=as(e),a=r.length&&o&&this.#o?.columns===e.columns&&this.#i?nn(this.#i).rows:void 0;if((!o||this.#o?.columns!==e.columns)&&(this.#r=new WeakMap,this.#t.clear(),this.#e=void 0,this.#n=!0),this.#o=e,!r.length)return this.#i=e;let l=x=>{let w=x.relation;return w?(this.#t.has(w)||this.#t.set(w,this.resolve(w.databaseId,w.pageId)),this.#t.get(w)):null},c,d=(x=!1)=>(this.#n&&=x,this.#e=this.#n?n:t,c??=new Date(t).toISOString()),p=new Map,u=new Map,h=new Map,f=0,b=()=>{++f>500&&Ot("#LIMIT")},m=(x,w,v)=>{let C=w.cells[v.id];if(v.type!=="formula"&&v.type!=="relation")return fl(C,v);let D=h.get(w);if(D?.has(v))return D.get(v);let k=u.get(w);if(k||u.set(w,k=new Set),k.has(v)||v.type==="formula"&&as(x).cycles.has(v.id))return Ot("#CYCLE");k.add(v);let E=T=>nn(x).columns.get(T)??Ot("#REF");try{let T;if(v.type==="relation"){let A=l(v),N=A&&rn(A);T=(C?.relations??[]).flatMap(V=>{if(b(),!A)return[V.label??V.rowId];let I=nn(A).rows.get(V.rowId);return I?[String(N?m(A,I,N)??"":"")||V.label||V.rowId]:[]})}else T=is(v.formula?.expression??"",A=>m(x,w,E(A)),(A,N)=>{let V=E(A);if(V.type!=="relation")return Ot("#TYPE");let I=l(V);if(!I)return Ot("#REF");let L=nn(I).columns.get(N)??Ot("#REF"),P=[];for(let $ of w.cells[A]?.relations??[]){b();let W=nn(I).rows.get($.rowId);W&&P.push(m(I,W,L))}return P},b,d);if(Array.isArray(T)){let A=0,N=V=>{for(let I of V)b(),Array.isArray(I)?N(I):A+=String(I??"").length+1,A>32e3&&Ot("#LIMIT")};N(T)}let M=h.get(w);return M||h.set(w,M=new Map),M.set(v,T),T}finally{k.delete(v)}},g=e.rows.map(x=>{let w=this.#r.get(x);if(w)return w;let v=ne(x.cells),C=a?.get(x.id);for(let k of r){let E=C?.cells[k.id];if(E&&(k.type==="relation"?E.relations===v[k.id]?.relations:s.get(k).every(T=>C.cells[T]===v[T]))){v[k.id]=E;continue}f=0;try{let T=m(e,x,k),M=Array.isArray(T)?T.join(", "):String(T??""),A={...v[k.id],text:M,...k.type==="relation"&&Array.isArray(T)?{values:T.map(String)}:{}};v[k.id]=A;let N=k.formula?.format;if(typeof T=="number"&&N){let V=p.get(k);if(!V){let I=N.numberFormat;V=new Intl.NumberFormat(void 0,{style:!I||I==="number"?"decimal":I,currency:N.currency??"USD",...N.decimals===void 0?{}:{minimumFractionDigits:N.decimals,maximumFractionDigits:N.decimals}}),p.set(k,V)}cs.set(A,V.format(T))}}catch(T){v[k.id]={...x.cells[k.id],text:T instanceof Error&&/^#(SYNTAX|REF|CYCLE|TYPE|DIV0|LIMIT)$/.test(T.message)?T.message:"#SYNTAX"}}}let D={...x,cells:v};return ai.set(D,{row:x,columns:e.columns}),this.#r.set(x,D),D});return this.#i={...e,rows:g},rs.add(this.#i),this.#i}}});var Sn,ci,di,ui=Z(()=>{"use strict";Sn={red:"#fee2e2",orange:"#ffedd5",yellow:"#fef3c7",green:"#dcfce7",teal:"#ccfbf1",blue:"#dbeafe",purple:"#ede9fe",grey:"#eeeeec"},ci={red:"#b91c1c",orange:"#c2410c",yellow:"#a16207",green:"#15803d",teal:"#0f766e",blue:"#1d4ed8",purple:"#7e22ce",grey:"#6b7280"},di=[{color:"red",rgb:[185,28,28]},{color:"red",rgb:[248,113,113]},{color:"orange",rgb:[194,65,12]},{color:"orange",rgb:[251,146,60]},{color:"yellow",rgb:[161,98,7]},{color:"yellow",rgb:[250,204,21]},{color:"green",rgb:[21,128,61]},{color:"green",rgb:[74,222,128]},{color:"teal",rgb:[15,118,110]},{color:"teal",rgb:[45,212,191]},{color:"blue",rgb:[29,78,216]},{color:"blue",rgb:[96,165,250]},{color:"purple",rgb:[126,34,206]},{color:"purple",rgb:[192,132,252]},{color:"grey",rgb:[107,114,128]},{color:"grey",rgb:[156,163,175]}]});function ae(i){if(!i)return null;let e=i.trim();if(!e)return null;if(e.startsWith("#")||e.startsWith("/")||e.startsWith("./")||e.startsWith("../"))return e;try{let t=typeof location>"u"?"https://nobita.invalid/":location.href,n=new URL(e,t);if(n.protocol==="http:"||n.protocol==="https:"||n.protocol==="mailto:")return e}catch{return null}return null}function ce(i){if(!i)return null;let e=i.trim();if(!e)return null;if(e.startsWith("/")||e.startsWith("./")||e.startsWith("../")||/^data:image\//iu.test(e))return e;try{let t=typeof location>"u"?"https://nobita.invalid/":location.href,n=new URL(e,t);if(n.protocol==="http:"||n.protocol==="https:"||n.protocol==="blob:")return e}catch{return null}return null}var sn=Z(()=>{"use strict"});function Ce(i){if(!i)return;let e={};if(i.bold===!0&&(e.bold=!0),i.italic===!0&&(e.italic=!0),i.underline===!0&&(e.underline=!0),i.strike===!0&&(e.strike=!0),i.code===!0&&(e.code=!0),dt(i.color)&&(e.color=i.color),xt(i.highlight)&&(e.highlight=i.highlight),typeof i.link=="string"&&i.link.length>0&&(e.link=i.link),i.mention&&typeof i.mention.id=="string"&&i.mention.id.length>0&&typeof i.mention.label=="string"&&i.mention.label.length>0&&(e.mention={id:i.mention.id.slice(0,200),label:i.mention.label.slice(0,120),...typeof i.mention.kind=="string"&&i.mention.kind?{kind:i.mention.kind.slice(0,60)}:{}}),i.page&&typeof i.page.id=="string"&&i.page.id.length>0){let t=typeof i.page.title=="string"?i.page.title.trim():"",n=typeof i.page.icon=="string"?i.page.icon.trim():"";e.page={id:i.page.id,title:(t||"Untitled page").slice(0,200),...n?{icon:n.slice(0,40)}:{}}}return Object.keys(e).length===0?void 0:e}function pi(i){let e=Ce(i);return e?hi.filter(t=>e[t]!==void 0).map(t=>`${t}:${JSON.stringify(e[t])}`).join("|"):""}function an(i,e){return pi(i)===pi(e)}function nt(i){if(!Array.isArray(i))return[];let e=[];for(let t of i){if(!bl(t))continue;let n=typeof t.text=="string"?t.text.replace(/\r\n?/gu,`
`):"";if(!n)continue;let o=Ce(t.marks);e.push(o?{text:n,marks:o}:{text:n})}return z(e)}function Ge(i){return i.map(e=>({...e,...e.marks?{marks:{...e.marks,...e.marks.mention?{mention:{...e.marks.mention}}:{},...e.marks.page?{page:{...e.marks.page}}:{}}}:{}}))}function z(i){let e=[];for(let t of i){if(t.text.length===0)continue;let n=Ce(t.marks),o=e[e.length-1];o&&an(o.marks,n)&&!n?.mention&&!n?.page?o.text+=t.text:e.push(n?{text:t.text,marks:n}:{text:t.text})}return e}function us(i,e){if(i.length===0)return[];let t=Ce(e);return[t?{text:i,marks:t}:{text:i}]}function F(i){let e="";for(let t of i)e+=t.text;return e}function S(i){let e=0;for(let t of i)e+=t.text.length;return e}function X(i,e,t){let n=Math.max(0,e),o=Math.max(n,t),r=[],s=0;for(let a of i){let l=s,c=s+a.text.length;if(s=c,c<=n)continue;if(l>=o)break;let d=Math.max(0,n-l),p=Math.min(a.text.length,o-l);p<=d||r.push({text:a.text.slice(d,p),...a.marks?{marks:a.marks}:{}})}return z(r)}function zt(i,e){if(i.length===0)return;let t=0,n=Math.max(0,e-1);for(let o of i){let r=t+o.text.length;if(n>=t&&n<r)return Ce(o.marks);t=r}return Ce(i[i.length-1]?.marks)}function ps(i,e){let t=0;for(let n of i){let o=t+n.text.length;if(n.marks?.mention&&e>=t&&e<o)return{start:t,end:o};t=o}return null}function hs(i,e){let t=0;for(let n of i){let o=t+n.text.length;if(n.marks?.page&&e>=t&&e<o)return{start:t,end:o};t=o}return null}function fi(i,e){return ps(i,e)??hs(i,e)}function Ve(i,e,t,n){if(t.length===0)return z(i);let o=Math.max(0,Math.min(e,S(i))),r=n===void 0?zt(i,o):void 0,s=n===void 0?r:Ce(n);if(n===void 0&&(s?.mention||s?.page)){let{mention:a,page:l,...c}=s;s=Ce(c)}return z([...X(i,0,o),...us(t,s),...X(i,o,S(i))])}function kt(i,e,t){let n=Math.max(0,Math.min(e,t)),o=Math.max(e,t),r=S(i);return z(n===o?i:[...X(i,0,Math.min(n,r)),...X(i,Math.min(o,r),r)])}function gl(i,e){let t={...Ce(i)??{}};return e.bold!==void 0&&(e.bold?t.bold=!0:delete t.bold),e.italic!==void 0&&(e.italic?t.italic=!0:delete t.italic),e.underline!==void 0&&(e.underline?t.underline=!0:delete t.underline),e.strike!==void 0&&(e.strike?t.strike=!0:delete t.strike),e.code!==void 0&&(e.code?t.code=!0:delete t.code),e.color!==void 0&&(e.color?t.color=e.color:delete t.color),e.highlight!==void 0&&(e.highlight?t.highlight=e.highlight:delete t.highlight),e.link!==void 0&&(e.link?t.link=e.link:delete t.link),Ce(t)}function Ct(i,e,t,n){let o=S(i),r=Math.max(0,Math.min(e,o)),s=Math.max(r,Math.min(t,o));if(r===s)return z(i);let a=X(i,r,s).map(l=>{let c=gl(l.marks,n);return{text:l.text,...c?{marks:c}:{}}});return z([...X(i,0,r),...a,...X(i,s,o)])}function Tt(i,e,t){let n=S(i),o=Math.max(0,Math.min(e,n)),r=Math.max(o,Math.min(t,n));if(o===r)return{...zt(i,o)??{}};let s={},a=!1,l=0;for(let c of i){let d=l,p=l+c.text.length;if(l=p,p<=o||d>=r)continue;let u=Ce(c.marks)??{};if(!a){Object.assign(s,u),a=!0;continue}for(let h of hi)h==="link"?s.link!==u.link&&delete s.link:h==="highlight"?s.highlight!==u.highlight&&delete s.highlight:h==="color"?s.color!==u.color&&delete s.color:h==="mention"?(s.mention?.id!==u.mention?.id||s.mention?.label!==u.mention?.label||s.mention?.kind!==u.mention?.kind)&&delete s.mention:h==="page"?(s.page?.id!==u.page?.id||s.page?.title!==u.page?.title||s.page?.icon!==u.page?.icon)&&delete s.page:u[h]!==!0&&delete s[h]}return s}function Ln(i,e,t,n){let o=Tt(i,e,t);return Ct(i,e,t,{[n]:o[n]!==!0})}function bi(i,e,t,n){return Ct(i,e,t,{highlight:n})}function gi(i,e,t,n){return Ct(i,e,t,{color:n})}function mi(i,e){let t="";for(let n of i){let o=e(n.text).replace(/\n/g,"<br>"),r=Ce(n.marks);if(!r){t+=o;continue}if(r.code&&(o=`<code>${o}</code>`),r.bold&&(o=`<strong>${o}</strong>`),r.italic&&(o=`<em>${o}</em>`),r.underline&&(o=`<u>${o}</u>`),r.strike&&(o=`<s>${o}</s>`),r.color&&(o=`<span data-nb-color="${r.color}" style="color:var(--nb-fg-${r.color}, ${ci[r.color]})">${o}</span>`),r.highlight&&(o=`<mark data-nb-highlight="${r.highlight}" style="background-color:var(--nb-hl-${r.highlight}, ${Sn[r.highlight]})">${o}</mark>`),r.link&&!r.page){let s=ae(r.link);s&&(o=`<a href="${e(s).replace(/"/g,"&quot;")}" rel="noopener noreferrer nofollow">${o}</a>`)}if(r.mention){let s=e(r.mention.id).replace(/"/g,"&quot;"),a=e(r.mention.label).replace(/"/g,"&quot;"),l=r.mention.kind?` data-nb-mention-kind="${e(r.mention.kind).replace(/"/g,"&quot;")}"`:"";o=`<span data-nb-mention-id="${s}" data-nb-mention-label="${a}"${l} class="nb-m-mention" contenteditable="false">${o}</span>`}if(r.page){let s=e(r.page.id).replace(/"/g,"&quot;"),a=e(r.page.title).replace(/"/g,"&quot;"),l=r.page.icon?` data-nb-page-icon="${e(r.page.icon).replace(/"/g,"&quot;")}"`:"";o=`<a href="${`#page-${encodeURIComponent(r.page.id)}`}" data-nb-page-id="${s}" data-nb-page-title="${a}"${l} class="nb-m-page" contenteditable="false">${o}</a>`}t+=o}return t}var hi,bl,ut=Z(()=>{"use strict";ui();Dn();sn();hi=[...vt,"color","highlight","link","mention","page"];bl=i=>typeof i=="object"&&i!==null&&!Array.isArray(i)});function vi(i="table",e){return{id:q("v"),name:e??(i==="board"?"Board":"Table"),type:i,filters:[],filter:{type:"group",op:"and",conditions:[]}}}function $e(i,e="text",t=[],n){return{id:q("c"),name:i,type:e,...n?{data:{...n}}:{},...e==="select"||e==="multi-select"?{options:t.length>0?t:["Todo","In progress","Done"]}:{}}}function Me(i=ne()){return{id:q("r"),cells:i}}function ot(i={}){let e=i.variant??"database";if(i.columns&&i.columns.length>0){let t=i.columns,n=i.rows??[Me(),Me()];return yi({variant:e,columns:t,rows:n})}return yi(e==="table"?{variant:e,columns:[$e("Column 1"),$e("Column 2"),$e("Column 3")],rows:[Me(),Me(),Me()]}:{variant:e,columns:[$e("Name"),$e("Status","select",["Todo","In progress","Done"]),$e("Due","date"),$e("Done","checkbox")],rows:[Me(),Me()]})}function yi(i){let e=vi("table");e.columns=i.columns.map(n=>({id:n.id,width:n.width??Rn}));let t=i.titleColumnId??i.columns[0]?.id;return{...i,...t?{titleColumnId:t}:{},views:[e],activeViewId:e.id}}function gs(i,e=100){if(!Array.isArray(i))return;let t=Array.from(new Set(i.filter(n=>typeof n=="string").map(n=>n.trim()).filter(Boolean))).slice(0,e);return t.length>0?t:void 0}function vl(i){if(!Array.isArray(i))return;let e=[];for(let t of i.slice(0,50)){if(!Q(t))continue;let n=typeof t.name=="string"?t.name.trim().slice(0,200):"",o=typeof t.url=="string"?ae(t.url):null;if(!n||!o)continue;let r={name:n,url:o};typeof t.id=="string"&&t.id&&(r.id=t.id.slice(0,120)),typeof t.mime=="string"&&t.mime&&(r.mime=t.mime.slice(0,120)),typeof t.size=="number"&&Number.isFinite(t.size)&&t.size>=0&&(r.size=t.size),e.push(r)}return e.length>0?e:void 0}function wl(i){if(!Array.isArray(i))return;let e=[];for(let t of i.slice(0,100)){if(!Q(t))continue;let n=typeof t.id=="string"?t.id.trim().slice(0,200):"",o=typeof t.label=="string"?t.label.trim().slice(0,120):"";if(!n||!o)continue;let r={id:n,label:o};if(typeof t.avatarUrl=="string"){let s=ce(t.avatarUrl);s&&(r.avatarUrl=s)}e.push(r)}return e.length>0?e:void 0}function lo(i){let e=i.trim();if(e.endsWith("%")&&(e=e.slice(0,-1).trim()),!e)return null;let t=Number(e);return Number.isFinite(t)?Math.max(0,Math.min(100,Math.round(t))):null}function kl(i,e){if(!Q(i))return{};if(e==="formula")return{};if(e==="relation"){let c=new Set,d=Array.isArray(i.relations)?i.relations.flatMap(p=>!Q(p)||typeof p.rowId!="string"||!p.rowId||c.has(p.rowId)?[]:(c.add(p.rowId),[{rowId:p.rowId,...typeof p.label=="string"?{label:p.label}:{}}])):[];return d.length?{relations:d}:{}}let t=nt(i.runs),o=(t.length>0?F(t):"")||(typeof i.text=="string"?i.text.replace(/\r\n?/gu,`
`):"");if(e==="progress"){let c=lo(o);return c===null?{}:{text:String(c)}}if(e==="image"){let c=ce(o);return c?{text:c}:{}}let r=i.checked===!0,s=gs(i.values),a=vl(i.files),l=wl(i.people);return{...o?{text:o}:{},...t.length>0?{runs:t}:{},...r?{checked:!0}:{},...s?{values:s}:{},...a?{files:a}:{},...l?{people:l}:{}}}function Cl(i,e,t){if(!Q(i))return null;let n=typeof i.id=="string"&&i.id.length>0?i.id:"";(!n||t.has(n))&&(n=q("c")),t.add(n);let o=typeof i.name=="string"&&i.name.trim().length>0?i.name.slice(0,120):`Column ${e+1}`,r=yl(i.type)?i.type:"text",s=(r==="select"||r==="multi-select")&&Array.isArray(i.options)?gs(i.options):void 0,a=typeof i.width=="number"&&Number.isFinite(i.width)?Math.min(Hn,Math.max(Pn,Math.round(i.width))):void 0,l=Q(i.data)?Object.fromEntries(Object.entries(i.data).filter(([,u])=>typeof u=="string"||typeof u=="number"||typeof u=="boolean").slice(0,20)):void 0,c=i.relation,d=i.formula,p=Q(d)&&Q(d.format)?d.format:{};return{id:n,name:o,type:r,...r==="relation"&&Q(c)&&typeof c.databaseId=="string"?{relation:{databaseId:c.databaseId,...typeof c.pageId=="string"&&c.pageId?{pageId:c.pageId}:{},...c.limit===1?{limit:1}:{},...typeof c.syncedColumnId=="string"&&c.syncedColumnId?{syncedColumnId:c.syncedColumnId}:{}}}:{},...r==="formula"&&Q(d)&&typeof d.expression=="string"?{formula:{expression:d.expression,...Q(d.format)?{format:{...p.numberFormat==="percent"||p.numberFormat==="currency"||p.numberFormat==="number"?{numberFormat:p.numberFormat}:{},...typeof p.currency=="string"&&/^[A-Z]{3}$/.test(p.currency)?{currency:p.currency}:{},...typeof p.decimals=="number"&&Number.isInteger(p.decimals)?{decimals:Math.max(0,Math.min(20,p.decimals))}:{}}}:{}}}:{},...s?{options:s}:{},...l&&Object.keys(l).length>0?{data:l}:{},...a?{width:a}:{}}}function Tl(i,e,t){if(!Q(i))return null;let n=typeof i.id=="string"&&i.id.length>0?i.id:"";(!n||t.has(n))&&(n=q("r")),t.add(n);let o=ne(),r=Q(i.cells)?i.cells:{};for(let a of e){let l=kl(r[a.id],a.type);a.relation?.limit===1&&l.relations&&(l.relations=l.relations.slice(0,1)),Object.keys(l).length>0&&(o[a.id]=l)}let s=Q(i.page)?nt(i.page.content):[];return{id:n,cells:o,...s.length>0?{page:{content:s}}:{}}}function wi(i,e){if(Q(i)&&!(typeof i.columnId!="string"||!e.some(t=>t.id===i.columnId)))return{columnId:i.columnId,direction:i.direction==="desc"?"desc":"asc"}}function ms(i,e){if(!Q(i)||typeof i.columnId!="string"||!e.some(n=>n.id===i.columnId)||typeof i.operator!="string"||!xl.includes(i.operator))return;let t={columnId:i.columnId,operator:i.operator};return typeof i.value=="string"&&(t.value=i.value.slice(0,300)),t}function ys(i,e,t=0){if(!Q(i)||t>4)return;let n=i.op==="or"?"or":"and",o=Array.isArray(i.conditions)?i.conditions.slice(0,30):[],r=[];for(let s of o){if(Q(s)&&s.type==="group"){let l=ys(s,e,t+1);l&&l.conditions.length>0&&r.push(l);continue}let a=ms(s,e);a&&r.push(a)}return{type:"group",op:n,conditions:r}}function Dl(i,e,t,n,o){let r=new Set(e.map(c=>c.id)),s=new Set(t),a=new Set,l=[];if(Array.isArray(i))for(let c of i.slice(0,200)){if(!Q(c)||typeof c.id!="string"||!r.has(c.id)||a.has(c.id))continue;a.add(c.id);let d=typeof c.width=="number"&&Number.isFinite(c.width)?Math.min(Hn,Math.max(Pn,Math.round(c.width))):o.get(c.id),p=typeof c.stat=="string"&&Bn.includes(c.stat)?c.stat:n[c.id];l.push({id:c.id,...d?{width:d}:{},...c.hide===!0||s.has(c.id)?{hide:!0}:{},...p?{stat:p}:{}})}for(let c of e){if(a.has(c.id))continue;let d=o.get(c.id)??Rn,p=n[c.id];l.push({id:c.id,width:d,...s.has(c.id)?{hide:!0}:{},...p?{stat:p}:{}})}return l}function El(i,e){if(!Array.isArray(i))return[];let t=[],n=new Set;for(let o of i.slice(0,100)){if(!Q(o)||typeof o.key!="string"||o.key.length>200||n.has(o.key))continue;n.add(o.key);let r;if(Array.isArray(o.manuallyCardSort)){let s=new Set,a=e?e.size:5e4;for(let l of o.manuallyCardSort)if(typeof l=="string"&&!(e&&!e.has(l))&&!s.has(l)&&(s.add(l),s.size>=a))break;s.size>0&&(r=[...s])}t.push({key:o.key,...o.hide===!0?{hide:!0}:{},...o.collapsed===!0?{collapsed:!0}:{},...r&&r.length>0?{manuallyCardSort:r}:{}})}return t}function Il(i,e){if(!Array.isArray(i))return[];let t=[],n=new Set;for(let o of i.slice(0,8)){let r=wi(o,e);!r||n.has(r.columnId)||(n.add(r.columnId),t.push(r))}return t}function fs(i,e,t){if(!Q(i))return;let n=i.type==="board"?"board":"table",o=Array.isArray(i.filters)?i.filters.map(g=>ms(g,e)).filter(g=>!!g).slice(0,30):[],r=ys(i.filter,e)??(o.length>0?{type:"group",op:i.filterMode==="or"?"or":"and",conditions:o}:{type:"group",op:"and",conditions:[]}),s=typeof i.groupBy=="string"&&e.some(g=>g.id===i.groupBy)?i.groupBy:void 0,a=wi(i.sort,e),l=Il(i.sorts,e),c=Array.isArray(i.hiddenColumns)?[...new Set(i.hiddenColumns.filter(g=>typeof g=="string"))].filter(g=>e.some(x=>x.id===g)).slice(0,e.length):[],d=ne();if(Q(i.stats))for(let[g,x]of Object.entries(i.stats))e.some(w=>w.id===g)&&typeof x=="string"&&Bn.includes(x)&&(d[g]=x);let p=new Map(e.filter(g=>typeof g.width=="number").map(g=>[g.id,g.width])),u=Dl(i.columns,e,c,d,p),h=El(i.groupProperties,t),f=Q(i.header)?i.header:{},b={...typeof f.titleColumnId=="string"&&e.some(g=>g.id===f.titleColumnId)?{titleColumnId:f.titleColumnId}:{},...typeof f.iconColumnId=="string"&&e.some(g=>g.id===f.iconColumnId)?{iconColumnId:f.iconColumnId}:{}},m=typeof i.coverColumnId=="string"&&e.some(g=>g.id===i.coverColumnId&&g.type==="image")?i.coverColumnId:void 0;return{id:typeof i.id=="string"&&i.id.length>0?i.id:q("v"),name:typeof i.name=="string"&&i.name.trim()?i.name.trim().slice(0,120):n==="board"?"Board":"Table",type:n,filters:o,filter:r,...i.filterMode==="or"?{filterMode:"or"}:{},...s?{groupBy:s}:{},...h.length>0?{groupProperties:h}:{},...i.hideEmptyGroups===!0?{hideEmptyGroups:!0}:{},...l.length>0?{sorts:l}:{},...a?{sort:a}:{},columns:u,...c.length>0?{hiddenColumns:c}:{},...Object.keys(d).length>0?{stats:d}:{},...Object.keys(b).length>0?{header:b}:{},...m?{coverColumnId:m}:{}}}function xs(i,e="database"){if(!Q(i))return ot({variant:e});let t=i.variant==="table"?"table":i.variant==="database"?"database":e,n=new Set,o=[];Array.isArray(i.columns)&&i.columns.forEach((f,b)=>{let m=Cl(f,b,n);m&&o.push(m)}),o.length===0&&o.push($e("Column 1"));let r=new Set,s=[];if(Array.isArray(i.rows))for(let f of i.rows){let b=Tl(f,o,r);b&&s.push(b)}let a=wi(i.sort,o),l=fs(i.view,o,r),c=[];if(Array.isArray(i.views)){let f=new Set;for(let b of i.views.slice(0,100)){let m=fs(b,o,r);!m?.id||f.has(m.id)||(f.add(m.id),c.push(m))}}let d=typeof i.activeViewId=="string"&&c.some(f=>f.id===i.activeViewId)?i.activeViewId:c[0]?.id,p=typeof i.title=="string"&&i.title.trim()?i.title.trim().slice(0,200):void 0,u=[l,...c].some(f=>{let b=f?.header?.titleColumnId;return typeof b=="string"&&o.some(m=>m.id===b)}),h=typeof i.titleColumnId=="string"&&o.some(f=>f.id===i.titleColumnId)?i.titleColumnId:u?void 0:o[0]?.id;return{variant:t,columns:o,rows:s,...p?{title:p}:{},...h?{titleColumnId:h}:{},...a?{sort:a}:{},...l?{view:l}:{},...c.length>0?{views:c}:{},...d?{activeViewId:d}:{}}}function ln(i){return{...i,...i.runs?{runs:Ge(i.runs)}:{},...i.values?{values:[...i.values]}:{},...i.files?{files:i.files.map(e=>({...e}))}:{},...i.relations?{relations:i.relations.map(e=>({...e}))}:{},...i.people?{people:i.people.map(e=>({...e}))}:{}}}function Ml(i){return{content:Ge(i.content)}}function vs(i,e){if(i.type==="group"){let n=i.conditions.flatMap(o=>{let r=vs(o,e);return r?[r]:[]});return{type:"group",op:i.op,conditions:n}}let t=e.get(i.columnId);return t?{...i,columnId:t}:void 0}function bs(i,e,t,n){let o=i.filters.flatMap(m=>{let g=e.get(m.columnId);return g?[{...m,columnId:g}]:[]}),r=i.filter?vs(i.filter,e):void 0,s=i.groupBy?e.get(i.groupBy):void 0,a=(i.sorts??(i.sort?[i.sort]:[])).flatMap(m=>{let g=e.get(m.columnId);return g?[{...m,columnId:g}]:[]}),l=(i.hiddenColumns??[]).flatMap(m=>{let g=e.get(m);return g?[g]:[]}),c=ne();for(let[m,g]of Object.entries(i.stats??{})){let x=e.get(m);x&&(c[x]=g)}let d=i.columns?.flatMap(m=>{let g=e.get(m.id);return g?[{...m,id:g}]:[]}),p=i.groupProperties?.map(m=>({...m,...m.manuallyCardSort?{manuallyCardSort:m.manuallyCardSort.flatMap(g=>{let x=n?.get(g);return x?[x]:[]})}:{}})),u=i.header?.titleColumnId?e.get(i.header.titleColumnId):void 0,h=i.header?.iconColumnId?e.get(i.header.iconColumnId):void 0,f=u||h?{...u?{titleColumnId:u}:{},...h?{iconColumnId:h}:{}}:void 0,b=i.coverColumnId?e.get(i.coverColumnId):void 0;return{...t?{id:t}:i.id?{id:i.id}:{},...i.name?{name:i.name}:{},type:i.type,filters:o,...r?{filter:r}:{},...i.filterMode?{filterMode:i.filterMode}:{},...s?{groupBy:s}:{},...p?{groupProperties:p}:{},...i.hideEmptyGroups?{hideEmptyGroups:!0}:{},...a.length>0?{sorts:a}:{},...d?{columns:d}:{},...l.length>0?{hiddenColumns:l}:{},...Object.keys(c).length>0?{stats:c}:{},...f&&Object.keys(f).length>0?{header:f}:{},...b?{coverColumnId:b}:{}}}function ws(i,e,t){let n=new Map,o=i.columns.map(u=>{let h=q("c");return n.set(u.id,h),{...u,id:h,...u.options?{options:[...u.options]}:{},...u.data?{data:{...u.data}}:{}}}),r=new Map,s=i.rows.map(u=>{let h=ne();for(let[b,m]of Object.entries(u.cells)){let g=n.get(b);g&&(h[g]=ln(m))}let f=q("r");return r.set(u.id,f),{id:f,cells:h,...u.page?{page:Ml(u.page)}:{}}});for(let u of o){if(u.formula&&(u.formula={...u.formula,...u.formula.format?{format:{...u.formula.format}}:{},expression:In(u.formula.expression,(b,m)=>{if(m){let g=i.columns.find(x=>x.id===m)?.relation;if(!g||g.pageId||g.databaseId!==e)return b}return n.get(b)??b})}),!u.relation)continue;let{syncedColumnId:h,...f}=u.relation;if(u.relation=f,!f.pageId&&t&&f.databaseId===e){f.databaseId=t;let b=h&&n.get(h);b&&(u.relation.syncedColumnId=b);for(let m of s)for(let g of m.cells[u.id]?.relations??[])g.rowId=r.get(g.rowId)??g.rowId}}let a=i.view?bs(i.view,n,void 0,r):void 0,l=new Map,c=i.views?.map(u=>{let h=q("v");return u.id&&l.set(u.id,h),bs(u,n,h,r)}),d=i.activeViewId?l.get(i.activeViewId):c?.[0]?.id,p=i.titleColumnId?n.get(i.titleColumnId):void 0;return{variant:i.variant,...i.title?{title:i.title}:{},...p?{titleColumnId:p}:{},columns:o,rows:s,...i.sort&&n.has(i.sort.columnId)?{sort:{columnId:n.get(i.sort.columnId),direction:i.sort.direction}}:{},...a?{view:a}:{},...c&&c.length>0?{views:c}:{},...d?{activeViewId:d}:{}}}function pt(i){return i.text??(i.runs?F(i.runs):"")}function be(i,e,t){if(t&&(i=t.context.row(t.row).cells[t.columnId]),!i)return"";if(e==="relation")return i.text??i.relations?.map(n=>n.label??n.rowId).join(", ")??"";if(e==="checkbox")return i.checked?"true":"";if(e==="multi-select")return(i.values??[]).join(", ");if(e==="files")return(i.files??[]).map(n=>n.name).join(", ");if(e==="people")return(i.people??[]).map(n=>n.label).join(", ");if(e==="progress"){let n=lo(pt(i));return n===null?"":String(n)}return e==="image"?ce(pt(i))??"":pt(i)}function Se(i,e,t){if(t&&(i=t.context.row(t.row).cells[t.columnId]),!i)return"";if(e==="formula")return ds(i)??i.text??"";if(e==="relation")return be(i,e);if(e==="checkbox")return i.checked?"✓":"";if(e==="multi-select")return(i.values??[]).join(" · ");if(e==="files")return(i.files??[]).map(n=>n.name).join(" · ");if(e==="people")return(i.people??[]).map(n=>n.label).join(" · ");if(e==="progress"){let n=lo(pt(i));return n===null?"":`${n}%`}return e==="image"?ce(pt(i))??"":pt(i)}function Sl(i,e){if(e==="formula"&&i.trim()&&Number.isFinite(Number(i)))return Number(i);if(e==="number"||e==="progress"){let t=Number.parseFloat(i);return Number.isFinite(t)?t:Number.NaN}if(e==="date"){let t=Date.parse(i);return Number.isFinite(t)?t:Number.NaN}return i.toLocaleLowerCase()}function Cs(i,e,t){if(t.length===0)return[...i];let n=new Map(e.map(s=>[s.id,s])),o=[];for(let s of t){let a=n.get(s.columnId);a&&o.push({column:a,direction:s.direction})}if(o.length===0)return[...i];let r=i.map((s,a)=>({row:s,index:a,keys:o.map(({column:l})=>{let c=be(s.cells[l.id],l.type);return c?l.type==="checkbox"?s.cells[l.id]?.checked?1:0:Sl(c,l.type):null})}));return r.sort((s,a)=>{for(let l=0;l<o.length;l+=1){let c=o[l],d=s.keys[l]??null,p=a.keys[l]??null;if(d===null&&p===null)continue;if(d===null)return 1;if(p===null)return-1;let u=0;if(typeof d=="number"&&typeof p=="number"?Number.isNaN(d)&&Number.isNaN(p)?u=0:Number.isNaN(d)?u=1:Number.isNaN(p)?u=-1:u=d-p:u=ks.compare(String(d),String(p)),u!==0)return c.direction==="desc"?-u:u}return s.index-a.index}),r.map(s=>s.row)}function ze(i){return i.sorts&&i.sorts.length>0?i.sorts:i.sort?[i.sort]:[]}function ki(i){return i.views&&i.views.length>0?i.views:i.view?[i.view]:[{id:"view-default",name:"Table",type:"table",filters:[],filter:{type:"group",op:"and",conditions:[]},columns:i.columns.map(e=>({id:e.id,width:e.width??Rn})),...i.sort?{sort:i.sort}:{}}]}function Ci(i,e=Dt(i)){let t=new Map(i.columns.map(a=>[a.id,a])),n=new Set(e.hiddenColumns??[]),o=ne(e.stats),r=[],s=new Set;for(let a of e.columns??[]){let l=t.get(a.id);if(!l||s.has(a.id))continue;s.add(a.id);let c=a.stat??o[a.id];r.push({column:l,width:a.width??l.width??Rn,hide:a.hide===!0||n.has(a.id),...c?{stat:c}:{}})}for(let a of i.columns){if(s.has(a.id))continue;let l=o[a.id];r.push({column:a,width:a.width??Rn,hide:n.has(a.id),...l?{stat:l}:{}})}return r}function Ti(i,e=Dt(i)){return Ci(i,e).filter(t=>!t.hide).map(t=>t.column)}function rn(i,e=Dt(i)){let t=i.titleColumnId??e.header?.titleColumnId;return(t?i.columns.find(n=>n.id===t):void 0)??Ti(i,e)[0]??i.columns[0]}function Dt(i){let e=ki(i);return e.find(t=>t.id===i.activeViewId)??e[0]}function Ts(i,e){let t=ze(e);return t.length>0?t:i.sort?[i.sort]:[]}function Ds(i,e){return e?e.project(i):i.columns.some(t=>t.type==="formula"||t.type==="relation")?new Ie().project(i):i}function Nn(i,e){return i=Ds(i,e),Cs(i.rows,i.columns,Ts(i,Dt(i)))}function ao(i,e){return i?e.type==="checkbox"?i.checked!==!0:e.type==="multi-select"?!i.values?.length:e.type==="files"?!i.files?.length:e.type==="people"?!i.people?.length:e.type==="progress"?lo(pt(i))===null:e.type==="image"?!ce(pt(i)):!pt(i):!0}function Ll(i){return(i.value??"").split(/[\n,]/u).map(e=>e.trim()).filter(Boolean)}function Rl(i,e,t){if(t.operator==="isEmpty")return ao(i.cells[e.id],e);if(t.operator==="isNotEmpty")return!ao(i.cells[e.id],e);let n=i.cells[e.id],o=be(n,e.type).trim(),r=(t.value??"").trim(),s=o.toLocaleLowerCase(),a=r.toLocaleLowerCase(),l=Ll(t).map(c=>c.toLocaleLowerCase());switch(e.type){case"checkbox":{let c=n?.checked===!0;return t.operator==="isChecked"?c:t.operator==="isUnchecked"?!c:t.operator==="is"?c===(r===""||a==="true"):t.operator==="isNot"?c!==(r===""||a==="true"):!0}case"formula":case"number":case"progress":{if(e.type==="formula"&&!["equal","notEqual","greaterThan","lessThan","greaterThanOrEqual","lessThanOrEqual"].includes(t.operator))break;let c=Number.parseFloat(o),d=e.type==="progress"&&r.endsWith("%")?r.slice(0,-1).trim():r,p=Number.parseFloat(d);if(!Number.isFinite(c)||!Number.isFinite(p))return t.operator==="notEqual";switch(t.operator){case"equal":return c===p;case"notEqual":return c!==p;case"greaterThan":return c>p;case"lessThan":return c<p;case"greaterThanOrEqual":return c>=p;case"lessThanOrEqual":return c<=p;default:break}break}case"date":{let c=Date.parse(o),d=Date.parse(r);if(!Number.isFinite(c)||!Number.isFinite(d))return!1;if(t.operator==="before")return c<d;if(t.operator==="after")return c>d;break}case"select":{if(t.operator==="isAnyOf")return l.includes(s);if(t.operator==="isNoneOf")return!l.includes(s);break}case"multi-select":{let c=(n?.values??[]).map(d=>d.toLocaleLowerCase());if(t.operator==="containsAny")return l.length===0||l.some(d=>c.includes(d));if(t.operator==="containsAll")return l.length===0||l.every(d=>c.includes(d));if(t.operator==="doesNotContainAny")return l.length===0||l.every(d=>!c.includes(d));if(t.operator==="doesNotContainAll")return l.length===0||!l.every(d=>c.includes(d));break}default:break}switch(t.operator){case"contains":return a===""||s.includes(a);case"doesNotContain":return a!==""&&!s.includes(a);case"startsWith":return s.startsWith(a);case"endsWith":return s.endsWith(a);case"is":return s===a;case"isNot":return s!==a;default:return!0}}function Es(i){return i.type!=="group"?!0:i.conditions.some(e=>Es(e))}function Is(i,e,t){if(e.type==="group"){let o=[];for(let r of e.conditions)r.type==="group"&&!Es(r)||r.type!=="group"&&!t.has(r.columnId)||o.push(Is(i,r,t));return o.length===0?!0:e.op==="or"?o.some(Boolean):o.every(Boolean)}let n=t.get(e.columnId);return n?Rl(i,n,e):!0}function ht(i){return i.filter?i.filter:{type:"group",op:i.filterMode==="or"?"or":"and",conditions:i.filters??[]}}function Di(i,e=Dt(i),t){i=Ds(i,t);let n=ht(e),o;if(n.conditions.length===0)o=[...i.rows];else{let r=new Map(i.columns.map(s=>[s.id,s]));o=i.rows.filter(s=>Is(s,n,r))}return Cs(o,i.columns,Ts(i,e))}function Ms(i,e,t,n){n&&(n.project(i),e=e.map(r=>n.row(r)));let o=t.trim().toLocaleLowerCase();return o?e.filter(r=>i.columns.some(s=>Se(r.cells[s.id],s.type).toLocaleLowerCase().includes(o))):[...e]}function Bl(i){return Number.isFinite(i)?Number.isInteger(i)?String(i):i.toLocaleString(void 0,{maximumFractionDigits:2}):""}function Fn(i,e,t,n){if(n&&(i=i.map(p=>n.row(p))),!t)return"";if(t==="count")return String(i.length);if(t==="countEmpty")return String(i.filter(p=>ao(p.cells[e.id],e)).length);if(t==="countNotEmpty")return String(i.filter(p=>!ao(p.cells[e.id],e)).length);let o=i.map(p=>be(p.cells[e.id],e.type).trim()).filter(Boolean);if(t==="countValues")return String(o.length);if(t==="countUnique")return String(new Set(o).size);let r=o.map(p=>Number.parseFloat(p)).filter(p=>Number.isFinite(p));if(t!=="sum"&&t!=="average"&&t!=="median"&&t!=="min"&&t!=="max"&&t!=="range"||r.length===0)return"";let s=e.type==="progress"?"%":"",a=p=>{let u=Bl(p);return u?`${u}${s}`:""};if(t==="sum")return a(r.reduce((p,u)=>p+u,0));if(t==="min"||t==="max"||t==="range"){let p=r[0]??0,u=p;for(let h=1;h<r.length;h+=1){let f=r[h];f<p&&(p=f),f>u&&(u=f)}return a(t==="min"?p:t==="max"?u:u-p)}if(t==="average")return a(r.reduce((p,u)=>p+u,0)/r.length);let l=r.slice().sort((p,u)=>p-u),c=Math.floor(l.length/2),d=l.length%2===0?((l[c-1]??0)+(l[c]??0))/2:l[c]??0;return a(d)}function xi(i,e){let t=e.groupProperties??[],n=new Map(t.map(l=>[l.key,l])),o=new Map(t.map((l,c)=>[l.key,c])),s=n.size>0?[...i].sort((l,c)=>{let d=o.get(l.key)??-1,p=o.get(c.key)??-1;return d<0&&p<0?0:d<0?1:p<0?-1:d-p}):i,a=ze(e).length>0;return s.filter(l=>!(e.hideEmptyGroups&&l.rows.length===0)).map(l=>{let c=n.get(l.key),d=l.rows;if(!a&&c?.manuallyCardSort?.length){let p=new Map(c.manuallyCardSort.map((u,h)=>[u,h]));d=[...d].sort((u,h)=>{let f=p.get(u.id),b=p.get(h.id);return f===void 0&&b===void 0?0:f===void 0?1:b===void 0?-1:f-b})}return{...l,rows:d,...c?.hide?{hidden:!0}:{},...c?.collapsed?{collapsed:!0}:{}}})}function Ss(i,e=Dt(i),t){return Ei(i,e,Di(i,e,t))}function Ei(i,e,t){let n=e.groupBy?i.columns.find(r=>r.id===e.groupBy):void 0;if(!n)return[{key:"all",label:"All rows",rows:t}];if(n.type==="checkbox")return xi([{key:"true",label:"Checked",rows:t.filter(r=>r.cells[n.id]?.checked===!0)},{key:"false",label:"Unchecked",rows:t.filter(r=>r.cells[n.id]?.checked!==!0)}],e);if(n.type==="select"||n.type==="multi-select"){let r=[...n.options??[]],s=new Set(r),a=new Map,l=[];for(let u of t){let h=u.cells[n.id];if(n.type==="multi-select"){let f=h?.values;if(!f||f.length===0){l.push(u);continue}let b=f.length>1?new Set:null;for(let m of f){if(b){if(b.has(m))continue;b.add(m)}let g=a.get(m);g||(g=[],a.set(m,g)),g.push(u)}}else{let f=h?.text;if(!f){l.push(u);continue}let b=a.get(f);b||(b=[],a.set(f,b)),b.push(u)}}let c=[...a.keys()].filter(u=>!s.has(u)).sort(),p=[...r,...c].map(u=>({key:u,label:u,rows:a.get(u)??[]}));return l.length>0&&p.push({key:"",label:"No value",rows:l}),xi(p,e)}let o=new Map;for(let r of t){let s=Se(r.cells[n.id],n.type),a=o.get(s)??[];a.push(r),o.set(s,a)}return xi([...o.entries()].sort(([r],[s])=>r===""?1:s===""?-1:ks.compare(r,s)).map(([r,s])=>({key:r,label:r||"No value",rows:s})),e)}var ml,yl,xl,Bn,An,Rn,Pn,Hn,Q,ks,$t=Z(()=>{"use strict";on();si();wt();ut();sn();ml=["text","number","progress","select","multi-select","date","checkbox","url","image","files","people","relation","formula"],yl=i=>typeof i=="string"&&ml.includes(i),xl=["contains","doesNotContain","startsWith","endsWith","is","isNot","isEmpty","isNotEmpty","equal","notEqual","greaterThan","lessThan","greaterThanOrEqual","lessThanOrEqual","before","after","isChecked","isUnchecked","isAnyOf","isNoneOf","containsAny","containsAll","doesNotContainAny","doesNotContainAll"],Bn=["count","countValues","countUnique","countEmpty","countNotEmpty","sum","average","median","min","max","range"],An={count:"Count all",countValues:"Count values",countUnique:"Count unique",countEmpty:"Count empty",countNotEmpty:"Count not empty",sum:"Sum",average:"Average",median:"Median",min:"Min",max:"Max",range:"Range"},Rn=180,Pn=100,Hn=480;Q=i=>typeof i=="object"&&i!==null&&!Array.isArray(i);ks=new Intl.Collator(void 0,{numeric:!0,sensitivity:"base"})});function Ii(i,e,t,n,o){Object.defineProperty(e,Ls,{value:{previous:new WeakRef(i),from:t,into:n,offset:o}})}function Rs(i,e){let t=e[Ls];return t?.previous.deref()===i?t:void 0}var Ls,Mi=Z(()=>{"use strict";Ls=Symbol.for("@nobita/core/blockMerge")});function Al(i){let e=As.get(i);return e||(e=Object.entries(i.cells).filter(([,t])=>t.colspan||t.rowspan),As.set(i,e)),e}function ft(i){let e=Bs.get(i);if(e)return e;let t={spans:[],slots:new Map},n=i.columns.length,o;for(let[r,s]of i.rows.entries()){let a=Al(s);if(a.length){o??=new Map(i.columns.map((l,c)=>[l.id,c]));for(let[l,c]of a){let d=o.get(l);if(d===void 0)continue;let p={rowStart:r,columnStart:d,rowEnd:Math.min(i.rows.length,r+(c.rowspan??1))-1,columnEnd:Math.min(n,d+(c.colspan??1))-1};t.spans.push(p);for(let u=r;u<=p.rowEnd;u++)for(let h=d;h<=p.columnEnd;h++)t.slots.set(u*n+h,p)}}}return Bs.set(i,t),t}function Pe(i,e,t){if(!(t<0||t>=i.columns.length))return ft(i).slots.get(e*i.columns.length+t)}function co(i,e){let t={...e},n;do{n=!1;for(let o of ft(i).spans)o.rowEnd<t.rowStart||o.rowStart>t.rowEnd||o.columnEnd<t.columnStart||o.columnStart>t.columnEnd||o.rowStart>=t.rowStart&&o.rowEnd<=t.rowEnd&&o.columnStart>=t.columnStart&&o.columnEnd<=t.columnEnd||(t.rowStart=Math.min(t.rowStart,o.rowStart),t.rowEnd=Math.max(t.rowEnd,o.rowEnd),t.columnStart=Math.min(t.columnStart,o.columnStart),t.columnEnd=Math.max(t.columnEnd,o.columnEnd),n=!0)}while(n);return t}function Et(i,e,t){let n={text:i.text};return i.runs&&(n.runs=i.runs),t>1&&(n.colspan=t),e>1&&(n.rowspan=e),n}function uo(i){let e=i.rows;return{set(t,n,o){let r=i.columns[n].id,s=e[t];!o?.text&&!o?.colspan&&!o?.rowspan&&(o=void 0),s.cells[r]!==o&&(e===i.rows&&(e=e.slice()),s===i.rows[t]&&(e[t]=s={...s,cells:ne(s.cells)}),o?s.cells[r]=o:delete s.cells[r])},result:()=>e===i.rows?i:{...i,rows:e}}}function cn(i,e){if(!i.rows[e.rowStart]||!i.rows[e.rowEnd]||!i.columns[e.columnStart]||!i.columns[e.columnEnd])return i;let t=uo(i);for(let n=e.rowStart;n<=e.rowEnd;n++)for(let o=e.columnStart;o<=e.columnEnd;o++){let r=Pe(i,n,o);if(!r)t.set(n,o);else if(n===Math.max(e.rowStart,r.rowStart)&&o===Math.max(e.columnStart,r.columnStart)){let s=r.rowEnd-r.rowStart+1,a=r.columnEnd-r.columnStart+1;i.rows[r.rowStart].cells[i.columns[r.columnStart].id]?.text&&t.set(r.rowStart,r.columnStart,Et({text:""},s,a))}}return t.result()}function Si(i,e){let{rowStart:t,rowEnd:n,columnStart:o,columnEnd:r}=co(i,e);if(!i.rows[t]||!i.rows[n]||!i.columns[o]||!i.columns[r]||t>n||o>r||t===n&&o===r)return i;let s=Pe(i,t,o);if(s&&s.rowStart===t&&s.rowEnd===n&&s.columnStart===o&&s.columnEnd===r)return i;let a=[],l=0;for(let u=t;u<=n;u++)for(let h=o;h<=r;h++){let f=i.rows[u].cells[i.columns[h].id];if(f?.text){if(l+=f.text.length+(a.length?1:0),l>Ut)return i;a.length&&a.push({text:`
`});for(let b of f.runs??[{text:f.text}])a.push(b)}}let c=z(a),d={text:F(c)};c.some(u=>u.marks)&&(d.runs=c);let p=uo(i);for(let u=t;u<=n;u++)for(let h=o;h<=r;h++)p.set(u,h,u===t&&h===o?Et(d,n-t+1,r-o+1):void 0);return p.result()}function Ps(i,e){let t=uo(i);for(let n of ft(i).spans){if(n.rowEnd<e.rowStart||n.rowStart>e.rowEnd||n.columnEnd<e.columnStart||n.columnStart>e.columnEnd)continue;let o=i.rows[n.rowStart].cells[i.columns[n.columnStart].id];t.set(n.rowStart,n.columnStart,Et(o,1,1))}return t.result()}function Li(i,e,t){let n=i.rows.findIndex(r=>r.id===e),o=i.columns.findIndex(r=>r.id===t);return Ps(i,{rowStart:n,rowEnd:n,columnStart:o,columnEnd:o})}function We(i,e,t){let{spans:n}=ft(i);if(!n.length)return e;let o=i[t],r=e[t],s=new Map(r.map((c,d)=>[c.id,d])),a=t==="rows",l=uo(e);for(let c of n){let{rowStart:d,columnStart:p}=c,u=i.rows[d].cells[i.columns[p].id],h=a?d:p,f=a?c.rowEnd:c.columnEnd,b=o.slice(h,f+1).flatMap(N=>{let V=s.get(N.id);return V===void 0?[]:[V]});if(!b.length)continue;let m=o.length===r.length,g=Math.min(...b),x=Math.max(...b),w=m&&x-g+1!==b.length,v=w?b[0]:g,C=x-v+1,D=a?C:c.rowEnd-d+1,k=a?c.columnEnd-p+1:C;m&&v!==b[0]&&l.set(a?b[0]:d,a?p:b[0]);let E=a?v:d,T=a?p:v,M=w?1:D,A=w?1:k;if((e.rows[E].cells[e.columns[T].id]!==u||(u.rowspan??1)!==M||(u.colspan??1)!==A)&&l.set(E,T,Et(u,M,A)),r.length>o.length&&x-v>=b.length)for(let N=v+1;N<x;N++)b.includes(N)||l.set(a?N:d,a?p:N)}return l.result()}var Ut,Bs,As,po=Z(()=>{"use strict";wt();ut();Ut=1e4,Bs=new WeakMap,As=new WeakMap});function qt(i){return i.some(e=>!!(e.marks&&(e.marks.bold||e.marks.italic||e.marks.underline||e.marks.strike||e.marks.code||e.marks.link||e.marks.highlight||e.marks.color||e.marks.mention||e.marks.page)))}function Pl(i){let e=i.some(n=>n.text.includes("\r"))?i.map(n=>n.text.includes("\r")?{...n,text:n.text.replace(/\r\n?/gu,`
`)}:n):i,t=z(e);return S(t)>Ut?X(t,0,Ut):t}function Hl(i,e){if(i.length!==e.length)return!1;for(let t=0;t<i.length;t+=1){let n=i[t],o=e[t];if(!n||!o||n.text!==o.text||!an(n.marks,o.marks))return!1}return!0}function it(i){return{id:i?.id??q("tc"),...i?.width!==void 0?{width:i.width}:{},...i?.backgroundColor?{backgroundColor:i.backgroundColor}:{}}}function Ye(i){return{id:i?.id??q("tr"),...i?.backgroundColor?{backgroundColor:i.backgroundColor}:{},cells:ne()}}function Xe(i={}){let e=Math.max(1,Math.min(ho,Math.floor(i.columns??3))),t=Math.max(1,Math.min(fo,Math.floor(i.rows??3)));return{columns:Array.from({length:e},()=>it()),rows:Array.from({length:t},()=>Ye())}}function Nl(i){if(i.runs!==void 0){let e=nt(i.runs),t=S(e)>Ut?X(e,0,Ut):e;if(t.length>0){let n=F(t);return qt(t)?{text:n,runs:t}:{text:n}}}return{text:Hs(i.text)}}function bo(i){if(!On(i))return Xe();let e=new Set,t=[];if(Array.isArray(i.columns))for(let a of i.columns.slice(0,ho)){if(!On(a))continue;let l=typeof a.id=="string"&&a.id.length>0?a.id:"",c=l&&!e.has(l)?l:q("tc");e.add(c);let d=typeof a.width=="number"&&Number.isFinite(a.width)?Math.max(60,Math.min(240,a.width)):void 0,p=typeof a.backgroundColor=="string"&&a.backgroundColor?a.backgroundColor.slice(0,40):void 0;t.push({id:c,...d!==void 0?{width:d}:{},...p?{backgroundColor:p}:{}})}t.length===0&&t.push(it(),it(),it());let n=new Set,o=[],r=new Array(t.length).fill(0),s=(a,l)=>typeof a=="number"&&Number.isInteger(a)&&a>1?Math.min(a,l):1;if(Array.isArray(i.rows)){let a=i.rows.slice(0,fo).filter(On);for(let l of a){let c=typeof l.id=="string"&&l.id.length>0?l.id:"",d=c&&!n.has(c)?c:q("tr");n.add(d);let p=ne();if(On(l.cells))for(let[h,f]of t.entries()){if(r[h]>o.length)continue;let b=l.cells[f.id];if(!On(b))continue;let m=Nl(b),g=s(b.rowspan,a.length-o.length),x=s(b.colspan,t.length-h);for(let w=1;w<x;w++)if(r[h+w]>o.length){x=w;break}g>1||x>1?(p[f.id]=Et(m,g,x),r.fill(o.length+g,h,h+x)):m.text&&(p[f.id]=m)}let u=typeof l.backgroundColor=="string"&&l.backgroundColor?l.backgroundColor.slice(0,40):void 0;o.push({id:d,...u?{backgroundColor:u}:{},cells:p})}}return o.length===0&&o.push(Ye(),Ye(),Ye()),{columns:t,rows:o}}function go(i,e){let t=i?.cells[e];return t?t.text??(t.runs?F(t.runs):""):""}function Ri(i){let e=i.text??(i.runs?F(i.runs):"");return i.runs&&i.runs.length>0?{...i,text:e,runs:Ge(i.runs)}:{...i,text:e}}function Bi(i){let e=new Map,t=i.columns.map(o=>{let r=q("tc");return e.set(o.id,r),{...o,id:r}}),n=i.rows.map(o=>{let r=ne();for(let[s,a]of Object.entries(o.cells)){let l=e.get(s);l&&(a.text||a.colspan||a.rowspan||a.runs?.length)&&(r[l]=Ri(a))}return{id:q("tr"),...o.backgroundColor?{backgroundColor:o.backgroundColor}:{},cells:r}});return{columns:t,rows:n}}function Fl(i,e,t){if(!ft(i).spans.length)return[e,t];let n=i.rows.findIndex(s=>s.id===e),o=i.columns.findIndex(s=>s.id===t),r=n>=0&&o>=0?Pe(i,n,o):void 0;return r?[i.rows[r.rowStart].id,i.columns[r.columnStart].id]:[e,t]}function Ol(i,e,t,n){let o=Hs(n),r=e[t];return(r?.text??"")===o&&!r?.runs||(e===i&&(e=ne(e)),o||r?.rowspan||r?.colspan?e[t]=Et({text:o},r?.rowspan??1,r?.colspan??1):delete e[t]),e}function Ai(i,e,t,n){let o=i.rows;for(let[r,s]of n.entries()){let a=e+r,l=o[a];if(!l)continue;let c=l.cells;for(let[d,p]of s.entries()){let u=i.columns[t+d],h=t+d,f=u&&Pe(i,a,h);u&&(!f||f.rowStart===a&&f.columnStart===h)&&(c=Ol(l.cells,c,u.id,p))}c!==l.cells&&(o===i.rows&&(o=o.slice()),o[a]={...l,cells:c})}return o===i.rows?i:{...i,rows:o}}function Pi(i,e,t,n){[e,t]=Fl(i,e,t);let o=i.rows.find(d=>d.id===e);if(!o)return i;let r=Pl(n),s=F(r),a=o.cells[t];if(!s&&!a?.colspan&&!a?.rowspan)return a?{...i,rows:i.rows.map(d=>{if(d.id!==e)return d;let p=ne(d.cells);return delete p[t],{...d,cells:p}})}:i;let l=qt(r);if(a&&a.text===s&&(l?a.runs&&Hl(a.runs,r):!a.runs))return i;let c=l?{text:s,runs:r}:{text:s};return{...i,rows:i.rows.map(d=>d.id!==e?d:{...d,cells:{...d.cells,[t]:Et(c,a?.rowspan??1,a?.colspan??1)}})}}function Vn(i,e=null,t="after"){if(i.rows.length>=fo)return{data:i,rowId:""};let n=Ye(),o=e?i.rows.findIndex(a=>a.id===e):i.rows.length-1,r=o<0?i.rows.length:t==="before"?o:o+1,s=i.rows.slice();return s.splice(r,0,n),{data:We(i,{...i,rows:s},"rows"),rowId:n.id}}function Hi(i,e){return i.rows.length<=1?i:We(i,{...i,rows:i.rows.filter(t=>t.id!==e)},"rows")}function $n(i,e=null,t="after"){if(i.columns.length>=ho)return{data:i,columnId:""};let n=it(),o=e?i.columns.findIndex(a=>a.id===e):i.columns.length-1,r=o<0?i.columns.length:t==="before"?o:o+1,s=i.columns.slice();return s.splice(r,0,n),{data:We(i,{...i,columns:s},"columns"),columnId:n.id}}function Ni(i,e){return i.columns.length<=1?i:We(i,{columns:i.columns.filter(t=>t.id!==e),rows:i.rows.map(t=>{let n=ne(t.cells);return delete n[e],{...t,cells:n}})},"columns")}function mo(i,e,t){let n=Math.max(60,Math.min(240,Math.round(t)));return{...i,columns:i.columns.map(o=>o.id===e?{...o,width:n}:o)}}function It(i){return i===""?'""':/[\t\n\r"]/u.test(i)?`"${i.replace(/"/gu,'""')}"`:i}function Fi(i){return i.rows.map(t=>i.columns.map(n=>go(t,n.id)).map(It).join("	")).join(`
`)}function Oi(i,e){if(i.rows.length>=fo)return{data:i,rowId:e};let t=i.rows.findIndex(s=>s.id===e),n=i.rows[t];if(!n)return{data:i,rowId:e};let o={id:q("tr"),...n.backgroundColor?{backgroundColor:n.backgroundColor}:{},cells:Object.fromEntries(Object.entries(n.cells).map(([s,a])=>[s,Ri(a)]))},r=i.rows.slice();return r.splice(t+1,0,o),{data:We(i,{...i,rows:r},"rows"),rowId:o.id}}function Vi(i,e){if(i.columns.length>=ho)return{data:i,columnId:e};let t=i.columns.findIndex(s=>s.id===e),n=i.columns[t];if(!n)return{data:i,columnId:e};let o={...n.width!==void 0?{width:n.width}:{},...n.backgroundColor?{backgroundColor:n.backgroundColor}:{},id:q("tc")},r=i.columns.slice();return r.splice(t+1,0,o),{data:We(i,{columns:r,rows:i.rows.map(s=>{let a=s.cells[n.id];return a?{...s,cells:{...s.cells,[o.id]:Ri(a)}}:s})},"columns"),columnId:o.id}}function $i(i,e,t){let n=i.rows.findIndex(a=>a.id===e),o=n+t;if(n<0||o<0||o>=i.rows.length)return i;let r=i.rows.slice(),[s]=r.splice(n,1);return s?(r.splice(o,0,s),We(i,{...i,rows:r},"rows")):i}function zi(i,e,t){let n=i.columns.findIndex(a=>a.id===e),o=n+t;if(n<0||o<0||o>=i.columns.length)return i;let r=i.columns.slice(),[s]=r.splice(n,1);return s?(r.splice(o,0,s),We(i,{...i,columns:r},"columns")):i}function Ns(i,e,t,n){if(e===t)return null;let o=i.findIndex(d=>d.id===e),r=i.findIndex(d=>d.id===t);if(o<0||r<0)return null;let s=o<r?r-1:r,a=n==="before"?s:s+1;if(a===o)return null;let l=i.slice(),[c]=l.splice(o,1);return c?(l.splice(a,0,c),l):null}function Ui(i,e,t,n="before"){let o=Ns(i.rows,e,t,n);return o?We(i,{...i,rows:o},"rows"):i}function qi(i,e,t,n="before"){let o=Ns(i.columns,e,t,n);return o?We(i,{...i,columns:o},"columns"):i}function Ki(i,e){let t=i.rows.findIndex(n=>n.id===e);return cn(i,{rowStart:t,rowEnd:t,columnStart:0,columnEnd:i.columns.length-1})}function ji(i,e){let t=i.columns.findIndex(n=>n.id===e);return cn(i,{rowStart:0,rowEnd:i.rows.length-1,columnStart:t,columnEnd:t})}function yo(i,e,t){return{...i,rows:i.rows.map(n=>{if(n.id!==e)return n;let o={...n};return t?o.backgroundColor=t:delete o.backgroundColor,o})}}function _i(i,e,t){return{...i,columns:i.columns.map(n=>{if(n.id!==e)return n;let o={...n};return t?o.backgroundColor=t:delete o.backgroundColor,o})}}var On,ho,fo,Hs,dn=Z(()=>{"use strict";po();wt();ut();On=i=>typeof i=="object"&&i!==null&&!Array.isArray(i),ho=100,fo=1e3,Hs=i=>typeof i=="string"?i.replace(/\r\n?/gu,`
`).slice(0,Ut):""});function H(i,e){let t=e?.text===void 0?[]:typeof e.text=="string"?z([{text:e.text}]):z(e.text);return{id:e?.id??q(),type:i,text:t,props:e?.props?{...e.props}:Fs(i),children:e?.children??[]}}function Fs(i){switch(i){case"heading":return{level:1};case"todo":return{checked:!1};case"code":return{language:"ts"};case"callout":return{tone:"info"};case"database":return{database:ot({variant:"database"})};case"table":return{table:Xe()};default:return{}}}function St(i){return{version:1,id:i?.id??ri(),title:i?.title??"",...i?.icon?{icon:i.icon}:{},blocks:i?.blocks??[H("paragraph")]}}function B(i,e){for(let t of i){if(t.id===e)return t;let n=B(t.children,e);if(n)return n}return null}function de(i,e,t=null,n=0){for(let o=0;o<i.length;o+=1){let r=i[o];if(!r)continue;if(r.id===e)return{block:r,parent:t,siblings:i,index:o,depth:n};let s=de(r.children,e,r,n+1);if(s)return s}return null}function Gi(i,e){for(let t of i){if(t.id===e)return[t];let n=Gi(t.children,e);if(n.length>0)return[t,...n]}return[]}function Wi(i,e,t=null,n=0){for(let o of i)e(o,t,n),Wi(o.children,e,o,n+1)}function Ue(i){let e=[];return Wi(i,t=>e.push(t)),e}function Yi(i,e,t){for(let n=0;n<i.length;n+=1){let o=i[n];if(o.id===e){let r=t(o);if(r===o)return i;let s=i.slice();return s[n]=r,s}if(o.children.length>0){let r=Yi(o.children,e,t);if(r!==o.children){let s=i.slice();return s[n]={...o,children:r},s}}}return i}function ue(i,e,t){let n=Yi(i.blocks,e,t);return n===i.blocks?i:{...i,blocks:n}}function Os(i,e,t){return ue(i,e,n=>({...n,text:z(t)}))}function Mt(i,e,t){if(e===null){let n=t(i);return n?{blocks:n,changed:!0}:{blocks:i,changed:!1}}for(let n=0;n<i.length;n+=1){let o=i[n];if(o.id===e){let r=t(o.children);if(!r)return{blocks:i,changed:!1};let s=i.slice();return s[n]={...o,children:r},{blocks:s,changed:!0}}if(o.children.length>0){let r=Mt(o.children,e,t);if(r.changed){let s=i.slice();return s[n]={...o,children:r.blocks},{blocks:s,changed:!0}}}}return{blocks:i,changed:!1}}function rt(i,e,t){if(t.length===0)return i;if(e===null)return{...i,blocks:[...t,...i.blocks]};let n=de(i.blocks,e);if(!n)return i;let o=Mt(i.blocks,n.parent?.id??null,r=>{let s=r.findIndex(l=>l.id===e);if(s<0)return null;let a=r.slice();return a.splice(s+1,0,...t),a});return o.changed?{...i,blocks:o.blocks}:i}function Vs(i,e,t){if(e===null)return{...i,blocks:[...i.blocks,t]};let n=Mt(i.blocks,e,o=>[...o,t]);return n.changed?{...i,blocks:n.blocks}:i}function Xi(i,e){return Ji(i,e).doc}function Ji(i,e){let t=de(i.blocks,e);if(!t)return{doc:i,block:null};let n=t.parent?.id??null,o=Mt(i.blocks,n,r=>{let s=r.findIndex(l=>l.id===e);if(s<0)return null;let a=r.slice();return a.splice(s,1),a});return{doc:o.changed?{...i,blocks:o.blocks}:i,block:t.block}}function He(i,e,t,n){let o=de(i.blocks,e);if(!o)return i;if(n==="child"){let a=Mt(i.blocks,e,l=>[...l,t]);return a.changed?{...i,blocks:a.blocks}:i}let r=o.parent?.id??null,s=Mt(i.blocks,r,a=>{let l=a.findIndex(d=>d.id===e);if(l<0)return null;let c=a.slice();return c.splice(n==="before"?l:l+1,0,t),c});return s.changed?{...i,blocks:s.blocks}:i}function un(i,e,t,n){if(e===t||!de(i.blocks,e)||Gi(i.blocks,t).some(s=>s.id===e))return i;let r=Ji(i,e);return r.block?He(r.doc,t,r.block,n):i}function zn(i,e){let t=de(i.blocks,e);if(!t||t.index===0)return i;let n=t.siblings[t.index-1];return n?un(i,e,n.id,"child"):i}function pn(i,e){let t=de(i.blocks,e);return!t||!t.parent?i:un(i,e,t.parent.id,"after")}function Qi(i,e,t,n){let o=B(i.blocks,e);if(!o){let h=H("paragraph");return{doc:Vs(i,null,h),newBlock:h,caretOffset:0}}let r=S(o.text),s=Math.max(0,Math.min(t,r)),a=X(o.text,0,s),l=X(o.text,s,r),c=o.type,d=c==="todo"?{...o.props,checked:!1}:c==="numbered"?{...o.props}:{...o.props},p={id:n??q(),type:c,text:l,props:d,children:[]},u=Os(i,e,a);return u=rt(u,e,[p]),s<r&&Ii(i,u,e,p.id,s),{doc:u,newBlock:p,caretOffset:0}}function Zi(i,e){let t=de(i.blocks,e);if(!t||t.index===0)return null;let n=t.siblings[t.index-1];return n?{doc:$s(i,n,t.block),caretBlockId:n.id,caretOffset:S(n.text)}:null}function er(i,e){let t=de(i.blocks,e);if(!t)return null;let n=t.siblings[t.index+1];return n?$s(i,t.block,n):null}function $s(i,e,t){let n=ue(i,e.id,r=>({...r,text:z([...r.text,...t.text]),children:[...r.children,...t.children]})),o=Xi(n,t.id);return Ii(i,o,t.id,e.id),o}function qe(i){let e=q();return{id:e,type:i.type,text:i.text.map(t=>({text:t.text,...t.marks?{marks:{...t.marks}}:{}})),props:{...i.props,...i.props.data!==void 0&&{data:structuredClone(i.props.data)},...i.props.database?{database:ws(i.props.database,i.id,e)}:{},...i.props.table?{table:Bi(i.props.table)}:{}},children:i.children.map(qe)}}function tr(i,e){if(e.size===0||i.length===0)return i;let t=!1,n=[];for(let o of i){if(e.has(o.id)){t=!0;continue}if(o.children.length>0){let r=tr(o.children,e);if(r!==o.children){t=!0,n.push({...o,children:r});continue}}n.push(o)}return t?n:i}function bt(i,e){if(e.size===0)return[];let t=[],n=o=>{for(let r of o)e.has(r.id)?t.push(r):r.children.length>0&&n(r.children)};return n(i),t}function Lt(i,e){if(e.size===0)return{doc:i,focusBlockId:i.blocks[0]?.id??""};let t=tr(i.blocks,e);if(t===i.blocks)return{doc:i,focusBlockId:i.blocks[0]?.id??""};if(t.length===0){let r=H("paragraph");return{doc:{...i,blocks:[r]},focusBlockId:r.id}}let n=Ue(i.blocks),o=n[n.findIndex(r=>e.has(r.id))-1]?.id??t[0].id;return{doc:{...i,blocks:t},focusBlockId:o}}function nr(i,e){let t=bt(i.blocks,e);if(t.length===0)return{doc:i,duplicatedIds:[]};let n=t.map(qe);return{doc:rt(i,t[t.length-1].id,n),duplicatedIds:n.map(r=>r.id)}}function or(i,e,t,n){let o=bt(i.blocks,e);if(o.length===0||o.some(c=>B([c],t)!==null)||!de(i.blocks,t))return i;let r=new Set(o.map(c=>c.id)),s=tr(i.blocks,r),a=de(s,t);if(!a)return i;let l=n==="child"?Mt(s,t,c=>[...c,...o]):Mt(s,a.parent?.id??null,c=>{let d=c.findIndex(u=>u.id===t);if(d<0)return null;let p=c.slice();return p.splice(n==="before"?d:d+1,0,...o),p});return l.changed?{...i,blocks:l.blocks}:i}var Kt=Z(()=>{"use strict";Mi();wt();$t();dn();ut()});function hn(i,e){return i?.cells[e]?.relations??[]}function ir(i,e,t,n){return!i||i.databaseId===e&&(!i.pageId||i.pageId===n)&&(!i.syncedColumnId||i.syncedColumnId===t)}function zs(i,e){return i?.databaseId===e.databaseId&&i.pageId===e.pageId&&i.syncedColumnId===e.syncedColumnId}function rr(i,e,t){let n=[],o=(r,s,a)=>{if(!r)return;let l=r.columns.filter(d=>d.type==="relation"&&d.relation?.syncedColumnId);if(!l.length)return;let c=new Map(s?.rows.map(d=>[d.id,d]));for(let d of l){let p=d.relation,u=s?.columns.find(f=>f.id===d.id)?.relation,h=zs(u,p);for(let f of r.rows){let b=hn(f,d.id);if(!b.length)continue;let m=h?hn(c.get(f.id),d.id):void 0;if(m===b)continue;let g=new Set(m?.map(x=>x.rowId));for(let x of b)g.has(x.rowId)||n.push({sourceId:i,sourceRowId:f.id,columnId:d.id,target:p,targetRowId:x.rowId,linked:a})}}};return o(e,t,!1),o(t,e,!0),n}function Un(i,e){return i.map(t=>{if(!t.cells[e])return t;let n=ne(t.cells);return delete n[e],{...t,cells:n}})}function sr(i,e,t,n){let o=new Map;n&&o.set(e,n);let r=n?rr(e,t,n).filter(a=>!a.target.pageId):[],s=t.columns!==n?.columns;if(r.length||s){let a=Vt(i.blocks),l=new WeakSet,c=new WeakMap,d=(f,b)=>{let m=c.get(f);if(m===void 0)return c.set(f,null),f.findIndex(g=>g.id===b);if(m===null){m=new Map;for(let g=0;g<f.length;g++)m.set(f[g].id,g);c.set(f,m)}return m.get(b)??-1},p=(f,b,m,g,x)=>{let w=o.get(f)??a.get(f);if(!w)return;let v=w.columns.find(A=>A.id===m);if(v?.type!=="relation")return;let C=w.rows;l.has(C)||(C=C.slice(),l.add(C),o.set(f,{...w,rows:C}));let D=d(C,b);if(D<0)return;let k=C[D],E=hn(k,m),T=x&&v.relation?.limit===1?[]:E.filter(A=>A.rowId!==g);x&&T.push({rowId:g});let M=ne(k.cells);T.length?M[m]={relations:T}:delete M[m],C[D]={...k,cells:M}},u=(f,b,m)=>{let g=o.get(f.databaseId)??a.get(f.databaseId),x=g?.columns.find(v=>v.id===f.syncedColumnId);if(!g||x?.type!=="relation")return;let w=x.relation;if(ir(w,e,b)){if(!n||m!==void 0&&!!w?.syncedColumnId!==m){let{syncedColumnId:v,...C}=w??{databaseId:e},D=m?{...C,syncedColumnId:b}:C;o.set(f.databaseId,{...g,rows:n?g.rows:Un(g.rows,x.id),columns:g.columns.map(k=>k===x?{...k,relation:D}:k)})}return{target:g,reverse:x}}},h=({target:f,sourceRowId:b,columnId:m,targetRowId:g,linked:x})=>{let{databaseId:w,syncedColumnId:v}=f,C=u(f,m,x||void 0);if(!(!C||!v)){if(x&&C.reverse.relation?.limit===1){let D=(k,E,T)=>hn(k.rows[d(k.rows,E)],T);if(!D(o.get(e),b,m).some(k=>k.rowId===g))return;for(let k of D(C.target,g,v))k.rowId!==b&&p(e,k.rowId,m,g,!1)}p(w,g,v,b,x)}};for(let f of r)f.linked||h(f);if(s){let f=(b,m,g)=>{for(let x of b.columns){let w=x.relation;if(w?.syncedColumnId&&!w.pageId&&!zs(m?.columns.find(v=>v.id===x.id)?.relation,w)){let v=u(w,x.id,g);if(!g||!v)continue;let C=new Map(b.rows.map(k=>[k.id,new Set(hn(k,x.id).map(E=>E.rowId))])),D=v.target.rows;for(let k of l.has(D)?D.slice():D)for(let E of hn(k,w.syncedColumnId)){let T=C.get(E.rowId);!T||T.has(k.id)||(w.limit&&T.size?p(w.databaseId,k.id,w.syncedColumnId,E.rowId,!1):(p(e,E.rowId,x.id,k.id,!0),T.add(k.id)))}}}};f(t,n,!1),n&&f(n,t,!0)}for(let f of r)f.linked&&h(f)}for(let[a,l]of o)i=ue(i,a,c=>({...c,props:{...c.props,database:l}}));return i}var Us=Z(()=>{"use strict";wt();on();Kt()});function Vl(i,e,t={}){let n={};switch(e.align&&(n.align=e.align),i){case"heading":n.level=t.level??e.level??1;break;case"todo":n.checked=t.checked??!1;break;case"code":n.language=t.language??e.language??"ts";break;case"callout":n.tone=t.tone??e.tone??"info";break;case"image":{let o=t.src??e.src,r=t.alt??e.alt,s=t.caption??e.caption;o&&(n.src=o),r&&(n.alt=r),s&&(n.caption=s);break}case"database":n.database=t.database??e.database??ot({variant:"database"});break;case"table":n.table=t.table??e.table??Xe();break;case"page":{let o=t.pageId??e.pageId,r=t.pageTitle??e.pageTitle,s=t.pageIcon??e.pageIcon;o&&(n.pageId=o),r&&(n.pageTitle=r),s&&(n.pageIcon=s);break}default:if(ve(i)){let o=t.data===void 0?e.data:t.data;o!==void 0&&(n.data=o)}break}return n}function st(i,e,t,n={}){return ue(i,e,o=>{if(o.type===t&&(t!=="heading"||(n.level??o.props.level)===o.props.level)&&Object.keys(n).length===0)return o;let r=t==="code"?z(o.text.map(s=>({text:s.text}))):t==="divider"||t==="image"||t==="database"||t==="page"||t==="table"?[]:o.text;return{...o,type:t,text:r,props:Vl(t,o.props,n)}})}function ar(i,e){return ue(i,e,t=>({...t,props:{...t.props,checked:!t.props.checked}}))}function xo(i,e,t){return ue(i,e,n=>{let o={...n.props};return t?o.align=t:delete o.align,{...n,props:o}})}function lr(i,e,t){return ue(i,e,n=>{let o={...n.props};return t==="info"?delete o.tone:o.tone=t,{...n,props:o}})}function cr(i,e,t){return ue(i,e,n=>({...n,props:{...n.props,language:t}}))}function dr(i,e,t){return ue(i,e,n=>({...n,props:{...n.props,...t}}))}var qn,qs=Z(()=>{"use strict";Kt();$t();dn();ut();Dn();qn=[{type:"paragraph",label:"Text"},{type:"heading",level:1,label:"Heading 1"},{type:"heading",level:2,label:"Heading 2"},{type:"heading",level:3,label:"Heading 3"},{type:"heading",level:4,label:"Heading 4"},{type:"heading",level:5,label:"Heading 5"},{type:"heading",level:6,label:"Heading 6"},{type:"bulleted",label:"Bulleted List"},{type:"numbered",label:"Numbered List"},{type:"todo",label:"To-do List"},{type:"quote",label:"Quote"},{type:"callout",label:"Callout"},{type:"code",label:"Code Block"},{type:"divider",label:"Divider"}]});function ur(i,e){return i===e?!0:!i||!e?!1:i.blockId===e.blockId&&i.offset===e.offset}function vo(i,e){return i===e?!0:!i||!e?!1:ur(i.anchor,e.anchor)&&ur(i.focus,e.focus)}var $l,zl,Kn,Ks=Z(()=>{"use strict";Kt();$l=200,zl=700,Kn=class{#e;#n=null;#o=[];#i=[];#t=new Set;#r=new Set;#h;#l;#d=null;#c=!1;constructor(e,t={}){this.#e=e,this.#h=t.historyLimit??$l,this.#l=t.mergeWindowMs??zl}get doc(){return this.#e}get selection(){return this.#n}#s=null;setHistoryAdapter(e){this.#s=e,this.#o=[],this.#i=[],this.#d=null}applyRemote(e,t,n="remote",o){let r=o===void 0?this.selection:o;if(o===void 0&&r&&t){let s=t(r.anchor),a=t(r.focus);r=s&&a?{anchor:s,focus:a}:null}this.update(()=>e,{source:n,history:!1,selection:r})}get canUndo(){return this.#s?!!this.#s.undo&&(this.#s.canUndo??!0):this.#o.length>0}get canRedo(){return this.#s?!!this.#s.redo&&(this.#s.canRedo??!0):this.#i.length>0}subscribe(e){return this.#t.add(e),()=>this.#t.delete(e)}subscribeSelection(e){return this.#r.add(e),()=>this.#r.delete(e)}setSelection(e){if(!vo(this.#n,e)){this.#n=e;for(let t of this.#r)t(e)}}replaceDoc(e,t={}){if(e===this.#e)return;if(this.#s&&this.#e.id!==e.id)throw new Error("Disconnect collaboration before changing document IDs");let n=this.#e,o=this.#n;this.#e=e,this.#n=null,this.#d=null,!this.#s&&t.history&&n!==e?(this.#o.push({before:n,after:e,selectionBefore:null,selectionAfter:null,time:Date.now()}),this.#u(),this.#i=[]):(this.#o=[],this.#i=[]),this.#p({doc:e,previous:n,previousSelection:o,selection:null,source:"replace"})}update(e,t={}){if(this.#c)return this.#e;let n=this.#e,o=e(n);if(o===n)return t.selection!==void 0&&this.setSelection(t.selection),n;let r=this.#n,s=t.selection===void 0?this.#n:t.selection,a=Date.now();if(!this.#s&&t.history!==!1){let l=t.mergeKey,c=this.#o[this.#o.length-1];if(l!==void 0&&c!==void 0&&c===this.#d&&c.mergeKey===l&&a-c.time<=this.#l&&this.#i.length===0)c.after=o,c.selectionAfter=s,c.time=a;else{let p={before:t.undoBase?.doc??n,after:o,selectionBefore:t.undoBase?t.undoBase.selection:r,selectionAfter:s,time:a,...l?{mergeKey:l}:{}};this.#o.push(p),this.#d=p,this.#u(),this.#i=[]}}else this.#d=null;return this.#e=o,t.selection!==void 0&&(this.#n=s),this.#p({doc:o,previous:n,previousSelection:r,selection:this.#n,source:t.source??"update"}),o}undo(){if(this.#s)return this.canUndo&&(this.#s.undo?.()??!1);let e=this.#o.pop();if(!e)return!1;this.#i.push(e),this.#d=null;let t=this.#e;return this.#e=e.before,this.#n=e.selectionBefore,this.#p({doc:e.before,previous:t,selection:this.#n,source:"undo"}),!0}redo(){if(this.#s)return this.canRedo&&(this.#s.redo?.()??!1);let e=this.#i.pop();if(!e)return!1;this.#o.push(e),this.#d=null;let t=this.#e;return this.#e=e.after,this.#n=e.selectionAfter,this.#p({doc:e.after,previous:t,selection:this.#n,source:"redo"}),!0}hasBlock(e){return B(this.#e.blocks,e)!==null}destroy(){this.#c=!0,this.#t.clear(),this.#r.clear()}#u(){for(;this.#o.length>this.#h;)this.#o.shift()}#p(e){for(let t of this.#t)t(e)}}});function js(i,e){return{text:i.text,marks:{...i.marks??{},...e}}}function pr(i,e,t){let n=t;for(;n<i.length;){let o=i.indexOf(e,n);if(o<0)return-1;let r=o>0&&i[o-1]==="`",s=i[o+e.length]==="`";if(!r&&!s)return o;n=o+1}return-1}function Xs(i){return i.length>=2&&i.startsWith(" ")&&i.endsWith(" ")&&/[^ ]/u.test(i)?i.slice(1,-1):i}function ql(i,e){if(i[e]!=="[")return null;let t=e+1;for(;t<i.length;){let c=i[t];if(c==="\\"&&t+1<i.length){t+=2;continue}if(c==="]")break;t+=1}if(i[t]!=="]"||i[t+1]!=="(")return null;let n=i.slice(e+1,t),o=t+2,r=o,s=0;for(;o<i.length;){let c=i[o];if(c==="\\"&&o+1<i.length){o+=2;continue}if(/\s/u.test(c??""))break;if(c==="("){s+=1,o+=1;continue}if(c===")"){if(s===0)break;s-=1,o+=1;continue}o+=1}if(s!==0||o===r)return null;let a=i.slice(r,o);if(i[o]===")")return{rawLabel:n,href:a,length:o+1-e};let l=/^\s+"[^"]*"\)/u.exec(i.slice(o));return l?{rawLabel:n,href:a,length:o+l[0].length-e}:null}function Kl(i){let e=0;for(let t of i)if(t==="(")e+=1;else if(t===")"){if(e===0)return!1;e-=1}return e===0}function jl(i,e){let t=Kl(i)?i:i.replace(/\(/gu,"%28").replace(/\)/gu,"%29");return e&&(t=t.replace(/\|/gu,"\\|")),t}function hr(i,e){if(!i)return[];let t=[],n="",o=()=>{n&&(t.push({text:n}),n="")},r=l=>i[l]==="_"&&/[\p{L}\p{N}_]/u.test(i[l-1]??"")&&/[\p{L}\p{N}_]/u.test(i[l+1]??""),s=(l,c)=>{let d=c;for(;d<i.length;){let p=i[d];if(p==="\\"&&d+1<i.length){d+=2;continue}if(p==="`"){let u="`";for(;i[d+u.length]==="`";)u+="`";let h=pr(i,u,d+u.length);if(h>=0){d=h+u.length;continue}d+=u.length;continue}if(i.startsWith(l,d)&&!r(d+l.length-1))return d;d+=1}return-1},a=0;for(;a<i.length;){let l=i[a];if(!l)break;if(l==="\\"&&a+1<i.length){let c=i[a+1];if(c&&Ul.has(c)){n+=c,a+=2;continue}}if(l==="`"){let c="`";for(;i[a+c.length]==="`";)c+="`";let d=pr(i,c,a+c.length);if(d>a){o();let p=Xs(i.slice(a+c.length,d));t.push({text:p,marks:{code:!0}}),a=d+c.length;continue}n+=c,a+=c.length;continue}if(e&&l==="["){let c=ql(i,a);if(c){o();for(let d of hr(c.rawLabel,!1))t.push(js(d,{link:c.href}));a+=c.length;continue}}if((l==="*"||l==="_"||l==="~")&&!r(a)){let c=[l.repeat(3),l.repeat(2),l].find(d=>i.startsWith(d,a));if(c&&(l!=="~"||c.length===2)){let d=a+c.length,p=s(c,d);if(p>d&&(c.length!==1||i[p+1]!==l)){let u=i.slice(d,p);if(u.trim()){o();let h=l==="~"?{strike:!0}:c.length===3?{bold:!0,italic:!0}:c.length===2?{bold:!0}:{italic:!0};for(let f of hr(u,e))t.push(js(f,h));a=p+c.length;continue}}}}n+=l,a+=1}return o(),z(t)}function Rt(i){return hr(i,!0)}function fr(i){let e=i.trim().replace(/^\|/u,"").replace(/\|$/u,""),t="\0PIPE\0";return e.replace(/\\\|/gu,t).split("|").map(n=>n.trim().replaceAll(t,"|"))}function _l(i){let e="",t=0;for(;t<i.length;){if(i[t]!=="\\"){e+=i[t],t+=1;continue}let n=t;for(;i[n]==="\\";)n+=1;let o=n-t,r=i[n],s=Math.floor(o/2);e+="\\".repeat(s*2),o%2===1&&(r==="<"||r===">")?(e+=r==="<"?Js:Qs,t=n+1):(o%2===1&&(e+="\\"),t=n)}return e}function _s(i){let e=[],t="",n=0;for(;n<i.length;){let c=i[n];if(c==="\\"&&n+1<i.length){t+=i.slice(n,n+2),n+=2;continue}if(c==="`"){let d="`";for(;i[n+d.length]==="`";)d+="`";let p=pr(i,d,n+d.length);if(p>=0){let u=`\0CODE${e.length}\0`;e.push(Xs(i.slice(n+d.length,p))),t+=u,n=p+d.length;continue}t+=d,n+=d.length;continue}t+=c,n+=1}let o=Rt(_l(t).replace(/<br\s*\/?>/giu,`
`)),r=[],s=/(\u0000CODE\d+\u0000)/gu;for(let c of o){let d=c.text.replaceAll(Js,"<").replaceAll(Qs,">");if(e.length===0||!d.includes("\0CODE")){r.push(c.marks?{text:d,marks:c.marks}:{text:d});continue}for(let p of d.split(s)){if(!p)continue;let u=/^\u0000CODE(\d+)\u0000$/u.exec(p);if(u?.[1]){let h=e[Number(u[1])]??"";h&&r.push({text:h,marks:{...c.marks??{},code:!0}})}else r.push(c.marks?{text:p,marks:c.marks}:{text:p})}}let a=z(r),l=F(a);if(l)return qt(a)?{text:l,runs:a}:{text:l}}function Gl(i){let e=fr(i);return e.length>0&&e.every(t=>/^:?-{3,}:?$/u.test(t))}function Wl(i){let e=r=>r.replace(/\|/gu,"\\|").replace(/\r?\n/gu," "),t=`| ${i.columns.map(r=>e(r.name)).join(" | ")} |`,n=`| ${i.columns.map(()=>"---").join(" | ")} |`,o=[t,n];for(let r of Nn(i)){let s=i.columns.map(a=>{let l=r.cells[a.id];if(a.type==="checkbox")return l?.checked?"[x]":"[ ]";if(a.type==="progress")return e(Se(l,"progress"));if(a.type==="image"){let c=ce(l?.text);if(!c)return"";let d=c.replace(/\(/gu,"%28").replace(/\)/gu,"%29");return e(`![image](${d})`)}return a.type==="text"&&l?.runs&&l.runs.length>0?e(na(l.runs)):e(be(l,a.type))});o.push(`| ${s.join(" | ")} |`)}return o}function fn(i,e={}){let t=i.replace(/\r\n?/gu,`
`).split(`
`),n=[],o=[],r,s=0,a=(l,c)=>{if(c===null){o.length=0,n.push(l);return}for(;o.length>0&&c<=(o[o.length-1]?.indent??0);)o.pop();let d=o[o.length-1];d?d.block.children.push(l):n.push(l),o.push({block:l,indent:c})};for(;s<t.length;){let c=(t[s]??"").replace(/\t/gu,"    "),d=c.trim();if(d.length===0){o.length=0,s+=1;continue}let p=/^(`{3,})([^`]*)$/u.exec(d);if(p){let g=p[2].trim()||"text",x=[];for(s+=1;s<t.length;){let w=t[s].trim();if(w.length>=p[1].length&&/^`+$/u.test(w))break;x.push(t[s]??""),s+=1}s+=1,o.length=0,n.push(H("code",{props:{language:g},text:x.join(`
`)}));continue}if(d.startsWith("|")&&s+1<t.length&&Gl((t[s+1]??"").trim())){o.length=0;let g=fr(d),x=g.map(()=>it()),w=[Ye()];for(g.forEach((v,C)=>{let D=x[C];if(!D||!v)return;let k=_s(v);k&&(w[0].cells[D.id]=k)}),s+=2;s<t.length;){let v=(t[s]??"").trim();if(!v.startsWith("|"))break;let C=fr(v),D=Ye();x.forEach((k,E)=>{let T=_s(C[E]??"");T&&(D.cells[k.id]=T)}),w.push(D),s+=1}n.push(H("table",{props:{table:{columns:x,rows:w}}}));continue}let u=/^(#{1,6})\s+(.*)$/u.exec(d);if(u?.[1]&&u[2]!==void 0){o.length=0;let g=Math.min(6,u[1].length);e.extractTitle&&!r&&g===1&&n.length===0?r=u[2].trim():n.push(H("heading",{props:{level:g},text:Rt(u[2])})),s+=1;continue}if(/^(?:---+|\*\*\*+|___+)\s*$/u.test(d)){o.length=0,n.push(H("divider")),s+=1;continue}let h=c.length-c.trimStart().length,f=/^([-*+]|\d+[.)])\s+(.*)$/u.exec(c.trimStart());if(f?.[2]!==void 0){let g=f[1]??"-",x=f[2],w=/^\[([ xX])\]\s+(.*)$/u.exec(x),v;w?.[2]!==void 0?v=H("todo",{text:Rt(w[2]),props:{checked:w[1]==="x"||w[1]==="X"}}):/^\d/u.test(g)?v=H("numbered",{text:Rt(x)}):v=H("bulleted",{text:Rt(x)}),a(v,h),s+=1;continue}let b=/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/u.exec(d);if(b?.[2]){o.length=0,n.push(H("image",{props:{src:b[2],...b[1]?{alt:b[1]}:{}}})),s+=1;continue}if(d.startsWith(">")){o.length=0;let g=[];for(;s<t.length;){let x=(t[s]??"").trimStart();if(!x.startsWith(">"))break;g.push(x.replace(/^>\s?/u,"")),s+=1}n.push(H("quote",{text:Rt(g.join(`
`))}));continue}o.length=0;let m=[d];for(s+=1;s<t.length;){let g=(t[s]??"").trim();if(g.length===0||/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|`{3}|---|\*\*\*|___|[|])/u.test(g)||/^!\[[^\]]*\]\([^)]*\)$/u.test(g))break;m.push(g),s+=1}n.push(H("paragraph",{text:Rt(m.join(`
`))}))}return n.length===0&&n.push(H("paragraph")),r===void 0?{blocks:n}:{title:r,blocks:n}}function Gs(i){return jn(i).replace(/\|/gu,"\\|").replace(/</gu,"\\<").replace(/>/gu,"\\>").replace(/\n/gu,"<br>")}function jn(i){let e="";for(let t of i)Yl.has(t)?e+=`\\${t}`:e+=t;return e}function Xl(i){let e=i?.marks;return!e||e.page||e.link&&ae(e.link)||e.strike?!1:!!(e.bold||e.italic)}function Zs(i,e,t,n){let o="";for(let r=0;r<i.length;r+=1){let s=i[r],a=s.text,l=s.marks;if(!l){o+=e(a);continue}let c=l.code?t(a):e(a);if(l.code){let g="`";for(;c.includes(g);)g+="`";c=c.startsWith("`")||c.endsWith("`")||c.length>=2&&c.startsWith(" ")&&c.endsWith(" ")&&/[^ ]/u.test(c)?`${g} ${c} ${g}`:`${g}${c}${g}`}let p=(l.page?`#page-${encodeURIComponent(l.page.id).replace(/\(/gu,"%28").replace(/\)/gu,"%29")}`:null)??(l.link?ae(l.link):null),u=!p&&!l.strike,h=o.endsWith("*"),f=o.endsWith("_"),b=Xl(i[r+1]),m=u&&!f&&(h||b);l.bold&&l.italic?c=m?`_**${c}**_`:`***${c}***`:l.bold?c=m?`__${c}__`:`**${c}**`:l.italic&&(c=m?`_${c}_`:`*${c}*`),l.strike&&(c=`~~${c}~~`),p&&(c=`[${c}](${jl(p,n)})`),o+=c}return o}function ea(i){return Zs(i,jn,e=>e,!1)}function Jl(i){let e=[];for(let t of i){let n=t.marks;if(!n?.code||!t.text.includes(`
`)){e.push(t);continue}t.text.split(`
`).forEach((r,s)=>{s>0&&e.push({text:`
`}),r&&e.push({text:r,marks:n})})}return e}function Ws(i){return i?i.runs&&i.runs.length>0?Zs(Jl(i.runs),Gs,e=>e.replace(/\|/gu,"\\|"),!0):Gs(i.text??""):""}function Ys(i,e){return i.split(`
`).map(t=>t.length>0?`${e}${t}`:t).join(`
`)}function ta(i,e,t,n){let o=0;for(let r of i){let s="  ".repeat(e),a=ea(r.text);switch(r.type){case"heading":t.push(`${s}${"#".repeat(r.props.level??1)} ${a}`);break;case"bulleted":t.push(`${s}- ${a}`);break;case"numbered":o+=1,t.push(`${s}${o}. ${a}`);break;case"todo":t.push(`${s}- [${r.props.checked?"x":" "}] ${a}`);break;case"quote":t.push(Ys(a,`${s}> `));break;case"code":{let l=F(r.text),c="```";for(let d of l.matchAll(/`{3,}/gu))d[0].length>=c.length&&(c=d[0]+"`");t.push(`${s}${c}${r.props.language??""}`,l,`${s}${c}`);break}case"divider":t.push(`${s}---`);break;case"image":{let l=ce(r.props.src);l?t.push(`${s}![${r.props.alt??""}](${l})`):r.props.alt&&t.push(`${s}${jn(r.props.alt)}`),r.props.caption&&t.push(`${s}*${jn(r.props.caption)}*`);break}case"database":{if(r.props.database){for(let l of Wl(n.project(r.props.database)))t.push(`${s}${l}`);t.push("")}break}case"table":{let l=r.props.table??Xe({rows:1,columns:1}),c=l.columns.map(d=>Ws(l.rows[0]?.cells[d.id]));t.push(`${s}| ${c.join(" | ")} |`),t.push(`${s}| ${l.columns.map(()=>"---").join(" | ")} |`);for(let d of l.rows.slice(1))t.push(`${s}| ${l.columns.map(p=>Ws(d.cells[p.id])).join(" | ")} |`);break}case"page":{let l=jn(r.props.pageTitle??r.props.pageId??"Untitled page"),c=r.props.pageId,d=c?`#page-${encodeURIComponent(c).replace(/\(/gu,"%28").replace(/\)/gu,"%29")}`:"";t.push(c?`${s}[${l}](${d})`:`${s}${l}`);break}case"callout":t.push(Ys(a,`${s}> `)),r.props.tone&&r.props.tone!=="info"&&(t.push(`${s}>`),t.push(`${s}> _${r.props.tone}_`));break;default:t.push(`${s}${a}`);break}r.type!=="bulleted"&&r.type!=="numbered"&&r.type!=="todo"&&r.children.length>0&&t.push(""),r.children.length>0&&ta(r.children,e+1,t,n),r.type==="code"&&t.push("")}}function jt(i,e={}){let t=[];return e.title!==!1&&i.title.trim()&&t.push(`# ${i.title.trim()}`,""),ta(i.blocks,0,t,Mn(i.blocks,e.resolveDatabase)),`${t.join(`
`).trim()}
`}function na(i){return ea(i)}var Ul,Js,Qs,Yl,oa=Z(()=>{"use strict";on();Kt();dn();$t();ut();sn();Ul=new Set(["\\","`","*","_","{","}","[","]","(",")","#","+","-",".","!","|",">","~"]);Js="\0LT\0",Qs="\0GT\0";Yl=new Set(["\\","`","*","_","[","]"])});function br(i){let e=/^(#{1,6})\s$/u.exec(i);if(e?.[1])return{type:"heading",props:{level:e[1].length},remove:i.length};if(/^[-*+]\s$/u.test(i))return{type:"bulleted",props:{},remove:i.length};if(/^1[.)]\s$/u.test(i))return{type:"numbered",props:{},remove:i.length};if(/^\[[ xX]?\]\s$/u.test(i))return{type:"todo",props:{checked:/^\[[xX]\]/u.test(i)},remove:i.length};if(/^>\s$/u.test(i))return{type:"quote",props:{},remove:i.length};let t=/^```([\w+-]*)\s$/u.exec(i);return t?{type:"code",props:{language:t[1]||"text"},remove:i.length}:/^(?:---|\*\*\*|___)\s$/u.test(i)?{type:"divider",props:{},remove:i.length}:null}function gr(i){for(let e of Ql){let t=e.pattern.exec(i);if(!t)continue;let n=t[0],o=t[e.textGroup];if(o===void 0)continue;let r=i.length-n.length,s={...e.marks};if(s.link===""){let a=t[2];if(!a)continue;s.link=a}return{start:r,end:i.length,text:o,marks:s}}return null}var Ql,ia=Z(()=>{"use strict";Ql=[{pattern:/\*\*([^*\n]+)\*\*$/u,marks:{bold:!0},textGroup:1},{pattern:/__([^_\n]+)__$/u,marks:{bold:!0},textGroup:1},{pattern:/~~([^~\n]+)~~$/u,marks:{strike:!0},textGroup:1},{pattern:/`([^`\n]+)`$/u,marks:{code:!0},textGroup:1},{pattern:/(?<![\w*])\*([^*\n]+)\*$/u,marks:{italic:!0},textGroup:1},{pattern:/(?<![\w_])_([^_\n]+)_$/u,marks:{italic:!0},textGroup:1},{pattern:/\[([^\]\n]+)\]\(([^)\s]+)\)$/u,marks:{link:""},textGroup:1}]});function nc(i){if(!_t(i))return{};let e={},t=i.level;(t===1||t===2||t===3||t===4||t===5||t===6)&&(e.level=t),typeof i.checked=="boolean"&&(e.checked=i.checked),typeof i.language=="string"&&(e.language=i.language);let n=i.tone;(n==="info"||n==="success"||n==="warning"||n==="danger")&&(e.tone=n);let o=i.align;return(o==="left"||o==="center"||o==="right")&&(e.align=o),typeof i.src=="string"&&(e.src=i.src),typeof i.alt=="string"&&(e.alt=i.alt),typeof i.caption=="string"&&(e.caption=i.caption),typeof i.collapsed=="boolean"&&(e.collapsed=i.collapsed),typeof i.pageId=="string"&&i.pageId.length>0&&(e.pageId=i.pageId),typeof i.pageTitle=="string"&&i.pageTitle.length>0&&(e.pageTitle=i.pageTitle.slice(0,200)),typeof i.pageIcon=="string"&&i.pageIcon.length>0&&(e.pageIcon=i.pageIcon.slice(0,40)),_t(i.table)&&(e.table=bo(i.table)),e}function ra(i,e){if(!_t(i))return null;let t=typeof i.id=="string"&&i.id.length>0?i.id:"";(!t||e.has(t))&&(t=H("paragraph").id),e.add(t);let n=typeof i.type=="string"?i.type:"paragraph",o=ec.includes(n)||ve(n)?n:"paragraph",r=nt(i.text),s=nc(i.props);if(ve(o)&&_t(i.props)&&i.props.data!==void 0)try{s.data=JSON.parse(JSON.stringify(i.props.data))}catch{}if(o==="database"){let l=_t(i.props)?i.props:{};s.database=xs(l.database,"database")}if(o==="table"){let l=_t(i.props)?i.props:{};s.table=bo(l.table)}let a=[];if(Array.isArray(i.children))for(let l of i.children){let c=ra(l,e);c&&a.push(c)}return o==="heading"&&s.level===void 0&&(s.level=1),o==="code"&&s.language===void 0&&(s.language="ts"),o==="todo"&&s.checked===void 0&&(s.checked=!1),o==="callout"&&s.tone===void 0&&(s.tone="info"),{id:t,type:o,text:r,props:s,children:a}}function Bt(i){let e=i;if(typeof i=="string")try{e=JSON.parse(i)}catch{return St()}if(!_t(e))return St();if(Number(e.version)>1)throw new RangeError("Unsupported document version");let t=new Set,n=[];if(Array.isArray(e.blocks))for(let r of e.blocks){let s=ra(r,t);s&&n.push(s)}return n.length===0&&n.push(H("paragraph")),St({...typeof e.id=="string"&&e.id?{id:e.id}:{},title:tc(e.title),...typeof e.icon=="string"?{icon:e.icon}:{},blocks:n})}function bn(i,e=!1){return JSON.stringify(i,null,e?2:0)}function wo(i){return mi(i,ke)}function oc(i){return wo(i.text)}function At(i,e=Mn(i)){let t=[];for(let n of i){let o=`data-block-id="${ke(n.id)}"`,r=oc(n),s=n.props.align?` style="text-align:${n.props.align}"`:"",a=n.children.length>0?`
${At(n.children,e)}`:"";switch(n.type){case"heading":{let l=n.props.level??1;t.push(`<h${l} ${o}${s}>${r}</h${l}>${a}`);break}case"bulleted":t.push(`<ul><li ${o}${s}>${r}${a}</li></ul>`);break;case"numbered":t.push(`<ol><li ${o}${s}>${r}${a}</li></ol>`);break;case"todo":t.push(`<ul class="nb-todo"><li ${o}${s}><input type="checkbox" disabled${n.props.checked?" checked":""}> ${r}${a}</li></ul>`);break;case"quote":t.push(`<blockquote ${o}${s}>${r}${a}</blockquote>`);break;case"code":t.push(`<pre ${o}><code data-language="${ke(n.props.language??"text")}">${ke(sa(n))}</code></pre>${a}`);break;case"divider":t.push(`<hr ${o}>${a}`);break;case"callout":t.push(`<aside class="nb-callout nb-callout-${n.props.tone??"info"}" ${o}>${r}${a}</aside>`);break;case"image":t.push(`<figure ${o}><img src="${ke(ce(n.props.src)??"")}" alt="${ke(n.props.alt??"")}">${n.props.caption?`<figcaption>${ke(n.props.caption)}</figcaption>`:""}</figure>${a}`);break;case"database":t.push(`<div ${o}>${n.props.database?rc(e.project(n.props.database)):""}</div>${a}`);break;case"table":t.push(`${ic(n,o)}${a}`);break;case"page":{let l=n.props.pageId??"",c=n.props.pageTitle??"Untitled page",d=n.props.pageIcon?`<span aria-hidden="true">${ke(n.props.pageIcon)}</span> `:"";t.push(`<a class="nb-page-link" ${o} data-page-id="${ke(l)}" data-page-title="${ke(c)}" href="#page-${encodeURIComponent(l)}">${d}${ke(c)}</a>${a}`);break}default:t.push(`<p ${o}${s}>${r}${a}</p>`);break}}return t.join(`
`)}function sa(i){let e="";for(let t of i.text)e+=t.text;return e}function ic(i,e){let t=i.props.table;if(!t)return`<table ${e}></table>`;let n=t.rows.map((o,r)=>`<tr>${t.columns.map((a,l)=>{let c=Pe(t,r,l);if(c&&(c.rowStart!==r||c.columnStart!==l))return"";let d=o.cells[a.id],p=a.backgroundColor??o.backgroundColor,u=p&&/^(?:#[a-f\d]{3,4}|#[a-f\d]{6}(?:[a-f\d]{2})?|[a-z]+)$/iu.test(p)?` style="background-color:${p}"`:"",h=d?.runs&&d.runs.length>0?wo(d.runs):ke(d?.text??""),f=d?.colspan?` colspan="${d.colspan}"`:"",b=d?.rowspan?` rowspan="${d.rowspan}"`:"";return`<td${f}${b}${u}>${h}</td>`}).join("")}</tr>`).join("");return`<table ${e}>${n}</table>`}function rc(i){let e=Nn(i),t=i.columns.map(o=>`<th>${ke(o.name)}</th>`).join(""),n=e.map(o=>`<tr>${i.columns.map(s=>{let a=o.cells[s.id];if(s.type==="checkbox")return`<td><input type="checkbox" disabled${a?.checked?" checked":""}></td>`;if(s.type==="image"){let l=ce(a?.text);return l?`<td><img src="${ke(l)}" alt="" loading="lazy"></td>`:"<td></td>"}return s.type==="text"&&a?.runs&&a.runs.length>0?`<td>${wo(a.runs)}</td>`:`<td>${ke(Se(a,s.type))}</td>`}).join("")}</tr>`).join(`
`);return`<table class="nb-database" data-variant="${ke(i.variant)}">
<thead><tr>${t}</tr></thead>
<tbody>${n}</tbody>
</table>`}function gn(i,e=0,t=Mn(i)){let n=[],o="  ".repeat(e),r=0;for(let s of i){let a=sa(s);switch(s.type){case"heading":n.push(`${o}${"#".repeat(s.props.level??1)} ${a}`);break;case"bulleted":n.push(`${o}- ${a}`);break;case"numbered":r+=1,n.push(`${o}${r}. ${a}`);break;case"todo":n.push(`${o}${s.props.checked?"[x]":"[ ]"} ${a}`);break;case"quote":n.push(`${o}> ${a}`);break;case"code":n.push(`${o}${a}`);break;case"divider":n.push(`${o}---`);break;case"image":n.push(`${o}[image: ${s.props.alt??s.props.src??""}]`);break;case"database":{let l=s.props.database;if(l){n.push(`${o}${l.columns.map(c=>c.name).join(" | ")}`);for(let c of Nn(l,t))n.push(`${o}${l.columns.map(d=>d.type==="checkbox"?c.cells[d.id]?.checked?"[x]":"[ ]":Se(c.cells[d.id],d.type)).join(" | ")}`)}break}case"table":for(let l of Fi(s.props.table??{columns:[],rows:[]}).split(`
`))n.push(`${o}${l}`);break;case"page":n.push(`${o}[page: ${s.props.pageTitle??s.props.pageId??"Untitled page"}]`);break;default:a&&n.push(`${o}${a}`);break}s.children.length>0&&n.push(gn(s.children,e+1,t))}return n.join(`
`)}var ec,_t,tc,ke,aa=Z(()=>{"use strict";on();po();Kt();$t();ut();dn();Dn();sn();ec=["paragraph","heading","bulleted","numbered","todo","quote","code","divider","callout","image","database","table","page"],_t=i=>typeof i=="object"&&i!==null&&!Array.isArray(i),tc=(i,e="")=>typeof i=="string"?i:e;ke=i=>i.replace(/&/gu,"&amp;").replace(/</gu,"&lt;").replace(/>/gu,"&gt;").replace(/"/gu,"&quot;")});function la(i){let e=new Set,t=-1,n=!0;for(let s=0;s<i.length;s++){let a=i[s];a<0?e.add(s):(a<t&&(n=!1),t=a)}if(n)return e;let o=[],r=[];for(let s=0;s<i.length;s++){let a=i[s];if(a<0)continue;e.add(s);let l=0,c=o.length;for(;l<c;){let d=l+c>>>1;i[o[d]]<a?l=d+1:c=d}r[s]=o[l-1]??-1,o[l]=s}for(let s=o[o.length-1];s>=0;s=r[s])e.delete(s);return e}var ca=Z(()=>{"use strict"});function da(i,e){let t=[],n=Rs(i,e);i.title!==e.title&&t.push({type:"setTitle",title:e.title}),i.icon!==e.icon&&t.push({type:"setIcon",...e.icon!==void 0&&{icon:e.icon}});let o=new Map,r=new Map,s=new Map;function a(c,d,p){if(c===d)return;c.forEach((h,f)=>o.set(h.id,{block:h,parentId:p,index:f})),d.forEach((h,f)=>r.set(h.id,{block:h,parentId:p,index:f})),d.length&&s.set(p,d);let u=c.length>0&&d.length>0;for(let h of c){if(!h.children.length)continue;let f=u?r.get(h.id):void 0;a(h.children,f?.parentId===p?f.block.children:[],h.id)}for(let h of d){if(!h.children.length)continue;let f=u?o.get(h.id):void 0;(f?.parentId!==p||!f.block.children.length)&&a([],h.children,h.id)}}a(i.blocks,e.blocks,null);for(let c of o.keys())r.has(c)||t.push({type:"deleteBlock",blockId:c});let l=new Set;for(let[c,d]of s){let p=d.map(({id:u})=>{let h=o.get(u);return h?.parentId===c?h.index:-1});for(let u of la(p))l.add(d[u].id)}for(let[c,{block:d,parentId:p,index:u}]of r){let h=o.get(c);if(!h){t.push({type:"insertBlock",parentId:p,index:u,block:{...d,children:[]},...n?.into===c&&n.offset!==void 0&&{split:{from:n.from,offset:n.offset}}});continue}l.has(c)&&t.push({type:"moveBlock",blockId:c,parentId:p,index:u});let f=h.block;if(f!==d){if(f.text!==d.text&&t.push({type:"replaceBlockText",blockId:c,...n?.into===c&&n.offset===void 0&&{mergedFrom:n.from},...n?.from===c&&n.offset!==void 0&&{splitSuffix:!0},previous:f.text,next:d.text}),f.type!==d.type)t.push({type:"setBlockType",blockId:c,blockType:d.type,props:d.props});else if(f.props!==d.props){let b={};for(let m of new Set([...Object.keys(f.props),...Object.keys(d.props)]))f.props[m]!==d.props[m]&&(m==="table"||m==="database"?m==="table"?t.push({type:"updateTable",blockId:c,...f.props.table&&{previous:f.props.table},...d.props.table&&{next:d.props.table}}):t.push({type:"updateDatabase",blockId:c,...f.props.database&&{previous:f.props.database},...d.props.database&&{next:d.props.database}}):b[m]=d.props[m]);Object.keys(b).length&&t.push({type:"updateBlockProps",blockId:c,patch:b})}}}return t}var ua=Z(()=>{"use strict";ca();Mi()});var J=Z(()=>{"use strict";Dn();$t();on();Us();po();dn();wt();Kt();ut();Ks();qs();oa();ia();ui();aa();sn();ua()});var Ua={};ll(Ua,{connect:()=>Hc});function Hc(i,e,t,n,o,r){let s=new AbortController,a={capture:!0,signal:s.signal},l=null,c=null,d,p,u,h=I=>t.querySelector('[data-block-id="'+CSS.escape(I)+'"]'),f=I=>h(I)?.querySelector(".nb-text");function b(I,L,P){return h(I)?.querySelector(`[data-row-id="${CSS.escape(L)}"][data-column-id="${CSS.escape(P)}"] :is(.nb-table-cell,.nb-db-rich-text)`)}function m(I){let L=I?.closest("[data-record-owner]")?.dataset,P=L?.rowId??I?.closest("[data-row-id]")?.dataset.rowId,$=I?.closest("[data-column-id]")?.dataset.columnId,W=L?.recordOwner??I?.closest("[data-block-id]")?.dataset.blockId;return{detail:L,rowId:P,columnId:$,id:W}}function g(I,L,P){let{detail:$,rowId:W,columnId:j,id:_}=m(I);if(!(!_||!W||!j&&!I.matches(".nb-db-page-text")))return{remap({remapCellOffset:U,remapPageOffset:G}){if(L===null||P===null)return;let xe=ro=>j?U?.(_,W,j,ro):G?.(_,W,ro),Ft=xe(L),io=xe(P);if(!(Ft===void 0||io===void 0))return L=Ft,P=io,!0},restore(){if(L===null||P===null)return;let U=I.isConnected?I:$?t.querySelector(`[data-record-owner="${CSS.escape(_)}"][data-row-id="${CSS.escape(W)}"] ${j?`[data-column-id="${CSS.escape(j)}"] .nb-db-rich-text`:".nb-db-page-text"}`):j?b(_,W,j):null;if(!U)return;U.focus({preventScroll:!0});let G=Be(U,L),xe=Be(U,P);Te(t)?.setBaseAndExtent(G.node,G.offset,xe.node,xe.offset)}}}let x=I=>{if(l){d?.remap(I);return}let{doc:L,remapPoint:P,history:$,historySelection:W}=I,j=t.activeElement?.classList.contains("nb-body"),_=t.activeElement?.closest(".nb-table-cell,.nb-db-rich-text"),U=en(t),G;_&&U&&_.contains(U.anchorNode)&&_.contains(U.focusNode)&&(G=g(_,fe(_,U.anchorNode,U.anchorOffset),fe(_,U.focusNode,U.focusOffset)),G?.remap(I)||(G=void 0)),e.applyRemote(L,P,$,W),G?.restore(),j&&o()};e.setHistoryAdapter(i),e.applyRemote(i.getDoc());let w=i.subscribe(x),v=e.subscribe(I=>{I.source!=="remote"&&I.source!=="undo"&&I.source!=="redo"&&i.applyLocalChange(I,da(I.previous,I.doc))}),C=".nb-text,.nb-table-cell,.nb-db-rich-text";t.addEventListener("compositionstart",I=>{let L=en(t);if(!L)return;let P=L.anchorNode,$=(P instanceof Element?P:P.parentElement)?.closest(C),{id:W,rowId:j,columnId:_}=m($);if(!$||!W||!$.contains(L.focusNode)||$.closest("[contenteditable=false]")===$)return;let U=fe($,P,L.anchorOffset),G=fe($,L.focusNode,L.focusOffset);if(!$.classList.contains("nb-text")&&!(j&&(_||$.matches(".nb-db-page-text"))))return;let xe={...U>G&&{backward:!0},blockId:W,from:Math.min(U,G),to:Math.max(U,G)};if(l=j?{...xe,rowId:j,..._&&{columnId:_}}:xe,j&&(d=g($,U,G),U!==G&&(p=$.cloneNode(!0))),j&&U===G){let Ft=l;$.dispatchEvent(new CustomEvent("nb-composition-marks",{detail:(io,ro)=>{io===U&&(Ft.pendingMarks=ro)}}))}if(!j){let Ft=r();Ft&&U===G&&(l.pendingMarks=Ft)}u=i.getDoc(),c=$,i.beginComposition(l),I.stopPropagation()},a);for(let I of["beforeinput","input"])t.addEventListener(I,L=>{l&&L.stopPropagation()},a);t.addEventListener("compositionend",I=>{if(!l)return;I.stopPropagation();let L=c;c=null;let P=l,$=I.data;l=null;let W=$?i.commitComposition($):i.cancelComposition(),j=W.remapPoint?.({blockId:P.blockId,offset:P.from}),_=!$&&d;if(_&&p&&L?.replaceChildren(...p.childNodes),d=void 0,p=void 0,($||W.doc!==u)&&e.applyRemote(W.doc),u=void 0,_){_.restore();return}if(!$&&P.rowId===void 0){let G={blockId:P.blockId,offset:P.from},xe={...G,offset:P.to};o(W.historySelection===void 0?P.backward?{anchor:xe,focus:G}:{anchor:G,focus:xe}:W.historySelection,P.blockId);return}let U=P.rowId===void 0?f(j?.blockId??P.blockId):L?.isConnected?L:P.columnId!==void 0?b(P.blockId,P.rowId,P.columnId):null;if(U){let G=Be(U,j?.offset??P.from);Te(t)?.collapse(G.node,G.offset)}},a);let D=document.createElement("div");n.append(D);let k=[],E=()=>{D.replaceChildren();let I=n.getBoundingClientRect();for(let{selection:L,user:P}of k){if(!L)continue;let $=f(L.anchor.blockId),W=f(L.focus.blockId);if(!$||!W)continue;let j=Be($,L.anchor.offset),_=Be(W,L.focus.offset),U=document.createRange();U.setStart(j.node,j.offset),U.collapse(!0),U.comparePoint(_.node,_.offset)<0?(U.setStart(_.node,_.offset),U.setEnd(j.node,j.offset)):U.setEnd(_.node,_.offset);for(let G of U.getClientRects()){let xe=document.createElement("div");xe.title=P.name,xe.className="nb-peer-selection",Object.assign(xe.style,{position:"absolute",pointerEvents:"none",backgroundColor:P.color,opacity:U.collapsed?"1":".25",top:G.top-I.top+"px",left:G.left-I.left+"px",width:Math.max(2,G.width)+"px",height:G.height+"px"}),D.append(xe)}}},T=i.subscribePresence?.(I=>{k=I,E()}),M=null,A=I=>{vo(I,M)||(M=I,i.setLocalPresence?.({user:{name:"",color:"#597ad4"},selection:I,focusedBlockId:I?.focus.blockId??null}))},N=e.subscribeSelection(A),V=e.subscribe(I=>{t.activeElement&&A(I.selection),k.length&&E()});return t.addEventListener("focusout",I=>{t.contains(I.relatedTarget)||(M=null,i.setLocalPresence?.(null))},a),t.addEventListener("scroll",E,a),window.addEventListener("scroll",E,a),window.addEventListener("resize",E,{signal:s.signal}),()=>{s.abort();let I=l?i.cancelComposition():void 0;l=null,w(),v(),V(),T?.(),N(),i.setLocalPresence?.(null),D.remove(),e.setHistoryAdapter(null),I&&e.applyRemote(I.doc,I.remapPoint)}}var qa=Z(()=>{"use strict";J();ee()});ee();function Jr(i,e,t){let n;function o(s=!1){s&&(n=void 0),!n&&i.textContent!==t.doc.title&&(i.textContent=t.doc.title)}function r(s){i.contentEditable!=="false"&&(s=s.replace(/\r?\n/gu," "),t.update(a=>a.title===s?a:{...a,title:s},{mergeKey:"title",source:"title"}))}return i.addEventListener("input",s=>{!n&&!s.isComposing&&r(i.textContent)}),i.addEventListener("compositionstart",()=>{let s=ye(i);s&&i.isContentEditable&&(n={base:t.doc.title,from:s.start,to:s.end})}),i.addEventListener("compositionend",s=>{if(!n)return;let{base:a,from:l,to:c}=n;n=void 0;let d=t.doc.title;if(s.data&&d===a){r(i.textContent);return}let p=l,u=c;d!==a&&(d.endsWith(a.slice(l))?(p+=d.length-a.length,u+=d.length-a.length):d.startsWith(a.slice(0,c))||(p=u=d.length)),s.data&&(r(d.slice(0,p)+s.data+d.slice(u)),p=u=p+s.data.length),o(),e.activeElement===i&&De(i,p,u)}),o}ee();function Qr(i,e,t,n,o){let{pointerId:r,clientX:s,clientY:a}=i,l=n.getRootNode(),c=_e(e,".nb-block"),d=y("div","nb-drop-line"),p=new AbortController,u={signal:p.signal,capture:!0},h=!1,f=null,b;function m(){f?.classList.remove("nb-drop-child"),f=null,b=void 0,d.remove()}function g(w){if(w.pointerId!==r)return;if(!h){if(Math.hypot(w.clientX-s,w.clientY-a)<5)return;h=!0,c?.classList.add("nb-dragging"),o.start()}let v=l.elementFromPoint?.(w.clientX,w.clientY);m();let C=v&&_e(v,".nb-block");if(!C?.dataset.blockId||!o.canDrop(C.dataset.blockId))return;f=C;let k=(C.querySelector(":scope > .nb-row")??C).getBoundingClientRect();if(w.clientX>k.left+40&&w.clientY>k.top-4&&w.clientY<k.bottom+4){b="child",C.classList.add("nb-drop-child");return}let E=w.clientY<k.top+k.height/2;b=E?"before":"after",d.style.left=k.left+"px",d.style.width=k.width+"px",d.style.top=(E?k.top:k.bottom)-1+"px",n.append(d)}function x(w){if(w&&w.pointerId!==r)return;p.abort();try{e.releasePointerCapture?.(r)}catch{}let v=f?.dataset.blockId,C=w?.type==="pointerup"?h?b:"click":void 0;m(),c?.classList.remove("nb-dragging"),o.finish(v??t,C)}window.addEventListener("pointermove",g,u),window.addEventListener("pointerup",x,u),window.addEventListener("pointercancel",x,u);try{e.setPointerCapture?.(r)}catch{}return{blockId:t,cancel:x}}J();J();function Pt(i,{anchor:e,focus:t}){let n=Ue(i),o=n.findIndex(s=>s.id===e.blockId),r=e.blockId===t.blockId?o:n.findIndex(s=>s.id===t.blockId);return o<0||r<0?null:o<r||o===r&&e.offset<=t.offset?{flat:n,start:e,end:t,startIndex:o,endIndex:r}:{flat:n,start:t,end:e,startIndex:r,endIndex:o}}function ge(i,e,t){return ue(i,e,n=>n.text===t?n:{...n,text:t})}function Gt(i,e){let t=Pt(i.blocks,e);if(!t)return{doc:i,caret:null};let{flat:n,start:o,end:r,startIndex:s,endIndex:a}=t,l=n[s],c=n[a],d=z([...X(l.text,0,o.offset),...X(c.text,r.offset,S(c.text))]),p={blockId:o.blockId,offset:Math.min(o.offset,S(d))};if(s===a)return{doc:ge(i,o.blockId,d),caret:p};let u=new Set(n.slice(s+1,a+1).map(b=>b.id)),h=[];for(let b=a;b>s;b--)for(let m of n[b].children)u.has(m.id)||h.push(m);return{doc:ue(Lt(i,u).doc,o.blockId,b=>({...b,text:d,children:[...h,...b.children]})),caret:p}}function pa(i,e){let t=Pt(i,e);if(!t)return[];let{flat:n,start:o,end:r,startIndex:s,endIndex:a}=t,l=new Set(n.slice(s,a+1)),c=p=>{l.delete(p);let u=p.children.filter(b=>l.has(b)).map(c),h=p.id===o.blockId?o.offset:0,f=p.id===r.blockId?r.offset:S(p.text);return{...p,text:X(p.text,h,f),children:u}},d=[];for(let p of l)d.push(qe(c(p)));return d}function pe(i){return i.anchor.blockId===i.focus.blockId&&i.anchor.offset===i.focus.offset}function ha(i,e){return e.focus.blockId===i?e.focus.offset:e.anchor.blockId===i?e.anchor.offset:0}function _n(i){return`${i.anchor.blockId}:${i.anchor.offset}:${i.focus.blockId}:${i.focus.offset}`}function O(i){return{anchor:i,focus:i}}function Gn(i,e){let t=[],n=o=>{for(let r of o)t.push(r),r.children.length&&(!r.props.collapsed||e.has(r.props))&&n(r.children)};return n(i),t}function mr(i,e){if(e===0)return!0;let t=i[e-1];return t===" "||t===`
`||t==="	"}var sc;function fa(i,e,t,n){let o=t?e-1:e;if(o<0||o>=S(i.text))return null;let r=fi(i.text,o);if(r)return{start:r.start,end:r.end,merge:!0};let s=F(i.text);if(!n.startsWith("deleteContent")){let l=t?s.slice(0,e):s.slice(e),c=n.startsWith("deleteWord")?t?/(?:[\p{L}\p{N}_]+|[^\p{L}\p{N}\s_]+)\s*$/u:/^\s*(?:[\p{L}\p{N}_]+|[^\p{L}\p{N}\s_]+)/u:t?/[^\n]+$/u:/^[^\n]+/u,d=l.match(c)?.[0].length??0;if(d){let p=t?e-d:e;return{start:p,end:p+d,merge:!1}}}let a=(sc??=new Intl.Segmenter).segment(s).containing(o);return{start:a.index,end:a.index+a.segment.length,merge:!0}}function ba(i,e,t,n){let o=t===n.length&&br(n+" ");if(o){i=st(i,e.id,o.type,o.props),i=ge(i,e.id,[]);let l=e.id;if(o.type==="divider"){let c=H("paragraph");i=He(i,l,c,"after"),l=c.id}return{doc:i,caret:{blockId:l,offset:0},inline:!1}}let r=gr(n);if(!r||r.end!==t)return null;let s=[...X(e.text,0,r.start),{text:r.text,marks:r.marks},...X(e.text,r.end,S(e.text))],a=r.start+r.text.length;return{doc:ge(i,e.id,Ve(s,a," ")),caret:{blockId:e.id,offset:a+1},inline:!0}}J();J();ee();ee();function gt(i,e){return i.getAttribute("data-nb-"+e)??i.getAttribute("data-"+e)}function yr(i,e){let t={...e},n=i.getAttribute("data-mark");if(n){let u=new Set(n.split(/\s+/u));for(let h of vt)u.has(h)&&(t[h]=!0)}let o=i.tagName;(o==="STRONG"||o==="B")&&(t.bold=!0),(o==="EM"||o==="I")&&(t.italic=!0),o==="U"&&(t.underline=!0),(o==="S"||o==="STRIKE"||o==="DEL")&&(t.strike=!0),o==="CODE"&&(t.code=!0);let r=gt(i,"page-id");if(r){let u=gt(i,"page-title")??i.textContent?.trim()??"Untitled page",h=gt(i,"page-icon");t.page={id:r,title:u||"Untitled page",...h?{icon:h}:{}}}let s=i.getAttribute("data-link")??i.getAttribute("href");if(s&&!r){let u=ae(s);u&&(t.link=u)}let a=gt(i,"mention-id"),l=gt(i,"mention-label"),c=gt(i,"mention-kind");a&&l&&(t.mention={id:a,label:l,...c?{kind:c}:{}});let d=i.getAttribute("data-highlight")??i.getAttribute("data-nb-highlight");xt(d)&&(t.highlight=d);let p=i.getAttribute("data-text-color")??i.getAttribute("data-nb-color");return dt(p)&&(t.color=p),Object.keys(t).length?t:void 0}function Wt(i){let e=[],t="",n,o=()=>{if(!t)return;let a=Zt(t);a&&e.push(n?{text:a,marks:n}:{text:a}),t=""},r=(a,l)=>{a&&(n!==l&&!an(n,l)&&(o(),n=l),t+=a)},s=(a,l)=>{if(a.nodeType===Node.TEXT_NODE){r(a.data,l);return}if(a.nodeType!==Node.ELEMENT_NODE)return;let c=a;if(c.tagName==="BR"){r(`
`,l);return}let d=yr(c,l),p=Zt(t),u=p?p[p.length-1]:e[e.length-1]?.text.slice(-1);Tn(c)&&u&&u!==`
`&&r(`
`,void 0);let h=c.getAttribute("data-model-text");if(h!==null&&d?.page){r(h,d),o();return}for(let g=c.firstChild;g;g=g.nextSibling)s(g,d);let f=gt(c,"mention-id"),b=gt(c,"mention-label"),m=gt(c,"page-id");(f&&b||m)&&o()};for(let a=i.firstChild;a;a=a.nextSibling)a.nodeName==="BR"&&a===i.lastChild||s(a,void 0);return o(),z(e)}function Je(i,e,t){let n=i.firstChild;if(e.length===1&&!e[0].marks&&n instanceof HTMLSpanElement&&!n.nextSibling&&!n.hasAttributes()&&n.firstChild instanceof Text&&!n.firstChild.nextSibling){n.firstChild.data!==e[0].text&&(n.firstChild.data=e[0].text);return}let o=document.createDocumentFragment();for(let r of e){let s=document.createElement("span");s.textContent=r.text;let a=r.marks;if(a){let l=[],c=[];for(let d of vt)a[d]&&(l.push("nb-m-"+d),c.push(d));if(a.link&&!a.page){let d=ae(a.link);d&&(l.push("nb-m-link"),s.dataset.link=d,s.title=d)}a.highlight&&(s.dataset.highlight=a.highlight),a.color&&(s.dataset.textColor=a.color),a.mention&&(l.push("nb-m-mention"),s.dataset.mentionId=a.mention.id,s.dataset.mentionLabel=a.mention.label,a.mention.kind&&(s.dataset.mentionKind=a.mention.kind),s.dataset.atomicLength=String(r.text.length),s.contentEditable="false"),a.page&&(l.push("nb-m-page"),s.dataset.pageId=a.page.id,s.dataset.pageFallbackTitle=a.page.title,a.page.icon&&(s.dataset.pageFallbackIcon=a.page.icon),s.dataset.atomicLength=String(r.text.length),s.dataset.modelText=r.text,ga(s,t?.(a.page.id)),s.tabIndex=0,s.setAttribute("role","link"),s.contentEditable="false"),l.length>0&&(s.className=l.join(" ")),c.length>0&&(s.dataset.mark=c.join(" "))}o.append(s)}i.replaceChildren(o)}function xr(i,e){for(let t of i.querySelectorAll(".nb-m-page")){let n=t.dataset.pageId;n&&ga(t,e?.(n))}}function ga(i,e){let t=(e?.title??i.dataset.pageFallbackTitle??i.dataset.modelText??"").trim()||"Untitled page",n=(e?.icon??i.dataset.pageFallbackIcon??"").trim();i.textContent=t,i.dataset.pageTitle=t,n?i.dataset.pageIcon=n:delete i.dataset.pageIcon,i.title=t,i.setAttribute("aria-label",`Open page: ${t}`)}J();var ko=new Set(["ADDRESS","ARTICLE","ASIDE","BLOCKQUOTE","DIV","DL","FIELDSET","FIGCAPTION","FIGURE","FOOTER","FORM","H1","H2","H3","H4","H5","H6","HEADER","HR","LI","MAIN","NAV","OL","P","PRE","SECTION","TABLE","UL"]),wr=i=>i.nodeType===Node.ELEMENT_NODE;function Le(i){return i.tagName.toUpperCase()}function ac(i){let e=i.trim().toLowerCase();if(e.startsWith("#")){let s=e.slice(1);if(!/^(?:[a-f0-9]{3,4}|[a-f0-9]{6}(?:[a-f0-9]{2})?)$/u.test(s))return null;s.length<5&&(s=s.replace(/./gu,l=>l+l));let a=parseInt(s.slice(0,6),16);return[a>>16,a>>8&255,a&255]}let t=/^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*([\d.]+))?\s*\)$/u.exec(e);if(!t||t[4]!==void 0&&Number(t[4])<1)return null;let n=Number(t[1]),o=Number(t[2]),r=Number(t[3]);return[n,o,r].every(Number.isFinite)?[n,o,r]:null}function lc(i){let e;for(let t of di){let n=Math.hypot(i[0]-t.rgb[0],i[1]-t.rgb[1],i[2]-t.rgb[2]);(!e||n<e.distance)&&(e={color:t.color,distance:n})}return e&&e.distance<=100?e.color:void 0}function cc(i){let e=i.trim().toLowerCase();if(e==="gray")return"grey";if(dt(e))return e;let t=/--(?:affine-text-highlight-foreground|nb-fg)-([a-z]+)/u.exec(e)?.[1];if(dt(t))return t;let n=ac(e);return n?lc(n):void 0}function dc(i){let e=i.getAttribute("style");return e?/(?:^|;)\s*color\s*:\s*([^;]+)/iu.exec(e)?.[1]?.trim():void 0}function uc(i){if(Le(i)!=="MARK"){let t=i.getAttribute("data-color");if(dt(t))return t}let e=dc(i);return e?cc(e):void 0}function pc(i){if(Le(i)==="MARK"){let e=i.getAttribute("style")??"";if(/background-color\s*:\s*transparent/iu.test(e))return;let t=i.getAttribute("data-color");return xt(t)?t:"yellow"}}function hc(i,e){let t=yr(i,e)??{},n=uc(i);n&&(t.color=n);let o=pc(i);return o&&(t.highlight=o),Object.keys(t).length>0?t:void 0}function vr(i,e,t){e&&i.push(t?{text:e,marks:{...t}}:{text:e})}function Yn(i,e=!1,t){let n=[],o=(r,s)=>{if(r.nodeType===Node.TEXT_NODE){let c=r.data.replace(/\u200B|\uFEFF/gu,"");vr(n,c,s);return}if(!wr(r))return;let a=Le(r);if(a==="UL"||a==="OL")return;if(a==="BR"){vr(n,`
`,s);return}if(a==="INPUT"||a==="BUTTON"||a==="SCRIPT"||a==="STYLE")return;if(a==="IMG"){t&&r.getAttribute("src")?t(r,ma(n.splice(0))):vr(n,r.getAttribute("alt")??"",s);return}let l=hc(r,s);for(let c of Array.from(r.childNodes))o(c,l)};for(let r of Array.from(i.childNodes))o(r,void 0);return e?z(n):ma(n)}function ma(i){let e=i.map(r=>({text:r.text.replace(/[^\S\n]+/gu," "),...r.marks?{marks:r.marks}:{}})),t=z(e);if(t.length===0)return[];let n=t[0];n&&(n.text=n.text.replace(/^ +/u,""),n.text||t.shift());let o=t[t.length-1];return o&&(o.text=o.text.replace(/ +$/u,""),o.text||t.pop()),z(t)}function To(i){return Array.from(i.children)}function ya(i,e,t){let n=Le(i)==="OL";for(let o of To(i)){if(Le(o)!=="LI")continue;let r=o.querySelector(':scope > input[type="checkbox"]'),s=r!==null,a=Yn(o),l=H(s?"todo":n?"numbered":"bulleted",{text:a,props:s?{checked:!!r?.checked}:{}});if(t&&o.querySelector("img"))Do(o,l.children,t),l.text=l.children[0]?.type==="paragraph"?l.children.shift().text:[];else for(let c of To(o))(Le(c)==="UL"||Le(c)==="OL")&&ya(c,l.children,t);e.push(l)}}function fc(i){let e=i.querySelector("code"),t=`${i.className} ${e?.className??""}`;return/(?:language-|lang-)([\w+#-]+)/u.exec(t)?.[1]??"text"}function bc(i){let e=Array.from(i.rows).slice(0,1e3),t=e.map(()=>Ye()),n=[],o=[];for(let[r,s]of e.entries()){let a=0;for(let l of s.cells){for(;(o[a]??0)>r;)a++;if(a>=100)break;let c=s.parentElement,d=Math.min(t.length-r,(c.rows?.length??e.length)-s.sectionRowIndex),p=Math.max(1,Math.min(l.rowSpan||d,d)),u=Math.min(l.colSpan,100-a);for(let b=1;b<u;b++)if((o[a+b]??0)>r){u=b;break}for(;n.length<a+u;)n.push(it());let h=Yn(l,!0),f=F(h);(f||u>1||p>1)&&(t[r].cells[n[a].id]={text:f,...qt(h)?{runs:h}:{},...u>1?{colspan:u}:{},...p>1?{rowspan:p}:{}});for(let b=0;b<u;b++)o[a+b]=r+p;a+=u}}return n.length?{columns:n,rows:t}:null}function Co(i,e,t,n){let o=r=>{r.length&&e.push(H(n?"heading":"paragraph",{text:r,...n&&{props:{level:n}}}))};o(Yn(i,!1,t?(r,s)=>{o(s),Wn(r,e,t)}:void 0))}function Wn(i,e,t){let n=Le(i);switch(n){case"H1":case"H2":case"H3":case"H4":case"H5":case"H6":{let o=Math.min(6,Number(n.slice(1)));Co(i,e,t,o);return}case"UL":case"OL":ya(i,e,t);return;case"BLOCKQUOTE":{if(t&&i.querySelector("img")){let s=[];Do(i,s,t),s.length&&e.push(H("quote",{children:s}));return}let o=Yn(i),r=H("quote",{text:o});for(let s of To(i))ko.has(Le(s))&&Le(s)!=="P"&&Wn(s,r.children,t);(r.text.length>0||r.children.length>0)&&e.push(r);return}case"PRE":{let o=i.textContent?.replace(/\u200B/gu,"")??"";e.push(H("code",{text:o.replace(/\n$/u,""),props:{language:fc(i)}}));return}case"HR":e.push(H("divider"));return;case"IMG":{let o=i.getAttribute("src"),r=i.getAttribute("alt");o&&t?e.push(H("image",{props:{src:o,...r&&{alt:r}}})):r&&e.push(H("paragraph",{text:r}));return}case"TABLE":{let o=i instanceof HTMLTableElement?bc(i):null;if(o){if(e.push(H("table",{props:{table:o}})),t)for(let r of i.querySelectorAll("img"))Wn(r,e,t);return}for(let r of i.querySelectorAll("tr")){let s=Array.from(r.querySelectorAll("th,td")).map(a=>(a.textContent??"").trim()).filter(Boolean);s.length>0&&e.push(H("paragraph",{text:s.join("  ·  ")}))}return}case"DIV":case"SECTION":case"ARTICLE":case"MAIN":case"HEADER":case"FOOTER":case"ASIDE":case"FIGURE":case"FIGCAPTION":case"FORM":case"FIELDSET":case"ADDRESS":case"DL":case"NAV":{if(t&&i.querySelector("img")){Do(i,e,t);return}if(To(i).some(r=>ko.has(Le(r))))for(let r of Array.from(i.childNodes))if(wr(r)&&ko.has(Le(r)))Wn(r,e,t);else{let s=Yn(r);s.length>0&&e.push(H("paragraph",{text:s}))}else Co(i,e,t);return}default:Co(i,e,t)}}function xa(i,e=!1){if(!i.trim())return[];let t=[],n=document.createElement("template");return n.innerHTML=i,Do(n.content,t,e),t}function Do(i,e,t){let n=i.ownerDocument.createDocumentFragment(),o=()=>{n.firstChild&&(Co(n,e,t),n.replaceChildren())};for(let r of Array.from(i.childNodes))if(wr(r)&&(ko.has(Le(r))||t&&Le(r)==="IMG"))o(),Wn(r,e,t);else{if(r.nodeType===Node.TEXT_NODE&&(r.textContent??"").trim()==="")continue;n.append(r)}o()}var gc=/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|!\[[^\]]*\]\(|\|)/mu;function va(i){let e=i.replace(/\r\n?/gu,`
`);if(!e.trim())return[];if(gc.test(e)){let n=fn(e);if(n.blocks.length>0)return n.blocks}let t=[];for(let n of e.split(`
`))n.trim()&&t.push(H("paragraph",{text:n}));return t}function Eo(i,e=!1){let t=i.clipboardData;if(!t)return null;let n=t.getData("application/x-nobita+json");if(n)try{let s=JSON.parse(n),a=Bt({blocks:Array.isArray(s.blocks)?s.blocks:[]});if(a.blocks.length>0)return{blocks:a.blocks,inline:!1}}catch{}let o=t.getData("text/html");if(o){let s=xa(o,e);if(s.length>0)return{blocks:s,inline:!1}}let r=t.getData("text/plain");if(r){let s=r.replace(/\r\n?/gu,`
`);return!s.includes(`
`)&&s.length<2e3&&!(e&&/^!\[/u.test(s))?{blocks:[H("paragraph",{text:s})],inline:!0}:{blocks:va(s),inline:!1,markdown:s}}return null}function Io(i,e,t=i){let n=new Ie(e);return{html:At(i,n),text:gn(i,0,n),json:JSON.stringify({version:1,blocks:t})}}function kr(i,e){i&&(i.setData("text/plain",e.text),i.setData("text/html",e.html),i.setData("application/x-nobita+json",e.json))}async function Cr(i,e){let t=Io(i,e,i.map(qe));if(!await wa(t,!0)&&!ka(t.text,t)&&!await wa(t,!1))try{await navigator.clipboard?.writeText(t.text)}catch{}}async function wa(i,e){let t=navigator.clipboard;if(!t?.write||typeof ClipboardItem>"u")return!1;let n={"text/plain":new Blob([i.text],{type:"text/plain"}),"text/html":new Blob([i.html],{type:"text/html"})};e&&(n["application/x-nobita+json"]=new Blob([i.json],{type:"application/x-nobita+json"}));try{return await t.write([new ClipboardItem(n)]),!0}catch{return!1}}function ka(i,e){if(typeof document.execCommand!="function"||!document.body)return!1;let t=document.createElement("textarea");t.value=i,t.setAttribute("readonly",""),t.style.position="fixed",t.style.left="-9999px",t.style.top="0",t.style.opacity="0",t.style.pointerEvents="none";let n=o=>{!e||!o.clipboardData||(o.preventDefault(),kr(o.clipboardData,e))};e&&document.addEventListener("copy",n,!0),document.body.append(t);try{return t.focus(),t.select(),document.execCommand("copy")}catch{return!1}finally{t.remove(),document.removeEventListener("copy",n,!0)}}async function Tr(i){if(typeof navigator.clipboard?.writeText=="function")try{await navigator.clipboard.writeText(i);return}catch{}ka(i)}function Ca(i){let e=i&&Object.assign(Object.create(null),i);return(t,n)=>{let o=e?.[t]??t;return n===void 0?o:o.replace(/\{(?:name|count)\}/gu,()=>String(n))}}J();function Ta(i,e,t,n){if(typeof i!="string"||!i.trim())return null;let o=e==="file"?ae:ce,r=o(i);return r&&t&&(r=o(t(r,e)??void 0)),r||n?.(i,e),r}function mc(i,e,t){if(e==="image"&&i.text){let n=t(i.text,"image");if(n===i.text)return i;let o={...i};return delete o.runs,n?o.text=n:delete o.text,o}if(e==="files"&&i.files?.length){let n=i.files.flatMap(o=>{let r=t(o.url,"file");return r?[r===o.url?o:{...o,url:r}]:[]});if(n.length!==i.files.length||n.some((o,r)=>o!==i.files[r]))return{...i,files:n}}if(e==="people"&&i.people?.length){let n=i.people.map(o=>{if(!o.avatarUrl)return o;let r=t(o.avatarUrl,"avatar");if(r===o.avatarUrl)return o;let s={...o};return r?s.avatarUrl=r:delete s.avatarUrl,s});if(n.some((o,r)=>o!==i.people[r]))return{...i,people:n}}return i}function Dr(i,e,t){let n=i.columns.filter(l=>l.type==="image"||l.type==="files"||l.type==="people");if(!n.length)return i;let o=new Map(t?.rows.map(l=>[l.id,l])),r=new Map(t?.columns.map(l=>[l.id,l.type])),s=!1,a=i.rows.map(l=>{let c=o.get(l.id);if(l===c&&i.columns===t?.columns)return l;let d=l.cells;for(let{id:p,type:u}of n){let h=l.cells[p];if(!h||h===c?.cells[p]&&r.get(p)===u)continue;let f=mc(h,u,e);f!==h&&(d===l.cells&&(d=Object.assign(Object.create(null),d)),d[p]=f)}return d===l.cells?l:(s=!0,{...l,cells:d})});return s?{...i,rows:a}:i}function Er(i,e){return i.flatMap(t=>{let n=Er(t.children,e),o=t.props;if(t.type==="image"&&o.src){let r=e(o.src,"image");if(!r&&!n.length)return[];o={...o},r?o.src=r:delete o.src}else t.type==="database"&&o.database&&(o={...o,database:Dr(o.database,e)});return[{...t,props:o,children:n}]})}J();function yc(i,e,t,n){let o=new Set(n);for(let a=e;a<t;a++)o.add(a);let r=[],s=0;for(let a of[...o].sort((l,c)=>l-c))a>s&&r.push(i[s]-i[a]),r.push(a),s=a+1;return s<i.length-1&&r.push(i[s]-i[i.length-1]),r}function Da(i,e){for(let t=i.parentNode;t;t=t instanceof ShadowRoot?t.host:t.parentNode)if(t!==document.body&&t!==document.documentElement&&t instanceof HTMLElement&&/^(auto|scroll)$/.test(getComputedStyle(t).overflowY)&&(e.observe(t),t.scrollHeight>t.clientHeight))return t;return window}var xc={heading:44,code:120,table:240,database:240};function Ea(i,e,t=!0){if(i===e)return!0;if(i.length!==e.length)return!1;let n=-1;for(let s=0;s<e.length;s++)if(i[s]!==e[s]){if(n>=0)return!1;n=s}if(n<0)return!0;let o=i[n],r=e[n];return o.id===r.id&&"children"in o&&"children"in r&&(!t||o.type===r.type)&&Ea(o.children,r.children,!1)}var Ir=class{constructor(e,t,n){this.body=e;this.overscan=t;this.viewport=n;n.windows.add(this),window.addEventListener("resize",this.#s),this.#i=new ResizeObserver(o=>{for(let r of o){let s=r.target,a=getComputedStyle(s),l=(r.borderBoxSize[0]?.blockSize??s.offsetHeight)+parseFloat(a.marginTop)+parseFloat(a.marginBottom),c=s.dataset.blockId??s.dataset.rowId;l>0&&this.#t.get(c)!==l&&(this.#r.set(c,l),this.#s())}}),this.rebindParent(),this.body.style.overflowAnchor="none"}body;overscan;viewport;#e=window;#n=!0;#o=new ResizeObserver(()=>{this.#n=!0,this.#s()});#i;#t=new Map;#r=new Map;#h=[];#l=new Map;#d=new Float64Array(1);#c=0;#s=()=>{this.#c||(this.#c=requestAnimationFrame(()=>{this.#n&&(this.#n=!1,Da(this.body,this.#o)!==this.#e&&this.rebindParent()),this.#c=0,this.refresh()}))};refresh;rebindParent(){this.#e.removeEventListener("scroll",this.#s),this.#o.disconnect(),this.#e=Da(this.body,this.#o),this.#e.addEventListener("scroll",this.#s,{passive:!0}),this.#o.observe(this.body),this.#s()}anchor(e){let t=this.#e instanceof HTMLElement?this.#e.getBoundingClientRect().top:0,n=t+(this.#e instanceof HTMLElement?this.#e.clientHeight:innerHeight),o=this.#e instanceof HTMLElement?this.#e:document.documentElement;if(o.scrollTop>0&&o.scrollTop+o.clientHeight>=o.scrollHeight-1)return()=>{o.scrollTop=o.scrollHeight};for(let{element:r}of e){let s=r.getBoundingClientRect();if(s.bottom>t&&s.top<n)return()=>{r.isConnected&&this.#e.scrollBy(0,r.getBoundingClientRect().top-s.top)}}}has(e){return this.#l.has(e)}observe(e){this.#i.observe(e)}unobserve(e){this.#i.unobserve(e)}destroy(){this.viewport.windows.delete(this),this.#o.disconnect(),this.#i.disconnect(),this.#e.removeEventListener("scroll",this.#s),window.removeEventListener("resize",this.#s),cancelAnimationFrame(this.#c),this.body.style.overflowAnchor=""}#u(e){let t=0,n=this.#h.length;for(;t<n;){let o=t+n>>>1;this.#d[o+1]<=e?t=o+1:n=o}return t}layout(e,t){let n=this.#e,o=(n instanceof HTMLElement?n.getBoundingClientRect().top+n.clientTop:0)-this.body.getBoundingClientRect().top,r=n instanceof HTMLElement?n.clientHeight:window.innerHeight,s=e!==this.#h,a=this.#u(o),l=s&&!Ea(this.#h,e);this.#h=e;let c=0;if(l||this.#r.size){for(let[p,u]of this.#r){let h=this.#t.get(p);!s&&h!==void 0&&this.#l.get(p)<a&&(c+=u-h),this.#t.set(p,u)}if(this.#r.clear(),l){this.#l.clear();let p=(u,h)=>{if(this.#l.set(u.id,h),"children"in u)for(let f of u.children)p(f,h)};e.forEach(p);for(let u of this.#t.keys())this.#l.has(u)||this.#t.delete(u);this.#d.length!==e.length+1&&(this.#d=new Float64Array(e.length+1))}for(let p=0;p<e.length;p++){let u=e[p];this.#d[p+1]=this.#d[p]+(this.#t.get(u.id)??("children"in u?(xc[u.type]??32)+u.children.length*32:34))}}c&&n.scrollBy(0,c);let d=[];for(let p of t){let u=p&&this.#l.get(p);typeof u=="number"&&(d.push(u),u>0&&d.push(u-1),u+1<e.length&&d.push(u+1))}return yc(this.#d,this.#u(o+c-this.overscan),Math.min(e.length,this.#u(o+c+r+this.overscan)+1),d)}};function Mr({virtualize:i},e){return i===!1?1/0:typeof i=="object"?i.threshold??e:e}var mn=class extends Map{#e;#n;#o=[];reveal(e){this.has(e)||this.#e?.refresh([e])}destroy(e=!1){this.#e?.destroy();for(let t of this.values())t.destroy(e);this.clear()}sync(e,t,n,o,r=!0,s,a=n.syncBlockSelection){let l=n.virtualize,c=typeof l=="object"?l:void 0,d=u=>{let h=this.#e,f=!n.isPrinting&&h?h.layout(t,[...s?s():n.blockPins(),...u??[]]):void 0;if(u&&f&&f.length===this.#n?.length&&f.every((x,w)=>x===this.#n[w]))return;this.#n=f;let b=u&&h?.anchor(this.values());for(let x of this.#o)x.remove();if(this.#o.length=0,this.size){let x=new Set(f?f.filter(w=>w>=0).map(w=>t[w].id):t.map(w=>w.id));for(let[w,v]of this)x.has(w)||(h?.unobserve(v.element),v.destroy((!!u||r)&&!!f&&!!h?.has(w)),this.delete(w))}let m=e.firstChild,g=x=>{if(x<0){let C=document.createElement(s?"tr":"div");C.contentEditable="false",C.setAttribute("aria-hidden","true"),C.style.height=-x+"px",e.insertBefore(C,m),this.#o.push(C);return}let w=t[x].id,v=o(x,this.get(w));this.set(w,v),v.element===m?m=m.nextSibling:e.insertBefore(v.element,m),f&&h.observe(v.element)};if(f)f.forEach(g);else for(let x=0;x<t.length;x++)g(x);b?.(),u&&a()},p=Mr(n,300);s||t.length>=p||t.length>1&&l!==!1&&t.reduce((u,h)=>u+("children"in h?h.children.length:0),t.length)>=p?(this.#e??=new Ir(e,Math.max(0,c?.overscanPx??800),n),this.#e.refresh=(u=[])=>d(u)):(this.#e?.destroy(),this.#e=void 0),d()}};ee();ee();var vc={viewBox:"0 0 20 20",width:"20",height:"20",fill:"none",stroke:"currentColor","stroke-width":"1.5","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true",focusable:"false"},wc={viewBox:"0 0 24 24",width:"20",height:"20",fill:"none","aria-hidden":"true",focusable:"false"},oe=(...i)=>({attributes:vc,shapes:i}),Sa=(...i)=>({attributes:wc,shapes:i}),he=i=>["path",{d:i}],le=i=>oe(he(i)),at=i=>Sa(["path",{d:i,stroke:"currentColor","stroke-width":"1.5","stroke-linecap":"round","stroke-linejoin":"round"}]),Ne=(i,e,t)=>["circle",{cx:i,cy:e,r:t,fill:"currentColor",stroke:"none"}],mt=(i,e,t,n,o)=>["rect",{x:i,y:e,width:t,height:n,rx:o}],Sr=(i,e)=>["text",{x:"1.5",y:e,"font-size":"6",fill:"currentColor",stroke:"none","font-weight":"600"},i],yn=i=>oe(["text",{x:"3",y:"14.5","font-size":"10.5","font-weight":"700",fill:"currentColor",stroke:"none","font-family":"Inter, ui-sans-serif, system-ui, sans-serif","letter-spacing":"-0.3"},i]),Ia=he("M7.5 5h9M7.5 10h9M7.5 15h6"),Ma=at("M4 6V4h16v2M12 4v16M8 20h8"),La={text:Ma,h1:yn("H1"),h2:yn("H2"),h3:yn("H3"),h4:yn("H4"),h5:yn("H5"),h6:yn("H6"),bulleted:oe(Ne("3","5","1"),Ne("3","10","1"),Ne("3","15","1"),Ia),numbered:oe(Ia,Sr("1","7"),Sr("2","12"),Sr("3","17")),todo:oe(mt("2.5","2.5","15","15","4"),he("m6 10.2 2.4 2.4L14 7.2")),quote:le("M7.5 5.5H4.8A1.8 1.8 0 0 0 3 7.3v2.2a1.8 1.8 0 0 0 1.8 1.8h1.4c0 2-1 3.2-2.7 3.7M16.5 5.5h-2.7a1.8 1.8 0 0 0-1.8 1.8v2.2a1.8 1.8 0 0 0 1.8 1.8h1.4c0 2-1 3.2-2.7 3.7"),code:le("M7.5 6 3.5 10l4 4M12.5 6l4 4-4 4"),divider:le("M3 10h14"),callout:oe(mt("2.5","3.5","15","13","3.5"),he("M10 8.6v4"),["circle",{cx:"10",cy:"6.2",r:"0.4",fill:"currentColor"}]),page:oe(he("M5.5 3.5h6L15 7v9.5h-9.5z"),he("M11.5 3.5V7H15")),plus:le("M10 4.5v11M4.5 10h11"),drag:oe(Ne("7","5","1.1"),Ne("13","5","1.1"),Ne("7","10","1.1"),Ne("13","10","1.1"),Ne("7","15","1.1"),Ne("13","15","1.1")),copy:oe(mt("7","7","10","10","2.5"),he("M13 4.5A2.5 2.5 0 0 0 10.5 3H6a3 3 0 0 0-3 3v4.5A2.5 2.5 0 0 0 5.5 13")),trash:le("M3.5 5.5h13M8 3.5h4M5.5 5.5l.7 10a2 2 0 0 0 2 1.9h3.6a2 2 0 0 0 2-1.9l.7-10M8.4 9v5M11.6 9v5"),duplicate:oe(mt("6.5","6.5","10","10","2.5"),he("M13.5 6V5A2 2 0 0 0 11.5 3H5A2 2 0 0 0 3 5v6.5A2 2 0 0 0 5 13.5h1")),indent:le("M3 5h14M9 10h8M9 15h8M3 8.5 5.5 11 3 13.5"),outdent:le("M3 5h14M9 10h8M9 15h8M6 8.5 3.5 11 6 13.5"),bold:at("M7 4h6a4 4 0 0 1 0 8H7zm0 8h7a4 4 0 0 1 0 8H7z"),italic:at("M10 4h9m-4.5 0-5 16M5 20h9"),underline:at("M7 4v7a5 5 0 0 0 10 0V4M4.5 20h15"),strike:at("M15.7 5.6A4.2 4.2 0 0 0 8 9m7 5a4.2 4.2 0 0 1-7.4 3.8M4 11.7h16"),inlineCode:at("M14 5l-4 14M6.6 8.6 3 12.2l3.6 3.6m10.8-7.2 3.6 3.6-3.6 3.6"),link:at("M13 6l1-1a3.55 3.55 0 0 1 5 5l-3.5 3.5a3.55 3.55 0 0 1-5 0M11 18l-1 1a3.55 3.55 0 0 1-5-5l3.5-3.5a3.55 3.55 0 0 1 5 0"),check:le("m4 10.5 4 4L16 5.5"),chevron:le("m6 8 4 4 4-4"),more:oe(Ne("4.5","10","1.2"),Ne("10","10","1.2"),Ne("15.5","10","1.2")),arrowLeft:le("M16 10H4M8.5 5.5 4 10l4.5 4.5"),arrowRight:le("M4 10h12M11.5 5.5 16 10l-4.5 4.5"),arrowUp:le("M10 16V4M5.5 8.5 10 4l4.5 4.5"),arrowDown:le("M10 4v12M5.5 11.5 10 16l4.5-4.5"),x:le("m5 5 10 10M15 5 5 15"),table:oe(mt("2.5","3.5","15","13","2.5"),he("M2.5 8h15M8 3.5v13M13 3.5v13M2.5 12.5h15")),database:oe(["ellipse",{cx:"10",cy:"5.2",rx:"6.5",ry:"2.7"}],he("M3.5 5.2v9.6c0 1.5 2.9 2.7 6.5 2.7s6.5-1.2 6.5-2.7V5.2M3.5 10c0 1.5 2.9 2.7 6.5 2.7s6.5-1.2 6.5-2.7")),hash:le("M7.5 3.5 6 16.5M13 3.5l-1.5 13M3.5 7.5h13M3 12.5h13"),calendar:oe(mt("3","4.5","14","12.5","2.5"),he("M3 8.5h14M6.5 3v3M13.5 3v3")),tag:oe(he("M3.5 9.2V4.2a1 1 0 0 1 1-1h5l7.1 7.1a1.5 1.5 0 0 1 0 2.1l-4.9 4.9a1.5 1.5 0 0 1-2.1 0L3.5 9.2Z"),["circle",{cx:"7",cy:"6.9",r:"1"}]),file:oe(he("M5 3.5h6.5L15.5 7v9.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 5 3.5Z"),he("M11 3.5V7h4")),user:oe(["circle",{cx:"10",cy:"6.5",r:"3"}],he("M4.5 16.5c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8")),checkboxSquare:oe(mt("3","3","14","14","3.5"),he("m6.3 10.2 2.4 2.4 5-5")),sortAsc:le("M6 15V5M3 8l3-3 3 3M11 7h6M11 10.5h4M11 14h2"),sortDesc:le("M6 5v10M3 12l3 3 3-3M11 7h2M11 10.5h4M11 14h6"),trashSmall:le("M4 6h12M8 3.5h4M6 6l.6 9.5a1.5 1.5 0 0 0 1.5 1.4h3.8a1.5 1.5 0 0 0 1.5-1.4L14 6"),alignLeft:at("M5 6h15M5 12h8M5 18h11"),alignCenter:at("M4.5 6h15M8 12h8M6 18h12"),alignRight:at("M5 6h15M12 12h8M9 18h11"),clock:oe(["circle",{cx:"10",cy:"10",r:"7"}],he("M10 6v4.3l2.8 1.7")),highlight:Sa(["path",{fill:"#7C3AED",d:"M6 16.5 8 18.5 6.5 20 3 19.5Z"}],["path",{stroke:"#7A7A7A","stroke-width":"1.5","stroke-linejoin":"round",d:"M6 15.5 7.5 14Q6 12 8 10.5L16 4a2 2 0 0 1 2.5 0l2 2a2 2 0 0 1 0 2.5l-6.5 8q-1.5 2-3.5.5L9 18.5ZM9 10l5.5 5.5"}]),turnInto:Ma,filter:le("M3.5 5.5h13M6 10h8M8.5 14.5h3"),search:oe(["circle",{cx:"8.8",cy:"8.8",r:"5.3"}],he("m12.8 12.8 4.2 4.2")),expand:le("M3.5 7V3.5H7M13 3.5h3.5V7M16.5 13v3.5H13M7 16.5H3.5V13"),progress:oe(mt("2.5","7","15","6","3"),["rect",{x:"4",y:"8.5",width:"7.5",height:"3",rx:"1.5",fill:"currentColor",stroke:"none"}]),image:oe(mt("2.5","4","15","12","2"),Ne("7.2","8.2","1.2"),he("m4.5 14 3.5-3.5 2.5 2.5 2.2-2.2 2.8 3.2"))};function Ra(i,e){let t=i.shapes.map(n=>e(...n));return e("svg",i.attributes,t)}var kc=Object.fromEntries(Object.entries(La).map(([i,e])=>[i,Ra(e,(t,n,o)=>{let r=`<${t}`;for(let[s,a]of Object.entries(n))r+=` ${s}="${a}"`;return o===void 0?`${r}/>`:`${r}>${typeof o=="string"?o:o.join("")}</${t}>`})]));function Qe(i){let e=La[i];return e.template??=Ra(e,(t,n,o)=>{let r=document.createElementNS("http://www.w3.org/2000/svg",t);for(let[s,a]of Object.entries(n))r.setAttribute(s,a);return typeof o=="string"?r.textContent=o:o&&r.append(...o),r}),e.template.cloneNode(!0)}function me(i,e){let t=y("span",e);return t.append(Qe(i)),t}function Xn(i,e){switch(i){case"heading":return`h${e??1}`;case"bulleted":case"numbered":case"todo":case"quote":case"callout":case"code":case"divider":case"page":case"table":return i;default:return"text"}}function R(i,e={}){let t=document.createElement("button");if(t.type="button",i&&(t.className=i),e.icon!==void 0?t.append(Qe(e.icon)):e.text!==void 0&&(t.textContent=e.text),e.label!==void 0&&t.append(y("span",e.labelClass,e.label)),e.title&&(t.title=e.title),e.ariaLabel&&t.setAttribute("aria-label",e.ariaLabel),e.disabled!==void 0&&(t.disabled=e.disabled),e.dataset)for(let[n,o]of Object.entries(e.dataset))t.dataset[n]=o;return t}J();ee();var Cc=["text","typescript","javascript","tsx","jsx","json","html","css","python","go","rust","sql","bash","markdown","yaml"],Tc=[{value:"info",label:"Info"},{value:"success",label:"Success"},{value:"warning",label:"Warning"},{value:"danger",label:"Danger"}];function Ba(i,e,t=e){return R(`nb-gutter-btn nb-${i}`,{icon:i==="add"?"plus":"drag",ariaLabel:e,title:t})}var Jn=class extends mn{syncBlocks(e,t,n,o,r,s=!0){let a=0,l=-1;this.sync(t,n,r,(c,d)=>{let p=n[c];if(p.type==="numbered"&&l!==c-1){a=0;for(let h=c-1;h>=0&&n[h].type==="numbered";h--)a++}l=c,a=p.type==="numbered"?a+1:0;let u={depth:o,index:c,number:a};return d?(d.update(p,u,!1,s),d):new Lr(e,p,u,r)},s)}},Lr=class{constructor(e,t,n,o){this.display=o;this.#e=e,this.block=t,this.id=t.id,e.registerView(this),this.element=y("div","nb-block"),this.element.dataset.blockId=t.id,this.#n=y("div","nb-row");let r=y("div","nb-gutter");r.contentEditable="false",r.append(Ba("add",e.t("Add block below")),Ba("drag",e.t("Drag to move, click for actions"),e.t("Drag to move · click for actions"))),this.#o=y("div","nb-marker"),this.#o.contentEditable="false",this.#i=y("div","nb-content"),this.#n.append(r,this.#o,this.#i),this.#t=y("div","nb-children"),this.element.append(this.#n,this.#t),this.update(t,n,!0)}display;element;id;block;#e;#n;#o;#i;#t;#r=null;#h=null;#l=null;#d=null;#c=null;#s=null;#u=null;#p=null;#M;#k=null;#D=null;#b;#x=null;#A="";update(e,t,n=!1,o=!0){let r=this.block,s=!this.#x||this.#x.depth!==t.depth||this.#x.number!==t.number;if(!n&&r===e&&!s)return;this.block=e,this.#x=t,e.props.collapsed&&r.props.collapsed&&this.display.revealed.has(r.props)&&this.display.revealed.add(e.props);let a=n||r.type!==e.type;if(a&&this.#m(e),(a||s||r.props.level!==e.props.level||r.props.checked!==e.props.checked||r.props.tone!==e.props.tone||r.props.collapsed!==e.props.collapsed||e.props.collapsed&&r.props!==e.props||r.props.align!==e.props.align)&&(this.element.dataset.type=e.type,this.element.dataset.depth=String(t.depth),e.type==="heading"?this.element.dataset.level=String(e.props.level??1):delete this.element.dataset.level,e.type==="todo"?this.element.dataset.checked=String(!!e.props.checked):delete this.element.dataset.checked,e.type==="callout"?this.element.dataset.tone=e.props.tone??"info":delete this.element.dataset.tone,e.props.collapsed&&!this.display.revealed.has(e.props)?this.element.dataset.collapsed="true":delete this.element.dataset.collapsed,e.props.align?this.#i.style.textAlign=e.props.align:this.#i.style.removeProperty("text-align")),this.#F(t),e.type==="database"&&this.#k&&this.#k.update(e.props.database??ot({variant:"database"})),e.type==="table"&&this.#D&&this.#D.update(e.props.table??Xe()),!a&&r!==e&&ve(e.type)&&this.renderCustomBlock(),this.#r&&(a||r.text!==e.text)&&this.renderRuns(),this.#h&&this.#N(e.props.language??"text"),this.#l&&(this.#l.value=e.props.tone??"info"),e.type==="page"&&this.#d&&this.#I(e),e.type==="image"&&((n||r.props.src!==e.props.src)&&this.#v(e),this.#p&&!this.#p.matches(":focus"))){let l=e.props.caption??"";this.#p.textContent!==l&&(this.#p.textContent=l)}(e.children.length||this.#b)&&(n||s||r.children!==e.children)&&(this.#b??=new Jn).syncBlocks(this.#e,this.#t,e.children,t.depth+1,this.display,o)}#V(){this.#M?.abort(),this.#M=void 0}renderCustomBlock(){let e=this.block;if(!ve(e.type))return;this.#V();let t=this.display.custom.get(e.type),n=y("div","nb-custom",e.type);if(n.contentEditable="false",t)try{this.#M=new AbortController,n.replaceChildren(t(e,this.#e.readonly,this.#M.signal))}catch{this.#V()}this.#i.replaceChildren(n)}#w(e){let t=this.display.renderers.load(e,this.#e,this,this.display.isPrinting,()=>{this.deferredView===t&&this.#m(this.block)});this.deferredView=t,this.#i.append(t.element)}#m(e){if(this.#V(),this.deferredView?.dispose(),this.deferredView=null,this.#k?.destroy(),this.#k=null,this.#D?.destroy(),this.#D=null,this.#r=null,this.#h=null,this.#l=null,this.#d=null,this.#c=null,this.#s=null,this.#u=null,this.#p=null,this.#i.replaceChildren(),ve(e.type)){this.renderCustomBlock();return}if(e.type==="page"){let n=y("div","nb-page-link");n.contentEditable="false",n.tabIndex=0,n.setAttribute("role","link");let o=y("span","nb-page-icon"),r=y("span","nb-page-label"),s=y("span","nb-page-arrow");s.setAttribute("aria-hidden","true"),s.textContent="↗",n.append(o,r,s),n.addEventListener("click",a=>{a.preventDefault(),a.stopPropagation(),this.#E()}),n.addEventListener("keydown",a=>{se(a)||a.key!=="Enter"&&a.key!==" "||(a.preventDefault(),a.stopPropagation(),this.#E())}),this.#d=n,this.#c=o,this.#s=r,this.#i.append(n),this.#I(e);return}if(e.type==="table"){let n=this.#e,o=this.id,r=this.display.renderers.table;if(!r)return this.#w("table");let s=new r({t:n.t,get readonly(){return n.readonly},leaveGrid:a=>n.leaveGrid(o,a),resolvePage:a=>n.pageInfo(a),commit:(a,l)=>n.updateTable(o,a,l),undo:()=>n.undoTable(),redo:()=>n.redoTable(),focusAfterHistory:()=>n.focusAfterTableHistory(o)},e.props.table??Xe());this.#D=s,this.#i.append(s.element);return}if(e.type==="database"){let n=this.#e,o=this.id,r=this.display.renderers.database;if(!r)return this.#w("database");let s=new r({t:n.t,get readonly(){return n.readonly},get uploadImage(){return n.uploadImage},leaveGrid:a=>n.leaveGrid(o,a),resolvePage:a=>n.pageInfo(a),databaseId:o,get pageId(){return n.doc.id},resolveDatabase:(a,l)=>n.resolveDatabase(a,l),databaseTargets:a=>n.databaseTargets(a),observeDatabases:a=>n.observeDatabases(a),mediaUrl:(a,l,c)=>n.mediaUrl(a,l,c),commit:(a,l)=>n.updateDatabase(o,a,l),undo:()=>n.undoDatabase(),redo:()=>n.redoDatabase(),focusAfter:()=>n.focusAfterBlock(o)},e.props.database??ot({variant:"database"}),this.display.databases.get(o),this.display);this.display.databases.delete(o),this.#k=s,this.#i.append(s.element);return}if(e.type==="divider"){let n=y("div","nb-divider");n.contentEditable="false",this.#i.append(n);return}if(e.type==="image"){this.#u=document.createElement("div"),this.#i.append(this.#u),this.#v(e);return}let t=y("div","nb-text");if(this.#r=t,this.#i.append(t),e.type==="code"){let n=y("select","nb-code-lang");n.contentEditable="false",n.disabled=this.#e.readonly,n.setAttribute("aria-label",this.#e.t("Code language"));for(let o of Cc){let r=document.createElement("option");r.value=o,r.textContent=o,n.append(r)}n.addEventListener("change",()=>{this.#e.setCodeLanguage(this.id,n.value)}),this.#h=n,this.#i.append(n),this.#N(e.props.language??"text")}if(e.type==="callout"){let n=y("select","nb-callout-tone");n.contentEditable="false",n.disabled=this.#e.readonly,n.setAttribute("aria-label",this.#e.t("Callout tone"));for(let o of Tc){let r=document.createElement("option");r.value=o.value,r.textContent=this.#e.t(o.label),n.append(r)}n.value=e.props.tone??"info",n.addEventListener("change",()=>{this.#e.setCalloutTone(this.id,n.value)}),this.#l=n,this.#i.append(n)}}renderRuns(){let e=this.#r;e&&Je(e,this.block.text,t=>this.#e.pageInfo(t))}#E(){let e=this.block.props.pageId;e&&(this.#e.setFocusedBlock(this.id),this.#e.openPage(e))}#I(e){if(!this.#d||!this.#c||!this.#s)return;let t=e.props.pageId??"",n=t?this.#e.pageInfo(t):null,o=(n?.title??e.props.pageTitle??"").trim()||(t?this.#e.t("Untitled page"):this.#e.t("Missing page")),r=n?.icon??e.props.pageIcon;r?this.#c.textContent=r:this.#c.replaceChildren(Qe("page")),this.#s.textContent=o,this.#d.dataset.pageId=t,this.#d.dataset.missing=String(!t),this.#d.title=t?o:this.#e.t("Missing page link"),this.#d.setAttribute("aria-label",t?this.#e.t("Open page: {name}",o):this.#e.t("Missing page link"))}refreshPageLink(){this.block.type==="page"&&this.#I(this.block)}focusPageLink(){this.#d?.focus()}#N(e){let t=this.#h;if(t){if(e!=="ts"&&!Array.from(t.options).some(n=>n.value===e)){let n=document.createElement("option");n.value=e,n.textContent=e,t.append(n)}t.value=e==="ts"?"typescript":e}}#F(e){let t=this.block,n=e.number,o=[t.type,t.props.checked?"1":"0",n,t.children.length,t.type==="callout"?t.props.tone??"info":""].join("|");if(o!==this.#A)switch(this.#A=o,this.#o.replaceChildren(),this.#o.style.display="",t.type){case"bulleted":{let r=document.createElement("span");r.className=t.children.length>0?"nb-bullet nb-bullet-open":"nb-bullet",this.#o.append(r);break}case"numbered":{let r=y("span","nb-number");r.textContent=String(e.number),this.#o.append(r);break}case"todo":{let r=R("nb-checkbox");r.setAttribute("role","checkbox"),r.setAttribute("aria-checked",String(!!t.props.checked)),r.setAttribute("aria-label",t.props.checked?this.#e.t("Mark as not done"):this.#e.t("Mark as done")),r.append(Qe("check")),r.addEventListener("mousedown",s=>s.preventDefault()),r.addEventListener("click",s=>{s.preventDefault(),s.stopPropagation(),this.#e.toggleTodo(this.id)}),this.#o.append(r);break}case"callout":this.#o.append(Qe("callout"));break;default:this.#o.style.display="none";break}}refreshMedia(){this.block.type==="image"&&this.#v(this.block,!0),this.#k?.render()}#S(e){let t=e.textContent??"";t!==(this.block.props.caption??"")&&this.#e.setImage(this.id,{caption:t})}#v(e,t=!1){if(!this.#u)return;let n=this.#e.mediaUrl(e.props.src,"image");if(t&&this.#p){if(n!==null){let s=this.#u.firstElementChild;s.getAttribute("src")!==n&&(s.alt=e.props.alt??"",s.src=n);return}this.#S(this.#p)}if(this.#u.replaceChildren(),this.#p=null,n===null){let s=y("div","nb-image-placeholder");s.contentEditable="false";let a=y("div","nb-image-placeholder-row"),l=y("input","nb-image-input");l.type="url",l.placeholder=this.#e.t("Paste an image URL…"),l.setAttribute("aria-label",this.#e.t("Image URL"));let c=y("button","nb-link-apply");c.type="button",c.textContent=this.#e.t("Add image");let d=()=>{let u=l.value.trim();u&&this.#e.setImage(this.id,{src:u})};c.addEventListener("click",u=>{u.preventDefault(),d()}),l.addEventListener("keydown",u=>{se(u)||u.key==="Enter"&&(u.preventDefault(),d())}),l.addEventListener("mousedown",u=>u.stopPropagation()),a.append(l,c);let p=y("div","nb-image-hint");p.textContent=this.#e.t("Use a direct image link (https://…/photo.jpg)."),s.append(a,p),this.#u.append(s);return}let o=y("img","nb-image");o.src=n,o.alt=e.props.alt??"",o.loading="lazy",o.draggable=!1,o.contentEditable="false",o.addEventListener("error",()=>{o.alt=this.#e.t("Image failed to load")});let r=y("div","nb-caption");r.contentEditable=this.#e.readonly?"false":"true",r.tabIndex=this.#e.readonly?-1:0,r.dataset.placeholder=this.#e.t("Write a caption…"),r.spellcheck=!0,r.textContent=e.props.caption??"",r.addEventListener("blur",()=>this.#S(r)),r.addEventListener("keydown",s=>{se(s)||s.key==="Enter"&&(s.preventDefault(),r.blur())}),r.addEventListener("paste",s=>{s.preventDefault();let a=s.clipboardData?.getData("text/plain")??"";document.execCommand("insertText",!1,a.replace(/\r?\n/gu," "))}),this.#p=r,this.#u.append(o,r)}get textElement(){return this.#r}setPlaceholder(e){this.#r&&(this.#r.dataset.placeholder??"")!==e&&(this.#r.dataset.placeholder=e)}focusFirstCell(){this.deferredView?.element.focus(),this.#D?.focusFirstCell(),this.#k?.focusFirstCell()}focusImageInput(){this.#u?.querySelector("input.nb-image-input")?.focus()}focusImageCaption(){this.#p?.focus()}setReadonly(e){if(this.renderCustomBlock(),this.#D?.setReadonly(e),this.#h&&(this.#h.disabled=e),this.#l&&(this.#l.disabled=e),this.#p&&(this.#p.contentEditable=e?"false":"true",this.#p.tabIndex=e?-1:0),this.#k?.setReadonly(e),this.#b)for(let t of this.#b.values())t.setReadonly(e)}caretOffset(){let e=this.#r;if(!e)return 0;let t=Oe(this.element.getRootNode());return!t||!e.contains(t.startContainer)?0:fe(e,t.startContainer,t.startOffset)}destroy(e=!1){this.#V(),this.deferredView?.dispose(),this.deferredView=null,e&&this.#k&&this.display.databases.set(this.id,this.#k.localState),this.#k?.destroy(),this.#k=null,this.#D?.destroy(),this.#D=null,this.#b?.destroy(e),this.#e.unregisterView(this.id),this.element.remove()}};ee();ee();function Mo(i,e,t){i.setAttribute("aria-keyshortcuts","Alt+ArrowLeft Alt+ArrowRight"),i.addEventListener("keydown",n=>{if(!n.altKey||se(n)||!["ArrowLeft","ArrowRight"].includes(n.key))return;n.preventDefault(),n.stopPropagation();let o=i.getRootNode(),r=Array.from(o.querySelectorAll(e)).indexOf(i);t(n.key==="ArrowRight"?10:-10),o.querySelectorAll(e)[r]?.focus()})}function yt(i,e){return{left:i,right:i,top:e,bottom:e}}function lt(i,e,t={}){let n=i.offsetWidth,o=i.offsetHeight,r=t.marginX??t.margin??8,s=t.marginY??t.margin??8,a=t.gap??6,l=t.align??"start",c=t.side??"below",d=t.fallback??"flip",p=l==="center"?e.left+(e.right-e.left)/2-n/2:e.left;p=Math.max(r,Math.min(p,window.innerWidth-n-r));let u;if(c==="above")u=e.top-o-a,u<s&&(u=e.bottom+a);else if(u=e.bottom+a,u+o>window.innerHeight-s){let h=e.top-o-a;u=d==="clamp"&&h<s?Math.max(s,window.innerHeight-o-s):Math.max(s,h)}i.style.left=`${Math.round(p)}px`,i.style.top=`${Math.round(u)}px`}function Yt(i){let e=i.pointerTarget??window,t=new AbortController,{signal:n}=t,o={signal:n,capture:!0},r=s=>{let a=s.composedPath();a.includes(i.element)||i.trigger&&a.includes(i.trigger)||i.onDismiss()};if(e.addEventListener("pointerdown",r,o),i.scroll){let s=a=>{!i.dismissOnInsideScroll&&a.composedPath().includes(i.element)||i.onDismiss()};window.addEventListener("scroll",s,{...o,passive:!0})}if(i.resize&&window.addEventListener("resize",()=>i.onDismiss(),{signal:n}),i.escape!==!1){let s=a=>{a.key!=="Escape"||se(a)||(a.preventDefault(),a.stopPropagation(),i.onDismiss(a))};window.addEventListener("keydown",s,o)}return()=>t.abort()}function Ze(i,e,t,n){if(i.aborted)return;let o=new AbortController,{signal:r}=o;i.addEventListener("abort",()=>{n?.(),o.abort()},{once:!0,signal:r}),window.addEventListener("pointermove",e,{signal:r});let s=a=>{o.abort(),t(a)};window.addEventListener("pointerup",s,{signal:r}),window.addEventListener("pointercancel",s,{signal:r})}function So(i){let e=document.createElement("div");e.className=i.className,e.append(i.content),i.host.append(e);let t=i.anchor instanceof Element?i.anchor.getBoundingClientRect():i.anchor;lt(e,t,i.place);let n=Yt({element:e,onDismiss:i.onDismiss,...i.dismiss});return{element:e,cleanup:n}}ee();function Rr(i){return i.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/gu,"")}function Aa(i,e){let t=Rr(i),n=0;for(let o of e){let r=t.indexOf(o,n);if(r<0)return!1;n=r+o.length}return!0}var Lo=class{constructor(e,t,n,o){this.t=n;this.composing=o;this.#e=e,this.#n=t,this.element=y("div","nb-menu"),this.element.id="nb-menu",this.element.setAttribute("role","menu"),this.element.tabIndex=-1,this.element.addEventListener("mousemove",r=>{let s=r.target?.closest("[data-index]");if(!s)return;let a=Number(s.dataset.index??"-1");a>=0&&this.#A(a)}),this.element.addEventListener("pointerdown",r=>{r.pointerType!=="touch"&&(r.preventDefault(),this.#u(r))}),this.element.addEventListener("click",r=>this.#u(r))}t;composing;element;#e;#n;#o=[];#i=[];#t=0;#r=!1;#h=!1;#l="";#d;#c=null;#s=null;#u(e){let t=e.target?.closest("[data-index]");if(!t)return;let n=Number(t.dataset.index??"-1"),o=this.#i[n];o&&this.#V(o)}get query(){return this.#l}get isOpen(){return this.#r}open(e){this.close(!1),this.#o=e.items,this.#h=e.filterable??!1,this.#l=e.query??"",this.#s=this.#e.activeElement,this.#s?.setAttribute("aria-controls",this.element.id),this.#d=e.onClose,this.element.style.width=`${e.width??322}px`,this.element.style.visibility="hidden",this.element.style.left="0px",this.element.style.top="0px",this.#n.append(this.element),this.#D(),this.#M(e.anchor),this.element.style.visibility="",this.#r=!0,this.#e.addEventListener("keydown",this.#w,!0),this.#c=Yt({element:this.element,pointerTarget:this.#e,escape:!1,scroll:!0,resize:!0,onDismiss:()=>this.close()})}setItems(e){this.#o=[...e],this.#D(),this.#r&&this.#k()}setQuery(e){this.#h&&e!==this.#l&&(this.#l=e,this.#D(),this.#r&&this.#k())}close(e=!0){if(!this.#r)return;this.#r=!1,this.#x(),this.#s?.removeAttribute("aria-controls"),this.#s=null,this.element.remove(),this.#e.removeEventListener("keydown",this.#w,!0),this.#c?.(),this.#c=null;let t=this.#d;this.#d=void 0,e&&t?.()}#p=null;#M(e){this.#p=e,this.#k()}#k(){let e=this.#p;e&&lt(this.element,e,{align:"start",side:"below",gap:6,margin:10,fallback:"clamp"})}#D(){let e=Rr(this.#l);this.#i=e?this.#o.filter(t=>Aa(t.label,e)||t.englishLabel&&Aa(t.englishLabel,e)||t.keywords?.some(n=>Rr(n).includes(e))):this.#o,this.#t=Math.min(this.#t,Math.max(0,this.#i.length-1)),this.#b()}#b(){let e=document.createDocumentFragment();if(this.#i.length===0){this.#x(),e.append(y("div","nb-menu-empty",this.t("No results"))),this.element.replaceChildren(e);return}let t;this.#i.forEach((n,o)=>{n.group&&n.group!==t&&(t=n.group,e.append(y("div","nb-menu-group",n.group)));let r=y("div","nb-menu-item");r.dataset.index=String(o),r.dataset.active=String(o===this.#t),r.setAttribute("role","menuitem"),r.id=`nb-menu-item-${o}`;let s=y("span","nb-menu-icon");s.append(typeof n.icon=="string"?Qe(n.icon):y("span",void 0,n.icon.text));let a=y("span","nb-menu-copy");a.append(y("span","nb-menu-label",n.label)),n.description&&a.append(y("span","nb-menu-desc",n.description)),r.append(s,a),n.shortcut&&r.append(y("span","nb-menu-key",n.shortcut)),e.append(r)}),this.element.replaceChildren(e),this.#x(this.#t)}#x(e){for(let t of[this.element,this.#s])e===void 0?t?.removeAttribute("aria-activedescendant"):t?.setAttribute("aria-activedescendant",`nb-menu-item-${e}`)}#A(e){if(e===this.#t)return;this.#t=e,this.#x(e);for(let n of Array.from(this.element.querySelectorAll("[data-index]")))n.dataset.active=String(Number(n.dataset.index)===e);this.element.querySelector(`[data-index="${e}"]`)?.scrollIntoView({block:"nearest"})}#V(e){this.close(),e.action()}#w=e=>{if(!this.#r||this.composing(e))return;let t=this.#i.length,n=e.key;if(["ArrowDown","ArrowUp","Home","End","Enter","Escape","Tab"].includes(n)){if(e.preventDefault(),e.stopPropagation(),n==="Escape")this.close();else if(n==="Enter"){let o=this.#i[this.#t];o&&this.#V(o)}else if(t&&n!=="Tab"){let o=n==="ArrowDown"?1:-1;this.#A(n==="Home"?0:n==="End"?t-1:(this.#t+o+t)%t)}}}};J();function Dc(i,e){return`${i?"⌘":""}${e}`}function Ro(i){let e=i.getFullYear(),t=String(i.getMonth()+1).padStart(2,"0"),n=String(i.getDate()).padStart(2,"0");return`${e}-${t}-${n}`}function Ec(i){let e=String(i.getHours()).padStart(2,"0"),t=String(i.getMinutes()).padStart(2,"0");return`${Ro(i)} ${e}:${t}`}function Pa(i,e){let t=new Date(i);return t.setDate(t.getDate()+e),t}var Ha="Basic blocks",Ic=[{type:"paragraph",label:"Text",group:Ha,keywords:["plain","p"],shortcut:"⌥0"},...[1,2,3,4,5,6].map(i=>({type:"heading",level:i,label:`Heading ${i}`,group:Ha,keywords:[`h${i}`,...i===1?["title"]:i===2?["subtitle"]:[]],shortcut:`⌥${i}`})),{type:"bulleted",label:"Bulleted list",group:"Lists",keywords:["bullet","ul","unordered"]},{type:"numbered",label:"Numbered list",group:"Lists",keywords:["number","ol","ordered"]},{type:"todo",label:"To-do list",group:"Lists",keywords:["task","checkbox","check"]},{type:"quote",label:"Quote",group:"Blocks",keywords:["blockquote","citation"]},{type:"code",label:"Code block",group:"Blocks",keywords:["code","pre","snippet"]},{type:"divider",label:"Divider",group:"Blocks",keywords:["hr","line","separator"],description:"Visually separate content"},{type:"callout",label:"Callout",group:"Blocks",keywords:["note","info","warning"]}];function Na(i,e){for(let t of i){let n=e(t.label);n!==t.label&&(t.englishLabel=t.label,t.label=n),t.description&&t.group!=="Date"&&(t.description=e(t.description)),t.group&&(t.group=e(t.group))}return i}function Fa(i){let e=/\bMac\b|\biPad\b|\biPhone\b/u.test(navigator.platform),t=Ic.map(({type:r,level:s,shortcut:a,...l})=>({...l,icon:Xn(r,s),...a&&{shortcut:Dc(e,a)},action:()=>i.convert(r,s?{level:s}:{})})),n=(r,s,a,l)=>({label:r,icon:a,group:"Alignment",keywords:["align",s,r.toLowerCase()],shortcut:l,action:()=>i.alignBlock(s)});t.push(n("Align left","left","alignLeft","⇧L"),n("Align center","center","alignCenter","⇧E"),n("Align right","right","alignRight","⇧R"));let o=(r,s,a)=>({label:r,description:a(),icon:s,group:"Date",keywords:["date","time",r.toLowerCase()],action:()=>i.insertText(a())});return t.push(o("Today","calendar",()=>Ro(new Date)),o("Tomorrow","calendar",()=>Ro(Pa(new Date,1))),o("Yesterday","calendar",()=>Ro(Pa(new Date,-1))),o("Now","clock",()=>Ec(new Date))),t.push({label:"Table",description:"Simple editable table",icon:"table",group:"Data",keywords:["grid","spreadsheet","sheet","rows"],action:()=>i.convert("table")},{label:"Database",description:"Rows with typed properties",icon:"database",group:"Data",keywords:["properties","data","table","records","select"],action:()=>i.convert("database",{database:ot({variant:"database"})})}),i.linkPage&&t.push({label:"Link page",description:"Insert a link to another page",icon:"page",group:"Pages",keywords:["page","link","link-page","wiki","reference","subpage","[["],action:()=>i.linkPage?.()}),i.createPage&&t.push({label:"New page",description:"Create and link a new page",icon:"plus",group:"Pages",keywords:["page","new","new-page","subpage","create","doc"],action:()=>i.createPage?.()}),t.push({label:"Move Up",description:"Move this block one position up",icon:"arrowUp",group:"Actions",keywords:["move","up","moveup","shift","reorder"],action:()=>i.moveBlock("before")},{label:"Move Down",description:"Move this block one position down",icon:"arrowDown",group:"Actions",keywords:["move","down","movedown","shift","reorder"],action:()=>i.moveBlock("after")},{label:"Copy",description:"Copy this block to the clipboard",icon:"copy",group:"Actions",keywords:["copy","clipboard","duplicate"],action:()=>i.copyBlock()}),Na(t,i.t)}function Oa(i){let e=i.block,t=e.id,n=[];for(let s of qn){let a=e.type===s.type&&(s.type!=="heading"||(e.props.level??1)===(s.level??1));n.push({label:s.label,icon:Xn(s.type,s.level),group:"Turn into",...a?{description:"Current type"}:{},action:()=>{let l=i.pointFromCaret(),c=st(i.getDoc(),t,s.type,s.level?{level:s.level}:{});i.commit(c,{anchor:l,focus:l})}})}let o=(s,a,l,c)=>({label:s,icon:a,group:"Actions",action:l,...c&&{shortcut:c}}),r=s=>{let a=i.pointFromCaret();i.commit(s(i.getDoc(),t),{anchor:a,focus:a})};return n.push({...o("Copy","copy",()=>i.copyBlock(i.pointFromCaret().offset)),description:"Copy this block to the clipboard"},o("Copy link","link",i.copyLink),o("Duplicate","duplicate",()=>{let s=qe(e),a=He(i.getDoc(),t,s,"after"),l={blockId:s.id,offset:0};i.commit(a,{anchor:l,focus:l}),i.focusBlock(s.id,0)},"⌘D"),o("Copy as Markdown","copy",i.copyMarkdown),o("Indent","indent",()=>r(zn),"Tab"),o("Outdent","outdent",()=>r(pn),"⇧Tab"),o("Delete","trash",i.deleteBlock)),Na(n,i.t)}function Va(i){let{t:e,count:t}=i,n=e("Selected ({count} blocks)",t),o=(r,s,a,l)=>({group:n,label:e(r,t),icon:s,shortcut:a,action:l});return[o("Copy {count} blocks","copy","⌘C",i.copyBlocks),{group:n,label:e("Copy as Markdown"),icon:"copy",action:i.copyMarkdown},o("Duplicate {count} blocks","duplicate","⌘D",i.duplicateBlocks),o("Delete {count} blocks","trash","⌫",i.deleteBlocks)]}var Bo=[{key:"bold",tag:"strong",label:"Bold",icon:"bold",shortcut:"B"},{key:"italic",tag:"em",label:"Italic",icon:"italic",shortcut:"I"},{key:"underline",tag:"u",label:"Underline",icon:"underline",shortcut:"U"},{key:"strike",tag:"s",label:"Strikethrough",icon:"strike",shortcut:"S"},{key:"code",tag:"code",label:"Inline code",icon:"inlineCode",shortcut:"E"}];ee();J();var xn=class{element;onHide=null;#e;#n;#o;#i=new Set;#t=-1;#r=null;#h=null;#l=!1;constructor(e,t){this.#e=e,this.#n=[...t.rows],this.#o=t.selectable??!1,this.element=document.createElement("div"),this.element.className=`nb-popover ${t.className??""}`.trim(),this.element.setAttribute("role","menu"),this.element.setAttribute("aria-label",t.ariaLabel);let n;for(let o of this.#n){if(o.section&&o.section!==n){let r=document.createElement("div");r.className="nb-popover-heading",r.textContent=o.section,this.element.append(r),n=o.section}o.element.dataset.rowKey=o.key,this.element.append(o.element)}this.element.addEventListener("pointerdown",o=>{o.target?.closest("[data-row-key]")&&o.preventDefault()}),this.element.addEventListener("click",o=>{let r=o.target?.closest("[data-row-key]");if(!r)return;let s=this.#n.find(a=>a.element===r);s&&(o.preventDefault(),this.#M(s))})}get isVisible(){return this.#l}show(e,t,n){this.hide(),this.#h=n;let o=this.#n.findIndex(r=>this.#i.has(r.key));this.#t=o>=0?o:-1,this.#c(),this.#e.append(this.element),this.#l=!0,this.element.style.visibility="hidden",this.#d(e),this.element.style.visibility="",this.#r=Yt({element:this.element,trigger:t,onDismiss:()=>this.hide()}),window.addEventListener("keydown",this.#k,!0)}setSelected(e){this.#i=new Set(e),this.#l&&this.#s()}hide(){this.#l&&(this.#l=!1,this.element.remove(),this.#h=null,this.#r?.(),this.#r=null,window.removeEventListener("keydown",this.#k,!0),this.onHide?.())}#d(e){lt(this.element,e,{align:"center",side:"below",gap:6,margin:8})}#c(){this.#s(),this.#u()}#s(){if(this.#o)for(let e of this.#n){let t=this.#i.has(e.key);e.element.dataset.selected=String(t),e.element.setAttribute("aria-checked",String(t))}}#u(){this.#n.forEach((e,t)=>{e.element.dataset.focus=String(t===this.#t)})}#p(e){let t=this.#n.length;t!==0&&(this.#t<0?this.#t=e>0?0:t-1:this.#t=(this.#t+e+t)%t,this.#u(),this.#n[this.#t]?.element.scrollIntoView({block:"nearest"}))}#M(e){let t=this.#h;this.hide(),t?.(e.value)}#k=e=>{if(!this.#l)return;let t=!0;switch(e.key){case"ArrowDown":case"ArrowRight":this.#p(1);break;case"ArrowUp":case"ArrowLeft":this.#p(-1);break;case"Home":this.#t=0,this.#u();break;case"End":this.#t=this.#n.length-1,this.#u();break;case"Enter":case" ":{let n=this.#n[this.#t];n&&this.#M(n);break}case"Escape":this.hide();break;default:t=!1}t&&(e.preventDefault(),e.stopPropagation())}};var Mc=["bold","code","italic","link","strike","underline"],Sc=[{align:"left",label:"Align left",icon:"alignLeft"},{align:"center",label:"Align center",icon:"alignCenter"},{align:"right",label:"Align right",icon:"alignRight"}],$a=i=>i.charAt(0).toUpperCase()+i.slice(1),Lc=[{kind:"color",title:"Color",defaultLabel:"Default Color"},{kind:"background",title:"Background",defaultLabel:"Default Background"}];function Qn(i,e,t,n,{title:o=t,dropdown:r=!1,groupStart:s=!1}={}){let a="nb-tool"+(r?" nb-tool-dropdown":"")+(s?" nb-tool-group-start":""),l=R(a,{icon:e});return l.dataset.key=i,l.setAttribute("aria-label",t),l.title=o,r&&(l.setAttribute("aria-haspopup","menu"),l.setAttribute("aria-expanded","false"),l.append(me("chevron","nb-chev"))),l.addEventListener("pointerdown",c=>c.preventDefault()),l.addEventListener("click",c=>{c.preventDefault(),n()}),l}function za(i,e,t,n){let o=R("nb-popover-row");return o.setAttribute("role","menuitemradio"),o.setAttribute("aria-label",t),o.append(me(n,"nb-align-icon"),y("span","nb-align-label",t),me("check","nb-popover-check")),{key:e,value:i,element:o}}function Rc(i,e,t,n,o){let r=R("nb-popover-row");r.setAttribute("role","menuitem"),r.setAttribute("aria-label",t?i(`${$a(t)} ${e==="color"?"text color":"background"}`):n);let s=y("span","nb-color-a");s.textContent="A",s.dataset.kind=e,t&&(e==="color"?s.style.color=`var(--nb-fg-${t})`:s.style.background=`var(--nb-hl-${t})`);let a=y("span","nb-color-label");return a.textContent=n,r.append(s,a),{key:`${e}:${t??"default"}`,value:{kind:e,color:t},element:r,section:o}}function Bc(i,e){let t=[];for(let n of Lc)for(let o of[null,...tn]){let r=o?$a(o):n.defaultLabel;t.push(Rc(e,n.kind,o,e(r),e(n.title)))}return new xn(i,{ariaLabel:e("Color and highlight"),className:"nb-color-popover",rows:t})}function Br(i){return`align:${i}`}function Ac(i,e){return new xn(i,{ariaLabel:e("Alignment"),className:"nb-align-popover",selectable:!0,rows:Sc.map(t=>za(t.align,Br(t.align),e(t.label),t.icon))})}function Ar(i,e){return`turn:${i}:${e??""}`}function Pc(i,e){return new xn(i,{ariaLabel:e("Turn into"),className:"nb-align-popover nb-turninto-popover",selectable:!0,rows:qn.map(t=>za({type:t.type,level:t.level},Ar(t.type,t.level),e(t.label),Xn(t.type,t.level)))})}var Ao=class{constructor(e,t,n,o,r,s,a,l){this.t=e;this.#e=t,this.#i=n,this.#t=o,this.#r=r,this.#h=s,this.#l=a,this.#d=l,this.element=y("div","nb-toolbar"),this.element.setAttribute("role","toolbar"),this.element.setAttribute("aria-label",e("Text formatting")),this.element.style.visibility="hidden",this.#c=Qn("turn-into","turnInto",e("Turn into"),()=>this.#I(),{dropdown:!0}),this.#s=Qn("align","alignLeft",e("Alignment: Left"),()=>this.#N(),{title:e("Alignment"),dropdown:!0,groupStart:!0}),this.element.append(this.#c,this.#s);for(let c of Mc){if(c==="link"){this.#o=Qn(c,"link",e("Add link"),()=>this.#t(),{title:e("Link · K")}),this.element.append(this.#o);continue}let d=Bo.find(h=>h.key===c);if(!d)continue;let p=e(d.label),u=Qn(c,d.icon,`${p} (${d.shortcut})`,()=>this.#i(c),{title:`${p} · ${d.shortcut}`,groupStart:c==="bold"});this.#n.set(d.key,u),this.element.append(u)}this.#u=Qn("color","highlight",e("Highlight"),()=>this.#F(),{dropdown:!0,groupStart:!0}),this.element.append(this.#u)}t;element;#e;#n=new Map;#o=null;#i;#t;#r;#h;#l;#d;#c;#s;#u;#p=null;#M=null;#k=null;#D="left";#b="paragraph";#x;#A=!1;get isVisible(){return this.#A}#V(){if(!this.#p){let e=Pc(this.#e,this.t);e.onHide=()=>{this.#c.setAttribute("aria-expanded","false")},this.#p=e}return this.#p}#w(){if(!this.#M){let e=Ac(this.#e,this.t);e.onHide=()=>{this.#s.setAttribute("aria-expanded","false")},this.#M=e}return this.#M}#m(){if(!this.#k){let e=Bc(this.#e,this.t);e.onHide=()=>{this.#u.setAttribute("aria-expanded","false")},this.#k=e}return this.#k}#E(){this.#p?.hide(),this.#M?.hide(),this.#k?.hide()}#I(){let e=this.#V();if(e.isVisible){e.hide();return}this.#E(),e.setSelected([Ar(this.#b,this.#x)]),e.show(this.#c.getBoundingClientRect(),this.#c,t=>this.#h(t.type,t.level)),this.#c.setAttribute("aria-expanded","true")}#N(){let e=this.#w();if(e.isVisible){e.hide();return}this.#E(),e.setSelected([Br(this.#D)]),e.show(this.#s.getBoundingClientRect(),this.#s,t=>this.#r(t)),this.#s.setAttribute("aria-expanded","true")}#F(){let e=this.#m();if(e.isVisible){e.hide();return}this.#E(),e.show(this.#u.getBoundingClientRect(),this.#u,t=>t.kind==="color"?this.#d(t.color):this.#l(t.color)),this.#u.setAttribute("aria-expanded","true")}#S(e){let t=e==="center"?"alignCenter":e==="right"?"alignRight":"alignLeft";this.#s.firstElementChild.replaceWith(Qe(t)),this.#s.setAttribute("aria-label",this.t(`Alignment: ${e.charAt(0).toUpperCase()}${e.slice(1)}`))}show(e,t,n="left",o="paragraph",r){this.#A||(this.#e.append(this.element),this.#A=!0),this.update(t,n,o,r),this.element.style.visibility="hidden",lt(this.element,e,{align:"center",side:"above",gap:8,margin:8}),this.element.style.visibility=""}update(e,t="left",n="paragraph",o){for(let[r,s]of this.#n)s.dataset.active=String(e[r]===!0),s.setAttribute("aria-pressed",String(e[r]===!0));this.#o&&(this.#o.dataset.active=String(!!e.link)),t!==this.#D&&(this.#D=t,this.#S(t)),this.#M?.setSelected([Br(t)]),this.#b=n,this.#x=o,this.#p?.setSelected([Ar(n,o)])}hide(){this.#E(),this.#A&&(this.#A=!1,this.element.remove())}},Po=class{element;#e;#n;#o=null;#i=!1;#t=null;constructor(e,t){this.#e=e,this.element=y("div","nb-link-popover"),this.element.style.visibility="hidden",this.#n=y("input","nb-link-input"),this.#n.type="url",this.#n.placeholder=t("Paste or type a link…"),this.#n.setAttribute("aria-label",t("Link URL"));let n=R("nb-link-apply");n.textContent=t("Apply"),n.addEventListener("pointerdown",o=>o.preventDefault()),n.addEventListener("click",()=>this.finish(this.#n.value.trim()||null)),this.#n.addEventListener("keydown",o=>{se(o)||o.key==="Enter"&&(o.preventDefault(),this.finish(this.#n.value.trim()||null))}),this.element.append(this.#n,n)}show(e,t,n){this.hide(),this.#o=n,this.#n.value=t??"",this.#e.append(this.element),this.#i=!0,this.element.style.visibility="hidden",lt(this.element,e,{align:"start",side:"above",gap:10,marginX:10,marginY:8}),this.element.style.visibility="",this.#t=Yt({element:this.element,escape:!1,onDismiss:()=>this.hide()}),this.#n.focus(),this.#n.select()}hide(){this.#i&&(this.#i=!1,this.element.remove(),this.#t?.(),this.#t=null),this.#o=null}finish(e){let t=this.#o;this.hide(),t?.(e)}};function Nc(i){let e=i.trim();return e?/^[a-z][a-z0-9+.-]*:/iu.test(e)||e.startsWith("#")||e.startsWith("/")?ae(e)??"":/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(e)?`mailto:${e}`:ae(`https://${e}`)??"":""}function Ho(i){return{x:i.left,y:i.top,left:i.left,right:i.right,top:i.top,bottom:i.bottom}}var Ka="Type '/' for commands",Pr=Symbol(),No=class{t;root;store;#e;#n;#o;#i;#t;#r;#h;#l;#d;#c;#s;#u=new Jn;#p=new Map;get#M(){return this.#s.windows.size>0}#k=null;#D=null;#b;#x;#A;#V;#w;#m=null;#E;#I=null;#N="";#F=new Map;#S=null;#v=null;#Q=0;#ne=!1;#T=null;#te=0;#z=null;#f=new Set;#$=null;#_=null;#U=new Set;#G=null;#C=!1;#P=0;#L=new AbortController;#R=!1;#oe=null;#le=null;#a=!1;#ve=()=>{this.#vt()};#ce=()=>{this.#x.hide(),this.#A.hide()};#de=e=>this.#R||se(e);#we=e=>{if(!(e.key!=="Escape"||this.#de(e)||!(this.#v!==null||this.#T!==null||this.#b.isOpen||this.#x.isVisible||this.#A.element.parentNode!==null))){if(this.#x.isVisible){this.#x.element.matches(":focus-within")&&this.#j(this.#I);let n=this.#B();this.#G=n?_n(n):null}this.#v=null,this.#T=null,this.#b.close(),this.#x.hide(),this.#A.finish(),e.preventDefault(),e.stopPropagation()}};constructor(e,t,n,o){this.#s={virtualize:t.virtualize,windows:new Set,syncBlockSelection:()=>{this.#f.size&&this.#Z()},blockPins:()=>{let p=this.#B()??this.#I,u=this.root.activeElement?.closest(".nb-block");return[this.#oe,this.#z?.blockId,u?.dataset.blockId,this.#m,p?.anchor.blockId,p?.focus.blockId,...Array.from(this.#c.querySelectorAll("[data-record-owner]"),h=>h.dataset.recordOwner)]},renderers:n,isPrinting:!1,custom:new Map,databases:new Map,revealed:new WeakSet},this.t=Ca(t.dictionary),this.#n=e,this.#o={...t},this.#e=t.placeholder??Ka,this.#i=t.readonly??!1;let r=t.doc===void 0?St():Bt(t.doc);this.store=new Kn(r,{...t.historyLimit===void 0?{}:{historyLimit:t.historyLimit}}),this.root=e.shadowRoot??e.attachShadow({mode:"open"}),this.root.replaceChildren();let s=t.theme??"light";this.#n.dataset.theme=s,o(this.root,this.#L.signal);let a=y("div","nb-root");a.dataset.theme=s,this.#t=y("div","nb-page");let l=y("div","nb-title-wrap");this.#r=y("div","nb-title"),this.#r.contentEditable=this.#i?"false":"true",this.#r.spellcheck=t.spellcheck??!0,this.#r.setAttribute("role","textbox"),this.#r.setAttribute("aria-label",this.t("Document title")),this.#r.dataset.placeholder=this.t("Untitled"),l.append(this.#r),this.#l=y("div","nb-body"),this.#l.tabIndex=-1,this.#l.contentEditable=this.#i?"false":"true",this.#l.spellcheck=t.spellcheck??!0,this.#l.setAttribute("role","textbox"),this.#l.setAttribute("aria-multiline","true"),this.#l.setAttribute("aria-label",this.t("Document body")),this.#d=y("div","nb-tail"),this.#t.append(l,this.#l,this.#d);let c=y("div","nb-scroll");c.append(this.#t),a.append(c),this.#c=y("div","nb-overlay"),a.append(this.#c),this.root.append(a),this.#b=new Lo(this.root,this.#c,this.t,this.#de),this.#x=new Ao(this.t,this.#c,p=>this.#Se(p),()=>this.#ht(),p=>this.#ot(p),(p,u)=>this.#nt(p,u),p=>this.#wt(p),p=>this.#kt(p)),this.#A=new Po(this.#c,this.t),this.#h=Jr(this.#r,this.root,this.store),this.#Be(),this.#Re();let d=p=>{this.#s.isPrinting!==p&&(this.#s.isPrinting=p,this.#q(this.doc.blocks,[]),n.print?.(this.#p,p))};window.matchMedia("print").addEventListener("change",p=>d(p.matches),{signal:this.#L.signal}),window.addEventListener("beforeprint",()=>d(!0),{signal:this.#L.signal}),window.addEventListener("afterprint",()=>d(!1),{signal:this.#L.signal}),this.#De(),this.#q(this.store.doc.blocks),this.#h(),this.#V=this.store.subscribe(p=>this.#Ae(p)),this.#w=this.store.subscribeSelection(p=>{this.#I=p}),this.#a=!0,t.collaboration&&this.setCollaboration(t.collaboration),t.autofocus&&this.focus()}#ue;#fe=0;collaborationReady=Promise.resolve();setCollaboration(e){let t=++this.#fe;return this.#ue?.(),this.#ue=void 0,this.#t.inert=!!e,this.collaborationReady=e?Promise.resolve().then(()=>(qa(),Ua)).then(({connect:n})=>{if(t!==this.#fe)return;let o=n(e,this.store,this.root,this.#c,(r=this.store.selection,s)=>{s&&this.#H(s)?.renderRuns(),this.#j(r,!0)},()=>{let r=this.#E;return this.#E=void 0,r});t===this.#fe?this.#ue=o:o()}).finally(()=>{t===this.#fe&&(this.#t.inert=!1)}):Promise.resolve(),this.collaborationReady}get doc(){return this.store.doc}get readonly(){return this.#i}get isReady(){return this.#a&&!this.#t.inert}get focusedBlockId(){return this.#m}get placeholder(){return this.#e}setPlaceholder(e=Ka){this.#e=e,this.#J()}get mentionProvider(){return this.#o.mentionProvider}set mentionProvider(e){this.setMentionProvider(e)}setMentionProvider(e){this.#o.mentionProvider=e}get pageProvider(){return this.#o.pageProvider}set pageProvider(e){this.setPageProvider(e)}setPageProvider(e){this.#o.pageProvider=e}get uploadImage(){return this.#o.uploadImage}set uploadImage(e){this.setUploadImage(e)}setUploadImage(e){this.#o.uploadImage=e}setMediaUrlSanitizer(e){if(e!==this.#o.sanitizeMediaUrl){e?this.#o.sanitizeMediaUrl=e:delete this.#o.sanitizeMediaUrl;for(let t of this.#p.values())t.refreshMedia()}}setMediaUrlBlockedHandler(e){e?this.#o.onBlockedMediaUrl=e:delete this.#o.onBlockedMediaUrl}mediaUrl(e,t,n=!1){let o=this.#o.sanitizeMediaUrl;return Ta(e,t,o,n?this.#o.onBlockedMediaUrl:void 0)??(!o&&!n&&e?"":null)}#be=(e,t)=>this.mediaUrl(e,t,!0);getSelection(){return this.#B()}getSelectedBlockIds(){return this.#f.size===0?[]:Ue(this.store.doc.blocks).filter(e=>this.#f.has(e.id)).map(e=>e.id)}selectBlocks(e){let t=new Set(Ue(this.store.doc.blocks).map(o=>o.id)),n=e.filter(o=>t.has(o));if(n.length===0){this.clearBlockSelection();return}this.#O(n,n[0],n[n.length-1],!0)}clearBlockSelection(){this.#f.size===0&&this.#U.size===0&&this.#$===null&&this.#_===null||(this.#f.clear(),this.#$=null,this.#_=null,this.#Z(),this.#J())}registerCustomBlock(e,t){if(!ve(e))throw new TypeError("Expected a custom: block type");let n=t&&((...o)=>t(...o));n?this.#s.custom.set(e,n):this.#s.custom.delete(e);for(let o of this.#p.values())o.block.type===e&&o.renderCustomBlock();return()=>{n&&this.#s.custom.get(e)===n&&this.registerCustomBlock(e,null)}}registerSlashBlock(e){let{id:t,label:n,group:o,keywords:r}=e,s={id:t,label:n,...o&&{group:o},...r&&{keywords:[...r]},create:()=>e.create()};return this.#F.set(s.id,s),this.#S&&this.#b.close(),()=>{this.#F.get(s.id)===s&&(this.#F.delete(s.id),this.#S&&this.#b.close())}}getDoc(){return this.store.doc}getJSON(e=!1){return bn(this.store.doc,e)}getMarkdown(){return jt(this.store.doc,{resolveDatabase:this.#re})}getHTML(){return At(this.store.doc.blocks,new Ie(this.#re))}getBlockLink(e){return this.#p.has(e)||B(this.store.doc.blocks,e)?`#block-${encodeURIComponent(e)}`:null}insertPageLink(e,t={}){if(this.#i)return null;let n=e.id.trim();if(!n)return null;let o=e.title.trim()||"Untitled page",r=e.icon?.trim(),s=H("page",{props:{pageId:n,pageTitle:o,...r?{pageIcon:r}:{}}}),a=t.afterBlockId??this.#m??this.store.selection?.focus.blockId??this.store.doc.blocks[this.store.doc.blocks.length-1]?.id??null,l=a?He(this.store.doc,a,s,"after"):this.store.doc;return l===this.store.doc&&(l={...this.store.doc,blocks:[...this.store.doc.blocks,s]}),this.#g(l,this.store.selection),s.id}refreshPageLinks(){for(let t of this.#p.values())t.refreshPageLink();let e=t=>this.pageInfo(t);xr(this.#l,e),xr(this.#c,e)}insertInlinePageLink(e){if(this.#i)return!1;let t=e.id.trim();if(!t)return!1;let n=e.title.trim()||"Untitled page",o=e.icon?.trim(),r=this.#B()??this.#I,s=this.store.doc,a=null;if(r)if(pe(r))a=r.focus;else{let u=Gt(s,r);s=u.doc,a=u.caret}else if(this.#m){let u=B(s.blocks,this.#m);u&&we(u)&&(a={blockId:u.id,offset:S(u.text)})}if(!a)return!1;let l=B(s.blocks,a.blockId);if(!l||!we(l)||l.type==="code")return!1;let c=Ve(l.text,a.offset,n,{page:{id:t,title:n,...o?{icon:o}:{}}}),d=ge(s,l.id,c),p={blockId:l.id,offset:a.offset+n.length};return this.#g(d,O(p)),this.#y(l.id,p.offset),!0}get onOpenPage(){return this.#o.onOpenPage}set onOpenPage(e){this.#o.onOpenPage=e}get resolvePage(){return this.#o.resolvePage}set resolvePage(e){this.#o.resolvePage=e,this.refreshPageLinks()}setDoc(e,t={}){let n=Bt(e);this.clearBlockSelection(),this.#G=null,this.#b.close(),this.#x.hide(),this.#S=null,this.#v=null,this.#T=null,this.#h(!0),this.#r.blur(),this.store.replaceDoc(n,t),this.#q(this.store.doc.blocks),this.#h()}focus(e,t){if(e){this.#y(e,t??0);return}let n=this.store.doc.blocks[0];if(n){let o=S(n.text);this.#y(n.id,t??o)}else this.#r.focus()}blur(){this.root.activeElement?.blur()}focusTitle(){this.#r.focus(),Ee(this.#r,"end")}setReadonly(e){if(this.#i!==e){if(this.#i=e,e&&(this.#z?.cancel(),this.#h(!0)),!e)for(let t of this.#s.databases.values())t.view=null,t.groups.clear();this.#n.toggleAttribute("readonly",e),this.#r.contentEditable=e?"false":"true",this.#l.contentEditable=e?"false":"true",e&&(this.#b.close(),this.#S=null,this.#v=null,this.#T=null,this.#x.hide(),this.#A.hide());for(let t of this.#u.values())t.setReadonly(e);this.#J()}}setRelationSync(e){this.#o.onRelationSync=e}setTheme(e){this.#o.theme=e,this.#n.dataset.theme=e;let t=this.root.querySelector(".nb-root");t&&(t.dataset.theme=e)}setTitle(e){this.store.update(t=>t.title===e?t:{...t,title:e},{history:!1,source:"set-title"}),this.#h()}undo(){return this.#pe(!1)}redo(){return this.#pe(!0)}#pe(e){let t=this.root.activeElement===this.#r,n=e?this.store.redo():this.store.undo();return n&&(t?this.focusTitle():this.#ke()),n}#ke(){let e=this.store.selection;if(!e)return;let t=B(this.store.doc.blocks,e.anchor.blockId),n=B(this.store.doc.blocks,e.focus.blockId);if(n){if(n.type==="table"&&e.anchor.blockId===e.focus.blockId){this.#y(n.id,0);return}if(!we(n)||t&&!we(t)){this.#ee(t?.id??n.id,n.id);return}this.#j(e,!1)}}insertMarkdown(e){let t=fn(e);this.#Ge(t.blocks)}[Pr](){for(let e of this.#s.windows)e.rebindParent()}destroy(){this.#C||(this.#C=!0,this.#V(),this.#w(),this.setCollaboration(null),this.#L.abort(),this.#b.close(!1),this.#v=null,this.#T=null,this.#x.hide(),this.#A.hide(),this.#z?.cancel(),this.clearBlockSelection(),this.#U.clear(),this.#u.destroy(),this.#p.clear(),this.#k=null,this.#D=null,this.store.destroy(),this.root.replaceChildren())}setFocusedBlock(e){this.#m=e}registerView(e){this.#p.set(e.id,e)}unregisterView(e){this.#p.delete(e)}focusBlock(e,t=0){this.#y(e,t)}beforeInput(e,t){if(this.#i){t.preventDefault();return}if(t.isComposing)return;let n=t.inputType;if(/^delete(Word|SoftLine|HardLine)/.test(n)){let o=t.getTargetRanges?.()[0],r=o&&this.#Pe(o.startContainer,o.startOffset),s=o&&this.#Pe(o.endContainer,o.endOffset);if(r&&s&&r.blockId===e&&s.blockId===e&&r.offset!==s.offset){t.preventDefault();let{doc:a,caret:l}=Gt(this.doc,{anchor:r,focus:s});this.#g(a,l&&O(l));return}}switch(n){case"insertText":t.preventDefault(),this.#se(e,t.data??"");return;case"insertParagraph":t.preventDefault(),this.#Je(e);return;case"insertLineBreak":t.preventDefault(),this.#se(e,`
`);return;case"deleteContentBackward":case"deleteWordBackward":case"deleteSoftLineBackward":case"deleteHardLineBackward":case"deleteContentForward":case"deleteWordForward":case"deleteSoftLineForward":case"deleteHardLineForward":t.preventDefault(),this.#$e(e,n.endsWith("Backward"),n);return;case"formatBold":t.preventDefault(),this.#Se("bold");return;case"formatItalic":t.preventDefault(),this.#Se("italic");return;case"formatUnderline":t.preventDefault(),this.#Se("underline");return;case"formatStrikeThrough":t.preventDefault(),this.#Se("strike");return;case"historyUndo":t.preventDefault(),this.undo();return;case"historyRedo":t.preventDefault(),this.redo();return;case"insertFromDrop":t.preventDefault();return;default:return}}domInput(e){if(this.#i)return;let t=this.#H(e);if(!t)return;let n=t.textElement;if(!n)return;let o=Wt(n);if(F(o)===F(t.block.text))return;let r=Oe(this.root),s=S(o);r&&n.contains(r.startContainer)&&(s=fe(n,r.startContainer,r.startOffset));let a={blockId:e,offset:s},l=ge(this.store.doc,e,o);this.#g(l,O(a),{mergeKey:`text:${e}`})}keyDown(e,t){let n=t.metaKey||t.ctrlKey;if(!this.#i&&(t.key==="ContextMenu"||t.shiftKey&&t.key==="F10")){t.preventDefault(),this.openBlockMenu(e,this.#H(e).element);return}if(t.altKey&&t.key==="F10"&&this.#x.isVisible){t.preventDefault(),this.#x.element.querySelector("button")?.focus();return}if(t.key==="Escape"){t.preventDefault(),this.#O([e],e,e);return}if(n&&t.key.toLowerCase()==="a"){t.preventDefault(),this.#Ee(e);return}if(this.#M&&(t.key==="ArrowLeft"||t.key==="ArrowRight")&&this.#q(this.doc.blocks,[e]),this.#i)return;let o=this.#B(),r=this.#H(e)?.block??B(this.store.doc.blocks,e),s=o?ha(e,o):0,a=r?S(r.text):0;if(!Ae(t,l=>this.#pe(l))){if(n&&t.shiftKey){let l=t.key.toLowerCase(),d={l:"left",e:"center",r:"right"}[l];if(d){t.preventDefault(),this.#ot(d);return}}if(n&&!t.altKey){let l=t.key.toLowerCase();if(l==="b"||l==="i"||l==="u"||l==="e"){t.preventDefault();let c=l==="b"?"bold":l==="i"?"italic":l==="u"?"underline":"code";this.#Se(c);return}if(l==="k"){t.preventDefault(),this.#ht();return}if(t.shiftKey&&l==="s"){t.preventDefault(),this.#Se("strike");return}if(t.key==="Enter"){t.preventDefault(),this.#He(e);return}if(t.shiftKey&&(t.key==="ArrowUp"||t.key==="ArrowDown")){t.preventDefault(),this.#he(e,t.key==="ArrowUp"?"before":"after");return}}if(n&&t.altKey){if(t.key==="ArrowUp"||t.key==="ArrowDown"){t.preventDefault(),this.#he(e,t.key==="ArrowUp"?"before":"after");return}let l=t.key,d={0:{type:"paragraph"},1:{type:"heading",level:1},2:{type:"heading",level:2},3:{type:"heading",level:3},4:{type:"heading",level:4},5:{type:"heading",level:5},6:{type:"heading",level:6},8:{type:"bulleted"},9:{type:"numbered"},c:{type:"code"}}[l.toLowerCase()];if(d){t.preventDefault(),this.#xe(e,d.type,d.level?{level:d.level}:{});return}}if(t.key==="Tab"){if(t.preventDefault(),r?.type==="code"){t.shiftKey||this.#se(e,"  ");return}t.shiftKey?this.#qe(e):this.#Ue(e);return}if(n&&t.key==="Backspace"&&!s&&o&&pe(o)){t.preventDefault(),this.#Qe(e);return}if(t.key==="Backspace"&&!n){if(o&&!pe(o)){t.preventDefault(),this.#ae();return}s===0&&(t.preventDefault(),this.#$e(e,!0));return}if(t.key==="Delete"&&!n){if(o&&!pe(o)){t.preventDefault(),this.#ae();return}s>=a&&(t.preventDefault(),this.#$e(e,!1));return}if(t.key==="ArrowUp"&&!t.shiftKey&&s===0){let l=this.#Ie(e,-1);l&&(t.preventDefault(),this.#y(l.id,S(l.text)));return}if(t.key==="ArrowDown"&&!t.shiftKey&&s>=a){let l=this.#Ie(e,1);l&&(t.preventDefault(),this.#y(l.id,0));return}}}paste(e,t){if(this.#i)return;let n=Array.from(t.clipboardData?.files??[]).find(a=>a.type.startsWith("image/"));if(n){t.preventDefault(),this.#o.uploadImage&&this.#Te(e,n);return}t.preventDefault();let o=this.#H(e)?.block.type==="code",r=o&&t.clipboardData?.getData("text/plain");if(r){this.#se(e,r.replace(/\r\n?/gu,`
`),null);return}let s=Eo(t,!!this.#o.sanitizeMediaUrl);if(s){if(o){this.#se(e,gn(s.blocks),null);return}if(s.inline&&s.blocks.length===1&&s.blocks[0]?.type==="paragraph"){let a=F(s.blocks[0].text);this.#se(e,a);return}this.#Ge(s.blocks)}}copy(e,t){let n=this.#B();if(!n||pe(n))return;let o=pa(this.store.doc.blocks,n);o.length!==0&&(e.preventDefault(),this.#_e(e,o),t&&!this.#i&&this.#ae())}toggleTodo(e){this.#i||this.#g(ar(this.store.doc,e),this.store.selection)}#Ce=new Set;#Le;#ge=new Map;#W(e=this.doc.blocks){return this.#Le!==e&&(this.#Le=e,this.#ge=Vt(e)),this.#ge}#re=this.resolveDatabase.bind(this);resolveDatabase(e,t){return(t?void 0:this.#W().get(e))??this.#o.resolveDatabase?.(e,t)}async databaseTargets(e){let n=[...this.#W()].map(([o,r])=>({databaseId:o,title:r.title||o})).filter(o=>o.title.toLowerCase().includes(e.toLowerCase()));try{return[...n,...await this.#o.databaseProvider?.(e)??[]]}catch{return n}}observeDatabases(e){return this.#Ce.add(e),()=>{this.#Ce.delete(e)}}refreshDatabases(){for(let e of this.#Ce)e()}updateDatabase(e,t,n={}){if(this.#i)return;let o=this.#W().get(e);if(!o)return;t=li(t);let r=sr(this.doc,e,o,this.#o.sanitizeMediaUrl?Dr(t,this.#be,o):t);this.store.update(()=>r,{...n.mergeKey?{mergeKey:n.mergeKey}:{},source:"database"})}undoDatabase(){this.store.undo()}redoDatabase(){this.store.redo()}undoTable(){this.store.undo()}redoTable(){this.store.redo()}focusAfterTableHistory(e){B(this.store.doc.blocks,e)?this.#y(e,0):this.#j(this.store.selection,!1)}leaveGrid(e,t){let n=this.#Ie(e,t?-1:1);return n?(this.#y(n.id,t?S(n.text):0),!0):!1}focusAfterBlock(e){let t=this.#Ie(e,1);if(t){this.#y(t.id,0);return}if(this.#i)return;let{doc:n,block:o}=Zn(this.store.doc,e),r={blockId:o.id,offset:0};this.#g(n,O(r)),this.#y(o.id,0)}updateTable(e,t,n={}){if(this.#i)return;let o=ue(this.store.doc,e,r=>({...r,props:{...r.props,table:t}}));this.store.update(()=>o,{...n.mergeKey?{mergeKey:n.mergeKey}:{},source:"table"})}setImage(e,t){if(this.#i)return;if(t.src&&this.#o.sanitizeMediaUrl){let o=this.#be(t.src,"image");if(!o)return;t={...t,src:o}}let n=dr(this.store.doc,e,t);this.#g(n,this.store.selection),t.src&&this.#u.get(e)?.focusImageCaption()}async#Te(e,t,n){let o=this.#o.uploadImage;if(!o||this.#i)return;let r=this.#P;try{let s=await o(t);if(this.#C||this.#i||r!==this.#P||!B(this.store.doc.blocks,e))return;let a=typeof s=="string"?s:s.src,l=this.#o.sanitizeMediaUrl?this.#be(a??"","image"):a;if(!l)return;let c=typeof s=="string"?void 0:s.alt,d=typeof s=="string"?void 0:s.caption,p=H("image",{props:{src:l,...c?{alt:c}:{},...d?{caption:d}:{}}}),u=He(this.store.doc,e,p,"after");if(n&&n.size>0){u=Lt(u,n).doc,this.clearBlockSelection();let h={blockId:p.id,offset:0};this.#g(u,O(h),{restore:!1})}else this.#g(u,this.store.selection);this.#H(p.id)?.focusImageCaption()}catch{}}pageInfo(e){return this.#o.resolvePage?.(e)??null}openPage(e){e&&this.#o.onOpenPage?.(e)}setCodeLanguage(e,t){this.#i||this.#g(cr(this.store.doc,e,t),this.store.selection)}setCalloutTone(e,t){this.#i||this.#g(lr(this.store.doc,e,t),this.store.selection)}openBlockMenu(e,t){let n=B(this.store.doc.blocks,e);if(!n)return;let o=Oa({t:this.t,block:n,getDoc:()=>this.store.doc,pointFromCaret:()=>this.#ie(e),commit:(s,a)=>this.#g(s,a),focusBlock:(s,a)=>this.#y(s,a),copyBlock:s=>this.#ze(e,s),copyMarkdown:()=>this.#Ne([n]),copyLink:()=>this.#Rt(e),deleteBlock:()=>this.#Bt(e)}),r=t instanceof Element?Ho(t.getBoundingClientRect()):{x:t.left,y:t.top,...t};this.#b.open({items:o,anchor:r,width:300})}#Ve(e){let t=bt(this.store.doc.blocks,this.#f);if(t.length===0)return;let n=Va({t:this.t,count:t.length,copyBlocks:()=>Cr(t,this.#re),copyMarkdown:()=>this.#Ne(t),duplicateBlocks:()=>this.#Ke(),deleteBlocks:()=>this.#je()});this.#b.open({items:n,anchor:{x:e.left,y:e.top,...e},width:260})}addBlockAfter(e){if(this.#i)return;let{doc:t,block:n}=Zn(this.store.doc,e);this.#g(t,O({blockId:n.id,offset:0})),this.#y(n.id,0)}beginDrag(e,t,n){this.#i||(this.#z?.cancel(),this.#z=Qr(t,n,e,this.#c,{start:()=>this.#b.close(),canDrop:o=>{let r=this.doc.blocks;return!(this.#f.has(e)?bt(r,this.#f):[B(r,e)]).some(a=>a&&B([a],o))},finish:(o,r)=>{if(this.#z=null,!(this.#i||!r))if(r==="click")this.#O([e],e,e,!1),this.openBlockMenu(e,n);else if(this.#f.has(e)&&this.#f.size>1){let s=or(this.doc,this.#f,o,r);s!==this.doc&&(this.#g(s,null),this.#Z())}else{let s=un(this.doc,e,o,r);if(s===this.doc)return;this.#g(s,O({blockId:e,offset:0})),this.#y(e,0)}}}))}selectionChanged(){this.#vt()}#Y(e){return e instanceof Node?!!(e.nodeType===Node.ELEMENT_NODE?e:e.parentElement)?.closest(".nb-custom, .nb-caption, .nb-db, .nb-image-placeholder, .nb-page-link, .nb-table, input, textarea, select"):!1}#X(e){let t=this.#B();return t?t.focus.blockId:(e instanceof Node?_e(e,".nb-block"):null)?.dataset.blockId??this.#m}#me(e){return(e instanceof Node?_e(e,".nb-block"):null)?.dataset.blockId??null}#K(e){let t=null,n=Number.POSITIVE_INFINITY;for(let[o,r]of this.#u){let s=r.element.getBoundingClientRect(),a=e<s.top?s.top-e:e>s.bottom?e-s.bottom:0;a<n&&(n=a,t=o)}return t}#Re(){let e=this.#l,t=this.#L.signal;e.addEventListener("keydown",n=>{if(this.#de(n))return;if(n.target instanceof HTMLElement&&n.target.matches(".nb-m-page")){(n.key==="Enter"||n.key===" ")&&(n.preventDefault(),this.openPage(n.target.dataset.pageId));return}if(n.key==="Escape"&&n.target instanceof Element&&n.target.closest(".nb-page-link")){let r=this.#me(n.target);r&&(n.preventDefault(),this.#O([r],r,r));return}if(this.#Y(n.target))return;if(this.#M&&!n.altKey&&!n.isComposing&&(n.ctrlKey||n.metaKey)&&(n.key==="Home"||n.key==="End")){let r=Gn(this.doc.blocks,this.#s.revealed),s=n.key==="End",a=s?r.at(-1):r[0];if(!a)return;n.preventDefault();let l=n.shiftKey?this.#B()?.anchor:void 0;if(this.#f.size||!we(a))this.#ee(n.shiftKey&&(this.#$??l?.blockId)||a.id,a.id);else{let c={blockId:a.id,offset:s?S(a.text):0};this.#j({anchor:l??c,focus:c})}return}if(this.#f.size>0){this.#Ze(n);return}let o=this.#X(n.target);o&&this.keyDown(o,n)},{signal:t}),e.addEventListener("beforeinput",n=>{if(this.#Y(n.target))return;if(this.#f.size>0){n.preventDefault();return}let o=this.#X(n.target);o&&this.beforeInput(o,n)},{signal:t}),e.addEventListener("input",n=>{if(this.#Y(n.target)||this.#R)return;let o=this.#X(n.target);o&&this.domInput(o)},{signal:t}),e.addEventListener("compositionstart",n=>{if(this.#Y(n.target)||this.#i)return;this.#R=!0;let o=this.#B();if(this.#le=o,o&&o.anchor.blockId!==o.focus.blockId){let r=Pt(this.doc.blocks,o);r&&this.#j(O(r.start),!0)}this.#oe=this.#X(null),this.#J()},{signal:t}),e.addEventListener("compositionend",n=>{if(!this.#R||this.#Y(n.target))return;this.#R=!1;let o=this.#oe??this.#X(null);this.#oe=null;let r=this.#le;this.#le=null,r&&!n.data?(this.#E=void 0,this.#H(r.anchor.blockId)?.renderRuns(),this.#j(r,!0)):r&&(this.#E||r.anchor.blockId!==r.focus.blockId)?(this.#j(r,!0),this.#se(r.anchor.blockId,n.data,r)):o&&this.domInput(o),this.#ut(),this.#J()},{signal:t}),e.addEventListener("focusout",()=>{queueMicrotask(()=>this.#J())},{signal:t}),e.addEventListener("paste",n=>{if(this.#Y(n.target))return;if(this.#f.size>0){this.#at(n);return}let o=this.#X(n.target);o&&this.paste(o,n)},{signal:t});for(let n of["copy","cut"])e.addEventListener(n,o=>{this.#Y(o.target)||(this.#f.size>0?this.#et(o,n==="cut"):this.copy(o,n==="cut"))},{signal:t});e.addEventListener("focusin",n=>{let o=n.target instanceof Node?n.target:null,r=o?_e(o,".nb-page-link"):null;if(this.#f.size>0&&(r||this.#Y(n.target))&&this.clearBlockSelection(),r){let l=_e(r,".nb-block");l?.dataset.blockId&&this.setFocusedBlock(l.dataset.blockId);return}if(this.#Y(n.target))return;let a=_e(n.target,".nb-block")?.dataset.blockId;a&&this.setFocusedBlock(a),this.selectionChanged()},{signal:t}),e.addEventListener("click",n=>{let o=n.target instanceof Element?n.target:null;if(!o)return;let r=o.closest(".nb-add");if(r){let d=r.closest(".nb-block")?.dataset.blockId;d&&(n.preventDefault(),n.stopPropagation(),this.addBlockAfter(d));return}if(this.#ye(o,n))return;let s=o.closest("[data-link]");if(s&&(n.metaKey||n.ctrlKey)){n.preventDefault();let d=ae(s.dataset.link);d&&window.open(d,"_blank","noopener,noreferrer")}if(o.closest(".nb-text")){this.clearBlockSelection();return}let a=o.closest(".nb-row");if(!a||o.closest("button, input, select, textarea, .nb-custom :focus, .nb-text, .nb-caption, .nb-db, .nb-table"))return;let l=a.closest(".nb-block")?.dataset.blockId;if(!l)return;let c=this.#H(l)?.block;if(c&&ve(c.type)||c?.type==="divider"||c?.type==="image"&&c.props.src){if(n.shiftKey){let d=this.#$??this.#m??l;this.#ee(d,l)}else n.metaKey||n.ctrlKey?this.#Fe(l):this.#O([l],l,l);return}this.clearBlockSelection(),this.focusBlock(l,0)},{signal:t}),e.addEventListener("pointerdown",n=>{if(n.button===2)return;let o=n.target instanceof Element?n.target:null,r=o?.closest(".nb-drag");if(r){let a=r.closest(".nb-block")?.dataset.blockId;if(a){if(n.shiftKey){n.preventDefault();let l=this.#$??this.#m??a;this.#ee(l,a);return}if(n.metaKey||n.ctrlKey){n.preventDefault(),this.#Fe(a);return}this.#i||(n.preventDefault(),this.beginDrag(a,n,r))}return}if(o?.closest(".nb-text")&&this.clearBlockSelection(),this.#Y(n.target)||_e(n.target,".nb-block"))return;let s=this.#K(n.clientY);s&&(n.preventDefault(),this.#y(s,0))},{signal:t}),e.addEventListener("contextmenu",n=>{if(this.#i||n.shiftKey)return;let o=n.target instanceof Element?n.target:null;if(!o||o.closest(".nb-table, .nb-db, .nb-caption, .nb-image-placeholder, input, textarea, select"))return;let r=o.closest(".nb-block")?.dataset.blockId;if(!r)return;n.preventDefault(),this.#x.hide(),this.#A.hide();let s=yt(n.clientX,n.clientY);if(this.#f.size>1&&this.#f.has(r)){this.#Ve(s);return}this.#O([r],r,r,!1),this.openBlockMenu(r,s)},{signal:t}),e.addEventListener("dragstart",n=>{this.#Y(n.target)||n.preventDefault()},{signal:t}),e.addEventListener("dragover",n=>{Array.from(n.dataTransfer?.types??[]).includes("Files")&&(n.preventDefault(),!this.#i&&this.#o.uploadImage&&n.dataTransfer&&(n.dataTransfer.dropEffect="copy"))},{signal:t}),e.addEventListener("drop",n=>{let o=Array.from(n.dataTransfer?.files??[]).find(r=>r.type.startsWith("image/"));if(o){if(n.preventDefault(),this.#i||!this.#o.uploadImage)return;let r=this.#me(n.target)??this.#K(n.clientY)??this.#X(null);r&&this.#Te(r,o);return}n.preventDefault()},{signal:t})}#Be(){let e=this.#r;e.addEventListener("keydown",t=>{if(!this.#de(t)&&!Ae(t,n=>this.#pe(n))){if(t.key==="Enter")t.preventDefault(),this.focus();else if(t.key==="ArrowDown"){let n=en(this.root);if(n?.anchorNode&&e.contains(n.anchorNode)){let o=e.textContent??"";fe(e,n.anchorNode,n.anchorOffset)>=o.length&&(t.preventDefault(),this.focus())}}}}),e.addEventListener("paste",t=>{t.preventDefault();let n=t.clipboardData?.getData("text/plain")??"";document.execCommand("insertText",!1,n.replace(/\r?\n/gu," "))}),e.addEventListener("focus",()=>{this.clearBlockSelection(),this.#m=null,this.#x.hide(),this.#J()})}#ye(e,t){let n=e.closest(".nb-m-page");if(n){let s=n.dataset.pageId;return s&&(t.preventDefault(),t.stopPropagation(),this.openPage(s)),!0}let o=e.closest("[data-link]");if(!o)return!1;let r=ae(o.dataset.link);if(r?.startsWith("#block-")){t.preventDefault(),t.stopPropagation();let s=decodeURIComponent(r.slice(7));return(this.#p.has(s)||B(this.store.doc.blocks,s))&&this.#y(s,0),!0}if(r?.startsWith("#page-")){t.preventDefault(),t.stopPropagation();let s=r.slice(6),a=s;try{a=decodeURIComponent(s)}catch{}return a&&this.openPage(a),!0}return!1}#De(){let e=this.#L.signal,t={capture:!0,signal:e};this.#c.addEventListener("click",n=>{let o=n.target instanceof Element?n.target:null;o&&this.#ye(o,n)},{signal:e}),document.addEventListener("selectionchange",this.#ve,{signal:e}),this.root.addEventListener("pointerup",this.#ve,t),this.root.addEventListener("keyup",this.#ve,t),window.addEventListener("scroll",this.#ce,t),window.addEventListener("resize",this.#ce,{signal:e}),window.addEventListener("keydown",this.#we,t),this.#d.addEventListener("mousedown",n=>{if(this.#i)return;n.preventDefault();let o=this.store.doc.blocks,r=o[o.length-1];if(!r){let a=H("paragraph");this.#g({...this.store.doc,blocks:[a]},O({blockId:a.id,offset:0})),this.#y(a.id,0);return}if(!we(r)){let{doc:a,block:l}=Zn(this.store.doc,r.id),c={blockId:l.id,offset:0};this.#g(a,O(c)),this.#y(l.id,0);return}let s=Ue(o).reverse().find(we);s&&this.#y(s.id,S(s.text))})}#Ae(e){if(this.#C)return;if(e.source==="replace"&&(this.#z?.cancel(),this.#R=!1,this.#oe=this.#le=null,this.#s.databases.clear(),this.#s.revealed=new WeakSet,this.#P+=1,this.clearBlockSelection()),this.#q(e.doc.blocks,void 0,e.source!=="replace"),this.#s.databases.size){let n=this.#W();for(let o of this.#s.databases.keys())n.has(o)||this.#s.databases.delete(o)}this.refreshDatabases();let t=this.#o.onRelationSync;if(t&&e.source!=="replace"&&e.source!=="remote"){let n=Vt(e.previous.blocks),o=this.#W();for(let r of new Set([...n.keys(),...o.keys()]))if(n.get(r)!==o.get(r))for(let s of rr(r,n.get(r),o.get(r)))(s.target.pageId||!n.has(s.target.databaseId)&&!o.has(s.target.databaseId))&&t(s)}if(e.source!=="replace"&&this.#f.size>0){let n=new Set(Ue(e.doc.blocks).map(o=>o.id));for(let o of this.#f)n.has(o)||this.#f.delete(o);if(this.#$&&!n.has(this.#$)&&(this.#$=this.#f.values().next().value??null),this.#_&&!n.has(this.#_)){let o=Array.from(this.#f);this.#_=o[o.length-1]??null}this.#Z()}this.#h(),this.#J(),this.#o.onChange?.(e.doc,{source:e.source})}#q(e,t,n=!0){if(e!==this.#k&&(this.#k=e,this.#u.syncBlocks(this,this.#l,e,0,this.#s,n)),t)for(let o of this.#s.windows)(!t.length||t.some(r=>o.has(r)))&&o.refresh(t)}scrollToBlock(e){this.#M&&this.#q(this.doc.blocks,[e]);let t=this.#H(e),n=t?.element.parentElement?.closest('.nb-block[data-collapsed="true"]');for(;n;)this.#s.revealed.add(this.#p.get(n.dataset.blockId).block.props),delete n.dataset.collapsed,n=n.parentElement?.closest('.nb-block[data-collapsed="true"]');return t?.element.scrollIntoView({block:"nearest"}),!!t}#J(){let e=this.#i||this.#R||this.#f.size>0?null:this.#B(),t=e&&pe(e)?e.focus.blockId:null,n=t?this.#H(t):null,o=n&&S(n.block.text)===0?this.#Xe(n.block):"",r=o?t:null;this.#D&&this.#D!==r&&this.#H(this.#D)?.setPlaceholder(""),r&&n&&n.setPlaceholder(o),this.#D=r}#Xe(e){return e.type==="paragraph"?this.placeholder:e.type==="heading"?this.t(`Heading ${e.props.level??1}`):""}#H(e){return this.#p.get(e)??null}#y(e,t){this.#M&&this.scrollToBlock(e);let n=this.#H(e),o=n?.block??B(this.store.doc.blocks,e);if(!n||!o)return;if(this.clearBlockSelection(),this.#b.close(),this.#S=null,o.type==="database"||o.type==="table"){o.type==="table"&&(this.#m=e),n.focusFirstCell();return}if(o.type==="image"){n.focusImageInput();return}if(ve(o.type)){this.#O([e],e,e);return}if(o.type==="divider"){let s=this.#Ie(e,1);s&&this.#y(s.id,0);return}if(o.type==="page"){this.#m=e,n.focusPageLink();return}let r={blockId:e,offset:t};this.#j(O(r),!1),this.#m=e}#B(){let e=en(this.root);if(!e)return null;let t=this.#Pe(e.anchorNode,e.anchorOffset),n=this.#Pe(e.focusNode,e.focusOffset);return!t||!n?null:{anchor:t,focus:n}}#Pe(e,t){if(!e||!oi(e,this.root)||oi(e,this.#r))return null;let n=_e(e,".nb-block");if(!n)return null;let o=n.dataset.blockId;if(!o)return null;let r=this.#H(o),s=r?.textElement;if(!r||!s)return null;let a=s.contains(e)?fe(s,e,t):0;return{blockId:o,offset:Math.min(a,S(r.block.text))}}#j(e,t=!1){if(!e)return;this.#M&&this.#q(this.doc.blocks,[e.anchor.blockId,e.focus.blockId]);let n=this.#H(e.anchor.blockId),o=this.#H(e.focus.blockId);if(!n?.textElement||!o?.textElement)return;this.#f.size>0&&this.clearBlockSelection();let r=Be(n.textElement,e.anchor.offset),s=Be(o.textElement,e.focus.offset);this.#l.focus({preventScroll:!0});let a=Te(this.root);if(a){try{a.setBaseAndExtent(r.node,r.offset,s.node,s.offset)}catch{let l=document.createRange();l.setStart(r.node,r.offset),l.collapse(!0),a.removeAllRanges(),a.addRange(l)}if(!t){let l=o.element.getBoundingClientRect();(this.#M||l.top<8||l.bottom>window.innerHeight-8)&&o.element.scrollIntoView({block:"nearest",inline:"nearest"})}this.#I=e,this.store.setSelection(e),this.#J()}}#g(e,t,n={}){if(e===this.store.doc){t&&this.#j(t);return}let o=this.#W();if(o.size){let r=this.#W(e.blocks);for(let[s,a]of o)r.has(s)||(e=sr(e,s,a))}this.store.update(()=>e,{...t?{selection:t}:{},...n.history===!1?{history:!1}:{},...n.mergeKey?{mergeKey:n.mergeKey}:{}}),t&&n.restore!==!1&&this.#j(t)}#ie(e){let t=this.#B();if(t&&pe(t)&&t.anchor.blockId===e)return t.anchor;let n=this.#H(e);return n?{blockId:e,offset:n.caretOffset()}:{blockId:e,offset:0}}#se(e,t,n){if(this.#i||!t)return;let o=this.store.doc,r=this.#ie(e),s=n??this.#B();if(s&&!pe(s)){let p=Gt(o,s);if(o=p.doc,!p.caret)return;r=p.caret}let a=B(o.blocks,r.blockId);if(!a)return;let l=F(a.text);if(n===void 0&&t===" "&&a.type!=="code"){let p=ba(o,a,r.offset,l);if(p){let{doc:u,caret:h,inline:f}=p;f?this.#E=void 0:(this.#S=null,this.#b.close()),this.#g(u,O(h),f?{mergeKey:`text:${r.blockId}`}:{}),h.blockId!==r.blockId&&this.#y(h.blockId,0);return}}let c=Ve(a.text,r.offset,t,a.type==="code"?{}:this.#E);o=ge(o,r.blockId,c);let d={blockId:r.blockId,offset:r.offset+t.length};this.#E=void 0,this.#g(o,O(d),n!==void 0?{}:{mergeKey:`text:${r.blockId}`}),!(n!==void 0||a.type==="code")&&(t==="/"&&mr(l,r.offset)?this.#Mt(r.blockId,r.offset):t==="@"&&this.#o.mentionProvider&&mr(l,r.offset)?this.#Ct(r.blockId,r.offset):t==="["&&this.#o.pageProvider&&r.offset>0&&l[r.offset-1]==="["&&!this.#T?this.#yt(r.blockId,r.offset-1,"inline"):this.#S?this.#ut():this.#v?this.#rt():this.#T&&this.#st())}#ae(){this.#ft();let e=this.#B();if(!e||pe(e))return;let{doc:t,caret:n}=Gt(this.store.doc,e);this.#g(t,n?O(n):null)}#Je(e){let t=this.#B(),n=t&&!pe(t),{doc:o,caret:r}=n?Gt(this.doc,t):{doc:this.doc,caret:this.#ie(e)};if(!r)return;e=r.blockId;let s=B(o.blocks,e);if(!s)return;if(s.type==="page"||s.type==="table"){this.#He(e,o);return}let a=S(s.text),l=F(s.text);if(!n&&s.type!=="code"&&l==="---"){this.#xe(e,"divider");return}if(!n&&s.type!=="code"&&l==="```"){this.#xe(e,"code");return}if(s.type==="code"){this.#se(e,`
`);return}if(!n&&l.length===0&&(s.type==="bulleted"||s.type==="numbered"||s.type==="todo")){let p=de(this.store.doc.blocks,e);p&&p.depth>0?this.#qe(e):this.#xe(e,"paragraph");return}if(r.offset>=a&&(s.type==="heading"||s.type==="quote"||s.type==="callout")){this.#He(e,o);return}let c=Qi(o,e,r.offset),d={blockId:c.newBlock.id,offset:0};this.#g(c.doc,O(d)),this.#y(d.blockId,d.offset)}#He(e,t=this.doc){let{doc:n,block:o}=Zn(t,e),r={blockId:o.id,offset:0};this.#g(n,O(r)),this.#y(o.id,0)}#$e(e,t,n="deleteContent"){let o=this.#B();if(o&&!pe(o)){this.#ae();return}this.#ft();let r=this.#ie(e),s=B(this.doc.blocks,e);if(!s)return;let a=fa(s,r.offset,t,n);if(a){let d=kt(s.text,a.start,a.end);this.#g(ge(this.doc,e,d),O({blockId:e,offset:a.start}),a.merge?{mergeKey:`delete:${e}`}:{});return}if(t&&s.type!=="paragraph"&&we(s)){this.#g(st(this.doc,e,"paragraph"),O(r));return}let l=de(this.doc.blocks,e);if(t&&l&&l.depth>0){this.#qe(e);return}let c=l?.siblings[l.index+(t?-1:1)];if(!(c&&!we(c)))if(t){let d=Zi(this.doc,e);if(!d)return;let p={blockId:d.caretBlockId,offset:d.caretOffset};this.#g(d.doc,O(p)),this.#y(p.blockId,p.offset)}else{let d=er(this.doc,e);d&&this.#g(d,O(r))}}#xe(e,t,n={}){if(!B(this.store.doc.blocks,e))return;let r=st(this.store.doc,e,t,n),s={blockId:e,offset:0};if(t==="divider"){let a=H("paragraph");r=He(r,e,a,"after"),s={blockId:a.id,offset:0}}this.#g(r,O(s)),t==="image"?this.#H(e)?.focusImageInput():this.#y(s.blockId,s.offset)}#he(e,t,n){let o=de(this.store.doc.blocks,e);if(!o)return;let r={blockId:e,offset:n??this.#ie(e).offset},s=o.siblings[o.index+(t==="before"?-1:1)];if(!s){this.#y(e,r.offset);return}this.#g(un(this.store.doc,e,s.id,t),O(r)),this.#y(e,r.offset)}#ze(e,t){let n=B(this.store.doc.blocks,e);n&&Cr([n],this.#re).catch(()=>{}).finally(()=>{this.#y(e,t)})}#Ne(e){return Tr(jt({...this.doc,blocks:e},{title:!1,resolveDatabase:this.#re}))}#Ue(e){let t=zn(this.store.doc,e);if(t===this.store.doc)return;let n=this.#ie(e);this.#g(t,O(n)),this.#y(e,n.offset)}#qe(e){let t=pn(this.store.doc,e);if(t===this.store.doc)return;let n=this.#ie(e);this.#g(t,O(n)),this.#y(e,n.offset)}#Qe(e){let t=this.store.doc,n=0;for(;(de(t.blocks,e)?.depth??0)>0&&n<100;)t=pn(t,e),n+=1;if(t===this.store.doc)return;let o=this.#ie(e);this.#g(t,O(o)),this.#y(e,o.offset)}#Ee(e){let t=this.#H(e),n=B(this.store.doc.blocks,e);if(!t||!n)return;let o=this.#B(),r=S(n.text),s=o!==null&&o.anchor.blockId===e&&o.focus.blockId===e&&(o.anchor.offset===0&&o.focus.offset===r||o.anchor.offset===r&&o.focus.offset===0);if(r>0&&!s){this.#j({anchor:{blockId:e,offset:0},focus:{blockId:e,offset:r}});return}let a=this.store.doc.blocks.map(l=>l.id);a.length>0&&this.#O(a,a[0],a[a.length-1])}#Z(){let e=new Set;if(this.#f.size)for(let[t,n]of this.#p)this.#f.has(t)&&e.add(n.element);for(let t of this.#U)e.has(t)||(t.classList.remove("nb-block-selected"),t.removeAttribute("aria-selected"));for(let t of e)this.#U.has(t)||(t.classList.add("nb-block-selected"),t.setAttribute("aria-selected","true"));this.#U=e}#O(e,t,n,o=!0){if(this.#f=new Set(e),this.#$=t,this.#_=n,this.#f.size>0&&(Te(this.root)?.removeAllRanges(),this.#x.hide(),this.#A.hide(),this.#b.close(),this.#v=null,o&&this.#l.focus({preventScroll:!0}),n)){this.#M&&!this.#H(n)&&this.scrollToBlock(n);let r=this.#H(n)?.element;if(r){let s=r.getBoundingClientRect();(s.top<8||s.bottom>window.innerHeight-8)&&r.scrollIntoView({block:"nearest"})}}this.#Z(),this.#J()}#ee(e,t,n=!0){let o=Gn(this.doc.blocks,this.#s.revealed),r=o.findIndex(d=>d.id===e),s=o.findIndex(d=>d.id===t);if(r<0||s<0){B(this.store.doc.blocks,t)&&this.#O([t],t,t,n);return}let a=Math.min(r,s),l=Math.max(r,s),c=o.slice(a,l+1).map(d=>d.id);this.#O(c,e,t,n)}#Fe(e,t=!0){let n=new Set(this.#f),o=this.#$,r=this.#_;if(n.has(e)){if(n.delete(e),n.size===0){this.clearBlockSelection();return}if((o===e||!o||!n.has(o))&&(o=n.values().next().value??null),r===e||!r||!n.has(r)){let s=Array.from(n);r=s[s.length-1]??null}}else n.add(e),o??=e,r=e;this.#O(n,o,r,t)}#Ze(e){let t=e.metaKey||e.ctrlKey,n=e.key.toLowerCase();if(e.key==="Escape"){e.preventDefault();let o=this.#_;this.clearBlockSelection();let r=o?B(this.store.doc.blocks,o):null;r&&we(r)&&this.#y(r.id,S(r.text));return}if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();let o=Gn(this.doc.blocks,this.#s.revealed);if(o.length===0)return;let r=this.#_??this.#$,s=r?o.findIndex(d=>d.id===r):-1,a=e.key==="ArrowDown"?1:-1,l=s<0?a>0?0:o.length-1:Math.max(0,Math.min(o.length-1,s+a)),c=o[l]?.id;if(!c)return;e.shiftKey?this.#ee(this.#$??c,c):this.#O([c],c,c);return}if(t&&n==="a"){e.preventDefault();let o=this.store.doc.blocks.map(r=>r.id);o.length>0&&this.#O(o,o[0],o[o.length-1]);return}if(!(!this.#i&&Ae(e,o=>this.#pe(o)))){if(e.key==="Enter"&&!t&&!e.altKey&&!e.shiftKey){if(this.#i)return;e.preventDefault();let o=bt(this.store.doc.blocks,this.#f),r=o[o.length-1];if(!r)return;let{doc:s,block:a}=Zn(this.store.doc,r.id);this.clearBlockSelection();let l={blockId:a.id,offset:0};this.#g(s,O(l)),this.#y(a.id,0);return}if((e.key==="Backspace"||e.key==="Delete")&&!t){if(this.#i)return;e.preventDefault(),this.#je();return}t&&n==="d"&&(e.preventDefault(),this.#Ke())}}#Ke(){if(this.#i||this.#f.size===0)return;let{doc:e,duplicatedIds:t}=nr(this.store.doc,this.#f);if(t.length===0)return;let n=t[0],o=t[t.length-1];this.#g(e,{anchor:{blockId:n,offset:0},focus:{blockId:o,offset:0}},{restore:!1}),this.#O(t,n,o)}#je(){if(this.#i||this.#f.size===0)return;let{doc:e,focusBlockId:t}=Lt(this.store.doc,this.#f);this.clearBlockSelection();let n=t?B(e.blocks,t):null;if(n&&we(n)){let r={blockId:n.id,offset:S(n.text)};this.#g(e,O(r)),this.#y(r.blockId,r.offset);return}let o=n?{blockId:n.id,offset:0}:null;this.#g(e,o?O(o):null,{restore:!1}),n&&this.#O([n.id],n.id,n.id)}#_e(e,t){kr(e.clipboardData,Io(t,this.#re))}#et(e,t){e.preventDefault();let n=bt(this.store.doc.blocks,this.#f);n.length!==0&&(this.#_e(e,n),t&&!this.#i&&this.#je())}#at(e){if(e.preventDefault(),this.#i)return;let t=bt(this.store.doc.blocks,this.#f);if(t.length===0)return;let n=t[t.length-1],o=Array.from(e.clipboardData?.files??[]).find(u=>u.type.startsWith("image/"));if(o){this.#o.uploadImage&&this.#Te(n.id,o,new Set(t.map(u=>u.id)));return}let r=Eo(e,!!this.#o.sanitizeMediaUrl);if(!r)return;let s=this.#tt(r.blocks);if(s.length===0)return;let a=s.map(qe),l=rt(this.store.doc,n.id,a),{doc:c}=Lt(l,new Set(t.map(u=>u.id)));this.clearBlockSelection();let d=a[a.length-1];if(we(d)){let u={blockId:d.id,offset:S(d.text)};this.#g(c,O(u)),this.#y(u.blockId,u.offset);return}let p=a.map(u=>u.id);this.#g(c,{anchor:{blockId:p[0],offset:0},focus:{blockId:p[p.length-1],offset:0}},{restore:!1}),this.#O(p,p[0],p[p.length-1])}#Ie(e,t){let n=Gn(this.doc.blocks,this.#s.revealed),o=n.findIndex(r=>r.id===e);if(o>=0){for(let r=o+t;n[r];r+=t)if(we(n[r]))return n[r]}return null}#tt(e){return this.#o.sanitizeMediaUrl?Er(e,this.#be):e}#Ge(e){if(e=this.#tt(e),e.length===0||this.#i)return;let t=this.#B(),n=this.store.doc,o=null;if(t&&!pe(t)){let h=Gt(n,t);n=h.doc,o=h.caret}let r=this.#m,s=n.blocks[n.blocks.length-1],a=o??(r?this.#ie(r):s?{blockId:s.id,offset:S(s.text)}:null);if(!a)return;let l=B(n.blocks,a.blockId);if(!l)return;let c=S(l.text),d=e.map(h=>qe(h)),p=d[0];if(!p)return;let u;if(!we(l)){n=rt(n,l.id,d);let h=d[d.length-1]??l;u={blockId:h.id,offset:S(h.text)},this.#g(n,O(u)),this.#y(u.blockId,u.offset);return}if(a.offset===0&&c===0){n=ue(n,l.id,()=>({...p,id:l.id,children:[...p.children,...l.children]})),n=rt(n,l.id,d.slice(1));let h=d[d.length-1];u={blockId:l.id,offset:S(p.text)},d.length>1&&h&&(u={blockId:h.id,offset:S(h.text)})}else{let h=X(l.text,0,a.offset),f=X(l.text,a.offset,c);n=ge(n,l.id,h);let b=[...d];f.length>0&&b.push(H(l.type==="code"?"paragraph":l.type,{text:f,props:l.props})),n=rt(n,l.id,b);let m=d[d.length-1];u={blockId:m?.id??l.id,offset:S(m?.text??[])}}this.#g(n,O(u)),this.#y(u.blockId,u.offset)}#Me(){if(this.#i||this.#b.isOpen){this.#x.hide();return}let e=this.#B();if(!e||pe(e)){this.#G=null,this.#x.hide();return}let t=_n(e);if(this.#G!==null){if(this.#G===t){this.#x.hide();return}this.#G=null}let n=ni(this.root);if(!n){this.#x.hide();return}let o=Pt(this.doc.blocks,e),r=o?o.flat[o.startIndex]:null;if(!o||!r){this.#x.hide();return}let{start:s,end:a,flat:l,startIndex:c,endIndex:d}=o,p=Tt(r.text,s.offset,c===d?a.offset:S(r.text));for(let u=c+1;u<=d&&(p.highlight||p.color);u+=1){let h=l[u],f=Tt(h.text,0,u===d?a.offset:S(h.text));p.highlight!==f.highlight&&delete p.highlight,p.color!==f.color&&delete p.color}this.#x.show(n,p,r.props.align??"left",r.type,r.props.level)}#Oe(e,t=!1){if(!e)return t&&this.#m?[this.#m]:[];if(pe(e))return[e.focus.blockId];let n=Pt(this.doc.blocks,e);return n?n.flat.slice(n.startIndex,n.endIndex+1).map(o=>o.id):[]}#nt(e,t){if(this.#i)return;let n=this.#B()??this.#I;if(!n)return;let o=this.#Oe(n);if(o.length===0)return;let r=this.store.doc;for(let s of o)r=st(r,s,e,t?{level:t}:{});this.#g(r,n),this.#Me()}#ot(e){if(this.#i)return;let t=this.#B()??this.#I,n=this.#Oe(t,!0);if(n.length===0)return;let o=t??(this.#m?O({blockId:this.#m,offset:0}):null),r=this.store.doc;for(let s of n)r=xo(r,s,e);this.#g(r,o),this.#Me()}#lt(e,t,n){let o=xo(this.store.doc,e,t),r={blockId:e,offset:n};this.#g(o,O(r)),this.#y(e,n)}#it(e){this.#i||this.#ct(e)&&this.#Me()}#wt(e){this.#it((t,n,o)=>bi(t,n,o,e))}#kt(e){this.#it((t,n,o)=>gi(t,n,o,e))}#ct(e){let t=this.#B()??this.#I;if(!t||pe(t))return!1;let n=Pt(this.doc.blocks,t);if(!n)return!1;let{start:o,end:r,flat:s,startIndex:a,endIndex:l}=n,c=this.store.doc;for(let d=a;d<=l;d+=1){let p=s[d],u=d===a?o.offset:0,h=d===l?r.offset:S(p.text);c=ge(c,p.id,e(p.text,u,h))}return this.#g(c,t),!0}#Se(e){if(this.#i)return;let t=this.#B()??this.#I;if(!t)return;if(pe(t)){let o=B(this.store.doc.blocks,t.anchor.blockId);if(!o)return;let s={...this.#E??zt(o.text,t.anchor.offset)??{}};delete s.mention,delete s.page,s[e]?delete s[e]:s[e]=!0,this.#E=s,this.#N=_n(t),this.#x.update(s,o.props.align??"left",o.type,o.props.level),this.#x.hide();return}this.#ct((o,r,s)=>Ln(o,r,s,e))&&this.#Me()}#ht(){if(this.#i)return;let e=this.#B();if(!e||pe(e))return;let t=ni(this.root);if(!t)return;let n=Pt(this.doc.blocks,e);if(!n)return;let{start:o,end:r,flat:s,startIndex:a,endIndex:l}=n,c=s[a],d=Tt(c.text,o.offset,a===l?r.offset:S(c.text)).link;this.#x.hide(),this.#A.show(t,d,p=>{if(this.#i||(this.#j(e),p===void 0))return;let u=p?Nc(p):null;this.#ct((h,f,b)=>Ct(h,f,b,{link:u}))})}async#Ct(e,t){let n=this.#o.mentionProvider;if(!n||this.#i)return;this.#S=null,this.#T=null;let o={blockId:e,start:t,end:t+1,query:""};this.#v=o;let r;try{r=await Promise.resolve(n.search(""))}catch{this.#v===o&&(this.#v=null);return}if(this.#v===o){if(this.#i||!this.#bt(e,t)){this.#v=null;return}this.#b.open({items:this.#mt(r,o),anchor:Ho(this.#pt(e)),filterable:!0,query:o.query,width:280,onClose:()=>{this.#v===o&&(this.#v=null)}}),o.query.length>0&&this.#rt(!0)}}#ft(){this.#ne||!this.#v&&!this.#T||(this.#ne=!0,queueMicrotask(()=>{this.#ne=!1,this.#v?this.#rt():this.#T&&this.#st()}))}#bt(e,t){return this.#l.contains(this.root.activeElement)&&this.#We(e)>=t}#We(e){let t=this.#B();return t&&pe(t)&&t.anchor.blockId===e?t.anchor.offset:-1}#gt(e,t){if(t<=e.start)return null;let n=B(this.doc.blocks,e.blockId);if(!n)return null;let o=F(n.text).slice(e.start+1,t);return/\s/u.test(o)?null:o}#rt(e=!1){let t=this.#v;if(!t)return;let n=this.#We(t.blockId),o=this.#gt(t,n);if(o===null){this.#v===t&&(this.#v=null),this.#b.close();return}let r=o!==t.query;if(t.end=n,t.query=o,!this.#b.isOpen)return;this.#b.setQuery(o);let s=this.#o.mentionProvider;if(!s||!e&&!r)return;let a=++this.#Q;Promise.resolve(s.search(o)).then(l=>{this.#v!==t||a!==this.#Q||this.#b.setItems(this.#mt(l,t))}).catch(()=>{})}#mt(e,t){return e.map(n=>({label:n.label,icon:"user",group:this.t("Mentions"),keywords:[n.id,...n.keywords??[]],action:()=>this.#Tt(t,n)}))}#Tt(e,t){let n=B(this.store.doc.blocks,e.blockId);if(!n)return;let o=Math.min(e.end,S(n.text)),r=kt(n.text,e.start,o),s=`@${t.label}`,a=Ve(r,e.start,s,{mention:{id:t.id,label:t.label,...t.kind?{kind:t.kind}:{}}}),l=ge(this.store.doc,e.blockId,a);this.#v=null;let c={blockId:e.blockId,offset:e.start+s.length};this.#g(l,O(c)),this.#y(e.blockId,c.offset)}async#yt(e,t,n){let o=this.#o.pageProvider;if(!o||this.#i)return;let r=n==="inline"?2:0,s={blockId:e,start:t,end:t+r,query:"",triggerLength:r,mode:n,items:[]};this.#S=null,this.#v=null,this.#T=s;let a=this.#P,l;try{l=await Promise.resolve(o.search(""))}catch{this.#T===s&&(this.#T=null);return}if(!(this.#C||this.#i||a!==this.#P||this.#T!==s)){if(!this.#bt(e,s.start+s.triggerLength)){this.#T=null;return}s.items=l,this.#b.open({items:this.#dt(l,s),anchor:Ho(this.#pt(e)),filterable:!0,query:s.query,width:300,onClose:()=>{this.#T===s&&(this.#T=null)}}),s.query.length>0&&this.#st(!0)}}#st(e=!1){let t=this.#T;if(!t)return;let n=this.#We(t.blockId),o=n>=0?B(this.doc.blocks,t.blockId):void 0,r=t.start+t.triggerLength,s=o?F(o.text):"",a=t.triggerLength===0||s.slice(t.start,t.start+2)==="[[",l=o&&n>=r?s.slice(r,n):"";if(!o||!a||n<r||l.includes(`
`)){this.#T===t&&(this.#T=null),this.#b.close();return}if(t.end=n,t.mode==="inline"&&l.endsWith("]]")){let f=l.slice(0,-2).trim(),b=f.toLowerCase(),m=b?t.items.find(v=>(v.title.trim()||this.t("Untitled page")).toLowerCase()===b):void 0;if(m){this.#b.close(!1),this.#Ye(t,m);return}let g=this.#o.pageProvider,x={...t,end:n},w=s.slice(x.start,x.end);this.#T===t&&(this.#T=null),this.#b.close(),f&&g&&this.#Dt(x,f,w);return}let c=t.mode==="inline"?l.replace(/\]+$/u,""):l,d=c!==t.query;if(t.query=c,!this.#b.isOpen)return;this.#b.setQuery(c);let p=this.#o.pageProvider;if(!p||!e&&!d){d&&this.#b.setItems(this.#dt(t.items,t));return}let u=++this.#te,h=this.#P;Promise.resolve(p.search(c)).then(f=>{this.#C||this.#i||h!==this.#P||this.#T!==t||u!==this.#te||(t.items=f,this.#b.setItems(this.#dt(f,t)))}).catch(()=>{})}#dt(e,t){let n=e.map(a=>{let l=a.title.trim()||this.t("Untitled page"),c=a.icon?.trim();return{label:l,icon:c?{text:c}:"page",group:this.t("Pages"),keywords:[a.id,l],action:()=>this.#Ye(t,a)}}),o=this.#o.pageProvider,r=t.query.trim(),s=r.length>0&&e.some(a=>(a.title.trim()||this.t("Untitled page")).toLowerCase()===r.toLowerCase());return o?.create&&r.length>0&&!s&&n.push({label:this.t('Create "{name}"',r),description:this.t("New page"),icon:"plus",group:this.t("Create"),keywords:[r,"create","new"],action:()=>{this.#Et(t,r)}}),n}#Ye(e,t,n=!1){let o=t.id.trim();if(!o)return;let r=t.title.trim()||"Untitled page",s=t.icon?.trim(),a=B(this.store.doc.blocks,e.blockId);if(!a)return;let l=Math.min(e.end,S(a.text)),c=kt(a.text,e.start,l);(!n||this.#T===e)&&(this.#T=null);let d=n&&this.#f.size===0?this.#B():null,p=!n||d!==null&&(d.anchor.blockId===e.blockId||d.focus.blockId===e.blockId);if(e.mode==="block"){let g=ge(this.store.doc,e.blockId,c),x=B(g.blocks,e.blockId),w,v;if(x&&x.type==="paragraph"&&S(x.text)===0)w=st(g,e.blockId,"page",{pageId:o,pageTitle:r,...s?{pageIcon:s}:{}}),v=e.blockId;else{let C=H("page",{props:{pageId:o,pageTitle:r,...s?{pageIcon:s}:{}}});w=He(g,e.blockId,C,"after"),v=C.id}if(p){let C={blockId:v,offset:0};this.#g(w,O(C),{restore:!1}),this.#y(v,0)}else this.#g(w,d,{restore:!1});return}let u=Ve(c,e.start,r,{page:{id:o,title:r,...s?{icon:s}:{}}}),h=ge(this.store.doc,e.blockId,u);if(!n){let g={blockId:e.blockId,offset:e.start+r.length};this.#g(h,O(g)),this.#y(e.blockId,g.offset);return}let f=r.length-(l-e.start),b=g=>g.blockId!==e.blockId||g.offset<=e.start?g:g.offset>=l?{blockId:g.blockId,offset:Math.max(0,g.offset+f)}:{blockId:g.blockId,offset:e.start+r.length},m=d?{anchor:b(d.anchor),focus:b(d.focus)}:null;this.#g(h,m,{restore:p})}async#Dt(e,t,n){let o=this.#o.pageProvider;if(!o||this.#i)return;let r=this.#P,s;try{s=await Promise.resolve(o.search(t))}catch{return}if(this.#C||this.#i||r!==this.#P)return;let a=t.toLowerCase(),l=s.find(p=>(p.title.trim()||this.t("Untitled page")).toLowerCase()===a);if(!l?.id)return;let c=B(this.store.doc.blocks,e.blockId);if(!c)return;let d=F(c.text);e.end>d.length||d.slice(e.start,e.end)!==n||this.#Ye(e,l,!0)}async#Et(e,t){let n=this.#o.pageProvider;if(!n?.create||this.#i)return;let o=B(this.store.doc.blocks,e.blockId);if(!o)return;let r=F(o.text),s={...e,end:Math.min(e.end,r.length)},a=this.#P;try{let l=await Promise.resolve(n.create(t));if(this.#C||this.#i||a!==this.#P||!l?.id)return;let c=B(this.store.doc.blocks,s.blockId);if(!c||F(c.text)!==r)return;this.#Ye(s,l,!0)}catch{}}async#It(e,t){let n=this.#o.pageProvider;if(!n?.create||this.#i)return;let o=B(this.store.doc.blocks,e);if(!o)return;let r=F(o.text),s=o.type,a=this.#P;try{let l=await Promise.resolve(n.create("Untitled"));if(this.#C||this.#i||a!==this.#P||!l?.id)return;let c=B(this.store.doc.blocks,e);if(!c||c.type!==s||F(c.text)!==r)return;this.#Ye({blockId:e,start:t,end:t,query:"",triggerLength:0,mode:"block",items:[]},l,!0)}catch{}}#Mt(e,t){this.#v=null,this.#T=null;let n={blockId:e,start:t,end:t+1};this.#S=n;let o=l=>(...c)=>{this.#xt(n),l(...c)},r=this.#pt(e),s=this.#o.pageProvider,a=Fa({t:this.t,convert:o((l,c)=>this.#xe(e,l,c)),insertText:l=>this.#Lt(n,e,l),alignBlock:o(l=>this.#lt(e,l,t)),moveBlock:o(l=>this.#he(e,l,t)),copyBlock:o(()=>this.#ze(e,t)),...s&&{linkPage:o(()=>{this.#y(e,t),this.#yt(e,t,"block")})},...s?.create&&{createPage:o(()=>{this.#y(e,t),this.#It(e,t)})}});if(this.#F.size&&!t){let l=B(this.doc.blocks,e);if(l?.type==="paragraph"&&!l.children.length&&F(l.text)==="/")for(let c of this.#F.values())a.push({label:c.label,...c.group&&{group:c.group},...c.keywords&&{keywords:c.keywords},icon:"file",action:()=>this.#St(n,c)})}this.#b.open({items:a,anchor:Ho(r),filterable:!0,query:"",width:330,onClose:()=>{this.#S=null}})}#St(e,t){let{blockId:n,end:o}=e,r=this.doc,s=()=>!this.#i&&!this.#R&&!this.#C&&this.doc===r&&this.#F.get(t.id)===t&&this.#We(n)===o,a=B(r.blocks,n);if(!s()||a?.type!=="paragraph"||a.children.length||F(a.text)!=="/"+this.#b.query)return;let l=t.create();if(!s()||!ve(l.type))return;let c=Ue([l]),d=new Set(c.map(h=>h.id));if(d.size!==c.length||Ue(r.blocks).some(h=>d.has(h.id)))return;let p=ge(r,n,[]),u=O({blockId:n,offset:0});this.#ue&&(this.store.update(()=>p,{history:!1,selection:u}),this.doc!==p||this.#i||this.#C)||(this.store.update(()=>He(p,n,l,"before"),{undoBase:{doc:p,selection:u},selection:u}),this.#y(n,0))}#ut(){let e=this.#S;if(!e||this.#R)return;if(!this.#b.isOpen){this.#S=null;return}let t=this.#We(e.blockId),n=this.#gt(e,t);if(n===null){this.#b.close();return}e.end=t,this.#b.setQuery(n)}#xt(e){let t=B(this.store.doc.blocks,e.blockId);if(!t)return;let n=S(t.text),o=Math.min(e.end,n),r=kt(t.text,e.start,o),s=ge(this.store.doc,e.blockId,r);this.#S=null,this.store.update(()=>s,{history:!1,selection:O({blockId:e.blockId,offset:e.start})})}#Lt(e,t,n){let o=e.start;this.#xt(e);let r=B(this.store.doc.blocks,t);if(!r)return;let s=ge(this.store.doc,t,Ve(r.text,o,n)),a={blockId:t,offset:o+n.length};this.#g(s,O(a)),this.#y(t,a.offset)}#Rt(e){let t=this.getBlockLink(e);t&&Tr(t)}#Bt(e){let t=Ue(this.store.doc.blocks);if(t.length<=1){let c=B(this.store.doc.blocks,e);if(!c)return;if(c.type!=="paragraph"){let d=H("paragraph",{id:e}),p=ue(this.store.doc,e,()=>d),u={blockId:e,offset:0};this.#g(p,O(u)),this.#y(e,0);return}this.#g(ge(this.store.doc,e,[]),O({blockId:e,offset:0}));return}let n=de(this.store.doc.blocks,e),o=n&&n.index>0?n.siblings[n.index-1]:null,r=n?.siblings[n.index+1]??null,s=this.store.doc,a=B(s.blocks,e)?.children??[];a.length>0&&(s=rt(s,e,a)),s=Lt(s,new Set([e])).doc;let l={blockId:o?.id??r?.id??t[0]?.id??e,offset:0};this.#g(s,O(l)),this.#y(l.blockId,l.offset)}#vt(){if(this.#C||this.#R)return;let e=this.#B();this.#I=e,e?(this.store.setSelection(e),this.#m=e.focus.blockId):this.#m=null;let t=e?_n(e):"";t!==this.#N&&!this.#x.isVisible&&(this.#E=void 0),this.#N=t,this.#Me(),this.#ut(),this.#rt(),this.#st(),this.#J(),this.#o.onSelectionChange?.(e)}#pt(e){let t=this.#H(e)?.textElement;return t?Xr(t):new DOMRect}};function Zn(i,e){let t=H("paragraph");return{doc:He(i,e,t,"after"),block:t}}J();var Fc=typeof HTMLElement>"u"?class{}:HTMLElement,Fo=class extends Fc{static observedAttributes=["readonly","theme","placeholder","min-height","doc"];#e=null;#n=null;#o;#i;#t;virtualize;dictionary;databaseProvider;resolveDatabase;#r;get collaboration(){return this.#r}set collaboration(e){e!==this.#r&&(this.#r=e,this.#e?.setCollaboration(e??null))}#h;#l;#d;get sanitizeMediaUrl(){return this.#l}set sanitizeMediaUrl(e){this.#l=e,this.#e?.setMediaUrlSanitizer(e)}get onBlockedMediaUrl(){return this.#d}set onBlockedMediaUrl(e){this.#d=e,this.#e?.setMediaUrlBlockedHandler(e)}get onRelationSync(){return this.#h}set onRelationSync(e){this.#h=e,this.#e?.setRelationSync(e)}#c;#s;#u;constructor(e){super(),this.#u=e,this.attachShadow({mode:"open"})}connectedCallback(){if(this.#e){this.connectedMoveCallback();return}let e=this.#n??this.getAttribute("doc")??void 0;this.#e=this.#u(this,{...e===void 0?{}:{doc:e},...this.virtualize!==void 0&&{virtualize:this.virtualize},...this.dictionary&&{dictionary:this.dictionary},readonly:this.hasAttribute("readonly"),theme:this.getAttribute("theme")??"light",...this.hasAttribute("placeholder")?{placeholder:this.getAttribute("placeholder")}:{},onChange:(o,r)=>{this.#n=o,this.dispatchEvent(new CustomEvent("nobita-change",{detail:{doc:o,source:r.source},bubbles:!0,composed:!0}))},onSelectionChange:o=>{this.dispatchEvent(new CustomEvent("nobita-selection",{detail:{selection:o},bubbles:!0,composed:!0}))},...this.#o?{mentionProvider:this.#o}:{},...this.#i?{pageProvider:this.#i}:{},...this.#t?{uploadImage:this.#t}:{},onOpenPage:o=>{this.#c?.(o),this.dispatchEvent(new CustomEvent("nobita-page-open",{detail:{pageId:o},bubbles:!0,composed:!0}))},databaseProvider:o=>this.databaseProvider?.(o)??[],resolveDatabase:(o,r)=>this.resolveDatabase?.(o,r),onRelationSync:this.onRelationSync,...this.#l&&{sanitizeMediaUrl:this.#l},...this.#d&&{onBlockedMediaUrl:this.#d},...this.collaboration&&{collaboration:this.collaboration},resolvePage:o=>this.#s?.(o)??null}),this.#p();let t=this.#e,n=()=>{t===this.#e&&this.dispatchEvent(new CustomEvent("nobita-ready",{bubbles:!0,composed:!0}))};this.collaboration?t.collaborationReady.then(n):n()}connectedMoveCallback(){this.#e?.[Pr]()}disconnectedCallback(){let e=this.#e;e&&queueMicrotask(()=>{this.isConnected||this.#e!==e||(this.#n=e.getDoc(),e.destroy(),this.#e=null)})}attributeChangedCallback(e,t,n){if(!this.#e){e==="doc"&&n!==null&&(this.doc=n);return}switch(e){case"readonly":this.#e.setReadonly(n!==null);break;case"theme":this.#e.setTheme(n??"light");break;case"placeholder":this.#e.setPlaceholder(n??void 0);break;case"min-height":this.#p();break;case"doc":n!==null&&this.#e.setDoc(n);break;default:break}}get editor(){return this.#e}get doc(){return this.#e?.getDoc()??this.#n}set doc(e){this.#e&&e===this.#e.doc||(this.#e?this.#e.setDoc(e):this.#n=typeof e=="string"?Bt(e):e)}get mentionProvider(){return this.#o}set mentionProvider(e){this.#o=e,this.#e?.setMentionProvider(e)}get pageProvider(){return this.#i}set pageProvider(e){this.#i=e,this.#e?.setPageProvider(e)}get uploadImage(){return this.#t}set uploadImage(e){this.#t=e,this.#e?.setUploadImage(e)}get onOpenPage(){return this.#c}set onOpenPage(e){this.#c=e}get resolvePage(){return this.#s}set resolvePage(e){this.#s=e,this.#e?.refreshPageLinks()}get value(){return this.getJSON()}set value(e){this.doc=e}get markdown(){return this.getMarkdown()}focus(e){this.#e?.focus()}undo(){return this.#e?.undo()??!1}redo(){return this.#e?.redo()??!1}getMarkdown(){return this.#e?this.#e.getMarkdown():this.#n?jt(this.#n,{resolveDatabase:(e,t)=>this.resolveDatabase?.(e,t)}):""}getJSON(){let e=this.doc;return e?bn(e):""}insertPageLink(e,t={}){return this.#e?.insertPageLink(e,t)??null}insertInlinePageLink(e){return this.#e?.insertInlinePageLink(e)??!1}refreshPageLinks(){this.#e?.refreshPageLinks()}getSelectedBlockIds(){return this.#e?.getSelectedBlockIds()??[]}selectBlocks(e){this.#e?.selectBlocks(e)}clearBlockSelection(){this.#e?.clearBlockSelection()}setReadonly(e){e?this.setAttribute("readonly",""):this.removeAttribute("readonly")}setTheme(e){this.setAttribute("theme",e)}#p(){let e=this.getAttribute("min-height");e?this.style.setProperty("--nb-min-height",e):this.style.removeProperty("--nb-min-height")}};var ja=`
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

.nb-block[data-type="numbered"] > .nb-row > .nb-marker {
  flex-basis: auto;
  width: max-content;
  min-width: 26px;
  padding-right: 4px;
}
.nb-number {
  white-space: nowrap;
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
`;var Hr=`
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
`;var Nr=`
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
.nb-db-tabs { display: flex; gap: inherit; }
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

`;var _a=Hr+Nr+ja;ee();function Ga(i){let e=new WeakMap;return(t,n)=>{let o=t.ownerDocument,r=o.defaultView?.CSSStyleSheet,s=t.adoptedStyleSheets;if(!s||!r?.prototype.replaceSync){t.prepend(y("style",void 0,i));return}let a=e.get(o);a||(a=new r,a.replaceSync(i),e.set(o,a)),!s.includes(a)&&(t.adoptedStyleSheets=[a,...s],n.addEventListener("abort",()=>{t.adoptedStyleSheets=t.adoptedStyleSheets.filter(l=>l!==a)}))}}J();ee();J();ee();J();ee();var Fr={strong:"bold",em:"italic",u:"underline",s:"strike",code:"code"};function K(i,e,t,n={}){return R(i,{...n,icon:e,title:n.title??t,ariaLabel:t})}var te=(i,e)=>`${i}\0${e}`;function Wa(i,e,t){return i.isComposing||i.keyCode===229||!!(t&&e.has(t))}function Xt(i){if(!(i.metaKey||i.ctrlKey))return null;let e=i.key.toLowerCase();return e==="b"?"strong":e==="i"?"em":e==="u"?"u":e==="e"?"code":e==="s"&&i.shiftKey?"s":null}function Ke(i){return JSON.stringify(i??[])}function Or(i){return z(Wt(i).map(e=>({...e,text:e.text.replace(/\r?\n/gu," "),...e.marks?{marks:{...e.marks}}:{}})))}function Oo(i){return i.classList.contains("nb-db-page-text")||i.dataset.multiline==="true"}function ct(i){return Oo(i)?z(Wt(i)):Or(i)}function eo(i,e,t){if(Oo(i)){e.length>0?Je(i,e,t):i.replaceChildren();return}e.some(n=>n.marks)?Je(i,e,t):i.textContent=F(e)}function Ht(i){return Object.assign(Object.create(null),i.cells)}var Vr=[{type:"text",label:"Text"},{type:"number",label:"Number"},{type:"progress",label:"Progress"},{type:"select",label:"Select"},{type:"multi-select",label:"Multi-select"},{type:"date",label:"Date"},{type:"checkbox",label:"Checkbox"},{type:"url",label:"URL"},{type:"image",label:"Image"},{type:"files",label:"Files"},{type:"people",label:"People"},{type:"formula",label:"Formula"},{type:"relation",label:"Relation"}],Jt={text:"text",number:"hash",progress:"progress",select:"tag","multi-select":"tag",date:"calendar",checkbox:"checkboxSquare",url:"link",image:"image",files:"file",people:"user",formula:"hash",relation:"link"},Vo={contains:"contains",doesNotContain:"does not contain",startsWith:"starts with",endsWith:"ends with",is:"is",isNot:"is not",isEmpty:"is empty",isNotEmpty:"is not empty",equal:"equals",notEqual:"does not equal",greaterThan:"greater than",lessThan:"less than",greaterThanOrEqual:"greater than or equal",lessThanOrEqual:"less than or equal",before:"before",after:"after",isChecked:"is checked",isUnchecked:"is not checked",isAnyOf:"is any of",isNoneOf:"is none of",containsAny:"contains any of",containsAll:"contains all of",doesNotContainAny:"does not contain any of",doesNotContainAll:"does not contain all of"},$r="application/x-nobita-database-rows";function Nt(i){return i.type==="formula"||i.type==="relation"}function Fe(i){return y("div","nb-db-pop-title",i)}function je(i,e){let t=document.createElement("select");t.setAttribute("aria-label",i);for(let n of e){let o=document.createElement("option");o.value=n.value,o.textContent=n.label,n.selected&&(o.selected=!0),t.append(o)}return t}function zr(i){let e=["isEmpty","isNotEmpty"];return i==="checkbox"?["isChecked","isUnchecked","is","isNot"]:i==="number"||i==="progress"||i==="formula"?["equal","notEqual","greaterThan","lessThan","greaterThanOrEqual","lessThanOrEqual",...i==="formula"?["contains","is","isNot"]:[],...e]:i==="date"?["before","after","is","isNot",...e]:i==="select"?["is","isNot","isAnyOf","isNoneOf",...e]:i==="multi-select"?["containsAny","containsAll","doesNotContainAny","doesNotContainAll",...e]:i==="image"?["contains","doesNotContain","is","isNot",...e]:i==="files"||i==="people"?e:["contains","doesNotContain","startsWith","endsWith","is","isNot",...e]}function Xa(i){return zr(i)[0]??"is"}var Ya=new Map;function Oc(i,e,t){let n=i==="percent"||i==="currency"?i:"decimal",o=`${n}|${e??""}|${n==="currency"?t:""}`,r=Ya.get(o);if(r)return r;let s=e===void 0?{}:{minimumFractionDigits:e,maximumFractionDigits:e};return n==="percent"?r=new Intl.NumberFormat(void 0,{style:"percent",useGrouping:!1,...s}):n==="currency"?r=new Intl.NumberFormat(void 0,{style:"currency",currency:t,...s}):r=new Intl.NumberFormat(void 0,{style:"decimal",useGrouping:!1,...e===void 0?{maximumFractionDigits:0}:s}),Ya.set(o,r),r}function Re(i,e){if(!i)return"";let t=Number.parseFloat(i);if(!Number.isFinite(t))return i;let n=typeof e.data?.decimal=="number"?e.data.decimal:void 0,o=n===void 0?void 0:Math.max(0,Math.min(6,Math.round(n))),r=typeof e.data?.format=="string"?e.data.format:"number",s=r==="currency"?typeof e.data?.currency=="string"?e.data.currency:"USD":"";try{return Oc(r,o,s).format(t)}catch{return t.toFixed(o??0)}}function $o(i){return`${i.type}\0${(i.options??[]).join("")}`}function zo(i){return!!(i&&["text","number","date","url"].includes(i.type))}function Qt(i,e){let t=new Set(e),n=[],o=0;for(let r of i)if(t.has(r)){let s=e[o];s!==void 0&&(n.push(s),o+=1)}else n.includes(r)||n.push(r);for(;o<e.length;){let r=e[o];r!==void 0&&n.push(r),o+=1}return n}function vn(i,e){let t=[...e];for(let o of i)t.includes(o.key)||t.push(o.key);let n=new Map(i.map(o=>[o.key,o]));return t.map(o=>{let r=n.get(o);return r?{...r,...r.manuallyCardSort?{manuallyCardSort:[...r.manuallyCardSort]}:{}}:{key:o}})}function Ja(i,e){let t=Oe(i.getRootNode());if(!t?.collapsed||!i.contains(t.startContainer))return!1;let n=fe(i,t.startContainer,t.startOffset);return e==="start"?n===0:n>=fe(i,i,i.childNodes.length)}function et(i,e){let t={...i??{}};return e?t.text=e:delete t.text,delete t.runs,t}function Qa(i,e,t,n=[],o){if(e.replaceChildren(),o&&e.setAttribute("aria-label",t?`${o}: ${t}`:o),!t){e.classList.add("is-empty"),e.append(y("span",void 0,i("Select…")));return}e.classList.remove("is-empty");let r=y("span","nb-db-dot"),s=["#3b82f6","#f59e0b","#10b981","#ef4444","#8b5cf6","#06b6d4"],a=n.indexOf(t),l=2166136261;for(let d of t)l^=d.charCodeAt(0),l=Math.imul(l,16777619);let c=a>=0?a:Math.abs(l);r.style.background=s[c%s.length]??"#3b82f6",e.append(r,y("span",void 0,t))}function Za(i,e,t,n){if(e.replaceChildren(),n&&e.setAttribute("aria-label",t.length>0?`${n}: ${t.join(", ")}`:n),e.classList.toggle("is-empty",t.length===0),t.length===0){e.append(y("span",void 0,i("Select…")));return}for(let o of t.slice(0,3))e.append(y("span","nb-db-chip",o));t.length>3&&e.append(y("span","nb-db-chip",`+${t.length-3}`))}function tt(i){if(!i)return null;let e=i.trim();if(e.endsWith("%")&&(e=e.slice(0,-1).trim()),!e)return null;let t=Number(e);return Number.isFinite(t)?Math.max(0,Math.min(100,Math.round(t))):null}function wn(i,e,t){let n=tt(e);i.setAttribute("aria-label",t),i.setAttribute("aria-valuemin","0"),i.setAttribute("aria-valuemax","100");let o=i.querySelector(".nb-db-progress-fill"),r=i.querySelector(".nb-db-progress-label");if(n===null){i.removeAttribute("aria-valuenow"),i.setAttribute("aria-valuetext","Empty"),i.dataset.value="",i.classList.add("is-empty"),o&&(o.style.width="0%"),r&&(r.textContent="");return}i.setAttribute("aria-valuenow",String(n)),i.setAttribute("aria-valuetext",`${n}%`),i.dataset.value=String(n),i.classList.remove("is-empty"),o&&(o.style.width=`${n}%`),r&&(r.textContent=`${n}%`)}function el(i,e,t,n){if(e.replaceChildren(),e.classList.toggle("is-empty",!t),n&&e.setAttribute("aria-label",t?i("{name}: image",n):n),t){let o=y("img","nb-db-thumb");o.src=t,o.alt="",o.loading="lazy",o.draggable=!1,e.append(o);return}e.append(y("span","nb-db-image-empty",i("Add image…")))}function tl(i,e,t,n){e.replaceChildren(),e.classList.toggle("is-empty",t.length===0);let o=t.length===0?"":t.length===1?t[0].name:i("{count} files",t.length);n&&e.setAttribute("aria-label",o?`${n}: ${o}`:n),e.append(y("span",void 0,o||i("Add file…")))}function nl(i,e,t,n){e.replaceChildren(),e.classList.toggle("is-empty",t.length===0);let o=t.map(r=>r.label).join(", ");n&&e.setAttribute("aria-label",o?`${n}: ${o}`:n),e.append(y("span",void 0,o||i("Add people…")))}function ol(i,e,t){if(["files","people","formula","relation"].includes(t))return null;let n=be(i,e);if(t==="checkbox")return{checked:/^(true|1|yes|✓)$/iu.test(n.trim())};if(t==="multi-select"){let o=n.split(/[,;]/u).map(r=>r.trim()).filter(Boolean);return o.length>0?{values:o}:{}}if(t==="progress"){let o=tt(n);return o===null?{}:{text:String(o)}}if(t==="image"){let o=ce(n);return o?{text:o}:{}}return n?{text:n}:{}}function kn(i,e,t){let n={...e??{}};if(i.type==="checkbox")return t==="true"?n.checked=!0:delete n.checked,n;if(i.type==="multi-select")return t?n.values=[t]:delete n.values,n;if(delete n.runs,i.type==="progress"){let o=tt(t);return o!==null?n.text=String(o):delete n.text,n}return t?n.text=t:delete n.text,n}function to(i){return i.type==="checkbox"?{columnId:i.id,operator:"isChecked"}:i.type==="select"?{columnId:i.id,operator:"is",value:i.options?.[0]??""}:i.type==="multi-select"?{columnId:i.id,operator:"containsAny",value:i.options?.[0]??""}:i.type==="number"||i.type==="progress"||i.type==="formula"?{columnId:i.id,operator:"equal",value:""}:i.type==="image"?{columnId:i.id,operator:"isNotEmpty"}:i.type==="date"?{columnId:i.id,operator:"is",value:""}:{columnId:i.id,operator:"contains",value:""}}function il(i,e){let t=[];for(let n of i.conditions)if(n.type==="group"){let o=il(n,e);o.conditions.length>0&&t.push(o)}else n.columnId!==e&&t.push(n);return{...i,conditions:t}}function Ur(i,e){let t=i.filters.filter(f=>f.columnId!==e),n=i.filter?il(i.filter,e):void 0,o=i.groupBy&&i.groupBy!==e?i.groupBy:void 0,r=i.groupBy===e,s=(i.sorts??(i.sort?[i.sort]:[])).filter(f=>f.columnId!==e),a=i.sort&&i.sort.columnId!==e?i.sort:void 0,l=(i.hiddenColumns??[]).filter(f=>f!==e),c={...i.stats??{}};delete c[e];let d=i.columns?.filter(f=>f.id!==e),p=i.header?{...i.header.titleColumnId===e?{}:{titleColumnId:i.header.titleColumnId},...i.header.iconColumnId===e?{}:{iconColumnId:i.header.iconColumnId}}:void 0,{coverColumnId:u,...h}=i;return{...h,filters:t,...n?{filter:n}:{},...o?{groupBy:o}:r?{groupProperties:[]}:{},...r?{hideEmptyGroups:!1}:{},...s.length>0?{sorts:s}:{},...a?{sort:a}:{},...d?{columns:d}:{},...l.length>0?{hiddenColumns:l}:{},...Object.keys(c).length>0?{stats:c}:{},...p&&Object.keys(p).length>0?{header:p}:{},...u&&u!==e?{coverColumnId:u}:{}}}function qr(i,e){if(e.size===0)return[...i];let t=!1,n=i.map(o=>{if(!o.groupProperties?.length)return o;let r=!1,s=o.groupProperties.map(a=>{if(!a.manuallyCardSort?.length)return a;let l=a.manuallyCardSort.filter(p=>!e.has(p));if(l.length===a.manuallyCardSort.length)return a;r=!0;let{manuallyCardSort:c,...d}=a;return l.length>0?{...d,manuallyCardSort:l}:d});return r?(t=!0,{...o,groupProperties:s}):o});return t?n:[...i]}function Uo(i,e,t,n,o){let r=e.cells[t.id],s=i.readonly,a=o==="grid"?K("nb-db-check","check",t.name,{disabled:s}):R("nb-db-check nb-db-detail-check",{icon:"check",disabled:s});return a.setAttribute("role","checkbox"),a.setAttribute("aria-checked",String(!!r?.checked)),a.addEventListener("click",l=>{o==="grid"&&l.preventDefault();let c=a.getAttribute("aria-checked")!=="true";a.setAttribute("aria-checked",String(c));let d=o==="detail"?r:r?.text?{text:r.text}:{};i.commitCell(e.id,t.id,{...d,checked:c},`db:${e.id}:${t.id}`)},{signal:n}),a}function no(i,e,t,n,o){let r=n?.text??"";if(o==="detail"&&Nt(t)){e.textContent=Se(n,t.type);return}switch(t.type){case"formula":{e.textContent=Se(n,"formula");let s=/^#(?:SYNTAX|REF|CYCLE|TYPE|DIV0|LIMIT)$/.test(r);e.classList.toggle("nb-db-error",s),e.title=s?i.t("Formula error ")+r:i.t("Edit formula");break}case"checkbox":e.setAttribute("aria-checked",String(!!n?.checked));break;case"select":Qa(i.t,e,r,t.options,t.name);break;case"relation":case"multi-select":Za(i.t,e,n?.values??[],t.name);break;case"files":tl(i.t,e,n?.files??[],t.name);break;case"people":nl(i.t,e,n?.people??[],t.name);break;case"image":el(i.t,e,i.host.mediaUrl(r,"image"),t.name);break}}function qo(i,e,t,n,o){let r=o==="detail",s=t.type==="image"?r?"nb-db-detail-image":"nb-db-select nb-db-image-cell":t.type==="select"?"nb-db-select":"nb-db-select nb-db-multi",a=R(s,{disabled:i.readonly});r&&a.classList.add("nb-db-detail-picker"),no(i,a,t,e.cells[t.id],o);let l=()=>{let{popovers:c}=i;if(Nt(t)){let d=r?t.relation:t.type==="relation";c.openComputed(t.id,a,d?e.id:void 0)}else t.type==="select"?c.openSelectPopover(t.id,e.id,a):t.type==="image"?c.openImagePopover(t.id,e.id,a):t.type==="multi-select"?c.openMultiSelectPopover(t.id,e.id,a):t.type==="files"?c.openFilesPopover(t.id,e.id,a):c.openPeoplePopover(t.id,e.id,a)};return a.addEventListener("click",l,{signal:n}),{button:a,open:l}}function Ko(i,e,t,n,o,r){let s=y("input",o==="grid"?"nb-db-input":"nb-db-detail-input");s.disabled=i.readonly,s.type="text",o==="grid"&&s.setAttribute("aria-label",t.name);let a=t.type==="number",l=()=>i.currentCell(e.id,t.id);if(a){s.inputMode="decimal";let c=()=>{s.value=Re(l()?.text??"",t)};c(),s.addEventListener("blur",c,{signal:n})}else o==="grid"&&(s.placeholder="YYYY-MM-DD"),s.value=e.cells[t.id]?.text??"";return s.addEventListener("input",()=>{let c=a?s.value.replace(/[^0-9eE+.-]/gu,""):s.value;i.commitCell(e.id,t.id,et(l(),c),`db:${e.id}:${t.id}`)},{signal:n}),(a||r)&&s.addEventListener("focus",()=>{r?.(s),a&&(s.value=l()?.text??"",s.select())},{signal:n}),s}function rl(i,e,t){let n=e?.runs;i.dataset.runs=Ke(n),n&&n.length>0?Je(i,n,t):i.textContent=e?.text??""}function jo(i,e,t,n,o){let r=o==="detail",s=t.type==="text",a=y("div",r?"nb-db-detail-input nb-db-detail-text":"nb-db-text");a.contentEditable=String(!i.readonly),a.spellcheck=!1,a.setAttribute("role","textbox"),a.setAttribute("aria-label",t.name),r?a.setAttribute("aria-multiline","false"):a.dataset.placeholder=s?i.t("Empty"):"https://…",a.dataset.richText=String(s);let l=e.cells[t.id];if(s?(a.classList.add("nb-db-rich-text"),rl(a,l,i.host.resolvePage)):a.textContent=l?.text??"",i.readonly)return a;let{richText:c}=i,d=()=>{let p=`db:${e.id}:${t.id}`;if(s){let u=Or(a);a.dataset.runs=Ke(u.some(h=>h.marks)?u:void 0),i.commitTextRuns(e.id,t.id,u,p)}else{let u=a.textContent.replace(/\r?\n/gu," ");i.commitCell(e.id,t.id,et(i.currentCell(e.id,t.id),u),p)}};return c.attachCompositionHandlers(a,d,n,s),a.addEventListener("input",p=>{!c.isComposing(a)&&!p.isComposing&&d()},{signal:n}),s&&c.attachRichTextHandlers(a,n),a.addEventListener("paste",p=>{p.preventDefault(),r&&p.stopPropagation();let u=p.clipboardData?.getData("text/plain").replace(/\r?\n/gu," ");u&&(s?c.pasteIntoRichText(a,u):c.pastePlainText(a,u))},{signal:n}),a}function _o(i,e,t,n){if(i.richText.isComposing(e))return;let o=t?.text??"",r=e.dataset.richText==="true",s=r&&(e.dataset.runs!==Ke(t?.runs)||n==="detail"&&e.textContent!==o);if(!s&&(r&&t?.runs||e.textContent===o))return;let a=e.matches(":focus")?ye(e):null;if(s?rl(e,t,i.host.resolvePage):e.textContent=o,a){let l=s&&t?.runs?S(t.runs):o.length;De(e,Math.min(a.start,l),Math.min(a.end,l))}}J();var Go=class{constructor(e,t,n,o,r){this.data=e;this.searchQuery=t;this.readonlyActiveViewId=n;this.overrides=o;this.t=r;let s=ki(e).map((a,l)=>({...a,id:a.id??(l===0?"view-default":`view-${l}`),name:a.name??(a.type==="board"?"Board":"Table"),filters:a.filters??[]}));this.views=s,this.activeView=(n!==null?s.find(a=>a.id===n):void 0)??s.find(a=>a.id===e.activeViewId)??s[0]}data;searchQuery;readonlyActiveViewId;overrides;t;views;activeView;#e=new Map;#n=new Map;#o=new Map;viewColumns(e=this.activeView){return this.columnStates(e).map(t=>{let n={id:t.column.id,width:t.width};return t.hide&&(n.hide=!0),t.stat&&(n.stat=t.stat),n})}viewsWithColumn(e,t,n,o=180,r){return this.views.map(s=>{let a=this.viewColumns(s);if(a.some(d=>d.id===e))return s;let l=t?a.findIndex(d=>d.id===t):a.length;l<0?l=a.length:n&&(l+=1);let c=r?a.find(d=>d.id===r):void 0;return a.splice(l,0,{...c??{id:e,width:o},id:e}),{...s,columns:a}})}columnStates(e=this.activeView){let t=e.id??"",n=this.#o.get(t);if(n)return n;let o=Ci(this.data,e);return this.#o.set(t,o),o}visibleColumns(e=this.activeView){return Ti(this.data,e)}titleColumn(e=this.activeView){return rn(this.data,e)}#i(e){let t=e.id??"",n=this.#e.get(t);if(n)return n;let o=Di(this.data,e),r=this.searchQuery.trim().length>0?Ms(this.data,o,this.searchQuery):o,s={filtered:o,matched:r};return this.#e.set(t,s),s}rowsFor(e=this.activeView){return this.#i(e).matched}groupsFor(e=this.activeView){let t=e.id??"",n=this.#n.get(t);if(n)return n;let{filtered:o,matched:r}=this.#i(e),s=r!==o?new Set(r.map(u=>u.id)):null,a=this.overrides?.size,l=Ei(this.data,e,o),c=this.data.columns.find(u=>u.id===e.groupBy);for(let u of l)(!c||c.type==="checkbox"||!u.key)&&(u.label=this.t(u.label));let d=s||a?l.map(u=>{let h=a?this.overrides.get(u.key):void 0;return{...u,...h?.hide!==void 0?{hidden:h.hide}:{},...h?.collapsed!==void 0?{collapsed:h.collapsed}:{},...s?{rows:u.rows.filter(f=>s.has(f.id))}:{}}}):l,p=e.hideEmptyGroups?d.filter(u=>u.rows.length>0):d;return this.#n.set(t,p),p}visibleKeyFor(e=this.activeView){return e.type==="board"||e.groupBy?this.groupsFor(e).map(t=>`${t.key}:${t.rows.map(n=>n.id).join(",")}`).join(""):this.rowsFor(e).map(t=>t.id).join("")}};function Kr(i,e){let t=i.views??(i.view?[i.view]:[]);return JSON.stringify({readonly:e,variant:i.variant,columns:i.columns.map(n=>[n.id,n.name,n.type,n.options?.join("")??"",n.data??null]),rows:i.rows.map(n=>n.id),activeViewId:i.activeViewId??null,titleColumnId:i.titleColumnId??null,views:t.map(n=>({id:n.id??null,name:n.name??null,type:n.type,filter:n.filter??null,filters:n.filters,filterMode:n.filterMode??"and",groupBy:n.groupBy??null,groupProperties:n.groupProperties??[],hideEmptyGroups:n.hideEmptyGroups===!0,sorts:n.sorts??(n.sort?[n.sort]:[]),columns:n.columns??[],hiddenColumns:n.hiddenColumns??[],stats:n.stats??{},header:n.header??null,coverColumnId:n.coverColumnId??null})),sort:i.sort??null})}J();ee();J();function Wo(i){let e=i.replace(/\r\n?/gu,`
`),t=[],n=[],o="",r=!1,s=!1;for(let a=0;a<e.length;a+=1){let l=e[a];if(r){l==='"'&&e[a+1]==='"'?(o+='"',s=!0,a+=1):l==='"'?r=!1:(o+=l,s=!0);continue}l==='"'&&o===""?(r=!0,s=!0):l==="	"?(n.push(o),o="",s=!1):l===`
`?(n.push(o),t.push(n),n=[],o="",s=!1):(o+=l,s=!0)}return(s||n.length>0)&&(n.push(o),t.push(n)),t}J();ee();var Yo=class{#e;#n=null;#o=null;constructor(e){this.#e=e}isEditingGroupTitle(e){return!!(this.#n&&e.type==="board"&&e.groupBy===this.#n.columnId)}destroy(){this.#o!==null&&(window.clearTimeout(this.#o),this.#o=null),this.#n=null}render(e){let t=this.#e.readonly,n=this.#e.data,o=this.#e.getContentSignal(),r=y("div","nb-db-board"),s=this.#e.query.groupsFor(e).filter(c=>!c.hidden),a=this.#e.query.visibleColumns(e),l=this.#e.query.titleColumn(e)??a[0];for(let c of s){let d=y("section","nb-db-board-column");d.dataset.group=c.key,!t&&e.groupBy&&(d.addEventListener("dragover",x=>{x.preventDefault(),d.classList.add("is-drop-target")},{signal:o}),d.addEventListener("dragleave",x=>{d.contains(x.relatedTarget)||d.classList.remove("is-drop-target")},{signal:o}),d.addEventListener("drop",x=>{if(x.preventDefault(),this.clearDropIndicators(),x.dataTransfer?.getData("text/nobita-db")!==this.#e.instanceId)return;let w=x.dataTransfer?.getData("text/nobita-row");w&&this.moveCard(w,c.key,void 0,!1,x.dataTransfer?.getData("text/nobita-group"))},{signal:o}));let p=y("div","nb-db-board-heading"),u=y("div","nb-db-board-group-title"),h=e.groupBy?n.columns.find(x=>x.id===e.groupBy):void 0,f=me(h?Jt[h.type]??"text":"database","nb-db-board-group-icon"),b=y("span","nb-db-board-group-label",c.label),m=y("span","nb-db-board-count",String(c.rows.length));if(u.append(f,b,m),p.append(u),!t){let x=y("div","nb-db-board-group-ops"),w=K("nb-db-board-group-op","plus",this.#e.t("Add card"));w.addEventListener("click",C=>{C.stopPropagation(),this.addCard(e,e.groupBy?c.key:void 0,"start")},{signal:o});let v=K("nb-db-board-group-op","more",this.#e.t("Group actions"));v.addEventListener("click",C=>{C.stopPropagation(),this.openGroupMenu(v,e,c.key,c.rows)},{signal:o}),x.append(w,v),p.append(x)}d.append(p);let g=y("div","nb-db-board-cards");for(let x of c.rows)g.append(this.#r(x,l,e,a));if(c.rows.length===0&&g.append(y("div","nb-db-board-empty",this.#e.t("No cards"))),!t){let x=R("nb-db-board-add",{icon:"plus",label:this.#e.t("Add")});x.addEventListener("click",()=>{this.addCard(e,e.groupBy?c.key:void 0,"end")},{signal:o}),g.append(x)}d.append(g),r.append(d)}return r}clearDropIndicators(){let e=this.#e.getScrollElement()??this.#e.element;for(let t of e.querySelectorAll(".is-drop-target, .is-drop-before, .is-drop-after"))t.classList.remove("is-drop-target","is-drop-before","is-drop-after")}#i(e,t){let n=t.coverColumnId;return!n||!this.#e.data.columns.some(o=>o.id===n&&o.type==="image")?null:this.#e.host.mediaUrl(e.cells[n]?.text,"image")}#t(e){let t=y("div","nb-db-card-cover"),n=document.createElement("img");return n.src=e,n.alt="",n.loading="lazy",n.draggable=!1,t.append(n),t}#r(e,t,n,o){let r=this.#e.readonly,s=this.#e.getContentSignal(),a=y("article","nb-db-card");a.dataset.rowId=e.id,!r&&n.groupBy&&(a.draggable=!0,a.addEventListener("dragstart",f=>{f.dataTransfer?.setData("text/nobita-db",this.#e.instanceId),f.dataTransfer?.setData("text/nobita-row",e.id),f.dataTransfer?.setData("text/nobita-group",a.closest(".nb-db-board-column")?.dataset.group??""),f.dataTransfer?.setData("text/plain",e.id),a.classList.add("is-dragging")},{signal:s}),a.addEventListener("dragend",()=>{a.classList.remove("is-dragging"),this.clearDropIndicators()},{signal:s}),a.addEventListener("dragover",f=>{f.preventDefault(),f.stopPropagation();let b=a.getBoundingClientRect(),m=f.clientY<b.top+b.height/2;a.classList.toggle("is-drop-before",m),a.classList.toggle("is-drop-after",!m)},{signal:s}),a.addEventListener("dragleave",f=>{a.contains(f.relatedTarget)||a.classList.remove("is-drop-before","is-drop-after")},{signal:s}),a.addEventListener("drop",f=>{if(f.preventDefault(),f.stopPropagation(),this.clearDropIndicators(),f.dataTransfer?.getData("text/nobita-db")!==this.#e.instanceId)return;let b=f.dataTransfer?.getData("text/nobita-row");if(!b||b===e.id)return;let m=a.getBoundingClientRect(),g=f.clientY<m.top+m.height/2,x=a.closest(".nb-db-board-column")?.dataset.group;x!==void 0&&this.moveCard(b,x,e.id,g,f.dataTransfer?.getData("text/nobita-group"))},{signal:s})),a.addEventListener("click",f=>{f.target.closest(".nb-db-card-title, .nb-db-card-ops")||this.#e.openDetailPanel(e.id)},{signal:s}),a.addEventListener("contextmenu",f=>{r||f.shiftKey||(f.preventDefault(),f.stopPropagation(),this.#e.popovers.openRowPopover(e.id,yt(f.clientX,f.clientY)))},{signal:s});let l=this.#i(e,n);l&&(a.classList.add("has-cover"),a.append(this.#t(l)));let c=y("div","nb-db-card-title"),d=t?e.cells[t.id]:void 0,p=t?t.type==="number"?Re(d?.text??"",t):Se(d,t.type):"",u=t!==void 0&&!r&&(t.type==="text"||t.type==="number"||t.type==="date"||t.type==="url");if(c.dataset.placeholder=this.#e.t("Untitled"),c.textContent=p||(u?"":this.#e.t("Untitled")),t&&u){c.contentEditable="true",c.spellcheck=!1,c.setAttribute("role","textbox"),c.setAttribute("aria-label",t.name),c.addEventListener("focus",()=>{this.#o!==null&&(window.clearTimeout(this.#o),this.#o=null),t.type==="number"&&(c.textContent=this.#e.currentCell(e.id,t.id)?.text??"",Ee(c,"end")),n.groupBy===t.id&&(this.#n={rowId:e.id,columnId:t.id})},{signal:s}),c.addEventListener("blur",()=>{let m=this.#n;m?.rowId===e.id&&m.columnId===t.id?(this.#n=null,this.#o!==null&&window.clearTimeout(this.#o),this.#o=window.setTimeout(()=>{this.#o=null,this.#e.render()},0)):t.type==="number"&&(c.textContent=Re(this.#e.currentCell(e.id,t.id)?.text??"",t))},{signal:s});let f=m=>{let g=m.replace(/\r?\n/gu," ");return t.type==="number"?g.replace(/[^0-9eE+.-]/gu,""):g},b=()=>{let m=f(c.textContent??""),g=this.#e.currentCell(e.id,t.id);(g?.text??"")!==m&&this.#e.commitCell(e.id,t.id,et(g,m),`db:${e.id}:${t.id}`)};this.#e.richText.attachCompositionHandlers(c,b,s),c.addEventListener("input",m=>{this.#e.richText.isComposing(c)||m.isComposing||b()},{signal:s}),c.addEventListener("keydown",m=>{this.#e.richText.isComposingKey(m,c)||Ae(m,g=>this.#e.history(g))||m.key==="Enter"&&(m.preventDefault(),c.blur())},{signal:s}),c.addEventListener("paste",m=>{m.preventDefault();let g=f(m.clipboardData?.getData("text/plain")??"");g&&this.#e.richText.pastePlainText(c,g)},{signal:s})}a.append(c);let h=this.#h(e,t,n,o);if(h&&a.append(h),!r){let f=y("div","nb-db-card-ops"),b=K("nb-db-card-op","expand",this.#e.t("Open record"));b.addEventListener("click",g=>{g.stopPropagation(),this.#e.openDetailPanel(e.id)},{signal:s});let m=K("nb-db-card-op","more",this.#e.t("Card actions"));m.addEventListener("click",g=>{g.stopPropagation(),this.#e.popovers.openRowPopover(e.id,m)},{signal:s}),f.append(b,m),a.append(f)}return a}#h(e,t,n,o){let r=y("div","nb-db-card-fields");for(let s of o){if(s.id===t?.id||s.id===n.groupBy||s.id===n.coverColumnId&&s.type==="image")continue;if(s.type==="progress"){let d=tt(e.cells[s.id]?.text);if(d===null)continue;let p=y("span","nb-db-card-field nb-db-card-progress");p.title=`${s.name}: ${d}%`;let u=y("span","nb-db-mini-bar"),h=document.createElement("span");h.style.width=`${d}%`,u.append(h),p.append(u,y("span",void 0,`${d}%`)),r.append(p);continue}if(s.type==="image"){let d=this.#e.host.mediaUrl(e.cells[s.id]?.text,"image");if(!d)continue;let p=y("span","nb-db-card-field nb-db-card-image");p.title=s.name;let u=y("img","nb-db-card-thumb");u.src=d,u.alt="",u.loading="lazy",u.draggable=!1,p.append(u,y("span",void 0,s.name)),r.append(p);continue}let a=s.type==="number"?Re(e.cells[s.id]?.text??"",s):Se(e.cells[s.id],s.type);if(!a)continue;let l=y("span","nb-db-card-field");l.title=`${s.name}: ${a}`;let c=me(Jt[s.type]??"text","nb-db-card-field-icon");l.append(c,y("span",void 0,a)),r.append(l)}return r.childElementCount>0?r:null}syncValues(e=!1){let t=this.#e.query.activeView;if(t.type!=="board")return;let n=this.#e.data,r=this.#e.element.getRootNode().activeElement,s=this.#e.query.visibleColumns(t),a=this.#e.query.titleColumn(t)??s[0],l=new Map(n.rows.map(u=>[u.id,u])),c=this.#e.getSyncedData(),d=c!==null&&c.columns===n.columns,p=!e&&c?new Map(c.rows.map(u=>[u.id,u])):null;for(let u of this.#e.element.querySelectorAll(".nb-db-card[data-row-id]")){let h=u.dataset.rowId;if(!h)continue;let f=l.get(h);if(!f||!e&&d&&p?.get(h)===f)continue;let b=this.#i(f,t),m=u.querySelector(".nb-db-card-cover");if(b)if(m){let v=m.querySelector("img");v&&v.getAttribute("src")!==b&&(v.src=b)}else u.prepend(this.#t(b)),u.classList.add("has-cover");else m&&(m.remove(),u.classList.remove("has-cover"));let g=u.querySelector(".nb-db-card-title");if(g&&!this.#e.richText.isComposing(g)&&(e||r!==g)){let v=a?f.cells[a.id]?.text??"":"",C=r===g,k=(a?a.type==="number"?C?v:Re(v,a):Se(f.cells[a.id],a.type):"")||(g.contentEditable==="true"?"":this.#e.t("Untitled"));g.textContent!==k&&(g.textContent=k)}let x=u.querySelector(".nb-db-card-fields"),w=this.#h(f,a,t,s);x&&w?x.replaceWith(w):x?x.remove():w&&u.append(w)}}addCard(e,t,n){if(this.#e.readonly)return;let o=this.#e.data,r=this.#e.query.activeView.id,s=Me(),a=e.groupBy?o.columns.find(d=>d.id===e.groupBy):void 0;a&&t!==void 0&&(s.cells[a.id]=kn(a,void 0,t));let l=[...o.rows,s],c=this.#e.query.views;if(a&&t!==void 0&&ze(e).length===0){let d=this.#e.query.groupsFor(e),u=d.find(m=>m.key===t)?.rows.map(m=>m.id)??[],h=n==="start"?[s.id,...u]:[...u,s.id],b=vn(e.groupProperties??[],d.map(m=>m.key)).map(m=>m.key===t?{...m,manuallyCardSort:Qt(m.manuallyCardSort??[],h)}:m);c=c.map(m=>m.id===r?{...m,groupProperties:b}:m)}this.#e.setPendingBoardFocus(s.id),this.#e.host.commit({...o,rows:l,views:c,activeViewId:r})}openGroupMenu(e,t,n,o){let r=y("div","nb-db-pop-actions nb-db-board-group-menu"),s=R(void 0,{text:this.#e.t("Add card")});s.addEventListener("click",()=>{this.#e.popovers.closePopover(),this.addCard(t,t.groupBy?n:void 0,"end")});let a=R("danger",{text:this.#e.t("Delete cards")});a.addEventListener("click",()=>{this.#e.popovers.closePopover();let l=new Set(o.map(c=>c.id));for(let c of l)this.#e.clearSelectedRow(c);this.#e.commitDeletedRows(l)}),r.append(s,a),this.#e.popovers.showPopover(e,r)}moveCard(e,t,n,o=!1,r){let s=this.#e.query.activeView,a=this.#e.data;if(s.type!=="board"||!s.groupBy)return;let l=a.columns.find(C=>C.id===s.groupBy),c=a.rows.find(C=>C.id===e);if(!l||!c)return;let d=this.#e.query.groupsFor(s),p=(r!==void 0?d.find(C=>C.key===r):void 0)??d.find(C=>C.rows.some(D=>D.id===e));if(!p)return;let u=ze(s).length>0,h=p.key===t;if(h&&u||h&&n===e)return;let f=(d.find(C=>C.key===t)?.rows??[]).map(C=>C.id);if(f=f.filter(C=>C!==e),n){let C=f.indexOf(n);C>=0?f.splice(o?C:C+1,0,e):f.push(e)}else f.push(e);let b=p.rows.map(C=>C.id).filter(C=>C!==e),m=a.rows;if(!h){if(Nt(l))return;let C=Ht(c),D;if(l.type==="multi-select"){let k=c.cells[l.id]??{};if(D={...k},!t)delete D.values;else{let E=k.values??[],T=p.key?E.filter(M=>M!==p.key):[...E];T.includes(t)||T.push(t),D.values=T}}else D=kn(l,c.cells[l.id],t);Object.keys(D).length>0?C[l.id]=D:delete C[l.id],m=m.map(k=>k.id===e?{...k,cells:C}:k)}let g=this.#e.query.views;if(!u){let D=vn(s.groupProperties??[],d.map(k=>k.key)).map(k=>k.key===t?{...k,manuallyCardSort:Qt((k.manuallyCardSort??[]).filter(E=>E!==e),f)}:!h&&k.key===p.key?{...k,manuallyCardSort:Qt((k.manuallyCardSort??[]).filter(E=>E!==e),b)}:k);g=g.map(k=>k.id===s.id?{...k,groupProperties:D}:k)}let{view:x,sort:w,...v}=a;this.#e.host.commit({...v,rows:m,views:g,activeViewId:s.id})}};J();ee();var Xo=class{#e;#n=null;#o=null;#i=null;#t=new AbortController;constructor(e){this.#e=e}get element(){return this.#n}get rowId(){return this.#o}destroy(){this.close({restoreFocus:!1})}close(e={}){let{restoreFocus:t=!0,keepTrigger:n=!1}=e;if(this.#e.richText.hideToolbar(),this.#e.richText.clearPendingMarks(),this.#n?.remove(),this.#n=null,this.#o=null,this.#t.abort(),this.#t=new AbortController,n)return;let o=this.#i;this.#i=null,t&&o?.isConnected&&o.focus()}#r(e){let t=e.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [contenteditable="true"], [tabindex]:not([tabindex="-1"])'),n=[];for(let o of t){if(o.hasAttribute("hidden")||o.getAttribute("aria-hidden")==="true")continue;let r=getComputedStyle(o);r.display==="none"||r.visibility==="hidden"||o.getClientRects().length!==0&&n.push(o)}return n}open(e){let t=this.#e.data,n=this.#e.readonly,o=t.rows.find(v=>v.id===e);if(!o)return;let r=this.#e.element.getRootNode();if(!(this.#n!==null)){let v=r.activeElement??this.#e.element.ownerDocument.activeElement;this.#i=v instanceof HTMLElement?v:null}this.close({restoreFocus:!1,keepTrigger:!0}),this.#o=e;let a=this.#e.query.activeView,l=this.#e.query.titleColumn(a),c=y("div","nb-db-detail-backdrop");c.dataset.recordOwner=this.#e.host.databaseId,c.dataset.rowId=o.id;let d=y("section","nb-db-detail");d.setAttribute("role","dialog"),d.setAttribute("aria-modal","true"),d.setAttribute("aria-label",this.#e.t("Record page"));let p=y("div","nb-db-detail-bar"),u=y("div","nb-db-detail-nav"),h=v=>{let C=this.#e.navigationRows(this.#e.query.activeView),D=C.findIndex(E=>E.id===this.#o),k=C[D+v];k&&this.open(k.id)},f=K("nb-db-detail-navbtn","arrowUp",this.#e.t("Previous record"),{dataset:{nav:"prev"}});f.addEventListener("click",()=>h(-1));let b=K("nb-db-detail-navbtn","arrowDown",this.#e.t("Next record"),{dataset:{nav:"next"}});b.addEventListener("click",()=>h(1)),this.#u(f,b,e),u.append(f,b);let m=K("nb-db-detail-close","x",this.#e.t("Close record page"));m.addEventListener("click",()=>this.close()),p.append(u,m),d.append(p);let g=this.#h(o,l);d.append(g);let x=y("div","nb-db-detail-fields");for(let v of this.#e.query.visibleColumns(a))v.id===l?.id&&zo(l)||x.append(this.#s(o,v));d.append(x);let w=R("nb-db-detail-add",{icon:"plus",label:this.#e.t("Add Property"),disabled:n});w.addEventListener("click",()=>this.#e.popovers.openAddPropertyMenu(w)),d.append(w),d.append(this.#l(o)),d.addEventListener("keydown",v=>{if(v.key!=="Tab")return;let C=this.#r(d);if(C.length===0){v.preventDefault();return}let D=r.activeElement,k=D?C.indexOf(D):-1;if(v.preventDefault(),v.shiftKey){let E=k<=0?C.length-1:k-1;C[E]?.focus()}else{let E=k<0||k>=C.length-1?0:k+1;C[E]?.focus()}},{signal:this.#t.signal}),d.addEventListener("click",v=>{let D=v.target?.closest("[data-link]");if(D&&(v.metaKey||v.ctrlKey)){let k=ae(D.dataset.link);k&&!k.startsWith("#page-")&&!k.startsWith("#block-")&&(v.preventDefault(),window.open(k,"_blank","noopener,noreferrer"))}},{signal:this.#t.signal}),c.append(d),c.addEventListener("pointerdown",v=>{v.target===c&&this.close()}),c.addEventListener("keydown",v=>{se(v)||Ae(v,C=>this.#e.history(C),!0)||v.key==="Escape"&&(v.preventDefault(),v.stopPropagation(),this.close())}),(r.querySelector(".nb-overlay")??r).append(c),this.#n=c,n?m.focus():(g.focus(),g.select())}#h(e,t){let n=this.#e.readonly,o=y("input","nb-db-detail-title");return o.value=t?t.type==="number"?Re(e.cells[t.id]?.text??"",t):be(e.cells[t.id],t.type):"",o.placeholder=this.#e.t("Untitled"),o.setAttribute("aria-label",this.#e.t("Record title")),o.disabled=n,t&&(o.dataset.columnId=t.id),zo(t)?(o.addEventListener("input",()=>{if(!t)return;let r=t.type==="number"?o.value.replace(/[^0-9eE+.-]/gu,""):o.value,s=this.#e.currentCell(e.id,t.id);(s?.text??"")!==r&&this.#e.commitCell(e.id,t.id,et(s,r),`db:${e.id}:${t.id}`)},{signal:this.#t.signal}),t?.type==="number"&&(o.addEventListener("focus",()=>{o.value=this.#e.currentCell(e.id,t.id)?.text??"",o.select()},{signal:this.#t.signal}),o.addEventListener("blur",()=>{o.value=Re(this.#e.currentCell(e.id,t.id)?.text??"",t)},{signal:this.#t.signal}))):(o.readOnly=!0,o.dataset.readonly="true"),o}#l(e){let t=this.#e.readonly,n=y("section","nb-db-detail-page"),o=y("div","nb-db-detail-page-head"),r=me("page");o.append(r,y("span",void 0,this.#e.t("Page")));let s=y("div","nb-db-page-text nb-db-rich-text");if(s.contentEditable=t?"false":"true",s.spellcheck=!1,s.dataset.placeholder=this.#e.t("Write about this record…"),s.setAttribute("role","textbox"),s.setAttribute("aria-label",this.#e.t("Record page body")),this.#d(s,e),!t){let a=()=>{let l=z(Wt(s));s.dataset.runs=Ke(l),this.#e.commitRowPage(e.id,l,`db:${e.id}:page`)};this.#e.richText.attachCompositionHandlers(s,a,this.#t.signal,!0),s.addEventListener("input",l=>{this.#e.richText.isComposing(s)||l.isComposing||a()},{signal:this.#t.signal}),this.#e.richText.attachRichTextHandlers(s,this.#t.signal),s.addEventListener("paste",l=>{l.preventDefault(),l.stopPropagation();let c=(l.clipboardData?.getData("text/plain")??"").replace(/\r\n?/gu,`
`);c&&this.#e.richText.pasteIntoRichText(s,c)},{signal:this.#t.signal}),s.addEventListener("keydown",l=>{if(this.#e.richText.isComposingKey(l,s))return;let c=Xt(l);c&&(l.preventDefault(),this.#e.richText.toggleInlineTag(c))},{signal:this.#t.signal})}return n.append(o,s),n}#d(e,t){let n=t.page?.content??[];e.dataset.runs=Ke(n),n.length>0?Je(e,n,this.#e.host.resolvePage):e.replaceChildren()}#c(e,t,n){let o=t.type==="multi-select"?new Set(n?.values??[]):new Set(n?.text?[n.text]:[]),r=new Set(Array.from(e.options).map(a=>a.value)),s=(a,l)=>{if(r.has(a))return;let c=document.createElement("option");c.value=a,c.textContent=l,e.append(c),r.add(a)};e.options.length===0&&s("",this.#e.t("Empty"));for(let a of t.options??[])s(a,a);for(let a of o)a&&s(a,a);for(let a of e.options)a.value&&(a.selected=o.has(a.value))}#s(e,t){let n=this.#e.readonly,o=y(t.type==="text"?"div":"label","nb-db-detail-field");o.dataset.columnId=t.id,o.dataset.schema=$o(t);let r=y("span","nb-db-detail-field-name"),s=me(Jt[t.type]??"text","nb-db-detail-field-icon");r.append(s,y("span",void 0,t.name)),o.append(r);let a=e.cells[t.id],{signal:l}=this.#t;if(t.type==="checkbox")return o.append(Uo(this.#e,e,t,l,"detail")),o;if(t.type==="select"||t.type==="multi-select"){let d=y("select","nb-db-detail-input");return d.disabled=n,d.multiple=t.type==="multi-select",this.#c(d,t,a),d.addEventListener("change",()=>{let p=Array.from(d.selectedOptions).map(h=>h.value).filter(Boolean),u=t.type==="multi-select"?{...p.length>0?{values:p}:{}}:{...p[0]?{text:p[0]}:{}};this.#e.commitCell(e.id,t.id,u,`db:${e.id}:${t.id}`)},{signal:this.#t.signal}),o.append(d),o}if(t.type==="number"||t.type==="date"||t.type==="url")return o.append(Ko(this.#e,e,t,l,"detail")),o;if(t.type==="progress"){let d=tt(a?.text),p=y("div","nb-db-detail-progress"),u=y("input","nb-db-detail-range");u.type="range",u.min="0",u.max="100",u.step="1",u.disabled=n,u.setAttribute("aria-label",t.name),u.value=String(d??0);let h=y("span","nb-db-detail-progress-val",d===null?"—":`${d}%`);return u.addEventListener("input",()=>{h.textContent=`${u.value}%`,this.#e.commitCell(e.id,t.id,{text:u.value},`db:${e.id}:${t.id}`)},{signal:this.#t.signal}),p.append(u,h),o.append(p),o}if(t.type!=="text")return o.append(qo(this.#e,e,t,l,"detail").button),o;let c=jo(this.#e,e,t,l,"detail");return n||c.addEventListener("keydown",d=>{if(se(d)||this.#e.richText.isComposingKey(d,c))return;if(d.key==="Enter"){d.preventDefault(),c.blur();return}let p=Xt(d);p&&(d.preventDefault(),this.#e.richText.toggleInlineTag(p))},{signal:this.#t.signal}),o.append(c),o}sync(){let e=this.#n,t=this.#o;if(!e||!t)return;let n=this.#e.data,o=n.rows.find(u=>u.id===t);if(!o)return;let r=e.querySelector('.nb-db-detail-navbtn[data-nav="prev"]'),s=e.querySelector('.nb-db-detail-navbtn[data-nav="next"]');r&&s&&this.#u(r,s,t);let a=e.querySelector(".nb-db-page-text");if(a&&!this.#e.richText.isComposing(a)){let u=this.#e.element.getRootNode(),h=Ke(o.page?.content??[]);if(a.dataset.runs!==h){let f=u.activeElement===a;this.#d(a,o),f&&Ee(a,"end")}}let l=this.#e.query.activeView,c=this.#e.query.titleColumn(l),d=e.querySelector(".nb-db-detail-fields");if(d){let u=this.#e.query.visibleColumns(l).filter(m=>!(m.id===c?.id&&zo(c))),h=[...d.querySelectorAll(".nb-db-detail-field")],f=h.map(m=>`${m.dataset.columnId??""}\0${m.dataset.schema??""}`),b=u.map(m=>`${m.id}\0${$o(m)}`);if(f.length!==b.length||f.some((m,g)=>m!==b[g])){let m=new Map(h.map(x=>[x.dataset.columnId??"",x])),g=new Set(u.map(x=>x.id));for(let x of h)g.has(x.dataset.columnId??"")||x.remove();for(let x of u){let w=$o(x),v=m.get(x.id);v?.dataset.schema!==w&&(v?.remove(),v=this.#s(o,x)),d.append(v)}}}let p=e.querySelector(".nb-db-detail-title");if(p){if(p.dataset.columnId!==(c?.id??"")){let f=p.matches(":focus"),b=this.#h(o,c);if(p.replaceWith(b),f){b.focus();let m=b.value.length;b.setSelectionRange(m,m)}p=b}let u=p,h=u.dataset.columnId?n.columns.find(f=>f.id===u.dataset.columnId):void 0;if(h){let f=o.cells[h.id],b=h.type==="number"?f?.text??"":be(f,h.type),m=h.type==="number"?Re(b,h):b;this.#p(u,b,m)}}for(let u of e.querySelectorAll(".nb-db-detail-field[data-column-id]")){let h=n.columns.find(v=>v.id===u.dataset.columnId);if(!h)continue;let f=o.cells[h.id],b=u.querySelector('button[role="checkbox"]');if(b){b.setAttribute("aria-checked",String(!!f?.checked));continue}if(h.type==="progress"){let v=u.querySelector(".nb-db-detail-range"),C=u.querySelector(".nb-db-detail-progress-val"),D=tt(f?.text);if(v){let k=String(D??0);v.value!==k&&(v.value=k)}C&&(C.textContent=D===null?"—":`${D}%`);continue}let m=u.querySelector("button.nb-db-detail-picker");if(m){no(this.#e,m,h,f,"detail");continue}let g=u.querySelector("select");if(g){this.#c(g,h,f);continue}let x=u.querySelector("input");if(x){let v=f?.text??"",C=h.type==="number"?Re(v,h):v;this.#p(x,v,C);continue}let w=u.querySelector(".nb-db-detail-text");w&&_o(this.#e,w,f,"detail")}}#u(e,t,n){let o=this.#e.navigationRows(this.#e.query.activeView),r=o.findIndex(s=>s.id===n);e.disabled=r<=0,t.disabled=r<0||r>=o.length-1}#p(e,t,n){let o=e.matches(":focus"),r=o?t:n;if(e.value===r)return;let s=e.selectionStart,a=e.selectionEnd;if(e.value=r,o&&s!==null&&a!==null)try{e.setSelectionRange(s,a)}catch{}}};ee();J();var Jo=class{#e;#n=null;constructor(e){this.#e=e}showPopover(e,t){this.closePopover();let{element:n,cleanup:o}=So({host:this.#e.element,anchor:e,content:t,className:"nb-db-popover",onDismiss:r=>{this.closePopover(),r&&e instanceof HTMLElement&&e.focus({preventScroll:!0})},place:{align:"start",side:"below",gap:6,margin:10},dismiss:{pointerTarget:document,scroll:!0,dismissOnInsideScroll:!1}});this.#n=()=>{o(),n.remove()}}closePopover(){let e=this.#n;this.#n=null,e?.()}destroy(){this.closePopover()}#o(e,t,n,o=!1){let r=R(o?"danger":void 0,{text:t});r.addEventListener("click",()=>{this.closePopover(),n()}),e.append(r)}#i(e,t,n){let o=y("div");o.append(Fe(this.#e.t(t)));let r=y("div","nb-db-pop-actions");for(let s of n)this.#o(r,this.#e.t(s.label),s.action,s.danger);return o.append(r),this.showPopover(e,o),r}#t(e,t,n){let o=R(void 0,{text:this.#e.t(e)});return o.addEventListener("click",t,n),o}#r(e,t){if(this.#e.readonly)return null;let n=this.#e.data,o=n.columns.find(l=>l.id===e),r=n.rows.find(l=>l.id===t);if(!o||!r)return null;let s=y("div");s.append(Fe(o.name));let a=l=>{this.#e.commitCell(t,e,l,`db:${t}:${e}`),this.closePopover()};return{column:o,cell:r.cells[e],content:s,save:a}}openAddViewMenu(e){this.#i(e,"Add view",["table","board"].map(t=>({label:t==="board"?"Board view":"Table view",action:()=>this.#e.addView(t)})))}openViewMenu(e){if(this.#e.readonly)return;let t=this.#e.data,n=this.#e.getEventsSignal(),o=this.#e.query.activeView,r=y("div","nb-db-view-menu");r.append(Fe(this.#e.t("View settings")));let s=y("input","nb-db-view-name");s.value=o.name,s.placeholder=this.#e.t("View name"),s.setAttribute("aria-label",this.#e.t("View name")),s.addEventListener("change",()=>{let m=s.value.trim();m&&m!==o.name&&this.#e.updateActiveView({name:m})},{signal:n}),r.append(s);let a=y("div","nb-db-view-layout"),l=y("span",void 0,this.#e.t("Layout")),c=y("div");for(let m of["table","board"]){let g=R("nb-db-view-layout-btn",{icon:m==="table"?"table":"database",label:m==="table"?this.#e.t("Table"):this.#e.t("Board"),dataset:{active:String(o.type===m)}});g.addEventListener("click",()=>{if(o.type===m)return;this.closePopover();let x=m==="board"&&!o.groupBy?this.#e.defaultGroupColumn():void 0;this.#e.updateActiveView({type:m,...x?{groupBy:x}:{}})},{signal:n}),c.append(g)}if(a.append(l,c),r.append(a),o.type==="board"){let m=t.columns.filter(w=>w.type==="image"),g=y("label","nb-db-field nb-db-cover-setting");g.append(y("span",void 0,this.#e.t("Card cover")));let x=je(this.#e.t("Card cover"),[{value:"",label:this.#e.t("None"),selected:!o.coverColumnId},...m.map(w=>({value:w.id,label:w.name,selected:o.coverColumnId===w.id}))]);x.disabled=m.length===0,x.addEventListener("change",()=>{this.#e.updateActiveView({coverColumnId:x.value||null}),this.closePopover()},{signal:n}),g.append(x),m.length===0&&g.append(y("span","nb-db-cover-hint",this.#e.t("Add an Image column to show covers"))),r.append(g)}let d=y("div","nb-db-pop-actions"),p=(m,g,x=!1)=>this.#o(d,m,g,x),u=ze(o).length,h=this.#e.query.columnStates(o).filter(m=>!m.hide).length;p(this.#e.t("Properties ({count} shown)",h),()=>this.openViewProperties(e)),p(this.#e.t("Filter"),()=>this.openFilterPopover(e)),p(`${this.#e.t("Sort")}${u>0?` (${u})`:""}`,()=>this.openSortPopover(e)),p(`${this.#e.t("Group")}${o.groupBy?`: ${t.columns.find(m=>m.id===o.groupBy)?.name??""}`:""}`,()=>this.openGroupPopover(e)),p(this.#e.t("Rename view"),()=>this.openRenameView(e)),p(this.#e.t("Duplicate view"),()=>{let m=this.#e.query.views;if(m.length>=100)return;let g=this.#e.query.activeView,x=m.findIndex(E=>E.id===g.id),w={...JSON.parse(JSON.stringify(g)),id:q("v"),name:`${g.name} copy`},v=[...m];v.splice(x+1,0,w);let{view:C,sort:D,...k}=t;this.#e.host.commit({...k,views:v,activeViewId:w.id})});let f=this.#e.query.views,b=f.findIndex(m=>m.id===o.id);b>0&&p(this.#e.t("Move view left"),()=>this.#e.moveView(-1)),b>=0&&b<f.length-1&&p(this.#e.t("Move view right"),()=>this.#e.moveView(1)),f.length>1&&p(this.#e.t("Delete view"),()=>{let m=this.#e.query.activeView,g=this.#e.query.views.filter(D=>D.id!==m.id),{view:x,sort:w,...v}=this.#e.data,C=g[0]?.id;this.#e.host.commit({...v,views:g,...C?{activeViewId:C}:{}})},!0),r.append(d),this.showPopover(e,r),s.focus(),s.select()}#h(e,t,n,o,r,s,a,l,c,d,p,u){let h=y("div",e);h.append(y("span",t,n)),o!==void 0&&h.append(y("span","nb-db-group-count",String(o)));let f=K("nb-db-property-move","arrowUp",this.#e.t("Move {name} up",r),{title:s?this.#e.t("Move {name} up",s):this.#e.t("Move up"),disabled:l});f.addEventListener("click",()=>d(-1),{signal:u});let b=K("nb-db-property-move","arrowDown",this.#e.t("Move {name} down",r),{title:s?this.#e.t("Move {name} down",s):this.#e.t("Move down"),disabled:c});b.addEventListener("click",()=>d(1),{signal:u});let m=this.#e.t(a?"Show {name}":"Hide {name}",s?r:this.#e.t("property")),g=K("nb-db-property-eye",a?"expand":"checkboxSquare",m,{...s?{title:this.#e.t(a?"Show {name}":"Hide {name}",s)}:{},dataset:{hidden:String(a)}});return g.addEventListener("click",p,{signal:u}),h.append(f,b,g),h}openViewProperties(e){let t=this.#e.getEventsSignal(),n=this.#e.query.activeView,o=y("div","nb-db-view-properties");o.append(Fe(this.#e.t("Properties")));let r=this.#e.query.columnStates(n),s=y("div","nb-db-properties-bulk"),a=this.#t("Show all",()=>{this.closePopover(),this.#e.updateActiveView({columns:this.#e.query.viewColumns(n).map(d=>({...d,hide:!1})),hiddenColumns:[]})},{signal:t}),l=this.#t("Hide all",()=>{this.closePopover();let d=this.#e.query.titleColumn(n)?.id,p=this.#e.query.viewColumns(n).map(u=>({...u,hide:u.id!==d}));this.#e.updateActiveView({columns:p,hiddenColumns:p.filter(u=>u.hide).map(u=>u.id)})},{signal:t});s.append(a,l),o.append(s);let c=y("div","nb-db-column-list");r.forEach((d,p)=>{c.append(this.#h("nb-db-property-row","nb-db-property-name",d.column.name,void 0,d.column.name,"",d.hide,p===0,p===r.length-1,u=>{this.closePopover(),this.#e.patchViewColumn(d.column.id,{},{move:u})},()=>{this.closePopover(),this.#e.patchViewColumn(d.column.id,{hide:!d.hide})},t))}),o.append(c),this.showPopover(e,o)}openRenameView(e){let t=this.#e.query.activeView,n=y("div"),o=y("label","nb-db-field"),r=y("input");r.value=t.name,o.append(y("span",void 0,this.#e.t("Name")),r);let s=y("div","nb-db-pop-actions"),a=this.#t("Done",()=>{let l=r.value.trim();l&&this.#e.updateActiveView({name:l}),this.closePopover()});s.append(a),r.addEventListener("keydown",l=>{se(l)||l.key==="Enter"&&(l.preventDefault(),a.click())}),n.append(Fe(this.#e.t("Rename view")),o,s),this.showPopover(e,n),r.focus(),r.select()}openSortPopover(e){let t=this.#e.data,n=this.#e.query.activeView,o=(n.sorts??(n.sort?[n.sort]:[])).map(u=>({...u})),r=y("div","nb-db-sort-popover"),s=y("div","nb-db-filter-list"),a=()=>{s.replaceChildren(),o.length===0&&s.append(y("div","nb-db-filter-empty",this.#e.t("No sort keys."))),o.forEach((u,h)=>{let f=y("div","nb-db-filter-row"),b=je(this.#e.t("Sort column"),t.columns.map(x=>({value:x.id,label:x.name,selected:x.id===u.columnId})));b.addEventListener("change",()=>{u.columnId=b.value});let m=je(this.#e.t("Sort direction"),[{value:"asc",label:this.#e.t("Ascending"),selected:u.direction==="asc"},{value:"desc",label:this.#e.t("Descending"),selected:u.direction==="desc"}]);m.addEventListener("change",()=>{u.direction=m.value==="desc"?"desc":"asc"});let g=K("nb-db-filter-remove","x",this.#e.t("Remove sort"));g.addEventListener("click",()=>{o.splice(h,1),a()}),f.append(b,m,g),s.append(f)})},l=y("div","nb-db-pop-actions"),c=this.#t("+ Add sort",()=>{let u=t.columns[0];u&&(o.push({columnId:u.id,direction:"asc"}),a())}),d=this.#t("Clear",()=>{o.length=0,a()}),p=this.#t("Apply",()=>{this.#e.updateActiveView({sorts:o.filter(u=>t.columns.some(h=>h.id===u.columnId)),sort:null}),this.closePopover()});l.append(c,d,p),r.append(Fe(this.#e.t("Sort")),s,l),a(),this.showPopover(e,r)}openStatPopover(e,t,n){let o=this.#e.data.columns.find(d=>d.id===e);if(!o)return;let r=y("div");r.append(Fe(this.#e.t("Calculate {name}",o.name)));let s=y("div","nb-db-stat-list"),a=this.#e.query.columnStates().find(d=>d.column.id===e)?.stat,l=(d,p)=>{let u=R("nb-db-stat-option",{text:p?`${d} (${Fn(n,o,p)})`:this.#e.t("None"),dataset:{active:String((a??null)===p)}});u.addEventListener("click",()=>{let h=this.#e.query.activeView,f=Object.assign(Object.create(null),h.stats);p?f[e]=p:delete f[e];let b=this.#e.query.viewColumns(h).map(m=>{if(m.id!==e)return m;let g={...m};return p?g.stat=p:delete g.stat,g});this.#e.updateActiveView({stats:f,columns:b}),this.closePopover()}),s.append(u)};l(this.#e.t("None"),null);let c=o.type==="number"||o.type==="progress"?Bn:Bn.filter(d=>d==="count"||d==="countValues"||d==="countUnique"||d==="countEmpty"||d==="countNotEmpty");for(let d of c)l(this.#e.t(An[d]),d);r.append(s),this.showPopover(t,r)}openFilterPopover(e){let t=this.#e.data,n=this.#e.query.activeView,o=JSON.parse(JSON.stringify(ht(n))),r=y("div","nb-db-filter-popover");r.append(Fe(this.#e.t("Filters")));let s=y("label","nb-db-field"),a=je(this.#e.t("Filter mode"),[{value:"and",label:this.#e.t("All filters"),selected:o.op==="and"},{value:"or",label:this.#e.t("Any filter"),selected:o.op==="or"}]);a.addEventListener("change",()=>{o.op=a.value==="or"?"or":"and"}),s.append(y("span",void 0,this.#e.t("Match")),a),r.append(s);let l=y("div","nb-db-filter-list");r.append(l);let c=()=>{l.replaceChildren(),this.#d(o,l,0,void 0,c),o.conditions.length===0&&l.append(y("div","nb-db-filter-empty",this.#e.t("No filters. Showing all rows.")))},d=y("div","nb-db-pop-actions"),p=this.#t("+ Add filter",()=>{let b=t.columns[0];b&&(o.conditions.push(to(b)),c())}),u=this.#t("+ Add group",()=>{o.conditions.push({type:"group",op:"and",conditions:[]}),c()}),h=this.#t("Clear all",()=>{o.conditions=[],c()}),f=this.#t("Apply",()=>{o.op=a.value==="or"?"or":"and",this.#e.setFilterTree(o),this.closePopover()});d.append(p,u,h,f),r.append(d),c(),this.showPopover(e,r)}#l(e,t,n){let o=this.#e.data.columns,r=o.find(u=>u.id===e.columnId),s=y("div","nb-db-filter-row");if(!r){s.textContent=this.#e.t("This filter references a deleted column.");let u=K("nb-db-filter-remove","x",this.#e.t("Remove filter"));return u.addEventListener("click",()=>{t.conditions=t.conditions.filter(h=>h!==e),n()}),s.append(u),s}let a=je(this.#e.t("Filter column"),o.map(u=>({value:u.id,label:u.name,selected:u.id===e.columnId})));a.addEventListener("change",()=>{let u=o.find(h=>h.id===a.value);u&&(e.columnId=u.id,e.operator=Xa(u.type),e.value=u.type==="checkbox"?"true":"",n())});let l=zr(r.type);l.includes(e.operator)||l.unshift(e.operator);let c=je(this.#e.t("Filter operator"),l.map(u=>({value:u,label:this.#e.t(Vo[u]),selected:e.operator===u})));if(c.addEventListener("change",()=>{e.operator=c.value,n()}),s.append(a,c),e.operator!=="isEmpty"&&e.operator!=="isNotEmpty"&&e.operator!=="isChecked"&&e.operator!=="isUnchecked")if(r.type==="select"){let u=je(this.#e.t("Filter value"),[{value:"",label:this.#e.t("Choose…")},...(r.options??[]).map(h=>({value:h,label:h,selected:e.value===h}))]);u.addEventListener("change",()=>{e.value=u.value}),s.append(u)}else if(r.type==="checkbox"){let u=je(this.#e.t("Filter value"),[{value:"true",label:this.#e.t("Checked"),selected:(e.value??"true")==="true"},{value:"false",label:this.#e.t("Unchecked"),selected:(e.value??"true")==="false"}]);u.addEventListener("change",()=>{e.value=u.value}),s.append(u)}else{let u=y("input");r.type==="number"?u.type="number":r.type==="date"?u.type="date":u.placeholder=r.type==="multi-select"?this.#e.t("Option, Option"):this.#e.t("Value"),u.value=e.value??"",u.setAttribute("aria-label",this.#e.t("Filter value")),u.addEventListener("input",()=>{e.value=u.value}),s.append(u)}let p=K("nb-db-filter-remove","x",this.#e.t("Remove filter"));return p.addEventListener("click",()=>{t.conditions=t.conditions.filter(u=>u!==e),n()}),s.append(p),s}#d(e,t,n,o,r){let s=this.#e.data.columns,a=y("div",n===0?"nb-db-filter-root-group":"nb-db-filter-group");if(n>0){let l=y("div","nb-db-filter-group-head"),c=je(this.#e.t("Filter group mode"),[{value:"and",label:this.#e.t("All"),selected:e.op==="and"},{value:"or",label:this.#e.t("Any"),selected:e.op==="or"}]);c.addEventListener("change",()=>{e.op=c.value==="or"?"or":"and"});let d=K("nb-db-filter-remove","x",this.#e.t("Remove group"));d.addEventListener("click",()=>{o&&(o.conditions=o.conditions.filter(p=>p!==e),r())}),l.append(c,d),a.append(l)}for(let l of e.conditions)l.type==="group"?this.#d(l,a,n+1,e,r):a.append(this.#l(l,e,r));if(n>0){let l=y("div","nb-db-filter-group-actions"),c=R("nb-db-filter-add",{text:this.#e.t("+ Add condition")});if(c.addEventListener("click",()=>{let d=s[0];d&&(e.conditions.push(to(d)),r())}),l.append(c),n<4){let d=R("nb-db-filter-add",{text:this.#e.t("+ Add group")});d.addEventListener("click",()=>{e.conditions.push({type:"group",op:"and",conditions:[]}),r()}),l.append(d)}a.append(l)}t.append(a)}openGroupPopover(e){let t=this.#e.data,n=this.#e.getEventsSignal(),o=this.#e.query.activeView,r=y("div","nb-db-group-popover");r.append(Fe(this.#e.t("Group")));let s=o.type==="board"?["select","multi-select","checkbox","formula","relation"]:["text","number","date","select","multi-select","checkbox","formula","relation"],a=je(this.#e.t("Group by column"),[{value:"",label:this.#e.t("None"),selected:!o.groupBy},...t.columns.filter(d=>s.includes(d.type)).map(d=>({value:d.id,label:d.name,selected:o.groupBy===d.id}))]);a.addEventListener("change",()=>{let d=a.value||null;if(!d){this.#e.updateActiveView({groupBy:null}),this.closePopover();return}let p=Ss(t,{...o,groupBy:d});this.#e.updateActiveView({groupBy:d,groupProperties:p.map(u=>{let h=o.groupProperties?.find(f=>f.key===u.key);return h?{...h}:{key:u.key}})}),this.closePopover()}),r.append(a);let l=y("label","nb-db-check-row"),c=y("input");if(c.type="checkbox",c.checked=!!o.hideEmptyGroups,c.addEventListener("change",()=>{this.#e.updateActiveView({hideEmptyGroups:c.checked})},{signal:n}),l.append(c,y("span",void 0,this.#e.t("Hide empty groups"))),r.append(l),o.groupBy){let d=this.#e.query.groupsFor(o),p=y("div","nb-db-group-setting-list");d.forEach((u,h)=>{p.append(this.#h("nb-db-group-setting","nb-db-group-setting-name",u.label||this.#e.t("No value"),u.rows.length,u.label||this.#e.t("group"),this.#e.t("group"),!!u.hidden,h===0,h===d.length-1,f=>this.#e.moveGroup(u.key,f),()=>{this.closePopover(),this.#e.setGroupProperty(u.key,{hide:!u.hidden})},n))}),r.append(p)}this.showPopover(e,r),a.focus()}openAddPropertyMenu(e){this.#i(e,"Add property",Vr.map(t=>({label:t.label,action:()=>this.#e.addColumnOfType(t.type,!1)})))}openMultiSelectPopover(e,t,n){let o=this.#r(e,t);if(!o)return;let{column:r,cell:s,content:a,save:l}=o,c=[...s?.values??[]],d=[...new Set([...r.options??[],...c])];d.length===0&&a.append(y("div","nb-db-filter-empty",this.#e.t("Add options in the column settings first.")));for(let h of d){let f=y("label","nb-db-check-row"),b=y("input");b.type="checkbox",b.checked=c.includes(h),b.addEventListener("change",()=>{if(b.checked)c.includes(h)||c.push(h);else{let m=c.indexOf(h);m>=0&&c.splice(m,1)}}),f.append(b,y("span",void 0,h)),a.append(f)}let p=y("div","nb-db-pop-actions"),u=this.#t("Done",()=>l({...s,values:c}));p.append(u),a.append(p),this.showPopover(n,a),a.querySelector("input")?.focus()}openFilesPopover(e,t,n){let o=this.#r(e,t);if(!o)return;let{cell:r,content:s,save:a}=o,l=(r?.files??[]).map(g=>({...g})),c=y("input");c.placeholder=this.#e.t("File name"),c.setAttribute("aria-label",this.#e.t("File name"));let d=y("input");d.type="url",d.placeholder="https://…",d.setAttribute("aria-label",this.#e.t("File URL"));let p=y("div","nb-db-error");p.setAttribute("role","alert"),p.hidden=!0;let u=y("div","nb-db-file-list"),h=()=>{u.replaceChildren(),l.forEach((g,x)=>{let w=y("div","nb-db-filter-row"),v=y("a",void 0,g.name),C=this.#e.host.mediaUrl(g.url,"file");C&&(v.href=C),v.target="_blank",v.rel="noopener noreferrer";let D=K("nb-db-filter-remove","x",this.#e.t("Remove {name}",g.name));D.addEventListener("click",()=>{l.splice(x,1),h()}),w.append(v,D),u.append(w)})},f=this.#t("Add file",()=>{let g=c.value.trim(),x=this.#e.host.mediaUrl(d.value,"file",!0);if(!g||!x){p.textContent=this.#e.t("Name and a valid URL are required."),p.hidden=!1;return}l.push({id:q("f"),name:g,url:x}),c.value="",d.value="",p.hidden=!0,h()}),b=this.#t("Done",()=>a({...r,files:l})),m=y("div","nb-db-pop-actions");m.append(f,b),s.append(c,d,p,u,m),h(),this.showPopover(n,s),c.focus()}openImagePopover(e,t,n){let o=this.#r(e,t);if(!o)return;let{cell:r,content:s,save:a}=o,l=this.#e.host.mediaUrl(r?.text,"image");if(l){let f=y("div","nb-db-img-preview"),b=y("img");b.src=l,b.alt="",b.loading="lazy",f.append(b),s.append(f)}let c=y("input");c.type="url",c.placeholder="https://…",c.setAttribute("aria-label",this.#e.t("Image URL")),c.value=l??"";let d=y("div","nb-db-error");d.setAttribute("role","alert"),d.hidden=!0;let p=()=>{if(!c.value.trim()){a({});return}let b=this.#e.host.mediaUrl(c.value,"image",!0);if(!b){d.textContent=this.#e.t("Enter a valid image URL."),d.hidden=!1;return}a({text:b})};c.addEventListener("keydown",f=>{se(f)||f.key==="Enter"&&(f.preventDefault(),p())});let u=y("div","nb-db-pop-actions");if(this.#e.host.uploadImage){let f=y("input");f.type="file",f.accept="image/*",f.hidden=!0;let b=this.#t("Upload image",()=>f.click());f.addEventListener("change",async()=>{let m=f.files?.[0],g=this.#e.host.uploadImage;if(!m||!g)return;b.disabled=!0,b.textContent=this.#e.t("Uploading…"),d.hidden=!0;let x=()=>!s.isConnected||!this.#e.element.isConnected||this.#e.readonly;try{let w=await g(m);if(x())return;let v=this.#e.data;if(!v.rows.some(k=>k.id===t)||!v.columns.some(k=>k.id===e&&k.type==="image"))return;let C=typeof w=="string"?w:w?.src,D=this.#e.host.mediaUrl(C,"image",!0);if(D){a({text:D});return}d.textContent=this.#e.t("Could not upload image."),d.hidden=!1}catch{if(x())return;d.textContent=this.#e.t("Could not upload image."),d.hidden=!1}finally{b.disabled=!1,b.textContent=this.#e.t("Upload image"),f.value=""}}),u.append(f,b)}if(u.append(this.#t("Save",p)),l){let f=R("danger",{text:this.#e.t("Remove")});f.addEventListener("click",()=>{a({})}),u.append(f)}s.append(c,d,u),this.showPopover(n,s),c.focus(),c.select()}openPeoplePopover(e,t,n){let o=this.#r(e,t);if(!o)return;let{cell:r,content:s,save:a}=o,l=r?.people??[],c=y("input");c.value=l.map(h=>h.label).join(", "),c.placeholder=this.#e.t("Ada, Lin"),c.setAttribute("aria-label",this.#e.t("People"));let d=y("div","nb-db-filter-empty",this.#e.t("Separate names with commas.")),p=y("div","nb-db-pop-actions"),u=this.#t("Done",()=>{let h=c.value.split(",").map(g=>g.trim()).filter(Boolean),f=h.length===l.length&&h.every((g,x)=>g===l[x]?.label),b=new Set,m=f?l:h.map(g=>{let x=l.find(w=>w.label===g&&!b.has(w.id));return x?(b.add(x.id),x):{id:q("p"),label:g}});a({...r,people:m})});p.append(u),s.append(c,d,p),this.showPopover(n,s),c.focus(),c.select()}#c(e){let t=y("div","nb-db-field nb-db-number-format"),n=e.data?.format??"number",o=je(this.#e.t("Number format"),["Number","Currency","Percent","Decimal"].map(c=>{let d=c.toLowerCase();return{value:d,label:this.#e.t(c),selected:n===d}})),r=y("input");r.type="number",r.min="0",r.max="6",r.step="1";let s=typeof e.data?.decimal=="number"?e.data.decimal:e.data?.format==="currency"?2:0;r.value=String(s);let a=!1;r.addEventListener("input",()=>{a=!0}),r.setAttribute("aria-label",this.#e.t("Decimal places"));let l=()=>a||typeof e.data?.decimal=="number"?{decimal:Math.max(0,Math.min(6,Math.round(Number(r.value)||0)))}:{};return t.append(y("span",void 0,this.#e.t("Format")),o,r),t.style.display=e.type==="number"?"":"none",{field:t,formatSelect:o,decimals:r,decimalPatch:l}}async openComputed(e,t,n){let o=this.#e,{host:r}=o,{resolveDatabase:s}=r,a=o.data,l=a.columns.find(k=>k.id===e);if(!l||o.readonly)return;let c=y("div","nb-db-column-popover"),d=(k,E=!1)=>{let T=o.data,M=E?Un(T.rows,e):T.rows;o.host.commit({...T,rows:M,columns:T.columns.map(A=>A.id===e?{...A,...k}:A)}),this.closePopover()},p=(k,E)=>{let T=R(void 0,{text:k});T.onclick=E,c.append(T)};if(l.type==="formula"){let k=y("textarea");k.setAttribute("aria-label",this.#e.t("Formula expression")),k.value=so(l.formula?.expression??"",a,s,!0),c.append(Fe(this.#e.t("Edit formula")),k),p(this.#e.t("Save formula"),()=>d({formula:{...l.formula,expression:so(k.value,o.data,s)}})),this.showPopover(t,c),k.focus();return}let u=l.relation,h=y("input");h.type="search";let f=y("div","nb-db-pop-actions");if(n&&u){let k=new Ie(s);h.setAttribute("aria-label",this.#e.t("Search rows")),c.append(Fe(this.#e.t("Linked rows")),h,f);let E=()=>{let T=s(u.databaseId,u.pageId),M=T&&rn(T),A=o.data.rows.find(L=>L.id===n)?.cells[e]?.relations??[],N=new Map(A.map(L=>[L.rowId,L.label??L.rowId])),V=T&&M&&Nt(M)?k.project(T).rows:T?.rows;for(let L of V??[]){let P=M&&be(L.cells[M.id],M.type);N.set(L.id,P||N.get(L.id)||L.id)}let I=h.value.toLowerCase();f.replaceChildren();for(let[L,P]of N){if(!P.toLowerCase().includes(I))continue;let $=A.some(j=>j.rowId===L),W=R(void 0,{text:P});W.setAttribute("aria-pressed",String($)),W.onclick=()=>{let j=$?A.filter(_=>_.rowId!==L):[...u.limit?[]:A,{rowId:L,label:P}];o.commitCell(n,e,j.length?{relations:j}:{}),E()},f.append(W)}};h.oninput=E,E(),this.showPopover(t,c),h.focus();return}let b=y("select"),m=y("select"),g=y("input");g.type="checkbox",g.checked=u?.limit===1;let x=(k,E)=>{let T=y("label","nb-db-field");T.append(k,E),c.append(T)};x(this.#e.t("Search databases"),h),x(this.#e.t("Target database"),b),x(this.#e.t("Reverse property"),m),x(this.#e.t("Single row"),g);let w=[],v=(k=u?.syncedColumnId)=>{let E=w[b.selectedIndex],T=E&&s(E.databaseId,E.pageId);m.replaceChildren(new Option(this.#e.t("One-way"),""));for(let M of T?.columns??[])M.type==="relation"&&ir(M.relation,r.databaseId,e,E?.pageId&&r.pageId)&&m.add(new Option(M.name,M.id,!1,M.id===k))};b.onchange=()=>v();let C=0,D=async()=>{let k=++C,E=await r.databaseTargets(h.value);k===C&&(w=E,b.replaceChildren(...w.map(T=>new Option(T.title,T.databaseId,!1,T.databaseId===u?.databaseId&&T.pageId===u.pageId))),v())};h.oninput=D,p(this.#e.t("Save relation"),()=>{let k=w[b.selectedIndex];if(!k)return;let{databaseId:E,pageId:T}=k,M=m.value;v(M),M===m.value&&d({relation:{databaseId:E,...T?{pageId:T}:{},...g.checked?{limit:1}:{},...m.value?{syncedColumnId:m.value}:{}}},E!==u?.databaseId||T!==u?.pageId)}),this.showPopover(t,c),await D()}openColumnPopover(e,t){let{t:n}=this.#e;if(this.#e.readonly)return;let o=this.#e.data,r=o.columns.find(T=>T.id===e);if(!r)return;let s=this.#e.query.activeView,a=this.#e.query.columnStates(s).find(T=>T.column.id===e),l=this.#e.query.titleColumn(s)?.id===e,c=y("div","nb-db-column-popover");c.append(Fe(n("Column")));let d=y("label","nb-db-field"),p=y("input");p.value=r.name,p.disabled=l,d.append(y("span",void 0,n("Name")),p);let u=y("label","nb-db-field"),h=y("select");h.disabled=l;for(let T of Vr){let M=y("option");M.value=T.type,M.textContent=n(T.label),M.selected=T.type===r.type,h.append(M)}u.append(y("span",void 0,n("Type")),h);let f=y("label","nb-db-field"),b=y("input");b.value=r.options?.join(", ")??"Todo, In progress, Done",f.append(y("span",void 0,n("Options (comma separated)")),b);let{field:m,formatSelect:g,decimals:x,decimalPatch:w}=this.#c(r),v=()=>{f.style.display=h.value==="select"||h.value==="multi-select"?"":"none",m.style.display=h.value==="number"?"":"none"};h.addEventListener("change",v),v();let C=y("div","nb-db-pop-actions"),D=()=>{this.#e.commitColumnFields(e,p.value,h.value,b.value,T=>h.value!=="number"?T:T.map(M=>M.id===e?{...M,data:{...M.data??{},format:g.value,...w()}}:M))},k=(T,M,A,N={})=>{let V=R(N.danger?"danger":void 0,{icon:M,label:T});V.addEventListener("click",()=>{N.applyFirst&&D(),this.closePopover(),A()}),C.append(V)};Nt(r)&&k(r.type==="formula"?n("Edit formula"):n("Configure relation"),"check",()=>{this.openComputed(e,t)}),k(n("Done"),"check",()=>{},{applyFirst:!0});let E=a?.hide??!1;k(n(E?"Show In View":"Hide In View"),"checkboxSquare",()=>{this.#e.patchViewColumn(e,{hide:!E})}),k(n("Filter"),"filter",()=>{this.#e.addFilterForColumn(e),queueMicrotask(()=>{let T=this.#e.element.querySelector(`th[data-column-id="${CSS.escape(e)}"] .nb-db-col-head`)??t;this.openFilterPopover(T)})},{applyFirst:!0}),k(n("Sort Ascending"),"sortAsc",()=>this.#e.updateActiveView({sorts:[{columnId:e,direction:"asc"}],sort:null}),{applyFirst:!0}),k(n("Sort Descending"),"sortDesc",()=>this.#e.updateActiveView({sorts:[{columnId:e,direction:"desc"}],sort:null}),{applyFirst:!0}),k(n("Insert Left Column"),"arrowLeft",()=>this.#e.insertColumn(e,!1),{applyFirst:!0}),k(n("Insert Right Column"),"arrowRight",()=>this.#e.insertColumn(e,!0),{applyFirst:!0}),l||(k(n("Move Left"),"arrowLeft",()=>this.#e.moveColumn(e,-1)),k(n("Move Right"),"arrowRight",()=>this.#e.moveColumn(e,1))),k(n("Duplicate"),"duplicate",()=>this.#e.duplicateColumn(e)),o.columns.length>1&&k(n("Delete"),"trashSmall",()=>this.#e.deleteColumn(e),{danger:!0}),r.type==="number"&&(g.addEventListener("change",D),x.addEventListener("change",D)),p.addEventListener("keydown",T=>{se(T)||T.key==="Enter"&&(T.preventDefault(),D(),this.closePopover())}),c.append(d,u,f,m,C),this.showPopover(t,c),l||(p.focus(),p.select())}openRowPopover(e,t){if(this.#e.readonly)return;this.#i(t,"Row",[{label:"Open record",action:()=>this.#e.openDetailPanel(e)},...this.#e.rowMoves(e,t instanceof HTMLElement?t.closest("[data-group]")?.dataset.group:void 0),{label:"Insert above",action:()=>this.#e.insertRow(e,!1)},{label:"Insert below",action:()=>this.#e.insertRow(e,!0)},{label:"Duplicate",action:()=>this.#e.duplicateRow(e)},{label:"Delete",action:()=>this.#e.deleteRow(e),danger:!0}]).querySelector("button")?.focus()}openSelectPopover(e,t,n){let o=this.#r(e,t);if(!o)return;let{column:r,cell:s,content:a,save:l}=o,c=s?.text??"",d=r.options??[];for(let u of d){let h=R("nb-db-opt");h.append(y("span","nb-db-dot"),y("span",void 0,u)),u===c&&(h.style.fontWeight="600"),h.addEventListener("click",()=>l({text:u})),a.append(h)}if(d.length===0){let u=y("div","nb-db-empty",this.#e.t("No options yet."));u.style.height="auto",a.append(u)}if(c){let u=R("nb-db-opt");u.append(y("span","nb-db-opt-clear",this.#e.t("Clear"))),u.addEventListener("click",()=>l({})),a.append(u)}let p=R("nb-db-opt");p.append(y("span","nb-db-opt-clear",this.#e.t("Edit options…"))),p.addEventListener("click",()=>{this.closePopover(),this.openColumnPopover(e,n)}),a.append(p),this.showPopover(n,a),a.querySelector(".nb-db-opt")?.focus()}};J();ee();var Cn=class{#e;#n=null;#o=null;composingTargets=new WeakSet;constructor(e){this.#e=e}isComposing(e){return this.composingTargets.has(e)}isComposingKey(e,t){return Wa(e,this.composingTargets,t)}handleSelectionChange(){if(this.#o){let e=ye(this.#o.target);(!e||e.start!==e.end||e.start!==this.#o.offset)&&(this.#o=null)}this.syncToolbar()}hideToolbar=()=>{this.#n&&(this.#n.hidden=!0)};clearPendingMarks(e){this.#o&&(!e||e.contains(this.#o.target))&&(this.#o=null)}resetToolbar(){this.#n=null}destroy(){this.#n?.remove(),this.#n=null,this.#o=null}syncToolbar(){if(this.#e.isReadonly()){this.hideToolbar();return}let e=this.#e.richTextSelector??".nb-db-rich-text",t=this.#e.rootElement.getRootNode(),n=t.activeElement;if(n&&n.isContentEditable!==!0&&!n.closest(e)){this.hideToolbar();return}let o=Oe(t);if(!o||o.collapsed){this.hideToolbar();return}let r=o.commonAncestorContainer,a=(r.nodeType===Node.ELEMENT_NODE?r:r.parentElement)?.closest(e)??null,l=this.#e.getDetailElement?.()??null;if(!a||a.isContentEditable!==!0||!this.#e.rootElement.contains(a)&&!l?.contains(a)){this.hideToolbar();return}let c=o.getBoundingClientRect();if(c.width===0&&c.height===0){this.hideToolbar();return}let d=ye(a),p=d?Tt(ct(a),d.start,d.end):{},u=this.#i();for(let h of u.querySelectorAll(".nb-db-inline-tool")){let f=h.dataset.tag?Fr[h.dataset.tag]:void 0,b=!!(f&&p[f]===!0);h.dataset.active=String(b),h.setAttribute("aria-pressed",String(b))}u.hidden=!1,lt(u,c,{align:"center",side:"above",gap:8,margin:8})}#i(){if(this.#n?.isConnected)return this.#n;let e=y("div","nb-db-inline-toolbar");e.setAttribute("role","toolbar"),e.setAttribute("aria-label",this.#e.t("Text formatting")),e.hidden=!0;for(let t of Bo){let n=K("nb-db-inline-tool",t.icon,this.#e.t(t.label),{dataset:{tag:t.tag}}),o=this.#e.getSignal();n.addEventListener("mousedown",r=>r.preventDefault(),{signal:o}),n.addEventListener("click",()=>{this.toggleInlineTag(t.tag)},{signal:o}),e.append(n)}return this.#e.rootElement.append(e),this.#n=e,e}attachCompositionHandlers(e,t,n,o=!1){let r,s=null,a=()=>{let l=this.#o;return!o||l?.target!==e?null:(this.#o=null,l)};o&&e.addEventListener("nb-composition-marks",l=>{let c=a();c&&l.detail(c.offset,c.marks)},{signal:n}),e.addEventListener("compositionstart",()=>{this.composingTargets.add(e),r=Yr(e,ye(e)),s=a()},{signal:n}),e.addEventListener("compositionend",l=>{this.composingTargets.delete(e);let c=r;if(r=void 0,!l.data){s=null,c?.();return}if(o&&s){let{offset:d,marks:p}=s;s=null;let u=ye(e),h=u?u.end:d;if(h>d){let f=ct(e),b={};for(let g of vt)b[g]=p[g]===!0;let m=Ct(f,d,h,b);eo(e,m,this.#e.resolvePage),De(e,h,h)}}t()},{signal:n})}attachRichTextHandlers(e,t){e.addEventListener("beforeinput",n=>{let o=n;if(o.isComposing)return;let r=this.#o;if(!r||r.target!==e)return;if(o.inputType!=="insertText"||typeof o.data!="string"||o.data.length===0){this.#o=null;return}let s=ye(e);if(!s||s.start!==s.end||s.start!==r.offset){this.#o=null;return}n.preventDefault();let{marks:a}=r;this.#o=null;let l=Oo(e)?o.data:o.data.replace(/\r?\n/gu," "),c=ct(e),d=Ve(c,s.start,l,a);eo(e,d,this.#e.resolvePage);let p=s.start+l.length;De(e,p,p),e.dispatchEvent(new InputEvent("input",{bubbles:!0,inputType:"insertText",data:l})),this.syncToolbar()},{signal:t}),e.addEventListener("blur",()=>{this.#o?.target===e&&(this.#o=null)},{signal:t})}pasteIntoRichText(e,t){let n=ct(e),o=S(n),r=ye(e)??{start:o,end:o},s=this.#o&&this.#o.target===e&&r.start===r.end&&r.start===this.#o.offset?this.#o.marks:void 0;this.#o=null;let a=kt(n,r.start,r.end),l=Ve(a,r.start,t,s);eo(e,l,this.#e.resolvePage);let c=r.start+t.length;De(e,c,c),e.dispatchEvent(new InputEvent("input",{bubbles:!0,inputType:"insertFromPaste",data:t})),this.syncToolbar()}pastePlainText(e,t){let n=e.textContent??"",o=ye(e)??{start:n.length,end:n.length},r=n.slice(0,o.start)+t+n.slice(o.end);e.textContent=r;let s=o.start+t.length;De(e,s,s),e.dispatchEvent(new InputEvent("input",{bubbles:!0,inputType:"insertFromPaste",data:t}))}toggleInlineTag(e){let t=Fr[e];if(!t)return;let n=this.#e.rootElement.getRootNode(),o=Oe(n);if(!o)return;let r=o.commonAncestorContainer,s=r.nodeType===Node.ELEMENT_NODE?r:r.parentElement,a=this.#e.richTextSelector??".nb-db-rich-text",l=s?.closest(a)??null,c=this.#e.getDetailElement?.()??null;if(!l||l.isContentEditable!==!0||!this.#e.rootElement.contains(l)&&!c?.contains(l))return;let d=ye(l);if(!d)return;let{start:p,end:u}=d,h=ct(l);if(u>p){this.#o=null;let m=Ln(h,p,u,t);eo(l,m,this.#e.resolvePage),De(l,p,u),l.dispatchEvent(new InputEvent("input",{bubbles:!0,inputType:"format"})),this.syncToolbar();return}let b={...this.#o&&this.#o.target===l&&this.#o.offset===p?this.#o.marks:zt(h,p)??{}};delete b.mention,delete b.page,b[t]===!0?delete b[t]:b[t]=!0,this.#o={target:l,offset:p,marks:Ce(b)??{}}}};var Qo=class{constructor(e,t,n,o){this.viewport=o;n&&(this.#f=n.query,this.#$=n.open,this.#v=n.filters,e.readonly&&(this.#N=n.view,this.#F=n.groups)),this.#e=e,this.#n=t,this.#o=new Ie(e.resolveDatabase),this.#t=this.#o.project(t),this.#i=e.observeDatabases(()=>this.update(this.#n)),this.#r=e.readonly,this.element=y("div","nb-db"),this.element.contentEditable="false",this.element.tabIndex=-1,this.element.dataset.readonly=String(this.#r),this.#C=new Cn({t:e.t,rootElement:this.element,getDetailElement:()=>this.#L.element,isReadonly:()=>this.#r,getSignal:()=>this.#w.signal,resolvePage:a=>e.resolvePage?.(a)??null}),this.#R=new Jo(this),this.#L=new Xo(this),this.#P=new Yo(this),this.element.addEventListener("copy",this.#ot,!0),this.element.addEventListener("cut",this.#lt,!0),this.element.addEventListener("paste",this.#it,!0),this.element.addEventListener("click",this.#Ie,!0),this.element.addEventListener("keydown",this.#tt,!0);let r=this.element.ownerDocument.defaultView;typeof ResizeObserver<"u"?this.#U=new ResizeObserver(a=>{let l=a[a.length-1];if(!l)return;let c=l.borderBoxSize?.[0]?.inlineSize??l.contentRect.width;if(!(c>0))return;let d=c<=560,p=d&&!this.#G;this.#G=d,p&&this.#oe()}):(this.#_=r?.matchMedia("(max-width: 560px)")??null,this.#_?.addEventListener("change",this.#le)),this.element.ownerDocument.addEventListener("selectionchange",()=>this.#C.handleSelectionChange(),{signal:this.#I.signal}),r?.addEventListener("scroll",this.#C.hideToolbar,{capture:!0,passive:!0,signal:this.#I.signal}),this.render()}viewport;element;#e;#n;#o;#i;#t;#r;#h="";#l=new Map;#d=null;#c=null;#s=new Set;#u=new Set;#p=new Set;#M=new Set;#k=null;#D=null;#b=null;#x=null;#A=null;#V=null;#w=new AbortController;#m=new AbortController;#E;#I=new AbortController;#N=null;#F=new Map;#S=null;#v=new Set;#Q=null;#ne=null;#T=null;#te="";#z=!1;instanceId=q("db");#f="";#$=!1;#_=null;#U=null;#G=!1;#C;#P;#L;#R;#oe=()=>{this.#$=!1;let e=this.element.querySelector(".nb-db-search-wrap");if(e){e.dataset.open="false",e.querySelector(".nb-db-search-toggle")?.setAttribute("aria-expanded","false");let n=e.querySelector(".nb-db-search-clear");n&&(n.tabIndex=-1)}let t=this.element.querySelector(".nb-db-search");t&&(t.value=""),this.#f&&(this.#f="",this.#ce())};#le=e=>{e.matches&&this.#oe()};get host(){return this.#e}get t(){return this.#e.t}get query(){return this.#a}get popovers(){return this.#R}get richText(){return this.#C}get data(){return this.#t}get readonly(){return this.#r}getEventsSignal(){return this.#w.signal}getContentSignal(){return this.#m.signal}getSyncedData(){return this.#k}getScrollElement(){return this.#V}clearSelectedRow(e){this.#u.delete(e)}setPendingBoardFocus(e){this.#b=e}openDetailPanel(e){this.#L.open(e)}get localState(){return{query:this.#f,open:this.#$,view:this.#N,groups:this.#F,filters:this.#v}}update(e){if(this.#n=e,e=this.#o.project(e),e===this.#t)return;let t=this.#t;this.#t=e;let n=Dt(e);if(this.#P.isEditingGroupTitle(n)){this.#H(n);return}if(this.#h!==""&&t.variant===e.variant&&t.columns===e.columns&&t.views===e.views&&t.view===e.view&&t.activeViewId===e.activeViewId&&t.titleColumnId===e.titleColumnId&&t.sort===e.sort&&t.rows.length===e.rows.length&&t.rows.every((a,l)=>a.id===e.rows[l]?.id)){let a=this.#a.activeView;if(a.type==="table"&&!a.groupBy&&!this.#f.trim()&&ht(a).conditions.length===0&&ze(a).length===0&&!e.sort){this.#j();return}this.#a.visibleKeyFor()!==this.#te?this.render():this.#j();return}let r=Kr(e,this.#r),s=this.#a.visibleKeyFor();r!==this.#h||s!==this.#te?this.render():this.#j()}setReadonly(e){e!==this.#r&&(this.#r=e,e||(this.#N=null,this.#F.size>0&&(this.#F.clear(),this.#S=null)),e&&this.#L.close({restoreFocus:!1}),this.element.dataset.readonly=String(e),this.render())}focusFirstCell(){let t=this.#a.rowsFor()[0],n=this.#a.visibleColumns()[0];if(!t||!n){if(this.#r)return;this.#t.columns.length===0?this.#Je():this.#ae();return}this.focusCell(t.id,n.id,"start")}focusCell(e,t,n="end"){this.#E?.reveal(e);let o=this.#l.get(te(e,t))?.[0];if(!o)return;let r=this.#r?o.td:o.text??o.input??o.button??o.progress;if(!r)return;r.focus(),o.text&&Ee(o.text,n);let s=o.td.closest(".nb-db-group")?.dataset.group;this.#d={rowId:e,columnId:t,...s!==void 0?{groupKey:s}:{}},this.#ee()}destroy(){this.#i(),this.#Fe(),this.#m.abort(),this.#w.abort(),this.#I.abort(),this.#U?.disconnect(),this.#U=null,this.#_?.removeEventListener("change",this.#le),this.#_=null,this.#p.clear(),this.#M.clear(),this.#k=null,this.#S=null,this.#V=null,this.#P.destroy(),this.#C.destroy(),this.#R.destroy(),this.#L.destroy(),this.element.remove()}get#a(){let e=this.#r?this.#F:null,t=this.#S;return t&&t.data===this.#t&&t.searchQuery===this.#f&&t.readonlyActiveViewId===this.#N&&t.overrides===e?t:(this.#S=new Go(this.#t,this.#f,this.#N,e,this.#e.t),this.#S)}updateActiveView(e){let t=this.#a.activeView,n=this.#a.views.map(a=>{if(a.id!==t.id)return a;let l={...a,...e,id:t.id,name:e.name??a.name};return"coverColumnId"in e&&!e.coverColumnId&&delete l.coverColumnId,l}),{view:o,sort:r,...s}=this.#t;this.#e.commit({...s,views:n,activeViewId:t.id})}#ve(e){if(e===this.#a.activeView.id)return;if(this.#r){this.#N=e,this.render();return}let{view:t,sort:n,...o}=this.#t;this.#e.commit({...o,views:this.#a.views,activeViewId:e})}patchViewColumn(e,t,n={}){let o=this.#a.activeView,r=this.#a.viewColumns(o),s=r.findIndex(c=>c.id===e);if(s<0)return;let a=r[s];if(a&&(r[s]={...a,...t,id:a.id}),n.move){let c=s+n.move;if(c>=0&&c<r.length){let[d]=r.splice(s,1);d&&r.splice(c,0,d)}}let l=r.filter(c=>c.hide).map(c=>c.id);this.updateActiveView({columns:r,hiddenColumns:l})}setFilterTree(e){let t=e.conditions.filter(o=>o.type!=="group"),n=this.#a.activeView;e.conditions.length>0?this.#v.add(n.id):this.#v.delete(n.id),this.updateActiveView({filter:e,filters:t,filterMode:e.op})}setGroupProperty(e,t){if(this.#r){this.#F.set(e,{...this.#F.get(e)??{},...t}),this.#S=null,this.render();return}let n=this.#a.activeView,o=vn(n.groupProperties??[],this.#a.groupsFor(n).map(s=>s.key));o.some(s=>s.key===e)||o.push({key:e});let r=o.findIndex(s=>s.key===e);if(r>=0){let s=o[r];s&&(o[r]={...s,...t})}this.updateActiveView({groupProperties:o})}render(){let e=this.#L.rowId;e&&!this.#t.rows.some(m=>m.id===e)&&this.#L.close(),this.#P.destroy(),this.#Fe(),this.#m.abort(),this.#m=new AbortController,this.#w.abort(),this.#w=new AbortController,this.#R.closePopover(),this.#C.clearPendingMarks();let t=this.element.getRootNode().activeElement,n=this.element.contains(t),o=this.#a.activeView;this.#h=Kr(this.#t,this.#r),this.#te=this.#a.visibleKeyFor(o),this.element.dataset.readonly=String(this.#r),this.element.dataset.view=o.type,this.element.replaceChildren(),this.#C.resetToolbar(),this.#V=null;let r=y("div","nb-db-head"),s=y("div","nb-db-head-top"),a=y("span","nb-db-title"),l=me(this.#t.variant==="table"?"table":"database"),c=y("input","nb-db-title-input");c.value=this.#t.title??"",c.placeholder=this.#t.variant==="table"?this.#e.t("Untitled table"):this.#e.t("Untitled database"),c.disabled=this.#r,c.setAttribute("aria-label",this.#e.t("Database title")),c.addEventListener("input",()=>{let m=c.value.replace(/\r?\n/gu," ").slice(0,200);(this.#t.title??"")!==m&&this.#e.commit({...this.#t,title:m},{mergeKey:"db:title"})},{signal:this.#w.signal}),this.#x=c,a.append(l,c);let d=y("span","nb-db-count");this.#A=d;let p=y("div","nb-db-tools");if(this.#ue(o,p),!this.#r){let m=R("nb-db-btn nb-db-new-record-toolbar",{icon:"plus",label:this.#e.t("New Record"),title:this.#e.t("Add record")});m.addEventListener("click",()=>{let g=this.#ae();g&&requestAnimationFrame(()=>this.#L.open(g))},{signal:this.#w.signal}),p.append(m)}s.append(a,d);let u=y("div","nb-db-bar"),h=y("div","nb-db-scroll");h.id=this.instanceId+"-panel",h.setAttribute("role","tabpanel"),u.append(this.#we(o,h),p),r.append(s,u),h.dataset.view=o.type,this.#V=h;let f=y("div","nb-db-fill-handle");f.dataset.visible="false",f.setAttribute("role","button"),f.setAttribute("aria-label",this.#e.t("Fill selected cells")),f.addEventListener("pointerdown",m=>{m.preventDefault(),m.stopPropagation(),this.#je()},{signal:this.#w.signal}),this.element.append(f),this.#ne=f,h.addEventListener("scroll",()=>this.#Ze(),{signal:this.#w.signal,passive:!0}),window.addEventListener("scroll",()=>this.#Ze(),{signal:this.#w.signal,passive:!0});let b=this.#de(o);if(this.element.append(r),this.#U&&(this.#U.disconnect(),this.#U.observe(r)),b&&this.element.append(b),this.element.append(h),this.#ce(),n&&t?.getAttribute("role")==="tab")u.querySelector("[aria-selected=true]")?.focus();else if(o.type==="table"&&this.#D){let m=this.#D;this.#D=null,this.focusCell(m.rowId,m.columnId,m.at)}else if(o.type==="table"&&n&&this.#d)this.focusCell(this.#d.rowId,this.#d.columnId,"end");else if(o.type==="board"&&this.#b){let m=this.#b;this.#b=null,requestAnimationFrame(()=>{let g=this.element.querySelector(`.nb-db-card[data-row-id="${CSS.escape(m)}"] .nb-db-card-title`);!g||g.contentEditable!=="true"||(g.focus(),Ee(g,"end"))})}this.#k=this.#t}#ce(){let e=this.#V;if(!e)return;let t=this.#a.activeView;this.#P.destroy(),this.#Fe(),this.#m.abort(),this.#m=new AbortController,this.#R.closePopover(),this.#C.clearPendingMarks(e),this.#l.clear(),this.#p.clear(),this.#M.clear(),this.#O(),this.#te=this.#a.visibleKeyFor(t),e.dataset.view=t.type,e.replaceChildren(t.type==="board"?this.#P.render(t):this.#pe(t)),this.#H(t),this.#L.sync(),this.#X(),this.#k=this.#t}#de(e){let t=ht(e);if(t.conditions.length===0)return null;let n=this.#a.activeView.id;if(!this.#r&&!this.#v.has(n))return null;let o=y("div","nb-db-filter-bar");o.id=`${this.instanceId}-filters`,o.setAttribute("role","region"),o.setAttribute("aria-label",this.#e.t("Active filters"));for(let r of t.conditions){let s;if(r.type==="group"){let l=r.conditions.length;s=this.#e.t(l===1?"{count} rule":"{count} rules",l)}else{let l=this.#t.columns.find(d=>d.id===r.columnId);if(!l)continue;let c=this.#e.t(Vo[r.operator]??r.operator);s=`${l.name} ${c}${r.value?` ${r.value}`:""}`}let a=R("nb-db-filter-chip",{text:s});a.addEventListener("click",()=>this.#R.openFilterPopover(a),{signal:this.#w.signal}),o.append(a)}if(!this.#r){let r=R("nb-db-filter-add-chip",{text:this.#e.t("+ Add filter")});r.addEventListener("click",()=>this.#R.openFilterPopover(r),{signal:this.#w.signal}),o.append(r)}return o}#we(e,t){let n=y("div","nb-db-viewbar"),o=y("div","nb-db-tabs");o.setAttribute("role","tablist"),o.setAttribute("aria-label",this.#e.t("Database views")),n.append(o),o.addEventListener("keydown",s=>{if(se(s)||s.altKey||s.ctrlKey||s.metaKey||s.shiftKey)return;let a=s.target,l;switch(s.key){case"Home":l=o.firstElementChild;break;case"End":l=o.lastElementChild;break;case"ArrowLeft":l=a.previousElementSibling??o.lastElementChild;break;case"ArrowRight":l=a.nextElementSibling??o.firstElementChild;break;default:return}s.preventDefault(),s.stopPropagation(),l instanceof HTMLElement&&l.focus()},{signal:this.#w.signal});let r;for(let s of this.#a.views){let a=s===e,l=R("nb-db-viewtab",{title:s.name,dataset:{active:String(a)}});l.setAttribute("role","tab"),l.setAttribute("aria-selected",String(a)),l.setAttribute("aria-controls",t.id),l.id=this.instanceId+"-tab-"+o.childElementCount,a?(r=l,t.setAttribute("aria-labelledby",l.id)):(l.tabIndex=-1,l.onfocus=()=>{r.tabIndex=-1,l.tabIndex=0},l.onblur=()=>{l.tabIndex=-1,r.tabIndex=0});let c=me(s.type==="board"?"database":"table","nb-db-viewtab-icon");l.append(c,y("span",void 0,s.name)),l.addEventListener("click",()=>{a?this.#R.openViewMenu(l):this.#ve(s.id)},{signal:this.#w.signal}),o.append(l)}if(!this.#r){let s=R("nb-db-viewtab nb-db-viewadd",{text:"+",title:this.#e.t("Add view"),ariaLabel:this.#e.t("Add view")});s.addEventListener("click",()=>this.#R.openAddViewMenu(s),{signal:this.#w.signal}),n.append(s)}return n}#ue(e,t){if(!this.#r){let o=this.#a.activeView.id,r=ht(e).conditions.length,s=R("nb-db-btn",{icon:"filter",labelClass:"nb-db-btn-label",label:r>0?this.#e.t("Filter ({count})",r):this.#e.t("Filter"),title:this.#e.t("Filter rows"),ariaLabel:r>0?this.#e.t("Filter, {count} active",r):this.#e.t("Filter rows"),dataset:{active:String(r>0),filterToggle:"true"}});if(r>0){let a=this.#v.has(o);s.setAttribute("aria-expanded",String(a)),a?s.setAttribute("aria-controls",`${this.instanceId}-filters`):s.removeAttribute("aria-controls")}s.addEventListener("click",()=>{if(ht(e).conditions.length===0){this.#R.openFilterPopover(s);return}this.#v.has(o)?this.#v.delete(o):this.#v.add(o),this.render(),requestAnimationFrame(()=>{this.element.isConnected&&this.element.querySelector('[data-filter-toggle="true"]')?.focus()})},{signal:this.#w.signal}),t.append(s)}if(this.#fe(t),this.#r)return;let n=K("nb-db-btn nb-db-viewmore","more",this.#e.t("View settings"));n.addEventListener("click",()=>this.#R.openViewMenu(n),{signal:this.#w.signal}),t.append(n)}#fe(e){let t=y("div","nb-db-search-wrap"),n=K("nb-db-search-toggle","search",this.#e.t("Search"),{title:this.#e.t("Search rows")}),o=y("input","nb-db-search");o.type="search",o.placeholder=this.#e.t("Search"),o.value=this.#f,o.setAttribute("aria-label",this.#e.t("Search rows"));let r=K("nb-db-search-clear","x",this.#e.t("Clear search")),s=d=>{this.#$=d,t.dataset.open=String(d),n.setAttribute("aria-expanded",String(d)),r.tabIndex=d?0:-1};s(this.#$||this.#f.length>0);let a=!1,l=()=>{s(!0),this.#f=o.value,this.#ce()},c=()=>{a=!1,o.value="",this.#f="",s(!0),o.focus(),this.#ce()};n.addEventListener("click",()=>{s(!0),o.focus()},{signal:this.#w.signal}),o.addEventListener("focus",()=>s(!0),{signal:this.#w.signal}),o.addEventListener("blur",()=>{!t.isConnected||o.value||s(!1)},{signal:this.#w.signal}),o.addEventListener("compositionstart",()=>{a=!0},{signal:this.#w.signal}),o.addEventListener("compositionend",()=>{a=!1,l()},{signal:this.#w.signal}),o.addEventListener("input",d=>{a||d.isComposing||l()},{signal:this.#w.signal}),o.addEventListener("keydown",d=>{if(!(a||this.#C.isComposingKey(d,o))&&d.key==="Escape"){if(d.preventDefault(),d.stopPropagation(),o.value){c();return}s(!1),o.blur(),n.focus()}},{signal:this.#w.signal}),r.addEventListener("mousedown",d=>d.preventDefault(),{signal:this.#w.signal}),r.addEventListener("click",()=>{if(!o.value&&!this.#f){s(!1),o.blur(),n.focus();return}c()},{signal:this.#w.signal}),t.append(n,o,r),e.append(t)}#be(e){let t=e==="board"?"Board":"Table",n=new Set(this.#a.views.map(r=>r.name));if(!n.has(t))return t;let o=2;for(;n.has(`${t} ${o}`);)o+=1;return`${t} ${o}`}addView(e){if(this.#a.views.length>=100)return;let t=vi(e,this.#be(e));if(t.columns=this.#a.viewColumns().map(a=>({id:a.id,...a.width!==void 0?{width:a.width}:{}})),e==="board"){let a=this.defaultGroupColumn();a&&(t.groupBy=a)}let n=[...this.#a.views,t],{view:o,sort:r,...s}=this.#t;this.#e.commit({...s,views:n,activeViewId:t.id})}moveView(e){let t=this.#a.views,n=this.#a.activeView,o=t.findIndex(p=>p.id===n.id),r=o+e;if(o<0||r<0||r>=t.length)return;let s=[...t],[a]=s.splice(o,1);if(!a)return;s.splice(r,0,a);let{view:l,sort:c,...d}=this.#t;this.#e.commit({...d,views:s,activeViewId:a.id})}#pe(e){let t=y("div","nb-db-table-area"),n=this.#a.visibleColumns(e);if(e.groupBy){let o=this.#a.groupsFor(e);if(o.length===0)return t.append(y("div","nb-db-empty",this.#e.t("No groups"))),t;let r=o.filter(s=>!s.hidden);if(r.length===0)return t.append(y("div","nb-db-empty",this.#e.t("All groups are hidden"))),t;for(let s of r){let a=y("section","nb-db-group");a.dataset.group=s.key;let l=y("div","nb-db-group-head"),c=!!s.collapsed,d=R("nb-db-group-toggle",{ariaLabel:c?this.#e.t("Expand group"):this.#e.t("Collapse group")});d.setAttribute("aria-expanded",String(!c)),d.append(y("span","nb-db-group-chevron",c?"▸":"▾")),d.addEventListener("click",u=>{u.stopPropagation(),this.setGroupProperty(s.key,{collapsed:!c})},{signal:this.#m.signal});let p=K("nb-db-group-add","plus",this.#e.t("Add row to {name}",s.label||this.#e.t("group")),{title:this.#e.t("Add row to group"),disabled:this.#r});p.addEventListener("click",u=>{u.stopPropagation(),this.#ae(void 0,s.key)},{signal:this.#m.signal}),l.append(d,y("span","nb-db-group-label",s.label||this.#e.t("No value")),y("span","nb-db-group-count",String(s.rows.length)),p),l.addEventListener("click",()=>{this.setGroupProperty(s.key,{collapsed:!c})},{signal:this.#m.signal}),a.append(l),c||a.append(this.#ke(e,n,s.rows,s.key)),t.append(a)}return t}return t.append(this.#ke(e,n,this.#a.rowsFor(e))),t}#ke(e,t,n,o){let r=y("table","nb-db-table");r.setAttribute("aria-label",this.#t.title?.trim()||this.#e.t("Database"));let s=this.#a.columnStates(e).filter(c=>t.some(d=>d.id===c.column.id)),a=this.#a.titleColumn(e),l=a&&t.some(c=>c.id===a.id)?a.id:t[0]?.id;if(r.append(this.#Ce(s),this.#Le(e,s),this.#ge(t,n,l,o),this.#Te(t,n,s,o)),this.#E){let c=n.length+1,d=r.tFoot.rows;r.setAttribute("aria-rowcount",String(c+d.length));for(let p=0;p<d.length;p++)d[p].setAttribute("aria-rowindex",String(c+p+1))}return r}#Ce(e){let t=document.createElement("colgroup"),n=document.createElement("col");n.style.width="24px",t.append(n);for(let r of e){let s=document.createElement("col");s.style.width=`${r.width}px`,s.dataset.columnId=r.column.id,t.append(s)}t.append(document.createElement("col"));let o=document.createElement("col");return o.style.width="40px",t.append(o),t}#Le(e,t){let n=document.createElement("thead"),o=document.createElement("tr");o.append(y("th","nb-db-handle nb-db-corner"));let r=ze(e),s=new Map(t.map(d=>[d.column.id,d.column]));for(let d of t){let p=d.column,u=y("th","nb-db-th");u.scope="col",u.dataset.columnId=p.id;let h=R("nb-db-col-head",{ariaLabel:this.#e.t("Edit column {name}",p.name),disabled:this.#r}),f=me(Jt[p.type]??"text","nb-db-typeicon");h.append(f,y("span","nb-db-colname",p.name));let b=r.findIndex(x=>x.columnId===p.id);if(b>=0){let x=r[b]?.direction==="desc"?"↓":"↑";h.append(y("span","nb-db-sort",r.length>1?`${b+1}${x}`:x))}let m=me("chevron","nb-db-colhead-chevron");h.append(m),this.#r||Mo(h,".nb-db-col-head",x=>this.#Xe(p.id,d.width+x));let g=y("span","nb-db-resizer");g.setAttribute("role","separator"),g.setAttribute("aria-orientation","vertical"),g.setAttribute("aria-label",this.#e.t("Resize {name}",p.name)),u.append(h,g),o.append(u)}let a=y("th","nb-db-spacer");a.setAttribute("aria-hidden","true"),o.append(a);let l=y("th","nb-db-add-column-head");this.#r||l.append(K("nb-db-add-column","plus",this.#e.t("Add column"))),o.append(l),n.append(o);let c=this.#m.signal;return n.addEventListener("click",d=>{let p=d.target;if(!p)return;if(p.closest(".nb-db-add-column")){this.#Je();return}let u=p.closest(".nb-db-col-head"),h=u?.closest("th.nb-db-th")?.dataset.columnId;u&&h&&this.#R.openColumnPopover(h,u)},{signal:c}),n.addEventListener("contextmenu",d=>{if(this.#r||d.shiftKey)return;let p=d.target?.closest("th.nb-db-th[data-column-id]");p?.dataset.columnId&&(d.preventDefault(),d.stopPropagation(),this.#R.openColumnPopover(p.dataset.columnId,yt(d.clientX,d.clientY)))},{signal:c}),n.addEventListener("pointerdown",d=>{let p=d.target;if(!p)return;let h=p.closest("th.nb-db-th[data-column-id]")?.dataset.columnId;if(h){if(p.closest(".nb-db-resizer")){let f=s.get(h);f&&this.#Ve(d,f);return}this.#Be(d,h)}},{signal:c}),n}#ge(e,t,n,o){let r=document.createElement("tbody");if(o===void 0&&t.length>=Mr(this.viewport,150)){let a=this.#E=new mn;this.#m.signal.addEventListener("abort",()=>{a.destroy(),this.#E=void 0}),a.sync(r,t,this.viewport,(l,c)=>{if(c)return c;let d=this.#a.rowsFor()[l],p=new AbortController,u=this.#W(d,e,n,p.signal);return u.setAttribute("aria-rowindex",String(l+2)),{element:u,destroy:()=>{p.abort(),u.remove();for(let h of e)this.#l.delete(te(d.id,h.id))}}},!0,()=>[this.#d?.rowId,this.element.getRootNode().activeElement?.closest("tr")?.dataset.rowId],()=>this.#ee())}else for(let a of t)r.append(this.#W(a,e,n));if(t.length===0){let a=y("tr","nb-db-empty-row"),l=y("td","nb-db-empty",this.#r?this.#e.t("No rows"):this.#e.t("No rows yet. Add one below."));l.colSpan=Math.max(1,e.length+3),a.append(l),r.append(a)}let s=this.#m.signal;return r.addEventListener("pointerdown",a=>{let l=a.target;if(!l)return;let c=l.closest(".nb-db-row-grip");if(c){let p=c.closest("tr[data-row-id]")?.dataset.rowId;p&&this.#Ae(a,p,o);return}if(l.closest(".nb-db-row-ops"))return;let d=l.closest("td.nb-db-cell[data-row-id][data-column-id]");d?.dataset.rowId&&d.dataset.columnId&&this.#qe(a,d,d.dataset.rowId,d.dataset.columnId)},{signal:s}),r.addEventListener("click",a=>{let l=a.target;if(!l)return;let c=l.closest(".nb-db-row-expand");if(c){a.stopPropagation();let h=c.closest("tr[data-row-id]")?.dataset.rowId;h&&this.#L.open(h);return}let d=l.closest(".nb-db-rowmenu");if(d){a.stopPropagation();let h=d.closest("tr[data-row-id]")?.dataset.rowId;h&&this.#R.openRowPopover(h,d);return}let p=l.closest(".nb-db-row-check");if(p){a.preventDefault();let h=p.closest("tr[data-row-id]")?.dataset.rowId;h&&this.#Y(h);return}let u=l.closest(".nb-db-row-grip");if(u){let h=u.closest("tr[data-row-id]")?.dataset.rowId;h&&this.#Y(h)}},{signal:s}),r.addEventListener("contextmenu",a=>{if(this.#r||a.shiftKey)return;let l=a.target?.closest("tr[data-row-id]");l?.dataset.rowId&&(a.preventDefault(),a.stopPropagation(),this.#C.hideToolbar(),this.#R.openRowPopover(l.dataset.rowId,yt(a.clientX,a.clientY)))},{signal:s}),r}#W(e,t,n,o=this.#m.signal){let r=document.createElement("tr");r.dataset.rowId=e.id,r.classList.toggle("is-row-selected",this.#u.has(e.id));let s=y("td","nb-db-handle");if(!this.#r){let a=K("nb-db-row-grip","more",this.#e.t("Select row")),l=K("nb-db-row-check","checkboxSquare",this.#e.t("Select row"),{dataset:{rowId:e.id}});l.setAttribute("role","checkbox"),l.setAttribute("aria-checked",String(this.#u.has(e.id))),s.append(a,l)}r.append(s);for(let a of t){let l=this.#ie(e,a,o);a.id===n&&(l.classList.add("has-row-ops"),l.append(this.#re())),r.append(l)}return r.append(y("td","nb-db-spacer"),y("td","nb-db-add-cell")),r}#re(){let e=y("div","nb-db-row-ops");return e.append(K("nb-db-row-expand","expand",this.#e.t("Expand row"))),this.#r||e.append(K("nb-db-rowmenu","more",this.#e.t("Row actions"))),e}#Te(e,t,n,o){let r=document.createElement("tfoot");if(n.length>0){let s=document.createElement("tr");s.append(y("td","nb-db-handle nb-db-foot-handle"));for(let a of n){let l=y("td","nb-db-foot"),c=a.stat,d=R("nb-db-stat",{text:c?`${this.#e.t(An[c])}: ${Fn(t,a.column,c)}`:this.#e.t("Calculate"),disabled:this.#r,dataset:{statColumn:a.column.id,calculated:String(!!c)}});d.addEventListener("click",()=>this.#R.openStatPopover(a.column.id,d,t),{signal:this.#m.signal}),l.append(d),s.append(l)}s.append(y("td","nb-db-spacer"),y("td","nb-db-foot nb-db-add-cell")),r.append(s)}if(!this.#r){let s=y("tr","nb-db-new-record-row"),a=document.createElement("td");a.colSpan=Math.max(1,e.length+3);let l=R("nb-db-new-record"),c=me("plus","nb-db-new-record-label");c.append(y("span",void 0,this.#e.t("New Record"))),l.append(c),l.addEventListener("click",()=>this.#ae(void 0,o),{signal:this.#m.signal}),a.append(l),s.append(a),r.append(s)}return r}history(e){this.#r||(e?this.#e.redo():this.#e.undo(),this.#P.syncValues(!0))}defaultGroupColumn(){let e=this.#a.visibleColumns();return e.find(t=>["select","multi-select","checkbox"].includes(t.type))?.id??e[0]?.id}#Ve(e,t){if(this.#r)return;let n=e.target.closest("table")?.querySelector('col[data-column-id="'+CSS.escape(t.id)+'"]');if(!n)return;let o=n.style.width;e.preventDefault(),e.stopPropagation();let r=e.clientX,s=n.getBoundingClientRect().width;Ze(this.#m.signal,a=>{let l=Math.max(Pn,Math.min(Hn,Math.round(s+a.clientX-r)));n.style.width=`${l}px`},a=>{if(a.type==="pointercancel"){n.style.width=o;return}let l=Number.parseFloat(n.style.width);Number.isFinite(l)&&this.#Xe(t.id,l)})}moveGroup(e,t){let n=this.#a.activeView;if(!n.groupBy)return;let o=this.#a.groupsFor(n),r=o.findIndex(u=>u.key===e),s=r+t;if(r<0||s<0||s>=o.length)return;let a=o.map(u=>u.key),[l]=a.splice(r,1);if(l===void 0)return;a.splice(s,0,l);let c=n.groupProperties??[],d=new Map(c.map(u=>[u.key,u])),p=Qt(c.map(u=>u.key),a);this.updateActiveView({groupProperties:p.map(u=>d.get(u)??{key:u})})}#Y(e){this.#r||(this.#u.has(e)?this.#u.delete(e):this.#u.add(e),this.#X(),this.element.focus({preventScroll:!0}))}#X(){for(let e of this.element.querySelectorAll(".nb-db-table tbody tr[data-row-id]")){let t=e.dataset.rowId?this.#u.has(e.dataset.rowId):!1;e.classList.toggle("is-row-selected",t),e.querySelector(".nb-db-row-check")?.setAttribute("aria-checked",String(t))}this.#ee()}#me(){let e=this.#K();if(e.length===0)return;let t=new Set(e.map(n=>n.id));for(let n of t)this.#u.delete(n);this.commitDeletedRows(t)}#K(){if(this.#u.size===0)return[];let e=new Set,t=[];for(let n of this.#he(this.#a.activeView))!this.#u.has(n.id)||e.has(n.id)||(e.add(n.id),t.push(n));return t}addFilterForColumn(e){let t=this.#t.columns.find(o=>o.id===e);if(!t)return;let n=ht(this.#a.activeView);this.setFilterTree({...n,conditions:[...n.conditions,to(t)]})}moveColumn(e,t){this.patchViewColumn(e,{},{move:t})}#Re(e,t){let n=e.clientX,o=e.clientY,r=!1;Ze(this.#m.signal,s=>{Math.abs(s.clientX-n)<6&&Math.abs(s.clientY-o)<6||(r=!0)},s=>{!r||s.type==="pointercancel"||(this.#z=!0,window.setTimeout(()=>{this.#z=!1},0),t(s))})}#Be(e,t){this.#r||e.button!==0||e.target?.closest(".nb-db-resizer")||this.#Re(e,n=>{let o=this.#ye(n);o&&o!==t&&this.#De(t,o)})}#ye(e){for(let t of e.composedPath())if(t instanceof HTMLElement&&t.classList.contains("nb-db-th"))return t.dataset.columnId}#De(e,t){let n=this.#a.activeView,o=this.#a.viewColumns(n),r=o.findIndex(l=>l.id===e),s=o.findIndex(l=>l.id===t);if(r<0||s<0||r===s)return;let[a]=o.splice(r,1);a&&(o.splice(s,0,a),this.updateActiveView({columns:o}))}#Ae(e,t,n){this.#r||e.button!==0||this.#Re(e,o=>{let r=this.#q(o);r&&r!==t&&this.#J(t,r,n)})}#q(e){for(let t of e.composedPath())if(t instanceof HTMLTableRowElement)return t.dataset.rowId}rowMoves(e,t){let n=this.#a.activeView,o=n.groupBy?this.#a.groupsFor(n):[],r=o.find(d=>t===void 0?d.rows.some(p=>p.id===e):d.key===t),s=r?.rows??this.#a.rowsFor(n),a=s.findIndex(d=>d.id===e),l=[],c=n.type==="board";if(a>=0&&!ze(n).length)for(let d of[-1,1]){let p=s[a+d];p&&l.push({label:d<0?"Move up":"Move down",action:()=>c&&r?this.#P.moveCard(e,r.key,p.id,d<0,r.key):this.#J(e,p.id,r?.key)})}if(c&&r)for(let d of o)d!==r&&l.push({label:"→ "+(d.label||this.#e.t("No value")),action:()=>this.#P.moveCard(e,d.key,void 0,!1,r.key)});return l}#J(e,t,n){let o=this.#a.activeView;if(o.type==="table"&&o.groupBy){if(ze(o).length>0)return;let c=this.#a.groupsFor(o),d=n!==void 0?c.find(v=>v.key===n):c.find(v=>v.rows.some(C=>C.id===e));if(!d?.rows.some(v=>v.id===t))return;let p=[...d.rows],u=p.findIndex(v=>v.id===e),h=p.findIndex(v=>v.id===t);if(u<0||h<0||u===h)return;let[f]=p.splice(u,1);if(!f)return;p.splice(h,0,f);let b=vn(o.groupProperties??[],c.map(v=>v.key)),m=b.find(v=>v.key===d.key)?.manuallyCardSort??[],g=Qt(m,p.map(v=>v.id)),x=b.map(v=>v.key===d.key?{...v,manuallyCardSort:g}:v),w=this.#a.views.map(v=>v.id===o.id?{...v,groupProperties:x}:v);this.#e.commit({...this.#t,views:w});return}let r=[...this.#t.rows],s=r.findIndex(c=>c.id===e),a=r.findIndex(c=>c.id===t);if(s<0||a<0||s===a)return;let[l]=r.splice(s,1);l&&(r.splice(a,0,l),this.#e.commit({...this.#t,rows:r}))}#Xe(e,t){let n=Math.max(Pn,Math.min(Hn,Math.round(t))),o=this.#a.activeView,r=this.#a.views.map(s=>{let a=this.#a.viewColumns(s).map(l=>s.id===o.id&&l.id===e?{...l,width:n}:l);return{...s,columns:a}});this.#e.commit({...this.#t,columns:this.#t.columns.map(s=>s.id===e?{...s,width:n}:s),views:r,activeViewId:o.id})}duplicateColumn(e){if(this.#t.columns.length>=200)return;let t=this.#t.columns.find(c=>c.id===e);if(!t)return;let n=this.#t.columns.findIndex(c=>c.id===e),o=$e(`${t.name} copy`,t.type,t.options??[],t.data);if(t.formula&&(o.formula={...t.formula}),t.relation){let{syncedColumnId:c,...d}=t.relation;o.relation=d}let r=[...this.#t.columns];r.splice(n+1,0,o);let s=this.#t.rows.map(c=>{let d=c.cells[t.id];return d?{...c,cells:{...c.cells,[o.id]:ln(d)}}:c}),a=this.#a.activeView,l=this.#a.viewsWithColumn(o.id,e,!0,180,e);this.#e.commit({...this.#t,columns:r,rows:s,views:l,activeViewId:a.id})}#H(e=this.#a.activeView){if(!this.#A)return;let t=this.#t.rows.length,n=this.#a.rowsFor(e).length,{t:o}=this.#e,r=n===t?String(t):o("{shown} of {total}").replaceAll("{shown}",String(n)).replaceAll("{total}",String(t)),s=this.#t.columns.length,a=o(n===1&&t===1?"{count} row":"{count} rows",r),l=o(s===1?"{count} column":"{count} columns",s);this.#A.textContent=`${a} · ${l}`}#y(e,t){let n=this.#l.get(e);n?n.push(t):this.#l.set(e,[t])}currentCell(e,t){return this.#t.rows.find(n=>n.id===e)?.cells[t]}#B(e,t,n){let o=e.closest(".nb-db-group")?.dataset.group;this.#d={rowId:t,columnId:n,...o!==void 0?{groupKey:o}:{}}}#Pe(){let e=this.#x;if(!e)return;let t=this.#t.title??"";e.value!==t&&(e.value=t)}#j(){let e=this.#k,t=e!==null&&e.columns===this.#t.columns,n=e?new Map(e.rows.map(r=>[r.id,r])):null,o=e&&!t?new Map(e.columns.map(r=>[r.id,r])):null;for(let r of this.#t.rows){let s=n?.get(r.id);if(!(s===r&&t))for(let a of this.#t.columns){let l=r.cells[a.id];if(s&&(t?a:o?.get(a.id))===a&&s.cells[a.id]===l)continue;let c=this.#l.get(te(r.id,a.id));if(!c)continue;let d=a.type==="checkbox"?"":l?.text??"";for(let p of c){if(p.text&&_o(this,p.text,l,"grid"),p.input){let u=a.type==="number"&&!p.input.matches(":focus")?Re(d,a):d;p.input.value!==u&&(p.input.value=u)}p.button&&no(this,p.button,a,l,"grid"),p.progress&&a.type==="progress"&&wn(p.progress,d,a.name)}}}this.#Pe(),this.#P.syncValues(),this.#g(),this.#L.sync(),this.#H(this.#a.activeView),this.#k=this.#t}#g(){let e=this.#a.activeView,t=this.#a.columnStates(e),n=new Map,o=!1;for(let s of t)n.set(s.column.id,s),!s.hide&&s.stat&&(o=!0);if(!o){for(let s of this.element.querySelectorAll(".nb-db-table .nb-db-stat[data-stat-column]"))s.dataset.calculated!=="false"&&(s.dataset.calculated="false",s.textContent=this.#e.t("Calculate"));return}let r=null;for(let s of this.element.querySelectorAll(".nb-db-table")){let a=s.closest(".nb-db-group")?.dataset.group,l=null;for(let c of s.querySelectorAll(".nb-db-stat[data-stat-column]")){let d=c.dataset.statColumn,p=d?n.get(d):void 0;if(!p)continue;let u=p.stat;if(!u){c.dataset.calculated!=="false"&&(c.dataset.calculated="false",c.textContent=this.#e.t("Calculate"));continue}l||(a===void 0?l=this.#a.rowsFor(e):(r??=this.#a.groupsFor(e),l=r.find(h=>h.key===a)?.rows??[])),c.dataset.calculated="true",c.textContent=`${this.#e.t(An[u])}: ${Fn(l,p.column,u)}`}}}#ie(e,t,n){let o=y("td",`nb-db-cell nb-db-cell-${t.type}`);o.dataset.rowId=e.id,o.dataset.columnId=t.id;let r=e.cells[t.id],s=te(e.id,t.id),a={td:o};if(this.#r&&(o.tabIndex=0,o.onkeydown=l=>{l.key==="Tab"&&l.target===o&&this.#Ne(e.id,t.id,l.shiftKey?-1:1,l)}),t.type==="progress")this.#se(o,a,e,t,r,n);else{let l,c;if(t.type==="checkbox")l=a.button=Uo(this,e,t,n,"grid");else if(t.type==="number"||t.type==="date")l=a.input=Ko(this,e,t,n,"grid",d=>this.#B(d,e.id,t.id));else if(t.type==="text"||t.type==="url"){let d=jo(this,e,t,n,"grid");l=a.text=d,this.#r||d.addEventListener("focus",()=>this.#B(d,e.id,t.id),{signal:n})}else{let d=qo(this,e,t,n,"grid");l=a.button=d.button,c=d.open}(!a.text||!this.#r)&&l.addEventListener("keydown",d=>{if(c&&!(d.metaKey||d.ctrlKey||d.shiftKey)&&d.key==="Enter"){d.preventDefault(),c();return}this.#Ue(d,e.id,t.id,a.text?"text":t.type)},{signal:n}),o.append(l)}return this.#y(s,a),o}#se(e,t,n,o,r,s){let a=y("div","nb-db-progress");a.setAttribute("role","slider"),a.setAttribute("aria-valuemin","0"),a.setAttribute("aria-valuemax","100"),a.tabIndex=this.#r?-1:0,this.#r&&a.setAttribute("aria-disabled","true");let l=y("div","nb-db-progress-track");l.append(y("div","nb-db-progress-fill"));let c=y("span","nb-db-progress-label");if(a.append(l,c),wn(a,r?.text,o.name),a.addEventListener("focus",()=>{this.#B(a,n.id,o.id),this.#ee()},{signal:s}),this.#r)a.addEventListener("keydown",d=>this.#Ue(d,n.id,o.id,"progress"),{signal:s});else{let d=`db:${n.id}:${o.id}`;a.addEventListener("pointerdown",p=>{if(p.button!==0||p.shiftKey)return;p.preventDefault(),p.stopPropagation(),this.#u.size>0&&(this.#u.clear(),this.#X()),this.#z=!1,this.#c&&(this.#O(),this.#Z()),a.focus(),this.#B(a,n.id,o.id),this.#ee();let u=l.getBoundingClientRect(),h=m=>{let g=l.isConnected?l.getBoundingClientRect():u;return g.width<=0?null:Math.max(0,Math.min(100,Math.round((m-g.left)/g.width*100)))},f=h(p.clientX),b=f;f!==null&&wn(a,String(f),o.name),Ze(this.#m.signal,m=>{let g=h(m.clientX);g===null||g===b||(b=g,wn(a,String(g),o.name))},m=>{if(m.type==="pointercancel"){wn(a,this.currentCell(n.id,o.id)?.text,o.name);return}if(b===null)return;let g=String(b);(this.currentCell(n.id,o.id)?.text??"")!==g&&this.commitCell(n.id,o.id,{text:g},d)})},{signal:s}),a.addEventListener("keydown",p=>{let{key:u}=p,h;if(!p.metaKey&&!p.ctrlKey&&!p.altKey){if(u==="Backspace"||u==="Delete")h={};else if(u==="Home"||u==="End")h={text:u==="Home"?"0":"100"};else if(u==="ArrowRight"||u==="ArrowLeft"){let f=tt(this.currentCell(n.id,o.id)?.text)??0,b=p.shiftKey?1:5,m=f+(u==="ArrowRight"?b:-b);h={text:String(Math.max(0,Math.min(100,m)))}}}if(h){p.preventDefault(),p.stopPropagation(),this.commitCell(n.id,o.id,h,d);return}this.#Ue(p,n.id,o.id,"progress")},{signal:s})}e.append(a),t.progress=a}commitTextRuns(e,t,n,o){let s={...this.currentCell(e,t)??{}},a=F(n);a?s.text=a:delete s.text,n.some(l=>l.marks)?s.runs=Ge(n):delete s.runs,this.commitCell(e,t,s,o)}commitRowPage(e,t,n){let o=this.#t.rows.map(r=>{if(r.id!==e)return r;if(t.length===0){let{page:s,...a}=r;return a}return{...r,page:{content:Ge(t)}}});this.#e.commit({...this.#t,rows:o},n?{mergeKey:n}:void 0)}commitCell(e,t,n,o){if(this.#t.columns.find(s=>s.id===t)?.type==="formula")return;let r=this.#t.rows.map(s=>{if(s.id!==e)return s;let a=Ht(s);return!n.text&&!n.checked&&!n.values?.length&&!n.files?.length&&!n.people?.length&&!n.relations?.length?delete a[t]:a[t]=n,{...s,cells:a}});this.#e.commit({...this.#t,rows:r},o?{mergeKey:o}:void 0)}#ae(e=this.#t.columns[0]?.id??"",t){if(this.#r)return null;let n=Me(),o=this.#a.activeView,r=t!==void 0&&o.groupBy?this.#t.columns.find(s=>s.id===o.groupBy):void 0;return r&&(n.cells[r.id]=kn(r,void 0,t)),this.#D={rowId:n.id,columnId:e||this.#a.titleColumn()?.id||"",at:"start"},this.#e.commit({...this.#t,rows:[...this.#t.rows,n]}),n.id}#Je(){this.addColumnOfType("text")}addColumnOfType(e,t=!0){this.#r||this.#He(e,null,!1,t)}insertColumn(e,t){this.#He("text",e,t,!0)}#He(e,t,n,o){let r=$e(`Column ${this.#t.columns.length+1}`,e),s=[...this.#t.columns],a=t===null?-1:s.findIndex(l=>l.id===t);s.splice(a<0?s.length:n?a+1:a,0,r),this.#e.commit({...this.#t,columns:s,views:this.#a.viewsWithColumn(r.id,t,n),activeViewId:this.#a.activeView.id}),o&&queueMicrotask(()=>{let l=this.element.querySelector(`th[data-column-id="${CSS.escape(r.id)}"] .nb-db-col-head`);l&&this.#R.openColumnPopover(r.id,l)})}commitDeletedRows(e){let t=this.#t.views?qr(this.#t.views,e):void 0,n=this.#t.view?qr([this.#t.view],e)[0]:void 0;this.#e.commit({...this.#t,rows:this.#t.rows.filter(o=>!e.has(o.id)),...t?{views:t}:{},...n?{view:n}:{}})}deleteRow(e){this.commitDeletedRows(new Set([e])),this.#d?.rowId===e&&(this.#d=null)}insertRow(e,t){let n=Me(),o=e?this.#t.rows.findIndex(s=>s.id===e):-1,r=[...this.#t.rows];o<0?r.push(n):r.splice(t?o+1:o,0,n),this.#D={rowId:n.id,columnId:this.#t.columns[0]?.id??"",at:"start"},this.#e.commit({...this.#t,rows:r})}duplicateRow(e){let t=this.#t.rows.find(s=>s.id===e);if(!t)return;let n={id:Me().id,cells:Object.fromEntries(Object.entries(t.cells).map(([s,a])=>[s,ln(a)])),...t.page?{page:{content:Ge(t.page.content)}}:{}},o=this.#t.rows.findIndex(s=>s.id===e),r=[...this.#t.rows];r.splice(o+1,0,n),this.#D={rowId:n.id,columnId:this.#t.columns[0]?.id??"",at:"start"},this.#e.commit({...this.#t,rows:r})}#$e(e,t){return this.#t.columns.map(n=>{if(n.id!==e)return n;let o=t.type??n.type,r={id:n.id,name:t.name??n.name,type:o,...o==="formula"&&n.formula?{formula:n.formula}:{},...o==="relation"&&n.relation?{relation:n.relation}:{},...n.width?{width:n.width}:{},...t.data??n.data?{data:{...t.data??n.data}}:{}};if(o==="select"||o==="multi-select"){let s=t.options??n.options;s&&s.length>0&&(r.options=s)}return r})}deleteColumn(e){if(this.#t.columns.length<=1)return;let t=this.#t.columns.filter(r=>r.id!==e),n=Un(this.#t.rows,e),o={...this.#t,columns:t,rows:n,...this.#t.titleColumnId===e&&t[0]?{titleColumnId:t[0].id}:{}};this.#t.sort?.columnId===e&&delete o.sort,this.#t.views&&(o.views=this.#t.views.map(r=>Ur(r,e))),this.#t.view&&(o.view=Ur(this.#t.view,e)),this.#L.element?.querySelector(`[data-column-id="${CSS.escape(e)}"]`)&&this.#L.close(),this.#e.commit(o)}commitColumnFields(e,t,n,o,r){let s=this.#t.columns.find(d=>d.id===e),a=o.split(",").map(d=>d.trim()).filter(Boolean),l=this.#$e(e,{name:t.trim()||"Column",type:n,...(n==="select"||n==="multi-select")&&a.length>0?{options:a}:{}}),c={...this.#t,columns:r?r(l):l};if(s?.type==="image"&&n!=="image"){let d=p=>{if(p.coverColumnId!==e)return p;let{coverColumnId:u,...h}=p;return h};this.#t.views&&(c.views=this.#t.views.map(d)),this.#t.view&&(c.view=d(this.#t.view))}this.#e.commit(c)}#xe(){return this.navigationRows(this.#a.activeView)}#he(e=this.#a.activeView){return e.type==="table"&&e.groupBy?this.#a.groupsFor(e).flatMap(t=>t.collapsed||t.hidden?[]:t.rows):this.#a.rowsFor(e)}navigationRows(e=this.#a.activeView){let t=new Set,n=[];for(let o of this.#he(e))t.has(o.id)||(t.add(o.id),n.push(o));return n}#ze(e,t,n,o=!1){let r=this.#xe(),s=r.findIndex(l=>l.id===e);if(s<0)return;let a=r[s+n];if(!a){o&&!this.#r&&this.#ae(t);return}this.focusCell(a.id,t,n>0?"start":"end")}#Ne(e,t,n,o){let r=this.#xe(),s=this.#a.visibleColumns(),a=r.findIndex(p=>p.id===e),l=s.findIndex(p=>p.id===t);if(a<0||l<0)return;let c=a*s.length+l+n,d=r[Math.floor(c/s.length)];d?(o?.preventDefault(),this.focusCell(d.id,s[c%s.length].id,o||n<0?"end":"start")):o&&this.#e.leaveGrid(n<0)&&o.preventDefault()}#Ue(e,t,n,o){if(this.#C.isComposingKey(e,e.target instanceof HTMLElement?e.target:null))return;let r=e.metaKey||e.ctrlKey;if(Ae(e,c=>c?this.#e.redo():this.#e.undo()))return;if(r&&o==="text"){let c=Xt(e);if(c){e.preventDefault(),this.#C.toggleInlineTag(c);return}}if(r&&["b","i","u","e","k"].includes(e.key.toLowerCase())){e.preventDefault();return}let s=o==="text"?e.currentTarget:null;if(e.key==="Tab"){this.#Ne(t,n,e.shiftKey?-1:1,e);return}if(r&&e.key==="Enter"){e.preventDefault(),this.#L.open(t);return}if(e.key==="Enter"&&!e.shiftKey){e.preventDefault(),this.#ze(t,n,1,!0);return}if(e.key==="Escape"){e.preventDefault(),this.#R.closePopover(),this.#e.focusAfter();return}if(o==="date"||o==="number")return;let a=e.key==="ArrowDown"||e.key==="ArrowUp";if(!a&&!(s&&(e.key==="ArrowLeft"||e.key==="ArrowRight")))return;let l=e.key==="ArrowDown"||e.key==="ArrowRight"?1:-1;s&&!Ja(s,l>0?"end":"start")||(e.preventDefault(),a?this.#ze(t,n,l):this.#Ne(t,n,l))}#qe(e,t,n,o){if(this.#r||e.button!==0)return;let r=this.#d,s=t.closest(".nb-db-group")?.dataset.group;if(this.#d={rowId:n,columnId:o,...s!==void 0?{groupKey:s}:{}},this.#u.clear(),this.#X(),!e.shiftKey)this.#z=!1,this.#c&&(this.#O(),this.#Z());else{let c=r?.rowId??n,d=r?.columnId??o,p=r?.groupKey??s;this.#c={startRowId:c,startColumnId:d,endRowId:n,endColumnId:o,...p!==void 0?{groupKey:p}:{}},this.#z=!0,this.#Z(),e.preventDefault();return}let a={anchorRowId:n,anchorColumnId:o,moved:!1};this.#Q=a;let l=this.element.getRootNode();Ze(this.#m.signal,c=>{if(this.#Q!==a)return;let d=this.#Qe(c),p=d?.dataset.rowId,u=d?.dataset.columnId;!d||!p||!u||!a.moved&&p===a.anchorRowId&&u===a.anchorColumnId||(a.moved=!0,this.#c={startRowId:a.anchorRowId,startColumnId:a.anchorColumnId,endRowId:p,endColumnId:u,...s!==void 0?{groupKey:s}:{}},Te(l)?.removeAllRanges(),c.preventDefault(),this.#Z())},()=>{this.#Q===a&&(this.#Q=null,a.moved&&(this.#z=!0,window.setTimeout(()=>{this.#z=!1},0),this.#Z()))},()=>{this.#Q===a&&(this.#Q=null)})}#Qe(e){for(let t of e.composedPath())if(t instanceof HTMLElement&&t.classList.contains("nb-db-cell"))return t;return null}#Ee(){if(!this.#c)return null;let e=this.#a.activeView,t=this.#c.groupKey,n=t!==void 0?this.#a.groupsFor(e).find(c=>c.key===t)?.rows??[]:this.#he(e),o=this.#a.visibleColumns(e),r=n.findIndex(c=>c.id===this.#c?.startRowId),s=n.findIndex(c=>c.id===this.#c?.endRowId),a=o.findIndex(c=>c.id===this.#c?.startColumnId),l=o.findIndex(c=>c.id===this.#c?.endColumnId);return r<0||s<0||a<0||l<0?null:{rows:n,columns:o,startRow:Math.min(r,s),endRow:Math.max(r,s),startColumn:Math.min(a,l),endColumn:Math.max(a,l)}}#Z(){this.#s.clear();let e=this.#Ee();if(e)for(let t=e.startRow;t<=e.endRow;t+=1){let n=e.rows[t];if(n)for(let o=e.startColumn;o<=e.endColumn;o+=1){let r=e.columns[o];r&&this.#s.add(te(n.id,r.id))}}this.#ee()}#O(){this.#c=null,this.#s.clear(),this.#ee()}#ee(){let e=new Set;for(let o of this.#s){let r=this.#l.get(o);if(r)for(let s of r)e.add(s.td)}let t=new Set,n=this.#d;if(n){let o=this.#l.get(te(n.rowId,n.columnId));if(o)for(let r of o)(n.groupKey===void 0||r.td.closest(".nb-db-group")?.dataset.group===n.groupKey)&&t.add(r.td)}for(let o of this.#p)e.has(o)||(o.classList.remove("is-selected"),o.setAttribute("aria-selected","false"));for(let o of e)this.#p.has(o)||(o.classList.add("is-selected"),o.setAttribute("aria-selected","true"));for(let o of this.#M)t.has(o)||o.classList.remove("is-active");for(let o of t)this.#M.has(o)||o.classList.add("is-active");this.#p=e,this.#M=t,this.#Ke()}#Fe(){this.#T!==null&&(cancelAnimationFrame(this.#T),this.#T=null)}#Ze(){this.#T===null&&(this.#T=requestAnimationFrame(()=>{this.#T=null,this.#Ke()}))}#Ke(){let e=this.#ne;if(!e)return;let t=this.#d;if(!t||this.#c&&this.#c.startColumnId!==this.#c.endColumnId){e.dataset.visible="false";return}let n=this.#l.get(te(t.rowId,t.columnId))??[],r=(n.find(a=>t.groupKey===void 0?!0:a.td.closest(".nb-db-group")?.dataset.group===t.groupKey)??n[0])?.td;if(!r||!r.isConnected){e.dataset.visible="false";return}let s=r.getBoundingClientRect();e.style.left=`${Math.round(s.right-1)}px`,e.style.top=`${Math.round(s.bottom-1)}px`,e.dataset.visible="true"}#je(){if(this.#r)return;let e=this.#d;if(!e)return;let t=this.#a.activeView,n=this.#he(t),o=n.findIndex(d=>d.id===e.rowId),r=this.#t.columns.find(d=>d.id===e.columnId);if(o<0||!r)return;let s=n[o];if(!s)return;let a=e.groupKey,l=this.#c,c=!1;Ze(this.#m.signal,d=>{let p=this.#Qe(d);if(!p||p.dataset.columnId!==e.columnId)return;let u=p.dataset.rowId,h=n.findIndex(x=>x.id===u);if(h<0)return;c=!0;let f=Math.min(o,h),b=Math.max(o,h),m=n[f],g=n[b];!m||!g||(this.#c={startRowId:m.id,startColumnId:e.columnId,endRowId:g.id,endColumnId:e.columnId,...a!==void 0?{groupKey:a}:{}},this.#Z())},d=>{if(!c)return;if(d.type==="pointercancel"){this.#c=l,this.#Z();return}let p=this.#Ee();if(!p)return;let u=s.cells[r.id],h=new Map;for(let f=p.startRow;f<=p.endRow;f+=1){let b=p.rows[f];if(!b||b.id===e.rowId)continue;let m=Ht(b);u?m[r.id]=ln(u):delete m[r.id],h.set(b.id,{...b,cells:m})}h.size>0&&this.#e.commit({...this.#t,rows:this.#t.rows.map(f=>h.get(f.id)??f)})})}#_e(){let e=this.#Ee();if(!e)return"";let t=[];for(let n=e.startRow;n<=e.endRow;n+=1){let o=e.rows[n];if(!o)continue;let r=[];for(let s=e.startColumn;s<=e.endColumn;s+=1){let a=e.columns[s];a&&r.push(It(be(o.cells[a.id],a.type)))}t.push(r.join("	"))}return t.join(`
`)}#et(){let e=this.#Ee();if(!e)return;let{rows:t,columns:n,startRow:o,endRow:r,startColumn:s,endColumn:a}=e,l=new Set(t.slice(o,r+1).map(d=>d.id)),c=n.slice(s,a+1).filter(d=>d.type!=="formula");this.#e.commit({...this.#t,rows:this.#t.rows.map(d=>{if(!l.has(d.id))return d;let p=Ht(d);for(let u of c)u.type==="checkbox"?p[u.id]={...p[u.id],checked:!1}:delete p[u.id];return{...d,cells:p}})}),c[0]&&(this.#D={rowId:t[o].id,columnId:c[0].id,at:"start"}),this.#O()}#at(e,t,n,o){let r=this.#a.activeView,s=o!==void 0?this.#a.groupsFor(r).find(w=>w.key===o):void 0,a=s?s.rows:this.#he(r),l=s&&r.groupBy?this.#t.columns.find(w=>w.id===r.groupBy):void 0,c=this.#a.visibleColumns(r),d=a.findIndex(w=>w.id===e),p=c.findIndex(w=>w.id===t);if(d<0||p<0)return;let u=[...c],h=Math.max(0,...n.map(w=>w.length));for(;u.length<p+h;)u.push($e(`Column ${u.length+1}`));let f=u.slice(c.length),b=new Map(this.#t.rows.map(w=>[w.id,w])),m=[],g=null,x=null;n.forEach((w,v)=>{let C=a[d+v];if(!C){if(C=Me(),s&&l){let E=Ht(C),T=kn(l,void 0,s.key);Object.keys(T).length>0&&(E[l.id]=T),C={...C,cells:E}}m.push(C)}let D=b.get(C.id)??C,k=Ht(D);w.forEach((E,T)=>{let M=u[p+T];if(!M)return;let A=k[M.id];if(M.type==="checkbox"){let N=/^(true|1|yes|✓)$/iu.test(E.trim());k[M.id]={...A??{},checked:N}}else if(M.type==="multi-select"){let N=E.split(/[,;]/u).map(V=>V.trim()).filter(Boolean);N.length>0?k[M.id]={...A??{},values:N}:delete k[M.id]}else if(M.type==="progress"){let N=tt(E);N!==null?k[M.id]=et(A,String(N)):delete k[M.id]}else if(M.type==="image"){let N=ce(E);N?k[M.id]=et(A,N):delete k[M.id]}else{if(M.type==="formula")return;M.type==="files"||M.type==="people"||M.type==="relation"||(E?k[M.id]=et(A,E):delete k[M.id])}g||(g=C.id,x=M.id)}),b.set(C.id,{...D,cells:k})}),this.#e.commit({...this.#t,columns:[...this.#t.columns,...f],rows:[...this.#t.rows.map(w=>b.get(w.id)??w),...m.map(w=>b.get(w.id)??w)]}),g&&x&&(this.#D={rowId:g,columnId:x,at:"start"}),this.#O()}#Ie=e=>{this.#z&&(this.#z=!1,e.preventDefault(),e.stopPropagation(),e.stopImmediatePropagation())};#tt=e=>{if(this.#r)return;let t=e.target;if(t===this.element&&Ae(e,s=>this.history(s),!0))return;let n=t instanceof HTMLInputElement||t instanceof HTMLTextAreaElement||t instanceof HTMLElement&&(t.matches('[contenteditable="true"]')||t.matches('.nb-db-progress[role="slider"]')||!!t.closest('.nb-db-text[contenteditable="true"]')),o=t instanceof HTMLElement&&!!t.closest(".nb-db-cell"),r=(e.key==="Delete"||e.key==="Backspace")&&!e.metaKey&&!e.ctrlKey&&this.#u.size===0&&this.#c!==null&&this.#s.size>1&&(!n||o);if(!(n&&!r)){if(!n&&this.#u.size>0){if(e.key==="Escape"){e.preventDefault(),this.#u.clear(),this.#X();return}if(e.key==="Delete"||e.key==="Backspace"){e.preventDefault(),this.#me();return}}r&&(e.preventDefault(),this.#et())}};#Ge(){if(this.#u.size===0)return"";let e=this.#a.activeView,t=this.#a.visibleColumns(e);return this.#K().map(n=>t.map(o=>It(be(n.cells[o.id],o.type))).join("	")).join(`
`)}#Me(){return JSON.stringify({columns:this.#t.columns.map(e=>({id:e.id,name:e.name,type:e.type,relation:e.relation})),rows:this.#K().map(e=>({cells:e.cells,...e.page?{page:e.page}:{}}))})}#Oe(e,t){return e?.closest(t)?!0:(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement)&&!e.closest(".nb-db-cell")}#nt(e,t){e.clipboardData?.setData("text/plain",t),e.clipboardData?.setData($r,this.#Me()),e.preventDefault()}#ot=e=>{let t=e.target;if(this.#Oe(t,".nb-db-popover, .nb-db-detail"))return;let n=this.#Ge();if(n){this.#nt(e,n);return}let o=this.#s.size>1?this.#_e():"";o&&(e.clipboardData?.setData("text/plain",o),e.preventDefault())};#lt=e=>{if(this.#r)return;let t=e.target;if(this.#Oe(t,".nb-db-popover, .nb-db-detail"))return;let n=this.#Ge();if(n){this.#nt(e,n),this.#me();return}if(this.#s.size<=1)return;let o=this.#_e();o&&(e.clipboardData?.setData("text/plain",o),e.preventDefault(),this.#et())};#it=e=>{if(this.#r)return;let t=e.target;if(this.#Oe(t,".nb-db-popover, .nb-db-card-title"))return;let n=e.clipboardData?.getData($r)??"";if(n)try{let u=JSON.parse(n),h=Array.isArray(u.columns)?u.columns:[],f=new Map;if(h.length>0){let g=new Set;for(let x of h){if(!x||typeof x.id!="string")continue;let w=typeof x.name=="string"?x.name:"",v=typeof x.type=="string"?x.type:"",C=this.#t.columns.find(D=>D.id===x.id&&!g.has(D.id))??this.#t.columns.find(D=>D.name===w&&(!v||D.type===v)&&!g.has(D.id))??this.#t.columns.find(D=>D.name===w&&!g.has(D.id));C?.type==="relation"&&(!x.relation||x.relation.databaseId!==C.relation?.databaseId||x.relation.pageId!==C.relation?.pageId)||C&&(g.add(C.id),f.set(x.id,{id:C.id,sourceType:v||C.type,targetType:C.type}))}}else for(let g of this.#t.columns)f.set(g.id,{id:g.id,sourceType:g.type,targetType:g.type});let m=(Array.isArray(u.rows)?u.rows:[]).map(g=>{let x=Object.create(null);for(let[v,C]of Object.entries(g.cells??{})){let D=f.get(v);if(!D||!C||typeof C!="object"||Array.isArray(C))continue;let k=D.sourceType===D.targetType?ln(C):ol(C,D.sourceType,D.targetType);k&&(x[D.id]=k)}let w=Array.isArray(g.page?.content)?nt(g.page.content):[];return{id:q("r"),cells:x,...w.length>0?{page:{content:w}}:{}}});if(m.length>0&&f.size>0){e.preventDefault(),e.stopPropagation();let x=t?.closest(".nb-db-cell[data-row-id]")?.dataset.rowId??this.#d?.rowId,w=x?this.#t.rows.findIndex(C=>C.id===x):-1,v=[...this.#t.rows];v.splice(w<0?v.length:w+1,0,...m),this.#e.commit({...this.#t,rows:v});return}}catch{}let o=e.clipboardData?.getData("text/plain")??"";if(!o||!(o.includes("	")||o.includes(`
`))&&this.#s.size<=1)return;let s=Wo(o);if(s.length===0)return;let a=t?.closest(".nb-db-cell[data-row-id][data-column-id]"),l=this.#Ee(),c=l?.rows[l.startRow]?.id??a?.dataset.rowId??this.#d?.rowId,d=l?.columns[l.startColumn]?.id??a?.dataset.columnId??this.#d?.columnId;if(!c||!d)return;let p=a?.closest(".nb-db-group")?.dataset.group;e.preventDefault(),e.stopPropagation(),this.#at(c,d,s,p)}};J();ee();var jr=120,Vc=60,$c=240,zc=tn.map(i=>({name:i.charAt(0).toUpperCase()+i.slice(1),color:Sn[i]}));function Uc(i,e){if(i.replaceChildren(),!e)return;e.split(`
`).forEach((n,o)=>{o>0&&i.append(document.createElement("br")),n&&i.append(document.createTextNode(n))}),e.endsWith(`
`)&&i.append(document.createElement("br"))}function qc(i=!1){let e=y("span",i?"nb-table-dots nb-table-dots-vertical":"nb-table-dots");e.setAttribute("aria-hidden","true");for(let t=0;t<3;t+=1)e.append(document.createElement("i"));return e}function sl(i,e,t){return{rows:i==="column"?0:Math.max(1,Math.round(Math.abs(t)/39)),columns:i==="row"?0:Math.max(1,Math.round(Math.abs(e)/jr))}}var Zo=class{element;#e;#n;#o;#i=new AbortController;#t=new AbortController;#r;#h=new Map;#l=new Map;#d=new Map;#c=new Map;#s=new Map;#u=new Set;#p=new Set;#M=null;#k=null;#D=null;#b=null;#x=[];#A=null;#V="";#w=null;#m=null;#E=null;#I=null;#N=null;#F=null;#S=null;#v=null;#Q=!1;#ne=!1;#T=!1;#te=null;constructor(e,t){this.#e=e,this.#n=t,this.#o=e.readonly,this.element=y("div","nb-table"),this.element.contentEditable="false",this.element.dataset.readonly=String(this.#o),this.#r=new Cn({t:e.t,rootElement:this.element,isReadonly:()=>this.#o,getSignal:()=>this.#t.signal,richTextSelector:".nb-table-cell",resolvePage:o=>this.#e.resolvePage?.(o)??null});let n=this.element.ownerDocument;n.addEventListener("selectionchange",()=>this.#r.handleSelectionChange(),{signal:this.#i.signal}),n.defaultView?.addEventListener("scroll",this.#r.hideToolbar,{capture:!0,passive:!0,signal:this.#i.signal}),this.element.addEventListener("mouseleave",()=>{this.#w=null,this.#m=null,this.#U()}),this.element.addEventListener("copy",this.#fe,!0),this.element.addEventListener("cut",this.#be,!0),this.element.addEventListener("paste",this.#pe,!0),this.element.addEventListener("click",this.#ce,!0),this.element.addEventListener("contextmenu",this.#Re,{signal:this.#i.signal}),this.render()}update(e){e!==this.#n&&(this.#n=e,this.#f()!==this.#V?this.render():(this.#_(),this.#C()))}setReadonly(e){e!==this.#o&&(this.#o=e,this.render())}focusFirstCell(){let e=this.#n.rows[0],t=this.#n.columns[0];e&&t&&this.focusCell(e.id,t.id,"start")}focusCell(e,t,n="end"){let o=this.#l.get(te(e,t))?.querySelector(".nb-table-cell");o&&(this.#L(),o.focus(),Ee(o,n))}#z(){this.#h.clear(),this.#l.clear(),this.#d.clear(),this.#c.clear(),this.#s.clear(),this.#u.clear(),this.#p.clear(),this.#M=null,this.#k=null,this.#D=null}destroy(){this.#i.abort(),this.#t.abort(),this.#r.destroy(),this.#q(),this.#ge(),this.#z(),this.#b=null,this.element.remove()}#f(){return JSON.stringify({spans:ft(this.#n).spans,readonly:this.#o,columns:this.#n.columns.map(e=>[e.id,e.width??null,e.backgroundColor??null]),rows:this.#n.rows.map(e=>[e.id,e.backgroundColor??null])})}#$(e,t){t?.runs&&t.runs.length>0?(e.dataset.runs=Ke(t.runs),Je(e,t.runs,this.#e.resolvePage)):(e.dataset.runs="",Uc(e,t?.text??""))}render(){this.#t.abort(),this.#t=new AbortController,this.#r.clearPendingMarks(),this.#r.resetToolbar(),this.#q();let e=this.element.getRootNode().activeElement,t=e instanceof HTMLButtonElement&&this.element.contains(e)?e.dataset:void 0;this.#z(),this.#x=[],this.#F=null,this.#S=null,this.#V=this.#f(),this.element.dataset.readonly=String(this.#o),this.element.replaceChildren();let n=y("div","nb-table-scroll"),o=y("div","nb-table-canvas"),r=y("table","nb-table-grid"),s=document.createElement("colgroup");for(let u of this.#n.columns){let h=document.createElement("col");h.dataset.columnId=u.id,h.style.width=`${u.width??jr}px`,this.#x.push(h),s.append(h)}r.append(s);let a=document.createElement("tbody"),l={row:new Map,column:new Map};this.#n.rows.forEach((u,h)=>{let f=document.createElement("tr");f.dataset.rowId=u.id;for(let[b,m]of this.#n.columns.entries()){let g=Pe(this.#n,h,b);if(g&&(g.rowStart!==h||g.columnStart!==b)){let k=te(this.#n.rows[g.rowStart].id,this.#n.columns[g.columnStart].id);this.#l.set(te(u.id,m.id),this.#l.get(k));continue}let x=y("td","nb-table-cell-wrap");g&&(x.rowSpan=g.rowEnd-h+1,x.colSpan=g.columnEnd-b+1),x.dataset.rowId=u.id,x.dataset.columnId=m.id,x.setAttribute("aria-selected","false");let w=m.backgroundColor??u.backgroundColor;w&&(x.dataset.background="true",x.style.setProperty("--nb-cell-bg",w));let v=y("div","nb-table-cell");v.contentEditable=this.#o?"false":"true",v.tabIndex=h||b?-1:0,v.spellcheck=!1,v.dataset.rowId=u.id,v.dataset.columnId=m.id,v.dataset.multiline="true",v.dataset.richText="true",v.setAttribute("role","textbox"),v.setAttribute("aria-label",this.#e.t("Row {row}, column {column}").replaceAll("{row}",String(h+1)).replaceAll("{column}",String(b+1))),this.#$(v,u.cells[m.id]),this.#o||(this.#r.attachRichTextHandlers(v,this.#t.signal),this.#r.attachCompositionHandlers(v,()=>this.#ke(u.id,m.id,v),this.#t.signal,!0)),x.append(v);let C=(k,E,T,M,A,N)=>{let V=R(`nb-table-${k}-handle`,{ariaLabel:T});if(V.dataset[`${k}Id`]=E,V.dataset.visible="false",V.dataset.active="false",V.append(qc(M)),M||Mo(V,".nb-table-column-handle",I=>{let L=this.#n.columns[A]?.width??jr;this.#e.commit(mo(this.#n,E,L+I))}),(M?x.rowSpan:x.colSpan)>1){let I=()=>{let L=M?a.rows[A]:this.#x[A];if(!L)return;let P=x.getBoundingClientRect(),$=L.getBoundingClientRect();M?V.style.top=`${$.top-P.top+$.height/2}px`:V.style.left=`${$.left-P.left+$.width/2}px`};l[k].set(E,I),V.addEventListener("focus",I,{signal:this.#t.signal})}return V.addEventListener("pointerdown",I=>this.#Ve(I,k,E),{signal:this.#t.signal}),V.addEventListener("click",I=>{if(I.preventDefault(),I.stopPropagation(),this.#T){this.#T=!1;return}this.#ye(k,E,V)},{signal:this.#t.signal}),N.set(E,V),V};if(!this.#o&&h===0)for(let k=b;k<=(g?.columnEnd??b);k++){let E=this.#n.columns[k].id;x.append(C("column",E,this.#e.t("Column {count} actions",k+1),!1,k,this.#s))}if(!this.#o&&b===0)for(let k=h;k<=(g?.rowEnd??h);k++){let E=this.#n.rows[k].id;x.append(C("row",E,this.#e.t("Row {count} actions",k+1),!0,k,this.#c))}this.#J(x,this.#n.columns[g?.columnEnd??b].id),f.append(x);let D=te(u.id,m.id);this.#h.set(D,v),this.#l.set(D,x)}a.append(f)});let c=(u,h)=>{a.addEventListener(u,f=>{let b=f.target instanceof Element?f.target.closest(".nb-table-cell"):null;if(!b)return;let{rowId:m,columnId:g}=b.dataset;m&&g&&h(f,m,g,b)},{signal:this.#t.signal})};c("input",(u,h,f,b)=>{this.#r.isComposing(b)||u.isComposing||(this.#L(),this.#ke(h,f,b))}),c("focusin",(u,h,f)=>{this.#v={rowId:h,columnId:f}}),c("pointerdown",(u,h,f)=>this.#R(u,h,f)),c("keydown",(u,h,f)=>this.#Y(u,h,f)),a.addEventListener("mousemove",u=>{let h=u.target.closest("td");if(!h)return;let{rowId:f,columnId:b}=h.dataset;if(h.colSpan>1||h.rowSpan>1){let m=(w,v,C)=>{let D=0,k=w.length-1;for(;D<k;){let E=Math.floor((D+k)/2),T=w[E].getBoundingClientRect();v>=(C?T.right:T.bottom)?D=E+1:k=E}return w[D]},g=m(this.#x,u.clientX,!0),x=m(a.rows,u.clientY,!1);b=g.dataset.columnId,f=x.dataset.rowId}!f||!b||this.#w===f&&this.#m===b||(l.row.get(f)?.(),l.column.get(b)?.(),this.#w=f,this.#m=b,this.#U())},{signal:this.#t.signal}),r.append(a),o.append(r);let d=y("div","nb-table-selection");d.dataset.visible="false",o.append(d),this.#F=d;let p=y("div","nb-table-drop-line");if(p.dataset.visible="false",o.append(p),this.#S=p,window.addEventListener("resize",()=>this.#C(),{signal:this.#t.signal}),!this.#o){let u=(m,g,x,w)=>{let v=R(m,{icon:"plus",ariaLabel:g});return v.addEventListener("pointerdown",C=>this.#Ce(C,x),{signal:this.#t.signal}),v.addEventListener("click",C=>{if(C.preventDefault(),C.stopPropagation(),this.#ne){this.#ne=!1;return}w()},{signal:this.#t.signal}),v},h=u("nb-table-add-column",this.#e.t("Add column"),"column",()=>this.#W(0,1)),f=u("nb-table-add-row",this.#e.t("Add row"),"row",()=>this.#W(1,0)),b=u("nb-table-add-corner",this.#e.t("Add row and column"),"corner",()=>this.#W(1,1,!0));this.#M=h,this.#k=f,this.#D=b,o.append(h,f,b)}n.append(o),this.element.append(n),this.#b=this.#n,this.#U(),this.#C(),t?.rowId?(this.#c.get(t.rowId)??this.#c.values().next().value)?.focus():t?.columnId&&(this.#s.get(t.columnId)??this.#s.values().next().value)?.focus()}#_(){let e=this.element.getRootNode(),t=this.#b,n=t?new Map(t.rows.map(o=>[o.id,o])):null;for(let o of this.#n.rows){let r=n?.get(o.id);if(r!==o)for(let s of this.#n.columns){let a=o.cells[s.id];if(r&&r.cells[s.id]===a)continue;let l=this.#h.get(te(o.id,s.id));if(!l||this.#r.isComposing(l))continue;let c=a?.runs&&a.runs.length>0?Ke(a.runs):"",d=a?.text??(a?.runs?F(a.runs):""),p=l.dataset.runs??"",u=F(ct(l));if(p===c&&u===d)continue;let h=e.activeElement===l,f=h?ye(l):null;if(this.#$(l,a),h){let b=a?.runs?S(a.runs):d.length;f?De(l,Math.min(f.start,b),Math.min(f.end,b)):Ee(l,"end")}}}this.#b=this.#n}#U(){let e=(s,a,l,c,d)=>{let p=new Set;if(l){let u=a.get(l);u&&p.add(u)}if(c){let u=a.get(c);u&&p.add(u)}for(let u of s)p.has(u)||(u.dataset.visible="false",u.dataset.active="false");for(let u of p)u.dataset.visible="true",u.dataset.active=String(c!==null&&u.dataset[d]===c);return p};this.#u=e(this.#u,this.#c,this.#w,this.#E?.type==="row"?this.#E.id:null,"rowId"),this.#p=e(this.#p,this.#s,this.#m,this.#E?.type==="column"?this.#E.id:null,"columnId");let t=this.#n.rows[this.#n.rows.length-1],n=this.#n.columns[this.#n.columns.length-1],o=!!(t&&this.#w===t.id),r=!!(n&&this.#m===n.id);this.#M&&(this.#M.dataset.visible=String(r)),this.#k&&(this.#k.dataset.visible=String(o)),this.#D&&(this.#D.dataset.visible=String(o&&r))}#G(){let e=this.#I;if(!e)return null;let t=this.#n.rows.findIndex(s=>s.id===e.anchorRowId),n=this.#n.columns.findIndex(s=>s.id===e.anchorColumnId),o=this.#n.rows.findIndex(s=>s.id===e.focusRowId),r=this.#n.columns.findIndex(s=>s.id===e.focusColumnId);return t<0||n<0||o<0||r<0?(this.#I=null,null):co(this.#n,{rowStart:Math.min(t,o),rowEnd:Math.max(t,o),columnStart:Math.min(n,r),columnEnd:Math.max(n,r)})}#C(){let e=this.#G(),t=new Map,n=(o,r)=>{o&&t.set(o,(t.get(o)??0)|r)};if(this.#E?.type==="row")for(let o of this.#n.columns)n(this.#l.get(te(this.#E.id,o.id)),1);else if(this.#E?.type==="column")for(let o of this.#n.rows)n(this.#l.get(te(o.id,this.#E.id)),2);if(e)for(let o=e.rowStart;o<=e.rowEnd;o+=1){let r=this.#n.rows[o];if(r)for(let s=e.columnStart;s<=e.columnEnd;s+=1){let a=this.#n.columns[s];a&&n(this.#l.get(te(r.id,a.id)),4)}}for(let[o]of this.#d)t.has(o)||(o.classList.remove("is-row-selected","is-column-selected","is-area-selected"),o.setAttribute("aria-selected","false"));for(let[o,r]of t)this.#d.get(o)!==r&&(o.classList.toggle("is-row-selected",(r&1)!==0),o.classList.toggle("is-column-selected",(r&2)!==0),o.classList.toggle("is-area-selected",(r&4)!==0),o.setAttribute("aria-selected","true"));this.#d=t,this.#P(e)}#P(e){let t=this.#F;if(!t)return;if(!e){t.dataset.visible="false";return}let n=this.#n.rows[e.rowStart],o=this.#n.rows[e.rowEnd],r=this.#n.columns[e.columnStart],s=this.#n.columns[e.columnEnd];if(!n||!o||!r||!s){t.dataset.visible="false";return}let a=this.#l.get(te(n.id,r.id)),l=this.#l.get(te(o.id,s.id)),c=t.parentElement;if(!a||!l||!c){t.dataset.visible="false";return}let d=c.getBoundingClientRect(),p=a.getBoundingClientRect(),u=l.getBoundingClientRect(),h=Math.min(p.left,u.left)-d.left,f=Math.min(p.top,u.top)-d.top,b=Math.max(p.right,u.right)-d.left,m=Math.max(p.bottom,u.bottom)-d.top;t.style.left=`${h}px`,t.style.top=`${f}px`,t.style.width=`${Math.max(0,b-h)}px`,t.style.height=`${Math.max(0,m-f)}px`,t.dataset.visible="true"}#L(){this.#I&&(this.#I=null,this.#C())}#R(e,t,n){if(this.#o||e.button!==0||!e.isPrimary)return;if(e.shiftKey&&this.#v){e.preventDefault(),this.#I={anchorRowId:this.#I?.anchorRowId??this.#v.rowId,anchorColumnId:this.#I?.anchorColumnId??this.#v.columnId,focusRowId:t,focusColumnId:n},this.#C();return}this.#L();let o={anchorRowId:t,anchorColumnId:n,moved:!1};this.#N=o;let r=this.element.getRootNode();Ze(this.#t.signal,s=>{if(this.#N!==o)return;let a=this.#oe(s);if(!a)return;let l=a.dataset.rowId,c=a.dataset.columnId;!l||!c||!o.moved&&l===o.anchorRowId&&c===o.anchorColumnId||(o.moved=!0,this.element.classList.add("is-selecting"),this.#I={anchorRowId:o.anchorRowId,anchorColumnId:o.anchorColumnId,focusRowId:l,focusColumnId:c},Te(r)?.removeAllRanges(),s.preventDefault(),this.#C())},()=>{this.#N===o&&(this.#N=null,this.element.classList.remove("is-selecting"),o.moved?(this.#Q=!0,window.setTimeout(()=>{this.#Q=!1},0)):this.#I=null,this.#C(),o.moved&&this.#le())},()=>{this.#N===o&&(this.#N=null),this.element.classList.remove("is-selecting")})}#oe(e){for(let t of e.composedPath())if(t instanceof HTMLElement&&t.classList.contains("nb-table-cell"))return t;return null}#le(){let e=this.#v;if(!e)return;let t=this.#h.get(te(e.rowId,e.columnId));t&&(t.focus(),Ee(t,"end"))}#a(e){let t=this.#v,n=t?this.#n.rows.findIndex(l=>l.id===t.rowId):-1,o=t?this.#n.columns.findIndex(l=>l.id===t.columnId):-1;if(e?this.#e.redo():this.#e.undo(),!this.element.isConnected){this.#e.focusAfterHistory();return}let r=this.element.getRootNode(),s=t?this.#h.get(te(t.rowId,t.columnId)):void 0;if(s&&r.activeElement===s)return;let a=()=>this.#ve(t,n,o);a(),requestAnimationFrame(a)}#ve(e,t,n){if(this.#n.rows.length===0||this.#n.columns.length===0)return;let o=e&&this.#n.rows.find(s=>s.id===e.rowId)||this.#n.rows[Math.min(Math.max(t,0),this.#n.rows.length-1)],r=e&&this.#n.columns.find(s=>s.id===e.columnId)||this.#n.columns[Math.min(Math.max(n,0),this.#n.columns.length-1)];o&&r&&this.focusCell(o.id,r.id,"end")}#ce=e=>{this.#Q&&(this.#Q=!1,e.preventDefault(),e.stopPropagation(),e.stopImmediatePropagation())};#de(){let e=this.#G();if(!e)return null;let t=[];for(let n=e.rowStart;n<=e.rowEnd;n+=1){let o=this.#n.rows[n];if(!o)continue;let r=[];for(let s=e.columnStart;s<=e.columnEnd;s+=1){let a=this.#n.columns[s];a&&r.push(It(go(o,a.id)))}t.push(r.join("	"))}return t.join(`
`)}#we(){let e=this.#G();if(!e)return;this.#I=null;let t=cn(this.#n,e);t!==this.#n&&this.#e.commit(t),this.#C()}#ue(e,t){let n=this.#G(),o=this.#n.columns.slice(n.columnStart,n.columnEnd+1),r=this.#n.rows.slice(n.rowStart,n.rowEnd+1);e.clipboardData?.setData("text/plain",t),e.clipboardData?.setData("text/html",At([H("table",{props:{table:{rows:r,columns:o}}})]))}#fe=e=>{if(this.#o)return;let t=this.#de();t!==null&&(this.#ue(e,t),e.preventDefault())};#be=e=>{if(this.#o)return;let t=this.#de();t!==null&&(this.#ue(e,t),e.preventDefault(),this.#we())};#pe=e=>{if(this.#o)return;let t=this.#G();if(!t){let h=this.#oe(e);if(!h)return;let f=e.clipboardData?.getData("text/plain")??"";if(!f)return;e.preventDefault(),e.stopPropagation(),this.#r.pasteIntoRichText(h,f.replace(/\r\n?/gu,`
`));return}let n=e.clipboardData?.getData("text/plain")??"";if(!n)return;let o=Wo(n);if(o.length===0)return;e.preventDefault(),e.stopPropagation();let r=this.#n,s=o.reduce((h,f)=>Math.max(h,f.length),0),a=t.columnStart+s;for(;r.columns.length<a;){let h=r.columns[r.columns.length-1],f=$n(r,h?.id??null);if(!f.columnId)break;r=f.data}let l=t.rowStart+o.length;for(;r.rows.length<l;){let h=r.rows[r.rows.length-1],f=Vn(r,h?.id??null);if(!f.rowId)break;r=f.data}r=Ai(r,t.rowStart,t.columnStart,o);let c=r.rows[Math.min(l,r.rows.length)-1],d=r.columns[Math.min(a,r.columns.length)-1],p=r.rows[t.rowStart],u=r.columns[t.columnStart];!p||!u||(this.#I={anchorRowId:p.id,anchorColumnId:u.id,focusRowId:c?.id??p.id,focusColumnId:d?.id??u.id},this.#e.commit(r),this.#C(),requestAnimationFrame(()=>{let h=this.#h.get(te(p.id,u.id));h&&(h.focus(),Ee(h,"end"))}))};#ke(e,t,n){let o=ct(n),r=Pi(this.#n,e,t,o),s=r.rows.find(a=>a.id===e)?.cells[t];n.dataset.runs=s?.runs&&s.runs.length>0?Ke(s.runs):"",r!==this.#n&&this.#e.commit(r,{mergeKey:`tb:${e}:${t}`})}#Ce(e,t){if(this.#o||e.button!==0)return;let n=e.clientX,o=e.clientY;Ze(this.#t.signal,r=>{this.#Le(r.clientX,r.clientY,t,n,o)},r=>{if(this.#ge(),r.type==="pointercancel")return;let s=r.clientX-n,a=r.clientY-o;if(Math.abs(s)<6&&Math.abs(a)<6)return;this.#ne=!0,window.setTimeout(()=>{this.#ne=!1},0);let{rows:l,columns:c}=sl(t,s,a);this.#W(l,c)},()=>this.#ge())}#Le(e,t,n,o,r){let s=this.#te;s||(s=y("div","nb-table-add-tip"),this.element.getRootNode().append(s),this.#te=s);let{rows:a,columns:l}=sl(n,e-o,t-r),{t:c}=this.#e;s.textContent=[a&&"+"+c(a===1?"{count} row":"{count} rows",a),l&&"+"+c(l===1?"{count} column":"{count} columns",l)].filter(Boolean).join(", "),s.style.left=`${e+14}px`,s.style.top=`${t+14}px`}#ge(){this.#te?.remove(),this.#te=null}#W(e,t,n=!1){let o=this.#n,r="",s="";for(let l=0;l<e;l++){let c=Vn(o);if(r=c.rowId,!r)break;o=c.data}for(let l=0;l<t;l++){let c=$n(o);if(s=c.columnId,!s)break;o=c.data}if(o===this.#n||(this.#e.commit(o),!r&&!s))return;let a=n?o.columns.at(-1):o.columns[0];requestAnimationFrame(()=>this.focusCell(r||o.rows[0]?.id||"",s||a?.id||"","start"))}#re(e,t){if(this.#o)return;let n=this.#n.columns.findIndex(c=>c.id===t),o=this.#x[n];if(!o)return;e.preventDefault(),e.stopPropagation();let r=e.clientX,s=o.getBoundingClientRect().width,a=o.style.width,l=()=>{o.style.width=a,this.#C()};Ze(this.#t.signal,c=>{let d=Math.max(Vc,Math.min($c,Math.round(s+c.clientX-r)));o.style.width=`${d}px`,this.#C()},c=>{if(c.type==="pointercancel"){l();return}let d=Number.parseFloat(o.style.width);Number.isFinite(d)&&this.#e.commit(mo(this.#n,t,d))},l)}#Te(e,t,n,o){if(this.#o||e.button!==0||!e.isPrimary)return;e.stopPropagation();let r=e.clientX,s=e.clientY,a=!1,l=!1,c=()=>{this.element.classList.remove("is-reordering");for(let d of this.element.querySelectorAll(".is-drag-source"))d.classList.remove("is-drag-source");this.#S&&(this.#S.dataset.visible="false")};Ze(this.#t.signal,d=>{if(!a){if(Math.hypot(d.clientX-r,d.clientY-s)<5)return;a=!0,this.#q(),this.#L(),this.element.classList.add("is-reordering"),t()}d.preventDefault(),l=n(d)},d=>{c(),a&&(this.#T=!0,window.setTimeout(()=>{this.#T=!1},0),d.type!=="pointercancel"&&l&&o())},c)}#Ve(e,t,n){let o=null,r=t==="row",s=CSS.escape(n);this.#Te(e,()=>{let a=r?`.nb-table-grid tbody tr[data-row-id="${s}"]`:`.nb-table-grid td[data-column-id="${s}"]`;for(let l of this.element.querySelectorAll(a))l.classList.add("is-drag-source")},a=>{let l=this.#S,c=l?.parentElement,d=this.element.querySelector(".nb-table-grid"),p=this.element.querySelectorAll(r?".nb-table-grid tbody tr[data-row-id]":".nb-table-grid col[data-column-id]");if(!l||!c||!d||p.length===0)return!1;let u=c.getBoundingClientRect(),h=d.getBoundingClientRect(),f=null;for(let b of p){let m=r?b.dataset.rowId:b.dataset.columnId;if(!m)continue;let g=b.getBoundingClientRect();if(r?a.clientY<g.top+g.height/2:a.clientX<g.left+g.width/2){f={id:m,position:"before",coord:r?g.top-u.top:g.left-u.left};break}f={id:m,position:"after",coord:r?g.bottom-u.top:g.right-u.left}}return f?(o={id:f.id,position:f.position},l.dataset.axis=t,l.style.left=`${r?h.left-u.left:f.coord}px`,l.style.top=`${r?f.coord:h.top-u.top}px`,l.style.width=r?`${h.width}px`:"",l.style.height=r?"":`${h.height}px`,l.dataset.visible="true",!0):!1},()=>{if(!o)return;let a=r?Ui(this.#n,n,o.id,o.position):qi(this.#n,n,o.id,o.position);a!==this.#n&&this.#e.commit(a)})}#Y(e,t,n){if(this.#r.isComposingKey(e,e.target)||this.#o&&e.key!=="Tab")return;let o=Xt(e);if(o&&!this.#o){e.preventDefault(),this.#L(),this.#r.toggleInlineTag(o);return}let r=e.metaKey||e.ctrlKey;if(Ae(e,c=>this.#a(c)))return;if(this.#I){if(e.key==="Escape"){e.preventDefault(),this.#L();return}if(e.key==="Delete"||e.key==="Backspace"){e.preventDefault(),this.#we();return}!r&&!e.shiftKey&&(e.key.startsWith("Arrow")||e.key==="Home"||e.key==="End"||e.key==="PageUp"||e.key==="PageDown")&&this.#L()}let s=this.#n.rows.findIndex(c=>c.id===t),a=this.#n.columns.findIndex(c=>c.id===n),l=e.target;if(e.key==="ContextMenu"||e.shiftKey&&e.key==="F10"){e.preventDefault(),this.#Be(t,n,l);return}if(e.key==="Tab"){let c=e.shiftKey?-1:1,d=this.#n.columns.length,p=s*d+a+c;for(;p>=0&&p<this.#n.rows.length*d;){let u=this.#n.rows[Math.floor(p/d)],h=this.#n.columns[p%d];if(this.#h.has(te(u.id,h.id))){e.preventDefault(),this.focusCell(u.id,h.id,"start");return}p+=c}this.#e.leaveGrid(e.shiftKey)?e.preventDefault():!e.shiftKey&&!this.#o&&(e.preventDefault(),this.#s.get(this.#n.columns[0].id)?.focus());return}if(e.key.startsWith("Arrow")&&!r){let c=this.#I,d=c?this.#n.rows.findIndex(w=>w.id===c.focusRowId):s,p=c?this.#n.columns.findIndex(w=>w.id===c.focusColumnId):a,u=Pe(this.#n,d,p),h=d,f=p;e.key==="ArrowDown"&&(h=(u?.rowEnd??h)+1),e.key==="ArrowUp"&&(h=(u?.rowStart??h)-1),e.key==="ArrowRight"&&(f=(u?.columnEnd??f)+1),e.key==="ArrowLeft"&&(f=(u?.columnStart??f)-1);let b=this.#n.rows[h],m=this.#n.columns[f];if(!b||!m)return;let g=ye(l),x=f<p||h<d;if(!c&&g&&(g.start!==g.end||g.start!==(x?0:F(ct(l)).length)))return;e.preventDefault(),e.shiftKey?(this.#I={anchorRowId:c?.anchorRowId??t,anchorColumnId:c?.anchorColumnId??n,focusRowId:b.id,focusColumnId:m.id},this.#C()):this.focusCell(b.id,m.id,x?"end":"start");return}if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();let c=Pe(this.#n,s,a)?.rowEnd??s,d=this.#n.rows[c+1];d?this.focusCell(d.id,n,"start"):this.#W(1,0)}}#X(){return y("div","nb-table-menu-content")}#me(e,t,n){let o=y("div","nb-table-menu-colors");o.append(y("span","nb-table-menu-label",this.#e.t("Background color")));let r=y("div","nb-table-color-list"),s=R("nb-table-color nb-table-color-default",{title:this.#e.t("Default"),ariaLabel:this.#e.t("Default background")});s.addEventListener("click",()=>{n(void 0),this.#q()}),r.append(s);for(let a of zc){let l=R("nb-table-color",{title:this.#e.t(a.name),ariaLabel:this.#e.t(`${a.name} background`),dataset:{active:String(a.color===t)}});l.style.background=a.color,l.addEventListener("click",()=>{n(a.color),this.#q()}),r.append(l)}o.append(r),e.append(o)}#K(e,t,n,o=!1,r=!1,s){let a=this.#e.t(t),l=R(r?"danger":void 0,{disabled:o});if(s){let c=me(s);l.append(c,y("span",void 0,a))}else l.textContent=a;l.addEventListener("click",()=>{this.#q(),n()}),e.append(l)}#Re=e=>{if(this.#o||e.shiftKey)return;let t=e.target instanceof Element?e.target:null;if(!t)return;this.#r.hideToolbar();let n=yt(e.clientX,e.clientY),o=t.closest(".nb-table-row-handle[data-row-id]");if(o?.dataset.rowId){e.preventDefault(),e.stopPropagation(),this.#ye("row",o.dataset.rowId,n);return}let r=t.closest(".nb-table-column-handle[data-column-id]");if(r?.dataset.columnId){e.preventDefault(),e.stopPropagation(),this.#ye("column",r.dataset.columnId,n);return}let s=t.closest("td.nb-table-cell-wrap[data-row-id][data-column-id]");s?.dataset.rowId&&s.dataset.columnId&&(e.preventDefault(),e.stopPropagation(),this.#Be(s.dataset.rowId,s.dataset.columnId,n))};#Be(e,t,n){if(this.#o)return;let o=this.#n.rows.find(h=>h.id===e),r=this.#n.columns.find(h=>h.id===t);if(!o||!r)return;let s=this.#X();this.#me(s,o.backgroundColor,h=>{this.#e.commit(yo(this.#n,e,h))});let a=y("div","nb-table-menu-actions"),l=this.#G(),c=o.cells[t],d=(h,f)=>this.focusCell(this.#n.rows[h].id,this.#n.columns[f].id),p=l&&Pe(this.#n,l.rowStart,l.columnStart),u=p&&p.rowEnd===l.rowEnd&&p.columnEnd===l.columnEnd;l&&!u&&(l.rowStart!==l.rowEnd||l.columnStart!==l.columnEnd)&&this.#K(a,"Merge cells",()=>{let h=Si(this.#n,l);if(h===this.#n){window.alert(this.#e.t("Merged cell text exceeds the 10,000 character limit."));return}this.#e.commit(h),d(l.rowStart,l.columnStart)}),(c?.rowspan||c?.colspan)&&this.#K(a,"Split cell",()=>{this.#e.commit(Li(this.#n,e,t)),this.focusCell(e,t)}),this.#I&&this.#K(a,"Clear selected cells",()=>this.#we(),!1,!1,"x"),this.#De(a,"row",e),this.#De(a,"column",t),s.append(a),this.#Ae(n,s)}#ye(e,t,n){if(this.#o)return;let o=e==="row",r=o?this.#n.rows:this.#n.columns,s=r.findIndex(d=>d.id===t),a=r[s];if(!a)return;this.#L(),this.#E={type:e,id:t},this.#C(),this.#U();let l=this.#X();this.#me(l,a.backgroundColor,d=>{this.#e.commit(o?yo(this.#n,t,d):_i(this.#n,t,d))});let c=y("div","nb-table-menu-actions");this.#De(c,e,t,s),l.append(c),this.#Ae(n,l)}#De(e,t,n,o){let r=t==="row",s=o!==void 0,a=r?this.#n.rows.length:this.#n.columns.length,l=r?"arrowUp":"arrowLeft",c=r?"arrowDown":"arrowRight",d=h=>{let f=r?Vn(this.#n,n,h):$n(this.#n,n,h);this.#e.commit(f.data),s&&requestAnimationFrame(()=>this.focusCell("rowId"in f?f.rowId:this.#n.rows[0]?.id??"","columnId"in f?f.columnId:this.#n.columns[0]?.id??"","start"))},p=s?r?"Insert Above":"Insert Left":r?"Insert row above":"Insert column left",u=s?r?"Insert Below":"Insert Right":r?"Insert row below":"Insert column right";if(this.#K(e,p,()=>d("before"),!1,!1,l),this.#K(e,u,()=>d("after"),!1,!1,c),s){let h=r?$i:zi;this.#K(e,r?"Move Up":"Move Left",()=>this.#e.commit(h(this.#n,n,-1)),o===0,!1,l),this.#K(e,r?"Move Down":"Move Right",()=>this.#e.commit(h(this.#n,n,1)),o===a-1,!1,c)}if(this.#K(e,s?"Duplicate":r?"Duplicate row":"Duplicate column",()=>{let h=r?Oi(this.#n,n):Vi(this.#n,n);("rowId"in h?h.rowId:h.columnId)&&this.#e.commit(h.data)},!1,!1,"duplicate"),r||s){let h=r?Ki:ji;this.#K(e,r?"Clear row contents":"Clear column contents",()=>this.#e.commit(h(this.#n,n)),!1,!1,"x")}this.#K(e,s?"Delete":r?"Delete row":"Delete column",()=>{let h=r?Hi(this.#n,n):Ni(this.#n,n);h!==this.#n&&this.#e.commit(h)},a<=1,!0,"trash")}#Ae(e,t){this.#q();let n=this.element.getRootNode(),o=n.querySelector(".nb-overlay"),r=So({host:o??n,anchor:e,content:t,className:"nb-table-menu",onDismiss:()=>this.#q(),place:{side:"below",gap:6,margin:10,fallback:"flip"},dismiss:{pointerTarget:n}});e instanceof HTMLElement&&t.querySelector("button:not(:disabled)")?.focus(),r.element.contentEditable="false",this.#A={...r,cleanup:()=>{let s=e instanceof HTMLElement&&r.element.matches(":focus-within");r.cleanup(),s&&e.focus()}}}#q(){let e=this.#A;if(!e)return;this.#A=null;let t=e.element.matches(":focus-within"),n=this.#E;e.cleanup(),e.element.remove(),this.#E&&(this.#E=null,this.#C(),this.#U()),t&&n&&(n.type==="row"?this.#c:this.#s).get(n.id)?.focus()}#J(e,t){if(this.#o)return;let n=y("span","nb-table-resizer");n.setAttribute("role","separator"),n.setAttribute("aria-orientation","vertical"),n.setAttribute("aria-label",this.#e.t("Resize column")),n.addEventListener("pointerdown",o=>this.#re(o,t),{signal:this.#t.signal}),e.append(n)}};var Kc=Ga(_a),oo=class extends No{constructor(e,t={}){super(e,t,{table:Zo,database:Qo},Kc)}},ei=class extends Fo{constructor(){super(Gr)}};function _r(i="nobita-editor"){typeof customElements>"u"||customElements.get(i)||customElements.define(i,ei)}function Gr(i,e={}){return new oo(i,e)}typeof window<"u"&&typeof customElements<"u"&&_r();J();var jc={"Loading table…":"表を読み込んでいます…","Loading database…":"データベースを読み込んでいます…","Could not load table.":"表を読み込めませんでした。","Could not load database.":"データベースを読み込めませんでした。",Retry:"再試行","Table of contents":"目次","No headings yet":"見出しはまだありません","Untitled heading":"無題の見出し","+ Add condition":"+ 条件を追加","+ Add filter":"+ フィルターを追加","+ Add group":"+ グループを追加","+ Add sort":"+ 並べ替え条件を追加",Actions:"操作","Active filters":"適用中のフィルター","Ada, Lin":"田中, 佐藤",Add:"追加","Add Property":"プロパティを追加","Add an Image column to show covers":"カバーを表示するには画像列を追加してください","Add block below":"下にブロックを追加","Add card":"カードを追加","Add column":"列を追加","Add file":"ファイルを追加","Add file…":"ファイルを追加…","Add image":"画像を追加","Add image…":"画像を追加…","Add link":"リンクを追加","Add options in the column settings first.":"先に列の設定で選択肢を追加してください。","Add people…":"ユーザーを追加…","Add property":"プロパティを追加","Add record":"レコードを追加","Add row":"行を追加","Add row and column":"行と列を追加","Add row to group":"グループに行を追加","Add row to {name}":"「{name}」に行を追加","Add view":"ビューを追加","Align center":"中央揃え","Align left":"左揃え","Align right":"右揃え",Alignment:"配置","Alignment: Center":"配置：中央揃え","Alignment: Left":"配置：左揃え","Alignment: Right":"配置：右揃え",All:"すべて","All filters":"すべての条件に一致","All groups are hidden":"すべてのグループが非表示です","All rows":"すべての行",Any:"いずれか","Any filter":"いずれかの条件に一致",Apply:"適用",Ascending:"昇順",Average:"平均",Background:"背景色","Background color":"背景色","Basic blocks":"基本ブロック",Blocks:"ブロック",Blue:"青","Blue background":"青の背景色","Blue text color":"青の文字色",Board:"ボード","Board view":"ボードビュー",Bold:"太字","Bulleted List":"箇条書き","Bulleted list":"箇条書き",Calculate:"集計","Calculate {name}":"「{name}」を集計",Callout:"コールアウト","Callout tone":"コールアウトの種類","Card actions":"カードの操作","Card cover":"カードのカバー",Checkbox:"チェックボックス",Checked:"チェックあり","Choose…":"選択…",Clear:"クリア","Clear all":"すべてクリア","Clear column contents":"列の内容をクリア","Clear row contents":"行の内容をクリア","Clear search":"検索をクリア","Clear selected cells":"選択したセルをクリア","Close record page":"レコードページを閉じる","Code Block":"コードブロック","Code block":"コードブロック","Code language":"コードの言語","Collapse group":"グループを折りたたむ",Color:"文字色","Color and highlight":"文字色と背景色",Column:"列","Column {count} actions":"{count}列目の操作","Configure relation":"リレーションを設定",Copy:"コピー","Copy a link to this block":"このブロックへのリンクをコピー","Copy as Markdown":"Markdownとしてコピー","Copy link":"リンクをコピー","Copy this block to the clipboard":"このブロックをクリップボードにコピー","Copy {count} blocks":"{count}個のブロックをコピー","Could not upload image.":"画像をアップロードできませんでした。","Count all":"全件数","Count empty":"空欄の数","Count not empty":"入力済みの数","Count unique":"一意の値の数","Count values":"値の件数",Create:"作成",'Create "{name}"':"「{name}」を作成","Create and link a new page":"新しいページを作成してリンク",Currency:"通貨","Current type":"現在の種類",Danger:"危険",Data:"データ",Database:"データベース","Database title":"データベース名","Database views":"データベースのビュー",Date:"日付",Decimal:"小数","Decimal places":"小数点以下の桁数",Default:"標準","Default Background":"標準の背景色","Default Color":"標準の文字色","Default background":"標準の背景色",Delete:"削除","Delete cards":"カードを削除","Delete column":"列を削除","Delete row":"行を削除","Delete view":"ビューを削除","Delete {count} blocks":"{count}個のブロックを削除",Descending:"降順",Divider:"区切り線","Document body":"文書本文","Document title":"文書タイトル",Done:"完了","Drag to move · click for actions":"ドラッグで移動・クリックで操作メニューを表示","Drag to move, click for actions":"ドラッグで移動、クリックで操作メニューを表示",Duplicate:"複製","Duplicate column":"列を複製","Duplicate row":"行を複製","Duplicate view":"ビューを複製","Duplicate {count} blocks":"{count}個のブロックを複製","Edit column {name}":"列「{name}」を編集","Edit formula":"数式を編集","Edit options…":"選択肢を編集…",Empty:"空","Enter a valid image URL.":"有効な画像URLを入力してください。","Expand group":"グループを展開","Expand row":"行を開く","File URL":"ファイルのURL","File name":"ファイル名",Files:"ファイル","Fill selected cells":"選択したセルに入力",Filter:"フィルター","Filter ({count})":"フィルター（{count}）","Filter column":"フィルター対象の列","Filter group mode":"条件グループの一致方法","Filter mode":"条件の一致方法","Filter operator":"比較方法","Filter rows":"行を絞り込む","Filter value":"比較する値","Filter, {count} active":"フィルター、{count}件適用中",Filters:"フィルター",Format:"表示形式",Formula:"数式","Formula error ":"数式エラー ","Formula expression":"数式",Green:"緑","Green background":"緑の背景色","Green text color":"緑の文字色",Grey:"グレー","Grey background":"グレーの背景色","Grey text color":"グレーの文字色",Group:"グループ","Group actions":"グループの操作","Group by column":"グループ化する列","Heading 1":"見出し1","Heading 2":"見出し2","Heading 3":"見出し3","Heading 4":"見出し4","Heading 5":"見出し5","Heading 6":"見出し6",Hide:"非表示","Hide In View":"このビューで非表示","Hide all":"すべて非表示","Hide empty groups":"空のグループを非表示","Hide {name}":"「{name}」を非表示",Highlight:"ハイライト",Image:"画像","Image URL":"画像のURL","Image failed to load":"画像を読み込めませんでした",Indent:"インデントを増やす",Info:"情報","Inline code":"インラインコード","Insert Above":"上に挿入","Insert Below":"下に挿入","Insert Left":"左に挿入","Insert Left Column":"左に列を挿入","Insert Right":"右に挿入","Insert Right Column":"右に列を挿入","Insert a link to another page":"別のページへのリンクを挿入","Insert above":"上に挿入","Insert below":"下に挿入","Insert column left":"左に列を挿入","Insert column right":"右に列を挿入","Insert row above":"上に行を挿入","Insert row below":"下に行を挿入",Italic:"斜体",Layout:"レイアウト","Link URL":"リンク先のURL","Link page":"ページにリンク","Link · K":"リンク · K","Linked rows":"リンクされた行",Lists:"リスト","Mark as done":"完了にする","Mark as not done":"未完了に戻す",Match:"一致条件",Max:"最大値",Median:"中央値",Mentions:"メンション","Merge cells":"セルを結合","Merged cell text exceeds the 10,000 character limit.":"結合後のテキストが1万文字の上限を超えています。",Min:"最小値","Missing page":"ページがありません","Missing page link":"リンク先のページがありません","Move Down":"下へ移動","Move Left":"左へ移動","Move Right":"右へ移動","Move Up":"上へ移動","Move down":"下へ移動","Move this block one position down":"このブロックを1つ下へ移動","Move this block one position up":"このブロックを1つ上へ移動","Move up":"上へ移動","Move view left":"ビューを左へ移動","Move view right":"ビューを右へ移動","Move {name} down":"「{name}」を下へ移動","Move {name} up":"「{name}」を上へ移動","Multi-select":"複数選択",Name:"名前","Name and a valid URL are required.":"名前と有効なURLを入力してください。","New Record":"新規レコード","New page":"新規ページ","Next record":"次のレコード","No cards":"カードがありません","No filters. Showing all rows.":"フィルターがないため、すべての行を表示しています。","No groups":"グループがありません","No options yet.":"選択肢がありません。","No results":"該当する項目がありません","No rows":"行がありません","No rows yet. Add one below.":"行がありません。下から行を追加できます。","No sort keys.":"並べ替え条件がありません。","No value":"値なし",None:"なし",Now:"現在の日時",Number:"数値","Number format":"数値の表示形式","Numbered List":"番号付きリスト","Numbered list":"番号付きリスト","One-way":"一方向","Open page: {name}":"ページ「{name}」を開く","Open record":"レコードを開く","Option, Option":"選択肢1, 選択肢2","Options (comma separated)":"選択肢（カンマ区切り）",Orange:"オレンジ","Orange background":"オレンジの背景色","Orange text color":"オレンジの文字色",Outdent:"インデントを減らす",Page:"ページ",Pages:"ページ","Paste an image URL…":"画像のURLを貼り付け…","Paste or type a link…":"リンクを貼り付けるか入力…",People:"ユーザー",Percent:"パーセント","Previous record":"前のレコード",Progress:"進捗",Properties:"プロパティ","Properties ({count} shown)":"プロパティ（{count}件表示）",Purple:"紫","Purple background":"紫の背景色","Purple text color":"紫の文字色",Quote:"引用",Range:"範囲","Record page":"レコードページ","Record page body":"レコード本文","Record title":"レコード名",Red:"赤","Red background":"赤の背景色","Red text color":"赤の文字色",Relation:"リレーション",Remove:"削除","Remove filter":"条件を削除","Remove group":"グループを削除","Remove sort":"並べ替え条件を削除","Remove {name}":"「{name}」を削除","Rename view":"ビュー名を変更","Resize column":"列幅を変更","Resize {name}":"「{name}」の幅を変更","Reverse property":"逆方向のプロパティ",Row:"行","Row actions":"行の操作","Row {count} actions":"{count}行目の操作","Row {row}, column {column}":"{row}行{column}列","Rows with typed properties":"型付きのプロパティを持つレコード",Save:"保存","Save formula":"数式を保存","Save relation":"リレーションを保存",Search:"検索","Search databases":"データベースを検索","Search rows":"行を検索",Select:"選択","Select row":"行を選択","Selected ({count} blocks)":"{count}個のブロックを選択中","Select…":"選択…","Separate names with commas.":"名前をカンマで区切って入力してください。",Show:"表示","Show In View":"このビューで表示","Show all":"すべて表示","Show {name}":"「{name}」を表示","Simple editable table":"編集可能なシンプルテーブル","Single row":"単一行",Sort:"並べ替え","Sort Ascending":"昇順で並べ替え","Sort Descending":"降順で並べ替え","Sort column":"並べ替える列","Sort direction":"並べ替えの方向","Split cell":"セルを分割",Strikethrough:"取り消し線",Success:"成功",Sum:"合計",Table:"テーブル","Table view":"テーブルビュー","Target database":"対象のデータベース",Teal:"青緑","Teal background":"青緑の背景色","Teal text color":"青緑の文字色",Text:"テキスト","Text formatting":"テキストの書式","This filter references a deleted column.":"この条件は削除済みの列を参照しています。","To-do List":"チェックリスト","To-do list":"チェックリスト",Today:"今日",Tomorrow:"明日","Turn into":"ブロックの種類を変更",Type:"種類",URL:"URL",Unchecked:"チェックなし",Underline:"下線",Untitled:"無題","Untitled database":"無題のデータベース","Untitled page":"無題のページ","Untitled table":"無題のテーブル","Upload image":"画像をアップロード","Uploading…":"アップロード中…","Use a direct image link (https://…/photo.jpg).":"画像への直接リンク（https://…/photo.jpg）を入力してください。",Value:"値","View name":"ビュー名","View settings":"ビューの設定","Visually separate content":"内容を区切る線を挿入",Warning:"注意","Write a caption…":"キャプションを入力…","Write about this record…":"このレコードの本文を入力…",Yellow:"黄","Yellow background":"黄の背景色","Yellow text color":"黄の文字色",Yesterday:"昨日",after:"より後",before:"より前",contains:"含む","contains all of":"すべてを含む","contains any of":"いずれかを含む","does not contain":"含まない","does not contain all of":"すべては含まない","does not contain any of":"いずれも含まない","does not equal":"と等しくない","ends with":"で終わる",equals:"と等しい","greater than":"より大きい","greater than or equal":"以上",group:"グループ",is:"と一致する","is any of":"いずれかと一致","is checked":"チェックあり","is empty":"が空","is none of":"いずれとも一致しない","is not":"と一致しない","is not checked":"チェックなし","is not empty":"が空ではない","less than":"より小さい","less than or equal":"以下",property:"プロパティ","starts with":"で始まる","{count} column":"{count}列","{count} columns":"{count}列","{count} files":"{count}件のファイル","{count} row":"{count}行","{count} rows":"{count}行","{count} rule":"条件{count}件","{count} rules":"条件{count}件","{name}: image":"{name}の画像","{shown} of {total}":"{total}件中{shown}件"};export{oo as NobitaEditor,jt as blocksToMarkdown,St as createDoc,Gr as createEditor,bn as docToJSON,jc as ja,fn as markdownToBlocks};
