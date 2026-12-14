type Article={links?:string;checked:string|null;title:string;body:string};

// Published review evidence follows the policy code across editions. For
// older articles accept explicit identifiers, never a topic or a substring.
export function dependency(article:Article,code:string) {
  if(article.links && JSON.parse(article.links).some((ref:{code:string})=>ref.code===code)) return 'link';
  if(article.checked && JSON.parse(article.checked).some((ref:{code:string})=>ref.code===code)) return 'review';
  const text=(article.title+'\n'+article.body).normalize('NFKC').toUpperCase();
  const part=(c:string)=>c && /[A-Z0-9._-]/.test(c);
  for(let i=text.indexOf(code);i>=0;i=text.indexOf(code,i+code.length)) {
    if(!part(text[i-1]) && !part(text[i+code.length])) return 'code';
  }
  return null;
}
