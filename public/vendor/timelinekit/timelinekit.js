var De=Object.freeze(["ACCESS_DENIED","SESSION_EXPIRED","VIEW_CHANGED","CURSOR_EXPIRED","RATE_LIMITED","UNAVAILABLE","CONTRACT_INVALID","IDEMPOTENCY_CONFLICT","RECONCILIATION_REQUIRED"]),kn=Object.freeze(["idle","loading","ready","error","destroyed"]),In=Object.freeze(["editing","sending","pending","unknown","committed","rejected","expired"]),Mn=Object.freeze(["committed","rejected"]),On=Object.freeze(["CURSOR_REPEATED","PAGE_SERIES_BROKEN","PROJECTION_CONFLICT","SUBMISSION_TERMINAL_REGRESSION","SUBMISSION_TERMINAL_CONFLICT","SUBMISSION_RECEIPT_INVALID"]),Ln=Object.freeze(["SUBMISSION_UNAVAILABLE"]),ee=class extends Error{code="SUBMISSION_UNAVAILABLE";constructor(){super("Comment submission is unavailable: the provider does not implement submitComment and getSubmissionStatus."),this.name="TimelineSubmissionUnavailableError"}};var V=Object.freeze(["participants","internal"]),Ve=Object.freeze(["comment","change","activity"]),je=Object.freeze(["user","service","system"]),Be=Object.freeze(["plain","structured"]),Fe=Object.freeze(["value","absent","redacted"]),_e=Object.freeze(["visible","redacted","deleted"]),He=Object.freeze(["comment","change","activity"]),he=1,Ue=Object.freeze(["ready","pending"]),Ke=Object.freeze(["committed","pending","rejected","unknown","expired"]),y=Object.freeze({pageSizeDefault:50,pageSizeMax:100,retainedEntriesMax:500,retainedDtoBytesMax:8*1024*1024,pageResponseBytesMax:1024*1024,entryBytesMax:64*1024,plainTextBytesMax:16*1024,changesPerEntryMax:50,summaryBytesMax:1024,errorMessageBytesMax:4*1024,jsonDepthMax:16,identifierCharsMax:256,cursorBytesMax:8*1024,concurrentLoadMoreMax:1,unresolvedSubmissionsMax:1,statusPollMax:3,emptyPageAutoFollowMax:3,filterEventTypesMax:100,jsonElementsPerEntryMax:1e4,previewCharsMax:2e3}),Nn=Object.freeze(["NOT_AN_OBJECT","REQUIRED","UNKNOWN_PROPERTY","TYPE","ENUM","FORMAT","LIMIT","SCHEMA_VERSION_UNSUPPORTED","FAMILY_CONTENT_MISMATCH","SCOPE_MISMATCH","UNSAFE_KEY","NON_FINITE_NUMBER","CYCLE","PROJECTION_CONFLICT","CAPABILITIES_INVALID","CURSOR_INVALID","VALUE_MISMATCH"]);var fe=new Set(["__proto__","prototype","constructor"]);function w(n){if(n===null||typeof n!="object"||Array.isArray(n))return!1;let e=Object.getPrototypeOf(n);return e===Object.prototype||e===null}function x(n){for(let e=0;e<n.length;e+=1){let t=n.charCodeAt(e);if(t>=55296&&t<=56319){let i=n.charCodeAt(e+1);if(!(i>=56320&&i<=57343))return!1;e+=1}else if(t>=56320&&t<=57343)return!1}return!0}function W(n){let e=0;for(let t=0;t<n.length;t+=1){let i=n.charCodeAt(t);i>=55296&&i<=56319&&(t+=1),e+=1}return e}function j(n){for(let e=0;e<n.length;e+=1){let t=n.charCodeAt(e);if(t<=31||t===127)return!0}return!1}function A(n){let e=0;for(let t=0;t<n.length;t+=1){let i=n.charCodeAt(t);i<=127?e+=1:i<=2047?e+=2:i>=55296&&i<=56319?(e+=4,t+=1):e+=3}return e}function B(n){return A(JSON.stringify(n))}function O(n){if(n===null)return"null";switch(typeof n){case"boolean":return n?"true":"false";case"number":return JSON.stringify(n);case"string":return JSON.stringify(n);case"object":break;default:throw new TypeError("canonicalJson received a non-JSON value")}if(Array.isArray(n))return`[${n.map(i=>O(i)).join(",")}]`;let e=n;return`{${Object.keys(e).sort().map(i=>`${JSON.stringify(i)}:${O(e[i])}`).join(",")}}`}function b(n){if(n===null||typeof n!="object")return n;if(Array.isArray(n)){for(let t of n)b(t);return Object.freeze(n)}let e=n;for(let t of Object.keys(e))b(e[t]);return Object.freeze(n)}function ze(n){for(let e of n)Object.freeze(e);return Object.freeze(n)}var We=100,wt=/^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,3}))?Z$/,Ct=/^[^\u0000-\u001f\u007f]+$/;function xt(n){return n.replace(/~/g,"~0").replace(/\//g,"~1")}function c(n,e){return`${n}/${xt(String(e))}`}function te(n,e){return{limits:n,issues:[],issueKeys:new Set,expectedScope:e,ancestors:new Set,elements:0,bytes:0,stopped:!1}}function m(n,e,t,i=!1){if(n.stopped)return!1;let r=`${e}\0${t}`;return n.issueKeys.has(r)||(n.issueKeys.add(r),n.issues.push({path:e,code:t})),(i||n.issues.length>=We)&&(n.stopped=!0),!1}function be(n,e,t){return n.stopped?!1:t>n.limits.jsonDepthMax?m(n,e,"LIMIT",!0):!0}function C(n,e){return n.stopped?!1:(n.elements+=1,n.elements>n.limits.jsonElementsPerEntryMax?m(n,e,"LIMIT",!0):!0)}function Rt(n,e){if(!n.stopped)for(let t of e.issues){let i=`${t.path}\0${t.code}`;if(n.issueKeys.has(i)||(n.issueKeys.add(i),n.issues.push(t)),n.issues.length>=We){n.stopped=!0;break}}}function S(n){return n.issues.length===0&&n.issues.push({path:"",code:"TYPE"}),{ok:!1,issues:ze(n.issues.slice())}}function Ge(n){return{ok:!0,value:b(n)}}function At(n){let e={...y};if(n===void 0)return e;if(!w(n))throw new TypeError("limits must be a plain object");for(let t of Object.keys(n)){if(!(t in y))throw new TypeError("limits contains an unknown key");let i=Object.getOwnPropertyDescriptor(n,t);if(!i||!("value"in i)||typeof i.value!="number")throw new TypeError("limits values must be numbers");let r=i.value,s=t;if(!Number.isSafeInteger(r)||r<1||r>y[s])throw new TypeError("limit overrides must tighten the default limit");e[s]=r}return e}function Je(n){if(n===void 0)return{};if(!w(n))throw new TypeError("options must be a plain object");return n}function Qe(n){let e=te({...y},void 0),t=ne(e,n,"",1);if(t===void 0||e.issues.length>0)throw new TypeError("expectedScope is not a valid Scope");return t}function Xe(n,e){if(typeof n!="string"||!x(n)||n.length===0)throw new TypeError(`${e} must be a non-empty string`);return n}function g(n,e,t,i,r){if(C(n,t)){if(typeof e!="string"){m(n,t,"TYPE");return}if(!x(e)){m(n,t,"TYPE");return}if(n.bytes+=A(e),n.bytes>n.limits.entryBytesMax){m(n,t,"LIMIT",!0);return}switch(r){case"identifier":{let s=W(e);if(s<1||s>n.limits.identifierCharsMax){m(n,t,"LIMIT");return}if(j(e)||!Ct.test(e)){m(n,t,"FORMAT");return}return e}case"nonEmptyText":{if(e.length===0){m(n,t,"FORMAT");return}return e}case"summary":{if(e.length===0){m(n,t,"FORMAT");return}if(A(e)>n.limits.summaryBytesMax){m(n,t,"LIMIT");return}return e}case"timestamp":{if(!It(e)){m(n,t,"FORMAT");return}return e}case"text":return e}}}function G(n,e,t,i,r){if(C(n,t)){if(typeof e!="number"){m(n,t,"TYPE");return}if(!Number.isFinite(e)){m(n,t,"NON_FINITE_NUMBER");return}if(r==="safeInteger"&&!Number.isSafeInteger(e)){m(n,t,"TYPE");return}return e}}function kt(n,e,t,i){if(C(n,t)){if(typeof e!="boolean"){m(n,t,"TYPE");return}return e}}function T(n,e,t,i,r,s){if(!be(n,t,i)||!C(n,t))return;if(!w(e)){m(n,t,"TYPE");return}let o=new Map,a=!0;for(let l of Reflect.ownKeys(e)){if(typeof l!="string"){m(n,t,"TYPE");return}let u=Object.getOwnPropertyDescriptor(e,l);if(!u){m(n,t,"TYPE");return}if(!u.enumerable||"get"in u||"set"in u){m(n,c(t,l),"TYPE");return}if(fe.has(l)){m(n,c(t,l),"UNSAFE_KEY"),a=!1;continue}if(!r.has(l)){m(n,c(t,l),"UNKNOWN_PROPERTY"),a=!1;continue}o.set(l,u.value)}for(let l of s)o.has(l)||(m(n,c(t,l),"REQUIRED"),a=!1);return{values:o,valid:a}}var Ze=4294967295;function et(n){if(!/^(0|[1-9][0-9]*)$/.test(n))return;let e=Number(n);if(!(!Number.isSafeInteger(e)||e<0||e>=Ze))return e}function tt(n,e,t){let i=Object.getOwnPropertyDescriptor(e,"length");if(!i||!("value"in i)||typeof i.value!="number"||!Number.isInteger(i.value)||i.value<0||i.value>Ze){m(n,c(t,"length"),"TYPE");return}return i.value}function ge(n,e,t,i,r,s){if(!be(n,t,i)||!C(n,t))return;if(!Array.isArray(e)){m(n,t,"TYPE");return}let o=tt(n,e,t);if(o===void 0)return;if(o<r||o>s){m(n,t,"LIMIT");return}for(let l of Reflect.ownKeys(e)){if(l==="length")continue;let u=typeof l=="string"?et(l):void 0;if(u===void 0||u>=o){m(n,t,"UNKNOWN_PROPERTY");return}}let a=[];for(let l=0;l<o;l+=1){let u=Object.getOwnPropertyDescriptor(e,String(l));if(!u||!u.enumerable||"get"in u||"set"in u){m(n,c(t,l),"TYPE");return}a.push(u.value)}return{length:o,read:l=>a[l]}}function It(n){let e=wt.exec(n);if(!e)return!1;let t=Number(e[1]),i=Number(e[2]),r=Number(e[3]),s=Number(e[4]),o=Number(e[5]),a=Number(e[6]);if(i<1||i>12||r<1)return!1;let u=[31,Mt(t)?29:28,31,30,31,30,31,31,30,31,30,31][i-1]??0;return r<=u&&s<=23&&o<=59&&a<=59}function Mt(n){return n%4===0&&(n%100!==0||n%400===0)}function Ot(n,e){return n.tenantId===e.tenantId&&n.subject.type===e.subject.type&&n.subject.id===e.subject.id}function ne(n,e,t,i){let r=T(n,e,t,i,new Set(["tenantId","subject"]),["tenantId","subject"]);if(r===void 0)return;let s=g(n,r.values.get("tenantId"),c(t,"tenantId"),i+1,"identifier"),o=r.values.get("subject"),a=T(n,o,c(t,"subject"),i+1,new Set(["type","id"]),["type","id"]),l=a===void 0?void 0:g(n,a.values.get("type"),c(c(t,"subject"),"type"),i+2,"identifier"),u=a===void 0?void 0:g(n,a.values.get("id"),c(c(t,"subject"),"id"),i+2,"identifier");if(!(s===void 0||a===void 0||l===void 0||u===void 0)){if(n.expectedScope&&!Ot(n.expectedScope,{tenantId:s,subject:{type:l,id:u}})){m(n,t,"SCOPE_MISMATCH");return}return{tenantId:s,subject:{type:l,id:u}}}}function qe(n,e,t,i){let r=T(n,e,t,i,new Set(["kind","id","label"]),["kind","label"]);if(r===void 0)return;let s=r.values.get("kind");if(r.values.has("kind")&&!C(n,c(t,"kind")))return;if(typeof s!="string"||!je.includes(s)){m(n,c(t,"kind"),"ENUM");return}let o=s,a=g(n,r.values.get("label"),c(t,"label"),i+1,"nonEmptyText");if(a===void 0||a.length===0)return;let l=r.values.get("id"),u={kind:o,label:a};if(r.values.has("id")){let d=g(n,l,c(t,"id"),i+1,"identifier");if(d===void 0)return;u.id=d}return u}function $e(n,e,t,i){if(!w(e)){m(n,t,"TYPE");return}let r=Object.getOwnPropertyDescriptor(e,"state");if(!r||!("value"in r)||!r.enumerable){m(n,c(t,"state"),"REQUIRED");return}if(!C(n,c(t,"state")))return;let s=r.value;if(typeof s!="string"||!Fe.includes(s)){m(n,c(t,"state"),"ENUM");return}if(s==="absent"||s==="redacted")return T(n,e,t,i,new Set(["state"]),["state"])===void 0?void 0:{state:s};let o=T(n,e,t,i,new Set(["state","value"]),["state","value"]);if(o===void 0)return;let a=o.values.get("value");if(a===null)return C(n,c(t,"value"))?{state:"value",value:null}:void 0;switch(typeof a){case"boolean":{let l=kt(n,a,c(t,"value"),i+1);return l===void 0?void 0:{state:"value",value:l}}case"number":{let l=G(n,a,c(t,"value"),i+1,"jsonNumber");return l===void 0?void 0:{state:"value",value:l}}case"string":{let l=g(n,a,c(t,"value"),i+1,"text");return l===void 0?void 0:{state:"value",value:l}}default:m(n,c(t,"value"),"TYPE");return}}function Lt(n,e,t,i){let r=T(n,e,t,i,new Set(["fieldId","label","before","after"]),["fieldId","label","before","after"]);if(r===void 0)return;let s=g(n,r.values.get("fieldId"),c(t,"fieldId"),i+1,"identifier"),o=g(n,r.values.get("label"),c(t,"label"),i+1,"nonEmptyText"),a=$e(n,r.values.get("before"),c(t,"before"),i+1),l=$e(n,r.values.get("after"),c(t,"after"),i+1);if(!(s===void 0||o===void 0||a===void 0||l===void 0))return{fieldId:s,label:o,before:a,after:l}}function ye(n,e,t,i){if(C(n,t)){if(e===null)return null;switch(typeof e){case"boolean":return e;case"number":if(!Number.isFinite(e)){m(n,t,"NON_FINITE_NUMBER");return}return e;case"string":{if(!x(e)){m(n,t,"TYPE");return}if(n.bytes+=A(e),n.bytes>n.limits.entryBytesMax){m(n,t,"LIMIT",!0);return}return e}case"object":break;default:m(n,t,"TYPE");return}if(be(n,t,i)){if(typeof e=="object"&&n.ancestors.has(e)){m(n,t,"CYCLE",!0);return}n.ancestors.add(e);try{if(Array.isArray(e)){let s=tt(n,e,t);if(s===void 0)return;let o=[];for(let a=0;a<s;a+=1){let l=Object.getOwnPropertyDescriptor(e,String(a));if(!l||!l.enumerable||"get"in l||"set"in l){m(n,c(t,a),"TYPE");return}let u=ye(n,l.value,c(t,a),i+1);if(u===void 0)return;o.push(u)}for(let a of Reflect.ownKeys(e)){if(a==="length")continue;let l=typeof a=="string"?et(a):void 0;if(l===void 0||l>=s){m(n,t,"UNKNOWN_PROPERTY");return}}return o}if(!w(e)){m(n,t,"TYPE");return}let r={};for(let s of Reflect.ownKeys(e)){if(typeof s!="string"){m(n,t,"TYPE");return}if(!x(s)){m(n,c(t,s),"TYPE");return}if(fe.has(s)){m(n,c(t,s),"UNSAFE_KEY");return}let o=Object.getOwnPropertyDescriptor(e,s);if(!o||!o.enumerable){m(n,c(t,s),"TYPE");return}if("get"in o||"set"in o){m(n,c(t,s),"TYPE");return}let a=ye(n,o.value,c(t,s),i+1);if(a===void 0)return;r[s]=a}return r}finally{n.ancestors.delete(e)}}}}function Ye(n,e,t,i){let r=w(e)?e:void 0;if(!r){m(n,t,"TYPE");return}let s=Object.getOwnPropertyDescriptor(r,"format");if(s!==void 0&&"value"in s&&!C(n,c(t,"format")))return;let o=s&&"value"in s?s.value:void 0;if(typeof o!="string"||!Be.includes(o)){m(n,c(t,"format"),"ENUM");return}if(o==="plain"){let f=T(n,e,t,i,new Set(["format","text"]),["format","text"]);if(f===void 0)return;let E=g(n,f.values.get("text"),c(t,"text"),i+1,"text");return E===void 0?void 0:{format:"plain",text:E}}let a=T(n,e,t,i,new Set(["format","codec","formatVersion","data","plainText"]),["format","codec","formatVersion","data","plainText"]);if(a===void 0)return;let l=g(n,a.values.get("codec"),c(t,"codec"),i+1,"identifier"),u=G(n,a.values.get("formatVersion"),c(t,"formatVersion"),i+1,"safeInteger"),d=ye(n,a.values.get("data"),c(t,"data"),i+1),p=g(n,a.values.get("plainText"),c(t,"plainText"),i+1,"text");if(u!==void 0&&u<0){m(n,c(t,"formatVersion"),"LIMIT");return}if(!(l===void 0||u===void 0||d===void 0||p===void 0))return{format:"structured",codec:l,formatVersion:u,data:d,plainText:p}}function Pt(n,e,t,i,r){let s=T(n,e,t,i,new Set(["kind","body","changes"]),["kind"]);if(s===void 0)return;let o=s.values.get("kind");if(s.values.has("kind")&&!C(n,c(t,"kind")))return;if(typeof o!="string"||!He.includes(o)){m(n,c(t,"kind"),"ENUM");return}let a=o;if(a!==r){m(n,c(t,"kind"),"FAMILY_CONTENT_MISMATCH");return}if(a==="comment"){if(s.values.has("changes")){m(n,c(t,"changes"),"UNKNOWN_PROPERTY");return}if(!s.values.has("body")){m(n,c(t,"body"),"REQUIRED");return}let u=Ye(n,s.values.get("body"),c(t,"body"),i+1);return u===void 0?void 0:{kind:a,body:u}}if(a==="change"){if(s.values.has("body")){m(n,c(t,"body"),"UNKNOWN_PROPERTY");return}if(!s.values.has("changes")){m(n,c(t,"changes"),"REQUIRED");return}let u=ge(n,s.values.get("changes"),c(t,"changes"),i+1,1,n.limits.changesPerEntryMax);if(u===void 0)return;let d=[];for(let p=0;p<u.length;p+=1){let f=Lt(n,u.read(p),c(c(t,"changes"),p),i+2);if(f===void 0)return;d.push(f)}return{kind:a,changes:d}}if(s.values.has("changes")){m(n,c(t,"changes"),"UNKNOWN_PROPERTY");return}let l;if(!(s.values.has("body")&&(l=Ye(n,s.values.get("body"),c(t,"body"),i+1),l===void 0)))return l===void 0?{kind:a}:{kind:a,body:l}}function Nt(n,e){switch(e.kind){case"comment":return{...n,family:"comment",contentState:"visible",content:e};case"change":return{...n,family:"change",contentState:"visible",content:e};case"activity":return{...n,family:"activity",contentState:"visible",content:e}}}function Dt(n,e,t,i){let r=["schemaVersion","id","scope","projectionVersion","family","eventType","recordedAt","occurredAt","audience","actor","initiatedBy","summary","source","contentState"],s=new Set([...r,"content"]),a=T(n,e,t,i,s,["schemaVersion","id","scope","projectionVersion","family","eventType","recordedAt","audience","actor","summary","source","contentState"]);if(a===void 0)return;let l=a.values.get("schemaVersion");if(a.values.has("schemaVersion")&&!C(n,c(t,"schemaVersion")))return;if(l!==he){m(n,c(t,"schemaVersion"),l===void 0?"REQUIRED":"SCHEMA_VERSION_UNSUPPORTED");return}let u=g(n,a.values.get("id"),c(t,"id"),i+1,"identifier"),d=ne(n,a.values.get("scope"),c(t,"scope"),i+1),p=G(n,a.values.get("projectionVersion"),c(t,"projectionVersion"),i+1,"safeInteger");p!==void 0&&p<1&&m(n,c(t,"projectionVersion"),"LIMIT");let f=a.values.get("family");if(a.values.has("family")&&!C(n,c(t,"family")))return;if(typeof f!="string"||!Ve.includes(f)){m(n,c(t,"family"),"ENUM");return}let E=f,M=g(n,a.values.get("eventType"),c(t,"eventType"),i+1,"identifier"),L=g(n,a.values.get("recordedAt"),c(t,"recordedAt"),i+1,"timestamp"),Z=a.values.has("occurredAt")?g(n,a.values.get("occurredAt"),c(t,"occurredAt"),i+1,"timestamp"):void 0;if(a.values.has("occurredAt")&&Z===void 0)return;let H=a.values.get("audience");if(a.values.has("audience")&&!C(n,c(t,"audience")))return;if(typeof H!="string"||!V.includes(H)){m(n,c(t,"audience"),"ENUM");return}let P=qe(n,a.values.get("actor"),c(t,"actor"),i+1),D=a.values.has("initiatedBy")?qe(n,a.values.get("initiatedBy"),c(t,"initiatedBy"),i+1):void 0;if(a.values.has("initiatedBy")&&D===void 0)return;let R=g(n,a.values.get("summary"),c(t,"summary"),i+1,"summary"),U=Vt(n,a.values.get("source"),c(t,"source"),i+1),K=a.values.get("contentState");if(a.values.has("contentState")&&!C(n,c(t,"contentState")))return;if(typeof K!="string"||!_e.includes(K)){m(n,c(t,"contentState"),"ENUM");return}let Le=K;if(u===void 0||d===void 0||p===void 0||p<1||M===void 0||L===void 0||P===void 0||R===void 0||U===void 0)return;let Pe={schemaVersion:he,id:u,scope:d,projectionVersion:p,family:E,eventType:M,recordedAt:L,...Z===void 0?{}:{occurredAt:Z},audience:H,actor:P,...D===void 0?{}:{initiatedBy:D},summary:R,source:U};if(Le==="visible"){if(!a.values.has("content")){m(n,c(t,"content"),"REQUIRED");return}let Ne=Pt(n,a.values.get("content"),c(t,"content"),i+1,E);return Ne===void 0?void 0:Nt(Pe,Ne)}if(a.values.has("content")){m(n,c(t,"content"),"UNKNOWN_PROPERTY");return}return{...Pe,contentState:Le}}function Vt(n,e,t,i){let r=T(n,e,t,i,new Set(["name","eventId"]),["name"]);if(r===void 0)return;let s=g(n,r.values.get("name"),c(t,"name"),i+1,"identifier");if(s===void 0)return;let o={name:s};if(r.values.has("eventId")){let a=g(n,r.values.get("eventId"),c(t,"eventId"),i+1,"identifier");if(a===void 0)return;o.eventId=a}return o}function jt(n,e,t,i){let r=T(n,e,t,i,new Set(["commentAudiences","maxCommentBytes"]),["commentAudiences","maxCommentBytes"]);if(r===void 0)return;let s=ge(n,r.values.get("commentAudiences"),c(t,"commentAudiences"),i+1,0,2);if(s===void 0)return;let o=[];for(let l=0;l<s.length;l+=1){let u=s.read(l);if(typeof u!="string"||!V.includes(u)){m(n,c(c(t,"commentAudiences"),l),"ENUM");return}if(o.includes(u)){m(n,c(c(t,"commentAudiences"),l),"ENUM");return}o.push(u)}let a=G(n,r.values.get("maxCommentBytes"),c(t,"maxCommentBytes"),i+1,"safeInteger");if(a===void 0||a<0||a>n.limits.plainTextBytesMax){a!==void 0&&m(n,c(t,"maxCommentBytes"),"LIMIT");return}return{commentAudiences:o,maxCommentBytes:a}}function nt(n,e){let t=Je(e),i=At(t.limits),r=t.expectedScope===void 0?void 0:Qe(t.expectedScope),s=t.expectedViewId===void 0?void 0:Xe(t.expectedViewId,"expectedViewId"),o=te(i,r);try{return Bt(o,i,n,s)}catch{return m(o,"","TYPE"),S(o)}}function Bt(n,e,t,i){let r=T(n,t,"",1,new Set(["scope","viewId","accessVersion","entries","nextCursor","capabilities"]),["scope","viewId","accessVersion","entries","nextCursor","capabilities"]);if(r===void 0)return S(n);let s=ne(n,r.values.get("scope"),"/scope",2),o=g(n,r.values.get("viewId"),"/viewId",2,"identifier"),a=g(n,r.values.get("accessVersion"),"/accessVersion",2,"identifier");i!==void 0&&o!==void 0&&o!==i&&m(n,"/viewId","VALUE_MISMATCH");let l=r.values.get("entries"),u=ge(n,l,"/entries",2,0,e.pageSizeMax),d=jt(n,r.values.get("capabilities"),"/capabilities",2),p=r.values.get("nextCursor"),f=null;if(p!==null&&(typeof p!="string"||p.length===0||!x(p)||p.length>e.cursorBytesMax||A(p)>e.cursorBytesMax?m(n,"/nextCursor","CURSOR_INVALID"):f=p),s===void 0||o===void 0||a===void 0||u===void 0||d===void 0||p!==null&&f===null)return S(n);let E=[],M=[],L=new Map;for(let P=0;P<u.length&&!n.stopped;P+=1){let D=te(e,s),R=Dt(D,u.read(P),c("/entries",P),1);if(Rt(n,D),n.stopped)break;if(R===void 0||D.issues.length>0)continue;if(B(R)>e.entryBytesMax){m(n,c("/entries",P),"LIMIT");continue}E.push(R);let U=L.get(R.id),K=O(R);if(U){(U.version!==R.projectionVersion||U.canonical!==K)&&m(n,c("/entries",P),"PROJECTION_CONFLICT");continue}L.set(R.id,{version:R.projectionVersion,canonical:K}),M.push(R)}if(n.stopped)return S(n);if(B({scope:s,viewId:o,accessVersion:a,entries:E,nextCursor:f,capabilities:d})>e.pageResponseBytesMax)return m(n,"","LIMIT"),S(n);if(n.issues.length>0)return S(n);let H={scope:s,viewId:o,accessVersion:a,entries:M,nextCursor:f,capabilities:d};return B(H)>e.pageResponseBytesMax?(m(n,"","LIMIT"),S(n)):Ge(H)}function Ft(n,e,t,i){let r=T(n,e,t,i,new Set(["submissionId","scope","entryId","committedAt","projection"]),["submissionId","scope","entryId","committedAt","projection"]);if(r===void 0)return;let s=g(n,r.values.get("submissionId"),c(t,"submissionId"),i+1,"identifier"),o=ne(n,r.values.get("scope"),c(t,"scope"),i+1),a=g(n,r.values.get("entryId"),c(t,"entryId"),i+1,"identifier"),l=g(n,r.values.get("committedAt"),c(t,"committedAt"),i+1,"timestamp"),u=r.values.get("projection");if(typeof u!="string"||!Ue.includes(u)){m(n,c(t,"projection"),"ENUM");return}if(!(s===void 0||o===void 0||a===void 0||l===void 0))return{submissionId:s,scope:o,entryId:a,committedAt:l,projection:u}}function ve(n,e){let t=Je(e),i=t.expectedScope===void 0?void 0:Qe(t.expectedScope),r=t.expectedSubmissionId===void 0?void 0:Xe(t.expectedSubmissionId,"expectedSubmissionId"),s=te({...y},i);try{return _t(s,n,r)}catch{return m(s,"","TYPE"),S(s)}}function _t(n,e,t){let i=w(e)?e:void 0;if(!i)return m(n,"","TYPE"),S(n);let r=Object.getOwnPropertyDescriptor(i,"status"),s=r&&"value"in r?r.value:void 0;if(typeof s!="string"||!Ke.includes(s))return m(n,"/status","ENUM"),S(n);let o;if(s==="committed"){let a=T(n,e,"",1,new Set(["status","receipt"]),["status","receipt"]);if(a===void 0)return S(n);let l=Ft(n,a.values.get("receipt"),"/receipt",2);if(l===void 0)return S(n);o={status:"committed",receipt:l}}else if(s==="pending"){let a=T(n,e,"",1,new Set(["status","retryAfterMs"]),["status"]);if(a===void 0)return S(n);if(a.values.has("retryAfterMs")){let l=G(n,a.values.get("retryAfterMs"),"/retryAfterMs",2,"safeInteger");if(l===void 0||l<0)return l!==void 0&&m(n,"/retryAfterMs","LIMIT"),S(n);o={status:"pending",retryAfterMs:l}}else o={status:"pending"}}else if(s==="rejected"){let a=T(n,e,"",1,new Set(["status","code","message"]),["status","code","message"]);if(a===void 0)return S(n);let l=g(n,a.values.get("code"),"/code",2,"identifier"),u=g(n,a.values.get("message"),"/message",2,"text");if(l===void 0||u===void 0||u.length===0||A(u)>y.errorMessageBytesMax)return u!==void 0&&A(u)>y.errorMessageBytesMax&&m(n,"/message","LIMIT"),u!==void 0&&u.length===0&&m(n,"/message","FORMAT"),S(n);o={status:"rejected",code:l,message:u}}else{if(T(n,e,"",1,new Set(["status"]),["status"])===void 0)return S(n);o={status:s}}return s==="committed"&&o.status==="committed"&&t!==void 0&&o.receipt.submissionId!==t&&m(n,"/receipt/submissionId","VALUE_MISMATCH"),n.issues.length>0?S(n):Ge(o)}var k=Object.freeze([]),Ht="The timeline request failed.",Ut="The timeline response did not satisfy the contract.",Kt="The comment was rejected.",zt=new Set(["committed","rejected"]);function v(n,e){if(!w(n))return;let t=Object.getOwnPropertyDescriptor(n,e);return t&&"value"in t?t.value:void 0}function $(n,e){if(!(n===null||typeof n!="object"&&typeof n!="function"))return n[e]}function Y(n){return typeof n=="string"&&n.length>0&&W(n)<=y.identifierCharsMax&&x(n)&&!j(n)}function qt(n){let e=v(n,"tenantId"),t=v(n,"subject"),i=v(t,"type"),r=v(t,"id");if(!Y(e)||!Y(i)||!Y(r))throw new TypeError("context.scope is not a valid Scope");return b({tenantId:e,subject:{type:i,id:r}})}function it(n){if(!w(n))throw new TypeError("context must be a plain object");let e=v(n,"viewerKey");if(typeof e!="string"||e.length===0||!x(e)||j(e))throw new TypeError("context.viewerKey must be a non-empty string");return b({scope:qt(v(n,"scope")),viewerKey:e})}function $t(n,e){return n.viewerKey===e.viewerKey&&n.scope.tenantId===e.scope.tenantId&&n.scope.subject.type===e.scope.subject.type&&n.scope.subject.id===e.scope.subject.id}function rt(n){if(n===void 0)return b({});if(!w(n))throw new TypeError("filter must be a plain object");let e=v(n,"eventTypes");if(e===void 0)return b({});if(!Array.isArray(e))throw new TypeError("filter.eventTypes must be an array");let t=new Set;for(let i of e){if(!Y(i))throw new TypeError("filter.eventTypes must contain identifiers");t.add(i)}if(t.size>y.filterEventTypesMax)throw new TypeError("filter contains too many event types");return t.size===0?b({}):b({eventTypes:[...t].sort()})}function st(n){return n.eventTypes?n.eventTypes.join("\0"):""}function ie(n,e,t,i,r){if(n===void 0)return e;if(typeof n!="number"||!Number.isSafeInteger(n)||n<t||n>i)throw new TypeError(`${r} must be an integer within its supported LIMITS range`);return n}function F(){return b({phase:"editing",audience:"internal",submissionId:null,body:null,receipt:null,rejection:null,retryAfterMs:null,reconciliationRequired:!1,error:null,checking:!1,autoFollowCount:0,autoFollowStopped:!1})}function z(n){return n.submissionId!==null&&(n.phase==="sending"||n.phase==="pending"||n.phase==="unknown")}function re(n){return zt.has(n.phase)}function Yt(n){return n.replace(/\r\n?/g,`
`)}function Wt(n,e){if(!w(n))throw new TypeError("submit input must be a plain object");let t=v(n,"audience");if(typeof t!="string"||!V.includes(t))throw new TypeError('submit.audience must be "participants" or "internal"');let i=v(n,"body");if(!w(i))throw new TypeError("submit.body must be a plain object");if(v(i,"format")!=="plain")throw new TypeError('submit.body.format must be "plain"');let r=v(i,"text");if(typeof r!="string")throw new TypeError("submit.body.text must be a string");if(!x(r))throw new TypeError("submit.body.text must be valid Unicode text");let s=Yt(r);if(s.trim().length===0)throw new TypeError("submit.body.text must not be empty or whitespace only");if(e===null)throw new TypeError("capabilities are not loaded; refresh before submitting");if(!e.commentAudiences.includes(t))throw new TypeError("submit.audience is not offered by the current capabilities");if(e.maxCommentBytes<=0)throw new TypeError("comment submission is not offered by the current capabilities");let o=Math.min(y.plainTextBytesMax,e.maxCommentBytes);if(A(s)>o)throw new TypeError("submit.body.text exceeds the maximum comment size");return{audience:t,body:b({format:"plain",text:s})}}function Gt(n,e){return n!==null&&O(n)===O(e)}function Jt(n,e){let t=n.length>0&&W(n)<=y.identifierCharsMax&&x(n)&&!j(n)?n:"REJECTED",i=e.length>0&&x(e)&&A(e)<=y.errorMessageBytesMax?e:Kt;return{code:t,message:i}}function Qt(n){if(n===void 0)return;if(n===null||typeof n!="object"&&typeof n!="function"||typeof $(n,"now")!="function"||typeof $(n,"setTimeout")!="function"||typeof $(n,"clearTimeout")!="function")throw new TypeError("submissionScheduler must provide now, setTimeout, and clearTimeout");let e=n;return{now:()=>e.now(),setTimeout:(t,i)=>e.setTimeout(t,i),clearTimeout:t=>e.clearTimeout(t)}}function J(n,e){try{let t=Object.getOwnPropertyDescriptor(n,e);return t&&"value"in t?t.value:void 0}catch{return}}function ot(n){let e="UNAVAILABLE",t=Ht,i,r;if(n!==null&&typeof n=="object"){let o=J(n,"code"),a=J(n,"name")==="TimelineProviderError";typeof o=="string"&&De.includes(o)&&(e=o);let l=J(n,"message");a&&typeof l=="string"&&l.length>0&&x(l)&&!j(l)&&A(l)<=y.errorMessageBytesMax&&(t=l);let u=J(n,"retryAfterMs");typeof u=="number"&&Number.isSafeInteger(u)&&u>=0&&(i=u);let d=J(n,"diagnosticId");Y(d)&&(r=d)}let s={name:"TimelineProviderError",code:e,message:t};return i!==void 0&&(s.retryAfterMs=i),r!==void 0&&(s.diagnosticId=r),b(s)}function q(){return b({name:"TimelineProviderError",code:"CONTRACT_INVALID",message:Ut})}function I(){return b({loadingMore:!1,autoFollowStopped:!1,displayWindow:"latest",retentionReached:!1})}function at(n){let e=0;for(let t of n)e+=B(t);return e}function lt(n){return n.some(e=>e.code==="PROJECTION_CONFLICT")?"PROJECTION_CONFLICT":"PAGE_SERIES_BROKEN"}var Se=class{listCall;submitCall;statusCall;createSubmissionId;pageSize;retentionLimit;maxRetainedBytes;onSubmissionDetached;submissionScheduler;submissionPollIntervalMs;listeners=new Set;state;entryIndex=new Map;seenCursors=new Set;accessBaseline=null;requestSerial=0;operationSerial=0;activeAbort=null;destroyed=!1;submissionEpoch=0;submitSerial=0;statusSerial=0;submitInFlight=!1;statusInFlight=!1;submissionStarting=!1;submissionAbort=null;statusAbort=null;submissionScope=null;detachedSubmissionId=null;autoTimerHandle=null;autoTimerToken=0;constructor(e){let t=e;if(!w(t))throw new TypeError("options must be a plain object");let i=v(t,"provider");if(i===null||typeof i!="object"&&typeof i!="function")throw new TypeError("options.provider must be a TimelineProvider");let r=$(i,"list");if(typeof r!="function")throw new TypeError("options.provider.list must be a function");this.listCall=p=>r.call(i,p);let s=$(i,"submitComment"),o=$(i,"getSubmissionStatus");this.submitCall=typeof s=="function"&&typeof o=="function"?p=>s.call(i,p):null,this.statusCall=typeof o=="function"&&typeof s=="function"?p=>o.call(i,p):null;let a=it(v(t,"context")),l=rt(v(t,"filter")),u=v(t,"createSubmissionId");if(typeof u!="function")throw new TypeError("options.createSubmissionId must be a function");this.createSubmissionId=u,this.submissionScheduler=Qt(v(t,"submissionScheduler")),this.submissionPollIntervalMs=ie(v(t,"submissionPollIntervalMs"),2e3,0,6e5,"submissionPollIntervalMs");let d=v(t,"onSubmissionDetached");if(d!==void 0&&typeof d!="function")throw new TypeError("options.onSubmissionDetached must be a function");this.onSubmissionDetached=d,this.pageSize=ie(v(t,"pageSize"),y.pageSizeDefault,1,y.pageSizeMax,"pageSize"),this.retentionLimit=ie(v(t,"retentionLimit"),y.retainedEntriesMax,1,y.retainedEntriesMax,"retentionLimit"),this.maxRetainedBytes=ie(v(t,"maxRetainedBytes"),y.retainedDtoBytesMax,y.pageResponseBytesMax,y.retainedDtoBytesMax,"maxRetainedBytes"),this.state=Object.freeze({context:a,filter:l,phase:"idle",generations:b({session:0,access:0,list:0}),entries:k,nextCursor:null,capabilities:null,viewId:null,accessVersion:null,retainedBytes:0,pagination:I(),stale:!1,error:null,contractViolation:null,submission:F()})}getState(){return this.state}subscribe(e){return this.destroyed||typeof e!="function"?()=>{}:(this.listeners.add(e),()=>{this.listeners.delete(e)})}async refresh(){if(this.destroyed)return;let e=this.nextOperation(),t=this.detachActiveRequest();this.commit({phase:"loading",generations:this.generations({list:1}),error:null,contractViolation:null,pagination:this.pagination({loadingMore:!1,autoFollowStopped:!1})}),this.abortListRequest(t),this.isOperationCurrent(e)&&(this.notify(),this.isOperationCurrent(e)&&await this.fetchFirstPageSeries(e,!0))}async loadMore(){if(this.destroyed)return;let e=this.state;if(e.pagination.loadingMore||e.phase==="loading"||e.nextCursor===null)return;let t=this.nextOperation(),i=this.detachActiveRequest();if(this.commit({error:null,contractViolation:null,pagination:this.pagination({loadingMore:!0,autoFollowStopped:!1})}),this.abortListRequest(i),!this.isOperationCurrent(t))return;let r=e.nextCursor,s=new Set;if(s.add(r),this.notify(),!this.isOperationCurrent(t))return;let o=r,a=0;for(;;){if(!this.isOperationCurrent(t))return;let l=await this.requestPage(t,o);if(!this.isCurrent(l.token)||!this.isOperationCurrent(t))return;if(!l.ok){await this.handleListError(t,l.error,!1,!0);return}let u=this.validatePage(l.page);if(u===null){await this.seriesBroken(t,"PAGE_SERIES_BROKEN",!0);return}if(!u.ok){await this.seriesBroken(t,lt(u.issues),!0);return}let d=u.value;if(this.state.accessVersion!==null&&d.accessVersion!==this.state.accessVersion){await this.recoverAccess(t,!0);return}if(this.state.viewId!==null&&d.viewId!==this.state.viewId){await this.seriesBroken(t,"PAGE_SERIES_BROKEN",!0);return}if(d.nextCursor!==null&&this.isCursorSeen(d.nextCursor,s)){this.cursorRepeated(t);return}if(d.nextCursor!==null&&s.add(d.nextCursor),d.entries.length===0&&d.nextCursor!==null&&a<y.emptyPageAutoFollowMax){a+=1,o=d.nextCursor;continue}let p=this.mergePage(d);if(p.kind==="conflict"){await this.seriesBroken(t,p.violation,!0);return}if(p.kind==="overflow"){this.update({phase:"error",error:q(),contractViolation:"PAGE_SERIES_BROKEN",pagination:this.pagination({loadingMore:!1}),stale:!1});return}this.applyLoadMore(t,d,p,d.entries.length===0&&d.nextCursor!==null,s);return}}async setContext(e){if(this.destroyed)return;let t=it(e);if($t(t,this.state.context))return;let i=this.nextOperation(),r=this.detachActiveRequest(),s=this.detachSubmissionWork(),o=this.takeDetachment("context-change");this.seenCursors=new Set,this.rebuildIndex(k),this.accessBaseline=null,this.commit({context:t,generations:this.generations({session:1,access:1,list:1}),...this.clearedDisplay(),phase:"loading",stale:!1,error:null,contractViolation:null,pagination:I(),submission:F()}),this.notifyDetachment(o),this.abortListRequest(r),this.disposeSubmissionWork(s),this.isOperationCurrent(i)&&(this.notify(),this.isOperationCurrent(i)&&await this.fetchFirstPageSeries(i,!0))}async setFilter(e){if(this.destroyed)return;let t=rt(e);if(st(t)===st(this.state.filter))return;let i=this.nextOperation(),r=this.detachActiveRequest();this.seenCursors=new Set,this.rebuildIndex(k),this.commit({filter:t,generations:this.generations({list:1}),...this.clearedDisplay(),phase:"loading",stale:!1,error:null,contractViolation:null,pagination:I()}),this.abortListRequest(r),this.isOperationCurrent(i)&&(this.notify(),this.isOperationCurrent(i)&&await this.fetchFirstPageSeries(i,!0))}async submit(e){if(this.destroyed||z(this.state.submission)||this.submissionStarting)return;if(this.submitCall===null||this.statusCall===null)throw new ee;let t=Wt(e,this.state.capabilities),i=this.submissionEpoch;this.submissionStarting=!0;let r;try{r=this.createSubmissionId()}finally{this.submissionStarting=!1}if(this.destroyed||i!==this.submissionEpoch)return;if(!Y(r))throw new TypeError("createSubmissionId() must return a valid identifier");let s=this.submissionAbort,o=this.statusAbort;this.submissionAbort=null,this.statusAbort=null,this.submitInFlight=!1,this.statusInFlight=!1,this.submitSerial+=1,this.statusSerial+=1;let a=b({tenantId:this.state.context.scope.tenantId,subject:b({type:this.state.context.scope.subject.type,id:this.state.context.scope.subject.id})}),l=this.submissionEpoch+=1;this.submissionScope=a,this.detachedSubmissionId=null,this.update({contractViolation:this.state.contractViolation?.startsWith("SUBMISSION_")?null:this.state.contractViolation,submission:b({phase:"sending",audience:t.audience,submissionId:r,body:t.body,receipt:null,rejection:null,retryAfterMs:null,reconciliationRequired:!1,error:null,checking:!1,autoFollowCount:0,autoFollowStopped:!1})}),this.abortQuietly(s),this.abortQuietly(o),!(this.destroyed||!this.isSubmissionAttemptCurrent(l,r))&&await this.sendSubmission({epoch:l,submissionId:r,scope:a,audience:t.audience,body:t.body})}async resolveSubmission(){if(this.destroyed)return;let e=this.state.submission;!z(e)||e.submissionId===null||this.statusInFlight||this.statusCall===null||await this.performStatusLookup()}async retrySubmission(){if(this.destroyed)return;let e=this.state.submission;if(e.phase!=="unknown"||e.submissionId===null||e.body===null||e.reconciliationRequired||this.statusInFlight||this.submitInFlight||this.submitCall===null||this.statusCall===null)return;let t=this.submissionEpoch,i=e.submissionId,r=await this.performStatusLookup();if(this.destroyed||r!=="unknown"||!this.isSubmissionAttemptCurrent(t,i))return;let s=this.state.submission;if(s.submissionId===null||s.submissionId!==i||s.body===null||s.phase!=="unknown"||s.reconciliationRequired||this.statusInFlight||this.submitInFlight||this.submissionScope===null)return;let o=this.submissionScope;if(o===null)return;let a=this.submissionEpoch,l=s.submissionId,u=s.audience,d=s.body,p=this.clearAutoTimer();this.destroyed||this.statusInFlight||this.submitInFlight||p!==this.autoTimerToken||a!==this.submissionEpoch||l!==this.state.submission.submissionId||await this.sendSubmission({epoch:a,submissionId:l,scope:o,audience:u,body:d})}invalidate(e){if(this.destroyed)return;let t=v(e,"reason");if(t!=="access"&&t!=="data")throw new TypeError('invalidate.reason must be "access" or "data"');if(t==="data"){this.state.stale?this.notify():this.update({stale:!0});return}this.nextOperation();let i=this.detachActiveRequest(),r=this.detachSubmissionWork(),s=this.takeDetachment("access");this.seenCursors=new Set,this.rebuildIndex(k),this.accessBaseline=null,this.commit({...this.clearedDisplay(),generations:this.generations({access:1}),phase:"idle",stale:!1,error:null,contractViolation:null,pagination:I(),submission:F()}),this.notifyDetachment(s),this.abortListRequest(i),this.disposeSubmissionWork(r),this.notify()}destroy(){if(this.destroyed)return;this.destroyed=!0,this.nextOperation();let e=this.detachActiveRequest(),t=this.detachSubmissionWork(),i=this.takeDetachment("destroy");this.listeners.clear(),this.accessBaseline=null,this.rebuildIndex(k),this.seenCursors=new Set,this.state=Object.freeze({...this.state,...this.clearedDisplay(),phase:"destroyed",stale:!1,error:null,contractViolation:null,pagination:I(),submission:F()}),this.notifyDetachment(i),this.abortListRequest(e),this.disposeSubmissionWork(t)}generations(e){return b({session:this.state.generations.session+(e.session??0),access:this.state.generations.access+(e.access??0),list:this.state.generations.list+(e.list??0)})}pagination(e){return b({...this.state.pagination,...e})}effectivePageSize(){return Math.min(this.pageSize,this.retentionLimit)}validatePage(e){try{return nt(e,{expectedScope:this.state.context.scope,limits:{pageSizeMax:this.effectivePageSize()}})}catch{return null}}commit(e){this.state=Object.freeze({...this.state,...e})}update(e){this.commit(e),this.notify()}notify(){if(!this.destroyed)for(let e of[...this.listeners]){if(this.destroyed)return;try{e(this.state)}catch{}}}nextOperation(){return this.operationSerial+=1,this.operationSerial}detachActiveRequest(){let e=this.activeAbort;return this.activeAbort=null,this.requestSerial+=1,e}abortListRequest(e){this.abortQuietly(e)}abortQuietly(e){if(e!==null)try{e.abort()}catch{}}detachSubmissionWork(){this.submissionEpoch+=1,this.submitSerial+=1,this.statusSerial+=1,this.submitInFlight=!1,this.statusInFlight=!1;let e=this.submissionAbort,t=this.statusAbort;this.submissionAbort=null,this.statusAbort=null;let i=this.autoTimerHandle;return this.autoTimerHandle=null,this.autoTimerToken+=1,{submission:e,status:t,timer:i}}disposeSubmissionWork(e){if(this.abortQuietly(e.submission),this.abortQuietly(e.status),this.submissionScheduler!==void 0&&e.timer!==null)try{this.submissionScheduler.clearTimeout(e.timer)}catch{}}isOperationCurrent(e){return!this.destroyed&&e===this.operationSerial}isCurrent(e){return!this.destroyed&&e===this.requestSerial}async requestPage(e,t){let i=this.detachActiveRequest();if(this.abortListRequest(i),!this.isOperationCurrent(e))return{token:-1,ok:!1,error:null};let r=new AbortController;this.activeAbort=r;let s=this.requestSerial+=1,o={scope:this.state.context.scope,filter:this.state.filter,limit:this.effectivePageSize(),signal:r.signal,...t===void 0?{}:{cursor:t}};try{let a=await this.listCall(Object.freeze(o));return{token:s,ok:!0,page:a}}catch(a){return{token:s,ok:!1,error:a}}}async fetchFirstPageSeries(e,t){let i,r=0,s=null,o=null,a=new Set;for(;;){if(!this.isOperationCurrent(e))return;let l=await this.requestPage(e,i);if(!this.isCurrent(l.token)||!this.isOperationCurrent(e))return;if(!l.ok){await this.handleListError(e,l.error,!0,t);return}let u=this.validatePage(l.page);if(u===null){this.firstPageInvalid(e,"PAGE_SERIES_BROKEN");return}if(!u.ok){this.firstPageInvalid(e,lt(u.issues));return}let d=u.value;if(this.accessBaseline!==null&&d.accessVersion!==this.accessBaseline||o!==null&&d.accessVersion!==o){await this.recoverAccess(e,t);return}if(s!==null&&d.viewId!==s){await this.seriesBroken(e,"PAGE_SERIES_BROKEN",t);return}if(s=d.viewId,o=d.accessVersion,d.nextCursor!==null&&a.has(d.nextCursor)){this.cursorRepeated(e);return}if(d.nextCursor!==null&&a.add(d.nextCursor),d.entries.length===0&&d.nextCursor!==null&&r<y.emptyPageAutoFollowMax){r+=1,i=d.nextCursor;continue}this.acceptFirstPage(e,d,d.entries.length===0&&d.nextCursor!==null,a);return}}acceptFirstPage(e,t,i,r){if(!this.isOperationCurrent(e))return;let s=at(t.entries);if(t.entries.length>this.retentionLimit||s>this.maxRetainedBytes){this.firstPageInvalid(e,"PAGE_SERIES_BROKEN");return}this.seenCursors=r,this.rebuildIndex(t.entries),this.accessBaseline=t.accessVersion,this.update({entries:t.entries,nextCursor:t.nextCursor,capabilities:t.capabilities,viewId:t.viewId,accessVersion:t.accessVersion,retainedBytes:s,phase:"ready",stale:!1,error:null,contractViolation:null,pagination:b({loadingMore:!1,autoFollowStopped:i,displayWindow:"latest",retentionReached:this.retentionReached(t.entries.length,s)})})}firstPageInvalid(e,t){this.isOperationCurrent(e)&&(this.seenCursors=new Set,this.rebuildIndex(k),this.update({...this.clearedDisplay(),phase:"error",stale:!1,error:q(),contractViolation:t,pagination:I()}))}async handleListError(e,t,i,r){if(!this.isOperationCurrent(e))return;let s=ot(t);if(s.code==="VIEW_CHANGED"&&r){await this.recoverAccess(e,!0);return}if(s.code==="ACCESS_DENIED"||s.code==="SESSION_EXPIRED"||s.code==="VIEW_CHANGED"){let o=this.detachActiveRequest(),a=this.detachSubmissionWork(),l=this.takeDetachment("access");if(this.seenCursors=new Set,this.rebuildIndex(k),this.accessBaseline=null,this.commit({...this.clearedDisplay(),generations:this.generations({access:1,...s.code==="SESSION_EXPIRED"?{session:1}:{}}),phase:"error",stale:!1,error:s,contractViolation:null,pagination:I(),submission:F()}),this.notifyDetachment(l),this.abortListRequest(o),this.disposeSubmissionWork(a),!this.isOperationCurrent(e))return;this.notify();return}if(s.code==="CURSOR_EXPIRED"){this.seenCursors=new Set,this.update({phase:"error",stale:!1,error:s,contractViolation:null,nextCursor:null,pagination:this.pagination({loadingMore:!1,autoFollowStopped:!0})});return}if(s.code==="UNAVAILABLE"||s.code==="RATE_LIMITED"){this.update({phase:"error",stale:this.state.entries.length>0,error:s,contractViolation:null,pagination:this.pagination({loadingMore:!1})});return}if(!i){this.seenCursors=new Set,this.update({phase:"error",stale:!1,error:s,contractViolation:s.code==="CONTRACT_INVALID"?"PAGE_SERIES_BROKEN":null,nextCursor:null,pagination:this.pagination({loadingMore:!1,autoFollowStopped:!0})});return}this.seenCursors=new Set,this.rebuildIndex(k),this.update({...this.clearedDisplay(),phase:"error",stale:!1,error:s,contractViolation:null,pagination:I()})}async recoverAccess(e,t){if(!this.isOperationCurrent(e))return;let i=this.detachActiveRequest(),r=this.detachSubmissionWork(),s=this.takeDetachment("access");if(this.seenCursors=new Set,this.rebuildIndex(k),this.accessBaseline=null,this.commit({...this.clearedDisplay(),generations:this.generations({access:1,list:1}),phase:"loading",stale:!1,error:null,contractViolation:null,pagination:I(),submission:F()}),this.notifyDetachment(s),this.abortListRequest(i),this.disposeSubmissionWork(r),!!this.isOperationCurrent(e)&&(this.notify(),!!this.isOperationCurrent(e))){if(!t){this.update({phase:"error",error:q(),contractViolation:null});return}await this.fetchFirstPageSeries(e,!1)}}async seriesBroken(e,t,i){if(!this.isOperationCurrent(e))return;let r=this.detachActiveRequest();if(this.seenCursors=new Set,this.rebuildIndex(k),this.commit({...this.clearedDisplay(),generations:this.generations({list:1}),phase:"loading",stale:!1,error:null,contractViolation:t,pagination:I()}),this.abortListRequest(r),!!this.isOperationCurrent(e)&&(this.notify(),!!this.isOperationCurrent(e))){if(!i){this.update({phase:"error",error:q(),nextCursor:null,pagination:this.pagination({loadingMore:!1,autoFollowStopped:!0})});return}await this.fetchFirstPageSeries(e,!1)}}isCursorSeen(e,t){return this.seenCursors.has(e)||t.has(e)}cursorRepeated(e){this.isOperationCurrent(e)&&(this.seenCursors=new Set,this.update({phase:"error",stale:!1,error:q(),contractViolation:"CURSOR_REPEATED",nextCursor:null,pagination:this.pagination({loadingMore:!1,autoFollowStopped:!0})}))}mergePage(e){let t=[],i=0;for(let a of e.entries){let l=this.entryIndex.get(a.id);if(l){let u=O(a);if(l.version!==a.projectionVersion)return{kind:"conflict",violation:"PAGE_SERIES_BROKEN"};if(l.canonical!==u)return{kind:"conflict",violation:"PROJECTION_CONFLICT"};continue}t.push(a),i+=B(a)}let r=at(e.entries);if(e.entries.length>this.retentionLimit||r>this.maxRetainedBytes)return{kind:"overflow"};let s=[...this.state.entries,...t],o=this.state.retainedBytes+i;return s.length>this.retentionLimit||o>this.maxRetainedBytes?{kind:"replace",entries:e.entries,bytes:r,displayWindow:"older",retentionReached:this.retentionReached(e.entries.length,r)}:{kind:"append",entries:Object.freeze(s),bytes:o,added:t,displayWindow:this.state.pagination.displayWindow,retentionReached:this.retentionReached(s.length,o)}}applyLoadMore(e,t,i,r,s){if(this.isOperationCurrent(e)){for(let o of s)this.seenCursors.add(o);if(i.kind==="replace")this.rebuildIndex(i.entries);else for(let o of i.added)this.entryIndex.set(o.id,{version:o.projectionVersion,canonical:O(o)});this.update({entries:i.entries,nextCursor:t.nextCursor,capabilities:t.capabilities,retainedBytes:i.bytes,phase:"ready",stale:!1,error:null,contractViolation:null,pagination:b({loadingMore:!1,autoFollowStopped:r,displayWindow:i.displayWindow,retentionReached:i.retentionReached})})}}retentionReached(e,t){return e>=this.retentionLimit||t>=this.maxRetainedBytes}rebuildIndex(e){this.entryIndex=new Map;for(let t of e)this.entryIndex.set(t.id,{version:t.projectionVersion,canonical:O(t)})}clearedDisplay(){return{entries:k,nextCursor:null,capabilities:null,viewId:null,accessVersion:null,retainedBytes:0}}isSubmissionAttemptCurrent(e,t){return!this.destroyed&&e===this.submissionEpoch&&this.state.submission.submissionId===t}isStatusCurrent(e,t,i){return this.isSubmissionAttemptCurrent(e,t)&&i===this.statusSerial}updateSubmission(e){this.update({submission:b({...this.state.submission,...e})})}async sendSubmission(e){if(this.destroyed||this.submitCall===null||!this.isSubmissionAttemptCurrent(e.epoch,e.submissionId)||(this.clearAutoTimer(),this.destroyed||!this.isSubmissionAttemptCurrent(e.epoch,e.submissionId)))return;let t=this.submitSerial+=1,i=new AbortController;this.submissionAbort=i,this.submitInFlight=!0;let r=Object.freeze({scope:e.scope,submissionId:e.submissionId,audience:e.audience,body:e.body,signal:i.signal}),s;try{s=await this.submitCall(r)}catch(a){if(!this.isSubmissionAttemptCurrent(e.epoch,e.submissionId)||t!==this.submitSerial||(this.submitInFlight=!1,this.submissionAbort=null,re(this.state.submission)))return;this.handleSubmissionFailure(a,"submit",e.epoch,e.submissionId);return}if(!this.isSubmissionAttemptCurrent(e.epoch,e.submissionId)||t!==this.submitSerial)return;this.submitInFlight=!1,this.submissionAbort=null;let o;try{o=ve(s,{expectedScope:e.scope,expectedSubmissionId:e.submissionId})}catch{this.applyInvalidReceipt(e.epoch,e.submissionId);return}if(!o.ok){this.applyInvalidReceipt(e.epoch,e.submissionId);return}this.applyStatus(o.value,"submit",e.epoch,e.submissionId)}async performStatusLookup(){let e=this.state.submission,t=e.submissionId;if(t===null||!z(e)||this.statusCall===null||this.destroyed||this.statusInFlight)return"superseded";let i=this.submissionEpoch,r=this.submissionScope??this.state.context.scope;if(this.clearAutoTimer(),this.destroyed||this.statusInFlight||!this.isSubmissionAttemptCurrent(i,t))return"superseded";let s=this.statusSerial+=1,o=new AbortController;if(this.statusAbort=o,this.statusInFlight=!0,this.updateSubmission({checking:!0,error:null}),!this.isStatusCurrent(i,t,s))return s===this.statusSerial&&(this.statusInFlight=!1,this.statusAbort=null),"superseded";let a;try{a=await this.statusCall(Object.freeze({scope:r,submissionId:t,signal:o.signal}))}catch(u){return!this.isStatusCurrent(i,t,s)||(this.statusInFlight=!1,this.statusAbort=null,re(this.state.submission))?"superseded":(this.handleSubmissionFailure(u,"status",i,t),"error")}if(!this.isStatusCurrent(i,t,s))return"superseded";this.statusInFlight=!1,this.statusAbort=null;let l;try{l=ve(a,{expectedScope:r,expectedSubmissionId:t})}catch{return this.applyInvalidReceipt(i,t),"invalid"}return l.ok?this.applyStatus(l.value,"status",i,t):(this.applyInvalidReceipt(i,t),"invalid")}applyStatus(e,t,i,r){if(!this.isSubmissionAttemptCurrent(i,r))return"superseded";let s=this.state.submission,o=re(s);if(e.status==="committed")return o?s.phase==="committed"&&Gt(s.receipt,e.receipt)?(this.finishLateResult(i,r),"committed"):(this.terminalConflict(i,r),"committed"):(this.updateSubmission({phase:"committed",receipt:e.receipt,rejection:null,body:null,retryAfterMs:null,reconciliationRequired:!1,error:null,checking:!1,autoFollowStopped:!1}),this.afterTerminal(t,i,r),"committed");if(e.status==="rejected"){let a=b(Jt(e.code,e.message));return o?s.phase==="rejected"&&s.rejection!==null&&s.rejection.code===a.code&&s.rejection.message===a.message?(this.finishLateResult(i,r),"rejected"):(this.terminalConflict(i,r),"rejected"):(this.updateSubmission({phase:"rejected",receipt:null,rejection:a,body:null,retryAfterMs:null,reconciliationRequired:!1,error:null,checking:!1,autoFollowStopped:!1}),this.afterTerminal(t,i,r),"rejected")}return o?(this.finishLateResult(i,r),s.phase==="committed"?"committed":"rejected"):s.reconciliationRequired?(this.finishLateResult(i,r),s.phase==="expired"?"expired":s.phase==="pending"?"pending":"unknown"):e.status==="pending"?(this.updateSubmission({phase:"pending",retryAfterMs:e.retryAfterMs??null,reconciliationRequired:!1,error:null,checking:!1}),this.scheduleAutoFollow(e.retryAfterMs??0,i,r),"pending"):e.status==="unknown"?(this.updateSubmission({phase:"unknown",retryAfterMs:null,error:null,checking:!1}),this.scheduleAutoFollow(0,i,r),"unknown"):(this.clearAutoTimer(),this.isSubmissionAttemptCurrent(i,r)?(this.updateSubmission({phase:"expired",body:null,retryAfterMs:null,error:null,checking:!1,reconciliationRequired:!0,autoFollowStopped:!0}),"expired"):"superseded")}finishLateResult(e,t){this.isSubmissionAttemptCurrent(e,t)&&this.state.submission.checking&&!this.statusInFlight&&this.updateSubmission({checking:!1})}terminalConflict(e,t){if(!this.isSubmissionAttemptCurrent(e,t)||(this.clearAutoTimer(),!this.isSubmissionAttemptCurrent(e,t)))return;let i=this.state.submission;this.update({contractViolation:"SUBMISSION_TERMINAL_CONFLICT",submission:b({...i,checking:!1,reconciliationRequired:!0,autoFollowStopped:!0})})}applyInvalidReceipt(e,t){if(this.isSubmissionAttemptCurrent(e,t)){if(re(this.state.submission)){this.finishLateResult(e,t);return}if(this.state.submission.reconciliationRequired){this.finishLateResult(e,t);return}this.clearAutoTimer(),this.isSubmissionAttemptCurrent(e,t)&&this.update({contractViolation:"SUBMISSION_RECEIPT_INVALID",submission:b({...this.state.submission,phase:"unknown",receipt:null,rejection:null,retryAfterMs:null,reconciliationRequired:!0,error:q(),checking:!1,autoFollowStopped:!0})})}}handleSubmissionFailure(e,t,i,r){if(!this.isSubmissionAttemptCurrent(i,r))return;let s=ot(e);if(s.code==="ACCESS_DENIED"||s.code==="SESSION_EXPIRED"||s.code==="VIEW_CHANGED"){this.handleSubmissionAccessFailure(s,s.code==="SESSION_EXPIRED");return}if(this.state.submission.reconciliationRequired){this.finishLateResult(i,r);return}if(s.code==="RECONCILIATION_REQUIRED"||s.code==="IDEMPOTENCY_CONFLICT"||s.code==="CONTRACT_INVALID"){if(this.clearAutoTimer(),!this.isSubmissionAttemptCurrent(i,r))return;this.updateSubmission({phase:"unknown",retryAfterMs:null,error:s,checking:!1,reconciliationRequired:!0,autoFollowStopped:!0});return}let o=t==="submit"?"unknown":this.state.submission.phase==="pending"?"pending":"unknown",a=s.retryAfterMs??(t==="status"?this.state.submission.retryAfterMs:null);this.updateSubmission({phase:o,retryAfterMs:a,error:s,checking:!1}),this.scheduleAutoFollow(a??0,i,r)}handleSubmissionAccessFailure(e,t){let i=this.detachActiveRequest(),r=this.detachSubmissionWork(),s=this.takeDetachment("access");this.nextOperation(),this.seenCursors=new Set,this.rebuildIndex(k),this.accessBaseline=null,this.commit({...this.clearedDisplay(),generations:this.generations({access:1,...t?{session:1}:{}}),phase:"error",stale:!1,error:e,contractViolation:null,pagination:I(),submission:F()}),this.notifyDetachment(s),this.abortListRequest(i),this.disposeSubmissionWork(r),this.notify()}afterTerminal(e,t,i){if(!this.isSubmissionAttemptCurrent(t,i))return;let r=e==="status"?this.submissionAbort:this.statusAbort;this.clearAutoTimer(),this.abortQuietly(r)}clearAutoTimer(){this.autoTimerToken+=1;let e=this.autoTimerToken,t=this.autoTimerHandle;return this.autoTimerHandle=null,this.clearSchedulerHandle(t),e}clearSchedulerHandle(e){if(!(e===null||this.submissionScheduler===void 0))try{this.submissionScheduler.clearTimeout(e)}catch{}}scheduleAutoFollow(e,t,i){let r=this.submissionScheduler;if(r===void 0||this.destroyed)return;let s=this.state.submission;if(!z(s)||s.submissionId!==i||s.reconciliationRequired)return;if(s.autoFollowCount>=y.statusPollMax){s.autoFollowStopped||this.updateSubmission({autoFollowStopped:!0});return}if(this.statusInFlight)return;let o=this.clearAutoTimer();if(this.destroyed||o!==this.autoTimerToken||this.statusInFlight)return;let a=Math.max(this.submissionPollIntervalMs,e,0),l;try{l=r.now()}catch{return}if(this.destroyed||o!==this.autoTimerToken||this.statusInFlight)return;let u=l+a,d;try{d=r.setTimeout(()=>{this.fireAutoFollow(o,u,t,i)},a)}catch{return}if(this.destroyed||o!==this.autoTimerToken){this.clearSchedulerHandle(d);return}this.autoTimerHandle=d}fireAutoFollow(e,t,i,r){if(this.destroyed||e!==this.autoTimerToken)return;this.autoTimerHandle=null;let s=this.submissionScheduler;if(s===void 0)return;let o;try{o=s.now()}catch{return}if(this.destroyed||e!==this.autoTimerToken)return;if(o<t){let l;try{l=s.setTimeout(()=>this.fireAutoFollow(e,t,i,r),t-o)}catch{return}if(this.destroyed||e!==this.autoTimerToken){this.clearSchedulerHandle(l);return}this.autoTimerHandle=l;return}let a=this.state.submission;if(!(i!==this.submissionEpoch||a.submissionId!==r||!z(a)||a.reconciliationRequired)){if(a.autoFollowCount>=y.statusPollMax){a.autoFollowStopped||this.updateSubmission({autoFollowStopped:!0});return}if(this.updateSubmission({autoFollowCount:a.autoFollowCount+1}),!(this.destroyed||i!==this.submissionEpoch||this.state.submission.submissionId!==r)){if(this.statusInFlight||e!==this.autoTimerToken){this.state.submission.autoFollowCount===a.autoFollowCount+1&&this.updateSubmission({autoFollowCount:a.autoFollowCount});return}this.performStatusLookup().catch(()=>{})}}}takeDetachment(e){let t=this.state.submission;if(!z(t)||t.submissionId===null||this.detachedSubmissionId===t.submissionId)return null;this.detachedSubmissionId=t.submissionId;let i=this.submissionScope??this.state.context.scope;return this.submissionScope=null,Object.freeze({scope:i,submissionId:t.submissionId,reason:e})}notifyDetachment(e){if(!(e===null||!this.onSubmissionDetached))try{this.onSubmissionDetached(e)}catch{}}};function Te(n){return new Se(n)}var ut=new Map,Xt=Date.UTC(2e3,0,1,12),dt=new Map,Zt=(()=>{let n=new Date(0);return n.setUTCFullYear(1,0,3),n.setUTCHours(0,0,0,0),n.getTime()})();function _(n){if(typeof n!="string"||n.trim()==="")return"en";try{return Intl.getCanonicalLocales(n)[0]??"en"}catch{return"en"}}function N(n){if(typeof n!="string"||n.trim()==="")return"UTC";try{return new Intl.DateTimeFormat("en",{timeZone:n}).format(0),n}catch{return"UTC"}}function se(n,e,t){let i=`${n}\0${e}\0${t}`,r=ut.get(i);if(r)return r;let s=n==="exact"||n==="exact-era"?{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",timeZoneName:"short",timeZone:t}:n==="day"||n==="day-era"?{weekday:"long",year:"numeric",month:"long",day:"numeric",timeZone:t}:{year:"numeric",month:"2-digit",day:"2-digit",era:"short",calendar:"gregory",numberingSystem:"latn",timeZone:t},o=n==="exact-era"||n==="day-era"?{...s,era:"short"}:s,a=new Intl.DateTimeFormat(e,o);return ut.set(i,a),a}function Ee(n){let e=Date.parse(n);return Number.isFinite(e)?e:null}function en(n){let e=n.find(t=>t.type==="era")?.value;return e||null}function we(n,e){try{let t=se("day-key","en",e).formatToParts(n),i=t.find(o=>o.type==="year")?.value??"",r=t.find(o=>o.type==="month")?.value??"",s=t.find(o=>o.type==="day")?.value??"";return!i||!r||!s?null:{year:i,month:r,day:s,era:en(t)}}catch{return null}}function ct(n){let e=dt.get(n);if(e!==void 0)return e;let i=we(Xt,n)?.era??null;return dt.set(n,i),i}function tn(n,e){if(n>=Zt)return!1;let t=we(n,e);if(t?.era==null)return!1;let i=ct(e);return i!==null&&t.era!==i}function nn(n){let e=Number(n);if(!Number.isSafeInteger(e)||e<=0)return null;let t=1-e;return t===0?"0000":`-${String(-t).padStart(4,"0")}`}function rn(n){return n==="gregory"||n==="iso8601"}function mt(n,e,t,i){if(!tn(i,t))return n;try{let r=se(n,e,t).resolvedOptions().calendar;if(rn(r))return n==="exact"?"exact-era":"day-era"}catch{}return n}function oe(n,e,t){let i=Ee(n);if(i===null)return n;try{return se(mt("exact",e,t,i),e,t).format(i)}catch{return n}}function pt(n,e,t){let i=Ee(n);if(i===null)return n;try{return se(mt("day",e,t,i),e,t).format(i)}catch{return n}}function ht(n,e){let t=Ee(n);if(t===null)return n;try{let r=we(t,e);if(r){let s=ct(e);if(r.era!==null&&s!==null&&r.era!==s){let o=nn(r.year);if(o!==null)return`${o}-${r.month}-${r.day}`}return`${r.year}-${r.month}-${r.day}`}}catch{}return/^(\d{4}-\d{2}-\d{2})/.exec(n)?.[1]??n}var Ce=`
:host {
  --tk-bg: oklch(0.995 0 0);
  --tk-surface: oklch(1 0 0);
  --tk-text: oklch(0.24 0.012 279);
  --tk-muted: oklch(0.46 0.014 279);
  --tk-border: oklch(0.88 0.01 279);
  --tk-control-border: oklch(0.62 0.02 279);
  --tk-accent: oklch(0.445 0.206 279.1);
  --tk-internal-bg: oklch(0.965 0.012 279);
  --tk-internal-border: oklch(0.85 0.035 279);
  --tk-on-accent: oklch(0.99 0 0);
  --tk-radius: 8px;
  color-scheme: light;
  display: block;
  container-type: inline-size;
  background: var(--timeline-background, var(--tk-bg));
  color: var(--timeline-text, var(--tk-text));
  font-family: var(
    --timeline-font-family,
    system-ui,
    -apple-system,
    "Segoe UI",
    "Hiragino Kaku Gothic ProN",
    "Noto Sans JP",
    sans-serif
  );
  font-size: 1rem;
  line-height: 1.55;
  -webkit-text-size-adjust: 100%;
  text-align: start;
}

:host([theme="dark"]) {
  --tk-bg: oklch(0.18 0.01 279);
  --tk-surface: oklch(0.22 0.012 279);
  --tk-text: oklch(0.94 0.006 279);
  --tk-muted: oklch(0.78 0.012 279);
  --tk-border: oklch(0.36 0.015 279);
  --tk-control-border: oklch(0.58 0.02 279);
  --tk-accent: oklch(0.76 0.15 279);
  --tk-internal-bg: oklch(0.26 0.022 279);
  --tk-internal-border: oklch(0.44 0.045 279);
  --tk-on-accent: oklch(0.18 0.01 279);
  color-scheme: dark;
}

@media (prefers-color-scheme: dark) {
  :host(:not([theme="light"]):not([theme="dark"])) {
    --tk-bg: oklch(0.18 0.01 279);
    --tk-surface: oklch(0.22 0.012 279);
    --tk-text: oklch(0.94 0.006 279);
    --tk-muted: oklch(0.78 0.012 279);
    --tk-border: oklch(0.36 0.015 279);
    --tk-control-border: oklch(0.58 0.02 279);
    --tk-accent: oklch(0.76 0.15 279);
    --tk-internal-bg: oklch(0.26 0.022 279);
    --tk-internal-border: oklch(0.44 0.045 279);
    --tk-on-accent: oklch(0.18 0.01 279);
    color-scheme: dark;
  }
}

[hidden] {
  display: none !important;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

.root {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.header {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding-block: 0.125rem 0.75rem;
  border-bottom: 1px solid var(--timeline-border, var(--tk-border));
}

.header-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.75rem;
}

.heading {
  margin: 0;
  font-size: 1.0625rem;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--timeline-text, var(--tk-text));
}

.controls {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.5rem;
  min-width: 0;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}

.field-label {
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--timeline-muted, var(--tk-muted));
}

.field-hint {
  margin: 0;
  font-size: 0.75rem;
  color: var(--timeline-muted, var(--tk-muted));
}

select,
button {
  font: inherit;
  font-size: 0.875rem;
  color: var(--timeline-text, var(--tk-text));
  background: var(--timeline-surface, var(--tk-surface));
  border: 1px solid var(--timeline-control-border, var(--tk-control-border));
  border-radius: 6px;
  min-height: 2.25rem;
  padding: 0.375rem 0.625rem;
}

select {
  max-width: 15rem;
  min-width: 0;
}

button {
  cursor: pointer;
  padding-inline: 0.75rem;
}

button:hover:not(:disabled) {
  border-color: var(--timeline-accent, var(--tk-accent));
}

button:disabled {
  cursor: default;
  color: var(--timeline-muted, var(--tk-muted));
  border-color: var(--timeline-border, var(--tk-border));
}

button:focus-visible,
select:focus-visible {
  outline: 2px solid var(--timeline-accent, var(--tk-accent));
  outline-offset: 2px;
}

.status {
  margin: 0.5rem 0 0;
  font-size: 0.8125rem;
  color: var(--timeline-muted, var(--tk-muted));
  overflow-wrap: anywhere;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  padding-block: 0.75rem 0.25rem;
}

.group {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 0;
}

.group-heading {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--timeline-muted, var(--tk-muted));
}

.group-list {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.entry {
  min-width: 0;
}

.entry.family-comment {
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--timeline-border, var(--tk-border));
  border-radius: var(--timeline-radius, var(--tk-radius));
  background: var(--timeline-surface, var(--tk-surface));
}

.entry.family-comment.internal {
  background: var(--timeline-internal-background, var(--tk-internal-bg));
  border-color: var(--tk-internal-border);
}

.entry.family-activity,
.entry.family-change {
  padding-block: 0.75rem 0;
  border-top: 1px solid var(--timeline-border, var(--tk-border));
}

.group-list > .entry.family-activity:first-child,
.group-list > .entry.family-change:first-child {
  border-top: 0;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.125rem 0.625rem;
  margin: 0 0 0.375rem;
  font-size: 0.8125rem;
  color: var(--timeline-muted, var(--tk-muted));
}

.actor {
  font-weight: 600;
  color: var(--timeline-text, var(--tk-text));
}

.audience {
  padding: 0 0.4375rem;
  border: 1px solid var(--tk-internal-border);
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--timeline-text, var(--tk-text));
  white-space: nowrap;
}

.entry.family-comment.internal .audience {
  background: var(--timeline-internal-background, var(--tk-internal-bg));
  border-color: var(--tk-internal-border);
}

.time {
  font-variant-numeric: tabular-nums;
}

.details {
  margin-inline-start: auto;
  min-height: 1.5rem;
  padding: 0.125rem 0.25rem;
  border: 0;
  background: none;
  color: var(--timeline-accent, var(--tk-accent));
  font-size: 0.8125rem;
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.details:hover:not(:disabled) {
  border: 0;
  text-decoration-thickness: 2px;
}

.summary {
  margin: 0;
  font-size: 0.9375rem;
  color: var(--timeline-text, var(--tk-text));
  overflow-wrap: anywhere;
}

.entry.family-activity .summary,
.entry.family-change .summary {
  font-weight: 500;
}

.body {
  margin: 0.25rem 0 0;
  max-width: 68ch;
  font-size: 0.9375rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.body-toggle {
  min-height: 1.5rem;
  margin: 0.25rem 0 0;
  padding: 0.125rem 0.25rem;
  border: 0;
  background: none;
  color: var(--timeline-accent, var(--tk-accent));
  font-size: 0.8125rem;
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.body-toggle:hover:not(:disabled) {
  border: 0;
  text-decoration-thickness: 2px;
}

.occurred {
  margin: 0.375rem 0 0;
  font-size: 0.8125rem;
  color: var(--timeline-muted, var(--tk-muted));
  overflow-wrap: anywhere;
}

.entry-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem 0.5rem;
  margin: 0.5rem 0 0;
}

.entry-action {
  min-height: 2rem;
  padding: 0.25rem 0.75rem;
  font-size: 0.8125rem;
  font-weight: 500;
}

@media (pointer: coarse) {
  .entry-action {
    min-height: 2.75rem;
  }
}

.restricted {
  margin: 0;
  font-size: 0.9375rem;
  font-weight: 500;
  color: var(--timeline-text, var(--tk-text));
}

.changes {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  margin: 0.375rem 0 0;
}

.change {
  display: grid;
  grid-template-columns: minmax(5.5rem, max-content) 1fr;
  gap: 0.125rem 0.75rem;
  min-width: 0;
}

.change dt {
  margin: 0;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--timeline-muted, var(--tk-muted));
}

.change dd {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.5rem;
  margin: 0;
  min-width: 0;
}

.value {
  max-width: 100%;
  padding: 0.0625rem 0.375rem;
  border: 1px solid var(--timeline-border, var(--tk-border));
  border-radius: 4px;
  background: var(--timeline-surface, var(--tk-surface));
  font-size: 0.875rem;
  overflow-wrap: anywhere;
}

.value.state-value {
  color: var(--timeline-text, var(--tk-text));
  font-variant-numeric: tabular-nums;
}

.value.state-empty {
  color: var(--timeline-muted, var(--tk-muted));
  font-style: italic;
}

.value.state-absent,
.value.state-redacted {
  color: var(--timeline-muted, var(--tk-muted));
  font-style: italic;
}

.arrow {
  color: var(--timeline-muted, var(--tk-muted));
}

.empty {
  padding: 1rem 0.25rem;
  color: var(--timeline-muted, var(--tk-muted));
}

.empty-title {
  margin: 0;
  font-size: 0.9375rem;
  font-weight: 600;
  color: var(--timeline-text, var(--tk-text));
}

.pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding-block: 0.875rem;
  border-top: 1px solid var(--timeline-border, var(--tk-border));
}

.pagination .latest {
  margin-inline-start: auto;
}

.composer {
  padding-block: 0.875rem;
  border-top: 1px solid var(--timeline-border, var(--tk-border));
}

.header-extra {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.visually-hidden:where(:not(:focus-within, :active)) {
  position: absolute !important;
  width: 1px !important;
  height: 1px !important;
  margin: -1px !important;
  padding: 0 !important;
  border: 0 !important;
  overflow: hidden !important;
  clip-path: inset(50%) !important;
  white-space: nowrap !important;
}

button,
select {
  transition:
    background-color 120ms ease-out,
    border-color 120ms ease-out,
    color 120ms ease-out;
}

.composer-standard {
  min-width: 0;
}

.composer-form {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 0;
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--timeline-border, var(--tk-border));
  border-radius: var(--timeline-radius, var(--tk-radius));
  background: var(--timeline-surface, var(--tk-surface));
}

.composer-form.is-internal {
  background: var(--timeline-internal-background, var(--tk-internal-bg));
  border-color: var(--tk-internal-border);
}

.audience-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.audience-legend {
  padding: 0;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--timeline-text, var(--tk-text));
}

.audience-options {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem 1rem;
}

.audience-option {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.875rem;
  color: var(--timeline-text, var(--tk-text));
}

.audience-option input {
  width: 1rem;
  height: 1rem;
  margin: 0;
  accent-color: var(--timeline-accent, var(--tk-accent));
}

.audience-static {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--timeline-text, var(--tk-text));
}

.audience-hint {
  margin: 0;
  font-size: 0.75rem;
  color: var(--timeline-muted, var(--tk-muted));
}

.composer-label {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--timeline-text, var(--tk-text));
}

.composer-text {
  width: 100%;
  min-height: 6.5rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--timeline-control-border, var(--tk-control-border));
  border-radius: 6px;
  background: var(--timeline-surface, var(--tk-surface));
  color: var(--timeline-text, var(--tk-text));
  font: inherit;
  font-size: 1rem;
  line-height: 1.5;
  resize: vertical;
}

.composer-form.is-internal .composer-text {
  background: var(--timeline-internal-background, var(--tk-internal-bg));
  border-color: var(--tk-internal-border);
}

.composer-text[readonly] {
  background: var(--timeline-background, var(--tk-bg));
}

.composer-form.is-internal .composer-text[readonly] {
  background: var(--timeline-internal-background, var(--tk-internal-bg));
}

.composer-text:focus-visible {
  outline: 2px solid var(--timeline-accent, var(--tk-accent));
  outline-offset: 2px;
}

.composer-text[aria-invalid="true"] {
  border-color: var(--timeline-control-border, var(--tk-control-border));
}

.composer-hint,
.composer-count {
  margin: 0;
  font-size: 0.75rem;
  color: var(--timeline-muted, var(--tk-muted));
}

.composer-count {
  font-variant-numeric: tabular-nums;
}

.composer-limit-error {
  margin: 0;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--timeline-text, var(--tk-text));
}

.composer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.composer-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-inline-start: auto;
}

.composer-buttons button {
  min-height: 2.75rem;
}

@media (pointer: coarse) {
  .composer-buttons button {
    min-height: 3rem;
  }
}

.composer-submit {
  background: var(--timeline-accent, var(--tk-accent));
  border-color: transparent;
  color: var(--timeline-on-accent, var(--tk-on-accent));
  font-weight: 650;
}

.composer-submit:hover:not(:disabled) {
  background: color-mix(
    in oklch,
    var(--timeline-accent, var(--tk-accent)) 86%,
    var(--timeline-text, var(--tk-text))
  );
  border-color: transparent;
}

.composer-submit:disabled {
  background: var(--timeline-surface, var(--tk-surface));
  border-color: var(--timeline-border, var(--tk-border));
  color: var(--timeline-muted, var(--tk-muted));
}

.composer-result-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-block-start: 0.5rem;
}

.composer-result-actions button {
  min-height: 2.75rem;
}

@media (pointer: coarse) {
  .composer-result-actions button {
    min-height: 3rem;
  }
}

.submission-notice {
  margin: 0.5rem 0 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--timeline-border, var(--tk-border));
  border-radius: 6px;
  background: var(--timeline-surface, var(--tk-surface));
  color: var(--timeline-text, var(--tk-text));
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}

.submission-notice.is-error {
  border-color: var(--timeline-control-border, var(--tk-control-border));
  font-weight: 600;
}

@container (max-width: 26rem) {
  .header-top {
    align-items: flex-start;
  }

  .controls {
    width: 100%;
  }

  .field {
    flex: 1 1 100%;
  }

  select {
    width: 100%;
    max-width: none;
  }

  .change {
    grid-template-columns: 1fr;
  }

  .details {
    margin-inline-start: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition: none !important;
    animation: none !important;
    scroll-behavior: auto !important;
  }
}

@media (forced-colors: active) {
  :host {
    background: Canvas;
    color: CanvasText;
  }

  .entry.family-comment,
  .entry.family-comment.internal,
  .value,
  .status,
  .group-heading,
  .empty,
  .composer-form,
  .composer-form.is-internal,
  .composer-text,
  .submission-notice {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }

  .audience,
  select,
  button {
    border-color: ButtonText;
  }

  .details {
    color: LinkText;
  }

  button:focus-visible,
  select:focus-visible {
    outline-color: Highlight;
  }
}
`;var ft=new WeakMap,Q=new WeakMap;function sn(n){let e=ft.get(n);if(e)return e;let t=n.defaultView?.CSSStyleSheet;if(typeof t!="function"||typeof t.prototype.replaceSync!="function")return null;let i=new t;return i.replaceSync(Ce),ft.set(n,i),i}function on(n){if(!("adoptedStyleSheets"in n))return null;let e=sn(n.ownerDocument);if(!e)return null;n.adoptedStyleSheets.includes(e)||(n.adoptedStyleSheets=[e,...n.adoptedStyleSheets]),Q.set(n,(Q.get(n)??0)+1);let t=!1;return{release(){if(t)return;t=!0;let i=(Q.get(n)??1)-1;if(i>0){Q.set(n,i);return}Q.delete(n);try{n.adoptedStyleSheets=n.adoptedStyleSheets.filter(r=>r!==e)}catch{}}}}function yt(n){try{let t=on(n);if(t)return t}catch{}let e=n.ownerDocument.createElement("style");return e.textContent=Ce,n.prepend(e),{release(){e.remove()}}}var X={now:()=>Date.now(),setTimeout:(n,e)=>globalThis.setTimeout(n,e),clearTimeout:n=>{globalThis.clearTimeout(n)}};function an(n){return!Number.isFinite(n)||n<=0?0:Math.floor(n)}function ae(n,e,t){let i=an(e),r=n.now(),s=null,o=!1,a=()=>{let f=n.now()-r;return f>0?f:0},l=()=>{o||(o=!0,s=null,t())};function u(){if(o)return;let f=i-a(),E=f>0?Math.min(f,2147483647):0;d(E)}function d(f){let E=!1,M=null;try{M=n.setTimeout(()=>{if(E=!0,s=null,!o){if(a()>=i){l();return}u()}},f)}catch(L){throw o=!0,s=null,L}E||(s=M)}let p={cancel(){if(o)return;o=!0;let f=s;s=null,f!==null&&n.clearTimeout(f)}};return u(),p}function bt(n){n!==null&&typeof n=="object"&&typeof n.cancel=="function"&&n.cancel()}function xe(n,e=y.previewCharsMax){if(!Number.isSafeInteger(e)||e<1||e>y.previewCharsMax)throw new TypeError("maxChars must be a positive integer within LIMITS");let t=0;for(let s=0;s<n.length;s+=1){let o=n.charCodeAt(s);o>=55296&&o<=56319&&(s+=1),t+=1}if(t<=e)return b({text:n,truncated:!1});let i="",r=0;for(let s=0;s<n.length&&r<e-1;s+=1){let o=n.charCodeAt(s);o>=55296&&o<=56319?(i+=n.slice(s,s+2),s+=1):i+=n[s],r+=1}return b({text:`${i}…`,truncated:!0})}var ln=Object.freeze({"timeline.label":"Activity","timeline.refresh":"Refresh","timeline.filterLabel":"Activity type","timeline.filterAll":"All types","timeline.filterHint":"Types found in the loaded activity.","timeline.loadOlder":"Load older activity","timeline.latest":"Return to latest","timeline.endOfHistory":"No older activity in this view.","timeline.status.unconfigured":"Set a provider and context to load activity.","timeline.status.loading":"Loading activity.","timeline.status.loadingMore":"Loading older activity.","timeline.status.refreshing":"Refreshing activity.","timeline.status.count":"Showing {count} entries, newest first.","timeline.status.countOne":"Showing 1 entry, newest first.","timeline.status.filtered":"Filtered to {filter}.","timeline.status.olderRange":"Showing an older range.","timeline.status.retention":"This range reached the display limit; older activity continues.","timeline.status.stale":"Could not refresh. Showing previously loaded activity.","timeline.status.autoFollowStopped":"Older activity may continue.","timeline.status.empty":"No activity to show.","timeline.status.emptyFiltered":"No activity matches the selected type.","timeline.status.error":"Activity could not be loaded. {message}","timeline.status.contractViolation":"The activity response did not satisfy the contract ({code}).","timeline.status.cursorExpired":"The older-history link expired. Reload the latest activity.","timeline.entry.recorded":"Recorded","timeline.entry.occurredLabel":"Occurred","timeline.entry.details":"View details","timeline.entry.actions":"Entry actions","timeline.entry.actionLabel":"{action}: {actor}, {time}","timeline.body.showMore":"Show full text","timeline.body.showLess":"Show less","timeline.entry.initiatedBy":"via {name}","timeline.entry.audience.participants":"Participants","timeline.entry.audience.internal":"Internal note","timeline.entry.restricted.redacted":"Content hidden","timeline.entry.restricted.deleted":"Entry removed","timeline.change.before":"Before","timeline.change.after":"After","timeline.value.null":"null value","timeline.value.empty":"empty text","timeline.value.absent":"Not set","timeline.value.redacted":"Redacted","timeline.empty.title":"No activity yet","timeline.composer.audienceLabel":"Audience","timeline.composer.audience.participants":"Participants comment","timeline.composer.audience.internal":"Internal note","timeline.composer.audienceStatic":"Audience: {audience}","timeline.composer.audienceHint.participants":"Visible to people who can view this record.","timeline.composer.audienceHint.internal":"Visible to internal staff only. Not shared with participants.","timeline.composer.label":"Comment text","timeline.composer.hint":"Plain text. Enter adds a line; use the button to post.","timeline.composer.placeholder":"Write a comment","timeline.composer.byteCount":"{used} / {max} bytes","timeline.composer.tooLong":"This text is longer than the comment limit.","timeline.composer.invalid":"The comment could not be sent from this form.","timeline.composer.check":"Check status","timeline.composer.retry":"Retry same comment","timeline.composer.posting":"Posting...","timeline.composer.submit.participants":"Post to participants","timeline.composer.submit.internal":"Add internal note","timeline.submission.checking":"Checking the submission status...","timeline.submission.sending":"Posting the comment...","timeline.submission.pending":"The host is still processing this comment.","timeline.submission.retryAfter":"Check again in about {seconds} seconds.","timeline.submission.pendingManual":"Automatic checks stopped; check the status manually.","timeline.submission.unknown":"The comment may or may not be saved. Check the status before trying again.","timeline.submission.unknownManual":"Automatic checks stopped. Check the status or retry the same comment.","timeline.submission.reconciliation":"Automatic retry stopped. Confirm this comment in the host record.","timeline.submission.conflict":"Conflicting results were reported for this comment. Confirm it in the host record.","timeline.submission.committed":"Comment saved.","timeline.submission.committedProjectionPending":"Comment saved. The activity list will show it after processing finishes.","timeline.submission.committedFiltered":"Comment saved. The current activity filter does not show it.","timeline.submission.committedRefreshing":"Comment saved. Refreshing the activity list...","timeline.submission.committedRefreshFailed":"Comment saved. The activity list could not be refreshed.","timeline.submission.rejected":"The comment was rejected: {message} ({code})","timeline.submission.rejectedUnknown":"The comment was rejected.","timeline.submission.rejectedEdit":"Edit the text and post it again as a new comment.","timeline.submission.expired":"The result can no longer be retried automatically. Confirm it in the host record.","timeline.submission.requestFailed":"The result is not confirmed: {message}"}),un=ln;function gt(n,e){if(!n||typeof n!="object")return null;let t=Object.getOwnPropertyDescriptor(n,e);return!t||!("value"in t)?null:typeof t.value=="string"?t.value:null}function dn(n,e){let t=gt(n,e);return t!==null?t:gt(un,e)??e}function le(n){return(e,t)=>{let i=dn(n,e);return t?i.replace(/\{([a-z][a-z0-9]*)\}/gi,(r,s)=>{let o=t[s];return o===void 0?r:String(o)}):i}}var Re=0;function cn(n){return Object.freeze({tenantId:n.tenantId,subject:Object.freeze({type:n.subject.type,id:n.subject.id})})}function Ae(n){return n.replace(/\r\n?/g,`
`)}function ke(n){return new TextEncoder().encode(n).length}function mn(n){return n==="sending"||n==="pending"||n==="unknown"}function ue(n){return mn(n)||n==="expired"}function pn(n){return typeof n=="string"&&V.includes(n)}var de=class{parent;dispatch;settings;translate;form;fieldset;legend;audienceOptions;audienceStatic;audienceHint;label;textarea;hint;counter;limitError;submitButton;resolveButton;retryButton;notice;resultActions;controller=null;state=null;drafts=new Map;activeAudience="internal";lastContextKey="";lastAccessGeneration=Number.NaN;lastCanComment=!1;lastDraftSignature="";lastCommittedSubmissionId=null;lastAnnounceKey="";announcement=null;hostReplaced=!1;composing=!1;destroyed=!1;hideUntilCapabilities=!0;audienceKey="";audienceInputs=new Map;audienceTexts=new Map;idPrefix;radioName;resolveCooldownStartedAt=0;resolveCooldownDelayMs=0;resolveCooldownTimer=null;resolveCooldownGeneration=0;lastCooldownPhase=null;lastCooldownChecking=!1;lastCooldownRetryAfter=null;constructor(e,t,i,r){this.parent=e,this.settings=t,this.translate=i,this.dispatch=r,Re+=1,this.idPrefix=`timeline-composer-${Re}`,this.radioName=`timeline-audience-${Re}`,this.form=document.createElement("form"),this.form.className="composer-form",this.form.noValidate=!0,this.form.hidden=!0,this.fieldset=document.createElement("fieldset"),this.fieldset.className="audience-field",this.legend=document.createElement("legend"),this.legend.className="audience-legend",this.audienceOptions=document.createElement("div"),this.audienceOptions.className="audience-options",this.audienceStatic=document.createElement("p"),this.audienceStatic.className="audience-static",this.audienceHint=document.createElement("p"),this.audienceHint.className="audience-hint",this.audienceHint.id=`${this.idPrefix}-audience-hint`,this.fieldset.append(this.legend,this.audienceOptions),this.label=document.createElement("label"),this.label.className="composer-label",this.label.id=`${this.idPrefix}-label`,this.label.htmlFor=`${this.idPrefix}-text`,this.form.setAttribute("aria-labelledby",this.label.id),this.textarea=document.createElement("textarea"),this.textarea.id=`${this.idPrefix}-text`,this.textarea.className="composer-text",this.textarea.rows=4,this.textarea.name="comment-text",this.textarea.spellcheck=!0,this.textarea.setAttribute("aria-describedby",[`${this.idPrefix}-hint`,`${this.idPrefix}-count`,`${this.idPrefix}-limit`,`${this.idPrefix}-audience-hint`].join(" ")),this.hint=document.createElement("p"),this.hint.className="composer-hint",this.hint.id=`${this.idPrefix}-hint`,this.counter=document.createElement("p"),this.counter.className="composer-count",this.counter.id=`${this.idPrefix}-count`,this.limitError=document.createElement("p"),this.limitError.className="composer-limit-error",this.limitError.id=`${this.idPrefix}-limit`,this.limitError.hidden=!0,this.resolveButton=document.createElement("button"),this.resolveButton.type="button",this.resolveButton.className="composer-resolve",this.resolveButton.hidden=!0,this.retryButton=document.createElement("button"),this.retryButton.type="button",this.retryButton.className="composer-retry",this.retryButton.hidden=!0,this.submitButton=document.createElement("button"),this.submitButton.type="submit",this.submitButton.className="composer-submit",this.submitButton.setAttribute("part","submit-button");let s=document.createElement("div");s.className="composer-actions";let o=document.createElement("div");o.className="composer-buttons",o.append(this.submitButton),s.append(this.counter,o),this.notice=document.createElement("p"),this.notice.className="submission-notice",this.notice.hidden=!0,this.resultActions=document.createElement("div"),this.resultActions.className="composer-result-actions",this.resultActions.hidden=!0,this.resultActions.append(this.resolveButton,this.retryButton),this.form.append(this.fieldset,this.audienceStatic,this.audienceHint,this.label,this.textarea,this.hint,this.limitError,s),this.parent.append(this.form,this.notice,this.resultActions),this.textarea.addEventListener("input",()=>{this.handleInput()}),this.textarea.addEventListener("compositionstart",()=>{this.composing=!0}),this.textarea.addEventListener("compositionend",()=>{this.composing=!1,this.handleInput()}),this.form.addEventListener("submit",a=>{a.preventDefault(),this.runSubmit()}),this.resolveButton.addEventListener("click",()=>{this.run(()=>this.controller?.resolveSubmission())}),this.retryButton.addEventListener("click",()=>{this.run(()=>this.controller?.retrySubmission())}),this.applyStaticCopy(),this.updateFormVisibility()}attach(e){this.controller=e}setSettings(e,t){if(this.destroyed)return;let i=this.settings.canComment;this.settings=e,this.translate=t,i&&!e.canComment&&this.resetDrafts(),this.applyStaticCopy(),this.updateFormVisibility();let r=this.controller?.getState();r&&this.render(r)}setHostReplaced(e){this.destroyed||this.hostReplaced===e||(this.hostReplaced=e,e&&this.resetDrafts(),this.updateFormVisibility(),this.state&&this.updateDraftEvent(this.state))}isVisible(){return!this.destroyed&&(!this.form.hidden||!this.notice.hidden||!this.resultActions.hidden)}takeAnnouncement(){let e=this.announcement;return this.announcement=null,e}clear(){this.destroyed||(this.controller=null,this.state=null,this.resetDrafts(),this.lastDraftSignature="",this.lastAnnounceKey="",this.notice.hidden=!0,this.notice.textContent="",this.announcement=null,this.form.hidden=!0,this.resultActions.hidden=!0,this.clearResolveCooldown(),this.updateFormVisibility())}destroy(){this.destroyed||(this.destroyed=!0,this.resetDrafts(),this.clearResolveCooldown(),this.form.remove(),this.notice.remove(),this.resultActions.remove())}render(e){if(this.destroyed)return;this.state=e;let t=[e.context.viewerKey,e.context.scope.tenantId,e.context.scope.subject.type,e.context.scope.subject.id].join("\0");(t!==this.lastContextKey||e.generations.access!==this.lastAccessGeneration)&&(this.lastContextKey=t,this.lastAccessGeneration=e.generations.access,this.hideUntilCapabilities=!0,this.resetDrafts()),this.settings.canComment!==this.lastCanComment&&(this.settings.canComment||this.resetDrafts(),this.lastCanComment=this.settings.canComment);let i=e.capabilities,r=i===null?[]:i.commentAudiences.filter(pn),s=i===null?y.plainTextBytesMax:Math.min(y.plainTextBytesMax,i.maxCommentBytes);i!==null&&(this.hideUntilCapabilities=!1);let o=this.settings.canComment&&(i===null?!this.hideUntilCapabilities:r.length>0&&s>0);i!==null&&(r.length===0||s<=0)&&this.resetDrafts(),r.length>0&&!r.includes(this.activeAudience)&&(this.activeAudience=r.includes("internal")?"internal":r[0],this.textarea.value=this.drafts.get(this.activeAudience)??"",this.updateSubmitLabel()),this.fieldset.hidden=!o||r.length<=1,this.audienceStatic.hidden=!o||r.length!==1,this.audienceHint.hidden=!o||r.length===0,this.renderAudience(r),this.renderSubmission(e,o),this.updateFormVisibility(),this.updateDraftEvent(e)}applyStaticCopy(){let e=this.translate;this.legend.textContent=e("timeline.composer.audienceLabel"),this.label.textContent=e("timeline.composer.label"),this.textarea.placeholder=e("timeline.composer.placeholder"),this.hint.textContent=e("timeline.composer.hint"),this.resolveButton.textContent=e("timeline.composer.check"),this.retryButton.textContent=e("timeline.composer.retry"),this.updateAudienceCopy(),this.updateSubmitLabel(),this.updateCount(this.maxBytesForState())}audienceLabel(e){return this.translate(e==="internal"?"timeline.composer.audience.internal":"timeline.composer.audience.participants")}updateAudienceCopy(){let e=this.translate,t=this.activeAudience==="internal";this.audienceHint.textContent=e(t?"timeline.composer.audienceHint.internal":"timeline.composer.audienceHint.participants"),this.audienceStatic.textContent=e("timeline.composer.audienceStatic",{audience:this.audienceLabel(this.activeAudience)})}updateSubmitLabel(){this.submitButton.textContent=this.translate(this.activeAudience==="internal"?"timeline.composer.submit.internal":"timeline.composer.submit.participants")}maxBytesForState(){let e=this.state?.capabilities??null;return e===null?y.plainTextBytesMax:Math.min(y.plainTextBytesMax,e.maxCommentBytes)}renderAudience(e){let t=e.join("|");if(t!==this.audienceKey){this.audienceKey=t,this.audienceInputs.clear(),this.audienceTexts.clear();let r=[],s=e.length>1;for(let o of s?e:[]){let a=document.createElement("label");a.className="audience-option";let l=document.createElement("input");l.type="radio",l.name=this.radioName,l.value=o,l.addEventListener("change",()=>{l.checked&&this.setAudience(o)});let u=document.createElement("span");u.textContent=this.audienceLabel(o),a.append(l,u),this.audienceInputs.set(o,l),this.audienceTexts.set(o,u),r.push(a)}this.audienceOptions.replaceChildren(...r)}let i=this.inputLocked();for(let[r,s]of this.audienceInputs){s.checked=r===this.activeAudience,s.disabled=i;let o=this.audienceTexts.get(r);if(o){let a=this.audienceLabel(r);o.textContent!==a&&(o.textContent=a)}}this.form.classList.toggle("is-internal",this.activeAudience==="internal"),this.updateAudienceCopy()}setAudience(e){if(this.destroyed||e===this.activeAudience)return;this.activeAudience=e,this.updateAudienceCopy(),this.updateSubmitLabel(),this.form.classList.toggle("is-internal",e==="internal"),this.textarea.value=this.drafts.get(e)??"",this.updateValidity();let t=this.state;t&&this.updateDraftEvent(t)}inputLocked(){let e=this.state?.submission;return e?ue(e.phase)||e.checking||e.reconciliationRequired||!this.settings.canComment:!1}handleInput(){if(this.destroyed||this.composing)return;let e=this.textarea.value;e.length===0?this.drafts.delete(this.activeAudience):this.drafts.set(this.activeAudience,e),this.limitError.hidden=!0,this.updateValidity(),this.state&&this.updateDraftEvent(this.state)}updateValidity(){if(this.destroyed)return;let e=this.state?.submission,t=(this.state?.capabilities??null)!==null,i=this.maxBytesForState(),r=Ae(this.textarea.value),s=ke(r),o=s>i,a=r.trim().length===0;this.updateCount(i,s),this.limitError.textContent=this.translate("timeline.composer.tooLong"),this.limitError.hidden=!o,this.textarea.setAttribute("aria-invalid",o?"true":"false");let l=e!==void 0&&(ue(e.phase)||e.checking||e.reconciliationRequired);this.textarea.readOnly=l||!this.settings.canComment,this.submitButton.disabled=l||!this.settings.canComment||!t||a||o||this.hostReplaced;let u=this.resolveCooldownDelayMs>0&&Date.now()-this.resolveCooldownStartedAt<this.resolveCooldownDelayMs;this.resolveButton.disabled=e?.checking===!0||!this.settings.canResolve||u,this.retryButton.disabled=e?.checking===!0||!this.settings.canComment||u;for(let d of this.audienceOptions.querySelectorAll("input"))d.disabled=l;this.syncResultActions()}updateCount(e,t=ke(Ae(this.textarea.value))){this.counter.textContent=this.translate("timeline.composer.byteCount",{used:t,max:e})}renderSubmission(e,t){let i=e.submission,r=i.phase;if(r==="committed"&&i.submissionId!==null&&i.submissionId!==this.lastCommittedSubmissionId&&(this.lastCommittedSubmissionId=i.submissionId,this.drafts.delete(i.audience),this.activeAudience===i.audience&&(this.textarea.value="")),r==="rejected"){let l=this.drafts.get(i.audience);l!==void 0&&this.activeAudience===i.audience&&this.textarea.value!==l&&(this.textarea.value=l)}let s=ue(r)||i.checking||i.reconciliationRequired;this.textarea.readOnly=s||!this.settings.canComment;for(let l of this.audienceOptions.querySelectorAll("input"))l.disabled=s;this.resolveButton.hidden=!(this.settings.canResolve&&(r==="pending"||r==="unknown"||i.checking)),this.retryButton.hidden=!(this.settings.canComment&&r==="unknown"&&!i.reconciliationRequired&&!i.checking),this.form.hidden=!t||this.hostReplaced,this.form.classList.toggle("is-internal",this.activeAudience==="internal"),this.translateSubmitForPhase(r),this.updateResolveCooldown(i),this.updateValidity(),this.updateNotice(e);let o=this.notice.hidden?"":this.notice.textContent??"",a=o===""?"":[r,i.submissionId??"",i.checking?"1":"0",i.autoFollowStopped?"1":"0",i.retryAfterMs??"",i.rejection?.code??"",o].join("|");a!==this.lastAnnounceKey&&(this.lastAnnounceKey=a,o!==""&&(this.announcement=o))}translateSubmitForPhase(e){e==="sending"?this.submitButton.textContent=this.translate("timeline.composer.posting"):this.updateSubmitLabel()}updateNotice(e){let t=this.translate,i=e.submission,r=[];switch(i.checking&&r.push(t("timeline.submission.checking")),i.phase){case"sending":r.push(t("timeline.submission.sending"));break;case"pending":{r.push(t("timeline.submission.pending")),i.retryAfterMs!==null&&i.retryAfterMs>0&&r.push(t("timeline.submission.retryAfter",{seconds:Math.ceil(i.retryAfterMs/1e3)})),i.autoFollowStopped&&r.push(t("timeline.submission.pendingManual"));break}case"unknown":{r.push(t("timeline.submission.unknown")),i.retryAfterMs!==null&&i.retryAfterMs>0&&r.push(t("timeline.submission.retryAfter",{seconds:Math.ceil(i.retryAfterMs/1e3)})),i.reconciliationRequired?r.push(t("timeline.submission.reconciliation")):i.autoFollowStopped&&r.push(t("timeline.submission.unknownManual"));break}case"committed":{i.receipt?.projection==="pending"?r.push(t("timeline.submission.committedProjectionPending")):(e.filter.eventTypes?.length??0)>0&&!(e.filter.eventTypes??[]).includes("comment.created")?r.push(t("timeline.submission.committedFiltered")):e.phase==="loading"?r.push(t("timeline.submission.committedRefreshing")):e.error!==null?r.push(t("timeline.submission.committedRefreshFailed")):r.push(t("timeline.submission.committed"));break}case"rejected":{let o=i.rejection;r.push(o?t("timeline.submission.rejected",{code:o.code,message:o.message}):t("timeline.submission.rejectedUnknown")),r.push(t("timeline.submission.rejectedEdit"));break}case"expired":r.push(t("timeline.submission.expired"));break;default:break}i.error!==null&&(i.phase==="unknown"||i.phase==="pending")&&r.push(t("timeline.submission.requestFailed",{message:i.error.message})),e.contractViolation==="SUBMISSION_TERMINAL_CONFLICT"&&r.push(t("timeline.submission.conflict"));let s=r.join(" ").trim();this.notice.textContent=s,this.notice.hidden=s.length===0,this.notice.classList.toggle("is-error",i.phase==="rejected")}updateDraftEvent(e){if(this.destroyed||!this.settings.canComment&&e.submission.phase==="editing")return;let t=e.submission,i=(this.drafts.get(this.activeAudience)??"").length>0,r=ue(t.phase)||t.reconciliationRequired,s=Object.freeze({scope:cn(e.context.scope),audience:this.activeAudience,hasDraft:i,frozen:r,phase:t.phase}),o=JSON.stringify(s);o!==this.lastDraftSignature&&(this.lastDraftSignature=o,this.dispatch("timeline-draft-state",s))}updateFormVisibility(){if(this.destroyed)return;let e=this.state?.capabilities??null,i=this.settings.canComment&&this.state!==null&&(e===null?!this.hideUntilCapabilities:e.commentAudiences.length>0&&e.maxCommentBytes>0)&&!this.hostReplaced;this.form.hidden=!i,i?this.form.isConnected||this.parent.insertBefore(this.form,this.notice):this.form.remove(),this.syncResultActions()}syncResultActions(){this.resultActions.hidden=this.resolveButton.hidden&&this.retryButton.hidden}updateResolveCooldown(e){if(this.destroyed)return;let t=e.retryAfterMs??0,i=(e.phase==="pending"||e.phase==="unknown")&&t>0,r=this.lastCooldownChecking&&!e.checking,s=this.lastCooldownPhase!==e.phase||this.lastCooldownRetryAfter!==(e.retryAfterMs??null)||r;if(this.lastCooldownPhase=e.phase,this.lastCooldownChecking=e.checking,this.lastCooldownRetryAfter=e.retryAfterMs??null,!i){this.clearResolveCooldown();return}if(!s)return;let o=this.clearResolveCooldown();if(this.destroyed||o!==this.resolveCooldownGeneration)return;let a=Date.now(),l=this.resolveCooldownGeneration+1;this.resolveCooldownGeneration=l,this.resolveCooldownStartedAt=a,this.resolveCooldownDelayMs=t;let u;try{u=ae(X,t,()=>{this.destroyed||l!==this.resolveCooldownGeneration||this.resolveCooldownStartedAt!==a||this.resolveCooldownDelayMs!==t||(this.resolveCooldownTimer=null,this.resolveCooldownStartedAt=0,this.resolveCooldownDelayMs=0,this.updateValidity())})}catch(d){throw l===this.resolveCooldownGeneration&&(this.resolveCooldownStartedAt=0,this.resolveCooldownDelayMs=0),d}if(this.destroyed||l!==this.resolveCooldownGeneration||this.resolveCooldownStartedAt!==a||this.resolveCooldownDelayMs!==t){u.cancel();return}this.resolveCooldownTimer=u}clearResolveCooldown(){this.resolveCooldownGeneration+=1;let e=this.resolveCooldownGeneration,t=this.resolveCooldownTimer;return this.resolveCooldownTimer=null,this.resolveCooldownStartedAt=0,this.resolveCooldownDelayMs=0,t!==null&&t.cancel(),e}resetDrafts(){this.drafts.clear(),this.textarea.value="",this.lastDraftSignature="",this.lastCommittedSubmissionId=null,this.lastAnnounceKey="",this.announcement=null}runSubmit(){if(this.destroyed||this.controller===null||!this.settings.canComment||this.submitButton.disabled)return;let e=Ae(this.textarea.value);if(e.trim().length===0)return;let t=this.maxBytesForState();if(ke(e)>t){this.limitError.hidden=!1;return}this.textarea.value!==e&&(this.textarea.value=e),this.drafts.set(this.activeAudience,e);try{this.controller.submit({audience:this.activeAudience,body:{format:"plain",text:e}}).catch(()=>{this.destroyed||(this.limitError.textContent=this.translate("timeline.composer.invalid"),this.limitError.hidden=!1)})}catch{this.limitError.textContent=this.translate("timeline.composer.invalid"),this.limitError.hidden=!1}}run(e){if(!this.destroyed)try{let t=e();t&&typeof t.catch=="function"&&t.catch(()=>{})}catch{}}};function Ie(n){return n.filter.eventTypes??[]}function hn(n){return Ie(n).length>0}function fn(n,e){return n.code==="CURSOR_EXPIRED"?e("timeline.status.cursorExpired"):`${e("timeline.status.error",{message:n.message})} (${n.code})`}function vt(n,e,t){if(n===null)return{visible:e("timeline.status.unconfigured"),announce:null,announceKey:null};if(n.phase==="destroyed")return{visible:"",announce:null,announceKey:null};if(n.phase==="idle")return{visible:"",announce:null,announceKey:null};let i=[];if(n.phase==="loading")return i.push(n.entries.length>0?e("timeline.status.refreshing"):e("timeline.status.loading")),n.pagination.loadingMore&&i.push(e("timeline.status.loadingMore")),{visible:i.join(" "),announce:null,announceKey:null};if(n.phase==="error"){n.stale&&i.push(e("timeline.status.stale")),n.error?i.push(fn(n.error,e)):n.contractViolation?i.push(e("timeline.status.contractViolation",{code:n.contractViolation})):i.push(e("timeline.status.error",{message:""})),n.entries.length>0&&i.push(n.entries.length===1?e("timeline.status.countOne"):e("timeline.status.count",{count:n.entries.length})),n.pagination.loadingMore&&i.push(e("timeline.status.loadingMore"));let l=i.join(" ").trim(),u=`error|${n.phase}|${n.error?.code??""}|${n.error?.message??""}|${n.contractViolation??""}|${n.entries.length}|${n.stale}`;return{visible:l,announce:l||null,announceKey:l?u:null}}let r=hn(n);if(n.entries.length===0)i.push(e(r?"timeline.status.emptyFiltered":"timeline.status.empty"));else{if(i.push(n.entries.length===1?e("timeline.status.countOne"):e("timeline.status.count",{count:n.entries.length})),r){let l=Ie(n).map(t).join(", ");i.push(e("timeline.status.filtered",{filter:l}))}n.stale&&i.push(e("timeline.status.stale")),n.pagination.displayWindow==="older"&&i.push(e("timeline.status.olderRange")),n.pagination.retentionReached&&i.push(e("timeline.status.retention")),n.pagination.autoFollowStopped&&i.push(e("timeline.status.autoFollowStopped")),n.nextCursor===null&&i.push(e("timeline.endOfHistory"))}n.pagination.loadingMore&&i.push(e("timeline.status.loadingMore"));let s=i.join(" ").trim(),o=s,a=["ready",n.entries.length,r?Ie(n).join(","):"",n.pagination.displayWindow,n.pagination.retentionReached?"1":"0",n.pagination.autoFollowStopped?"1":"0",n.stale?"1":"0",n.nextCursor===null?"1":"0"].join("|");return{visible:s,announce:n.pagination.loadingMore?null:o||null,announceKey:n.pagination.loadingMore?null:a}}var yn=new Set(["comment.created","record.fieldsChanged","record.created","approval.decided","operation.committed","fulfillment.completed","automation.failed"]),Me="\0timeline-multiple-filters\0",ce=0,St=0;function bn(n){if(n===null||typeof n!="object")return null;try{let{id:e,label:t,accessibleLabel:i,disabled:r,onSelect:s}=n;return typeof e!="string"||e===""||typeof t!="string"||t.trim()===""||typeof s!="function"?null:{id:e,label:t,accessibleLabel:typeof i=="string"&&i.trim()!==""?i:null,disabled:r===!0,onSelect:s,receiver:n}}catch{return null}}function h(n,e,t){let i=document.createElement(n);return e&&(i.className=e),t!==void 0&&(i.textContent=t),i}function gn(n,e){if(!n||typeof n!="object")return null;let t=Object.getOwnPropertyDescriptor(n,e);return!t||!("value"in t)?null:typeof t.value=="string"?t.value:null}function Tt(n){return Object.freeze({tenantId:n.tenantId,subject:Object.freeze({type:n.subject.type,id:n.subject.id})})}function vn(n){if(n===null||typeof n!="object")return null;let e=n.destroy;if(typeof e!="function")return null;let t=!1;return{destroy(){t||(t=!0,e.call(n))}}}var me=class{parent;dispatch;settings;translate;root;heading;filterLabel;filterSelect;filterHint;refreshButton;statusEl;announcer;listEl;emptyEl;emptyFallback;paginationEl;loadOlderButton;latestButton;composerRegion;composerSlot;composerHost;composer;filterField;extraSlot;controller=null;rows=new Map;groups=[];contextKey="";knownTypes=new Set;filterSignature="";renderSerial=0;suspended=!1;resumePending=!1;destroyed=!1;lastStatusText=null;lastAnnounceKey=null;constructor(e,t,i){this.parent=e,this.settings=t,this.translate=le(t.dictionary),this.dispatch=i,ce+=1;let r=`timeline-filter-${ce}`,s=`timeline-filter-hint-${ce}`;this.root=h("div","root"),this.root.setAttribute("part","root");let o=h("div","header");o.setAttribute("part","header");let a=h("div","header-top");this.heading=h("h2","heading"),this.heading.id=`timeline-heading-${ce}`;let l=h("div","controls");this.filterField=h("div","field"),this.filterLabel=h("label","field-label"),this.filterLabel.htmlFor=r,this.filterSelect=h("select","filter-select"),this.filterSelect.id=r,this.filterSelect.setAttribute("aria-describedby",s),this.filterHint=h("p","field-hint"),this.filterHint.id=s,this.refreshButton=h("button","refresh"),this.refreshButton.type="button",this.filterField.append(this.filterLabel,this.filterSelect),l.append(this.filterField,this.refreshButton),a.append(this.heading,l);let u=h("div","header-extra");this.extraSlot=h("slot"),this.extraSlot.name="header-extra",u.append(this.extraSlot),o.append(a,u,this.filterHint),this.statusEl=h("p","status"),this.statusEl.setAttribute("part","status"),this.announcer=h("p","visually-hidden"),this.announcer.setAttribute("role","status"),this.announcer.setAttribute("aria-live","polite"),this.announcer.setAttribute("aria-atomic","true"),this.listEl=h("div","list"),this.listEl.setAttribute("part","list"),this.emptyEl=h("div","empty"),this.emptyEl.hidden=!0;let d=h("slot");d.name="empty-state",this.emptyFallback=h("p","empty-title"),d.append(this.emptyFallback),this.emptyEl.append(d),this.paginationEl=h("div","pagination"),this.paginationEl.setAttribute("part","pagination"),this.loadOlderButton=h("button","load-older"),this.loadOlderButton.type="button",this.latestButton=h("button","latest"),this.latestButton.type="button",this.paginationEl.append(this.loadOlderButton,this.latestButton),this.composerRegion=h("div","composer"),this.composerRegion.setAttribute("part","composer"),this.composerRegion.hidden=!0,this.composerSlot=h("slot"),this.composerSlot.name="composer",this.composerHost=h("div","composer-standard"),this.composerRegion.append(this.composerSlot,this.composerHost),this.composer=new de(this.composerHost,{canComment:t.canComment,canResolve:t.canResolve},this.translate,i),this.composerSlot.addEventListener("slotchange",()=>{this.updateComposerVisibility()}),this.root.append(o,this.statusEl,this.announcer,this.listEl,this.emptyEl,this.paginationEl,this.composerRegion),this.parent.append(this.root),this.refreshButton.addEventListener("click",()=>{this.run(()=>this.controller?.refresh())}),this.loadOlderButton.addEventListener("click",()=>{this.run(()=>this.controller?.loadMore())}),this.latestButton.addEventListener("click",()=>{this.run(()=>this.controller?.refresh())}),this.filterSelect.addEventListener("change",()=>{let p=this.filterSelect.value;if(p===Me)return;let f=this.controller?.getState().filter.eventTypes??[],E=p?[p]:[];f.length===E.length&&f.every((M,L)=>M===E[L])||this.run(()=>this.controller?.setFilter(p?{eventTypes:[p]}:{}))}),this.applyStaticCopy(),this.renderShell(),this.updateComposerVisibility()}run(e){if(!this.destroyed)try{let t=e();t&&typeof t.catch=="function"&&t.catch(()=>{})}catch{}}attach(e){this.destroyed||(this.controller=e,this.composer.attach(e))}replaceSettings(e){if(this.destroyed)return;let t=this.settings;this.settings=e,this.translate=le(e.dictionary),this.applyStaticCopy();let i=t.readonly!==e.readonly;(i||t.entryActions!==e.entryActions)&&this.refreshRowControls(i)}refreshRowControls(e){let t=[];if(e)for(let[s,o]of[...this.rows.entries()])o.handle!==null&&(this.rows.delete(s),t.push(o));let i=[...this.rows.entries()];this.renderSerial+=1;for(let s of t){if(this.destroyed)return;s.destroy()}for(let[s,o]of i){if(this.destroyed)return;this.rows.get(s)===o&&o.syncActions()}if(this.destroyed||t.length===0)return;let r=this.controller?.getState();r&&this.render(r)}showUnconfigured(){this.destroyed||(this.controller=null,this.composer.clear(),this.resetRows(),this.lastStatusText=null,this.lastAnnounceKey=null,this.announcer.textContent="",this.renderShell(),this.updateComposerVisibility())}showConfigurationProblem(){this.showUnconfigured()}setDisplay(e){if(this.destroyed)return;this.settings=e,this.translate=le(e.dictionary),this.suspended=!0,this.renderSerial+=1;try{this.resetRows()}finally{this.suspended=!1}this.applyStaticCopy(),this.filterSignature="";let t=this.controller?.getState();if(t?this.render(t):this.renderShell(),this.resumePending){this.resumePending=!1;let i=this.controller?.getState();i&&this.render(i)}}destroy(){this.destroyed||(this.destroyed=!0,this.renderSerial+=1,this.controller=null,this.composer.destroy(),this.resetRows(),this.root.remove())}applyStaticCopy(){let e=this.translate;this.heading.textContent=e("timeline.label"),this.filterLabel.textContent=e("timeline.filterLabel"),this.filterHint.textContent=e("timeline.filterHint"),this.refreshButton.textContent=e("timeline.refresh"),this.loadOlderButton.textContent=e("timeline.loadOlder"),this.latestButton.textContent=e("timeline.latest"),this.emptyFallback.textContent=e("timeline.empty.title");let t=this.filterSelect.querySelector("option[data-all]");t&&(t.textContent=e("timeline.filterAll")),this.composer.setSettings({canComment:this.settings.canComment,canResolve:this.settings.canResolve},this.translate)}eventTypeLabel(e){return gn(this.settings.dictionary,`eventType.${e}`)??e}renderShell(){this.heading.textContent=this.translate("timeline.label"),this.lastStatusText===null&&(this.statusEl.textContent=this.translate("timeline.status.unconfigured"),this.lastStatusText=this.statusEl.textContent),this.refreshButton.disabled=!0,this.filterSelect.disabled=!0,this.filterField.hidden=!1,this.paginationEl.hidden=!0,this.emptyEl.hidden=!0,this.listEl.setAttribute("aria-busy","false")}render(e){if(this.destroyed)return;if(this.suspended){this.resumePending=!0;return}let t=this.renderSerial+=1,i=this.deepActiveElement(),r=i!==null&&this.root.contains(i),s=[e.generations.access,e.context.viewerKey,e.context.scope.tenantId,e.context.scope.subject.type,e.context.scope.subject.id].join("\0");if(s!==this.contextKey&&(this.contextKey=s,this.lastAnnounceKey=null,this.announcer.textContent="",this.resetRows(),t!==this.renderSerial))return;let o=new Set;for(let d of e.entries)o.add(d.eventType);for(let d of e.filter.eventTypes??[])o.add(d);this.knownTypes=o;let a=[],l=new Set;for(let d of e.entries){let p=`${d.id}\0${d.projectionVersion}`;if(l.has(p))continue;l.add(p);let f=this.rows.get(p);if(!f){if(f=this.createRow(d),this.destroyed||t!==this.renderSerial){f.destroy();return}this.rows.set(p,f)}a.push(f)}for(let[d,p]of[...this.rows.entries()])if(!l.has(d)&&(this.rows.delete(d),p.destroy(),this.destroyed||t!==this.renderSerial))return;if(this.placeGroups(a),this.destroyed||t!==this.renderSerial||(this.restoreFocus(i,r),this.destroyed||t!==this.renderSerial)||(this.renderFilter(e),this.renderControls(e),this.renderEmpty(e),this.renderListBusy(e),this.renderStatus(e),this.destroyed||t!==this.renderSerial)||(this.composer.render(e),this.destroyed||this.controller?.getState()!==e))return;let u=this.composer.takeAnnouncement();u!==null&&(this.announcer.textContent=u),this.updateComposerVisibility()}renderFilter(e){let t=this.translate,i=[...this.knownTypes].sort(),r=e.filter.eventTypes??[],s=r.length>1,o=[t("timeline.filterAll"),i.join("\0"),s?r.join("\0"):""].join("\0");if(o!==this.filterSignature){this.filterSignature=o;let a=h("option",void 0,t("timeline.filterAll"));a.value="",a.setAttribute("data-all","");let l=[a];if(s){let u=h("option",void 0,r.map(d=>this.eventTypeLabel(d)).join(", "));u.value=Me,u.setAttribute("data-multiple",""),u.disabled=!0,l.push(u)}for(let u of i){let d=h("option",void 0,this.eventTypeLabel(u));d.value=u,l.push(d)}this.filterSelect.replaceChildren(...l)}s?this.filterSelect.value=Me:this.filterSelect.value=r.length===1?r[0]??"":"",this.filterSelect.disabled=this.controller===null}renderControls(e){let t=e.phase==="loading";this.refreshButton.disabled=t||this.controller===null,this.filterSelect.disabled=this.controller===null;let i=e.nextCursor!==null;this.loadOlderButton.hidden=!i,this.loadOlderButton.disabled=t||e.pagination.loadingMore||!i;let r=e.error?.code==="CURSOR_EXPIRED",s=e.pagination.displayWindow==="older"||r;this.latestButton.hidden=!s,this.latestButton.disabled=t,this.paginationEl.hidden=!i&&!s}renderEmpty(e){this.emptyEl.hidden=!(e.phase==="ready"&&e.entries.length===0)}renderListBusy(e){this.listEl.setAttribute("aria-busy",e.phase==="loading"||e.pagination.loadingMore?"true":"false")}renderStatus(e){let t=vt(e,this.translate,i=>this.eventTypeLabel(i));t.visible!==this.lastStatusText&&(this.statusEl.textContent=t.visible,this.lastStatusText=t.visible),t.announce&&t.announceKey!==null&&t.announceKey!==this.lastAnnounceKey&&(this.lastAnnounceKey=t.announceKey,this.announcer.textContent=t.announce)}updateComposerVisibility(){if(this.destroyed)return;let t=this.composerSlot.assignedNodes({flatten:!0}).some(i=>i.nodeType===Node.ELEMENT_NODE||i.nodeType===Node.TEXT_NODE&&(i.textContent??"").trim()!=="");this.composer.setHostReplaced(t),this.composerRegion.hidden=!t&&!this.composer.isVisible()}placeGroups(e){let t=[];for(let r of e){let s=t[t.length-1];s&&s.key===r.dayKey?s.rows.push(r):t.push({key:r.dayKey,label:pt(r.entry.recordedAt,_(this.settings.locale),N(this.settings.timeZone)),rows:[r]})}t.forEach((r,s)=>{let o=this.groups[s],a;if(o)a=o;else{a=h("section","group");let p=h("h3","group-heading"),f=h("ol","group-list");f.setAttribute("role","list"),a.append(p,f),this.groups[s]=a}let l=a.querySelector(".group-heading");l&&l.textContent!==r.label&&(l.textContent=r.label);let u=a.querySelector(".group-list");if(!u)return;let d=u.firstChild;for(let p of r.rows){if(p.li===d){d=d.nextSibling;continue}u.insertBefore(p.li,d)}for(;d;){let p=d.nextSibling;d.remove(),d=p}});for(let r=t.length;r<this.groups.length;r+=1)this.groups[r]?.remove();this.groups.length=t.length;let i=this.listEl.firstChild;for(let r of this.groups){if(r===i){i=i.nextSibling;continue}this.listEl.insertBefore(r,i)}for(;i;){let r=i.nextSibling;i.remove(),i=r}}resetRows(){let e=[...this.rows.values()];this.rows.clear();for(let t of e)t.destroy();for(let t of this.groups)t.remove();this.groups=[]}createRow(e){let t=h("li");t.className=`entry family-${e.family}`,t.setAttribute("part",e.family==="comment"?"entry comment":"entry activity"),e.contentState==="visible"&&e.audience==="internal"&&t.classList.add("internal");let i=null;if(e.contentState!=="visible"){t.append(this.buildMeta(e,!1,!1));let l=h("p","restricted",this.translate(e.contentState==="deleted"?"timeline.entry.restricted.deleted":"timeline.entry.restricted.redacted"));t.append(l)}else{t.append(this.buildMeta(e,!0,!0));let l=h("div","content"),u=this.settings.renderers.get(e.eventType),d=!1;if(u){let p=Object.freeze({locale:this.settings.locale,timeZone:this.settings.timeZone,readonly:this.settings.readonly,onOpenEntry:()=>{this.openEntry(e)}});try{i=vn(u.mount(l,e,p)),d=i!==null}catch{i=null,d=!1}}if(!d){if(i){let p=i;i=null;try{p.destroy()}catch{}}l.replaceChildren(),this.renderStandard(e,l)}if(t.append(l),e.occurredAt){let p=h("p","occurred");p.append(h("span","occurred-label",`${this.translate("timeline.entry.occurredLabel")} `));let f=h("time","time",oe(e.occurredAt,_(this.settings.locale),N(this.settings.timeZone)));f.dateTime=e.occurredAt,p.append(f),t.append(p)}}let r=this.buildActions(e);r&&t.append(r);let s=i,o=!1,a=0;return{key:`${e.id}\0${e.projectionVersion}`,entry:e,li:t,dayKey:ht(e.recordedAt,N(this.settings.timeZone)),handle:s,syncActions:()=>{if(o)return;let l=++a,u=this.buildActions(e);o||l!==a||(r?.remove(),r=u,u&&t.append(u))},destroy(){if(!o){if(o=!0,s)try{s.destroy()}catch{}t.remove()}}}}buildMeta(e,t,i){let r=h("div","meta");t&&(r.append(h("span","actor",e.actor.label)),(e.audience==="internal"||e.family==="comment")&&r.append(h("span","audience",this.translate(`timeline.entry.audience.${e.audience}`))),e.initiatedBy&&r.append(h("span","initiated-by",this.translate("timeline.entry.initiatedBy",{name:e.initiatedBy.label}))));let s=h("span","recorded");s.append(h("span","visually-hidden",`${this.translate("timeline.entry.recorded")} `));let o=h("time","time",oe(e.recordedAt,_(this.settings.locale),N(this.settings.timeZone)));if(o.dateTime=e.recordedAt,s.append(o),r.append(s),i){let a=h("button","details",this.translate("timeline.entry.details"));a.type="button",a.setAttribute("aria-label",`${this.translate("timeline.entry.details")}: ${e.summary}`),a.addEventListener("click",()=>{this.openEntry(e)}),r.append(a)}return r}buildActions(e){let t=this.settings.entryActions;if(!t||this.settings.readonly||e.contentState!=="visible")return null;let i;try{i=t(e,Object.freeze({locale:this.settings.locale,timeZone:this.settings.timeZone}))}catch{return null}if(this.destroyed||!Array.isArray(i)||i.length===0)return null;let r=this.contextKey,s=oe(e.recordedAt,_(this.settings.locale),N(this.settings.timeZone)),o=h("div","entry-actions");o.setAttribute("part","entry-actions"),o.setAttribute("role","group"),o.setAttribute("aria-label",this.translate("timeline.entry.actions"));let a=new Set;for(let l of i){let u=bn(l);if(!u||a.has(u.id))continue;a.add(u.id);let d=h("button","entry-action",u.label);d.type="button",d.setAttribute("part","entry-action"),d.setAttribute("aria-label",u.accessibleLabel??this.translate("timeline.entry.actionLabel",{action:u.label,actor:e.actor.label,time:s})),d.disabled=u.disabled,d.addEventListener("click",()=>{this.selectAction(e,u,r)}),o.append(d)}return a.size>0?o:null}selectAction(e,t,i){if(this.destroyed||this.settings.readonly||this.contextKey!==i)return;let r=Object.freeze({scope:Tt(e.scope),entryId:e.id,projectionVersion:e.projectionVersion,actionId:t.id});try{let s=t.onSelect.call(t.receiver,r);s!==null&&typeof s=="object"&&typeof s.then=="function"&&s.then(void 0,()=>{})}catch{}}renderStandard(e,t){if(e.contentState!=="visible")return;if(!yn.has(e.eventType)){t.append(h("p","summary",e.summary));return}let i=e.content;if(i.kind==="comment"){this.appendBodyText(t,i.body.format==="plain"?i.body.text:i.body.plainText);return}if(i.kind==="change"){t.append(h("p","summary",e.summary)),t.append(this.buildChanges(i.changes));return}t.append(h("p","summary",e.summary)),i.body&&this.appendBodyText(t,i.body.format==="plain"?i.body.text:i.body.plainText)}appendBodyText(e,t){let i=xe(t),r=h("p","body",i.truncated?i.text:t);if(!i.truncated){e.append(r);return}St+=1,r.id=`timeline-body-${St}`;let s=!1,o=h("button","body-toggle",this.translate("timeline.body.showMore"));o.type="button",o.setAttribute("aria-expanded","false"),o.setAttribute("aria-controls",r.id),o.addEventListener("click",()=>{s=!s,r.textContent=s?t:i.text,o.textContent=this.translate(s?"timeline.body.showLess":"timeline.body.showMore"),o.setAttribute("aria-expanded",String(s))}),e.append(o,r)}deepActiveElement(){let e=document.activeElement;for(;;){let t=e?.shadowRoot;if(!t?.activeElement)return e;e=t.activeElement}}restoreFocus(e,t){if(!t||e===null||!e.isConnected||this.deepActiveElement()===e)return;let i=document.activeElement,r=this.root.getRootNode(),s=r instanceof ShadowRoot?r.host:null;i!==null&&i!==document.body&&i!==s||typeof e.focus=="function"&&e.focus({preventScroll:!0})}buildChanges(e){let t=h("dl","changes");for(let i of e){let r=h("div","change");r.append(h("dt",void 0,i.label));let s=h("dd"),o=h("span","value-wrap");o.append(h("span","visually-hidden",`${this.translate("timeline.change.before")} `),this.valueNode(i.before));let a=h("span","arrow","→");a.setAttribute("aria-hidden","true");let l=h("span","value-wrap");l.append(h("span","visually-hidden",`${this.translate("timeline.change.after")} `),this.valueNode(i.after)),s.append(o,a,l),r.append(s),t.append(r)}return t}valueNode(e){let t=h("span","value");return e.state==="value"?(e.value===null?(t.classList.add("state-value"),t.textContent=this.translate("timeline.value.null")):typeof e.value=="string"&&e.value===""?(t.classList.add("state-empty"),t.textContent=this.translate("timeline.value.empty")):(t.classList.add("state-value"),t.textContent=String(e.value)),t):(t.classList.add(`state-${e.state}`),t.textContent=this.translate(`timeline.value.${e.state}`),t)}openEntry(e){if(this.destroyed)return;let t=this.contextKey,i=Tt(e.scope),r=Object.freeze({scope:i,entryId:e.id});if(this.dispatch("timeline-entry-open",r),this.destroyed||this.contextKey!==t)return;let s=this.settings.onOpenEntry;if(s)try{s(r)}catch{}}};var Sn={now:()=>X.now(),setTimeout:(n,e)=>ae(X,e,n),clearTimeout:n=>{bt(n)}};function Oe(n){return Object.freeze({tenantId:n.tenantId,subject:Object.freeze({type:n.subject.type,id:n.subject.id})})}function Tn(n){let e=new Map;if(!n||typeof n!="object")return e;for(let t of Object.keys(n)){let i=Object.getOwnPropertyDescriptor(n,t);if(!i||!("value"in i))continue;let r=i.value;r!==null&&typeof r=="object"&&typeof r.mount=="function"&&e.set(t,r)}return e}function En(n){return n!==null&&typeof n=="object"&&typeof n.list=="function"}function wn(n){if(n===null||typeof n!="object")return!1;let e=n;return typeof e.viewerKey=="string"&&e.viewerKey.length>0&&typeof e.scope?.tenantId=="string"&&e.scope.tenantId.length>0&&typeof e.scope.subject?.type=="string"&&e.scope.subject.type.length>0&&typeof e.scope.subject?.id=="string"&&e.scope.subject.id.length>0}function Cn(n){return n==="light"||n==="dark"||n==="auto"}var pe=class{host;shadow;view;styles;dispatch;config;settings;controller=null;unsubscribe=null;rendererRegistry=void 0;rendererSnapshot=new Map;fallbackDictionary=Object.freeze({});lastErrorKey=null;destroyed=!1;started=!1;startError=null;lastRefreshedSubmissionId=null;constructor(e,t,i){this.host=e,this.shadow=t,this.config=i,this.settings=this.buildSettings(i),this.dispatch=(r,s)=>{this.emit(r,s)},this.shadow.replaceChildren(),this.styles=yt(this.shadow),this.view=new me(this.shadow,this.settings,this.dispatch)}get isStarted(){return this.started}get isDestroyed(){return this.destroyed}getController(){return this.controller}getStartError(){return this.startError}setConfig(e){if(this.destroyed)return;let t=this.settings;this.config=e;let i=this.buildSettings(e);this.settings=i;let r=t.locale!==i.locale||t.timeZone!==i.timeZone,s=t.dictionary!==i.dictionary,o=t.renderers!==i.renderers;if(r||s||o?this.view.setDisplay(i):this.view.replaceSettings(i),this.host.hasAttribute("theme")||e.theme!==void 0){let a=this.host.getAttribute("theme")??e.theme;Cn(a)&&this.host.setAttribute("theme",a)}}start(){if(this.destroyed||this.started)return!1;let{provider:e,context:t,createSubmissionId:i}=this.config;if(!En(e)||!wn(t)||typeof i!="function")return this.view.showUnconfigured(),!1;let r={provider:e,context:t,createSubmissionId:i},{filter:s,pageSize:o,retentionLimit:a,maxRetainedBytes:l,onSubmissionDetached:u}=this.config;s!==void 0&&(r.filter=s),o!==void 0&&(r.pageSize=o),a!==void 0&&(r.retentionLimit=a),l!==void 0&&(r.maxRetainedBytes=l),u!==void 0&&(r.onSubmissionDetached=u),r.submissionScheduler=this.config.submissionScheduler??Sn,this.config.submissionPollIntervalMs!==void 0&&(r.submissionPollIntervalMs=this.config.submissionPollIntervalMs);let d;try{d=Te(r)}catch(f){return this.startError=f,this.view.showConfigurationProblem(),!1}this.controller=d,this.started=!0,this.view.attach(d),this.unsubscribe=d.subscribe(f=>{this.handleState(f)});let p=d.getState();return this.view.render(p),this.lastErrorKey=this.errorKey(p),this.emit("timeline-ready",Object.freeze({scope:Oe(r.context.scope)})),this.destroyed||this.controller!==d||d.getState()!==p||this.run(()=>d.refresh()),!0}refresh(){this.destroyed||!this.controller||this.run(()=>this.controller?.refresh())}setContext(e){this.destroyed||(this.config={...this.config,context:e},this.controller&&this.run(()=>this.controller?.setContext(e)))}setFilter(e){this.destroyed||(this.config={...this.config,filter:e},this.controller&&this.run(()=>this.controller?.setFilter(e)))}destroy(){if(this.destroyed)return;this.destroyed=!0,this.unsubscribe&&(this.unsubscribe(),this.unsubscribe=null);let e=this.controller;if(this.controller=null,e)try{e.destroy()}catch{}this.view.destroy(),this.styles.release()}run(e){try{let t=e();t&&typeof t.catch=="function"&&t.catch(()=>{})}catch{}}handleState(e){if(this.destroyed||(this.view.render(e),this.destroyed)||this.controller?.getState()!==e||(this.emit("timeline-state-change",Object.freeze({scope:Oe(e.context.scope),phase:e.phase,submissionPhase:e.submission.phase})),this.destroyed||this.controller?.getState()!==e))return;let t=this.errorKey(e);if(t!==null&&t!==this.lastErrorKey){this.lastErrorKey=t;let i=e.error?.code??e.submission.error?.code??"CONTRACT_INVALID",r={scope:Oe(e.context.scope),code:i},s=e.error?.diagnosticId??e.submission.error?.diagnosticId;s!==void 0&&(r.diagnosticId=s),this.emit("timeline-error",Object.freeze(r))}else t===null&&(this.lastErrorKey=null);this.destroyed||this.controller?.getState()!==e||this.maybeRefreshAfterCommit(e)}maybeRefreshAfterCommit(e){let t=e.submission;if(t.phase!=="committed"||t.submissionId===null||t.submissionId===this.lastRefreshedSubmissionId)return;this.lastRefreshedSubmissionId=t.submissionId;let i=e.filter.eventTypes??[];i.length>0&&!i.includes("comment.created")||this.run(()=>this.controller?.refresh())}errorKey(e){return e.contractViolation?`CONTRACT_INVALID:${e.contractViolation}`:e.error?`${e.error.code}:${e.error.diagnosticId??""}`:e.submission.error?`SUBMISSION:${e.submission.error.code}:${e.submission.error.diagnosticId??""}`:null}emit(e,t){if(this.destroyed)return;let i=new CustomEvent(e,{detail:t,bubbles:!0,composed:!0});this.host.dispatchEvent(i)}buildSettings(e){let t=e.dictionary??this.fallbackDictionary;e.renderers!==this.rendererRegistry&&(this.rendererRegistry=e.renderers,this.rendererSnapshot=Tn(e.renderers));let i=e.provider,r=i!==void 0&&typeof i.submitComment=="function"&&typeof i.getSubmissionStatus=="function",s=e.readonly!==!0&&r,o=r,a={locale:_(e.locale),timeZone:N(e.timeZone),dictionary:t,readonly:e.readonly===!0,canComment:s,canResolve:o,renderers:this.rendererSnapshot},l=e.onOpenEntry,u=typeof e.entryActions=="function"?e.entryActions:void 0;return{...a,...l===void 0?{}:{onOpenEntry:l},...u===void 0?{}:{entryActions:u}}}};function xn(n){return n!==null&&typeof n=="object"&&n.nodeType===Node.ELEMENT_NODE}function Rn(n){if(n===null||typeof n!="object")throw new TypeError("createTimeline() requires an options object.");if(n.provider===null||typeof n.provider!="object"||typeof n.provider.list!="function")throw new TypeError("createTimeline() requires options.provider.list().");if(n.context===null||typeof n.context!="object"||typeof n.context.viewerKey!="string")throw new TypeError("createTimeline() requires options.context.");if(typeof n.createSubmissionId!="function")throw new TypeError("createTimeline() requires a synchronous options.createSubmissionId().")}function Et(n,e){if(!xn(n))throw new TypeError("createTimeline() requires an HTMLElement container.");Rn(e);let t=document.createElement("div");t.setAttribute("data-timelinekit-mount",""),e.theme!==void 0&&t.setAttribute("theme",e.theme);let i=t.attachShadow({mode:"open"}),r=new pe(t,i,{...e});n.append(t);let s=!1,o=()=>{s||(s=!0,r.destroy(),t.remove())},a=!1;try{a=r.start()}catch(u){throw o(),u}if(!a){let u=r.getStartError();throw o(),u instanceof Error?u:new TypeError("createTimeline() could not start; check provider, context, and createSubmissionId.")}let l=r.getController();if(!l)throw o(),new TypeError("createTimeline() could not create a controller.");return{controller:l,element:t,destroy:o}}var An=Object.freeze({"timeline.label":"履歴","timeline.refresh":"更新","timeline.filterLabel":"種別","timeline.filterAll":"すべての種別","timeline.filterHint":"読み込み済みの履歴にある種別です。","timeline.loadOlder":"さらに古い履歴を表示","timeline.latest":"最新を表示","timeline.endOfHistory":"この表示範囲に、さらに古い履歴はありません。","timeline.status.unconfigured":"表示するには provider と context を設定してください。","timeline.status.loading":"履歴を読み込んでいます。","timeline.status.loadingMore":"さらに古い履歴を読み込んでいます。","timeline.status.refreshing":"履歴を更新しています。","timeline.status.count":"{count} 件を新しい順に表示しています。","timeline.status.countOne":"1 件を新しい順に表示しています。","timeline.status.filtered":"{filter} で絞り込んでいます。","timeline.status.olderRange":"古い範囲を表示しています。","timeline.status.retention":"表示上限に達しました。さらに古い履歴を続けて表示できます。","timeline.status.stale":"更新できませんでした。前に読み込んだ履歴を表示しています。","timeline.status.autoFollowStopped":"さらに古い履歴がある可能性があります。","timeline.status.empty":"表示する履歴はありません。","timeline.status.emptyFiltered":"選択した種別に一致する履歴はありません。","timeline.status.error":"履歴を読み込めませんでした。{message}","timeline.status.contractViolation":"履歴の応答が契約を満たしていません（{code}）。","timeline.status.cursorExpired":"続きの有効期限が切れました。最新の履歴を読み直してください。","timeline.entry.recorded":"記録日時","timeline.entry.occurredLabel":"発生日時","timeline.entry.details":"詳細を表示","timeline.entry.actions":"項目の操作","timeline.entry.actionLabel":"{action}：{actor}（{time}）","timeline.body.showMore":"全文を表示","timeline.body.showLess":"折りたたむ","timeline.entry.initiatedBy":"{name} 経由","timeline.entry.audience.participants":"関係者向け","timeline.entry.audience.internal":"内部メモ","timeline.entry.restricted.redacted":"内容は非表示です","timeline.entry.restricted.deleted":"この項目は削除されました","timeline.change.before":"変更前","timeline.change.after":"変更後","timeline.value.null":"null 値","timeline.value.empty":"空文字","timeline.value.absent":"未設定","timeline.value.redacted":"非表示","timeline.empty.title":"まだ履歴はありません","timeline.composer.audienceLabel":"公開範囲","timeline.composer.audience.participants":"関係者向けコメント","timeline.composer.audience.internal":"内部メモ","timeline.composer.audienceStatic":"公開範囲: {audience}","timeline.composer.audienceHint.participants":"このレコードを閲覧できる関係者に表示されます。","timeline.composer.audienceHint.internal":"内部の担当者だけに表示されます。関係者には共有されません。","timeline.composer.label":"コメント本文","timeline.composer.hint":"プレーンテキストです。Enter は改行です。投稿はボタンで行います。","timeline.composer.placeholder":"コメントを入力","timeline.composer.byteCount":"{used} / {max} バイト","timeline.composer.tooLong":"本文がコメントの上限を超えています。","timeline.composer.invalid":"この入力欄からは投稿できませんでした。","timeline.composer.check":"状態を確認","timeline.composer.retry":"同じコメントを再送","timeline.composer.posting":"投稿しています…","timeline.composer.submit.participants":"関係者向けに投稿","timeline.composer.submit.internal":"内部メモを追加","timeline.submission.checking":"投稿結果を確認しています…","timeline.submission.sending":"コメントを投稿しています…","timeline.submission.pending":"ホストで処理中です。","timeline.submission.retryAfter":"約 {seconds} 秒後に再確認してください。","timeline.submission.pendingManual":"自動確認は停止しました。手動で状態を確認してください。","timeline.submission.unknown":"コメントが保存されたか確認できません。再試行の前に状態を確認してください。","timeline.submission.unknownManual":"自動確認は停止しました。状態の確認か、同じコメントの再送を行えます。","timeline.submission.reconciliation":"自動再送は停止しました。ホストのレコードでこのコメントを確認してください。","timeline.submission.conflict":"このコメントに矛盾する結果が報告されています。ホストのレコードで確認してください。","timeline.submission.committed":"コメントを保存しました。","timeline.submission.committedProjectionPending":"コメントを保存しました。処理完了後に履歴へ表示されます。","timeline.submission.committedFiltered":"コメントを保存しました。現在の種別フィルタには表示されません。","timeline.submission.committedRefreshing":"コメントを保存しました。履歴を更新しています…","timeline.submission.committedRefreshFailed":"コメントを保存しました。履歴を更新できませんでした。","timeline.submission.rejected":"コメントは拒否されました: {message}（{code}）","timeline.submission.rejectedUnknown":"コメントは拒否されました。","timeline.submission.rejectedEdit":"本文を修正し、新しいコメントとして投稿し直してください。","timeline.submission.expired":"自動再試行はできません。ホストのレコードで結果を確認してください。","timeline.submission.requestFailed":"結果を確認できません: {message}"});export{Et as createTimeline,An as ja};
