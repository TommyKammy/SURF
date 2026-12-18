var Ue=Object.freeze(["ACCESS_DENIED","SESSION_EXPIRED","VIEW_CHANGED","CURSOR_EXPIRED","RATE_LIMITED","UNAVAILABLE","CONTRACT_INVALID","IDEMPOTENCY_CONFLICT","RECONCILIATION_REQUIRED"]),Ln=Object.freeze(["idle","loading","ready","error","destroyed"]),On=Object.freeze(["editing","sending","pending","unknown","committed","rejected","expired"]),Vn=Object.freeze(["committed","rejected"]),jn=Object.freeze(["CURSOR_REPEATED","PAGE_SERIES_BROKEN","PROJECTION_CONFLICT","SUBMISSION_TERMINAL_REGRESSION","SUBMISSION_TERMINAL_CONFLICT","SUBMISSION_RECEIPT_INVALID"]),Dn=Object.freeze(["SUBMISSION_UNAVAILABLE"]),ie=class extends Error{code="SUBMISSION_UNAVAILABLE";constructor(){super("Comment submission is unavailable: the provider does not implement submitComment and getSubmissionStatus."),this.name="TimelineSubmissionUnavailableError"}};function re(n){if(n==="UNAUTHENTICATED"||n==="SESSION_EXPIRED")return"SESSION_EXPIRED";if(n==="FORBIDDEN"||n==="ACCESS_DENIED")return"ACCESS_DENIED";if(n==="VIEW_CHANGED")return n}var U=Object.freeze(["participants","internal"]),ze=Object.freeze(["comment","change","activity"]),Ke=Object.freeze(["user","service","system"]),qe=Object.freeze(["plain","structured"]),$e=Object.freeze(["value","absent","redacted"]),Ye=Object.freeze(["visible","redacted","deleted"]),We=Object.freeze(["comment","change","activity"]),Se=1,Ge=Object.freeze(["ready","pending"]),Je=Object.freeze(["committed","pending","rejected","unknown","expired"]),S=Object.freeze({pageSizeDefault:50,pageSizeMax:100,retainedEntriesMax:500,retainedDtoBytesMax:8*1024*1024,pageResponseBytesMax:1024*1024,entryBytesMax:64*1024,plainTextBytesMax:16*1024,changesPerEntryMax:50,summaryBytesMax:1024,errorMessageBytesMax:4*1024,jsonDepthMax:16,identifierCharsMax:256,cursorBytesMax:8*1024,concurrentLoadMoreMax:1,unresolvedSubmissionsMax:1,statusPollMax:3,emptyPageAutoFollowMax:3,filterEventTypesMax:100,jsonElementsPerEntryMax:1e4,previewCharsMax:2e3}),Fn=Object.freeze(["NOT_AN_OBJECT","REQUIRED","UNKNOWN_PROPERTY","TYPE","ENUM","FORMAT","LIMIT","SCHEMA_VERSION_UNSUPPORTED","FAMILY_CONTENT_MISMATCH","SCOPE_MISMATCH","UNSAFE_KEY","NON_FINITE_NUMBER","CYCLE","PROJECTION_CONFLICT","CAPABILITIES_INVALID","CURSOR_INVALID","VALUE_MISMATCH"]);var Te=new Set(["__proto__","prototype","constructor"]);function M(n){if(n===null||typeof n!="object"||Array.isArray(n))return!1;let e=Object.getPrototypeOf(n);return e===Object.prototype||e===null}function L(n){for(let e=0;e<n.length;e+=1){let t=n.charCodeAt(e);if(t>=55296&&t<=56319){let i=n.charCodeAt(e+1);if(!(i>=56320&&i<=57343))return!1;e+=1}else if(t>=56320&&t<=57343)return!1}return!0}function se(n){let e=0;for(let t=0;t<n.length;t+=1){let i=n.charCodeAt(t);i>=55296&&i<=56319&&(t+=1),e+=1}return e}function z(n){for(let e=0;e<n.length;e+=1){let t=n.charCodeAt(e);if(t<=31||t===127)return!0}return!1}function V(n){let e=0;for(let t=0;t<n.length;t+=1){let i=n.charCodeAt(t);i<=127?e+=1:i<=2047?e+=2:i>=55296&&i<=56319?(e+=4,t+=1):e+=3}return e}function K(n){return V(JSON.stringify(n))}function _(n){if(n===null)return"null";switch(typeof n){case"boolean":return n?"true":"false";case"number":return JSON.stringify(n);case"string":return JSON.stringify(n);case"object":break;default:throw new TypeError("canonicalJson received a non-JSON value")}if(Array.isArray(n))return`[${n.map(i=>_(i)).join(",")}]`;let e=n;return`{${Object.keys(e).sort().map(i=>`${JSON.stringify(i)}:${_(e[i])}`).join(",")}}`}function T(n){if(n===null||typeof n!="object")return n;if(Array.isArray(n)){for(let t of n)T(t);return Object.freeze(n)}let e=n;for(let t of Object.keys(e))T(e[t]);return Object.freeze(n)}function Xe(n){for(let e of n)Object.freeze(e);return Object.freeze(n)}function O(n){return typeof n=="string"&&n.length>0&&se(n)<=S.identifierCharsMax&&L(n)&&!z(n)}var Qe=(n,e)=>n.tenantId===e.tenantId&&n.subject.type===e.subject.type&&n.subject.id===e.subject.id;var nt=100,At=/^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,3}))?Z$/,Mt=/^[^\u0000-\u001f\u007f]+$/;function Pt(n){return n.replace(/~/g,"~0").replace(/\//g,"~1")}function m(n,e){return`${n}/${Pt(String(e))}`}function oe(n,e){return{limits:n,issues:[],issueKeys:new Set,expectedScope:e,ancestors:new Set,elements:0,bytes:0,stopped:!1}}function f(n,e,t,i=!1){if(n.stopped)return!1;let r=`${e}\0${t}`;return n.issueKeys.has(r)||(n.issueKeys.add(r),n.issues.push({path:e,code:t})),(i||n.issues.length>=nt)&&(n.stopped=!0),!1}function we(n,e,t){return n.stopped?!1:t>n.limits.jsonDepthMax?f(n,e,"LIMIT",!0):!0}function N(n,e){return n.stopped?!1:(n.elements+=1,n.elements>n.limits.jsonElementsPerEntryMax?f(n,e,"LIMIT",!0):!0)}function Nt(n,e){if(!n.stopped)for(let t of e.issues){let i=`${t.path}\0${t.code}`;if(n.issueKeys.has(i)||(n.issueKeys.add(i),n.issues.push(t)),n.issues.length>=nt){n.stopped=!0;break}}}function k(n){return n.issues.length===0&&n.issues.push({path:"",code:"TYPE"}),{ok:!1,issues:Xe(n.issues.slice())}}function it(n){return{ok:!0,value:T(n)}}function Lt(n){let e={...S};if(n===void 0)return e;if(!M(n))throw new TypeError("limits must be a plain object");for(let t of Object.keys(n)){if(!(t in S))throw new TypeError("limits contains an unknown key");let i=Object.getOwnPropertyDescriptor(n,t);if(!i||!("value"in i)||typeof i.value!="number")throw new TypeError("limits values must be numbers");let r=i.value,s=t;if(!Number.isSafeInteger(r)||r<1||r>S[s])throw new TypeError("limit overrides must tighten the default limit");e[s]=r}return e}function rt(n){if(n===void 0)return{};if(!M(n))throw new TypeError("options must be a plain object");return n}function st(n){let e=oe({...S},void 0),t=ae(e,n,"",1);if(t===void 0||e.issues.length>0)throw new TypeError("expectedScope is not a valid Scope");return t}function ot(n,e){if(typeof n!="string"||!L(n)||n.length===0)throw new TypeError(`${e} must be a non-empty string`);return n}function E(n,e,t,i,r){if(N(n,t)){if(typeof e!="string"){f(n,t,"TYPE");return}if(!L(e)){f(n,t,"TYPE");return}if(n.bytes+=V(e),n.bytes>n.limits.entryBytesMax){f(n,t,"LIMIT",!0);return}switch(r){case"identifier":{let s=se(e);if(s<1||s>n.limits.identifierCharsMax){f(n,t,"LIMIT");return}if(z(e)||!Mt.test(e)){f(n,t,"FORMAT");return}return e}case"nonEmptyText":{if(e.length===0){f(n,t,"FORMAT");return}return e}case"summary":{if(e.length===0){f(n,t,"FORMAT");return}if(V(e)>n.limits.summaryBytesMax){f(n,t,"LIMIT");return}return e}case"timestamp":{if(!Vt(e)){f(n,t,"FORMAT");return}return e}case"text":return e}}}function Q(n,e,t,i,r){if(N(n,t)){if(typeof e!="number"){f(n,t,"TYPE");return}if(!Number.isFinite(e)){f(n,t,"NON_FINITE_NUMBER");return}if(r==="safeInteger"&&!Number.isSafeInteger(e)){f(n,t,"TYPE");return}return e}}function Ot(n,e,t,i){if(N(n,t)){if(typeof e!="boolean"){f(n,t,"TYPE");return}return e}}function A(n,e,t,i,r,s){if(!we(n,t,i)||!N(n,t))return;if(!M(e)){f(n,t,"TYPE");return}let o=new Map,a=!0;for(let l of Reflect.ownKeys(e)){if(typeof l!="string"){f(n,t,"TYPE");return}let u=Object.getOwnPropertyDescriptor(e,l);if(!u){f(n,t,"TYPE");return}if(!u.enumerable||"get"in u||"set"in u){f(n,m(t,l),"TYPE");return}if(Te.has(l)){f(n,m(t,l),"UNSAFE_KEY"),a=!1;continue}if(!r.has(l)){f(n,m(t,l),"UNKNOWN_PROPERTY"),a=!1;continue}o.set(l,u.value)}for(let l of s)o.has(l)||(f(n,m(t,l),"REQUIRED"),a=!1);return{values:o,valid:a}}var at=4294967295;function lt(n){if(!/^(0|[1-9][0-9]*)$/.test(n))return;let e=Number(n);if(!(!Number.isSafeInteger(e)||e<0||e>=at))return e}function ut(n,e,t){let i=Object.getOwnPropertyDescriptor(e,"length");if(!i||!("value"in i)||typeof i.value!="number"||!Number.isInteger(i.value)||i.value<0||i.value>at){f(n,m(t,"length"),"TYPE");return}return i.value}function Ce(n,e,t,i,r,s){if(!we(n,t,i)||!N(n,t))return;if(!Array.isArray(e)){f(n,t,"TYPE");return}let o=ut(n,e,t);if(o===void 0)return;if(o<r||o>s){f(n,t,"LIMIT");return}for(let l of Reflect.ownKeys(e)){if(l==="length")continue;let u=typeof l=="string"?lt(l):void 0;if(u===void 0||u>=o){f(n,t,"UNKNOWN_PROPERTY");return}}let a=[];for(let l=0;l<o;l+=1){let u=Object.getOwnPropertyDescriptor(e,String(l));if(!u||!u.enumerable||"get"in u||"set"in u){f(n,m(t,l),"TYPE");return}a.push(u.value)}return{length:o,read:l=>a[l]}}function Vt(n){let e=At.exec(n);if(!e)return!1;let t=Number(e[1]),i=Number(e[2]),r=Number(e[3]),s=Number(e[4]),o=Number(e[5]),a=Number(e[6]);if(i<1||i>12||r<1)return!1;let u=[31,jt(t)?29:28,31,30,31,30,31,31,30,31,30,31][i-1]??0;return r<=u&&s<=23&&o<=59&&a<=59}function jt(n){return n%4===0&&(n%100!==0||n%400===0)}function ae(n,e,t,i){let r=A(n,e,t,i,new Set(["tenantId","subject"]),["tenantId","subject"]);if(r===void 0)return;let s=E(n,r.values.get("tenantId"),m(t,"tenantId"),i+1,"identifier"),o=r.values.get("subject"),a=A(n,o,m(t,"subject"),i+1,new Set(["type","id"]),["type","id"]),l=a===void 0?void 0:E(n,a.values.get("type"),m(m(t,"subject"),"type"),i+2,"identifier"),u=a===void 0?void 0:E(n,a.values.get("id"),m(m(t,"subject"),"id"),i+2,"identifier");if(!(s===void 0||a===void 0||l===void 0||u===void 0)){if(n.expectedScope&&!Qe(n.expectedScope,{tenantId:s,subject:{type:l,id:u}})){f(n,t,"SCOPE_MISMATCH");return}return{tenantId:s,subject:{type:l,id:u}}}}function Ze(n,e,t,i){let r=A(n,e,t,i,new Set(["kind","id","label"]),["kind","label"]);if(r===void 0)return;let s=r.values.get("kind");if(r.values.has("kind")&&!N(n,m(t,"kind")))return;if(typeof s!="string"||!Ke.includes(s)){f(n,m(t,"kind"),"ENUM");return}let o=s,a=E(n,r.values.get("label"),m(t,"label"),i+1,"nonEmptyText");if(a===void 0||a.length===0)return;let l=r.values.get("id"),u={kind:o,label:a};if(r.values.has("id")){let d=E(n,l,m(t,"id"),i+1,"identifier");if(d===void 0)return;u.id=d}return u}function et(n,e,t,i){if(!M(e)){f(n,t,"TYPE");return}let r=Object.getOwnPropertyDescriptor(e,"state");if(!r||!("value"in r)||!r.enumerable){f(n,m(t,"state"),"REQUIRED");return}if(!N(n,m(t,"state")))return;let s=r.value;if(typeof s!="string"||!$e.includes(s)){f(n,m(t,"state"),"ENUM");return}if(s==="absent"||s==="redacted")return A(n,e,t,i,new Set(["state"]),["state"])===void 0?void 0:{state:s};let o=A(n,e,t,i,new Set(["state","value"]),["state","value"]);if(o===void 0)return;let a=o.values.get("value");if(a===null)return N(n,m(t,"value"))?{state:"value",value:null}:void 0;switch(typeof a){case"boolean":{let l=Ot(n,a,m(t,"value"),i+1);return l===void 0?void 0:{state:"value",value:l}}case"number":{let l=Q(n,a,m(t,"value"),i+1,"jsonNumber");return l===void 0?void 0:{state:"value",value:l}}case"string":{let l=E(n,a,m(t,"value"),i+1,"text");return l===void 0?void 0:{state:"value",value:l}}default:f(n,m(t,"value"),"TYPE");return}}function Dt(n,e,t,i){let r=A(n,e,t,i,new Set(["fieldId","label","before","after"]),["fieldId","label","before","after"]);if(r===void 0)return;let s=E(n,r.values.get("fieldId"),m(t,"fieldId"),i+1,"identifier"),o=E(n,r.values.get("label"),m(t,"label"),i+1,"nonEmptyText"),a=et(n,r.values.get("before"),m(t,"before"),i+1),l=et(n,r.values.get("after"),m(t,"after"),i+1);if(!(s===void 0||o===void 0||a===void 0||l===void 0))return{fieldId:s,label:o,before:a,after:l}}function Ee(n,e,t,i){if(N(n,t)){if(e===null)return null;switch(typeof e){case"boolean":return e;case"number":if(!Number.isFinite(e)){f(n,t,"NON_FINITE_NUMBER");return}return e;case"string":{if(!L(e)){f(n,t,"TYPE");return}if(n.bytes+=V(e),n.bytes>n.limits.entryBytesMax){f(n,t,"LIMIT",!0);return}return e}case"object":break;default:f(n,t,"TYPE");return}if(we(n,t,i)){if(typeof e=="object"&&n.ancestors.has(e)){f(n,t,"CYCLE",!0);return}n.ancestors.add(e);try{if(Array.isArray(e)){let s=ut(n,e,t);if(s===void 0)return;let o=[];for(let a=0;a<s;a+=1){let l=Object.getOwnPropertyDescriptor(e,String(a));if(!l||!l.enumerable||"get"in l||"set"in l){f(n,m(t,a),"TYPE");return}let u=Ee(n,l.value,m(t,a),i+1);if(u===void 0)return;o.push(u)}for(let a of Reflect.ownKeys(e)){if(a==="length")continue;let l=typeof a=="string"?lt(a):void 0;if(l===void 0||l>=s){f(n,t,"UNKNOWN_PROPERTY");return}}return o}if(!M(e)){f(n,t,"TYPE");return}let r={};for(let s of Reflect.ownKeys(e)){if(typeof s!="string"){f(n,t,"TYPE");return}if(!L(s)){f(n,m(t,s),"TYPE");return}if(Te.has(s)){f(n,m(t,s),"UNSAFE_KEY");return}let o=Object.getOwnPropertyDescriptor(e,s);if(!o||!o.enumerable){f(n,m(t,s),"TYPE");return}if("get"in o||"set"in o){f(n,m(t,s),"TYPE");return}let a=Ee(n,o.value,m(t,s),i+1);if(a===void 0)return;r[s]=a}return r}finally{n.ancestors.delete(e)}}}}function tt(n,e,t,i){let r=M(e)?e:void 0;if(!r){f(n,t,"TYPE");return}let s=Object.getOwnPropertyDescriptor(r,"format");if(s!==void 0&&"value"in s&&!N(n,m(t,"format")))return;let o=s&&"value"in s?s.value:void 0;if(typeof o!="string"||!qe.includes(o)){f(n,m(t,"format"),"ENUM");return}if(o==="plain"){let h=A(n,e,t,i,new Set(["format","text"]),["format","text"]);if(h===void 0)return;let y=E(n,h.values.get("text"),m(t,"text"),i+1,"text");return y===void 0?void 0:{format:"plain",text:y}}let a=A(n,e,t,i,new Set(["format","codec","formatVersion","data","plainText"]),["format","codec","formatVersion","data","plainText"]);if(a===void 0)return;let l=E(n,a.values.get("codec"),m(t,"codec"),i+1,"identifier"),u=Q(n,a.values.get("formatVersion"),m(t,"formatVersion"),i+1,"safeInteger"),d=Ee(n,a.values.get("data"),m(t,"data"),i+1),c=E(n,a.values.get("plainText"),m(t,"plainText"),i+1,"text");if(u!==void 0&&u<0){f(n,m(t,"formatVersion"),"LIMIT");return}if(!(l===void 0||u===void 0||d===void 0||c===void 0))return{format:"structured",codec:l,formatVersion:u,data:d,plainText:c}}function _t(n,e,t,i,r){let s=A(n,e,t,i,new Set(["kind","body","changes"]),["kind"]);if(s===void 0)return;let o=s.values.get("kind");if(s.values.has("kind")&&!N(n,m(t,"kind")))return;if(typeof o!="string"||!We.includes(o)){f(n,m(t,"kind"),"ENUM");return}let a=o;if(a!==r){f(n,m(t,"kind"),"FAMILY_CONTENT_MISMATCH");return}if(a==="comment"){if(s.values.has("changes")){f(n,m(t,"changes"),"UNKNOWN_PROPERTY");return}if(!s.values.has("body")){f(n,m(t,"body"),"REQUIRED");return}let u=tt(n,s.values.get("body"),m(t,"body"),i+1);return u===void 0?void 0:{kind:a,body:u}}if(a==="change"){if(s.values.has("body")){f(n,m(t,"body"),"UNKNOWN_PROPERTY");return}if(!s.values.has("changes")){f(n,m(t,"changes"),"REQUIRED");return}let u=Ce(n,s.values.get("changes"),m(t,"changes"),i+1,1,n.limits.changesPerEntryMax);if(u===void 0)return;let d=[];for(let c=0;c<u.length;c+=1){let h=Dt(n,u.read(c),m(m(t,"changes"),c),i+2);if(h===void 0)return;d.push(h)}return{kind:a,changes:d}}if(s.values.has("changes")){f(n,m(t,"changes"),"UNKNOWN_PROPERTY");return}let l;if(!(s.values.has("body")&&(l=tt(n,s.values.get("body"),m(t,"body"),i+1),l===void 0)))return l===void 0?{kind:a}:{kind:a,body:l}}function Bt(n,e){switch(e.kind){case"comment":return{...n,family:"comment",contentState:"visible",content:e};case"change":return{...n,family:"change",contentState:"visible",content:e};case"activity":return{...n,family:"activity",contentState:"visible",content:e}}}function Ft(n,e,t,i){let r=["schemaVersion","id","scope","projectionVersion","family","eventType","recordedAt","occurredAt","audience","actor","initiatedBy","summary","source","contentState"],s=new Set([...r,"content"]),a=A(n,e,t,i,s,["schemaVersion","id","scope","projectionVersion","family","eventType","recordedAt","audience","actor","summary","source","contentState"]);if(a===void 0)return;let l=a.values.get("schemaVersion");if(a.values.has("schemaVersion")&&!N(n,m(t,"schemaVersion")))return;if(l!==Se){f(n,m(t,"schemaVersion"),l===void 0?"REQUIRED":"SCHEMA_VERSION_UNSUPPORTED");return}let u=E(n,a.values.get("id"),m(t,"id"),i+1,"identifier"),d=ae(n,a.values.get("scope"),m(t,"scope"),i+1),c=Q(n,a.values.get("projectionVersion"),m(t,"projectionVersion"),i+1,"safeInteger");c!==void 0&&c<1&&f(n,m(t,"projectionVersion"),"LIMIT");let h=a.values.get("family");if(a.values.has("family")&&!N(n,m(t,"family")))return;if(typeof h!="string"||!ze.includes(h)){f(n,m(t,"family"),"ENUM");return}let y=h,v=E(n,a.values.get("eventType"),m(t,"eventType"),i+1,"identifier"),b=E(n,a.values.get("recordedAt"),m(t,"recordedAt"),i+1,"timestamp"),g=a.values.has("occurredAt")?E(n,a.values.get("occurredAt"),m(t,"occurredAt"),i+1,"timestamp"):void 0;if(a.values.has("occurredAt")&&g===void 0)return;let w=a.values.get("audience");if(a.values.has("audience")&&!N(n,m(t,"audience")))return;if(typeof w!="string"||!U.includes(w)){f(n,m(t,"audience"),"ENUM");return}let R=Ze(n,a.values.get("actor"),m(t,"actor"),i+1),C=a.values.has("initiatedBy")?Ze(n,a.values.get("initiatedBy"),m(t,"initiatedBy"),i+1):void 0;if(a.values.has("initiatedBy")&&C===void 0)return;let I=E(n,a.values.get("summary"),m(t,"summary"),i+1,"summary"),B=Ht(n,a.values.get("source"),m(t,"source"),i+1),P=a.values.get("contentState");if(a.values.has("contentState")&&!N(n,m(t,"contentState")))return;if(typeof P!="string"||!Ye.includes(P)){f(n,m(t,"contentState"),"ENUM");return}let H=P;if(u===void 0||d===void 0||c===void 0||c<1||v===void 0||b===void 0||R===void 0||I===void 0||B===void 0)return;let X={schemaVersion:Se,id:u,scope:d,projectionVersion:c,family:y,eventType:v,recordedAt:b,...g===void 0?{}:{occurredAt:g},audience:w,actor:R,...C===void 0?{}:{initiatedBy:C},summary:I,source:B};if(H==="visible"){if(!a.values.has("content")){f(n,m(t,"content"),"REQUIRED");return}let Y=_t(n,a.values.get("content"),m(t,"content"),i+1,y);return Y===void 0?void 0:Bt(X,Y)}if(a.values.has("content")){f(n,m(t,"content"),"UNKNOWN_PROPERTY");return}return{...X,contentState:H}}function Ht(n,e,t,i){let r=A(n,e,t,i,new Set(["name","eventId"]),["name"]);if(r===void 0)return;let s=E(n,r.values.get("name"),m(t,"name"),i+1,"identifier");if(s===void 0)return;let o={name:s};if(r.values.has("eventId")){let a=E(n,r.values.get("eventId"),m(t,"eventId"),i+1,"identifier");if(a===void 0)return;o.eventId=a}return o}function Ut(n,e,t,i){let r=A(n,e,t,i,new Set(["commentAudiences","maxCommentBytes"]),["commentAudiences","maxCommentBytes"]);if(r===void 0)return;let s=Ce(n,r.values.get("commentAudiences"),m(t,"commentAudiences"),i+1,0,2);if(s===void 0)return;let o=[];for(let l=0;l<s.length;l+=1){let u=s.read(l);if(typeof u!="string"||!U.includes(u)){f(n,m(m(t,"commentAudiences"),l),"ENUM");return}if(o.includes(u)){f(n,m(m(t,"commentAudiences"),l),"ENUM");return}o.push(u)}let a=Q(n,r.values.get("maxCommentBytes"),m(t,"maxCommentBytes"),i+1,"safeInteger");if(a===void 0||a<0||a>n.limits.plainTextBytesMax){a!==void 0&&f(n,m(t,"maxCommentBytes"),"LIMIT");return}return{commentAudiences:o,maxCommentBytes:a}}function le(n,e){let t=rt(e),i=Lt(t.limits),r=t.expectedScope===void 0?void 0:st(t.expectedScope),s=t.expectedViewId===void 0?void 0:ot(t.expectedViewId,"expectedViewId"),o=oe(i,r);try{return zt(o,i,n,s)}catch{return f(o,"","TYPE"),k(o)}}function zt(n,e,t,i){let r=A(n,t,"",1,new Set(["scope","viewId","accessVersion","entries","nextCursor","capabilities"]),["scope","viewId","accessVersion","entries","nextCursor","capabilities"]);if(r===void 0)return k(n);let s=ae(n,r.values.get("scope"),"/scope",2),o=E(n,r.values.get("viewId"),"/viewId",2,"identifier"),a=E(n,r.values.get("accessVersion"),"/accessVersion",2,"identifier");i!==void 0&&o!==void 0&&o!==i&&f(n,"/viewId","VALUE_MISMATCH");let l=r.values.get("entries"),u=Ce(n,l,"/entries",2,0,e.pageSizeMax),d=Ut(n,r.values.get("capabilities"),"/capabilities",2),c=r.values.get("nextCursor"),h=null;if(c!==null&&(typeof c!="string"||c.length===0||!L(c)||c.length>e.cursorBytesMax||V(c)>e.cursorBytesMax?f(n,"/nextCursor","CURSOR_INVALID"):h=c),s===void 0||o===void 0||a===void 0||u===void 0||d===void 0||c!==null&&h===null)return k(n);let y=[],v=[],b=new Map;for(let R=0;R<u.length&&!n.stopped;R+=1){let C=oe(e,s),I=Ft(C,u.read(R),m("/entries",R),1);if(Nt(n,C),n.stopped)break;if(I===void 0||C.issues.length>0)continue;if(K(I)>e.entryBytesMax){f(n,m("/entries",R),"LIMIT");continue}y.push(I);let B=b.get(I.id),P=_(I);if(B){(B.version!==I.projectionVersion||B.canonical!==P)&&f(n,m("/entries",R),"PROJECTION_CONFLICT");continue}b.set(I.id,{version:I.projectionVersion,canonical:P}),v.push(I)}if(n.stopped)return k(n);if(K({scope:s,viewId:o,accessVersion:a,entries:y,nextCursor:h,capabilities:d})>e.pageResponseBytesMax)return f(n,"","LIMIT"),k(n);if(n.issues.length>0)return k(n);let w={scope:s,viewId:o,accessVersion:a,entries:v,nextCursor:h,capabilities:d};return K(w)>e.pageResponseBytesMax?(f(n,"","LIMIT"),k(n)):it(w)}function Kt(n,e,t,i){let r=A(n,e,t,i,new Set(["submissionId","scope","entryId","committedAt","projection"]),["submissionId","scope","entryId","committedAt","projection"]);if(r===void 0)return;let s=E(n,r.values.get("submissionId"),m(t,"submissionId"),i+1,"identifier"),o=ae(n,r.values.get("scope"),m(t,"scope"),i+1),a=E(n,r.values.get("entryId"),m(t,"entryId"),i+1,"identifier"),l=E(n,r.values.get("committedAt"),m(t,"committedAt"),i+1,"timestamp"),u=r.values.get("projection");if(typeof u!="string"||!Ge.includes(u)){f(n,m(t,"projection"),"ENUM");return}if(!(s===void 0||o===void 0||a===void 0||l===void 0))return{submissionId:s,scope:o,entryId:a,committedAt:l,projection:u}}function xe(n,e){let t=rt(e),i=t.expectedScope===void 0?void 0:st(t.expectedScope),r=t.expectedSubmissionId===void 0?void 0:ot(t.expectedSubmissionId,"expectedSubmissionId"),s=oe({...S},i);try{return qt(s,n,r)}catch{return f(s,"","TYPE"),k(s)}}function qt(n,e,t){let i=M(e)?e:void 0;if(!i)return f(n,"","TYPE"),k(n);let r=Object.getOwnPropertyDescriptor(i,"status"),s=r&&"value"in r?r.value:void 0;if(typeof s!="string"||!Je.includes(s))return f(n,"/status","ENUM"),k(n);let o;if(s==="committed"){let a=A(n,e,"",1,new Set(["status","receipt"]),["status","receipt"]);if(a===void 0)return k(n);let l=Kt(n,a.values.get("receipt"),"/receipt",2);if(l===void 0)return k(n);o={status:"committed",receipt:l}}else if(s==="pending"){let a=A(n,e,"",1,new Set(["status","retryAfterMs"]),["status"]);if(a===void 0)return k(n);if(a.values.has("retryAfterMs")){let l=Q(n,a.values.get("retryAfterMs"),"/retryAfterMs",2,"safeInteger");if(l===void 0||l<0)return l!==void 0&&f(n,"/retryAfterMs","LIMIT"),k(n);o={status:"pending",retryAfterMs:l}}else o={status:"pending"}}else if(s==="rejected"){let a=A(n,e,"",1,new Set(["status","code","message"]),["status","code","message"]);if(a===void 0)return k(n);let l=E(n,a.values.get("code"),"/code",2,"identifier"),u=E(n,a.values.get("message"),"/message",2,"text");if(l===void 0||u===void 0||u.length===0||V(u)>S.errorMessageBytesMax)return u!==void 0&&V(u)>S.errorMessageBytesMax&&f(n,"/message","LIMIT"),u!==void 0&&u.length===0&&f(n,"/message","FORMAT"),k(n);o={status:"rejected",code:l,message:u}}else{if(A(n,e,"",1,new Set(["status"]),["status"])===void 0)return k(n);o={status:s}}return s==="committed"&&o.status==="committed"&&t!==void 0&&o.receipt.submissionId!==t&&f(n,"/receipt/submissionId","VALUE_MISMATCH"),n.issues.length>0?k(n):it(o)}function dt(n,e){let t;function i(){let s=t;t=void 0,s?.abort()}async function r(s,o,a,l={}){let u=t,d=new AbortController;t=d,u?.abort();let c=()=>d.abort(),h=()=>t!==d||d.signal.aborted||l.signal?.aborted;l.signal?.addEventListener("abort",c,{once:!0});try{if(h())return{status:"cancelled"};if(l.blocked)return{status:"blocked"};if(!n.listAround||o.parentEntryId!==void 0)return{status:"unsupported"};let{entryId:y,projectionVersion:v}=o,{scope:b,filter:g,limit:w}=s,R={scope:b,filter:g,limit:w,entryId:y,signal:d.signal};if(l.newer&&(!n.listNewer||w<2))return{status:"unsupported"};let C=l.newer?await n.listNewer(R):void 0;if(h())return{status:"cancelled"};if(l.newer&&(!C||typeof C.hasNewer!="boolean"))return{status:"failed"};let I=C?C.page:await n.listAround(R);if(h())return{status:"cancelled"};let B=le(I,{expectedScope:b});if(!B.ok)return{status:"failed"};let P=B.value,H=P.entries.at(C?-1:0);if(P.accessVersion!==a)return e?.(),{status:"unavailable"};if(C&&(I.entries.length!==P.entries.length||C.hasNewer&&P.entries.length===1||P.entries.some(Y=>Y.contentState!=="visible")))return{status:"failed"};if(H?.id!==y||H.contentState!=="visible")return{status:"unavailable"};let X=g.eventTypes;return P.entries.length>w||X?.length&&P.entries.some(Y=>!X.includes(Y.eventType))||v!==void 0&&H.projectionVersion<v?{status:"failed"}:{status:"ready",page:P,...C&&{hasNewer:C.hasNewer},changed:v!==void 0&&H.projectionVersion>v}}catch(y){if(h())return{status:"cancelled"};let v=y&&typeof y=="object"&&"code"in y?y.code:void 0;return re(v)?(e?.(),{status:"unavailable"}):{status:"failed"}}finally{l.signal?.removeEventListener("abort",c),t===d&&(t=void 0)}}return{around:r,invalidate:i,supportsNewer:()=>typeof n.listAround=="function"&&typeof n.listNewer=="function"}}var j=Object.freeze([]),$t="The timeline request failed.",Yt="The timeline response did not satisfy the contract.",Wt="The comment was rejected.",Gt=new Set(["committed","rejected"]);function x(n,e){if(!M(n))return;let t=Object.getOwnPropertyDescriptor(n,e);return t&&"value"in t?t.value:void 0}function J(n,e){if(!(n===null||typeof n!="object"&&typeof n!="function"))return n[e]}function Jt(n){let e=x(n,"tenantId"),t=x(n,"subject"),i=x(t,"type"),r=x(t,"id");if(!O(e)||!O(i)||!O(r))throw new TypeError("context.scope is not a valid Scope");return T({tenantId:e,subject:{type:i,id:r}})}function ct(n){if(!M(n))throw new TypeError("context must be a plain object");let e=x(n,"viewerKey");if(typeof e!="string"||e.length===0||!L(e)||z(e))throw new TypeError("context.viewerKey must be a non-empty string");return T({scope:Jt(x(n,"scope")),viewerKey:e})}function Xt(n,e){return n.viewerKey===e.viewerKey&&n.scope.tenantId===e.scope.tenantId&&n.scope.subject.type===e.scope.subject.type&&n.scope.subject.id===e.scope.subject.id}function Re(n){if(n===void 0)return T({});if(!M(n))throw new TypeError("filter must be a plain object");let e=x(n,"eventTypes");if(e===void 0)return T({});if(!Array.isArray(e))throw new TypeError("filter.eventTypes must be an array");let t=new Set;for(let i of e){if(!O(i))throw new TypeError("filter.eventTypes must contain identifiers");t.add(i)}if(t.size>S.filterEventTypesMax)throw new TypeError("filter contains too many event types");return t.size===0?T({}):T({eventTypes:[...t].sort()})}function mt(n){return n.eventTypes?n.eventTypes.join("\0"):""}function ue(n,e,t,i,r){if(n===void 0)return e;if(typeof n!="number"||!Number.isSafeInteger(n)||n<t||n>i)throw new TypeError(`${r} must be an integer within its supported LIMITS range`);return n}function q(){return T({phase:"editing",audience:"internal",submissionId:null,body:null,receipt:null,rejection:null,retryAfterMs:null,reconciliationRequired:!1,error:null,checking:!1,autoFollowCount:0,autoFollowStopped:!1})}function W(n){return n.submissionId!==null&&(n.phase==="sending"||n.phase==="pending"||n.phase==="unknown")}function de(n){return Gt.has(n.phase)}function Qt(n){return n.replace(/\r\n?/g,`
`)}function Zt(n,e){if(!M(n))throw new TypeError("submit input must be a plain object");let t=x(n,"audience");if(typeof t!="string"||!U.includes(t))throw new TypeError('submit.audience must be "participants" or "internal"');let i=x(n,"body");if(!M(i))throw new TypeError("submit.body must be a plain object");if(x(i,"format")!=="plain")throw new TypeError('submit.body.format must be "plain"');let r=x(i,"text");if(typeof r!="string")throw new TypeError("submit.body.text must be a string");if(!L(r))throw new TypeError("submit.body.text must be valid Unicode text");let s=Qt(r);if(s.trim().length===0)throw new TypeError("submit.body.text must not be empty or whitespace only");if(e===null)throw new TypeError("capabilities are not loaded; refresh before submitting");if(!e.commentAudiences.includes(t))throw new TypeError("submit.audience is not offered by the current capabilities");if(e.maxCommentBytes<=0)throw new TypeError("comment submission is not offered by the current capabilities");let o=Math.min(S.plainTextBytesMax,e.maxCommentBytes);if(V(s)>o)throw new TypeError("submit.body.text exceeds the maximum comment size");return{audience:t,body:T({format:"plain",text:s})}}function en(n,e){return n!==null&&_(n)===_(e)}function tn(n,e){let t=O(n)?n:"REJECTED",i=e.length>0&&L(e)&&V(e)<=S.errorMessageBytesMax?e:Wt;return{code:t,message:i}}function nn(n){if(n===void 0)return;if(n===null||typeof n!="object"&&typeof n!="function"||typeof J(n,"now")!="function"||typeof J(n,"setTimeout")!="function"||typeof J(n,"clearTimeout")!="function")throw new TypeError("submissionScheduler must provide now, setTimeout, and clearTimeout");let e=n;return{now:()=>e.now(),setTimeout:(t,i)=>e.setTimeout(t,i),clearTimeout:t=>e.clearTimeout(t)}}function Z(n,e){try{let t=Object.getOwnPropertyDescriptor(n,e);return t&&"value"in t?t.value:void 0}catch{return}}function ht(n){let e="UNAVAILABLE",t=$t,i,r;if(n!==null&&typeof n=="object"){let o=Z(n,"code"),a=re(o)??o,l=Z(n,"name")==="TimelineProviderError";typeof a=="string"&&Ue.includes(a)&&(e=a);let u=Z(n,"message");l&&typeof u=="string"&&u.length>0&&L(u)&&!z(u)&&V(u)<=S.errorMessageBytesMax&&(t=u);let d=Z(n,"retryAfterMs");typeof d=="number"&&Number.isSafeInteger(d)&&d>=0&&(i=d);let c=Z(n,"diagnosticId");O(c)&&(r=c)}let s={name:"TimelineProviderError",code:e,message:t};return i!==void 0&&(s.retryAfterMs=i),r!==void 0&&(s.diagnosticId=r),T(s)}function G(){return T({name:"TimelineProviderError",code:"CONTRACT_INVALID",message:Yt})}function D(){return T({loadingMore:!1,autoFollowStopped:!1,displayWindow:"latest",retentionReached:!1})}function ke(n){let e=0;for(let t of n)e+=K(t);return e}function ft(n){return n.some(e=>e.code==="PROJECTION_CONFLICT")?"PROJECTION_CONFLICT":"PAGE_SERIES_BROKEN"}var Ie=class{#U;#W;#t;#i;#l;#b;#P;#o;#O;#g;#I;#r=new Set;#e;entryIndex=new Map;seenCursors=new Set;#d=null;#E=0;#C=0;#v=0;#h=null;#n=!1;submissionEpoch=0;#x=0;#N=0;#u=!1;#c=!1;#p=!1;#m=null;#S=null;#X=null;#z=null;autoTimerHandle=null;#y=0;constructor(e){let t=e;if(!M(t))throw new TypeError("options must be a plain object");let i=x(t,"provider");if(i===null||typeof i!="object"&&typeof i!="function")throw new TypeError("options.provider must be a TimelineProvider");let r=J(i,"list");if(typeof r!="function")throw new TypeError("options.provider.list must be a function");this.#W=c=>r.call(i,c),this.#U=dt(e.provider,()=>this.invalidate({reason:"access"}));let s=J(i,"submitComment"),o=J(i,"getSubmissionStatus");this.#t=typeof s=="function"&&typeof o=="function"?c=>s.call(i,c):null,this.#i=typeof o=="function"&&typeof s=="function"?c=>o.call(i,c):null;let a=ct(x(t,"context")),l=Re(x(t,"filter")),u=x(t,"createSubmissionId");if(typeof u!="function")throw new TypeError("options.createSubmissionId must be a function");this.#l=u,this.#g=nn(x(t,"submissionScheduler")),this.#I=ue(x(t,"submissionPollIntervalMs"),2e3,0,6e5,"submissionPollIntervalMs");let d=x(t,"onSubmissionDetached");if(d!==void 0&&typeof d!="function")throw new TypeError("options.onSubmissionDetached must be a function");this.#O=d,this.#b=ue(x(t,"pageSize"),S.pageSizeDefault,1,S.pageSizeMax,"pageSize"),this.#P=ue(x(t,"retentionLimit"),S.retainedEntriesMax,1,S.retainedEntriesMax,"retentionLimit"),this.#o=ue(x(t,"maxRetainedBytes"),S.retainedDtoBytesMax,S.pageResponseBytesMax,S.retainedDtoBytesMax,"maxRetainedBytes"),this.#e=Object.freeze({context:a,filter:l,phase:"idle",generations:T({session:0,access:0,list:0}),entries:j,nextCursor:null,capabilities:null,viewId:null,accessVersion:null,retainedBytes:0,pagination:D(),stale:!1,error:null,contractViolation:null,submission:q()})}getState(){return this.#e}subscribe(e){return this.#n||typeof e!="function"?()=>{}:(this.#r.add(e),()=>{this.#r.delete(e)})}async refresh(){if(this.#n)return;let e=this.#K(),t=this.#M();this.#A({phase:"loading",generations:this.#V({list:1}),error:null,contractViolation:null,pagination:this.#j({loadingMore:!1,autoFollowStopped:!1})}),this.#_(t),this.#a(e)&&(this.#T(),this.#a(e)&&await this.#Z(e,!0))}#L=null;canShowNewer(){let e=this.#e;return!this.#n&&e.pagination.displayWindow==="older"&&!e.stale&&this.#w()>=2&&this.#U.supportsNewer()&&e.entries[0]?.contentState==="visible"&&e.entries[0].id!==this.#L}async showNewer({signal:e=new AbortController().signal,parentEntryId:t}={}){if(this.#n||e.aborted)return{status:"cancelled"};if(t!==void 0||!this.#U.supportsNewer()||this.#w()<2)return{status:"unsupported"};let{entries:i,filter:r}=this.#e;if(!this.canShowNewer())return{status:this.#L&&i[0]?.id===this.#L?"end":"unavailable"};let s=i[0],o=await this.#$({entryId:s.id,projectionVersion:s.projectionVersion},r,e,!0);return o!=="ready"?{status:o}:this.#e.entries===i?{status:"end"}:{status:"shown",changed:!1}}loadAround(e,t,i){return this.#$(e,t,i,!1)}async#$(e,t,i,r){if(this.#n||i.aborted)return"cancelled";let{accessVersion:s,context:o,pagination:a,phase:l}=this.#e,u=this.#v;if(l==="loading"||a.loadingMore)return"blocked";if(!s||e!==null&&!O(e.entryId))return"unavailable";let d=Re(t),c=this.#K();if(e===null){let b=()=>i.aborted||u!==this.#v,g=await this.#Z(c,!1,{filter:d,signal:i,cancelled:b});return b()||!this.#a(c)?"cancelled":g?"ready":"failed"}let h=this.#M(),y=new AbortController;this.#h=y;let v=()=>y.abort();i.addEventListener("abort",v,{once:!0});try{if(this.#_(h),y.signal.aborted)return"cancelled";let b=await this.#U.around({scope:o.scope,filter:d,limit:this.#w()},e,s,{signal:y.signal,newer:r});if(y.signal.aborted||!this.#a(c)||u!==this.#v)return"cancelled";if(b.status!=="ready")return b.status;let g=b.page;if(ke(g.entries)>this.#o)return"failed";if(r){if(g.viewId===this.#e.viewId||g.nextCursor&&this.seenCursors.has(g.nextCursor)||g.entries.slice(0,-1).some(w=>this.#e.entries.some(R=>R.id===w.id)))return"failed";if(g.entries.length===1)return this.#L=e.entryId,this.#T(),this.#a(c)?"ready":"cancelled"}return this.#L=r&&!b.hasNewer?g.entries[0].id:null,this.#A({filter:d,generations:this.#V({list:1})}),this.#ce(c,g,!1,new Set(g.nextCursor?[g.nextCursor]:[]),"older"),this.#a(c)?"ready":"cancelled"}finally{i.removeEventListener("abort",v),this.#h===y&&(this.#h=null)}}async loadMore(){if(this.#n)return;let e=this.#e;if(e.pagination.loadingMore||e.phase==="loading"||e.nextCursor===null)return;let t=this.#K(),i=this.#M();if(this.#A({error:null,contractViolation:null,pagination:this.#j({loadingMore:!0,autoFollowStopped:!1})}),this.#_(i),!this.#a(t))return;let r=e.nextCursor,s=new Set;if(s.add(r),this.#T(),!this.#a(t))return;let o=r,a=0;for(;;){if(!this.#a(t))return;let l=await this.#J(t,o);if(!this.#Q(l.token)||!this.#a(t))return;if(!l.ok){await this.#me(t,l.error,!1,!0);return}let u=this.#f(l.page);if(u===null){await this.#ne(t,"PAGE_SERIES_BROKEN",!0);return}if(!u.ok){await this.#ne(t,ft(u.issues),!0);return}let d=u.value;if(this.#e.accessVersion!==null&&d.accessVersion!==this.#e.accessVersion){await this.#ie(t,!0);return}if(this.#e.viewId!==null&&d.viewId!==this.#e.viewId){await this.#ne(t,"PAGE_SERIES_BROKEN",!0);return}if(d.nextCursor!==null&&this.#le(d.nextCursor,s)){this.#ee(t);return}if(d.nextCursor!==null&&s.add(d.nextCursor),d.entries.length===0&&d.nextCursor!==null&&a<S.emptyPageAutoFollowMax){a+=1,o=d.nextCursor;continue}let c=this.#ge(d);if(c.kind==="conflict"){await this.#ne(t,c.violation,!0);return}if(c.kind==="overflow"){this.#s({phase:"error",error:G(),contractViolation:"PAGE_SERIES_BROKEN",pagination:this.#j({loadingMore:!1}),stale:!1});return}this.#ue(t,d,c,d.entries.length===0&&d.nextCursor!==null,s);return}}async setContext(e){if(this.#n)return;let t=ct(e);if(Xt(t,this.#e.context))return;let i=this.#K(),r=this.#M(),s=this.#G(),o=this.#ye("context-change");this.seenCursors=new Set,this.#F(j),this.#d=null,this.#A({context:t,generations:this.#V({session:1,access:1,list:1}),...this.#D(),phase:"loading",stale:!1,error:null,contractViolation:null,pagination:D(),submission:q()}),this.#be(o),this.#_(r),this.#B(s),this.#a(i)&&(this.#T(),this.#a(i)&&await this.#Z(i,!0))}async setFilter(e){if(this.#n)return;let t=Re(e);if(mt(t)===mt(this.#e.filter))return;let i=this.#K(),r=this.#M();this.seenCursors=new Set,this.#F(j),this.#A({filter:t,generations:this.#V({list:1}),...this.#D(),phase:"loading",stale:!1,error:null,contractViolation:null,pagination:D()}),this.#_(r),this.#a(i)&&(this.#T(),this.#a(i)&&await this.#Z(i,!0))}async submit(e){if(this.#n||W(this.#e.submission)||this.#p)return;if(this.#t===null||this.#i===null)throw new ie;let t=Zt(e,this.#e.capabilities),i=this.submissionEpoch;this.#p=!0;let r;try{r=this.#l()}finally{this.#p=!1}if(this.#n||i!==this.submissionEpoch)return;if(!O(r))throw new TypeError("createSubmissionId() must return a valid identifier");let s=this.#m,o=this.#S;this.#m=null,this.#S=null,this.#u=!1,this.#c=!1,this.#x+=1,this.#N+=1;let a=T({tenantId:this.#e.context.scope.tenantId,subject:T({type:this.#e.context.scope.subject.type,id:this.#e.context.scope.subject.id})}),l=this.submissionEpoch+=1;this.#X=a,this.#z=null,this.#s({contractViolation:this.#e.contractViolation?.startsWith("SUBMISSION_")?null:this.#e.contractViolation,submission:T({phase:"sending",audience:t.audience,submissionId:r,body:t.body,receipt:null,rejection:null,retryAfterMs:null,reconciliationRequired:!1,error:null,checking:!1,autoFollowCount:0,autoFollowStopped:!1})}),this.#R(s),this.#R(o),!(this.#n||!this.#k(l,r))&&await this.sendSubmission({epoch:l,submissionId:r,scope:a,audience:t.audience,body:t.body})}async resolveSubmission(){if(this.#n)return;let e=this.#e.submission;!W(e)||e.submissionId===null||this.#c||this.#i===null||await this.#Y()}async retrySubmission(){if(this.#n)return;let e=this.#e.submission;if(e.phase!=="unknown"||e.submissionId===null||e.body===null||e.reconciliationRequired||this.#c||this.#u||this.#t===null||this.#i===null)return;let t=this.submissionEpoch,i=e.submissionId,r=await this.#Y();if(this.#n||r!=="unknown"||!this.#k(t,i))return;let s=this.#e.submission;if(s.submissionId===null||s.submissionId!==i||s.body===null||s.phase!=="unknown"||s.reconciliationRequired||this.#c||this.#u||this.#X===null)return;let o=this.#X;if(o===null)return;let a=this.submissionEpoch,l=s.submissionId,u=s.audience,d=s.body,c=this.#te();this.#n||this.#c||this.#u||c!==this.#y||a!==this.submissionEpoch||l!==this.#e.submission.submissionId||await this.sendSubmission({epoch:a,submissionId:l,scope:o,audience:u,body:d})}invalidate(e){if(this.#n)return;let t=x(e,"reason");if(t!=="access"&&t!=="data")throw new TypeError('invalidate.reason must be "access" or "data"');if(t==="data"){this.#L=null,this.#v++,this.#e.stale?this.#T():this.#s({stale:!0});return}this.#K();let i=this.#M(),r=this.#G(),s=this.#ye("access");this.seenCursors=new Set,this.#F(j),this.#d=null,this.#A({...this.#D(),generations:this.#V({access:1}),phase:"idle",stale:!1,error:null,contractViolation:null,pagination:D(),submission:q()}),this.#be(s),this.#_(i),this.#B(r),this.#T()}destroy(){if(this.#n)return;this.#n=!0,this.#K();let e=this.#M(),t=this.#G(),i=this.#ye("destroy");this.#r.clear(),this.#d=null,this.#F(j),this.seenCursors=new Set,this.#e=Object.freeze({...this.#e,...this.#D(),phase:"destroyed",stale:!1,error:null,contractViolation:null,pagination:D(),submission:q()}),this.#be(i),this.#_(e),this.#B(t)}#V(e){return T({session:this.#e.generations.session+(e.session??0),access:this.#e.generations.access+(e.access??0),list:this.#e.generations.list+(e.list??0)})}#j(e){return T({...this.#e.pagination,...e})}#w(){return Math.min(this.#b,this.#P)}#f(e){try{return le(e,{expectedScope:this.#e.context.scope,limits:{pageSizeMax:this.#w()}})}catch{return null}}#A(e){this.#e=Object.freeze({...this.#e,...e})}#s(e){this.#A(e),this.#T()}#T(){if(!this.#n)for(let e of[...this.#r]){if(this.#n)return;try{e(this.#e)}catch{}}}#K(){return this.#C+=1,this.#C}#M(){let e=this.#h;return this.#h=null,this.#E+=1,e}#_(e){this.#R(e)}#R(e){if(e!==null)try{e.abort()}catch{}}#G(){this.submissionEpoch+=1,this.#x+=1,this.#N+=1,this.#u=!1,this.#c=!1;let e=this.#m,t=this.#S;this.#m=null,this.#S=null;let i=this.autoTimerHandle;return this.autoTimerHandle=null,this.#y+=1,{submission:e,status:t,timer:i}}#B(e){if(this.#R(e.submission),this.#R(e.status),this.#g!==void 0&&e.timer!==null)try{this.#g.clearTimeout(e.timer)}catch{}}#a(e){return!this.#n&&e===this.#C}#Q(e){return!this.#n&&e===this.#E}async#J(e,t,i){let r=this.#M();if(this.#_(r),!this.#a(e)||i?.signal.aborted)return{token:-1,ok:!1,error:null};let s=new AbortController;this.#h=s;let o=this.#E+=1,a={scope:this.#e.context.scope,filter:i?.filter??this.#e.filter,limit:this.#w(),signal:i?AbortSignal.any([s.signal,i.signal]):s.signal,...t===void 0?{}:{cursor:t}};try{let l=await this.#W(Object.freeze(a));return{token:o,ok:!0,page:l}}catch(l){return{token:o,ok:!1,error:l}}}async#Z(e,t,i){let r,s=0,o=null,a=null,l=new Set;for(;;){if(!this.#a(e))return;let u=await this.#J(e,r,i);if(!this.#Q(u.token)||!this.#a(e)||i?.cancelled())return;if(!u.ok){await this.#me(e,u.error,!0,t);return}let d=this.#f(u.page);if(d===null){this.#ae(e,"PAGE_SERIES_BROKEN");return}if(!d.ok){this.#ae(e,ft(d.issues));return}let c=d.value;if(this.#d!==null&&c.accessVersion!==this.#d||a!==null&&c.accessVersion!==a){await this.#ie(e,t);return}if(o!==null&&c.viewId!==o){await this.#ne(e,"PAGE_SERIES_BROKEN",t);return}if(o=c.viewId,a=c.accessVersion,c.nextCursor!==null&&l.has(c.nextCursor)){this.#ee(e);return}if(c.nextCursor!==null&&l.add(c.nextCursor),c.entries.length===0&&c.nextCursor!==null&&s<S.emptyPageAutoFollowMax){s+=1,r=c.nextCursor;continue}if(i){if(i.cancelled()||!this.#a(e))return;this.#A({filter:i.filter,generations:this.#V({list:1})})}return this.#ce(e,c,c.entries.length===0&&c.nextCursor!==null,l),this.#e.phase==="ready"?!0:void 0}}#ce(e,t,i,r,s="latest"){if(!this.#a(e))return;let o=ke(t.entries);if(t.entries.length>this.#P||o>this.#o){this.#ae(e,"PAGE_SERIES_BROKEN");return}this.seenCursors=r,this.#F(t.entries),s==="latest"&&(this.#L=null),this.#d=t.accessVersion,this.#s({entries:t.entries,nextCursor:t.nextCursor,capabilities:t.capabilities,viewId:t.viewId,accessVersion:t.accessVersion,retainedBytes:o,phase:"ready",stale:!1,error:null,contractViolation:null,pagination:T({loadingMore:!1,autoFollowStopped:i,displayWindow:s,retentionReached:this.#he(t.entries.length,o)})})}#ae(e,t){this.#a(e)&&(this.seenCursors=new Set,this.#F(j),this.#s({...this.#D(),phase:"error",stale:!1,error:G(),contractViolation:t,pagination:D()}))}async#me(e,t,i,r){if(!this.#a(e))return;let s=ht(t);if(s.code==="VIEW_CHANGED"&&r){await this.#ie(e,!0);return}if(s.code==="ACCESS_DENIED"||s.code==="SESSION_EXPIRED"||s.code==="VIEW_CHANGED"){let o=this.#M(),a=this.#G(),l=this.#ye("access");if(this.seenCursors=new Set,this.#F(j),this.#d=null,this.#A({...this.#D(),generations:this.#V({access:1,...s.code==="SESSION_EXPIRED"?{session:1}:{}}),phase:"error",stale:!1,error:s,contractViolation:null,pagination:D(),submission:q()}),this.#be(l),this.#_(o),this.#B(a),!this.#a(e))return;this.#T();return}if(s.code==="CURSOR_EXPIRED"){this.seenCursors=new Set,this.#s({phase:"error",stale:!1,error:s,contractViolation:null,nextCursor:null,pagination:this.#j({loadingMore:!1,autoFollowStopped:!0})});return}if(s.code==="UNAVAILABLE"||s.code==="RATE_LIMITED"){this.#s({phase:"error",stale:this.#e.entries.length>0,error:s,contractViolation:null,pagination:this.#j({loadingMore:!1})});return}if(!i){this.seenCursors=new Set,this.#s({phase:"error",stale:!1,error:s,contractViolation:s.code==="CONTRACT_INVALID"?"PAGE_SERIES_BROKEN":null,nextCursor:null,pagination:this.#j({loadingMore:!1,autoFollowStopped:!0})});return}this.seenCursors=new Set,this.#F(j),this.#s({...this.#D(),phase:"error",stale:!1,error:s,contractViolation:null,pagination:D()})}async#ie(e,t){if(!this.#a(e))return;let i=this.#M(),r=this.#G(),s=this.#ye("access");if(this.seenCursors=new Set,this.#F(j),this.#d=null,this.#A({...this.#D(),generations:this.#V({access:1,list:1}),phase:"loading",stale:!1,error:null,contractViolation:null,pagination:D(),submission:q()}),this.#be(s),this.#_(i),this.#B(r),!!this.#a(e)&&(this.#T(),!!this.#a(e))){if(!t){this.#s({phase:"error",error:G(),contractViolation:null});return}await this.#Z(e,!1)}}async#ne(e,t,i){if(!this.#a(e))return;let r=this.#M();if(this.seenCursors=new Set,this.#F(j),this.#A({...this.#D(),generations:this.#V({list:1}),phase:"loading",stale:!1,error:null,contractViolation:t,pagination:D()}),this.#_(r),!!this.#a(e)&&(this.#T(),!!this.#a(e))){if(!i){this.#s({phase:"error",error:G(),nextCursor:null,pagination:this.#j({loadingMore:!1,autoFollowStopped:!0})});return}await this.#Z(e,!1)}}#le(e,t){return this.seenCursors.has(e)||t.has(e)}#ee(e){this.#a(e)&&(this.seenCursors=new Set,this.#s({phase:"error",stale:!1,error:G(),contractViolation:"CURSOR_REPEATED",nextCursor:null,pagination:this.#j({loadingMore:!1,autoFollowStopped:!0})}))}#ge(e){let t=[],i=0;for(let a of e.entries){let l=this.entryIndex.get(a.id);if(l){let u=_(a);if(l.version!==a.projectionVersion)return{kind:"conflict",violation:"PAGE_SERIES_BROKEN"};if(l.canonical!==u)return{kind:"conflict",violation:"PROJECTION_CONFLICT"};continue}t.push(a),i+=K(a)}let r=ke(e.entries);if(e.entries.length>this.#P||r>this.#o)return{kind:"overflow"};let s=[...this.#e.entries,...t],o=this.#e.retainedBytes+i;return s.length>this.#P||o>this.#o?{kind:"replace",entries:e.entries,bytes:r,displayWindow:"older",retentionReached:this.#he(e.entries.length,r)}:{kind:"append",entries:Object.freeze(s),bytes:o,added:t,displayWindow:this.#e.pagination.displayWindow,retentionReached:this.#he(s.length,o)}}#ue(e,t,i,r,s){if(this.#a(e)){for(let o of s)this.seenCursors.add(o);if(i.kind==="replace")this.#F(i.entries);else for(let o of i.added)this.entryIndex.set(o.id,{version:o.projectionVersion,canonical:_(o)});this.#s({entries:i.entries,nextCursor:t.nextCursor,capabilities:t.capabilities,retainedBytes:i.bytes,phase:"ready",stale:!1,error:null,contractViolation:null,pagination:T({loadingMore:!1,autoFollowStopped:r,displayWindow:i.displayWindow,retentionReached:i.retentionReached})})}}#he(e,t){return e>=this.#P||t>=this.#o}#F(e){this.entryIndex=new Map;for(let t of e)this.entryIndex.set(t.id,{version:t.projectionVersion,canonical:_(t)})}#D(){return this.#L=null,{entries:j,nextCursor:null,capabilities:null,viewId:null,accessVersion:null,retainedBytes:0}}#k(e,t){return!this.#n&&e===this.submissionEpoch&&this.#e.submission.submissionId===t}#fe(e,t,i){return this.#k(e,t)&&i===this.#N}#H(e){this.#s({submission:T({...this.#e.submission,...e})})}async sendSubmission(e){if(this.#n||this.#t===null||!this.#k(e.epoch,e.submissionId)||(this.#te(),this.#n||!this.#k(e.epoch,e.submissionId)))return;let t=this.#x+=1,i=new AbortController;this.#m=i,this.#u=!0;let r=Object.freeze({scope:e.scope,submissionId:e.submissionId,audience:e.audience,body:e.body,signal:i.signal}),s;try{s=await this.#t(r)}catch(a){if(!this.#k(e.epoch,e.submissionId)||t!==this.#x||(this.#u=!1,this.#m=null,de(this.#e.submission)))return;this.#pe(a,"submit",e.epoch,e.submissionId);return}if(!this.#k(e.epoch,e.submissionId)||t!==this.#x)return;this.#u=!1,this.#m=null;let o;try{o=xe(s,{expectedScope:e.scope,expectedSubmissionId:e.submissionId})}catch{this.#se(e.epoch,e.submissionId);return}if(!o.ok){this.#se(e.epoch,e.submissionId);return}this.#re(o.value,"submit",e.epoch,e.submissionId)}async#Y(){let e=this.#e.submission,t=e.submissionId;if(t===null||!W(e)||this.#i===null||this.#n||this.#c)return"superseded";let i=this.submissionEpoch,r=this.#X??this.#e.context.scope;if(this.#te(),this.#n||this.#c||!this.#k(i,t))return"superseded";let s=this.#N+=1,o=new AbortController;if(this.#S=o,this.#c=!0,this.#H({checking:!0,error:null}),!this.#fe(i,t,s))return s===this.#N&&(this.#c=!1,this.#S=null),"superseded";let a;try{a=await this.#i(Object.freeze({scope:r,submissionId:t,signal:o.signal}))}catch(u){return!this.#fe(i,t,s)||(this.#c=!1,this.#S=null,de(this.#e.submission))?"superseded":(this.#pe(u,"status",i,t),"error")}if(!this.#fe(i,t,s))return"superseded";this.#c=!1,this.#S=null;let l;try{l=xe(a,{expectedScope:r,expectedSubmissionId:t})}catch{return this.#se(i,t),"invalid"}return l.ok?this.#re(l.value,"status",i,t):(this.#se(i,t),"invalid")}#re(e,t,i,r){if(!this.#k(i,r))return"superseded";let s=this.#e.submission,o=de(s);if(e.status==="committed")return o?s.phase==="committed"&&en(s.receipt,e.receipt)?(this.#q(i,r),"committed"):(this.#de(i,r),"committed"):(this.#H({phase:"committed",receipt:e.receipt,rejection:null,body:null,retryAfterMs:null,reconciliationRequired:!1,error:null,checking:!1,autoFollowStopped:!1}),this.#ve(t,i,r),"committed");if(e.status==="rejected"){let a=T(tn(e.code,e.message));return o?s.phase==="rejected"&&s.rejection!==null&&s.rejection.code===a.code&&s.rejection.message===a.message?(this.#q(i,r),"rejected"):(this.#de(i,r),"rejected"):(this.#H({phase:"rejected",receipt:null,rejection:a,body:null,retryAfterMs:null,reconciliationRequired:!1,error:null,checking:!1,autoFollowStopped:!1}),this.#ve(t,i,r),"rejected")}return o?(this.#q(i,r),s.phase==="committed"?"committed":"rejected"):s.reconciliationRequired?(this.#q(i,r),s.phase==="expired"?"expired":s.phase==="pending"?"pending":"unknown"):e.status==="pending"?(this.#H({phase:"pending",retryAfterMs:e.retryAfterMs??null,reconciliationRequired:!1,error:null,checking:!1}),this.scheduleAutoFollow(e.retryAfterMs??0,i,r),"pending"):e.status==="unknown"?(this.#H({phase:"unknown",retryAfterMs:null,error:null,checking:!1}),this.scheduleAutoFollow(0,i,r),"unknown"):(this.#te(),this.#k(i,r)?(this.#H({phase:"expired",body:null,retryAfterMs:null,error:null,checking:!1,reconciliationRequired:!0,autoFollowStopped:!0}),"expired"):"superseded")}#q(e,t){this.#k(e,t)&&this.#e.submission.checking&&!this.#c&&this.#H({checking:!1})}#de(e,t){if(!this.#k(e,t)||(this.#te(),!this.#k(e,t)))return;let i=this.#e.submission;this.#s({contractViolation:"SUBMISSION_TERMINAL_CONFLICT",submission:T({...i,checking:!1,reconciliationRequired:!0,autoFollowStopped:!0})})}#se(e,t){if(this.#k(e,t)){if(de(this.#e.submission)){this.#q(e,t);return}if(this.#e.submission.reconciliationRequired){this.#q(e,t);return}this.#te(),this.#k(e,t)&&this.#s({contractViolation:"SUBMISSION_RECEIPT_INVALID",submission:T({...this.#e.submission,phase:"unknown",receipt:null,rejection:null,retryAfterMs:null,reconciliationRequired:!0,error:G(),checking:!1,autoFollowStopped:!0})})}}#pe(e,t,i,r){if(!this.#k(i,r))return;let s=ht(e);if(s.code==="ACCESS_DENIED"||s.code==="SESSION_EXPIRED"||s.code==="VIEW_CHANGED"){this.#oe(s,s.code==="SESSION_EXPIRED");return}if(this.#e.submission.reconciliationRequired){this.#q(i,r);return}if(s.code==="RECONCILIATION_REQUIRED"||s.code==="IDEMPOTENCY_CONFLICT"||s.code==="CONTRACT_INVALID"){if(this.#te(),!this.#k(i,r))return;this.#H({phase:"unknown",retryAfterMs:null,error:s,checking:!1,reconciliationRequired:!0,autoFollowStopped:!0});return}let o=t==="submit"?"unknown":this.#e.submission.phase==="pending"?"pending":"unknown",a=s.retryAfterMs??(t==="status"?this.#e.submission.retryAfterMs:null);this.#H({phase:o,retryAfterMs:a,error:s,checking:!1}),this.scheduleAutoFollow(a??0,i,r)}#oe(e,t){let i=this.#M(),r=this.#G(),s=this.#ye("access");this.#K(),this.seenCursors=new Set,this.#F(j),this.#d=null,this.#A({...this.#D(),generations:this.#V({access:1,...t?{session:1}:{}}),phase:"error",stale:!1,error:e,contractViolation:null,pagination:D(),submission:q()}),this.#be(s),this.#_(i),this.#B(r),this.#T()}#ve(e,t,i){if(!this.#k(t,i))return;let r=e==="status"?this.#m:this.#S;this.#te(),this.#R(r)}#te(){this.#y+=1;let e=this.#y,t=this.autoTimerHandle;return this.autoTimerHandle=null,this.#Se(t),e}#Se(e){if(!(e===null||this.#g===void 0))try{this.#g.clearTimeout(e)}catch{}}scheduleAutoFollow(e,t,i){let r=this.#g;if(r===void 0||this.#n)return;let s=this.#e.submission;if(!W(s)||s.submissionId!==i||s.reconciliationRequired)return;if(s.autoFollowCount>=S.statusPollMax){s.autoFollowStopped||this.#H({autoFollowStopped:!0});return}if(this.#c)return;let o=this.#te();if(this.#n||o!==this.#y||this.#c)return;let a=Math.max(this.#I,e,0),l;try{l=r.now()}catch{return}if(this.#n||o!==this.#y||this.#c)return;let u=l+a,d;try{d=r.setTimeout(()=>{this.#Te(o,u,t,i)},a)}catch{return}if(this.#n||o!==this.#y){this.#Se(d);return}this.autoTimerHandle=d}#Te(e,t,i,r){if(this.#n||e!==this.#y)return;this.autoTimerHandle=null;let s=this.#g;if(s===void 0)return;let o;try{o=s.now()}catch{return}if(this.#n||e!==this.#y)return;if(o<t){let l;try{l=s.setTimeout(()=>this.#Te(e,t,i,r),t-o)}catch{return}if(this.#n||e!==this.#y){this.#Se(l);return}this.autoTimerHandle=l;return}let a=this.#e.submission;if(!(i!==this.submissionEpoch||a.submissionId!==r||!W(a)||a.reconciliationRequired)){if(a.autoFollowCount>=S.statusPollMax){a.autoFollowStopped||this.#H({autoFollowStopped:!0});return}if(this.#H({autoFollowCount:a.autoFollowCount+1}),!(this.#n||i!==this.submissionEpoch||this.#e.submission.submissionId!==r)){if(this.#c||e!==this.#y){this.#e.submission.autoFollowCount===a.autoFollowCount+1&&this.#H({autoFollowCount:a.autoFollowCount});return}this.#Y().catch(()=>{})}}}#ye(e){let t=this.#e.submission;if(!W(t)||t.submissionId===null||this.#z===t.submissionId)return null;this.#z=t.submissionId;let i=this.#X??this.#e.context.scope;return this.#X=null,Object.freeze({scope:i,submissionId:t.submissionId,reason:e})}#be(e){if(!(e===null||!this.#O))try{this.#O(e)}catch{}}};function Ae(n){return new Ie(n)}function Me(n,e,t){let i,r,s={status:"cancelled"};async function o(a,l={},u,d=!1){let c=r,h=new AbortController;r=h,c?.abort();let y=()=>h.abort(),{signal:v}=h;try{if(v.aborted||l.signal?.aborted)return s;if(d&&(!t||l.parentEntryId!==void 0&&!O(l.parentEntryId)))return{status:"unsupported"};if(!d&&(!a||(a.entryId===void 0?!u:!O(a.entryId))||a.parentEntryId!==void 0&&!O(a.parentEntryId)||a.projectionVersion!==void 0&&(!Number.isSafeInteger(a.projectionVersion)||a.projectionVersion<1)))return{status:"unavailable"};let b=i??n();l.signal?.addEventListener("abort",y,{once:!0});let g=new Promise(R=>v.addEventListener("abort",()=>R(s),{once:!0})),w=await Promise.race([d?t({...l,signal:v}):e({...a},{...l,signal:v},u),g]);return v.aborted?s:(w.status==="shown"?i=u?void 0:b:u&&w.status==="unavailable"&&(i=void 0),w)}catch{return v.aborted?s:{status:"failed"}}finally{l.signal?.removeEventListener("abort",y),r===h&&(r=void 0)}}return{revealEntry:(a,l)=>o(a,l),showNewer:a=>o(void 0,a??{},void 0,!0),restorePosition:a=>o(i,a,i),reset(){i=void 0,r?.abort()}}}function Pe(n,e){try{let t=n?.(e);if(typeof t!="string")return;let i=new URL(t);if(/^https?:$/.test(i.protocol)&&!i.username&&!i.password)return i.href}catch{}}var pt=new Map,rn=Date.UTC(2e3,0,1,12),yt=new Map,sn=(()=>{let n=new Date(0);return n.setUTCFullYear(1,0,3),n.setUTCHours(0,0,0,0),n.getTime()})();function $(n){if(typeof n!="string"||n.trim()==="")return"en";try{return Intl.getCanonicalLocales(n)[0]??"en"}catch{return"en"}}function F(n){if(typeof n!="string"||n.trim()==="")return"UTC";try{return new Intl.DateTimeFormat("en",{timeZone:n}).format(0),n}catch{return"UTC"}}function ce(n,e,t){let i=`${n}\0${e}\0${t}`,r=pt.get(i);if(r)return r;let s=n==="exact"||n==="exact-era"?{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",timeZoneName:"short",timeZone:t}:n==="day"||n==="day-era"?{weekday:"long",year:"numeric",month:"long",day:"numeric",timeZone:t}:{year:"numeric",month:"2-digit",day:"2-digit",era:"short",calendar:"gregory",numberingSystem:"latn",timeZone:t},o=n==="exact-era"||n==="day-era"?{...s,era:"short"}:s,a=new Intl.DateTimeFormat(e,o);return pt.set(i,a),a}function Ne(n){let e=Date.parse(n);return Number.isFinite(e)?e:null}function on(n){let e=n.find(t=>t.type==="era")?.value;return e||null}function Le(n,e){try{let t=ce("day-key","en",e).formatToParts(n),i=t.find(o=>o.type==="year")?.value??"",r=t.find(o=>o.type==="month")?.value??"",s=t.find(o=>o.type==="day")?.value??"";return!i||!r||!s?null:{year:i,month:r,day:s,era:on(t)}}catch{return null}}function bt(n){let e=yt.get(n);if(e!==void 0)return e;let i=Le(rn,n)?.era??null;return yt.set(n,i),i}function an(n,e){if(n>=sn)return!1;let t=Le(n,e);if(t?.era==null)return!1;let i=bt(e);return i!==null&&t.era!==i}function ln(n){let e=Number(n);if(!Number.isSafeInteger(e)||e<=0)return null;let t=1-e;return t===0?"0000":`-${String(-t).padStart(4,"0")}`}function un(n){return n==="gregory"||n==="iso8601"}function gt(n,e,t,i){if(!an(i,t))return n;try{let r=ce(n,e,t).resolvedOptions().calendar;if(un(r))return n==="exact"?"exact-era":"day-era"}catch{}return n}function me(n,e,t){let i=Ne(n);if(i===null)return n;try{return ce(gt("exact",e,t,i),e,t).format(i)}catch{return n}}function vt(n,e,t){let i=Ne(n);if(i===null)return n;try{return ce(gt("day",e,t,i),e,t).format(i)}catch{return n}}function St(n,e){let t=Ne(n);if(t===null)return n;try{let r=Le(t,e);if(r){let s=bt(e);if(r.era!==null&&s!==null&&r.era!==s){let o=ln(r.year);if(o!==null)return`${o}-${r.month}-${r.day}`}return`${r.year}-${r.month}-${r.day}`}}catch{}return/^(\d{4}-\d{2}-\d{2})/.exec(n)?.[1]??n}var Oe=`
.entry.navigation-target { outline: 2px solid var(--timeline-accent, var(--tk-accent)); outline-offset: -2px; }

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
  font-size: var(--timeline-meta-font-size, 0.8125rem);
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

.compact :is(.heading, .field-label, .field-hint, .composer-label, .composer-hint),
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
  min-height: var(--timeline-composer-min-height, 6.5rem);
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

.no-details .details { display: none; }
.content { font-size: var(--timeline-content-font-size, inherit); }
.compact {
  font-size: .875rem;
}
.compact .header { padding: 0; gap: 0; border: 0; }
.compact .list { padding-block: .4rem; }
.compact .entry { padding-block: .4rem; }
.compact .family-comment:not(.internal) { padding-inline: 0; border: 0; }
.compact .meta { gap: .4rem; font-size: var(--timeline-meta-font-size, .75rem); }
.compact .composer-form { padding: .5rem .7rem; gap: .25rem; }
.compact .composer-text {
  field-sizing: content;
  min-height: var(--timeline-composer-min-height, 2rem);
  max-height: min(8rem, 20dvh);
  padding: .2rem;
  font-size: inherit;
}
.compact :is(button, select) { min-height: 2rem; padding: .25rem .5rem; font-size: .82rem; }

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
`;var Tt=new WeakMap,ee=new WeakMap;function dn(n){let e=Tt.get(n);if(e)return e;let t=n.defaultView?.CSSStyleSheet;if(typeof t!="function"||typeof t.prototype.replaceSync!="function")return null;let i=new t;return i.replaceSync(Oe),Tt.set(n,i),i}function cn(n){if(!("adoptedStyleSheets"in n))return null;let e=dn(n.ownerDocument);if(!e)return null;n.adoptedStyleSheets.includes(e)||(n.adoptedStyleSheets=[e,...n.adoptedStyleSheets]),ee.set(n,(ee.get(n)??0)+1);let t=!1;return{release(){if(t)return;t=!0;let i=(ee.get(n)??1)-1;if(i>0){ee.set(n,i);return}ee.delete(n);try{n.adoptedStyleSheets=n.adoptedStyleSheets.filter(r=>r!==e)}catch{}}}}function Et(n){try{let t=cn(n);if(t)return t}catch{}let e=n.ownerDocument.createElement("style");return e.textContent=Oe,n.prepend(e),{release(){e.remove()}}}var te={now:()=>Date.now(),setTimeout:(n,e)=>globalThis.setTimeout(n,e),clearTimeout:n=>{globalThis.clearTimeout(n)}};function mn(n){return!Number.isFinite(n)||n<=0?0:Math.floor(n)}function he(n,e,t){let i=mn(e),r=n.now(),s=null,o=!1,a=()=>{let h=n.now()-r;return h>0?h:0},l=()=>{o||(o=!0,s=null,t())};function u(){if(o)return;let h=i-a(),y=h>0?Math.min(h,2147483647):0;d(y)}function d(h){let y=!1,v=null;try{v=n.setTimeout(()=>{if(y=!0,s=null,!o){if(a()>=i){l();return}u()}},h)}catch(b){throw o=!0,s=null,b}y||(s=v)}let c={cancel(){if(o)return;o=!0;let h=s;s=null,h!==null&&n.clearTimeout(h)}};return u(),c}function wt(n){n!==null&&typeof n=="object"&&typeof n.cancel=="function"&&n.cancel()}function Ve(n,e=S.previewCharsMax){if(!Number.isSafeInteger(e)||e<1||e>S.previewCharsMax)throw new TypeError("maxChars must be a positive integer within LIMITS");let t=0;for(let s=0;s<n.length;s+=1){let o=n.charCodeAt(s);o>=55296&&o<=56319&&(s+=1),t+=1}if(t<=e)return T({text:n,truncated:!1});let i="",r=0;for(let s=0;s<n.length&&r<e-1;s+=1){let o=n.charCodeAt(s);o>=55296&&o<=56319?(i+=n.slice(s,s+2),s+=1):i+=n[s],r+=1}return T({text:`${i}…`,truncated:!0})}var hn=Object.freeze({"timeline.label":"Activity","timeline.refresh":"Refresh","timeline.filterLabel":"Activity type","timeline.filterAll":"All types","timeline.filterHint":"Types found in the loaded activity.","timeline.loadOlder":"Load older activity","timeline.newer":"Show newer activity","timeline.newerEnd":"No newer activity.","timeline.newerFailed":"Unable to continue. Refresh the timeline.","timeline.latest":"Return to latest","timeline.endOfHistory":"No older activity in this view.","timeline.status.unconfigured":"Set a provider and context to load activity.","timeline.status.loading":"Loading activity.","timeline.status.loadingMore":"Loading older activity.","timeline.status.refreshing":"Refreshing activity.","timeline.status.count":"Showing {count} entries, newest first.","timeline.status.countOne":"Showing 1 entry, newest first.","timeline.status.filtered":"Filtered to {filter}.","timeline.status.olderRange":"Showing an older range.","timeline.status.retention":"This range reached the display limit; older activity continues.","timeline.status.stale":"Could not refresh. Showing previously loaded activity.","timeline.status.autoFollowStopped":"Older activity may continue.","timeline.status.empty":"No activity to show.","timeline.status.emptyFiltered":"No activity matches the selected type.","timeline.status.error":"Activity could not be loaded. {message}","timeline.status.contractViolation":"The activity response did not satisfy the contract ({code}).","timeline.status.cursorExpired":"The older-history link expired. Reload the latest activity.","timeline.entry.recorded":"Recorded","timeline.entry.occurredLabel":"Occurred","timeline.entry.details":"View details","timeline.entry.actions":"Entry actions","timeline.entry.copy":"Copy link","timeline.entry.copied":"Link copied","timeline.entry.copyFailed":"Copy failed. Retry","timeline.entry.actionLabel":"{action}: {actor}, {time}","timeline.body.showMore":"Show full text","timeline.body.showLess":"Show less","timeline.entry.initiatedBy":"via {name}","timeline.entry.audience.participants":"Participants","timeline.entry.audience.internal":"Internal note","timeline.entry.restricted.redacted":"Content hidden","timeline.entry.restricted.deleted":"Entry removed","timeline.change.before":"Before","timeline.change.after":"After","timeline.value.null":"null value","timeline.value.empty":"empty text","timeline.value.absent":"Not set","timeline.value.redacted":"Redacted","timeline.empty.title":"No activity yet","timeline.composer.audienceLabel":"Audience","timeline.composer.audience.participants":"Participants comment","timeline.composer.audience.internal":"Internal note","timeline.composer.audienceStatic":"Audience: {audience}","timeline.composer.audienceHint.participants":"Visible to people who can view this record.","timeline.composer.audienceHint.internal":"Visible to internal staff only. Not shared with participants.","timeline.composer.label":"Comment text","timeline.composer.hint":"Plain text. Enter adds a line; use the button to post.","timeline.composer.placeholder":"Write a comment","timeline.composer.byteCount":"{used} / {max} bytes","timeline.composer.tooLong":"This text is longer than the comment limit.","timeline.composer.invalid":"The comment could not be sent from this form.","timeline.composer.check":"Check status","timeline.composer.retry":"Retry same comment","timeline.composer.posting":"Posting...","timeline.composer.submit.participants":"Post to participants","timeline.composer.submit.internal":"Add internal note","timeline.submission.checking":"Checking the submission status...","timeline.submission.sending":"Posting the comment...","timeline.submission.pending":"The host is still processing this comment.","timeline.submission.retryAfter":"Check again in about {seconds} seconds.","timeline.submission.pendingManual":"Automatic checks stopped; check the status manually.","timeline.submission.unknown":"The comment may or may not be saved. Check the status before trying again.","timeline.submission.unknownManual":"Automatic checks stopped. Check the status or retry the same comment.","timeline.submission.reconciliation":"Automatic retry stopped. Confirm this comment in the host record.","timeline.submission.conflict":"Conflicting results were reported for this comment. Confirm it in the host record.","timeline.submission.committed":"Comment saved.","timeline.submission.committedProjectionPending":"Comment saved. The activity list will show it after processing finishes.","timeline.submission.committedFiltered":"Comment saved. The current activity filter does not show it.","timeline.submission.committedRefreshing":"Comment saved. Refreshing the activity list...","timeline.submission.committedRefreshFailed":"Comment saved. The activity list could not be refreshed.","timeline.submission.rejected":"The comment was rejected: {message} ({code})","timeline.submission.rejectedUnknown":"The comment was rejected.","timeline.submission.rejectedEdit":"Edit the text and post it again as a new comment.","timeline.submission.expired":"The result can no longer be retried automatically. Confirm it in the host record.","timeline.submission.requestFailed":"The result is not confirmed: {message}"}),fn=hn;function Ct(n,e){if(!n||typeof n!="object")return null;let t=Object.getOwnPropertyDescriptor(n,e);return!t||!("value"in t)?null:typeof t.value=="string"?t.value:null}function pn(n,e){let t=Ct(n,e);return t!==null?t:Ct(fn,e)??e}function fe(n){return(e,t)=>{let i=pn(n,e);return t?i.replace(/\{([a-z][a-z0-9]*)\}/gi,(r,s)=>{let o=t[s];return o===void 0?r:String(o)}):i}}var je=0;function yn(n){return Object.freeze({tenantId:n.tenantId,subject:Object.freeze({type:n.subject.type,id:n.subject.id})})}function De(n){return n.replace(/\r\n?/g,`
`)}function _e(n){return new TextEncoder().encode(n).length}function bn(n){return n==="sending"||n==="pending"||n==="unknown"}function ne(n){return bn(n)||n==="expired"}function gn(n){return typeof n=="string"&&U.includes(n)}var pe=class{#U;#W;#t;#i;#l;#b;#P;#o;#O;#g;#I;#r;#e;#d;#E;#C;#v;#h;#n;#x;#N=null;#u=null;#c=new Map;#p="internal";#m="";#S=Number.NaN;#X=!1;#z="";#y=!1;#L=null;#$="";#V=null;#j=!1;#w=!1;#f=!1;#A;getDraftState(){let e=this.#u?.submission;return{hasDraft:this.#c.size>0||this.#w&&!!this.#r.value,frozen:!this.#f&&!!e&&(ne(e.phase)||e.checking||e.reconciliationRequired)}}#s(){let e=this.#A;this.#A=void 0,e?.abort.abort()}syncMount(e,t){if((this.#l.hidden||!this.#t.canComment||this.#f||this.#j)&&(e=void 0),this.#A?.hook===e||(this.#s(),!e||this.#f||this.#A))return;let i=new AbortController;this.#A={hook:e,abort:i};try{e({textarea:this.#r,container:t,signal:i.signal})}catch{i.abort()}}#T=!0;#K="";#M=new Map;#_=new Map;#R;#G;#B=0;#a=0;#Q=null;#J=0;#Z=null;#ce=!1;#ae=null;constructor(e,t,i,r){this.#U=e,this.#t=t,this.#i=i,this.#W=r,je+=1,this.#R=`timeline-composer-${je}`,this.#G=`timeline-audience-${je}`,this.#l=document.createElement("form"),this.#l.className="composer-form",this.#l.noValidate=!0,this.#l.hidden=!0,this.#b=document.createElement("fieldset"),this.#b.className="audience-field",this.#P=document.createElement("legend"),this.#P.className="audience-legend",this.#o=document.createElement("div"),this.#o.className="audience-options",this.#O=document.createElement("p"),this.#O.className="audience-static",this.#g=document.createElement("p"),this.#g.className="audience-hint",this.#g.id=`${this.#R}-audience-hint`,this.#b.append(this.#P,this.#o),this.#I=document.createElement("label"),this.#I.className="composer-label",this.#I.id=`${this.#R}-label`,this.#I.htmlFor=`${this.#R}-text`,this.#l.setAttribute("aria-labelledby",this.#I.id),this.#r=document.createElement("textarea"),this.#r.id=`${this.#R}-text`,this.#r.className="composer-text",this.#r.setAttribute("part","composer-text"),this.#r.rows=4,this.#r.name="comment-text",this.#r.spellcheck=!0,this.#r.setAttribute("aria-describedby",[`${this.#R}-hint`,`${this.#R}-count`,`${this.#R}-limit`,`${this.#R}-audience-hint`].join(" ")),this.#e=document.createElement("p"),this.#e.className="composer-hint",this.#e.id=`${this.#R}-hint`,this.#d=document.createElement("p"),this.#d.className="composer-count",this.#d.id=`${this.#R}-count`,this.#E=document.createElement("p"),this.#E.className="composer-limit-error",this.#E.id=`${this.#R}-limit`,this.#E.hidden=!0,this.#v=document.createElement("button"),this.#v.type="button",this.#v.className="composer-resolve",this.#v.hidden=!0,this.#h=document.createElement("button"),this.#h.type="button",this.#h.className="composer-retry",this.#h.hidden=!0,this.#C=document.createElement("button"),this.#C.type="submit",this.#C.className="composer-submit",this.#C.setAttribute("part","submit-button");let s=document.createElement("div");s.className="composer-actions";let o=document.createElement("div");o.className="composer-buttons",o.append(this.#C),s.append(this.#d,o),this.#n=document.createElement("p"),this.#n.className="submission-notice",this.#n.hidden=!0,this.#x=document.createElement("div"),this.#x.className="composer-result-actions",this.#x.hidden=!0,this.#x.append(this.#v,this.#h),this.#l.append(this.#b,this.#O,this.#g,this.#I,this.#r,this.#e,this.#E,s),this.#U.append(this.#l,this.#n,this.#x),this.#r.addEventListener("input",()=>{this.#F()}),this.#r.addEventListener("compositionstart",()=>{this.#w=!0}),this.#r.addEventListener("compositionend",()=>{this.#w=!1,this.#F()}),this.#l.addEventListener("submit",a=>{a.preventDefault(),this.#ve()}),this.#v.addEventListener("click",()=>{this.#te(()=>this.#N?.resolveSubmission())}),this.#h.addEventListener("click",()=>{this.#te(()=>this.#N?.retrySubmission())}),this.#me(),this.#q()}attach(e){this.#N=e}setSettings(e,t){if(this.#f)return;let i=this.#t.canComment;this.#t=e,this.#i=t,i&&!e.canComment&&this.#oe(),this.#me(),this.#q();let r=this.#N?.getState();r&&this.render(r)}setHostReplaced(e){this.#f||this.#j===e||(this.#j=e,e&&this.#oe(),this.#q(),this.#u&&this.#re(this.#u))}isVisible(){return!this.#f&&(!this.#l.hidden||!this.#n.hidden||!this.#x.hidden)}takeAnnouncement(){let e=this.#V;return this.#V=null,e}clear(){this.#f||(this.#N=null,this.#u=null,this.#oe(),this.#z="",this.#$="",this.#n.hidden=!0,this.#n.textContent="",this.#V=null,this.#l.hidden=!0,this.#x.hidden=!0,this.#pe(),this.#q())}destroy(){this.#f||(this.#f=!0,this.#oe(),this.#pe(),this.#l.remove(),this.#n.remove(),this.#x.remove())}render(e){if(this.#f)return;this.#u=e;let t=[e.context.viewerKey,e.context.scope.tenantId,e.context.scope.subject.type,e.context.scope.subject.id].join("\0");(t!==this.#m||e.generations.access!==this.#S)&&(this.#m=t,this.#S=e.generations.access,this.#T=!0,this.#oe()),this.#t.canComment!==this.#X&&(this.#t.canComment||this.#oe(),this.#X=this.#t.canComment);let i=e.capabilities,r=i===null?[]:i.commentAudiences.filter(gn),s=i===null?S.plainTextBytesMax:Math.min(S.plainTextBytesMax,i.maxCommentBytes);i!==null&&(this.#T=!1);let o=this.#t.canComment&&(i===null?!this.#T:r.length>0&&s>0);i!==null&&(r.length===0||s<=0)&&this.#oe(),r.length>0&&!r.includes(this.#p)&&(this.#p=r.includes("internal")?"internal":r[0],this.#r.value=this.#c.get(this.#p)??"",this.#le()),this.#b.hidden=!o||r.length<=1,this.#O.hidden=!o||r.length!==1,this.#g.hidden=!o||r.length===0,this.#ge(r),this.#fe(e,o),this.#q(),this.#re(e)}#me(){let e=this.#i;this.#P.textContent=e("timeline.composer.audienceLabel"),this.#I.textContent=e("timeline.composer.label"),this.#r.placeholder=e("timeline.composer.placeholder"),this.#e.textContent=e("timeline.composer.hint"),this.#v.textContent=e("timeline.composer.check"),this.#h.textContent=e("timeline.composer.retry"),this.#ne(),this.#le(),this.#k(this.#ee())}#ie(e){return this.#i(e==="internal"?"timeline.composer.audience.internal":"timeline.composer.audience.participants")}#ne(){let e=this.#i,t=this.#p==="internal";this.#g.textContent=e(t?"timeline.composer.audienceHint.internal":"timeline.composer.audienceHint.participants"),this.#O.textContent=e("timeline.composer.audienceStatic",{audience:this.#ie(this.#p)})}#le(){this.#C.textContent=this.#i(this.#p==="internal"?"timeline.composer.submit.internal":"timeline.composer.submit.participants")}#ee(){let e=this.#u?.capabilities??null;return e===null?S.plainTextBytesMax:Math.min(S.plainTextBytesMax,e.maxCommentBytes)}#ge(e){let t=e.join("|");if(t!==this.#K){this.#K=t,this.#M.clear(),this.#_.clear();let r=[],s=e.length>1;for(let o of s?e:[]){let a=document.createElement("label");a.className="audience-option";let l=document.createElement("input");l.type="radio",l.name=this.#G,l.value=o,l.addEventListener("change",()=>{l.checked&&this.#ue(o)});let u=document.createElement("span");u.textContent=this.#ie(o),a.append(l,u),this.#M.set(o,l),this.#_.set(o,u),r.push(a)}this.#o.replaceChildren(...r)}let i=this.#he();for(let[r,s]of this.#M){s.checked=r===this.#p,s.disabled=i;let o=this.#_.get(r);if(o){let a=this.#ie(r);o.textContent!==a&&(o.textContent=a)}}this.#l.classList.toggle("is-internal",this.#p==="internal"),this.#ne()}#ue(e){if(this.#f||e===this.#p)return;this.#p=e,this.#ne(),this.#le(),this.#l.classList.toggle("is-internal",e==="internal"),this.#r.value=this.#c.get(e)??"",this.#D();let t=this.#u;t&&this.#re(t)}#he(){let e=this.#u?.submission;return e?ne(e.phase)||e.checking||e.reconciliationRequired||!this.#t.canComment:!1}#F(){if(this.#f||this.#w)return;let e=this.#r.value;e.length===0?this.#c.delete(this.#p):this.#c.set(this.#p,e),this.#E.hidden=!0,this.#D(),this.#u&&this.#re(this.#u)}#D(){if(this.#f)return;let e=this.#u?.submission,t=(this.#u?.capabilities??null)!==null,i=this.#ee(),r=De(this.#r.value),s=_e(r),o=s>i,a=r.trim().length===0;this.#k(i,s),this.#E.textContent=o?this.#i("timeline.composer.tooLong"):"",this.#E.hidden=!o,this.#r.setAttribute("aria-invalid",o?"true":"false");let l=e!==void 0&&(ne(e.phase)||e.checking||e.reconciliationRequired);this.#r.readOnly=l||!this.#t.canComment,this.#C.disabled=l||!this.#t.canComment||!t||a||o||this.#j;let u=this.#a>0&&Date.now()-this.#B<this.#a;this.#v.disabled=e?.checking===!0||!this.#t.canResolve||u,this.#h.disabled=e?.checking===!0||!this.#t.canComment||u;for(let d of this.#o.querySelectorAll("input"))d.disabled=l;this.#de()}#k(e,t=_e(De(this.#r.value))){this.#d.textContent=this.#i("timeline.composer.byteCount",{used:t,max:e})}#fe(e,t){let i=e.submission,r=i.phase;if(r==="committed"&&i.submissionId!==null&&i.submissionId!==this.#L&&(this.#L=i.submissionId,this.#c.delete(i.audience),this.#p===i.audience&&(this.#r.value="")),r==="rejected"){let l=this.#c.get(i.audience);l!==void 0&&this.#p===i.audience&&this.#r.value!==l&&(this.#r.value=l)}let s=ne(r)||i.checking||i.reconciliationRequired;this.#r.readOnly=s||!this.#t.canComment;for(let l of this.#o.querySelectorAll("input"))l.disabled=s;this.#v.hidden=!(this.#t.canResolve&&(r==="pending"||r==="unknown"||i.checking)),this.#h.hidden=!(this.#t.canComment&&r==="unknown"&&!i.reconciliationRequired&&!i.checking),this.#l.hidden=!t||this.#j,this.#l.classList.toggle("is-internal",this.#p==="internal"),this.#H(r),this.#se(i),this.#D(),this.#Y(e);let o=this.#n.hidden?"":this.#n.textContent??"",a=o===""?"":[r,i.submissionId??"",i.checking?"1":"0",i.autoFollowStopped?"1":"0",i.retryAfterMs??"",i.rejection?.code??"",o].join("|");a!==this.#$&&(this.#$=a,o!==""&&(this.#V=o))}#H(e){e==="sending"?this.#C.textContent=this.#i("timeline.composer.posting"):this.#le()}#Y(e){let t=this.#i,i=e.submission,r=[];switch(i.checking&&r.push(t("timeline.submission.checking")),i.phase){case"sending":r.push(t("timeline.submission.sending"));break;case"pending":{r.push(t("timeline.submission.pending")),i.retryAfterMs!==null&&i.retryAfterMs>0&&r.push(t("timeline.submission.retryAfter",{seconds:Math.ceil(i.retryAfterMs/1e3)})),i.autoFollowStopped&&r.push(t("timeline.submission.pendingManual"));break}case"unknown":{r.push(t("timeline.submission.unknown")),i.retryAfterMs!==null&&i.retryAfterMs>0&&r.push(t("timeline.submission.retryAfter",{seconds:Math.ceil(i.retryAfterMs/1e3)})),i.reconciliationRequired?r.push(t("timeline.submission.reconciliation")):i.autoFollowStopped&&r.push(t("timeline.submission.unknownManual"));break}case"committed":{i.receipt?.projection==="pending"?r.push(t("timeline.submission.committedProjectionPending")):(e.filter.eventTypes?.length??0)>0&&!(e.filter.eventTypes??[]).includes("comment.created")?r.push(t("timeline.submission.committedFiltered")):e.phase==="loading"?r.push(t("timeline.submission.committedRefreshing")):e.error!==null?r.push(t("timeline.submission.committedRefreshFailed")):r.push(t("timeline.submission.committed"));break}case"rejected":{let o=i.rejection;r.push(o?t("timeline.submission.rejected",{code:o.code,message:o.message}):t("timeline.submission.rejectedUnknown")),r.push(t("timeline.submission.rejectedEdit"));break}case"expired":r.push(t("timeline.submission.expired"));break;default:break}i.error!==null&&(i.phase==="unknown"||i.phase==="pending")&&r.push(t("timeline.submission.requestFailed",{message:i.error.message})),e.contractViolation==="SUBMISSION_TERMINAL_CONFLICT"&&r.push(t("timeline.submission.conflict"));let s=r.join(" ").trim();this.#n.textContent=s,this.#n.hidden=s.length===0,this.#n.classList.toggle("is-error",i.phase==="rejected")}#re(e){if(this.#f||!this.#t.canComment&&e.submission.phase==="editing"&&!this.#y)return;let t=e.submission,i=(this.#c.get(this.#p)??"").length>0,r=ne(t.phase)||t.reconciliationRequired,s=Object.freeze({scope:yn(e.context.scope),audience:this.#p,hasDraft:i,frozen:r,phase:t.phase}),o=JSON.stringify(s);o!==this.#z&&(this.#z=o,this.#y=i||r,this.#W("timeline-draft-state",s))}#q(){if(this.#f)return;let e=this.#u?.capabilities??null,i=this.#t.canComment&&this.#u!==null&&(e===null?!this.#T:e.commentAudiences.length>0&&e.maxCommentBytes>0)&&!this.#j;this.#l.hidden=!i,i?this.#l.isConnected||this.#U.insertBefore(this.#l,this.#n):this.#l.remove(),this.#de()}#de(){this.#x.hidden=this.#v.hidden&&this.#h.hidden}#se(e){if(this.#f)return;let t=e.retryAfterMs??0,i=(e.phase==="pending"||e.phase==="unknown")&&t>0,r=this.#ce&&!e.checking,s=this.#Z!==e.phase||this.#ae!==(e.retryAfterMs??null)||r;if(this.#Z=e.phase,this.#ce=e.checking,this.#ae=e.retryAfterMs??null,!i){this.#pe();return}if(!s)return;let o=this.#pe();if(this.#f||o!==this.#J)return;let a=Date.now(),l=this.#J+1;this.#J=l,this.#B=a,this.#a=t;let u;try{u=he(te,t,()=>{this.#f||l!==this.#J||this.#B!==a||this.#a!==t||(this.#Q=null,this.#B=0,this.#a=0,this.#D())})}catch(d){throw l===this.#J&&(this.#B=0,this.#a=0),d}if(this.#f||l!==this.#J||this.#B!==a||this.#a!==t){u.cancel();return}this.#Q=u}#pe(){this.#J+=1;let e=this.#J,t=this.#Q;return this.#Q=null,this.#B=0,this.#a=0,t!==null&&t.cancel(),e}#oe(){this.#w=!1,this.#c.clear(),this.#r.value="",this.#s(),this.#z="",this.#L=null,this.#$="",this.#V=null}#ve(){if(this.#f||this.#N===null||this.#w||!this.#t.canComment||this.#C.disabled)return;let e=De(this.#r.value);if(e.trim().length===0)return;let t=this.#ee();if(_e(e)>t){this.#D();return}this.#r.value!==e&&(this.#r.value=e),this.#c.set(this.#p,e);try{this.#N.submit({audience:this.#p,body:{format:"plain",text:e}}).catch(()=>{this.#f||(this.#E.textContent=this.#i("timeline.composer.invalid"),this.#E.hidden=!1)})}catch{this.#E.textContent=this.#i("timeline.composer.invalid"),this.#E.hidden=!1}}#te(e){if(!this.#f)try{let t=e();t&&typeof t.catch=="function"&&t.catch(()=>{})}catch{}}};function Be(n){return n.filter.eventTypes??[]}function vn(n){return Be(n).length>0}function Sn(n,e){return n.code==="CURSOR_EXPIRED"?e("timeline.status.cursorExpired"):`${e("timeline.status.error",{message:n.message})} (${n.code})`}function xt(n,e,t){if(n===null)return{visible:e("timeline.status.unconfigured"),announce:null,announceKey:null};if(n.phase==="destroyed")return{visible:"",announce:null,announceKey:null};if(n.phase==="idle")return{visible:"",announce:null,announceKey:null};let i=[];if(n.phase==="loading")return i.push(n.entries.length>0?e("timeline.status.refreshing"):e("timeline.status.loading")),n.pagination.loadingMore&&i.push(e("timeline.status.loadingMore")),{visible:i.join(" "),announce:null,announceKey:null};if(n.phase==="error"){n.stale&&i.push(e("timeline.status.stale")),n.error?i.push(Sn(n.error,e)):n.contractViolation?i.push(e("timeline.status.contractViolation",{code:n.contractViolation})):i.push(e("timeline.status.error",{message:""})),n.entries.length>0&&i.push(n.entries.length===1?e("timeline.status.countOne"):e("timeline.status.count",{count:n.entries.length})),n.pagination.loadingMore&&i.push(e("timeline.status.loadingMore"));let l=i.join(" ").trim(),u=`error|${n.phase}|${n.error?.code??""}|${n.error?.message??""}|${n.contractViolation??""}|${n.entries.length}|${n.stale}`;return{visible:l,announce:l||null,announceKey:l?u:null}}let r=vn(n);if(n.entries.length===0)i.push(e(r?"timeline.status.emptyFiltered":"timeline.status.empty"));else{if(i.push(n.entries.length===1?e("timeline.status.countOne"):e("timeline.status.count",{count:n.entries.length})),r){let l=Be(n).map(t).join(", ");i.push(e("timeline.status.filtered",{filter:l}))}n.stale&&i.push(e("timeline.status.stale")),n.pagination.displayWindow==="older"&&i.push(e("timeline.status.olderRange")),n.pagination.retentionReached&&i.push(e("timeline.status.retention")),n.pagination.autoFollowStopped&&i.push(e("timeline.status.autoFollowStopped")),n.nextCursor===null&&i.push(e("timeline.endOfHistory"))}n.pagination.loadingMore&&i.push(e("timeline.status.loadingMore"));let s=i.join(" ").trim(),o=s,a=["ready",n.entries.length,r?Be(n).join(","):"",n.pagination.displayWindow,n.pagination.retentionReached?"1":"0",n.pagination.autoFollowStopped?"1":"0",n.stale?"1":"0",n.nextCursor===null?"1":"0"].join("|");return{visible:s,announce:n.pagination.loadingMore?null:o||null,announceKey:n.pagination.loadingMore?null:a}}var ye=n=>`${n.id}\0${n.projectionVersion}`,Tn=new Set(["comment.created","record.fieldsChanged","record.created","approval.decided","operation.committed","fulfillment.completed","automation.failed"]),Fe="\0timeline-multiple-filters\0",be=0,Rt=0;function En(n){if(n===null||typeof n!="object")return null;try{let{id:e,label:t,accessibleLabel:i,disabled:r,onSelect:s}=n;return typeof e!="string"||e===""||typeof t!="string"||t.trim()===""||typeof s!="function"?null:{id:e,label:t,accessibleLabel:typeof i=="string"&&i.trim()!==""?i:null,disabled:r===!0,onSelect:s,receiver:n}}catch{return null}}function p(n,e,t){let i=document.createElement(n);return e&&(i.className=e),t!==void 0&&(i.textContent=t),i}function wn(n,e){if(!n||typeof n!="object")return null;let t=Object.getOwnPropertyDescriptor(n,e);return!t||!("value"in t)?null:typeof t.value=="string"?t.value:null}function kt(n){return Object.freeze({tenantId:n.tenantId,subject:Object.freeze({type:n.subject.type,id:n.subject.id})})}function Cn(n){if(n===null||typeof n!="object")return null;let e=n.destroy;if(typeof e!="function")return null;let t=!1;return{destroy(){t||(t=!0,e.call(n))}}}var ge=class{#U;#W;#t;#i;#l;#b;#P;#o;#O;#g;#I;#r;#e;#d;#E;#C;#v;#h;#n;#x;#N;#u;#c;#p;#m=null;#S=new Map;#X=new WeakMap;#z=p("button","load-newer");#y;navigation=Me(()=>this.#J(),(e,t,i)=>this.#ce(e,t,i),async e=>{this.#y=void 0;let t=this.#m;if(!t)return{status:"cancelled"};let i=this.#Z(),r=t.getState().entries[0]?.id,s=await t.showNewer(e);if(this.#s||e.signal.aborted||this.#m!==t)return{status:"cancelled"};if((s.status==="shown"||s.status==="end")&&r){let o=this.findVisibleEntry(r);o&&i()&&(o.tabIndex=-1,o.scrollIntoView({block:"nearest"}),this.#N.contains(this.#Y())||o.focus({preventScroll:!0}))}return s.status==="end"||s.status==="shown"&&!t.canShowNewer()?(this.#z.hidden=!0,this.#r.textContent=this.#I.textContent=this.#T=this.#i("timeline.newerEnd")):(s.status==="unavailable"||s.status==="failed")&&(this.#r.textContent=this.#I.textContent=this.#T=this.#i("timeline.newerFailed")),s});#L=[];#$="";#V=new Set;#j="";#w=0;#f=!1;#A=!1;#s=!1;#T=null;#K=null;constructor(e,t,i){this.#U=e,this.#t=t,this.#i=fe(t.dictionary),this.#W=i,be+=1;let r=`timeline-filter-${be}`,s=`timeline-filter-hint-${be}`;this.#l=p("div","root"),this.#l.setAttribute("part","root");let o=p("div","header");o.setAttribute("part","header");let a=p("div","header-top");this.#b=p("h2","heading"),this.#b.id=`timeline-heading-${be}`;let l=p("div","controls");this.#c=p("div","field"),this.#P=p("label","field-label"),this.#P.htmlFor=r,this.#o=p("select","filter-select"),this.#o.id=r,this.#o.setAttribute("aria-describedby",s),this.#O=p("p","field-hint"),this.#O.id=s,this.#g=p("button","refresh"),this.#g.type="button",this.#c.append(this.#P,this.#o),l.append(this.#c,this.#g),a.append(this.#b,l);let u=p("div","header-extra");this.#p=p("slot"),this.#p.name="header-extra",u.append(this.#p),o.append(a,u,this.#O),this.#I=p("p","status"),this.#I.setAttribute("part","status"),this.#r=p("p","visually-hidden"),this.#r.setAttribute("role","status"),this.#r.setAttribute("aria-live","polite"),this.#r.setAttribute("aria-atomic","true"),this.#e=p("div","list"),this.#e.setAttribute("part","list"),this.#e.onkeydown=h=>{if(h.isComposing||h.altKey||h.ctrlKey||h.metaKey||h.shiftKey)return;let y=h.key==="ArrowUp"?-1:h.key==="ArrowDown"?1:0;if(!y)return;let v=[...this.#e.querySelectorAll("li.entry")],b=v.indexOf(h.target),g=v[b+y];b<0||!g||(h.preventDefault(),g.tabIndex=-1,g.focus())},this.#d=p("div","empty"),this.#d.hidden=!0;let d=p("slot");d.name="empty-state",this.#E=p("p","empty-title"),d.append(this.#E),this.#d.append(d),this.#C=p("div","pagination"),this.#C.setAttribute("part","pagination"),this.#v=p("button","load-older"),this.#v.type="button",this.#h=p("button","latest"),this.#h.type="button",this.#z.type="button",this.#z.hidden=!0,this.#z.onclick=()=>this.#M(()=>this.navigation.showNewer()),this.#C.append(this.#v,this.#z,this.#h),this.#n=p("div","composer"),this.#n.setAttribute("part","composer"),this.#n.hidden=!0,this.#x=p("slot"),this.#x.name="composer",this.#N=p("div","composer-standard"),this.#n.append(this.#x,this.#N),this.#u=new pe(this.#N,{canComment:t.canComment,canResolve:t.canResolve},this.#i,i),this.#x.addEventListener("slotchange",()=>{this.#ee()}),this.#l.append(o,this.#I,this.#r,this.#e,this.#d,this.#C,this.#n),this.#U.append(this.#l),this.#g.addEventListener("click",()=>{this.#M(()=>this.#m?.refresh())}),this.#v.addEventListener("click",()=>{this.#M(()=>this.#m?.loadMore())});let c=this.navigation.reset;this.navigation.reset=()=>{this.#y=void 0,c()},this.#h.onclick=()=>this.#M(()=>this.#a()),this.#o.addEventListener("change",()=>{let h=this.#o.value;if(h===Fe)return;let y=this.#m?.getState().filter.eventTypes??[],v=h?[h]:[];y.length===v.length&&y.every((b,g)=>b===v[g])||this.#M(()=>this.#m?.setFilter(h?{eventTypes:[h]}:{}))}),this.#R(),this.#B(),this.#ee()}#M(e){if(!this.#s)try{let t=e();t&&typeof t.catch=="function"&&t.catch(()=>{})}catch{}}attach(e){this.#s||(this.#m=e,this.#u.attach(e))}replaceSettings(e){if(this.#s)return;let t=this.#t;this.#t=e,this.#i=fe(e.dictionary),this.#R(),this.#ee();let i=t.readonly!==e.readonly;(i||t.entryActions!==e.entryActions||t.createEntryUrl!==e.createEntryUrl)&&this.#_(i)}#_(e){let t=[];if(e)for(let[s,o]of[...this.#S.entries()])o.handle!==null&&(this.#S.delete(s),t.push(o));let i=[...this.#S.entries()];this.#w+=1;for(let s of t){if(this.#s)return;s.destroy()}for(let[s,o]of i){if(this.#s)return;this.#S.get(s)===o&&o.syncActions()}if(this.#s||t.length===0)return;let r=this.#m?.getState();r&&this.render(r)}showUnconfigured(){this.#s||(this.#m=null,this.#u.clear(),this.#ue(),this.#T=null,this.#K=null,this.#r.textContent="",this.#B(),this.#ee())}showConfigurationProblem(){this.showUnconfigured()}setDisplay(e){if(this.#s)return;let t=this.#y,i=t?.restore?.align;i&&this.#l.offsetHeight;let r=i&&t.scroller.scrollTop===t.top;this.#t=e,this.#i=fe(e.dictionary),this.#f=!0,this.#w+=1;try{this.#ue()}finally{this.#f=!1}this.#R(),this.#j="";let s=this.#m?.getState();if(s?this.render(s):this.#B(),this.#A){this.#A=!1;let o=this.#m?.getState();o&&this.render(o)}i&&(this.#l.offsetHeight,r&&(t.top=t.scroller.scrollTop))}destroy(){this.#s||(this.#s=!0,this.#w+=1,this.#m=null,this.navigation.reset(),this.#u.destroy(),this.#ue(),this.#l.remove())}#R(){let{density:e,controls:t}=this.#t;this.#l.classList.toggle("compact",e==="compact"),this.#l.classList.toggle("no-details",t?.details===!1),this.#c.hidden=this.#O.hidden=t?.filter===!1,this.#g.hidden=t?.refresh===!1;let i=this.#i;this.#b.textContent=i("timeline.label"),this.#P.textContent=i("timeline.filterLabel"),this.#O.textContent=i("timeline.filterHint"),this.#g.textContent=i("timeline.refresh"),this.#v.textContent=i("timeline.loadOlder"),this.#z.textContent=i("timeline.newer"),this.#h.textContent=i("timeline.latest"),this.#E.textContent=i("timeline.empty.title");let r=this.#o.querySelector("option[data-all]");r&&(r.textContent=i("timeline.filterAll")),this.#u.setSettings({canComment:this.#t.canComment,canResolve:this.#t.canResolve},this.#i)}#G(e){return wn(this.#t.dictionary,`eventType.${e}`)??e}#B(){this.#b.textContent=this.#i("timeline.label"),this.#T===null&&(this.#I.textContent=this.#i("timeline.status.unconfigured"),this.#T=this.#I.textContent),this.#g.disabled=!0,this.#o.disabled=!0,this.#C.hidden=!0,this.#d.hidden=!0,this.#e.setAttribute("aria-busy","false")}render(e){if(this.#s)return;if(this.#f){this.#A=!0;return}let t=this.#y;t&&!t.restore&&t.scroller.scrollTop!==t.top&&(this.#y=void 0);let i=this.#w+=1,r=this.#Y(),s=r!==null&&this.#l.contains(r),o=[e.generations.access,e.context.viewerKey,e.context.scope.tenantId,e.context.scope.subject.type,e.context.scope.subject.id].join("\0");if(o!==this.#$&&(this.#$=o,this.navigation.reset(),i!==this.#w||(this.#K=null,this.#r.textContent="",this.#ue(),i!==this.#w)))return;let a=new Set;for(let c of e.entries)a.add(c.eventType);for(let c of e.filter.eventTypes??[])a.add(c);this.#V=a;let l=[],u=new Set;for(let c of e.entries){let h=ye(c);if(u.has(h))continue;u.add(h);let y=this.#S.get(h);if(!y){if(y=this.#he(c),this.#s||i!==this.#w){y.destroy();return}this.#S.set(h,y)}l.push(y)}for(let[c,h]of[...this.#S.entries()])if(!u.has(c)&&(this.#S.delete(c),h.destroy(),this.#s||i!==this.#w))return;if(this.#ge(l),this.#s||i!==this.#w||(this.#re(r,s),this.#s||i!==this.#w)||(this.#ae(e),this.#me(e),this.#ie(e),this.#ne(e),this.#le(e),this.#s||i!==this.#w)||(this.#u.render(e),this.#s||this.#m?.getState()!==e))return;let d=this.#u.takeAnnouncement();d!==null&&(this.#r.textContent=d),this.#ee()}findVisibleEntry(e){let t=this.#m?.getState().entries.find(r=>r.id===e);if(t?.contentState!=="visible")return null;let i=this.#S.get(ye(t))?.li;return i&&this.#e.contains(i)?i:null}async#a(){let e=this.#m;if(!e)return;let{list:t}=e.getState().generations,i=this.#Q(),r=this.#Y()===this.#h,s={scroller:i,top:i.scrollTop};this.#y=s;let o=e.refresh();if(s.top=i.scrollTop,await o,this.#y!==s)return;this.#y=void 0;let a=e.getState();if(this.#m!==e||a.generations.list!==t+1||a.phase!=="ready"||a.stale||a.error)return;let l=a.entries.find(y=>y.contentState==="visible"),u=l&&this.#S.get(ye(l))?.li,d=this.#Y();if(!u?.isConnected||d&&d!==document.body&&d!==this.#h)return;let c=getComputedStyle(i),h=Math.min(i.clientHeight,innerHeight)-(parseFloat(c.scrollPaddingTop)||0)-(parseFloat(c.scrollPaddingBottom)||0);u.scrollIntoView({block:u.offsetHeight>h?"start":"nearest",behavior:"instant"}),r&&(u.tabIndex=-1,u.focus({preventScroll:!0}))}#Q(){let e=this.#l;for(;e;){if(/(auto|scroll)/.test(getComputedStyle(e).overflowY)&&e.scrollHeight>e.clientHeight)return e;e=e.parentElement??e.getRootNode().host}return document.documentElement}#J(){let e=this.#m?.getState();if(!e)return;let t=this.#Q(),i=t===document.documentElement?0:t.getBoundingClientRect().top,r=this.#Y(),s;for(let o of e.entries){let a=this.#S.get(ye(o));if(!a||o.contentState!=="visible")continue;let{top:l,bottom:u}=a.li.getBoundingClientRect(),d={entryId:o.id,top:l-i,filter:e.filter,...r instanceof HTMLElement&&r!==document.body?{focus:new WeakRef(r)}:{}};if(s??=d,u>i)return d}return s??(e.phase==="ready"?{filter:e.filter,top:0}:void 0)}#Z(){let e=this.#Y();return()=>{let t=this.#Y();return!t||t===document.body||t===e}}async#ce(e,t,i){let r=this.#m;this.#y=void 0;let{entryId:s,projectionVersion:o}=e;if(!r||this.#s||t.signal.aborted)return{status:"cancelled"};let a=this.#Z(),l=async b=>{let g=await r.loadAround(null,b.filter,t.signal);if(t.signal.aborted||this.#s)return{status:"cancelled"};if(g!=="ready")return{status:g};let w=b.focus?.deref();return a()&&(w?.isConnected?w:this.#o).focus({preventScroll:!0}),s===void 0?{status:"shown",changed:!1}:{status:"unavailable"}};if(s===void 0)return i?l(i):{status:"unavailable"};if(e.parentEntryId!==void 0)return{status:"unsupported"};let u=r.getState(),d=()=>r.getState().entries.find(b=>b.id===s),c=d();if(c&&c.contentState!=="visible")return i?l(i):{status:"unavailable"};if(t.revalidate||!c||u.stale||o&&c.projectionVersion<o||i||t.clearFilter&&u.filter.eventTypes?.length){let b=i?.filter??(t.clearFilter?{}:u.filter),g=await r.loadAround({...e,entryId:s},b,t.signal);if(t.signal.aborted||this.#s)return{status:"cancelled"};if(g!=="ready"&&!(g==="unsupported"&&i&&c))return i&&g==="unavailable"?l(i):{status:g};c=d()}let h=this.findVisibleEntry(s);if(!h||!c||!h.isConnected)return{status:"unavailable"};if(!i)for(let b of h.querySelectorAll(".body-toggle"))this.#X.get(b)?.();this.#l.querySelector(".navigation-target")?.classList.remove("navigation-target"),t.highlight!==!1&&!i&&h.classList.add("navigation-target");let y={status:"shown",changed:!!o&&c.projectionVersion>o};if(!a())return y;if(h.tabIndex=-1,h.scrollIntoView({block:"nearest",behavior:"instant"}),i){let b=this.#Q(),g=R=>{let C=b===document.documentElement?0:b.getBoundingClientRect().top,I=R.getBoundingClientRect().top-C-i.top;Math.abs(I)>=1&&b.scrollBy({top:I,behavior:"instant"})};g(h);let w=t.restoreLayout;if(w){let R=this.#y={scroller:b,top:b.scrollTop,restore:w};w.align=()=>{if(this.#y!==R)return;this.#y=void 0;let C=this.findVisibleEntry(s);C?.isConnected&&b.scrollTop===R.top&&b===this.#Q()&&g(C)}}}let v=i?.focus?.deref();return t.focus!==!1&&!t.signal.aborted&&(v?.isConnected?v:h).focus({preventScroll:!0}),y}#ae(e){let t=this.#i,i=[...this.#V].sort(),r=e.filter.eventTypes??[],s=r.length>1,o=[t("timeline.filterAll"),i.join("\0"),s?r.join("\0"):""].join("\0");if(o!==this.#j){this.#j=o;let a=p("option",void 0,t("timeline.filterAll"));a.value="",a.setAttribute("data-all","");let l=[a];if(s){let u=p("option",void 0,r.map(d=>this.#G(d)).join(", "));u.value=Fe,u.setAttribute("data-multiple",""),u.disabled=!0,l.push(u)}for(let u of i){let d=p("option",void 0,this.#G(u));d.value=u,l.push(d)}this.#o.replaceChildren(...l)}s?this.#o.value=Fe:this.#o.value=r.length===1?r[0]??"":"",this.#o.disabled=this.#m===null}#me(e){let t=e.phase==="loading";this.#g.disabled=t||this.#m===null,this.#o.disabled=this.#m===null;let i=e.nextCursor!==null;this.#v.hidden=!i,this.#v.disabled=t||e.pagination.loadingMore||!i;let r=e.error?.code==="CURSOR_EXPIRED",s=e.pagination.displayWindow==="older"||r;this.#z.hidden=!this.#m?.canShowNewer(),this.#z.disabled=t||e.pagination.loadingMore,this.#h.hidden=!s,this.#h.disabled=t,this.#C.hidden=!i&&!s}#ie(e){this.#d.hidden=!(e.phase==="ready"&&e.entries.length===0)}#ne(e){this.#e.setAttribute("aria-busy",e.phase==="loading"||e.pagination.loadingMore?"true":"false")}#le(e){let t=xt(e,this.#i,i=>this.#G(i));t.visible!==this.#T&&(this.#I.textContent=t.visible,this.#T=t.visible),t.announce&&t.announceKey!==null&&t.announceKey!==this.#K&&(this.#K=t.announceKey,this.#r.textContent=t.announce)}#ee(){if(this.#s)return;let t=this.#x.assignedNodes({flatten:!0}).some(i=>i.nodeType===Node.ELEMENT_NODE||i.nodeType===Node.TEXT_NODE&&(i.textContent??"").trim()!=="");this.#u.setHostReplaced(t),this.#n.hidden=!t&&!this.#u.isVisible(),this.#u.syncMount(this.#t.onComposerMount,this.#n)}getDraftState(){return this.#u.getDraftState()}#ge(e){let t=[];for(let r of e){let s=t[t.length-1];s&&s.key===r.dayKey?s.rows.push(r):t.push({key:r.dayKey,label:vt(r.entry.recordedAt,$(this.#t.locale),F(this.#t.timeZone)),rows:[r]})}t.forEach((r,s)=>{let o=this.#L[s],a;if(o)a=o;else{a=p("section","group");let c=p("h3","group-heading"),h=p("ol","group-list");h.setAttribute("role","list"),a.append(c,h),this.#L[s]=a}let l=a.querySelector(".group-heading");l&&l.textContent!==r.label&&(l.textContent=r.label);let u=a.querySelector(".group-list");if(!u)return;let d=u.firstChild;for(let c of r.rows){if(c.li===d){d=d.nextSibling;continue}u.insertBefore(c.li,d)}for(;d;){let c=d.nextSibling;d.remove(),d=c}});for(let r=t.length;r<this.#L.length;r+=1)this.#L[r]?.remove();this.#L.length=t.length;let i=this.#e.firstChild;for(let r of this.#L){if(r===i){i=i.nextSibling;continue}this.#e.insertBefore(r,i)}for(;i;){let r=i.nextSibling;i.remove(),i=r}}#ue(){let e=[...this.#S.values()];this.#S.clear();for(let t of e)t.destroy();for(let t of this.#L)t.remove();this.#L=[]}#he(e){let t=p("li");t.className=`entry family-${e.family}`,t.setAttribute("part",e.family==="comment"?"entry comment":"entry activity"),e.contentState==="visible"&&e.audience==="internal"&&t.classList.add("internal");let i=null;if(e.contentState!=="visible"){t.append(this.#F(e,!1,!1));let d=p("p","restricted",this.#i(e.contentState==="deleted"?"timeline.entry.restricted.deleted":"timeline.entry.restricted.redacted"));t.append(d)}else{t.append(this.#F(e,!0,!0));let d=p("div","content");d.setAttribute("part","content");let c=this.#t.renderers.get(e.eventType),h=!1;if(c){let y=Object.freeze({locale:this.#t.locale,timeZone:this.#t.timeZone,readonly:this.#t.readonly,onOpenEntry:()=>{this.#se(e)}});try{i=Cn(c.mount(d,e,y)),h=i!==null}catch{i=null,h=!1}}if(!h){if(i){let y=i;i=null;try{y.destroy()}catch{}}d.replaceChildren(),this.#fe(e,d)}if(t.append(d),e.occurredAt){let y=p("p","occurred");y.append(p("span","occurred-label",`${this.#i("timeline.entry.occurredLabel")} `));let v=p("time","time",me(e.occurredAt,$(this.#t.locale),F(this.#t.timeZone)));v.dateTime=e.occurredAt,y.append(v),t.append(y)}}let r=()=>{let d=e.contentState==="visible"&&Pe(this.#t.createEntryUrl,{entryId:e.id});if(!d)return;let c=p("button","entry-action",this.#i("timeline.entry.copy"));return c.type="button",c.setAttribute("aria-live","polite"),c.onclick=async()=>{if(!(this.#s||!c.isConnected||!t.contains(c)))try{await navigator.clipboard.writeText(d),c.textContent=this.#i("timeline.entry.copied")}catch{c.textContent=this.#i("timeline.entry.copyFailed")}},c},s=r();s&&t.append(s);let o=this.#D(e);o&&t.append(o);let a=i,l=!1,u=0;return{entry:e,li:t,dayKey:St(e.recordedAt,F(this.#t.timeZone)),handle:a,syncActions:()=>{if(l)return;let d=++u,c=r(),h=this.#D(e);l||d!==u||(s?.remove(),s=c,s&&t.append(s),o?.remove(),o=h,h&&t.append(h))},destroy(){if(!l){if(l=!0,a)try{a.destroy()}catch{}t.remove()}}}}#F(e,t,i){let r=p("div","meta");r.setAttribute("part","meta"),t&&(r.append(p("span","actor",e.actor.label)),(e.audience==="internal"||e.family==="comment")&&r.append(p("span","audience",this.#i(`timeline.entry.audience.${e.audience}`))),e.initiatedBy&&r.append(p("span","initiated-by",this.#i("timeline.entry.initiatedBy",{name:e.initiatedBy.label}))));let s=p("span","recorded");s.append(p("span","visually-hidden",`${this.#i("timeline.entry.recorded")} `));let o=p("time","time",me(e.recordedAt,$(this.#t.locale),F(this.#t.timeZone)));if(o.dateTime=e.recordedAt,s.append(o),r.append(s),i){let a=p("button","details",this.#i("timeline.entry.details"));a.type="button",a.setAttribute("aria-label",`${this.#i("timeline.entry.details")}: ${e.summary}`),a.addEventListener("click",()=>{this.#se(e)}),r.append(a)}return r}#D(e){let t=this.#t.entryActions;if(!t||this.#t.readonly||e.contentState!=="visible")return null;let i;try{i=t(e,Object.freeze({locale:this.#t.locale,timeZone:this.#t.timeZone}))}catch{return null}if(this.#s||!Array.isArray(i)||i.length===0)return null;let r=this.#$,s=me(e.recordedAt,$(this.#t.locale),F(this.#t.timeZone)),o=p("div","entry-actions");o.setAttribute("part","entry-actions"),o.setAttribute("role","group"),o.setAttribute("aria-label",this.#i("timeline.entry.actions"));let a=new Set;for(let l of i){let u=En(l);if(!u||a.has(u.id))continue;a.add(u.id);let d=p("button","entry-action",u.label);d.type="button",d.setAttribute("part","entry-action"),d.setAttribute("aria-label",u.accessibleLabel??this.#i("timeline.entry.actionLabel",{action:u.label,actor:e.actor.label,time:s})),d.disabled=u.disabled,d.addEventListener("click",()=>{this.#k(e,u,r)}),o.append(d)}return a.size>0?o:null}#k(e,t,i){if(this.#s||this.#t.readonly||this.#$!==i)return;let r=Object.freeze({scope:kt(e.scope),entryId:e.id,projectionVersion:e.projectionVersion,actionId:t.id});try{let s=t.onSelect.call(t.receiver,r);s!==null&&typeof s=="object"&&typeof s.then=="function"&&s.then(void 0,()=>{})}catch{}}#fe(e,t){if(e.contentState!=="visible")return;if(!Tn.has(e.eventType)){t.append(p("p","summary",e.summary));return}let i=e.content;if(i.kind==="comment"){this.#H(t,i.body.format==="plain"?i.body.text:i.body.plainText);return}if(i.kind==="change"){t.append(p("p","summary",e.summary)),t.append(this.#q(i.changes));return}t.append(p("p","summary",e.summary)),i.body&&this.#H(t,i.body.format==="plain"?i.body.text:i.body.plainText)}#H(e,t){let i=Ve(t),r=p("p","body",i.truncated?i.text:t);if(!i.truncated){e.append(r);return}Rt+=1,r.id=`timeline-body-${Rt}`;let s=!1,o=p("button","body-toggle",this.#i("timeline.body.showMore"));o.type="button",o.setAttribute("aria-expanded","false"),o.setAttribute("aria-controls",r.id);let a=()=>{s=!s,r.textContent=s?t:i.text,o.textContent=this.#i(s?"timeline.body.showLess":"timeline.body.showMore"),o.setAttribute("aria-expanded",String(s))};this.#X.set(o,()=>{s||a()}),o.addEventListener("click",a),e.append(o,r)}#Y(){let e=document.activeElement;for(;;){let t=e?.shadowRoot;if(!t?.activeElement)return e;e=t.activeElement}}#re(e,t){if(!t||e===null||!e.isConnected||this.#Y()===e)return;let i=document.activeElement,r=this.#l.getRootNode(),s=r instanceof ShadowRoot?r.host:null;i!==null&&i!==document.body&&i!==s||typeof e.focus=="function"&&e.focus({preventScroll:!0})}#q(e){let t=p("dl","changes");for(let i of e){let r=p("div","change");r.append(p("dt",void 0,i.label));let s=p("dd"),o=p("span","value-wrap");o.append(p("span","visually-hidden",`${this.#i("timeline.change.before")} `),this.#de(i.before));let a=p("span","arrow","→");a.setAttribute("aria-hidden","true");let l=p("span","value-wrap");l.append(p("span","visually-hidden",`${this.#i("timeline.change.after")} `),this.#de(i.after)),s.append(o,a,l),r.append(s),t.append(r)}return t}#de(e){let t=p("span","value");return e.state==="value"?(e.value===null?(t.classList.add("state-value"),t.textContent=this.#i("timeline.value.null")):typeof e.value=="string"&&e.value===""?(t.classList.add("state-empty"),t.textContent=this.#i("timeline.value.empty")):(t.classList.add("state-value"),t.textContent=String(e.value)),t):(t.classList.add(`state-${e.state}`),t.textContent=this.#i(`timeline.value.${e.state}`),t)}#se(e){if(this.#s)return;let t=this.#$,i=kt(e.scope),r=Object.freeze({scope:i,entryId:e.id});if(this.#W("timeline-entry-open",r),this.#s||this.#$!==t)return;let s=this.#t.onOpenEntry;if(s)try{s(r)}catch{}}};var xn={now:()=>te.now(),setTimeout:(n,e)=>he(te,e,n),clearTimeout:n=>{wt(n)}};function He(n){return Object.freeze({tenantId:n.tenantId,subject:Object.freeze({type:n.subject.type,id:n.subject.id})})}function Rn(n){let e=new Map;if(!n||typeof n!="object")return e;for(let t of Object.keys(n)){let i=Object.getOwnPropertyDescriptor(n,t);if(!i||!("value"in i))continue;let r=i.value;r!==null&&typeof r=="object"&&typeof r.mount=="function"&&e.set(t,r)}return e}function kn(n){return n!==null&&typeof n=="object"&&typeof n.list=="function"}function In(n){if(n===null||typeof n!="object")return!1;let e=n;return typeof e.viewerKey=="string"&&e.viewerKey.length>0&&typeof e.scope?.tenantId=="string"&&e.scope.tenantId.length>0&&typeof e.scope.subject?.type=="string"&&e.scope.subject.type.length>0&&typeof e.scope.subject?.id=="string"&&e.scope.subject.id.length>0}function An(n){return n==="light"||n==="dark"||n==="auto"}var ve=class{#U;#W;#t;#i;#l;#b;#P;#o=null;#O=null;#g=void 0;#I=new Map;#r=Object.freeze({});#e=null;#d=!1;#E=!1;#C=null;#v=null;constructor(e,t,i){this.#U=e,this.#W=t,this.#b=i,this.#P=this.#c(i),this.#l=(r,s)=>{this.#u(r,s)},this.#W.replaceChildren(),this.#i=Et(this.#W),this.#t=new ge(this.#W,this.#P,this.#l)}get isStarted(){return this.#E}get isDestroyed(){return this.#d}getController(){return this.#o}getStartError(){return this.#C}setConfig(e){if(this.#d)return;let t=this.#P;this.#b=e;let i=this.#c(e);this.#P=i;let r=t.locale!==i.locale||t.timeZone!==i.timeZone,s=t.dictionary!==i.dictionary,o=t.renderers!==i.renderers;if(r||s||o?this.#t.setDisplay(i):this.#t.replaceSettings(i),this.#U.hasAttribute("theme")||e.theme!==void 0){let a=this.#U.getAttribute("theme")??e.theme;An(a)&&this.#U.setAttribute("theme",a)}}start(){if(this.#d||this.#E)return!1;let{provider:e,context:t,createSubmissionId:i}=this.#b;if(!kn(e)||!In(t)||typeof i!="function")return this.#t.showUnconfigured(),!1;let r={provider:e,context:t,createSubmissionId:i},{filter:s,pageSize:o,retentionLimit:a,maxRetainedBytes:l,onSubmissionDetached:u}=this.#b;s!==void 0&&(r.filter=s),o!==void 0&&(r.pageSize=o),a!==void 0&&(r.retentionLimit=a),l!==void 0&&(r.maxRetainedBytes=l),u!==void 0&&(r.onSubmissionDetached=u),r.submissionScheduler=this.#b.submissionScheduler??xn,this.#b.submissionPollIntervalMs!==void 0&&(r.submissionPollIntervalMs=this.#b.submissionPollIntervalMs);let d;try{d=Ae(r)}catch(h){return this.#C=h,this.#t.showConfigurationProblem(),!1}this.#o=d,this.#E=!0,this.#t.attach(d),this.#O=d.subscribe(h=>{this.#n(h)});let c=d.getState();return this.#t.render(c),this.#e=this.#N(c),this.#u("timeline-ready",Object.freeze({scope:He(r.context.scope)})),this.#d||this.#o!==d||d.getState()!==c||this.#h(()=>d.refresh()),!0}getDraftState(){return this.#t.getDraftState()}get navigation(){return this.#t.navigation}findVisibleEntry(e){return this.#d?null:this.#t.findVisibleEntry(e)}refresh(){this.#d||!this.#o||this.#h(()=>this.#o?.refresh())}setContext(e){this.#d||(this.#b={...this.#b,context:e},this.#o&&this.#h(()=>this.#o?.setContext(e)))}setFilter(e){this.#d||(this.#b={...this.#b,filter:e},this.#o&&this.#h(()=>this.#o?.setFilter(e)))}destroy(){if(this.#d)return;this.#d=!0,this.#O&&(this.#O(),this.#O=null);let e=this.#o;if(this.#o=null,e)try{e.destroy()}catch{}this.#t.destroy(),this.#i.release()}#h(e){try{let t=e();t&&typeof t.catch=="function"&&t.catch(()=>{})}catch{}}#n(e){if(this.#d||(this.#t.render(e),this.#d)||this.#o?.getState()!==e||(this.#u("timeline-state-change",Object.freeze({scope:He(e.context.scope),phase:e.phase,submissionPhase:e.submission.phase})),this.#d||this.#o?.getState()!==e))return;let t=this.#N(e);if(t!==null&&t!==this.#e){this.#e=t;let i=e.error?.code??e.submission.error?.code??"CONTRACT_INVALID",r={scope:He(e.context.scope),code:i},s=e.error?.diagnosticId??e.submission.error?.diagnosticId;s!==void 0&&(r.diagnosticId=s),this.#u("timeline-error",Object.freeze(r))}else t===null&&(this.#e=null);this.#d||this.#o?.getState()!==e||this.#x(e)}#x(e){let t=e.submission;if(t.phase!=="committed"||t.submissionId===null||t.submissionId===this.#v)return;this.#v=t.submissionId;let i=e.filter.eventTypes??[];i.length>0&&!i.includes("comment.created")||this.#h(()=>this.#o?.refresh())}#N(e){return e.contractViolation?`CONTRACT_INVALID:${e.contractViolation}`:e.error?`${e.error.code}:${e.error.diagnosticId??""}`:e.submission.error?`SUBMISSION:${e.submission.error.code}:${e.submission.error.diagnosticId??""}`:null}#u(e,t){if(this.#d)return;let i=new CustomEvent(e,{detail:t,bubbles:!0,composed:!0});this.#U.dispatchEvent(i)}#c(e){let t=e.dictionary??this.#r;e.renderers!==this.#g&&(this.#g=e.renderers,this.#I=Rn(e.renderers));let i=e.provider,r=i!==void 0&&typeof i.submitComment=="function"&&typeof i.getSubmissionStatus=="function",s=e.readonly!==!0&&r,o=r,a={locale:$(e.locale),timeZone:F(e.timeZone),dictionary:t,readonly:e.readonly===!0,canComment:s,canResolve:o,renderers:this.#I},l=e.onOpenEntry,u=typeof e.entryActions=="function"?e.entryActions:void 0;return{...a,...e.density&&{density:e.density},...e.controls&&{controls:e.controls},...e.onComposerMount&&{onComposerMount:e.onComposerMount},...e.createEntryUrl&&{createEntryUrl:e.createEntryUrl},...l===void 0?{}:{onOpenEntry:l},...u===void 0?{}:{entryActions:u}}}};function Mn(n){return n!==null&&typeof n=="object"&&n.nodeType===Node.ELEMENT_NODE}function Pn(n){if(n===null||typeof n!="object")throw new TypeError("createTimeline() requires an options object.");if(n.provider===null||typeof n.provider!="object"||typeof n.provider.list!="function")throw new TypeError("createTimeline() requires options.provider.list().");if(n.context===null||typeof n.context!="object"||typeof n.context.viewerKey!="string")throw new TypeError("createTimeline() requires options.context.");if(typeof n.createSubmissionId!="function")throw new TypeError("createTimeline() requires a synchronous options.createSubmissionId().")}function It(n,e){if(!Mn(n))throw new TypeError("createTimeline() requires an HTMLElement container.");Pn(e);let t=document.createElement("div");t.setAttribute("data-timelinekit-mount",""),e.theme!==void 0&&t.setAttribute("theme",e.theme);let i=t.attachShadow({mode:"open"}),r=new ve(t,i,{...e});n.append(t);let s=!1,o=new AbortController,a=()=>{s||(s=!0,o.abort(),r.destroy(),t.remove())},l=!1;try{l=r.start()}catch(d){throw a(),d}if(!l){let d=r.getStartError();throw a(),d instanceof Error?d:new TypeError("createTimeline() could not start; check provider, context, and createSubmissionId.")}let u=r.getController();if(!u)throw a(),new TypeError("createTimeline() could not create a controller.");return{controller:u,signal:o.signal,element:t,getDraftState:()=>r.getDraftState(),revealEntry:r.navigation.revealEntry,showNewer:r.navigation.showNewer,restorePosition:r.navigation.restorePosition,resetNavigation:r.navigation.reset,findVisibleEntry:d=>r.findVisibleEntry(d),destroy:a}}var Nn=Object.freeze({"timeline.label":"履歴","timeline.refresh":"更新","timeline.filterLabel":"種別","timeline.filterAll":"すべての種別","timeline.filterHint":"読み込み済みの履歴にある種別です。","timeline.loadOlder":"さらに古い履歴を表示","timeline.newer":"この後の履歴","timeline.newerEnd":"この後の履歴はありません。","timeline.newerFailed":"続きが表示できません。履歴を再取得してください。","timeline.latest":"最新を表示","timeline.endOfHistory":"この表示範囲に、さらに古い履歴はありません。","timeline.status.unconfigured":"表示するには provider と context を設定してください。","timeline.status.loading":"履歴を読み込んでいます。","timeline.status.loadingMore":"さらに古い履歴を読み込んでいます。","timeline.status.refreshing":"履歴を更新しています。","timeline.status.count":"{count} 件を新しい順に表示しています。","timeline.status.countOne":"1 件を新しい順に表示しています。","timeline.status.filtered":"{filter} で絞り込んでいます。","timeline.status.olderRange":"古い範囲を表示しています。","timeline.status.retention":"表示上限に達しました。さらに古い履歴を続けて表示できます。","timeline.status.stale":"更新できませんでした。前に読み込んだ履歴を表示しています。","timeline.status.autoFollowStopped":"さらに古い履歴がある可能性があります。","timeline.status.empty":"表示する履歴はありません。","timeline.status.emptyFiltered":"選択した種別に一致する履歴はありません。","timeline.status.error":"履歴を読み込めませんでした。{message}","timeline.status.contractViolation":"履歴の応答が契約を満たしていません（{code}）。","timeline.status.cursorExpired":"続きの有効期限が切れました。最新の履歴を読み直してください。","timeline.entry.recorded":"記録日時","timeline.entry.occurredLabel":"発生日時","timeline.entry.details":"詳細を表示","timeline.entry.actions":"項目の操作","timeline.entry.copy":"リンクをコピー","timeline.entry.copied":"コピーしました","timeline.entry.copyFailed":"コピーできません。再試行","timeline.entry.actionLabel":"{action}：{actor}（{time}）","timeline.body.showMore":"全文を表示","timeline.body.showLess":"折りたたむ","timeline.entry.initiatedBy":"{name} 経由","timeline.entry.audience.participants":"関係者向け","timeline.entry.audience.internal":"内部メモ","timeline.entry.restricted.redacted":"内容は非表示です","timeline.entry.restricted.deleted":"この項目は削除されました","timeline.change.before":"変更前","timeline.change.after":"変更後","timeline.value.null":"null 値","timeline.value.empty":"空文字","timeline.value.absent":"未設定","timeline.value.redacted":"非表示","timeline.empty.title":"まだ履歴はありません","timeline.composer.audienceLabel":"公開範囲","timeline.composer.audience.participants":"関係者向けコメント","timeline.composer.audience.internal":"内部メモ","timeline.composer.audienceStatic":"公開範囲: {audience}","timeline.composer.audienceHint.participants":"このレコードを閲覧できる関係者に表示されます。","timeline.composer.audienceHint.internal":"内部の担当者だけに表示されます。関係者には共有されません。","timeline.composer.label":"コメント本文","timeline.composer.hint":"プレーンテキストです。Enter は改行です。投稿はボタンで行います。","timeline.composer.placeholder":"コメントを入力","timeline.composer.byteCount":"{used} / {max} バイト","timeline.composer.tooLong":"本文がコメントの上限を超えています。","timeline.composer.invalid":"この入力欄からは投稿できませんでした。","timeline.composer.check":"状態を確認","timeline.composer.retry":"同じコメントを再送","timeline.composer.posting":"投稿しています…","timeline.composer.submit.participants":"関係者向けに投稿","timeline.composer.submit.internal":"内部メモを追加","timeline.submission.checking":"投稿結果を確認しています…","timeline.submission.sending":"コメントを投稿しています…","timeline.submission.pending":"ホストで処理中です。","timeline.submission.retryAfter":"約 {seconds} 秒後に再確認してください。","timeline.submission.pendingManual":"自動確認は停止しました。手動で状態を確認してください。","timeline.submission.unknown":"コメントが保存されたか確認できません。再試行の前に状態を確認してください。","timeline.submission.unknownManual":"自動確認は停止しました。状態の確認か、同じコメントの再送を行えます。","timeline.submission.reconciliation":"自動再送は停止しました。ホストのレコードでこのコメントを確認してください。","timeline.submission.conflict":"このコメントに矛盾する結果が報告されています。ホストのレコードで確認してください。","timeline.submission.committed":"コメントを保存しました。","timeline.submission.committedProjectionPending":"コメントを保存しました。処理完了後に履歴へ表示されます。","timeline.submission.committedFiltered":"コメントを保存しました。現在の種別フィルタには表示されません。","timeline.submission.committedRefreshing":"コメントを保存しました。履歴を更新しています…","timeline.submission.committedRefreshFailed":"コメントを保存しました。履歴を更新できませんでした。","timeline.submission.rejected":"コメントは拒否されました: {message}（{code}）","timeline.submission.rejectedUnknown":"コメントは拒否されました。","timeline.submission.rejectedEdit":"本文を修正し、新しいコメントとして投稿し直してください。","timeline.submission.expired":"自動再試行はできません。ホストのレコードで結果を確認してください。","timeline.submission.requestFailed":"結果を確認できません: {message}"});export{It as createTimeline,Nn as ja};
